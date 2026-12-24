// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shotTracers3d: a shot effect's tracer parts (`trac`, `weapons.ShotTracer`): the S7's smoke trail,
 * its projectile 0000a468's attachment effe 5c5324ed, trac 5bd7f9a7 (bitmap 8ca5c40d, a 256x32
 * tile of grey wisps). The record is read (infinite-library tracer.go): profile size 0.1 wu, color
 * white, intensity 1, length 1 wu, each profile living 1.5 s with a cubic alpha fade.
 *
 * How the engine draws a tracer is NOT decoded (no shader, no exe trace). FILL, INFERRED from the
 * record's field names (profile lifespan, profile density, origin fade): the profiles are laid along
 * the projectile's path as it passes, each living `profileLifespan` seconds from then, drawn as one
 * camera-facing ribbon `profileSize` wide, the bitmap laid along it by the uv tiling and scrolling,
 * its alpha over each profile's normalized age (engine input 0, see below), its color
 * `profileColor` x `profileIntensity`. The camera range, the origin and edge fades and the profile
 * offset, rotation and self acceleration are not applied.
 *
 * Blend (CONFIRMED, fix/s7-tracer): the record's alpha blend mode byte +0x1bc (Z-15 trac.xml; its
 * postprocess definition +0x54 agrees) is 3, `alpha_blend`, on both of 5bd7f9a7's tracers: straight
 * alpha over the scene, not added. The runtime byte the export read before was 0 on every tracer.
 *
 * Inputs (Z-15 trac.xml enum): 0 profile age, 1 profile position, 2 profile random, 7 game time,
 * 11 tracer speed, 12 tracer length, 13 system age, 14 camera distance.
 *
 * The game's draw (CONFIRMED from the DXIL, fix/s7-tracer round 2): each profile is a 128-byte
 * record of a GPU state buffer. The update compute f6bd01eb/01b5d95b (exsh slot 0x92's shader; the
 * CPU spawn pass is 0x1422bac88) runs every frame per profile: age01 (+0x0c) += dt / lifespan
 * (+0x54), position (+0x00) += localSpaceOffset + dt x velocity (+0x10), velocity += dt x the self
 * acceleration slerped between its interpolants x sizeScale, then evaluates the 10 per-profile
 * functions at that profile's inputs: size -> +0x30, intensity -> +0x34, offset (interpolants) ->
 * +0x38, rotation -> +0x40, color -> +0x60, saturate(alpha x alpha2) -> +0x6c, black point -> +0x44,
 * palette -> +0x48, and profile position (+0x4c) = index x percentileStep, 1 for the last. The vertex
 * program f46f7843/05aeb4fa draws the cross section at size x sizeScale x the strip shift, color x
 * intensity x the spawn tint (+0x70) x exp(+0x7c), alpha x intensity x spawn alpha (+0x1c), u =
 * uvTiling.x x (+0x50) + uvScroll.x x game time, and the pixel program a7ae07a1 remaps the texel
 * alpha by the black point (blackPointAlpha). 5bd7f9a7's alpha is one cubic of age (1 to 0) and
 * alpha2 is 1 until age 0.97, then 0 at 1: neither is ranged, so where position 0 sits does not
 * change this trail. Applied here: the age-normalized alpha product, intensity on alpha, the black
 * point and the uv tiling and scrolling.
 *
 * The spawn (CONFIRMED, round 3): 0x1429a2894 fills a profile with 0x1429a312c and writes the record
 * with 0x142d194d4 (the GPU spawn pass f6bd01eb/62926338 only copies it). Position = the tracer's
 * origin + t x its direction (t from the caller), lifespan = profileLifespan evaluated once at the
 * spawn, velocity = the static zero vector 0x143b61708, tint (1, 1, 1), exp scale 0, spawn alpha 1
 * unless appearance bit 2 takes the effect's value. With 5bd7f9a7's zero self acceleration the puffs
 * stay where they were laid, as this ribbon draws them. The fill 0x142d19dec sets sizeScale = the
 * effect instance's scale (taken as 1 here), the origin fade pair from the record's +0x08/+0x0c x
 * that scale and the edge fade pair from +0x10/+0x14 in degrees; both fades are applied.
 *
 * The second tracer (CONFIRMED, fix/s7-streak): its material shader (record +0x164) is 372f7b60,
 * pixel 46a77bf5, sharing the vertex program 05aeb4fa: base 5828aa9d (r8_unorm_rrrr, a puffy band,
 * linear) at slot 0, palette 82482d69 (bc7 sRGB, brown to yellow-white) at slot 12; color =
 * palette(base.r, TEXCOORD0.w = record +0x48, the profile's palette value).rgb x the vertex color,
 * alpha = saturate(blackPoint(base.r) x the vertex alpha) (paletteTextureSuppliesAlpha 0). The
 * vertex alpha is intensity x spawn alpha x saturate(alpha x alpha2) x the fades and the color is
 * color x intensity x tint (both CONFIRMED in 05aeb4fa), so at intensity 5 only the band's thin edge
 * stays translucent.
 *
 * Exposure and swizzle (fix/tracer-exposure, Library SOLVED "Tracer pixel program", CONFIRMED): the
 * program exposes the color, c x lerp(pvExposure, pvAltExposure, luma(c)), then with the material's
 * manualExposure lerp(c, that, exposureAmount); alpha takes none (tracerExposed). The scene draws
 * into an HDR target, where three applies no tone mapping (WebGLPrograms: NoToneMapping on a render
 * target), and the output pass (or the game exposure pass) multiplies every pixel by the view's
 * exposure once, so a tracer already got c x pvExposure; the ribbon writes tracerExposed / view
 * (tracerExposureUniform), which is c for every tracer without manualExposure. Each texture is read
 * through its format's psTextureInfo swizzle (exe 0x143415358, exported per texture, tracerSwizzleOf).
 *
 * One ribbon program for every tracer: a keeper mesh links it at construction (as `Contrails`), so a
 * first S7 shot draws without a late link.
 */
import * as THREE from 'three'
import { compileLate, linkThenShow, warmDrawn, warmKeepers } from './compileReady3d'
import type { EffectFiles } from './particleDraw3d'
import { drawOnce } from './singlePass3d'
import { markLive } from './liveUpload3d'
import { colorPropertyAt, propertyAt } from './weaponIdleEffects3dModel'
import type { IdleTexture, ParticleFunction } from './weaponIdleEffects3dModel'

/** A tracer part of a shot effect (`weapons.ShotTracer`). */
export interface ShotTracer {
  event: number
  delay: [number, number]
  duration: [number, number]
  location?: string
  originFadeRange: number
  originFadeCutoff: number
  edgeFadeRange: number
  edgeFadeCutoff: number
  functions: Record<string, ParticleFunction>
  texture?: IdleTexture
  /** The palette ramp (372f7b60: palette_textureIndex), read at (base.r, profilePalette); absent: the base's color. */
  palette?: IdleTexture
  alphaBlend: number
  /** The record's uv tiling (+0x1c8) and scrolling (+0x1d0); absent on a library before schema 140. */
  uvTiling?: [number, number]
  uvScroll?: [number, number]
  /** The record's appearance flags (+0x160): bit 6 the origin fade, bit 7 the edge fade. */
  appearanceFlags?: number
  /**
   * The material constants' manualExposure and exposureAmount (schema 148; 372f7b60 bytes 48, 52):
   * with manualExposure set the pixel program takes lerp(c, exposed, exposureAmount). Absent: plain.
   */
  manualExposure?: boolean
  exposureAmount?: number
}

/** How the pixel program reads a texture's PNG: channel i = dot(rows[i], texel) + add[i] (schema 148, tracer_look.go). */
export type TracerSwizzle = NonNullable<IdleTexture['swizzle']>

/** tracerSwizzleOf: a texture's swizzle; a library before schema 148 keeps the reading it had (mono: rrrr, else rgba). */
export function tracerSwizzleOf(t: IdleTexture | undefined): TracerSwizzle {
  if (t?.swizzle?.rows?.length === 4 && t.swizzle.add?.length === 4) return t.swizzle
  const r = [1, 0, 0, 0]
  return t?.mono
    ? { rows: [r, r, r, r], add: [0, 0, 0, 0] }
    : { rows: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], add: [0, 0, 0, 0] }
}

