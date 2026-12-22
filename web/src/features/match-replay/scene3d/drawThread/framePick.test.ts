// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { BODY_CENTER } from '../body3d'
import { playersOnPicture, playerUnder } from './framePick'

const W = 1920
const H = 1080

function frame(feet: [number, number, number][]) {
  const camera = new THREE.PerspectiveCamera(70, W / H, 0.02, 500)
  camera.position.set(3, 2, 9)
  camera.lookAt(0, 0.4, 0)
  camera.updateMatrixWorld(true)
  const m = new Float32Array(32)
  camera.matrixWorld.toArray(m, 0)
  camera.projectionMatrix.toArray(m, 16)
  return { camera, sent: { camera: m, feet: new Float32Array(feet.flat()), players: feet.map((_, i) => `p${i}`) } }
}

describe('framePick', () => {
  it('places a player where the camera that drew him projects him', () => {
    const { camera, sent } = frame([[1, 0, -2]])
    const p = playersOnPicture(sent, W, H)[0]!
    const v = new THREE.Vector3(1, BODY_CENTER, -2).project(camera)
    expect(p.x).toBeCloseTo((v.x * 0.5 + 0.5) * W, 1)
    expect(p.y).toBeCloseTo((0.5 - v.y * 0.5) * H, 1)
    expect(p.halfHeight).toBeGreaterThan(5)
  })

  it('leaves out a player behind the camera', () => {
    expect(playersOnPicture(frame([[6, 0, 25]]).sent, W, H)).toEqual([])
  })

  it('picks the nearest player whose body covers the point, and none beside them', () => {
    // The second stands on the line from the camera through the first, farther away.
    const { sent } = frame([[1, 0, 1], [-1, -0.45, -7]])
    const on = playersOnPicture(sent, W, H)
    const near = on.find((p) => p.xuid === 'p0')!
    expect(playerUnder(on, near.x, near.y)?.xuid).toBe('p0')
    expect(playerUnder(on, near.x + near.halfHeight * 4, near.y)?.xuid).not.toBe('p0')
    expect(playerUnder(on, 5, 5)).toBeNull()
  })
})
