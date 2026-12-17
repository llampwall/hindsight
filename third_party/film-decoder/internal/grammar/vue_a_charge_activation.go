package grammar

// vue_a_charge_activation.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-05): the payload of genre 30
// `biped_equipment_activation`, ported from its reader 0x142f16ad8 (descriptor 0x144724d80) as the
// Library read it (the Library's film-format research). Without it `chargeDuGenre`
// returned nil and the rest of the tick's view-A list was dropped (`lireLaVueA`).

import "github.com/JGtm/halo-infinite-film-decoder/internal/grammar/lecture"

// GenreActivationDEquipement is the genre `biped_equipment_activation` (numbering of 0x140e453b4).
const GenreActivationDEquipement = 30

// activationModeAvecLancer is the 2-bit enum value (+0x14) whose payload carries the +0x20 flag.
const activationModeAvecLancer = 3

// chargeActivationDEquipement ports 0x142f16ad8, in its order: a gated R(32) handle (+0x00, INFERRED
// the object or equipment), the R(32) variant StringId (+0x04), the R(2) enum (+0x14), R(14) quantized
// [0, 1] (+0x10), R(1) (+0x16) and when it is clear R(3) (+0x17), R(4) (+0x0C), R(4) (+0x15); only for
// enum 3, R(1) (+0x20, a target present) and when set the target ([lireCibleDActivation]); last, R(1)
// and when set a 12-byte value at 16-bit precision (+0x38, INFERRED a position, read as three R(16)).
// LOCAL-CHANGE (infinite-theater-3d, 2026-12-16): each value is kept on `br.activationLue` instead
// of skipped, reading exactly the same bits.
func chargeActivationDEquipement(br *Lecteur) bool {
	m := lecture.MessageDActivation{}
	if br.ReadBit() {
		m.Handle, m.HasHandle = uint32(br.ReadBits(32)), true //nolint:gosec // +0x00, 32 bits
	}
	m.Variant = uint32(br.ReadBits(32))           //nolint:gosec // +0x04, the variant name StringId
	m.Mode = uint8(br.ReadBits(2))                //nolint:gosec // +0x14
	m.Valeur10 = uint16(br.ReadBits(14))          //nolint:gosec // +0x10
	if m.Drapeau16 = br.ReadBit(); !m.Drapeau16 { // +0x16
		m.Valeur17 = uint8(br.ReadBits(3)) //nolint:gosec // +0x17
	} else {
		m.Valeur17 = 0xFF
	}
	m.Valeur0C = uint8(br.ReadBits(4))                      //nolint:gosec // +0x0C
	m.Valeur15 = uint8(br.ReadBits(4))                      //nolint:gosec // +0x15
	if m.Mode == activationModeAvecLancer && br.ReadBit() { // +0x20
		m.Cible = true
		lireCibleDActivation(br)
	}
	if br.ReadBit() { // +0x38
		m.HasPosition = true
		for i := range m.Position {
			m.Position[i] = uint16(br.ReadBits(16)) //nolint:gosec // 16 bits
		}
	}
	br.activationLue = m
	return true
}

// messageDActivation assembles the genre 30 message view A just read: the payload kept on
// `br.activationLue` and the three message references [lireUnMessage] read before it.
func messageDActivation(br *Lecteur, debut int) lecture.MessageDActivation {
	m := br.activationLue
	m.Debut = uint32(debut) //nolint:gosec // position in a payload
	for i, r := range br.refsDuMessage {
		if r.presente {
			m.Ref[i], m.RefGen[i] = uint16(r.index), uint8(r.gen) //nolint:gosec // index 13 bits at most; generation 2 bits
			m.RefPresente |= 1 << uint(i)
		}
	}
	return m
}

// lireCibleDActivation reads the enum 3 target behind the +0x20 bit (cold path 0x14234fdf6; the
// Library's film-format research, CONFIRMED there): the 2-bit kind of 0x1407f0278 and its handle as
// [consume140c9e990] reads it (kind 1: a category-1 handle, probe bit then 13 or 9 bits then 2
// generation bits, then R(1)[R(6)] into +0x1C; kind 2: a category-2 handle, 8 bits plus 2 generation
// bits; films pass the handle flag as 1, 0x14080aad1), then the vector at +0x2C as [consume140c9e738]
// with record state 1 (R(1) zero vector, else a 20-bit cube-face direction and a 14-bit log magnitude
// in 0.01..10). At most 60 bits after the +0x20 bit. INFERRED: a targeted ability sticking to an object
// at a node and offset.
func lireCibleDActivation(br *Lecteur) {
	consume140c9e990(br)
	consume140c9e738(br, true)
}
