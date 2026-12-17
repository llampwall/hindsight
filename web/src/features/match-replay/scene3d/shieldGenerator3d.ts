// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldGenerator3d.ts — THE SPARTAN SHIELD'S IMPACT, as the game's own effect generator draws it.
 *
 * The weapon library's index carries `shield_hit` (Go `weapons.ShieldGenerator`): the parameters of
 * the shield's third-person impact generator (`efge` 70e04608, named by the Spartan's model), read
 * from its material at build time, and the textures it samples (`fx-*.png`, decoded from the
 * game's bitmaps at build time). Its pixel shader (DXIL, disassembled) composes, with N.V the
 * facing ratio, uv the mesh's texture coordinates, t the game time:
 *
 *   edge   = band(N.V; edge radii)^4               pmask = band(N.V; plasma radii)
 *   p1     = noise1(uv*tile*scale1 + t*speed*(1/12, 1/13))^sharp0 * intensity0
 *   p2     = noise2(uv*tile*scale2 + t*speed*(-1/11, 1/17))^sharp1 * intensity1
 *   plasma = blend(p1, p2), mode 0: saturate(1 - |p1 - p2|)^mix(centerSharpness, edgeSharpness, pmask)
 *   hit    = saturate(1 - |p - impact| / hitRadius) * hitColor * hitIntensity
 *   out    = edge*edgeColor + flatColor + (mix(centerColor, plasmaEdgeColor, pmask) + hit) * plasma
 *
 * added over the scene (the generator's blend mode). For the shield impact the noise is the
 * game's hex grid, the second noise a white default texture, the edge and plasma intensities are
 * constants of 0: what shows is the hit color through the hex pattern, the pattern alone where the
 * body faces the camera, solid toward its silhouette (the exponent goes to 0 at grazing angles).
 *
 * The hit intensity and the hit radius are GPU functions of the time since the impact (times
 * `inverseHitTime`), their curves read from the tag (`GeneratorProperty.curve`, `evalCurve`): for
 * the shield impact, 90 at the impact, ~19 at 0.10 s, 0 at 1 s, over a radius of 0.1 u shrinking to
 * 0.05 u. Each hit is its own generator, drawn additively: overlapping hits add up
 * (`shieldImpacts3d` places them, `bodyShell3d` draws them).
 *
 * The composed color leaves the pixel shader in HDR times its exposure term (`shieldExposure`,
 * f863791a lines 732-747); the view's exposure, bloom and tone map do the rest, as for every other
 * material (infinite-library 4a6d686, docs/SOLVED.md "Shield overlay").
 *
 * NOT decoded (stated, not guessed):
 *  - the override color slots are engine runtime colors (`slotColor`): slot 3, Team Color, takes
 *    the player's team color; slots 1, 2 and 4 stand in as white;
 *  - pvAltExposure, a runtime value: the view's own exposure stands in for it (INFERRED).
 */
import * as THREE from 'three'

import { IndexField, libraryTexture, libraryTextureLoaded, type FetchJson } from './indexField3d'
import type { IdleFunction } from './weaponIdleEffects3dModel'

/** A GPU property: a constant, or a function of an engine input, with its curve when it was read. */
export interface GeneratorProperty {
  constant?: number
  input?: string
  curve?: GeneratorCurve
  /**
   * The curve's value is then added to (1) or multiplied by (2) the input `combineInput` (schema 77;
   * the health pass's intensities are their curve of effectScaleA times effectScaleA).
   */
  combine?: number
  combineInput?: string
}

/** One segment of a curve (Go `weapons.CurveSegment`). */
export interface CurveSegment {
  kind: 'identity' | 'constant' | 'linear' | 'power' | 'cubic'
  domainMax: number
  c: [number, number, number, number]
}

/**
 * A function property's curve (Go `weapons.GeneratorCurve`), evaluated as the game's compute shader
 * does (`evalCurve`).
 */
export interface GeneratorCurve {
  rangeMin: number
  rangeMax: number
  saturate: boolean
  segments: CurveSegment[]
}

/**
 * A color property (Go `weapons.ShieldColor`): a property plus the color table entries it reads. A
 * constant color is table entry `from`; a function color maps its value onto the table from `from`
 * to `to` (`colorAt`).
 */
export interface GeneratorColor extends GeneratorProperty {
  from: number
  to: number
}

export interface GeneratorTexture {
  file: string
  srgb: boolean
}

/** The generator's parameters, by the shader's names (Go `weapons.ShieldGenerator`). */
export interface ShieldGenerator {
  generator: string
  additive: boolean
  /**
   * The generator material's alpha blend mode (efge generator +0x64; schema 125): 1 additive, 9 add
   * source times source alpha. Absent from an older library (`additive` then says 1 or not).
   */
  alphaBlendMode?: number
  /** The generator's "Double sided" flag (generator +0x04 bit 1; schema 125). */
  doubleSided?: boolean
  tintInsteadOfReplace: boolean
  edgeColorMode: number
  plasmaCenterColorMode: number
  plasmaEdgeColorMode: number
  hitColorMode: number
  flatColorMode: number
  edgeGlowIntensity: GeneratorProperty
  plasmaCenterIntensity: GeneratorProperty
  plasmaEdgeIntensity: GeneratorProperty
  flatColorIntensity: GeneratorProperty
  extrusionDistance: GeneratorProperty
  oscillationAmplitude: GeneratorProperty
  hitIntensity: GeneratorProperty
  hitRadius: GeneratorProperty
  colorOverrideDesaturation: GeneratorProperty
  /** Scales the time since the impact (s) into the `impactTime` input. */
  inverseHitTime: number
  flatColor: [number, number, number]
  edgeOuterFadeRadius: number
  edgeInnerFadeRadius: number
  edgeScaleOuter: number
  edgeScaleInner: number
  noiseBlendMode: number
  plasma0Intensity: number
  plasma0Sharpness: number
  noise1UScale: number
  noise1VScale: number
  plasma1Intensity: number
  plasma1Sharpness: number
  noise2UScale: number
  noise2VScale: number
  plasmaTileScale: number
  plasmaScrollSpeed: number
  plasmaEdgeSharpness: number
  plasmaCenterSharpness: number
  plasmaOuterFadeRadius: number
  plasmaInnerFadeRadius: number
  plasmaEdgeScaleInner: number
  plasmaEdgeScaleOuter: number
  /** The oscillation's noise scale and scroll (absent from a library built before schema 34). */
  oscillationTextureScale?: number
  oscillationScrollSpeed?: number
  useHitBlob: boolean
  exposureAmount: number
  noise1: GeneratorTexture
  noise2: GeneratorTexture
  hitBlob: GeneratorTexture
  /** The color properties and their table (absent from a library built before schema 26). */
  edgeGlowColor?: GeneratorColor
  plasmaColor?: GeneratorColor
  plasmaEdgeColor?: GeneratorColor
  impactColor?: GeneratorColor
  colors?: [number, number, number][]
}

/** The shield impact ready to draw: its parameters and its two noise textures. */
export interface ShieldHitLook {
  gen: ShieldGenerator
  noise1: THREE.Texture
  noise2: THREE.Texture
}

const NUMBER_FIELDS = [
  'edgeColorMode', 'plasmaCenterColorMode', 'plasmaEdgeColorMode', 'hitColorMode', 'flatColorMode',
  'edgeOuterFadeRadius', 'edgeInnerFadeRadius', 'edgeScaleOuter', 'edgeScaleInner', 'noiseBlendMode',
  'plasma0Intensity', 'plasma0Sharpness', 'noise1UScale', 'noise1VScale', 'plasma1Intensity', 'plasma1Sharpness',
  'noise2UScale', 'noise2VScale', 'plasmaTileScale', 'plasmaScrollSpeed', 'plasmaEdgeSharpness',
  'plasmaCenterSharpness', 'plasmaOuterFadeRadius', 'plasmaInnerFadeRadius', 'plasmaEdgeScaleInner',
  'plasmaEdgeScaleOuter', 'exposureAmount', 'inverseHitTime',
] as const
const PROPERTY_FIELDS = [
  'edgeGlowIntensity', 'plasmaCenterIntensity', 'plasmaEdgeIntensity', 'flatColorIntensity', 'extrusionDistance',
  'oscillationAmplitude', 'hitIntensity', 'hitRadius', 'colorOverrideDesaturation',
] as const
const TEXTURE_FIELDS = ['noise1', 'noise2', 'hitBlob'] as const

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

const SEGMENT_KINDS = new Set(['identity', 'constant', 'linear', 'power', 'cubic'])

function isCurve(v: unknown): v is GeneratorCurve {
  if (!isRecord(v) || typeof v.rangeMin !== 'number' || typeof v.rangeMax !== 'number' || typeof v.saturate !== 'boolean') return false
  if (!Array.isArray(v.segments) || v.segments.length === 0) return false
  return v.segments.every((s: unknown) => isRecord(s) && typeof s.kind === 'string' && SEGMENT_KINDS.has(s.kind) &&
    typeof s.domainMax === 'number' && Array.isArray(s.c) && s.c.length === 4 && s.c.every((k: unknown) => typeof k === 'number'))
}

function isProperty(v: unknown): v is GeneratorProperty {
  return isRecord(v) && (v.constant === undefined || typeof v.constant === 'number') &&
    (v.input === undefined || typeof v.input === 'string') && (v.curve === undefined || isCurve(v.curve)) &&
    (v.combine === undefined || typeof v.combine === 'number') && (v.combineInput === undefined || typeof v.combineInput === 'string')
}

const COLOR_FIELDS = ['edgeGlowColor', 'plasmaColor', 'plasmaEdgeColor', 'impactColor'] as const

function isColor(v: unknown): boolean {
  return isProperty(v) && isRecord(v) && typeof v.from === 'number' && typeof v.to === 'number'
}

function isColorTable(v: unknown): boolean {
  return Array.isArray(v) && v.every((c: unknown) => Array.isArray(c) && c.length === 3 && c.every((k: unknown) => typeof k === 'number'))
}

/** parseShieldHit reads `shield_hit` out of the weapon library index (null: absent or malformed). */
export function parseShieldHit(doc: unknown): ShieldGenerator | null {
  return parseGenerator(doc, 'shield_hit')
}


function parseGenerator(doc: unknown, key: string): ShieldGenerator | null {
  if (!isRecord(doc)) return null
  return generatorOf(doc[key])
}

/** generatorOf: `g` as a shield generator entry, null when malformed. */
function generatorOf(g: unknown): ShieldGenerator | null {
  if (!isRecord(g) || typeof g.generator !== 'string') return null
  if (NUMBER_FIELDS.some((k) => typeof g[k] !== 'number')) return null
  if (PROPERTY_FIELDS.some((k) => !isProperty(g[k]))) return null
  if (TEXTURE_FIELDS.some((k) => !isRecord(g[k]) || typeof (g[k] as Record<string, unknown>).file !== 'string')) return null
  if (!Array.isArray(g.flatColor) || g.flatColor.length !== 3) return null
  // The colors are optional (an older library has none); present, they must be well formed.
  if (COLOR_FIELDS.some((k) => g[k] !== undefined && !isColor(g[k]))) return null
  if (g.colors !== undefined && !isColorTable(g.colors)) return null
  return g as unknown as ShieldGenerator
}

/**
 * The shield's events past the hit (Go `weapons.ShieldEvents`, infinite-library c8fdc47, its
 * docs/SOLVED.md "Shield overlay", the trigger table): the "shield" damage section's stun and
 * recharge times, and per event its effect, the marker it plays at, its shield generators and the
 * delay and duration (s, bounds) of the effect event that holds the first of them.
 */
export interface ShieldEventEntry {
  effect: string
  marker?: string
  generators: ShieldGenerator[]
  delay: [number, number]
  duration: [number, number]
}
export interface ShieldEventsEntry {
  stunTime: number
  stunDuration: number
  rechargeTime: number
  events: Record<string, ShieldEventEntry>
  /** The biped's health attachment, null in a library before schema 77. */
  health: ShieldHealthEntry | null
  /**
   * The biped's always-on attachment (Go `ShieldEvents.Fill`, schema 125): effe 661d5f3e, efge
   * 29e3893e, scale A a function with no import (its default, 1); null in an older library.
   */
  fill: ShieldHealthEntry | null
}

/**
 * The events the body draws a generator for (the depleted loop is particles only); camo is the Active
 * Camo activate effect's (effe b6c254ee, Go `weapons.ShieldEventCamo`), played from each camo use.
 */
export const SHIELD_EVENTS = ['break', 'recharge', 'overshield', 'despawn', 'camo'] as const
export type ShieldEventName = (typeof SHIELD_EVENTS)[number]

const isPair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every((k) => typeof k === 'number')

/** parseShieldEvents reads `shield_events` out of the weapon library index (null: absent or malformed). */
export function parseShieldEvents(doc: unknown): ShieldEventsEntry | null {
  if (!isRecord(doc)) return null
  const s = doc.shield_events
  if (!isRecord(s) || !isRecord(s.events)) return null
  if (typeof s.stunTime !== 'number' || typeof s.stunDuration !== 'number' || typeof s.rechargeTime !== 'number') return null
  const events: Record<string, ShieldEventEntry> = {}
  for (const [name, e] of Object.entries(s.events)) {
    if (!isRecord(e) || typeof e.effect !== 'string' || !Array.isArray(e.generators) || !isPair(e.delay) || !isPair(e.duration)) return null
    if (e.marker !== undefined && typeof e.marker !== 'string') return null
    const generators = e.generators.map(generatorOf)
    if (generators.some((g) => g === null)) return null
    events[name] = { effect: e.effect, marker: e.marker, generators: generators as ShieldGenerator[], delay: e.delay, duration: e.duration }
  }
  return { stunTime: s.stunTime, stunDuration: s.stunDuration, rechargeTime: s.rechargeTime, events, health: healthOf(s.health), fill: healthOf(s.fill) }
}

/**
 * The biped's health attachment (Go `weapons.ShieldHealth`, schema 77): a shield generator pass
 * over the body's own meshes (and the first-person arms), its effect scales A and B the biped
 * functions `scaleA` and `scaleB` resolve to (`functionValue`): A of shield_effects_vitality, 0 on
 * an empty and on a full shield; B = fx_camo, 1 - active_camouflage.
 */
export interface ShieldHealthEntry {
  effect: string
  scaleA: string
  scaleB: string
  functions: IdleFunction[]
  generators: ShieldGenerator[]
}

function healthOf(h: unknown): ShieldHealthEntry | null {
  if (!isRecord(h) || typeof h.effect !== 'string' || typeof h.scaleA !== 'string' || typeof h.scaleB !== 'string') return null
  if (!Array.isArray(h.functions) || !Array.isArray(h.generators)) return null
  const generators = h.generators.map(generatorOf)
  if (generators.length === 0 || generators.some((g) => g === null)) return null
  if (!h.functions.every((f: unknown) => isRecord(f) && typeof f.export === 'string' && typeof f.import === 'string' && typeof f.default === 'number')) return null
  return { effect: h.effect, scaleA: h.scaleA, scaleB: h.scaleB, functions: h.functions as IdleFunction[], generators: generators as ShieldGenerator[] }
}

/** constantOf: a property's value when it is a constant, `fallback` when it is a function. */
export function constantOf(p: GeneratorProperty, fallback: number): number {
  return p.constant ?? fallback
}

/**
 * evalCurve: a curve's value at engine input `input`, as the compute shader evaluates it: x is the
 * input saturated to 0..1; the segment is the first whose `domainMax` is >= x (the first one when
 * none is); its shape at x (absolute x), saturated when the curve says so, maps onto the range.
 */
export function evalCurve(curve: GeneratorCurve, input: number): number {
  const x = Math.min(1, Math.max(0, input))
  const s = curve.segments.find((seg) => x <= seg.domainMax) ?? curve.segments[0]
  const [c0, c1, c2, c3] = s.c
  let v: number
  switch (s.kind) {
    case 'identity': v = x; break
    case 'constant': v = c0; break
    case 'linear': v = c0 * x + c1; break
    case 'power': v = c0 + (c1 - c0) * Math.pow(x, c2); break
    default: v = ((c0 * x + c1) * x + c2) * x + c3
  }
  if (curve.saturate) v = Math.min(1, Math.max(0, v))
  return curve.rangeMin + (curve.rangeMax - curve.rangeMin) * v
}

/** propertyAt: a property's value at input `input`; null for a function whose curve was not read. */
export function propertyAt(p: GeneratorProperty, input: number, combineValue?: number): number | null {
  if (p.constant !== undefined) return p.constant
  if (!p.curve) return null
  const v = evalCurve(p.curve, input)
  if (!p.combine) return v
  // A combined property needs its second input: without it, it is not read (as before schema 77).
  if (combineValue === undefined) return null
  return p.combine === 1 ? v + combineValue : v * combineValue
}

/**
 * bandMask: the shader's fade band on the facing ratio `nv`, rising from `outer` with slope
 * `scaleOuter` and falling to `inner` with slope `scaleInner` (negative), clamped to 0..1.
 */
export function bandMask(nv: number, outer: number, inner: number, scaleOuter: number, scaleInner: number): number {
  return Math.min(1, Math.max(0, Math.min(scaleOuter * (nv - outer), scaleInner * (nv - inner))))
}

/** plasmaExponent: the plasma's sharpness at the plasma band `pmask` (center at 0, edge at 1). */
export function plasmaExponent(g: ShieldGenerator, pmask: number): number {
  return g.plasmaCenterSharpness + (g.plasmaEdgeSharpness - g.plasmaCenterSharpness) * pmask
}


// The luminance weights of the vertex shader's color desaturation.
const LUMA = [0.2125, 0.7154, 0.0721] as const

/** The override slots (cbGeneratorRendererConstants.colorOverrides), the cheap-light enum's values. */
export const SLOT_NONE = 0
export const SLOT_TEAM = 3

/**
 * slotColor: the engine's runtime color of override slot `mode`, by the cheap-light "color
 * override mode" enum (infinite-library 4a6d686): 0 none, 1 and 2 Color Override 1 and 2, 3 Team
 * Color, 4 DWS Sun Color. Slot 3 is `team`; the others stand in as white (INFERRED: slot 0 must
 * leave a term's own color as it is; the owner's two override colors and the level's sun color
 * are not read). Slots 1 to 3, the three that carry a player's colors, are desaturated by
 * `desaturation` as the vertex shader does. Written in `out`.
 */
export function slotColor(mode: number, team: THREE.Color, desaturation: number, out: THREE.Color): THREE.Color {
  if (mode === SLOT_TEAM) out.copy(team)
  else out.setRGB(1, 1, 1)
  if (mode >= 1 && mode <= 3 && desaturation !== 0) {
    const l = LUMA[0] * out.r + LUMA[1] * out.g + LUMA[2] * out.b
    const d = Math.min(1, Math.max(0, desaturation))
    out.setRGB(out.r + (l - out.r) * d, out.g + (l - out.g) * d, out.b + (l - out.b) * d)
  }
  return out
}

/**
 * shieldExposure: the factor the pixel shader's last step multiplies the composed HDR color by,
 * lerp(1, pvAltExposure, exposureAmount) (f863791a lines 732-747), divided by the view's exposure
 * `view`, which the output pass applies to every material after. pvAltExposure is a runtime value:
 * the view's exposure stands in for it (INFERRED), which makes the factor 1 at exposureAmount 1
 * (both of the Spartan's generators).
 */
export function shieldExposure(exposureAmount: number, view: number, alt = view): number {
  const a = Number.isFinite(exposureAmount) ? exposureAmount : 1
  const v = view > 0 ? view : 1
  return (1 + ((alt > 0 ? alt : v) - 1) * a) / v
}

/**
 * colorAt: a color property's color at input `input`, as the Library's shield.js `evalColor`: a
 * constant is table entry `from`; a function's value s indexes the entries `from`..`to`, i =
 * floor(n sat(s)) with n = (to - from) x 0.99999, blending entry from+i into from+i+1 by n s - i. A
 * missing entry is black; a function whose curve was not read reads s = 0. Written in `out`.
 */
export function colorAt(p: GeneratorColor, table: readonly (readonly number[])[], input: number, out: THREE.Color): THREE.Color {
  const at = (k: number) => table[k] ?? [0, 0, 0]
  if (p.constant !== undefined) {
    const c = at(p.from)
    return out.setRGB(c[0], c[1], c[2])
  }
  const s = propertyAt(p, input) ?? 0
  const n = (p.to - p.from) * 0.99999
  const i = Math.floor(n * Math.min(1, Math.max(0, s)))
  const f = n * s - i
  const a = at(p.from + i)
  const b = at(p.from + i + 1)
  return out.setRGB(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f)
}

/**
 * termColor: one of the vertex shader's color terms (66fd2829 lines 1116-1252, the same for all
 * five; the Library's `libtool shieldgen` prints each term's meaning per generator):
 * colorOverrides[mode] x intensity x lerp(own, 1, tint ? 0 : saturate(mode)). So mode 0 keeps the
 * property's own color, a mode above 0 without the tint flag REPLACES it with the slot's color (the
 * own color, an impactColor table included, is not read), and with the tint flag multiplies it.
 * `own` null is white (a library before schema 26 carries no colors). `desaturation` is the
 * evaluated colorOverrideDesaturation property (instance byte 80, lines 1032-1077); its constant
 * when not given.
 */
export function termColor(g: ShieldGenerator, mode: number, intensity: number, team: THREE.Color, out: THREE.Color, own: THREE.Color | null = null,
  desaturation = constantOf(g.colorOverrideDesaturation, 0)): THREE.Color {
  slotColor(mode, team, desaturation, out).multiplyScalar(intensity)
  const replace = !g.tintInsteadOfReplace && mode > SLOT_NONE
  if (!replace && own) out.multiply(own)
  return out
}

/**
 * generatorTexture loads a generator's texture from the library folder `base`, sampled as the
 * game samples it (infinite-library 4a6d686, docs/SOLVED.md "Shield overlay"): decoded to linear
 * when the bitmap's curve is sRGB (the hex net 83a84c7e is curve 5, bc1; the 1 x 1 defaults are not
 * sRGB; that the engine binds the sRGB view is INFERRED), and mipmapped, as the bitmap carries its
 * chain (10 levels on the hex net) and the pixel shader samples it with an implicit level of
 * detail. The texture is pushed on `owned`.
 */
function generatorTexture(base: string, t: GeneratorTexture, owned: THREE.Texture[]): THREE.Texture {
  const tex = libraryTexture(`${base}/${t.file}`, (err) => {
    console.warn('replay 3D: shield generator texture unavailable', t.file, err)
  })
  // D3D's convention, as the mesh's glTF texture coordinates: v = 0 is the image's first row.
  tex.flipY = false
  tex.colorSpace = t.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  tex.generateMipmaps = true
  tex.minFilter = THREE.LinearMipmapLinearFilter
  // The shader scrolls the coordinates: the pattern tiles.
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  owned.push(tex)
  return tex
}

/** An event's generator ready to draw (`ShieldEventAssets.get`). */
export interface ShieldEventLook extends ShieldHitLook {
  name: ShieldEventName
  hitBlob: THREE.Texture
  /** The event's delay and duration (s): the generator draws from age `delay` for `duration`. */
  delay: number
  duration: number
  /** The marker the event plays at ('' the biped's origin). */
  marker: string
}

/** The health pass ready to draw: its generator and textures, and its scales' functions. */
export interface ShieldHealthLook extends ShieldHitLook {
  hitBlob: THREE.Texture
  scaleA: string
  scaleB: string
  functions: IdleFunction[]
}

/** The shield events' library entry and the first generator of each event, read on first use. */
export class ShieldEventAssets {
  private readonly field: IndexField<ShieldEventsEntry>
  private readonly base: string
  private readonly textures: THREE.Texture[] = []
  private readonly byFile = new Map<string, THREE.Texture>()
  private readonly looks = new Map<ShieldEventName, ShieldEventLook | null>()
  /** The health pass's look: undefined until the entry is read. */
  private healthLook: ShieldHealthLook | null | undefined = undefined
  /** The always-on fill's look: undefined until the entry is read. */
  private fillLook: ShieldHealthLook | null | undefined = undefined

  constructor(base: string, fetchJson?: FetchJson) {
    this.base = base
    this.field = new IndexField(base, parseShieldEvents, fetchJson)
  }

  /** entry: the library's shield events, null until read (or when it has none). */
  entry(): ShieldEventsEntry | null {
    return this.field.get()
  }

  /** get: event `name`'s look, null until the entry is read or when the event draws no generator. */
  get(name: ShieldEventName): ShieldEventLook | null {
    if (this.looks.has(name)) return this.looks.get(name) ?? null
    const entry = this.field.get()
    if (!entry) return null
    const e = entry.events[name]
    const gen = e?.generators[0]
    const look: ShieldEventLook | null = e && gen
      ? { name, gen, noise1: this.texture(gen.noise1), noise2: this.texture(gen.noise2), hitBlob: this.texture(gen.hitBlob),
        delay: Math.max(0, e.delay[0]), duration: Math.max(0, e.duration[1]), marker: e.marker ?? '' }
      : null
    this.looks.set(name, look)
    return look
  }

  /**
   * health: the biped's health pass, its first generator with its textures and the functions its
   * scales resolve in; null until the entry is read, or for a library without one (before schema 77).
   */
  health(): ShieldHealthLook | null {
    if (this.healthLook !== undefined) return this.healthLook
    const entry = this.field.get()
    if (!entry) return null
    this.healthLook = this.attachmentLook(entry.health)
    return this.healthLook
  }

  /**
   * fill: the biped's always-on pass (efge 29e3893e), as `health`; null until the entry is read, or
   * for a library without one (before schema 125).
   */
  fill(): ShieldHealthLook | null {
    if (this.fillLook !== undefined) return this.fillLook
    const entry = this.field.get()
    if (!entry) return null
    this.fillLook = this.attachmentLook(entry.fill)
    return this.fillLook
  }

  private attachmentLook(h: ShieldHealthEntry | null): ShieldHealthLook | null {
    const gen = h?.generators[0]
    return h && gen
      ? { gen, noise1: this.texture(gen.noise1), noise2: this.texture(gen.noise2), hitBlob: this.texture(gen.hitBlob), scaleA: h.scaleA, scaleB: h.scaleB, functions: h.functions }
      : null
  }

  private texture(t: GeneratorTexture): THREE.Texture {
    let tex = this.byFile.get(t.file)
    if (!tex) {
      tex = generatorTexture(this.base, t, this.textures)
      this.byFile.set(t.file, tex)
    }
    return tex
  }

  dispose(): void {
    this.field.dispose()
    for (const t of this.textures) t.dispose()
    this.textures.length = 0
    this.byFile.clear()
    this.looks.clear()
    this.healthLook = undefined
    this.fillLook = undefined
  }
}

/** A shield generator's library entry and textures (the impact by default), read on first use. */
export class ShieldHitAssets {
  private readonly field: IndexField<ShieldGenerator>
  private readonly base: string
  private readonly textures: THREE.Texture[] = []
  private look: ShieldHitLook | null = null

  constructor(base: string, fetchJson?: FetchJson, parse: (doc: unknown) => ShieldGenerator | null = parseShieldHit) {
    this.base = base
    this.field = new IndexField(base, parse, fetchJson)
  }

  /** get: the impact's look, null until the library's entry is read (or when it has none). */
  get(): ShieldHitLook | null {
    if (this.look) return this.look
    const gen = this.field.get()
    if (!gen) return null
    this.look = { gen, noise1: this.texture(gen.noise1), noise2: this.texture(gen.noise2) }
    return this.look
  }

  /**
   * ready: the impact's look once the entry is read and both noise textures have their texels,
   * null when the library has none. Called at load, so the warm-up draws the shell with them
   * bound (made at the first hit, they were fetched inside the 0:08 freeze on Aquarius,
   * wmxaeg9fe45ks-3). Never rejects.
   */
  async ready(): Promise<ShieldHitLook | null> {
    await this.field.read()
    const look = this.get()
    if (look) await Promise.all([libraryTextureLoaded(look.noise1), libraryTextureLoaded(look.noise2)])
    return look
  }

  private texture(t: GeneratorTexture): THREE.Texture {
    return generatorTexture(this.base, t, this.textures)
  }

  dispose(): void {
    this.field.dispose()
    for (const t of this.textures) t.dispose()
    this.textures.length = 0
    this.look = null
  }
}
