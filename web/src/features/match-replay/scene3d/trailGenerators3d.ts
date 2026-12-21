// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** Trail replay: a backward step or jump of 0.25 seconds or more re-simulates the trail along its emitter's path when the play gives one (EmitterPath), else restarts an empty trail at the emitter. The restart is not game behavior. */
import * as THREE from 'three'
import { genProperty, GEN_STEP_MAX } from './particleGenerators3d'
import { litEnv, litSun, particleBlendOf, type ParticleLight } from './particleDraw3d'
import { compileLate, warmKeepers } from './compileReady3d'
import { setDrawRangeCount } from './instanceCount3d'
import { drawOnce } from './singlePass3d'
import { markLive } from './liveUpload3d'
const genSat = (v: number) => Math.min(1, Math.max(0, v))
const genNext = (x: number) => (Math.imul(x, 279470273) >>> 0) % 4294967291
const genUnit = (x: number) => x * 2.3283064e-10
const GEN_GRAVITY = 3.217 // INFERRED: Earth gravity in game units.
const GEN_H = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)))
const GEN_HINV = GEN_H.clone().invert()
export function trailMustReset(previous: number | undefined, now: number): boolean {
  return previous === undefined || now < previous || now - previous >= 0.25
}

/**
 * EmitterPath: a play's emitter frame (world) at effect age `age`, written into `out`; false when the
 * emitter is not known then. Given to a trail or contrail play, a reset (a seek, a step back, the first
 * frame of a play already under way) re-simulates the strip from the play's start (at most
 * STRIP_RESIM_MAX seconds back) at STRIP_RESIM_STEP steps along the path, so a paused seek shows what
 * playing through at 60 frames a second would. Without one, the strip restarts empty at the emitter.
 */
export type EmitterPath = (age: number, out: THREE.Matrix4) => boolean
export const STRIP_RESIM_STEP = 1 / 60
export const STRIP_RESIM_MAX = 4

/** staticPath: an emitter that does not move (a level effect's): `anchor` at every age. */
export function staticPath(anchor: THREE.Matrix4): EmitterPath {
  const m = anchor.clone()
  return (_age, out) => { out.copy(m); return true }
}

/**
 * carriedPath: an emitter carried by something with a track (a player, a projectile): `anchor` (its
 * world frame at age `now`) moved by how far the carrier's point (`at`, in the space of the world
 * matrix `world`) is from where it is at `now`. The frame's turn is the one at `now` (INFERRED: a
 * marker's own swing about the carrier is not re-posed). False where the carrier has no point.
 */
export function carriedPath(anchor: THREE.Matrix4, world: THREE.Matrix4, now: number, at: (age: number, out: THREE.Vector3) => boolean): EmitterPath {
  const m = anchor.clone(), w = world.clone(), base = new THREE.Vector3(), p = new THREE.Vector3()
  let known: boolean | null = null
  return (age, out) => {
    if (known === null) known = at(now, base) && (base.applyMatrix4(w), true)
    if (!known || !at(age, p)) return false
    p.applyMatrix4(w).sub(base)
    out.copy(m)
    out.elements[12] += p.x; out.elements[13] += p.y; out.elements[14] += p.z
    return true
  }
}

/**
 * stripResim: the ages a strip play reset at `now` re-simulates (its start, then each step, `now`
 * last), [now] alone when `now` is at or before the start. Bounded: at most STRIP_RESIM_MAX /
 * STRIP_RESIM_STEP + 1 ages.
 */
export function stripResim(now: number): number[] {
  if (!(now > 0)) return [now]
  const t0 = Math.max(0, now - STRIP_RESIM_MAX)
  const out = [t0]
  for (let i = 1; ; i++) {
    const t = t0 + i * STRIP_RESIM_STEP
    if (t >= now - 1e-9) break
    out.push(t)
  }
  out.push(now)
  return out
}
const genColor = (m: any, ins: number[], p: any): number[] => {
  const colors = m.colors ?? []; const at = (n: number) => colors[n] ?? [1, 1, 1]
  if (!p) return [1, 1, 1]; if (p.constant !== undefined) return at(p.from)
  const s = genProperty(m, p, ins); const n = (p.to - p.from) * 0.99999; const i = Math.floor(n * genSat(s)); const f = n * s - i
  const a = at(p.from + i), b = at(p.from + i + 1); return a.map((v: number, k: number) => v + (b[k] - v) * f)
}
const TRAIL_KILLED = 1.2323e9; // ada7a716 L12051 / e416050a L9285: a killed segment's age (bits 1232348160)
const TRAIL_DEG = 0.017453; // ada7a716 L12091: the rotations are degrees
const TRAIL_SEGMENTS_MAX = 8192; // e416050a L9659: the draw's segment count clamp
// f16 storage of the record's packed halves (+28, +32, +36, +56, +60: LegacyF32ToF16).
const trailHalf = (v: number) => THREE.DataUtils.fromHalfFloat(THREE.DataUtils.toHalfFloat(Math.max(-65504, Math.min(65504, v))));

