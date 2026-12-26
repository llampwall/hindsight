// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * matchSelectModel.test.ts — the match select page's pure logic: the merge of the stored
 * and the recent lists (with a match present in both), the sort, the tab filters, the score
 * fallback, a row without its context fields, the rosters' team ordering, and every fetch
 * state label.
 */
import { describe, expect, it } from 'vitest'

import type { SavedMatch } from '../lib/api/saved'
import type { MatchSummary, RemoteMatch } from '../lib/api/standalone'
import {
  mapOf,
  remoteOfSaved,
  savedIdSet,
  savedSummaryOf,
  toggleSavedList,
  cleanMapName,
  eyebrowOf,
  fetchStateLabel,
  filterByTab,
  formatDuration,
  filterActive,
  filterByMapMode,
  filterChoices,
  filterLabel,
  formatPlayedAt,
  indexOfRow,
  localMatchIdSet,
  mergeMatchRows,
  playerTopMeta,
  playTimeOf,
  previewOf,
  openLine,
  formatPlayedAtTime,
  tabAfterKey,
  outcomeLabel,
  remoteAside,
  resultLabel,
  rostersOf,
  scoreLabel,
  storedAside,
  visibleTabs,
  withMissingRows,
  type MatchRow,
} from './matchSelectModel'

function stored(over: Partial<MatchSummary> = {}): MatchSummary {
  return {
    matchId: 'm1',
    mapName: 'Ascension',
    mapModule: 'ascension',
    build: 'test',
    durationMs: 480_000,
    players: null,
    importedAt: '2026-11-10T18:00:00Z',
    ...over,
  }
}

function remote(over: Partial<RemoteMatch> = {}): RemoteMatch {
  return { id: 'r1', map: 'Midtown', mode: 'SLC', time: '2026-11-11T12:00:00Z', ...over }
}

