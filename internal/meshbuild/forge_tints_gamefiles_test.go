// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package meshbuild

import (
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestForgeTintsGamefiles resolves Solitude - Ranked's tint picks (stored index, palette, shown
// color in Forge: sun 74 light blue, sky tint 66 light cyan, sun tint 82 periwinkle, fake
// in-scattering tint 107 pink) through the installed lighting palette the same way the build
// does, and checks each color falls in the hue its name implies. The sun color confirms the
// shared resolution path; the tints confirm forgeAtmosphere's.
func TestForgeTintsGamefiles(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	colors, err := readForgeLightingPalette(root)
	if err != nil {
		t.Fatal(err)
	}
	sun := 2.0
	l := &mapvar.Lighting{
		SunIntensity: &sun, SunColorIndex: 74, SunColorSwitch: 2,
		SkyTint: &mapvar.ColorPick{Index: 66, Palette: 2}, SunTint: &mapvar.ColorPick{Index: 82, Palette: 2},
		InscatterTint: &mapvar.ColorPick{Index: 107, Palette: 2},
	}
	_, sunColor, err := forgeSun(l, nil, colors)
	if err != nil || sunColor == nil {
		t.Fatalf("sun color: %v %v", sunColor, err)
	}
	a := forgeAtmosphere(l, nil, colors)
	if a == nil || a.SkyTintRgb == nil || a.SunTintRgb == nil || a.InscatterTintRgb == nil {
		t.Fatalf("tints unresolved: %+v", a)
	}
	hue := func(name string, c [3]float64, ok func(r, g, b float64) bool) {
		t.Helper()
		if !ok(c[0], c[1], c[2]) {
			t.Errorf("%s %v falls outside its hue", name, c)
		}
		t.Logf("%-12s %v", name, c)
	}
	// Light blue: blue over green over red.
	hue("sun (74)", *sunColor, func(r, g, b float64) bool { return b > g && g > r })
	// Light cyan: blue over a green well above red.
	hue("sky tint (66)", *a.SkyTintRgb, func(r, g, b float64) bool { return b > g && g > r && g-r > 0.3 })
	// Periwinkle: blue over a green barely above a red near it.
	hue("sun tint (82)", *a.SunTintRgb, func(r, g, b float64) bool { return b > g && g > r && g-r < 0.1 })
	// Pink: red over blue over green.
	hue("inscatter (107)", *a.InscatterTintRgb, func(r, g, b float64) bool { return r > b && b > g })
}
