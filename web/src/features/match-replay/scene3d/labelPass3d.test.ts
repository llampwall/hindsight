// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import type * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { LabelPass3d, MAX_LABEL_QUADS, QUAD_IMAGE, QUAD_RING, QUAD_TEXT, textKind } from './labelPass3d'
import type { LabelSheet, Tile } from './labelSheet3d'

const SHEET = { width: 200, height: 100 }
const tile = (px: number, py: number): Tile => ({ x: 20, y: 10, w: 20, h: 10, density: 2, px, py })
const rounded = (q: Float32Array) => Array.from(q, (v) => Math.round(v * 1e4) / 1e4 + 0)

describe('LabelPass3d', () => {
  it('puts a tile with its point on the place asked for, at the scale asked for', () => {
    const pass = new LabelPass3d()
    pass.add(SHEET, tile(10, 5), 100, 50, 4, 0.5, QUAD_TEXT, [1, 0, 0, 1])
    expect(rounded(pass.quads)).toEqual([
      100, 50, 0.5, QUAD_TEXT,
      20, 0, 0, 10,
      0.1, 0.1, 0.2, 0.2,
      1, 0, 0, 1,
      0, 0, 0, 0, 0, 0, 0, 0,
    ])
  })

  it('tells how far a text thickens its edges in its kind, and never makes it a ring', () => {
    expect([textKind(1), textKind(0.4), textKind(1.2)]).toEqual([QUAD_TEXT, QUAD_TEXT + 0.6, QUAD_TEXT])
    expect(textKind(0)).toBeLessThan(QUAD_RING)
  })

  it('lays a second tile over an image about the same point', () => {
    const pass = new LabelPass3d()
    // Two pixels a texel; the tile on top, twice as large on the screen, is turned a quarter.
    pass.add(SHEET, tile(10, 5), 100, 50, 4, 1, QUAD_IMAGE, undefined, 0, { tile: { ...tile(20, 10), x: 100, y: 40, w: 40, h: 20 }, scale: 4, turn: Math.PI / 2 })
    expect(rounded(pass.quads).slice(16)).toEqual([0.5, 0.4, 0.7, 0.6, 0, -1, 0.25, 0])
  })

  it('turns a tile clockwise about its point', () => {
    const pass = new LabelPass3d()
    // The point is the tile's top left corner: turned a quarter, the tile lies to its lower left.
    pass.add(SHEET, tile(0, 0), 100, 50, 4, 1, QUAD_IMAGE, undefined, Math.PI / 2)
    expect(rounded(pass.quads).slice(0, 8)).toEqual([90, 70, 1, QUAD_IMAGE, 0, 20, -10, 0])
  })

  it('takes nothing that does not show, nor more than it holds', () => {
    const pass = new LabelPass3d()
    pass.add(SHEET, tile(0, 0), 0, 0, 1, 0)
    expect(pass.count).toBe(0)
    for (let i = 0; i < MAX_LABEL_QUADS + 5; i++) pass.add(SHEET, tile(0, 0), 0, 0, 1, 1)
    expect(pass.count).toBe(MAX_LABEL_QUADS)
  })

  it('draws once on the screen without clearing it, and leaves the renderer as it was', () => {
    const pass = new LabelPass3d()
    const seen: unknown[] = []
    const was = {}
    const renderer = {
      autoClear: true, target: was as unknown,
      getRenderTarget() { return this.target },
      setRenderTarget(t: unknown) { this.target = t },
      render: vi.fn(function (this: { autoClear: boolean; target: unknown }) { seen.push(this.autoClear, this.target) }),
    }
    const draw = () => pass.draw(renderer as unknown as THREE.WebGLRenderer, { ...SHEET, texture: null } as unknown as LabelSheet, 1920, 1080)
    draw()
    expect(renderer.render).not.toHaveBeenCalled()
    pass.add(SHEET, tile(0, 0), 0, 0, 1, 1)
    draw()
    expect(seen).toEqual([false, null])
    expect([renderer.autoClear, renderer.target === was, pass.count]).toEqual([true, true, 0])
  })
})