// trailNew is a segment as c372b5bf and e416050a write one (store[+0]..[+64]): age 0, 1 / lifetime,
// the initial rotation, the position, initialSegmentWidth, intensity 0, the segment's random (+28
// low), color and alpha 1, the velocity properties, the arc distance from the emitter (+60 high)
// and the laid distance (+64). `inputs`: systemAge, the system's random, the segment's random, A,
// B, the camera distance (e416050a L4139-L4151).
function trailNew(m: any, index: number, pos: THREE.Vector3, rand: number, inputs: number[], d60: number, d64: number) {
  const F = (k: string) => (m.floats[k] || [])[0] || 0, P = (k: string) => genProperty(m, m.properties[k], inputs);
  return {
    index, age: 0, inv: 1 / F('lifetime'), rot: P('segmentInitialRotation') * TRAIL_DEG, pos,
    width: F('initialSegmentWidth'), intensity: 0, rand: trailHalf(rand), color: [1, 1, 1], alpha: 1,
    vel: new THREE.Vector3(P('velocityX'), P('velocityY'), P('velocityZ')), d60: trailHalf(d60), d64,
  };
}

// trailSystem is the shared record's per-frame values (c372b5bf L13021-L13046, e416050a
// L9763-L9787): the base map's frame (+12) and the alpha black and white points (+20, 0 without
// useAlphaBlackWhitePoint).
function trailSystem(m: any, st: any, inputs: number[]) {
  const P = (k: string) => genProperty(m, m.properties[k], inputs);
  st.frame = P('baseMapFrameIndexProperty');
  const use = !!m.ints.useAlphaBlackWhitePoint;
  st.points = [use ? trailHalf(P('alphaBlackPoint')) : 0, use ? trailHalf(P('alphaWhitePoint')) : 0];
}

// trailStart is play st's initial state (c372b5bf): the random chain (L612, L3873, L8387: the
// seed's successor is the system's random, the next two the two segments'), two segments at the
// emitter (indices 0 and 1), the count 2 (L13000), the length 0 and the last laid point the emitter
// (shared +8, +24).
export function trailStart(m: any, st: any, emitter: THREE.Vector3, inputs: any) {
  const x1 = genNext(st.seed);
  st.sysRand = genUnit(x1);
  const r0 = genNext(x1), r1 = genNext(r0);
  st.chain = r1;
  const ins = (r: number) => [st.age, st.sysRand, genUnit(r), inputs.scaleA, inputs.scaleB, 0];
  st.segs = [trailNew(m, 0, emitter.clone(), genUnit(r0), ins(r0), 0, 0), trailNew(m, 1, emitter.clone(), genUnit(r1), ins(r1), 0, 0)];
  st.count = 2;
  st.total = 0;
  st.last = emitter.clone();
  st.maxAlive = 0;
  trailSystem(m, st, [st.age, st.sysRand, 0, inputs.scaleA, inputs.scaleB, 0]);
}

// trailEmit is the per-frame emission (e416050a, the path of allowStationaryEmission and
// releaseRootSegment 0): the root to the emitter or, once the emitter is a maxSegmentLength from the
// last laid point, to the point a maxSegmentLength along that path (L3935-L4056), the new segments
// stepped from there toward the emitter (L8395-L8542), the old ones renumbered after them with their
// arc distance from the emitter summed along the strip and killed past maxTrailLength
// (L8883-L9440), the count min(new + alive, max_count) (L9741).
export function trailEmit(m: any, st: any, E: THREE.Vector3, inputs: any) {
  const I = m.ints, F = (k: string) => (m.floats[k] || [])[0] || 0;
  const step = F('maxSegmentLength'), max = I.max_count | 0;
  const count = Math.min(st.maxAlive + 1, st.segs.length); // shared +36 + 1 (L362)
  const segs = st.segs.slice(0, count);
  const root = segs[0];
  const d = E.distanceTo(st.last);
  const m1 = Math.min(d, step);
  let len = root.d64 + m1; // L3950: the root's laid distance grows by min(d, step) each frame
  let P = st.last.clone(), added = [], rem = 0;
  const emit = !(d < step);
  if (!emit) {
    root.pos.copy(E); // L4041-L4044
    root.d64 = len; // L8882
  } else {
    P.addScaledVector(E.clone().sub(P), step / d); // L4007-L4019
    root.pos.copy(P);
    len += m1; // L4033
    rem = P.distanceTo(E);
    root.d60 = trailHalf(rem);
    root.d64 = len; // L8882 (the loop's start, L4049)
    const n = Math.min(Math.ceil(rem / step) >>> 0, (max - count) >>> 0); // L4072-L4081, unsigned min
    for (let k = 0; k < n; k++) {
      st.chain = genNext(st.chain); // L4132-L4135
      const rand = genUnit(st.chain);
      const dist = P.distanceTo(E), lenk = Math.min(dist, step) + len; // L8422-L8434
      let pos, dE = 0;
      if (!(dist < step)) {
        P.addScaledVector(E.clone().sub(P), step / dist); // L8495-L8507
        pos = P.clone();
        dE = P.distanceTo(E);
        len = lenk;
      } else {
        pos = E.clone(); // L8527-L8531
      }
      added.push(trailNew(m, n - 1 - k, pos, rand, [st.age, st.sysRand, rand, inputs.scaleA, inputs.scaleB, 0], dE, lenk));
    }
  }
  const n = added.length;
  // The old segments after the new ones (L8843, L9563), the overflow past max_count dropped
  // (L9431-L9439) and the ones past maxTrailLength killed (L9094-L9100, L9285).
  const keep = n + count <= max ? count : max - n;
  const maxLen = F('maxTrailLength');
  let running = emit ? rem : 0; // L8721
  const old = [root];
  root.index = n;
  for (let i = 1; i < count && i < keep; i++) {
    const s = segs[i];
    const stepLen = s.pos.distanceTo(segs[i - 1].pos);
    if (maxLen > 0 && stepLen + running > maxLen) {
      for (let j = i; j < count; j++) { segs[j].age = TRAIL_KILLED; segs[j].index = j + n; old.push(segs[j]); }
      break;
    }
    running += stepLen;
    s.d60 = trailHalf(running);
    s.index = i + n;
    old.push(s);
  }
  st.total = running; // shared +8 (L9752)
  st.count = Math.min(n + count, max); // L9741
  st.segs = added.reverse().concat(old).slice(0, st.count);
  st.last = P; // shared +24 (L9800)
  trailSystem(m, st, [st.age, st.sysRand, 0, inputs.scaleA, inputs.scaleB, 0]);
}

