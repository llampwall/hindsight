// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponIdleEffects3dModel.ts — THE PARTICLE EFFECTS A HELD WEAPON CARRIES (the Shock Rifle's
 * electricity around its barrel housing), as the weapon library index describes them
 * (`idle_effects`, written by the server from each weapon's tags: `internal/weapons/idle_effects.go`,
 * `himap/effet_arme.go`). This file is the data and the simulation, without three's renderer.
 *
 * WHAT THE INDEX GIVES, READ FROM THE GAME: per weapon, the effect's systems, each emitted at a marker
 * of the weapon's model, in the marker's frame; per system its camera mode (first person only, third
 * person only), its event's duration and flags, the emitter (shape, axis scale, direction, billboard)
 * and its properties as mapping functions of the engine's inputs (particle age, effect A and B
 * scales, per-particle randoms), and how the particle draws (textures, shader constants, mesh). The
 * effect is gated by the weapon's own functions: on the Shock Rifle `fx_ready` = `ready`, off while
 * `fx_reloading` (1 - `is_reloading`) is 0, itself off while `fx_ammo` is 0.
 *
 * WHAT THIS FILE INFERS, NOT READ (each named where it is used): the event loops for as long as the
 * effect is on (an attached effect plays again when its events end); a cylinder emitter spreads its
 * particles along its axis over the axis scale's first component from the location (its radius is
 * the emission radius, 0 here); rotations are in turns (0..1 a full turn); a sprite's quad is twice
 * its size on a side (the team banner's measured rule, flagBanner3d); an input the plugin enum does
 * not name (21..24) is a per-particle random of its own; a mesh particle scales by its size; the
 * vertex color is tint x tint2 x the intensity as the game declares it (`emissionLevel`).
 *
 * NOT APPLIED: the emitters' per-particle alpha black and white points (the two decoded particle
 * shaders read only their constant ones, off here: ALPHA_BLACK_WHITE_POINT 0; the GPU simulation
 * that might fold them in is not in the tags), the shaders' depth fade (1 cm soft edges) except the
 * plasma's (7094f70e, into its threshold: particleDraw3d PLASMA_DEPTH_FADE), the camera-distance
 * input (no property of these effects reads it).
 *
 * DETERMINISM: everything is a function of the match time and a player seed (`unitHash`): the same
 * frame always draws the same particles.
 */
import { periodicWave } from './glowAnimation3d'
import { emissionLevel } from './lighting'
import { periodicWave as gamePeriodicWave, type GeneratorEntry } from './particleGenerators3d'
import type { ShotLight } from './shotLights3d'

/**
 * A piece of a multi-spline: the polynomial (highest degree first) up to `end`, in the input x, or,
 * for a piece of kind 10 (`width` above 0), in u = sign(t) |t|^exponent of its own
 * t = (x - start) / width (the exe's evaluator 0x140474172; `pieceInput`).
 */
export interface CurveSegment {
  end: number
  coefs: number[]
  start?: number
  width?: number
  exponent?: number
}

/** pieceInput: the variable piece `seg`'s polynomial is evaluated in at input x (see `CurveSegment`). */
export function pieceInput(seg: CurveSegment, x: number): number {
  const w = seg.width ?? 0
  if (!(w > 0)) return x
  const t = (x - (seg.start ?? 0)) / w
  return Math.sign(t) * Math.abs(t) ** (seg.exponent ?? 1)
}

/** hasLocalPieces: some piece of `curves` is of kind 10 (not a polynomial in the input itself). */
function hasLocalPieces(curves: readonly (readonly CurveSegment[])[]): boolean {
  return curves.some((c) => c.some((s) => (s.width ?? 0) > 0))
}

/** A periodic sub-function (`himap.Periodique`): wave(frequence x input + phase), brought into [min, max]. */
export interface PeriodicPart {
  onde: number
  frequence: number
  phase: number
  min: number
  max: number
}

/** An emitter property (`himap.FonctionParticule`). */
export interface ParticleFunction {
  input: number
  rangeInput: number
  modifier?: number
  modifierInput?: number
  type: number
  ranged?: boolean
  min: number
  max: number
  curves?: CurveSegment[][]
  /** A periodic function's sub-functions (type 3; two when ranged). */
  periodic?: PeriodicPart[]
  color?: [number, number, number]
  /**
   * A 2-to-4-color gradient's header colors, linear RGB, port list item 12 (`himap.FonctionParticule.Colors`,
   * ported from the Library's `effect_functions.go` `MappingFunction.Colors`, commit 6c721e1).
   * Evaluated by `colorPropertyAt` below, as the Library's own viewer does (`effects-model.js`
   * `colorPropertyAt`, lines 249-264: the sub-function's value in [0, 1] indexes along the stops,
   * linearly interpolated between the two it falls between).
   */
  colors?: [number, number, number][]
}

export interface IdleEmitter {
  flags: number
  appearance: number
  particleFlags: number
  shape: number
  axisScale: [number, number, number]
  direction: [number, number, number]
  startingInterpolant: [number, number, number]
  billboard: number
  properties: Record<string, ParticleFunction>
  /**
   * The relative direction's Euler triples A and B (yaw, pitch, roll, radians, Halo's object
   * convention, the placement's), emitter +0x11c and +0x128; absent when all six are 0. The engine
   * turns the emitter's frame by A blended toward B by the relativeDirection property's output
   * (`levelEffects3d` `emitterTurn`; infinite-library docs/research/levl-effect-matrix.md).
   */
  relativeAngles?: [[number, number, number], [number, number, number]]
  /**
   * The emitter's particle center offset (+0x194, cx, cy), from weapons schema 118: the engine
   * rebuilds a sprite rect's x, y from it (particleDraw3d `uploadedSpriteRect`). Absent from older
   * data and the level export, which keep the prt3's rect.
   */
  particleCenterOffset?: [number, number]
  /**
   * The emitter's "angle fade range" (+0xdc) and "angle fade cutoff" (+0xe0), DEGREES as the tag
   * stores them (weapons schema 132); absent when 0. With `APPEARANCE_EDGE_FADE` set they drive the
   * edge-on fade (particleDraw3d `edgeFadeOf`, vertex program 8b9fc04d L1461-L1484).
   */
  angleFadeRange?: number
  angleFadeCutoff?: number
  /**
   * The child effects (8 hex digits) the emitter's effect list names (+0xe4, weapons schema 135),
   * in record order: each particle the emitter spawns carries them (`carrierSystem`). Absent: none.
   */
  effects?: string[]
  /**
   * The motion fields an emitter read through the Library carries (internal/weapons/lib_effects.go
   * `emitterMotion`; infinite-library docs/research/particle-motion.md, 46731893), absent from older
   * data and himap's reader: Z-15's "emitter flags" (+0x78, `EMITTER_INSIDE_SHAPE`,
   * `EMITTER_OVERRIDE_DIRECTION`), the translational offset's ending interpolant (absent: equal to
   * `startingInterpolant`), and the self-acceleration's two interpolants (absent: no acceleration).
   * GLB axes.
   */
  emitterFlags?: number
  /**
   * The emitter's color override for its tint and tint 2 (+0x454, +0x47c; 0 None, 1 and 2 Color
   * Override 1 and 2, 3 Team Color, 4 DWS Sun Color), absent when 0 or from older data; emitter
   * flag `EMITTER_OVERRIDE_AS_TINT` multiplies instead of replacing (infinite-library
   * coverage-effe.md "tintOverrideMode/tint2OverrideMode resolved"). The team slot and the object's
   * Color Override 1 and 2 are resolved when the play gives them (`EffectInputs.teamColor`,
   * `colorOverrides`); DWS Sun Color, and a slot the play does not give, keep the authored tint.
   */
  tintOverrideMode?: number
  tint2OverrideMode?: number
  endingInterpolant?: [number, number, number]
  accelerationStart?: [number, number, number]
  accelerationEnd?: [number, number, number]
  /**
   * The physics movement's gravity, drag and rotational drag (parameters 0, 1 and 2 of the
   * emitter's own inline movement block, the GPU update's slots 17-19; never the `pmov` template it
   * names; internal/weapons/lib_effects.go `emitterMovement`), absent when 0 or from older data. Each step the game does
   * v.z -= dt gravity GRAVITY_SCALE, v *= 1 - dt drag, rotation rate *= 1 - dt rotationalDrag
   * (infinite-library effects-gaps.md "Particle gravity", CONFIRMED): `gravityOffset`,
   * `movementDrag`, `movementRotationalDrag`.
   */
  movementGravity?: ParticleFunction
  movementDrag?: ParticleFunction
  movementRotationalDrag?: ParticleFunction
}

export interface IdleTexture {
  name: string
  file: string
  layers: number
  /** Sampled through an sRGB view (the bitmap's curve): decoded to linear. */
  srgb: boolean
  /** A signed format, written (v + 1) / 2. */
  signed: boolean
  /** One channel (the game replicates it into R, G, B, A); written R=G=B=value, A=255. */
  mono?: boolean
  /** Shot tracers (schema 148): the pixel program's swizzle on the PNG, channel i = dot(rows[i], texel) + add[i]. */
  swizzle?: { rows: number[][]; add: number[] }
}

export interface IdleRender {
  appearance: number
  blendMode: number
  shader: string
  /**
   * The Library's program family of the shader (sprite, flow, mesh, heat, distortion, reflect), for
   * an effect read through the Library's readers (`lib_effects.go`); absent for himap's, which the
   * view knows by `shader` (`programOf`).
   */
  program?: string
  textures: IdleTexture[]
  constants: Record<string, number[]>
  model?: string
  /**
   * The quad/mesh's own drawn center, offset (x, y) from the particle's position in its own local
   * billboard plane (port list item 10, `internal/weapons/idle_effects.go` `IdleRender.CenterOffset`,
   * ported from the Library's `library.ParticleLook.CenterOffset`); absent for the 86.8% majority
   * whose value is {0, 0} and for every system read through himap. Applied in `particleDraw3d.ts`
   * `ParticlePools.write`, as the Library's own viewer applies it (`effects.js` `Pools.write`, the
   * `CenterOffset` block just before the per-mode basis scales `VX`/`VY`): a scalar pair along the
   * particle's own unit billboard basis, not a world-axes vector, so no axis swap applies.
   */
  centerOffset?: [number, number]
  /**
   * The sprite quad's corner rect in units of the particle's size: offset (x, y) and scale (z, w),
   * a corner at xy + zw * (0 or 1) (`internal/weapons/idle_effects.go` `IdleRender.SpriteRect`, the
   * prt3's runtime gpu_sprite_array, the vertex program's spriteOffsetAndScale). Absent for the
   * square (-1, -1, 2, 2), the default (`SPRITE_RECT_SQUARE`, `particleDraw3d.ts`); the equipment pad
   * line dd5be119 carries (-0.125, -1, 0.25, 2).
   */
  spriteRect?: [number, number, number, number]
}

export interface IdleSystem {
  location: string
  event: number
  eventFlags: number
  eventDuration: [number, number]
  coordinateSystem: number
  cameraMode: number
  flags: number
  sizeScale: number
  emitter: IdleEmitter
  render: IdleRender
  particle: string
  /** Its own camera range (system flags bit 23), replacing its effect's for the camera distance input. */
  cameraRange?: [number, number]
  /**
   * The system's near and far fades, {cutoff, range} in world units (the system record's +0x44/+0x48
   * and +0x50/+0x4c, Z-15 effe.xml order); absent when unset. The particle vertex program applies
   * them (particleDraw3d VERTEX, uNearFar).
   */
  nearFade?: [number, number]
  farFade?: [number, number]
  /**
   * effectScale: the effect's instance scale, effect +0x34 = the effe root's global size scale
   * (+0x3c) x the creation scale (`internal/weapons` IdleSystem.EffectScale); absent: 1. The vertex
   * program divides the near-fade depth by it and multiplies the camera offset shift by it
   * (`effectScaleOf`, infinite-library effect-placement-flags.md 7b/7c). Spike ab351e9c 0.5.
   */
  effectScale?: number
  /**
   * eventStart: seconds after its effect starts that this system's event starts (its event's delay
   * minimum, after the earlier events' delays and durations for a sequential level of detail; the
   * start the effect's cheap lights take, internal/weapons `eventStarts`, schema 102). One-shot plays
   * (`simulateOnce`) start the system then; absent: 0.
   */
  eventStart?: number
  /**
   * cameraOffset: world units the particle vertex program moves each particle's center along the
   * direction from the camera to it, scaled by the system's size scale (`cameraOffsetShift`): negative
   * toward the camera (cbParticleCachedConstants +20, e49f1516 vertex 8b9fc04d lines 875-899).
   * Absent: 0.
   */
  cameraOffset?: number
}

export interface IdleFunction {
  import: string
  default: number
  export: string
  turnOffWith?: string
  invert?: boolean
  /** The function's mapping of its import (its tag's `default function`); absent: the identity 0..1. */
  mapping?: ParticleFunction
}

export interface IdleEffect {
  effect: string
  marker?: string
  generators?: GeneratorEntry[]
  variants?: string[]
  drawnVariant?: string
  scaleA: string
  scaleB: string
  functions: IdleFunction[]
  /** Per location, the marker instances on the third-person model (model space, GLB axes). */
  markers: Record<string, [number, number, number][]>
  /** Their rotations, same order (quaternions x, y, z, w, GLB axes); absent in an older library: none. */
  markerRotations?: Record<string, [number, number, number, number][]>
  /**
   * The animation functions the weapon's own reload animations set, by name (read from its graph:
   * the Heatwave's and the Cindershot's `animation_event_function_variant_switch`, 1 over every frame).
   */
  reloadFunctions?: Record<string, number>
  /** The rounds the weapon's magazine holds loaded (its tag's `rounds loaded maximum`); absent in an older library. */
  magazine?: number
  /**
   * The camera distance (world units) from the attachment marker at which the effect's level of
   * detail is non-rendering, so it draws nothing in third person (`internal/weapons` IdleEffect
   * LodCutoff, schema 116): 30 on both Oddball effects. Absent: always drawn. The levels between
   * (the Oddball's 15 to 30 set) are not read; the first level draws there.
   */
  lodCutoff?: number
  systems: IdleSystem[]
  /**
   * The effect's cheap lights (`gldf` parts, internal/weapons idle_effects.go `IdleEffect.Lights`, read
   * as a shot effect's): at their location marker, else the attachment's (`marker`). The Shock Rifle's
   * blue housing glow (1e471031: c789d886 first person, 0876765a third person). Absent in an older library.
   */
  lights?: ShotLight[]
  /**
   * The effect's lens flare parts (internal/weapons idle_effects.go `IdleEffect.Flares`, gadget
   * effects only, schema 94): each at its location marker, else the attachment's (`marker`), in its
   * part's camera mode; the rest of the entry is the served flare `padGlow3d.parsePadFlare` reads.
   * Absent in an older library.
   */
  flares?: IdleFlareEntry[]
  /**
   * A trigger's charging effect (internal/weapons idle_effects.go `chargingEffects`, schema 104: the
   * Plasma Pistol's 3515e05a, force looping), not an attachment: on only while its holder holds a
   * charge (`WeaponFxState.charging`, the film's `heldCharges`), at scale A and B 1. `chargeTime`:
   * the trigger's charging time, seconds. Absent in an older library.
   */
  charge?: boolean
  chargeTime?: number
}

