package grammar

// vue_a_charge_interruption.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-18): the payload of
// genre 13 `motor_system_interruption`, ported from its reader 0x142ef8f44 -> 0x142ef47c8
// (descriptor 0x144724ce0, apply 0x142ef7848) as the Library read it (CONFIRMED static read from
// the game's exe; a walk over real films was still running on the Library's side at port time).
// Without it `chargeDuGenre` returned nil for genre 13 and the rest of the tick's view-A list was
// dropped ([lireLaVueA]), the hole pinned by `TestUneVueALueEnPartieNeDecideRien` ("genre 13 non
// porte").

import "github.com/JGtm/halo-infinite-film-decoder/internal/grammar/lecture"

// cleActivationMax is the exclusive upper bound of the 7-bit action key (+0x144724ce0's reader,
// R(7), 0..99): a value at or above it is a read the game never writes, so the message is treated
// as unreadable, the same way an unknown genre is today.
const cleActivationMaxMoteur = 100

// chargeInterruptionMoteur ports 0x142ef8f44 -> 0x142ef47c8, in its order: 1 bit `sel` ; if set, a
// 7-bit action key (0..99, else the read is unreadable) and the slot is -1 ; if clear, a 2-bit
// motor slot index (0..3) and the key is -1 ; then 1 bit `flag`. LOCAL-CHANGE (infinite-theater-3d,
// 2026-12-18): kept on `br.interruptionMoteurLue` instead of skipped, reading exactly the same
// bits, so a later change can export it as genre 30's [chargeActivationDEquipement] was.
func chargeInterruptionMoteur(br *Lecteur) bool {
	m := lecture.MessageDInterruptionMoteur{Key: -1, Slot: -1}
	if m.Sel = br.ReadBit(); m.Sel { // +0x144724ce0's reader, R(1)
		key := int(br.ReadBits(7)) // R(7), 0..99
		if key >= cleActivationMaxMoteur {
			return false // a key the game never writes: treat as an unknown genre
		}
		m.Key = int16(key)
	} else {
		m.Slot = int8(br.ReadBits(2)) //nolint:gosec // R(2), 0..3
	}
	m.Flag = br.ReadBit()
	br.interruptionMoteurLue = m
	return true
}
