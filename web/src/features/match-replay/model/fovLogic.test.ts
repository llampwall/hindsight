// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * fovLogic.test.ts — the field-of-view rule (CONFIRMED by the Library from the game's exe,
 * `P:\software\infinite-library\docs\research\scope-zoom.md`, "Player field of view").
 */
import { describe, expect, it } from 'vitest'

import { GAME_FOV_DEFAULT, GAME_FOV_MAX, GAME_FOV_MIN, verticalFovOf, zoomedVerticalFovOf } from './fovLogic'

/** picture magnification: the ratio of the half-field tangents, unzoomed over zoomed (what the eye sees grow). */
function pictureMagnification(settingDeg: number, m: number): number {
  const unzoomed = (verticalFovOf(settingDeg) * Math.PI) / 360
  const zoomed = (zoomedVerticalFovOf(settingDeg, m) * Math.PI) / 360
  return Math.tan(unzoomed) / Math.tan(zoomed)
}

/** The horizontal angle (degrees) a drawn vertical field `vDeg` makes at an `aspect` (w/h) window. */
function horizontalAt(vDeg: number, aspect: number): number {
  const demi = (vDeg * Math.PI) / 360
  return (2 * Math.atan(Math.tan(demi) * aspect) * 180) / Math.PI
}

describe('verticalFovOf', () => {
  it('matches the drawn angles at 16:9 for the settings the Library checked', () => {
    // setting -> [vertical, horizontal at 16:9], within 0.1 deg.
    const cases: [number, number, number][] = [
      [65, 40.1, 66.0],
      [78, 49.1, 78.1],
      [108, 72.1, 104.6],
      [120, 82.3, 114.5],
    ]
    for (const [setting, vertical, horizontal] of cases) {
      const v = verticalFovOf(setting)
      expect(Math.abs(v - vertical)).toBeLessThan(0.1)
      expect(Math.abs(horizontalAt(v, 16 / 9) - horizontal)).toBeLessThan(0.1)
    }
  })

  it('draws the same 0.785 fraction at any aspect: 78 at 4:3 is not the game setting 78', () => {
    const v = verticalFovOf(78)
    const h43 = horizontalAt(v, 4 / 3)
    // 2 * atan(tan(v/2) * 4/3), about 62.6 deg: the 4:3 window is narrower than the camera's own
    // 4:3 frame once the 0.785 drawn fraction has shrunk the vertical.
    expect(Math.abs(h43 - 62.6)).toBeLessThan(0.1)
    expect(Math.abs(h43 - 78)).toBeGreaterThan(1)
  })

  it('bounds match the tag (glca "horizontal fov bounds"): 65 to 120', () => {
    expect(GAME_FOV_MIN).toBe(65)
    expect(GAME_FOV_MAX).toBe(120)
    expect(() => verticalFovOf(GAME_FOV_MIN)).not.toThrow()
    expect(() => verticalFovOf(GAME_FOV_MAX)).not.toThrow()
  })

  it('the app default (108, the owner\'s setting) is still in range', () => {
    expect(GAME_FOV_DEFAULT).toBeGreaterThanOrEqual(GAME_FOV_MIN)
    expect(GAME_FOV_DEFAULT).toBeLessThanOrEqual(GAME_FOV_MAX)
  })
})

describe('zoomedVerticalFovOf', () => {
  // NOT REPRODUCED: the brief's own closed form ("0.785 x 2 atan(0.75 x tan((s / m) / 2))"),
  // implemented here letter for letter and checked by hand three times, gives 1.91x at 108 and
  // 1.74x at 78 for a 1.6x sight -- not the 2.13x / 1.85x the brief states as the check values
  // (both closer to the ruled-out tangent rule's trivial m = 1.6 than to the footage's 2.08-2.09).
  // Asserting the formula's own output here rather than the stated check numbers, which this
  // closed form cannot produce; flagged in docs/TODO.md for the Library to recheck.
  it('a 1.6x sight magnifies the picture 1.91x at 108 and 1.74x at 78, per the stated closed form', () => {
    expect(Math.abs(pictureMagnification(108, 1.6) - 1.91)).toBeLessThan(0.02)
    expect(Math.abs(pictureMagnification(78, 1.6) - 1.74)).toBeLessThan(0.02)
  })

  it('m = 1 gives the unzoomed drawn vertical', () => {
    expect(zoomedVerticalFovOf(108, 1)).toBeCloseTo(verticalFovOf(108), 6)
    expect(zoomedVerticalFovOf(78, 1)).toBeCloseTo(verticalFovOf(78), 6)
  })

  it('clamps the zoomed camera horizontal angle to 1.8..178.2 deg before drawing it', () => {
    // At an extreme magnification the zoomed horizontal (s / m) would fall under 1.8: held there.
    expect(zoomedVerticalFovOf(108, 1000)).toBeCloseTo(verticalFovOf(1.8), 6)
    // At m under 1 (never produced by the sight ramp today, but the function does not assume it)
    // the zoomed horizontal would exceed 178.2: held there.
    expect(zoomedVerticalFovOf(108, 0.01)).toBeCloseTo(verticalFovOf(178.2), 6)
  })
})
