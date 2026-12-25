// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayDocument } from '@/lib/api/types'

import { testReplayDoc } from '../test/testDoc'
import { chargeFractionAt, chargeHolds, chargeMomentAt, releasesCharge } from './weaponCharge'

const BR = '0x2B1824D5'
const PP = '0xC3542946'

/** Slot 1 with a Plasma Pistol in hand (emplacement 1), its trigger held from 2 s to 5 s. */
const doc = (over: Partial<ReplayDocument> = {}) => testReplayDoc({
  frameIntervalMs: 100,
  frameCount: 101,
  tracks: [{ slot: 1, team: 0, xuid: 'A', startFrame: 0, endFrame: 100, points: [{ t: 0, x: 0, y: 0, z: 0, h: 0 }, { t: 100, x: 1, y: 0, z: 0, h: 0 }] }],
  loadouts: [{ t: 0, slot: 1, w: [BR, PP] }],
  inventory: [{ t: 0, slot: 1, d: 1 }],
  controlSpans: [
    { slot: 1, kind: 'trigger', t0: 20, t1: 50, ms0: 2000, ms1: 5000 },
    { slot: 1, kind: 'altMode', t0: 60, t1: 80, ms0: 6000, ms1: 8000 },
  ],
  ...over,
} as Partial<ReplayDocument>)

describe('chargeFractionAt', () => {
  it('climbs over the charging time from the start of the hold, stays full, and drops at its end', () => {
    const d = doc()
    const at = (ms: number) => chargeFractionAt(d, 1, 1, ms, 1.2)
    expect(at(1999)).toBe(0)
    expect(at(2000)).toBe(0)
    expect(at(2600)).toBeCloseTo(0.5, 9)
    expect(at(3200)).toBe(1)
    expect(at(4999)).toBe(1)
    expect(at(5000)).toBe(0)
  })

  it('says how long it has been full', () => {
    expect(chargeMomentAt(doc(), 1, 1, 2600, 1.2).fullMs).toBeUndefined()
    expect(chargeMomentAt(doc(), 1, 1, 3500, 1.2)).toEqual({ fraction: 1, fullMs: 300 })
  })

  it('is 0 for a weapon with no charging time, the other weapon, another life, and an alt-mode span', () => {
    const d = doc()
    expect(chargeFractionAt(d, 1, 1, 4000, undefined)).toBe(0)
    expect(chargeFractionAt(d, 1, 0, 4000, 1.2)).toBe(0)
    expect(chargeFractionAt(d, 2, 1, 4000, 1.2)).toBe(0)
    expect(chargeFractionAt(d, 1, 1, 7000, 1.2)).toBe(0)
  })

  it('names the weapon in hand at the start of the hold', () => {
    expect(chargeHolds(doc()).get(1)).toEqual([{ slot: 1, weaponSlot: 1, id: expect.stringMatching(/^0xC3542946/i), ms0: 2000, ms1: 5000 }])
  })
})

describe('releasesCharge', () => {
  it('takes the film\'s own mark, or a second-barrel shot during a trigger hold', () => {
    const d = doc()
    expect(releasesCharge(d, { slot: 1, t: 90, charged: true })).toBe(true)
    expect(releasesCharge(d, { slot: 1, t: 49, o: 60, secondBarrel: true })).toBe(true)
    expect(releasesCharge(d, { slot: 1, t: 49 })).toBe(false)
    // A second-barrel shot in alt mode (the Heatwave, the Hydra) is no charge.
    expect(releasesCharge(d, { slot: 1, t: 70, secondBarrel: true })).toBe(false)
  })
})
