// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * autoExposure3d.ts — THE GAME'S AUTO EXPOSURE, RUN ON THE VIEW (the arithmetic:
 * `autoExposure3d_logic`).
 *
 * At most every `METER_MS` of wall time the scene is drawn once more, small (`METER_W` x `METER_H`),
 * as its lighting-only image (`BakedLight.setLightingOnly`: the diffuse light each surface
 * receives, without its color), read back through a fenced pixel buffer without stalling the
 * frame (`startRead`, `poll`; the next metering waits for it), and metered as the game
 * meters it (red channel, 11 x 7 regions).
 *
 * WHAT IS COUNTED (`meteredLight`). Every pixel something drew into the image, lit surface or
 * emitter: an emitter carries the luminance of its own light at the game's radiance, in the view's
 * light units (`emitterMeter3d`: color x force, never the stand-in's compressed level; for the
 * holographic signs, their whole raw light, `signMask3d`), added to the light it receives; a
 * see-through glow adds it with its own blend. INFERRED (decoder's DXIL read, shbc 06434015 and
 * 79ef4e0a): every emissive pass writes pvExposure x lum(raw) into its second target, and that target
 * is what the game's meter histograms, so a room with a bright sign meters brighter and exposes
 * darker. Skipped: bare metal and what nothing drew (alpha 0: the cleared background), and the
 * procedural sky, left out of the meter's draw altogether (`meter`'s `sky`, hidden for it). A map
 * that draws the scenario's painted dome (`skyDome3d`, Live Fire) meters it: the game's forward
 * layers write lumH(L) with their alpha into the lighting-only target, uncapped (CONFIRMED writer
 * side, Library sky-radiance.md section 5), so its sky counts like any other light given off.
 * A map whose atmosphere draws 01d297dc's sky layer (every Forge canvas) meters that layer over the
 * sky's pixels at auto_exposure_scalar x lumH (`meterSkyLayer`, CONFIRMED from the listing: the
 * layer's second target), as the game's meter sees it.
 *
 * On the screen each new target is eased in over about one meter interval (`TargetEase`: the game
 * meters every frame, so its target never jumps), and the step's cap is a rate on the wall clock,
 * never more than one game frame's maximum change in one drawn frame.
 * Between meterings the exposure moves toward the last target by the level's law (`cfxs`: its
 * stop range, maximum change and blend speed, `levelupExposure`) on the wall clock, through the game's
 * fluctuation window (`FluctuationWindow`: it moves only outside the extremes of the last
 * "prevent fluctuation time range" of targets, dwsg +0x234), and snaps when
 * the replay jumps (a seek), to the first target metered at the new place (`exposure`). `UNIT_OFFSET` converts this view's light units to the game's; the
 * level's stored exposure is not part of the target (the game's metering does not read it).
 *
 * No exposure compensation is added after the clamp: it is 0 stops on all 31 maps and canvases
 * (the dwsg curve at root +0x25C/+0x260 is constant 0, and the game never evaluates the LigS cfxs's
 * compensation curve; Library look-audit-exposure.md "Dig M-exposure", CONFIRMED). The LigS curve
 * onyx added until 2026-12-04 (-0.67 to -1.87 stops on Live Fire) is deleted.
 */
import * as THREE from 'three'

import { meterSkyLayer } from './atmosphere3d'
import { clampTarget, FluctuationWindow, meterTargetStops, stepExposure, TargetEase, type ExposureLaw } from './autoExposure3d_logic'
import { noteGpuRead } from './gpuReads3d'
import { MeterAnswer, meterLandBuffer, unpackMeter } from './meterAnswer3d'
import { isSkyDome, setSkyDomeMeter } from './skyDome3d'

/** The metered image: 16:9, 192 x 108 (about 17 x 15 pixels per region). Exported for the region grid's readers (`meterRegionMeans`, `__it3dMeterCompare`). */
export const METER_W = 192
export const METER_H = 108
/**
 * One metering at most every this many ms of wall time (was every 6th drawn frame, 100 ms at 60 Hz):
 * on the wall clock so a faster display does not meter more often, and a paused, orbited view still
 * adapts. 250 ms since 2026-11-28: a metering costs ~5.2 ms of main thread (the scene drawn once
 * more, ~350 draws), and at 100 ms it was in 70 of the 155 slowest frames of a 25 s capture; the
 * exposure eases toward the target between meterings, so it settles at the same value.
 * The one knob for the meter's cadence: the screen's target eases over the same interval
 * (`TargetEase`, `easeTarget`), so a longer one adds latency but no steps. Never below 250 ms.
 */
const METER_MS = 250
/**
 * How long a due metering may wait for a frame without the film tick (`filmTick3d`): 94% of the
 * slow frames of the 2026-11-29 Streets profile were tick frames and 30% were metered, so the two
 * are kept apart. Above ~64 fps a tickless frame comes within a frame or two; at 60 fps every frame
 * ticks, and the metering runs on the first frame past this wait (every ~350 ms instead of 250).
 */
const METER_WAIT_MS = 100

