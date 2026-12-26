// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build windows

package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// The lock is held by the process that took it or by the command it wraps, whichever still runs.
func TestLockLineNamesWhoHoldsIt(t *testing.T) {
	file := filepath.Join(t.TempDir(), "heavy.json")
	const taken = `{"token":"t","lane":"lane-a","what":"a build","pid":10,"job":{"pid":20}}`
	for _, c := range []struct {
		name, lock string
		live       []proc
		line, who  string
		pids       []int
	}{
		{"free", "", nil, "free", "", nil},
		{"both run", taken, []proc{p(10, 1, "node.exe", 0), p(20, 10, "cmd.exe", 1), p(30, 1, "x.exe", 0)}, "lane-a (a build)", "lane-a", []int{10, 20}},
		{"its wrapper was killed", taken, []proc{p(20, 10, "cmd.exe", 1)}, "lane-a (a build)", "lane-a", []int{20}},
		{"only what the command started is left", taken, []proc{p(21, 20, "go.exe", 2)}, "lane-a (a build)", "lane-a", []int{21}},
		{"nothing of it is left", taken, []proc{p(30, 1, "x.exe", 0)}, "free, the last job CRASHED", "", nil},
		{"its time is over", strings.Replace(taken, `"pid":10`, `"pid":10,"until":"2026-01-01T00:00:00Z"`, 1), []proc{p(10, 1, "node.exe", 0)}, "free", "", nil},
	} {
		if err := os.WriteFile(file, []byte(c.lock), 0o644); err != nil {
			t.Fatal(err)
		}
		live := map[int]proc{}
		for _, x := range c.live {
			live[x.PID] = x
		}
		line, who, holding := lockLine(file, live)
		slices.Sort(holding)
		if !strings.HasPrefix(line, c.line) || who != c.who || !slices.Equal(holding, c.pids) {
			t.Errorf("%s: %q, %q, %v; want %q, %q, %v", c.name, line, who, holding, c.line, c.who, c.pids)
		}
	}
}
