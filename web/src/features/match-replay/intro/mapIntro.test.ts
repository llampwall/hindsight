// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { evaluateCameraScript, parseCameraScript, scriptClockOf, type ScriptVec3 } from '../scene3d/cameraScript3d'
import { compileMapIntro, easeOutQuad, INTRO_MAX_MS, INTRO_MIN_MS, introBlackAt, introFadeWindowsOf, introLengthMs, rollOf, type IntroCamera } from './mapIntro'

function cam(over: Partial<IntroCamera>): IntroCamera {
  return {
    index: 0, order: 0, type: 'start', pos: [0, 0, 10], forward: [1, 0, 0], up: [0, 0, 1],
    blendS: 0, holdS: 0, fade: 'none', hFov: 78, focusDistance: 20, fStop: 4, ...over,
  }
}

const NO_SUBJECTS = { feetAt: () => null }

/** The view's heading (degrees, game axes) of a pose returned in THREE coordinates. */
function headingOf(pose: { position: ScriptVec3; target: ScriptVec3 }): number {
  // three (x, z, -y) back to game (x, y): x = tx, y = -tz.
  const dx = pose.target[0] - pose.position[0]
  const dy = -(pose.target[2] - pose.position[2])
  return (Math.atan2(dy, dx) * 180) / Math.PI
}

describe('compileMapIntro', () => {
  it('returns null for a map with no intro', () => {
    expect(compileMapIntro([], 'm')).toBeNull()
  })

  it('plays Start (cut), End (5 s blend) three times in 15 s, film frozen at the start', () => {
    const start = cam({ type: 'start', pos: [0, 0, 10] })
    const end = cam({ type: 'end', pos: [5, 0, 10], forward: [0.5, Math.sqrt(3) / 2, 0], blendS: 5 })
    const script = compileMapIntro([start, end, start, end, start, end], 'match-1', 1234)!
    expect(introLengthMs(script)).toBe(15000)
    expect(script.keys[0]).toMatchObject({ t: 0, ease: 'cut' })
    const clock = scriptClockOf(script)
    expect(clock.docMsAt(0)).toBe(1234)
    expect(clock.docMsAt(9000)).toBe(1234)
    // Cut keys at 5000 and 10000 (the Start cameras), each blend ends on an 'out' key.
    expect(script.keys.filter((k) => k.ease === 'cut').map((k) => k.t)).toEqual([0, 5000, 10000])
    expect(script.keys.filter((k) => k.ease === 'out').map((k) => k.t)).toEqual([5000, 10000, 15000])
    // A valid script by the player's own parser (key gaps, eases, lens ranges).
    expect(parseCameraScript(JSON.parse(JSON.stringify(script)), 'match-1').ok).toBe(true)
  })

  it('turns a pan made in place along the true rotation, on the EaseOutQuad curve', () => {
    const a = cam({ pos: [0, 0, 10], forward: [1, 0, 0] })
    const b = cam({ pos: [0.2, 0, 10], forward: [0.5, Math.sqrt(3) / 2, 0], blendS: 5, holdS: 1 })
    const script = compileMapIntro([a, b], 'm')!
    expect(introLengthMs(script)).toBe(6000)
    for (const sMs of [400, 1250, 2500, 3700, 4900]) {
      const pose = evaluateCameraScript(script, sMs, NO_SUBJECTS, 78)!
      const want = 60 * easeOutQuad(sMs / 5000)
      expect(Math.abs(headingOf(pose) - want)).toBeLessThan(0.75)
    }
    const held = evaluateCameraScript(script, 5600, NO_SUBJECTS, 78)!
    expect(headingOf(held)).toBeCloseTo(60, 6)
  })

  it('sets the lens from the camera: fov, focus on the look point, aperture', () => {
    const script = compileMapIntro([cam({ hFov: 70, focusDistance: 30, fStop: 2.8 })], 'm')!
    const k = script.keys[0]
    expect(k.fov).toBe(70)
    expect(k.aperture).toBe(2.8)
    expect(k.look).toEqual({ at: 'world', point: [30, 0, 10] })
    expect(k.focus).toEqual(k.look)
  })

  it('reads roll from up', () => {
    expect(rollOf([1, 0, 0], [0, 0, 1])).toBeCloseTo(0, 9)
    // Up tipped toward the camera's right (game -y for a camera looking along +x).
    expect(rollOf([1, 0, 0], [0, -Math.SQRT1_2, Math.SQRT1_2])).toBeCloseTo(45, 9)
    const script = compileMapIntro([cam({ up: [0, -Math.SQRT1_2, Math.SQRT1_2] })], 'm')!
    expect(script.keys[0].roll).toBeCloseTo(45, 6)
  })

  it("carries the game's rotation noise, and it round-trips the parser", () => {
    const script = compileMapIntro([cam({ holdS: 5 })], 'm')!
    expect(script.noise).toEqual({ yawDeg: 0.5, pitchDeg: 0.5, rollDeg: 0.25, seed: 0 })
    const parsed = parseCameraScript(JSON.parse(JSON.stringify(script)), 'm')
    expect(parsed.ok && parsed.script.noise).toEqual(script.noise)
    // The pose turns by the noise at script seconds (lane, t).
    const pose = evaluateCameraScript(script, 3700, NO_SUBJECTS, 78)!
    expect(pose.shake.pitchDeg).toBeCloseTo(0.5 * -0.6407435872307015, 12)
  })

  it('ends a longer intro at the 40 s ceiling, mid-blend, on the blend path', () => {
    const a = cam({ pos: [0, 0, 10], forward: [1, 0, 0], holdS: 30 })
    const b = cam({ pos: [0.2, 0, 10], forward: [0.5, Math.sqrt(3) / 2, 0], blendS: 20, holdS: 5 })
    const script = compileMapIntro([a, b], 'm')!
    expect(introLengthMs(script)).toBe(INTRO_MAX_MS)
    expect(script.keys.every((k) => k.t <= INTRO_MAX_MS)).toBe(true)
    expect(parseCameraScript(JSON.parse(JSON.stringify(script)), 'm').ok).toBe(true)
    // 10 s into a 20 s blend from 0 to 60 degrees.
    const pose = evaluateCameraScript(script, INTRO_MAX_MS, NO_SUBJECTS, 78)!
    expect(Math.abs(headingOf(pose) - 60 * easeOutQuad(0.5))).toBeLessThan(0.75)
  })

  it('ends a long hold at the ceiling', () => {
    const script = compileMapIntro([cam({ holdS: 30 }), cam({ pos: [3, 0, 10], holdS: 30 })], 'm')!
    expect(introLengthMs(script)).toBe(INTRO_MAX_MS)
    expect(script.keys.map((k) => k.t)).toEqual([0, 30000, 30000, 40000])
  })

  it('holds a shorter intro on its last pose until the 4 s floor', () => {
    const one = compileMapIntro([cam({})], 'm')!
    expect(introLengthMs(one)).toBe(INTRO_MIN_MS)
    expect(one.keys.map((k) => k.t)).toEqual([0, INTRO_MIN_MS])
    expect(one.keys[1].pos).toEqual(one.keys[0].pos)
    expect(one.keys[1].look).toEqual(one.keys[0].look)
    expect(parseCameraScript(JSON.parse(JSON.stringify(one)), 'm').ok).toBe(true)
    // A hold ending just short of the floor moves to it.
    const near = compileMapIntro([cam({ holdS: 3.9 })], 'm')!
    expect(near.keys.map((k) => k.t)).toEqual([0, INTRO_MIN_MS])
    // A blend ending at 2 s holds its end pose from there.
    const blend = compileMapIntro([cam({}), cam({ forward: [0, 1, 0], blendS: 2 })], 'm')!
    expect(introLengthMs(blend)).toBe(INTRO_MIN_MS)
    const end = evaluateCameraScript(blend, 2000, NO_SUBJECTS, 78)!
    const held = evaluateCameraScript(blend, 3900, NO_SUBJECTS, 78)!
    expect(headingOf(held)).toBeCloseTo(headingOf(end), 6)
    // A 6 s intro is left as it is.
    expect(introLengthMs(compileMapIntro([cam({ holdS: 6 })], 'm')!)).toBe(6000)
  })
})

