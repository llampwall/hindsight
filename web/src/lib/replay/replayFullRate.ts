// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * replayFullRate.ts — THE LIFE AT THE FILM'S RATE (schema 109), re-read at the boundary.
 *
 * The server publishes, alongside the grid points (`tracks[].points`, one per frame), ALL the
 * position and aim samples the film replicates for the life (`tracks[].fullRate`), as
 * DIFFERENTIAL integer columns: a column's first value is absolute, each following one is the
 * gap from the previous. The producer describes its encoding
 * (`libs/film/replay/tracks_plein_debit.go`); this module is its ONLY reader.
 *
 * WHAT THE READING RETURNS, in the units of the rest of the document:
 *  - `t`, `aimT`: each sample's FRACTIONAL FRAME (milliseconds / `frameIntervalMs`), on the
 *    same axis as `points[].t` — its whole part is the frame the grid files it under;
 *  - `x`, `y`, `z`: world units, the values of `points[]` (centi-units);
 *  - `h`, `p`: degrees, same conventions as `points[].h` / `points[].p`, at the film's quantum
 *    (heading 360/4096, elevation 360/2048) instead of the rounded tenth of a degree;
 *  - `gaps`: the indices of the samples a GAP precedes (the rule of `points[].g`) — we hold
 *    the position up to them, we do not interpolate across.
 *
 * Position and aim keep EACH of their own instants: aim does not arrive on every position
 * record, and the reading does not resample one onto the other.
 */
import type { ReplayFullRateTrack } from '@/lib/api/types'

/** Heading quanta per turn (R(12) of the i21 component). */
export const FULL_RATE_HEADING_QUANTA = 4096
/** Elevation quanta per turn, centered on the half (R(11) of the i21 component). */
export const FULL_RATE_PITCH_QUANTA = 2048

/** The life at the film's rate, re-read: see the module header. */
export interface ReplayFullRateReady {
  t: number[]
  x: number[]
  y: number[]
  z: number[]
  gaps: number[]
  aimT: number[]
  h: number[]
  p: number[]
  /** The velocity recorded with each position (world units a second, NaN where the record has none), and the document's frame (ms); absent before schema 168. */
  vel?: { frameMs: number; x: number[]; y: number[]; z: number[] }
}

/**
 * Cumulative sum of a differential column, divided by `divisor` (null = empty column). The sum
 * stays INTEGER and the division comes last: `1234 / 100` returns exactly the number
 * `JSON.parse("12.34")` returns for the grid point.
 */
function cumulate(col: readonly number[] | null | undefined, divisor: number): number[] {
  const values = col ?? []
  const out = new Array<number>(values.length)
  let acc = 0
  for (let i = 0; i < values.length; i++) {
    acc += values[i]
    out[i] = acc / divisor
  }
  return out
}

/**
 * decodeFullRate re-reads a life's full-rate track. `frameIntervalMs` is the document's
 * (`frameIntervalMs`), which fixes the frame scale.
 */
export function decodeFullRate(raw: ReplayFullRateTrack, frameIntervalMs: number): ReplayFullRateReady {
  const hq = cumulate(raw.h, 1)
  const pq = cumulate(raw.p, 1)
  const vel = velocityOf(raw, frameIntervalMs)
  return {
    t: cumulate(raw.t, frameIntervalMs),
    x: cumulate(raw.x, 100),
    y: cumulate(raw.y, 100),
    z: cumulate(raw.z, 100),
    gaps: [...(raw.gaps ?? [])],
    aimT: cumulate(raw.aimT, frameIntervalMs),
    h: hq.map((q) => ((q + 0.5) * 360) / FULL_RATE_HEADING_QUANTA),
    p: pq.map((q) => ((q + 0.5) * 360) / FULL_RATE_PITCH_QUANTA - 180),
    ...(vel ? { vel } : {}),
  }
}

/** velocityOf: the velocity columns (schema 168, thousandths of a unit a second at their own instants), one value per position. */
function velocityOf(raw: ReplayFullRateTrack, frameMs: number): ReplayFullRateReady['vel'] {
  if (!raw.velT?.length) return undefined
  const t = cumulate(raw.t, 1), velT = cumulate(raw.velT, 1)
  const cols = [raw.vx, raw.vy, raw.vz].map((c) => cumulate(c, 1000))
  const out = cols.map(() => new Array<number>(t.length).fill(NaN))
  // Every velocity is a position record's: both columns are walked once, in time.
  for (let i = 0, j = 0; i < t.length && j < velT.length; i++) {
    while (j < velT.length && velT[j] < t[i]) j++
    if (velT[j] === t[i]) { cols.forEach((c, k) => { out[k][i] = c[j] }); j++ }
  }
  return { frameMs, x: out[0], y: out[1], z: out[2] }
}

