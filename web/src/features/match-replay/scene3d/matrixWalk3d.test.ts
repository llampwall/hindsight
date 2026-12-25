// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { drawStamp, skinning, skinPlain, updateVisibleMatrices, withMatricesOnce } from './matrixWalk3d'
import { refreshSpartanMatrices, type SpartanRig } from './pose3d'

/**
 * An avatar as `avatar3d` builds it: scene > players > group > rig root > hips > spine > grip
 * (bones), a skinned piece on the root, a weapon (with a part of its own) on the grip, and a
 * frozen-world bone under the spine.
 */
function avatar() {
  const scene = new THREE.Scene()
  scene.matrixAutoUpdate = false
  const players = new THREE.Group()
  const group = new THREE.Group()
  const root = new THREE.Group()
  const hips = new THREE.Bone()
  const spine = new THREE.Bone()
  const grip = new THREE.Bone()
  const still = new THREE.Bone()
  still.matrixWorldAutoUpdate = false
  hips.position.set(0, 1, 0)
  spine.position.set(0, 0.4, 0.1)
  grip.position.set(0.3, 0.2, 0)
  still.position.set(0, 0.2, 0)
  hips.add(spine)
  spine.add(grip, still)
  const piece = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  const skeleton = new THREE.Skeleton([hips, spine, grip, still])
  root.add(hips, piece)
  piece.bind(skeleton)
  const weapon = new THREE.Group()
  const part = new THREE.Object3D()
  part.position.set(0.5, 0, 0)
  weapon.add(part)
  grip.add(weapon)
  group.add(root)
  players.add(group)
  scene.add(players)
  scene.updateMatrixWorld(true)
  const rig = { root } as unknown as SpartanRig
  return { scene, group, root, hips, spine, grip, weapon, part, rig }
}

/** Every visible-chain object's world matrix against its locals composed from the top. */
function expectRecomposed(scene: THREE.Object3D): number {
  let n = 0
  const check = (o: THREE.Object3D, want: THREE.Matrix4) => {
    const own = o.matrixWorldAutoUpdate ? want.clone().multiply(new THREE.Matrix4().compose(o.position, o.quaternion, o.scale)) : o.matrixWorld.clone()
    if (o.matrixWorldAutoUpdate) {
      expect(o.matrixWorld.elements.every((v, i) => Math.abs(v - own.elements[i]) < 1e-12), o.name || o.type).toBe(true)
      n++
    }
    // A frozen-world node's children are composed on its matrix as three composes them (parent world x local).
    const next = o.matrixWorldAutoUpdate ? own : o.matrixWorld.clone()
    for (const c of o.children) if (c.visible) check(c, next)
  }
  for (const c of scene.children) if (c.visible) check(c, new THREE.Matrix4())
  return n
}

describe('refreshed rigs (placeAvatars, then the walk)', () => {
  it('keeps a rig refreshed this frame, every world matrix equal to a full recompute, across moves, poses, flips and hides', () => {
    const t = avatar()
    let skipped = 0
    const frame = (place: () => void, refresh: boolean, after: () => void = () => {}) => {
      place()
      // placePlayer's aim lookAt brings the group's world up to date before the refresh.
      t.group.updateWorldMatrix(true, false)
      if (refresh) refreshSpartanMatrices(t.rig)
      after() // showWeapon: the weapon's local place, set after the refresh
      const before = skinning.rigBones
      updateVisibleMatrices(t.scene, false)
      skipped = skinning.rigBones - before
      return expectRecomposed(t.scene)
    }
    // Moved and posed, refreshed: the bones are kept (hips, spine, grip, still), the rest recomputed.
    expect(frame(() => { t.group.position.set(3, 0, 1); t.spine.rotation.x = 0.3 }, true, () => t.weapon.position.set(0.1, 0, 0))).toBeGreaterThan(5)
    expect(skipped).toBe(4)
    // A new pose and a new weapon place: still exact.
    frame(() => { t.group.position.set(4, 0, 1); t.spine.rotation.x = -0.2; t.root.rotation.y = 1 }, true, () => t.weapon.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.5))
    expect(skipped).toBe(4)
    // Not refreshed this frame (a pose changed without the refresh): the walk recomputes in full.
    frame(() => { t.spine.rotation.x = 0.7 }, false)
    expect(skipped).toBe(0)
    // Refreshed, then the group moved again before the draw: the parent's world differs, recomputed.
    frame(() => { t.spine.rotation.x = 0.1 }, true, () => { t.group.position.x += 1 })
    expect(skipped).toBe(0)
    // Refreshed, then the rig root's local changed (a crouch set late): recomputed.
    frame(() => {}, true, () => { t.root.position.y = -0.2 })
    expect(skipped).toBe(0)
    // Hidden: refreshed, not walked. Shown again with a new pose and a refresh: exact.
    frame(() => { t.root.visible = false; t.spine.rotation.x = 0.9 }, true)
    expect(skipped).toBe(0)
    frame(() => { t.root.visible = true; t.spine.rotation.x = -0.4; t.group.position.z = 7 }, true)
    expect(skipped).toBe(4)
    // Shown again without a refresh (the stamp is a frame old): recomputed in full.
    frame(() => { t.root.visible = false }, true)
    frame(() => { t.root.visible = true; t.spine.rotation.x = 0.2 }, false)
    expect(skipped).toBe(0)
    // The group hidden for a frame and shown: same.
    frame(() => { t.group.visible = false }, true)
    frame(() => { t.group.visible = true; t.hips.position.y = 1.1 }, true)
    expect(skipped).toBe(4)
  })

  it('the refresh brings up to date the bones alone: what hangs from them waits for the walk', () => {
    const t = avatar()
    const at = t.part.matrixWorld.clone()
    t.group.position.set(5, 0, 0)
    t.spine.rotation.x = 0.4
    t.group.updateWorldMatrix(true, false)
    refreshSpartanMatrices(t.rig)
    const want = t.spine.matrixWorld.clone().multiply(new THREE.Matrix4().compose(t.grip.position, t.grip.quaternion, t.grip.scale))
    expect(t.grip.matrixWorld.elements.every((v, i) => Math.abs(v - want.elements[i]) < 1e-12)).toBe(true)
    expect(t.part.matrixWorld.equals(at)).toBe(true)
    updateVisibleMatrices(t.scene, false)
    expect(t.part.matrixWorld.equals(at)).toBe(false)
    expectRecomposed(t.scene)
  })
})

