// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import type { ReplayDocument } from '@/lib/api/types'

import { testReplayDoc } from '../test/testDoc'
import { buildShotImpactFx, chargedBlastShots } from './shotImpactFx'

/** Three Ravager shots with a flight: a charged one, a normal one, and a charged one whose end the film does not say. */
const doc = testReplayDoc({
  frameIntervalMs: 100,
  frameCount: 101,
  weaponLabels: { '0xC30D87C7': { key: 'hinf_ravager', tint: 'plasma_hot' } },
  shots: [
    { slot: 1, t: 10, w: '0xC30D87C7', charged: true },
    { slot: 1, t: 20, w: '0xC30D87C7' },
    { slot: 1, t: 30, w: '0xC30D87C7', charged: true },
  ],
  projectiles: [
    { shot: 0, t0: 10, p: [], detoT: 15, detoX: 1, detoY: 2, detoLue: true },
    { shot: 1, t0: 20, p: [], detoT: 25, detoX: 3, detoY: 4, detoLue: true },
    { shot: 2, t0: 30, p: [], detoT: 35, detoX: 5, detoY: 6, detoLue: false },
  ],
} as unknown as Partial<ReplayDocument>)

describe('a charged shot of a weapon that declares no impact', () => {
  it('blows up where the film says, a normal shot does not', () => {
    expect(buildShotImpactFx(doc)).toMatchObject([{ frame: 15, x: 1, y: 2, charged: true, weapon: '0xC30D87C7', id: 'detonation/projectile/0' }])
  })
  it('is named, so its shot draws no impact of its own', () => {
    expect([...chargedBlastShots(doc)]).toEqual([0])
  })
})
