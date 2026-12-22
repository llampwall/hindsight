// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package jobpriority

import (
	"fmt"
	"syscall"
)

const (
	idleClass        = 0x00000040
	belowNormalClass = 0x00004000
)

// startClass is the process's priority class before the build lowered it, 0 when unread.
// The controller's lock guards it.
var startClass uintptr

var processPriority = controller{setPriority: setPriority}

// Begin lowers the process priority until the returned function is called.
func Begin() func() { return processPriority.begin() }

// buildClass is the class a build runs at in a process of class current: below normal, never
// higher than the process already was.
func buildClass(current uintptr) uintptr {
	if current == idleClass {
		return idleClass
	}
	return belowNormalClass
}

// setPriority lowers the process to buildClass, or puts back the class it had.
func setPriority(lower bool) error {
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	process, _, _ := kernel32.NewProc("GetCurrentProcess").Call()
	class := startClass
	if lower {
		current, _, err := kernel32.NewProc("GetPriorityClass").Call(process)
		if current == 0 {
			startClass = 0
			return fmt.Errorf("GetPriorityClass: %w", err)
		}
		startClass, class = current, buildClass(current)
	}
	if class == 0 {
		return nil // the class was never read, so it was never changed
	}
	if ok, _, err := kernel32.NewProc("SetPriorityClass").Call(process, class); ok == 0 {
		return fmt.Errorf("SetPriorityClass: %w", err)
	}
	return nil
}
