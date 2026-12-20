// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { drawFamily, installDrawFamilies } from './drawFamilies3d'

const g = () => new THREE.BoxGeometry()
const std = (p?: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p)

describe('drawFamily', () => {
  it('names the non-mesh and the mesh kinds', () => {
    expect(drawFamily(new THREE.Points(g()), new THREE.PointsMaterial(), g())).toBe('nonMesh')
    expect(drawFamily(new THREE.Line(g()), new THREE.LineBasicMaterial(), g())).toBe('nonMesh')
    expect(drawFamily(new THREE.Sprite(), new THREE.SpriteMaterial(), g())).toBe('nonMesh')
    expect(drawFamily(null, std(), g())).toBe('nonMesh')
    const geo = g()
    expect(drawFamily(new THREE.SkinnedMesh(geo, std()), std(), geo)).toBe('skinned')
    expect(drawFamily(new THREE.InstancedMesh(geo, std(), 2), std(), geo)).toBe('instanced')
    expect(drawFamily(new THREE.BatchedMesh(2, 100, 100, std()), std(), geo)).toBe('batched')
  })

  it('takes a plain standard mesh as eligible', () => {
    const geo = g()
    const m = std()
    expect(drawFamily(new THREE.Mesh(geo, m), m, geo)).toBe('eligible')
  })

  it('names a hook on the object or the material', () => {
    const geo = g()
    const m = std()
    const before = new THREE.Mesh(geo, m)
    before.onBeforeRender = () => {}
    expect(drawFamily(before, m, geo)).toBe('meshHook')
    const after = new THREE.Mesh(geo, m)
    after.onAfterRender = () => {}
    expect(drawFamily(after, m, geo)).toBe('meshHook')
    const hooked = std()
    hooked.onBeforeRender = () => {}
    expect(drawFamily(new THREE.Mesh(geo, hooked), hooked, geo)).toBe('meshHook')
  })

  it('names shader and other material types', () => {
    const geo = g()
    for (const m of [new THREE.ShaderMaterial(), new THREE.RawShaderMaterial(), new THREE.MeshBasicMaterial(), new THREE.MeshLambertMaterial()]) {
      expect(drawFamily(new THREE.Mesh(geo, m), m, geo)).toBe('meshShader')
    }
  })

  it('names the other failures: physical, wireframe, morph, clipIntersection', () => {
    const geo = g()
    const phys = new THREE.MeshPhysicalMaterial()
    expect(drawFamily(new THREE.Mesh(geo, phys), phys, geo)).toBe('meshOther')
    const wire = std({ wireframe: true })
    expect(drawFamily(new THREE.Mesh(geo, wire), wire, geo)).toBe('meshOther')
    const clip = std({ clipIntersection: true })
    expect(drawFamily(new THREE.Mesh(geo, clip), clip, geo)).toBe('meshOther')
    const m = std()
    for (const attr of ['position', 'normal', 'color']) {
      const morph = g()
      morph.morphAttributes[attr] = [morph.getAttribute('position').clone()]
      expect(drawFamily(new THREE.Mesh(morph, m), m, morph)).toBe('meshOther')
    }
    const empty = g()
    empty.morphAttributes.position = []
    expect(drawFamily(new THREE.Mesh(empty, m), m, empty)).toBe('eligible')
  })
})

describe('installDrawFamilies', () => {
  afterEach(() => { delete window.__it3dPerfToggles })

  it('passes every draw through unchanged, knob off or on, and wraps once', () => {
    const calls: { self: unknown; args: unknown[] }[] = []
    const renderer = {
      renderBufferDirect(this: unknown, ...args: unknown[]) { calls.push({ self: this, args }); return 7 },
    } as unknown as THREE.WebGLRenderer
    installDrawFamilies(renderer)
    const wrapped = renderer.renderBufferDirect
    installDrawFamilies(renderer)
    expect(renderer.renderBufferDirect).toBe(wrapped)
    const geo = g()
    const m = std()
    const mesh = new THREE.Mesh(geo, m)
    const args = [null, null, geo, m, mesh, null] as unknown as Parameters<THREE.WebGLRenderer['renderBufferDirect']>
    expect(renderer.renderBufferDirect(...args) as unknown).toBe(7)
    window.__it3dPerfToggles = { drawFamilies: true }
    expect(renderer.renderBufferDirect(...args) as unknown).toBe(7)
    expect(calls).toHaveLength(2)
    for (const c of calls) {
      expect(c.self).toBe(renderer)
      expect(c.args).toEqual(args)
    }
  })
})
