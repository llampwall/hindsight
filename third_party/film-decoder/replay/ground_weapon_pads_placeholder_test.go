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
		gwTestPlaceholderObj(1_000_000, gwPickupStatusNever, 0, false),          // A: placeholder
		gwTestPlaceholderObj(31_000_000, gwPickupStatusDated, 45_000_000, true), // B: real item, taken later
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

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
// both A and B keep their occupancy. The gap (20 s) is kept clear of the hologram preview's own
// window ([gwHologramPreviewLeadUS], 30.0 to 30.45 s): a `dated` proof is a PROXIMITY pass, which
// the window overrides on purpose when the gap matches the preview's lead (see
// [gwIsCensusProvenBeforeFollower]'s doc comment) — a real pickup whose respawn gap lands inside
// that window is the rule's known, accepted limit (docs/TODO.md), not what this test checks.
func TestGwBuildPadKeepsBothAfterRealPickup(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(1_000_000, gwPickupStatusDated, 15_000_000, true), // A: taken at 15s, before B
		gwTestPlaceholderObj(21_000_000, gwPickupStatusNever, 0, false),        // B: last, still present
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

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

// TestGwBuildPadKeepsRealItemAcrossRoundReset (LOCAL-CHANGE (infinite-theater-3d)) : case (a),
// the round-reset amendment. A is `never` (untaken) and is followed by B of the same tag id —
// the exact placeholder signature of case 1 — but B's creation lands within 0.1 s of a round
// reset the match supplies: A is a real item whose follower is the reset re-creating the item,
// not A's placeholder follower (CONFIRMED by the Library over 12 resets in 8 films), so A keeps
// its occupancy. TWO occupancies are expected: A capped at the reset (status `never` has no
// other removal proof — gwBuildPad's capAtUS), B from its own creation.
func TestGwBuildPadKeepsRealItemAcrossRoundReset(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(1_000_000, gwPickupStatusNever, 0, false),  // A: untaken, same as case 1
		gwTestPlaceholderObj(31_000_000, gwPickupStatusNever, 0, false), // B: the round reset's creation
	}
	resetUS := uint64(31_100_000) // 0.1 s from B's creation: within gwRoundResetMarginUS
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, []uint64{resetUS})

	if len(pad.Spawns) != 2 {
		t.Fatalf("2 spawns expected (the reset keeps A), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	wantA := gwFrameOf(1_000_000, gwTestClock())
	if len(pad.Presence) != 2 || pad.Presence[0].T0 != wantA {
		t.Fatalf("A's occupancy starting at its own creation (frame %d) expected, got %+v", wantA, pad.Presence)
	}
	wantCap := gwFrameOf(resetUS, gwTestClock())
	if pad.Presence[0].THigh != wantCap {
		t.Fatalf("A's occupancy capped at the reset (frame %d) expected, got %+v", wantCap, pad.Presence[0])
	}
	// A is capped (status `unknown`, counted), B is still `never` (last, untaken): both occupy
	// the denominator, A alone completes.
	if cov.Occupancies != 2 || cov.Unknown != 1 || cov.Never != 1 {
		t.Fatalf("coverage: 2 occupancies, 1 unknown (A, capped), 1 never (B) expected, got %+v", cov)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (A, capped at the reset), got %d: %+v", len(picks), picks)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadDropsPlaceholderAwayFromAnyReset (LOCAL-CHANGE (infinite-theater-3d)) : case (b),
// the case the old whole-match `multiRound` boolean wrongly left unfixed. In a multi-round match
// (resets supplied), a placeholder P followed by the real item I, with I's creation far from any
// reset: P is still dropped exactly as in the mono-round case (case 1) — the resets must not
// blunt the rule away from an actual reset.
func TestGwBuildPadDropsPlaceholderAwayFromAnyReset(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(1_000_000, gwPickupStatusNever, 0, false),          // P: placeholder
		gwTestPlaceholderObj(31_000_000, gwPickupStatusDated, 45_000_000, true), // I: real item, taken later
	}
	// A reset far from I's creation (60 s away): it must not be read as explaining I's creation.
	resetUS := uint64(300_000_000)
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, []uint64{resetUS})

	if len(pad.Spawns) != 1 {
		t.Fatalf("1 spawn expected (P drops, away from any reset), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	wantI := gwFrameOf(31_000_000, gwTestClock())
	if len(pad.Presence) != 1 || pad.Presence[0].T0 != wantI {
		t.Fatalf("1 presence starting at I's creation (frame %d) expected, got %+v", wantI, pad.Presence)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (I, dated), got %d: %+v", len(picks), picks)
	}
	if cov.Occupancies != 1 || cov.Never != 0 || cov.Dated != 1 {
		t.Fatalf("coverage: 1 occupancy, 0 never, 1 dated expected, got %+v", cov)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadDropsPlaceholderCreatedAtReset (LOCAL-CHANGE (infinite-theater-3d)) : case (c).
// The round reset creates a placeholder P (same signature as any other placeholder: `never`,
// untaken), and the real item I follows about 30 s later IN THE SAME ROUND, far from any reset:
// P is dropped, exactly as case 1 — a creation being near a reset does not, by itself, make it
// real; only a FOLLOWER near a reset does (gwDropPlaceholderMembers reads the follower's TUS,
// never the creation's own).
func TestGwBuildPadDropsPlaceholderCreatedAtReset(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(31_000_000, gwPickupStatusNever, 0, false),         // P: created at the reset
		gwTestPlaceholderObj(61_000_000, gwPickupStatusDated, 75_000_000, true), // I: real item, 30s later
	}
	resetUS := uint64(31_050_000) // near P's OWN creation, not I's: must not save P
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, []uint64{resetUS})

	if len(pad.Spawns) != 1 {
		t.Fatalf("1 spawn expected (P drops: I's creation is far from the reset), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	wantI := gwFrameOf(61_000_000, gwTestClock())
	if len(pad.Presence) != 1 || pad.Presence[0].T0 != wantI {
		t.Fatalf("1 presence starting at I's creation (frame %d) expected, got %+v", wantI, pad.Presence)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (I, dated), got %d: %+v", len(picks), picks)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadDropsPlaceholderWithFalsePasserbyProof (LOCAL-CHANGE (infinite-theater-3d), fix) :
// a placeholder A whose follower B arrives at the placeholder's own measured lead (919 document
// frames of 33 ms, CONFIRMED, see gwPlaceholderLeadUS) is dropped even when A carries a `dated`
// status from a biped merely passing near the pad before B's creation — a passerby proves nothing
// about a placeholder's removal, since the placeholder is never a pickable item. Real frame
// numbers from match 19628ee2-51b3 (Live Fire, Ranked Strongholds), pad 4 (powerup_camo): A at
// frame 675, B at frame 1594, gap 919 frames — the same pad's 8865->9784 pair (also 919 frames,
// A `never`) already dropped correctly before this fix; this is the pair the old code kept.
func TestGwBuildPadDropsPlaceholderWithFalsePasserbyProof(t *testing.T) {
	frameUS := func(f uint64) uint64 { return f * uint64(DefaultFrameIntervalMS) * 1000 }
	aUS, bUS := frameUS(675), frameUS(1594)
	// A: a passerby's nearest pass dated just before B's creation — the false proof that used to
	// beat the placeholder rule. Its census bounds are the film's own (last listed at frame 1108,
	// first keyframe without it at 1714, AFTER B's creation): the census does not show it gone
	// before B, so nothing but the pass speaks for a removal.
	a := gwTestPlaceholderObj(aUS, gwPickupStatusDated, bUS-1_000_000, true)
	a.Bounds.LowUS, a.Bounds.HighUS = frameUS(1108), frameUS(1714)
	objs := []gwPickupObject{
		a,
		gwTestPlaceholderObj(bUS, gwPickupStatusDated, bUS+1_000_000, true), // B: the real item
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	if len(pad.Spawns) != 1 {
		t.Fatalf("1 spawn expected (A drops as the placeholder), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	wantB := gwFrameOf(bUS, gwTestClock())
	if len(pad.Presence) != 1 || pad.Presence[0].T0 != wantB {
		t.Fatalf("1 presence starting at B's creation (frame %d) expected, got %+v", wantB, pad.Presence)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (B), got %d: %+v", len(picks), picks)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadDropsPlaceholderAt911Frames (LOCAL-CHANGE (infinite-theater-3d)) : the measured
// range's other edge. One of the 13 measured pairs has a gap of 911 document frames (30.06 s), not
// the 918/919 the other tests use — this must drop too, or the margin does not really cover the
// Library's own measured spread.
func TestGwBuildPadDropsPlaceholderAt911Frames(t *testing.T) {
	frameUS := func(f uint64) uint64 { return f * uint64(DefaultFrameIntervalMS) * 1000 }
	aUS, bUS := frameUS(675), frameUS(675+911)
	objs := []gwPickupObject{
		gwTestPlaceholderObj(aUS, gwPickupStatusNever, 0, false),
		gwTestPlaceholderObj(bUS, gwPickupStatusDated, bUS+1_000_000, true),
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	if len(pad.Spawns) != 1 {
		t.Fatalf("1 spawn expected (A drops at 911 frames), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (B), got %d: %+v", len(picks), picks)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadKeepsRealRespawnWellPastTheLead (LOCAL-CHANGE (infinite-theater-3d)) : a real item
// A, proven taken (dated) before its same-tag follower B is created 60 s later — a grenade
// dispenser's own respawn cycle, far outside the placeholder's ~30.2 s lead and its 0.18 s margin
// — must NOT be read as a placeholder: both keep their occupancy.
func TestGwBuildPadKeepsRealRespawnWellPastTheLead(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(1_000_000, gwPickupStatusDated, 5_000_000, true), // A: taken at 5s, before B
		gwTestPlaceholderObj(61_000_000, gwPickupStatusNever, 0, false),       // B: 60s later, still present
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	if len(pad.Spawns) != 2 {
		t.Fatalf("2 spawns expected (both are real), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (A, dated; B still present), got %d: %+v", len(picks), picks)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadWouldHaveMisreadOldFifteenThreeSecondConstant (LOCAL-CHANGE (infinite-theater-3d))
// : a same-tag follower 15.3 s after A, with A proven taken (dated) before it — a real respawn, not
// a placeholder pair, since the placeholder's lead is about 30.2 s, not 15.32 s. The OLD constant
// (919 frames at a wrongly assumed 60 fps, ~15.32 s) would have misread this gap as the
// placeholder's own signature and dropped A; the corrected ~30.2 s lead does not, so both items
// keep their occupancy.
func TestGwBuildPadWouldHaveMisreadOldFifteenThreeSecondConstant(t *testing.T) {
	objs := []gwPickupObject{
		gwTestPlaceholderObj(1_000_000, gwPickupStatusDated, 5_000_000, true),      // A: taken at 5s, before B
		gwTestPlaceholderObj(16_320_000, gwPickupStatusNever, 0, false),            // B: 15.32s later
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	if len(pad.Spawns) != 2 {
		t.Fatalf("2 spawns expected (both are real, not a placeholder pair), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (A, dated; B still present), got %d: %+v", len(picks), picks)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadKeepsCensusProvenRackPickupInsideWindow (LOCAL-CHANGE (infinite-theater-3d)) : the
// Library's one exception in its 84-film check (gwIsCensusProvenBeforeFollower's doc comment) — a
// real BR75 on a 30 s rack, taken with no biped tracked nearby (status `unknown`, not `dated`),
// whose keyframe census already shows it gone (`Bounds.HighUS`) before its follower is created.
// The gap (30.43 s) falls inside the hologram preview's own window, but the CENSUS proof (not a
// proximity pass) overrides the window: A is real and keeps its occupancy.
func TestGwBuildPadKeepsCensusProvenRackPickupInsideWindow(t *testing.T) {
	a := gwTestPlaceholderObj(0, gwPickupStatusUnknown, 0, false)
	a.Bounds.HighUS = 20_000_000 // census: gone by 20s, well before B's creation
	objs := []gwPickupObject{
		a,
		gwTestPlaceholderObj(30_430_000, gwPickupStatusNever, 0, false), // B: 30.43s later, still present
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	if len(pad.Spawns) != 2 {
		t.Fatalf("2 spawns expected (the census proof keeps A real), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (A, census-bounded; B still present), got %d: %+v", len(picks), picks)
	}
	if cov.Occupancies != 2 || cov.Unknown != 1 || cov.Never != 1 {
		t.Fatalf("coverage: 2 occupancies, 1 unknown (A), 1 never (B) expected, got %+v", cov)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadKeepsRackWeaponTakenAtOnce (LOCAL-CHANGE (infinite-theater-3d)) : a real weapon on
// a 30 s rack, taken 0.2 s after it spawns by a player standing there (status `dated`, a true
// pass this time), whose follower is created 30.2 s after its own creation: inside the hologram
// preview's window. The census shows it gone at the next keyframe (10 s in), long before the
// follower, so it is a real item and keeps its occupancy. The Library's 84-film check found 8
// such real pairs; reading the census bound only for `unknown` objects dropped them.
func TestGwBuildPadKeepsRackWeaponTakenAtOnce(t *testing.T) {
	a := gwTestPlaceholderObj(0, gwPickupStatusDated, 200_000, true)
	a.Bounds.LowUS, a.Bounds.HighUS = 0, 10_000_000
	objs := []gwPickupObject{
		a,
		gwTestPlaceholderObj(30_200_000, gwPickupStatusNever, 0, false), // B: the respawn, still present
	}
	cov := &GroundWeaponCoverage{}
	pad, _ := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	if len(pad.Spawns) != 2 {
		t.Fatalf("2 spawns expected (the census shows A gone before its follower: a real item), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	if !cov.Balanced() {
		t.Fatalf("unbalanced coverage: %+v", cov)
	}
}

// TestGwBuildPadDropsPreviewWhenCensusBoundAfterFollower (LOCAL-CHANGE (infinite-theater-3d)) :
// the camo case from match 19628ee2-51b3 (Live Fire Ranked Strongholds, pad 4), re-read with
// `unknown`/census standing in for the proximity pass of
// TestGwBuildPadDropsPlaceholderWithFalsePasserbyProof. A at frame 675 (census low 1108, high
// 1714 — AFTER B's creation at frame 1594), gap 919 frames (about 30.33 s, inside the window): the
// census does NOT prove A gone before B, so [gwIsCensusProvenBeforeFollower] does not fire and A
// drops as the hologram preview, exactly as the proximity-pass version does.
func TestGwBuildPadDropsPreviewWhenCensusBoundAfterFollower(t *testing.T) {
	frameUS := func(f uint64) uint64 { return f * uint64(DefaultFrameIntervalMS) * 1000 }
	a := gwTestPlaceholderObj(frameUS(675), gwPickupStatusUnknown, 0, false)
	a.Bounds.LowUS, a.Bounds.HighUS = frameUS(1108), frameUS(1714)
	objs := []gwPickupObject{
		a,
		gwTestPlaceholderObj(frameUS(1594), gwPickupStatusDated, frameUS(1594)+1_000_000, true), // B: the real item
	}
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	if len(pad.Spawns) != 1 {
		t.Fatalf("1 spawn expected (A drops as the preview: census high bound is after B), got %d: %+v", len(pad.Spawns), pad.Spawns)
	}
	wantB := gwFrameOf(frameUS(1594), gwTestClock())
	if len(pad.Presence) != 1 || pad.Presence[0].T0 != wantB {
		t.Fatalf("1 presence starting at B's creation (frame %d) expected, got %+v", wantB, pad.Presence)
	}
	if len(picks) != 1 {
		t.Fatalf("1 completed occupancy expected (B), got %d: %+v", len(picks), picks)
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
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0}, gwTestClock(), cov, nil)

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

// TestGwBuildPadPublishesOnePreviewForTheCamoCase (LOCAL-CHANGE (infinite-theater-3d)) : the camo
// case from TestGwBuildPadDropsPreviewWhenCensusBoundAfterFollower, re-read for `Previews` — A at
// frame 675 drops as the preview and B at frame 1594 starts the pad's one presence, so the pad
// publishes exactly one preview span {675, 1594}.
func TestGwBuildPadPublishesOnePreviewForTheCamoCase(t *testing.T) {
	frameUS := func(f uint64) uint64 { return f * uint64(DefaultFrameIntervalMS) * 1000 }
	a := gwTestPlaceholderObj(frameUS(675), gwPickupStatusUnknown, 0, false)
	a.Bounds.LowUS, a.Bounds.HighUS = frameUS(1108), frameUS(1714)
	objs := []gwPickupObject{
		a,
		gwTestPlaceholderObj(frameUS(1594), gwPickupStatusDated, frameUS(1594)+1_000_000, true), // B: the real item
	}
	cov := &GroundWeaponCoverage{}
	pad, _ := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	wantT0, wantT1 := gwFrameOf(frameUS(675), gwTestClock()), gwFrameOf(frameUS(1594), gwTestClock())
	if len(pad.Previews) != 1 || pad.Previews[0].T0 != wantT0 || pad.Previews[0].T1 != wantT1 {
		t.Fatalf("1 preview {%d, %d} expected, got %+v", wantT0, wantT1, pad.Previews)
	}
	if len(pad.Presence) != 1 || pad.Presence[0].T0 != wantT1 {
		t.Fatalf("1 presence starting at B's creation (frame %d) expected, got %+v", wantT1, pad.Presence)
	}
}

// TestGwBuildPadPublishesNoPreviewForARealItemTakenAtOnce (LOCAL-CHANGE (infinite-theater-3d)) :
// the rack case from TestGwBuildPadKeepsRackWeaponTakenAtOnce — the census shows A gone before its
// follower, so it is a real item, not a preview: the pad publishes no preview at all.
func TestGwBuildPadPublishesNoPreviewForARealItemTakenAtOnce(t *testing.T) {
	a := gwTestPlaceholderObj(0, gwPickupStatusDated, 200_000, true)
	a.Bounds.LowUS, a.Bounds.HighUS = 0, 10_000_000
	objs := []gwPickupObject{
		a,
		gwTestPlaceholderObj(30_200_000, gwPickupStatusNever, 0, false), // B: the respawn, still present
	}
	cov := &GroundWeaponCoverage{}
	pad, _ := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, nil)

	if len(pad.Previews) != 0 {
		t.Fatalf("0 previews expected (A is a real item, taken at once), got %+v", pad.Previews)
	}
}

// TestGwBuildPadPublishesTwoPreviewsInOrder (LOCAL-CHANGE (infinite-theater-3d)) : a pad with two
// preview/item pairs publishes two previews, sorted by T0.
func TestGwBuildPadPublishesTwoPreviewsInOrder(t *testing.T) {
	frameUS := func(f uint64) uint64 { return f * uint64(DefaultFrameIntervalMS) * 1000 }
	objs := []gwPickupObject{
		gwTestPlaceholderObj(frameUS(675), gwPickupStatusNever, 0, false),             // P1: preview
		gwTestPlaceholderObj(frameUS(1594), gwPickupStatusDated, frameUS(1700), true), // I1: real, taken before P2
		gwTestPlaceholderObj(frameUS(5234), gwPickupStatusNever, 0, false),            // P2: preview
		gwTestPlaceholderObj(frameUS(9784), gwPickupStatusDated, frameUS(9784)+1_000_000, true), // I2: real item
	}
	cov := &GroundWeaponCoverage{}
	pad, _ := gwBuildPad(gwPadCluster{}, objs, []int{0, 1, 2, 3}, gwTestClock(), cov, nil)

	want := []PadPreview{
		{T0: gwFrameOf(frameUS(675), gwTestClock()), T1: gwFrameOf(frameUS(1594), gwTestClock())},
		{T0: gwFrameOf(frameUS(5234), gwTestClock()), T1: gwFrameOf(frameUS(9784), gwTestClock())},
	}
	if len(pad.Previews) != 2 || pad.Previews[0] != want[0] || pad.Previews[1] != want[1] {
		t.Fatalf("2 previews in order %+v expected, got %+v", want, pad.Previews)
	}
}

// TestGwBuildPadResetCapNotDatedByUnrelatedPickup (LOCAL-CHANGE (infinite-theater-3d), fix) : a
// real item A kept across a round reset (TestGwBuildPadKeepsRealItemAcrossRoundReset's scenario)
// gets a `resetCapped` occupancy whose window is wide (creation to the reset, not a census-proven
// disappearance). A native pickup of the SAME weapon family, timed inside that window but at a
// DIFFERENT pad (someone else picking up the same weapon elsewhere on the map), must NOT be
// attributed to A: the reset removed it, nobody touched this pad. Before the fix,
// candidatsDeDatation searched every occupation's window by family and time alone and would have
// dated and named A from this unrelated pickup.
func TestGwBuildPadResetCapNotDatedByUnrelatedPickup(t *testing.T) {
	const fam = uint32(0xABCD1234)
	a := gwTestPlaceholderObj(1_000_000, gwPickupStatusNever, 0, false)
	a.FamilyID = fam
	b := gwTestPlaceholderObj(31_000_000, gwPickupStatusNever, 0, false)
	b.FamilyID = fam
	objs := []gwPickupObject{a, b}
	resetUS := uint64(31_100_000) // 0.1 s from B's creation: within gwRoundResetMarginUS
	cov := &GroundWeaponCoverage{}
	pad, picks := gwBuildPad(gwPadCluster{}, objs, []int{0, 1}, gwTestClock(), cov, []uint64{resetUS})

	if len(picks) != 1 || !picks[0].resetCapped {
		t.Fatalf("1 resetCapped occupancy expected (A, capped at the reset), got %+v", picks)
	}
	// A native pickup of the same family, well inside A's [1_000_000, 31_100_000] window, but
	// from an unrelated pad elsewhere on the map.
	pickups := []Pickup{{T: 10, tUS: 20_000_000, W: pickupWeaponForm(fam), Kind: PickupWeapon, XUID: "elsewhere"}}
	pads := []WeaponPad{pad}
	d := lireLesOccupations(pads, picks, pickups)

	if picks[0].XUID != nil || picks[0].T != nil {
		t.Fatalf("resetCapped occupancy must stay undated, got xuid=%v t=%v", picks[0].XUID, picks[0].T)
	}
	if d.st.Dated != 0 || d.st.Uncovered != 1 {
		t.Fatalf("1 uncovered, 0 dated expected, got %+v", d.st)
	}
}
