// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * exportNavMarks — the 3D view's navpoint markers (pad markers, objective waypoints, ping markers)
 * in a video frame. The layers describe each marker they show at the exported frame as parts
 * (`scene3d/navMarks3d`): the same sprites, inks, tints, texts, offsets and sizes their HTML labels
 * draw, in the navpoint's UI units of a 2160-unit screen (`cq`: 1 unit = 1/2160 of the view's
 * height). The scene projects each marker with the frame's camera (`exportNavMarks`); this paints
 * the parts as the DOM lays them out: each centred on its offset, a sprite `contain`ed in its box,
 * a mask filled with its ink, a tinted sprite multiplied in linear light (the DOM's
 * `feColorMatrix` in linearRGB), a text line centred with `line-height: 1`.
 *
 * The images are loaded before the first frame (`loadNavMarkImages`); a part whose image is not
 * loaded is not painted.
 */
import type { LinearRgba } from '../scene3d/padNavpoint3d'
import type { NavMarkImage, NavMarkText } from '../scene3d/navMarks3d'
import type { ExportNavMark3d } from './replay3dExportStore'

/** The navpoint's UI height: its units are those of a 2160-unit screen (`padNavpointMarkers3d.NAVPOINT_UI_HEIGHT`). */
const UI_HEIGHT = 2160

/** loadNavMarkImages decodes every image the markers may paint; one that fails is left out. */
export async function loadNavMarkImages(urls: readonly string[]): Promise<Map<string, HTMLImageElement>> {
  const out = new Map<string, HTMLImageElement>()
  await Promise.all(
    [...new Set(urls)].map(async (url) => {
      const img = new Image()
      img.src = url
      try {
        await img.decode()
        if (img.naturalWidth > 0 && img.naturalHeight > 0) out.set(url, img)
      } catch {
        // Not served: the part is not painted, nothing is drawn in its place.
      }
    }),
  )
  return out
}

/** CSS `var(--name, fallback)` resolved on the document's root (a canvas does not read theme variables). */
export function resolveInk(css: string, read: (name: string) => string = rootVar): string {
  const m = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(css.trim())
  if (!m) return css
  return read(m[1]).trim() || (m[2] ? resolveInk(m[2], read) : '#fff')
}

function rootVar(name: string): string {
  return typeof getComputedStyle === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(name)
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)

/**
 * tintPixels multiplies straight-alpha RGBA pixels by `tint` in linear light, alpha by its alpha:
 * the DOM's `feColorMatrix` (`navpointTintMatrix`) with `color-interpolation-filters: linearRGB`.
 */
export function tintPixels(data: Uint8ClampedArray, tint: LinearRgba): void {
  // Each channel has 256 values: their answers once, not once a pixel.
  const [r, g, b] = tint.map((t) => Uint8Array.from({ length: 256 }, (_, v) => Math.round(toSrgb(Math.min(1, toLinear(v / 255) * t)) * 255)))
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r[data[i]]
    data[i + 1] = g[data[i + 1]]
    data[i + 2] = b[data[i + 2]]
    data[i + 3] = Math.round(data[i + 3] * tint[3])
  }
}

/** The navpoint painter of one export: its images and the inked and tinted copies made from them. */
export class NavMarkPainter {
  private readonly images: ReadonlyMap<string, CanvasImageSource & { width: number; height: number }>
  private readonly variants = new Map<string, HTMLCanvasElement>()
  private readonly inks = new Map<string, string>()

  constructor(images: ReadonlyMap<string, CanvasImageSource & { width: number; height: number }>) {
    this.images = images
  }

  /**
   * paint draws `marks` (points in file pixels) on `ctx`, whose transform maps logical units to
   * file pixels by `pixelRatio`; `viewHeight` is the frame's logical height. Returns the parts painted.
   */
  paint(ctx: CanvasRenderingContext2D, marks: readonly ExportNavMark3d[], pixelRatio: number, viewHeight: number): number {
    const unit = viewHeight / UI_HEIGHT
    let painted = 0
    for (const m of marks) {
      if (!(m.opacity > 0)) continue
      ctx.save()
      ctx.translate(m.x / pixelRatio, m.y / pixelRatio)
      ctx.scale(m.scale * unit, m.scale * unit)
      for (const p of m.parts) {
        if (!(p.alpha > 0)) continue
        ctx.globalAlpha = m.opacity * p.alpha
        if (p.kind === 'image' ? this.image(ctx, p) : this.text(ctx, p)) painted++
      }
      ctx.restore()
    }
    return painted
  }

  private image(ctx: CanvasRenderingContext2D, p: NavMarkImage): boolean {
    const src = this.variant(p)
    if (!src) return false
    // `background-size: contain`, centred in the part's box.
    const fit = Math.min(p.width / src.width, p.height / src.height)
    const w = src.width * fit
    const h = src.height * fit
    ctx.save()
    ctx.translate(p.dx, p.dy)
    if (p.rotate) ctx.rotate(p.rotate)
    if (p.mirrored) ctx.scale(-1, 1)
    ctx.drawImage(src, -w / 2, -h / 2, w, h)
    ctx.restore()
    return true
  }

  private text(ctx: CanvasRenderingContext2D, p: NavMarkText): boolean {
    ctx.font = fontWithSize(p.font, p.em)
    ctx.fillStyle = this.ink(p.color)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(p.text, p.dx, p.dy)
    return true
  }

  private ink(css: string): string {
    let v = this.inks.get(css)
    if (v === undefined) {
      v = resolveInk(css)
      this.inks.set(css, v)
    }
    return v
  }

  /** The part's image as drawn: as served, a mask filled with its ink, or tinted; made once each. */
  private variant(p: NavMarkImage): (CanvasImageSource & { width: number; height: number }) | null {
    const img = this.images.get(p.url)
    if (!img) return null
    if (!p.ink && !p.tint) return img
    const key = `${p.url}|${p.ink ?? ''}|${p.tint?.join(',') ?? ''}`
    let c = this.variants.get(key)
    if (c) return c
    c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(img.width))
    c.height = Math.max(1, Math.round(img.height))
    const g = c.getContext('2d', { willReadFrequently: !!p.tint })
    if (!g) return null
    g.drawImage(img, 0, 0, c.width, c.height)
    if (p.ink) {
      g.globalCompositeOperation = 'source-in'
      g.fillStyle = this.ink(p.ink)
      g.fillRect(0, 0, c.width, c.height)
    } else if (p.tint) {
      const px = g.getImageData(0, 0, c.width, c.height)
      tintPixels(px.data, p.tint)
      g.putImageData(px, 0, 0)
    }
    this.variants.set(key, c)
    return c
  }
}

/** A CSS font without its size (`600 Industry, sans`) with `size` px put before the family. */
export function fontWithSize(font: string, size: number): string {
  // The family starts at the first token that is neither a style nor a weight.
  const tokens = font.split(' ')
  let i = 0
  while (i < tokens.length && /^(italic|oblique|normal|bold|\d{3})$/.test(tokens[i])) i++
  return [...tokens.slice(0, i), `${size}px`, ...tokens.slice(i)].join(' ')
}
