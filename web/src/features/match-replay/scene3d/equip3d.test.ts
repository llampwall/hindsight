// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { EQUIP_FAMILY_CAMO, EQUIP_FAMILY_OVERSHIELD } from '../model/equipmentFx'
import { CAMO_PART_AGE_INPUT, camoAmountAt, camoEpisodesBySlot, camoPartByte, camoShotsBySlot, camoWithPart, equipFxAt, indexEpisodesBySlot, NO_EQUIP_FX, type CamoPart, type CamoRule, type EquipFx } from './equip3d'

describe('camo effect parts (cmoe, exe 0x1405827a0 / 0x140527dec)', () => {
  // The Active Camo's cmoe fa9b5489: event 4 at 1.1 s for 2 s, amount 1 - 1.296 x^2 + 0.296 x^3.
  const part: CamoPart = { cmoe: 'fa9b5489', start: 1.1, duration: 2, input: CAMO_PART_AGE_INPUT, amount: null }
  const curve = (_p: CamoPart, x: number): number => 0.29629612 * x ** 3 - 1.2962961 * x ** 2 + 1
  const uses = [{ frame: 100, parts: [part] }]

  it('writes round(255 x amount(age / duration)) only while the part plays', () => {
    expect(camoPartByte(uses, 110, FPS, curve)).toBe(0) // +1.0 s: before the event
    expect(camoPartByte(uses, 111, FPS, curve)).toBe(255) // +1.1 s
    expect(camoPartByte(uses, 121, FPS, curve)).toBe(Math.trunc(255 * curve(part, 0.5) + 0.5)) // +2.1 s
    expect(camoPartByte(uses, 135, FPS, curve)).toBe(0) // +3.5 s: over
    expect(camoPartByte([{ frame: 100, parts: [{ ...part, input: '0fe33d37' }] }], 111, FPS, curve)).toBe(0) // not age-driven: not played
  })

  it('adds the byte to the own amount, saturating (the wearer stays cloaked from +1.1 s)', () => {
    expect(camoWithPart(0.3, 0)).toBe(0.3)
    expect(camoWithPart(0, 255)).toBe(1)
    expect(camoWithPart(0.25, camoPartByte(uses, 116, FPS, curve))).toBe(1) // +1.6 s
    expect(camoWithPart(0.5, camoPartByte(uses, 121, FPS, curve))).toBe(1) // +2.1 s
    expect(camoWithPart(0.1, 20)).toBeCloseTo((25 + 20) / 255)
  })
})

const FPS = 10
const fresh = (): EquipFx => ({ ...NO_EQUIP_FX })
const episodes = [
  { slot: 3, t0: 100, t1: 200, fam: EQUIP_FAMILY_CAMO },
  { slot: 3, t0: 300, t1: 400, fam: EQUIP_FAMILY_OVERSHIELD },
  { slot: 4, t0: 0, t1: 1000, fam: EQUIP_FAMILY_CAMO },
  { slot: 3, t0: 0, t1: 1000, fam: 'other' },
]

describe('equipFxAt', () => {
  it("nothing outside the life's episodes, nor for an unknown family", () => {
    for (const f of [50, 99.9, 200.1, 250, 400.1]) expect(equipFxAt(episodes, 3, f, FPS, fresh())).toEqual(NO_EQUIP_FX)
    expect(equipFxAt(episodes, 9, 150, FPS, fresh())).toEqual(NO_EQUIP_FX)
  })

  it("camouflage's goal is 1 inside the episode, 0 outside (camoAmountAt ramps the amount)", () => {
    const at = (f: number) => equipFxAt(episodes, 3, f, FPS, fresh()).camo
    expect(at(99)).toBe(0)
    expect(at(100)).toBe(1)
    expect(at(150)).toBe(1)
    expect(at(199)).toBe(1)
    expect(at(200)).toBe(0)
    expect(equipFxAt(episodes, 3, 150, FPS, fresh()).overshield).toBe(0)
  })

  it('overshield lights up fast then holds to the end of the episode', () => {
    const at = (f: number) => equipFxAt(episodes, 3, f, FPS, fresh()).overshield
    expect(at(301)).toBeCloseTo(0.5)
    expect(at(302)).toBe(1)
    expect(at(400)).toBe(1)
    expect(equipFxAt(episodes, 3, 350, FPS, fresh()).camo).toBe(0)
  })

  it('overwrites its output: a frame with no effect erases the previous one', () => {
    const out = fresh()
    equipFxAt(episodes, 3, 150, FPS, out)
    expect(out.camo).toBe(1)
    equipFxAt(episodes, 3, 250, FPS, out)
    expect(out).toEqual(NO_EQUIP_FX)
  })
})

