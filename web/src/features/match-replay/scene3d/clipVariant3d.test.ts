// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { VARIANT_DRAW_MAX, pickVariant, shotDraw } from './clipVariant3d'
import { firstPersonPose, newFirstPersonPose, type FirstPersonFrameEvents } from './firstPersonActions3d'
import type { FirstPersonRig } from './firstPersonRig3d'

/** shares: how often each variant plays over every draw 0..65535. */
function shares(weights: number[]): number[] {
  const counts = weights.map(() => 0)
  for (let n = 0; n <= VARIANT_DRAW_MAX; n++) counts[pickVariant(weights, n)]++
  return counts.map((c) => c / (VARIANT_DRAW_MAX + 1))
}

describe('the game variant pick (exe 0x140639c38)', () => {
  it('gives the SPNKr fire chain (0.4, 1) 29% and 71%', () => {
    const [a, b] = shares([0.4, 1])
    expect(Math.abs(a - 0.29)).toBeLessThan(0.005)
    expect(Math.abs(b - 0.71)).toBeLessThan(0.005)
  })
  it('gives the BR75 fire chain (0.5, 1) 33% and 67%', () => {
    const [a, b] = shares([0.5, 1])
    expect(Math.abs(a - 0.33)).toBeLessThan(0.005)
    expect(Math.abs(b - 0.67)).toBeLessThan(0.005)
  })
  it('gives a three-way chain (0.333, 0.667, 1) 17%, 17% and 67%', () => {
    const [a, b, c] = shares([0.333, 0.667, 1])
    expect(Math.abs(a - 0.17)).toBeLessThan(0.005)
    expect(Math.abs(b - 0.17)).toBeLessThan(0.005)
    expect(Math.abs(c - 0.67)).toBeLessThan(0.005)
  })
  it('plays the first when its weight is 1 or more', () => {
    for (const n of [0, 1, 30000, VARIANT_DRAW_MAX]) {
      expect(pickVariant([1, 1], n)).toBe(0)
      expect(pickVariant([1.5, 0.2, 3], n)).toBe(0)
    }
  })
  it('plays the only clip of a one-clip chain', () => {
    for (const n of [0, 12345, VARIANT_DRAW_MAX]) {
      expect(pickVariant([0.4], n)).toBe(0)
      expect(pickVariant([], n)).toBe(0)
    }
  })
})

describe('a shot fixed draw', () => {
  it('stays in 0..65535 and is the same for the same shot every time', () => {
    for (const frame of [0, 1, 17, 240.5, 9999, 54000]) {
      const n = shotDraw(frame)
      expect(Number.isInteger(n)).toBe(true)
      expect(n).toBeGreaterThanOrEqual(0)
      expect(n).toBeLessThanOrEqual(VARIANT_DRAW_MAX)
      expect(shotDraw(frame)).toBe(n)
    }
  })
  it('differs between shots, so their variants vary', () => {
    const draws = new Set<number>()
    const picks = new Set<number>()
    for (let frame = 100; frame < 200; frame++) {
      draws.add(shotDraw(frame))
      picks.add(pickVariant([0.4, 1], shotDraw(frame)))
    }
    expect(draws.size).toBeGreaterThan(90)
    expect(picks).toEqual(new Set([0, 1]))
  })
})

describe('the first-person fire action', () => {
  const clip = (name: string, variant: number) =>
    ({ name, action: 'fire_1', variant, type: 'base', overlay: false, frameCount: 30, frameRate: 30, durationSeconds: 1 })
  const weighted: FirstPersonRig = { file: '', bones: 0, triangles: 0, bytes: 0, missingActions: [],
    clips: [clip('fire_1', 0), clip('fire_1:var1', 1)],
    actions: [{ action: 'fire_1', variant: 0, clip: 'fire_1', weight: 0.4 }, { action: 'fire_1', variant: 1, clip: 'fire_1:var1', weight: 1 }] }
  const unweighted: FirstPersonRig = { ...weighted,
    actions: [{ action: 'fire_1', variant: 0, clip: 'fire_1' }, { action: 'fire_1', variant: 1, clip: 'fire_1:var1' }] }
  const single: FirstPersonRig = { ...weighted, clips: [clip('fire_1', 0)], actions: [{ action: 'fire_1', variant: 0, clip: 'fire_1', weight: 0.4 }] }
  const at = (shot: number, frame = shot): FirstPersonFrameEvents => ({ reloads: [], strikes: [], shots: [shot], grenades: [],
    weaponSwitches: [], sprints: [], slides: [], crouches: [], jumps: [], falls: [], climbs: [], usages: [],
    gait: { weight: 0, phase: 0 }, frame, fps: 10, reloadValid: () => true })
  const fired = (rig: FirstPersonRig, e: FirstPersonFrameEvents) => firstPersonPose(rig, e, newFirstPersonPose()).fire?.name

  it('plays the variant the pick gives each shot, the same one on every play of that shot', () => {
    const names = new Set<string | undefined>()
    for (let shot = 100; shot < 160; shot++) {
      const want = pickVariant([0.4, 1], shotDraw(shot)) === 0 ? 'fire_1' : 'fire_1:var1'
      expect(fired(weighted, at(shot))).toBe(want)
      // Later in the same clip (a seek inside it) the shot keeps its variant.
      expect(fired(weighted, at(shot, shot + 3))).toBe(want)
      names.add(fired(weighted, at(shot)))
    }
    expect(names).toEqual(new Set(['fire_1', 'fire_1:var1']))
  })
  it('plays variant 0 on every shot of a rig without weights or with one fire clip', () => {
    for (let shot = 100; shot < 160; shot++) {
      expect(fired(unweighted, at(shot))).toBe('fire_1')
      expect(fired(single, at(shot))).toBe('fire_1')
    }
  })
})
