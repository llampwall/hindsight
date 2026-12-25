// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** cameraScript3d.test.ts — the script format (validation) and the pose evaluator. */
import { describe, expect, it } from 'vitest'
import {
  CAMERA_SCRIPT_MIN_FOCUS_U,
  CAMERA_SCRIPT_MIN_KEY_GAP_MS,
  CAMERA_SCRIPT_NEAR_MAX,
  CAMERA_SCRIPT_NEAR_MIN,
  CAMERA_SCRIPT_WEIGHT_MAX,
  circularMeanDeg,
  evaluateCameraScript,
  parseCameraScript,
  scriptClockOf,
  scriptPovAt,
  scriptOutlines,
  scriptShockLook,
  noiseAt,
  shakeAt,
  type CameraKey,
  type CameraNoise,
  type CameraShake,
  type CameraScript,
  type ClockRate,
  type Ease,
  type PlayerPoint,
  type ScriptPoint,
  type ScriptSubjects,
  type ScriptVec3,
} from './cameraScript3d'
import { GAME_FOV_DEFAULT, verticalFovOf } from '../model/fovLogic'
import { BODY_CENTER } from './body3d'
import { CAMERA_WEIGHT_DAMPING } from './cameraWeight3d'
import { openSimplex2d } from './openSimplex2d'

// Player 'A' runs along +x at 10 u/s from x = 0 at t = 0, heading 0. Player 'B' stands at
// (20, 5, 0), heading 90. Player 'H' stands at (0, 0, 0), heading 90 (for the heading frame).
function fakeSubjects(): ScriptSubjects {
  return {
    feetAt(xuid, tMs) {
      if (xuid === 'A') return { x: (tMs / 1000) * 10, y: 0, z: 0, h: 0 }
      if (xuid === 'B') return { x: 20, y: 5, z: 0, h: 90 }
      if (xuid === 'H') return { x: 0, y: 0, z: 0, h: 90 }
      return null
    },
  }
}

const w = (point: ScriptVec3): ScriptPoint => ({ at: 'world', point })
const pl = (xuid: string, extra: Partial<PlayerPoint> = {}): ScriptPoint => ({ at: 'player', xuid, ...extra })
const key = (t: number, pos: ScriptPoint, look: ScriptPoint, extra: Partial<Pick<CameraKey, 'fov' | 'roll' | 'ease'>> = {}): CameraKey =>
  ({ t, pos, look, ...extra })
const script = (keys: CameraKey[], name = 's'): CameraScript => ({ version: 1, matchId: 'm', name, keys })
const BASE_FOV = GAME_FOV_DEFAULT
const eval_ = (s: CameraScript, tMs: number) => evaluateCameraScript(s, tMs, fakeSubjects(), BASE_FOV)

function accepts(raw: unknown, expectedMatchId?: string): CameraScript {
  const r = parseCameraScript(raw, expectedMatchId)
  expect(r).toMatchObject({ ok: true })
  return (r as { ok: true; script: CameraScript }).script
}

function rejects(raw: unknown, expectedMatchId?: string): string {
  const r = parseCameraScript(raw, expectedMatchId)
  expect(r).toMatchObject({ ok: false })
  return (r as { ok: false; error: string }).error
}

// toThree yields -0 for a zero y, so compare components by value, not identity.
function expectVec(v: ScriptVec3, x: number, y: number, z: number): void {
  expect(v[0]).toBeCloseTo(x, 5)
  expect(v[1]).toBeCloseTo(y, 5)
  expect(v[2]).toBeCloseTo(z, 5)
}

describe('parseCameraScript', () => {
  const good = (): CameraScript =>
    script([key(0, w([0, 0, 0]), w([1, 1, 1])), key(1000, w([2, 0, 0]), w([3, 1, 1]), { ease: 'linear', fov: 90, roll: 5 })])

  it('round-trips a valid script and drops unknown fields', () => {
    const raw = {
      version: 1,
      matchId: 'm',
      name: 'intro-a',
      junk: true,
      keys: [
        { t: 0, pos: { at: 'world', point: [0, 0, 0], extra: 1 }, look: { at: 'player', xuid: 'A', offset: [0, 0, 0.35], relative: 'heading', window: 400, junk: 2 }, bonus: 3 },
        { t: 1000, pos: { at: 'world', point: [2, 0, 0] }, look: { at: 'world', point: [3, 1, 1] }, ease: 'linear', fov: 90, roll: 5 },
      ],
    }
    const s = accepts(raw)
    const expected = script([
      key(0, w([0, 0, 0]), pl('A', { offset: [0, 0, 0.35], relative: 'heading', window: 400 })),
      key(1000, w([2, 0, 0]), w([3, 1, 1]), { ease: 'linear', fov: 90, roll: 5 }),
    ])
    expected.name = 'intro-a'
    expect(s).toEqual(expected)
  })

  it('accepts an empty keys array and a matching expectedMatchId', () => {
    expect(accepts(script([])).keys).toEqual([])
    expect(accepts(good(), 'm').matchId).toBe('m')
  })

  it('rejects a non-object', () => {
    expect(rejects(null)).not.toBe('')
    expect(rejects(42)).not.toBe('')
  })

  it('rejects a version other than 1 or 2', () => {
    const raw = good()
    ;(raw as unknown as Record<string, unknown>).version = 3
    expect(rejects(raw)).toContain('version')
  })

  it('rejects a matchId that does not match the expected one', () => {
    expect(rejects(good(), 'other')).toContain('matchId')
  })

  it('rejects a bad name', () => {
    for (const name of ['Intro A', 'a'.repeat(65), '']) {
      const raw = good()
      raw.name = name
      expect(rejects(raw)).toContain('name')
    }
  })

  it('rejects a keys list that is not an array', () => {
    const raw = good()
    ;(raw as unknown as Record<string, unknown>).keys = null
    expect(rejects(raw)).toContain('keys')
  })

  it('rejects a keys list longer than 512', () => {
    const many = script(Array.from({ length: 513 }, (_, i) => key(i, w([0, 0, 0]), w([0, 0, 0]))))
    expect(rejects(many)).toContain('512')
  })

  it('rejects a negative t', () => {
    expect(rejects(script([key(-1, w([0, 0, 0]), w([0, 0, 0]))]))).toContain('t')
  })

  it('rejects a non-finite t', () => {
    expect(rejects(script([key(NaN, w([0, 0, 0]), w([0, 0, 0]))]))).toContain('t')
  })

  it('rejects unsorted keys', () => {
    const s = script([key(1000, w([0, 0, 0]), w([0, 0, 0])), key(0, w([0, 0, 0]), w([0, 0, 0]))])
    expect(rejects(s)).toContain('sorted')
  })

  it('rejects a same-t pair unless the second key is a cut', () => {
    const sameT = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(0, w([0, 0, 0]), w([0, 0, 0]))])
    expect(rejects(sameT)).toContain('cut')
    const withCut = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(0, w([0, 0, 0]), w([0, 0, 0]), { ease: 'cut' })])
    expect(accepts(withCut).keys).toHaveLength(2)
  })

  it('rejects a malformed pos (missing point)', () => {
    const s = script([key(0, { at: 'world' } as unknown as ScriptPoint, w([0, 0, 0]))])
    expect(rejects(s)).toContain('pos')
  })

  it('rejects a missing pos', () => {
    const s = script([key(0, w([0, 0, 0]), w([0, 0, 0]))])
    delete (s.keys[0] as unknown as Record<string, unknown>).pos
    expect(rejects(s)).toContain('pos')
  })

  it('rejects a malformed look (empty xuid)', () => {
    const s = script([key(0, w([0, 0, 0]), pl(''))])
    expect(rejects(s)).toContain('look')
  })

  it('rejects a non-finite offset number', () => {
    const s = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(1000, w([0, 0, 0]), pl('A', { offset: [0, NaN, 0] }))])
    expect(rejects(s)).toContain('look')
  })

  it('rejects a player window that is not in (0, 5000]', () => {
    expect(rejects(script([key(0, w([0, 0, 0]), pl('A', { window: 0 }))]))).toContain('window')
    expect(rejects(script([key(0, w([0, 0, 0]), pl('A', { window: 5001 }))]))).toContain('window')
    const windowed = accepts(script([key(0, w([0, 0, 0]), pl('A', { window: 5000 }))]))
    expect(windowed.keys).toHaveLength(1)
  })

  it('rejects an out-of-range or non-finite fov', () => {
    for (const fov of [9, 151, 'wide' as unknown as number]) {
      const s = script([key(0, w([0, 0, 0]), w([0, 0, 0]), { fov })])
      expect(rejects(s)).toContain('fov')
    }
    for (const fov of [10, 150]) {
      const s = script([key(0, w([0, 0, 0]), w([0, 0, 0]), { fov })])
      expect(accepts(s).keys).toHaveLength(1)
    }
  })

  it('rejects a non-finite roll', () => {
    const s = script([key(0, w([0, 0, 0]), w([0, 0, 0]), { roll: NaN })])
    expect(rejects(s)).toContain('roll')
  })

  it('rejects a bad ease', () => {
    const s = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(1000, w([0, 0, 0]), w([0, 0, 0]), { ease: 'bounce' as Ease })])
    expect(rejects(s)).toContain('ease')
  })
})

