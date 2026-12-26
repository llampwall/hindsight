// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * tracks3d.ts — THE REPLAY'S TRACKS READ FOR THE 3D VIEW.
 *
 * Frame: Halo world units (1 u = 3.048 m, Z up). `toThree` converts to three.js / glTF axes
 * (Y up): Halo (x, y, z) -> (x, z, -y), the same conversion as the map's GLB.
 *
 * A track (`tracks[]`) is ONE life; a player is reassembled by their xuid. A point carries `t`
 * (frame index), x/y/z, and, when aim is replicated, `h` (heading, degrees, 0 = +X, 90 = +Y) and
 * `p` (pitch, degrees, positive upward, absent = level). `g` > 0 marks a replication gap BEFORE
 * the point: the position holds, it is not interpolated across.
 */
import { framesPerSecond } from '@/lib/replay/replayLogic'
import { vitalsOfLife, type ReplayFullRateReady } from '@/lib/replay/replayFullRate'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { botKey, rosterEntryKey } from '@/lib/replay/rosterLogic'

import { covers } from '../model/replaySpans'
import { aimAt, fineLifePoints, lifeTick } from './fineTracks3d'
import { axisAt, bracketAt, gaitAt, headingAt, lifeDistances, type Bracket, type Gait } from './gait3d'
import { EYE_IN_DURATION, EYE_OUT_DURATION, eyeDrop, mergeIntervals, NO_INTERVALS, type EyeInterval } from './eye3d'
import { filmPosture } from './posturesFilm3d'
import { NO_SHIELD_FX, shieldFxAt, shieldSamplesOf, type ShieldFx, type ShieldSamples } from './shields3d'

export type Vec3 = [number, number, number]

/** Meters per world unit of the replay and the map. */
export const M_PER_U = 3.048

/** metersToU — a length declared in METERS (a 2D screen choice calibrated on the game), in world units. */
export function metersToU(m: number): number {
  return m / M_PER_U
}

export function toThree(x: number, y: number, z: number): Vec3 {
  return [x, z, -y]
}

export function aimDirThree(hDeg: number, pDeg: number): Vec3 {
  const h = (hDeg * Math.PI) / 180
  const p = (pDeg * Math.PI) / 180
  return toThree(Math.cos(p) * Math.cos(h), Math.cos(p) * Math.sin(h), Math.sin(p))
}

export interface LifePoint {
  t: number
  x: number
  y: number
  z: number
  g: number
  h: number
  p: number
  aim: boolean
}

/** A life as the view reads it: its slot, its points (aim completed), and their distances. */
export interface LifeView {
  t1: number
  slot: number
  pts: readonly LifePoint[]
  dist: readonly number[]
}

interface Life extends LifeView {
  slot: number
  t0: number
  t1: number
  pts: LifePoint[]
  /** The cumulative ground distance at each point (`gait3d.lifeDistances`). */
  dist: number[]
  /** The life's shield measurements (`shields3d`). */
  shield: ShieldSamples
  /** The life's full-rate aim axis and its tick (`fineTracks3d.aimAt`), null without a full-rate track or aim. */
  aim: { fr: ReplayFullRateReady; tick: number } | null
}

/** A player's state at a (fractional) frame. */
export interface PlayerState3d {
  x: number
  y: number
  z: number
  h: number
  p: number
  crouch: boolean
  /** The eye's drop in world units at this frame (crouch AND slide, faded, `eye3d`). */
  dropOeil: number
  /** This life's biped slot. */
  slot: number
}

export interface Player3d {
  xuid: string
  name: string
  team: number
}

