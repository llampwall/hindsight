// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pictureWindow — the picture in a window of its own, the controls left in this one.
 *
 * The picture window is a popup of this page (`window.open(.., 'it3d-output')`), which the app
 * shell hosts in a plain window with a title bar and no address bar, its picture 1920x1080
 * (third_party webview.h, `it3d_output`; `cmd/infinite-theater-3d/window_output_windows.go`
 * frames it). The popup keeps its opener link, so the page MOVES its picture host (the live WebGL canvas and the overlays over
 * it) into the popup's document: one scene, one WebGL context, its programs already warm, and the
 * same React tree driving it from this window. Closing the popup moves the host back. Nothing is
 * mirrored and nothing reloads.
 *
 * The popup's document gets the app's stylesheets and this document's root attributes (the theme
 * tokens set on <html>), kept in sync, or the overlays' CSS colors fall back to black. While it
 * holds the picture, its own frames drive the film's clock (`frameClock`), so covering this window
 * does not stop playback.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { isTypingTarget } from '../features/match-replay/hooks/useReplayShortcuts'
import { refreshFrameWindow, setFrameWindow } from '../lib/frameClock'

/** The window.open target the app shell hosts as the picture window (its native name). */
export const PICTURE_TARGET = 'it3d-output'
/** Where the picture window was last (screen px "x,y"), this machine. */
export const PICTURE_AT_KEY = 'it3d.pictureWindow.at'
/** The popup document's mark once dressed (a replaced initial document has none). */
const MARK = 'data-it3d-picture'
/** How often the popup is checked (ms): dressed and holding the picture, or closed. */
const CHECK_MS = 200
/** The picture's size in its window, device px, whatever the window's size. */
export const PICTURE_W = 1920
export const PICTURE_H = 1080

/**
 * pinnedPictureStyle — the picture host's style in a picture window whose client area is
 * `viewW` x `viewH` CSS px at `dpr`: exactly 1920x1080 device px of layout, CSS-scaled to fit and
 * centered. The 3D view sizes its canvas and every render target from the host's layout box, which
 * a transform leaves alone, so a window that grows (full screen over a 5120x2160 monitor) only
 * scales the composited picture: nothing is reallocated. Resizing the picture with the window
 * instead froze the page on full screen and back (seen 2026-12-05).
 */
export function pinnedPictureStyle(viewW: number, viewH: number, dpr: number): string {
  const ratio = dpr > 0 ? dpr : 1
  const w = PICTURE_W / ratio
  const h = PICTURE_H / ratio
  const s = viewW > 0 && viewH > 0 ? Math.min(viewW / w, viewH / h) : 1
  const x = Math.round((viewW - w * s) / 2)
  const y = Math.round((viewH - h * s) / 2)
  return `position:absolute;left:0;top:0;width:${w}px;height:${h}px;transform-origin:0 0;transform:translate(${x}px,${y}px) scale(${s})`
}

declare global {
  interface Window {
    /** App shell: gives the open picture window its fixed 1920x1080 form, title and icon. */
    it3dOutputFrame?: () => void
    /** App shell: the open picture window frameless over its whole monitor (true) or back in its
     *  frame; answers whether it is full screen now. */
    it3dOutputFullscreen?: (on: boolean) => Promise<boolean>
  }
}

/** pictureFeatures — the window.open features: at its last place, else beside the opener's top left. */
export function pictureFeatures(saved: string | null, openerX: number, openerY: number): string {
  const m = saved ? /^(-?\d+),(-?\d+)$/.exec(saved) : null
  const [x, y] = m ? [Number(m[1]), Number(m[2])] : [Math.round(openerX) + 48, Math.round(openerY) + 48]
  return `popup,left=${x},top=${y},width=1920,height=1080`
}

/** copyRoot — the root's attributes (class, style tokens, data-*) from one <html> to the other. */
function copyRoot(from: Element, to: Element): void {
  for (const a of Array.from(to.attributes)) if (a.name !== MARK && !from.hasAttribute(a.name)) to.removeAttribute(a.name)
  for (const a of Array.from(from.attributes)) if (to.getAttribute(a.name) !== a.value) to.setAttribute(a.name, a.value)
}

/**
 * dressPictureWindow — makes `doc` the picture's page: the app's stylesheets (links by absolute URL, inline
 * styles copied), the root attributes of `from` kept in sync, a black body with no margin.
 * Returns the stopper of the sync.
 */
export function dressPictureWindow(doc: Document, from: Document): () => void {
  doc.title = 'Hindsight picture'
  for (const node of Array.from(from.querySelectorAll('link[rel="stylesheet"], style'))) {
    if (node instanceof HTMLLinkElement || (node as Element).tagName === 'LINK') {
      const link = doc.createElement('link')
      link.rel = 'stylesheet'
      link.href = (node as HTMLLinkElement).href
      doc.head.appendChild(link)
    } else {
      const style = doc.createElement('style')
      style.textContent = node.textContent
      doc.head.appendChild(style)
    }
  }
  copyRoot(from.documentElement, doc.documentElement)
  doc.documentElement.setAttribute(MARK, '')
  doc.body.style.cssText = 'margin:0;width:100vw;height:100vh;overflow:hidden;background:#000;position:relative'
  if (typeof MutationObserver === 'undefined') return () => {}
  const watch = new MutationObserver(() => copyRoot(from.documentElement, doc.documentElement))
  watch.observe(from.documentElement, { attributes: true })
  return () => watch.disconnect()
}

/** rememberPlace keeps where the open picture window is, for its next opening. */
function rememberPlace(win: Window): void {
  try {
    if (!win.closed) localStorage.setItem(PICTURE_AT_KEY, `${Math.round(win.screenX)},${Math.round(win.screenY)}`)
  } catch { /* the place is a convenience */ }
}

