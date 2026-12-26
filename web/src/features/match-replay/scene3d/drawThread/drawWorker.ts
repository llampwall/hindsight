// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawWorker.ts — THE DRAW THREAD: the 3D scene, whole, in a worker, drawing to the page's canvas.
 *
 * The scene's own code runs here (`ReplayScene3d`, its loads, poses, effects and passes) over
 * stand-ins for the page (`workerPage`, which must stay the first import). The page sends the film
 * frame, the controls, the input events and the HUD's lights; each drawn frame answers with the
 * labels' changes, the camera and where the players stood (`protocol`).
 */
import { mirrorLog, playInput, sceneHost, setHostBox, setPageState, asPageCanvas } from './workerPage'

import * as THREE from 'three'

import { setServedHudWarps } from '../../model/hudWarp'
import { LoadProgress3d } from '../../model/loading3d_logic'
import { IDLE_WAKE_EVENTS, IdleDraw } from '../../ui/idleDraw'
import type { Action3dInputs } from '../action3dInputs'
import { poseAheadOn } from '../perfToggles3d'
import { finishPicture, ReplayScene3d, type PovStatus } from '../replayScene3d'
import { setSessionCanvas } from '../sessionRenderer3d'
import { blockedMoves } from '../../camera-script/pathCheck'
import type { CameraScript } from '../cameraScript3d'
import { preloadAssets3d } from '../preloadAssets3d'
import { unpackActionInputs } from './actionInputsWire'
import { setLabelSender } from './onDrawThread'
import type { DrawnFrame, FromWorker, MatchSource, ToWorker, ViewState } from './protocol'
import { exportFrame, exportListeners, exportWait, type ExportFrameWire, type SceneOrder } from './exportWire'
import { FilmClock } from './filmClock'
import { followNavpointOpacity, takeStoredPage } from './prefsWire'
import { loadScene } from './sceneLoad'
import { SignalClock } from './signalClock'
import { holdDrawLock } from './threadLock'

const port = globalThis as unknown as { postMessage: (m: FromWorker, transfer?: Transferable[]) => void; addEventListener: (t: 'message', f: (e: MessageEvent<ToWorker>) => void) => void }

type Said = FromWorker extends infer M ? M extends FromWorker ? Omit<M, 'match'> : never : never
/** The match everything said now is of (`open`'s number). */
let speaking = 0
const say = (m: Said, transfer: Transferable[] = [], match = speaking) => port.postMessage({ ...m, match } as FromWorker, transfer)
/** The session's canvas, handed over with its first match. */
let sessionCanvas: HTMLCanvasElement | null = null

/** This thread's warnings and errors, also in the page's console, where the tools read. */
for (const level of ['warn', 'error'] as const) {
  const own = console[level].bind(console)
  console[level] = (...args: unknown[]) => {
    own(...args)
    say({ type: 'log', level, text: args.map((a) => a instanceof Error ? a.stack ?? a.message : typeof a === 'string' ? a : String(a)).join(' ') })
  }
}

setLabelSender(() => say({ type: 'labels', dom: mirrorLog.take(), warm: true }))
followNavpointOpacity()

/** takePage: the page's size and theme, and its settings into this thread's storage copy, its readers told of each change (`prefsWire`). */
const takePage = (page: Parameters<typeof setPageState>[0]) => {
  setPageState(page)
  takeStoredPage(localStorage, page)
}

/** This moment in ms since the epoch, the clock the page and this thread share. */
const absoluteNow = () => performance.timeOrigin + performance.now()

/** The questions that are not one of the scene's own methods, by name. */
const CALLS: Record<string, (scene: ReplayScene3d, inputs: Action3dInputs, ...args: never[]) => unknown> = {
  // The sides are the asking HUD's own: an exported clip follows its player, not the page's.
  redReticle: (scene, _inputs, frame: number, held: never, enemies: string[]) => scene.redReticle(frame, { ofXuid: (x) => !enemies.includes(x ?? '') }, held),
  // The tools' reads of the live scene (`DrawClient.evaluate`): an expression over `scene`, `THREE` and `window`.
  evaluate: (scene, _inputs, expression: string) => (new Function('scene', 'THREE', `return (${expression})`) as (s: ReplayScene3d, t: typeof THREE) => unknown)(scene, THREE),
  exportFrame: (scene, _inputs, wire: ExportFrameWire) => exportFrame(scene, wire),
  exportWait: () => exportWait(),
  exportListeners: (scene, _inputs, steps: { frame: number; before: SceneOrder[] }[]) => exportListeners(scene, steps),
  checkPath: (scene, _inputs, script: CameraScript) => scene.withGameSightCast((cast) => blockedMoves(script, scene.cameraScriptSubjects(), cast)),
}

