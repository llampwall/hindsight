// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../model/reticleScreens', async (importOriginal) => ({ ...(await importOriginal<object>()), paintReticleScreen: vi.fn(() => false) }))

import type { HudWarp } from '../model/hudWarp'
import { paintReticleScreen, type ReticlePrim } from '../model/reticleScreens'
import { warpedBox } from '../model/weaponCornerLayout'
import { cornerLayout, cornerState } from '../model/weaponCornerState.fixture'
import { cornerFlatRegion, cornerRasterK, cornerSlotRects, paintCornerFlat, paintWeaponCorner } from './weaponCornerPaint'

/** `fe55f816` as the layout test writes it (`uihg 0000397e` warp params [1]). */
const WARP: HudWarp = { name: 'fe55f816', scale: [0.875, 0.91, 0.71], center: [0, 0, 0.15], offset: [0, 0, 0.16], tessellation: [20, 20], descale: 0.0065 }
const layout = cornerLayout()
const art = { images: () => null }

/** A recording 2D context: the draws it was asked for. */
function recorder() {
  const draws: number[][] = []
  const ctx = {
    canvas: { width: 1920, height: 1080 },
    save() {}, restore() {}, setTransform() {}, clearRect() {},
    globalAlpha: 1, imageSmoothingEnabled: true,
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {},
    drawImage: (...a: unknown[]) => { draws.push(a.slice(1).map(Number)) },
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, draws }
}

let getContext: typeof HTMLCanvasElement.prototype.getContext
beforeEach(() => {
  vi.mocked(paintReticleScreen).mockClear()
  getContext = HTMLCanvasElement.prototype.getContext
  // jsdom has no 2D context: every offscreen canvas gets a recording one.
  HTMLCanvasElement.prototype.getContext = (() => recorder().ctx) as unknown as typeof HTMLCanvasElement.prototype.getContext
  ;(globalThis as { ImageData?: unknown }).ImageData ??= class {
    data: Uint8ClampedArray; width: number; height: number
    constructor(data: Uint8ClampedArray, width: number, height: number) { this.data = data; this.width = width; this.height = height }
  }
})
afterEach(() => { HTMLCanvasElement.prototype.getContext = getContext })

describe('paintCornerFlat', () => {
  it('hands the state\'s primitives to the reticle painter, the region\'s top-left at the origin', () => {
    const region = cornerFlatRegion(layout)!
    const { ctx } = recorder()
    const skipped = paintCornerFlat(ctx, layout, cornerState(), art, 2, 'live')
    expect(paintReticleScreen).toHaveBeenCalledTimes(1)
    const [, prims, cx, cy, k] = vi.mocked(paintReticleScreen).mock.calls[0] as unknown as [unknown, ReticlePrim[], number, number, number]
    expect([cx, cy, k]).toEqual([-region.x * 2, -region.y * 2, 2])
    // "15" | "45": each glyph at its cell (absolute canvas units: the origin shift does the rest).
    const cells = layout.cases.digits['ammo:2:2']
    const images = prims.filter((p) => p.kind === 'image')
    expect(images.length).toBeGreaterThan(0)
    for (const p of images) {
      if (p.kind !== 'image') continue
      expect(Object.values(cells).some((list) => list.some((c) => c[0] === p.m[4] && c[1] === p.m[5] && c[2] === p.w))).toBe(true)
    }
    expect(images.some((p) => p.kind === 'image' && p.bitmap === '704476dd#1')).toBe(true)
    expect(skipped.every((s) => s.layer === 'live')).toBe(true)
  })
})

