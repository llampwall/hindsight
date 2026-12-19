// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { holdsSampler, ProgramPlans, retainedEligible, type UniformEntry } from './retained3d'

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
  const clip = { value: null }
  const list = [e('map', SAMPLER_2D), e('uShared'), e('diffuse'), e('atlas', SAMPLER_2D), e('directionalLights'), e('clippingPlanes')]
  const mat = (diffuse: object) => ({ map: { value: null }, uShared: shared, diffuse, atlas: { value: null }, directionalLights: { value: [] }, clippingPlanes: clip })

  it('a material uploads its own entries, every sampler and the clip planes, in list order, never the shared or light entries', () => {
    const plans = new ProgramPlans()
    const a = {}, b = {}
    plans.join(prog, a, mat({ value: 1 }), list)
    plans.join(prog, b, mat({ value: 2 }), list)
    expect(plans.subset(prog, b, list).map((x) => x.id)).toEqual(['map', 'diffuse', 'atlas', 'clippingPlanes'])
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

  it('a rejoin with the same uniforms and a rebuilt list keeps the shared set', () => {
    const plans = new ProgramPlans()
    const a = {}, b = {}
    const ua = mat({ value: 1 })
    plans.join(prog, a, ua, list)
    plans.join(prog, b, mat({ value: 2 }), list)
    const rebuilt = [...list]
    plans.join(prog, a, ua, rebuilt)
    expect(plans.subset(prog, a, rebuilt).map((x) => x.id)).toEqual(['map', 'diffuse', 'atlas', 'clippingPlanes'])
  })

  it('a program with one material uploads only its samplers and clip planes after a switch back', () => {
    const plans = new ProgramPlans()
    const a = {}
    plans.join(prog, a, mat({ value: 1 }), list)
    expect(plans.subset(prog, a, list).map((x) => x.id)).toEqual(['map', 'atlas', 'clippingPlanes'])
    expect(plans.size(prog)).toBe(1)
  })
})

describe('retainedEligible', () => {
  const geo = new THREE.BoxGeometry()
  const m = () => new THREE.MeshStandardMaterial()
  it('takes standard meshes whatever their place in three order: transparent, depth, offset, stencil, clipped, ordered', () => {
    const mesh = new THREE.Mesh(geo, m())
    expect(retainedEligible(mesh, m(), geo)).toBeNull()
    const t = m(); t.transparent = true; t.depthWrite = false; t.polygonOffset = true; t.stencilWrite = true
    t.clippingPlanes = [new THREE.Plane()]
    expect(retainedEligible(mesh, t, geo)).toBeNull()
    const ordered = new THREE.Mesh(geo, m()); ordered.renderOrder = 2
    expect(retainedEligible(ordered, m(), geo)).toBeNull()
  })
  it('leaves other kinds, and anything with render hooks of its own', () => {
    const mesh = new THREE.Mesh(geo, m())
    expect(retainedEligible(new THREE.InstancedMesh(geo, m(), 2), m(), geo)).toBe('meshKind')
    expect(retainedEligible(mesh, new THREE.MeshPhysicalMaterial(), geo)).toBe('physical')
    expect(retainedEligible(mesh, new THREE.MeshBasicMaterial(), geo)).toBe('materialType')
    const w = m(); w.wireframe = true
    expect(retainedEligible(mesh, w, geo)).toBe('wireframe')
    const ci = m(); ci.clippingPlanes = [new THREE.Plane()]; ci.clipIntersection = true
    expect(retainedEligible(mesh, ci, geo)).toBe('clipIntersection')
    const hooked = new THREE.Mesh(geo, m()); hooked.onBeforeRender = () => {}
    expect(retainedEligible(hooked, m(), geo)).toBe('objectHook')
    const mh = m(); mh.onBeforeRender = () => {}
    expect(retainedEligible(mesh, mh, geo)).toBe('materialHook')
  })
})
