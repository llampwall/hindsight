// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import {
  haloForward,
  lensAngleFade,
  lensOcclusionFactor,
  newVisibleHistory,
  occlusionReflectionDropped,
  occlusionTestCenter,
  occlusionTestPixels,
  occlusionTestRadius,
  reflectionRadiusFactor,
  smoothVisible,
  visibleFraction,
  type LensOcclusion,
} from './lensVisibility3d'

// The grenade dispenser's lenses c2f90227 / 37393001 (infinite-library coverage-lens.md): reflection
// 1, inner radius scale 0.1, min pixels 4, max pixels 100000, offset 0 toward the viewer.
const pad = (radius = 0.22, scale: [number, number] = [1, 1]): LensOcclusion => ({
  reflectionRadius: radius, innerRadius: 0.1, pixels: [4, 100000], offset: 0, direction: 0, reflectionIntensity: 1.5, reflectionScale: scale,
})

describe('lensAngleFade (the marker forward against the direction to the viewer)', () => {
  const falloff = THREE.MathUtils.degToRad(65)
  const cutoff = THREE.MathUtils.degToRad(80)
  const forward = new THREE.Vector3(1, 0, 0)
  it('is 1 along the marker axis and 0 past the cutoff, linear between', () => {
    expect(lensAngleFade(forward, new THREE.Vector3(1, 0, 0), falloff, cutoff)).toBe(1)
    expect(lensAngleFade(forward, new THREE.Vector3(0, 0, 1), falloff, cutoff)).toBe(0)
    const mid = THREE.MathUtils.degToRad(72.5)
    expect(lensAngleFade(forward, new THREE.Vector3(Math.cos(mid), Math.sin(mid), 0), falloff, cutoff)).toBeCloseTo(0.5)
  })
  it('is skipped when the cutoff is at or below 0.0001', () => {
    expect(lensAngleFade(forward, new THREE.Vector3(-1, 0, 0), 0, 0.0001)).toBe(1)
  })
})

describe('haloForward', () => {
  it('turns Halo forward (+X) by yaw about up and pitch toward up, in the view axes', () => {
    expect(haloForward(0, 0).x).toBeCloseTo(1)
    const v = haloForward(Math.PI / 2, 0)
    expect(v.z).toBeCloseTo(-1) // Halo +Y is three -Z
    expect(v.x).toBeCloseTo(0)
    expect(haloForward(0, Math.PI / 2).y).toBeCloseTo(1)
  })
})

describe('occlusionReflectionDropped (step 1)', () => {
  it('drops the flare when the occlusion reflection has no intensity after its fades, or no radius', () => {
    expect(occlusionReflectionDropped(pad(), 1)).toBe(false)
    expect(occlusionReflectionDropped(pad(), 0)).toBe(true)
    expect(occlusionReflectionDropped({ ...pad(), reflectionIntensity: 0 }, 1)).toBe(true)
    expect(occlusionReflectionDropped(pad(0), 1)).toBe(true)
  })
  it('never drops for a build that serves no intensity', () => {
    const { reflectionIntensity: _, ...old } = pad()
    expect(occlusionReflectionDropped(old, 1)).toBe(false)
    expect(occlusionReflectionDropped(null, 0)).toBe(false)
  })
})

describe('occlusionTestRadius (step 3)', () => {
  it('is radius x inner radius scale while its estimate is within the pixel bounds', () => {
    // est = 0.022 x 0.5 x (1080 + 1920) / 1 = 33 px: inside [4, 100000].
    expect(occlusionTestRadius(pad(), 1, 1920, 1080)).toBeCloseTo(0.022)
  })
  it('is raised to the min pixels and lowered to the max pixels, by the estimate', () => {
    // At w = 10 the estimate is 3.3 px: r x 4 / 3.3.
    expect(occlusionTestRadius(pad(), 10, 1920, 1080)).toBeCloseTo(0.022 * (4 / 3.3))
    const o = { ...pad(), pixels: [4, 10] as [number, number] }
    expect(occlusionTestRadius(o, 1, 1920, 1080)).toBeCloseTo(0.022 * (10 / 33))
  })
  it('pairs height with scale X and width with scale Y', () => {
    // est = 0.022 x 0.5 x (1080 x 2 + 1920 x 0) / 20 = 1.188 px: below 4, so r x 4 / 1.188.
    expect(occlusionTestRadius(pad(0.22, [2, 0]), 20, 1920, 1080)).toBeCloseTo(0.022 * (4 / 1.188))
  })
  it('is 0 without a box or at or behind the eye', () => {
    expect(occlusionTestRadius(null, 1, 1920, 1080)).toBe(0)
    expect(occlusionTestRadius(pad(), 0, 1920, 1080)).toBe(0)
  })
})

describe('occlusionTestPixels (step 5)', () => {
  it('is the rectangle (+-r sx, +-r sy) projected at view depth w', () => {
    // fov 90: 1080 / (2 x 1 x w) px per unit; r 0.1 at w 1: 0.2 x 0.2 x 540^2 = 11664 px.
    expect(occlusionTestPixels(pad(), 0.1, 1, 90, 1080)).toBe(11664)
    expect(occlusionTestPixels(pad(0.22, [1, 0.5]), 0.1, 1, 90, 1080)).toBe(5832)
  })
})

describe('occlusionTestCenter (step 2)', () => {
  const source = new THREE.Vector3(0, 0, 0)
  const eye = new THREE.Vector3(10, 0, 0)
  it('moves the source toward the viewer, along the marker forward, or not at all', () => {
    const out = new THREE.Vector3()
    expect(occlusionTestCenter({ ...pad(), offset: 2, direction: 0 }, source, eye, null, out).x).toBeCloseTo(2)
    expect(occlusionTestCenter({ ...pad(), offset: 2, direction: 1 }, source, eye, new THREE.Vector3(0, 1, 0), out).y).toBeCloseTo(2)
    expect(occlusionTestCenter({ ...pad(), offset: 2, direction: 2 }, source, eye, null, out).length()).toBe(0)
  })
})

describe('visibleFraction (step 7)', () => {
  it('raises a visible count of 1 to 9 to 10 and the tested count to at least 10, capped at 1', () => {
    expect(visibleFraction(0, 100)).toBe(0)
    expect(visibleFraction(1, 100)).toBe(0.1)
    expect(visibleFraction(9, 100)).toBe(0.1)
    expect(visibleFraction(50, 100)).toBe(0.5)
    expect(visibleFraction(3, 4)).toBe(1) // 10 / max(4, 10)
    expect(visibleFraction(200, 100)).toBe(1)
  })
})

describe('smoothVisible and lensOcclusionFactor (steps 8 to 10)', () => {
  it('averages the fraction with the previous two, seeding unset entries with it', () => {
    const h = newVisibleHistory()
    expect(smoothVisible(h, 1)).toBe(1)
    expect(smoothVisible(h, 0)).toBeCloseTo(2 / 3)
    expect(smoothVisible(h, 0)).toBeCloseTo(1 / 3)
    expect(smoothVisible(h, 0)).toBe(0)
  })
  it('draws only above 0.05, clamped to 1', () => {
    expect(lensOcclusionFactor(0.05)).toBe(0)
    expect(lensOcclusionFactor(0.06)).toBeCloseTo(0.06)
    expect(lensOcclusionFactor(1.5)).toBe(1)
  })
  it('scales a reflection flagged bit 2 by sat(0.5 + 0.5 v) only', () => {
    expect(reflectionRadiusFactor(0, 0.2)).toBe(1)
    expect(reflectionRadiusFactor(1 << 2, 0.2)).toBeCloseTo(0.6)
  })
})
