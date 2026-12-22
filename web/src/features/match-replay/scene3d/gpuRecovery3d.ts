// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * gpuRecovery3d.ts — A LOST WEBGL CONTEXT RELOADS THE MATCH, VISIBLY, AND COMES BACK WHERE IT WAS.
 *
 * When the GPU process dies (Chromium's watchdog killed one stuck inside NVIDIA's driver for 93 s,
 * Recharge, 2026-12-04, crash dump 0e91f931), the context is lost and later restored, and three.js
 * then relinked every program inside draws on the new process: 119 links, 152 s of a frozen frame
 * with no word on screen. Instead, at the loss nothing draws any more, the page is covered with a
 * plain state, and the viewer's place (frame, play state, speed, viewpoint, camera) is kept in
 * sessionStorage; at the restore (proof the page may use WebGL again) the page reloads, so the
 * match comes back through the normal load (its bar, the parallel compile, the stall watchdog)
 * and the viewer returns to that place (`takeGpuResume`). With no restore within RESTORE_WAIT_MS,
 * or after RELOADS_MAX reloads inside RELOAD_WINDOW_MS, the cover asks for Ctrl+R instead.
 * In the app window the host goes first (`RestartHost`): it recreates the window in a new browser
 * process, whose GPU program cache works again, and the page reloads only if it declines.
 *
 * Nothing here can show during the hang itself: the page's main thread sits inside the stuck GL
 * call until the GPU process is killed. That needs the host (TODO: a Go-side heartbeat).
 */
import type * as THREE from 'three'
import { onDrawThread } from './drawThread/onDrawThread'

import type { CameraMode3d } from './replayScene3d'
import type { SceneView3d } from './topDownLogic'

/** The viewer's place, kept across the reload. */
export type GpuResume = {
  matchId: string
  frame: number
  playing: boolean
  speed: number
  viewpoint: string | null
  cameraMode: CameraMode3d
  view: SceneView3d
  /** Date.now() at the loss. */
  at: number
  /** The broadcast output window was open (it is opened again, at its place, once the match is back). */
  output?: boolean
}

export const RESUME_KEY = 'it3d:gpu-resume'
const RELOADS_KEY = 'it3d:gpu-reloads'
/** A resume older than this is stale (the user came back to this match some other way). */
export const RESUME_MAX_AGE_MS = 10 * 60_000
/** How long the cover waits for the restore before asking for Ctrl+R. */
export const RESTORE_WAIT_MS = 30_000
/** Automatic reloads allowed inside RELOAD_WINDOW_MS before the cover asks instead (no reload loop). */
export const RELOADS_MAX = 2
export const RELOAD_WINDOW_MS = 5 * 60_000

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function session(): Store | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage } catch { return null }
}

/** saveGpuResume keeps the viewer's place for the page after the reload. */
export function saveGpuResume(resume: GpuResume, store: Store | null = session()): void {
  try { store?.setItem(RESUME_KEY, JSON.stringify(resume)) } catch { /* no storage: the match reopens at its start */ }
}

function readResume(store: Store | null): GpuResume | null {
  try {
    const raw = store?.getItem(RESUME_KEY)
    return raw ? (JSON.parse(raw) as GpuResume) : null
  } catch {
    return null
  }
}

/** hasGpuResume: a fresh resume is waiting for `matchId` (the pre-game skips its countdown). */
export function hasGpuResume(matchId: string, now: number = Date.now(), store: Store | null = session()): boolean {
  const r = readResume(store)
  return !!r && r.matchId === matchId && now - r.at <= RESUME_MAX_AGE_MS
}

/**
 * peekGpuResume: the waiting resume for `matchId`, left in place (`takeGpuResume` removes it once the
 * match is live). The viewer reads it while the match loads, so the resumed viewpoint and camera are
 * prepared and painted under the load like a normal open's, not switched to after ready.
 */
export function peekGpuResume(matchId: string, now: number = Date.now(), store: Store | null = session()): GpuResume | null {
  const r = readResume(store)
  return r && r.matchId === matchId && now - r.at <= RESUME_MAX_AGE_MS ? r : null
}

/** takeGpuResume: the waiting resume for `matchId`, once (it is removed; a stale or other match's one too). */
export function takeGpuResume(matchId: string, now: number = Date.now(), store: Store | null = session()): GpuResume | null {
  const r = readResume(store)
  if (!r) return null
  try { store?.removeItem(RESUME_KEY) } catch { /* read-only storage */ }
  return r.matchId === matchId && now - r.at <= RESUME_MAX_AGE_MS ? r : null
}

/** reloadAllowed records one more automatic reload unless RELOADS_MAX already ran inside RELOAD_WINDOW_MS. */
export function reloadAllowed(now: number = Date.now(), store: Store | null = session()): boolean {
  let times: number[] = []
  try { times = JSON.parse(store?.getItem(RELOADS_KEY) ?? '[]') as number[] } catch { times = [] }
  times = times.filter((t) => now - t <= RELOAD_WINDOW_MS)
  if (times.length >= RELOADS_MAX) return false
  times.push(now)
  try { store?.setItem(RELOADS_KEY, JSON.stringify(times)) } catch { /* no storage: still reload */ }
  return true
}

