// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { cornerLayout } from '../model/weaponCornerState.fixture'
import { cornerWarmKeys, cornerWarmStates } from './weaponCornerWarm'

const layout = cornerLayout()

describe('the weapon corner warm-up', () => {
  it('names every weapon (held and stowed), every grenade and every equipment frame, and every digit', () => {
    const keys = cornerWarmKeys(layout, cornerWarmStates([2, 5, 7], [15]))
    for (const k of ['bc17adf1#2', 'bc17adf1#5', 'bc17adf1#7', 'e39747c8#5', 'a2dcd69e', 'a2dcd69e#1', 'a2dcd69e#2', 'a2dcd69e#3', 'c6b7ad41#15', 'b3bca237#9', '704476dd#13']) expect(keys, k).toContain(k)
  })

  it('makes as many states as the longest list, with no weapons still one', () => {
    expect(cornerWarmStates([2, 5, 7, 9, 11], [])).toHaveLength(5)
    expect(cornerWarmStates([], [])).toHaveLength(4)
  })
})
