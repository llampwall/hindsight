// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package awayspeed

import (
	"errors"
	"fmt"
	"slices"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32              = windows.NewLazySystemDLL("kernel32.dll")
	getTickCount          = kernel32.NewProc("GetTickCount")
	getSystemPowerStatus  = kernel32.NewProc("GetSystemPowerStatus")
	getProcessInformation = kernel32.NewProc("GetProcessInformation")
	setProcessInformation = kernel32.NewProc("SetProcessInformation")
	getLastInputInfo      = windows.NewLazySystemDLL("user32.dll").NewProc("GetLastInputInfo")
	// SHQueryUserNotificationState: what Windows itself asks before it shows a notification.
	userState = windows.NewLazySystemDLL("shell32.dll").NewProc("SHQueryUserNotificationState")
)

// QUERY_USER_NOTIFICATION_STATE: these three say a full-screen program, a full-screen game or a
// presentation is running. A locked PC and a screen saver have a value of their own.
const (
	stateBusy         uint32 = 2 // QUNS_BUSY
	statePresentation uint32 = 4 // QUNS_PRESENTATION_MODE
)

// processPowerThrottling is PROCESS_INFORMATION_CLASS's ProcessPowerThrottling.
const processPowerThrottling = 4

// powerThrottlingState is PROCESS_POWER_THROTTLING_STATE.
type powerThrottlingState struct{ version, control, state uint32 }

// windowsPC is this PC.
type windowsPC struct{ buf []byte }

func thisPC() pc { return &windowsPC{} }

func (*windowsPC) idle() (time.Duration, bool) {
	last := struct{ size, tick uint32 }{size: 8}
	if r, _, _ := getLastInputInfo.Call(uintptr(unsafe.Pointer(&last))); r == 0 {
		return 0, false
	}
	now, _, _ := getTickCount.Call()
	// Both count milliseconds in 32 bits, so the difference holds across the wrap.
	return time.Duration(uint32(now)-last.tick) * time.Millisecond, true
}

func (*windowsPC) busy(mine []uint32) bool {
	var state uint32
	if hr, _, _ := userState.Call(uintptr(unsafe.Pointer(&state))); hr != 0 || state < stateBusy || state > statePresentation {
		return false
	}
	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(windows.GetForegroundWindow(), &pid); err != nil {
		return true
	}
	return !slices.Contains(mine, pid)
}

// mains: false only when Windows says the PC runs on its battery.
func (*windowsPC) mains() bool {
	var s struct {
		acLine, batteryFlag, percent, saver uint8
		life, fullLife                      uint32
	}
	if r, _, _ := getSystemPowerStatus.Call(uintptr(unsafe.Pointer(&s))); r == 0 {
		return true
	}
	return s.acLine != 0
}

func (w *windowsPC) processes() ([]process, error) {
	if w.buf == nil {
		w.buf = make([]byte, 1<<20)
	}
	for {
		var need uint32
		err := windows.NtQuerySystemInformation(windows.SystemProcessInformation, unsafe.Pointer(&w.buf[0]), uint32(len(w.buf)), &need)
		if err == nil {
			break
		}
		if !errors.Is(err, windows.STATUS_INFO_LENGTH_MISMATCH) || len(w.buf) > 64<<20 {
			return nil, err
		}
		w.buf = make([]byte, int(need)+1<<18)
	}
	out := []process{}
	for at := uintptr(0); ; {
		s := (*windows.SYSTEM_PROCESS_INFORMATION)(unsafe.Pointer(&w.buf[at]))
		out = append(out, process{pid: uint32(s.UniqueProcessID), parent: uint32(s.InheritedFromUniqueProcessID), born: s.CreateTime})
		if s.NextEntryOffset == 0 {
			return out, nil
		}
		at += uintptr(s.NextEntryOffset)
	}
}

func (*windowsPC) read(pid uint32) (qos, error) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return qos{}, err
	}
	defer windows.CloseHandle(h)
	s := powerThrottlingState{version: 1}
	if r, _, err := getProcessInformation.Call(uintptr(h), processPowerThrottling, uintptr(unsafe.Pointer(&s)), unsafe.Sizeof(s)); r == 0 {
		return qos{}, fmt.Errorf("GetProcessInformation: %w", err)
	}
	return qos{control: s.control, state: s.state}, nil
}

func (*windowsPC) write(pid uint32, q qos) error {
	h, err := windows.OpenProcess(windows.PROCESS_SET_INFORMATION, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	s := powerThrottlingState{version: 1, control: q.control, state: q.state}
	if r, _, err := setProcessInformation.Call(uintptr(h), processPowerThrottling, uintptr(unsafe.Pointer(&s)), unsafe.Sizeof(s)); r == 0 {
		return fmt.Errorf("SetProcessInformation: %w", err)
	}
	return nil
}