/** One served lens flare part of an idle effect (Go `IdleFlare`): where it sits, its view, and the flare itself. */
export interface IdleFlareEntry {
  location?: string
  /** 1 first person only, 2 third person only, else both. */
  cameraMode?: number
  [field: string]: unknown
}

/** An unscoped attachment applies to every variant. */
export function idleEffectShown(effect: IdleEffect, variant = effect.drawnVariant): boolean {
  return !effect.variants?.length || (!!variant && effect.variants.includes(variant))
}

export type IdleEffectTable = Readonly<Record<string, readonly IdleEffect[]>>

/** Function types the index carries (`himap/effet_arme.go`). */
/**
 * PARTICLE_BW_POINT_SCALE and particleBWPoint: the particle update compute (shbc 87d4e118, lines
 * 3667-3682 and the store at 3771) writes a particle's alphaBlackPoint and alphaWhitePoint to its
 * buffer's +112 pair as saturate(value) x 0x3FEFFFEB (0.99999), CONFIRMED; the pixel programs read
 * that pair raw (c8fefad4 pixel 98683624 L1142-1168). A curve that dips below 0 (kill effect
 * 80fa893c system 0: black point min 0 max 0.5, -0.07 at mid life) is therefore 0 in the game; taken
 * raw, its remap lifted alpha 0 to about 0.06 over the whole quad, and at intensity 500 the
 * additive quads drew solid orange.
 */
export const PARTICLE_BW_POINT_SCALE = 0.99999
export function particleBWPoint(v: number): number {
  return Math.min(1, Math.max(0, v)) * PARTICLE_BW_POINT_SCALE
}

export const FN_IDENTITY = 0
export const FN_CONSTANT = 1
export const FN_PERIODIC = 3
export const FN_MULTI_SPLINE = 8

/** Engine inputs of a property (the community plugin's enum). */
export const IN_PARTICLE_AGE = 0
export const IN_SYSTEM_AGE = 1
export const IN_PARTICLE_RANDOM = 2
export const IN_SYSTEM_RANDOM = 3
export const IN_EMISSION_TIME = 10
export const IN_CAMERA_DISTANCE = 11
export const IN_GAME_TIME = 12
export const IN_SCALE_A = 13
export const IN_SCALE_B = 14
/** Input 18, particle velocity (infinite-library fn-input-enum.md, CONFIRMED there from Z-15 effe.xml). */
export const IN_PARTICLE_VELOCITY = 18

/** Camera modes of a system: drawn in which view. */
export const CAMERA_INDEPENDENT = 0
export const CAMERA_FIRST_PERSON = 1
export const CAMERA_THIRD_PERSON = 2

/**
 * Bits of an emitter's `appearance` (himap `EmetteurParticules.Appearance`; infinite-library
 * docs/research/effe-emitter-flags-decode.md, docs/research/appearance-bits-wired.md): a random
 * per-particle U/V mirror, a random per-particle starting rotation, intensity multiplying alpha
 * (not just the glow color), and a fade toward 0 as the billboard is viewed edge-on.
 */
export const APPEARANCE_RANDOM_MIRROR_U = 1 << 0
export const APPEARANCE_RANDOM_MIRROR_V = 1 << 1
export const APPEARANCE_RANDOM_ROTATION = 1 << 2
/**
 * Bit 3, "bitmap authored vertically": a starting rotation of 0.75 turn when bit 2 (random
 * rotation) is off (the particle spawner 0x14099e27c tests bit 2 at 0x14099e35e, then bit 3 at
 * 0x14099e368, and writes 0x3f400000 at 0x14099ea7d; infinite-library appearance-bits-wired.md,
 * CONFIRMED from the exe). The vertex program 8b9fc04d turns the quad by (starting rotation +
 * rotation) x 2 pi about the particle's axis, counterclockwise from Right toward Up as this
 * viewer's own turn (the Rodrigues matrix at e478aa64_8b9fc04d lines 813-840, applied to the
 * basis at 1168-1176), so at 0.75 turn the picture's up lies along Right: the travel direction
 * on a style 2 billboard (muzzle flames along the barrel).
 */
export const APPEARANCE_BITMAP_VERTICAL = 1 << 3
/** startingRotation is the turn (0..1) a particle starts at from its emitter's appearance bits 2 and 3; `rnd302` its own random draw. */
export function startingRotation(appearance: number, rnd302: () => number): number {
  if (appearance & APPEARANCE_RANDOM_ROTATION) return rnd302()
  return appearance & APPEARANCE_BITMAP_VERTICAL ? 0.75 : 0
}
export const APPEARANCE_INTENSITY_ALPHA = 1 << 4
export const APPEARANCE_EDGE_FADE = 1 << 5
/** Double-sided (no backface culling): the emitter's own bit 6 of `emitter.appearance`. */
export const APPEARANCE_DOUBLE_SIDED = 1 << 6
/**
 * The particle LOOK's (`prt3`, `render.appearance`, himap `RenduParticule.Appearance`) own
 * double-sided bit, bit 0 of its OWN bitfield (library.ParticleAppearanceDoubleSided) — a
 * different bitfield than the emitter's `APPEARANCE_DOUBLE_SIDED` above, OR'd with it
 * (infinite-library effects.js materialOf: `(em.doubleSided) || (particle.doubleSided)`).
 */
export const RENDER_APPEARANCE_DOUBLE_SIDED = 1 << 0

/**
 * System flags (plugin, +0x2c; Z-15 effe.xml "particle systems/flags", index alignment pinned by
 * bits 16, 19 and 23 already read under the same names): particles live forever (12); velocity
 * disabled (13); turned off in aimed-down-sight (16); particles hard killed when the event ends (19).
 * Live Fire's Grad Board 45fbed43 sets 12 and 13 (0x00483101) and stays in place on the screen.
 */
/**
 * System flags bit 10, "use world orientation": the emitter's 3x3 is a fixed world frame instead of
 * its location's (exe 5da518ec 0x1407f4cc1 sets emitter flag 0x20 from it; 0x14048e85c replaces the
 * frame; infinite-library levl-effect-matrix.md). Applied by `levelEffects3d` `emitterTurn`.
 */
export const SYSTEM_WORLD_ORIENTATION = 1 << 10
export const SYSTEM_LIVE_FOREVER = 1 << 12
export const SYSTEM_NO_VELOCITY = 1 << 13
export const SYSTEM_NO_ADS = 1 << 16
export const SYSTEM_KILLED_WITH_EVENT = 1 << 19
/**
 * System flags bit 7, "don't render system" (Z-15 effe.xml "particle systems/flags"). CONFIRMED from
 * the exe (infinite-library effect-system-flags.md section 1): its one reader is the per-frame draw
 * collection (0x14052c155), which returns before building the system's particle render objects;
 * system creation and the update job never read it, so the system is created and simulated and
 * only never drawn. 94 systems carry it (53 effects, 14 prt3, all GPU, one emitter each), and 89 of
 * them are CARRIERS: the emitter names a child effect each particle carries (the Spike's ab351e9c
 * event 2 system 0, prt3 c862e267, carries 187ef3ed, a trail generator d0470cae plus a sprite
 * system a3d0cb5c; that the children still spawn for a flagged system is INFERRED).
 */
export const SYSTEM_DONT_RENDER = 1 << 7

/**
 * renderedSystems: `systems` without the ones flagged "don't render system" (SYSTEM_DONT_RENDER),
 * the same array when none is. Applied where each effect index is parsed (shot and grenade effects,
 * level and Forge object effects, weapon idle effects, the Shroud's shell), so no pool, GPU
 * simulation or warm-up draw is ever made for them and every system index downstream is the kept one.
 * A flagged system whose emitter names child effects (`carrierSystem`) is not lost: `withRenderedSystems`
 * keeps it apart as a carrier.
 */
export function renderedSystems<T extends { flags?: number }>(systems: T[]): T[] {
  return systems.some((s) => ((s?.flags ?? 0) & SYSTEM_DONT_RENDER) !== 0)
    ? systems.filter((s) => ((s?.flags ?? 0) & SYSTEM_DONT_RENDER) === 0)
    : systems
}

/**
 * carrierSystem: `s` is flagged "don't render system" and its emitter names child effects (weapons
 * schema 135, `IdleEmitter.effects`): the game simulates its particles and draws only the effects
 * each particle carries. That the children still spawn under the flag is INFERRED (the update job
 * never reads the bit; the child-spawn code is not located; infinite-library effect-system-flags.md).
 */
export function carrierSystem(s: { flags?: number; emitter?: { effects?: readonly string[] } } | null | undefined): boolean {
  return !!s && ((s.flags ?? 0) & SYSTEM_DONT_RENDER) !== 0 && (s.emitter?.effects?.length ?? 0) > 0
}

/**
 * withRenderedSystems: effect `e` with its systems through `renderedSystems` (the same object when
 * none is dropped), and its carriers (`carrierSystem`) kept apart in `carriers`, out of `systems`:
 * no draw pool, program or warm-up draw is ever made for a carrier's own sprites, and only a path
 * that plays child effects (gameShotEffects3d `playCarried`) reads them. A flagged system without
 * children is dropped.
 */
export function withRenderedSystems<E extends { systems: { flags?: number }[] }>(e: E): E & { carriers?: E['systems'] } {
  const kept = renderedSystems(e.systems)
  if (kept === e.systems) return e
  const carriers = e.systems.filter((s) => carrierSystem(s as Parameters<typeof carrierSystem>[0]))
  return carriers.length > 0 ? { ...e, systems: kept, carriers } : { ...e, systems: kept }
}

/**
 * Emission shapes (Z-15's enum: 0 sprayer, 1 globe, 2 tube, 3 halo, 4 impact contour, 5 impact area,
 * 6 debris, 7 line, 8 custom points, 9 cube, 10 cylinder) whose routines are decoded (`shapeSpawn`).
 */
export const SHAPE_GLOBE = 1
/** Emission shape 2, Z-15's "tube": the exe's routine 0x14099f9a4, a circle in local YZ (`shapeSpawn`). */
const SHAPE_TUBE = 2
/**
 * Emission shape 6, Z-15's "debris": a globe's positions without its outward direction (`shapeSpawn`),
 * then, in a world-coordinate system, dropped onto the ground (`groundSnap`).
 * GPU systems spawn on the same CPU routine (the spawn compute d0c4797a only copies the records).
 */
export const SHAPE_DEBRIS = 6

/**
 * The ground snap of emission shape 6 (infinite-library coverage-billboard-type.md section 8,
 * CONFIRMED from the exe: 0x14063a428 -> 0x14063aa36 -> 0x1410b26c4, hit handler 0x1424a7edc). For a
 * world-coordinate system the spawner casts a ray straight down from DEBRIS_RAY_UP above the
 * particle's start to DEBRIS_RAY_DOWN below it; on a hit the particle starts DEBRIS_LIFT along the
 * surface normal from the hit point and, unless the emitter overrides the particle direction, moves
 * along the normal at its speed. On a miss its position and velocity are not stored (`0x14063aa5c`);
 * INFERRED (the reader of the record's flag is not read): it never draws.
 */
export const DEBRIS_RAY_UP = 1
export const DEBRIS_RAY_DOWN = 1
export const DEBRIS_LIFT = 0.005

/** A ground hit in the particles' frame (`GroundProbe`): the point and the surface's unit normal. */
export interface GroundHit {
  x: number
  y: number
  z: number
  nx: number
  ny: number
  nz: number
}

/**
 * GroundProbe: the map's ground for emission shape 6's snap (`EffectInputs.ground`). `down` casts the
 * game's ray from the point (x, y, z) of the particles' frame (GLB axes, the frame `Pools.write`
 * places them in): straight down in world axes, from DEBRIS_RAY_UP above it to DEBRIS_RAY_DOWN below
 * it. On a hit it writes the hit point and the surface's normal (facing up the ray), in the same
 * frame, into `out` and returns true; false on a miss.
 */
export interface GroundProbe {
  down(x: number, y: number, z: number, out: GroundHit): boolean
}

/**
 * The billboard styles whose particles never spawn at speed 0 (CONFIRMED, exe 0x14099e60b..0x14099e628:
 * a velocity property of exactly 0 is replaced by VELOCITY_FLOOR for styles 2, 3 and 9), so a
 * velocity-aligned quad (billboard 2: Right = normalize(v)) always has an axis.
 */
const VELOCITY_FLOOR_STYLES = new Set([2, 3, 9])
export const VELOCITY_FLOOR = 0.001

/** launchSpeed: the velocity property `v` of a particle under billboard style `billboard` as the spawner stores it (`VELOCITY_FLOOR_STYLES`). */
export function launchSpeed(v: number, billboard: number): number {
  return v === 0 && VELOCITY_FLOOR_STYLES.has(billboard) ? VELOCITY_FLOOR : v
}
const SHAPE_LINE = 7
const SHAPE_CYLINDER = 10
/**
 * Emission shape 9, a cube of half-size the emission radius, then times the axis scale (the exe's
 * particle initializer 0x14099e27c, routine 0x14099f218; infinite-library particle-motion.md §3).
 */
export const SHAPE_CUBE = 9

/**
 * Z-15's "emitter flags" (`IdleEmitter.emitterFlags`, +0x78): particles emitted inside the shape
 * (else on its surface), and the shape's own direction overridden by the emission direction
 * (particle-motion.md §3). With the override and an emission angle of 0 a particle starts along the
 * emission direction at its velocity. Without the override, the ring, line and cylinder take their
 * own direction (`shapeSpawn`); the other shapes' own directions are not decoded.
 */
export const EMITTER_INSIDE_SHAPE = 0x04
export const EMITTER_OVERRIDE_DIRECTION = 0x08

/** Bounds against a malformed entry. */
export const MAX_PER_SYSTEM = 64
const MAX_FUNCTION_DEPTH = 8
/**
 * How many loops back a looping system's particles are kept: as many as its longest lifespan
 * reaches (Live Fire's birds c370bea9 live 15-20 s over 1.65-2.32 s loops, its ef8c5a0d 20 s over
 * 1 s loops), bounded against a malformed entry.
 */
export const MAX_LOOKBACK_LOOPS = 64
/**
 * The most particles a system writes at once: its pool's capacity (particleDraw3d
 * `POOL_CAPACITY`, not imported: this file stays free of three). Past it the oldest are dropped.
 */
export const MAX_LIVE_PER_SYSTEM = 512
/** The time grid (seconds) a game-time emission rate is read on (simulateSystem). */
const RATE_STEP = 1 / 60

/**
 * parseIdleEffects reads the table out of an index document; null when the field is absent. An
 * object with no functions has `functions` null in the index (the CTF flag's nine effects, scaled
 * by the engine's constant `one`): read as none, not dropped.
 */
