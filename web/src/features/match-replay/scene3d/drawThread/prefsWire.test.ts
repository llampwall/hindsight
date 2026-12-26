// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { PerfToggles } from '../perfToggles3d'

const OUTLINE = 'replay-3d-perf-outline'
const SMAA = 'replay-3d-perf-smaa'

/** A fresh module graph each test: the preference module and the knob cache as a new draw thread finds them. */
async function load() {
  vi.resetModules()
  const prefs = await import('../../settings/replayPreferences')
  const knobs = await import('../perfToggles3d')
  const wire = await import('./prefsWire')
  const read = () => knobs.currentPerfToggles({ ...knobs.PERF_TOGGLES_DEFAULT } as PerfToggles)
  return { prefs, wire, read }
}

beforeEach(() => localStorage.clear())

describe('the page end: every preference write is forwarded', () => {
  it('sends a set, a reset and the Halo settings, the way the drawer and the layers hook write', async () => {
    const { prefs, wire } = await load()
    const sent: unknown[] = []
    const stop = wire.forwardPreferences((p) => sent.push(p))
    // The drawer's switch (`usePersistedFlag`) and the layers hook (`layersHook` PREFS.write) both write through `persistPreference`.
    prefs.persistPreference(OUTLINE, 'false')
    prefs.resetPreference(OUTLINE)
    prefs.applyHaloDefaults(new Map([['replay-3d-sharpening', '40']]))
    stop()
    prefs.persistPreference(SMAA, 'false')
    expect(sent).toEqual([
      { stored: { [OUTLINE]: 'false' } },
      { stored: { [OUTLINE]: null } },
      { halo: { 'replay-3d-sharpening': '40' } },
    ])
  })
})

describe('the draw thread end: the scene knob follows the page', () => {
  it('a storage copy written alone leaves the cached knob as it was (the cause)', async () => {
    const { wire, read } = await load()
    wire.takeStoredPage(localStorage, { storage: { [OUTLINE]: 'true' } })
    expect(read().outline).toBe(true)
    localStorage.setItem(OUTLINE, 'false')
    expect(read().outline).toBe(true)
  })

  it('turns the outline off and on at once when the page writes it', async () => {
    const { wire, read } = await load()
    wire.takeStoredPage(localStorage, { storage: { [OUTLINE]: 'true', [SMAA]: 'true' } })
    expect(read().outline).toBe(true)
    wire.takeStoredPage(localStorage, { stored: { [OUTLINE]: 'false' } })
    expect(read().outline).toBe(false)
    expect(read().smaa).toBe(true)
    wire.takeStoredPage(localStorage, { stored: { [OUTLINE]: 'true' } })
    expect(read().outline).toBe(true)
    // A reset: back to the knob's default.
    wire.takeStoredPage(localStorage, { stored: { [SMAA]: 'false' } })
    wire.takeStoredPage(localStorage, { stored: { [SMAA]: null } })
    expect(read().smaa).toBe(true)
    expect(localStorage.getItem(SMAA)).toBeNull()
  })

  it('a later open copies the whole storage and tells the readers what changed, removed keys included', async () => {
    const { wire, read } = await load()
    wire.takeStoredPage(localStorage, { storage: { [OUTLINE]: 'false', other: 'x' } })
    expect(read().outline).toBe(false)
    wire.takeStoredPage(localStorage, { storage: { [SMAA]: 'false' } })
    expect(read().outline).toBe(true)
    expect(read().smaa).toBe(false)
    expect(localStorage.getItem('other')).toBeNull()
  })

  it("takes the player's Halo settings as the defaults of keys nobody stored", async () => {
    const { wire, read } = await load()
    wire.takeStoredPage(localStorage, { storage: {} })
    expect(read().outline).toBe(true)
    wire.takeStoredPage(localStorage, { halo: { [OUTLINE]: 'false' } })
    expect(read().outline).toBe(false)
  })
})

describe('the markers on the draw thread', () => {
  it('stand at the stored HUD Marker Opacity, follow each write and go back with a reset', async () => {
    const { wire } = await load()
    const { navpointOpacityFactor, NAVPOINT_OPACITY_DEFAULT, NAVPOINT_OPACITY_KEY } = await import('../../model/navpointOpacity')
    wire.takeStoredPage(localStorage, { storage: { [NAVPOINT_OPACITY_KEY]: '40' } })
    wire.followNavpointOpacity()
    expect(navpointOpacityFactor()).toBe(0.4)
    wire.takeStoredPage(localStorage, { stored: { [NAVPOINT_OPACITY_KEY]: '100' } })
    expect(navpointOpacityFactor()).toBe(1)
    wire.takeStoredPage(localStorage, { stored: { [NAVPOINT_OPACITY_KEY]: null } })
    expect(navpointOpacityFactor()).toBe(NAVPOINT_OPACITY_DEFAULT / 100)
  })
})
