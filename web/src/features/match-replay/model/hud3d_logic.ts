// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { buildPlayers, playerStateAt, vitalityPresence } from '@/lib/replay/rosterLogic'
import { buildFilmAllegiance } from '@/lib/replay/filmAllegiance'
import { playerScoreFor, scoreTimelineOf } from '@/lib/replay/scoreTimeline'
import { readScoreBanner, type ScoreBannerReading } from './scoreBannerLogic'
import { frameToMs } from '@/lib/replay/replayLogic'
import { changedIndexes } from '@/lib/replay/docChange'
import { vitalsOfLife } from '@/lib/replay/replayFullRate'
import type { ReplayDocumentReady, ReplayRoundClockPointReady, ReplayRoundClockReady, ReplayTrackReady } from '@/lib/replay/replayNormalize'
import { damageArcsAt } from './damageArcs'
import { shieldHudAt, shieldHudTrackOf, type ShieldHudTrack } from './shieldHud'
import { REPLAY_TEXT, type ReplayLocale } from '../i18n/i18n'
import { catalogText, type CatalogLabel } from '../i18n/catalogLabel'
import type { ReplayKill } from './killFeedLogic'
import { changesInto, flagObjectIdOf, handChangeAt, stateFrame, weaponAway, weaponInHand } from './weaponInHand'
import { equipmentSlotAt } from './equipmentSlotHud'
import { grenadeBoxAt, inventoryAt, selectedGrenadeFrom, type GrenadeBox } from './inventoryReading'
import { spawnAmmoAt, spawnAmmoIndex } from './spawnAmmo'
import { pickupAmmoAt, pickupAmmoIndex } from './pickupAmmo'
import { batteryPercent, gaugeWeapons, weaponFamilyKey } from './batteryGauge'
import { isBatteryWeapon } from './weaponMagazine'
import { pickupPromptAt, type PickupPrompt } from './pickupPrompt'
import { applyGrapplePadTakes } from './padGrappleTake'
import { applyPadPickupDating } from './padPickupDating'
import { refinePadPresence, type PadPresenceRefiner } from './padPresenceRefine'
import { crossedWeaponPads } from '../layers/useReplayWeaponPads'
import { HIT_TICK_PERSIST_MS, KILL_MARKER_MS, type HitTickKind } from './reticleScreens'

export function impactMark(ageMs: number, durationMs: number): number {
  return ageMs >= 0 && ageMs < durationMs ? 1 - ageMs / durationMs : 0
}

/** The first-person HUD clock: when the match's time limit is known, it
 * counts down from it and is bounded at zero; unknown limit (`null`) = the elapsed time,
 * like the timeline. */
export function hudClock(limitMs: number | null, elapsedMs: number): number {
  return limitMs == null ? elapsedMs : Math.max(0, limitMs - elapsedMs)
}

/**
 * roundClockPointAt: the last of the sorted `points` (`ReplayRoundClockReady.points` or
 * `.overtime`) at or before document frame `frame`; before the first point, the first point
 * itself (the game shows the limit, not nothing, before the clock starts). Null on an empty
 * list. A binary search, no per-frame allocation.
 */
function roundClockPointAt(points: readonly ReplayRoundClockPointReady[], frame: number): ReplayRoundClockPointReady | null {
  if (points.length === 0) return null
  let start = 0
  let end = points.length
  while (start < end) {
    const mid = (start + end) >> 1
    if (points[mid].t <= frame) start = mid + 1
    else end = mid
  }
  return start > 0 ? points[start - 1] : points[0]
}

/**
 * roundClockMsAt: the HUD round clock to display at document frame `frame`, read from the
 * film's own `roundClock` layer (schema 159) rather than computed from the time limit and
 * elapsed time. The main clock's `remainingS` of the last point at or before `frame`, in
 * milliseconds (the first point's, before it starts).
 *
 * The overtime clock (CONFIRMED on the one stored CTF-3-Captures film that goes to overtime,
 * id prefix `4cfc34a9`, ending regulation 2-2) is shown instead of the main clock when BOTH:
 * an overtime point exists at or before `frame`, AND the main clock is not running at `frame`
 * (its last point at or before `frame` has `rate` 1, stopped). On that film the main clock runs
 * 720 down to 0 at frame 22504, stops (`rem 0, rate 1`) at 22519, then at frame 23725 jumps back
 * to `rem 720, limit 720, rate 1` and stays there, PARKED, for the rest of the film, while the
 * overtime clock's first point lands at the same frame 23725 (`rem 300, rate 1`) and starts
 * running (`rate` 6) at 23819. Showing the main clock's `rem 0` through the whole bonus round
 * (the old rule: overtime only once the main clock reads exactly 0) would freeze the HUD at
 * 0:00 from 23725 on. Between 22519 and 23725 this still reads 0:00 (no overtime point yet); a
 * later round whose main clock runs again (`rate` 6) reads the main clock again, not overtime.
 * INFERRED: that the game's own HUD presents overtime this way (main clock parked while the
 * overtime clock runs) is not itself read from the data, only that the document carries a
 * separate overtime clock for the HUD to show while the main one is parked.
 *
 * Films without overtime carry no overtime points at all (confirmed on two films), and
 * `roundClock.overtime` may be null, absent, or an empty array: all three are handled the same
 * (no overtime point before `frame`, so the main clock shows). Null when `roundClock` carries no
 * main points (caller falls back to the computed clock).
 */
export function roundClockMsAt(roundClock: ReplayRoundClockReady | undefined, frame: number): number | null {
  if (!roundClock) return null
  const main = roundClockPointAt(roundClock.points, frame)
  if (!main) return null
  const otPoints = roundClock.overtime ?? []
  // `roundClockPointAt` returns the FIRST point even before `frame` reaches it (the "before the
  // first point, the first point's value" rule); here that would make overtime show before it
  // actually opens, so its presence is checked explicitly against its own first point's frame.
  const overtimeOpen = otPoints.length > 0 && frame >= otPoints[0].t
  if (overtimeOpen && main.rate === 1) return roundClockPointAt(otPoints, frame)!.remainingS * 1000
  return main.remainingS * 1000
}

/**
 * The hits a player's shots landed, for the reticle's hit tick: each one's instant and whether the
 * victim was a teammate (the tick's `ishitfriendly` state), a headshot or critical hit
 * (`ishitenemyheadshotorcritical`; `headshot`, absent = none), or another hit (`ishitother`).
 */
export interface HitTicks { ms: number[]; friendly: boolean[]; headshot?: boolean[] }

/**
 * The damage reporting modifiers the hit tick draws as `ishitenemyheadshotorcritical` on an enemy,
 * CONFIRMED from the exe: the HUD hit type `0x140eb0e78` switches on the damage record's modifier
 * (word +0xc, copied from the film's damage_aftermath +0x70 at `0x140809a2b`), Headshot (1) as the
 * headshot type and HeadshotMultiplier (2), WeakSpot (6) and SweetHeat (8) as the critical type
 * (the `test cx, 0xfff9` / `cmp si, 4` pair at `0x140eb0ed6`); the data context `0x1404a5fbf`
 * sets IsHitEnemyHeadShotOrCritical for both. The enum values are the reflection table at
 * `0x140b911a2`. A `jpt!` flags (+0x4c) bit 0x200 also makes a hit critical; the document does
 * not carry it yet.
 */
const HEADSHOT_OR_CRITICAL = new Set(['Headshot', 'HeadshotMultiplier', 'WeakSpot', 'SweetHeat'])

/** headshotCategory: the hit's damage reporting modifier is a headshot or a critical (weak spot) hit. */
export function headshotCategory(category: string | undefined): boolean {
  return category !== undefined && HEADSHOT_OR_CRITICAL.has(category)
}

/**
 * prepareHud — the followed player's HUD source. `refiner` (optional) keeps the pads' refined
 * presence between two documents of one live match (`padPresenceRefiner`); the answer is the same.
 */
export function prepareHud(doc: ReplayDocumentReady, xuid: string, kills: readonly ReplayKill[], refiner?: PadPresenceRefiner) {
  return prepareHudLive(null, doc, xuid, kills, refiner).source
}

