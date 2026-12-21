// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { installFirstDrawWatch, layoutLabel, targetLabel } from './firstDraws3d'

const FLOAT = 0x1406
const USHORT = 0x1403
const TRIANGLES = 4
const POINTS = 0

/** A context that only counts: each draw call costs `cost` ms on the fake clock; a GPU round trip
 *  (`getError`) is never allowed on the draw path. */
function fakeRenderer() {
  let clock = 0
  let cost = 0
  const gl = {
    useProgram: () => {},
    bindVertexArray: () => {},
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribIPointer: () => {},
    vertexAttribDivisor: () => {},
    drawArrays: () => { clock += cost },
    drawElements: () => { clock += cost },
    getError: () => { throw new Error('getError on the draw path: a GPU round trip that freezes the page') },
    getExtension: () => null,
  }
  let target: THREE.WebGLRenderTarget | null = null
  const renderer = {
    getContext: () => gl,
    getRenderTarget: () => target,
    renderBufferDirect: (_c: unknown, _s: unknown, _g: unknown, _m: THREE.Material, _o: THREE.Object3D) => {},
  } as unknown as THREE.WebGLRenderer
  const log = installFirstDrawWatch(renderer, () => clock)
  return {
    gl: gl as unknown as WebGL2RenderingContext,
    log,
    setCost: (ms: number) => { cost = ms },
    setTarget: (t: THREE.WebGLRenderTarget | null) => { target = t },
  }
}

function setStage(stage: string | null) {
  ;(window as { __it3dState?: unknown }).__it3dState = stage ? { route: 'match', matchId: 'm1', match: { stage } } : undefined
}

afterEach(() => {
  setStage(null)
  delete (window as { __it3dFirstDraws?: unknown }).__it3dFirstDraws
})

describe('installFirstDrawWatch', () => {
  it('counts the warm-up, then times only a draw in a state not drawn before', () => {
    const f = fakeRenderer()
    f.log.setOn(true)
    const program = {} as WebGLProgram
    const vao = {} as WebGLVertexArrayObject
    f.gl.useProgram(program)
    f.gl.bindVertexArray(vao)
    f.gl.enableVertexAttribArray(0)
    f.gl.vertexAttribPointer(0, 3, FLOAT, false, 0, 0)
    setStage('scene')
    f.gl.drawArrays(TRIANGLES, 0, 3)
    expect(f.log.warmed).toBe(1)
    expect(f.log.list).toHaveLength(0)

    setStage('ready')
    f.setCost(4000)
    f.gl.drawArrays(TRIANGLES, 0, 3) // the warm-up's state: not new
    expect(f.log.list).toHaveLength(0)

    // The same program with an integer attribute: a new vertex input layout.
    f.gl.enableVertexAttribArray(1)
    f.gl.vertexAttribIPointer(1, 4, USHORT, 0, 0)
    f.gl.drawArrays(TRIANGLES, 0, 3)
    expect(f.log.late).toBe(1)
    expect(f.log.list).toHaveLength(1)
    expect(f.log.list[0]).toMatchObject({ ms: 4000, stage: 'ready', matchId: 'm1', target: 'screen', mode: 'triangles', layout: '0:f32x3 1:u16x4i', newIn: 'layout' })

    // Points with the same program: a new mode.
    f.setCost(2)
    f.gl.drawArrays(POINTS, 0, 3)
    expect(f.log.list[1]).toMatchObject({ ms: 2, mode: 'points', newIn: 'mode' })
  })

  it('records nothing while off', () => {
    const f = fakeRenderer()
    setStage('ready')
    f.gl.useProgram({} as WebGLProgram)
    f.gl.drawArrays(TRIANGLES, 0, 3)
    expect(f.log.late).toBe(0)
    expect(f.log.list).toHaveLength(0)
  })

  it('names a render target by its draw buffers', () => {
    const f = fakeRenderer()
    f.log.setOn(true)
    setStage('ready')
    f.gl.useProgram({} as WebGLProgram)
    const rt = new THREE.WebGLRenderTarget(4, 4, { count: 2, type: THREE.HalfFloatType })
    f.setTarget(rt)
    f.gl.drawArrays(TRIANGLES, 0, 3)
    expect(f.log.list[0].target).toBe(targetLabel(rt))
    expect(f.log.list[0].target).toContain('[2: ')
    expect(f.log.list[0].newIn).toBe('program')
  })

  it('tells a target of a new format from one of a format already drawn into at another size', () => {
    const f = fakeRenderer()
    f.log.setOn(true)
    setStage('ready')
    f.gl.useProgram({} as WebGLProgram)
    f.setTarget(new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }))
    f.gl.drawArrays(TRIANGLES, 0, 3)
    f.setTarget(new THREE.WebGLRenderTarget(8, 8, { type: THREE.HalfFloatType }))
    f.gl.drawArrays(TRIANGLES, 0, 3)
    f.setTarget(new THREE.WebGLRenderTarget(8, 8, { type: THREE.FloatType }))
    f.gl.drawArrays(TRIANGLES, 0, 3)
    expect(f.log.list.map((d) => d.newIn)).toEqual(['program', 'size-only', 'format'])
  })
})

describe('layoutLabel', () => {
  it('lists the enabled attributes by location', () => {
    const m = new Map([[2, { fmt: 'f32x2', on: true }], [0, { fmt: 'f32x3', on: true }], [1, { fmt: 'u8x4n', on: false }]])
    expect(layoutLabel(m)).toBe('0:f32x3 2:f32x2')
  })
})
