// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * freezeWatch3d.ts — WITH DIAGNOSTICS ON, EVERY FREEZE IN A FILM IS RECORDED, with nobody watching.
 *
 * The frame loop hands each frame's time to `frame`. A gap of `FREEZE_MS` or more between two
 * frames is a freeze; long frames closer than `MERGE_MS` are one freeze. Once a freeze has been
 * over for `MERGE_MS`, what happened in it is gathered: the film time, the programs linked inside
 * draws (`lateLinks3d`) and the objects made late, the new programs in the renderer, the long
 * animation frames over it with their scripts (or the long tasks), the page elements added (HUD
 * paint), the 2D canvases first painted and the images and audio decoded (`freezeClasses3d`), the
 * `it3d:` steps measured. Each becomes a few short causes, and `FLUSH_MS` later the
 * batch goes to the server (`POST /api/freezes`), which adds the app's CPU, disk and GPU around it
 * and writes it under <data>/logs/freezes. The watch also holds the server's sampler while the film
 * is shown (`POST /api/freezes/watch`, renewed). `theater.mjs freezes` lists them.
 *
 * A hidden page is not a freeze. Recording never throws and never changes the film.
 */
import type * as THREE from 'three'

import { resolve } from '@/lib/api/client'
import type { FirstDrawLog } from '../scene3d/firstDraws3d'
import { gpuReadCauses, gpuReadsIn } from '../scene3d/gpuReads3d'
import type { LateLinkLog } from '../scene3d/lateLinks3d'
import { JsSampler } from './jsSampler3d'
import { classCauses, freezeClassesIn, installFreezeClasses } from './freezeClasses3d'
import { paintKindOf, unwarmedKinds } from './hudPaintKinds'
import { stepsSince } from './loadProfile3d'
import { gpuNameOf, pageSystem } from './systemStamp3d'
import { viewSettings } from './viewSettings3d'

/** A frame this long or longer is a freeze. */
export const FREEZE_MS = 250
/** Long frames this close together are one freeze. */
export const MERGE_MS = 1000
/** How long after a freeze it is posted, so the server's samples cover it. */
export const FLUSH_MS = 3000
const RENEW_MS = 30_000
const MAX_PER_WATCH = 300
const LOAF_KEPT = 60
const DOM_KEPT = 400
/** First draws this long before a freeze's start go into its record (their cost lands at a later sync call). */
export const FIRST_DRAW_LEAD_MS = 1000

type Post = (path: string, body: unknown, keepalive: boolean) => void

function postJson(path: string, body: unknown, keepalive: boolean): void {
  try {
    void fetch(resolve(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive }).catch(() => {})
  } catch {
    // A record is a diagnostic: the film goes on without it.
  }
}

const round = (ms: number) => Math.round(ms * 10) / 10

/** pagePaintCause: "page paint: N new elements (top kind)", then " · unwarmed: a, b" for the kinds no warm-up painted. */
export function pagePaintCause(count: number, top: string, unwarmed: readonly string[]): string {
  const base = `page paint: ${count} new element${count > 1 ? 's' : ''} (${top})`
  return unwarmed.length ? `${base} · unwarmed: ${unwarmed.slice(0, 6).join(', ')}` : base
}
const fileOf = (url: string) => url.split('?')[0].split('/').pop() ?? url

interface Episode {
  start: number
  end: number
  frames: number
  worstMs: number
  filmBefore: number
  filmAfter: number
  frameMs: number
  programsBefore: number
  programsAfter: number
}

interface LoafScript { invoker?: string; invokerType?: string; sourceURL?: string; sourceFunctionName?: string; duration: number; forcedStyleAndLayoutDuration?: number }
interface Loaf extends PerformanceEntry { blockingDuration?: number; renderStart?: number; styleAndLayoutStart?: number; scripts?: readonly LoafScript[] }

