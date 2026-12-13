// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { QUADS_IN_FLIGHT, readbackMayRead, shouldStartReadback } from './shieldLightGpu'

// The readback's landing decision (`landReadbacks`): Chromium's `getBufferSubData` is a synchronous
// round trip that answers only after every command queued before it (the whole 3D frame), so the
// buffer is read only on a pass after the one that first saw the fence signaled and after the
// animation frame marked it — poll in one frame, read in the next.

describe('shieldLightGpu readback: the buffer is not read on the pass its fence is first seen signaled', () => {
  it('waits while the fence has not signaled or the frame mark has not run', () => {
    expect(readbackMayRead(null, false, 3)).toBe(false) // never signaled
    expect(readbackMayRead(3, false, 3)).toBe(false) // first seen signaled on this pass, mark not run
    expect(readbackMayRead(3, false, 9)).toBe(false) // mark never runs: the read waits for it
  })
  it('never reads on the pass that saw the fence, even with the mark already run', () => {
    expect(readbackMayRead(3, true, 3)).toBe(false)
    expect(readbackMayRead(3, true, 4)).toBe(true) // a later pass with the mark: read
  })
  it('lands a raster on the first pass after the one that first saw its fence signaled', () => {
    // The fence signals from pass 3; the frame mark runs between passes (as the rAF does before the
    // next frame's paint). The reads are exactly the passes after the observation.
    let signaledPass: number | null = null
    let ready = false
    const reads: number[] = []
    for (let pass = 1; pass <= 6; pass++) {
      if (signaledPass === null && pass >= 3) signaledPass = pass
      else if (signaledPass !== null && !ready && pass > signaledPass) ready = true
      if (readbackMayRead(signaledPass, ready, pass)) reads.push(pass)
    }
    expect(reads).toEqual([4, 5, 6])
  })
})

describe('shieldLightGpu readback: a raster is started only for work not already done', () => {
  it('an unchanged key starts no new raster', () => {
    // Landed for this key: no redraw, no re-read.
    expect(shouldStartReadback(true, 'k', [], QUADS_IN_FLIGHT)).toBe(false)
    // In flight for this key: not started again.
    expect(shouldStartReadback(false, 'k', [{ key: 'k' }], QUADS_IN_FLIGHT)).toBe(false)
    // The ring is full: nothing new until one lands.
    expect(shouldStartReadback(false, 'k', [{ key: 'a' }, { key: 'b' }], QUADS_IN_FLIGHT)).toBe(false)
    // Room, and the key not in flight: started.
    expect(shouldStartReadback(false, 'k', [{ key: 'a' }], QUADS_IN_FLIGHT)).toBe(true)
    expect(shouldStartReadback(false, 'k', [], QUADS_IN_FLIGHT)).toBe(true)
  })
})