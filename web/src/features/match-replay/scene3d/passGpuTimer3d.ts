// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * passGpuTimer3d.ts — the GPU time of each pass of a frame (`PASS_COST_NAMES`), from
 * `EXT_disjoint_timer_query_webgl2`, for the playback meter (`window.__it3dPerf.passes[name].gpuMs`).
 *
 * WebGL2 allows one TIME_ELAPSED query at a time, and passes nest (the shadow update runs inside the
 * scene pass's `renderer.render`, or inside the auto exposure's). So the passes are timed as a
 * sequence of segments: entering a pass ends the running segment (its parent's) and starts one for
 * the pass; leaving it ends that segment and starts a new one for the parent. Each pass's time is
 * the sum of its own segments, its children's excluded. Time outside every pass is not measured.
 *
 * Nothing blocks: a frame's queries are read at a later frame, once all are available. A disjoint
 * GPU (a clock change) drops the frames read at that moment. Queries come from a pool, reused; the
 * bookkeeping lives in fixed typed arrays: no allocation per frame. Without the extension the timer
 * is inert and every value stays undefined.
 */
import type * as THREE from 'three'

import { frameRecorder } from './frameRecord3d'
import { PASS_COST_NAMES, type PassCostName } from './renderProfile3d'

/** The query operations the book needs (WebGL2's, or a test's stand-in). */
export interface QueryOps<Q> {
  /** A new query, or null when none can be made. */
  create(): Q | null
  begin(q: Q): void
  end(): void
  available(q: Q): boolean
  /** The elapsed time in nanoseconds; asked only once `available` said yes. */
  result(q: Q): number
  /** True when the GPU went disjoint since the last call (the results read now are unreliable). */
  disjoint(): boolean
  remove(q: Q): void
}

/** The smoothing of each pass's time per measured frame: the frame timer's (`gpuTimer3d`), so the two read alike. */
export const PASS_GPU_SMOOTHING = 0.2
/** Segments in flight at most (also the pool's size): a frame that would need more is dropped. */
export const PASS_GPU_SEGMENTS = 256
/** Frames in flight at most: past it a frame is not timed. */
export const PASS_GPU_FRAMES = 8
const DEPTH = 8

/**
 * PassTimeBook — the pure bookkeeping: the nesting stack, the segment and frame rings, the query
 * pool and the smoothed time of each slot (ms; undefined until the slot is first timed).
 */
export class PassTimeBook<Q> {
  private readonly ops: QueryOps<Q>
  private readonly slots: number
  private readonly avg: Float64Array
  private readonly sum: Float64Array
  private readonly seen: Uint8Array
  private readonly segQuery: (Q | null)[]
  private readonly segSlot: Int16Array
  private segHead = 0
  private segCount = 0
  private readonly frameSegs: Int16Array
  private readonly frameBroken: Uint8Array
  /** Each frame in flight's tag (`beginFrame`'s, the frame record's id; -1 untagged). */
  private readonly frameTag: Int32Array
  private curTag = -1
  /**
   * Called with each kept frame's raw sums (ms per slot, `seen` 1 where timed) before they are
   * smoothed, and its tag: the frame record's (`frameRecord3d`) per-frame GPU columns.
   */
  onFrame: ((tag: number, sums: Float64Array, seen: Uint8Array) => void) | null = null
  private frameHead = 0
  private frameCount = 0
  private readonly stack = new Int16Array(DEPTH)
  private depth = 0
  private active: Q | null = null
  private timing = false
  private broken = false
  private curSegs = 0
  private readonly free: Q[] = []
  private created = 0

  constructor(ops: QueryOps<Q>, slots: number) {
    this.ops = ops
    this.slots = slots
    this.avg = new Float64Array(slots).fill(Number.NaN)
    this.sum = new Float64Array(slots)
    this.seen = new Uint8Array(slots)
    this.segQuery = new Array<Q | null>(PASS_GPU_SEGMENTS).fill(null)
    this.segSlot = new Int16Array(PASS_GPU_SEGMENTS)
    this.frameSegs = new Int16Array(PASS_GPU_FRAMES)
    this.frameBroken = new Uint8Array(PASS_GPU_FRAMES)
    this.frameTag = new Int32Array(PASS_GPU_FRAMES).fill(-1)
  }

  /** The smoothed time of `slot` (ms), undefined until it is first timed or after `forget`. */
  ms(slot: number): number | undefined {
    const v = this.avg[slot]
    return Number.isNaN(v) ? undefined : v
  }

  /** forget: `slot` left the chain (bloom, volumetric off); its time reads undefined until timed again. */
  forget(slot: number): void {
    this.avg[slot] = Number.NaN
  }

  /** beginFrame reads the finished frames, then times this one when `on` (and a frame slot is free); `tag` is handed back with its sums (`onFrame`). */
  beginFrame(on: boolean, tag = -1): void {
    if (this.timing) this.endFrame()
    this.collect()
    if (!on || this.frameCount >= PASS_GPU_FRAMES) return
    this.timing = true
    this.curTag = tag
    this.broken = false
    this.curSegs = 0
    this.depth = 0
  }

  /** endFrame closes the frame; its results are read at a later `beginFrame`. */
  endFrame(): void {
    if (!this.timing) return
    this.close()
    if (this.depth > 0) this.broken = true // a pass never left: its time is unknown
    this.depth = 0
    const i = (this.frameHead + this.frameCount) % PASS_GPU_FRAMES
    this.frameSegs[i] = this.curSegs
    this.frameBroken[i] = this.broken ? 1 : 0
    this.frameTag[i] = this.curTag
    this.frameCount++
    this.timing = false
  }

  /** enter: pass `slot` starts (its parent's segment ends). */
  enter(slot: number): void {
    if (!this.timing) return
    this.close()
    if (this.depth >= DEPTH) {
      this.broken = true
      return
    }
    this.stack[this.depth++] = slot
    this.open(slot)
  }

  /** leave: pass `slot` ends (its parent's time goes on in a new segment). */
  leave(slot: number): void {
    if (!this.timing) return
    this.close()
    let d = this.depth - 1
    while (d >= 0 && this.stack[d] !== slot) d--
    if (d < 0) {
      this.broken = true
      return
    }
    if (d !== this.depth - 1) this.broken = true // passes left out of order
    this.depth = d
    if (this.depth > 0) this.open(this.stack[this.depth - 1])
  }

  dispose(): void {
    this.close()
    for (let i = 0; i < this.segCount; i++) {
      const at = (this.segHead + i) % PASS_GPU_SEGMENTS
      const q = this.segQuery[at]
      if (q) this.ops.remove(q)
      this.segQuery[at] = null
    }
    for (const q of this.free) this.ops.remove(q)
    this.free.length = 0
    this.segHead = this.segCount = this.frameHead = this.frameCount = this.created = this.depth = 0
    this.timing = false
  }

  private open(slot: number): void {
    if (this.segCount >= PASS_GPU_SEGMENTS) {
      this.broken = true
      return
    }
    let q: Q | null = this.free.pop() ?? null
    if (!q && this.created < PASS_GPU_SEGMENTS) {
      q = this.ops.create()
      if (q) this.created++
    }
    if (!q) {
      this.broken = true
      return
    }
    this.ops.begin(q)
    this.active = q
    const at = (this.segHead + this.segCount) % PASS_GPU_SEGMENTS
    this.segQuery[at] = q
    this.segSlot[at] = slot
    this.segCount++
    this.curSegs++
  }

  private close(): void {
    if (!this.active) return
    this.ops.end()
    this.active = null
  }

  /** collect reads every frame whose queries are all available, oldest first; never waits. */
  private collect(): void {
    let disjoint: boolean | null = null
    while (this.frameCount > 0) {
      const segs = this.frameSegs[this.frameHead]
      for (let i = segs - 1; i >= 0; i--) {
        const q = this.segQuery[(this.segHead + i) % PASS_GPU_SEGMENTS] as Q
        if (!this.ops.available(q)) return
      }
      // Read once a frame is ready: the flag covers every frame read from here on.
      if (disjoint === null) disjoint = this.ops.disjoint()
      const keep = !disjoint && this.frameBroken[this.frameHead] === 0
      for (let i = 0; i < segs; i++) {
        const at = (this.segHead + i) % PASS_GPU_SEGMENTS
        const q = this.segQuery[at] as Q
        if (keep) {
          const slot = this.segSlot[at]
          this.sum[slot] += this.ops.result(q) / 1e6
          this.seen[slot] = 1
        }
        this.segQuery[at] = null
        this.free.push(q)
      }
      this.segHead = (this.segHead + segs) % PASS_GPU_SEGMENTS
      this.segCount -= segs
      const tag = this.frameTag[this.frameHead]
      this.frameHead = (this.frameHead + 1) % PASS_GPU_FRAMES
      this.frameCount--
      if (keep && this.onFrame) this.onFrame(tag, this.sum, this.seen)
      if (keep) this.average()
    }
  }

  /** average feeds one measured frame's sums: a pass timed before but absent from this frame counts 0. */
  private average(): void {
    for (let s = 0; s < this.slots; s++) {
      const v = this.sum[s]
      const a = this.avg[s]
      if (this.seen[s]) this.avg[s] = Number.isNaN(a) ? v : a + (v - a) * PASS_GPU_SMOOTHING
      else if (!Number.isNaN(a)) this.avg[s] = a - a * PASS_GPU_SMOOTHING
      this.sum[s] = 0
      this.seen[s] = 0
    }
  }
}

/**
 * PassCpuBook — the main thread's self time per pass, with the GPU book's nesting rule (entering a
 * pass pauses its parent; leaving resumes it). Fixed typed arrays, no allocation per frame; the
 * clock is passed in so a test drives it.
 */
export class PassCpuBook {
  private readonly avg: Float64Array
  private readonly sum: Float64Array
  private readonly seen: Uint8Array
  private readonly stack = new Int16Array(DEPTH)
  private depth = 0
  private since = 0
  private timing = false

  /** Called at each timed frame's end with its raw sums (ms per slot, `seen` 1 where timed), before smoothing. */
  onFrame: ((sums: Float64Array, seen: Uint8Array) => void) | null = null

  constructor(slots: number) {
    this.avg = new Float64Array(slots).fill(Number.NaN)
    this.sum = new Float64Array(slots)
    this.seen = new Uint8Array(slots)
  }

  /** The smoothed self time of `slot` (ms), undefined until first timed. */
  ms(slot: number): number | undefined {
    const v = this.avg[slot]
    return Number.isNaN(v) ? undefined : v
  }

  beginFrame(on: boolean, now: number): void {
    if (this.timing) this.endFrame(now)
    this.timing = on
    this.depth = 0
  }

  enter(slot: number, now: number): void {
    if (!this.timing) return
    this.charge(now)
    if (this.depth >= DEPTH) return
    this.stack[this.depth++] = slot
  }

  leave(slot: number, now: number): void {
    if (!this.timing) return
    let d = this.depth - 1
    while (d >= 0 && this.stack[d] !== slot) d--
    if (d < 0) return
    this.charge(now)
    this.depth = d
  }

  endFrame(now: number): void {
    if (!this.timing) return
    this.charge(now)
    this.depth = 0
    this.timing = false
    if (this.onFrame) this.onFrame(this.sum, this.seen)
    for (let s = 0; s < this.avg.length; s++) {
      const a = this.avg[s]
      if (this.seen[s]) this.avg[s] = Number.isNaN(a) ? this.sum[s] : a + (this.sum[s] - a) * PASS_GPU_SMOOTHING
      else if (!Number.isNaN(a)) this.avg[s] = a - a * PASS_GPU_SMOOTHING
      this.sum[s] = 0
      this.seen[s] = 0
    }
  }

  /** charge gives the time since the last mark to the innermost open pass (none open: dropped). */
  private charge(now: number): void {
    if (this.depth > 0) {
      const slot = this.stack[this.depth - 1]
      this.sum[slot] += now - this.since
      this.seen[slot] = 1
    }
    this.since = now
  }
}

interface TimerExt {
  TIME_ELAPSED_EXT: number
  GPU_DISJOINT_EXT: number
}

const SLOT = Object.fromEntries(PASS_COST_NAMES.map((n, i) => [n, i])) as Record<PassCostName, number>

/**
 * PassGpuTimer — the book on the renderer's WebGL2 context. Inert (every call a no-op, every value
 * undefined) without the extension or on a stand-in renderer. The frame's own timer (`GpuTimer`)
 * must rest on the frames this one times: their queries cannot overlap. The enter/leave names keep
 * a name stack (`currentPass`) so the other readers (`drawCensus3d`) see which pass a draw belongs
 * to; it changes nothing the book does (a bookless timer still tracks the names).
 */
export class PassGpuTimer {
  private readonly book: PassTimeBook<WebGLQuery> | null
  private readonly names: PassCostName[] = []
  /**
   * The main thread's own time in each pass (ms, smoothed like the GPU's, nested passes excluded):
   * three's scene walk, sorting, uniform uploads and GL calls for that pass. Timed only on the frames
   * the GPU book is asked to time (`beginFrame(true)`), with or without the extension.
   */
  private readonly cpu = new PassCpuBook(PASS_COST_NAMES.length)

  constructor(renderer: THREE.WebGLRenderer) {
    const ctx = typeof renderer.getContext === 'function' ? renderer.getContext() : null
    const gl = ctx && 'createQuery' in ctx ? (ctx as WebGL2RenderingContext) : null
    const ext = gl ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null) : null
    this.book = gl && ext
      ? new PassTimeBook<WebGLQuery>({
          create: () => gl.createQuery(),
          begin: (q) => gl.beginQuery(ext.TIME_ELAPSED_EXT, q),
          end: () => gl.endQuery(ext.TIME_ELAPSED_EXT),
          available: (q) => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE) as boolean,
          result: (q) => gl.getQueryParameter(q, gl.QUERY_RESULT) as number,
          // Shared with the frame timer, which reads (and so clears) it too: a disjoint it reads
          // first is missed here. Rare (a GPU clock change), and the smoothing absorbs one frame.
          disjoint: () => gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean,
          remove: (q) => gl.deleteQuery(q),
        }, PASS_COST_NAMES.length)
      : null
    // The frame record (`frameRecord3d`): each kept frame's raw GPU sums by the id of the frame that
    // issued them, and each recorded frame's CPU sums.
    if (this.book) this.book.onFrame = (tag, sums, seen) => { if (tag >= 0) frameRecorder.gpuPasses(tag, sums, seen) }
    this.cpu.onFrame = (sums, seen) => { if (frameRecorder.active) frameRecorder.cpuPasses(sums, seen) }
  }

  /**
   * beginFrame: `on`, this frame's passes are timed on the GPU (and the main thread). While the frame
   * record runs, the main thread's pass times are taken on every frame (they need no query).
   */
  beginFrame(on: boolean): void {
    this.book?.beginFrame(on, on && frameRecorder.active ? frameRecorder.currentId : -1)
    this.cpu.beginFrame(on || frameRecorder.active, performance.now())
  }

  endFrame(): void {
    this.book?.endFrame()
    this.cpu.endFrame(performance.now())
  }

  enter(name: PassCostName): void {
    this.names.push(name)
    this.book?.enter(SLOT[name])
    this.cpu.enter(SLOT[name], performance.now())
  }

  leave(name: PassCostName): void {
    let d = this.names.length - 1
    while (d >= 0 && this.names[d] !== name) d--
    if (d >= 0) this.names.length = d
    this.book?.leave(SLOT[name])
    this.cpu.leave(SLOT[name], performance.now())
  }

  /** The pass whose enter has not left yet (the innermost), or 'none' outside every pass. */
  currentPass(): string {
    return this.names[this.names.length - 1] ?? 'none'
  }

  /** The smoothed GPU time of pass `name` (ms); undefined without the extension or until timed. */
  ms(name: PassCostName): number | undefined {
    return this.book?.ms(SLOT[name])
  }

  forget(name: PassCostName): void {
    this.book?.forget(SLOT[name])
  }

  /** fill writes each pass's GPU and main-thread time into the profile's `passes` (undefined where unknown). */
  fill(passes: Record<PassCostName, { gpuMs?: number; cpuMs?: number }>): void {
    for (const name of PASS_COST_NAMES) {
      const pass = passes[name] as { cpuMs?: number } | undefined
      if (pass) pass.cpuMs = this.cpu.ms(SLOT[name])
    }
    const book = this.book
    if (!book) return
    for (const name of PASS_COST_NAMES) passes[name].gpuMs = book.ms(SLOT[name])
  }

  dispose(): void {
    this.book?.dispose()
  }
}
