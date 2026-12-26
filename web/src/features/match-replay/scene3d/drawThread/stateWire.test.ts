// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it } from 'vitest'

import { publishAppState } from '../../../../lib/appState'
import { forwardState, momentOf, type PageMoment } from './stateWire'

let stop: () => void = () => {}
afterEach(() => {
  stop()
  delete window.__it3dState
})

describe('the match and its stage on the draw thread', () => {
  it('are sent when one of them changes, not at each step of the bar', () => {
    publishAppState({ route: 'match', matchId: 'm1', match: { stage: 'scene', fraction: 0.1, phase: 'warmup' } })
    const sent: PageMoment[] = []
    stop = forwardState((m) => sent.push(m))
    publishAppState({ match: { stage: 'scene', fraction: 0.6, phase: 'warmup' } })
    expect(sent).toEqual([])
    publishAppState({ match: { stage: 'countdown' } })
    publishAppState({ match: { stage: 'ready' } })
    publishAppState({ match: { stage: 'ready' } })
    expect(sent.map((m) => [m.matchId, m.match?.stage])).toEqual([['m1', 'countdown'], ['m1', 'ready']])
  })

  it('go with the match as it opens, without the bar', () => {
    publishAppState({ route: 'match', matchId: 'm2', match: { stage: 'scene', fraction: 0.4, phase: 'mounting' } })
    expect(momentOf(window.__it3dState)).toMatchObject({ route: 'match', matchId: 'm2', match: { stage: 'scene' } })
    expect(momentOf(window.__it3dState)!.match).not.toHaveProperty('fraction')
    expect(momentOf(undefined)).toBeUndefined()
  })

  it('are no longer sent after the stop', () => {
    publishAppState({ route: 'match', matchId: 'm3', match: { stage: 'countdown' } })
    const sent: PageMoment[] = []
    forwardState((m) => sent.push(m))()
    publishAppState({ match: { stage: 'ready' } })
    expect(sent).toEqual([])
  })
})
