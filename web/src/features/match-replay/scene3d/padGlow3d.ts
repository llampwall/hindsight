// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * padGlow3d.ts — THE PADS' GLOW: the lens flares and light cones of each pad kind's effect.
 *
 * The weapon library's index carries `pad_glows` (Go `weapons.PadGlow`, `internal/weapons/pad_glow.go`),
 * one per pad kind, keyed by the Forge object type that places it: the equipment pad (`effe`
 * cf098056) and the grenade dispenser (`effe` 1c491e84, the same parts, its first event without
 * the delay), each played by the pad's Forge kit. Described here on the equipment pad's effect, its events in play
 * order and, per lens flare, its reflections with their fx-* textures. No pad draws its lens flares
 * (`PAD_FLARES`: their source is the pad's base, hidden by the pad's own top); the rest of this
 * note describes how a flare is drawn when one is. The effect loops two
 * events one after the other (`activeEvents`): after a 0.5 s delay, event 0's flare for 0.5 s, then
 * event 1's bluer flare for 1 s; a flare shows only while its event plays. What the tags fix and
 * this draws:
 * - every reflection faces the camera (flag bit 11, world space, unset), centered on the source
 *   (axis offset 0), its texture turned by its rotation offset (degrees), hidden by what stands
 *   nearer the camera;
 * - its size is its radius curve times its X / Y scale curves (the effect part's radius modifier
 *   is not applied, `PAD_LENS_RADIUS_MODIFIER`);
 * - its light is its color curve times its intensity curve (linear RGB) at the
 *   game's strength as it is (`lighting.emissionLevel`), added to the frame;
 * - it fades out between the flare's far fade distances (10 to 20) and between its falloff and
 *   cutoff angles (65 to 80 degrees) of the viewer off the marker's forward axis, linearly
 *   (`padFlareAngleFade`, the game's `lensAngleFade`);
 * - it is dimmed by the share of its occlusion box the map hides from the camera, hidden when all of
 *   it is (`occlusionBoxRadius`, `occlusionVisible`; no "no occlusion test" flag, offset 0).
 * Inferred, not read: the radius unit is world units (as a share of the screen, the flare stayed
 * as large on a far pad as on a near one and buried the pad, unlike the game), and the source sits at
 * the top center of the pad object's box (the effect plays at the device's origin, which the
 * object table does not publish). The game's occlusion is a pixel count of its box; this test is
 * five sight lines through the box. The reflections' modulation and tint power are not drawn (no external
 * color tints these flares).
 */
import * as THREE from 'three'

import { cameraFadeFactor } from './clusteredLights'
import { linkThenShow } from './compileReady3d'
import type { FlashLights } from './flash3d'
import { type FetchJson, IndexField, libraryTexture } from './indexField3d'
import { type BatchedVolume, batchLightVolumes, type LightVolume, type LightVolumeBatch, parseLightVolume } from './lightVolume3d'
import { type LensOcclusion, lensAngleFade } from './lensVisibility3d'
import { emissionLevel } from './lighting'
import { lightAge, lightAt, lightSeed, type ShotLight } from './shotLights3d'

/**
 * The cone's axis: world up. The generator stacks its profiles along its emitter's local +X. The
 * effect's location 54b94882 is `replace` (murmur3), the frame its caller passes: the item placement
 * script (`hsc*` c2cf3cf4, RunClientScript "DisplaySpawnerParticleEffect") plays the glow on the
 * container object at marker `fx_root` (CONST.effectMarkerName). On the weapon pad's device (`mach`
 * fca8a400, model 3269c62f) `fx_root` (c510bc96) sits 0.03 up node 1, turned -90 degrees about Y, so
 * its +X is the model's up (CONFIRMED, `libtool markers fca8a400`).
 */
const CONE_AXIS = new THREE.Vector3(0, 1, 0)

/** One constant-or-curve property as the build writes it (himap `FonctionParticule`). */
interface Curve {
  min: number
  max: number
  color?: [number, number, number]
}

export interface PadReflection {
  texture: string
  /** The texture is sampled through an sRGB view (its bitmap's color space). */
  srgb: boolean
  rotationOffset: number
  /** The reflection's flags (bit 2 "radius scaled by occlusion factor"); 0 when not served. */
  flags?: number
  radius: Curve
  scaleX: Curve
  scaleY: Curve
  intensity: Curve
  color: Curve
}

/**
 * A lens flare's occlusion box (the lens tag's OCCLUSION block, Go `weapons.FlareOcclusion`). The
 * exe (0x14048c56c, 0x14048cc7b-0x14048cca7, 0x14048da6e) sizes the box as reflection `reflection`'s
 * radius times `innerRadius`, then scales it so its size on screen stays within `pixels` (min, max).
 */
export interface FlareOcclusion extends LensOcclusion {
  reflectionRadius: number
  innerRadius: number
  pixels: [number, number]
}

export interface PadFlare {
  /** The lens root's flags (bit 1 "no occlusion test"); 0 when not served. */
  flags?: number
  falloff: [number, number]
  farFade: [number, number]
  nearFade: [number, number]
  /** Null for a build that serves none (an 88 library, a 126 map): the one-ray test. */
  occlusion: FlareOcclusion | null
  reflections: PadReflection[]
}

/** One event of the pad effect: when it plays (seconds) and the flares it creates. */
export interface PadEvent {
  delay: [number, number]
  duration: [number, number]
  flares: PadFlare[]
  /** The light volumes the event's generators draw (the upward cone). */
  volumes: LightVolume[]
}

/**
 * One cheap light of a pad glow (Go `weapons.PadLight`): the light as a shot effect serves it
 * (its event, offset in the effect's frame, color, intensity and radius functions) and its camera
 * distance fade (start, end, game units; gldf +0x94, +0x98).
 */
export type PadLight = ShotLight & { cameraFade: [number, number] }