/** One hit a player landed (`prepareHud`'s per-slot lists, sorted by instant). */
interface Hit { ms: number; friendly: boolean; headshot: boolean }

/**
 * What `prepareHudLive` keeps between two documents of one live match: the source, and the inputs
 * its hit lists were read with (a change in any of them reads every damage again).
 */
export interface HudLiveState {
  source: HudSource
  kills: readonly ReplayKill[]
  /** The per-slot hit lists, each stably sorted by instant (the answer's `impacts`/`hitTicks`). */
  hits: Map<number, Hit[]>
  /** `teamOfSlot` and the headshot kills, as a key: equal keys read every damage the same way. */
  hitKey: string
}

export type HudSource = {
  doc: ReplayDocumentReady
  xuid: string
  pads: ReturnType<typeof refinePadPresence>
  allegiance: ReturnType<typeof buildFilmAllegiance>
  feed: ReplayKill[]
  score: ReturnType<typeof scoreTimelineOf>
  player: ReturnType<typeof buildPlayers>[number] | undefined
  presence: ReturnType<typeof vitalityPresence>
  impacts: Map<number, number[]>
  hitTicks: Map<number, HitTicks>
  eliminations: number[]
  ammo: Map<number, AmmoTracking>
  spawnAmmo: ReturnType<typeof spawnAmmoIndex>
  pickupAmmo: ReturnType<typeof pickupAmmoIndex>
  /** The battery weapons of the document (gaugeWeapons): their ammo shows as a percent. */
  gaugeWeapons: Set<string>
  shields: Map<ReplayTrackReady, ShieldHudTrack>
  /** The film's CTF flag `weap` id (`flagObjectIdOf`), for the flag's pickup prompt; null without one. */
  flagId?: string | null
}

/**
 * prepareHudLive — `prepareHud` for a document that grows (a live match, docs/LIVE-STREAM.md).
 * The hit lists (`doc.damages`) and the ammo tracking (`doc.ammoReads`) read only the appended
 * elements and rebuild only the touched slots' lists; the answer equals `prepareHud`'s
 * (hud3d_logic.live.test.ts). WHOLE (the reason each time): no previous state, another match, another
 * frame interval (every instant moves), another team or headshot-kill reading, a
 * replaced or shrunk array. Still whole per update (INFERRED cheap or not appended-only): players,
 * allegiance, pads, presence, the spawn and pickup ammo indexes.
 */
export function prepareHudLive(
  prev: HudLiveState | null,
  doc: ReplayDocumentReady,
  xuid: string,
  kills: readonly ReplayKill[],
  refiner?: PadPresenceRefiner,
): HudLiveState {
  if (prev && prev.source.doc === doc && prev.source.xuid === xuid && prev.kills === kills) return prev
  const p = prev?.source.doc
  // The kills reach the hits only through the headshot kills, which `hitKey` holds.
  const same = !!p && p.matchId === doc.matchId && p.frameIntervalMs === doc.frameIntervalMs
  const players = buildPlayers(doc, [])
  const teamOfSlot = new Map<number, number>()
  for (const p of players) for (const life of p.lives) if (p.team !== undefined && p.team >= 0) teamOfSlot.set(life.slot, p.team)
  // A hit is a headshot or critical hit when its damage reporting modifier says so (`damages[].category`,
  // schema 142; the set is the exe's, see HEADSHOT_OR_CRITICAL), or, on a document from before schema
  // 142, when it is the fatal hit of a kill the
  // film marks as a headshot.
  const slotsOfXuid = new Map<string, number[]>()
  for (const p of players) slotsOfXuid.set(p.xuid, p.lives.map((l) => l.slot))
  const headshotKills = new Map<number, number[]>()
  for (const k of kills) {
    if (!k.headshot) continue
    for (const slot of slotsOfXuid.get(k.xuid) ?? []) headshotKills.set(slot, [...(headshotKills.get(slot) ?? []), k.replayMs])
  }
  const hitKey = JSON.stringify([[...teamOfSlot], [...headshotKills]])
  const frameMs = frameToMs(1, doc) - frameToMs(0, doc)
  const hitOf = (damage: ReplayDocumentReady['damages'][number]): Hit => {
    const by = teamOfSlot.get(damage.by!), victim = teamOfSlot.get(damage.slot)
    const ms = frameToMs(damage.t, doc)
    const friendly = by !== undefined && by === victim
    // INFERRED: the fatal hit is the damage record within one frame of the kill.
    const headshot = !friendly && (headshotCategory(damage.category) || (headshotKills.get(damage.by!) ?? []).some((k) => Math.abs(k - ms) <= frameMs))
    return { ms, friendly, headshot }
  }
  // A player's own damage (their grenade at their feet) is not a hit.
  const isHit = (damage: ReplayDocumentReady['damages'][number]) => damage.by !== undefined && damage.by !== damage.slot

  const damages = same && prev!.hitKey === hitKey ? changedIndexes(p!.damages, doc.damages, undefined) : null
  let hits: Map<number, Hit[]>
  let impacts: Map<number, number[]>
  let hitTicks: Map<number, HitTicks>
  const setSlot = (slot: number, list: readonly Hit[]) => {
    impacts.set(slot, list.map((h) => h.ms))
    hitTicks.set(slot, { ms: list.map((h) => h.ms), friendly: list.map((h) => h.friendly), headshot: list.map((h) => h.headshot) })
  }
  if (damages && damages.replaced.length === 0) {
    // Appended hits go after every earlier hit at or before their instant: the stable sort's place.
    hits = new Map(prev!.hits)
    impacts = new Map(prev!.source.impacts)
    hitTicks = new Map(prev!.source.hitTicks)
    const touched = new Set<number>()
    for (let i = damages.appendedFrom; i < doc.damages.length; i++) {
      const damage = doc.damages[i]
      if (!isHit(damage)) continue
      const slot = damage.by!
      let list = hits.get(slot)
      if (!touched.has(slot)) hits.set(slot, (list = list ? list.slice() : []))
      touched.add(slot)
      const hit = hitOf(damage)
      let at = list!.length
      while (at > 0 && list![at - 1].ms > hit.ms) at--
      list!.splice(at, 0, hit)
    }
    for (const slot of touched) setSlot(slot, hits.get(slot)!)
  } else {
    hits = new Map()
    impacts = new Map()
    hitTicks = new Map()
    for (const damage of doc.damages) {
      if (!isHit(damage)) continue
      const list = hits.get(damage.by!) ?? []
      list.push(hitOf(damage))
      hits.set(damage.by!, list)
    }
    for (const [slot, list] of hits) {
      list.sort((a, b) => a.ms - b.ms)
      setSlot(slot, list)
    }
  }
  const reads = same ? changedIndexes(p!.ammoReads, doc.ammoReads, undefined) : null
  const ammo = reads && reads.replaced.length === 0 ? trackAmmoAppend(prev!.source.ammo, doc, reads.appendedFrom) : trackAmmo(doc)

  const eliminations = kills.filter((k) => k.xuid === xuid).map((k) => k.replayMs).sort((a, b) => a - b)
  const allegiance = buildFilmAllegiance(players, xuid)
  const feed = [...kills].sort((a, b) => a.replayMs - b.replayMs)
  const spawnAmmo = spawnAmmoIndex(doc)
  // The pads as the 3D layer draws them (`pickups3d.prepareWeaponPads`, same order: crossed with
  // the map, dated by the native pickup, the doubt refined), for the pickup prompt.
  const crossed = applyGrapplePadTakes(applyPadPickupDating(crossedWeaponPads(doc.weaponPads, doc.mapWeaponPads), doc.padPickups), doc.grappleLines)
  const pads = refiner ? refiner.refine(crossed, doc.tracks) : refinePadPresence(crossed, doc.tracks)
  const source: HudSource = { doc, xuid, pads, allegiance, feed, score: scoreTimelineOf(doc), player: players.find((p) => p.xuid === xuid), presence: vitalityPresence(doc), impacts, hitTicks, eliminations, ammo, spawnAmmo, pickupAmmo: pickupAmmoIndex(doc, spawnAmmo), gaugeWeapons: gaugeWeapons(doc), shields: new Map<ReplayTrackReady, ShieldHudTrack>(), flagId: doc.flagCarries.length > 0 ? flagObjectIdOf(doc) : null }
  return { source, kills, hits, hitKey }
}

