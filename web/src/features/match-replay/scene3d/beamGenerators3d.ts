// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * beamGenerators3d.ts — THE BEAM GENERATORS (`efge`, kind "beam"), from the weapon library's
 * `weapons.GeneratorBeam` (library.BeamMaterial): a generator whose shader declares `segmentWidth`.
 * The game runs it as compute programs over a segment buffer and draws the segments as one triangle
 * strip an instance; this runs the same steps on the CPU, once a frame, and draws the strip with the
 * forward programs' math. Ported from infinite-library `internal/viewer/web/effects.js` (`Beams`,
 * `beamStart`, `beamUpdate`, b222e6b4 and the bench-fire-beam-2 redo), its listings (DXC, research
 * only, of shdv db4e7b09): f54bf56e the initial state, d753b777 the per-frame system state, b205c39e
 * the segment update, 4f5ef34e vertex, 6a8e48e0 pixel (infinite-library docs/SOLVED.md "The beam
 * generator"). Today the Quantum Translocator's tether (1b533148, efge 42ac664b: 0c9507ce, b611694c
 * energy_outer, 773643c4), drawn from the departure to the arrival (`GameShotEffects.drawTranslocatorTether`),
 * and the weapons' firing beams (`GameShotEffects.firingBeams`): the Shock Rifle's 136580d8 and the
 * Sentinel Beam's 47e3fdc4 (64687a3f, f15ccebb on b3afcad4; dfe0deae on 5d7a9098).
 *
 * DECODED (the Library's trace, kept as it is): the spline from the emitter to the goal with its
 * end tensions, the segment count min(max_count, max(min_count, floor(segmentsPerWU x length))),
 * each segment's u = i / (n - 1), displacement, rotations, head/tail/base fades and second width; the
 * camera-facing ribbon about the beam's axis (beamShape and beamNumSides), the edge and distance
 * fades; the pixel's base and alpha maps, their transforms and rotations, the alpha black/mid/white
 * remap, COLOR0 = tint1 x tint2 (x 255 truncated) lerped to 1 by colorOverrideMode, x intensity.
 *
 * DECODED since (new-decoder-manager, 2026-12-01, CONFIRMED; infinite-library docs):
 * - d753b777, the per-frame system state, evaluates its properties at [systemAge, the system's
 *   random, cameraDistanceNormalized, effect scale A, effect scale B], each function saturating its
 *   input, and rewrites the shared record every frame: +56 f16(length) high, f16(width) low; +60
 *   f16(intensity) high; +64 the color x 255 truncated; +68 the frame (`beamStart`). Whether the
 *   engine's systemAge is in seconds or over the max lifetime is its CPU side (INFERRED; with the
 *   tether's 1 s they agree over its first second): seconds here.
 * - 77cd5bb3 and 5c165802 run db4e7b09's compute and vertex programs. Their pixel programs
 *   (1bd1626f, 94ce98e9) take no palette: the color COLOR0 x intensity x the base's RGB (its red
 *   thrice when baseMapSingleChannelColor), the alpha the alpha map's red or alpha x COLOR0.a,
 *   through the black/mid/white remap on 1bd1626f only, x the depth fade.
 * - beamGrowthMode picks the per-frame segment count rule (mode 1: max(min_count, floor(segmentsPerWU
 *   x length)), within max_count): the count rule `beamStart` applies.
 * - exposure: c = COLOR0 x intensity x base; m = lerp(c x pvExposure, c, ecDisableExposure); out =
 *   useExposureOverride ? lerp(c, m, exposureAmount) : m. With the override at amount 0 (the
 *   tether's three) out = c, unexposed: `genExposure`'s factor, the view's exposure divided out.
 *
 * FILLS (each INFERRED, named for the lead; nothing tuned by eye):
 * - the palette pixel program (6a8e48e0) kept for db4e7b09 itself, and the shader's own remap
 *   chosen by whether it declares alphaTextureBlackPoint (5c165802 declares none of the points).
 * - ecDisableExposure (a runtime constant) not read: the non-override path is the view's exposure.
 * - the life: the beam's `lifetime` field, else the generator's max lifetime, within its event's
 *   duration (the programs kill no segment).
 * - NOT DRAWN: the depth fade (sat((linear scene depth - view z) / DepthFadeRange), inverted by
 *   DepthFadeInvert): the scene pass has no depth copy to sample, as for the particle and trail
 *   generators; the beams draw at full alpha where they meet a surface. The renderer's override
 *   colors white; effectSizeScale 1.
 */
import * as THREE from 'three'

import { linkThenShow, warmDrawn } from './compileReady3d'
import type { EffectFiles } from './particleDraw3d'
import { particleBlendOf } from './particleDraw3d'
import { genExposure, genProperty, GEN_STEP_MAX, type GeneratorColorProperty, type GeneratorFunction, type GeneratorProperty } from './particleGenerators3d'
import { drawOnce } from './singlePass3d'
import { markLive } from './liveUpload3d'
import type { IdleTexture } from './weaponIdleEffects3dModel'

/** A beam generator's material (`weapons.GeneratorBeam`). */
export interface BeamMaterial {
  ints: Record<string, number>
  floats: Record<string, number[]>
  properties: Record<string, GeneratorProperty>
  colorProperties?: Record<string, GeneratorColorProperty>
  functions: GeneratorFunction[]
  colors: [number, number, number][]
  /** The fields its shader does not declare. */
  missing?: string[]
  /** The generator's max instance count (efge generator +0x11c): its segment buffer, max_count on every beam read. */
  maxInstances?: number
  textures: Record<string, IdleTexture>
}

/** A beam-kind generator entry (`weapons.GeneratorEntry` with `beam`). */
export interface BeamEntry {
  kind: string
  name: string
  shader: string
  blend: number
  maxLifetime: number
  delay?: [number, number]
  duration?: [number, number]
  location?: string
  secondaryLocation?: string
  beam?: BeamMaterial
}

/** The A and B scales and the camera distance input of a play. */
export interface BeamInputs {
  scaleA: number
  scaleB: number
  cameraDistance: number
}

/**
 * The beam shaders whose programs are traced (infinite-library docs/research/beam-fixes.md
 * `BEAM_TRACED`): the Shock Rifle's db4e7b09, the translocator tether's 77cd5bb3 and 5c165802, and
 * the Sentinel Beam's b3afcad4 and 5d7a9098 (its firing effect 47e3fdc4). CONFIRMED (libtool shader
 * listings, 2026-12-01): b3afcad4's compute (a7c929ee, a1da0c56, 0e881dcd) and vertex (a22371b8,
 * 80d3149d) programs, and 5d7a9098's (8b1c298f, 67cd128a, 2a397aba; ee9caba9, f8f5db6e), are
 * db4e7b09's line for line but for their $Globals register indices. 5d7a9098's forward pixel ce4b4aac
 * is 6a8e48e0 without the alpha remap (it declares no remap points: `uMode.y` 0). b3afcad4's forward
 * pixel 9d266e7e samples no alpha map: alpha = (baseMapSingleChannelColor ? base.g : base.a) x
 * COLOR0.a, no remap (L678-L694), color = COLOR0 x intensity x palette(base.r): `uMode.z`, chosen
 * by the material declaring no alpha map (`alphaFromBase`).
 */
export const BEAM_TRACED: ReadonlySet<string> = new Set(['db4e7b09', '77cd5bb3', '5c165802', 'b3afcad4', '5d7a9098'])

/** alphaFromBase: beam material m's shader declares no alpha map (b3afcad4's 9d266e7e): its alpha is the base map's. */
export function alphaFromBase(m: BeamMaterial): boolean {
  return !!m.missing?.includes('alphaMap_texture_transform') && !m.textures?.alphaMap
}

const BEAM_SEGMENTS_MAX = 512 // the Library's bound on the segments drawn (the programs clamp at 8192)
const BEAM_DEG = 0.017453 // b205c39e L12787: the rotations' rates and starts are degrees
const sat = (v: number) => Math.min(1, Math.max(0, v))
const smooth = (t: number) => t * t * (3 - 2 * t)
const genNext = (x: number) => (Math.imul(x, 279470273) >>> 0) % 4294967291
const genUnit = (x: number) => x * 2.3283064e-10
/** f16 storage of the shared record's packed halves (d753b777: +56, +60). */
const half = (v: number) => THREE.DataUtils.fromHalfFloat(THREE.DataUtils.toHalfFloat(Math.max(-65504, Math.min(65504, v))))
/** Game axes to GLB axes ((x, y, z) to (x, z, -y)), as a rotation. */
const GEN_H = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)))
const GEN_HINV = GEN_H.clone().invert()

