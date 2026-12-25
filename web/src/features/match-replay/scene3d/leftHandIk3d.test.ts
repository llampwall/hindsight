// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import type { SpartanClip } from './clips3d'
import type { ClipLayer, ClipMix } from './clipSample3d'
import { clipMode, curveAt, leftHandTarget, leftHandWeight, parseHandIk, solveLeftArm, type LeftArm } from './leftHandIk3d'

/** An arm along +X from the origin: upper arm 0.3, forearm 0.25, bent at the elbow toward -Y. */
function makeArm(): LeftArm & { root: THREE.Object3D } {
  const root = new THREE.Object3D()
  const upper = new THREE.Bone()
  const fore = new THREE.Bone()
  const hand = new THREE.Bone()
  root.add(upper)
  upper.add(fore)
  fore.add(hand)
  fore.position.set(0.3, 0, 0)
  hand.position.set(0.25, 0, 0)
  // The clip's bend: the forearm turned 60 degrees about +Z toward +Y, so the elbow points to -Y.
  fore.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 3)
  root.updateMatrixWorld(true)
  return { root, upper, fore, hand }
}

const worldOf = (o: THREE.Object3D) => new THREE.Vector3().setFromMatrixPosition(o.matrixWorld)

/** Which side of the shoulder-to-hand line the elbow sits on, in the arm's bend plane (normal +Z). */
function elbowSide(arm: LeftArm): number {
  const a = worldOf(arm.upper)
  const b = worldOf(arm.fore)
  const c = worldOf(arm.hand)
  return Math.sign(new THREE.Vector3().subVectors(c, a).cross(new THREE.Vector3().subVectors(b, a)).z)
}

describe('solveLeftArm', () => {
  it('puts the hand on a reachable target, the elbow on its side', () => {
    const arm = makeArm()
    const side = elbowSide(arm)
    const target = new THREE.Vector3(0.2, 0.25, 0.1)
    expect(solveLeftArm(arm, target, 1)).toBe(true)
    expect(worldOf(arm.hand).distanceTo(target)).toBeLessThan(1e-4)
    // The bones keep their lengths.
    expect(worldOf(arm.fore).distanceTo(worldOf(arm.upper))).toBeCloseTo(0.3, 5)
    expect(worldOf(arm.hand).distanceTo(worldOf(arm.fore))).toBeCloseTo(0.25, 5)
    expect(elbowSide(arm)).toBe(side)
  })

  it('reaches straight toward an unreachable target, never stretched', () => {
    const arm = makeArm()
    const target = new THREE.Vector3(0, 2, 0)
    solveLeftArm(arm, target, 1)
    const a = worldOf(arm.upper)
    const b = worldOf(arm.fore)
    const c = worldOf(arm.hand)
    expect(c.distanceTo(a)).toBeCloseTo(0.55, 4)
    const dir = new THREE.Vector3().subVectors(target, a).normalize()
    expect(new THREE.Vector3().subVectors(c, a).normalize().dot(dir)).toBeGreaterThan(0.9999)
    expect(new THREE.Vector3().subVectors(b, a).normalize().dot(dir)).toBeGreaterThan(0.999)
  })

  it('moves the hand part of the way by the weight, and not at weight 0', () => {
    const arm = makeArm()
    const start = worldOf(arm.hand)
    const target = new THREE.Vector3(0.2, 0.25, 0.1)
    expect(solveLeftArm(arm, target, 0)).toBe(false)
    expect(worldOf(arm.hand).distanceTo(start)).toBe(0)
    solveLeftArm(arm, target, 0.5)
    expect(worldOf(arm.hand).distanceTo(start.clone().lerp(target, 0.5))).toBeLessThan(1e-4)
  })

  it('works under a turned, moved parent', () => {
    const arm = makeArm()
    arm.root.position.set(3, 1, -2)
    arm.root.quaternion.setFromEuler(new THREE.Euler(0.4, 1.1, -0.3))
    arm.root.updateMatrixWorld(true)
    const target = worldOf(arm.upper).add(new THREE.Vector3(0.1, -0.2, 0.3))
    solveLeftArm(arm, target, 1)
    expect(worldOf(arm.hand).distanceTo(target)).toBeLessThan(1e-4)
  })
})

describe('leftHandTarget', () => {
  it('places the marker through the held model and the grip', () => {
    const grip = new THREE.Object3D()
    grip.position.set(1, 2, 3)
    grip.updateMatrixWorld(true)
    const model = new THREE.Object3D()
    model.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    const out = leftHandTarget(grip, model, new THREE.Vector3(0, 0, -0.1), new THREE.Vector3())
    expect(out.x).toBeCloseTo(0.9, 6)
    expect(out.y).toBeCloseTo(2, 6)
    expect(out.z).toBeCloseTo(3, 6)
  })
})

