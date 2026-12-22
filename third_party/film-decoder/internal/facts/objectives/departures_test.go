package objectives

import (
	"reflect"
	"strconv"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// ctfRec is a record of a CTF player: captures (comp 21 A), grabs (22 A), returns (23 A), secures (23 B).
func ctfRec(ms, slot int, captures, grabs, returns, secures int64) types.StatRecord {
	return types.StatRecord{TimeMS: ms, Slot: slot, Comps: map[int]types.StatValue{
		21: {A: captures}, 22: {A: grabs}, 23: {A: returns, B: secures},
	}}
}

// clearedRec is the last record of a player who leaves: every component at 0/0.
func clearedRec(ms, slot int) types.StatRecord {
	return types.StatRecord{TimeMS: ms, Slot: slot, Comps: map[int]types.StatValue{
		modeScoreComp: {}, coreKillsComp: {}, coreAssistsComp: {}, 21: {},
	}}
}

func statsOf(evs []NamedEvent, slot int) map[string][]int {
	out := map[string][]int{}
	for _, e := range evs {
		if e.Slot == slot {
			out[e.Stat] = append(out[e.Stat], e.TimeMS)
		}
	}
	return out
}

// TestDepartureKeepsWhatWasDoneOnce: a player who captured, grabbed and returned once each, and whose
// entity the film clears when he leaves, keeps the three.
func TestDepartureKeepsWhatWasDoneOnce(t *testing.T) {
	recs := []types.StatRecord{
		ctfRec(1000, 24, 0, 0, 0, 0),
		ctfRec(127315, 24, 0, 1, 0, 0),
		ctfRec(127381, 24, 0, 1, 0, 1),
		ctfRec(127766, 24, 1, 1, 0, 1),
		ctfRec(177348, 24, 1, 1, 1, 1),
		ctfRec(449490, 24, 0, 0, 0, 0),
	}
	want := map[string][]int{
		"flag_grabs": {127315}, "flag_secures": {127381}, "flag_captures": {127766}, "flag_returns": {177348},
	}
	if got := statsOf(NamedEventsFrom(recs, ObjectiveTypeFlag, nil), 24); !reflect.DeepEqual(got, want) {
		t.Errorf("events of the player who left = %v, want %v", got, want)
	}
}

// TestDepartureKeepsTheTotals: the published series of a counter ends on what the player did, and the
// key of the sheet pairing reads the same total.
func TestDepartureKeepsTheTotals(t *testing.T) {
	recs := []types.StatRecord{recKDA(10000, 12, 0, 1, 1, 1), clearedRec(90000, 12)}
	for name, c := range map[string]StatComponent{
		"kills": KillsComponent(), "deaths": DeathsComponent(), "assists": AssistsComponent(),
	} {
		pts := SeriesTotal(recs, c, false, nil)[12]
		if len(pts) == 0 || pts[len(pts)-1].Value != 1 {
			t.Errorf("%s = %v, want a series that ends at 1", name, pts)
		}
	}
	lines := []types.PlayerLine{{XUID: "1", Kills: 1, Deaths: 1, Assists: 1}, {XUID: "2"}}
	if got := SlotIdentityFrom(recs, lines, nil)[12]; got != "1" {
		t.Errorf("slot 12 = %q, want the player who has 1/1/1", got)
	}
}

// TestReplacementKeepsBothOccupants: on a seat that changes hands, the one capture of each occupant is
// an event, at its own instant.
func TestReplacementKeepsBothOccupants(t *testing.T) {
	with := func(r types.StatRecord, captures int64) types.StatRecord {
		r.Comps[21] = types.StatValue{A: captures}
		return r
	}
	recs := []types.StatRecord{
		with(recKDA(10000, 12, 0, 2, 1, 0), 0), with(recKDA(20000, 12, 0, 3, 1, 0), 1),
		clearedRec(40000, 12),                  // the first player leaves
		with(recKDA(50000, 12, 0, 0, 1, 0), 0), // the replacement counts from zero
		with(recKDA(70000, 12, 0, 1, 1, 0), 1),
	}
	if got := statsOf(NamedEventsFrom(recs, ObjectiveTypeFlag, nil), 12)["flag_captures"]; !reflect.DeepEqual(got, []int{20000, 70000}) {
		t.Errorf("captures at %v, want 20000 and 70000", got)
	}
}

// TestNoDepartureChangesNothing: without a clearing record the records are the caller's own, and a
// record that clears a team slot is not a departure.
func TestNoDepartureChangesNothing(t *testing.T) {
	recs := []types.StatRecord{ctfRec(1000, 6, 1, 0, 0, 0), ctfRec(2000, 6, 0, 0, 0, 0), ctfRec(3000, 10, 0, 1, 0, 0)}
	if got := withoutDepartures(recs); &got[0] != &recs[0] || len(got) != len(recs) {
		t.Error("no player left: the records must be returned as they are")
	}
}

// eightSeats is a film where nobody dies: eight players in seat order, their sheet, one kill each for
// the first four.
func eightSeats() (recs []types.StatRecord, seats []string, lines []types.PlayerLine) {
	for i := range 8 {
		k := 0
		if i < 4 {
			k = 1
		}
		xuid := strconv.Itoa(100 + i)
		seats = append(seats, xuid)
		lines = append(lines, types.PlayerLine{XUID: xuid, Kills: k})
		recs = append(recs, recKDA(1000*(i+1), 10+2*i, 0, k, 0, 0))
	}
	return recs, seats, lines
}

// TestSeatsNameThePlayersWhoNeverDied: no death and no distinct line, so only the seat order can name
// the slots.
func TestSeatsNameThePlayersWhoNeverDied(t *testing.T) {
	recs, seats, lines := eightSeats()
	before := ResolveRoundIdentity(recs, nil, nil).CompletedByLines(recs, lines)
	if got := before.At(10, 5000); got != "" {
		t.Fatalf("slot 10 already named %q: the case proves nothing", got)
	}
	id := before.CompletedBySeats(seats, lines)
	for i, want := range seats {
		if got := id.At(10+2*i, 5000); got != want {
			t.Errorf("slot %d = %q, want %q", 10+2*i, got, want)
		}
		if got := id.Origin(0, 10+2*i); got != OriginSeatOrder {
			t.Errorf("slot %d origin = %q, want %q", 10+2*i, got, OriginSeatOrder)
		}
	}
}

// TestSeatsAbstain: the cases where the order is not known to hold name nobody.
func TestSeatsAbstain(t *testing.T) {
	recs, seats, lines := eightSeats()
	id := ResolveRoundIdentity(recs, nil, nil)
	misplaced := FlatRoundIdentity(map[int]string{12: seats[4]})
	for name, got := range map[string]RoundIdentity{
		"a seat nobody played":      id.CompletedBySeats(seats, lines[:7]),
		"nine seats":                id.CompletedBySeats(append(append([]string{}, seats...), "999"), lines),
		"another player":            id.CompletedBySeats(append(append([]string{}, seats[:7]...), "999"), lines),
		"no sheet":                  id.CompletedBySeats(seats, nil),
		"a named slot out of place": misplaced.CompletedBySeats(seats, lines),
	} {
		if x := got.At(10, 5000); x != "" {
			t.Errorf("%s: slot 10 named %q, want nobody", name, x)
		}
	}
	two := FlatRoundIdentity(map[int]string{12: seats[1]})
	two.byRound[1] = map[int]string{}
	if x := two.CompletedBySeats(seats, lines).AtRound(1, 10); x != "" {
		t.Errorf("round 1: slot 10 named %q, want nobody (the slots are dealt again)", x)
	}
}
