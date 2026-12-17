package types

// equipment_activation.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-16): the film's own
// equipment activation, view A genre 30 `biped_equipment_activation`, published raw as read
// (grammar.ScanEquipmentActivations). Its apply (0x142f10cb8 -> 0x1407e590c) is the call that plays
// an ability's activate effect, so its instant is the activation's instant for every equipment.

// EquipmentActivationStats counts genre 30 in a film's view-A lists: Listed, every genre 30 selector
// the lists name (the one that stopped a list included); Read, the messages read whole. Listed >
// Read means lists stop on it; Listed == 0 means no readable list reaches one.
type EquipmentActivationStats struct{ Listed, Read int }

// EquipmentActivation is one `biped_equipment_activation` message.
type EquipmentActivation struct {
	// TimestampUS is the tick's instant.
	TimestampUS uint64
	// Refs are the message's three references as lives (raw index plus the base of their domain,
	// domains 4, 8, 7); HasRef[i] says reference i was written. INFERRED: Refs[0] (domain 4, base
	// 0x200) is the user's biped life, comparable to BipedPosition.Slot; not yet checked on a film.
	Refs   [3]LifeKey
	HasRef [3]bool
	// Handle (+0x00) when HasHandle. INFERRED an object or equipment handle.
	Handle    uint32
	HasHandle bool
	// Variant (+0x04) is the "variant-name" StringId. CONFIRMED.
	Variant uint32
	// Mode (+0x14): 0 activation (activate effect), 1 translocator, 2 ability event, 3 ability event
	// with a target. CONFIRMED by the apply's switch (0x142f10ef0).
	Mode uint8
	// Value10 (+0x10, R(14) over [0, 1]), Flag16 (+0x16), Value17 (+0x17, 0xFF when Flag16),
	// Value0C (+0x0C, R(4)), Value15 (+0x15, R(4)): raw, meaning UNKNOWN.
	Value10 uint16
	Flag16  bool
	Value17 uint8
	Value0C uint8
	Value15 uint8
	// HasTarget: mode 3 carried its target and offset vector (+0x20); not kept.
	HasTarget bool
	// PositionQ (+0x38) is the trailing value as three raw R(16) when HasPosition. INFERRED a
	// position; not dequantized.
	PositionQ   [3]uint16
	HasPosition bool
}
