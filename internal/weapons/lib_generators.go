// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// lib_generators.go — the GPU particle generators of a shot effect (onyx: the Library's effect
// generator readers, third_party/map-images/library beam.go and generator_particles.go, ported
// from infinite-library 795d7b6), written next to the effect's particle systems.
//
// An effect event's part may name an effect generator (`efge`) instead of a particle system. A
// generator whose shader is the engine's GPU particle template (library.GeneratorParticles) is a
// particle generator: the game runs it as compute programs, the view runs the same steps on the
// CPU (web particleGenerators3d.ts). Only that kind is written: the beam and shield kinds are left
// out (logged), as is a generator whose base map cannot be written. The template's fields are the
// Library's (ints, floats, GPU properties, function records and color table, found at the byte
// offsets the shader declares); its textures are written as the systems' are (effectWriter.texture).
package weapons

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// GeneratorEntry is one particle generator of an effect: the event whose part names it, that
// event's delay and duration bounds (seconds), the generator's blend mode and max lifetime, and
// its template material.
type GeneratorEntry struct {
	Kind     string `json:"kind"`
	Location string `json:"location,omitempty"`
	// SecondaryLocation: a beam part's second point (effe part +0x04, "secondary location (beams)").
	SecondaryLocation string              `json:"secondaryLocation,omitempty"`
	Camera            int                 `json:"camera"`
	Event             int                 `json:"event"`
	Delay             [2]float32          `json:"delay"`
	Duration          [2]float32          `json:"duration"`
	Name              string              `json:"name"`
	Shader            string              `json:"shader"`
	Blend             int                 `json:"blend"`
	MaxLifetime       float32             `json:"maxLifetime"`
	Particles         *GeneratorParticles `json:"particles,omitempty"`
	Trail             *GeneratorTrail     `json:"trail,omitempty"`
	Beam              *GeneratorBeam      `json:"beam,omitempty"`
	Contrail          *GeneratorContrail  `json:"contrail,omitempty"`
	Lit               *GeneratorLit       `json:"lit,omitempty"`
	// Volume is a light volume generator (Kind GeneratorVolume, light_volume.go), written for placed
	// Forge object effects only (forgeLightVolumes).
	Volume *LightVolume `json:"volume,omitempty"`
	// PartOffset and PartOrientation are the generator part's relative offset (+0x68, GLB axes) and
	// relative orientation (+0x74, yaw, pitch, roll in radians, Halo's object convention, as an
	// emitter's relativeAngles), absent when zero: the generator's frame is its location's, moved by
	// the offset and turned by the orientation. The Oddball skull's sparks efge 6182862e sit 0.02
	// forward and pitched pi/2, so they rise out of the skull (infinite-library
	// oddball-effect-chain.md 3.2; written by the idle effects, fix/oddball-fx).
	PartOffset      *[3]float32 `json:"partOffset,omitempty"`
	PartOrientation *[3]float32 `json:"partOrientation,omitempty"`
}

// partFrameOf is a part's relative offset (GLB axes: Halo x, z, -y) and orientation (Halo Euler
// triple), each nil when zero.
func partFrameOf(p library.EffectPart) (*[3]float32, *[3]float32) {
	var off, rot *[3]float32
	if p.Offset != ([3]float32{}) {
		o := [3]float32{p.Offset[0], p.Offset[2], -p.Offset[1]}
		off = &o
	}
	if p.Orientation != ([3]float32{}) {
		r := p.Orientation
		rot = &r
	}
	return off, rot
}

// GeneratorVolume is the light volume generator kind (shader e11fafc2's family: the beam drawn as
// camera-facing profiles, light_volume.go).
const GeneratorVolume = "volume"

// GeneratorLit is a lit particle generator's material (library.LitParticleMaterial, shader
// f45bd0ca: the Dynamo's blast chunks, efge dd02e9b2; infinite-library
// docs/research/lit-generators.md), its max instance count (efge generator +0x11c) and its written
// textures by role (baseMap, alphaMap, normalMap). The vector field (vecFieldMap, a float texture
// the update reads as a flat array) and the reflection map are not written: the view does not draw
// them yet (Unwritten).
type GeneratorLit struct {
	*library.LitParticleMaterial
	MaxInstances int                    `json:"maxInstances"`
	Textures     map[string]IdleTexture `json:"textures"`
	Unwritten    map[string]string      `json:"unwritten,omitempty"`
}

