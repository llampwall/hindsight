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
	// Palette: the material's palette ramp, when its shader declares palette_textureIndex (372f7b60,
	// pixel 46a77bf5: color = palette(base.r, profilePalette).rgb x the vertex color; 5bd7f9a7's
	// second tracer: 82482d69, brown to yellow-white).
	Palette *IdleTexture `json:"palette,omitempty"`
	// UVTiling, UVScroll: the record's uv tiling (+0x1c8) and scrolling (+0x1d0): the vertex
	// program f46f7843/05aeb4fa sets u = tiling.x x distance + scroll.x x game time (5bd7f9a7:
	// 0.1 and -0.1, one texture repeat per 10 wu, drifting 1 wu a second).
	UVTiling [2]float32 `json:"uvTiling"`
	UVScroll [2]float32 `json:"uvScroll"`
	// AppearanceFlags: the record's +0x160 (bit 6 origin fade, bit 7 edge fade; 5bd7f9a7 0xc2).
	AppearanceFlags int `json:"appearanceFlags"`
	// ManualExposure, ExposureAmount: the material constants' manualExposure and exposureAmount at
	// the bytes its shader declares (372f7b60: 48, 52). The pixel program exposes the color by the
	// view (c x pvExposure on the arena maps) and, with manualExposure set, takes
	// lerp(c, exposed, exposureAmount) (Library SOLVED "Tracer pixel program"; 5bd7f9a7: 0 and 1).
	ManualExposure bool    `json:"manualExposure,omitempty"`
	ExposureAmount float32 `json:"exposureAmount"`
}

// tracerTextureRoles names a tracer material's bitmaps by role (baseMap, paletteMap): each texture
// record's slot against the byte offsets its shader declares for basemap_textureIndex and
// palette_textureIndex. Without a readable shader or slots, the primary bitmap is the base.
func tracerTextureRoles(gm *library.Game, m *library.TracerMaterial) map[string]uint32 {
	roles := map[string]uint32{"baseMap": m.Textures[0]}
	if m.Shader == 0 || len(m.Slots) == 0 {
		return roles
	}
	declared, err := gm.ShaderParameters(m.Shader)
	if err != nil {
		return roles
	}
	names := map[string]string{"basemap_textureIndex": "baseMap", "palette_textureIndex": "paletteMap"}
	for name, role := range names {
		off, ok := declared[library.ShaderConstantHash(name)]
		if !ok {
			continue
		}
		for _, s := range m.Slots {
			if s.Offset == off {
				roles[role] = s.Bitmap
			}
		}
	}
	return roles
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
			// The bitmaps by role: each texture record fills the $Globals texture index at its slot, named
			// by the material shader's declared parameters (372f7b60: basemap 0, palette 12). A
			// tracer whose shader is unread keeps its primary bitmap as the base.
			roles := tracerTextureRoles(gm, t.Material)
			// A bitmap the writer cannot convert leaves this tracer out, not the weapon.
			textures, err := w.generatorTextures(roles)
			if err != nil {
				slog.WarnContext(ctx, "effect tracer bitmap unwritable", "effect", fmt.Sprintf("%08x", effect), "tracer", fmt.Sprintf("%08x", p.ID),
					"bitmap", fmt.Sprintf("%08x", t.Material.Textures[0]), "err", err)
				continue
			}
			// Each texture's swizzle, by its bitmap's format (the exe builds psTextureInfo from it, the
			// tag stores none; tracer_look.go). A format the reader cannot name keeps the view's default.
			for role, id := range roles {
				t, ok := textures[role]
				if !ok {
					continue
				}
				if format, ok := w.a.FormatBitmap(id); ok {
					s := tracerTextureSwizzle(format)
					t.Swizzle = &s
					textures[role] = t
				}
			}
			tex := textures["baseMap"]
			var palette *IdleTexture
			if p, ok := textures["paletteMap"]; ok {
				palette = &p
			}
			manual, amount := tracerExposure(gm, t.Material)
			st := ShotTracer{Palette: palette, Event: p.Event, Delay: p.Delay, Duration: p.Duration,
				ManualExposure: manual, ExposureAmount: amount,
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
