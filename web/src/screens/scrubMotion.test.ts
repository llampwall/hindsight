// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { glideStep, rateLabel, shuttlePress, tooFarToGlide, GLIDE_TUNING } from './scrubMotion'

const FPS = 30

describe('glideStep', () => {
  it('runs at the cap across a long gap', () => {
    const step = glideStep(0, 600 * FPS, 1 / 60, FPS)
    expect(step.rate).toBe(GLIDE_TUNING.capX)
    expect(step.landed).toBe(false)
    expect(step.pos).toBeCloseTo(GLIDE_TUNING.capX * FPS / 60)
  })

  it('runs backward toward an earlier target', () => {
    const step = glideStep(600 * FPS, 0, 1 / 60, FPS)
    expect(step.rate).toBe(-GLIDE_TUNING.capX)
    expect(step.pos).toBeLessThan(600 * FPS)
  })

  it('closes a short gap at gap / catch-up, never below 1x', () => {
    expect(glideStep(0, 4 * FPS, 1 / 60, FPS).rate).toBeCloseTo(4 / GLIDE_TUNING.catchUpS)
    expect(glideStep(0, 0.2 * FPS, 1 / 60, FPS).rate).toBe(1)
  })

  it('lands exactly on the target instead of passing it', () => {
    const step = glideStep(0, 3, 1, FPS)
    expect(step).toEqual({ pos: 3, rate: 1, landed: true })
  })

  it('lands at once within a frame', () => {
    expect(glideStep(100, 100.5, 1 / 60, FPS)).toEqual({ pos: 100.5, rate: 0, landed: true })
  })

  it('reaches any target in finite steps, the picture moving every step', () => {
    let pos = 0
    let steps = 0
    const target = 750 * FPS
    while (steps < 10_000) {
      const s = glideStep(pos, target, 1 / 60, FPS)
      expect(s.pos).toBeGreaterThan(pos)
      pos = s.pos
      steps++
      if (s.landed) break
    }
    expect(pos).toBe(target)
    // 750 s at 32x is ~23.4 s of wall time, plus the eased landing.
    expect(steps / 60).toBeGreaterThan(23)
    expect(steps / 60).toBeLessThan(26)
  })
})

describe('tooFarToGlide', () => {
  it('glides up to what the cap covers in the settle time, and cuts past it, both ways', () => {
    const limit = GLIDE_TUNING.capX * GLIDE_TUNING.settleS * FPS
    for (const way of [1, -1]) {
      expect(tooFarToGlide(5000, 5000 + way * (limit - 1), FPS)).toBe(false)
      expect(tooFarToGlide(5000, 5000 + way * limit, FPS)).toBe(false)
      expect(tooFarToGlide(5000, 5000 + way * (limit + 1), FPS)).toBe(true)
    }
  })
})

describe('shuttlePress', () => {
  it('L from a pause plays at 1x, then climbs the ladder', () => {
    let s = shuttlePress({ shuttle: 0, playing: false }, 1)
    expect(s).toEqual({ shuttle: 0, playing: true })
    s = shuttlePress(s, 1)
    expect(s).toEqual({ shuttle: 2, playing: false })
    s = shuttlePress(s, 1); s = shuttlePress(s, 1); s = shuttlePress(s, 1)
    expect(s.shuttle).toBe(16)
    expect(shuttlePress(s, 1).shuttle).toBe(16)
  })

  it('J from playback turns around at 1x, then climbs backward', () => {
    let s = shuttlePress({ shuttle: 0, playing: true }, -1)
    expect(s).toEqual({ shuttle: -1, playing: false })
    s = shuttlePress(s, -1)
    expect(s.shuttle).toBe(-2)
  })

  it('the opposite key steps a fast shuttle down before reversing', () => {
    let s = shuttlePress({ shuttle: 8, playing: false }, -1)
    expect(s.shuttle).toBe(4)
    s = shuttlePress(s, -1); s = shuttlePress(s, -1)
    expect(s).toEqual({ shuttle: 0, playing: true })
    expect(shuttlePress(s, -1)).toEqual({ shuttle: -1, playing: false })
    expect(shuttlePress({ shuttle: -4, playing: false }, 1).shuttle).toBe(-2)
    expect(shuttlePress({ shuttle: -1, playing: false }, 1)).toEqual({ shuttle: 0, playing: true })
  })
})

describe('rateLabel', () => {
  it('reads the rate with its direction', () => {
    expect(rateLabel(0)).toBe('PAUSED')
    expect(rateLabel(1)).toBe('1x')
    expect(rateLabel(16)).toBe('16x ▶▶')
    expect(rateLabel(-8)).toBe('◀◀ 8x')
    expect(rateLabel(-1)).toBe('◀◀ 1x')
    expect(rateLabel(2.46)).toBe('2.5x ▶▶')
    expect(rateLabel(31.6)).toBe('32x ▶▶')
  })
})
