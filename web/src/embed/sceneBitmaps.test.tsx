// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sceneBitmaps.test.tsx — THE DECODED PICTURES OF A SCENE ALL CLOSE. The scene is mounted through
 * `mountScene` on a real map load (a small textured GLB, decoded by three's GLTFLoader into
 * ImageBitmaps, counted by `fakeImageBitmaps`), opened and closed twice, then `releaseSceneSession`:
 * the map's pictures stay open while the session keeps the map, and none is left open after the
 * release.
 */
import { act } from '@testing-library/react'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionAssetCache } from '@/features/match-replay/scene3d/sessionAssetCache3d'
import { installFakeImageBitmaps, texturedGltf, type BitmapCount } from '@/test/fakeImageBitmaps'
import { installFakeWebgl } from '@/test/fakeWebgl'
import { hostOf, serve, servedDocument, untilReady } from '@/test/sceneHarness'

import { mountScene, releaseSceneSession } from './index'

vi.mock('@/features/match-replay/scene3d/meshFetch', async (original) => ({
  ...(await original<typeof import('@/features/match-replay/scene3d/meshFetch')>()),
  fetchMesh: async () => texturedGltf(),
}))

let count: BitmapCount
const restores: (() => void)[] = []
let el: HTMLElement

beforeAll(() => {
  restores.push(installFakeWebgl())
  const bitmaps = installFakeImageBitmaps()
  count = bitmaps.count
  restores.push(bitmaps.restore)
})

afterAll(() => {
  for (const restore of restores.splice(0).reverse()) restore()
})

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // The map's own images are data URLs: answered by the real fetch, the server's routes by `serve`.
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', (url: RequestInfo | URL, init?: RequestInit) =>
    String(url instanceof Request ? url.url : url).startsWith('data:') ? realFetch(url, init) : serve(String(url)))
  sessionAssetCache.clear()
  el = document.createElement('div')
  Object.defineProperty(el, 'clientWidth', { value: 640 })
  Object.defineProperty(el, 'clientHeight', { value: 360 })
  document.body.appendChild(el)
})

async function openAndClose(): Promise<string | undefined> {
  const handle = mountScene(el, hostOf(servedDocument()))
  const load = await untilReady()
  act(() => handle.unmount())
  return load
}

describe('the pictures of a scene', () => {
  it('stay open with the session\'s map, and all close with the session', async () => {
    expect(await openAndClose()).toBe('ready')
    const afterFirst = count.made.length
    expect(afterFirst).toBeGreaterThan(0)
    expect(await openAndClose()).toBe('ready')
    // The second opening reuses the cached map: no picture decoded again.
    expect(count.made.length).toBe(afterFirst)
    releaseSceneSession()
    expect(count.open()).toBe(0)
  }, 30_000)
})
