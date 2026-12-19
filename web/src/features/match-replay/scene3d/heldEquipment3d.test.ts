// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import type { SpartanClip } from './clips3d'
import { clearLateCompiler, setLateCompiler } from './compileReady3d'
import { FP_SQUISH_DEFINE, FP_SQUISH_MARK } from './fpDepth3d'
import { activationPlaying, carriedFamilies, gadgetPose, HeldGadget, markerFor, parseHeldTables, placementOf, staysOnUseMarker, wornInstances } from './heldEquipment3d'

const doc = {
  body_markers: {
    equipment: [{ bone: 'b_pelvis', position: [-0.05, 0, -0.03], rotation: [0, 0, 0, 1] }],
    knockback_attach: [
      { bone: 'b_l_forearm_fixup', position: [0, 0, 0], rotation: [0, 0, 0, 1], region: '3f91af6a', permutation: '16a12dd4' },
      { bone: 'b_l_forearm_fixup', position: [1, 0, 0], rotation: [0, 0, 0, 1], region: '3f91af6a', permutation: '101f4ba9' },
    ],
    bad: [{ bone: '', position: [0, 0, 0], rotation: [0, 0, 0, 1] }, { bone: 'x', position: [0, 0], rotation: [0, 0, 0, 1] }],
  },
  held_equipment: {
    repulsor: { model: '7ca85adc', carried: 'equipment', use: 'knockback_attach' },
    wall: { model: '2974c233', carried: 'backpack' },
    empty: { model: '00000000' },
  },
  held_attach: { e7be9f5c: { p: [0, 0.0215, 0], q: [0, 0, 0.7071, 0.7071] }, BAD: { p: [0, 0, 0], q: [0, 0, 0, 1] } },
}

describe('parseHeldTables', () => {
  it('reads the markers and placements, dropping malformed entries', () => {
    const t = parseHeldTables(doc)!
    expect([...t.markers.keys()].sort()).toEqual(['equipment', 'knockback_attach'])
    expect(t.held.get('repulsor')).toEqual({ carried: 'equipment', use: 'knockback_attach' })
    expect(t.held.get('wall')).toEqual({ carried: 'backpack', use: '' })
    expect(t.held.has('empty')).toBe(false)
    expect([...t.attach.keys()]).toEqual(['e7be9f5c'])
  })

  it('is null for an older library', () => {
    expect(parseHeldTables({ pad_offsets: {} })).toBeNull()
    expect(parseHeldTables(null)).toBeNull()
  })
})

describe('placementOf', () => {
  it('prefers the index, then the inferred table', () => {
    const t = parseHeldTables(doc)
    expect(placementOf(t, 'repulsor')?.use).toBe('knockback_attach')
    expect(placementOf(t, 'thruster')?.carried).toBe('fx_back_lower')
    expect(placementOf(t, 'nothing')).toBeNull()
  })

  it('has no inferred grapple: it hangs where the index says (l_lower_arm, schema 62), never on the repulsor marker', () => {
    expect(placementOf(parseHeldTables(doc), 'grapple')).toBeNull()
    const t = parseHeldTables({ ...doc, held_equipment: { ...doc.held_equipment, grapple: { model: '273fe0eb', carried: 'l_lower_arm', use: 'l_lower_arm' } } })
    expect(placementOf(t, 'grapple')).toEqual({ carried: 'l_lower_arm', use: 'l_lower_arm' })
  })
})

describe('staysOnUseMarker', () => {
  it('is true only for a gadget carried where it is used', () => {
    expect(staysOnUseMarker({ carried: 'l_lower_arm', use: 'l_lower_arm' })).toBe(true)
    expect(staysOnUseMarker({ carried: 'equipment', use: 'knockback_attach' })).toBe(false)
    expect(staysOnUseMarker({ carried: 'backpack', use: '' })).toBe(false)
    expect(staysOnUseMarker({ carried: '', use: '' })).toBe(false)
    expect(staysOnUseMarker(null)).toBe(false)
  })
})

