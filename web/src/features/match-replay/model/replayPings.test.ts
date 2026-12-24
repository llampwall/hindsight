// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { prepareCallouts } from './mapCallouts'
import {
  activePingMarkers,
  enemiesOf,
  locationNameOf,
  PING_MARKER_MS,
  PING_TEXT_ENEMIES,
  PING_TEXT_ENEMY,
  PING_TEXT_LOCATION,
  pingFeedText,
  pingsOf,
  readPingFeed,
  seenPings,
} from './replayPings'

// frameToMs reads frameIntervalMs; the rest of the document is not touched.
const doc = {
  frameIntervalMs: 100,
  roster: [
    { filmIndex: 0, xuid: 'a', seat: 0, presence: [] },
    { filmIndex: 3, xuid: 'b', seat: 3, presence: [] },
  ],
  pings: [
    { t: 20, event: true, pinger: 3, location: 7, text: 0x5752b16e, x: 1, y: 2, z: 3 }, // a location ping
    { t: 10, event: true, pinger: 0, enemy: true, kind: 2, location: 9, text: 0x34078605, x: 4, y: 5, z: 6 }, // "2 Enemies at"
    { t: 5, r5: 0 }, // a genre-120 request: not an event ping
    { t: 30, event: true, pinger: 6 }, // no seat for 6, no marker
  ],
} as unknown as ReplayDocumentReady

describe('pingsOf', () => {
  it('reads the event pings in time order, the pinger through the roster', () => {
    const p = pingsOf(doc)
    expect(p.map((x) => x.xuid)).toEqual(['a', 'b', null])
    expect(p[0]).toMatchObject({ pinger: 0, enemy: true, enemies: 2, location: 9, pos: [4, 5, 6] })
    expect(p[1]).toMatchObject({ enemy: false, enemies: 0, location: 7, pos: [1, 2, 3] })
    expect(p[2].pos).toBeNull()
    expect(p[0].ms).toBeLessThan(p[1].ms)
  })

  it('reads the line by its text id, in both document shapes', () => {
    expect(enemiesOf({ enemy: true, kind: 3, text: PING_TEXT_ENEMIES })).toBe(3) // "%i Enemies at"
    expect(enemiesOf({ enemy: true, text: PING_TEXT_ENEMY })).toBe(1) // "Enemy at", written since the fix
    expect(enemiesOf({ text: PING_TEXT_ENEMY })).toBe(1) // "Enemy at", stored with enemy false before it
    expect(enemiesOf({ text: PING_TEXT_LOCATION })).toBe(0)
    expect(enemiesOf({ text: 0x12345678 })).toBe(0)
  })

  it('reads a document without text ids by the old rule it stored', () => {
    expect(enemiesOf({ enemy: true, kind: 2 })).toBe(2) // enemy was the several-enemy line
    expect(enemiesOf({ enemy: true })).toBe(2)
    expect(enemiesOf({})).toBe(1) // enemy false there was the one-enemy line, never a location
  })

  it('answers nothing for a document without pings', () => {
    expect(pingsOf({ ...doc, pings: undefined } as unknown as ReplayDocumentReady)).toEqual([])
  })
})

describe('what the viewpoint sees', () => {
  const pings = pingsOf(doc)
  it('keeps the pings of its allies only', () => {
    expect(seenPings(pings, (x) => (x === 'a' ? true : x === 'b' ? false : null)).map((p) => p.xuid)).toEqual(['a'])
  })

  it('shows a marker from its instant for PING_MARKER_MS, and none without a position', () => {
    const at = pings[0].ms
    expect(activePingMarkers(pings, at - 1)).toHaveLength(0)
    expect(activePingMarkers(pings, at).map((a) => a.ping)).toEqual([pings[0]])
    expect(activePingMarkers(pings, at + PING_MARKER_MS)).toHaveLength(pings[1].ms + PING_MARKER_MS > at + PING_MARKER_MS ? 1 : 0)
    expect(activePingMarkers([pings[2]], pings[2].ms)).toHaveLength(0)
  })

  it('feeds the last lines within the window, fading in their last second', () => {
    const rows = readPingFeed(pings, pings[0].ms + 5500)
    expect(rows[0].ping).toBe(pings[0])
    expect(rows[0].opacity).toBeCloseTo(0.5)
    expect(readPingFeed(pings, pings[0].ms - 1)).toHaveLength(0)
  })
})

describe('the feed text', () => {
  it('names the location from the callouts', () => {
    const callouts = prepareCallouts({ version: 2, source: 'level', zones: [{ id: 9, en: 'Top Mid', polygon: [[0, 0], [1, 0], [1, 1]], zBottom: 0, zTop: 1 }] })
    expect(locationNameOf(callouts, 9)).toBe('Top Mid')
    expect(locationNameOf(callouts, 8)).toBeNull()
    expect(pingFeedText(1, 'Top Mid')).toEqual({ enemy: 'Enemy', rest: 'at Top Mid' })
    expect(pingFeedText(2, 'Top Mid')).toEqual({ enemy: '2 Enemies', rest: 'at Top Mid' })
    expect(pingFeedText(0, 'Top Mid')).toEqual({ enemy: null, rest: 'Top Mid' })
    expect(pingFeedText(1, null)).toEqual({ enemy: 'Enemy', rest: '' })
    expect(pingFeedText(3, null)).toEqual({ enemy: '3 Enemies', rest: '' })
    expect(pingFeedText(0, null)).toEqual({ enemy: null, rest: 'Ping' })
  })
})
