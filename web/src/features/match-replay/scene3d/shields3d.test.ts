// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { BREAK_SECONDS, depletedRuns, HIT_SECONDS, NO_SHIELD_FX, shieldBreaks, shieldFxAt, shieldSamplesOf, type ShieldFx, type ShieldSamples } from './shields3d'

const FPS = 10
const fx = (s: ShieldSamples, f: number): ShieldFx => ({ ...shieldFxAt(s, f, FPS, { ...NO_SHIELD_FX }) })

// Full up to 10, a hit at 12 (1 -> 0.75), a hit at 20 (0.75 -> 0.5), a break at 24, then flat at 0,
// frame-by-frame recharge from 40 to 45 (0 -> 0.235), then flat.
const LIFE = shieldSamplesOf([
  { t: 0, sh: 1 }, { t: 10, sh: 1 }, { t: 11 }, { t: 12, sh: 0.75 }, { t: 20, sh: 0.5 }, { t: 24, sh: 0 },
  { t: 30, sh: 0 }, { t: 40, sh: 0 }, { t: 41, sh: 0.047 }, { t: 42, sh: 0.094 }, { t: 43, sh: 0.141 },
  { t: 44, sh: 0.188 }, { t: 45, sh: 0.235 }, { t: 90, sh: 0.235 },
])

describe('shieldSamplesOf', () => {
  it('keeps only the points that carry a measurement', () => {
    expect(LIFE.t).not.toContain(11)
    expect(LIFE.t).toHaveLength(LIFE.v.length)
  })
})

describe('shieldFxAt', () => {
  it('nothing when the shield is flat', () => {
    expect(fx(LIFE, 5)).toEqual(NO_SHIELD_FX)
    expect(fx(LIFE, 80)).toEqual({ ...NO_SHIELD_FX, value: 0.235 })
  })

  it('the value: the last measurement at or before the frame, full before the first', () => {
    expect(fx(LIFE, -3).value).toBe(1)
    expect(fx(LIFE, 11).value).toBe(1)
    expect(fx(LIFE, 12).value).toBe(0.75)
    expect(fx(LIFE, 23).value).toBe(0.5)
    expect(fx(LIFE, 30).value).toBe(0)
    expect(fx(LIFE, 42.5).value).toBe(0.094)
  })

  it('a recharge whose replication stops before full carries on at its rate to full', () => {
    // eb7f2f94: 1/64 a frame to 0.89 at 740, then no record until 888 (and no later sample).
    const life = shieldSamplesOf([{ t: 736, sh: 0.827 }, { t: 737, sh: 0.843 }, { t: 738, sh: 0.858 }, { t: 739, sh: 0.874 }, { t: 740, sh: 0.89 }, { t: 888 }])
    expect(fx(life, 740).value).toBeCloseTo(0.89, 6)
    expect(fx(life, 742).value).toBeCloseTo(0.89 + 2 * 0.016, 3)
    expect(fx(life, 742).recharge).toBe(1)
    expect(fx(life, 760).value).toBe(1)
    expect(fx(life, 760).recharge).toBe(0)
    expect(fx(life, 1223).value).toBe(1)
  })

  it('a later measurement holds the rise: flat stays, a higher one caps it', () => {
    expect(fx(LIFE, 80).value).toBe(0.235)
    const life = shieldSamplesOf([{ t: 10, sh: 0.5 }, { t: 11, sh: 0.6 }, { t: 20, sh: 0.7 }])
    expect(fx(life, 19).value).toBe(0.7)
  })

  it('a life whose first measurement is the break (full implied before it) breaks there', () => {
    // 05dfe4e9, one player: no shield sample before 13101, then 0 (nit37: no flood at 432.4).
    const life = shieldSamplesOf([{ t: 100 }, { t: 131, sh: 0 }, { t: 140 }])
    const at = fx(life, 132)
    expect(at.breakAge).toBeCloseTo(0.1, 6)
    expect(at.broke).toBeGreaterThan(0)
    expect(at.hit).toBeGreaterThan(0)
    expect(fx(life, 130).breakAge).toBe(-1)
  })

  it('nothing before the first measurement', () => {
    expect(fx(LIFE, -3).hit).toBe(0)
  })

  it('a hit glows at the published drop then decays, and fades out after its duration', () => {
    expect(fx(LIFE, 11.9).hit).toBe(0)
    const at = fx(LIFE, 12)
    expect(at.hit).toBeCloseTo(0.9)
    expect(at.broke).toBe(0)
    expect(fx(LIFE, 13).hit).toBeLessThan(at.hit)
    expect(fx(LIFE, 13).hit).toBeGreaterThan(0)
    expect(fx(LIFE, 12 + HIT_SECONDS * FPS).hit).toBe(0)
  })

  it('the last hit before the frame decides, not an earlier one', () => {
    expect(fx(LIFE, 20).hit).toBeCloseTo(0.9)
  })

  it('a break: glow and flash at the drop to zero, the flash\'s age advances with the frame', () => {
    const at = fx(LIFE, 24)
    expect(at.broke).toBe(1)
    expect(at.breakAge).toBe(0)
    expect(at.hit).toBeCloseTo(1)
    const later = fx(LIFE, 26)
    expect(later.broke).toBeCloseTo(1 - 0.2 / BREAK_SECONDS)
    expect(later.breakAge).toBeCloseTo(0.2)
    expect(fx(LIFE, 24 + BREAK_SECONDS * FPS).broke).toBe(0)
    // The break event's age runs on past the flash, while no newer measurement drops.
    expect(fx(LIFE, 24 + BREAK_SECONDS * FPS).breakAge).toBeCloseTo(BREAK_SECONDS)
  })

  it('a shield already at zero that stays at zero doesn\'t break', () => {
    expect(fx(LIFE, 31).broke).toBe(0)
    expect(fx(LIFE, 31).hit).toBe(0)
  })

  it('recharge holds as long as neighboring measurements rise, not beyond', () => {
    expect(fx(LIFE, 39).recharge).toBe(0)
    expect(fx(LIFE, 40.5).recharge).toBe(1)
    expect(fx(LIFE, 43.2).recharge).toBe(1)
    expect(fx(LIFE, 45).recharge).toBe(1)
    expect(fx(LIFE, 47.5).recharge).toBe(0)
  })

  it('the recharge\'s age starts at the rise\'s beginning, not the last measurement', () => {
    // The rise starts at 40 (0 -> 0.047 at 41): at 43.2, it has lasted 0.32 s.
    expect(fx(LIFE, 43.2).rechargeAge).toBeCloseTo(0.32)
    expect(fx(LIFE, 40.5).rechargeAge).toBeCloseTo(0.05)
    expect(fx(LIFE, 47.5).rechargeAge).toBe(-1)
  })

  it('sustained fire keeps the glow lit; it fades within half a second of the last hit', () => {
    const burst = shieldSamplesOf([
      { t: 0, sh: 1 }, { t: 1, sh: 0.9 }, { t: 2, sh: 0.8 }, { t: 3, sh: 0.7 }, { t: 4, sh: 0.6 }, { t: 30, sh: 0.6 },
    ])
    for (let f = 1; f <= 4.5; f += 0.25) expect(fx(burst, f).hit).toBeGreaterThan(0.25)
    expect(fx(burst, 4 + HIT_SECONDS * FPS).hit).toBe(0)
    expect(HIT_SECONDS).toBeLessThanOrEqual(0.5)
    expect(BREAK_SECONDS).toBeLessThanOrEqual(0.3)
  })

  it('the same value stepping forward or back, regardless of the previous frame', () => {
    const frames: number[] = []
    for (let f = 0; f <= 60; f += 0.25) frames.push(f)
    const forward = frames.map((f) => fx(LIFE, f))
    const backward = [...frames].reverse().map((f) => fx(LIFE, f)).reverse()
    expect(backward).toEqual(forward)
    const jumbled = frames.map((_, i) => fx(LIFE, frames[(i * 37) % frames.length]))
    expect(jumbled).toEqual(frames.map((_, i) => forward[(i * 37) % frames.length]))
  })
})