/** The luma weights of the tracer pixel program's exposure lerp (46a77bf5 lines 704-705). */
export const TRACER_EXPOSURE_LUMA: [number, number, number] = [0.3086, 0.6094, 0.082]

/**
 * tracerExposed: the color the tracer pixel program writes (372f7b60/46a77bf5 lines 699-742,
 * Library SOLVED "Tracer pixel program", CONFIRMED) for color c = palette.rgb x vertex color:
 * w = saturate(luma(c)), x = c x lerp(pvExposure, pvAltExposure, w), x = lerp(x, c,
 * ecDisableExposure), and with manualExposure x = lerp(c, x, exposureAmount). Alpha takes none.
 */
export function tracerExposed(c: [number, number, number], pvExposure: number, pvAltExposure: number, manualExposure: boolean, exposureAmount: number, ecDisableExposure = 0): [number, number, number] {
  const w = Math.min(1, Math.max(0, c[0] * TRACER_EXPOSURE_LUMA[0] + c[1] * TRACER_EXPOSURE_LUMA[1] + c[2] * TRACER_EXPOSURE_LUMA[2]))
  const e = pvExposure + (pvAltExposure - pvExposure) * w
  return c.map((ci) => {
    let x = ci * e
    x = x + (ci - x) * ecDisableExposure
    if (manualExposure) x = ci + (x - ci) * exposureAmount
    return x
  }) as [number, number, number]
}