/** The shield bar of a life (`shieldHud`), built on its first read and kept for the source's life. */
function shieldBar(source: ReturnType<typeof prepareHud>, life: ReplayTrackReady): ShieldHudTrack {
  let track = source.shields.get(life)
  if (!track) source.shields.set(life, (track = shieldHudTrackOf(vitalsOfLife(life), frameToMs(1, source.doc), life.points[0]?.t, life.points)))
  return track
}

/** The ammo of a weapon slot of a life across the film: each read carries forward what it does not say. */
export interface AmmoTracking {
  ms: number[]
  /** Each read's frame. */
  t: number[]
  mag: (number | undefined)[]
  res: (number | undefined)[]
  /** The consumed battery fraction (`ammoReads[].gauge`, battery weapons only), carried forward. */
  gauge: (number | undefined)[]
  /** What each read says itself, before carrying forward. */
  readMag: (number | undefined)[]
  readRes: (number | undefined)[]
  readGauge: (number | undefined)[]
}

const ammoKey = (slot: number, w: number) => slot * 8 + w

/** trackAmmo buckets `doc.ammoReads` (already sorted by instant) by life and weapon slot. */
export function trackAmmo(doc: ReplayDocumentReady): Map<number, AmmoTracking> {
  const tracked = new Map<number, AmmoTracking>()
  for (const read of doc.ammoReads) {
    const key = ammoKey(read.slot, read.w)
    let tracking = tracked.get(key)
    if (!tracking) tracked.set(key, (tracking = { ms: [], t: [], mag: [], res: [], gauge: [], readMag: [], readRes: [], readGauge: [] }))
    const last = tracking.ms.length - 1
    tracking.ms.push(read.ms)
    tracking.t.push(read.t)
    tracking.mag.push(read.mag ?? tracking.mag[last])
    tracking.res.push(read.res ?? tracking.res[last])
    tracking.gauge.push(read.gauge ?? tracking.gauge[last])
    tracking.readMag.push(read.mag)
    tracking.readRes.push(read.res)
    tracking.readGauge.push(read.gauge)
  }
  return tracked
}

/**
 * trackAmmoAppend: `trackAmmo` of `doc` from `prev` (its answer for the reads before `from`): the
 * appended reads are pushed onto copies of the trackings they touch; the others are kept.
 */
function trackAmmoAppend(prev: Map<number, AmmoTracking>, doc: ReplayDocumentReady, from: number): Map<number, AmmoTracking> {
  const tracked = new Map(prev)
  const copied = new Set<number>()
  for (let i = from; i < doc.ammoReads.length; i++) {
    const read = doc.ammoReads[i]
    const key = ammoKey(read.slot, read.w)
    let tracking = tracked.get(key)
    if (!copied.has(key)) {
      copied.add(key)
      tracking = tracking
        ? { ms: tracking.ms.slice(), t: tracking.t.slice(), mag: tracking.mag.slice(), res: tracking.res.slice(), gauge: tracking.gauge.slice(), readMag: tracking.readMag.slice(), readRes: tracking.readRes.slice(), readGauge: tracking.readGauge.slice() }
        : { ms: [], t: [], mag: [], res: [], gauge: [], readMag: [], readRes: [], readGauge: [] }
      tracked.set(key, tracking)
    }
    const t = tracking!
    const last = t.ms.length - 1
    t.ms.push(read.ms)
    t.t.push(read.t)
    t.mag.push(read.mag ?? t.mag[last])
    t.res.push(read.res ?? t.res[last])
    t.gauge.push(read.gauge ?? t.gauge[last])
    t.readMag.push(read.mag)
    t.readRes.push(read.res)
    t.readGauge.push(read.gauge)
  }
  return tracked
}

/**
 * ammoAt: the last read of the slot at instant `ms`, null before the first. With `sinceFrame`, only
 * the reads dated at or after that frame count, and a field none of them says stays out: the reads
 * before it describe another weapon (`changesInto`).
 */
export function ammoAt(tracking: AmmoTracking | undefined, ms: number, sinceFrame = -Infinity): { mag?: number; res?: number; gauge?: number } | null {
  if (!tracking) return null
  let start = 0
  let end = tracking.ms.length
  while (start < end) {
    const mid = (start + end) >> 1
    if (tracking.ms[mid] <= ms) start = mid + 1
    else end = mid
  }
  if (!start) return null
  const i = start - 1
  if (tracking.t[i] < sinceFrame) return null
  if (sinceFrame === -Infinity || tracking.t[0] >= sinceFrame) return { mag: tracking.mag[i], res: tracking.res[i], gauge: tracking.gauge[i] }
  // Carry forward again, from the first read since the change only.
  let mag: number | undefined
  let res: number | undefined
  let gauge: number | undefined
  for (let j = i; j >= 0 && tracking.t[j] >= sinceFrame && (mag == null || res == null || gauge == null); j--) {
    mag ??= tracking.readMag[j]
    res ??= tracking.readRes[j]
    gauge ??= tracking.readGauge[j]
  }
  return { mag, res, gauge }
}

/** lastAt: the index of the last of the sorted `times` at or before `now`, -1 before the first. */
function lastAt(times: readonly number[], now: number): number {
  let start = 0
  let end = times.length
  while (start < end) {
    const mid = Math.floor((start + end) / 2)
    if (times[mid] <= now) start = mid + 1
    else end = mid
  }
  return start - 1
}

function lastMark(times: readonly number[], now: number, duration: number): number {
  const i = lastAt(times, now)
  return i >= 0 ? impactMark(now - times[i], duration) : 0
}

/**
 * hitTickAt: the reticle's hit tick at `now` (the last hit the player landed, its age and kind) while
 * it lives (`HIT_TICK_PERSIST_MS`, the hit tick list's single item); null otherwise.
 */
export function hitTickAt(ticks: HitTicks | undefined, now: number): { ageMs: number; kind: HitTickKind } | null {
  if (!ticks) return null
  const i = lastAt(ticks.ms, now)
  if (i < 0 || now - ticks.ms[i] >= HIT_TICK_PERSIST_MS) return null
  return { ageMs: now - ticks.ms[i], kind: ticks.friendly[i] ? 'friendly' : ticks.headshot?.[i] ? 'headshot' : 'other' }
}

/** killMarkAt: the reticle's kill marker at `now` (the player's last kill, its age) while it plays (`KILL_MARKER_MS`). */
export function killMarkAt(kills: readonly number[], now: number): { ageMs: number } | null {
  const i = lastAt(kills, now)
  return i >= 0 && now - kills[i] < KILL_MARKER_MS ? { ageMs: now - kills[i] } : null
}

/**
 * heldAmmo: the weapon in hand of life `life` at `frame`, and its ammo as the HUD shows it (the
 * magazine `mag`, the reserve `res`), with the inventory keyframe and instant it was read from.
 */
