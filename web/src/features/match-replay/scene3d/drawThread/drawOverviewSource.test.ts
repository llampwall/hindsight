// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it, vi } from 'vitest'

import { drawOverviewSource } from './drawOverviewSource'

it('reads the map image once per version, and the players as they move', async () => {
  const scene = {
    frame: { overview: 3 } as never,
    call: vi.fn(async (method: string) => method === 'overviewImage' ? { version: 3 } : [{ xuid: 'a', x: 1, z: 2, heading: 0 }]),
  }
  const source = drawOverviewSource(scene as never)
  expect(source.overviewVersion).toBe(-1)
  expect(source.overviewPlayers()).toEqual([])
  await new Promise((r) => setTimeout(r))
  expect(source.overviewVersion).toBe(3)
  expect(source.overviewImage()).toEqual({ version: 3 })
  expect(source.overviewPlayers()).toHaveLength(1)
  expect(scene.call).toHaveBeenCalledTimes(2)
})
