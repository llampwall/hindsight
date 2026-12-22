// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * answered.ts — A QUESTION TO THE SCENE THAT MAY HAVE TO WAIT.
 *
 * The tools' pose search asks the scene one thing after another and goes on from each answer. With the
 * scene on the draw thread an answer is not there at once: the asking code throws `NotYet`, `answered`
 * waits and runs the pure step again, and the answers it already had come from memory. With the scene
 * on the page nothing throws and the step runs once, as before.
 */
export class NotYet {
  readonly answer: Promise<void>
  constructor(answer: Promise<void>) { this.answer = answer }
}

/** The questions one step may ask before it is called stuck (a pose search asks some hundreds). */
const MAX_ASKS = 5000

/** answered runs `step` until every question in it has its answer. `step` must be safe to run again. */
export async function answered<T>(step: () => T): Promise<T> {
  for (let asks = 0; asks < MAX_ASKS; asks++) {
    try {
      return step()
    } catch (e) {
      if (!(e instanceof NotYet)) throw e
      await e.answer
    }
  }
  throw new Error('the scene kept answering something new to the same question')
}

/** Memory keeps a caller's answers by question, until `forget`. */
export class AnswerMemory {
  private readonly known = new Map<string, unknown>()
  private readonly asking = new Map<string, Promise<void>>()
  private readonly call: (method: string, args: unknown[]) => Promise<unknown>
  constructor(call: (method: string, args: unknown[]) => Promise<unknown>) { this.call = call }

  /** ask: the remembered answer, or `NotYet` with the question sent (once). A failed call throws its error. */
  ask<T>(method: string, ...args: unknown[]): T {
    const key = `${method}|${JSON.stringify(args)}`
    if (this.known.has(key)) {
      const v = this.known.get(key)
      if (v instanceof Error) throw v
      return v as T
    }
    let waiting = this.asking.get(key)
    if (!waiting) {
      waiting = this.call(method, args)
        .then((v) => v, (e: unknown) => e instanceof Error ? e : new Error(String(e)))
        .then((v) => { if (this.asking.get(key) === waiting) { this.known.set(key, v); this.asking.delete(key) } })
      this.asking.set(key, waiting)
    }
    throw new NotYet(waiting)
  }

  /** askOnce: as `ask`, the answer given once and not kept: the next time it is asked anew. */
  askOnce<T>(method: string, ...args: unknown[]): T {
    const value = this.ask<T>(method, ...args)
    this.known.delete(`${method}|${JSON.stringify(args)}`)
    return value
  }

  /** forget: the picture changed (another film frame, another camera): old answers no longer hold. */
  forget(): void {
    this.known.clear()
    this.asking.clear()
  }
}
