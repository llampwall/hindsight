// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { filmMixTrimDb } from './filmMixTrims'
import type { FootstepManifest, FootstepRTPC } from './footstepManifest'
import { authoredPeakDb, clipcountGain, WEAPON_CLIPCOUNT_DEFAULT, withGameShots } from './gameShotSound'
import { GAME_BUS_CHAIN_DB } from './masterBus'
import type { ReplaySoundEvent } from './replaySoundVariants'
import { falloffGain } from './soundSpatial'
import { DRY_SEND_DB, reverbSendOf } from './zoneReverb'

// The Bandit's shot shape: far (silent under 16.8), near (full to 2, silent at 18), mid (7.1-29).
const FAR = [[0, -1, 9], [16.7759, -1, 6], [23, -0.645187, 2], [90, -1, 4]] as const
const NEAR = [[0, 0, 9], [2, 0, 4], [18, -1, 9], [90, -1, 4]] as const
const MID = [[0, -1, 9], [7.1, -1, 4], [9, -0.331656, 4], [20, -0.498813, 2], [29, -1, 9], [90, -1, 4]] as const

const take = (n: number, gainDb: number, falloff: string) => ({ file: `foot_${n}.ogg`, media: n, durationMs: 1000, gainDb, falloff })

const MANIFEST: FootstepManifest = {
  version: 3,
  feet: {},
  movement: {},
  shots: {
    hinf_bandit: {
      takes: [take(1, -4.5, 'far'), take(2, -4.5, 'far'), take(3, -5, 'near'), take(4, -5, 'near'), take(5, -8.5, 'mid')],
      layers: [[0, 1], [2, 3], [4]],
    },
  },
  falloffs: { far: { volume: FAR }, near: { volume: NEAR }, mid: { volume: MID } },
}

// The Bandit's first-person shot: a stereo take among several (+4.5 dB), a thump (-5), a click (-8); no falloff.
// The stereo takes' bus path is -5.3 dB, the thump's the -5 the master threshold assumes, the click has none.
const FIRST_PERSON: FootstepManifest = {
  ...MANIFEST,
  shotsFirstPerson: {
    hinf_bandit: { takes: [{ ...take(11, 4.5, ''), reverbDb: -60, busDb: -5.3 }, { ...take(12, 4.5, ''), reverbDb: -60, busDb: -5.3 }, { ...take(13, -5, ''), reverbDb: 0, busDb: -5 }, take(14, -8, '')], layers: [[0, 1], [2], [3]] },
  },
}