describe('activationPlaying', () => {
  const layer = (name: string, weight: number) => ({ clip: { name } as SpartanClip, time: 0, weight, loop: false })
  it('finds the family activation among the over layers, at any mode and class', () => {
    const mix = { over: [layer('combat:rifle:reload', 1), layer('combat:rifle:ability_camo', 0.5)], overCount: 2 }
    expect(activationPlaying(mix, 'ability_camo')).toBe(true)
    expect(activationPlaying({ over: [layer('any:any:ability_camo', 1)], overCount: 1 }, 'ability_camo')).toBe(true)
  })
  it('is false when the layer is faded out, past the count, another action, or unknown', () => {
    expect(activationPlaying({ over: [layer('combat:rifle:ability_camo', 0)], overCount: 1 }, 'ability_camo')).toBe(false)
    expect(activationPlaying({ over: [layer('combat:rifle:ability_camo', 1)], overCount: 0 }, 'ability_camo')).toBe(false)
    expect(activationPlaying({ over: [layer('combat:rifle:not_ability_camo', 1)], overCount: 1 }, 'ability_camo')).toBe(false)
    expect(activationPlaying({ over: [layer('combat:rifle:ability_camo', 1)], overCount: 1 }, undefined)).toBe(false)
    expect(activationPlaying(null, 'ability_camo')).toBe(false)
  })
})

describe('markerFor', () => {
  const t = parseHeldTables(doc)
  it('picks the instance of the permutation worn in its region', () => {
    expect(markerFor(t, 'knockback_attach', new Map([['3f91af6a', '101f4ba9']]))?.p.x).toBe(1)
  })
  it('falls back to the first instance without a match or an armor choice', () => {
    expect(markerFor(t, 'knockback_attach', new Map([['3f91af6a', 'ffffffff']]))?.p.x).toBe(0)
    expect(markerFor(t, 'knockback_attach', null)?.p.x).toBe(0)
  })
  it('is null for an unknown or empty name', () => {
    expect(markerFor(t, 'backpack', null)).toBeNull()
    expect(markerFor(t, '', null)).toBeNull()
  })
})

describe('wornInstances', () => {
  const at = (x: number, region = '', permutation = '') => ({ bone: 'b_spine3', p: new THREE.Vector3(x, 0, 0), q: new THREE.Quaternion(), region, permutation })
  // The thruster's d1b1ddf0: one instance per chest permutation, all in one region.
  const chest = [at(0, 'c0c0c0c0', '00000001'), at(1, 'c0c0c0c0', '00000002'), at(2, 'c0c0c0c0', '00000003')]
  it('keeps only the instance of the chest piece worn', () => {
    const w = wornInstances(chest, new Map([['c0c0c0c0', '00000002']]))
    expect(w.list.map((m) => m.p.x)).toEqual([1])
    expect(w.fallback).toBe(false)
  })
  it('falls back to the first bound instance, and says so, without the worn piece or an armor choice', () => {
    for (const armor of [new Map([['c0c0c0c0', 'ffffffff']]), null]) {
      const w = wornInstances(chest, armor)
      expect(w.list.map((m) => m.p.x)).toEqual([0])
      expect(w.fallback).toBe(true)
    }
  })
  it('keeps every unbound instance as it is (fx_leg x4)', () => {
    const legs = [at(0), at(1), at(2), at(3)]
    const w = wornInstances(legs, null)
    expect(w.list).toBe(legs)
    expect(w.fallback).toBe(false)
  })
  it('keeps unbound instances beside the worn bound one', () => {
    const w = wornInstances([at(9), ...chest], new Map([['c0c0c0c0', '00000003']]))
    expect(w.list.map((m) => m.p.x)).toEqual([9, 2])
  })
})

describe('gadgetPose', () => {
  const marker = { bone: 'b_l_grip', p: new THREE.Vector3(0.1, 0, 0), q: new THREE.Quaternion(), region: '', permutation: '' }
  it('lines the gadget attach marker up with the body marker', () => {
    // The camo gadget's attach marker: 0.02 up its model, turned a quarter about its model Y.
    const attach = { p: new THREE.Vector3(0, 0.02, 0), q: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2) }
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    gadgetPose(marker, attach, p, q)
    // The attach marker's frame, carried by the gadget's pose, is the body marker's frame.
    const at = attach.p.clone().applyQuaternion(q).add(p)
    expect(at.distanceTo(marker.p)).toBeLessThan(1e-6)
    expect(q.clone().multiply(attach.q).angleTo(marker.q)).toBeLessThan(1e-6)
  })
  it('puts the origin on the marker without an attach marker', () => {
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion(1, 0, 0, 0)
    gadgetPose(marker, null, p, q)
    expect(p.toArray()).toEqual([0.1, 0, 0])
    expect(q.angleTo(new THREE.Quaternion())).toBeLessThan(1e-6)
  })
})

