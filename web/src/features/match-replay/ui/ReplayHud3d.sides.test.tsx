// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** ReplayHud3d.sides.test.tsx: the viewer's score bar and its flag icons follow the color mode. */
import { act, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { resetObserverStateForTests, setObserverTeams } from '../settings/observerColors'
import { testReplayDoc } from '../test/testDoc'
import { ReplayHud3d } from './ReplayHud3d'
import type { ScoreBar3d } from './ScoreBar3d'

type BarProps = Parameters<typeof ScoreBar3d>[0]
const shown = vi.hoisted(() => ({ last: null as unknown }))
// The bar paints on a canvas: here only what it is given is read.
vi.mock('./ScoreBar3d', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ScoreBar3d')>()),
  ScoreBar3d: (props: unknown) => { shown.last = props; return null },
}))

afterEach(() => resetObserverStateForTests())

const doc = testReplayDoc({
  roster: [
    { filmIndex: 0, xuid: 'A', name: 'Alpha', team: 0 },
    { filmIndex: 1, xuid: 'B', name: 'Bravo', team: 1 },
  ],
  scoreTimeline: {
    teams: [
      { teamId: 0, total: [{ t: 0, v: 2 }], rounds: [] },
      { teamId: 1, total: [{ t: 0, v: 1 }], rounds: [] },
    ],
    players: [],
  },
  flagCarries: [0, 1].map((team) => ({ team, spans: [{ t0: 0, t1: 100, state: 'home', xuid: null, x: 0, y: 0 }] })),
})

/** The team on the left of the bar, and the side of the flag drawn left of the clock. */
function leftOf(): { team: number | undefined; flag: string | undefined } {
  const p = shown.last as BarProps
  return { team: p.left?.teamId, flag: p.objectives?.find((o) => o.dx < 0)?.ownership }
}

it.each([
  { xuid: 'A', own: { team: 0, flag: 'friendly' }, observer: { team: 0, flag: 'friendly' } },
  { xuid: 'B', own: { team: 1, flag: 'friendly' }, observer: { team: 0, flag: 'enemy' } },
])('watching $xuid: own team left in friend and enemy colors, team 0 left in observer colors', ({ xuid, own, observer }) => {
  render(<ReplayHud3d doc={doc} xuid={xuid} frameRef={{ current: 10 }} locale="en" kills={[]} playWindow={null} timeLimitMs={null} hud="score" />)
  expect(leftOf()).toEqual(own)
  act(() => setObserverTeams(null, true))
  expect(leftOf()).toEqual(observer)
})