describe('the static layer on the sample record', () => {
  it('draws both rules and the held line art as additive light, the divider, and the icon in its tree order', () => {
    const { ctx } = recorder()
    const light = recorder().ctx
    paintCornerFlat(ctx, layout, cornerState(), art, 2, 'static', light)
    const call = vi.mocked(paintReticleScreen).mock.calls[0] as unknown as [unknown, ReticlePrim[], number, number, number, unknown, unknown]
    // The light goes to its own canvas: on the transparent layer it would be added at alpha 0 and lost.
    expect(call[6]).toBe(light)
    const prims = call[1]
    const images = prims.filter((p): p is Extract<ReticlePrim, { kind: 'image' }> => p.kind === 'image')
    // The top rule @168ced (y 1915) and the bottom rule @0eaffc (y 2049): the rule bitmap, additive, full width.
    for (const y of [1915, 2049]) {
      const rule = images.find((p) => p.bitmap === '0a337e40' && p.m[5] === y && p.rgba[3] > 0.3)
      expect(rule, `rule at ${y}`).toBeTruthy()
      expect(rule!.additive).toBe(true)
      expect(rule!.w).toBeGreaterThan(500)
      expect(rule!.h).toBeGreaterThan(0)
    }
    // The divider @0958ad: a vertical fill between the magazine and the reserve, both ends faded.
    const divider = prims.find((p) => p.kind === 'fill' && p.fade && p.fade.x0 === p.fade.x1)
    expect(divider).toBeTruthy()
    // The held icon: dark fill @cb182e, then the fill @3c4b57, then the line art @bcee20 (contour atlas, additive).
    const icon = images.filter((p) => p.bitmap === 'e39747c8#2' || p.bitmap === 'bc17adf1#2')
    const dark = icon.findIndex((p) => p.bitmap === 'e39747c8#2' && p.rgba[0] < 0.2)
    const fill = icon.findIndex((p) => p.bitmap === 'e39747c8#2' && p.rgba[0] > 0.4)
    const line = icon.findIndex((p) => p.bitmap === 'bc17adf1#2' && p.rgba[3] > 1)
    expect(dark).toBeGreaterThanOrEqual(0)
    expect(fill).toBeGreaterThan(dark)
    expect(line).toBeGreaterThan(fill)
    expect(icon[line].additive).toBe(true)
    // The grenade glyph: the grenade atlas's frame 0 (Frag) in the left slot.
    expect(images.some((p) => p.bitmap === 'a2dcd69e' && p.w > 0 && p.h > 0)).toBe(true)
  })
})

describe('paintWeaponCorner', () => {
  it('rasterizes at max(1, 2 x unit) and lands the exact warp inside the region\'s warped box', () => {
    expect(cornerRasterK(1080, 1)).toBe(1)
    expect(cornerRasterK(2160, 1)).toBe(2)
    const { ctx, draws } = recorder()
    const out = paintWeaponCorner(ctx, layout, cornerState(), art, WARP, 1920, 1080, 1, { exact: true })
    expect(draws).toHaveLength(2)
    const region = cornerFlatRegion(layout)!
    const wb = warpedBox([region.x, region.y, region.w, region.h], WARP, 1920, 1080).box
    for (const [x, y, w, h] of draws) {
      expect(x).toBeGreaterThanOrEqual(Math.floor(wb[0]) - 1)
      expect(y).toBeGreaterThanOrEqual(Math.floor(wb[1]) - 1)
      expect(x + w).toBeLessThanOrEqual(Math.ceil(wb[0] + wb[2]) + 2)
      expect(y + h).toBeLessThanOrEqual(Math.ceil(wb[1] + wb[3]) + 2)
    }
    expect(out.box).not.toBeNull()
    expect(out.skipped.some((s) => s.layer === 'static')).toBe(true)
    expect(out.skipped.some((s) => s.layer === 'live')).toBe(true)
  })

  it('an origin moves the warped picture into a canvas the size of its box', () => {
    const a = recorder(), b = recorder()
    paintWeaponCorner(a.ctx, layout, cornerState(), art, WARP, 1920, 1080, 1, { exact: true, layers: ['live'] })
    paintWeaponCorner(b.ctx, layout, cornerState(), art, WARP, 1920, 1080, 1, { exact: true, layers: ['live'], origin: { x: 100, y: 50 } })
    expect(b.draws[0][0]).toBeCloseTo(a.draws[0][0] - 100)
    expect(b.draws[0][1]).toBeCloseTo(a.draws[0][1] - 50)
  })
})

describe('cornerSlotRects', () => {
  it('takes the slot roots\' record rectangles left to right, the empty slot marked', () => {
    const slots = cornerSlotRects(layout, cornerState())
    expect(slots.length).toBeGreaterThan(0)
    expect(slots[0].empty).toBe(false)
    for (let i = 1; i < slots.length; i++) expect(slots[i].rect[0]).toBeGreaterThanOrEqual(slots[i - 1].rect[0])
  })
})
