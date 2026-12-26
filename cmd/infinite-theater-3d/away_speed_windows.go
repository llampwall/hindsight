// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

import (
	"context"
	"fmt"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32Input               = windows.NewLazySystemDLL("user32.dll")
	procGetLastInputInfo      = user32Input.NewProc("GetLastInputInfo")
	procGetTickCount          = kernel32.NewProc("GetTickCount")
	procGetSystemPowerStatus  = kernel32.NewProc("GetSystemPowerStatus")
	procGetProcessInformation = kernel32.NewProc("GetProcessInformation")
	procSetProcessInformation = kernel32.NewProc("SetProcessInformation")
)

// processPowerThrottling is PROCESS_INFORMATION_CLASS's ProcessPowerThrottling.
const processPowerThrottling = 4

// powerThrottlingState is PROCESS_POWER_THROTTLING_STATE.
type powerThrottlingState struct{ version, control, state uint32 }

// startAwaySpeed keeps the app's speed while nobody is at the PC, until ctx ends.
func startAwaySpeed(ctx context.Context) {
	k := &awaySpeed{idle: inputIdle, mains: onMains, pids: treePIDs, read: readQos, write: writeQos}
	go k.run(ctx)
}

// inputIdle is the time since the last mouse or keyboard input of this sign-in.
func inputIdle() (time.Duration, bool) {
	last := struct{ size, tick uint32 }{size: 8}
	if r, _, _ := procGetLastInputInfo.Call(uintptr(unsafe.Pointer(&last))); r == 0 {
		return 0, false
	}
	now, _, _ := procGetTickCount.Call()
	// Both count milliseconds in 32 bits, so the difference holds across the wrap.
	return time.Duration(uint32(now)-last.tick) * time.Millisecond, true
}

// onMains: false only when Windows says the PC runs on its battery.
func onMains() bool {
	var s struct {
		acLine, batteryFlag, percent, saver uint8
		life, fullLife                      uint32
	}
	if r, _, _ := procGetSystemPowerStatus.Call(uintptr(unsafe.Pointer(&s))); r == 0 {
		return true
	}
	return s.acLine != 0
}

func readQos(pid uint32) (qos, error) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return qos{}, err
	}
	defer windows.CloseHandle(h)
	s := powerThrottlingState{version: 1}
	if r, _, err := procGetProcessInformation.Call(uintptr(h), processPowerThrottling, uintptr(unsafe.Pointer(&s)), unsafe.Sizeof(s)); r == 0 {
		return qos{}, fmt.Errorf("GetProcessInformation: %w", err)
	}
	return qos{control: s.control, state: s.state}, nil
}

func writeQos(pid uint32, q qos) error {
	h, err := windows.OpenProcess(windows.PROCESS_SET_INFORMATION, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	s := powerThrottlingState{version: 1, control: q.control, state: q.state}
	if r, _, err := procSetProcessInformation.Call(uintptr(h), processPowerThrottling, uintptr(unsafe.Pointer(&s)), unsafe.Sizeof(s)); r == 0 {
		return fmt.Errorf("SetProcessInformation: %w", err)
	}
	return nil
}
