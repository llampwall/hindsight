// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * genGpuPool3d.ts — ONE GPU GENERATOR'S RUNTIME: its state targets, its play table, its pass and its draw.
 *
 * docs/design/particles-gpu-lifecycle.md 1.5, 3.2. Made at load (GeneratorPools.prepare), never at a
 * play. The state is two MRT render targets (GEN_STATE_COUNT attachments, `cap` slots wide, `rows`
 * plays high), ping-ponged by ONE pass per frame (genGpuStep3d genStepFragment) for every play of the
 * generator; the play table is a DataTexture whose changed rows are uploaded as a sub-image region.
 * The draw is the generator's quad instanced cap x (highest live row + 1) times, its vertex program
 * reading the state by gl_InstanceID (no instance attributes); dead and unborn slots are culled there.
 *
 * Per frame the CPU sets uniforms and, per play, writes its row at start and when its inputs move
 * (the anchor, the team, the camera input past a step): never a particle. The pass runs in the draw's
 * first onBeforeRender of a frame (the renderer is known only there), once a frame whatever the number
 * of draws (a no-bloom generator is drawn twice). The warm-up's draw of the mesh (warmDrawn) builds and
 * runs the pass into its real targets and links the draw.
 *
 * A generator's looping plays go to a second pool of their own (`loop`, made at load beside the first
 * by a GeneratorPools that plays loops): emission a closed form of any age (LoopEmission), rows that end
 * only when not drawn, a seek stepping each slot over its occupant's life (genGpuLoopReasons: only
 * loops whose slot chain never binds). Plays it does not take (GeneratorPools keeps them on the CPU
 * pool): loops of a generator genGpuLoopReasons refuses, and every play when the renderer lacks
 * EXT_color_buffer_float or GEN_STATE_COUNT draw buffers (`failed`). A pass or draw program that did
 * not link keeps its plays here and draws nothing (`linkFailed`): reported loudly, never handed to the CPU.
 */
import * as THREE from 'three'
import { setGeometryInstanceCount } from './instanceCount3d'
import { GEN_FRAGMENT, GEN_H, GEN_STEP_MAX, genCameraInput, type GeneratorEntry, type GenPlayOptions } from './particleGenerators3d'
import { GPU_UPDATE_VERTEX, packGenerator } from './particleGpuUpdate3d'
import { GEN_STATE_COUNT, genStepFragment, GenGpuSchedule, GEN_RESIM_GAP, PLAY_TEXELS, GEN_EMIT_DISPATCH, GEN_GPU_LINK_FAILURES_MAX, capBinds, emissionOf, emissionTable, seekSteps, splitTime, genGpuStats, writePlayRow, type PlayRow } from './genGpuStep3d'

const flt = (gen: GeneratorEntry, k: string, i = 0) => gen.particles.floats?.[k]?.[i] ?? 0
const ints = (gen: GeneratorEntry, k: string) => gen.particles.ints?.[k] ?? 0
const sat = (v: number) => Math.min(1, Math.max(0, v))

/** Rows (concurrent plays) a GPU generator starts with; it doubles when a play finds none free. */
export const GEN_GPU_ROWS = 16
/** The most rows it grows to; only past this does a play evict the oldest (genGpuStats.evicted). */
export const GEN_GPU_MAX_ROWS = 1024
/** The widest row (slots) the GPU path takes; a generator whose max_count is above it stays on the CPU. */
export const GEN_GPU_MAX_CAP = 4096

/**
 * GEN_GPU_VERTEX: GEN_VERTEX's basis, fades and outputs, its inputs read from the state textures by
 * gl_InstanceID: slot = id mod cap, row = id / cap. Row texels 4 and 5: the play's world point and
 * scale; its tint and the color override mode t74 (GeneratorPools.write's per-play values).
 */
