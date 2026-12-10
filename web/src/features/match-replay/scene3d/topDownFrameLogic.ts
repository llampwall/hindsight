// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * topDownFrameLogic.ts — pure math of a top-down map image drawn into a FRAME A HOST IMPOSES: a
 * rectangle of the world (the host's 2D map calibration) and a size in pixels, instead of the
 * square around the walked area the corner minimap uses (`minimapLogic`).
 *
 * World axes are the replay document's (X right, Y up on a 2D map, Z up in height); the scene's
 * (`toThree`) are X right, Y up in height, Z = -world Y. Seen from above with the camera's up on
 * scene -Z, the image's right is world +X and its top is world +Y, so a host that maps world to
 * pixels with `px = (x - minX) / scale`, `py = (maxY - y) / scale` finds every point of the map at
 * the same pixel in this image.
 *
 * The cut (nothing above it is drawn) and the bottom come from a height range the same way the
 * walked heights give them to the top-down view: `highestDrawn` and `lowestDrawn`.
 */
import { highestDrawn, lowestDrawn, walkedSpan, type HeightSpan } from './topDownLogic'

/** A rectangle of the world, document axes (the world Y of the top edge is `maxY`). */
export interface WorldBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** A range of world heights (document Z), `min` <= `max`. */
export interface HeightRange {
  min: number
  max: number
}

/** What a host asks for: the world rectangle, the image's size and, optionally, the heights to cut by. */
export interface TopDownImageRequest {
  worldBounds: WorldBounds
  /** The image's width and height in pixels: whole numbers, 1 to `TOP_IMAGE_MAX_PX`. */
  widthPx: number
  heightPx: number
  /** The range of heights the map is cut by; absent: the heights the match walked. */
  zRange?: HeightRange | null
  /** 'png' (the default) or 'webp'. */
  format?: 'png' | 'webp'
  /** WebP's quality, 0 to 1 (1 asks for lossless in Chromium); ignored for PNG. Default 0.92. */
  quality?: number
  /** Multisampling of the render, 0 (none) to the GPU's maximum; default 4. */
  samples?: number
}

/** The largest side of an image (px): the common floor of GPUs' texture sizes. */
export const TOP_IMAGE_MAX_PX = 8192

/** An orthographic frame over the scene: its center (scene X, Z), half sizes (u), cut and bottom (scene Y). */
export interface TopFrame {
  center: [number, number]
  halfWidth: number
  halfHeight: number
  cutY: number
  lowestY: number
  /** The span the height shading reads (`flatTopLight`), the range as given. */
  span: HeightSpan
}

/** The first thing wrong with a request, or null. */
export function requestProblem(req: TopDownImageRequest): string | null {
  const b = req.worldBounds
  if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) return 'worldBounds must be finite numbers'
  if (!(b.maxX > b.minX) || !(b.maxY > b.minY)) return 'worldBounds must have a positive width and height (max > min)'
  for (const [name, px] of [['widthPx', req.widthPx], ['heightPx', req.heightPx]] as const) {
    if (!Number.isInteger(px) || px < 1 || px > TOP_IMAGE_MAX_PX) return `${name} must be a whole number from 1 to ${TOP_IMAGE_MAX_PX}`
  }
  const z = req.zRange
  if (z && (!Number.isFinite(z.min) || !Number.isFinite(z.max) || z.min > z.max)) return 'zRange must be finite with min <= max'
  return null
}

/**
 * topFrameOf — the frame that draws the world rectangle `bounds` between the heights `z` (document
 * Z). The camera's rectangle is the bounds exactly: left and right are minX and maxX, top and
 * bottom are maxY and minY, which in the scene are Z = -maxY and Z = -minY.
 */
export function topFrameOf(bounds: WorldBounds, z: HeightRange): TopFrame {
  const heights = [z.min, z.max]
  return {
    center: [(bounds.minX + bounds.maxX) / 2, -(bounds.minY + bounds.maxY) / 2],
    halfWidth: (bounds.maxX - bounds.minX) / 2,
    halfHeight: (bounds.maxY - bounds.minY) / 2,
    cutY: highestDrawn(heights),
    lowestY: lowestDrawn(heights),
    span: walkedSpan(heights),
  }
}

/** The world size of one pixel along each axis (u): equal when the image has the bounds' aspect ratio. */
export function unitsPerPixel(bounds: WorldBounds, widthPx: number, heightPx: number): { x: number; y: number } {
  return { x: (bounds.maxX - bounds.minX) / widthPx, y: (bounds.maxY - bounds.minY) / heightPx }
}

/**
 * flipRows — WebGL's rows come bottom first, an image's top first: the rows of `raw` (width x
 * height RGBA) in the image's order, in a new array.
 */
export function flipRows(raw: Uint8Array, width: number, height: number): Uint8ClampedArray<ArrayBuffer> {
  const row = width * 4
  const out = new Uint8ClampedArray(raw.length)
  for (let y = 0; y < height; y++) out.set(raw.subarray((height - 1 - y) * row, (height - y) * row), y * row)
  return out
}

/**
 * unpremultiply — RGBA bytes in place: a pixel with a partial alpha takes its color back to full
 * strength (the multisampled resolve of a half-empty edge pixel averages the map's color with the
 * empty background's black). Opaque and empty pixels are untouched.
 */
export function unpremultiply(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]
    if (a === 0 || a === 255) continue
    const gain = 255 / a
    rgba[i] = Math.round(rgba[i] * gain)
    rgba[i + 1] = Math.round(rgba[i + 1] * gain)
    rgba[i + 2] = Math.round(rgba[i + 2] * gain)
  }
}