/**
 * relayKey — a key pressed or released in the picture window, given to this page as if it had the
 * focus: every key listener of the page hears it (the shortcuts, the scoreboard's Tab, the free
 * camera, the draw thread's), and a key the page takes does nothing else in the picture window.
 */
function relayKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || isTypingTarget(e.target)) return
  const { key, code, location, repeat, ctrlKey, shiftKey, altKey, metaKey } = e
  const copy = new KeyboardEvent(e.type, { key, code, location, repeat, ctrlKey, shiftKey, altKey, metaKey, bubbles: true, cancelable: true })
  if (!document.body.dispatchEvent(copy)) e.preventDefault()
}

/** relayBlur — the picture window lost the focus: a key held there is let go here too. */
function relayBlur(): void {
  window.dispatchEvent(new Event('blur'))
}

export interface PictureWindow {
  /** The picture is in its own window. */
  open: boolean
  /** Open it (the picture moves there), or close it (the picture comes back). */
  toggle: () => void
}

/**
 * usePictureWindow — the picture window for `host` (the picture's host element). `home` is where
 * the host goes back to (the layout's picture slot). Closing the window, by its own X or by
 * `toggle`, brings the picture back; so does leaving the match. In the app, a double-click in the
 * window (or F) puts it full screen and back, and Escape leaves full screen. Every other key does
 * there what it does in this window (`relayKey`).
 */
export function usePictureWindow(host: HTMLElement, home: () => HTMLElement | null): PictureWindow {
  const [win, setWin] = useState<Window | null>(null)
  const homeRef = useRef(home)
  homeRef.current = home

  // The host's own style (the layout's slot fill), put back when it comes home unpinned.
  const homeStyle = useRef<string | null>(null)
  const bringHome = useCallback(() => {
    if (homeStyle.current !== null) {
      host.style.cssText = homeStyle.current
      homeStyle.current = null
    }
    const slot = homeRef.current()
    if (slot && host.parentElement !== slot) slot.appendChild(host)
  }, [host])

  useEffect(() => {
    if (!win) return
    let stop: (() => void) | null = null
    let full = false
    let pinned = ''
    const setFullscreen = (on: boolean) => {
      const bind = window.it3dOutputFullscreen
      if (bind) void Promise.resolve(bind(on)).then((now) => { full = !!now }, () => {})
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && full) { e.preventDefault(); return setFullscreen(false) }
      // F is this window's own full screen: a key pressed here may not put the other one full screen.
      if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault()
        if (!e.repeat) setFullscreen(!full)
        return
      }
      relayKey(e)
    }
    const onDbl = () => setFullscreen(!full)
    const pin = () => {
      if (win.closed || host.parentElement !== win.document?.body) return
      const css = pinnedPictureStyle(win.innerWidth, win.innerHeight, win.devicePixelRatio || 1)
      if (css !== pinned) host.style.cssText = pinned = css
    }
    const place = () => {
      if (win.closed) return setWin(null)
      const doc = win.document
      if (!doc?.body) return
      if (!doc.documentElement.hasAttribute(MARK)) {
        // A new document (the initial one was replaced): dress it, and bring the picture home
        // before this one goes, so the canvas never sits in a destroyed document.
        stop?.()
        stop = dressPictureWindow(doc, document)
        win.addEventListener('pagehide', bringHome)
        // Minimized, it gives no frames: the clock moves to this window until it is shown again.
        doc.addEventListener('visibilitychange', refreshFrameWindow)
        win.addEventListener('keydown', onKey)
        win.addEventListener('keyup', relayKey)
        win.addEventListener('blur', relayBlur)
        doc.addEventListener('dblclick', onDbl)
        win.addEventListener('resize', pin)
      }
      if (host.parentElement !== doc.body) {
        // Pinned before it moves in: its layout box is 1920x1080 device px from its first frame there.
        if (homeStyle.current === null) homeStyle.current = host.style.cssText
        host.style.cssText = pinned = pinnedPictureStyle(win.innerWidth, win.innerHeight, win.devicePixelRatio || 1)
        doc.body.appendChild(host)
      }
      pin()
    }
    place()
    // The picture's frames now come from its own window (`frameClock`).
    setFrameWindow(win)
    const timer = setInterval(place, CHECK_MS)
    // The shell frames the window once it exists (the request is hosted asynchronously).
    const frames = [0, 300, 1200].map((ms) => setTimeout(() => window.it3dOutputFrame?.(), ms))
    // This page going (a reload, the app closing) leaves no window behind.
    const onLeave = () => { if (!win.closed) win.close() }
    window.addEventListener('pagehide', onLeave)
    return () => {
      clearInterval(timer)
      frames.forEach(clearTimeout)
      window.removeEventListener('pagehide', onLeave)
      try {
        win.removeEventListener('resize', pin)
        win.removeEventListener('keydown', onKey)
        win.removeEventListener('keyup', relayKey)
        win.removeEventListener('blur', relayBlur)
      } catch { /* a closed window */ }
      // A key still held there was let go nowhere: its window is gone.
      relayBlur()
      setFrameWindow(null)
      stop?.()
      rememberPlace(win)
      bringHome()
      if (!win.closed) win.close()
    }
  }, [win, host, bringHome])

  const toggle = useCallback(() => {
    if (win) return setWin(null)
    let saved: string | null = null
    try { saved = localStorage.getItem(PICTURE_AT_KEY) } catch { /* none */ }
    const opened = window.open('about:blank', PICTURE_TARGET, pictureFeatures(saved, window.screenX, window.screenY))
    if (opened) setWin(opened)
  }, [win])

  return { open: win !== null, toggle }
}