/**
 * meteredLight: the light the meter counts for a pixel of the lighting-only image (red `r`, alpha
 * `a`), NaN for one it skips. Alpha is the emission mark (`emissionMark3d`: 1 a lit surface, up to 2
 * light given off), plus what see-through glows blended over it; 0 is bare metal or nothing drawn.
 * The procedural sky is not in the image (`meter`'s `sky`); a painted dome is, at its coverage.
 */
export function meteredLight(r: number, a: number): number {
  if (!(a > 0.01)) return Number.NaN // undrawn: not metered
  // A drawn pixel that is not finite (a degenerate effect writing Inf or NaN) must not poison the
  // meter: the game's histogram saturates its input (saturate(L / 4), listing 1fc4da69 pass A), which
  // sends +Inf to the top bucket and NaN to bucket 0. Match that instead of latching a NaN exposure.
  if (Number.isNaN(r)) return 0
  if (r === Number.POSITIVE_INFINITY) return 1e6
  return r
}

/** meterDue: whether a metering draws now, `sinceMs` after the last, on a film-tick frame or not. */
export function meterDue(sinceMs: number, tickFrame: boolean): boolean {
  return sinceMs >= METER_MS && (!tickFrame || sinceMs >= METER_MS + METER_WAIT_MS)
}
/** A replay jump longer than this (ms of match time) is a seek: the exposure snaps. */
const SEEK_MS = 1500

/**
 * The view's light unit against the game's, in natural log: game light = this view's light x
 * exp(UNIT_OFFSET). A FOOTAGE FIT Jordan accepted (2026-11-25, his Recharge Forge frames; -1.282
 * with Recharge's stored exposure, -1.282 + ln 2 since 2026-11-29); its data equivalent is BLOCKED
 * (Library display-scale.md sections 5-6). It is applied AFTER the level's clamp (`drawnExposure`),
 * and the meter sees the light in the game's unit (`measure`: the image times exp(UNIT_OFFSET)), so
 * the game's exposure E, its clamp and the histogram's [0, 4] window are the game's own; an
 * unclamped frame's drawn exposure does not depend on it. Zeroed for round 16 (2026-12-03), which
 * brightened every clamped frame by 0.589 nat (Live Fire 45 s, Aquarius): restored.
 */
export const UNIT_OFFSET = -1.282 + Math.LN2

/**
 * viewPvExposure — the game's pvExposure of the frame being drawn (`AutoExposure3d.pvExposure`), for
 * a program that reads pvExposure as a value rather than as the view's multiplier (the Strongholds
 * wall's camExp, `strongholdWall3d`). Shared as a uniform object; the scene sets it once per frame
 * (`replayScene3d`). NaN while the view has no game exposure (level exposure off, or before the
 * first metering).
 */
export const viewPvExposure: { value: number } = { value: Number.NaN }

/** A level's adaptation, as `levelupExposure` publishes it. */
export interface LevelAdaptation {
  stops: number
  min: number
  max: number
  maxChange: number
  blendSpeed: number
  /** False when the exposure flags lack bit 1: the game steps without easing (`ExposureLaw.ease`). */
  ease?: boolean
  /**
   * The meter's brightnessSensitivity: the level's cfxs auto exposure sensitivity (+0x3C, the
   * default cfxs 0000005d's 1 under "use default"; `levelupExposure.sensitivity`, BuildFormat 124).
   * Undefined (no export, an older one): the default cfxs's 1.
   */
  sensitivity?: number
  /**
   * Stops added to the metered target before the clamp: the cfxs auto-exposure screen brightness
   * (+0x28, `levelupExposure.targetLuminance`; exe 0x140596e87: target = B+0x18 + view+0x54).
   */
  screenBrightness?: number
  /**
   * The level's stored exposure (cfxs +0x14, stops) when its flags lack bit 2 ("auto-adjust
   * target"): the game then takes it as the exposure with no meter (exe `0x140596e70`: T = B+4;
   * `0x140596e81` bit 2 clear skips the B+0x18 + view+0x54 target; `0x140596e93..0x140596e9c` clamps
   * T to [B+0x10, B+0x14]; `0x140596f3c` -> `0x140597b9c` stores S = T directly, no step). Then
   * E = S (compensation 0), UNIT_OFFSET after, as for every level. Undefined: metered.
   */
  fixedStops?: number
  /**
   * The "prevent fluctuation time range" (seconds, INFERRED unit): the dwsg block's +0x234
   * (`levelupSky.cameraFx.fluctuationRange`, 0.1 on all 31 maps, Library look-audit-exposure.md),
   * copied unconditionally by 0x14092d044. Undefined (the LigS fallback, which exports no such
   * field): no hysteresis window.
   */
  fluctuationRange?: number
}

/** The default cfxs `0000005d`'s auto exposure sensitivity (Library display-scale.md section 9). */
export const DEFAULT_SENSITIVITY = 1

/**
 * The engine's default exposure block: 15 distinct cfxs, one per level, store these same values
 * (fo11_blank, fo13_frost, fo08_wetland, ctf_breaker, ...; Library auto-exposure.md census,
 * CONFIRMED). A map whose structure names no cfxs (the Forge canvas fo09_academy, Vacancy) meters
 * by it (INFERRED: what the engine falls back to is not traced), and so does an export written
 * before the speed fields were carried (`maxChange`, `blendSpeed`). Every map auto-exposes.
 */
