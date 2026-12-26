// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { useMatchReplayContext } from './useMatchReplayContext'

vi.mock('./useAuthState', () => ({ useAuthState: () => ({ phase: { phase: 'signed_in', gamertag: 'Alpha' } }) }))
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const CONTEXT = {
  header: { t0_ms: 20000, playable_duration_seconds: 30 }, scoreboard: [], highlight_events: [],
  media: { media_items: [] }, source_unavailable: false, regulation_seconds: 720,
}
const docOf = (frameCount: number, xuid = '123') =>
  ({ roster: [{ xuid, name: 'Alpha' }], tracks: [], killCauses: [], originMs: 0, frameCount, frameIntervalMs: 100 } as unknown as ReplayDocumentReady)

/** A context server that answers after `ms`, drops a request whose signal aborts, and counts what is in flight. */
function slowContextServer(ms: number) {
  const seen = { signals: [] as AbortSignal[], inFlight: 0, maxInFlight: 0 }
  vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((resolve, reject) => {
    const signal = init?.signal ?? undefined
    if (signal) seen.signals.push(signal)
    seen.inFlight++
    seen.maxInFlight = Math.max(seen.maxInFlight, seen.inFlight)
    const timer = setTimeout(() => { seen.inFlight--; resolve({ ok: true, json: async () => CONTEXT }) }, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      seen.inFlight--
      reject(new DOMException('Aborted', 'AbortError'))
    })
  })))
  return seen
}

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('a live match growing every 100 ms keeps one context request in flight and never aborts one', async () => {
  vi.useFakeTimers()
  const seen = slowContextServer(500)
  const { result, rerender, unmount } = renderHook((p: { doc: ReplayDocumentReady }) => useMatchReplayContext('abc', p.doc), { initialProps: { doc: docOf(1000) } })
  for (let i = 1; i <= 300; i++) {
    await tick(100)
    rerender({ doc: docOf(1000 + i) })
  }
  expect(seen.maxInFlight).toBe(1)
  expect(seen.signals.some((s) => s.aborted)).toBe(false)
  // One every 5 s at most, counted from each start: 0, 5, 10 ... 30 s.
  expect(seen.signals.length).toBeLessThanOrEqual(7)
  expect(result.current.timeLimitMs).toBe(720000)
  unmount()
})

it('a player change aborts the context request in flight', async () => {
  vi.useFakeTimers()
  const seen = slowContextServer(500)
  const { rerender, unmount } = renderHook((p: { doc: ReplayDocumentReady }) => useMatchReplayContext('abc', p.doc), { initialProps: { doc: docOf(1000) } })
  await tick(100)
  rerender({ doc: docOf(1000, '456') })
  expect(seen.signals[0].aborted).toBe(true)
  expect(seen.signals).toHaveLength(2)
  expect(seen.signals[1].aborted).toBe(false)
  unmount()
})

it('loads the selected player context and derives the replay window and time limit', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
    header: { t0_ms: 20000, playable_duration_seconds: 30 }, scoreboard: [], highlight_events: [],
    media: { media_items: [] }, source_unavailable: false, regulation_seconds: 720,
  }) })
  vi.stubGlobal('fetch', fetchMock)
  const doc = { roster: [{ xuid: '123', name: 'Alpha' }], tracks: [], killCauses: [], originMs: 0, frameCount: 1000, frameIntervalMs: 100 } as unknown as ReplayDocumentReady
  const { result } = renderHook(() => useMatchReplayContext('abc', doc))
  await waitFor(() => expect(result.current.timeLimitMs).toBe(720000))
  expect(fetchMock).toHaveBeenCalledWith('/api/matches/abc/context?xuid=123', expect.any(Object))
  expect(result.current.playWindow?.startMs).toBe(20000)
})