/** How far (ms of film) a picture placed ahead may be from the one its signal asks for: under one step of a 120 Hz screen. */
const AHEAD_OFF_MS = 8
/** What the page sends that leaves a placed picture as it is: `film` is checked at the signal, the rest does not touch the placing. */
const LEAVES_PLACED = new Set<ToWorker['type']>(['film', 'light', 'input', 'hudWarps'])
/** The HUD's questions of every page frame: they read the scene and change nothing. */
const ONLY_READS = new Set(['redReticle', 'magnifications', 'scopeTiming'])

class DrawThread {  private readonly canvas: HTMLCanvasElement
  private readonly number: number
  private readonly match: MatchSource
  private applied: ViewState | null = null
  private doc: MatchSource['doc']
  private assets: Awaited<ReturnType<typeof loadScene>> = null
  private view: ViewState
  private inputs: Action3dInputs
  private readonly film: FilmClock
  private askedAt = 0
  private scene: ReplayScene3d | null = null
  private readonly abort = new AbortController()
  private readonly idle = new IdleDraw()
  private readonly viewKey: number[] = []
  private readonly progress = new LoadProgress3d()
  private ready = false
  private raf = 0
  private readonly releases: (() => void)[] = []
  private failed = 0
  /** The next picture, placed and not drawn (placeAhead): its second half, its film frame, the page's request it answers, and what placing it took. */
  private ahead: { rest: ReturnType<ReplayScene3d['picture']>; film: number; askedAt: number; ms: number; signal: boolean; interval: number } | null = null
  private readonly aheadStats = { placed: 0, accepted: 0, rejected: 0, invalidated: 0, lostMs: 0 }
  private readonly signals = new SignalClock()
  /** What placing a picture takes (ms), smoothed. */
  private placing = 0
  /** placeAhead is asked for by message, so that whatever the page sent meanwhile is taken first. */
  private readonly turn = new MessageChannel()

  private readonly wake = () => this.idle.wake(performance.now())

  constructor(m: Extract<ToWorker, { type: 'open' }>) {
    takePage(m.page)
    this.number = m.number
    if (m.canvas) {
      sessionCanvas = asPageCanvas(m.canvas)
      setSessionCanvas(sessionCanvas)
      for (const event of ['webglcontextlost', 'webglcontextrestored'] as const) sessionCanvas.addEventListener(event, () => say({ type: 'context', event }))
    }
    if (!sessionCanvas) throw new Error('no canvas was handed over')
    this.canvas = sessionCanvas
    this.match = m.match
    this.doc = m.match.doc
    this.view = m.view
    this.inputs = unpackActionInputs(m.inputs, m.match.doc)
    this.film = new FilmClock(m.film)
    setHostBox(this.canvas, m.view.width, m.view.height)
    for (const e of IDLE_WAKE_EVENTS) window.addEventListener(e, this.wake)
    window.__it3dWake = this.wake
    this.turn.port1.onmessage = this.placeAhead
  }

  async open(): Promise<void> {
    let shown = ''
    const push = () => {
      const state = this.progress.snapshot()
      // `ready` is said once the first frame is drawn and the controls are on (below).
      const key = state.kind === 'loading' ? `${state.phase}|${Math.floor(state.fraction * 1000)}|${state.total}` : state.kind
      if (key === shown || state.kind === 'ready') return
      shown = key
      say({ type: 'load', state }, [], this.number)
    }
    this.progress.subscribe(push)
    push()
    try {
      const scene = new ReplayScene3d(sceneHost as HTMLDivElement)
      this.scene = scene
      this.assets = await loadScene({ scene, match: this.match, progress: this.progress, signal: this.abort.signal, view: () => this.view, inputs: () => this.inputs, film: () => this.film.read(absoluteNow()), onClose: (release) => this.releases.push(release), onMissing: (textures) => say({ type: 'missing', textures }, [], this.number) })
      if (this.abort.signal.aborted) return
      this.ready = true
      this.applyView()
      if (this.doc !== this.match.doc) this.extend()
      say({ type: 'ready' })
      this.raf = requestAnimationFrame(this.step)
    } catch (err) {
      if (this.abort.signal.aborted) return
      console.error('draw thread: the match did not load', err)
      this.progress.fail(`draw thread: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`)
    }
  }