function heldAmmo(source: ReturnType<typeof prepareHud>, life: ReplayTrackReady, at: number) {
  const { doc } = source
  // The held state of the whole frame the playhead is in, the 3D view's (`stateFrame`).
  const frame = stateFrame(at)
  const slot = life.slot
  const inventory = inventoryAt(doc, slot, frame)
  const now = frameToMs(frame, doc)
  const held = weaponInHand(doc, slot, frame)
  const inHand = held?.weaponSlot
  // A read of the emplacement dated before the latest weapon change into it (a pickup included), or
  // an upcoming keyframe dated after the next one, counts another weapon's ammo: never shown. Blank
  // is better than the replaced weapon's count (1a521d10 slot 518: a VK78 picked into emplacement 0
  // at frame 757 showed the replaced rifle's 36 | 108 until the next keyframe).
  const into = inHand != null ? changesInto(doc, slot, inHand, frame) : null
  const keyframeValid = inventory != null && into != null && inventory.state.t >= into.last && inventory.state.t < into.next
  const keyframe = inHand != null && keyframeValid ? inventory?.state.am?.[inHand] : undefined
  // The `ammoReads` axis tracks the magazine per shot; the inventory keyframe stands in without it.
  const fine = inHand != null ? ammoAt(source.ammo.get(ammoKey(slot, inHand)), now, into?.last) : null
  // While nothing has moved a field of the birth weapon (a fresh spawn that has not fired yet; a
  // refill tops up the reserve and keeps the magazine), the weapon's spawn ammo as the film measures
  // it (`spawnAmmo`): past information, so it outranks an upcoming keyframe, and it fills the field
  // a read leaves out (a refill's read carries the reserve only).
  // Likewise a weapon picked up since (`pickupAmmo`): the ammo the pickup gave it, while unmoved,
  // until a keyframe of its own reads it.
  const spawn = !held || (inventory && inventory.age >= 0 && keyframeValid) ? null
    : into && into.last > -Infinity ? pickupAmmoAt(source.pickupAmmo, slot, into.last, frame, held)
    : !(inventory && inventory.age >= 0) ? spawnAmmoAt(source.spawnAmmo, life, frame, held) : null
  const counted = fine
    ? { ...keyframe, mag: fine.mag ?? spawn?.mag ?? keyframe?.mag, res: fine.res ?? spawn?.res ?? keyframe?.res, gauge: fine.gauge ?? keyframe?.gauge }
    : spawn ? { ...keyframe, mag: spawn.mag ?? keyframe?.mag, res: spawn.res ?? keyframe?.res } : keyframe
  // Battery or magazine: the weapon's tag decides (`isBatteryWeapon`); the film's rule only for a weapon it does not name.
  const battery = held ? isBatteryWeapon(doc, held.id, (id) => source.gaugeWeapons.has(weaponFamilyKey(id))) : false
  return { inventory, now, held, ammo: batteryAmmo(counted, battery) }
}

/**
 * batteryAmmo: a battery weapon's ammo as the HUD shows it, its remaining battery in percent
 * (`pct`, from the film's consumed gauge) in place of the magazine and reserve (the film's `res: 0`
 * on a battery slot is no count the game shows). A battery weapon the film has written no gauge
 * for since it came into the hand is full: 100, with no magazine count (the film's 0 there is no
 * count). Any other weapon is returned unchanged: a stray gauge on a magazine weapon never turns its
 * count into a percent, and its last round reads 0. `battery` is `isBatteryWeapon` (the weap tag).
 */
export function batteryAmmo(ammo: HudAmmo | undefined, battery: boolean): HudAmmo | undefined {
  const gauge = ammo?.gauge
  if (!battery) return ammo
  // A battery weapon's magazine of 0 is no count (the game stores 0 there): without a gauge it is full.
  if (ammo?.mag != null && ammo.mag > 0 && gauge == null) return ammo
  return { gauge, pct: batteryPercent(gauge ?? 0) }
}

/** The HUD's ammo of the weapon in hand: a magazine count (`mag`, `res`) or a battery percent (`pct`). */
export interface HudAmmo {
  mag?: number
  res?: number
  gauge?: number
  pct?: number
}

/**
 * magazineInHand: the rounds in the magazine of the followed player's weapon in hand at `frame`, the
 * number the HUD shows (`readHud`'s `ammo.mag`); null while they are dead or the film does not say.
 * The first-person rig's ammo counter shows it (`ammoCounter3d`).
 */
export function magazineInHand(source: ReturnType<typeof prepareHud>, frame: number): number | null {
  const { player, presence } = source
  if (!player) return null
  const state = playerStateAt(player, frame, presence)
  if (!state.alive || !state.life) return null
  return heldAmmo(source, state.life, frame).ammo?.mag ?? null
}

export function readHud(source: ReturnType<typeof prepareHud>, frame: number, locale: ReplayLocale) {
  const { doc, player, presence } = source
  if (!player) return null
  const state = playerStateAt(player, frame, presence)
  if (!state.alive || !state.life) return null
  const slot = state.life.slot
  // The held state (weapon, ammo, grenades, equipment, prompt) is the whole frame's, the 3D view's
  // (`stateFrame`); the fades and markers (`now`) keep the fractional playhead.
  const f = stateFrame(frame)
  const now = frameToMs(frame, doc)
  const { inventory, held, ammo } = heldAmmo(source, state.life, f)
  const weapon = held
  const label = weapon ? doc.weaponLabels?.[weapon.id] : undefined
  const box = grenadeBoxAt(doc, slot, f, inventory)
  const grenade = grenadeHudFrom(box, doc.grenadeLabels, locale)
  // The other emplacement of the in-hand weapon: the small dimmed icon of the upper row.
  const awayWeapon = weaponAway(doc, slot, f)
  const away = awayWeapon ? { id: awayWeapon.id, label: doc.weaponLabels?.[awayWeapon.id], weaponSlot: awayWeapon.weaponSlot } : null
  // The in-hand weapon's name tag, dated by the latest change within the life (a life's spawn
  // shows none): full opacity for the first NAME_TAG_HOLD_MS, then a linear fade.
  const changeFrame = handChangeAt(doc, slot, f)
  const tagOpacity = changeFrame != null && label ? nameTagOpacity(now - frameToMs(changeFrame, doc)) : null
  const nameTag = tagOpacity != null ? { text: (catalogText(label, locale) ?? '').toLocaleUpperCase(locale), opacity: tagOpacity } : null
  const hit = lastMark(source.impacts.get(slot) ?? [], now, 150)
  const elimination = lastMark(source.eliminations, now, 400)
  const hitTick = hitTickAt(source.hitTicks.get(slot), now)
  const killMark = killMarkAt(source.eliminations, now)
  const equipment = equipmentSlotAt(doc, slot, f)
  // The shield bar: smooth recharge, instant drops (`shieldHud`); null when the film carries no shield.
  const shieldState = state.shield ? shieldHudAt(shieldBar(source, state.life), frame) : null
  // Health (0..1) for the strip under the shield; null when the film records none.
  const health = state.health?.value ?? null
  // The pickup prompt (`pickupPrompt`): the weapon in reach the player does not carry yet, or
  // the equipment in reach of another family than the one in the slot.
  // A spent equipment (zero uses) still holds the slot: on Live Fire deb8c6b1 the player crossed
  // the Repulsor pad (frames 2512-2525, 0.33 u) holding a spent Translocator and did not take it,
  // then took it at once at 3030, the Translocator gone since 2698.
  const slotFamily = equipment ? doc.abilityLabels?.[String(equipment.rank)]?.family ?? null : null
  const reach = pickupPromptAt(doc, state.life, f, [weapon?.id, awayWeapon?.id], source.pads, slotFamily, source.flagId ?? null)
  const promptLabel = reach ? promptLabelOf(doc, reach) : undefined
  const prompt = reach && promptLabel ? { ...reach, label: promptLabel, name: (catalogText(promptLabel, locale) ?? '').toLocaleUpperCase(locale) } : null
  // The in-hand weapon's emplacement (the weapon corner's slot case, `cornerSlotOf`).
  const heldSlot = weapon?.weaponSlot
  return { shield: shieldState?.fraction ?? null, shieldState, health, damageArcs: damageArcsAt(doc, slot, frame), weaponId: weapon?.id, heldSlot, label, ammo, grenade, away, nameTag, equipment, prompt, hit, elimination, hitTick, killMark }
}

/**
 * promptLabelOf: the label a pickup prompt names. A weapon's is its `weaponLabels` entry; an
 * equipment's, its `abilityLabels` name without the icon: the game's equipment prompt (screen
 * 29ba554a) is the single line "(X) PICK UP REPULSOR" (hud-pickup-prompt.md, video cross-check).
 * The CTF flag's is its label when the document has one, else the game's own name for the flag
 * `weap` 2a392328: its UI display name StringID 0dec588c reads "Flag" (`libtool text`); the
 * document labels weapons only, so the flag has none (match 491c8ccc). Its icon is the flag weap's
 * own contour icon from the built set (`damageTypeGlyph.promptIconOf`, contour index 26).
 */
