// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * prt3GpuPool3d.ts — THE DRAW OF A prt3 SYSTEM ON THE GPU, LOOPING OR ONE-SHOT (prt3Gpu3d's `prt3Particle`).
 *
 * One pool per eligible system (made at load, `warmDrawn`), one row per placement playing it this
 * frame (`play`): the row is the placement's frame (its emitter frame in the pools' root space), its
 * loop phase (`prt3Frame`), its seed and its anchor scale. The pool draws rows x `prt3Instances`
 * instances; each instance's particle is `prt3Particle(i)` in the vertex program, which then fills the
 * same globals the CPU path's instanced attributes carry (aColor, aParams, aBill, aRand, aAlphaBW and
 * the instance matrix, exactly as `ParticlePools.write` makes them) and runs particleDraw3d's own
 * VERTEX body. The material is `materialOf`'s (blend, textures, fragment), only its vertex source is
 * this one. No per-frame CPU simulation: `play` writes 24 floats a placement.
 *
 * NOT COVERED (the system stays on the CPU path, `prt3GpuPools.prepare` returns null): the mesh
 * modes, the lit program (its probe is placed by the first written particle), and everything
 * `prt3GpuReasons` names.
 */
import * as THREE from 'three'
import { warmDrawn } from './compileReady3d'
import { setGeometryInstanceCount } from './instanceCount3d'
import { materialOf, modeOf, PARTICLE_VERTEX, quadCenterOffsetOf, spriteQuad, spriteRectOf, type EffectFiles, type Pool } from './particleDraw3d'
import { packPrt3, prt3Frame, prt3Instances, PRT3_CURVE_W, PRT3_GPU_GLSL, PRT3_PROPS, PRT3_REC, prt3GpuStats, type Prt3Pack } from './prt3Gpu3d'
import type { IdleSystem } from './weaponIdleEffects3dModel'

/** Texels a play row takes: the frame matrix (4 columns), (loop, tau0, t, cam), (seed hi, seed lo, anchor scale, one-shot 1 or 0). */
export const PRT3_PLAY_W = 6

/** Pool modes `write` makes with a non-mesh billboard; the uniform uP3Mode's codes. */
const MODE_CODE: Partial<Record<Pool['mode'], number>> = { perpendicular: 0, parallel: 1, vertical: 2, facing: 3, local: 3, localVertical: 3 }

/**
 * PRT3_VERTEX_HEAD: the play row read and `ParticlePools.write` in GLSL, run before particleDraw3d's
 * VERTEX body. The per-play uniforms of PRT3_GPU_GLSL (uP3Frame, uP3Seed, uP3In) become globals set
 * from the row.
 */
