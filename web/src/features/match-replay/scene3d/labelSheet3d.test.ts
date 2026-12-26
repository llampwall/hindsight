// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import type * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { LabelSheet, Shelves, type TilePaint } from './labelSheet3d'

describe('Shelves', () => {
  it('stands tiles on rows of one height, each on a multiple of eight with room after it', () => {
    const s = new Shelves(64, 64)
    expect(s.place(10, 10)).toEqual({ x: 0, y: 0 })
    expect(s.place(16, 9)).toEqual({ x: 24, y: 0 })
    // Another height opens another row; a full row another of its own.
    expect(s.place(8, 8)).toEqual({ x: 0, y: 24 })
    expect(s.place(10, 10)).toEqual({ x: 0, y: 40 })
    expect(s.place(1, 1)).toEqual({ x: 16, y: 24 })
    expect(s.place(30, 30)).toBeNull()
  })
})

/** A renderer that notes the tiles copied: where, and whether the smaller copies were made with it. */
function renderer() {
  const copies: { x: number; y: number; mipmaps: boolean }[] = []
  const fake = {
    initTexture: vi.fn(),
    copyTextureToTexture: (_from: THREE.Texture, to: THREE.Texture, _region: null, at: THREE.Vector2) => { copies.push({ x: at.x, y: at.y, mipmaps: to.generateMipmaps }) },
  }
  return { copies, renderer: fake as unknown as THREE.WebGLRenderer }
}

const paint = (width: number, height: number) => (): TilePaint => ({ canvas: Object.assign(document.createElement('canvas'), { width, height }), density: 2, px: 1, py: 3 })

describe('LabelSheet', () => {
  it('paints a tile once, and nothing again for one that had nothing to paint', () => {
    const sheet = new LabelSheet(renderer().renderer)
    const made = vi.fn(paint(30, 12))
    const tile = sheet.tile('a', made)
    expect(tile).toEqual({ x: 0, y: 0, w: 30, h: 12, density: 2, px: 1, py: 3 })
    expect(sheet.tile('a', made)).toBe(tile)
    const none = vi.fn(() => null)
    expect(sheet.tile('b', none)).toBeNull()
    expect(sheet.tile('b', none)).toBeNull()
    expect([made.mock.calls.length, none.mock.calls.length]).toEqual([1, 1])
  })

  it('copies the new tiles at the next upload, the smaller copies made with the last', () => {
    const { copies, renderer: r } = renderer()
    const sheet = new LabelSheet(r)
    sheet.tile('a', paint(30, 12))
    sheet.tile('b', paint(30, 12))
    sheet.upload()
    expect(copies).toEqual([{ x: 0, y: 0, mipmaps: false }, { x: 40, y: 0, mipmaps: true }])
    sheet.upload()
    expect(copies).toHaveLength(2)
  })

  it('starts over on a taller texture when a tile found no room', () => {
    const sheet = new LabelSheet(renderer().renderer)
    const first = sheet.texture
    const all = () => ['a', 'b', 'c'].map((k) => sheet.tile(k, paint(2000, 500)))
    expect(all().map((t) => t?.y)).toEqual([0, 512, undefined])
    expect(sheet.full).toBe(true)
    sheet.settle()
    expect([sheet.full, sheet.count, sheet.height]).toEqual([false, 0, 2048])
    expect(sheet.texture).not.toBe(first)
    expect(all().map((t) => t?.y)).toEqual([0, 512, 1024])
    expect(sheet.full).toBe(false)
  })
})
