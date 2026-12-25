// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { BLOOM_BLUR_TAP_CEILING, BLOOM_BOX_TAPS, BLOOM_SIZES, BLUR_FRAGMENT, BOX_DOWN_FRAGMENT, DEFAULT_GAME_BLOOM, GameBloomPass, bloomExposure, bloomSizes, dwsgBloomOf, gameBloomOf, levelBloomOf } from './gameBloom3d'

// Live Fire's dwsg 2a914ee0 Bloom as exported (`libtool look sgh_interlock`; Library
// livefire-look-audit.md "Sun glare and bloom"), and its LigS cfxs 8529952c bloom (layers 0).
const LIVE_FIRE_DWSG = { highlight: 0.1, highlightOffset: 1, threshold: 1, ambient: 0, intensity: 0.2, layers: [0.3, 0.5, 0.4], tint: [0.333, 0.568, 1], blockFlags: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10] }
const LIVE_FIRE_CFXS = { highlight: 0.1, threshold: 1, ambient: 0, intensity: 0.2, layers: [0, 0, 0], tint: [1, 1, 1] }

describe('levelBloomOf (the dwsg Camera FX bloom on every map)', () => {
  it('gives a native map its dwsg bloom, not the LigS cfxs one', () => {
    const extras = { levelupCameraFX: { bloom: LIVE_FIRE_CFXS }, levelupSky: { cameraFx: { bloom: LIVE_FIRE_DWSG } } }
    expect(levelBloomOf(extras)).toEqual({ highlight: 0.1, threshold: 1, ambient: 0, intensity: 0.2, layers: [0.3, 0.5, 0.4], tint: [0.333, 0.568, 1] })
  })

  it('gives a Forge map its canvas dwsg bloom', () => {
    // fo09_academy's dwsg 7b139ca2 (`libtool look 7b139ca2`): intensity 0.5, white tint.
    const canvas = { ...LIVE_FIRE_DWSG, intensity: 0.5, tint: [1, 1, 1] }
    const forge = { levelupForgeLighting: {}, levelupCameraFX: { bloom: LIVE_FIRE_CFXS }, levelupSky: { cameraFx: { bloom: canvas } } }
    expect(levelBloomOf(forge)).toEqual({ highlight: 0.1, threshold: 1, ambient: 0, intensity: 0.5, layers: [0.3, 0.5, 0.4], tint: [1, 1, 1] })
  })

  it('keeps the cfxs bloom on an export without the dwsg block', () => {
    expect(levelBloomOf({ levelupCameraFX: { bloom: LIVE_FIRE_CFXS }, levelupSky: { cameraFx: {} } })?.layers).toEqual([0, 0, 0])
    expect(levelBloomOf({ levelupForgeLighting: {}, levelupCameraFX: { bloom: LIVE_FIRE_CFXS } })?.layers).toEqual([0, 0, 0])
  })

  it('multiplies the highlight by its offset and takes a "use default" block from cfxs 0000005d', () => {
    const b = dwsgBloomOf({ levelupSky: { cameraFx: { bloom: { ...LIVE_FIRE_DWSG, highlight: 0.125, highlightOffset: 2, blockFlags: [0x10, 0x10, 0x10, 0x11, 0x11, 0x10] } } } })
    expect(b?.highlight).toBeCloseTo(0.25)
    expect(b?.intensity).toBe(DEFAULT_GAME_BLOOM.intensity)
    expect(b?.layers).toEqual(DEFAULT_GAME_BLOOM.layers)
    expect(b?.tint).toEqual([0.333, 0.568, 1])
    const defaulted = dwsgBloomOf({ levelupSky: { cameraFx: { bloom: { ...LIVE_FIRE_DWSG, highlightOffset: 3, blockFlags: [0x11, 0x10, 0x10, 0x10, 0x10, 0x10] } } } })
    expect(defaulted?.highlight).toBe(DEFAULT_GAME_BLOOM.highlight)
  })

  it('refuses a malformed block', () => {
    expect(dwsgBloomOf({ levelupSky: { cameraFx: { bloom: { ...LIVE_FIRE_DWSG, blockFlags: [0x10] } } } })).toBeNull()
    expect(dwsgBloomOf({ levelupSky: { cameraFx: { bloom: { ...LIVE_FIRE_DWSG, tint: [1, 1] } } } })).toBeNull()
    expect(dwsgBloomOf(null)).toBeNull()
  })
})

describe('gameBloomOf', () => {
  it('reads the bloom the mesh publishes, and refuses a partial one', () => {
    const bloom = { highlight: 2, threshold: 1.5, ambient: 0.01, intensity: 0.3, layers: [1, 0.6, 0.3], tint: [1, 0.9, 0.8], source: { tint: 'level' } }
    expect(gameBloomOf({ levelupCameraFX: { bloom } })).toEqual({ highlight: 2, threshold: 1.5, ambient: 0.01, intensity: 0.3, layers: [1, 0.6, 0.3], tint: [1, 0.9, 0.8] })
    expect(gameBloomOf({ levelupCameraFX: { bloom: { ...bloom, layers: [1, 2] } } })).toBeNull()
  })

  it('gives a map without a bloom block the global default cfxs 0000005d', () => {
    expect(gameBloomOf({ levelupCameraFX: { bloomThreshold: 0.5 } })).toBe(DEFAULT_GAME_BLOOM) // an older mesh
    expect(gameBloomOf({ levelupSun: {} })).toBe(DEFAULT_GAME_BLOOM) // a canvas naming no cfxs
    expect(gameBloomOf(null)).toBe(DEFAULT_GAME_BLOOM)
  })
})

