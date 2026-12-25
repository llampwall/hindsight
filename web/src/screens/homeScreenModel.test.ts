// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * homeScreenModel.test.ts — the Home page's pure logic: the featured match, its facts,
 * the menu and the ticker.
 */
import { describe, expect, it } from 'vitest'

import type { MatchSummary } from '../lib/api/standalone'
import {
  cleanMapName,
  featuredFacts,
  featuredImageUrl,
  featuredMatch,
  formatPlayedAt,
  homeMenu,
  homeMode,
  matchPlayTime,
  playedLabel,
  resultLabel,
  scoreLabel,
  tickerItems,
  wantsMatchStorage,
} from './homeScreenModel'

function match(over: Partial<MatchSummary>): MatchSummary {
  return {
    matchId: 'm',
    mapName: 'Recharge',
    mapModule: 'recharge',
    build: 'b',
    durationMs: 600000,
    players: null,
    importedAt: '2026-11-01T12:00:00Z',
    ...over,
  }
}

describe('matchPlayTime', () => {
  it('prefers startTime', () => {
    expect(matchPlayTime(match({ startTime: '2026-11-10T09:00:00Z' }))).toBe('2026-11-10T09:00:00Z')
  })

  it('falls back to importedAt', () => {
    expect(matchPlayTime(match({}))).toBe('2026-11-01T12:00:00Z')
  })
})

describe('featuredMatch', () => {
  it('returns null for an empty list', () => {
    expect(featuredMatch([])).toBeNull()
  })

  it('picks the newest startTime', () => {
    const older = match({ matchId: 'a', startTime: '2026-11-01T09:00:00Z' })
    const newer = match({ matchId: 'b', startTime: '2026-11-05T09:00:00Z' })
    expect(featuredMatch([older, newer])?.matchId).toBe('b')
  })

  it('falls back to importedAt when a match has no startTime', () => {
    const dated = match({ matchId: 'a', importedAt: '2026-11-01T09:00:00Z' })
    const newerImport = match({ matchId: 'b', importedAt: '2026-11-09T09:00:00Z' })
    expect(featuredMatch([dated, newerImport])?.matchId).toBe('b')
  })
})

describe('cleanMapName', () => {
  it('strips a trailing " - Ranked"', () => {
    expect(cleanMapName(match({ mapName: 'Recharge - Ranked' }))).toBe('Recharge')
  })

  it('keeps a plain name', () => {
    expect(cleanMapName(match({ mapName: 'Recharge' }))).toBe('Recharge')
  })

  it('falls back to the module and then to a placeholder', () => {
    expect(cleanMapName(match({ mapName: '', mapModule: 'recharge' }))).toBe('recharge')
    expect(cleanMapName(match({ mapName: '', mapModule: '' }))).toBe('Unknown map')
  })
})

describe('scoreLabel', () => {
  it('uses scoreMine/scoreTheirs when present', () => {
    expect(scoreLabel(match({ scoreMine: 3, scoreTheirs: 1 }))).toBe('3 - 1')
  })

  it('falls back to teamScores', () => {
    expect(scoreLabel(match({ teamScores: [5, 2] }))).toBe('5 - 2')
  })

  it('stays empty when no score is known', () => {
    expect(scoreLabel(match({}))).toBe('')
  })

  it('shows no score when one is negative, but a real 0 - 0', () => {
    expect(scoreLabel(match({ teamScores: [-1, 0] }))).toBe('')
    expect(scoreLabel(match({ scoreMine: -1, scoreTheirs: 0, teamScores: [0, -1] }))).toBe('')
    expect(scoreLabel(match({ teamScores: [0, 0] }))).toBe('0 - 0')
    expect(scoreLabel(match({ scoreMine: 0, scoreTheirs: 0 }))).toBe('0 - 0')
  })
})

describe('resultLabel', () => {
  it('maps win and loss', () => {
    expect(resultLabel(match({ outcome: 'win' }))).toBe('Victory')
    expect(resultLabel(match({ outcome: 'loss' }))).toBe('Defeat')
  })

  it('is empty for any other outcome', () => {
    expect(resultLabel(match({ outcome: 'tie' }))).toBe('')
    expect(resultLabel(match({}))).toBe('')
  })
})

describe('formatPlayedAt', () => {
  it('formats a valid instant (not the raw string)', () => {
    const out = formatPlayedAt('2026-11-05T09:00:00Z')
    expect(out).not.toBe('2026-11-05T09:00:00Z')
    expect(out.length).toBeGreaterThan(0)
  })

  it('returns the raw string when it does not parse', () => {
    expect(formatPlayedAt('not-a-date')).toBe('not-a-date')
  })
})

describe('featuredFacts', () => {
  it('lists mode, final, result and played for a full match', () => {
    const facts = featuredFacts(
      match({
        modeName: 'Slayer',
        scoreMine: 3,
        scoreTheirs: 1,
        outcome: 'win',
        startTime: '2026-11-05T09:00:00Z',
      }),
    )
    expect(facts.mapName).toBe('Recharge')
    expect(facts.facts).toEqual([
      { label: 'Mode', value: 'Slayer' },
      { label: 'Final', value: '3 - 1' },
      { label: 'Result', value: 'Victory' },
      { label: 'Played', value: formatPlayedAt('2026-11-05T09:00:00Z') },
    ])
  })

  it('omits empty cells, and labels an import-only date "Imported"', () => {
    const facts = featuredFacts(match({}))
    expect(facts.facts).toEqual([
      { label: 'Imported', value: formatPlayedAt('2026-11-01T12:00:00Z') },
    ])
  })
})

