package objectives

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// opening writes one cleared record per player slot, `spread` ms apart.
func opening(round, ms, spread int, slots ...int) []types.StatRecord {
	var out []types.StatRecord
	for i, slot := range slots {
		out = append(out, types.StatRecord{TimeMS: ms + i*spread, Slot: slot, Round: round,
			Comps: map[int]types.StatValue{modeScoreComp: {}, coreKillsComp: {}}})
	}
	return out
}

var allSlots = []int{10, 12, 14, 16, 18, 20, 22, 24}

// TestShortOvertimeIsARound: a round too short for the two other criteria is real when the film opens it
// for all the players at once, a stray reading before it notwithstanding.
func TestShortOvertimeIsARound(t *testing.T) {
	recs := joueurSerie(0, 1_000, 600, 1)
	recs = append(recs, opening(1, 20_000, 0, 14)...) // a chance reading, long before
	recs = append(recs, opening(1, 755_000, 0, allSlots...)...)
	recs = append(recs, joueurSerie(1, 760_000, 10, 1)...)
	if real := RealRounds(recs); !real[0] || !real[1] || len(real) != 2 {
		t.Errorf("rounds %v, want 0 and 1", real)
	}
}

// TestNoOpeningNoRound: cleared records that miss a player, or are not at one instant, open nothing, and
// neither does an opening whose round before was never written.
func TestNoOpeningNoRound(t *testing.T) {
	for name, extra := range map[string][]types.StatRecord{
		"a player is missing":        opening(1, 755_000, 0, allSlots[:7]...),
		"spread over time":           opening(1, 755_000, 500, allSlots...),
		"the round before is absent": opening(2, 755_000, 0, allSlots...),
	} {
		recs := append(joueurSerie(0, 1_000, 600, 1), extra...)
		if real := RealRounds(recs); !real[0] || len(real) != 1 {
			t.Errorf("%s: rounds %v, want 0 alone", name, real)
		}
	}
}
