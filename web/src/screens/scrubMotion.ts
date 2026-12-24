// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scrubMotion — the pure rules of the timeline's motion.
 *
 * A click or drag on the timeline or an arrow key moves a TARGET, and the picture plays toward it
 * (a glide) at the speed that closes the gap in about `catchUpS`, capped at `capX` and never slower
 * than 1x, so the seek reads as fast-forward or rewind. A click or a key seek too far for that
 * (`tooFarToGlide`) cuts straight there; a drag always glides. A shuttle climbs the
 * ladder 1x, 2x, 4x, 8x, 16x, one rung per press in its direction; the opposite press steps it down
 * first. A shuttle that lands on 1x forward is ordinary playback again.
 *
 * Rates are in "x" (match seconds per wall second, signed: negative is backward). Positions are
 * fractional document frames, as `frameRef` holds them.
 */

export interface GlideTuning {
  /** About how long a glide takes to close its gap, in wall seconds (before the cap). */
  catchUpS: number
  /** The fastest a glide runs, in x. */
  capX: number
  /** A click or a key seek glides only as far as the cap covers in this many wall seconds. */
  settleS: number
}

/** The defaults: a click glides over up to 32 s of the match, and cuts past that. */
export const GLIDE_TUNING: GlideTuning = { catchUpS: 0.4, capX: 32, settleS: 1 }

/** The shuttle's speeds, in x, each press climbing one rung. */
export const SHUTTLE_LADDER: readonly number[] = [1, 2, 4, 8, 16]

/** Whether a click or a key seek from `pos` to `target` (frames) is too far to glide, and cuts. */
export function tooFarToGlide(pos: number, target: number, fps: number, tuning: GlideTuning = GLIDE_TUNING): boolean {
  return Math.abs(target - pos) > tuning.capX * tuning.settleS * fps
}

export interface GlideStep {
  /** The next fractional frame. */
  pos: number
  /** The signed rate this step ran at, in x (0 when it was there already). */
  rate: number
  /** The picture reached the target this step. */
  landed: boolean
}

/**
 * One wall step of a glide from `pos` toward `target` (both fractional frames). Lands exactly on
 * the target when this step would reach or pass it, or when it is within a frame already.
 */
export function glideStep(pos: number, target: number, dtS: number, fps: number, tuning: GlideTuning = GLIDE_TUNING): GlideStep {
  const gapFrames = target - pos
  if (Math.abs(gapFrames) < 1 || fps <= 0) return { pos: target, rate: 0, landed: true }
  const gapS = gapFrames / fps
  let rate = Math.max(-tuning.capX, Math.min(tuning.capX, gapS / tuning.catchUpS))
  // Never crawl in: the last stretch lands at no slower than 1x.
  if (Math.abs(rate) < 1) rate = Math.sign(gapS)
  const next = pos + rate * fps * Math.max(0, dtS)
  const passed = gapFrames > 0 ? next >= target : next <= target
  if (passed) return { pos: target, rate, landed: true }
  return { pos: next, rate, landed: false }
}

export interface ShuttleState {
  /** The signed shuttle rate in x; 0 = no shuttle (ordinary playback or paused). */
  shuttle: number
  /** Ordinary 1x playback (only meaningful while `shuttle` is 0). */
  playing: boolean
}

/**
 * The shuttle after one press backward (`dir` -1) or forward (`dir` 1). The same direction climbs a rung
 * (playing forward counts as the 1x rung forward); the opposite direction steps a fast shuttle down a
 * rung, and turns a 1x one (or playback, or a pause) around at 1x. Landing on 1x forward is
 * ordinary playback (`shuttle` 0, `playing`).
 */
export function shuttlePress(state: ShuttleState, dir: -1 | 1): ShuttleState {
  const current = state.shuttle !== 0 ? state.shuttle : state.playing ? 1 : 0
  let next: number
  if (current === 0) next = dir
  else if (Math.sign(current) === dir) next = dir * rungAbove(Math.abs(current))
  else if (Math.abs(current) > 1) next = Math.sign(current) * rungBelow(Math.abs(current))
  else next = dir
  return next === 1 ? { shuttle: 0, playing: true } : { shuttle: next, playing: false }
}

function rungAbove(x: number): number {
  return SHUTTLE_LADDER.find((r) => r > x) ?? SHUTTLE_LADDER[SHUTTLE_LADDER.length - 1]
}

function rungBelow(x: number): number {
  for (let i = SHUTTLE_LADDER.length - 1; i >= 0; i--) if (SHUTTLE_LADDER[i] < x) return SHUTTLE_LADDER[i]
  return SHUTTLE_LADDER[0]
}

/** The speed readout: "PAUSED", "1x", "16x ▶▶" forward, "◀◀ 8x" backward. */
export function rateLabel(rate: number): string {
  const a = Math.abs(rate)
  if (a < 0.05) return 'PAUSED'
  const n = a >= 10 ? Math.round(a) : Math.round(a * 10) / 10
  if (rate > 0) return n === 1 ? '1x' : `${n}x ▶▶`
  return `◀◀ ${n}x`
}
