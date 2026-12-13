// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import * as THREE from 'three'

import { exposureShare, LightVolumeMesh, type LightVolume, volumeMaterialKey, withColorOverride } from './lightVolume3d'
import { shieldExposure } from './shieldGenerator3d'

const volume = (extra: Partial<LightVolume>) => ({ ...extra }) as LightVolume

describe('exposureShare', () => {
  it('takes the tag share with manual exposure, all of the view exposure without', () => {
    // The pad cone (efge 48e03d70, 507d2751): manual exposure, a quarter of the view's.
    expect(exposureShare(volume({ manualExposure: true, exposureAmount: 0.25 }))).toBe(0.25)
    expect(exposureShare(volume({ manualExposure: false, exposureAmount: 0.25 }))).toBe(1)
    expect(exposureShare(volume({}))).toBe(1)
  })
  it('scales the color so the output pass ends at lerp(c, c * exposure, share)', () => {
    const view = 1.15
    expect(shieldExposure(0.25, view) * view).toBeCloseTo(1 + (view - 1) * 0.25)
    expect(shieldExposure(1, view)).toBe(1)
  })
})

describe('LightVolumeMesh materials', () => {
  const cone = (extra: Partial<LightVolume> = {}) =>
    volume({
      maxCount: 8,
      length: { constant: 2 },
      profileLength: { constant: 0.5 },
      profileDensity: { constant: 2 },
      profileThickness: { constant: 0.2 },
      profileColor: { from: [1, 1, 1], to: [1, 1, 1] },
      profileAlpha: { constant: 1 },
      profileIntensity: { constant: 1 },
      profileOffset: { constant: 0 },
      centerOffset: 1,
      volumeFalloff: 2,
      brightnessRatio: 1,
      farFade: [0, 1],
      additive: true,
      ...extra,
    })
  const origin = new THREE.Vector3()
  const axis = new THREE.Vector3(0, 1, 0)

  it('two meshes of the same state share one material', () => {
    const a = new LightVolumeMesh(cone(), origin, axis)
    const b = new LightVolumeMesh(cone(), origin, axis)
    expect(a.mesh.material).toBe(b.mesh.material)
    a.dispose()
    b.dispose()
  })
  it('a state that differs in any of its three inputs keeps its own material', () => {
    const base = new LightVolumeMesh(cone(), origin, axis)
    const falloff = new LightVolumeMesh(cone({ volumeFalloff: 3 }), origin, axis)
    const offset = new LightVolumeMesh(cone({ centerOffset: 0.5 }), origin, axis)
    const exposure = new LightVolumeMesh(cone({ manualExposure: true, exposureAmount: 0.25 }), origin, axis)
    expect(base.mesh.material).not.toBe(falloff.mesh.material)
    expect(base.mesh.material).not.toBe(offset.mesh.material)
    expect(base.mesh.material).not.toBe(exposure.mesh.material)
    expect(volumeMaterialKey(cone())).not.toBe(volumeMaterialKey(cone({ manualExposure: true, exposureAmount: 0.25 })))
    base.dispose()
    falloff.dispose()
    offset.dispose()
    exposure.dispose()
  })
  it('disposing one owner leaves the material the other still uses alive', () => {
    const a = new LightVolumeMesh(cone(), origin, axis)
    const b = new LightVolumeMesh(cone(), origin, axis)
    const material = a.mesh.material as THREE.ShaderMaterial
    let disposed = 0
    material.addEventListener('dispose', () => { disposed += 1 })
    a.dispose()
    expect(disposed).toBe(0)
    expect(b.mesh.material).toBe(material)
    b.dispose()
    expect(disposed).toBe(1)
  })
})

describe('withColorOverride', () => {
  const color = { constant: 0, from: [1, 1, 1] as [number, number, number], to: [0.5, 0.5, 0.5] as [number, number, number] }
  it('replaces the profile color with the slot its mode names (be3a4833: Color Override 1)', () => {
    const v = withColorOverride(volume({ colorOverrideMode: 1, profileColor: color }), [[0.2, 0.4, 0.8], null])
    expect(v.profileColor.from).toEqual([0.2, 0.4, 0.8])
    expect(v.profileColor.to).toEqual([0.2, 0.4, 0.8])
  })
  it('multiplies with tintInsteadOfReplace, and keeps the color without a given slot', () => {
    const v = withColorOverride(volume({ colorOverrideMode: 1, tintInsteadOfReplace: true, profileColor: color }), [[0.2, 0.4, 0.8], null])
    expect(v.profileColor.to).toEqual([0.1, 0.2, 0.4])
    const kept = volume({ colorOverrideMode: 2, profileColor: color })
    expect(withColorOverride(kept, [[0.2, 0.4, 0.8], null])).toBe(kept)
    expect(withColorOverride(volume({ profileColor: color }), [[0.2, 0.4, 0.8], null]).profileColor.from).toEqual([1, 1, 1])
  })
})