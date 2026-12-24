// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { SCORE_OBJECTIVE_PITCH, scoreBarObjectivesAt } from './scoreBarObjectives'

type Doc = Pick<ReplayDocumentReady, 'flagCarries' | 'zoneStates'>
const ofTeam = (t: number) => (t === 0 ? true : t === 1 ? false : null)

describe('scoreBarObjectivesAt', () => {
  it('puts each flag over its own side, with its state', () => {
    const doc = {
      flagCarries: [
        { team: 0, spans: [{ t0: 0, t1: 100, state: 'home', x: 0, y: 0, returnProgress: [] }] },
        { team: 1, spans: [{ t0: 0, t1: 100, state: 'carried', xuid: 'x', x: 0, y: 0, returnProgress: [] }] },
      ],
      zoneStates: [],
    } as unknown as Doc
    const out = scoreBarObjectivesAt(doc, 10, ofTeam)
    expect(out).toEqual([
      { kind: 'flag', glyph: 'flag', ownership: 'friendly', dx: -SCORE_OBJECTIVE_PITCH, flagState: 'home' },
      { kind: 'flag', glyph: 'flag', ownership: 'enemy', dx: SCORE_OBJECTIVE_PITCH, flagState: 'carried' },
    ])
    // Watched from team 1, the flags trade sides: the watched player's own stays on the left.
    const fromTeam1 = scoreBarObjectivesAt(doc, 10, (t) => t === 1)
    expect(fromTeam1.map((o) => [o.ownership, o.dx])).toEqual([['enemy', SCORE_OBJECTIVE_PITCH], ['friendly', -SCORE_OBJECTIVE_PITCH]])
  })

  it('orders the lettered zones A, B, C around the clock, colored by owner', () => {
    const doc = {
      flagCarries: [],
      zoneStates: [
        { zoneRef: 0, letterRank: 2, spans: [{ t0: 0, t1: 100, owner: 1 }], gauge: [], gaugeRamps: [] },
        { zoneRef: 1, letterRank: 0, spans: [{ t0: 0, t1: 100, owner: 0 }], gauge: [], gaugeRamps: [] },
        { zoneRef: 2, letterRank: 1, spans: [{ t0: 0, t1: 100 }], gauge: [], gaugeRamps: [] },
        // A hill has no letter: no icon.
        { zoneRef: 3, spans: [{ t0: 0, t1: 100, owner: 0 }], gauge: [], gaugeRamps: [] },
      ],
    } as unknown as Doc
    const out = scoreBarObjectivesAt(doc, 10, ofTeam)
    expect(out.map((o) => [o.glyph, o.ownership, o.dx])).toEqual([
      ['a', 'friendly', -SCORE_OBJECTIVE_PITCH],
      ['b', 'neutral', 0],
      ['c', 'enemy', SCORE_OBJECTIVE_PITCH],
    ])
    expect(scoreBarObjectivesAt(doc, 200, ofTeam)).toEqual([])
  })

  it('carries a zone capture meter fill and the pushing side', () => {
    const doc = {
      flagCarries: [],
      zoneStates: [
        { zoneRef: 0, letterRank: 1, spans: [{ t0: 0, t1: 100, owner: 0 }], gauge: [{ t: 5, v: 0.4 }], gaugeRamps: [{ t0: 5, t1: 20, capturingTeam: 1 }] },
      ],
    } as unknown as Doc
    const [b] = scoreBarObjectivesAt(doc, 10, ofTeam, 10)
    expect([b.ownership, b.progress, b.capturer]).toEqual(['friendly', 0.4, 'enemy'])
    const [rest] = scoreBarObjectivesAt(doc, 2, ofTeam, 10)
    expect(rest.progress).toBeNull()
  })
})
