// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scoreTimelineOf, type ReplayScoreDocument } from '@/lib/replay/scoreTimeline'
import { roundTransitions } from './roundsLogic'

// The ledger's Go port of the round break (cmd/infinite-theater-3d/serve_ledger_rounds.go, kind
// "round", type "end") is pinned to this rule by a shared fixture: both sides must list its
// `transitions` from the same document fragment, so a change to either rule fails a test.
describe('roundTransitions on the shared ledger fixture', () => {
  it('lists the fixture breaks the Go ledger lists', () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../cmd/infinite-theater-3d/testdata/round_transitions.json'), 'utf8')) as {
      cases: { name: string; doc: ReplayScoreDocument; transitions: { endedIndex: number; frame: number }[] }[]
    }
    expect(fixture.cases.length).toBeGreaterThan(0)
    for (const c of fixture.cases) {
      const got = roundTransitions(scoreTimelineOf(c.doc))
      expect(got, c.name).toEqual(c.transitions.map(({ endedIndex, frame }) => ({ endedIndex, frame })))
    }
  })
})
