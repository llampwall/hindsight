// @vitest-environment node
// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'

import { FreeFly } from './freeFly3d'

afterEach(() => vi.unstubAllGlobals())

// A worker has no HTMLInputElement, as here: the draw thread hears the page's keys on its own global.
it('flies on a thread without a page, by the keys passed on to it', () => {
  const thread = new EventTarget()
  vi.stubGlobal('window', thread)
  const errors: unknown[] = []
  const note = (e: unknown) => { errors.push(e) }
  process.on('uncaughtException', note)
  const fly = new FreeFly()
  const camera = new THREE.PerspectiveCamera()
  const target = new THREE.Vector3(0, 0, -8)
  const key = (type: string) => thread.dispatchEvent(Object.assign(new Event(type), { code: 'KeyW', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }))
  fly.step(camera, target, 1000)
  key('keydown')
  fly.step(camera, target, 1050)
  key('keyup')
  fly.step(camera, target, 1100)
  fly.dispose()
  process.off('uncaughtException', note)
  expect(camera.position.z).toBeCloseTo(-0.2)
  expect(target.z).toBeCloseTo(-8.2)
  expect(errors).toEqual([])
})
