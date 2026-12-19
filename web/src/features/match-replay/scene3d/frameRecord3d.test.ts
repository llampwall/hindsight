// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { FRAME_COLUMNS, FrameRecorder, frameColumn } from './frameRecord3d'
import { PASS_COST_NAMES } from './renderProfile3d'

describe('FrameRecorder', () => {
  it('records nothing until started, and the hooks are inert', () => {
    const r = new FrameRecorder()
    expect(r.beginFrame(10, 1)).toBe(-1)
    r.set(frameColumn('script'), 5)
    expect(r.hudStart(3)).toBe(-1)
    expect(r.data().frames).toBe(0)
  })

  it('keeps one row per frame with gaps, callbacks and the current row\'s values', () => {
    const r = new FrameRecorder()
    r.start(10)
    r.callback()
    expect(r.beginFrame(100, 1)).toBe(0)
    r.set(frameColumn('script'), 12)
    r.callback(); r.callback()
    expect(r.beginFrame(116.7, 2)).toBe(1)
    r.add(frameColumn('hudShieldN'), 1)
    r.add(frameColumn('hudShieldN'), 1)
    const d = r.data()
    expect(d.frames).toBe(2)
    expect(d.columns.gap).toEqual([null, 16.7])
    expect(d.columns.callbacks).toEqual([1, 2])
    expect(d.columns.script).toEqual([12, null])
    expect(d.columns.hudShieldN).toEqual([null, 2])
  })

  it('charges a HUD paint to the last frame begun', () => {
    const r = new FrameRecorder()
    r.start(4)
    r.beginFrame(0, 0)
    const t0 = r.hudStart(1)
    r.hudEnd('reticle', t0, 3.5)
    const d = r.data()
    expect(d.columns.hudReticleMs).toEqual([2.5])
    expect(d.columns.hudReticleN).toEqual([1])
  })

  it('writes late GPU results to the frame that issued them, blank where a pass was not seen', () => {
    const r = new FrameRecorder()
    r.start(4)
    const a = r.beginFrame(0, 0)
    const b = r.beginFrame(8, 1)
    r.beginFrame(16, 2)
    r.gpuFrame(a, 9.5)
    const sums = new Float64Array(PASS_COST_NAMES.length)
    const seen = new Uint8Array(PASS_COST_NAMES.length)
    sums[PASS_COST_NAMES.indexOf('scene')] = 7
    seen[PASS_COST_NAMES.indexOf('scene')] = 1
    r.gpuPasses(b, sums, seen)
    r.gpuFrame(99, 1) // an id outside the record is dropped
    const d = r.data()
    expect(d.columns.gpu).toEqual([9.5, null, null])
    expect(d.columns['gpu.scene']).toEqual([null, 7, null])
    expect(d.columns['gpu.ao']).toEqual([null, null, null])
  })

  it('stops by itself when full and keeps taking late GPU results', () => {
    const r = new FrameRecorder()
    r.start(2)
    const a = r.beginFrame(0, 0)
    r.beginFrame(8, 1)
    expect(r.beginFrame(16, 2)).toBe(-1)
    expect(r.active).toBe(false)
    r.gpuFrame(a, 4)
    expect(r.data().columns.gpu).toEqual([4, null])
  })

  it('ids keep growing across records, so a late result of an old record never lands in a new one', () => {
    const r = new FrameRecorder()
    r.start(2)
    const old = r.beginFrame(0, 0)
    r.start(2)
    const fresh = r.beginFrame(0, 0)
    expect(fresh).toBeGreaterThan(old)
    r.gpuFrame(old, 3)
    expect(r.data().columns.gpu).toEqual([null])
  })

  it('names every column once', () => {
    expect(new Set(FRAME_COLUMNS).size).toBe(FRAME_COLUMNS.length)
    expect(() => frameColumn('nope')).toThrow()
  })
})