export interface Tracks3d {
  players: Player3d[]
  /** The player's state at frame `f`, or null if not alive. */
  sample(xuid: string, f: number): PlayerState3d | null
  /** The state of the biped at slot `slot` at frame `f` (a slot serves one life at a time). */
  sampleSlot(slot: number, f: number): PlayerState3d | null
  /**
   * The player's own aim (heading, pitch, degrees) at frame `f`, read on the film's full-rate aim
   * axis (`fineTracks3d.aimAt`: linear between the two aim samples around `f`, nothing smoothed),
   * null outside a life, for a life without a full-rate track, or before its first aim. The
   * first-person camera reads this one: the per-shot view kick is in the recorded aim (the
   * Library: the film's pitch rises a median 2.29 degrees 0.20 s after a rocket shot), and
   * `sample`'s aim is resampled at the POSITIONS' instants and drawn on their curve, which can
   * drop the aim samples that fall between two positions.
   */
  viewAim?(xuid: string, f: number): { h: number; p: number } | null
  /** The player's gait at frame `f` (speed, direction, distance of their life), null if not alive. */
  gait(xuid: string, f: number): Gait | null
  /** The player's life covering frame `f` (the same object on every call), null outside a life. */
  life(xuid: string, f: number): LifeView | null
  /** What the body shows of the shield at frame `f` (`shields3d`), nothing outside a life; written into `out`. */
  shield(xuid: string, f: number, out: ShieldFx): ShieldFx
  /** The state at the end of the last life finished before `f` (the death position). */
  lastLifeBefore(xuid: string, f: number): PlayerState3d | null
  /** The end frame of the last life finished before `f`, null if there is none. */
  lifeEndBefore(xuid: string, f: number): number | null
  /** The state at the start of the first life beginning after `f` (first spawn). */
  firstLifeAfter(xuid: string, f: number): PlayerState3d | null
  /** The start frame of the first life beginning after `f` (the respawn), null if there is none. */
  lifeStartAfter(xuid: string, f: number): number | null
  /** All of a player's published points. */
  allPoints(xuid: string): LifePoint[]
  /**
   * Whether the player is alive at frame `f` and, between lives, the bounding lives' end and start
   * frames and the death position (`lifeStatusAt`, the end of the last life before `f`, raw track
   * coordinates). `theater.mjs look` refuses a player who is dead at the asked time.
   */
  lifeAt(xuid: string, f: number): LifeAt3d
}

/**
 * A player's life status at a frame: alive inside a life; between lives (or before the first, or
 * after the last), the end frame of the life before (null before the first spawn), the start frame
 * of the life after (null after the last), and where he fell (null before the first spawn).
 */
export type LifeAt3d =
  | { alive: true }
  | { alive: false; diedFrame: number | null; respawnFrame: number | null; deathPos: Vec3 | null }

/**
 * lifeStatusAt: the pure part of `Tracks3d.lifeAt` over a player's lives sorted by start: alive
 * when a life covers `f` (`covers`, both ends inclusive), else the end of the last life finished
 * before `f` and the start of the first life beginning after it.
 */
export function lifeStatusAt(
  lives: readonly { t0: number; t1: number }[],
  f: number,
): { alive: true } | { alive: false; diedFrame: number | null; respawnFrame: number | null } {
  let diedFrame: number | null = null
  let respawnFrame: number | null = null
  for (const life of lives) {
    if (covers(life, f)) return { alive: true }
    if (life.t1 < f) diedFrame = life.t1
    else if (life.t0 > f && respawnFrame === null) respawnFrame = life.t0
  }
  return { alive: false, diedFrame, respawnFrame }
}

type Posture = ReturnType<typeof filmPosture>

/** trackKey: a track's player key as everywhere else (`rosterLogic`): the xuid, or `bot:<name>`; '' for neither. */
function trackKey(tr: ReplayDocumentReady['tracks'][number]): string {
  return tr.xuid || (tr.bot ? botKey(tr.bot) : '')
}

