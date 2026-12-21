// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package emblems

import (
	"bytes"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// cardStats compares a drawn card with Waypoint's image of the same card, pixel for pixel after
// scaling the drawn one to the image's size (nearest sample).
type cardStats struct {
	alphaIoU  float64 // overlap of the two images' opaque pixels (alpha >= 0.5)
	lumaCorr  float64 // Pearson correlation of the two lumas over pixels opaque in both
	meanDrawn float64 // mean sRGB luma (0..255) of the drawn card's opaque pixels
	meanHalo  float64 // the same for Waypoint's image
	colorDiff float64 // mean |sRGB difference| per channel over pixels opaque in both
}

func luma(r, g, b uint32) float64 { // 16-bit channels in, 0..255 out
	return (0.2126*float64(r) + 0.7152*float64(g) + 0.0722*float64(b)) / 257
}

func compareCards(drawn, halo image.Image) cardStats {
	hb, db := halo.Bounds(), drawn.Bounds()
	var inter, union, nD, nH, sumD, sumH, n float64
	var sx, sy, sxx, syy, sxy, cdiff float64
	for y := 0; y < hb.Dy(); y++ {
		for x := 0; x < hb.Dx(); x++ {
			hr, hg, hbl, ha := halo.At(hb.Min.X+x, hb.Min.Y+y).RGBA()
			dx := db.Min.X + x*db.Dx()/hb.Dx()
			dy := db.Min.Y + y*db.Dy()/hb.Dy()
			dr, dg, dbl, da := drawn.At(dx, dy).RGBA()
			ho, do := ha >= 0x8000, da >= 0x8000
			if ho || do {
				union++
			}
			if !ho && !do {
				continue
			}
			// RGBA() is alpha-premultiplied: undo it for the colors.
			un := func(c, a uint32) uint32 {
				if a == 0 {
					return 0
				}
				return c * 0xffff / a
			}
			lh := luma(un(hr, ha), un(hg, ha), un(hbl, ha))
			ld := luma(un(dr, da), un(dg, da), un(dbl, da))
			if ho {
				nH++
				sumH += lh
			}
			if do {
				nD++
				sumD += ld
			}
			if ho && do {
				inter++
				n++
				sx += ld
				sy += lh
				sxx += ld * ld
				syy += lh * lh
				sxy += ld * lh
				cdiff += (math.Abs(float64(un(dr, da))-float64(un(hr, ha))) + math.Abs(float64(un(dg, da))-float64(un(hg, ha))) + math.Abs(float64(un(dbl, da))-float64(un(hbl, ha)))) / 3 / 257
			}
		}
	}
	s := cardStats{}
	if union > 0 {
		s.alphaIoU = inter / union
	}
	if nD > 0 {
		s.meanDrawn = sumD / nD
	}
	if nH > 0 {
		s.meanHalo = sumH / nH
	}
	if n > 1 {
		cov := sxy/n - sx/n*sy/n
		vx, vy := sxx/n-sx/n*sx/n, syy/n-sy/n*sy/n
		if vx > 0 && vy > 0 {
			s.lumaCorr = cov / math.Sqrt(vx*vy)
		}
		s.colorDiff = cdiff / n
	}
	return s
}

// TestNameplateCardsAgainstWaypoint draws stemmed cards in the palette Waypoint lists their image
// under and compares each with that image: the layout (opaque overlap, luma correlation) and the
// colors. IT3D_GAMECMS_DIR is the app's <data>\gamecms folder (Waypoint's cached images); the test
// skips without it. The esports SSG card in palette e97f57fb is checked to come out dark, as the
// game draws it, whatever Waypoint's image shows.
func TestNameplateCardsAgainstWaypoint(t *testing.T) {
	dir := os.Getenv("IT3D_GAMECMS_DIR")
	if dir == "" {
		t.Skip("IT3D_GAMECMS_DIR not set")
	}
	d := NewDrawer(weaponicons.NewTagReader())
	cases := []struct {
		stem           string
		theme, palette int32 // the emblem item's ThemeName and the ConfigurationId Waypoint keys it under
	}{
		{"104-001-esports-ssg-e-3a42c57c", 1310149075, -377530373},
		{"104-001-esports-c9-em-21365e7a", -1923854162, -849143930},
		{"104-001-esports-envy-c9ceb20d", 1022426643, -1910316293},
		{"104-001-olympus-helme-73651e6b", 85592492, 1387731827},
		{"104-001-olympus-helme-73651e6b", 85592492, 1971552277},
		{"104-001-olympus-helme-73651e6b", 85592492, 824330229},
	}
	for _, c := range cases {
		name := c.stem + "_" + paletteName(c.palette)
		raw, err := os.ReadFile(filepath.Join(dir, "waypoint", "file", "images", "nameplates", name+".png"))
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		halo, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		np, text, err := d.Nameplate(uint32(c.theme), uint32(c.palette), halo.Bounds().Dy())
		if err != nil {
			t.Errorf("%s: draw: %v", name, err)
			continue
		}
		drawn, err := png.Decode(bytes.NewReader(np))
		if err != nil {
			t.Fatal(err)
		}
		s := compareCards(drawn, halo)
		t.Logf("%s theme %08x palette %08x: drawn %v halo %v, opaque IoU %.3f, luma corr %+.3f, mean luma drawn %.0f halo %.0f, color diff %.1f, text %s",
			name, uint32(c.theme), uint32(c.palette), drawn.Bounds().Size(), halo.Bounds().Size(), s.alphaIoU, s.lumaCorr, s.meanDrawn, s.meanHalo, s.colorDiff, text)
		if c.palette == -377530373 {
			// Waypoint's SSG image is white; the game's card in this palette is near-black.
			if s.meanDrawn > 80 {
				t.Errorf("SSG card in palette e97f57fb: mean luma %.0f, want a dark card", s.meanDrawn)
			}
			continue
		}
		// Every other card: Waypoint's image in its own palette, same layout, same colors
		// (2026-12-21: IoU 1.000, luma correlation 0.994 to 0.999, color difference 0.1 to 0.6).
		if s.alphaIoU < 0.98 || s.lumaCorr < 0.95 || s.colorDiff > 3 {
			t.Errorf("%s: drawn card differs from Waypoint's: %+v", name, s)
		}
	}
}

// paletteName is a palette as Waypoint's file names write it: signed decimal, "n" for minus.
func paletteName(p int32) string {
	if p < 0 {
		return "n" + strconv.FormatInt(-int64(p), 10)
	}
	return strconv.FormatInt(int64(p), 10)
}
