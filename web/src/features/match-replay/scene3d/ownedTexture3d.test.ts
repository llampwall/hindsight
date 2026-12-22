// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'

import { buildReflectionCubes } from './gameReflections3d'
import { Lighting } from './lighting'
import { ownedTexture } from './ownedTexture3d'
import { disposeSessionPmrem, sessionBlankProbe, sessionPmrem } from './sessionPmrem3d'

afterEach(() => vi.restoreAllMocks())

/** Render targets handed out by a generator, and how many are still held (three frees one on its `dispose` event). */
function targets() {
  const live = new Set<THREE.WebGLRenderTarget>()
  const make = () => {
    const t = new THREE.WebGLRenderTarget(768, 1024)
    live.add(t)
    t.addEventListener('dispose', () => live.delete(t))
    return t
  }
  return { live, make }
}
const renderer = () => ({ shadowMap: {}, compile: () => new Set() }) as unknown as THREE.WebGLRenderer

it('frees the target once with its texture', () => {
  const t = new THREE.WebGLRenderTarget(4, 4)
  const freed = vi.fn()
  t.addEventListener('dispose', freed)
  const texture = ownedTexture(t)
  expect(texture).toBe(t.texture)
  texture.dispose()
  texture.dispose()
  expect(freed).toHaveBeenCalledTimes(1)
})

it("frees the level's own probes when their textures are disposed", () => {
  const r = renderer()
  const { live, make } = targets()
  vi.spyOn(sessionPmrem(r, 'reflections'), 'fromCubemap').mockImplementation(make)
  const out = buildReflectionCubes([new THREE.CubeTexture(), null], r)
  expect(live.size).toBe(1)
  for (const t of out) t?.dispose()
  expect(live.size).toBe(0)
})

it("frees the session's blank probe with the session", () => {
  const r = renderer()
  const { live, make } = targets()
  vi.spyOn(sessionPmrem(r, 'blank'), 'fromScene').mockImplementation(make)
  sessionBlankProbe(r)
  expect(live.size).toBe(1)
  disposeSessionPmrem(r)
  expect(live.size).toBe(0)
})

it('frees the captured probes at a recapture, after the scene let go of them, and at the end', () => {
  const r = renderer()
  const { live, make } = targets()
  vi.spyOn(sessionPmrem(r, 'capture'), 'fromCubemap').mockImplementation(make)
  vi.spyOn(sessionPmrem(r, 'blank'), 'fromScene').mockImplementation(() => new THREE.WebGLRenderTarget(1, 1))
  vi.spyOn(THREE.CubeCamera.prototype, 'update').mockImplementation(() => {})
  const scene = new THREE.Scene()
  const lighting = new Lighting(r, scene)
  const inner = lighting as unknown as { reflections: boolean; probes: THREE.Texture[] }
  inner.reflections = true
  const eyes = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(80, 1, 0), new THREE.Vector3(0, 1, 80)]
  const n = lighting.captureProbes(eyes, [])
  expect(n).toBeGreaterThan(0)
  expect(live.size).toBe(n)
  const held: boolean[] = []
  for (const t of inner.probes) t.addEventListener('dispose', () => held.push(scene.environment === t))
  lighting.recaptureProbes()
  expect(live.size).toBe(n)
  expect(held).toEqual(inner.probes.map(() => false))
  lighting.dispose()
  expect(live.size).toBe(0)
})