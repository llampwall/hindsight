// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { currentRoundAtFrame } from '@/features/match-replay/model/roundsLogic'
import type { ReplayScoreTimelineReady } from './scoreTimeline'
import { withoutStrayReadings } from './roundClockReadings'

const FRAME_MS = 33
const at = (t: number, remainingS: number, limitS = 720, rate = 6) => ({ t, remainingS, limitS, rate })

describe('withoutStrayReadings', () => {
  const good = [at(3209, 636), at(3240, 635), at(3270, 634), at(3301, 633)]
  const stray = at(3268, 9, 1637, 10)

  it('drops a single reading of another clock in the middle of a round', () => {
    expect(withoutStrayReadings([good[0], good[1], stray, good[2], good[3]], FRAME_MS)).toEqual(good)
  })

  it('drops a wrong last reading', () => {
    expect(withoutStrayReadings([...good, at(3320, 271, 2372, 18)], FRAME_MS)).toEqual(good)
  })

  it('drops a reading that shares the limit but lost more time than has passed', () => {
    expect(withoutStrayReadings([good[0], good[1], at(3250, 12), good[2], good[3]], FRAME_MS)).toEqual(good)
  })

  it('leaves no clock for a film that holds only such readings', () => {
    expect(withoutStrayReadings([at(675, 0, 0, 19), at(690, 1, 0, 19)], FRAME_MS)).toEqual([])
    expect(withoutStrayReadings([at(4155, 384, 868, 22), at(5963, 2601, 3136, 25), at(10161, 1931, 3340, 12)], FRAME_MS)).toEqual([])
  })

  it('keeps every reading of a match of several rounds: the stop at zero, the reset, a pause', () => {
    const rounds = [at(14, 300, 300), at(45, 299, 300), at(9100, 0, 300, 1), at(9700, 300, 300, 1), at(9731, 299, 300), at(9900, 299, 300, 1), at(9931, 298, 300)]
    expect(withoutStrayReadings(rounds.slice(0, 2).concat(at(9070, 1, 300), rounds.slice(2)), FRAME_MS)).toHaveLength(rounds.length + 1)
  })

  it('keeps the score in round one: the step back up after the wrong reading opened a second', () => {
    const team = (teamId: number, v: number) => ({ teamId, total: [{ t: 400, v }], rounds: [{ round: 0, points: [{ t: 400, v }] }] })
    const timeline = { players: [], holdTicks: [], teams: [team(0, 20), team(1, 18)] } as unknown as ReplayScoreTimelineReady
    const points = [good[0], good[1], stray, good[2], good[3]]
    expect(currentRoundAtFrame(timeline, 6183, { points, overtime: [] })?.index).toBe(2)
    expect(currentRoundAtFrame(timeline, 6183, { points: withoutStrayReadings(points, FRAME_MS), overtime: [] })).toBeNull()
  })
})
