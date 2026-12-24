// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { HEALTH_BAR_W, HEALTH_BELOW_BAR_CENTER, HEALTH_BITMAP_H, healthFillEdge, healthStripBox, healthStripShown, SHIELD_BURST_H, SHIELD_BURST_MS, SHIELD_BURST_W, SHIELD_GLOW_BOTTOM_BELOW_CENTER, SHIELD_GLOW_H, SHIELD_GLOW_NOTCH_BOTTOM, SHIELD_GLOW_NOTCH_HALF_W, SHIELD_GLOW_TOP, shieldBurstAt, shieldBurstBox, shieldFrameFlash, shieldGlowShown } from './shieldAlert'
import { warpCanvasToView } from './hudWarp'
import { HUD_WARP_SHIELD } from './hudWarp.testdata'
import { SHIELD_SCREEN_CENTER_Y } from '../ui/shieldScreenPaint'

describe('the bar in the glow\'s notch (one layout, cusc 9299c419)', () => {
  // The bar group #cd9666b3: 880 x 64 centered on the painter's middle (shieldScreen.shieldGroupBox).
  const barTop = SHIELD_SCREEN_CENTER_Y - 32, barHalf = 440
  it('lays the bar 16 units under the notch, as the data lays them out', () => {
    expect(SHIELD_GLOW_TOP).toBe(-122)
    expect(SHIELD_GLOW_NOTCH_BOTTOM).toBe(64)
    expect(barTop).toBe(80)
    expect(barTop - SHIELD_GLOW_NOTCH_BOTTOM).toBe(16)
    // Its ends meet the notch's sides (inner columns 437 from the middle, the slope out to 447).
    expect(Math.abs(barHalf - SHIELD_GLOW_NOTCH_HALF_W)).toBeLessThanOrEqual(10)
    // The fallback glow and the health row read the same layout.
    expect(SHIELD_SCREEN_CENTER_Y + SHIELD_GLOW_BOTTOM_BELOW_CENTER - SHIELD_GLOW_H).toBe(SHIELD_GLOW_TOP)
    expect(SHIELD_SCREEN_CENTER_Y + HEALTH_BELOW_BAR_CENTER - HEALTH_BITMAP_H / 2).toBe(94)
  })
  for (const [w, h] of [[1920, 1080], [1280, 1024], [2560, 1080], [1366, 768]] as const) {
    it(`keeps the bar's top under the notch's bottom on a ${w} x ${h} view`, () => {
      // Both are bent by the one warp (HUD_WARP_SHIELD) from the one canvas, so the order and the
      // match hold at every size: the bar's top edge just under the notch's edge, across the bar.
      for (const dx of [0, -300, 300, -barHalf + 20, barHalf - 20]) {
        const [nx, ny] = warpCanvasToView(HUD_WARP_SHIELD, 1920 + dx, SHIELD_GLOW_NOTCH_BOTTOM, w, h)
        const [bx, by] = warpCanvasToView(HUD_WARP_SHIELD, 1920 + dx, barTop, w, h)
        // The same canvas column lands on (nearly) the same view column: the warp bends it slightly.
        expect(Math.abs(bx - nx)).toBeLessThan(2)
        expect(by).toBeGreaterThan(ny)
        // The gap is the data's 16 units at the view's scale, never more than a small band.
        expect(by - ny).toBeLessThan((40 * h) / 2160)
      }
    })
  }
})

describe('shieldAlert', () => {
  it('shows the glow only while the shield is broken', () => {
    expect(shieldGlowShown('broken')).toBe(true)
    for (const s of ['full', 'damaged', 'low', 'recharging']) expect(shieldGlowShown(s)).toBe(false)
  })

  it('loops the frame flash 0 -> 1 -> 0 every 666 ms', () => {
    expect(shieldFrameFlash(0)).toBe(0)
    expect(shieldFrameFlash(333)).toBeCloseTo(1, 2)
    expect(shieldFrameFlash(666)).toBeCloseTo(0, 5)
    expect(shieldFrameFlash(666 + 333)).toBeCloseTo(1, 2)
  })

  it('plays the burst over 766 ms with the dump keyframes', () => {
    expect(shieldBurstAt(-1)).toBeNull()
    expect(shieldBurstAt(SHIELD_BURST_MS)).toBeNull()
    expect(shieldBurstAt(0)).toEqual({ scaleX: 1, scaleY: 1, drop: 0, opacity: 1 })
    expect(shieldBurstAt(433)?.opacity).toBe(1)
    const late = shieldBurstAt(765)!
    expect(late.scaleX).toBeCloseTo(9, 1)
    expect(late.scaleY).toBeCloseTo(5, 1)
    expect(Math.abs(late.drop - 555)).toBeLessThan(1)
    expect(late.opacity).toBeLessThan(0.01)
  })

  it('scales the burst about its own center', () => {
    const box = shieldBurstBox({ scaleX: 2, scaleY: 3, drop: 0, opacity: 1 }, 470, 40)
    expect(box.w).toBe(SHIELD_BURST_W * 2)
    expect(box.h).toBe(SHIELD_BURST_H * 3)
    expect(box.x + box.w / 2).toBe(470)
    expect(box.y + box.h / 2).toBe(40 - 20 + SHIELD_BURST_H / 2)
  })

  it('shows the health strip while the shield is not full, at its bitmap size, filling from the left', () => {
    expect(healthStripShown('full', 0.5)).toBe(false)
    expect(healthStripShown('broken', null)).toBe(false)
    expect(healthStripShown('damaged', 1)).toBe(true)
    expect(healthFillEdge(0)).toBe(21)
    expect(healthFillEdge(1)).toBe(590)
    expect(healthFillEdge(-1)).toBe(21)
    const box = healthStripBox(470, 80)
    expect(box.w).toBe(HEALTH_BAR_W)
    expect(box.w).toBe(606)
    expect(box.x + box.w / 2).toBe(470)
    expect(box.y + box.h / 2).toBe(40 + 14)
  })
})
