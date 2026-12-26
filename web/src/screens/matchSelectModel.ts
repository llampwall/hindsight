// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * matchSelectModel — the pure logic of the match select page (brief 124): the merge of the
 * stored matches and the account's recent matches into one time-sorted list, the tab
 * filtering, the row and preview view models, and the fetch-state labels. No React and no
 * network here, so it is unit-tested directly. The screen is a thin render of this model plus
 * the hooks (`useAuthState`, `useRemoteMatches`, `useMatchFetchQueue`), whose data flow is
 * unchanged by the redesign.
 */
import type { SavedMatch, SavedSummary } from '../lib/api/saved'
import type { MatchSummary, RemoteMatch, RemoteScore } from '../lib/api/standalone'
import { fetchFailureText } from './matchNotFetchedModel'
import type { FetchRowPhase } from './useMatchFetchQueue'

/** The tabs above the list: every row, the stored matches only (shown as Downloaded), or the
 *  saved (starred) ones (shown as Favorites). */
export const MATCH_TABS = ['All', 'Downloaded', 'Favorites'] as const
export type MatchTab = (typeof MATCH_TABS)[number]

/** One row of the one list: a stored match, or a recent match not stored yet. */
export type MatchRow =
  | { kind: 'stored'; id: string; match: MatchSummary }
  | { kind: 'remote'; id: string; match: RemoteMatch }

/** The list's time key: when the match was played, newest first. A stored match without a
 *  play time falls back to its import time; a remote match falls back to its id so the sort
 *  stays total. */
export function playTimeOf(row: MatchRow): string {
  if (row.kind === 'stored') return row.match.startTime ?? row.match.importedAt
  return row.match.time || row.match.id
}

/** The set of stored match ids. */
export function localMatchIdSet(matches: MatchSummary[]): Set<string> {
  return new Set(matches.map((m) => m.matchId))
}

/** Merges the stored matches and the account's recent matches into one list, newest first.
 *  A recent match that is already stored appears once, as stored; the rest appear as
 *  remote rows. The result is sorted by time played, newest first, and the sort is stable
 *  within equal keys (stored rows keep their order before remote ones). */
export function mergeMatchRows(
  stored: MatchSummary[],
  remote: RemoteMatch[],
  localIds: Set<string>,
): MatchRow[] {
  const rows: MatchRow[] = stored.map((m) => ({ kind: 'stored', id: m.matchId, match: m }))
  for (const m of remote) {
    if (!localIds.has(m.id)) rows.push({ kind: 'remote', id: m.id, match: m })
  }
  // The times are ISO instants in UTC, which a plain compare puts in the same order as a locale
  // compare does, at a fraction of its cost on a store of thousands.
  return rows.sort((a, b) => {
    const at = playTimeOf(a)
    const bt = playTimeOf(b)
    return at < bt ? 1 : at > bt ? -1 : 0
  })
}

/** The tabs the page shows (the same three signed in or out). */
export function visibleTabs(): MatchTab[] {
  return [...MATCH_TABS]
}

/** Filters the one list by a tab. The Favorites tab lists `saved` (newest saved first), each as
 *  its row in `rows` when the list holds it, else as a not-stored row built from its saved
 *  summary (a saved match off the online history page and not stored yet). */
export function filterByTab(rows: MatchRow[], tab: MatchTab, saved: SavedMatch[] = []): MatchRow[] {
  if (tab === 'Downloaded') return rows.filter((r) => r.kind === 'stored')
  if (tab === 'Favorites') return savedRows(rows, saved)
  return rows
}

/** The Favorites tab's rows: `saved` in its order (newest saved first), each matched to its row. */
export function savedRows(rows: MatchRow[], saved: SavedMatch[]): MatchRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const sorted = [...saved].sort((a, b) => b.savedAt.localeCompare(a.savedAt))
  return sorted.map((s) => byId.get(s.matchId) ?? { kind: 'remote', id: s.matchId, match: remoteOfSaved(s) })
}

/** `rows`, then those of `more` that are not among them (the Favorites tab's rows built from saved
 *  summaries). */
export function withMissingRows(rows: MatchRow[], more: MatchRow[]): MatchRow[] {
  const ids = new Set(rows.map((r) => r.id))
  return [...rows, ...more.filter((r) => !ids.has(r.id))]
}

