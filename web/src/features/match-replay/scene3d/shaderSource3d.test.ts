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
})
