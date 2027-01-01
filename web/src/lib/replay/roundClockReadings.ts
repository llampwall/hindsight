// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import type { ReplayRoundClockPointReady } from './replayReadyTypes'

/** follows: `b` is the same clock as `a` a moment later: same limit, and no more time gone than has passed. */
function follows(a: ReplayRoundClockPointReady, b: ReplayRoundClockPointReady, frameMs: number): boolean {
  const fell = a.remainingS - b.remainingS
  // One second of slack: the clock is published in whole seconds.
  return a.limitS === b.limitS && fell >= 0 && fell <= ((b.t - a.t) * frameMs) / 1000 + 1
}

/**
 * withoutStrayReadings drops the round clock's single wrong readings. The film scan now and then
 * takes other bytes for a clock: one point with a limit no neighbor has (9 s of 1,637 between 635
 * and 634 of 720), or a film whose only points are a handful of those. The step back up after such
 * a point read as a new round, and the score fell to 0 to 0 for the rest of the match.
 *
 * A reading stays when it stands at its own limit (a clock that opens) or when the point before or
 * after it is the same clock. Over 174 stored matches this drops one point in each of two, every
 * point of 15 that never held a real clock (they fall back to the computed one), and nothing in the
 * other 157, those with several rounds or overtime included.
 */
export function withoutStrayReadings(
  points: readonly ReplayRoundClockPointReady[],
  frameMs: number,
): ReplayRoundClockPointReady[] {
  return points.filter((p, i) => {
    if (p.limitS <= 0) return false
    if (p.remainingS === p.limitS) return true
    const before = points[i - 1]
    const after = points[i + 1]
    return (before !== undefined && follows(before, p, frameMs)) || (after !== undefined && follows(p, after, frameMs))
  })
}
