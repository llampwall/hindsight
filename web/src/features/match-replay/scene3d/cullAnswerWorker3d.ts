// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cullAnswerWorker3d.ts — the thread that waits for the depth pyramid's answer (`cullAnswer3d.ts`): it
 * turns the small picture of the answer into its bytes. Reading a picture back from the graphics card
 * waits behind every command queued before it; here that wait holds up nothing.
 */
import { answerRows } from './cullAnswer3d'

let sheet: OffscreenCanvasRenderingContext2D | null = null

self.onmessage = (e: MessageEvent<{ id: number; picture: ImageBitmap }>) => {
  const { id, picture } = e.data
  const { width, height } = picture
  let bytes: Uint8Array<ArrayBuffer> | null = null
  try {
    // A canvas kept in main memory: the one wait is the picture's own read.
    if (!sheet || sheet.canvas.width !== width || sheet.canvas.height !== height) {
      sheet = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    }
    if (sheet) {
      sheet.globalCompositeOperation = 'copy'
      sheet.drawImage(picture, 0, 0)
      bytes = answerRows(sheet.getImageData(0, 0, width, height).data, width, height)
    }
  } catch {
    bytes = null
  }
  picture.close()
  const post = self.postMessage as unknown as (message: unknown, transfer: Transferable[]) => void
  post({ id, bytes }, bytes ? [bytes.buffer] : [])
}
