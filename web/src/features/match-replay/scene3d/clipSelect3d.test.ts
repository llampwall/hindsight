// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { fakeClip, motionCatalog } from '../test/spartanClips'
import { SpartanClips, type SpartanClip } from './clips3d'
import { newClipMix, type ClipMix } from './clipSample3d'
import {
  ACTION_FADE_IN,
  dirWeights,
  FLAG_THROW_CLIP,
  FLAG_THROW_RELEASE,
  flagThrowAt,
  IDLE_BELOW,
  LAND_SECONDS,
  MELEE_IMPACT,
  mixStride,
  MOVE_FULL,
  phaseTime,
  selectClips,
  STANCE_FADE,
  THROW_RELEASE,
  wrap180,
  type MotionInput,
  type MotionStances,
} from './clipSelect3d'

const CAT = motionCatalog()
/** `motionCatalog`'s eight directions and their angle (degrees, + = left). */
const DIRS: readonly (readonly [string, number])[] = [
  ['front', 0], ['frontleft', 45], ['left', 90], ['backleft', 135],
  ['back', 180], ['backright', -135], ['right', -90], ['frontright', -45],
]
const NONE: MotionStances = { crouch: [], sprint: [], slide: [], clamber: [], jump: [] }
const FPS = 10

function input(over: Partial<MotionInput> = {}): MotionInput {
  return {
    frame: 100,
    fps: FPS,
    weapon: 'rifle',
    gait: { speed: 0, rel: 0, phase: 0 },
    stances: NONE,
    events: { melee: [], grenade: [], reload: [], swaps: [] },
    ...over,
  }
}

/** layers: the base layers (name -> weight, time), weights summed by name. */
function base(mix: ClipMix): Map<string, { weight: number; time: number }> {
  const out = new Map<string, { weight: number; time: number }>()
  for (const l of mix.base.slice(0, mix.baseCount)) {
    const name = l.clip?.name ?? ''
    const prev = out.get(name)
    out.set(name, { weight: (prev?.weight ?? 0) + l.weight, time: l.time })
  }
  return out
}
const over = (mix: ClipMix) => mix.over.slice(0, mix.overCount).map((l) => ({ name: l.clip?.name, time: l.time, weight: l.weight }))
const total = (mix: ClipMix) => mix.base.slice(0, mix.baseCount).reduce((s, l) => s + l.weight, 0)
const select = (q: MotionInput) => selectClips(q, CAT, newClipMix())

describe('selectClips : locomotion', () => {
  it('stationary: idle alone, timed to the frame; aboard too', () => {
    const m = select(input({ gait: { speed: IDLE_BELOW / 2, rel: 0, phase: 3 } }))
    expect([...base(m).keys()]).toEqual(['combat:rifle:idle'])
    expect(base(m).get('combat:rifle:idle')?.time).toBeCloseTo(10)
    expect([...base(select(input({ gait: null }))).keys()]).toEqual(['combat:rifle:idle'])
  })

  it('the weights sum to 1 in every state', () => {
    for (const speed of [0, 0.3, 0.8, 1.2, 2, 3]) {
      for (const rel of [0, 30, 100, -170]) expect(total(select(input({ gait: { speed, rel, phase: 1.3 } })))).toBeCloseTo(1, 9)
    }
  })

  it("walk, then run, blended by speed between the clips' own speeds", () => {
    const walkSpeed = 0.94 / (26 / 30)
    const runSpeed = 1.533 / (22 / 30)
    const at = (speed: number) => base(select(input({ gait: { speed, rel: 0, phase: 0 } })))
    expect(at(MOVE_FULL).get('combat:rifle:locomote_walk_front')?.weight).toBeCloseTo(1)
    expect(at(walkSpeed).get('combat:rifle:locomote_walk_front')?.weight).toBeCloseTo(1)
    const mid = at((walkSpeed + runSpeed) / 2)
    expect(mid.get('combat:rifle:locomote_walk_front')?.weight).toBeCloseTo(0.5)
    expect(mid.get('combat:rifle:locomote_run_front')?.weight).toBeCloseTo(0.5)
    expect(at(runSpeed + 1).get('combat:rifle:locomote_run_front')?.weight).toBeCloseTo(1)
  })

  it("a moving clip's time comes from the phase: same phase, same time; reversed, reversed", () => {
    const clip = CAT.get('combat:rifle:locomote_run_front') as SpartanClip
    const t = (phase: number) => base(select(input({ gait: { speed: 2.1, rel: 0, phase } }))).get(clip.name)?.time ?? -1
    expect(t(4.2)).toBe(t(4.2))
    expect(t(4.2)).toBeCloseTo(phaseTime(clip, 4.2))
    // Phase advances with distance: a tenth of a cycle further, a tenth of a cycle of clip.
    expect(t(4.3) - t(4.2)).toBeCloseTo(0.1 * clip.cycle)
    expect(t(4.1) - t(4.2)).toBeCloseTo(-0.1 * clip.cycle)
    // No dependency on the frame: only the phase matters.
    const other = selectClips(input({ frame: 777, gait: { speed: 2.1, rel: 0, phase: 4.2 } }), CAT, newClipMix())
    expect(base(other).get(clip.name)?.time).toBe(t(4.2))
  })

  it('mixStride: the average stride of the moving layers', () => {
    expect(mixStride(select(input({ gait: { speed: 3, rel: 0, phase: 0 } })))).toBeCloseTo(1.533)
    expect(mixStride(select(input({ gait: { speed: 0, rel: 0, phase: 0 } })))).toBe(0)
  })
})

