// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { LedgerEvent } from '../features/match-replay/export/renderCoverage'
import { testReplayDoc } from '../features/match-replay/test/testDoc'
import { frameToMs } from '../lib/replay/replayLogic'
import { LEDGER_REFETCH_MS, useTimelineMarks } from './useTimelineMarks'

vi.mock('../features/match-replay/export/renderCoverage', () => ({
  fetchLedger: vi.fn(),
}))
import { fetchLedger } from '../features/match-replay/export/renderCoverage'

const A = { xuid: 'a', gamertag: 'Alpha' }
const B = { xuid: 'b', gamertag: 'Bravo' }
const ev = (id: string, kind: string, ms: number, more: Partial<LedgerEvent> = {}): LedgerEvent => ({ id, kind, frame: Math.round(ms / 33), ms, ...more })
const LEDGER: LedgerEvent[] = [
  ev('d1', 'detonation', 5000, { type: 'plasma', actor: A, pos: { x: 1, y: 2, z: 3, from: 'event' } }),
  ev('d2', 'detonation', 9000, { type: 'frag', actor: B }),
  ev('k1', 'kill', 7000, { weapon: 'hinf_br75', actor: A, target: B }),
  ev('b1', 'ballPickup', 11000, { actor: A }),
  ev('b2', 'ballPickup', 12000, { actor: B }),
  ev('b3', 'ballPickup', 13000, { actor: { slot: 7, gamertag: 'Bot' } }),
  ev('s1', 'score', 14000, { actor: { team: 0 } }),
  ev('n1', 'knockback', 15000, { actor: B, target: A }),
]

const kill = { xuid: 'a', victimXuid: 'b', victimGamertag: 'Bravo', replayMs: 7000, weaponLabel: 'BR75', medals: [] }
const medal = { ms: 7100, xuid: 'a', name: 'Ace' }

function hook(player: string | null = 'a') {
  return renderHook(() =>
    useTimelineMarks({
      matchId: 'm1',
      doc: testReplayDoc(),
      player,
      kills: [kill as never],
      medals: [medal],
      nameOfXuid: (xuid: string) => (xuid === 'a' ? 'Alpha' : 'Bravo'),
    }),
  )
}

beforeEach(() => {
  window.localStorage.clear()
  vi.mocked(fetchLedger).mockResolvedValue({ events: LEDGER, clock: { frameIntervalMs: 33 } })
})

