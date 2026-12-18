// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { cullUnits, mapCullState, registerCullBatch, unitBounds, unregisterCullBatch, type CullEntry } from './mapCull3d'
import { BOX_VERTS, boxScreenArea, boxVertices, CUBE_SIGNS } from './mapCullGl3d'
import { aloneNode, buildCullCells, cameraMove, CLUSTER_SIZE, CUT_DISTANCE, FAST_TRAVEL, HIDE_AFTER, inflation, INFLATE_FLOOR, MapCullLoop, NodeTracks, pickQueries, QUERY_BUDGET, VISIBLE_EVERY } from './mapCullLoop3d'

/** Boxes from (min, max) pairs. */
function boxes(list: [number, number, number, number, number, number][]): Float32Array {
  return new Float32Array(list.flat())
}

describe('buildCullCells', () => {
  it('puts units in 8 m cells by center, pieces larger than a cluster alone and the rest (dense ones too) in 4 m clusters', () => {
    const b = boxes([
      [0, 0, 0, 1, 1, 1], // small, cell 0,0,0 cluster 0,0,0
      [1, 0, 1, 2, 1, 2], // small, same cluster
      [5, 0, 5, 6, 1, 6], // small, cell 0,0,0 cluster 1,0,1
      [0, 0, 0, 6, 2, 1], // structural (6 m side), cell 0,0,0
      [0, 0, 0, 0.5, 0.5, 0.5], // small but dense: joins the first cluster (round 3)
      [20, 0, 20, 21, 1, 21], // small, another cell
    ])
    const c = buildCullCells(b, 6)
    expect(c.cells).toBe(2)
    expect(c.structural).toBe(1)
    expect(c.clusters).toBe(3)
    expect(c.nodes).toBe(2 + 1 + 3)
    // The first cell holds five units; its box is their union.
    expect(c.unitCount[0]).toBe(5)
    expect(Array.from(c.box.subarray(0, 6))).toEqual([0, 0, 0, 6, 2, 6])
    // Each child's units are a sub-range of its cell's, and every child points at its cell.
    for (let cell = 0; cell < c.cells; cell++) {
      let sum = 0
      for (let k = c.childStart[cell]; k < c.childStart[cell] + c.childCount[cell]; k++) {
        expect(c.cellOf[k]).toBe(cell)
        expect(c.unitStart[k]).toBeGreaterThanOrEqual(c.unitStart[cell])
        sum += c.unitCount[k]
      }
      expect(sum).toBe(c.unitCount[cell])
    }
    // The two touching small props and the dense one share a cluster.
    const firstCluster = Array.from({ length: c.nodes - c.cells }, (_, i) => c.cells + i).find((k) => c.unitCount[k] === 3)
    expect(firstCluster).toBeDefined()
    const us = Array.from(c.units.subarray(c.unitStart[firstCluster!], c.unitStart[firstCluster!] + 3)).sort()
    expect(us).toEqual([0, 1, 4])
  })

  it('leaves out a unit with an empty box', () => {
    const b = new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, 0, 0, 0, 1, 1, 1])
    const c = buildCullCells(b, 2)
    expect(c.units.length).toBe(1)
    expect(c.units[0]).toBe(1)
  })
})

describe('unitBounds', () => {
  it('unions a unit\'s boxes and sums its triangles over the batches it joined', () => {
    const mk = (unitOf: number[], bx: number[], t: number[]): CullEntry => ({ name: 'b', unitOf: Int32Array.from(unitOf), placements: { keys: unitOf.map(String), triangles: Uint32Array.from(t), boxes: Float32Array.from(bx) } })
    const r = unitBounds([mk([0], [0, 0, 0, 1, 1, 1], [5]), mk([0, 1], [2, -1, 0, 3, 1, 1, 9, 9, 9, 10, 10, 10], [7, 3])], 2)
    expect(Array.from(r.boxes.subarray(0, 6))).toEqual([0, -1, 0, 3, 1, 1])
    expect(Array.from(r.triangles)).toEqual([12, 3])
  })
})

describe('NodeTracks', () => {
  it('drops a node only after N hidden answers in a row; one pass shows it at once', () => {
    const t = new NodeTracks(1)
    for (let i = 0; i < HIDE_AFTER - 1; i++) {
      t.answer(0, false)
      expect(t.visible[0]).toBe(1)
    }
    t.answer(0, true) // the run restarts
    for (let i = 0; i < HIDE_AFTER - 1; i++) t.answer(0, false)
    expect(t.visible[0]).toBe(1)
    t.answer(0, false)
    expect(t.visible[0]).toBe(0)
    expect(t.answer(0, true)).toBe(true)
    expect(t.visible[0]).toBe(1)
  })

  it('reset shows the node and moves its epoch (older answers are ignored)', () => {
    const t = new NodeTracks(2)
    for (let i = 0; i < HIDE_AFTER; i++) t.answer(1, false)
    const e = t.epoch[1]
    t.resetAll()
    expect(t.visible[1]).toBe(1)
    expect(t.hidden[1]).toBe(0)
    expect(t.epoch[1]).toBe(e + 1)
  })
})