export interface PadGlowData {
  looping: boolean
  /** The events play together (each from the effect's start) instead of one after the other. */
  parallel: boolean
  events: PadEvent[]
  /** The effect's cheap lights (schema 158; none from an older library). */
  lights?: PadLight[]
}

/** parsePadLights reads a served glow's `shotLights` (malformed entries dropped). */
export function parsePadLights(v: unknown): PadLight[] {
  if (!Array.isArray(v)) return []
  const fn = (f: unknown): boolean => !!f && typeof f === 'object' && typeof (f as { input?: unknown }).input === 'number' && !!(f as { function?: unknown }).function
  return (v as Record<string, unknown>[]).filter((l): l is Record<string, unknown> =>
    !!l && typeof l.event === 'number' && Array.isArray(l.offset) && l.offset.length === 3 && fn(l.color) && fn(l.intensity) && fn(l.radius),
  ).map((l) => ({ ...(l as unknown as ShotLight), cameraFade: pairOf(l.cameraFade) ?? [0, 0] }))
}

/**
 * padLightAt: what pad light `l` (index `li`) adds to the light pool at pad `source` (world, three
 * axes), `seconds` into the effect, seen from `eye`: null past its camera fade or dark. The light
 * sits at its part's offset in the effect's frame, whose +X points up from the pad
 * (`PAD_FLARE_FORWARD`, as the cone's axis), and plays its own functions looping over its event's
 * duration (`lightAge`, as a weapon's idle light) at scales 1 (a pad's effect has no weapon
 * state). Like the cones (`buildKind`), it stays on whatever event plays (INFERRED: the game shows
 * the pad's glow steadily while the weapon is up). Intensity is the pool's `Math.PI x intensity` (`weaponIdleEffects3d`
 * drawLights) times the camera fade; the scene is in game units, so no scale applies.
 */
export function padLightAt(l: PadLight, li: number, source: THREE.Vector3, eye: THREE.Vector3 | null, seconds: number, out: THREE.Vector3, color: THREE.Color): { intensity: number; radius: number } | null {
  // The frame's +X is world up; its other two axes are not read (its location marker is not on
  // the pad's model), so Y and Z go to world X and Z as they are (0 on every weapon pad light:
  // b24d2ea2 offsets 0.25 and 0.2 along X).
  out.set(l.offset[1], l.offset[0], l.offset[2]).add(source)
  const fade = eye ? cameraFadeFactor(l, eye.distanceTo(out)) : 1
  if (fade <= 0) return null
  const x = lightAge(l, seconds, true)
  if (x === null) return null
  const v = lightAt(l, x, 1, 1, {}, lightSeed(li, 0x9ad))
  if (v.radius <= 0 || v.intensity <= 0) return null
  color.setRGB(v.color[0], v.color[1], v.color[2], THREE.LinearSRGBColorSpace)
  return { intensity: Math.PI * v.intensity * fade, radius: v.radius }
}

/**
 * activeEvents: which events are playing `t` seconds into the effect (the lower bounds of their
 * delay and duration: the pad's are fixed). One after the other, each event starts after the
 * previous one ends plus its own delay; a looping effect starts over after the last.
 */
export function activeEvents(g: PadGlowData, t: number): boolean[] {
  const spans: [number, number][] = []
  let at = 0
  for (const e of g.events) {
    const start = (g.parallel ? 0 : at) + e.delay[0]
    const end = start + e.duration[0]
    spans.push([start, end])
    at = g.parallel ? Math.max(at, end) : end
  }
  const cycle = g.parallel ? Math.max(0, ...spans.map((s) => s[1])) : at
  const u = g.looping && cycle > 0 ? ((t % cycle) + cycle) % cycle : t
  return spans.map(([a, b]) => u >= a && u < b)
}

/**
 * The factor on a reflection's radius. The pad effect's lens parts carry a radius modifier of 4
 * (`effe` cf098056, part +0x28, both bounds), but whether it scales a screen-space flare is not
 * known: applied, the star and halo cover most of the view at a few meters and bury the pad's
 * item, unlike the game. Not applied (an inference, open to a better reading).
 */
export const PAD_LENS_RADIUS_MODIFIER = 1

/**
 * The power-up class an equipment pad resolves to (`mapWeaponPads.equipmentPads[].class`, Go
 * `internal/placed`): its placement script plays the gold glow (`effe` 59cedc82), every other class
 * (none included) the blue one (`effe` 1c491e84), CONFIRMED by the Library (b1cdc4ba).
 */
export const POWERUP_CLASS = 'PowerUp'

function curveOf(v: unknown): Curve | null {
  if (!v || typeof v !== 'object') return null
  const c = v as Curve
  if (typeof c.min !== 'number' || typeof c.max !== 'number') return null
  return c
}

function pairOf(v: unknown): [number, number] | null {
  return Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number') ? [v[0], v[1]] : null
}

/** The pads' glows by effect id (unsigned). */
export type PadGlows = ReadonlyMap<number, PadGlowData>

/**
 * parsePadGlows reads `pad_glows` out of the weapon library index: every served glow, keyed by its
 * effect id (null: absent, or no entry readable). An equipment pad picks its glow by the effect its
 * resolved row names (`EquipmentPadRow.glow`).
 */
export function parsePadGlows(doc: unknown): PadGlows | null {
  const list = (doc as { pad_glows?: unknown } | null)?.pad_glows
  if (!Array.isArray(list)) return null
  const out = new Map<number, PadGlowData>()
  for (const e of list as Record<string, unknown>[]) {
    const effect = effectIdOf(e?.effect)
    const g = effect === null || out.has(effect) ? null : parsePadGlow(e)
    if (effect !== null && g) out.set(effect, g)
  }
  return out.size > 0 ? out : null
}