describe('useTimelineMarks', () => {
  it('draws the player\'s kills and deaths by default, medals off', async () => {
    const { result } = hook()
    await act(async () => {})
    expect(result.current.playerOn).toEqual({ kill: true, death: true, medal: false })
    // No medal marks while medals are off; the kill from the feed is there.
    expect(result.current.events.map((e) => [e.kind, e.ms])).toEqual([['kill', 7000]])
    expect(window.localStorage.getItem('it3d.timelineMarks')).toBeNull()
  })

  it('remembers a change under it3d.timelineMarks, and a fresh hook reads it back', async () => {
    const { result } = hook()
    await act(async () => {})
    act(() => result.current.togglePlayer('medal'))
    expect(result.current.playerOn.medal).toBe(true)
    expect(result.current.events.map((e) => e.ms)).toEqual([7000, 7100])
    expect(JSON.parse(window.localStorage.getItem('it3d.timelineMarks')!)).toEqual({
      player: ['kill', 'death', 'medal'],
      ledger: {},
    })
    const again = hook()
    await act(async () => {})
    expect(again.result.current.playerOn.medal).toBe(true)
  })

  it('checks a ledger kind, draws its events, and narrows to one type', async () => {
    const { result } = hook()
    await act(async () => {})
    expect(result.current.groups.map((g) => g.kind)).toEqual(['kill', 'detonation', 'knockback', 'score', 'ballPickup'])
    act(() => result.current.toggleLedger('detonation'))
    expect(result.current.ledgerOn('detonation')).toBe(true)
    // The selected player's detonation joins his kill, in time order; the other player's does not.
    expect(result.current.events.map((e) => e.ms)).toEqual([5000, 7000])
    act(() => result.current.setLedgerType('detonation', 'frag'))
    expect(result.current.events.map((e) => e.ms)).toEqual([7000])
    expect(JSON.parse(window.localStorage.getItem('it3d.timelineMarks')!)).toEqual({
      player: ['kill', 'death'],
      ledger: { detonation: { type: 'frag' } },
    })
  })

  it('with a player selected, an objective kind draws his events only; with nobody, everyone\'s', async () => {
    window.localStorage.setItem('it3d.timelineMarks', JSON.stringify({ player: [], ledger: { ballPickup: { type: '' } } }))
    const one = hook('a')
    await act(async () => {})
    expect(one.result.current.events.map((e) => e.ms)).toEqual([11000])
    const all = hook(null)
    await act(async () => {})
    expect(all.result.current.events.map((e) => e.ms)).toEqual([11000, 12000, 13000])
  })

  it('counts each menu kind the way the bar draws it: the player\'s events plus the match\'s own', async () => {
    const count = (h: ReturnType<typeof hook>, kind: string) => h.result.current.groups.find((g) => g.kind === kind)?.choices[0].count
    const one = hook('a')
    await act(async () => {})
    expect(count(one, 'ballPickup')).toBe(1)
    expect(count(one, 'detonation')).toBe(1)
    expect(count(one, 'score')).toBe(1)
    const all = hook(null)
    await act(async () => {})
    expect(count(all, 'ballPickup')).toBe(3)
    expect(count(all, 'detonation')).toBe(2)
    expect(count(all, 'score')).toBe(1)
  })

  it('keeps the match\'s own events (no player in them) and counts a pushed player, not a kill\'s victim', async () => {
    window.localStorage.setItem('it3d.timelineMarks', JSON.stringify({ player: [], ledger: { score: { type: '' }, knockback: { type: '' }, kill: { type: '' } } }))
    const asA = hook('a')
    await act(async () => {})
    // A's own kill, the team's score tick, and the push A took.
    expect(asA.result.current.events.map((e) => e.ms)).toEqual([7000, 14000, 15000])
    const asB = hook('b')
    await act(async () => {})
    // B was the kill's victim (his side is the death kind): only the score tick and the push he made.
    expect(asB.result.current.events.map((e) => e.ms)).toEqual([14000, 15000])
  })

  it('ignores the old event finder\'s key entirely', async () => {
    window.localStorage.setItem('it3d.eventFinder', JSON.stringify({ choice: 'detonation/frag', player: 'a' }))
    const { result } = hook()
    await act(async () => {})
    expect(result.current.playerOn).toEqual({ kill: true, death: true, medal: false })
    expect(result.current.ledgerOn('detonation')).toBe(false)
    expect(result.current.events.map((e) => e.ms)).toEqual([7000])
  })

  it('drops a remembered kind the match does not hold', async () => {
    window.localStorage.setItem('it3d.timelineMarks', JSON.stringify({ player: ['kill'], ledger: { objective: { type: '' } } }))
    const { result } = hook()
    await act(async () => {})
    expect(result.current.playerOn).toEqual({ kill: true, death: false, medal: false })
    expect(result.current.ledgerOn('objective')).toBe(false)
    // Only the player's own checked kill draws; the remembered kind adds nothing.
    expect(result.current.events.map((e) => [e.kind, e.ms])).toEqual([['kill', 7000]])
  })
})

/** A hook on a document of `frames` frames; rerender with more frames to grow it like a live match. */
function liveHook(frames: number, matchId = 'm1') {
  return renderHook(
    (props: { matchId: string; frames: number }) =>
      useTimelineMarks({
        matchId: props.matchId,
        doc: testReplayDoc({ frameCount: props.frames }),
        player: 'a',
        kills: [kill as never],
        medals: [medal],
        nameOfXuid: (xuid: string) => (xuid === 'a' ? 'Alpha' : 'Bravo'),
      }),
    { initialProps: { matchId, frames } },
  )
}

