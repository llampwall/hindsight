// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scopeLogic.ts — THE ZOOM OF THE FIRST-PERSON VIEW, a pure function of the frame.
 *
 * The film carries the scope level on the track points (`Point.s`: 0 or absent = at the
 * hip, 1, 2). This level is read with THE SAME AGE RULE as the 2D aim cone (`heldReading`
 * of `replayLogic`: a level whose age exceeds that of the aim snap, or the hold window,
 * belongs to another aim and is refused).
 *
 * THE SMOOTHED RATIO (0..1) is a pure function of the frame: it is deduced from the frame where the
 * level changed (arrival of a point or expiration of its window), never from hidden state —
 * going back in the timeline therefore returns exactly the same frame as playing forward.
 */
import {
  heldReading,
  isAliveAt,
  lastIndexAt,
  msToFrames,
} from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { REPLAY_TIMING_MS } from '../hooks/useReplayTiming'

/**
 * The family (first eight hex digits, lowercase) of a `weaponLabels` key, whatever its
 * spelling: the cooked artifacts write the keys `0x%08X` (uppercase, prefixed), the model
 * key is written lowercase without the prefix — both writings denote the same family.
 */
function familyKeyOf(id: string): string {
  const hex = id.startsWith('0x') || id.startsWith('0X') ? id.slice(2) : id
  return /^[0-9a-fA-F]{8,}$/.test(hex) ? hex.slice(0, 8).toLowerCase() : id
}

/** The label key of the weapon whose model key is `modelKey` (first eight digits of the identifier). */
export function labelKeyOf(doc: ReplayDocumentReady, modelKey: string): string | null {
  const id = Object.keys(doc.weaponLabels ?? {}).find((id) => familyKeyOf(id) === modelKey.toLowerCase())
  return id ? (doc.weaponLabels?.[id]?.key ?? null) : null
}

/**
 * zoomAt gives the zoom of the followed player at the frame `frame`: its level, the smoothed ratio
 * (0..1) and the effective magnification (1 = no zoom). Outside life: no zoom. What the zoom does
 * to the first-person weapon is its sight's (`ScopeTiming`): `weaponHiddenAt`, `weaponFovScaleAt`.
 */
export interface Zoom3d {
  /** The scope level (0, 1 or 2). */
  level: number
  /**
   * The level the overlay draws: `level` while zoomed, and while the zoom fades out (level 0,
   * `amount` > 0) the level it left, so a 10x scope does not flash its 5x face on the way out.
   * 0 when nothing is shown.
   */
  shownLevel: number
  /** The smoothed ratio, 0..1: pure function of the frame (cf. file header). */
  amount: number
  /** The effective magnification of the field of view: 1 + (magnification of the level − 1) × ratio. */
  mag: number
  /**
   * The shown level's own magnification (the sight's value for it; 1 with none shown), what the sight
   * screen's MAG text binds (`weaponsightdc.magnificationlevel`): the game's Commando reads 2.0x where
   * the transition-weighted `mag` read 1.7x. INFERRED from the property's name and that capture.
   */
  levelMag?: number
}

/**
 * A weapon's scope timing, from its sight (`west`, server weaponicons/sight.go): the zoom-in and
 * zoom-out times (`ads transition in / out time`) and each level's transition time from the level
 * before (`zoom/zoom[].zoom transition time`, index = level - 1; 0 = instant). Real time, ms.
 */
export interface ScopeTiming {
  inMs: number
  outMs: number
  levelMs: number[]
  /**
   * The sight's `hide weapon in ADS` flag (west `sight flags` bit 3): the first-person weapon leaves
   * the screen while aiming. Set on the S7, BR75, Commando, Bandit Evo, Shock and Stalker Rifles,
   * Skewer and Vestige Carbine; clear on the plain M392 Bandit and the smart links. Absent from an
   * index built before the field (schema < 78): nothing hides until the library rebuilds.
   */
  hideWeapon?: boolean
  /** The sight's `weapon fov scale` (0 or absent: unset, the weapon keeps its field). */
  fovScale?: number
}

