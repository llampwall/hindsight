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

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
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

// readShieldHealth reads the Spartan biped's shield generator attachment, its generators' textures
// written into dir; nil (logged) when the biped holds none.
func readShieldHealth(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, gm *library.Game) (*ShieldHealth, error) {
	raw, err := gm.Extract(spartanBiped)
	if err != nil {
		slog.WarnContext(ctx, "shield health: biped unreadable", "err", err)
		return nil, nil
	}
	scales, err := attachedScales(spartanBiped, raw)
	if err != nil {
		return nil, fmt.Errorf("shield health: biped attachments: %w", err)
	}
	if scales == nil {
		return nil, nil
	}
	// The view feeds the shield's own value (the film's shield fraction): an attachment scaled by
	// any other import is left out, logged (the biped's second generator attachment, effe 661d5f3e,
	// efge 29e3893e, with a cmoe part).
	importOf := func(export string) string {
		for i := len(scales.Functions) - 1; i >= 0; i-- {
			if scales.Functions[i].Export == export {
				return scales.Functions[i].Import
			}
		}
		return ""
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
		if imp := importOf(at.ScaleA); imp != importShieldEffectsVitality {
			slog.InfoContext(ctx, "shield health: generator attachment not scaled by the shield, left out", "effe", at.Effect, "scaleA", at.ScaleA, "import", imp)
			continue
		}
		for _, w := range why {
			slog.DebugContext(ctx, "shield health: generator left out", "effe", at.Effect, "why", w)
		}
		out := &ShieldHealth{Effect: at.Effect, Marker: at.Marker, ScaleA: at.ScaleA, ScaleB: at.ScaleB, Functions: scales.Functions, Generators: []*ShieldGenerator{}}
		for _, gid := range gens.Generators {
			g, err := readShieldGenerator(ctx, a, gameRoot, module, dir, gid)
			if err != nil {
				return nil, fmt.Errorf("shield health generator %08x: %w", gid, err)
			}
			if g != nil {
				out.Generators = append(out.Generators, g)
			}
		}
		slog.InfoContext(ctx, "shield health read", "effe", out.Effect, "generators", len(out.Generators), "scaleA", out.ScaleA, "scaleB", out.ScaleB)
		return out, nil
	}
	slog.WarnContext(ctx, "shield health: no biped attachment holds a shield generator")
	return nil, nil
}