export const DEFAULT_ADAPTATION: LevelAdaptation = { stops: 0, min: 0, max: 4, maxChange: 0.04, blendSpeed: 0.1 }

/**
 * readLevelAdaptation reads `levelupExposure` from the map's scene extras. A map without one, or a
 * field missing or malformed, takes the engine default (`DEFAULT_ADAPTATION`), never no metering.
 * `levelupExposure.compensation` (the LigS curve) is not read: the game never evaluates it.
 */
export function readLevelAdaptation(extras: unknown): LevelAdaptation {
  const x = extras as { levelupExposure?: Record<string, unknown>; levelupSky?: { cameraFx?: Record<string, unknown> } } | null
  const level = readLevelExposure(x?.levelupExposure)
  // Every map, native or Forge, meters on its dwsg's Dynamic Camera FX block, not the LigS cfxs:
  // the per-view override 0x140657520 -> 0x1406575dc, filled by the copier 0x14092d044 from dwsg
  // +0x204, is on whenever the level's sred sets the Enable DWS bit (levl +0x8BC -> sred +0x12,
  // bit 1; exe 0x140c19ee4 / 0x145247ca1), and all 31 maps set it (Library
  // look-audit-exposure.md Q1, CONFIRMED). The LigS cfxs stays the fallback for an export without
  // the block (BuildFormat < 125, or a dwsg whose sky values were refused). The dwsg's own
  // compensation function (+0x25C/+0x260) is constant 0 on all 31 maps, so no compensation is added.
  const cfx = x?.levelupSky?.cameraFx
  return cfx ? applyDwsgCameraFx(level, cfx) : level
}

/**
 * applyDwsgCameraFx lays a dwsg Dynamic Camera FX block (`levelupSky.cameraFx`) over the level's
 * adaptation as the copier 0x14092d044 does: the exposure block (source +0x0c..+0x30: flags,
 * exposure, maximum change, blend speed, min, max, screen brightness, offset) unconditionally,
 * then, only when the exposure lock (+0x08) is 0 (`0x14092d077..0x14092d091`), the sensitivity
 * (+0x38) and the rest. Its compensation function (root +0x25C/+0x260) is constant 0 on all 31
 * maps (Library look-audit-exposure.md "Dig M-exposure", CONFIRMED), so it adds nothing. A
 * malformed block leaves the level as is.
 */
export function applyDwsgCameraFx(level: LevelAdaptation, cfx: Record<string, unknown>): LevelAdaptation {
  const n = (k: string) => (typeof cfx[k] === 'number' && Number.isFinite(cfx[k]) ? (cfx[k] as number) : null)
  const exposure = n('exposure')
  const min = n('min')
  const max = n('max')
  if (exposure === null || min === null || max === null || !(max > min) || typeof cfx.autoTarget !== 'boolean') return level
  const stops = exposure + (n('offset') ?? 0)
  const unlocked = Math.abs(n('lock') ?? 0) <= 0.0001
  return {
    ...level,
    stops, min, max,
    maxChange: n('maxChange') ?? level.maxChange,
    blendSpeed: n('blendSpeed') ?? level.blendSpeed,
    // The dwsg blocks' exposure flags are 0x0004 on fo08/fo11/fo13 (bit 1 clear, CONFIRMED in the
    // decode, Library display-scale.md section 9): the game steps them without easing.
    ease: typeof cfx.flags === 'number' ? ((cfx.flags as number) & 2) !== 0 : false,
    sensitivity: unlocked ? (n('sensitivity') ?? level.sensitivity) : level.sensitivity,
    screenBrightness: cfx.autoTarget ? (n('targetLuminance') ?? 0) : undefined,
    fixedStops: cfx.autoTarget ? undefined : exposure,
    fluctuationRange: n('fluctuationRange') ?? level.fluctuationRange,
  }
}

function readLevelExposure(e: Record<string, unknown> | undefined): LevelAdaptation {
  if (!e) return DEFAULT_ADAPTATION
  const n = (k: string) => (typeof e[k] === 'number' && Number.isFinite(e[k]) ? (e[k] as number) : null)
  const stops = n('exposure') ?? DEFAULT_ADAPTATION.stops
  let min = n('min') ?? DEFAULT_ADAPTATION.min
  let max = n('max') ?? DEFAULT_ADAPTATION.max
  if (!(max > min)) ({ min, max } = DEFAULT_ADAPTATION)
  return {
    stops: stops + (n('offset') ?? 0), min, max,
    maxChange: n('maxChange') ?? DEFAULT_ADAPTATION.maxChange,
    blendSpeed: n('blendSpeed') ?? DEFAULT_ADAPTATION.blendSpeed,
    sensitivity: n('sensitivity') ?? undefined,
    // The CPU adds B+0x18 only on the adaptive path (flags bit 2, "auto-adjust target"; exe
    // 0x140596e81..0x140596e8c): a bit-2-clear level (Aquarius 0x50, +0x28 = 1) never adds it.
    screenBrightness: e.autoTarget === true ? (n('targetLuminance') ?? undefined) : undefined,
    // Bit 2 clear (an export that says so: Recharge, Aquarius 0x50): the stored exposure B+4 =
    // cfxs +0x14 alone (the +0x2C offset is not in that branch), no meter.
    fixedStops: e.autoTarget === false ? stops : undefined,
  }
}

