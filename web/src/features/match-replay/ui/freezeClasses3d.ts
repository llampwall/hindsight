// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * freezeClasses3d.ts — THE FREEZE CLASSES NO DRAW WATCH SEES, EACH WITH ITS OWNER.
 *
 * Three kinds of work freeze the film without a WebGL draw or a new page element to name them:
 *   - canvases: a 2D canvas first painted (or first painted at a new size) after the match shows.
 *     A first raster of a new kind of 2D draw builds GPU pipelines in the GPU process while WebGL waits.
 *     `getContext('2d')` hands out a context whose `drawImage`, `putImageData`, `fillRect` and `fill`
 *     note the first paint per (canvas, width x height); the owner is the canvas's `paintKindOf` and
 *     the first stack frame outside the patch (function and file).
 *   - images: an image decoded after the match shows: a resource entry for an `<img>`, a CSS `url()`
 *     or another image fetch, `HTMLImageElement.decode` and `createImageBitmap`.
 *   - audio: `BaseAudioContext.decodeAudioData` and a `ConvolverNode`'s buffer set.
 * Each keeps a short ring of entries stamped with `performance.now()`, recorded only while the match
 * is shown (stage countdown or ready). The freeze watch installs it with itself (diagnostics on) and
 * takes the entries inside each freeze (`freezeClassesIn`); `window.__it3dFreezeClasses` gives the
 * counts since the match showed (`freezeClassCounts`). Uninstalled, every patch is put back, and a
 * context patched while installed passes straight through. Recording never throws.
 */
import { paintKindOf } from './hudPaintKinds'

export interface CanvasPaintEntry { at: number; w: number; h: number; owner: string }
export interface ImageDecodeEntry { at: number; name: string; via: string; bytes: number | null; w: number | null; h: number | null }
export interface AudioDecodeEntry { at: number; end: number; seconds: number; ms: number; convolver: boolean }

export interface FreezeClassCounts {
  matchId: string | null
  canvases: number
  images: number
  audio: number
  audioSeconds: number
  convolvers: number
  /** Owners by count, most first (canvas owners; image basenames). */
  canvasOwners: Record<string, number>
  imageNames: Record<string, number>
}

export interface FreezeClassLog {
  counts(): FreezeClassCounts
  /** Clears the rings and counts (a check opening a match fresh). */
  reset(): void
}

declare global {
  interface Window {
    __it3dFreezeClasses?: FreezeClassLog
  }
}

