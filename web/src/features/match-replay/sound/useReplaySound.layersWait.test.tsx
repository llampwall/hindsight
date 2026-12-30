// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useReplaySound.layersWait.test.tsx — THE TRACK WAITS FOR THE LAYERS MANIFEST, it does not drop.
 *
 * The other wiring tests (useReplaySound.test.tsx) flush the manifest before their first beat: the
 * window between the click and the manifest's answer is never ticked there. Here the manifest is
 * held open (`loadSoundLayersOnce` mocked to a promise the test resolves), a beat crosses an
 * ordinary unlayered sound inside that window, and only then does the manifest answer: the sound
 * must go out once, on the next beat, and no layered stem's bare file is ever asked for.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { NO_ALLEGIANCE } from '@/lib/replay/filmAllegiance'

import type { ReplayKill } from '../model/killFeedLogic'

import type { SoundLayer } from './layeredSound'
import { type FakeContext, flushAudio, installFakeAudio } from '../test/fakeAudio'
import { testReplayDoc } from '../test/testDoc'
import { useReplaySound, type ReplaySoundContext } from './useReplaySound'

// The layers manifest, held open until the test answers it.
const gate = vi.hoisted(() => {
  let answer: (m: Map<string, unknown>) => void = () => {}
  const promise = new Promise<Map<string, unknown>>((r) => { answer = r })
  return { promise, answer: (m: Map<string, unknown>) => answer(m) }
})
vi.mock('./layeredSound', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./layeredSound')>()),
  loadSoundLayersOnce: () => gate.promise,
}))

const NO_CONTEXT: ReplaySoundContext = { allegiance: NO_ALLEGIANCE, endMatch: null, locale: undefined, followed: null, medals: [] }
const BASE = '/static/sounds/halo_infinite/'

let ctx: FakeContext
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  const fake = installFakeAudio()
  ctx = fake.ctx
  fetchMock = fake.fetchMock
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A coil kill at 2,000 ms: its stem (`coil_fusion`) is unlayered, one bare file. */
function brKill(): ReplayKill {
  return {
    replayMs: 2_000, medals: [],
    tMs: 2_000, xuid: 'K', teamID: 0,
    weaponKey: '', weaponLabel: 'Fusion Coil', weaponImageUrl: '/a/killfeed-44.png', weaponTinted: false,
    assistState: '', assistGamertag: '', assistTeamID: null,
    killerDamagePct: null, assistDamagePct: null,
    victimXuid: 'V', victimGamertag: 'Victim',
  }
}

it('an unlayered sound due before the layers manifest answers goes out once after, and no layered stem bare file is asked for', async () => {
  const doc = testReplayDoc({
    frameIntervalMs: 100,
    tracks: [
      { slot: 1, team: -1, xuid: 'K', points: [{ t: 0, x: 0, y: 0 }, { t: 100, x: 10, y: 0 }], startFrame: 0, endFrame: 100 },
      { slot: 2, team: -1, xuid: 'V', points: [{ t: 0, x: 5, y: 5 }, { t: 20, x: 5, y: 4 }], startFrame: 0, endFrame: 20 },
    ],
  })
  const kills = [brKill()]
  const { result } = renderHook(() => useReplaySound(doc, kills, 1, NO_CONTEXT))

  // The click opens the player; the layers manifest is still out.
  act(() => result.current.toggle())
  await act(async () => { await flushAudio() })
  act(() => result.current.tick(1_900)) // the first beat reseeds, before the kill
  act(() => result.current.tick(2_050)) // the kill is due here, the manifest has not answered
  expect(ctx.sources).toHaveLength(0)

  // The manifest answers: this match's countdown tick (always kept in the window, an extra) is
  // layered in it, the BR is not.
  const countdown: SoundLayer = { urls: [`${BASE}countdown_take_01.ogg`], offsetMs: 0, gainDb: 0 }
  await act(async () => {
    gate.answer(new Map([['ui_countdown_tick', [countdown]]]))
    await flushAudio()
  })
  act(() => result.current.tick(2_100)) // the next beat reads the kill it waited on
  expect(ctx.sources).toHaveLength(1)
  act(() => result.current.tick(2_200)) // and never again
  expect(ctx.sources).toHaveLength(1)

  const fetched = fetchMock.mock.calls.map((c) => String(c[0]))
  expect(fetched).toContain(`${BASE}coil_fusion.ogg`)
  expect(fetched).toContain(`${BASE}countdown_take_01.ogg`)
  expect(fetched).not.toContain(`${BASE}ui_countdown_tick.ogg`)
  expect(fetched.filter((u) => u === `${BASE}coil_fusion.ogg`)).toHaveLength(1)
})
