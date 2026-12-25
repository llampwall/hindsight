// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The held-weapon idle effects' rows for the effect instrument (`window.__it3dEffectDebug`,
 * effectDebug3d). `WeaponIdleEffects3dLayer` adds an `idle` block to a system's row only while the
 * instrument is armed and only when the id last asked for by name (`effectDebugTarget`) is the
 * effect's id or the system's particle id, so nothing is spent otherwise:
 *
 *   __it3dEffectDebug('029c944c')   // arms, names the system (or 'bfcde6cd', the whole effect)
 *   __it3dEffectDebug('029c944c')   // the last frame's rows: one per system, holder and marker instance
 *
 * Plain numbers and short strings only (no three.js objects). Units: everything is in scene units
 * (the replay root's world space). This path converts no units: a particle's size, offset and
 * camera offset are the data's world units in the marker's frame, and the only scale applied after
 * the simulation is the anchor frame's k (`anchor.getMaxScaleOnAxis()`, the first-person rig's;
 * particleDraw3d.ts `ParticlePools.write`, the aBill line and the instance matrix). `rootScale` is
 * the replay root's own world scale, listed so a unit question can be settled from the row.
 *
 * Half sides: the program a pool draws with reads its quad size from aBill (x, y) for the 'facing',
 * 'parallel', 'vertical', 'local' and 'localVertical' modes, and from the instance matrix's axes
 * for 'perpendicular', 'mesh' and 'meshLocal' (VERTEX's uFacing 0 branch: `m * vec4(q, z, 1)`) and
 * 'meshFacing' (uFacing 7 and 8).
 * `half` is the one the program uses; `bill` and `axes` are both listed.
 *
 * Skipped systems of the named effect are listed too, with `skipped` saying why (camera mode not
 * shown in this view, an undrawn or banner system, no pool, the marker not anchored).
 */
import * as THREE from 'three'
import { FP_SQUISH_DEFINE } from './fpDepth3d'
import { r4 } from './levelEffectDebug3d'
import { particleExposureShare, POOL_CAPACITY, type Pool } from './particleDraw3d'
import { MAX_LIVE_PER_SYSTEM, MAX_PER_SYSTEM, type IdleSystem, type LiveParticle } from './weaponIdleEffects3dModel'

/** The most particles one idle row lists (the rest are counted in the row's `particles`). */
export const IDLE_DEBUG_PARTICLES_MAX = 6

type V3 = [number, number, number]

/** The pool modes whose program reads its quad or mesh size from the instance matrix, not aBill. */
const MATRIX_SIZED: ReadonlySet<Pool['mode']> = new Set<Pool['mode']>(['perpendicular', 'mesh', 'meshLocal', 'meshFacing'])

const BLENDING: Readonly<Record<number, string>> = { 0: 'none', 1: 'normal', 2: 'additive', 3: 'subtractive', 4: 'multiply', 5: 'custom' }

/** One live particle as written to its pool this frame. */
export interface IdleParticleRow {
  /** Age over lifespan (0 to 1); the age in seconds when the particle lives forever. */
  age: number
  /** The half sides the program draws with, scene units (`half` rule in the header). */
  half: [number, number]
  /** aBill x, y as written: size x scale x rect x k. */
  bill: [number, number]
  /** The instance's drawn axis lengths (root world scale included), scene units. */
  axes: V3
  /** The drawn center minus the emitter's position, scene units. */
  offset: V3
  /** The particle's position in the marker's frame, before k (the simulation's own units). */
  local: V3
  size: number
  scaleX: number
  scaleY: number
  /** The vertex alpha written (aColor.a). */
  alpha: number
  /** The intensity property (the +92 term the color is multiplied by); null when not read. */
  intensity: number | null
  /** The color before intensity (tint x tint2) and as written (times intensity). */
  rgb: V3
  rgbWritten: V3
  /** The palette's row (V). */
  paletteV: number
}

export interface IdleMaterialDebug {
  /** The material's blending (three's), the system's blend mode (the data's), and the depth state. */
  blending: string
  blendMode: number
  transparent: boolean
  depthTest: boolean
  depthWrite: boolean
  side: number
  renderOrder: number
  /** uNearFar: near cutoff, range, far cutoff, range (world units, live switch applied). */
  nearFar: [number, number, number, number]
  /** uPlasmaFade (scene-depth fade: range, invert, exponent, plasma multiplier); null without one. */
  depthFade: [number, number, number, number] | null
  /** COLOR_DEPTH_FADE or PLASMA_DEPTH_FADE is defined (the depth fade is applied). */
  depthFadeOn: boolean
  /** The exposure override's share (particleExposureShare) and the uExposure value last set at a draw. */
  exposureShare: number
  exposure: number
}

export interface IdleSystemDebug {
  particle: string
  /** The system's camera mode (0 independent, 1 first person, 2 third person). */
  cameraMode: number
  /** The holder's view this row is for. */
  view: 'fp' | '3p'
  draw: 'mesh' | 'sprite'
  /** The pool's mode; null without a pool. */
  mode: string | null
  /** Why nothing was written for it this frame; null when it was. */
  skipped: string | null
  poolExists: boolean
  /** The pool's program carries FIRST_PERSON_SQUISH. */
  squished: boolean
  /** `mesh.visible` as the previous frame's `end` left it, and whether this frame's `end` will show it (n > 0 and ready). */
  visible: boolean | null
  showsThisFrame: boolean | null
  ready: boolean | null
  /** Instances this system wrote this frame, the pool's total so far this frame, and its capacity. */
  drawn: number
  poolCount: number
  capacity: number
  /**
   * Particles alive in this play (the looping simulation keeps no spawn count: its loops are
   * regenerated each frame), with its caps: births per loop and live at once.
   */
  alive: number
  perLoopCap: number
  liveCap: number
  /** The anchor frame's scale k (the rig's), the effect's scales A and B, the root's world scale. */
  k: number
  scaleA: number
  scaleB: number
  rootScale: number
  /** The system's size scale (already in each particle's size). */
  sizeScale: number
  /** The emitter's world position and its distance from the camera (scene units; NaN without a camera). */
  emitter: V3
  cameraDistance: number
  /** uCameraOffset as the program reads it (scene units) and whether k multiplies it (never: VERTEX adds it in world units). */
  cameraOffset: number
  cameraOffsetTimesK: boolean
  material: IdleMaterialDebug | null
  list: IdleParticleRow[]
}

const M = new THREE.Matrix4()
const INST = new THREE.Matrix4()
const C = new THREE.Vector3()

/** idleSkipped: the row of a system of the named effect that wrote nothing this frame, and why. */
export function idleSkipped(s: IdleSystem, firstPerson: boolean, skipped: string, pool: Pool | null, k: number, scales: { scaleA: number; scaleB: number }): IdleSystemDebug {
  return {
    particle: s.particle, cameraMode: s.cameraMode, view: firstPerson ? 'fp' : '3p', draw: s.render.model ? 'mesh' : 'sprite',
    mode: pool?.mode ?? null, skipped, poolExists: !!pool, squished: pool ? squishedOf(pool) : false,
    visible: pool ? pool.mesh.visible : null, showsThisFrame: pool ? pool.n > 0 && pool.ready : null, ready: pool?.ready ?? null,
    drawn: 0, poolCount: pool?.n ?? 0, capacity: POOL_CAPACITY, alive: 0, perLoopCap: MAX_PER_SYSTEM, liveCap: MAX_LIVE_PER_SYSTEM,
    k: r4(k), scaleA: r4(scales.scaleA), scaleB: r4(scales.scaleB), rootScale: 1, sizeScale: r4(s.sizeScale || 1),
    emitter: [0, 0, 0], cameraDistance: NaN, cameraOffset: 0, cameraOffsetTimesK: false, material: null, list: [],
  }
}

function squishedOf(pool: Pool): boolean {
  const d = (pool.mesh.material as THREE.ShaderMaterial).defines
  return !!d && FP_SQUISH_DEFINE in d
}

function num(u: THREE.IUniform | undefined, d = 0): number {
  const v = Number(u?.value)
  return Number.isFinite(v) ? v : d
}

/** idleMaterialDebug: the visibility-gating state of `pool`'s material and mesh, as plain values. */
export function idleMaterialDebug(pool: Pool, s: IdleSystem): IdleMaterialDebug {
  const m = pool.mesh.material as THREE.ShaderMaterial
  const u = m.uniforms ?? {}
  const nf = u.uNearFar?.value as THREE.Vector4 | undefined
  const pf = u.uPlasmaFade?.value as THREE.Vector4 | undefined
  const d = m.defines ?? {}
  return {
    blending: BLENDING[m.blending] ?? String(m.blending),
    blendMode: s.render.blendMode,
    transparent: m.transparent,
    depthTest: m.depthTest,
    depthWrite: m.depthWrite,
    side: m.side,
    renderOrder: pool.mesh.renderOrder,
    nearFar: nf ? [r4(nf.x), r4(nf.y), r4(nf.z), r4(nf.w)] : [0, 0, 0, 0],
    depthFade: pf ? [r4(pf.x), r4(pf.y), r4(pf.z), r4(pf.w)] : null,
    depthFadeOn: 'COLOR_DEPTH_FADE' in d || 'PLASMA_DEPTH_FADE' in d,
    exposureShare: r4(particleExposureShare(s.render.constants ?? {})),
    exposure: r4(num(u.uExposure, 1)),
  }
}

/**
 * idleSystemDebug: the `idle` block of one system written to `pool` this frame, instances [from,
 * pool.n), its particles `particles` (the simulation's, in the marker frame `frame`, world space),
 * the pools' root at world matrix `rootWorld`, seen from `camera` (world; null: none).
 */
export function idleSystemDebug(
  s: IdleSystem, firstPerson: boolean, pool: Pool, from: number, particles: readonly LiveParticle[],
  frame: THREE.Matrix4, anchor: THREE.Matrix4, rootWorld: THREE.Matrix4, camera: THREE.Vector3 | null,
  scales: { scaleA: number; scaleB: number },
): IdleSystemDebug {
  const k = anchor.getMaxScaleOnAxis()
  const em = C.setFromMatrixPosition(frame)
  const emitter: V3 = [em.x, em.y, em.z]
  const cameraDistance = camera ? camera.distanceTo(em) : NaN
  const m = pool.mesh.material as THREE.ShaderMaterial
  const matrixSized = MATRIX_SIZED.has(pool.mode)
  const list: IdleParticleRow[] = []
  const n = Math.min(particles.length, pool.n - from, IDLE_DEBUG_PARTICLES_MAX)
  const im = pool.mesh.instanceMatrix.array
  const bill = pool.bill.array
  for (let j = 0; j < n; j++) {
    const p = particles[j]
    const i = from + j
    INST.fromArray(im, 16 * i)
    M.multiplyMatrices(rootWorld, INST)
    const e = M.elements
    const axes: V3 = [Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10])]
    const b: [number, number] = [bill[4 * i] ?? 0, bill[4 * i + 1] ?? 0]
    const life = p.life
    const inten = p.intensity
    const div = inten !== undefined && inten > 0 ? inten : 1
    list.push({
      age: r4(life !== undefined && Number.isFinite(life) && life > 0 ? p.age / life : p.age),
      half: matrixSized ? [r4(axes[0]), r4(axes[1])] : [r4(b[0]), r4(b[1])],
      bill: [r4(b[0]), r4(b[1])],
      axes: [r4(axes[0]), r4(axes[1]), r4(axes[2])],
      offset: [r4(e[12] - emitter[0]), r4(e[13] - emitter[1]), r4(e[14] - emitter[2])],
      local: [r4(p.x), r4(p.y), r4(p.z)],
      size: r4(p.size),
      scaleX: r4(p.scaleX),
      scaleY: r4(p.scaleY),
      alpha: r4(p.alpha),
      intensity: inten === undefined ? null : r4(inten),
      rgb: [r4(p.r / div), r4(p.g / div), r4(p.b / div)],
      rgbWritten: [r4(p.r), r4(p.g), r4(p.b)],
      paletteV: r4(p.palette),
    })
  }
  const rootScale = rootWorld.getMaxScaleOnAxis()
  return {
    particle: s.particle,
    cameraMode: s.cameraMode,
    view: firstPerson ? 'fp' : '3p',
    draw: s.render.model ? 'mesh' : 'sprite',
    mode: pool.mode,
    skipped: null,
    poolExists: true,
    squished: squishedOf(pool),
    visible: pool.mesh.visible,
    showsThisFrame: pool.n > 0 && pool.ready,
    ready: pool.ready,
    drawn: pool.n - from,
    poolCount: pool.n,
    capacity: POOL_CAPACITY,
    alive: particles.length,
    perLoopCap: MAX_PER_SYSTEM,
    liveCap: MAX_LIVE_PER_SYSTEM,
    k: r4(k),
    scaleA: r4(scales.scaleA),
    scaleB: r4(scales.scaleB),
    rootScale: r4(rootScale),
    sizeScale: r4(s.sizeScale || 1),
    emitter: [r4(emitter[0]), r4(emitter[1]), r4(emitter[2])],
    cameraDistance: r4(cameraDistance),
    cameraOffset: r4(num(m.uniforms?.uCameraOffset)),
    cameraOffsetTimesK: false,
    material: idleMaterialDebug(pool, s),
    list,
  }
}
