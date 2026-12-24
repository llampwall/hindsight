// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { FILM_REST_MS, FILM_TICK_JUMP, FILM_TICK_MS, filmTickDue, filmTickForce, filmTickRest, filmTickState, poseHeldOn } from './filmTick3d'

describe('filmTickDue', () => {
  it('ticks the first frame, then at most once per wall budget while the frame moves', () => {
    const s = filmTickState()
    expect(filmTickDue(s, 100, 0)).toBe(true) // forced by the first frame
    // 120 Hz: every second frame is a tick, the in-between one is not (the frame moved, but the
    // wall clock has not had a 60 Hz budget).
    expect(filmTickDue(s, 100 + 1 / 60, 1000 / 120)).toBe(false)
    expect(filmTickDue(s, 100 + 2 / 60, 2000 / 120)).toBe(true)
    expect(filmTickDue(s, 100 + 3 / 60, 3000 / 120)).toBe(false)
    expect(filmTickDue(s, 100 + 4 / 60, 4000 / 120)).toBe(true)
    // A true 60 Hz display ticks every frame: the frames arrive after about 16.6 ms, already
    // past the budget of 16.6 - 1 (the 1 ms slack).
    for (let i = 0; i < 10; i++) expect(filmTickDue(s, 100 + (i + 5) / 60, 5000 / 60 + (i + 1) * 1000 / 60)).toBe(true)
  })

  it('ticks a moved frame once the wall budget is met, and not before', () => {
    const s = filmTickState()
    expect(filmTickDue(s, 1, 0)).toBe(true)
    expect(filmTickDue(s, 1, 5)).toBe(false) // paused: the frame did not move
    expect(filmTickDue(s, 2, 5)).toBe(false) // moved, but the wall clock has not had a budget
    expect(filmTickDue(s, 2, FILM_TICK_MS + 0.001)).toBe(true) // budget met: the tick takes the moved frame
    expect(filmTickDue(s, 2, FILM_TICK_MS + 10)).toBe(false) // same frame again: nothing to do
  })

  it('ticks a picture that comes early after a late one, and still 60 a second at most', () => {
    const s = filmTickState()
    let film = 100
    // A 60 Hz screen under load: late by 10 ms, then back on its beat.
    for (const now of [0, 16.7, 43.4, 50, 66.7]) expect(filmTickDue(s, ++film, now), `at ${now}`).toBe(true)
    // Pictures 2 ms early and late in turn: the first early one is held, and none after it.
    const uneven = filmTickState()
    const held: number[] = []
    for (let i = 0; i < 600; i++) if (!filmTickDue(uneven, 100 + i / 2, (i * 1000) / 60 + (i % 2 ? -2 : 2))) held.push(i)
    expect(held).toEqual([1])
    // A 144 Hz screen for a second.
    const fast = filmTickState()
    let ticks = 0
    for (let i = 0; i < 144; i++) if (filmTickDue(fast, 100 + i / 5, (i * 1000) / 144)) ticks++
    expect(ticks).toBeLessThanOrEqual(61)
    expect(ticks).toBeGreaterThan(55)
  })

  it('never ticks while the frame is unchanged (paused), no matter how long the wall clock runs', () => {
    const s = filmTickState()
    expect(filmTickDue(s, 10, 0)).toBe(true)
    for (let i = 1; i <= 20; i++) expect(filmTickDue(s, 10, i * 100)).toBe(false)
  })

  it('ticks immediately on a forced jump, and the force clears with the tick', () => {
    const s = filmTickState()
    expect(filmTickDue(s, 100, 0)).toBe(true)
    // A seek forward within the wall budget: the scene forces the tick, it runs at once, not at
    // the next 60 Hz slot. (The scene detects the jump: the frame moved more than
    // FILM_TICK_JUMP from the last ticked frame.)
    filmTickForce(s)
    expect(filmTickDue(s, 200, 1)).toBe(true)
    // And back.
    filmTickForce(s)
    expect(filmTickDue(s, 101, 2)).toBe(true)
    // The force is spent: the next unforced frame obeys the wall budget.
    expect(filmTickDue(s, 101, 3)).toBe(false)
  })

  it('every frame is a tick with the switch off, even while paused (the old behavior)', () => {
    const s = filmTickState()
    for (let i = 0; i < 10; i++) expect(filmTickDue(s, 100, i * 8, true)).toBe(true)
  })

  it('a force on the same frame is a tick (a view change, a (re)load)', () => {
    const s = filmTickState()
    expect(filmTickDue(s, 100, 0)).toBe(true)
    expect(filmTickDue(s, 100, 1)).toBe(false)
    filmTickForce(s)
    expect(filmTickDue(s, 100, 2)).toBe(true)
  })

  it('exposes the budget and the jump', () => {
    expect(FILM_TICK_MS).toBeCloseTo(1000 / 60 - 1, 9)
    expect(FILM_TICK_JUMP).toBe(2)
  })

  it('holds an unseen player on his off frame, and nobody on the frame a seek forces', () => {
    const tick = { tick: true, forced: false, moved: true }
    expect(poseHeldOn(tick, true, true)).toBe(true)
    expect(poseHeldOn(tick, true, false)).toBe(false)
    expect(poseHeldOn(tick, false, true)).toBe(false)
    expect(poseHeldOn({ ...tick, forced: true }, true, true)).toBe(false)
  })

  it('poses a player in view on every picture of a moving film, an unseen one on ticks only', () => {
    const between = { tick: false, forced: false, moved: true }
    expect(poseHeldOn(between, false, true)).toBe(false)
    expect(poseHeldOn(between, true, false)).toBe(true)
    // At rest his pose is the one he has.
    expect(poseHeldOn({ ...between, moved: false }, false, false)).toBe(true)
  })
})

describe('filmTickRest', () => {
  /** One screen frame: whether it was a forced tick. */
  const screen = (s: ReturnType<typeof filmTickState>, frame: number, now: number) => {
    filmTickRest(s, frame, now)
    const forced = s.forced
    filmTickDue(s, frame, now)
    return forced
  }

  it('forces nothing while the film plays', () => {
    const s = filmTickState()
    screen(s, 100, 0)
    let forced = 0
    for (let i = 1; i < 400; i++) if (screen(s, 100 + i / 6, i * 5.5)) forced++
    expect(forced).toBe(0)
  })

  it('forces a one-frame step of a resting film, once', () => {
    const s = filmTickState()
    screen(s, 100, 0)
    expect(screen(s, 100, FILM_REST_MS + 1)).toBe(true) // came to rest
    expect(screen(s, 100, 500)).toBe(false)
    expect(screen(s, 101, 1000)).toBe(true)
    expect(screen(s, 101, 1200)).toBe(false) // posed by the step itself
  })

  it('forces one tick when the film comes to rest', () => {
    const s = filmTickState()
    screen(s, 100, 0)
    for (let i = 1; i < 20; i++) screen(s, 100 + i, i * 33)
    const at = 19 * 33
    expect(screen(s, 119, at + 50)).toBe(false)
    expect(screen(s, 119, at + FILM_REST_MS)).toBe(true)
    expect(screen(s, 119, at + 900)).toBe(false)
  })
})
