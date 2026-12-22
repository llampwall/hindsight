// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Command pcwatch runs hidden on a PC several sessions share and does four things: it logs the
// load and which session it belongs to, names who is over the limits, stops an app's leftover
// WebView2 processes, and reports a process that has ended but will not go. `theater.mjs watch`
// starts, stops and reads it.
//
// It is built as a GUI program (-H=windowsgui), so neither it nor its one child ever has a console.
// It reads Windows directly and starts nothing else. The child asks the graphics counters: a hung
// driver can hang that read, so it is given 3 s, and a child that will not end is never replaced.
//
// This file is the rules, without Windows; main_windows.go reads and acts.
package main

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
)

// The limits, the same as LIMITS in tools/theater/heavyLib.mjs (a test compares them).
const (
	limitCPUPct    = 50
	limitFreeMemGB = 20
	limitVideoGB   = 8
)

const (
	every       = 3 * time.Second
	overFor     = 9 * time.Second  // over a limit this long before it is an alert
	clearFor    = 30 * time.Second // back under it this long before it can alert again
	stuckAfter  = 10 * time.Second
	forgetAfter = 6 * time.Hour // how long an ended process still explains its children
	keepDays    = 14
	gb          = 1 << 30
)

// proc is one process of one reading. CPU is its share of the whole PC since the last reading.
type proc struct {
	PID, PPID int
	Name      string
	Start     time.Time
	CPUTime   time.Duration
	Mem       int64
	Handles   int
	CPU       float64
}

// reading is the PC at one moment. VideoOK is false when the graphics counters did not answer.
type reading struct {
	At                  time.Time
	CPU                 float64
	MemFree, MemTotal   int64
	VideoUsed, VideoAll int64
	VideoOK             bool
	VideoBy             map[int]int64
	Procs               []proc
}

// known is what is remembered of a process, after its end too: a chain through a shell that has
// already exited still leads to its session.
type known struct {
	proc
	cmd     string
	session string
	top     string
	seen    time.Time
}

type watcher struct {
	know     map[int]*known
	sessions map[int]string // a session's PID and name
	suspects map[int]time.Time
	ended    map[int]endedProc
	limits   map[string]*limitState
	cmdOf    func(pid int) string
}

type endedProc struct {
	start, since time.Time
	told         bool
}

type limitState struct {
	over, under time.Time
	active      bool
}

func newWatcher(cmdOf func(int) string) *watcher {
	return &watcher{know: map[int]*known{}, sessions: map[int]string{}, suspects: map[int]time.Time{}, ended: map[int]endedProc{},
		limits: map[string]*limitState{}, cmdOf: cmdOf}
}

func sameStart(a, b time.Time) bool {
	d := a.Sub(b)
	return d < 1500*time.Millisecond && d > -1500*time.Millisecond
}

// parent is the process that started k, or nil: never seen, or its PID now belongs to a younger one.
func (w *watcher) parent(k *known) *known {
	p := w.know[k.PPID]
	if p == nil || p.PID == k.PID || p.Start.After(k.Start.Add(1500*time.Millisecond)) {
		return nil
	}
	return p
}

var shells = regexp.MustCompile(`(?i)^(explorer|services|wininit|winlogon|svchost|smss|csrss|System)(\.exe)?$`)
var script = regexp.MustCompile(`(?i)[\w.-]+\.(m?js|cjs|ts|py|ps1|cmd|bat)\b`)
var worktree = regexp.MustCompile(`(?i)\\\.worktrees\\([^\\"' ]+)`)

// learn takes in a reading: who is new, whose child it is, and so which session it belongs to.
func (w *watcher) learn(r *reading) {
	byPID := map[int]bool{}
	fresh := []*known{}
	for _, p := range r.Procs {
		byPID[p.PID] = true
		k := w.know[p.PID]
		if k == nil || !sameStart(k.Start, p.Start) {
			k = &known{proc: p, cmd: w.cmdOf(p.PID)}
			w.know[p.PID] = k
			fresh = append(fresh, k)
		}
		k.proc, k.seen = p, r.At
	}
	sort.Slice(fresh, func(i, j int) bool { return fresh[i].Start.Before(fresh[j].Start) })
	for _, k := range fresh {
		w.place(k)
	}
	for pid, k := range w.know {
		if name := w.sessions[pid]; name != "" && byPID[pid] && k.session != name {
			// A session's name arrives, or changes, after its processes were seen.
			old := k.session
			k.session = name
			for _, c := range w.know {
				if c != k && c.session == old && w.under(c, k) {
					c.session = name
				}
			}
		}
		if !byPID[pid] && r.At.Sub(k.seen) > forgetAfter {
			delete(w.know, pid)
		}
	}
}

