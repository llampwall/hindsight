// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// diag_sampler.go — THE DIAGNOSTICS SAMPLER: the app's process tree once a second (CPU, disk,
// working set; the GPU's use and memory), and every request answered, kept in rings while someone
// holds a lease on it: a load being reported (serve_loadreports.go) or a film watched for freezes
// (serve_freezes.go). With no lease left it stops, the GPU counters with it; with the Diagnostics switch
// off (serve_diagnostics.go) nobody can take one, so a shipped build never samples.

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	diagSampleEvery  = time.Second
	diagSamplesKept  = 1500 // 25 min at one a second: longer than a load's longest window
	diagRequestsKept = 5000
)

type stampedSample struct {
	at time.Time
	s  loadSample
}

type stampedRequest struct {
	end    time.Time
	took   time.Duration
	method string
	path   string
	status int
	bytes  int64
}

// gpuReading is the GPU at one moment: its use (%), its memory in use by everything, by this app,
// and in total (MiB; total 0 when unknown).
type gpuReading struct{ util, memMiB, appMiB, totalMiB float64 }

// gpuReader returns the GPU's latest reading; ok false when unknown.
type gpuReader func() (gpuReading, bool)

type diagSampler struct {
	every    time.Duration
	sample   func() (procTotals, error)
	startGPU func(ctx context.Context) gpuReader
	now      func() time.Time

	mu      sync.Mutex
	leases  map[string]time.Time
	running bool
	// gen names the running loop: a loop whose gen is no longer current returns at its next tick.
	gen      int
	samples  []stampedSample
	requests []stampedRequest
}

func newDiagSampler() *diagSampler {
	return &diagSampler{every: diagSampleEvery, sample: sampleTree, startGPU: startGPU, now: time.Now, leases: map[string]time.Time{}}
}

// want keeps the sampler running until `until` for `who`, renewing an earlier lease of the same name.
func (d *diagSampler) want(who string, until time.Time) {
	d.mu.Lock()
	d.leases[who] = until
	if d.running {
		d.mu.Unlock()
		return
	}
	d.running = true
	d.gen++
	gen := d.gen
	d.mu.Unlock()
	go d.run(gen)
}

// drop ends `who`'s lease; the last one stops the sampler.
func (d *diagSampler) drop(who string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.leases, who)
	if len(d.leases) == 0 && d.running {
		d.running = false
		d.gen++
	}
}

// active: the sampler runs (the request recorder's switch).
func (d *diagSampler) active() bool {
	if d == nil {
		return false
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.running
}

// current reports whether loop `gen` should go on, dropping expired leases first.
func (d *diagSampler) current(gen int, now time.Time) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if gen != d.gen {
		return false
	}
	for who, until := range d.leases {
		if now.After(until) {
			delete(d.leases, who)
		}
	}
	if len(d.leases) == 0 {
		d.running = false
		d.gen++
		return false
	}
	return true
}

func (d *diagSampler) run(gen int) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	gpu := d.startGPU(ctx)
	prev, err := d.sample()
	havePrev := err == nil
	tick := time.NewTicker(d.every)
	defer tick.Stop()
	for range tick.C {
		now := d.now()
		if !d.current(gen, now) {
			return
		}
		var s loadSample
		cur, err := d.sample()
		if err == nil {
			s.WorkingSetMB = float64(cur.workingSet) / (1 << 20)
			s.Processes = cur.processes
			if havePrev {
				if span := clampDelta(cur.sysTotal, prev.sysTotal); span > 0 {
					s.CPU = 100 * clampDelta(cur.cpuTicks, prev.cpuTicks) / span
					s.SysCPU = 100 * clampDelta(cur.sysBusy, prev.sysBusy) / span
				}
				s.ReadMB = clampDelta(cur.readBytes, prev.readBytes) / (1 << 20)
				s.WriteMB = clampDelta(cur.writeBytes, prev.writeBytes) / (1 << 20)
			}
			prev, havePrev = cur, true
		}
		if g, ok := gpu(); ok {
			s.GPU, s.GPUMemMB, s.GPUMemAppMB, s.gpuTotalMB = &g.util, &g.memMiB, &g.appMiB, g.totalMiB
		}
		d.mu.Lock()
		d.samples = append(d.samples, stampedSample{at: now, s: s})
		if len(d.samples) > 2*diagSamplesKept {
			d.samples = append([]stampedSample(nil), d.samples[len(d.samples)-diagSamplesKept:]...)
		}
		d.mu.Unlock()
	}
}

func clampDelta(cur, prev uint64) float64 {
	if cur < prev {
		return 0 // a process of the tree ended: its counters left the sum
	}
	return float64(cur - prev)
}

// diagOwnPath: the diagnostics' own routes, never listed among the requests they report.
func diagOwnPath(path string) bool {
	return strings.HasPrefix(path, "/api/load-reports") || strings.HasPrefix(path, "/api/freezes") || strings.HasPrefix(path, "/api/diagnostics")
}

// getless is a request's method as a report keeps it: empty for GET (and an unknown method), the
// method's name otherwise (a POST batch is not a fetch of the same file again, repeatedFetches).
func getless(method string) string {
	if method == http.MethodGet {
		return ""
	}
	return method
}

// record keeps a request answered while the sampler runs (no-op otherwise).
func (d *diagSampler) record(method, path string, status int, bytes int64, took time.Duration) {
	if d == nil || diagOwnPath(path) {
		return
	}
	end := d.now()
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.running {
		return
	}
	d.requests = append(d.requests, stampedRequest{end: end, took: took, method: method, path: path, status: status, bytes: bytes})
	if len(d.requests) > 2*diagRequestsKept {
		d.requests = append([]stampedRequest(nil), d.requests[len(d.requests)-diagRequestsKept:]...)
	}
}

// window returns the samples taken in [from, to] and the requests that overlap it, their times
// in seconds from `origin` (negative before it).
func (d *diagSampler) window(origin, from, to time.Time) ([]loadSample, []loadRequest) {
	d.mu.Lock()
	defer d.mu.Unlock()
	var samples []loadSample
	for _, x := range d.samples {
		if x.at.Before(from) || x.at.After(to) {
			continue
		}
		s := x.s
		s.T = x.at.Sub(origin).Seconds()
		samples = append(samples, s)
	}
	var requests []loadRequest
	for _, r := range d.requests {
		start := r.end.Add(-r.took)
		if r.end.Before(from) || start.After(to) {
			continue
		}
		if len(requests) >= loadRequestsKept {
			break
		}
		requests = append(requests, loadRequest{T: start.Sub(origin).Seconds(), Method: getless(r.method), Path: r.path, Status: r.status, Bytes: r.bytes, Ms: float64(r.took.Microseconds()) / 1000})
	}
	return samples, requests
}
