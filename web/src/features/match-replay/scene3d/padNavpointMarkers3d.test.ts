// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { NAV_STATE_FADE_S } from './padNavpoint3d'
import { GroupFade, navpointDistanceText, PadNavpoints3dLayer } from './padNavpointMarkers3d'

describe('navpointDistanceText', () => {
  it('writes world units as meters with one decimal and the unit, as the game does ("53.8m")', () => {
    expect(navpointDistanceText(17.65)).toBe('53.8m')
    expect(navpointDistanceText(0)).toBe('0.0m')
  })
})

describe('GroupFade', () => {
  it('eases to its opacity in the time of the HTML\'s transition, whatever the step', () => {
    const f = new GroupFade(1)
    f.aim(0, false)
    f.step(NAV_STATE_FADE_S / 2)
    expect(f.now).toBeCloseTo(0.5, 6)
    f.step(NAV_STATE_FADE_S)
    expect(f.now).toBe(0)
    // Turned back half way, it takes half the time back, as a transition does.
    f.aim(1, false)
    f.step(NAV_STATE_FADE_S / 2)
    f.aim(0, false)
    f.step(NAV_STATE_FADE_S / 4)
    expect(f.now).toBeCloseTo(0.25, 6)
    f.step(NAV_STATE_FADE_S / 4)
    expect(f.now).toBeCloseTo(0, 6)
  })

  it('is there at once for a marker that was not on screen', () => {
    const f = new GroupFade(0)
    f.aim(0.75, true)
    expect(f.now).toBe(0.75)
    f.step(1)
    expect(f.now).toBe(0.75)
  })
})

describe('the aspect the markers dock by', () => {
  const aspect = (ctx: { viewSize?: () => [number, number]; exportAspect?: () => number | null }) => {
    const layer = new PadNavpoints3dLayer({ root: {}, doc: {}, ...ctx } as never, { spots: [] } as never)
    return (layer as unknown as { viewAspect(): number }).viewAspect()
  }

  it('is the view\'s, an export\'s own while one runs, and 16:9 before the view is laid out', () => {
    expect(aspect({ viewSize: () => [1600, 720] })).toBeCloseTo(1600 / 720, 9)
    expect(aspect({ viewSize: () => [1600, 720], exportAspect: () => 9 / 16 })).toBe(9 / 16)
    expect(aspect({ viewSize: () => [1600, 720], exportAspect: () => null })).toBeCloseTo(1600 / 720, 9)
    expect(aspect({ viewSize: () => [0, 0] })).toBe(16 / 9)
    expect(aspect({})).toBe(16 / 9)
  })
})
