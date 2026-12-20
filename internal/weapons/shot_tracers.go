// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// ShotTracer is one tracer part (`trac`) of a shot effect: the streak a round leaves behind it in
// flight. The S7's projectile 0000a468 carries effe 5c5324ed, whose one part is trac 5bd7f9a7: a
// smoke ribbon (bitmap 8ca5c40d), profile size 0.1 wu, white, each profile living 1.5 s with a
// cubic alpha fade (infinite-library tracer.go, read by the Library's ReadTracerSystem).
//
// Functions are the tracer's mapping functions by the Library's names (profileLifespan, length,
// profileSize, profileAlpha, profileIntensity, profileColor, ...), in the particle function shape
// the view evaluates. How the engine lays the profiles out is not decoded (no shader or exe trace):
// the view draws them as a ribbon along the projectile's path (INFERRED from the field names).
type ShotTracer struct {
	Event            int                                `json:"event"`
	Delay            [2]float32                         `json:"delay"`
	Duration         [2]float32                         `json:"duration"`
	Location         string                             `json:"location,omitempty"`
	OriginFadeRange  float32                            `json:"originFadeRange"`
	OriginFadeCutoff float32                            `json:"originFadeCutoff"`
	EdgeFadeRange    float32                            `json:"edgeFadeRange"`
	EdgeFadeCutoff   float32                            `json:"edgeFadeCutoff"`
	Functions        map[string]himap.FonctionParticule `json:"functions"`
	// Texture: the material's primary bitmap (its texture block's base reference), written as an
	// idle texture; AlphaBlend: the record's alpha blend mode (+0x1bc, Z-15 trac.xml; 3 alpha_blend
	// on 5bd7f9a7).
	Texture    *IdleTexture `json:"texture,omitempty"`
	AlphaBlend int          `json:"alphaBlend"`
	// UVTiling, UVScroll: the record's uv tiling (+0x1c8) and scrolling (+0x1d0): the vertex
	// program f46f7843/05aeb4fa sets u = tiling.x x distance + scroll.x x game time (5bd7f9a7:
	// 0.1 and -0.1, one texture repeat per 10 wu, drifting 1 wu a second).
	UVTiling [2]float32 `json:"uvTiling"`
	UVScroll [2]float32 `json:"uvScroll"`
	// AppearanceFlags: the record's +0x160 (bit 6 origin fade, bit 7 edge fade; 5bd7f9a7 0xc2).
	AppearanceFlags int `json:"appearanceFlags"`
}

// tracers reads effect parts' tracer systems (`trac`), with their textures written; a tracer that
// cannot be read, or has no bitmap, is left out (logged).
func (w effectWriter) tracers(ctx context.Context, gm *library.Game, effect uint32, parts []library.EffectPart) ([]ShotTracer, error) {
	var out []ShotTracer
	for _, p := range parts {
		if p.Group != library.GroupTracer {
			continue
		}
		ts, err := gm.TracerSystem(p.ID)
		if err != nil {
			slog.WarnContext(ctx, "effect tracer unreadable", "effect", fmt.Sprintf("%08x", effect), "tracer", fmt.Sprintf("%08x", p.ID), "err", err)
			continue
		}
		for _, t := range ts.Tracers {
			if t.Material == nil || len(t.Material.Textures) == 0 {
				slog.WarnContext(ctx, "effect tracer without a bitmap", "effect", fmt.Sprintf("%08x", effect), "tracer", fmt.Sprintf("%08x", p.ID))
				continue
			}
			// A bitmap the writer cannot convert leaves this tracer out, not the weapon: 5c5324ed's
			// second tracer names e3990ba9, a format himap does not read (format 2).
			textures, err := w.generatorTextures(map[string]uint32{"baseMap": t.Material.Textures[0]})
			if err != nil {
				slog.WarnContext(ctx, "effect tracer bitmap unwritable", "effect", fmt.Sprintf("%08x", effect), "tracer", fmt.Sprintf("%08x", p.ID),
					"bitmap", fmt.Sprintf("%08x", t.Material.Textures[0]), "err", err)
				continue
			}
			tex := textures["baseMap"]
			st := ShotTracer{Event: p.Event, Delay: p.Delay, Duration: p.Duration,
				OriginFadeRange: t.OriginFadeRange, OriginFadeCutoff: t.OriginFadeCutoff,
				EdgeFadeRange: t.EdgeFadeRange, EdgeFadeCutoff: t.EdgeFadeCutoff,
				Functions: particleFunctions(t.Properties), Texture: &tex, AlphaBlend: t.Material.AlphaBlend,
				UVTiling: t.UVTiling, UVScroll: t.UVScroll, AppearanceFlags: int(t.AppearanceFlags)}
			if p.Location != 0 {
				st.Location = fmt.Sprintf("%08x", p.Location)
			}
			out = append(out, st)
		}
	}
	return out, nil
}
