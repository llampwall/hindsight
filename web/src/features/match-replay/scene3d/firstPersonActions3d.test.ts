// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import {
  WEAPON_SWITCH_OFFSET,
  newFirstPersonPose,
  weaponSwitchPhase,
  firstPersonPose,
  givesWayAt,
  throwPhase,
  throwWindow,
  thrownShown,
  drawFrame,
  type WeaponSwitch,
  type FirstPersonFrameEvents,
} from './firstPersonActions3d'
import type { FirstPersonRig } from './firstPersonRig3d'
import type { ReloadEpisode } from './firstPersonReload3d'

function rigWith(...names: string[]): FirstPersonRig {
  return { file: '', bones: 0, triangles: 0, bytes: 0, missingActions: [],
    clips: names.map((name) => ({ name, action: name, variant: 0, type: 'base', overlay: false, frameCount: 30, frameRate: 30, durationSeconds: 1 })),
    actions: names.map((name) => ({ action: name, variant: 0, clip: name })) }
}
const rig = rigWith('reload_full', 'reload_empty', 'reload_enter', 'melee_strike_1', 'fire_1')
/** A one-message reload episode starting at frame `t`. */
const ep = (t: number, empty: boolean | null = null): ReloadEpisode => ({ stages: [{ t, cut: false }], empty })
function events(): FirstPersonFrameEvents {
  return { reloads: [ep(10)], strikes: [], shots: [], grenades: [], weaponSwitches: [], sprints: [], slides: [], crouches: [], jumps: [], falls: [], climbs: [], usages: [], gait: { weight: 0, phase: 0 }, frame: 12, fps: 10, reloadValid: () => true }
}
function change(frame: number, before: string | null = 'a', after: string | null = 'b'): WeaponSwitch {
  return { frame, before, after }
}
const read = (r: FirstPersonRig, e: FirstPersonFrameEvents) => firstPersonPose(r, e, newFirstPersonPose())

describe('first-person walk/run sway', () => {
  const walker = rigWith('moving', 'sprint_loop')
  it('adds the moving overlay at the stride phase, scaled by how much the player moves', () => {
    const e = { ...events(), reloads: [], gait: { weight: 0.5, phase: 2.25 } }
    const p = read(walker, e)
    expect(p.move?.action).toBe('moving')
    expect(p.moveTime).toBeCloseTo(0.25)
    expect(p.moveWeight).toBeCloseTo(0.5)
  })
  it('plays the variant the live switch names, variant 0 when the rig lacks it', () => {
    const two: FirstPersonRig = { ...walker, clips: [...walker.clips, { ...walker.clips[0], name: 'moving:1', variant: 1 }],
      actions: [...walker.actions, { action: 'moving', variant: 1, clip: 'moving:1' }] }
    const w = window as { __it3dMoveVariant?: number }
    try {
      w.__it3dMoveVariant = 1
      expect(read(two, { ...events(), reloads: [], gait: { weight: 1, phase: 0 } }).move?.name).toBe('moving:1')
      w.__it3dMoveVariant = 2
      expect(read(two, { ...events(), reloads: [], gait: { weight: 1, phase: 0 } }).move?.name).toBe('moving')
    } finally {
      delete w.__it3dMoveVariant
    }
  })
  it('stands still, sprints or jumps without it', () => {
    expect(read(walker, { ...events(), gait: { weight: 0, phase: 0 } }).move).toBeNull()
    expect(read(walker, { ...events(), reloads: [], sprints: [{ t0: 0, t1: 30 }], gait: { weight: 1, phase: 0 } }).move).toBeNull()
    expect(read(walker, { ...events(), jumps: [{ t0: 10, t1: 20 }], gait: { weight: 1, phase: 0 } }).move).toBeNull()
  })
})

describe('first-person landing off a ledge', () => {
  const lander = rigWith('jump', 'land_soft', 'land_hard', 'slide_loop', 'moving')
  const at = (frame: number, more: Partial<FirstPersonFrameEvents> = {}) =>
    read(lander, { ...events(), reloads: [], falls: [{ t0: 10, t1: 17 }], frame, ...more })
  it('lands a fall with no jump, without a takeoff', () => {
    expect(at(14).base).toBeNull()
    expect(at(19).base?.action).toBe('land_soft')
  })
  it('lands a long fall hard', () => {
    expect(at(25, { falls: [{ t0: 10, t1: 22 }] }).base?.action).toBe('land_hard')
  })
  it('keeps a drop slide: a slide started in the air takes no landing', () => {
    const slides = [{ t0: 15, t1: 30 }]
    expect(at(19, { slides }).base?.action).toBe('slide_loop')
    // a jump's landing gives way to its slide too
    expect(at(19, { falls: [], jumps: [{ t0: 10, t1: 17 }], slides }).base?.action).toBe('slide_loop')
  })
  it('drops the walk sway in the air', () => {
    expect(at(14, { gait: { weight: 1, phase: 0 } }).move).toBeNull()
  })
})

