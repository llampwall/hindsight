// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { SHIELD_BLOOM_FULL_MS, shieldBloomIntensity } from '../model/shieldBloom'
import type { ShieldHudState } from '../model/shieldHud'
import { sameShieldPaint, shieldPaintKey, type ShieldPaintInputs } from './ShieldBar3d'

const alert = {}
const part = {}
const scene = {}
const warps = {}
const at = (over: Partial<ShieldPaintInputs> = {}): ShieldPaintInputs => {
  const state: ShieldHudState = over.state ?? 'full'
  const stateAgeMs = over.stateAgeMs ?? 10_000
  return {
    vw: 1920, vh: 1080, dpr: 1, left: 0, top: 51, fraction: 1, chase: 1, state, flash: 0.3, stateAgeMs, health: null,
    bloom: shieldBloomIntensity(state, stateAgeMs), hudAlpha: 1, chaseReady: true, alert, images: 0, part, scene, warps, ...over,
  }
}
const same = (a: Partial<ShieldPaintInputs>, b: Partial<ShieldPaintInputs>) => sameShieldPaint(shieldPaintKey(at(a)), shieldPaintKey(at(b)))

describe('shieldPaintKey (ShieldScreen3d paints only when its pixels change)', () => {
  it('keeps a steady full bar while film time and the unread pulse move on', () => {
    expect(same({ stateAgeMs: 10_000, flash: 0.1 }, { stateAgeMs: 10_033, flash: 0.9 })).toBe(true)
  })

  it('repaints through the bloom fall after a refill, and only through it', () => {
    expect(same({ stateAgeMs: 100 }, { stateAgeMs: 133 })).toBe(false)
    expect(same({ stateAgeMs: SHIELD_BLOOM_FULL_MS + 10 }, { stateAgeMs: SHIELD_BLOOM_FULL_MS + 500 })).toBe(true)
  })

  it('repaints every film moment while broken or recharging (frame flash, burst, recharge layers)', () => {
    for (const state of ['broken', 'recharging'] as const) {
      expect(same({ state, stateAgeMs: 200, fraction: 0.5 }, { state, stateAgeMs: 233, fraction: 0.5 })).toBe(false)
    }
  })

  it('reads the pulse while low, and not in the states that do not draw it', () => {
    expect(same({ state: 'low', flash: 0.2 }, { state: 'low', flash: 0.25 })).toBe(false)
    expect(same({ state: 'damaged', flash: 0.2 }, { state: 'damaged', flash: 0.25 })).toBe(true)
  })

  it('repaints on every drawn value, size, place, opacity, bitmap and data change', () => {
    const changes: Partial<ShieldPaintInputs>[] = [
      { fraction: 0.75 }, { chase: 0.8 }, { health: 0.5 }, { state: 'damaged' }, { vw: 1280 }, { vh: 720 }, { dpr: 1.5 },
      { left: 10 }, { top: 0 }, { hudAlpha: 0.5 }, { chaseReady: false }, { alert: {} }, { images: 1 }, { part: {} }, { scene: null }, { warps: null },
      { bloom: 0 },
    ]
    for (const c of changes) expect(same({}, c), JSON.stringify(Object.keys(c))).toBe(false)
  })

  it('never matches before a first complete paint', () => {
    expect(sameShieldPaint(null, shieldPaintKey(at()))).toBe(false)
  })
})
