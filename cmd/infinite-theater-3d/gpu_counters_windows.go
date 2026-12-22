// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// The GPU's use and memory from Windows' own performance counters (pdh.dll), read inside this
// process. It was one long-running nvidia-smi before: a child process that could outlive the app,
// that only an NVIDIA card has, and that asks the display driver itself, the part that hangs.

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	pdh                             = windows.NewLazySystemDLL("pdh.dll")
	procPdhOpenQueryW               = pdh.NewProc("PdhOpenQueryW")
	procPdhAddEnglishCounterW       = pdh.NewProc("PdhAddEnglishCounterW")
	procPdhCollectQueryData         = pdh.NewProc("PdhCollectQueryData")
	procPdhGetFormattedCounterArray = pdh.NewProc("PdhGetFormattedCounterArrayW")
	procPdhCloseQuery               = pdh.NewProc("PdhCloseQuery")
)

const (
	pdhFmtDouble  = 0x00000200
	pdhMoreData   = 0x800007D2
	pdhCStatusOK  = 0 // PDH_CSTATUS_VALID_DATA
	pdhCStatusNew = 1 // PDH_CSTATUS_NEW_DATA

	// gpuReadingFresh: an older reading is unknown, so a counter call that never returns (a hung
	// driver) shows as no reading instead of the last good one.
	gpuReadingFresh = 3 * time.Second
)

// pdhItem is PDH_FMT_COUNTERVALUE_ITEM_W with a double value.
type pdhItem struct {
	name   *uint16
	status uint32
	_      uint32
	value  float64
}

// gpuCounters is one open query over the three counters.
type gpuCounters struct {
	query, engine, adapter, process uintptr
}

func openGPUCounters() (*gpuCounters, error) {
	if err := pdh.Load(); err != nil {
		return nil, err
	}
	c := &gpuCounters{}
	if r, _, _ := procPdhOpenQueryW.Call(0, 0, uintptr(unsafe.Pointer(&c.query))); r != 0 {
		return nil, fmt.Errorf("PdhOpenQuery: %#x", r)
	}
	for _, x := range []struct {
		path string
		h    *uintptr
	}{
		{`\GPU Engine(*)\Utilization Percentage`, &c.engine},
		{`\GPU Adapter Memory(*)\Dedicated Usage`, &c.adapter},
		{`\GPU Process Memory(*)\Dedicated Usage`, &c.process},
	} {
		p, err := windows.UTF16PtrFromString(x.path)
		if err != nil {
			c.close()
			return nil, err
		}
		if r, _, _ := procPdhAddEnglishCounterW.Call(c.query, uintptr(unsafe.Pointer(p)), 0, uintptr(unsafe.Pointer(x.h))); r != 0 {
			c.close()
			return nil, fmt.Errorf("PdhAddEnglishCounter %s: %#x", x.path, r)
		}
	}
	return c, nil
}

func (c *gpuCounters) close() { _, _, _ = procPdhCloseQuery.Call(c.query) }

func (c *gpuCounters) collect() bool {
	r, _, _ := procPdhCollectQueryData.Call(c.query)
	return r == 0
}

// values: a counter's instances with a valid value, by instance name. Instances that share a name
// are added up.
func (c *gpuCounters) values(counter uintptr) map[string]float64 {
	var size, n uint32
	r, _, _ := procPdhGetFormattedCounterArray.Call(counter, pdhFmtDouble, uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&n)), 0)
	if uint32(r) != pdhMoreData || size == 0 {
		return nil
	}
	// float64 backing keeps the items 8-byte aligned; the names follow them in the same buffer.
	buf := make([]float64, size/8+1)
	r, _, _ = procPdhGetFormattedCounterArray.Call(counter, pdhFmtDouble, uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&n)), uintptr(unsafe.Pointer(&buf[0])))
	if r != 0 {
		return nil
	}
	out := make(map[string]float64, n)
	for _, it := range unsafe.Slice((*pdhItem)(unsafe.Pointer(&buf[0])), n) {
		if it.status == pdhCStatusOK || it.status == pdhCStatusNew {
			out[strings.ToLower(windows.UTF16PtrToString(it.name))] += it.value
		}
	}
	return out
}

// gpuReadingOf turns the counters' instances into one reading, for the adapter with the most
// dedicated memory in use (the one the viewer draws on; a second adapter holds next to nothing).
//
//	adapter "luid_0x00000000_0x0000d5a2_phys_0"
//	process "pid_1234_luid_0x00000000_0x0000d5a2_phys_0"
//	engine  "pid_1234_luid_0x00000000_0x0000d5a2_phys_0_eng_0_engtype_3d"
//
// The use is the busiest engine's, every process's share of it added up.
func gpuReadingOf(engine, adapter, process map[string]float64, app []uint32) (gpuReading, bool) {
	luid, used := "", -1.0
	for name, v := range adapter {
		if v > used {
			luid, used = name, v
		}
	}
	if luid == "" {
		return gpuReading{}, false
	}
	r := gpuReading{memMiB: used / (1 << 20)}
	for name, v := range process {
		pid, on := splitGPUInstance(name)
		if on == luid && containsPID(app, pid) {
			r.appMiB += v / (1 << 20)
		}
	}
	engines := map[string]float64{}
	for name, v := range engine {
		if _, on := splitGPUInstance(name); strings.HasPrefix(on, luid+"_") {
			engines[on] += v
		}
	}
	for _, v := range engines {
		r.util = max(r.util, min(v, 100))
	}
	return r, true
}

// splitGPUInstance splits "pid_<n>_<rest>".
func splitGPUInstance(name string) (pid uint32, rest string) {
	s, ok := strings.CutPrefix(name, "pid_")
	if !ok {
		return 0, ""
	}
	i := strings.IndexByte(s, '_')
	if i < 0 {
		return 0, ""
	}
	for _, r := range s[:i] {
		if r < '0' || r > '9' {
			return 0, ""
		}
		pid = pid*10 + uint32(r-'0')
	}
	return pid, s[i+1:]
}

// gpuTotalMiB: the largest display adapter's own memory, from the registry (0 unknown).
var gpuTotalMiB = sync.OnceValue(func() float64 {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, displayAdapterClass, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return 0
	}
	defer k.Close()
	names, _ := k.ReadSubKeyNames(-1)
	var most uint64
	for _, n := range names {
		sk, err := registry.OpenKey(k, n, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		if v, _, err := sk.GetIntegerValue("HardwareInformation.qwMemorySize"); err == nil {
			most = max(most, v)
		}
		sk.Close()
	}
	return float64(most) / (1 << 20)
})

// startGPU reads the counters once a second until ctx ends. The reader returns the latest reading
// while it is fresh; with no counters it knows nothing. The counter calls run on their own
// goroutine, so one that never returns costs the readings, never the sampler.
func startGPU(ctx context.Context) gpuReader {
	var mu sync.Mutex
	var last gpuReading
	var at time.Time
	go func() {
		c, err := openGPUCounters()
		if err != nil {
			return
		}
		defer c.close()
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			if c.collect() {
				app, _ := treePIDs()
				if r, ok := gpuReadingOf(c.values(c.engine), c.values(c.adapter), c.values(c.process), app); ok {
					r.totalMiB = gpuTotalMiB()
					mu.Lock()
					last, at = r, time.Now()
					mu.Unlock()
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
		}
	}()
	return func() (gpuReading, bool) {
		mu.Lock()
		defer mu.Unlock()
		if at.IsZero() || time.Since(at) > gpuReadingFresh {
			return gpuReading{}, false
		}
		return last, true
	}
}
