// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * weaponMagazine.test.ts — the weapon tag decides battery against magazine (`magazines` block: no entry,
 * no magazine), and the film's rule (`gaugeWeapons`) stands in only for a weapon the tag does not name.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { ammoText } from './batteryGauge'
import { batteryAmmo } from './hud3d_logic'
import { setReticleScreens } from './reticleScreens'
import { isBatteryWeapon, magazineOfKey, weaponMagazine } from './weaponMagazine'

const empty = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
const entry = (weap: string, extra: { magazine?: number; noMagazine?: boolean }) => ({
  weap, screen: weap, aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec: empty, ...extra,
})
const PISTOL = '0xC35429460000AAAA'
const LAUNCHER = '0x71AB0A2C0000BBBB'
const OTHER = '0x123456780000CCCC'
const doc = {
  weaponLabels: {
    [PISTOL]: { key: 'hinf_plasma_pistol', en: 'Plasma Pistol', fr: 'Plasma Pistol' },
    [LAUNCHER]: { key: 'hinf_m41_spnkr', en: 'M41', fr: 'M41' },
    [OTHER]: { key: 'hinf_not_served', en: 'Other', fr: 'Other' },
  },
} as never
const serve = () => setReticleScreens({
  template: empty,
  weapons: {
    // Format 23: the Plasma Pistol's tag has no magazine entry; the M41's holds 2 rounds.
    hinf_plasma_pistol: entry('c3542946', { noMagazine: true }),
    hinf_m41_spnkr: entry('71ab0a2c', { magazine: 2 }),
  },
} as never)

describe('weaponMagazine: the weap tag decides', () => {
  afterEach(() => setReticleScreens(null))

  it('a full battery weapon nobody fired reads full, with no magazine count', () => {
    serve()
    expect(weaponMagazine(doc, PISTOL)).toBe('no')
    // The film never gauged it (unfired), so the film's rule alone would call it a magazine weapon.
    const battery = isBatteryWeapon(doc, PISTOL, () => false)
    expect(battery).toBe(true)
    // The keyframe's stored 0 (both gates closed) is no count: 100%, no magazine, no reserve.
    const shown = batteryAmmo({ mag: 0, res: 0 }, battery)
    expect(ammoText(shown)).toBe('100%')
    expect(shown?.mag).toBeUndefined()
    expect(shown?.res).toBeUndefined()
  })

  it("a magazine weapon's last round reads 0, even with a stray gauge in the film", () => {
    serve()
    expect(weaponMagazine(doc, LAUNCHER)).toBe('yes')
    const battery = isBatteryWeapon(doc, LAUNCHER, () => true)
    expect(battery).toBe(false)
    expect(ammoText(batteryAmmo({ mag: 0, res: 2 }, battery))).toBe('0')
  })

  it('a weapon the tag does not name falls back to the film', () => {
    serve()
    expect(weaponMagazine(doc, OTHER)).toBe('unknown')
    expect(weaponMagazine(doc, undefined)).toBe('unknown')
    expect(isBatteryWeapon(doc, OTHER, () => true)).toBe(true)
    expect(isBatteryWeapon(doc, OTHER, () => false)).toBe(false)
  })

  it('an older file (no noMagazine) and no file at all say unknown, never "no"', () => {
    setReticleScreens({ template: empty, weapons: { hinf_plasma_pistol: entry('c3542946', {}) } } as never)
    expect(magazineOfKey('hinf_plasma_pistol')).toBe('unknown')
    setReticleScreens(null)
    expect(magazineOfKey('hinf_m41_spnkr')).toBe('unknown')
  })
})
