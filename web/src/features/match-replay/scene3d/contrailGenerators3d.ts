// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * contrailGenerators3d: the contrail-kind effect generators (`weapons.GeneratorContrail`, shader
 * c521017d: the Frag Grenade's flight trail efge 613bb8a0 and the Plasma Grenade's aee18d50). The
 * program chain is infinite-library docs/research/contrail-generator.md; line numbers below are
 * that doc's sections. Each play (a contrail started at an anchor) runs the game's compute steps on
 * the CPU once a frame, in the game's axes (z up) at the play's first anchor, and is written into its
 * own strip mesh drawn by the forward programs ported here (db603d2b, 83b37c12).
 *
 * FILLS (not game behavior, INFERRED): a backward step or a jump of 0.25 s or more re-simulates the
 * contrail along its emitter's path when the play gives one (`EmitterPath`), else restarts an empty
 * contrail at the emitter (`trailMustReset`, as the trails); the
 * emitter and effect size scales are 1 (no grenade tag sets either); the random chain's order in the
 * initial state is the trail template's (it feeds only the segments' velocities, 0 on both grenades);
 * when the projectile is gone its contrail goes with it (the play is not seen; the engine's kill
 * path empties the segment count, but whether a deleted object kills or ends its effect is not read);
 * the event-end variant (d248d262) is not run, since an attached flight effect's event does not end
 * while its projectile lives; the exposure is the view's tone mapping, as the trails'.
 */
import * as THREE from 'three'
import { genProperty, GEN_STEP_MAX } from './particleGenerators3d'
import type { GeneratorColorProperty, GeneratorFunction, GeneratorProperty } from './particleGenerators3d'
import type { EffectFiles } from './particleDraw3d'
import { particleBlendOf } from './particleDraw3d'
import { compileLate } from './compileReady3d'
import { setDrawRangeCount } from './instanceCount3d'
import { drawOnce } from './singlePass3d'
import { markLive } from './liveUpload3d'
import { stripResim, trailMustReset, type EmitterPath } from './trailGenerators3d'
import type { IdleTexture } from './weaponIdleEffects3dModel'

/** A contrail generator's material (`weapons.GeneratorContrail`, library.ContrailMaterial). */
export interface ContrailMaterial {
  ints: Record<string, number>
  floats: Record<string, number[]>
  properties: Record<string, GeneratorProperty>
  colorProperties?: Record<string, GeneratorColorProperty>
  functions: GeneratorFunction[]
  colors: [number, number, number][]
  textures: Record<string, IdleTexture>
}

/** A contrail-kind generator entry (`weapons.GeneratorEntry` with `contrail`). */
export interface ContrailEntry {
  kind: string
  blend: number
  contrail?: ContrailMaterial
}

const sat = (v: number) => Math.min(1, Math.max(0, v))
const genNext = (x: number) => (Math.imul(x, 279470273) >>> 0) % 4294967291
const genUnit = (x: number) => x * 2.3283064e-10
const smooth = (h: number) => h * h * (3 - 2 * h)
/** Game axes to GLB axes ((x, y, z) to (x, z, -y)), as a rotation. */
const GEN_H = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
  new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)))
const GEN_HINV = GEN_H.clone().invert()
/** The draw's segment cap (the generator's max_count bounds it first). */
const CONTRAIL_SEGMENTS_MAX = 8192

/** One segment (the 36-byte record): age 0..1, 1 / segment lifetime, alpha, width, position, rotation (radians), random, attached, velocity, U (the laid distance). */
export interface ContrailSegment {
  age: number
  inv: number
  alpha: number
  width: number
  pos: THREE.Vector3
  rot: number
  rand: number
  attached: boolean
  vel: THREE.Vector3
  u: number
}

/** A play's simulation state (the shared record, in the play's game-axes frame). */
export interface ContrailState {
  world: THREE.Vector3
  k: number
  time: number
  /** System age, seconds. */
  age: number
  seed: number
  chain: number
  sysRand: number
  segs: ContrailSegment[]
  /** Laid distance at the last laid point (+124). */
  laid: number
  /** Last laid point (+60). */
  last: THREE.Vector3
  /** Total length (+40). */
  total: number
  /** The system's values this frame: scale, max segment length, width, color, alpha, black and white points. */
  scale: number
  step: number
  width: number
  color: [number, number, number]
  alpha: number
  points: [number, number]
}