describe('first-person actions', () => {
  it('plays the reload then ends it', () => {
    const e = events()
    expect(read(rig, e).base?.action).toBe('reload_full')
    expect(read(rig, e).baseTime).toBeCloseTo(0.2)
    e.frame = 20
    expect(read(rig, e).base).toBeNull()
  })
  it('cancels the reload after a weapon change or a shot', () => {
    const e = events()
    e.reloadValid = () => false
    expect(read(rig, e).base).toBeNull()
    e.reloadValid = () => true
    e.shots = [11]
    expect(read(rig, e).base).toBeNull()
  })
  it('plays the repulsor use clip from its activation frame, over the reload, under a melee strike', () => {
    const r = rigWith('reload_full', 'melee_strike_1', 'knockback:equipment_activate')
    const e = events(); e.usages = [{ frame: 11, action: 'knockback:equipment_activate' }]
    let pose = read(r, e)
    expect(pose.base?.action).toBe('knockback:equipment_activate')
    expect(pose.baseTime).toBeCloseTo(0.1)
    e.frame = 10.5
    expect(read(r, e).base?.action).toBe('reload_full')
    e.frame = 21.5
    expect(read(r, e).base).toBeNull()
    e.frame = 12; e.strikes = [11.5]
    pose = read(r, e)
    expect(pose.base?.action).toBe('melee_strike_1')
  })
  it('plays nothing for a use whose clip the rig lacks (library built before the clip existed)', () => {
    const e = events(); e.reloads = []; e.usages = [{ frame: 11, action: 'knockback:equipment_activate' }]
    expect(read(rig, e).base).toBeNull()
  })
  it('gives priority to the melee strike', () => {
    const e = events(); e.strikes = [11]
    expect(read(rig, e).base?.action).toBe('melee_strike_1')
  })
  it('the melee strike starts at full weight and cuts the shot that precedes it', () => {
    const e = events(); e.reloads = []; e.shots = [10]; e.strikes = [11.5]
    const pose = read(rig, e)
    expect(pose.base?.action).toBe('melee_strike_1')
    expect(pose.baseWeight).toBe(1)
    expect(pose.fire).toBeNull()
  })
  it('a shot given after the melee strike plays back on top of it', () => {
    const e = events(); e.reloads = []; e.strikes = [10]; e.shots = [11]
    const pose = read(rig, e)
    expect(pose.base?.action).toBe('melee_strike_1')
    expect(pose.fire?.action).toBe('fire_1')
  })
  it('restarts the shot animation at the latest event', () => {
    const e = events(); e.shots = [10, 11]
    expect(read(rig, e).fireTime).toBeCloseTo(0.1)
    e.frame = 10.5
    expect(read(rig, e).fireTime).toBeCloseTo(0.05)
  })
  it('picks full, then empty, then enter', () => {
    const e = events()
    for (const [names, expected] of [
      [['reload_full', 'reload_empty', 'reload_enter'], 'reload_full'],
      [['reload_empty', 'reload_enter'], 'reload_empty'], [['reload_enter'], 'reload_enter'],
    ] as const) expect(read(rigWith(...names), e).base?.action).toBe(expected)
  })
  it('gives the same pose when seeking backward', () => {
    const e = events(); const pose = newFirstPersonPose()
    const before = { ...firstPersonPose(rig, e, pose) }
    e.frame = 25; firstPersonPose(rig, e, pose)
    e.frame = 12
    expect(firstPersonPose(rig, e, pose)).toEqual(before)
  })
  it('ignores missing actions', () => {
    const e = events(); e.strikes = [11]; e.shots = [11]
    expect(read(rigWith(), e)).toEqual(newFirstPersonPose())
  })
  it('plays grenade and weapon change at their expected instants, in both directions', () => {
    const r = rigWith('throw_grenade', 'ready')
    const e = events(); e.reloads = []; e.grenades = [20]; e.weaponSwitches = [change(10)]
    e.frame = 12
    const before = read(r, e)
    expect(before.base?.action).toBe('ready'); expect(before.baseTime).toBeCloseTo(0.2)
    e.frame = 20
    expect(read(r, e).base?.action).toBe('throw_grenade'); expect(read(r, e).baseTime).toBeCloseTo(0.25)
    e.frame = 30; expect(read(r, e).base).toBeNull()
    e.frame = 12; expect(read(r, e)).toEqual(before)
    e.frame = 7; expect(read(r, e).base).toBeNull()
    e.frame = 20; expect(read(rigWith(), e).base).toBeNull()
  })

  describe('held weapon change: holster then draw', () => {
    // Rig for the outgoing weapon (A): 1 s holster; rig for the incoming one (B): 1 s draw.
    const rigA = rigWith('put_away', 'ready', 'fire_1', 'throw_grenade', 'reload_full', 'melee_strike_1')
    const rigB = rigWith('ready', 'fire_1')
    const eChange = () => { const e = events(); e.reloads = []; e.weaponSwitches = [change(100)]; return e }
    it('plays the outgoing weapon holster before the change, the draw after', () => {
      const e = eChange()
      e.frame = 89.99; expect(read(rigA, e).base).toBeNull()
      e.frame = 90; expect(read(rigA, e).base?.action).toBe('put_away'); expect(read(rigA, e).baseTime).toBe(0)
      e.frame = 95; expect(read(rigA, e).base?.action).toBe('put_away'); expect(read(rigA, e).baseTime).toBeCloseTo(0.5)
      e.frame = 100; expect(read(rigB, e).base?.action).toBe('ready'); expect(read(rigB, e).baseTime).toBe(0)
      e.frame = 105; expect(read(rigB, e).base?.action).toBe('ready'); expect(read(rigB, e).baseTime).toBeCloseTo(0.5)
      e.frame = 110; expect(read(rigB, e).base).toBeNull()
      // Seeking backward gives back the same frame.
      e.frame = 95; const before = read(rigA, e)
      e.frame = 105; read(rigB, e); e.frame = 95
      expect(read(rigA, e)).toEqual(before)
    })
    it('fades the holster in at the start and the draw out at its end', () => {
      const e = eChange()
      e.frame = 90; expect(read(rigA, e).baseWeight).toBe(0)
      e.frame = 90.5; expect(read(rigA, e).baseWeight).toBeCloseTo(0.5)
      e.frame = 95; expect(read(rigA, e).baseWeight).toBe(1)
      e.frame = 99.95; expect(read(rigA, e).baseWeight).toBe(1)
      e.frame = 100; expect(read(rigB, e).baseWeight).toBe(1)
      e.frame = 100.5; expect(read(rigB, e).baseWeight).toBe(1)
      e.frame = 101; expect(read(rigB, e).baseWeight).toBe(1)
      e.frame = 101.95; expect(read(rigB, e).baseWeight).toBe(1)
      e.frame = 109.5; expect(read(rigB, e).baseWeight).toBeCloseTo(0.5)
    })
    it('keeps the shot animation over the holster', () => {
      const e = eChange(); e.frame = 95; e.shots = [95]
      const pose = read(rigA, e)
      expect(pose.base?.action).toBe('put_away')
      expect(pose.fire?.action).toBe('fire_1'); expect(pose.fireTime).toBe(0); expect(pose.fireWeight).toBe(1)
    })
    it('keeps other actions\' priority during the holster', () => {
      const e = eChange(); e.frame = 95
      e.strikes = [94]; expect(read(rigA, e).base?.action).toBe('melee_strike_1')
      e.strikes = []; e.reloads = [ep(94)]; expect(read(rigA, e).base?.action).toBe('reload_full')
      e.reloads = []; e.grenades = [95]; expect(read(rigA, e).base?.action).toBe('throw_grenade')
      e.grenades = []; expect(read(rigA, e).base?.action).toBe('put_away')
    })
    it('does not holster without an outgoing weapon or without a clip, and plays nothing without a ready clip', () => {
      const eSpawn = eChange(); eSpawn.weaponSwitches = [change(100, null, 'b')]; eSpawn.frame = 95
      expect(read(rigA, eSpawn).base).toBeNull()
      const eNoClip = eChange(); eNoClip.frame = 95
      expect(read(rigWith('ready'), eNoClip).base).toBeNull()
      const eB = eChange(); eB.frame = 95
      expect(read(rigA, eB).base?.action).toBe('put_away')
      eB.frame = 100.5
      expect(read(rigWith('fire_1'), eB).base).toBeNull()
    })
    it('does not holster if the outgoing weapon\'s draw has not finished', () => {
      const eRecent = eChange(); eRecent.weaponSwitches = [change(99, 'c', 'a'), change(100, 'a', 'b')]; eRecent.frame = 99.5
      expect(read(rigA, eRecent).base?.action).toBe('ready')
      const eDone = eChange(); eDone.weaponSwitches = [change(90, 'c', 'a'), change(100, 'a', 'b')]; eDone.frame = 99.5
      expect(read(rigA, eDone).base?.action).toBe('put_away')
      const eOther = eChange(); eOther.weaponSwitches = [change(99, 'c', 'd'), change(100, 'a', 'b')]; eOther.frame = 99.5
      expect(read(rigA, eOther).base?.action).toBe('put_away')
    })
    it('shifts both phases of the change by their offset', () => {
      const r = rigWith('put_away', 'ready')
      const weaponSwitches = [change(100)]
      expect(weaponSwitchPhase(r, weaponSwitches, 95, 10)?.phase).toBe('holster')
      expect(weaponSwitchPhase(r, weaponSwitches, 91, 10, 0.2)).toBeNull()
      const shiftedHolster = weaponSwitchPhase(r, weaponSwitches, 95, 10, 0.2)
      expect(shiftedHolster?.phase).toBe('holster'); expect(shiftedHolster?.time).toBeCloseTo(0.3); expect(shiftedHolster?.weight).toBe(1)
      const shiftedReady = weaponSwitchPhase(r, weaponSwitches, 105, 10, 0.2)
      expect(shiftedReady?.phase).toBe('ready'); expect(shiftedReady?.time).toBeCloseTo(0.3); expect(shiftedReady?.weight).toBe(1)
      const lateHolster = weaponSwitchPhase(r, weaponSwitches, 100.5, 10, 0.2)
      expect(lateHolster?.phase).toBe('holster'); expect(lateHolster?.time).toBeCloseTo(0.85); expect(lateHolster?.weight).toBe(1)
      expect(weaponSwitchPhase(r, weaponSwitches, 102, 10, 0.2)).toEqual({ phase: 'ready', time: 0, weight: 1 })
      expect(weaponSwitchPhase(r, weaponSwitches, 100.5, 10)).toEqual({ phase: 'ready', time: 0.05, weight: 1 })
      expect(weaponSwitchPhase(r, weaponSwitches, 95, 10, WEAPON_SWITCH_OFFSET)).toEqual({ phase: 'holster', time: 0.5, weight: 1 })
    })
    it('does not play a shot or reload of the holstered weapon on the incoming one', () => {
      const e = eChange(); e.shots = [99]; e.reloads = [ep(98)]; e.frame = 103
      const pose = read(rigB, e)
      expect(pose.base?.action).toBe('ready'); expect(pose.baseWeight).toBe(1); expect(pose.fire).toBeNull()
      e.shots = [99, 102]
      expect(read(rigB, e).fire?.action).toBe('fire_1')
    })
    it('stays a pure function of the frame', () => {
      const e = eChange(); const pose = newFirstPersonPose()
      e.frame = 95; const before = { ...firstPersonPose(rigA, e, pose) }
      e.frame = 120; firstPersonPose(rigB, e, pose)
      e.frame = 95; expect(firstPersonPose(rigA, e, pose)).toEqual(before)
    })
  })
  it('loops the sprint, respects shots, and stays deterministic', () => {
    const r = rigWith('sprint_loop'); const e = events()
    e.reloads = []; e.sprints = [{ t0: 10, t1: 40 }]; e.frame = 23
    const before = read(r, e)
    expect(before.base?.action).toBe('sprint_loop'); expect(before.baseTime).toBeCloseTo(0.3)
    // The loop fades out over 0.15 s after the interval's end (the sprint-exit blend).
    e.frame = 41; expect(read(r, e).base?.action).toBe('sprint_loop'); expect(read(r, e).baseWeight).toBeCloseTo(1 / 3)
    e.frame = 42.5; expect(read(r, e).base).toBeNull()
    e.frame = 23; expect(read(r, e)).toEqual(before)
    e.shots = [21]; expect(read(r, e).base).toBeNull()
    e.shots = []; expect(read(rigWith(), e).base).toBeNull()
    e.frame = 9; expect(read(r, e).base).toBeNull()
  })
  it('a 0.05 s sprint reaches full weight and is gone at t1 + fade', () => {
    const r = rigWith('sprint_loop'); const e = events()
    e.reloads = []; e.sprints = [{ t0: 10, t1: 10.5 }]
    e.frame = 10; expect(read(r, e).baseWeight).toBe(0)
    e.frame = 11; expect(read(r, e).base?.action).toBe('sprint_loop'); expect(read(r, e).baseWeight).toBeCloseTo(1)
    e.frame = 12; expect(read(r, e).baseWeight).toBe(0)
  })
  it('plays sprint transitions according to the frames, even when seeking backward', () => {
    const r = rigWith('sprint_enter', 'sprint_loop', 'sprint_exit'); const e = events()
    e.reloads = []; e.sprints = [{ t0: 10, t1: 40 }]
    e.frame = 10; expect(read(r, e).base?.action).toBe('sprint_enter'); expect(read(r, e).baseTime).toBe(0)
    e.frame = 15; const middle = read(r, e); expect(middle.baseTime).toBeCloseTo(0.5)
    e.frame = 20; expect(read(r, e).base?.action).toBe('sprint_loop')
    e.frame = 41; expect(read(r, e).base?.action).toBe('sprint_exit'); expect(read(r, e).baseTime).toBe(0)
    e.frame = 46; expect(read(r, e).baseTime).toBeCloseTo(0.5)
    e.frame = 51; expect(read(r, e).base).toBeNull()
    e.frame = 15; expect(read(r, e)).toEqual(middle)
  })
  it('fades an interrupted entry toward idle then the exit', () => {
    const r = rigWith('sprint_enter', 'sprint_loop', 'sprint_exit'); const e = events()
    e.reloads = []; e.sprints = [{ t0: 10, t1: 12 }]
    e.frame = 12.5; expect(read(r, e).base?.action).toBe('sprint_enter'); expect(read(r, e).baseWeight).toBeLessThan(0.5)
    e.frame = 13; expect(read(r, e).base?.action).toBe('sprint_exit'); expect(read(r, e).baseWeight).toBe(0)
    e.frame = 13.75; expect(read(r, e).baseWeight).toBeCloseTo(0.5)
  })
  it('keeps the priority of other actions during transitions', () => {
    const r = rigWith('sprint_enter', 'sprint_loop', 'sprint_exit', 'reload_full', 'melee_strike_1', 'fire_1')
    const e = events(); e.sprints = [{ t0: 10, t1: 40 }]; e.frame = 12
    expect(read(r, e).base?.action).toBe('reload_full')
    e.strikes = [11]; expect(read(r, e).base?.action).toBe('melee_strike_1')
    e.reloads = []; e.strikes = []; e.shots = [11]; expect(read(r, e).base).toBeNull()
  })
  it('plays the slide: entry, loop, exit, then nothing', () => {
    const r = rigWith('slide_enter', 'slide_loop', 'slide_exit')
    const e = events(); e.reloads = []; e.slides = [{ t0: 10, t1: 40 }]
    e.frame = 11
    let pose = read(r, e)
    expect(pose.base?.action).toBe('slide_enter'); expect(pose.baseTime).toBeCloseTo(0.1); expect(pose.baseWeight).toBe(1)
    e.frame = 25
    pose = read(r, e)
    expect(pose.base?.action).toBe('slide_loop'); expect(pose.baseTime).toBeCloseTo(0.5); expect(pose.baseWeight).toBe(1)
    e.frame = 42
    pose = read(r, e)
    expect(pose.base?.action).toBe('slide_exit'); expect(pose.baseTime).toBeCloseTo(0.2); expect(pose.baseWeight).toBe(1)
    e.frame = 50.5
    expect(read(r, e).base).toBeNull()
    e.frame = 49.99
    expect(read(r, e).baseWeight).toBeLessThan(0.1)
  })
  it('fades the slide loop in over 0.15 s and out after the interval with no entry or exit', () => {
    const r = rigWith('slide_loop')
    const e = events(); e.reloads = []; e.slides = [{ t0: 10, t1: 40 }]
    e.frame = 11.5
    expect(read(r, e).baseWeight).toBeCloseTo(0.15 / 0.15)
    e.frame = 10.15
    expect(read(r, e).baseWeight).toBeCloseTo(0.015 / 0.15)
    // The fade-out starts at the interval's end.
    e.frame = 39.85
    expect(read(r, e).baseWeight).toBeCloseTo(1)
    e.frame = 40.75
    expect(read(r, e).baseWeight).toBeCloseTo(0.5)
    e.frame = 41.5
    expect(read(r, e).base).toBeNull()
  })
  it('the slide wins over the sprint and gets cut by a shot', () => {
    const r = rigWith('sprint_loop', 'slide_enter', 'slide_loop', 'slide_exit')
    const e = events(); e.reloads = []; e.sprints = [{ t0: 0, t1: 50 }]; e.slides = [{ t0: 10, t1: 40 }]
    e.frame = 23
    expect(read(r, e).base?.action).toBe('slide_loop')
    e.shots = [22]
    expect(read(r, e).base).toBeNull()
    e.shots = []; e.frame = 42
    expect(read(r, e).base?.action).toBe('slide_exit')
  })
  it('without slide_loop, the slide leaves the behavior as is', () => {
    const r = rigWith('sprint_loop', 'slide_enter', 'slide_exit')
    const e = events(); e.reloads = []; e.sprints = [{ t0: 0, t1: 50 }]; e.slides = [{ t0: 10, t1: 40 }]
    e.frame = 23
    expect(read(r, e).base?.action).toBe('sprint_loop')
    const e2 = events(); e2.reloads = []; e2.slides = [{ t0: 10, t1: 40 }]
    e2.frame = 23
    expect(read(r, e2).base).toBeNull()
  })
  it('the melee strike covers the slide', () => {
    const r = rigWith('melee_strike_1', 'slide_enter', 'slide_loop', 'slide_exit')
    const e = events(); e.reloads = []; e.slides = [{ t0: 10, t1: 40 }]; e.strikes = [22]; e.frame = 23
    expect(read(r, e).base?.action).toBe('melee_strike_1')
  })
  it('respects the priority of melee, reload, grenade, change, sprint', () => {
    const r = rigWith('melee_strike_1', 'reload_full', 'throw_grenade', 'ready', 'sprint_loop')
    const e = events(); e.frame = 12; e.strikes = [10]; e.grenades = [12]; e.weaponSwitches = [change(10)]; e.sprints = [{ t0: 0, t1: 40 }]
    expect(read(r, e).base?.action).toBe('melee_strike_1')
    e.strikes = []; expect(read(r, e).base?.action).toBe('reload_full')
    e.reloads = []; expect(read(r, e).base?.action).toBe('throw_grenade')
    e.grenades = []; expect(read(r, e).base?.action).toBe('ready')
    e.weaponSwitches = []; expect(read(r, e).base?.action).toBe('sprint_loop')
  })

  it('plays jump and landings at their bounds', () => {
    const r = rigWith('jump', 'land_soft', 'land_hard'); const e = events()
    e.reloads = []; e.jumps = [{ t0: 10, t1: 15 }]
    for (const [f, action, time] of [[10, 'jump', 0], [13, 'jump', 0.3], [16, 'land_soft', 0], [21, 'land_soft', 0.5], [26, null, 0]] as const) {
      e.frame = f; expect(read(r, e).base?.action ?? null).toBe(action); expect(read(r, e).baseTime).toBeCloseTo(time)
    }
    e.jumps = [{ t0: 10, t1: 24 }]
    for (const [f, action] of [[25, 'land_hard'], [30, 'land_hard'], [35, null]] as const) {
      e.frame = f; expect(read(r, e).base?.action ?? null).toBe(action)
    }
  })
  it('plays a climb once during its interval', () => {
    const r = rigWith('clamber'); const e = events(); e.reloads = []; e.climbs = [{ t0: 10, t1: 40 }]
    for (const [f, action] of [[10, 'clamber'], [15, 'clamber'], [20, null], [41, null]] as const) {
      e.frame = f; expect(read(r, e).base?.action ?? null).toBe(action)
    }
  })
  it('loops or holds crouch with the sprint\'s fades', () => {
    const r = rigWith('crouch'); const e = events(); e.reloads = []; e.crouches = [{ t0: 10, t1: 40 }]
    for (const [f, action] of [[10, 'crouch'], [25, 'crouch'], [41, null]] as const) {
      e.frame = f; expect(read(r, e).base?.action ?? null).toBe(action)
    }
    e.frame = 10.75; expect(read(r, e).baseWeight).toBeCloseTo(0.5)
    e.frame = 39.25; expect(read(r, e).baseWeight).toBeCloseTo(0.5)
    e.frame = 25; expect(read(r, e).baseTime).toBeCloseTo(0.5)
    const pose = rigWith('crouch'); pose.clips[0].frameCount = 2; expect(read(pose, e).baseTime).toBe(0)
  })
  it('respects the priority of movements and the reload', () => {
    const r = rigWith('crouch', 'sprint_loop', 'slide_loop', 'jump', 'clamber', 'reload_full')
    const e = events(); e.frame = 12; e.reloads = []; e.crouches = [{ t0: 0, t1: 40 }]; e.sprints = [{ t0: 0, t1: 40 }]
    expect(read(r, e).base?.action).toBe('sprint_loop')
    e.sprints = []; e.slides = [{ t0: 10, t1: 40 }]; expect(read(r, e).base?.action).toBe('slide_loop')
    e.slides = []; e.sprints = [{ t0: 0, t1: 40 }]; e.jumps = [{ t0: 10, t1: 20 }]; expect(read(r, e).base?.action).toBe('jump')
    e.climbs = [{ t0: 10, t1: 20 }]; expect(read(r, e).base?.action).toBe('clamber')
    e.reloads = [ep(10)]; expect(read(r, e).base?.action).toBe('reload_full')
  })
  it('cuts each movement on a shot and keeps the fallback with no clip', () => {
    for (const [action, field, interval, frame] of [
      ['crouch', 'crouches', { t0: 10, t1: 40 }, 12], ['jump', 'jumps', { t0: 10, t1: 15 }, 12],
      ['land_soft', 'jumps', { t0: 10, t1: 15 }, 17], ['land_hard', 'jumps', { t0: 0, t1: 15 }, 17],
      ['clamber', 'climbs', { t0: 10, t1: 40 }, 12],
    ] as const) {
      const e = events(); e.reloads = []; e[field] = [interval]; e.frame = frame
      expect(read(rigWith(action), e).base?.action).toBe(action); expect(read(rigWith(), e).base).toBeNull()
      e.shots = [frame - 1]; expect(read(rigWith(action), e).base).toBeNull()
      e.shots = [frame - 3]; expect(read(rigWith(action), e).base?.action).toBe(action)
    }
  })
  it('uses the airborne sprint then resumes the grounded sprint', () => {
    const r = rigWith('sprint_loop', 'sprint_loop_airborne'); const e = events()
    e.reloads = []; e.sprints = [{ t0: 0, t1: 40 }]; e.jumps = [{ t0: 10, t1: 15 }]; e.frame = 12
    expect(read(r, e).base?.action).toBe('sprint_loop_airborne'); expect(read(rigWith('sprint_loop'), e).base?.action).toBe('sprint_loop')
    e.frame = 16; expect(read(r, e).base?.action).toBe('sprint_loop')
  })

})

