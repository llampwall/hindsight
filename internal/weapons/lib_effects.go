// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// lib_effects.go — a shot effect read through The Library's particle readers (onyx:
// third_party/map-images/library, particle_effects.go and particle_look.go, ported from
// infinite-library 85a64c2) instead of himap's effet_arme.go, written in the same entries the view
// already draws (IdleSystem). Used for the grenades' detonations: the Frag's 5251a763 has no system
// himap reads (its shaders 4391da18, 7e36462d, d6b89d52 and ece67da0 have no layout there), while
// the Library lays out five of its seven.
//
// The entries match himap's field for field where both readers read a system (TestLibEffectMatchesHimap,
// gamefiles: the Plasma's detonation 2ed0110d and the Shock Rifle's idle effect 1e471031). They add
// the Library's program family (IdleRender.Program), which the view draws by instead of the
// shader id.
package weapons

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"math"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// libEffect reads effect `id` through the Library's readers into a ShotEffect; ok is false when
// none of its systems has a look the Library lays out. Each system left out is logged.
func (w effectWriter) libEffect(ctx context.Context, gm *library.Game, id uint32, deathDelay float32) (ShotEffect, bool, error) {
	key := fmt.Sprintf("%08x", id)
	fx, err := gm.ParticleEffect(id)
	if err != nil {
		slog.WarnContext(ctx, "shot effect without a readable system (library)", "effect", key, "err", err)
		return ShotEffect{}, false, nil
	}
	for _, s := range fx.Skipped {
		slog.WarnContext(ctx, "shot effect system left out (library)", "effect", key, "why", s)
	}
	e := ShotEffect{Effect: key, CameraRange: fx.CameraRange, CameraCurve: cameraCurveOf(fx.CameraCurve), DeathDelay: deathDelay, Systems: []IdleSystem{}}
	for _, s := range fx.Systems {
		sys, ok, err := w.libSystems(ctx, gm, key, s)
		if err != nil {
			return ShotEffect{}, false, err
		}
		if ok {
			e.Systems = append(e.Systems, sys...)
		}
	}
	withEventStarts(e.Systems, fx)
	withEffectScale(e.Systems, fx)
	return e, len(e.Systems) > 0, nil
}

// libIdleEffect reads idle effect `at` through the Library's readers, for an effect none of whose
// systems himap reads (the Energy Sword's plasma 1dc92177 and 308e2e2d: shaders 1b9b5020 and
// 226542e6 have no layout there); ok is false when the Library lays out none either, or the model
// carries none of its systems' markers. Built as effect() builds himap's.
func (w effectWriter) libIdleEffect(ctx context.Context, gm *library.Game, at weaponicons.EffectAttachment, fns []weaponicons.ObjectFunction, mode uint32) (IdleEffect, bool, error) {
	key := fmt.Sprintf("%08x", at.Effect)
	fx, err := gm.ParticleEffect(at.Effect)
	if err != nil {
		return IdleEffect{}, false, nil //nolint:nilerr // not an effect the Library reads either
	}
	// A model whose markers do not read (00016415, a 12-triangle stand-in weapon, names a marker
	// block of 3.9 GB) has nowhere to place the effect: it is left out, logged, as himap's path
	// leaves out an effect it cannot read, and the build goes on.
	unplaced := func(err error) (IdleEffect, bool, error) {
		if errors.Is(err, himap.ErrMarqueursIllisibles) {
			slog.WarnContext(ctx, "idle effect left out: model markers unreadable", "effect", fmt.Sprintf("%08x", at.Effect), "model", fmt.Sprintf("%08x", mode), "err", err)
			return IdleEffect{}, false, nil
		}
		return IdleEffect{}, false, err
	}
	e, err := w.effect(at, fns, mode, &himap.EffetParticules{})
	if err != nil {
		return unplaced(err)
	}
	var locs []uint32
	for _, s := range fx.Systems {
		locs = append(locs, attachmentLocation(s.Location, at.Marker))
	}
	if e.Markers, e.MarkerRotations, err = w.modelMarkers(mode, &himap.EffetParticules{}, locs...); err != nil {
		return unplaced(err)
	}
	for _, s := range fx.Systems {
		s.Location = attachmentLocation(s.Location, at.Marker) // `replace`: the attachment's marker
		if len(e.Markers[fmt.Sprintf("%08x", s.Location)]) == 0 {
			continue // the model has no such marker: nowhere to emit
		}
		sys, ok, err := w.libSystems(ctx, gm, key, s)
		if err != nil {
			return IdleEffect{}, false, err
		}
		if ok {
			e.Systems = append(e.Systems, sys...)
		}
	}
	withEffectScale(e.Systems, fx)
	return e, len(e.Systems) > 0, nil
}

