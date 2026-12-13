// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * litGenerators3d.ts — THE LIT GPU PARTICLE GENERATORS (shader f45bd0ca), run on the CPU.
 *
 * An effect generator whose shader is the lit particle template (`GeneratorEntry.Lit`,
 * `internal/weapons/lib_generators.go`): the Dynamo's blast chunks (efge dd02e9b2 generator 0).
 * The steps follow infinite-library docs/research/lit-generators.md, cited there to the DXIL
 * listings of f45bd0ca's programs: the emission 7df3b404 (27d679e5 per frame), the update a104bd3b,
 * the vertex program d1c53a12, the pixel program 5d930fc3.
 *
 * SUBSTITUTIONS AND GAPS (stated, not from the game):
 *   properties: evaluated per particle with the particle template's inputs (0 the system age, 1 the
 *     play's random, 2 the particle's age, 3 its random, 4-5 the effect scales 1, 6 the camera
 *     distance 0); the alpha's input 2 fading over the particle's age reads as the template's
 *     (INFERRED: the trace has the update evaluate them once a dispatch);
 *   gravity: globalGravity 0 takes 1.0 (a104bd3b), effectSizeScale 1;
 *   wind: windFriction 0 makes it a no-op (exact for dd02e9b2); dynamicWind not read;
 *   vector field (vecFieldMap): NOT applied, its float texture is not exported (GAP);
 *   collisions: the scene's cast (`GenCollider`) along each step, not the depth buffer;
 *   lighting: the probe at the effect (`ParticleLight.envAt`, a PMREM) stands in for the air probes'
 *     irradiance at N (read at roughness 1) and for the reflection map at R (its 1x1 texture
 *     bb8c77a7 is not exported); no sun shadow; no cluster lights;
 *   output in linear light before the view's exposure, as the view's other particle programs.
 * The simulation runs in game axes (z up) in the play's frame, turned by H (game to GLB) on the way
 * out, as `particleGenerators3d`.
 */
import * as THREE from 'three'

import { linkThenShow, warmDrawn } from './compileReady3d'
import type { EffectFiles, ParticleLight } from './particleDraw3d'
import { setGeometryInstanceCount } from './instanceCount3d'
import { litEnv, litSun } from './particleDraw3d'
import { GEN_PLAY_MAX, GEN_STEP_MAX, genProperty, type GenCollider, type GeneratorColorProperty, type GeneratorFunction, type GeneratorParticles, type GeneratorProperty } from './particleGenerators3d'
import { drawOnce } from './singlePass3d'
import type { IdleTexture } from './weaponIdleEffects3dModel'

/** A lit particle generator's material (`weapons.GeneratorLit`). */
export interface LitMaterial {
  ints: Record<string, number>
  floats: Record<string, number[]>
  properties: Record<string, GeneratorProperty>
  colorProperties?: Record<string, GeneratorColorProperty>
  functions: GeneratorFunction[]
  colors: [number, number, number][]
  textures: Record<string, IdleTexture>
  maxInstances: number
}

/** One lit particle generator of an effect (`weapons.GeneratorEntry` of kind litparticles). */
export interface LitEntry {
  kind: string
  name: string
  shader: string
  blend: number
  maxLifetime: number
  delay: [number, number]
  duration: [number, number]
  camera?: number
  lit: LitMaterial
}

export const LIT_CAPACITY = 256

const LCG = 279470273
const LCG_MOD = 4294967291
const next = (x: number) => (Math.imul(x, LCG) >>> 0) % LCG_MOD
const unit = (x: number) => x * 2.3283064e-10
const signed = (x: number) => x * 4.656613e-10 - 1
const sat = (v: number) => Math.min(1, Math.max(0, v))
const H = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
  new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)))
const HINV = H.clone().invert()

const ints = (m: LitMaterial, k: string) => m.ints?.[k] ?? 0
const flt = (m: LitMaterial, k: string, i = 0, d = 0) => m.floats?.[k]?.[i] ?? d
const prop = (m: LitMaterial, k: string, inputs: ArrayLike<number>) => genProperty(m as unknown as GeneratorParticles, m.properties?.[k], inputs)

