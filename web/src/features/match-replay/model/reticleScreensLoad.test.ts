// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureReticleScreens, parseReticleScreens, RETICLE_SCREENS_VERSION, reticleScreenOf, servedCornerLayout, setReticleScreens } from './reticleScreens'

const file = (version: number, key: string) => ({
  version,
  template: { nodes: [], binds: [], exprs: [], anims: [], states: [] },
  weapons: { [key]: { spec: { nodes: [], binds: [], exprs: [], anims: [], states: [] } } },
})

describe('ensureReticleScreens', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    setReticleScreens(null)
  })

  it('draws an older file meanwhile and fetches again until the rebuilt one arrives', async () => {
    vi.useFakeTimers()
    const answers = [file(RETICLE_SCREENS_VERSION - 1, 'old'), file(RETICLE_SCREENS_VERSION - 1, 'old'), file(RETICLE_SCREENS_VERSION, 'new')]
    const fetch = vi.fn(async () => ({ ok: true, json: async () => answers.shift() }))
    vi.stubGlobal('fetch', fetch)
    await ensureReticleScreens()
    expect(reticleScreenOf('old')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(reticleScreenOf('new')).toBeNull()
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(reticleScreenOf('new')).not.toBeNull()
    // Current: no more fetches.
    await vi.advanceTimersByTimeAsync(20000)
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})

describe('servedCornerLayout', () => {
  afterEach(() => setReticleScreens(null))

  const withLayout = (record: unknown) => parseReticleScreens({ ...file(RETICLE_SCREENS_VERSION, 'k'), layout: { ecab1ddc: record } })

  it('offers the weapon corner layout record of a file that carries one', () => {
    setReticleScreens(withLayout({
      warp: 'fe55f816', solver: 'abc',
      widgets: { '00000000000000a1': { name: 'rule', type: 'fui_textured_quad_widget', rect: [3101.5, 1915, 543.6, 16], anchor: [0, 0], opacity: 1 } },
      cases: { abilities: { g1e1: {}, g0e0: {} }, cradle: {}, icons: { '2': { active: [1, 2, 3, 4], away: [5, 6, 7, 8] } } },
    }))
    const l = servedCornerLayout()
    expect(l?.warp).toBe('fe55f816')
    expect(l?.solver).toBe('abc')
    expect(l?.widgets['00000000000000a1'].rect).toEqual([3101.5, 1915, 543.6, 16])
    expect(l?.cases.icons['2'].away).toEqual([5, 6, 7, 8])
  })

  it('offers none for a file without one, or a malformed one', () => {
    setReticleScreens(parseReticleScreens(file(RETICLE_SCREENS_VERSION, 'k')))
    expect(servedCornerLayout()).toBeNull()
    setReticleScreens(withLayout({ warp: 'fe55f816' }))
    expect(servedCornerLayout()).toBeNull()
  })
})
