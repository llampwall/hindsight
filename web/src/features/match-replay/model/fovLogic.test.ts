// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * fovLogic.test.ts — the field-of-view rule (CONFIRMED by the Library from the game's exe,
 * `P:\software\infinite-library\docs\research\scope-zoom.md`, "Player field of view").
 */
import { describe, expect, it } from 'vitest'

import { GAME_FOV_DEFAULT, GAME_FOV_MAX, GAME_FOV_MIN, verticalFovOf, zoomedVerticalFovOf } from './fovLogic'

const ASPECT_16_9 = 16 / 9
const ASPECT_4_3 = 4 / 3

/** picture magnification: the ratio of the half-field tangents, unzoomed over zoomed (what the eye sees grow). */
function pictureMagnification(settingDeg: number, m: number, aspect: number): number {
  const unzoomed = (verticalFovOf(settingDeg) * Math.PI) / 360
  const zoomed = (zoomedVerticalFovOf(settingDeg, m, aspect) * Math.PI) / 360
  return Math.tan(unzoomed) / Math.tan(zoomed)
}

/**
 * The corrected closed form, written out independently of `zoomedVerticalFovOf` (a second,
 * from-scratch implementation of the same spec), used to check the clamp without relying on the
 * function under test to mark its own homework.
 */
function expectedZoomedVertical(settingDeg: number, m: number, aspect: number): number {
  const sDemi = (settingDeg * Math.PI) / 360
  const hCamDeg = (2 * Math.atan(Math.tan(sDemi) * aspect * 0.75) * 180) / Math.PI
  const hZDeg = Math.min(178.2, Math.max(1.8, hCamDeg / m))
  const hZDemi = (hZDeg * Math.PI) / 360
  const vZ = 2 * Math.atan(Math.tan(hZDemi) / aspect)
  return (0.785 * vZ * 180) / Math.PI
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
  // The zoom is linear in the camera's horizontal angle AT THE VIEWPORT'S ASPECT (the Hor+
  // widened angle), not the 4:3 setting: reproduces both of the Library's check values.
  it('a 1.6x sight magnifies the picture 2.13x at setting 108 and 1.85x at 78, at 16:9', () => {
    expect(Math.abs(pictureMagnification(108, 1.6, ASPECT_16_9) - 2.13)).toBeLessThan(0.02)
    expect(Math.abs(pictureMagnification(78, 1.6, ASPECT_16_9) - 1.85)).toBeLessThan(0.02)
  })

  it('the same sight magnifies less at 4:3 than at 16:9 (the zoom depends on the aspect)', () => {
    const at43 = pictureMagnification(108, 1.6, ASPECT_4_3)
    const at169 = pictureMagnification(108, 1.6, ASPECT_16_9)
    expect(at43).toBeLessThan(at169)
    // Cross-checked against the rule written out independently, for the 4:3 case.
    const unzoomed = (verticalFovOf(108) * Math.PI) / 360
    const zoomed43 = (expectedZoomedVertical(108, 1.6, ASPECT_4_3) * Math.PI) / 360
    expect(Math.tan(unzoomed) / Math.tan(zoomed43)).toBeCloseTo(at43, 6)
  })

  it('m = 1 gives the unzoomed drawn vertical (verticalFovOf) at any aspect', () => {
    expect(zoomedVerticalFovOf(108, 1, ASPECT_16_9)).toBeCloseTo(verticalFovOf(108), 6)
    expect(zoomedVerticalFovOf(78, 1, ASPECT_16_9)).toBeCloseTo(verticalFovOf(78), 6)
    expect(zoomedVerticalFovOf(108, 1, ASPECT_4_3)).toBeCloseTo(verticalFovOf(108), 6)
  })

  it('clamps the zoomed camera horizontal angle (at the viewport aspect) to 1.8..178.2 deg', () => {
    // At an extreme magnification the zoomed horizontal would fall under 1.8: held there.
    expect(zoomedVerticalFovOf(108, 1000, ASPECT_16_9)).toBeCloseTo(expectedZoomedVertical(108, 1000, ASPECT_16_9), 6)
    // At m under 1 (never produced by the sight ramp today, but the function does not assume it)
    // the zoomed horizontal would exceed 178.2: held there.
    expect(zoomedVerticalFovOf(108, 0.01, ASPECT_16_9)).toBeCloseTo(expectedZoomedVertical(108, 0.01, ASPECT_16_9), 6)
  })
})