/** One simulated lit particle (the record of a104bd3b, in the play's frame, game axes). */
export interface LitParticle {
  age: number
  inv: number
  size: number
  rot: number
  rate: number
  sx: number
  sy: number
  pos: THREE.Vector3
  vel: THREE.Vector3
  rand: number
  bounces: number
  /** Cleared when it stops (stoppedBehavior 2): no forces, no collisions, held until it dies. */
  active: boolean
  alpha: number
}

/** A play: a lit generator started at an anchor, simulated to `age`. */
export interface LitPlay {
  world: THREE.Vector3
  k: number
  q: THREE.Quaternion
  age: number
  rng: { x: number }
  seed: number
  burst: boolean
  particles: LitParticle[]
}

export function newLitPlay(world: THREE.Vector3, k: number, q: THREE.Quaternion, seed: number): LitPlay {
  const s = seed >>> 0 || 1
  return { world: world.clone(), k, q: q.clone(), age: -1, rng: { x: s }, seed: s, burst: false, particles: [] }
}

const draw = (st: LitPlay) => (st.rng.x = next(st.rng.x))
const INS = new Float64Array(8)

function inputs(st: LitPlay, p: LitParticle | null): Float64Array {
  INS[0] = Math.max(0, st.age); INS[1] = unit(st.seed); INS[2] = p ? sat(p.age) : 0; INS[3] = p ? p.rand : 0
  INS[4] = 1; INS[5] = 1; INS[6] = 0; INS[7] = 0
  return INS
}

const DIR = new THREE.Vector3()
const AXIS = new THREE.Vector3()
const SIDE = new THREE.Vector3()

/**
 * litEmit emits `n` particles (7df3b404 I:6097-6382, 7223-7464): a position in the emitter's ball
 * (emissionRadius x u^(1/3), turned by the emitter), a speed |emitVelocity| + emitVar x s along a
 * cone of polar angle |s| x emitterSpread around emitVelocity (turned by the emitter when
 * applyOrientToVel), a lifetime L - clamp(Var, 0, L) x u, a size size + sizeVar x s, a rotation
 * 2 pi (rotation + rotationVar x s) and its rate.
 */
export function litEmit(m: LitMaterial, st: LitPlay, n: number): void {
  const ins = inputs(st, null)
  const cap = Math.min(ints(m, 'max_count') || m.maxInstances || LIT_CAPACITY, LIT_CAPACITY)
  for (let i = 0; i < n && st.particles.length < cap; i++) {
    const rand = unit(draw(st))
    const radius = prop(m, 'emissionRadius', ins) * Math.cbrt(unit(draw(st)))
    const z = signed(draw(st))
    const a = unit(draw(st)) * 2 * Math.PI
    const r = Math.sqrt(Math.max(0, 1 - z * z))
    const pos = new THREE.Vector3(flt(m, 'emitLocation', 0), flt(m, 'emitLocation', 1), flt(m, 'emitLocation', 2))
      .add(new THREE.Vector3(r * Math.cos(a) * flt(m, 'emitterScaleFactor', 0, 1), r * Math.sin(a) * flt(m, 'emitterScaleFactor', 1, 1), z * flt(m, 'emitterScaleFactor', 2, 1)).multiplyScalar(radius))
      .applyQuaternion(st.q)
    const v0 = new THREE.Vector3(flt(m, 'emitVelocity', 0), flt(m, 'emitVelocity', 1), flt(m, 'emitVelocity', 2))
    const speed = v0.length() + flt(m, 'emitVar') * signed(draw(st))
    const polar = Math.abs(signed(draw(st))) * flt(m, 'emitterSpread')
    const azimuth = unit(draw(st)) * 2 * Math.PI
    AXIS.copy(v0).normalize()
    if (AXIS.lengthSq() === 0) AXIS.set(1, 0, 0)
    SIDE.set(0, 0, 1).cross(AXIS)
    if (SIDE.lengthSq() < 1e-8) SIDE.set(0, 1, 0).cross(AXIS)
    SIDE.normalize()
    DIR.copy(AXIS).applyAxisAngle(SIDE, polar).applyAxisAngle(AXIS, azimuth)
    const vel = DIR.clone().multiplyScalar(speed)
    if (ints(m, 'applyOrientToVel')) vel.applyQuaternion(st.q)
    const L = flt(m, 'particleLifetime')
    const life = L - Math.min(Math.max(flt(m, 'particleLifetimeVar'), 0), L) * unit(draw(st))
    const size = prop(m, 'size', ins) + flt(m, 'sizeVar') * signed(draw(st))
    const rot = 2 * Math.PI * (prop(m, 'rotation', ins) + flt(m, 'rotationVar') * signed(draw(st)))
    const s = signed(draw(st))
    const rate = 2 * Math.PI * Math.sign(s) * (flt(m, 'rotationRate', 0) + (flt(m, 'rotationRate', 1) - flt(m, 'rotationRate', 0)) * Math.abs(s))
    if (!(life > 0)) continue
    st.particles.push({ age: 0, inv: 1 / life, size, rot, rate, sx: 1, sy: 1, pos, vel, rand, bounces: 0, active: true, alpha: 1 })
  }
}

