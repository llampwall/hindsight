// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { cullUnits, mapCullState, registerCullBatch, unregisterCullBatch, type CullTarget } from './mapCull3d'
import { cullPieces, cullSpots, hiddenDraws, isPiece, noteSibling, showHidden, withoutHidden } from './mapPieces3d'

const box = () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())

const removals: (() => void)[] = []
const was = { ...mapCullState }
afterEach(() => {
  for (const r of removals.splice(0)) r()
  Object.assign(mapCullState, was)
  delete window.__it3dMapPieces
})

function placed(...meshes: THREE.Object3D[]) {
  const root = new THREE.Group()
  root.add(...meshes)
  root.updateMatrixWorld(true)
  removals.push(cullPieces(root, 'test'))
  mapCullState.enabled = true
  return root
}
const unit = (m: THREE.Mesh) => cullUnits.keys.indexOf(`piece|${m.uuid}`)

describe('isPiece', () => {
  it('takes a plain culled mesh and leaves the others', () => {
    expect(isPiece(box())).toBe(true)
    const always = box()
    always.frustumCulled = false
    const through = box()
    ;(through.material as THREE.Material).depthTest = false
    const moving = new THREE.Group()
    moving.userData.levelupMotion = { period: 2, times: [0, 1], offsets: [[0, 0, 0], [0, 0, 1]], phase: 0 }
    const moved = box()
    moving.add(moved)
    const instanced = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2)
    expect([always, through, instanced, new THREE.Group()].map(isPiece)).toEqual([false, false, false, false])
    expect(isPiece(moved)).toBe(false)
  })
})

describe('withoutHidden', () => {
  it('takes a hidden piece off its layers for the render only, its children left drawn', () => {
    const near = box()
    const walled = box()
    walled.layers.set(2)
    const child = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    walled.add(child)
    placed(near, walled)
    cullUnits.setVisible(unit(walled), false)
    const seen = withoutHidden(() => [near, walled, child].map((o) => o.layers.mask))
    expect(seen).toEqual([1, 0, 1])
    expect(walled.layers.mask).toBe(1 << 2)
  })

  it('gives the layers back when the shadow pass asks, and after a render that throws', () => {
    const walled = box()
    placed(walled)
    cullUnits.setVisible(unit(walled), false)
    expect(withoutHidden(() => { showHidden(); return walled.layers.mask })).toBe(1)
    expect(() => withoutHidden(() => { throw new Error('x') })).toThrow()
    expect(walled.layers.mask).toBe(1)
  })

  it('leaves everything on while the cull is off, the export captures or the switch says so', () => {
    const walled = box()
    placed(walled)
    cullUnits.setVisible(unit(walled), false)
    const mask = () => withoutHidden(() => walled.layers.mask)
    expect(mask()).toBe(0)
    mapCullState.capturing = true
    expect(mask()).toBe(1)
    mapCullState.capturing = false
    mapCullState.enabled = false
    expect(mask()).toBe(1)
    mapCullState.enabled = true
    window.__it3dMapPieces = false
    expect(mask()).toBe(1)
  })

  it('leaves out a batch and its siblings only when none of its units is visible', () => {
    const batch = new THREE.BatchedMesh(2, 8, 8, new THREE.MeshBasicMaterial())
    const back = box()
    const target = batch as unknown as CullTarget
    removals.push(noteSibling(batch, back), () => unregisterCullBatch(target))
    const units = registerCullBatch(target, 'b', { keys: ['b0', 'b1'], triangles: new Uint32Array(2), boxes: new Float32Array(12) })
    cullUnits.setVisible(units[0], false)
    expect(hiddenDraws()).toEqual([])
    cullUnits.setVisible(units[1], false)
    expect(hiddenDraws()).toEqual([batch, back])
    cullUnits.setVisible(units[0], true)
    expect(hiddenDraws()).toEqual([])
  })
})

describe('cullSpots', () => {
  const at = (x: number) => new THREE.Box3(new THREE.Vector3(x - 1, -1, -1), new THREE.Vector3(x + 1, 1, 1))
  const spotsAt = (...xs: number[]) => {
    const spots = cullSpots('spots', xs.map(at))
    removals.push(() => spots.dispose())
    mapCullState.enabled = true
    return spots
  }
  const unitAt = (x: number) => cullUnits.keys.indexOf(`spot|spots|${[x - 1, -1, -1, x + 1, 1, 1].join()}`)

  it('leaves out all that stands at a hidden place, but not what draws through walls', () => {
    const rack = new THREE.Group()
    const door = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    const marker = box()
    ;(marker.material as THREE.Material).depthTest = false
    rack.add(door, marker)
    const spots = spotsAt(0, 10)
    spots.set(0, rack)
    const masks = () => withoutHidden(() => [door.layers.mask, marker.layers.mask])
    cullUnits.setVisible(unitAt(10), false)
    expect(masks()).toEqual([1, 1])
    cullUnits.setVisible(unitAt(0), false)
    expect(masks()).toEqual([0, 1])
    expect(door.layers.mask).toBe(1)
    spots.clear()
    expect(masks()).toEqual([1, 1])
  })

  it('draws an item that reaches out of its place: moved off it, or scaled past it', () => {
    const source = box()
    source.scale.setScalar(0.5)
    const copy = source.clone()
    const spots = spotsAt(20)
    cullUnits.setVisible(unitAt(20), false)
    const mask = () => {
      spots.place(0, copy, source)
      return withoutHidden(() => copy.layers.mask)
    }
    copy.position.set(20, 0, 0)
    expect(mask()).toBe(0)
    copy.position.x = 20.8
    expect(mask()).toBe(1)
    copy.position.x = 20
    copy.scale.setScalar(2.5)
    expect(mask()).toBe(1)
  })

  it('gives a layer made again its places back', () => {
    const first = cullSpots('spots', [at(30)])
    spotsAt(40)
    const size = cullUnits.size
    first.dispose()
    spotsAt(30)
    expect(cullUnits.size).toBe(size)
  })
})

describe('noteSibling', () => {
  it('does not keep a map batch whose sibling is never taken back', async () => {
    setFlagsFromString('--expose_gc')
    const collect = runInNewContext('gc') as () => void
    const note = () => {
      const source = box()
      const sibling = box()
      sibling.userData.source = source
      noteSibling(source, sibling)
      return new WeakRef(source)
    }
    const gone = note()
    for (let i = 0; i < 5 && gone.deref(); i++) {
      await new Promise((r) => setTimeout(r, 0))
      collect()
    }
    expect(gone.deref()).toBeUndefined()
  })
})