const flt = (m: BeamMaterial, k: string, i = 0) => m.floats?.[k]?.[i] ?? 0
const int = (m: BeamMaterial, k: string) => (m.ints?.[k] ?? 0) | 0

/** beamColor is color property p: a table entry, or the table between its entries at the property's value. */
function beamColor(m: BeamMaterial, inputs: ArrayLike<number>, p: GeneratorColorProperty | undefined): [number, number, number] {
  const colors = m.colors ?? []
  const at = (n: number): [number, number, number] => colors[n] ?? [1, 1, 1]
  if (!p) return [1, 1, 1]
  if (p.constant !== undefined) return at(p.from)
  const s = genProperty(m as never, p, inputs)
  const n = (p.to - p.from) * 0.99999
  const i = Math.floor(n * sat(s))
  const f = n * s - i
  const a = at(p.from + i), b = at(p.from + i + 1)
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
}

/**
 * beamSeconds: how long a beam play lives: its `lifetime`, else its max lifetime, within its event;
 * with neither (the Sentinel Beam's 47e3fdc4 generators: lifetime 0, max lifetime 0), its event's
 * duration (0.06 s). INFERRED: the programs kill no segment (header), so a beam whose own life is
 * unset draws while its event plays.
 */
export function beamSeconds(gen: BeamEntry): number {
  const life = gen.beam ? flt(gen.beam, 'lifetime') : 0
  const own = life > 0 ? life : gen.maxLifetime || 0
  const event = gen.duration?.[1] ?? 0
  if (own <= 0) return event
  return event > 0 ? Math.min(own, event) : own
}

