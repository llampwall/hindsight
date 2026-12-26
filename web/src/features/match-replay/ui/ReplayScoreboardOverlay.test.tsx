// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ReplayScoreboardReading } from '../model/replayScoreboardLogic'
import { ReplayScoreboardOverlay, teamMmrLabel } from './ReplayScoreboardOverlay'

const player = (xuid: string) => ({ xuid, name: xuid, counters: { kills: 1, deaths: 2, assists: 0, score: 100 }, modeValue: null })

const reading = {
  ffa: false,
  teams: [
    { teamId: 0, side: 't0', score: 12, players: [player('A')] },
    { teamId: 1, side: 't1', score: 9, players: [player('B')] },
  ],
  players: [],
  hasAssists: false,
  hasScore: false,
  modeStat: null,
  modeStatLive: false,
} as unknown as ReplayScoreboardReading

describe('teamMmrLabel', () => {
  it('rounds the team MMR to a whole number, keyed by the side t{N}', () => {
    expect(teamMmrLabel({ '0': 1512.3, '1': 1498.7 }, 't0')).toBe('MMR 1512')
    expect(teamMmrLabel({ '0': 1512.3, '1': 1498.7 }, 't1')).toBe('MMR 1499')
  })

  it('is null when the map, the side or the team is missing, or the value is not finite', () => {
    expect(teamMmrLabel(undefined, 't0')).toBeNull()
    expect(teamMmrLabel(null, 't0')).toBeNull()
    expect(teamMmrLabel({ '0': 1500 }, null)).toBeNull()
    expect(teamMmrLabel({ '0': 1500 }, 't1')).toBeNull()
    expect(teamMmrLabel({ '0': Number.NaN }, 't0')).toBeNull()
  })
})

describe('ReplayScoreboardOverlay team MMR', () => {
  it('writes each team MMR in its team header', () => {
    const { getAllByTestId } = render(
      <ReplayScoreboardOverlay reading={reading} sheet={[]} followedXuid={null} teamMmrs={{ '0': 1512.3, '1': 1498.7 }} />,
    )
    expect(getAllByTestId('replay-scoreboard-mmr').map((el) => el.textContent)).toEqual(['MMR 1512', 'MMR 1499'])
  })

  it('draws no MMR when the context has none', () => {
    const { queryByTestId, getByTestId } = render(
      <ReplayScoreboardOverlay reading={reading} sheet={[]} followedXuid={null} />,
    )
    expect(getByTestId('replay-scoreboard')).toBeTruthy()
    expect(queryByTestId('replay-scoreboard-mmr')).toBeNull()
  })
})