export interface FreezeWatchOptions {
  post?: Post
  renderer?: () => THREE.WebGLRenderer | null
  /** performance.timeOrigin: page times to wall-clock milliseconds. */
  origin?: number
  observe?: boolean
  /** The JS stack sampler; default `JsSampler.create()` when observing, none otherwise. */
  sampler?: Pick<JsSampler, 'stacks' | 'dispose'> | null
  /** The freeze-class detectors (freezeClasses3d: 2D canvas first paints, image and audio decodes); default: when observing. */
  classes?: boolean
}

export class FreezeWatch3d {
  readonly id: string
  private readonly post: Post
  private readonly renderer: () => THREE.WebGLRenderer | null
  private readonly origin: number
  private last: number | null = null
  private lastFilm = 0
  private lastPrograms = 0
  private hidden = false
  private open: Episode | null = null
  private queue: unknown[] = []
  private sent = 0
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private readonly renew: ReturnType<typeof setInterval> | null
  private readonly loafs: Loaf[] = []
  private readonly tasks: PerformanceEntry[] = []
  private readonly added: { at: number; kind: string; paint: string }[] = []
  private loafObserver: PerformanceObserver | null = null
  private taskObserver: PerformanceObserver | null = null
  private dom: MutationObserver | null = null
  private readonly onVisibility = () => { if (document.visibilityState === 'hidden') this.hidden = true }
  private disposed = false
  /** The JS stack sampler (Diagnostics on and the page's policy allows it), null otherwise. */
  private readonly sampler: Pick<JsSampler, 'stacks' | 'dispose'> | null
  /** Ends the hold on the freeze-class detectors, null when they were not asked for. */
  private readonly endClasses: (() => void) | null

  constructor(opts: FreezeWatchOptions = {}) {
    this.post = opts.post ?? postJson
    this.renderer = opts.renderer ?? (() => null)
    this.origin = opts.origin ?? performance.timeOrigin
    this.id = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    if (opts.observe !== false) this.observeAll()
    this.sampler = opts.sampler !== undefined ? opts.sampler : opts.observe !== false ? JsSampler.create() : null
    // The watch exists only with diagnostics on (`whileDiagnostics`), so the patches do too.
    this.endClasses = (opts.classes ?? opts.observe !== false) ? installFreezeClasses() : null
    this.post('/api/freezes/watch', { id: this.id }, false)
    this.renew = setInterval(() => this.post('/api/freezes/watch', { id: this.id }, false), RENEW_MS)
  }

