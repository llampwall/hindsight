// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { cullUnits, mapCullState, withMainScenePass } from './mapCull3d'
import { CELLS_MIN_TRIANGLES, drawByCell, geometryCells, JOIN_GAP, orderByCell, shareCells, visibleRanges, type CellDraw } from './mapCells3d'

/** A floor of small triangles over 40 x 40 m, scattered so the index order is not the cell order. */
function floor(triangles: number, order: 'scattered' | 'plain' = 'scattered'): THREE.BufferGeometry {
  const position = new Float32Array(triangles * 9)
  for (let t = 0; t < triangles; t++) {
    const s = order === 'scattered' ? (t * 7919) % triangles : t
    const x = (s % 200) * 0.2
    const y = (Math.floor(s / 200) % 200) * 0.2
    position.set([x, y, 0, x + 0.1, y, 0, x, y + 0.1, 0], t * 9)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(position, 3))
  g.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: triangles * 3 }, (_, i) => i), 1))
  g.computeBoundingBox()
  return g
}

const triples = (a: ArrayLike<number>) => {
  const out: string[] = []
  for (let i = 0; i < a.length; i += 3) out.push(`${a[i]},${a[i + 1]},${a[i + 2]}`)
  return out
}

/** Enough triangles to be split, over the floor's whole 200 x 200 grid. */
const N = Math.max(CELLS_MIN_TRIANGLES + 100, 40_000)

describe('orderByCell', () => {
  it('keeps every triangle once, in ranges that cover the index, inside their boxes', () => {
    const g = floor(N)
    const before = triples(g.index!.array)
    const cells = orderByCell(g, 2)!
    const after = triples(g.index!.array)
    expect([...after].sort()).toEqual([...before].sort())
    expect(cells.keys.length).toBeGreaterThan(300)
    expect(new Set(cells.keys).size).toBe(cells.keys.length)
    let at = 0
    let outside = 0
    let misplaced = 0
    const p = g.getAttribute('position')
    for (let c = 0; c < cells.keys.length; c++) {
      if (cells.starts[c] !== at) misplaced++
      for (let i = at; i < at + cells.counts[c]; i++) {
        const v = g.index!.getX(i)
        for (let d = 0; d < 3; d++) {
          const w = p.getComponent(v, d)
          if (w < cells.boxes[c * 6 + d] || w > cells.boxes[c * 6 + 3 + d]) outside++
        }
      }
      at += cells.counts[c]
    }
    expect([misplaced, outside]).toEqual([0, 0])
    expect(at).toBe(N * 3)
    expect(geometryCells(g)).toBe(cells)
  })

  it('keeps the order of the triangles of one cell', () => {
    const g = floor(N)
    const cells = orderByCell(g, 2)!
    let swapped = 0
    for (let c = 0; c < cells.keys.length; c++) {
      for (let i = cells.starts[c] + 3; i < cells.starts[c] + cells.counts[c]; i += 3) {
        if (g.index!.getX(i) <= g.index!.getX(i - 3)) swapped++
      }
    }
    expect(swapped).toBe(0)
  })

  it('reads normalized positions at their value', () => {
    const stored = floor(N)
    const source = stored.getAttribute('position').array
    stored.setAttribute('position', new THREE.BufferAttribute(Int16Array.from(source, (v) => Math.round((v / 41) * 32767)), 3, true))
    stored.computeBoundingBox()
    const cells = orderByCell(stored, 2 / 41)!
    let top = 0
    for (let c = 0; c < cells.keys.length; c++) top = Math.max(top, cells.boxes[c * 6 + 3])
    expect(top).toBeGreaterThan(0.9)
    expect(top).toBeLessThanOrEqual(1)
    expect(cells.keys.length).toBeGreaterThan(300)
  })

  it('leaves a small mesh alone', () => {
    const g = floor(100)
    const index = g.index!.array
    expect(orderByCell(g, 2)).toBeNull()
    expect(g.index!.array).toBe(index)
  })
})

