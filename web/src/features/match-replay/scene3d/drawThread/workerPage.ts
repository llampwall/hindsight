// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * workerPage.ts — THE PAGE, AS THE SCENE'S CODE FINDS IT ON THE DRAW THREAD.
 *
 * The scene reads a handful of page things: a document that makes elements, the window's size and
 * pixel ratio, stored settings, theme colors, and the input events its cameras listen to. A worker has
 * none of them. This module puts stand-ins on the worker's global, filled from what the page sends
 * (`PageState`), so the scene's own code runs unchanged.
 *
 * It must be the worker's FIRST import: several modules read `window` as they load.
 */
import { MIRROR_BODY, MIRROR_HOST, MirrorElement, MirrorLog } from './mirrorDom'
import { pngUrl } from './pngUrl'
import { markDrawThread, setPageInsets } from './onDrawThread'
import type { StoredPage } from './prefsWire'
import type { PageMoment } from './stateWire'

/** What the page sends of itself; its settings (`storage`, then each write) are taken by `takeStoredPage`. */
export interface PageState extends StoredPage {
  innerWidth: number
  innerHeight: number
  devicePixelRatio: number
  /** The page's `localStorage`, copied. */
  storage: Record<string, string>
  /** The theme's custom properties (`--name`), resolved on the page's root element: all of them, then each that changes (`themeWire`). */
  cssVars: Record<string, string>
  /** The player's chrome over the canvas (`chromeInsets`), for the overview. */
  insets?: { top: number; bottom: number }
  /** The match and its stage (`stateWire`), this thread's `window.__it3dState`. */
  state?: PageMoment
}

/** An input event as it crosses: its type, where it was heard, and the fields the cameras read. */
export interface WireInput {
  type: string
  on: 'canvas' | 'window'
  fields: Record<string, string | number | boolean>
}

const G = globalThis as unknown as Record<string, unknown>
const log = new MirrorLog()
let cssVars: Record<string, string> = {}

/** A copy of the page's storage: what the scene writes stays on this thread. */
class MemoryStorage {
  private readonly map = new Map<string, string>()
  get length(): number { return this.map.size }
  key(i: number): string | null { return [...this.map.keys()][i] ?? null }
  getItem(k: string): string | null { return this.map.get(k) ?? null }
  setItem(k: string, v: string): void { this.map.set(k, String(v)) }
  removeItem(k: string): void { this.map.delete(k) }
  clear(): void { this.map.clear() }
}
const storage = new MemoryStorage()

/** `new Image()`: a file fetched and decoded to a bitmap, which `drawImage` takes in its place (below). */
class WorkerImage extends EventTarget {
  bitmap: ImageBitmap | null = null
  onload: (() => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  crossOrigin: string | null = null
  decoding = 'async'
  private url = ''
  private loading: Promise<void> = Promise.resolve()
  get naturalWidth(): number { return this.bitmap?.width ?? 0 }
  get naturalHeight(): number { return this.bitmap?.height ?? 0 }
  get width(): number { return this.naturalWidth }
  get height(): number { return this.naturalHeight }
  get complete(): boolean { return this.url === '' || this.bitmap !== null }
  get src(): string { return this.url }
  set src(url: string) {
    this.url = url
    this.loading = fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.blob() })
      .then((b) => createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }))
      .then((b) => { this.bitmap = b; this.onload?.(); this.dispatchEvent(new Event('load')) })
    this.loading.catch((e: unknown) => { this.onerror?.(e); this.dispatchEvent(new Event('error')) })
  }
  decode(): Promise<void> { return this.loading }
}

/** The element methods and size an `OffscreenCanvas` lacks and its users (three, the cameras) call. */
export function asPageCanvas(canvas: OffscreenCanvas): HTMLCanvasElement {
  const box = { width: canvas.width, height: canvas.height }
  const extra = {
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    clientWidth: { get: () => box.width },
    clientHeight: { get: () => box.height },
  }
  const c = canvas as unknown as Record<string, unknown>
  Object.defineProperties(canvas, { clientWidth: extra.clientWidth, clientHeight: extra.clientHeight })
  Object.assign(c, {
    style: extra.style, dataset: extra.dataset, nodeName: 'CANVAS', ownerDocument: doc, parentElement: null,
    setPageBox: (width: number, height: number) => { box.width = width; box.height = height },
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, right: box.width, bottom: box.height, width: box.width, height: box.height }),
    // The canvas's pixels as a data URL (`pngUrl`): the capture ring's masks.
    toDataURL: () => {
      const g = canvas.getContext('2d')
      return g ? pngUrl(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height) : 'data:,'
    },
    getRootNode: () => doc,
    setPointerCapture: () => {}, releasePointerCapture: () => {}, hasPointerCapture: () => false,
    setAttribute: () => {}, remove: () => {}, focus: () => {},
  })
  return canvas as unknown as HTMLCanvasElement
}