/** scene > [moving > child, hidden > child, frozen > child] */
function tree() {
  const scene = new THREE.Scene()
  scene.matrixAutoUpdate = false
  const make = (name: string) => {
    const g = new THREE.Group()
    g.name = name
    const c = new THREE.Object3D()
    c.position.set(0, 1, 0)
    g.add(c)
    scene.add(g)
    return { g, c }
  }
  const moving = make('moving')
  const hidden = make('hidden')
  const frozen = make('frozen')
  scene.updateMatrixWorld(true)
  hidden.g.visible = false
  frozen.g.matrixWorldAutoUpdate = false
  return { scene, moving, hidden, frozen }
}

const y = (o: THREE.Object3D) => new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).y

describe('updateVisibleMatrices', () => {
  it('updates the visible moving objects, and neither hidden nor frozen subtrees', () => {
    const t = tree()
    for (const p of [t.moving, t.hidden, t.frozen]) p.g.position.y = 10
    updateVisibleMatrices(t.scene, false)
    expect(y(t.moving.c)).toBe(11)
    expect(y(t.hidden.c)).toBe(1)
    expect(y(t.frozen.c)).toBe(1)
    // Shown again, the hidden one is brought up to date by the next walk.
    t.hidden.g.visible = true
    updateVisibleMatrices(t.scene, false)
    expect(y(t.hidden.c)).toBe(11)
  })

  it('brings up to date the bones of a visible skinned mesh under a hidden node', () => {
    const scene = new THREE.Scene()
    const rig = new THREE.Group()
    const hiddenPiece = new THREE.Group()
    hiddenPiece.visible = false
    const bone = new THREE.Bone()
    bone.position.set(0, 2, 0)
    hiddenPiece.add(bone)
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3))
    const skin = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial())
    skin.bind(new THREE.Skeleton([bone]))
    rig.add(hiddenPiece, skin)
    scene.add(rig)
    rig.position.x = 7
    updateVisibleMatrices(scene, false)
    const p = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld)
    expect([p.x, p.y]).toEqual([7, 2])
  })

  it('matches three for the visible tree', () => {
    const a = tree()
    const b = tree()
    for (const t of [a, b]) {
      t.moving.g.rotation.z = 0.5
      t.moving.c.position.x = 2
    }
    updateVisibleMatrices(a.scene, false)
    b.scene.updateMatrixWorld()
    expect(a.moving.c.matrixWorld.equals(b.moving.c.matrixWorld)).toBe(true)
  })

  it("keeps a moved skinned mesh's bind inverse on its world matrix, as three does", () => {
    const make = () => {
      const scene = new THREE.Scene()
      const holder = new THREE.Group()
      const bone = new THREE.Bone()
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3))
      const skin = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial())
      holder.add(bone, skin)
      scene.add(holder)
      skin.bind(new THREE.Skeleton([bone]))
      // Bound at the origin, then carried away (the first-person rig follows the camera).
      holder.position.set(40, 3, -12)
      holder.rotation.y = 1.1
      return { scene, skin }
    }
    const a = make()
    const b = make()
    updateVisibleMatrices(a.scene, false)
    b.scene.updateMatrixWorld()
    expect(a.skin.bindMatrixInverse.equals(b.skin.bindMatrixInverse)).toBe(true)
    expect(a.skin.bindMatrixInverse.equals(new THREE.Matrix4().copy(a.skin.matrixWorld).invert())).toBe(true)
  })
})

