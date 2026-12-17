// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// outlinePatternBitmaps are the Outline Service Globals' pattern textures (osgd 023bc98e
// ocPerTextureParams, slots 1 to 4: 10e083fe, e97972df, 10e083fe, 50724b27; the Library's
// `libtool outline`), each written once. The outline fill kernel (shbc c6e4eae7) samples their red
// channel in screen space at uv = (pixel + screenPos) x Scale / size + Velocity / size x time, so
// the view needs each bitmap's real size.
var outlinePatternBitmaps = []uint32{0x10e083fe, 0xe97972df, 0x50724b27}

// OutlinePattern is one pattern bitmap: its fx-<id>.png and its size in texels.
type OutlinePattern struct {
	IdleTexture
	ID     string `json:"id"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// OutlinePatterns is what the view's outline fill (web outline3d.ts, outlinePatterns3d.ts) reads.
type OutlinePatterns struct {
	Textures []OutlinePattern `json:"textures"`
}

// readOutlinePatterns writes the pattern bitmaps into dir; nil when any is unreadable (the view
// then draws the fill without its patterns).
func readOutlinePatterns(ctx context.Context, a *himap.Arsenal, dir string) *OutlinePatterns {
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}}
	out := &OutlinePatterns{}
	for _, id := range outlinePatternBitmaps {
		file, layers, mono, err := w.texture(id)
		if err != nil {
			slog.WarnContext(ctx, "outline pattern texture unreadable", "bitmap", id, "err", err)
			return nil
		}
		first, _, err := a.BitmapParticule(id, 0, effectTextureSide)
		if err != nil {
			slog.WarnContext(ctx, "outline pattern texture unreadable", "bitmap", id, "err", err)
			return nil
		}
		srgb, signed, err := a.EspaceBitmap(id)
		if err != nil {
			slog.WarnContext(ctx, "outline pattern color space unreadable", "bitmap", id, "err", err)
			return nil
		}
		b := first.Image.Bounds()
		out.Textures = append(out.Textures, OutlinePattern{
			IdleTexture: IdleTexture{Name: "pattern", File: file, Layers: layers, SRGB: srgb, Signed: signed, Mono: mono},
			ID:          fmt.Sprintf("%08x", id),
			Width:       b.Dx(),
			Height:      b.Dy(),
		})
	}
	return out
}
