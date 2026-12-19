// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { normalizeScoreTimeline, type ReplayScoreTimelineReady } from '@/lib/replay/scoreTimeline'
import type { ReplayRoundClockReady } from '@/lib/replay/replayNormalize'
import { hillHoldFill, readScoreBanner, type ScoreBannerFilm } from './scoreBannerLogic'

// Camp 0 is the watched player's, camp 1 the opponent.
const film = { camps: [{ team: 0 }, { team: 1 }], ofTeam: (t: number | null | undefined) => (t === 0 ? true : t === 1 ? false : null) } as unknown as ScoreBannerFilm

const tick = (t: number, v: number) => ({ t, v })
const steps = (pts: [number, number][]) => pts.map(([t, v]) => tick(t, v))

function timeline(raw: object): ReplayScoreTimelineReady {
  return normalizeScoreTimeline(raw as never)!
}

describe('score bar fill per mode', () => {
  it('Strongholds: score over the published target (points accumulate toward 250)', () => {
    const tl = timeline({
      targetScore: 250,
      teams: [
        { teamId: 0, total: steps([[10, 1], [20, 100], [30, 125]]), rounds: [] },
        { teamId: 1, total: steps([[15, 1], [25, 50]]), rounds: [] },
      ],
    })
    const r = readScoreBanner(tl, film, 30)!
    expect(r.ally).toEqual({ teamId: 0, score: 125, fill: 0.5 })
    expect(r.enemy).toEqual({ teamId: 1, score: 50, fill: 0.2 })
  })

  it('Strongholds without a target (older artifact): the winner final stays the denominator', () => {
    const tl = timeline({
      teams: [
        { teamId: 0, total: steps([[10, 125], [40, 250]]), rounds: [] },
        { teamId: 1, total: steps([[10, 50]]), rounds: [] },
      ],
    })
    const r = readScoreBanner(tl, film, 10)!
    expect(r.ally.fill).toBe(0.5)
    expect(r.enemy.fill).toBe(0.2)
  })

  it('King of the Hill without the hold series (older artifact): hills over the target, as before', () => {
    const tl = timeline({
      targetScore: 4,
      teams: [
        { teamId: 0, total: steps([[100, 1]]), rounds: [] },
        { teamId: 1, total: [], rounds: [] },
      ],
    })
    const r = readScoreBanner(tl, film, 150)!
    expect(r.ally).toEqual({ teamId: 0, score: 1, fill: 0.25 })
    expect(r.enemy).toEqual({ teamId: 1, score: 0, fill: 0 })
  })

  // Hold ticks per camp, cumulative; 4 ticks are worth a hill. Camp 0 scores at frame 100
  // after 4 ticks (camp 1 took 1 on that hill), then camp 1 holds the next hill for 2 ticks.
  const koth = () =>
    timeline({
      targetScore: 4,
      holdTicksPerPoint: 4,
      holdTicks: [
        { teamId: 0, ticks: steps([[40, 1], [50, 2], [60, 3], [100, 4], [130, 5]]) },
        { teamId: 1, ticks: steps([[70, 1], [110, 2], [120, 3]]) },
      ],
      teams: [
        { teamId: 0, total: steps([[100, 1]]), rounds: [] },
        { teamId: 1, total: [], rounds: [] },
      ],
    })

  it('King of the Hill: the bar is the current hill hold progress, the number the hills scored', () => {
    const tl = koth()
    let r = readScoreBanner(tl, film, 70)!
    expect(r.ally).toEqual({ teamId: 0, score: 0, fill: 0.75 })
    expect(r.enemy).toEqual({ teamId: 1, score: 0, fill: 0.25 })
    // On the point frame the hill is scored and both bars restart from zero.
    r = readScoreBanner(tl, film, 100)!
    expect(r.ally).toEqual({ teamId: 0, score: 1, fill: 0 })
    expect(r.enemy.fill).toBe(0)
    // Next hill: camp 1 holds two ticks, camp 0 one.
    r = readScoreBanner(tl, film, 130)!
    expect(r.ally).toEqual({ teamId: 0, score: 1, fill: 0.25 })
    expect(r.enemy).toEqual({ teamId: 1, score: 0, fill: 0.5 })
  })

  it('hillHoldFill: nothing before the first tick, a camp without series is empty, never above full', () => {
    const tl = koth()
    expect(hillHoldFill(tl, 0, 10)).toBe(0)
    expect(hillHoldFill(tl, 7, 130)).toBe(0)
    const over = timeline({ holdTicksPerPoint: 2, holdTicks: [{ teamId: 0, ticks: steps([[1, 5]]) }], teams: [{ teamId: 0, total: [], rounds: [] }] })
    expect(hillHoldFill(over, 0, 5)).toBe(1)
  })

  it('a hold series without its threshold is ignored: the score reading stays', () => {
    const tl = timeline({
      targetScore: 4,
      holdTicks: [{ teamId: 0, ticks: steps([[40, 3]]) }],
      teams: [{ teamId: 0, total: steps([[100, 2]]), rounds: [] }, { teamId: 1, total: [], rounds: [] }],
    })
    expect(readScoreBanner(tl, film, 100)!.ally.fill).toBe(0.5)
  })
})