describe('HeldGadget', () => {
  const model = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  const marker = markerFor(parseHeldTables(doc), 'equipment', null)!

  it('hangs a copy on the bone at the marker, with its own materials faded by camo', () => {
    const bone = new THREE.Object3D()
    const g = new HeldGadget()
    g.show(model, bone, marker, 1)
    const copy = g.object as THREE.Mesh
    expect(copy.parent).toBe(bone)
    expect(copy.position.x).toBeCloseTo(-0.05)
    expect(copy.material).not.toBe(model.material)
    expect((copy.material as THREE.Material).transparent).toBe(true)
    expect((model.material as THREE.Material).transparent).toBe(false)
    g.show(model, bone, marker, 0)
    expect((copy.material as THREE.Material).transparent).toBe(false)
    expect((copy.material as THREE.Material).opacity).toBe(1)
  })

  it('draws nothing without a bone, a marker or a model', () => {
    const g = new HeldGadget()
    g.show(model, new THREE.Object3D(), marker)
    g.show(model, null, marker)
    expect(g.object).toBeNull()
  })

  it('with camo in the match, links each new copy translucent once, leaving it opaque', () => {
    const seen: boolean[] = []
    const compiler = (object: THREE.Object3D) => {
      object.traverse((o) => { if (o instanceof THREE.Mesh) seen.push((o.material as THREE.Material).transparent) })
      return Promise.resolve()
    }
    setLateCompiler(compiler)
    try {
      const g = new HeldGadget(() => true)
      g.show(model, new THREE.Object3D(), marker, 0)
      g.show(model, new THREE.Object3D(), marker, 0) // the same model: no new copy, no new link
      expect(seen).toEqual([true])
      expect(((g.object as THREE.Mesh).material as THREE.Material).transparent).toBe(false)
      seen.length = 0
      new HeldGadget().show(model, new THREE.Object3D(), marker, 0)
      expect(seen).toEqual([])
    } finally { clearLateCompiler(compiler) }
  })

  it('squishes a copy hung in the first-person view before its link, and only there', () => {
    const squished: boolean[] = []
    const compiler = (object: THREE.Object3D) => {
      object.traverse((o) => { if (o instanceof THREE.Mesh) squished.push(FP_SQUISH_DEFINE in ((o.material as THREE.Material & { defines?: object }).defines ?? {})) })
      return Promise.resolve()
    }
    setLateCompiler(compiler)
    try {
      const rig = new THREE.Object3D()
      rig.userData[FP_SQUISH_MARK] = true
      const grip = new THREE.Object3D()
      rig.add(grip)
      const fp = new HeldGadget(() => true)
      fp.show(model, grip, marker, 0)
      expect(squished).toEqual([true])
      expect(fp.debug().squished).toBe(true)
      expect(fp.debug().firstPersonView).toBe(true)
      const tp = new HeldGadget()
      tp.show(model, new THREE.Object3D(), marker, 0)
      expect(tp.debug().squished).toBe(false)
      expect('defines' in (model.material as THREE.Material) && FP_SQUISH_DEFINE in ((model.material as THREE.Material & { defines?: object }).defines ?? {})).toBe(false)
    } finally { clearLateCompiler(compiler) }
  })
})

describe('carriedFamilies', () => {
  it('lists each carried family once, in first-seen order, skipping ranks without a family', () => {
    const d = {
      abilities: [{ r: 11 }, { r: 3 }, { r: 11 }, { r: 9 }],
      abilityLabels: { '3': { family: 'repulsor' }, '9': {}, '11': { family: 'translocator_beacon' } },
    }
    expect(carriedFamilies(d)).toEqual(['translocator_beacon', 'repulsor'])
    expect(carriedFamilies({})).toEqual([])
  })
})
