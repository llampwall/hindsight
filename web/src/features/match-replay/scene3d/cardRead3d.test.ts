// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CardRead, PictureRead } from './cardRead3d'

/** A WebGL context that writes down its calls; the fence passes after `looks` looks. */
function fakeCard(looks = 0) {
  const calls: string[] = []
  const state = { looks, failed: false, lost: false, error: 0, fence: {} as object | null }
  const note = (name: string) => (...a: unknown[]) => { calls.push(name); return a.length ? undefined : {} }
  const gl = {
    TIMEOUT_EXPIRED: 1, ALREADY_SIGNALED: 2, CONDITION_SATISFIED: 3, WAIT_FAILED: 4, NO_ERROR: 0,
    createFramebuffer: () => ({}), createBuffer: () => ({}), createTexture: () => ({}), deleteTexture: () => {}, deleteSync: () => {},
    bindTexture: () => {}, bindFramebuffer: () => {}, bindBuffer: () => {}, framebufferTexture2D: () => {},
    texStorage2D: note('storage'), bufferData: note('buffer'), texSubImage2D: note('copy'), readPixels: note('readPixels'), flush: note('flush'),
    fenceSync: () => { calls.push('fence'); return state.fence },
    clientWaitSync: () => { calls.push('look'); return state.failed ? 4 : state.looks-- > 0 ? 1 : 3 },
    getBufferSubData: (_t: number, _o: number, out: Uint8Array) => { calls.push('bytes'); out.fill(7) },
    isContextLost: () => state.lost,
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
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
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

  it('asks again for a context that was not there at first, leaving forced canvas reads out of it', async () => {
    const drawn = sheets()
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const card = new CardRead(fakeCard().gl)
    const open = vi.spyOn(CardRead, 'open').mockReturnValueOnce(null).mockReturnValue(card)
    const read = new PictureRead()
    now.mockReturnValue(999)
    expect((await read.bytes(picture()))![0]).toBe(9)
    now.mockReturnValue(1000)
    expect((await read.bytes(picture(), true))![0]).toBe(9)
    expect(open).toHaveBeenCalledTimes(1)
    expect((await read.bytes(picture()))![0]).toBe(7)
    expect((await read.bytes(picture()))![0]).toBe(7)
    expect(open).toHaveBeenCalledTimes(2)
    expect(drawn).toHaveLength(2)
  })

  it('asks for a missing context after longer and longer waits, and never when given an explicit null', async () => {
    sheets()
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const open = vi.spyOn(CardRead, 'open').mockReturnValue(null)
    const read = new PictureRead()
    const forced = new PictureRead(null)
    const askedAt: number[] = []
    for (let at = 0; at <= 80_000; at += 500) {
      now.mockReturnValue(at)
      const before = open.mock.calls.length
      expect((await read.bytes(picture()))![0]).toBe(9)
      expect((await forced.bytes(picture()))![0]).toBe(9)
      if (open.mock.calls.length > before) askedAt.push(at)
    }
    expect(askedAt).toEqual([1000, 3000, 7000, 15_000, 31_000, 63_000])
  })

  const slowStart = () => {
    sheets()
    let at = 0
    vi.spyOn(performance, 'now').mockImplementation(() => at)
    const open = vi.spyOn(CardRead, 'open').mockReturnValue(null)
    const { gl, state, calls } = fakeCard()
    const wait = vi.spyOn(gl, 'clientWaitSync')
    const advance = () => { at += 1001 }
    const expire = () => wait.mockImplementationOnce(() => { advance(); return gl.TIMEOUT_EXPIRED })
    expire()
    return { read: new PictureRead(new CardRead(gl)), advance, expire, state, calls, open }
  }

  it('keeps the timed-out picture on canvas, then retries and validates the same context', async () => {
    const { read, advance, calls, open } = slowStart()
    expect((await read.bytes(picture()))![0]).toBe(9)
    expect((await read.bytes(picture()))![0]).toBe(9)
    expect(calls.filter(c => c === 'fence')).toHaveLength(1)
    advance()
    expect((await read.bytes(picture()))![0]).toBe(7)
    expect((await read.bytes(picture()))![0]).toBe(7)
    expect(calls.filter(c => c === 'error?')).toHaveLength(1)
    expect(calls.filter(c => c === 'storage')).toHaveLength(1)
    expect(open).not.toHaveBeenCalled()
  })

  it('goes back to the card however many deadlines a long load missed, waiting twice as long after each', async () => {
    const { read, advance, expire, calls } = slowStart()
    expect((await read.bytes(picture()))![0]).toBe(9)
    const waits: number[] = []
    for (let miss = 0; miss < 3; miss++) {
      const before = calls.filter(c => c === 'fence').length
      expire()
      let steps = 0
      do { advance(); steps++; expect((await read.bytes(picture()))![0]).toBe(9) } while (calls.filter(c => c === 'fence').length === before)
      waits.push(steps)
    }
    expect(waits).toEqual([1, 2, 4])
    for (let i = 0; i < 8; i++) advance()
    expect((await read.bytes(picture()))![0]).toBe(7)
    expect((await read.bytes(picture()))![0]).toBe(7)
  })

  it.each(['lost', 'error'])('stays on canvas after a failure that will not mend (%s)', async (kind) => {
    const { read, advance, state, calls, open } = slowStart()
    state.lost = kind === 'lost'
    expect((await read.bytes(picture()))![0]).toBe(9)
    if (kind === 'error') state.error = 1282
    advance()
    expect((await read.bytes(picture()))![0]).toBe(9)
    const n = calls.length
    state.error = 0
    state.lost = false
    advance()
    expect((await read.bytes(picture()))![0]).toBe(9)
    expect(calls).toHaveLength(n)
    expect(calls.filter(c => c === 'fence')).toHaveLength(kind === 'lost' ? 1 : 2)
    expect(open).not.toHaveBeenCalled()
  })

  it('can recover again after a later stall and resize, without treating a forced canvas read as a probe', async () => {
    const { read, advance, expire, calls, open } = slowStart()
    expect((await read.bytes(picture()))![0]).toBe(9)
    advance()
    expect((await read.bytes(picture(4, 3), true))![0]).toBe(9)
    expect((await read.bytes(picture(4, 3)))![0]).toBe(7)
    expire()
    expect((await read.bytes(picture(4, 3)))![0]).toBe(9)
    advance()
    expect((await read.bytes(picture(4, 3)))![0]).toBe(7)
    expect(calls.filter(c => c === 'error?')).toHaveLength(2)
    expect(calls.filter(c => c === 'storage')).toHaveLength(2)
    expect(open).not.toHaveBeenCalled()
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