const FROM = new THREE.Vector3()
const TO_DIR = new THREE.Vector3()
const N = new THREE.Vector3()

/**
 * litUpdate advances the particles by dt (a104bd3b, in order): the age, the scales, the rotation, the
 * position by the velocity, then while active gravity, drag and the collision response.
 */
export function litUpdate(m: LitMaterial, st: LitPlay, dt: number, collide: GenCollider | null): void {
  const keep: LitParticle[] = []
  for (const p of st.particles) {
    p.age += dt * p.inv
    if (p.age > 1) continue
    const ins = inputs(st, p)
    const overall = prop(m, 'instanceOverallScale', ins)
    p.sx = prop(m, 'instanceScaleX', ins) * overall
    p.sy = prop(m, 'instanceScaleY', ins) * overall
    p.alpha = Math.floor(sat(prop(m, 'alphaProperty', ins)) * 255) / 255
    p.rot += p.rate * dt
    if (p.active) FROM.copy(p.pos)
    p.pos.addScaledVector(p.vel, dt)
    if (p.active) {
      // Gravity (U:5951-5965): globalGravity off takes 1.0 (dd02e9b2's case); on, the engine's
      // gravity constant, which is not read (GAP: 1.0 here too).
      p.vel.z -= 0.5 * prop(m, 'gravityMultiplier', ins) * dt
      // Drag (U:10449-10473).
      const air = prop(m, 'airResistance', ins)
      const speed = p.vel.length()
      if (air > 0 && speed > 0) p.vel.multiplyScalar(Math.max(0, 1 - 0.5 * air * speed * dt))
      if (collide && ints(m, 'enableCollisions') && litCollide(m, st, p, dt, ins, collide) === 'kill') continue
    }
    keep.push(p)
  }
  st.particles = keep
}

const W_FROM = new THREE.Vector3()

/**
 * litCollide: the step's segment cast against the scene; on a hit the response of U:12935-12995:
 * the bounce count, the reflection r = v - 2(v.n)n scaled horizontally by collisionBounce x
 * collisionBounceForward and vertically by collisionBounce, the particle set at the hit plus the
 * normal x collisionOffset plus half a step of its new velocity; left slower than
 * stopSpeedThreshold, stoppedBehavior 1 kills it and 2 freezes it. Past the bounce limit
 * (stopBounceThreshold) collisionBehavior 1 kills and 2 sticks.
 */
function litCollide(m: LitMaterial, st: LitPlay, p: LitParticle, dt: number, ins: ArrayLike<number>, collide: GenCollider): 'kill' | 'moved' | null {
  TO_DIR.copy(p.pos).sub(FROM)
  const len = TO_DIR.length()
  const range = flt(m, 'collisionRange')
  if (len <= 0) return null
  W_FROM.copy(FROM).applyQuaternion(H).multiplyScalar(st.k).add(st.world)
  TO_DIR.applyQuaternion(H).normalize()
  const hit = collide(W_FROM, TO_DIR, (len + range) * st.k)
  if (!hit) return null
  N.copy(hit.normal).applyQuaternion(HINV).normalize()
  if (N.dot(p.vel) > 0) N.negate()
  p.bounces++
  const behavior = ints(m, 'collisionBehavior')
  if (behavior !== 0 && p.bounces > ints(m, 'stopBounceThreshold')) {
    if (behavior === 1) return 'kill'
    p.active = false
    p.vel.set(0, 0, 0)
  } else {
    const b = prop(m, 'collisionBounce', ins)
    const f = prop(m, 'collisionBounceForward', ins)
    const d = p.vel.dot(N)
    p.vel.addScaledVector(N, -2 * d)
    p.vel.set(p.vel.x * b * f, p.vel.y * b * f, p.vel.z * b)
  }
  p.pos.copy(hit.point).sub(st.world).divideScalar(st.k).applyQuaternion(HINV).addScaledVector(N, flt(m, 'collisionOffset')).addScaledVector(p.vel, 0.5 * dt)
  if (p.active && p.vel.length() < flt(m, 'stopSpeedThreshold')) {
    const stopped = ints(m, 'stoppedBehavior')
    if (stopped === 1) return 'kill'
    if (stopped === 2) {
      p.active = false
      p.vel.set(0, 0, 0)
    }
  }
  return 'moved'
}