/**
 * The zoom ratio past which a sight that hides the weapon has taken it off the screen. HAND VALUE,
 * BLOCKED: the sight says THAT the weapon hides (`hideWeapon`), not at which point of the zoom-in;
 * `ads state enabled fraction` (west 0x188: 0.3 on most of these sights, 0.2 on the Stalker) is a
 * candidate whose reader in the exe is not traced.
 */
export const WEAPON_HIDE_AMOUNT = 0.5

/** weaponHiddenAt: the first-person weapon is off the screen at zoom `zoom` (its sight hides it, past `WEAPON_HIDE_AMOUNT`). */
export function weaponHiddenAt(zoom: Zoom3d, timing?: ScopeTiming | null): boolean {
  return timing?.hideWeapon === true && zoom.amount > WEAPON_HIDE_AMOUNT
}

/**
 * weaponFovScaleAt: the factor on the first-person weapon's field at zoom `zoom`, from the sight's
 * `weapon fov scale` (0.72 on the smart links and both Bandits, 0.65 on the S7, BR75 and Commando,
 * 0.75 on the rocket launchers). The value is the sight's; INFERRED: it applies in proportion to the
 * zoom ratio (1 at the hip, the scale at full zoom) and multiplies the field's angle; the exe's
 * reader of west 0x160 is not traced. 1 when the sight sets none.
 */
export function weaponFovScaleAt(zoom: Zoom3d, timing?: ScopeTiming | null): number {
  const s = timing?.fovScale
  if (!s || s <= 0) return 1
  return 1 + (s - 1) * Math.max(0, Math.min(1, zoom.amount))
}

/**
 * The zoom-in/out time of a weapon whose index carries no sight timing. HAND VALUE (the duration
 * used before the sight was read), not game data: every zooming weapon of the installed game has a
 * sight, so this applies only while the index is loading or to a weapon whose sight could not be read.
 */
export const ZOOM_SMOOTHING_MS = 120

/** The search window of the last level change, in frames: well beyond the smoothing. */
const SEARCH_WINDOW_FRAMES = 300

/** The life of the followed player that covers the frame, null outside life (no point is read outside life). */
function coveringLife(doc: ReplayDocumentReady, xuid: string, frame: number) {
  return doc.tracks.find((track) => track.xuid === xuid && isAliveAt(track, frame)) ?? null
}

/**
 * levelAt reads the scope level of the points at the frame, with THE SHARED AGE RULE: one keeps
 * the last level transmitted, unless it dates earlier than the last aim snap (it
 * then belongs to an earlier aim) or it exceeds the hold window of the gaze.
 */
function levelAt(points: ReplayDocumentReady['tracks'][number]['points'], frame: number, hold: number): number {
  const aim = heldReading(points, frame, (p) => p.h, hold)
  if (aim === null) return 0
  const notch = heldReading(points, frame, (p) => p.s, hold)
  if (notch === null || notch.age > aim.age) return 0
  return notch.value > 0 ? Math.min(2, notch.value) : 0
}

/**
 * magOfLevel is the magnification of the level `level` from the weapon's index magnifications
 * (`mags`, index = level - 1): 1 at the hip (level 0), and for a level past the declared ones the
 * last one (the film does not publish a level 2 for a one-level scope).
 */
function magOfLevel(mags: number[], level: number): number {
  if (level <= 0 || mags.length === 0) return 1
  return mags[Math.min(level, mags.length) - 1]
}

/** The missing-magnification warnings, once per weapon key (the index may still be loading). */
const noMagnificationWarned = new Set<string>()

/**
 * magsForWeapon resolves the held weapon's magnifications: the index `mags`, which the server reads
 * from the weapon's sight (`west`: the Shock Rifle 3x, the S7 5x/10x; the zoom the game prints),
 * else null when the index has none (yet): that weapon does not zoom. The missing case is warned
 * once per weapon key, the project's missing-data log.
 */