  /** applyView gives the scene the controls that changed, as the page's own effects do (one unchanged is not set again). */
  private applyView(): void {
    const { scene, view, applied } = this
    if (!scene || !this.ready) return
    const changed = (...keys: (keyof ViewState)[]) => !applied || keys.some((k) => applied[k] !== view[k])
    if (changed('look') && JSON.stringify(applied?.look) !== JSON.stringify(view.look)) scene.setLook(view.look)
    if (changed('pov')) scene.setPov(view.pov)
    if (changed('mode')) scene.setMode(view.mode)
    if (changed('matchStartMs')) scene.setMatchStart(view.matchStartMs)
    if (changed('view')) scene.setView(view.view)
    if (changed('pov', 'mode')) scene.setTopFollowed(view.mode === 'fp' || view.mode === 'tp' ? view.pov : null)
    if (changed('fov')) scene.setFovPreference(view.fov)
    if (changed('width', 'height')) scene.resize(view.width, view.height)
    if (changed('resolutionCap')) scene.setResolutionCap(view.resolutionCap)
    this.applied = view
  }

  /** extend gives the scene the match's later document and asks for the models new in it. */
  private extend(): void {
    if (!this.scene || !this.ready) return
    this.scene.extendDocument(this.doc)
    preloadAssets3d(this.doc, this.assets?.weapons ?? null, this.assets?.armory ?? null)
  }

  private readonly step = (at: number) => {
    this.signals.signal(at, performance.now())
    // Asked for first: a frame that throws costs that frame, never the loop.
    this.raf = requestAnimationFrame(this.step)
    const { ahead, scene } = this
    const now = absoluteNow()
    const last = this.doc.frameCount - 1
    this.ahead = null
    // Placed for a film that has since paused, jumped or run on: left undrawn, and the picture made anew.
    if (scene && ahead && (ahead.signal
      ? this.film.near(ahead.film, now, AHEAD_OFF_MS, last)
      : this.film.acceptPlacement(ahead.film, now, ahead.ms, AHEAD_OFF_MS, last, ahead.interval))) {
      this.aheadStats.accepted++
      this.finish(scene, () => finishPicture(ahead.rest), ahead.film, ahead.askedAt, performance.now() - ahead.ms)
    } else {
      if (ahead) { this.aheadStats.rejected++; this.aheadStats.lostMs += ahead.ms }
      const film = this.film.read(now, last)
      if (!scene || !this.idle.shouldDraw(film)) return
      if (this.idle.isResting) scene.noteRest()
      this.finish(scene, () => scene.render(film), film, this.askedAt, performance.now())
    }
    if (poseAheadOn()) this.turn.port2.postMessage(0)
  }

  /** finish draws what is left of a picture begun `start` and tells the page of it. */
  private finish(scene: ReplayScene3d, draw: () => PovStatus, film: number, askedAt: number, start: number): void {
    let status: PovStatus = 'none'
    try {
      status = draw()
    } catch (e) {
      if (this.failed++ < 3) console.error('draw thread: a frame failed to render', e)
    }
    const script = performance.now() - start
    this.idle.drawn(film, scene.viewKey(this.viewKey), performance.now())
    this.send(scene, film, askedAt, status, script, performance.timeOrigin + start)
  }

  /**
   * placeAhead places the next picture while the thread would stand waiting for the browser's signal; the
   * signal then finds only the drawing left. Only a playing film seen through a player: a camera the viewer
   * turns by hand is read at the signal. The film frame is the one a picture begun at the signal would show.
   */
  private readonly placeAhead = () => {
    const { scene } = this
    // A one-picture census is armed in the first half and put away in the second: its picture is drawn whole.
    if (window.__it3dDrawCensus === true || window.__it3dMultiDrawCensus === true || window.__it3dDrawCapture) return
    if (!scene || !this.ready || this.ahead || !this.film.running || (this.view.mode !== 'fp' && this.view.mode !== 'tp')) return
    const start = performance.now()
    const stats = this.aheadStats
    const knobs = window.__it3dPerfToggles as { aheadGate?: string; aheadStats?: typeof stats } | undefined
    if (knobs && knobs.aheadStats !== stats) knobs.aheadStats = stats
    const signal = knobs?.aheadGate === 'signal'
    const last = this.doc.frameCount - 1
    const film = signal
      ? this.film.read(absoluteNow() + this.signals.spare(start, this.placing), last)
      : this.film.forecast(absoluteNow() + this.signals.waitAfterPlacement(start, this.placing), last)
    if (!this.idle.shouldDraw(film)) return
    const rest = scene.picture(film)
    try {
      if (rest.next().done) return
    } catch (e) {
      if (this.failed++ < 3) console.error('draw thread: a frame failed to place', e)
      return
    }
    const ms = performance.now() - start
    this.placing += (ms - this.placing) * (this.placing ? 0.1 : 1)
    stats.placed++
    this.ahead = { rest, film, askedAt: this.askedAt, ms, signal, interval: this.film.interval }
  }
  private send(scene: ReplayScene3d, film: number, askedAt: number, status: PovStatus, script: number, began: number): void {
    const players = scene.framePlayers()
    const camera = new Float32Array(32)
    const drawing: THREE.Camera = scene.drawingCamera()
    drawing.matrixWorld.toArray(camera, 0)
    drawing.projectionMatrix.toArray(camera, 16)
    const feet = new Float32Array(players.length * 3)
    players.forEach((p, i) => p.feet.toArray(feet, i * 3))
    const { raw, gpuMs, width, height } = scene.profile
    const frame: DrawnFrame = {
      film, askedAt, began, ended: absoluteNow(), camera, feet, status, ...scene.cameraAim(), dom: mirrorLog.take(), players: players.map((p) => p.xuid),
      cost: { script, players: raw[0]!, effects: raw[2]!, draw: raw[4]!, gpu: gpuMs },
      size: [width, height], minimap: scene.minimapRect, overview: scene.overviewVersion,
    }
    say({ type: 'frame', frame }, [camera.buffer, feet.buffer])
  }

