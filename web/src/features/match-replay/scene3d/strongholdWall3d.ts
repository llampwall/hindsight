// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * strongholdWall3d.ts — THE GAME'S STRONGHOLDS WALL: the boundary the Stronghold Capture Zone
 * object (mvar type 1818458590, bloc f95a2c76) draws around its zone, `mat 40970501` for a
 * cylinder (shader 4b0b3c94) and `mat 03abdcd4` for a box (shader 70d62c7e), blend 9.
 *
 * Source: infinite-library docs/research/zone-walls-and-objectives.md, "The Strongholds wall", and
 * the listings it lifts: forward permutation 59dd4d75 (4b0b3c94_59dd4d75_pixel.txt; line numbers
 * below are that listing's) and the box's 70d62c7e_f54610c8. CONFIRMED there unless marked:
 *
 *   L      = (P - origin) / worlduvtexscale, game axes (P the pixel's world position, origin the
 *            instance's translation)                                                  706-713
 *   Atop   = boundrymask.r @ xf(u, topborderoffset + v)
 *   B      = boundrymask.g @ xf(u, bottomborderoffset + v)                            800-828
 *   d      = dissolvetex.r @ xf(u, 1 - v)
 *   m      = min(max(smoothstep01(sat((0.3 - 1.3 sat(edgestep) + d) / edgethickness)), 0), 1.1)
 *   edgeGlow = sat((1 - m) m)                                                          836-892
 *   glow   = DepthIntensity (1 - sat((DepthMultiplier dd)^DepthContrast))
 *          + DepthIntensityBase (1 - sat((DepthMultiplierBase dd)^DepthContrastBase))  750-875
 *   camExp = lerp(CamExp_Emissive_Noon, CamExp_Emissive_Midnight,
 *                 sat((sat((pvExposure - 0.5) 2/3) 2.25 - 1 - Exposure_Noon) / (Exposure_Midnight - Exposure_Noon)))
 *                                                                                      776-799
 *   s      = scroll_speed GameTime
 *   sv     = 1 - L.z - zfloat - s scroll_axis.z
 *   wp1    = worldpatterntex.r @ xf(yfloat + L.y + s scroll_axis.y, sv)
 *   wp2    = worldpatterntex.r @ xf(1 - L.x - xfloat - s scroll_axis.x, sv)
 *   cylinder: f = frac(u + shift); q = sat(sat((f - masksize) / maskfeather) sat((1 - f - masksize) / maskfeather)
 *            + sat((f - masksize - 0.5) / maskfeather) + sat((1 - f - masksize - 0.5) / maskfeather))
 *            wp = wp1 sat(1 - q) + wp2 sat(q)                                          920-996
 *   box:     wp = wp1 sat(|N.x|) + wp2 sat(|N.y|), N the world normal (70d62c7e_f54610c8 953-973)
 *   W      = intensitybase + stripesworldmix wp wpint
 *   I      = lerp(int_bottom B + int_top Atop, intensity_both (B + Atop), intensity_blend)
 *   tcA    = lerp(tc, oc, invertcustomcolor), tcB = lerp(oc, tc, invertcustomcolor)
 *   Nc     = neutralteam B + neutralteam Atop incoming_neutral
 *   c      = lerp(lerp(lerp(Nc, B tcA + neutralteam Atop, neutral_capt), Nc tcA, capturing_cap),
 *                 B tcB + c2 Atop, capped_con)
 *   base   = sat(c W); col = base m camExp
 *   alpha  = (I m (base.r + base.g + base.b) + glow) camExp       (not clamped)
 *   pvDisableEmissives 0: col *= 1 + sat(W edgeGlow) camExp ((emissiveintensity edgeGlow + W) I + glow)
 *
 * WHAT THIS PORT CHOSE, each named:
 *  - Atop is sampled as the shader does. CONFIRMED from the install (TestZoneWallFromGame):
 *    9faaa92b's R is 0 at every texel, so the top-border terms are 0 on this bitmap.
 *  - Blend mode 9 is dst + src srcA (INFERRED, the Library's reading): the program writes
 *    col alpha and blends One, One; the destination's alpha is kept. col alpha is held to the
 *    half-float target's 65504.
 *  - Light units: col is the game's radiance before its exposure, drawn 1:1 under the view's
 *    (the game multiplies by lerp(pvExposure, pvAltExposure, sat(luma)); pvAltExposure taken as
 *    pvExposure, as the KotH wall and the sign family do). camExp reads the game's pvExposure as a
 *    VALUE: the view's own (`autoExposure3d.viewPvExposure`, 2^E of the game's metering law,
 *    without the view's UNIT_OFFSET). Where the view has none (level exposure off, before the first
 *    metering), camExp is BLOCKED and taken as 1. The fog on it is not drawn.
 *  - Geometry (`zoneWall3d`'s plan): the wall spans DownZ below to UpZ above the zone's origin, v 0
 *    at the bottom (the doc's INFERRED; the bitmap's G is 255 at v 0 and 0 by v 0.75, the glow fading
 *    up from the base). On the cylinder u starts at +Y (Halo) and turns counter-clockwise: the mask
 *    gives the X-Z projection (wp2, along L.x) where frac(u) is near 0 or 0.5, which only projects
 *    without smear on the faces looking along +-Y (INFERRED from the shader's own consistency; the
 *    mask is the same for either start on the Y axis and either turning). A box's u runs around its
 *    perimeter as the KotH wall's (it only reaches the mask and dissolve bitmaps, see below).
 *  - Runtime inputs. edgestep (boundary_dissolve) is held at the material's 0 while the zone shows
 *    (the show/hide wipe is not drawn): m is then 1 at every d, edgeGlow 0, and the dissolve bitmap
 *    has no effect. incoming_neutral and invertcustomcolor at the material's 0. The capture state
 *    (neutral_capturing, capturing_captured, captured_contested) and the two team colors come from
 *    the zone state model (`objectives3dModel.strongholdWallStateAt`, INFERRED mapping).
 *  - wpint (1..2) and intensity_both (0..8) are the material's periodic functions of `time`
 *    (`libtool material 40970501`: type 3, wave 2 cosine, frequency 1, phase 0): wave(x) =
 *    0.5 + 0.5 cos(2 pi x), the GPU particle program's cosine (`particleGenerators3d.periodicWave`,
 *    listing b0475d60), with x the game time in seconds (INFERRED: the CPU evaluator of material
 *    functions is not traced). intensity_both has no effect at intensity_blend 0.
 *  - Scene depth: the water's snapshot, as the KotH wall's (a render without one drops glow).
 *  - Textures: repeat wrap and mipmaps (the material's sampler states are not read).
 */
import * as THREE from 'three'

import type { ObjectiveElementReady } from '../layers/objectivesLayer'
import { viewPvExposure } from './autoExposure3d'
import { indexReads, libraryTexture } from './indexField3d'
import { drawOnce } from './singlePass3d'
import { makeWaterProbe, sharedWaterSnapshot, type WaterSnapshot } from './water3d'
import { defaultFetchJson, WALL_PLAN_GLSL, WallBatch, wallDimsOf, wallPose, zoneWallDir } from './zoneWall3d'

export const strongholdWallIndexUrl = (): string => `${zoneWallDir()}stronghold-wall.json`

/** The three texture slots the color pass reads, by the material's parameter names. */
export const STRONGHOLD_WALL_ROLES = ['boundrymask', 'dissolvetex', 'worldpatterntex'] as const
export type StrongholdWallRole = (typeof STRONGHOLD_WALL_ROLES)[number]

/** parseStrongholdWallIndex: the three textures of stronghold-wall.json, null when one is missing. */
export function parseStrongholdWallIndex(raw: unknown): Record<StrongholdWallRole, { file: string; srgb: boolean }> | null {
  const textures = (raw as { textures?: Record<string, { file?: unknown; srgb?: unknown }> } | null)?.textures
  if (!textures || typeof textures !== 'object') return null
  const out = {} as Record<StrongholdWallRole, { file: string; srgb: boolean }>
  for (const role of STRONGHOLD_WALL_ROLES) {
    const t = textures[role]
    if (!t || typeof t.file !== 'string' || t.file === '' || t.file.includes('/')) return null
    out[role] = { file: t.file, srgb: t.srgb === true }
  }
  return out
}

/**
 * The material constants (`libtool material 40970501 -shader` and `03abdcd4 -shader`: every
 * $Globals word by name; kept here, not read by the build).
 */
export interface StrongholdWallLaw {
  /** The cylinder's u-quadrant mask (masksize, maskfeather, shift); the box has none. */
  mask: [number, number, number] | null
  neutral: [number, number, number]
  invertcustomcolor: number
  /** boundrymask transform (scale x, scale y, offset x, offset y) and the two border offsets. */
  boundaryXf: [number, number, number, number]
  topborderoffset: number
  bottomborderoffset: number
  stripesworldmix: number
  dissolveXf: [number, number, number, number]
  /** Runtime (boundary_dissolve): held at the material's value. */
  edgestep: number
  edgethickness: number
  emissiveintensity: number
  intensitybase: number
  /** Runtime (incoming_neutral): held at the material's value. */
  incomingNeutral: number
  intensityBlend: number
  intTop: number
  intBottom: number
  /** intensity_both and wpint: [min, max] of their periodic function of time. */
  intensityBoth: [number, number]
  wpint: [number, number]
  patternXf: [number, number, number, number]
  worlduvtexscale: number
  scrollAxis: [number, number, number]
  scrollSpeed: number
  /** xfloat, yfloat, zfloat. */
  floats: [number, number, number]
  depthContrast: number
  depthMultiplier: number
  depthIntensity: number
  depthContrastBase: number
  depthMultiplierBase: number
  depthIntensityBase: number
  camExpMidnight: number
  exposureMidnight: number
  camExpNoon: number
  exposureNoon: number
}

/** mat 40970501, the cylinder's (c[0]..c[16]). */
export const CYLINDER_STRONGHOLD_LAW: StrongholdWallLaw = {
  mask: [0.375, 0.01, 0],
  neutral: [0.5457247, 0.5394797, 0.5394797],
  invertcustomcolor: 0,
  boundaryXf: [8, 1, 0, 0], topborderoffset: -0.05, bottomborderoffset: 0.05, stripesworldmix: 0.5,
  dissolveXf: [24, 1, 0, 0],
  edgestep: 0, edgethickness: 0.1, emissiveintensity: 50, intensitybase: 1.25,
  incomingNeutral: 0, intensityBlend: 0, intTop: 1, intBottom: 1,
  intensityBoth: [0, 8], wpint: [1, 2],
  patternXf: [1.2, 1.2, 0, 0], worlduvtexscale: 0.6, scrollAxis: [0, 0, -1], scrollSpeed: 0.25, floats: [0, 0, 0.5],
  depthContrast: 0.1, depthMultiplier: 2, depthIntensity: 8,
  depthContrastBase: 0.5, depthMultiplierBase: 50, depthIntensityBase: 100,
  camExpMidnight: 0.025, exposureMidnight: 2, camExpNoon: 1.2, exposureNoon: -1.75,
}

/** mat 03abdcd4, the box's: no u mask, int_top 8; every other value the cylinder's. */
export const BOX_STRONGHOLD_LAW: StrongholdWallLaw = { ...CYLINDER_STRONGHOLD_LAW, mask: null, intTop: 8 }

// ---------------------------------------------------------------------------------------------
// The CPU reference (the program computes the same; the tests read these).

const sat = (x: number) => Math.min(Math.max(x, 0), 1)
const powSafe = (x: number, p: number) => (x <= 0 ? (p > 0 ? 0 : 1) : Math.exp(Math.log(x) * p))
const fract = (x: number) => x - Math.floor(x)

/** camExpOf: the wall's camExp at the game's pvExposure; 1 where there is none (BLOCKED, see the header). */
export function camExpOf(law: StrongholdWallLaw, pvExposure: number): number {
  if (!Number.isFinite(pvExposure)) return 1
  const e = sat((pvExposure - 0.5) * (2 / 3)) * 2.25 - 1
  const t = sat((e - law.exposureNoon) / (law.exposureMidnight - law.exposureNoon))
  return law.camExpNoon + (law.camExpMidnight - law.camExpNoon) * t
}

/** timeFunction: a material periodic function of time, [min, max] over a cosine of 1 s (see the header). */
export function timeFunction(range: readonly [number, number], seconds: number): number {
  return range[0] + (range[1] - range[0]) * (0.5 + 0.5 * Math.cos(2 * Math.PI * seconds))
}

/** strongholdU: the cylinder's u at its plan coordinate t (0 at Halo +X, counter-clockwise): 0 at +Y. */
export function strongholdU(t: number): number {
  return fract(t - 0.25)
}

/** The cylinder's u mask q: 1 where the X-Z projection (wp2) draws, 0 where the Y-Z one (wp1) does. */
export function strongholdUMask(mask: readonly [number, number, number], u: number): number {
  const [size, feather, shift] = mask
  const f = fract(u + shift)
  return sat(sat((f - size) / feather) * sat((1 - f - size) / feather) + sat((f - size - 0.5) / feather) + sat((1 - f - size - 0.5) / feather))
}

/**
 * strongholdStripeUv: the two world pattern coordinates (before the texture transform) at the
 * position L (game axes, over worlduvtexscale) and game time `seconds`.
 */
export function strongholdStripeUv(law: StrongholdWallLaw, L: readonly [number, number, number], seconds: number): { u1: number; u2: number; v: number } {
  const s = law.scrollSpeed * seconds
  const [ax, ay, az] = law.scrollAxis
  const [xf, yf, zf] = law.floats
  return { u1: yf + L[1] + s * ay, u2: 1 - L[0] - xf - s * ax, v: 1 - L[2] - zf - s * az }
}

/** The wall's capture inputs and team colors (linear) for one instance. */
export interface StrongholdWallInputs {
  team: readonly [number, number, number]
  opposing: readonly [number, number, number]
  neutralCapturing: number
  capturingCaptured: number
  capturedContested: number
}

/** The texels and view terms one pixel reads. */
export interface StrongholdTexels {
  atop: number
  b: number
  dissolve: number
  /** worldpatterntex r at the two projections. */
  wp1: number
  wp2: number
  /** The projections' weights (cylinder: 1 - q and q; box: |N.x| and |N.y|). */
  w1: number
  w2: number
  /** |linear depth behind - linear depth of the pixel|, null without a snapshot (no glow). */
  dd: number | null
}

/**
 * strongholdWallPixel: the wall's color and alpha (the header's math) and what the blend adds
 * (`add` = col alpha), at wpint `wpint`, intensity_both `both` and camExp `camExp`.
 */
export function strongholdWallPixel(
  law: StrongholdWallLaw, x: StrongholdTexels, s: StrongholdWallInputs, wpint: number, both: number, camExp: number,
): { rgb: [number, number, number]; a: number; add: [number, number, number] } {
  const m0 = sat((0.3 - 1.3 * sat(law.edgestep) + x.dissolve) / law.edgethickness)
  const m = Math.min(Math.max(m0 * m0 * (3 - 2 * m0), 0), 1.1)
  const edgeGlow = sat((1 - m) * m)
  const glow = x.dd === null ? 0
    : law.depthIntensity * (1 - sat(powSafe(law.depthMultiplier * x.dd, law.depthContrast)))
      + law.depthIntensityBase * (1 - sat(powSafe(law.depthMultiplierBase * x.dd, law.depthContrastBase)))
  const wp = x.wp1 * sat(x.w1) + x.wp2 * sat(x.w2)
  const W = law.intensitybase + law.stripesworldmix * wp * wpint
  const I = (law.intBottom * x.b + law.intTop * x.atop) + (both * (x.b + x.atop) - (law.intBottom * x.b + law.intTop * x.atop)) * law.intensityBlend
  const inv = law.invertcustomcolor
  const base: number[] = []
  for (let i = 0; i < 3; i++) {
    const n = law.neutral[i]
    const tcA = s.team[i] + (s.opposing[i] - s.team[i]) * inv
    const tcB = s.opposing[i] + (s.team[i] - s.opposing[i]) * inv
    const nc = n * x.b + n * x.atop * law.incomingNeutral
    const c1 = nc + (x.b * tcA + n * x.atop - nc) * s.neutralCapturing
    const c2 = c1 + (nc * tcA - c1) * s.capturingCaptured
    const c3 = c2 + (x.b * tcB + c2 * x.atop - c2) * s.capturedContested
    base.push(sat(c3 * W))
  }
  const a = (I * m * (base[0] + base[1] + base[2]) + glow) * camExp
  const emissive = 1 + sat(W * edgeGlow) * camExp * ((law.emissiveintensity * edgeGlow + W) * I + glow)
  const rgb = base.map((c) => c * m * camExp * emissive) as [number, number, number]
  return { rgb, a, add: rgb.map((c) => Math.min(c * a, 65504)) as [number, number, number] }
}

// ---------------------------------------------------------------------------------------------
// The program.

const VERTEX = /* glsl */ `
#include <common>
#include <clipping_planes_pars_vertex>
attribute vec3 aWall;
attribute vec4 aDims;
attribute vec4 aTeamA;
attribute vec4 aTeamB;
attribute vec4 aStage;
uniform float uBox;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vOrigin;
varying float vViewDepth;
varying vec4 vTeamA;
varying vec4 vTeamB;
varying float vCapCap;
${WALL_PLAN_GLSL}
void main() {
  vec3 local;
  vec3 n;
  float u;
  float kothW;
  wallPlan(aWall, aDims, uBox, local, n, u, kothW);
  // The cylinder's u starts at Halo +Y (strongholdU); the box keeps its perimeter u.
  if (uBox < 0.5) u = fract(aWall.y - 0.25);
  mat4 model = modelMatrix * instanceMatrix;
  vec4 world = model * vec4(local, 1.0);
  vWorldPos = world.xyz;
  vWorldNormal = mat3(model) * n;
  vOrigin = (model * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec4 mvPosition = viewMatrix * world;
  vViewDepth = -mvPosition.z;
  vUv = vec2(u, aWall.z);
  vTeamA = aTeamA;
  vTeamB = aTeamB;
  vCapCap = aStage.x;
  gl_Position = projectionMatrix * mvPosition;
  #include <clipping_planes_vertex>
}
`

const FRAGMENT = /* glsl */ `
#include <common>
#include <packing>
#include <clipping_planes_pars_fragment>
uniform sampler2D uBoundary;
uniform sampler2D uDissolve;
uniform sampler2D uPattern;
uniform sampler2D uWaterDepth;
uniform float uWaterSnap;
uniform vec3 uWaterCam;
uniform float uBox;
uniform float uTime;
uniform float uCamExp;
uniform float uWpint;
uniform float uIntensityBoth;
uniform vec4 uBoundaryXf;
uniform vec2 uBorder;
uniform vec4 uDissolveXf;
uniform vec4 uPatternXf;
uniform vec3 uMask;
uniform vec3 uNeutral;
uniform float uInvert;
uniform vec4 uEdge;
uniform vec4 uInt;
uniform vec4 uStripe;
uniform vec3 uScrollAxis;
uniform vec3 uFloats;
uniform vec3 uDepth;
uniform vec3 uDepthBase;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vOrigin;
varying float vViewDepth;
varying vec4 vTeamA;
varying vec4 vTeamB;
varying float vCapCap;
float powSafe(float x, float p) { return x <= 0.0 ? (p > 0.0 ? 0.0 : 1.0) : exp2(log2(x) * p); }
void main() {
  #include <clipping_planes_fragment>
  float u = vUv.x;
  float v = vUv.y;
  float bu = u * uBoundaryXf.x + uBoundaryXf.z;
  float Atop = texture2D(uBoundary, vec2(bu, (uBorder.x + v) * uBoundaryXf.y + uBoundaryXf.w)).r;
  float B = texture2D(uBoundary, vec2(bu, (uBorder.y + v) * uBoundaryXf.y + uBoundaryXf.w)).g;
  float d = texture2D(uDissolve, vec2(u, 1.0 - v) * uDissolveXf.xy + uDissolveXf.zw).r;
  float m0 = clamp((0.3 - 1.3 * clamp(uEdge.x, 0.0, 1.0) + d) / uEdge.y, 0.0, 1.0);
  float m = min(max(m0 * m0 * (3.0 - 2.0 * m0), 0.0), 1.1);
  float edgeGlow = clamp((1.0 - m) * m, 0.0, 1.0);
  float glow = 0.0;
  if (uWaterSnap > 0.5) {
    float z = texelFetch(uWaterDepth, ivec2(gl_FragCoord.xy), 0).r;
    float behind = uWaterCam.z > 0.5 ? -orthographicDepthToViewZ(z, uWaterCam.x, uWaterCam.y) : -perspectiveDepthToViewZ(z, uWaterCam.x, uWaterCam.y);
    float dd = abs(behind - vViewDepth);
    glow = uDepth.z * (1.0 - clamp(powSafe(uDepth.y * dd, uDepth.x), 0.0, 1.0))
      + uDepthBase.z * (1.0 - clamp(powSafe(uDepthBase.y * dd, uDepthBase.x), 0.0, 1.0));
  }
  // World stripes: L in game axes (three (x, y, z) is Halo (x, -z, y) about the origin).
  vec3 rel = (vWorldPos - vOrigin) / uStripe.x;
  vec3 L = vec3(rel.x, -rel.z, rel.y);
  float s = uStripe.z * uTime;
  float sv = 1.0 - L.z - uFloats.z - s * uScrollAxis.z;
  float wp1 = texture2D(uPattern, vec2(uFloats.y + L.y + s * uScrollAxis.y, sv) * uPatternXf.xy + uPatternXf.zw).r;
  float wp2 = texture2D(uPattern, vec2(1.0 - L.x - uFloats.x - s * uScrollAxis.x, sv) * uPatternXf.xy + uPatternXf.zw).r;
  float w1;
  float w2;
  if (uBox < 0.5) {
    float f = fract(u + uMask.z);
    float q = clamp(clamp((f - uMask.x) / uMask.y, 0.0, 1.0) * clamp((1.0 - f - uMask.x) / uMask.y, 0.0, 1.0)
      + clamp((f - uMask.x - 0.5) / uMask.y, 0.0, 1.0) + clamp((1.0 - f - uMask.x - 0.5) / uMask.y, 0.0, 1.0), 0.0, 1.0);
    w1 = clamp(1.0 - q, 0.0, 1.0);
    w2 = q;
  } else {
    vec3 nw = normalize(vWorldNormal);
    w1 = clamp(abs(nw.x), 0.0, 1.0);
    w2 = clamp(abs(nw.z), 0.0, 1.0);
  }
  float wp = wp1 * w1 + wp2 * w2;
  float W = uEdge.w + uStripe.y * wp * uWpint;
  float I = mix(uInt.x * B + uInt.y * Atop, uIntensityBoth * (B + Atop), uInt.z);
  vec3 tcA = mix(vTeamA.rgb, vTeamB.rgb, uInvert);
  vec3 tcB = mix(vTeamB.rgb, vTeamA.rgb, uInvert);
  vec3 Nc = uNeutral * B + uNeutral * Atop * uInt.w;
  vec3 c1 = mix(Nc, B * tcA + uNeutral * Atop, vTeamA.a);
  vec3 c2 = mix(c1, Nc * tcA, vCapCap);
  vec3 c3 = mix(c2, B * tcB + c2 * Atop, vTeamB.a);
  vec3 base = clamp(c3 * W, 0.0, 1.0);
  vec3 col = base * m * uCamExp;
  float alpha = (I * m * (base.r + base.g + base.b) + glow) * uCamExp;
  col *= 1.0 + clamp(W * edgeGlow, 0.0, 1.0) * uCamExp * ((uEdge.z * edgeGlow + W) * I + glow);
  gl_FragColor = vec4(min(col * alpha, vec3(65504.0)), 0.0);
}
`

/** The program key: one program for both walls (the law and the box switch are uniforms). */
export const STRONGHOLD_WALL_TOKEN = 'stronghold-wall-v1'

export type StrongholdWallTextures = Record<StrongholdWallRole, THREE.Texture>

/** strongholdWallMaterial: the wall's program for `law` (`uBox` selects the box's plan and stripe weights). */
export function strongholdWallMaterial(law: StrongholdWallLaw, box: boolean, textures: StrongholdWallTextures, snapshot: WaterSnapshot = sharedWaterSnapshot()): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    name: box ? 'stronghold-wall-box' : 'stronghold-wall-cylinder',
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uBox: { value: box ? 1 : 0 },
      uBoundary: { value: textures.boundrymask },
      uDissolve: { value: textures.dissolvetex },
      uPattern: { value: textures.worldpatterntex },
      uTime: { value: 0 },
      uCamExp: { value: 1 },
      uWpint: { value: law.wpint[0] },
      uIntensityBoth: { value: law.intensityBoth[0] },
      uBoundaryXf: { value: new THREE.Vector4(...law.boundaryXf) },
      uBorder: { value: new THREE.Vector2(law.topborderoffset, law.bottomborderoffset) },
      uDissolveXf: { value: new THREE.Vector4(...law.dissolveXf) },
      uPatternXf: { value: new THREE.Vector4(...law.patternXf) },
      uMask: { value: new THREE.Vector3(...(law.mask ?? [0, 1, 0])) },
      uNeutral: { value: new THREE.Vector3(...law.neutral) },
      uInvert: { value: law.invertcustomcolor },
      uEdge: { value: new THREE.Vector4(law.edgestep, law.edgethickness, law.emissiveintensity, law.intensitybase) },
      uInt: { value: new THREE.Vector4(law.intBottom, law.intTop, law.intensityBlend, law.incomingNeutral) },
      uStripe: { value: new THREE.Vector4(law.worlduvtexscale, law.stripesworldmix, law.scrollSpeed, 0) },
      uScrollAxis: { value: new THREE.Vector3(...law.scrollAxis) },
      uFloats: { value: new THREE.Vector3(...law.floats) },
      uDepth: { value: new THREE.Vector3(law.depthContrast, law.depthMultiplier, law.depthIntensity) },
      uDepthBase: { value: new THREE.Vector3(law.depthContrastBase, law.depthMultiplierBase, law.depthIntensityBase) },
      // The scene's depth behind (shared with the water: the same uniform objects).
      uWaterDepth: snapshot.uniforms.uWaterDepth,
      uWaterSnap: snapshot.uniforms.uWaterSnap,
      uWaterCam: snapshot.uniforms.uWaterCam,
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    clipping: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  })
  m.customProgramCacheKey = () => STRONGHOLD_WALL_TOKEN
  return drawOnce(m)
}