/** A clip named `name`, optionally with a weight curve. */
function clip(name: string, leftHandIk?: number[]): SpartanClip {
  return { name, frames: 30, frameRate: 30, cycle: 1, once: 29 / 30, stride: 0, sync: 0, dir: [0, 0], tracks: [], ...(leftHandIk ? { leftHandIk: Float32Array.from(leftHandIk) } : {}) }
}

function mix(...layers: [SpartanClip, number][]): ClipMix {
  const base: ClipLayer[] = layers.map(([c, weight]) => ({ clip: c, time: 0, weight, loop: true }))
  return { base, baseCount: base.length, over: [], overCount: 0 }
}

describe('selection', () => {
  // The flag's set as the server resolves it from the mode tree: combat only (crouch ctf selects
  // the empty set, sprint none); a rifle's: combat and crouch.
  const table = parseHandIk({
    hand_ik: {
      '2a392328': { marker: { p: [0.00485, 0.01638, -0.11156], q: [-0.4842, -0.6206, 0.4641, 0.4062] }, modes: ['combat'] },
      '2b1824d5': { marker: { p: [0, 0, 0.1], q: [0, 0, 0, 1] }, modes: ['combat', 'crouch'] },
      bad: { marker: { p: [0, 0, 0] }, modes: ['combat'] },
      '00000001': { marker: { p: [0, 0, 0] }, modes: [] },
    },
  })
  const flag = table?.get('2a392328')
  const rifle = table?.get('2b1824d5')

  it('parses the index field', () => {
    expect(table?.size).toBe(2)
    expect(flag?.marker.z).toBeCloseTo(-0.11156, 6)
    expect(parseHandIk({})).toBeNull()
  })

  it('reads the mode off a clip name', () => {
    expect(clipMode('combat:hammer:idle')).toBe('combat')
    expect(clipMode('crouch:hammer:locomote_walk_front')).toBe('crouch')
  })

  it('hammer combat on, hammer sprint off, crouch ctf off, rifle combat on', () => {
    if (!flag || !rifle) throw new Error('table')
    expect(leftHandWeight(mix([clip('combat:hammer:idle'), 1]), flag.modes)).toBe(1)
    expect(leftHandWeight(mix([clip('sprint:hammer:locomote'), 1]), flag.modes)).toBe(0)
    expect(leftHandWeight(mix([clip('crouch:hammer:idle'), 1]), flag.modes)).toBe(0)
    expect(leftHandWeight(mix([clip('combat:rifle:idle'), 1]), rifle.modes)).toBe(1)
    expect(leftHandWeight(mix([clip('crouch:rifle:idle'), 1]), rifle.modes)).toBe(1)
    expect(leftHandWeight(null, rifle.modes)).toBe(0)
  })

  it('takes the hand off during the flag throw (combat ctf selects no set), at the throw weight', () => {
    if (!flag || !rifle) throw new Error('table')
    const withOver = (w: number) => {
      const m = mix([clip('combat:hammer:idle'), 1])
      m.over = [{ clip: clip('combat:hammer:ctf:throw_ball'), time: 0.2, weight: w, loop: false }]
      m.overCount = 1
      return m
    }
    expect(leftHandWeight(withOver(1), rifle.modes)).toBe(0)
    expect(leftHandWeight(withOver(1), flag.modes)).toBe(0)
    expect(leftHandWeight(withOver(0.25), flag.modes)).toBeCloseTo(0.75)
    // An untyped over (a rifle reload) leaves the base's weight as it was.
    const reload = mix([clip('combat:rifle:idle'), 1])
    reload.over = [{ clip: clip('combat:rifle:reload_1'), time: 0, weight: 1, loop: false }]
    reload.overCount = 1
    expect(leftHandWeight(reload, rifle.modes)).toBe(1)
  })

  it('fades with the cross-fade between a selecting and a non-selecting clip', () => {
    if (!flag) throw new Error('table')
    expect(leftHandWeight(mix([clip('combat:hammer:idle'), 0.25], [clip('sprint:hammer:locomote'), 0.75]), flag.modes)).toBeCloseTo(0.25, 6)
  })

  it("takes the clip's own weight curve when it sets one", () => {
    if (!flag) throw new Error('table')
    const c = clip('combat:hammer:melee', [0, 1, 0.5])
    expect(curveAt(c, 0, false)).toBe(0)
    expect(curveAt(c, 1 / 30, false)).toBeCloseTo(1, 6)
    expect(curveAt(c, 1.5 / 30, false)).toBeCloseTo(0.75, 6)
    expect(curveAt(c, 5, false)).toBe(0.5)
    expect(curveAt(clip('combat:hammer:idle'), 0.3, true)).toBe(1)
    const m = mix([c, 1])
    m.base[0].time = 1 / 30
    expect(leftHandWeight(m, flag.modes)).toBeCloseTo(1, 6)
  })
})
