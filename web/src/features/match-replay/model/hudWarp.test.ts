// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it } from 'vitest'
import { HUD_WARP_MODE_NAME, HUD_WARP_SHIELD_NAME, hudWarpFrom, onServedHudWarps, servedHudWarp, setServedHudWarps, warpAtAspect, warpCanvasToView, warpNdc } from './hudWarp'
import { HUD_WARP_MODE, HUD_WARP_SHIELD, SERVED_HUD_WARPS } from './hudWarp.testdata'

afterEach(() => setServedHudWarps(null))

describe('warpNdc', () => {
  it('keeps the view center in place', () => {
    for (const w of [HUD_WARP_SHIELD, HUD_WARP_MODE]) {
      const [x, y] = warpNdc(w, 0, 0)
      expect(x).toBeCloseTo(0, 9)
      expect(y).toBeCloseTo(0, 9)
    }
  })

  it('shrinks the shield screen toward the center (0.79 x 0.77 there)', () => {
    expect(warpNdc(HUD_WARP_SHIELD, 1e-4, 0)[0] / 1e-4).toBeCloseTo(0.7877, 3)
    expect(warpNdc(HUD_WARP_SHIELD, 0, 1e-4)[1] / 1e-4).toBeCloseTo(0.7719, 3)
  })

  it('is mirror symmetric', () => {
    const [x1, y1] = warpNdc(HUD_WARP_SHIELD, 0.4, 0.8)
    const [x2, y2] = warpNdc(HUD_WARP_SHIELD, -0.4, 0.8)
    expect(x2).toBeCloseTo(-x1, 9)
    expect(y2).toBeCloseTo(y1, 9)
  })

  it('matches the worked example of entry 34beb8f5 (hud-warp.md section 2)', () => {
    const w = hudWarpFrom(SERVED_HUD_WARPS, '34beb8f5')!
    for (const [x, want] of [[0.25, 0.238], [0.5, 0.484], [1, 1.042]] as const) expect(Math.abs(warpNdc(w, x, 0)[0] - want)).toBeLessThan(0.0015)
  })
})

describe('warpCanvasToView', () => {
  it('bends a straight line near the top: its ends sit higher than its middle', () => {
    // A horizontal line at canvas y 162 across the shield bar (x 1450..2390) on a 3840 x 2160 view.
    const mid = warpCanvasToView(HUD_WARP_SHIELD, 1920, 162, 3840, 2160)
    const end = warpCanvasToView(HUD_WARP_SHIELD, 1450, 162, 3840, 2160)
    expect(mid[1]).toBeCloseTo(287.8, 0)
    expect(end[1]).toBeLessThan(mid[1])
    expect(mid[1] - end[1]).toBeGreaterThan(5)
    expect(mid[1] - end[1]).toBeLessThan(12)
  })

  it('moves the bottom strip up and in (the score bar)', () => {
    const [x, y] = warpCanvasToView(HUD_WARP_MODE, 1920, 2000, 3840, 2160)
    expect(x).toBeCloseTo(1920, 6)
    expect(y).toBeCloseTo(1946.2, 0)
  })

  it('lays the canvas at the view height, centered across a wider view', () => {
    const [x16] = warpCanvasToView(HUD_WARP_MODE, 1000, 1080, 1920, 1080)
    const [xWide] = warpCanvasToView(HUD_WARP_MODE, 1000, 1080, 2520, 1080)
    expect(xWide - 300).toBeCloseTo(x16, 6)
  })
})

describe('served warps', () => {
  it('builds each screen warp from the served record, every field carried', () => {
    expect(HUD_WARP_SHIELD).toEqual({ name: 'e2d732b0', scale: [0.98, 1, 0.44], center: [0, 0, 1], offset: [0, 0, 0.86], tessellation: [35, 35], descale: 0 })
    expect(HUD_WARP_MODE).toEqual({ name: 'fe55f816', scale: [0.875, 0.91, 0.71], center: [0, 0, 0.15], offset: [0, 0, 0.16], tessellation: [20, 20], descale: 0.0065 })
  })

  it('has no warp before the file arrives, nor for a missing, malformed or disabled entry', () => {
    expect(servedHudWarp(HUD_WARP_SHIELD_NAME, 1920, 1080)).toBeNull()
    setServedHudWarps({ ...SERVED_HUD_WARPS, e2d732b0: { ...SERVED_HUD_WARPS.e2d732b0!, enabled: false } })
    expect(servedHudWarp(HUD_WARP_SHIELD_NAME, 1920, 1080)).toBeNull()
    expect(servedHudWarp('00000000', 1920, 1080)).toBeNull()
    expect(hudWarpFrom({ x: { scale: [1, 2] } as never }, 'x')).toBeNull()
  })

  it('serves the same numbers at 16:9 and tells listeners when they change', () => {
    let heard = 0
    const stop = onServedHudWarps(() => { heard++ })
    setServedHudWarps(SERVED_HUD_WARPS)
    expect(heard).toBe(1)
    expect(servedHudWarp(HUD_WARP_MODE_NAME, 1920, 1080)).toEqual(HUD_WARP_MODE)
    expect(servedHudWarp(HUD_WARP_SHIELD_NAME, 3840, 2160)).toEqual(HUD_WARP_SHIELD)
    stop()
    setServedHudWarps(null)
    expect(heard).toBe(1)
  })

  // The Library's TestLayoutWarp ultrawide case (cmd/libtool cui_layout_states_test.go): none at
  // 16:9; at 21:9 the z terms shrink by 1 - (21/16 - 1) x 0.0065.
  it('descales the z terms on an ultrawide view, as the WarpDataName setter does', () => {
    expect(warpAtAspect(HUD_WARP_MODE, 16 / 9)).toBe(HUD_WARP_MODE)
    const w = warpAtAspect(HUD_WARP_MODE, 21 / 9)
    const k = 1 - (21 / 16 - 1) * 0.0065
    expect(Math.abs(w.scale[2] - 0.71 * k)).toBeLessThan(1e-12)
    expect(Math.abs(w.offset[2] - 0.16 * k)).toBeLessThan(1e-12)
    expect(Math.abs(w.center[2] - 0.15 * k)).toBeLessThan(1e-12)
    expect([w.scale[0], w.scale[1], w.center[0], w.center[1], w.offset[0], w.offset[1]]).toEqual([0.875, 0.91, 0, 0, 0, 0])
    // An entry without a descale (the shield's) is the same at any aspect.
    expect(warpAtAspect(HUD_WARP_SHIELD, 21 / 9)).toBe(HUD_WARP_SHIELD)
    // servedHudWarp applies it from the view's size.
    setServedHudWarps(SERVED_HUD_WARPS)
    const viewed = servedHudWarp(HUD_WARP_MODE_NAME, 2520, 1080)!
    for (const i of [0, 1, 2]) {
      expect(viewed.scale[i]).toBeCloseTo(w.scale[i]!, 12)
      expect(viewed.center[i]).toBeCloseTo(w.center[i]!, 12)
      expect(viewed.offset[i]).toBeCloseTo(w.offset[i]!, 12)
    }
  })
})
