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
  private arrival: number | undefined
  private readonly actual: number[] = []

  /** signal takes one animation callback's own timestamp. */
  signal(at: number, arrived = at): void {
    const elapsed = this.arrival === undefined ? 0 : arrived - this.arrival
    this.arrival = arrived
    // A long pause or a new time origin invalidates the recent pace.
    if (elapsed <= 0 || elapsed > STEP_MAX * 4) this.actual.length = 0
    else if (elapsed >= STEP_MIN) {
      this.actual.push(elapsed)
      if (this.actual.length > 7) this.actual.shift()
    }
    const gap = at - this.last
    this.last = at
    if (gap < STEP_MIN || gap > STEP_MAX * 4) return
    this.gaps.push(gap)
    if (this.gaps.length > OVER) this.gaps.shift()
  }

  /** Predict the time left idle after placement from actual callback starts. When the
   * graphics thread is behind, several screen ticks can pass between starts. An overdue
   * callback can run as soon as we yield, so never round it up to a later refresh. */
  waitAfterPlacement(now: number, placing: number): number {
    if (this.actual.length < 3 || !placing || this.arrival === undefined || now < this.arrival) return 0
    const sorted = this.actual.slice().sort((a, b) => a - b)
    const period = sorted[(sorted.length - 1) >> 1]!
    return Math.max(0, this.arrival + period - now - placing)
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
