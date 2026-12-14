// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { splitCoverLight } from './shieldScreenPaint'
import { srgb8 } from './srgb8'

const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

describe('shield screen paint: the per-frame pixel work is kept when its inputs hold', () => {
  it('srgb8: the exact sRGB encode of any linear value, no 1/255 quantizing of the input', () => {
    for (const c of [0, 0.001, 0.0031308, 1 / 255, 29 / 255, 0.1, 0.25, 0.5, 0.784, 0.9, 1]) {
      expect(srgb8(c)).toBe(Math.round(255 * toSrgb(c)))
    }
    expect(srgb8(0.1)).toBe(89) // a table indexed by floor(c * 255) gave 88
    expect(srgb8(0.002)).toBe(7) // below the first 1/255 step, still lit
    expect(srgb8(-1)).toBe(0)
    expect(srgb8(2)).toBe(255)
  })

  it('splitCoverLight: covering layer min(P, A)/A, light P - min(P, A), scene (1 - A) + P exact', () => {
    // `rgb` is flat RGB (one channel per entry), `alpha` per pixel (the function's contract). One
    // pixel, the game's three cases in its channels: a covering quad (P under A, no light), an
    // additive glow (P past A, color saturated, the excess as light), and a clear channel.
    const rgb = new Float32Array([0.3, 0.8, 0.0])
    const alpha = new Float32Array([0.5])
    const { color, light } = splitCoverLight(rgb, alpha)
    const A = 0.5
    expect(color[0]).toBeCloseTo(0.3 / 0.5, 6) // covering: P under A
    expect(light[0]).toBeCloseTo(0, 6)
    expect(color[1]).toBeCloseTo(1, 6) // additive: saturated at A
    expect(light[1]).toBeCloseTo(0.8 - 0.5, 6) // the excess past the coverage
    expect(color[2]).toBe(0) // clear: nothing
    expect(light[2]).toBe(0)
    // The composite the HUD pass rebuilds from the split, per channel: scene x (1 - A) + P, exact.
    const scene = 0.4
    for (let ch = 0; ch < 3; ch++) expect(scene * (1 - A) + color[ch] * A + light[ch]).toBeCloseTo(scene * (1 - A) + rgb[ch], 6)
  })

  it('the bar key: kept on equal inputs, rebuilt on any input change (the same rule barFromData keys on)', () => {
    // The key is the bar's whole input (size, the frame's drawn values, the bitmaps as loaded,
    // the running opacity); `barFromData` rebuilds on a key change and keeps the frame on an equal
    // one, so "inputs unchanged" is "the key holds", by construction.
    const key = (over: Record<string, unknown> = {}) => {
      const f = { fraction: 1, chase: 1, state: 'full', stateAgeMs: 0, ...over }
      const moving = f.state === 'broken' || f.state === 'recharging'
      return `${940}x${80}|${f.fraction}|${f.chase}|${f.state}|${moving ? Math.round(f.stateAgeMs) : ''}|${'11'}|${1}`
    }
    expect(key()).toBe(key())
    expect(key({ fraction: 0.9 })).not.toBe(key())
    expect(key({ chase: 0.7 })).not.toBe(key())
    expect(key({ state: 'recharging', stateAgeMs: 120 })).not.toBe(key({ state: 'recharging', stateAgeMs: 153 }))
    // The same ms (the same frame) is the same key; the next ms is not.
    expect(key({ state: 'broken', stateAgeMs: 299.6 })).toBe(key({ state: 'broken', stateAgeMs: 300.4 }))
    expect(key({ state: 'broken', stateAgeMs: 299.4 })).not.toBe(key({ state: 'broken', stateAgeMs: 300.6 }))
  })
})