export function parseIdleEffects(doc: unknown): IdleEffectTable | null {
  const raw = (doc as { idle_effects?: unknown } | null)?.idle_effects
  if (!raw || typeof raw !== 'object') return null
  const out: Record<string, IdleEffect[]> = {}
  for (const [key, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue
    const effects = list.filter((e): e is IdleEffect => {
      const x = e as Partial<IdleEffect> | null
      return !!x && typeof x.scaleA === 'string' && Array.isArray(x.systems) && (Array.isArray(x.functions) || x.functions == null) && !!x.markers
    }).map((e) => withRenderedSystems(Array.isArray(e.functions) ? e : { ...e, functions: [] }))
    if (effects.length > 0) out[key] = effects
  }
  prepareCurveTables(out)
  return out
}

/** curveAt evaluates a multi-spline at x: the first piece whose end is at or past x. */
export function curveAt(segs: readonly CurveSegment[], x: number): number {
  let seg = segs[segs.length - 1]
  for (const s of segs) {
    if (x <= s.end) {
      seg = s
      break
    }
  }
  const u = pieceInput(seg, x)
  let v = 0
  for (const c of seg.coefs) v = v * u + c
  return v
}

/**
 * CURVE TABLES (2026-12-04, the prt3 CPU path's cost: 2.6 to 3.5 ms a busy frame on Aquarius): a
 * multi-spline is evaluated per particle per property per frame (`propertyAt`), each time finding its
 * piece and running its polynomial (and `pow` for a local piece). A table of the curve on [0, 1] at
 * CURVE_TABLE_STEPS + 1 even samples, read with linear interpolation, stands in for it on [0, 1] (the
 * particle age and random inputs); outside [0, 1] the curve is evaluated exactly.
 *
 * A table is kept only when it meets CURVE_TABLE_TOLERANCE of the curve's own span on [0, 1] (the
 * property's range is min + (max - min) x that span, so the error is under 1e-3 of the property's
 * range) at CURVE_TABLE_CHECKS points per step plus both sides of every piece's end and start. A
 * curve that misses it (a jump between pieces, a steep power piece, a non-finite value) keeps exact
 * evaluation (`curveTable` null). Tables are made at parse (`prepareCurveTables`), else on a curve's
 * first evaluation.
 */
export const CURVE_TABLE_STEPS = 256
export const CURVE_TABLE_TOLERANCE = 1e-3
const CURVE_TABLE_CHECKS = 8
/** A test switch: off, `propertyAt` evaluates every curve exactly (a reference to compare with). */
export const curveTables = { on: true }
const CURVE_TABLE = Symbol('curveTable')
type TabledCurve = readonly CurveSegment[] & { [CURVE_TABLE]?: Float64Array | null }

/** curveTable: the curve's table (made once), or null where it keeps exact evaluation. */
export function curveTable(segs: readonly CurveSegment[]): Float64Array | null {
  const t = segs as TabledCurve
  let table = t[CURVE_TABLE]
  if (table !== undefined) return table
  table = makeCurveTable(segs)
  if (Object.isExtensible(segs)) Object.defineProperty(segs, CURVE_TABLE, { value: table, enumerable: false })
  return table
}

function makeCurveTable(segs: readonly CurveSegment[]): Float64Array | null {
  if (segs.length === 0) return null
  const n = CURVE_TABLE_STEPS
  const table = new Float64Array(n + 1)
  let lo = Infinity, hi = -Infinity
  for (let s = 0; s <= n; s++) {
    const v = curveAt(segs, s / n)
    if (!Number.isFinite(v)) return null
    table[s] = v
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  const tolerance = CURVE_TABLE_TOLERANCE * (hi - lo)
  return curveTableError(segs, table) <= tolerance ? table : null
}

/** tableAt: the table's value at x in [0, 1] (linear between samples). */
function tableAt(table: Float64Array, x: number): number {
  const n = table.length - 1
  const p = x * n
  const s = Math.min(n - 1, Math.floor(p))
  const a = table[s]
  return a + (table[s + 1] - a) * (p - s)
}

/**
 * curveTableError: the largest |table - curve| over [0, 1] at CURVE_TABLE_CHECKS points a step and on
 * both sides of every piece's ends (where a jump would hide between samples); Infinity on a
 * non-finite value.
 */
export function curveTableError(segs: readonly CurveSegment[], table: Float64Array): number {
  const n = table.length - 1
  let worst = 0
  const check = (x: number) => {
    if (!(x >= 0 && x <= 1)) return
    const d = Math.abs(tableAt(table, x) - curveAt(segs, x))
    worst = Number.isFinite(d) ? Math.max(worst, d) : Infinity
  }
  for (let s = 0; s < n * CURVE_TABLE_CHECKS; s++) check((s + 0.5) / (n * CURVE_TABLE_CHECKS))
  for (const seg of segs) {
    for (const x of [seg.end, seg.start ?? NaN]) {
      if (!Number.isFinite(x)) continue
      check(x)
      check(x - 1e-7)
      check(x + 1e-7)
    }
  }
  return worst
}

/** curveValue: the curve at x, from its table on [0, 1] where it has one (`curveTable`), else exact. */
export function curveValue(segs: readonly CurveSegment[], x: number): number {
  if (x >= 0 && x <= 1 && curveTables.on) {
    const table = curveTable(segs)
    if (table) return tableAt(table, x)
  }
  return curveAt(segs, x)
}

/**
 * prepareCurveTables makes the tables of every multi-spline under `root` (a parsed effect document),
 * so none is made inside a frame. Returns how many curves were tabled and kept exact.
 */
export function prepareCurveTables(root: unknown): { tabled: number; exact: number } {
  const counts = { tabled: 0, exact: 0 }
  const seen = new Set<object>()
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 64 || seen.has(v)) return
    seen.add(v)
    const f = v as Partial<ParticleFunction>
    if (f.type === FN_MULTI_SPLINE && Array.isArray(f.curves)) {
      for (const c of f.curves) {
        if (curveTable(c)) counts.tabled++
        else counts.exact++
      }
    }
    if (Array.isArray(v)) for (const x of v) walk(x, depth + 1)
    else for (const x of Object.values(v)) walk(x, depth + 1)
  }
  walk(root, 0)
  return counts
}

/**
 * periodicAt is a periodic sub-function's value at x: wave(frac(frequence x x + phase)) brought into
 * its [min, max]. Waves 0 to 10 are the game's own (the particle compute program's switch, b0475d60
 * lines 4256-4404, `particleGenerators3d.periodicWave`): 9 and 10 are fixed sums of cosines and sines,
 * an erratic flicker, not random steps. A wave past 10 keeps the map lights' drawing
 * (`glowAnimation3d.periodicWave`, a random wave hashing `seed`).
 */
function periodicAt(p: PeriodicPart, x: number, seed: number): number {
  const f = p.frequence * x + p.phase
  const w = p.onde >= 0 && p.onde <= 10 ? gamePeriodicWave(p.onde, f - Math.floor(f)) : periodicWave(p.onde, f, seed)
  return p.min + (p.max - p.min) * w
}

/**
 * propertyAt is the value of a property given its inputs' values (`input(k)`, the engine input k:
 * particle age in [0, 1], a random in [0, 1], an effect scale...). Min + (Max - Min) x the function's
 * value; a ranged function mixes its two curves (or its two ends, a constant, or its two periodic
 * sub-functions) by the range input. `seed` feeds a periodic function's random waves (jitter,
 * noise): the same seed, the same values.
 */
export function propertyAt(f: ParticleFunction, input: (k: number) => number, seed = 0): number {
  const r = f.ranged ? input(f.rangeInput) : 0
  let v: number
  switch (f.type) {
    case FN_PERIODIC: {
      const p = f.periodic ?? []
      if (p.length === 0) return 0
      const x = input(f.input)
      const a = periodicAt(p[0], x, seed)
      const y = f.ranged && p.length > 1 ? a + (periodicAt(p[1], x, seed + 1) - a) * r : a
      v = f.min + (f.max - f.min) * y
      break
    }
    case FN_IDENTITY:
      v = f.min + (f.max - f.min) * input(f.input)
      break
    case FN_CONSTANT:
      v = f.ranged ? f.min + (f.max - f.min) * r : f.min
      break
    case FN_MULTI_SPLINE: {
      const c = f.curves ?? []
      if (c.length === 0) return 0
      const x = input(f.input)
      const y0 = curveValue(c[0], x)
      const y = f.ranged && c.length > 1 ? y0 + (curveValue(c[1], x) - y0) * r : y0
      v = f.min + (f.max - f.min) * y
      break
    }
    default:
      return 0
  }
  if (f.modifier === 1) v += input(f.modifierInput ?? 0)
  else if (f.modifier === 2) v *= input(f.modifierInput ?? 0)
  return v
}

/**
 * colorPropertyAt evaluates a particle tint/tint2 property: a single-color header (`color`) returns
 * its linear RGB directly; a 2-to-4-color gradient header (`colors`, port list item 12) evaluates
 * the sub-function in [0, 1] (the function's own min/max, which hold the packed ARGB stops and are
 * cleared to 0/1 the way a cheap light's color function is, `cheap_light.go` `fn`) and linearly
 * interpolates across the stops, exactly as the Library's own viewer does (infinite-library
 * `internal/viewer/web/effects-model.js` lines 249-264, `colorPropertyAt`: `u * (colors.length - 1)`
 * picks the segment, the fractional part interpolates within it). Falls back to white for a property
 * with neither (the view's existing `p.tint?.color ?? [1, 1, 1]` default).
 */
export function colorPropertyAt(f: ParticleFunction | undefined, input: (k: number) => number, seed = 0, out?: [number, number, number]): [number, number, number] {
  if (!f) return vec3(out, 1, 1, 1)
  if (f.colors && f.colors.length >= 2) {
    const u = Math.min(1, Math.max(0, propertyAt(unitRange(f), input, seed)))
    const s = u * (f.colors.length - 1)
    const i = Math.min(f.colors.length - 2, Math.floor(s))
    const frac = s - i
    const a = f.colors[i]
    const b = f.colors[i + 1]
    return vec3(out, a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac, a[2] + (b[2] - a[2]) * frac)
  }
  return f.color ?? vec3(out, 1, 1, 1)
}

/** Per gradient tint function, its copy with min 0 and max 1 (`colorPropertyAt`), made once. */
const UNIT_RANGE = new WeakMap<ParticleFunction, ParticleFunction>()

function unitRange(f: ParticleFunction): ParticleFunction {
  let u = UNIT_RANGE.get(f)
  if (!u) UNIT_RANGE.set(f, (u = { ...f, min: 0, max: 1 }))
  return u
}

/**
 * functionValue is the value of the weapon function `name`: an export of `fns` (the LAST that exports
 * it: the Heatwave exports `#9ef8b167` twice, and the Cindershot, whose effect is gated the same way,
 * carries only its second, 1 - `primary_ammunition`), else an import the view feeds (`imports`: the Heatwave's vent B scale names
 * `animation_event_function_variant_switch`, which its weapon's reload animations set, fed while the
 * holder reloads), else 0. A function's value is its import's (its
 * default without one) through its mapping (`mapping`, the tag's `default function`: the Heatwave's
 * `fx_camo_off` is 1 - camo), clamped to [0, 1], inverted when the function says so, and 0 while its
 * turn-off function is 0.
 *
 * INFERRED, not read: the inversion applies to the mapped value (the older engines' tag comment, "the
 * result of the function is one minus the actual result"); a turn-off name that no function exports
 * and the view does not feed turns nothing off (the Heatwave's first `#9ef8b167` turns off with
 * `#9f494a78`, a function of the Shock Rifle's that the Heatwave does not define); of two functions
 * with one export name, the last is read (see above).
 */
export function functionValue(fns: readonly IdleFunction[], imports: Readonly<Record<string, number>>, name: string, depth = 0): number {
  if (!name) return 1
  const f = fns.findLast((g) => g.export === name)
  if (!f) return name in imports ? imports[name] : 0
  if (depth > MAX_FUNCTION_DEPTH) return 0
  let v = f.import in imports ? imports[f.import] : (fns.some((g) => g.export === f.import) ? functionValue(fns, imports, f.import, depth + 1) : f.default)
  v = Math.min(1, Math.max(0, v))
  if (f.mapping) {
    const x = v
    v = Math.min(1, Math.max(0, propertyAt(f.mapping, () => x)))
  }
  if (f.invert) v = 1 - v
  if (f.turnOffWith && resolvable(fns, imports, f.turnOffWith) && functionValue(fns, imports, f.turnOffWith, depth + 1) === 0) return 0
  return v
}

/**
 * dataScale is the value of an attachment's scale function `name` (its primary or secondary scale,
 * the effect's input 13 or 14) when the data fixes it: its chain of functions ends on one with no
 * import, whose default then runs back through each function's mapping and invert
 * (`functionValue`; the translocator anchor's 0d1f8498: default 1, so 6f791d23's scale B is 1,
 * infinite-library docs/research/translocator-scale-b.md). Null when the data does not fix it: the
 * chain reaches an import no function exports (a game value the film does not give), or `name` is
 * none of the object's functions. An empty name is no scale: 1.
 */
export function dataScale(fns: readonly IdleFunction[], name: string, depth = 0): number | null {
  if (!name) return 1
  const f = fns.findLast((g) => g.export === name)
  if (!f || depth > MAX_FUNCTION_DEPTH) return null
  // active_camouflage is fixed at its default 0 (not camouflaged; `WEAPON_OBJECT_IMPORTS`).
  if (f.import && f.import !== 'active_camouflage' && (!fns.some((g) => g.export === f.import) || dataScale(fns, f.import, depth + 1) === null)) return null
  return functionValue(fns, CAMO_DEFAULT_IMPORTS, name)
}

const CAMO_DEFAULT_IMPORTS = Object.freeze({ active_camouflage: 0 })

/**
 * fedScale is the value of an effect's scale override `name` evaluated on an object whose functions
 * are `fns` (`firingScales`), by the engine's rule (infinite-library firing-effect-scales.md,
 * CONFIRMED, exe 0x1404dfc64): the result starts at 0, so a name nothing exports reads 0; a name
 * that is a fed import reads it (`imports`); an exported function is evaluated (`functionValue`).
 * Null when the function's chain reaches an import the view does not feed at that moment: the
 * engine's value would come from game state the view does not have, so the caller leaves it open
 * (never the function's own default: its `no import default` applies only with no import). A
 * function whose mapping is a constant does not depend on its import (the Ravager's heat function,
 * the constant 1). An empty name is no override: 1. FILL: the lookup also asks the object's parent
 * (the unit holding the weapon) and an engine table; the view has neither, so a name only they
 * export reads 0 here (3d52840a is exported by neither weapon nor the Spartan ce809021).
 */
export function fedScale(fns: readonly IdleFunction[], imports: Readonly<Record<string, number>>, name: string, depth = 0): number | null {
  if (!name) return 1
  const f = fns.findLast((g) => g.export === name)
  if (!f) return name in imports ? Math.min(1, Math.max(0, imports[name])) : 0
  if (depth > MAX_FUNCTION_DEPTH) return null
  const constant = f.mapping?.type === FN_CONSTANT && !f.mapping.ranged
  if (f.import && !(f.import in imports) && !constant) {
    // An import that is another of the object's functions chains; any other is a game value.
    if (!fns.some((g) => g.export === f.import)) return null
    if (fedScale(fns, imports, f.import, depth + 1) === null) return null
  }
  return functionValue(fns, imports, name)
}