describe('a draw gives way at its frame events (the CTF flag, jmad 34bf179a)', () => {
  // ready_initial [48]: 67 frames at 30, allow_sprint_interrupt 25 (0.833 s), allow_interruption 28 (0.933 s);
  // throw_weapon [60]: 35 frames, primary_keyframe 8 (0.267 s).
  const clip = (name: string, frameCount: number, events?: { name: string; frame: number }[]) =>
    ({ name, action: name, variant: 0, type: 'base', overlay: false, frameCount, frameRate: 30, durationSeconds: frameCount / 30, events })
  const flag = (withEvents: boolean): FirstPersonRig => {
    const clips = [
      clip('ready_initial', 67, withEvents ? [{ name: 'allow_sprint_interrupt', frame: 25 }, { name: 'allow_interruption', frame: 28 }] : undefined),
      clip('sprint_loop', 30), clip('crouch', 30), clip('fire_1', 6),
      clip('throw_weapon', 35, withEvents ? [{ name: 'primary_keyframe', frame: 8 }] : undefined),
    ]
    return { file: '', bones: 0, triangles: 0, bytes: 0, missingActions: [], clips, actions: clips.map((c) => ({ action: c.name, variant: 0, clip: c.name })) }
  }
  const take = change(100, 'a', 'flag')
  const at = (frame: number, extra: Partial<FirstPersonFrameEvents>) =>
    ({ ...events(), reloads: [], weaponSwitches: [take], fps: 30, frame, ...extra })

  it('holds the draw before allow_sprint_interrupt, then gives way to the sprint', () => {
    const sprints = [{ t0: 105, t1: 200 }]
    expect(read(flag(true), at(110, { sprints })).base?.name).toBe('ready_initial')
    expect(read(flag(true), at(124, { sprints })).base?.name).toBe('ready_initial')
    expect(read(flag(true), at(126, { sprints })).base?.name).toBe('sprint_loop')
  })
  it('gives way to another action only from allow_interruption', () => {
    const crouches = [{ t0: 105, t1: 200 }]
    expect(read(flag(true), at(126, { crouches })).base?.name).toBe('ready_initial')
    expect(read(flag(true), at(129, { crouches })).base?.name).toBe('crouch')
  })
  it('crossfades the cut draw out over its own exit fade while the sprint comes in', () => {
    // The take at 100, a sprint from 128 (after allow_sprint_interrupt at 125): cut at 128.
    const sprints = [{ t0: 128, t1: 200 }]
    const before = read(flag(true), at(127, { sprints }))
    expect(before.base?.name).toBe('ready_initial')
    expect(before.outgoing).toBeNull()
    const cut = read(flag(true), at(128, { sprints }))
    expect(cut.base?.name).toBe('sprint_loop')
    expect(cut.outgoing?.name).toBe('ready_initial')
    expect(cut.outgoingTime).toBeCloseTo(28 / 30)
    expect(cut.outgoingWeight).toBeCloseTo(1)
    const mid = read(flag(true), at(129, { sprints }))
    expect(mid.outgoingTime).toBeCloseTo(29 / 30)
    expect(mid.outgoingWeight).toBeCloseTo(2 / 3)
    // 0.1 s (3 frames at 30) after the cut the draw is gone.
    expect(read(flag(true), at(131, { sprints })).outgoing).toBeNull()
  })
  it('does not come back once cut', () => {
    expect(read(flag(true), at(140, { sprints: [{ t0: 105, t1: 130 }] })).base?.name).not.toBe('ready_initial')
  })
  it('lets a shot after allow_interruption cut the draw', () => {
    const p = read(flag(true), at(135, { shots: [131] }))
    expect(p.base).toBeNull()
    expect(p.fire?.name).toBe('fire_1')
    expect(read(flag(true), at(125, { shots: [120] })).base?.name).toBe('ready_initial')
  })
  it('holds a clip with no frame events to its end, as before', () => {
    expect(read(flag(false), at(126, { sprints: [{ t0: 105, t1: 200 }] })).base?.name).toBe('ready_initial')
  })
  it('finds the cut frame from the events', () => {
    const draw = flag(true).clips[0]
    const none = { ...events(), reloads: [], fps: 30 }
    expect(givesWayAt(draw, 100, { ...none, sprints: [{ t0: 90, t1: 200 }] })).toBe(125)
    expect(givesWayAt(draw, 100, { ...none, jumps: [{ t0: 110, t1: 140 }] })).toBe(128)
    expect(givesWayAt(draw, 100, { ...none, jumps: [{ t0: 110, t1: 120 }] })).toBe(Infinity)
    expect(givesWayAt(draw, 100, { ...none, sprints: [{ t0: 180, t1: 200 }] })).toBe(Infinity)
  })
  it('starts the throw so the flag leaves the hand on the drop frame', () => {
    const throwClip = flag(true).clips[4]
    const switches = [take, { frame: 200, before: 'flag', after: 'a', thrown: true }]
    expect(throwPhase(throwClip, switches, 191, 30)).toBeNull()
    expect(throwPhase(throwClip, switches, 192, 30)?.time).toBeCloseTo(0)
    expect(throwPhase(throwClip, switches, 199, 30)?.time).toBeCloseTo(7 / 30)
    expect(throwPhase(throwClip, switches, 199, 30)?.released).toBe(false)
    expect(throwPhase(throwClip, [take, change(200, 'flag', 'a')], 195, 30)).toBeNull()
    const p = read(flag(true), at(195, { weaponSwitches: switches }))
    expect(p.base?.name).toBe('throw_weapon')
    expect(p.baseTime).toBeCloseTo(3 / 30)
  })
  // The throw released at 200: the clip started at 192 (keyframe 8) and runs its 35 frames to 227.
  const thrownAt = (switches: WeaponSwitch[]) => {
    const flagRig = flag(true)
    const clipOf = (key: string) => (key === 'flag' ? flagRig.clips[4] : null)
    return { flagRig, clipOf, switches }
  }
  it('keeps the flag rig through the follow-through, the flag released', () => {
    const { flagRig, clipOf, switches } = thrownAt([take, { frame: 200, before: 'flag', after: 'a', thrown: true }])
    // 0.5 s after the drop: still the throw on the flag rig, past its release.
    const half = throwPhase(flagRig.clips[4], switches, 215, 30)
    expect(half?.released).toBe(true)
    expect(half?.time).toBeCloseTo(23 / 30)
    expect(thrownShown(switches, 215, 30, clipOf)?.key).toBe('flag')
    const p = read(flagRig, at(215, { weaponSwitches: switches, throwClipOf: clipOf }))
    expect(p.base?.name).toBe('throw_weapon')
    expect(p.baseTime).toBeCloseTo(23 / 30)
    // The window ends with the clip: the next rig takes over.
    expect(thrownShown(switches, 226, 30, clipOf)?.key).toBe('flag')
    expect(thrownShown(switches, 227, 30, clipOf)).toBeNull()
  })
  it('starts the next draw when the throw ends, not on the drop frame', () => {
    const { clipOf, switches } = thrownAt([take, { frame: 200, before: 'flag', after: 'a', thrown: true }])
    const next = rigWith('ready')
    expect(drawFrame(switches[1], null, 30, clipOf)).toBe(227)
    expect(weaponSwitchPhase(next, switches, 210, 30, 0, clipOf)).toBeNull()
    expect(weaponSwitchPhase(next, switches, 227, 30, 0, clipOf)).toMatchObject({ phase: 'ready', time: 0 })
    // Without the rig index the draw keeps the change's frame.
    expect(weaponSwitchPhase(next, switches, 200, 30)).toMatchObject({ phase: 'ready', time: 0 })
  })
  it('gives way at allow_interruption when the throw has one after its release', () => {
    const c = { ...flag(true).clips[4], events: [{ name: 'primary_keyframe', frame: 8 }, { name: 'allow_interruption', frame: 20 }] }
    expect(throwWindow(c, 200, 30)).toEqual({ start: 192, end: 212 })
  })
  it('cuts the follow-through at a regrab, whose draw plays from its own frame', () => {
    const { flagRig, clipOf, switches } = thrownAt([take, { frame: 200, before: 'flag', after: 'a', thrown: true }, change(210, 'a', 'flag')])
    expect(thrownShown(switches, 209, 30, clipOf)?.key).toBe('flag')
    expect(thrownShown(switches, 210, 30, clipOf)).toBeNull()
    expect(throwPhase(flagRig.clips[4], switches, 210, 30)).toBeNull()
    expect(read(flagRig, at(212, { weaponSwitches: switches, throwClipOf: clipOf })).base?.name).toBe('ready_initial')
  })
})