const F = (m: ContrailMaterial, k: string, i = 0) => (m.floats[k] || [])[i] || 0
const P = (m: ContrailMaterial, k: string, ins: ArrayLike<number>) => genProperty(m as never, m.properties[k], ins)

/** contrailColor is system_color: a constant table entry, or the table between its entries at the property's value. */
function contrailColor(m: ContrailMaterial, ins: ArrayLike<number>): [number, number, number] {
  const p = m.colorProperties?.system_color
  const at = (n: number): [number, number, number] => m.colors?.[n] ?? [1, 1, 1]
  if (!p) return [1, 1, 1]
  if (p.constant !== undefined) return at(p.from)
  const s = genProperty(m as never, p, ins)
  const n = (p.to - p.from) * 0.99999
  const i = Math.floor(n * sat(s))
  const f = n * s - i
  const a = at(p.from + i), b = at(p.from + i + 1)
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
}

/**
 * contrailSystem evaluates the system's properties (b4dd4b5d, d15a1738; doc "Initial state and
 * emission") with the inputs [normalized system age, system random]: scale system_scale1 x
 * system_scale2, the scaled max segment length and width, the color, and the alpha with the system
 * fade-in and fade-out smoothsteps over their times / lifetime.
 */
export function contrailSystem(m: ContrailMaterial, st: ContrailState): void {
  const life = F(m, 'lifetime')
  const norm = life > 0 ? st.age / life : 0
  const ins = [norm, st.sysRand]
  st.scale = P(m, 'system_scale1', ins) * P(m, 'system_scale2', ins)
  st.step = F(m, 'max_segment_length') * st.scale
  st.width = P(m, 'segment_width', ins) * st.scale
  st.color = contrailColor(m, ins)
  const fin = life > 0 ? F(m, 'system_fade_in_time') / life : 0
  const fout = life > 0 ? F(m, 'system_fade_out_time') / life : 0
  const a = P(m, 'system_alpha', ins)
  const fi = fin > 0 ? smooth(sat(norm / fin)) : 1
  const fo = fout > 0 ? smooth(sat((1 - norm) / fout)) : 1
  st.alpha = a * fi * fo
  st.points = [P(m, 'alpha_black_point', ins), P(m, 'alpha_white_point', ins)]
}

/** emitterPoint: E, the emitter plus system_center_offset x scale (world axes, not turned by the emitter). */
function emitterPoint(m: ContrailMaterial, st: ContrailState, emitter: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(F(m, 'system_center_offset', 0), F(m, 'system_center_offset', 1), F(m, 'system_center_offset', 2))
    .multiplyScalar(st.scale).add(emitter)
}

function newSegment(m: ContrailMaterial, st: ContrailState, pos: THREE.Vector3, rand: number, attached: boolean, u: number, ins: ArrayLike<number>): ContrailSegment {
  const v1 = [F(m, 'segment_velocity_interpolant1', 0), F(m, 'segment_velocity_interpolant1', 1), F(m, 'segment_velocity_interpolant1', 2)]
  const v2 = [F(m, 'segment_velocity_interpolant2', 0), F(m, 'segment_velocity_interpolant2', 1), F(m, 'segment_velocity_interpolant2', 2)]
  const vel = new THREE.Vector3(v1[0] + (v2[0] - v1[0]) * rand, v1[1] + (v2[1] - v1[1]) * rand, v1[2] + (v2[2] - v1[2]) * rand).multiplyScalar(st.scale)
  const life = P(m, 'segment_lifetime', ins)
  return { age: 0, inv: life > 0 ? 1 / life : Infinity, alpha: 1, width: 0, pos, rot: 0, rand, attached, vel, u }
}

/**
 * contrailStart is the initial state (b4dd4b5d): the system age frac(dt / lifetime) x lifetime (0
 * here), two segments at E (the first laid, the second attached), the laid distance 0, the total
 * length maxLen x 2^32 (the program's sentinel until the first emission).
 */
