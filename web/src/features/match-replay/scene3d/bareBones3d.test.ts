// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { spartanSkeleton } from '../test/spartanSkeleton'
import { hideBareBones, isBare } from './bareBones3d'
import { markRefreshed, updateVisibleMatrices } from './matrixWalk3d'

/** A Spartan copy's shape: the skeleton with a skinned piece beside it, under a player's group in a scene. */
function body() {
  const scene = new THREE.Scene()
  const group = new THREE.Group()
  const root = spartanSkeleton()
  const bones: THREE.Bone[] = []
  root.traverse((o) => { if (o instanceof THREE.Bone) bones.push(o) })
  const piece = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  root.add(piece)
  piece.bind(new THREE.Skeleton(bones))
  scene.add(group)
  group.add(root)
  const bone = (name: string) => bones.find((b) => b.name === name) as THREE.Bone
  return { scene, group, root, bones, piece, bone }
}

/** The objects a draw's walk enters. */
function walked(root: THREE.Object3D): number {
  let n = 0
  root.traverseVisible(() => { n++ })
  return n
}

/** Every bone's world matrix computed from scratch, by hand. */
function expected(b: THREE.Object3D): THREE.Matrix4 {
  const local = new THREE.Matrix4().compose(b.position, b.quaternion, b.scale)
  return b.parent ? expected(b.parent).multiply(local) : local
}

function expectBonesCurrent(bones: readonly THREE.Bone[]): void {
  for (const b of bones) expected(b).elements.forEach((v, i) => expect(b.matrixWorld.elements[i], b.name).toBeCloseTo(v, 6))
}

describe('hideBareBones', () => {
  it('takes every bone out of the draw walks when nothing hangs from the skeleton, and keeps the pieces', () => {
    const { root, bones, piece } = body()
    expect(walked(root)).toBe(2 + bones.length)
    expect(hideBareBones(root)).toBe(bones.length)
    expect(walked(root)).toBe(2) // the root and the piece
    expect(piece.visible && root.visible).toBe(true)
  })

  it('keeps the way down to what already hangs from a bone', () => {
    const { root, bone } = body()
    const held = new THREE.Mesh()
    bone('b_r_grip').add(held)
    hideBareBones(root)
    for (let o: THREE.Object3D | null = held; o; o = o.parent) expect(o.visible).toBe(true)
    expect(bone('b_l_hand').visible).toBe(false)
  })

  it('shows a bone and those above it when something is hung on it later, and nothing else', () => {
    const { root, bone } = body()
    hideBareBones(root)
    const weapon = new THREE.Mesh()
    bone('b_r_grip').add(weapon)
    for (let o: THREE.Object3D | null = weapon; o; o = o.parent) expect(o.visible).toBe(true)
    expect(isBare(bone('b_r_hand'))).toBe(false)
    expect(bone('b_l_hand').visible).toBe(false)
    expect(bone('b_head').visible).toBe(false)
  })

  it('leaves a bone hidden for another reason alone', () => {
    const { root, bone } = body()
    bone('b_head').visible = false
    hideBareBones(root)
    expect(isBare(bone('b_head'))).toBe(false)
  })
})

describe('the frame walk with bare bones', () => {
  it('brings them up to date on a rig nothing refreshed (a corpse)', () => {
    const { scene, group, root, bones, bone } = body()
    hideBareBones(root)
    group.position.set(3, 1, -2)
    bone('b_l_forearm').rotation.set(0.3, 0.2, 0.1)
    updateVisibleMatrices(scene, false)
    expectBonesCurrent(bones)
  })

  it('keeps a refreshed rig\'s, moved with its group', () => {
    const { scene, group, root, bones, bone } = body()
    hideBareBones(root)
    updateVisibleMatrices(scene, false)
    group.position.set(-4, 0, 5)
    bone('b_spine2').rotation.set(0.1, 0, 0.4)
    group.updateMatrixWorld(true)
    markRefreshed(root)
    updateVisibleMatrices(scene, false)
    expectBonesCurrent(bones)
  })
})
