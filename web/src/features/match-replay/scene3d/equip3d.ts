// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * equip3d.ts — CAMOUFLAGE AND OVERSHIELD ON THE BODY: their strength at a frame, read from the
 * document's equipment episodes (`equipmentEpisodes`, per life).
 *
 * The episode IS the effect's duration (`model/equipmentFx.ts`). Camouflage: `equipFxAt` gives the
 * camo's goal (1 inside a camo episode, 0 outside) and `camoAmountAt` the game's camo amount, which
 * moves toward that goal at the wearer's interpolation rate and is dinged by his shots (the
 * Library's exe rule, `libtool camo`). Overshield lights up over `OVERSHIELD_FADE_SECONDS` then
 * holds. Pure functions of the frame alone.
 */
import { EQUIP_FAMILY_CAMO, EQUIP_FAMILY_OVERSHIELD } from '../model/equipmentFx'

export interface EquipFx {
  /**
   * The camo: from `equipFxAt`, its goal (1 inside a camo episode, 0 outside); the callers that
   * draw it replace it with the amount (`camoAmountAt`), 0 visible, 1 camouflaged.
   */
  camo: number
  /** 0 off, 1 full overshield. */
  overshield: number
  /** Time (s) since the overshield's episode began, -1 outside one: the game's overshield event plays on it. */
  overshieldAge: number
}

export const NO_EQUIP_FX: Readonly<EquipFx> = Object.freeze({ camo: 0, overshield: 0, overshieldAge: -1 })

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
 * The wearer's camo rule, from the weapon library (`activeCamo3d.camoRule`, Go `weapons.ActiveCamo`:
 * bipd ce809021 +0xc18 and every weapon's "active camo ding", weap +0xb78).
 */
export interface CamoRule {
  /** "interpolation time" (s): the amount moves 1 / it per second toward its goal, up and down. */
  interpolationTime: number
  /** "minimum dinged amount": the least one ding takes. */
  minimumDinged: number
}

/** A slot's shots for the camo: frames ascending and each shot's weapon ding, side by side. */
export interface CamoShots {
  frames: readonly number[]
  dings: readonly number[]
}

/** camoEpisodesBySlot: each slot's camo episodes, by start (`camoAmountAt` reads them in order). */
export function camoEpisodesBySlot(episodes: readonly Episode[]): Map<number, Episode[]> {
  const out = new Map<number, Episode[]>()
  for (const e of episodes) {
    if (e.fam !== EQUIP_FAMILY_CAMO) continue
    const list = out.get(e.slot)
    if (list) list.push(e)
    else out.set(e.slot, [e])
  }
  for (const list of out.values()) list.sort((a, b) => a.t0 - b.t0)
  return out
}

/**
 * camoShotsBySlot: each slot's shots for the camo (`camoAmountAt`), by frame, each with its weapon's
 * ding (`dingOf`, the shot's weapon id `w`).
 */
export function camoShotsBySlot(shots: readonly { slot: number; t: number; w?: string }[] | undefined, dingOf: (w: string | undefined) => number): Map<number, CamoShots> {
  const bySlot = new Map<number, { t: number; d: number }[]>()
  for (const s of shots ?? []) {
    const list = bySlot.get(s.slot) ?? []
    if (list.length === 0) bySlot.set(s.slot, list)
    list.push({ t: s.t, d: dingOf(s.w) })
  }
  const out = new Map<number, CamoShots>()
  for (const [slot, list] of bySlot) {
    list.sort((a, b) => a.t - b.t)
    out.set(slot, { frames: list.map((x) => x.t), dings: list.map((x) => x.d) })
  }
  return out
}

/** The amount a ding leaves at least (exe 0x140a19cdc, Library `libtool camo`): max(amount - d, 0.01). */
const CAMO_DINGED_FLOOR = 0.01

