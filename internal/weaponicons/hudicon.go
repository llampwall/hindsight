// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

// hudicon.go — the in-hand HUD weapon icon as the game composes it: the `contour` atlas's line
// art over a body taken from the `silhouette` atlas, written as an aligned pair.
//
// What the data says (infinite-library docs/research/hud-icons.md, Library 46b029b; checked here):
//   - every weapon's UI display info block names both atlases, the same index into each, and the
//     two atlases' images have the same size index by index;
//   - the shapes live in the alpha channel: the line art in bc17adf1's, the filled shape in
//     e39747c8's;
//   - the blue channel of both is a vertical ramp down each icon's image, 255 on the top row to 0
//     on the bottom one, not linear (about 150 a quarter of the way down, 56 halfway, 10 at three
//     quarters; measured 2026-11-27 on icons 0, 3, 7 and 12 of both atlases). The Library read it
//     as a HUD shader input. The shader is not decoded.
//
// THE BODY (INFERRED from Jordan's reading of the game's HUD and the VOD frames, docs/TODO.md):
// the shape's alpha times the inverted ramp, (255 - B) / 255, a body that is full at the bottom
// and fades out toward the top. Only the direction is inferred; no factor is fitted.
//
// THE FILL: the weapon slot screen (cusc f79ae875) draws a dark silhouette under the body,
// #f15a5ec0, bound to the same data-context bitmap as the body (#3cfa08e7, binds on @cb182e and
// @3c4b57), with Cur 0, Edge 0 and Right opaque white: every texel of the shape at the quad's tint
// and opacity, whatever its blue. So the fill is the silhouette's alpha alone.
//
// THE SET shares one crop, the union of the two shapes' boxes in their common image, because the
// two atlases' own crops differ by up to 4 px on 9 of 40 icons: stacked, `hudline-NN.png`,
// `hudbody-NN.png` and `hudfill-NN.png` line up pixel for pixel.

import (
	"context"
	"fmt"
	"image"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
)

// The pair's file stems, served next to the atlases (serve_weaponicons.go).
const (
	hudLineStyle = "hudline"
	hudBodyStyle = "hudbody"
	hudFillStyle = "hudfill"
)

// hudPairReady says whether the aligned set was written into the set's folder (a set built before
// the fill existed is rebuilt once).
func hudPairReady(out string) bool {
	_, err := os.Stat(filepath.Join(out, hudFillStyle+"-00.png"))
	return err == nil
}

// decodeAtlasImage decodes image idx of atlas id, uncropped.
func decodeAtlasImage(ix *tagIndex, id uint32, idx int) (*image.NRGBA, error) {
	im, px, fm, ok := atlasImageInfo(ix, id, idx)
	if !ok {
		return nil, fmt.Errorf("atlas image %d of tag %08x not readable", idx, id)
	}
	src, err := fm.Decode(px, im.W, im.H, bitmapdecode.Tight)
	if err != nil {
		return nil, fmt.Errorf("atlas image %d of tag %08x: %w", idx, id, err)
	}
	return src, nil
}

// hudPair builds the aligned line, body and fill images of one icon from the two atlases' decoded
// images (same size), white with the shapes in alpha; false when the sizes differ or both are empty.
func hudPair(line, fill *image.NRGBA) (*image.NRGBA, *image.NRGBA, *image.NRGBA, bool) {
	b := line.Bounds()
	if fill.Bounds() != b {
		return nil, nil, nil, false
	}
	minX, minY, maxX, maxY := b.Max.X, b.Max.Y, b.Min.X-1, b.Min.Y-1
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if line.Pix[line.PixOffset(x, y)+3] <= 8 && fill.Pix[fill.PixOffset(x, y)+3] <= 8 {
				continue
			}
			minX, minY = min(minX, x), min(minY, y)
			maxX, maxY = max(maxX, x), max(maxY, y)
		}
	}
	if maxX < minX {
		return nil, nil, nil, false
	}
	r := image.Rect(0, 0, maxX-minX+1, maxY-minY+1)
	outLine, outBody, outFill := image.NewNRGBA(r), image.NewNRGBA(r), image.NewNRGBA(r)
	for y := minY; y <= maxY; y++ {
		for x := minX; x <= maxX; x++ {
			lo, fo := line.PixOffset(x, y), fill.PixOffset(x, y)
			d := outLine.PixOffset(x-minX, y-minY)
			outLine.Pix[d], outLine.Pix[d+1], outLine.Pix[d+2], outLine.Pix[d+3] = 255, 255, 255, line.Pix[lo+3]
			// The body: the fill's shape times the inverted blue ramp (header).
			a := int(fill.Pix[fo+3]) * (255 - int(fill.Pix[fo+2])) / 255
			outBody.Pix[d], outBody.Pix[d+1], outBody.Pix[d+2], outBody.Pix[d+3] = 255, 255, 255, uint8(a)
			// The fill: the shape's alpha alone (header).
			outFill.Pix[d], outFill.Pix[d+1], outFill.Pix[d+2], outFill.Pix[d+3] = 255, 255, 255, fill.Pix[fo+3]
		}
	}
	return outLine, outBody, outFill, true
}

