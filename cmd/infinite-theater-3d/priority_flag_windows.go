// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

import (
	"fmt"
	"syscall"
)

// windowsPriorityClasses are the Windows priority-class values (winbase.h) --priority's levels
// map to. "above" is ABOVE_NORMAL: it is not inherited by a child process (only idle and below
// normal are), so it is for this host process only, never the WebView2 browser/GPU children it
// starts.
var windowsPriorityClasses = map[string]uintptr{
	"idle":   0x00000040, // IDLE_PRIORITY_CLASS
	"below":  0x00004000, // BELOW_NORMAL_PRIORITY_CLASS
	"normal": 0x00000020, // NORMAL_PRIORITY_CLASS
	"above":  0x00008000, // ABOVE_NORMAL_PRIORITY_CLASS
}

// setProcessPriorityClass sets the running process's own priority class via SetPriorityClass on
// the current process handle, the same call internal/jobpriority uses for build commands.
func setProcessPriorityClass(level string) error {
	class, ok := windowsPriorityClasses[level]
	if !ok {
		return fmt.Errorf("unknown --priority value %q", level)
	}
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	process, _, _ := kernel32.NewProc("GetCurrentProcess").Call()
	if ok, _, err := kernel32.NewProc("SetPriorityClass").Call(process, class); ok == 0 {
		return fmt.Errorf("SetPriorityClass: %w", err)
	}
	return nil
}