/** An object's attachments, each with the names of its scale functions, and the object's functions. */
export interface AttachedScales {
  effects: readonly { effect: string; scaleA: string; scaleB: string }[]
  functions: readonly IdleFunction[]
}

/**
 * attachedScales: effect `effect`'s A and B scales as attached by `a` (`dataScale`); a scale the data
 * does not fix, an effect `a` does not attach, or no `a` (an older library) is 1, the value an
 * unbound scale had before (INFERRED).
 */
export function attachedScales(a: AttachedScales | null | undefined, effect: string): { scaleA: number; scaleB: number } {
  const e = a?.effects.find((x) => x.effect === effect)
  if (!a || !e) return { scaleA: 1, scaleB: 1 }
  return { scaleA: dataScale(a.functions, e.scaleA) ?? 1, scaleB: dataScale(a.functions, e.scaleB) ?? 1 }
}

/** resolvable: `name` is a function of `fns` or an import the view feeds. */
function resolvable(fns: readonly IdleFunction[], imports: Readonly<Record<string, number>>, name: string): boolean {
  return name in imports || fns.some((g) => g.export === name)
}

/** unitHash — a deterministic value in [0, 1) of an integer key. */
export function unitHash(n: number): number {
  let h = Math.imul(n | 0, 0x9e3779b1) ^ 0x85ebca6b
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}

/** One live particle of a system, in the emitting marker's frame. */
export interface LiveParticle {
  /** Position in the marker's frame. */
  x: number
  y: number
  z: number
  /** Its direction (unit), the marker frame's. */
  dir: [number, number, number]
  /** Size (a sprite's half side, a mesh's scale) and the sprite's x / y stretch. */
  size: number
  scaleX: number
  scaleY: number
  /** The emitter's aspect ratio, already in scaleY; a mesh's axis rule may move it (MESH_ASPECT). */
  aspect?: number
  /** Rotation, radians. */
  angle: number
  /** Linear color, at the game's intensity (`emissionLevel`). */
  r: number
  g: number
  b: number
  alpha: number
  /**
   * alphaBlackPoint/alphaWhitePoint (Library infinite-library 4bddb93, this port's
   * particleDraw3d.ts particleBlackWhite): alphaRaw is alpha x alpha2 (`alpha` without the
   * intensity-alpha bit); alphaBlack/alphaWhite are the emitter's own curves at this particle's
   * age, identity defaults 0/1 when the system declares neither. The pixel program remaps its
   * final alpha with them; neither alpha is remapped here.
   */
  alphaRaw: number
  alphaBlack: number
  alphaWhite: number
  /** The palette's row (V) and the texture frame (before the frame count). */
  palette: number
  frame: number
  /** Age in seconds (the mesh shader's scrolling clock). */
  age: number
  /** Its lifespan (seconds, Infinity: forever) and its intensity property (before `emissionLevel`): read by the effect instrument only. */
  life?: number
  intensity?: number
  /** Two per-particle randoms (the mesh shader's random UV offsets). */
  rand0: number
  rand1: number
  /** Random U/V mirror (`APPEARANCE_RANDOM_MIRROR_U`/`_V`), fixed for the particle's life: 0-3, bit 0 U, bit 1 V. */
  mirror: number
}

/** The effect's state a frame reads: its scales (A on and scaling, B) and the camera distance. */
export interface EffectInputs {
  scaleA: number
  scaleB: number
  cameraDistance: number
  /**
   * The rotation from the world's axes into the frame the particles are drawn in (3 x 3, row-major,
   * GLB axes): the emitter's frame, its location's turned by its relative direction or replaced by
   * the fixed world frame (`levelEffects3d` `emitterFrame`). For a world-coordinate system's
   * self-acceleration, which the engine adds unrotated: in world axes (particle-motion.md §1). Absent (a weapon's marker, a shot's frame): a
   * world-coordinate system's self-acceleration is left out (`motionOffset`).
   */
  worldToEmitter?: readonly number[]
  /**
   * The team color slot (the engine's colorOverrides[3], linear RGB) for an emitter whose tint
   * override is Team Color (`IdleEmitter.tintOverrideMode` 3); absent: the authored tint stays.
   */
  teamColor?: readonly [number, number, number]
  /**
   * The placed object's Color Override 1 and 2 slots (linear RGB, index 0 and 1; null: not set) for
   * an emitter whose tint override is Color Override 1 or 2: a Forge FX object's FXProperties colors
   * (`forge_object_effects.json` colorOverrides, meshbuild forgeFXColors). Absent: the authored tint stays.
   */
  colorOverrides?: ObjectColorOverrides
  /**
   * The map's ground under the particles (`GroundProbe`), for emission shape 6's snap in a
   * world-coordinate system. Absent (a weapon's idle effect, a caller without the map): shape 6
   * spawns on its globe unsnapped.
   */
  ground?: GroundProbe
}

/** A placed object's Color Override 1 and 2 (`EffectInputs.colorOverrides`). */
export type ObjectColorOverrides = readonly (readonly [number, number, number] | null)[]

/** Emitter flag (+0x78 bit 4) "use color override as tint": the override multiplies the authored color. */
export const EMITTER_OVERRIDE_AS_TINT = 0x10
/** The color override enum's Color Override 1 and 2 slots (the object's own colors). */
export const OVERRIDE_COLOR_1 = 1
export const OVERRIDE_COLOR_2 = 2
/** The color override enum's Team Color slot. */
export const OVERRIDE_TEAM = 3

/**
 * overrideTint: authored color `c` under override `mode` for an emitter with flags `flags`: the
 * slot's color replacing it (or multiplying it, `EMITTER_OVERRIDE_AS_TINT`) when the play gives
 * one: Team Color the team's, Color Override 1 and 2 the object's (`objectColors`); else `c` unchanged.
 */
export function overrideTint(c: readonly number[], mode: number | undefined, flags: number, team: readonly [number, number, number] | undefined, out?: [number, number, number], objectColors?: ObjectColorOverrides): readonly number[] {
  const slot = mode === OVERRIDE_TEAM ? team : mode === OVERRIDE_COLOR_1 || mode === OVERRIDE_COLOR_2 ? objectColors?.[mode - 1] : undefined
  if (!slot) return c
  // `out` may be `c` itself: each component reads only its own.
  return (flags & EMITTER_OVERRIDE_AS_TINT) !== 0 ? vec3(out, c[0] * slot[0], c[1] * slot[1], c[2] * slot[2]) : slot
}

const seedOf = (...keys: number[]) => keys.reduce((h, k) => Math.imul(h ^ (k | 0), 0x01000193), 0x811c9dc5)
/** seedOf of exactly two keys (a particle's random draws, the hot path), without the rest array. */
const seedOf2 = (a: number, b: number) => Math.imul(Math.imul(0x811c9dc5 ^ (a | 0), 0x01000193) ^ (b | 0), 0x01000193)
/** seedOf of exactly three and four keys, the same steps without the rest array. */
export const seedOf3 = (a: number, b: number, c: number) => Math.imul(seedOf2(a, b) ^ (c | 0), 0x01000193)
const seedOf4 = (a: number, b: number, c: number, e: number) => Math.imul(seedOf3(a, b, c) ^ (e | 0), 0x01000193)

/**
 * eventSeconds is an event's duration (seconds): `eventDuration[0]` (min) when `eventDuration[1]`
 * (max) is at or below it — the common case (infinite-library docs/research/coverage-effe.md:
 * about 97% of real events have no real range, every default-unset max reading 0) — else a value
 * picked ONCE, uniformly in [min, max], from the event's own identity (`s.event`, `rank`) rather
 * than the live simulation seed, so every caller reading this system's duration (`simulateSystem`,
 * `simulateOnce`, `oneShotSeconds`' bound) can agree on the same number for the same system
 * (infinite-library effects-model.js `eventSeconds`). `rank` is the same per-system identity
 * (effect index x 32 + system index) every call site here already threads through for seeding.
 */
export function eventSeconds(s: IdleSystem, rank: number): number {
  const min = s.eventDuration[0] || 1
  const max = s.eventDuration[1] || 0
  if (max <= min) return Math.max(1e-3, min)
  return Math.max(1e-3, min + (max - min) * unitHash(seedOf(s.event | 0, rank | 0, 0x6475644d)))
}

/**
 * eventDurationBound is the LONGEST an event of system `s` could ever last (its max when a real
 * [min, max] range exists, else its min): used only to bound how long a one-shot effect's system
 * CAN show particles (`oneShotSeconds`), not to pick the one random duration an actual play uses —
 * it must stay valid across every `rank` a system is drawn under (a shot's firing, flight and
 * impact roles each thread a different `rank` into `eventSeconds`, header), so it reads the field's
 * own ceiling instead of re-deriving one specific pick.
 */
function eventDurationBound(s: IdleSystem): number {
  const min = s.eventDuration[0] || 0
  const max = s.eventDuration[1] || 0
  return Math.max(1e-3, Math.max(min, max) || 1)
}

/**
 * simulateSystem fills `out` with the live particles of system `s` at match time `t` (seconds), for
 * the holder of seed `seed` (system rank `rank` keeps two systems of one weapon apart). Returns `out`.
 *
 * The event loops (inferred, header): loop L covers [L·D, (L+1)·D) of the time shifted by a seed
 * phase. A loop emits its starting count at its start, then `emissionRate` particles a second (the
 * rate read once per loop, at the system's age 0: the Shock Rifle's rates follow effect scale B, not
 * time); a particle lives its lifespan, cut at its loop's end when the system's particles die with
 * the event. At most `maxCount` (when given) live at once.
 *
 * `once` (seconds on `t`'s clock, null: looping): the event plays a single time from then, unshifted
 * (a triggered effect: Recharge's battery sparks start with their piston's move, levelEffects3d).
 *
 * `fromStart`: `t` is the time since the looping effect was made (the broken shield's arcs, made when
 * the shield breaks), so loop 0 starts at 0, unshifted, and no particle was born before it. Without it
 * the effect is taken as already running, its loop at a seeded phase.
 */
export function simulateSystem(s: IdleSystem, t: number, seed: number, rank: number, inputs: EffectInputs, out: LiveParticle[], once: number | null = null, fromStart = false): LiveParticle[] {
  const spare = recycle(out)
  const p = s.emitter.properties
  const d = eventSeconds(s, rank)
  const shifted = once !== null ? t - once : fromStart ? t : t + unitHash(seedOf3(seed, rank, 1)) * d
  if (shifted < 0) return out
  const loop = once !== null ? 0 : Math.floor(shifted / d)
  // The closures below are made once a call over mutable state (no per-particle garbage): `sysLoop`
  // is the loop the system inputs read, `tau` that loop's time, `born`/`pk`/`ageNorm` the particle's.
  let sysLoop = loop
  let tau = 0
  let born = 0
  let pk = 0
  let ageNorm = 0
  const si = (k: number): number => {
    switch (k) {
      case IN_SYSTEM_AGE: return 0
      case IN_SYSTEM_RANDOM: return unitHash(seedOf4(seed, rank, sysLoop, 3))
      case IN_SCALE_A: return inputs.scaleA
      case IN_SCALE_B: return inputs.scaleB
      case IN_CAMERA_DISTANCE: return inputs.cameraDistance
      case IN_GAME_TIME: return t
      default: return unitHash(seedOf4(seed, rank, sysLoop, 100 + k))
    }
  }
  const rnd = (j: number) => unitHash(seedOf2(pk, j))
  // Per-particle inputs: every random of a given input is shared by the particle's properties (the
  // engine's range variables correlate them).
  const particleInput = (k2: number): number => {
    switch (k2) {
      case IN_PARTICLE_AGE: return ageNorm
      case IN_SYSTEM_AGE: return Math.min(1, tau / d)
      case IN_SYSTEM_RANDOM: return si(IN_SYSTEM_RANDOM)
      case IN_EMISSION_TIME: return born / d
      case IN_SCALE_A: return inputs.scaleA
      case IN_SCALE_B: return inputs.scaleB
      case IN_CAMERA_DISTANCE: return inputs.cameraDistance
      case IN_GAME_TIME: return t
      default: return rnd(k2)
    }
  }
  const lifeInput = (k2: number) => (k2 === IN_PARTICLE_AGE ? 0 : particleInput(k2))
  const spawnInput = (k2: number): number => (k2 === IN_PARTICLE_AGE ? 0 : k2 === IN_SYSTEM_AGE ? Math.min(1, born / d) : particleInput(k2))
  // An emission rate on game time (Recharge's battery sparks, 1caedea4: 0 to 300 a second through
  // wave 9 at 0.6 Hz) changes within a loop: births are drawn on a fixed grid of the shifted time,
  // the rate read at each step's game time, so the bursts follow the clock as in the game.
  // An effect played once (a triggered or scheduled burst) whose emission rate is a curve over the
  // system's age (the sparks 0eda6192: 15 a second falling to 0 by 42% of the event, 25 to 0 over
  // it) is read on the same grid, at each step's age, not once at age 0. Looping systems still read
  // it at age 0 (docs/TODO.md).
  const ageRate = once !== null && p.emissionRate?.input === IN_SYSTEM_AGE && p.emissionRate.type !== FN_CONSTANT
  const gameRate = p.emissionRate?.input === IN_GAME_TIME || ageRate
  const births: { born: number; key: number }[] = []
  const off = shifted - t
  let rateTs = 0
  const rateInput = (k: number) => (k === IN_GAME_TIME ? rateTs - off : k === IN_SYSTEM_AGE && ageRate ? Math.min(1, Math.max(0, rateTs / d)) : si(k))
  const maxCount = p.maxCount ? propertyAt(p.maxCount, si) : 0
  const killed = (s.flags & SYSTEM_KILLED_WITH_EVENT) !== 0
  const forever = (s.flags & SYSTEM_LIVE_FOREVER) !== 0
  // The loops whose particles may still live: as far back as the longest lifespan reaches.
  const longest = forever ? Infinity : p.lifespan ? Math.max(Math.abs(p.lifespan.min), Math.abs(p.lifespan.max)) : 1
  const back = killed || once !== null ? 0 : Math.min(MAX_LOOKBACK_LOOPS, Math.ceil(longest / d))
  for (let L = fromStart ? Math.max(0, loop - back) : loop - back; L <= loop; L++) {
    tau = shifted - L * d
    sysLoop = L
    const start = Math.max(0, Math.floor(p.startingCount ? propertyAt(p.startingCount, si) : 0))
    const rate = gameRate ? 0 : Math.max(0, p.emissionRate ? propertyAt(p.emissionRate, si) : 0)
    // The emission runs on across loops (births at (n + 0.5) / rate of the shifted time), so a rate
    // below one particle a loop still emits: the Heatwave's vent emits 2 a second over 0.35 s loops.
    const first = rate > 0 ? Math.ceil(L * d * rate - 0.5) : 0
    let emitted = rate > 0 ? Math.min(MAX_PER_SYSTEM, Math.max(0, Math.ceil((L + 1) * d * rate - 0.5) - first)) : 0
    if (gameRate) {
      births.length = 0
      const from = Math.max(L * d, shifted - longest)
      const to = Math.min((L + 1) * d, shifted)
      // Newest first, so the cap keeps the particles on screen now.
      for (let n = Math.floor(to / RATE_STEP); n * RATE_STEP >= from && births.length < MAX_PER_SYSTEM; n--) {
        const ts = n * RATE_STEP
        rateTs = ts
        const r = Math.max(0, propertyAt(p.emissionRate!, rateInput))
        const c = Math.floor(r * RATE_STEP + unitHash(seedOf4(seed, rank, n, 7)))
        for (let j = c - 1; j >= 0 && births.length < MAX_PER_SYSTEM; j--) births.push({ born: ts - L * d + ((j + 0.5) / c) * RATE_STEP, key: n * 1024 + j })
      }
      emitted = births.length
    }
    const total = Math.min(MAX_PER_SYSTEM, start + emitted)
    for (let k = 0; k < total; k++) {
      const grid = gameRate && k >= start ? births[k - start] : null
      born = k < start ? 0 : grid ? grid.born : (first + k - start + 0.5) / rate - L * d
      if (born > tau) { if (grid) continue; break }
      pk = grid ? seedOf4(seed, rank, 0x5eed, grid.key) : seedOf4(seed, rank, L, k)
      // Age is set below.
      ageNorm = 0
      const life = forever ? Infinity : p.lifespan ? propertyAt(p.lifespan, lifeInput) : 1
      const age = tau - born
      if (life <= 0 || age < 0 || age >= life) continue
      if (killed && (L < loop || (once !== null && tau >= d))) continue
      if (maxCount > 0 && out.length >= maxCount) break
      // INFERRED (the engine's rule is not in the data): a particle that lives forever has no life to
      // run through, so its normalized age input stays at 0.
      ageNorm = forever ? 0 : age / life
      // Past the cap the oldest is dropped: its object is moved to the end and rewritten.
      const target = out.length >= MAX_LIVE_PER_SYSTEM ? out.shift()! : (spare.pop() ?? newParticle())
      // A shape 6 particle whose ground ray misses draws nothing (`particleAt` answers null).
      if (particleAt(s, particleInput, age, rnd, life, spawnInput, inputs.worldToEmitter ?? null, inputs.teamColor, inputs.colorOverrides, target, inputs.ground)) out.push(target)
      else spare.push(target)
    }
  }
  return out
}

