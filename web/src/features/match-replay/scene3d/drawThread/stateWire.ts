// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * stateWire.ts — WHERE THE MATCH HAS GOT, TOLD TO THE DRAW THREAD.
 *
 * The scene's own records name the match and tell a load from play by `window.__it3dState` (`appState`):
 * a program linked inside a draw is a freeze only once the match shows (`lateLinks3d`, `firstDraws3d`).
 * The page publishes that state as it changes; the draw thread gets the match and the name of its stage
 * when it opens and each time one of them changes, not every step of the loading bar.
 */
import { onAppState, type AppState, type MatchStage } from '../../../../lib/appState'

/** The part of the page's state the draw thread keeps, as its own `window.__it3dState`. */
export interface PageMoment {
  route: AppState['route']
  matchId?: string
  match?: { stage: MatchStage['stage'] }
  at: number
}

/** momentOf: that part of `state`. */
export function momentOf(state: AppState | undefined): PageMoment | undefined {
  if (!state) return undefined
  return { route: state.route, matchId: state.matchId, match: state.match && { stage: state.match.stage }, at: state.at }
}

/** forwardState sends the match and its stage each time one of them changes; returns the unsubscribe. */
export function forwardState(send: (state: PageMoment) => void): () => void {
  const keyOf = (s: AppState | undefined) => `${s?.route} ${s?.matchId} ${s?.match?.stage}`
  let sent = keyOf(window.__it3dState)
  return onAppState((state) => {
    if (keyOf(state) === sent) return
    sent = keyOf(state)
    send(momentOf(state)!)
  })
}
