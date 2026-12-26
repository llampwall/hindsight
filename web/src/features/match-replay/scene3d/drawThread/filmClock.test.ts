// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { FilmClock } from './filmClock'

const RATE = 30 / 1000

/** play sends the film at an uneven page pace from `from` (ms) to `to`, each message one page frame late. */
function play(clock: FilmClock, from: number, to: number, rate = RATE, start = 100): number {
  const steps = [7, 14, 7, 21, 7, 7, 14]
  let at = from, i = 0, before = start
  while (at <= to) {
    clock.set(before, at)
    before = start + (at - from) * rate
    at += steps[i++ % steps.length]!
  }
  return at
}

describe('FilmClock', () => {
  it('shows a standing film exactly', () => {
    const c = new FilmClock(40)
    expect(c.read(5)).toBe(40)
    c.set(41.5, 10); c.set(41.5, 20)
    expect(c.read(500)).toBe(41.5)
  })

  it('gives evenly spaced pictures even steps of the film, whatever the pace of the messages', () => {
    const c = new FilmClock(100)
    const read: number[] = [], sent: number[] = []
    const steps = [7, 14, 7, 21, 7, 7, 14]
    let next = 0, i = 0, last = 100
    for (let t = 0; t < 2000; t++) {
      if (t === next) { last = 100 + t * RATE; c.set(last, t); next += steps[i++ % steps.length]! }
      if (t >= 500 && t % 18 === 0) { read.push(c.read(t)); sent.push(last) }
    }
    const worst = (a: number[]) => Math.max(...a.slice(1).map((f, k) => Math.abs(f - a[k]! - 18 * RATE))) / RATE
    expect(worst(read)).toBeLessThan(0.5)
    expect(worst(sent)).toBeGreaterThan(5)
  })

  it('stays with the page through late messages', () => {
    const c = new FilmClock(100)
    const at = play(c, 0, 3000)
    // Within the page frame the messages are late by.
    expect(Math.abs(c.read(at) - (100 + at * RATE)) / RATE).toBeLessThan(25)
  })

  it('stops exactly where the page stops, and jumps where it seeks', () => {
    const c = new FilmClock(100)
    const at = play(c, 0, 1000)
    c.read(at + 10)
    c.set(129.25, at + 10); c.set(129.25, at + 20)
    expect(c.read(at + 40)).toBe(129.25)
    const again = play(c, at + 50, at + 1000, RATE, 129.25)
    c.read(again)
    c.set(900, again + 5)
    expect(c.read(again + 9)).toBe(900)
    c.set(12, again + 15)
    expect(c.read(again + 19)).toBe(12)
  })

  it('runs through a short page stall, holds in a long one, never goes back or past the end', () => {
    const c = new FilmClock(100)
    const at = play(c, 0, 1000)
    const film = c.read(at)
    expect(c.read(at + 60) - film).toBeCloseTo(60 * RATE, 1)
    const held = c.read(at + 1000)
    expect(held - film).toBeLessThan(121 * RATE)
    expect(c.read(at + 2000)).toBe(held)
    expect(c.read(at)).toBe(held)
    expect(new FilmClock(5).read(0, 3)).toBe(5)
    const e = new FilmClock(100)
    expect(e.read(play(e, 0, 500), 105)).toBe(105)
  })

  it('follows a change of speed', () => {
    const c = new FilmClock(100)
    const at = play(c, 0, 1000)
    const film = c.read(at)
    const end = play(c, at, at + 1500, RATE * 4, film)
    expect(Math.abs(c.read(end) - (film + (end - at) * RATE * 4)) / (RATE * 4)).toBeLessThan(25)
  })

  it('keeps a picture read ahead only while the film runs on to it', () => {
    /** A film played to `at`, and the frame read then for a picture 5 ms later. */
    const ahead = () => { const c = new FilmClock(100), at = play(c, 0, 1000); return { c, at, film: c.read(at + 5) } }
    const on = ahead()
    expect(on.c.near(on.film, on.at + 5, 8)).toBe(true)
    expect(on.c.near(on.film, on.at + 40, 8)).toBe(false) // the signal came far later than expected
    for (const to of [25, 500, 129.9]) { // a seek back, ahead, and a pause
      const { c, at, film } = ahead()
      c.set(to, at + 1); c.set(to, at + 2)
      expect(c.near(film, at + 5, 8)).toBe(false)
      expect(c.read(at + 5)).toBe(to)
    }
    const { c, at, film } = ahead()
    for (let i = 0; i < 6; i++) c.set(500 + i * 0.2, at + 1 + i * 0.2 / RATE) // a seek, running again before the signal
    expect(c.running).toBe(true)
    expect(c.near(film, at + 35, 8)).toBe(false)
  })
})
