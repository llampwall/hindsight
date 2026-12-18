package replay

// ground_weapon_pads_placeholder_test.go (LOCAL-CHANGE (infinite-theater-3d)) — the PLACEHOLDER
// rule in gwBuildPad / gwDropPlaceholderMembers, on SYNTHETIC gwPickupObject rows (no film file).
//
// Three cases, matching the three outcomes the rule distinguishes:
//  1. a placeholder (never taken) immediately followed by the real item: the placeholder gets no
//     occupancy, and the pad's occupancy starts at the real item's creation.
//  2. a real item that WAS taken (proven, before the next creation) followed by a respawn: both
//     keep their occupancy.
//  3. a single creation with no follower: it is never dropped, regardless of its status.

import "testing"

// gwTestPlaceholderObj builds a minimal gwPickupObject for this file's tests: a creation at `tUS`
// with the given census status and (optionally found) nearest-pass pickup.
func gwTestPlaceholderObj(tUS uint64, status string, pickerTUS uint64, pickerFound bool) gwPickupObject {
	return gwPickupObject{
		Appar:  gwPadApparition{Kind: gwPadKindWeapon, Family: "ma40", TUS: tUS},
		Status: status,
		Bounds: gwPickupBounds{LowUS: tUS, HighUS: tUS + 1},
		Picker: gwPickupHit{TUS: pickerTUS, Found: pickerFound},
	}
}

// TestGwBuildPadDropsPlaceholderBeforeRealItem : case 1. A is `never` (still listed at the last
// census keyframe before B, i.e. not proven taken at all) and is followed by B of the same tag
// id — A is the placeholder: one occupancy only, starting at B's creation.
func TestGwBuildPadDropsPlaceholderBeforeRealItem(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(1_000_000, gwPickupStatusNever, 0, false),       // A: placeholder
		gwTestPlaceholderObj(31_000_000, gwPickupStatusDated, 45_000_000, true), // B: real item, taken later
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, false)

	if len(pad.Spawns) != 1 {
		t.Fatalf("1 spawn expected (the placeholder drops), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	wantFrame := gwFrameOf(31_000_000, gwTestClock())
	if len(pad.Presence) != 1 || pad.Presence[0].T0 != wantFrame {
		t.Fatalf("1 presence starting at B's creation (frame %d) expected, got %+v", wantFrame, pad.Presence)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (B, dated), got %d: %+v", len(picks), picks)
	}
	if cov.Occupancies != 1 || cov.Never != 0 || cov.Dated != 1 {
		t.Fatalf("coverage: 1 occupancy, 0 never, 1 dated expected, got %+v", cov)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadKeepsBothAfterRealPickup : case 2. A is `dated`, proven taken BEFORE B is
// created (a rack that respawns after a real pickup) — A is a real item, not a placeholder, and
// both A and B keep their occupancy.
func TestGwBuildPadKeepsBothAfterRealPickup(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(1_000_000, gwPickupStatusDated, 15_000_000, true), // A: taken at 15s, before B
		gwTestPlaceholderObj(31_000_000, gwPickupStatusNever, 0, false),        // B: last, still present
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, false)

	if len(pad.Spawns) != 2 {
		t.Fatalf("2 spawns expected (both are real), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (A, dated; B still present), got %d: %+v", len(picks), picks)
	}
	if cov.Occupancies != 2 || cov.Dated != 1 || cov.Never != 1 {
		t.Fatalf("coverage: 2 occupancies, 1 dated, 1 never expected, got %+v", cov)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadKeepsBothAcrossRoundReset (LOCAL-CHANGE (infinite-theater-3d)) : case 4, the
// round-reset amendment. A is `never` (untaken) and is followed by B of the same tag id — the
// exact placeholder signature of case 1 — but the match has more than one round
// (multiRound=true), so the rule is gated off: a round reset re-creates an item on a pad while
// the previous round's real, untaken item still sits there (CONFIRMED by the Library over 84
// films), and this file has no round-reset boundary yet to tell that apart from a true
// placeholder (gwBuildPad's multiRound comment, docs/TODO.md). TWO occupancies are expected: A
// from its creation to whatever bounds it, B from its own creation.
func TestGwBuildPadKeepsBothAcrossRoundReset(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(1_000_000, gwPickupStatusNever, 0, false),  // A: untaken, same as case 1
		gwTestPlaceholderObj(31_000_000, gwPickupStatusNever, 0, false), // B: the round reset's creation
	}
	cov := &GroundWeaponCoverage{}
	pad, _ := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, true) // multiRound=true

	if len(pad.Spawns) != 2 {
		t.Fatalf("2 spawns expected (the round-mode gate keeps A), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	wantA := gwFrameOf(1_000_000, gwTestClock())
	if len(pad.Presence) != 2 || pad.Presence[0].T0 != wantA {
		t.Fatalf("A's occupancy starting at its own creation (frame %d) expected, got %+v", wantA, pad.Presence)
	}
	if cov.Occupancies != 2 || cov.Never != 2 {
		t.Fatalf("coverage: 2 occupancies, 2 never expected, got %+v", cov)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadKeepsSingleCreationWithNoFollower : case 3. A single creation has no follower —
// it is never dropped, whatever its status.
func TestGwBuildPadKeepsSingleCreationWithNoFollower(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(5_000_000, gwPickupStatusNever, 0, false),
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0}, gwTestClock(), cov, false)

	if len(pad.Spawns) != 1 {
		t.Fatalf("1 spawn expected (no follower, never dropped), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	if len(picks) != 0 {
		t.Fatalf("0 completed occupancies expected (never picked up), got %d: %+v", len(picks), picks)
	}
	if cov.Occupancies != 1 || cov.Never != 1 {
		t.Fatalf("coverage: 1 occupancy, 1 never expected, got %+v", cov)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}
