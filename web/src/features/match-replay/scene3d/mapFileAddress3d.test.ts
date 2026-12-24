// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api/client'
import { mapFileAddress } from './mapFileAddress3d'

afterEach(() => vi.restoreAllMocks())
const signal = new AbortController().signal

it("asks for the match's map file at its quality and takes the address the server gives", async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({ path: '/api/maps/m/mesh.glb?quality=high&v=1' })
  expect(await mapFileAddress('/api/matches/a/mesh.glb?quality=high', signal)).toBe('/api/maps/m/mesh.glb?quality=high&v=1')
  expect(get.mock.calls[0][0]).toBe('/api/matches/a/mesh/file?quality=high')
})

it("falls back to the match's own path when the server does not answer", async () => {
  vi.spyOn(api, 'get').mockRejectedValue(new Error('404'))
  expect(await mapFileAddress('/api/matches/a/mesh.glb', signal)).toBe('/api/matches/a/mesh.glb')
})