export const GEN_GPU_VERTEX = /* glsl */ `
precision highp sampler2D;
uniform sampler2D uSPosAge;
uniform sampler2D uSVelRot;
uniform sampler2D uSLookA;
uniform sampler2D uSLookB;
uniform sampler2D uSSpB;
uniform sampler2D uSPlays;
uniform int uSCap;
uniform float uSToI;
uniform float uSToF;
uniform mat3 uGenH;
uniform float uSLocal;     // localSpaceSimulation: the state is the emitter-frame offset
uniform float uSBillLocal; // billboardInLocalSpace: the velocity turned by the emitter
uniform int uBillboard;
uniform vec4 uFade;
uniform vec2 uFadeFar;
varying vec4 vColor;
varying vec4 vC1;
varying vec2 vT3;
varying float vAge;
float satDiv(float n, float d) {
  if (d == 0.0) return n > 0.0 ? 1.0 : 0.0;
  return clamp(n / d, 0.0, 1.0);
}
vec3 qrot(vec4 q, vec3 v) { vec3 t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
vec2 unpack2(float v) { float hi = floor(v / 256.0); return vec2(hi / 255.0, (v - hi * 256.0) / 255.0); }
void main() {
  ivec2 ij = ivec2(gl_InstanceID % uSCap, gl_InstanceID / uSCap);
  vec4 pa = texelFetch(uSPosAge, ij, 0);
  vec4 r0 = texelFetch(uSPlays, ivec2(0, ij.y), 0);
  vec4 r3 = texelFetch(uSPlays, ivec2(3, ij.y), 0);
  vec4 r6 = texelFetch(uSPlays, ivec2(6, ij.y), 0); // PLAY_TIME_TEXEL (a literal: this module loads inside an import cycle)
  // The play's age from split film times (integer seconds exact, fractions precise).
  float playAge = (uSToI - r6.x) + (uSToF - r6.y);
  vC1 = vec4(0.0); vT3 = vec2(0.0); vAge = 0.0; vColor = vec4(0.0);
  if (r3.z < 0.5 || playAge < 0.0 || !(pa.w >= 0.0 && pa.w <= 1.0)) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec4 vr = texelFetch(uSVelRot, ij, 0);
  vec4 la = texelFetch(uSLookA, ij, 0);
  vec4 lb = texelFetch(uSLookB, ij, 0);
  vec4 sb = texelFetch(uSSpB, ij, 0);
  vec4 r4 = texelFetch(uSPlays, ivec2(4, ij.y), 0);
  vec4 r5 = texelFetch(uSPlays, ivec2(5, ij.y), 0);
  vec4 r0e = texelFetch(uSPlays, ivec2(0, ij.y), 0);
  vec4 r1 = texelFetch(uSPlays, ivec2(1, ij.y), 0);
  // The play's CURRENT emitter (its row, rewritten when the anchor moves) places a local-space particle.
  vec3 pf = uSLocal > 0.5 ? qrot(r1, pa.xyz) + r0e.xyz : pa.xyz;
  vec3 center = uGenH * pf * r4.w + r4.xyz;
  vec3 vel = uGenH * (uSBillLocal > 0.5 ? qrot(r1, vr.xyz) : vr.xyz);
  vec4 shape = vec4(sb.z * r4.w, lb.x, lb.y, vr.w);
  vec4 c = vec4(unpack2(la.x), unpack2(la.y));
  float t74 = r5.w;
  vec4 color = vec4((t74 * (1.0 - c.rgb) + c.rgb) * r5.rgb, t74 * (1.0 - c.a) + c.a);
  float t5 = position.x;
  float t1 = position.y;
  vec3 d = normalize(center - cameraPosition);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 A = right;
  vec3 B = up;
  if (uBillboard == 1) {
    vec3 h = abs(d.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    A = normalize(cross(d, h));
    B = normalize(cross(A, d));
  } else if (uBillboard == 2 || uBillboard == 3) {
    vec3 v = vel / max(length(vel), 1e-6);
    vec3 cr = cross(v, d);
    A = v;
    B = cr;
    if (uBillboard == 3) { A = mix(v, cr, d.y); B = mix(cr, v, d.y); }
  }
  float a = (t5 - 0.5) * shape.y;
  float b = (0.5 - t1) * shape.z;
  float cs = cos(shape.w), sn = sin(shape.w);
  float p = (a * cs - b * sn) * shape.x;
  float q = (b * cs + a * sn) * shape.x;
  vec3 pos = center + p * A + q * B;
  float dist = distance(center, cameraPosition) / r4.w;
  float n = satDiv(dist - uFade.x, uFade.y - uFade.x);
  float f = satDiv(dist - uFadeFar.x, uFadeFar.y - uFadeFar.x);
  float nf = n * n * (3.0 - 2.0 * n) * (1.0 - uFade.z) + uFade.z;
  float ff = f * f * (3.0 - 2.0 * f) * (uFade.w - 1.0) + 1.0;
  vColor = vec4(color.rgb, color.a * nf * ff);
  vC1 = vec4(t5, t1, sb.y, la.z);
  vT3 = vec2(la.w, lb.z);
  vAge = playAge;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}`

/** A full-screen triangle (the pass covers every texel of its target). */
function fullScreen(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
  return g
}

/** The pass's depth when none is bound: one texel at the far plane (every test misses), shared. */
let NO_DEPTH: THREE.DataTexture | null = null
const noDepth = () => (NO_DEPTH ??= floatTexture(new Float32Array([1, 1, 1, 1]), 1, 1))

/** genCollide's grace: the normalized age before which a particle does not collide (collisionTimeDelay / lifetime, when the delay is over 0.01). */
function colGrace(gen: GeneratorEntry): number {
  const delay = flt(gen, 'collisionTimeDelay'), life = flt(gen, 'lifetime')
  return delay > 0.01 && life > 0 ? delay / life : 0
}

const floatTexture = (data: Float32Array<ArrayBuffer>, w: number, h: number) => {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType)
  t.minFilter = t.magFilter = THREE.NearestFilter
  t.generateMipmaps = false
  t.needsUpdate = true
  return t
}

