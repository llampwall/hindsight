// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
//go:build gamefiles

package weaponicons

import (
	"context"
	"image"
	"image/draw"
	"os"
	"path/filepath"
	"testing"
)

// TestCornerAtlasFrameOrder compares the weapon icon atlases' frames as the HUD data serves them
// (`bitmapFrames`, the reticle-screens.json `<id>#<k>` frames the record corner draws) with the
// images the built icon set reads (`decodeAtlasImage`, the DOM corner's `hudline-NN`), for the
// BR75 (1), the VK78 (2) and the Bandit Evo (33). It logs whether each pair is the same picture and,
// with IT3D_ATLAS_SHEET set to a path, writes a sheet (rows: frames; columns: served contour, icon
// contour, served silhouette, icon silhouette) to look at.
func TestCornerAtlasFrameOrder(t *testing.T) {
	r := NewTagReader()
	ctx := context.Background()
	frames := []int{0, 1, 2, 33}
	ids := []uint32{0xbc17adf1, 0xe39747c8}
	type cell struct{ img *image.NRGBA }
	grid := make([][]cell, len(frames))
	cw, ch := 1, 1
	for fi, k := range frames {
		for _, id := range ids {
			count, frame, err := bitmapFrames(ctx, r.ix, id)
			if err != nil {
				t.Fatalf("bitmapFrames %08x: %v", id, err)
			}
			served, serr := frame(k)
			icon, ierr := decodeAtlasImage(r.ix, id, k)
			same := serr == nil && ierr == nil && served.Bounds() == icon.Bounds() && alphaEqual(served, icon)
			t.Logf("%08x frame %d of %d: served err=%v icon err=%v same=%v", id, k, count, serr, ierr, same)
			if !same && serr == nil && ierr == nil {
				// Which icon image the served frame matches, if any.
				a, _ := atlasOf(r.ix, id)
				for j := range a.imgs {
					if im, err := decodeAtlasImage(r.ix, id, j); err == nil && im.Bounds() == served.Bounds() && alphaEqual(im, served) {
						t.Logf("  served frame %d of %08x is icon image %d", k, id, j)
					}
				}
			}
			for _, im := range []*image.NRGBA{served, icon} {
				if im != nil {
					cw, ch = max(cw, im.Bounds().Dx()), max(ch, im.Bounds().Dy())
				}
				grid[fi] = append(grid[fi], cell{im})
			}
		}
	}
	out := os.Getenv("IT3D_ATLAS_SHEET")
	if out == "" {
		return
	}
	sheet := image.NewNRGBA(image.Rect(0, 0, cw*4, ch*len(frames)))
	draw.Draw(sheet, sheet.Bounds(), image.Black, image.Point{}, draw.Src)
	for y, row := range grid {
		for x, c := range row {
			if c.img == nil {
				continue
			}
			// The shapes live in alpha: drawn white over black.
			at := image.Rect(x*cw, y*ch, x*cw+c.img.Bounds().Dx(), y*ch+c.img.Bounds().Dy())
			draw.DrawMask(sheet, at, image.White, image.Point{}, alphaOnly(c.img), c.img.Bounds().Min, draw.Over)
		}
	}
	if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writePNG(out, sheet); err != nil {
		t.Fatal(err)
	}
}

func alphaEqual(a, b *image.NRGBA) bool {
	r := a.Bounds()
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			if a.Pix[a.PixOffset(x, y)+3] != b.Pix[b.PixOffset(x, y)+3] {
				return false
			}
		}
	}
	return true
}

func alphaOnly(im *image.NRGBA) *image.Alpha {
	r := im.Bounds()
	out := image.NewAlpha(r)
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			out.Pix[out.PixOffset(x, y)] = im.Pix[im.PixOffset(x, y)+3]
		}
	}
	return out
}