export function buildTracks3d(doc: ReplayDocumentReady): Tracks3d {
  // A player is keyed as everywhere else (`rosterLogic`): the xuid, or `bot:<name>` for a bot,
  // which has none. Keyed by xuid alone, a bot had no player here and was never drawn (a film
  // without match stats: 8 of its 10 players).
  const fps = framesPerSecond(doc)
  const lives = new Map<string, Life[]>()
  // Per slot, every published life, bots included (they have no xuid but they shoot).
  const bySlot = new Map<number, Life[]>()
  const byT0 = (a: Life, b: Life) => a.t0 - b.t0
  const addTrack = (tr: ReplayDocumentReady['tracks'][number]): Life | null => {
    if (tr.points.length === 0) return null
    const life = prepareLife(tr)
    let slotList = bySlot.get(tr.slot)
    if (!slotList) bySlot.set(tr.slot, (slotList = []))
    slotList.push(life)
    const key = trackKey(tr)
    if (!key) return life
    let list = lives.get(key)
    if (!list) lives.set(key, (list = []))
    list.push(life)
    return life
  }
  const indexTracks = (d: ReplayDocumentReady) => {
    lives.clear()
    bySlot.clear()
    for (const tr of d.tracks) addTrack(tr)
    for (const ls of lives.values()) ls.sort(byT0)
  }
  indexTracks(doc)

  const crouchBySlot = new Map<number, Posture[]>()
  // The eye drops crouched as in a slide: the union of the slot's two postures, merged once per
  // document, then read by binary search (`eye3d`).
  const eyeBySlot = new Map<number, EyeInterval[]>()
  /** indexStances builds the crouch and eye lists from `d.stances`. */
  const indexStances = (d: ReplayDocumentReady) => {
    crouchBySlot.clear()
    eyeBySlot.clear()
    for (const s of d.stances) {
      if (s.kind !== 'crouch' && s.kind !== 'slide') continue
      const film = filmPosture(s, d)
      if (s.kind === 'crouch') {
        const list = crouchBySlot.get(s.slot) ?? []
        list.push(film)
        crouchBySlot.set(s.slot, list)
      }
      const list = eyeBySlot.get(s.slot) ?? []
      // The millisecond end is exclusive; without milliseconds, the end frame is inclusive.
      list.push({ t0: film.t0, end: film.end ?? film.t1 + 1 })
      eyeBySlot.set(s.slot, list)
    }
    for (const [slot, list] of eyeBySlot) eyeBySlot.set(slot, mergeIntervals(list))
  }
  indexStances(doc)
  const crouching = (life: Life, f: number) =>
    (crouchBySlot.get(life.slot) ?? []).some((s) => covers(s.interval, f) && f !== s.end)
  const eyeEntry = EYE_IN_DURATION * fps
  const eyeExit = EYE_OUT_DURATION * fps
  const eyeDropFor = (slot: number, f: number) =>
    eyeDrop(eyeBySlot.get(slot) ?? NO_INTERVALS, f, eyeEntry, eyeExit)

  const players: Player3d[] = []
  const listPlayers = (d: ReplayDocumentReady) => {
    const roster = new Map(d.roster.map((r) => [rosterEntryKey(r), r]))
    players.length = 0
    for (const xuid of lives.keys()) {
      const r = roster.get(xuid)
      players.push({ xuid, name: r?.name || xuid, team: r?.team ?? -1 })
    }
    players.sort((a, b) => a.team - b.team || a.name.localeCompare(b.name))
  }
  listPlayers(doc)

  return {
    players,
    sample(xuid, f) {
      for (const life of lives.get(xuid) ?? []) {
        if (covers(life, f)) return sampleLife(life, f, crouching(life, f), eyeDropFor(life.slot, f))
      }
      return null
    },
    sampleSlot(slot, f) {
      for (const life of bySlot.get(slot) ?? []) {
        if (covers(life, f)) return sampleLife(life, f, crouching(life, f), eyeDropFor(life.slot, f))
      }
      return null
    },
    viewAim(xuid, f) {
      const life = (lives.get(xuid) ?? []).find((l) => covers(l, f))
      if (!life?.aim) return null
      const a = aimAt(life.aim.fr, f, life.aim.tick)
      return a.known ? { h: a.h, p: a.p } : null
    },
    gait(xuid, f) {
      const life = (lives.get(xuid) ?? []).find((l) => covers(l, f))
      return life ? gaitAt(life.pts, life.dist, f, fps) : null
    },
    life(xuid, f) {
      return (lives.get(xuid) ?? []).find((l) => covers(l, f)) ?? null
    },
    shield(xuid, f, out) {
      const life = (lives.get(xuid) ?? []).find((l) => covers(l, f))
      return life ? shieldFxAt(life.shield, f, fps, out) : Object.assign(out, NO_SHIELD_FX)
    },
    lastLifeBefore(xuid, f) {
      let best: Life | null = null
      for (const life of lives.get(xuid) ?? []) if (life.t1 < f) best = life
      return best ? sampleLife(best, best.t1, false, 0) : null
    },
    lifeEndBefore(xuid, f) {
      let end: number | null = null
      for (const life of lives.get(xuid) ?? []) if (life.t1 < f) end = life.t1
      return end
    },
    firstLifeAfter(xuid, f) {
      const next = (lives.get(xuid) ?? []).find((life) => life.t0 > f)
      return next ? sampleLife(next, next.t0, false, 0) : null
    },
    lifeStartAfter(xuid, f) {
      return (lives.get(xuid) ?? []).find((life) => life.t0 > f)?.t0 ?? null
    },
    allPoints(xuid) {
      return (lives.get(xuid) ?? []).flatMap((l) => l.pts)
    },
    lifeAt(xuid, f) {
      const list = lives.get(xuid) ?? []
      const status = lifeStatusAt(list, f)
      if (status.alive) return status
      const died = status.diedFrame === null ? null : list.find((l) => l.t1 === status.diedFrame) ?? null
      const end = died ? sampleLife(died, died.t1, false, 0) : null
      return { ...status, deathPos: end ? [end.x, end.y, end.z] : null }
    },
  }
}

