// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * orbitControls3d.test.ts — the free camera's controls take their key listener off the document
 * even when the canvas has left it before they are disposed (React removes the view's elements
 * before it runs the effect cleanup that disposes the scene).
 */
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SceneOrbitControls } from './orbitControls3d'

afterEach(() => {
  vi.restoreAllMocks()
})

/** The `keydown` listeners added to the document minus those removed, while `run` runs. */
function documentKeyListeners(run: () => void): number {
  const add = vi.spyOn(document, 'addEventListener')
  const remove = vi.spyOn(document, 'removeEventListener')
  run()
  const count = (spy: typeof add) => spy.mock.calls.filter(([type]) => type === 'keydown').length
  return count(add) - count(remove)
}

describe('SceneOrbitControls', () => {
  it('leaves no key listener on the document when the canvas left the page before the dispose', () => {
    const host = document.createElement('div')
    const canvas = document.createElement('canvas')
    host.appendChild(canvas)
    document.body.appendChild(host)
    const left = documentKeyListeners(() => {
      const controls = new SceneOrbitControls(new THREE.PerspectiveCamera(), canvas)
      host.remove()
      controls.dispose()
    })
    expect(left).toBe(0)
  })

  it('leaves no key listener when disposed in the page, as three does', () => {
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    const left = documentKeyListeners(() => new SceneOrbitControls(new THREE.PerspectiveCamera(), canvas).dispose())
    canvas.remove()
    expect(left).toBe(0)
  })
})