export function contrailStart(m: ContrailMaterial, st: ContrailState, emitter: THREE.Vector3): void {
  const x1 = genNext(st.seed)
  st.sysRand = genUnit(x1)
  const r0 = genNext(x1), r1 = genNext(r0)
  st.chain = r1
  contrailSystem(m, st)
  const E = emitterPoint(m, st, emitter)
  const ins = [st.age / (F(m, 'lifetime') || 1), st.sysRand]
  st.segs = [newSegment(m, st, E.clone(), genUnit(r0), false, 0, ins), newSegment(m, st, E.clone(), genUnit(r1), true, 0, ins)]
  st.laid = 0
  st.last = E.clone()
  st.total = st.step * 4294967296
}

/**
 * contrailEmit is the per-frame emission (d15a1738; doc "Initial state and emission"): the system
 * age advanced (twice dt, as the program wraps age + dt twice), the dead segments removed, the head
 * segment followed to E or laid one maxLen along the path from the last laid point, new segments
 * stepped maxLen apart toward E (newest last), and the total length.
 */
export function contrailEmit(m: ContrailMaterial, st: ContrailState, emitter: THREE.Vector3, dt: number): void {
  const life = F(m, 'lifetime')
  const wrap = (a: number) => (life > 0 ? a - Math.floor(a / life) * life : a)
  st.age = wrap(wrap(st.age + dt) + dt)
  contrailSystem(m, st)
  const E = emitterPoint(m, st, emitter)
  // Compaction: the dead prefix (or one dead segment after the alive ones) leaves the buffer.
  let dead = -1, alive = -1
  st.segs.forEach((s, i) => {
    if (s.age > 1) { if (dead < 0) dead = i }
    else if (alive < 0) alive = i
  })
  if (dead >= 0) {
    const gap = alive > dead ? alive - dead : alive < 0 ? st.segs.length - dead : 1
    st.segs.splice(dead, gap)
  }
  const count = st.segs.length
  const max = m.ints.max_count | 0
  const step = st.step
  const d = E.clone().sub(st.last)
  const dl = d.length()
  const m1 = Math.min(dl, step)
  let Pn = st.last.clone()
  const head = count > 0 ? st.segs[count - 1] : null
  let total = m1 + step * Math.max(0, count - 1)
  if (!(dl < step)) {
    Pn.addScaledVector(d, step / dl)
    if (head) { head.pos.copy(Pn); head.attached = false; head.u = st.laid + step }
    st.laid += step
    const rest = Pn.distanceTo(E)
    const n = Math.min(Math.ceil(rest / step) >>> 0, Math.max(0, max - count))
    const ins = [st.age / (life || 1), st.sysRand]
    for (let k = 0; k < n; k++) {
      st.chain = genNext(st.chain)
      const rand = genUnit(st.chain)
      const dist = Pn.distanceTo(E)
      if (!(dist < step)) {
        Pn = Pn.clone().addScaledVector(E.clone().sub(Pn), step / dist)
        st.laid += step
        st.segs.push(newSegment(m, st, Pn.clone(), rand, false, st.laid, ins))
        total += step
      } else {
        st.segs.push(newSegment(m, st, E.clone(), rand, true, st.laid + dist, ins))
        total += dist
      }
    }
  } else if (head) {
    head.pos.copy(E)
    head.attached = true
    head.u = st.laid + m1
  }
  st.last = Pn
  st.total = total
}

/**
 * contrailUpdate ages and moves each segment (156955e1; doc "Update"): past age 1 it is dead; else
 * its properties with the inputs [normalized system age, its age, system random, 0, index, index /
 * count], its width segment_scale1 x the system's width x segment_scale2, an attached segment kept
 * at E while within maxLen of the last laid point, its position by dt x the velocity, the velocity by
 * the self acceleration x scale x dt on all three axes, its rotation (degrees to radians) and alpha.
 */
