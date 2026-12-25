// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// TestLedgerPingTypes: a ping's type follows its feed line (text id): one enemy and several are
// "enemy" with their count, the location line is "location"; a document written before the fix
// (one-enemy line stored with enemy false) still reads as one enemy.
func TestLedgerPingTypes(t *testing.T) {
	ptr := func(v int) *int { return &v }
	three, place := uint64(3), uint32(0x1a8f95f6)
	doc := &replay.ReplayDocument{FrameIntervalMS: 100, Pings: []replay.Ping{
		{T: 1, Event: true, Pinger: ptr(0), Enemy: true, Text: 0xfa73402f, Location: &place},
		{T: 2, Event: true, Pinger: ptr(1), Enemy: true, Kind: &three, Text: 0x34078605},
		{T: 3, Event: true, Pinger: ptr(2), Text: 0x5752b16e, Location: &place},
		{T: 4, Event: true, Pinger: ptr(3), Text: 0xfa73402f},
	}}
	b := &ledgerBuilder{doc: doc, interval: doc.FrameIntervalMS}
	b.pings()
	if len(b.events) != 4 {
		t.Fatalf("events %d, want 4", len(b.events))
	}
	want := []struct {
		typ     string
		enemies any
	}{{"enemy", 1}, {"enemy", 3}, {"location", nil}, {"enemy", 1}}
	for i, w := range want {
		e := b.events[i]
		if e.Type != w.typ || e.Facts["enemies"] != w.enemies {
			t.Errorf("ping %d: type %q enemies %v, want %q %v", i, e.Type, e.Facts["enemies"], w.typ, w.enemies)
		}
	}
	if b.events[2].Facts["location"] != place || b.events[2].Pos != nil {
		t.Errorf("location ping %+v: want its place and no marker", b.events[2])
	}
}