/**
 * cubeSpawn is a cube emitter's spawn offset (GLB axes, the location's frame): half-size `r` (the
 * emission radius), on the cube's surface (one random axis pinned to +-r, the other two uniform in
 * [-r, r]) or, with `inside`, uniform in its volume, then times the axis scale (`axisScale`, GLB
 * order as exported). The exe's routine 0x14099f218, the axis scale at 0x14099e4d1
 * (particle-motion.md §3). The cube is drawn in Halo's local axes, then turned to GLB's (x, z, -y).
 */
export function cubeSpawn(r: number, inside: boolean, axisScale: readonly number[], rnd: (j: number) => number, out?: [number, number, number]): [number, number, number] {
  let c0 = (2 * rnd(210) - 1) * r
  let c1 = (2 * rnd(211) - 1) * r
  let c2 = (2 * rnd(212) - 1) * r
  if (!inside) {
    const i = Math.min(2, Math.floor(rnd(213) * 3))
    const e = rnd(214) < 0.5 ? -r : r
    if (i === 0) c0 = e
    else if (i === 1) c1 = e
    else if (i === 2) c2 = e
  }
  return vec3(out, c0 * axisScale[0], c2 * axisScale[1], -c1 * axisScale[2])
}

/** vec3 writes (x, y, z) into `out` and returns it, or a new array without one. */
function vec3(out: [number, number, number] | undefined, x: number, y: number, z: number): [number, number, number] {
  if (!out) return [x, y, z]
  out[0] = x
  out[1] = y
  out[2] = z
  return out
}

/** polyIntegrals: [∫ w^j, ∫ (u - w) w^j] over [lo, hi] of a polynomial (`coefs` highest degree first). */
function polyIntegrals(coefs: readonly number[], lo: number, hi: number, u: number): [number, number] {
  let i1 = 0
  let i2 = 0
  const n = coefs.length
  for (let k = 0; k < n; k++) {
    const j = n - 1 - k
    const c = coefs[k]
    const a1 = (hi ** (j + 1) - lo ** (j + 1)) / (j + 1)
    const a2 = (hi ** (j + 2) - lo ** (j + 2)) / (j + 2)
    i1 += c * a1
    i2 += c * (u * a1 - a2)
  }
  return [i1, i2]
}

/**
 * curveIntegrals: [∫0^u c(w) dw, ∫0^u (u - w) c(w) dw] of a multi-spline, piece by piece as `curveAt`
 * reads it (a piece covers its previous piece's end, exclusive, to its own end).
 */
export function curveIntegrals(segs: readonly CurveSegment[], u: number): [number, number] {
  let i1 = 0
  let i2 = 0
  let prev = -Infinity
  for (let k = 0; k < segs.length; k++) {
    const last = k === segs.length - 1
    const lo = Math.max(0, prev)
    const hi = last ? u : Math.min(u, segs[k].end)
    if (hi > lo) {
      const [a, b] = polyIntegrals(segs[k].coefs, lo, hi, u)
      i1 += a
      i2 += b
    }
    prev = segs[k].end
    if (prev >= u) break
  }
  return [i1, i2]
}

/** Simpson intervals of `blendIntegrals`' fallback (an input that is not the particle's age). */
const BLEND_STEPS = 24

/**
 * blendIntegrals is [∫0^age g(s) ds, ∫0^age (age - s) g(s) ds] of property `f`'s value g over a
 * particle's life (seconds), its particle age input at s / `life`, its other inputs `input`'s: the
 * velocity and position a blended vector property adds when it is an acceleration. Exact for a
 * multi-spline, an identity or a constant on the particle's age (the multi-spline's pieces are
 * polynomials); Simpson's rule otherwise. A particle that lives forever keeps its age input at 0
 * (`simulateSystem`), so g stays g(0).
 */
export function blendIntegrals(f: ParticleFunction, input: (k: number) => number, age: number, life: number, seed = 0): [number, number] {
  if (age <= 0) return [0, 0]
  const g = (w: number) => propertyAt(f, (k) => (k === IN_PARTICLE_AGE ? w : input(k)), seed)
  if (!Number.isFinite(life) || life <= 0) {
    const g0 = g(0)
    return [g0 * age, (g0 * age * age) / 2]
  }
  const u = age / life
  const plain = !f.modifier
  if (plain && f.type === FN_CONSTANT) {
    const c = g(0)
    return [c * age, (c * age * age) / 2]
  }
  // Exact for polynomials in the age; a kind-10 piece (a power of the age) takes Simpson's rule.
  const exact = f.type === FN_IDENTITY || (f.type === FN_MULTI_SPLINE && !hasLocalPieces(f.curves ?? []))
  if (plain && f.input === IN_PARTICLE_AGE && exact) {
    const span = f.max - f.min
    let j1: number
    let j2: number
    if (f.type === FN_IDENTITY) {
      j1 = (u * u) / 2
      j2 = (u * u * u) / 6
    } else {
      const c = f.curves ?? []
      if (c.length === 0) return [0, 0]
      ;[j1, j2] = curveIntegrals(c[0], u)
      if (f.ranged && c.length > 1) {
        const r = input(f.rangeInput)
        const [k1, k2] = curveIntegrals(c[1], u)
        j1 += (k1 - j1) * r
        j2 += (k2 - j2) * r
      }
    }
    return [life * (f.min * u + span * j1), life * life * (f.min * u * u / 2 + span * j2)]
  }
  const h = age / BLEND_STEPS
  let i1 = 0
  let i2 = 0
  for (let n = 0; n <= BLEND_STEPS; n++) {
    const w = n === 0 || n === BLEND_STEPS ? 1 : n % 2 === 1 ? 4 : 2
    const s = n * h
    const gs = g(s / life)
    i1 += w * gs
    i2 += w * (age - s) * gs
  }
  return [(i1 * h) / 3, (i2 * h) / 3]
}

/**
 * movementDrag is the emitter's physics movement drag (1/s; `pmov` physics parameter 1, the GPU
 * update 87d4e118's p18: v *= 1 - dt p18, infinite-library effects-gaps.md "Particle gravity")
 * when it is a plain constant, else 0. A drag function that varies (none seen) is not modeled.
 */
export function movementDrag(s: IdleSystem): number {
  return plainConstant(s.emitter.movementDrag)
}

/**
 * movementRotationalDrag is the physics movement's rotational drag (1/s; `pmov` physics parameter 2:
 * rotation rate *= 1 - dt p2 each step, effects-gaps.md "Particle gravity") when it is a plain
 * constant, else 0.
 */
export function movementRotationalDrag(s: IdleSystem): number {
  return plainConstant(s.emitter.movementRotationalDrag)
}

function plainConstant(f: ParticleFunction | undefined): number {
  if (!f || f.type !== FN_CONSTANT || f.modifier || (f.ranged && f.max !== f.min)) return 0
  return Math.max(0, f.min)
}

/**
 * GRAVITY_SCALE: the world units per second squared one unit of a physics movement's gravity adds
 * downward (v.z -= dt p0 GRAVITY_SCALE each step; infinite-library effects-gaps.md "Particle
 * gravity", CONFIRMED).
 */
export const GRAVITY_SCALE = 4.1712594

/**
 * gravityOffset is the displacement (GLB axes, the location's frame) the physics movement's gravity
 * has carried a particle by at `age`, under the same drag as the rest of its velocity: dv/dt =
 * -GRAVITY_SCALE g(s) up - drag v, so its position gains -GRAVITY_SCALE up ∫ (1 - e^(-drag (age - s))) / drag g(s) ds
 * (∫ (age - s) g(s) ds without drag), its velocity -GRAVITY_SCALE up ∫ e^(-drag (age - s)) g(s) ds.
 * The gravity's range (Frag 61b3e97b system 3: -0.2..-0.5 by range input 24) resolves as every
 * ranged property does here (`propertyAt`). Null when there is no gravity, and for a world-coordinate
 * system whose location's world rotation is not given (as `motionOffset`).
 *
 * INFERRED: "up" is the simulation frame's z (Halo z, GLB y): world up for a world-coordinate
 * system, the location's own up for a local one, the frame the self-acceleration runs in.
 */
export function gravityOffset(s: IdleSystem, input: (k: number) => number, age: number, life: number, seed: number, worldToEmitter: readonly number[] | null, out?: [number, number, number], velOut?: [number, number, number]): [number, number, number] | null {
  const f = s.emitter.movementGravity
  if (!f || (s.flags & SYSTEM_NO_VELOCITY) !== 0) return null
  const drag = movementDrag(s)
  const [i1, i2] = drag > 0 ? dragIntegrals(f, input, age, life, seed, drag) : blendIntegrals(f, input, age, life, seed)
  // Halo z up is GLB +y.
  const dy = -GRAVITY_SCALE * i2
  const vy = -GRAVITY_SCALE * i1
  if (s.coordinateSystem !== 0) {
    if (velOut) vec3(velOut, 0, vy, 0)
    return vec3(out, 0, dy, 0)
  }
  const m = worldToEmitter
  if (!m) return null
  if (velOut) vec3(velOut, m[1] * vy, m[4] * vy, m[7] * vy)
  return vec3(out, m[1] * dy, m[4] * dy, m[7] * dy)
}

/**
 * dragKernels: for drag d > 0 at age t, [∫0^t e^(-d s) ds, ∫0^t (1 - e^(-d s)) / d ds], the
 * velocity and travel a unit constant acceleration (or, for the first, a unit launch speed's
 * travel) gives under drag; [t, t²/2] in the limit d → 0.
 */
export function dragKernels(d: number, t: number): [number, number] {
  const k1 = -Math.expm1(-d * t) / d
  return [k1, (t - k1) / d]
}

/**
 * dragIntegrals: blendIntegrals under drag d > 0, [∫0^age e^(-d (age - s)) g(s) ds,
 * ∫0^age (1 - e^(-d (age - s))) / d g(s) ds] of g the function's output over the particle's age;
 * exact for a constant, Simpson's rule otherwise.
 */
export function dragIntegrals(f: ParticleFunction, input: (k: number) => number, age: number, life: number, seed: number, d: number): [number, number] {
  if (age <= 0) return [0, 0]
  const g = (w: number) => propertyAt(f, (k) => (k === IN_PARTICLE_AGE ? w : input(k)), seed)
  const finite = Number.isFinite(life) && life > 0
  if (!finite || (!f.modifier && f.type === FN_CONSTANT)) {
    const c = g(0)
    const [k1, k2] = dragKernels(d, age)
    return [c * k1, c * k2]
  }
  const h = age / BLEND_STEPS
  let j1 = 0
  let j2 = 0
  for (let n = 0; n <= BLEND_STEPS; n++) {
    const w = n === 0 || n === BLEND_STEPS ? 1 : n % 2 === 1 ? 4 : 2
    const s = n * h
    const e = Math.exp(-d * (age - s))
    const gs = g(s / life)
    j1 += w * e * gs
    j2 += (w * (1 - e) * gs) / d
  }
  return [(j1 * h) / 3, (j2 * h) / 3]
}

/**
 * motionOffset is the displacement (GLB axes, the location's frame) a particle's self-acceleration
 * has carried it by at `age`: a(s) = Start + (End - Start) x selfAcceleration(s), added to its
 * velocity unrotated each step (the exe's particle update 0x14099d620; the GPU sim 87d4e118 alike;
 * particle-motion.md §1, §4), so its position gains ∫0^age (age - s) a(s) ds. A world-coordinate
 * system (`coordinateSystem` 0) accelerates in world axes, turned into the location's frame by
 * `worldToEmitter`; a local one in the location's frame. Null when the emitter has none, and for a
 * world-coordinate system whose location's world rotation is not given (a weapon's marker, a shot's
 * frame: not applied rather than applied along the wrong axes).
 *
 * INFERRED: the selfAcceleration curve's range input (22, outside Z-15's 0-19 input enum) is a
 * per-particle random, as every unnamed input is here (particle-motion.md §1).
 */
