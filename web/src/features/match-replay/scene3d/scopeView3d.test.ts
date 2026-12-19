// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scopeView3d.test.ts — THE CAMERA'S FIELD OF VIEW on the scene side: the base follows the
 * game's FOV setting, and the zoom multiplies from the current base, not the old one.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'

import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import type { ScopeTiming } from '../model/scopeLogic'
import { zoomedVerticalFovOf } from '../model/fovLogic'
import { ScopeView3d } from './scopeView3d'

/** The Bandit Evo's sight (west 9b219167): instant zoom here (no timing smoothing), hides the weapon, fov scale 0.72. */
const EVO: ScopeTiming = { inMs: 0, outMs: 0, levelMs: [0], hideWeapon: true, fovScale: 0.72 }
/** A smart link's sight (west 00365272): keeps the weapon, fov scale 0.72. */
const SMART_LINK: ScopeTiming = { inMs: 0, outMs: 0, levelMs: [0], fovScale: 0.72 }

/** A film where player "A" aims at notch 1 for their whole life. */
function docWithNotch(): ReplayDocumentReady {
  return {
    frameIntervalMs: 20,
    tracks: [
      {
        slot: 1,
        team: -1,
        xuid: 'A',
        startFrame: 0,
        endFrame: 1000,
        points: [{ t: 0, x: 0, y: 0, h: 0, s: 1 }],
      },
    ],
  } as ReplayDocumentReady
}

describe('ScopeView3d', () => {
  it("hides the arms and zooms with the Bandit Evo's sight", () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    const view = new ScopeView3d(55)
    expect(view.apply(camera, docWithNotch(), 'A', 6, [1.6], EVO, 55)).toBe(true)
    expect(camera.fov).toBeCloseTo(zoomedVerticalFovOf(55, 1.6, 16 / 9))
  })

  it('mounted follows the pose: true when the scope hides the arms, folded otherwise', () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    const view = new ScopeView3d(55)
    expect(view.mounted).toBe(false)
    expect(view.apply(camera, docWithNotch(), 'A', 6, [1.6], EVO, 55)).toBe(true)
    expect(view.mounted).toBe(true)
    view.reset(camera)
    expect(view.mounted).toBe(false)
  })

  it('a sight without the hide flag zooms without taking the weapon off, and narrows its field', () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    const view = new ScopeView3d(55)
    view.apply(camera, docWithNotch(), 'A', 6, [1.4], SMART_LINK, 55)
    expect(view.mounted).toBe(false)
    expect(view.weaponFov).toBeCloseTo(0.72)
    view.reset(camera)
    expect(view.weaponFov).toBe(1)
  })

  it('without the sight (index loading, or an index before the flag) nothing hides', () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    const view = new ScopeView3d(55)
    expect(view.apply(camera, docWithNotch(), 'A', 6, [1.6], null, 55)).toBe(false)
    expect(view.weaponFov).toBe(1)
  })

  it("setBaseFov makes the base follow the game's setting", () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    const view = new ScopeView3d(55)
    view.setBaseFov(camera, 67.5)
    expect(camera.fov).toBeCloseTo(67.5, 2)
    view.setBaseFov(camera, 75.5)
    expect(camera.fov).toBeCloseTo(75.5, 2)
  })

  it('hold poses a script field of view and folds the scope', () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    const view = new ScopeView3d(55)
    view.apply(camera, docWithNotch(), 'A', 6, [1.6], EVO, 55)
    expect(view.mounted).toBe(true)
    view.hold(camera, 40)
    expect(camera.fov).toBeCloseTo(40)
    expect(view.mounted).toBe(false)
  })

  it('reset restores the base field of view after a change', () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    const view = new ScopeView3d(55)
    view.setBaseFov(camera, 75.5)
    expect(camera.fov).toBeCloseTo(75.5, 2)
    view.reset(camera)
    expect(camera.fov).toBeCloseTo(75.5, 2)
  })

  it('the zoom multiplies from the current base', () => {
    const camera = new THREE.PerspectiveCamera(55, 16 / 9)
    const view = new ScopeView3d(55)
    view.setBaseFov(camera, 67.5)
    // The zoom is smoothed over six frames: by the sixth it's at full magnification.
    view.apply(camera, docWithNotch(), 'A', 6, [1.4], SMART_LINK, 67.5)
    expect(camera.fov).toBeLessThan(67.5)
    expect(camera.fov).toBeGreaterThan(55 / 2)
  })
})
