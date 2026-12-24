// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

import (
	"testing"

	"golang.org/x/sys/windows"
)

func TestOutputWindowRect(t *testing.T) {
	wa := windows.Rect{Left: 0, Top: 0, Right: 2560, Bottom: 1400}
	for _, tc := range []struct {
		name      string
		left, top int32
		want      windows.Rect
	}{
		{"kept where it is", 100, 50, windows.Rect{Left: 100, Top: 50, Right: 2036, Bottom: 1169}},
		{"nudged back on", 2000, -30, windows.Rect{Left: 624, Top: 0, Right: 2560, Bottom: 1119}},
	} {
		if got, ok := outputWindowRect(wa, tc.left, tc.top, 1920, 1080, 16, 39); !ok || got != tc.want {
			t.Errorf("%s: got %+v (fits=%v), want %+v", tc.name, got, ok, tc.want)
		}
	}
	if _, ok := outputWindowRect(windows.Rect{Right: 1920, Bottom: 1040}, 0, 0, 1920, 1080, 16, 39); ok {
		t.Error("a window larger than the work area is said to fit")
	}
}