export function motionOffset(s: IdleSystem, input: (k: number) => number, age: number, life: number, seed: number, worldToEmitter: readonly number[] | null, out?: [number, number, number], velOut?: [number, number, number]): [number, number, number] | null {
  const S = s.emitter.accelerationStart
  const E = s.emitter.accelerationEnd
  if (!S || !E || (s.flags & SYSTEM_NO_VELOCITY) !== 0) return null
  const f = s.emitter.properties.selfAcceleration
  // Drag (the emitter's own movement block's, `movementDrag`) damps the whole velocity: dv/dt = a - drag v, so
  // the added velocity is ∫ e^(-drag (age - s)) a(s) ds and the displacement ∫ (1 - e^(-drag (age - s))) / drag a(s) ds.
  const drag = movementDrag(s)
  const [k1, k2] = drag > 0 ? dragKernels(drag, age) : [age, (age * age) / 2]
  const [i1, i2] = !f ? [0, 0] : drag > 0 ? dragIntegrals(f, input, age, life, seed, drag) : blendIntegrals(f, input, age, life, seed)
  const dx = S[0] * k2 + (E[0] - S[0]) * i2
  const dy = S[1] * k2 + (E[1] - S[1]) * i2
  const dz = S[2] * k2 + (E[2] - S[2]) * i2
  // The velocity the self-acceleration has added by `age` (damped by drag), in the same frame.
  const vx = S[0] * k1 + (E[0] - S[0]) * i1
  const vy = S[1] * k1 + (E[1] - S[1]) * i1
  const vz = S[2] * k1 + (E[2] - S[2]) * i1
  if (s.coordinateSystem !== 0) {
    if (velOut) vec3(velOut, vx, vy, vz)
    return vec3(out, dx, dy, dz)
  }
  const m = worldToEmitter
  if (!m) return null
  if (velOut) vec3(velOut, m[0] * vx + m[1] * vy + m[2] * vz, m[3] * vx + m[4] * vy + m[5] * vz, m[6] * vx + m[7] * vy + m[8] * vz)
  return vec3(out, m[0] * dx + m[1] * dy + m[2] * dz, m[3] * dx + m[4] * dy + m[5] * dz, m[6] * dx + m[7] * dy + m[8] * dz)
}

/**
 * spawnOffset is the emitter's spawn point at a particle's birth (GLB axes, the location's frame):
 * lerp(starting, ending interpolant, translationalOffset), the property read at the particle's
 * birth (`spawnInput`). The exe's emitter update 0x14048de3c moves the emitter there each update and
 * a particle never follows it after its spawn (particle-motion.md §2). Without an ending
 * interpolant, the starting one.
 *
 * INFERRED: the system age input runs over the event's loop (0 to 1), as everywhere in this file;
 * the scale the exe multiplies the offset by is the effect's (1 here: the anchor carries any scale).
 */
export function spawnOffset(s: IdleSystem, spawnInput: (k: number) => number, seed: number, out?: [number, number, number]): readonly number[] {
  const a = s.emitter.startingInterpolant
  const b = s.emitter.endingInterpolant
  const f = s.emitter.properties.translationalOffset
  if (!b || !f) return a
  const t = propertyAt(f, spawnInput, seed)
  return vec3(out, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)
}

/**
 * particleAt evaluates one particle's state from its inputs: `input` now, `spawnInput` at its birth,
 * `life` its lifespan (seconds, Infinity: forever), `worldToEmitter` the location's rotation from
 * world axes (`EffectInputs.worldToEmitter`), `ground` the map's ground (`EffectInputs.ground`).
 * Written into `o` (every field), which it returns; null (nothing written) for a shape 6 particle
 * whose ground ray misses (`groundSnap`).
 */
function particleAt(s: IdleSystem, input: (k: number) => number, age: number, rnd: (j: number) => number, life: number, spawnInput: (k: number) => number, worldToEmitter: readonly number[] | null, team: readonly [number, number, number] | undefined, objectColors: ObjectColorOverrides | undefined, o: LiveParticle, ground?: GroundProbe): LiveParticle | null {
  const p = s.emitter.properties
  PA_PROPS = p
  PA_RAW_INPUT = input
  PA_INPUT = paInput
  PA_RND = rnd
  const seedFor = paSeedFor
  const v = paValue
  // The particle velocity input (18) is set from the live velocity below, once the motion is known;
  // anything read before that (the spawn, the speed itself) sees 0.
  PA_SPEED = 0
  input = paInput
  // Spawn: the line, ring and cylinder (decoded, `shapeSpawn`), on or in a cube (decoded,
  // `cubeSpawn`), else at the location; then the spawn point's offset (`spawnOffset`), the travel
  // along the direction and the self-acceleration's (`motionOffset`).
  // INFERRED (Library 6eba6a2): a sprayer (shape 0) starts at its radius along its direction.
  const sprayer = s.emitter.shape === 0
  const cube = s.emitter.shape === SHAPE_CUBE
  const emission = v('emissionRadius', 0)
  const flags = s.emitter.emitterFlags ?? 0
  const shaped = SHAPES_DECODED.has(s.emitter.shape) ? shapeSpawn(s.emitter.shape, emission, v('emissionAngle', 0), flags, s.emitter.axisScale, rnd, PA_SHAPE) : null
  let dir0 = shaped && s.emitter.shape !== SHAPE_DEBRIS && (flags & EMITTER_OVERRIDE_DIRECTION) === 0 ? shaped.dir : unitInto(s.emitter.direction[0], s.emitter.direction[1], s.emitter.direction[2], PA_DIR)
  if (sprayer && (flags & EMITTER_OVERRIDE_DIRECTION) === 0) {
    const angle = v('emissionAngle', 0)
    if (angle !== 0) dir0 = sprayerCone(dir0, angle, rnd, PA_DIR)
  }
  const si = spawnOffset(s, spawnInput, seedFor('translationalOffset'), PA_SPAWN)
  const c = cube ? cubeSpawn(emission, (flags & EMITTER_INSIDE_SHAPE) !== 0, s.emitter.axisScale, rnd, PA_CUBE) : shaped ? shaped.pos : ZERO3
  // The start point before the travel: the spawn point's offset plus the shape's point.
  let bx = si[0] + c[0]
  let by = si[1] + c[1]
  let bz = si[2] + c[2]
  // Emission shape 6 in a world-coordinate system: dropped onto the ground under its start (`groundSnap`),
  // moving along the surface's normal; a miss draws nothing.
  if (ground && s.emitter.shape === SHAPE_DEBRIS && s.coordinateSystem === 0) {
    if (!ground.down(bx, by, bz, PA_HIT)) return null
    bx = PA_HIT.x + DEBRIS_LIFT * PA_HIT.nx
    by = PA_HIT.y + DEBRIS_LIFT * PA_HIT.ny
    bz = PA_HIT.z + DEBRIS_LIFT * PA_HIT.nz
    if ((flags & EMITTER_OVERRIDE_DIRECTION) === 0) dir0 = vec3(PA_DIR, PA_HIT.nx, PA_HIT.ny, PA_HIT.nz)
  }
  const dx = dir0[0]
  const dy = dir0[1]
  const dz = dir0[2]
  const along = sprayer ? emission : 0
  const radius = sprayer || cube || shaped ? 0 : emission
  const ra = rnd(201) * Math.PI * 2
  // The spawner's speed floor for velocity-aligned styles (`launchSpeed`).
  const speed0 = (s.flags & SYSTEM_NO_VELOCITY) !== 0 ? 0 : launchSpeed(v('velocity', 0), s.emitter.billboard)
  // The movement template's drag damps the launch speed: v = v0 e^(-drag age), travel v0 (1 - e^(-drag age)) / drag.
  const drag = movementDrag(s)
  const travel = drag > 0 ? speed0 * dragKernels(drag, age)[0] : speed0 * age
  const launch = drag > 0 ? speed0 * Math.exp(-drag * age) : speed0
  const perp = perpendicular(dx, dy, dz, PA_PERP)
  const ux = perp[0]
  const uy = perp[1]
  const uz = perp[2]
  const wx = dy * uz - dz * uy
  const wy = dz * ux - dx * uz
  const wz = dx * uy - dy * ux
  const mo = motionOffset(s, input, age, life, seedFor('selfAcceleration'), worldToEmitter, PA_MOTION, PA_ACCVEL) ?? ZERO3
  const av = mo === ZERO3 ? ZERO3 : PA_ACCVEL
  // The physics movement's gravity (`gravityOffset`), under the same drag.
  const go = gravityOffset(s, input, age, life, paGravitySeed(s), worldToEmitter, PA_GRAVITY, PA_GRAVVEL)
  const gv = go ? PA_GRAVVEL : ZERO3
  const gp = go ?? ZERO3
  const mx = mo[0] + gp[0]
  const my = mo[1] + gp[1]
  const mz = mo[2] + gp[2]
  // The live velocity: the launch speed along the direction plus what the self-acceleration and
  // gravity have added. Input 18 is 0.1 x its length (CONFIRMED, GPU update 87d4e118 lines 1163-1173: k == 18
  // returns sqrt(v.v) * 0.1 of the record's +16 velocity; infinite-library forge-objects.md
  // "Solitude's spark streaks"), and a velocity-aligned billboard lies along it (billboard 2:
  // Right = normalize(v), coverage-billboard-type.md section 4). The physics movement's drag is in
  // every term (`movementDrag`), its gravity the last (`gravityOffset`).
  const lvx = dx * launch + av[0] + gv[0]
  const lvy = dy * launch + av[1] + gv[1]
  const lvz = dz * launch + av[2] + gv[2]
  const lv = Math.sqrt(lvx * lvx + lvy * lvy + lvz * lvz)
  PA_SPEED = 0.1 * lv
  const x = bx + mx + dx * (along + travel) + radius * (ux * Math.cos(ra) + wx * Math.sin(ra))
  const y = by + my + dy * (along + travel) + radius * (uy * Math.cos(ra) + wy * Math.sin(ra))
  const z = bz + mz + dz * (along + travel) + radius * (uz * Math.cos(ra) + wz * Math.sin(ra))
  // The emitter's color override (Team Color: the play's team slot; Color Override 1 and 2: the placed
  // object's colors; replacing or tinting). A Forge FX object's override replaces the color (CONFIRMED,
  // infinite-library forge-objects.md N-forgefx); that it is the tint property it replaces is INFERRED.
  const tint = overrideTint(colorPropertyAt(p.tint, input, seedFor('tint'), PA_TINT), s.emitter.tintOverrideMode, flags, team, PA_TINT, objectColors)
  const tint2 = overrideTint(colorPropertyAt(p.tint2, input, seedFor('tint2'), PA_TINT2), s.emitter.tint2OverrideMode, flags, team, PA_TINT2, objectColors)
  const intensity = Math.max(0, v('intensity', 1))
  const glow = emissionLevel(intensity)
  const scale = v('scale', 1)
  const appearance = s.emitter.appearance
  // alphaBlackPoint/alphaWhitePoint travel with the particle (alphaBlack, alphaWhite) and are applied
  // by the pixel program to its FINAL alpha (texture alpha x this alpha x the fades), as every
  // particle pixel program does with the particle buffer's +112 pair (particleDraw3d.ts
  // particleBlackWhite). The particle's own alpha is not remapped here: remapping it at the vertex
  // (the earlier port of the Library's effects-model.js) left an alpha of 1 at 1 whatever the points,
  // so no emitter ever eroded.
  const alphaBlack = particleBWPoint(v('alphaBlackPoint', 0))
  const alphaWhite = particleBWPoint(v('alphaWhitePoint', 1))
  const alphaRaw = Math.min(1, Math.max(0, v('alpha', 1) * v('alpha2', 1)))
  let alpha = alphaRaw
  // intensityAffectsAlpha (bit 4, appearance-bits-wired.md): on top of the glow color term above,
  // the particle's own alpha also scales with its (unbounded) intensity, clamped so a bright
  // emitter (intensity > 1, e.g. 3, a real value seen on real emitters) cannot push alpha over 1.
  if (appearance & APPEARANCE_INTENSITY_ALPHA) alpha *= Math.min(1, intensity)
  // randomRotation (bit 2): an extra, per-particle-fixed random turn added to the authored
  // rotation/rotationRate curve, from the particle's own seed (rnd(302): the next free random
  // index after rand0/rand1 at 300/301).
  // The physics movement's rotational drag damps the rate (rate e^(-r age)), so the turn the rate
  // has added by `age` is rate (1 - e^(-r age)) / r (`movementRotationalDrag`).
  const rotDrag = movementRotationalDrag(s)
  const turned = rotDrag > 0 ? dragKernels(rotDrag, age)[0] : age
  // bitmapVertical (bit 3, without bit 2): a fixed 0.75 turn instead (startingRotation).
  const rotation = v('rotation', 0) + v('rotationRate', 0) * turned + startingRotation(appearance, () => rnd(302))
  // randomMirrorU/V (bits 0/1): a per-particle random flip of the billboard's U/V, chosen once per
  // particle (rnd(303)/rnd(304), fixed for its life) and packed as one 0-3 code (bit 0 U, bit 1 V)
  // for the instanced aBill.w slot (particleDraw3d's Pools.write/VERTEX decode it).
  const mirror = (appearance & APPEARANCE_RANDOM_MIRROR_U && rnd(303) < 0.5 ? 1 : 0) | (appearance & APPEARANCE_RANDOM_MIRROR_V && rnd(304) < 0.5 ? 2 : 0)
  // Every field is rewritten: `o` is a recycled particle (`recycle`).
  o.x = x
  o.y = y
  o.z = z
  // The draw axis follows the live velocity; at rest, the launch direction.
  const dir = o.dir
  const live = lv > 1e-9
  dir[0] = live ? lvx / lv : dx
  dir[1] = live ? lvy / lv : dy
  dir[2] = live ? lvz / lv : dz
  o.size = Math.max(0, v('size', 0) * scale * (s.sizeScale || 1))
  o.scaleX = v('scaleX', 1)
  o.scaleY = v('scaleY', 1) * v('aspectRatio', 1)
  o.aspect = v('aspectRatio', 1)
  o.angle = 2 * Math.PI * rotation
  o.r = tint[0] * tint2[0] * glow
  o.g = tint[1] * tint2[1] * glow
  o.b = tint[2] * tint2[2] * glow
  o.alpha = alpha
  o.alphaRaw = alphaRaw
  o.alphaBlack = alphaBlack
  o.alphaWhite = alphaWhite
  o.palette = Math.min(1, Math.max(0, v('paletteAnimation', 0)))
  o.frame = v('frameIndex', 0) + v('animationRate', 0) * age
  o.age = age
  o.life = life
  o.intensity = intensity
  o.rand0 = rnd(300)
  o.rand1 = rnd(301)
  o.mirror = mirror
  return o
}

/**
 * particleAt's state and scratch (module-level, so a particle makes no closures or arrays;
 * particleAt is not reentrant). `PA_PROPS`/`PA_INPUT`/`PA_RND` are the particle's properties,
 * inputs and randoms for `paValue`/`paSeedFor`; the vectors are the helpers' outputs, each read
 * before the next particle.
 */