const PRT3_VERTEX_HEAD = /* glsl */ `
uniform sampler2D uP3Plays;
uniform int uP3Per;
uniform float uP3D;
uniform int uP3Mode;
uniform vec2 uP3Center;
uniform vec2 uP3Rect;
mat4 instanceMatrix;
vec4 aColor;
vec4 aParams;
vec4 aBill;
vec4 aRand;
vec4 aAlphaBW;
bool prt3Setup() {
  int play = gl_InstanceID / uP3Per;
  int i = gl_InstanceID - play * uP3Per;
  mat4 F = mat4(texelFetch(uP3Plays, ivec2(0, play), 0), texelFetch(uP3Plays, ivec2(1, play), 0),
    texelFetch(uP3Plays, ivec2(2, play), 0), texelFetch(uP3Plays, ivec2(3, play), 0));
  vec4 fr = texelFetch(uP3Plays, ivec2(4, play), 0);
  vec4 sd = texelFetch(uP3Plays, ivec2(5, play), 0);
  uP3Frame = vec4(fr.x, fr.y, uP3D, fr.z);
  uP3In = vec4(1.0, 1.0, fr.w, 0.0);
  uP3Seed = (uint(sd.x) << 16u) | uint(sd.y);
  uP3Once = sd.w;
  if (!prt3Particle(i)) return false;
  // ParticlePools.write: the particle's billboard basis from its direction and angle.
  vec3 Z = p3Dir;
  vec3 U = normalize(cross(abs(Z.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), Z));
  vec3 W = cross(Z, U);
  float c = cos(p3Angle);
  float s = sin(p3Angle);
  vec3 X = U * c + W * s;
  vec3 Y = W * c - U * s;
  vec3 pos = p3Pos + (X * uP3Center.x + Y * uP3Center.y) * p3Size;
  mat4 L = mat4(1.0);
  if (uP3Mode == 0) L = mat4(vec4(X * p3Size * p3ScaleX * uP3Rect.x, 0.0), vec4(Y * p3Size * p3ScaleY * uP3Rect.y, 0.0), vec4(Z * p3Size, 0.0), vec4(0.0, 0.0, 0.0, 1.0));
  else if (uP3Mode == 1) L = mat4(vec4(U, 0.0), vec4(W, 0.0), vec4(Z, 0.0), vec4(0.0, 0.0, 0.0, 1.0));
  L[3] = vec4(pos, 1.0);
  instanceMatrix = F * L;
  aColor = vec4(p3Color, p3Alpha);
  aParams = vec4(p3Palette, p3Frame, p3Age, 0.0);
  float k = sd.z;
  if (uP3Mode == 2) {
    float a = p3Aspect > 0.0 ? p3Aspect : 1.0;
    aBill = vec4(p3Size * p3ScaleX * a * k * uP3Rect.x, p3Size * (p3ScaleY / a) * k * uP3Rect.y, p3Angle, p3Mirror);
  } else {
    aBill = vec4(p3Size * p3ScaleX * k * uP3Rect.x, p3Size * p3ScaleY * k * uP3Rect.y, p3Angle, p3Mirror);
  }
  aRand = vec4(p3Rand0, p3Rand1, p3Rand1, p3Rand0);
  aAlphaBW = vec4(p3AlphaRaw, p3Black, p3White, 0.0);
  return true;
}`

/** The uniforms the GPU vertex program declares (the test checks each read one is declared). */
export const PRT3_PER_PLAY = ['uP3Frame', 'uP3Seed', 'uP3In', 'uP3Once'] as const

/**
 * prt3VertexSource: particleDraw3d's VERTEX with its instanced attributes and instance matrix made
 * by `prt3Particle` (PRT3_GPU_GLSL, PRT3_VERTEX_HEAD). A dead instance is put outside the clip volume.
 */
export function prt3VertexSource(): string {
  let lib = PRT3_GPU_GLSL
  // The per-play values come from the play row: globals, not uniforms.
  for (const name of PRT3_PER_PLAY) lib = lib.replace(new RegExp(`uniform (\\w+) ${name};`), `$1 ${name};`)
  const body = PARTICLE_VERTEX.replace(/attribute vec4 (a\w+);/g, '').replace('void main() {', 'void main() {\n  if (!prt3Setup()) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }')
  return `${lib}\n${PRT3_VERTEX_HEAD}\n${body}`
}

/** One GPU-drawn system: its mesh, its pack and its play rows. */
export interface Prt3GpuPool {
  mesh: THREE.Mesh
  geometry: THREE.InstancedBufferGeometry
  plays: THREE.DataTexture
  /** The play rows (`plays`' data). */
  data: Float32Array
  pack: Prt3Pack
  rank: number
  /** Whether it takes one-shot plays (its rows have room for a one-shot's instances). */
  once: boolean
  /** Play rows this frame, and the most (the placements that play the system). */
  n: number
  capacity: number
  per: number
  /** The drawn quad's own radius (its bounding sphere's reach) and center offset, for the layer's `systemReach`. */
  quadRadius: number
  centerOffset: [number, number] | null
}

const SCRATCH = new THREE.Matrix4()

/**
 * Prt3GpuPools: one layer's GPU-drawn prt3 systems. `prepare` at load; a frame opens with `begin`,
 * adds a play per placement (`play`) and closes with `end`.
 */