/** How long before a freeze's start an entry still counts for it (the page paint's lead). */
export const CLASS_LEAD_MS = 200
const RING = 120
const SHOWN_STAGES = new Set(['countdown', 'ready'])
const PAINTS = ['drawImage', 'putImageData', 'fillRect', 'fill'] as const
const IMAGE_FILE = /\.(png|jpe?g|webp|gif|svg|avif|ico|bmp)(\?|#|$)/i

interface State {
  now: () => number
  shown: () => { shown: boolean; matchId: string | null }
  canvases: CanvasPaintEntry[]
  images: ImageDecodeEntry[]
  audio: AudioDecodeEntry[]
  counts: FreezeClassCounts
  /** Sizes each canvas was painted at (shown or not): a load's paint is a warm one. */
  sizes: WeakMap<object, Set<string>>
  restore: (() => void)[]
  users: number
}

let state: State | null = null
const patchedContexts = new WeakSet<object>()

const fresh = (matchId: string | null): FreezeClassCounts => ({ matchId, canvases: 0, images: 0, audio: 0, audioSeconds: 0, convolvers: 0, canvasOwners: {}, imageNames: {} })

function defaultShown(): { shown: boolean; matchId: string | null } {
  const s = typeof window !== 'undefined' ? (window as { __it3dState?: { matchId?: string | null; match?: { stage?: string | null } | null } }).__it3dState : undefined
  return { shown: !!s?.match?.stage && SHOWN_STAGES.has(s.match.stage), matchId: s?.matchId ?? null }
}

/** shownNow: whether to record, resetting the counts when a different match shows. */
function shownNow(s: State): boolean {
  const { shown, matchId } = s.shown()
  if (!shown) return false
  if (matchId !== s.counts.matchId) s.counts = fresh(matchId)
  return true
}

function push<T>(ring: T[], e: T): void {
  ring.push(e)
  if (ring.length > RING) ring.shift()
}

const bump = (m: Record<string, number>, k: string) => { m[k] = (m[k] ?? 0) + 1 }

export const basenameOf = (url: string) => url.split(/[?#]/)[0].split('/').pop() || url

/**
 * callerFrame: `fn (file:line)` of the stack's `at` frame number `skip` (0 is the innermost), from a V8
 * stack (`at fn (url:l:c)` or `at url:l:c`); `?` when the stack says nothing.
 */
export function callerFrame(stack: string | undefined, skip: number): string {
  const lines = (stack ?? '').split('\n').filter((l) => /^\s*at /.test(l))
  const line = lines[skip]
  if (!line) return '?'
  const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):\d+\)?$/.exec(line)
  if (!m) return line.trim().slice(3)
  return `${m[1] ?? '(anonymous)'} (${basenameOf(m[2])}:${m[3]})`
}

function notePaint(s: State, canvas: HTMLCanvasElement | OffscreenCanvas | undefined, stack: () => string | undefined): void {
  if (!canvas) return
  const key = `${canvas.width}x${canvas.height}`
  let seen = s.sizes.get(canvas)
  if (!seen) { seen = new Set(); s.sizes.set(canvas, seen) }
  if (seen.has(key)) return
  seen.add(key)
  if (!shownNow(s)) return
  const kind = typeof Element !== 'undefined' && canvas instanceof Element ? paintKindOf(canvas) : 'offscreen'
  // Frames: the stack thunk, notePaint, the context wrapper, then the caller.
  const owner = `${kind} @ ${callerFrame(stack(), 3)}`
  push(s.canvases, { at: s.now(), w: canvas.width, h: canvas.height, owner })
  s.counts.canvases++
  bump(s.counts.canvasOwners, owner)
}

/** patchContext: the context's paint calls note their canvas's first paint per size. */
function patchContext(ctx: object): void {
  if (patchedContexts.has(ctx)) return
  patchedContexts.add(ctx)
  const c = ctx as Record<string, unknown> & { canvas?: HTMLCanvasElement }
  for (const name of PAINTS) {
    const orig = c[name]
    if (typeof orig !== 'function') continue
    c[name] = function (this: { canvas?: HTMLCanvasElement }, ...args: unknown[]) {
      const s = state
      if (s) {
        try {
          // The stack is read only on a first paint per size (the thunk), never on every call.
          notePaint(s, this.canvas, () => new Error().stack)
        } catch { /* a diagnostic */ }
      }
      return (orig as (...a: unknown[]) => unknown).apply(this, args)
    }
  }
}

function noteImage(s: State, name: string, via: string, bytes: number | null, w: number | null, h: number | null, at?: number): void {
  try {
    if (!shownNow(s)) return
    push(s.images, { at: at ?? s.now(), name, via, bytes, w, h })
    s.counts.images++
    bump(s.counts.imageNames, name)
  } catch { /* a diagnostic */ }
}

function noteAudio(s: State, at: number, seconds: number, convolver: boolean): void {
  try {
    if (!shownNow(s)) return
    const end = s.now()
    push(s.audio, { at, end, seconds, ms: end - at, convolver })
    if (convolver) s.counts.convolvers++
    else { s.counts.audio++; s.counts.audioSeconds += seconds }
  } catch { /* a diagnostic */ }
}

function sourceName(src: unknown): { name: string; w: number | null; h: number | null } {
  try {
    if (typeof HTMLImageElement !== 'undefined' && src instanceof HTMLImageElement) return { name: basenameOf(src.currentSrc || src.src), w: src.naturalWidth || null, h: src.naturalHeight || null }
    if (typeof Blob !== 'undefined' && src instanceof Blob) return { name: `blob ${src.type || '?'}`, w: null, h: null }
    const x = src as { width?: number; height?: number; constructor?: { name?: string } }
    return { name: x?.constructor?.name ?? '?', w: x?.width ?? null, h: x?.height ?? null }
  } catch { return { name: '?', w: null, h: null } }
}

function installPatches(s: State): void {
  const w = window as Window & { BaseAudioContext?: { prototype: BaseAudioContext }; ConvolverNode?: { prototype: ConvolverNode } }
  // Canvas: the 2D contexts handed out from now on.
  if (typeof HTMLCanvasElement !== 'undefined') {
    const proto = HTMLCanvasElement.prototype
    const orig = proto.getContext
    proto.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      const ctx = (orig as (...a: unknown[]) => unknown).call(this, type, ...rest)
      if (state && type === '2d' && ctx) { try { patchContext(ctx) } catch { /* a diagnostic */ } }
      return ctx
    } as typeof proto.getContext
    s.restore.push(() => { proto.getContext = orig })
  }
  // Images: fetched (resource entries), decoded on request, made into bitmaps.
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      const obs = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as PerformanceResourceTiming[]) {
          const it = e.initiatorType
          if (it !== 'img' && !((it === 'css' || it === 'other') && IMAGE_FILE.test(e.name))) continue
          noteImage(s, basenameOf(e.name), it, e.decodedBodySize || e.encodedBodySize || null, null, null, e.responseEnd || e.startTime)
        }
      })
      obs.observe({ type: 'resource', buffered: false })
      s.restore.push(() => obs.disconnect())
    }
  } catch { /* no resource timing */ }
  if (typeof HTMLImageElement !== 'undefined' && typeof HTMLImageElement.prototype.decode === 'function') {
    const proto = HTMLImageElement.prototype
    const orig = proto.decode
    proto.decode = function (this: HTMLImageElement) {
      if (state) { const n = sourceName(this); noteImage(s, n.name, 'decode', null, n.w, n.h) }
      return orig.call(this)
    }
    s.restore.push(() => { proto.decode = orig })
  }
  if (typeof w.createImageBitmap === 'function') {
    const orig = w.createImageBitmap
    w.createImageBitmap = function (this: unknown, src: unknown, ...rest: unknown[]) {
      if (state) { const n = sourceName(src); noteImage(s, n.name, 'bitmap', typeof Blob !== 'undefined' && src instanceof Blob ? src.size : null, n.w, n.h) }
      return (orig as (...a: unknown[]) => Promise<ImageBitmap>).call(this ?? w, src, ...rest)
    } as typeof w.createImageBitmap
    s.restore.push(() => { w.createImageBitmap = orig })
  }
  // Audio: buffers decoded, convolver buffers set.
  const ac = w.BaseAudioContext?.prototype
  if (ac && typeof ac.decodeAudioData === 'function') {
    const orig = ac.decodeAudioData
    ac.decodeAudioData = function (this: BaseAudioContext, data: ArrayBuffer, ok?: DecodeSuccessCallback | null, bad?: DecodeErrorCallback | null) {
      const at = s.now()
      const p = orig.call(this, data, ok, bad)
      if (state && p && typeof p.then === 'function') void p.then((b) => noteAudio(s, at, b?.duration ?? 0, false), () => undefined)
      return p
    } as typeof ac.decodeAudioData
    s.restore.push(() => { ac.decodeAudioData = orig })
  }
  const cp = w.ConvolverNode?.prototype
  const desc = cp ? Object.getOwnPropertyDescriptor(cp, 'buffer') : undefined
  if (cp && desc?.set && desc.configurable) {
    const set = desc.set
    Object.defineProperty(cp, 'buffer', {
      ...desc,
      set(this: ConvolverNode, b: AudioBuffer | null) {
        const at = s.now()
        set.call(this, b)
        if (state && b) noteAudio(s, at, b.duration ?? 0, true)
      },
    })
    s.restore.push(() => { Object.defineProperty(cp, 'buffer', desc) })
  }
}