export class AutoExposure3d {
  private readonly target3d = new THREE.WebGLRenderTarget(METER_W, METER_H, { type: THREE.FloatType, depthBuffer: true })
  private readonly pixels = new Float32Array(METER_W * METER_H * 4)
  private readonly lum = new Float32Array(METER_W * METER_H)
  /** `lum` in the game's light unit (x exp(UNIT_OFFSET)), what the meter reads. */
  private readonly gameLum = new Float32Array(METER_W * METER_H)
  private readonly law: ExposureLaw
  /** `UNIT_OFFSET`, added after the clamp (`drawnExposure`). */
  private readonly unitOffset: number
  /** The readback's pixel buffer and the fence of the read in flight (`startRead`, `poll`). */
  private pbo: WebGLBuffer | null = null
  private sync: WebGLSync | null = null
  /** The screen's meter read on another thread (`meterAnswer3d`); the export and a browser without it read the buffer. */
  private readonly answer = new MeterAnswer(this.target3d.texture, METER_W, METER_H)
  /** The number of the draw the other thread is reading, 0 for none. */
  private handed = 0
  private gl: WebGL2RenderingContext | null = null
  /** Wall time (ms) of the last metering draw; -Infinity before the first, so the first frame meters. */
  private lastMeterMs = Number.NEGATIVE_INFINITY
  private target: number | null = null
  /** The non-adaptive level's stored exposure (natural log), or null when the level meters. */
  private readonly fixedTarget: number | null
  /**
   * The meter draws, numbered (`drawMeter`), the number of the one in flight and of the last
   * landed (`land`), and the first number drawn after the screen's last seek (`exposure`): a meter
   * numbered below it was drawn at the place the replay left, so it never sets the exposure.
   */
  private meterDraws = 0
  private inFlightDraw = 0
  private landedDraw = 0
  private freshFrom = 0
  /** A seek is waiting for its first fresh meter: the exposure snaps to it when it lands. */
  private snapOnFresh = false
  /** The level's meter sensitivity and screen brightness (stops), `LevelAdaptation`. */
  private readonly sensitivity: number
  private readonly screenBrightness: number
  private current = Number.NaN
  /** The game's ring of recent clamped targets (`FluctuationWindow`), one push per stepped frame. */
  private readonly ring = new FluctuationWindow()
  /**
   * The screen's eased target (`easeTarget`): `targetSeq` counts the readings `measure` stored,
   * `easedSeq` the last one eased in, at wall time `lastLandMs`.
   */
  private readonly ease = new TargetEase()
  private targetSeq = 0
  private easedSeq = 0
  private lastLandMs = Number.NaN
  private lastWall = Number.NaN
  private lastMatchMs = Number.NaN
  /** The last metered geometric-mean light (natural log), for calibration. */
  lastLnGeo: number | null = null
  /**
   * Whether the last `meter` call actually drew the lighting-only image (one draw every
   * `METER_MS`), as against a frame that only polled a read already in flight or skipped
   * metering entirely. Read by the playback meter (`playbackMeter_logic`) to split frame time
   * between metered and ordinary frames.
   */
  justMetered = false

  constructor(level: LevelAdaptation) {
    this.law = { minStops: level.min, maxStops: level.max, maxChangeStops: level.maxChange, blendSpeed: level.blendSpeed, ease: level.ease, fluctuationSeconds: level.fluctuationRange }
    // No per-map term: the stored exposure (cfxs +0x14, cbCalcExposureParameters.
    // uncompensatedExposure) is not read by the game's metering (exposure-cpu.md). Until
    // 2026-11-29 it was added here, and Streets' +3 pinned the view at its +3 ceiling.
    // UNIT_OFFSET is applied AFTER the level's clamp (`exposure`, `stepFrame`): the clamp bounds the
    // game's E in its stops, and UNIT_OFFSET is this view's one global scene-to-display factor
    // (Jordan's Forge frames). Until 2026-11-30 it was inside the target, so a map pinned at its
    // floor (Vacancy, Breaker: min 0) lost it, and its sunlit surfaces clipped. The game's own E
    // never goes below 0 on those maps (Library alt-exposure.md, CONFIRMED), and its chain with raw
    // tag values clips every sunlit surface on every map (tonemap-port.md 3e40cf86): the factor
    // that differs is outside E. Where the meter is not clamped (Recharge's fit), nothing changes.
    this.unitOffset = UNIT_OFFSET
    this.sensitivity = level.sensitivity ?? DEFAULT_SENSITIVITY
    this.screenBrightness = level.screenBrightness ?? 0
    // A non-adaptive level's exposure is known before any meter: its stored value (clamped by
    // `stepExposure` to the range, as the exe clamps it).
    this.fixedTarget = level.fixedStops !== undefined ? level.fixedStops * Math.LN2 : null
    this.target = this.fixedTarget
  }

