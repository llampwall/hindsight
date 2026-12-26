// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { baselineUnder, iconEnd, LabelPainter, type LabelView } from './labelPaint3d'
import { LABEL_QUAD_FLOATS, LabelPass3d, QUAD_IMAGE, QUAD_RING, QUAD_TEXT } from './labelPass3d'
import type { LabelMark3d, NavMarkImage } from './navMarks3d'

/**
 * A 2D context that draws nothing. Every letter is half an em wide; "1." sits a tenth of an em closer.
 * A text's edges come out a quarter covered, half covered in white: this browser thickens white letters.
 */
function fakeContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const state: Record<string, unknown> = { canvas, font: '10px X' }
  const em = () => Number(/([\d.]+)px/.exec(String(state.font))?.[1])
  const own: Record<string, unknown> = {
    measureText: (t: string) => ({ width: (t.length * 0.5 - (t.split('1.').length - 1) * 0.1) * em(), fontBoundingBoxAscent: 0.9 * em(), fontBoundingBoxDescent: 0.3 * em() }),
    getImageData: (_x: number, _y: number, w: number) => {
      const color = String(state.fillStyle)
      if (w > 1) return { data: new Uint8ClampedArray([0, 0, 0, color === 'rgb(255,255,255)' ? 128 : 64]) }
      return { data: new Uint8ClampedArray(color === '#fff' ? [255, 255, 255, 255] : [255, 0, 0, 255]) }
    },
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
  /** The quads one picture of `marks` makes, their point at the middle of the view: `LABEL_QUAD_FLOATS` numbers each. */
  const quads = (p: LabelPainter, marks: LabelMark3d[], view = VIEW): number[][] => {
    p.begin(view)
    for (const m of marks) p.paint(m, view.cssWidth / 2, view.cssHeight / 2)
    const all = Array.from(p.pass.quads)
    p.end()
    return Array.from({ length: all.length / LABEL_QUAD_FLOATS }, (_, i) => all.slice(i * LABEL_QUAD_FLOATS, (i + 1) * LABEL_QUAD_FLOATS))
  }

  it('finds the baseline as a browser does: the rise and fall in whole pixels, half of what a tight line leaves rounded down', () => {
    expect(baselineUnder(13, 0.9, 0.25, true)).toBe(4.5)
    expect(baselineUnder(24.5, 0.9, 0.25, true)).toBe(7.75)
    expect(baselineUnder(13, 0.9, 0.25)).toBe(4.5)
    expect(baselineUnder(24.5, 0.9, 0.25)).toBe(8)
  })

  it('takes the images on one spot as one icon, a turned one or one moved aside alone', () => {
    const text: LabelMark3d['parts'][number] = { kind: 'text', text: 'A', font: 'X', em: 10, color: '#fff', dx: 0, dy: 0, alpha: 1 }
    expect(iconEnd([sprite('a'), sprite('b'), text, sprite('c')], 0)).toBe(2)
    expect(iconEnd([sprite('a'), sprite('b', { dx: 1 })], 0)).toBe(1)
    expect(iconEnd([sprite('a', { rotate: 1 }), sprite('b')], 0)).toBe(1)
    expect(iconEnd([sprite('a'), sprite('b', { rotate: 0 })], 0)).toBe(1)
  })

  it('sets a distance letter by letter, each as far from the next as the font sets the two', () => {
    const p = painter()
    const q = quads(p, [mark([{ kind: 'text', text: '11.0m', font: 'X', em: 40, color: '#f00', dx: 0, dy: 10, alpha: 0.5 }], { opacity: 0.8 })])
    expect(q).toHaveLength(5)
    // 40 units are 20 px: letters 10 px apart, "1." 8.
    expect([1, 2, 3, 4].map((i) => +(q[i][0] - q[i - 1][0]).toFixed(3))).toEqual([10, 8, 10, 10])
    expect(q.map((x) => +x[2].toFixed(3))).toEqual([0.4, 0.4, 0.4, 0.4, 0.4])
    for (const x of q) expect(x[3]).toBeCloseTo(QUAD_TEXT, 2)
    expect(q[0].slice(12, 16)).toEqual([1, 0, 0, 1])
    // The digit that repeats is one tile.
    expect(p.sheet.count).toBe(4)
  })

  it('sets a name as one tile about its point, in CSS pixels', () => {
    const p = painter()
    const [q, ...more] = quads(p, [mark([{ kind: 'text', text: 'Player One', font: '500 X', em: 13, color: '#fff', dx: 0, dy: 0, alpha: 1, spacing: 0.02, shadows: [[0, 1, 1, 0.6]] }], { css: true })])
    expect(more).toHaveLength(0)
    expect(Math.abs(q[0] - 960)).toBeLessThan(0.5)
  })

  it('draws a text as heavy as the browser draws its color: a cover of a quarter in red is a half in white', () => {
    const text = (color: string): LabelMark3d => mark([{ kind: 'text', text: 'Player', font: 'X', em: 13, color, dx: 0, dy: 0, alpha: 1 }])
    const p = painter()
    const [[red], [white]] = [quads(p, [text('#f00')]), quads(p, [text('#fff')])]
    expect(red[3]).toBeCloseTo(QUAD_TEXT, 2)
    expect(0.25 ** (1 - (white[3] - QUAD_TEXT))).toBeCloseTo(0.5, 2)
    // One tile serves every color.
    expect(p.sheet.count).toBe(1)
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
    expect(ring.slice(12, 16)).toEqual([1, 0, 0, 1])
    expect(arrow[3]).toBe(QUAD_IMAGE)
    expect([Math.abs(arrow[4]) < 1e-4, arrow[5] > 0]).toEqual([true, true])
  })

  it('puts the arrow over its icon in one quad, so the marker\'s opacity takes them together', async () => {
    const p = painter()
    const docked = (rotate: number) => mark([sprite('fill', { alpha: 0.5 }), sprite('arrow', { width: 192, height: 192, rotate, ink: '#fff' })], { opacity: 0.7 })
    await p.prepare([docked(0)], VIEW)
    const made = p.stats.tiles
    const [[level, ...rest], [turned]] = [quads(p, [docked(0)]), quads(p, [docked(Math.PI / 2)])]
    expect(rest).toHaveLength(0)
    expect(level[2]).toBeCloseTo(0.7, 5)
    // The icon's own opacity stays under the arrow.
    expect(level[15]).toBeCloseTo(0.5, 5)
    // The icon's side is half as far from the middle as the arrow's: a quarter turn swaps its axes.
    expect(level.slice(20)).toEqual([expect.closeTo(level[23], 5), expect.closeTo(0, 5), expect.closeTo(0, 5), expect.closeTo(0.5, 1)])
    expect(turned.slice(20)).toEqual([expect.closeTo(0, 5), expect.closeTo(-level[23], 5), expect.closeTo(level[23], 5), expect.closeTo(0, 5)])
    expect(p.stats.tiles).toBe(made)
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