describe('selectClips : direction', () => {
  it('direction weights sum to 1 and are continuous across the eight sectors', () => {
    let prev: Map<string, number> | null = null
    for (let rel = -360; rel <= 360; rel += 0.5) {
      const p = dirWeights(CAT, 'rifle', 'run', rel)
      expect(p.wa + p.wb).toBeCloseTo(1, 12)
      const w = new Map<string, number>()
      if (p.a) w.set(p.a.name, (w.get(p.a.name) ?? 0) + p.wa)
      if (p.b) w.set(p.b.name, (w.get(p.b.name) ?? 0) + p.wb)
      if (prev) {
        for (const name of new Set([...w.keys(), ...prev.keys()])) {
          expect(Math.abs((w.get(name) ?? 0) - (prev.get(name) ?? 0))).toBeLessThan(0.5 / 45 + 1e-9)
        }
      }
      prev = w
    }
  })

  it('each sector takes its own clip, between two sectors the two neighbors', () => {
    for (const [d, a] of DIRS) {
      const p = dirWeights(CAT, 'rifle', 'run', a)
      expect(p.a?.name).toBe(`combat:rifle:locomote_run_${d}`)
      expect(p.wa).toBeCloseTo(1)
    }
    const p = dirWeights(CAT, 'rifle', 'run', 22.5)
    expect([p.a?.name, p.b?.name]).toEqual(['combat:rifle:locomote_run_front', 'combat:rifle:locomote_run_frontleft'])
    expect(p.wa).toBeCloseTo(0.5)
    expect(wrap180(190)).toBe(-170)
  })

  it('the pistol blends its four directions; the hammer keeps its forward advance and takes the rifle elsewhere', () => {
    const p = dirWeights(CAT, 'pistol', 'run', 45)
    expect([p.a?.name, p.b?.name]).toEqual(['combat:pistol:locomote_run_front', 'combat:pistol:locomote_run_left'])
    expect(p.wa).toBeCloseTo(0.5)
    expect(dirWeights(CAT, 'hammer', 'run', 0).a?.name).toBe('combat:hammer:locomote_run_front')
    expect(dirWeights(CAT, 'hammer', 'run', 90).a?.name).toBe('combat:rifle:locomote_run_left')
  })
})

