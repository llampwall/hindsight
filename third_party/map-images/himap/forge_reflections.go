// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package himap — forge_reflections.go: a Forge variant's Reflection Volumes, published for the
// viewer to capture its reflection cubes at.
//
// LOCAL-CHANGE (infinite-theater-3d, onyx): new file. A Forge map's reflection cubes are never
// published (cubemap.blob 404s on every Forge map): the game client renders them at load from the
// map variant's placed "Reflection Volume" objects (mapvar.ReflectionVolume, type 43333489, bag
// #8.28[0]; infinite-library forge-cubemap-blob.md). VolumesReflexionForge turns each into the
// same ReflectionVolume the level's own `Cubemap Volumes` read into (reflection_volumes.go), so
// the viewer weights them with the game's fade, and MaillageMonde publishes them under
// `scenes[0].extras.levelupForgeReflections` (volumeExtra's shape, no cube: the viewer captures it).
//
// CONFIRMED (Jordan's Forge panel on Solitude's 8, mapvar cubemap_test.go): center = the object's
// position; the box = the shape bag's full X and Y sizes and its height (up #7 above, down #8 below
// the position); Active on, Prism, Parallax on, Intensity 1, Blend On Top off, Blend Distance 5.00
// when the record stores nothing. INFERRED: the panel's blend distance is in Forge display units
// (world x 10, like its positions), so 5.00 is 0.5 world units; Orientation is the yaw of the
// object's forward (0 on all of Solitude's).
package himap

import (
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// CleReflexionsForgeGLB is the `scenes[0].extras` key of a Forge variant's reflection volumes.
const CleReflexionsForgeGLB = "levelupForgeReflections"

// forgePanelUnitsPerWorld: Forge's panel shows world units x 10 (CONFIRMED for positions and sizes
// on Solitude's 8 volumes; INFERRED for the blend distance).
const forgePanelUnitsPerWorld = 10.0

// VolumesReflexionForge returns the variant's Reflection Volumes that carry a box (shape family 3),
// in object order. A volume without a box shape is skipped: its extent is unknown.
func VolumesReflexionForge(objs []mapvar.Object) []ReflectionVolume {
	var out []ReflectionVolume
	for _, o := range objs {
		rv := o.ReflectionVolume
		s := o.ShapeRaw
		if rv == nil || s == nil || s.Family != 3 {
			continue
		}
		const fx = 65536.0
		up, down := float64(s.S7)/fx, float64(s.S8)/fx
		v := ReflectionVolume{
			Valid:  true,
			Center: [3]float64{o.Pos.X, o.Pos.Y, o.Pos.Z + (up-down)/2},
			Extents: [3]float64{
				float64(s.S5) / fx / 2,
				float64(s.S6) / fx / 2,
				(up + down) / 2,
			},
			BlendDistance:  rv.BlendDistance / forgePanelUnitsPerWorld,
			CaptureOffset:  [3]float64{rv.OriginOffset.X, rv.OriginOffset.Y, rv.OriginOffset.Z},
			Parallax:       true,
			Active:         true,
			IntensityScale: rv.IntensityScale,
		}
		if o.Forward.X != 0 || o.Forward.Y != 0 {
			v.Orientation = math.Atan2(o.Forward.Y, o.Forward.X) * 180 / math.Pi
		}
		out = append(out, v)
	}
	return out
}

// extrasReflexionsForge is `[volumeExtra, ...]` plus `blendOnTop` (false: the panel default, the
// field id of a stored value is not mapped yet); nil without volumes.
func extrasReflexionsForge(vols []ReflectionVolume) []any {
	if len(vols) == 0 {
		return nil
	}
	out := make([]any, 0, len(vols))
	for _, v := range vols {
		e := volumeExtra(v)
		e["blendOnTop"] = false
		out = append(out, e)
	}
	return out
}
