// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

var t0 = time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)

func at(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }

const appProfile = `"x" --type=gpu-process --user-data-dir="C:\u\AppData\Local\infinite-theater-3d\webview2\EBWebView"`

func p(pid, ppid int, name string, start float64) proc {
	return proc{PID: pid, PPID: ppid, Name: name, Start: at(start)}
}

func watching(cmds map[int]string) *watcher {
	return newWatcher(func(pid int) string { return cmds[pid] })
}

func read(sec float64, ps ...proc) *reading {
	return &reading{At: at(sec), MemFree: 40 * gb, MemTotal: 64 * gb, VideoAll: 16 * gb, VideoOK: true, VideoBy: map[int]int64{}, Procs: ps}
}

func running(proc) bool { return false }

func pids(ps []proc) (out []int) {
	for _, x := range ps {
		out = append(out, x.PID)
	}
	return out
}

func same(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// A job started from outside every session is named by its driver, with all it starts.
func TestJobIsNamedByItsDriver(t *testing.T) {
	w := watching(map[int]string{20: `"C:\nodejs\node.exe" "D:\queue\run-queue.mjs"`, 50: `node run-queue.mjs`})
	w.sessions[40] = "lane-a"
	w.learn(read(10, p(10, 1, "WmiPrvSE.exe", 1), p(20, 10, "node.exe", 2), p(30, 20, "pwsh.exe", 3), p(31, 30, "decode.exe", 4),
		p(40, 1, "claude.exe", 1), p(50, 40, "node.exe", 5)))
	for pid, want := range map[int]string{20: "film decode", 30: "film decode", 31: "film decode", 50: "lane-a"} {
		if got := w.who(pid); got != want {
			t.Errorf("who(%d) = %q, want %q", pid, got, want)
		}
	}
}

// The limits are written once for the lock and once here; they are the same numbers.
func TestLimitsMatchTheLock(t *testing.T) {
	b, err := os.ReadFile("../theater/heavyLib.mjs")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`LIMITS = \{ cpuPct: (\d+), freeMemGB: (\d+), freeVideoGB: (\d+) \}`).FindStringSubmatch(string(b))
	if m == nil {
		t.Fatal("LIMITS not found in heavyLib.mjs")
	}
	if got := []string{strconv.Itoa(limitCPUPct), strconv.Itoa(limitFreeMemGB), strconv.Itoa(limitVideoGB)}; strings.Join(got, " ") != strings.Join(m[1:], " ") {
		t.Fatalf("limits %v, heavyLib.mjs %v", got, m[1:])
	}
}

func TestWhoFollowsAChainWhoseShellHasEnded(t *testing.T) {
	w := watching(map[int]string{40: `node P:\x\.worktrees\some-work\web\vitest.mjs`})
	w.sessions = map[int]string{10: "lane-b"}
	claude, shell := p(10, 1, "claude.exe", 1), p(20, 10, "pwsh.exe", 2)
	w.learn(read(3, claude, shell))
	w.learn(read(6, claude, shell, p(30, 20, "node.exe", 4)))
	w.learn(read(9, claude, p(30, 20, "node.exe", 4), p(40, 30, "node.exe", 7)))
	if got := w.who(30); got != "lane-b" {
		t.Errorf("a child of an ended shell: %q", got)
	}
	if got := w.who(40); got != "lane-b in some-work" {
		t.Errorf("its child: %q", got)
	}
	w.sessions = map[int]string{10: "lane-c"}
	w.learn(read(12, claude, p(40, 30, "node.exe", 7)))
	if got := w.who(40); got != "lane-c in some-work" {
		t.Errorf("after the session was renamed: %q", got)
	}
}