/**
 * The flight AT THE FILM'S RATE (schema 127, `Projectile.fullRate`), re-read: every raw sample
 * at its own instant, differential integer columns (the projectile twin of `FullRateTrack`).
 * `t` in fractional frames (ms / `frameIntervalMs`), `x`/`y`/`z` in world units (centi-units).
 */
export interface ReplayFullRateFlightReady {
  t: number[]
  x: number[]
  y: number[]
  z: number[]
}

/** The raw shape of `Projectile.fullRate` (schema 127): differential integer columns. */
export interface ReplayFullRateFlightRaw {
  t?: number[] | null
  x?: number[] | null
  y?: number[] | null
  z?: number[] | null
}

/**
 * decodeFullRateFlight re-reads a projectile's full-rate flight. `frameIntervalMs` is the
 * document's, which fixes the frame scale. The flight has no aim or stick (a projectile
 * carries neither), so only `t`, `x`, `y`, `z` are read.
 */
export function decodeFullRateFlight(raw: ReplayFullRateFlightRaw, frameIntervalMs: number): ReplayFullRateFlightReady {
  return {
    t: cumulate(raw.t, frameIntervalMs),
    x: cumulate(raw.x, 100),
    y: cumulate(raw.y, 100),
    z: cumulate(raw.z, 100),
  }
}

/** Shield quantum of a full shield (i5: 1.000 at q = 64; above it, overshield). */
export const SHIELD_FULL_QUANTUM = 64

/**
 * One vitality reading of a life, on the frame axis of `points[].t` (`vitalsOf`). `sh` and `hp` are
 * fractions in [0, 1] (`sh` capped at 1, as `points[].sh`); `rc` the shield's +0x66 recharging flag;
 * `dl` its +0x64 recharge-delay countdown in 60 Hz ticks; `sq` the raw shield quantum (> 64:
 * overshield). Undefined: the reading's record did not carry the component.
 */
export interface ReplayVitalPoint {
  t: number
  sh?: number
  hp?: number
  rc?: boolean
  dl?: number
  sq?: number
}

/**
 * vitalsOf: every vitality reading of a life by frame, the frame's LAST record winning per component
 * (the decoder's rule for `points[].sh`/`hp`). From the full-rate vitality columns when the track has
 * them (schema 148: every i4/i5 record of the life, those of a seated player, who sends no position,
 * included; `tracks_vitales_seules.go`), else from the points that carry `sh` or `hp`.
 */
export function vitalsOf(
  raw: ReplayFullRateTrack | null | undefined,
  frameIntervalMs: number | undefined,
  points: readonly { t: number; sh?: number; hp?: number }[],
): ReplayVitalPoint[] {
  const vitT = raw?.vitT ?? []
  if (vitT.length === 0 || !frameIntervalMs) {
    const out: ReplayVitalPoint[] = []
    for (const p of points) {
      if (p.sh === undefined && p.hp === undefined) continue
      out.push({ t: p.t, ...(p.sh !== undefined ? { sh: p.sh } : {}), ...(p.hp !== undefined ? { hp: p.hp } : {}) })
    }
    return out
  }
  const sq = raw?.sq ?? []
  const rc = raw?.rc ?? []
  const dl = raw?.dl ?? []
  const hp = raw?.hp ?? []
  const out: ReplayVitalPoint[] = []
  let ms = 0
  for (let i = 0; i < vitT.length; i++) {
    ms += vitT[i]
    const t = Math.floor(ms / frameIntervalMs)
    let r = out[out.length - 1]
    if (!r || r.t !== t) out.push((r = { t }))
    const q = sq[i] ?? -1
    if (q >= 0) {
      r.sq = q
      r.sh = Math.round((Math.min(q, SHIELD_FULL_QUANTUM) / SHIELD_FULL_QUANTUM) * 1000) / 1000
      if ((rc[i] ?? -1) >= 0) r.rc = rc[i] === 1
      if ((dl[i] ?? -1) >= 0) r.dl = dl[i]
    }
    if ((hp[i] ?? -1) >= 0) r.hp = hp[i] / 1000
  }
  return out
}

/** vitalsOfLife: a life's vitality readings (`ReplayTrackReady.vitals`), or its points for a track built without them. */
export function vitalsOfLife(life: {
  points: readonly { t: number; sh?: number; hp?: number }[]
  vitals?: readonly ReplayVitalPoint[]
}): readonly ReplayVitalPoint[] {
  return life.vitals ?? life.points
}