// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** ReplayHud3d.sides.test.tsx: the viewer's score bar and its flag icons follow the team color rule. */
import { render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { resetObserverStateForTests } from '../settings/observerColors'
import { usePublishTeamColors } from '../settings/teamColorRule'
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

/** What the match screen does: publish the color rule for the signed-in player's team. */
function Match({ xuid, ownTeam }: { xuid: string; ownTeam: number | null }) {
  usePublishTeamColors({ camps: [0, 1], ownTeam, freeCamera: false, allyTeam: xuid === 'A' ? 0 : 1 })
  return <ReplayHud3d doc={doc} xuid={xuid} frameRef={{ current: 10 }} locale="en" kills={[]} playWindow={null} timeLimitMs={null} hud="score" />
}

it.each([
  { match: 'his own match, he is Eagle', ownTeam: 0, left: 0 },
  { match: 'his own match, he is Cobra', ownTeam: 1, left: 1 },
  { match: "someone else's match", ownTeam: null, left: 0 },
])('$match: team $left stays on the left whoever is followed', ({ ownTeam, left }) => {
  const { rerender } = render(<Match xuid="A" ownTeam={ownTeam} />)
  expect(leftOf()).toEqual({ team: left, flag: left === 0 ? 'friendly' : 'enemy' })
  rerender(<Match xuid="B" ownTeam={ownTeam} />)
  expect(leftOf()).toEqual({ team: left, flag: left === 1 ? 'friendly' : 'enemy' })
})
