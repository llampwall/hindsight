// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawClient.ts — THE PAGE'S END OF THE DRAW THREAD: makes the canvas and the worker, sends what the
 * view shows, plays each drawn frame's labels into the page and keeps the last frame for whoever asks
 * where things are on the picture.
 */
import type * as THREE from 'three'

import { onServedHudWarps, servedHudWarps } from '../../model/hudWarp'
import type { LoadState } from '../../model/loading3d_logic'
import type { HudLightSource } from '../hudLightSources3d'
import type { ActionInputsWire } from './actionInputsWire'
import { installGpuRecovery } from '../gpuRecovery3d'
import { minimapHit } from '../minimapLogic'
import { AnswerMemory } from './answered'
import type { SceneOrder } from './exportWire'
import { playersOnPicture, playerUnder, type PlayerOnPicture } from './framePick'
import { INSETS_EVERY_MS, chromeInsets } from '../topDownView3d'
import { drawSession, type DrawSession } from './drawSession'
import { forwardPreferences } from './prefsWire'
import { forwardState, momentOf } from './stateWire'
import { forwardTheme } from './themeWire'
import { haloPreferences } from '../../settings/replayPreferences'
import type { DrawnFrame, FromWorker, HudLightWire, MatchSource, ToWorker, ViewState } from './protocol'
import type { PageState, WireInput } from './workerPage'

/** The events the scene's cameras hear on the canvas, and on the window. */
const CANVAS_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'contextmenu', 'dblclick'] as const
const WINDOW_EVENTS = ['keydown', 'keyup', 'blur'] as const
const FIELDS = ['pointerId', 'pointerType', 'button', 'buttons', 'clientX', 'clientY', 'pageX', 'pageY', 'movementX', 'movementY', 'deltaX', 'deltaY', 'deltaMode', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'key', 'code', 'repeat'] as const

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? '') || el.isContentEditable === true)
}

/** themeVars: every custom property the page's own sheets set, as resolved on its root. */
export function themeVars(): Record<string, string> {
  const names = new Set<string>()
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      const style = (rule as CSSStyleRule).style
      if (style) for (const name of Array.from(style)) if (name.startsWith('--')) names.add(name)
      const inner = (rule as CSSGroupingRule).cssRules
      if (inner) walk(inner)
    }
  }
  for (const sheet of Array.from(document.styleSheets)) try { walk(sheet.cssRules) } catch { /* another origin's sheet */ }
  const root = getComputedStyle(document.documentElement)
  return Object.fromEntries([...names].map((n) => [n, root.getPropertyValue(n).trim()]))
}

/** readPageState: the page as the scene's code will find it on the draw thread. */
export function readPageState(): PageState {
  const storage: Record<string, string> = {}
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k) storage[k] = localStorage.getItem(k) ?? '' } } catch { /* no storage: the defaults */ }
  return { innerWidth: window.innerWidth, innerHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio || 1, storage, halo: haloPreferences(), cssVars: themeVars(), state: momentOf(window.__it3dState) }
}

export interface DrawClientEvents {
  onLoad?: (state: LoadState) => void
  onReady?: () => void
  /** Map textures that did not load. */
  onMissing?: (textures: number) => void
  onFrame?: (frame: DrawnFrame) => void
}

export interface OpenMatch { match: MatchSource; view: ViewState; inputs: ActionInputsWire; film: number }

export class DrawClient {
  readonly canvas: HTMLCanvasElement
  /** The last drawn frame, null before the first. */
  frame: DrawnFrame | null = null
  /** Frames drawn since the match was ready, and when the last one arrived (page time). */
  drawn = 0
  private readonly session: DrawSession
  private readonly number: number
  private readonly events: DrawClientEvents
  private readonly calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private readonly lightSeq = new Map<HudLightSource, number>()
  private nextCall = 1
  private closed = false
  /** What the draw thread wrote to its console this match, for the tools. */
  readonly said: string[] = []
  private overview = false
  private insetsAt = -Infinity
  private insets = { top: 0, bottom: 0 }
  /** Orders sent so far (`tell`). */
  orders = 0
  private recording: SceneOrder[] | null = null
  private readonly memory = new AnswerMemory((method, args) => this.call(method, ...args))
  private nextFrame: (() => void)[] = []
  private readonly stops: (() => void)[] = []

  private readonly heard = (m: FromWorker) => this.take(m)

  constructor(host: HTMLElement, events: DrawClientEvents, session = drawSession()) {
    this.events = events
    this.session = session
    this.canvas = session.canvas
    this.number = ++session.match
    session.hear = this.heard
    session.failed = () => { if (!session.spoke) events.onLoad?.({ kind: 'error' } as LoadState) }
    host.append(this.canvas, session.labels)
    // The draw thread stops drawing on its own; the cover, the match's place and the reload are the page's.
    this.stops.push(installGpuRecovery({ domElement: this.canvas } as unknown as THREE.WebGLRenderer))
  }