  /**
   * drawnExposure — the natural-log exposure for a frame at `this.current` (the adapted exposure
   * after the level's clamp and step) plus `UNIT_OFFSET`. The game's exposure compensation is 0
   * stops on every map, so E is the adapted exposure itself.
   */
  private drawnExposure(): number {
    return this.current + this.unitOffset
  }

  /**
   * meter draws the lighting-only image of this frame (at most every `METER_MS` of wall time, one
   * readback in flight at most) and meters it when the read lands. `lightingOnly` switches the
   * grafted materials (`BakedLight.setLightingOnly`). `tickFrame`: this frame runs the film tick,
   * so a due metering waits up to `METER_WAIT_MS` for a frame that does not (`meterDue`). `sky`:
   * the procedural sky (`ciel3d`) is hidden for the meter's draw and not metered; the scenario's
   * painted dome (`skyDome3d`) is metered as the game meters it, its forward layers at lumH(L) with
   * their coverage, uncapped, its opaque base left out (`setSkyDomeMeter`).
   */
  meter(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, lightingOnly: (on: boolean) => void, tickFrame = false, nowMs = performance.now(), sky: THREE.Object3D | null = null): void {
    this.justMetered = false
    if (this.handed !== 0) return
    if (this.sync) {
      this.poll()
      return
    }
    if (!meterDue(nowMs - this.lastMeterMs, tickFrame)) return
    this.lastMeterMs = nowMs
    this.justMetered = true
    const away = !meterLandBuffer() && this.answer.usable(renderer)
    this.drawMeter(renderer, scene, camera, lightingOnly, sky, away ? 'away' : 'buffer')
  }

  /**
   * meterFrame meters like `meter`, without the wall-clock interval: it reads out a meter in
   * flight (its read would be overwritten, both buffer and fence, by the new one) and then draws
   * this frame's lighting-only image and starts its readback, every call. For the export, which
   * meters every file frame on MATCH time (a wall-clock interval would meter more or fewer file
   * frames with the machine's load).
   */
  meterFrame(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, lightingOnly: (on: boolean) => void, sky: THREE.Object3D | null = null): void {
    this.justMetered = false
    this.landRead()
    this.handed = 0 // the screen's own reading, of an older frame: not the file's
    this.justMetered = true
    this.drawMeter(renderer, scene, camera, lightingOnly, sky)
  }

  /**
   * landRead lands a meter in flight and meters it, a blocking read out: a WebGL 2 fence only
   * reports SIGNALED when control returns to the event loop, so it cannot be spun on from within
   * one task; `getBufferSubData` before the fence passes stalls until the copy is done, which is
   * the wait. The export lands every file frame's own meter this way, right after drawing it, so
   * the target a frame steps toward never depends on GPU timing. No read in flight: nothing to do.
   */
  landRead(): void {
    if (this.sync) this.land(this.sync)
  }

