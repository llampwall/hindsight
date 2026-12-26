// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"errors"
	"reflect"
	"testing"
	"time"
)

// fakePC is what the keeper sees of a PC: when somebody last touched it, its power, and the app's
// own processes with what each has settled about its speed.
type fakePC struct {
	idle    time.Duration
	battery bool
	procs   map[uint32]qos
	order   []uint32
	sets    int
}

func (p *fakePC) keeper() *awaySpeed {
	return &awaySpeed{
		idle:  func() (time.Duration, bool) { return p.idle, true },
		mains: func() bool { return !p.battery },
		pids:  func() ([]uint32, error) { return p.order, nil },
		read: func(pid uint32) (qos, error) {
			q, ok := p.procs[pid]
			if !ok {
				return qos{}, errors.New("gone")
			}
			return q, nil
		},
		write: func(pid uint32, q qos) error { p.sets++; p.procs[pid] = q; return nil },
	}
}

func (p *fakePC) add(pid uint32, q qos) {
	p.procs[pid] = q
	p.order = append(p.order, pid)
}

func newFakePC() *fakePC { return &fakePC{procs: map[uint32]qos{}} }

func TestAwaySpeedLeavesAPersonsPCAlone(t *testing.T) {
	p := newFakePC()
	p.add(10, qos{})
	p.idle = awaySpeedAfter - time.Second
	k := p.keeper()
	k.step()
	if p.sets != 0 {
		t.Fatalf("somebody is there: %d requests, want none", p.sets)
	}
}

func TestAwaySpeedAsksForEveryProcessWhileNobodyIsThere(t *testing.T) {
	p := newFakePC()
	p.add(10, qos{})
	p.add(11, qos{control: 4})           // the browser settled its timers itself
	p.add(12, qos{control: 5, state: 5}) // the browser wants this one slow
	p.idle = awaySpeedAfter
	k := p.keeper()
	k.step()
	want := map[uint32]qos{10: {control: qosSpeed}, 11: {control: 4 | qosSpeed}, 12: {control: 5, state: 5}}
	if !reflect.DeepEqual(p.procs, want) {
		t.Fatalf("away: %v, want %v", p.procs, want)
	}
	// Once settled nothing is asked again; a process started later is, and one the browser put back.
	before := p.sets
	k.step()
	if p.sets != before {
		t.Fatalf("a second look asked %d times more, want none", p.sets-before)
	}
	p.add(13, qos{})
	p.procs[11] = qos{control: 4}
	k.step()
	if p.procs[13] != (qos{control: qosSpeed}) || p.procs[11] != (qos{control: 4 | qosSpeed}) {
		t.Fatalf("a later look: %v", p.procs)
	}
}

func TestAwaySpeedGivesItBack(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*fakePC)
	}{
		{"somebody is back", func(p *fakePC) { p.idle = 0 }},
		{"on battery", func(p *fakePC) { p.battery = true }},
	} {
		p := newFakePC()
		p.add(10, qos{})
		p.add(11, qos{control: 4})
		p.add(12, qos{control: 5, state: 5})
		p.idle = time.Hour
		k := p.keeper()
		k.step()
		p.add(14, qos{control: qosSpeed}) // asked for speed itself: not ours to take back
		p.order = append([]uint32{}, 10, 11, 12, 14)
		tc.change(p)
		k.step()
		want := map[uint32]qos{10: {}, 11: {control: 4}, 12: {control: 5, state: 5}, 14: {control: qosSpeed}}
		if !reflect.DeepEqual(p.procs, want) {
			t.Errorf("%s: %v, want %v", tc.name, p.procs, want)
		}
		before := p.sets
		k.step()
		if p.sets != before {
			t.Errorf("%s: a second look asked again", tc.name)
		}
	}
}

// A process that ended and whose number now belongs to another program is not touched.
func TestAwaySpeedForgetsEndedProcesses(t *testing.T) {
	p := newFakePC()
	p.add(10, qos{})
	p.add(11, qos{})
	p.idle = time.Hour
	k := p.keeper()
	k.step()
	p.order = []uint32{10}
	p.procs[11] = qos{control: qosSpeed} // somebody else's now
	p.idle = 0
	k.step()
	if p.procs[11] != (qos{control: qosSpeed}) {
		t.Fatalf("a process outside the app was changed: %v", p.procs[11])
	}
}
