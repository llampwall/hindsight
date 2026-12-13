// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * effectDecals3d.ts — THE DECALS A SHOT EFFECT STAMPS (`weapons.ShotDecal`, shot_decals.go): the
 * scorch a Frag leaves where it detonates on a surface (its surface detonation 61b3e97b, event 2:
 * decal system 49b21946, albedo d0f6b117, decal opaque, radius 0.6 to 0.8, fade time 25 s, random
 * rotation). Jordan's captures show it (infinite-library references\jordan\inbox\simple_frag.mp4,
 * from about 2.3 s: a dark starburst on the floor under the blast, still there seconds later).
 *
 * READ: the albedo picture, the radius bounds, the fade time, the random rotation flag, the
 * event's start.
 *
 * INFERRED / FILLS (each where it is used):
 * - the radius is half the stamp's side, in world units, the unit of the tag's other lengths
 *   (`DECAL_SIDE_PER_RADIUS`): a 1.2 to 1.6 u side. Against the game (infinite-library
 *   docs/research/img/decs-frag-default-ref.png, two Frag scorches beside a Spartan about 0.7 u
 *   tall) each scorch's starburst spans about one to one and a third Spartan heights, and the
 *   starburst covers about three quarters of its picture (d0f6b117's alpha): a 0.9 to 1.2 u side,
 *   a little under this reading and well over the Library Bench's meters reading (0.6 to 0.8 m
 *   across, a 0.2 to 0.26 u side). NOT SEEN LIVE; the side-by-side settles it.
 * - the fade: the stamp shows from its event's start and fades linearly to nothing over its fade
 *   time (the field is the material shader's fade time; the game's own lifespan is not read);
 * - the stamp is a flat square on the first surface under the blast (`ground.hitFace`), not a
 *   projected box: at a floor's edge or on a step it does not wrap;
 * - unlit: the albedo's own color (a dark soot, about 12/255 sRGB, reads as black under any light),
 *   times the material's albedo_tint and alpha_multiplier when its shader has them (READ,
 *   shot_decals.go: decal shader 9986ae8d, the Plasma's two ground decals, tint 0.007, 0.007,
 *   0.021: a near-black blue stain). The game writes that shader's decal into the G-buffer, so the
 *   scene lights it and the floor keeps a roughened sheen under it (roughness from its rohm map);
 *   here it is drawn over the lit floor, unlit: near black either way.
 *
 * NOT DRAWN: the normal and control maps, the picture's other three variants (d0f6b117 records 1
 * to 3, picked by the root's sprite index bounds, not read), the clamp and cull angles.
 */
import * as THREE from 'three'

import { warmDrawn, linkThenShow } from './compileReady3d'
import { setInstanceCount } from './instanceCount3d'
import type { EffectFiles } from './particleDraw3d'

/** One decal of a decal system (`weapons.DecalEntry`). */
export interface DecalEntry {
  albedo: { file: string; layers: number; srgb: boolean; mono?: boolean }
  /** Its alpha blend mode (23: decal opaque). */
  blend: number
  /** Its radius bounds, as the tag holds them. */
  radius: [number, number]
  clampAngle: number
  cullAngle: number
  depthBias: number
  aspect: number
  /** The material's albedo_tint (linear rgb), multiplying the picture (decal shader 9986ae8d). */
  tint?: [number, number, number]
  /** The material's alpha_multiplier (decal shader 9986ae8d). */
  alphaMultiplier?: number
}

/** One decal system part of a shot effect (`weapons.ShotDecal`). */
export interface ShotDecal {
  /** Seconds into the effect its event plays. */
  start: number
  /** Its material shader fade time, seconds. */
  fadeTime: number
  randomRotation?: boolean
  decals: DecalEntry[]
}

/** The stamp's side per unit of the decal's radius (header: the radius is half the side). */
export const DECAL_SIDE_PER_RADIUS = 2
/** Stamps drawn at once per picture. */
export const DECAL_CAPACITY = 64

/**
 * decalAlpha: the stamp's opacity `age` seconds into its effect: 0 before its event, then fading
 * linearly to 0 over its fade time (header, INFERRED).
 */
export function decalAlpha(d: ShotDecal, age: number): number {
  const t = age - d.start
  if (t < 0) return 0
  if (!(d.fadeTime > 0)) return 0
  return Math.max(0, 1 - t / d.fadeTime)
}

/** decalSeconds: how long decal system `d` shows once its effect starts. */
export function decalSeconds(d: ShotDecal): number {
  return d.start + Math.max(0, d.fadeTime)
}

/** decalPoolKey: the pool decal `e` draws in, its picture and its tint (the mesh name ends with it). */
export function decalPoolKey(e: DecalEntry): string {
  const tinted = e.tint || (e.alphaMultiplier !== undefined && e.alphaMultiplier !== 1)
  return tinted ? `${e.albedo.file}|${(e.tint ?? [1, 1, 1]).join(',')}|${e.alphaMultiplier ?? 1}` : e.albedo.file
}

/** unit: a seeded value in [0, 1) (the same seed and salt, the same value every frame). */
export function decalUnit(seed: number, salt: number): number {
  const x = Math.sin((seed | 0) * 12.9898 + salt * 78.233) * 43758.5453
  return x - Math.floor(x)
}

