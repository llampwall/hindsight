// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * labelPaint3d.ts — THE NAME TAGS AND MARKERS, DRAWN IN THE PICTURE ITSELF.
 *
 * As HTML over the canvas, one moving label had the page paint a layer as large as the view again,
 * which is every picture while the camera moves (docs/FRAME-RATE.md section 21), and the labels came
 * on screen after the picture they were placed for. The draw thread paints them itself: each part of
 * a label (`navMarks3d`) is a quad of one sheet of tiles (`labelSheet3d`), all drawn at once
 * (`labelPass3d`).
 *
 * The look is the HTML's: the same images, inks, fonts, sizes and shadows, each text on the line a
 * browser puts it (`baselineUnder`), and an icon's layers put together before its opacity applies. A
 * text that changes all the time (a distance, a countdown) is set from its letters' tiles; any other
 * text is one tile.
 */
import type * as THREE from 'three'

import { fontWithSize, loadNavMarkImages, NavMarkPainter, resolveInk } from '../export/exportNavMarks'
import { ensureHudFonts } from '../ui/hudFonts'
import { LabelPass3d, QUAD_IMAGE, QUAD_RING, QUAD_TEXT, type Ink } from './labelPass3d'
import { LabelSheet, type TilePaint } from './labelSheet3d'
import type { LabelMark3d, NavMarkImage, NavMarkShape, NavMarkText, TextShadow } from './navMarks3d'
import { NAVPOINT_UI_HEIGHT } from './padNavpointMarkers3d'

/** A tile's texels for each pixel it is drawn over (`labelPass3d` reads it one size down). */
const TEXELS_PER_PX = 2
/** The size (px) the letters' widths are measured at: large enough that no rounding shows. */
const MEASURE_PX = 200
/** Texts set letter by letter: a distance ("53.8m") or a countdown ("0:28"). */
const LETTERS = /^[0-9.:m]+$/
/** Room around a letter for a slant that leaves its width, ems. */
const OVERHANG = 0.3
/** Empty texels around an image, so its edge fades out inside its own tile. */
const EDGE = 2
/** The view's size must change by this share, and hold for this many pictures, before the tiles are painted for it. */
const RESIZE_SHARE = 0.1
const RESIZE_PICTURES = 30
/** Where a label is drawn at load, out of sight. */
const OUT_OF_SIGHT = -1e5

/** The view a picture's labels are drawn on: the drawing buffer, and the label layer's size in CSS px. */
export interface LabelView {
  width: number
  height: number
  cssWidth: number
  cssHeight: number
}

/** A font with its spacing and shadows: what a text looks like but for its size and ink. */
interface Face {
  key: string
  font: string
  spacing: number
  shadows: readonly TextShadow[]
  /** The font's rise and fall about its baseline, ems. */
  up: number
  down: number
  /** Widths by text, ems. */
  widths: Map<string, number>
}

/**
 * baselineUnder: how far below the middle of a line its baseline lies (px), for a line as high as its
 * font size `em` (px). A browser rounds the font's rise and fall to whole pixels, and half of what
 * they leave of the line down.
 */
export function baselineUnder(em: number, up: number, down: number): number {
  const rise = Math.round(em * up)
  return Math.floor((em - rise - Math.round(em * down)) / 2) + rise - em / 2
}

/** iconEnd: where the icon that starts at part `from` ends: the images after it on the same spot are its other layers. */
export function iconEnd(parts: LabelMark3d['parts'], from: number): number {
  const first = parts[from] as NavMarkImage
  let end = from + 1
  if (first.rotate) return end
  while (end < parts.length) {
    const p = parts[end]
    if (p.kind !== 'image' || p.rotate || p.sweep !== undefined || p.dx !== first.dx || p.dy !== first.dy) break
    end++
  }
  return end
}

