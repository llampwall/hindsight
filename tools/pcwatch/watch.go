// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Command pcwatch runs hidden on a PC several sessions share and does five things: it logs the
// load and which session it belongs to, names who is over the limits, stops an app's leftover
// WebView2 processes, reports a process that has ended but will not go, and keeps the heavy job
// and the app at full speed while nobody is at the PC (internal/awayspeed). `theater.mjs watch`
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
	"slices"
	"sort"
	"strings"
	"time"
)

// The limits, the same as LIMITS in tools/theater/heavyLib.mjs (a test compares them).
const (
	limitCPUPct    = 50
	limitFreeMemGB = 16
	limitVideoGB   = 8
)

const (
	every    = 3 * time.Second
	overFor  = 9 * time.Second  // over a limit this long before it is an alert
	clearFor = 30 * time.Second // back under it this long before it can alert again
	// An app's process holds gigabytes and needs its time to go: all 14 that were told after 10 s
	// between two restarts of a PC went by themselves.
	stuckAfter  = time.Minute
	forgetAfter = time.Hour // how long an ended process still explains its children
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
	app     bool   // a WebView2 process on the app's own profile
	unread  bool   // a WebView2 process whose command line Windows would not say
	script  string // the script its command line names
	tree    string // the worktree its command line names
	session string
	top     string
	inApp   bool // the app itself, or a process under it
	seen    time.Time
	gone    time.Time // the first reading without it
}

type watcher struct {
	know     map[int]*known
	sessions map[int]string // a session's PID and name
	suspects map[int]time.Time
	tried    map[int]time.Time // leftovers told to end: never told twice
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
	return &watcher{know: map[int]*known{}, sessions: map[int]string{}, suspects: map[int]time.Time{}, tried: map[int]time.Time{}, ended: map[int]endedProc{},
		limits: map[string]*limitState{}, cmdOf: cmdOf}
}

// sameStart: every start time here is the same field of the same kernel record, so it is exact.
func sameStart(a, b time.Time) bool { return a.Equal(b) }

// parent is the process that started k, or nil: never seen, its PID now belongs to a younger one, or it
// had ended before k started, so the PID was already another's, too short-lived to be seen.
func (w *watcher) parent(k *known) *known {
	p := w.know[k.PPID]
	if p == nil || p.PID == k.PID || p.Start.After(k.Start) || (!p.gone.IsZero() && k.Start.After(p.gone)) {
		return nil
	}
	return p
}

// jobs names a long job started outside every session, by its driver script: everything under the
// driver is shown under that name.
var jobs = map[string]string{"run-queue.mjs": "film decode"}

var shells = regexp.MustCompile(`(?i)^(explorer|services|wininit|winlogon|svchost|smss|csrss|System)(\.exe)?$`)
var script = regexp.MustCompile(`(?i)[\w.-]+\.(m?js|cjs|ts|py|ps1|cmd|bat)\b`)
var worktree = regexp.MustCompile(`(?i)\\\.worktrees\\([^\\"' ]+)`)

// read keeps what a command line says and not the line, which can be 64 KB.
func (k *known) read(cmd string) {
	if isWebView(k.Name) {
		k.app, k.unread = profile.MatchString(cmd), cmd == ""
	}
	short := func(s string) string { return strings.Clone(s[:min(len(s), 128)]) }
	k.script = short(script.FindString(cmd))
	if m := worktree.FindStringSubmatch(cmd); m != nil {
		k.tree = short(m[1])
	}
}

