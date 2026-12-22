// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it } from 'vitest'

import { GlBytes3d, levelBytes, storageBytes } from './glBytes3d'

const RGBA8 = 0x8058, RGBA16F = 0x881a, BC7 = 0x8e8c, DEPTH24_STENCIL8 = 0x88f0
const MB = 1 << 20

type Call = (...a: unknown[]) => void
const call = (): Call => () => {}

/** A context that keeps bindings, as the browser does; the enum values are WebGL's own. */
function fakeGl() {
  const gl = {
    TEXTURE_2D: 0x0de1, TEXTURE_3D: 0x806f, TEXTURE_2D_ARRAY: 0x8c1a, TEXTURE_CUBE_MAP: 0x8513,
    TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515, TEXTURE_CUBE_MAP_NEGATIVE_Z: 0x851a,
    TEXTURE_BINDING_2D: 0x8069, TEXTURE_BINDING_3D: 0x806a, TEXTURE_BINDING_2D_ARRAY: 0x8c1d, TEXTURE_BINDING_CUBE_MAP: 0x8514,
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, UNIFORM_BUFFER: 0x8a11, PIXEL_PACK_BUFFER: 0x88eb, PIXEL_UNPACK_BUFFER: 0x88ec,
    COPY_READ_BUFFER: 0x8f36, COPY_WRITE_BUFFER: 0x8f37, TRANSFORM_FEEDBACK_BUFFER: 0x8c8e,
    ARRAY_BUFFER_BINDING: 0x8894, ELEMENT_ARRAY_BUFFER_BINDING: 0x8895, UNIFORM_BUFFER_BINDING: 0x8a28, PIXEL_PACK_BUFFER_BINDING: 0x88ed,
    PIXEL_UNPACK_BUFFER_BINDING: 0x88ef, COPY_READ_BUFFER_BINDING: 0x8f36, COPY_WRITE_BUFFER_BINDING: 0x8f37, TRANSFORM_FEEDBACK_BUFFER_BINDING: 0x8c8f,
    RENDERBUFFER_BINDING: 0x8ca7, RGBA: 0x1908, FLOAT: 0x1406, HALF_FLOAT: 0x140b, RGBA32F: 0x8814, RGBA16F,
    bound: {} as Record<number, object | null>,
    getParameter(p: number) { return this.bound[p] ?? null },
    texStorage2D: call(), texImage2D: call(), generateMipmap: call(), framebufferTexture2D: call(),
    renderbufferStorageMultisample: call(), bufferData: call(), deleteTexture: call(), deleteRenderbuffer: call(), deleteBuffer: call(),
  }
  return gl
}
const setup = () => {
  const fake = fakeGl()
  let t = 0
  const bytes = new GlBytes3d(fake as unknown as WebGL2RenderingContext, () => t)
  return { gl: fake, bytes, at: (ms: number) => { t = ms } }
}

it('sizes levels by format, blocks and layers', () => {
  expect(levelBytes(RGBA8, 4, 4)).toBe(64)
  expect(levelBytes(BC7, 5, 4)).toBe(32) // two blocks
  expect(storageBytes(BC7, 3, 8, 8)).toBe(64 + 16 + 16)
  expect(storageBytes(RGBA8, 2, 4, 4, 3)).toBe(3 * (64 + 16)) // an array keeps its layers
  expect(storageBytes(RGBA8, 2, 4, 4, 2, true)).toBe(2 * 64 + 16) // a volume halves them
})

it('counts by kind, moves a drawn-into texture to targets, and forgets what is deleted', () => {
  const { gl, bytes } = setup()
  const [map, colour, multi, vertices] = [{}, {}, {}, {}]
  gl.bound[gl.TEXTURE_BINDING_2D] = map
  gl.texStorage2D(gl.TEXTURE_2D, 1, BC7, 1024, 1024)
  gl.bound[gl.TEXTURE_BINDING_2D] = colour
  gl.texStorage2D(gl.TEXTURE_2D, 1, RGBA16F, 1024, 1024)
  gl.framebufferTexture2D(0, 0, gl.TEXTURE_2D, colour, 0)
  gl.bound[gl.RENDERBUFFER_BINDING] = multi
  gl.renderbufferStorageMultisample(0, 4, DEPTH24_STENCIL8, 1024, 1024)
  gl.bound[gl.ARRAY_BUFFER_BINDING] = vertices
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(MB / 2), 0)
  expect(bytes.report().kinds).toEqual({ compressed: { n: 1, mb: 1 }, target: { n: 1, mb: 8 }, renderbuffer: { n: 1, mb: 16 }, vertex: { n: 1, mb: 2 } })
  expect(bytes.report().totalMB).toBe(27)
  expect(bytes.report(1).largest).toEqual([{ kind: 'renderbuffer', what: '0x88f0 1024x1024 4 samples', n: 1, mb: 16 }])
  gl.bufferData(gl.ARRAY_BUFFER, MB, 0) // the same buffer again replaces its size
  expect(bytes.report().kinds.vertex).toEqual({ n: 1, mb: 1 })
  gl.deleteRenderbuffer(multi)
  gl.deleteTexture(map)
  expect(bytes.report().totalMB).toBe(9)
})

it('counts texImage levels, a source\'s own size and generated mips', () => {
  const { gl, bytes } = setup()
  gl.bound[gl.TEXTURE_BINDING_2D] = {}
  gl.texImage2D(gl.TEXTURE_2D, 0, RGBA8, gl.RGBA, 0x1401, { width: 1024, height: 768 })
  expect(bytes.report().totalMB).toBe(3)
  gl.generateMipmap(gl.TEXTURE_2D)
  expect(bytes.report().totalMB).toBe(4)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.FLOAT, null) // unsized: by its type
  expect(bytes.report().totalMB).toBe(16)
})

it('keeps a timeline that starts from what an earlier match left, and counts nothing when off', () => {
  const { gl, bytes, at } = setup()
  const add = (ms: number) => { at(ms); gl.bound[gl.TEXTURE_BINDING_2D] = {}; gl.texStorage2D(gl.TEXTURE_2D, 1, RGBA8, 512, 512) }
  add(0); add(200); add(1500); add(5000)
  expect(bytes.since(4000)).toEqual([{ at: 1500, mb: { texture: 3 } }, { at: 5000, mb: { texture: 4 } }])
  expect(bytes.since(9000)).toEqual([{ at: 5000, mb: { texture: 4 } }])
  bytes.setOn(false)
  add(7000)
  expect(bytes.report()).toEqual({ totalMB: 0, kinds: {}, largest: [] })
  expect(bytes.since(0)).toEqual([])
})