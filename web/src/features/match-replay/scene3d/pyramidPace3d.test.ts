// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it } from 'vitest'

import { applyMask, PACE_REACH, pickMask, pyramidBlitGateNow, PYRAMID_EVERY_MAX, pyramidEveryNow, pyramidLandNow, pyramidPaceNow, recordMask } from './pyramidPace3d'

describe('pyramidPace3d', () => {
  afterEach(() => { delete window.__it3dPerfToggles })

  it('reads the knob, off when unset or malformed', () => {
    expect(pyramidPaceNow()).toBe('off')
    window.__it3dPerfToggles = { pyramidPace: 'skip' } as never
    expect(pyramidPaceNow()).toBe('skip')
    window.__it3dPerfToggles = { pyramidPace: 'nope' } as never
    expect(pyramidPaceNow()).toBe('off')
  })

  it('reads pyramidLand (thread when unset or malformed) and pyramidEvery (whole 1 to 8, else 1)', () => {
    expect(pyramidLandNow()).toBe('thread')
    expect(pyramidEveryNow()).toBe(1)
    window.__it3dPerfToggles = { pyramidLand: 'latch', pyramidEvery: 3 } as never
    expect(pyramidLandNow()).toBe('latch')
    expect(pyramidEveryNow()).toBe(3)
    for (const bad of [0, 2.5, 9, '2', -1]) {
      window.__it3dPerfToggles = { pyramidLand: 'soon', pyramidEvery: bad } as never
      expect(pyramidLandNow()).toBe('thread')
      expect(pyramidEveryNow()).toBe(1)
    }
    window.__it3dPerfToggles = { pyramidEvery: PYRAMID_EVERY_MAX } as never
    expect(pyramidEveryNow()).toBe(PYRAMID_EVERY_MAX)
  })

  it('reads pyramidBlitGate, on unless set to false', () => {
    expect(pyramidBlitGateNow()).toBe(true)
    window.__it3dPerfToggles = { pyramidBlitGate: false } as never
    expect(pyramidBlitGateNow()).toBe(false)
    window.__it3dPerfToggles = { pyramidBlitGate: 'no' } as never
    expect(pyramidBlitGateNow()).toBe(true)
  })

  it('keeps a copy of the flags by integer film frame', () => {
    const masks = new Map<number, Uint8Array>()
    const visible = new Uint8Array([1, 0, 1, 1, 0, 0])
    recordMask(masks, 12.7, visible, 4)
    visible[0] = 0
    expect([...masks.get(12)!]).toEqual([1, 0, 1, 1])
  })

  it('picks its own frame, else the nearest within reach before it', () => {
    const masks = new Map<number, Uint8Array>([[10, new Uint8Array([1, 1])], [12, new Uint8Array([0, 1])]])
    expect([...pickMask(masks, 12.2, 2).mask!]).toEqual([0, 1])
    expect([...pickMask(masks, 11.9, 2).mask!]).toEqual([1, 1])
    expect(pickMask(masks, 12 + PACE_REACH + 1, 2)).toEqual({ mask: null, sizeMiss: false })
    expect(pickMask(masks, 9, 2)).toEqual({ mask: null, sizeMiss: false })
  })

  it('refuses a mask kept for another unit count', () => {
    const masks = new Map<number, Uint8Array>([[5, new Uint8Array([1, 1, 1])]])
    expect(pickMask(masks, 5, 2)).toEqual({ mask: null, sizeMiss: true })
  })

  it('sets only the units whose flag differs', () => {
    const visible = new Uint8Array([1, 1, 0, 0])
    const calls: [number, boolean][] = []
    applyMask(new Uint8Array([1, 0, 1, 0]), visible, (u, on) => calls.push([u, on]))
    expect(calls).toEqual([[1, false], [2, true]])
  })
})
