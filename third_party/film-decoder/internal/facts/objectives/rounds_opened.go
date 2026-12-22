package objectives

import "github.com/JGtm/halo-infinite-film-decoder/types"

// rounds_opened.go (LOCAL-CHANGE, infinite-theater-3d, fix/film-stat-records): a round is real when the
// film opens it for everybody at once.
//
// When a round starts, the game writes one record for every player slot, all at the same instant, with
// every counter at 0/0. A short overtime (one capture ends it, 45 to 60 s) has too few records for
// [materialRounds] and too few score steps for [modeScoreRunsByRound], so it was refused and everything
// done in it was lost, the winning capture included. A chance reading arrives alone, never as one record
// per player at one instant; one may still come before the opening, which is why the opening is looked
// for anywhere in the round.

// roundOpeningSlots is the fewest player slots that can vouch for an opening.
const roundOpeningSlots = 4

// openedRounds returns the rounds (after the first) that hold, at one instant, a cleared record of every
// player slot the round before wrote.
func openedRounds(recs []types.StatRecord) map[int]bool {
	type instant struct{ round, ms int }
	seen := map[int]map[int]bool{}
	cleared := map[instant]map[int]bool{}
	for _, r := range recs {
		if IsTeamSlot(r.Slot) {
			continue
		}
		if seen[r.Round] == nil {
			seen[r.Round] = map[int]bool{}
		}
		seen[r.Round][r.Slot] = true
		if r.Round == 0 || !clearedRecord(r) {
			continue
		}
		k := instant{r.Round, r.TimeMS}
		if cleared[k] == nil {
			cleared[k] = map[int]bool{}
		}
		cleared[k][r.Slot] = true
	}
	out := map[int]bool{}
	for k, slots := range cleared {
		if before := seen[k.round-1]; len(before) >= roundOpeningSlots && holdsAll(slots, before) {
			out[k.round] = true
		}
	}
	return out
}

// holdsAll says every key of `want` is in `have`.
func holdsAll(have, want map[int]bool) bool {
	for k := range want {
		if !have[k] {
			return false
		}
	}
	return true
}

// clearedRecord says every counter the record writes is at 0/0.
func clearedRecord(r types.StatRecord) bool {
	for _, v := range r.Comps {
		if v.A != 0 || v.B != 0 {
			return false
		}
	}
	return len(r.Comps) > 0
}
