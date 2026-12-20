// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { clampTarget, FLUCTUATION_RING, FluctuationWindow, fluctuationAllows, GLOBAL_AUTO_EXPOSURE_OFFSET, meterExposure, meterRegionMeans, meterTargetStops, smoothEase, stepExposure, TargetEase, type ExposureMeterParams } from './autoExposure3d_logic'

const W = 44
const H = 28
const P: ExposureMeterParams = {
  percentiles: [0.5, 0.75, 0.95],
  influences: [1, 1, 1],
  averageInfluence: 0,
  histogramBucketScale: 16,
  brightnessSensitivity: 1,
  pixelScale: 1,
  addStops: 0,
}

const image = (f: (x: number, y: number) => number) => Float32Array.from({ length: W * H }, (_, i) => f(i % W, Math.floor(i / W)))

describe('meterExposure — the game\'s target from a lighting-only image', () => {
  it('a uniform image meters to the inverse of its level', () => {
    const v = (16 * 32) / 63
    expect(meterExposure(image(() => v), W, H, P)!.target).toBeCloseTo(-Math.log(v), 1)
  })

  it('twice the light lowers the target by ln 2', () => {
    const f = (x: number, y: number) => 0.5 + ((x * 7 + y * 3) % 11) * 0.3
    const a = meterExposure(image(f), W, H, P)!.target
    const b = meterExposure(image((x, y) => 2 * f(x, y)), W, H, P)!.target
    expect(a - b).toBeCloseTo(Math.LN2, 1)
  })

  it('the added stops add straight to the target, in stops', () => {
    const img = image((x) => 1 + x * 0.1)
    const base = meterExposure(img, W, H, P)!.target
    expect(meterExposure(img, W, H, { ...P, addStops: 0.3 })!.target).toBeCloseTo(base + 0.3 * Math.LN2, 6)
  })

  it('a region of weight 0 drops out', () => {
    // Region 0 is the top-left 4 x 4 pixels.
    const bright = image((x, y) => (x < 4 && y < 4 ? 12 : 2))
    const plain = image(() => 2)
    const weights = Array.from({ length: 77 }, (_, i) => (i === 0 ? 0 : 1))
    expect(meterExposure(bright, W, H, { ...P, regionWeights: weights })!.target).toBeCloseTo(meterExposure(plain, W, H, P)!.target, 6)
  })

  it('skips pixels that are not finite, and gives null without light', () => {
    const img = image((x) => 1 + x * 0.1)
    const holed = Float32Array.from(img)
    holed[5] = Number.NaN
    holed[W + 9] = Number.POSITIVE_INFINITY
    const a = meterExposure(img, W, H, P)!.target
    expect(meterExposure(holed, W, H, P)!.target).toBeCloseTo(a, 1)
    // A black frame still meters (the in-bucket interpolation gives bucket 0 a level), an
    // unmetered one does not.
    expect(Number.isFinite(meterExposure(image(() => 0), W, H, P)!.target)).toBe(true)
    expect(meterExposure(image(() => Number.NaN), W, H, P)).toBeNull()
  })
})

describe('meterTargetStops — the game\'s law (material 0017f091, cfxs sensitivity 1, exposed image)', () => {
  const MW = 192
  const MH = 108
  /** The meter column of pixel x, by meterExposure's own partition. */
  const colOf = (x: number) => {
    let c = 0
    while (c < 10 && Math.floor(((c + 1) * MW) / 11) <= x) c++
    return c
  }
  const uniform = (v: number) => new Float32Array(MW * MH).fill(v)

  it('a uniform image settles at -log2(lum) - 0.5 stops, at any light level', () => {
    for (const l of [0.02, 0.18, 0.5, 3]) {
      const m = meterTargetStops(uniform(l), MW, MH, Number.NaN)!
      expect(Math.abs(m.stops - (-Math.log2(l) + GLOBAL_AUTO_EXPOSURE_OFFSET))).toBeLessThan(0.1)
    }
  })

  it('at its own fixed point the target does not depend on the exposure it was drawn at', () => {
    const img = uniform(0.18)
    const s = meterTargetStops(img, MW, MH, Number.NaN)!.stops
    expect(meterTargetStops(img, MW, MH, s)!.stops).toBeCloseTo(s, 1)
  })

  it('meters the regions\' arithmetic mean: a dark scene with bright regions stays dark', () => {
    // 6 of 11 columns at 1, 5 at 1/64: the geometric mean would expose about 1.9 stops higher.
    const img = Float32Array.from({ length: MW * MH }, (_, i) => (colOf(i % MW) < 6 ? 1 : 1 / 64))
    const m = meterTargetStops(img, MW, MH, Number.NaN)!
    const arith = -Math.log2((6 + 5 / 64) / 11) + GLOBAL_AUTO_EXPOSURE_OFFSET
    const geo = -(5 * -6) / 11 + GLOBAL_AUTO_EXPOSURE_OFFSET
    expect(Math.abs(m.stops - arith)).toBeLessThan(0.15)
    expect(geo - m.stops).toBeGreaterThan(1.5)
    // Sensitivity 0 meters the geometric mean; the screen brightness adds its stops.
    expect(Math.abs(meterTargetStops(img, MW, MH, Number.NaN, 0)!.stops - geo)).toBeLessThan(0.3)
    expect(meterTargetStops(img, MW, MH, m.stops, 1, 0.25)!.stops).toBeCloseTo(meterTargetStops(img, MW, MH, m.stops, 1, 0)!.stops + 0.25, 9)
  })
})

