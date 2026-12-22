// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

import (
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The app's process tree, read for the diagnostics sampler (diag_sampler.go): this process and
// every descendant (the WebView2 browser, its GPU and renderer processes).

var (
	kernel32                 = windows.NewLazySystemDLL("kernel32.dll")
	procGetProcessIoCounters = kernel32.NewProc("GetProcessIoCounters")
	procK32GetProcessMemInfo = kernel32.NewProc("K32GetProcessMemoryInfo")
	procGetSystemTimes       = kernel32.NewProc("GetSystemTimes")
)

type ioCounters struct {
	ReadOperationCount, WriteOperationCount, OtherOperationCount uint64
	ReadTransferCount, WriteTransferCount, OtherTransferCount    uint64
}

type processMemoryCounters struct {
	Cb                         uint32
	PageFaultCount             uint32
	PeakWorkingSetSize         uintptr
	WorkingSetSize             uintptr
	QuotaPeakPagedPoolUsage    uintptr
	QuotaPagedPoolUsage        uintptr
	QuotaPeakNonPagedPoolUsage uintptr
	QuotaNonPagedPoolUsage     uintptr
	PagefileUsage              uintptr
	PeakPagefileUsage          uintptr
}

// treePIDs: this process and its descendants.
func treePIDs() ([]uint32, error) {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snap)
	children := map[uint32][]uint32{}
	var e windows.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = windows.Process32First(snap, &e); err == nil; err = windows.Process32Next(snap, &e) {
		children[e.ParentProcessID] = append(children[e.ParentProcessID], e.ProcessID)
	}
	self := uint32(os.Getpid())
	out := []uint32{self}
	for i := 0; i < len(out); i++ {
		// A PID reused by an unrelated process could make a loop: never visit one twice.
		for _, c := range children[out[i]] {
			if c != out[i] && !containsPID(out, c) {
				out = append(out, c)
			}
		}
	}
	return out, nil
}

func containsPID(list []uint32, pid uint32) bool {
	for _, p := range list {
		if p == pid {
			return true
		}
	}
	return false
}

func filetimeTicks(f windows.Filetime) uint64 {
	return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime)
}

// sampleTree reads the tree's CPU time (100 ns ticks), disk bytes and working set, and the
// machine's busy and total CPU time.
func sampleTree() (procTotals, error) {
	var t procTotals
	pids, err := treePIDs()
	if err != nil {
		return t, err
	}
	for _, pid := range pids {
		h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
		if err != nil {
			continue
		}
		var created, exited, kernel, user windows.Filetime
		if windows.GetProcessTimes(h, &created, &exited, &kernel, &user) == nil {
			t.cpuTicks += filetimeTicks(kernel) + filetimeTicks(user)
		}
		var io ioCounters
		if r, _, _ := procGetProcessIoCounters.Call(uintptr(h), uintptr(unsafe.Pointer(&io))); r != 0 {
			t.readBytes += io.ReadTransferCount
			t.writeBytes += io.WriteTransferCount
		}
		var mem processMemoryCounters
		mem.Cb = uint32(unsafe.Sizeof(mem))
		if r, _, _ := procK32GetProcessMemInfo.Call(uintptr(h), uintptr(unsafe.Pointer(&mem)), uintptr(mem.Cb)); r != 0 {
			t.workingSet += uint64(mem.WorkingSetSize)
		}
		windows.CloseHandle(h)
		t.processes++
	}
	var idle, kernel, user windows.Filetime
	if r, _, _ := procGetSystemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user))); r != 0 {
		// The kernel time includes the idle time.
		total := filetimeTicks(kernel) + filetimeTicks(user)
		t.sysTotal = total
		t.sysBusy = total - filetimeTicks(idle)
	}
	return t, nil
}

// endWithApp puts a started child in a job object that ends it when this process ends, however
// it ends: exec.CommandContext stops a child only on a clean shutdown. The job's one handle lives
// in this process, so the kernel closes it (and kills the child) when the process exits; release
// closes it early once the child is done.
func endWithApp(p *os.Process) (release func(), err error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{
		BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE},
	}
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		_ = windows.CloseHandle(job)
		return nil, err
	}
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(p.Pid))
	if err != nil {
		_ = windows.CloseHandle(job)
		return nil, err
	}
	defer windows.CloseHandle(h)
	if err := windows.AssignProcessToJobObject(job, h); err != nil {
		_ = windows.CloseHandle(job)
		return nil, err
	}
	return func() { _ = windows.CloseHandle(job) }, nil
}
