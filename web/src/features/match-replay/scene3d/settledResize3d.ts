// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * settledResize3d.ts — the 3D view's drawing buffers follow the window's size once it has settled.
 *
 * Resizing the renderer and its post-processing composer reallocates every full-screen render
 * target (the scene, ambient occlusion, bloom, outline, SMAA). A window dragged by its edge, or
 * moved to a monitor of another display scale (which resizes it), reports a stream of sizes; doing
 * that reallocation for each one is a burst of GPU allocations on a machine that may already be
 * short of them. The canvas's CSS box and the camera's aspect follow every size at once (cheap,
 * the image stretches for a moment); the buffers are reallocated once, `settleMs` after the last.
 */

export const RESIZE_SETTLE_MS = 150

export interface ResizeTimers {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const browserTimers: ResizeTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export class SettledResize {
  private handle: unknown = null
  private pending: { width: number; height: number } | null = null
  private applied = false
  private readonly preview: (width: number, height: number) => void
  private readonly apply: (width: number, height: number) => void
  private readonly settleMs: number
  private readonly timers: ResizeTimers

  /**
   * `preview` runs for every size (CSS box, camera aspect); `apply` reallocates the buffers, at
   * once for the first size, then only after `settleMs` without a new one.
   */
  constructor(
    preview: (width: number, height: number) => void,
    apply: (width: number, height: number) => void,
    settleMs = RESIZE_SETTLE_MS,
    timers: ResizeTimers = browserTimers,
  ) {
    this.preview = preview
    this.apply = apply
    this.settleMs = settleMs
    this.timers = timers
  }

  request(width: number, height: number): void {
    if (width <= 0 || height <= 0) return
    this.pending = { width, height }
    if (!this.applied) {
      this.flush()
      return
    }
    this.preview(width, height)
    if (this.handle !== null) this.timers.clear(this.handle)
    this.handle = this.timers.set(() => this.flush(), this.settleMs)
  }

  /** flush applies the pending size now, if any. */
  flush(): void {
    if (this.handle !== null) this.timers.clear(this.handle)
    this.handle = null
    const p = this.pending
    if (!p) return
    this.pending = null
    this.applied = true
    this.apply(p.width, p.height)
  }

  /** cancel drops a pending size (the view is torn down). */
  cancel(): void {
    if (this.handle !== null) this.timers.clear(this.handle)
    this.handle = null
    this.pending = null
  }
}

/**
 * screenPixelRatio: the renderer's pixel ratio for the screen it is on now. The console knob wins;
 * otherwise the window's current device pixel ratio, capped at 2. Read each frame, so moving the
 * window to a monitor of another display scale draws at that monitor's density instead of the one
 * the view opened on.
 */
export function screenPixelRatio(knob: number | null, devicePixelRatio: number): number {
  return knob ?? Math.min(devicePixelRatio || 1, 2)
}

/**
 * The drawer's Resolution setting (Look section, next to the 16:9 lock): `native` leaves the
 * drawing buffer at the screen's own density (today's behavior); `1440p` and `1080p` cap its
 * HEIGHT in device pixels, so a large or high-density screen can trade sharpness for frame rate.
 * The canvas's CSS box is untouched: the browser scales the smaller buffer up to fill it. (720p was
 * dropped, Jordan 2026-12-08: nobody wants it; a stored '720p' reads back as Native.)
 */
export type Resolution3d = 'native' | '1440p' | '1080p'
export const RESOLUTION_3D_CHOICES: readonly Resolution3d[] = ['native', '1440p', '1080p']
/** The height each choice caps the drawing buffer to (device px); `native` is uncapped. */
export const RESOLUTION_3D_CAP: Record<Resolution3d, number | null> = { native: null, '1440p': 1440, '1080p': 1080 }

/**
 * resolutionPixelRatio: `ratio` (the screen's own pixel ratio, from `screenPixelRatio`) capped so
 * the drawing buffer's height never exceeds `capHeight` device pixels: `min(ratio, capHeight /
 * cssHeight)`. With the 16:9 lock on, a window large enough and `capHeight` 1080, this makes the
 * buffer exactly 1920x1080. `capHeight` null (Native) or an unknown `cssHeight` (<= 0, the canvas
 * has not laid out yet) leaves `ratio` as is.
 */
export function resolutionPixelRatio(cssHeight: number, ratio: number, capHeight: number | null): number {
  if (capHeight === null || cssHeight <= 0) return ratio
  // A hair over the exact quotient, so the renderer's floored buffer height lands on `capHeight`
  // itself: 1080 / 1079.7 x 1079.7 can come out 1079.9999..., a 1079-row buffer.
  return Math.min(ratio, (capHeight + 1e-6) / cssHeight)
}

/**
 * bufferPixels: the drawing buffer's whole size for a CSS box at `ratio`, as `WebGLRenderer.setSize`
 * makes it (floored), at least 1x1.
 */
export function bufferPixels(cssWidth: number, cssHeight: number, ratio: number): { w: number; h: number } {
  return { w: Math.max(1, Math.floor(cssWidth * ratio)), h: Math.max(1, Math.floor(cssHeight * ratio)) }
}

/** The part of the post composer `sizeComposerToBuffer` drives. */
export interface SizedComposer {
  setPixelRatio(ratio: number): void
  setSize(width: number, height: number): void
}
const composersAtOne = new WeakSet<SizedComposer>()

/**
 * sizeComposerToBuffer sizes the post composer (its two targets and every pass) to the drawing
 * buffer's whole size (`bufferPixels`), in device pixels at pixel ratio 1. The composer's own sizing
 * multiplies a CSS size by the ratio unrounded: a 1079.7 px tall box at the 1080p cap made every
 * target 1920.54x1080.30, and the depth of field's first play drew into a new 1921x1080 target the
 * warm-up never drew. Its ratio is set to 1 once (each `setPixelRatio` resizes every target).
 */
export function sizeComposerToBuffer(composer: SizedComposer, cssWidth: number, cssHeight: number, ratio: number): { w: number; h: number } {
  const size = bufferPixels(cssWidth, cssHeight, ratio)
  if (!composersAtOne.has(composer)) {
    composersAtOne.add(composer)
    composer.setPixelRatio(1)
  }
  composer.setSize(size.w, size.h)
  return size
}
