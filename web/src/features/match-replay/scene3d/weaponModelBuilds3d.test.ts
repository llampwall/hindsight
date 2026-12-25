// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { LoadGate } from './loadGate3d'
import { waitWeaponModelBuilds, weaponModelBuildsSettled, type WeaponModelBuilds } from './weaponModelBuilds3d'

describe('waitWeaponModelBuilds', () => {
  it('polls until nothing runs, each answer of a build under way a finished load of the gate', async () => {
    const answers: WeaponModelBuilds[] = [
      { known: true, total: 4, done: 0, failed: 0, running: 4 },
      { known: true, total: 4, done: 0, failed: 0, running: 4 },
      { known: true, total: 4, done: 3, failed: 1, running: 0 },
    ]
    const paths: string[] = []
    const gate = new LoadGate()
    const wait = waitWeaponModelBuilds('m1', gate, new AbortController().signal, {
      read: async (path) => { paths.push(path); return answers.shift()! },
      sleep: async () => {},
    })
    expect(gate.pending).toBe(1)
    await wait
    await weaponModelBuildsSettled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(paths).toEqual(Array(3).fill('/api/matches/m1/weapon-model-builds'))
    // The wait itself, plus one per answer that said it was still building, none of them finished.
    expect(gate.started).toBe(3)
    expect(gate.pending).toBe(0)
  })

  it('settles at once when the route fails, so the files build on their own GETs', async () => {
    const gate = new LoadGate()
    await waitWeaponModelBuilds('m2', gate, new AbortController().signal, {
      read: async () => { throw new Error('down') },
      sleep: async () => {},
    })
    await weaponModelBuildsSettled()
  })
})
