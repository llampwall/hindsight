// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * equip3d.ts — CAMOUFLAGE AND OVERSHIELD ON THE BODY: their strength at a frame, read from the
 * document's equipment episodes (`equipmentEpisodes`, per life).
 *
 * The episode IS the effect's duration (`model/equipmentFx.ts`): nothing is shown outside
 * [t0, t1]. Inside it, camouflage fades in over `CAMO_FADE_SECONDS` at its start and fades back
 * at the end (the body vanishes then reappears, as in the game); overshield lights up over
 * `OVERSHIELD_FADE_SECONDS` then holds. A pure function of the frame alone.
 */
import { EQUIP_FAMILY_CAMO, EQUIP_FAMILY_OVERSHIELD } from '../model/equipmentFx'

export interface EquipFx {
  /** 0 visible, 1 camouflaged. */
  camo: number
  /** 0 off, 1 full overshield. */
  overshield: number
  /** Time (s) since the overshield's episode began, -1 outside one: the game's overshield event plays on it. */
  overshieldAge: number
}

export const NO_EQUIP_FX: Readonly<EquipFx> = Object.freeze({ camo: 0, overshield: 0, overshieldAge: -1 })

const CAMO_FADE_SECONDS = 0.4
const OVERSHIELD_FADE_SECONDS = 0.2

export interface Episode {
  slot: number
  t0: number
  t1: number
  fam: string
}

/** ramp: an episode's strength at frame `f`, rising over `rise` frames, falling over `fall` frames. */
function ramp(e: Episode, f: number, rise: number, fall: number): number {
  if (f < e.t0 || f > e.t1) return 0
  const up = rise > 0 ? (f - e.t0) / rise : 1
  const down = fall > 0 ? (e.t1 - f) / fall : 1
  return Math.min(1, up, down)
}

/**
 * indexEpisodesBySlot: the episodes grouped by their slot, each group in document order — the
 * slot filter `equipFxAt` runs, done once per document instead of once per player per frame
 * (the episode list grows over the match: every camo and overshield use of every player).
 * Document order inside a slot is what `equipFxAt` iterates anyway, so reading a group answers
 * what the filtered scan answered, in the same order.
 */
export function indexEpisodesBySlot(episodes: readonly Episode[]): Map<number, readonly Episode[]> {
  const out = new Map<number, Episode[]>()
  for (const e of episodes) {
    const list = out.get(e.slot)
    if (list) list.push(e)
    else out.set(e.slot, [e])
  }
  return out
}

/**
 * What a shot takes from a cloaked wearer (Library `libtool camo`, bipd +0xc18 "Active Camouflage
 * Malleable Properties" and the weapon's "active camo ding"). CONFIRMED values:
 * - ding: 1.0 per shot on every ranged weapon sampled (BR75 00008593, S7 00008594, Skewer 0d20c469,
 *   M41 71ab0a2c); the Energy Sword 2d9b38f8 alone reads 0.1 (not applied per weapon yet, docs/TODO.md).
 * - floor: "minimum dinged amount" 0.0 on the Spartan bipd ce809021.
 * - recovery: "interpolation time" 2.0 s on ce809021, read as the ramp the amount moves back on
 *   (INFERRED: the tags carry no other regrowth figure; the Library's own render used the same 2 s).
 */
export const CAMO_DING_PER_SHOT = 1
export const CAMO_MIN_DINGED = 0
export const CAMO_INTERPOLATION_SECONDS = 2

/**
 * camoRevealAt: the share of the camo left at frame `f` after the wearer's own shots `shots` (frames,
 * ascending): each shot dings the amount by `CAMO_DING_PER_SHOT` down to `CAMO_MIN_DINGED`, and it
 * climbs back at 1 / `CAMO_INTERPOLATION_SECONDS` per second. 1 with no shot in reach.
 */
export function camoRevealAt(shots: readonly number[], f: number, fps: number): number {
  const rise = 1 / (CAMO_INTERPOLATION_SECONDS * fps)
  // Only the shots that can still hold the amount down matter: a ding is gone after a full ramp.
  const reach = f - CAMO_INTERPOLATION_SECONDS * fps
  let hi = shots.length
  while (hi > 0 && shots[hi - 1] > f) hi--
  let lo = hi
  while (lo > 0 && shots[lo - 1] >= reach) lo--
  if (lo === hi) return 1
  let amount = 1
  let at = shots[lo]
  for (let i = lo; i < hi; i++) {
    amount = Math.min(1, amount + (shots[i] - at) * rise)
    amount = Math.max(CAMO_MIN_DINGED, amount - CAMO_DING_PER_SHOT)
    at = shots[i]
  }
  return Math.min(1, amount + (f - at) * rise)
}

/** equipFxAt: the camouflage and overshield of life `slot` at frame `f`; written into `out`. */
export function equipFxAt(episodes: readonly Episode[], slot: number, f: number, fps: number, out: EquipFx): EquipFx {
  out.camo = 0
  out.overshield = 0
  out.overshieldAge = -1
  const camoFade = CAMO_FADE_SECONDS * fps
  const overFade = OVERSHIELD_FADE_SECONDS * fps
  for (const e of episodes) {
    if (e.slot !== slot) continue
    if (e.fam === EQUIP_FAMILY_CAMO) out.camo = Math.max(out.camo, ramp(e, f, camoFade, camoFade))
    else if (e.fam === EQUIP_FAMILY_OVERSHIELD) {
      out.overshield = Math.max(out.overshield, ramp(e, f, overFade, 0))
      if (f >= e.t0 && f <= e.t1) out.overshieldAge = (f - e.t0) / fps
    }
  }
  return out
}