const FLAG_PROMPT_LABEL = { key: 'flag', en: 'Flag', fr: 'Flag' }

function promptLabelOf(doc: ReplayDocumentReady, reach: PickupPrompt): NonNullable<ReplayDocumentReady['weaponLabels']>[string] | undefined {
  if (reach.kind === 'weapon') return doc.weaponLabels?.[reach.weaponId]
  if (reach.kind === 'flag') return doc.weaponLabels?.[reach.weaponId] ?? FLAG_PROMPT_LABEL
  const label = Object.values(doc.abilityLabels ?? {}).find((l) => l?.family === reach.weaponId)
  return label ? { en: label.en, fr: label.fr, key: reach.weaponId } : undefined
}

/**
 * The in-hand weapon's name tag, under the in-hand row: the game shows it right after a swap and
 * fades it out. Pure in the frame (a seek to 1 s after a swap shows it half faded, as the game
 * would at that moment).
 */
/** The full-opacity hold, from the frame of the change. */
export const NAME_TAG_HOLD_MS = 500
/** The total life, from the frame of the change; the fade is linear over the rest. */
export const NAME_TAG_TOTAL_MS = 2000
/**
 * The tag's size, in ems of the HUD font (live `HUD_STYLE`, export `size`): text size, then the
 * vertical and horizontal padding in ems of the tag's own text. Measured on the owner's reference
 * frame ("S7 SNIPER", 751 px tall): capitals 8 px (1.07% of the height), box 16 px (2.1%). At
 * 1080 px our HUD font is 38.7 px, so capitals of 1.07% need a 0.43 em text, and a 2.1% box
 * leaves 0.2 em of padding above and below. The horizontal padding is read off the same frame.
 */
export const NAME_TAG_EM = 0.43
export const NAME_TAG_PAD_Y = 0.2
export const NAME_TAG_PAD_X = 0.45

/**
 * The name tag as the weapon screen (`cusc` f79ae875) builds it: a horizontal stack (0x2ddf7299)
 * of a 32x32 chip (0xd782a7fa: the weapon's damage-type glyph, `bitm 0afb6816`, over a polygon at
 * opacity 0.85) and the name (0x48e88205: uppercase, tracking 150, opacity 0.8) on a black polygon
 * at opacity 0.4 (0xea4b2f01). Both polygons expand 5 units past their boxes, so the chip and the
 * plate touch and stand equally tall. CONFIRMED values: tracking (read as thousandths of an em),
 * text opacity, plate opacity, chip opacity, the glyph's share of the chip (32 of 42).
 * INFERRED, fitted to Jordan's 2026-11-30 capture (kinetic Bandit Evo): the chip's fill is the
 * damage color at half strength (the capture's chip reads #725d26 for #e4b318), and the text is
 * white tinted 20% toward it (the capture's letters read warm, about #b1a792).
 */
export const NAME_TAG = {
  tracking: 0.15,
  textOpacity: 0.8,
  plateOpacity: 0.4,
  chipOpacity: 0.85,
  chipShade: 0.5,
  glyphShare: 32 / 42,
  textTint: 0.2,
} as const

/**
 * The ammo and weapon row's thin rules (owner's in-game capture, 2026-11-20): a rule above and below
 * the row, and an upright rule parting the magazine count from the reserve. Their opacity over the
 * scene was read by eye off that capture, not from the HUD's tags (the weapon slot screen f79ae875
 * draws them as additive bitmap quads and a vectorline, docs/TODO.md). The grenade and equipment
 * slots' frame is drawn from their screen (`slotBackdrop.ts`, #a41cfe10).
 */
export const HUD_RULE_ALPHA = 0.75

/**
 * The live HUD's font size (its em, which sizes the weapon corner, its slots, the name tag and the
 * pickup prompt): `clamp(min, base + perHeight * view height, max)` CSS pixels, where the view
 * height is the 3D view's own (the HUD root is a size container, `Replay3DView`). Not proportional
 * to the view: it stops growing at `max`, so a tall view draws the corner smaller for its height.
 */
export const HUD_EM = { min: 19, base: 7.7, perHeight: 0.0287, max: 39 } as const

/** The live HUD's `font-size` CSS (`ReplayHud3d`): `HUD_EM` on the view's height (cqh). */
export const HUD_EM_CSS = `clamp(${HUD_EM.min}px, calc(${HUD_EM.base}px + ${+(HUD_EM.perHeight * 100).toFixed(4)}cqh), ${HUD_EM.max}px)`

/** hudEmPx: the live HUD's em, in CSS pixels, for a 3D view `viewHeight` CSS pixels tall. */
export function hudEmPx(viewHeight: number): number {
  return Math.max(HUD_EM.min, Math.min(HUD_EM.max, HUD_EM.base + HUD_EM.perHeight * viewHeight))
}

/**
 * exportHudEm: the HUD's em in an exported frame `frameHeight` pixels tall, the same share of the
 * height as the live HUD's em takes in the 3D view it was exported from (`liveViewHeight`, CSS
 * pixels). Without a live view (none registered), the frame is taken as the view.
 */
export function exportHudEm(frameHeight: number, liveViewHeight?: number | null): number {
  const view = liveViewHeight && liveViewHeight > 0 ? liveViewHeight : frameHeight
  return (hudEmPx(view) * frameHeight) / view
}

/**
 * The weapon slot screen's icon box (`cusc` f79ae875 #71692ff2 @f3ade2, pivot_x 1): the same box,
 * holding the same quads at their bitmaps' own size (`prop_scale_to_bounds` 0), draws the in-hand
 * weapon at scale 0.8 and, in the slot's away state (@75380a, `isweaponslotactive` conv 1), the
 * away weapon at scale 0.48, `prop_offset_x` -300 Res4k units from the in-hand icon's place.
 * CONFIRMED (`libtool cui 869eb7e0`, the weapon cradle's rows a and b; SOLVED.md "HUD layout").
 */
export const WEAPON_SLOT_ICON = { activeScale: 0.8, awayScale: 0.48, awayOffsetX: 300 } as const

/**
 * Res4k HUD units per HUD em in the weapon corner, the one rule every data length of the corner is
 * converted by (`cornerEm`): the ability slot box (`cusc` bd9fbb75, 94 units tall at the slot's
 * scale 0.9) keeps the 1.06 em the corner was measured against: 79.8 units per em. INFERRED: the
 * HUD em (`HUD_EM`) is fitted, not data, and the slot widths once measured (1.67 + 1.8 em for
 * 250 units) gave 72. At a 1080 px view this draws one unit as 0.485 px, the game 0.5 (H / 2160).
 */
export const HUD_CORNER_UNITS_PER_EM = (94 * 0.9) / 1.06

/**
 * awayWeaponLayout: the away weapon's icon box and the distance from the corner's right edge (the
 * in-hand icon's right edge) to the away icon's right edge, both in ems, from the in-hand box
 * `weaponIcon`. The game draws the same art at 0.48 / 0.8 = 0.6 of the in-hand scale, so the box
 * is the in-hand box at 0.6 (same aspect: the art fits it on the same side as in hand), and its
 * right edge sits the slot's 300 units left (pivot_x 1: the scale keeps the right edge).
 */
export function awayWeaponLayout(weaponIcon: readonly [number, number]): { icon: [number, number]; right: number } {
  const k = WEAPON_SLOT_ICON.awayScale / WEAPON_SLOT_ICON.activeScale
  return { icon: [weaponIcon[0] * k, weaponIcon[1] * k], right: WEAPON_SLOT_ICON.awayOffsetX / HUD_CORNER_UNITS_PER_EM }
}

/** A served icon crop's pixel size: the PNG's natural size, the atlas image cropped at 1:1. */
export interface IconPx { w: number; h: number }