// ---------------------------------------------------------------------------------------------
// The walls.

/** The per-instance attributes, in `WallBatch` order: (tc, neutral_capt), (oc, capped_con), (capturing_cap). */
const STRONGHOLD_ATTRS = ['aTeamA', 'aTeamB', 'aStage'] as const

/**
 * StrongholdWalls — the Strongholds walls of a match: two instanced batches (cylinders, boxes),
 * made at load with their program (the warm-up links and draws it), drawn once their three
 * textures have arrived (`prepare`, which also puts the scene snapshot's probe in the scene).
 */
export class StrongholdWalls {
  private readonly parent: THREE.Object3D
  private readonly snapshot: WaterSnapshot
  private readonly textures: StrongholdWallTextures
  private readonly owned: THREE.Texture[] = []
  private readonly cylinder: WallBatch
  private readonly box: WallBatch
  private probe: THREE.Mesh | null = null
  private preparing: Promise<void> | null = null
  private readonly p = new THREE.Vector3()
  private readonly q = new THREE.Quaternion()

  constructor(parent: THREE.Object3D, snapshot: WaterSnapshot = sharedWaterSnapshot()) {
    this.parent = parent
    this.snapshot = snapshot
    // Stand-in textures until the build's arrive (no image: the walls are not drawn meanwhile).
    this.textures = {} as StrongholdWallTextures
    for (const role of STRONGHOLD_WALL_ROLES) this.textures[role] = new THREE.Texture()
    this.cylinder = new WallBatch(parent, 'cylinder', strongholdWallMaterial(CYLINDER_STRONGHOLD_LAW, false, this.textures, snapshot), 'stronghold-wall', STRONGHOLD_ATTRS)
    this.box = new WallBatch(parent, 'box', strongholdWallMaterial(BOX_STRONGHOLD_LAW, true, this.textures, snapshot), 'stronghold-wall', STRONGHOLD_ATTRS)
  }