export class Prt3GpuPools {
  private readonly pools = new Map<string, Prt3GpuPool | null>()
  private readonly quad = spriteQuad()
  private readonly root: THREE.Object3D
  private readonly prefix: string
  private readonly styleTenYZ: boolean

  constructor(root: THREE.Object3D, prefix: string, styleTenYZ = false) {
    this.root = root
    this.prefix = prefix
    this.styleTenYZ = styleTenYZ
  }

  /** get: the pool prepared under `id` (null or undefined: the system takes the CPU path). */
  get(id: string): Prt3GpuPool | null {
    return this.pools.get(id) ?? null
  }

  /**
   * prepare makes system `s`'s GPU pool under `id` for `capacity` plays a frame (rank: its index in
   * its effect). `once`: some plays are one-shots (a scheduled event, a trigger), so a play row takes
   * room for a one-shot's instances too. Null when the draw does not cover it (no files, a mesh, the
   * lit program, a mode the port does not place): the caller keeps the CPU path. Call it only for an
   * eligible system (`prt3GpuCount(s, once)`).
   */
  prepare(id: string, s: IdleSystem, rank: number, files: EffectFiles | null, capacity: number, once = false): Prt3GpuPool | null {
    if (this.pools.has(id)) return this.pools.get(id) ?? null
    this.pools.set(id, null)
    const mode = modeOf(s)
    if (!files || !mode || s.render.model || MODE_CODE[mode] === undefined || capacity <= 0) return null
    const material = materialOf(s, files, mode)
    if (!material) return null
    if (material.defines.LIT_SHADER === '') { material.dispose(); return null }
    const pack = packPrt3(s, rank)
    const per = Math.max(prt3Instances(pack), once ? prt3Instances(pack, true) : 0)
    const g = new THREE.InstancedBufferGeometry()
    for (const name of ['position', 'uv', 'normal']) g.setAttribute(name, this.quad.getAttribute(name))
    if (this.quad.index) g.setIndex(this.quad.index)
    g.instanceCount = 0
    const data = new Float32Array(PRT3_PLAY_W * 4 * capacity)
    const plays = new THREE.DataTexture(data, PRT3_PLAY_W, capacity, THREE.RGBAFormat, THREE.FloatType)
    plays.needsUpdate = true
    const props = new THREE.DataTexture(new Float32Array(pack.props), PRT3_PROPS.length * PRT3_REC, 1, THREE.RGBAFormat, THREE.FloatType)
    props.needsUpdate = true
    const curves = new THREE.DataTexture(new Float32Array(pack.curves), PRT3_CURVE_W, pack.rows, THREE.RedFormat, THREE.FloatType)
    curves.needsUpdate = true
    if (this.styleTenYZ && mode === 'local') material.uniforms.uFacing.value = 5
    const rect = spriteRectOf(s, mode)
    // The prt3's center offset moves only a mesh, never a sprite quad (quadCenterOffsetOf).
    const centerOffset = quadCenterOffsetOf(s, mode)
    Object.assign(material.uniforms, {
      uP3Plays: { value: plays }, uP3Per: { value: per }, uP3D: { value: pack.d }, uP3Mode: { value: MODE_CODE[mode] },
      uP3Center: { value: new THREE.Vector2(centerOffset?.[0] ?? 0, centerOffset?.[1] ?? 0) }, uP3Rect: { value: new THREE.Vector2(rect[0], rect[1]) },
      uP3Props: { value: props }, uP3Curves: { value: curves }, uP3Stops: { value: pack.stops }, uP3Bits: { value: pack.bits },
      uP3Appearance: { value: pack.appearance }, uP3SizeScale: { value: pack.sizeScale },
      uP3Dir: { value: new THREE.Vector3(...pack.dir) }, uP3U: { value: new THREE.Vector3(...pack.perpU) }, uP3W: { value: new THREE.Vector3(...pack.perpW) },
      uP3Start: { value: new THREE.Vector3(...pack.start) }, uP3End: { value: new THREE.Vector3(...pack.end) }, uP3Axis: { value: new THREE.Vector3(...pack.axisScale) },
      uP3Longest: { value: pack.longest }, uP3GridC: { value: pack.gridC }, uP3GridN: { value: pack.gridN },
      uP3Drag: { value: pack.drag },
    })
    material.vertexShader = prt3VertexSource()
    material.needsUpdate = true
    const mesh = new THREE.Mesh(g, material)
    mesh.frustumCulled = false
    mesh.castShadow = mesh.receiveShadow = false
    mesh.visible = false
    mesh.name = `${this.prefix}:${s.particle}:gpu`
    this.root.add(mesh)
    // The quad's reach (the CPU pool's `systemRadius` for a sprite: its bounding sphere).
    if (!this.quad.boundingSphere) this.quad.computeBoundingSphere()
    const b = this.quad.boundingSphere
    const pool: Prt3GpuPool = { mesh, geometry: g, plays, data, pack, rank, once, n: 0, capacity, per, quadRadius: b ? b.center.length() + b.radius : 0, centerOffset }
    this.pools.set(id, pool)
    warmDrawn.add(mesh)
    prt3GpuStats.drawn = true
    return pool
  }