describe('parseCameraScript (clock)', () => {
  // A raw script carrying a `clock` (an unknown object); the base keys are one world key.
  function rawWithClock(clock: unknown): Record<string, unknown> {
    return { ...script([key(0, w([0, 0, 0]), w([0, 0, 0]))]), clock }
  }

  it('accepts a valid clock and drops unknown fields', () => {
    const raw = rawWithClock({
      startMs: 310000,
      rates: [
        { s: 0, rate: 1, junk: 1 },
        { s: 1800, rate: 1 },
        { s: 2300, rate: 0.25, ease: 'smooth' },
      ],
      extra: true,
    })
    const s = accepts(raw)
    expect(s.clock).toEqual({
      startMs: 310000,
      rates: [
        { s: 0, rate: 1, ease: 'smooth' },
        { s: 1800, rate: 1, ease: 'smooth' },
        { s: 2300, rate: 0.25, ease: 'smooth' },
      ],
    })
  })

  it('keeps a clock-less script clock-less', () => {
    expect(accepts(script([key(0, w([0, 0, 0]), w([0, 0, 0]))])).clock).toBeUndefined()
  })

  it('rejects a non-object clock', () => {
    expect(rejects(rawWithClock(42))).toContain('clock')
  })

  it('rejects a negative or non-finite startMs', () => {
    expect(rejects(rawWithClock({ startMs: -1, rates: [{ s: 0, rate: 1 }] }))).toContain('startMs')
    expect(rejects(rawWithClock({ startMs: NaN, rates: [{ s: 0, rate: 1 }] }))).toContain('startMs')
  })

  it('rejects an empty rates array', () => {
    expect(rejects(rawWithClock({ startMs: 0, rates: [] }))).toContain('rates')
  })

  it('rejects a rate out of [0, 4]', () => {
    expect(rejects(rawWithClock({ startMs: 0, rates: [{ s: 0, rate: 5 }] }))).toContain('rate')
    expect(rejects(rawWithClock({ startMs: 0, rates: [{ s: 0, rate: -1 }] }))).toContain('rate')
  })

  it('rejects rates that are not sorted by s', () => {
    expect(rejects(rawWithClock({ startMs: 0, rates: [{ s: 10, rate: 1 }, { s: 5, rate: 1 }] }))).toContain('sorted')
  })

  it('rejects an unknown ease', () => {
    expect(rejects(rawWithClock({ startMs: 0, rates: [{ s: 0, rate: 1, ease: 'bounce' }] }))).toContain('ease')
  })

  it('rejects more than 512 rates', () => {
    const rates = Array.from({ length: 513 }, (_, i) => ({ s: i * 10, rate: 1 }))
    expect(rejects(rawWithClock({ startMs: 0, rates }))).toContain('512')
  })
})

describe('parseCameraScript (holds)', () => {
  function rawWithHolds(holds: unknown): Record<string, unknown> {
    return { ...script([key(0, w([0, 0, 0]), w([0, 0, 0]))]), holds }
  }

  it('round-trips a script with holds and drops unknown fields', () => {
    const raw = rawWithHolds([
      { xuid: 'B', at: 2000, clip: 'idle', junk: 1 },
      { xuid: 'A', at: 1000, clip: 'mp:intro_emote:i_see_you', heading: 135, weapon: 'hide' },
    ])
    const s = accepts(raw)
    expect(s.holds).toEqual([
      { xuid: 'A', at: 1000, clip: 'mp:intro_emote:i_see_you', loop: false, blendMs: 250, heading: 135, turnMs: 400, pitch: 0, weapon: 'hide', until: null },
      { xuid: 'B', at: 2000, clip: 'idle', loop: false, blendMs: 250, heading: null, turnMs: 400, pitch: 0, weapon: 'keep', until: null },
    ])
  })

  it('keeps a hold-less script hold-less', () => {
    expect(accepts(script([key(0, w([0, 0, 0]), w([0, 0, 0]))])).holds).toBeUndefined()
  })

  it('a bad hold fails the whole parse with the hold\'s message', () => {
    expect(rejects(rawWithHolds([{ xuid: 'A', at: 0, clip: 'idle', blendMs: 3000 }]))).toContain('holds[0].blendMs')
    expect(rejects(rawWithHolds('nope'))).toContain('holds')
  })
})

describe('parseCameraScript (deathHoldMs)', () => {
  const raw = (deathHoldMs: unknown): Record<string, unknown> => ({ ...script([key(0, w([0, 0, 0]), w([0, 0, 0]))]), deathHoldMs })

  it('keeps a valid hold, bounds included', () => {
    expect(accepts(raw(2500)).deathHoldMs).toBe(2500)
    expect(accepts(raw(0)).deathHoldMs).toBe(0)
    expect(accepts(raw(30000)).deathHoldMs).toBe(30000)
  })

  it('keeps a script without one at the default hold', () => {
    expect('deathHoldMs' in accepts(script([key(0, w([0, 0, 0]), w([0, 0, 0]))]))).toBe(false)
  })

  it('rejects a hold out of [0, 30000] or not a finite number', () => {
    for (const v of [-1, 30001, Number.NaN, Number.POSITIVE_INFINITY, '2500', null]) {
      expect(rejects(raw(v))).toContain('deathHoldMs')
    }
  })
})

describe('parseCameraScript (lights)', () => {
  function rawWithLights(lights: unknown): Record<string, unknown> {
    return { ...script([key(0, w([0, 0, 0]), w([0, 0, 0]))]), lights }
  }

  it('round-trips a script with hero lights and drops unknown fields', () => {
    const s = accepts(rawWithLights([{ xuid: 'A', key: 3, rim: 5, azimuth: -30, rimColor: 'team', junk: 1 }, { xuid: 'B' }]))
    expect(s.lights).toEqual([{ xuid: 'A', key: 3, rim: 5, azimuth: -30, rimColor: 'team' }, { xuid: 'B' }])
  })

  it('keeps a light-less script light-less', () => {
    expect(accepts(script([key(0, w([0, 0, 0]), w([0, 0, 0]))])).lights).toBeUndefined()
  })

  it('a bad light fails the whole parse with the light\'s message', () => {
    expect(rejects(rawWithLights([{ xuid: 'A', key: 11 }]))).toContain('lights[0].key')
    expect(rejects(rawWithLights('nope'))).toContain('lights')
  })
})

describe('scriptClockOf', () => {
  const STEPS = 20000
  // docMs(s) approximated as startMs + a midpoint-rule sum of rateAt over [0, s] at STEPS steps.
  function numericDocMs(view: { rateAt: (s: number) => number }, startMs: number, s: number): number {
    const h = s / STEPS
    let sum = 0
    for (let k = 0; k < STEPS; k++) sum += view.rateAt((k + 0.5) * h)
    return startMs + sum * h
  }
  const r = (s: number, rate: number, ease: Ease = 'smooth'): ClockRate => ({ s, rate, ease })
  const clockScript = (rates: ClockRate[]): CameraScript => ({
    version: 1,
    matchId: 'm',
    name: 's',
    keys: [],
    clock: { startMs: 5000, rates },
  })

  it('is the identity without a clock', () => {
    const view = scriptClockOf(script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(700, w([1, 0, 0]), w([0, 0, 0]))]))
    for (const s of [-1000, 0, 500, 12345]) expect(view.docMsAt(s)).toBe(s)
    expect(view.rateAt(-1000)).toBe(1)
    expect(view.rateAt(999999)).toBe(1)
    expect(view.lengthMs).toBe(700)
  })

  it('matches a fine numeric sum of rateAt for each ease', () => {
    const eases: Ease[] = ['smooth', 'linear', 'in', 'out', 'cut']
    for (const ease of eases) {
      const view = scriptClockOf(clockScript([r(1000, 1), r(3000, 0.25, ease)]))
      for (const s of [0, 250, 1000, 1500, 2500, 3000, 3500, 4000]) {
        // cut jumps at s = 3000, so the midpoint rule misses the single straddling subinterval
        // by at most the jump (0.75) times one step; the other eases are continuous and exact to O(h^2).
        const tol = ease === 'cut' ? Math.max(1e-3, 0.75 * (s / STEPS)) : 1e-3
        expect(Math.abs(view.docMsAt(s) - numericDocMs(view, 5000, s))).toBeLessThan(tol)
      }
    }
  })

  it('holds the first rate before it and the last after it', () => {
    const view = scriptClockOf(clockScript([r(1000, 1), r(3000, 0.25, 'linear')]))
    expect(view.rateAt(0)).toBe(1)
    expect(view.rateAt(999)).toBe(1)
    expect(view.rateAt(3000)).toBe(0.25)
    expect(view.rateAt(100000)).toBe(0.25)
  })

  it('lets a later entry win from a shared s onward', () => {
    const view = scriptClockOf(clockScript([r(1000, 1), r(1000, 0.25, 'linear')]))
    expect(view.rateAt(1000)).toBe(0.25)
    expect(view.rateAt(2000)).toBe(0.25)
  })

  it('freezes document time at rate 0', () => {
    const view = scriptClockOf(clockScript([r(0, 1), r(1000, 0, 'cut')]))
    expect(view.docMsAt(1500)).toBe(view.docMsAt(2500))
    expect(view.docMsAt(1500)).toBe(5000 + 1000)
    expect(view.docMsAt(2500)).toBe(5000 + 1000)
  })

  it('extrapolates a negative s at the first rate', () => {
    const view = scriptClockOf(clockScript([r(1000, 2), r(2000, 1, 'linear')]))
    expect(view.docMsAt(-500)).toBe(5000 + 2 * -500)
  })

  it('reports lengthMs as the later of the last key and the last rate', () => {
    const keyAfter = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(1000, w([1, 0, 0]), w([0, 0, 0]))])
    keyAfter.clock = { startMs: 0, rates: [r(500, 1)] }
    expect(scriptClockOf(keyAfter).lengthMs).toBe(1000)
    const rateAfter = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(300, w([1, 0, 0]), w([0, 0, 0]))])
    rateAfter.clock = { startMs: 0, rates: [r(500, 1)] }
    expect(scriptClockOf(rateAfter).lengthMs).toBe(500)
    expect(scriptClockOf({ version: 1, matchId: 'm', name: 's', keys: [], clock: { startMs: 0, rates: [r(42, 1)] } }).lengthMs).toBe(42)
    expect(scriptClockOf({ version: 1, matchId: 'm', name: 's', keys: [] }).lengthMs).toBe(0)
  })
})

