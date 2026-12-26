// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { gaugeWeapons } from './batteryGauge'
import { batteryAmmo } from './hud3d_logic'

/** A document of one life carrying a magazine weapon in place 0 and a battery weapon in place 1. */
function doc(ammoReads: object[], inventory: object[] = []): ReplayDocumentReady {
  return { loadouts: [{ slot: 7, t: 0, w: ['71AB0A2C', 'C3542946'] }], ammoReads, inventory } as unknown as ReplayDocumentReady
}

describe('a magazine of 0', () => {
  it('does not make a battery weapon a magazine weapon', () => {
    const d = doc([
      { slot: 7, t: 1, ms: 33, w: 1, gauge: 0.1, src: 'delta' },
      { slot: 7, t: 2, ms: 66, w: 1, mag: 0, src: 'delta' },
      { slot: 7, t: 3, ms: 99, w: 0, mag: 1, src: 'delta' },
      { slot: 7, t: 4, ms: 132, w: 0, mag: 0, src: 'delta' },
    ], [{ slot: 7, t: 5, am: [{ mag: 0, res: 0 }, { mag: 0 }] }])
    expect([...gaugeWeapons(d)]).toEqual(['C3542946'])
  })

  it('reads 0 on a magazine weapon and full on a battery weapon without a gauge', () => {
    expect(batteryAmmo({ mag: 0, res: 0 }, false)).toEqual({ mag: 0, res: 0 })
    expect(batteryAmmo({ mag: 0 }, true)).toEqual({ gauge: undefined, pct: 100 })
    expect(batteryAmmo({ mag: 0, gauge: 0.25 }, true)).toEqual({ gauge: 0.25, pct: 75 })
  })
})
