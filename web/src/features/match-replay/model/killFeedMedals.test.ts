// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import type { MatchHighlightEvent } from '../../../lib/api/types'
import { collectMedalEvents, UNKNOWN_MEDAL_NAME } from './killFeedLogic'

// The guard for medals: every medal the film's highlight chunk holds reaches the feed
// (docs/EVENT-DROPS.md, W1). The facts are 9220185c's Stick at 413752 and a medal code the server's
// name table lacks.
describe('collectMedalEvents', () => {
  it('keeps every medal, named or not', () => {
    const events = [
      { event_type: 'medal', event_time_ms: 413752, actor_xuid: '2535000000001012', medal_name: 'Stick' },
      { event_type: 'medal', event_time_ms: 413752, actor_xuid: '2535000000001012' },
      { event_type: 'medal', event_time_ms: 415000, medal_name: 'Medal 50/250' },
      { event_type: 'kill', event_time_ms: 413751, actor_xuid: '2535000000001012' },
    ] as MatchHighlightEvent[]
    const medals = collectMedalEvents(events)
    expect(medals.map((m) => [m.tMs, m.xuid, m.name])).toEqual([
      [413752, '2535000000001012', 'Stick'],
      [413752, '2535000000001012', UNKNOWN_MEDAL_NAME],
      [415000, '', 'Medal 50/250'],
    ])
  })
})