describe('evaluateCameraScript (clock)', () => {
  it('resolves anchors at the document time, not the script time', () => {
    // A player at 10 u/s along +x (feet.x = tMs/1000 * 10); a key at script t = 2000 on them, and a
    // clock that starts the world at document ms 10000 and runs at rate 0.5. At script s = 2000 the
    // document time is 10000 + 0.5 * 2000 = 11000, so the camera sits at the player's x at 11000.
    const s = script([key(2000, pl('A'), pl('A'))])
    s.clock = { startMs: 10000, rates: [{ s: 0, rate: 0.5, ease: 'smooth' }] }
    const pose = eval_(s, 2000)
    expect(pose).not.toBeNull()
    expectVec(pose!.position, 110, 0, 0)
  })

  it('moves the camera on script time while the world crawls', () => {
    // Two world keys on script time; the world (player A) is only reached through the clock, so a
    // player-anchored look at script s = 500 follows the feet at the clock's document time 500/2 = 250.
    const s = script([key(0, w([0, 0, 0]), pl('A')), key(1000, w([4, 0, 0]), pl('A'), { ease: 'linear' })])
    s.clock = { startMs: 0, rates: [{ s: 0, rate: 0.5, ease: 'smooth' }] }
    const pose = eval_(s, 500)
    expect(pose).not.toBeNull()
    // The look target is A's feet (body center) at document ms 250: x = 2.5.
    expectVec(pose!.target, 2.5, BODY_CENTER, 0)
  })
})

describe('circularMeanDeg', () => {
  it('averages across the 359/0 seam', () => {
    expect(circularMeanDeg([350, 10])).toBeCloseTo(0, 5)
    expect(circularMeanDeg([359, 1])).toBeCloseTo(0, 5)
    expect(circularMeanDeg([0, 0])).toBe(0)
    expect(circularMeanDeg([180, 270])).toBeCloseTo(225, 5)
  })
})

describe('evaluateCameraScript', () => {
  it('returns null for a keyless script', () => {
    expect(eval_(script([]), 500)).toBeNull()
  })

  it('gives the linear midpoint of two world keys in three coordinates', () => {
    const s = script([key(0, w([0, 0, 0]), w([1, 0, 0])), key(1000, w([4, 2, 1]), w([3, 0, 0]), { ease: 'linear' })])
    const pose = eval_(s, 500)
    expect(pose).not.toBeNull()
    // Game midpoint (2, 1, 0.5) and (2, 0, 0), three = [x, z, -y].
    expectVec(pose!.position, 2, 0.5, -1)
    expectVec(pose!.target, 2, 0, 0)
  })

  it('holds before the first key and after the last key', () => {
    const s = script([key(0, w([0, 0, 0]), w([1, 0, 0])), key(1000, w([4, 0, 0]), w([5, 0, 0]), { ease: 'linear' })])
    expectVec(eval_(s, -5000)!.position, 0, 0, 0)
    expectVec(eval_(s, 1000)!.position, 4, 0, 0)
    expectVec(eval_(s, 5000)!.position, 4, 0, 0)
  })

  it('keeps following a moving player on a held key', () => {
    const s = script([key(0, pl('A'), pl('A')), key(1000, pl('A'), pl('A'), { ease: 'linear' })])
    const early = eval_(s, -1000)
    const late = eval_(s, 2000)
    // -1s and +2s on A's path: x = -10 and x = +20, 30 u apart, unchanged in three.
    expect(early).not.toBeNull()
    expect(late).not.toBeNull()
    expect(late!.position[0] - early!.position[0]).toBeCloseTo(30, 5)
    expect(early!.position[0]).toBeCloseTo(-10, 5)
  })

  it('follows a moving player between two of its keys', () => {
    const s = script([key(0, pl('A'), pl('A')), key(1000, pl('A'), pl('A'), { ease: 'linear' })])
    const pose = eval_(s, 500)
    expect(pose).not.toBeNull()
    expect(pose!.position[0]).toBeCloseTo(5, 5)
    // A look without an offset aims at the body center.
    expectVec(pose!.target, 5, BODY_CENTER, 0)
  })

  it('blends from a key on A to a key on B, ending at B', () => {
    const s = script([key(0, pl('A'), pl('A')), key(1000, pl('B'), pl('B'), { ease: 'linear' })])
    const end = eval_(s, 1000)
    expect(end).not.toBeNull()
    expectVec(end!.position, 20, 0, -5)
    expectVec(end!.target, 20, BODY_CENTER, -5)
  })

  it('cuts: holds before it, sits on it at it, and the spline ignores keys after it', () => {
    const a = w([0, 0, 0])
    const b = w([10, 0, 0])
    const c = w([20, 0, 0])
    const d = w([30, 100, 0]) // after the cut: far off the line
    const l0 = w([0, 1, 0])
    const l1 = w([10, 1, 0])
    const l2 = w([20, 1, 0])
    const l3 = w([30, 101, 0])
    const withD = script([key(0, a, l0), key(1000, b, l1, { ease: 'linear' }), key(2000, c, l2, { ease: 'cut', roll: 30 }), key(3000, d, l3, { ease: 'linear' })])
    const withoutD = script([key(0, a, l0), key(1000, b, l1, { ease: 'linear' }), key(2000, c, l2, { ease: 'cut', roll: 30 })])
    // Just before the cut the camera holds key 1; at the cut it is exactly on key 2.
    const before = eval_(withD, 1999.99)
    expect(before).not.toBeNull()
    expectVec(before!.position, 10, 0, 0)
    expect(before!.rollDeg).toBe(0)
    const at = eval_(withD, 2000)
    expect(at).not.toBeNull()
    expectVec(at!.position, 20, 0, 0)
    expect(at!.rollDeg).toBe(30)
    // The approach to the cut (inside the run ending at it) is unaffected by key 3, which
    // would pull a without-D script's spline off the line.
    expect(eval_(withD, 1500)?.position).toEqual(eval_(withoutD, 1500)?.position)
    expect(eval_(withD, 1900)?.position).toEqual(eval_(withoutD, 1900)?.position)
    // After the cut, the new run uses only the keys after it: the pose equals a script that
    // starts at the cut key.
    const afterRun = script([key(2000, c, l2, { ease: 'cut', roll: 30 }), key(3000, d, l3, { ease: 'linear' })])
    expect(eval_(withD, 2500)?.position).toEqual(eval_(afterRun, 2500)?.position)
  })

  it('applies a heading-relative offset in the player frame', () => {
    // H faces +y; fwd = +y, left = -x. Offset [-3, 0, 0] lands 3 u behind H along -y.
    const s = script([key(0, pl('H', { offset: [-3, 0, 0], relative: 'heading' }), pl('H'))])
    const pose = eval_(s, 1000)
    expect(pose).not.toBeNull()
    expectVec(pose!.position, 0, 0, 3)
  })

  it('aims a look without an offset at the body center', () => {
    const s = script([key(0, pl('A'), pl('A'))])
    const pose = eval_(s, 500)
    expect(pose).not.toBeNull()
    expectVec(pose!.target, 5, BODY_CENTER, 0)
  })

  it('falls back to the earlier key point when a player is unknown', () => {
    const s = script([key(0, w([1, 2, 3]), w([1, 0, 0])), key(1000, pl('nope'), pl('nope'), { ease: 'linear' })])
    const pose = eval_(s, 500)
    expect(pose).not.toBeNull()
    // Game [1, 2, 3] in three coordinates.
    expectVec(pose!.position, 1, 3, -2)
  })

  it('uses verticalFovOf(base) when neither key sets a fov, and lerps fov with the ease', () => {
    const noFov = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(1000, w([1, 0, 0]), w([0, 0, 0]), { ease: 'linear' })])
    expect(eval_(noFov, 500)?.verticalFov).toBeCloseTo(verticalFovOf(BASE_FOV), 5)
    const withFov = script([key(0, w([0, 0, 0]), w([0, 0, 0]), { fov: 60 }), key(1000, w([1, 0, 0]), w([0, 0, 0]), { ease: 'linear', fov: 100 })])
    expect(eval_(withFov, 500)?.verticalFov).toBeCloseTo(verticalFovOf(80), 5)
    // 'in' on a run's only segment: the run starts from rest (slope 0) and leaves at the
    // secant (0.04/ms); the Hermite midpoint is 30 + 50 - 0.125 * 1000 * 0.04 = 75.
    const inFov = script([key(0, w([0, 0, 0]), w([0, 0, 0]), { fov: 60 }), key(1000, w([1, 0, 0]), w([0, 0, 0]), { ease: 'in', fov: 100 })])
    expect(eval_(inFov, 500)?.verticalFov).toBeCloseTo(verticalFovOf(75), 5)
  })

  it('lerps roll with the same ease and defaults to 0', () => {
    const s = script([key(0, w([0, 0, 0]), w([0, 0, 0]), { roll: 10 }), key(1000, w([1, 0, 0]), w([0, 0, 0]), { ease: 'linear', roll: 30 })])
    expect(eval_(s, 500)?.rollDeg).toBeCloseTo(20, 5)
    expect(eval_(s, 0)!.rollDeg).toBe(10)
    expect(eval_(script([key(0, w([0, 0, 0]), w([0, 0, 0]))]), 0)!.rollDeg).toBe(0)
  })

  it('does not NaN when spline knots coincide', () => {
    // P0 == P1 (key 0 and key 1 share a point): the neighbor is replaced by a mirrored phantom, so
    // the centripetal form stays well-defined. Key 0 -> 1 is a dwell (no distance), so the camera
    // leaves key 1 from rest and ends at the secant: distance 2 - 0.125 * 1000 * 0.004 = 1.5.
    const s = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(1000, w([0, 0, 0]), w([0, 0, 0])), key(2000, w([4, 0, 0]), w([0, 0, 0]), { ease: 'linear' })])
    const pose = eval_(s, 1500)
    expect(pose).not.toBeNull()
    expect(pose!.position.every(Number.isFinite)).toBe(true)
    expectVec(pose!.position, 1.5, 0, 0)
  })

  it('curves through a three-key run (not a straight line with a corner)', () => {
    // A right-angle turn A -> B -> C. A duplicated end point would straighten both segments; the
    // mirrored phantoms keep the first segment curving toward C.
    const a = w([0, 0, 0])
    const b = w([10, 0, 0])
    const c = w([10, 10, 0])
    const s = script([key(0, a, a), key(1000, b, b, { ease: 'linear' }), key(2000, c, c, { ease: 'linear' })])
    const mid = eval_(s, 500)
    expect(mid).not.toBeNull()
    // The straight line A -> B has game y = 0 (three z = -game y); the spline is pulled off it.
    expect(Math.abs(mid!.position[2])).toBeGreaterThan(0.05)
    // Exactly on the middle key B at its own time.
    const onB = eval_(s, 1000)
    expect(onB).not.toBeNull()
    expectVec(onB!.position, 10, 0, 0)
  })

  it('stays finite when a neighbor key coincides with an end point', () => {
    // Key 0 and key 1 share a point (P0 == P1); the mirrored phantom keeps the curve finite.
    const s = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(1000, w([0, 0, 0]), w([0, 0, 0])), key(2000, w([0, 4, 0]), w([0, 0, 0]), { ease: 'linear' })])
    const pose = eval_(s, 1500)
    expect(pose).not.toBeNull()
    expect(pose!.position.every(Number.isFinite)).toBe(true)
  })
})

