// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os/exec"
	"syscall"
	"testing"
	"time"
)

// TestWindowLostGuard: three windows made again in ten minutes, then no more until one is old.
func TestWindowLostGuard(t *testing.T) {
	var g windowLostGuard
	t0 := time.Now()
	for i := range windowLostMax {
		if !g.allow(t0.Add(time.Duration(i) * time.Minute)) {
			t.Fatalf("loss %d refused", i+1)
		}
	}
	if g.allow(t0.Add(5 * time.Minute)) {
		t.Fatal("a fourth loss within ten minutes was allowed")
	}
	if !g.allow(t0.Add(windowLostEvery + time.Second)) {
		t.Fatal("refused once the first loss was over ten minutes old")
	}
}

func startIdleProcess(t *testing.T) *exec.Cmd {
	t.Helper()
	cmd := exec.Command("ping.exe", "-n", "30", "127.0.0.1")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	if err := cmd.Start(); err != nil {
		t.Skip(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	return cmd
}

// TestWatchBrowserExit: a process that ends while watched is reported once with its code; none is
// reported once the watch has stopped.
func TestWatchBrowserExit(t *testing.T) {
	a := startIdleProcess(t)
	got := make(chan [2]uint32, 2)
	stop := watchBrowserExit([]uint32{uint32(a.Process.Pid)}, func(pid, code uint32) { got <- [2]uint32{pid, code} })
	_ = a.Process.Kill()
	select {
	case g := <-got:
		if g != [2]uint32{uint32(a.Process.Pid), 1} {
			t.Fatalf("reported %v, want pid %d with code 1", g, a.Process.Pid)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the end was not reported")
	}
	stop()

	b := startIdleProcess(t)
	stop = watchBrowserExit([]uint32{uint32(b.Process.Pid)}, func(pid, code uint32) { got <- [2]uint32{pid, code} })
	stop()
	_ = b.Process.Kill()
	time.Sleep(600 * time.Millisecond)
	if len(got) != 0 {
		t.Fatalf("reported after the watch stopped: %v", <-got)
	}
}
