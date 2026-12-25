// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// The app's own WebView2 processes as the GPU heartbeat watch needs them: finding them, telling a
// page that computes from one that waits, writing a dump of the GPU process, and waiting for a
// process to be really gone.

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	// pageBusyWindow and pageBusyShare: the page is computing when a renderer's main thread used at
	// least this share of the window. A page stuck in a GL call waits and uses about none; the
	// share stays low because the app may run below normal priority on a busy PC.
	pageBusyWindow = 2 * time.Second
	pageBusyShare  = 0.2

	// gpuDumpLimit bounds the dump of a hung GPU process: reading it can hang as well.
	gpuDumpLimit = 10 * time.Second
	gpuDumpsKept = 5

	// gpuEndWait: how long an ended GPU process gets to be gone. One still there is held by the
	// display driver, and a new window on top of it met a PC that then restarted (2026-12-21).
	gpuEndWait = 10 * time.Second

	swHide = 0 // ShowWindow's SW_HIDE
)

// gpuStuckText is shown when a GPU process outlives its end.
const gpuStuckText = "Graphics stopped responding and could not be restarted. Please restart your PC before opening Hindsight again."

var (
	procGetThreadTimes    = kernel32.NewProc("GetThreadTimes")
	procMiniDumpWriteDump = windows.NewLazySystemDLL("dbghelp.dll").NewProc("MiniDumpWriteDump")
)

// webviewChildren: the PIDs of `browsers`' own msedgewebview2.exe children of a --type (gpu-process,
// renderer).
func webviewChildren(browsers []uint32, kind string) ([]uint32, error) {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snap)
	var out []uint32
	var e windows.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = windows.Process32First(snap, &e); err == nil; err = windows.Process32Next(snap, &e) {
		if !containsPID(browsers, e.ParentProcessID) || !strings.EqualFold(windows.UTF16ToString(e.ExeFile[:]), "msedgewebview2.exe") {
			continue
		}
		h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, e.ProcessID)
		if err != nil {
			continue
		}
		cmd, err := processCommandLine(h)
		windows.CloseHandle(h)
		if err == nil && strings.Contains(cmd, "--type="+kind) {
			out = append(out, e.ProcessID)
		}
	}
	return out, nil
}

// mainThreadLoad: the share of `window` each process's main thread (its first one) spent running,
// the largest of them; ok false when none could be read.
func mainThreadLoad(pids []uint32, window time.Duration) (share float64, ok bool) {
	var threads []windows.Handle
	defer func() {
		for _, h := range threads {
			windows.CloseHandle(h)
		}
	}()
	for _, pid := range pids {
		if h, err := openMainThread(pid); err == nil {
			threads = append(threads, h)
		}
	}
	before := make([]uint64, len(threads))
	for i, h := range threads {
		_, before[i], _ = threadTimes(h)
	}
	start := time.Now()
	time.Sleep(window)
	span := float64(time.Since(start) / 100) // 100 ns ticks
	for i, h := range threads {
		if _, after, err := threadTimes(h); err == nil {
			share, ok = max(share, clampDelta(after, before[i])/span), true
		}
	}
	return share, ok
}

func openMainThread(pid uint32) (windows.Handle, error) {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(snap)
	var first windows.Handle
	var firstAt uint64
	var e windows.ThreadEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = windows.Thread32First(snap, &e); err == nil; err = windows.Thread32Next(snap, &e) {
		if e.OwnerProcessID != pid {
			continue
		}
		h, err := windows.OpenThread(windows.THREAD_QUERY_LIMITED_INFORMATION, false, e.ThreadID)
		if err != nil {
			continue
		}
		created, _, err := threadTimes(h)
		if err != nil || (first != 0 && created >= firstAt) {
			windows.CloseHandle(h)
			continue
		}
		if first != 0 {
			windows.CloseHandle(first)
		}
		first, firstAt = h, created
	}
	if first == 0 {
		return 0, fmt.Errorf("no readable thread in process %d", pid)
	}
	return first, nil
}

// threadTimes: when a thread was created and the CPU time it used, in 100 ns ticks.
func threadTimes(h windows.Handle) (created, used uint64, err error) {
	var c, x, k, u windows.Filetime
	if r, _, e := procGetThreadTimes.Call(uintptr(h), uintptr(unsafe.Pointer(&c)), uintptr(unsafe.Pointer(&x)), uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&u))); r == 0 {
		return 0, 0, e
	}
	return filetimeTicks(c), filetimeTicks(k) + filetimeTicks(u), nil
}

