// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"log/slog"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// activeCamoDistortion is the distortion texture of the camo globals' level 2 ("excellent", the
// Spartan's row): glgo 003ef767 "camo levels[2]" distortion texture, bitm 2178e580 (The Library's
// `libtool camo`, docs/research/active-camo.md there; the level's id reads 561571200 = 0x2178e580).
const activeCamoDistortion = 0x2178e580

// ActiveCamo is what the view's active camo draw (web activeCamo3d.ts) reads from the library: the
// level's distortion texture, written as fx-<bitmap>.png like the effects' textures.
type ActiveCamo struct {
	Distortion IdleTexture `json:"distortion"`
}

// readActiveCamo writes the camo level's distortion texture into dir; nil when the game holds no
// readable one (the view then draws the camo undistorted).
func readActiveCamo(ctx context.Context, a *himap.Arsenal, dir string) *ActiveCamo {
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}}
	file, layers, mono, err := w.texture(activeCamoDistortion)
	if err != nil {
		slog.WarnContext(ctx, "active camo distortion texture unreadable", "err", err)
		return nil
	}
	srgb, signed, err := a.EspaceBitmap(activeCamoDistortion)
	if err != nil {
		slog.WarnContext(ctx, "active camo distortion color space unreadable", "err", err)
		return nil
	}
	return &ActiveCamo{Distortion: IdleTexture{Name: "distortion", File: file, Layers: layers, SRGB: srgb, Signed: signed, Mono: mono}}
}