export function magsForWeapon(key: string | null | undefined, mags: number[] | null): number[] | null {
  if (mags && mags.length > 0) return mags
  if (key && !noMagnificationWarned.has(key)) {
    noMagnificationWarned.add(key)
    console.warn('3D replay: weapon without magnification in the index, no zoom', key)
  }
  return null
}

/** The U-shaped smoothing (0..1): slow at both ends, fast in the middle. */
function smooth(u: number): number {
  const x = Math.max(0, Math.min(1, u))
  return x * x * (3 - 2 * x)
}

type LifePoints = ReplayDocumentReady['tracks'][number]['points']

/**
 * A life's level changes, measured once (`levelChangesOf`): the candidate frames where the level
 * differs from the frame before, ascending, and for each the latest query frame whose search
 * window still lists it (`reach`: its source point's t + the window; Infinity for the life start).
 */
interface LevelChanges {
  length: number
  lifeStart: number
  hold: number
  changes: { t: number; reach: number }[]
}

/** The level changes by life (its points array), built on the life's first zoom query. */
const LEVEL_CHANGES = new WeakMap<LifePoints, LevelChanges>()

/**
 * levelChangesOf: every frame where the life's level can change (a point's arrival t, the end of
 * its hold window t + hold + 1, and the life start) that is a change, with its reach. The level at
 * a frame is a pure function of the points, so the set does not depend on the query frame; only
 * which changes a query may see does (the search window, `reach`).
 */
function levelChangesOf(points: LifePoints, lifeStart: number, hold: number): LevelChanges {
  const cached = LEVEL_CHANGES.get(points)
  if (cached && cached.length === points.length && cached.lifeStart === lifeStart && cached.hold === hold) return cached
  const bound = Math.max(SEARCH_WINDOW_FRAMES, hold + 1)
  const reachOf = new Map<number, number>()
  const note = (c: number, reach: number) => reachOf.set(c, Math.max(reachOf.get(c) ?? -Infinity, reach))
  for (const p of points) {
    note(p.t, p.t + bound)
    note(p.t + hold + 1, p.t + bound)
  }
  note(lifeStart, Infinity)
  const levelAtOrZero = (f: number) => (f < lifeStart ? 0 : levelAt(points, f, hold))
  const raw = [...reachOf.entries()]
    .filter(([c]) => levelAtOrZero(c) !== levelAtOrZero(c - 1))
    .sort((a, b) => a[0] - b[0])
  // A candidate is compared with the frame one before it, which for a fractional candidate (a hold
  // window's end, t + hold + 1) can sit before a point that arrived in between: a scope-in at frame
  // 1899 and the window end of the point at 1747 (1899.515) both read 0 -> 1 (05dfe4e9, slot 528,
  // doc 62667 ms; 173 of 424 scope-ins of that film). A change to the level the previous change
  // already reached is that same change seen again: dropped, so the scope-in sounds and smooths once.
  // The ledger's port applies the same rule (serve_ledger_zooms.go, shared fixture zoom_rule.json).
  const changes: { t: number; reach: number }[] = []
  let reached: number | null = null
  for (const [t, reach] of raw) {
    const to = levelAtOrZero(t)
    if (to !== reached) changes.push({ t, reach })
    reached = to
  }
  const out: LevelChanges = { length: points.length, lifeStart, hold, changes }
  LEVEL_CHANGES.set(points, out)
  return out
}

/**
 * lastLevelChange seeks, going back from `frame`, the frame where the level changed: an
 * arrival of a point or the expiration of its hold window (t + hold + 1). Outside the
 * search window, the level has been constant too long for the smoothing to feel it: null.
 * The life's changes are measured once (`levelChangesOf`) and bisected here; the answer is the
 * scan's over the window's candidates (`lastLevelChangeScan` in scopeLogic.test.ts).
 */
export function lastLevelChange(points: LifePoints, lifeStart: number, frame: number, hold: number): number | null {
  const { changes } = levelChangesOf(points, lifeStart, hold)
  const bound = Math.max(SEARCH_WINDOW_FRAMES, hold + 1)
  for (let j = lastIndexAt(changes, frame); j >= 0; j--) {
    const c = changes[j]
    if (c.reach >= frame) return c.t
    // Past the window, only the life start (reach Infinity, the earliest change) can still be listed.
    if (c.t + bound < frame) break
  }
  const first = changes[0]
  return first && first.reach === Infinity && first.t <= frame ? first.t : null
}