export interface FreezeClassesOptions {
  now?: () => number
  /** Whether the match is shown, and which; default `window.__it3dState`. */
  shown?: () => { shown: boolean; matchId: string | null }
}

/**
 * installFreezeClasses patches the page (once, counted per user) and publishes
 * `window.__it3dFreezeClasses`; the returned function ends this user's hold, and the last one
 * puts every patch back. Called by the freeze watch only, so it runs only with diagnostics on.
 */
export function installFreezeClasses(opts: FreezeClassesOptions = {}): () => void {
  if (typeof window === 'undefined') return () => {}
  if (!state) {
    const s: State = {
      now: opts.now ?? (() => performance.now()),
      shown: opts.shown ?? defaultShown,
      canvases: [], images: [], audio: [],
      counts: fresh(null),
      sizes: new WeakMap(),
      restore: [],
      users: 0,
    }
    try { installPatches(s) } catch { /* a diagnostic */ }
    state = s
    window.__it3dFreezeClasses = { counts: freezeClassCounts, reset: resetFreezeClasses }
  }
  state.users++
  let held = true
  return () => {
    if (!held || !state) return
    held = false
    if (--state.users > 0) return
    for (const r of state.restore.reverse()) { try { r() } catch { /* already gone */ } }
    state = null
    delete window.__it3dFreezeClasses
  }
}

