// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * autoExposure3d_logic.ts — THE GAME'S AUTO EXPOSURE, as arithmetic (Library
 * docs/research/auto-exposure.md, compute pair of post-process family 1fc4da69).
 *
 * CONFIRMED from the game's shaders: the meter reads the lighting-only image (light without the
 * surfaces' color, red channel), splits the screen into 11 x 7 regions, builds a 64-bucket
 * histogram and a mean per region, takes three percentiles and the mean into a region reference,
 * and sets the exposure (stops, log2) from the regions' weighted geometric and arithmetic means:
 *
 *   L      = r x exposureCompensation                       (pass A, per pixel)
 *   target = -G2 - brightnessSensitivity * (log2(avg + 1e-5) - G2) + uncompensatedExposure + offset
 *
 * CONFIRMED from the exe (Library display-scale.md section 9, 2026-12-03): the CPU fill
 * `0x140595bb4` sets uncompensatedExposure = S (the adapted exposure before the compensation
 * curve) and exposureCompensation = exp2(S - E) = 2^-(C + G); the image holds pvExposure x lum =
 * 2^E x lum, so L = lum x 2^S and the target comes out absolute: -log2(mean lum) - 0.5 at the
 * game's constants. This view's image is NOT exposed, so the caller passes `pixelScale` = 2^S
 * itself and `addStops` = S + offset.
 *
 * The CPU step (`0x140596ca8`): target clamped to the level's stop range, then moved toward,
 * capped at its maximum change per frame (eased by the blend speed only when the level's flags set
 * bit 1); `stepExposure` keeps the eased form (INFERRED for bit-1-clear levels).
 */

/** The game's metering grid: 11 columns, 7 rows. */
export const EXPOSURE_GRID = { cols: 11, rows: 7 } as const
export const EXPOSURE_BUCKETS = 64

export interface ExposureMeterParams {
  percentiles: readonly [number, number, number]
  influences: readonly [number, number, number]
  averageInfluence: number
  histogramBucketScale: number
  /** Weight of the contrast term: 0 meters the geometric mean, 1 the arithmetic mean. */
  brightnessSensitivity: number
  /** Per-pixel multiplier before the histogram (the game's exposureCompensation x pvExposure). */
  pixelScale: number
  /** Stops added to the target (the game's uncompensatedExposure + globalAutoExposureOffset). */
  addStops: number
  /** One weight per region (77); all 1 when absent. */
  regionWeights?: readonly number[]
}

/** The level's adaptation law (its `cfxs` exposure block). */
export interface ExposureLaw {
  minStops: number
  maxStops: number
  maxChangeStops: number
  blendSpeed: number
  /**
   * Whether the step eases at `blendSpeed`: the game eases only when the exposure flags carry bit 1
   * (native cfxs 0x56 / 0x50); otherwise it moves straight toward the target, capped at the maximum
   * change (exe step at 0x140775984). The Forge dwsg blocks store flags 0x0004 (bit 1 clear) with a
   * blend speed of 1.5, which the eased formula turned into NaN (negative base, fractional power):
   * the 12-03 black flashing. Undefined: eases.
   */
  ease?: boolean
  /**
   * The "prevent fluctuation time range" (seconds, INFERRED unit): the hysteresis window over the
   * ring of recent targets (`FluctuationWindow`). Undefined or 0: no window.
   */
  fluctuationSeconds?: number
}

/**
 * The meter's constants, the game's own (Library display-scale.md section 9, CONFIRMED):
 * - `$Globals` is the material `0017f091` (shader `1fc4da69`, referenced by exsh `6b1027af`):
 *   `libtool material 0017f091` c[0] = 0.4 0.5 0.6 4, c[1] = 1 1 1 0, c[2] = 0 -0.5 0 0, so
 *   percentiles 0.4/0.5/0.6, influences 1/1/1, intensityAverageInfluence 0, bucket scale 4,
 *   outputIntensityColorLerp 0, globalAutoExposureOffset -0.5 stops.
 * - brightnessSensitivity is the cfxs `auto_exposure_sensitivity` value (`0x140597096` stores it
 *   from record +0x3c): the engine default cfxs `0000005d` sets 1 (flags 2, used); the base
 *   module's other three set "use default". So the game meters the regions' ARITHMETIC mean.
 * - Region weights: the fill writes 1.0 to all 77 (`0x140595c0b` rep stosd) unless a weight
 *   override is active (state +0x640); the weight texture (srv 17) is not resolved.
 */