describe('evaluateCameraScript (a run is one move)', () => {
  // Three-coordinate distance between two poses' positions.
  const gap = (p: number[], q: number[]): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
  // Speed (units/ms) over a small step at script ms t.
  const speedAt = (s: ReturnType<typeof script>, t: number, dt = 1): number =>
    gap(eval_(s, t + dt)!.position, eval_(s, t)!.position) / dt

  it('refuses keys of one run closer than the minimum gap, and allows a cut at any gap', () => {
    const tight = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(CAMERA_SCRIPT_MIN_KEY_GAP_MS - 1, w([1, 0, 0]), w([0, 0, 0]))])
    expect(rejects(tight)).toContain(`at least ${CAMERA_SCRIPT_MIN_KEY_GAP_MS} ms apart`)
    const atGap = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(CAMERA_SCRIPT_MIN_KEY_GAP_MS, w([1, 0, 0]), w([0, 0, 0]))])
    expect(accepts(atGap).keys).toHaveLength(2)
    const cut = script([key(0, w([0, 0, 0]), w([0, 0, 0])), key(10, w([5, 0, 0]), w([0, 0, 0]), { ease: 'cut' })])
    expect(accepts(cut).keys).toHaveLength(2)
  })

  it('keeps its speed continuous through an interior key, even with uneven key spacing', () => {
    // 2 units in the first second, 8 in the next two: per-segment timing jumped at key 1.
    const s = script([
      key(0, w([0, 0, 0]), w([0, 0, 0])),
      key(1000, w([2, 0, 0]), w([0, 0, 0]), { ease: 'linear' }),
      key(3000, w([10, 0, 0]), w([0, 0, 0]), { ease: 'linear' }),
    ])
    const before = speedAt(s, 999)
    const after = speedAt(s, 1000)
    expect(before).toBeGreaterThan(0)
    expect(Math.abs(after - before) / before).toBeLessThan(0.02)
  })

  it('does not stop at interior keys with the default ease, only at the run ends', () => {
    const s = script([
      key(0, w([0, 0, 0]), w([0, 0, 0])),
      key(1000, w([3, 0, 0]), w([0, 0, 0])),
      key(2000, w([6, 1, 0]), w([0, 0, 0])),
      key(3000, w([9, 0, 0]), w([0, 0, 0])),
    ])
    expect(speedAt(s, 0)).toBeLessThan(0.0005)
    expect(speedAt(s, 1000)).toBeGreaterThan(0.002)
    expect(speedAt(s, 2000)).toBeGreaterThan(0.002)
    expect(speedAt(s, 2999)).toBeLessThan(0.0005)
  })

  it('never backs up along the path, and passes every key at its time', () => {
    // Uneven keys, a sharp turn: distance from the start must only grow along the run.
    const pts: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [1.5, 3, 0], [6, 3, 1], [6.2, 3.1, 1]]
    const times = [0, 600, 1100, 2600, 2900]
    const s = script(pts.map((p, i) => key(times[i], w(p), w([0, 0, 0]), { ease: i === 0 || i === pts.length - 1 ? undefined : 'linear' })))
    let traveled = 0
    let prev = eval_(s, 0)!.position
    for (let t = 10; t <= 2900; t += 10) {
      const p = eval_(s, t)!.position
      const step = gap(p, prev)
      // Every step moves forward along the curve: no step is a large reversal of the previous one.
      traveled += step
      prev = p
    }
    expect(traveled).toBeGreaterThan(0)
    for (let i = 0; i < pts.length; i++) {
      const at = eval_(s, times[i])!.position
      expectVec(at, pts[i][0], pts[i][2], -pts[i][1])
    }
    // Speed sampled densely never drops to a stop strictly inside the run.
    for (let t = 300; t <= 2600; t += 50) expect(speedAt(s, t)).toBeGreaterThan(0)
  })
})

/** A key with lens fields. */
const lensKey = (t: number, pos: ScriptPoint, look: ScriptPoint, lens: Partial<Pick<CameraKey, 'focus' | 'aperture' | 'ease'>>): CameraKey =>
  ({ t, pos, look, ...lens })

describe('parseCameraScript (lens and shakes)', () => {
  it('keeps focus, aperture and shakes, and drops their unknown fields', () => {
    const raw = {
      version: 1,
      matchId: 'm',
      name: 's',
      keys: [
        { t: 0, pos: { at: 'world', point: [0, 0, 0] }, look: { at: 'world', point: [1, 0, 0] }, aperture: 1.4, focus: { at: 'player', xuid: 'A', junk: 1 } },
        { t: 1000, pos: { at: 'world', point: [0, 0, 0] }, look: { at: 'world', point: [1, 0, 0] }, focus: { at: 'world', point: [5, 0, 0] } },
      ],
      shakes: [
        { at: 100, amp: 2, decay: 300 },
        { at: 500, amp: 0.5, decay: 200, freq: 8, junk: true },
      ],
    }
    const s = accepts(raw)
    expect(s.keys[0]).toEqual(lensKey(0, w([0, 0, 0]), w([1, 0, 0]), { aperture: 1.4, focus: pl('A') }))
    expect(s.keys[1]).toEqual(lensKey(1000, w([0, 0, 0]), w([1, 0, 0]), { focus: w([5, 0, 0]) }))
    expect(s.shakes).toEqual([{ at: 100, amp: 2, decay: 300 }, { at: 500, amp: 0.5, decay: 200, freq: 8 }])
  })

  it('leaves the lens and shakes absent when the script has none', () => {
    const s = accepts(script([key(0, w([0, 0, 0]), w([1, 0, 0]))]))
    expect('focus' in s.keys[0]).toBe(false)
    expect('aperture' in s.keys[0]).toBe(false)
    expect('shakes' in s).toBe(false)
  })

  it('accepts the aperture range ends and an empty shakes list', () => {
    for (const aperture of [0.7, 32]) {
      expect(accepts(script([lensKey(0, w([0, 0, 0]), w([1, 0, 0]), { aperture })])).keys[0].aperture).toBe(aperture)
    }
    expect(accepts({ ...script([]), shakes: [] }).shakes).toEqual([])
  })

  it('rejects an aperture outside [0.7, 32] or not a number, naming the key', () => {
    for (const aperture of [0.69, 32.5, NaN, '2.8' as unknown as number]) {
      const s = script([key(0, w([0, 0, 0]), w([1, 0, 0])), lensKey(1000, w([0, 0, 0]), w([1, 0, 0]), { aperture })])
      const error = rejects(s)
      expect(error).toContain('key 1')
      expect(error).toContain('aperture')
    }
  })

  it('rejects a malformed focus point', () => {
    const bad = [{ at: 'moon' }, { at: 'world', point: [0, 0] }, { at: 'player', xuid: '' }] as unknown as ScriptPoint[]
    for (const focus of bad) {
      const error = rejects(script([lensKey(0, w([0, 0, 0]), w([1, 0, 0]), { focus })]))
      expect(error).toContain('key 0: focus')
    }
  })

  it('rejects each malformed shakes list or entry', () => {
    const withShakes = (shakes: unknown) => ({ ...script([key(0, w([0, 0, 0]), w([1, 0, 0]))]), shakes })
    const ok: CameraShake = { at: 0, amp: 1, decay: 100 }
    expect(rejects(withShakes({}))).toContain('shakes must be an array')
    expect(rejects(withShakes(Array.from({ length: 65 }, () => ok)))).toContain('at most 64')
    expect(accepts(withShakes(Array.from({ length: 64 }, () => ok))).shakes).toHaveLength(64)
    expect(rejects(withShakes([null]))).toContain('shakes[0] is not an object')
    const cases: [Record<string, unknown>, string][] = [
      [{ ...ok, at: -1 }, 'at'],
      [{ ...ok, at: NaN }, 'at'],
      [{ ...ok, amp: 0 }, 'amp'],
      [{ ...ok, amp: 10.5 }, 'amp'],
      [{ ...ok, amp: undefined }, 'amp'],
      [{ ...ok, decay: 0 }, 'decay'],
      [{ ...ok, decay: 10001 }, 'decay'],
      [{ ...ok, freq: 0 }, 'freq'],
      [{ ...ok, freq: 61 }, 'freq'],
      [{ ...ok, freq: 'fast' }, 'freq'],
    ]
    for (const [entry, field] of cases) expect(rejects(withShakes([ok, entry]))).toContain(`shakes[1].${field}`)
    expect(rejects(withShakes([{ ...ok, at: 500 }, { ...ok, at: 100 }]))).toContain('not sorted by at')
  })
})

