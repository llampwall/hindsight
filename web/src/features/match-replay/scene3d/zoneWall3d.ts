// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * zoneWall3d.ts — THE GAME'S KING OF THE HILL WALL: the boundary the KOTH Capture Zone object
 * (bloc 01a46de6) draws around a hill, `mat ddf152c1` for a cylinder (shader 386fc1fb) and
 * `mat 1fecdb71` for a box (shader e6e56090).
 *
 * Source: infinite-library docs/research/zone-walls-and-objectives.md, "The King of the Hill wall"
 * and its pixel math, lifted from the forward transparent permutation b19e1167
 * (386fc1fb_b19e1167_pixel.txt, 386fc1fb_9622654c_vertex.txt). CONFIRMED there unless marked:
 *
 *   t      = game time (s)
 *   vfade  = 1 - |2v - 1|^fade_pow
 *   U      = round(koth_w 12) u                    V = 2v (koth_ph + koth_nh) - 2 koth_nh
 *   scan   = scan_t.g @ (U, V + scan_s t)          B = V + band_anim t
 *   d      = dissolvetex.r @ (U, 1 - V)
 *   m      = smoothstep01(saturate((0.3 - 1.3 saturate(edgestep) + d) / edgethickness))
 *   edgeGlow = saturate(m (1 - m))
 *   pat    = pattern_tex.rg @ xf(U + scan_i (2 scan - 1), V)
 *   tint   = lerp(neutralteam, team color, capturing_cap) m
 *   dd     = |linear depth of the scene behind - linear depth of the fragment|
 *   glow   = (DepthIntensity (1 - sat((DepthMultiplier dd)^DepthContrast))
 *            + DepthIntensityBase (1 - sat((DepthMultiplierBase dd)^DepthContrastBase))) vfade
 *   rim    = edge_in (1 - sat(dot(-viewDir, normal)))^edge_pow
 *   band   = band_tex.r @ xf(U, B)                 band2 = band_tex.r @ xf(U + 0.07, B + 0.07)
 *   body   = band_i pat.r + pat.g + (band_ib band + rim) vfade
 *   I      = lerp(1, scan, scan_d) opacity body + glow
 *   rgb    = I (1 + emissiveintensity edgeGlow^2) tint
 *   A      = (drk_adjust + blk_adjust band2) vfade
 *
 * WHAT THIS PORT CHOSE, each INFERRED and named:
 *  - Geometry. The engine builds the boundary mesh at runtime; its UVs are not decoded (the box's
 *    shader e6e56090 is not lifted). The wall spans DownZ below to UpZ above the zone's own origin
 *    (the map file's center z, not the floor under it: the bright ground line is where the wall
 *    meets the scene, from the depth term), v 0 at the bottom to 1 at the top, so koth_ph = UpZ,
 *    koth_nh = DownZ, and V is twice the height above the origin. u runs 0..1 around the
 *    perimeter, counter-clockwise in Halo axes seen from above. koth_w is the cylinder's radius;
 *    a box takes the radius of the circle of its perimeter (perimeter / 2 pi), so its tiles keep
 *    the cylinder's density (about 1.9 per unit around, 2 per unit up).
 *  - round() is HLSL's, which DXC compiles to round-half-to-even (`roundEven` here).
 *  - Team color. The game reads a per-view team color table by the object's team; the view has the
 *    zone's display ink (`zoneDisplayInkAt`): an owned hill takes its owner's ink with
 *    capturing_cap 1, a neutral one neutralteam with capturing_cap 0 (capturing_cap's function
 *    input fd6aecfb is not decoded).
 *  - edgestep and scan_i are runtime (function ea2c2b33, not decoded): held at the material's
 *    0.17 and 0.002 while the hill shows; the show/hide wipe is not drawn.
 *  - Blending: blend mode 5 as premultiplied, src One, dst OneMinusSrcAlpha (the doc's INFERRED).
 *    The game's A is not clamped; here it is clamped to [0, 1] so the blend never writes a
 *    negative into the view's half-float buffer (what the game's target does with A > 1 is not
 *    decoded). The destination's alpha is left as it is.
 *  - Back faces: drawn, with the normal flipped (the doc's INFERRED), so a back face's rim is not
 *    the full edge_in.
 *  - Light units: rgb is the game's radiance, drawn 1:1 under the scene's exposure (the game's
 *    lerp(pvExposure, pvAltExposure) taken as pvExposure, as the sign and screen families do:
 *    `lighting.emissionLevel`'s comment: equal in steady state). The game's fog on it is not drawn.
 *  - Scene depth: the water's snapshot (`water3d.WaterSnapshot`, copied after the opaque pass); a
 *    render without one drops the depth term (glow 0). Linear depth is in world units, the game's
 *    pvDepthConstants assumed to be in the same units as the map file's.
 *  - Textures: sampled with repeat wrap and mipmaps, but pattern_tex clamped in V (one glyph band
 *    at the base, as the game shows it; the tag's address mode is not resolved).
 */
import { serverUrl } from '@/lib/api/client'
import * as THREE from 'three'

import type { ObjectiveElementReady } from '../layers/objectivesLayer'
import { warmDrawn } from './compileReady3d'
import { indexReads, libraryTexture } from './indexField3d'
import { drawOnce } from './singlePass3d'
import { toThree } from './tracks3d'
import { makeWaterProbe, sharedWaterSnapshot, type WaterSnapshot } from './water3d'

/** The HUD set's folder, where the build writes the wall's bitmaps (Go `weaponicons/zonewall.go`). */
export const zoneWallDir = (): string => serverUrl('/static/weapons-assets/halo_infinite/hud/')
export const zoneWallIndexUrl = (): string => `${zoneWallDir()}zone-wall.json`

/** The four texture slots the color pass reads, by the material's parameter names. */
export const ZONE_WALL_ROLES = ['pattern_tex', 'dissolvetex', 'scan_t', 'band_tex'] as const
export type ZoneWallRole = (typeof ZONE_WALL_ROLES)[number]

/** One texture of zone-wall.json (Go `weaponicons.ZoneWallTexture`). */
export interface ZoneWallTextureEntry {
  file: string
  srgb: boolean
}

/** parseZoneWallIndex: the four textures of zone-wall.json, null when one is missing. */
export function parseZoneWallIndex(raw: unknown): Record<ZoneWallRole, ZoneWallTextureEntry> | null {
  const textures = (raw as { textures?: Record<string, Partial<ZoneWallTextureEntry>> } | null)?.textures
  if (!textures || typeof textures !== 'object') return null
  const out = {} as Record<ZoneWallRole, ZoneWallTextureEntry>
  for (const role of ZONE_WALL_ROLES) {
    const t = textures[role]
    if (!t || typeof t.file !== 'string' || t.file === '' || t.file.includes('/')) return null
    out[role] = { file: t.file, srgb: t.srgb === true }
  }
  return out
}

/**
 * The material constants (`libtool material -shader ddf152c1`, zone-walls-and-objectives.md;
 * kept here, not read by the build: reading them by byte needs shader 386fc1fb's $Globals layout).
 * `mat 1fecdb71` (the box) has the same values but edge_in 0 and edge_pow 0.
 */
export interface ZoneWallLaw {
  depthContrast: number
  depthMultiplier: number
  depthIntensity: number
  depthContrastBase: number
  depthMultiplierBase: number
  depthIntensityBase: number
  opacity: number
  /** neutralteam, linear. */
  neutral: [number, number, number]
  /** pattern_tex transform: scale x, scale y, offset x, offset y. */
  patternXf: [number, number, number, number]
  /** Runtime (ea2c2b33): held at the material's value. */
  edgestep: number
  edgethickness: number
  emissiveintensity: number
  /** Runtime (ea2c2b33): held at the material's value. */
  scanI: number
  scanS: number
  scanD: number
  /** band_tex transform. */
  bandXf: [number, number, number, number]
  bandI: number
  bandAnim: number
  bandIb: number
  edgeIn: number
  edgePow: number
  drkAdjust: number
  blkAdjust: number
  fadePow: number
}

/** mat ddf152c1, the cylinder's. */
export const CYLINDER_WALL_LAW: ZoneWallLaw = {
  depthContrast: 0.1, depthMultiplier: 5, depthIntensity: 3,
  depthContrastBase: 2, depthMultiplierBase: 100, depthIntensityBase: 10,
  opacity: 0.3, neutral: [0.27889434, 0.27889434, 0.27889434],
  patternXf: [1, 1.1, 0, 0.025],
  edgestep: 0.17, edgethickness: 0.1, emissiveintensity: 50,
  scanI: 0.002, scanS: -0.01, scanD: 0.5,
  bandXf: [1, 1, 0, 0.025], bandI: 20, bandAnim: -0.015, bandIb: 1,
  edgeIn: 10, edgePow: 20, drkAdjust: 0.1, blkAdjust: 2, fadePow: 10,
}

/** mat 1fecdb71, the box's: the cylinder's values with no rim. */
export const BOX_WALL_LAW: ZoneWallLaw = { ...CYLINDER_WALL_LAW, edgeIn: 0, edgePow: 0 }

// ---------------------------------------------------------------------------------------------
// The CPU reference (the shader computes the same; the tests read these).

const sat = (x: number) => Math.min(Math.max(x, 0), 1)
/**
 * The program's pow, exp2(log2(x) p): 0 at x = 0 for p > 0, and 1 at p = 0 (the box's rim, edge_pow
 * 0, times edge_in 0: kept finite where exp(-inf x 0) would be NaN).
 */
const powSafe = (x: number, p: number) => (x <= 0 ? (p > 0 ? 0 : 1) : Math.exp(Math.log(x) * p))
/** HLSL round (DXC round_ne): to the nearest integer, a half to the even one. */
export function roundEven(x: number): number {
  const r = Math.round(x)
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r
}

/** kothU: U for perimeter coordinate u on a wall of koth_w `kothW` (a whole number of tiles around). */
export function kothU(u: number, kothW: number): number {
  return roundEven(kothW * 12) * u
}

/** kothV: V for height coordinate v (0 bottom, 1 top) on a wall spanning koth_nh below to koth_ph above. */
export function kothV(v: number, ph: number, nh: number): number {
  return 2 * v * (ph + nh) - 2 * nh
}

/** The heights and the plan of one wall instance (world units). */
export interface WallDims {
  family: 'cylinder' | 'box'
  /** Cylinder: radius; box: half extent along its axis. */
  a: number
  /** Box: half extent across its axis (unused for a cylinder). */
  b: number
  up: number
  down: number
}

/** wallDimsOf: an objective zone's wall dimensions (`ObjectiveElementReady`). */
export function wallDimsOf(e: ObjectiveElementReady): WallDims {
  const family = e.family === 'cylinder' ? 'cylinder' : 'box'
  return family === 'cylinder'
    ? { family, a: e.radius, b: 0, up: e.upZ, down: e.downZ }
    : { family, a: e.halfX, b: e.halfY, up: e.upZ, down: e.downZ }
}

/** kothWOf: the wall's koth_w: the cylinder's radius, a box's perimeter / 2 pi (see the header). */
export function kothWOf(d: WallDims): number {
  return d.family === 'cylinder' ? d.a : (4 * (d.a + d.b)) / (2 * Math.PI)
}

/**
 * The box's four sides in its own plan (X along its axis, Y across, Halo handedness),
 * counter-clockwise from above: start corner, end corner, outward normal.
 */
function boxSide(side: number, hx: number, hy: number): { a0: [number, number]; a1: [number, number]; n: [number, number]; before: number } {
  switch (side) {
    case 0: return { a0: [-hx, -hy], a1: [hx, -hy], n: [0, -1], before: 0 }
    case 1: return { a0: [hx, -hy], a1: [hx, hy], n: [1, 0], before: 2 * hx }
    case 2: return { a0: [hx, hy], a1: [-hx, hy], n: [0, 1], before: 2 * hx + 2 * hy }
    default: return { a0: [-hx, hy], a1: [-hx, -hy], n: [-1, 0], before: 4 * hx + 2 * hy }
  }
}

/**
 * wallVertex: where a wall vertex goes (its geometry's `aWall` = (side, t, v): a cylinder's side
 * is ignored and t is its u) in the instance's own frame, three axes (Halo plan (X, Y) is three
 * (x, -z)), with its outward normal, u and koth_w. The vertex program computes the same.
 */
export function wallVertex(wall: readonly [number, number, number], d: WallDims): { pos: [number, number, number]; normal: [number, number, number]; u: number; kothW: number } {
  const [side, t, v] = wall
  const y = -d.down + (d.up + d.down) * v
  if (d.family === 'cylinder') {
    const a = t * 2 * Math.PI
    return { pos: [Math.cos(a) * d.a, y, -Math.sin(a) * d.a], normal: [Math.cos(a), 0, -Math.sin(a)], u: t, kothW: d.a }
  }
  const s = boxSide(Math.round(side), d.a, d.b)
  const px = s.a0[0] + (s.a1[0] - s.a0[0]) * t
  const py = s.a0[1] + (s.a1[1] - s.a0[1]) * t
  const len = Math.hypot(s.a1[0] - s.a0[0], s.a1[1] - s.a0[1])
  const perimeter = 4 * (d.a + d.b)
  return { pos: [px, y, -py], normal: [s.n[0], 0, -s.n[1]], u: perimeter > 0 ? (s.before + t * len) / perimeter : 0, kothW: kothWOf(d) }
}

/** The texels one pixel of the wall reads, and its view terms. */
export interface WallTexels {
  /** pattern_tex r and g at the pixel's pattern coordinate. */
  patR: number
  patG: number
  /** scan_t g. */
  scan: number
  /** dissolvetex r. */
  dissolve: number
  /** band_tex r at (U, B) and at (U + 0.07, B + 0.07). */
  band: number
  band2: number
  /** |linear depth behind - linear depth of the pixel|, null without a snapshot (no glow). */
  dd: number | null
  /** dot(toward the eye, the side's normal). */
  nDotV: number
}

/**
 * zoneWallPixel: the wall's color and alpha at height coordinate `v` (the header's math), for a
 * team color `team` (linear) at capturing_cap `cap`. A is clamped to [0, 1] as the program does.
 */
export function zoneWallPixel(law: ZoneWallLaw, v: number, x: WallTexels, team: readonly [number, number, number], cap: number): { rgb: [number, number, number]; a: number } {
  const vfade = 1 - powSafe(Math.abs(2 * v - 1), law.fadePow)
  const m0 = sat((0.3 - 1.3 * sat(law.edgestep) + x.dissolve) / law.edgethickness)
  const m = m0 * m0 * (3 - 2 * m0)
  const edgeGlow = sat(m * (1 - m))
  const glow = x.dd === null ? 0
    : (law.depthIntensity * (1 - sat(powSafe(law.depthMultiplier * x.dd, law.depthContrast)))
      + law.depthIntensityBase * (1 - sat(powSafe(law.depthMultiplierBase * x.dd, law.depthContrastBase)))) * vfade
  const rim = law.edgeIn * powSafe(1 - sat(x.nDotV), law.edgePow)
  const body = law.bandI * x.patR + x.patG + (law.bandIb * x.band + rim) * vfade
  const intensity = (1 + (x.scan - 1) * law.scanD) * law.opacity * body + glow
  const k = intensity * (1 + law.emissiveintensity * edgeGlow * edgeGlow)
  const rgb = [0, 1, 2].map((i) => k * (law.neutral[i] + (team[i] - law.neutral[i]) * cap) * m) as [number, number, number]
  return { rgb, a: sat((law.drkAdjust + law.blkAdjust * x.band2) * vfade) }
}

// ---------------------------------------------------------------------------------------------
// The geometry.

/** Segments around a cylinder wall. */
const CYLINDER_SEGMENTS = 64

/**
 * zoneWallGeometry: a wall's mesh as `aWall` = (side, t, v) per vertex; the vertex program places
 * it from the instance's dimensions (`aDims`). Triangles face out (counter-clockwise from outside,
 * for the program's positions; `wallVertex`). The position attribute is a unit stand-in (bounds,
 * census): the batch is never culled.
 */
export function zoneWallGeometry(family: 'cylinder' | 'box'): THREE.BufferGeometry {
  const wall: number[] = []
  const index: number[] = []
  const strip = (side: number, columns: number) => {
    const base = wall.length / 3
    for (let i = 0; i <= columns; i++) {
      const t = i / columns
      wall.push(side, t, 0, side, t, 1)
    }
    for (let i = 0; i < columns; i++) {
      const b0 = base + 2 * i
      const t0 = b0 + 1
      const b1 = b0 + 2
      const t1 = b0 + 3
      index.push(b0, b1, t1, b0, t1, t0)
    }
  }
  if (family === 'cylinder') strip(0, CYLINDER_SEGMENTS)
  else for (let s = 0; s < 4; s++) strip(s, 1)
  const g = new THREE.BufferGeometry()
  const n = wall.length / 3
  const unit: WallDims = { family, a: 1, b: 1, up: 1, down: 0 }
  const position = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) position.set(wallVertex([wall[3 * i], wall[3 * i + 1], wall[3 * i + 2]], unit).pos, 3 * i)
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute('aWall', new THREE.Float32BufferAttribute(wall, 3))
  g.setIndex(index)
  return g
}

// ---------------------------------------------------------------------------------------------
// The program.

/**
 * The wall's plan in the vertex program (`wallVertex`'s copy): from `aWall` (side, t, v) and
 * `aDims` (a, b, up, down), the instance-frame position, outward normal, perimeter u and koth_w.
 */
export const WALL_PLAN_GLSL = /* glsl */ `
void wallPlan(vec3 wall, vec4 dims, float box, out vec3 local, out vec3 n, out float u, out float kothW) {
  float y = mix(-dims.w, dims.z, wall.z);
  if (box < 0.5) {
    float a = wall.y * 6.283185307179586;
    local = vec3(cos(a) * dims.x, y, -sin(a) * dims.x);
    n = vec3(cos(a), 0.0, -sin(a));
    u = wall.y;
    kothW = dims.x;
  } else {
    float hx = dims.x;
    float hy = dims.y;
    int side = int(wall.x + 0.5);
    vec2 a0; vec2 a1; vec2 nn; float before;
    if (side == 0) { a0 = vec2(-hx, -hy); a1 = vec2(hx, -hy); nn = vec2(0.0, -1.0); before = 0.0; }
    else if (side == 1) { a0 = vec2(hx, -hy); a1 = vec2(hx, hy); nn = vec2(1.0, 0.0); before = 2.0 * hx; }
    else if (side == 2) { a0 = vec2(hx, hy); a1 = vec2(-hx, hy); nn = vec2(0.0, 1.0); before = 2.0 * hx + 2.0 * hy; }
    else { a0 = vec2(-hx, hy); a1 = vec2(-hx, -hy); nn = vec2(-1.0, 0.0); before = 4.0 * hx + 2.0 * hy; }
    vec2 p = mix(a0, a1, wall.y);
    float perimeter = 4.0 * (hx + hy);
    local = vec3(p.x, y, -p.y);
    n = vec3(nn.x, 0.0, -nn.y);
    u = perimeter > 0.0 ? (before + wall.y * length(a1 - a0)) / perimeter : 0.0;
    kothW = perimeter / 6.283185307179586;
  }
}
`

const VERTEX = /* glsl */ `
#include <common>
#include <clipping_planes_pars_vertex>
attribute vec3 aWall;
attribute vec4 aDims;
attribute vec4 aTeam;
uniform float uBox;
varying vec2 vWall;
varying vec3 vKoth;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying float vViewDepth;
varying vec4 vTeam;
${WALL_PLAN_GLSL}
void main() {
  float up = aDims.z;
  float down = aDims.w;
  vec3 local;
  vec3 n;
  float u;
  float kothW;
  wallPlan(aWall, aDims, uBox, local, n, u, kothW);
  mat4 model = modelMatrix * instanceMatrix;
  vec4 world = model * vec4(local, 1.0);
  vWorldPos = world.xyz;
  vWorldNormal = mat3(model) * n;
  vec4 mvPosition = viewMatrix * world;
  vViewDepth = -mvPosition.z;
  vWall = vec2(u, aWall.z);
  vKoth = vec3(kothW, up, down);
  vTeam = aTeam;
  gl_Position = projectionMatrix * mvPosition;
  #include <clipping_planes_vertex>
}
`

const FRAGMENT = /* glsl */ `
#include <common>
#include <packing>
#include <clipping_planes_pars_fragment>
uniform sampler2D uPattern;
uniform sampler2D uDissolve;
uniform sampler2D uScan;
uniform sampler2D uBand;
uniform sampler2D uWaterDepth;
uniform float uWaterSnap;
uniform vec3 uWaterCam;
uniform float uTime;
uniform vec3 uDepth;
uniform vec3 uDepthBase;
uniform vec4 uPatternXf;
uniform vec4 uBandXf;
uniform vec4 uScanLaw;
uniform vec4 uEdge;
uniform vec3 uBandLaw;
uniform vec4 uRim;
uniform vec3 uNeutral;
varying vec2 vWall;
varying vec3 vKoth;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying float vViewDepth;
varying vec4 vTeam;
float powSafe(float x, float p) { return x <= 0.0 ? (p > 0.0 ? 0.0 : 1.0) : exp2(log2(x) * p); }
void main() {
  #include <clipping_planes_fragment>
  float v = vWall.y;
  float vfade = 1.0 - powSafe(abs(2.0 * v - 1.0), uEdge.w);
  float U = roundEven(vKoth.x * 12.0) * vWall.x;
  float V = 2.0 * v * (vKoth.y + vKoth.z) - 2.0 * vKoth.z;
  float scan = texture2D(uScan, vec2(U, V + uScanLaw.y * uTime)).g;
  float B = V + uBandLaw.y * uTime;
  float d = texture2D(uDissolve, vec2(U, 1.0 - V)).r;
  float m0 = clamp((0.3 - 1.3 * clamp(uEdge.x, 0.0, 1.0) + d) / uEdge.y, 0.0, 1.0);
  float m = m0 * m0 * (3.0 - 2.0 * m0);
  float edgeGlow = clamp(m * (1.0 - m), 0.0, 1.0);
  vec2 pat = texture2D(uPattern, vec2(U + uScanLaw.x * (2.0 * scan - 1.0), V) * uPatternXf.xy + uPatternXf.zw).rg;
  vec3 tint = mix(uNeutral, vTeam.rgb, vTeam.a) * m;
  float glow = 0.0;
  if (uWaterSnap > 0.5) {
    float z = texelFetch(uWaterDepth, ivec2(gl_FragCoord.xy), 0).r;
    float behind = uWaterCam.z > 0.5 ? -orthographicDepthToViewZ(z, uWaterCam.x, uWaterCam.y) : -perspectiveDepthToViewZ(z, uWaterCam.x, uWaterCam.y);
    float dd = abs(behind - vViewDepth);
    glow = (uDepth.z * (1.0 - clamp(powSafe(uDepth.y * dd, uDepth.x), 0.0, 1.0))
      + uDepthBase.z * (1.0 - clamp(powSafe(uDepthBase.y * dd, uDepthBase.x), 0.0, 1.0))) * vfade;
  }
  vec3 nrm = normalize(vWorldNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 toEye = normalize(cameraPosition - vWorldPos);
  float rim = uRim.x * powSafe(1.0 - clamp(dot(toEye, nrm), 0.0, 1.0), uRim.y);
  float band = texture2D(uBand, vec2(U, B) * uBandXf.xy + uBandXf.zw).r;
  float body = uBandLaw.x * pat.r + pat.g + (uBandLaw.z * band + rim) * vfade;
  float I = mix(1.0, scan, uScanLaw.z) * uScanLaw.w * body + glow;
  vec3 rgb = I * (1.0 + uEdge.z * edgeGlow * edgeGlow) * tint;
  float band2 = texture2D(uBand, vec2(U + 0.07, B + 0.07) * uBandXf.xy + uBandXf.zw).r;
  float A = (uRim.z + uRim.w * band2) * vfade;
  gl_FragColor = vec4(rgb, clamp(A, 0.0, 1.0));
}
`

/** The program key: one program for both walls (the law and the box switch are uniforms). */
export const ZONE_WALL_TOKEN = 'zone-wall-v1'

/** The four textures the walls share. */
export type ZoneWallTextures = Record<ZoneWallRole, THREE.Texture>

/** zoneWallMaterial: the wall's program for `law` (`uBox` selects the box's plan in the vertex program). */
export function zoneWallMaterial(law: ZoneWallLaw, box: boolean, textures: ZoneWallTextures, snapshot: WaterSnapshot = sharedWaterSnapshot()): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    name: box ? 'zone-wall-box' : 'zone-wall-cylinder',
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uBox: { value: box ? 1 : 0 },
      uPattern: { value: textures.pattern_tex },
      uDissolve: { value: textures.dissolvetex },
      uScan: { value: textures.scan_t },
      uBand: { value: textures.band_tex },
      uTime: { value: 0 },
      uDepth: { value: new THREE.Vector3(law.depthContrast, law.depthMultiplier, law.depthIntensity) },
      uDepthBase: { value: new THREE.Vector3(law.depthContrastBase, law.depthMultiplierBase, law.depthIntensityBase) },
      uPatternXf: { value: new THREE.Vector4(...law.patternXf) },
      uBandXf: { value: new THREE.Vector4(...law.bandXf) },
      uScanLaw: { value: new THREE.Vector4(law.scanI, law.scanS, law.scanD, law.opacity) },
      uEdge: { value: new THREE.Vector4(law.edgestep, law.edgethickness, law.emissiveintensity, law.fadePow) },
      uBandLaw: { value: new THREE.Vector3(law.bandI, law.bandAnim, law.bandIb) },
      uRim: { value: new THREE.Vector4(law.edgeIn, law.edgePow, law.drkAdjust, law.blkAdjust) },
      uNeutral: { value: new THREE.Vector3(...law.neutral) },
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
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  })
  m.customProgramCacheKey = () => ZONE_WALL_TOKEN
  return drawOnce(m)
}

