// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { BackSeen, buildCellGrid, buildCellGridYielding, cellKeyOf, censusCamera, censusSize, CensusGate, decodeId, encodeId, idsInPixels, withTimeout } from './mapCensus3d'

function surface(points: number[][], index: number[], matrix = new THREE.Matrix4()) {
  return { position: new THREE.BufferAttribute(new Float32Array(points.flat()), 3), index, matrixWorld: matrix }
}

describe('mapCensus3d pure parts', () => {
  it('encodes and decodes ids through RGB bytes', () => {
    for (const id of [1, 255, 256, 65535, 70000, (1 << 24) - 1]) {
      const [r, g, b] = encodeId(id)
      expect(decodeId(r, g, b)).toBe(id)
    }
    const pixels = new Uint8Array([0, 0, 0, 0, ...encodeId(7), 255, ...encodeId(300), 255, ...encodeId(7), 255])
    expect([...idsInPixels(pixels)].sort((a, b) => a - b)).toEqual([7, 300])
  })

  it('assigns each triangle to the cell of its centroid', () => {
    expect(cellKeyOf(0.5, 1.9, -0.1, 2)).toBe('0,0,-1')
    // Triangle 0 centroid near (0.33, 0.33, 0); triangle 1 centroid near (4.33, 0.33, 0).
    const s = surface([[0, 0, 0], [1, 0, 0], [0, 1, 0], [4, 0, 0], [5, 0, 0], [4, 1, 0]], [3, 4, 5, 0, 1, 2])
    const grid = buildCellGrid([s], 2)
    expect(grid.triangles).toBe(2)
    expect(grid.cells.map((c) => c.key).sort()).toEqual(['0,0,0', '2,0,0'])
    expect(grid.cells.every((c) => c.triangles === 1)).toBe(true)
    // The re-sorted index keeps every triangle, one range per cell.
    const r = grid.surfaces[0]
    expect(r.ranges.length).toBe(2)
    expect(r.ranges.reduce((n, x) => n + x.count, 0)).toBe(6)
    for (const range of r.ranges) {
      const tri = [...r.index.slice(range.start, range.start + range.count)]
      expect(grid.cells[range.cell].key).toBe(tri[0] === 0 ? '0,0,0' : '2,0,0')
    }
  })

  it('bounds a cell on its real triangles in world space, past its grid cube', () => {
    // A long triangle whose centroid is in cell 0 but whose vertices reach x = 2.5.
    const move = new THREE.Matrix4().makeTranslation(10, 0, 0)
    const s = surface([[0, 0, 0], [2.5, 0, 0], [0, 0.6, 0.3]], [0, 1, 2], move)
    const grid = buildCellGrid([s], 4)
    expect(grid.cells.length).toBe(1)
    const c = grid.cells[0]
    expect(c.key).toBe('2,0,0')
    expect(c.min).toEqual([10, 0, 0])
    expect(c.max[0]).toBeCloseTo(12.5)
    expect(c.max[1]).toBeCloseTo(0.6)
    expect(c.max[2]).toBeCloseTo(0.3)
  })

  it('builds the same grid in yielding slices, handing the thread back', async () => {
    const s = surface([[0, 0, 0], [1, 0, 0], [0, 1, 0], [4, 0, 0], [5, 0, 0], [4, 1, 0]], [3, 4, 5, 0, 1, 2, 3, 5, 4])
    let pauses = 0
    const grid = await buildCellGridYielding([s, s, s], 2, async () => { pauses++ }, 3)
    expect(pauses).toBe(3)
    const sync = buildCellGrid([s, s, s], 2)
    expect(grid.cells).toEqual(sync.cells)
    expect(grid.triangles).toBe(9)
    // Two triangles of cell '2,0,0' kept together in one range.
    const r = grid.surfaces[0]
    expect(r.ranges.map((x) => x.count).sort()).toEqual([3, 6])
  })

  it('sizes from the context drawing buffer', () => {
    expect(censusSize({ drawingBufferWidth: 1952, drawingBufferHeight: 1098 })).toEqual({ width: 1952, height: 1098 })
    expect(censusSize({ drawingBufferWidth: 0, drawingBufferHeight: 0 })).toEqual({ width: 1, height: 1 })
  })

  it('builds the census camera from the live world matrix without touching the live camera', () => {
    const live = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 2000)
    live.updateProjectionMatrix()
    // The app writes the world matrix itself; `position` stays at the origin.
    live.matrixAutoUpdate = false
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    live.matrixWorld.compose(new THREE.Vector3(13, 5, 3.4), q, new THREE.Vector3(1, 1, 1))
    const before = live.matrixWorld.clone()
    const cam = censusCamera(live)
    expect(live.matrixWorld.equals(before)).toBe(true)
    expect(live.position.toArray()).toEqual([0, 0, 0])
    expect(cam).not.toBe(live)
    expect(cam.children.length).toBe(0)
    const eye = cam.getWorldPosition(new THREE.Vector3())
    expect(eye.x).toBeCloseTo(13); expect(eye.y).toBeCloseTo(5); expect(eye.z).toBeCloseTo(3.4)
    // -Z turned 90 degrees about +Y looks down -X.
    const dir = cam.getWorldDirection(new THREE.Vector3())
    expect(dir.x).toBeCloseTo(-1); expect(dir.z).toBeCloseTo(0)
    expect(cam.projectionMatrix.equals(live.projectionMatrix)).toBe(true)
    expect(cam.view).toBeNull()
    // A render's `updateMatrixWorld` keeps the pose.
    cam.updateMatrixWorld()
    expect(cam.matrixWorld.equals(before)).toBe(true)
    const product = new THREE.Matrix4().multiplyMatrices(cam.matrixWorld, cam.matrixWorldInverse).elements
    new THREE.Matrix4().elements.forEach((e, i) => expect(product[i]).toBeCloseTo(e))
  })

  it('runs one census at a time', async () => {
    const gate = new CensusGate()
    let release!: () => void
    const first = gate.run(() => new Promise<number>((r) => { release = () => r(1) }))
    await expect(gate.run(async () => 2)).rejects.toThrow('census busy')
    release()
    await expect(first).resolves.toBe(1)
    await expect(gate.run(async () => 3)).resolves.toBe(3)
  })

  it('frees the gate when a call never settles', async () => {
    const gate = new CensusGate(20)
    await expect(gate.run(() => new Promise<number>(() => {}))).rejects.toThrow('census timed out')
    await expect(gate.run(async () => 4)).resolves.toBe(4)
  })

  it('times out a wait with its label', async () => {
    await expect(withTimeout(new Promise(() => {}), 10, 'census compile')).rejects.toThrow('census compile timed out after 10 ms')
    await expect(withTimeout(Promise.resolve(5), 10, 'x')).resolves.toBe(5)
  })

  it('accumulates back faces seen across calls, in triangles', () => {
    const seen = new BackSeen()
    const present = new Map([['a', 100], ['b', 300], ['c', 600]])
    seen.add([['a', 100]])
    seen.add([['a', 100], ['b', 300]])
    const s = seen.summary(present)
    expect(s.calls).toBe(2)
    expect(s.seenIds).toBe(2)
    expect(s.totalIds).toBe(3)
    expect(s.seenTriangles).toBe(400)
    expect(s.totalTriangles).toBe(1000)
    expect(s.share).toBeCloseTo(0.4)
    seen.reset()
    expect(seen.summary(present).seenIds).toBe(0)
    expect(seen.summary(present).calls).toBe(0)
  })
})
