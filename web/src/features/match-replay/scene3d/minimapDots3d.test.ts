// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { expect, it } from 'vitest'

import { minimapDots } from './minimapDots3d'

function example(max = 32) {
  const disc = new THREE.CircleGeometry(1, 20)
  const wedge = new THREE.BufferGeometry()
  wedge.setAttribute('position', new THREE.Float32BufferAttribute([-0.6, 0.5, 0, 0.6, 0.5, 0, 0, 1.9, 0], 3))
  const dot = (color: number, opacity: number) => {
    const material = new THREE.MeshBasicMaterial({ color, opacity })
    const halo = new THREE.Mesh(disc, new THREE.MeshBasicMaterial({ color: 0x242a36 }))
    const body = new THREE.Mesh(disc, material)
    const arrow = new THREE.Mesh(wedge, material)
    arrow.rotation.z = opacity
    for (const m of [halo, body, arrow]) {
      m.position.set(0.15, 0.17, 0)
      m.scale.setScalar(m === halo ? 0.028 : 0.02)
    }
    return { halo, disc: body, wedge: arrow, material }
  }
  const a = dot(0x15a0ff, 0.4), b = dot(0xff0025, 1)
  const dots = new Map([['a', a], ['b', b]])
  return { a, b, dots, ...minimapDots(disc, wedge, max) }
}

it('keeps every visible triangle, tint, opacity and transform in transparent order, including overlapping dots', () => {
  const { a, b, dots, mesh, update, dispose } = example()
  const order = [a.halo, b.halo, a.disc, a.wedge, b.disc, b.wedge]
  update(dots, true)
  expect(mesh.count).toBe(6)
  const g = mesh.geometry
  const attrs = g.attributes
  for (const [i, shape] of order.entries()) {
    expect(shape.visible).toBe(false)
    const m = shape.material
    expect([...attrs.color.array.slice(i * 4, i * 4 + 4)]).toEqual([...m.color.toArray(), m.opacity].map(Math.fround))
    expect([...mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16)]).toEqual(shape.matrix.elements.map(Math.fround))
    const p = attrs.isWedge.getX(i) ? attrs.wedgePosition : attrs.position
    const xyz = (id: number) => [p.getX(id), p.getY(id), p.getZ(id)]
    const tris: number[] = []
    for (let j = 0; j < g.index!.count; j += 3) {
      const u = xyz(g.index!.getX(j)), v = xyz(g.index!.getX(j + 1))
      if (u.some((c, k) => c !== v[k])) tris.push(...u, ...v, ...xyz(g.index!.getX(j + 2)))
    }
    const src = shape.geometry.index ? shape.geometry.toNonIndexed() : shape.geometry
    expect(tris).toEqual(Array.from(src.attributes.position.array))
  }
  b.disc.visible = b.wedge.visible = true
  update(dots, true)
  expect(mesh.count).toBe(2)
  update(dots, true)
  expect(mesh.visible).toBe(false)
  dispose()
})

it('leaves individual dots visible when off or over capacity', () => {
  for (const on of [false, true]) {
    const { a, b, dots, mesh, update, dispose } = example(on ? 1 : 2)
    update(dots, on)
    expect(mesh.visible).toBe(false)
    expect([a.halo, a.disc, a.wedge, b.halo, b.disc, b.wedge].every(m => m.visible)).toBe(true)
    dispose()
  }
})
