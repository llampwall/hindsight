// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** textureRelease3d.test.ts — a released texture leaves the GPU and closes its decoded picture. */
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { releaseTexture } from './textureRelease3d'

/** jsdom has no ImageBitmap: a stand-in with the one method the release calls. */
class FakeBitmap {
  readonly width = 4
  readonly height = 4
  close = vi.fn()
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('releaseTexture', () => {
  it('disposes the texture and closes the bitmap its picture is', () => {
    vi.stubGlobal('ImageBitmap', FakeBitmap)
    const bitmap = new FakeBitmap()
    const texture = new THREE.Texture(bitmap as unknown as ImageBitmap)
    const dispose = vi.spyOn(texture, 'dispose')
    releaseTexture(texture)
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it('only disposes a texture whose picture is not a bitmap', () => {
    vi.stubGlobal('ImageBitmap', FakeBitmap)
    const texture = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const dispose = vi.spyOn(texture, 'dispose')
    releaseTexture(texture)
    expect(dispose).toHaveBeenCalledTimes(1)
  })
})
