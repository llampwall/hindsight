// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * matchBitmaps.test.ts — the GLBs a match loads for itself (the first-person arm pieces, the pose
 * clips) close the bitmaps of their images when they are let go, as the session's map and libraries
 * do (`textureRelease3d`). GLTFLoader decodes a GLB's images into ImageBitmaps (counted here in jsdom,
 * `fakeImageBitmaps`); `Texture.dispose` alone left them open.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { installFakeImageBitmaps, texturedGltf, type BitmapCount } from '@/test/fakeImageBitmaps'

vi.mock('./meshFetch', async (original) => ({
  ...(await original<typeof import('./meshFetch')>()),
  fetchMesh: async () => texturedGltf(),
}))

import { ArmPieces3d } from './armPieces3d'
import { PoseClips } from './poseClips3d'

let count: BitmapCount
let restore: () => void

beforeAll(() => {
  ;({ count, restore } = installFakeImageBitmaps())
})

afterAll(() => {
  restore()
  vi.unstubAllGlobals()
})

/** Lets the promise reactions run (a release made in a `then`). */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('a match\'s own GLBs', () => {
  it('the arm pieces close their bitmaps when disposed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = count.made.length
    const pieces = new ArmPieces3d('/first-person/arms', new AbortController().signal)
    expect(await pieces.piece('a.glb')).not.toBeNull()
    expect(count.made.length).toBeGreaterThan(before)
    pieces.dispose()
    await settle()
    expect(count.open()).toBe(0)
  })

  it('a pose clip closes the bitmaps of the body its GLB carried', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = count.made.length
    // The served GLB: a body and no animation (the clip fails), its body released either way.
    vi.stubGlobal('fetch', async () => new Response(texturedGltf()))
    const clips = new PoseClips(() => '/pose.glb')
    await clips.load('stand')
    expect(count.made.length).toBeGreaterThan(before)
    expect(count.open()).toBe(0)
    clips.dispose()
  })
})