/**
 * The weapon pad's two glows (`pad_glows` entries keyed `weaponPad`, Go `weapons.PadGlow`): the
 * kit `foki 08bdb1d1`'s spawnedParticleFX (`effe` fd507a55) for a Power-tier weapon and its
 * altSpawnedParticleFX (`effe` b24d2ea2) for every other tier, as the pad script picks them
 * (`hsc*` 0b172b6a, CONFIRMED).
 */
export interface WeaponPadGlows {
  power: PadGlowData | null
  other: PadGlowData | null
  /**
   * The power-up pad's (`mach` 418ec009, kit `foki c0729672`): its spawnedParticleFX `effe`
   * 59cedc82, the gold weapon pad glow's parts (schema 103; null from an older library).
   */
  powerup: PadGlowData | null
  /** The served effect id of each kind's entry (debug: `__it3dPadGlowDebug`). */
  effects?: Partial<Record<'power' | 'other' | 'powerup', string>>
}

/** Which of the weapon pad glows a pad draws (`WeaponPadGlows`). */
export type WeaponPadGlowKind = 'power' | 'other' | 'powerup'
const WEAPON_PAD_GLOW_KINDS: readonly ('power' | 'other' | 'powerup')[] = ['power', 'other', 'powerup']

/** parseWeaponPadGlows reads the weapon pad's glows out of the weapon library index (null: none). */
export function parseWeaponPadGlows(doc: unknown): WeaponPadGlows | null {
  const list = (doc as { pad_glows?: unknown } | null)?.pad_glows
  if (!Array.isArray(list)) return null
  const out: WeaponPadGlows = { power: null, other: null, powerup: null }
  const effects: Partial<Record<WeaponPadGlowKind, string>> = {}
  for (const e of list as Record<string, unknown>[]) {
    const kind = WEAPON_PAD_GLOW_KINDS.find((k) => k === e?.weaponPad)
    if (!kind) continue
    out[kind] = parsePadGlow(e)
    if (typeof e.effect === 'string') effects[kind] = e.effect
  }
  if (out.power || out.other || out.powerup) out.effects = effects
  return out.power || out.other || out.powerup ? out : null
}

/**
 * Whether a pad draws its effect's lens flares. No pad does: each draws its effect's light volumes
 * (the upward cones) only. The rule holds for every pad glow this layer draws, because each pad
 * effect places its lens parts at its origin under a location marker the pad's model lacks:
 * - the weapon pads' `effe` fd507a55 (CONFIRMED, `libtool tag fd507a55 -grep parts`): each event's
 *   lens part (`lens` 53eb86ab, 07d3889e) sits 0.01 along the location frame from the origin, and
 *   the location marker 54b94882 is on neither the pad's model (`libtool markers fca8a400`) nor
 *   the device;
 * - the grenade dispenser's and blue equipment pad's `effe` 1c491e84 (CONFIRMED, `libtool tag
 *   1c491e84`): event 0's `lens` c2f90227 and event 1's `lens` 37393001 at relative offset 0 under
 *   location 54b94882, which is not a marker of the dispenser's model `mode` dc52d061 (`libtool
 *   markers f6ff874b -name 54b94882`) nor of the equipment pad's `mode` ec6cf1a4 (`markers
 *   58f5b4af -name 54b94882`).
 * So the origin is the pad's base, and each lens's occlusion box sits at that source (offset
 * distance 0, direction 0) and is depth-tested there. This layer's sight test cannot see the pad's
 * own model, so it drew the star at the pad (the weapon pad's ball at its foot, Jordan 2026-12-06;
 * the grenade dispenser's starburst once the flare drew at its full intensity, 10 for c2f90227's
 * star, 2026-12-09: the game shows neither). The source is the container's `fx_root` (`CONE_AXIS`):
 * on the weapon pad's device it is 0.03 above the model's base, inside a model 0.07 tall (CONFIRMED,
 * `libtool markers fca8a400 -bounds`), so the game's depth test meets the pad's own top before the
 * box (INFERRED: the top's height at the pad's center is not read). Not drawn until the pad model
 * takes part in the sight test.
 */
export const PAD_FLARES = false

/**
 * One weapon pad the glow is drawn on: its source (three axes) and whether its weapon is Power
 * tier; `powerup`, a power-up pad (its own kit's glow, whatever `power` says).
 */
export interface WeaponPadGlowSpot {
  source: THREE.Vector3
  power: boolean
  powerup?: boolean
}

/**
 * padGlowsOn: whether a pickups spot draws a weapon pad glow: an equipment pad whose resolved class
 * (`equipClass`, Go `internal/placed`) is PowerUp (the gold glow, shown while its item is up), or,
 * where no equipment pad stands, a power weapon pad spawner (`slot` 'power', `mach` fca8a400)
 * holding a weapon. Every other equipment pad draws its blue glow through the Forge pad layer
 * (`setEquipmentPads`).
 */
export function padGlowsOn(spot: { slot: string | null; family: string; equipClass?: string }): boolean {
  if (spot.equipClass !== undefined) return spot.equipClass === POWERUP_CLASS
  return spot.slot === 'power' && spot.family !== 'powerup'
}

/** weaponPadGlowKindOf: the glow a weapon or power-up pad draws (`WeaponPadGlows`). */
export function weaponPadGlowKindOf(spot: WeaponPadGlowSpot): WeaponPadGlowKind {
  return spot.powerup ? 'powerup' : spot.power ? 'power' : 'other'
}