describe('the blur per-tap ceiling (rasg 0000005c +0xb8, infinite-library 3837f04)', () => {
  it('is 64 and clamps the 8 off-center taps, never the center one', () => {
    expect(BLOOM_BLUR_TAP_CEILING).toBe(64)
    const pair = BLUR_FRAGMENT.slice(BLUR_FRAGMENT.indexOf('vec3 pair'), BLUR_FRAGMENT.indexOf('void main'))
    expect(pair.match(/min\(texture2D\(tSource/g)?.length).toBe(2)
    const main = BLUR_FRAGMENT.slice(BLUR_FRAGMENT.indexOf('void main'))
    expect(main).toContain('texture2D(tSource, vUv).rgb * W0')
    expect(main).not.toContain('min(texture2D(tSource, vUv)')
  })
})

describe('bloomExposure', () => {
  it('exposes the frame once: the renderer exposure on the plain path, 1 when the frame arrives exposed', () => {
    expect(bloomExposure(8, false)).toBe(8)
    expect(bloomExposure(8, true)).toBe(1)
    expect(bloomExposure(0, false)).toBe(1)
  })
})

describe('the combine layer order (49cc8f57, exe BloomLayerIntensityLarge/Medium/Small)', () => {
  it('weighs the least downsampled layer with the first value and the smallest with the third', () => {
    const pass = new GameBloomPass({ ...DEFAULT_GAME_BLOOM, layers: [0.3, 0.5, 0.4] })
    pass.setSize(1920, 1080)
    const p = pass as unknown as { layers: { texture: unknown; width: number }[]; combineMat: { uniforms: Record<string, { value: unknown }> } }
    expect(p.combineMat.uniforms.tLarge.value).toBe(p.layers[0].texture)
    expect(p.combineMat.uniforms.tSmall.value).toBe(p.layers[2].texture)
    expect(p.layers[0].width).toBeGreaterThan(p.layers[2].width)
    pass.dispose()
  })
})

describe('the bloom target sizes (exe surfaces: bloomHDR, bloomLarge, bloomMedium, bloomSmall; allocator 0x140c72940)', () => {
  it('are the game fixed pixel sizes at 1920 x 1080 and at 2560 x 1440 alike', () => {
    for (const [w, h] of [[1920, 1080], [2560, 1440]]) {
      expect(bloomSizes(w, h)).toEqual({ source: [640, 360], layers: [[320, 180], [80, 45], [20, 11]] })
      const pass = new GameBloomPass(DEFAULT_GAME_BLOOM)
      pass.setSize(w, h)
      const p = pass as unknown as { source: { width: number; height: number }; layers: { width: number; height: number }[]; temps: { width: number; height: number }[] }
      expect([p.source.width, p.source.height]).toEqual([640, 360])
      expect(p.layers.map((t) => [t.width, t.height])).toEqual([[320, 180], [80, 45], [20, 11]])
      expect(p.temps.map((t) => [t.width, t.height])).toEqual([[320, 180], [80, 45], [20, 11]])
      pass.dispose()
    }
  })

  it('step down by a quarter per axis between the layers (the box downsample)', () => {
    expect(BLOOM_SIZES.layers[1][0] * 4).toBe(BLOOM_SIZES.layers[0][0])
    expect(BLOOM_SIZES.layers[1][1] * 4).toBe(BLOOM_SIZES.layers[0][1])
    expect(Math.floor(BLOOM_SIZES.layers[1][1] / 4)).toBe(BLOOM_SIZES.layers[2][1])
  })
})

describe('the box downsample (7c126439, shdv e3dff301)', () => {
  it('has 16 taps at (-3, -1, 1, 3) x (-3, -1, 1, 3) source pixels whose weights sum to 1', () => {
    expect(BLOOM_BOX_TAPS).toHaveLength(16)
    expect(BLOOM_BOX_TAPS.reduce((s, t) => s + t.weight, 0)).toBeCloseTo(1, 12)
    expect(new Set(BLOOM_BOX_TAPS.map((t) => t.x))).toEqual(new Set([-3, -1, 1, 3]))
    expect(new Set(BLOOM_BOX_TAPS.map((t) => t.y))).toEqual(new Set([-3, -1, 1, 3]))
    expect(new Set(BLOOM_BOX_TAPS.map((t) => `${t.x},${t.y}`)).size).toBe(16)
    for (const t of BLOOM_BOX_TAPS) expect(t.weight).toBe(1 / 16)
  })

  it('samples 4 x 4 clamped coordinates and scales the sum by 1/16', () => {
    expect(BOX_DOWN_FRAGMENT).toContain('3.0 * uPixel.x')
    expect(BOX_DOWN_FRAGMENT).toContain('sum * 0.0625')
    expect(BOX_DOWN_FRAGMENT.match(/max\(vUv/g)?.length).toBe(4)
    expect(BOX_DOWN_FRAGMENT.match(/min\(vUv/g)?.length).toBe(4)
  })
})