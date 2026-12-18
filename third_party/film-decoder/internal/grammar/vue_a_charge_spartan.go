package grammar

// vue_a_charge_spartan.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-18): the payload of genre 93
// activate_spartan_ability, ported from its reader 0x142ef8d94 (descriptor 0x144724c78, apply
// 0x142ef7510) as the Library read it (CONFIRMED static read from the game's exe,
// lan-film-format.md "Genre 93", 2026-12-18). Without it `chargeDuGenre` returned nil for genre 93
// and the rest of the tick's view-A list was dropped (`lireLaVueA`).

import "github.com/JGtm/halo-infinite-film-decoder/internal/grammar/lecture"

// largeurDirectionSpartan is the R(24) width of the slot 0 unit direction (0x14076dc04(.., 0x18) ->
// 0x1406d8288), wider than genre 30's 19-bit direction ([largeurDirection]).
const largeurDirectionSpartan = 24

// slotNonLu is the Slot value when Deactivate was set and the slot was never read.
const slotNonLu = -2

// chargeActivationSpartan ports 0x142ef8d94, in its order: a 15-bit sequence number (+0x00), a
// 1-bit deactivate flag (+0x02; if set, nothing more is read), else a 2-bit slot minus 1 (+0x03,
// so -1..2). Slot -1 and slot 1 read nothing further (lan-film-format.md: "Slots -1 and 1 read
// nothing after the slot"). Slot 0 adds a 2-bit value (+0x18) and a 24-bit unit direction (+0x0c).
// Slot 2's target sub-struct has no single exact width (the doc: "from 20 bits up", conditional on
// an object handle, a bounds-set pick and other optional fields) and is not ported here: it
// returns false, the same way an unknown genre does, rather than guess a width.
func chargeActivationSpartan(br *Lecteur) bool {
	m := lecture.MessageDActivationSpartan{Slot: slotNonLu}
	m.Sequence = uint16(br.ReadBits(15)) //nolint:gosec // +0x00, R(15)
	if m.Deactivate = br.ReadBit(); m.Deactivate {
		br.activationSpartanLue = m
		return true
	}
	m.Slot = int8(br.ReadBits(2)) - 1 //nolint:gosec // +0x03, R(2) - 1, so -1..2
	switch m.Slot {
	case -1, 1:
		// nothing more is read
	case 0:
		m.Valeur18 = uint8(br.ReadBits(2))                          //nolint:gosec // +0x18, R(2)
		m.Direction = uint32(br.ReadBits(largeurDirectionSpartan)) //nolint:gosec // +0x0c, R(24)
	default: // slot 2 (or an out-of-range value the game never writes)
		return false
	}
	br.activationSpartanLue = m
	return true
}