/** litStep advances play st by dt: the initial burst once (initialCount), the rate emission, the update. */
export function litStep(gen: LitEntry, st: LitPlay, dt: number, collide: GenCollider | null): void {
  const m = gen.lit
  if (st.age < 0) dt = 0
  st.age = Math.max(0, st.age) + dt
  if (!st.burst) {
    st.burst = true
    const initial = ints(m, 'initialCount')
    if (initial > 0) litEmit(m, st, initial)
  }
  // The per-frame emission (27d679e5, E:551): uint(emitRate x dt) within the generator's window.
  const window = gen.duration?.[1] > 0 ? gen.duration[1] : 0
  if (st.age < window) {
    const n = Math.floor(prop(m, 'emitRate', inputs(st, null)) * dt)
    if (n > 0) litEmit(m, st, n)
  }
  litUpdate(m, st, dt, collide)
}

/** litSeconds: how long a play of `gen` can show particles: its delay, its window, its longest life. */
export function litSeconds(gen: LitEntry): number {
  const window = gen.duration?.[1] > 0 ? gen.duration[1] : 0
  return Math.min(GEN_PLAY_MAX, Math.max(0, gen.delay?.[0] ?? 0) + window + Math.max(0, flt(gen.lit, 'particleLifetime')))
}

// LIT_VERTEX: d1c53a12 (VS:731-1066): the corner turned by the rotation on the camera's right and up
// (billboardBasis 0), times the size and the record's scales; the color's alpha times the near and
// far fades (smoothsteps of the camera distance, their reductions as GEN_VERTEX's). N faces the
// camera, T is the turned right axis.
const LIT_VERTEX = /* glsl */ `
attribute vec3 aCenter;
attribute vec4 aShape;
attribute vec4 aColor;
uniform float uScale;
uniform vec4 uFade;
uniform vec2 uFadeFar;
varying vec4 vColor;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vT;
varying vec3 vWorld;
float satDiv(float n, float d) {
  if (d == 0.0) return n > 0.0 ? 1.0 : 0.0;
  return clamp(n / d, 0.0, 1.0);
}
void main() {
  vec3 A = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 B = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float x = (position.x - 0.5) * aShape.y;
  float y = (0.5 - position.y) * aShape.z;
  float c = cos(aShape.w), s = sin(aShape.w);
  vec3 pos = aCenter + aShape.x * ((x * c - y * s) * A + (x * s + y * c) * B);
  float dist = distance(aCenter, cameraPosition) / uScale;
  float n = satDiv(dist - uFade.x, uFade.y - uFade.x);
  float f = satDiv(dist - uFadeFar.x, uFadeFar.y - uFadeFar.x);
  float nf = n * n * (3.0 - 2.0 * n) * (1.0 - uFade.z) + uFade.z;
  float ff = f * f * (3.0 - 2.0 * f) * (uFade.w - 1.0) + 1.0;
  vColor = vec4(aColor.rgb, aColor.a * nf * ff);
  vUv = position.xy;
  vN = normalize(cross(A, B));
  vT = c * A + s * B;
  vWorld = pos;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}`

