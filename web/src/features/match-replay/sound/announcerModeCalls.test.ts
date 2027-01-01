// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * announcerModeCalls.test.ts — each mode's own calls: when they fall, which side hears which, and what
 * keeps them silent. The documents run at 10 Hz, so frame 10 is 1,000 ms.
 */
import { describe, expect, it } from 'vitest'

import { testReplayDoc } from '../test/testDoc'
import { announcerCalls, announcerSoundEvents } from './announcerSound'
import { modeCalls, roundEndCalls, suddenDeathCalls, type ModeCallInput } from './announcerModeCalls'
import { tableVoice, voiceNamesOfCall } from './announcerVoice'

type DocInput = Parameters<typeof testReplayDoc>[0]
type Point = { t: number; v: number }

const ME = '2533000000000001'
const MATE = '2533000000000002'
const FOE = '2533000000000003'
const ROSTER = [
  { xuid: ME, filmIndex: 0, seat: 0, team: 0 },
  { xuid: MATE, filmIndex: 1, seat: 1, team: 0 },
  { xuid: FOE, filmIndex: 2, seat: 2, team: 1 },
]

const docOf = (over: DocInput) => testReplayDoc({ frameIntervalMs: 100, roster: ROSTER, ...over })
const pts = (...list: [number, number][]): Point[] => list.map(([t, v]) => ({ t, v }))
/** Two teams' match totals. */
const totals = (ours: Point[], theirs: Point[]) => ({ teams: [{ teamId: 0, rounds: [], total: ours }, { teamId: 1, rounds: [], total: theirs }] })
const clock = (...list: [number, number, number?][]) => ({ points: list.map(([t, remainingS, rate = 6]) => ({ t, remainingS, limitS: 300, rate })), overtime: [] })

const callsOf = (mode: string, doc: DocInput, over: Partial<ModeCallInput> = {}) =>
  (modeCalls({ doc: docOf(doc), mode, scoreToWin: 10, allyTeam: 0, followed: ME, ...over }) ?? [])
    .sort((a, b) => a.ms - b.ms)
    .map((c) => [c.ms, c.key])

describe('Slayer', () => {
  // Us 1, them 1 and 2 (they lead), us 2 and 3 (we lead), a tie at 3, us 4: the lead was never lost.
  const swing = { scoreTimeline: totals(pts([10, 1], [40, 2], [50, 3], [70, 4]), pts([20, 1], [30, 2], [60, 3])) }

  it('says the lead when it changes hands, not on the first kill nor after a tie', () => {
    expect(callsOf('mode.slayer', swing, { scoreToWin: 50 })).toEqual([[3_000, 'score.lost_lead'], [5_000, 'score.gained_lead']])
    expect(callsOf('mode.slayer', swing, { scoreToWin: 50, allyTeam: 1 })).toEqual([[3_000, 'score.gained_lead'], [5_000, 'score.lost_lead']])
  })

  it('says halfway once and nearing once, by side, and no halfway once a side is nearing', () => {
    const doc = { scoreTimeline: totals(pts([10, 9], [20, 10], [40, 16]), pts([30, 10], [50, 17])) }
    const said = callsOf('mode.slayer', doc, { scoreToWin: 20 }).filter(([, k]) => !String(k).includes('lead'))
    expect(said).toEqual([[2_000, 'score.halfway.ours'], [4_000, 'score.nearing.ours']])
    const theirs = callsOf('mode.slayer', doc, { scoreToWin: 20, allyTeam: 1 }).filter(([, k]) => !String(k).includes('lead'))
    expect(theirs).toEqual([[2_000, 'score.halfway.theirs'], [4_000, 'score.nearing.theirs']])
  })

  it('has no halfway or nearing without a declared score, and no lead without a side', () => {
    expect(callsOf('mode.slayer', swing, { scoreToWin: null }).map(([, k]) => k)).toEqual(['score.lost_lead', 'score.gained_lead'])
    expect(callsOf('mode.slayer', swing, { allyTeam: null })).toEqual([])
  })
})

