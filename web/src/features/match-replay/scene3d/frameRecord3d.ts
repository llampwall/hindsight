// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * frameRecord3d.ts — a raw record of individual frames, for the frame-rate rounds (docs/FRAME-RATE.md,
 * Round 1). `window.__it3dPerf` publishes smoothed values a few times a second, too coarse to see a
 * missed frame or to say what happened on it. This record keeps one row per drawn frame, unsmoothed:
 *
 *  - `id`, `raf` (the animation frame's timestamp), `gap` (to the previous drawn frame's `raf`),
 *    `callbacks` (animation callbacks since the previous drawn frame, resting ones included), `film`;
 *  - `script` (the frame loop's own step: `ReplayScene3d.render` and its bookkeeping, what the meter
 *    calls `scriptMs`), `render` (the scene's `render` call alone), `readback` (the shield readbacks'
 *    landing at the frame's start, INSIDE `render` and `script`: never add it to them), the six steps;
 *  - the HUD's paints, which run OUTSIDE `script` (React effects and their own callbacks): the shield
 *    screen, the reticle and the scope sight screen, each a time, a paint count, and for the shield the
 *    paints that completed (`hudShieldDone`) and those whose GPU raster was still behind
 *    (`hudShieldBehind`). A paint is charged to the last frame begun before it ran;
 *  - `metered` (the exposure meter drew), `tick` (the film tick ran), `seeked`, `calls`, `tris`,
 *    `newPrograms` (a shader link: such a frame is not a timing sample), `bufW` / `bufH` (the drawing
 *    buffer);
 *  - the GPU results matched to the frame that ISSUED them (`gpu`, and `gpu.<pass>`), written when the
 *    queries land a few frames later. The frame timer and the pass timer alternate frames (one
 *    TIME_ELAPSED query at a time), so a row has one or the other, never both; a disjoint or broken
 *    frame stays blank. `cpu.<pass>`: the main thread's own time per pass on every recorded frame.
 *
 * Off by default: the hooks cost one boolean check each and nothing is allocated. `start(frames)`
 * allocates the columns once (NaN = blank), the record stops by itself when full, `data()` returns it
 * as plain arrays (null for blank) with the start's `meta`. Console: `window.__it3dFrames`.
 */
import { PASS_COST_NAMES, PROFILE_STEPS, type PassCostName } from './renderProfile3d'

/** The HUD paints the record times apart. */
export type HudPaintKind = 'shield' | 'reticle' | 'scope'

const BASE_COLUMNS = [
  'id', 'raf', 'gap', 'callbacks', 'film', 'script', 'render', 'readback',
  ...PROFILE_STEPS.map((s) => `step.${s}`),
  'hudShieldMs', 'hudShieldN', 'hudShieldDone', 'hudShieldBehind', 'hudShieldSkip', 'hudReticleMs', 'hudReticleN', 'hudScopeMs', 'hudScopeN', 'hudHold',
  'metered', 'tick', 'seeked', 'calls', 'tris', 'newPrograms', 'bufW', 'bufH', 'gpu',
] as const

/** Every column, in order: the base ones, then `gpu.<pass>` and `cpu.<pass>` for each pass. */
export const FRAME_COLUMNS: readonly string[] = [
  ...BASE_COLUMNS,
  ...PASS_COST_NAMES.map((p) => `gpu.${p}`),
  ...PASS_COST_NAMES.map((p) => `cpu.${p}`),
]

const COL = Object.fromEntries(FRAME_COLUMNS.map((c, i) => [c, i])) as Record<string, number>
const GPU_PASS_COL = PASS_COST_NAMES.map((p) => COL[`gpu.${p}`])
const CPU_PASS_COL = PASS_COST_NAMES.map((p) => COL[`cpu.${p}`])
const STEP_COL = PROFILE_STEPS.map((s) => COL[`step.${s}`])

/** A column's index, for the hooks (`FRAME_COLUMNS`' names). */
export function frameColumn(name: string): number {
  const i = COL[name]
  if (i === undefined) throw new Error(`frameRecord3d: no column ${name}`)
  return i
}

const HUD_MS: Record<HudPaintKind, number> = { shield: COL.hudShieldMs, reticle: COL.hudReticleMs, scope: COL.hudScopeMs }
const HUD_N: Record<HudPaintKind, number> = { shield: COL.hudShieldN, reticle: COL.hudReticleN, scope: COL.hudScopeN }

/** The most frames one record may hold (about 80 s at 120 Hz). */
export const FRAME_RECORD_MAX = 10_000

/** What the record returns: the start's facts and one array per column (null where blank). */
export interface FrameRecordData {
  meta: Record<string, unknown>
  frames: number
  columns: Record<string, (number | null)[]>
}

/**
 * FrameRecorder — the record's pure state: fixed columns of doubles, rows by frame, the current row
 * (the last frame begun) that the paints and the scene's numbers go into, and the late writes of GPU
 * results by frame id. The clock is passed in where a test drives it.
 */
export class FrameRecorder {
  /** True while recording (the hooks' one check). */
  active = false
  /** The id of the frame begun last (-1 before any), the tag the GPU timers carry. */
  currentId = -1
  private cols: Float64Array[] = []
  private cap = 0
  private rows = 0
  private baseId = 0
  private nextId = 0
  private row = -1
  private lastRaf = Number.NaN
  private callbacks = 0
  private meta: Record<string, unknown> = {}
  /** Facts the scene adds at the start (`setMetaSource`): drawing buffer, targets, adapter. */
  private metaSource: (() => Record<string, unknown>) | null = null

  setMetaSource(source: (() => Record<string, unknown>) | null): void {
    this.metaSource = source
  }

  /** start: a new record of at most `frames` rows (clamped to `FRAME_RECORD_MAX`); the previous one is dropped. */
  start(frames: number, meta: Record<string, unknown> = {}): void {
    const cap = Math.max(1, Math.min(FRAME_RECORD_MAX, Math.floor(frames)))
    this.cols = FRAME_COLUMNS.map(() => new Float64Array(cap).fill(Number.NaN))
    this.cap = cap
    this.rows = 0
    this.baseId = this.nextId
    this.row = -1
    this.lastRaf = Number.NaN
    this.callbacks = 0
    let extra: Record<string, unknown> = {}
    try { extra = this.metaSource?.() ?? {} } catch (e) { extra = { metaError: String(e) } }
    this.meta = { ...meta, ...extra, columns: FRAME_COLUMNS.length }
    this.active = true
  }

  stop(): void {
    this.active = false
    this.row = -1
  }

  /** callback: an animation callback of the frame loop ran (drawn or resting). */
  callback(): void {
    if (this.active) this.callbacks++
  }

  /** beginFrame: a frame is about to draw; returns its id, or -1 when not recording (or full: the record stops). */
  beginFrame(raf: number, film: number): number {
    if (!this.active) return -1
    if (this.rows >= this.cap) {
      this.stop()
      return -1
    }
    const r = this.rows++
    const id = this.nextId++
    this.row = r
    this.currentId = id
    const c = this.cols
    c[COL.id][r] = id
    c[COL.raf][r] = raf
    c[COL.gap][r] = Number.isNaN(this.lastRaf) ? Number.NaN : raf - this.lastRaf
    c[COL.callbacks][r] = this.callbacks
    c[COL.film][r] = film
    this.lastRaf = raf
    this.callbacks = 0
    return id
  }

  /** set: column `col` of the current row (nothing outside a frame or when not recording). */
  set(col: number, v: number): void {
    if (this.row >= 0) this.cols[col][this.row] = v
  }

  /** add: adds `v` to column `col` of the current row (a blank reads 0). */
  add(col: number, v: number): void {
    if (this.row < 0) return
    const a = this.cols[col][this.row]
    this.cols[col][this.row] = Number.isNaN(a) ? v : a + v
  }

  /** steps: the frame's raw step times (`RenderProfile.raw`, `PROFILE_STEPS`' order). */
  steps(raw: ArrayLike<number>): void {
    if (this.row < 0) return
    for (let i = 0; i < STEP_COL.length; i++) this.cols[STEP_COL[i]][this.row] = raw[i]
  }

  /** hudStart: the instant a HUD paint starts, or -1 when not recording (the paint then costs nothing more). */
  hudStart(now: number): number {
    return this.active ? now : -1
  }

  /** hudEnd: charges a paint of `kind` that started at `t0` (from `hudStart`) to the current row. */
  hudEnd(kind: HudPaintKind, t0: number, now: number): void {
    if (t0 < 0 || this.row < 0) return
    this.add(HUD_MS[kind], now - t0)
    this.add(HUD_N[kind], 1)
  }

  /** gpuFrame: the frame timer's result for frame `id` (ms), when its query lands. */
  gpuFrame(id: number, ms: number): void {
    this.atId(id, COL.gpu, ms)
  }

  /** gpuPasses: one pass-timed frame's sums for frame `id` (ms per pass, in `PASS_COST_NAMES`' order; `seen` 0 = blank). */
  gpuPasses(id: number, sums: ArrayLike<number>, seen: ArrayLike<number>): void {
    const r = id - this.baseId
    if (id < 0 || r < 0 || r >= this.rows) return
    for (let i = 0; i < GPU_PASS_COL.length; i++) if (seen[i]) this.cols[GPU_PASS_COL[i]][r] = sums[i]
  }

  /** cpuPasses: the current frame's main-thread self time per pass (`PassCpuBook`'s sums). */
  cpuPasses(sums: ArrayLike<number>, seen: ArrayLike<number>): void {
    if (this.row < 0) return
    for (let i = 0; i < CPU_PASS_COL.length; i++) if (seen[i]) this.cols[CPU_PASS_COL[i]][this.row] = sums[i]
  }

  private atId(id: number, col: number, v: number): void {
    const r = id - this.baseId
    if (id < 0 || r < 0 || r >= this.rows) return
    this.cols[col][r] = v
  }

  /** The number of rows recorded so far. */
  get frames(): number {
    return this.rows
  }

  /** data: the record as plain arrays, blank as null. */
  data(): FrameRecordData {
    const columns: Record<string, (number | null)[]> = {}
    for (let i = 0; i < FRAME_COLUMNS.length; i++) {
      const src = this.cols[i]
      const out = new Array<number | null>(this.rows)
      for (let r = 0; r < this.rows; r++) {
        const v = src?.[r] ?? Number.NaN
        out[r] = Number.isNaN(v) ? null : Math.round(v * 1000) / 1000
      }
      columns[FRAME_COLUMNS[i]] = out
    }
    return { meta: this.meta, frames: this.rows, columns }
  }
}

/** The page's one recorder: the frame loop, the scene, the GPU timers and the HUD paints write into it. */
export const frameRecorder = new FrameRecorder()

/** hudPaintStart / hudPaintEnd: the HUD paints' timing hooks (one check each while not recording). */
export function hudPaintStart(): number {
  return frameRecorder.active ? frameRecorder.hudStart(performance.now()) : -1
}

export function hudPaintEnd(kind: HudPaintKind, t0: number): void {
  if (t0 >= 0) frameRecorder.hudEnd(kind, t0, performance.now())
}

/** The recorder's console surface (`window.__it3dFrames`). */
export interface FrameRecordWindow {
  start: (frames?: number, meta?: Record<string, unknown>) => string
  stop: () => string
  status: () => { active: boolean; frames: number }
  data: () => FrameRecordData
  /** The same as `data`, as one JSON string (for a CDP read). */
  json: () => string
}

declare global {
  interface Window {
    __it3dFrames?: FrameRecordWindow
  }
}

/** installFrameRecord: `window.__it3dFrames` (once per page). */
export function installFrameRecord(): void {
  if (typeof window === 'undefined' || window.__it3dFrames) return
  window.__it3dFrames = {
    start: (frames = 1200, meta = {}) => {
      frameRecorder.start(frames, { startedAt: performance.now(), wall: new Date().toISOString(), ...meta })
      return `recording up to ${Math.min(FRAME_RECORD_MAX, Math.floor(frames))} frames`
    },
    stop: () => {
      frameRecorder.stop()
      return `stopped at ${frameRecorder.frames} frames`
    },
    status: () => ({ active: frameRecorder.active, frames: frameRecorder.frames }),
    data: () => frameRecorder.data(),
    json: () => JSON.stringify(frameRecorder.data()),
  }
}

/** The pass names, for readers of the record's `gpu.<pass>` and `cpu.<pass>` columns. */
export const RECORDED_PASSES: readonly PassCostName[] = PASS_COST_NAMES
