// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { Explosions3d } from './explosions3d'

/** The point cloud of a fresh Explosions3d under `parent` (the streaks are an InstancedMesh). */
function pointsOf(parent: THREE.Object3D): THREE.Points {
  const points = parent.children.find((c) => (c as THREE.Points).isPoints)
  expect(points).toBeDefined()
  return points as THREE.Points
}

describe('Explosions3d', () => {
  it('is shown at load, so the warm-up draws it and its program links there', () => {
    const scene = new THREE.Scene()
    const explosions = new Explosions3d(scene)
    expect(pointsOf(scene).visible).toBe(true)
    explosions.dispose()
  })

  it('the point cloud is out of the passes while the frame has no flashes', () => {
    const scene = new THREE.Scene()
    const explosions = new Explosions3d(scene)
    const points = pointsOf(scene)
    explosions.begin()
    explosions.end()
    expect(explosions.drawn()).toBe(0)
    expect(points.geometry.drawRange.count).toBe(0)
    expect(points.visible).toBe(false)
    explosions.dispose()
  })

  it('the point cloud is shown once the frame has flashes', () => {
    const scene = new THREE.Scene()
    const explosions = new Explosions3d(scene)
    const points = pointsOf(scene)
    explosions.begin()
    explosions.add(new THREE.Vector3(), 'fire', 0, 1, { core: new THREE.Color(1, 1, 1), tint: new THREE.Color(1, 0, 0) })
    explosions.end()
    expect(explosions.drawn()).toBeGreaterThan(0)
    expect(points.geometry.drawRange.count).toBe(explosions.drawn())
    expect(points.visible).toBe(true)
    explosions.dispose()
  })
})