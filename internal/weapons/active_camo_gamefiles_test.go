// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// active_camo_gamefiles_test.go — the active camo's distortion texture (bitm 2178e580), written
// from the installed game. Run inside the gamefiles slot, one at a time. IT3D_CAMO_REF names the
// Library's own export of it (docs/research/img/active-camo/distortion-2178e580.png there) to
// compare against, pixel for pixel.

import (
	"context"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

func TestActiveCamoDistortionFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	dir := t.TempDir()
	c := readActiveCamo(context.Background(), a, dir, []string{"00008593", "2d9b38f8"})
	if c == nil {
		t.Fatal("no active camo distortion")
	}
	// The Library's `libtool camo` (CONFIRMED): Spartan level 2, 2.0 s, minimum 0; BR75 ding 1.0,
	// Energy Sword 0.1; the level-2 curves at amount 0.5: transparency 0.490, distortion 0.395,
	// texture strength 0.305.
	if c.Level != 2 || c.InterpolationTime != 2 || c.MinimumDinged != 0 {
		t.Errorf("Spartan camo: level %d, %v s, minimum %v", c.Level, c.InterpolationTime, c.MinimumDinged)
	}
	if c.Dings["00008593"] != 1 || math.Abs(float64(c.Dings["2d9b38f8"])-0.1) > 1e-6 {
		t.Errorf("dings %v", c.Dings)
	}
	for name, want := range map[string]struct {
		f *himap.FonctionParticule
		v float64
	}{"transparency": {c.Transparency, 0.490}, "distortion": {c.DistortionCurve, 0.395}, "texture strength": {c.TextureStrength, 0.305}} {
		if want.f == nil || len(want.f.Curves) == 0 {
			t.Errorf("%s: no curve", name)
			continue
		}
		got := float64(want.f.Min) + float64(want.f.Max-want.f.Min)*curveAtForTest(want.f.Curves[0], 0.5)
		if math.Abs(got-want.v) > 0.002 {
			t.Errorf("%s at 0.5: %.4f, Library %.3f", name, got, want.v)
		}
	}
	if c.Distortion.File != "fx-2178e580.png" {
		t.Errorf("file %s", c.Distortion.File)
	}
	ours := decodePNG(t, filepath.Join(dir, c.Distortion.File))
	t.Logf("distortion: %v, layers %d, srgb %v signed %v mono %v", ours.Bounds(), c.Distortion.Layers, c.Distortion.SRGB, c.Distortion.Signed, c.Distortion.Mono)
	ref := os.Getenv("IT3D_CAMO_REF")
	if ref == "" {
		return
	}
	theirs := decodePNG(t, ref)
	if ours.Bounds() != theirs.Bounds() {
		t.Fatalf("size %v, Library %v", ours.Bounds(), theirs.Bounds())
	}
	diff, max := 0, 0
	b := ours.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			r1, g1, _, _ := ours.At(x, y).RGBA()
			r2, g2, _, _ := theirs.At(x, y).RGBA()
			d := max2(absDiff(r1, r2), absDiff(g1, g2)) >> 8
			if d > 1 {
				diff++
			}
			if d > max {
				max = d
			}
		}
	}
	t.Logf("R/G differ by more than 1 on %d pixels, at most %d", diff, max)
	if diff > 0 {
		t.Errorf("export differs from the Library's on %d pixels (max %d)", diff, max)
	}
}

// curveAtForTest evaluates a multi-spline at x: the first piece ending at or past x, its
// coefficients from the highest degree (himap courbesMultiSpline). Kind-10 pieces are not read.
func curveAtForTest(segs []himap.SegmentCourbe, x float64) float64 {
	for _, s := range segs {
		if x > float64(s.End) {
			continue
		}
		v := 0.0
		for _, c := range s.Coefs {
			v = v*x + float64(c)
		}
		return v
	}
	return math.NaN()
}

func decodePNG(t *testing.T, path string) image.Image {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	img, err := png.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	return img
}

func absDiff(a, b uint32) int {
	if a > b {
		return int(a - b)
	}
	return int(b - a)
}

func max2(a, b int) int {
	if a > b {
		return a
	}
	return b
}
