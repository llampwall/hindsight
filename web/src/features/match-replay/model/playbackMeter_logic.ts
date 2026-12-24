// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * playbackMeter_logic.ts — the film's playback rate, measured on the 3D view's render loop.
 *
 * Pure module (neither React nor three.js). The loop records each drawn frame (wall-clock time and
 * the film frame it showed) into a fixed ring, without allocating; the corner meter reads it four
 * times a second over the last second:
 *  - displayed frames per second (what the screen actually shows of the film),
 *  - frame time, average and worst,
 *  - the real-time ratio: film seconds advanced per wall-clock second (the playback loop advances
 *    the film by wall-clock time, `usePlaybackLoop`, so a slow render skips film frames rather than
 *    slowing the film: the ratio stays at the playback speed and the displayed rate drops).
 */

/** The ring's size: more than one second of frames at 240 frames/s. */
const RING = 512
/** The window the reading covers (ms). */
export const METER_WINDOW_MS = 1000
/** A larger gap between two frames: the tab was hidden or the view stopped, the window restarts. */
const GAP_MS = 1000
/** The weight of a new measurement in the smoothed script time. */
const SCRIPT_SMOOTHING = 0.1
/**
 * A slow frame: an interval that missed the 60 fps frame (16.7 ms). rAF intervals land on the
 * display's refresh (16.7, 25, 33.3 ms at 120 Hz) with a little jitter, so an on-time frame
 * measures 16.6-16.8 ms: the line sits between the 60 fps frame and the next refresh step.
 */
const SLOW_FRAME_MS = 20

/**
 * A scratch buffer for `readPlayback`'s percentiles, reused across readings so sorting the
 * window's intervals allocates nothing. Safe because each reading sorts and consumes it
 * synchronously before returning; JS has no mid-call reentrancy.
 */
const scratch = new Float64Array(RING)

export interface PlaybackMeter {
  times: Float64Array
  frames: Float64Array
  /** Whether the frame recorded at this slot was drawn while the auto exposure meter also drew its lighting-only image (1) or not (0). */
  metered: Uint8Array
  /** The next slot written. */
  head: number
  /** How many slots hold a sample of the current run (at most `RING`). */
  count: number
  /** The script time of one frame (scene setup and draw submission), smoothed, in ms. */
  scriptMs: number
}

export function newPlaybackMeter(): PlaybackMeter {
  return { times: new Float64Array(RING), frames: new Float64Array(RING), metered: new Uint8Array(RING), head: 0, count: 0, scriptMs: 0 }
}

/**
 * recordFrame notes a drawn frame at `nowMs` showing film frame `filmFrame` (fractional). `metered`
 * marks the frame whose draw also included the auto exposure meter's extra render
 * (`AutoExposure3d.justMetered`, read by the caller right before this call); defaults to false for
 * callers that do not track it.
 */
export function recordFrame(m: PlaybackMeter, nowMs: number, filmFrame: number, metered = false): void {
  if (m.count > 0) {
    const last = m.times[(m.head - 1 + RING) % RING]
    if (!(nowMs > last) || nowMs - last > GAP_MS) m.count = 0
  }
  m.times[m.head] = nowMs
  m.frames[m.head] = filmFrame
  m.metered[m.head] = metered ? 1 : 0
  m.head = (m.head + 1) % RING
  m.count = Math.min(m.count + 1, RING)
}

/** recordScript notes one frame's script time (ms) into the smoothed average. */
export function recordScript(m: PlaybackMeter, ms: number): void {
  if (!(ms >= 0)) return
  m.scriptMs += (ms - m.scriptMs) * SCRIPT_SMOOTHING
}

export interface PlaybackReading {
  /** Frames drawn per second over the window. */
  displayedFps: number
  /** Average and worst time between two drawn frames (ms). */
  frameMsAvg: number
  frameMsWorst: number
  /** The 95th and 99th percentile frame time of the window (ms): what Jordan feels, not the average. */
  frameMsP95: number
  frameMsP99: number
  /** Intervals over the 60 fps budget (`SLOW_FRAME_MS`), as a count and as a fraction of the window. */
  slowFrames: number
  slowShare: number
  /** Film seconds advanced per wall-clock second: 1 at normal speed in real time, 0 paused. */
  realtime: number
  /** Smoothed script time per frame (ms). */
  scriptMs: number
  /** Average interval of frames the auto exposure meter also drew during; null without any in the window. */
  meterFrameMs: number | null
  /** Average interval of the other frames; null without any in the window. */
  otherFrameMs: number | null
}

/** percentile reads the value at rank `p` (0..1) of `sorted`'s first `n` ascending entries. */
function percentile(sorted: Float64Array, n: number, p: number): number {
  const idx = Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))
  return sorted[idx]
}

/**
 * readPlayback reads the last `METER_WINDOW_MS` of frames for a film of `filmFps` frames per
 * second; null with fewer than two intervals, or when the last frame is older than the gap at
 * `nowMs` (the loop stopped).
 */
export function readPlayback(m: PlaybackMeter, filmFps: number, nowMs: number): PlaybackReading | null {
  if (m.count < 3) return null
  const latest = (m.head - 1 + RING) % RING
  const tLatest = m.times[latest]
  if (nowMs - tLatest > GAP_MS) return null
  let oldest = latest
  let worst = 0
  let intervals = 0
  let slowFrames = 0
  let meterSum = 0
  let meterCount = 0
  let otherSum = 0
  let otherCount = 0
  for (let k = 1; k < m.count; k++) {
    const i = (latest - k + RING) % RING
    if (tLatest - m.times[i] > METER_WINDOW_MS) break
    const newer = oldest
    const dt = m.times[newer] - m.times[i]
    if (dt > worst) worst = dt
    if (dt > SLOW_FRAME_MS) slowFrames++
    if (m.metered[newer]) {
      meterSum += dt
      meterCount++
    } else {
      otherSum += dt
      otherCount++
    }
    scratch[intervals] = dt
    oldest = i
    intervals++
  }
  if (intervals < 2) return null
  const span = tLatest - m.times[oldest]
  const film = m.frames[latest] - m.frames[oldest]
  const frameMsAvg = span / intervals
  const sorted = scratch.subarray(0, intervals)
  sorted.sort()
  return {
    displayedFps: (intervals * 1000) / span,
    frameMsAvg,
    frameMsWorst: worst,
    frameMsP95: percentile(sorted, intervals, 0.95),
    frameMsP99: percentile(sorted, intervals, 0.99),
    slowFrames,
    slowShare: slowFrames / intervals,
    realtime: filmFps > 0 ? film / filmFps / (span / 1000) : 0,
    scriptMs: m.scriptMs,
    meterFrameMs: meterCount > 0 ? meterSum / meterCount : null,
    otherFrameMs: otherCount > 0 ? otherSum / otherCount : null,
  }
}