/**
 * weaponArtSize: the drawn size, in corner ems, of a weapon atlas icon whose served crop is `px`,
 * in the weapon slot's icon box at `scale` (`WEAPON_SLOT_ICON`). The slot's quads set
 * `prop_scale_to_bounds` 0, so each draws its bitmap at the bitmap's own size whatever width and
 * height it names (exe rule, `reticleScreens.ts` `quadContentSize`): one Res4k unit per texel of
 * the `bc17adf1` / `e39747c8` image (the two atlases' images share their size index by index, and
 * the served crop keeps the same texels), times the box's scale. A pistol image (140 x 110) is
 * therefore drawn far narrower than a rifle's (337 x 119). Null when the size is not known (not
 * loaded, or not an atlas icon): the caller fits the icon to its box instead.
 */
export function weaponArtSize(px: IconPx | null | undefined, scale: number): [number, number] | null {
  if (!px || !(px.w > 0) || !(px.h > 0)) return null
  return [(px.w * scale) / HUD_CORNER_UNITS_PER_EM, (px.h * scale) / HUD_CORNER_UNITS_PER_EM]
}

/** cornerEm: a length in Res4k HUD units, in weapon corner ems (`HUD_CORNER_UNITS_PER_EM`). */
export function cornerEm(units: number): number {
  return units / HUD_CORNER_UNITS_PER_EM
}

/**
 * The grenade and equipment slots, in Res4k units (CONFIRMED, `libtool cui 26dfe4da`): the
 * abilities row (#fa71effb, stacked right to left from its end, `gutterwidth` -20) holds the
 * grenade slot (template af8a25b4) and the equipment slot (0b461a5f), each the slot template
 * bd9fbb75 at scale 0.9 with its 150 x 94 box (@36f9e9); the icon quad is 75 x 75 in the grenade
 * slot and 90 x 90 in the equipment slot.
 */
export const ABILITY_SLOT = { box: [150, 94], scale: 0.9, gutter: -20, grenadeIcon: 75, equipmentIcon: 90 } as const

/** The in-hand weapon's icon box (`HUD_CORNER.weaponIcon`, explained there) and the away one from it. */
const IN_HAND_WEAPON_ICON = [3.6, 1.45] as const
const AWAY_WEAPON = awayWeaponLayout(IN_HAND_WEAPON_ICON)

/**
 * The weapon corner's proportions, in ems of the HUD's font size, shared by the live HUD
 * (`ReplayHud3d`) and the export painter (`exportHud`). Measured in pixels off the owner's in-game
 * capture (2026-11-20, a custom game on a bot training map), scaled so the grenade and equipment
 * slots keep the height they had (1.06 em); the game's ratios to that slot height are in the
 * comments. Icon sizes are boxes: our silhouettes keep their own aspect inside them.
 */
export const HUD_CORNER = {
  /** The magazine count: its digits are 0.49 of the slot height, in the medium weight. */
  magEm: 0.7,
  magWeight: 500,
  /** The reserve and the slots' counts: their digits are 0.29 of the slot height. */
  reserveEm: 0.42,
  countEm: 0.42,
  /**
   * The slots (`ABILITY_SLOT`, CONFIRMED): both 150 x 94 at scale 0.9, 135 x 84.6 Res4k units, in
   * corner ems (`HUD_CORNER_UNITS_PER_EM`). They replace widths measured off the owner's captures of
   * 2026-11-21 (grenade 1.67, equipment 1.8 em); the height stays 1.06 em by the units rule.
   */
  slotHeight: cornerEm(ABILITY_SLOT.box[1] * ABILITY_SLOT.scale),
  grenadeSlotWidth: cornerEm(ABILITY_SLOT.box[0] * ABILITY_SLOT.scale),
  equipmentSlotWidth: cornerEm(ABILITY_SLOT.box[0] * ABILITY_SLOT.scale),
  /** The abilities row's gutter (-20 units): each slot overlaps the next by 20 units (0.25 em). */
  slotGutter: cornerEm(ABILITY_SLOT.gutter),
  // Each slot's backdrop and frame are drawn from the slot screen's own data (`slotBackdrop.ts`: the
  // fill, the frame, the dark center and the bottom light of `cusc` af8a25b4 over bd9fbb75), in
  // linear light; the strengths measured on a capture (black 0.2, ink 0.2 at the bottom, the rules
  // at 0.75 with the top at 7% and the bottom at 20% of it) are gone with it.
  /**
   * The grenade slot's alt sprite (the game's solid silhouette, `<Name>-alt.png`, from bitm
   * baf9c258, internal/weaponicons/hud.go), drawn under the line art. CONFIRMED (`libtool cui
   * af8a25b4`): quad #d6043e15, bitmap altspritebitmap #3cfa08e7, frame spriteframeindex #1358e45c,
   * opacity 0.4, `prop_tint_color` argb(1, 0.639, 0.639, 0.639) multiplying the slot's ink. The
   * tint multiplies the packed 8-bit color, which the screen shows as is (`cuiInk`), so it is CSS
   * `brightness(0.639)` on the ink (or the ink's channels times 0.639 on a canvas).
   */
  slotAlt: { opacity: 0.4, tint: 0.639 },
  /**
   * The slot icons, as square boxes: the HUD bitmaps are 96x96 with the glyph inside its own
   * margins, and the game draws the whole bitmap square, fitted (`prop_scale_to_bounds` 1,
   * preserve aspect) to the slot's icon quad: 75 x 75 for the grenade (bd9fbb75 #e6a7160c) and
   * 90 x 90 for the equipment (0b461a5f #746711ed), at the slot's 0.9 (`ABILITY_SLOT`, CONFIRMED).
   * They replace sizes measured off the owner's capture of 2026-11-21 (0.8 and 0.86 em; the capture
   * read Shroud Screen 0.81 slot heights wide, the data's box is 0.96: its glyph has margins).
   */
  grenadeIcon: [cornerEm(ABILITY_SLOT.grenadeIcon * ABILITY_SLOT.scale), cornerEm(ABILITY_SLOT.grenadeIcon * ABILITY_SLOT.scale)],
  equipmentIcon: [cornerEm(ABILITY_SLOT.equipmentIcon * ABILITY_SLOT.scale), cornerEm(ABILITY_SLOT.equipmentIcon * ABILITY_SLOT.scale)],
  /** The slots' counts sit above the slot's middle: their center 0.18 slot heights higher (same capture). */
  countLift: 0.19,
  /**
   * The away weapon (`awayWeaponLayout`): an atlas icon at its own size (`weaponArtSize`, scale
   * 0.48); the box below only fits an icon whose size is not known yet. The in-hand box at 0.6, its right edge 300 Res4k units
   * (3.76 em) left of the corner's right edge. It replaces a box measured off a capture (2.4 by
   * 0.55 em, 0.65 em left of the grenade slot), which drew a rifle at about 0.45 of the in-hand
   * icon's width instead of the game's 0.6, and further left.
   */
  awayIcon: AWAY_WEAPON.icon,
  awayRight: AWAY_WEAPON.right,
  /**
   * The in-hand weapon, 0.58 slot heights right of the reserve. The game fits it to a fixed WIDTH,
   * 3.4 slot heights, whatever its height: a thin rifle stood 0.86 slot heights tall (2026-11-20
   * capture), a stockier weapon 1.08 (Jordan's 2026-11-29 capture, 3.33 wide). So the box is
   * tall enough that the width always binds; with the old 0.95 em height a stocky weapon was
   * fitted by its height and drawn about 18% shorter than the game's. The extra height overhangs
   * the row (`weaponIconOverhang`, negative margins) so the rules above and below do not move.
   * The icon now fills the box's width, so the live HUD leaves the whole `weaponGap` before it,
   * as the export does (it took 0.3 em off for the slack of a height-fitted icon).
   * Since 2026-12-09 the box only holds the row's place (the ammo sits left of it) and fits an
   * icon whose size is not known yet: an atlas icon draws at its own size (`weaponArtSize`, scale
   * 0.8), right-aligned in the box and centered on the row, overflowing it when wider (a launcher).
   */
  weaponIcon: IN_HAND_WEAPON_ICON,
  weaponIconOverhang: 0.25,
  weaponGap: 0.6,
} as const

