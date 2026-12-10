// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package meshbuild

import (
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

func TestForgeSkyPalette(t *testing.T) {
	catalog := []byte(`{"colors":[[0.2,0.3,0.4]]}`)
	palette := [][3]float64{{0.5, 0.90625, 1}}
	for _, tc := range []struct {
		selector, index int
		want            *[3]float64
	}{
		{1, 0, &[3]float64{0.2, 0.3, 0.4}}, {2, 0, &palette[0]}, {0, 0, nil}, {2, 2, nil},
	} {
		got, err := forgePaletteColor(tc.index, tc.selector, catalog, palette)
		if err != nil || (got == nil) != (tc.want == nil) || got != nil && *got != *tc.want {
			t.Fatalf("selector %d index %d: %v, %v", tc.selector, tc.index, got, err)
		}
	}
}

func TestForgeSun(t *testing.T) {
	catalog := []byte(`{"colors":[[1,1,1],[0.5,0.25,0.125]]}`)
	palette := [][3]float64{{1, 1, 1}, {0.125, 0.25, 0.5}}
	intensity := 25.0
	for _, tc := range []struct {
		name            string
		selector, index int
		palette         [][3]float64
		want            *[3]float64
	}{
		// The palette color as stored, never rescaled to a peak of 1 (Origin's object color 104 is
		// (0.652, 0.465, 0.267), not (1, 0.712, 0.41)).
		{"object", 1, 1, palette, &[3]float64{0.5, 0.25, 0.125}},
		{"lighting", 2, 1, palette, &[3]float64{0.125, 0.25, 0.5}},
		{"off", 0, 1, palette, nil},
		{"out of range", 2, 9, palette, nil},
		{"nil palette", 2, 1, nil, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, color, err := forgeSun(&mapvar.Lighting{SunIntensity: &intensity, SunColorIndex: tc.index, SunColorSwitch: tc.selector}, catalog, tc.palette)
			if err != nil || got == nil || *got != intensity {
				t.Fatalf("intensity %v err %v", got, err)
			}
			if (color == nil) != (tc.want == nil) || color != nil && *color != *tc.want {
				t.Fatalf("color %v want %v", color, tc.want)
			}
		})
	}
	if i, c, err := forgeSun(nil, catalog, palette); i != nil || c != nil || err != nil {
		t.Fatal("nil lighting overrode sun")
	}
}

// TestForgeSunDirection: the variant's yaw and pitch become the sun's azimuth and latitude; no
// Sun Direction keeps the canvas's.
func TestForgeSunDirection(t *testing.T) {
	az, lat := forgeSunDirection(&mapvar.Lighting{SunDirection: &mapvar.SunDirection{Yaw: 0, Pitch: 330}})
	if az == nil || lat == nil || *az != 0 || *lat != 330 {
		t.Fatalf("Origin's direction: %v %v", az, lat)
	}
	if az, lat := forgeSunDirection(&mapvar.Lighting{}); az != nil || lat != nil {
		t.Fatal("absent direction overrode the canvas's")
	}
	if az, lat := forgeSunDirection(nil); az != nil || lat != nil {
		t.Fatal("nil lighting overrode the canvas's direction")
	}
}

// TestForgeFXColors: an FX object's overrides resolve in the palette each one's type names, whatever
// its override count (Solitude's lift column: object palette 55 and 85).
func TestForgeFXColors(t *testing.T) {
	catalog := []byte(`{"colors":[[1,1,1],[0.5,0.25,0.125],[0.1,0.2,0.3]]}`)
	palette := [][3]float64{{0.125, 0.25, 0.5}, {0.9, 0.8, 0.7}}
	fx := &mapvar.FXProperties{NumColorOverrides: 2, ColorOverrides: [2]mapvar.FXColorOverride{
		{PaletteType: 1, Index: 1, Set: true}, {PaletteType: 2, Index: 0, Set: true}}}
	got, err := forgeFXColors(fx, catalog, palette)
	if err != nil || len(got) != 2 || got[0] == nil || *got[0] != [3]float64{0.5, 0.25, 0.125} || got[1] == nil || *got[1] != palette[0] {
		t.Fatalf("two overrides: %v, %v", got, err)
	}
	// .0 is the panel's count, not a gate (Library N-forgefx): an override with an index applies.
	fx.NumColorOverrides = 0
	fx.ColorOverrides[1].Set = false
	if got, _ = forgeFXColors(fx, catalog, palette); len(got) != 2 || got[0] == nil || got[1] != nil {
		t.Fatalf("count 0, first set: %v", got)
	}
	fx.ColorOverrides[0].Set = false
	if got, _ = forgeFXColors(fx, catalog, palette); got != nil {
		t.Fatalf("none set: %v", got)
	}
	if got, _ = forgeFXColors(nil, catalog, palette); got != nil {
		t.Fatalf("no FX: %v", got)
	}
}
