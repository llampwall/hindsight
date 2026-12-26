// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { planLoopSegments } from './projectileLoopMix'
import type { LoopPos } from './projectileLoopPlayer'
import { loopLevelAt, loopVoicesOf, type LoopCurve, type ProjectileLoopEntry } from './projectileLoops'
import { RTPC_STEP_S } from './vehicleEngineMix'

const DIST = '49f32248'

// Test data, the same as projectileLoopPlayer.test.ts: the falloff of fact 3 (1 at 0, 0.18 at 18,
// 0 at 20) and the distance pitch of fact 4.
const pitch: LoopCurve = { rtpcId: DIST, param: 'pitch_cents', scaling: 0, points: [[0, 663, 4], [1.45, -227, 4], [35.8, -417, 4], [200, -3781, 4]] }
const rocket: ProjectileLoopEntry = {
  lsnd: '73d08a7c',
  marker: 'aaaa0001',
  sound: { takes: [{ file: 'foot_00000001.ogg', durationMs: 4400, gainDb: 0, falloff: 'f1' }], layers: [[0]], rtpcs: [[pitch]] },
  falloffs: { f1: { volume: [[0, 0, 4], [18, -0.82, 4], [20, -1, 4]] } },
  distanceRtpc: DIST,
  maxRadius: 20,
}

// A rocket launched at 1 s and detonating at 3 s, flying away from a listener at the origin at
// 18 world units a second: 0 at launch, 18 one second later.
const voices = loopVoicesOf({ index: 0, key: 'rocket', startMs: 1_000, endMs: 3_000 }, [rocket])
const posOf = (_: number, ms: number): LoopPos => ({ x: ((ms - 1_000) / 1_000) * 18, y: 0, z: 0 })
const track = { voices, posOf }
const listenerAt = () => ({ x: 0, y: 0, z: 0, heading: 0 })
const rateAt = (cents: number) => 2 ** (cents / 1200)

describe('planLoopSegments — one rocket flight in the export', () => {
  it('the whole flight in the range: one voice from its launch, no offset, automation at the engine step', () => {
    const [s, ...rest] = planLoopSegments(track, { startMs: 1_000, endMs: 3_000 }, listenerAt)
    expect(rest).toHaveLength(0)
    expect(s.stem).toBe('foot_00000001')
    expect(s.voice.lsnd).toBe('73d08a7c')
    expect(s.startS).toBe(0)
    expect(s.offsetS).toBe(0)
    expect(s.stopS).toBe(2)
    expect(RTPC_STEP_S).toBe(0.05)
    expect(s.points).toHaveLength(40)
    expect(s.points[1].tS - s.points[0].tS).toBeCloseTo(RTPC_STEP_S, 9)
    // At launch, 0 units: whole gain 1, level 1, rate from +663 cents.
    expect(s.points[0].gain).toBeCloseTo(1, 6)
    expect(s.points[0].level).toBeCloseTo(1, 6)
    expect(s.points[0].rate).toBeCloseTo(rateAt(663), 6)
    // One second in, 18 units: the falloff's 0.18 (the chain's), the level node still 1 inside the
    // 20-unit radius, the pitch between its 1.45 and 35.8 points.
    const p = s.points[Math.round(1 / RTPC_STEP_S)]
    expect(p.tS).toBeCloseTo(1, 9)
    expect(p.gain).toBeCloseTo(0.18, 6)
    expect(p.level).toBeCloseTo(1, 6)
    expect(p.rate).toBeCloseTo(rateAt(-227 + ((18 - 1.45) / (35.8 - 1.45)) * (-417 + 227)), 6)
  })

  it('a voice launched before the range starts at the range start, mid-take at its offset', () => {
    const [s] = planLoopSegments(track, { startMs: 1_500, endMs: 4_000 }, listenerAt)
    expect(s.startS).toBe(0)
    expect(s.offsetS).toBeCloseTo(0.5, 9)
    expect(s.stopS).toBeCloseTo(1.5, 9) // its detonation, 3 s
    // Its first point is the flight's moment 1.5 s, 9 units away: the same rule as the live player.
    const live = loopLevelAt(s.voice, 9)
    expect(s.points[0].gain).toBeCloseTo(live.gain, 9)
    expect(s.points[0].rate).toBeCloseTo(rateAt(live.cents), 9)
  })

  it('a voice that outlasts the range is cut at the range end', () => {
    const [s] = planLoopSegments(track, { startMs: 0, endMs: 2_000 }, listenerAt)
    expect(s.startS).toBe(1)
    expect(s.offsetS).toBe(0)
    expect(s.stopS).toBe(2)
    expect(s.points[s.points.length - 1].tS).toBeLessThan(2)
  })

  it('a launch at a fractional doc time inside the range has its first point at the launch', () => {
    const v = loopVoicesOf({ index: 0, key: 'rocket', startMs: 1_000.4, endMs: 3_000 }, [rocket])
    const [s] = planLoopSegments({ voices: v, posOf }, { startMs: 0, endMs: 4_000 }, listenerAt)
    expect(s.startS).toBeCloseTo(1.0004, 9)
    expect(s.offsetS).toBe(0)
    expect(s.points[0].tS).toBe(s.startS)
    expect(s.points[0].rate).not.toBe(1) // a voice was found there: placed, not the silent default
  })

  it('a range that misses the flight places nothing; without a listener the voice is silent', () => {
    expect(planLoopSegments(track, { startMs: 3_000, endMs: 5_000 }, listenerAt)).toHaveLength(0)
    const [s] = planLoopSegments(track, { startMs: 1_000, endMs: 3_000 }, undefined)
    expect(s.points.every((p) => p.gain === 0 && p.level === 0 && p.rate === 1)).toBe(true)
  })
})
