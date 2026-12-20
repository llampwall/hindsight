// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { buildShieldSurface, SHIELD_SURFACE_RECT, shieldSurfaceCapable, shieldSurfaceSize } from './shieldSurfaceGpu'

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

  it('buildShieldSurface is not yet implemented: always null (docs/TODO.md)', () => {
    expect(buildShieldSurface()).toBeNull()
  })
})