export const EXPOSURE_METER_GAME = {
  percentiles: [0.4, 0.5, 0.6] as const,
  influences: [1, 1, 1] as const,
  averageInfluence: 0,
  histogramBucketScale: 4,
  brightnessSensitivity: 1,
}
/** `$Globals.globalAutoExposureOffset` of material 0017f091, in stops. */
export const GLOBAL_AUTO_EXPOSURE_OFFSET = -0.5

/**
 * meterTargetStops — the game's absolute target (stops) for an UNEXPOSED lighting-only image, as
 * the game meters its exposed one: pixels scaled by 2^S, S added back, the -0.5 offset added. `S`
 * is the adapted exposure the frame was drawn at (stops, before the compensation curve); a
 * non-finite S (first meter) iterates the fixed point from 0, since the bucket range and the
 * bucket-0 floor depend on it. `sensitivity` is the level's cfxs auto exposure sensitivity (the
 * default cfxs's 1), `screenBrightness` the cfxs +0x28 stops the CPU adds before its clamp
 * (exe 0x140596e87). Null when nothing is metered.
 */
export function meterTargetStops(lum: ArrayLike<number>, width: number, height: number, S: number, sensitivity = EXPOSURE_METER_GAME.brightnessSensitivity, screenBrightness = 0): { stops: number; lnGeo: number } | null {
  const run = (s: number) =>
    meterExposure(lum, width, height, {
      ...EXPOSURE_METER_GAME,
      brightnessSensitivity: sensitivity,
      pixelScale: 2 ** s,
      addStops: s + GLOBAL_AUTO_EXPOSURE_OFFSET + screenBrightness,
    })
  let s = Number.isFinite(S) ? S : 0
  let m = run(s)
  if (!m) return null
  if (!Number.isFinite(S)) {
    for (let i = 0; i < 4 && m; i++) {
      s = Math.min(Math.max(m.target / Math.LN2, -20), 20)
      m = run(s)
    }
    if (!m) return null
  }
  return { stops: m.target / Math.LN2, lnGeo: m.lnGeo - s * Math.LN2 }
}

/**
 * meterRegionMeans — the mean of the metered light per region of the meter's 11 x 7 grid, from the
 * same `lum` array and the same region split `meterExposure` uses (row 0 at the top, its `Math.floor`
 * boundaries). Pixels that are not finite are skipped, as `meterExposure` skips them; a region with no
 * metered pixel is NaN. The means are in the array's own unit (no pixel scale): the
 * `__it3dMeterCompare` keep gate compares two meterings of one view (docs/FRAME-RATE.md section 0,
 * Round 4), whose ratio a global scale does not move.
 */
export function meterRegionMeans(lum: ArrayLike<number>, width: number, height: number): Float64Array {
  const { cols, rows } = EXPOSURE_GRID
  const out = new Float64Array(cols * rows)
  for (let row = 0; row < rows; row++) {
    const y0 = Math.floor((row * height) / rows)
    const y1 = Math.floor(((row + 1) * height) / rows)
    for (let col = 0; col < cols; col++) {
      const x0 = Math.floor((col * width) / cols)
      const x1 = Math.floor(((col + 1) * width) / cols)
      let sum = 0
      let n = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const v = lum[y * width + x]
          if (!Number.isFinite(v)) continue
          sum += v
          n++
        }
      }
      out[row * cols + col] = n === 0 ? Number.NaN : sum / n
    }
  }
  return out
}

const LAST = EXPOSURE_BUCKETS - 1

/** The luminance at fraction `p` of a region's cumulative histogram, interpolated in its bucket. */
function percentileOf(cum: Float64Array, n: number, p: number, scale: number): number {
  const target = Math.floor(p * n)
  let b = 0
  while (b < EXPOSURE_BUCKETS && cum[b] <= target) b++
  if (b >= EXPOSURE_BUCKETS) return (EXPOSURE_BUCKETS / LAST) * scale
  const before = b > 0 ? cum[b - 1] : 0
  const v = b + (target - before) / (cum[b] - before)
  return (v / LAST) * scale
}

/**
 * meterExposure — the game's target (natural log) for a lighting-only luminance image (`width` x
 * `height`, row-major, row 0 at the top), `lnGeo` and `avg` in the scaled (L) units. Pixels that
 * are not finite are skipped. Null when no pixel is
 * metered. A black region still meters: as in the game, bucket 0's interpolation gives it a level.
 */