describe('cameraMove', () => {
  const at = (x: number) => new THREE.Vector3(x, 0, 0)
  const fwd = new THREE.Vector3(0, 0, -1)
  it('calls a jump in position or a sharp turn a cut, and a quick glide fast', () => {
    expect(cameraMove(at(0), fwd, at(0.1), fwd)).toMatchObject({ cut: false, fast: false })
    expect(cameraMove(at(0), fwd, at(CUT_DISTANCE + 0.1), fwd).cut).toBe(true)
    expect(cameraMove(at(0), fwd, at(FAST_TRAVEL + 0.1), fwd)).toMatchObject({ cut: false, fast: true })
    const turned = new THREE.Vector3(1, 0, -1).normalize() // 45 degrees
    expect(cameraMove(at(0), fwd, at(0), turned).cut).toBe(true)
    const small = new THREE.Vector3(Math.sin(0.2), 0, -Math.cos(0.2)) // about 11 degrees
    expect(cameraMove(at(0), fwd, at(0), small).cut).toBe(false)
  })
})

describe('inflation', () => {
  it('is the floor plus travel times the measured latency (at least one frame)', () => {
    expect(inflation(0, 3)).toBe(INFLATE_FLOOR)
    expect(inflation(0.2, 3)).toBeCloseTo(INFLATE_FLOOR + 0.6)
    expect(inflation(0.2, 0.5)).toBeCloseTo(INFLATE_FLOOR + 0.2)
  })
})

describe('pickQueries', () => {
  it('queries every hidden node first, then visible ones round robin, within the budget', () => {
    const out = new Int32Array(16)
    const hidden = [100, 101]
    const visible = [0, 1, 2, 3, 4, 5, 6, 7]
    let r = pickQueries(hidden, 2, visible, 8, 16, 0, 4, out)
    expect(Array.from(out.subarray(0, r.count))).toEqual([100, 101, 0, 1])
    r = pickQueries(hidden, 2, visible, 8, 16, r.cursor, 4, out)
    expect(Array.from(out.subarray(0, r.count))).toEqual([100, 101, 2, 3])
    r = pickQueries(hidden, 2, visible, 8, 16, r.cursor, 4, out)
    r = pickQueries(hidden, 2, visible, 8, 16, r.cursor, 4, out)
    expect(Array.from(out.subarray(0, r.count))).toEqual([100, 101, 6, 7])
    // Every visible node was asked once in four frames; the cursor wraps.
    expect(r.cursor).toBe(0)
  })

  it('caps the frame at the budget, hidden nodes taking it first', () => {
    const out = new Int32Array(3)
    const r = pickQueries([1, 2, 3, 4], 4, [9], 1, 3, 0, 4, out)
    expect(r.count).toBe(3)
    expect(Array.from(out)).toEqual([1, 2, 3])
  })
})

describe('round 3 grouping', () => {
  it('keeps a piece alone only when its largest side exceeds the cluster size', () => {
    expect(aloneNode([0, 0, 0, CLUSTER_SIZE, 1, 1], 0)).toBe(false)
    expect(aloneNode([0, 0, 0, CLUSTER_SIZE + 0.1, 1, 1], 0)).toBe(true)
    expect(aloneNode([0, 0, 0, 1, 1, 9], 0)).toBe(true)
  })
})

describe('round 3 budget and recheck rotation', () => {
  it('asks every visible node about once in VISIBLE_EVERY frames within the 128 budget', () => {
    expect(QUERY_BUDGET).toBe(128)
    expect(VISIBLE_EVERY).toBe(16)
    const visible = Array.from({ length: 320 }, (_, i) => i)
    const out = new Int32Array(QUERY_BUDGET)
    const seen = new Set<number>()
    let cursor = 0
    for (let f = 0; f < VISIBLE_EVERY; f++) {
      const r = pickQueries([], 0, visible, visible.length, QUERY_BUDGET, cursor, VISIBLE_EVERY, out)
      expect(r.count).toBe(20)
      for (let i = 0; i < r.count; i++) seen.add(out[i])
      cursor = r.cursor
    }
    expect(seen.size).toBe(320)
  })

  it('lets hidden nodes fill the budget before any visible recheck', () => {
    const hidden = Array.from({ length: 200 }, (_, i) => 1000 + i)
    const out = new Int32Array(QUERY_BUDGET)
    const r = pickQueries(hidden, hidden.length, [1, 2, 3], 3, QUERY_BUDGET, 0, VISIBLE_EVERY, out)
    expect(r.count).toBe(QUERY_BUDGET)
    expect(out[QUERY_BUDGET - 1]).toBe(1000 + QUERY_BUDGET - 1)
  })
})

