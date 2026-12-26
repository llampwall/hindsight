// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * FilmClock: the film frame a picture shows, read as the draw thread starts it. The page sends the film's
 * frame at its own pace, so the last one sent is anywhere up to a page frame old: drawn as sent, evenly
 * spaced pictures show uneven steps of the film. Between messages the film runs on at the rate the page
 * plays it. A film that stands still, a seek or a new match shows the frame sent, exactly.
 */

/** The messages the rate is read over: about 0.4 s, so one late message moves it by a few percent at most. */
const RATE_OVER = 40
/** Messages of a moving film before it runs on by itself. */
const RUNS_AFTER = 3
/** How far the film runs on past the last message (ms): through a short stall of the page, not a long one. */
const RUNS_ON_MS = 120
/** A message this far off the running film is a jump: in film frames, or in ms of film at its rate. */
const JUMP_FRAMES = 3
const JUMP_MS = 120
/** The part of a message's distance from the running film taken into it. */
const PULL = 0.1

export class FilmClock {
  private readonly sent: { film: number; at: number }[] = []
  private film: number
  /** The running film: `base` at `baseAt`, `rate` film frames a ms; 0 while it stands still. */
  private base: number
  private baseAt = 0
  private rate = 0
  private shown: number
  private run = 0

  constructor(film: number) {
    this.film = this.base = this.shown = film
  }

  /** set takes the page's film frame of `at` (ms, the same clock as `read`'s). */
  set(film: number, at: number): void {
    const last = this.sent[this.sent.length - 1]
    this.film = film
    // Standing still, or going back: the frame itself.
    if (!last || film <= last.film || at <= last.at) { this.rest(film, at); return }
    const running = this.rate > 0
    const expected = running ? this.base + (at - this.baseAt) * this.rate : last.film
    if (running ? Math.abs(film - expected) > Math.max(JUMP_FRAMES, JUMP_MS * this.rate) : film - last.film > JUMP_FRAMES * 4) { this.rest(film, at); return }
    this.sent.push({ film, at })
    if (this.sent.length > RATE_OVER) this.sent.shift()
    if (this.sent.length < RUNS_AFTER) return
    const first = this.sent[0]!
    this.rate = (film - first.film) / (at - first.at)
    this.base = running ? expected + (film - expected) * PULL : film
    this.baseAt = at
  }

  /** Whether the film runs by itself now: it plays, and was seen to. */
  get running(): boolean { return this.rate > 0 }

  /** Changes across a pause or jump, even when playback resumes before the next draw. */
  get interval(): number { return this.run }

  /**
   * near says whether `film`, read for a picture begun a little later, is still what a picture begun `at` shows,
   * within `ms` of film: not after a pause, a seek either way or a signal that came much later than expected.
   */
  near(film: number, at: number, ms: number, end = Infinity): boolean {
    return this.running && Math.abs(this.read(at, end) - film) <= ms * this.rate
  }

  /** read gives the film frame of a picture begun `at`, never past `end` (the film's last frame). */
  read(at: number, end = Infinity): number {
    return (this.shown = this.forecast(at, end))
  }

  /** An estimate cannot advance the last shown frame. Otherwise a prediction too far
   * ahead would pass its own check because the clock cannot run backwards. */
  forecast(at: number, end = Infinity): number {
    if (this.rate === 0) return this.film
    const film = Math.min(end, this.base + Math.max(0, Math.min(at - this.baseAt, RUNS_ON_MS)) * this.rate)
    // The pull toward a message may step back a hair: a playing film never does.
    return Math.max(this.shown, film)
  }

  /** A normal picture samples the film before placing its objects. Compare at that same
   * distance from the draw, committing the estimate only if this picture will be used. */
  acceptPlacement(film: number, drawAt: number, placing: number, tolerance: number, end: number, interval: number): boolean {
    if (!this.running || this.run !== interval || film < this.shown || film > end) return false
    // The page can send a newer sample during placement. Back up along that same run
    // by at most the placement time. Ordinary forward reads still stop at the base.
    const delta = Math.max(-placing, Math.min(drawAt - placing - this.baseAt, RUNS_ON_MS))
    const expected = Math.min(end, Math.max(this.shown, this.base + delta * this.rate))
    if (Math.abs(expected - film) <= tolerance * this.rate) {
      this.shown = Math.max(this.shown, film)
      return true
    }
    return false
  }

  private rest(film: number, at: number): void {
    this.run++
    this.sent.length = 0
    this.sent.push({ film, at })
    this.rate = 0
    this.base = this.shown = film
  }
}