  /** The batches' meshes (census, tests). */
  get meshes(): THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] { return [this.cylinder.mesh, this.box.mesh] }

  /** ready: the three textures have their pixels. */
  get ready(): boolean {
    return STRONGHOLD_WALL_ROLES.every((role) => this.textures[role].image != null)
  }

  /**
   * prepare reads stronghold-wall.json, starts the three textures' loads (counted by `indexReads`,
   * which the warm-up waits for) and puts the snapshot probe in the scene. Once; never rejects.
   */
  prepare(fetchJson: (url: string) => Promise<unknown> = defaultFetchJson): Promise<void> {
    this.preparing ??= this.load(fetchJson)
    return this.preparing
  }

  private async load(fetchJson: (url: string) => Promise<unknown>): Promise<void> {
    if (!this.probe) {
      this.probe = makeWaterProbe(this.snapshot)
      this.probe.name = 'stronghold-wall-snapshot-probe'
      this.parent.add(this.probe)
    }
    let index: ReturnType<typeof parseStrongholdWallIndex> = null
    try {
      index = parseStrongholdWallIndex(await indexReads.track(fetchJson(strongholdWallIndexUrl())))
    } catch (err) {
      console.warn('replay 3D: the Strongholds wall index is unavailable (HUD set not rebuilt yet?)', err)
      return
    }
    if (!index) {
      console.warn('replay 3D: the Strongholds wall index lacks a texture; the Strongholds walls are not drawn')
      return
    }
    for (const role of STRONGHOLD_WALL_ROLES) {
      const entry = index[role]
      const tex = libraryTexture(`${zoneWallDir()}${entry.file}`, (err) => {
        console.warn('replay 3D: Strongholds wall texture unavailable', entry.file, err)
      })
      // D3D's convention (as the KotH wall): v = 0 is the first row; the tag's curve says sRGB or data.
      tex.flipY = false
      tex.colorSpace = entry.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
      tex.generateMipmaps = true
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping
      this.owned.push(tex)
      this.textures[role].dispose()
      this.textures[role] = tex
    }
    for (const mesh of this.meshes) {
      const u = mesh.material.uniforms
      u.uBoundary.value = this.textures.boundrymask
      u.uDissolve.value = this.textures.dissolvetex
      u.uPattern.value = this.textures.worldpatterntex
    }
  }

  begin(): void {
    this.cylinder.begin()
    this.box.begin()
  }

  /** add places zone `e`'s wall at its own origin with its capture inputs `s`. A wall of no height is not drawn. */
  add(e: ObjectiveElementReady, s: StrongholdWallInputs): void {
    const d = wallDimsOf(e)
    if (!(d.up + d.down > 0) || !(d.a > 0)) return
    wallPose(e, this.p, this.q)
    ;(d.family === 'cylinder' ? this.cylinder : this.box).add(this.p, this.q, d, [
      [s.team[0], s.team[1], s.team[2], s.neutralCapturing],
      [s.opposing[0], s.opposing[1], s.opposing[2], s.capturedContested],
      [s.capturingCaptured, 0, 0, 0],
    ])
  }

  /**
   * end shows this frame's walls at game time `seconds` (the stripes scroll and wpint pulses on it),
   * with camExp from the view's last pvExposure (`viewPvExposure`, set as the frame renders: at
   * most one frame old here).
   */
  end(seconds: number): void {
    const shown = this.ready
    const laws = [CYLINDER_STRONGHOLD_LAW, BOX_STRONGHOLD_LAW]
    this.meshes.forEach((mesh, i) => {
      const u = mesh.material.uniforms
      u.uTime.value = seconds
      u.uWpint.value = timeFunction(laws[i].wpint, seconds)
      u.uIntensityBoth.value = timeFunction(laws[i].intensityBoth, seconds)
      u.uCamExp.value = camExpOf(laws[i], viewPvExposure.value)
    })
    this.cylinder.end(shown)
    this.box.end(shown)
  }

  dispose(): void {
    this.cylinder.dispose()
    this.box.dispose()
    if (this.probe) {
      this.probe.removeFromParent()
      this.probe.geometry.dispose() // releases its hold on the snapshot
      this.probe = null
    }
    for (const t of this.owned) t.dispose()
    this.owned.length = 0
  }
}