func (w *watcher) under(c, top *known) bool {
	for i := 0; c != nil && i < 64; i++ {
		if c == top {
			return true
		}
		c = w.parent(c)
	}
	return false
}

func (w *watcher) place(k *known) {
	up := w.parent(k)
	switch {
	case w.sessions[k.PID] != "":
		k.session = w.sessions[k.PID]
	case up != nil && up.session != "":
		k.session = up.session
	}
	switch {
	case up == nil && !shells.MatchString(k.Name):
		what := k.Name
		if m := script.FindString(k.cmd); m != "" {
			what += " " + m
		}
		k.top = fmt.Sprintf("%s %d, its parent is gone", what, k.PID)
	case up == nil || shells.MatchString(up.Name):
		k.top = k.Name
	default:
		k.top = up.top
	}
}

// who names whose a process is: its session, or the program its chain starts from.
func (w *watcher) who(pid int) string {
	k := w.know[pid]
	if k == nil {
		return "unknown"
	}
	name := k.session
	if name == "" {
		name = k.top
	}
	if m := worktree.FindStringSubmatch(k.cmd); m != nil {
		name += " in " + m[1]
	}
	return name
}

var profile = regexp.MustCompile(`(?i)\\infinite-theater-3d\\webview2`)

func isWebView(name string) bool { return strings.EqualFold(name, "msedgewebview2.exe") }

// leftovers are the app's WebView2 processes whose app is gone: the parent chain ends in a process
// that is not running. A living parent under any name keeps them.
func (w *watcher) leftovers(r *reading) []proc {
	live := map[int]proc{}
	for _, p := range r.Procs {
		live[p.PID] = p
	}
	out := []proc{}
	for _, p := range r.Procs {
		k := w.know[p.PID]
		if !isWebView(p.Name) || k == nil || !profile.MatchString(k.cmd) {
			continue
		}
		top := p
		for i := 0; i < 64 && isWebView(top.Name); i++ {
			up, ok := live[top.PPID]
			if !ok || up.PID == top.PID || up.Start.After(top.Start.Add(1500*time.Millisecond)) {
				out = append(out, p)
				break
			}
			top = up
		}
	}
	return out
}

// dueLeftovers are the leftovers that were leftovers in the reading before too.
func (w *watcher) dueLeftovers(r *reading) []proc {
	now := map[int]time.Time{}
	due := []proc{}
	for _, p := range w.leftovers(r) {
		now[p.PID] = p.Start
		if was, ok := w.suspects[p.PID]; ok && sameStart(was, p.Start) {
			due = append(due, p)
		}
	}
	w.suspects = now
	return due
}

// stuck are the app processes that ended (`hasEnded`) stuckAfter ago and are still listed. `news`
// are the ones not told before.
func (w *watcher) stuck(r *reading, hasEnded func(proc) bool) (all, news []proc) {
	now := map[int]endedProc{}
	for _, p := range r.Procs {
		if !(isWebView(p.Name) || isHost(p.Name)) || !hasEnded(p) {
			continue
		}
		e, ok := w.ended[p.PID]
		if !ok || !sameStart(e.start, p.Start) {
			e = endedProc{start: p.Start, since: r.At}
		}
		if r.At.Sub(e.since) >= stuckAfter {
			all = append(all, p)
			if !e.told {
				news = append(news, p)
				e.told = true
			}
		}
		now[p.PID] = e
	}
	w.ended = now
	return all, news
}

var host = regexp.MustCompile(`(?i)^(hindsight|installation-08)(-broadcast)?\.exe$`)

func isHost(name string) bool { return host.MatchString(name) }

// crossed keeps one limit's state: `alert` once when it has been over for overFor; `active` until
// it has been back under for clearFor.
func (w *watcher) crossed(name string, over bool, at time.Time) (alert, active bool) {
	s := w.limits[name]
	if s == nil {
		s = &limitState{}
		w.limits[name] = s
	}
	if over {
		s.under = time.Time{}
		if s.over.IsZero() {
			s.over = at
		}
		if !s.active && at.Sub(s.over) >= overFor {
			s.active = true
			return true, true
		}
		return false, s.active
	}
	s.over = time.Time{}
	if s.under.IsZero() {
		s.under = at
	}
	if s.active && at.Sub(s.under) >= clearFor {
		s.active = false
	}
	return false, s.active
}

