// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package awayspeed

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"sort"
	"testing"
	"time"
)

// fakePC is what a Keeper sees of a PC: when somebody last touched it, its power, and its
// processes with what each has settled about its speed.
type fakePC struct {
	away    time.Duration
	front   uint32 // whose window fills the screen; 0 none
	battery bool
	procs   []process
	set     map[uint32]qos
	writes  int
	lists   int
}

func (p *fakePC) idle() (time.Duration, bool)   { return p.away, true }
func (p *fakePC) busy(mine []uint32) bool       { return p.front != 0 && !slices.Contains(mine, p.front) }
func (p *fakePC) mains() bool                   { return !p.battery }
func (p *fakePC) processes() ([]process, error) { p.lists++; return p.procs, nil }
func (p *fakePC) read(pid uint32) (qos, error) {
	q, ok := p.set[pid]
	if !ok {
		return qos{}, errors.New("gone")
	}
	return q, nil
}
func (p *fakePC) write(pid uint32, q qos) error { p.writes++; p.set[pid] = q; return nil }

func (p *fakePC) add(pid, parent uint32, born int64, q qos) {
	p.procs = append(p.procs, process{pid, parent, born})
	p.set[pid] = q
}

func (p *fakePC) end(pid uint32) {
	for i, x := range p.procs {
		if x.pid == pid {
			p.procs = append(p.procs[:i:i], p.procs[i+1:]...)
			break
		}
	}
	delete(p.set, pid)
}

// app is a PC with one app: 10 started 11 (which settled its timers itself) and 12 (which wants to
// be slow), as the browser does. 90 is somebody else's.
func app(away time.Duration) (*fakePC, *Keeper, *[]string) {
	p := &fakePC{away: away, set: map[uint32]qos{}}
	p.add(10, 1, 100, qos{})
	p.add(11, 10, 110, qos{control: 4})
	p.add(12, 11, 120, qos{control: 5, state: 5})
	p.add(90, 1, 90, qos{})
	said := &[]string{}
	k := &Keeper{pc: p, roots: func() []uint32 { return []uint32{10} }, changed: func(on bool, n int) {
		*said = append(*said, map[bool]string{true: "on", false: "off"}[on]+" "+string(rune('0'+n)))
	}}
	return p, k, said
}

func same(t *testing.T, when string, got, want map[uint32]qos) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%s: %v, want %v", when, got, want)
	}
}

func TestLeavesAPersonsPCAlone(t *testing.T) {
	p, k, said := app(after - time.Second)
	if k.step() {
		t.Error("somebody is there, and it says nobody is")
	}
	if p.writes != 0 || p.lists != 0 || len(*said) != 0 {
		t.Fatalf("somebody is there: %d requests, %d looks at the processes, said %v; want none", p.writes, p.lists, *said)
	}
}

// Somebody plays a game with a controller: hours without mouse or keyboard, and the game keeps the
// fast cores. The app's own window over the whole screen is no reason.
func TestLeavesAGameAlone(t *testing.T) {
	p, k, _ := app(time.Hour)
	p.front = 90
	if k.step() || p.writes != 0 {
		t.Errorf("a game fills the screen: %d requests, want none", p.writes)
	}
	p.front = 10
	if !k.step() || p.set[10] != (qos{control: speed}) {
		t.Errorf("the app fills the screen: %v", p.set)
	}
}

func TestAsksForTheProgramAndAllItStarted(t *testing.T) {
	p, k, said := app(after)
	if !k.step() {
		t.Error("nobody is there, and it says somebody is")
	}
	want := map[uint32]qos{10: {control: speed}, 11: {control: 4 | speed}, 12: {control: 5, state: 5}, 90: {}}
	same(t, "away", p.set, want)
	// Once settled nothing is asked again; a process started later is, and one the browser put back.
	before := p.writes
	k.step()
	if p.writes != before {
		t.Fatalf("a second look asked %d times more, want none", p.writes-before)
	}
	p.add(13, 12, 130, qos{})
	p.set[11] = qos{control: 4}
	k.step()
	want[13] = qos{control: speed}
	same(t, "a later look", p.set, want)
	if !reflect.DeepEqual(*said, []string{"on 2"}) {
		t.Errorf("said %v, want one line with 2 processes", *said)
	}
}

func TestGivesItBack(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*fakePC, *Keeper)
	}{
		{"somebody is back", func(p *fakePC, _ *Keeper) { p.away = 0 }},
		{"on battery", func(p *fakePC, _ *Keeper) { p.battery = true }},
		{"a game fills the screen", func(p *fakePC, _ *Keeper) { p.front = 90 }},
		{"the program is no longer one of them", func(_ *fakePC, k *Keeper) { k.roots = func() []uint32 { return nil } }},
		{"the keeper ends", nil},
	} {
		p, k, said := app(time.Hour)
		k.step()
		p.add(14, 10, 140, qos{control: speed}) // asked for speed itself: not ours to take back
		if tc.change == nil {
			k.end()
		} else {
			tc.change(p, k)
			k.step()
		}
		same(t, tc.name, p.set, map[uint32]qos{10: {}, 11: {control: 4}, 12: {control: 5, state: 5}, 14: {control: speed}, 90: {}})
		before := p.writes
		k.step()
		if tc.change != nil && p.writes != before {
			t.Errorf("%s: a second look asked again", tc.name)
		}
		if len(*said) < 2 || (*said)[1] != "off 2" {
			t.Errorf("%s: said %v", tc.name, *said)
		}
	}
}

// A process that ended and whose number now belongs to another program is not touched.
func TestForgetsEndedProcesses(t *testing.T) {
	p, k, _ := app(time.Hour)
	k.step()
	p.end(11)
	p.add(11, 1, 500, qos{control: speed}) // somebody else's now
	p.away = 0
	k.step()
	if p.set[11] != (qos{control: speed}) || p.set[10] != (qos{}) {
		t.Fatalf("back: %v", p.set)
	}
}

func TestTreeKeepsToTheProgramsOwn(t *testing.T) {
	all := []process{{0, 0, 0}, {4, 0, 1}, {10, 4, 100}, {11, 10, 110}, {12, 11, 120}, {13, 10, 50}, {20, 4, 100}, {21, 20, 130}, {30, 31, 10}, {31, 30, 10}}
	for _, tc := range []struct {
		roots []uint32
		want  []int
	}{
		{[]uint32{10}, []int{10, 11, 12}}, // 13 is older than 10: started by a process that had this number before
		{[]uint32{10, 20, 11}, []int{10, 11, 12, 20, 21}},
		{[]uint32{77, 0}, []int{}},
		{[]uint32{30}, []int{30, 31}}, // a loop ends
		{nil, []int{}},
	} {
		got := []int{}
		for _, p := range tree(all, tc.roots) {
			got = append(got, int(p.pid))
		}
		sort.Ints(got)
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("tree of %v: %v, want %v", tc.roots, got, tc.want)
		}
	}
}

func TestRunGivesBackWhenItEnds(t *testing.T) {
	p, k, _ := app(time.Hour)
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { k.Run(ctx, time.Millisecond); close(done) }()
	time.Sleep(20 * time.Millisecond)
	stop()
	<-done
	if p.set[10] != (qos{}) || p.writes < 4 {
		t.Fatalf("after the end: %v, %d requests", p.set, p.writes)
	}
	(&Keeper{}).Run(context.Background(), time.Millisecond) // nothing to ask on this system: returns
}