/** One change of a life's scope level: the frame it is read at, the level before and the level after. */
export interface ScopeLevelChange {
  t: number
  from: number
  to: number
}

/**
 * scopeLevelChanges: every frame of a life (`trackWindow`, `[start, end]`) where its scope level
 * changes, ascending, with the SAME level rule the overlay draws (`levelAt`, the shared age rule).
 * The life's first frame is never a change: a level the life starts with (a film that opens on a
 * zoomed player) was entered before it. A change past the life's end (a hold window running out after
 * a death) is not the life's.
 */
export function scopeLevelChanges(doc: ReplayDocumentReady, points: LifePoints, start: number, end: number): ScopeLevelChange[] {
  const hold = msToFrames(REPLAY_TIMING_MS.aimHold, doc)
  const levelAtOrZero = (f: number) => (f < start ? 0 : levelAt(points, f, hold))
  const out: ScopeLevelChange[] = []
  for (const { t } of levelChangesOf(points, start, hold).changes) {
    if (t <= start || t > end) continue
    out.push({ t, from: levelAtOrZero(t - 1), to: levelAtOrZero(t) })
  }
  return out
}

/**
 * zoomAt: the durations are the weapon's sight timing (`timing`): zoom-in `inMs`, zoom-out `outMs`,
 * and between levels the entered level's `levelMs` going up, the left level's going down (S7 0.5 s
 * to 10x, Stalker 0.2 s; 0 = instant). The smoothstep SHAPE of each transition is not game data.
 * Without timing (index loading), the hand ZOOM_SMOOTHING_MS in and out, and level changes are instant.
 */
export function zoomAt(doc: ReplayDocumentReady, xuid: string, frame: number, mags: number[] | null, timing?: ScopeTiming | null): Zoom3d {
  const life = coveringLife(doc, xuid, frame)
  if (!life) return { level: 0, shownLevel: 0, amount: 0, mag: 1 }
  const hold = msToFrames(REPLAY_TIMING_MS.aimHold, doc)
  const framesOf = (ms: number) => Math.max(1, msToFrames(ms, doc))
  const level = levelAt(life.points, frame, hold)
  if (level === 0) {
    const c = lastLevelChange(life.points, life.startFrame ?? 0, frame, hold)
    const amount = c === null ? 0 : 1 - smooth((frame - c) / framesOf(timing?.outMs ?? ZOOM_SMOOTHING_MS))
    const left = c === null || amount <= 0 || c - 1 < (life.startFrame ?? 0) ? 0 : levelAt(life.points, c - 1, hold)
    return { level: 0, shownLevel: left, amount, mag: 1, levelMag: magOfLevel(mags ?? [], left) }
  }
  const c = lastLevelChange(life.points, life.startFrame ?? 0, frame, hold)
  const before = c === null ? level : c - 1 < (life.startFrame ?? 0) ? 0 : levelAt(life.points, c - 1, hold)
  const target = magOfLevel(mags ?? [], level)
  if (c !== null && before > 0 && before !== level) {
    // Level to level (1 to 2 and back): the ratio stays full and the magnification moves between
    // the two levels over the sight's level transition time.
    const ms = timing?.levelMs[Math.max(before, level) - 1] ?? 0
    const from = magOfLevel(mags ?? [], before)
    const u = ms > 0 ? smooth((frame - c) / framesOf(ms)) : 1
    return { level, shownLevel: level, amount: 1, mag: from + (target - from) * u, levelMag: target }
  }
  const amount = c === null ? 1 : before === 0 ? smooth((frame - c) / framesOf(timing?.inMs ?? ZOOM_SMOOTHING_MS)) : 1
  return { level, shownLevel: level, amount, mag: 1 + (target - 1) * amount, levelMag: target }
}