const make = (tag: string, ns: string | null) => {
  if (tag.toLowerCase() === 'canvas') return asPageCanvas(new OffscreenCanvas(300, 150))
  if (tag.toLowerCase() === 'img') return new WorkerImage()
  return new MirrorElement(log, tag, ns, doc)
}

/** The document: elements that record, and the events OrbitControls hears on it. */
const doc: Record<string, unknown> & EventTarget = Object.assign(new EventTarget() as Record<string, unknown> & EventTarget, {
  createElement: (tag: string) => make(tag, null),
  createElementNS: (ns: string, tag: string) => make(tag, ns.endsWith('xhtml') ? null : ns),
  createTextNode: (text: string) => text,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  visibilityState: 'visible',
  hidden: false,
  readyState: 'complete',
  nodeType: 9,
  fonts: G.fonts, // a worker has its own (`ensureHudFonts`)
})
const host = new MirrorElement(log, 'div', null, doc, MIRROR_HOST)
const body = new MirrorElement(log, 'div', null, doc, MIRROR_BODY)
Object.assign(doc, { body, documentElement: new MirrorElement(new MirrorLog(), 'html', null, doc, MIRROR_BODY), defaultView: G })

markDrawThread()
Object.assign(G, {
  window: G,
  document: doc,
  innerWidth: 1280,
  innerHeight: 720,
  devicePixelRatio: 1,
  Image: WorkerImage,
  Element: MirrorElement,
  HTMLElement: MirrorElement,
  HTMLImageElement: WorkerImage,
  HTMLCanvasElement: OffscreenCanvas,
  getComputedStyle: () => ({ getPropertyValue: (name: string) => cssVars[name] ?? '' }),
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }),
})
Object.defineProperty(G, 'localStorage', { value: storage, configurable: true })

// A `WorkerImage` is drawn as its bitmap.
const context = OffscreenCanvasRenderingContext2D.prototype as unknown as { drawImage: (...a: unknown[]) => void }
const drawImage = context.drawImage
context.drawImage = function (this: unknown, image: unknown, ...rest: unknown[]) {
  const source = image instanceof WorkerImage ? image.bitmap : image
  if (source) drawImage.call(this, source, ...rest)
}

/** An image uploaded to a texture goes as its bitmap; a bitmap ignores the flip a texture may ask for, a canvas follows it. */
function uploadable(gl: WebGL2RenderingContext, image: WorkerImage): TexImageSource {
  if (!image.bitmap) return new ImageData(1, 1)
  if (!gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)) return image.bitmap
  const canvas = new OffscreenCanvas(image.width, image.height)
  canvas.getContext('2d')!.drawImage(image.bitmap, 0, 0)
  return canvas
}
const webgl = WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => void>
for (const name of ['texImage2D', 'texSubImage2D']) {
  const own = webgl[name]
  webgl[name] = function (this: WebGL2RenderingContext, ...args: unknown[]) {
    const last = args.length - 1
    if (args[last] instanceof WorkerImage) args[last] = uploadable(this, args[last])
    own.apply(this, args)
  }
}

/** setPageState: the page's own size and theme, before the scene is made and at each change (its settings: `takeStoredPage`). */
export function setPageState(s: Partial<PageState>): void {
  if (s.cssVars) cssVars = { ...cssVars, ...s.cssVars }
  if (s.insets) setPageInsets(s.insets)
  if (s.state) G.__it3dState = s.state
  for (const k of ['innerWidth', 'innerHeight', 'devicePixelRatio'] as const) if (s[k] !== undefined) G[k] = s[k]
}

/** The scene's host element (the page's view box), and the recorder its labels write to. */
export const sceneHost = host as unknown as HTMLElement
export const mirrorLog = log

/** setHostBox: the view's size in the page's CSS px: the host's and the canvas's. */
export function setHostBox(canvas: HTMLCanvasElement, width: number, height: number): void {
  host.setBox(width, height)
  ;(canvas as unknown as { setPageBox: (w: number, h: number) => void }).setPageBox(width, height)
}

/** playInput dispatches a page event here: on the canvas (and, for a move or release, the document, as a bubble would), or the window. */
export function playInput(canvas: HTMLCanvasElement, input: WireInput): void {
  const event = () => Object.assign(new Event(input.type, { cancelable: true }), input.fields)
  if (input.on === 'window') {
    ;(globalThis as unknown as EventTarget).dispatchEvent(event())
    doc.dispatchEvent(event())
    return
  }
  canvas.dispatchEvent(event())
  ;(globalThis as unknown as EventTarget).dispatchEvent(event())
}