describe('mergeMatchRows', () => {
  it('lists the stored matches and keeps them when the recent list repeats one', () => {
    const a = stored({ matchId: 'a', startTime: '2026-11-01T00:00:00Z' })
    const b = stored({ matchId: 'b', startTime: '2026-11-02T00:00:00Z' })
    const recentSame = remote({ id: 'a', time: '2026-11-01T00:00:00Z' })
    const recentNew = remote({ id: 'r2', time: '2026-11-03T00:00:00Z' })
    const rows = mergeMatchRows([a, b], [recentSame, recentNew], localMatchIdSet([a, b]))
    expect(rows.map((r) => [r.kind, r.id])).toEqual([
      ['remote', 'r2'],
      ['stored', 'b'],
      ['stored', 'a'],
    ])
  })

  it('sorts by time played, newest first, and falls back to the import time', () => {
    const a = stored({ matchId: 'a', importedAt: '2026-11-01T00:00:00Z' })
    const b = stored({ matchId: 'b', startTime: '2026-11-03T00:00:00Z' })
    const c = stored({ matchId: 'c', startTime: '2026-11-02T00:00:00Z' })
    const r = remote({ id: 'r', time: '2026-11-04T00:00:00Z' })
    const rows = mergeMatchRows([c, a, b], [r], localMatchIdSet([a, b, c]))
    expect(rows.map((row) => row.id)).toEqual(['r', 'b', 'c', 'a'])
  })

  it('puts a large mixed list in the order a locale compare of the times gives', () => {
    // Start times to the second or to any part of it, many of them equal; imports with none; and
    // recent matches with a day alone or no time at all (those sort by their id).
    const second = (n: number) => new Date(Date.UTC(2022, 0, 1, 0, 0, n)).toISOString().slice(0, 19)
    const parts = ['Z', '.5Z', '.52Z', '.521Z', '.000Z']
    const local: MatchSummary[] = []
    const recent: RemoteMatch[] = []
    for (let i = 0; i < 2000; i++) {
      const n = (i * 7919) % 2000 // every number once, in no order
      const id = `${((n * 2654435761) % 2 ** 32).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
      if (n % 10 === 0) recent.push(remote({ id, time: n % 20 === 0 ? '' : second(n * 3600).slice(0, 10) }))
      else if (n % 7 === 0) local.push(stored({ matchId: id, importedAt: `${second(n >> 3)}Z` }))
      else local.push(stored({ matchId: id, startTime: second(n >> 3) + parts[n % parts.length] }))
    }
    const byLocale: MatchRow[] = [
      ...local.map((m) => ({ kind: 'stored' as const, id: m.matchId, match: m })),
      ...recent.map((m) => ({ kind: 'remote' as const, id: m.id, match: m })),
    ]
    byLocale.sort((a, b) => playTimeOf(b).localeCompare(playTimeOf(a)))
    expect(new Set(byLocale.map((row) => playTimeOf(row))).size).toBeLessThan(2000) // equal times took part
    expect(mergeMatchRows(local, recent, localMatchIdSet(local)).map((row) => row.id)).toEqual(byLocale.map((row) => row.id))
  })
})

describe('withMissingRows', () => {
  it('adds the rows the list does not hold after its own, in their order', () => {
    const rows = mergeMatchRows([stored({ matchId: 'a' })], [remote({ id: 'r' })], new Set(['a']))
    const favorites = filterByTab(rows, 'Favorites', [
      { matchId: 'gone', savedAt: '2026-12-03T00:00:00Z' },
      { matchId: 'a', savedAt: '2026-12-02T00:00:00Z' },
      { matchId: 'lost', savedAt: '2026-12-01T00:00:00Z' },
    ])
    expect(withMissingRows(rows, favorites).map((row) => row.id)).toEqual(['r', 'a', 'gone', 'lost'])
    expect(withMissingRows(rows, [])).toEqual(rows)
  })
})

describe('visibleTabs and tabAfterKey', () => {
  it('shows All, Stored and Saved, and Left/Right move between them without wrapping', () => {
    expect(visibleTabs()).toEqual(['All', 'Downloaded', 'Favorites'])
    expect(tabAfterKey('All', 'ArrowRight')).toBe('Downloaded')
    expect(tabAfterKey('Downloaded', 'ArrowRight')).toBe('Favorites')
    expect(tabAfterKey('Favorites', 'ArrowRight')).toBeNull()
    expect(tabAfterKey('Favorites', 'ArrowLeft')).toBe('Downloaded')
    expect(tabAfterKey('Downloaded', 'ArrowLeft')).toBe('All')
    expect(tabAfterKey('All', 'ArrowLeft')).toBeNull()
    expect(tabAfterKey('All', 'Enter')).toBeNull()
  })
})

describe('filterByTab', () => {
  const a = stored({ matchId: 'a', isRanked: true })
  const b = stored({ matchId: 'b' })
  const r = remote({ id: 'r' })
  const rows = [...mergeMatchRows([a, b], [r], localMatchIdSet([a, b]))]

  it('All keeps every row', () => {
    expect(filterByTab(rows, 'All').map((row) => row.id)).toEqual(['r', 'a', 'b'])
  })

  it('Stored keeps the stored rows only', () => {
    expect(filterByTab(rows, 'Downloaded').map((row) => row.id)).toEqual(['a', 'b'])
  })

  it('Saved lists the saved matches newest saved first, as their rows or from their summary', () => {
    const saved: SavedMatch[] = [
      { matchId: 'a', savedAt: '2026-12-01T00:00:00Z' },
      { matchId: 'gone', savedAt: '2026-12-03T00:00:00Z', map: 'Live Fire - Ranked', modeName: 'Slayer', modeCategory: 'Ranked', time: '2026-10-01T00:00:00Z' },
      { matchId: 'r', savedAt: '2026-12-02T00:00:00Z' },
    ]
    const out = filterByTab(rows, 'Favorites', saved)
    expect(out.map((row) => [row.kind, row.id])).toEqual([
      ['remote', 'gone'],
      ['remote', 'r'],
      ['stored', 'a'],
    ])
    // The row built from the summary takes part in the map and mode filter like any other.
    expect(mapOf(out[0])).toBe('Live Fire')
    expect(filterByMapMode(out, { map: 'Live Fire', mode: 'Ranked|Slayer' }).map((row) => row.id)).toEqual(['gone'])
    expect(filterByTab(rows, 'Favorites').length).toBe(0)
  })
})

describe('saved summary and toggle', () => {
  it('a stored row saves its map, mode, time and score', () => {
    const row = { kind: 'stored', id: 'a', match: stored({ matchId: 'a', mapName: 'Recharge', modeName: 'CTF', modeCategory: 'Ranked', startTime: '2026-11-01T00:00:00Z', scoreMine: 3, scoreTheirs: 1, outcome: 'win' }) } as const
    expect(savedSummaryOf(row)).toMatchObject({ map: 'Recharge', modeName: 'CTF', modeCategory: 'Ranked', time: '2026-11-01T00:00:00Z', score: '3 - 1', result: 'Victory' })
  })

  it('a not-stored row saves its listing and the score the service answered', () => {
    const row = { kind: 'remote', id: 'r', match: remote({ id: 'r', map: 'Aquarius', mode: 'Slayer' }) } as const
    const s = savedSummaryOf(row, { teamScores: [50, 47], outcomes: ['win', 'loss'], viewerTeam: 0 })
    expect(s).toMatchObject({ map: 'Aquarius', mode: 'Slayer', score: '50 - 47', result: 'Victory' })
    const back = remoteOfSaved({ matchId: 'r', savedAt: 'x', ...s })
    expect(back).toMatchObject({ id: 'r', map: 'Aquarius', mode: 'Slayer' })
  })

  it('toggles a match in and out of the list, newest saved first', () => {
    const now = new Date('2026-12-10T00:00:00Z')
    const one = toggleSavedList([], 'a', { map: 'Streets' }, now)
    expect(one).toEqual([{ matchId: 'a', savedAt: '2026-12-10T00:00:00.000Z', map: 'Streets' }])
    const two = toggleSavedList(one, 'b', {}, now)
    expect(two.map((s) => s.matchId)).toEqual(['b', 'a'])
    expect(savedIdSet(two)).toEqual(new Set(['a', 'b']))
    expect(toggleSavedList(two, 'a', {}, now).map((s) => s.matchId)).toEqual(['b'])
  })
})

describe('indexOfRow', () => {
  it('finds a row by id and falls back to the first row', () => {
    const rows = mergeMatchRows([stored({ matchId: 'a' })], [remote({ id: 'r' })], new Set(['a']))
    expect(indexOfRow(rows, 'r')).toBe(0)
    expect(indexOfRow(rows, 'a')).toBe(1)
    expect(indexOfRow(rows, null)).toBe(0)
    expect(indexOfRow(rows, 'missing')).toBe(0)
  })
})

describe('cleanMapName', () => {
  it('drops the trailing Ranked mark', () => {
    expect(cleanMapName('Ascension - Ranked')).toBe('Ascension')
    expect(cleanMapName('  Ascension - ranked')).toBe('  Ascension')
    expect(cleanMapName('Midtown')).toBe('Midtown')
  })
})

describe('scoreLabel', () => {
  it('prefers the signed-in player\'s score over the team scores', () => {
    expect(scoreLabel(stored({ scoreMine: 3, scoreTheirs: 1, teamScores: [9, 9] }))).toBe('3 - 1')
    expect(scoreLabel(stored({ teamScores: [9, 5] }))).toBe('9 - 5')
    expect(scoreLabel(stored({}))).toBeNull()
  })

  it('shows no score when one is negative, but a real 0 - 0', () => {
    expect(scoreLabel(stored({ teamScores: [-1, 0] }))).toBeNull()
    expect(scoreLabel(stored({ scoreMine: -1, scoreTheirs: 0 }))).toBeNull()
    expect(storedAside(stored({ teamScores: [-1, 0] }))).toBeNull()
    expect(scoreLabel(stored({ teamScores: [0, 0] }))).toBe('0 - 0')
  })
})

describe('eyebrowOf', () => {
  it('joins the playlist and the mode and drops the empty ones', () => {
    expect(eyebrowOf(stored({ playlistName: 'Slayer', modeName: 'Competitive' }))).toBe(
      'Slayer / Competitive',
    )
    expect(eyebrowOf(stored({ modeName: 'Custom' }))).toBe('Custom')
    expect(eyebrowOf(stored({}))).toBe('')
  })
})

describe('formatDuration and formatPlayedAt', () => {
  it('formats a duration as M:SS', () => {
    expect(formatDuration(0)).toBe('0:00')
    expect(formatDuration(90_000)).toBe('1:30')
    expect(formatDuration(600_000)).toBe('10:00')
  })

  it('formats an instant as a locale date, keeping an unparseable one raw', () => {
    expect(formatPlayedAt('not-a-date')).toBe('not-a-date')
    expect(formatPlayedAt('2026-11-10T18:00:00Z')).toMatch(/\d{4}/)
  })
})

describe('playerTopMeta', () => {
  it('prefers the stored summary mode and start time', () => {
    const meta = playerTopMeta(
      stored({ modeName: 'SLC', startTime: '2026-11-09T20:00:00Z' }),
      remote(),
    )
    expect(meta).toBe(`SLC · ${formatPlayedAt('2026-11-09T20:00:00Z')}`)
  })

  it('falls back to the remote row when the summary has no mode or start time', () => {
    const meta = playerTopMeta(stored({}), remote({ mode: 'SLC', time: '2026-11-11T12:00:00Z' }))
    expect(meta).toBe(`SLC · ${formatPlayedAt('2026-11-11T12:00:00Z')}`)
  })

  it('mixes: a stored mode with a remote time', () => {
    const meta = playerTopMeta(stored({ modeName: 'SLC' }), remote({ mode: 'FFA' }))
    expect(meta).toBe(`SLC · ${formatPlayedAt('2026-11-11T12:00:00Z')}`)
  })

  it('falls back to the import date when nothing else gives a time', () => {
    const meta = playerTopMeta(stored({}), null)
    expect(meta).toBe(`Imported ${formatPlayedAt('2026-11-10T18:00:00Z')}`)
  })

  it('is empty when nothing is known', () => {
    expect(playerTopMeta(null, null)).toBe('')
  })
})

describe('previewOf', () => {
  it('shows the mode and date, the final score and the rosters of a stored match', () => {
    const m = stored({
      scoreMine: 3,
      scoreTheirs: 1,
      outcome: 'win',
      startTime: '2026-11-09T20:00:00Z',
      modeName: 'SLC',
      mapImageUrl: '/static/maps/halo_infinite/1.png',
      players: [
        { name: 'Jordan', teamId: 0 },
        { name: 'A', teamId: 0 },
        { name: 'B', teamId: 1 },
        { name: 'C', teamId: 1 },
      ],
    })
    const p = previewOf({ kind: 'stored', id: 'm1', match: m }, 'Jordan')
    expect(p.title).toBe('Ascension')
    expect(p.eyebrow).toBe(`SLC · ${formatPlayedAt('2026-11-09T20:00:00Z')}`)
    expect(p.imageUrl).toBe('/static/maps/halo_infinite/1.png')
    expect(p.facts).toEqual([{ label: 'Final', value: '3 - 1 Victory' }])
    expect(p.rosters.map((r) => r.title)).toEqual(['Your team', 'Opponents'])
    expect(p.rosters[0].names).toEqual(['Jordan', 'A'])
    expect(p.rosters[1].names).toEqual(['B', 'C'])
  })

  it('reads a row without context fields', () => {
    const m = stored({ mapName: '', mapModule: '' })
    const p = previewOf({ kind: 'stored', id: 'm1', match: m }, null)
    expect(p.title).toBe('Unknown map')
    expect(p.eyebrow).toBe(formatPlayedAt('2026-11-10T18:00:00Z'))
    expect(p.imageUrl).toBeNull()
    expect(p.facts).toEqual([])
    expect(p.rosters).toEqual([])
  })

  it('reads a remote match without a score yet', () => {
    const p = previewOf({ kind: 'remote', id: 'r1', match: remote({ mode: 'SLC', time: '' }) }, 'Jordan')
    expect(p.title).toBe('Midtown')
    expect(p.eyebrow).toBe('SLC')
    expect(p.facts).toEqual([])
    expect(p.rosters).toEqual([])
  })
})

describe('openLine', () => {
  it('says what Open does and roughly how long', () => {
    expect(openLine(true, true, 'about 2 min')).toBe('Opens at once.')
    expect(openLine(true, false, 'about 2 min')).toMatch(/^Builds the map first \(about 2 min/)
    expect(openLine(false, true, 'about 2 min')).toMatch(/^Downloads the film first/)
    expect(openLine(false, false, 'about 8 min')).toBe('Downloads the film and builds the map first (about 8 min), then opens.')
  })
})

describe('formatPlayedAtTime', () => {
  it('adds the local time of day to the date', () => {
    const iso = '2026-12-09T05:42:00Z'
    const time = new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    expect(formatPlayedAtTime(iso)).toBe(`${formatPlayedAt(iso)} · ${time}`)
    expect(formatPlayedAtTime('soon')).toBe('soon')
  })
})
describe('rostersOf', () => {
  const players = [
    { name: 'Jordan', teamId: 1 },
    { name: 'A', teamId: 1 },
    { name: 'B', teamId: 0 },
    { name: 'C', teamId: 0 },
    { name: 'D', teamId: -1 },
  ]

  it('names Team 1 and Team 2 when the player is not in the match', () => {
    expect(rostersOf(stored({ players }), null).map((r) => r.title)).toEqual(['Team 1', 'Team 2'])
  })

  it('reads the player\'s team first and leaves out campless players', () => {
    const rosters = rostersOf(stored({ players }), 'Jordan')
    expect(rosters.map((r) => r.title)).toEqual(['Your team', 'Opponents'])
    expect(rosters[0].names).toEqual(['Jordan', 'A'])
    expect(rosters[1].names).toEqual(['B', 'C'])
  })
})

describe('storedAside', () => {
  it('gives the score and result, or nothing without a score', () => {
    expect(storedAside(stored({ scoreMine: 3, scoreTheirs: 1, outcome: 'win' }))).toEqual({
      score: '3 - 1',
      result: 'Victory',
    })
    expect(storedAside(stored({ teamScores: [9, 5] }))).toEqual({ score: '9 - 5', result: '' })
    expect(storedAside(stored({}))).toBeNull()
  })

  it('names a tie and a game the player did not finish, and nothing without an outcome', () => {
    expect(storedAside(stored({ scoreMine: 2, scoreTheirs: 2, outcome: 'tie' }))).toEqual({ score: '2 - 2', result: 'Tie' })
    expect(storedAside(stored({ scoreMine: 1, scoreTheirs: 3, outcome: 'dnf' }))).toEqual({
      score: '1 - 3',
      result: 'Did not finish',
    })
    expect(resultLabel(stored({ outcome: 'loss' }))).toBe('Defeat')
    expect(resultLabel(stored({}))).toBe('')
    expect(outcomeLabel('other')).toBe('')
  })
})

describe('fetchStateLabel', () => {
  it('labels every state of the queue', () => {
    expect(fetchStateLabel({ phase: 'idle' })).toBe('Fetch')
    expect(fetchStateLabel({ phase: 'queued', position: 1 })).toBe('Queued…')
    expect(fetchStateLabel({ phase: 'queued', position: 2 })).toBe('Queued (2)…')
    expect(fetchStateLabel({ phase: 'downloading', done: 3, total: 10 })).toBe('Downloading… 3/10')
    expect(fetchStateLabel({ phase: 'building' })).toBe('Building…')
    expect(fetchStateLabel({ phase: 'ready' })).toBe('Ready')
    expect(fetchStateLabel({ phase: 'blocked' })).toBe('Another fetch is already in progress…')
    expect(fetchStateLabel({ phase: 'failed', error: 'film not available' })).toBe(
      'This film is no longer available on the Halo service.',
    )
    expect(fetchStateLabel({ phase: 'failed', error: 'boom' })).toBe('The match could not be fetched. Try again.')
    expect(fetchStateLabel({ phase: 'failed', error: 'film: Halo service returned HTTP 429' })).toBe(
      'The Halo service is busy or not answering right now. Try again in a few minutes.',
    )
  })
})

describe('remoteAside', () => {
  it('reads the score from the listed player side, with the result', () => {
    const score = { teamScores: [0, 2] as [number, number], outcomes: ['loss', 'win'] as [string, string], viewerTeam: 1 }
    expect(remoteAside(score)).toEqual({ score: '2 - 0', result: 'Victory', win: true })
    expect(remoteAside({ ...score, viewerTeam: 0 })).toEqual({ score: '0 - 2', result: 'Defeat', win: false })
  })

  it('reads team 1 against team 2 without a mark when the player is not in the match', () => {
    const score = { teamScores: [50, 49] as [number, number], outcomes: ['win', 'loss'] as [string, string], viewerTeam: -1 }
    expect(remoteAside(score)).toEqual({ score: '50 - 49', result: '', win: false })
  })

  it('gives no score when a team score is negative, but a real 0 - 0', () => {
    const score = { teamScores: [-1, 0] as [number, number], outcomes: ['', ''] as [string, string], viewerTeam: -1 }
    expect(remoteAside(score)).toBeNull()
    expect(remoteAside({ ...score, viewerTeam: 0 })).toBeNull()
    const row = { kind: 'remote' as const, id: 'r', match: remote({ id: 'r' }) }
    expect(previewOf(row, null, score).facts).toEqual([])
    expect(remoteAside({ ...score, teamScores: [0, 0] })).toEqual({ score: '0 - 0', result: '', win: false })
  })

  it('puts the final score in a not-stored row preview once it has arrived', () => {
    const row = { kind: 'remote' as const, id: 'r', match: remote({ id: 'r' }) }
    expect(previewOf(row, null).facts).toEqual([])
    const score = { teamScores: [3, 2] as [number, number], outcomes: ['win', 'loss'] as [string, string], viewerTeam: 0 }
    expect(previewOf(row, null, score).facts).toEqual([{ label: 'Final', value: '3 - 2 Victory' }])
  })
})

describe('the map and mode filter', () => {
  const rows = mergeMatchRows(
    [stored({ matchId: 's', mapName: 'Origin - Ranked', modeName: 'CTF 3 Captures', modeCategory: 'Ranked', isRanked: true })],
    [
      remote({ id: 'r1', map: 'Origin', mode: 'CTF:BTB Heavies', modeName: 'CTF', modeCategory: 'BTB' }),
      remote({ id: 'r2', map: 'Streets - Ranked', mode: 'Ranked:Oddball', modeName: 'Oddball', modeCategory: 'Ranked' }),
      remote({ id: 'r3', map: 'Breaker', mode: 'Slayer:BTB Fiesta', modeName: 'Slayer', modeCategory: 'Fiesta' }),
    ],
    new Set(),
  )
  const any = { map: '', mode: '' }

  it('lists maps played ranked first, and modes by category with Ranked first', () => {
    const { maps, modes } = filterChoices(rows, any)
    expect(maps).toEqual([
      { title: 'Ranked', options: [{ value: 'Origin', label: 'Origin' }, { value: 'Streets', label: 'Streets' }] },
      { title: 'Other', options: [{ value: 'Breaker', label: 'Breaker' }] },
    ])
    expect(modes.map((g) => g.title)).toEqual(['Ranked', 'BTB', 'Fiesta'])
    expect(modes[0].options).toEqual([
      { value: 'Ranked|CTF 3 Captures', label: 'CTF 3 Captures' },
      { value: 'Ranked|Oddball', label: 'Oddball' },
    ])
  })

  it('keeps a selected choice no row holds', () => {
    const { maps, modes } = filterChoices(rows, { map: 'Live Fire', mode: 'Ranked|Strongholds' })
    expect(maps.find((g) => g.title === 'Other')?.options.map((o) => o.value)).toContain('Live Fire')
    expect(modes[0].options.map((o) => o.value)).toContain('Ranked|Strongholds')
  })

  it('keeps the rows on the map, ranked or casual, and in the mode of its category', () => {
    expect(filterByMapMode(rows, { map: 'Origin', mode: '' }).map((r) => r.id).sort()).toEqual(['r1', 's'])
    expect(filterByMapMode(rows, { map: 'Origin', mode: 'Ranked|CTF 3 Captures' }).map((r) => r.id)).toEqual(['s'])
    expect(filterByMapMode(rows, { map: '', mode: 'BTB|CTF' }).map((r) => r.id)).toEqual(['r1'])
    expect(filterByMapMode(rows, any)).toHaveLength(4)
    expect(filterActive(any)).toBe(false)
    expect(filterLabel({ map: 'Origin', mode: 'Ranked|CTF 3 Captures' })).toBe('Origin CTF 3 Captures')
  })

})