describe('the intro fades (tuned by eye, straight cuts by default)', () => {
  const start = cam({ type: 'start', fade: 'in', pos: [0, 0, 10] })
  const end = cam({ type: 'end', fade: 'out', pos: [5, 0, 10], blendS: 5 })
  const pairs = [start, end, start, end]

  it('draws no black and keeps the 5 s shots with the defaults', () => {
    const script = compileMapIntro(pairs, 'm')!
    expect(introFadeWindowsOf(script)).toEqual([])
    expect(introLengthMs(script)).toBe(10000)
    for (const s of [0, 2500, 5000, 9999]) expect(introBlackAt(introFadeWindowsOf(script), s)).toBe(0)
  })

  it('fades in at each Start, out at each End, with the hold and black between', () => {
    const script = compileMapIntro(pairs, 'm', 0, { fadeInS: 0.5, fadeOutS: 0.4, holdS: 0.2, blackS: 0.3 })!
    const w = introFadeWindowsOf(script)
    // Shot 1: 5 s blend + 0.2 s hold ends at 5200, black to 5500, shot 2 cuts in at 5500.
    expect(introLengthMs(script)).toBe(2 * 5500)
    expect(script.keys.filter((k) => k.ease === 'cut').map((k) => k.t)).toContain(5500)
    const at = (s: number) => introBlackAt(w, s)
    expect(at(0)).toBeCloseTo(1)
    expect(at(250)).toBeCloseTo(0.5)
    expect(at(500)).toBeCloseTo(0)
    expect(at(4800)).toBeCloseTo(0)
    expect(at(5000)).toBeCloseTo(0.5)
    expect(at(5200)).toBeCloseTo(1)
    expect(at(5400)).toBe(1)
    expect(at(5500)).toBeCloseTo(1)
    expect(at(5750)).toBeCloseTo(0.5)
    expect(at(8000)).toBeCloseTo(0)
    expect(at(11000)).toBeCloseTo(1)
    expect(parseCameraScript(JSON.parse(JSON.stringify(script)), 'm').ok).toBe(true)
  })
})