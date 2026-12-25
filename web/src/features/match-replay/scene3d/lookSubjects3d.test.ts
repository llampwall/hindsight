// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { TAG_HEIGHT } from './body3d'
import { lookBodyPoints, type LookProbe, type LookVec3 } from './cameraLook3d'
import {
  followUp, followUpReasons, lensReason, LOOK_PLATE_MAX_DIST, lookFlagNote, lookFlagPick, lookObjectRows, lookPathFrames, lookPlateAnchor, otherBodies, pathOf, twoShotOf,
} from './lookSubjects3d'

const view = { width: 1600, height: 900, vfov: 60, aspect: 16 / 9 }
const clear = (_c: LookVec3, _t: LookVec3, points: readonly LookVec3[]): LookProbe => ({ blocked: points.map(() => null), floorDrop: 1, inside: false, nearCover: 0 })

describe('lookSubjects3d', () => {
  it('lists the objects look can name, with the indexes object:<kind>#<n> resolves and what a pad holds', () => {
    const rows = lookObjectRows({
      // The first pad has no z: look leaves it out, so the second pad is weaponPad#0.
      weaponPads: [{ x: 0, y: 0, weapon: 'w0' }, { x: 1, y: 2, z: 3, weapon: 'w1' }, { x: 4, y: 5, z: 6, weapon: 'w2' }, { x: 7, y: 8, z: 9 }],
      mapWeaponPads: { pads: [{ pad: 1, forward: [0, 1, 0] }] },
      weaponLabels: { w1: { key: 'hinf_br75', en: 'BR75' }, w2: { en: 'Sniper' } },
    })
    expect(rows).toEqual([
      { kind: 'weaponPad', index: 0, pos: [1, 2, 3], heading: 90, holds: 'hinf_br75' },
      { kind: 'weaponPad', index: 1, pos: [4, 5, 6], heading: null, holds: 'Sniper' },
      { kind: 'weaponPad', index: 2, pos: [7, 8, 9], heading: null },
    ])
    expect(lookObjectRows({})).toEqual([])
  })

  it('puts the plate anchor TAG_HEIGHT above the drawn feet', () => {
    expect(lookPlateAnchor([1, 2, 3])).toEqual([1, 2, 3 + TAG_HEIGHT])
    expect(lookPlateAnchor([1, 2, 3], 0.2)).toEqual([1, 2, 3 + TAG_HEIGHT - 0.2])
  })

  it('samples a path stretch at both ends and evenly between', () => {
    expect(lookPathFrames(10, 11, 30)).toEqual([300, 315, 330])
    expect(lookPathFrames(11, 10, 30)).toEqual([300, 315, 330])
    const long = lookPathFrames(0, 60, 30)
    expect(long.length).toBe(13)
    expect(long[0]).toBe(0)
    expect(long.at(-1)).toBe(1800)
  })

  it('makes a two-shot aimed between the subjects, headed along their line, with each subject kept', () => {
    const a = { points: lookBodyPoints([0, 0, 0]), heading: 90, aim: [0, 0, 0.5] as LookVec3 }
    const b = { points: lookBodyPoints([2, 0, 0]), heading: -90, aim: [2, 0, 0.5] as LookVec3 }
    const two = twoShotOf([a, b])
    expect(two.aim).toEqual([1, 0, 0.5])
    expect(two.heading).toBeCloseTo(0)
    expect(two.groups).toEqual([a.points, b.points])
    expect(two.points.length).toBe(4)
  })

  it('makes a path look headed from its first feet to its last', () => {
    const p = pathOf([lookBodyPoints([0, 0, 0]), lookBodyPoints([0, 3, 0])])
    expect(p.heading).toBeCloseTo(90)
    expect(p.samples.length).toBe(2)
    expect(p.points.length).toBe(4)
  })

  it('fails a two-shot whose second subject is off screen, per subject', () => {
    const groups = [lookBodyPoints([0, 0, 0]), lookBodyPoints([0, 40, 0])]
    const r = followUpReasons({ groups }, [-3, 0, 0.5], [0, 0, 0.35], view, clear)
    expect(r.some((x) => x.startsWith('subject 2:'))).toBe(true)
    expect(r.some((x) => x.startsWith('subject 1:'))).toBe(false)
  })

  it('names the path sample whose sight is blocked', () => {
    const samples = [lookBodyPoints([0, 0, 0]), lookBodyPoints([0, 1, 0]), lookBodyPoints([0, 2, 0])]
    // Blocked 1 u out (far short of the points): only for the third sample.
    const probe = (_c: LookVec3, _t: LookVec3, points: readonly LookVec3[]): LookProbe => ({ blocked: points.map((p) => (p[1] === 2 ? 1 : null)), floorDrop: 1, inside: false, nearCover: 0 })
    const r = followUpReasons({ samples }, [-6, 1, 1], [0, 1, 0.35], view, probe)
    expect(r.length).toBeGreaterThan(0)
    expect(r[0]).toMatch(/^path sample 3 of 3: sight/)
    expect(followUpReasons({ samples }, [-6, 1, 1], [0, 1, 0.35], view, clear)).toEqual([])
  })

  it('refuses a plate framed from past the tag range', () => {
    const plate: LookVec3 = [0, 0, 1]
    expect(followUpReasons({ plate }, [2, 0, 1], plate, view)).toEqual([])
    expect(followUpReasons({ plate }, [LOOK_PLATE_MAX_DIST + 1, 0, 1], plate, view)[0]).toMatch(/from the plate/)
  })

  it('lists the other alive players\' bodies, never the subject\'s own', () => {
    const feet: Record<string, { x: number; y: number; z: number }> = { a: { x: 0, y: 0, z: 0 }, b: { x: 1, y: 0, z: 0 }, c: { x: 2, y: 0, z: 0 } }
    const bodies = otherBodies(['a', 'b', 'c'], new Set(['a']), 10, (x) => feet[x] ?? null, (x) => ({ alive: x !== 'c' }))
    expect(bodies).toEqual([lookBodyPoints([1, 0, 0])])
  })

  it('gives the one verdict\'s per-point lines for a blocked point', () => {
    const points = lookBodyPoints([0, 0, 0])
    const blocker = lookBodyPoints([-1.5, 0, 0])
    const r = followUp({ points }, [-3, 0, 0.5], [0, 0, 0.35], view, clear, { clearOf: [blocker] })
    expect(r.reasons.some((x) => /another player's body/.test(x))).toBe(true)
    expect(r.points.length).toBeGreaterThan(0)
    expect(followUp({ points }, [-3, 0, 0.5], [0, 0, 0.35], view, clear)).toEqual({ reasons: [], points: [] })
  })

  it('names a lens the view does not draw', () => {
    expect(lensReason(undefined, 60)).toBeNull()
    expect(lensReason(60.2, 60)).toBeNull()
    expect(lensReason(35, 60)).toMatch(/not the asked lens 35.0/)
  })

  it('names a whole match\'s flag by its team, the first one by default, and says why there is none', () => {
    const carries = [{ team: 0, spans: [] }, { team: 1, spans: [] }]
    expect(lookFlagPick(carries)).toBe(carries[0])
    expect(lookFlagPick(carries, 1)).toBe(carries[1])
    expect(lookFlagPick(carries, 2)).toBe('no flag of team 2; this match\'s flags: object:flag#0, object:flag#1')
    expect(lookFlagPick([])).toMatch(/^this match has no flags/)
  })

  it('says where a framed flag is: on its stand, carried (by whom), on the ground', () => {
    expect(lookFlagNote(0, 'home', null)).toBe('team 0\'s flag, on its stand')
    expect(lookFlagNote(1, 'carried', 'Carrier')).toBe('team 1\'s flag, carried by Carrier')
    expect(lookFlagNote(1, 'carried_open', null)).toBe('team 1\'s flag, carried')
    expect(lookFlagNote(1, 'dropped', null)).toBe('team 1\'s flag, on the ground')
    expect(lookFlagNote(1, null, null)).toMatch(/not in the document/)
  })
})