// ---------------------------------------------------------------------------------------------
// The batch.

/** Walls per batch. */
const WALL_CAP = 64

/** A wall instance's per-instance vec4s, in the batch's attribute order. */
export type WallInstanceValues = readonly (readonly [number, number, number, number])[]

/**
 * One family's instanced walls: per instance its pose (instanceMatrix), `aDims` (a, b, up, down)
 * and the program's own vec4 attributes (`attrs`, filled in that order by `add`).
 */
export class WallBatch {
  readonly mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private readonly dims: THREE.InstancedBufferAttribute
  private readonly extra: THREE.InstancedBufferAttribute[]
  private n = 0
  private readonly m = new THREE.Matrix4()
  private readonly one = new THREE.Vector3(1, 1, 1)

  constructor(parent: THREE.Object3D, family: 'cylinder' | 'box', material: THREE.ShaderMaterial, name = 'zone-wall', attrs: readonly string[] = ['aTeam']) {
    const g = zoneWallGeometry(family)
    const vec4s = () => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(WALL_CAP * 4), 4)
      a.setUsage(THREE.DynamicDrawUsage)
      return a
    }
    this.dims = vec4s()
    g.setAttribute('aDims', this.dims)
    this.extra = attrs.map((attr) => {
      const a = vec4s()
      g.setAttribute(attr, a)
      return a
    })
    this.mesh = new THREE.InstancedMesh(g, material, WALL_CAP)
    this.mesh.name = `${name}-${family}`
    this.mesh.count = 0
    this.mesh.frustumCulled = false
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    // Drawn once by the warm-up at one (degenerate) instance: its first real draw links nothing.
    warmDrawn.add(this.mesh)
    parent.add(this.mesh)
  }

  begin(): void { this.n = 0 }

  add(pos: THREE.Vector3, rot: THREE.Quaternion, d: WallDims, values: WallInstanceValues): void {
    if (this.n >= WALL_CAP) return
    this.mesh.setMatrixAt(this.n, this.m.compose(pos, rot, this.one))
    this.dims.setXYZW(this.n, d.a, d.b, d.up, d.down)
    this.extra.forEach((a, i) => {
      const v = values[i] ?? [0, 0, 0, 0]
      a.setXYZW(this.n, v[0], v[1], v[2], v[3])
    })
    this.n++
  }

  end(shown: boolean): void {
    this.mesh.count = shown ? this.n : 0
    if (this.mesh.count === 0) return
    this.mesh.instanceMatrix.needsUpdate = true
    this.dims.needsUpdate = true
    for (const a of this.extra) a.needsUpdate = true
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.dispose()
  }
}

