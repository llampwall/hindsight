// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** depthOnce3d.test.ts: which materials skip their second depth write, and that every write comes back. */
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { depthKnown, depthOnceHook, depthOnceState, withDepthOnce } from './depthOnce3d'
import { buildDepthPrepass } from './depthPrepass3d'

const box = () => new THREE.BoxGeometry()
const item = (object: THREE.Mesh) => ({ object, material: object.material as THREE.Material })

/** `sources` under one root with their depth copies, and the opaque list a render of them holds. */
function placed(...sources: THREE.Mesh[]) {
  const root = new THREE.Group()
  root.add(...sources)
  const prepass = buildDepthPrepass(sources)
  root.updateMatrixWorld(true)
  return { copies: prepass.meshes, list: [...prepass.meshes, ...sources].map(item) }
}

/** A renderer that answers with `list` as the render's own. */
const renderer = (list: { object: THREE.Mesh; material: THREE.Material }[]) => ({ renderLists: { get: () => ({ opaque: list }) } }) as unknown as THREE.WebGLRenderer

afterEach(() => { depthOnceState.on = true })

describe('depthKnown', () => {
  it('names a material whose every draw has its copy in the list', () => {
    const m = new THREE.MeshStandardMaterial()
    const { list } = placed(new THREE.Mesh(box(), m), new THREE.Mesh(box(), m))
    expect([...depthKnown(list)]).toEqual([m])
  })

  it('leaves a material that one draw without a copy shares', () => {
    const shared = new THREE.MeshStandardMaterial(), own = new THREE.MeshStandardMaterial()
    const { list } = placed(new THREE.Mesh(box(), shared), new THREE.Mesh(box(), own))
    list.push(item(new THREE.Mesh(box(), shared)))
    expect([...depthKnown(list)]).toEqual([own])
  })

  it('leaves a material whose copy is not drawn, stands elsewhere or draws another count', () => {
    const a = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
    const hidden = placed(a)
    expect(depthKnown(hidden.list.filter((i) => i.object !== hidden.copies[0])).size).toBe(0)

    const moved = placed(new THREE.Mesh(box(), new THREE.MeshStandardMaterial()))
    moved.list[1].object.matrixWorld.makeTranslation(1, 0, 0)
    expect(depthKnown(moved.list).size).toBe(0)

    const crowd = new THREE.InstancedMesh(box(), new THREE.MeshStandardMaterial(), 3)
    const counted = placed(crowd)
    expect(depthKnown(counted.list).size).toBe(1)
    crowd.count = 2
    expect(depthKnown(counted.list).size).toBe(0)
  })

  it('leaves a surface that now has holes, a bias or two sides', () => {
    for (const change of [{ alphaTest: 0.5 }, { polygonOffset: true }, { side: THREE.DoubleSide }, { depthFunc: THREE.AlwaysDepth }]) {
      const mesh = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
      const { list } = placed(mesh)
      Object.assign(mesh.material, change)
      expect(depthKnown(list).size).toBe(0)
    }
  })
})

describe('a cutout with a copy that cuts its holes', () => {
  const grass = () => {
    const m = new THREE.MeshStandardMaterial({ alphaTest: 0.5, side: THREE.DoubleSide })
    const patch = new THREE.InstancedMesh(box(), m, 3)
    patch.customDepthMaterial = new THREE.MeshDepthMaterial()
    const root = new THREE.Group()
    root.add(patch)
    const { meshes } = buildDepthPrepass([], [patch])
    root.updateMatrixWorld(true)
    return { patch, m, copies: meshes, list: [...meshes, patch].map(item) }
  }

  it('is lit at exactly the depth drawn, without writing it, and gets both back', () => {
    const { m, copies, list } = grass()
    expect([...depthKnown(list)]).toEqual([m])
    withDepthOnce(() => {
      depthOnceHook(renderer(list), new THREE.Scene())
      expect([m.depthWrite, m.depthFunc]).toEqual([false, THREE.EqualDepth])
    })
    expect([m.depthWrite, m.depthFunc]).toEqual([true, THREE.LessEqualDepth])
    expect(copies).toHaveLength(1)
  })

  it('draws as before when one patch has no copy in the list', () => {
    const { patch, m, list } = grass()
    list.push(item(new THREE.InstancedMesh(patch.geometry, m, 1)))
    expect(depthKnown(list).size).toBe(0)
  })
})

describe('withDepthOnce', () => {
  it('stops the write from the first copy drawn to the end of the pass, also when the render throws', () => {
    const mesh = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
    const { copies, list } = placed(mesh)
    const m = mesh.material as THREE.Material, r = renderer(list), scene = new THREE.Scene()
    const drawCopy = () => (copies[0].material as THREE.Material).onBeforeRender(r, scene, new THREE.Camera(), mesh.geometry, copies[0], null as unknown as THREE.Group)
    withDepthOnce(() => { expect(m.depthWrite).toBe(true); drawCopy(); expect(m.depthWrite).toBe(false) })
    expect(m.depthWrite).toBe(true)
    expect(depthOnceState.skipped).toBe(1)
    expect(() => withDepthOnce(() => { drawCopy(); throw new Error('lost') })).toThrow('lost')
    expect(m.depthWrite).toBe(true)
  })

  it('does nothing outside the pass or with the knob off', () => {
    const mesh = new THREE.Mesh(box(), new THREE.MeshStandardMaterial())
    const { list } = placed(mesh)
    const m = mesh.material as THREE.Material, scene = new THREE.Scene()
    depthOnceHook(renderer(list), scene)
    expect(m.depthWrite).toBe(true)
    depthOnceState.on = false
    withDepthOnce(() => { depthOnceHook(renderer(list), scene); expect(m.depthWrite).toBe(true) })
  })
})