describe('meterRegionMeans — the keep gate\'s per-region means', () => {
  const MW = 192
  const MH = 108

  it('a uniform image gives 77 equal means', () => {
    const means = meterRegionMeans(new Float32Array(MW * MH).fill(0.25), MW, MH)
    expect(means).toHaveLength(77)
    for (let r = 0; r < means.length; r++) expect(means[r]).toBeCloseTo(0.25, 12)
  })

  it('skips NaN pixels, as meterExposure skips them; an empty region is NaN', () => {
    const img = new Float32Array(MW * MH).fill(2)
    img[0] = Number.NaN // one pixel of region 0
    const means = meterRegionMeans(img, MW, MH)
    expect(means[0]).toBeCloseTo(2, 12) // the NaN pixel is skipped, the rest all meter 2
    const none = meterRegionMeans(new Float32Array(MW * MH).fill(Number.NaN), MW, MH)
    for (let r = 0; r < none.length; r++) expect(none[r]).toBeNaN()
  })

  it('splits by meterExposure\'s own boundaries', () => {
    // Column 0 spans [0, floor(192/11)); light it at 1, the rest at 4: every region's mean is its column's.
    const x0 = Math.floor(MW / 11)
    const img = Float32Array.from({ length: MW * MH }, (_, i) => (i % MW < x0 ? 1 : 4))
    const means = meterRegionMeans(img, MW, MH)
    for (let row = 0; row < 7; row++) {
      expect(means[row * 11]).toBeCloseTo(1, 12)
      for (let col = 1; col < 11; col++) expect(means[row * 11 + col]).toBeCloseTo(4, 12)
    }
  })
})

describe('stepExposure — clamped, eased, capped', () => {
  const law = { minStops: -5, maxStops: 5, maxChangeStops: 0.005, blendSpeed: 0.05 }

  it('snaps on the first frame, clamped to the range', () => {
    expect(stepExposure(Number.NaN, 0.5, law, 1)).toBe(0.5)
    expect(stepExposure(Number.NaN, 10, law, 1)).toBeCloseTo(5 * Math.LN2, 9)
  })

  it('never moves more than the cap per frame', () => {
    expect(stepExposure(0, 2, law, 1)).toBeCloseTo(0.005 * Math.LN2, 9)
    expect(stepExposure(0, -2, law, 2)).toBeCloseTo(-0.01 * Math.LN2, 9)
  })

  it('eases by the blend speed when the cap does not bind', () => {
    const free = { ...law, maxChangeStops: 100 }
    expect(stepExposure(0, 1, free, 1)).toBeCloseTo(0.05, 9)
  })

  it('the cap is a rate on real time, held to capFrames for a long frame', () => {
    const flat = { minStops: -5, maxStops: 5, maxChangeStops: 0.1, blendSpeed: 1.5, ease: false }
    // Half a 60 Hz frame (120 fps) moves half the game's per-frame change.
    expect(stepExposure(0, 2, flat, 0.5, null, 1)).toBeCloseTo(0.05 * Math.LN2, 12)
    // A 500 ms hitch (30 frames) moves one frame's 0.1 stop on the screen, 3 stops without the hold.
    expect(stepExposure(0, 5, flat, 30, null, 1)).toBeCloseTo(0.1 * Math.LN2, 12)
    expect(stepExposure(0, 5, flat, 30)).toBeCloseTo(3 * Math.LN2, 12)
  })
})