// trailUpdate advances play st's segments by dt (ada7a716): a segment older than 1 is killed (L885,
// L12051); else its age by dt / lifetime (L12070), its rotation (L12091), gravity, air resistance
// and the global wind on its velocity (L11849-L11908), its position by dt x the velocity (L12104),
// its width initialSegmentWidth x segmentWidthProperty (L12115), its intensity (L12129), its color
// segmentBaseColor x the color property (L12143-L12157) and its alpha segmentAlphaProperty2 x
// segmentAlphaProperty (L12157); the highest alive index kept for the next emission (L12033). The
// properties' inputs (L902-L918): systemAge, the system's random, A, B, the segment's age, its
// random, the camera distance, its arc distance over the trail's length.
export function trailUpdate(m: any, st: any, dt: number, inputs: any) {
  const I = m.ints, F = (k: string, i = 0) => (m.floats[k] || [])[i] || 0;
  let maxAlive = 0;
  for (const s of st.segs) {
    if (!(s.age <= 1)) { s.age = TRAIL_KILLED; continue; }
    const u = st.total > 0 ? s.d60 / st.total : (s.d60 > 0 ? 1 : 0); // a 0 / 0 saturates to 0
    const uin = [st.age, st.sysRand, inputs.scaleA, inputs.scaleB, s.age, s.rand, 0, u];
    const P = (k: string) => genProperty(m, m.properties[k], uin);
    s.age += dt * s.inv;
    s.rot += P('segmentRotationRate') * TRAIL_DEG * dt;
    const v = s.vel;
    if (I.simulateGravity) v.z -= P('gravityStrength') * 0.5 * GEN_GRAVITY * dt; // L11849
    if (I.simulateAirResistance) { // L11862-L11879: v -= v / |v| x |v|^2 x strength / 2 x dt
      const l = v.length();
      if (l > 0) v.multiplyScalar(1 - l * P('airResistanceStrength') * 0.5 * dt);
    }
    // L11890-L11908: v = lerp(v, windVelocity x strength, sat(friction x dt)), the wind 0.
    if (I.simulateGlobalWind) v.multiplyScalar(1 - genSat(F('globalWindFriction') * dt));
    s.pos.addScaledVector(v, dt);
    s.width = F('initialSegmentWidth') * P('segmentWidthProperty');
    s.intensity = trailHalf(P('segmentIntensityProperty'));
    const c = genColor(m, uin, (m.colorProperties || {}).segmentColorProperty);
    s.color = [0, 1, 2].map((a) => trailHalf(F('segmentBaseColor', a) * c[a]));
    s.alpha = trailHalf(P('segmentAlphaProperty2') * P('segmentAlphaProperty'));
    maxAlive = Math.max(maxAlive, s.index);
  }
  st.maxAlive = maxAlive;
}