/**
 * tracerExposureUniform: the ribbon program's uExposure (pvExposure, pvAltExposure, the manual
 * amount, 1 / view). The output (or the game exposure pass) multiplies every pixel of the scene's
 * HDR target by the view's exposure `view` once after the scene draws, so the program writes
 * tracerExposed(...) / view and the screen gets the game's value. pvExposure is the view's
 * exposure; pvAltExposure equals it on the arena maps (Library, INFERRED from one cfxs record), so
 * the lerp drops out and a tracer without manualExposure is exposed exactly like a lit surface.
 * ecDisableExposure is 0 for blend 3 (INFERRED in the Library) and taken as 0 on every tracer.
 */
export function tracerExposureUniform(t: Pick<ShotTracer, 'manualExposure' | 'exposureAmount'>, view: number, out: THREE.Vector4): THREE.Vector4 {
  const v = view > 0 && Number.isFinite(view) ? view : 1
  const a = t.manualExposure && Number.isFinite(t.exposureAmount) ? (t.exposureAmount as number) : 1
  return out.set(v, v, a, 1 / v)
}

const APPEARANCE_ORIGIN_FADE = 0x40
const APPEARANCE_EDGE_FADE = 0x80
const DEG = Math.PI / 180

/**
 * tracerOriginFade: the vertex program's origin fade at distance `s` from the tracer's start (bit 6
 * of the appearance flags), saturate((s - cutoff x scale) / (range x scale)) with the cb pair the
 * fill 0x142d19dec builds (1 / (range x scale), cutoff x scale); the effect scale is taken as 1. A
 * range of 0 is a step at the cutoff (5bd7f9a7: nothing within 0.2 wu of the muzzle).
 */
export function tracerOriginFade(t: ShotTracer, s: number): number {
  if (!((t.appearanceFlags ?? 0) & APPEARANCE_ORIGIN_FADE)) return 1
  const d = s - t.originFadeCutoff
  if (!(t.originFadeRange > 0)) return d > 0 ? 1 : 0
  return Math.min(1, Math.max(0, d / t.originFadeRange))
}

/**
 * tracerEdgeFade: the uniform pair (cutoff, range) in radians for the edge fade (bit 7), stored in
 * degrees and turned to radians by the fill 0x142d19dec (x 0.017453292); null when the bit is off.
 */
export function tracerEdgeFade(t: ShotTracer): [number, number] | null {
  if (!((t.appearanceFlags ?? 0) & APPEARANCE_EDGE_FADE)) return null
  return [t.edgeFadeCutoff * DEG, t.edgeFadeRange * DEG]
}

/**
 * tracerAlpha: a profile's vertex alpha at normalized age `age01`, as the update compute
 * f6bd01eb/01b5d95b and the vertex program f46f7843/05aeb4fa build it: saturate(profileAlpha x
 * profileAlpha2) (record +0x6c) times profileIntensity (record +0x34.y, which scales color and
 * alpha alike). The spawn alpha (+0x1c) and the origin and edge fades are not applied.
 */
