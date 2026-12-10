// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// The S7 Sniper's hip scope lens (material d070ed05, shader a559fa52; the Library's
// docs/research/s7-scope-screen.md at infinite-library 2990e68a): its three per-material bitmaps.
// The bindings are the material's own (`libtool material d070ed05`: parameter 3222035a
// hz_bar_texture -> 0698352e, d68c2828 ui_texture_texture -> 24d2babb, 951b67cb
// scan_texture_texture -> 079a52da; names by `libtool hash`).
const (
	scopeLensScanBitmap uint32 = 0x079a52da // scan_texture, the 1x256 scan-line mask
	scopeLensHzBitmap   uint32 = 0x0698352e // hz_bar_texture, the horizontal bar strip
	scopeLensUIBitmap   uint32 = 0x24d2babb // ui_texture, 1024x512 (R the reticle marks, G the vignette)
)

// ScopeLens: the lens's bitmaps as fx-* files beside the index (the viewer's scopeLens3d reads them).
type ScopeLens struct {
	Scan  GeneratorTexture `json:"scan"`
	HzBar GeneratorTexture `json:"hzBar"`
	UI    GeneratorTexture `json:"ui"`
}

// readScopeLens writes the lens's bitmaps into dir; nil (logged) when one is not readable (the view
// then draws the lens without its overlays).
func readScopeLens(ctx context.Context, a *himap.Arsenal, dir string) (*ScopeLens, error) {
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}}
	var out ScopeLens
	for id, slot := range map[uint32]*GeneratorTexture{scopeLensScanBitmap: &out.Scan, scopeLensHzBitmap: &out.HzBar, scopeLensUIBitmap: &out.UI} {
		file, _, _, err := w.texture(id)
		if err != nil {
			slog.WarnContext(ctx, "scope lens bitmap unreadable", "bitm", fmt.Sprintf("%08x", id), "err", err)
			return nil, nil
		}
		srgb, _, err := a.EspaceBitmap(id)
		if err != nil {
			return nil, err
		}
		*slot = GeneratorTexture{File: file, SRGB: srgb}
	}
	return &out, nil
}
