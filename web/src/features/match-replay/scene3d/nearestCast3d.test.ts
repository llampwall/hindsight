// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** nearestCast3d.test.ts — the early stop answers exactly what a full `intersectObjects` answers. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'
import { NearestCaster } from './nearestCast3d'
import { Ground } from './actionKit'

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree
THREE.Mesh.prototype.raycast = acceleratedRaycast

/** A seeded scene: overlapping, nested, stacked, coplanar twins, a far wall, a mover, an instanced mesh. */
function scene(seed0: number): { objects: THREE.Object3D[]; mover: THREE.Group; rand: () => number } {
  let seed = seed0
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
  const objects: THREE.Object3D[] = []
  const bvh = (g: THREE.BufferGeometry) => { g.computeBoundsTree(); return g }
  // Overlapping and rotated, scaled pieces.
  for (let n = 0; n < 120; n++) {
    const m = new THREE.Mesh(bvh(new THREE.BoxGeometry(0.3 + rand() * 3, 0.3 + rand() * 3, 0.3 + rand() * 3)), material)
    m.position.set(rand() * 40 - 20, rand() * 8, rand() * 40 - 20)
    m.rotation.set(rand() * 3, rand() * 3, rand() * 3)
    m.scale.setScalar(0.5 + rand() * 1.5)
    objects.push(m)
  }
  // Nested: a small box inside a big one, and a sphere inside it.
  objects.push(new THREE.Mesh(bvh(new THREE.BoxGeometry(10, 10, 10)), material))
  objects.push(new THREE.Mesh(bvh(new THREE.BoxGeometry(2, 2, 2)), material))
  objects.push(new THREE.Mesh(bvh(new THREE.SphereGeometry(0.7, 12, 8)), material))
  // Slabs behind one another, and coplanar twins (a tie: the earlier one wins).
  for (let n = 0; n < 3; n++) {
    const slab = new THREE.Mesh(bvh(new THREE.PlaneGeometry(50, 50).rotateX(-Math.PI / 2)), material)
    slab.position.y = n * 3
    objects.push(slab)
  }
  const twin = new THREE.Mesh(bvh(new THREE.PlaneGeometry(50, 50).rotateX(-Math.PI / 2)), material)
  twin.position.y = 3
  objects.push(twin)
  // A wall far out (beyond most rays' far), and one no ray reaches.
  const far = new THREE.Mesh(bvh(new THREE.PlaneGeometry(200, 200)), material)
  far.position.z = -90
  objects.push(far)
  const away = new THREE.Mesh(bvh(new THREE.BoxGeometry(1, 1, 1)), material)
  away.position.set(500, 500, 500)
  objects.push(away)
  // A motion node's child, moved after the first cast.
  const mover = new THREE.Group()
  mover.userData.levelupMotion = { period: 2, times: [0, 1], offsets: [0, 1] }
  const moving = new THREE.Mesh(bvh(new THREE.BoxGeometry(3, 3, 3)), material)
  mover.add(moving)
  objects.push(moving)
  // An instanced mesh (never skipped).
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1.5, 1.5, 1.5), material, 4)
  for (let i = 0; i < 4; i++) inst.setMatrixAt(i, new THREE.Matrix4().makeTranslation(rand() * 20 - 10, rand() * 6, rand() * 20 - 10))
  objects.push(inst)
  // Tied in a group transform, so matrixWorld is not identity.
  const root = new THREE.Group()
  root.position.set(3, -1, 2)
  root.rotation.y = 0.3
  for (const o of objects) if (!o.parent) root.add(o)
  root.add(mover)
  root.updateMatrixWorld(true)
  return { objects, mover, rand }
}

