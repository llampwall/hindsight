package lecture

// paquet_activation_spartan.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-18): the genre 93
// activate_spartan_ability payload, read by the grammar's charge function
// (vue_a_charge_spartan.go) but not yet collected into [FluxVueA] or any document field.

// MessageDActivationSpartan is the genre 93 `activate_spartan_ability` payload: descriptor
// 0x144724c78, reader 0x142ef8d94, apply 0x142ef7510 (CONFIRMED static read, the Library's
// lan-film-format.md "Genre 93", 2026-12-18).
type MessageDActivationSpartan struct {
	// Sequence is the 15-bit sequence number (+0x00).
	Sequence uint16
	// Deactivate is the 1-bit deactivate flag (+0x02). When set, nothing else on this struct was
	// read from the message.
	Deactivate bool
	// Slot is the 2-bit slot minus 1 (+0x03), so -1..2. -2 when Deactivate is set (not read).
	Slot int8
	// Valeur18 (+0x18) and Direction (+0x0c, R(24) raw) are read only when Slot == 0.
	Valeur18  uint8
	Direction uint32
}