/**
 * The weapon corner's box in the live HUD (`ReplayHud3d`), shared with the export's painter: a
 * column whose bottom right corner is `right` of the view's width and `bottom` of its height from
 * the view's edges, its rows `rowGap` em apart. The ammo row is padded `ammoPadY` em above and below
 * and `ammoPadLeft` em on the left, its items `ammoGap` em apart, between two rules `ruleEm` em
 * thick (at least 1 CSS px); the mag | reserve divider stops `dividerInset` em short of the row's
 * content at each end. The name tag hangs `nameTagGap` of its own em under the column.
 */
export const HUD_CORNER_BOX = { right: 0.03, bottom: 0.06, rowGap: 0.35, ammoPadY: 0.35, ammoPadLeft: 0.5, ammoGap: 0.3, dividerInset: 0.15, ruleEm: 0.05, nameTagGap: 0.35 } as const

/**
 * hudCornerRows: the weapon corner's rows in a view `viewHeight` pixels tall, the HUD's em `em`
 * pixels and a CSS pixel `cssPx` pixels (the rules' 1 px floor), as the live HUD's flex column lays
 * them out from its bottom edge: the ammo row's content is its tallest item (the magazine count,
 * the reserve, the in-hand icon less its overhang), then its padding and rules, then the gap and
 * the slot row. Returns y positions (rule centers, row centers) and the rule's thickness.
 */
export function hudCornerRows(viewHeight: number, em: number, cssPx: number, items: { mag: boolean; reserve: boolean; weapon: boolean }) {
  const b = HUD_CORNER_BOX
  const rule = Math.max(cssPx, b.ruleEm * em)
  const bottom = viewHeight * (1 - b.bottom)
  const content = Math.max(items.mag ? HUD_CORNER.magEm : 0, items.reserve ? HUD_CORNER.reserveEm : 0, items.weapon ? HUD_CORNER.weaponIcon[1] - 2 * HUD_CORNER.weaponIconOverhang : 0) * em
  const ammoTop = bottom - 2 * rule - 2 * b.ammoPadY * em - content
  return {
    rule,
    bottom,
    lowerRule: bottom - rule / 2,
    ammoCenter: bottom - rule - b.ammoPadY * em - content / 2,
    upperRule: ammoTop + rule / 2,
    dividerHalf: Math.max(0, content / 2 - b.dividerInset * em),
    slotCenter: ammoTop - b.rowGap * em - (HUD_CORNER.slotHeight * em) / 2,
  }
}

/**
 * The kill feed's top edge, as a share of the view height. The feed hangs from there and grows
 * down, newest row last: the kill feed screen (`cusc` 49050c80, `eventfeeddc`) aligns its list to
 * the top (vertical alignment -1), and on the owner's two reference frames (751 and 753 px tall)
 * the first row starts at 52.4% with 5 rows and with 4, the newest row (the one beside the
 * "Killed" popup) at the bottom. Measured, not read from the parent HUD screen.
 */
export const KILL_FEED_TOP_SHARE = 0.524

/**
 * The kill feed's rows, in ems of the feed's text (`GAME_TEXT.killFeed`), shared by the live feed
 * (`ReplayHudFeed3d`: a flex column at `left` of the view's width, rows `rowGap` apart, each row
 * padded `padY` by `padX` with its items `itemGap` apart) and the export's painter (`exportHud`).
 */
export const KILL_FEED_ROW = { left: 0.03, lineHeight: 1.2, rowGap: 0.2, padX: 0.5, padY: 0.1, itemGap: 0.4, weaponIcon: [2.4, 1.2], pingGlyph: 1 } as const

/** killFeedRowHeight: a feed row's height in pixels for text `fontPx` tall (its padding and tallest item). */
export function killFeedRowHeight(fontPx: number): number {
  const r = KILL_FEED_ROW
  return (2 * r.padY + Math.max(r.lineHeight, r.weaponIcon[1], r.pingGlyph)) * fontPx
}

/** killFeedRowTop: the top of row `index` (0 = oldest shown) in a view `viewHeight` pixels tall. */
export function killFeedRowTop(viewHeight: number, fontPx: number, index: number): number {
  return viewHeight * KILL_FEED_TOP_SHARE + index * (killFeedRowHeight(fontPx) + KILL_FEED_ROW.rowGap * fontPx)
}

/** nameTagOpacity: the tag's opacity `ageMs` after the change; null before it and once faded. */
export function nameTagOpacity(ageMs: number): number | null {
  if (ageMs < 0 || ageMs >= NAME_TAG_TOTAL_MS) return null
  return ageMs <= NAME_TAG_HOLD_MS ? 1 : 1 - (ageMs - NAME_TAG_HOLD_MS) / (NAME_TAG_TOTAL_MS - NAME_TAG_HOLD_MS)
}

/**
 * The single grenade box of the HUD's upper row: the game draws ONE grenade type at a time
 * (the selected one). When the selection is indeterminate (several types carried, no selector
 * read in the life), the box shows frag (rank 0) with its count, or the lowest carried rank when
 * no frag is carried (owner's call, 2026-11-19: a plain grenade box blends in during those rare
 * moments, where generic text stood out). A null box (counters not read, or nothing carried)
 * keeps the rank-0 counter at 0, and a count of 0 is drawn as the game draws it: an empty slot.
 */
export interface HudGrenade {
  rank: number
  name: string
  count: number
  /**
   * The slot markers under the grenade box (`GRENADE_MARKER`): one per grenade type carried, in
   * rank order, the shown type's marker `selected` (bright), the others dim.
   */
  markers: GrenadeMarker[]
}

/** One slot marker under the grenade box. */
export interface GrenadeMarker { rank: number; selected: boolean }

/**
 * grenadeMarkersFrom: the slot markers for the counters `counts` with `shown` the rank the box
 * draws. INFERRED: the marker list's item source (bd9fbb75 #3cae036e @d2ecc0, `prop_item_source`
 * from the slot's #c29ca41e, at most 4 items, one per grenade type) lists the types carried; the
 * game's frames show one marker with frags alone and two once plasmas are picked up. The item's
 * selected state (#68fcfe62) is read as the type the box shows (from the film's selector `gs`,
 * else `grenadeHudFrom`'s choice when the selection is indeterminate).
 */
export function grenadeMarkersFrom(counts: readonly number[], shown: number): GrenadeMarker[] {
  const out: GrenadeMarker[] = []
  counts.forEach((c, rank) => { if (c > 0) out.push({ rank, selected: rank === shown }) })
  return out
}

/**
 * The grenade slot markers' look, in the slot's own Res4k units (before the slot's 0.9), CONFIRMED
 * from bd9fbb75 (`libtool cui 26dfe4da`): the list @d2ecc0 sits at the bottom of the slot's
 * content (v-align 1, height 5, `prop_margin_bottom` -15), centered under the 150 x 94 box; each
 * item @badfb6 is 30 x 5 with a 30 x 4 white rounded bar #83a45267 (roundness 2, stroke 2) at its
 * top over a black outline #6e2476d8 (stroke 6, opacity 0.55, no fill). The item's selected state
 * @ab15a3 takes the bar to opacity 1.5, tint white; the other state @7b86fd to opacity 0.5, tint
 * 0.631 grey (333 ms). The slot's tint (#835c0245 hud_wires) multiplies both. `top` is the bar's
 * top below the box's bottom edge (94 + 15 - 5 - 94 = 10). The bar and its outline set no
 * xpandtobounds (the medal feed's #7580073d sets it 1 and is a rectangle filling its box), so each
 * is the four-sided polygon at base angle 45 inscribed in its 30 x 4 box: vertices at 45, 135, 225
 * and 315 degrees on the box's ellipse, a bar shape (1 / sqrt 2) of the box each way, 21.2 x 2.8,
 * leaving 8.8 units between two items. INFERRED: the inscribed rule (it matches Jordan's frame 181:
 * two bars about 23 units long with a gap), the items' pitch (the list's spacing is not read; taken
 * as the item width) and the outline drawn outside the bar.
 */