// LIT_FRAGMENT: 5d930fc3 (PS:869-990 the material, 4114-4291 and 5967-6092 the lighting). The albedo
// (basemapUseRed ? base.rrr : base.rgb) x color x intensity; the alpha base.a x color.a x alphaMap x
// opacity; the normal map signed as sampled (no x2-1), times its strength, on T, T x N and N. The
// light: f0 per channel for the specular, its luma for the diffuse weights; the sun's kernel and
// Fresnel on L.H with f0b; the specular's D on r^4; the ambient specular Fv x lerp(reflection at R,
// irradiance at N, r) x ambS; the diffuse ambient the irradiance at N x (1 - f0b - f1 x nv^5).
const LIT_FRAGMENT = /* glsl */ `
#include <cube_uv_reflection_fragment>
uniform sampler2D uBase;
uniform sampler2D uAlpha;
uniform sampler2D uNormal;
uniform vec4 uLayers;
uniform vec4 uBaseXf;
uniform vec4 uAlphaXf;
uniform vec4 uNormalXf;
uniform vec4 uOpts;
uniform vec4 uLitMat;
uniform vec3 uSunDir;
uniform vec3 uSun;
#ifndef LIT_NO_ENV
uniform sampler2D uEnv;
#endif
varying vec4 vColor;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vT;
varying vec3 vWorld;
vec4 sheet(sampler2D t, float layers, vec2 uv, float layer) {
  float l = clamp(floor(layer + 0.5), 0.0, layers - 1.0);
  return texture2D(t, vec2(fract(uv.x), (l + fract(uv.y)) / layers));
}
vec3 envAt(vec3 d, float r) {
#ifdef LIT_NO_ENV
  return vec3(0.0);
#else
  return textureCubeUV(uEnv, d, r).rgb;
#endif
}
void main() {
  vec4 S = sheet(uBase, uLayers.x, vUv * uBaseXf.xy + uBaseXf.zw, 0.0);
  vec3 albedo = (uOpts.x > 0.5 ? S.rrr : S.rgb) * vColor.rgb * uOpts.z;
  float a = S.a * vColor.a * uOpts.w;
  if (uLayers.y > 0.0) a *= sheet(uAlpha, uLayers.y, vUv * uAlphaXf.xy + uAlphaXf.zw, 0.0).r;
  if (a <= 0.0) discard;
  vec3 Nn = normalize(vN);
  vec3 T = normalize(vT);
  if (uLayers.z > 0.0) {
    vec3 nm = sheet(uNormal, uLayers.z, vUv * uNormalXf.xy + uNormalXf.zw, 0.0).xyz;
    vec2 s2 = nm.xy * uOpts.y;
    Nn = normalize(s2.x * T + (uLayers.w > 0.5 ? -s2.y : s2.y) * cross(T, Nn) + nm.z * Nn);
  }
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 L = normalize(uSunDir);
  vec3 Hh = normalize(L + V);
  float metal = uLitMat.x, r = uLitMat.y, ior = uLitMat.z;
  float nl = clamp(dot(Nn, L), 0.0, 1.0);
  float nv = clamp(dot(Nn, V), 1e-4, 1.0);
  float nh = clamp(dot(Nn, Hh), 0.0, 1.0);
  float lh = clamp(dot(L, Hh), 0.0, 1.0);
  float nv5 = pow(1.0 - nv, 5.0);
  vec3 f0c = (albedo - ior) * metal + ior;
  float f0 = (dot(albedo, vec3(0.3086, 0.6094, 0.082)) - ior) * metal + ior;
  float f0r = min(f0, 1.0 - r);
  float f0m = (f0 - f0r) * (1.0 - r) + f0r;
  float f0b = (f0 - f0m) * metal + f0m;
  float f1 = max(1.0 - r, f0b) - f0b;
  float kk = (lh * lh * 2.0 + 0.5) * r - 1.0;
  float kernel = nl * (1.0 - r * 0.33333) * (pow(1.0 - nl, 5.0) * kk + 1.0) * (nv5 * kk + 1.0);
  float fres = f0b + f1 * pow(1.0 - lh, 5.0);
  float r4 = r * r * r * r;
  float dTerm = nh * nh * (r4 - 1.0) + 1.0;
  float aTerm = r * (r * 0.25 + 0.5) + 0.25;
  float spec = (r4 * nl) / max(dTerm * dTerm * (nl * (1.0 - aTerm) + aTerm) * (nv * (1.0 - aTerm) + aTerm), 1e-5);
  vec3 sunSpec = (f0c + f1 * pow(1.0 - lh, 5.0)) * spec * uSun;
  vec3 irr = envAt(Nn, 1.0);
  vec3 refl = envAt(reflect(-V, Nn), r);
  float ambS = clamp(pow(nv + 1.0, exp2(-1.0 - r * 16.0)), 0.0, 1.0);
  vec3 ambSpec = (f0c + f1 * nv5) * mix(refl, irr, r) * ambS;
  vec3 ambDiff = irr * (1.0 - f0b - f1 * nv5);
  vec3 col = (ambSpec + sunSpec) + (ambDiff + uSun * kernel * (1.0 - fres)) * albedo * (1.0 - metal);
  gl_FragColor = vec4(max(col, 0.0), a);
}`

