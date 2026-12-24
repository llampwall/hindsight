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
// (see the file header). `seats` holds the xuids of the film's player table, index = film index
// (empty: nothing changes). A film index without a seat, or whose seat is not on the sheet (when there
// is one), is not guessed: the slot is left to the other ways and counted
// ([RoundIdentity.FilmEntryMismatches]). Slots with recycled-seat occupations keep them.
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
	assign := map[int]map[int]string{}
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
		var prev map[int]string
		if k > 0 {
			prev = assign[rounds[k-1]]
		}
		if chosen := chooseRoundAssignment(assign[round], prev, prog[round], thread); chosen != nil {
			out.applyRound(round, chosen)
		}
	}
	out.entreesNonLiees += mismatches
	return out
}

// chooseRoundAssignment is the deaths check: the round's own assignment unless two or more of the
// round's slot deaths contradict it; then the previous round's, only if every death fits it; else nil
// (the round is left to the other ways).
func chooseRoundAssignment(own, prev map[int]string, prog map[int][]int, thread map[string][]int) map[int]string {
	if len(own) == 0 {
		return nil
	}
	if contradictions(own, prog, thread) <= filmEntryContradictionsMax {
		return own
	}
	if len(prev) > 0 && contradictions(prev, prog, thread) == 0 {
		return prev
	}
	return nil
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

// applyRound writes an assignment over one round: each named slot takes its player, and any other slot
// of the round that held one of those players loses him (one player, one slot). Slots with
// recycled-seat occupations are left as they are.
func (ri *RoundIdentity) applyRound(round int, assign map[int]string) {
	if ri.byRound[round] == nil {
		ri.byRound[round] = map[int]string{}
	}
	if ri.origins[round] == nil {
		ri.origins[round] = map[int]string{}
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

// FilmEntryMismatches counts the slot entries whose film index named no seat of the film's player
// table, or a seat not on the sheet: those slots were left to the other ways.
func (ri RoundIdentity) FilmEntryMismatches() int { return ri.entreesNonLiees }
