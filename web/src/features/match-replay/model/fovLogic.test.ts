// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * fovLogic.test.ts — the field-of-view rule (CONFIRMED by the Library from the game's exe,
 * `P:\software\infinite-library\docs\research\scope-zoom.md`, "Player field of view").
 */
import { describe, expect, it } from 'vitest'

import { GAME_FOV_DEFAULT, GAME_FOV_MAX, GAME_FOV_MIN, verticalFovOf } from './fovLogic'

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
