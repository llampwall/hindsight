// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { drawSpan, eligibleKind, fastDrawCounters, fastDrawFrame, fastDrawState, indexType, ProgramEpochs } from './fastDraw3d'

const geo = () => {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(30), 3))
  g.setIndex([0, 1, 2, 3, 4, 5])
  return g
}

describe('fastDraw3d eligibility', () => {
  it('takes a plain Mesh with an opaque MeshStandardMaterial', () => {
    const g = geo()
    const m = new THREE.MeshStandardMaterial()
    expect(eligibleKind(new THREE.Mesh(g, m), m, g)).toBeNull()
  })

  it('leaves every other kind to three', () => {
    const g = geo()
    const m = new THREE.MeshStandardMaterial()
    expect(eligibleKind(new THREE.InstancedMesh(g, m, 2), m, g)).toBe('meshKind')
    expect(eligibleKind(new THREE.SkinnedMesh(g, m), m, g)).toBe('meshKind')
    expect(eligibleKind(new THREE.Points(g, m), m, g)).toBe('notMesh')
    expect(eligibleKind(new THREE.Line(g, m), m, g)).toBe('notMesh')
    const basic = new THREE.MeshBasicMaterial()
    expect(eligibleKind(new THREE.Mesh(g, basic), basic, g)).toBe('materialType')
    const phys = new THREE.MeshPhysicalMaterial()
    expect(eligibleKind(new THREE.Mesh(g, phys), phys, g)).toBe('physical')
    const clear = new THREE.MeshStandardMaterial({ transparent: true })
    expect(eligibleKind(new THREE.Mesh(g, clear), clear, g)).toBe('transparent')
    const wire = new THREE.MeshStandardMaterial({ wireframe: true })
    expect(eligibleKind(new THREE.Mesh(g, wire), wire, g)).toBe('wireframe')
    const morph = geo()
    morph.morphAttributes.position = [new THREE.BufferAttribute(new Float32Array(30), 3)]
    expect(eligibleKind(new THREE.Mesh(morph, m), m, morph)).toBe('morph')
  })
})

describe('fastDraw3d program epochs', () => {
  it('a program is ready only after three drew it in this render call with this camera', () => {
    const e = new ProgramEpochs()
    const p = {}
    const cam = {}
    const other = {}
    e.bump()
    expect(e.ready(p, cam)).toBe(false)
    e.mark(p, cam)
    expect(e.ready(p, cam)).toBe(true)
    expect(e.ready(p, other)).toBe(false)
    e.mark(p, other) // another camera's draw rewrote its camera uniforms
    expect(e.ready(p, cam)).toBe(false)
    e.mark(p, cam)
    e.bump() // the render call ended: once per program per render call
    expect(e.ready(p, cam)).toBe(false)
  })
})

describe('fastDraw3d draw range and index type', () => {
  it('matches three for groups and draw ranges', () => {
    const g = geo()
    expect(drawSpan(g, null)).toEqual([0, 6])
    expect(drawSpan(g, { start: 3, count: 3 })).toEqual([3, 3])
    g.setDrawRange(1, 2)
    expect(drawSpan(g, null)).toEqual([1, 2])
    expect(drawSpan(g, { start: 4, count: 2 })).toBeNull()
  })

  it('picks the GL index type from the array', () => {
    expect(indexType(new Uint16Array(3))).toEqual([0x1403, 2])
    expect(indexType(new Uint32Array(3))).toEqual([0x1405, 4])
    expect(indexType(new Float32Array(3))).toBeNull()
  })
})

describe('fastDraw3d frame state', () => {
  it('takes the knob and camera per frame and keeps the last frame split', () => {
    const cam = new THREE.PerspectiveCamera()
    fastDrawFrame(true, cam)
    expect(fastDrawState.enabled).toBe(true)
    expect(fastDrawState.camera).toBe(cam)
    fastDrawCounters.frame.fast = 5
    fastDrawFrame(false, null)
    expect(fastDrawCounters.lastFrame.fast).toBe(5)
    expect(fastDrawState.enabled).toBe(false)
  })
})
