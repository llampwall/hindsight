// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The weapon corner record for the painter's tests: the real export (`weaponCornerLayout.sample.json`,
 * screen `ecab1ddc` version 16), and a normal state on it: one weapon in hand at sprite frame 2,
 * "15" | "45", two frag grenades, the equipment slot empty.
 */
import { type CornerLayout, parseCornerLayout } from './weaponCornerLayout'
import { cornerBound, type WeaponCornerState } from './weaponCornerState'
import sample from './weaponCornerLayout.sample.json'

export const cornerLayout = (): CornerLayout => parseCornerLayout(sample) as CornerLayout

export function cornerState(over: Partial<Omit<WeaponCornerState, 'bound'>> = {}): WeaponCornerState {
  const s: Omit<WeaponCornerState, 'bound'> = {
    held: { sprite: 2 }, stowed: null, ammo: { magazine: '15', reserve: '45' }, padding: 2,
    slots: { grenade: { filled: true, sprite: 0, count: 2 }, equipment: { filled: false, sprite: null, count: null } },
    nameTag: null, hudOpacity: 100, ...over,
  }
  return { ...s, bound: cornerBound(s) }
}
