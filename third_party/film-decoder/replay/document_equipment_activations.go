package replay

// document_equipment_activations.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-16): every
// `biped_equipment_activation` (genre 30 of view A) the film records, published RAW on the frame
// axis. Its apply (0x142f10cb8 -> 0x1407e590c, mode 0) is the call that plays an ability's activate
// effect, so its frame is the activation's own instant for every equipment. Nothing is filtered:
// only a message before the first frame is left out, as every layer does, and none is relabeled.

import "github.com/JGtm/halo-infinite-film-decoder/types"

// EquipmentActivation is one genre 30 message on the document's frame axis.
type EquipmentActivation struct {
	// T is the frame index of the packet that writes the message (same axis as Point.T).
	T int `json:"t"`
	// Refs are the three message references as lives (index plus the base of their domain, domains
	// 4, 8, 7), in read order; nil when not written. INFERRED: refs[0] is the user's biped slot.
	Refs [3]*PingRef `json:"refs"`
	// Handle (+0x00): INFERRED an object or equipment handle; absent when not written.
	Handle *uint32 `json:"handle,omitempty"`
	// Variant (+0x04) is the "variant-name" StringId, raw.
	Variant uint32 `json:"variant"`
	// Mode (+0x14): 0 activation, 1 translocator, 2 ability event, 3 ability event with a target.
	Mode uint8 `json:"mode"`
	// V10, F16, V17, V0C, V15: the raw +0x10, +0x16, +0x17, +0x0C and +0x15 values, meaning unknown.
	V10 uint16 `json:"v10"`
	F16 bool   `json:"f16,omitempty"`
	V17 uint8  `json:"v17"`
	V0C uint8  `json:"v0c"`
	V15 uint8  `json:"v15"`
	// Target: mode 3 carried a target (+0x20); not kept.
	Target bool `json:"target,omitempty"`
	// PosQ (+0x38) is three raw R(16), INFERRED a position; absent when not written.
	PosQ *[3]uint16 `json:"posQ,omitempty"`
}

// buildEquipmentActivations projects the read messages on the frame axis.
func buildEquipmentActivations(in []types.EquipmentActivation, origin, step uint64) []EquipmentActivation {
	if len(in) == 0 || step == 0 {
		return nil
	}
	out := make([]EquipmentActivation, 0, len(in))
	for _, a := range in {
		if a.TimestampUS < origin {
			continue
		}
		e := EquipmentActivation{
			T: int((a.TimestampUS - origin) / step), Variant: a.Variant, Mode: a.Mode, //nolint:gosec // frame index
			V10: a.Value10, F16: a.Flag16, V17: a.Value17, V0C: a.Value0C, V15: a.Value15, Target: a.HasTarget,
		}
		for i := range a.Refs {
			if a.HasRef[i] {
				e.Refs[i] = &PingRef{Index: uint64(a.Refs[i].Slot), Gen: uint64(a.Refs[i].Gen)}
			}
		}
		if a.HasHandle {
			h := a.Handle
			e.Handle = &h
		}
		if a.HasPosition {
			p := a.PositionQ
			e.PosQ = &p
		}
		out = append(out, e)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