describe('indexEpisodesBySlot', () => {
  it('groups the episodes by slot, each group in document order', () => {
    const bySlot = indexEpisodesBySlot(episodes)
    expect([...bySlot.keys()].sort()).toEqual([3, 4])
    expect(bySlot.get(3)).toEqual(episodes.filter((e) => e.slot === 3))
    expect(bySlot.get(4)).toEqual(episodes.filter((e) => e.slot === 4))
  })

  it('the indexed list answers what the whole scan answered, slot by slot and frame by frame', () => {
    // The cut's rule: BodyFx reads a slot's group instead of filtering the whole list per
    // player per frame. Overlapping overshield episodes included: the age is the LAST matching
    // episode's, so the group's document order is what keeps the answer the same.
    const overlapping = [
      ...episodes,
      { slot: 3, t0: 310, t1: 420, fam: EQUIP_FAMILY_OVERSHIELD },
      { slot: 3, t0: 120, t1: 210, fam: EQUIP_FAMILY_CAMO },
    ]
    const bySlot = indexEpisodesBySlot(overlapping)
    for (const slot of [3, 4, 9]) {
      for (let f = 0; f <= 1000; f += 17) {
        const whole = equipFxAt(overlapping, slot, f, FPS, fresh())
        const indexed = equipFxAt(bySlot.get(slot) ?? [], slot, f, FPS, fresh())
        expect(indexed).toEqual(whole)
      }
    }
  })
})

describe('camoAmountAt', () => {
  // FPS 10, the Spartan's rule (bipd ce809021: 2.0 s, minimum 0): the ramp is 20 frames.
  const rule: CamoRule = { interpolationTime: 2, minimumDinged: 0 }
  const camo = [{ slot: 3, t0: 100, t1: 200, fam: EQUIP_FAMILY_CAMO }]
  const shots = (frames: number[], ding = 1) => ({ frames, dings: frames.map(() => ding) })

  it('climbs linearly to 1 over the interpolation time, with no delay, and falls back the same way', () => {
    expect(camoAmountAt(camo, undefined, 99, FPS, rule)).toBe(0)
    expect(camoAmountAt(camo, undefined, 100, FPS, rule)).toBe(0)
    expect(camoAmountAt(camo, undefined, 110, FPS, rule)).toBeCloseTo(0.5)
    expect(camoAmountAt(camo, undefined, 120, FPS, rule)).toBe(1)
    expect(camoAmountAt(camo, undefined, 200, FPS, rule)).toBe(1)
    expect(camoAmountAt(camo, undefined, 205, FPS, rule)).toBeCloseTo(0.75)
    expect(camoAmountAt(camo, undefined, 220, FPS, rule)).toBe(0)
  })

  it('a ding of 1 leaves 0.01 and the amount climbs back from there', () => {
    expect(camoAmountAt(camo, shots([150]), 150, FPS, rule)).toBeCloseTo(0.01)
    expect(camoAmountAt(camo, shots([150]), 160, FPS, rule)).toBeCloseTo(0.51)
    expect(camoAmountAt(camo, shots([150]), 170, FPS, rule)).toBe(1)
  })

  it("subtracts the weapon's own ding, at least the minimum dinged amount, and dings accumulate", () => {
    expect(camoAmountAt(camo, shots([150], 0.1), 150, FPS, rule)).toBeCloseTo(0.9)
    expect(camoAmountAt(camo, shots([150, 150], 0.1), 150, FPS, rule)).toBeCloseTo(0.8)
    expect(camoAmountAt(camo, shots([150], 0), 150, FPS, { ...rule, minimumDinged: 0.3 })).toBeCloseTo(0.7)
  })

  it('a shot outside camo with the amount at 0 dings nothing; while it falls, it dings', () => {
    expect(camoAmountAt(camo, shots([50]), 110, FPS, rule)).toBeCloseTo(0.5)
    expect(camoAmountAt(camo, shots([205]), 205, FPS, rule)).toBeCloseTo(0.01)
  })

  it('carries the amount across a short gap between episodes', () => {
    const two = [...camo, { slot: 3, t0: 210, t1: 300, fam: EQUIP_FAMILY_CAMO }]
    expect(camoAmountAt(two, undefined, 210, FPS, rule)).toBeCloseTo(0.5)
    expect(camoAmountAt(two, undefined, 220, FPS, rule)).toBe(1)
  })

  it('indexes the camo episodes and the shots with their dings by slot', () => {
    const bySlot = camoEpisodesBySlot(episodes)
    expect(bySlot.get(3)).toEqual([episodes[0]])
    expect(bySlot.get(4)).toEqual([episodes[2]])
    const s = camoShotsBySlot([{ slot: 1, t: 20, w: 'a' }, { slot: 1, t: 10, w: 'b' }, { slot: 2, t: 5 }], (w) => (w === 'b' ? 0.1 : w ? 1 : 0))
    expect(s.get(1)).toEqual({ frames: [10, 20], dings: [0.1, 1] })
    expect(s.get(2)).toEqual({ frames: [5], dings: [0] })
  })
})