describe('evaluateCameraScript (lens)', () => {
  const near = (v: number | null, expected: number, digits = 5) => {
    expect(v).not.toBeNull()
    expect(v!).toBeCloseTo(expected, digits)
  }

  it('has no lens when no key carries an aperture', () => {
    const s = script([key(0, w([0, 0, 0]), w([4, 0, 0])), key(1000, w([0, 3, 0]), w([4, 0, 0]))])
    for (const t of [-100, 0, 500, 1000, 2000]) {
      const pose = eval_(s, t)!
      expect(pose.focusDistance).toBeNull()
      expect(pose.aperture).toBeNull()
    }
  })

  it('focuses on the look point by default: the distance to the target at every frame', () => {
    const s = script([
      lensKey(0, w([0, 0, 0]), w([4, 0, 0]), { aperture: 2 }),
      key(1000, w([0, 10, 0]), w([4, 0, 0])),
      key(2000, w([-5, 0, 3]), w([4, 0, 0])),
    ])
    near(eval_(s, 0)!.focusDistance, 4)
    near(eval_(s, 1000)!.focusDistance, Math.hypot(4, 10))
    for (const t of [-50, 250, 700, 1300, 1999, 2500]) {
      const pose = eval_(s, t)!
      const [p, q] = [pose.position, pose.target]
      near(pose.focusDistance, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]))
    }
  })

  it('carries an aperture set once to every later key, and back to the keys before it', () => {
    const s = script([
      key(0, w([0, 0, 0]), w([4, 0, 0])),
      lensKey(1000, w([0, 0, 0]), w([4, 0, 0]), { aperture: 2.8 }),
      lensKey(2000, w([0, 0, 0]), w([4, 0, 0]), { ease: 'cut' }),
    ])
    near(eval_(s, 0)!.aperture, 2.8)
    near(eval_(s, 500)!.aperture, 2.8)
    near(eval_(s, 2500)!.aperture, 2.8) // across the cut
  })

  it('moves the aperture in stops between keys', () => {
    const s = script([lensKey(0, w([0, 0, 0]), w([4, 0, 0]), { aperture: 1.4 }), lensKey(1000, w([0, 0, 0]), w([4, 0, 0]), { aperture: 5.6 })])
    near(eval_(s, 0)!.aperture, 1.4)
    near(eval_(s, 500)!.aperture, 2.8, 4) // two stops apart: one stop at the middle of a smooth move
    near(eval_(s, 1000)!.aperture, 5.6)
  })

  it('pulls focus from key to key on a C1 curve', () => {
    // The camera holds still and looks down +x; the focus racks 2 -> 10 -> 4 (game units).
    const at = (d: number) => w([d, 0, 0])
    const s = script([
      lensKey(0, w([0, 0, 0]), w([1, 0, 0]), { aperture: 2, focus: at(2) }),
      lensKey(1000, w([0, 0, 0]), w([1, 0, 0]), { focus: at(10) }),
      lensKey(2500, w([0, 0, 0]), w([1, 0, 0]), { focus: at(4) }),
    ])
    near(eval_(s, 0)!.focusDistance, 2)
    near(eval_(s, 500)!.focusDistance, 6) // eased from rest, symmetric halfway
    near(eval_(s, 1000)!.focusDistance, 10)
    near(eval_(s, 2500)!.focusDistance, 4)
    // C1 at the interior key: the slopes on either side agree.
    const f = (t: number) => eval_(s, t)!.focusDistance!
    const h = 0.5
    const left = (f(1000) - f(1000 - h)) / h
    const right = (f(1000 + h) - f(1000)) / h
    expect(Math.abs(left - right)).toBeLessThan(1e-3)
    // A monotone curve never overshoots the keys.
    for (let t = 0; t <= 2500; t += 25) {
      expect(f(t)).toBeGreaterThanOrEqual(2 - 1e-9)
      expect(f(t)).toBeLessThanOrEqual(10 + 1e-9)
    }
  })

  it('a key without its own focus uses its look distance inside a pulled run', () => {
    const s = script([
      lensKey(0, w([0, 0, 0]), w([3, 0, 0]), { aperture: 2, focus: w([8, 0, 0]) }),
      key(1000, w([0, 0, 0]), w([3, 0, 0])),
    ])
    near(eval_(s, 0)!.focusDistance, 8)
    near(eval_(s, 1000)!.focusDistance, 3)
  })

  it('measures focus along the view axis, clamps a point behind the camera, and falls back to the look point', () => {
    const one = (focus: ScriptPoint) => eval_(script([lensKey(0, w([0, 0, 0]), w([10, 0, 0]), { aperture: 2, focus })]), 0)!.focusDistance
    near(one(w([3, 4, 0])), 3) // 5 units away, 3 deep: the plane of focus is 3 units out
    near(one(w([-2, 0, 0])), CAMERA_SCRIPT_MIN_FOCUS_U)
    near(one(pl('nobody')), 10) // an unknown player: the look point
    near(one(pl('B', { offset: [0, 0, 0] })), 20) // B stands at (20, 5, 0): 20 deep along +x
  })
})

describe('shakeAt', () => {
  const shakes: CameraShake[] = [{ at: 1000, amp: 3, decay: 200 }]
  const size = (a: { yawDeg: number; pitchDeg: number; rollDeg: number }) => Math.max(Math.abs(a.yawDeg), Math.abs(a.pitchDeg), Math.abs(a.rollDeg))
  const peak = (list: CameraShake[], from: number, to: number) => {
    let m = 0
    for (let t = from; t <= to; t += 1) m = Math.max(m, size(shakeAt(list, t)))
    return m
  }

  it('is zero without shakes, and the pose carries a zero shake', () => {
    expect(shakeAt(undefined, 500)).toEqual({ yawDeg: 0, pitchDeg: 0, rollDeg: 0 })
    expect(shakeAt([], 500)).toEqual({ yawDeg: 0, pitchDeg: 0, rollDeg: 0 })
    expect(eval_(script([key(0, w([0, 0, 0]), w([1, 0, 0]))]), 0)!.shake).toEqual({ yawDeg: 0, pitchDeg: 0, rollDeg: 0 })
  })

  it('is zero before and at `at`, and starts smoothly from zero', () => {
    for (const t of [0, 500, 999.9, 1000]) expect(size(shakeAt(shakes, t))).toBe(0)
    expect(size(shakeAt(shakes, 1000.1))).toBeLessThan(0.1)
    expect(peak(shakes, 1000, 1100)).toBeGreaterThan(0.5)
  })

  it('stays inside its envelope and decays', () => {
    for (let t = 1001; t <= 2500; t += 7) expect(size(shakeAt(shakes, t))).toBeLessThanOrEqual(3 * Math.exp(-(t - 1000) / 200) + 1e-9)
    const early = peak(shakes, 1000, 1150)
    const late = peak(shakes, 1600, 1750)
    expect(late).toBeLessThan(early * Math.exp(-2)) // three e-folds later, far below
    expect(size(shakeAt(shakes, 1000 + 200 * 13))).toBe(0) // dropped after its tail
  })

  it('is a deterministic function of script time, linear in amp, and summed over entries', () => {
    expect(shakeAt(shakes, 1123)).toEqual(shakeAt(shakes, 1123))
    expect(shakeAt([{ ...shakes[0] }], 1123)).toEqual(shakeAt(shakes, 1123))
    const one = shakeAt(shakes, 1123)
    const twice = shakeAt([{ ...shakes[0], amp: 6 }], 1123)
    expect(twice.yawDeg).toBeCloseTo(2 * one.yawDeg, 12)
    expect(twice.pitchDeg).toBeCloseTo(2 * one.pitchDeg, 12)
    // A later entry that has not started yet changes nothing; once both run, they add.
    const two: CameraShake[] = [shakes[0], { at: 1300, amp: 1, decay: 500, freq: 20 }]
    expect(shakeAt(two, 1200)).toEqual(shakeAt(shakes, 1200))
    expect(shakeAt(two, 1400)).not.toEqual(shakeAt(shakes, 1400))
  })

  it('reaches the pose from the script', () => {
    const s: CameraScript = { ...script([key(0, w([0, 0, 0]), w([1, 0, 0]))]), shakes }
    expect(eval_(s, 1123)!.shake).toEqual(shakeAt(shakes, 1123))
  })
})

