package objectives

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

func flagRec(t, slot, comp int, a, b int64) types.StatRecord {
	return types.StatRecord{TimeMS: t, Slot: slot, Comps: map[int]types.StatValue{comp: {A: a, B: b}}}
}

// The records of a real film around a false steal: slot 16 steals and grabs the flag, each time with
// his team's record (slot 8) at the same instant; slot 22 never touches it.
func ghostStealRecords() []types.StatRecord {
	return []types.StatRecord{
		flagRec(222641, 8, 24, 1, 0), flagRec(222641, 16, 24, 1, 0),
		flagRec(224175, 8, 22, 1, 0), flagRec(224175, 16, 22, 1, 0),
		flagRec(225627, 8, 22, 2, 0), flagRec(225627, 16, 22, 2, 0),
		{TimeMS: 226193, Slot: 22, Comps: map[int]types.StatValue{24: {A: 1, B: -30491, C: 4362, HasC: true}}},
		{TimeMS: 226243, Slot: 22, Comps: map[int]types.StatValue{24: {A: 1, B: 28902, D: 4362, HasD: true}, 52: {A: 17, B: 26272}}},
		flagRec(229030, 8, 22, 3, 0), flagRec(229030, 16, 22, 3, 0),
	}
}

func TestFlagStealNoTeamCountedIsNotAnEvent(t *testing.T) {
	counts := CountsBySlot(NamedEventsFrom(ghostStealRecords(), ObjectiveTypeFlag, nil))
	if n := counts[22][StatFlagSteals]; n != 0 {
		t.Fatalf("slot 22 has %d steals, want none: no team counter was written with it", n)
	}
	if counts[16][StatFlagSteals] != 1 || counts[16][StatFlagGrabs] != 3 {
		t.Fatalf("slot 16: %v, want 1 steal and 3 grabs", counts[16])
	}
}

// A false reading above the real count must not hide the real events after it.
func TestFalseFlagCounterDoesNotHideLaterSteals(t *testing.T) {
	recs := append(ghostStealRecords(), flagRec(240000, 8, 24, 2, 0), flagRec(240000, 22, 24, 1, 0))
	recs[6].Comps[24] = types.StatValue{A: 2, B: -16}
	var at []int
	for _, e := range NamedEventsFrom(recs, ObjectiveTypeFlag, nil) {
		if e.Slot == 22 && e.Stat == StatFlagSteals {
			at = append(at, e.TimeMS)
		}
	}
	if len(at) != 1 || at[0] != 240000 {
		t.Fatalf("slot 22 steals at %v, want the real one at 240000", at)
	}
}

func TestTeamFlagCountersKeepTheRestOfTheRecord(t *testing.T) {
	recs := ghostStealRecords()
	got := withTeamFlagCounters(recs)
	if _, ok := got[7].Comps[24]; ok || got[7].Comps[52].A != 17 {
		t.Fatalf("record 7: %v, want component 52 alone", got[7].Comps)
	}
	if _, ok := recs[7].Comps[24]; !ok {
		t.Fatal("the caller's record was changed")
	}
	players := []types.StatRecord{flagRec(1000, 16, 24, 1, 0)}
	if len(withTeamFlagCounters(players)[0].Comps) != 1 {
		t.Fatal("a film with no team flag counter has nothing to check against")
	}
}
