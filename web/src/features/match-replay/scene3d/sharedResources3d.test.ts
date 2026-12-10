// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sharedResources3d.test.ts — the resources the scene's modules share leave no renderer behind.
 * A real three.js renderer (on a fake WebGL context, `fakeWebgl`) draws them, and so puts its own
 * `dispose` listener on them, as in the browser; `releaseSceneSession` must take those listeners off
 * and let the renderer be collected (`--expose-gc` turned on at run time).
 */
import * as THREE from 'three'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { releaseSceneSession } from '@/embed/index'
import { installFakeWebgl } from '@/test/fakeWebgl'
import { collected } from '@/test/sceneHarness'

import { addPickupOutline } from './itemOutline3d'
import { StandFigure } from './outlineStand3d'
import { getSessionRenderer } from './sessionRenderer3d'
import { heldSharedResources, sharedResource } from './sharedResources3d'

let restore: () => void
beforeAll(() => {
  restore = installFakeWebgl()
})
afterAll(() => restore())

type Listened = { _listeners?: Record<string, unknown[]> }
const disposeListeners = (resource: unknown) => (resource as Listened)._listeners?.dispose?.length ?? 0

/** Draws an outlined item and a stick figure with the session renderer; hands back the shared resources and a weak reference to the renderer. */
function drawShared(): { material: THREE.Material; sphere: THREE.BufferGeometry; renderer: WeakRef<object> } {
  const renderer = getSessionRenderer()
  const scene = new THREE.Scene()
  const item = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  addPickupOutline(item)
  const figure = new StandFigure()
  scene.add(item, figure.mesh)
  renderer.render(scene, new THREE.PerspectiveCamera())
  const hull = item.children[0] as THREE.Mesh
  return { material: hull.material as THREE.Material, sphere: figure.mesh.geometry, renderer: new WeakRef<object>(renderer) }
}

describe('the resources shared between scenes', () => {
  it('are made once and handed back until released, then made anew', () => {
    const make = vi.fn(() => ({ dispose: vi.fn() }))
    const get = sharedResource(make)
    const first = get()
    expect(get()).toBe(first)
    releaseSceneSession()
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(get()).not.toBe(first)
    expect(make).toHaveBeenCalledTimes(2)
    releaseSceneSession()
  })

  it('keep no listener of the released renderer, which is collected', async () => {
    const drawn = drawShared()
    // As in the browser: drawing them put the renderer's own listeners on them.
    expect(disposeListeners(drawn.material)).toBeGreaterThan(0)
    expect(disposeListeners(drawn.sphere)).toBeGreaterThan(0)
    releaseSceneSession()
    expect(disposeListeners(drawn.material)).toBe(0)
    expect(disposeListeners(drawn.sphere)).toBe(0)
    expect(heldSharedResources()).toBe(0)
    expect(await collected(drawn.renderer)).toBe(true)
  })
})
