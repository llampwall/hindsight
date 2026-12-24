// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// canShoot.ts: the film's reloads as `canshootweapon` spans, ended by the refill read or a canceller.
import { describe, expect, it } from 'vitest'

import type { ReplayDocument } from '@/lib/api/types'

import { testReplayDoc } from '../test/testDoc'
import { canShootAt, noShootSpans } from './canShoot'

const FPS = 30
const BR = '0x2B1824D5'
// The doc's own frame clock (`frameToMs`: frame x interval), to the last bit.
const ms = (frame: number) => frame * (1000 / FPS)

function doc(over: Partial<ReplayDocument> = {}) {
  return testReplayDoc({
    frameIntervalMs: 1000 / FPS,
    frameCount: 301,
    tracks: [{ slot: 1, team: 0, xuid: 'A', startFrame: 0, endFrame: 300, points: Array.from({ length: 301 }, (_, t) => ({ t, x: 0, y: 0, z: 0, h: 0 })) }],
    loadouts: [{ t: 0, slot: 1, w: [BR] }],
    inventory: [{ t: 0, slot: 1, d: 0 }],
    ...over,
  })
}
const reload = (frame: number) => ({ t: frame, ms: ms(frame), slot: 1, kind: 'reload' })
const read = (frame: number, mag: number) => ({ t: frame, ms: ms(frame), slot: 1, w: 0, mag, src: 'delta' })

describe('noShootSpans and canShootAt', () => {
  it('a reload runs from its message to the magazine refill read', () => {
    const d = doc({ actions: [reload(60)], ammoReads: [read(50, 3), read(120, 36)] } as Partial<ReplayDocument>)
    expect(noShootSpans(d, 1)).toEqual([{ start: ms(60), end: ms(120) }])
    expect(canShootAt(d, 1, ms(30), 0)).toBeUndefined()
    const off = canShootAt(d, 1, ms(90), 0), on = canShootAt(d, 1, ms(150), 0)
    expect(off?.on).toBe(false)
    expect(off?.ageMs).toBeCloseTo(ms(30))
    expect(off?.priorMs).toBeUndefined()
    expect(on?.on).toBe(true)
    expect(on?.ageMs).toBeCloseTo(ms(30))
    expect(on?.priorMs).toBeCloseTo(ms(60))
  })
  it('a shot or a repeated reload message ends it first', () => {
    const shot = doc({ actions: [reload(60)], ammoReads: [read(50, 3), read(120, 36)], shots: [{ t: 80, slot: 1, w: '0x2B1824D542C9679F' }] } as Partial<ReplayDocument>)
    expect(noShootSpans(shot, 1)).toEqual([{ start: ms(60), end: ms(80) }])
    const cut = doc({ actions: [reload(60), reload(70), reload(70)], ammoReads: [read(50, 3), read(120, 36)] } as Partial<ReplayDocument>)
    expect(noShootSpans(cut, 1)).toEqual([{ start: ms(60), end: ms(70) }])
  })
  it('ends with the life', () => {
    const d = doc({ actions: [reload(290)] } as Partial<ReplayDocument>)
    expect(noShootSpans(d, 1)).toEqual([{ start: ms(290), end: ms(300) }])
  })
})