  private post(m: ToWorker, transfer: Transferable[] = []): void {
    // A view that is closed says nothing more: the thread may be another match's.
    if (!this.closed) this.session.post(m, transfer)
  }

  open(m: OpenMatch): void {
    const canvas = this.session.handOver()
    this.post({ type: 'open', number: this.number, canvas, page: readPageState(), ...m }, canvas ? [canvas] : [])
    // Every preference written from now on, sent as it is written: the scene's readers on the draw
    // thread hear it the same frame the page's do (`prefsWire`).
    this.stops.push(forwardPreferences((page) => this.page(page)))
    // The colors the page writes from now on: the two sides' change places with the player followed.
    this.stops.push(forwardTheme((cssVars) => this.page({ cssVars })))
    // Loading, counting down, shown: the scene's records tell a freeze from a load by it.
    this.stops.push(forwardState((state) => this.page({ state })))
    // The HUD warps the page was served, sent now and whenever they change: the draw thread fetches
    // no HUD data of its own (its shield surface warm-up warps through them, `warmShieldSurface`).
    const sendWarps = () => this.post({ type: 'hudWarps', warps: servedHudWarps() })
    sendWarps()
    this.stops.push(onServedHudWarps(sendWarps))
    for (const type of CANVAS_EVENTS) this.listen(this.canvas, 'canvas', type)
    for (const type of WINDOW_EVENTS) this.listen(window, 'window', type)
  }

  private listen(target: HTMLElement | Window, on: WireInput['on'], type: string): void {
    const heard = (e: Event) => {
      if (on === 'window' && typing(e.target)) return
      if (type === 'wheel' || type === 'contextmenu') e.preventDefault()
      if (type === 'pointerdown') this.canvas.setPointerCapture?.((e as PointerEvent).pointerId)
      const fields: WireInput['fields'] = {}
      for (const k of FIELDS) {
        const v = (e as unknown as Record<string, unknown>)[k]
        if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') fields[k] = v
      }
      // The worker's canvas stands at 0, 0.
      if (on === 'canvas') {
        const box = this.canvas.getBoundingClientRect()
        for (const [x, y] of [['clientX', 'clientY'], ['pageX', 'pageY']] as const) {
          if (typeof fields[x] === 'number') fields[x] -= box.left
          if (typeof fields[y] === 'number') fields[y] -= box.top
        }
      }
      this.post({ type: 'input', input: { type, on, fields } })
    }
    target.addEventListener(type, heard, { passive: false })
    this.stops.push(() => target.removeEventListener(type, heard))
  }

  film(film: number): void {
    this.sendInsets()
    this.post({ type: 'film', film, at: performance.timeOrigin + performance.now() })
  }
  view(view: ViewState): void {
    this.overview = view.view === 'top'
    this.insetsAt = -Infinity
    this.sendInsets()
    this.post({ type: 'view', view })
  }
  /** The overview fits the map between the player's bars: their place, re-read now and then while it shows. */
  private sendInsets(): void {
    const now = performance.now()
    if (!this.overview || now - this.insetsAt < INSETS_EVERY_MS) return
    this.insetsAt = now
    const insets = chromeInsets(this.canvas)
    if (insets.top === this.insets.top && insets.bottom === this.insets.bottom) return
    this.insets = insets
    this.page({ insets })
  }
  inputs(inputs: ActionInputsWire): void { this.post({ type: 'inputs', inputs }) }
  document(doc: MatchSource['doc'], inputs: ActionInputsWire): void { this.post({ type: 'document', doc, inputs }) }
  page(page: Partial<PageState>): void { this.post({ type: 'page', page }) }
  /** global sets a console switch (`__it3dPerfOn`, `__it3dPerfToggles`) on the draw thread. */
  global(name: string, value: unknown): void { this.post({ type: 'global', name, value }) }

