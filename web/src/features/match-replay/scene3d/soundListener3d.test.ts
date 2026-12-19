// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { listenerOfCamera } from './soundListener3d'
import { ScopeView3d } from './scopeView3d'
import { zoomedVerticalFovOf } from '../model/fovLogic'
import { emitterPlacementAt } from '../sound/ambienceBed'
import type { AmbienceEmitter, AmbienceFalloff } from '../sound/ambienceZones'

describe('listenerOfCamera', () => {
  it('translates three position (4, 9, -7) into map position (4, 7, 9) for a look toward -Z', () => {
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(4, 9, -7)
    cam.lookAt(4, 9, -8)
    expect(listenerOfCamera(cam)).toEqual({ x: 4, y: 7, z: 9, heading: 90 })
  })

  it('is the same listener, and gives an emitter the same placement, with the scope up (1.6x) as at the hip', () => {
    // Live (`Replay3DView`) and the export (`ReplayExportScene3d.listenerTrack`) both read the
    // camera through this; the scope (`ScopeView3d`) changes only its field of view.
    const cam = new THREE.PerspectiveCamera(70)
    cam.position.set(4, 9, -7)
    cam.lookAt(10, 9, -12)
    cam.updateMatrixWorld()
    const hip = listenerOfCamera(cam)
    new ScopeView3d(70).hold(cam, zoomedVerticalFovOf(70, 1.6, cam.aspect))
    expect(cam.fov).toBeLessThan(70)
    const zoomed = listenerOfCamera(cam)
    expect(zoomed).toEqual(hip)
    const e: AmbienceEmitter = { object: 0, loop: 'l', position: [7, 11, 9] }
    const f: AmbienceFalloff = { volume: [[0, 0, 4], [20, -1, 4]], lowPass: [[0, 0, 4], [20, 50, 4]] }
    const placed = emitterPlacementAt(e, f, zoomed, 2)
    expect(placed.gain).toBeGreaterThan(0)
    expect(placed.gain).toBeLessThan(1)
    expect(placed).toEqual(emitterPlacementAt(e, f, hip, 2))
  })

  it('gives heading 0 to a look toward +X', () => {
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(4, 9, -7)
    cam.lookAt(5, 9, -7)
    const l = listenerOfCamera(cam)
    expect(l.x).toBe(4)
    expect(l.y).toBe(7)
    expect(l.heading).toBeCloseTo(0)
  })
})
