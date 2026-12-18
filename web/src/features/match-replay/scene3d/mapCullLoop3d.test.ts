// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { unitBounds, type CullEntry } from './mapCull3d'
import { buildCullCells, cameraMove, CUT_DISTANCE, FAST_TRAVEL, HIDE_AFTER, inflation, INFLATE_FLOOR, NodeTracks, pickQueries } from './mapCullLoop3d'

/** Boxes from (min, max) pairs. */
function boxes(list: [number, number, number, number, number, number][]): Float32Array {
  return new Float32Array(list.flat())
}

describe('buildCullCells', () => {
  it('puts units in 8 m cells by center, structural alone and small props in 4 m clusters', () => {
    const b = boxes([
      [0, 0, 0, 1, 1, 1], // small, cell 0,0,0 cluster 0,0,0
      [1, 0, 1, 2, 1, 2], // small, same cluster
      [5, 0, 5, 6, 1, 6], // small, cell 0,0,0 cluster 1,0,1
      [0, 0, 0, 6, 2, 1], // structural (6 m side), cell 0,0,0
      [0, 0, 0, 0.5, 0.5, 0.5], // small but dense: structural
      [20, 0, 20, 21, 1, 21], // small, another cell
    ])
    const tris = [10, 10, 10, 10, 5000, 10]
    const c = buildCullCells(b, tris, 6)
    expect(c.cells).toBe(2)
    expect(c.structural).toBe(2)
    expect(c.clusters).toBe(3)
    expect(c.nodes).toBe(2 + 2 + 3)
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
    // The two touching small props share a cluster.
    const firstCluster = Array.from({ length: c.nodes - c.cells }, (_, i) => c.cells + i).find((k) => c.unitCount[k] === 2)
    expect(firstCluster).toBeDefined()
    const us = Array.from(c.units.subarray(c.unitStart[firstCluster!], c.unitStart[firstCluster!] + 2)).sort()
    expect(us).toEqual([0, 1])
  })

  it('leaves out a unit with an empty box', () => {
    const b = new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, 0, 0, 0, 1, 1, 1])
    const c = buildCullCells(b, [0, 10], 2)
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