export const GRENADE_MARKER = { width: 30, height: 4, shape: Math.SQRT1_2, pitch: 30, top: 10, outline: 3, outlineOpacity: 0.55, selected: { opacity: 1, tint: 1 }, other: { opacity: 0.5, tint: 0.631 } } as const

/** grenadeHudFrom: the one grenade box the game draws, from the box's counters and selector
 * (`selectedGrenadeFrom`). */
export function grenadeHudFrom(box: GrenadeBox | null, labels: CatalogLabel[] | undefined, locale: ReplayLocale): HudGrenade {
  const generic = REPLAY_TEXT[locale].soundCategory.grenade
  if (!box) return { rank: 0, name: catalogText(labels?.[0], locale) ?? generic, count: 0, markers: [] }
  const sel = selectedGrenadeFrom(box.g, box.gs)
  if (sel === 'indeterminate') {
    const rank = (box.g[0] ?? 0) > 0 ? 0 : box.g.findIndex((c) => c > 0)
    return { rank, name: catalogText(labels?.[rank], locale) ?? `rank ${rank}`, count: box.g[rank], markers: grenadeMarkersFrom(box.g, rank) }
  }
  const rank = sel ? sel.rank : 0
  return { rank, name: catalogText(labels?.[rank], locale) ?? (sel ? `rank ${rank}` : generic), count: sel ? box.g[rank] : box.g[0] ?? 0, markers: grenadeMarkersFrom(box.g, rank) }
}

/** Life window of an elimination of the followed player in the 3D HUD popup, in seconds. */
export const KILL_POPUP_SECONDS = 4

/** The linear drift of the opacity starts at the last second of the window. */
const KILL_POPUP_FADE_MS = 1000

/** An elimination of the followed player waiting to be displayed, with its own opacity. */
export interface KillPopup {
  /** The kill (victim and medals, in feed order). */
  kill: ReplayKill
  /** 1 during the window, then a linear drop to 0 over its last second. */
  opacity: number
  /** Milliseconds since the kill: drives the "Killed" line's band (`medalFeed.killBandAt`). */
  ageMs: number
  /** The victim's side as the viewer colors it (`allegiance.ofXuid`): his name takes that team color. */
  victimAlly: boolean | null
}

/**
 * readKillPopups: the eliminations of the followed player to display beside the reticle — those
 * that happened at the latest by the current frame, within the KILL_POPUP_SECONDS window, the most
 * recent first, two at most. Pure function of the frame: a rewind replays
 * exactly what playback showed, and nothing is shown before its instant.
 */
export function readKillPopups(source: ReturnType<typeof prepareHud>, frame: number): KillPopup[] {
  const ms = frameToMs(frame, source.doc)
  const window = KILL_POPUP_SECONDS * 1000
  return source.feed
    .filter((k) => k.xuid === source.xuid && k.replayMs <= ms && ms - k.replayMs < window)
    .sort((a, b) => b.replayMs - a.replayMs)
    .slice(0, 2)
    .map((kill) => {
      const age = ms - kill.replayMs
      const fadeStart = window - KILL_POPUP_FADE_MS
      return { kill, opacity: age >= fadeStart ? 1 - (age - fadeStart) / KILL_POPUP_FADE_MS : 1, ageMs: age, victimAlly: source.allegiance.ofXuid(kill.victimXuid) }
    })
}

/**
 * How long the personal feed's score stays after its last award: the HUD globals' "medal score
 * message lifetime", 3 s (`uihg` 0000397e, docs/design/hud-parity.md).
 */
export const COMBO_SCORE_MS = 3000

/** The personal feed's running score at a frame (the number the game draws over the medal rows). */
export interface ComboScore {
  /** The points the awards of the running combo add up to (the film's own increments). */
  total: number
  /** 1, then a linear drop to 0 over the window's last second (the kill popup's fade). */
  opacity: number
}

/**
 * comboScoreAt: the score the game's personal feed shows at `ms` (cusc c3e4d873: a text bound to
 * the feed's `totalscore`, visible while it is not 0). The points are the film's: the followed
 * player's personal score series (`scoreTimeline.players[].score.total`, a step per award, e.g.
 * +100 a kill, +50 an assist, +25 a hill tick on King of the Hill), each step dated to its frame.
 *
 * INFERRED, the combo rule: an award less than COMBO_SCORE_MS after the previous one joins its
 * combo and the total sums them; the number goes COMBO_SCORE_MS after the last award. The film
 * dates the awards and their values; how the game groups them is not read (the feed's data
 * context is runtime).
 */
export function comboScoreAt(points: readonly { t: number; v: number }[], ms: number, msOf: (frame: number) => number): ComboScore | null {
  let last = -1
  for (let i = 0; i < points.length && msOf(points[i].t) <= ms; i++) last = i
  if (last < 0) return null
  const lastMs = msOf(points[last].t)
  const age = ms - lastMs
  if (age >= COMBO_SCORE_MS) return null
  let first = last
  while (first > 0 && msOf(points[first].t) - msOf(points[first - 1].t) < COMBO_SCORE_MS) first--
  const before = first > 0 ? points[first - 1].v : 0
  const total = points[last].v - before
  if (total === 0) return null
  const fadeStart = COMBO_SCORE_MS - KILL_POPUP_FADE_MS
  return { total, opacity: age >= fadeStart ? 1 - (age - fadeStart) / KILL_POPUP_FADE_MS : 1 }
}

/** readComboScore: the followed player's personal-feed score at the frame, null when none shows. */
export function readComboScore(source: ReturnType<typeof prepareHud>, frame: number): ComboScore | null {
  const points = playerScoreFor(source.score, source.xuid)?.score.total
  if (!points || points.length === 0) return null
  return comboScoreAt(points, frameToMs(frame, source.doc), (f) => frameToMs(f, source.doc))
}

/** The feed is bounded by the instant of the film, independently of the direction of playback. */
export function readKillFeed(source: ReturnType<typeof prepareHud>, frame: number) {
  const ms = frameToMs(frame, source.doc)
  let start = 0
  let end = source.feed.length
  while (start < end) {
    const mid = (start + end) >> 1
    if (source.feed[mid].replayMs <= ms) start = mid + 1
    else end = mid
  }
  return source.feed.slice(Math.max(0, start - 4), start)
    .filter((k) => ms - k.replayMs < 6000)
    .map((kill) => ({ kill, opacity: Math.min(1, (6000 - (ms - kill.replayMs)) / 1000),
      involved: kill.xuid === source.xuid || kill.victimXuid === source.xuid,
      // A kill by the followed player: the feed highlights it with his team color.
      mine: kill.xuid === source.xuid,
      killer: source.allegiance.ofXuid(kill.xuid), victim: source.allegiance.ofXuid(kill.victimXuid) }))
}

/**
 * The reading of the 3D HUD score banner: the watched player's team (`ally`), the other one, and
 * which of them sits on the left. `leftTeam` comes from the rule that picks the team colors
 * (`leftTeamOf`, `settings/teamColorRule.ts`), whoever is watched:
 *
 * - Friend and enemy colors (the user's own match): the user's own team. CONFIRMED for live play:
 *   the game's score bar screen (cusc 7342a592) binds its left bar to the property `LocalTeam` and
 *   its right bar to `OpposingTeam01`, and live first-person footage shows Cobra (team 1) on the
 *   left for a Cobra player.
 * - Observer colors (someone else's match): the lower team id (Eagle), the order seen in the game's
 *   Theater.
 *
 * Null (no team colors published): the watched player's team.
 */
export function readScoreHud(source: ReturnType<typeof prepareHud>, frame: number, leftTeam: number | null): (ScoreBannerReading & { allyOnLeft: boolean }) | null {
  const reading = readScoreBanner(source.score, source.allegiance, frame, source.doc.roundClock)
  if (!reading) return null
  return { ...reading, allyOnLeft: leftTeam === null || reading.ally.teamId === leftTeam }
}