/** parsePadGlow reads one served pad glow (null: malformed, or nothing drawable). */
export function parsePadGlow(entry: unknown): PadGlowData | null {
  const g = entry as Record<string, unknown> | null | undefined
  if (!g || !Array.isArray(g.events)) return null
  const events: PadEvent[] = []
  for (const e of g.events as Record<string, unknown>[]) {
    const delay = pairOf(e.delay)
    const duration = pairOf(e.duration)
    if (!delay || !duration) return null
    const volumes = Array.isArray(e.volumes) ? e.volumes.map(parseLightVolume).filter((v): v is LightVolume => v !== null) : []
    events.push({ delay, duration, flares: parseFlares(e.flares), volumes })
  }
  const lights = parsePadLights(g.shotLights)
  if (!events.some((e) => e.flares.length > 0 || e.volumes.length > 0) && lights.length === 0) return null
  return { looping: g.looping === true, parallel: g.parallel === true, events, ...(lights.length > 0 ? { lights } : {}) }
}

/**
 * parsePadFlare reads one served flare (a pad event's `flares[]` entry, or a map-placed lens
 * flare's `lensFlares[<id>]` entry, level_effects.json): null when malformed or without a
 * drawable reflection. Shared so a scenario-placed lens flare (levelLensFlares3d.ts) parses its
 * flare the same way the pad glow does.
 */
export function parsePadFlare(v: unknown): PadFlare | null {
  const f = v as Record<string, unknown> | null | undefined
  if (!f) return null
  const falloff = pairOf(f.falloff)
  const farFade = pairOf(f.farFade)
  const nearFade = pairOf(f.nearFade)
  if (!falloff || !farFade || !nearFade || !Array.isArray(f.reflections)) return null
  const reflections: PadReflection[] = []
  for (const r of f.reflections as Record<string, unknown>[]) {
    const [radius, scaleX, scaleY, intensity, color] = [r.radius, r.scaleX, r.scaleY, r.intensity, r.color].map(curveOf)
    if (typeof r.texture !== 'string' || !radius || !scaleX || !scaleY || !intensity || !color?.color) continue
    reflections.push({ texture: r.texture, srgb: r.srgb === true, rotationOffset: typeof r.rotationOffset === 'number' ? r.rotationOffset : 0, flags: typeof r.flags === 'number' ? r.flags : 0, radius, scaleX, scaleY, intensity, color })
  }
  return reflections.length > 0 ? { flags: typeof f.flags === 'number' ? f.flags : 0, falloff, farFade, nearFade, occlusion: occlusionOf(f.occlusion), reflections } : null
}

function occlusionOf(v: unknown): FlareOcclusion | null {
  const o = v as Record<string, unknown> | null | undefined
  const pixels = pairOf(o?.pixels)
  if (!o || !pixels || typeof o.reflectionRadius !== 'number' || typeof o.innerRadius !== 'number') return null
  const out: FlareOcclusion = { reflectionRadius: o.reflectionRadius, innerRadius: o.innerRadius, pixels }
  if (typeof o.offset === 'number') out.offset = o.offset
  if (typeof o.direction === 'number') out.direction = o.direction
  // Served from library 147 / map build 158 (fix/lens-visibility); an older build has none.
  if (typeof o.reflectionIntensity === 'number') out.reflectionIntensity = o.reflectionIntensity
  const scale = pairOf(o.reflectionScale)
  if (scale) out.reflectionScale = scale
  if (typeof o.falloffFunction === 'number') out.falloffFunction = o.falloffFunction
  return out
}

/**
 * The view height the occlusion box's pixel bounds are measured against. INFERRED: the game counts
 * pixels of its own render target; the viewer's is not handed to this layer, so a 1080-line view stands in.
 */
export const OCCLUSION_VIEW_HEIGHT_PX = 1080
/**
 * How far short of a sample point a sight ray stops: float slack only, so the surface a point lies
 * on does not hide it (the game's box is depth-tested at the source, no margin: occlusion offset 0).
 */
export const FLARE_SIGHT_SLACK_U = 1e-3

/**
 * occlusionBoxRadius: the world radius of `f`'s occlusion box seen from `distance` with a vertical
 * field of view of `fovDeg`: the occluding reflection's radius (in the draw's world units,
 * `PAD_LENS_RADIUS_MODIFIER`) times the inner radius scale, scaled so its diameter on screen stays
 * within the min and max pixels. 0 without a box.
 */
export function occlusionBoxRadius(f: PadFlare, distance: number, fovDeg: number, viewHeightPx = OCCLUSION_VIEW_HEIGHT_PX): number {
  const o = f.occlusion
  if (!o || !(distance > 0)) return 0
  const world = o.reflectionRadius * PAD_LENS_RADIUS_MODIFIER * o.innerRadius
  const pxPerUnit = viewHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2) * distance)
  const px = 2 * world * pxPerUnit
  if (!(px > 0)) return o.pixels[0] > 0 ? o.pixels[0] / (2 * pxPerUnit) : 0
  if (px < o.pixels[0]) return world * (o.pixels[0] / px)
  if (o.pixels[1] > 0 && px > o.pixels[1]) return world * (o.pixels[1] / px)
  return world
}

/** The box's sample points, as (right, up) shares of its radius: its center and four points on its rim. */
const BOX_SAMPLES: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]

/**
 * occlusionVisible: the share (0 to 1) of the occlusion box around `source` that `occluded` does
 * not hide from `eye`: a disc of `radius` facing the eye, sampled at its center and rim. The game
 * counts the box's pixels that pass the depth test (an occlusion query, `RenderLensFlareOcclusionQuds`);
 * these five sight lines stand in for that count (INFERRED: visible share = passed / drawn).
 */