describe('visibleRanges', () => {
  const range = (n: number) => ({ starts: new Int32Array(n), counts: new Int32Array(n), n: 0, drawn: 0 })

  it('joins neighbours and short gaps, and leaves long ones out', () => {
    const counts = Uint32Array.from([30, JOIN_GAP - 3, 60, JOIN_GAP + 3, 90])
    const starts = new Uint32Array(5)
    for (let i = 1; i < 5; i++) starts[i] = starts[i - 1] + counts[i - 1]
    const unitOf = Int32Array.from([0, 1, 2, 3, 4])
    const r = visibleRanges({ starts, counts }, unitOf, Uint8Array.from([1, 0, 1, 0, 1]), range(5))
    expect(r.n).toBe(2)
    expect([r.starts[0], r.counts[0]]).toEqual([0, starts[2] + 60])
    expect([r.starts[1], r.counts[1]]).toEqual([starts[4], 90])
    expect(r.drawn).toBe(starts[2] + 60 + 90)
  })

  it('is empty with nothing visible', () => {
    expect(visibleRanges({ starts: Uint32Array.from([0]), counts: Uint32Array.from([3]) }, Int32Array.from([0]), Uint8Array.from([0]), range(1)).n).toBe(0)
  })
})

describe('drawByCell', () => {
  const draws: CellDraw[] = []
  const was = { ...mapCullState }
  afterEach(() => {
    for (const d of draws.splice(0)) d.dispose()
    Object.assign(mapCullState, was)
  })

  function placed() {
    const g = floor(N)
    orderByCell(g, 2)
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
    const draw = drawByCell(mesh)!
    draws.push(draw)
    const multiDrawElementsWEBGL = vi.fn()
    const renderer = {
      getContext: () => ({ TRIANGLES: 4, UNSIGNED_INT: 5125, UNSIGNED_SHORT: 5123, drawElements: vi.fn() }),
      extensions: { get: () => ({ multiDrawElementsWEBGL }) },
      info: { update: vi.fn() },
    } as unknown as THREE.WebGLRenderer
    /** One draw as three makes it: the range its own draw reads, between the two hooks. */
    const render = (m: THREE.Mesh = mesh) => {
      const args = [renderer, new THREE.Scene(), new THREE.Camera(), m.geometry, m.material as THREE.Material, null as unknown as THREE.Group] as const
      m.onBeforeRender(...args)
      const range = { ...m.geometry.drawRange }
      m.onAfterRender(...args)
      return range
    }
    return { mesh, draw, render, multiDrawElementsWEBGL }
  }

  it('draws whole while every cell is visible, and outside the scene pass', () => {
    const { render, multiDrawElementsWEBGL } = placed()
    mapCullState.enabled = true
    expect(withMainScenePass(() => render()).count).toBe(Infinity)
    cullUnits.setAll(false)
    expect(render().count).toBe(Infinity)
    expect(multiDrawElementsWEBGL).not.toHaveBeenCalled()
  })

  it('draws the visible cells: the first range by three, the others in one call, and gives the range back', () => {
    const { mesh, draw, render, multiDrawElementsWEBGL } = placed()
    mapCullState.enabled = true
    cullUnits.setAll(false)
    for (const u of [3, 100, 250]) cullUnits.setVisible(u, true)
    const first = withMainScenePass(() => render())
    const r = draw.current()
    const cells = geometryCells(mesh.geometry)!
    expect(r.n).toBe(3)
    expect(r.drawn).toBe(cells.counts[3] + cells.counts[100] + cells.counts[250])
    expect(first).toEqual({ start: cells.starts[3], count: cells.counts[3] })
    expect(multiDrawElementsWEBGL).toHaveBeenCalledTimes(1)
    const [, counts, from, , offsets, , n] = multiDrawElementsWEBGL.mock.calls[0]
    expect([from, n]).toEqual([1, 2])
    expect([counts[1], offsets[1]]).toEqual([cells.counts[100], cells.starts[100] * 4])
    expect(mesh.geometry.drawRange.count).toBe(Infinity)
  })

  it('draws nothing with nothing visible, and whole while the export captures', () => {
    const { render } = placed()
    mapCullState.enabled = true
    cullUnits.setAll(false)
    expect(withMainScenePass(() => render()).count).toBe(0)
    mapCullState.capturing = true
    expect(withMainScenePass(() => render()).count).toBe(Infinity)
  })

  it('shares its ranges with the prepass, and its units with a back over the same cells', () => {
    const { mesh, render } = placed()
    const units = cullUnits.size
    const back = new THREE.Mesh(floor(N, 'plain'), new THREE.MeshBasicMaterial())
    orderByCell(back.geometry, 2)
    draws.push(drawByCell(back)!)
    expect(cullUnits.size).toBe(units)
    const sibling = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial())
    shareCells(mesh, sibling)
    mapCullState.enabled = true
    cullUnits.setAll(false)
    cullUnits.setVisible(7, true)
    expect(withMainScenePass(() => render(sibling))).toEqual(withMainScenePass(() => render()))
  })
})