  /** call runs a scene method on the draw thread and gives its answer. */
  call<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
    const id = this.nextCall++
    return new Promise<T>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.post({ type: 'call', id, method, args })
    })
  }

  /** ask: a question remembered until the picture changes; throws `NotYet` until its answer is here (`answered`). */
  ask<T>(method: string, ...args: unknown[]): T { return this.memory.ask<T>(method, ...args) }
  /** askOnce: a question whose answer changes on its own (the orbit's shot), asked anew each time. */
  askOnce<T>(method: string, ...args: unknown[]): T { return this.memory.askOnce<T>(method, ...args) }
  /** tell: an order to the scene; earlier answers no longer hold. */
  tell(method: string, ...args: unknown[]): void {
    if (this.recording) { this.recording.push([method, args]); return }
    this.orders++
    this.memory.forget()
    this.call(method, ...args).catch((e: unknown) => console.warn(`draw thread: ${method}:`, e))
  }

  /** record: the orders `run` gives, kept instead of sent (an exported subframe's script time). */
  record(run: () => void): SceneOrder[] {
    const kept: SceneOrder[] = []
    this.recording = kept
    try { run() } finally { this.recording = null }
    return kept
  }

  /** wake: a resting picture draws again. */
  wake(): void { this.page({}) }

  /** settle: once everything sent so far has been taken and `frames` more frames are drawn. */
  async settle(frames: number): Promise<void> {
    // The film's frame goes out on the page's next animation frame.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    this.wake()
    await this.call('framePlayers').catch(() => undefined)
    this.memory.forget()
    const until = this.drawn + frames
    while (this.drawn < until) await new Promise((resolve) => { this.nextFrame.push(resolve as () => void) })
  }

  /** evaluate: a console expression over the live `scene` (tools). */
  evaluate<T = unknown>(expression: string): Promise<T> { return this.call<T>('evaluate', expression) }

  /**
   * light sends one HUD light: the canvases' pixels as they are now. The copies are asked for at once
   * and sent when both are made; a later paint of the same source overtakes an earlier one.
   */
  async light(source: HudLightSource, light: HTMLCanvasElement | null, cover: HTMLCanvasElement | null, rect: HudLightWire['rect'], gain: number): Promise<void> {
    const seq = (this.lightSeq.get(source) ?? 0) + 1
    this.lightSeq.set(source, seq)
    if (!light || !rect || light.width === 0 || light.height === 0) {
      this.post({ type: 'light', light: { source, light: null, cover: null, rect: null, gain: 0 } })
      return
    }
    // A bitmap is uploaded as it is: WebGL applies neither its flip nor its premultiply to one.
    const copy = (c: HTMLCanvasElement) => createImageBitmap(c, { imageOrientation: 'flipY', premultiplyAlpha: 'premultiply' })
    const [a, b] = await Promise.all([copy(light), cover && cover.width > 0 && cover.height > 0 ? copy(cover) : null])
    if (this.lightSeq.get(source) !== seq) { a.close(); b?.close(); return }
    this.post({ type: 'light', light: { source, light: a, cover: b, rect, gain } }, b ? [a, b] : [a])
  }

  /** Where the players are on the picture now shown (CSS px of the canvas). */
  players(): PlayerOnPicture[] {
    return this.frame ? playersOnPicture(this.frame, this.canvas.clientWidth, this.canvas.clientHeight) : []
  }
  /** Whether a point of the canvas (CSS px from its top left) is on the corner minimap. */
  minimapHit(x: number, y: number): boolean {
    const rect = this.frame?.minimap
    return !!rect && minimapHit(rect, x, y)
  }
  /** The player under a page point, null for none. */
  playerAt(clientX: number, clientY: number): PlayerOnPicture | null {
    const box = this.canvas.getBoundingClientRect()
    return playerUnder(this.players(), clientX - box.left, clientY - box.top)
  }

  private take(m: FromWorker): void {
    switch (m.type) {
      case 'load': this.events.onLoad?.(m.state); break
      case 'ready': this.events.onReady?.(); break
      case 'missing': this.events.onMissing?.(m.textures); break
      case 'frame':
        this.frame = m.frame
        this.drawn++
        this.events.onFrame?.(m.frame)
        for (const f of this.nextFrame.splice(0)) f()
        break
      case 'answer': {
        const waiting = this.calls.get(m.id)
        this.calls.delete(m.id)
        if (m.error !== undefined) waiting?.reject(new Error(m.error))
        else waiting?.resolve(m.value)
        break
      }
      // The page's own recovery (`gpuRecovery3d`) hears it on the canvas, as it would its own context's.
      case 'context': this.canvas.dispatchEvent(new Event(m.event)); break
      case 'log':
        if (this.said.length < 200) this.said.push(`${m.level}: ${m.text}`)
        console[m.level](`[draw thread] ${m.text}`); break
    }
  }

  close(): void {
    for (const stop of this.stops.splice(0)) stop()
    for (const c of this.calls.values()) c.reject(new Error('the draw thread closed'))
    this.calls.clear()
    for (const f of this.nextFrame.splice(0)) f()
    this.closed = true
    this.session.leave(this.number)
    // Another view may have taken the thread already.
    if (this.session.hear !== this.heard) return
    this.session.hear = this.session.failed = null
    this.canvas.remove()
    this.session.labels.remove()
  }
}