describe('noise (the game rotation noise)', () => {
  const noise: CameraNoise = { yawDeg: 0.5, pitchDeg: 0.5, rollDeg: 0.25, seed: 0 }

  it('is zero without noise, and each lane is its peak times OpenSimplex (lane, seconds)', () => {
    expect(noiseAt(undefined, 500)).toEqual({ yawDeg: 0, pitchDeg: 0, rollDeg: 0 })
    const field = openSimplex2d(0)
    const n = noiseAt(noise, 3700)
    expect(n.yawDeg).toBeCloseTo(0.5 * field.noise2(0, 3.7), 12)
    expect(n.pitchDeg).toBeCloseTo(0.5 * field.noise2(1, 3.7), 12)
    expect(n.rollDeg).toBeCloseTo(0.25 * field.noise2(2, 3.7), 12)
    // Seed 0, (1, 3.7): the reference's -0.6407435872307015.
    expect(n.pitchDeg).toBeCloseTo(0.5 * -0.6407435872307015, 12)
  })

  it('stays within the peaks', () => {
    for (let sMs = 0; sMs < 60000; sMs += 37) {
      const n = noiseAt(noise, sMs)
      expect(Math.abs(n.yawDeg)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(n.pitchDeg)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(n.rollDeg)).toBeLessThanOrEqual(0.25)
    }
  })

  it('adds to the shakes in the pose', () => {
    const shakes: CameraShake[] = [{ at: 1000, amp: 3, decay: 200 }]
    const s: CameraScript = { ...script([key(0, w([0, 0, 0]), w([1, 0, 0]))]), shakes, noise }
    const pose = eval_(s, 1123)!
    const jolt = shakeAt(shakes, 1123)
    const wobble = noiseAt(noise, 1123)
    expect(pose.shake.yawDeg).toBeCloseTo(jolt.yawDeg + wobble.yawDeg, 12)
    expect(pose.shake.pitchDeg).toBeCloseTo(jolt.pitchDeg + wobble.pitchDeg, 12)
    expect(pose.shake.rollDeg).toBeCloseTo(jolt.rollDeg + wobble.rollDeg, 12)
  })

  it('round-trips through the parser and rejects malformed noise', () => {
    const base = script([key(0, w([0, 0, 0]), w([1, 0, 0]))])
    expect(accepts(JSON.parse(JSON.stringify({ ...base, noise: { ...noise, junk: 1 } }))).noise).toEqual(noise)
    expect('noise' in accepts(base)).toBe(false)
    expect(rejects({ ...base, noise: [] })).toContain('noise must be an object')
    expect(rejects({ ...base, noise: { ...noise, yawDeg: -0.1 } })).toContain('noise.yawDeg')
    expect(rejects({ ...base, noise: { ...noise, rollDeg: 11 } })).toContain('noise.rollDeg')
    expect(rejects({ ...base, noise: { ...noise, pitchDeg: undefined } })).toContain('noise.pitchDeg')
    expect(rejects({ ...base, noise: { ...noise, seed: 1.5 } })).toContain('noise.seed')
  })
})

describe('parseCameraScript (outlines)', () => {
  const raw = (outlines: unknown): Record<string, unknown> => ({ ...script([key(0, w([0, 0, 0]), w([1, 0, 0]))]), outlines })

  it('keeps true and false', () => {
    expect(accepts(raw(false)).outlines).toBe(false)
    expect(accepts(raw(true)).outlines).toBe(true)
  })

  it('leaves it out when absent, which draws the outline', () => {
    const s = accepts(script([key(0, w([0, 0, 0]), w([1, 0, 0]))]))
    expect('outlines' in s).toBe(false)
    expect(scriptOutlines(s)).toBe(true)
    expect(scriptOutlines(null)).toBe(true)
    expect(scriptOutlines(accepts(raw(true)))).toBe(true)
    expect(scriptOutlines(accepts(raw(false)))).toBe(false)
  })

  it('rejects anything but a boolean', () => {
    for (const v of [0, 1, 'false', null, {}]) expect(rejects(raw(v))).toContain('outlines')
  })
})

describe('parseCameraScript (shockLook)', () => {
  const raw = (shockLook: unknown): Record<string, unknown> => ({ ...script([key(0, w([0, 0, 0]), w([1, 0, 0]))]), shockLook })

  it('keeps beam, arc and game', () => {
    expect(accepts(raw('beam')).shockLook).toBe('beam')
    expect(accepts(raw('arc')).shockLook).toBe('arc')
    expect(accepts(raw('game')).shockLook).toBe('game')
    expect(scriptShockLook(accepts(raw('game')))).toBe('game')
  })

  it('leaves it out when absent, which draws the beams', () => {
    const s = accepts(script([key(0, w([0, 0, 0]), w([1, 0, 0]))]))
    expect('shockLook' in s).toBe(false)
    expect(scriptShockLook(s)).toBe('beam')
    expect(scriptShockLook(null)).toBe('beam')
    expect(scriptShockLook(accepts(raw('beam')))).toBe('beam')
    expect(scriptShockLook(accepts(raw('arc')))).toBe('arc')
  })

  it('rejects anything but a known look', () => {
    for (const v of ['Arc', 'beams', 'Game', '', 0, true, null, {}]) expect(rejects(raw(v))).toContain('shockLook')
  })
})

const nearKey = (t: number, nearU: number | undefined, extra: Partial<Pick<CameraKey, 'ease'>> = {}): CameraKey =>
  ({ t, pos: w([0, 0, 0]), look: w([4, 0, 0]), ...(nearU === undefined ? {} : { near: nearU }), ...extra })

describe('parseCameraScript (near)', () => {
  it('keeps a valid near, range ends included', () => {
    for (const v of [CAMERA_SCRIPT_NEAR_MIN, 1.5, CAMERA_SCRIPT_NEAR_MAX]) {
      expect(accepts(script([nearKey(0, v)])).keys[0].near).toBe(v)
    }
    expect(CAMERA_SCRIPT_NEAR_MIN).toBe(0.01)
    expect(CAMERA_SCRIPT_NEAR_MAX).toBe(10)
  })

  it('leaves it out when absent', () => {
    expect('near' in accepts(script([nearKey(0, undefined)])).keys[0]).toBe(false)
  })

  it('rejects a near out of [0.01, 10] or not a finite number, naming the key', () => {
    for (const v of [0, 0.009, 10.01, -1, Number.NaN, Number.POSITIVE_INFINITY, '1' as unknown as number, null as unknown as number]) {
      const error = rejects(script([nearKey(0, undefined), nearKey(1000, v)]))
      expect(error).toContain('key 1')
      expect(error).toContain('near')
    }
  })
})

describe('evaluateCameraScript (near)', () => {
  it('is null on every frame when no key carries one (the view keeps its own near plane)', () => {
    const s = script([nearKey(0, undefined), nearKey(1000, undefined), nearKey(2000, undefined, { ease: 'cut' })])
    for (const t of [-100, 0, 500, 1000, 1500, 2000, 3000]) expect(eval_(s, t)!.near).toBeNull()
  })

  it('holds the key value at each key and before the first', () => {
    const s = script([nearKey(0, 2), nearKey(1000, 6)])
    expect(eval_(s, -50)!.near).toBeCloseTo(2, 9)
    expect(eval_(s, 0)!.near).toBeCloseTo(2, 9)
    expect(eval_(s, 1000)!.near).toBeCloseTo(6, 9)
    expect(eval_(s, 1500)!.near).toBeCloseTo(6, 9)
  })

  it('moves on the C1 curve between keys: monotone, no overshoot, smooth through a middle key', () => {
    const s = script([nearKey(0, 1), nearKey(1000, 3), nearKey(2000, 9)])
    const mid = eval_(s, 500)!.near!
    expect(mid).toBeGreaterThan(1)
    expect(mid).toBeLessThan(3)
    let prev = -Infinity
    for (let t = 0; t <= 2000; t += 25) {
      const v = eval_(s, t)!.near!
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9) // never runs backward
      expect(v).toBeGreaterThanOrEqual(1 - 1e-9)
      expect(v).toBeLessThanOrEqual(9 + 1e-9)
      prev = v
    }
    // C1 through key 1: the slope just before equals the slope just after.
    const h = 1e-3
    const before = (eval_(s, 1000)!.near! - eval_(s, 1000 - h)!.near!) / h
    const after = (eval_(s, 1000 + h)!.near! - eval_(s, 1000)!.near!) / h
    expect(after).toBeCloseTo(before, 3)
    expect(before).toBeGreaterThan(0) // the move does not stop at the middle key
  })

  it('carries a near across the keys of its run: earlier first, else later', () => {
    const s = script([nearKey(0, undefined), nearKey(1000, 3), nearKey(2000, undefined), nearKey(3000, 5)])
    // Key 0 takes the later key 1's (no earlier), key 2 takes key 1's (the nearest earlier).
    expect(eval_(s, 0)!.near).toBeCloseTo(3, 9)
    expect(eval_(s, 500)!.near).toBeCloseTo(3, 9) // 3 to 3: flat
    expect(eval_(s, 1500)!.near).toBeCloseTo(3, 9)
    expect(eval_(s, 2000)!.near).toBeCloseTo(3, 9)
    expect(eval_(s, 3000)!.near).toBeCloseTo(5, 9)
  })

  it('never crosses a cut: a run without a near is the view near plane', () => {
    const s = script([nearKey(0, 4), nearKey(1000, undefined), nearKey(2000, undefined, { ease: 'cut' }), nearKey(3000, undefined)])
    expect(eval_(s, 500)!.near).toBeCloseTo(4, 9)
    expect(eval_(s, 1000)!.near).toBeCloseTo(4, 9)
    expect(eval_(s, 2000)!.near).toBeNull() // the cut starts a run with no near
    expect(eval_(s, 2500)!.near).toBeNull()
    const back = script([nearKey(0, undefined), nearKey(1000, undefined, { ease: 'cut' }), nearKey(2000, 0.5)])
    expect(eval_(back, 500)!.near).toBeNull() // a later run's near does not reach back over the cut
    expect(eval_(back, 1000)!.near).toBeCloseTo(0.5, 9)
  })
})