export function tracerAlpha(t: ShotTracer, age01: number): number {
  const a = tracerValue(t, 'profileAlpha', age01, 1) * tracerValue(t, 'profileAlpha2', age01, 1)
  return Math.min(1, Math.max(0, a)) * Math.max(0, tracerValue(t, 'profileIntensity', age01, 1))
}

/**
 * blackPointAlpha: the pixel program f46f7843/a7ae07a1's texture alpha remap by the profile's black
 * point `bp` (TEXCOORD.z): above the midpoint m = (bp + 1) / 2 the texel is kept, below it
 * saturate((a - bp) / (m - bp)) x m, so every texel under bp is gone.
 */
export function blackPointAlpha(a: number, bp: number): number {
  if (!(bp > 0)) return a
  const m = (bp + 1) / 2
  return a > m ? 1 - Math.min(1, Math.max(0, 1 - a)) : Math.min(1, Math.max(0, (a - bp) / (m - bp))) * m
}

/**
 * tracerU: a profile's texture u at distance `s` from the muzzle, `time` seconds into the shot:
 * tiling.x x s + scroll.x x time (the vertex program's uvTilingRate and uvScrollRate; the profile
 * record's +0x50 read as the distance it was laid at, INFERRED from its use). A library without the
 * pair tiles every `length` units as before.
 */
export function tracerU(t: ShotTracer, s: number, time: number, tile: number): number {
  const tl = t.uvTiling
  if (!tl || !(tl[0] !== 0)) return s / tile
  return tl[0] * s + (t.uvScroll?.[0] ?? 0) * time
}

/** Profiles a ribbon is drawn with, tail to head. */
const RIBBON_STEPS = 48

/** A function's value at constant inputs but input 0 (the profile's normalized age). */
function tracerValue(t: ShotTracer, name: string, age01: number, fallback: number): number {
  const f = t.functions[name]
  return f ? propertyAt(f, (k) => (k === 0 ? age01 : 0)) : fallback
}

/** tracerLifespan: how long one profile of `t` lives (seconds); 0 without the function. */
export function tracerLifespan(t: ShotTracer): number {
  return Math.max(0, tracerValue(t, 'profileLifespan', 0, 0))
}

/**
 * A shot's first frame draws its tracer this far along (seconds of flight), never a zero length: a
 * seek or a pause exactly on the shot's ledger ms shows the shot (a 60 fps frame, INFERRED cadence).
 */
export const TRACER_FIRST_SECONDS = 1 / 60

/**
 * tracerSpan: the part of a flight of `length` units at `speed` units a second still drawn `age`
 * seconds after the shot, as distances from the muzzle (the FILL above: a profile laid at distance s
 * at s / speed lives `life` seconds); null when nothing is.
 */
export function tracerSpan(length: number, speed: number, age: number, life: number): { tail: number; head: number } | null {
  if (!(speed > 0) || !(life > 0) || age < 0) return null
  const head = Math.min(length, Math.max(age, TRACER_FIRST_SECONDS) * speed)
  const tail = Math.max(0, (age - life) * speed)
  return head > tail ? { tail, head } : null
}

