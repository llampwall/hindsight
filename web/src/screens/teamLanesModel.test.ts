// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import {
  bandRows, chainsOf, clockText, deathEndMs, isMajorMedal, laneHeights, laneKillsOf, laneLayout, laneTeamsOf, lifeStartsOf, MIN_SCALE, LABEL_W, minuteLabels } from './teamLanesModel'

const eagle = { teamId: 0, name: 'Eagle', color: '#00f', players: [{ key: 'a1', name: 'Alpha' }, { key: 'a2', name: 'Bravo' }] }
const cobra = { teamId: 1, name: 'Cobra', color: '#f00', players: [{ key: 'b1', name: 'Charlie' }, { key: 'b2', name: 'Delta' }] }
const teams = laneTeamsOf([eagle, cobra])!

function kill(ms: number, killer: string, victim: string, medals: string[] = []): ReplayKill {
  return {
    replayMs: ms, xuid: killer, victimXuid: victim,
    medals: medals.map((m) => ({ name: m, label: m, imageUrl: `/m/${m}.png`, tMs: 0, xuid: killer, gamertag: '', description: '' })),
  } as unknown as ReplayKill
}

describe('laneTeamsOf', () => {
  it('keeps the two teams, each with its players, in order', () => {
    expect(teams.map((t) => [t.teamId, t.side, t.name, t.players.map((p) => p.name)])).toEqual([
      [0, 0, 'Eagle', ['Alpha', 'Bravo']],
      [1, 1, 'Cobra', ['Charlie', 'Delta']],
    ])
  })
  it('is null unless the match has exactly two teams', () => {
    expect(laneTeamsOf([eagle])).toBeNull()
    expect(laneTeamsOf([eagle, cobra, { ...cobra, teamId: 2 }])).toBeNull()
  })
})

describe('laneKillsOf', () => {
  it('orders the kills in time and carries the medal art', () => {
    const ks = laneKillsOf([kill(9000, 'b2', 'a2'), kill(5000, 'a1', 'b1', ['Snipe'])], teams)
    expect(ks.map((k) => [k.ms, k.killer?.name, k.victim?.name])).toEqual([[5000, 'Alpha', 'Charlie'], [9000, 'Delta', 'Bravo']])
    expect(ks[0].medals).toEqual([{ name: 'Snipe', label: 'Snipe', imageUrl: '/m/Snipe.png', major: false }])
  })
  it('counts a player who killed himself as a death only', () => {
    const [k] = laneKillsOf([kill(5000, 'a1', 'a1')], teams)
    expect([k.killer, k.victim?.xuid]).toEqual([null, 'a1'])
  })
})

describe('laneLayout', () => {
  it('is the full design from its width up', () => {
    expect(laneLayout(2528)).toEqual({ scale: 1, plateW: 416, gap: 8, laneW: 2104, rulerH: 44, areaH: 244 })
    expect(laneLayout(3400).scale).toBe(1)
  })
  it('scales down with the width, to a floor, and the lane fills what the plates leave', () => {
    const wide = laneLayout(1888)
    expect(wide.scale).toBeCloseTo(0.747, 3)
    const small = laneLayout(1248)
    expect(small.scale).toBe(MIN_SCALE)
    for (const [w, l] of [[1888, wide], [1248, small]] as const) expect(l.plateW + l.gap + l.laneW).toBe(w)
  })
})

describe('laneHeights', () => {
  const full = laneLayout(2528)
  it('splits the lane area, the expanded team taking the larger share', () => {
    expect(laneHeights([true, true], [false, false], full)).toEqual([118, 118])
    expect(laneHeights([true, true], [true, true], full)).toEqual([118, 118])
    expect(laneHeights([true, true], [true, false], full)).toEqual([176, 60])
    expect(laneHeights([true, true], [false, true], full)).toEqual([60, 176])
    expect(laneHeights([true, false], [true, false], full)).toEqual([212, 24])
    expect(laneHeights([false, false], [false, false], full)).toEqual([24, 24])
  })
  it('never overflows the area at any width', () => {
    for (let w = 700; w <= 2700; w += 37) {
      const l = laneLayout(w)
      for (const on of [[true, true], [true, false], [false, true]] as const) {
        for (const open of [[false, false], [true, false], [true, true]] as const) {
          const [a, b] = laneHeights(on, open, l)
          expect(a + b + l.gap).toBeLessThanOrEqual(l.areaH)
        }
      }
    }
  })
})

