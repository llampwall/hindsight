// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// A child in endWithApp's job ends when its parent is killed by PID, the way agents close the app
// (the GPU sampler outlived every killed app before the job). The parent and the child are this
// test binary in TestEndWithAppHelper's modes.
func TestEndWithAppEndsChildWhenParentIsKilled(t *testing.T) {
	parent := exec.Command(os.Args[0], "-test.run=^TestEndWithAppHelper$")
	parent.Env = append(os.Environ(), "IT3D_TEST_ENDWITHAPP=parent")
	parent.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	out, err := parent.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := parent.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = parent.Process.Kill(); _ = parent.Wait() }()
	childPID := 0
	sc := bufio.NewScanner(out)
	for sc.Scan() {
		if v, ok := strings.CutPrefix(sc.Text(), "child="); ok {
			childPID, _ = strconv.Atoi(v)
			break
		}
	}
	if childPID == 0 {
		t.Fatal("the helper reported no child")
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE, false, uint32(childPID))
	if err != nil {
		t.Fatalf("open the child: %v", err)
	}
	defer windows.CloseHandle(h)
	_ = parent.Process.Kill()
	_ = parent.Wait()
	if ev, _ := windows.WaitForSingleObject(h, 5000); ev != windows.WAIT_OBJECT_0 {
		_ = windows.TerminateProcess(h, 1)
		t.Fatal("the child outlived its killed parent")
	}
}

// Not a test on its own: the parent (starts a sleeper in endWithApp's job, prints its PID, waits)
// and the sleeper for TestEndWithAppEndsChildWhenParentIsKilled.
func TestEndWithAppHelper(t *testing.T) {
	switch os.Getenv("IT3D_TEST_ENDWITHAPP") {
	case "parent":
		child := exec.Command(os.Args[0], "-test.run=^TestEndWithAppHelper$")
		child.Env = append(os.Environ(), "IT3D_TEST_ENDWITHAPP=sleeper")
		if err := child.Start(); err != nil {
			os.Exit(1)
		}
		if _, err := endWithApp(child.Process); err != nil {
			_ = child.Process.Kill()
			os.Exit(1)
		}
		fmt.Printf("child=%d\n", child.Process.Pid)
		time.Sleep(time.Minute)
		os.Exit(0)
	case "sleeper":
		time.Sleep(time.Minute)
		os.Exit(0)
	default:
		t.Skip("helper process only")
	}
}

// The one nvidia-smi reports within a few seconds and ends with its context.
func TestStartGPUReadsOneLongRunningNvidiaSMI(t *testing.T) {
	if nvidiaSMI() == "" {
		t.Skip("no nvidia-smi on this machine")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	read := startGPU(ctx)
	for i := 0; i < 50; i++ {
		if util, mem, ok := read(); ok {
			if util < 0 || util > 100 || mem <= 0 {
				t.Fatalf("reading %v %v", util, mem)
			}
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("no GPU reading in 5 s")
}

// The real sampler reads this test process: its CPU time, working set and the machine's CPU time.
func TestLoadReportsSampleTreeReadsThisProcess(t *testing.T) {
	s, err := sampleTree()
	if err != nil {
		t.Fatal(err)
	}
	if s.processes < 1 || s.cpuTicks == 0 || s.workingSet == 0 || s.sysTotal == 0 || s.sysBusy > s.sysTotal {
		t.Fatalf("sample %+v", s)
	}
}
