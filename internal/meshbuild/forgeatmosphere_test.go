// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package meshbuild

import (
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestForgeAtmosphere: forgeAtmosphere copies the variant's Light & Atmosphere settings beyond the
// Sun into the export, tints as index and palette, resolves the palette-2 tints to their colors,
// and returns nil when the variant sets none.
func TestForgeAtmosphere(t *testing.T) {
	if a := forgeAtmosphere(nil, nil, nil); a != nil {
		t.Fatalf("nil lighting produced %v", a)
	}
	sun := 8.0
	if a := forgeAtmosphere(&mapvar.Lighting{SunIntensity: &sun}, nil, nil); a != nil {
		t.Fatalf("a variant with only its sun produced %v", a)
	}
	f := func(v float64) *float64 { return &v }
	on := true
	a := forgeAtmosphere(&mapvar.Lighting{
		BounceIntensity: f(1), SkyTint: &mapvar.ColorPick{Index: 66, Palette: 2},
		WindYaw: f(0), WindPitch: f(90), WindSpeed: f(1),
		Fog:               &mapvar.AtmosphericFog{DepthScale: f(1500), Inscatter: f(0.4)},
		InscatterTint:     &mapvar.ColorPick{Index: 107, Palette: 2},
		VolumetricEnabled: &on, VolumetricDensity: f(0.002), VolumetricNear: f(1), VolumetricFar: f(60),
	}, nil, nil)
	if a == nil {
		t.Fatal("nil atmosphere")
	}
	if *a.BounceIntensity != 1 || *a.WindYaw != 0 || *a.WindPitch != 90 || *a.WindSpeed != 1 || *a.SkyTint != (himap.ForgeColorPick{Index: 66, Palette: 2}) ||
		*a.InscatterTint != (himap.ForgeColorPick{Index: 107, Palette: 2}) || *a.FogDepthScale != 1500 ||
		*a.FogInscatter != 0.4 || a.FogIntensity != nil || a.SkyTintRgb != nil || a.InscatterTintRgb != nil {
		t.Fatalf("atmosphere %+v", a)
	}
	if !*a.VolumetricEnabled || *a.VolumetricDensity != 0.002 || *a.VolumetricNear != 1 || *a.VolumetricFar != 60 {
		t.Fatalf("volumetric %+v", a)
	}
}

// TestForgeAtmosphereTints: a tint pick resolves as the sun color does, to its entry as stored in
// the palette its type names (1 the object palette, 2 the lighting palette); a pick of 0xfe (no
// color), of another type, or out of range stays unresolved.
func TestForgeAtmosphereTints(t *testing.T) {
	palette := make([][3]float64, 256)
	palette[2], palette[3] = [3]float64{0.25, 0.5, 1}, [3]float64{1, 0.75, 0.984}
	palette[forgeNoColor] = [3]float64{1, 1, 1}
	catalog := []byte(`{"colors":[[0,0,0],[0,0,0],[0.652,0.465,0.267]]}`)
	for _, tc := range []struct {
		name    string
		pick    mapvar.ColorPick
		catalog []byte
		pal     [][3]float64
		wantRgb *[3]float64
	}{
		{"lighting palette", mapvar.ColorPick{Index: 2, Palette: 2}, catalog, palette, &[3]float64{0.25, 0.5, 1}},
		{"object palette", mapvar.ColorPick{Index: 2, Palette: 1}, catalog, palette, &[3]float64{0.652, 0.465, 0.267}},
		{"object palette without catalog", mapvar.ColorPick{Index: 2, Palette: 1}, nil, palette, nil},
		{"no color 0xfe, lighting", mapvar.ColorPick{Index: forgeNoColor, Palette: 2}, catalog, palette, nil},
		{"no color 0xfe, object", mapvar.ColorPick{Index: forgeNoColor, Palette: 1}, catalog, palette, nil},
		{"off", mapvar.ColorPick{Index: 2, Palette: 0}, catalog, palette, nil},
		{"out of range", mapvar.ColorPick{Index: 300, Palette: 2}, catalog, palette, nil},
		{"nil palette", mapvar.ColorPick{Index: 0, Palette: 2}, catalog, nil, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := forgeAtmosphere(&mapvar.Lighting{SkyTint: &tc.pick}, tc.catalog, tc.pal)
			if a == nil || a.SkyTint == nil || *a.SkyTint != (himap.ForgeColorPick{Index: tc.pick.Index, Palette: tc.pick.Palette}) {
				t.Fatalf("pick lost: %+v", a)
			}
			if (a.SkyTintRgb == nil) != (tc.wantRgb == nil) || a.SkyTintRgb != nil && *a.SkyTintRgb != *tc.wantRgb {
				t.Fatalf("rgb %v want %v", a.SkyTintRgb, tc.wantRgb)
			}
		})
	}
}

