// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
//go:build gamefiles

package weaponicons

import (
	"context"
	"image"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

// TestCornerAtlasFrameZero pins frame 0 of the weapon contour atlas (bc17adf1, the MA40) and of the
// equipment atlas (c6b7ad41, the Thruster) as the HUD set writes it (writeScreenBitmap, the bare-id
// file reticle-screens.json names for frame 0): the size of record 0, the same picture as frame 0
// read from its own resource (bitmapFrames), and a picture rather than noise, its alpha's mean
// neighbour step no more than twice frame 1's (line art is flat runs with sharp edges; a block
// decode of another image's bytes is a step at nearly every pixel).
func TestCornerAtlasFrameZero(t *testing.T) {
	r := NewTagReader()
	ctx := context.Background()
	out := t.TempDir()
	for _, id := range []uint32{0xbc17adf1, 0xc6b7ad41} {
		name := ReticleBitmapFile(id)
		if _, _, err := writeScreenBitmap(ctx, r.ix, id, out, name); err != nil {
			t.Fatalf("%08x: write: %v", id, err)
		}
		written := readPNGNRGBA(t, filepath.Join(out, name))
		count, frame, err := bitmapFrames(ctx, r.ix, id)
		if err != nil || count < 2 {
			t.Fatalf("%08x: frames %d, %v", id, count, err)
		}
		f0, err := frame(0)
		if err != nil {
			t.Fatalf("%08x frame 0: %v", id, err)
		}
		f1, err := frame(1)
		if err != nil {
			t.Fatalf("%08x frame 1: %v", id, err)
		}
		w, h, err := bitmapSizeOf(r.ix, id)
		if err != nil {
			t.Fatalf("%08x size: %v", id, err)
		}
		if written.Bounds().Dx() != w || written.Bounds().Dy() != h {
			t.Errorf("%08x: written %v, record 0 is %dx%d", id, written.Bounds(), w, h)
		}
		if written.Bounds() != f0.Bounds() || !alphaEqual(written, f0) {
			t.Errorf("%08x: the written frame 0 is not frame 0 read from its own resource", id)
		}
		s0, s1 := alphaStep(written), alphaStep(f1)
		t.Logf("%08x: frame 0 %v mean alpha step %.2f, frame 1 %v %.2f", id, written.Bounds(), s0, f1.Bounds(), s1)
		if s0 > 2*s1 {
			t.Errorf("%08x: frame 0's mean alpha step %.2f is over twice frame 1's %.2f: noise", id, s0, s1)
		}
	}
}

// alphaStep is the mean absolute alpha difference between horizontal neighbours.
func alphaStep(im *image.NRGBA) float64 {
	b := im.Bounds()
	sum, n := 0, 0
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X + 1; x < b.Max.X; x++ {
			d := int(im.Pix[im.PixOffset(x, y)+3]) - int(im.Pix[im.PixOffset(x-1, y)+3])
			if d < 0 {
				d = -d
			}
			sum += d
			n++
		}
	}
	if n == 0 {
		return 0
	}
	return float64(sum) / float64(n)
}

func readPNGNRGBA(t *testing.T, path string) *image.NRGBA {
	t.Helper()
	fh, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer fh.Close()
	src, err := png.Decode(fh)
	if err != nil {
		t.Fatal(err)
	}
	if n, ok := src.(*image.NRGBA); ok {
		return n
	}
	dst := image.NewNRGBA(src.Bounds())
	draw.Draw(dst, dst.Bounds(), src, src.Bounds().Min, draw.Src)
	return dst
}
