// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { unitBounds, type CullEntry } from './mapCull3d'
import { cameraMove, CUT_DISTANCE, FAST_TRAVEL, inflation, INFLATE_FLOOR } from './mapCullLoop3d'

describe('unitBounds', () => {
  it('unions a unit\'s boxes and sums its triangles over the batches it joined', () => {
    const mk = (unitOf: number[], bx: number[], t: number[]): CullEntry => ({ name: 'b', unitOf: Int32Array.from(unitOf), placements: { keys: unitOf.map(String), triangles: Uint32Array.from(t), boxes: Float32Array.from(bx) } })
    const r = unitBounds([mk([0], [0, 0, 0, 1, 1, 1], [5]), mk([0, 1], [2, -1, 0, 3, 1, 1, 9, 9, 9, 10, 10, 10], [7, 3])], 2)
    expect(Array.from(r.boxes.subarray(0, 6))).toEqual([0, -1, 0, 3, 1, 1])
    expect(Array.from(r.triangles)).toEqual([12, 3])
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
