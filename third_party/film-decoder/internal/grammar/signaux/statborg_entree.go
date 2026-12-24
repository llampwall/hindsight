package signaux

import (
	"slices"

	"github.com/JGtm/halo-infinite-film-decoder/internal/source"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// statborg_entree.go (LOCAL-CHANGE, infinite-theater-3d, fix/overtime-slot-names): the player a stat
// slot holds, read from the slot's own record.
//
// Component i57 of the stat entity, `statborg-entry-index-and-type-component` (the exe's reader
// FUN_1410be614), is R(32) entry then R(8) type. The entry's high 16 bits are the player's film index
// (his rank in the film's player table), the low 16 bits his team; the type is 0 on every player
// record. The game sends it in one packet of eight sparse records (component list = [57]) at match
// start, and again at every later round start as the last component of eight dense records (34
// components), because the slots are dealt again.
//
// Reaching it in a dense record needs every earlier component walked at its real width: i0 to i27 are
// the current-round values ([decodeStatComponent]); i28 to i55 the finalized ones (R(32) mask, then per
// set bit two {R(1); if 0, a varwidth value}); i56 is 32 x R(2). [decodeComponentsAvecArret] reads
// every index as an i0-type value, so its reading of i28 on is not this one, and it is left as it was:
// only i57 is set from this walk.
//
// The record keeps it as Comps[[StatborgEntreeComp]] = {A: film index, B: team}.

// StatborgEntreeComp is the component index of the slot-to-player entry.
const StatborgEntreeComp = 57

const (
	statCurrentLast   = 27 // i0..i27: current-round values
	statFinalizedLast = 55 // i28..i55: finalized values
	statSlotTableComp = 56 // i56: 32 x R(2)
	statEntryBits     = 32
	statEntryTypeBits = 8
	// statEntryFilmIndexMax: the film's player table has 32 seats.
	statEntryFilmIndexMax = 31
	// statSlotJoueurMin: the first player slot (6 and 8 are the teams).
	statSlotJoueurMin = 10
)

// lireEntree walks the listed components from `at` up to i57 at their real widths and returns the
// entry it holds. False: i57 is not listed, a width runs off the packet, or the entry fails the
// acceptance limits ([entreeAcceptable]).
func lireEntree(pay []byte, slot, at int, idx []int) (types.StatValue, bool) {
	if !slices.Contains(idx, StatborgEntreeComp) {
		return types.StatValue{}, false
	}
	q := at
	for _, i := range idx {
		var w int
		var ok bool
		switch {
		case i <= statCurrentLast:
			_, w, ok = decodeStatComponent(pay, q)
		case i <= statFinalizedLast:
			w, ok = finalizedWidth(pay, q)
		case i == statSlotTableComp:
			w, ok = 64, q+64 <= len(pay)*8
		case i == StatborgEntreeComp:
			if q+statEntryBits+statEntryTypeBits > len(pay)*8 {
				return types.StatValue{}, false
			}
			entry := source.BitsTronques(pay, q, statEntryBits)
			typ := source.BitsTronques(pay, q+statEntryBits, statEntryTypeBits)
			return entreeAcceptable(slot, entry, typ)
		}
		if !ok {
			return types.StatValue{}, false
		}
		q += w
	}
	return types.StatValue{}, false
}

// entreeAcceptable applies the limits without which a bit scan reads noise: a player slot, type 0, a
// film index inside the 32-seat table, team 0 or 1 (the header already demands generation 1).
func entreeAcceptable(slot int, entry, typ uint64) (types.StatValue, bool) {
	filmIndex, team := int64(entry>>16), int64(entry&0xffff)
	if slot < statSlotJoueurMin || slot > StatborgSlotMax || typ != 0 ||
		filmIndex > statEntryFilmIndexMax || team > 1 {
		return types.StatValue{}, false
	}
	return types.StatValue{A: filmIndex, B: team}, true
}

// finalizedWidth is the width of one finalized-value component (i28..i55): R(32) mask, then per set
// bit two {R(1); if 0, a varwidth value}.
func finalizedWidth(pay []byte, p int) (int, bool) {
	if p+32 > len(pay)*8 {
		return 0, false
	}
	mask := source.BitsTronques(pay, p, 32)
	q := p + 32
	for b := 0; b < 32; b++ {
		if mask>>uint(b)&1 == 0 {
			continue
		}
		for range 2 {
			if q+1 > len(pay)*8 {
				return 0, false
			}
			bit := source.BitsTronques(pay, q, 1)
			q++
			if bit != 0 {
				continue
			}
			_, n, ok := readStatVarWidth(pay, q)
			if !ok {
				return 0, false
			}
			q += n
		}
	}
	return q - p, true
}