// TRAIL_VERTEX: 34aed96f (and its variants). Vertex id v draws segment v >> 1 on side v & 1
// (L595-L596); a segment of age 1 or more is not drawn (L757); d the direction to the next segment,
// the last segment's from the previous one (L869-L916); N = normalize(cross(e, d)), e the camera's
// direction to the segment, X = normalize(cross(N, d)) (L926-L956); the width clamped to
// min/maxScreenWidth percent of the view's width at the segment's depth when clampScreenWidth
// (L826-L864); shape 0: the corner c + (side - 0.5) w (sin r X + cos r N), r the segment's rotation
// (L1026-L1128). COLOR (L1170-L1196): lerp(color, 1, t) and alpha x lerp(alpha, 1, t), t =
// sat(colorOverrideMode, 0 when tintInsteadOfReplace), the override color white; the alpha x the
// near and far fades and the edge fade sat((acos(|dot(view, d)|) - edgeFadeCutoff) x
// edgeFadeRangeInv) (L1246-L1290). The UV (L1293-L1355): (U, side) turned by baseMapRotation, then,
// on the scrolling variant, turned by age x baseMapRotationRate about its center, scaled by
// baseMapScale / (1 + age x baseMapScaleRate), slid by age x baseMapSlideRate and offset by the
// random (the segment's or the system's) when baseMapRandomOffset; age in seconds.
const TRAIL_VERTEX = /* glsl */ `
attribute vec3 aCenter;
attribute vec3 aDir;
attribute vec4 aSeg;
attribute vec4 aColor;
attribute vec4 aUv;
uniform float uScale;
uniform vec4 uFade;
uniform vec4 uFadeFar;
uniform vec4 uEdge;
uniform vec4 uSlide;
uniform vec4 uRate;
uniform vec4 uClamp;
varying vec4 vColor;
varying vec4 vUv;
varying float vIntensity;
#ifdef TRAIL_LIT
varying vec3 vNormal;
varying vec3 vWorld;
#endif
float satDiv(float n, float d) {
  if (d == 0.0) return n > 0.0 ? 1.0 : 0.0;
  return clamp(n / d, 0.0, 1.0);
}
vec2 turnedV(float r, vec2 c) {
  if (r == 1.0) return vec2(1.0 - c.y, c.x);
  if (r == 2.0) return vec2(c.y, 1.0 - c.x);
  if (r == 3.0) return vec2(1.0 - c.x, 1.0 - c.y);
  return c;
}
void main() {
  vec3 c = aCenter;
  vec3 d = normalize(aDir);
  vec3 e = normalize(c - cameraPosition);
  vec3 N = normalize(cross(e, d));
  vec3 X = normalize(cross(N, d));
  float w = aSeg.x;
  if (uClamp.x > 0.5) {
    vec3 back = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
    float t4 = max(abs(dot(back, cameraPosition - c)), 1e-5) * 2.0 / projectionMatrix[0][0];
    float lo = uClamp.y * 0.01 * t4, hi = uClamp.z * 0.01 * t4;
    w = min(max(w, min(lo, hi)), max(lo, hi));
  }
  float side = aSeg.z;
  vec3 p = c + ((side - 0.5) * w) * (sin(aSeg.y) * X + cos(aSeg.y) * N);
#ifdef TRAIL_LIT
  // e9c42001 L832-919, 1029-1082: the view vector less its part along the trail, turned by the
  // segment's rotation (the strip's facing, across its width).
  vNormal = cos(aSeg.y) * X - sin(aSeg.y) * N;
  vWorld = p;
#endif
  float dist = distance(p, cameraPosition) / uScale;
  float n = satDiv(dist - uFade.x, uFade.y - uFade.x);
  float f = satDiv(dist - uFadeFar.x, uFadeFar.y - uFadeFar.x);
  float nf = n * n * (3.0 - 2.0 * n) * (1.0 - uFade.z) + uFade.z;
  float ff = f * f * (3.0 - 2.0 * f) * (uFade.w - 1.0) + 1.0;
  float t = uEdge.w;
  float a = aColor.a * (t * (1.0 - aColor.a) + aColor.a);
  if (uEdge.x > 0.5) a *= clamp((acos(min(abs(dot(normalize(p - cameraPosition), d)), 1.0)) - uEdge.y) * uEdge.z, 0.0, 1.0);
  vColor = vec4(t * (1.0 - aColor.rgb) + aColor.rgb, nf * a * ff);
  vIntensity = aUv.z;
  vec2 raw = vec2(aUv.x, side);
  float age = aSeg.w;
  vec2 q = turnedV(uRate.w, raw) - 0.5;
  float th = age * uRate.z;
  float su = uRate.x >= 0.0 ? age * uRate.x + 1.0 : 1.0 / (age * uRate.x + 1.0);
  float sv = uRate.y >= 0.0 ? age * uRate.y + 1.0 : 1.0 / (age * uRate.y + 1.0);
  vec2 scroll = vec2(aUv.y - age * uSlide.x + (0.5 - sin(th) * q.y + cos(th) * q.x) / (su * uSlide.z),
    aUv.y - age * uSlide.y + (sin(th) * q.x + 0.5 + cos(th) * q.y) / (sv * uSlide.w));
  vUv = vec4(raw, scroll);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

// TRAIL_FRAGMENT: 94d00b27 (the scrolling variant: the base map at the scrolled UV, the alpha map
// at it or at (U, side) by applyScrollingToAlphaMap), e48f9362 (both at (U, side) turned by their
// rotations) and 5e145da2 (as e48f9362, its color remapped by its luminance through the base
// map's black, mid and white points, L688-L718). The base map's layer the system's frame (shared
// +12) advanced by baseMapAnimRate, the alpha map's alphaMapFrameIndexProperty advanced by
// alphaMapAnimRate (L633-L686); the color COLOR x the intensity x the base's red, green and blue
// (its red thrice when single channel, L833-L837); the alpha the alpha map's red or alpha x
// COLOR's, through the black and white points (shared +20, the mid point their mean clamped) when
// useAlphaBlackWhitePoint (L758-L831); the depth fade and the exposure not applied (header).
const TRAIL_FRAGMENT = /* glsl */ `
uniform sampler2D uBase;
uniform sampler2D uAlpha;
uniform sampler2D uPalette;
uniform vec2 uLayers;
uniform vec4 uBaseXf;
uniform vec4 uAlphaXf;
uniform vec4 uFrames;
uniform vec4 uAnim;
uniform vec4 uFlags;
uniform vec4 uMode;
uniform vec4 uPalParams;
uniform vec4 uPoints;
uniform vec4 uBaseBwp;
varying vec4 vColor;
varying vec4 vUv;
varying float vIntensity;
#ifdef TRAIL_LIT
uniform vec3 uSunDir;
uniform vec3 uSun;
uniform vec4 uLitMat;
varying vec3 vNormal;
varying vec3 vWorld;
#ifndef LIT_NO_ENV
uniform sampler2D uEnv;
#include <cube_uv_reflection_fragment>
#endif
#endif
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
// ramp is the palette lookup at (u, 0) on its layer (7b8f62af: sample(paletteMap, (S.r, 0), layer)).
// The program never wraps u, so u = 1 (a base texel of 255, the core of 693b8073) reads the ramp's
// white end; sheet's fract read it as u = 0, the ramp's black end. Clamped here: the palette
// sampler's address mode is not read (INFERRED clamp; a wrap would give half white at u = 1).
vec4 ramp(sampler2D t, float layers, float u, float layer) {
  float l = clamp(floor(layer + 0.5), 0.0, layers - 1.0);
  return texture2D(t, vec2(clamp(u, 0.0, 1.0), l / layers));
}
float bwp(float x, float b, float m, float w) {
  float wp = max(b, w);
  float mp = min(max(m, b), wp);
  float hi = x - mp > 0.0 ? 1.0 : 0.0;
  float lo = mix(b, mp, hi);
  float range = max(mix(mp, wp, hi) - lo, 0.0001);
  return 0.5 / range * clamp(x - lo, 0.0, range) + hi * 0.5;
}
void main() {
  bool scrolls = uMode.x > 0.5;
  vec2 buv = scrolls ? vUv.zw : turned(uFlags.x, vUv.xy);
  vec2 auv = turned(uFlags.y, scrolls && uMode.y > 0.5 ? vUv.zw : vUv.xy);
  vec4 S = sheet(uBase, uLayers.x, buv * uBaseXf.xy + uBaseXf.zw, layerOf(uFrames.x, uFrames.z, uAnim.x));
  vec4 M = sheet(uAlpha, uLayers.y, auv * uAlphaXf.xy + uAlphaXf.zw, layerOf(uFrames.y, uFrames.w, uAnim.y));
  // Palette shaders (Library 559c201d, effects.js: PS 20c37dbf for 3f3024a7/f021d4cb, 7b8f62af for
  // a95885de) sample paletteMap at (S.r, 0) on its own animated layer; the others read the base's
  // RGB (RRR single channel). Without an alphaMap (279db7f5: b206f44e/138a1402; 7b8f62af) the
  // alpha is the base's: S.g single channel, else S.a.
  vec3 base = uMode.z > 0.5
    ? ramp(uPalette, uPalParams.x, S.r, layerOf(uPalParams.y, uPalParams.z, uPalParams.w)).rgb
    : vec3(S.r, uFlags.z > 0.5 ? S.r : S.g, uFlags.z > 0.5 ? S.r : S.b);
  vec3 col = vColor.rgb * base;
  float k = 1.0;
  if (uBaseBwp.x > 0.5) {
    float l = dot(vec3(0.2125, 0.7154, 0.0721), col);
    k = l > 0.0 ? bwp(l, uBaseBwp.y, uBaseBwp.z, uBaseBwp.w) / l : 1.0;
  }
  col *= vIntensity * k;
  float rawA = uMode.w > 0.5 ? (uFlags.w > 0.5 ? M.r : M.a) : (uFlags.z > 0.5 ? S.g : S.a);
  float a = rawA * vColor.a;
  if (uPoints.x > 0.5) a = bwp(a, uPoints.y, uPoints.y + (uPoints.z - uPoints.y) * 0.5, uPoints.z);
  if (a <= 0.0) discard;
#ifdef TRAIL_LIT
  // ca01c245 L838-846, 3623-3636, 5109-5185 (544876ba): no specular; the sun's kernel and Fresnel on
  // L.H with f0b, the sun times constantSunShadow (uLitMat.w), the irradiance at N (the probe at
  // roughness 1, INFERRED stand-in for the air probes) x (1 - f0b - f1 x nv^5); x (1 - metallic).
  vec3 Nn = normalize(vNormal);
  vec3 V = normalize(cameraPosition - vWorld);
  if (dot(Nn, V) < 0.0) Nn = -Nn;
  vec3 L = normalize(uSunDir);
  vec3 Hh = normalize(L + V);
  float metal = uLitMat.x, r = uLitMat.y, ior = uLitMat.z;
  float nl = clamp(dot(Nn, L), 0.0, 1.0);
  float nv = clamp(dot(Nn, V), 1e-4, 1.0);
  float lh = clamp(dot(L, Hh), 0.0, 1.0);
  float nv5 = pow(1.0 - nv, 5.0);
  float f0 = (dot(col, vec3(0.3086, 0.6094, 0.082)) - ior) * metal + ior;
  float f0r = min(f0, 1.0 - r);
  float f0m = (f0 - f0r) * (1.0 - r) + f0r;
  float f0b = (f0 - f0m) * metal + f0m;
  float f1 = max(1.0 - r, f0b) - f0b;
  float kk = (lh * lh * 2.0 + 0.5) * r - 1.0;
  float kernel = nl * (1.0 - r * 0.33333) * (pow(1.0 - nl, 5.0) * kk + 1.0) * (nv5 * kk + 1.0);
  float fres = f0b + f1 * pow(1.0 - lh, 5.0);
#ifdef LIT_NO_ENV
  vec3 irr = vec3(0.0);
#else
  vec3 irr = textureCubeUV(uEnv, Nn, 1.0).rgb;
#endif
  col = (irr * (1.0 - f0b - f1 * nv5) + uSun * uLitMat.w * kernel * (1.0 - fres)) * col * (1.0 - metal);
#endif
  gl_FragColor = vec4(max(col, 0.0), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// trailLitMaterial makes strip material `m` the lit trails' (TRAIL_LIT, 544876ba's ca01c245): x
// inputMetallic, y inputRoughness, z inputNonMetalIor, w constantSunShadow; the sun and the probe
// bound each frame (`litSun`, `litEnv`), none until then.
function trailLitMaterial(m: THREE.ShaderMaterial, metallic: number, roughness: number, ior: number, sunShadow: number): void {
  m.defines = { ...(m.defines ?? {}), TRAIL_LIT: '', LIT_NO_ENV: '' };
  m.uniforms.uLitMat = { value: new THREE.Vector4(metallic, roughness, ior, sunShadow) };
  m.uniforms.uSunDir = { value: new THREE.Vector3(0, 1, 0) };
  m.uniforms.uSun = { value: new THREE.Vector3(0, 0, 0) };
  m.uniforms.uEnv = { value: null };
}

/** stripGeometry: a strip of `cap` segments, two vertices each: centers, directions, segment data, uvs (and colors). */
export function stripGeometry(cap: number, color: boolean): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  const attr = (name: string, size: number) => g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(cap * 2 * size), size).setUsage(THREE.DynamicDrawUsage))
  attr('aCenter', 3); attr('aDir', 3); attr('aSeg', 4)
  if (color) attr('aColor', 4)
  attr('aUv', 4)
  g.setAttribute('position', g.getAttribute('aCenter'))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(cap * 6), 1).setUsage(THREE.DynamicDrawUsage))
  return g
}