/** firstAtOrAfter: the index of the first of `xs` (ascending) at or after `x`. */
function firstAtOrAfter(xs: readonly number[], x: number): number {
  let lo = 0
  let hi = xs.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (xs[mid] < x) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * camoAmountAt: the game's camo amount of a wearer at frame `f` (Library `libtool camo`, exe tick
 * 0x1405d09e0 and ding 0x140a19cdc, CONFIRMED there): it moves linearly toward its goal (1 inside one
 * of the camo episodes `camo`, 0 outside) at 1 / `rule.interpolationTime` per second, with no delay,
 * up and down alike; each of the wearer's shots (`shots`), while the goal or the amount is above 0,
 * takes max(its weapon's ding, `rule.minimumDinged`) off the amount, never below 0.01. The
 * simulation starts where the amount was last 0 (an episode start more than a full ramp after every
 * earlier episode ended). Not read: the goal's speed curve (glgo "speed to maximum camo") and the
 * grenade and melee penalties (docs/TODO.md).
 */
export function camoAmountAt(camo: readonly Episode[], shots: CamoShots | undefined, f: number, fps: number, rule: CamoRule): number {
  const rampFrames = Math.max(rule.interpolationTime, 1 / fps) * fps
  const step = 1 / rampFrames
  // The chain of episodes the amount at f still carries: from the last start after a full fall.
  let start = -1
  let reach = -Infinity
  let first = 0
  for (let i = 0; i < camo.length; i++) {
    const e = camo[i]
    if (e.t0 > f) break
    if (e.t0 > reach) {
      start = e.t0
      first = i
    }
    reach = Math.max(reach, e.t1 + rampFrames)
  }
  if (start < 0 || f >= reach) return 0
  let last = first
  while (last < camo.length && camo[last].t0 <= f) last++
  const on = (t: number): boolean => {
    for (let i = first; i < last; i++) if (camo[i].t0 <= t && t < camo[i].t1) return true
    return false
  }
  /** The next episode edge after t, at most `to`. */
  const edge = (t: number, to: number): number => {
    let b = to
    for (let i = first; i < last; i++) {
      const e = camo[i]
      if (e.t0 > t && e.t0 < b) b = e.t0
      if (e.t1 > t && e.t1 < b) b = e.t1
    }
    return b
  }
  let amount = 0
  let t = start
  const advance = (to: number) => {
    while (t < to) {
      const b = edge(t, to)
      amount = on(t) ? Math.min(1, amount + (b - t) * step) : Math.max(0, amount - (b - t) * step)
      t = b
    }
  }
  if (shots) {
    for (let i = firstAtOrAfter(shots.frames, start); i < shots.frames.length && shots.frames[i] <= f; i++) {
      advance(shots.frames[i])
      if (on(t) || amount > 0) amount = Math.max(amount - Math.max(shots.dings[i], rule.minimumDinged), CAMO_DINGED_FLOOR)
    }
  }
  advance(f)
  return amount
}

/**
 * A camo effect (`cmoe`) part of an equipment's activate effect (Go `weapons.CamoPart`, the Active
 * Camo's effe b6c254ee event 4, cmoe fa9b5489): its event's start and duration (s from the use), its
 * amount function's input StringID and the function, as served.
 */
export interface CamoPart<F = unknown> {
  cmoe: string
  start: number
  duration: number
  input: string
  amount: F
}

/** The cmoe input the view plays: the event's age / duration (INFERRED, Library `libtool cmoe`). */
export const CAMO_PART_AGE_INPUT = 'c14aac55'

/** Each family's activate camo parts (the shot table's `equipmentActivate[family].camoParts`), set when the table is read. */
let activateCamoParts: ReadonlyMap<string, readonly CamoPart[]> = new Map()

/** setActivateCamoParts: the shot table's activate camo parts by equipment family (`parseShotTable`). */
export function setActivateCamoParts(byFamily: ReadonlyMap<string, readonly CamoPart[]>): void {
  activateCamoParts = byFamily
}

/** activateCamoPartsTable: the current parts table (a new one each time the shot table is read; callers key their indexes on it). */
export function activateCamoPartsTable(): ReadonlyMap<string, readonly CamoPart[]> {
  return activateCamoParts
}

/** activateCamoPartsOf: family `family`'s activate camo parts (empty before the table is read or without any). */
export function activateCamoPartsOf(family: string): readonly CamoPart[] {
  return activateCamoParts.get(family) ?? []
}

/** One use of an equipment whose activate effect carries camo parts: its frame and those parts. */
export interface CamoPartUse {
  frame: number
  parts: readonly CamoPart[]
}

/**
 * camoPartByte: the camo byte the activate effects' camo parts write at frame `f` (exe 0x1405827a0,
 * Library `libtool cmoe`): each part live at f (its use frame plus its start, for its duration)
 * writes round(255 x amount(age / duration)) to the wearer's camo record; the record holds one write
 * per tick, so the latest-starting live part's byte is the one the draw reads (INFERRED order among
 * parts that overlap). 0 for none. `uses` ascending; only age-driven parts play (`CAMO_PART_AGE_INPUT`).
 * The part's second function only gates a zero write, which adds nothing, so it is not read.
 */
export function camoPartByte(uses: readonly CamoPartUse[] | undefined, f: number, fps: number, valueAt: (part: CamoPart, x: number) => number): number {
  if (!uses) return 0
  let byte = 0
  let latest = -Infinity
  for (const u of uses) {
    if (u.frame > f) break
    const age = (f - u.frame) / fps
    for (const p of u.parts) {
      if (p.input !== CAMO_PART_AGE_INPUT || !(p.duration > 0)) continue
      const t = age - p.start
      if (t < 0 || t >= p.duration) continue
      const begin = u.frame + p.start * fps
      if (begin < latest) continue
      latest = begin
      byte = Math.trunc(255 * valueAt(p, t / p.duration) + 0.5)
    }
  }
  return byte
}

/**
 * camoWithPart: the amount the camo draw reads (exe 0x140527dec): with a part's byte above 0 it is
 * min(trunc(255 x saturate(own)) + byte, 255) / 255, the effect ADDED to the wearer's own amount and
 * saturating, then the same glgo look curves; with none, the own amount.
 */
export function camoWithPart(own: number, byte: number): number {
  if (!(byte > 0)) return own
  return Math.min(255, Math.trunc(255 * Math.min(1, Math.max(0, own))) + byte) / 255
}

/**
 * equipFxAt: the camouflage goal and the overshield of life `slot` at frame `f`; written into `out`.
 * The camo is the goal, 1 inside a camo episode (`camoAmountAt` ramps the amount toward it).
 */
export function equipFxAt(episodes: readonly Episode[], slot: number, f: number, fps: number, out: EquipFx): EquipFx {
  out.camo = 0
  out.overshield = 0
  out.overshieldAge = -1
  const overFade = OVERSHIELD_FADE_SECONDS * fps
  for (const e of episodes) {
    if (e.slot !== slot) continue
    if (e.fam === EQUIP_FAMILY_CAMO) {
      if (f >= e.t0 && f < e.t1) out.camo = 1
    } else if (e.fam === EQUIP_FAMILY_OVERSHIELD) {
      out.overshield = Math.max(out.overshield, ramp(e, f, overFade, 0))
      if (f >= e.t0 && f <= e.t1) out.overshieldAge = (f - e.t0) / fps
    }
  }
  return out
}
