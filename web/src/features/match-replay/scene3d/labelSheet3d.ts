// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * labelSheet3d.ts — ONE IMAGE ON THE CARD FOR EVERY ICON AND LETTER THE LABELS DRAW.
 *
 * The name tags and markers drawn in the picture (`labelPaint3d`) are quads that all read one
 * texture, so a picture's labels are one draw. A tile is painted once on a 2D canvas, the first
 * time a label asks for it, and copied into the sheet; from then on it is a lookup.
 *
 * The tiles stand on shelves (rows of equal height), each on a multiple of `CELL` texels with that
 * much empty space after it, so the sheet's smaller copies (mipmaps) never mix two tiles.
 */
import * as THREE from 'three'

const SHEET_WIDTH = 2048
/** The sheet starts this tall and is remade at the second height when it fills up. */
const SHEET_HEIGHTS = [1024, 2048] as const
const CELL = 8

/** A painted tile: its canvas, its texels per unit of the label, and the label's point in it (texels). */
export interface TilePaint {
  canvas: HTMLCanvasElement
  density: number
  px: number
  py: number
}

/** A tile in the sheet: its place and size (texels), and what `TilePaint` says of it. */
export interface Tile {
  x: number
  y: number
  w: number
  h: number
  density: number
  px: number
  py: number
}

const cells = (n: number) => Math.ceil(n / CELL) * CELL

/** Shelves places rectangles in a sheet of `width` by `height`; null when one no longer fits. */
export class Shelves {
  private readonly width: number
  private readonly height: number
  private readonly rows: { y: number; h: number; x: number }[] = []
  private bottom = 0

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
  }

  place(w: number, h: number): { x: number; y: number } | null {
    const cw = cells(w) + CELL
    const ch = cells(h) + CELL
    let row = this.rows.find((r) => r.h === ch && r.x + cw <= this.width)
    if (!row) {
      if (cw > this.width || this.bottom + ch > this.height) return null
      row = { y: this.bottom, h: ch, x: 0 }
      this.bottom += ch
      this.rows.push(row)
    }
    const at = { x: row.x, y: row.y }
    row.x += cw
    return at
  }
}

/** The labels' sheet: its texture and the tiles in it, by key. */
export class LabelSheet {
  texture: THREE.DataTexture
  /** A tile found no room since the last `settle`. */
  full = false
  private readonly renderer: THREE.WebGLRenderer
  private readonly tiles = new Map<string, Tile | null>()
  private readonly pending: { canvas: HTMLCanvasElement; x: number; y: number }[] = []
  private shelves: Shelves
  private size = 0

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer
    this.shelves = new Shelves(SHEET_WIDTH, SHEET_HEIGHTS[0])
    this.texture = this.allocate()
  }

  /** The sheet's height now; its width never changes. */
  get height(): number { return SHEET_HEIGHTS[this.size] }
  get width(): number { return SHEET_WIDTH }
  /** The tiles in the sheet (tools, tests). */
  get count(): number { return this.tiles.size }

  /**
   * tile: the tile of `key`, painted by `paint` the first time. Null when there is nothing to
   * paint (an image that was not served) or no room left; the sheet is then remade before the
   * next picture (`settle`).
   */
  tile(key: string, paint: () => TilePaint | null): Tile | null {
    const known = this.tiles.get(key)
    if (known !== undefined) return known
    const made = paint()
    if (!made) {
      this.tiles.set(key, null)
      return null
    }
    const { canvas, density, px, py } = made
    const at = this.shelves.place(canvas.width, canvas.height)
    if (!at) {
      this.full = true
      return null
    }
    const tile = { ...at, w: canvas.width, h: canvas.height, density, px, py }
    this.tiles.set(key, tile)
    this.pending.push({ canvas, ...at })
    return tile
  }

  /** settle, before a picture asks for its tiles: a sheet that ran out of room starts over, taller. */
  settle(): void {
    if (this.full) this.clear(true)
  }

  /** clear forgets every tile (they are painted again as they are asked for). */
  clear(taller = false): void {
    this.tiles.clear()
    this.pending.length = 0
    this.full = false
    if (taller && this.size < SHEET_HEIGHTS.length - 1) {
      this.size++
      this.texture.dispose()
      this.texture = this.allocate()
    }
    this.shelves = new Shelves(SHEET_WIDTH, this.height)
  }

  /** upload copies the tiles painted since the last call into the texture. */
  upload(): void {
    const last = this.pending.length - 1
    this.pending.forEach(({ canvas, x, y }, i) => {
      // The smaller copies are made once, after the last tile.
      this.texture.generateMipmaps = i === last
      this.renderer.copyTextureToTexture(new THREE.Texture(canvas), this.texture, null, new THREE.Vector2(x, y))
    })
    this.pending.length = 0
  }

  dispose(): void {
    this.texture.dispose()
  }

  /** The texture's room on the card, empty; its tiles are copied in as they are painted. */
  private allocate(): THREE.DataTexture {
    const t = new THREE.DataTexture(null, SHEET_WIDTH, this.height)
    t.colorSpace = THREE.NoColorSpace // the tiles are drawn on the finished picture, in its own colors
    t.premultiplyAlpha = true
    t.magFilter = THREE.LinearFilter
    t.minFilter = THREE.LinearMipmapLinearFilter
    t.generateMipmaps = true
    t.source.dataReady = false
    t.needsUpdate = true
    this.renderer.initTexture(t)
    return t
  }
}
