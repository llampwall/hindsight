package lecture

// paquet_activations.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-16): one genre 30
// `biped_equipment_activation` message of view A, as its reader 0x142f16ad8 reads it (the Library's
// `docs/research/lan-film-format.md`, "Genre 30 biped_equipment_activation payload"). Read before
// only to stay aligned, then thrown away.

// MessageDActivation is one `biped_equipment_activation` message: the message's three references
// (domains 4, 8, 7 of the genre's descriptor) and its payload, raw. Field names carry the struct
// offset the game writes them to.
type MessageDActivation struct {
	// Debut is the message's first bit in the payload.
	Debut uint32
	// Ref and RefGen are the message references; RefPresente bit i says reference i was read.
	Ref         [3]uint16
	RefGen      [3]uint8
	RefPresente uint8
	// Handle (+0x00, gated R(32); INFERRED an object or equipment handle) when HasHandle.
	Handle    uint32
	HasHandle bool
	// Variant (+0x04, R(32)) is the "variant-name" StringId. CONFIRMED.
	Variant uint32
	// Mode (+0x14, R(2)): 0 the normal activation (0x1407e590c, the activate effect), 1 the
	// translocator code, 2 an ability event, 3 an ability event with a target. CONFIRMED (apply
	// 0x142f10cb8 switch at 0x142f10ef0).
	Mode uint8
	// Valeur10 (+0x10) is the raw R(14) quantized over [0, 1]; the game keeps 1.0 when nonzero, else
	// 0. Meaning UNKNOWN.
	Valeur10 uint16
	// Drapeau16 (+0x16, R(1)); when clear Valeur17 (+0x17) is R(3), when set the game writes 0xFF.
	// Meaning UNKNOWN.
	Drapeau16 bool
	Valeur17  uint8
	// Valeur0C (+0x0C, R(4)) and Valeur15 (+0x15, R(4), 0x14101d200). Meaning UNKNOWN.
	Valeur0C uint8
	Valeur15 uint8
	// Cible (+0x20) says the mode 3 target and offset vector were read (skipped, not kept).
	Cible bool
	// Position (+0x38) is the trailing 12-byte value as three raw R(16), when HasPosition. INFERRED a
	// position; not dequantized.
	Position    [3]uint16
	HasPosition bool
}
