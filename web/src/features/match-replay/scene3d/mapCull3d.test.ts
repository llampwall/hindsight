// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { batchedSibling } from './depthPrepass3d'
import { LevelBatch } from './levelBatch3d'
import { applyForce, batchInventory, beginMapCullCapture, culledCounts, cullUnits, endMapCullCapture, mapCullState, mapCullWanted, onAfterMainPass, registerCullBatch, sizeClass, unregisterCullBatch, withMainScenePass, withMeterPass, type BatchPlacements } from './mapCull3d'

type Inner = { _multiDrawCounts: Int32Array; _multiDrawStarts: Int32Array; _multiDrawCount: number; _indirectTexture: THREE.DataTexture }

function tri(n: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Array(9).fill(0), 3))
  g.setIndex(new Array(n * 3).fill(0).map((_, i) => i % 3))
  return g
}

/** A batch of 3 instances (fine: 4 triangles, coarse: 1), units "a", "b", "c". */
function makeBatch(): { batch: LevelBatch; fine: number; coarse: number } {
  const batch = new LevelBatch(3, 9, 64, new THREE.MeshBasicMaterial())
  const fine = batch.addGeometry(tri(4))
  const coarse = batch.addGeometry(tri(1))
  for (let i = 0; i < 3; i++) batch.addInstance(fine)
  batch.perObjectFrustumCulled = false
  batch.sortObjects = false
  const placements: BatchPlacements = { keys: ['a#0', 'b#1', 'c#2'], triangles: new Uint32Array([4, 4, 4]), boxes: new Float32Array(18) }
  batch.cullUnitOf = registerCullBatch(batch, 'test', placements)
  return { batch, fine, coarse }
}

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera()
let frame = 0
const renderer = { info: { render: { get frame() { return frame } } } } as unknown as THREE.WebGLRenderer

/** The main list's onBeforeRender, as three's render list calls it. */
function before(m: object, s: THREE.Scene | null = scene): void {
  const mesh = m as THREE.Mesh
  mesh.onBeforeRender(renderer, s as THREE.Scene, camera, mesh.geometry, mesh.material as THREE.Material, null as unknown as THREE.Group)
}

const counts = (m: object) => Array.from((m as unknown as Inner)._multiDrawCounts.subarray(0, (m as unknown as Inner)._multiDrawCount))

const made: LevelBatch[] = []
afterEach(() => {
  for (const b of made.splice(0)) unregisterCullBatch(b)
  mapCullState.enabled = false
  mapCullState.mainPass = false
  mapCullState.meterPass = false
})

function setup() {
  const r = makeBatch()
  made.push(r.batch)
  mapCullState.enabled = true
  return r
}

describe('culledCounts', () => {
  it('keeps three\'s count for visible or unknown units and zeroes hidden ones, entry for entry', () => {
    const out = new Int32Array(4)
    const kept = culledCounts([12, 3, 12, 6], [2, 0, 3, 1], 4, new Int32Array([0, 1, 1, -1]), new Uint8Array([1, 0]), out)
    // entry 0: instance 2 -> unit 1 hidden; 1: instance 0 -> unit 0; 2: instance 3 -> unknown; 3: instance 1 -> unit 1 hidden
    expect(Array.from(out)).toEqual([0, 3, 12, 0])
    expect(kept).toBe(15)
  })
})