  /**
   * debugMeter — the `window.__it3dMeterCompare` keep gate's read (docs/FRAME-RATE.md section 0,
   * Round 4): draws this frame's lighting-only image and reads it back with a blocking read
   * (`getBufferSubData` before the copy passes stalls until it is done, as `landRead` waits),
   * metering it with the same `meterTargetStops` the screen's meter uses. The meter's own state is
   * never touched: no target pushed, `lastMeterMs` unmoved, the draw numbering and any read in flight
   * (its pixel buffer and fence) left alone — the read goes through a pixel buffer made and freed
   * here. Returns the stops (null when nothing meters, as `meterTargetStops`) and the metered light
   * per pixel in this view's unit, row 0 at the top, as `measure` fills `lum`.
   */
  debugMeter(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, lightingOnly: (on: boolean) => void, sky: THREE.Object3D | null = null): { stops: number | null; lum: Float32Array } {
    const gl = renderer.getContext() as WebGL2RenderingContext
    const previousTarget = renderer.getRenderTarget()
    const clearAlpha = renderer.getClearAlpha()
    const background = scene.background
    const skyShown = sky?.visible ?? false
    const dome = sky !== null && isSkyDome(sky)
    const pixels = new Float32Array(METER_W * METER_H * 4)
    const lum = new Float32Array(METER_W * METER_H)
    let pbo: WebGLBuffer | null = null
    lightingOnly(true)
    try {
      scene.background = null
      if (dome) setSkyDomeMeter(sky, true)
      else if (sky) sky.visible = false
      renderer.setClearAlpha(0)
      renderer.setRenderTarget(this.target3d)
      renderer.clear()
      renderer.render(scene, camera)
      meterSkyLayer(renderer, camera)
      pbo = gl.createBuffer()
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo)
      gl.bufferData(gl.PIXEL_PACK_BUFFER, pixels.byteLength, gl.STREAM_READ)
      gl.readPixels(0, 0, METER_W, METER_H, gl.RGBA, gl.FLOAT, 0)
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels) // the blocking read: stalls until the copy is done
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    } finally {
      lightingOnly(false)
      if (dome) setSkyDomeMeter(sky, false)
      if (sky) sky.visible = skyShown
      scene.background = background
      renderer.setClearAlpha(clearAlpha)
      renderer.setRenderTarget(previousTarget)
      if (pbo) gl.deleteBuffer(pbo)
    }
    for (let y = 0; y < METER_H; y++) {
      // Rows come bottom first; the meter wants row 0 at the top (as `measure`).
      const src = (METER_H - 1 - y) * METER_W
      for (let x = 0; x < METER_W; x++) {
        const i = (src + x) * 4
        lum[y * METER_W + x] = meteredLight(pixels[i], pixels[i + 3])
      }
    }
    let stops: number | null
    if (this.fixedTarget !== null) stops = this.fixedTarget / Math.LN2 // the level runs no meter (`measure`)
    else {
      // The same S the screen's meter would use (`measure`): the exposure the view is drawn at, NaN
      // on a snap's first fresh meter (the fixed point iterates from 0).
      const S = this.snapOnFresh ? Number.NaN : this.current / Math.LN2
      const k = Math.exp(UNIT_OFFSET)
      const gameLum = new Float32Array(lum.length)
      for (let i = 0; i < lum.length; i++) gameLum[i] = lum[i] * k
      const m = meterTargetStops(gameLum, METER_W, METER_H, S, this.sensitivity, this.screenBrightness)
      stops = m && Number.isFinite(m.stops) ? m.stops : null
    }
    return { stops, lum }
  }

  /**
   * stepFrame: the multiplier for the file frame about to be drawn, on the export's clock:
   * the exposure moved toward the last metered target by the same law as `exposure`, on MATCH
   * time (`dtFrames` of the level's 60 Hz frames, never the wall clock). It never polls: only a
   * meter the caller landed (`landRead`) enters, so the result does not depend on whether a fence
   * happened to pass (review of 4a4abe12). null before the first metering lands (the
   * caller keeps the level's fixed exposure, as the screen does).
   */
  stepFrame(matchMs: number, dtFrames: number): number | null {
    if (this.target === null) return null
    const seek = Number.isFinite(this.lastMatchMs) && Math.abs(matchMs - this.lastMatchMs) > SEEK_MS
    this.step(seek, this.target, Math.max(dtFrames, 0), matchMs)
    this.lastMatchMs = matchMs
    return Math.exp(this.drawnExposure())
  }

  /**
   * step moves `current` one frame toward `target` (`stepExposure`) through the game's fluctuation
   * window: the clamped target goes into the ring at `clockMs` (the screen's wall clock, the
   * export's match clock), and the exposure moves only outside the window's extremes. A snap (`snap`,
   * or no exposure yet) empties the ring first. INFERRED: the game pushes one target per frame it
   * meters, and onyx meters every `METER_MS`, so between meterings the last target is pushed again.
   */
  private step(snap: boolean, target: number, dtFrames: number, clockMs: number, capFrames = Number.POSITIVE_INFINITY): void {
    if (snap || !Number.isFinite(this.current)) this.ring.clear()
    const range = this.law.fluctuationSeconds ?? 0
    let window: { min: number; max: number } | null = null
    if (range > 0) {
      this.ring.push(clampTarget(target, this.law), clockMs)
      window = this.ring.extremes(clockMs, range * 1000)
    }
    this.current = stepExposure(snap ? Number.NaN : this.current, target, this.law, dtFrames, window, capFrames)
  }

  /**
   * easeTarget: the target the screen steps toward at wall time `wallMs`. A reading `measure` stored
   * since the last call is eased in from the value shown now over the time since the previous
   * reading, kept within the meter's own cadence (`METER_MS` to `METER_MS + METER_WAIT_MS`, the
   * bounds of `meterDue`), so the target moves continuously instead of jumping every metering. A
   * snap (`snap`: the first reading, a seek) takes the newest reading at once.
   */
  private easeTarget(wallMs: number, target: number, snap: boolean): number {
    if (this.targetSeq !== this.easedSeq) {
      this.easedSeq = this.targetSeq
      const since = wallMs - this.lastLandMs
      this.lastLandMs = wallMs
      const duration = Number.isFinite(since) ? Math.min(Math.max(since, METER_MS), METER_MS + METER_WAIT_MS) : METER_MS
      this.ease.land(target, wallMs, duration)
    }
    if (snap) this.ease.reset(target)
    return this.ease.at(wallMs)
  }

  /**
   * forget: drops the eased exposure and its match clock, so the next step snaps to the
   * metered target (the law's non-finite `current` snap; the highlight ceiling's
   * `resetExposure` counterpart). The export's first file frame takes its own target this way,
   * not the screen's last.
   */
  forget(): void {
    this.ring.clear()
    this.current = Number.NaN
    this.lastMatchMs = Number.NaN
  }

  /**
   * warmDraw draws the scene into the meter's target as the meter does (lighting only, its sky), with
   * no readback and no change to the meter's state: the warm-up's draw (`warmup3d`'s `meterWarm`), so
   * every program meets this target's format at load, not when its object first enters the meter's
   * view (a Spartan's first meter draw froze Live Fire for 1.0 s at 0:34, 2026-12-20).
   *
   * `corner`: also draw the packed image into the canvas's corner (`MeterAnswer.show`), which links its
   * program. Only the load's warm-up does, whose later passes cover it. A late object is drawn outside a
   * frame, where nothing covers the corner: it stood on the screen until the next frame (a black triangle
   * at the bottom left of a live match whenever something new was made, 2027-01-01).
   */
  warmDraw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, lightingOnly: (on: boolean) => void, sky: THREE.Object3D | null, corner: boolean): void {
    this.drawMeter(renderer, scene, camera, lightingOnly, sky, 'none')
    if (corner && this.answer.usable(renderer)) this.answer.show(renderer)
  }

  /** drawMeter draws the lighting-only image of this frame and starts its readback (`meter`'s draw). */
  private drawMeter(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, lightingOnly: (on: boolean) => void, sky: THREE.Object3D | null, read: 'buffer' | 'away' | 'none' = 'buffer'): void {
    const previousTarget = renderer.getRenderTarget()
    const clearAlpha = renderer.getClearAlpha()
    const background = scene.background
    const skyShown = sky?.visible ?? false
    const dome = sky !== null && isSkyDome(sky)
    lightingOnly(true)
    try {
      scene.background = null
      if (dome) setSkyDomeMeter(sky, true)
      else if (sky) sky.visible = false
      renderer.setClearAlpha(0)
      if (read !== 'none') this.inFlightDraw = ++this.meterDraws
      renderer.setRenderTarget(this.target3d)
      renderer.clear()
      renderer.render(scene, camera)
      // The atmosphere's sky layer writes its meter on the sky's pixels (01d297dc target 1,
      // auto_exposure_scalar x lumH: Forge canvases' dwsg store 4); nothing where it does not draw.
      meterSkyLayer(renderer, camera)
      if (read === 'buffer') this.startRead(renderer.getContext() as WebGL2RenderingContext)
      else if (read === 'away') this.handOver(renderer)
    } finally {
      lightingOnly(false)
      if (dome) setSkyDomeMeter(sky, false)
      if (sky) sky.visible = skyShown
      scene.background = background
      renderer.setClearAlpha(clearAlpha)
      renderer.setRenderTarget(previousTarget)
    }
  }

  /**
   * due: will `meter` draw at wall time `nowMs` (no read in flight, the interval passed)? Asked at
   * the top of the frame so other occasional main-thread work (the surface caster's warm-up) can
   * stand aside on that frame: a metering is ~5.7 ms, and the two landing on one frame made it slow.
   */
  due(tickFrame = false, nowMs = performance.now()): boolean {
    return this.sync === null && this.handed === 0 && meterDue(nowMs - this.lastMeterMs, tickFrame)
  }

  /** handOver gives the image just drawn to the other thread; its values are metered when they come back. */
  private handOver(renderer: THREE.WebGLRenderer): void {
    const draw = this.inFlightDraw
    this.handed = draw
    this.answer.read(renderer, (bytes) => {
      if (this.handed !== draw) return
      this.handed = 0
      if (!bytes || bytes.length !== METER_W * METER_H * 8) return // it broke: the next metering reads the buffer
      unpackMeter(bytes, METER_W, METER_H, this.lum)
      for (let i = 0; i < this.lum.length; i++) if (this.lum[i] === Number.POSITIVE_INFINITY) this.lum[i] = meteredLight(this.lum[i], 1)
      this.landedDraw = draw
      this.measure()
    })
  }
  /**
   * startRead copies the bound meter target into the pixel buffer on the GPU and fences it. Three's
   * `readRenderTargetPixelsAsync` does the same but asks `getParameter(IMPLEMENTATION_COLOR_READ_TYPE)`
   * on every call for a float target, a synchronous round trip to the GPU process that stalled the
   * frame (88 s over a 30-minute Aquarius session, 2026-11-25 profile). RGBA / FLOAT is always
   * readable from a float color buffer in WebGL2, so the check is skipped.
   */
  private startRead(gl: WebGL2RenderingContext): void {
    this.gl = gl
    if (!this.pbo) {
      this.pbo = gl.createBuffer()
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo)
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.pixels.byteLength, gl.STREAM_READ)
    } else gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo)
    gl.readPixels(0, 0, METER_W, METER_H, gl.RGBA, gl.FLOAT, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
  }

  /**
   * poll meters the read once its fence has passed: `getSyncParameter` answers from the client's
   * cache without waiting on the GPU, so a read still in flight costs nothing; the copy out of
   * the buffer then waits on nothing.
   */
  private poll(): void {
    const gl = this.gl
    const sync = this.sync
    if (!gl || !sync) return
    if (gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED) return
    this.land(sync)
  }

  /** land reads the metered image out of the pixel buffer and meters it: `poll`'s tail, `landRead`'s all. */
  private land(sync: WebGLSync): void {
    const gl = this.gl
    if (!gl) return
    gl.deleteSync(sync)
    this.sync = null
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo)
    const t0 = performance.now()
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pixels)
    noteGpuRead('exposure meter', 'getBufferSubData', t0, performance.now())
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    this.landedDraw = this.inFlightDraw
    this.readPixelsLight()
    this.measure()
  }

  /** readPixelsLight: the buffer's image as metered light, row 0 at the top. */
  private readPixelsLight(): void {
    const px = this.pixels
    for (let y = 0; y < METER_H; y++) {
      // Rows come bottom first; the meter wants row 0 at the top.
      const src = (METER_H - 1 - y) * METER_W
      for (let x = 0; x < METER_W; x++) {
        const i = (src + x) * 4
        this.lum[y * METER_W + x] = meteredLight(px[i], px[i + 3])
      }
    }
  }

  /** measure: the target from the light last read (`lum`). */
  private measure(): void {
    // The game meters its exposed image at the exposure it was drawn with (S):
    //`meterTargetStops` scales by 2^S and adds S back. A meter a snap will
    // take (first meter, after a seek) iterates to its own fixed point instead: the game would
    // walk there over frames, and the old place's S can clip the new place's histogram.
    if (this.fixedTarget !== null) {
      this.target = this.fixedTarget // the game runs no meter for this level
      this.targetSeq++
      return
    }
    // S is the game's stops (no UNIT_OFFSET); the light goes in the game's unit (x exp(UNIT_OFFSET)),
    // so the histogram's clip at 4 and its bucket-0 floor land where the game's do.
    const S = this.snapOnFresh ? Number.NaN : this.current / Math.LN2
    const k = Math.exp(UNIT_OFFSET)
    for (let i = 0; i < this.lum.length; i++) this.gameLum[i] = this.lum[i] * k
    const m = meterTargetStops(this.gameLum, METER_W, METER_H, S, this.sensitivity, this.screenBrightness)
    if (!m || !Number.isFinite(m.stops)) return // keep the last good target
    this.target = m.stops * Math.LN2
    this.targetSeq++
    this.lastLnGeo = m.lnGeo - UNIT_OFFSET // back in this view's unit
  }

  /**
   * exposure: the multiplier for this frame (`exp` of the natural-log exposure), moved toward the
   * last metered target; null before the first metering. `matchMs` is the replay's time, to see seeks.
   *
   * A seek snaps the exposure to the NEW place's own target, not the last one metered (Lattice
   * after a paused seek kept the old place's blown-out sky, 2026-12-03): the meters drawn before
   * the seek (in flight, or landed on this frame's `meter` call) are the old place's. The exposure
   * holds until the first meter drawn after the seek lands (this frame's, when `meter` drew one;
   * else the next, made due at once), then snaps to it. While waiting, `awaitingMeter` is true so
   * the screen keeps drawing (a resting paused view would never land it).
   */
  exposure(wallMs: number, matchMs: number): number | null {
    if (this.target === null) return null
    const seek = Number.isFinite(this.lastMatchMs) && Math.abs(matchMs - this.lastMatchMs) > SEEK_MS
    if (seek) {
      // `meter` runs before this on the screen's frame, at the new place: a draw it made this frame is fresh.
      this.freshFrom = this.justMetered ? this.meterDraws : this.meterDraws + 1
      this.snapOnFresh = true
      if (!this.justMetered) this.lastMeterMs = Number.NEGATIVE_INFINITY // the next frame free of a read in flight meters
    }
    const dt = Number.isFinite(this.lastWall) ? ((wallMs - this.lastWall) * 60) / 1000 : 0
    this.lastWall = wallMs
    this.lastMatchMs = matchMs
    if (this.awaitingMeter) {
      // Hold the exposure shown (nothing shown yet: the last target, until the fresh one lands).
      if (!Number.isFinite(this.current)) this.current = stepExposure(Number.NaN, this.target, this.law, 0)
      return Math.exp(this.drawnExposure())
    }
    const snap = this.snapOnFresh
    this.snapOnFresh = false
    // The target eased between meterings (`easeTarget`), and the step's cap held to one game frame's
    // maximum change however long this frame was (`stepExposure`'s capFrames).
    const target = this.easeTarget(wallMs, this.target, snap || !Number.isFinite(this.current))
    this.step(snap, target, dt, wallMs, 1)
    return Math.exp(this.drawnExposure())
  }

  /** After a seek, the first meter drawn at the new place has not landed yet (`exposure`). */
  get awaitingMeter(): boolean {
    return this.snapOnFresh && this.landedDraw < this.freshFrom
  }

  /** The game's exposure E in stops (log2), before UNIT_OFFSET, for display and calibration; NaN before the first metering. */
  get stops(): number {
    return this.current / Math.LN2
  }

  /**
   * The game's pvExposure for the frame drawn: 2^E with E the adapted exposure (compensation 0)
   * without `UNIT_OFFSET`, the view's own unit (the game's view constant is exp2(E): Library
   * alt-exposure.md, CONFIRMED from the exe). NaN before the first metering.
   */
  get pvExposure(): number {
    return Number.isFinite(this.current) ? Math.exp(this.drawnExposure() - this.unitOffset) : Number.NaN
  }

  dispose(): void {
    this.target3d.dispose()
    this.handed = 0
    this.answer.dispose()
    if (this.gl) {
      if (this.sync) this.gl.deleteSync(this.sync)
      if (this.pbo) this.gl.deleteBuffer(this.pbo)
    }
    this.sync = null
    this.pbo = null
  }
}
