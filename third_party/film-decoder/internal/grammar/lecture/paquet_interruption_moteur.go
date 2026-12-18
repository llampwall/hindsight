package lecture

// paquet_interruption_moteur.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-18): the genre 13
// `motor_system_interruption` payload, read by the grammar's charge function
// (vue_a_charge_interruption.go) but not yet collected into [FluxVueA] or any document field — a
// later change can export it the way genre 30's [MessageDActivation] was, following
// [chargeActivationDEquipement]'s shape.

// MessageDInterruptionMoteur is the genre 13 `motor_system_interruption` payload: descriptor
// 0x144724ce0, reader 0x142ef8f44 -> 0x142ef47c8, apply 0x142ef7848 (CONFIRMED static read from
// the Library's exe read, 2026-12-18; a walk over real films was still running on the Library's
// side at the time of this port). References: ref0 domain 4 (the unit), ref1 domain 8, ref2
// domain 7 ([tableDesGenresVueA], genre table code "487", already listed before this port).
type MessageDInterruptionMoteur struct {
	// Debut is the message's first bit in the payload.
	Debut uint32
	// Ref and RefGen are the message references; RefPresente bit i says reference i was read.
	Ref         [3]uint16
	RefGen      [3]uint8
	RefPresente uint8
	// Sel is the 1-bit selector: true picks Key (an action key, R(7), 0..99), false picks Slot (a
	// motor slot index, R(2), 0..3). The field not selected is -1.
	Sel  bool
	Key  int16
	Slot int8
	// Flag (R(1), last bit of the payload): set runs a follow-on task after the interrupt, clear
	// clears the motor task entry. Meaning for this comment only, from the apply at 0x142ef7848.
	Flag bool
}
