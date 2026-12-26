// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CardRead, PictureRead } from './cardRead3d'

/** A WebGL context that writes down its calls; the fence passes after `looks` looks. */
function fakeCard(looks = 0) {
  const calls: string[] = []
  const state = { looks, failed: false, error: 0, fence: {} as object | null }
  const note = (name: string) => (...a: unknown[]) => { calls.push(name); return a.length ? undefined : {} }
  const gl = {
    TIMEOUT_EXPIRED: 1, ALREADY_SIGNALED: 2, CONDITION_SATISFIED: 3, WAIT_FAILED: 4, NO_ERROR: 0,
    createFramebuffer: () => ({}), createBuffer: () => ({}), createTexture: () => ({}), deleteTexture: () => {}, deleteSync: () => {},
    bindTexture: () => {}, bindFramebuffer: () => {}, bindBuffer: () => {}, framebufferTexture2D: () => {},
    texStorage2D: note('storage'), bufferData: note('buffer'), texSubImage2D: note('copy'), readPixels: note('readPixels'), flush: note('flush'),
    fenceSync: () => { calls.push('fence'); return state.fence },
    clientWaitSync: () => { calls.push('look'); return state.failed ? 4 : state.looks-- > 0 ? 1 : 3 },
    getBufferSubData: (_t: number, _o: number, out: Uint8Array) => { calls.push('bytes'); out.fill(7) },
    getError: () => { calls.push('error?'); return state.error },
  }
  return { gl: gl as unknown as WebGL2RenderingContext, calls, state }
}
const picture = (width = 2, height = 3) => ({ width, height, close() {} }) as unknown as ImageBitmap

describe('CardRead', () => {
  it('asks for the bytes only once the fence has passed', async () => {
    const { gl, calls } = fakeCard(2)
    const got = await new CardRead(gl).bytes(picture())
    expect(calls).toEqual(['storage', 'buffer', 'copy', 'readPixels', 'fence', 'flush', 'look', 'look', 'look', 'bytes', 'error?'])
    expect([...got!]).toEqual(new Array(2 * 3 * 4).fill(7))
  })

  it('keeps its texture and buffer for the next picture of that size, and asks for no error again', async () => {
    const { gl, calls } = fakeCard()
    const card = new CardRead(gl)
    await card.bytes(picture())
    calls.length = 0
    await card.bytes(picture())
    expect(calls).toEqual(['copy', 'readPixels', 'fence', 'flush', 'look', 'bytes'])
    await card.bytes(picture(4, 3))
    expect(calls.filter((c) => c === 'storage' || c === 'error?')).toEqual(['storage', 'error?'])
  })

  it.each([
    ['a fence that fails', (s: ReturnType<typeof fakeCard>['state']) => { s.failed = true }],
    ['no fence', (s: ReturnType<typeof fakeCard>['state']) => { s.fence = null }],
    ['an error from the card', (s: ReturnType<typeof fakeCard>['state']) => { s.error = 1282 }],
  ])('answers null after %s', async (_name, breakIt) => {
    const { gl, state } = fakeCard()
    breakIt(state)
    expect(await new CardRead(gl).bytes(picture())).toBeNull()
  })

  it('opens nothing where a canvas has no such context', () => {
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return null } })
    expect(CardRead.open()).toBeNull()
    vi.stubGlobal('OffscreenCanvas', undefined)
    expect(CardRead.open()).toBeNull()
  })
})

describe('PictureRead', () => {
  afterEach(() => vi.unstubAllGlobals())
  const sheets = () => {
    const drawn: ImageBitmap[] = []
    vi.stubGlobal('OffscreenCanvas', class {
      width: number
      height: number
      constructor(w: number, h: number) { this.width = w; this.height = h }
      getContext() {
        return { canvas: this, drawImage: (p: ImageBitmap) => drawn.push(p), getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(9) }) }
      }
    })
    return drawn
  }

  it('reads through the card, and through a 2D canvas when asked, without giving the card up', async () => {
    const drawn = sheets()
    const read = new PictureRead(new CardRead(fakeCard().gl))
    expect((await read.bytes(picture()))![0]).toBe(7)
    expect((await read.bytes(picture(), true))![0]).toBe(9)
    expect((await read.bytes(picture()))![0]).toBe(7)
    expect(drawn).toHaveLength(1)
  })

  it('goes over to the 2D canvas for good once the card failed, the same picture included', async () => {
    const drawn = sheets()
    const { gl, calls, state } = fakeCard()
    const read = new PictureRead(new CardRead(gl))
    state.failed = true
    expect((await read.bytes(picture()))![0]).toBe(9)
    state.failed = false
    calls.length = 0
    expect((await read.bytes(picture()))![0]).toBe(9)
    expect(calls).toEqual([])
    expect(drawn).toHaveLength(2)
  })
})
