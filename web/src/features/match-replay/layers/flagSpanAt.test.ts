// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayFlagCarryReady } from '../../../lib/replay/replayNormalize'
import { flagSpanAt } from './flagCarriesLayer'

const carry = {
  team: 1,
  spans: [
    { state: 'dropped', t0: 10, t1: 19, x: 1, y: 1 },
    { state: 'carried', t0: 20, t1: 30, x: 2, y: 2, xuid: 'A' },
  ],
} as unknown as ReplayFlagCarryReady

describe('flagSpanAt', () => {
  it('keeps a state until the next whole frame, so a flag never blinks out between two spans', () => {
    expect([19, 19.5, 19.99, 20, 30.5].map((f) => flagSpanAt(carry, f)?.state)).toEqual(['dropped', 'dropped', 'dropped', 'carried', 'carried'])
  })
  it('says nothing outside every span', () => {
    expect([9.99, 31].map((f) => flagSpanAt(carry, f))).toEqual([null, null])
  })
})
