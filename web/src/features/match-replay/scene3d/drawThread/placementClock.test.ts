// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { FilmClock } from './filmClock'
import { SignalClock } from './signalClock'

const RATE = 30 / 1000
function running(speed = 1) {
  const film = new FilmClock(0)
  for (let t = 0; t <= 1000; t += 10) film.set(t * RATE * speed, t)
  return film
}

describe('preparing the next picture at the same distance from drawing', () => {
  for (const place of [3, 8, 12]) for (const draw of [10, 17]) {
    it(`keeps steady pictures with ${place} ms placing and ${draw} ms drawing`, () => {
      const film = running()
      const signals = new SignalClock()
      // The callback can only run after the last picture and the next placement.
      const step = 1000 / 120
      const gap = Math.ceil((place + draw) / step) * step
      const shown: number[] = []
      let at = 1000, estimate = 0
      for (let i = 0; i < 45; i++) {
        signals.signal(at, at)
        const start = at + draw
        const interval = film.interval
        const next = film.forecast(start + signals.waitAfterPlacement(start, estimate))
        estimate = place
        at += gap
        film.set(at * RATE, at)
        expect(film.acceptPlacement(next, at, place, 8, Infinity, interval)).toBe(true)
        shown.push(next)
      }
      for (let i = 5; i < shown.length; i++) {
        expect((shown[i]! - shown[i - 1]!) / RATE).toBeCloseTo(gap, 6)
      }
    })
  }

  it('accounts for a 12 ms placement even though the signal-time gate rejects it', () => {
    const film = running()
    const frame = film.forecast(1000)
    expect(film.acceptPlacement(frame, 1013, 12, 8, Infinity, film.interval)).toBe(true)
    expect(film.near(frame, 1013, 8)).toBe(false)
  })

  it('rejects a stale placement, a paused film and seeks both ways', () => {
    const film = running()
    expect(film.acceptPlacement(film.forecast(1001), 1040, 8, 8, Infinity, film.interval)).toBe(false)
    for (const target of [30, 500, 2]) {
      const c = running()
      const interval = c.interval
      const predicted = c.forecast(1008)
      c.set(target, 1001)
      c.set(target, 1002)
      expect(c.acceptPlacement(predicted, 1008, 6, 8, Infinity, interval)).toBe(false)
      expect(c.read(1008)).toBe(target)
    }
  })

  it('does not let a prediction advance the clock, or pass its own rejection test', () => {
    for (const speed of [0.25, 1, 4]) {
      const c = running(speed)
      const future = c.forecast(1045)
      expect(c.acceptPlacement(future, 1010, 8, 8, Infinity, c.interval)).toBe(false)
      expect(c.read(1010)).toBeCloseTo(1010 * RATE * speed)
      const accepted = c.forecast(1018)
      expect(c.acceptPlacement(accepted, 1020, 6, 8, Infinity, c.interval)).toBe(true)
      expect(c.read(1016)).toBeCloseTo(accepted)
    }
  })

  it('discards the old run even when the page restarts at a nearly identical frame', () => {
    const c = running()
    const interval = c.interval
    const old = c.forecast(1005)
    c.set(30, 1002)
    c.set(30.09, 1005)
    c.set(30.18, 1008)
    expect(c.running).toBe(true)
    expect(c.acceptPlacement(old, 1011, 6, 8, Infinity, interval)).toBe(false)
    expect(c.acceptPlacement(old, 1011, 6, 8, Infinity, c.interval)).toBe(true)
  })

  it('follows actual gaps, ignores an outlier and never waits an extra refresh when late', () => {
    const c = new SignalClock()
    let signal = 0, receipt = 0
    for (const gap of [20, 20, 20, 20, 67, 20, 20]) {
      signal += 8
      receipt += gap
      c.signal(signal, receipt)
    }
    expect(c.waitAfterPlacement(receipt + 9, 6)).toBe(5)
    expect(c.waitAfterPlacement(receipt + 24, 6)).toBe(0)
    c.signal(signal + 500, receipt + 500)
    expect(c.waitAfterPlacement(receipt + 509, 6)).toBe(0)
  })
})