/** A ledger server that answers after `ms`, and drops a request whose signal aborts. */
function slowServer(ms: number): AbortSignal[] {
  const signals: AbortSignal[] = []
  vi.mocked(fetchLedger).mockClear()
  vi.mocked(fetchLedger).mockImplementation((_matchId: string, _fromMs: number, _toMs: number, signal?: AbortSignal) => {
    if (signal) signals.push(signal)
    return new Promise<Awaited<ReturnType<typeof fetchLedger>>>((resolve, reject) => {
      const timer = setTimeout(() => resolve({ events: LEDGER, clock: { frameIntervalMs: 33 } }), ms)
      signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      })
    })
  })
  return signals
}

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('useTimelineMarks ledger fetch', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('a match growing every 100 ms with a 500 ms server fetches at most once per interval, never aborting, and fetches the newest length last', async () => {
    const signals = slowServer(500)
    const h = liveHook(100)
    let frames = 100
    for (let i = 0; i < 300; i++) {
      await tick(100)
      frames++
      h.rerender({ matchId: 'm1', frames })
    }
    expect(vi.mocked(fetchLedger).mock.calls.length).toBeLessThanOrEqual(4)
    expect(signals.some((s) => s.aborted)).toBe(false)
    expect(h.result.current.ledger).toHaveLength(LEDGER.length)
    // Once the gap has passed, the newest length is fetched.
    await tick(LEDGER_REFETCH_MS + 1000)
    const calls = vi.mocked(fetchLedger).mock.calls
    expect(calls[calls.length - 1][2]).toBe(frameToMs(frames, testReplayDoc({ frameCount: frames })))
    h.unmount()
  })

  it('a server slower than the growth interval still lands its answer', async () => {
    const signals = slowServer(2000)
    const h = liveHook(100)
    for (let i = 1; i <= 50; i++) {
      await tick(100)
      h.rerender({ matchId: 'm1', frames: 100 + i })
    }
    expect(vi.mocked(fetchLedger)).toHaveBeenCalledTimes(1)
    expect(signals[0].aborted).toBe(false)
    expect(h.result.current.ledger).toHaveLength(LEDGER.length)
    h.unmount()
  })

  it('a match change aborts the fetch in flight and fetches the new match at once', async () => {
    const signals = slowServer(500)
    const h = liveHook(100)
    await tick(100)
    h.rerender({ matchId: 'm2', frames: 100 })
    expect(signals[0].aborted).toBe(true)
    expect(vi.mocked(fetchLedger)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchLedger).mock.calls[1][0]).toBe('m2')
    h.unmount()
  })

  it('an unmount aborts the fetch in flight', async () => {
    const signals = slowServer(500)
    const h = liveHook(100)
    await tick(100)
    h.unmount()
    expect(signals[0].aborted).toBe(true)
  })

  it('a stored match (its length never moves) makes one fetch', async () => {
    slowServer(500)
    const h = liveHook(100)
    for (let i = 0; i < 30; i++) {
      await tick(1000)
      h.rerender({ matchId: 'm1', frames: 100 })
    }
    expect(vi.mocked(fetchLedger)).toHaveBeenCalledTimes(1)
    expect(h.result.current.ledger).toHaveLength(LEDGER.length)
    h.unmount()
  })

  it('a stored match\'s failed fetch is not asked again', async () => {
    vi.mocked(fetchLedger).mockClear()
    vi.mocked(fetchLedger).mockRejectedValueOnce(new Error('HTTP 500'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = liveHook(100)
    for (let i = 0; i < 60; i++) {
      await tick(1000)
      h.rerender({ matchId: 'm1', frames: 100 })
    }
    expect(vi.mocked(fetchLedger)).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    h.unmount()
  })

  it('a live match\'s failed fetch is asked again at the next growth, no sooner than the interval', async () => {
    vi.mocked(fetchLedger).mockClear()
    vi.mocked(fetchLedger).mockRejectedValueOnce(new Error('HTTP 500'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = liveHook(100)
    await tick(1000)
    h.rerender({ matchId: 'm1', frames: 101 })
    await tick(LEDGER_REFETCH_MS - 2000)
    expect(vi.mocked(fetchLedger)).toHaveBeenCalledTimes(1)
    await tick(2000)
    expect(vi.mocked(fetchLedger)).toHaveBeenCalledTimes(2)
    expect(h.result.current.ledger).toHaveLength(LEDGER.length)
    warn.mockRestore()
    h.unmount()
  })
})