export function meterExposure(lum: ArrayLike<number>, width: number, height: number, p: ExposureMeterParams): { target: number; lnGeo: number; avg: number } | null {
  const { cols, rows } = EXPOSURE_GRID
  const bs = p.brightnessSensitivity
  const scale = p.histogramBucketScale
  const [i1, i2, i3] = p.influences
  const ia = p.averageInfluence
  const iSum = i1 + i2 + i3 + ia
  const cum = new Float64Array(EXPOSURE_BUCKETS)
  let sLn = 0
  let sL = 0
  let sW = 0
  for (let row = 0; row < rows; row++) {
    const y0 = Math.floor((row * height) / rows)
    const y1 = Math.floor(((row + 1) * height) / rows)
    for (let col = 0; col < cols; col++) {
      const x0 = Math.floor((col * width) / cols)
      const x1 = Math.floor(((col + 1) * width) / cols)
      cum.fill(0)
      let sum = 0
      let n = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const v = lum[y * width + x]
          if (!Number.isFinite(v)) continue
          const L = v * p.pixelScale
          const t = Math.min(Math.max(L / scale, 0), 1)
          cum[Math.floor(t * LAST)]++
          sum += L
          n++
        }
      }
      const w = p.regionWeights?.[row * cols + col] ?? 1
      if (n === 0 || !(w > 0) || !(iSum > 0)) continue
      for (let b = 1; b < EXPOSURE_BUCKETS; b++) cum[b] += cum[b - 1]
      const lref =
        (percentileOf(cum, n, p.percentiles[0], scale) * i1 +
          percentileOf(cum, n, p.percentiles[1], scale) * i2 +
          percentileOf(cum, n, p.percentiles[2], scale) * i3 +
          (sum / n) * ia) /
        iSum
      if (!(lref > 0)) continue
      sLn += w * Math.log(lref)
      sL += w * lref
      sW += w
    }
  }
  if (sW <= 0) return null
  const lnGeo = sLn / sW
  const avg = sL / sW
  // The game works in log2 (DXIL Log); the same sum in nats is ln 2 times it.
  const target = -lnGeo - bs * (Math.log(avg + 1e-5) - lnGeo) + p.addStops * Math.LN2
  return { target, lnGeo, avg }
}

/** clampTarget — the target (natural log) clamped to the level's stop range, as the CPU step clamps T. */
export function clampTarget(target: number, law: ExposureLaw): number {
  return Math.min(Math.max(target, law.minStops * Math.LN2), law.maxStops * Math.LN2)
}

/** The game's ring of recent targets: 120 entries (Library display-scale.md section 9, CONFIRMED). */
export const FLUCTUATION_RING = 120

/**
 * FluctuationWindow — the game's hysteresis ring (Library display-scale.md section 9, "The CPU
 * step", CONFIRMED from `0x140596e70..0x140596fea`): each clamped target T goes into a 120-entry
 * ring with its time; the exposure moves DOWN only when S exceeds the MAX of the targets within the
 * last "prevent fluctuation time range" (cfxs +0x34, dwsg +0x234: 0.1 on all 31 maps), and UP only
 * when the window's other extreme exceeds S.
 * INFERRED (display-scale.md says so): the range is in seconds, and the other extreme is the MIN.
 * INFERRED (not stated): the target pushed this frame is inside its own window, an entry exactly
 * `range` old still counts, and S equal to an extreme holds.
 */
export class FluctuationWindow {
  private readonly times = new Float64Array(FLUCTUATION_RING)
  private readonly targets = new Float64Array(FLUCTUATION_RING)
  private next = 0
  private count = 0

  /** push records the clamped target `t` (natural log) at time `ms`. */
  push(t: number, ms: number): void {
    this.targets[this.next] = t
    this.times[this.next] = ms
    this.next = (this.next + 1) % FLUCTUATION_RING
    this.count = Math.min(this.count + 1, FLUCTUATION_RING)
  }

  /** clear empties the ring (a snap: the targets of the place the replay left never hold the new one). */
  clear(): void {
    this.count = 0
    this.next = 0
  }

