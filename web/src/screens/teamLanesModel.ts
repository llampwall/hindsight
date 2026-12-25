// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * teamLanesModel — the pure rules behind the timeline's Teams view (`TeamLanes.tsx`): the two teams
 * and their players, the kills as the lanes read them, the sizes at a given width, the packing of
 * medals that would overlap, each death's span until the player's next life, and the clock text.
 *
 * No React, no DOM. Times are on the replay axis (ms from frame 0), like the kill list.
 */
import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'

/** Kills by one player closer than this chain into one mark on his lane. */
export const CHAIN_S = 4.5

export type Side = 0 | 1
export type SidePair<T> = readonly [T, T]

export interface LanePlayer {
  xuid: string
  name: string
  /** 0 or 1: the team's place in the lanes. */
  side: Side
}

export interface LaneTeam {
  /** The film's team id (`roster[].team`). */
  teamId: number
  side: Side
  name: string
  /** The team's color, by the app's own team color rule. */
  color: string
  players: LanePlayer[]
}

/** A team as the transport lists it (its follow picker). */
export interface LaneTeamSource {
  teamId: number
  name: string
  color: string
  players: ReadonlyArray<{ key: string; name: string }>
}

/** The match's two teams, the first on top; null when it does not have exactly two. */
export function laneTeamsOf(teams: readonly LaneTeamSource[]): SidePair<LaneTeam> | null {
  if (teams.length !== 2) return null
  const at = (side: Side): LaneTeam => ({
    teamId: teams[side].teamId,
    side,
    name: teams[side].name,
    color: teams[side].color,
    players: teams[side].players.map((p) => ({ xuid: p.key, name: p.name, side })),
  })
  return [at(0), at(1)]
}

export interface LaneMedal {
  name: string
  label: string
  imageUrl: string
  /** A big play: shown on the team lanes (the rest only on the player lanes). */
  major: boolean
}

/**
 * A major medal, by the game catalog's own classification: a multikill or a spree from Heroic up
 * (Double Kill, Killing Spree and beyond; not Killjoy), or anything Legendary or Mythic (Triple
 * Kill, Ninja, 360, ...). Perfect, Shot Caller, No Scope and the other common Heroics are not.
 */
export function isMajorMedal(m: { type?: string; difficulty?: string }): boolean {
  const d = (m.difficulty ?? '').toLowerCase()
  const t = (m.type ?? '').toLowerCase()
  if (d === 'legendary' || d === 'mythic') return true
  return (t === 'multikill' || t === 'spree') && d === 'heroic'
}

export interface LaneKill {
  key: string
  ms: number
  /** Null when nobody on the two teams is credited, or the player killed himself. */
  killer: LanePlayer | null
  victim: LanePlayer | null
  medals: LaneMedal[]
}

/** A kill's key, from its place in the match's list: the lanes and the kill feed name it alike. */
export function killKey(k: ReplayKill, index: number): string {
  return `${k.replayMs}-${k.xuid}-${k.victimXuid}-${index}`
}

/** The kills as the lanes read them, in time order. */
export function laneKillsOf(kills: readonly ReplayKill[], teams: readonly LaneTeam[]): LaneKill[] {
  const byXuid = new Map<string, LanePlayer>()
  for (const t of teams) for (const p of t.players) byXuid.set(p.xuid, p)
  return kills
    .map((k, i) => ({
      key: killKey(k, i),
      ms: k.replayMs,
      killer: k.xuid && k.xuid !== k.victimXuid ? byXuid.get(k.xuid) ?? null : null,
      victim: k.victimXuid ? byXuid.get(k.victimXuid) ?? null : null,
      medals: k.medals.map((m) => ({ name: m.name, label: m.label || m.name, imageUrl: m.imageUrl, major: isMajorMedal(m) })),
    }))
    .filter((k) => k.killer || k.victim)
    .sort((a, b) => a.ms - b.ms)
}

// ---------------------------------------------------------------------------------------------
// Sizes

/** The width (px) the design is drawn at: from here up everything is at its full size. */
export const DESIGN_WIDTH = 2528
/** The smallest scale: below it the player names on four expanded lanes stop being readable. */
export const MIN_SCALE = 0.66
/** The design's heights (px) at full size: the ruler, the lane area under it, the gap between teams. */
const RULER_H = 44
const AREA_H = 244
const GAP = 8
/** A team that is off: a strip this tall. */
const OFF_H = 24
/** A merged lane next to an expanded team: the expanded team takes the larger share. */
const MERGED_BESIDE_EXPANDED = 60
/** The plates' column at full size, as wide as the team plate, its gap and a player's name plate. */
const PLATE_W = 416

export interface LaneLayout {
  /** What a design size is multiplied by. */
  scale: number
  plateW: number
  gap: number
  laneW: number
  rulerH: number
  areaH: number
}

/** The sizes for a container `width` px wide: the design scaled to it, never above full size. */
export function laneLayout(width: number): LaneLayout {
  const scale = Math.min(1, Math.max(MIN_SCALE, width / DESIGN_WIDTH))
  const plateW = Math.round(PLATE_W * scale)
  const gap = Math.round(GAP * scale)
  return {
    scale, plateW, gap,
    laneW: Math.max(1, Math.round(width) - plateW - gap),
    rulerH: Math.round(RULER_H * scale),
    areaH: Math.round(AREA_H * scale),
  }
}

