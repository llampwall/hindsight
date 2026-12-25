// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { applySinglePass, sweepSinglePass } from './singlePass3d'

describe('sweepSinglePass', () => {
  it('draws transparent double-sided materials in one pass, and gives the two passes back when off', () => {
    const root = new THREE.Group()
    const both = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide })
    const front = new THREE.MeshBasicMaterial({ transparent: true })
    const opaque = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
    for (const m of [both, front, opaque]) root.add(new THREE.Mesh(new THREE.BufferGeometry(), m))
    const version = both.version
    expect(sweepSinglePass(root, true)).toBe(1)
    expect([both.forceSinglePass, front.forceSinglePass, opaque.forceSinglePass]).toEqual([true, false, false])
    // The flag is no program change: the material's version does not move.
    expect(both.version).toBe(version)
    sweepSinglePass(root, false)
    expect(both.forceSinglePass).toBe(false)
  })

  it('leaves a still root alone after a few sweeps, until the switch moves', () => {
    const map = new THREE.Group(), scene = new THREE.Group().add(map)
    const late = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide })
    map.add(new THREE.Mesh(new THREE.BufferGeometry(), late))
    for (let i = 0; i < 5; i++) expect(sweepSinglePass(scene, true, [map])).toBe(1)
    expect(sweepSinglePass(scene, true, [map])).toBe(0)
    expect(sweepSinglePass(scene, false, [map])).toBe(1)
    expect(late.forceSinglePass).toBe(false)
    sweepSinglePass(scene, true, [map])
  })
})

describe('applySinglePass', () => {
  it('gives a material made since the last sweep the switch that sweep applied, before a compile', () => {
    const made = () => new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide })
    const late = made()
    const root = new THREE.Group().add(new THREE.Mesh(new THREE.BufferGeometry(), late))
    sweepSinglePass(new THREE.Group(), true)
    applySinglePass(root)
    expect(late.forceSinglePass).toBe(true)
    const off = made()
    sweepSinglePass(new THREE.Group(), false)
    off.forceSinglePass = true
    applySinglePass(new THREE.Group().add(new THREE.Mesh(new THREE.BufferGeometry(), off)))
    expect(off.forceSinglePass).toBe(false)
    sweepSinglePass(new THREE.Group(), true)
  })
})