// libSystems builds a system's entries (their vectors in GLB axes), ONE PER EMITTER, and writes its
// particle's files. A system's emitters each spawn the same particle under their own shape, rate and
// properties (the Library reads them all; effect e6097de3's particle 33a9f8cd has two): the view draws
// one emitter per entry, so a system of n emitters is n entries sharing its place, event and look.
// ok is false when the Library does not lay out the particle's shader, or the system has no emitter.
func (w effectWriter) libSystems(ctx context.Context, gm *library.Game, effect string, s library.ParticleSystem) ([]IdleSystem, bool, error) {
	if len(s.Emitters) == 0 {
		return nil, false, nil
	}
	// A carrier (carrierSystem) draws nothing of its own, so its look is neither read nor written:
	// its entry keeps an empty render and the view simulates it for its children alone.
	if carrierSystem(s) {
		return w.libEntries(s, IdleRender{}), true, nil
	}
	look, err := gm.ParticleLook(s.Particle)
	if err != nil {
		slog.WarnContext(ctx, "shot effect system left out (library look)", "effect", effect,
			"particle", fmt.Sprintf("%08x", s.Particle), "err", err)
		return nil, false, nil
	}
	r, err := w.libRender(gm, look)
	if errors.Is(err, himap.ErrFormatBitmap) {
		// One texture in a pixel format the writer does not convert leaves this system out, never the
		// effect: returned, it dropped every system of the S7's firing effect cf6e9c21 (bitmap
		// e3990ba9, format 2) and of 0000d526, 0000b0fc, f705ecc1 and f91d9f6a (00426056/00426057),
		// which then drew their lights alone.
		slog.WarnContext(ctx, "shot effect system left out (texture format)", "effect", effect,
			"particle", fmt.Sprintf("%08x", s.Particle), "err", err)
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return w.libEntries(s, r), true, nil
}

// systemDontRender is effect system flags bit 7, "don't render system": the game creates and
// simulates the system and never draws its own particles (infinite-library
// effect-system-flags.md, CONFIRMED from the per-frame draw collection).
const systemDontRender = 1 << 7

// carrierSystem: s is flagged "don't render system" and an emitter of it names child effects. Its
// particles carry those effects; that the children still spawn under the flag is INFERRED (the
// update job never reads the bit; the child-spawn code is not located).
func carrierSystem(s library.ParticleSystem) bool {
	if s.Flags&systemDontRender == 0 {
		return false
	}
	for _, em := range s.Emitters {
		if len(em.Effects) > 0 {
			return true
		}
	}
	return false
}

// effectIDs writes effect ids as 8 hex digits (nil for none).
func effectIDs(ids []uint32) []string {
	var out []string
	for _, id := range ids {
		out = append(out, fmt.Sprintf("%08x", id))
	}
	return out
}

// libEntries builds a system's entries, one per emitter (libSystems), all with the render r.
func (w effectWriter) libEntries(s library.ParticleSystem, r IdleRender) []IdleSystem {
	out := make([]IdleSystem, 0, len(s.Emitters))
	for _, em := range s.Emitters {
		emitter := IdleEmitter{
			Flags: em.Flags, Appearance: em.Appearance, ParticleFlags: em.ParticleFlags, Shape: em.Shape,
			AxisScale:           [3]float32{em.AxisScale[0], em.AxisScale[2], em.AxisScale[1]},
			Direction:           gltf32(em.Direction),
			StartingInterpolant: gltf32(em.Interpolant),
			Billboard:           em.Billboard, Properties: particleFunctions(em.Properties),
			RelativeAngles: relativeAnglesOf(em.RelativeAngles), ParticleCenterOffset: em.CenterOffset,
			AngleFadeRange: em.AngleFadeRange, AngleFadeCutoff: em.AngleFadeCutoff,
			Effects: effectIDs(em.Effects),
		}
		emitterMotion(&emitter, em)
		// Gravity, drag and rotational drag come from the emitter's own inline movement block
		// only, never from the pmov its template field (+0x3dc) names: the GPU update fills
		// slots 17-19 from the tag's gpu_property_block, which holds the emitter's own
		// parameters 0-2, and an empty block gives 0 (infinite-library effects-gaps.md
		// "Particle gravity" section 4; c18204c9 and 1e471031 have empty blocks).
		emitterMovement(&emitter, em.Movements)
		out = append(out, IdleSystem{
			Location: fmt.Sprintf("%08x", s.Location), Event: s.Event, EventFlags: s.EventFlags, EventDuration: s.EventDuration,
			CoordinateSystem: s.Coordinate, CameraMode: s.CameraMode, Flags: s.Flags, SizeScale: s.SizeScale,
			Particle:    fmt.Sprintf("%08x", s.Particle),
			Emitter:     emitter,
			Render:      r,
			CameraRange: s.CameraRange,
			Priority:    s.Priority, GameMode: s.GameMode, Accessibility: s.Accessibility,
			BoundRadius: s.BoundRadius, CameraOffset: s.CameraOffset,
			NearFade: fadeOf(s.NearFade), FarFade: fadeOf(s.FarFade),
		})
	}
	return out
}

// emitterMotion copies the Library emitter's motion fields into the entry, its vectors in GLB axes
// (IdleEmitter: an ending interpolant equal to the starting one and an all-zero self-acceleration
// are left out, so an emitter without motion writes the same entry as before).
func emitterMotion(out *IdleEmitter, em library.ParticleEmitter) {
	out.EmitterFlags = em.EmitterFlags
	out.TintOverrideMode, out.Tint2OverrideMode = em.TintOverrideMode, em.Tint2OverrideMode
	if em.InterpolantEnd != em.Interpolant {
		end := gltf32(em.InterpolantEnd)
		out.EndingInterpolant = &end
	}
	if em.AccelerationStart != ([3]float32{}) || em.AccelerationEnd != ([3]float32{}) {
		start, end := gltf32(em.AccelerationStart), gltf32(em.AccelerationEnd)
		out.AccelerationStart, out.AccelerationEnd = &start, &end
	}
}

// emitterMovement copies the emitter's own physics movement's gravity, drag and rotational drag
// (parameters 0, 1, 2 of its inline movement block, the GPU update's slots 17, 18, 19) into the
// entry (IdleEmitter.MovementGravity, MovementDrag, MovementRotationalDrag). Each parameter stands
// alone: a block holding gravity without drag still gives its gravity. An absent parameter, an
// empty block and a constant 0 are left out (the game's slot is 0). The named pmov template is
// never read for these.
func emitterMovement(out *IdleEmitter, moves []library.Movement) {
	g, d, r, _ := library.PhysicsTerms(moves)
	pick := func(f *library.MappingFunction) *himap.FonctionParticule {
		if f == nil || f.Type == mappingConstant && f.Min == 0 && (!f.Ranged || f.Max == 0) && f.Modifier == 0 {
			return nil
		}
		v := particleFunctions(map[string]library.MappingFunction{"m": *f})["m"]
		return &v
	}
	out.MovementGravity, out.MovementDrag, out.MovementRotationalDrag = pick(g), pick(d), pick(r)
}

// libRender writes a look's textures and mesh and returns its entry.
func (w effectWriter) libRender(gm *library.Game, l *library.ParticleLook) (IdleRender, error) {
	out := IdleRender{Appearance: l.Appearance, BlendMode: l.Blend, Shader: fmt.Sprintf("%08x", l.Shader),
		Program: string(l.Program), Constants: l.Constants, CenterOffset: l.CenterOffset, SpriteRect: spriteRectOf(l.SpriteRect)}
	for _, t := range l.Textures {
		file, layers, mono, err := w.texture(t.Bitmap)
		if err != nil {
			return IdleRender{}, err
		}
		srgb, signed, err := w.a.EspaceBitmap(t.Bitmap)
		if err != nil {
			return IdleRender{}, err
		}
		out.Textures = append(out.Textures, IdleTexture{Name: t.Name, File: file, Layers: layers, SRGB: srgb, Signed: signed, Mono: mono})
	}
	if l.Model != 0 {
		file, err := w.libModel(gm, l.Model)
		if err != nil {
			return IdleRender{}, err
		}
		out.Model = file
	}
	return out, nil
}

// libModel writes the Library's particle mesh `id` as fx-<id>.bin, in the records model() writes
// (x, y, z, u, v little-endian float32, GLB axes, three per triangle).
func (w effectWriter) libModel(gm *library.Game, id uint32) (string, error) {
	file := effectModelFile(id)
	if w.written[file] {
		return file, nil
	}
	m, err := gm.ParticleMesh(id)
	if err != nil {
		return "", err
	}
	buf := make([]byte, 0, len(m.Positions)*5*4)
	put := func(v float32) { buf = binary.LittleEndian.AppendUint32(buf, math.Float32bits(v)) }
	for k, p := range m.Positions {
		put(float32(p[0]))
		put(float32(p[2]))
		put(float32(-p[1]) + 0)
		put(m.UV[k][0])
		put(m.UV[k][1])
	}
	if err := w.write(file, buf); err != nil {
		return "", err
	}
	return file, nil
}

// particleFunctions turns the Library's mapping functions into himap's, the type the entries carry,
// field by field (the two name a periodic wave's fields differently in JSON: the view reads himap's
// `onde` and `frequence`).
// cameraCurveOf is an effect's camera distance curve in the type the entries carry; nil when the
// Library read none.
func cameraCurveOf(c *library.MappingFunction) *himap.FonctionParticule {
	if c == nil {
		return nil
	}
	f := particleFunctions(map[string]library.MappingFunction{"c": *c})["c"]
	return &f
}

func particleFunctions(in map[string]library.MappingFunction) map[string]himap.FonctionParticule {
	out := make(map[string]himap.FonctionParticule, len(in))
	for name, f := range in {
		g := himap.FonctionParticule{Input: f.Input, RangeInput: f.RangeInput, Modifier: f.Modifier, ModifierInput: f.ModifierInput,
			Type: f.Type, Ranged: f.Ranged, Min: f.Min, Max: f.Max, Color: f.Color, Colors: f.Colors}
		for _, c := range f.Curves {
			var segs []himap.SegmentCourbe
			for _, s := range c {
				segs = append(segs, himap.SegmentCourbe{End: s.End, Coefs: s.Coefs, Start: s.Start, Width: s.Width, Exponent: s.Exponent})
			}
			g.Curves = append(g.Curves, segs)
		}
		for _, w := range f.Periodic {
			g.Periodic = append(g.Periodic, himap.Periodique{Onde: w.Wave, Frequence: w.Frequency, Phase: w.Phase, Min: w.Min, Max: w.Max})
		}
		out[name] = g
	}
	return out
}
