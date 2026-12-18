// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { BackSeen, buildCellGrid, buildCellGridYielding, cellKeyOf, censusCamera, censusSize, CensusGate, CensusHide, decodeId, encodeId, groupItemsByCell, idsInPixels, instanceRangeOf, instancesToHide, instanceWorldBox, recordVisibility, restoreVisibility, setsByBatch, TriangleChunker, withTimeout } from './mapCensus3d'

/** A fake batch: three r170's setVisibleAt/getVisibleAt semantics on a plain array, counting writes. */
function fakeBatch(visible: boolean[]) {
  const state = [...visible]
  let writes = 0
  return {
    state,
    get writes() { return writes },
    getVisibleAt: (i: number) => state[i] ?? false,
    setVisibleAt: (i: number, v: boolean) => { if (state[i] !== v) { state[i] = v; writes++ } },
  }
}

describe('mapCensus3d census hide', () => {
  it('hides the instances visible now and outside the set', () => {
    const b = fakeBatch([true, false, true, true, false])
    expect(instancesToHide(b, 5, new Set([2]))).toEqual([0, 3])
  })

  it('records and restores the recorded visibility, not all visible', () => {
    const b = fakeBatch([true, false, true])
    const rec = recordVisibility(b, 3)
    b.setVisibleAt(0, false)
    b.setVisibleAt(1, true)
    restoreVisibility(rec)
    expect(b.state).toEqual([true, false, true])
  })

  it('applies per batch with triangle totals, restores once, and restores first on a second apply', () => {
    const a = fakeBatch([true, true, false, true])
    const c = fakeBatch([true, true])
    const hide = new CensusHide()
    expect(hide.restore()).toBe(false)
    const tri = (i: number) => (i + 1) * 10
    const totals = hide.apply([
      { target: a, count: 4, keep: new Set([1, 2]), trianglesOf: tri },
      { target: c, count: 2, keep: new Set([0, 1]), trianglesOf: tri },
    ])
    expect(totals).toEqual({ batches: 2, hidden: 2, hiddenTriangles: 10 + 40, keptTriangles: 20 + 10 + 20 })
    expect(a.state).toEqual([false, true, false, false])
    expect(hide.applied).toBe(true)
    // A second apply puts the first back before hiding again.
    const again = hide.apply([{ target: a, count: 4, keep: new Set([0]), trianglesOf: tri }])
    expect(again.hidden).toBe(2)
    expect(a.state).toEqual([true, false, false, false])
    expect(hide.restore()).toBe(true)
    expect(a.state).toEqual([true, true, false, true])
    expect(c.state).toEqual([true, true])
    expect(hide.restore()).toBe(false)
    expect(hide.applied).toBe(false)
  })

  it('keeps one set per batch from picked items (the instanceConservative hide set)', () => {
    const items = [{ batch: 0, instance: 4 }, { batch: 1, instance: 0 }, { batch: 0, instance: 2 }, { batch: 1, instance: 7 }]
    const sets = setsByBatch(3, items, [0, 3, 2])
    expect(sets.map((s) => [...s].sort())).toEqual([[2, 4], [7], []])
    // Hiding against it: visible instances outside the batch's set go, the recorded state comes back.
    const a = fakeBatch([true, true, true, false, true])
    const hide = new CensusHide()
    const totals = hide.apply([{ target: a, count: 5, keep: sets[0], trianglesOf: () => 1 }])
    expect(totals.hidden).toBe(2)
    expect(a.state).toEqual([false, false, true, false, true])
    hide.restore()
    expect(a.state).toEqual([true, true, true, false, true])
  })

  it('puts back what it hid when a batch throws mid-apply', () => {
    const a = fakeBatch([true, true])
    const c = fakeBatch([true])
    const hide = new CensusHide()
    expect(() => hide.apply([
      { target: a, count: 2, keep: new Set(), trianglesOf: () => 1 },
      { target: c, count: 1, keep: new Set(), trianglesOf: () => { throw new Error('boom') } },
    ])).toThrow('boom')
    expect(a.state).toEqual([true, true])
    expect(c.state).toEqual([true])
    expect(hide.applied).toBe(false)
  })
})

function surface(points: number[][], index: number[], matrix = new THREE.Matrix4()) {
  return { position: new THREE.BufferAttribute(new Float32Array(points.flat()), 3), index, matrixWorld: matrix }
}