describe('selectClips : postures', () => {
  const span = (t0: number, t1: number) => [{ t0, t1 }]
  const moving = { speed: 2.1, rel: 0, phase: 0.4 }

  it('sprint: faded from the start of the interval and after its end, a function of the frame', () => {
    const w = (frame: number) => base(select(input({ frame, gait: moving, stances: { ...NONE, sprint: span(100, 120) } }))).get('sprint:rifle:locomote')?.weight ?? 0
    expect(w(99)).toBe(0)
    expect(w(100)).toBe(0)
    expect(w(100 + (STANCE_FADE * FPS) / 2)).toBeCloseTo(0.5)
    expect(w(110)).toBeCloseTo(1)
    // The fade-out starts at the span's end (the sprint-exit blend).
    expect(w(120 + (STANCE_FADE * FPS) / 2)).toBeCloseTo(0.5)
    expect(w(120 + STANCE_FADE * FPS)).toBe(0)
    expect(w(125)).toBe(0)
    // Pure: the same frame, whatever the call order.
    expect(w(101)).toBe(w(101))
  })

  it('sprint: a 0.05 s sprint reaches full weight and is gone at t1 + fade', () => {
    const w = (frame: number) => base(select(input({ frame, gait: moving, stances: { ...NONE, sprint: span(100, 100.5) } }))).get('sprint:rifle:locomote')?.weight ?? 0
    expect(w(99)).toBe(0)
    expect(w(100)).toBe(0)
    expect(w(101)).toBeCloseTo(1)
    expect(w(100.5 + STANCE_FADE * FPS)).toBe(0)
  })

  it('crouched: idle and walk crouched, the rest standing during the fade', () => {
    const still = base(select(input({ frame: 110, gait: { speed: 0, rel: 0, phase: 0 }, stances: { ...NONE, crouch: span(100, 140) } })))
    expect(still.get('crouch:rifle:idle')?.weight).toBeCloseTo(1)
    const walk = base(select(input({ frame: 110, gait: { speed: 0.66, rel: 90, phase: 0 }, stances: { ...NONE, crouch: span(100, 140) } })))
    expect(walk.get('crouch:rifle:locomote_walk_left')?.weight).toBeCloseTo(1)
    const fading = base(select(input({ frame: 100.75, gait: { speed: 0, rel: 0, phase: 0 }, stances: { ...NONE, crouch: span(100, 140) } })))
    expect(fading.get('crouch:rifle:idle')?.weight).toBeCloseTo(0.5)
    expect(fading.get('combat:rifle:idle')?.weight).toBeCloseTo(0.5)
  })

  it('slide: the clip since the interval started, held at its end', () => {
    const m = base(select(input({ frame: 104, gait: moving, stances: { ...NONE, slide: span(100, 112) } })))
    expect(m.get('crouch:rifle:slide')?.weight).toBeCloseTo(1)
    expect(m.get('crouch:rifle:slide')?.time).toBeCloseTo(0.4)
  })

  it('clamber: entry then exit stretched over the interval', () => {
    const at = (frame: number) => base(select(input({ frame, gait: moving, stances: { ...NONE, clamber: span(100, 105) } })))
    expect(at(101.5).get('combat:rifle:clamber_enter')?.weight).toBeCloseTo(1)
    expect(at(101.5).get('combat:rifle:clamber_enter')?.time).toBeCloseTo((1.5 / 6 / (10 / 22)) * (9 / 30))
    expect(at(106).get('combat:rifle:clamber_exit')?.time).toBeCloseTo(11 / 30)
    expect(at(98).has('combat:rifle:clamber_enter')).toBe(false)
  })

  it('jump: airborne from the start, landing from the end, then locomotion returns', () => {
    const stances = { ...NONE, jump: span(100, 104) }
    const air = base(select(input({ frame: 103, gait: moving, stances })))
    expect(air.get('combat:rifle:airborne_arc')?.weight).toBeCloseTo(1)
    expect(air.get('combat:rifle:airborne_arc')?.time).toBeCloseTo(0.3)
    const land = base(select(input({ frame: 106, gait: moving, stances })))
    expect(land.get('combat:rifle:land_hard')?.time).toBeCloseTo(0.1)
    expect(land.get('combat:rifle:land_hard')?.weight).toBeGreaterThan(0.9)
    const after = base(select(input({ frame: 105 + LAND_SECONDS * FPS + 1, gait: moving, stances })))
    expect(after.has('combat:rifle:land_hard')).toBe(false)
    expect(after.get('combat:rifle:locomote_run_front')?.weight).toBeCloseTo(1)
  })
})