// dumpProcess writes a dump of a process (every thread's stack, its modules and handles; no heap)
// to dir, at most `limit` long, and keeps the newest `kept` there.
func dumpProcess(pid uint32, dir string, kept int, limit time.Duration, now time.Time) (string, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	// Room for this one first: a dump that runs out of time leaves its partial file, which counts too.
	pruneDumps(dir, kept-1)
	path := filepath.Join(dir, fmt.Sprintf("%s-gpu-%d.dmp", now.Format("20060102-150405"), pid))
	done := make(chan error, 1)
	go func() { done <- writeMiniDump(pid, path) }()
	select {
	case err := <-done:
		if err != nil {
			_ = os.Remove(path)
			return "", err
		}
	case <-time.After(limit):
		return "", fmt.Errorf("no dump within %s", limit)
	}
	return path, nil
}

func writeMiniDump(pid uint32, path string) error {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_INFORMATION|windows.PROCESS_VM_READ|windows.PROCESS_DUP_HANDLE, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	// MiniDumpWithHandleData | MiniDumpWithUnloadedModules | MiniDumpWithProcessThreadData | MiniDumpWithThreadInfo
	const kind = 0x0004 | 0x0020 | 0x0100 | 0x1000
	if r, _, e := procMiniDumpWriteDump.Call(uintptr(h), uintptr(pid), f.Fd(), kind, 0, 0, 0); r == 0 {
		return fmt.Errorf("MiniDumpWriteDump: %w", e)
	}
	return nil
}

// pruneDumps keeps the newest `kept` dumps (their names start with the time).
func pruneDumps(dir string, kept int) {
	names, _ := filepath.Glob(filepath.Join(dir, "*.dmp"))
	sort.Strings(names)
	for len(names) > kept {
		_ = os.Remove(names[0])
		names = names[1:]
	}
}

// processesGone waits until every process is gone, at most `limit`, and returns those still there.
// A process whose thread is held in the kernel stays listed after its end.
func processesGone(handles map[uint32]windows.Handle, limit time.Duration) (left []uint32) {
	deadline := time.Now().Add(limit)
	for pid, h := range handles {
		ms := max(0, time.Until(deadline).Milliseconds())
		if ev, err := windows.WaitForSingleObject(h, uint32(ms)); err != nil || ev != windows.WAIT_OBJECT_0 {
			left = append(left, pid)
		}
	}
	return left
}

// openForWait opens the processes to wait on; one already gone is left out.
func openForWait(pids []uint32) map[uint32]windows.Handle {
	out := map[uint32]windows.Handle{}
	for _, pid := range pids {
		if h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid); err == nil {
			out[pid] = h
		}
	}
	return out
}

func closeHandles(handles map[uint32]windows.Handle) {
	for _, h := range handles {
		windows.CloseHandle(h)
	}
}

// windowJob holds the app window's WebView2 processes, so they end with the app however it ends:
// killed or crashed, it left them running before. Only that tree is in it, never this process: a
// browser, Explorer or an updated copy the app starts must outlive it.
type windowJob struct{ h windows.Handle }

func newWindowJob() (*windowJob, error) {
	h, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	j := &windowJob{h: h}
	if err := j.limit(windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE); err != nil {
		windows.CloseHandle(h)
		return nil, err
	}
	return j, nil
}

func (j *windowJob) limit(flags uint32) error {
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{LimitFlags: flags}}
	_, err := windows.SetInformationJobObject(j.h, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)))
	return err
}

// hold puts processes in the job; what they start later joins on its own.
func (j *windowJob) hold(pids []uint32) error {
	for _, pid := range pids {
		h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, pid)
		if err != nil {
			return err
		}
		err = windows.AssignProcessToJobObject(j.h, h)
		windows.CloseHandle(h)
		if err != nil {
			return fmt.Errorf("process %d: %w", pid, err)
		}
	}
	return nil
}

// tieWindow makes the job for one window; nil, logged, when Windows refuses one.
func tieWindow() *windowJob {
	j, err := newWindowJob()
	if err != nil {
		log.Printf("app window: its processes are not tied to the app: %v", err)
		return nil
	}
	return j
}

// end ends whatever the job still holds.
func (j *windowJob) end() {
	if j != nil {
		windows.CloseHandle(j.h)
	}
}

// letGo ends the hold without ending the processes: on a normal close WebView2 still writes its
// profile (settings, shader cache) and leaves by itself.
func (j *windowJob) letGo() {
	if j == nil {
		return
	}
	if err := j.limit(0); err != nil {
		log.Printf("app window: the window's processes could not be let go: %v", err)
		return // closing the job now would end them mid-write
	}
	windows.CloseHandle(j.h)
}
