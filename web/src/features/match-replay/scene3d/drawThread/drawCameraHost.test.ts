// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { testReplayDoc } from '../../test/testDoc'
import { drawCameraHost, projectDrawn } from './drawCameraHost'
import type { DrawnFrame } from './protocol'

/** A frame drawn from GAME (0, -10, 2) looking along +y, 90 deg tall, 16:9. */
function frameOf(): { frame: DrawnFrame; camera: THREE.PerspectiveCamera } {
  const camera = new THREE.PerspectiveCamera(90, 16 / 9, 0.1, 100)
  camera.position.set(0, 2, 10)
  camera.lookAt(0, 2, 0)
  camera.updateMatrixWorld(true)
  const m = new Float32Array(32)
  camera.matrixWorld.toArray(m, 0)
  camera.projectionMatrix.toArray(m, 16)
  return { camera, frame: { camera: m, target: [0, 2, 0], fov: 90, feetDrop: 0.1 } as unknown as DrawnFrame }
}

describe('projectDrawn', () => {
  it('puts a point where the scene\'s own projection does', () => {
    const { camera, frame } = frameOf()
    const out = projectDrawn(frame, [[0, 0, 2], [3, 1, 4], [0, -30, 2]], 1600, 900)
    expect(out.points[0]!.x).toBeCloseTo(800, 3)
    expect(out.points[0]!.y).toBeCloseTo(450, 3)
    const v = new THREE.Vector3(3, 4, -1).project(camera)
    expect(out.points[1]!.x).toBeCloseTo(((v.x + 1) / 2) * 1600, 2)
    expect(out.points[1]!.y).toBeCloseTo(((1 - v.y) / 2) * 900, 2)
    expect(out.points.map((p) => p.inFrustum)).toEqual([true, true, false])
    expect(out.aspect).toBeCloseTo(16 / 9, 5)
  })
})

describe('drawCameraHost', () => {
  it('answers the camera from the last frame in game coordinates, and sends orders on', () => {
    const { frame } = frameOf()
    const tell = vi.fn()
    const host = drawCameraHost({ frame, canvas: { clientWidth: 1600, clientHeight: 900 }, ask: vi.fn(), tell } as never, testReplayDoc({} as never))
    const { position, target, verticalFov } = host.capture()
    position.forEach((v, i) => expect(v).toBeCloseTo([0, -10, 2][i]!, 5))
    target.forEach((v, i) => expect(v).toBeCloseTo([0, 0, 2][i]!, 5))
    expect(verticalFov).toBe(90)
    host.setFreePose!([1, 2, 3], [4, 5, 6])
    expect(tell).toHaveBeenCalledWith('setFreePose', [1, 2, 3], [4, 5, 6])
    expect(host.setLens!(30)).toBe(30)
    expect(host.lens!()).toBe(30)
  })
})
