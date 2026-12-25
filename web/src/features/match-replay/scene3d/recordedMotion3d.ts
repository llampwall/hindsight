// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * recordedMotion3d.ts — WHERE A BODY IS BETWEEN THE CELLS OF THE FILM'S POSITION GRID, AND WHEN.
 *
 * The film writes a position as a cell of the map's grid: 0.0155 u across on Live Fire. A Spartan
 * at a run crosses about three cells a tick, so his path read from positions alone goes 2, 3, 3, 2
 * cells: 0.93 u/s faster or slower from one tick to the next, which is seen as a shaking body. The
 * same record carries his velocity, to about 0.02 u/s (`fullRate.vx/vy/vz`, the game's own value).
 * Its time is the packet's on a wall clock, a fraction of a millisecond to a few off the tick that
 * made it, and the game's ticks are even.
 *
 * `recordedMotion` is the least squares answer to both recordings: places near every recorded
 * position whose step from one tick to the next is the recorded velocity's, each weighed by its own
 * error, and times near every recorded one a whole number of ticks apart. Nothing else is assumed:
 * where no velocity explains the step (a teleport), the positions stand as they are.
 */
import type { ReplayFullRateReady } from '@/lib/replay/replayFullRate'

/** The game's tick (ms): a recorded velocity moves the body for one. */
export const TICK_MS = 1000 / 60
/** Beyond this many ticks a record follows a silence: its step is one tick's (`fineTracks3d`). */
const SILENCE_TICKS = 3
/** Records closer than this part of a tick are one tick's. */
const SAME_TICK = 0.3
/** The least a published position is off by (world units, standard deviation): its rounding to 0.01. */
const POSITION_ERROR_MIN = 0.01 / Math.sqrt(12)
/** What a recorded velocity's step is off by at a steady speed (world units a tick): twice its own rounding, 0.02 u/s. */
const STEP_ERROR = 0.0007
/** A published time's error (ms: its cut to a whole one), and a tick's own (ms). */
const TIME_ERROR = 1 / Math.sqrt(12)
const TICK_ERROR = 0.02
/** A median distance as a standard deviation (normal errors), and a cell's width in standard deviations. */
const MEDIAN_TO_SD = 1.4826
const CELL_IN_SD = Math.sqrt(12)

/**
 * settle: the values nearest `seen` whose steps are `step`, the step into `i` weighing `w[i]` times a
 * value (0: not tied to the one before). The normal equations are tridiagonal: one pass each way.
 */
function settle(seen: readonly number[], step: Float64Array, w: Float64Array): number[] {
  const n = seen.length, up = new Float64Array(n), rhs = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const next = i + 1 < n ? w[i + 1] : 0
    const m = 1 + w[i] + next - (i > 0 ? w[i] * up[i - 1] : 0)
    up[i] = next / m
    rhs[i] = (seen[i] + w[i] * step[i] - (i + 1 < n ? next * step[i + 1] : 0) + (i > 0 ? w[i] * rhs[i - 1] : 0)) / m
  }
  const out = new Array<number>(n)
  for (let i = n - 1; i >= 0; i--) out[i] = rhs[i] + (i + 1 < n ? up[i] * out[i + 1] : 0)
  return out
}

/** axisPlaces: one axis of a life, from its positions and velocities (units a second, NaN where none is known). */
function axisPlaces(p: readonly number[], v: readonly number[], ticks: readonly number[]): number[] {
  const n = p.length, step = new Float64Array(n), w = new Float64Array(n), off: number[] = []
  const known = (i: number) => ticks[i] > 0 && Number.isFinite(v[i])
  for (let i = 1; i < n; i++) if (known(i)) {
    step[i] = (v[i] * ticks[i] * TICK_MS) / 1000
    off.push(Math.abs(p[i] - p[i - 1] - step[i]))
  }
  if (off.length === 0) return [...p]
  off.sort((a, b) => a - b)
  // The life's own steps say how coarse its map's grid is: a step is off by the errors of its two positions.
  const error = Math.max(POSITION_ERROR_MIN, (MEDIAN_TO_SD * off[off.length >> 1]) / Math.SQRT2)
  for (let i = 1; i < n; i++) if (known(i)) {
    const change = Number.isFinite(v[i - 1]) ? (Math.abs(v[i] - v[i - 1]) * ticks[i] * TICK_MS) / 1000 : 0
    // Two positions are off their step by a cell at most: more is a move the velocity does not tell.
    if (Math.abs(p[i] - p[i - 1] - step[i]) <= 1.5 * CELL_IN_SD * error + change) w[i] = (error / (STEP_ERROR * ticks[i] + change / 2)) ** 2
  }
  return settle(p, step, w)
}

/** recordedMotion: a life's times (frames) and places at each position record; the records themselves when no velocity is published. */
export function recordedMotion(fr: ReplayFullRateReady): Pick<ReplayFullRateReady, 't' | 'x' | 'y' | 'z'> {
  const vel = fr.vel
  if (!vel) return fr
  const n = fr.t.length, gaps = new Set(fr.gaps), ms = fr.t.map((t) => t * vel.frameMs)
  const ticks = new Array<number>(n).fill(0), apart = new Float64Array(n), tied = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    const part = (ms[i] - ms[i - 1]) / TICK_MS
    if (gaps.has(i) || part < SAME_TICK) continue
    const whole = Math.max(1, Math.round(part))
    ticks[i] = whole > SILENCE_TICKS ? 1 : whole
    if (whole > SILENCE_TICKS) continue // a silence is not counted in ticks
    apart[i] = whole * TICK_MS
    tied[i] = (TIME_ERROR / (TICK_ERROR * whole)) ** 2
  }
  // A velocity the film does not send again is unchanged; after a silence or a gap, it is unknown.
  const held = (v: readonly number[]) => {
    const out = [...v]
    for (let i = 1; i < n; i++) if (!Number.isFinite(out[i]) && tied[i] > 0) out[i] = out[i - 1]
    return out
  }
  const even = settle(ms, apart, tied)
  // Time never stands still or runs back, whatever the packets' clock did.
  const forward = even.every((t, i) => i === 0 || t > even[i - 1] || ms[i] <= ms[i - 1])
  return {
    t: forward ? even.map((t) => t / vel.frameMs) : fr.t,
    x: axisPlaces(fr.x, held(vel.x), ticks), y: axisPlaces(fr.y, held(vel.y), ticks), z: axisPlaces(fr.z, held(vel.z), ticks),
  }
}