/**
 * uploadTableRows: rows [r0, r1) of a float RGBA table texture, as one texSubImage2D on its GL texture.
 * three's copyTextureToTexture region path (r170) reads five pixel-store values back with
 * gl.getParameter to restore them, and each read waits for the GPU's whole queue (60 to 360 ms
 * frames in a playback profile). Nothing is read here: the rows go by source offset (full width, so
 * no skips), the texture is bound through three's state on unit 0 and unbound after, as three's copy
 * does, and the pixel store is set to known values: flip, premultiply and alignment from the texture
 * (three sets those on every upload), row length and skips 0 (three's defaults; it changes them only
 * inside that copy, which restores them, so they are 0 here and stay 0 after the call). A texture
 * three has not uploaded at its current version is uploaded whole by initTexture instead, and any
 * other format keeps three's copy.
 */
export function uploadTableRows(
  r: THREE.WebGLRenderer, t: THREE.DataTexture, r0: number, r1: number, region: THREE.Box2, at: THREE.Vector2,
): void {
  if (t.format !== THREE.RGBAFormat || t.type !== THREE.FloatType || !(t.image.data instanceof Float32Array)) {
    r.copyTextureToTexture(t, t, region, at)
    return
  }
  const props = r.properties.get(t) as { __webglTexture?: WebGLTexture; __version?: number }
  if (!props.__webglTexture || props.__version !== t.version) {
    r.initTexture(t) // the whole table, dirty rows included
    return
  }
  const gl = r.getContext() as WebGL2RenderingContext
  const w = t.image.width
  r.state.activeTexture(gl.TEXTURE0)
  r.state.bindTexture(gl.TEXTURE_2D, props.__webglTexture)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, t.flipY)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, t.premultiplyAlpha)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, t.unpackAlignment)
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0)
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r0, w, r1 - r0, gl.RGBA, gl.FLOAT, t.image.data, r0 * w * 4)
  r.state.unbindTexture()
}

// Made at first use: particleGenerators3d imports this module, so GEN_H is not set while it loads.
let GEN_H3: THREE.Matrix3 | null = null
let GEN_HINV: THREE.Quaternion | null = null
const genH3 = () => (GEN_H3 ??= new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(GEN_H)))
const genHInv = () => (GEN_HINV ??= GEN_H.clone().invert())
const POS = new THREE.Vector3(), ROT = new THREE.Quaternion(), SCL = new THREE.Vector3(), Q = new THREE.Quaternion(), O = new THREE.Vector3()

interface RowInfo { key: string; row: PlayRow; world: THREE.Vector3; k: number; tint: number[]; t74: number }

/** three's program wrapper on a material's properties (three 0.170: `currentProgram.program`, `isReady()`). */
type ProgramOf = { currentProgram?: { program: WebGLProgram; isReady(): boolean } }

/** The live pools, for the on-demand listing (`window.__it3dGenGpuPools()`, never per frame). */
const livePools = new Set<GenGpuPool>()

/** One pool as `window.__it3dGenGpuPools()` lists it (CPU-side values only: no readback). */
export interface GenGpuPoolInfo { name: string; loop: boolean; collides: boolean; failed: boolean; linkFailed: boolean; rows: number; instances: number; passes: number; collidePasses: number; linked: string }

declare global {
  interface Window {
    /** Every live GPU generator pool: its plays (rows), the draw's instance count this frame, its passes and link state. */
    __it3dGenGpuPools?: () => GenGpuPoolInfo[]
  }
}
try {
  window.__it3dGenGpuPools = () => [...livePools].map((p) => p.describe())
  // The counters and link failures are readable from the first pool on (theater.mjs state reads them).
  ;(window as { __it3dGenGpu?: typeof genGpuStats }).__it3dGenGpu = genGpuStats
} catch { /* no window (tests) */ }

/** A play's call this frame (resolved in `end`, when the frame's clock is known). */
interface Call { key: string; anchor: THREE.Matrix4; age: number; seed: number; scaleA: number; scaleB: number; opts: GenPlayOptions }

