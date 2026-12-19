// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { verticalFovOf } from '../model/fovLogic'
import { nearFadeAt } from './effectDebug3d'
import { fadeDepthMultiplierOf, fadeDepthOfCamera, installParticleFadeDepth, PARTICLE_FADE_DEPTH } from './nearFadeDepth3d'
import { cameraOffsetOf, cameraOffsetShift, PARTICLE_VERTEX } from './particleDraw3d'
import type { IdleSystem } from './weaponIdleEffects3dModel'

describe('fadeDepthMultiplier', () => {
  it('is the drawn vertical angle (radians) / 0.86 (Library effect-placement-flags.md 7b)', () => {
    expect(fadeDepthMultiplierOf(verticalFovOf(78))).toBeCloseTo(0.996, 3)
    expect(fadeDepthMultiplierOf(verticalFovOf(108))).toBeCloseTo(1.463, 3)
    expect(fadeDepthMultiplierOf(verticalFovOf(120))).toBeCloseTo(1.670, 3)
    expect(fadeDepthOfCamera(new THREE.OrthographicCamera())).toBe(1)
  })

  it('gives the Library\'s predicted Frag 61b3e97b near fades at setting 108', () => {
    const k = fadeDepthMultiplierOf(verticalFovOf(108))
    // System 3, the fireball: cutoff 1, range 1.5, camera offset 0.
    const fire = (d: number) => nearFadeAt(d, { x: 1, y: 1.5 }, k)
    expect(fire(0.5)).toBe(0)
    expect(fire(0.7)).toBeCloseTo(0.016, 3)
    expect(fire(0.9)).toBeCloseTo(0.21, 2)
    expect(fire(1.70)).toBeLessThan(1)
    expect(fire(1.71)).toBe(1)
    // System 5, the smoke: cutoff 2, range 2.5, camera offset -0.5 (d is the distance plus the offset).
    const smoke = (d: number) => nearFadeAt(d - 0.5, { x: 2, y: 2.5 }, k)
    for (const d of [0.5, 0.7, 0.9]) expect(smoke(d)).toBe(0)
    expect(smoke(3.57)).toBeLessThan(1)
    expect(smoke(3.58)).toBe(1)
  })

  it('the vertex program scales the near fade depth by uFadeDepth, not the far fade', () => {
    expect(PARTICLE_VERTEX).toContain('clamp((depth * uFadeDepth - uNearFar.x) / uNearFar.y, 0.0, 1.0)')
    expect(PARTICLE_VERTEX).toContain('clamp((uNearFar.z - depth) / uNearFar.w, 0.0, 1.0)')
  })

  it('is set from each render\'s own camera, before the scene\'s earlier hook', () => {
    const scene = new THREE.Scene()
    let seen = 0
    scene.onBeforeRender = () => { seen = PARTICLE_FADE_DEPTH.value }
    installParticleFadeDepth(scene)
    const cam = new THREE.PerspectiveCamera(verticalFovOf(120))
    scene.onBeforeRender(null as never, scene, cam, null as never, null as never, null as never)
    expect(seen).toBeCloseTo(1.670, 3)
    scene.onBeforeRender(null as never, scene, new THREE.OrthographicCamera(), null as never, null as never, null as never)
    expect(PARTICLE_FADE_DEPTH.value).toBe(1)
  })

  it('shifts the Frag smoke by cameraOffset x the system size scale, not by the particle size (Library 7b)', () => {
    // 61b3e97b system 5 (libtool nearfade): camera offset -0.5, system +0x3c size scale 1; the
    // lead's reading: free camera 2.92 wu from the particle, setting 108.
    const offset = cameraOffsetOf({ cameraOffset: -0.5, sizeScale: 1 } as IdleSystem)
    expect(offset).toBe(-0.5)
    const center = new THREE.Vector3(0, 0, 0)
    const eye = new THREE.Vector3(0, 0, 2.92)
    const shifted = center.clone().add(cameraOffsetShift(center, eye, offset))
    expect(shifted.distanceTo(eye)).toBeCloseTo(2.42, 6)
    const k = fadeDepthMultiplierOf(verticalFovOf(108))
    expect(nearFadeAt(shifted.distanceTo(eye), { x: 2, y: 2.5 }, k)).toBeCloseTo(0.616, 3)
  })

  it('the fades read the view depth of the shifted center, not each vertex\'s own depth', () => {
    expect(PARTICLE_VERTEX).toContain('float depth = abs((viewMatrix * vec4(center + camShift, 1.0)).z);')
    expect(PARTICLE_VERTEX).not.toContain('float depth = gl_Position.w;')
  })
})