describe('Strongholds', () => {
  it('says who starts scoring at each change, the lead past a tenth of the score, and nearing at 90%', () => {
    const doc = { scoreTimeline: totals(pts([10, 1], [20, 5], [60, 6], [70, 50], [80, 90]), pts([30, 4], [40, 6], [50, 20])) }
    expect(callsOf('mode.strongholds', doc, { scoreToWin: 100 })).toEqual([
      [1_000, 'scoring.ours'],
      [3_000, 'scoring.theirs'], // they pass 5 at 6 points, under a tenth of 100: no lead call
      [6_000, 'scoring.ours'],
      [7_000, 'score.gained_lead'],
      [7_000, 'score.halfway.ours'],
      [8_000, 'score.nearing.ours'],
    ])
  })
})

describe('King of the Hill', () => {
  const doc = {
    zoneStates: [
      // One hill cut at its owner change, then a second one.
      { zone: 0, spans: [{ active: true, owner: null, t0: 100, t1: 199 }, { active: true, owner: 0, t0: 200, t1: 499 }] },
      { zone: 1, spans: [{ active: true, owner: 1, t0: 500, t1: 900 }] },
    ] as never,
    roundClock: clock([100, 720], [103, 720, 1], [151, 720], [152, 719]),
    scoreTimeline: {
      ...totals(pts([500, 1]), pts([700, 1], [890, 2])),
      holdTicksPerPoint: 10,
      holdTicks: [
        { teamId: 0, ticks: pts([300, 6], [310, 7], [320, 8], [500, 10]) },
        { teamId: 1, ticks: pts([600, 7], [700, 10], [800, 17], [890, 20]) },
      ],
    } as never,
  }

  it('says every hill incoming, then ready: the first at its clock, the next 5 s later', () => {
    const said = callsOf('mode.king_of_the_hill', doc, { scoreToWin: 4 }).filter(([, k]) => /incoming|ready|moved/.test(String(k)))
    expect(said).toEqual([[10_000, 'hill.incoming'], [15_100, 'hill.ready'], [50_000, 'hill.incoming'], [55_000, 'hill.ready']])
  })

  it('says about to score once a side and a hill, scored, and nearing when that hill wins', () => {
    const said = (allyTeam: number) => callsOf('mode.king_of_the_hill', doc, { scoreToWin: 2, allyTeam }).filter(([, k]) => /almost|scored|nearing/.test(String(k)))
    expect(said(0)).toEqual([
      [31_000, 'hill.almost.ours'],
      [50_000, 'hill.scored.ours'],
      [60_000, 'hill.almost.theirs'],
      [70_000, 'hill.scored.theirs'],
      [80_000, 'score.nearing.theirs'], // and the winning point at 89,000 has no line
    ])
    expect(said(1).map(([, k]) => k)).toEqual(['hill.almost.theirs', 'hill.scored.theirs', 'hill.almost.ours', 'hill.scored.ours', 'score.nearing.ours'])
  })
})