export class GenGpuPool {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
  readonly schedule: GenGpuSchedule
  /** The renderer cannot run it (no float color buffers or too few draw buffers): every play goes to the CPU pool. */
  failed = false
  private readonly gen: GeneratorEntry
  /** This pool takes a generator's LOOPING plays (window Infinity, LoopEmission); a generator has one pool of each kind. */
  readonly loop: boolean
  private readonly cap: number
  private rows = GEN_GPU_ROWS
  private rts: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]
  private cur = 0
  private table: THREE.DataTexture
  /** The table texture was just made (at a growth): uploaded whole on its first bind, no region copy. */
  private tableFresh = false
  /** The state target a growth replaced: the next pass reads it (then it is disposed). */
  private carry: THREE.WebGLRenderTarget | null = null
  /** Passes actually run (a row written since is fresh: its play table time texel holds runCount + 1). */
  private runCount = 0
  /** The film time the last run pass stepped to (NaN: none yet). */
  private lastRunTo = Number.NaN
  /** The oldest age a fresh row has since the last run pass (the step loop's bound covers it). */
  private freshAge = 0
  private readonly genData: THREE.DataTexture
  private readonly pass: THREE.RawShaderMaterial
  private readonly passScene = new THREE.Scene()
  private readonly passCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly byKey = new Map<string, number>()
  private readonly info: Array<RowInfo | null>
  private calls: Call[] = []
  private pending: { from: number; to: number; reset: boolean; maxSteps: number } | null = null
  private uploaded = false
  private readonly region = new THREE.Box2(new THREE.Vector2(), new THREE.Vector2())
  private readonly at = new THREE.Vector2()
  /** The film clock of the last frame (seconds of the frame clock, see `end`). */
  private clock = Number.NaN

  constructor(gen: GeneratorEntry, base: THREE.ShaderMaterial, quad: THREE.BufferGeometry, loop = false) {
    this.gen = gen
    this.loop = loop
    this.schedule = new GenGpuSchedule(gen, this.rows, loop)
    this.cap = this.schedule.cap
    this.info = new Array(this.rows).fill(null)
    this.rts = [this.target(), this.target()]
    this.schedule.onFull = () => this.grow()
    this.table = floatTexture(this.schedule.table as Float32Array<ArrayBuffer>, PLAY_TEXELS, this.rows)
    const packed = packGenerator(gen.particles)
    // The function records, the color table, then the property records (2 texels a slot) at propBase.
    const propBase = packed.texels
    // Then the emission table (one dispatch a texel, its count in .x): births a closed form of age.
    const emitBase = propBase + packed.props.length / 4
    const table = emissionTable(emissionOf(gen.particles), this.windowOf())
    const le = emissionOf(gen.particles, loop).loop
    const data = new Float32Array((emitBase + table.length) * 4)
    data.set(packed.data)
    data.set(packed.props, propBase * 4)
    for (let k = 0; k < table.length; k++) data[(emitBase + k) * 4] = table[k]
    this.genData = floatTexture(data, data.length / 4, 1)
    const v4 = (a: ArrayLike<number>) => new THREE.Vector4().fromArray(a as number[])
    const e = emissionOf(gen.particles, loop)
    const life = flt(gen, 'lifetime')
    this.pass = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: GPU_UPDATE_VERTEX,
      fragmentShader: genStepFragment(),
      uniforms: {
        uPosAge: { value: null }, uVelRot: { value: null }, uLookA: { value: null }, uLookB: { value: null }, uSpA: { value: null }, uSpB: { value: null },
        uPlays: { value: this.table }, uLocal: { value: ints(gen, 'localSpaceSimulation') ? 1 : 0 }, uFromI: { value: 0 }, uFromF: { value: 0 }, uPassNo: { value: 0 }, uToI: { value: 0 }, uToF: { value: 0 }, uReset: { value: true }, uMaxSteps: { value: 0 },
        uStepMax: { value: GEN_STEP_MAX }, uCap: { value: this.cap }, uEmit: { value: new THREE.Vector4(e.initial, le?.n ?? 0, capBinds(e, this.windowOf()) ? 1 : 0, le?.d ?? 0) },
        uEmitBase: { value: emitBase }, uEmitLast: { value: table.length - 1 }, uEmitBits: { value: Math.ceil(Math.log2(table.length + 1)) + 1 }, uDispatch: { value: GEN_EMIT_DISPATCH },
        uSpawnA: { value: new THREE.Vector4(life, Math.min(Math.max(flt(gen, 'lifetimeVariance'), 0), life), flt(gen, 'particleRotationRate', 0), flt(gen, 'particleRotationRate', 1)) },
        uSpawnB: { value: new THREE.Vector4(flt(gen, 'initialVelocity', 0), flt(gen, 'initialVelocity', 1), flt(gen, 'initialVelocity', 2), ints(gen, 'useEmissionVelocity') ? 1 : 0) },
        uSpawnC: { value: new THREE.Vector4(flt(gen, 'initialVelocityVariance', 0), flt(gen, 'initialVelocityVariance', 1), flt(gen, 'initialVelocityVariance', 2), flt(gen, 'initialSizeVariance')) },
        uSpawnD: { value: new THREE.Vector4(flt(gen, 'emitterScaleFactor', 0), flt(gen, 'emitterScaleFactor', 1), flt(gen, 'emitterScaleFactor', 2), flt(gen, 'emitterAngularSpread')) },
        uSpawnE: { value: new THREE.Vector4(ints(gen, 'emitterShape') | 0, ints(gen, 'emitInsideShape') ? 1 : 0, flt(gen, 'initialSize'), 0) },
        uGen: { value: this.genData }, uFnCount: { value: packed.fnCount }, uColorBase: { value: packed.colorBase }, uColorCount: { value: packed.colorCount },
        uPropBase: { value: propBase }, uFour: { value: 4 }, uTwo: { value: 2 }, uColor: { value: v4(packed.color) }, uForces: { value: v4(packed.forces) }, uFlags: { value: v4(packed.flags) },
        uAir: { value: v4(packed.air) },
        // Collision on the frame's depth (bound per pass in runPass; off while no depth is bound).
        uDepth: { value: noDepth() }, uViewProj: { value: new THREE.Matrix4() }, uInvViewProj: { value: new THREE.Matrix4() },
        uEye: { value: new THREE.Vector3() }, uDepthTexel: { value: new THREE.Vector2(1, 1) }, uGenHm: { value: genH3() },
        uCol: { value: new THREE.Vector4(0, Math.max(0, flt(gen, 'collisionRadius')), colGrace(gen), ints(gen, 'collisionBounceLimit') | 0) },
        uCol2: { value: new THREE.Vector4(ints(gen, 'collisionBehavior') | 0, flt(gen, 'collisionOffset'), flt(gen, 'collisionBounce'), flt(gen, 'collisionBounceForward')) },
        uColKill: { value: ints(gen, 'killInstanceWhenStopped') ? 1 : 0 },
      },
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    })
    const passMesh = new THREE.Mesh(fullScreen(), this.pass)
    passMesh.frustumCulled = false
    this.passScene.add(passMesh)
    // The draw: the CPU pool's material (fragment, blending, textures) with the state-reading vertex.
    const material = base.clone()
    material.vertexShader = GEN_GPU_VERTEX
    material.fragmentShader = GEN_FRAGMENT
    material.uniforms = {
      ...base.uniforms,
      uSPosAge: { value: null }, uSVelRot: { value: null }, uSLookA: { value: null }, uSLookB: { value: null }, uSSpB: { value: null },
      uSPlays: { value: this.table }, uSCap: { value: this.cap }, uSLocal: { value: ints(gen, 'localSpaceSimulation') ? 1 : 0 }, uSBillLocal: { value: ints(gen, 'billboardInLocalSpace') ? 1 : 0 }, uSToI: { value: 0 }, uSToF: { value: 0 }, uGenH: { value: genH3() },
    }
    material.onBeforeRender = base.onBeforeRender
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', quad.getAttribute('position'))
    g.setIndex(quad.index)
    g.instanceCount = 0
    this.mesh = new THREE.Mesh(g, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 10
    this.mesh.visible = false
    this.mesh.castShadow = this.mesh.receiveShadow = false
    this.bindState()
    // The pass runs in the draw's first render of a frame: the renderer is known only there. The
    // warm-up's draw of this mesh is its first: the pass is built and run into its real targets.
    this.mesh.onBeforeRender = (renderer, _scene, camera) => this.runPass(renderer, camera)
    this.collides = !!ints(gen, 'enablePhysicsCollision') && !ints(gen, 'localSpaceSimulation')
    livePools.add(this)
  }

  /** genCollide's gates fixed per generator: enablePhysicsCollision and not localSpaceSimulation. */
  private readonly collides: boolean
  /** Passes of this pool that had the scene depth bound (collision on). */
  private collideRuns = 0
  /** The pass's and the draw's link status, read once each (null: not read yet). */
  private passLinked: boolean | null = null
  private drawLinked: boolean | null = null

  /** describe: this pool for `window.__it3dGenGpuPools()` (CPU-side values). */
  describe(): GenGpuPoolInfo {
    let rows = 0
    for (const i of this.info) if (i) rows++
    const link = (v: boolean | null) => (v === null ? '?' : v ? 'ok' : 'FAILED')
    return {
      name: this.mesh.name, loop: this.loop, collides: this.collides, failed: this.failed, linkFailed: this.linkFailed, rows,
      instances: this.mesh.visible ? this.mesh.geometry.instanceCount : 0, passes: this.runCount, collidePasses: this.collideRuns,
      linked: `pass ${link(this.passLinked)}, draw ${link(this.drawLinked)}`,
    }
  }

  /** The pass or the draw program did not link: the pool keeps its plays and draws nothing (a bug to fix). */
  get linkFailed(): boolean {
    return this.passLinked === false || this.drawLinked === false
  }

  /**
   * checkLink reads the pass's and the draw's LINK_STATUS once each, only after three's `isReady`
   * (KHR_parallel_shader_compile's completion status) says the link finished, so it never waits on
   * the driver. A program that did not link draws nothing and no shipped build logs it (three's
   * shader check is off outside dev, sessionRenderer3d), so the failure is made loud here: a
   * console.error with the driver's info log, the genGpuStats counter and a `linkFailures` record
   * (theater.mjs state: GPU GENERATOR LINK FAILED; readycheck fails on it). The plays stay on this
   * pool: the particle simulation is on the GPU and a failed link is fixed, never routed to the CPU.
   */
  private checkLink(r: THREE.WebGLRenderer): void {
    const gl = r.getContext()
    const props = (r as Partial<THREE.WebGLRenderer>).properties
    if (!props || typeof gl?.getProgramParameter !== 'function') return
    const read = (m: THREE.Material, program: 'pass' | 'draw'): boolean | null => {
      const p = (props.get(m) as ProgramOf).currentProgram
      if (!p || !p.isReady()) return null
      const ok = !!gl.getProgramParameter(p.program, gl.LINK_STATUS)
      if (!ok) {
        const log = String(gl.getProgramInfoLog(p.program) ?? '').trim()
        console.error(`[genGpu] ${this.mesh.name}: the ${program} program did not link; this pool draws nothing.\n${log}`)
        let matchId: string | null = null
        try { matchId = window.__it3dState?.matchId ?? null } catch { /* no window */ }
        if (genGpuStats.linkFailures.length < GEN_GPU_LINK_FAILURES_MAX) genGpuStats.linkFailures.push({ pool: this.mesh.name, program, log, matchId })
      }
      return ok
    }
    if (this.passLinked === null) {
      this.passLinked = read(this.pass, 'pass')
      if (this.passLinked === false) genGpuStats.passLinkFailed++
    }
    if (this.drawLinked === null) {
      this.drawLinked = read(this.mesh.material, 'draw')
      if (this.drawLinked === false) genGpuStats.drawLinkFailed++
    }
    if (this.linkFailed) this.mesh.visible = false
  }

  /**
   * bindDepth points the pass's collision at the scene depth of the target the draw renders into (the
   * composer's buffer, its depth this frame's scene) and this camera; no depth there: collision off.
   */
  private bindDepth(target: THREE.WebGLRenderTarget | null, camera: THREE.Camera | undefined): void {
    const u = this.pass.uniforms
    const depth = this.collides && camera ? target?.depthTexture ?? null : null
    u.uCol.value.x = depth ? 1 : 0
    if (!depth || !camera) { u.uDepth.value = noDepth(); return }
    u.uDepth.value = depth
    u.uDepthTexel.value.set(1 / Math.max(1, target!.width), 1 / Math.max(1, target!.height))
    u.uViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    u.uInvViewProj.value.copy(u.uViewProj.value).invert()
    u.uEye.value.setFromMatrixPosition(camera.matrixWorld)
    genGpuStats.collidePasses++
    this.collideRuns++
  }

  /** play records play `key` for this frame (looping plays in a loop pool only); resolved in `end`. True while it can show. */
  play(key: string, anchor: THREE.Matrix4, age: number, seed: number, scaleA: number, scaleB: number, opts: GenPlayOptions): boolean {
    this.calls.push({ key, anchor, age, seed, scaleA, scaleB, opts })
    return age < this.schedule.playSeconds
  }

  private target(): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(this.cap, this.rows, {
      count: GEN_STATE_COUNT, type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
    })
  }

  /**
   * grow doubles the rows (up to GEN_GPU_MAX_ROWS): new state targets and a new play table of the new
   * height, the same programs (their sizes are uniforms and texture sizes, not defines). Nothing is
   * re-simulated: the frame's one pass reads the OLD state target (carry, kept until that pass) and
   * writes the new, taller one, the rows past the old height inactive or fresh. Rare: the rows settle
   * at the film's most concurrent plays.
   */
  private grow(): boolean {
    if (this.rows >= GEN_GPU_MAX_ROWS) return false
    const rows = Math.min(GEN_GPU_MAX_ROWS, this.rows * 2)
    this.schedule.grow(rows)
    this.rows = rows
    const old = this.info.length
    this.info.length = rows
    this.info.fill(null, old)
    // The current state carries into the next pass; a second growth before it keeps the first carry.
    if (this.carry) for (const rt of this.rts) rt.dispose()
    else { this.carry = this.rts[this.cur]; this.rts[1 - this.cur].dispose() }
    this.rts = [this.target(), this.target()]
    this.cur = 0
    this.table.dispose()
    this.table = floatTexture(this.schedule.table as Float32Array<ArrayBuffer>, PLAY_TEXELS, rows)
    this.pass.uniforms.uPlays.value = this.table
    this.mesh.material.uniforms.uSPlays.value = this.table
    this.tableFresh = true
    this.bindState()
    genGpuStats.grown++
    return true
  }


  /**
   * end resolves the frame: the frame clock from a play it knows (start + age), rows for new plays and
   * plays whose inputs moved, frees for plays not seen, and the pass's uniforms. Per play, never per
   * particle.
   */
  end(): void {
    // Nothing plays and nothing did last frame: most pools, most of the time. No row to free or write, the
    // clock and its uniforms stay (0 before the first play), and the rest below comes to these two lines.
    if (this.calls.length === 0 && this.byKey.size === 0) {
      if (!Number.isFinite(this.clock)) this.clock = 0
      this.pending = null
      setGeometryInstanceCount(this.mesh, 0, !this.failed && !this.linkFailed)
      return
    }
    const calls = this.calls
    this.calls = []
    // The frame clock: what most known plays agree on (start + age). One play whose key now names
    // another event cannot move it; after a seek every known play moves together.
    let t = this.voteClock(calls)
    if (!Number.isFinite(t)) t = Number.isFinite(this.clock) ? this.clock : (calls[0]?.age ?? 0)
    const written = this.runCount + 1
    // Plays not drawn this frame (or past their end) free their rows first, so a seek's new plays
    // take the rows its old ones leave instead of growing.
    const seen = new Set<string>()
    for (const c of calls) if (c.age < this.schedule.playSeconds) seen.add(c.key)
    for (const [key, r] of this.byKey) {
      if (seen.has(key)) continue
      this.byKey.delete(key)
      this.info[r] = null
      this.schedule.release(r)
    }
    let fresh = 0
    for (const c of calls) {
      // A play past its end shows nothing: no row.
      if (c.age >= this.schedule.playSeconds) continue
      c.anchor.decompose(POS, ROT, SCL)
      const k = Math.max(SCL.x, SCL.y, SCL.z) || 1
      let r = this.byKey.get(c.key)
      const known = r !== undefined ? this.info[r]! : null
      // A key seen again at an age that does not follow its start restarted: a fresh row.
      const restarted = !!known && Math.abs(known.row.start + c.age - t) > 1e-3
      const world = known && !restarted ? known.world : POS.clone()
      const kk = known && !restarted ? known.k : k
      O.copy(POS).sub(world).divideScalar(kk).applyQuaternion(genHInv())
      Q.copy(genHInv()).multiply(ROT).multiply(GEN_H)
      const cam = c.opts.cameraDistance === undefined ? 0 : genCameraInput(this.gen.particles, c.opts.cameraDistance / kk)
      const tint = this.tintOf(c.opts.team ?? null)
      const row: PlayRow = {
        origin: [O.x, O.y, O.z], q: [Q.x, Q.y, Q.z, Q.w], seed: c.seed >>> 0 || 1, ageScale: 1, scaleA: c.scaleA, scaleB: c.scaleB,
        cam, window: this.windowOf(), start: t - c.age, written: known && !restarted ? known.row.written : written,
      }
      if (known && restarted) {
        // The same key at another start (a seek, or the key reused): its own row, re-simulated in place.
        this.info[r!] = { key: c.key, row, world, k: kk, tint, t74: this.t74() }
        this.schedule.restart(r!, row)
        this.writeDraw(r!)
        fresh = Math.max(fresh, c.age)
      } else if (!known) {
        r = this.schedule.startPlay(row)
        const old = this.info[r]
        if (old && old.key !== c.key) this.byKey.delete(old.key)
        this.byKey.set(c.key, r)
        this.info[r] = { key: c.key, row, world, k: kk, tint, t74: this.t74() }
        this.writeDraw(r)
        fresh = Math.max(fresh, c.age)
      } else if (this.moved(known, row, tint)) {
        // Its inputs moved (the anchor, the team, the camera input): its row only, not fresh.
        known.row = row
        known.tint = tint
        writePlayRow(this.schedule.table, r!, row)
        this.writeDraw(r!)
        this.schedule.rowWrites++
        this.schedule.dirty.add(r!)
      }
    }
    this.clock = t
    let top = -1
    for (let r = 0; r < this.rows; r++) if (this.info[r]) top = r
    this.freshAge = Math.max(this.freshAge, fresh)
    this.pending = top >= 0 ? this.schedule.frame(t, fresh) : null
    // Count and visibility together: an empty pool is out of every pass (its program's full setup
    // per pass per frame otherwise); a failed link keeps it hidden whatever its count.
    setGeometryInstanceCount(this.mesh, top >= 0 ? this.cap * (top + 1) : 0, !this.failed && !this.linkFailed)
    const [ti, tf] = splitTime(Number.isFinite(t) ? t : 0)
    this.mesh.material.uniforms.uSToI.value = ti
    this.mesh.material.uniforms.uSToF.value = tf
  }

  /** voteClock: the start + age most known plays of this frame agree on (within 1 ms); NaN when none is known. */
  private voteClock(calls: Call[]): number {
    const ts: number[] = []
    for (const c of calls) {
      const r = this.byKey.get(c.key)
      if (r !== undefined) ts.push(this.info[r]!.row.start + c.age)
    }
    if (!ts.length) return Number.NaN
    ts.sort((a, b) => a - b)
    let best = ts[0], bestN = 0
    for (let i = 0, j = 0; i < ts.length; i++) {
      while (ts[i] - ts[j] > 1e-3) j++
      if (i - j + 1 > bestN) { bestN = i - j + 1; best = ts[i] }
    }
    return best
  }

  private windowOf(): number {
    if (this.loop) return Infinity
    const w = this.gen.duration?.[1] > 0 ? this.gen.duration[1] : this.gen.maxLifetime || 0
    return w
  }

  private t74(): number {
    return sat(ints(this.gen, 'tintInsteadOfReplace') ? 0 : ints(this.gen, 'particleColorOverrideMode') | 0)
  }

  /** GeneratorPools.write's tint (the override slots' colors, the team slot the play's team). */
  private tintOf(team: THREE.Color | null): number[] {
    const t76 = sat(ints(this.gen, 'tintInsteadOfReplace') ? 0 : ints(this.gen, 'tintColorOverrideMode') | 0)
    const cm = ints(this.gen, 'particleColorOverrideMode') | 0
    const tm = ints(this.gen, 'tintColorOverrideMode') | 0
    const slot = (mode: number, a: number) => (mode === 3 && team ? [team.r, team.g, team.b][a] : 1)
    return [0, 1, 2].map((a) => ((1 - flt(this.gen, 'particleTint', a)) * t76 + flt(this.gen, 'particleTint', a)) * slot(tm, a) * slot(cm, a))
  }

  private moved(known: RowInfo, row: PlayRow, tint: number[]): boolean {
    const a = known.row
    const d = (x: number, y: number) => Math.abs(x - y) > 1e-4
    return a.origin.some((v, i) => d(v, row.origin[i])) || a.q.some((v, i) => d(v, row.q[i])) || Math.abs(a.cam - row.cam) > 0.01 ||
      known.tint.some((v, i) => d(v, tint[i]))
  }

  private writeDraw(r: number): void {
    const i = this.info[r]
    if (!i) return
    const o = (r * PLAY_TEXELS + 4) * 4
    this.schedule.table.set([i.world.x, i.world.y, i.world.z, i.k, i.tint[0], i.tint[1], i.tint[2], i.t74], o)
  }

  private bindState(): void {
    const src = this.rts[this.cur]
    const u = this.mesh.material.uniforms
    u.uSPosAge.value = src.textures[0]
    u.uSVelRot.value = src.textures[1]
    u.uSLookA.value = src.textures[2]
    u.uSLookB.value = src.textures[3]
    u.uSSpB.value = src.textures[5]
  }

  private supported(r: THREE.WebGLRenderer): boolean {
    const gl = r.getContext() as WebGL2RenderingContext
    return !!r.extensions.has('EXT_color_buffer_float') && (gl.getParameter(gl.MAX_DRAW_BUFFERS) as number) >= GEN_STATE_COUNT &&
      this.cap <= (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)
  }

  /** runPass: the frame's one pass (the dirty rows uploaded first), then the draw reads the new state. */
  private runPass(r: THREE.WebGLRenderer, camera?: THREE.Camera): void {
    if (this.failed || this.linkFailed) return
    if (this.passLinked === null || this.drawLinked === null) {
      this.checkLink(r)
      if (this.linkFailed) return
    }
    if (!this.uploaded) {
      if (!this.supported(r)) { this.failed = true; this.mesh.visible = false; return }
      r.initTexture(this.table)
      this.uploaded = true
      this.schedule.dirty.clear()
      // The warm-up: run the pass once (every row inactive: a copy) so its program is built here.
      this.pending ??= { from: 0, to: 0, reset: true, maxSteps: 0 }
    }
    const p = this.pending
    if (!p) return
    this.pending = null
    if (this.tableFresh) {
      // A new table texture: its first bind uploads it whole (needsUpdate).
      this.tableFresh = false
      this.schedule.dirty.clear()
    } else if (this.schedule.dirty.size) {
      let r0 = Infinity, r1 = -Infinity
      for (const row of this.schedule.dirty) { r0 = Math.min(r0, row); r1 = Math.max(r1, row) }
      this.schedule.dirty.clear()
      this.region.min.set(0, r0)
      this.region.max.set(PLAY_TEXELS, r1 + 1)
      this.at.set(0, r0)
      uploadTableRows(r, this.table, r0, r1 + 1, this.region, this.at)
    }
    // From the last pass that RAN (a frame whose draw did not render ran none): a seek or a gap past
    // GEN_RESIM_GAP re-simulates every row once; rows written since that pass are fresh.
    const from = this.lastRunTo
    const reset = !Number.isFinite(from) || p.to < from || p.to - from > GEN_RESIM_GAP
    const span = reset ? this.schedule.playSeconds : Math.max(p.to - from, this.freshAge)
    // Bounded by the lifetime when re-simulating (seekSteps, freshPlan in the pass), not by the play's age.
    const maxSteps = reset || this.freshAge > p.to - from ? seekSteps(this.gen, span, this.loop) : Math.ceil(span / GEN_STEP_MAX) + 2
    const src = this.carry ?? this.rts[this.cur], dst = this.rts[1 - this.cur]
    const u = this.pass.uniforms
    u.uPosAge.value = src.textures[0]
    u.uVelRot.value = src.textures[1]
    u.uLookA.value = src.textures[2]
    u.uLookB.value = src.textures[3]
    u.uSpA.value = src.textures[4]
    u.uSpB.value = src.textures[5]
    const [fi, ff] = splitTime(Number.isFinite(from) ? from : 0)
    const [ti, tf] = splitTime(p.to)
    u.uFromI.value = fi; u.uFromF.value = ff; u.uToI.value = ti; u.uToF.value = tf
    u.uPassNo.value = this.runCount + 1
    u.uReset.value = reset
    u.uMaxSteps.value = maxSteps
    const prev = r.getRenderTarget()
    // The pass writes its own state target, so reading the draw target's depth here is no feedback loop.
    this.bindDepth(prev, camera)
    const xr = r.xr.enabled
    r.xr.enabled = false
    try {
      r.setRenderTarget(dst)
      r.render(this.passScene, this.passCamera)
    } finally {
      r.xr.enabled = xr
      r.setRenderTarget(prev)
    }
    this.cur = 1 - this.cur
    if (this.carry) { this.carry.dispose(); this.carry = null }
    this.runCount++
    this.lastRunTo = p.to
    this.freshAge = 0
    if (reset) genGpuStats.resims++
    this.bindState()
  }

  dispose(): void {
    livePools.delete(this)
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.pass.dispose()
    for (const t of this.rts) t.dispose()
    this.table.dispose()
    this.genData.dispose()
    if (!this.loop) genGpuStats.gpu = Math.max(0, genGpuStats.gpu - 1)
  }
}