describe('LevelBatch draw counts', () => {
  it('all units visible: the same counts through our list', () => {
    const { batch } = setup()
    withMainScenePass(() => {
      before(batch)
      expect(counts(batch)).toEqual([12, 12, 12])
      expect((batch as unknown as Inner)._multiDrawCounts).not.toBe((batch as unknown as { __threeCounts: Int32Array }).__threeCounts)
    })
  })

  it('hideAll zeroes the batch and its prepass and back siblings together', () => {
    const { batch } = setup()
    const prepass = batchedSibling(batch as unknown as THREE.BatchedMesh, new THREE.MeshBasicMaterial())
    const back = batchedSibling(batch as unknown as THREE.BatchedMesh, new THREE.MeshBasicMaterial())
    applyForce(cullUnits, { hideAll: true })
    withMainScenePass(() => {
      before(prepass)
      expect(counts(prepass)).toEqual([0, 0, 0])
      before(batch)
      expect(counts(batch)).toEqual([0, 0, 0])
      before(back)
      expect(counts(back)).toEqual([0, 0, 0])
    })
    // Three's own list is untouched.
    expect(counts(batch)).toEqual([12, 12, 12])
  })

  it('follows the placed object across a level switch and a level hide', () => {
    const { batch, coarse } = setup()
    applyForce(cullUnits, { hideIds: [cullUnits.unitOf('c#2')] })
    withMainScenePass(() => {
      before(batch)
      expect(counts(batch)).toEqual([12, 12, 0])
    })
    // The level pick: instance 0 hidden at its level, instance 2 (unit c) moves to the coarse level.
    batch.setVisibleAt(0, false)
    batch.setGeometryIdAt(2, coarse)
    withMainScenePass(() => {
      before(batch)
      // three's list is now [instance 1, instance 2]; unit c (instance 2) stays hidden.
      expect(counts(batch)).toEqual([12, 0])
    })
    applyForce(cullUnits, {})
    withMainScenePass(() => {
      before(batch)
      expect(counts(batch)).toEqual([12, 3])
    })
  })

  it('never swaps outside the main pass, with the knob off, or for a shadow draw', () => {
    const { batch } = setup()
    const shadowLike = batchedSibling(batch as unknown as THREE.BatchedMesh, new THREE.MeshBasicMaterial())
    applyForce(cullUnits, { hideAll: true })
    before(batch)
    expect(counts(batch)).toEqual([12, 12, 12])
    mapCullState.enabled = false
    withMainScenePass(() => {
      before(batch)
      expect(counts(batch)).toEqual([12, 12, 12])
    })
    mapCullState.enabled = true
    withMainScenePass(() => {
      // three's onBeforeShadow calls onBeforeRender with no scene: disarmed.
      before(batch, null)
      expect(counts(batch)).toEqual([12, 12, 12])
      expect(counts(shadowLike)).toEqual([12, 12, 12])
    })
  })

  it('an exception inside the pass leaves three\'s list in place', () => {
    const { batch } = setup()
    applyForce(cullUnits, { hideAll: true })
    expect(() => withMainScenePass(() => {
      before(batch)
      expect(counts(batch)).toEqual([0, 0, 0])
      throw new Error('boom')
    })).toThrow('boom')
    expect(mapCullState.mainPass).toBe(false)
    expect(counts(batch)).toEqual([12, 12, 12])
  })
})

describe('the exposure meter pass (withMeterPass)', () => {
  afterEach(() => endMapCullCapture())

  it('arms the swap for an armed target: the meter draws the culled list', () => {
    const { batch } = setup()
    applyForce(cullUnits, { hideAll: true })
    withMeterPass(() => {
      before(batch)
      expect(counts(batch)).toEqual([0, 0, 0])
    })
    // Three's list is untouched outside the pass.
    expect(counts(batch)).toEqual([12, 12, 12])
  })

  it('disarms after: the flag is down and the next draw reads three\'s list', () => {
    const { batch } = setup()
    applyForce(cullUnits, { hideAll: true })
    withMeterPass(() => {
      before(batch)
      expect(counts(batch)).toEqual([0, 0, 0])
    })
    expect(mapCullState.meterPass).toBe(false)
    before(batch) // armed again by its own onBeforeRender, but no pass flag: three's list
    expect(counts(batch)).toEqual([12, 12, 12])
  })

  it('never runs the after-main-pass hooks, and leaves mainPass down', () => {
    applyForce(cullUnits, {})
    const { batch } = setup()
    let afterPasses = 0
    const off = onAfterMainPass(() => { afterPasses++ })
    try {
      withMeterPass(() => {
        before(batch)
        expect(mapCullState.mainPass).toBe(false)
        expect(counts(batch)).toEqual([12, 12, 12])
      })
      expect(afterPasses).toBe(0)
      withMainScenePass(() => {})
      expect(afterPasses).toBe(1)
    } finally {
      off()
    }
  })

  it('restores the flag and three\'s list after a throw', () => {
    const { batch } = setup()
    applyForce(cullUnits, { hideAll: true })
    expect(() => withMeterPass(() => {
      before(batch)
      expect(counts(batch)).toEqual([0, 0, 0])
      throw new Error('boom')
    })).toThrow('boom')
    expect(mapCullState.meterPass).toBe(false)
    expect(counts(batch)).toEqual([12, 12, 12])
  })

  it('never swaps while the clip export captures', () => {
    const { batch } = setup()
    applyForce(cullUnits, { hideAll: true })
    beginMapCullCapture()
    withMeterPass(() => {
      before(batch)
      expect(counts(batch)).toEqual([12, 12, 12])
    })
    endMapCullCapture()
  })
})

