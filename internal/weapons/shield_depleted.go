// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package weapons

// shield_depleted.go — the shield's particle effects drawn on the body, at body markers:
//
//   - the broken shield's electric arcs: the Spartan biped's attachment gated by shield_depleted
//     (turned off by body_vitality), `effe 5f5e948b` (infinite-library shield-break.md §1.4 and its
//     Addendum 2, "Structure recap"): 9 prt3 systems on 6 locations, the location `replace`
//     (54b94882) being the attachment's marker (fx_root), the other five Spartan body markers whose
//     names are not in any dictionary (aac8ebce, c9b10bcc, d6b57b57, bd3be44a, e9c3c6a1);
//   - the break itself: the model's "shield" damage section's instant response at threshold 0,
//     `effe 85659616` (shield-break.md §1.3), its prt3 systems (its shield generator and GPU sparks
//     are drawn by the view's shield shell and spark pools, shield_events.go).
//
// Each effect goes in the shot table's effects like the translocator's active effect, its
// locations mapped to body marker keys, and the markers spartanBodyMarkers does not name into the
// index's body_markers under their hex StringID.

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"

	"github.com/JGtm/halo-infinite-map-images/library"
)

// ShieldBodyEffect is a shield effect the view plays on a player's body: its effect (an id in
// ShotTable.Effects) and, per location its systems name, the body marker key (Index.BodyMarkers)
// it plays at. A location without a body marker is left out.
type ShieldBodyEffect struct {
	Effect    string            `json:"effect"`
	Locations map[string]string `json:"locations"`
	// GadgetMarkers: for an equipment activate effect (equipment_activate.go), each location its
	// systems name that the equipment's gadget model carries (the repulsor's d50de22b, 01f64024),
	// every instance's position and rotation in that model's space at rest (GLB axes); played at the
	// drawn gadget. Absent for a shield effect.
	GadgetMarkers         map[string][][3]float64 `json:"gadgetMarkers,omitempty"`
	GadgetMarkerRotations map[string][][4]float64 `json:"gadgetMarkerRotations,omitempty"`
	// AbilitySeconds: for an equipment activate effect, its ability's duration (abilities record
	// +0x4: the Repulsor's 0.2 s), when the deactivation comes; 0 for none (-1 in the tag: no timed
	// end, the Threat Sensor's) or a shield effect.
	AbilitySeconds float32 `json:"abilitySeconds,omitempty"`
	// LivesAfterDeactivation: the ability's secondary flags (+0x64) bit 26, "Activation effects live
	// after deactivation" (Active Camo, Overshield): the deactivation does not stop the effect (exe
	// 0x140a0e674, infinite-library equipment-activate-effects.md). Clear: the effect stops at
	// AbilitySeconds.
	LivesAfterDeactivation bool `json:"livesAfterDeactivation,omitempty"`
	// ArmsMarkers: for an equipment activate effect, each marker its locations name (the keys of
	// Locations' values) as the first-person arms' model carries it (mode 00003a73: 837cc441 on
	// b_l_hand, fx_root on b_pedestal, fx_camera 4223c819 on node 6), every instance on the arms'
	// bones. The exe's first-person marker search (0x1407f3870, run after the third-person pass)
	// finds a location on the hands model first, so in first person the view plays it there.
	ArmsMarkers map[string][]BodyMarker `json:"armsMarkers,omitempty"`
	// Flares: for an equipment activate effect, its lens flare parts (activateFlares: the camo's
	// b6c254ee lens 9e681ef4, the Overshield's 65376388 lenses de41bca7, dc653bba, da05e795), each
	// with its location (a key of Locations, "" for `replace`), its camera mode, and its event's
	// start and duration as the effect's lights carry them. Absent for a shield effect.
	Flares []IdleFlare `json:"flares,omitempty"`
	// CamoParts: for an equipment activate effect, its camo effect (`cmoe`) parts (activateCamoParts:
	// the Active Camo's b6c254ee event 4, cmoe fa9b5489), each added to the wearer's own camo amount
	// while it plays. Absent for a shield effect.
	CamoParts []CamoPart `json:"camoParts,omitempty"`
}

