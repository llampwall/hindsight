// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pageSwitch.ts — ONE ON/OFF STATE OF THE MATCH PAGE THAT IS NOT A STORED PREFERENCE, as a tiny
 * external store: the page's components read it with `usePageSwitch` (`useSyncExternalStore`),
 * and the tools' layer registry (`ui/layersHook.ts`, `window.__it3dLayers`) reads and writes the
 * SAME store, so there is never a second copy of the state.
 *
 * The switches here:
 *  - `scoreboardOpen`: the scoreboard overlay is open. Tab held opens it, its release or a window
 *    blur closes it, the transport's Scoreboard button toggles it (`screens/useScoreboardHold`);
 *  - `uiHidden`: every piece of page chrome around the 3D view (the top strip, the transport with
 *    its buttons and the timeline) is hidden the way fullscreen's idle hide hides it (`bc-hidden`:
 *    no layout change, so the 3D view keeps its size);
 *  - `timelineShown`: the timeline row under the transport (marks, the followed player's plate,
 *    the scrub bar), hidden by visibility so the view keeps its size.
 *
 * They hold for the page session only, never in storage, on purpose: the app offers no button to
 * bring the hidden chrome back, so a stored "hidden" would outlive a restart with no way back. The
 * match page puts `uiHidden` and `timelineShown` back to their initial values when it closes.
 */
import { useSyncExternalStore } from 'react'

export interface PageSwitch {
  get(): boolean
  /** Sets the state and notifies the readers (a no-op when it is already so). */
  set(on: boolean): void
  subscribe(fn: () => void): () => void
  /** The state the page starts in, and returns to with `reset`. */
  readonly initial: boolean
  reset(): void
}

export function createPageSwitch(initial: boolean): PageSwitch {
  let on = initial
  const listeners = new Set<() => void>()
  const sw: PageSwitch = {
    get: () => on,
    set: (next) => {
      if (next === on) return
      on = next
      for (const fn of listeners) fn()
    },
    subscribe: (fn) => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    initial,
    reset: () => sw.set(initial),
  }
  return sw
}

/** React's read of a switch. */
export function usePageSwitch(sw: PageSwitch): boolean {
  return useSyncExternalStore(sw.subscribe, sw.get, sw.get)
}

export const scoreboardOpen = createPageSwitch(false)
export const uiHidden = createPageSwitch(false)
export const timelineShown = createPageSwitch(true)
