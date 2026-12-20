// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { FRAME_COLUMNS, FrameRecorder, frameColumn } from './frameRecord3d'
import { HUD_LIGHT_SOURCES } from './hudLightSources3d'
import { PASS_COST_NAMES } from './renderProfile3d'

describe('FrameRecorder', () => {
  it('has the Round 5 attribution columns, the scope ones right after hudHold', () => {
    const at = FRAME_COLUMNS.indexOf('hudHold')
    expect(FRAME_COLUMNS.slice(at + 1, at + 10)).toEqual(['scopeHold', 'scopeReadMs', 'scopeEncodeMs', 'scopePutMs', 'scopeDrawMs', 'scopeBoxPx', 'pyramidIssueMs', 'pyramidPollMs', 'pyramidReadMs'])
    for (const s of HUD_LIGHT_SOURCES) {
      expect(frameColumn(`up.${s}.ms`)).toBeGreaterThan(0)
      expect(frameColumn(`up.${s}.px`)).toBe(frameColumn(`up.${s}.ms`) + 1)
    }
    expect(frameColumn('up.scope.ms')).toBe(FRAME_COLUMNS.indexOf('up.scope.ms'))
  })

  it('adds the scope paints of one frame into its row', () => {
    const r = new FrameRecorder()
    r.start(4)
    r.beginFrame(0, 0)
    r.add(frameColumn('scopeReadMs'), 1.5)
    r.add(frameColumn('scopeReadMs'), 2)
    r.beginFrame(8, 1)
    expect(r.data().columns.scopeReadMs).toEqual([3.5, null])
  })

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

describe('FrameRecorder bounds', () => {
  it('ends at untilFilm with no row for the frame at or after it, then drains and is done', () => {
    const r = new FrameRecorder()
    r.start(100, {}, { untilFilm: 5 })
    expect(r.beginFrame(0, 0)).toBe(0)
    expect(r.beginFrame(8, 1)).toBe(1)
    expect(r.beginFrame(16, 4)).toBe(2)
    // Film 5 is at the bound: no row for it, the record ends and drains 16 (the default).
    expect(r.beginFrame(24, 5)).toBe(-1)
    expect(r.active).toBe(false)
    expect(r.frames).toBe(3)
    let s = r.status()
    expect(s.draining).toBe(true)
    expect(s.done).toBe(false)
    expect(s.firstFilm).toBe(0)
    expect(s.lastFilm).toBe(4)
    // The drain counts the next 16 drawn frames; the 16th makes the record done.
    for (let i = 0; i < 15; i++) expect(r.beginFrame(32 + 8 * i, 6 + i)).toBe(-1)
    s = r.status()
    expect(s.draining).toBe(true)
    expect(s.done).toBe(false)
    expect(r.beginFrame(160, 22)).toBe(-1)
    s = r.status()
    expect(s.draining).toBe(false)
    expect(s.done).toBe(true)
    expect(r.data().meta.drained).toBe(true)
    // Frames after the drain are inert again.
    expect(r.beginFrame(168, 23)).toBe(-1)
    expect(r.status().done).toBe(true)
  })

  it('a late gpuFrame for a recorded id lands during and after the drain', () => {
    const r = new FrameRecorder()
    r.start(100, {}, { untilFilm: 3, drainFrames: 4 })
    const a = r.beginFrame(0, 0)
    const b = r.beginFrame(8, 1)
    expect(r.beginFrame(16, 2)).toBe(2)
    expect(r.beginFrame(24, 3)).toBe(-1) // film 3 is at the bound: the record ends
    expect(r.beginFrame(32, 4)).toBe(-1) // drain 1
    r.gpuFrame(b, 7.5) // lands during the drain
    expect(r.beginFrame(40, 5)).toBe(-1) // drain 2
    expect(r.beginFrame(48, 6)).toBe(-1) // drain 3
    expect(r.beginFrame(56, 7)).toBe(-1) // drain 4: done
    expect(r.status().done).toBe(true)
    r.gpuFrame(a, 4) // lands after the drain
    const d = r.data()
    expect(d.columns.gpu).toEqual([4, 7.5, null])
    expect(d.meta.firstFilm).toBe(0)
    expect(d.meta.lastFilm).toBe(2)
    expect(d.meta.untilFilm).toBe(3)
    expect(d.meta.drained).toBe(true)
  })

  it('a zero drain ends the record at once, and stop() ends it done without draining', () => {
    const r = new FrameRecorder()
    r.start(100, {}, { untilFilm: 2, drainFrames: 0 })
    expect(r.beginFrame(0, 0)).toBe(0)
    expect(r.beginFrame(8, 1)).toBe(1)
    expect(r.beginFrame(16, 2)).toBe(-1) // film 2 is at the bound, drain 0: done at once
    const s = r.status()
    expect(s.draining).toBe(false)
    expect(s.done).toBe(true)
    expect(r.data().meta.drained).toBe(true)
    r.start(100, {}, { untilFilm: 9 })
    r.beginFrame(0, 0)
    r.stop()
    const stopped = r.status()
    expect(stopped.done).toBe(true)
    expect(stopped.draining).toBe(false)
    expect(r.data().meta.drained).toBe(false)
  })

  it('status reports the film span, null when nothing recorded; a full record stops done', () => {
    const r = new FrameRecorder()
    expect(r.status()).toEqual({ active: false, frames: 0, draining: false, done: false, firstFilm: null, lastFilm: null })
    r.start(2, {}, { untilFilm: 10 })
    r.beginFrame(0, 0)
    r.beginFrame(8, 1)
    expect(r.beginFrame(16, 2)).toBe(-1) // full: the record stops
    const s = r.status()
    expect(s.done).toBe(true)
    expect(s.draining).toBe(false)
    expect(s.firstFilm).toBe(0)
    expect(s.lastFilm).toBe(1)
    expect(r.data().meta.untilFilm).toBe(10)
  })
})