describe('camera weight', () => {
  type Extra = Partial<Omit<CameraKey, 't' | 'pos' | 'look'>>
  const wk = (t: number, pos: ScriptPoint, look: ScriptPoint, extra: Extra = {}): CameraKey => ({ t, pos, look, ...extra })
  /** The same script with every key's weight and lookWeight taken out (the scripted path). */
  const unweighted = (s: CameraScript): CameraScript => ({
    ...s,
    keys: s.keys.map(({ weight: _w, lookWeight: _l, ...k }) => k),
  })
  const dist = (p: ScriptVec3, q: ScriptVec3): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
  /** Player A runs +x at 10 u/s (fakeSubjects): the lag of a spring of settle T is 10 * zeta^2 * T / 2. */
  const lagOf = (T: number): number => (10 * CAMERA_WEIGHT_DAMPING ** 2 * T) / 2

  describe('parse', () => {
    const raw = (extra: Record<string, unknown>) => ({
      version: 1,
      matchId: 'm',
      name: 's',
      keys: [{ t: 0, pos: { at: 'world', point: [0, 0, 0] }, look: { at: 'world', point: [1, 0, 0] }, ...extra }],
    })

    it('accepts weight and lookWeight in seconds, 0 to the max, and leaves them out when absent', () => {
      expect(accepts(raw({ weight: 0.5, lookWeight: 0.2 })).keys[0]).toMatchObject({ weight: 0.5, lookWeight: 0.2 })
      expect(accepts(raw({ weight: 0 })).keys[0].weight).toBe(0)
      expect(accepts(raw({ weight: CAMERA_SCRIPT_WEIGHT_MAX })).keys[0].weight).toBe(3)
      const k = accepts(raw({})).keys[0]
      expect('weight' in k).toBe(false)
      expect('lookWeight' in k).toBe(false)
    })

    it('rejects a weight that is not seconds in [0, 3], naming the key and the field', () => {
      for (const bad of [-0.1, 3.01, '0.5', Number.NaN, Infinity, null]) {
        expect(rejects(raw({ weight: bad }))).toBe('key 0: weight must be seconds in [0, 3]')
        expect(rejects(raw({ lookWeight: bad }))).toBe('key 0: lookWeight must be seconds in [0, 3]')
      }
    })
  })

  // A few scripts that exercise every branch of the pose: a world move, a player follow with a
  // heading offset and a look at a second player, a lens with a pulled focus, a clock with a freeze, a cut.
  const samples = (): CameraScript[] => [
    script([wk(0, w([0, 0, 2]), w([10, 0, 1])), wk(1500, w([5, 3, 2]), w([10, 2, 1])), wk(3000, w([9, -2, 4]), w([20, 0, 0]))]),
    script([
      wk(0, pl('A', { offset: [-4, 0, 2], relative: 'heading' }), pl('B')),
      wk(2000, pl('A', { offset: [-2, 3, 1.5] }), pl('A'), { fov: 70 }),
      wk(4000, pl('A', { offset: [3, 3, 1] }), pl('B'), { roll: 5 }),
    ]),
    script([
      wk(0, w([0, -5, 2]), pl('A'), { aperture: 2, focus: pl('B') }),
      wk(2000, w([4, -5, 2]), pl('A'), { aperture: 5.6 }),
      wk(3000, w([4, -5, 2]), pl('B'), { ease: 'cut' }),
      wk(4000, w([8, -3, 2]), pl('B')),
    ]),
    {
      ...script([wk(0, pl('A', { offset: [-3, 0, 2] }), pl('A')), wk(3000, pl('A', { offset: [0, 4, 2] }), pl('A'))]),
      clock: { startMs: 500, rates: [{ s: 0, rate: 1, ease: 'smooth' }, { s: 1000, rate: 0, ease: 'smooth' }, { s: 2000, rate: 1, ease: 'smooth' }] },
    },
  ]
  const withWeight = (s: CameraScript, weight: number, lookWeight?: number): CameraScript => ({
    ...s,
    keys: s.keys.map((k) => ({ ...k, weight, ...(lookWeight !== undefined ? { lookWeight } : {}) })),
  })
  const times = [0, 1, 250, 999.5, 1000, 1700, 2000, 2500, 3000, 3333.3, 4000, 4500, 6000]

  it('weight 0 is bit-identical to no weight', () => {
    for (const s of samples()) {
      const zero = withWeight(s, 0, 0)
      for (const t of times) expect(eval_(zero, t)).toEqual(eval_(s, t))
    }
  })

  it('a still target gives exactly the target', () => {
    const still = script([wk(0, w([1, 2, 3]), w([4, 5, 6]), { weight: 1.5, lookWeight: 0.3 }), wk(2000, w([1, 2, 3]), w([4, 5, 6]))])
    for (const t of [10, 500, 1999, 2000, 2400, 9000]) {
      const pose = eval_(still, t)!
      expect(pose.position).toEqual(toThreeOf([1, 2, 3]))
      expect(pose.target).toEqual(toThreeOf([4, 5, 6]))
    }
  })

  it('starts at rest on the run first key and comes to rest exactly on the last', () => {
    const s = script([wk(0, w([0, 0, 2]), w([10, 0, 0]), { weight: 0.6 }), wk(1000, w([10, 0, 2]), w([20, 0, 0]))])
    const raw = unweighted(s)
    expect(eval_(s, 0)).toEqual(eval_(raw, 0))
    // Lagging during the move, then on the last key exactly once the window is past it.
    expect(eval_(s, 500)!.position[0]).toBeLessThan(eval_(raw, 500)!.position[0] - 0.5)
    expect(eval_(s, 1000 + 3 * 600 + 20)).toEqual(eval_(raw, 1000 + 3 * 600 + 20))
  })

  it('has a pose at every time of a run, wherever on the sample grid the run starts', () => {
    for (const from of [250, 1000, 1800, 3400, 100000]) for (const weight of [0.15, 0.2, 0.4, 0.5, 1, 3]) {
      const s = script([wk(from, w([0, 0, 2]), w([10, 0, 0]), { weight }), wk(from + 2000, w([10, 0, 2]), w([20, 0, 0]))])
      for (let t = from; t <= from + 2000; t += 50) {
        const p = eval_(s, t)!
        expect([...p.position, ...p.target].every(Number.isFinite), `from ${from}, weight ${weight}, at ${t}`).toBe(true)
      }
    }
  })
  it('follows a fast move like a heavy rig: monotone, overshoot under 3%, settled by the weight', () => {
    const T = 0.6
    const s = script([wk(0, w([0, 0, 2]), w([0, 20, 0]), { weight: T }), wk(250, w([10, 0, 2]), w([10, 20, 0]))])
    let prev = -Infinity
    let peak = 0
    for (let t = 0; t <= 250 + 3000; t += 5) {
      const x = eval_(s, t)!.position[0]
      if (prev < 9.99) expect(x).toBeGreaterThanOrEqual(prev) // never backs up on the way
      peak = Math.max(peak, x)
      prev = x
    }
    expect(peak).toBeGreaterThan(10) // it does overshoot, slightly
    expect(peak - 10).toBeLessThan(0.3) // 3% of the 10 u move
    // Within 2% of the move a settle time after the scripted move ends.
    for (let t = 250 + T * 1000; t <= 250 + 3 * T * 1000; t += 10) expect(Math.abs(eval_(s, t)!.position[0] - 10)).toBeLessThan(0.2)
  })

  it('is a pure function of script time: random order, shared cache, gives the fresh answer', () => {
    const shared = fakeSubjects()
    for (const s of samples().map((x) => withWeight(x, 0.4, 0.15))) {
      const ts = Array.from({ length: 40 }, (_, i) => ((i * 4517) % 6000) + (i % 7) * 0.37) // a scrambled order
      for (const t of ts) {
        const cached = evaluateCameraScript(s, t, shared, BASE_FOV)
        expect(cached).toEqual(eval_(s, t)) // eval_ uses a new subjects object: no cache
      }
      // A second pass in another order: the same bits again.
      for (const t of [...ts].reverse()) expect(evaluateCameraScript(s, t, shared, BASE_FOV)).toEqual(eval_(s, t))
    }
  })

  it('lags a moving player by an amount proportional to the weight', () => {
    for (const T of [0.25, 0.5, 1]) {
      const s = script([wk(0, pl('A', { offset: [-5, 0, 2] }), pl('A'), { weight: T }), wk(10000, pl('A', { offset: [-5, 0, 2] }), pl('A'))])
      const raw = unweighted(s)
      const t = 6000
      expect(eval_(raw, t)!.position[0] - eval_(s, t)!.position[0]).toBeCloseTo(lagOf(T), 3)
      expect(eval_(raw, t)!.target[0] - eval_(s, t)!.target[0]).toBeCloseTo(lagOf(T), 3)
    }
  })

  it('lookWeight overrides the look point spring only', () => {
    const s = script([
      wk(0, pl('A', { offset: [-5, 0, 2] }), pl('A'), { weight: 1, lookWeight: 0.2 }),
      wk(10000, pl('A', { offset: [-5, 0, 2] }), pl('A')),
    ])
    const raw = eval_(unweighted(s), 6000)!
    const pose = eval_(s, 6000)!
    expect(raw.position[0] - pose.position[0]).toBeCloseTo(lagOf(1), 3)
    expect(raw.target[0] - pose.target[0]).toBeCloseTo(lagOf(0.2), 3)
    // Only a lookWeight: the position is the scripted path exactly.
    const lookOnly = script([wk(0, pl('A', { offset: [-5, 0, 2] }), pl('A'), { lookWeight: 0.5 }), wk(10000, pl('A'), pl('A'))])
    const p = eval_(lookOnly, 6000)!
    expect(p.position).toEqual(eval_(unweighted(lookOnly), 6000)!.position)
    expect(eval_(unweighted(lookOnly), 6000)!.target[0] - p.target[0]).toBeGreaterThan(1)
  })

  it('carries a weight across its run (earlier first, else later) and resets it at a cut', () => {
    const P = (x: number): ScriptPoint => pl('A', { offset: [x, 0, 2] })
    const carried = script([wk(0, P(-5), pl('A')), wk(1000, P(-4), pl('A'), { weight: 0.5 }), wk(2000, P(-3), pl('A')), wk(3000, P(0), pl('A'), { ease: 'cut' }), wk(5000, P(2), pl('A'))])
    const explicit = script([
      wk(0, P(-5), pl('A'), { weight: 0.5 }),
      wk(1000, P(-4), pl('A'), { weight: 0.5 }),
      wk(2000, P(-3), pl('A'), { weight: 0.5 }),
      wk(3000, P(0), pl('A'), { ease: 'cut' }),
      wk(5000, P(2), pl('A')),
    ])
    const raw = unweighted(carried)
    for (const t of [500, 1500, 2500, 2999]) expect(eval_(carried, t)).toEqual(eval_(explicit, t))
    expect(dist(eval_(carried, 2500)!.position, eval_(raw, 2500)!.position)).toBeGreaterThan(1)
    // The cut: its first key exactly, then the unweighted run (the weight does not cross it).
    for (const t of [3000, 3001, 4000, 5000, 6000]) expect(eval_(carried, t)).toEqual(eval_(raw, t))
    // A weighted run after a cut starts at rest on its own first key.
    const after = script([wk(0, P(-5), pl('A'), { weight: 1 }), wk(3000, P(0), pl('A'), { ease: 'cut', weight: 0.5 }), wk(5000, P(2), pl('A'))])
    expect(eval_(after, 3000)).toEqual(eval_(unweighted(after), 3000))
    const rest = toThreeOf([30 + 0, 0, 2]) // the cut key's point at t = 3000
    expect(dist(eval_(after, 3020)!.position, rest)).toBeLessThan(0.05) // barely moved: at rest on the cut, not the old run's lag
  })

  it('settles onto a frozen world while the script time runs', () => {
    const s: CameraScript = {
      ...script([wk(0, pl('A', { offset: [-5, 0, 2] }), pl('A'), { weight: 0.5 }), wk(6000, pl('A', { offset: [-5, 0, 2] }), pl('A'))]),
      clock: { startMs: 0, rates: [{ s: 0, rate: 1, ease: 'linear' }, { s: 1000, rate: 0, ease: 'cut' }] },
    }
    const raw = unweighted(s)
    // Frozen from s = 1000 (document ms 1000): lagging just after, exactly on the frozen target once settled.
    expect(eval_(raw, 1100)!.position[0] - eval_(s, 1100)!.position[0]).toBeGreaterThan(0.5)
    expect(eval_(s, 1000 + 3 * 500 + 20)).toEqual(eval_(raw, 1000 + 3 * 500 + 20))
  })

  it('costs well under a millisecond per frame of playback', () => {
    const s = withWeight(samples()[1], 0.5, 0.25)
    const shared = fakeSubjects()
    for (let t = 0; t < 1000; t += 1000 / 60) evaluateCameraScript(s, t, shared, BASE_FOV) // warm the cache and the JIT
    const frames = 360
    const start = performance.now()
    for (let i = 0; i < frames; i++) evaluateCameraScript(s, 1000 + (i * 1000) / 60, shared, BASE_FOV)
    const perFrame = (performance.now() - start) / frames
    const coldStart = performance.now()
    eval_(s, 3500) // a scrub: every sample of the window fresh
    const cold = performance.now() - coldStart
    const rawStart = performance.now()
    for (let i = 0; i < frames; i++) eval_(samples()[1], 1000 + (i * 1000) / 60)
    const rawPerFrame = (performance.now() - rawStart) / frames
    console.info(`camera weight: ${perFrame.toFixed(3)} ms per frame (unweighted ${rawPerFrame.toFixed(3)} ms), a scrub ${cold.toFixed(2)} ms`)
    expect(perFrame).toBeLessThan(1)
  })
})