  begin(): void {
    for (const p of this.pools.values()) if (p) p.n = 0
  }

  /**
   * play adds one placement's play of `pool` this frame: `frame` its emitter frame in world space,
   * `rootInv` the pools' root inverse, `t` the film time (seconds), `seed` the placement's seed,
   * `cam` its camera distance input, `once` a one-shot play's start (seconds on t's clock,
   * simulateSystem's `once`; null: the loop), `fromStart` a loop whose `t` is the seconds since it
   * was made (simulateSystem's `fromStart`: loop 0 at 0, unshifted, none before it). Returns false
   * when the play draws nothing (before its start, a one-shot past its end, or the pool full).
   */
  play(pool: Prt3GpuPool, frame: THREE.Matrix4, rootInv: THREE.Matrix4, t: number, seed: number, cam: number, once: number | null = null, fromStart = false): boolean {
    if (pool.n >= pool.capacity) return false
    const f = prt3Frame(pool.pack, t, seed, pool.rank, { scaleA: 1, scaleB: 1, cameraDistance: cam }, once, fromStart)
    if (!f) return false
    const o = pool.n++ * PRT3_PLAY_W * 4
    const d = pool.data
    d.set(SCRATCH.copy(rootInv).multiply(frame).elements, o)
    const sr = f.seedRank >>> 0
    d[o + 16] = f.loop; d[o + 17] = f.tau0; d[o + 18] = t; d[o + 19] = cam
    d[o + 20] = sr >>> 16; d[o + 21] = sr & 0xffff; d[o + 22] = frame.getMaxScaleOnAxis(); d[o + 23] = f.once ? 1 : f.fromStart ? -1 : 0
    return true
  }

  end(): void {
    for (const p of this.pools.values()) {
      if (!p) continue
      // Count and visibility together: an empty pool is out of every pass (its program's full
      // setup per pass per frame otherwise).
      setGeometryInstanceCount(p.mesh, p.n * p.per)
      if (p.n > 0) p.plays.needsUpdate = true
    }
  }

  /** Instances drawn this frame (each a possible particle). */
  instances(): number {
    let n = 0
    for (const p of this.pools.values()) if (p) n += p.n * p.per
    return n
  }

  dispose(): void {
    for (const p of this.pools.values()) {
      if (!p) continue
      p.mesh.removeFromParent()
      p.geometry.dispose()
      const m = p.mesh.material as THREE.ShaderMaterial
      for (const u of ['uP3Plays', 'uP3Props', 'uP3Curves']) (m.uniforms[u].value as THREE.Texture).dispose()
      m.dispose()
    }
    this.pools.clear()
    this.quad.dispose()
  }
}
