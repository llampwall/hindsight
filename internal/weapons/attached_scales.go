// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// attached_scales.go — what an object attachment's effect is scaled by. Every object attachment
// (the shared `object` base's attachments block, 208 bytes a record) names two of its object's
// functions by StringID, its primary and secondary scale; the engine feeds their values to the
// effect as inputs 13 and 14, "effect scale A" and "effect scale B" (infinite-library
// docs/research/translocator-scale-b.md §3, fn-input-enum.md). The view resolves each name through
// the object's own functions (`functionValue`); a chain that ends on a function with no import
// gives its default, a value the data fixes (the translocator anchor's 6f791d23: B = 1, so its disk
// 5b759074's scale curve reads 0.15).

import (
	"fmt"

	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// AttachedScales is one object's attachments, each with the names of the functions scaling it, and
// the object's functions those names resolve in.
type AttachedScales struct {
	Effects   []AnchorEffect `json:"effects"`
	Functions []IdleFunction `json:"functions"`
}

// idleFunctions converts an object's functions to the library's form.
func idleFunctions(fns []weaponicons.ObjectFunction) []IdleFunction {
	out := make([]IdleFunction, 0, len(fns))
	for _, f := range fns {
		m, _ := mappingOf(f.Mapping)
		out = append(out, IdleFunction{Import: functionName(f.Import), Default: f.Default,
			Export: functionName(f.Export), TurnOffWith: functionName(f.TurnOffWith), Invert: f.Invert, Mapping: m})
	}
	return out
}

// attachedScales reads the attachments and functions of the object tag `raw` (GlobalID id, any
// object group: a projectile, an equipment); nil when it has no effect attachment.
func attachedScales(id uint32, raw []byte) (*AttachedScales, error) {
	parsed, err := library.ReadObjectEffects(id, raw)
	if err != nil {
		return nil, err
	}
	out := &AttachedScales{Effects: []AnchorEffect{}}
	for _, at := range parsed.Attachments {
		out.Effects = append(out.Effects, AnchorEffect{Effect: fmt.Sprintf("%08x", at.Effect), Marker: fmt.Sprintf("%08x", at.Marker),
			ScaleA: functionName(at.PrimaryScale), ScaleB: functionName(at.SecondScale)})
	}
	if len(out.Effects) == 0 {
		return nil, nil
	}
	fns, err := weaponicons.ReadObjectFunctions(raw)
	if err != nil {
		return nil, err
	}
	out.Functions = idleFunctions(fns)
	return out, nil
}