interface LitPool {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
  center: THREE.InstancedBufferAttribute
  shape: THREE.InstancedBufferAttribute
  color: THREE.InstancedBufferAttribute
  n: number
  ready: boolean
  at: THREE.Vector3
}

const POS = new THREE.Vector3()
const ROT = new THREE.Quaternion()
const SCL = new THREE.Vector3()
const V = new THREE.Vector3()
const ORIGIN = new THREE.Vector3()

/**
 * LitGenerators — the lit generators a layer draws: one pool per generator (made at load by
 * `prepare`, drawn once in the warm-up), each play a pure function of its age (re-simulated from 0
 * when its age goes back, stepped GEN_STEP_MAX at most).
 */
export class LitGenerators {
  private readonly root: THREE.Object3D
  private readonly prefix: string
  private readonly collide: GenCollider | null
  private readonly light: ParticleLight | null
  private readonly pools = new Map<LitEntry, LitPool | null>()
  private readonly plays = new Map<string, LitPlay>()
  private readonly seen = new Set<string>()
  private quad: THREE.BufferGeometry | null = null

  constructor(root: THREE.Object3D, prefix: string, collide: GenCollider | null, light: ParticleLight | null) {
    this.root = root
    this.prefix = prefix
    this.collide = collide
    this.light = light
  }

  begin(): void {
    for (const p of this.pools.values()) if (p) p.n = 0
    this.seen.clear()
  }

  end(): void {
    for (const k of this.plays.keys()) if (!this.seen.has(k)) this.plays.delete(k)
    for (const p of this.pools.values()) {
      if (!p) continue
      // Count and visibility together: an empty pool is out of every pass, the pending link keeps
      // it hidden while it links.
      setGeometryInstanceCount(p.mesh, p.n, p.ready)
      if (p.n) {
        for (const a of [p.center, p.shape, p.color]) a.needsUpdate = true
        litSun(p.mesh.material, this.light?.sun() ?? null)
        litEnv(p.mesh.material, this.light?.envAt(p.at) ?? null)
      }
    }
  }

  /** prepare makes generator `gen`'s pool now (at load, so the warm-up compiles and draws it). */
  prepare(gen: LitEntry, files: EffectFiles): void {
    this.poolOf(gen, files)
  }