/** A saved entry as a not-stored row's match. */
export function remoteOfSaved(s: SavedMatch): RemoteMatch {
  return {
    id: s.matchId,
    map: s.map ?? '',
    mode: s.mode ?? s.modeName ?? '',
    time: s.time ?? '',
    mapImageUrl: s.mapImageUrl,
    mapAssetId: s.mapAssetId,
    modeName: s.modeName,
    modeCategory: s.modeCategory,
  }
}

/** The set of saved match ids. */
export function savedIdSet(saved: SavedMatch[]): Set<string> {
  return new Set(saved.map((s) => s.matchId))
}

/** The summary a save sends for a row: what the Saved tab needs to list it later without the
 *  online history (map, mode, play time, map image, score and result when known). */
export function savedSummaryOf(row: MatchRow, remoteScore?: RemoteScore): SavedSummary {
  if (row.kind === 'stored') {
    const m = row.match
    const aside = storedAside(m)
    return {
      map: m.mapName || m.mapModule || undefined,
      mode: m.modeName,
      modeName: m.modeName,
      modeCategory: m.modeCategory,
      time: m.startTime ?? m.importedAt,
      mapImageUrl: m.mapImageUrl,
      mapAssetId: m.mapAssetId,
      score: aside?.score,
      result: aside?.result || undefined,
    }
  }
  const m = row.match
  const aside = remoteScore ? remoteAside(remoteScore) : null
  return {
    map: m.map || undefined,
    mode: m.mode || undefined,
    modeName: m.modeName,
    modeCategory: m.modeCategory,
    time: m.time || undefined,
    mapImageUrl: m.mapImageUrl,
    mapAssetId: m.mapAssetId,
    score: aside?.score,
    result: aside?.result || undefined,
  }
}

/** The saved list after a star toggle on `id`: unsaved when it was saved, else saved now with
 *  `summary` (first, as the newest saved). The server's answer replaces it once it arrives. */
export function toggleSavedList(saved: SavedMatch[], id: string, summary: SavedSummary, now: Date): SavedMatch[] {
  if (saved.some((s) => s.matchId === id)) return saved.filter((s) => s.matchId !== id)
  return [{ ...summary, matchId: id, savedAt: now.toISOString() }, ...saved]
}

/** The tab Left/Right moves to from `tab` (clamped, no wrap). */
export function tabAfterKey(tab: MatchTab, key: string): MatchTab | null {
  const i = MATCH_TABS.indexOf(tab)
  if (key === 'ArrowLeft' && i > 0) return MATCH_TABS[i - 1]
  if (key === 'ArrowRight' && i < MATCH_TABS.length - 1) return MATCH_TABS[i + 1]
  return null
}

/** The map and mode filter: a map name as `mapOf` gives it and a mode as `modeOf`'s `value`,
 *  '' for any. */
export interface MapModeFilter {
  map: string
  mode: string
}

const rankedMapSuffix = /\s*-\s*Ranked$/i

/** A row's map as the filter lists it: the name without " - Ranked", so the ranked and casual
 *  variants of a map are one choice. */
export function mapOf(row: MatchRow): string {
  const raw = row.kind === 'stored' ? row.match.mapName || row.match.mapModule : row.match.map
  return cleanMapName(raw || '')
}

/** Whether the row was played on a map's ranked variant (Halo names it "<map> - Ranked"). */
function rankedMap(row: MatchRow): boolean {
  const raw = row.kind === 'stored' ? row.match.mapName : row.match.map
  return rankedMapSuffix.test(raw || '')
}

/** A row's mode as the filter lists it: the mode and its category as the server splits the
 *  game variant's name for stored and not-stored rows alike ("Ranked:CTF 3 Captures" is
 *  "CTF 3 Captures" in "Ranked"); `value` joins them so Ranked Slayer and Arena Slayer are two
 *  choices. `null` when the row names no mode. */
export function modeOf(row: MatchRow): { name: string; category: string; value: string } | null {
  const name = row.kind === 'stored' ? row.match.modeName : row.match.modeName || row.match.mode
  if (!name) return null
  const category = (row.kind === 'stored' ? row.match.modeCategory : row.match.modeCategory) || 'Other'
  return { name, category, value: `${category}|${name}` }
}

