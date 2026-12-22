// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { cullUnits, mapCullState, registerCullBatch, unregisterCullBatch, type CullTarget } from './mapCull3d'
import { cullPieces, hiddenDraws, isPiece, noteSibling, showHidden, withoutHidden } from './mapPieces3d'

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