// learn takes in a reading: who is new, whose child it is, and so which session it belongs to.
func (w *watcher) learn(r *reading) {
	byPID := map[int]bool{}
	fresh := []*known{}
	for _, p := range r.Procs {
		byPID[p.PID] = true
		k := w.know[p.PID]
		if k == nil || !sameStart(k.Start, p.Start) {
			k = &known{proc: p}
			k.read(w.cmdOf(p.PID))
			w.know[p.PID] = k
			fresh = append(fresh, k)
		}
		k.proc, k.seen, k.gone = p, r.At, time.Time{}
	}
	for pid, k := range w.know {
		if !byPID[pid] && k.gone.IsZero() {
			k.gone = r.At
		}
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
				if c != k && !c.inApp && c.session == old && w.under(c, k) {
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
	// The app is nobody's: sessions take turns with it, so the one that opened it is only named.
	if up != nil && up.inApp {
		k.inApp, k.top = true, up.top
		return
	}
	if isHost(k.Name) {
		k.inApp, k.top = true, fmt.Sprintf("the app %d", k.PID)
		if up != nil && up.session != "" {
			k.top += ", opened by " + up.session
		}
		return
	}
	switch {
	case w.sessions[k.PID] != "":
		k.session = w.sessions[k.PID]
	case up != nil && up.session != "":
		k.session = up.session
	case jobs[strings.ToLower(k.script)] != "":
		k.session = jobs[strings.ToLower(k.script)]
	}
	switch {
	case up == nil && !shells.MatchString(k.Name):
		what := k.Name
		if k.script != "" {
			what += " " + k.script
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
	if k.tree != "" {
		name += " in " + k.tree
	}
	return name
}

var profile = regexp.MustCompile(`(?i)\\infinite-theater-3d\\webview2`)

func isWebView(name string) bool { return strings.EqualFold(name, "msedgewebview2.exe") }

// leftovers are the app's WebView2 processes whose app is gone: the parent chain ends in a process
// that is not running. A living parent under any name keeps them. Two copies of the app on one
// profile share one browser, whose parent is whichever started first, so while any copy runs a
// missing parent proves nothing and there are no leftovers.
func (w *watcher) leftovers(r *reading, hasEnded func(proc) bool) []proc {
	live := map[int]proc{}
	for _, p := range r.Procs {
		if isHost(p.Name) && !hasEnded(p) {
			return nil
		}
		live[p.PID] = p
	}
	out := []proc{}
	for _, p := range r.Procs {
		k := w.know[p.PID]
		if k == nil || !k.app || hasEnded(p) {
			continue
		}
		top := p
		for i := 0; i < 64 && isWebView(top.Name); i++ {
			up, ok := live[top.PPID]
			if !ok || up.PID == top.PID || up.Start.After(top.Start) {
				out = append(out, p)
				break
			}
			top = up
		}
	}
	return out
}

// dueLeftovers are the leftovers that were leftovers in the reading before too, each only once.
func (w *watcher) dueLeftovers(r *reading, hasEnded func(proc) bool) []proc {
	now := map[int]time.Time{}
	due := []proc{}
	for _, p := range w.leftovers(r, hasEnded) {
		if was, ok := w.tried[p.PID]; ok && sameStart(was, p.Start) {
			continue
		}
		now[p.PID] = p.Start
		if was, ok := w.suspects[p.PID]; ok && sameStart(was, p.Start) {
			due = append(due, p)
			w.tried[p.PID] = p.Start
		}
	}
	w.suspects = now
	return due
}

// stuck are the app's processes (or a WebView2 nobody can read) that ended (`hasEnded`) stuckAfter ago and are still listed. `news`
// are the ones not told before, `went` the told ones that have gone since, with the time that took.
func (w *watcher) stuck(r *reading, hasEnded func(proc) bool) (all, news []proc, went []string) {
	now := map[int]endedProc{}
	for _, p := range r.Procs {
		k := w.know[p.PID]
		if !(isHost(p.Name) || (k != nil && (k.app || k.unread))) || !hasEnded(p) {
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
	for pid, e := range w.ended {
		if n, still := now[pid]; e.told && !(still && sameStart(n.start, e.start)) {
			went = append(went, fmt.Sprintf("%d went by itself, %s after its end", pid, r.At.Sub(e.since).Round(time.Second)))
		}
	}
	w.ended = now
	return all, news, went
}

// fast are the processes whose speed is kept while nobody is at the PC, each with all it started:
// the app, and whoever holds the heavy-job lock.
func (w *watcher) fast(r *reading, holder []int) []uint32 {
	out := []uint32{}
	for _, p := range r.Procs {
		if isHost(p.Name) || slices.Contains(holder, p.PID) {
			out = append(out, uint32(p.PID))
		}
	}
	return out
}

// host is the app's own program under any name a build of it has had, as HOST in heavyLib.mjs.
var host = regexp.MustCompile(`(?i)^(hindsight|installation-08|infinite-theater-3d)`)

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

// explained says whether the low video memory comes from what the lock's holder runs, or from the
// one app that is open: without theirs there would be enough. Two open apps explain nothing.
func (w *watcher) explained(r *reading, holder string) bool {
	apps, app, held := 0, int64(0), int64(0)
	for _, p := range r.Procs {
		k := w.know[p.PID]
		switch {
		case isHost(p.Name):
			apps++
			app += r.VideoBy[p.PID]
		case k != nil && k.app:
			app += r.VideoBy[p.PID]
		case k != nil && holder != "" && k.session == holder:
			held += r.VideoBy[p.PID]
		}
	}
	if apps == 1 {
		held += app
	}
	return r.VideoAll-r.VideoUsed+held >= min(limitVideoGB*gb, r.VideoAll/2)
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
