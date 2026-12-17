// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package weapons

// shield_health.go — the Spartan biped's "health" attachment: a shield generator pass over the
// body's own meshes, scaled by the shield (infinite-library docs/research/shield-break.md, "The
// armor-surface arcs: the health attachment's shield pass" and "The +0x30 writer, found").
//
// The biped (bipd ce809021) attaches effe e38f201a at fx_root, primary scale its object function 20
// (export 4cdfc14a, import shield_effects_vitality, turned off with body_vitality), secondary scale
// fx_camo. The effect holds one shield generator, efge 89f05d91: a hex lattice and filaments in the
// team color, every intensity a curve of the primary scale (effect scale A) times A again, its
// colors a curve of the secondary scale (effect scale B). The function's mapping is 0 at 0 and at
// 1, so the pass draws while the shield is partly down. The same attachment draws on the
// first-person arms (Jordan's captures, references\jordan\players\fp-shield-hit-arm-hex.png).
//
// The attachment is found by data, not by name: the biped's attachment whose effect holds a shield
// generator (the Library's ShieldEventGenerators) and whose primary scale imports
// shield_effects_vitality. Scale B, fx_camo, is 1 - active_camouflage.

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// importShieldEffectsVitality is the object function input the pass is scaled by.
const importShieldEffectsVitality = "shield_effects_vitality"

// ShieldHealth is the biped's shield generator attachment: its effect and marker, the names of the
// biped functions scaling it (A and B, resolved in Functions: functionValue in the view), and the
// effect's shield generators.
type ShieldHealth struct {
	Effect     string             `json:"effect"`
	Marker     string             `json:"marker"`
	ScaleA     string             `json:"scaleA"`
	ScaleB     string             `json:"scaleB"`
	Functions  []IdleFunction     `json:"functions"`
	Generators []*ShieldGenerator `json:"generators"`
}

// readShieldHealth reads the Spartan biped's shield generator attachments, their generators'
// textures written into dir: the health pass (scale A imports shield_effects_vitality) and the
// always-on fill (scale A a function with no import, so its value is the function's default; bipd
// ce809021 attachment 2, effe 661d5f3e at fx_root, efge 29e3893e, scale A function 32, export
// 0fe33d37, default 1, no turn-off). Either is nil (logged) when the biped holds none. An attachment
// scaled by any other import, or by a name no biped function exports (attachment 7, effe f737a1ba at
// the head, scale e2472ce1), is left out, logged: the view has no value for it.
func readShieldHealth(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, gm *library.Game) (health, fill *ShieldHealth, err error) {
	raw, err := gm.Extract(spartanBiped)
	if err != nil {
		slog.WarnContext(ctx, "shield health: biped unreadable", "err", err)
		return nil, nil, nil
	}
	scales, err := attachedScales(spartanBiped, raw)
	if err != nil {
		return nil, nil, fmt.Errorf("shield health: biped attachments: %w", err)
	}
	if scales == nil {
		return nil, nil, nil
	}
	// The function exporting a name (the last one, as the view's functionValue resolves it).
	functionOf := func(export string) (IdleFunction, bool) {
		for i := len(scales.Functions) - 1; i >= 0; i-- {
			if scales.Functions[i].Export == export {
				return scales.Functions[i], true
			}
		}
		return IdleFunction{}, false
	}
	for _, at := range scales.Effects {
		id, err := strconv.ParseUint(at.Effect, 16, 32)
		if err != nil || id == 0 {
			continue
		}
		gens, why, err := gm.ShieldEventGenerators(uint32(id))
		if err != nil || len(gens.Generators) == 0 {
			continue
		}
		f, known := functionOf(at.ScaleA)
		var slot **ShieldHealth
		switch {
		case known && f.Import == importShieldEffectsVitality:
			slot = &health
		case known && f.Import == "":
			slot = &fill
		default:
			slog.InfoContext(ctx, "shield health: generator attachment not scaled by the shield nor by a default, left out", "effe", at.Effect, "scaleA", at.ScaleA, "known", known, "import", f.Import)
			continue
		}
		if *slot != nil {
			slog.WarnContext(ctx, "shield health: a second attachment of the same kind, left out", "effe", at.Effect, "kept", (*slot).Effect)
			continue
		}
		for _, w := range why {
			slog.DebugContext(ctx, "shield health: generator left out", "effe", at.Effect, "why", w)
		}
		out := &ShieldHealth{Effect: at.Effect, Marker: at.Marker, ScaleA: at.ScaleA, ScaleB: at.ScaleB, Functions: scales.Functions, Generators: []*ShieldGenerator{}}
		for _, gid := range gens.Generators {
			g, err := readShieldGenerator(ctx, a, gameRoot, module, dir, gid)
			if err != nil {
				return nil, nil, fmt.Errorf("shield attachment generator %08x: %w", gid, err)
			}
			if g != nil {
				out.Generators = append(out.Generators, g)
			}
		}
		slog.InfoContext(ctx, "shield attachment read", "effe", out.Effect, "fill", slot == &fill, "generators", len(out.Generators), "scaleA", out.ScaleA, "scaleB", out.ScaleB)
		*slot = out
	}
	if health == nil {
		slog.WarnContext(ctx, "shield health: no biped attachment holds a shield-scaled generator")
	}
	if fill == nil {
		slog.WarnContext(ctx, "shield health: no biped attachment holds an always-on generator")
	}
	return health, fill, nil
}
