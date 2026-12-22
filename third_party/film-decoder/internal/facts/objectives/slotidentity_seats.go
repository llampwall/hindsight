package objectives

import (
	"slices"
	"strconv"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// slotidentity_seats.go (LOCAL-CHANGE, infinite-theater-3d, fix/film-stat-records): the owner of a
// stat slot read from the film's own player table, without his deaths.
//
// The game hands out the player stat slots (10, 12, ... 24) in the order of the player table of
// chunk_00 when the match starts. CONFIRMED against the slots the other paths name: on 200 films, every
// first round of a film with eight seats held by the eight players of the match sheet follows it. The
// order does NOT hold in a later round (the slots are dealt again), nor when a seat is held by somebody
// who never played (his place is skipped and the slots after it shift), hence the guards.

// OriginSeatOrder: the slot's rank in the player table of the film.
const OriginSeatOrder = "film_seat_order"

// playerSlotFirst is the first player slot; the player slots are the even ones from it.
const playerSlotFirst = 10

// playerSlots is how many player slots the stat entity has.
const playerSlots = 8

// CompletedBySeats names the slots of the first round nobody named by their seat. `seats` holds the
// xuids of the film's player table in seat order.
//
// It names nothing unless the table holds exactly eight seats, the sheet names the same eight players,
// and every slot of the round already named sits at its seat. A seat that changed hands is left to its
// occupations.
func (ri RoundIdentity) CompletedBySeats(seats []string, lines []types.PlayerLine) RoundIdentity {
	if len(seats) != playerSlots || !samePlayers(seats, lines) {
		return ri
	}
	for slot, xuid := range ri.byRound[0] {
		i := (slot - playerSlotFirst) / 2
		if xuid != "" && (i < 0 || i >= playerSlots || seats[i] != xuid) {
			return ri
		}
	}
	for slot, occ := range ri.occupations[0] {
		for _, o := range occ {
			if o.XUID != "" && slices.Contains(seats, o.XUID) && seats[(slot-playerSlotFirst)/2] != o.XUID {
				return ri
			}
		}
	}
	out := ri.copieProfonde()
	if out.byRound == nil {
		out.byRound = map[int]map[int]string{}
	}
	if out.byRound[0] == nil {
		if len(out.byRound) > 0 {
			return ri // the first round has no bounds of its own: an instant could not be placed in it
		}
		out.byRound[0] = map[int]string{}
	}
	if out.origins == nil {
		out.origins = map[int]map[int]string{}
	}
	if out.origins[0] == nil {
		out.origins[0] = map[int]string{}
	}
	for i, xuid := range seats {
		slot := playerSlotFirst + 2*i
		if out.byRound[0][slot] != "" || out.occupations[0][slot] != nil {
			continue
		}
		out.byRound[0][slot], out.origins[0][slot] = xuid, OriginSeatOrder
	}
	return out
}

// samePlayers says the sheet names exactly the players of the seats.
func samePlayers(seats []string, lines []types.PlayerLine) bool {
	if len(lines) != len(seats) {
		return false
	}
	seen := map[string]bool{}
	for _, l := range lines {
		if _, err := strconv.ParseUint(l.XUID, 10, 64); err != nil || !slices.Contains(seats, l.XUID) {
			return false
		}
		seen[l.XUID] = true
	}
	return len(seen) == len(seats)
}
