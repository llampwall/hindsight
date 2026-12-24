package objectives

import (
	"sort"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar/signaux"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// slotidentity_entries.go (LOCAL-CHANGE, infinite-theater-3d, fix/overtime-slot-names): the player a
// stat slot holds, as the film itself records it.
//
// The game deals the player stat slots again at each round start and says so: component i57 of every
// player slot's record names the player's film index and team (grammar/signaux/statborg_entree.go),
// sent at match start and again at each later round start. The other ways to name a slot match deaths
// or kill/death/assist counts, and in a short overtime the counts tie and every one of them refuses:
// the player's whole round, and the winning capture with it, went unnamed.
//
// CONFIRMED on films: in later rounds, slot death ticks fall on a death of the player i57 names on
// 4,098 of 4,100 (the previous round's assignment gets 1,754); the team half matches the roster on all.
//
// The deaths stay the check, by one rule: take the round's i57 assignment; when two or more of the
// round's slot deaths contradict it, take the previous round's assignment only if every death of the
// round fits it; otherwise leave the round to the other ways. One film (c51bff59) re-sends i57 with a
// new order while its overtime deaths all fit the first round's; the rule takes the first round's.

// OriginFilmEntry: the slot named by the film's own slot-to-player entry (i57).
const OriginFilmEntry = "film_slot_entry"

// filmEntryEarlyMS: how far before a round's start an i57 record still belongs to it (the round-start
// records arrive over about a second around the start).
const filmEntryEarlyMS = 1000

// filmEntryContradictionsMax: the contradicting deaths a round's own assignment may carry and still be
// taken (one stray death tick is not a contradiction).
const filmEntryContradictionsMax = 1

// SlotEntry is one i57 reading: at TimeMS, Slot holds the player at FilmIndex of the film's player
// table, on Team.
type SlotEntry struct {
	TimeMS, Slot, FilmIndex, Team int
}

// SlotEntriesOf returns the i57 readings the records carry, in time order.
func SlotEntriesOf(recs []types.StatRecord) []SlotEntry {
	var out []SlotEntry
	for _, r := range recs {
		v, ok := r.Comps[signaux.StatborgEntreeComp]
		if !ok || IsTeamSlot(r.Slot) {
			continue
		}
		out = append(out, SlotEntry{TimeMS: r.TimeMS, Slot: r.Slot, FilmIndex: int(v.A), Team: int(v.B)})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].TimeMS < out[j].TimeMS })
	return out
}

// CompletedByFilmEntries names each round's slots from the film's i57 entries, deaths as the check
// (see the file header).
//
// `seats` is the bridge's [replay.PontParManche.WithSeats] table, filled by `filmSeats`
// (internal/build/options.go:201, outside this module): the occupied seats of the film's player table
// in rank order, and NIL as soon as one seat's rank differs from its position (options.go:212, a vacant
// seat before an occupied one) or has no xuid. So `seats[i]` is the player at film index i, a gap in
// the film indexes never shifts later players down (the table is refused instead), and no entry is
// empty. Empty `seats`: nothing changes.
//
// DO NOT GUESS, FILM-WIDE: if ANY entry of the film fails to map (a film index past the table, an empty
// seat, a seat not on the sheet when there is one), the table is not the one the film's indexes count,
// and an entry whose index happens to fall in range could name the wrong player. Nothing is named from
// i57 in that film; the mismatches are counted ([RoundIdentity.FilmEntryMismatches]).
//
// A round's assignment OVERWRITES a name the earlier ways gave only when it is FULL: every player slot
// that emits in the round has an entry, and the entries name distinct players. A partial one only fills
// the slots the earlier ways left empty. Slots with recycled-seat occupations keep them.
func (ri RoundIdentity) CompletedByFilmEntries(recs []types.StatRecord, deaths []types.DeathInstant,
	seats []string, lines []types.PlayerLine) RoundIdentity {
	entries := SlotEntriesOf(recs)
	if len(entries) == 0 || len(seats) == 0 || !ri.Resolved() {
		return ri
	}
	onSheet := map[string]bool{}
	for _, l := range lines {
		onSheet[l.XUID] = true
	}
	// Per round, each slot's latest entry.
	byRound := map[int]map[int]SlotEntry{}
	for _, e := range entries {
		round, ok := ri.RoundAt(e.TimeMS + filmEntryEarlyMS)
		if !ok {
			round = ri.Rounds()[0] // before every round start: the match-start entries
		}
		if byRound[round] == nil {
			byRound[round] = map[int]SlotEntry{}
		}
		byRound[round][e.Slot] = e
	}
	mismatches := 0
	raw := map[int]map[int]string{}
	for round, m := range byRound {
		a := map[int]string{}
		for slot, e := range m {
			if e.FilmIndex < 0 || e.FilmIndex >= len(seats) || seats[e.FilmIndex] == "" ||
				(len(onSheet) > 0 && !onSheet[seats[e.FilmIndex]]) {
				mismatches++
				continue
			}
			a[slot] = seats[e.FilmIndex]
		}
		raw[round] = a
	}
	if mismatches > 0 {
		out := ri.copieProfonde()
		out.entreesNonLiees += mismatches
		return out
	}
	assign := make(map[int]map[int]string, len(raw))
	for round, a := range raw {
		assign[round] = withoutContestedXUID(a)
	}
	prog := deathProgressionsByRound(recs, ri.consultations)
	thread := deathThreadByXUID(deaths)
	out := ri.copieProfonde()
	if out.origins == nil {
		out.origins = map[int]map[int]string{}
	}
	rounds := ri.Rounds()
	for k, round := range rounds {
		var prev, prevRaw map[int]string
		if k > 0 {
			prev, prevRaw = assign[rounds[k-1]], raw[rounds[k-1]]
		}
		chosen, fromPrev := chooseRoundAssignment(assign[round], prev, prog[round], thread)
		if chosen == nil {
			continue
		}
		chosenRaw := raw[round]
		if fromPrev {
			chosenRaw = prevRaw
		}
		out.applyRound(round, chosen, fullAssignment(chosenRaw, EmittingPlayerSlots(recs, round)))
	}
	return out
}