let PA_PROPS: Record<string, ParticleFunction> = {}
let PA_INPUT: (k: number) => number = () => 0
/** The particle's own inputs (simulateSystem's) and speed, read by `paInput`. */
let PA_RAW_INPUT: (k: number) => number = () => 0
let PA_SPEED = 0
/** paInput: the particle's inputs, its speed for the particle velocity input. */
function paInput(k: number): number {
  return k === IN_PARTICLE_VELOCITY ? PA_SPEED : PA_RAW_INPUT(k)
}
let PA_RND: (j: number) => number = () => 0
const PA_SHAPE: SpawnShape = { pos: [0, 0, 0], dir: [0, 0, 0] }
const PA_DIR: [number, number, number] = [0, 0, 0]
const PA_PERP: [number, number, number] = [0, 0, 0]
const PA_SPAWN: [number, number, number] = [0, 0, 0]
const PA_CUBE: [number, number, number] = [0, 0, 0]
const PA_HIT: GroundHit = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 }
const PA_MOTION: [number, number, number] = [0, 0, 0]
const PA_ACCVEL: [number, number, number] = [0, 0, 0]
const PA_GRAVITY: [number, number, number] = [0, 0, 0]
const PA_GRAVVEL: [number, number, number] = [0, 0, 0]
/** The gravity function's seed: drawn like a property's (`paSeedFor`), only when it is periodic. */
function paGravitySeed(s: IdleSystem): number {
  return s.emitter.movementGravity?.type === FN_PERIODIC ? Math.floor(PA_RND(500 + nameCode('movementGravity')) * 0x7fffffff) : 0
}
const PA_TINT: [number, number, number] = [0, 0, 0]
const PA_TINT2: [number, number, number] = [0, 0, 0]
const ZERO3: readonly number[] = Object.freeze([0, 0, 0])

/**
 * paSeedFor: a periodic property's random waves draw from the particle's own seed, one per
 * property. Only a periodic function reads its seed (propertyAt; blendIntegrals and colorPropertyAt
 * hand it on to propertyAt): any other gets 0 without the draw, which is pure, so every value is the same.
 */
function paSeedFor(name: string): number {
  return PA_PROPS[name]?.type === FN_PERIODIC ? Math.floor(PA_RND(500 + nameCode(name)) * 0x7fffffff) : 0
}

/** paValue: property `name` of the current particle, `fallback` when the emitter has none. */
function paValue(name: string, fallback: number): number {
  const f = PA_PROPS[name]
  return f ? propertyAt(f, PA_INPUT, f.type === FN_PERIODIC ? Math.floor(PA_RND(500 + nameCode(name)) * 0x7fffffff) : 0) : fallback
}

/** A blank particle, every field present in `particleAt`'s order (one object shape). */
function newParticle(): LiveParticle {
  return {
    x: 0, y: 0, z: 0, dir: [0, 0, 0],
    size: 0, scaleX: 0, scaleY: 0, aspect: 0, angle: 0, life: 0, intensity: 0,
    r: 0, g: 0, b: 0, alpha: 0, alphaRaw: 0, alphaBlack: 0, alphaWhite: 0,
    palette: 0, frame: 0, age: 0, rand0: 0, rand1: 0, mirror: 0,
  }
}

/**
 * Per output array, the particle objects its last fill made, kept for the next fill: nothing holds a
 * particle between fills (every caller writes them into its pool at once), so `simulateSystem` and
 * `simulateOnce` rewrite these instead of making new ones each frame (docs/TODO.md "5. Spikes").
 */
const SPARES = new WeakMap<LiveParticle[], LiveParticle[]>()

/** recycle empties `out`, moving its particles to its spares, and returns the spares. */
function recycle(out: LiveParticle[]): LiveParticle[] {
  let spare = SPARES.get(out)
  if (!spare) SPARES.set(out, (spare = []))
  for (let i = out.length - 1; i >= 0; i--) spare.push(out[i])
  out.length = 0
  return spare
}

const SHAPES_DECODED = new Set([SHAPE_GLOBE, SHAPE_TUBE, SHAPE_DEBRIS, SHAPE_LINE, SHAPE_CYLINDER])

/** Emitter flag (`emitterFlags`): a cylinder's direction is a random unit vector (the exe draws it from a table). */
export const EMITTER_RANDOM_DIRECTION = 0x01

/**
 * shapeSpawn is a globe, ring, line or cylinder emitter's spawn offset and own direction (GLB axes,
 * the location's frame), from the exe's routines (dispatcher 0x14099e27c; decoder, CONFIRMED). `r` is
 * the emission radius, `angleDeg` the emission angle (degrees), `flags` the emitter flags; the
 * position is then times the axis scale componentwise (`axisScale`, GLB order as exported: Halo x, z,
 * y). In Halo's local axes, turned to GLB's (x, z, -y):
 *  - GLOBE (1, 0x14099f110, read 2026-12-08 with libtool exe func): a unit vector u from the exe's
 *    table of 1026 at 0x143b5e6a0 (a random entry; uniform on the sphere here, the table is not
 *    read), position r u, with EMITTER_INSIDE_SHAPE times an imported function of a random in [0, 1]
 *    (call [0x143607ec0]; INFERRED cbrt, a uniform ball); direction u (outward), unless
 *    EMITTER_OVERRIDE_DIRECTION (the routine then leaves the direction unwritten). The Oddball
 *    crackle 00407324 is a globe of radius 0.01 and 0.015 (infinite-library oddball-effect-chain.md
 *    14 item 6); it was spawned on a ring before.
 *  - GLOBE POSITION (6, 0x14110d560, read 2026-12-22 with libtool exe func): the globe's position,
 *    EMITTER_INSIDE_SHAPE included; the routine writes no direction, so the particle keeps the
 *    emission direction (INFERRED: what the record holds before it is not read). The flames of the
 *    Ravager's charged blast 13afb919 (radius 2 to 2.5) stood on one ring before.
 *  - LINE (7, 0x14099f460): position (0, t, 0), t uniform in [-r, r]: along local Y, half-length
 *    r × the Y scale, a point at r = 0; direction a cone about +X of half-angle A, (cos φ, sin φ sin θ,
 *    sin φ cos θ), φ uniform in [0, A], θ in [0, 2π).
 *  - RING (2, 0x14099f9a4): position (0, r sin θ, r cos θ), a circle in local YZ, a point at r = 0;
 *    with EMITTER_INSIDE_SHAPE the disk (r √u; INFERRED, a uniform disk: that branch is not walked);
 *    direction (cos A, sin A sin θ, sin A cos θ).
 *  - CYLINDER (10, 0x14099ee9c): position (s, r' sin θ, r' cos θ), s uniform in [-1, 1] (not scaled
 *    by r: length 2 × the X scale), r' = r, or r √u with EMITTER_INSIDE_SHAPE; direction the
 *    position normalized, or with EMITTER_RANDOM_DIRECTION a random unit vector (uniform here: the
 *    exe's table is not read).
 */
export function shapeSpawn(shape: number, r: number, angleDeg: number, flags: number, axisScale: readonly number[], rnd: (j: number) => number, out?: SpawnShape): SpawnShape {
  const A = angleDeg * 0.0174533
  const th = rnd(220) * Math.PI * 2
  const inside = (flags & EMITTER_INSIDE_SHAPE) !== 0
  const o = out ?? { pos: [0, 0, 0], dir: [0, 0, 0] }
  let p0: number
  let p1: number
  let p2: number
  let d0: number
  let d1: number
  let d2: number
  if (shape === SHAPE_GLOBE || shape === SHAPE_DEBRIS) {
    const zc = 2 * rnd(221) - 1
    const k = Math.sqrt(Math.max(0, 1 - zc * zc))
    d0 = k * Math.cos(th)
    d1 = k * Math.sin(th)
    d2 = zc
    const rr = inside ? r * Math.cbrt(rnd(223)) : r
    p0 = rr * d0
    p1 = rr * d1
    p2 = rr * d2
  } else if (shape === SHAPE_LINE) {
    p0 = 0
    p1 = (2 * rnd(221) - 1) * r
    p2 = 0
    const phi = rnd(222) * A
    d0 = Math.cos(phi)
    d1 = Math.sin(phi) * Math.sin(th)
    d2 = Math.sin(phi) * Math.cos(th)
  } else if (shape === SHAPE_TUBE) {
    const rr = inside ? r * Math.sqrt(rnd(223)) : r
    p0 = 0
    p1 = rr * Math.sin(th)
    p2 = rr * Math.cos(th)
    d0 = Math.cos(A)
    d1 = Math.sin(A) * Math.sin(th)
    d2 = Math.sin(A) * Math.cos(th)
  } else {
    const rr = inside ? r * Math.sqrt(rnd(223)) : r
    p0 = 2 * rnd(221) - 1
    p1 = rr * Math.sin(th)
    p2 = rr * Math.cos(th)
    if (flags & EMITTER_RANDOM_DIRECTION) {
      const zc = 2 * rnd(224) - 1
      const ph = rnd(225) * Math.PI * 2
      const k = Math.sqrt(1 - zc * zc)
      d0 = k * Math.cos(ph)
      d1 = k * Math.sin(ph)
      d2 = zc
    } else {
      const u = unitInto(p0, p1, p2, o.dir)
      d0 = u[0]
      d1 = u[1]
      d2 = u[2]
    }
  }
  // Halo local (x, y, z) -> GLB (x, z, -y); the exported axis scale is already in GLB order.
  o.pos[0] = p0 * axisScale[0]
  o.pos[1] = p2 * axisScale[1]
  o.pos[2] = -p1 * axisScale[2]
  unitInto(d0, d2, -d1, o.dir)
  return o
}

/**
 * sprayerCone: a sprayer's (shape 0) direction for emission angle `angleDeg` (degrees), a cone about
 * its emission direction `axis` (unit, GLB axes), written in `out` (which may be `axis`). The exe's
 * sprayer routine 0x14099eccc (read 2026-12-19 with libtool exe func): θ = rand × 2π, φ = rand × A
 * (A the angle, either sign), direction (cos φ, sin φ sin θ, sin φ cos θ) about the axis, the same
 * cone as the line's (`shapeSpawn`); position radius × direction (`particleAt`'s `along`). An angle
 * of 0 keeps the emission direction (infinite-library particle-motion.md 3, CONFIRMED). INFERRED:
 * the call 0x140475500 the routine makes on φ for a positive angle leaves it unchanged, and the
 * roll of the cone about the axis (θ's zero) is not read: θ is uniform, so no draw depends on it.
 * The Spike blast's lit streaks ab351e9c system 5 (60 degrees) flew in one line straight up without it.
 */
export function sprayerCone(axis: readonly number[], angleDeg: number, rnd: (j: number) => number, out: [number, number, number]): [number, number, number] {
  const ax = axis[0]
  const ay = axis[1]
  const az = axis[2]
  const phi = rnd(222) * angleDeg * 0.0174533
  const th = rnd(220) * Math.PI * 2
  // A unit vector u perpendicular to the axis, and w = axis × u.
  let ux: number
  let uy: number
  let uz: number
  if (Math.abs(ax) < 0.9) {
    ux = 0
    uy = az
    uz = -ay
  } else {
    ux = -az
    uy = 0
    uz = ax
  }
  const ul = Math.hypot(ux, uy, uz) || 1
  ux /= ul
  uy /= ul
  uz /= ul
  const wx = ay * uz - az * uy
  const wy = az * ux - ax * uz
  const wz = ax * uy - ay * ux
  const c = Math.cos(phi)
  const sa = Math.sin(phi) * Math.sin(th)
  const sb = Math.sin(phi) * Math.cos(th)
  return unitInto(ax * c + ux * sa + wx * sb, ay * c + uy * sa + wy * sb, az * c + uz * sa + wz * sb, out)
}

/** shapeSpawn's answer: the spawn offset and the shape's own direction. */
export interface SpawnShape {
  pos: [number, number, number]
  dir: [number, number, number]
}

/** nameCode's answers by name: the names are the emitter's property keys, a small fixed set. */
const NAME_CODES = new Map<string, number>()

/** nameCode: a small stable code of a property name (its random draw's key); computed once a name. */
function nameCode(name: string): number {
  const known = NAME_CODES.get(name)
  if (known !== undefined) return known
  let h = 0
  for (let i = 0; i < name.length; i++) h = (Math.imul(h, 31) + name.charCodeAt(i)) % 997
  NAME_CODES.set(name, h)
  return h
}

/** Event flag (plugin): the event's particles die when the effect ends. */
export const EVENT_PARTICLES_DIE = 1 << 1

/**
 * simulateOnce fills `out` with the live particles of system `s` of a ONE-SHOT effect (a shot's
 * firing, flight or impact effect, `gameShotEffects3d`) `age` seconds after the effect started, for
 * the seed `seed` (the shot) and rank `rank` (the system). Returns `out`. `counts` (the effect debug
 * instrument only): `spawned` is set to the particles born by `age`, the dead among them included.
 *
 * Read from the tags: each system's event starts `eventStart` seconds after the effect (`eventStartOf`:
 * its delay, after the earlier events for a sequential level of detail; the same start the effect's
 * cheap lights take) and lasts its duration; a system emits its starting count at its event's start,
 * then `emissionRate` particles a second until the event ends; a particle lives its lifespan, cut when
 * its event ends when the system's particles are hard killed with the event or the event's particles
 * die with the effect. `age` and `killAt` are effect time. `killAt` (seconds, Infinity: never): the
 * effect is deleted then (a flight effect once its projectile is gone and its death delay spent),
 * every particle with it.
 *
 * INFERRED, not read: the effect plays once (no loop: nothing re-plays an impact); the system age
 * input runs over the event's duration.
 */
export function simulateOnce(s: IdleSystem, effectAge: number, seed: number, rank: number, inputs: EffectInputs, out: LiveParticle[], killAt = Infinity, counts: { spawned: number } | null = null): LiveParticle[] {
  const spare = recycle(out)
  if (counts) counts.spawned = 0
  if (effectAge < 0 || effectAge >= killAt) return out
  // The system's own clock starts at its event's start; before it, the system has drawn nothing.
  const age = effectAge - eventStartOf(s)
  if (age < 0) return out
  const p = s.emitter.properties
  const d = eventSeconds(s, rank)
  const killed = (s.flags & SYSTEM_KILLED_WITH_EVENT) !== 0 || (s.eventFlags & EVENT_PARTICLES_DIE) !== 0
  if (killed && age >= d) return out
  const sysInput = (k: number): number => {
    switch (k) {
      case IN_SYSTEM_AGE: return 0
      case IN_SYSTEM_RANDOM: return unitHash(seedOf3(seed, rank, 3))
      case IN_SCALE_A: return inputs.scaleA
      case IN_SCALE_B: return inputs.scaleB
      case IN_CAMERA_DISTANCE: return inputs.cameraDistance
      default: return unitHash(seedOf3(seed, rank, 100 + k))
    }
  }
  // Made once a call over the particle's mutable state (`simulateSystem`'s).
  let born = 0
  let pk = 0
  let ageNorm = 0
  const rnd = (j: number) => unitHash(seedOf2(pk, j))
  const particleInput = (k2: number): number => {
    switch (k2) {
      case IN_PARTICLE_AGE: return ageNorm
      case IN_SYSTEM_AGE: return Math.min(1, age / d)
      case IN_SYSTEM_RANDOM: return sysInput(IN_SYSTEM_RANDOM)
      case IN_EMISSION_TIME: return born / d
      case IN_SCALE_A: return inputs.scaleA
      case IN_SCALE_B: return inputs.scaleB
      case IN_CAMERA_DISTANCE: return inputs.cameraDistance
      case IN_GAME_TIME: return age
      default: return rnd(k2)
    }
  }
  const lifeInput = (k2: number) => (k2 === IN_PARTICLE_AGE ? 0 : particleInput(k2))
  const spawnInput = (k2: number): number => (k2 === IN_PARTICLE_AGE ? 0 : k2 === IN_SYSTEM_AGE ? Math.min(1, born / d) : particleInput(k2))
  const maxCount = p.maxCount ? propertyAt(p.maxCount, sysInput) : 0
  const start = Math.max(0, Math.floor(p.startingCount ? propertyAt(p.startingCount, sysInput) : 0))
  const rate = Math.max(0, p.emissionRate ? propertyAt(p.emissionRate, sysInput) : 0)
  // Births at (n + 0.5) / rate over the event, as the idle effects' emission.
  const emitted = rate > 0 ? Math.max(0, Math.ceil(d * rate - 0.5)) : 0
  const total = Math.min(MAX_PER_SYSTEM, start + emitted)
  for (let k = 0; k < total; k++) {
    born = k < start ? 0 : (k - start + 0.5) / rate
    if (born > age) break
    pk = seedOf3(seed, rank, k)
    ageNorm = 0
    const life = p.lifespan ? propertyAt(p.lifespan, lifeInput) : 1
    const pAge = age - born
    if (life <= 0 || pAge < 0) continue
    if (pAge >= life) {
      if (counts) counts.spawned++
      continue
    }
    if (maxCount > 0 && out.length >= maxCount) break
    if (counts) counts.spawned++
    ageNorm = pAge / life
    const target = spare.pop() ?? newParticle()
    // A shape 6 particle whose ground ray misses draws nothing (`particleAt` answers null).
    if (particleAt(s, particleInput, pAge, rnd, life, spawnInput, inputs.worldToEmitter ?? null, inputs.teamColor, inputs.colorOverrides, target, inputs.ground)) out.push(target)
    else spare.push(target)
  }
  return out
}