/** The viewer that can say where it is (MatchViewScreen registers it while a match shows). */
let source: (() => GpuResume | null) | null = null
export function setGpuResumeSource(fn: (() => GpuResume | null) | null): void { source = fn }

export const COVER_RELOADING = 'The graphics process restarted. Reloading the match…'
export const COVER_RELAUNCHING = 'The graphics process restarted. Reopening the window and the match…'
export const COVER_STUCK = 'The graphics process stopped and did not come back. Press Ctrl+R to reload the match, or restart the app.'

/** The plain covering state: a fixed layer over the whole page, text only. */
function cover(text: string): void {
  if (typeof document === 'undefined') return
  let el = document.getElementById('it3d-gpu-cover')
  if (!el) {
    el = document.createElement('div')
    el.id = 'it3d-gpu-cover'
    el.setAttribute('role', 'alert')
    el.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:#0b0d10;color:#e8eaed;font:500 18px/1.5 system-ui,sans-serif;text-align:center'
    document.body.appendChild(el)
  }
  el.textContent = text
}

/**
 * The app window's host (cmd/infinite-theater-3d window_gpu_relaunch_windows.go): recreates the
 * window in a new WebView2 browser process at `href`, with the resume put back into sessionStorage;
 * true when it will, false when it declines (a relaunch already ran in the last 10 minutes, or no
 * host). A reload in the same browser process compiles every program again: Chromium stops using its
 * GPU program cache there after a GPU-process crash (143-164 s loads against 44-84 s, 2026-12-04).
 */
export type RestartHost = (href: string, resume: string) => Promise<boolean>

function hostRestart(): RestartHost | null {
  if (typeof window === 'undefined') return null
  const fn = (window as unknown as { it3dGpuRestart?: RestartHost }).it3dGpuRestart
  return typeof fn === 'function' ? (href, resume) => Promise.resolve(fn(href, resume)).then((ok) => ok === true) : null
}

export type GpuRecoveryDeps = {
  reload: () => void
  restartHost: RestartHost | null
  href: () => string
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  store: Store | null
  show: (text: string) => void
}

const defaults = (): GpuRecoveryDeps => ({
  // On the draw thread there is no page to reload: the page hears the loss too (`DrawClient`).
  reload: () => { if (!onDrawThread()) window.location.reload() },
  restartHost: hostRestart(),
  href: () => window.location.href,
  now: () => Date.now(),
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (h) => window.clearTimeout(h as number),
  store: session(),
  show: cover,
})

/**
 * installGpuRecovery listens on the session renderer's canvas. three's own listeners stay (they keep
 * the context restorable and re-create its state); this one stops every draw at the loss, since a
 * draw after the restore would relink inside the frame, and reloads at the restore.
 */
export function installGpuRecovery(renderer: THREE.WebGLRenderer, deps: Partial<GpuRecoveryDeps> = {}): () => void {
  const d = { ...defaults(), ...deps }
  const canvas = renderer.domElement
  let lost = false
  let waiting: unknown = null
  const onLost = () => {
    if (lost) return
    lost = true
    // Nothing draws from here on: the page is going away, and a draw on the restored context
    // would link its programs inside the frame (the 152 s freeze this replaces).
    const quiet = () => {}
    renderer.render = quiet as typeof renderer.render
    renderer.compile = (() => new Set()) as unknown as typeof renderer.compile
    renderer.compileAsync = (() => new Promise(() => {})) as unknown as typeof renderer.compileAsync
    const place = (() => { try { return source?.() ?? null } catch { return null } })()
    if (place) saveGpuResume({ ...place, at: d.now() }, d.store)
    d.show(COVER_RELOADING)
    console.error('it3d: WebGL context lost; the match reloads when the graphics process is back', place)
    waiting = d.setTimer(() => d.show(COVER_STUCK), RESTORE_WAIT_MS)
  }
  const reloadHere = () => {
    if (!reloadAllowed(d.now(), d.store)) {
      d.show(COVER_STUCK)
      return
    }
    console.warn('it3d: WebGL context restored; reloading the match')
    d.reload()
  }
  let restored = false
  const onRestored = () => {
    if (!lost || restored) return
    restored = true
    if (waiting !== null) d.clearTimer(waiting)
    waiting = null
    // First the host's new window (a new browser process, its program cache in use); if it
    // declines or fails, the reload here as before.
    if (!d.restartHost) return reloadHere()
    let resume = ''
    try { resume = d.store?.getItem(RESUME_KEY) ?? '' } catch { resume = '' }
    d.restartHost(d.href(), resume).then(
      (ok) => {
        if (!ok) return reloadHere()
        console.warn('it3d: WebGL context restored; the host reopens the window in a new browser process')
        d.show(COVER_RELAUNCHING)
      },
      () => reloadHere(),
    )
  }
  canvas.addEventListener('webglcontextlost', onLost)
  canvas.addEventListener('webglcontextrestored', onRestored)
  return () => {
    canvas.removeEventListener('webglcontextlost', onLost)
    canvas.removeEventListener('webglcontextrestored', onRestored)
    if (waiting !== null) d.clearTimer(waiting)
  }
}