// litWritten are the lit particle textures the export writes, by role.
var litWritten = map[string]bool{"baseMap": true, "alphaMap": true, "normalMap": true}

// GeneratorContrail is a contrail generator's material (library.ContrailMaterial, shader c521017d:
// the Frag and Plasma grenade flight trails; infinite-library docs/research/contrail-generator.md)
// and its written textures by role (baseMap, alphaMap).
type GeneratorContrail struct {
	*library.ContrailMaterial
	Textures map[string]IdleTexture `json:"textures"`
}

// GeneratorBeam is a beam generator's material (library.BeamMaterial: the $Globals fields its
// shader declares, its GPU and color properties, function records and color table), its
// generator-level max instance count (efge generator +0x11c), and its written textures by role
// (baseMap, paletteMap, alphaMap).
type GeneratorBeam struct {
	*library.BeamMaterial
	MaxInstances int                    `json:"maxInstances"`
	Textures     map[string]IdleTexture `json:"textures"`
}

type GeneratorTrail struct {
	*library.TrailMaterial
	Textures map[string]IdleTexture `json:"textures"`
}

// GeneratorParticles is a particle generator's template material (library.ParticleGenerator) and
// its written textures by role (baseMap, alphaMap, paletteMap).
type GeneratorParticles struct {
	*library.ParticleGenerator
	Textures map[string]IdleTexture `json:"textures"`
}

// generatorShaders caches each generator shader's kind and declared parameters for one build.
type generatorShaders map[uint32]struct {
	kind     string
	declared map[uint32]int
	err      error
}

// libGenerators reads the particle generators of effect `effect`'s generator parts and writes
// their textures; a generator of another kind, or one that cannot be read, is left out (logged).
func (w effectWriter) libGenerators(ctx context.Context, gm *library.Game, shaders generatorShaders, effect uint32, parts []library.EffectPart) ([]GeneratorEntry, error) {
	return w.libGeneratorKinds(ctx, gm, shaders, effect, parts, false)
}

