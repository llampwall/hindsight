// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package himap — animation_key_events.go (LOCAL-CHANGE (infinite-theater-3d)): a clip's frame
// (key) events, the frames from which the game lets the clip be cut and by what, and the frames
// its actions take effect on. Ported from The Library's clip_keys.go (infinite-library,
// `libtool clipkeys`):
//
//	member +0x10 frame events (4 bytes): type u16 +0 (the frame event type enum of Z-15's
//	             frms.xml and jmad.xml, keyEventTypeNames), frame u16 +2 (the clip frame it lies on)
//
// The records are not a fixed per-clip struct: their order differs between clips (the BR75's
// reload_full lists primary_keyframe first, its reload_empty allow_interruption first).
package himap

import "fmt"

const (
	memberOffKeyEvents   = 0x10
	memberKeyEventStride = 4
)

// ClipKeyEvent is one frame (key) event of a clip: type Type (KeyEventTypeNames) on frame Frame.
type ClipKeyEvent struct {
	Type  int
	Frame int
}

// Name is the event type's schema name, or "type <n>" outside the enum.
func (k ClipKeyEvent) Name() string {
	if k.Type >= 0 && k.Type < len(KeyEventTypeNames) {
		return KeyEventTypeNames[k.Type]
	}
	return fmt.Sprintf("type %d", k.Type)
}

// KeyEventTypeNames is the frame event type enum, in the order of Z-15's frms.xml ("frame
// events"/"animation events"/"type") and jmad.xml, as the Library's clip_keys.go lists it.
var KeyEventTypeNames = []string{"none", "primary_keyframe", "secondary_keyframe", "tertiary_keyframe",
	"left_foot", "right_foot", "allow_interruption", "do_not_allow_interruption", "both_feet_shuffle",
	"body_impact", "left_foot_lock", "left_foot_unlock", "right_foot_lock", "right_foot_unlock",
	"blend_range_marker", "stride_expansion", "stride_contraction", "ragdoll_keyframe",
	"drop_weapon_keyframe", "match_a", "match_b", "match_c", "match_d", "jetpack_closed", "jetpack_open",
	"sound_event", "effect_event", "left_hand", "right_hand", "grenade", "melee", "interact_device",
	"shield_raise", "activate_equipment", "aoe_attack", "equipment", "jink_fire", "align_to_target",
	"block_exiting", "set_interruptable", "disable_shooting", "re_enable_shooting",
	"skip_crouch_transition", "start_bamf", "end_bamf", "hide", "frame_attachment_objects_show",
	"frame_attachment_objects_hide", "creature_physics_mode_change", "melee_range",
	"frame_attachment_switch_to_secondary_parent_marker",
	"frame_attachment_switch_to_default_parent_marker", "allow_sprint_interrupt"}

// decodeKeyEvents decodes nb 4-byte frame event records from b.
func decodeKeyEvents(b []byte, nb int) []ClipKeyEvent {
	if nb <= 0 || len(b) < nb*memberKeyEventStride {
		return nil
	}
	out := make([]ClipKeyEvent, 0, nb)
	for k := 0; k < nb; k++ {
		e := k * memberKeyEventStride
		out = append(out, ClipKeyEvent{Type: int(u16(b, e)), Frame: int(u16(b, e+2))})
	}
	return out
}

// memberKeyEvents reads the frame events of the member at offset o of block `block`; nil without
// any (or unreadable: a member's events never stop the graph's read).
func memberKeyEvents(n *navigateurTag, block, o int) []ClipKeyEvent {
	b, nb, err := n.enregistrements(block, o+memberOffKeyEvents, memberKeyEventStride)
	if err != nil {
		return nil
	}
	return decodeKeyEvents(b, nb)
}

// KeyEvents returns the frame events of animation `rank`, in member order; nil without any.
func (g *GrapheAnimation) KeyEvents(rank int) []ClipKeyEvent {
	if rank < 0 || rank >= len(g.Animations) {
		return nil
	}
	a := g.Animations[rank]
	m, ok := g.membres[[2]int{a.Groupe, a.Membre}]
	if !ok {
		return nil
	}
	return m.keys
}
