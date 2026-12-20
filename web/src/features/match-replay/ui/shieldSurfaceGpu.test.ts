// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { Prepared } from './shieldLightPaint'
import { freshQUniform, SHIELD_SURFACE_RECT, setQUniform, shieldSurfaceCapable, shieldSurfaceSize, shieldSurfaceTexcoords } from './shieldSurfaceGpu'

describe('shieldSurfaceGpu', () => {
  it('covers the whole view with a fixed UV rect', () => {
    expect(SHIELD_SURFACE_RECT).toEqual([0, 0, 1, 1])
  })

  it('sizes the surface to the renderer\'s own drawing buffer', () => {
    expect(shieldSurfaceSize({ domElement: { width: 1920, height: 1080 } as HTMLCanvasElement })).toEqual({ width: 1920, height: 1080 })
    // Never a zero-size target, even if the drawing buffer momentarily reads 0.
    expect(shieldSurfaceSize({ domElement: { width: 0, height: 0 } as HTMLCanvasElement })).toEqual({ width: 1, height: 1 })
  })

  it('is capable only on a WebGL2 context carrying EXT_color_buffer_float', () => {
    // jsdom has no real WebGL2RenderingContext global; stand one up for this test only, as a real
    // browser (and the app's own ANGLE/D3D11 context) provides it.
    class FakeWebGL2RenderingContext {}
    const realCtor = (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext
    ;(globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext = FakeWebGL2RenderingContext
    try {
      const fakeGl2 = Object.create(FakeWebGL2RenderingContext.prototype) as WebGL2RenderingContext
      const withExt = { getContext: () => fakeGl2, capabilities: {} } as unknown as Parameters<typeof shieldSurfaceCapable>[0]
      ;(fakeGl2 as unknown as { getExtension: (n: string) => unknown }).getExtension = (n: string) => (n === 'EXT_color_buffer_float' ? {} : null)
      expect(shieldSurfaceCapable(withExt)).toBe(true)

      const fakeGl2NoExt = Object.create(FakeWebGL2RenderingContext.prototype) as WebGL2RenderingContext
      ;(fakeGl2NoExt as unknown as { getExtension: (n: string) => unknown }).getExtension = () => null
      const withoutExt = { getContext: () => fakeGl2NoExt, capabilities: {} } as unknown as Parameters<typeof shieldSurfaceCapable>[0]
      expect(shieldSurfaceCapable(withoutExt)).toBe(false)

      const noContext = { getContext: () => null, capabilities: {} } as unknown as Parameters<typeof shieldSurfaceCapable>[0]
      expect(shieldSurfaceCapable(noContext)).toBe(false)

      // Not a WebGL2 context at all (e.g. the typeof guard with no global): never capable.
      const fakeGl1 = {} as WebGL2RenderingContext
      ;(fakeGl1 as unknown as { getExtension: (n: string) => unknown }).getExtension = () => ({})
      const gl1 = { getContext: () => fakeGl1, capabilities: {} } as unknown as Parameters<typeof shieldSurfaceCapable>[0]
      expect(shieldSurfaceCapable(gl1)).toBe(false)
    } finally {
      ;(globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext = realCtor
    }
  })

  it('setQUniform maps a plain quad exactly as shieldLightGpu.setQuad sets its GL uniforms', () => {
    const p: Prepared = {
      q: { bitmap: 'b', m: [1, 0, 0, 1, 10, 20], w: 4, h: 8, flipX: false, flipY: true, tint: [0.5, 0.25, 1], opacity: 1 },
      L: { w: 2, h: 2, px: new Float32Array(16) },
      ia: 1, ib: 0, ic: 0, id: 1, op: 0.7,
    }
    const target = freshQUniform()
    setQUniform(target, p, { x: 1, y: 2, w: 100, h: 50 })
    expect(target.inv.toArray()).toEqual([1, 0, 0, 1])
    expect(target.rel.toArray()).toEqual([1 - 10, 2 - 20])
    expect(target.wh.toArray()).toEqual([4, 8])
    expect(target.flip.toArray()).toEqual([0, 1])
    expect(target.tile.toArray()).toEqual([1, 1, 0])
    expect(target.op).toBe(0.7)
    expect(target.tt0.toArray()).toEqual([0, 0, 0, 0])
    expect(target.left.toArray()).toEqual([0, 0, 0, 0])
  })

  it('setQUniform carries a two-tone quad\'s colors and curve, and a tiled quad\'s "on" flag', () => {
    const p: Prepared = {
      q: {
        bitmap: 'b', m: [1, 0, 0, 1, 0, 0], w: 4, h: 4, flipX: false, flipY: false, tint: [1, 1, 1], opacity: 1,
        twoTone: { cur: 0.5, min: 0, max: 1, edge: 0.1, minEdge: 0.2, maxEdge: 0.3, left: [1, 0, 0, 1], right: [0, 1, 0, 1] },
        tile: [2, 3],
      },
      L: { w: 2, h: 2, px: new Float32Array(16) },
      ia: 1, ib: 0, ic: 0, id: 1, op: 1,
    }
    const target = freshQUniform()
    setQUniform(target, p, { x: 0, y: 0, w: 4, h: 4 })
    expect(target.tt0.toArray()).toEqual([1, 1, 0.3, 0])
    expect(target.tt1.toArray()).toEqual([0.2, 0.5, 0.1, 0])
    expect(target.left.toArray()).toEqual([1, 0, 0, 1])
    expect(target.right.toArray()).toEqual([0, 1, 0, 1])
    expect(target.tile.toArray()).toEqual([2, 3, 1])
  })

  it('shieldSurfaceTexcoords scales by the drawn region against the accumulator\'s real (larger, grown) texture size, no border offset', () => {
    // at.w=100 drawn at W=200 (k=2), texture grown to 300x150 by an earlier, larger paint.
    const [sx, sy, ox, oy] = shieldSurfaceTexcoords({ x: 0, y: 0, w: 100, h: 50 }, 200, 100, 300, 150)
    expect(sx).toBeCloseTo(200 / 300)
    expect(sy).toBeCloseTo((50 * 2) / 150)
    expect(ox).toBe(0)
    expect(oy).toBe(0)
  })
})
