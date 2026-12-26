// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { loopLevelAt, loopVoicesOf, voicesAt, type LoopCurve, type ProjectileLoopEntry } from './projectileLoops'
import { falloffFrom } from './soundSpatial'

const DIST = '49f32248'

/** A loop of three takes in one layer, as the manifest lists the rocket's (test data). */
function loop(lsnd: string, durations: number[], curves: LoopCurve[] = []): ProjectileLoopEntry {
  return {
    lsnd,
    marker: 'aaaa0001',
    scale: 'bbbb0002',
    sound: { takes: durations.map((d, i) => ({ file: `foot_${lsnd.slice(0, 6)}${i}0.ogg`, durationMs: d, gainDb: 0 })), layers: [durations.map((_, i) => i)], rtpcs: [curves] },
    distanceRtpc: DIST,
    maxRadius: 20,
  }
}

describe('projectile loop voices', () => {
  const flight = { index: 7, key: 'rocket', startMs: 10_000, endMs: 13_000 }
  const loops = [loop('73d08a7c', [4400, 4450, 4500]), loop('7fef284d', [6600, 7500, 8500])]

  it('starts both loops at launch and stops them at the detonation', () => {
    const voices = loopVoicesOf(flight, loops)
    expect(voices.map((v) => v.loop)).toEqual([0, 1])
    for (const v of voices) {
      expect(v.startMs).toBe(10_000)
      expect(v.endMs).toBe(13_000)
    }
    expect(voicesAt(voices, 9_999)).toHaveLength(0)
    expect(voicesAt(voices, 10_000)).toHaveLength(2)
    expect(voicesAt(voices, 12_999)).toHaveLength(2)
    expect(voicesAt(voices, 13_000)).toHaveLength(0)
  })

  it('plays the same take after a seek back', () => {
    const a = loopVoicesOf(flight, loops)
    const later = voicesAt(a, 12_000).map((x) => x.voice.take.file)
    const b = loopVoicesOf(flight, loops)
    expect(voicesAt(b, 11_000).map((x) => x.voice.take.file)).toEqual(later)
    expect(voicesAt(b, 11_000)[0].offsetMs).toBe(1_000)
  })

  it('ends a voice with its take when the flight outlasts it', () => {
    const long = { ...flight, endMs: 30_000 }
    const v = loopVoicesOf(long, [loop('73d08a7c', [4400])])[0]
    expect(v.endMs).toBe(long.startMs + 4400)
  })
})

describe('projectile loop level by distance', () => {
  it('follows the falloff: 1 at 0, 0.18 at 18, 0 at 20 world units', () => {
    const falloff = falloffFrom({ volume: [[0, 0, 4], [18, -0.82, 4], [20, -1, 4]] })
    const v = { falloff, curves: [], distanceRtpc: DIST, maxRadius: 20 }
    expect(loopLevelAt(v, 0).gain).toBeCloseTo(1, 6)
    expect(loopLevelAt(v, 18).gain).toBeCloseTo(0.18, 6)
    expect(loopLevelAt(v, 20).gain).toBe(0)
  })

  it('reads the distance pitch at its four points', () => {
    const pitch: LoopCurve = { rtpcId: DIST, param: 'pitch_cents', scaling: 0, points: [[0, 663, 4], [1.45, -227, 4], [35.8, -417, 4], [200, -3781, 4]] }
    const v = { curves: [pitch], distanceRtpc: DIST }
    expect(loopLevelAt(v, 0).cents).toBeCloseTo(663, 6)
    expect(loopLevelAt(v, 1.45).cents).toBeCloseTo(-227, 6)
    expect(loopLevelAt(v, 35.8).cents).toBeCloseTo(-417, 6)
    expect(loopLevelAt(v, 200).cents).toBeCloseTo(-3781, 6)
  })

  it('reads the distance gain by the RTPC law', () => {
    // Stored v for gains 0, 1.61, 2.44, 1.01, 1 (v < 0: 1 + v; v >= 0: 1 / (1 - v)).
    const stored = (g: number) => (g < 1 ? g - 1 : 1 - 1 / g)
    const gain: LoopCurve = {
      rtpcId: DIST,
      param: 'volume',
      scaling: 2,
      points: [[0, stored(0), 4], [0.73, stored(1.61), 4], [1.22, stored(2.44), 4], [7.85, stored(1.01), 4], [200, stored(1), 4]],
    }
    const v = { curves: [gain], distanceRtpc: DIST }
    expect(loopLevelAt(v, 0).gain).toBeCloseTo(0, 6)
    expect(loopLevelAt(v, 0.73).gain).toBeCloseTo(1.61, 6)
    expect(loopLevelAt(v, 1.22).gain).toBeCloseTo(2.44, 6)
    expect(loopLevelAt(v, 7.85).gain).toBeCloseTo(1.01, 6)
    expect(loopLevelAt(v, 200).gain).toBeCloseTo(1, 6)
  })
})