  private poolOf(gen: LitEntry, files: EffectFiles): LitPool | null {
    if (this.pools.has(gen)) return this.pools.get(gen) ?? null
    const m = gen.lit
    const tex = m?.textures ?? {}
    const base = tex.baseMap
    if (!base) {
      this.pools.set(gen, null)
      return null
    }
    const t = (x: IdleTexture) => files.texture(x.file, x.srgb)
    const xf = (k: string) => new THREE.Vector4(flt(m, k, 0, 1), flt(m, k, 1, 1), flt(m, k, 2), flt(m, k, 3))
    const material = new THREE.ShaderMaterial({
      vertexShader: LIT_VERTEX,
      fragmentShader: LIT_FRAGMENT,
      defines: { LIT_NO_ENV: '' },
      uniforms: {
        uScale: { value: 1 },
        uFade: { value: new THREE.Vector4(flt(m, 'nearFadeFalloffRange', 0), flt(m, 'nearFadeFalloffRange', 1), flt(m, 'nearFadeFalloffReduction'), flt(m, 'farFadeFalloffReduction')) },
        uFadeFar: { value: new THREE.Vector2(flt(m, 'farFadeFalloffRange', 0), flt(m, 'farFadeFalloffRange', 1)) },
        uBase: { value: t(base) },
        uAlpha: { value: t(tex.alphaMap ?? base) },
        uNormal: { value: t(tex.normalMap ?? base) },
        uLayers: { value: new THREE.Vector4(Math.max(1, base.layers), tex.alphaMap ? Math.max(1, tex.alphaMap.layers) : 0, tex.normalMap ? Math.max(1, tex.normalMap.layers) : 0, ints(m, 'flipNormalMapY')) },
        uBaseXf: { value: xf('basemap_texture_transform') },
        uAlphaXf: { value: xf('alphaMap_texture_transform') },
        uNormalXf: { value: xf('normalmap_texture_transform') },
        uOpts: { value: new THREE.Vector4(ints(m, 'basemapUseRed'), flt(m, 'normalmapStrength', 0, 1), flt(m, 'intensity', 0, 1), flt(m, 'opacity', 0, 1)) },
        uLitMat: { value: new THREE.Vector4(flt(m, 'metallic'), flt(m, 'roughness'), flt(m, 'nonMetalIor'), 0) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSun: { value: new THREE.Vector3(0, 0, 0) },
        uEnv: { value: null },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    })
    drawOnce(material)
    this.quad ??= litQuad()
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', this.quad.getAttribute('position'))
    g.setIndex(this.quad.index)
    const attr = (name: string, n: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(LIT_CAPACITY * n), n).setUsage(THREE.DynamicDrawUsage)
      g.setAttribute(name, a)
      return a
    }
    const pool: LitPool = { mesh: new THREE.Mesh(g, material), center: attr('aCenter', 3), shape: attr('aShape', 4), color: attr('aColor', 4), n: 0, ready: true, at: new THREE.Vector3() }
    g.instanceCount = 0
    pool.mesh.frustumCulled = false
    pool.mesh.renderOrder = 10
    pool.mesh.visible = false
    pool.mesh.castShadow = pool.mesh.receiveShadow = false
    pool.mesh.name = `${this.prefix}:${gen.name}`
    this.root.add(pool.mesh)
    this.pools.set(gen, pool)
    // Bind the probe the draws will read before the warm-up compiles it (its cube-UV defines).
    if (this.light) litEnv(material, this.light.envAt(ORIGIN))
    warmDrawn.add(pool.mesh)
    pool.ready = linkThenShow(pool.mesh, () => { pool.ready = true }, false, 'lit-generator')
    return pool
  }

  /** play draws play `key` of `gen` at `anchor` (world space, GLB axes) `age` seconds after it started. */
  play(key: string, gen: LitEntry, files: EffectFiles, anchor: THREE.Matrix4, age: number, seed: number): boolean {
    if (age < 0) return true
    if (age >= litSeconds(gen) + GEN_STEP_MAX) return false
    const pool = this.poolOf(gen, files)
    if (!pool) return false
    this.seen.add(key)
    anchor.decompose(POS, ROT, SCL)
    let st = this.plays.get(key)
    if (!st || age < st.age) {
      st = newLitPlay(POS, Math.max(SCL.x, SCL.y, SCL.z) || 1, HINV.clone().multiply(ROT).multiply(H), seed)
      this.plays.set(key, st)
    }
    if (st.age < 0) litStep(gen, st, 0, this.collide)
    while (st.age < age - 1e-9) litStep(gen, st, Math.min(GEN_STEP_MAX, age - st.age), this.collide)
    this.write(pool, gen.lit, st)
    return st.particles.length > 0
  }

  private write(pool: LitPool, m: LitMaterial, st: LitPlay): void {
    pool.mesh.material.uniforms.uScale.value = st.k
    pool.at.copy(st.world)
    const cp = m.colorProperties?.colorProperty
    const c = (cp && m.colors?.[cp.from]) || [1, 1, 1]
    const tint = [flt(m, 'tint', 0, 1), flt(m, 'tint', 1, 1), flt(m, 'tint', 2, 1)]
    for (const p of st.particles) {
      if (pool.n >= LIT_CAPACITY) return
      const i = pool.n++
      V.copy(p.pos).applyQuaternion(H).multiplyScalar(st.k).add(st.world)
      pool.center.setXYZ(i, V.x, V.y, V.z)
      pool.shape.setXYZW(i, p.size * st.k, p.sx, p.sy, p.rot)
      pool.color.setXYZW(i, c[0] * tint[0], c[1] * tint[1], c[2] * tint[2], p.alpha)
    }
  }

  dispose(): void {
    for (const p of this.pools.values()) {
      if (!p) continue
      p.mesh.removeFromParent()
      p.mesh.geometry.dispose()
      p.mesh.material.dispose()
    }
    this.pools.clear()
    this.plays.clear()
    this.quad?.dispose()
    this.quad = null
  }
}

function litQuad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0]), 3))
  g.setIndex([0, 1, 2, 2, 1, 3])
  return g
}
