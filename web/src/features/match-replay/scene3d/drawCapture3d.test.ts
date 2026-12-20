// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { CaptureIds, drawStateChanges, recordCall, summarizeCapture, type CaptureCall, type CapturedFrame, type DrawCaptureData } from './drawCapture3d'

const TEXTURE0 = 0x84c0
const TEXTURE_2D = 0x0de1
const FRAMEBUFFER = 0x8d40
const TRIANGLES = 0x0004
const UNSIGNED_SHORT = 0x1403
const UNSIGNED_INT = 0x1405
const BLEND = 0x0be2
const ARRAY_BUFFER = 0x8892

function call(c: Omit<CaptureCall, 'p'>, p = 0): CaptureCall {
  return { ...c, p }
}

describe('recordCall', () => {
  it('records uniform counts, not values, and maps objects to ids per kind', () => {
    const ids = new CaptureIds()
    const progA = {}, progB = {}, tex = {}
    expect(recordCall('useProgram', [progA], ids, 0)).toEqual({ k: 'useProgram', id: 1 })
    expect(recordCall('useProgram', [progB], ids, 0)).toEqual({ k: 'useProgram', id: 2 })
    expect(recordCall('useProgram', [progA], ids, 0)).toEqual({ k: 'useProgram', id: 1 })
    expect(recordCall('useProgram', [null], ids, 0)).toEqual({ k: 'useProgram', id: 0 })
    expect(recordCall('bindTexture', [TEXTURE_2D, tex], ids, 0)).toEqual({ k: 'bindTexture', t: TEXTURE_2D, id: 1 })
    expect(recordCall('uniform4f', [{}, 1, 2, 3, 4], ids, 0)).toEqual({ k: 'uniform4f', n: 4 })
    expect(recordCall('uniform3fv', [{}, new Float32Array(12)], ids, 0)).toEqual({ k: 'uniform3fv', n: 12 })
    expect(recordCall('uniform4fv', [{}, new Float32Array(16), 4, 8], ids, 0)).toEqual({ k: 'uniform4fv', n: 8 })
    expect(recordCall('uniformMatrix4fv', [{}, false, new Float32Array(32)], ids, 0)).toEqual({ k: 'uniformMatrix4fv', n: 32 })
    expect(ids.counts.programs).toBe(2)
  })

  it('records draws with the bound VAO and their index reach, uploads with bytes', () => {
    const ids = new CaptureIds()
    expect(recordCall('drawElements', [TRIANGLES, 36, UNSIGNED_SHORT, 12], ids, 3))
      .toEqual({ k: 'drawElements', mode: TRIANGLES, count: 36, type: UNSIGNED_SHORT, end: 42, inst: 1, vao: 3 })
    expect(recordCall('drawArraysInstanced', [TRIANGLES, 0, 6, 10], ids, 2))
      .toEqual({ k: 'drawArraysInstanced', mode: TRIANGLES, count: 6, end: 6, inst: 10, vao: 2 })
    const md = recordCall('multiDrawElementsWEBGL', [TRIANGLES, [3, 6, 9], 0, UNSIGNED_INT, [0, 400, 40], 0, 3], ids, 5)
    expect(md).toMatchObject({ n: 3, count: 18, end: 106, counts: [3, 6, 9], offsets: [0, 400, 40], vao: 5 })
    expect(recordCall('bufferSubData', [ARRAY_BUFFER, 0, new Float32Array(10)], ids, 0)).toEqual({ k: 'bufferSubData', t: ARRAY_BUFFER, n: 40 })
    expect(recordCall('texSubImage2D', [TEXTURE_2D, 0, 0, 0, 8, 4, 0, 0, null], ids, 0).n).toBe(0)
    expect(recordCall('texImage2D', [TEXTURE_2D, 0, 0, 0, 0, { width: 16, height: 8 }], ids, 0)).toMatchObject({ n: 16 * 8 * 4, a: [0, 16, 8, 1] })
    expect(recordCall('colorMask', [true, false, true, true], ids, 0)).toEqual({ k: 'colorMask', a: [1, 0, 1, 1] })
  })
})