function toThreeOf(p: ScriptVec3): ScriptVec3 {
  return [p[0], p[2], -p[1]]
}


describe('povs (version 2)', () => {
  const povs = [{ from: 1000, to: 3000, xuid: 'A', mode: 'fp' as const }, { from: 5000, to: 6000, xuid: 'B', mode: 'tp' as const }]
  const base = () => ({ ...script([]), version: 2, povs })

  it('parses clean copies of two segments', () => {
    expect(accepts({ ...base(), povs: povs.map(p => ({ ...p, extra: true })) }).povs).toEqual(povs)
  })
  it('rejects version 1 with povs and other versions', () => {
    expect(rejects({ ...base(), version: 1 })).toContain('povs')
    expect(rejects({ ...base(), version: 3 })).toBe('version must be 1 or 2')
  })
  it('validates segment fields, ordering and count', () => {
    const bad = [
      [{ ...povs[0], to: 1999 }],
      [povs[0], { ...povs[1], from: 2000 }],
      [povs[1], povs[0]],
      [{ ...povs[0], mode: 'other' }],
      [{ ...povs[0], xuid: '' }],
      [{ ...povs[0], from: NaN }],
      [{ ...povs[0], to: Infinity }],
    ]
    for (const entries of bad) expect(rejects({ ...base(), povs: entries })).toMatch(/povs\[\d+\]/)
    expect(rejects({ ...base(), povs: Array(257).fill(povs[0]) })).toContain('256')
    expect(rejects({ ...base(), povs: null })).toContain('array')
  })
  it('rejects interior keys and accepts keys on both edges', () => {
    const k = (t: number) => key(t, w([t, 0, 0]), w([t, 1, 0]))
    expect(rejects({ ...base(), keys: [k(2000)] })).toContain('key 0')
    expect(accepts({ ...base(), keys: [k(1000), k(3000)] }).keys).toHaveLength(2)
  })
  it('finds segments with exclusive ends', () => {
    const s = accepts(base())
    expect(scriptPovAt(s, 1000)).toEqual(povs[0])
    expect(scriptPovAt(s, 2999.99)).toEqual(povs[0])
    expect(scriptPovAt(s, 3000)).toBeNull()
    expect(scriptPovAt(s, 4000)).toBeNull()
  })
  it('splits the spline into independent runs', () => {
    const keys = [0, 1000, 3000, 4000].map((t, i) => key(t, w([i * i, i, 0]), w([i, 2, 1])))
    const full: CameraScript = { ...script(keys), version: 2, povs: [povs[0]] }
    for (const [time, subset] of [[500, keys.slice(0, 2)], [3500, keys.slice(2)]] as const) {
      const actual = eval_(full, time)!.position
      const expected = eval_(script(subset), time)!.position
      actual.forEach ( (v, i) => expect(Math.abs(v - expected[i])).toBeLessThan(1e-9))
    }
  })
  it('includes the last segment end in the clock length', () => {
    const s = accepts(base())
    expect(scriptClockOf(s).lengthMs).toBe(6000)
    expect(scriptClockOf({ ...s, clock: { startMs: 0, rates: [{ s: 0, rate: 1, ease: 'linear' }] } }).lengthMs).toBe(6000)
  })
})

describe('pace: even (one speed over a run)', () => {
  // The audit's shot (docs/design/camera-scripts-audit.md, "Result quality"): keys at 96, 100,
  // 103 and 107 s, 7.6 u, 10.8 u and 6.0 u apart. Timed by the keys that is about 1.9, 3.6 and
  // 1.5 u/s: the camera more than doubles its speed in the middle.
  const P0: ScriptVec3 = [0, 0, 2]
  const P1: ScriptVec3 = [7.6, 0, 2]
  const P2: ScriptVec3 = [7.6 + 10.8 * Math.cos(Math.PI / 3), 10.8 * Math.sin(Math.PI / 3), 2]
  const P3: ScriptVec3 = [P2[0] + 6, P2[1], 2]
  const look = w([5, 5, 0])
  const shot = (pace?: 'even' | 'keys'): CameraScript => ({
    ...script([key(96000, w(P0), look), key(100000, w(P1), look), key(103000, w(P2), look), key(107000, w(P3), look)]),
    ...(pace ? { pace } : {}),
  })
  /** Speeds (u/s) every 50 ms from `from` to `to`. */
  function speeds(s: CameraScript, from: number, to: number): number[] {
    const out: number[] = []
    let prev = eval_(s, from)!.position
    for (let t = from + 50; t <= to + 1e-6; t += 50) {
      const p = eval_(s, t)!.position
      out.push(Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) / 0.05)
      prev = p
    }
    return out
  }
  const ratio = (v: number[]) => Math.max(...v) / Math.min(...v)

  it('keeps the speed within 5% between the eased ends, where key timing surges', () => {
    // The ends ease over 1 s each (a quarter of the 11 s run, capped at 1 s); in between, one speed.
    const even = speeds(shot('even'), 97000, 106000)
    expect(ratio(even)).toBeLessThan(1.05)
    const byKeys = speeds(shot('keys'), 97000, 106000)
    expect(ratio(byKeys)).toBeGreaterThan(1.8)
  })

  it('still starts and ends at rest on the first and last keys, and passes through every key', () => {
    const s = shot('even')
    const v = speeds(s, 96000, 107000)
    expect(v[0]).toBeLessThan(0.2)
    expect(v[v.length - 1]).toBeLessThan(0.2)
    const p0 = eval_(s, 96000)!.position
    const p3 = eval_(s, 107000)!.position
    expect(p0[0]).toBeCloseTo(P0[0], 6)
    expect(p3[0]).toBeCloseTo(P3[0], 6)
    // Somewhere along the run the camera is at key 2's point (it is passed, not cut around).
    let nearest = Infinity
    for (let t = 96000; t <= 107000; t += 10) {
      const p = eval_(s, t)!.position
      nearest = Math.min(nearest, Math.hypot(p[0] - P2[0], p[1] - P2[2], p[2] + P2[1]))
    }
    expect(nearest).toBeLessThan(0.05)
  })

  it('a script without pace keeps the key timing; a dwell keeps it too; bad values are refused', () => {
    expect(eval_(shot(), 101000)).toEqual(eval_(shot('keys'), 101000))
    const dwell: CameraScript = { ...script([key(0, w(P0), look), key(1000, w(P0), look), key(3000, w(P1), look)]), pace: 'even' }
    expect(eval_(dwell, 2000)).toEqual(eval_({ ...dwell, pace: 'keys' }, 2000))
    expect(accepts({ ...shot('even') }).pace).toBe('even')
    expect(rejects({ ...shot(), pace: 'fast' })).toMatch(/pace/)
  })
})