describe('Oddball', () => {
  const rest = (t: number, x = 0) => ({ family: 'ball', en: 'Oddball', fr: 'Oddball', t0: t, t1: t, pts: [{ t, x, y: 0, z: 0 }] })
  const carry = (xuid: string, t0: number, t1: number, closed = true) => ({ xuid, t0, t1, closed })
  const rounds = (ours: Point[][], theirs: Point[][]) => ({
    teams: [ours, theirs].map((side, teamId) => ({ teamId, total: [], rounds: side.map((points, round) => ({ round, points })) })),
  })
  const ball = {
    // The first ball, one 41 s after a drop at 200 that nobody touched for 30 s, one after a fall at 700.
    objectiveObjects: [rest(50), rest(241 + 300), rest(760), rest(800, 30)],
    skullCarries: [carry(MATE, 100, 120), carry(FOE, 130, 150), carry(FOE, 155, 200), carry(ME, 600, 700), carry(MATE, 850, 870)],
    roundClock: clock([20, 300]),
    scoreTimeline: rounds([pts([110, 10], [2_000, 20])], [pts([140, 5])]),
  }
  const ballCallsOf = (over: Partial<ModeCallInput> = {}) => callsOf('mode.oddball', ball, over).filter(([, k]) => String(k).startsWith('ball.'))

  it('says the ball before every ball at home, and why the last one left', () => {
    expect(ballCallsOf().filter(([, k]) => /incoming|reset|bounds/.test(String(k)))).toEqual([
      [2_000, 'ball.incoming'],
      [50_000, 'ball.reset'],
      [51_100, 'ball.incoming'],
      [71_900, 'ball.out_of_bounds'],
      [73_000, 'ball.incoming'],
    ])
  })

  it('says who has the ball to everyone but its carrier, and not twice within 3 s for one side', () => {
    const had = (over: Partial<ModeCallInput>) => ballCallsOf(over).filter(([, k]) => /ours|theirs/.test(String(k)))
    expect(had({})).toEqual([[10_000, 'ball.ours'], [13_000, 'ball.theirs'], [85_000, 'ball.ours']])
    expect(had({ followed: MATE })).toEqual([[13_000, 'ball.theirs'], [60_000, 'ball.ours']])
    expect(had({ followed: FOE, allyTeam: 1 }).map(([, k]) => k)).toEqual(['ball.theirs', 'ball.theirs', 'ball.theirs'])
  })

  it('says a drop at most every 3 s, and none once the round is over', () => {
    const drops = (doc: DocInput) => callsOf('mode.oddball', doc).filter(([, k]) => k === 'ball.dropped').map(([ms]) => ms)
    expect(drops(ball)).toEqual([12_000, 15_000, 20_000, 70_000, 87_000])
    // The round's last point at 140: every later drop is the ball being taken away.
    expect(drops({ ...ball, scoreTimeline: rounds([pts([110, 10])], [pts([140, 5])]) })).toEqual([12_000])
  })

  it('numbers the rounds, then says who faces elimination, and the final round at one each', () => {
    const doc = {
      roundClock: clock([20, 300], [400, 262, 1], [500, 300, 1], [530, 300], [900, 263, 1], [1_000, 300, 1], [1_030, 300]),
      scoreTimeline: rounds([pts([400, 100]), pts([700, 40]), pts([1_500, 100])], [pts([300, 50]), pts([900, 100]), pts([1_400, 20])]),
    }
    const starts = (allyTeam: number) => callsOf('mode.oddball', doc, { scoreToWin: null, allyTeam }).filter(([, k]) => String(k).startsWith('round.')).map(([, k]) => k)
    expect(starts(0)).toEqual(['round.start.1', 'round.enemy_elimination', 'round.final'])
    expect(starts(1)).toEqual(['round.start.1', 'round.elimination', 'round.final'])
  })

  it('says halfway and nearing once a round, never on the winning point', () => {
    const doc = { scoreTimeline: rounds([pts([100, 50], [200, 80], [300, 100]), pts([500, 100])], [[], pts([600, 50])]) }
    expect(callsOf('mode.oddball', doc, { scoreToWin: 100 }).filter(([, k]) => /halfway|nearing/.test(String(k)))).toEqual([
      [10_000, 'score.halfway.ours'],
      [20_000, 'score.nearing.ours'],
      [60_000, 'score.halfway.theirs'],
    ])
  })
})

