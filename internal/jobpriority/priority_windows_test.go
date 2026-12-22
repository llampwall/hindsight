// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package jobpriority

import (
	"syscall"
	"testing"
)

// A build in a process started at Idle stays there, and the class it had comes back after it.
func TestBuildPriorityNeverRises(t *testing.T) {
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	process, _, _ := kernel32.NewProc("GetCurrentProcess").Call()
	class := func() uintptr { c, _, _ := kernel32.NewProc("GetPriorityClass").Call(process); return c }
	set := func(c uintptr) { _, _, _ = kernel32.NewProc("SetPriorityClass").Call(process, c) }
	defer set(class())
	for _, tc := range []struct{ start, busy uintptr }{
		{idleClass, idleClass},
		{belowNormalClass, belowNormalClass},
		{0x20, belowNormalClass}, // normal
	} {
		set(tc.start)
		end := Begin()
		if got := class(); got != tc.busy {
			t.Errorf("started at %#x: busy at %#x, want %#x", tc.start, got, tc.busy)
		}
		end()
		if got := class(); got != tc.start {
			t.Errorf("started at %#x: ended at %#x", tc.start, got)
		}
	}
}
