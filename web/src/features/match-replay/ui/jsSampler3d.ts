// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * jsSampler3d.ts — THE MAIN THREAD'S JS STACKS DURING A FREEZE.
 *
 * A long animation frame names only its callback (the render loop, minified to `r`), so a freeze of
 * script time said nothing about what ran (Live Fire 0:34, 1187 ms, 2026-12-21). With Diagnostics on,
 * the freeze watch keeps the JS Self-Profiling API sampling (`Profiler`, every SAMPLE_MS) and gives
 * each freeze the heaviest stacks sampled inside it. The API needs the page served with
 * `Document-Policy: js-profiling`, which the server sends only with Diagnostics on (serve.go); without
 * it, or in a runtime without the API, there is no sampler and nothing samples.
 *
 * One profiler runs at a time; it is stopped and replaced every ROTATE_MS (its trace kept as the
 * previous one) and at each freeze, so a freeze's samples are in the current trace or the one before.
 */

/** The JS Self-Profiling API's trace (the parts read here). */
export interface ProfilerTrace {
  frames: { name: string; resourceId?: number; line?: number; column?: number }[]
  resources: string[]
  stacks: { frameId: number; parentId?: number }[]
  samples: { timestamp: number; stackId?: number }[]
}

interface ProfilerLike { stop(): Promise<ProfilerTrace> }
export type ProfilerCtor = new (options: { sampleInterval: number; maxBufferSize: number }) => ProfilerLike

export const SAMPLE_MS = 10
export const ROTATE_MS = 30_000
const BUFFER = 20_000
const FRAMES_KEPT = 10

export interface StackRow {
  /** The time from each of its samples to the next sample of any kind, inside the window. */
  ms: number
  samples: number
  /** The longest of those times: a value near `ms` says few samples carry it. */
  gapMs: number
  /** Leaf first: `function file:line:column`. */
  stack: string[]
}

const fileOf = (url: string) => url.split('?')[0].split('/').pop() ?? url

/**
 * stacksIn: the heaviest distinct stacks (their top FRAMES_KEPT frames) sampled in [from, to] (page
 * time), idle left out. A sample stands until the next one (the traces' samples in time order, so two
 * profilers that overlap count once), and the last one for SAMPLE_MS: the browser does not keep the
 * interval asked for, and a flat 10 ms a sample gave about a third of a freeze to a stack that held
 * nearly all of its samples (2026-12-21).
 */
export function stacksIn(traces: readonly ProfilerTrace[], from: number, to: number, limit = 5): StackRow[] {
  const rows = new Map<string, StackRow>()
  const all = traces.flatMap((t) => t.samples.map((s) => ({ t, s }))).sort((a, b) => a.s.timestamp - b.s.timestamp)
  all.forEach(({ t, s }, i) => {
    const label = (frameId: number) => {
      const f = t.frames[frameId]
      if (!f) return '?'
      const file = f.resourceId !== undefined ? fileOf(t.resources[f.resourceId] ?? '') : ''
      return `${f.name || '(anon)'}${file ? ` ${file}:${f.line ?? 0}:${f.column ?? 0}` : ''}`
    }
    const until = i + 1 < all.length ? all[i + 1].s.timestamp : s.timestamp + SAMPLE_MS
    const ms = Math.min(until, to) - Math.max(s.timestamp, from)
    if (ms <= 0 || s.stackId === undefined) return
    const stack: string[] = []
    let id: number | undefined = s.stackId
    while (id !== undefined && stack.length < FRAMES_KEPT) {
      const node: ProfilerTrace['stacks'][number] | undefined = t.stacks[id]
      if (!node) break
      stack.push(label(node.frameId))
      id = node.parentId
    }
    const key = stack.join('|')
    const row = rows.get(key) ?? { ms: 0, samples: 0, gapMs: 0, stack }
    row.samples++
    row.ms += ms
    row.gapMs = Math.max(row.gapMs, ms)
    rows.set(key, row)
  })
  return [...rows.values()].sort((a, b) => b.ms - a.ms).slice(0, limit)
}

export class JsSampler {
  private current: ProfilerLike | null = null
  private previous: ProfilerTrace | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private readonly timer: ReturnType<typeof setInterval> | null
  private disposed = false

  private readonly ctor: ProfilerCtor

  private constructor(ctor: ProfilerCtor) {
    this.ctor = ctor
    this.current = this.make()
    this.timer = this.current ? setInterval(() => { void this.rotate() }, ROTATE_MS) : null
  }

  /** create: a running sampler, or null where the API or the page's policy does not allow one. */
  static create(ctor = (globalThis as { Profiler?: ProfilerCtor }).Profiler): JsSampler | null {
    if (typeof ctor !== 'function') return null
    const s = new JsSampler(ctor)
    if (!s.current) { s.dispose(); return null }
    return s
  }

  private make(): ProfilerLike | null {
    try { return new this.ctor({ sampleInterval: SAMPLE_MS, maxBufferSize: BUFFER }) } catch { return null }
  }

  /** rotate: the running profiler's trace becomes the previous one; a new profiler starts. */
  private rotate(): Promise<ProfilerTrace | null> {
    const next = this.chain.then(async () => {
      const running = this.current
      this.current = this.disposed ? null : this.make()
      if (!running) return null
      try {
        const trace = await running.stop()
        const before = this.previous
        this.previous = trace
        return before
      } catch { return null }
    })
    this.chain = next.catch(() => undefined)
    return next
  }

  /** stacks: the heaviest stacks sampled in [from, to] (page time), from the current trace and the one before. */
  async stacks(from: number, to: number): Promise<StackRow[]> {
    const before = await this.rotate()
    return stacksIn([before, this.previous].filter((t): t is ProfilerTrace => t !== null), from, to)
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    const running = this.current
    this.current = null
    void running?.stop().catch(() => undefined)
  }
}
