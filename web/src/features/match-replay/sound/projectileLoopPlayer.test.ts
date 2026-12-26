// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { keepsVoices, loopFrameOf, projectilePointAt, type LoopPos } from './projectileLoopPlayer'
import { loopVoicesOf, type LoopCurve, type ProjectileLoopEntry } from './projectileLoops'
import { falloffFrom } from './soundSpatial'

const DIST = '49f32248'

// Test data: the falloff of fact 3 (1 at 0, 0.18 at 18, 0 at 20) and the distance pitch of fact 4.
const pitch: LoopCurve = { rtpcId: DIST, param: 'pitch_cents', scaling: 0, points: [[0, 663, 4], [1.45, -227, 4], [35.8, -417, 4], [200, -3781, 4]] }
const rocket: ProjectileLoopEntry = {
  lsnd: '73d08a7c',
  marker: 'aaaa0001',
  sound: { takes: [{ file: 'foot_00000001.ogg', durationMs: 4400, gainDb: 0, falloff: 'f1' }], layers: [[0]], rtpcs: [[pitch]] },
  falloffs: { f1: { volume: [[0, 0, 4], [18, -0.82, 4], [20, -1, 4]] } },
  distanceRtpc: DIST,
  maxRadius: 20,
}

// A rocket launched at 1 s, detonating at 3 s, 18 world units from the listener the whole flight.
const flight = { index: 0, key: 'rocket', startMs: 1_000, endMs: 3_000 }
const voices = loopVoicesOf(flight, [rocket])
const listener = { x: 0, y: 0, z: 0, heading: 0 }
const posOf = (): LoopPos => ({ x: 18, y: 0, z: 0 })

describe('ProjectileLoopPlayer — what it holds for a frame', () => {
  it('plays: one voice, its offset into the take, its gain and rate', () => {
    const [e, ...rest] = loopFrameOf(voices, 1_500, listener, posOf)
    expect(rest).toHaveLength(0)
    expect(e.key).toBe('0:0:0')
    expect(e.offsetMs).toBe(500)
    expect(e.gain).toBeCloseTo(0.18, 6)
    const cents = -227 + ((18 - 1.45) / (35.8 - 1.45)) * (-417 + 227)
    expect(e.rate).toBeCloseTo(2 ** (cents / 1200), 6)
    expect(falloffFrom(rocket.falloffs!.f1)).toBeDefined()
  })

  it('a seek into mid-flight starts mid-take', () => {
    expect(loopFrameOf(voices, 2_400, listener, posOf)[0].offsetMs).toBe(1_400)
  })

  it('a seek back before the launch holds nothing, and neither does the detonation', () => {
    expect(loopFrameOf(voices, 999, listener, posOf)).toHaveLength(0)
    expect(loopFrameOf(voices, 3_000, listener, posOf)).toHaveLength(0)
  })

  it('without a listener (paused 2D view) the voice is silent at rate 1', () => {
    const [e] = loopFrameOf(voices, 1_500, null, posOf)
    expect(e.gain).toBe(0)
    expect(e.rate).toBe(1)
  })
})

describe('ProjectileLoopPlayer — reverse play keeps its voices', () => {
  it('a beat backward within the resync jump keeps them; a seek or the first beat restarts them', () => {
    expect(keepsVoices(2_000, 2_016)).toBe(true) // playing forward
    expect(keepsVoices(2_000, 1_984)).toBe(true) // playing backward
    expect(keepsVoices(2_000, 500)).toBe(false) // a seek back
    expect(keepsVoices(2_000, 5_000)).toBe(false) // a seek forward
    expect(keepsVoices(null, 2_000)).toBe(false) // after a stop
  })
})

describe('projectilePointAt — the film path', () => {
  const pr = { t0: 10, p: [[0, 0, 0], [2, 4, 0]] as [number, number, number][], z: [1, 3] }
  it('moves straight between points and holds the last one', () => {
    expect(projectilePointAt(pr, 9)).toBeNull()
    expect(projectilePointAt(pr, 11)).toEqual({ x: 2, y: 0, z: 2 })
    expect(projectilePointAt(pr, 20)).toEqual({ x: 4, y: 0, z: 3 })
  })
})