// trailKeeperMaterial: a strip material with the program key every play's material has (the same
// shaders, no defines, transparent, double-sided in one pass); the uniforms' values are never read.
function trailKeeperMaterial(): THREE.ShaderMaterial {
  const v4 = () => ({ value: new THREE.Vector4() });
  const tex = () => ({ value: null });
  return drawOnce(new THREE.ShaderMaterial({
    vertexShader: TRAIL_VERTEX, fragmentShader: TRAIL_FRAGMENT,
    uniforms: {
      uScale: { value: 1 }, uFade: v4(), uFadeFar: v4(), uEdge: v4(), uSlide: v4(), uRate: v4(), uClamp: v4(),
      uBase: tex(), uAlpha: tex(), uPalette: tex(), uPalParams: v4(), uLayers: { value: new THREE.Vector2(1, 1) },
      uBaseXf: v4(), uAlphaXf: v4(), uFrames: v4(), uAnim: v4(), uFlags: v4(), uMode: v4(), uPoints: v4(), uBaseBwp: v4(),
    },
    transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
  }));
}

// Trails draws the trail-kind generators: each play (a trail started at an anchor) is simulated
// once a frame and written into its own strip mesh.
export class Trails {
  private root: THREE.Object3D
  private files: any
  private plays = new Map<string, any>()
  setFiles(files: any): void { this.files = files }
  // A strip that is never drawn nor disposed (and not in the scene): compiled once, its material
  // keeps the strips' one program alive. Each play's material is disposed when its trail ends, and
  // three deleted the program with the last one, so the next trail linked it again inside a draw
  // (3.6 and 4.7 s after ready, Empyrean 2026-11-30).
  readonly keeper: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private keeperCompiled = false
  private readonly light: ParticleLight | null
  private litKeeper: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null
  constructor(root: THREE.Object3D, files: any, light: ParticleLight | null = null) {
    this.root = root;
    this.files = files;
    this.light = light;
    // The strips' own attributes (`write`), two segments, so its draw has their vertex layout.
    this.keeper = new THREE.Mesh(stripGeometry(2, true), trailKeeperMaterial());
    this.keeper.visible = false;
    this.keeper.name = 'trail-program-keeper';
    // Drawn once by the warm-up, outside the scene otherwise (`warmKeepers`): compiled alone, its program
    // was first drawn at the first play (Live Fire 0:27 to 0:32, 2026-12-20, the freeze records naming it).
    warmKeepers.add(this.keeper);
    this.holdProgram();
  }