describe('query boxes', () => {
  it('winds the cube counter-clockwise from outside', () => {
    for (let t = 0; t < 12; t++) {
      const p = [0, 1, 2].map((k) => new THREE.Vector3(CUBE_SIGNS[(t * 3 + k) * 3], CUBE_SIGNS[(t * 3 + k) * 3 + 1], CUBE_SIGNS[(t * 3 + k) * 3 + 2]))
      const n = new THREE.Vector3().subVectors(p[1], p[0]).cross(new THREE.Vector3().subVectors(p[2], p[0]))
      const center = p[0].clone().add(p[1]).add(p[2]).divideScalar(3)
      expect(n.dot(center)).toBeGreaterThan(0)
    }
  })

  it('writes each node box as 36 vertices of corner and sign', () => {
    const v = boxVertices([0, 1, 2, 3, 4, 5, 10, 10, 10, 11, 11, 11], 2)
    expect(v.length).toBe(2 * BOX_VERTS * 6)
    for (let i = 0; i < BOX_VERTS; i++) {
      const o = (BOX_VERTS + i) * 6
      for (let a = 0; a < 3; a++) expect(v[o + a]).toBe(v[o + 3 + a] < 0 ? 10 : 11)
    }
  })

  it('measures a box\'s screen rectangle, and counts a box reaching behind the camera as the whole screen', () => {
    const cam = new THREE.PerspectiveCamera(90, 1, 0.1, 100)
    cam.updateMatrixWorld()
    const m = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements
    // A 2 m square face at 10 m (its back at 12 m): about 0.1 of the width each way, so about 1 % of the screen.
    const a = boxScreenArea([-1, -1, -12, 1, 1, -10], 0, 0, m, false)
    expect(a).toBeGreaterThan(0.008)
    expect(a).toBeLessThan(0.011)
    expect(boxScreenArea([-1, -1, -1, 1, 1, 1], 0, 0, m, false)).toBe(1)
    expect(boxScreenArea([-1, -1, -12, 1, 1, -10], 0, 0, m, true)).toBe(1)
    // Grown past the screen, clamped to it.
    expect(boxScreenArea([-50, -50, -12, 50, 50, -10], 0, 0, m, false)).toBe(1)
  })
})

/** A WebGL2 stand-in: every call answers something, no query result is ever available. */
function fakeRenderer(begins: { n: number }): THREE.WebGLRenderer {
  const fn: any = new Proxy(function () {}, { get: () => fn, apply: () => undefined })
  const gl = new Proxy(
    {
      getQueryParameter: () => false,
      getParameter: () => null,
      getProgramParameter: () => true,
      getAttribLocation: () => 0,
      beginQuery: () => { begins.n++ },
    } as Record<string, unknown>,
    {
      has: () => true,
      get: (t, k: string) => (k in t ? t[k] : () => ({})),
    },
  )
  return { getContext: () => gl, state: fn } as unknown as THREE.WebGLRenderer
}

describe('MapCullLoop freeze', () => {
  it('keeps the flags and arms no query while frozen; unfreeze hands them back to the loop', () => {
    const target = { armed: false }
    registerCullBatch(target, 'test', {
      keys: ['front', 'back'],
      triangles: Uint32Array.from([100, 100]),
      boxes: Float32Array.from([-0.5, -0.5, -10.5, 0.5, 0.5, -9.5, -0.5, -0.5, 9.5, 0.5, 0.5, 10.5]),
    })
    try {
      const loop = new MapCullLoop(fakeRenderer({ n: 0 }), new THREE.Scene())
      const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000)
      cam.lookAt(0, 0, -1)
      loop.frame(cam, true) // a first frame is a cut: the frustum alone decides
      loop.frame(cam, true)
      expect(Array.from(cullUnits.visible.subarray(0, 2))).toEqual([1, 0])
      expect(loop.armedCount).toBeGreaterThan(0)
      mapCullState.frozen = true
      cam.lookAt(0, 0, 1) // turn round: unfrozen, this would swap the flags
      loop.frame(cam, true)
      loop.frame(cam, true)
      expect(Array.from(cullUnits.visible.subarray(0, 2))).toEqual([1, 0])
      expect(loop.armedCount).toBe(0)
      mapCullState.frozen = false
      loop.frame(cam, true)
      expect(Array.from(cullUnits.visible.subarray(0, 2))).toEqual([0, 1])
      loop.dispose()
    } finally {
      mapCullState.frozen = false
      unregisterCullBatch(target)
    }
  })
})