/** freezeClassesInstalled: whether the patches are on (tests). */
export const freezeClassesInstalled = () => state !== null

/** freezeClassCounts: counts per class since the match showed, with owners; zeros when not installed. */
export function freezeClassCounts(): FreezeClassCounts {
  const c = state?.counts ?? fresh(null)
  return { ...c, audioSeconds: Math.round(c.audioSeconds * 10) / 10, canvasOwners: { ...c.canvasOwners }, imageNames: { ...c.imageNames } }
}

export function resetFreezeClasses(): void {
  if (!state) return
  state.canvases.length = 0
  state.images.length = 0
  state.audio.length = 0
  state.counts = fresh(state.counts.matchId)
}

export interface FreezeClassesIn { canvases: CanvasPaintEntry[]; images: ImageDecodeEntry[]; audio: AudioDecodeEntry[] }

/** freezeClassesIn: the entries of a freeze from `start` to `end` (CLASS_LEAD_MS before it counts; audio by overlap). */
export function freezeClassesIn(start: number, end: number, from: FreezeClassesIn | null = state): FreezeClassesIn {
  if (!from) return { canvases: [], images: [], audio: [] }
  const lo = start - CLASS_LEAD_MS
  return {
    canvases: from.canvases.filter((c) => c.at >= lo && c.at <= end),
    images: from.images.filter((i) => i.at >= lo && i.at <= end),
    audio: from.audio.filter((a) => a.end >= lo && a.at <= end),
  }
}

const more = (n: number) => (n > 1 ? ` (+${n - 1} more)` : '')

/** classCauses: the freeze's causes for the entries inside it, in the watch's style. */
export function classCauses(e: FreezeClassesIn): string[] {
  const causes: string[] = []
  const c = e.canvases[0]
  if (c) causes.push(`first canvas paint: ${c.owner} ${c.w}x${c.h}${more(e.canvases.length)}`)
  const i = e.images[0]
  if (i) causes.push(`image decoded: ${i.name}${more(e.images.length)}`)
  if (e.audio.length) {
    const decodes = e.audio.filter((a) => !a.convolver)
    const conv = e.audio.length - decodes.length
    const secs = (list: AudioDecodeEntry[]) => Math.round(list.reduce((a, x) => a + x.seconds, 0) * 10) / 10
    if (decodes.length) causes.push(`audio decoded: ${decodes.length} buffer${decodes.length > 1 ? 's' : ''}, ${secs(decodes)} s${conv ? ' (+convolver)' : ''}`)
    else causes.push(`audio decoded: convolver buffer${conv > 1 ? 's' : ''}, ${secs(e.audio)} s`)
  }
  return causes
}
