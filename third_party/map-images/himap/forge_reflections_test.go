// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package himap

// LOCAL-CHANGE (infinite-theater-3d, onyx): new file. Pins VolumesReflexionForge on Solitude's
// "Reflection Volume" (panel pos (-168.45, -288.01, 802.25), size (50.00, 113.59, 50.00)).

import (
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

func TestVolumesReflexionForge(t *testing.T) {
	objs := []mapvar.Object{
		{ // Solitude object 1073: the stored position and shape bag.
			Pos:              mapvar.Vec3{X: -16.845, Y: -28.801, Z: 80.225},
			Forward:          mapvar.Vec3{X: 1},
			ShapeRaw:         &mapvar.ShapeRaw{Family: 3, S5: 327680, S6: 744449, S7: 163840, S8: 163840},
			ReflectionVolume: &mapvar.ReflectionVolume{BlendDistance: 5, IntensityScale: 1},
		},
		{Pos: mapvar.Vec3{X: 1}, ShapeRaw: &mapvar.ShapeRaw{Family: 3, S5: 65536}}, // not a volume
		{Pos: mapvar.Vec3{X: 2}, ReflectionVolume: &mapvar.ReflectionVolume{}},     // no box: skipped
	}
	got := VolumesReflexionForge(objs)
	if len(got) != 1 {
		t.Fatalf("%d volumes, want 1", len(got))
	}
	v := got[0]
	near := func(a, b float64) bool { return math.Abs(a-b) < 1e-4 }
	if !v.Valid || v.Sphere || !v.Parallax || !v.Active || v.IntensityScale != 1 || !near(v.BlendDistance, 0.5) || v.Orientation != 0 {
		t.Fatalf("volume %+v", v)
	}
	if !near(v.Center[0], -16.845) || !near(v.Center[1], -28.801) || !near(v.Center[2], 80.225) {
		t.Fatalf("center %v", v.Center)
	}
	if !near(v.Extents[0], 2.5) || !near(v.Extents[1], 744449.0/65536/2) || !near(v.Extents[2], 2.5) {
		t.Fatalf("extents %v", v.Extents)
	}
	ex := extrasReflexionsForge(got)
	if len(ex) != 1 || ex[0].(map[string]any)["shape"] != "box" || ex[0].(map[string]any)["blendOnTop"] != false {
		t.Fatalf("extras %v", ex)
	}
	if extrasReflexionsForge(nil) != nil {
		t.Fatal("extras without volumes")
	}
}