/** decalSide: the stamp's side for decal `e` (its radius picked between its bounds by `u`). */
export function decalSide(e: DecalEntry, u: number): number {
  const [lo, hi] = e.radius
  return (lo + (hi - lo) * u) * DECAL_SIDE_PER_RADIUS
}

const VERTEX = /* glsl */ `
attribute float aFade;
varying vec2 vUv;
varying float vFade;
void main() {
  vUv = uv;
  vFade = aFade;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform float uMono;
uniform vec3 uTint;
uniform float uAlpha;
varying vec2 vUv;
varying float vFade;
void main() {
  vec4 t = texture2D(uMap, vUv);
  float a = (uMono > 0.5 ? t.r : t.a) * vFade * uAlpha;
  if (a <= 0.0) discard;
  gl_FragColor = vec4(t.rgb * uTint, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

interface DecalPool {
  mesh: THREE.InstancedMesh
  fade: THREE.InstancedBufferAttribute
  n: number
  ready: boolean
}

const Z = new THREE.Vector3(0, 0, 1)
const Q = new THREE.Quaternion()
const SPIN = new THREE.Quaternion()
const S = new THREE.Vector3()
const P = new THREE.Vector3()
const M = new THREE.Matrix4()
const ROOT_INV = new THREE.Matrix4()
/** Off the surface along its normal (units), with the polygon offset, against z-fighting. */
const LIFT = 0.004

/**
 * EffectDecals — the stamps of the decals the shot effects play, one instanced pool per picture,
 * made at load (`prepare`, from the effects' preparation) so the warm-up compiles and draws them.
 */
export class EffectDecals {
  private readonly root: THREE.Object3D
  private readonly prefix: string
  private readonly pools = new Map<string, DecalPool>()

  constructor(root: THREE.Object3D, prefix: string) {
    this.root = root
    this.prefix = prefix
  }

  /** prepare makes decal `e`'s pool (once per picture). */
  prepare(e: DecalEntry, files: EffectFiles): void {
    this.poolOf(e, files)
  }

  begin(): void {
    for (const p of this.pools.values()) p.n = 0
  }

  end(): void {
    for (const p of this.pools.values()) {
      setInstanceCount(p.mesh, p.n, p.ready)
      if (p.n > 0) {
        p.mesh.instanceMatrix.needsUpdate = true
        p.fade.needsUpdate = true
      }
    }
  }

  /**
   * add stamps decal `e` this frame at `point` (world space) on the surface whose normal is
   * `normal` (world, unit), `side` units across, turned `angle` radians about the normal, at
   * opacity `alpha`.
   */
  add(e: DecalEntry, files: EffectFiles, point: THREE.Vector3, normal: THREE.Vector3, side: number, angle: number, alpha: number): void {
    const p = this.poolOf(e, files)
    if (!p || p.n >= DECAL_CAPACITY || alpha <= 0 || side <= 0) return
    Q.setFromUnitVectors(Z, normal)
    SPIN.setFromAxisAngle(Z, angle)
    Q.multiply(SPIN)
    P.copy(point).addScaledVector(normal, LIFT)
    M.compose(P, Q, S.set(side, side, 1))
    this.root.updateWorldMatrix(true, false)
    ROOT_INV.copy(this.root.matrixWorld).invert()
    M.premultiply(ROOT_INV)
    p.mesh.setMatrixAt(p.n, M)
    p.fade.setX(p.n, alpha)
    p.n++
  }

  dispose(): void {
    for (const p of this.pools.values()) {
      p.mesh.removeFromParent()
      p.mesh.geometry.dispose()
      ;(p.mesh.material as THREE.Material).dispose()
    }
    this.pools.clear()
  }

  private poolOf(e: DecalEntry, files: EffectFiles): DecalPool | null {
    if (!e.albedo.file) return null
    // One pool per picture and look: the Frag's scorch and the Plasma's tinted one share d0f6b117.
    const key = decalPoolKey(e)
    const known = this.pools.get(key)
    if (known) return known
    const g = new THREE.PlaneGeometry(1, 1)
    const fade = new THREE.InstancedBufferAttribute(new Float32Array(DECAL_CAPACITY), 1).setUsage(THREE.DynamicDrawUsage)
    g.setAttribute('aFade', fade)
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: {
        uMap: { value: files.texture(e.albedo.file, e.albedo.srgb) },
        uMono: { value: e.albedo.mono ? 1 : 0 },
        uTint: { value: new THREE.Vector3(...(e.tint ?? [1, 1, 1])) },
        uAlpha: { value: e.alphaMultiplier ?? 1 },
      },
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    })
    const mesh = new THREE.InstancedMesh(g, material, DECAL_CAPACITY)
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.frustumCulled = false
    mesh.castShadow = mesh.receiveShadow = false
    setInstanceCount(mesh, 0)
    mesh.name = `${this.prefix}:${key}`
    this.root.add(mesh)
    const pool: DecalPool = { mesh, fade, n: 0, ready: true }
    this.pools.set(key, pool)
    warmDrawn.add(mesh)
    pool.ready = linkThenShow(mesh, () => { pool.ready = true }, false, 'effect-decal')
    return pool
  }
}
