// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"log/slog"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// activeCamoDistortion is the distortion texture of the camo globals' level 2 ("excellent", the
// Spartan's row): glgo 003ef767 "camo levels[2]" distortion texture, bitm 2178e580 (The Library's
// `libtool camo`, docs/research/active-camo.md there; the level's id reads 561571200 = 0x2178e580).
const activeCamoDistortion = 0x2178e580

// activeCamoGlobals is the player globals tag whose "camo levels[]" the camo draw reads (glgo
// 003ef767, The Library's `libtool camo`).
const activeCamoGlobals = 0x003ef767

// ActiveCamo is what the view's active camo (web activeCamo3d.ts, equip3d.ts) reads from the
// library: the level's distortion texture, written as fx-<bitmap>.png like the effects' textures,
// the Spartan's camo properties (bipd ce809021 +0xc18), the three look curves of its glgo row, and
// every weapon's "active camo ding".
type ActiveCamo struct {
	Distortion IdleTexture `json:"distortion"`
	// Level is the Spartan's row of glgo 003ef767 "camo levels[]" (bipd "camo level").
	Level int `json:"level"`
	// InterpolationTime is the time (s) the amount takes from 0 to 1 and back (bipd +0xc28).
	InterpolationTime float32 `json:"interpolationTime"`
	// MinimumDinged is the least one ding takes from the amount (bipd +0xc40).
	MinimumDinged float32 `json:"minimumDinged"`
	// The row's curves on the amount, evaluated as min + (max - min) x f(amount): transparency
	// (activeCamoFactor.x), distortion (.y/.z) and texture strength (.w). Absent when unreadable.
	Transparency    *himap.FonctionParticule `json:"transparency,omitempty"`
	DistortionCurve *himap.FonctionParticule `json:"distortionCurve,omitempty"`
	TextureStrength *himap.FonctionParticule `json:"textureStrength,omitempty"`
	// Dings is each weapon key's "active camo ding" (weap +0xb78): what one of its shots takes off
	// the shooter's camo amount. A weapon whose tag is unreadable is left out.
	Dings map[string]float32 `json:"dings"`
}

// readActiveCamo writes the camo level's distortion texture into dir and reads the Spartan's camo
// properties, his level's look curves and the weapons' dings; nil when the game holds no readable
// texture (the view then draws the camo undistorted).
func readActiveCamo(ctx context.Context, a *himap.Arsenal, dir string, weapKeys []string) *ActiveCamo {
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
	c := &ActiveCamo{Distortion: IdleTexture{Name: "distortion", File: file, Layers: layers, SRGB: srgb, Signed: signed, Mono: mono}}
	readCamoLook(ctx, a, c)
	c.Dings = readCamoDings(ctx, a, weapKeys)
	return c
}

// readCamoLook fills the Spartan's camo properties and his level's curves; a part it cannot read is
// left out (logged), so the view draws without it.
func readCamoLook(ctx context.Context, a *himap.Arsenal, c *ActiveCamo) {
	raw, err := a.ExtraitTag(spartanBiped)
	if err != nil {
		slog.WarnContext(ctx, "active camo: Spartan biped unreadable", "err", err)
		return
	}
	b, err := library.ReadBipdCamo(raw)
	if err != nil {
		slog.WarnContext(ctx, "active camo: Spartan camo properties unreadable", "err", err)
		return
	}
	c.Level, c.InterpolationTime, c.MinimumDinged = b.Level, b.InterpolationTime, b.MinimumDingedAmount
	glgo, err := a.ExtraitTag(activeCamoGlobals)
	if err != nil {
		slog.WarnContext(ctx, "active camo: globals unreadable", "err", err)
		return
	}
	curves, err := library.ReadCamoLevelCurves(glgo, b.Level)
	if err != nil {
		slog.WarnContext(ctx, "active camo: level curves unreadable", "err", err)
		return
	}
	decode := func(name string, bytes []byte) *himap.FonctionParticule {
		if bytes == nil {
			return nil
		}
		f, err := himap.DecodeMappingFunction(bytes)
		if err != nil {
			slog.WarnContext(ctx, "active camo: curve unreadable", "curve", name, "err", err)
			return nil
		}
		return &f
	}
	c.Transparency = decode("transparency", curves.ValueToTransparency)
	c.DistortionCurve = decode("distortion", curves.ValueToDistortion)
	c.TextureStrength = decode("texture strength", curves.TextureStrength)
}

// readCamoDings reads every weapon key's "active camo ding".
func readCamoDings(ctx context.Context, a *himap.Arsenal, keys []string) map[string]float32 {
	out := make(map[string]float32, len(keys))
	for _, key := range keys {
		id, err := parseKey(key)
		if err != nil {
			continue
		}
		raw, err := a.TagArme(id)
		if err != nil {
			continue
		}
		d, err := library.ReadWeaponCamoDing(raw)
		if err != nil {
			slog.WarnContext(ctx, "active camo ding unreadable", "weapon", key, "err", err)
			continue
		}
		out[key] = d
	}
	return out
}