/** One group of a filter dropdown: its title and its options (value and label). */
export interface FilterGroup {
  title: string
  options: { value: string; label: string }[]
}

/** The choices of the two dropdowns, from the rows the list holds: the maps (those played
 *  ranked first, then the others) and the modes by category (Ranked first, then the rest by
 *  name). A selected choice no row holds any more is kept, so it never vanishes from under the
 *  user while older pages load. */
export function filterChoices(rows: MatchRow[], selected: MapModeFilter): { maps: FilterGroup[]; modes: FilterGroup[] } {
  const ranked = new Set<string>()
  const other = new Set<string>()
  const modes = new Map<string, Map<string, string>>()
  for (const row of rows) {
    const map = mapOf(row)
    if (map) (rankedMap(row) ? ranked : other).add(map)
    const mode = modeOf(row)
    if (mode) {
      const group = modes.get(mode.category) ?? new Map<string, string>()
      group.set(mode.value, mode.name)
      modes.set(mode.category, group)
    }
  }
  for (const m of ranked) other.delete(m)
  if (selected.map && !ranked.has(selected.map) && !other.has(selected.map)) other.add(selected.map)
  if (selected.mode && ![...modes.values()].some((g) => g.has(selected.mode))) {
    const [category, name] = selected.mode.split('|')
    const group = modes.get(category) ?? new Map<string, string>()
    group.set(selected.mode, name)
    modes.set(category, group)
  }
  const sorted = (s: Iterable<string>) => [...s].sort((a, b) => a.localeCompare(b))
  const mapGroups: FilterGroup[] = [
    { title: 'Ranked', options: sorted(ranked).map((m) => ({ value: m, label: m })) },
    { title: 'Other', options: sorted(other).map((m) => ({ value: m, label: m })) },
  ].filter((g) => g.options.length > 0)
  const categories = [...modes.keys()].sort((a, b) => (a === 'Ranked' ? -1 : b === 'Ranked' ? 1 : a.localeCompare(b)))
  const modeGroups: FilterGroup[] = categories.map((c) => ({
    title: c,
    options: [...modes.get(c)!.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  }))
  return { maps: mapGroups, modes: modeGroups }
}

/** Whether the filter picks anything. */
export function filterActive(f: MapModeFilter): boolean {
  return f.map !== '' || f.mode !== ''
}

/** The rows on the filter's map and in its mode ('' matches any). */
export function filterByMapMode(rows: MatchRow[], f: MapModeFilter): MatchRow[] {
  if (!filterActive(f)) return rows
  return rows.filter((row) => (!f.map || mapOf(row) === f.map) && (!f.mode || modeOf(row)?.value === f.mode))
}

/** The filter in words, for the list's status lines ("Origin CTF 3 Captures"). */
export function filterLabel(f: MapModeFilter): string {
  return [f.map, f.mode ? f.mode.split('|')[1] : ''].filter(Boolean).join(' ')
}

/** Whether `row` is the one `focusId` names in this filtered list (`null` when absent). */
export function indexOfRow(rows: MatchRow[], focusId: string | null): number {
  if (focusId === null) return 0
  const i = rows.findIndex((r) => r.id === focusId)
  return i < 0 ? 0 : i
}

/** The map name as a row or the plate shows it: no trailing " - Ranked". */
export function cleanMapName(name: string): string {
  return name.replace(/\s*-\s*Ranked$/i, '')
}

/** Whether two scores are a pair a row may show: both zero or more. The service can give a
 *  team a negative score (-1 on a ranked game with no result), which is never a real score. */
export function scorePairReal(a: number | undefined, b: number | undefined): boolean {
  return a !== undefined && b !== undefined && a >= 0 && b >= 0
}

/** The score line: "3 - 1" from `scoreMine`/`scoreTheirs` when present, else the team
 *  scores, else `null`. A pair with a negative score is no score. */
export function scoreLabel(match: MatchSummary): string | null {
  if (match.scoreMine !== undefined && match.scoreTheirs !== undefined) {
    return scorePairReal(match.scoreMine, match.scoreTheirs) ? `${match.scoreMine} - ${match.scoreTheirs}` : null
  }
  if (match.teamScores && scorePairReal(match.teamScores[0], match.teamScores[1])) {
    return `${match.teamScores[0]} - ${match.teamScores[1]}`
  }
  return null
}

/** A not-stored row's score and result mark, from its `GET /api/remote/scores` answer: from the
 *  listed player's side ("mine - theirs" and Victory or Defeat) when they played on team 0 or 1,
 *  else "team 1 - team 2" with no mark. `null` when a team's score is negative (no score). */
export function remoteAside(score: RemoteScore): { score: string; result: string; win: boolean } | null {
  const [a, b] = score.teamScores
  if (!scorePairReal(a, b)) return null
  if (score.viewerTeam !== 0 && score.viewerTeam !== 1) return { score: `${a} - ${b}`, result: '', win: false }
  const mine = score.viewerTeam
  const outcome = score.outcomes[mine]
  return {
    score: `${score.teamScores[mine]} - ${score.teamScores[1 - mine]}`,
    result: outcomeLabel(outcome),
    win: outcome === 'win',
  }
}

/** The label for the game's own outcome value (the stats service's Outcome codes 1 to 4: tie,
 *  win, loss, did not finish), '' for none or any other value. */
export function outcomeLabel(outcome: string | undefined): string {
  if (outcome === 'win') return 'Victory'
  if (outcome === 'loss') return 'Defeat'
  if (outcome === 'tie') return 'Tie'
  if (outcome === 'dnf') return 'Did not finish'
  return ''
}

/** The row's result label: Victory, Defeat, Tie or Did not finish, as the game names it. */
export function resultLabel(match: MatchSummary): string {
  return outcomeLabel(match.outcome)
}

/** Formats a duration in ms as `M:SS`. */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`
}

/** Formats an ISO instant as a locale date (the raw string when it does not parse). */
export function formatPlayedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Formats an ISO instant as a local date with the time of day ("Dec 8, 2026 · 9:42 PM"); the
 *  raw string when it does not parse. */
export function formatPlayedAtTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return `${formatPlayedAt(iso)} · ${time}`
}

/** The eyebrow of the preview plate: the playlist and the mode, joined by " / ". */
export function eyebrowOf(match: MatchSummary): string {
  return [match.playlistName, match.modeName].filter(Boolean).join(' / ')
}

/** The meta line of the player's top strip (brief 127): the mode and when the match was
 *  played. The stored summary wins (`modeName`, `startTime`); then the remote row
 *  (`mode`, `time`); then the import date. `''` when nothing is known. */
export function playerTopMeta(summary: MatchSummary | null, remote: RemoteMatch | null): string {
  const { mode, played } = playerTopParts(summary, remote)
  return [mode, played].filter(Boolean).join(' · ')
}

/** `playerTopMeta`'s two parts apart: the viewer's header sets the mode in gold beside the map
 *  and the date at the right. Each `''` when unknown. */
export function playerTopParts(summary: MatchSummary | null, remote: RemoteMatch | null): { mode: string; played: string } {
  const mode = summary?.modeName || remote?.mode || ''
  const time = summary?.startTime || remote?.time || ''
  const played = time
    ? formatPlayedAt(time)
    : summary
      ? `Imported ${formatPlayedAt(summary.importedAt)}`
      : ''
  return { mode, played }
}

/** One fact cell of the preview plate: a label and its value. */
export interface SelectFact {
  label: string
  value: string
}

/** A roster team in the preview plate: a title and its player names. */
export interface SelectRosterTeam {
  title: string
  names: string[]
}

/** The preview of a focused row: the map, the mode and date kicker, the final score (a
 *  not-stored row's once `remoteScore` has arrived) and the rosters of a stored match. */
export interface SelectPreview {
  title: string
  eyebrow: string | null
  imageUrl: string | null
  facts: SelectFact[]
  rosters: SelectRosterTeam[]
}

/** The preview of one row. `gamertag` is the signed-in player's name; when they are in the
 *  match the teams are read from their side ("Your team" first), else "Team 1" and "Team 2". */
export function previewOf(row: MatchRow, gamertag: string | null, remoteScore?: RemoteScore): SelectPreview {
  if (row.kind === 'remote') {
    const m = row.match
    const aside = remoteScore ? remoteAside(remoteScore) : null
    return {
      title: cleanMapName(m.map || 'Unknown map'),
      eyebrow: [m.mode, m.time ? formatPlayedAt(m.time) : ''].filter(Boolean).join(' · ') || null,
      imageUrl: m.mapImageUrl ?? null,
      facts: aside
        ? [{ label: 'Final', value: aside.result ? `${aside.score} ${aside.result}` : aside.score }]
        : [],
      rosters: [],
    }
  }
  const m = row.match
  const facts: SelectFact[] = []
  const aside = storedAside(m)
  if (aside) facts.push({ label: 'Final', value: aside.result ? `${aside.score} ${aside.result}` : aside.score })
  const when = m.startTime ?? m.importedAt
  return {
    title: cleanMapName(m.mapName || m.mapModule || 'Unknown map'),
    eyebrow: [m.modeName, when ? formatPlayedAt(when) : ''].filter(Boolean).join(' · ') || null,
    imageUrl: m.mapImageUrl ?? null,
    facts,
    rosters: rostersOf(m, gamertag),
  }
}

/** What OPEN does for a row, in words: at once when the film is stored and the map is built at
 *  the chosen quality, else the steps it runs first and roughly how long they take (`buildTime`
 *  is the chosen quality's first-build time). */
export function openLine(
  stored: boolean,
  mapReady: boolean,
  buildTime: string,
): string {
  if (stored && mapReady) return 'Opens at once.'
  if (stored) return `Builds the map first (${buildTime} the first time), then opens.`
  if (mapReady) return 'Downloads the film first (usually under a minute), then opens.'
  return `Downloads the film and builds the map first (${buildTime}), then opens.`
}

/** The players' rosters by team, with the signed-in player's team first when they are in
 *  the match. Campless players (no team, the film's `-1`) are left out. */
export function rostersOf(match: MatchSummary, gamertag: string | null): SelectRosterTeam[] {
  const players = match.players ?? []
  const teams = new Map<number, string[]>()
  for (const p of players) {
    if (p.teamId < 0) continue
    const names = teams.get(p.teamId) ?? []
    names.push(p.name)
    teams.set(p.teamId, names)
  }
  const ids = [...teams.keys()].sort((a, b) => a - b)
  const mine = myTeamIndex(ids, players, gamertag)
  const ordered = mine === -1 ? ids : [ids[mine], ...ids.filter((t) => t !== ids[mine])]
  const named = mine !== -1
  return ordered.map((teamId, i) => ({
    title: named ? (i === 0 ? 'Your team' : 'Opponents') : `Team ${i + 1}`,
    names: teams.get(teamId) ?? [],
  }))
}

/** The index of the signed-in player's team among the match's teams, or -1. */
function myTeamIndex(
  ids: number[],
  players: { name: string; teamId: number }[],
  gamertag: string | null,
): number {
  if (!gamertag) return -1
  const me = gamertag.replace(/\s+/g, '').toLowerCase()
  for (const p of players) {
    if (me && p.name.replace(/\s+/g, '').toLowerCase() === me) {
      return ids.indexOf(p.teamId)
    }
  }
  return -1
}

/** The right side of a stored row: the score and the result mark. `null` when the match
 *  publishes neither. */
export function storedAside(match: MatchSummary): { score: string; result: string } | null {
  const score = scoreLabel(match)
  if (!score) return null
  return { score, result: resultLabel(match) }
}

/** The label a fetch row shows in place of the score. A failed fetch reads the same plain
 *  sentence as the shared-link panel (`fetchFailureText`), never the server's raw error. */
export function fetchStateLabel(phase: FetchRowPhase): string {
  switch (phase.phase) {
    case 'idle':
      return 'Fetch'
    case 'queued':
      return phase.position > 1 ? `Queued (${phase.position})…` : 'Queued…'
    case 'downloading':
      return `Downloading… ${phase.done}/${phase.total}`
    case 'building':
      return 'Building…'
    case 'ready':
      return 'Ready'
    case 'blocked':
      return 'Another fetch is already in progress…'
    case 'failed':
      return fetchFailureText(phase.error)
  }
}