describe('selectClips : over actions', () => {
  it("melee: the clip's impact lands on the hit's frame", () => {
    const at = (frame: number) => over(select(input({ frame, events: { melee: [200], grenade: [], reload: [], swaps: [] } })))
    expect(at(200)[0]).toMatchObject({ name: 'combat:rifle:melee_strike_1', time: expect.closeTo(MELEE_IMPACT, 9), weight: 1 })
    expect(at(200 - (MELEE_IMPACT * FPS) / 2)[0].time).toBeCloseTo(MELEE_IMPACT / 2)
    // Before the clip starts, and after it ends: nothing.
    expect(at(200 - MELEE_IMPACT * FPS - 0.1)).toEqual([])
    expect(at(212)).toEqual([])
  })

  it("grenade: the release lands on the throw's frame; reload from its own frame", () => {
    expect(THROW_RELEASE).toBe(0.25)
    const g = over(select(input({ frame: 300, events: { melee: [], grenade: [300], reload: [], swaps: [] } })))
    expect(g[0]).toMatchObject({ name: 'combat:rifle:throw_grenade', time: expect.closeTo(THROW_RELEASE, 9) })
    const r = over(select(input({ frame: 300 + ACTION_FADE_IN * FPS, events: { melee: [], grenade: [], reload: [300], swaps: [] } })))
    expect(r[0]).toMatchObject({ name: 'combat:rifle:reload_1', time: expect.closeTo(ACTION_FADE_IN, 9), weight: expect.closeTo(1, 9) })
  })

  it('names the action clips it plays to `played` (the export draw records), only while their weight is above 0', () => {
    const seen: [string, number][] = []
    const played = (kind: string, t: number) => seen.push([kind, t])
    const swaps = [{ t: 400, from: 'rifle' as const, to: 'pistol' as const }]
    select(input({ frame: 200, played, events: { melee: [], meleeStart: [199], grenade: [190], reload: [], swaps } }))
    select(input({ frame: 300, played, events: { melee: [], grenade: [300], reload: [], swaps } }))
    select(input({ frame: 401, weapon: 'pistol', played, events: { melee: [], grenade: [], reload: [], swaps } }))
    // Long after the grenade's clip ended, it is not named.
    select(input({ frame: 900, played, events: { melee: [], grenade: [300], reload: [], swaps: [] } }))
    expect(seen).toEqual([['meleeStart', 199], ['grenade', 190], ['grenade', 300], ['swap', 400]])
  })

  it('weapon change: the old class put-away finished at the frame, the new class ready afterward', () => {
    const swaps = [{ t: 400, from: 'rifle' as const, to: 'pistol' as const }]
    const before = over(select(input({ frame: 399.9, events: { melee: [], grenade: [], reload: [], swaps } })))
    expect(before.map((l) => l.name)).toEqual(['combat:rifle:put_away'])
    const after = over(select(input({ frame: 401, weapon: 'pistol', events: { melee: [], grenade: [], reload: [], swaps } })))
    expect(after.map((l) => l.name)).toEqual(['combat:pistol:ready'])
    expect(after[0].time).toBeCloseTo(0.1)
  })

  it('thruster: the dodge clip of the push direction plays from the push frame, the latest push wins', () => {
    const dodges = [{ t: 500, dir: 'left' as const }, { t: 504, dir: 'back' as const }]
    const at = (frame: number) => over(select(input({ frame, events: { melee: [], grenade: [], reload: [], swaps: [], dodges } })))
    expect(at(499)).toEqual([])
    expect(at(502)[0]).toMatchObject({ name: 'combat:rifle:dodge_left', time: expect.closeTo(0.2, 9) })
    expect(at(505)[0]).toMatchObject({ name: 'combat:rifle:dodge_back', time: expect.closeTo(0.1, 9) })
    // The clip lasts 19/30 s: gone 7 film frames (0.7 s) after the last push.
    expect(at(511)).toEqual([])
  })

  it('thruster: a class without its own dodge takes the rifle one', () => {
    const m = over(select(input({ frame: 501, weapon: 'pistol', events: { melee: [], grenade: [], reload: [], swaps: [], dodges: [{ t: 500, dir: 'front' }] } })))
    expect(m[0]?.name).toBe('combat:rifle:dodge_front')
  })
})

