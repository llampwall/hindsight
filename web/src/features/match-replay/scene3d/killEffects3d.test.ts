// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import type { ActionContext } from './actionScene3d'
import { SpartanArmory } from './armory3d'
import type { ArmorLibrary } from './armorLibrary3d'
import { KillEffects3dLayer, killEffectIds, killEffectPlays } from './killEffects3d'
import { LOOK3D_DEFAULT } from './look3d'

const kill = (xuid: string, victimXuid: string, weaponKey: string, replayMs: number) => ({ xuid, victimXuid, weaponKey, replayMs })

describe('killEffectPlays', () => {
  it("plays the killer's kill effect for the kill's weapon on the victim", () => {
    const worn: Record<string, string> = { 'k1:hinf_br75': '299292e8', 'k2:hinf_m392_bandit': '55cb821a' }
    const plays = killEffectPlays(
      [
        kill('k2', 'v1', 'hinf_m392_bandit', 2000),
        kill('k1', 'v2', 'hinf_br75', 1000),
        kill('k1', 'v3', 'hinf_ma40_ar', 1500), // no kill effect on that weapon
        kill('k1', '', 'hinf_br75', 1600), // no victim
        kill('k1', 'v4', '', 1700), // no weapon key
      ],
      (killer, key) => worn[`${killer}:${key}`] ?? null,
      (ms) => ms / 1000 * 60,
    )
    expect(plays).toEqual([
      { frame: 60, killer: 'k1', victim: 'v2', weaponKey: 'hinf_br75', effect: '299292e8' },
      { frame: 120, killer: 'k2', victim: 'v1', weaponKey: 'hinf_m392_bandit', effect: '55cb821a' },
    ])
    expect(killEffectIds([...plays, { ...plays[0], frame: 300 }])).toEqual(['299292e8', '55cb821a'])
  })

  it("reads the killer's entry for the kill's weapon_key from the served weapon coatings", () => {
    const armory = new SpartanArmory({ dispose: () => {} } as unknown as ArmorLibrary, [
      { xuid: 'k1', status: 'default', weapon_coatings: [
        { model_key: '2fb21c87', weapon_key: 'hinf_m392_bandit', kill_effect: 'a6189f16' },
        { model_key: '6acdc44d', weapon_key: 'hinf_m392_bandit', kill_effect: 'a6189f16' },
        { model_key: '2b1824d5', weapon_key: 'hinf_br75' },
      ] },
    ])
    expect(armory.killEffectForWeaponKey('k1', 'hinf_m392_bandit')).toBe('a6189f16')
    expect(armory.killEffectForWeaponKey('k1', 'hinf_br75')).toBeNull()
    expect(armory.killEffectForWeaponKey('k2', 'hinf_br75')).toBeNull()
    expect(armory.killEffects()).toEqual(['a6189f16'])
  })
})

describe('the Kill effects switch', () => {
  it('is on by default', () => {
    expect(LOOK3D_DEFAULT.killEffects).toBe(true)
  })

  it('off at the load, the layer reads and makes nothing; off later, it draws nothing', async () => {
    let on = false
    const armory = vi.fn(() => null)
    const inputs = vi.fn(() => ({ kills: [], framesPerSecond: 60 }))
    const ctx = { root: new THREE.Group(), killEffectsEnabled: () => on, armory, inputs } as unknown as ActionContext
    const layer = new KillEffects3dLayer(ctx)
    await layer.prepareEffects()
    expect(armory).not.toHaveBeenCalled()
    expect(inputs).not.toHaveBeenCalled()
    on = true
    layer.update(10) // nothing was prepared: nothing drawn, no input read
    expect(inputs).not.toHaveBeenCalled()
    layer.dispose()
  })
})