// fullAssignment says a round's raw assignment (before contested players are dropped) covers every
// player slot that emits in the round and names each player once.
func fullAssignment(raw map[int]string, emitting []int) bool {
	if len(raw) == 0 {
		return false
	}
	for _, slot := range emitting {
		if _, ok := raw[slot]; !ok {
			return false
		}
	}
	seen := make(map[string]bool, len(raw))
	for _, xuid := range raw {
		if seen[xuid] {
			return false
		}
		seen[xuid] = true
	}
	return true
}

// chooseRoundAssignment is the deaths check: the round's own assignment unless two or more of the
// round's slot deaths contradict it; then the previous round's, only if every death fits it; else nil
// (the round is left to the other ways). `fromPrev` says the previous round's was taken.
func chooseRoundAssignment(own, prev map[int]string, prog map[int][]int,
	thread map[string][]int) (chosen map[int]string, fromPrev bool) {
	if len(own) == 0 {
		return nil, false
	}
	if contradictions(own, prog, thread) <= filmEntryContradictionsMax {
		return own, false
	}
	if len(prev) > 0 && contradictions(prev, prog, thread) == 0 {
		return prev, true
	}
	return nil, false
}

// contradictions counts the round's slot death ticks that fall on no death of the player the
// assignment names. A slot the assignment does not name proves nothing either way.
func contradictions(assign map[int]string, prog map[int][]int, thread map[string][]int) int {
	n := 0
	for slot, xuid := range assign {
		pts := prog[slot]
		n += len(pts) - coincidences(pts, thread[xuid])
	}
	return n
}

// applyRound writes an assignment over one round. FULL (`overwrite`): each named slot takes its player,
// and any other slot of the round that held one of those players loses him (one player, one slot).
// PARTIAL: only a slot the earlier ways left empty is filled, and only with a player no slot of the round
// holds yet. Slots with recycled-seat occupations are left as they are either way.
func (ri *RoundIdentity) applyRound(round int, assign map[int]string, overwrite bool) {
	if ri.byRound[round] == nil {
		ri.byRound[round] = map[int]string{}
	}
	if ri.origins[round] == nil {
		ri.origins[round] = map[int]string{}
	}
	if !overwrite {
		held := map[string]bool{}
		for _, xuid := range ri.byRound[round] {
			held[xuid] = true
		}
		for _, occ := range ri.occupations[round] {
			for _, o := range occ {
				held[o.XUID] = true
			}
		}
		for _, slot := range slotsOfAssignment(assign) {
			xuid := assign[slot]
			if ri.byRound[round][slot] != "" || ri.occupations[round][slot] != nil || held[xuid] {
				continue
			}
			ri.byRound[round][slot], ri.origins[round][slot] = xuid, OriginFilmEntry
			held[xuid] = true
		}
		return
	}
	taken := map[string]bool{}
	for slot, xuid := range assign {
		if ri.occupations[round][slot] == nil {
			taken[xuid] = true
		}
	}
	for slot, xuid := range ri.byRound[round] {
		if _, named := assign[slot]; !named && taken[xuid] {
			delete(ri.byRound[round], slot)
			delete(ri.origins[round], slot)
		}
	}
	for slot, xuid := range assign {
		if ri.occupations[round][slot] != nil {
			continue
		}
		ri.byRound[round][slot] = xuid
		ri.origins[round][slot] = OriginFilmEntry
	}
}

// slotsOfAssignment returns an assignment's slots in order, so a partial fill is the same on every run.
func slotsOfAssignment(assign map[int]string) []int {
	out := make([]int, 0, len(assign))
	for slot := range assign {
		out = append(out, slot)
	}
	sort.Ints(out)
	return out
}

// FilmEntryMismatches counts the slot entries whose film index named no seat of the film's player
// table, or a seat not on the sheet. Any one of them leaves the whole film to the other ways.
func (ri RoundIdentity) FilmEntryMismatches() int { return ri.entreesNonLiees }
