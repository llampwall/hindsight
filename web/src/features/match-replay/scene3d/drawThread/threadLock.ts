// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * threadLock.ts — WAITING FOR AN EARLIER PAGE'S DRAW THREAD TO BE GONE.
 *
 * A reload takes the page away at once, its draw thread only 2 to 3 seconds later. A match opened in
 * between kept the old one's memory for good: about 6 GB of memory and 1.5 GB on the card a reload
 * (Live Fire, 1080p, Standard, 2026-12-22). So the thread holds a named lock for its whole life, which
 * the browser lets go of when the thread is gone, and the next page's first match waits for it.
 *
 * The name is the window's own (sessionStorage lives through a reload), so two browser tabs never wait
 * for each other.
 */
const KEY = 'it3d:draw-thread-lock'

/** The longest a match waits; a thread that has not gone by then is not waited for. */
export const GONE_MAX_MS = 6000

/** drawLockName: this window's lock, null where it cannot be kept from page to page. */
export function drawLockName(): string | null {
  try {
    const kept = sessionStorage.getItem(KEY)
    if (kept) return kept
    const made = `it3d-draw-${Math.random().toString(36).slice(2)}`
    sessionStorage.setItem(KEY, made)
    return made
  } catch {
    return null
  }
}

/** earlierThreadGone: resolves once no thread holds `name` (or after `maxMs`); null when there is nothing to ask. */
export function earlierThreadGone(name: string | null, maxMs = GONE_MAX_MS): Promise<void> | null {
  if (!name || typeof navigator === 'undefined' || !navigator.locks) return null
  return navigator.locks.request(name, { signal: AbortSignal.timeout(maxMs) }, () => undefined).then(() => undefined, () => {
    console.warn(`draw thread: the earlier one is still there after ${maxMs} ms; opening beside it`)
  })
}

/** holdDrawLock (on the thread): takes `name` until the thread ends. */
export function holdDrawLock(name: string): void {
  void navigator.locks?.request(name, () => new Promise<never>(() => {}))
}
