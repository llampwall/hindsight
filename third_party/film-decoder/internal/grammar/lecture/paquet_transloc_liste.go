package lecture

// paquet_transloc_liste.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-18): a genre 117
// `EquipmentTranslocatorTeleportEffects` message read by the view-A LIST reader at a position
// other than the head of its tick (the head is already published by the separate head-of-tick
// scan, transloc_events.go `canalDesTeleportations`).

// MessageDeTranslocateurListe is one mid-tick genre 117 message the list reader read: its first
// reference (the unit, domain 2 of [VueA] -> slot = index + 512, the same closure as the
// head-of-tick scan uses) and the two quantized positions the charge read, when it read them.
type MessageDeTranslocateurListe struct {
	// Debut is the message's first bit in the payload.
	Debut uint32
	// Ref0 and Ref0Gen are the first reference (the unit); Ref0Presente says it was read.
	Ref0         uint16
	Ref0Gen      uint8
	Ref0Presente bool
	// From/To are the departure and arrival positions, dequantized, when HasPositions.
	From, To       [3]float32
	HasPositions   bool
}
