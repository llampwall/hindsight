// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package awayspeed keeps programs at full speed while nobody is at the PC.
//
// Once nobody has touched mouse or keyboard for a while, Windows 11 runs every program on the slow
// cores of a processor that has fast and slow ones and leaves the fast ones idle ("user
// interaction-aware CPU power management"). What people walk away from is long work: the app's
// first setup, a map's first build, an export. Measured on a PC with 6 fast and 8 slow cores, 88
// minutes after the last input: all programs on the 8 slow ones, and the setup's icon step, 36 s
// before, took 4 to 6 minutes.
//
// A program that asks to keep its speed stays on the fast cores. A Keeper asks for its programs and
// everything they started (a child does not inherit it) while nobody is there and the PC is on
// mains power, and takes it back when somebody returns: then Windows' own choice is the right one,
// and work in the background must not take the fast cores from what the person does. Who plays with
// a controller or watches a film touches neither mouse nor keyboard, so while another program fills
// the screen somebody is there.
package awayspeed

import (
	"context"
	"time"
)

const (
	// after is well before Windows' own change, which came between 23 and 58 minutes after the last
	// input where it was seen.
	after = 2 * time.Minute
	// while somebody is there, only the time of the last input is looked at.
	thereEvery = 10 * time.Second

	// speed is the execution-speed bit of a process's power throttling.
	speed uint32 = 1
)

// qos is a process's power throttling as Windows keeps it: which behaviors the process settled
// itself (control) and which of those are throttled (state).
type qos struct{ control, state uint32 }

// process is one running process. A number (PID) is used again after its process ends, so a process
// is only the same one with the same start time.
type process struct {
	pid, parent uint32
	born        int64
}

// pc is what a Keeper sees of the PC and does to it.
type pc interface {
	idle() (time.Duration, bool) // since the last mouse or keyboard input; false when unread
	busy(mine []uint32) bool     // a program that is none of `mine` fills the screen
	mains() bool
	processes() ([]process, error)
	read(pid uint32) (qos, error)
	write(pid uint32, q qos) error
}

// Keeper asks Windows to keep the speed of some programs while nobody is at the PC.
type Keeper struct {
	roots   func() []uint32
	changed func(on bool, processes int)
	pc      pc

	asked map[uint32]int64 // the processes this asked for: number and start time
}

// New keeps the speed of the programs `roots` answers, and of everything they started. `changed` is
// told when the asking starts and when it ends, with the number of processes.
func New(roots func() []uint32, changed func(on bool, processes int)) *Keeper {
	return &Keeper{roots: roots, changed: changed, pc: thisPC()}
}

// Run looks until ctx ends, then gives back what it still asks for: for new processes every `every`
// while nobody is there. It returns at once where there is nothing to ask (off Windows).
func (k *Keeper) Run(ctx context.Context, every time.Duration) {
	if k.pc == nil {
		return
	}
	for {
		wait := thereEvery
		if k.step() {
			wait = every
		}
		select {
		case <-ctx.Done():
			k.end()
			return
		case <-time.After(wait):
		}
	}
}

// step looks once and asks for, or gives back, what the moment needs. It answers whether nobody is there.
func (k *Keeper) step() bool {
	if idle, ok := k.pc.idle(); ok && idle >= after && k.pc.mains() {
		if roots := k.roots(); !k.pc.busy(roots) {
			k.settle(roots)
			return true
		}
	}
	k.end()
	return false
}

// end gives back everything this asked for.
func (k *Keeper) end() { k.settle(nil) }

// settle asks for `roots` and all they started, and gives back what is no longer among them.
func (k *Keeper) settle(roots []uint32) {
	if len(roots) == 0 && len(k.asked) == 0 {
		return
	}
	all, err := k.pc.processes()
	if err != nil {
		return
	}
	now := map[uint32]int64{}
	for _, p := range tree(all, roots) {
		q, err := k.pc.read(p.pid)
		if err != nil {
			continue
		}
		if q.control&speed != 0 {
			// Settled already: by the last look, or by the process itself, which may want to be slow
			// (the browser's hidden pages).
			if born, mine := k.asked[p.pid]; mine && born == p.born && q.state&speed == 0 {
				now[p.pid] = p.born
			}
			continue
		}
		if k.pc.write(p.pid, qos{control: q.control | speed, state: q.state &^ speed}) == nil {
			now[p.pid] = p.born
		}
	}
	for _, p := range all {
		if born, mine := k.asked[p.pid]; !mine || born != p.born {
			continue
		}
		if _, still := now[p.pid]; still {
			continue
		}
		if q, err := k.pc.read(p.pid); err == nil && q.control&speed != 0 && q.state&speed == 0 {
			_ = k.pc.write(p.pid, qos{control: q.control &^ speed, state: q.state})
		}
	}
	was := len(k.asked)
	k.asked = now
	if (was == 0) != (len(now) == 0) {
		k.changed(len(now) > 0, max(was, len(now)))
	}
}

// tree is the running ones of `roots` and everything they started, each once. A child is younger
// than its parent: an older one's parent has ended, and its number is another process's now.
func tree(all []process, roots []uint32) []process {
	children := map[uint32][]process{}
	byPID := map[uint32]process{}
	for _, p := range all {
		byPID[p.pid] = p
		children[p.parent] = append(children[p.parent], p)
	}
	in := map[uint32]bool{}
	out := []process{}
	add := func(p process) {
		if !in[p.pid] {
			in[p.pid] = true
			out = append(out, p)
		}
	}
	for _, pid := range roots {
		if p, ok := byPID[pid]; ok && pid != 0 {
			add(p)
		}
	}
	for i := 0; i < len(out); i++ {
		for _, c := range children[out[i].pid] {
			if c.pid != 0 && c.born >= out[i].born {
				add(c)
			}
		}
	}
	return out
}