describe('shieldBreaks: the first zero after a shield above it, the break effect played', () => {
  it('once per drop to zero, not again until the shield has risen', () => {
    const pts = [{ t: 0, sh: 1 }, { t: 10, sh: 0.4 }, { t: 12, sh: 0 }, { t: 13 }, { t: 90, sh: 0 }, { t: 150, sh: 0.05 }, { t: 151, sh: 0.1 }, { t: 200, sh: 0.004 }, { t: 230 }]
    expect(shieldBreaks(4, pts, 'x4')).toEqual([{ slot: 4, xuid: 'x4', t: 12 }, { slot: 4, xuid: 'x4', t: 200 }])
  })

  it('none for a life that starts at zero and never rises, none without measurements', () => {
    expect(shieldBreaks(1, [{ t: 0, sh: 0 }, { t: 5, sh: 0 }])).toEqual([])
    expect(shieldBreaks(1, [{ t: 0 }, { t: 5 }])).toEqual([])
    expect(shieldBreaks(2, [{ t: 0, sh: 0 }, { t: 4, sh: 0.6 }, { t: 9, sh: 0 }])).toEqual([{ slot: 2, t: 9 }])
  })
})

describe('depletedRuns: the shield at zero, the broken shield arcs on', () => {
  it('from the drop to zero to the first rise, and to the life end when it never rises', () => {
    const pts = [{ t: 0, sh: 1 }, { t: 10, sh: 0.4 }, { t: 12, sh: 0 }, { t: 13 }, { t: 90, sh: 0 }, { t: 150, sh: 0.05 }, { t: 151, sh: 0.1 }, { t: 200, sh: 0 }, { t: 230 }]
    expect(depletedRuns(4, pts)).toEqual([{ slot: 4, t0: 12, t1: 150 }, { slot: 4, t0: 200, t1: 230 }])
  })

  it('none while the shield is up, none without measurements', () => {
    expect(depletedRuns(1, [{ t: 0, sh: 1 }, { t: 5, sh: 0.3 }])).toEqual([])
    expect(depletedRuns(1, [{ t: 0 }, { t: 5 }])).toEqual([])
    expect(depletedRuns(2, [{ t: 0, sh: 1 }, { t: 4, sh: 0 }, { t: 9 }], 'x1')).toEqual([{ slot: 2, xuid: 'x1', t0: 4, t1: 9 }])
  })
})
