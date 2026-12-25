// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * groundProbe3d.ts — THE MAP'S GROUND UNDER A PARTICLE, FOR EMISSION SHAPE 6'S SNAP
 * (weaponIdleEffects3dModel `GroundProbe`, `particleAt`).
 *
 * The game casts a ray straight down from DEBRIS_RAY_UP above the particle's start to DEBRIS_RAY_DOWN
 * below it, against its collision (infinite-library coverage-billboard-type.md section 8). Ours casts
 * the same ray against the map's ground surfaces (`Ground.hitFace`: the render mesh layers the
 * replay picks against, the same ones ragdolls collide with) and takes the hit triangle's face
 * normal. What it cannot do: the game's collision model is not ours, so a surface the render mesh
 * has and the collision lacks (or the reverse: invisible collision) answers differently; a face
 * normal is flat per triangle (no smoothing, as a collision plane is).
 *
 * The cast is in world space: the particle's point comes in the particles' frame (`at(frame)`, the
 * world matrix `Pools.write` places them with) and the hit goes back into it. A particle's start is
 * the same every frame (its randoms are fixed), so each hit is kept by its world point (to 1e-4
 * units) until the ground changes (`Ground.version`): a lasting effect casts each particle once.
 */
import * as THREE from 'three'
import type { Ground } from './actionKit'
import { DEBRIS_RAY_DOWN, DEBRIS_RAY_UP, type GroundHit, type GroundProbe } from './weaponIdleEffects3dModel'

const DOWN = new THREE.Vector3(0, -1, 0)
/** The most hits kept before the cache starts over. */
const CACHE_MAX = 4096
/** Hit or miss under a world point, stored: point x, y, z, then normal x, y, z (world space). */
type Kept = readonly [number, number, number, number, number, number] | null

/** FrameGroundProbe: `GroundProbe` over `Ground`, for particles placed by one frame at a time (`at`). */
export class FrameGroundProbe implements GroundProbe {
  private readonly frame = new THREE.Matrix4()
  private readonly inv = new THREE.Matrix4()
  private readonly p = new THREE.Vector3()
  private readonly n = new THREE.Vector3()
  private readonly from = new THREE.Vector3()
  private readonly cache = new Map<string, Kept>()
  private version = -1
  private readonly ground: Ground

  constructor(ground: Ground) {
    this.ground = ground
  }

  /** at: the particles' frame (world space) for the casts that follow; returns the probe. */
  at(frame: THREE.Matrix4): this {
    this.frame.copy(frame)
    this.inv.copy(frame).invert()
    return this
  }

  down(x: number, y: number, z: number, out: GroundHit): boolean {
    if (this.ground.version !== this.version) {
      this.cache.clear()
      this.version = this.ground.version
    }
    const w = this.p.set(x, y, z).applyMatrix4(this.frame)
    const key = `${Math.round(w.x * 1e4)},${Math.round(w.y * 1e4)},${Math.round(w.z * 1e4)}`
    let hit = this.cache.get(key)
    if (hit === undefined) {
      const h = this.ground.hitFace(this.from.set(w.x, w.y + DEBRIS_RAY_UP, w.z), DOWN, DEBRIS_RAY_UP + DEBRIS_RAY_DOWN)
      hit = h ? [h.point.x, h.point.y, h.point.z, h.normal.x, h.normal.y, h.normal.z] : null
      if (this.cache.size >= CACHE_MAX) this.cache.clear()
      this.cache.set(key, hit)
    }
    if (!hit) return false
    const q = this.p.set(hit[0], hit[1], hit[2]).applyMatrix4(this.inv)
    // The normal as a direction in the frame (unit length: the particle's velocity is normal x speed).
    const n = this.n.set(hit[3], hit[4], hit[5]).transformDirection(this.inv)
    out.x = q.x
    out.y = q.y
    out.z = q.z
    out.nx = n.x
    out.ny = n.y
    out.nz = n.z
    return true
  }
}
