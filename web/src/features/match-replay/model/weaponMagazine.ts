// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Whether a weapon has a magazine, from its `weap` tag (the one rule every ammo reader of the HUD
 * follows: `batteryAmmo`, `gaugeWeapons`, `ammoAt`'s caller `heldAmmo`, and both weapon corners).
 *
 * THE TAG: the `magazines` block at weapon root +0x0c90, entries of 164 bytes, `rounds loaded
 * maximum` at entry +0x0a; no entry means no magazine (the barrel's magazine index +0x58 is -1).
 * CONFIRMED by the Library on the Plasma Pistol (no entry) and the M41 (one). The build reads it
 * (`weaponicons.ReadMagazineSize`) into reticle-screens.json: `magazine` (rounds, a magazine
 * weapon) or `noMagazine` (format 23: the tag was read and has no entry).
 *
 * THE FILM stores 0 in the magazine of an empty magazine weapon and of every battery weapon (the
 * reader 0x140ea1018 with both gates closed), so a magazine of 0 says nothing of the kind by itself.
 * A weapon the served file does not name (an older file, a weapon without a label, the draw thread,
 * which loads no reticle screens) is `unknown`: its readers fall back to the film's own evidence.
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { reticleScreenOf } from './reticleScreens'

/** yes: a magazine weapon; no: a battery weapon (no magazine, ever); unknown: the tag was not read. */
export type WeaponMagazine = 'yes' | 'no' | 'unknown'

/** magazineOfKey: the answer for a weapon's label key (its reticle-screens entry). */
export function magazineOfKey(key: string | undefined): WeaponMagazine {
  const w = reticleScreenOf(key)?.weapon
  if (!w) return 'unknown'
  if (w.magazine != null && w.magazine > 0) return 'yes'
  return w.noMagazine ? 'no' : 'unknown'
}

/** weaponMagazine: the answer for a weapon id of the document (`weaponLabels[id].key`). */
export function weaponMagazine(doc: Pick<ReplayDocumentReady, 'weaponLabels'>, weaponId: string | undefined): WeaponMagazine {
  return weaponId ? magazineOfKey(doc.weaponLabels?.[weaponId]?.key) : 'unknown'
}

/**
 * isBatteryWeapon: whether the HUD shows weapon `weaponId` as a battery percent. The tag decides;
 * only a weapon it does not name falls back to the film's rule (`gaugeWeapons`: a family the film
 * gauges and never gives a magazine above 0).
 */
export function isBatteryWeapon(doc: Pick<ReplayDocumentReady, 'weaponLabels'>, weaponId: string, filmGauged: (weaponId: string) => boolean): boolean {
  const m = weaponMagazine(doc, weaponId)
  return m === 'unknown' ? filmGauged(weaponId) : m === 'no'
}