/** beamSpline is the cubic Bezier from p0 to p1 with control points c0 and c1 at u (b205c39e L3745-3792). */
export function beamSpline(p0: THREE.Vector3, c0: THREE.Vector3, c1: THREE.Vector3, p1: THREE.Vector3, u: number, out: THREE.Vector3): THREE.Vector3 {
  const v = 1 - u
  return out.set(0, 0, 0).addScaledVector(p0, v * v * v).addScaledVector(c0, 3 * u * v * v)
    .addScaledVector(c1, 3 * u * u * v).addScaledVector(p1, u * u * u)
}

/** One beam play's simulation (game axes, game units, about `world`). */
export interface BeamPlay {
  world: THREE.Vector3
  k: number
  age: number
  rng: { x: number }
  sysRand: number
  p0: THREE.Vector3
  p1: THREE.Vector3
  c0: THREE.Vector3
  c1: THREE.Vector3
  len: number
  n: number
  width: number
  intensity: number
  frame: number
  color: number[]
  overrideMode: number
  segs: { rot: number; beamRot: number; rand: number; pos: THREE.Vector3; alpha: number; width2: number; u: number }[]
}

/** beamTangent is the tension of one end (f54bf56e L3615-3667). */
function beamTangent(m: BeamMaterial, name: string, len: number, dir: THREE.Vector3, sysIn: number[]): THREE.Vector3 {
  const t = genProperty(m as never, m.properties?.[name], sysIn) * len
  let s = t
  if (int(m, 'clampTensionWorldSpace')) {
    const r0 = flt(m, 'baseSplineTensionClampRange', 0), r1 = flt(m, 'baseSplineTensionClampRange', 1)
    const c = smooth(sat(r1 !== r0 ? (len - r0) / (r1 - r0) : (len > r0 ? 1 : 0)))
    s = t + c * (flt(m, 'baseSplineTensionClampMax') - t)
  }
  return dir.clone().multiplyScalar(s)
}

/**
 * beamStart is play st's system state (f54bf56e and d753b777): the spline's ends p0 (the emitter, the
 * goal when reverseDirection) and p1, their tangents, the length, the segment count, the width, the
 * intensity, the color (tint1 x tint2, x 255 truncated, L10574), the base map's frame, and each new
 * segment's rotations and random. `sysIn`: d753b777's property inputs (header).
 */
export function beamStart(m: BeamMaterial, st: BeamPlay, emitter: THREE.Vector3, goal: THREE.Vector3, fwd: THREE.Vector3, goalFwd: THREE.Vector3, sysIn: number[]): void {
  const P = (k: string) => genProperty(m as never, m.properties?.[k], sysIn)
  const rev = !!int(m, 'reverseDirection')
  const p0 = (rev ? goal : emitter).clone()
  const p1 = (rev ? emitter : goal).clone()
  if (p0.distanceTo(p1) < 0.001) p1.addScalar(0.001) // L297-L315
  const len = p0.distanceTo(p1)
  st.p0 = p0; st.p1 = p1; st.len = len
  st.c0 = beamTangent(m, 'baseSplineStartBezierTension', len, fwd, sysIn).add(p0)
  st.c1 = beamTangent(m, 'baseSplineEndBezierTension', len, goalFwd.clone().multiplyScalar(int(m, 'reverseEndTangent') ? -1 : 1), sysIn).add(p1)
  const max = Math.min(int(m, 'max_count'), 8192)
  const perWU = Math.max(int(m, 'min_count'), Math.floor(flt(m, 'segmentsPerWU') * len))
  st.n = Math.min(BEAM_SEGMENTS_MAX, perWU > 0 ? Math.min(max, perWU) : Math.min(int(m, 'initialCount'), max))
  st.width = half(P('segmentWidth'))
  st.intensity = half(P('intensity'))
  st.frame = P('baseMapFrameIndexInput')
  const c1 = beamColor(m, sysIn, m.colorProperties?.tint1), c2 = beamColor(m, sysIn, m.colorProperties?.tint2)
  st.color = [0, 1, 2].map((a) => Math.floor(sat(c1[a]) * 255 * sat(c2[a])) / 255)
  st.overrideMode = sat(int(m, 'tintInsteadOfReplace') ? 0 : int(m, 'colorOverrideMode')) // 4f5ef34e L1049
  for (let i = st.segs.length; i < st.n; i++) {
    st.rng.x = genNext(st.rng.x)
    st.segs.push({ rot: P('segmentInitialRotation') * BEAM_DEG, beamRot: P('beamInitialRotation') * BEAM_DEG,
      rand: genUnit(st.rng.x), pos: new THREE.Vector3(), alpha: 0, width2: 0, u: 0 })
  }
}

const BA = new THREE.Vector3()
const BS = new THREE.Vector3()
const BH = new THREE.Vector3()
const BW = new THREE.Vector3()

/**
 * beamUpdate advances play st's segments by dt (b205c39e): the rotations, the spline point at u plus
 * the displacement, turned about the beam's axis through the emitter, the head, tail and base fades
 * and the second width. Inputs (L494-L510): systemAge, the system's random, u, frac(systemAge + u),
 * the segment's random, the camera distance and its square, the scales A and B.
 */
