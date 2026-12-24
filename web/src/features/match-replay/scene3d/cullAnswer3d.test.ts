// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { answerRows, CullAnswerReader } from './cullAnswer3d'
import { cullUnits } from './mapCull3d'
import { HIDE_AFTER, MapCullPyramid, type PyramidReport } from './mapCullPyramid3d'

class FakeWorker {
  static last: FakeWorker
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  posted: { id: number; picture: { w: number; h: number } }[] = []
  gone = false
  constructor() { FakeWorker.last = this }
  postMessage(m: { id: number; picture: { w: number; h: number } }) { this.posted.push(m) }
  terminate() { this.gone = true }
}
const settled = () => new Promise((r) => setTimeout(r, 0))

function stubBrowser(picture: (...a: number[]) => unknown = () => ({})) {
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('createImageBitmap', vi.fn(async (_c: unknown, x: number, y: number, w: number, h: number) => ({ x, y, w, h, close() {}, ...(picture(x, y, w, h) as object) })))
}
afterEach(() => vi.unstubAllGlobals())

describe('answerRows', () => {
  it('turns a picture (top row first) into the rows the test wrote (bottom row first)', () => {
    const top = [1, 1, 1, 255, 2, 2, 2, 255], bottom = [3, 3, 3, 255, 4, 4, 4, 255]
    expect([...answerRows(new Uint8ClampedArray([...top, ...bottom]), 2, 2)]).toEqual([...bottom, ...top])
  })
})

describe('CullAnswerReader', () => {
  it('pictures the bottom left corner and gives back the bytes of the read still wanted', async () => {
    stubBrowser()
    const r = new CullAnswerReader()
    const got: unknown[] = []
    r.read({ width: 1920, height: 1080 } as OffscreenCanvas, 64, 10, (b) => got.push(b))
    await settled()
    const { id, picture } = FakeWorker.last.posted[0]
    expect(vi.mocked(createImageBitmap).mock.calls[0]).toHaveLength(5) // no options: they make the browser read back on this thread
    expect(picture).toMatchObject({ x: 0, y: 1070, w: 64, h: 10 })
    const bytes = new Uint8Array(4)
    FakeWorker.last.onmessage!({ data: { id: id + 7, bytes } })
    expect(got).toEqual([])
    FakeWorker.last.onmessage!({ data: { id, bytes } })
    expect(got).toEqual([bytes])
  })

  it('a break of any kind says failed, answers null and stops the thread', async () => {
    stubBrowser()
    const r = new CullAnswerReader()
    const got: unknown[] = []
    r.read({ width: 8, height: 8 } as OffscreenCanvas, 1, 1, (b) => got.push(b))
    await settled()
    FakeWorker.last.onmessage!({ data: { id: FakeWorker.last.posted[0].id, bytes: null } })
    expect([r.failed, got, FakeWorker.last.gone]).toEqual([true, [null], true])
  })
})

describe('MapCullPyramid with the answer read on another thread', () => {
  const setup = () => {
    const calls: string[] = []
    let target: THREE.WebGLRenderTarget | null = null
    const gl = {
      canvas: { width: 1920, height: 1080 }, PIXEL_PACK_BUFFER: 1, STREAM_READ: 2, TIMEOUT_EXPIRED: 3, WAIT_FAILED: 4,
      fenceSync: () => { calls.push('fence'); return {} }, flush: () => {}, readPixels: () => { calls.push('readPixels') }, clientWaitSync: () => 0, deleteSync: () => {},
      getBufferSubData: () => { calls.push('getBufferSubData') }, createBuffer: () => ({}), deleteBuffer: () => {}, bindBuffer: () => {}, bufferData: () => {},
    }
    const renderer = {
      autoClear: true, getContext: () => gl, getRenderTarget: () => target, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t },
      render(this: { autoClear: boolean }) { if (target === null) calls.push(`canvas clear=${this.autoClear}`) },
    } as unknown as THREE.WebGLRenderer
    const p = new MapCullPyramid(renderer, new THREE.Scene())
    const inner = p as unknown as { blitted: boolean; afterPass(): void; answer: Uint8Array; report: PyramidReport }
    const camera = new THREE.PerspectiveCamera()
    const draw = () => { p.land(); p.frame(camera, true); inner.blitted = true; inner.afterPass() }
    return { p, calls, camera, inner, draw, renderer }
  }
  const answer = (bytes: Uint8Array | null) => FakeWorker.last.onmessage!({ data: { id: FakeWorker.last.posted.at(-1)!.id, bytes } })

  it('hides a unit from the bytes that come back, with no buffer read', async () => {
    stubBrowser()
    const unit = cullUnits.unitOf('answer-thread-test#0')
    const { p, calls, inner, draw, renderer } = setup()
    try {
      expect(calls).toEqual(['canvas clear=false']) // its program is drawn at load
      for (let k = 0; k < HIDE_AFTER; k++) {
        draw()
        await settled()
        expect(cullUnits.visible[unit]).toBe(1)
        answer(new Uint8Array(inner.answer.length)) // every unit hidden
      }
      draw()
      expect(cullUnits.visible[unit]).toBe(0)
      expect(calls.filter((c) => !c.startsWith('canvas'))).toEqual([])
      expect(renderer.autoClear).toBe(true)
    } finally { p.dispose() }
    expect(FakeWorker.last.gone).toBe(true)
  })

  it('an answer from before a cut is dropped', async () => {
    stubBrowser()
    const { p, camera, inner, draw } = setup()
    try {
      draw(); await settled()
      const before = inner.report.answers
      camera.position.set(0, 0, 50)
      draw()
      answer(new Uint8Array(inner.answer.length))
      camera.position.set(0, 0, 50.1)
      draw()
      expect(inner.report.answers).toBe(before)
    } finally { p.dispose() }
  })

  it('goes back to the buffer read once the thread breaks', async () => {
    stubBrowser()
    const { p, calls, draw } = setup()
    try {
      draw(); await settled()
      answer(null)
      draw()
      expect(calls.slice(-2)).toEqual(['readPixels', 'fence'])
      draw(); draw()
      expect(calls).toContain('getBufferSubData')
    } finally { p.dispose() }
  })
})