describe('sudden death', () => {
  const score = (...ours: [number, number][]) => totals(pts(...ours), [])

  it('is said at the clock\'s zero when the round goes on without an overtime clock', () => {
    const out = clock([10, 300], [3_010, 0], [3_015, 0, 1])
    expect(callsOf('mode.ctf', { roundClock: out, scoreTimeline: score([100, 1], [3_400, 2]) })).toEqual([[301_500, 'sudden_death']])
    expect(callsOf('mode.ctf', { roundClock: out, scoreTimeline: score([100, 1]) })).toEqual([])
  })

  it('is not said when the overtime clock starts there, nor when the next round comes as usual', () => {
    const overtime = [{ t: 3_015, remainingS: 180, limitS: 180, rate: 6 }]
    const withOvertime = docOf({ roundClock: { ...clock([10, 300], [3_010, 0], [3_015, 0, 1]), overtime }, scoreTimeline: score([3_400, 1]) })
    expect(suddenDeathCalls(withOvertime)).toEqual([])
    const next = (t: number) => docOf({ roundClock: clock([10, 300], [3_010, 0], [3_015, 0, 1], [t, 300, 1]), scoreTimeline: score([100, 1]) })
    expect(suddenDeathCalls(next(3_114))).toEqual([])
    expect(suddenDeathCalls(next(3_400)).map((c) => c.ms)).toEqual([301_500])
  })
})

describe('round ends', () => {
  const doc = docOf({
    scoreTimeline: {
      teams: [
        { teamId: 0, total: [], rounds: [{ round: 0, points: pts([10, 5]) }, { round: 1, points: pts([40, 3]) }, { round: 2, points: pts([90, 1]) }] },
        { teamId: 1, total: [], rounds: [{ round: 0, points: pts([8, 2]) }, { round: 1, points: pts([50, 3]) }] },
      ],
    },
  })

  it('is won or lost for a followed player, a tie for everyone, and over for nobody in particular', () => {
    expect(roundEndCalls(doc, 0, ME).map((c) => [c.ms, c.key])).toEqual([[1_000, 'round.won'], [5_000, 'round.tie']])
    expect(roundEndCalls(doc, 1, FOE).map((c) => c.key)).toEqual(['round.lost', 'round.tie'])
    expect(roundEndCalls(doc, 0, null).map((c) => c.key)).toEqual(['round_over', 'round.tie'])
  })

  it('says Round Over where the voice has no line of its own for it', () => {
    const input = { doc, followed: ME, allyTeam: 0, medals: [] }
    expect(announcerSoundEvents(input, 'en').map((e) => e.stem)).toEqual(['round_over_en', 'round_over_en'])
    const voice = tableVoice({ 'round.won': { en: { stem: 'won', durationMs: 500 } } })
    expect(announcerSoundEvents({ ...input, voice }, 'en').map((e) => e.stem)).toEqual(['won', 'round_over_en'])
  })
})

describe('the modes', () => {
  it('King of the Hill and Capture the Flag have no lead call; a mode not read keeps the lost lead', () => {
    const lead = { scoreTimeline: totals(pts([10, 1], [20, 2]), pts([30, 3])) }
    expect(callsOf('mode.ctf', lead)).toEqual([])
    expect(callsOf('mode.king_of_the_hill', lead, { scoreToWin: null }).map(([, k]) => k)).not.toContain('score.lost_lead')
    expect(modeCalls({ doc: docOf(lead), mode: 'mode.land_grab', scoreToWin: null, allyTeam: 0, followed: ME })).toBeNull()
    const match = { mode: 'land grab', timeLimitMs: null, playWindow: null, overtime: false }
    expect(announcerCalls({ doc: docOf(lead), followed: ME, allyTeam: 0, medals: [], match }).map((c) => c.key)).toContain('score.lost_lead')
  })

  it('every key has a game line', () => {
    const keys = [
      'sudden_death', 'score.gained_lead', 'score.halfway.ours', 'score.nearing.theirs', 'scoring.ours', 'ball.incoming', 'ball.ours', 'ball.theirs', 'ball.dropped',
      'ball.out_of_bounds', 'ball.reset', 'hill.incoming', 'hill.ready', 'hill.moved', 'hill.almost.ours', 'hill.scored.theirs', 'round.won', 'round.lost', 'round.tie',
      'round.final', 'round.enemy_elimination', 'round.elimination',
    ]
    for (const key of keys) expect(voiceNamesOfCall(key), key).toHaveLength(1)
    expect(voiceNamesOfCall('round.start.2')).toEqual(['round02announcer'])
  })
})