const VERTEX = /* glsl */ `
attribute vec3 aDir;
attribute vec3 aSeg;
attribute float aPal;
varying vec2 vUv;
varying float vPal;
varying float vAlpha;
varying float vBlack;
uniform vec3 uEdge;
void main() {
  vBlack = uv.y;
  vPal = aPal;
  vec3 c = (modelMatrix * vec4(position, 1.0)).xyz;
  vec3 d = mat3(modelMatrix) * aDir;
  float dl = length(d);
  d = dl > 1e-6 ? d / dl : vec3(1.0, 0.0, 0.0);
  vec3 e = c - cameraPosition;
  float el = max(length(e), 1e-4);
  vec3 sv = cross(d, e);
  float sl = length(sv);
  // Seen along its own line (the shooter's eye, the S7's scope) the ribbon is edge-on: no width and
  // no alpha. normalize(cross) there was a NaN that the exposure meter kept (the view went black).
  vec3 side = sl > 1e-6 * el ? sv / sl : vec3(0.0);
  // The edge fade (appearance bit 7): saturate((view angle off the trail axis - cutoff) / range),
  // radians (uEdge = on, cutoff, range); without it only the edge-on guard above.
  float edge = sl > 1e-6 * el ? 1.0 : 0.0;
  if (uEdge.x > 0.5) edge *= clamp((asin(clamp(sl / el, 0.0, 1.0)) - uEdge.y) / max(uEdge.z, 1e-6), 0.0, 1.0);
  vec3 p = c + side * (aSeg.y * aSeg.x);
  vUv = vec2(aSeg.z, aSeg.y + 0.5);
  vAlpha = uv.x * edge;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform sampler2D uPalette;
uniform float uLayers;
uniform vec3 uColor;
// x: the palette is bound (372f7b60).
uniform float uMode;
// Each texture's psTextureInfo swizzle on its PNG (tracerSwizzleOf): channel i = dot(row i, texel) + add i.
uniform mat4 uSwizzle0;
uniform vec4 uSwizzleAdd0;
uniform mat4 uSwizzle1;
uniform vec4 uSwizzleAdd1;
// (pvExposure, pvAltExposure, the manual exposure amount, 1 / the view's exposure): tracerExposureUniform.
uniform vec4 uExposure;
varying vec2 vUv;
varying float vPal;
varying float vAlpha;
varying float vBlack;
void main() {
  vec4 s = uSwizzle0 * texture2D(uMap, vec2(fract(vUv.x), clamp(vUv.y, 0.0, 1.0) / max(uLayers, 1.0))) + uSwizzleAdd0;
  // The black point remap of pixel program f46f7843/a7ae07a1 (blackPointAlpha), then saturate(x vertex alpha).
  float ta = s.a;
  if (vBlack > 0.0) {
    float m = (vBlack + 1.0) * 0.5;
    ta = ta > m ? 1.0 - clamp(1.0 - ta, 0.0, 1.0) : clamp((ta - vBlack) / (m - vBlack), 0.0, 1.0) * m;
  }
  float a = clamp(vAlpha * ta, 0.0, 1.0);
  // 372f7b60/46a77bf5: color = palette(base.r, TEXCOORD0.w = the profile's palette value).rgb x the vertex color
  // (paletteTextureSuppliesAlpha 0 on 5bd7f9a7: the alpha stays the base's).
  vec3 col = uColor * (uMode > 0.5 ? (uSwizzle1 * texture2D(uPalette, vec2(clamp(s.r, 0.0, 1.0), clamp(vPal, 0.0, 1.0))) + uSwizzleAdd1).rgb : s.rgb);
  // 46a77bf5 lines 699-742 (tracerExposed), in the frame's units: the output multiplies by the view's exposure after.
  float w = clamp(dot(col, vec3(0.3086, 0.6094, 0.0820)), 0.0, 1.0);
  col = mix(col, col * mix(uExposure.x, uExposure.y, w), uExposure.z) * uExposure.w;
  // Written only finite: one NaN pixel poisons the exposure meter for good (comparisons with NaN are false).
  if (!(a > 0.0) || !(col.r >= 0.0 && col.g >= 0.0 && col.b >= 0.0) || !(max(col.r, max(col.g, col.b)) < 65504.0)) discard;
  gl_FragColor = vec4(col, min(a, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

/** A tracer's color blend: three's equation and factors, and whether the source counts as premultiplied. */
export interface TracerBlend {
  equation: THREE.BlendingEquation
  src: THREE.BlendingSrcFactor
  dst: THREE.BlendingDstFactor
  /**
   * The game's mode treats the source as premultiplied (source factor One). Documentation only: it is
   * never set as the material's `premultipliedAlpha`, which is a program define (a second program).
   */
  premultiplied: boolean
}

/**
 * SrcAlpha / One: rank 9's state, the one every tracer drew with before the mode was mapped, and the
 * fallback for an unmapped rank.
 */
const TRACER_BLEND_ADDITIVE: TracerBlend = { equation: THREE.AddEquation, src: THREE.SrcAlphaFactor, dst: THREE.OneFactor, premultiplied: false }

/**
 * The color blend per alpha blend mode rank (record +0x1bc, Z-15 trac.xml enum; `libtool blendstate`).
 * The tracer pixel programs write color not multiplied by alpha (tracerExposed; the particle programs
 * the same, `libtool blendstate` note), so each state applies to that straight output as the game's
 * does. The alpha channel keeps the target's alpha on every mode (blendSrcAlpha Zero, blendDstAlpha One).
 * Ranks 1, 2, 3, 5, 8 and 9 are `libtool blendstate`'s (exe 0x140bb7db0, CONFIRMED); 14 is not decoded.
 */
const TRACER_BLENDS: ReadonlyMap<number, TracerBlend> = new Map<number, TracerBlend>([
  // 1 additive (5 tracers): One / One (the program's alpha does not scale the color).
  [1, { equation: THREE.AddEquation, src: THREE.OneFactor, dst: THREE.OneFactor, premultiplied: false }],
  // 2 multiply (4): DestColor / Zero.
  [2, { equation: THREE.AddEquation, src: THREE.DstColorFactor, dst: THREE.ZeroFactor, premultiplied: false }],
  // 3 alpha_blend (12): SrcAlpha / InvSrcAlpha, straight alpha.
  [3, { equation: THREE.AddEquation, src: THREE.SrcAlphaFactor, dst: THREE.OneMinusSrcAlphaFactor, premultiplied: false }],
  // 5 pre_multiplied_alpha (3): One / InvSrcAlpha. The program's color is not multiplied by alpha, and
  // the game applies this state to that same output, so it is applied as is (no premultiply here).
  [5, { equation: THREE.AddEquation, src: THREE.OneFactor, dst: THREE.OneMinusSrcAlphaFactor, premultiplied: true }],
  // 8 add_src_times_dstalpha (1): DestAlpha / One.
  [8, { equation: THREE.AddEquation, src: THREE.DstAlphaFactor, dst: THREE.OneFactor, premultiplied: false }],
  // 9 add_src_times_srcalpha (111): SrcAlpha / One.
  [9, TRACER_BLEND_ADDITIVE],
  // 14 revsubtract (1): target minus source. The factors are INFERRED (One / One): `libtool blendstate`
  // decodes ranks 0 to 10 only.
  [14, { equation: THREE.ReverseSubtractEquation, src: THREE.OneFactor, dst: THREE.OneFactor, premultiplied: false }],
])

const unknownTracerBlends = new Set<number>()

/**
 * tracerBlend: the three.js color blend state for a tracer's alpha blend mode rank. A rank not in the
 * table draws additive as before and is reported once per rank.
 */
export function tracerBlend(alphaBlend: number): TracerBlend {
  const known = TRACER_BLENDS.get(alphaBlend)
  if (known) return known
  if (!unknownTracerBlends.has(alphaBlend)) {
    unknownTracerBlends.add(alphaBlend)
    console.warn(`shotTracers3d: tracer alpha blend mode ${alphaBlend} is not mapped; drawn additive`)
  }
  return TRACER_BLEND_ADDITIVE
}

/** A swizzle as the program's mat4 (rows set row-major: mat4 x texel takes dot(row i, texel)) and addend. */
function swizzleUniforms(s: TracerSwizzle): { m: THREE.Matrix4; add: THREE.Vector4 } {
  const r = s.rows
  return {
    m: new THREE.Matrix4().set(r[0][0], r[0][1], r[0][2], r[0][3], r[1][0], r[1][1], r[1][2], r[1][3], r[2][0], r[2][1], r[2][2], r[2][3], r[3][0], r[3][1], r[3][2], r[3][3]),
    add: new THREE.Vector4(s.add[0], s.add[1], s.add[2], s.add[3]),
  }
}

// Blend factors are pipeline state, and swizzles and exposure are uniforms, not program state: every
// tracer still shares one ribbon program (the keeper's, linked at load).
function ribbonMaterial(map: THREE.Texture | null, layers: number, t: ShotTracer | null = null, palette: THREE.Texture | null = null): THREE.ShaderMaterial {
  const s0 = swizzleUniforms(tracerSwizzleOf(t?.texture))
  const s1 = swizzleUniforms(tracerSwizzleOf(t?.palette))
  const blend = tracerBlend(t?.alphaBlend ?? 1)
  const material = drawOnce(new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT,
    uniforms: {
      uMap: { value: map }, uPalette: { value: palette ?? map }, uMode: { value: palette ? 1 : 0 }, uLayers: { value: layers },
      uColor: { value: new THREE.Color(1, 1, 1) }, uEdge: { value: new THREE.Vector3(0, 0, 0) },
      uSwizzle0: { value: s0.m }, uSwizzleAdd0: { value: s0.add }, uSwizzle1: { value: s1.m }, uSwizzleAdd1: { value: s1.add },
      uExposure: { value: tracerExposureUniform(t ?? {}, 1, new THREE.Vector4()) },
    },
    transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: blend.equation, blendEquationAlpha: THREE.AddEquation,
    blendSrc: blend.src, blendDst: blend.dst, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  }))
  // The view's exposure at this draw (lighting sets it before each frame), as the generators read it.
  const exposure = material.uniforms.uExposure.value as THREE.Vector4
  material.onBeforeRender = (renderer) => { tracerExposureUniform(t ?? {}, renderer.toneMappingExposure, exposure) }
  return material
}

function ribbonGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  const n = (RIBBON_STEPS + 1) * 2
  const attr = (name: string, size: number) => g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage))
  attr('position', 3); attr('aDir', 3); attr('aSeg', 3); attr('uv', 2); attr('aPal', 1)
  const index: number[] = []
  for (let i = 0; i < RIBBON_STEPS; i++) {
    const a = 2 * i
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }
  g.setIndex(index)
  return g
}

interface Ribbon {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  seen: boolean
}

/** ShotTracers draws the tracer parts of shot effects, one ribbon mesh per shot and tracer, reused each frame. */
export class ShotTracers {
  private readonly root: THREE.Object3D
  private readonly ribbons = new Map<object, Ribbon[]>()
  /** Never drawn: holds the ribbon program linked between plays (as `Contrails.keeper`). */
  readonly keeper: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private keeperCompiled = false
  /** Each prepared tracer's warm ribbon (`warmRibbon`), never shown. */
  private readonly warm = new Map<ShotTracer, { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; ready: boolean }>()

  constructor(root: THREE.Object3D) {
    this.root = root
    this.keeper = new THREE.Mesh(ribbonGeometry(), ribbonMaterial(null, 1))
    this.keeper.visible = false
    this.keeper.name = 'shot-tracer-program-keeper'
    // Drawn once by the warm-up, outside the scene otherwise (`warmKeepers`): compiled alone, its program
    // was first drawn at the first play (Live Fire 0:27 to 0:32, 2026-12-20, the freeze records naming it).
    warmKeepers.add(this.keeper)
    this.holdProgram()
  }

  private holdProgram(): void {
    if (!this.keeperCompiled) this.keeperCompiled = compileLate(this.keeper) !== null
  }

  /**
   * prepare starts reading tracer `t`'s bitmap (at load, so the first shot has it) and makes its warm
   * ribbon (`warmRibbon`).
   */
  prepare(t: ShotTracer, files: EffectFiles): void {
    this.holdProgram()
    this.warmRibbon(t, files)
  }

  /**
   * warmRibbon: one hidden ribbon per tracer, in its plays' own material state, under the layer's root
   * and in `warmDrawn`, so the warm-up draws it into every target format a play meets (the composer's
   * buffers and the exposure meter's 192x108 float target). The keeper alone left the play's ribbon
   * to meet the meter's format at its first metered frame (Live Fire 0:34, 2026-12-21: 321 ms, the
   * `shot-tracer < Group < Scene` first draw into the meter). Made at load it is drawn by the warm-up;
   * made after it (a layer made at first use), it goes through `linkThenShow` (drawn once into both
   * targets while hidden, LATE POOLS names it) and the tracer waits for it. True once ready.
   */
  private warmRibbon(t: ShotTracer, files: EffectFiles): boolean {
    const had = this.warm.get(t)
    if (had) return had.ready
    const map = t.texture?.file ? files.texture(t.texture.file, t.texture.srgb) : null
    const palette = t.palette?.file ? files.texture(t.palette.file, t.palette.srgb) : null
    const mesh = new THREE.Mesh(ribbonGeometry(), ribbonMaterial(map, Math.max(1, t.texture?.layers ?? 1), t, palette))
    mesh.visible = false
    mesh.frustumCulled = false
    mesh.renderOrder = 10
    mesh.name = 'shot-tracer-warm'
    this.root.add(mesh)
    warmDrawn.add(mesh)
    const entry = { mesh, ready: false }
    this.warm.set(t, entry)
    // Never shown itself: `show` only marks the tracer's plays drawable.
    if (linkThenShow(mesh, () => { entry.ready = true }, false, 'shot-tracer')) entry.ready = true
    return entry.ready
  }

  begin(): void {
    for (const list of this.ribbons.values()) for (const r of list) r.seen = false
  }

  end(): void {
    for (const [k, list] of this.ribbons) {
      const kept = list.filter((r) => {
        if (r.seen) return true
        r.mesh.removeFromParent()
        r.mesh.geometry.dispose()
        r.mesh.material.dispose()
        return false
      })
      if (kept.length) this.ribbons.set(k, kept)
      else this.ribbons.delete(k)
    }
  }

  /**
   * draw draws tracer `t` (index `ti` of the shot's tracers) of the shot keyed `shot` (an object kept
   * for the shot's life): the flight from `from` along unit `dir` (the root's space), `length` units
   * to its end, at `speed` units a second, `age` seconds after the shot. False when it draws nothing.
   */
  draw(shot: object, ti: number, t: ShotTracer, files: EffectFiles, from: THREE.Vector3, dir: THREE.Vector3, length: number, speed: number, age: number): boolean {
    const life = tracerLifespan(t)
    const span = tracerSpan(length, speed, age - (t.delay?.[0] ?? 0), life)
    if (!span || !t.texture?.file) return false
    if (!this.warmRibbon(t, files)) return false
    const map = files.texture(t.texture.file, t.texture.srgb)
    if (!map.image) return false
    const palette = t.palette?.file ? files.texture(t.palette.file, t.palette.srgb) : null
    if (palette && !palette.image) return false
    let list = this.ribbons.get(shot)
    if (!list) this.ribbons.set(shot, (list = []))
    let r = list[ti]
    if (!r) {
      this.holdProgram()
      const mesh = new THREE.Mesh(ribbonGeometry(), ribbonMaterial(map, Math.max(1, t.texture.layers), t, palette))
      mesh.frustumCulled = false
      mesh.renderOrder = 10
      mesh.name = 'shot-tracer'
      this.root.add(mesh)
      list[ti] = r = { mesh, seen: true }
    }
    r.seen = true
    r.mesh.visible = true
    const width = tracerValue(t, 'profileSize', 0, 0)
    const tile = tracerValue(t, 'length', 0, 1) || 1
    const intensity = tracerValue(t, 'profileIntensity', 0, 1)
    const colorFn = t.functions.profileColor
    const [cr, cg, cb] = colorFn ? colorPropertyAt(colorFn, (k) => (k === 0 ? 0 : 0)) : [1, 1, 1]
    r.mesh.material.uniforms.uColor.value.setRGB(cr * intensity, cg * intensity, cb * intensity)
    const edgeFade = tracerEdgeFade(t)
    r.mesh.material.uniforms.uEdge.value.set(edgeFade ? 1 : 0, edgeFade?.[0] ?? 0, edgeFade?.[1] ?? 0)
    const g = r.mesh.geometry
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    const dirs = g.getAttribute('aDir') as THREE.BufferAttribute
    const seg = g.getAttribute('aSeg') as THREE.BufferAttribute
    const uv = g.getAttribute('uv') as THREE.BufferAttribute
    const pal = g.getAttribute('aPal') as THREE.BufferAttribute
    const t0 = age - (t.delay?.[0] ?? 0)
    for (let i = 0; i <= RIBBON_STEPS; i++) {
      const s = span.tail + (span.head - span.tail) * (i / RIBBON_STEPS)
      const age01 = Math.min(1, Math.max(0, (t0 - s / speed) / life))
      const alpha = tracerAlpha(t, age01) * tracerOriginFade(t, s)
      const black = Math.max(0, tracerValue(t, 'profileBlackPoint', age01, 0))
      const u = tracerU(t, s, t0, tile)
      // The palette row (record +0x48 -> TEXCOORD0.w, vertex 05aeb4fa): profilePalette at the profile's age.
      const palV = tracerValue(t, 'profilePalette', age01, 0)
      for (let side = 0; side < 2; side++) {
        const v = 2 * i + side
        pos.setXYZ(v, from.x + dir.x * s, from.y + dir.y * s, from.z + dir.z * s)
        dirs.setXYZ(v, dir.x, dir.y, dir.z)
        seg.setXYZ(v, width, side - 0.5, u)
        uv.setXY(v, alpha, black)
        pal.setX(v, palV)
      }
    }
    // Every vertex is written each frame: markLive skips the upload when none changed.
    for (const a of [pos, dirs, seg, uv, pal]) markLive(a, 2 * (RIBBON_STEPS + 1))
    return true
  }
}