describe('the clip export capture', () => {
  afterEach(() => endMapCullCapture())

  it('culling is wanted only with the knob on, a served view, and no export rendering', () => {
    expect(mapCullWanted(true, true)).toBe(true)
    expect(mapCullWanted(false, true)).toBe(false)
    expect(mapCullWanted(true, false)).toBe(false)
    beginMapCullCapture()
    expect(mapCullWanted(true, true)).toBe(false)
    expect(mapCullState.enabled).toBe(false)
    endMapCullCapture()
    expect(mapCullWanted(true, true)).toBe(true)
  })

  it('every placed object draws while capturing, even with enabled left on; culling is back after', () => {
    const { batch } = setup()
    applyForce(cullUnits, { hideAll: true })
    beginMapCullCapture()
    // A stale `enabled` (the export renders without the scene's frame step) still draws three's list.
    mapCullState.enabled = true
    withMainScenePass(() => {
      before(batch)
      expect(counts(batch)).toEqual([12, 12, 12])
    })
    endMapCullCapture()
    expect(mapCullState.capturing).toBe(false)
    applyForce(cullUnits, { hideAll: true })
    withMainScenePass(() => {
      before(batch)
      expect(counts(batch)).toEqual([0, 0, 0])
    })
  })

  it('the end draws every unit again and counts one capture end; a second end is a no-op', () => {
    const { batch } = setup()
    applyForce(cullUnits, { hideAll: true })
    const ends = mapCullState.captureEnds
    beginMapCullCapture()
    endMapCullCapture()
    expect(mapCullState.captureEnds).toBe(ends + 1)
    expect(Array.from(cullUnits.visible.subarray(0, cullUnits.size)).every((v) => v === 1)).toBe(true)
    withMainScenePass(() => {
      before(batch)
      expect(counts(batch)).toEqual([12, 12, 12])
    })
    endMapCullCapture()
    expect(mapCullState.captureEnds).toBe(ends + 1)
  })
})

describe('inventory', () => {
  it('classes by largest side or triangles and counts a placed object once across batches', () => {
    expect(sizeClass([0, 0, 0, 4, 1, 1], 0, 10)).toBe('structural')
    expect(sizeClass([0, 0, 0, 1, 1, 1], 0, 2000)).toBe('structural')
    expect(sizeClass([0, 0, 0, 1, 1, 1], 0, 100)).toBe('small')
    const boxes = new Float32Array([0, 0, 0, 1, 1, 1, 0, 0, 0, 5, 1, 1])
    const inv = batchInventory([
      { name: 'x', unitOf: new Int32Array([0, 1]), placements: { keys: ['a', 'b'], triangles: new Uint32Array([10, 20]), boxes } },
      { name: 'y', unitOf: new Int32Array([0]), placements: { keys: ['a'], triangles: new Uint32Array([30]), boxes: new Float32Array([2, 0, 0, 3, 1, 1]) } },
    ])
    expect(inv.batches).toBe(2)
    expect(inv.instances).toBe(3)
    expect(inv.triangles).toBe(60)
    expect(inv.units).toBe(2)
    // unit a: box 0..3 wide, 40 triangles: small; unit b: 5 m: structural.
    expect(inv.structuralUnits).toBe(1)
    expect(inv.smallUnits).toBe(1)
  })
})