describe('NearestCaster', () => {
  it('returns exactly the full cast: point, face, normal, object, or null, over seeded rays', () => {
    const { objects, mover, rand } = scene(0x9e3779b9)
    const caster = new NearestCaster(objects)
    const raycaster = new THREE.Raycaster()
    raycaster.firstHitOnly = true
    const from = new THREE.Vector3()
    const dir = new THREE.Vector3()
    let hits = 0
    let misses = 0
    let visited = 0
    const rays = 600
    for (let n = 0; n < rays; n++) {
      if (n === 300) { mover.position.set(rand() * 10, 2, rand() * 10); mover.updateMatrixWorld(true) }
      from.set(rand() * 50 - 25, rand() * 12 - 2, rand() * 50 - 25)
      // Every fifth ray straight down (the floor casts), the rest any way.
      if (n % 5 === 0) dir.set(0, -1, 0)
      else dir.set(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).normalize()
      raycaster.set(from, dir)
      raycaster.far = n % 7 === 0 ? Infinity : 1 + rand() * 80
      const old = raycaster.intersectObjects(objects, false)[0] ?? null
      expect(caster.occludes(raycaster)).toBe(old !== null)
      const neu = caster.cast(raycaster)
      visited += caster.visited
      if (old === null) { expect(neu).toBeNull(); misses++; continue }
      hits++
      expect(neu).not.toBeNull()
      expect(neu!.object).toBe(old.object)
      expect(neu!.distance).toBe(old.distance)
      expect(neu!.point.toArray()).toEqual(old.point.toArray())
      expect(neu!.faceIndex).toBe(old.faceIndex)
      expect(neu!.instanceId).toBe(old.instanceId)
      expect(neu!.face?.normal.toArray()).toEqual(old.face?.normal.toArray())
    }
    expect(hits).toBeGreaterThan(200)
    expect(misses).toBeGreaterThan(5)
    // The early stop raycasts far fewer than the 133 objects a full cast raycasts.
    expect(visited / rays).toBeLessThan(40)
  })

  it('an aim held on a wall asks that wall first, and answers as the full cast wherever it goes next', () => {
    const { objects, mover, rand } = scene(0x51ed270b)
    const caster = new NearestCaster(objects)
    const raycaster = new THREE.Raycaster()
    raycaster.firstHitOnly = true
    const from = new THREE.Vector3(), dir = new THREE.Vector3(), aim = new THREE.Vector3()
    let blocked = 0, free = 0, again = 0, asked = 0
    for (let n = 0; n < 900; n++) {
      // Thirty frames of an aim that drifts a little, then a jump somewhere else; the mover goes on moving.
      if (n % 30 === 0) { from.set(rand() * 50 - 25, rand() * 12 - 2, rand() * 50 - 25); aim.set(rand() * 2 - 1, rand() * 1.2 - 0.6, rand() * 2 - 1) }
      aim.x += (rand() - 0.5) * 0.02; aim.z += (rand() - 0.5) * 0.02
      mover.position.set(Math.sin(n / 9) * 8, 2, Math.cos(n / 7) * 8); mover.updateMatrixWorld(true)
      raycaster.set(from, dir.copy(aim).normalize())
      raycaster.far = 2 + (n % 30) * 0.8
      const old = raycaster.intersectObjects(objects, false).length > 0
      const before = asked
      expect(caster.occludes(raycaster)).toBe(old)
      asked += caster.visited
      if (old) { blocked++; if (asked - before === 1) again++ } else free++
    }
    expect(blocked).toBeGreaterThan(200)
    expect(free).toBeGreaterThan(100)
    // Most blocked tests ask one object.
    expect(again / blocked).toBeGreaterThan(0.8)
  })

  it('a tie between coplanar twins goes to the earlier one, as three sorts it', () => {
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    const a = new THREE.Mesh(new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2), material)
    const b = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), material)
    a.geometry.computeBoundsTree()
    b.geometry.computeBoundsTree()
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0.1, 5, 0.2), new THREE.Vector3(0, -1, 0))
    raycaster.firstHitOnly = true
    for (const list of [[a, b], [b, a]]) {
      const old = raycaster.intersectObjects(list, false)[0]
      expect(new NearestCaster(list).cast(raycaster)?.object).toBe(old.object)
      expect(old.object).toBe(list[0])
    }
  })
})

describe('rayVerify', () => {
  afterEach(() => {
    delete window.__it3dPerfToggles
    delete window.__it3dRayVerify
    vi.restoreAllMocks()
  })

  it('off, records nothing; on, checks every Ground cast and records a difference, returning the full cast', () => {
    const { objects } = scene(0x1234567)
    const ground = new Ground(objects, 20)
    const from = new THREE.Vector3(0, 15, 0)
    const down = new THREE.Vector3(0, -1, 0)
    const plain = ground.hit(from, down, 100)
    expect(window.__it3dRayVerify).toBeUndefined()

    window.__it3dPerfToggles = { rayVerify: true }
    expect(ground.hit(from, down, 100)?.toArray()).toEqual(plain?.toArray())
    ground.hitFace(from, down, 100)
    expect(ground.occluded(from, down, 100)).toBe(true)
    expect(window.__it3dRayVerify).toMatchObject({ casts: 3, mismatches: 0, sameRay: 2, samples: [] })

    // A broken early stop: the mismatch is recorded, and the cast still answers the full cast's hit.
    vi.spyOn(NearestCaster.prototype, 'cast').mockReturnValue(null)
    const face = ground.hitFace(from, down, 100)
    expect(face?.point.toArray()).toEqual(plain?.toArray())
    const stats = window.__it3dRayVerify!
    expect(stats.mismatches).toBe(1)
    expect(stats.samples[0]).toMatchObject({ origin: [0, 15, 0], dir: [0, -1, 0], far: 100, newPoint: null, newFace: null, newMesh: null })
    expect(stats.samples[0].oldPoint).toEqual(plain?.toArray())
  })
})
