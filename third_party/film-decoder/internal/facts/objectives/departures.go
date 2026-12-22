package objectives

import (
	"cmp"
	"slices"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// departures.go (LOCAL-CHANGE, infinite-theater-3d, fix/film-stat-records): the record that clears a
// player's stat entity is a departure, not a reading of his counters.
//
// When a player leaves, the film writes one last record of his stat entity with every component it
// carries at 0/0, and nothing after it unless a replacement takes the seat. CONFIRMED on films where
// four players leave early: one such record per leaver, in the same order and at the same spacing as
// the leave times of the match sheet. The player who leaves first on the results screen writes one too.
//
// Read as a value, that zero competes with the real ones: [longestRun] keeps the later of two runs of
// equal length, so "1, 0" was read as "0" and everything a player had done exactly once was lost.
//
// A seat a replacement takes over ([seatChanges]) keeps its zero: it is where the new occupant's count
// starts, and the seat's identity is cut there. For the events, each occupant's counters are read on
// their own ([seatRuns]), so neither hides the other's.

// withoutDepartures returns the records without the clearing records of the player slots whose seat
// nobody takes over. The input is returned as is when there is none.
func withoutDepartures(recs []types.StatRecord) []types.StatRecord {
	clears := clearingRecords(recs)
	if len(clears) == 0 {
		return recs
	}
	changes := seatChangesBySeat(recs)
	out := make([]types.StatRecord, 0, len(recs))
	for i, r := range recs {
		if clears[i] && !slices.Contains(changes[r.Round][r.Slot], r.TimeMS) {
			continue
		}
		out = append(out, r)
	}
	return out
}

// clearingRecords returns the indexes of the player records whose every component is 0/0 while one of
// them held more earlier in the round.
func clearingRecords(recs []types.StatRecord) map[int]bool {
	type seat struct{ round, slot int }
	order := make([]int, 0, len(recs))
	for i, r := range recs {
		if !IsTeamSlot(r.Slot) {
			order = append(order, i)
		}
	}
	slices.SortStableFunc(order, func(a, b int) int { return cmp.Compare(recs[a].TimeMS, recs[b].TimeMS) })
	counted := map[seat]map[int]bool{}
	var out map[int]bool
	for _, i := range order {
		r := recs[i]
		k := seat{r.Round, r.Slot}
		zero, fell := true, false
		for comp, v := range r.Comps {
			if v.A != 0 || v.B != 0 {
				zero = false
			}
			if v.A > 0 || v.B > 0 {
				if counted[k] == nil {
					counted[k] = map[int]bool{}
				}
				counted[k][comp] = true
			} else if v.A == 0 && v.B == 0 && counted[k][comp] {
				fell = true
			}
		}
		if zero && fell {
			if out == nil {
				out = map[int]bool{}
			}
			out[i] = true
		}
	}
	return out
}

// seatChangesBySeat returns, per round and player slot, the instants a replacement takes the seat over.
func seatChangesBySeat(recs []types.StatRecord) map[int]map[int][]int {
	out := map[int]map[int][]int{}
	for round, bySlot := range coreEmissionsBySeat(recs) {
		for slot, ems := range bySlot {
			if c := seatChanges(ems); len(c) > 0 {
				if out[round] == nil {
					out[round] = map[int][]int{}
				}
				out[round][slot] = c
			}
		}
	}
	return out
}

// seatRuns makes one rising series of a seat several players held in turn: each occupant's own run,
// raised by the totals of those before him. A seat with no change is left as it is.
func seatRuns(raw map[int]map[int][]types.ScorePoint, changes map[int]map[int][]int) {
	for round, bySlot := range changes {
		for slot, instants := range bySlot {
			pts := raw[slot][round]
			if len(pts) == 0 {
				continue
			}
			parInstant(pts)
			var out []types.ScorePoint
			var base int64
			for _, o := range occupationsBetween(instants) {
				var own []types.ScorePoint
				for _, p := range pts {
					if o.Covers(p.TimeMS) {
						own = append(own, p)
					}
				}
				if len(own) == 0 {
					continue
				}
				own = longestRun(own, false)
				for _, p := range own {
					p.Value += base
					out = append(out, p)
				}
				base = out[len(out)-1].Value
			}
			raw[slot][round] = out
		}
	}
}