export function occlusionVisible(occluded: FlareOccluded, eye: THREE.Vector3, source: THREE.Vector3, radius: number): number {
  if (!(radius > 0)) return occluded(source) ? 0 : 1
  const view = new THREE.Vector3().subVectors(source, eye).normalize()
  const up = Math.abs(view.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  const right = new THREE.Vector3().crossVectors(view, up).normalize()
  up.crossVectors(right, view).normalize()
  const p = new THREE.Vector3()
  let seen = 0
  for (const [a, b] of BOX_SAMPLES) {
    p.copy(source).addScaledVector(right, a * radius).addScaledVector(up, b * radius)
    if (!occluded(p)) seen++
  }
  return seen / BOX_SAMPLES.length
}

function parseFlares(list: unknown): PadFlare[] {
  if (!Array.isArray(list)) return []
  const flares: PadFlare[] = []
  for (const f of list) {
    const flare = parsePadFlare(f)
    if (flare) flares.push(flare)
  }
  return flares
}

/** 1 below `begin`, 0 past `end`, linear between; 1 when the range is empty (no fade). */
export function fadeOut(x: number, begin: number, end: number): number {
  if (!(end > begin)) return 1
  return Math.min(1, Math.max(0, (end - x) / (end - begin)))
}

/** 0 below `begin`, 1 past `end`, linear between; 1 when the range is empty (no fade). */
export function fadeIn(x: number, begin: number, end: number): number {
  if (!(end > begin)) return 1
  return Math.min(1, Math.max(0, (x - begin) / (end - begin)))
}

/**
 * PAD_FLARE_FORWARD: a pad flare's marker forward axis (Halo local +X), world up. The flare plays in
 * the pad effect's frame, the same frame its cone generator stacks its profiles along (`CONE_AXIS`):
 * the container's `fx_root` marker, whose +X is the device's up (CONFIRMED on the weapon pad device,
 * see `CONE_AXIS`).
 */
export const PAD_FLARE_FORWARD: Readonly<THREE.Vector3> = CONE_AXIS

const toViewerScratch = new THREE.Vector3()
// Scratch for `PadGlow3d.addLights`: no frame allocates.
const PAD_LIGHT_POS = new THREE.Vector3()
const PAD_LIGHT_COLOR = new THREE.Color()

/**
 * padFlareAngleFade: the game's angle fade (`lensAngleFade`) of a flare at `source` whose marker faces
 * unit `forward`, seen from `eye`: the marker's forward against unit(eye - source), never the camera's
 * view direction. 1 when the eye is at the source.
 */
export function padFlareAngleFade(f: PadFlare, forward: Readonly<THREE.Vector3>, source: THREE.Vector3, eye: THREE.Vector3): number {
  const toViewer = toViewerScratch.subVectors(eye, source)
  const d = toViewer.length()
  if (!(d > 0)) return 1
  return lensAngleFade(forward as THREE.Vector3, toViewer.divideScalar(d), f.falloff[0], f.falloff[1])
}

/**
 * flareWeight: how much of a flare shows from distance `distance` with angle fade `angleFade`
 * (`padFlareAngleFade`): its far fade, its near fade, and the angle fade.
 */
export function flareWeight(f: PadFlare, distance: number, angleFade: number): number {
  return fadeOut(distance, f.farFade[0], f.farFade[1]) * fadeIn(distance, f.nearFade[0], f.nearFade[1]) * angleFade
}

/** A Forge object as the layer's table publishes it (game axes). */
interface PlacedObject {
  type: number
  min: [number, number, number]
  max: [number, number, number]
}

/**
 * One equipment pad of the map as the server resolves it (`mapWeaponPads.equipmentPads[]`, Go
 * `replay.EquipmentPadDTO`): its Forge type, its position (game axes), its final class and the glow
 * effect its placement script picks from that class.
 */
export interface EquipmentPadRow {
  forgeType: string
  x: number
  y: number
  z: number
  class: string
  glow: string
  /** A lit spawner of this match stands at this pad (Go `EquipmentPadDTO.InFilm`). */
  inFilm?: boolean
}

/**
 * rowExists: whether a resolved equipment pad is spawned in this match. A map row only says the object
 * is placed in the map; whether the mode spawns it is not decoded yet (the Library's next unit adds an
 * `exists` column, which replaces this). Until then the film is the evidence: the pad exists when the
 * film itself has a pad at it (`inFilm`). Live Fire's Grappleshot Classic spawn #96 on 19628ee2 is
 * placed but never spawned, and drew a glow on empty floor.
 */
export function rowExists(row: EquipmentPadRow): boolean {
  return row.inFilm === true
}

/** effectIdOf: an 8-hex effect id as a number (null: not one). */
export function effectIdOf(v: unknown): number | null {
  return typeof v === 'string' && /^[0-9a-f]{8}$/i.test(v) ? parseInt(v, 16) >>> 0 : null
}

/** A pad's object within this distance (game units, horizontal) of its row is that pad's model. */
const PAD_OBJECT_MATCH_U = 1

/**
 * equipmentPadSources: per glow effect, the sources (three axes) of the equipment pads that draw it
 * through the Forge pad layer: every resolved row that exists in this match (`rowExists`) except a
 * PowerUp one (its gold glow is drawn on its
 * spawner while its item is up, `padGlowsOn`). A source sits at the top center of the pad's own
 * object in the layer's table (same Forge type, within PAD_OBJECT_MATCH_U), else at the row's origin.
 */
export function equipmentPadSources(rows: readonly EquipmentPadRow[], objects: unknown): Map<number, THREE.Vector3[]> {
  const out = new Map<number, THREE.Vector3[]>()
  const table = Array.isArray(objects) ? (objects as PlacedObject[]) : []
  for (const r of rows) {
    const effect = effectIdOf(r.glow)
    if (effect === null || r.class === POWERUP_CLASS || !rowExists(r)) continue
    const type = effectIdOf(r.forgeType)
    let source: THREE.Vector3 | null = null
    for (const o of table) {
      if (type === null || (o?.type >>> 0) !== type || !Array.isArray(o.min) || !Array.isArray(o.max)) continue
      const x = (o.min[0] + o.max[0]) / 2
      const y = (o.min[1] + o.max[1]) / 2
      if (Math.hypot(x - r.x, y - r.y) > PAD_OBJECT_MATCH_U) continue
      // game (x, y, z up) to three (x, z up, -y)
      source = new THREE.Vector3(x, o.max[2], -y)
      break
    }
    source ??= new THREE.Vector3(r.x, r.z, -r.y)
    const list = out.get(effect) ?? []
    list.push(source)
    out.set(effect, list)
  }
  return out
}

/** Sight test: true when the map hides `target` from the camera. */
export type FlareOccluded = (target: THREE.Vector3) => boolean

/**
 * A source's occlusion is tested every OCCLUSION_EVERY view frames, the sources staggered across
 * them, and held in between: a test is a ray through the map's surfaces (about 5.9 ms a frame for
 * every lit flare on Empyrean, tested each frame). A flare thus turns on or off up to
 * OCCLUSION_EVERY - 1 frames late; a camera move past OCCLUSION_JUMP_U (a cut, a seek) tests again
 * at once.
 */
export const OCCLUSION_EVERY = 3
/** A camera move past this many units (a cut, a seek) tests a source's occlusion again at once. */
export const OCCLUSION_JUMP_U = 1
/** An eye within this squared distance of the last test's has not moved: its answer stands. */
export const STILL_EYE_U2 = 1e-8

interface Occlusion {
  /** The visible share of the occlusion box (`occlusionVisible`). */
  visible: number
  /** Where the camera stood at the test. */
  from: THREE.Vector3
}

/**
 * ADD_LIGHT: a flare sprite's material parameters (additive, depth-tested, screen-facing,
 * unaffected by fog). Shared with a scenario-placed lens flare (levelLensFlares3d.ts), which draws
 * with the same blending.
 */
export const ADD_LIGHT: Partial<THREE.SpriteMaterialParameters> = {
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendEquation: THREE.AddEquation,
  depthTest: true,
  depthWrite: false,
  transparent: true,
  sizeAttenuation: true,
  fog: false,
}

/** Drawn after the world and the action (screen-space light). Shared with levelLensFlares3d.ts. */
export const FLARE_RENDER_ORDER = 900

/** One pad kind's glow and the pads it is drawn on. */
interface Kind {
  data: PadGlowData
  sources: THREE.Vector3[]
  /** Per source, the weapon pad index whose spawned state shows it (weapon pad kinds only). */
  pads?: number[]
}

interface Drawn {
  /** The pad kind (index in the built kinds) and its effect event that creates this flare. */
  kind: number
  event: number
  /** The weapon pad index whose spawned state shows it; -1 for a Forge pad (always shown). */
  pad: number
  sprite: THREE.Sprite
  flare: PadFlare
  reflection: PadReflection
  source: THREE.Vector3
  light: THREE.Color
}

/** The pads' glows: built once the library's entry and the layer's pads are both known. */
export class PadGlow3d {
  private readonly field: IndexField<PadGlows>
  private readonly base: string
  readonly root = new THREE.Group()
  private readonly textures = new Map<string, THREE.Texture>()
  private readonly materials: THREE.SpriteMaterial[] = []
  private drawn: Drawn[] = []
  /**
   * The cones, one batch per material (`batchLightVolumes`): every cone of a material draws in one
   * draw (the Recharge census, 2026-12-13: 32 cone meshes, one material, 32 draws). Per batch, per
   * cone, the weapon pad index whose spawned state shows it (-1: a Forge pad's).
   */
  private volumes: { batch: LightVolumeBatch; pads: number[] }[] = []
  /** The cones `buildKind` collects, batched once every kind is built (`batchVolumes`). */
  private pendingCones: { cone: BatchedVolume; pad: number }[] = []
  /** Per weapon pad index, whether its weapon is spawned this frame (`setWeaponPadsShown`). */
  private weaponShown: readonly boolean[] = []
  private objects: unknown = null
  /** The map's resolved equipment pads (`setEquipmentPads`); null: not known yet. */
  private equipmentPads: readonly EquipmentPadRow[] | null = null
  /** Every pad's source, all kinds together (each source's slot staggers its occlusion tests). */
  private sources: THREE.Vector3[] = []
  private kinds: Kind[] = []
  private built = false
  private readonly toSource = new THREE.Vector3()
  /** Each source's last occlusion test, and the view frames counted for the stagger. */
  private readonly occlusion = new Map<THREE.Vector3, Occlusion>()
  private tick = 0

  private readonly fetchJson?: FetchJson

  constructor(scene: THREE.Scene, base: string, fetchJson?: FetchJson) {
    this.base = base
    this.fetchJson = fetchJson
    this.field = new IndexField(base, parsePadGlows, fetchJson)
    this.root.name = 'pad-glow'
    scene.add(this.root)
  }

  /**
   * prepareWeaponPads builds, at load, the weapon pads' glows (`WeaponPadGlows`) on `pads`, hidden
   * until their weapon is spawned (`setWeaponPadsShown`), so the warm-up compiles them; an instance
   * used this way draws no Forge pad (no `setObjects`). Returns the root for the warm-up, null when
   * the library has no weapon pad glow or the match no weapon pad.
   */
  async prepareWeaponPads(pads: readonly WeaponPadGlowSpot[]): Promise<THREE.Object3D | null> {
    if (this.built || pads.length === 0) return null
    const field = new IndexField(this.base, parseWeaponPadGlows, this.fetchJson)
    const glows = await field.read()
    field.dispose()
    if (!glows || this.built) return null
    this.built = true
    this.kinds = []
    this.weaponPadKinds = pads.map((p) => {
      const kind = weaponPadGlowKindOf(p)
      return { kind, effect: glows.effects?.[kind] ?? null, found: glows[kind] !== null }
    })
    for (const kind of WEAPON_PAD_GLOW_KINDS) {
      const data = glows[kind]
      if (!data) continue
      const sources: THREE.Vector3[] = []
      const indices: number[] = []
      pads.forEach((p, i) => {
        if (weaponPadGlowKindOf(p) === kind) {
          sources.push(p.source)
          indices.push(i)
        }
      })
      if (sources.length > 0) this.kinds.push({ data, sources, pads: indices })
    }
    this.sources = this.kinds.flatMap((k) => k.sources)
    for (const [kind, k] of this.kinds.entries()) this.buildKind(kind, k)
    this.batchVolumes()
    // Made at load, before the warm-up: hidden until its pad's weapon is spawned, never linked late.
    for (const v of this.volumes) v.batch.mesh.visible = false
    return this.drawn.length > 0 || this.volumes.length > 0 ? this.root : null
  }

  /**
   * prepare builds, at load, the Forge pads' glows on the layer's objects (`setObjects`), sprites
   * hidden until their first `update`, so the warm-up compiles and draws them. Built at the first
   * update instead, the root was made after the warm-up (Live Fire deb8c6b1, 2026-12-02: `pad-glow`
   * made at the countdown). Returns the root for the warm-up, null when nothing is drawn.
   */
  async prepare(): Promise<THREE.Object3D | null> {
    if (this.built || !this.objects || !this.equipmentPads) return null
    const glows = await this.field.read()
    if (!glows || this.built || !this.objects || !this.equipmentPads) return null
    this.build(glows, false)
    return this.drawn.length > 0 || this.volumes.length > 0 ? this.root : null
  }

  /** Per weapon pad index (`prepareWeaponPads`), the glow kind it drew, its effect and whether it was served. */
  private weaponPadKinds: { kind: WeaponPadGlowKind; effect: string | null; found: boolean }[] = []

  /**
   * debugWeaponPads: per weapon pad index (`prepareWeaponPads`), the glow it looked up and what was
   * built and shown for it this frame (plain values, for `window.__it3dPadGlowDebug`).
   */
  debugWeaponPads(): { kind: string; effect: string | null; found: boolean; volumes: number; visible: number; shown: boolean }[] {
    return this.weaponPadKinds.map((k, i) => {
      let volumes = 0
      let visible = 0
      for (const { batch, pads } of this.volumes) {
        pads.forEach((pad, c) => {
          if (pad !== i) return
          volumes++
          if (batch.mesh.visible && batch.drawn[c] > 0) visible++
        })
      }
      return { ...k, volumes, visible, shown: this.weaponShown[i] === true }
    })
  }

  /** setWeaponPadsShown: per weapon pad index (`prepareWeaponPads`), whether its weapon is spawned now. */
  setWeaponPadsShown(shown: readonly boolean[]): void {
    this.weaponShown = shown
  }

  private padShown(pad: number): boolean {
    return pad < 0 || this.weaponShown[pad] === true
  }

  /**
   * addLights hands the light pool (`FlashLights`, a fixed set of point lights made with the
   * scene's lighting: no new program when one turns on) each shown pad's cheap lights
   * (`padLightAt`), `seconds` into the effect, seen from `eye`. Call it inside the pool's
   * begin/end window (`ActionSceneContext.moreFlashes`); the root hidden (the top view) adds none.
   * Returns how many lights it added (tests, debug).
   */
  addLights(flashes: FlashLights, eye: THREE.Vector3 | null, seconds: number): number {
    if (!this.root.visible) return 0
    let n = 0
    for (const k of this.kinds) {
      const lights = k.data.lights
      if (!lights?.length) continue
      k.sources.forEach((source, s) => {
        if (!this.padShown(k.pads?.[s] ?? -1)) return
        lights.forEach((l, li) => {
          const v = padLightAt(l, li, source, eye, seconds, PAD_LIGHT_POS, PAD_LIGHT_COLOR)
          if (!v) return
          flashes.add(PAD_LIGHT_POS, PAD_LIGHT_COLOR, v.intensity, v.radius)
          n++
        })
      })
    }
    return n
  }

  /** setEquipmentPads takes the map's resolved equipment pads (`mapWeaponPads.equipmentPads`). */
  setEquipmentPads(rows: readonly EquipmentPadRow[] | null): void {
    this.equipmentPads = rows
  }

  /** setObjects takes the posed layer's object table (null: no layer, no glow). */
  setObjects(objects: unknown): void {
    this.objects = objects
    this.clear()
  }

  /**
   * update places and weighs every flare for `camera` as placed this frame, `seconds` into the
   * replay (the pads' effect runs from the replay's start, an inference: when the game started it
   * is not published).
   */
  update(camera: THREE.PerspectiveCamera, seconds: number, occluded: FlareOccluded): void {
    if (!this.built) {
      const glows = this.field.get()
      if (!glows || !this.objects || !this.equipmentPads) return
      this.build(glows)
    }
    const active = this.kinds.map((k) => activeEvents(k.data, seconds))
    const inputs = { systemAge: seconds }
    for (const { batch, pads } of this.volumes) batch.update(camera.position, inputs, (c) => this.padShown(pads[c]))
    const visible = new Map<THREE.Vector3, number>()
    this.tick++
    for (const d of this.drawn) {
      this.toSource.subVectors(d.source, camera.position)
      const distance = this.toSource.length()
      const show = active[d.kind][d.event] && this.padShown(d.pad)
      let w = show ? flareWeight(d.flare, distance, padFlareAngleFade(d.flare, PAD_FLARE_FORWARD, d.source, camera.position)) : 0
      if (w > 0) {
        let v = visible.get(d.source)
        if (v === undefined) visible.set(d.source, (v = this.visibleNow(d.source, camera.position, occluded, occlusionBoxRadius(d.flare, distance, camera.fov))))
        w *= v
      }
      d.sprite.visible = w > 0
      if (w <= 0) continue
      const r = d.reflection
      const radius = r.radius.max * PAD_LENS_RADIUS_MODIFIER
      // World units: the sprite spans its scale. It stands its own radius toward the camera so the
      // pad's surface does not cut it, while whatever is nearer (the held weapon, a wall) hides it.
      d.sprite.scale.set(2 * radius * r.scaleX.max, 2 * radius * r.scaleY.max, 1)
      d.sprite.position.copy(d.source).addScaledVector(this.toSource, -Math.min(radius, distance / 2) / Math.max(distance, 1e-6))
      ;(d.sprite.material as THREE.SpriteMaterial).color.copy(d.light).multiplyScalar(w)
    }
  }

  /**
   * visibleNow: the visible share of the source's occlusion box (`occlusionVisible`, of world
   * radius `radius`), tested on its staggered frame or after a camera jump, else the last answer;
   * never again from an eye that has not moved (the surfaces it tests are static).
   */
  private visibleNow(source: THREE.Vector3, eye: THREE.Vector3, occluded: FlareOccluded, radius: number): number {
    const last = this.occlusion.get(source)
    if (last && last.from.distanceToSquared(eye) <= STILL_EYE_U2) return last.visible
    const slot = Math.max(0, this.sources.indexOf(source))
    if (last && (this.tick + slot) % OCCLUSION_EVERY !== 0 && last.from.distanceToSquared(eye) <= OCCLUSION_JUMP_U * OCCLUSION_JUMP_U) return last.visible
    const visible = occlusionVisible(occluded, eye, source, radius)
    if (last) {
      last.visible = visible
      last.from.copy(eye)
    } else {
      this.occlusion.set(source, { visible, from: eye.clone() })
    }
    return visible
  }

  /** build makes the Forge pads' glows; `late` (after the warm-up) shows them once their programs linked. */
  private build(glows: PadGlows, late = true): void {
    this.built = true
    this.kinds = []
    // Each equipment pad draws the glow its resolved row names (Go `internal/placed`), nothing else.
    for (const [effect, sources] of equipmentPadSources(this.equipmentPads ?? [], this.objects)) {
      const data = glows.get(effect)
      if (data && sources.length > 0) this.kinds.push({ data, sources })
    }
    this.sources = this.kinds.flatMap((k) => k.sources)
    for (const [kind, k] of this.kinds.entries()) this.buildKind(kind, k)
    this.batchVolumes()
    // Built at its first update, after the load's warm-up: its programs link off the main thread
    // and the glows show once they are ready, instead of linking inside a draw (the flare sprite
    // held the first frames after ready for 1.9 s on Empyrean, 2026-11-30). Built at load
    // (`prepare`), the warm-up compiles them instead.
    if (late) this.root.visible = linkThenShow(this.root, () => { this.root.visible = true }, false, 'pad-glow')
  }

  private buildKind(kind: number, { data, sources, pads }: Kind, flares = PAD_FLARES): void {
    // The cone's generators are created by their events and kept through the loop (an inference:
    // the game shows the cone steadily), so they are drawn whatever event plays.
    for (const [s, source] of sources.entries()) {
      for (const e of data.events) for (const v of e.volumes) {
        this.pendingCones.push({ cone: { volume: v, origin: source, axis: CONE_AXIS }, pad: pads?.[s] ?? -1 })
      }
    }
    if (!flares) return
    for (const [s, source] of sources.entries()) {
      const pad = pads?.[s] ?? -1
      for (const [event, { flares }] of data.events.entries()) for (const flare of flares) {
        for (const reflection of flare.reflections) {
          const c = reflection.color.color!
          // The game's strength as it is (`emissionLevel`), as every other game glow is drawn.
          const light = new THREE.Color().setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace).multiplyScalar(emissionLevel(reflection.intensity.max))
          const material = new THREE.SpriteMaterial({ ...ADD_LIGHT, map: this.texture(reflection.texture, reflection.srgb), rotation: THREE.MathUtils.degToRad(reflection.rotationOffset) })
          this.materials.push(material)
          const sprite = new THREE.Sprite(material)
          sprite.position.copy(source)
          sprite.renderOrder = FLARE_RENDER_ORDER
          sprite.frustumCulled = false
          sprite.visible = false
          this.root.add(sprite)
          this.drawn.push({ kind, event, pad, sprite, flare, reflection, source, light })
        }
      }
    }
  }

  /**
   * batchVolumes draws the cones every kind collected (`buildKind`) as one mesh per material, all
   * kinds together (cones of different kinds with one material key share one material already).
   * Each batch keeps the `pad-glow` name, so the draw census names it.
   */
  private batchVolumes(): void {
    const pending = this.pendingCones
    this.pendingCones = []
    for (const { batch, members } of batchLightVolumes(pending.map((p) => p.cone))) {
      batch.mesh.name = 'pad-glow'
      batch.mesh.renderOrder = FLARE_RENDER_ORDER - 1
      this.root.add(batch.mesh)
      this.volumes.push({ batch, pads: members.map((i) => pending[i].pad) })
    }
  }

  private texture(file: string, srgb: boolean): THREE.Texture {
    let tex = this.textures.get(file)
    if (!tex) {
      tex = libraryTexture(`${this.base}/${file}`, (err) => console.warn('replay 3D: pad glow texture unavailable', file, err))
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
      this.textures.set(file, tex)
    }
    return tex
  }

  private clear(): void {
    this.occlusion.clear()
    for (const { batch } of this.volumes) {
      this.root.remove(batch.mesh)
      batch.dispose()
    }
    this.volumes = []
    this.pendingCones = []
    for (const d of this.drawn) this.root.remove(d.sprite)
    for (const m of this.materials) m.dispose()
    this.materials.length = 0
    this.drawn = []
    this.kinds = []
    this.sources = []
    this.built = false
  }

  dispose(): void {
    this.clear()
    this.root.removeFromParent()
    this.field.dispose()
    for (const t of this.textures.values()) t.dispose()
    this.textures.clear()
  }
}
