// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// The app's speed while nobody is at the PC. Once nobody has touched mouse or keyboard for a while,
// Windows 11 runs every program on the slow cores of a processor that has fast and slow ones and
// leaves the fast ones idle ("user interaction-aware CPU power management"). What people walk away
// from is this app's long work: the first setup, a map's first build, an export. Measured on a PC
// with 6 fast and 8 slow cores, 88 minutes after the last input: all programs on the 8 slow ones,
// and the setup's icon step, 36 s before, took 4 to 6 minutes.
//
// A program that asks to keep its speed stays on the fast cores. The app asks for itself and every
// process it started (a child does not inherit it) while nobody is there and the PC is on mains
// power, and takes it back when somebody returns: then Windows' own choice is the right one, and a
// build in the background must not take the fast cores from what the person does.

import (
	"context"
	"log/slog"
	"time"
)

const (
	awaySpeedEvery = 10 * time.Second
	// awaySpeedAfter is well before Windows' own change, which came between 23 and 58 minutes after
	// the last input where it was seen.
	awaySpeedAfter = 2 * time.Minute

	// qosSpeed is the execution-speed bit of a process's power throttling.
	qosSpeed uint32 = 1
)

// qos is a process's power throttling as Windows keeps it: which behaviors the process settled
// itself (control) and which of those are throttled (state).
type qos struct{ control, state uint32 }

// awaySpeed asks for the app's processes to keep their speed while nobody is at the PC.
type awaySpeed struct {
	idle  func() (time.Duration, bool) // since the last mouse or keyboard input; false when unread
	mains func() bool
	pids  func() ([]uint32, error) // the app and everything it started
	read  func(pid uint32) (qos, error)
	write func(pid uint32, q qos) error

	asked map[uint32]bool // the processes this asked for, of those that still run
}

// step looks once and asks for, or gives back, what the moment needs.
func (k *awaySpeed) step() {
	idle, ok := k.idle()
	away := ok && idle >= awaySpeedAfter && k.mains()
	if !away && len(k.asked) == 0 {
		return
	}
	pids, err := k.pids()
	if err != nil {
		return
	}
	if !away {
		for _, pid := range pids {
			if !k.asked[pid] {
				continue
			}
			if q, err := k.read(pid); err == nil && q.control&qosSpeed != 0 && q.state&qosSpeed == 0 {
				_ = k.write(pid, qos{control: q.control &^ qosSpeed, state: q.state})
			}
		}
		slog.Info("somebody is at the PC: the app's speed is Windows' choice again", "processes", len(k.asked))
		k.asked = nil
		return
	}
	first := len(k.asked) == 0
	now := make(map[uint32]bool, len(pids))
	for _, pid := range pids {
		q, err := k.read(pid)
		if err != nil {
			continue
		}
		if q.control&qosSpeed != 0 {
			// Settled already: by the last look, or by the process itself, which may want to be slow
			// (the browser's hidden pages).
			if k.asked[pid] && q.state&qosSpeed == 0 {
				now[pid] = true
			}
			continue
		}
		if k.write(pid, qos{control: q.control | qosSpeed, state: q.state &^ qosSpeed}) == nil {
			now[pid] = true
		}
	}
	k.asked = now
	if first && len(now) > 0 {
		slog.Info("nobody is at the PC: asked Windows to keep the app's speed", "processes", len(now))
	}
}

// run looks every awaySpeedEvery until ctx ends.
func (k *awaySpeed) run(ctx context.Context) {
	tick := time.NewTicker(awaySpeedEvery)
	defer tick.Stop()
	for {
		k.step()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