/** The labels' painter: a picture's marks in, one draw out. */
export class LabelPainter {
  readonly sheet: LabelSheet
  readonly pass = new LabelPass3d()
  /** What it did, for the tools (`window.__it3dLabels`): tiles painted since the load, what they took, the last picture's quads. */
  readonly stats = { tiles: 0, tileMs: 0, quads: 0 }
  private readonly renderer: THREE.WebGLRenderer
  private readonly images = new Map<string, HTMLImageElement>()
  /** The images asked for so far, served or not. */
  private readonly asked = new Set<string>()
  private readonly settled = new Set<string>()
  private readonly icons = new NavMarkPainter(this.images)
  private readonly faces = new Map<string, Face>()
  /** Inks as written (a CSS variable follows the player's team colors), resolved once a picture. */
  private readonly resolved = new Map<string, string>()
  private readonly inks = new Map<string, Ink>()
  private readonly ruler = canvas2d(1, 1)
  private view: LabelView = { width: 1, height: 1, cssWidth: 1, cssHeight: 1 }
  /** The pixels of a navpoint unit and of a CSS px now, and those the tiles were painted for. */
  private px = { ui: 1, css: 1 }
  private made: { ui: number; css: number } | null = null
  private resized = 0

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer
    this.sheet = new LabelSheet(renderer)
  }

  /**
   * prepare, at load, for `marks` (every look a label may take): the fonts and their images read, the
   * program linked, and each drawn once out of sight, so its tiles are on the card and the draw has run.
   */
  async prepare(marks: readonly LabelMark3d[], view: LabelView): Promise<void> {
    const files = new Set(marks.flatMap((m) => m.parts.flatMap((p) => (p.kind === 'image' ? [p.url] : []))))
    await Promise.all([ensureHudFonts(), this.load([...files]), this.pass.compile(this.renderer)])
    // Twice when they fill the sheet: `begin` then starts them over on the taller one.
    for (let pass = 0; pass < 2; pass++) {
      this.begin(view)
      for (const m of marks) this.paint(m, OUT_OF_SIGHT, OUT_OF_SIGHT)
      this.end()
      if (!this.sheet.full) return
    }
  }

  private async load(files: readonly string[]): Promise<void> {
    const wanted = files.filter((f) => !this.asked.has(f))
    for (const f of wanted) this.asked.add(f)
    for (const [url, image] of await loadNavMarkImages(wanted)) this.images.set(url, image)
    for (const f of wanted) this.settled.add(f)
  }

  /** begin starts a picture's labels on `view`. */
  begin(view: LabelView): void {
    this.view = view
    const px = this.px = { ui: view.height / NAVPOINT_UI_HEIGHT, css: view.height / Math.max(1, view.cssHeight) }
    const made = this.made
    const off = made !== null && Math.max(Math.abs(px.ui / made.ui - 1), Math.abs(px.css / made.css - 1)) > RESIZE_SHARE
    this.resized = off ? this.resized + 1 : 0
    if (!made || this.resized > RESIZE_PICTURES) {
      this.made = px
      this.resized = 0
      this.sheet.clear()
    }
    this.sheet.settle()
    this.resolved.clear()
  }

  /** paint adds label `mark`, its point at (x, y) CSS px of the label layer; later labels lie over earlier ones. */
  readonly paint = (mark: LabelMark3d, x: number, y: number): void => {
    if (!(mark.opacity > 0)) return
    const { view, px } = this
    const scale = (mark.css ? px.css : px.ui) * mark.scale
    const [cx, cy] = [x * view.width / Math.max(1, view.cssWidth), y * view.height / Math.max(1, view.cssHeight)]
    for (let i = 0; i < mark.parts.length;) {
      const p = mark.parts[i]
      const [px0, py0] = [cx + p.dx * scale, cy + p.dy * scale]
      if (p.kind === 'text') this.text(p, mark, px0, py0, scale)
      else if (p.kind === 'shape') this.shape(p, mark, px0, py0, scale)
      else if (p.sweep !== undefined) this.ring(p, mark, px0, py0, scale)
      else {
        const end = iconEnd(mark.parts, i)
        this.icon(mark.parts.slice(i, end) as NavMarkImage[], mark, px0, py0, scale)
        i = end
        continue
      }
      i++
    }
  }

  /** end draws the picture's labels over what the screen's buffer holds. */
  end(): void {
    this.stats.quads = this.pass.count
    this.sheet.upload()
    this.pass.draw(this.renderer, this.sheet, this.view.width, this.view.height)
  }

  dispose(): void {
    this.pass.dispose()
    this.sheet.dispose()
  }

  /** tile: the sheet's tile of `key`, its painting counted. */
  private tile(key: string, paint: () => TilePaint | null) {
    return this.sheet.tile(key, () => {
      const start = performance.now()
      const made = paint()
      this.stats.tiles++
      this.stats.tileMs += performance.now() - start
      return made
    })
  }

  /** The tiles' texels per unit of a label. */
  private density(mark: LabelMark3d): number {
    const made = this.made ?? this.px
    return TEXELS_PER_PX * (mark.css ? made.css : made.ui)
  }

  private text(p: NavMarkText, mark: LabelMark3d, x: number, y: number, scale: number): void {
    const opacity = mark.opacity * p.alpha
    if (p.text === '' || !(opacity > 0)) return
    const face = this.face(p)
    const unit = mark.css ? this.px.css : this.px.ui
    const density = this.density(mark)
    const base = y + (baselineUnder(p.em * unit, face.up, face.down) / unit) * scale
    const ink = this.ink(p.color)
    const em = p.em * scale
    const add = (text: string, left: number) => {
      const tile = this.tile(`${face.key}|${p.em}|${text}`, () => paintText(face, p.em, density, text, this.width(face, text)))
      if (tile) this.pass.add(this.sheet, tile, left, base, scale, opacity, QUAD_TEXT, ink)
    }
    if (!LETTERS.test(p.text)) {
      add(p.text, x - (this.width(face, p.text) / 2) * em)
      return
    }
    // Each letter as far from the next as the font sets the two together.
    const n = p.text.length
    let width = this.width(face, p.text[n - 1])
    for (let i = 0; i < n - 1; i++) width += this.step(face, p.text[i], p.text[i + 1])
    let left = x - (width / 2) * em
    for (let i = 0; i < n; i++) {
      add(p.text[i], left)
      if (i < n - 1) left += this.step(face, p.text[i], p.text[i + 1]) * em
    }
  }

  private shape(p: NavMarkShape, mark: LabelMark3d, x: number, y: number, scale: number): void {
    const density = this.density(mark)
    const ink = this.css(p.ink)
    const tile = this.tile(`${p.key}|${ink}`, () => {
      const side = 2 * Math.ceil(p.reach * density)
      const g = canvas2d(side, side)
      if (!g) return null
      g.translate(side / 2, side / 2)
      g.scale(density, density)
      p.paint(g, density, ink)
      return { canvas: g.canvas, density, px: side / 2, py: side / 2 }
    })
    if (tile) this.pass.add(this.sheet, tile, x, y, scale, mark.opacity * p.alpha)
  }

  /** The capture ring: the image as it is, how much of it shows told to the draw. */
  private ring(p: NavMarkImage, mark: LabelMark3d, x: number, y: number, scale: number): void {
    if (!this.served([p])) return
    const tile = this.tile(`ring|${p.url}`, () => {
      const img = this.images.get(p.url)
      const g = img && canvas2d(img.width + 2 * EDGE, img.height + 2 * EDGE)
      if (!img || !g) return null
      g.drawImage(img, EDGE, EDGE)
      return { canvas: g.canvas, density: p.width / contain(p, img), px: g.canvas.width / 2, py: g.canvas.height / 2 }
    })
    if (tile) this.pass.add(this.sheet, tile, x, y, scale * p.width, mark.opacity * p.alpha, QUAD_RING + (p.sweep ?? 0), this.ink(p.ink ?? '#fff'))
  }

  /**
   * An icon: its layers on one tile, their sizes kept as shares of the first one's, so an icon that
   * grows is the same tile. Layers of one opacity (a group's) leave it to the quad.
   */
  private icon(layers: readonly NavMarkImage[], mark: LabelMark3d, x: number, y: number, scale: number): void {
    if (!this.served(layers)) return
    const [first] = layers
    const alike = layers.every((p) => p.alpha === first.alpha)
    const opacity = mark.opacity * (alike ? first.alpha : 1)
    if (!(opacity > 0)) return
    const share = (n: number) => Math.round((n / first.width) * 1e4)
    let key = 'icon'
    for (const p of layers) key += `|${p.url} ${share(p.width)} ${share(p.height)} ${p.mirrored ? 'm' : ''} ${p.ink ? this.css(p.ink) : ''} ${p.tint ?? ''} ${alike ? '' : p.alpha}`
    const tile = this.tile(key, () => this.paintIcon(layers, alike))
    if (tile) this.pass.add(this.sheet, tile, x, y, scale * first.width, opacity, QUAD_IMAGE, undefined, first.rotate)
  }

  private paintIcon(layers: readonly NavMarkImage[], alike: boolean): TilePaint | null {
    // As fine as its finest image, and no finer than the screen shows.
    let finest = 0
    for (const p of layers) {
      const img = this.images.get(p.url)
      if (img) finest = Math.max(finest, 1 / contain(p, img))
    }
    if (finest === 0) return null
    const density = Math.min(finest, Math.max(1, TEXELS_PER_PX * this.px.ui))
    const half = (n: number) => Math.ceil((n * density) / 2) + EDGE
    const [w, h] = [2 * half(Math.max(...layers.map((p) => p.width))), 2 * half(Math.max(...layers.map((p) => p.height)))]
    const g = canvas2d(w, h)
    if (!g) return null
    g.imageSmoothingQuality = 'high'
    const parts = layers.map((p) => ({ ...p, dx: 0, dy: 0, rotate: undefined, ink: p.ink && this.css(p.ink), alpha: alike ? 1 : p.alpha }))
    const painted = this.icons.paint(g, [{ x: w / 2, y: h / 2, scale: 1, opacity: 1, parts }], 1, density * NAVPOINT_UI_HEIGHT)
    return painted > 0 ? { canvas: g.canvas, density: density * layers[0].width, px: w / 2, py: h / 2 } : null
  }

  /** served: whether every image of `parts` was read (or found missing); one not asked for yet is asked for now. */
  private served(parts: readonly NavMarkImage[]): boolean {
    if (parts.every((p) => this.settled.has(p.url))) return true
    void this.load(parts.map((p) => p.url))
    return false
  }

  /** An ink as written, its CSS variable read. */
  private css(ink: string): string {
    let v = this.resolved.get(ink)
    if (v === undefined) this.resolved.set(ink, v = resolveInk(ink))
    return v
  }

  private ink(color: string): Ink {
    const css = this.css(color)
    let ink = this.inks.get(css)
    if (!ink) this.inks.set(css, ink = readInk(css))
    return ink
  }

  private face(p: NavMarkText): Face {
    const key = `${p.font}|${p.spacing ?? 0}|${p.shadows ?? ''}`
    let face = this.faces.get(key)
    if (face) return face
    face = { key, font: p.font, spacing: p.spacing ?? 0, shadows: p.shadows ?? [], up: 0.8, down: 0.2, widths: new Map() }
    const m = this.measure(face, 'm')
    if (m && m.fontBoundingBoxAscent > 0) {
      face.up = m.fontBoundingBoxAscent / MEASURE_PX
      face.down = m.fontBoundingBoxDescent / MEASURE_PX
    }
    this.faces.set(key, face)
    return face
  }

  private measure(face: Face, text: string): TextMetrics | null {
    const g = this.ruler
    if (!g) return null
    setFont(g, face, MEASURE_PX)
    return g.measureText(text)
  }

  /** A text's width, ems. */
  private width(face: Face, text: string): number {
    let w = face.widths.get(text)
    if (w === undefined) face.widths.set(text, w = (this.measure(face, text)?.width ?? 0) / MEASURE_PX)
    return w
  }

  /** From letter `a` to the letter `b` after it, ems. */
  private step(face: Face, a: string, b: string): number {
    return this.width(face, a + b) - this.width(face, b)
  }
}