  /**
   * extremes: the min and max of the targets pushed within `rangeMs` of `nowMs` (newest first,
   * at most the ring's 120), or null when none is.
   */
  extremes(nowMs: number, rangeMs: number): { min: number; max: number } | null {
    let min = Number.POSITIVE_INFINITY
    let max = Number.NEGATIVE_INFINITY
    let any = false
    for (let k = 0; k < this.count; k++) {
      const i = (this.next - 1 - k + FLUCTUATION_RING) % FLUCTUATION_RING
      if (nowMs - this.times[i] > rangeMs) break
      const t = this.targets[i]
      if (t < min) min = t
      if (t > max) max = t
      any = true
    }
    return any ? { min, max } : null
  }
}

/**
 * fluctuationAllows — whether the step may move `current` this frame given the window's extremes:
 * down only above the window's max, up only below its min. No window (null): it may.
 */
export function fluctuationAllows(current: number, window: { min: number; max: number } | null): boolean {
  if (!window || !Number.isFinite(current)) return true
  return current > window.max || current < window.min
}

/**
 * stepExposure — the exposure (natural log) after `dtFrames` 60 Hz frames moving toward `target`:
 * the target clamped to the level's range, an eased move at its blend speed, capped at its maximum
 * change per frame. A non-finite `current` (first frame) snaps to the clamped target. `window`: the
 * fluctuation ring's extremes (`FluctuationWindow.extremes`, clamped targets); inside them the
 * exposure holds (`fluctuationAllows`). INFERRED.
 *
 * `capFrames`: the most frames the maximum change may be scaled by. The cap is a rate (the game's
 * maximum change per 60 Hz frame, times `dtFrames` of real time), but a long frame on the screen
 * (a hitch, the first frame after a resting pause) must not jump more than one game frame's change:
 * the screen passes 1. The export steps by its file frames' match time and passes nothing.
 */
export function stepExposure(current: number, target: number, law: ExposureLaw, dtFrames: number, window: { min: number; max: number } | null = null, capFrames = Number.POSITIVE_INFINITY): number {
  const ln2 = Math.LN2
  const clamped = clampTarget(target, law)
  if (!Number.isFinite(current)) return clamped
  if (!fluctuationAllows(current, window)) return current
  const dt = Math.max(dtFrames, 0)
  // An eased step at a blend speed outside (0, 1] has no meaning (1 - s < 0 to a fractional power
  // is NaN): clamp it, so no level value can make the exposure non-finite.
  const s = Math.min(Math.max(law.blendSpeed, 0), 1)
  const desired = law.ease === false ? clamped : current + (clamped - current) * (1 - (1 - s) ** dt)
  const cap = law.maxChangeStops * ln2 * Math.min(dt, capFrames)
  return current + Math.min(Math.max(desired - current, -cap), cap)
}

/** smoothEase: 3u^2 - 2u^3 on [0, 1] (clamped outside), zero slope at both ends. */
export function smoothEase(u: number): number {
  const x = Math.min(Math.max(u, 0), 1)
  return x * x * (3 - 2 * x)
}

/**
 * TargetEase — the screen's metered target made continuous. The game meters every frame, so the
 * target its step chases moves frame by frame; the screen meters every few hundred ms, so its raw
 * target jumps, and a capped step (0.1 stop per frame on the dwsg maps, no easing) then moves in a
 * few frames and holds until the next reading: a stair. Each new reading is eased in from the value
 * shown at that moment over `durationMs` (about one meter interval, so one interval of latency) with
 * `smoothEase`, so the target has no jump and no kink in slope when a reading lands.
 */
export class TargetEase {
  private from = Number.NaN
  private to = Number.NaN
  private startMs = 0
  private durationMs = 1

  /** reset: the target is `t` from now on, no easing (first reading, a seek's snap). */
  reset(t: number): void {
    this.from = t
    this.to = t
  }

  /** land: a new reading `t` at `nowMs`, eased in from the current value over `durationMs`. */
  land(t: number, nowMs: number, durationMs: number): void {
    if (!Number.isFinite(this.to)) {
      this.reset(t)
      return
    }
    this.from = this.at(nowMs)
    this.to = t
    this.startMs = nowMs
    this.durationMs = Math.max(durationMs, 1)
  }

  /** at: the eased target at `nowMs` (NaN before any reading). */
  at(nowMs: number): number {
    if (!Number.isFinite(this.from)) return this.to
    return this.from + (this.to - this.from) * smoothEase((nowMs - this.startMs) / this.durationMs)
  }
}