export function contrailUpdate(m: ContrailMaterial, st: ContrailState, emitter: THREE.Vector3, dt: number): void {
  const life = F(m, 'lifetime')
  const norm = life > 0 ? st.age / life : 0
  const E = emitterPoint(m, st, emitter)
  const n = st.segs.length
  st.segs.forEach((s, i) => {
    s.age += dt * s.inv
    if (s.age > 1) return
    const ins = [norm, s.age, st.sysRand, 0, i, n > 0 ? i / n : 0]
    s.width = P(m, 'segment_scale1', ins) * st.width * P(m, 'segment_scale2', ins)
    if (s.attached) {
      const dl = E.distanceTo(st.last)
      if (dl < st.step) s.pos.copy(E)
      else { s.pos.copy(st.last).addScaledVector(E.clone().sub(st.last), st.step / dl); s.attached = false }
    }
    s.pos.addScaledVector(s.vel, dt)
    const acc = P(m, 'segment_self_acceleration', ins) * st.scale * dt
    s.vel.addScalar(acc)
    s.rot = (P(m, 'segment_rotation', ins) + P(m, 'segment_rotation_rate', ins) * st.age) * Math.PI / 180
    s.alpha = P(m, 'segment_alpha', ins)
  })
}

/**
 * CONTRAIL_VERTEX: db603d2b. Segment v >> 1, side v & 1; d the direction to the next segment (the
 * last's from the previous); N = normalize(cross(pos - camera, d)), X = normalize(cross(N, d)); the
 * width clamped to min/max_screen_width x depth x 2 / proj[0][0] (no percent factor); the corner pos
 * +/- 0.5 w (sin r X + cos r N). COLOR: the system color (no override: white, mode 0) and alpha x the
 * segment's alpha x (1 - sat|dot(view, d)|)^fresnel_power x fresnel_intensity. The head and tail
 * fades by the segment's place t (0 at the head, 1 at the tail) against the fade ranges over the
 * total length; the depth fade ranges x scale.
 */
const CONTRAIL_VERTEX = /* glsl */ `
attribute vec3 aCenter;
attribute vec3 aDir;
attribute vec4 aSeg;
attribute vec4 aUv;
uniform vec4 uColor;
uniform vec4 uClamp;
uniform vec4 uFades;
uniform vec4 uDepth;
varying vec4 vColor;
varying vec4 vUv;
varying vec4 vFades;
varying float vDepth;
void main() {
  vec3 c = aCenter;
  vec3 d = normalize(aDir);
  vec3 e = c - cameraPosition;
  vec3 N = normalize(cross(e, d));
  vec3 X = normalize(cross(N, d));
  vec3 back = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  float depth = max(abs(dot(back, cameraPosition - c)), 1e-5);
  float t4 = depth * 2.0 / projectionMatrix[0][0];
  float lo = uClamp.x * t4, hi = uClamp.y * t4;
  float w = min(max(aSeg.x, min(lo, hi)), max(lo, hi));
  float side = aSeg.z;
  vec3 p = c + ((side - 0.5) * w) * (sin(aSeg.y) * X + cos(aSeg.y) * N);
  float fres = pow(max(1.0 - clamp(abs(dot(normalize(e), d)), 0.0, 1.0), 0.0), uClamp.z) * uClamp.w;
  vColor = vec4(uColor.rgb, uColor.a * aSeg.w * fres);
  // The head and tail fades: k = sat(L / (head.y + tail.x)) / L (uFades: head.x, head.y, tail.x, tail.y; uDepth.w: L).
  float L = max(uDepth.w, 1e-6);
  float k = clamp(L / max(uFades.y + uFades.z, 1e-6), 0.0, 1.0) / L;
  vFades = vec4(clamp(k * uFades.x, 0.0, 1.0), clamp(k * uFades.y, 0.0, 1.0), clamp(1.0 - k * uFades.z, 0.0, 1.0), clamp(1.0 - k * uFades.w, 0.0, 1.0));
  vUv = aUv;
  vDepth = depth;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`

/**
 * CONTRAIL_FRAGMENT: 83b37c12. The base map at (frac(U) xf.x + xf.z, side xf.y + xf.w) on its
 * animated layer; rgb = base x COLOR x intensity; alpha = the head fade x COLOR.a x the tail fade x
 * base.a x the alpha map (red or alpha), through the black and white points, x the depth fade.
 */
