// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { holdsSampler, itemOrder, ProgramPlans, retainedEligible, type UniformEntry } from './retained3d'

const SAMPLER_2D = 0x8b5e
const FLOAT_VEC3 = 0x8b51
const e = (id: string, type = FLOAT_VEC3): UniformEntry => ({ id, type })

describe('holdsSampler', () => {
  it('reads single entries, struct members and plain values', () => {
    expect(holdsSampler(e('map', SAMPLER_2D))).toBe(true)
    expect(holdsSampler(e('diffuse'))).toBe(false)
    expect(holdsSampler({ id: 'lights', seq: [e('color'), e('shadowMap', 0x8b62)] })).toBe(true)
    expect(holdsSampler({ id: 'lights', seq: [e('color')] })).toBe(false)
  })
})

describe('ProgramPlans', () => {
  const prog = {}
  const shared = { value: 1 }
  const list = [e('map', SAMPLER_2D), e('uShared'), e('diffuse'), e('atlas', SAMPLER_2D), e('directionalLights')]
  const mat = (diffuse: object) => ({ map: { value: null }, uShared: shared, diffuse, atlas: { value: null }, directionalLights: { value: [] } })

  it('a material uploads its own entries and every sampler, in list order, never the shared or light entries', () => {
    const plans = new ProgramPlans()
    const a = {}, b = {}
    plans.join(prog, a, mat({ value: 1 }), list)
    plans.join(prog, b, mat({ value: 2 }), list)
    expect(plans.subset(prog, b, list).map((x) => x.id)).toEqual(['map', 'diffuse', 'atlas'])
  })

  it('an entry stops being shared when a material joins with its own object', () => {
    const plans = new ProgramPlans()
    const a = {}, b = {}
    plans.join(prog, a, mat({ value: 1 }), list)
    plans.join(prog, b, mat({ value: 2 }), list)
    expect(plans.subset(prog, a, list).map((x) => x.id)).not.toContain('uShared')
    const c = {}
    plans.join(prog, c, { ...mat({ value: 3 }), uShared: { value: 1 } }, list)
    expect(plans.subset(prog, a, list).map((x) => x.id)).toContain('uShared')
  })

  it('an entry some materials lack is not shared', () => {
    const plans = new ProgramPlans()
    const a = {}, b = {}
    plans.join(prog, a, mat({ value: 1 }), list)
    plans.join(prog, b, mat({ value: 2 }), [...list, e('uExtra')])
    expect(plans.subset(prog, b, [...list, e('uExtra')]).map((x) => x.id)).toContain('uExtra')
  })

  it('a program with one material uploads only its samplers after a switch back', () => {
    const plans = new ProgramPlans()
    const a = {}
    plans.join(prog, a, mat({ value: 1 }), list)
    expect(plans.subset(prog, a, list).map((x) => x.id)).toEqual(['map', 'atlas'])
    expect(plans.size(prog)).toBe(1)
  })
})

describe('itemOrder', () => {
  it('sorts by program, then material, then z near first', () => {
    const items = [{ prog: 2, mat: 1, z: 0 }, { prog: 1, mat: 9, z: 5 }, { prog: 1, mat: 9, z: 2 }, { prog: 1, mat: 3, z: 9 }]
    expect(items.sort(itemOrder)).toEqual([{ prog: 1, mat: 3, z: 9 }, { prog: 1, mat: 9, z: 2 }, { prog: 1, mat: 9, z: 5 }, { prog: 2, mat: 1, z: 0 }])
  })
})

describe('retainedEligible', () => {
  const geo = new THREE.BoxGeometry()
  it('takes a plain opaque standard mesh', () => {
    expect(retainedEligible(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()), new THREE.MeshStandardMaterial(), geo)).toBeNull()
  })
  it('leaves what depends on its place in the opaque list, or on hooks the block skips', () => {
    const m = () => new THREE.MeshStandardMaterial()
    const mesh = new THREE.Mesh(geo, m())
    const dw = m(); dw.depthWrite = false
    expect(retainedEligible(mesh, dw, geo)).toBe('depth')
    const po = m(); po.polygonOffset = true
    expect(retainedEligible(mesh, po, geo)).toBe('polygonOffset')
    const ordered = new THREE.Mesh(geo, m()); ordered.renderOrder = 2
    expect(retainedEligible(ordered, m(), geo)).toBe('renderOrder')
    const hooked = new THREE.Mesh(geo, m()); hooked.onBeforeRender = () => {}
    expect(retainedEligible(hooked, m(), geo)).toBe('objectHook')
    const mh = m(); mh.onBeforeRender = () => {}
    expect(retainedEligible(mesh, mh, geo)).toBe('materialHook')
    const clip = m(); clip.clippingPlanes = [new THREE.Plane()]
    expect(retainedEligible(mesh, clip, geo)).toBeNull()
    clip.clipIntersection = true
    expect(retainedEligible(mesh, clip, geo)).toBe('clipIntersection')
    const writer = m(); writer.stencilWrite = true; writer.stencilFunc = THREE.AlwaysStencilFunc
    expect(retainedEligible(mesh, writer, geo)).toBeNull()
    const tester = m(); tester.stencilWrite = true; tester.stencilFunc = THREE.NotEqualStencilFunc
    expect(retainedEligible(mesh, tester, geo)).toBe('stencil')
    const t = m(); t.transparent = true
    expect(retainedEligible(mesh, t, geo)).toBe('transparent')
  })
})