// libGeneratorKinds is libGenerators, with the beam-kind generators too when `beams` (the shot
// effects' table only: the Quantum Translocator's tether 1b533148 is the one the view draws, from
// its two points; infinite-library docs/research/translocator.md).
func (w effectWriter) libGeneratorKinds(ctx context.Context, gm *library.Game, shaders generatorShaders, effect uint32, parts []library.EffectPart, beams bool) ([]GeneratorEntry, error) {
	var out []GeneratorEntry
	key := fmt.Sprintf("%08x", effect)
	for _, p := range parts {
		if p.Group != "efge" {
			continue
		}
		bs, err := gm.BeamSystem(p.ID)
		if err != nil {
			slog.WarnContext(ctx, "effect generator unreadable", "effect", key, "generator", fmt.Sprintf("%08x", p.ID), "err", err)
			continue
		}
		for k, g := range bs.Generators {
			sh, ok := shaders[g.Shader]
			if !ok {
				sh.kind, sh.declared, sh.err = gm.ShaderGeneratorKind(g.Shader)
				shaders[g.Shader] = sh
			}
			if beams && sh.err == nil && sh.kind == library.GeneratorBeam {
				entry, ok, err := w.libBeam(ctx, gm, p, g, key)
				if err != nil {
					return nil, err
				}
				if ok {
					out = append(out, entry)
				}
				continue
			}
			if sh.err == nil && sh.kind == library.GeneratorLitParticles {
				entry, ok, err := w.libLit(ctx, p, g, sh.declared, key)
				if err != nil {
					return nil, err
				}
				if ok {
					out = append(out, entry)
				}
				continue
			}
			if sh.err == nil && sh.kind == library.GeneratorContrail {
				entry, ok, err := w.libContrail(ctx, p, g, sh.declared, key)
				if err != nil {
					return nil, err
				}
				if ok {
					out = append(out, entry)
				}
				continue
			}
			if sh.err != nil || (sh.kind != library.GeneratorParticles && sh.kind != library.GeneratorTrail) {
				slog.DebugContext(ctx, "effect generator not a particle generator", "effect", key,
					"generator", fmt.Sprintf("%08x/%d", p.ID, k), "kind", sh.kind, "err", sh.err)
				continue
			}
			entry := GeneratorEntry{Kind: sh.kind, Event: p.Event, Delay: p.Delay, Duration: p.Duration,
				Name: fmt.Sprintf("%08x", g.Name), Shader: fmt.Sprintf("%08x", g.Shader), Blend: g.AlphaBlend,
				MaxLifetime: g.MaxLifetime, Camera: p.CameraMode}
			if p.Location != 0 {
				entry.Location = fmt.Sprintf("%08x", p.Location)
			}
			entry.PartOffset, entry.PartOrientation = partFrameOf(p)
			if sh.kind == library.GeneratorTrail {
				tm, err := library.ReadTrailMaterial(g, sh.declared)
				if err == nil {
					for _, field := range []string{"allowStationaryEmission", "releaseRootSegment", "inheritEmitterUp", "trailPrimitiveShape"} {
						if tm.Ints[field] != 0 {
							err = fmt.Errorf("trail %s %d not drawn", field, tm.Ints[field])
							break
						}
					}
				}
				if err != nil {
					slog.WarnContext(ctx, "trail generator not drawn", "effect", key, "err", err)
					continue
				}
				if tm.Textures["baseMap"] == 0 {
					slog.WarnContext(ctx, "trail generator without a base map", "effect", key)
					continue
				}
				textures, err := w.generatorTextures(tm.Textures)
				if err != nil {
					return nil, err
				}
				entry.Trail = &GeneratorTrail{TrailMaterial: tm, Textures: textures}
				out = append(out, entry)
				continue
			}
			pg, err := library.ReadParticleGenerator(g, sh.declared)
			if err != nil {
				slog.WarnContext(ctx, "particle generator unreadable", "effect", key, "generator", fmt.Sprintf("%08x/%d", p.ID, k), "err", err)
				continue
			}
			if pg.Textures["baseMap"] == 0 {
				slog.WarnContext(ctx, "particle generator without a base map", "effect", key, "generator", fmt.Sprintf("%08x/%d", p.ID, k))
				continue
			}
			textures, err := w.generatorTextures(pg.Textures)
			if err != nil {
				return nil, err
			}
			entry.Particles = &GeneratorParticles{ParticleGenerator: pg, Textures: textures}
			out = append(out, entry)
		}
	}
	return out, nil
}

// libBeam reads beam generator g of part p (effect `key`) as a GeneratorEntry with its material
// (library.BeamMaterialOf) and textures; ok is false (logged) when it cannot be read or has no base
// map. The palette is written when the shader declares one (db4e7b09's pixel program 6a8e48e0
// samples it; the translocator tether's shaders 77cd5bb3 and 5c165802 declare none).
func (w effectWriter) libBeam(ctx context.Context, gm *library.Game, p library.EffectPart, g library.BeamGenerator, key string) (GeneratorEntry, bool, error) {
	bm, err := gm.BeamMaterialOf(g)
	if err != nil {
		slog.WarnContext(ctx, "beam generator unreadable", "effect", key, "generator", fmt.Sprintf("%08x/%08x", p.ID, g.Name), "err", err)
		return GeneratorEntry{}, false, nil
	}
	if bm.Textures["baseMap"] == 0 {
		slog.WarnContext(ctx, "beam generator without a base map", "effect", key, "generator", fmt.Sprintf("%08x/%08x", p.ID, g.Name))
		return GeneratorEntry{}, false, nil
	}
	textures, err := w.generatorTextures(bm.Textures)
	if err != nil {
		return GeneratorEntry{}, false, err
	}
	entry := GeneratorEntry{Kind: library.GeneratorBeam, Event: p.Event, Delay: p.Delay, Duration: p.Duration,
		Name: fmt.Sprintf("%08x", g.Name), Shader: fmt.Sprintf("%08x", g.Shader), Blend: g.AlphaBlend,
		MaxLifetime: g.MaxLifetime, Camera: p.CameraMode,
		Beam: &GeneratorBeam{BeamMaterial: bm, MaxInstances: g.MaxInstances, Textures: textures}}
	if p.Location != 0 {
		entry.Location = fmt.Sprintf("%08x", p.Location)
	}
	if p.SecondaryLocation != 0 {
		entry.SecondaryLocation = fmt.Sprintf("%08x", p.SecondaryLocation)
	}
	return entry, true, nil
}

