// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package meshbuild

import (
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestForgeSunStored reads the Sun settings of three stored Forge maps (IT3D_DATA_DIR's
// matches/<id>/map.mvar) and resolves each over its installed canvas's dynamic sun, as the world
// build does: the variant's yaw and pitch with the canvas's hour angle and season, the variant's
// intensity, under DirectionSoleil's yaw/pitch convention (2026-11-25). Origin (yaw 0, pitch 330)
// draws its sun 60 degrees up toward world -Y.
func TestForgeSunStored(t *testing.T) {
	data := os.Getenv("IT3D_DATA_DIR")
	if data == "" {
		t.Skip("IT3D_DATA_DIR unset")
	}
	levels, err := himap.LevelsDir("pc")
	if err != nil {
		t.Skip(err)
	}
	for _, c := range []struct {
		name, match string
		intensity   float64
		dir         [3]float64
	}{
		{"Origin", "27de812c-b32e-4d2c-8d54-87a488c8a921", 2, [3]float64{0, -0.5, 0.8660}},
		{"Fortress", "dea65712-691c-4902-bfb1-1404340e4b67", 25, [3]float64{-0.4330, 0.25, 0.8660}},
		{"Vacancy", "f8a8d3de-f15f-46e6-a6bd-71dcd29f952e", 19, [3]float64{-0.2620, 0.2198, 0.9397}},
	} {
		blob, err := os.ReadFile(filepath.Join(storedMatchesDir(t, data), c.match, "map.mvar"))
		if err != nil {
			t.Skip(err)
		}
		v, err := mapvar.Parse(blob)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		module := modulePathIn(levels, canvasByLevelID[v.LevelID])
		if module == "" {
			t.Skipf("%s: canvas not installed", c.name)
		}
		n, err := himap.LitNiveau(module)
		if err != nil || len(n.Structures) == 0 {
			t.Fatalf("%s: scenario %v", c.name, err)
		}
		src, err := himap.SourcesLumiereDe(module, module, n.Structures[0].BSP)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		p, err := himap.LitParametresSoleil(src.ModuleEtat, src.EtatDuMonde)
		if err != nil {
			t.Fatalf("%s: canvas sun: %v", c.name, err)
		}
		az, lat := forgeSunDirection(v.Lighting)
		if az == nil || lat == nil || v.Lighting.SunIntensity == nil || *v.Lighting.SunIntensity != c.intensity {
			t.Fatalf("%s: lighting %+v", c.name, v.Lighting)
		}
		canvasAz, canvasLat := p.Azimut, p.Latitude
		p.Azimut, p.Latitude = *az, *lat
		s, ok := p.Soleil()
		if !ok {
			t.Fatalf("%s: no sun", c.name)
		}
		for i := range s.Direction {
			if math.Abs(s.Direction[i]-c.dir[i]) > 0.002 {
				t.Fatalf("%s: direction %v, want %v", c.name, s.Direction, c.dir)
			}
		}
		t.Logf("%-8s yaw %.1f pitch %.1f over canvas azimuth %.1f latitude %.1f (hour %.1f, season %.2f): dir %.3f elevation %.1f",
			c.name, *az, *lat, canvasAz, canvasLat, p.AngleHoraire, p.Saison, s.Direction, math.Asin(s.Direction[2])*180/math.Pi)
	}
}

// TestForgeLightingPaletteGamefiles verifies measured colors from the installed globals module.
func TestForgeLightingPaletteGamefiles(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	colors, err := readForgeLightingPalette(root)
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range map[int][3]float64{74: {0.5, 0.719, 1}, 107: {1, 0.75, 0.984}, 66: {0.5, 0.906, 1}, 82: {0.5, 0.531, 1}, 125: {1, 1, 1}} {
		if i >= len(colors) {
			t.Fatalf("index %d missing from %d colors", i, len(colors))
		}
		for c := range want {
			if math.Abs(colors[i][c]-want[c]) >= 0.0005 {
				t.Errorf("palette[%d]=%v want %v", i, colors[i], want)
			}
		}
	}
}

// TestForgeSkySolitudeGamefiles measures the variant and its canvas together.
func TestForgeSkySolitudeGamefiles(t *testing.T) {
	data := os.Getenv("IT3D_DATA_DIR")
	if data == "" {
		t.Fatal("IT3D_DATA_DIR unset")
	}
	blob, err := os.ReadFile(filepath.Join(storedMatchesDir(t, data), "f2ea06cd-531c-4f30-ac15-fe5c1a41bbe1", "map.mvar"))
	if err != nil {
		t.Fatal(err)
	}
	root, err := mapvar.DecodeRoot(blob)
	if err != nil {
		t.Fatal(err)
	}
	hdr, _ := root.Field(1)
	opts, _ := hdr.Field(39)
	for _, id := range []uint16{23, 25, 26, 27} {
		f, ok := opts.Field(id)
		t.Logf("field %d present=%v type=%d int=%d uint=%d float=%g", id, ok, f.Type, f.Int, f.Uint, f.Float)
	}
	v, err := mapvar.Parse(blob)
	if err != nil {
		t.Fatal(err)
	}
	if v.Lighting == nil || v.Lighting.SkyIntensity == nil || *v.Lighting.SkyIntensity != 1 || v.Lighting.SkyTint == nil || *v.Lighting.SkyTint != (mapvar.ColorPick{Index: 66, Palette: 2}) || v.Lighting.SkyTintIntensity == nil || *v.Lighting.SkyTintIntensity != 1 {
		t.Fatalf("Solitude sky fields: %+v", v.Lighting)
	}
	levels, err := himap.LevelsDir("pc")
	if err != nil {
		t.Fatal(err)
	}
	module := modulePathIn(levels, canvasByLevelID[v.LevelID])
	if module == "" {
		t.Fatal("canvas missing")
	}
	n, err := himap.LitNiveau(module)
	if err != nil || len(n.Structures) == 0 {
		t.Fatalf("scenario: %v", err)
	}
	src, err := himap.SourcesLumiereDe(module, module, n.Structures[0].BSP)
	if err != nil {
		t.Fatal(err)
	}
	gameRoot, err := himap.DeployRoot()
	if err != nil {
		t.Fatal(err)
	}
	sky, err := himap.LitCiel(src, gameRoot, module)
	if err != nil {
		t.Fatal(err)
	}
	if sky.CouleurCiel == nil {
		t.Log("canvas dwsg sky color absent")
	} else {
		t.Logf("canvas dwsg sky color: %v", *sky.CouleurCiel)
	}
	colors, err := readForgeLightingPalette(gameRoot)
	if err != nil {
		t.Fatal(err)
	}
	if len(colors) <= 66 {
		t.Fatal("palette entry 66 missing")
	}
	t.Logf("lighting palette[66]=%v", colors[66])
}
