// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func startHidden(t *testing.T, cmd *exec.Cmd, line string) uint32 {
	t.Helper()
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW, CmdLine: line}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	return uint32(cmd.Process.Pid)
}

func startHelper(t *testing.T, mode string) uint32 {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestGPUProcessHelper$")
	cmd.Env = append(os.Environ(), "IT3D_TEST_GPUPROC="+mode)
	return startHidden(t, cmd, "")
}

// Not a test on its own: a process whose main thread waits (this package locks the main goroutine
// to it, and the test runs on another), with "spin" burning CPU on other threads meanwhile, as a
// page's workers can while its main thread waits on the GPU.
func TestGPUProcessHelper(t *testing.T) {
	switch os.Getenv("IT3D_TEST_GPUPROC") {
	case "spin":
		for range 2 {
			go func() {
				runtime.LockOSThread()
				for {
				}
			}()
		}
		time.Sleep(time.Minute)
	case "sleep":
		time.Sleep(time.Minute)
	default:
		t.Skip("helper process only")
	}
}

// The split the watch rests on: a main thread that computes reads busy; one that waits does not,
// even in a process whose other threads compute.
func TestMainThreadLoadTellsComputingFromWaiting(t *testing.T) {
	busy := startHidden(t, exec.Command("cmd.exe"), "cmd.exe /d /c for /L %i in (0,0,1) do @rem")
	waiting := startHelper(t, "spin")
	time.Sleep(1500 * time.Millisecond) // both started up
	if share, ok := mainThreadLoad([]uint32{busy}, time.Second); !ok || share < pageBusyShare {
		t.Errorf("a computing main thread read %.2f (%v)", share, ok)
	}
	if share, ok := mainThreadLoad([]uint32{waiting}, time.Second); !ok || share >= pageBusyShare/2 {
		t.Errorf("a waiting main thread read %.2f (%v)", share, ok)
	}
	if share, ok := mainThreadLoad([]uint32{waiting, busy}, time.Second); !ok || share < pageBusyShare {
		t.Errorf("the busiest of two read %.2f (%v)", share, ok)
	}
	if _, ok := mainThreadLoad(nil, time.Millisecond); ok {
		t.Error("a reading of no process")
	}
}

func TestDumpProcessWritesAndPrunes(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{"20260101-000000-gpu-1.dmp", "20260102-000000-gpu-1.dmp"} {
		if err := os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	path, err := dumpProcess(startHelper(t, "sleep"), dir, 2, 30*time.Second, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(path)
	if err != nil || len(b) < 4 || string(b[:4]) != "MDMP" {
		t.Fatalf("dump %d bytes, %v", len(b), err)
	}
	t.Logf("dump of %d KB", len(b)>>10)
	left, _ := filepath.Glob(filepath.Join(dir, "*.dmp"))
	if len(left) != 2 || filepath.Base(left[0]) != "20260102-000000-gpu-1.dmp" {
		t.Fatalf("kept %v", left)
	}
}

func TestEndProcessWaitsForItToBeGone(t *testing.T) {
	if gone, err := endProcess(startHelper(t, "sleep"), 10*time.Second); err != nil || !gone {
		t.Fatalf("gone %v, %v", gone, err)
	}
	// One still there is named.
	pid := startHelper(t, "sleep")
	h := openForWait([]uint32{pid})
	defer closeHandles(h)
	if left := processesGone(h, 50*time.Millisecond); len(left) != 1 || left[0] != pid {
		t.Fatalf("left %v", left)
	}
}

// The job ends what it holds when its handle closes (the app died), and leaves it alone when let go.
func TestWindowJobEndsOrLetsGo(t *testing.T) {
	for _, letGo := range []bool{false, true} {
		pid := startHelper(t, "sleep")
		h := openForWait([]uint32{pid})
		j, err := newWindowJob()
		if err != nil {
			t.Fatal(err)
		}
		if err := j.hold([]uint32{pid}); err != nil {
			t.Fatal(err)
		}
		limit := 5 * time.Second
		if letGo {
			j.letGo()
			limit = 500 * time.Millisecond
		} else {
			windows.CloseHandle(j.h)
		}
		if left := processesGone(h, limit); (len(left) == 1) != letGo {
			t.Errorf("letGo %v: still running %v", letGo, left)
		}
		closeHandles(h)
	}
}

func TestGpuHeartbeatRestartCountsAnew(t *testing.T) {
	t0 := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	var h gpuHeartbeat
	h.beat(t0, true, "m1", 0)
	if f := tickTo(&h, t0, t0.Add(30*time.Second)); len(f) != 1 {
		t.Fatalf("want one fire, got %d", len(f))
	}
	t1 := t0.Add(32 * time.Second)
	if h.beatSince(t0) {
		t.Fatal("a beat that never came")
	}
	h.restart(t1)
	if f := tickTo(&h, t1, t1.Add(29*time.Second)); len(f) != 0 {
		t.Fatal("fired within the limit after a restart")
	}
	if f := tickTo(&h, t1.Add(30*time.Second), t1.Add(31*time.Second)); len(f) != 1 {
		t.Fatal("a page that stays silent must fire again")
	}
	h.beat(t1.Add(40*time.Second), true, "m1", 0)
	if !h.beatSince(t1) {
		t.Fatal("beatSince missed a beat")
	}
}
