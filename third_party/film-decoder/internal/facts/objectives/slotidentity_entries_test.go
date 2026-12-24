package objectives

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar/signaux"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// slotidentity_entries_test.go (LOCAL-CHANGE, infinite-theater-3d): the film's slot-to-player entry
// (i57) names a later round's slots that tie on every count.

func entryRec(t, slot, filmIndex, team int) types.StatRecord {
	return types.StatRecord{TimeMS: t, Slot: slot,
		Comps: map[int]types.StatValue{signaux.StatborgEntreeComp: {A: int64(filmIndex), B: int64(team)}}}
}

// twoRounds: round 0 from 0 ms (slot 10 = A, 12 = B, named by the deaths), round 1 from 100 s with
// nothing named, as in a short overtime where both slots read the same kills, deaths and assists.
func twoRounds() RoundIdentity {
	return RoundIdentity{
		byRound: map[int]map[int]string{0: {10: "A", 12: "B"}, 1: {}},
		origins: map[int]map[int]string{0: {10: OriginDeathInstants, 12: OriginDeathInstants}, 1: {}},
		starts:  []roundStart{{round: 0, startMS: 0}, {round: 1, startMS: 100_000}},
	}
}

func TestFilmEntriesNameTiedOvertimeSlots(t *testing.T) {
	seats := []string{"A", "B"}
	recs := []types.StatRecord{
		entryRec(0, 10, 0, 0), entryRec(0, 12, 1, 1),
		// Round 1 deals the slots the other way; the records arrive just before the start.
		entryRec(99_700, 10, 1, 1), entryRec(100_200, 12, 0, 0),
	}
	id := twoRounds().CompletedByFilmEntries(recs, nil, seats, nil)
	if got := id.AtRound(1, 10); got != "B" {
		t.Fatalf("round 1 slot 10 = %q, want B", got)
	}
	if got := id.AtRound(1, 12); got != "A" {
		t.Fatalf("round 1 slot 12 = %q, want A", got)
	}
	if id.Origin(1, 10) != OriginFilmEntry || id.AtRound(0, 10) != "A" || id.AtRound(0, 12) != "B" {
		t.Fatalf("origin %q, round 0 = %q/%q", id.Origin(1, 10), id.AtRound(0, 10), id.AtRound(0, 12))
	}
	// Each slot keeps its own score entries.
	evs := []NamedEvent{
		{TimeMS: 50_000, Slot: 10, Stat: "flag_captures"},
		{TimeMS: 120_000, Slot: 10, Stat: "flag_captures"},
		{TimeMS: 130_000, Slot: 12, Stat: "flag_steals"},
	}
	out, unnamed := IdentifyNamedEventsByRound(evs, id)
	if unnamed != 0 || len(out) != 3 {
		t.Fatalf("identified %d, unnamed %d, want 3 and 0", len(out), unnamed)
	}
	want := map[int]string{50_000: "A", 120_000: "B", 130_000: "A"}
	for _, e := range out {
		if want[e.TimeMS] != e.XUID {
			t.Errorf("event at %d -> %q, want %q", e.TimeMS, e.XUID, want[e.TimeMS])
		}
	}
	// The original is untouched.
	if twoRounds().AtRound(1, 10) != "" {
		t.Fatal("the completion wrote through to its input")
	}
}

func TestFilmEntriesOneUnmappedEntryLeavesTheWholeFilm(t *testing.T) {
	recs := []types.StatRecord{
		entryRec(0, 10, 1, 1), entryRec(0, 12, 0, 0), // would overwrite round 0 if taken
		entryRec(100_100, 10, 8, 0), entryRec(100_100, 12, 0, 0), // index 8 is past the table
	}
	id := twoRounds().CompletedByFilmEntries(recs, nil, []string{"A", "B"}, nil)
	if id.AtRound(1, 10) != "" || id.AtRound(1, 12) != "" || id.FilmEntryMismatches() != 1 {
		t.Fatalf("round 1 slot 10 %q, slot 12 %q, mismatches %d, want nothing named and 1",
			id.AtRound(1, 10), id.AtRound(1, 12), id.FilmEntryMismatches())
	}
	if id.AtRound(0, 10) != "A" || id.Origin(0, 10) != OriginDeathInstants {
		t.Fatalf("round 0 slot 10 = %q (%q), want the earlier steps' A", id.AtRound(0, 10), id.Origin(0, 10))
	}
}

func TestFilmEntriesPartialFillsOnlyEmptySlots(t *testing.T) {
	ri := twoRounds()
	ri.byRound[1] = map[int]string{10: "C"}
	ri.origins[1] = map[int]string{10: OriginElimination}
	stat := func(slot int) types.StatRecord {
		return types.StatRecord{TimeMS: 110_000, Slot: slot, Round: 1, Comps: map[int]types.StatValue{2: {}}}
	}
	recs := []types.StatRecord{
		stat(10), stat(12), stat(14), // three slots emit in round 1
		entryRec(100_100, 10, 1, 1), entryRec(100_100, 12, 0, 0), // slot 14 has no entry: partial
	}
	id := ri.CompletedByFilmEntries(recs, nil, []string{"A", "B", "C"}, nil)
	if id.AtRound(1, 10) != "C" || id.Origin(1, 10) != OriginElimination {
		t.Fatalf("round 1 slot 10 = %q (%q), want the earlier steps' C kept", id.AtRound(1, 10), id.Origin(1, 10))
	}
	if id.AtRound(1, 12) != "A" || id.Origin(1, 12) != OriginFilmEntry {
		t.Fatalf("round 1 slot 12 = %q (%q), want A from the entry", id.AtRound(1, 12), id.Origin(1, 12))
	}
	if id.AtRound(1, 14) != "" {
		t.Fatalf("round 1 slot 14 = %q, want empty", id.AtRound(1, 14))
	}
}

func TestFilmEntriesDeathsCheck(t *testing.T) {
	own := map[int]string{10: "B", 12: "A"}
	prev := map[int]string{10: "A", 12: "B"}
	thread := map[string][]int{"A": {110_000, 120_000}, "B": {130_000}}

	// The deaths fit the round's own assignment: taken.
	fitsOwn := map[int][]int{10: {130_000}, 12: {110_000, 120_000}}
	if got, _ := chooseRoundAssignment(own, prev, fitsOwn, thread); got[10] != "B" {
		t.Fatalf("own fits: got %v", got)
	}
	// One stray contradiction is not enough to leave it.
	oneOff := map[int][]int{10: {130_000, 140_000}, 12: {110_000, 120_000}}
	if got, _ := chooseRoundAssignment(own, prev, oneOff, thread); got[10] != "B" {
		t.Fatalf("one contradiction: got %v", got)
	}
	// Every death fits the previous round's: it is taken.
	fitsPrev := map[int][]int{10: {110_000, 120_000}, 12: {130_000}}
	if got, _ := chooseRoundAssignment(own, prev, fitsPrev, thread); got[10] != "A" || got[12] != "B" {
		t.Fatalf("previous fits: got %v", got)
	}
	// The previous round's misses one death too: neither is taken.
	prevOff := map[int][]int{10: {110_000, 120_000, 150_000}, 12: {130_000}}
	if got, _ := chooseRoundAssignment(own, prev, prevOff, thread); got != nil {
		t.Fatalf("neither fits: got %v, want nil", got)
	}
}
