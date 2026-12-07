// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * equip3d.ts — CAMOUFLAGE AND OVERSHIELD ON THE BODY: their strength at a frame, read from the
 * document's equipment episodes (`equipmentEpisodes`, per life).
 *
 * The episode IS the effect's duration (`model/equipmentFx.ts`): nothing is shown outside
 * [t0, t1]. Inside it, camouflage fades in over `CAMO_ACTIVATION_SECONDS` at its start (the
 * body/held item vanishes as in the game) and fades back over `CAMO_DEACTIVATION_SECONDS` at the
 * end; overshield lights up over `OVERSHIELD_FADE_SECONDS` then holds. A pure function of the
 * frame alone.
 *
 * `CAMO_ACTIVATION_SECONDS` is the Spartan's own "interpolation time" (CONFIRMED, `bipd ce809021`
 * "Active Camouflage Malleable Properties" / interpolation time / Base Value, offset 0xc28, value
 * 2.0, bounds [0, 2] — `go run ./cmd/libtool tag ce809021 -grep camo`; also documented at
 * infinite-library `docs/research/active-camo.md` as "a strong match for the
 * published 'about 2 s' activation ramp, a cleaner candidate than the shared cmoe curve"). A real
 * film sample corroborates it: Live Fire `19628ee2`, slot 584, equipment taken at
 * doc frame 9904 (326.832 s), the measured camo-on switch (i28 queue[1] -> 4095, the episode's
 * own t0) at frame 9975 (329.175 s) — a ~2.34 s gap, close to this field's 2.0 s. No
 * camo-specific deactivation duration was found decoded (the field is one scalar, read here as the
 * activation ramp only, per the task that added it); `CAMO_DEACTIVATION_SECONDS` keeps the
 * previous 0.4 s fade-out unchanged.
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

/** The camo episode's fade-in, CONFIRMED from the tag (see file header); not yet re-swept past the Spartan. */
const CAMO_ACTIVATION_SECONDS = 2.0
/** The camo episode's fade-out: no decoded duration found, left as it was before this change. */
const CAMO_DEACTIVATION_SECONDS = 0.4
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

/** equipFxAt: the camouflage and overshield of life `slot` at frame `f`; written into `out`. */
export function equipFxAt(episodes: readonly Episode[], slot: number, f: number, fps: number, out: EquipFx): EquipFx {
  out.camo = 0
  out.overshield = 0
  out.overshieldAge = -1
  const camoRise = CAMO_ACTIVATION_SECONDS * fps
  const camoFall = CAMO_DEACTIVATION_SECONDS * fps
  const overFade = OVERSHIELD_FADE_SECONDS * fps
  for (const e of episodes) {
    if (e.slot !== slot) continue
    if (e.fam === EQUIP_FAMILY_CAMO) out.camo = Math.max(out.camo, ramp(e, f, camoRise, camoFall))
    else if (e.fam === EQUIP_FAMILY_OVERSHIELD) {
      out.overshield = Math.max(out.overshield, ramp(e, f, overFade, 0))
      if (f >= e.t0 && f <= e.t1) out.overshieldAge = (f - e.t0) / fps
    }
  }
  return out
}