/**
 * prepareLife completes aim point by point: a point without `h` reuses the last known aim (aim
 * is only published when replicated), the first points with no aim take the first known one.
 */
function prepareLife(tr: ReplayDocumentReady['tracks'][number]): Life {
  const raw = tr.points.map((p) => ({
    t: p.t, x: p.x, y: p.y, z: p.z ?? 0, g: p.g ?? 0,
    h: p.h, p: p.h !== undefined ? (p.p ?? 0) : undefined, aim: p.h !== undefined,
  }))
  const first = raw.find((q) => q.h !== undefined)
  let h = first?.h ?? 0
  let pp = first?.p ?? 0
  let pts: LifePoint[] = raw.map((q) => {
    if (q.h !== undefined) {
      h = q.h
      pp = q.p ?? 0
    }
    return { ...q, h, p: pp }
  })
  // At the film's own rate when the document carries it (schema 109, `fineTracks3d`), else the grid.
  if (tr.fullRate) pts = fineLifePoints(tr.fullRate)
  const t0 = tr.startFrame ?? pts[0].t
  const t1 = tr.endFrame ?? pts[pts.length - 1].t
  // The aim axis kept as is, with `fineLifePoints`' own tick, for the first-person camera (`viewAim`).
  const aim = tr.fullRate && tr.fullRate.aimT.length > 0 ? { fr: tr.fullRate, tick: lifeTick(tr.fullRate.t) } : null
  return { slot: tr.slot, t0, t1, pts, dist: lifeDistances(pts), shield: shieldSamplesOf(vitalsOfLife(tr), tr.points), aim }
}

// The bracket `sampleLife` reads, rewritten on every call.
const AT: Bracket = { lo: 0, hi: 0, u: 0 }

function sampleLife(life: Life, f: number, crouch: boolean, dropOeil: number): PlayerState3d {
  return { ...pointStateAt(life.pts, f), crouch, dropOeil, slot: life.slot }
}

/**
 * pointStateAt: position and aim of a life's points at frame `f`, on the C1 curve through the
 * points (`gait3d.cubicAt`: a monotone cubic in time per axis, heading unwrapped by the shortest
 * arc). It passes every point exactly, keeps the velocity continuous across points so a body in
 * slow motion glides instead of stepping at the replication rate, and holds across a
 * replication gap as before. A pure function of `f`.
 */
export function pointStateAt(pts: readonly LifePoint[], f: number): { x: number; y: number; z: number; h: number; p: number } {
  const br = bracketAt(pts, f, AT)
  return { x: axisAt(pts, 'x', br), y: axisAt(pts, 'y', br), z: axisAt(pts, 'z', br), h: headingAt(pts, br), p: axisAt(pts, 'p', br) }
}
