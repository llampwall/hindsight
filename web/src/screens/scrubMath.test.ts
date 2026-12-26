// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it } from 'vitest'
import { atWholePixel, clampUnit, fractionAtFrame, frameAt } from './scrubMath'

it('clamps a bar fraction into [0, 1]', () => {
  expect(clampUnit(0)).toBe(0)
  expect(clampUnit(0.5)).toBe(0.5)
  expect(clampUnit(1)).toBe(1)
  expect(clampUnit(-0.2)).toBe(0)
  expect(clampUnit(1.7)).toBe(1)
  expect(clampUnit(Number.NaN)).toBe(0)
})

it('maps a bar position to the frame under it, clamped', () => {
  expect(frameAt(0, 1201)).toBe(0)
  expect(frameAt(1, 1201)).toBe(1200)
  expect(frameAt(0.5, 1201)).toBe(600)
  expect(frameAt(0.37, 1201)).toBe(Math.round(0.37 * 1200))
  expect(frameAt(-1, 1201)).toBe(0)
  expect(frameAt(2, 1201)).toBe(1200)
  expect(frameAt(0.5, 1)).toBe(0)
  expect(frameAt(0.5, 0)).toBe(0)
})

it('maps a frame back to its bar position', () => {
  expect(fractionAtFrame(0, 1201)).toBe(0)
  expect(fractionAtFrame(1200, 1201)).toBe(1)
  expect(fractionAtFrame(600, 1201)).toBeCloseTo(0.5, 10)
  expect(fractionAtFrame(-5, 1201)).toBe(0)
  expect(fractionAtFrame(9999, 1201)).toBe(1)
  expect(fractionAtFrame(0, 1)).toBe(0)
})

it('moves the playhead by whole screen pixels only', () => {
  expect(atWholePixel(0.5, 1000)).toBe(0.5)
  expect(atWholePixel(0.50049, 1000)).toBe(0.5)
  expect(atWholePixel(0.50051, 1000)).toBe(0.501)
  expect(atWholePixel(0.50049, 1000, 2)).toBe(0.5005)
  expect(atWholePixel(1, 1000)).toBe(1)
  // Not measured yet: the position as it is.
  expect(atWholePixel(0.12345, Number.POSITIVE_INFINITY)).toBe(0.12345)
  expect(atWholePixel(0.12345, 0)).toBe(0.12345)
  // A 13-minute film on a 1500 px bar: one second of its 30 frames is about two steps.
  const seen = new Set(Array.from({ length: 30 }, (_, i) => atWholePixel(fractionAtFrame(9000 + i, 23784), 1500)))
  expect(seen.size).toBeLessThanOrEqual(3)
})

it('round-trips position to frame and back without drift past a half step', () => {
  for (const frameCount of [1, 2, 60, 1201, 76000]) {
    const last = Math.max(0, frameCount - 1)
    for (let i = 0; i <= 20; i++) {
      const frame = frameAt(i / 20, frameCount)
      // The frame is quantized to integer steps of 1/last; the round trip drifts by at
      // most half a step.
      expect(Math.abs(fractionAtFrame(frame, frameCount) - i / 20)).toBeLessThanOrEqual(0.5 / last + 1e-9)
    }
  }
})