// writeHUDPairs writes `hudline-NN.png`, `hudbody-NN.png` and `hudfill-NN.png` for every index both weapon atlases
// hold, and returns the bytes written.
func writeHUDPairs(ctx context.Context, ix *tagIndex, out string) (int, error) {
	total, n := 0, 0
	for idx := 0; idx < atlasLimit; idx++ {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		line, err := decodeAtlasImage(ix, 0xbc17adf1, idx)
		if err != nil {
			break
		}
		fill, err := decodeAtlasImage(ix, 0xe39747c8, idx)
		if err != nil {
			break
		}
		l, b, fl, ok := hudPair(line, fill)
		if !ok {
			slog.InfoContext(ctx, "hud icon pair skipped", "index", idx)
			continue
		}
		for _, f := range []struct {
			style string
			img   *image.NRGBA
		}{{hudLineStyle, l}, {hudBodyStyle, b}, {hudFillStyle, fl}} {
			name := fmt.Sprintf("%s-%02d.png", f.style, idx)
			if err := writePNG(filepath.Join(out, name), f.img); err != nil {
				return 0, fmt.Errorf("write %s: %w", name, err)
			}
			if fi, err := os.Stat(filepath.Join(out, name)); err == nil {
				total += int(fi.Size())
			}
		}
		n++
	}
	slog.InfoContext(ctx, "hud icon pairs written", "icons", n)
	return total, nil
}

// The pickup prompt's damage-type glyph atlases (infinite-library docs/research/
// hud-pickup-prompt.md, 2026-11-27 addendum): two 7-record BC7 atlases, same frame order
// (0 None, 1 Kinetic, 2 Plasma, 3 Hardlight, 4 Shock, 5 Power, 6 Melee/Fist) in both.
// `damageGlyphAtlas` (40x40) is the clean-alpha unboxed glyph also used by the weapon-corner
// HUD screens; `damageGlyphTileAtlas` (64x64) is the backing tile with a ~14%-opacity square
// in its alpha outside the glyph shape, which the pickup prompt layers behind it.
const (
	damageGlyphAtlas     = 0x0afb6816
	damageGlyphTileAtlas = 0x195169f5
	// damageGlyphFrames: the atlases' fixed frame count (0 None .. 6 Melee/Fist).
	damageGlyphFrames = 7
)

// The pair's file stems, served next to the weapon icon atlases (serve_weaponicons.go).
const (
	damageGlyphStyle     = "dmgglyph"
	damageGlyphTileStyle = "dmgtile"
)

// damageGlyphsReady says whether the damage-type glyph frames were written (a set built
// before them existed is rebuilt once, same check as hudPairReady).
func damageGlyphsReady(out string) bool {
	_, err := os.Stat(filepath.Join(out, damageGlyphStyle+"-00.png"))
	return err == nil
}

// writeDamageGlyphs writes the 7 frames of the pickup prompt's damage-type glyph atlas and
// its backing tile, through the same multi-record decoder (decodeAtlasImage, above) the
// weapon icon pairs use. Unlike writeHUDPairs, frames are written uncropped: the frontend
// picks one frame by its damage-type index (0-6), not by a cropped-and-aligned pair.
func writeDamageGlyphs(ctx context.Context, ix *tagIndex, out string) (int, error) {
	total := 0
	for idx := 0; idx < damageGlyphFrames; idx++ {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		for _, a := range []struct {
			id    uint32
			style string
		}{{damageGlyphAtlas, damageGlyphStyle}, {damageGlyphTileAtlas, damageGlyphTileStyle}} {
			img, err := decodeAtlasImage(ix, a.id, idx)
			if err != nil {
				return 0, fmt.Errorf("damage glyph %s frame %d: %w", a.style, idx, err)
			}
			name := fmt.Sprintf("%s-%02d.png", a.style, idx)
			if err := writePNG(filepath.Join(out, name), img); err != nil {
				return 0, fmt.Errorf("write %s: %w", name, err)
			}
			if fi, err := os.Stat(filepath.Join(out, name)); err == nil {
				total += int(fi.Size())
			}
		}
	}
	slog.InfoContext(ctx, "damage-type glyphs written", "frames", damageGlyphFrames)
	return total, nil
}
