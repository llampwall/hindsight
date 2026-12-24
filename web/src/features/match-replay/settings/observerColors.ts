// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * observerColors: one fixed color per TEAM (Jordan, 2026-12-09: every team color used to be
 * relative to the followed player, so following a Cobra player turned Cobra blue and Eagle red, and
 * following an Eagle player flipped it back; in a viewer that switches players constantly it read
 * as broken).
 *
 * Allegiance itself does not change: who is "ally" stays relative to the followed player (the red
 * reticle, the announcer and the sounds still read it). What changes is which game color each
 * slot carries. With team colors set, the ally slot takes the color of the ally TEAM and the enemy
 * slot the other team's, so a team keeps its color whoever is followed.
 *
 * The match screen writes both halves: each film team's color (`setObserverTeams`, chosen by the
 * rule in `teamColorRule.ts`) and the film team the picture currently calls ally
 * (`setObserverAllyTeam`, from its allegiance). `useTeamColors` reads both and serves the swapped
 * pair to every consumer.
 */
import { useSyncExternalStore } from 'react'

import type { DispositionEntry } from './dispositionPalette'

export interface ObserverState {
  /** Each film team's color while a match is shown; null otherwise (the personal pair, relative). */
  byTeam: ReadonlyMap<number, DispositionEntry> | null
  /** The film team the picture calls ally (the followed viewpoint's), null when it has none. */
  allyTeam: number | null
  /**
   * The color mode the rule chose: true for observer colors (one color per team, a match the user is
   * not in), false for friend and enemy colors. The score bar's sides follow it (`readScoreHud`).
   */
  observerColors: boolean
}

const NONE: ObserverState = { byTeam: null, allyTeam: null, observerColors: false }
let state: ObserverState = NONE
const listeners = new Set<() => void>()

function publish(next: ObserverState): void {
  if (next.byTeam === state.byTeam && next.allyTeam === state.allyTeam && next.observerColors === state.observerColors) return
  state = next
  for (const l of listeners) l()
}

function sameTeams(a: ReadonlyMap<number, DispositionEntry> | null, b: ReadonlyMap<number, DispositionEntry> | null): boolean {
  if (a === b) return true
  if (!a || !b || a.size !== b.size) return false
  for (const [team, entry] of a) if (b.get(team) !== entry) return false
  return true
}

/**
 * setObserverTeams: each film team's color (film team id to entry), or null to drop them, and
 * whether those are observer colors (`usesObserverColors`, the rule's own choice). A map
 * with the same contents is no change: the writer rebuilds it on its own re-renders, and every
 * reader re-rendering on a new map would loop.
 */
export function setObserverTeams(byTeam: ReadonlyMap<number, DispositionEntry> | null, observerColors = false): void {
  publish({ ...state, byTeam: sameTeams(byTeam, state.byTeam) ? state.byTeam : byTeam, observerColors })
}

/** setObserverAllyTeam: the film team the picture calls ally (null for none, or a campless film). */
export function setObserverAllyTeam(team: number | null): void {
  publish({ ...state, allyTeam: team !== null && team >= 0 ? team : null })
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
const snapshot = () => state

/** getObserverState: the store's current state, outside React. */
export const getObserverState = snapshot

/** useObserverState: the store, re-rendering on change. */
export function useObserverState(): ObserverState {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/**
 * observerPair: the colors the ally and enemy slots carry. The personal colors when no team colors
 * are set or the picture has no ally team; else the ally team's entry and the other team's.
 */
export function observerPair(
  ally: DispositionEntry,
  enemy: DispositionEntry,
  s: Pick<ObserverState, 'byTeam' | 'allyTeam'>,
): { ally: DispositionEntry; enemy: DispositionEntry } {
  if (!s.byTeam || s.allyTeam === null) return { ally, enemy }
  const mine = s.byTeam.get(s.allyTeam)
  let theirs: DispositionEntry | undefined
  for (const [team, entry] of s.byTeam) if (team !== s.allyTeam) { theirs = entry; break }
  return { ally: mine ?? ally, enemy: theirs ?? enemy }
}

/** Test seam: back to no observer state. */
export function resetObserverStateForTests(): void {
  state = NONE
}
