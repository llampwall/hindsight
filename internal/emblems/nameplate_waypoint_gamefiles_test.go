// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package emblems

import (
	"bytes"
	"image"
	"image/color"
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
		edges, n := edgeShare(drawn, halo)
		t.Logf("%s theme %08x palette %08x: drawn %v halo %v, opaque IoU %.3f, luma corr %+.3f, mean luma drawn %.0f halo %.0f, color diff %.1f, edges kept %.3f of %d, text %s",
			name, uint32(c.theme), uint32(c.palette), drawn.Bounds().Size(), halo.Bounds().Size(), s.alphaIoU, s.lumaCorr, s.meanDrawn, s.meanHalo, s.colorDiff, edges, n, text)
		if out := os.Getenv("IT3D_NAMEPLATE_OUT"); out != "" {
			sideBySide(t, out, name, drawn, halo)
		}
		if c.palette == -377530373 {
			// The esports SSG card: its shipped vector art (vart d88ea4d0, the record's
			// SVGOutput) holds only the background quad (slot 4) and six small slot 0 shapes;
			// the circuit lines, boxes, target and triangle Waypoint's image draws in slot 1 are
			// in no installed tag (its SVG 619ab1b3 and SVG Geometry fca1b9f0 are in no module).
			// Waypoint's image also has a white background where the vart's background quad is
			// slot 4 (near-black). The drawer draws every triangle the game ships, so this card
			// keeps only the shapes both have (the three bars, the dash, the short stick): the
			// edge share stays low, and is checked not to fall below what the shipped art gives
			// (2026-12-21: 0.077 of 15950).
			if s.meanDrawn > 80 {
				t.Errorf("SSG card in palette e97f57fb: mean luma %.0f, want a dark card", s.meanDrawn)
			}
			if edges < 0.05 {
				t.Errorf("SSG card: edge share %.3f, the shipped art's bars and dashes are lost too", edges)
			}
			continue
		}
		// Every other card: Waypoint's image in its own palette, same layout, same colors, same
		// shapes (2026-12-21: IoU 1.000, luma correlation 0.994 to 0.999, color difference 0.1 to
		// 0.6, edges kept 0.936 to 1.000).
		if s.alphaIoU < 0.98 || s.lumaCorr < 0.95 || s.colorDiff > 3 {
			t.Errorf("%s: drawn card differs from Waypoint's: %+v", name, s)
		}
		if edges < 0.9 {
			t.Errorf("%s: drawn card keeps %.3f of Waypoint's %d strong edges, want 0.9: a layer of its art is missing", name, edges, n)
		}
	}
}

// edgeShare measures shape, whatever the palettes: the share of the strong edges of Waypoint's
// image that the drawn card also has within one pixel. Each image is composited over mid grey
// (so an edge between art and a transparent background counts) and its luma gradient taken with
// a 3x3 Sobel; a strong edge is a gradient over edgeMin. A card that loses a layer of its art
// keeps its mean color and its opaque overlap but loses that layer's edges.
func edgeShare(drawn, halo image.Image) (share float64, haloEdges int) {
	hb := halo.Bounds()
	w, h := hb.Dx(), hb.Dy()
	gh := edgeMap(halo, w, h)
	gd := edgeMap(drawn, w, h)
	hit := 0
	for y := 1; y < h-1; y++ {
		for x := 1; x < w-1; x++ {
			if !gh[y*w+x] {
				continue
			}
			haloEdges++
		near:
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					if gd[(y+dy)*w+x+dx] {
						hit++
						break near
					}
				}
			}
		}
	}
	if haloEdges > 0 {
		share = float64(hit) / float64(haloEdges)
	}
	return share, haloEdges
}

// edgeMin is the Sobel magnitude (luma 0..255 units) of a strong edge.
const edgeMin = 60

// edgeMap samples img at w x h (nearest), composites it over grey 128 and marks its strong edges.
func edgeMap(img image.Image, w, h int) []bool {
	b := img.Bounds()
	l := make([]float64, w*h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			r, g, bl, a := img.At(b.Min.X+x*b.Dx()/w, b.Min.Y+y*b.Dy()/h).RGBA()
			// premultiplied: over grey adds (1 - a) x 128.
			l[y*w+x] = luma(r, g, bl) + (1-float64(a)/0xffff)*128
		}
	}
	e := make([]bool, w*h)
	for y := 1; y < h-1; y++ {
		for x := 1; x < w-1; x++ {
			p := func(dx, dy int) float64 { return l[(y+dy)*w+x+dx] }
			gx := p(1, -1) + 2*p(1, 0) + p(1, 1) - p(-1, -1) - 2*p(-1, 0) - p(-1, 1)
			gy := p(-1, 1) + 2*p(0, 1) + p(1, 1) - p(-1, -1) - 2*p(0, -1) - p(1, -1)
			e[y*w+x] = math.Hypot(gx, gy) > edgeMin
		}
	}
	return e
}

// sideBySide writes the drawn card above Waypoint's image, both over grey, into dir.
func sideBySide(t *testing.T, dir, name string, drawn, halo image.Image) {
	hb := halo.Bounds()
	w, h := hb.Dx(), hb.Dy()
	out := image.NewNRGBA(image.Rect(0, 0, w, 2*h+4))
	db := drawn.Bounds()
	for y := 0; y < out.Bounds().Dy(); y++ {
		for x := 0; x < w; x++ {
			var src image.Image
			sx, sy := 0, 0
			switch {
			case y < h:
				src, sx, sy = drawn, db.Min.X+x*db.Dx()/w, db.Min.Y+y*db.Dy()/h
			case y >= h+4:
				src, sx, sy = halo, hb.Min.X+x, hb.Min.Y+y-h-4
			default:
				out.Set(x, y, color.NRGBA{255, 0, 255, 255})
				continue
			}
			r, g, b, a := src.At(sx, sy).RGBA()
			k := (1 - float64(a)/0xffff) * 128
			out.Set(x, y, color.NRGBA{uint8(float64(r)/257 + k), uint8(float64(g)/257 + k), uint8(float64(b)/257 + k), 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name+"_drawn_over_waypoint.png"), buf.Bytes(), 0o644); err != nil {
		t.Error(err)
	}
}

// paletteName is a palette as Waypoint's file names write it: signed decimal, "n" for minus.
func paletteName(p int32) string {
	if p < 0 {
		return "n" + strconv.FormatInt(-int64(p), 10)
	}
	return strconv.FormatInt(int64(p), 10)
}