/**
 * Lane heights (px) for the two sides, inside the lane area: a side that is off is a strip; both on
 * and alike split evenly; one expanded takes all but the other's merged lane; one side alone gets
 * all but the strip.
 */
export function laneHeights(on: SidePair<boolean>, expanded: SidePair<boolean>, layout: LaneLayout): [number, number] {
  const { areaH, gap, scale } = layout
  const off = Math.round(OFF_H * scale)
  if (on[0] && on[1]) {
    if (expanded[0] === expanded[1]) {
      const h = Math.floor((areaH - gap) / 2)
      return [h, h]
    }
    const merged = Math.round(MERGED_BESIDE_EXPANDED * scale)
    const open = areaH - gap - merged
    return expanded[0] ? [open, merged] : [merged, open]
  }
  const alone = areaH - gap - off
  return [on[0] ? alone : off, on[1] ? alone : off]
}

// ---------------------------------------------------------------------------------------------
// Marks

/**
 * A merged team lane's rows of medals: one row, two when they would overlap, never more; past two,
 * a mark takes the row that frees first and sits over its neighbor. `widthOf` gets the row count,
 * since marks shrink in two rows. `minRows` lets both teams' lanes share one size.
 */
export function bandRows<T extends { x: number }>(
  items: readonly T[],
  widthOf: (it: T, rows: number) => number,
  minRows = 1,
  maxRows: 1 | 2 = 2,
): { rows: 1 | 2; out: Array<{ it: T; r: number }> } {
  const place = (rows: 1 | 2) => {
    const ends: number[] = []
    let overlap = false
    const out = items.map((it) => {
      let r = ends.findIndex((e) => e <= it.x)
      if (r < 0 && ends.length < rows) r = ends.length
      if (r < 0) { overlap = true; r = ends.indexOf(Math.min(...ends)) }
      ends[r] = it.x + widthOf(it, rows)
      return { it, r }
    })
    return { rows, out, overlap }
  }
  if (minRows <= 1 || maxRows === 1) {
    const one = place(1)
    if (!one.overlap || maxRows === 1) return { rows: 1, out: one.out }
  }
  return { rows: 2, out: place(2).out }
}

/** Kills by one player that follow within `CHAIN_S` of the previous one, as one mark. */
export interface KillChain {
  first: LaneKill
  kills: LaneKill[]
  endMs: number
  medals: LaneMedal[]
}

export function chainsOf(kills: readonly LaneKill[]): KillChain[] {
  const out: KillChain[] = []
  for (const k of kills) {
    const last = out[out.length - 1]
    if (last && (k.ms - last.endMs) / 1000 <= CHAIN_S) {
      last.kills.push(k)
      last.endMs = k.ms
      last.medals.push(...k.medals)
    } else out.push({ first: k, kills: [k], endMs: k.ms, medals: [...k.medals] })
  }
  return out
}

/** Life starts per player, in frames, read from the film's tracks (each track is one life). */
export function lifeStartsOf(tracks: ReadonlyArray<{ xuid?: string; startFrame?: number }>): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const t of tracks) {
    if (!t.xuid) continue
    const list = out.get(t.xuid) ?? []
    list.push(t.startFrame ?? 0)
    out.set(t.xuid, list)
  }
  for (const list of out.values()) list.sort((a, b) => a - b)
  return out
}

/**
 * When the block of a death at `deathMs` ends: the start of the player's next life in the film;
 * with no next life, the end of the round he died in (`roundEnds`, the frames the match's rounds
 * end on, but its last), else the end of the match (`endMs`).
 */
export function deathEndMs(
  deathMs: number,
  lifeStarts: readonly number[] | undefined,
  roundEnds: readonly number[],
  fps: number,
  endMs: number,
): number {
  const deathFrame = (deathMs / 1000) * fps
  const end = lifeStarts?.find((f) => f > deathFrame) ?? roundEnds.find((f) => f >= deathFrame)
  return end === undefined ? endMs : Math.min(endMs, (end / fps) * 1000)
}

/** "3:55", or "3:55.1" with tenths. */
export function clockText(seconds: number, tenths = false): string {
  const s = Math.max(0, seconds)
  const m = Math.floor(s / 60)
  const r = s - m * 60
  const w = Math.floor(r + 1e-6)
  const txt = `${m}:${w < 10 ? '0' : ''}${w}`
  return tenths ? `${txt}.${Math.min(9, Math.floor((r - w) * 10 + 1e-6))}` : txt
}

/** A minute label's width at its 11 px size ("12:00"). */
export const LABEL_W = 44

/** A minute's label on the ruler: its left edge, and whether it sits left of its tick. */
export interface MinuteLabel { s: number; tick: number; left: number; before: boolean }

/**
 * The ruler's minute labels. One goes right of its tick, or left of it near the end, where it would
 * be cut by the lane's edge. A label that would collide with the next one is dropped.
 */
export function minuteLabels(durS: number, laneW: number): MinuteLabel[] {
  const out: MinuteLabel[] = []
  for (let s = Math.floor(durS / 60) * 60; s >= 60; s -= 60) {
    const tick = Math.round((s / durS) * laneW * 10) / 10
    const before = tick + 6 + LABEL_W > laneW
    const left = before ? tick - 6 - LABEL_W : tick + 6
    if (out.length === 0 || left + LABEL_W <= out[0].left) out.unshift({ s, tick, left, before })
  }
  return out
}
