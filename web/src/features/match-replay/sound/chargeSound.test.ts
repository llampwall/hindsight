// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayDocument } from '@/lib/api/types'

import { testReplayDoc } from '../test/testDoc'
import { chargeSoundEvents } from './chargeSound'
import type { FootstepManifest } from './footstepManifest'

const BR = '0x2B1824D5'
const PP = '0xC3542946'

const doc = (over: Partial<ReplayDocument> = {}) => testReplayDoc({
  frameIntervalMs: 100,
  frameCount: 101,
  tracks: [{ slot: 1, team: 0, xuid: 'A', startFrame: 0, endFrame: 100, points: [{ t: 0, x: 0, y: 2, z: 0, h: 0 }, { t: 100, x: 100, y: 2, z: 0, h: 0 }] }],
  loadouts: [{ t: 0, slot: 1, w: [BR, PP] }],
  inventory: [{ t: 0, slot: 1, d: 1 }],
  controlSpans: [{ slot: 1, kind: 'trigger', t0: 20, t1: 50, ms0: 2000, ms1: 5000 }],
  weaponLabels: {
    [BR]: { en: 'BR75', fr: 'BR75', tint: 'kinetic', key: 'hinf_br75' },
    [PP]: { en: 'Plasma pistol', fr: 'Pistolet plasma', tint: 'plasma', key: 'hinf_plasma_pistol' },
  },
  ...over,
} as Partial<ReplayDocument>)

const entry = (...files: string[]) => ({ takes: files.map((f) => ({ file: `${f}.ogg`, durationMs: 3000, gainDb: -3 })), layers: files.map((_, i) => [i]) })
const manifest = {
  version: 30, feet: {}, movement: {},
  charges: {
    hinf_plasma_pistol: {
      start: entry('up'), stop: entry('down'),
      startFirstPerson: entry('up1p', 'hum1p'), stopFirstPerson: entry('down1p'), heldFirstPerson: [false, true],
    },
  },
} as unknown as FootstepManifest

const brief = (events: ReturnType<typeof chargeSoundEvents>) => events.map((e) => [e.stem, e.ms, e.holdMs ?? null, e.cutMs ?? null])

describe('chargeSoundEvents', () => {
  it('plays the world sound where the player stands, cut at the release, then the wind-down', () => {
    const got = chargeSoundEvents(doc(), manifest, null)
    expect(brief(got)).toEqual([['up', 2000, null, 3000], ['down', 5000, null, null]])
    expect(got[0].at).toEqual({ x: 20, y: 2 })
    expect(got[1].at).toEqual({ x: 50, y: 2 })
  })

  it('plays the holder\'s own events without a place, the repeating layer held', () => {
    const got = chargeSoundEvents(doc(), manifest, 'A')
    expect(brief(got)).toEqual([['up1p', 2000, null, 3000], ['hum1p', 2000, 3000, null], ['down1p', 5000, null, null]])
    expect(got.every((e) => e.at === undefined)).toBe(true)
  })

  it('ends when the weapon leaves the hand', () => {
    const got = chargeSoundEvents(doc({ drawnWeapons: [{ t: 30, slot: 1, d: 0 }] } as Partial<ReplayDocument>), manifest, null)
    expect(brief(got)).toEqual([['up', 2000, null, 1000], ['down', 3000, null, null]])
  })

  it('is silent for a weapon without a charge sound', () => {
    expect(chargeSoundEvents(doc({ inventory: [{ t: 0, slot: 1, d: 0 }] } as Partial<ReplayDocument>), manifest, null)).toEqual([])
    expect(chargeSoundEvents(doc(), { version: 29, feet: {}, movement: {} }, null)).toEqual([])
  })
})