describe('selectClips : equipment activation', () => {
  const cat = new SpartanClips(
    [
      fakeClip('combat:rifle:#e0878928', 70),
      fakeClip('combat:pistol:#e0878928', 70),
      fakeClip('crouch:rifle:#e0878928', 70),
      fakeClip('any:any:#99f9e4fd', 25),
    ],
    undefined,
    { powerup_camo: '#e0878928', repulsor: '#99f9e4fd' },
  )
  const ev = (activations: { t: number; family: string }[]) => ({ melee: [], grenade: [], reload: [], swaps: [], activations })
  const at = (q: Partial<MotionInput>) => over(selectClips(input(q), cat, newClipMix()))

  it('plays the clip the family names for the held class, from the use frame, for its length', () => {
    expect(at({ frame: 505, weapon: 'pistol', events: ev([{ t: 500, family: 'powerup_camo' }]) })[0]).toMatchObject({ name: 'combat:pistol:#e0878928', time: expect.closeTo(0.5, 9), weight: 1 })
    expect(at({ frame: 500 + 70 * (FPS / 30), events: ev([{ t: 500, family: 'powerup_camo' }]) })).toEqual([])
    expect(at({ frame: 499, events: ev([{ t: 500, family: 'powerup_camo' }]) })).toEqual([])
  })

  it('a class without its own clip takes the rifle one, then the class-agnostic one; crouched takes the crouch mode', () => {
    expect(at({ frame: 501, weapon: 'sword', events: ev([{ t: 500, family: 'powerup_camo' }]) })[0]?.name).toBe('combat:rifle:#e0878928')
    expect(at({ frame: 501, events: ev([{ t: 500, family: 'repulsor' }]) })[0]?.name).toBe('any:any:#99f9e4fd')
    const crouch = { ...NONE, crouch: [{ t0: 400, t1: 600 }] }
    expect(at({ frame: 501, stances: crouch, events: ev([{ t: 500, family: 'powerup_camo' }]) })[0]?.name).toBe('crouch:rifle:#e0878928')
  })

  it('a family the library names no activation for plays nothing', () => {
    expect(at({ frame: 501, events: ev([{ t: 500, family: 'grapple' }]) })).toEqual([])
  })
})

describe('selectClips : the flag throw (combat:hammer:ctf:throw_ball)', () => {
  // The graph's clip: 20 frames at 30 (once 19/30 s). A throw dropped at frame 300 (FPS 10).
  const throwClip = fakeClip(FLAG_THROW_CLIP, 20)
  const cat = new SpartanClips([
    fakeClip('combat:rifle:idle', 156), fakeClip('combat:rifle:ready', 14), fakeClip('combat:hammer:idle', 156), throwClip,
  ])
  const ev = (throws: number[]) => ({ melee: [], grenade: [], reload: [], swaps: [], throws })
  const pick = (frame: number, weapon: MotionInput['weapon']) => selectClips(input({ frame, weapon, events: ev([300]) }), cat, newClipMix())

  it('puts the release on the drop frame', () => {
    const t = flagThrowAt([300], 300, FPS, throwClip)
    expect(t?.time).toBeCloseTo(FLAG_THROW_RELEASE, 9)
    expect(flagThrowAt([300], 300 - FLAG_THROW_RELEASE * FPS - 0.1, FPS, throwClip)).toBeNull()
    expect(over(pick(300, 'hammer')).at(-1)).toMatchObject({ name: FLAG_THROW_CLIP, time: expect.closeTo(FLAG_THROW_RELEASE, 9) })
  })

  it('plays the throw 0.2 s after the drop, on the carry set, not the next weapon idle', () => {
    const f = 300 + 0.2 * FPS
    const t = flagThrowAt([300], f, FPS, throwClip)
    // The handover (the throw's fade-out start, where the class turns) is after this frame.
    expect(t && f < t.handover).toBe(true)
    const m = pick(f, 'hammer')
    expect(over(m).at(-1)).toMatchObject({ name: FLAG_THROW_CLIP, weight: 1 })
    expect([...base(m).keys()]).toEqual(['combat:hammer:idle'])
  })

  it('hands over to the next class ready while the throw fades out, then lets the throw go', () => {
    const t = flagThrowAt([300], 300, FPS, throwClip)
    if (!t) throw new Error('throw')
    const f = t.handover + 0.1 * FPS
    const o = over(pick(f, 'rifle'))
    expect(o.map((l) => l.name)).toEqual(['combat:rifle:ready', FLAG_THROW_CLIP])
    expect(o[1].weight).toBeGreaterThan(0)
    expect(o[1].weight).toBeLessThan(1)
    const later = over(pick(t.handover + 0.3 * FPS, 'rifle'))
    expect(later.map((l) => l.name)).toEqual(['combat:rifle:ready'])
  })
})
