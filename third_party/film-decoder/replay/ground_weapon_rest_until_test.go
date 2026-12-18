// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package replay

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// A pad weapon created at rest and knocked off later rests on its pad until its track's first
// sample; a dropped weapon, or a track that starts with the creation, never rests first.
func TestGwRestUntilPadWeaponKnockedLater(t *testing.T) {
	const t0 = 1_000_000
	track := func(first uint64) types.ProjectileTrack {
		return types.ProjectileTrack{Pts: []types.ProjectileSample{{TimestampUS: first}, {TimestampUS: first + 500_000}}}
	}
	if got := gwRestUntil(gwClassSpawned, t0, track(75_000_000), true); got != 75_000_000 {
		t.Fatalf("knocked pad weapon: RestUntil = %d, want 75000000", got)
	}
	if got := gwRestUntil(gwClassSpawned, t0, track(t0+gwPickupTrackTolUS), true); got != 0 {
		t.Fatalf("track within the creation tolerance: RestUntil = %d, want 0", got)
	}
	if got := gwRestUntil(gwClassDropped, t0, track(75_000_000), true); got != 0 {
		t.Fatalf("dropped weapon: RestUntil = %d, want 0", got)
	}
	if got := gwRestUntil(gwClassSpawned, t0, types.ProjectileTrack{}, false); got != 0 {
		t.Fatalf("never moved: RestUntil = %d, want 0", got)
	}
}

// A knocked pad weapon's occupancy ends at its first move with an OPEN window (tLow < tHigh):
// a collapsed one is the readers' "never emptied" sentinel and drew the pad stocked to the end.
func TestGwBuildPadKnockedWeaponWindowStaysOpen(t *testing.T) {
	clock := replayClock{origin: 0, step: 33_000, frames: 5000}
	o := gwPickupObject{
		Appar:       gwPadApparition{TUS: 0, Class: gwClassSpawned, HasDelta: true},
		RestUntilUS: 2283 * 33_000,
		Bounds:      gwPickupBounds{NeverPicked: true},
		Status:      gwPickupStatusNever,
	}
	pad, picks := gwBuildPad(gwPadCluster{TS: []uint64{0}}, []gwPickupObject{o}, []int{0}, clock, &GroundWeaponCoverage{}, false)
	p := pad.Presence[0]
	if p.THigh != 2283 || p.TLow != 2282 {
		t.Fatalf("presence = %+v, want tLow 2282, tHigh 2283", p)
	}
	if len(picks) != 1 || picks[0].TLow != 2282 || picks[0].THigh != 2283 {
		t.Fatalf("picks = %+v, want one completed occupancy 2282..2283", picks)
	}
}

// A moved ground weapon publishes its life track as its flight, every film-rate sample kept.
func TestGroundWeaponItemsPublishTheFlight(t *testing.T) {
	clock := replayClock{origin: 0, step: 33_000, frames: 5000}
	life := types.ProjectileTrack{Pts: []types.ProjectileSample{
		{TimestampUS: 75_340_000, X: -14.9, Y: -7.9, Z: 80.6},
		{TimestampUS: 75_357_000, X: -15.1, Y: -7.8, Z: 80.8},
		{TimestampUS: 75_390_000, X: -15.5, Y: -7.6, Z: 80.9},
		{TimestampUS: 75_420_000, X: -15.9, Y: -7.4, Z: 80.8},
	}}
	o := gwPickupObject{
		Appar: gwPadApparition{TUS: 0, Class: gwClassSpawned, HasDelta: true},
		Pos:   [3]float32{-15.9, -7.4, 80.8}, Moved: true, RestUntilUS: 75_340_000, Life: life,
		Bounds: gwPickupBounds{NeverPicked: true}, DropperSlot: -1,
	}
	items, _ := buildGroundWeaponItems([]gwPickupObject{o}, nil, nil, clock)
	if len(items) != 1 || items[0].Flight == nil {
		t.Fatalf("items = %+v, want one with a flight", items)
	}
	f := items[0].Flight
	if f.T0 != items[0].T0 || len(f.P) < 2 || len(f.Z) != len(f.P) {
		t.Fatalf("flight = %+v, want t0 %d and grid points with heights", f, items[0].T0)
	}
	if f.FullRate == nil || len(f.FullRate.T) != len(life.Pts) {
		t.Fatalf("fullRate = %+v, want all %d samples", f.FullRate, len(life.Pts))
	}
	o.Life, o.Moved, o.Appar.HasDelta = types.ProjectileTrack{}, false, true
	if items, _ = buildGroundWeaponItems([]gwPickupObject{o}, nil, nil, clock); items[0].Flight != nil {
		t.Fatalf("no life track: flight = %+v, want none", items[0].Flight)
	}
}

// The ground weapon layer starts a rested-then-moved object when it first moves, not at its
// creation; the pad chain counts it at rest.
func TestGroundWeaponItemsStartAtFirstMove(t *testing.T) {
	clock := replayClock{origin: 0, step: 1_000_000 / 30, frames: 30 * 200}
	o := gwPickupObject{
		Appar:       gwPadApparition{TUS: 1_000_000, Class: gwClassSpawned, HasDelta: true},
		Pos:         [3]float32{-17.5, -6.5, 80.7},
		Moved:       true,
		RestUntilUS: 75_000_000,
		Bounds:      gwPickupBounds{NeverPicked: true},
		DropperSlot: -1,
	}
	items, _ := buildGroundWeaponItems([]gwPickupObject{o}, nil, nil, clock)
	if len(items) != 1 || items[0].T0 != clock.frame(75_000_000) {
		t.Fatalf("items = %+v, want one starting at frame %d", items, clock.frame(75_000_000))
	}
	var n padChainCounts
	if app, _ := gwAtRestOf([]gwPickupObject{o}, &n); len(app) != 1 || n.atRest != 1 {
		t.Fatalf("gwAtRestOf kept %d (atRest %d), want the rested object", len(app), n.atRest)
	}
}