  private observeAll(): void {
    try {
      this.loafObserver = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) { this.loafs.push(e as Loaf); if (this.loafs.length > LOAF_KEPT) this.loafs.shift() }
      })
      this.loafObserver.observe({ type: 'long-animation-frame', buffered: false })
    } catch {
      this.loafObserver = null
      try {
        this.taskObserver = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) { this.tasks.push(e); if (this.tasks.length > LOAF_KEPT) this.tasks.shift() }
        })
        this.taskObserver.observe({ type: 'longtask', buffered: false })
      } catch { this.taskObserver = null }
    }
    try {
      this.dom = new MutationObserver((records) => {
        const at = performance.now()
        for (const r of records) {
          for (const n of r.addedNodes) {
            if (!(n instanceof Element)) continue
            const cls = typeof n.className === 'string' ? n.className.split(' ')[0] : ''
            this.added.push({ at, kind: cls ? `${n.tagName.toLowerCase()}.${cls}` : n.tagName.toLowerCase(), paint: paintKindOf(n) })
          }
        }
        if (this.added.length > DOM_KEPT) this.added.splice(0, this.added.length - DOM_KEPT)
      })
      this.dom.observe(document.body, { childList: true, subtree: true })
    } catch { this.dom = null }
    try { document.addEventListener('visibilitychange', this.onVisibility) } catch { /* no document */ }
  }

  private programs(): number {
    try {
      return (this.renderer()?.info as { programs?: unknown[] | null } | undefined)?.programs?.length ?? 0
    } catch { return 0 }
  }

  /**
   * system: the post's stamp (WebView2 runtime, renderer string). The renderer string is the one
   * read at the load's start (kept per context), so a post asks the GPU process nothing.
   */
  private system(): { webview2: string; renderer: string } {
    try {
      const r = this.renderer()
      return pageSystem(r ? gpuNameOf(r.getContext()) : '')
    } catch { return pageSystem() }
  }

  /** frame: a frame began at `now` (rAF time) showing film frame `filmFrame` (`frameMs` each). */
  frame(now: number, filmFrame: number, frameMs: number): void {
    if (this.disposed) return
    try {
      // The first-draw watch (firstDraws3d) is on with diagnostics from the session's start
      // (`sessionRenderer3d`), so the warm-up's states count as warmed; nothing to switch here.
      const programs = this.programs()
      if (this.last !== null && !this.hidden) {
        const gap = now - this.last
        if (gap >= FREEZE_MS) {
          if (this.open && this.last - this.open.end <= MERGE_MS) {
            this.open.end = now
            this.open.frames++
            this.open.worstMs = Math.max(this.open.worstMs, gap)
          } else {
            this.close()
            this.open = { start: this.last, end: now, frames: 1, worstMs: gap, filmBefore: this.lastFilm, filmAfter: filmFrame, frameMs, programsBefore: this.lastPrograms, programsAfter: programs }
          }
        }
      }
      if (this.open) {
        if (now - this.open.end > MERGE_MS) this.close()
        else if (now === this.open.end) { this.open.filmAfter = filmFrame; this.open.programsAfter = programs }
      }
      this.hidden = false
      this.last = now
      this.lastFilm = filmFrame
      this.lastPrograms = programs
    } catch {
      // A record is a diagnostic.
    }
  }

  /** close gathers the open freeze and queues it. */
  private close(): void {
    const e = this.open
    this.open = null
    if (!e || this.sent + this.queue.length >= MAX_PER_WATCH) return
    const record = this.gather(e)
    this.queue.push(record)
    // The JS stacks sampled inside it (jsSampler3d), added before the post (FLUSH_MS later): a long
    // callback then names what ran in it, not just the render loop's minified name.
    if (this.sampler) {
      void this.sampler.stacks(e.start - 50, e.end + 50).then((stacks) => {
        if (!stacks.length) return
        record.jsStacks = stacks.map((s) => ({ ...s, ms: round(s.ms), gapMs: round(s.gapMs) }))
        const top = stacks[0]
        const causes = record.causes as string[]
        if (top.ms >= 100) causes.push(`js ${top.stack.slice(0, 3).join(' < ')} ${Math.round(top.ms)} ms`)
      }).catch(() => undefined)
    }
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(false), FLUSH_MS)
  }

  private flush(keepalive: boolean): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    if (!this.queue.length) return
    const freezes = this.queue.splice(0, 50)
    this.sent += freezes.length
    this.post('/api/freezes', { watch: this.id, freezes, system: this.system() }, keepalive)
    if (this.queue.length) this.flushTimer = setTimeout(() => this.flush(false), FLUSH_MS)
  }

  private gather(e: Episode): Record<string, unknown> {
    const w = (typeof window !== 'undefined' ? window : {}) as { __it3dLateLinks?: LateLinkLog; __it3dFirstDraws?: FirstDrawLog; __it3dInspected?: number[]; __it3dState?: { matchId?: string | null; match?: { stage?: string | null } | null } }
    const from = e.start - 50
    const to = e.end + 50
    const ms = e.end - e.start
    const links = (w.__it3dLateLinks?.list ?? []).filter((l) => l.at >= from && l.at <= to)
    // First draws in a state the session never drew, in the freeze's frames and the second before it,
    // in draw order. Their main-thread time is near zero: the D3D executable ANGLE builds for each
    // lands at the page's next synchronous call, so they are kept by time, not by `ms` (the old
    // 20 ms floor dropped every one, and each record said none).
    const firstDraws = (w.__it3dFirstDraws?.list ?? []).filter((d) => d.at >= e.start - FIRST_DRAW_LEAD_MS && d.at <= to).sort((a, b) => a.at - b.at)
    const objects = (w.__it3dLateLinks?.objects ?? []).filter((o) => o.at >= from && o.at <= to)
    const loafs = this.loafs.filter((l) => l.startTime < e.end && l.startTime + l.duration > e.start)
    const tasks = this.tasks.filter((t) => t.startTime < e.end && t.startTime + t.duration > e.start)
    const added = this.added.filter((a) => a.at >= e.start - 200 && a.at <= e.end)
    const kinds = new Map<string, number>()
    for (const a of added) kinds.set(a.kind, (kinds.get(a.kind) ?? 0) + 1)
    const measures = typeof performance.getEntriesByType === 'function' ? performance.getEntriesByType('measure').filter((m) => m.startTime <= e.end) : []
    const steps = stepsSince(measures, e.start - 50, 10)
    const scripts = loafs.flatMap((l) => l.scripts ?? []).sort((a, b) => b.duration - a.duration).slice(0, 8)
    const filmMs = e.frameMs > 0 ? e.filmBefore * e.frameMs : null
    const jump = e.filmAfter - e.filmBefore
    // A film that jumped back, or further than 8x playback over the freeze, was sought.
    const seek = e.frameMs > 0 && (jump < 0 || jump * e.frameMs > ms * 8 + 1000)
    const newPrograms = Math.max(0, e.programsAfter - e.programsBefore)

    const causes: string[] = []
    // A DevTools heap walk (`theater.mjs heap`, which marks itself) stops the page with nothing of ours running.
    const inspected = (w.__it3dInspected ?? []).some((t) => t >= e.start - 2000 && t <= e.end)
    if (inspected) causes.push('devtools heap walk (theater.mjs heap)')
    if (seek) causes.push('seek')
    if (links.length) causes.push(`${links.length} late link${links.length > 1 ? 's' : ''} ${Math.round(links.reduce((a, l) => a + l.ms, 0))} ms`)
    // A first draw is a cause only when it ran inside the frozen frames; those in the second before are
    // kept on their own line (`firstDrawsBefore`), never as the freeze's cause (2026-12-21: three draws
    // 845 ms before a 448 ms freeze read as its cost).
    const drawsIn = firstDraws.filter((d) => d.at >= from)
    const drawsBefore = firstDraws.filter((d) => d.at < from)
    if (drawsIn.length) causes.push(`${drawsIn.length} first draw${drawsIn.length > 1 ? 's' : ''} (${drawsIn[0].material} into ${drawsIn[0].target}, new ${drawsIn[0].newIn})`)
    const pools = objects.filter((o) => o.pool)
    if (pools.length) causes.push(`late pool ${pools[0].path}`)
    else if (objects.length) causes.push(`${objects.length} object${objects.length > 1 ? 's' : ''} made late`)
    if (newPrograms) causes.push(`${newPrograms} new program${newPrograms > 1 ? 's' : ''}`)
    // The added kinds the load's HUD paint warm-up never painted (`hudPaintKinds`), by name.
    const unwarmed = unwarmedKinds(added.map((a) => a.paint))
    if (added.length) causes.push(pagePaintCause(added.length, [...kinds].sort((a, b) => b[1] - a[1])[0][0], unwarmed))
    // 2D canvases first painted, images and audio decoded in it (freezeClasses3d), each with its owner.
    const classes = freezeClassesIn(e.start, e.end)
    causes.push(...classCauses(classes))
    // The readbacks that held the page in it: where it waited on the GPU process, not what kept that busy.
    const reads = gpuReadsIn(e.start, e.end)
    causes.push(...gpuReadCauses(reads))
    const top = scripts[0]
    if (top && top.duration >= 100) causes.push(`script ${top.sourceFunctionName || top.invoker || '?'} (${fileOf(top.sourceURL ?? '')}) ${Math.round(top.duration)} ms`)
    const step = Object.entries(steps)[0]
    if (step && step[1].totalMs >= 100) causes.push(`step ${step[0]} ${Math.round(step[1].totalMs)} ms`)
    const blocked = loafs.reduce((a, l) => a + l.duration, 0) + tasks.reduce((a, t) => a + t.duration, 0)
    if ((this.loafObserver || this.taskObserver) && blocked < ms * 0.3) causes.push('main thread free (GPU or compositor)')

    return {
      id: `${this.id}-${this.sent + this.queue.length + 1}`,
      epochMs: Math.round(this.origin + e.start),
      ms: round(ms),
      frames: e.frames,
      worstFrameMs: round(e.worstMs),
      matchId: w.__it3dState?.matchId ?? null,
      stage: w.__it3dState?.match?.stage ?? null,
      view: viewSettings(this.renderer),
      filmMs: filmMs === null ? null : Math.round(filmMs),
      filmFrames: [e.filmBefore, e.filmAfter],
      seek,
      programs: [e.programsBefore, e.programsAfter],
      causes,
      lateLinks: links.slice(0, 12).map((l) => ({ at: round(l.at - e.start), ms: round(l.ms), material: l.material, path: l.path, target: l.target })),
      firstDrawsBefore: drawsBefore.slice(-12).map((d) => ({ at: round(d.at - e.start), ms: d.ms, filmS: d.filmS, material: d.material, path: d.path, target: d.target, layout: d.layout, mode: d.mode, newIn: d.newIn })),
      firstDraws: drawsIn.slice(0, 24).map((d) => ({ at: round(d.at - e.start), ms: d.ms, filmS: d.filmS, material: d.material, path: d.path, target: d.target, layout: d.layout, mode: d.mode, newIn: d.newIn })),
      lateObjects: objects.slice(0, 12).map((o) => ({ at: round(o.at - e.start), path: o.path, pool: o.pool })),
      longFrames: loafs.slice(0, 8).map((l) => ({
        at: round(l.startTime - e.start), ms: round(l.duration), blockingMs: round(l.blockingDuration ?? 0),
        renderAt: l.renderStart ? round(l.renderStart - l.startTime) : null,
        layoutAt: l.styleAndLayoutStart ? round(l.styleAndLayoutStart - l.startTime) : null,
      })),
      scripts: scripts.map((s) => ({ ms: round(s.duration), fn: s.sourceFunctionName ?? '', file: fileOf(s.sourceURL ?? ''), invoker: s.invoker ?? '', type: s.invokerType ?? '', layoutMs: round(s.forcedStyleAndLayoutDuration ?? 0) })),
      longTasks: tasks.slice(0, 8).map((t) => ({ at: round(t.startTime - e.start), ms: round(t.duration) })),
      added: {
        count: added.length, kinds: Object.fromEntries([...kinds].sort((a, b) => b[1] - a[1]).slice(0, 12)), unwarmed: unwarmed.slice(0, 12),
        canvases: classes.canvases.slice(0, 12).map((c) => ({ at: round(c.at - e.start), owner: c.owner, w: c.w, h: c.h })),
        images: classes.images.slice(0, 12).map((i) => ({ at: round(i.at - e.start), name: i.name, via: i.via, bytes: i.bytes, w: i.w, h: i.h })),
        audio: classes.audio.slice(0, 12).map((a) => ({ at: round(a.at - e.start), ms: round(a.ms), seconds: round(a.seconds), convolver: a.convolver })),
      },
      gpuReads: reads.slice(-24).map((r) => ({ at: round(r.at - e.start), ms: round(r.ms), owner: r.owner, call: r.call })),
      steps,
      jsHeapMB: (() => { const m = (performance as { memory?: { usedJSHeapSize: number } }).memory; return m ? Math.round(m.usedJSHeapSize / (1 << 20)) : null })(),
    }
  }

  /** dispose sends what is pending (keepalive) and ends the watch. */
  dispose(): void {
    if (this.disposed) return
    try {
      this.close()
      this.flush(true)
      this.disposed = true
      if (this.renew) clearInterval(this.renew)
      this.loafObserver?.disconnect()
      this.taskObserver?.disconnect()
      this.dom?.disconnect()
      this.sampler?.dispose()
      this.endClasses?.()
      // The first-draw watch follows the Diagnostics switch (`sessionRenderer3d`), not a view's life:
      // switched off here, a view's unmount left it off for every later match and clip (2026-12-20).
      document.removeEventListener('visibilitychange', this.onVisibility)
    } catch { /* already gone */ }
    this.disposed = true
    this.post('/api/freezes/watch', { id: this.id, end: true }, true)
  }
}