describe('withGameShots', () => {
  it('plays the followed player\'s own shot as the first-person event: its layers at their bus paths, no falloff, all dry', () => {
    const out = withGameShots([{ ms: 0, stem: 'hinf_bandit', gainDb: -2 }], FIRST_PERSON)
    // Dry whatever the takes' 0x17 sums say: the first-person chain leaves the game-defined sends off.
    expect(out.map((e) => [e.stem, e.falloff, e.reverbDb])).toEqual([['foot_11', undefined, DRY_SEND_DB], ['foot_13', undefined, DRY_SEND_DB], ['foot_14', undefined, DRY_SEND_DB]])
    // Each layer plays its authored volume (no peak anchor in first person) plus its bus path's
    // difference from the -5 dB chain the threshold assumes.
    expect(out[0].gainDb).toBeCloseTo(-2 + 4.5 - 0.3, 9)
    expect(out[1].gainDb).toBeCloseTo(-2 - 5, 9)
    expect(out[2].gainDb).toBeCloseTo(-2 - 8, 9)
    expect(out.map((e) => reverbSendOf(e.reverbDb))).toEqual([0, 0, 0])
    expect(out[0].variants).toEqual(['foot_11', 'foot_12'])
  })

  it('plays the first-person main take at the game\'s own total: Bandit -0.5, BR75 -5.3, S7 -7 dB', () => {
    // test.45's manifest (version 16): each weapon's first-person main take, authored volume and
    // bus path (the path's total less the authored volume).
    const main = (n: number, gainDb: number, busDb: number) => ({ takes: [{ ...take(n, gainDb, ''), busDb }, { ...take(n + 1, -8, ''), busDb: -5 }], layers: [[0], [1]] })
    const m: FootstepManifest = {
      ...MANIFEST,
      shots: { ...MANIFEST.shots, hinf_br75: MANIFEST.shots!.hinf_bandit, hinf_s7_sniper: MANIFEST.shots!.hinf_bandit },
      shotsFirstPerson: { hinf_bandit: main(51, 4.5, -5), hinf_br75: main(53, 5.7, -11), hinf_s7_sniper: main(55, 13, -20) },
    }
    // Less the by-ear mix trim (filmMixTrims.ts), which is not game data.
    const total = (stem: string) =>
      withGameShots([{ ms: 0, stem }], m)[0].gainDb! + GAME_BUS_CHAIN_DB - filmMixTrimDb({ at: 'shot', weapon: stem, firstPerson: true })
    expect(total('hinf_bandit')).toBeCloseTo(-0.5, 9)
    expect(total('hinf_br75')).toBeCloseTo(-5.3, 9)
    expect(total('hinf_s7_sniper')).toBeCloseTo(-7, 9)
  })

  it('keeps the third-person layers for another player\'s shot when a first-person event exists', () => {
    const out = withGameShots([{ ms: 0, stem: 'hinf_bandit', at: { x: 3, y: 0 } }], FIRST_PERSON)
    expect(out.map((e) => e.stem)).toEqual(['foot_1', 'foot_3', 'foot_5'])
  })

  it('anchors at the loudest the shot gets at any distance, not its loudest authored layer', () => {
    // The S7's shape: its +10 dB far layer is silent under 20 units, its +6 dB near layer full at 0.
    const far = [[0, -1, 9], [20, -1, 6], [30, -0.610311, 4], [90, -1, 4]] as const
    const near = [[0, 0, 9], [2, 0, 4], [29.8, -1, 9], [90, -1, 4]] as const
    const s7: FootstepManifest = {
      version: 4, feet: {}, movement: {},
      shots: { hinf_s7_sniper: { takes: [take(21, 6, 'n'), take(22, 10, 'f')], layers: [[0], [1]] } },
      falloffs: { n: { volume: near }, f: { volume: far } },
    }
    const [n] = withGameShots([{ ms: 0, stem: 'hinf_s7_sniper' }], s7)
    expect(n).toMatchObject({ stem: 'foot_21', gainDb: 0 })
  })

  it('plays another player\'s shot as its three layers, takes drawn at playback, at their authored volumes (not anchored)', () => {
    const shot: ReplaySoundEvent = { ms: 100, stem: 'hinf_bandit', at: { x: 5, y: 0 } }
    const out = withGameShots([shot], MANIFEST)
    expect(out).toHaveLength(3)
    expect(out[0]).toMatchObject({ ms: 100, stem: 'foot_1', variants: ['foot_1', 'foot_2'], weapon: 'hinf_bandit', gainDb: -4.5, falloff: FAR, at: { x: 5, y: 0 } })
    expect(out[1]).toMatchObject({ stem: 'foot_3', variants: ['foot_3', 'foot_4'], gainDb: -5, falloff: NEAR })
    expect(out[2].variants).toBeUndefined()
    expect(out[2]).toMatchObject({ stem: 'foot_5', gainDb: -8.5, falloff: MID })
  })

  it('plays another player\'s shot at authored volume plus bus path', () => {
    const m: FootstepManifest = { ...MANIFEST, shots: { hinf_bandit: { takes: [{ ...take(3, -9.27, 'near'), busDb: -5 }] } } }
    const [e] = withGameShots([{ ms: 0, stem: 'hinf_bandit', at: { x: 5, y: 0 } }], m)
    // The viewer's level domain sits GAME_BUS_CHAIN_DB under the master (masterBus.busPathDb).
    expect(e.gainDb! + GAME_BUS_CHAIN_DB).toBeCloseTo(-14.27, 9)
  })

  it('without a first-person event, plays the followed player\'s own shot at distance zero: only the near layer, no falloff', () => {
    const out = withGameShots([{ ms: 0, stem: 'hinf_bandit' }], MANIFEST)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ stem: 'foot_3', gainDb: 0 })
    expect(out[0].falloff).toBeUndefined()
    expect(falloffGain(NEAR, 0)).toBe(1)
  })

  it('leaves other stems, held bursts and a manifest without shots alone', () => {
    // No weapon stem ships an .ogg any more (all are in NO_SHIPPED_FALLBACK_SHOT_STEMS). A stem
    // outside that set, here a non-weapon one, with no shots entry passes through unchanged.
    const other: ReplaySoundEvent = { ms: 0, stem: 'melee_kill' }
    const held: ReplaySoundEvent = { ms: 0, stem: 'hinf_bandit', holdMs: 400 }
    expect(withGameShots([other, held], MANIFEST)).toEqual([other, held])
    // No `shots` field at all is the early-return path (the manifest has not extracted shots at
    // all), which plays every stem unchanged regardless of NO_SHIPPED_FALLBACK_SHOT_STEMS.
    expect(withGameShots([{ ms: 0, stem: 'hinf_bandit' }], { ...MANIFEST, shots: undefined })).toEqual([{ ms: 0, stem: 'hinf_bandit' }])
  })

  it('a stem with no shipped fallback left plays nothing when the manifest has no entry for it', () => {
    // hinf_s7_sniper's shipped .ogg is gone (NO_SHIPPED_FALLBACK_SHOT_STEMS): a manifest that has
    // shots for other weapons but not this one must not play the (nonexistent) shipped file.
    const out = withGameShots([{ ms: 0, stem: 'hinf_s7_sniper', at: { x: 3, y: 0 } }], MANIFEST)
    expect(out).toEqual([])
  })

  describe('a held beam (version 16, shots_loop.go\'s splitHeldLoop)', () => {
    const BEAM: FootstepManifest = {
      ...MANIFEST,
      shots: {
        ...MANIFEST.shots,
        hinf_sentinel_beam: {
          takes: [take(51, 0, 'near'), take(52, 0, 'near'), take(53, -3, 'mid')],
          layers: [[0, 1], [2]],
          loop: true,
        },
      },
    }

    it('starts one held event per layer, each carrying holdMs, instead of the shipped stem', () => {
      const out = withGameShots([{ ms: 0, stem: 'hinf_sentinel_beam', holdMs: 400 }], BEAM)
      expect(out).toHaveLength(2)
      expect(out[0]).toMatchObject({ stem: 'foot_51', variants: ['foot_51', 'foot_52'], holdMs: 400 })
      expect(out[1]).toMatchObject({ stem: 'foot_53', holdMs: 400 })
      expect(out[1].variants).toBeUndefined()
    })

    it('plays nothing held when the manifest has no loop entry and the shipped fallback is gone', () => {
      // hinf_sentinel_beam joined NO_SHIPPED_FALLBACK_SHOT_STEMS once its loop shape resolved.
      const out = withGameShots([{ ms: 0, stem: 'hinf_sentinel_beam', holdMs: 400 }], MANIFEST)
      expect(out).toEqual([])
    })

    it('leaves a held event unchanged when its manifest entry has no loop flag', () => {
      const out = withGameShots([{ ms: 0, stem: 'hinf_bandit', holdMs: 400 }], BEAM)
      expect(out).toEqual([{ ms: 0, stem: 'hinf_bandit', holdMs: 400 }])
    })
  })

  it('never drops a variant list onto the take of another weapon\'s shipped file', () => {
    const out = withGameShots([{ ms: 0, stem: 'hinf_bandit', variants: ['hinf_bandit', 'hinf_bandit_b'], at: { x: 1, y: 1 } }], MANIFEST)
    expect(out.every((e) => !e.variants || e.variants.every((v) => v.startsWith('foot_')))).toBe(true)
  })

  describe('charged shots (version 14, the Plasma Pistol\'s overcharge)', () => {
    // The Plasma Pistol's shape: normal shot foot_31/foot_32, charged shot foot_33/foot_34,
    // the charged one's first-person event foot_35. A Ravager without a charged entry stays on
    // its normal shot (foot_41).
    const CHARGED: FootstepManifest = {
      ...MANIFEST,
      shots: {
        ...MANIFEST.shots,
        hinf_plasma_pistol: { takes: [take(31, -3, 'near'), take(32, -8, 'mid')], layers: [[0], [1]] },
        hinf_ravager: { takes: [take(41, -4, 'near')], layers: [[0]] },
      },
      shotsFirstPerson: {
        ...MANIFEST.shotsFirstPerson,
        hinf_plasma_pistol: { takes: [take(30, -2, '')], layers: [[0]] },
      },
      shotsCharged: { hinf_plasma_pistol: { takes: [take(33, -3, 'near'), take(34, -8, 'mid')], layers: [[0], [1]] } },
      shotsChargedFirstPerson: { hinf_plasma_pistol: { takes: [take(35, -1, '')], layers: [[0]] } },
    }

    it('a charged shot of a weapon WITH a charged entry plays it: its own layers, third person', () => {
      const out = withGameShots([{ ms: 0, stem: 'hinf_plasma_pistol', charged: true, at: { x: 3, y: 0 } }], CHARGED)
      expect(out.map((e) => e.stem)).toEqual(['foot_33', 'foot_34'])
      expect(out[0].weapon).toBe('hinf_plasma_pistol')
      expect(out[0].variants).toBeUndefined()
      // Not the normal shot's takes.
      expect(out.every((e) => !e.stem.endsWith('31') && !e.stem.endsWith('32'))).toBe(true)
    })

    it('a charged shot of the followed player plays the charged FIRST-PERSON event', () => {
      const out = withGameShots([{ ms: 0, stem: 'hinf_plasma_pistol', charged: true }], CHARGED)
      expect(out.map((e) => e.stem)).toEqual(['foot_35'])
      expect(out[0].falloff).toBeUndefined()
      expect(out[0].reverbDb).toBe(DRY_SEND_DB)
    })

    it('a charged shot of a weapon WITHOUT a charged entry keeps the normal shot sound', () => {
      const out = withGameShots([{ ms: 0, stem: 'hinf_ravager', charged: true, at: { x: 3, y: 0 } }], CHARGED)
      expect(out.map((e) => e.stem)).toEqual(['foot_41'])
      const own = withGameShots([{ ms: 0, stem: 'hinf_ravager', charged: true }], CHARGED)
      // No first-person entry either: the normal near/mid layers audible at distance zero.
      expect(own.map((e) => e.stem)).toEqual(['foot_41'])
    })

    it('a normal shot is unchanged by the new fields', () => {
      const out = withGameShots([{ ms: 0, stem: 'hinf_plasma_pistol', at: { x: 3, y: 0 } }], CHARGED)
      expect(out.map((e) => e.stem)).toEqual(['foot_31', 'foot_32'])
      const own = withGameShots([{ ms: 0, stem: 'hinf_plasma_pistol' }], CHARGED)
      expect(own.map((e) => e.stem)).toEqual(['foot_30'])
    })

    it('a manifest without the new fields parses; a charged shot without a normal entry is silent for a stem with no shipped fallback, falls back for one that still has one', () => {
      // No normal entry for the Plasma Pistol there either, and its shipped .ogg is gone
      // (NO_SHIPPED_FALLBACK_SHOT_STEMS): nothing plays, no invention.
      expect(withGameShots([{ ms: 0, stem: 'hinf_plasma_pistol', charged: true, at: { x: 3, y: 0 } }], MANIFEST)).toEqual([])
      expect(withGameShots([{ ms: 0, stem: 'hinf_bandit', charged: true, at: { x: 3, y: 0 } }], MANIFEST).map((e) => e.stem)).toEqual(['foot_1', 'foot_3', 'foot_5'])
      // No first-person entry in MANIFEST: only the near layer plays at distance zero.
      expect(withGameShots([{ ms: 0, stem: 'hinf_bandit', charged: true }], MANIFEST).map((e) => e.stem)).toEqual(['foot_3'])
    })

    it('a charged event of a stem outside the no-fallback set (no entry anywhere) passes through unchanged', () => {
      // melee_kill is not in NO_SHIPPED_FALLBACK_SHOT_STEMS (it is not a weapon shot stem): no
      // shots entry anywhere means the event passes through unchanged.
      const event: ReplaySoundEvent = { ms: 0, stem: 'melee_kill', charged: true, at: { x: 3, y: 0 } }
      expect(withGameShots([event], MANIFEST)).toEqual([event])
    })
  })
})

