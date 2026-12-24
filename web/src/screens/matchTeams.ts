// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * matchTeams — the match's players by team, as the player page lists them (the follow picker, the
 * team lanes, the kill feed): the film decides who is on which team, the match sheet names the teams.
 */
import { useMemo } from 'react'

import type { MatchScoreboardRow } from '../lib/api/types'
import type { TeamNamingText } from '../lib/halo/teamLabel'
import { displayPlayerName } from '../lib/players/displayName'
import { campLabel } from '../lib/replay/replayCamps'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { buildPlayers, groupByTeam, rosterEntryKey } from '../lib/replay/rosterLogic'

/** Team names as the page writes them: the bare name (Cobra), else "Team N". */
const TEAM_TEXT: TeamNamingText = {
  teamLabelFmt: (name) => name,
  teamNumberedFmt: (n) => `Team ${n}`,
}

/** The ink where no team's color applies. */
export const NEUTRAL_TEAM = '#3a3046'

export interface MatchTeam {
  key: string
  /** The film's team id; absent on the group of players the film files under no team. */
  teamId?: number
  name: string
  color: string
  players: { key: string; name: string }[]
}

export function useMatchTeams(
  doc: ReplayDocumentReady,
  sheet: readonly MatchScoreboardRow[] | undefined,
  teamColorOfXuid: ((xuid: string) => string | null) | undefined,
): { players: ReturnType<typeof buildPlayers>; teams: MatchTeam[] } {
  const players = useMemo(() => buildPlayers(doc, [...(sheet ?? [])]), [doc, sheet])
  const teams = useMemo<MatchTeam[]>(() => {
    const groups = groupByTeam(players)
    const nameOf = (key: string) => {
      const entry = doc.roster.find((r) => rosterEntryKey(r) === key)
      return entry ? displayPlayerName(entry.name, entry.xuid) : displayPlayerName(players.find((p) => p.xuid === key)?.filmName, key)
    }
    const out: MatchTeam[] = groups.map((g) => ({
      key: `t${g.team}`,
      teamId: g.team,
      name: campLabel({ team: g.team, side: g.side }, sheet ?? [], TEAM_TEXT),
      color: (g.players[0] && teamColorOfXuid?.(g.players[0].xuid)) || NEUTRAL_TEAM,
      players: g.players.map((p) => ({ key: p.xuid, name: nameOf(p.xuid) })),
    }))
    // A roster entry the film files under no team still gets followed (a mode without sides).
    const filed = new Set(out.flatMap((t) => t.players.map((p) => p.key)))
    const rest = doc.roster.map(rosterEntryKey).filter((key) => key && !filed.has(key))
    if (rest.length > 0) out.push({ key: 'rest', name: 'Players', color: NEUTRAL_TEAM, players: rest.map((key) => ({ key, name: nameOf(key) })) })
    return out
  }, [players, doc.roster, sheet, teamColorOfXuid])
  return { players, teams }
}