describe('isMajorMedal', () => {
  it('keeps multikills and sprees from Heroic up and anything Legendary or Mythic, by the game catalog', () => {
    expect(isMajorMedal({ type: 'multikill', difficulty: 'Heroic' })).toBe(true) // Double Kill
    expect(isMajorMedal({ type: 'spree', difficulty: 'Heroic' })).toBe(true) // Killing Spree
    expect(isMajorMedal({ type: 'spree', difficulty: 'Normal' })).toBe(false) // Killjoy
    expect(isMajorMedal({ type: 'skill', difficulty: 'Heroic' })).toBe(false) // Perfect, No Scope
    expect(isMajorMedal({ type: 'style', difficulty: 'Legendary' })).toBe(true) // 360
    expect(isMajorMedal({ type: 'skill', difficulty: 'Mythic' })).toBe(true) // Ninja
    expect(isMajorMedal({})).toBe(false)
  })
})

describe('bandRows', () => {
  it('uses one row, two when marks overlap, and never a third', () => {
    const w = () => 50
    expect(bandRows([{ x: 0 }, { x: 60 }], w).rows).toBe(1)
    expect(bandRows([{ x: 0 }, { x: 60 }], w, 2).rows).toBe(2)
    const two = bandRows([{ x: 0 }, { x: 20 }, { x: 60 }], w)
    expect([two.rows, two.out.map((o) => o.r)]).toEqual([2, [0, 1, 0]])
    const crowd = bandRows([{ x: 0 }, { x: 1 }, { x: 2 }], w)
    expect([crowd.rows, crowd.out.map((o) => o.r)]).toEqual([2, [0, 1, 0]])
    expect(bandRows([{ x: 0 }, { x: 20 }], w, 2, 1).rows).toBe(1)
  })
})

describe('chainsOf', () => {
  it('chains a player\'s kills within 4.5 s of the previous one', () => {
    const ks = laneKillsOf([kill(1000, 'a1', 'b1'), kill(5000, 'a1', 'b2', ['Double Kill']), kill(12000, 'a1', 'b1')], teams)
    expect(chainsOf(ks).map((c) => [c.first.ms, c.kills.length, c.medals.length])).toEqual([[1000, 2, 1], [12000, 1, 0]])
  })
})

describe('deathEndMs', () => {
  const starts = lifeStartsOf([{ xuid: 'a1' }, { xuid: 'a1', startFrame: 330 }, { xuid: 'a1', startFrame: 3000 }]).get('a1')
  it('ends at the next life the film records, however far', () => {
    expect(deathEndMs(5000, starts, [], 60, 600_000)).toBe(5500)
    expect(deathEndMs(12_000, starts, [], 30, 600_000)).toBe(100_000)
  })
  it('with no next life, runs to the end of the round, else of the match', () => {
    expect(deathEndMs(60_000, starts, [1200, 6000], 60, 600_000)).toBe(100_000)
    expect(deathEndMs(200_000, starts, [1200, 6000], 60, 600_000)).toBe(600_000)
    expect(deathEndMs(6000, undefined, [], 60, 600_000)).toBe(600_000)
  })
})

describe('clockText', () => {
  it('writes minutes and seconds, with tenths on the handle', () => {
    expect(clockText(235.13, true)).toBe('3:55.1')
    expect(clockText(588)).toBe('9:48')
  })
})

describe('the ruler\'s minute labels', () => {
  it('drops the label the last one would cover, when the last goes left of its tick', () => {
    // 13:10 on an 820 px lane: 12:00 right of its tick runs into 13:00 left of its own.
    const labels = minuteLabels(790, 820)
    expect(labels.at(-1)).toMatchObject({ s: 780, before: true })
    expect(labels.map((l) => l.s / 60)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13])
  })
  it('never lets two labels overlap, and keeps every minute where they fit', () => {
    for (const laneW of [300, 820, 1400, 2104]) {
      const labels = minuteLabels(790, laneW)
      for (let i = 1; i < labels.length; i++) expect(labels[i].left - labels[i - 1].left).toBeGreaterThanOrEqual(LABEL_W)
    }
    expect(minuteLabels(790, 2104)).toHaveLength(13)
    expect(minuteLabels(0, 820)).toEqual([])
  })
})
