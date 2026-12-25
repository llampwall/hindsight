// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * SignalClock: when the browser will next ask for a picture, from the times it asked before. The draw
 * thread places a picture while it waits for that signal (`DrawThread.placeAhead`), and the film frame
 * placed must be the one the picture would have shown begun at the signal, or its steps turn uneven.
 */

/** The signals the screen's own step is read over: a busy thread misses some, so the shortest gap counts. */
const OVER = 30
/** The steps a screen can have (ms): 240 Hz to 40 Hz. */
const STEP_MIN = 4
const STEP_MAX = 25

export class SignalClock {
  private last = 0
  private readonly gaps: number[] = []

  /** signal takes one animation callback's own timestamp. */
  signal(at: number): void {
    const gap = at - this.last
    this.last = at
    if (gap < STEP_MIN || gap > STEP_MAX * 4) return
    this.gaps.push(gap)
    if (this.gaps.length > OVER) this.gaps.shift()
  }

  /**
   * spare gives how long a picture begun `now` that takes `placing` ms to place would then stand
   * waiting for its signal: 0 when the signal is there first, or before enough of them were seen.
   */
  spare(now: number, placing: number): number {
    if (this.gaps.length < OVER / 2) return 0
    const step = Math.min(...this.gaps)
    if (step > STEP_MAX || now < this.last) return 0
    const next = this.last + (Math.floor((now - this.last) / step) + 1) * step
    return Math.max(0, next - now - placing)
  }
}