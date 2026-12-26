// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cullAnswer3d.ts — THE DEPTH PYRAMID'S ANSWER, READ ON ANOTHER THREAD.
 *
 * `getBufferSubData` answers only after every command queued before it, a passed fence or not (Edge 159;
 * docs/RETAINED-RENDERER.md), so the thread that draws stood still for about 4 ms on the pictures that
 * read an answer, 10 to 21 ms at worst (Live Fire, 2026-12-24). Here the drawing thread only draws the
 * answer into a corner of its own canvas, before the frame's last pass covers the whole canvas, takes a
 * picture of that corner (`createImageBitmap`: a copy on the card, nothing waits) and posts it to
 * `cullAnswerWorker3d.ts`, which reads it behind a fence (`cardRead3d.ts`) and posts the bytes back. The
 * answer is one texel a unit, black or white and opaque, so the trip through a picture changes nothing.
 *
 * Where a browser has no such call, or it fails once, `failed` says so and `MapCullPyramid` goes back to
 * reading the buffer itself for good.
 */

/** answerRows: a picture's RGBA rows (top row first) in the order the test wrote them (GL's, bottom row first). */
export function answerRows(data: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(width * height * 4)
  const row = width * 4
  for (let y = 0; y < height; y++) out.set(data.subarray(y * row, (y + 1) * row), (height - 1 - y) * row)
  return out
}

type AnswerCanvas = HTMLCanvasElement | OffscreenCanvas

/** What the worker is asked: a picture's bytes, `byCanvas` the way it read them before 2026-12-25. */
export interface AnswerAsk { id: number; picture: ImageBitmap; byCanvas?: boolean }

/** answerByCanvas: the console asks for the old read, a 2D canvas's (`__it3dPerfToggles.answerRead = 'canvas'`). */
export function answerByCanvas(): boolean {
  return typeof window !== 'undefined' && (window.__it3dPerfToggles as { answerRead?: unknown } | undefined)?.answerRead === 'canvas'
}

export class CullAnswerReader {
  /** It could not be used, or broke: never tried again. */
  failed = false
  private worker: Worker | null = null
  private last = 0
  private waiting: { id: number; done: (bytes: Uint8Array<ArrayBuffer> | null) => void } | null = null

  constructor(make?: () => Worker) {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined' || (!make && typeof Worker === 'undefined')) {
      this.failed = true
      return
    }
    try {
      this.worker = make ? make() : new Worker(new URL('./cullAnswerWorker3d.ts', import.meta.url), { type: 'module', name: 'cull-answer' })
      this.worker.onmessage = (e: MessageEvent<{ id: number; bytes: Uint8Array<ArrayBuffer> | null }>) => {
        if (e.data.bytes) this.settle(e.data.id, e.data.bytes)
        else this.fail()
      }
      this.worker.onerror = () => this.fail()
    } catch {
      this.failed = true
    }
  }

  /**
   * read: the bytes of the canvas's bottom left `width` x `height` pixels as drawn now, given to `done`
   * later (null: it broke, `failed` is set). A read asked while one is out replaces it.
   * No options on the picture: `premultiplyAlpha: 'none'` makes the browser read it back here and now (1 to 2.2 ms
   * on this thread against 0.1, Edge 159), and the answer is opaque, so there is nothing to keep unmultiplied.
   */
  read(canvas: AnswerCanvas, width: number, height: number, done: (bytes: Uint8Array<ArrayBuffer> | null) => void): void {
    const id = ++this.last
    this.waiting = { id, done }
    createImageBitmap(canvas, 0, canvas.height - height, width, height).then((picture) => {
      if (this.worker && this.waiting?.id === id) this.worker.postMessage({ id, picture, ...(answerByCanvas() ? { byCanvas: true } : {}) } satisfies AnswerAsk, [picture])
      else picture.close()
    }).catch(() => this.fail())
  }

  private settle(id: number, bytes: Uint8Array<ArrayBuffer>): void {
    const w = this.waiting
    if (!w || w.id !== id) return
    this.waiting = null
    w.done(bytes)
  }

  private fail(): void {
    this.failed = true
    const w = this.waiting
    this.dispose()
    w?.done(null)
  }

  dispose(): void {
    this.waiting = null
    this.worker?.terminate()
    this.worker = null
  }
}