describe('the first-person click layer follows weapon_clipcount', () => {
  // The Bandit's click layer 10e48503 as the installed game's manifest 18 has it (gamefiles run,
  // 2026-12-07): volume, scaling 2, linear then constant.
  const CLICK = {
    rtpc: 'weapon_clipcount', rtpcId: '06e3a277', param: 'volume', scaling: 2, on: '10e48503',
    points: [[-1, 0.36904266476631165, 4], [6.845409870147705, -0.4988127648830414, 4], [6.846409797668457, -1, 9], [50.80999755859375, -1, 9], [60, -1, 4]],
  } as const
  const OTHER = { rtpcId: '73afe23e', param: 'volume', scaling: 2, on: '2774363f', points: [[0, 0, 9], [1, 0.1, 4]] } as const
  const M: FootstepManifest = {
    ...FIRST_PERSON,
    shotsFirstPerson: { hinf_bandit: { ...FIRST_PERSON.shotsFirstPerson!.hinf_bandit, rtpcs: [[OTHER], null, [CLICK, OTHER]] } },
  }
  const clickOf = (mag?: number) =>
    withGameShots([{ ms: 0, stem: 'hinf_bandit', ...(mag === undefined ? {} : { mag }) }], M).find((e) => e.stem === 'foot_14')
  const authored = withGameShots([{ ms: 0, stem: 'hinf_bandit' }], FIRST_PERSON).find((e) => e.stem === 'foot_14')!.gainDb!

  it('is silent with a full magazine (8 rounds left after the shot is past the knee)', () => {
    expect(clickOf(8)).toBeUndefined()
    expect(clickOf(7)).toBeUndefined()
  })

  it('plays at the curve\'s level with one round left', () => {
    const t = (1 - -1) / (6.845409870147705 - -1)
    const y = 0.36904266476631165 + (-0.4988127648830414 - 0.36904266476631165) * t
    // y > 0 here: the exe's scaling-2 law reads it as -20 log10(1 - y) (wwiseMath.dbCurveGain).
    expect(y).toBeGreaterThan(0)
    expect(clickOf(1)!.gainDb).toBeCloseTo(authored - 20 * Math.log10(1 - y), 6)
  })

  it("reads an unknown magazine at the game parameter's authored default, 32 (the Bandit's click: silent)", () => {
    expect(WEAPON_CLIPCOUNT_DEFAULT).toBe(32)
    expect(clickOf()).toBeUndefined()
    // A curve that differs between the default and its top: the unknown count reads at 32.
    const ramp = { ...CLICK, points: [[0, -1, 4], [64, 0, 4]] } as unknown as FootstepRTPC
    expect(clipcountGain(ramp, undefined)).toBeCloseTo(0.5, 9)
    expect(clipcountGain(ramp, undefined)).toBe(clipcountGain(ramp, 32))
  })

  it('leaves the other layers at their authored levels', () => {
    const full = withGameShots([{ ms: 0, stem: 'hinf_bandit', mag: 8 }], M)
    expect(full.map((e) => e.stem)).toEqual(['foot_11', 'foot_13'])
  })
})