type limitCheck struct {
	name, text string
	over       bool
	by         func(proc) float64 // what each process has of it
	unit       string
}

func gbs(n int64) string { return fmt.Sprintf("%.1f GB", float64(n)/gb) }

// checks are the limits on this reading. A PC too small for them gets smaller ones, as in heavyLib.mjs.
func checks(r *reading) []limitCheck {
	memMin := min(limitFreeMemGB*gb, r.MemTotal/3)
	mem := func(p proc) float64 { return float64(p.Mem) / gb }
	out := []limitCheck{
		{"cpu", fmt.Sprintf("CPU %.0f%% is over %d%%", r.CPU, limitCPUPct), r.CPU > limitCPUPct, func(p proc) float64 { return p.CPU }, "%"},
		{"memory", fmt.Sprintf("%s memory free is under %s", gbs(r.MemFree), gbs(memMin)), r.MemFree < memMin, mem, " GB"},
	}
	if r.VideoOK && r.VideoAll > 0 {
		free, least := r.VideoAll-r.VideoUsed, min(limitVideoGB*gb, r.VideoAll/2)
		out = append(out, limitCheck{"video", fmt.Sprintf("%s video memory free is under %s", gbs(free), gbs(least)), free < least,
			func(p proc) float64 { return float64(r.VideoBy[p.PID]) / gb }, " GB"})
	}
	return out
}

// share is one owner's part of the load.
type share struct {
	who   string
	cpu   float64
	mem   int64
	procs []proc
}

// owners are the load by session (or program), the biggest first.
func (w *watcher) owners(r *reading) []share {
	by := map[string]*share{}
	for _, p := range r.Procs {
		if p.PID == 0 {
			continue
		}
		name := w.who(p.PID)
		s := by[name]
		if s == nil {
			s = &share{who: name}
			by[name] = s
		}
		s.cpu += p.CPU
		s.mem += p.Mem
		s.procs = append(s.procs, p)
	}
	out := make([]share, 0, len(by))
	for _, s := range by {
		sort.Slice(s.procs, func(i, j int) bool { return s.procs[i].CPU > s.procs[j].CPU })
		out = append(out, *s)
	}
	weigh := func(s share) float64 { return s.cpu + 2*float64(s.mem)/gb }
	sort.Slice(out, func(i, j int) bool {
		if a, b := weigh(out[i]), weigh(out[j]); a != b {
			return a > b
		}
		return out[i].who < out[j].who
	})
	return out
}

// line is the log's one line for a reading.
func (w *watcher) line(r *reading, lock string) string {
	video := "video memory: no answer"
	if r.VideoOK {
		video = gbs(r.VideoAll-r.VideoUsed) + " video free"
	}
	parts := []string{}
	for _, s := range w.owners(r) {
		if len(parts) == 4 || (s.cpu < 2 && s.mem < 2*gb) {
			break
		}
		p := s.procs[0]
		parts = append(parts, fmt.Sprintf("%s: %.0f%% %s (%s %d)", s.who, s.cpu, gbs(s.mem), p.Name, p.PID))
	}
	// What no listed process used: processes that came and went between two readings.
	named := 0.0
	for _, p := range r.Procs {
		if p.PID != 0 {
			named += p.CPU
		}
	}
	if r.CPU-named >= 10 {
		parts = append(parts, fmt.Sprintf("short-lived processes: %.0f%%", r.CPU-named))
	}
	return fmt.Sprintf("CPU %.0f%%, %s free, %s | lock: %s | %s", r.CPU, gbs(r.MemFree), video, lock, strings.Join(parts, "; "))
}

// offenders names the three processes with the most of what ran over.
func (w *watcher) offenders(r *reading, c limitCheck) string {
	ps := []proc{}
	for _, p := range r.Procs {
		if p.PID != 0 && c.by(p) > 0 {
			ps = append(ps, p)
		}
	}
	sort.SliceStable(ps, func(i, j int) bool { return c.by(ps[i]) > c.by(ps[j]) })
	parts := []string{}
	for _, p := range ps[:min(3, len(ps))] {
		parts = append(parts, fmt.Sprintf("%s %d %.1f%s (%s)", p.Name, p.PID, c.by(p), c.unit, w.who(p.PID)))
	}
	return strings.Join(parts, "; ")
}
