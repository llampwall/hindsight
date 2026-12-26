// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it } from 'vitest'

import { installShaderSource } from './shaderSource3d'

function context() {
  const shader = {}
  const gl = {
    shaderSource(this: WebGL2RenderingContext, target: WebGLShader, text: string) {
      expect(this).toBe(gl)
      expect(target).toBe(shader)
      calls.push(text)
    },
  } as WebGL2RenderingContext
  const calls: string[] = []
  installShaderSource(gl)
  const installed = gl.shaderSource
  installShaderSource(gl)
  expect(gl.shaderSource).toBe(installed)
  return (src: string) => {
    gl.shaderSource(shader, src)
    expect(calls).toHaveLength(1)
    return calls.pop()
  }
}

describe('shader source submitted to the driver', () => {
  afterEach(() => { delete window.__it3dPerfToggles })

  it('leaves the original bytes by default and removes only the unused label on opt-in', () => {
    const send = context()
    const prefix = '#version 300 es\n#define SHADER_TYPE MeshStandardMaterial\n'
    const body = '\nvoid main() {}'
    const src = prefix + '#define SHADER_NAME example' + body
    expect(send(src)).toBe(src)
    window.__it3dPerfToggles = { omitShaderName: true }
    for (const name of ['example', 'another label', '']) {
      expect(send(prefix + '#define SHADER_NAME ' + name + body)).toBe(prefix + body)
    }
    expect(send(body)).toBe(body)
  })

  it('keeps the label if a shader uses it or defines it twice', () => {
    const send = context()
    window.__it3dPerfToggles = { omitShaderName: true }
    for (const line of ['#ifdef SHADER_NAME', '#define SHADER_NAME b', 'int i = SHADER_NAME;']) {
      const src = '#define SHADER_NAME 1\n' + line
      expect(send(src)).toBe(src)
    }
  })

  it('omits orphaned cube constants only in the atlas path, independently of the name', () => {
    const send = context()
    const name = '#define SHADER_NAME lit\n'
    const cube = '#define CUBEUV_TEXEL_WIDTH 1.3e-4\n#define CUBEUV_TEXEL_HEIGHT 0.001\n#define CUBEUV_MAX_MIP 10.00527.0\n'
    const atlas = '#define PROBE_SLOTS 65\nuniform vec4 uProbeTiles[ PROBE_SLOTS ];'
    expect(send(name + cube + atlas)).toBe(name + cube + atlas)
    window.__it3dPerfToggles = { omitAtlasCubeUV: true }
    expect(send(name + cube + atlas)).toBe(name + '\n\n\n' + atlas)
    expect(send(name + cube)).toBe(name + cube)
    window.__it3dPerfToggles.omitShaderName = true
    expect(send(name + cube + atlas)).toBe('\n\n\n\n' + atlas)
    window.__it3dPerfToggles.omitAtlasCubeUV = false
    expect(send(name + cube + atlas)).toBe('\n' + cube + atlas)
  })

  it('retains the constants as a group if an atlas shader still reads one', () => {
    const send = context()
    window.__it3dPerfToggles = { omitAtlasCubeUV: true }
    const src = '#define CUBEUV_TEXEL_WIDTH 0.1\n#define CUBEUV_MAX_MIP 7.0\n#define PROBE_SLOTS 1\nuniform vec4 uProbeTiles[ PROBE_SLOTS ];\n#ifdef CUBEUV_MAX_MIP\n#endif'
    expect(send(src)).toBe(src)
  })
})