describe('drawStateChanges', () => {
  it('lists what changed since the previous draw', () => {
    const frame: CapturedFrame = {
      ms: 10,
      passes: ['scene', 'post'],
      calls: [
        call({ k: 'bindFramebuffer', t: FRAMEBUFFER, id: 1 }),
        call({ k: 'useProgram', id: 1 }),
        call({ k: 'bindVertexArray', id: 1 }),
        call({ k: 'activeTexture', a: [TEXTURE0] }),
        call({ k: 'bindTexture', t: TEXTURE_2D, id: 4 }),
        call({ k: 'uniformMatrix4fv', n: 16 }),
        call({ k: 'uniform4f', n: 4 }),
        call({ k: 'enable', a: [BLEND] }),
        call({ k: 'drawElements', mode: TRIANGLES, count: 3, type: UNSIGNED_SHORT, end: 3, inst: 1, vao: 1 }), // 8
        call({ k: 'uniformMatrix4fv', n: 16 }),
        call({ k: 'drawElements', mode: TRIANGLES, count: 3, type: UNSIGNED_SHORT, end: 3, inst: 1, vao: 1 }), // 10
        call({ k: 'bindFramebuffer', t: FRAMEBUFFER, id: 0 }, 1),
        call({ k: 'useProgram', id: 2 }, 1),
        call({ k: 'bindVertexArray', id: 2 }, 1),
        call({ k: 'activeTexture', a: [TEXTURE0 + 2] }, 1),
        call({ k: 'bindTexture', t: TEXTURE_2D, id: 5 }, 1),
        call({ k: 'bufferSubData', t: ARRAY_BUFFER, n: 64 }, 1),
        call({ k: 'drawArrays', mode: TRIANGLES, count: 3, end: 3, inst: 1, vao: 2 }, 1), // 17
      ],
    }
    const r = drawStateChanges(frame)
    expect(r).toHaveLength(3)
    expect(r[0]).toMatchObject({ call: 8, pass: 'scene', program: 1, programChanged: true, vao: 1, vaoChanged: true, textureUnits: [0], textures: [[0, 4]], uniformCalls: 2, uniformFloats: 20, stateCalls: 1, framebuffer: 1, targetChanged: true, uploadBytes: 0 })
    expect(r[1]).toMatchObject({ call: 10, programChanged: false, vaoChanged: false, textureUnits: [], uniformCalls: 1, uniformFloats: 16, stateCalls: 0, targetChanged: false })
    expect(r[2]).toMatchObject({ call: 17, pass: 'post', program: 2, programChanged: true, vao: 2, vaoChanged: true, textureUnits: [2], textures: [[0, 4], [2, 5]], uniformFloats: 0, framebuffer: 0, targetChanged: true, uploadBytes: 64 })
  })
})

describe('summarizeCapture', () => {
  it('counts draws per frame and pass, calls by kind, distinct objects and upload bytes', () => {
    const f1: CapturedFrame = {
      ms: 12,
      passes: ['scene', 'post'],
      calls: [
        call({ k: 'useProgram', id: 1 }),
        call({ k: 'bindTexture', t: TEXTURE_2D, id: 3 }),
        call({ k: 'bufferData', t: ARRAY_BUFFER, n: 100, a: [0] }),
        call({ k: 'drawElements', mode: TRIANGLES, count: 3, type: UNSIGNED_SHORT, end: 3, inst: 1, vao: 1 }),
        call({ k: 'multiDrawElementsWEBGL', mode: TRIANGLES, type: UNSIGNED_SHORT, n: 5, count: 15, end: 15, counts: [3, 3, 3, 3, 3], offsets: [0, 0, 0, 0, 0], vao: 1 }),
        call({ k: 'useProgram', id: 2 }, 1),
        call({ k: 'drawArrays', mode: TRIANGLES, count: 3, end: 3, inst: 1, vao: 0 }, 1),
      ],
    }
    const f2: CapturedFrame = { ms: 11, passes: ['scene'], calls: [call({ k: 'useProgram', id: 1 }), call({ k: 'bindVertexArray', id: 1 }), call({ k: 'drawElements', mode: TRIANGLES, count: 3, type: UNSIGNED_SHORT, end: 3, inst: 1, vao: 1 })] }
    const data: DrawCaptureData = {
      version: 1, multiDraw: true, canvas: { width: 1920, height: 1080 },
      ids: { programs: 2, vaos: 1, textures: 3, framebuffers: 0, buffers: 0 }, textureTargets: { 3: TEXTURE_2D }, frames: [f1, f2],
    }
    const s = summarizeCapture(data)
    expect(s.frames).toBe(2)
    expect(s.perFrame[0]).toEqual({ ms: 12, calls: 7, draws: 3, multiDrawEntries: 5, uploadBytes: 100, passes: [{ pass: 'scene', draws: 2 }, { pass: 'post', draws: 1 }] })
    expect(s.perFrame[1].draws).toBe(1)
    expect(s.callsByKind.useProgram).toBe(3)
    expect(s.distinct).toEqual({ programs: 2, vaos: 1, textures: 1, framebuffers: 0 })
    expect(s.uploadBytes).toBe(100)
    expect(s.passDraws).toEqual([{ pass: 'scene', draws: 3 }, { pass: 'post', draws: 1 }])
  })
})