// TestForgeNeedsLightingPalette: the palette is loaded for a sun color selector of 2 and for any
// tint pick of palette 2, not for object-palette picks alone.
func TestForgeNeedsLightingPalette(t *testing.T) {
	sun := 2.0
	for _, tc := range []struct {
		name string
		l    *mapvar.Lighting
		want bool
	}{
		{"nil", nil, false},
		{"sun selector 2", &mapvar.Lighting{SunColorSwitch: 2}, true},
		{"sun selector 1", &mapvar.Lighting{SunColorSwitch: 1}, false},
		{"sky tint 2", &mapvar.Lighting{SkyTint: &mapvar.ColorPick{Index: 66, Palette: 2}}, true},
		{"sun tint 2", &mapvar.Lighting{SunTint: &mapvar.ColorPick{Index: 82, Palette: 2}}, true},
		{"inscatter tint 2", &mapvar.Lighting{InscatterTint: &mapvar.ColorPick{Index: 107, Palette: 2}}, true},
		{"bounce tint 2", &mapvar.Lighting{BounceTint: &mapvar.ColorPick{Index: 6, Palette: 2}}, true},
		{"sky light tint 2", &mapvar.Lighting{SkyLightTint: &mapvar.ColorPick{Index: 6, Palette: 2}}, true},
		{"volumetric color 2", &mapvar.Lighting{VolumetricColor: &mapvar.ColorPick{Index: 6, Palette: 2}}, true},
		{"directional 2", &mapvar.Lighting{SkyDirectionalTint: []*mapvar.ColorPick{{Index: 254}, {Index: 9, Palette: 2}}}, true},
		{"tint palette 1", &mapvar.Lighting{SkyTint: &mapvar.ColorPick{Index: 66, Palette: 1}, SunIntensity: &sun}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := forgeNeedsLightingPalette(tc.l); got != tc.want {
				t.Fatalf("want %v, got %v", tc.want, got)
			}
		})
	}
}

// TestForgeSkyLightTints (fix/look-audit): the Sky Light tint and the volumetric color resolve
// like the other picks; the six directional picks land on the export's axes "+Z,+X,-X,+Y,-Y" by
// the game's list order (+Z, -Z skipped, +X, -X, -Y, +Y), and a "no color" entry stays null.
func TestForgeSkyLightTints(t *testing.T) {
	catalog := []byte(`{"colors":[[0.1,0.1,0.1],[0.2,0.2,0.2],[0.3,0.3,0.3],[0.4,0.4,0.4],[0.5,0.5,0.5],[0.6,0.6,0.6]]}`)
	dir := []*mapvar.ColorPick{{Index: 0, Palette: 1}, {Index: 1, Palette: 1}, {Index: 2, Palette: 1}, {Index: 3, Palette: 1}, {Index: forgeNoColor, Palette: 0}, {Index: 5, Palette: 1}}
	a := forgeAtmosphere(&mapvar.Lighting{SkyLightTint: &mapvar.ColorPick{Index: 4, Palette: 1}, SkyDirectionalTint: dir, VolumetricColor: &mapvar.ColorPick{Index: 1, Palette: 1}}, catalog, nil)
	if a == nil || a.SkyLightTintRgb == nil || *a.SkyLightTintRgb != [3]float64{0.5, 0.5, 0.5} {
		t.Fatalf("sky light tint %+v", a)
	}
	if a.VolumetricColorRgb == nil || *a.VolumetricColorRgb != [3]float64{0.2, 0.2, 0.2} {
		t.Fatalf("volumetric color %v", a.VolumetricColorRgb)
	}
	d := a.SkyDirectionalRgb
	if d == nil {
		t.Fatal("no directional colors")
	}
	want := [5]*[3]float64{{0.1, 0.1, 0.1}, {0.3, 0.3, 0.3}, {0.4, 0.4, 0.4}, {0.6, 0.6, 0.6}, nil}
	for i, w := range want {
		if (d[i] == nil) != (w == nil) || d[i] != nil && *d[i] != *w {
			t.Fatalf("axis %d: %v want %v", i, d[i], w)
		}
	}
	// Every pick "no color" (Solitude): nothing to publish, the canvas keeps its five colors.
	none := []*mapvar.ColorPick{{Index: forgeNoColor}, {Index: forgeNoColor}, {Index: forgeNoColor}, {Index: forgeNoColor}, {Index: forgeNoColor}, {Index: forgeNoColor}}
	if a := forgeAtmosphere(&mapvar.Lighting{SkyDirectionalTint: none}, catalog, nil); a != nil && a.SkyDirectionalRgb != nil {
		t.Fatalf("no-color picks published %v", a.SkyDirectionalRgb)
	}
}