const Y_AXIS = new THREE.Vector3(0, 1, 0)

/**
 * wallPose: where a zone's wall instance goes (its own origin, the map file's center) and how it
 * turns (a box's local X follows `fwd`: Halo (x, y) becomes (x, -y) in the three.js plane).
 */
export function wallPose(e: ObjectiveElementReady, pos: THREE.Vector3, rot: THREE.Quaternion): void {
  pos.set(...toThree(e.x, e.y, e.z))
  if (e.family === 'cylinder') rot.identity()
  else rot.setFromAxisAngle(Y_AXIS, Math.atan2(e.fwd.y, e.fwd.x))
}

/**
 * ZoneWalls — the hill walls of a match: two instanced batches (cylinders, boxes), made at load
 * with their program (the warm-up links and draws it), drawn once their four textures have
 * arrived (`prepare`). `prepare` also puts the scene snapshot's probe in the scene (the depth
 * term's scene depth); the snapshot is taken once per render however many probes there are.
 */
export class ZoneWalls {
  private readonly parent: THREE.Object3D
  private readonly snapshot: WaterSnapshot
  private readonly textures: ZoneWallTextures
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
    this.textures = {} as ZoneWallTextures
    for (const role of ZONE_WALL_ROLES) this.textures[role] = new THREE.Texture()
    this.cylinder = new WallBatch(parent, 'cylinder', zoneWallMaterial(CYLINDER_WALL_LAW, false, this.textures, snapshot))
    this.box = new WallBatch(parent, 'box', zoneWallMaterial(BOX_WALL_LAW, true, this.textures, snapshot))
  }

  /** The batches' meshes (census, tests). */
  get meshes(): THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] { return [this.cylinder.mesh, this.box.mesh] }

  /** ready: the four textures have their pixels. */
  get ready(): boolean {
    return ZONE_WALL_ROLES.every((role) => this.textures[role].image != null)
  }

  /**
   * prepare reads zone-wall.json, starts the four textures' loads (counted by `indexReads`, which
   * the warm-up waits for) and puts the snapshot probe in the scene. Once; never rejects.
   */
  prepare(fetchJson: (url: string) => Promise<unknown> = defaultFetchJson): Promise<void> {
    this.preparing ??= this.load(fetchJson)
    return this.preparing
  }

  private async load(fetchJson: (url: string) => Promise<unknown>): Promise<void> {
    if (!this.probe) {
      this.probe = makeWaterProbe(this.snapshot)
      this.probe.name = 'zone-wall-snapshot-probe'
      this.parent.add(this.probe)
    }
    let index: Record<ZoneWallRole, ZoneWallTextureEntry> | null = null
    try {
      index = parseZoneWallIndex(await indexReads.track(fetchJson(zoneWallIndexUrl())))
    } catch (err) {
      console.warn('replay 3D: the hill wall index is unavailable (HUD set not rebuilt yet?)', err)
      return
    }
    if (!index) {
      console.warn('replay 3D: the hill wall index lacks a texture; the hill walls are not drawn')
      return
    }
    for (const role of ZONE_WALL_ROLES) {
      const entry = index[role]
      const tex = libraryTexture(`${zoneWallDir()}${entry.file}`, (err) => {
        console.warn('replay 3D: hill wall texture unavailable', entry.file, err)
      })
      // D3D's convention (as translocatorShell3d): v = 0 is the first row. The tag's curve says
      // how the game samples it: sRGB view (curve 5) or plain data.
      tex.flipY = false
      tex.colorSpace = entry.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
      tex.generateMipmaps = true
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping
      // The glyph band shows once, at the base: pattern_tex is clamped in V (its last rows are
      // empty, so past the band it draws nothing). Seen live against Jordan's
      // 02-game-hill-zone-walls-green.png (2026-12-01: "it matches"); repeated, it stacked four rows
      // up the wall. INFERRED: the tag's address mode is unresolved (shdv 386fc1fb's parameter
      // default reads 0, the cooked material carries none).
      if (role === 'pattern_tex') tex.wrapT = THREE.ClampToEdgeWrapping
      this.owned.push(tex)
      this.textures[role].dispose()
      this.textures[role] = tex
    }
    for (const mesh of this.meshes) {
      const u = mesh.material.uniforms
      u.uPattern.value = this.textures.pattern_tex
      u.uDissolve.value = this.textures.dissolvetex
      u.uScan.value = this.textures.scan_t
      u.uBand.value = this.textures.band_tex
    }
  }

  begin(): void {
    this.cylinder.begin()
    this.box.begin()
  }

  /**
   * add places hill `e`'s wall at its own origin (the map file's center), its team color `team`
   * (linear) at capturing_cap `cap` (1 owned, 0 neutral). A wall of no height is not drawn.
   */
  add(e: ObjectiveElementReady, team: THREE.Color, cap: number): void {
    const d = wallDimsOf(e)
    if (!(d.up + d.down > 0) || !(d.a > 0)) return
    wallPose(e, this.p, this.q)
    ;(d.family === 'cylinder' ? this.cylinder : this.box).add(this.p, this.q, d, [[team.r, team.g, team.b, cap]])
  }

  /** end shows this frame's walls at game time `seconds` (the scan and band scroll on it). */
  end(seconds: number): void {
    const shown = this.ready
    for (const mesh of this.meshes) mesh.material.uniforms.uTime.value = seconds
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

export async function defaultFetchJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.json()
}
