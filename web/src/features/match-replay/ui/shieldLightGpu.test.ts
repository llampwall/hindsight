// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QUADS_IN_FLIGHT, landShieldReadbacks, rasterizeQuadsGpu, readbackMayRead, shouldStartReadback } from './shieldLightGpu'
import type { ShieldLightQuad } from '../model/shieldScreen'
import type { Level, Prepared } from './shieldLightPaint'

// The readback's landing: Chromium's `getBufferSubData` is a synchronous round trip that answers
// only after every command queued before it (the whole 3D frame), so the composite (`rasterizeQuadsGpu`,
// called from the HUD's paint, after the scene's render) never reads: it polls the fences and starts
// rasters, and the landing (`landShieldReadbacks`, called at the frame's start by `ReplayScene3d.render`,
// before the scene queues its draws) reads only what an earlier pass signaled — never on the pass
// that first saw the fence signaled.

describe('shieldLightGpu readback: the buffer is read only on a pass after the one that first saw the fence signaled', () => {
  it('waits while the fence has not signaled or was first seen on this pass', () => {
    expect(readbackMayRead(null, 3)).toBe(false) // never signaled
    expect(readbackMayRead(3, 3)).toBe(false) // first seen signaled on this pass
  })
  it('reads on any later pass', () => {
    expect(readbackMayRead(3, 4)).toBe(true)
    expect(readbackMayRead(1, 9)).toBe(true)
  })
})

describe('shieldLightGpu readback: a raster is started only for work not already done', () => {
  it('an unchanged key starts no new raster', () => {
    // Landed for this key: no redraw, no re-read.
    expect(shouldStartReadback(true, 'k', [], QUADS_IN_FLIGHT)).toBe(false)
    // In flight for this key: not started again.
    expect(shouldStartReadback(false, 'k', [{ key: 'k' }], QUADS_IN_FLIGHT)).toBe(false)
    // The ring is full: nothing new until one lands.
    expect(shouldStartReadback(false, 'k', [{ key: 'a' }, { key: 'b' }], QUADS_IN_FLIGHT)).toBe(false)
    // Room, and the key not in flight: started.
    expect(shouldStartReadback(false, 'k', [{ key: 'a' }], QUADS_IN_FLIGHT)).toBe(true)
    expect(shouldStartReadback(false, 'k', [], QUADS_IN_FLIGHT)).toBe(true)
  })
})

describe('shieldLightGpu readback: the composite never reads; the frame-start landing does', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('rasterizeQuadsGpu polls the fences only; landShieldReadbacks reads what an earlier pass signaled', () => {
    // A fake WebGL2 context: every method a no-op that records its name, the constants stable
    // numbers, the fence answers a queue (TIMEOUT_EXPIRED when empty), `document` a fake canvas.
    const calls: string[] = []
    const fence: number[] = []
    const consts = new Map<string, number>()
    let nextConst = 1
    const C = (name: string): number => {
      const hit = consts.get(name)
      if (hit !== undefined) return hit
      consts.set(name, nextConst)
      return nextConst++
    }
    const methods: Record<string, (...args: any[]) => any> = {
      getExtension: (name: unknown) => (name === 'EXT_color_buffer_float' || name === 'EXT_float_blend' ? {} : null),
      createShader: () => ({}),
      createProgram: () => ({}),
      getProgramParameter: () => true,
      createVertexArray: () => ({}),
      createFramebuffer: () => ({}),
      createTexture: () => ({}),
      createBuffer: () => ({}),
      fenceSync: () => ({}),
      clientWaitSync: (_sync: unknown, _flags: number, timeout: number) => {
        // The poll is answered on the client: a zero timeout, never blocking.
        calls.push('clientWaitSync')
        expect(timeout).toBe(0)
        return fence.length > 0 ? fence.shift()! : C('TIMEOUT_EXPIRED')
      },
      getBufferSubData: () => { calls.push('getBufferSubData') },
      checkFramebufferStatus: () => C('FRAMEBUFFER_COMPLETE'),
    }
    const gl = new Proxy({} as WebGL2RenderingContext, {
      get(_target, prop: string | symbol) {
        const name = String(prop)
        if (name in methods) return methods[name]
        if (/^[A-Z][A-Z0-9_]*$/.test(name)) return C(name) // a GL constant
        return (...args: unknown[]) => { calls.push(name); void args } // a no-op method
      },
    })
    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'canvas'
        ? { width: 0, height: 0, addEventListener: () => {}, getContext: () => gl }
        : {}),
    })

    const at = { x: 0, y: 0, w: 4, h: 4 }
    const L: Level = { w: 2, h: 2, px: new Float32Array(16).fill(1) }
    const q = { bitmap: 't', m: [1, 0, 0, 1, 0, 0], w: 4, h: 4, flipX: false, flipY: false, tint: [1, 1, 1], opacity: 1 } as unknown as ShieldLightQuad
    const p: Prepared = { q, L, ia: 1, ib: 0, ic: 0, id: 1, op: 1 }
    const quads = [{ p, clips: null, xs: 0, xe: 4, ys: 0, ye: 4 }]
    const reads = () => calls.filter((c) => c === 'getBufferSubData').length

    // The frame's first composite: the raster starts; nothing is read.
    rasterizeQuadsGpu('bar', 'k1', at, 1, 4, 4, quads)
    expect(calls).not.toContain('getBufferSubData')

    // The fence signals; the next composite polls it (zero timeout) and latches the pass: still no read.
    fence.push(C('SIGNALED'))
    rasterizeQuadsGpu('bar', 'k1', at, 1, 4, 4, quads)
    expect(calls).toContain('clientWaitSync')
    expect(calls).not.toContain('getBufferSubData')

    // The next frame's start lands it: the buffer is read once, the result lands for the slot.
    landShieldReadbacks()
    expect(reads()).toBe(1)

    // A frame with nothing in flight reads nothing.
    landShieldReadbacks()
    expect(reads()).toBe(1)

    // The landed raster answers its key, not behind, from the landed result: no new read.
    const got = rasterizeQuadsGpu('bar', 'k1', at, 1, 4, 4, quads)
    expect(got?.behind).toBe(false)
    expect(got?.r.w).toBe(4)
    expect(got?.r.h).toBe(4)
    expect(got?.r.rgb.length).toBe(4 * 4 * 3)
    expect(got?.r.alpha.length).toBe(4 * 4)
    expect(reads()).toBe(1)

    // A raster whose fence has not signaled is not read at the frame's start, even after a pass.
    rasterizeQuadsGpu('bar', 'k2', at, 1, 4, 4, quads) // a new key: starts
    expect(reads()).toBe(1)
    landShieldReadbacks()
    expect(reads()).toBe(1) // not signaled: no read
    fence.push(C('SIGNALED'))
    rasterizeQuadsGpu('bar', 'k2', at, 1, 4, 4, quads) // polls, latches the pass
    expect(reads()).toBe(1)
    landShieldReadbacks()
    expect(reads()).toBe(2) // the frame start after the pass that saw it: read
  })
})