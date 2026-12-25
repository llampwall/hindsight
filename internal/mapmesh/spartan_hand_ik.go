// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

// spartan_hand_ik.go: the left hand's IK weight a body clip sets. The Spartan graph's left-hand IK
// point (jmad 6514a7e3, the Library's coverage-jmad-ik-sets.md 2026-12-24) takes its weight from
// the animation function `animation_event_function_left_hand_ik` (default 1.0, the exe's table
// built by 0x1401d0b00). A clip that sets it carries its curve in its function list
// (himap.GrapheAnimation.Functions); the curve is baked into the clip's glTF extras under
// LeftHandIKKey, one value per frame. A clip that does not set it carries nothing (the view uses
// the default 1.0 while the mode selects the set).

import (
	"math"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// LeftHandIKKey is the glTF animation extras key of a clip's left-hand IK weight curve.
const LeftHandIKKey = "leftHandIk"

// functionLeftHandIK is the StringID of `animation_event_function_left_hand_ik`.
const functionLeftHandIK = 0x97751513

// leftHandIKCurve returns the per-frame left-hand IK weight clip `c` sets, rounded to 1e-3; nil
// when its animation sets none or its functions do not read.
func leftHandIKCurve(gs *himap.GraphesAnimation, c *himap.ClipAnimation) []float64 {
	g := gs.Graphe(c.Graphe)
	if g == nil {
		return nil
	}
	fs, err := g.Functions(c.Animation.Rang)
	if err != nil {
		return nil
	}
	for _, f := range fs {
		if f.Name != functionLeftHandIK || len(f.Values) == 0 {
			continue
		}
		out := make([]float64, len(f.Values))
		for i, v := range f.Values {
			out[i] = math.Round(v*1000) / 1000
		}
		return out
	}
	return nil
}