describe('withMatricesOnce', () => {
  it('walks once, and the draw sees auto update off, restored after', () => {
    const t = tree()
    let during: boolean | null = null
    t.moving.g.position.y = 5
    withMatricesOnce(t.scene, () => { during = t.scene.matrixWorldAutoUpdate })
    expect(during).toBe(false)
    expect(t.scene.matrixWorldAutoUpdate).toBe(true)
    expect(y(t.moving.c)).toBe(6)
  })

  it('updates each skeleton once per drawn frame, from current bones; outside one, at every call', () => {
    const scene = new THREE.Scene()
    const bone = new THREE.Bone()
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3))
    const skin = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial())
    scene.add(bone, skin)
    scene.updateMatrixWorld()
    const skeleton = new THREE.Skeleton([bone])
    skin.bind(skeleton)
    const ty = () => skeleton.boneMatrices[13]
    // Outside a drawn frame: three's behavior, every call recomputes.
    const outside = skinning.updates
    bone.position.y = 1
    bone.updateMatrixWorld()
    skeleton.update()
    skeleton.update()
    expect(skinning.updates - outside).toBe(2)
    expect(ty()).toBe(1)
    // Inside one: the first call (any pass) recomputes from the walked bones, the others are spared.
    bone.position.y = 3
    expect(drawStamp()).toBe(0)
    withMatricesOnce(scene, () => {
      expect(drawStamp()).not.toBe(0)
      skeleton.update()
      expect(ty()).toBe(3)
      skeleton.update()
      skeleton.update()
    })
    expect(drawStamp()).toBe(0)
    expect(skinning.lastUpdates).toBe(1)
    expect(skinning.lastSkipped).toBe(2)
    // The next drawn frame updates again.
    bone.position.y = 5
    withMatricesOnce(scene, () => skeleton.update())
    expect(ty()).toBe(5)
    expect(skinning.lastUpdates).toBe(1)
  })
})

describe('skinPlain', () => {
  const three = (THREE.Skeleton.prototype as unknown as Record<symbol, (this: THREE.Skeleton) => void>)[Symbol.for('it3dSkeletonUpdate')]
  const made = (scaled = false) => {
    const bones: THREE.Bone[] = []
    for (let i = 0; i < 40; i++) {
      const b = new THREE.Bone()
      b.position.set(Math.sin(i), i / 9, Math.cos(i * 3))
      b.rotation.set(i, i / 3, -i / 7)
      if (scaled) b.scale.setScalar(1 + (i % 3) / 10)
      if (i > 0) bones[i >> 1].add(b)
      bones.push(b)
    }
    bones[0].updateMatrixWorld(true)
    // Served inverses are 32-bit numbers with an exact last row.
    const inverses = bones.map((b) => { const m = b.matrixWorld.clone().invert(); m.elements.forEach((x, i) => { m.elements[i] = i % 4 === 3 ? (i === 15 ? 1 : 0) : Math.fround(x) }); return m })
    return new THREE.Skeleton(bones, inverses)
  }
  it('writes the numbers three writes, to the bit', () => {
    for (const scaled of [false, true]) {
      const s = made(scaled)
      for (let f = 0; f < 5; f++) {
        s.bones.forEach((b, i) => { b.rotation.x += 0.1 * i; b.position.y += 0.01 })
        s.bones[0].updateMatrixWorld(true)
        expect(skinPlain(s)).toBe(true)
        const ours = Array.from(s.boneMatrices, (x) => x + 0)
        three.call(s)
        expect(ours).toEqual(Array.from(s.boneMatrices, (x) => x + 0))
      }
    }
  })
  it('leaves a skeleton whose inverses are not plain placements to three', () => {
    const s = made()
    s.boneInverses[7].elements[15] = 0.5
    expect(skinPlain(s)).toBe(false)
  })
  it('follows a skeleton given other inverses', () => {
    const s = made()
    skinPlain(s)
    s.boneInverses = s.boneInverses.map((m) => { const c = m.clone(); c.elements[12] += 1; return c })
    skinPlain(s)
    const ours = Array.from(s.boneMatrices, (x) => x + 0)
    three.call(s)
    expect(ours).toEqual(Array.from(s.boneMatrices, (x) => x + 0))
  })
})