describe('Sound Tails on shots (footsteps.json 22)', () => {
  // The Bandit's stai 1796339e shape: [0] 048492f2 (also 5-7 and 9), [1] bb4128bd, [8] 9ca9c9c7.
  const STAI: FootstepManifest = {
    ...MANIFEST,
    shotsStai: { hinf_bandit: { '0': '048492f2', '1': 'bb4128bd', '8': '9ca9c9c7', '9': '048492f2' } },
    staiTails: {
      '048492f2': { takes: [{ ...take(21, 4, 'near'), busDb: -16 }, take(22, 4, 'near')], layers: [[0, 1]], maxRadius: 100 },
      bb4128bd: { takes: [take(23, 2, 'near')], layers: [[0]] },
      '9ca9c9c7': { takes: [take(24, 1, 'near')], layers: [[0]] },
    },
    staiTailsFirstPerson: { '048492f2': { takes: [take(31, 6, '')], layers: [[0]] } },
  }

  it('adds one event per tail sound with the stai indexes that name it, at its own authored level plus bus path', () => {
    const out = withGameShots([{ ms: 0, stem: 'hinf_bandit', at: { x: 10, y: 0 } }], STAI)
    const tails = out.filter((e) => e.stai)
    expect(tails.map((e) => [e.stem, e.stai, e.weapon])).toEqual([['foot_21', [0, 9], 'hinf_bandit'], ['foot_23', [1], 'hinf_bandit'], ['foot_24', [8], 'hinf_bandit']])
    expect(tails[0].variants).toEqual(['foot_21', 'foot_22'])
    expect(tails[0].maxRadius).toBe(100)
    // Another player's shot is not anchored, so neither is its tail.
    expect(tails[0].gainDb).toBeCloseTo(4 + (-16 - GAME_BUS_CHAIN_DB), 9)
    expect(tails[1].gainDb).toBeCloseTo(2, 9)
  })

  it('keeps the shot\'s anchor on the tail of the own shot heard through its third-person layers', () => {
    const out = withGameShots([{ ms: 0, stem: 'hinf_bandit' }], STAI)
    const tail = out.find((e) => e.stem === 'foot_23')
    const peak = authoredPeakDb(STAI, STAI.shots?.hinf_bandit) ?? 0
    expect(tail?.gainDb).toBeCloseTo(2 - peak + 20 * Math.log10(falloffGain(NEAR, 0)), 9)
  })

  it('plays the tail\'s first-person event for the shooter\'s own shot when it has one', () => {
    const out = withGameShots([{ ms: 0, stem: 'hinf_bandit' }], { ...STAI, ...FIRST_PERSON, shotsStai: STAI.shotsStai })
    const tails = out.filter((e) => e.stai)
    expect(tails.map((e) => e.stem)).toEqual(['foot_31', 'foot_23', 'foot_24'])
    expect(tails[0].gainDb).toBeCloseTo(6, 9)
    expect(tails[0].falloff).toBeUndefined()
  })

  it('plays no tail for the shooter\'s own shot when the tail\'s first-person event is empty; others keep the world tail', () => {
    const m: FootstepManifest = { ...STAI, staiTailsFirstPersonEmpty: ['bb4128bd'] }
    const own = withGameShots([{ ms: 0, stem: 'hinf_bandit' }], m).filter((e) => e.stai)
    expect(own.map((e) => e.stem)).toEqual(['foot_21', 'foot_24'])
    const other = withGameShots([{ ms: 0, stem: 'hinf_bandit', at: { x: 10, y: 0 } }], m).filter((e) => e.stai)
    expect(other.map((e) => e.stem)).toEqual(['foot_21', 'foot_23', 'foot_24'])
  })

  it('adds nothing for a weapon whose fire names no stai', () => {
    const out = withGameShots([{ ms: 0, stem: 'hinf_bandit', at: { x: 1, y: 0 } }], MANIFEST)
    expect(out.some((e) => e.stai)).toBe(false)
  })
})