  take(m: ToWorker): void {
    // What can change the scene, or draws with it, makes the placed picture an old one: it is left undrawn.
    if (this.ahead && !LEAVES_PLACED.has(m.type) && !(m.type === 'call' && ONLY_READS.has(m.method))) {
      this.aheadStats.invalidated++
      this.aheadStats.lostMs += this.ahead.ms
      this.ahead = null
    }
    switch (m.type) {
      case 'film': this.film.set(m.film, m.at); this.askedAt = m.at; return
      case 'view': {
        this.view = m.view
        setHostBox(this.canvas, m.view.width, m.view.height)
        this.applyView()
        break
      }
      case 'inputs': this.inputs = unpackActionInputs(m.inputs, this.doc); break
      case 'document':
        this.doc = m.doc
        this.inputs = unpackActionInputs(m.inputs, m.doc)
        this.extend()
        break
      case 'page': takePage(m.page); break
      case 'input': playInput(this.canvas, m.input); return
      case 'light': this.scene?.hudLightBitmap(m.light); break
      case 'hudWarps': setServedHudWarps(m.warps); break
      case 'global': (globalThis as unknown as Record<string, unknown>)[m.name] = m.value; break
      case 'call': void this.call(m.id, m.method, m.args); return
      case 'close': case 'open': case 'sizes': case 'hold': return
    }
    this.idle.wake(performance.now())
  }

  /** A scene method by name, or one of `CALLS`, its answer sent back (a picture handed over, not copied). */
  private async call(id: number, method: string, args: unknown[]): Promise<void> {
    try {
      const scene = this.scene
      if (!scene) throw new Error('no scene')
      let value: unknown
      const special = CALLS[method]
      if (special) value = await special(scene, this.inputs, ...args as never[])
      else {
        const fn = (scene as unknown as Record<string, unknown>)[method]
        if (typeof fn !== 'function') throw new Error(`the scene has no ${method}`)
        value = await (fn as (...a: unknown[]) => unknown).apply(scene, args)
      }
      const image = (value as { image?: unknown } | null | undefined)?.image
      say({ type: 'answer', id, value }, image instanceof ImageBitmap ? [image] : [], this.number)
    } catch (err) {
      say({ type: 'answer', id, error: err instanceof Error ? err.message : String(err) }, [], this.number)
    }
  }

  /** close ends the match; the thread, its renderer and what the session keeps stay for the next one. */
  close(): void {
    this.abort.abort()
    cancelAnimationFrame(this.raf)
    this.turn.port1.close()
    this.ahead = null
    for (const e of IDLE_WAKE_EVENTS) window.removeEventListener(e, this.wake)
    this.scene?.dispose()
    // After the scene let go of them: the next match on this map finds its map and models here.
    for (const release of this.releases.splice(0).reverse()) release()
    this.scene = null
    this.ready = false
    say({ type: 'labels', dom: mirrorLog.take() }, [], this.number)
  }
}

let thread: DrawThread | null = null
port.addEventListener('message', ({ data }) => {
  if (data.type === 'hold') holdDrawLock(data.lock)
  else if (data.type === 'sizes') mirrorLog.sized(data.sizes)
  else if (data.type === 'open') {
    thread?.close()
    speaking = data.number
    thread = new DrawThread(data)
    void thread.open()
  } else if (data.type === 'close') {
    thread?.close()
    thread = null
  } else thread?.take(data)
})
