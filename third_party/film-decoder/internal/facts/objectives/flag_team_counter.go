package objectives

import "github.com/JGtm/halo-infinite-film-decoder/types"

// flag_team_counter.go (LOCAL-CHANGE, infinite-theater-3d, fix/ghost-flag-steal): a player's flag
// counter is read only where a team's counter of the same statistic is written at the same instant.
//
// Stat records are found by the shape of their header at every bit of a packet, so now and then a
// record is read where none was written. One such reading, `comp 24 = 1 / -30491` on a player's slot,
// became a flag steal by a player who never touched the flag: the carry of the teammate who had it was
// ended there and given to him.
//
// A team's flag counter is the sum of its players', so the game writes both in the same packet.
// MEASURED on 49 Capture the Flag films (3,403 flag events): every event has its team's record at the
// same millisecond but those of three records, all three on slot 22 and each with a second value no
// counter holds or a conditional value no flag counter carries. The other half of the pair is not
// enough of a test on its own: it is negative on two of the three only.

// flagCounterFirst and flagCounterLast bound the components of the flag statistics (namedStatSlots).
const (
	flagCounterFirst = 20
	flagCounterLast  = 24
)

// withTeamFlagCounters returns the records without the players' flag counters no team counter was
// written with. Component by component: the rest of the record is kept. A film with no flag counter of
// a team at all has nothing to check against and is returned as is.
func withTeamFlagCounters(recs []types.StatRecord) []types.StatRecord {
	type instant struct{ round, timeMS, comp int }
	team := map[instant]bool{}
	for _, r := range recs {
		if !IsTeamSlot(r.Slot) {
			continue
		}
		for comp := flagCounterFirst; comp <= flagCounterLast; comp++ {
			if _, ok := r.Comps[comp]; ok {
				team[instant{r.Round, r.TimeMS, comp}] = true
			}
		}
	}
	if len(team) == 0 {
		return recs
	}
	out := make([]types.StatRecord, 0, len(recs))
	for _, r := range recs {
		if !IsTeamSlot(r.Slot) {
			alone := func(comp int, v types.StatValue) bool {
				return comp >= flagCounterFirst && comp <= flagCounterLast &&
					(v.A != 0 || v.B != 0) && !team[instant{r.Round, r.TimeMS, comp}]
			}
			r.Comps = compsWithout(r.Comps, alone)
		}
		out = append(out, r)
	}
	return out
}

// compsWithout returns the components `drop` does not name; the map it is given is never changed.
func compsWithout(comps map[int]types.StatValue, drop func(int, types.StatValue) bool) map[int]types.StatValue {
	n := 0
	for comp, v := range comps {
		if drop(comp, v) {
			n++
		}
	}
	if n == 0 {
		return comps
	}
	out := make(map[int]types.StatValue, len(comps)-n)
	for comp, v := range comps {
		if !drop(comp, v) {
			out[comp] = v
		}
	}
	return out
}