/** The inputs whose value is always within [0, 1] in `simulateOnce`'s lifespan reads (`onceDone`). */
const UNIT_LIFE_INPUTS = new Set([IN_PARTICLE_AGE, IN_SYSTEM_AGE, IN_PARTICLE_RANDOM, IN_SYSTEM_RANDOM, IN_EMISSION_TIME])

/**
 * onceDone: `simulateOnce(s, age, _, rank, _, _, killAt)` answers no particle, decided without
 * simulating. Exact, never a guess: killed at `killAt`; a system whose particles die with the event,
 * past the event; otherwise past the event plus the longest life the particle's lifespan can take
 * (every particle is born within the event, `simulateOnce`), when that lifespan is a constant (a
 * range over an input within [0, 1]) or absent (1 s). Any other lifespan: false (simulated as before).
 */
export function onceDone(s: IdleSystem, effectAge: number, rank: number, killAt = Infinity): boolean {
  if (effectAge < 0) return true
  if (effectAge >= killAt) return true
  // Before its event starts the system draws nothing yet, but it is not done.
  const age = effectAge - eventStartOf(s)
  if (age < 0) return false
  const d = eventSeconds(s, rank)
  if (age < d) return false
  if ((s.flags & SYSTEM_KILLED_WITH_EVENT) !== 0 || (s.eventFlags & EVENT_PARTICLES_DIE) !== 0) return true
  const l = s.emitter.properties.lifespan
  if (!l) return age >= d + 1
  if (l.type !== FN_CONSTANT) return false
  if (l.ranged && !UNIT_LIFE_INPUTS.has(l.rangeInput)) return false
  return age >= d + Math.max(l.min, l.ranged ? l.max : l.min)
}

/**
 * oneShotSeconds: how long after the effect starts system `s` of a one-shot effect can show
 * particles: its event's start, its event, then its longest particle life (none past the event when
 * its particles die with it).
 */
export function oneShotSeconds(s: IdleSystem): number {
  const d = eventDurationBound(s)
  const killed = (s.flags & SYSTEM_KILLED_WITH_EVENT) !== 0 || (s.eventFlags & EVENT_PARTICLES_DIE) !== 0
  const l = s.emitter.properties.lifespan
  const longest = l ? Math.max(Math.abs(l.min), Math.abs(l.max)) : 1
  return eventStartOf(s) + (killed ? d : d + longest)
}

/**
 * eventStartOf: seconds after its effect starts that system `s`'s event starts (`IdleSystem.eventStart`,
 * internal/weapons `eventStarts`), 0 when the library gives none (an older library, or an event with
 * no delay). The live switch `window.__it3dParticleEventStart = false` makes it 0 for every system
 * (the lead's A/B; read at each play's simulation step, so no pool is rebuilt).
 */
export function eventStartOf(s: IdleSystem): number {
  const t = s.eventStart
  if ((globalThis as Record<string, unknown>).__it3dParticleEventStart === false) return 0
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : 0
}

/** unitInto writes (x, y, z) normalized into `out` ((1, 0, 0) when near zero) and returns it. */
function unitInto(x: number, y: number, z: number, out: [number, number, number]): [number, number, number] {
  const l = Math.hypot(x, y, z)
  if (l > 1e-9) {
    out[0] = x / l
    out[1] = y / l
    out[2] = z / l
  } else {
    out[0] = 1
    out[1] = 0
    out[2] = 0
  }
  return out
}

/** perpendicular writes a unit vector perpendicular to (x, y, z) into `out` and returns it. */
function perpendicular(x: number, y: number, z: number, out: [number, number, number]): [number, number, number] {
  const near = Math.abs(x) < 0.9
  const ax = near ? 1 : 0
  const ay = near ? 0 : 1
  const az = 0
  return unitInto(y * az - z * ay, z * ax - x * az, x * ay - y * ax, out)
}

/**
 * systemShown says whether system `s` draws in the view: a first-person-only system on the
 * first-person rig, a third-person-only one on a holder seen from outside, an independent one in
 * both; never while scoped when the system is turned off in aimed-down-sight.
 */
export function systemShown(s: IdleSystem, firstPerson: boolean, scoped: boolean): boolean {
  if (scoped && (s.flags & SYSTEM_NO_ADS) !== 0) return false
  if (firstPerson && FP_SWITCHED_OFF_PARTICLES.has(s.particle)) return false
  return cameraModeShown(s.cameraMode, firstPerson)
}

/**
 * FP_SWITCHED_OFF_PARTICLES: particle systems not drawn in the holder's own first-person view.
 *
 * c18204c9, the Oddball's forehead starburst (effect 1bd5f740 LOD 0 event 0, at marker 69d15ac1):
 * SWITCHED OFF on the owner's order (2026-12-24). Its falling through the skull was the
 * template-gravity error (gravity taken from the pmov dffed034 it names instead of its own empty
 * movement block), now fixed for every system in the export (weapons 150): it sits on its marker.
 * The entry stays until its brightness is checked against game footage (it was also reported far
 * too bright when still). The data says: first person only (camera mode 1), 0.06 to 0.40 u
 * across, no near fade, no depth fade; the one game still on file shows no starburst.
 */
const FP_SWITCHED_OFF_PARTICLES: ReadonlySet<string> = new Set(['c18204c9'])

/**
 * cameraModeShown: does an effect part of camera mode `mode` (a system's, a generator's, a light's, a
 * lens flare's) draw in this view: 1 first person only, 2 third person only, any other both.
 * `firstPerson`: the camera is the holder's own eyes.
 */
export function cameraModeShown(mode: number | undefined, firstPerson: boolean): boolean {
  if (mode === CAMERA_FIRST_PERSON) return firstPerson
  if (mode === CAMERA_THIRD_PERSON) return !firstPerson
  return true
}

/**
 * The weapon state the effect's functions import, as the film gives it: the weapon drawn and
 * ready, reloading or not. The magazine is taken as not empty and the holder as not camouflaged
 * (the film's ammo reads are sparse, the camo is not wired here): `primary_ammunition` 1, `camo` 0.
 * The object's own state is a new, held, turned-on weapon: `age` 0, `turned_on` 1, `stowed` 0,
 * `alive` 1 (infinite-library a73e454: the Energy Sword's idle plasma turns off with 1 - age, and
 * an unfed age falls to its tag default 1, a spent battery). FILL: the film reader has no battery
 * or age state, so age stays 0.
 */
export interface WeaponFxState {
  ready: boolean
  reloading: boolean
  /** The magazine's fraction (`primary_ammunition`, `magazineFraction`); absent: full. */
  ammo?: number
  /** The holder's active camo amount (`active_camouflage`, per instance); absent: 0, not camouflaged. */
  camo?: number
  /**
   * How charged the weapon is, 0..1 (`weaponCharge.chargeFractionAt`): its `primary_charged`, which
   * its charging effects (`IdleEffect.charge`) follow. Absent: not charging, they are off.
   */
  charge?: number
  /**
   * The carrier biped's `fx_camo` (bipd ce809021 function 9: 1 - active_camouflage), fed to an object
   * attached to it: the camo module's bloc d2939254 scales both its glows by 2bfb7ae0, which turns off
   * with fx_camo, so they go dark once the carrier is fully cloaked (that the attached bloc reads its
   * parent biped's export is INFERRED). Absent: not fed (a held weapon's functions never named it).
   */
  carrierFxCamo?: number
}

/**
 * The object state imports a held weapon gives its functions (`WeaponFxState`). `active_camouflage`
 * defaults to 0, not camouflaged (Library 80550ef1, `docs/research/equipment-use-chain.md`: unfed,
 * the camo-gated glows of 12 objects never drew); the biped's fx_camo db3dcddc is 1 - it.
 */
export const WEAPON_OBJECT_IMPORTS = Object.freeze({ age: 0, turned_on: 1, stowed: 0, alive: 1, active_camouflage: 0 })

/**
 * The weapon's runtime heat state its functions import, at rest: cold, not overheated, not venting.
 * The film carries no such state the viewer publishes (the decoder reads `weapon-state-overheated`
 * but does not publish it), and the game's rest state of each is 0. Unfed, a function importing one
 * read its tag default of 1: the Plasma Pistol's vent effect 733238c7 (#b828cf23 imports
 * `is_venting`, #1633514b imports `overheated`) lit the holder's armor whenever the gun was held.
 * `#11caef2b` is murmur3("is_venting") (Library `/api/tools/hash?s=is_venting`); `overheated` and
 * `heat` are keyed by name in the weapons index.
 */
export const WEAPON_RUNTIME_IMPORTS = Object.freeze({ heat: 0, overheated: 0, '#11caef2b': 0 })

/**
 * The engine's constant functions an attachment may name as a scale without the object defining
 * them: `#869186cc` is murmur3("one") (Library `libtool hash one` prints `869186cc one`), the
 * constant 1. The CTF flag scales its nine effects A and B by it, with no functions of its own;
 * unfed, it read 0 and the flag's effects never drew.
 */
export const ENGINE_CONSTANT_IMPORTS = Object.freeze({ '#869186cc': 1 })

/** effectScales are the effect's A and B scales for the weapon state `w` (its functions, `functionValue`). */
export function effectScales(e: IdleEffect, w: WeaponFxState): { scaleA: number; scaleB: number } {
  // A charging effect has no attachment function: it follows the trigger's charge fraction. That its
  // scales are that fraction is INFERRED (the fraction is the exe's, the effect's use of it not traced).
  if (e.charge) return { scaleA: w.charge ?? 0, scaleB: w.charge ?? 0 }
  const imports = { ...ENGINE_CONSTANT_IMPORTS, ...(w.reloading ? e.reloadFunctions : undefined), ready: w.ready ? 1 : 0, is_reloading: w.reloading ? 1 : 0, primary_ammunition: w.ammo ?? 1, camo: 0, ...WEAPON_RUNTIME_IMPORTS, primary_charged: w.charge ?? 0, ...WEAPON_OBJECT_IMPORTS, active_camouflage: w.camo ?? 0, ...(w.carrierFxCamo === undefined ? undefined : { fx_camo: w.carrierFxCamo }) }
  return { scaleA: functionValue(e.functions, imports, e.scaleA), scaleB: functionValue(e.functions, imports, e.scaleB) }
}

/**
 * A reload of the film, on the frame grid: from its start to the later of its last stage and its
 * start plus the reload clip's length, cut at the first shot after its start (a shot ends a reload,
 * as the first-person rig plays it).
 */
export interface ReloadSpan {
  start: number
  lastStage: number
}

/**
 * reloadingAt says whether frame `frame` falls in one of `spans` (sorted by start), the reload
 * lasting `seconds` (the weapon's reload clip; null: only to its last stage), `shots` the holder's
 * shot frames (sorted).
 */
export function reloadingAt(spans: readonly ReloadSpan[], frame: number, fps: number, seconds: number | null, shots: readonly number[]): boolean {
  let i = -1
  for (let k = 0; k < spans.length && spans[k].start <= frame; k++) i = k
  if (i < 0) return false
  const s = spans[i]
  const end = Math.max(s.lastStage, s.start + Math.max(0, seconds ?? 0) * fps)
  if (frame >= end) return false
  for (const t of shots) if (t > s.start && t <= frame) return false
  return true
}

/**
 * What changes a magazine, from the film: a reading (`read`, its rounds), a shot (`shot`, one round), a
 * round a staged reload puts in (`round`, one round, when its round clip ends: the episode's next
 * stage), a one-clip reload that completes (`full`, at the end of the rig's reload clip, no shot or
 * swap before it).
 */
export interface MagazineEvent {
  ms: number
  kind: 'read' | 'shot' | 'round' | 'full'
  rounds?: number
}

/**
 * magazineFraction is the engine's `primary_ammunition` at `ms`: the magazine replayed from the life's
 * spawn (full: a player spawns full) through `events` (sorted by ms): a reading sets it, a shot takes a
 * round (never below 0), a staged round adds one and a completed reload fills it (never above the
 * weapon's `rounds loaded maximum`, `size`); over `size`, in [0, 1]. The film's readings are sparse
 * (match 05dfe4e9: keyframes 8.5 s apart): the shots and reloads since carry the answer, as
 * `magazineAtReload` measured. A weapon of unknown size (an older library, no magazine) reads full.
 */
export function magazineFraction(events: readonly MagazineEvent[], ms: number, size: number | undefined): number {
  if (!size || size <= 0) return 1
  let rounds = size
  for (const e of events) {
    if (e.ms > ms) break
    if (e.kind === 'read') rounds = e.rounds ?? rounds
    else if (e.kind === 'shot') rounds = Math.max(0, rounds - 1)
    else if (e.kind === 'round') rounds = Math.min(size, rounds + 1)
    else rounds = size
  }
  return Math.min(1, Math.max(0, rounds / size))
}

/**
 * needsMagazine: whether any of a weapon's effects reads its magazine fraction (its `magazine`
 * size). `magazineFraction` returns 1 without its events when the size is absent or not positive,
 * so a weapon whose effects carry no size never reads the film's magazine events: a layer may skip
 * replaying them (an allocation, a filter and a sort a frame per holder) for those weapons.
 */
export function needsMagazine(effects: readonly IdleEffect[]): boolean {
  for (const e of effects) if (e.magazine) return true
  return false
}