const CONTRAIL_FRAGMENT = /* glsl */ `
uniform sampler2D uBase;
uniform sampler2D uAlpha;
uniform vec2 uLayers;
uniform vec4 uBaseXf;
uniform vec4 uAlphaXf;
uniform vec4 uFrames;
uniform vec4 uAnim;
uniform vec4 uLook;
uniform vec4 uDepth;
varying vec4 vColor;
varying vec4 vUv;
varying vec4 vFades;
varying float vDepth;
float layerOf(float fc, float index, float rate) {
  if (fc == 1.0 || fc <= 0.0) return 0.0;
  float t4 = rate * 60.0 * uAnim.w;
  float t = (fc * index - fract(t4) + t4) / fc;
  float f = fract(abs(t));
  return (t >= -t ? f : -f) * fc;
}
vec4 sheet(sampler2D t, float layers, vec2 uv, float layer) {
  float l = clamp(floor(layer + 0.5), 0.0, layers - 1.0);
  return texture2D(t, vec2(uv.x, (l + clamp(uv.y, 0.0, 1.0)) / layers));
}
float sstep(float h) { return h * h * (3.0 - 2.0 * h); }
void main() {
  if (vColor.a <= 0.0) discard;
  float zin = clamp((vDepth - uDepth.x) / max(uDepth.y - uDepth.x, 1e-6), 0.0, 1.0);
  float zout = clamp((uLook.z - vDepth) / max(uLook.w - uLook.z, 1e-6) + 1.0, 0.0, 1.0);
  float depthFade = sstep(zin) * sstep(zout);
  float u = fract(vUv.z);
  vec4 S = sheet(uBase, uLayers.x, vec2(u * uBaseXf.x + uBaseXf.z, vUv.y * uBaseXf.y + uBaseXf.w), layerOf(uFrames.x, uFrames.z, uAnim.x));
  vec4 M = sheet(uAlpha, uLayers.y, vec2(u * uAlphaXf.x + uAlphaXf.z, vUv.y * uAlphaXf.y + uAlphaXf.w), layerOf(uFrames.y, uFrames.w, uAnim.y));
  vec3 col = S.rgb * vColor.rgb * uLook.x;
  float t = vUv.w;
  float h = clamp((t - vFades.x) / max(vFades.y - vFades.x, 1e-6), 0.0, 1.0);
  float tl = clamp((vFades.z - t) / max(vFades.w - vFades.z, 1e-6) + 1.0, 0.0, 1.0);
  float a = sstep(h) * vColor.a * sstep(tl) * S.a * (uLook.y > 0.5 ? M.r : M.a);
  float b = uDepth.z, wp = uAnim.z;
  float mid = (b + wp) * 0.5;
  float r = a > mid ? 1.0 - clamp(wp - a, 0.0, 1.0) : clamp((a - b) / max(mid - b, 1e-6), 0.0, 1.0) * (1.0 - wp + mid);
  float outA = clamp(r * depthFade, 0.0, 1.0);
  if (outA <= 0.0) discard;
  gl_FragColor = vec4(max(col, 0.0), outA);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

function contrailUniforms(): Record<string, THREE.IUniform> {
  const v4 = () => ({ value: new THREE.Vector4() })
  return {
    uColor: v4(), uClamp: v4(), uFades: v4(), uDepth: v4(), uLook: v4(),
    uBase: { value: null }, uAlpha: { value: null }, uLayers: { value: new THREE.Vector2(1, 1) },
    uBaseXf: v4(), uAlphaXf: v4(), uFrames: v4(), uAnim: v4(),
  }
}

/** contrailKeeperMaterial: a strip material with every play's program key; its uniforms are never read. */
function contrailKeeperMaterial(): THREE.ShaderMaterial {
  return drawOnce(new THREE.ShaderMaterial({
    vertexShader: CONTRAIL_VERTEX, fragmentShader: CONTRAIL_FRAGMENT, uniforms: contrailUniforms(),
    transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
  }))
}

interface ContrailPlay {
  st: ContrailState | null
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  seen: boolean
}

/** Contrails draws the contrail-kind generators: each play simulated once a frame into its own strip mesh. */
/**
 * contrailAdvance steps contrail state `st` (a new one at world `pos` when null) to `now`: the
 * initial state and an update the first time, then the emission and the update.
 */
function contrailAdvance(m: ContrailMaterial, st: ContrailState | null, pos: THREE.Vector3, scale: THREE.Vector3, now: number, seed: number): ContrailState {
  if (!st) {
    st = {
      world: pos.clone(), k: Math.max(scale.x, scale.y, scale.z) || 1, time: now, age: 0, seed: seed >>> 0, chain: 0, sysRand: 0,
      segs: [], laid: 0, last: new THREE.Vector3(), total: 0, scale: 1, step: 0, width: 0, color: [1, 1, 1], alpha: 1, points: [0, 1],
    }
    const emitter = pos.clone().sub(st.world).divideScalar(st.k).applyQuaternion(GEN_HINV)
    contrailStart(m, st, emitter)
    contrailUpdate(m, st, emitter, 0)
    return st
  }
  const emitter = pos.clone().sub(st.world).divideScalar(st.k).applyQuaternion(GEN_HINV)
  const dt = Math.min(Math.max(now - st.time, 0), GEN_STEP_MAX)
  st.time = now
  contrailEmit(m, st, emitter, dt)
  contrailUpdate(m, st, emitter, dt)
  return st
}

export class Contrails {
  private readonly root: THREE.Object3D
  private files: EffectFiles | null = null
  private readonly plays = new Map<string, ContrailPlay>()
  /** Never drawn nor disposed: keeps the strips' one program alive between plays (as `Trails.keeper`). */
  readonly keeper: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private keeperCompiled = false

  constructor(root: THREE.Object3D) {
    this.root = root
    this.keeper = new THREE.Mesh(new THREE.BufferGeometry(), contrailKeeperMaterial())
    this.keeper.visible = false
    this.keeper.name = 'contrail-program-keeper'
    this.holdProgram()
  }

  private holdProgram(): void {
    if (!this.keeperCompiled) this.keeperCompiled = compileLate(this.keeper) !== null
  }

  setFiles(files: EffectFiles): void { this.files = files }

  /** prepare starts reading contrail gen's textures (at load, so the first play has them). */
  prepare(gen: ContrailEntry, files: EffectFiles): void {
    this.holdProgram()
    const tex = gen.contrail?.textures ?? {}
    for (const t of Object.values(tex)) if (t?.file) files.texture(t.file, t.srgb)
  }

  begin(): void { for (const p of this.plays.values()) p.seen = false }

  end(): void {
    for (const [k, p] of this.plays) {
      if (p.seen) continue
      p.mesh.removeFromParent()
      p.mesh.geometry.dispose()
      p.mesh.material.dispose()
      this.plays.delete(k)
    }
  }

  /** material is contrail gen's strip material, null without a base map or files. */
  private material(gen: ContrailEntry): THREE.ShaderMaterial | null {
    const m = gen.contrail
    const tex = m?.textures ?? {}
    if (!m || !tex.baseMap || !this.files) return null
    const alpha = tex.alphaMap ?? tex.baseMap
    const I = m.ints
    const xf = (k: string) => (m.floats[k] ? new THREE.Vector4(F(m, k, 0), F(m, k, 1), F(m, k, 2), F(m, k, 3)) : new THREE.Vector4(1, 1, 0, 0))
    const u = contrailUniforms()
    u.uClamp.value.set(F(m, 'min_screen_width'), F(m, 'max_screen_width'), F(m, 'fresnel_power'), F(m, 'fresnel_intensity'))
    u.uFades.value.set(F(m, 'head_fade_range', 0), F(m, 'head_fade_range', 1), F(m, 'tail_fade_range', 0), F(m, 'tail_fade_range', 1))
    u.uBase.value = this.files.texture(tex.baseMap.file, tex.baseMap.srgb)
    u.uAlpha.value = this.files.texture(alpha.file, alpha.srgb)
    u.uLayers.value.set(Math.max(1, tex.baseMap.layers), Math.max(1, alpha.layers))
    u.uBaseXf.value = xf('baseMap_texture_transform')
    u.uAlphaXf.value = xf('alphaMap_texture_transform')
    u.uFrames.value.set(I.baseMap_texture_frameCount | 0, I.alphaMap_texture_frameCount | 0, F(m, 'basemap_frameIndex'), F(m, 'alphamap_frameIndex'))
    u.uAnim.value.set(F(m, 'basemap_animrate'), F(m, 'alphamap_animrate'), 1, 0)
    u.uLook.value.set(F(m, 'intensity'), I.alphamap_use_red_channel ? 1 : 0, F(m, 'depth_fade_out_range', 0), F(m, 'depth_fade_out_range', 1))
    u.uDepth.value.set(F(m, 'depth_fade_in_range', 0), F(m, 'depth_fade_in_range', 1), 0, 1)
    // gen.blend is the same efgeAlphaBlendModes rank as every other generator kind's (lib_generators.go
    // sets Blend: g.AlphaBlend identically for particle, trail, beam, lit and contrail generators).
    const blendEntry = particleBlendOf(gen.blend)
    return drawOnce(new THREE.ShaderMaterial({
      vertexShader: CONTRAIL_VERTEX, fragmentShader: CONTRAIL_FRAGMENT, uniforms: u,
      transparent: true, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: blendEntry.equation,
      blendSrc: blendEntry.src, blendDst: blendEntry.dst,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    }))
  }

  /**
   * play runs contrail gen's play `key` with its emitter at `anchor` (a world frame) at `now` (the
   * effect's clock): the initial state the first frame, then the emission and the update each frame;
   * false when it cannot draw.
   */
  play(key: string, gen: ContrailEntry, anchor: THREE.Matrix4, now: number, seed: number, path: EmitterPath | null = null): boolean {
    const m = gen.contrail
    if (!m) return false
    let p = this.plays.get(key)
    if (!p) {
      const material = this.material(gen)
      if (!material) return false
      this.holdProgram()
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material)
      mesh.frustumCulled = false
      mesh.renderOrder = 10
      mesh.visible = false
      mesh.name = `contrail ${key}` // the play key names its effect (`pick` reports it)
      this.root.add(mesh)
      p = { st: null, mesh, seen: true }
      this.plays.set(key, p)
    }
    p.seen = true
    const pos = new THREE.Vector3(), rot = new THREE.Quaternion(), scale = new THREE.Vector3()
    let st: ContrailState | null = p.st
    const reset = !st || trailMustReset(st.time, now)
    if (reset && path) {
      // Re-simulated along the path from the play's start (EmitterPath), the anchor at `now` last.
      const ages = stripResim(now), at = new THREE.Matrix4()
      st = null
      for (let i = 0; i < ages.length; i++) {
        const last = i === ages.length - 1
        if (!last && !path(ages[i], at)) continue
        ;(last ? anchor : at).decompose(pos, rot, scale)
        st = contrailAdvance(m, st, pos, scale, ages[i], seed)
      }
      p.st = st
    } else {
      anchor.decompose(pos, rot, scale)
      st = p.st = contrailAdvance(m, reset ? null : st, pos, scale, now, seed)
    }
    if (!st) return true
    const u = p.mesh.material.uniforms
    if (!u.uBase.value?.image || !u.uAlpha.value?.image) { p.mesh.visible = false; return true }
    this.write(p, m, st)
    return true
  }

  /**
   * write fills play p's strip: two vertices a segment in index order (oldest first) and the
   * triangles between two drawn segments (a dead segment, or one whose direction to its neighbor is
   * zero, draws nothing: the vertex program's NaN).
   */
  private write(p: ContrailPlay, m: ContrailMaterial, st: ContrailState): void {
    const n = Math.min(st.segs.length, CONTRAIL_SEGMENTS_MAX)
    let g = p.mesh.geometry
    const cap = Math.max(2, Math.min(m.ints.max_count | 0, CONTRAIL_SEGMENTS_MAX))
    if (!g.getAttribute('aCenter') || g.getAttribute('aCenter').count < cap * 2) {
      g.dispose()
      g = new THREE.BufferGeometry()
      const attr = (name: string, size: number) => g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(cap * 2 * size), size).setUsage(THREE.DynamicDrawUsage))
      attr('aCenter', 3); attr('aDir', 3); attr('aSeg', 4); attr('aUv', 4)
      g.setAttribute('position', g.getAttribute('aCenter'))
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(cap * 6), 1).setUsage(THREE.DynamicDrawUsage))
      p.mesh.geometry = g
    }
    const center = g.getAttribute('aCenter') as THREE.BufferAttribute, dir = g.getAttribute('aDir') as THREE.BufferAttribute
    const seg = g.getAttribute('aSeg') as THREE.BufferAttribute, uv = g.getAttribute('aUv') as THREE.BufferAttribute
    const index = g.getIndex()!
    const w = new THREE.Vector3(), d = new THREE.Vector3()
    const drawn: boolean[] = []
    const basis = F(m, 'basis_system_length') * st.scale || 1
    for (let i = 0; i < n; i++) {
      const s = st.segs[i]
      const last = i === n - 1
      const other = st.segs[last ? i - 1 : i + 1]
      if (other) d.copy(other.pos).sub(s.pos).multiplyScalar(last ? -1 : 1).applyQuaternion(GEN_H)
      else d.set(0, 0, 0)
      drawn.push(s.age <= 1 && d.lengthSq() > 0)
      w.copy(s.pos).applyQuaternion(GEN_H).multiplyScalar(st.k).add(st.world)
      const t = 1 - (last ? 1 : (st.total > 0 ? st.step * i / st.total : 0))
      for (let side = 0; side < 2; side++) {
        const v = 2 * i + side
        center.setXYZ(v, w.x, w.y, w.z)
        dir.setXYZ(v, d.x, d.y, d.z)
        seg.setXYZW(v, s.width * st.k, s.rot, side, s.alpha)
        uv.setXYZW(v, 0, side, s.u / basis, t)
      }
    }
    let k = 0
    for (let i = 0; i + 1 < n; i++) {
      if (!drawn[i] || !drawn[i + 1]) continue
      const a = 2 * i
      index.array.set([a, a + 1, a + 2, a + 2, a + 1, a + 3], k)
      k += 6
    }
    // Count and visibility together: a contrail with no live segment is out of every pass — three
    // ran the material's full setup for the zero-length range otherwise.
    setDrawRangeCount(p.mesh, g, k)
    // Only the live front (2n vertices, k indices), and only what changed (markLive).
    for (const a of [center, dir, seg, uv]) markLive(a, 2 * n)
    markLive(index, k)
    const u = p.mesh.material.uniforms
    u.uColor.value.set(st.color[0], st.color[1], st.color[2], st.alpha)
    u.uDepth.value.z = st.points[0]
    u.uDepth.value.w = st.total * st.k
    u.uAnim.value.z = st.points[1]
    u.uAnim.value.w = st.age
    const fs = F(m, 'head_fade_range', 0)
    u.uFades.value.set(fs * st.scale * st.k, F(m, 'head_fade_range', 1) * st.scale * st.k, F(m, 'tail_fade_range', 0) * st.scale * st.k, F(m, 'tail_fade_range', 1) * st.scale * st.k)
    const dk = st.scale * st.k
    u.uDepth.value.x = F(m, 'depth_fade_in_range', 0) * dk
    u.uDepth.value.y = F(m, 'depth_fade_in_range', 1) * dk
    u.uLook.value.z = F(m, 'depth_fade_out_range', 0) * dk
    u.uLook.value.w = F(m, 'depth_fade_out_range', 1) * dk
  }

  dispose(): void {
    this.keeper.geometry.dispose(); this.keeper.material.dispose()
    for (const p of this.plays.values()) { p.mesh.removeFromParent(); p.mesh.geometry.dispose(); p.mesh.material.dispose() }
    this.plays.clear()
  }
}
