// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { CaptureCall, DrawCaptureData } from './drawCapture3d'
import { planReplay, spread, uniformTypeOf, vertexShaderSource } from './replayScreen3d'

const FRAMEBUFFER = 0x8d40
const ARRAY_BUFFER = 0x8892
const ELEMENT_ARRAY_BUFFER = 0x8893
const UNIFORM_BUFFER = 0x8a11
const UNSIGNED_SHORT = 0x1403
const UNSIGNED_INT = 0x1405
const TRIANGLES = 4

const c = (x: Omit<CaptureCall, 'p'>): CaptureCall => ({ ...x, p: 0 })

function capture(calls: CaptureCall[]): DrawCaptureData {
  return {
    version: 1, multiDraw: true, canvas: { width: 1920, height: 1080 },
    ids: { programs: 2, vaos: 2, textures: 0, framebuffers: 1, buffers: 2 }, textureTargets: {},
    frames: [{ ms: 10, passes: ['scene'], calls }],
  }
}

describe('spread', () => {
  it('takes the nearest-rank median and p90', () => {
    expect(spread([5, 1, 3, 2, 4, 6, 7, 8, 9, 10])).toEqual({ median: 5, p90: 9 })
    expect(spread([])).toEqual({ median: 0, p90: 0 })
  })
})

describe('uniformTypeOf', () => {
  it('maps uniform methods to their GLSL types', () => {
    expect(uniformTypeOf('uniform4fv')).toMatchObject({ glsl: 'vec4', comps: 4, vectors: 1 })
    expect(uniformTypeOf('uniform1i')).toMatchObject({ glsl: 'int', comps: 1 })
    expect(uniformTypeOf('uniform3uiv')).toMatchObject({ glsl: 'uvec3', comps: 3 })
    expect(uniformTypeOf('uniformMatrix4fv')).toMatchObject({ glsl: 'mat4', comps: 16, vectors: 4 })
    expect(uniformTypeOf('uniformMatrix2x3fv')).toMatchObject({ glsl: 'mat2x3', comps: 6, vectors: 2 })
    expect(uniformTypeOf('useProgram')).toBeNull()
  })
})

describe('planReplay', () => {
  it('sizes uniform arrays, VAOs, buffers and framebuffers from the stream', () => {
    const plan = planReplay(capture([
      c({ k: 'uniform4fv', n: 40 }),
      c({ k: 'uniform4f', n: 4 }),
      c({ k: 'uniformMatrix4fv', n: 32 }),
      c({ k: 'uniform1i', n: 1 }),
      c({ k: 'bindFramebuffer', t: FRAMEBUFFER, id: 1 }),
      c({ k: 'viewport', a: [0, 0, 960, 540] }),
      c({ k: 'drawBuffers', a: [3] }),
      c({ k: 'bindBuffer', t: ARRAY_BUFFER, id: 1 }),
      c({ k: 'bufferSubData', t: ARRAY_BUFFER, n: 4000 }),
      c({ k: 'bufferSubData', t: ELEMENT_ARRAY_BUFFER, n: 600 }),
      c({ k: 'bindBufferRange', t: UNIFORM_BUFFER, a: [0, 512, 256], id: 2 }),
      c({ k: 'texSubImage2D', t: 0x0de1, n: 65536, a: [0, 128, 128, 1] }),
      c({ k: 'drawElements', mode: TRIANGLES, count: 30, type: UNSIGNED_SHORT, end: 50, inst: 1, vao: 1 }),
      c({ k: 'bindVertexArray', id: 2 }),
      c({ k: 'drawElements', mode: TRIANGLES, count: 30, type: UNSIGNED_INT, end: 30, inst: 1, vao: 2 }),
      c({ k: 'drawArrays', mode: TRIANGLES, count: 6, end: 9, inst: 1, vao: 2 }),
    ]))
    const byGlsl = Object.fromEntries(plan.uniforms.map((u) => [u.glsl, u.length]))
    expect(byGlsl).toEqual({ vec4: 10, mat4: 2, int: 1 })
    expect(plan.uniforms[plan.uniformOf.uniform4f].glsl).toBe('vec4')
    expect(plan.uniformClamped).toBe(false)
    expect(plan.vaos.get(1)).toEqual({ indexBytes: 100, vertices: 1 })
    expect(plan.vaos.get(2)).toEqual({ indexBytes: 120, vertices: 9 })
    expect(plan.vaos.has(0)).toBe(true)
    expect(plan.initialVao).toBe(1)
    expect(plan.buffers.get(1)).toBe(4000)
    expect(plan.buffers.get(2)).toBe(768)
    expect(plan.bufferSink).toBe(600)
    expect(plan.textureSink).toBe(65536)
    expect(plan.framebuffers.get(1)).toEqual({ width: 960, height: 540, colors: 3 })
  })

  it('clamps the uniform arrays to the vector budget, longest first', () => {
    const plan = planReplay(capture([c({ k: 'uniform4fv', n: 4 * 5000 }), c({ k: 'uniformMatrix4fv', n: 16 * 10 })]), 1024)
    expect(plan.uniformClamped).toBe(true)
    const used = plan.uniforms.reduce((s, u) => s + u.length * u.vectors, 0)
    expect(used).toBeLessThanOrEqual(1024 - 16)
    expect(plan.uniforms.find((u) => u.glsl === 'mat4')!.length).toBe(10)
  })

  it('keeps every uniform array live in the vertex shader', () => {
    const plan = planReplay(capture([c({ k: 'uniform4fv', n: 8 }), c({ k: 'uniform1uiv', n: 3 }), c({ k: 'uniformMatrix3fv', n: 9 })]))
    const src = vertexShaderSource(plan.uniforms)
    expect(src).toContain('uniform vec4 u0[2];')
    expect(src).toContain('s += u0[gl_VertexID % 2].x;')
    expect(src).toContain('s += float(u1[gl_VertexID % 3]);')
    expect(src).toContain('s += u2[gl_VertexID % 1][0][0];')
  })
})
