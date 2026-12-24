// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * teamColorRule: which color each film team draws in (Jordan, 2026-12-09), fed to the observer
 * store (`observerColors.ts`) so a team keeps its color whoever is followed.
 *
 * 1. The user played in the match (the signed-in gamertag is on one of the film's teams): his own
 *    team draws in his Friendly UI color and every other team in his Enemy UI color, in every point
 *    of view and in the free camera, as the game's Theater draws his own film (seen 2026-12-16 on
 *    his Live Fire and Recharge clips: free camera, his outline in his Friendly color, Sky, while
 *    his Observer Team 1 color is Aubergine).
 * 2. The user is on no team of the match (or not signed in): the two teams draw in his Observer
 *    Team colors, Team 1 and Team 2, fixed per team.
 *
 * The colors come from his Halo settings only (`haloSettings.ts`): Friendly/Enemy UI Color through
 * the existing team color preferences, the two Observer Team colors through the keys below, which
 * have no picker. Without a settings file, the game's defaults (Aubergine and Pineapple).
 *
 * WHICH FILM TEAM IS "TEAM 1": the match's first camp by designator (film team 0, Eagle, in every
 * match the game numbers 0 and 1), Team 2 the second (film team 1, Cobra). INFERRED: the game's
 * team ids are 0-based (Eagle 0, Cobra 1, `teamNames.ts`) and its menus number teams from 1; the
 * exe's use of the two settings is not traced.
 */
import { useEffect, useMemo, useState } from 'react'

import { OBSERVER_TEAM_DEFAULT, observerTeamEntry, type DispositionEntry } from './dispositionPalette'
import { setObserverAllyTeam, setObserverTeams } from './observerColors'
import { readStoredString, subscribePreference } from './replayPreferences'
import { useTeamColors } from './useTeamColors'

/** The two Observer Team color preferences: an entry name of the Observer Team list each. */
export const OBSERVER_TEAM_COLOR_KEYS: readonly [string, string] = [
  'replay-observer-team-1-color',
  'replay-observer-team-2-color',
]

const isObserverName = (v: string) => observerTeamEntry(v) !== null

function readObserverTeam(i: 0 | 1): DispositionEntry {
  const name = readStoredString(OBSERVER_TEAM_COLOR_KEYS[i], OBSERVER_TEAM_DEFAULT[i], isObserverName)
  return observerTeamEntry(name) ?? observerTeamEntry(OBSERVER_TEAM_DEFAULT[i])!
}

/** useObserverTeamColors: the Observer Team 1 and Team 2 entries, live as the Halo settings arrive. */
export function useObserverTeamColors(): readonly [DispositionEntry, DispositionEntry] {
  const [team1, setTeam1] = useState(() => readObserverTeam(0))
  const [team2, setTeam2] = useState(() => readObserverTeam(1))
  useEffect(() => {
    const off1 = subscribePreference(OBSERVER_TEAM_COLOR_KEYS[0], (v) => { const e = observerTeamEntry(v); if (e) setTeam1(e) })
    const off2 = subscribePreference(OBSERVER_TEAM_COLOR_KEYS[1], (v) => { const e = observerTeamEntry(v); if (e) setTeam2(e) })
    // A value that landed between the first read and the subscription.
    setTeam1(readObserverTeam(0))
    setTeam2(readObserverTeam(1))
    return () => { off1(); off2() }
  }, [])
  return useMemo(() => [team1, team2] as const, [team1, team2])
}

export interface TeamColorInput {
  /** The match's camps: film team designators >= 0, ascending. */
  camps: readonly number[]
  /** The signed-in user's film team in this match, null when he is not on one (or signed out). */
  ownTeam: number | null
  /** No player is followed (free camera). */
  freeCamera: boolean
  /** The user's Friendly and Enemy UI color entries. */
  friendly: DispositionEntry
  enemy: DispositionEntry
  /** His Observer Team 1 and Team 2 entries. */
  observer: readonly [DispositionEntry, DispositionEntry]
}

/** The match's camps as the rule reads them: designators >= 0, each once, ascending. */
const campsOf = (camps: readonly number[]) => [...new Set(camps.filter((t) => t >= 0))].sort((a, b) => a - b)

/**
 * usesObserverColors: which of the two rules above a match draws under, the one place it is decided:
 * true for the Observer Team colors (the user is on no team of a match with two camps or more),
 * false for friend and enemy colors.
 */
export function usesObserverColors(match: Pick<TeamColorInput, 'camps' | 'ownTeam'>): boolean {
  const camps = campsOf(match.camps)
  return camps.length >= 2 && (match.ownTeam === null || !camps.includes(match.ownTeam))
}

/**
 * leftTeamOf: the team on the left of the score bar, whoever is followed, so the side and the colors
 * never disagree (Jordan's rule, 2026-12-24): the user's own team in friend and enemy colors, the
 * lower team id (Eagle) in observer colors. Null for a match without two camps.
 */
export function leftTeamOf(match: Pick<TeamColorInput, 'camps' | 'ownTeam'>): number | null {
  const camps = campsOf(match.camps)
  if (camps.length < 2) return null
  return usesObserverColors(match) ? camps[0] : match.ownTeam
}

/**
 * teamColorsByTeam: each film team's color under the rule above, or null when the match has fewer
 * than two camps (a free-for-all keeps the personal pair, relative to the followed player).
 * Under rule 2, a third camp or more gets no color here, so its slot keeps the personal one.
 */
export function teamColorsByTeam(input: TeamColorInput): Map<number, DispositionEntry> | null {
  const camps = campsOf(input.camps)
  if (camps.length < 2) return null
  const out = new Map<number, DispositionEntry>()
  if (!usesObserverColors(input)) {
    for (const team of camps) out.set(team, team === input.ownTeam ? input.friendly : input.enemy)
    return out
  }
  out.set(camps[0], input.observer[0])
  out.set(camps[1], input.observer[1])
  return out
}

export interface TeamColorMatch {
  /** The match's camps (film designators >= 0). */
  camps: readonly number[]
  /** The signed-in user's film team, null when he is on none. */
  ownTeam: number | null
  /** No player is followed (free camera). */
  freeCamera: boolean
  /** The film team the picture calls ally (the reference player's), null for none. */
  allyTeam: number | null
}

/**
 * usePublishTeamColors: the match screen's writer. Publishes each team's color under the rule,
 * the score bar's left team and the picture's ally team to the observer store while mounted, and clears both on unmount, so a
 * screen without a match is back to the personal pair.
 */
export function usePublishTeamColors(match: TeamColorMatch): void {
  const { ally: friendly, enemy } = useTeamColors()
  const observer = useObserverTeamColors()
  const campsKey = match.camps.join(',')
  const byTeam = useMemo(
    () => teamColorsByTeam({ camps: campsKey ? campsKey.split(',').map(Number) : [], ownTeam: match.ownTeam, freeCamera: match.freeCamera, friendly, enemy, observer }),
    [campsKey, match.ownTeam, match.freeCamera, friendly, enemy, observer],
  )
  const leftTeam = leftTeamOf(match)
  useEffect(() => { setObserverTeams(byTeam, leftTeam) }, [byTeam, leftTeam])
  useEffect(() => { setObserverAllyTeam(match.allyTeam) }, [match.allyTeam])
  useEffect(() => () => {
    setObserverTeams(null)
    setObserverAllyTeam(null)
  }, [])
}
