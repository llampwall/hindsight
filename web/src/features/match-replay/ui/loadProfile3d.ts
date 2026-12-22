// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * loadProfile3d.ts — WITH DIAGNOSTICS ON (`diagnostics3d`), EVERY 3D LOAD REPORTS ITSELF, with
 * nobody watching. Off, the view makes no `LoadProfile3d` at all (Replay3DView).
 *
 * A `LoadProfile3d` opens with the load (`POST /api/load-reports/start`: the server samples the
 * app's CPU, disk and GPU from then on and lists the requests it answers) and closes once
 * (`POST /api/load-reports`) with the page's own figures: the outcome, each phase's time, every
 * `it3d:` step measured (summed by name), the main thread's long tasks, the programs linked inside
 * draws (`lateLinks3d`), the compile waits that ran out (`compileReady3d`), the renderer's counts.
 * A ready load closes `AFTER_READY_MS` later, so the report also holds what froze once the match
 * showed. The server labels it and writes it under <data>/logs/loads; `theater.mjs loads` lists them.
 *
 * Reporting never throws and never changes the load.
 */
import type * as THREE from 'three'

import { resolve } from '@/lib/api/client'
import { phaseSeconds, type LoadProgress3d } from '../model/loading3d_logic'
import type { CompileTimeout } from '../scene3d/compileReady3d'
import { sessionGlBytes } from '../scene3d/glBytes3d'
import type { LateLink, LateLinkLog } from '../scene3d/lateLinks3d'
import { missingTexturesSince } from '../scene3d/missingTextures3d'
import { gpuNameOf, pageSystem } from './systemStamp3d'
import { sessionAssetCache } from '../scene3d/sessionAssetCache3d'
import { DEFAULT_CACHE_CAP_BYTES, type SessionCache3d } from '../scene3d/sessionCache3d'
import { viewSettings, type ViewSettings3d } from './viewSettings3d'

/** How long after ready the report waits, so freezes in the countdown are in it. */
export const AFTER_READY_MS = 15_000

const STEPS_KEPT = 80
const LINKS_KEPT = 30
const LONG_TASKS_KEPT = 20

let sessionLoads = 0
const sessionMaps = new Set<string>()

type Post = (path: string, body: unknown, keepalive: boolean) => void

function postJson(path: string, body: unknown, keepalive: boolean): void {
  try {
    void fetch(resolve(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive }).catch(() => {})
  } catch {
    // A report is a diagnostic: the load goes on without it.
  }
}

const withoutQuery = (path: string) => path.split('?')[0]
const round = (ms: number) => Math.round(ms * 10) / 10

type Step = { n: number; totalMs: number; maxMs: number; firstAt: number }

/** steps sums the `it3d:` measures that started at or after `t0`, by name, largest total first. */
export function stepsSince(entries: readonly PerformanceEntry[], t0: number, kept = STEPS_KEPT): Record<string, Step> {
  const by = new Map<string, Step>()
  for (const e of entries) {
    if (e.startTime < t0 || !e.name.startsWith('it3d:')) continue
    const name = e.name.slice(5)
    const s = by.get(name)
    if (s) { s.n++; s.totalMs += e.duration; s.maxMs = Math.max(s.maxMs, e.duration) }
    else by.set(name, { n: 1, totalMs: e.duration, maxMs: e.duration, firstAt: e.startTime - t0 })
  }
  const out: Record<string, Step> = {}
  for (const [name, s] of [...by].sort((a, b) => b[1].totalMs - a[1].totalMs).slice(0, kept)) {
    out[name] = { n: s.n, totalMs: round(s.totalMs), maxMs: round(s.maxMs), firstAt: round(s.firstAt) }
  }
  return out
}

/** lateSince: the programs linked inside draws since `t0`: totals while loading and once shown, the largest. */
export function lateSince(list: readonly LateLink[], t0: number, kept = LINKS_KEPT) {
  const mine = list.filter((l) => l.at >= t0)
  const loading = mine.filter((l) => !l.shown)
  const shown = mine.filter((l) => l.shown)
  const sum = (xs: readonly LateLink[]) => round(xs.reduce((a, l) => a + l.ms, 0))
  return {
    loading: loading.length, loadingMs: sum(loading), shown: shown.length, shownMs: sum(shown),
    largest: [...mine].sort((a, b) => b.ms - a.ms).slice(0, kept).map((l) => ({
      at: round(l.at - t0), ms: round(l.ms), shown: l.shown, stage: l.stage, material: l.material, path: l.path, target: l.target, keyDiff: l.keyDiff,
    })),
  }
}

export class LoadProfile3d {
  readonly id: string
  readonly sessionLoad: number
  readonly mapSeenInSession: boolean
  private readonly t0: number
  private readonly longTasks: { at: number; ms: number }[] = []
  private observer: PerformanceObserver | null = null
  private finished = false
  private variantBuilt = false
  private readyAt: number | null = null
  /** The settings and canvas size at ready (iewSettings): the report is written later. */
  private viewAtReady: ViewSettings3d | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly meshPath: string
  private readonly post: Post

  /**
   * noteContext reads the GPU's name now, at the load's start (`gpuNameOf`, kept per context), so
   * the report's write never asks: `getParameter` is a round trip to the GPU process, and asked
   * 15 s after ready it waited 2.3 s behind that process's work (Vacancy, nit55 2026-12-02).
   */
  static noteContext(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    gpuNameOf(gl)
  }

  constructor(meshPath: string, post: Post = postJson, now: () => number = () => performance.now()) {
    this.meshPath = meshPath
    this.post = post
    this.t0 = now()
    this.id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    this.sessionLoad = ++sessionLoads
    this.mapSeenInSession = sessionMaps.has(withoutQuery(meshPath))
    sessionMaps.add(withoutQuery(meshPath))
    try {
      this.observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) this.longTasks.push({ at: e.startTime - this.t0, ms: e.duration })
      })
      this.observer.observe({ type: 'longtask', buffered: false })
    } catch {
      this.observer = null // no Long Tasks API here
    }
    this.post('/api/load-reports/start', { id: this.id }, false)
  }

  /** The match's variant layer was being built on the server during this load. */
  noteVariantBuilding(): void { this.variantBuilt = true }

  /** ready: the load is ready; the report goes `AFTER_READY_MS` later (or at `finish`, first). */
  ready(progress: LoadProgress3d, renderer: () => THREE.WebGLRenderer | null): void {
    if (this.finished || this.readyAt !== null) return
    this.readyAt = performance.now()
    this.viewAtReady = viewSettings(renderer)
    this.timer = setTimeout(() => this.finish('ready', progress, renderer), AFTER_READY_MS)
  }

  /**
   * finish sends the report, once. `outcome`: ready, error, stalled:<phase>, or left (the view
   * went away first; a load left after ready still reports ready).
   */
  finish(outcome: string, progress: LoadProgress3d, renderer: () => THREE.WebGLRenderer | null = () => null): void {
    if (this.finished) return
    this.finished = true
    if (this.timer) clearTimeout(this.timer)
    try { this.observer?.disconnect() } catch { /* already gone */ }
    // Leaving is decided before a ready load's outcome is rewritten: a page that goes away inside
    // AFTER_READY_MS still needs the small keepalive report, or the closing page drops it.
    const leaving = outcome === 'left'
    if (this.readyAt !== null) outcome = 'ready'
    try {
      this.post('/api/load-reports', this.body(outcome, progress, renderer(), leaving), leaving)
    } catch {
      // A report is a diagnostic.
    }
  }

  /**
   * view: the settings as they were at ready, with the canvas size of now. At ready the view has
   * not drawn at its settled size yet: 1080p loads recorded 450x225 and 2382x1339 (2026-12-21).
   */
  private view(renderer: THREE.WebGLRenderer | null): ViewSettings3d | null {
    const now = viewSettings(() => renderer)
    if (!this.viewAtReady) return now
    return now?.width ? { ...this.viewAtReady, width: now.width, height: now.height } : this.viewAtReady
  }

  private body(outcome: string, progress: LoadProgress3d, renderer: THREE.WebGLRenderer | null, small: boolean): unknown {
    const w = (typeof window !== 'undefined' ? window : {}) as {
      __it3dLateLinks?: LateLinkLog
      __it3dCompileTimeouts?: CompileTimeout[]
      __it3dState?: { matchId?: string | null }
    }
    const end = performance.now()
    const report = progress.report()
    const late = lateSince(w.__it3dLateLinks?.list ?? [], this.t0, small ? 8 : LINKS_KEPT)
    const tasks = [...this.longTasks].sort((a, b) => b.ms - a.ms)
    let gpu = ''
    let programs = 0
    let memory: { geometries?: number; textures?: number } = {}
    let contextLost: boolean | null = null
    try {
      if (renderer) {
        contextLost = renderer.getContext().isContextLost()
        gpu = gpuNameOf(renderer.getContext())
        programs = (renderer.info as { programs?: unknown[] | null }).programs?.length ?? 0
        memory = { ...renderer.info.memory }
      }
    } catch { /* a lost context reads nothing */ }
    const heap = (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize
    return {
      id: this.id,
      outcome,
      // Why a failed load failed (the error's text or the stall), and whether the WebGL context
      // was lost: a failed load once recorded neither (Live Fire, 2026-12-03 1:20 PM).
      error: progress.failure(),
      contextLost,
      matchId: w.__it3dState?.matchId ?? null,
      meshPath: this.meshPath,
      // The settings it ran on: at ready, or now for a load that never got there.
      view: this.view(renderer),
      totalMs: round(end - this.t0),
      readyMs: this.readyAt === null ? null : round(this.readyAt - this.t0),
      phases: phaseSeconds(report.phasesMs),
      phasesAtMs: report.phasesMs,
      mapMb: report.mapMb,
      // Nothing downloaded for the map of a ready load: the session cache had it.
      mapReused: this.readyAt !== null && report.mapMb === 0,
      variantMb: report.variantMb,
      sessionLoad: this.sessionLoad,
      mapSeenInSession: this.mapSeenInSession,
      variantBuilt: this.variantBuilt,
      steps: stepsSince(typeof performance.getEntriesByType === 'function' ? performance.getEntriesByType('measure') : [], this.t0, small ? 20 : STEPS_KEPT),
      longTasks: {
        count: tasks.length,
        totalMs: round(tasks.reduce((a, t) => a + t.ms, 0)),
        maxMs: round(tasks[0]?.ms ?? 0),
        largest: tasks.slice(0, small ? 5 : LONG_TASKS_KEPT).map((t) => ({ at: round(t.at), ms: round(t.ms) })),
      },
      late,
      lateObjects: (w.__it3dLateLinks?.objects ?? []).filter((o) => o.at >= this.t0).length,
      latePools: (w.__it3dLateLinks?.objects ?? []).filter((o) => o.at >= this.t0 && o.pool).length,
      compileTimeouts: (w.__it3dCompileTimeouts ?? []).filter((x) => (x.at ?? 0) >= this.t0).map((x) => ({ ...x, at: round(x.at - this.t0), pending: x.pending.slice(0, small ? 5 : 40) })),
      renderer: { gpu, programs, ...memory },
      // What the context holds by kind, and how it grew from the load's start (glBytes3d). Read before
      // the page goes away too, but short then.
      gpuBytes: gpuBytesOf(this.t0, small),
      // What the session cache keeps for the next match, by its own size estimates, against its cap.
      cache: cacheOf(sessionAssetCache),
      // The WebView2 runtime and the renderer string; the host adds the drivers (system_info.go).
      system: pageSystem(gpu),
      jsHeapMB: heap ? Math.round(heap / (1 << 20)) : null,
      // Every texture this load wanted and did not get, drawn without (`missingTextures3d`).
      missingTextures: missingTexturesSince(this.t0).slice(0, small ? 10 : 100).map((m) => ({ ...m, at: round(m.at - this.t0) })),
      cores: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : null,
      pixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : null,
    }
  }
}

/** cacheOf: the session cache's entries (MB, pins) and total against its cap. */
export function cacheOf(cache: SessionCache3d): unknown {
  const mb = (bytes: number) => Math.round(bytes / 2 ** 20)
  return {
    capMB: mb(DEFAULT_CACHE_CAP_BYTES),
    totalMB: mb(cache.totalBytes),
    entries: cache.debugEntries().map((e) => ({ key: e.key, mb: mb(e.bytes), pins: e.refCount })),
  }
}

/** gpuBytesOf: the context's bytes by kind now, with the running totals since `t0` (s, MB). */
function gpuBytesOf(t0: number, small: boolean): unknown {
  const bytes = sessionGlBytes()
  if (!bytes) return null
  const growth = bytes.since(t0).map((p) => ({ t: Math.round((p.at - t0) / 100) / 10, ...p.mb }))
  return { ...bytes.report(small ? 5 : 25), growth: small ? growth.slice(0, 1) : growth }
}

/** Test seam: forget the session's loads. */
export function resetLoadProfilesForTests(): void {
  sessionLoads = 0
  sessionMaps.clear()
}
