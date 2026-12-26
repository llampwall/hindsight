// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { baselineUnder, iconEnd, LabelPainter, type LabelView } from './labelPaint3d'
import { LabelPass3d, QUAD_IMAGE, QUAD_RING, QUAD_TEXT } from './labelPass3d'
import type { LabelMark3d, NavMarkImage } from './navMarks3d'

/** A 2D context that draws nothing. Every letter is half an em wide; "1." sits a tenth of an em closer. */
function fakeContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const state: Record<string, unknown> = { canvas, font: '10px X' }
  const em = () => Number(/([\d.]+)px/.exec(String(state.font))?.[1])
  const own: Record<string, unknown> = {
    measureText: (t: string) => ({ width: (t.length * 0.5 - (t.split('1.').length - 1) * 0.1) * em(), fontBoundingBoxAscent: 0.9 * em(), fontBoundingBoxDescent: 0.3 * em() }),
    getImageData: () => ({ data: new Uint8ClampedArray([255, 0, 0, 255]) }),
  }
  return new Proxy(state, {
    get: (t, k) => own[k as string] ?? (k in t ? t[k as string] : () => {}),
    set: (t, k, v) => { t[k as string] = v; return true },
  }) as unknown as CanvasRenderingContext2D
}

/** An image that is served, 96 pixels a side, unless its name says it is missing. */
class FakeImage {
  src = ''
  width = 96
  height = 96
  naturalWidth = 96
  naturalHeight = 96
  decode(): Promise<void> { return this.src.includes('missing') ? Promise.reject(new Error('404')) : Promise.resolve() }
}

// A unit is half a pixel, a CSS px one and a half.
const VIEW: LabelView = { width: 1920, height: 1080, cssWidth: 1280, cssHeight: 720 }
const obj = new THREE.Object3D()
const sprite = (url: string, more: Partial<NavMarkImage> = {}): NavMarkImage => ({ kind: 'image', url, width: 96, height: 96, dx: 0, dy: 0, alpha: 1, ...more })
const mark = (parts: LabelMark3d['parts'], more: Partial<LabelMark3d> = {}): LabelMark3d => ({ obj, scale: 1, opacity: 1, parts, ...more })