  // Compile the keeper (off the main thread), once a compiler is registered (`compileLate`).
  private holdProgram() {
    if (!this.keeperCompiled) this.keeperCompiled = compileLate(this.keeper) !== null;
  }

  begin() { for (const p of this.plays.values()) p.seen = false; }

  // The lit trails' light (litSun, litEnv at the play's place), once a frame.
  private lightPlay(p: any, at: THREE.Vector3) {
    const material = p.mesh.material;
    if (!this.light || material.defines?.TRAIL_LIT === undefined) return;
    litSun(material, this.light.sun());
    litEnv(material, this.light.envAt(at));
  }

  end() {
    for (const [k, p] of this.plays) {
      if (p.seen) continue;
      p.mesh.removeFromParent();
      p.mesh.geometry.dispose();
      p.mesh.material.dispose();
      this.plays.delete(k);
    }
  }

  hide() { for (const p of this.plays.values()) p.mesh.visible = false; }

  // material is trail gen's strip material, null when its base map is missing. The variant by the
  // fields its shader declares (the five traced trail shaders): the scrolling UV (94d00b27) with
  // baseMapSlideRateU, the base map's black/white remap (5e145da2) with baseMapBlackPoint.
  material(gen: any) {
    const m = gen.trail;
    const tex = (m && m.textures) || {};
    if (!tex.baseMap) return null;
    const I = m.ints, F = (k: string, i = 0) => (m.floats[k] || [])[i] || 0;
    const alpha = tex.alphaMap || tex.baseMap; // unbound: the shader reads the base's alpha (uMode.w 0)
    const palette = tex.paletteMap || tex.baseMap; // unbound: unused (uMode.z 0)
    const xf = (k: string) => (m.floats[k] ? new THREE.Vector4(F(k, 0), F(k, 1), F(k, 2), F(k, 3)) : new THREE.Vector4(1, 1, 0, 0));
    const override = genSat(I.tintInsteadOfReplace ? 0 : I.colorOverrideMode | 0); // 34aed96f L1179
    // gen.blend is the same efgeAlphaBlendModes rank as a particle or beam generator's (same +0x64
    // offset, same beamGenAlphaBlends-named rank order).
    const blendEntry = particleBlendOf(gen.blend)
    const material = new THREE.ShaderMaterial({
      vertexShader: TRAIL_VERTEX, fragmentShader: TRAIL_FRAGMENT,
      uniforms: {
        uScale: { value: 1 },
        uFade: { value: new THREE.Vector4(F('nearFadeFalloffRange', 0), F('nearFadeFalloffRange', 1), F('nearFadeFalloffReduction'), F('farFadeFalloffReduction')) },
        uFadeFar: { value: new THREE.Vector4(F('farFadeFalloffRange', 0), F('farFadeFalloffRange', 1), 0, 0) },
        uEdge: { value: new THREE.Vector4(I.doEdgeFade ? 1 : 0, F('edgeFadeCutoff'), F('edgeFadeRangeInv'), override) },
        uSlide: { value: new THREE.Vector4(F('baseMapSlideRateU'), F('baseMapSlideRateV'), F('baseMapScaleU'), F('baseMapScaleV')) },
        uRate: { value: new THREE.Vector4(F('baseMapScaleRateU'), F('baseMapScaleRateV'), F('baseMapRotationRate'), I.baseMapRotation | 0) },
        uClamp: { value: new THREE.Vector4(I.clampScreenWidth ? 1 : 0, F('minScreenWidth'), F('maxScreenWidth'), 0) },
        uBase: { value: this.files.texture(tex.baseMap.file, tex.baseMap.srgb) },
        uAlpha: { value: this.files.texture(alpha.file, alpha.srgb) },
        uPalette: { value: this.files.texture(palette.file, palette.srgb) },
        uPalParams: { value: new THREE.Vector4(Math.max(1, palette.layers), I.paletteMap_texture_frameCount | 0, F('paletteMapFrameIndexProperty'), F('paletteMapAnimRate')) },
        uLayers: { value: new THREE.Vector2(Math.max(1, tex.baseMap.layers), Math.max(1, alpha.layers)) },
        uBaseXf: { value: xf('baseMap_texture_transform') },
        uAlphaXf: { value: xf('alphaMap_texture_transform') },
        uFrames: { value: new THREE.Vector4(I.baseMap_texture_frameCount | 0, I.alphaMap_texture_frameCount | 0, 0, F('alphaMapFrameIndexProperty')) },
        uAnim: { value: new THREE.Vector4(F('baseMapAnimRate'), F('alphaMapAnimRate'), 0, 0) },
        uFlags: { value: new THREE.Vector4(I.baseMapRotation | 0, I.alphaMapRotation | 0, I.baseMapSingleChannelColor ? 1 : 0, I.alphaMapUseRedChannel ? 1 : 0) },
        uMode: { value: new THREE.Vector4(m.floats.baseMapSlideRateU ? 1 : 0, I.applyScrollingToAlphaMap ? 1 : 0, tex.paletteMap ? 1 : 0, tex.alphaMap ? 1 : 0) },
        uPoints: { value: new THREE.Vector4(I.useAlphaBlackWhitePoint ? 1 : 0, 0, 0, 0) },
        uBaseBwp: { value: new THREE.Vector4(m.floats.baseMapBlackPoint ? 1 : 0, F('baseMapBlackPoint'), F('baseMapMidPoint'), F('baseMapWhitePoint')) },
      },
      transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: blendEntry.equation,
      blendSrc: blendEntry.src, blendDst: blendEntry.dst,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    if (m.lit) trailLitMaterial(material, F('inputMetallic'), F('inputRoughness'), F('inputNonMetalIor'), m.floats.constantSunShadow ? F('constantSunShadow') : 1);
    drawOnce(material)
    return material
  }

  // prepare compiles a lit trail's program (TRAIL_LIT, with the probe the draws will bind) at load,
  // as the keeper does the unlit one: a lit trail's first play would otherwise link it in a draw.
  prepare(gen: any) {
    if (!gen.trail?.lit || this.litKeeper) return;
    const m = trailKeeperMaterial();
    trailLitMaterial(m, 0, 0, 0, 1);
    if (this.light) litEnv(m, this.light.envAt(new THREE.Vector3()));
    this.litKeeper = new THREE.Mesh(new THREE.BufferGeometry(), m);
    this.litKeeper.visible = false;
    this.litKeeper.name = 'trail-lit-program-keeper';
    this.litKeeper.geometry = stripGeometry(2, true);
    warmKeepers.add(this.litKeeper);
    compileLate(this.litKeeper);
  }

  // play runs trail gen's play `key` (made on first use) with its emitter at `anchor` (a world
  // frame, its contents in Halo axes) at `now` (the viewer's clock): the initial state and an update
  // the first frame, then the emission and the update each frame (the header's dispatch order); false
  // when the trail cannot draw.
  play(key: string, gen: any, anchor: THREE.Matrix4, now: number, inputs: any, seed: number, path: EmitterPath | null = null) {
    const m = gen.trail;
    if (!m) return false;
    let p = this.plays.get(key);
    if (!p) {
      const material = this.material(gen);
      if (!material) { console.warn('trail not drawn: no base map', gen); return false; }
      this.holdProgram();
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 10;
      mesh.visible = false;
      mesh.name = `trail ${key}`; // the play key names its effect (`pick` reports it)
      this.root.add(mesh);
      p = { st: null, mesh };
      this.plays.set(key, p);
    }
    p.seen = true;
    const pos = new THREE.Vector3(), rot = new THREE.Quaternion(), scale = new THREE.Vector3();
    let st = p.st;
    if (trailMustReset(st?.time, now) && path) {
      // Re-simulated along the path from the play's start (EmitterPath), the anchor at `now` last.
      const ages = stripResim(now), at = new THREE.Matrix4();
      st = p.st = null;
      for (let i = 0; i < ages.length; i++) {
        const last = i === ages.length - 1;
        if (!last && !path(ages[i], at)) continue;
        (last ? anchor : at).decompose(pos, rot, scale);
        st = p.st = this.advance(m, st, pos, scale, ages[i], inputs, seed);
      }
    } else {
      anchor.decompose(pos, rot, scale);
      st = p.st = this.advance(m, trailMustReset(st?.time, now) ? null : st, pos, scale, now, inputs, seed);
    }
    const material = p.mesh.material;
    if (!material.uniforms.uBase.value.image || (material.uniforms.uMode.value.z > 0.5 && !material.uniforms.uPalette.value.image)) { p.mesh.visible = false; return true; }
    this.write(p, m, st);
    this.lightPlay(p, st.world);
    return true;
  }

  // advance steps state `st` (a new one when null) to `now` with its emitter at world `pos`: the
  // initial state and an update the first time, then the emission and the update.
  private advance(m: any, st: any, pos: THREE.Vector3, scale: THREE.Vector3, now: number, inputs: any, seed: number) {
    // The simulation's frame: world-aligned game axes (z up) at the play's first anchor, game units.
    if (!st) st = { world: pos.clone(), k: Math.max(scale.x, scale.y, scale.z) || 1, age: 0, time: now, seed: seed >>> 0 };
    const emitter = pos.clone().sub(st.world).divideScalar(st.k).applyQuaternion(GEN_HINV);
    if (!st.segs) {
      trailStart(m, st, emitter, inputs);
      trailUpdate(m, st, 0, inputs);
    } else {
      const dt = Math.min(Math.max(now - st.time, 0), GEN_STEP_MAX);
      st.time = now;
      st.age += dt;
      trailEmit(m, st, emitter, inputs);
      trailUpdate(m, st, dt, inputs);
    }
    return st;
  }

  // write fills play p's strip: two vertices a segment (sides 0 and 1), in index order, and the
  // triangles between two drawn segments (a segment of age 1 or more, or whose direction to its
  // neighbor is a zero vector, draws nothing: the vertex program's NaN, 34aed96f L757, L913).
  write(p: any, m: any, st: any) {
    const n = Math.min(st.count, st.segs.length, TRAIL_SEGMENTS_MAX);
    let g = p.mesh.geometry;
    const cap = Math.max(2, Math.min(m.ints.max_count | 0, TRAIL_SEGMENTS_MAX));
    if (!g.getAttribute('aCenter') || g.getAttribute('aCenter').count < cap * 2) {
      g.dispose();
      g = stripGeometry(cap, true);
      p.mesh.geometry = g;
    }
    const center = g.getAttribute('aCenter'), dir = g.getAttribute('aDir'), seg = g.getAttribute('aSeg');
    const color = g.getAttribute('aColor'), uv = g.getAttribute('aUv'), index = g.getIndex();
    const I = m.ints, w = new THREE.Vector3(), d = new THREE.Vector3();
    const drawn = [];
    for (let i = 0; i < n; i++) {
      const s = st.segs[i];
      const last = i === n - 1;
      const other = st.segs[last ? i - 1 : i + 1];
      if (other) d.copy(other.pos).sub(s.pos).multiplyScalar(last ? -1 : 1).applyQuaternion(GEN_H);
      else d.set(0, 0, 0);
      drawn.push(s.age < 1 && d.lengthSq() > 0);
      w.copy(s.pos).applyQuaternion(GEN_H).multiplyScalar(st.k).add(st.world);
      const u = m.uv === 'distance' ? s.d64 : (st.total > 0 ? s.d60 / st.total : 0);
      const offset = I.baseMapRandomOffset ? (I.randomPerSegmentForBasemapRandomOffset ? s.rand : st.sysRand) : 0;
      for (let side = 0; side < 2; side++) {
        const v = 2 * i + side;
        center.setXYZ(v, w.x, w.y, w.z);
        dir.setXYZ(v, d.x, d.y, d.z);
        seg.setXYZW(v, s.width * st.k, s.rot, side, s.age / s.inv);
        color.setXYZW(v, s.color[0], s.color[1], s.color[2], s.alpha);
        uv.setXYZW(v, u, offset, s.intensity, 0);
      }
    }
    let k = 0;
    for (let i = 0; i + 1 < n; i++) {
      if (!drawn[i] || !drawn[i + 1]) continue;
      const a = 2 * i;
      index.array.set([a, a + 1, a + 2, a + 2, a + 1, a + 3], k); // the strip's triangles (topology 4)
      k += 6;
    }
    // Count and visibility together: a trail with no live segment is out of every pass — three ran
    // the material's full setup for the zero-length range otherwise.
    setDrawRangeCount(p.mesh, g, k);
    // Only the live front (2n vertices, k indices), and only what changed (markLive).
    for (const a of [center, dir, seg, color, uv]) markLive(a, 2 * n);
    markLive(index, k);
    const u = p.mesh.material.uniforms;
    u.uScale.value = st.k;
    u.uAnim.value.w = st.age;
    u.uFrames.value.z = st.frame;
    u.uPoints.value.y = st.points[0];
    u.uPoints.value.z = st.points[1];
  }

  dispose() {
    this.keeper.geometry.dispose(); this.keeper.material.dispose();
    for (const p of this.plays.values()) { p.mesh.removeFromParent(); p.mesh.geometry.dispose(); p.mesh.material.dispose(); }
    this.plays.clear();
  }
}