describe('readScoreBanner with roundClock (defect 2026-12-18: the round number does not wait for either side\'s first score in it)', () => {
  const clockPt = (t: number, remainingS: number, limitS: number, rate: number) => ({ t, remainingS, limitS, rate })

  it('a document without roundClock gives exactly today\'s (score-step-based) banner values', () => {
    // Round 1 (0) is published for both teams; round 2 (1) opens only once team 1 scores,
    // at frame 200 — the old, pre-fix rule, which `readScoreBanner` must still produce without
    // a roundClock argument.
    const tl = timeline({
      teams: [
        { teamId: 0, total: steps([[10, 10], [50, 100]]), rounds: [{ round: 0, points: steps([[10, 10], [50, 100]]) }] },
        { teamId: 1, total: steps([[20, 5], [200, 30]]), rounds: [{ round: 0, points: steps([[20, 5]]) }, { round: 1, points: steps([[200, 30]]) }] },
      ],
    })
    // Before round 2 opens (no roundClock passed): still round 1, frozen at its last step.
    let r = readScoreBanner(tl, film, 150)!
    expect(r.ally).toEqual({ teamId: 0, score: 100, fill: 1 })
    expect(r.enemy.score).toBe(5)
    expect(r.round).toEqual({ index: 1, count: 2 })
    // Round 2 opens the instant team 1's first round-2 step lands.
    r = readScoreBanner(tl, film, 210)!
    expect(r.ally.score).toBe(0) // ally has no round-2 points
    expect(r.enemy.score).toBe(30)
    expect(r.round).toEqual({ index: 2, count: 2 })
  })

  it('two-round timeline with roundClock: a frame just after the reset shows 0 to 0, not round 1\'s stale final', () => {
    const roundClock: ReplayRoundClockReady = {
      // The point at 10080 (rate 6, running) after the 10065 reset is what tells the bonus-round
      // classifier (roundsLogic.ts, defect 2026-12-18) this is a genuine round 2, not a bonus
      // round chained onto round 1: the main clock runs again before the frame read.
      points: [clockPt(0, 300, 300, 6), clockPt(1000, 141, 300, 6), clockPt(10065, 300, 300, 1), clockPt(10080, 299, 300, 6)],
      overtime: [],
    }
    const tl = timeline({
      teams: [
        { teamId: 0, total: steps([[100, 50], [200, 100]]), rounds: [{ round: 0, points: steps([[100, 50], [200, 100]]) }] },
        { teamId: 1, total: steps([[150, 30], [250, 80]]), rounds: [{ round: 0, points: steps([[150, 30], [250, 80]]) }] },
      ],
    })
    // Before the reset: round 1, as before.
    let r = readScoreBanner(tl, film, 5000, roundClock)!
    expect(r.ally.score).toBe(100)
    expect(r.enemy.score).toBe(80)
    // Just after the reset (frame 10100): round 2 is open (the clock says so), but neither
    // side has scored in it yet — 0 to 0, not round 1's frozen 100/80.
    r = readScoreBanner(tl, film, 10100, roundClock)!
    expect(r.ally).toEqual({ teamId: 0, score: 0, fill: 0 })
    expect(r.enemy).toEqual({ teamId: 1, score: 0, fill: 0 })
    expect(r.round).toEqual({ index: 2, count: 2 })
  })

  it('two-round timeline with roundClock: a later frame shows round 2\'s own points only, never round 1\'s', () => {
    const roundClock: ReplayRoundClockReady = {
      // Same reasoning as the previous test: the 10080 running point marks this as a genuine
      // round 2, not a bonus round.
      points: [clockPt(0, 300, 300, 6), clockPt(5000, 150, 300, 6), clockPt(10065, 300, 300, 1), clockPt(10080, 299, 300, 6)],
      overtime: [],
    }
    const tl = timeline({
      teams: [
        { teamId: 0, total: steps([[100, 50], [200, 100], [11000, 125]]), rounds: [{ round: 0, points: steps([[100, 50], [200, 100]]) }, { round: 1, points: steps([[11000, 25]]) }] },
        // Team 1 has not scored at all in round 2 yet.
        { teamId: 1, total: steps([[150, 30], [250, 80]]), rounds: [{ round: 0, points: steps([[150, 30], [250, 80]]) }] },
      ],
    })
    const r = readScoreBanner(tl, film, 11500, roundClock)!
    expect(r.ally).toEqual({ teamId: 0, score: 25, fill: 0.25 }) // round 2's own 25, never round 1's 100
    expect(r.enemy).toEqual({ teamId: 1, score: 0, fill: 0 }) // silent in round 2 so far: 0, not round 1's 80
    expect(r.round).toEqual({ index: 2, count: 2 })
  })

  it('two-round Oddball shape (main clock runs again after the reset) still shows per-round points, not a chain sum', () => {
    // Same shape as the previous test: a reset after which the main clock RUNS again
    // (rate 6 at t=11200, before the frame read) opens a genuine round 2, so the banner must
    // show round 2's own score only, never round 1's added on top.
    const roundClock: ReplayRoundClockReady = {
      points: [clockPt(0, 300, 300, 6), clockPt(5000, 150, 300, 6), clockPt(10065, 300, 300, 1), clockPt(11200, 280, 300, 6)],
      overtime: [],
    }
    const tl = timeline({
      teams: [
        { teamId: 0, total: steps([[100, 50], [200, 100], [11000, 125]]), rounds: [{ round: 0, points: steps([[100, 50], [200, 100]]) }, { round: 1, points: steps([[11000, 25]]) }] },
        { teamId: 1, total: steps([[150, 30], [250, 80]]), rounds: [{ round: 0, points: steps([[150, 30], [250, 80]]) }] },
      ],
    })
    const r = readScoreBanner(tl, film, 11500, roundClock)!
    expect(r.ally).toEqual({ teamId: 0, score: 25, fill: 0.25 })
    expect(r.enemy).toEqual({ teamId: 1, score: 0, fill: 0 })
    expect(r.round).toEqual({ index: 2, count: 2 })
  })

  // CTF with a bonus (overtime) round, defect 2026-12-18: a reset after which the main clock
  // never runs again (it stays parked while the overtime clock runs) opens no round of its own;
  // it is the previous scoring round's BONUS round, and the banner must show, per team, round
  // 0's final points plus round 1's own points so far (header of roundsLogic.ts, roundChainAt).
  // Clock facts (CONFIRMED on the real witness, reproduced here with synthetic frames): the main
  // clock runs 0..720->0, parks at the reset (rate 1 from there on), the overtime clock runs
  // after it. Score facts: team 0 captures at frames 4253 and 23475 (both round 0); team 1
  // captures at 8418 and 13189 (round 0) and 30617 (round 1, the bonus capture).
  it('CTF with a bonus round: the banner sums the closed scoring round plus the bonus round\'s own points', () => {
    const roundClock: ReplayRoundClockReady = {
      points: [
        clockPt(0, 720, 720, 6),
        clockPt(22504, 1, 720, 6),
        clockPt(22519, 0, 720, 1),
        clockPt(23725, 720, 720, 1), // parked reset: no further MAIN clock point runs it again
      ],
      // The overtime clock runs separately after the reset; it never counts toward the main
      // clock's own "runs again" classification (resetClassOf reads `points`, not `overtime`).
      overtime: [clockPt(23725, 300, 300, 1), clockPt(23819, 294, 300, 6)],
    }
    const tl = timeline({
      teams: [
        {
          teamId: 0,
          total: steps([[4253, 1], [23475, 2]]),
          rounds: [{ round: 0, points: steps([[4253, 1], [23475, 2]]) }],
        },
        {
          teamId: 1,
          total: steps([[8418, 1], [13189, 2], [30617, 3]]),
          rounds: [
            { round: 0, points: steps([[8418, 1], [13189, 2]]) },
            { round: 1, points: steps([[30617, 1]]) },
          ],
        },
      ],
    })
    // Before the reset: plain round 0, as always.
    let r = readScoreBanner(tl, film, 22485, roundClock)!
    expect(r.ally.score).toBe(1)
    expect(r.enemy.score).toBe(2)
    // After the reset, before the bonus capture: round 0's closed final (2) on each side that
    // scored there, since team 0's second capture (23475) already landed by 23758.
    r = readScoreBanner(tl, film, 23758, roundClock)!
    expect(r.ally.score).toBe(2)
    expect(r.enemy.score).toBe(2)
    expect(r.round).toEqual({ index: 2, count: 2 })
    // After team 1's bonus capture: round 0's final (2) plus round 1's own point (1) = 3.
    r = readScoreBanner(tl, film, 30617, roundClock)!
    expect(r.ally.score).toBe(2)
    expect(r.enemy.score).toBe(3)
  })
})