export function beamUpdate(m: BeamMaterial, st: BeamPlay, dt: number, emitter: THREE.Vector3, inputs: BeamInputs): void {
  const n = st.n
  const camDist = inputs.cameraDistance
  const axis = BA.copy(st.p1).sub(st.p0).normalize()
  const feather = flt(m, 'fadeFeathering')
  for (let i = 0; i < n; i++) {
    const s = st.segs[i]
    const u = sat(i / (n - 1))
    const uin = [st.age, st.sysRand, u, ((st.age + u) % 1 + 1) % 1, s.rand, camDist, camDist * camDist, inputs.scaleA, inputs.scaleB]
    const P = (k: string) => genProperty(m as never, m.properties?.[k], uin)
    s.beamRot += P('beamRotationRate') * BEAM_DEG * dt
    s.rot += P('segmentRotationRate') * BEAM_DEG * dt
    const p = beamSpline(st.p0, st.c0, st.c1, st.p1, u, s.pos)
    // The displacement (L9345-L9392), in a basis of the straight direction (mode 0) or the spline's
    // tangent (1), the side h = normalize(-d.y, d.x, 0) in the game's z-up axes, and cross(d, h).
    const dx = P('displacementX'), dy = P('displacementY'), dz = P('displacementZ')
    const dl = Math.hypot(dx, dy, dz)
    const mag = P('displacementStrength2') * P('displacementStrength') * dl
    if (mag !== 0 && dl > 0) {
      const d = BS
      if (int(m, 'instanceDisplacementBasisMode')) {
        const last = i === n - 1
        beamSpline(st.p0, st.c0, st.c1, st.p1, ((last ? -1 : 1) + i) / (n - 1), d).sub(p).multiplyScalar(last ? -1 : 1).normalize()
      } else {
        d.copy(st.p1).sub(st.p0).multiplyScalar(int(m, 'reverseDirection') ? -1 : 1).normalize()
      }
      const h = BH.set(-d.y, d.x, 0)
      if (h.lengthSq() > 0) h.normalize()
      const w = BW.crossVectors(d, h)
      const k = mag * (int(m, 'displacementMultiplyBySystemLength') ? st.len : 1) / dl
      p.addScaledVector(d, dx * k).addScaledVector(h, dy * k).addScaledVector(w, dz * k)
    }
    // Turned by -beamRot about the axis through the emitter (L9402-L12776).
    p.sub(emitter).applyAxisAngle(axis, -s.beamRot).add(emitter)
    const fade = (v: number, name: string) => {
      const e = P(name), f0 = sat(e - feather)
      return sat((v - f0) / (Math.max(e, f0 + 1e-5) - f0))
    }
    const a = fade(u, 'headFade'), b = fade(1 - u, 'tailFade')
    s.alpha = (3 - 2 * a) * P('baseFade') * (3 - 2 * b) * (a * b) * (a * b)
    s.width2 = P('segmentWidth2')
    s.u = u
  }
}

// BEAM_VERTEX: 4f5ef34e (the Library's BEAM_GEN_VERTEX): vertex id v draws segment v >> 1 on side
// v & 1; N = normalize(cross(center - camera, d)), X = normalize(cross(N, d)); the corner by shape;
// the width the segment's segmentWidth2 x the system's segmentWidth (x the distance multiplier);
// alpha the segment's x the edge fade x the near and far fades.
const BEAM_VERTEX = /* glsl */ `
attribute vec3 aCenter;
attribute vec3 aDir;
attribute vec4 aSeg;
attribute vec2 aVert;
uniform int uShape;
uniform float uSides;
uniform float uScale;
uniform vec4 uWidthDist;
uniform vec4 uFade;
uniform vec4 uFadeFar;
varying vec4 vColor;
varying vec2 vUv;
float satDiv(float n, float d) {
  if (d == 0.0) return n > 0.0 ? 1.0 : 0.0;
  return clamp(n / d, 0.0, 1.0);
}
void main() {
  float side = aVert.x;
  float inst = aVert.y;
  vec3 c = aCenter;
  vec3 toC = c - cameraPosition;
  vec3 N = normalize(cross(toC, aDir));
  vec3 X = normalize(cross(N, aDir));
  float t3 = side - 0.5;
  float w = aSeg.y;
  if (uWidthDist.x > 0.5) {
    float d = length(toC) / uScale;
    w *= (uWidthDist.w - uWidthDist.z) * satDiv(d - uFadeFar.z, uFadeFar.w - uFadeFar.z) + uWidthDist.z;
  }
  float a = uShape == 4 ? 0.0 : (uShape != 2 ? t3 : 0.0);
  float b = uShape == 4 ? 0.5 : (uShape != 2 ? 0.0 : t3);
  float phi = 0.0;
  if (uShape != 4 && uShape != 0) phi = inst / uSides * 3.1415927;
  else if (uShape == 4) phi = (inst + side) / uSides * 6.2831853;
  phi += aSeg.x;
  float sn = uShape == 4 ? -sin(phi) : sin(phi);
  float cs = cos(phi);
  vec3 p = c + (a * w) * (sn * X + cs * N) + (b * w) * (cs * X - sn * N);
  float dist = distance(p, cameraPosition) / uScale;
  float n = satDiv(dist - uFade.x, uFade.y - uFade.x);
  float f = satDiv(dist - uFadeFar.x, uFadeFar.y - uFadeFar.x);
  float nf = n * n * (3.0 - 2.0 * n) * (1.0 - uFade.z) + uFade.z;
  float ff = f * f * (3.0 - 2.0 * f) * (uFade.w - 1.0) + 1.0;
  float edge = uWidthDist.y > 0.0 ? 1.0 - pow(abs(dot(normalize(aDir), normalize(toC))), uWidthDist.y) : 1.0;
  vColor = vec4(1.0, 1.0, 1.0, edge * aSeg.z * nf * ff);
  vUv = vec2(aSeg.w, side);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`