// shieldBodyEffects reads the Spartan's depleted loop and break effect into out (each nil, logged,
// when the Library's readers or the effect cannot be read).
func (r shotReader) shieldBodyEffects(ctx context.Context, out *ShotTable) error {
	if r.gm == nil {
		return nil
	}
	events, _, _, err := r.gm.ShieldEvents(spartanBiped, spartanModel)
	if err != nil {
		slog.WarnContext(ctx, "shield body effects: shield events unreadable", "err", err)
		return nil
	}
	for _, ev := range events {
		var slot **ShieldBodyEffect
		switch ev.Name {
		case library.ShieldEventDepleted:
			slot = &out.ShieldDepleted
		case library.ShieldEventBreak:
			slot = &out.ShieldBreak
		default:
			continue
		}
		if ev.Effect == 0 {
			continue
		}
		ok, err := r.drawnEffect(ctx, ev.Effect, out.Effects)
		if err != nil {
			return err
		}
		key := fmt.Sprintf("%08x", ev.Effect)
		if !ok || len(out.Effects[key].Systems) == 0 {
			slog.WarnContext(ctx, "shield body effect has no particle system", "event", ev.Name, "effe", key)
			continue
		}
		*slot = &ShieldBodyEffect{Effect: key, Locations: bodyLocations(out.Effects[key], ev.Marker)}
		slog.InfoContext(ctx, "shield body effect read", "event", ev.Name, "effe", key, "systems", len(out.Effects[key].Systems), "locations", len((*slot).Locations))
	}
	return nil
}

// bodyLocations maps each location fx's systems name to its body marker key: `replace` to the
// event marker's (fx_root, a name spartanBodyMarkers knows), a location spartanBodyMarkers names
// to that name, any other to its StringID in 8 hex digits (readBodyMarkers exports it so).
func bodyLocations(fx ShotEffect, marker uint32) map[string]string {
	out := map[string]string{}
	for _, s := range fx.Systems {
		v, err := strconv.ParseUint(s.Location, 16, 32)
		if err != nil {
			continue
		}
		loc := uint32(v)
		if loc == locationReplace {
			loc = marker
		}
		if loc == 0 {
			continue // `replace` with no event marker: the biped's origin, not a body marker
		}
		out[s.Location] = bodyMarkerKey(loc)
	}
	return out
}

// bodyMarkerKey is marker id's key in Index.BodyMarkers: its name when spartanBodyMarkers knows it,
// else its StringID in 8 hex digits.
func bodyMarkerKey(id uint32) string {
	for name, v := range spartanBodyMarkers {
		if v == id {
			return name
		}
	}
	return fmt.Sprintf("%08x", id)
}

// shieldBodyMarkers are the body markers the shield's body effects play at that spartanBodyMarkers
// does not name (key -> StringID), for readBodyMarkers; nil without either effect.
func shieldBodyMarkers(t *ShotTable) map[string]uint32 {
	if t == nil || (t.ShieldDepleted == nil && t.ShieldBreak == nil && len(t.EquipmentActivate) == 0 && t.KnockbackBiped == nil && t.ThrusterEvade == nil) {
		return nil
	}
	out := map[string]uint32{}
	// The thruster's contrail plays at d1b1ddf0 (60 instances on b_spine3, one per chest permutation).
	effects := []*ShieldBodyEffect{t.ShieldDepleted, t.ShieldBreak, t.KnockbackBiped, t.ThrusterEvade}
	// The equipment activate effects play on the body the same way (equipment_activate.go).
	for _, e := range t.EquipmentActivate {
		effects = append(effects, e)
	}
	for _, e := range effects {
		if e == nil {
			continue
		}
		for _, key := range e.Locations {
			if _, named := spartanBodyMarkers[key]; named {
				continue
			}
			if v, err := strconv.ParseUint(key, 16, 32); err == nil {
				out[key] = uint32(v)
			}
		}
	}
	return out
}
