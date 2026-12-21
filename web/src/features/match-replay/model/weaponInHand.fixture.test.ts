// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { ReplayDocument } from '@/lib/api/types'

import { testReplayDoc } from '../test/testDoc'
import { weaponInHand } from './weaponInHand'

// The ledger's Go port of the hand (cmd/infinite-theater-3d/serve_ledger_hand.go, the type of a
// `zoom` event) is pinned to this rule by a shared fixture: both sides must give its `expect` hand
// per (player, frame), so a change to either rule fails a test.
describe('weaponInHand on the shared ledger fixture', () => {
  it('gives the hand the Go ledger gives', () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../cmd/infinite-theater-3d/testdata/hand_rule.json'), 'utf8')) as {
      doc: Partial<ReplayDocument>
      expect: { name: string; slot: number; frame: number; id: string | null; weaponSlot?: number }[]
    }
    expect(fixture.expect.length).toBeGreaterThan(0)
    const doc = testReplayDoc(fixture.doc)
    for (const e of fixture.expect) {
      const got = weaponInHand(doc, e.slot, e.frame)
      expect(got, e.name).toEqual(e.id == null ? null : { id: e.id, weaponSlot: e.weaponSlot })
    }
  })
})