// libLit reads lit particle generator g of part p (effect `key`) as a GeneratorEntry with its
// material (library.ReadLitParticleMaterial) and textures; ok is false (logged) when it cannot be
// read or has no base map.
func (w effectWriter) libLit(ctx context.Context, p library.EffectPart, g library.BeamGenerator, declared map[uint32]int, key string) (GeneratorEntry, bool, error) {
	lm, err := library.ReadLitParticleMaterial(g, declared)
	if err != nil {
		slog.WarnContext(ctx, "lit particle generator not drawn", "effect", key, "generator", fmt.Sprintf("%08x/%08x", p.ID, g.Name), "err", err)
		return GeneratorEntry{}, false, nil
	}
	if lm.Textures["baseMap"] == 0 {
		slog.WarnContext(ctx, "lit particle generator without a base map", "effect", key, "generator", fmt.Sprintf("%08x/%08x", p.ID, g.Name))
		return GeneratorEntry{}, false, nil
	}
	written, unwritten := map[string]uint32{}, map[string]string{}
	for role, id := range lm.Textures {
		if litWritten[role] {
			written[role] = id
		} else if id != 0 {
			unwritten[role] = fmt.Sprintf("%08x", id)
		}
	}
	textures, err := w.generatorTextures(written)
	if err != nil {
		return GeneratorEntry{}, false, err
	}
	entry := GeneratorEntry{Kind: library.GeneratorLitParticles, Event: p.Event, Delay: p.Delay, Duration: p.Duration,
		Name: fmt.Sprintf("%08x", g.Name), Shader: fmt.Sprintf("%08x", g.Shader), Blend: g.AlphaBlend,
		MaxLifetime: g.MaxLifetime, Camera: p.CameraMode,
		Lit: &GeneratorLit{LitParticleMaterial: lm, MaxInstances: g.MaxInstances, Textures: textures, Unwritten: unwritten}}
	if p.Location != 0 {
		entry.Location = fmt.Sprintf("%08x", p.Location)
	}
	return entry, true, nil
}

// libContrail reads contrail generator g of part p (effect `key`) as a GeneratorEntry with its
// material (library.ReadContrailMaterial) and textures; ok is false (logged) when it cannot be read
// or has no base map.
func (w effectWriter) libContrail(ctx context.Context, p library.EffectPart, g library.BeamGenerator, declared map[uint32]int, key string) (GeneratorEntry, bool, error) {
	cm, err := library.ReadContrailMaterial(g, declared)
	if err != nil {
		slog.WarnContext(ctx, "contrail generator not drawn", "effect", key, "generator", fmt.Sprintf("%08x/%08x", p.ID, g.Name), "err", err)
		return GeneratorEntry{}, false, nil
	}
	if cm.Textures["baseMap"] == 0 {
		slog.WarnContext(ctx, "contrail generator without a base map", "effect", key, "generator", fmt.Sprintf("%08x/%08x", p.ID, g.Name))
		return GeneratorEntry{}, false, nil
	}
	textures, err := w.generatorTextures(cm.Textures)
	if err != nil {
		return GeneratorEntry{}, false, err
	}
	entry := GeneratorEntry{Kind: library.GeneratorContrail, Event: p.Event, Delay: p.Delay, Duration: p.Duration,
		Name: fmt.Sprintf("%08x", g.Name), Shader: fmt.Sprintf("%08x", g.Shader), Blend: g.AlphaBlend,
		MaxLifetime: g.MaxLifetime, Camera: p.CameraMode,
		Contrail: &GeneratorContrail{ContrailMaterial: cm, Textures: textures}}
	if p.Location != 0 {
		entry.Location = fmt.Sprintf("%08x", p.Location)
	}
	return entry, true, nil
}

func (w effectWriter) generatorTextures(in map[string]uint32) (map[string]IdleTexture, error) {
	textures := map[string]IdleTexture{}
	for role, t := range in {
		if t == 0 {
			continue
		}
		file, layers, mono, err := w.texture(t)
		if err != nil {
			return nil, err
		}
		srgb, signed, err := w.a.EspaceBitmap(t)
		if err != nil {
			return nil, err
		}
		textures[role] = IdleTexture{Name: role, File: file, Layers: layers, SRGB: srgb, Signed: signed, Mono: mono}
	}
	return textures, nil
}