/** contain: the units an image's pixel covers in its part's box (`background-size: contain`). */
function contain(p: NavMarkImage, img: { width: number; height: number }): number {
  return Math.min(p.width / img.width, p.height / img.height)
}

/** A canvas in the processor's memory: it is read once, when its tile goes to the card. */
function canvas2d(width: number, height: number): CanvasRenderingContext2D | null {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas.getContext('2d', { willReadFrequently: true })
}

/** readInk: a CSS color as the draw takes it. */
function readInk(css: string): Ink {
  const g = canvas2d(1, 1)
  if (!g) return [1, 1, 1, 1]
  g.fillStyle = '#fff'
  g.fillStyle = css
  g.fillRect(0, 0, 1, 1)
  const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data
  return [r / 255, gr / 255, b / 255, a / 255]
}

function setFont(g: CanvasRenderingContext2D, face: Face, px: number): void {
  g.font = fontWithSize(face.font, px)
  g.letterSpacing = `${face.spacing * px}px`
}

/** paintText: a text's tile: its letters in the red channel, its shadows in the green, its point at the left end of the baseline. */
function paintText(face: Face, em: number, density: number, text: string, width: number): TilePaint | null {
  const px = em * density
  const reach = Math.max(0, ...face.shadows.map(([x, y, blur]) => Math.max(Math.abs(x), Math.abs(y)) + 1.5 * blur)) * density
  const side = Math.ceil(OVERHANG * px + reach) + 1
  const above = Math.ceil(face.up * px + reach) + 1
  const w = Math.ceil(width * px) + 2 * side
  const g = canvas2d(w, above + Math.ceil(face.down * px + reach) + 1)
  if (!g) return null
  g.fillStyle = '#000'
  g.fillRect(0, 0, g.canvas.width, g.canvas.height)
  setFont(g, face, px)
  g.fillStyle = '#0f0'
  for (const [x, y, blur, alpha] of face.shadows) {
    // The shadow alone: the letters that cast it stand outside the tile.
    g.shadowColor = `rgba(0,255,0,${alpha})`
    g.shadowBlur = blur * density
    g.shadowOffsetX = 2 * w + x * density
    g.shadowOffsetY = y * density
    g.fillText(text, side - 2 * w, above)
  }
  g.shadowColor = 'transparent'
  g.globalCompositeOperation = 'lighter'
  g.fillStyle = '#f00'
  g.fillText(text, side, above)
  return { canvas: g.canvas, density, px: side, py: above }
}
