// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { SignalClock } from './signalClock'

/** A clock that saw the signals of a 100 Hz screen, every third one missed, up to t = 1000. */
function seen(): SignalClock {
  const c = new SignalClock()
  for (let t = 0; t <= 1000; t += 10) if (t % 30 !== 10) c.signal(t)
  return c
}

describe('SignalClock', () => {
  it('gives the wait left once the picture is placed', () => {
    expect(seen().spare(1002, 3)).toBeCloseTo(5)
  })
  it('gives none when placing lasts to the signal or past it', () => {
    expect(seen().spare(1008, 3)).toBe(0)
  })
  it('reads the screen by its shortest step, so a missed signal does not lengthen it', () => {
    expect(seen().spare(1021, 0)).toBeCloseTo(9)
  })
  it('gives none before it has seen enough signals', () => {
    const c = new SignalClock()
    for (let t = 0; t < 50; t += 10) c.signal(t)
    expect(c.spare(42, 0)).toBe(0)
  })
})