describe('playedLabel', () => {
  it('is "Played" with a startTime and "Imported" without one', () => {
    expect(playedLabel(match({ startTime: '2026-11-05T09:00:00Z' }))).toBe('Played')
    expect(playedLabel(match({}))).toBe('Imported')
  })
})

describe('featuredImageUrl', () => {
  const imported = match({ matchId: 'imported', mapName: 'Bazaar', mapModule: '', importedAt: '2026-12-01T00:00:00Z' })

  it('uses the match\'s own picture', () => {
    const own = match({ matchId: 'a', mapImageUrl: '/static/maps/halo_infinite/own.jpg' })
    const other = match({ matchId: 'b', mapImageUrl: '/static/maps/halo_infinite/other.jpg', startTime: '2026-11-30T00:00:00Z' })
    expect(featuredImageUrl(own, [own, other])).toBe('/static/maps/halo_infinite/own.jpg')
  })

  it('borrows the newest same-named map\'s picture, case-insensitive and trimmed', () => {
    const older = match({ matchId: 'o', mapName: 'bazaar', mapImageUrl: '/old.jpg', startTime: '2026-11-01T00:00:00Z' })
    const newer = match({ matchId: 'n', mapName: '  BAZAAR - Ranked ', mapImageUrl: '/new.jpg', startTime: '2026-11-20T00:00:00Z' })
    const elsewhere = match({ matchId: 'x', mapName: 'Recharge', mapImageUrl: '/recharge.jpg', startTime: '2026-11-25T00:00:00Z' })
    expect(featuredImageUrl(imported, [older, imported, newer, elsewhere])).toBe('/new.jpg')
  })

  it('is null when no match on that map has a picture', () => {
    const noPic = match({ matchId: 'p', mapName: 'Bazaar' })
    const elsewhere = match({ matchId: 'x', mapName: 'Recharge', mapImageUrl: '/recharge.jpg' })
    expect(featuredImageUrl(imported, [imported, noPic, elsewhere])).toBeNull()
  })

  it('never borrows for a match with no map name', () => {
    const nameless = match({ matchId: 'z', mapName: '' })
    const other = match({ matchId: 'y', mapName: '', mapImageUrl: '/y.jpg' })
    expect(featuredImageUrl(nameless, [nameless, other])).toBeNull()
  })
})

describe('homeMenu', () => {
  it('is Watch plus Recent matches when signed in, then Match storage', () => {
    expect(homeMenu(true).map((m) => m.name)).toEqual(['Watch', 'Recent matches', 'Match storage'])
  })

  it('is Watch plus Sign in when signed out, and Sign in opens the plate directly', () => {
    expect(homeMenu(false).map((m) => m.name)).toEqual(['Watch', 'Sign in', 'Match storage'])
    expect(homeMenu(false).find((m) => m.name === 'Sign in')?.route).toBe('/matches?signin=1')
  })

  it('points the watch rows at the match select page', () => {
    expect(homeMenu(true).filter((m) => m.name !== 'Match storage').every((m) => m.route === '/matches')).toBe(true)
  })

  it('opens the Match storage panel on the home page', () => {
    const row = homeMenu(true).find((m) => m.name === 'Match storage')
    expect(row?.route).toBe('/?storage=1')
    expect(wantsMatchStorage('#' + row?.route)).toBe(true)
    expect(wantsMatchStorage('#/')).toBe(false)
    expect(wantsMatchStorage('#/matches?signin=1')).toBe(false)
  })

  it('offers no Sign in row on a read-only server', () => {
    expect(homeMenu(false, true).map((m) => m.name)).toEqual(['Watch'])
  })
})

describe('homeMode', () => {
  it('is a sign-in page signed out, the desk signed in or read-only, nothing while loading', () => {
    expect(homeMode('signed_out', false)).toBe('signin')
    expect(homeMode('pending', false)).toBe('signin')
    expect(homeMode('failed', false)).toBe('signin')
    expect(homeMode('signed_in', false)).toBe('desk')
    expect(homeMode('signed_out', true)).toBe('desk')
    expect(homeMode('loading', false)).toBe('loading')
  })
})

describe('tickerItems', () => {
  it('counts matches with the right plural', () => {
    expect(tickerItems(0, null, false)).toEqual(['0 matches downloaded'])
    expect(tickerItems(1, null, false)).toEqual(['1 match downloaded'])
    expect(tickerItems(3, null, false)).toEqual(['3 matches downloaded'])
  })

  it('adds the coatings notice when there is one and no setup control shows it', () => {
    expect(tickerItems(2, 'Coatings off: no Ekur export found', false)).toEqual([
      '2 matches downloaded',
      'Coatings off: no Ekur export found',
    ])
  })

  it('omits the coatings notice when the setup control shows it', () => {
    expect(tickerItems(2, 'Coatings off: no Ekur export found', true)).toEqual(['2 matches downloaded'])
  })
})