describe('smoothEase and TargetEase — the screen target without steps', () => {
  it('smoothEase runs 0 to 1 with zero slope at both ends', () => {
    expect(smoothEase(-1)).toBe(0)
    expect(smoothEase(0)).toBe(0)
    expect(smoothEase(0.5)).toBe(0.5)
    expect(smoothEase(1)).toBe(1)
    expect(smoothEase(2)).toBe(1)
    const h = 1e-6
    expect(smoothEase(h) / h).toBeLessThan(1e-5)
    expect((1 - smoothEase(1 - h)) / h).toBeLessThan(1e-5)
  })

  it('a new reading eases in from the value shown, never jumping, and a reset snaps', () => {
    const e = new TargetEase()
    expect(e.at(0)).toBeNaN()
    e.land(1, 0, 250) // first reading: taken at once
    expect(e.at(0)).toBe(1)
    e.land(2, 1000, 250)
    expect(e.at(1000)).toBe(1) // no jump on the frame it lands
    expect(e.at(1125)).toBeCloseTo(1.5, 12)
    expect(e.at(1250)).toBe(2)
    expect(e.at(5000)).toBe(2)
    // Frame by frame at 60 Hz the target never moves more than the ease's peak slope allows
    // (1.5 x the change over the interval per unit time).
    e.land(4, 2000, 250)
    let prev = e.at(2000)
    for (let ms = 2000 + 1000 / 60; ms < 2400; ms += 1000 / 60) {
      const v = e.at(ms)
      expect(Math.abs(v - prev)).toBeLessThanOrEqual(1.5 * 2 * (1000 / 60 / 250) + 1e-9)
      prev = v
    }
    // A reading landing mid-ease starts from where the target is, not where it was headed.
    e.land(0, 3000, 250)
    e.land(1, 3125, 250)
    expect(e.at(3125)).toBeCloseTo(4 - 4 * 0.5, 12)
    e.reset(-3)
    expect(e.at(3130)).toBe(-3)
  })
})

describe('the fluctuation window (display-scale.md section 9, the CPU step)', () => {
  const law = { minStops: -5, maxStops: 5, maxChangeStops: 0.1, blendSpeed: 1.5, ease: false }

  it('lowers only above the window max and raises only below its min; inside, it holds', () => {
    const w = { min: 0.2, max: 0.6 }
    expect(fluctuationAllows(0.7, w)).toBe(true)
    expect(fluctuationAllows(0.1, w)).toBe(true)
    expect(fluctuationAllows(0.4, w)).toBe(false)
    expect(fluctuationAllows(0.6, w)).toBe(false) // equal to an extreme holds (INFERRED)
    expect(fluctuationAllows(0.4, null)).toBe(true)
    expect(stepExposure(0.4, 0.2, law, 1, w)).toBe(0.4)
    expect(stepExposure(0.7, 0.2, law, 1, w)).toBeCloseTo(0.7 - 0.1 * Math.LN2, 12)
    // A first frame snaps whatever the window says.
    expect(stepExposure(Number.NaN, 0.2, law, 1, w)).toBe(0.2)
  })

  it('keeps the targets of the last range, newest first, at most 120', () => {
    const ring = new FluctuationWindow()
    expect(ring.extremes(0, 100)).toBeNull()
    ring.push(1, 0)
    ring.push(3, 50)
    ring.push(2, 120)
    expect(ring.extremes(120, 100)).toEqual({ min: 2, max: 3 }) // 0 ms is 120 ms old: out
    expect(ring.extremes(150, 100)).toEqual({ min: 2, max: 3 }) // 50 ms is exactly 100 old: in
    expect(ring.extremes(300, 100)).toBeNull()
    for (let i = 0; i < FLUCTUATION_RING + 5; i++) ring.push(i === 0 ? -9 : 0, 1000)
    expect(ring.extremes(1000, 100)).toEqual({ min: 0, max: 0 }) // the oldest fell off the ring
    ring.clear()
    expect(ring.extremes(1000, 100)).toBeNull()
  })

  it('a target that flips back within the window never moves the exposure (hysteresis)', () => {
    const ring = new FluctuationWindow()
    let s = 0.4
    // At 60 Hz the target alternates 0.2 / 0.6 around the exposure: within 0.1 s both are in the
    // window, so S stays put after the first frame.
    for (let f = 0; f < 30; f++) {
      const t = f % 2 === 0 ? 0.2 : 0.6
      const ms = (f * 1000) / 60
      ring.push(clampTarget(t, law), ms)
      s = stepExposure(s, t, law, 1, ring.extremes(ms, 100))
    }
    expect(s).toBeCloseTo(0.4 - 0.1 * Math.LN2, 12) // only frame 0 (window {0.2}) moved it
  })
})
