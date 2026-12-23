// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawSession.ts — THE PAGE'S ONE DRAW THREAD, kept from match to match.
 *
 * The thread holds the renderer, its compiled programs and the map and models kept for the next match
 * (`sessionRenderer3d`, the session's asset caches), so it outlives a view: a closing view takes its
 * canvas and labels off the page, the next one puts them back. A canvas is handed to a worker once,
 * so the two live and end together.
 */
import { noteWarmed } from '../../ui/hudPaintKinds'
import { MirrorPage, type MirrorOp } from './mirrorDom'
import type { FromWorker, ToWorker } from './protocol'
import { drawLockName, earlierThreadGone } from './threadLock'

export interface DrawSession {
  readonly canvas: HTMLCanvasElement
  readonly labels: HTMLDivElement
  /** The next match's number: what the thread says of an earlier one is not the shown one's. */
  match: number
  /** The shown match's listener, null while none is open. */
  hear: ((m: FromWorker) => void) | null
  /** An error no code of the thread caught. */
  failed: ((message: string) => void) | null
  /** Whether the thread ever spoke (its script loaded). */
  spoke: boolean
  post(m: ToWorker, transfer?: Transferable[]): void
  /** The view of match `number` is gone: the thread closes it `CLOSE_AFTER_MS` later, unless another match closes it first. */
  leave(number: number): void
  /** The canvas for the thread, once; null when it already has it. */
  handOver(): OffscreenCanvas | null
}

/**
 * A thread told to close its match and then ended by a reload in the same moment never went away: it was
 * ending its own workers as it was ended itself, and kept the match's memory (6 GB) for the life of the
 * app. A reload with the match still open ends it cleanly, so a closed view's match waits this long.
 */
export const CLOSE_AFTER_MS = 1000

let current: DrawSession | null = null

const newWorker = () => new Worker(new URL('./drawWorker.ts', import.meta.url), { type: 'module', name: 'draw' })

/** drawSession: the page's draw thread, started at its first use. */
export function drawSession(start: () => Worker = newWorker): DrawSession {
  if (current) return current
  // Asked before this thread takes the lock itself; what is said to it until then waits, in order.
  const lock = drawLockName()
  const gone = earlierThreadGone(lock)
  const worker = start()
  let held: [ToWorker, Transferable[]][] | null = null
  if (lock && gone) {
    worker.postMessage({ type: 'hold', lock } satisfies ToWorker)
    held = []
    void gone.then(() => {
      const waiting = held ?? []
      held = null
      for (const [m, transfer] of waiting) worker.postMessage(m, transfer)
    })
  }
  const canvas = document.createElement('canvas')
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'contain', background: '#000', touchAction: 'none' })
  const labels = document.createElement('div')
  Object.assign(labels.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
  const stage = document.createElement('div')
  document.body.appendChild(stage)
  const mirror = new MirrorPage(labels, stage)
  let handed = false
  let closing: ReturnType<typeof setTimeout> | undefined
  const session: DrawSession = {
    canvas, labels, match: 0, hear: null, failed: null, spoke: false,
    post: (m, transfer = []) => {
      // A match opening closes the one before it, on the thread.
      if (m.type === 'open') clearTimeout(closing)
      if (held) held.push([m, transfer]); else worker.postMessage(m, transfer)
    },
    leave: (number) => {
      if (number !== session.match) return
      clearTimeout(closing)
      closing = setTimeout(() => session.post({ type: 'close' }), CLOSE_AFTER_MS)
    },
    handOver: () => {
      if (handed) return null
      handed = true
      return canvas.transferControlToOffscreen()
    },
  }
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    session.spoke = true
    // Every label change is played, an earlier match's last ones too: elements are kept by number.
    const play = (ops: readonly MirrorOp[]) => {
      const sizes = mirror.play(ops)
      if (sizes.length > 0) session.post({ type: 'sizes', sizes })
    }
    if (data.type === 'frame') play(data.frame.dom)
    else if (data.type === 'labels') {
      play(data.dom)
      if (data.warm) noteWarmed([labels])
    }
    if (data.match === session.match) session.hear?.(data)
  }
  worker.onerror = (e) => {
    console.error('draw thread:', e.message, e.filename, e.lineno)
    session.failed?.(e.message)
    // Never started (its script did not load): the next view tries a new one.
    if (!session.spoke) {
      worker.terminate()
      stage.remove()
      current = null
    }
  }
  // A page that goes away (a reload after a lost graphics context, a map tried again) ends the thread
  // itself: left to the browser, a match open at that moment was still in memory half a minute later.
  // The next page waits for it to be gone (`threadLock`).
  window.addEventListener('pagehide', (e) => { if (!e.persisted) worker.terminate() })
  current = session
  return session
}

/** dropDrawSession forgets the thread (tests). */
export function dropDrawSession(): void {
  current = null
}