describe('mapCensus3d instance boxes', () => {
  const local = new THREE.Box3(new THREE.Vector3(-1, 0, -2), new THREE.Vector3(1, 3, 2))

  it('moves the local bounds by the instance matrix and inflates every side', () => {
    const m = new THREE.Matrix4().makeTranslation(10, 20, 30)
    const b = instanceWorldBox(local, m, 0.25)
    expect(b.min.toArray()).toEqual([8.75, 19.75, 27.75])
    expect(b.max.toArray()).toEqual([11.25, 23.25, 32.25])
    expect(local.min.toArray()).toEqual([-1, 0, -2])
  })

  it('bounds every corner under rotation and scale', () => {
    // A quarter turn about Y swaps x and z extents; scale 2 doubles them.
    const m = new THREE.Matrix4().compose(new THREE.Vector3(), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2), new THREE.Vector3(2, 2, 2))
    const b = instanceWorldBox(local, m)
    for (const [got, want] of [[b.min.toArray(), [-4, 0, -2]], [b.max.toArray(), [4, 6, 2]]] as const) {
      got.forEach((v, k) => expect(v).toBeCloseTo(want[k], 6))
    }
  })

  it('leaves an empty box empty', () => {
    expect(instanceWorldBox(new THREE.Box3(), new THREE.Matrix4(), 0.25).isEmpty()).toBe(true)
  })
})

describe('mapCensus3d instanced parts', () => {
  const tables = {
    _instanceInfo: [
      { active: true, visible: true, geometryIndex: 1 },
      { active: true, visible: false, geometryIndex: 0 },
      { active: false, visible: true, geometryIndex: 0 },
      { active: true, visible: true, geometryIndex: 2 },
      { active: true, visible: true, geometryIndex: 0 },
    ],
    _geometryInfo: [
      { active: true, start: 0, count: 36 },
      { active: true, start: 36, count: 12 },
      { active: false, start: 48, count: 6 },
    ],
  }

  it('reads the range an instance draws now from its current geometry', () => {
    expect(instanceRangeOf(tables, 0)).toEqual({ geometryId: 1, start: 36, count: 12 })
    expect(instanceRangeOf(tables, 4)).toEqual({ geometryId: 0, start: 0, count: 36 })
  })

  it('skips hidden and inactive instances and removed geometries', () => {
    expect(instanceRangeOf(tables, 1)).toBeNull()
    expect(instanceRangeOf(tables, 2)).toBeNull()
    expect(instanceRangeOf(tables, 3)).toBeNull()
    expect(instanceRangeOf(tables, 9)).toBeNull()
  })

  it('groups items by their box centre and bounds each cell on its items', () => {
    const items = [
      { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number], triangles: 10 },
      { min: [1, 1, 1] as [number, number, number], max: [5, 2, 2] as [number, number, number], triangles: 4 }, // centre 3,1.5,1.5
      { min: [4, 0, 0] as [number, number, number], max: [6, 1, 1] as [number, number, number], triangles: 7 }, // centre 5,.5,.5
    ]
    const { cells, cellOf } = groupItemsByCell(items, 4)
    expect(cells.map((c) => c.key)).toEqual(['0,0,0', '1,0,0'])
    expect([...cellOf]).toEqual([0, 0, 1])
    expect(cells[0]).toMatchObject({ min: [0, 0, 0], max: [5, 2, 2], triangles: 14 })
    expect(cells[1].triangles).toBe(7)
  })

  it('keeps prefixed groups apart (each level batch has its own cells)', () => {
    const it0 = { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number], triangles: 1 }
    const { cells, cellOf } = groupItemsByCell([it0, it0, it0], 8, (i) => (i === 2 ? 'b' : 'a'))
    expect(cells.map((c) => c.key)).toEqual(['a|0,0,0', 'b|0,0,0'])
    expect([...cellOf]).toEqual([0, 0, 1])
  })

  it('chunks triangles with the id on every vertex', () => {
    const c = new TriangleChunker(2)
    c.add(0, 0, 0, 1, 0, 0, 0, 1, 0, 0x010203)
    expect(c.full).toBe(false)
    c.add(0, 0, 1, 1, 0, 1, 0, 1, 1, 5)
    expect(c.full).toBe(true)
    expect([...c.position.subarray(9, 18)]).toEqual([0, 0, 1, 1, 0, 1, 0, 1, 1])
    expect([...c.color.subarray(0, 9)]).toEqual([1, 2, 3, 1, 2, 3, 1, 2, 3])
    expect(decodeId(c.color[15], c.color[16], c.color[17])).toBe(5)
    c.reset()
    expect(c.triangles).toBe(0)
  })
})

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