// BEAM_FRAGMENT: 6a8e48e0 (the Library's BEAM_GEN_FRAGMENT): the base map at the turned, transformed
// UV on its frame's layer; the palette at (base.r, v = 1) on its own frame; the color uTint (COLOR0 x
// intensity) x the palette; the alpha the alpha map's (red or alpha) x COLOR0.a through the
// black/mid/white remap. uMode.x 0: no palette (1bd1626f, 94ce98e9); uMode.y 0: no remap (94ce98e9).
const BEAM_FRAGMENT = /* glsl */ `
uniform sampler2D uBase;
uniform sampler2D uPalette;
uniform sampler2D uAlpha;
uniform vec3 uLayers;
uniform vec4 uBaseXf;
uniform vec4 uAlphaXf;
uniform vec4 uFrames;
uniform vec4 uAnim;
uniform vec4 uFlags;
uniform vec4 uRemap;
uniform vec4 uTint;
uniform vec4 uMode;
uniform float uPalRow;
uniform float uExposure;
varying vec4 vColor;
varying vec2 vUv;
vec2 turned(float r, vec2 c) {
  if (r == 1.0) return vec2(1.0 - c.y, c.x);
  if (r == 2.0) return vec2(c.y, 1.0 - c.x);
  if (r == 3.0) return vec2(1.0 - c.x, 1.0 - c.y);
  return c;
}
float layerOf(float fc, float index, float rate) {
  if (fc == 1.0 || fc <= 0.0) return 0.0;
  float t4 = rate * 60.0 * uAnim.w;
  float t = (fc * index - fract(t4) + t4) / fc;
  float f = fract(abs(t));
  return (t >= -t ? f : -f) * fc;
}
vec4 sheet(sampler2D t, float layers, vec2 uv, float layer) {
  float l = clamp(floor(layer + 0.5), 0.0, layers - 1.0);
  return texture2D(t, vec2(fract(uv.x), (l + fract(uv.y)) / layers));
}
void main() {
  vec4 S = sheet(uBase, uLayers.x, turned(uFlags.x, vUv) * uBaseXf.xy + uBaseXf.zw, layerOf(uFrames.x, uTint.w, uAnim.x));
  vec3 col;
  if (uMode.x > 0.5) {
    float pl = clamp(floor(layerOf(uFrames.z, uFrames.w, uAnim.z) + 0.5), 0.0, uLayers.z - 1.0);
    col = texture2D(uPalette, vec2(clamp(S.r, 0.0, 1.0), (pl + 1.0 - uPalRow) / uLayers.z)).rgb;
  } else {
    col = uFlags.z > 0.5 ? vec3(S.r) : S.rgb;
  }
  float a;
  if (uMode.z > 0.5) {
    a = (uFlags.z > 0.5 ? S.g : S.a) * vColor.a;
  } else {
    vec4 M = sheet(uAlpha, uLayers.y, turned(uFlags.y, vUv) * uAlphaXf.xy + uAlphaXf.zw, layerOf(uFrames.y, uRemap.w, uAnim.y));
    a = (uFlags.w > 0.5 ? M.r : M.a) * vColor.a;
  }
  float alpha = a;
  if (uMode.y > 0.5) {
    float wp = max(uRemap.x, uRemap.y);
    float mp = min(max(uRemap.z, uRemap.x), wp);
    float hi = a - mp > 0.0 ? 1.0 : 0.0;
    float lo = mix(uRemap.x, mp, hi);
    float range = max(mix(mp, wp, hi) - lo, 0.0001);
    alpha = 0.5 / range * clamp(a - lo, 0.0, range) + hi * 0.5;
  }
  if (alpha <= 0.0) discard;
  gl_FragColor = vec4(max(uTint.rgb * col * uExposure, 0.0), alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

/** beamMaterial is beam gen's strip material, null without a base map. */
export function beamMaterial(gen: BeamEntry, files: Pick<EffectFiles, 'texture'>): THREE.ShaderMaterial | null {
  const m = gen.beam
  const tex = m?.textures ?? {}
  if (!m || !tex.baseMap) return null
  const alpha = tex.alphaMap ?? tex.baseMap // unbound: the base's (the Library's stand-in)
  const palette = tex.paletteMap ?? tex.baseMap // unbound: unused (uMode.x 0)
  const t = (x: IdleTexture) => files.texture(x.file, x.srgb)
  const xf = (k: string) => (m.floats?.[k] ? new THREE.Vector4(flt(m, k, 0), flt(m, k, 1), flt(m, k, 2), flt(m, k, 3)) : new THREE.Vector4(1, 1, 0, 0))
  // gen.blend is the same efgeAlphaBlendModes rank as a particle generator's (beam.go's
  // beamGenOffBlend is the same 0x64 offset as particles' generator Blend field, and
  // beamGenAlphaBlends names the same ranks in the same order: opaque, additive, multiply, ...).
  const blendEntry = particleBlendOf(gen.blend)
  const material = new THREE.ShaderMaterial({
    vertexShader: BEAM_VERTEX, fragmentShader: BEAM_FRAGMENT,
    uniforms: {
      uShape: { value: int(m, 'beamShape') },
      uSides: { value: Math.max(1, int(m, 'beamNumSides')) },
      uScale: { value: 1 },
      uWidthDist: { value: new THREE.Vector4(int(m, 'applySegmentWidthDistanceMultiplier') ? 1 : 0, int(m, 'doEdgeFade') ? flt(m, 'edgeFadePower') || 1e-6 : 0,
        flt(m, 'segmentWidthMultiplierMin'), flt(m, 'segmentWidthMultiplierMax')) },
      uFade: { value: new THREE.Vector4(flt(m, 'nearFadeFalloffRange', 0), flt(m, 'nearFadeFalloffRange', 1), flt(m, 'nearFadeFalloffReduction'), flt(m, 'farFadeFalloffReduction')) },
      uFadeFar: { value: new THREE.Vector4(flt(m, 'farFadeFalloffRange', 0), flt(m, 'farFadeFalloffRange', 1), flt(m, 'segmentWidthDistanceMin'), flt(m, 'segmentWidthDistanceMax')) },
      uBase: { value: t(tex.baseMap) },
      uPalette: { value: t(palette) },
      uAlpha: { value: t(alpha) },
      uLayers: { value: new THREE.Vector3(Math.max(1, tex.baseMap.layers), Math.max(1, alpha.layers), Math.max(1, palette.layers)) },
      uBaseXf: { value: xf('baseMap_texture_transform') },
      uAlphaXf: { value: xf('alphaMap_texture_transform') },
      uFrames: { value: new THREE.Vector4(int(m, 'baseMap_texture_frameCount'), int(m, 'alphaMap_texture_frameCount'), int(m, 'paletteMap_texture_frameCount'), flt(m, 'paletteMapFrameIndexInput')) },
      uAnim: { value: new THREE.Vector4(flt(m, 'baseMapAnimRate'), flt(m, 'alphaMapAnimRate'), flt(m, 'paletteMapAnimRate'), 0) },
      uFlags: { value: new THREE.Vector4(int(m, 'baseMapRotation'), int(m, 'alphaMapRotation'), int(m, 'baseMapSingleChannelColor') ? 1 : 0, int(m, 'alphaMapUseRedChannel') ? 1 : 0) },
      uRemap: { value: new THREE.Vector4(flt(m, 'alphaTextureBlackPoint'), flt(m, 'alphaTextureWhitePoint'), flt(m, 'alphaTextureMidPoint'), flt(m, 'alphaMapFrameIndexInput')) },
      uTint: { value: new THREE.Vector4(1, 1, 1, 0) },
      uMode: { value: new THREE.Vector4(tex.paletteMap ? 1 : 0, m.floats?.alphaTextureBlackPoint !== undefined ? 1 : 0, alphaFromBase(m) ? 1 : 0, 0) },
      uPalRow: { value: 0.5 },
      uExposure: { value: 1 },
    },
    transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: blendEntry.equation,
    blendSrc: blendEntry.src, blendDst: blendEntry.dst,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  })
  drawOnce(material)
  if (int(m, 'useExposureOverride')) {
    const amount = flt(m, 'exposureAmount')
    material.onBeforeRender = (renderer) => { material.uniforms.uExposure.value = genExposure(amount, renderer.toneMappingExposure) }
  }
  return material
}

/** The instances a beam draws: beamNumSides for shapes 3 and 4, else one (f54bf56e L10428). */
function instancesOf(m: BeamMaterial): number {
  const shape = int(m, 'beamShape')
  return shape === 3 || shape === 4 ? Math.max(1, int(m, 'beamNumSides')) : 1
}

/** The segments a beam's strip holds at most. */
function capacityOf(m: BeamMaterial): number {
  return Math.max(2, Math.min(BEAM_SEGMENTS_MAX, int(m, 'max_count') || BEAM_SEGMENTS_MAX))
}

/** beamStrip is a strip mesh of gen's capacity, hidden, its draw one degenerate quad (the warm-up's). */
function beamStrip(gen: BeamEntry, material: THREE.ShaderMaterial, name: string): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
  const m = gen.beam!
  const verts = capacityOf(m) * 2 * instancesOf(m)
  const g = new THREE.BufferGeometry()
  const attr = (n: string, size: number) => g.setAttribute(n, new THREE.BufferAttribute(new Float32Array(verts * size), size).setUsage(THREE.DynamicDrawUsage))
  attr('aCenter', 3); attr('aDir', 3); attr('aSeg', 4); attr('aVert', 2)
  g.setAttribute('position', g.getAttribute('aCenter'))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(verts * 3), 1).setUsage(THREE.DynamicDrawUsage))
  g.setDrawRange(0, 6)
  const mesh = new THREE.Mesh(g, material)
  mesh.frustumCulled = false
  mesh.renderOrder = 10
  mesh.visible = false
  mesh.castShadow = mesh.receiveShadow = false
  mesh.name = name
  return mesh
}

interface BeamPool { free: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[]; all: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] }
interface Play { st: BeamPlay | null; mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; gen: BeamEntry; seen: boolean }

const POS = new THREE.Vector3()
const ROT = new THREE.Quaternion()
const SCL = new THREE.Vector3()
const GPOS = new THREE.Vector3()
const GROT = new THREE.Quaternion()

/**
 * Beams draws the beam-kind generators: one strip mesh a play, from its generator's pool. The
 * pool's first strip is made at load (`prepare`: in the scene, hidden, `warmDrawn`, its draw a
 * degenerate quad so the warm-up issues it); a strip for a second play at once is made then, with
 * the same program, and linked before it shows (`linkThenShow`).
 */
export class Beams {
  private readonly root: THREE.Object3D
  private readonly prefix: string
  private readonly pools = new Map<BeamEntry, BeamPool | null>()
  private readonly plays = new Map<string, Play>()
  /** A strip was made at load: the beams' one program (one shader pair, no defines) was drawn in the warm-up. */
  private prepared = false
  /** A strip made after the load before any at it: shown once its program is linked. */
  private readonly lateReady = new WeakMap<THREE.Mesh, { ready: boolean }>()

  constructor(root: THREE.Object3D, prefix = 'beam') {
    this.root = root
    this.prefix = prefix
  }

  /** prepare makes generator `gen`'s pool and its first strip now (at load, so the warm-up compiles and draws it). */
  prepare(gen: BeamEntry, files: Pick<EffectFiles, 'texture'>): void {
    const pool = this.poolOf(gen)
    if (pool && pool.all.length === 0) {
      const mesh = this.strip(gen, files, false)
      if (mesh) pool.free.push(mesh)
    }
  }

  private poolOf(gen: BeamEntry): BeamPool | null {
    if (this.pools.has(gen)) return this.pools.get(gen) ?? null
    const pool = gen.kind === 'beam' && gen.beam?.textures?.baseMap ? { free: [], all: [] } : null
    if (!pool) console.warn('replay 3D: beam generator not drawn (no base map)', gen.name)
    this.pools.set(gen, pool)
    return pool
  }

  private strip(gen: BeamEntry, files: Pick<EffectFiles, 'texture'>, late: boolean): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null {
    const pool = this.poolOf(gen)
    const material = pool ? beamMaterial(gen, files) : null
    if (!pool || !material) return null
    const mesh = beamStrip(gen, material, `${this.prefix}:${gen.name}`)
    this.root.add(mesh)
    pool.all.push(mesh)
    if (!late) {
      warmDrawn.add(mesh)
      this.prepared = true
    } else if (!this.prepared) {
      // No strip was made at load (the table came late): the beams' one program links off the
      // main thread before this strip shows. A later strip shares the program the warm-up drew.
      const state = { ready: false }
      this.lateReady.set(mesh, state)
      state.ready = linkThenShow(mesh, () => { state.ready = true }, false, 'beam')
    }
    return mesh
  }

  begin(): void { for (const p of this.plays.values()) p.seen = false }

  /** end releases the plays not drawn this frame: their strips hide and go back to their pools. */
  end(): void {
    for (const [k, p] of this.plays) {
      if (p.seen) continue
      p.mesh.visible = false
      p.mesh.geometry.setDrawRange(0, 6)
      this.pools.get(p.gen)?.free.push(p.mesh)
      this.plays.delete(k)
    }
  }

  /**
   * play draws play `key` of beam `gen` from `anchor` (the emitter's world frame, its contents in GLB
   * axes) to `goal` (the goal's world frame), `age` seconds into its life (`beamSeconds`); false when
   * it is out of its life or cannot draw.
   */
  play(key: string, gen: BeamEntry, files: Pick<EffectFiles, 'texture'>, anchor: THREE.Matrix4, goal: THREE.Matrix4, age: number, inputs: BeamInputs, seed: number): boolean {
    const m = gen.beam
    if (!m || age < 0 || age > beamSeconds(gen)) return false
    let p = this.plays.get(key)
    if (!p) {
      const pool = this.poolOf(gen)
      if (!pool) return false
      const mesh = pool.free.pop() ?? this.strip(gen, files, true)
      if (!mesh) return false
      p = { st: null, mesh, gen, seen: true }
      this.plays.set(key, p)
    }
    p.seen = true
    anchor.decompose(POS, ROT, SCL)
    const k = Math.max(SCL.x, SCL.y, SCL.z) || 1
    if (!p.st || age < p.st.age) {
      const rng = { x: genNext(seed >>> 0) }
      p.st = { world: POS.clone(), k, age: -1, rng, sysRand: genUnit(rng.x), p0: new THREE.Vector3(), p1: new THREE.Vector3(),
        c0: new THREE.Vector3(), c1: new THREE.Vector3(), len: 0, n: 0, width: 0, intensity: 0, frame: 0, color: [1, 1, 1], overrideMode: 0, segs: [] }
    }
    const st = p.st
    // The simulation's frame: world-aligned game axes (z up) at the play's first anchor, game units.
    const emitter = POS.clone().sub(st.world).divideScalar(st.k).applyQuaternion(GEN_HINV)
    const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(GEN_HINV.clone().multiply(ROT).multiply(GEN_H))
    goal.decompose(GPOS, GROT, SCL)
    const target = GPOS.clone().sub(st.world).divideScalar(st.k).applyQuaternion(GEN_HINV)
    const goalFwd = new THREE.Vector3(1, 0, 0).applyQuaternion(GEN_HINV.clone().multiply(GROT).multiply(GEN_H))
    // The age is the play's own (a seek lands on it); the rotations step by at most GEN_STEP_MAX.
    const dt = st.age < 0 ? 0 : Math.min(Math.max(age - st.age, 0), GEN_STEP_MAX)
    st.age = age
    // d753b777's inputs (header): the system's age, its random, the camera distance, A, B.
    beamStart(m, st, emitter, target, fwd, goalFwd, [st.age, st.sysRand, inputs.cameraDistance, inputs.scaleA, inputs.scaleB])
    if (st.n < 2) { p.mesh.visible = false; return false }
    beamUpdate(m, st, dt, emitter, inputs)
    const u = p.mesh.material.uniforms
    if (!u.uBase.value?.image || (u.uMode.value.x > 0.5 && !u.uPalette.value?.image)) { p.mesh.visible = false; return true }
    this.write(p, st)
    p.mesh.visible = this.lateReady.get(p.mesh)?.ready ?? true
    return true
  }

  /** write fills play p's strip: two vertices a segment (sides 0 and 1) an instance, and the strip's triangles. */
  private write(p: Play, st: BeamPlay): void {
    const m = p.gen.beam!
    const inst = instancesOf(m)
    const n = Math.min(st.n, capacityOf(m))
    const g = p.mesh.geometry
    const center = g.getAttribute('aCenter') as THREE.BufferAttribute, dir = g.getAttribute('aDir') as THREE.BufferAttribute
    const seg = g.getAttribute('aSeg') as THREE.BufferAttribute, vert = g.getAttribute('aVert') as THREE.BufferAttribute
    const index = g.getIndex()!
    const w = new THREE.Vector3(), d = new THREE.Vector3()
    let k = 0
    for (let j = 0; j < inst; j++) {
      const o = j * n * 2
      for (let i = 0; i + 1 < n; i++) {
        const a = o + 2 * i
        index.array.set([a, a + 1, a + 2, a + 2, a + 1, a + 3], k) // the strip's triangles (topology 4)
        k += 6
      }
    }
    for (let i = 0; i < n; i++) {
      const s = st.segs[i]
      const last = i === n - 1
      d.copy(st.segs[last ? i - 1 : i + 1].pos).sub(s.pos).multiplyScalar(last ? -1 : 1).applyQuaternion(GEN_H)
      w.copy(s.pos).applyQuaternion(GEN_H).multiplyScalar(st.k).add(st.world)
      for (let j = 0; j < inst; j++) {
        for (let side = 0; side < 2; side++) {
          const v = j * n * 2 + 2 * i + side
          center.setXYZ(v, w.x, w.y, w.z)
          dir.setXYZ(v, d.x, d.y, d.z)
          seg.setXYZW(v, s.rot, s.width2 * st.width * st.k, s.alpha, s.u)
          vert.setXY(v, side, j)
        }
      }
    }
    g.setDrawRange(0, k)
    // Only the live front (inst x 2n vertices, k indices), and only what changed (markLive).
    for (const a of [center, dir, seg, vert]) markLive(a, inst * n * 2)
    markLive(index, k)
    const u = p.mesh.material.uniforms
    u.uScale.value = st.k
    u.uAnim.value.w = st.age
    // COLOR0 (L1066-L1068): lerp(color, 1, overrideMode) x the override color (white), x the intensity.
    const mt = st.overrideMode
    u.uTint.value.set(...(st.color.map((c) => (mt * (1 - c) + c) * st.intensity) as [number, number, number]), st.frame)
    const pal = u.uPalette.value as THREE.Texture | null
    const rows = pal?.image ? (pal.image as { height: number }).height / Math.max(1, u.uLayers.value.z) : 0
    u.uPalRow.value = rows ? 0.5 / rows : 0.5
  }

  /** strips: every strip made (debug and tests). */
  strips(): THREE.Mesh[] {
    return [...this.pools.values()].flatMap((p) => p?.all ?? [])
  }

  dispose(): void {
    for (const pool of this.pools.values()) {
      for (const mesh of pool?.all ?? []) { mesh.removeFromParent(); mesh.geometry.dispose(); mesh.material.dispose() }
    }
    this.pools.clear()
    this.plays.clear()
  }
}