describe('labelPaint3d', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) { return fakeContext(this) as never })
    vi.spyOn(LabelPass3d.prototype, 'compile').mockResolvedValue(undefined)
    vi.stubGlobal('Image', FakeImage)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const painter = () => new LabelPainter({ initTexture: () => {}, copyTextureToTexture: () => {}, getRenderTarget: () => null, setRenderTarget: () => {}, render: () => {} } as unknown as THREE.WebGLRenderer)
  /** The quads one picture of `marks` makes, their point at the middle of the view: 16 numbers each. */
  const quads = (p: LabelPainter, marks: LabelMark3d[], view = VIEW): number[][] => {
    p.begin(view)
    for (const m of marks) p.paint(m, view.cssWidth / 2, view.cssHeight / 2)
    const all = Array.from(p.pass.quads)
    p.end()
    return Array.from({ length: all.length / 16 }, (_, i) => all.slice(i * 16, i * 16 + 16))
  }

  it('finds the baseline as a browser does: the rise and fall in whole pixels, half of what is left rounded down', () => {
    expect(baselineUnder(13, 0.9, 0.25)).toBe(4.5)
    expect(baselineUnder(24.5, 0.9, 0.25)).toBe(7.75)
  })

  it('takes the images on one spot as one icon, a turned one or one moved aside alone', () => {
    const text: LabelMark3d['parts'][number] = { kind: 'text', text: 'A', font: 'X', em: 10, color: '#fff', dx: 0, dy: 0, alpha: 1 }
    expect(iconEnd([sprite('a'), sprite('b'), text, sprite('c')], 0)).toBe(2)
    expect(iconEnd([sprite('a'), sprite('b', { dx: 1 })], 0)).toBe(1)
    expect(iconEnd([sprite('a', { rotate: 1 }), sprite('b')], 0)).toBe(1)
    expect(iconEnd([sprite('a'), sprite('b', { rotate: 1 })], 0)).toBe(1)
  })

  it('sets a distance letter by letter, each as far from the next as the font sets the two', () => {
    const p = painter()
    const q = quads(p, [mark([{ kind: 'text', text: '11.0m', font: 'X', em: 40, color: '#f00', dx: 0, dy: 10, alpha: 0.5 }], { opacity: 0.8 })])
    expect(q).toHaveLength(5)
    // 40 units are 20 px: letters 10 px apart, "1." 8.
    expect([1, 2, 3, 4].map((i) => +(q[i][0] - q[i - 1][0]).toFixed(3))).toEqual([10, 8, 10, 10])
    expect(q.map((x) => +x[2].toFixed(3))).toEqual([0.4, 0.4, 0.4, 0.4, 0.4])
    expect(new Set(q.map((x) => x[3]))).toEqual(new Set([QUAD_TEXT]))
    expect(q[0].slice(12)).toEqual([1, 0, 0, 1])
    // The digit that repeats is one tile.
    expect(p.sheet.count).toBe(4)
  })

  it('sets a name as one tile about its point, in CSS pixels', () => {
    const p = painter()
    const [q, ...more] = quads(p, [mark([{ kind: 'text', text: 'Player One', font: '500 X', em: 13, color: '#fff', dx: 0, dy: 0, alpha: 1, spacing: 0.02, shadows: [[0, 1, 1, 0.6]] }], { css: true })])
    expect(more).toHaveLength(0)
    expect(q[3]).toBe(QUAD_TEXT)
    expect(Math.abs(q[0] - 960)).toBeLessThan(0.5)
  })

  it('draws an icon as one tile whatever its size, its layers\' shared opacity on the quad', async () => {
    const p = painter()
    const icon = (size: number, alpha: number) => mark(['fill', 'outline', 'glyph'].map((url) => sprite(url, { width: size, height: size, alpha })), { opacity: 0.8 })
    await p.prepare([icon(96, 1)], VIEW)
    const made = p.stats.tiles
    const [[small], [large]] = [quads(p, [icon(96, 0.75)]), quads(p, [icon(192, 0.75)])]
    expect(p.stats.tiles).toBe(made)
    expect([small[2], small[3]]).toEqual([expect.closeTo(0.6, 5), QUAD_IMAGE])
    expect(large[4] / small[4]).toBeCloseTo(2, 5)
  })

  it('draws the capture ring by its fill in its ink, and the docking arrow turned', async () => {
    const p = painter()
    const docked = mark([sprite('ring', { sweep: 0.25, ink: '#f00' }), sprite('arrow', { rotate: Math.PI / 2, ink: '#fff' })])
    await p.prepare([docked], VIEW)
    const [ring, arrow] = quads(p, [docked])
    expect(ring[3]).toBe(QUAD_RING + 0.25)
    expect(ring.slice(12)).toEqual([1, 0, 0, 1])
    expect(arrow[3]).toBe(QUAD_IMAGE)
    expect([Math.abs(arrow[4]) < 1e-4, arrow[5] > 0]).toEqual([true, true])
  })

  it('leaves out an image that is not served, and asks for one it was not told of', async () => {
    const p = painter()
    await p.prepare([mark([sprite('missing')])], VIEW)
    expect(quads(p, [mark([sprite('missing')])])).toHaveLength(0)
    expect(quads(p, [mark([sprite('late')])])).toHaveLength(0)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(quads(p, [mark([sprite('late')])])).toHaveLength(1)
  })

  it('paints the looks of a load twice when they fill the sheet, and all of them once the taller one holds them', async () => {
    const p = painter()
    const wide = 'W'.repeat(100) // about 1,900 texels wide and 64 high with its room: a row of its own
    const looks = Array.from({ length: 20 }, (_, i) => mark([{ kind: 'text', text: `${wide}${i}`, font: 'X', em: 38, color: '#fff', dx: 0, dy: 0, alpha: 1 }]))
    await p.prepare(looks, VIEW)
    expect([p.sheet.height, p.sheet.full, p.sheet.count]).toEqual([2048, false, 20])
  })

  it('paints its tiles again for a view of another size once that size has held', () => {
    const p = painter()
    const name = [mark([{ kind: 'text', text: 'Player', font: 'X', em: 13, color: '#fff', dx: 0, dy: 0, alpha: 1 }], { css: true })]
    quads(p, name)
    const large = { ...VIEW, width: 3840, height: 2160 }
    for (let i = 0; i < 30; i++) quads(p, name, large)
    expect(p.stats.tiles).toBe(1)
    quads(p, name, large)
    expect(p.stats.tiles).toBe(2)
    for (let i = 0; i < 40; i++) quads(p, name, large)
    expect(p.stats.tiles).toBe(2)
  })
})
