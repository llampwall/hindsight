// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cullAnswerWorker3d.ts — the thread that waits for the depth pyramid's answer (`cullAnswer3d.ts`): it
 * turns the small picture of the answer into its bytes (`cardRead3d.ts`), one picture after the other.
 * Its WebGL context is made when it starts, at the match's load.
 */
import { PictureRead } from './cardRead3d'
import { answerRows, type AnswerAsk } from './cullAnswer3d'

const read = new PictureRead()
const post = self.postMessage as unknown as (message: unknown, transfer: Transferable[]) => void
let turn: Promise<void> = Promise.resolve()

self.onmessage = (e: MessageEvent<AnswerAsk>) => {
  turn = turn.then(() => answer(e.data))
}

async function answer({ id, picture, byCanvas }: AnswerAsk): Promise<void> {
  const { width, height } = picture
  let bytes: Uint8Array<ArrayBuffer> | null = null
  try {
    const rows = await read.bytes(picture, byCanvas)
    if (rows) bytes = answerRows(rows, width, height)
  } catch {
    bytes = null
  }
  picture.close()
  post({ id, bytes }, bytes ? [bytes.buffer] : [])
}
