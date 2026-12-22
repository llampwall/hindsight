// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { flightDistance, flightSeconds } from './shotFlight3d'

/** The Hydra's missile 003ce73c and rocket e0ac8a6c (libtool). */
const missile = { initialVelocity: 13, finalVelocity: 20, accelerationRange: [3, 10] as const, maxRange: 175 }
const rocket = { initialVelocity: 50, finalVelocity: 50, accelerationRange: [0, 0] as const, maxRange: 100 }

describe('the projectile speed rule', () => {
  const speedAt = (d: number) => 2e-4 / (flightSeconds(missile, d + 1e-4) - flightSeconds(missile, d - 1e-4))
  it('ramps in the distance flown, between the acceleration range\'s bounds', () => {
    expect(speedAt(1)).toBeCloseTo(13, 3)
    expect(speedAt(6.5)).toBeCloseTo(16.5, 3)
    expect(speedAt(30)).toBeCloseTo(20, 3)
  })

  it('distance and time are each other\'s inverse', () => {
    for (const f of [missile, rocket]) for (const d of [0.5, 3, 7, 10, 60]) expect(flightDistance(f, flightSeconds(f, d))).toBeCloseTo(d, 6)
    expect(flightDistance(missile, -1)).toBe(0)
  })

  it('one speed: equal velocities, a final velocity of 0, or a library without the range', () => {
    expect(flightSeconds(rocket, 100)).toBeCloseTo(2)
    expect(flightSeconds({ ...missile, finalVelocity: 0 }, 26)).toBeCloseTo(2)
    expect(flightSeconds({ ...missile, accelerationRange: undefined }, 26)).toBeCloseTo(2)
  })

  it('a zero-width range at 0 flies at the final velocity from launch (the Fuel Rod\'s 17 / 12)', () => {
    expect(flightSeconds({ initialVelocity: 17, finalVelocity: 12, accelerationRange: [0, 0], maxRange: 100 }, 24)).toBeCloseTo(2)
  })
})