func TestWhoSaysSoWhenTheChainIsBroken(t *testing.T) {
	w := watching(map[int]string{31: `node P:\x\pm2\lib\Daemon.js`})
	w.learn(read(3, p(31, 20, "node.exe", 2), p(5, 1, "explorer.exe", 0), p(6, 5, "chrome.exe", 1), p(7, 6, "chrome.exe", 2), p(30, 20, "node.exe", 2)))
	if got := w.who(7); got != "chrome.exe" {
		t.Errorf("a program the person started: %q", got)
	}
	if got := w.who(31); got != "node.exe Daemon.js 31, its parent is gone" {
		t.Errorf("an orphan's script: %q", got)
	}
	if got := w.who(30); got != "node.exe 30, its parent is gone" {
		t.Errorf("an orphan: %q", got)
	}
}

func TestLeftoversAreOnlyTheAppsWhoseAppIsGone(t *testing.T) {
	cmds := map[int]string{11: appProfile, 12: appProfile, 21: `--user-data-dir="C:\u\Other\EBWebView"`}
	app, browser, card := p(10, 1, "hindsight.exe", 1), p(11, 10, "msedgewebview2.exe", 2), p(12, 11, "msedgewebview2.exe", 3)
	for _, c := range []struct {
		name string
		ps   []proc
		want []int
	}{
		{"the app runs", []proc{app, browser, card}, nil},
		{"a build under another name runs", []proc{p(10, 1, "review.exe", 1), browser, card}, nil},
		{"the app is gone", []proc{browser, card}, []int{11, 12}},
		{"its PID went to a younger process", []proc{p(10, 1, "notepad.exe", 90), browser, card}, []int{11, 12}},
		{"another program's", []proc{p(21, 20, "msedgewebview2.exe", 2)}, nil},
	} {
		w := watching(cmds)
		r := read(100, c.ps...)
		w.learn(r)
		if got := pids(w.leftovers(r, running)); !same(got, c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
		if got := w.dueLeftovers(r, running); len(got) != 0 {
			t.Errorf("%s: stopped on one reading: %v", c.name, pids(got))
		}
		if got := pids(w.dueLeftovers(r, running)); !same(got, c.want) {
			t.Errorf("%s, second reading: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestStuckIsToldOnceAfterItsTime(t *testing.T) {
	// 11 is the app's, 14 another program's; both have ended.
	w := watching(map[int]string{11: appProfile, 12: appProfile, 14: `--user-data-dir="C:\u\Other\EBWebView"`})
	gone := func(x proc) bool { return x.PID == 11 || x.PID == 14 }
	told := 0
	for s := 0.0; s <= 90; s += 3 {
		r := read(s, p(11, 1, "msedgewebview2.exe", 0), p(12, 1, "msedgewebview2.exe", 0), p(13, 1, "node.exe", 0), p(14, 1, "msedgewebview2.exe", 0))
		w.learn(r)
		all, news, went := w.stuck(r, gone)
		told += len(news)
		if want := s >= stuckAfter.Seconds(); (len(all) == 1) != want || len(went) != 0 {
			t.Errorf("at %v s: %v, went %v", s, pids(all), went)
		}
	}
	if told != 1 {
		t.Errorf("told %d times", told)
	}
	// It goes after all, and its number is a younger process's: said once.
	r := read(93, p(11, 1, "msedgewebview2.exe", 92), p(12, 1, "msedgewebview2.exe", 0))
	w.learn(r)
	if _, _, went := w.stuck(r, running); len(went) != 1 || went[0] != "11 went by itself, 1m33s after its end" {
		t.Errorf("after it went: %v", went)
	}
	if _, _, went := w.stuck(r, running); len(went) != 0 {
		t.Errorf("said again: %v", went)
	}
}

// Speed is kept for the app and for the heavy job, by the processes everything else of theirs hangs under.
func TestFastAreTheAppAndTheLocksHolder(t *testing.T) {
	w := watching(nil)
	r := read(9, p(10, 1, "hindsight.exe", 1), p(11, 10, "msedgewebview2.exe", 2), p(20, 1, "claude.exe", 1), p(21, 20, "node.exe", 3), p(30, 1, "node.exe", 1))
	for _, c := range []struct {
		holder []int
		want   []uint32
	}{{nil, []uint32{10}}, {[]int{21}, []uint32{10, 21}}, {[]int{77}, []uint32{10}}} {
		if got := w.fast(r, c.holder); !slices.Equal(got, c.want) {
			t.Errorf("held by %v: %v, want %v", c.holder, got, c.want)
		}
	}
}

func TestALimitAlertsOnceUntilItClears(t *testing.T) {
	w := watching(nil)
	alerts := 0
	step := func(from, to float64, over bool) {
		for s := from; s < to; s += 3 {
			if a, _ := w.crossed("cpu", over, at(s)); a {
				alerts++
			}
		}
	}
	step(0, 6, true) // a short burst
	step(6, 60, false)
	if alerts != 0 {
		t.Fatalf("a burst alerted")
	}
	step(60, 120, true)
	step(120, 129, false) // under for a moment
	step(129, 150, true)
	if alerts != 1 {
		t.Fatalf("%d alerts, want 1", alerts)
	}
	step(150, 200, false)
	step(200, 230, true)
	if alerts != 2 {
		t.Fatalf("%d alerts after it cleared, want 2", alerts)
	}
}

func TestTheLogNamesOwnersAndOffenders(t *testing.T) {
	w := watching(nil)
	w.sessions = map[int]string{10: "lane-a"}
	r := read(3, p(10, 1, "claude.exe", 0), p(11, 10, "node.exe", 1), p(12, 10, "node.exe", 1), p(20, 19, "python.exe", 1))
	r.CPU = 95
	r.Procs[1].CPU, r.Procs[2].CPU, r.Procs[3].CPU = 30, 25, 20
	w.learn(r)
	line := w.line(r, "free")
	if !strings.Contains(line, "CPU 95%, 40.0 GB free, 16.0 GB video free | lock: free | lane-a: 55% 0.0 GB (node.exe 11); python.exe 20, its parent is gone: 20% 0.0 GB (python.exe 20); short-lived processes: 20%") {
		t.Errorf("line: %s", line)
	}
	c := checks(r)
	if !c[0].over || c[1].over || c[2].over {
		t.Fatalf("checks: %+v", c)
	}
	if got := w.offenders(r, c[0]); got != "node.exe 11 30.0% (lane-a); node.exe 12 25.0% (lane-a); python.exe 20 20.0% (python.exe 20, its parent is gone)" {
		t.Errorf("offenders: %s", got)
	}
}

func TestVideoMemoryIsExplainedByTheOneAppOrTheHolder(t *testing.T) {
	app := map[int]string{41: `x --user-data-dir="C:\a\infinite-theater-3d\webview2"`}
	make := func(by map[int]int64, procs ...proc) (*watcher, *reading) {
		w := watching(app)
		w.sessions = map[int]string{10: "lane-a"}
		r := read(3, procs...)
		r.VideoOK, r.VideoAll, r.VideoBy = true, 16*gb, by
		for _, n := range by {
			r.VideoUsed += n
		}
		w.learn(r)
		return w, r
	}
	host, view := p(40, 1, "hindsight.exe", 0), p(41, 40, "msedgewebview2.exe", 1)
	if w, r := make(map[int]int64{41: 10 * gb, 50: 2 * gb}, host, view, p(50, 1, "game.exe", 0)); !w.explained(r, "") {
		t.Error("one open app explains its own load")
	}
	if w, r := make(map[int]int64{41: 5 * gb, 50: 9 * gb}, host, view, p(50, 1, "game.exe", 0)); w.explained(r, "") {
		t.Error("what another program uses is not explained")
	}
	if w, r := make(map[int]int64{41: 10 * gb}, host, view, p(42, 1, "hindsight.exe", 0)); w.explained(r, "") {
		t.Error("two open apps are something to act on")
	}
	w, r := make(map[int]int64{11: 10 * gb}, p(10, 1, "claude.exe", 0), p(11, 10, "render.exe", 1))
	if !w.explained(r, "lane-a") || w.explained(r, "") {
		t.Error("the holder's own job explains it, only while it holds the lock")
	}
}

func TestLeftoversOfASharedBrowser(t *testing.T) {
	cmds := map[int]string{11: appProfile, 12: appProfile}
	first, second := p(10, 1, "hindsight.exe", 1), p(20, 1, "hindsight.exe", 50)
	browser, page := p(11, 10, "msedgewebview2.exe", 2), p(12, 11, "msedgewebview2.exe", 60)
	for _, c := range []struct {
		name  string
		ps    []proc
		ended int
		want  []int
	}{
		{"both copies run", []proc{first, second, browser, page}, 0, nil},
		{"the first closed", []proc{second, browser, page}, 0, nil},
		{"the second closed", []proc{first, browser, page}, 0, nil},
		{"a plain go build runs", []proc{p(20, 1, "infinite-theater-3d.exe", 50), browser, page}, 0, nil},
		{"both closed", []proc{browser, page}, 0, []int{11, 12}},
		{"the last copy has ended but is listed", []proc{second, browser, page}, 20, []int{11, 12}},
		{"a leftover that has ended is not told to end", []proc{browser, page}, 11, []int{12}},
	} {
		w := watching(cmds)
		ended := func(x proc) bool { return x.PID == c.ended }
		r := read(100, c.ps...)
		w.learn(r)
		if got := pids(w.leftovers(r, ended)); !same(got, c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
		w.dueLeftovers(r, ended)
		if got := pids(w.dueLeftovers(r, ended)); !same(got, c.want) {
			t.Errorf("%s: due %v, want %v", c.name, got, c.want)
		}
		if got := w.dueLeftovers(r, ended); len(got) != 0 {
			t.Errorf("%s: told twice: %v", c.name, pids(got))
		}
	}
}

func TestLearnKeepsNoLongCommandLine(t *testing.T) {
	w := watching(map[int]string{5: `node C:\x\.worktrees\a\` + strings.Repeat("y", 60000) + ".mjs"})
	w.learn(read(3, p(5, 1, "node.exe", 1)))
	if k := w.know[5]; len(k.script) > 128 || k.tree != "a" {
		t.Errorf("kept %d bytes of script, worktree %q", len(k.script), k.tree)
	}
}

func TestTheAppIsNobodysAndAReusedPIDNamesNobody(t *testing.T) {
	w := watching(map[int]string{41: appProfile})
	w.sessions = map[int]string{10: "lane-a", 11: "lane-b"}
	a, b := p(10, 1, "claude.exe", 0), p(11, 1, "claude.exe", 0)
	w.learn(read(3, a, b, p(20, 10, "pwsh.exe", 1)))
	w.learn(read(6, a, b))
	// 20 ended by 6; a launcher too short-lived to be seen had the number again and started 40 and 30.
	app, view := p(40, 20, "hindsight.exe", 9), p(41, 40, "msedgewebview2.exe", 10)
	w.learn(read(12, a, b, app, view, p(30, 20, "node.exe", 9)))
	if got := w.who(41); got != "the app 40" {
		t.Errorf("an app nobody saw opened: %q", got)
	}
	if got := w.who(30); got != "node.exe 30, its parent is gone" {
		t.Errorf("a child of a reused PID: %q", got)
	}
	// Opened by lane-b: named, and still not its load, also once the session has another name.
	w.learn(read(15, a, b, app, view, p(21, 11, "pwsh.exe", 13), p(50, 21, "hindsight.exe", 14)))
	if got := w.who(50); got != "the app 50, opened by lane-b" {
		t.Errorf("an app a session opened: %q", got)
	}
	w.sessions = map[int]string{10: "lane-c", 11: "lane-b"}
	w.learn(read(18, a, b, app, view))
	if got := w.who(41); got != "the app 40" {
		t.Errorf("after a rename: %q", got)
	}
}
