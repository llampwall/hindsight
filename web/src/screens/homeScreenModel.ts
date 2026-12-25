// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * homeScreenModel — the pure logic of the Home page (brief 123): picking the featured
 * match, formatting its facts, building the main-menu rows and the ticker contents. No
 * React and no network here, so it is unit-tested directly. The older `homeScreenLogic.ts`
 * holds the account-panel and remote-matches helpers this page does not need; the two files
 * stay separate.
 */
import type { MatchSummary } from '../lib/api/standalone'

/** One fact cell of the featured plate: an eyebrow label and its value. */
export interface FeaturedFact {
  label: string
  value: string
}

/** The facts the featured plate shows: the map name, and one cell per entry. */
export interface FeaturedFacts {
  mapName: string
  facts: FeaturedFact[]
}

/** One main-menu row. */
export interface HomeMenuItem {
  /** The row's big name. */
  name: string
  /** The small line under the name. */
  sub: string
  /** The route the row goes to. */
  route: string
}

/** Whether a match names when it was played (an ISO instant). */
export function matchPlayTime(m: MatchSummary): string {
  return m.startTime ?? m.importedAt
}

/** The most recently played match: newest `startTime` (falling back to `importedAt`), or
 *  `null` when the list is empty. */
export function featuredMatch(matches: MatchSummary[]): MatchSummary | null {
  let best: MatchSummary | null = null
  for (const m of matches) {
    if (!best) { best = m; continue }
    if (matchPlayTime(m) > matchPlayTime(best)) best = m
  }
  return best
}

/** The map name as the plate shows it: no trailing " - Ranked". */
export function cleanMapName(m: MatchSummary): string {
  const name = m.mapName || m.mapModule || 'Unknown map'
  return name.replace(/\s*-\s*Ranked$/i, '')
}

/** The key two matches share when they are on the same map: the plate's name, trimmed and
 *  lowercased ("" when the match names no map, which never matches). */
function mapKey(m: MatchSummary): string {
  return (m.mapName || '').trim().replace(/\s*-\s*Ranked$/i, '').trim().toLowerCase()
}

/**
 * The featured panel's picture: the match's own `mapImageUrl`; else, for a match with no Halo
 * match record (an imported film has a map name but no map id or image), the picture of the newest
 * other match in `matches` on the same-named map; else null (the panel draws its fallback).
 */
export function featuredImageUrl(featured: MatchSummary, matches: MatchSummary[]): string | null {
  if (featured.mapImageUrl) return featured.mapImageUrl
  const key = mapKey(featured)
  if (!key) return null
  let donor: MatchSummary | null = null
  for (const m of matches) {
    if (m === featured || !m.mapImageUrl || mapKey(m) !== key) continue
    if (!donor || matchPlayTime(m) > matchPlayTime(donor)) donor = m
  }
  return donor?.mapImageUrl ?? null
}

/** The date cell's label: "Played" when the match names when it was played, "Imported" when
 *  only its import time is known (an imported film). */
export function playedLabel(m: MatchSummary): string {
  return m.startTime ? 'Played' : 'Imported'
}

/** The score line: "3 : 1" from `scoreMine`/`scoreTheirs` when present, else the team
 *  scores, else nothing. A pair with a negative score (the service's -1 for a team without
 *  a real score) is no score. */
export function scoreLabel(m: MatchSummary): string {
  if (m.scoreMine !== undefined && m.scoreTheirs !== undefined) {
    return m.scoreMine >= 0 && m.scoreTheirs >= 0 ? `${m.scoreMine} - ${m.scoreTheirs}` : ''
  }
  if (m.teamScores && m.teamScores[0] >= 0 && m.teamScores[1] >= 0) return `${m.teamScores[0]} - ${m.teamScores[1]}`
  return ''
}

/** "Victory" or "Defeat", and only for a win or loss outcome. */
export function resultLabel(m: MatchSummary): string {
  if (m.outcome === 'win') return 'Victory'
  if (m.outcome === 'loss') return 'Defeat'
  return ''
}

/** Formats an ISO instant as a locale date (the raw string when it does not parse). */
export function formatPlayedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Builds the featured plate's facts from one match (omitting empty cells). */
export function featuredFacts(m: MatchSummary): FeaturedFacts {
  const facts: FeaturedFact[] = []
  const mode = m.modeName ?? ''
  if (mode) facts.push({ label: 'Mode', value: mode })
  const score = scoreLabel(m)
  if (score) facts.push({ label: 'Final', value: score })
  const result = resultLabel(m)
  if (result) facts.push({ label: 'Result', value: result })
  facts.push({ label: playedLabel(m), value: formatPlayedAt(matchPlayTime(m)) })
  return { mapName: cleanMapName(m), facts }
}

/** The main menu, exactly the rows the page can do: Watch always; Recent matches when
 *  signed in (the match select page carries the account's rows); Sign in when signed out
 *  (brief 124, item 6: it goes straight to the device-code plate on that page). */
export function homeMenu(signedIn: boolean, readOnly = false): HomeMenuItem[] {
  const menu: HomeMenuItem[] = [
    { name: 'Watch', sub: 'Pick a stored match and play it', route: '/matches' },
  ]
  if (signedIn) {
    menu.push({ name: 'Recent matches', sub: 'Fetch games from your account', route: '/matches' })
  } else if (!readOnly) {
    menu.push({ name: 'Sign in', sub: 'Connect your Xbox account', route: SIGN_IN_ROUTE })
  }
  if (!readOnly) menu.push({ name: 'Match storage', sub: 'Where your matches are kept', route: MATCH_STORAGE_ROUTE })
  return menu
}

/** The home screen with its Match storage panel open (the home menu row and the app window's
 *  File, Match storage both land here). */
export const MATCH_STORAGE_ROUTE = '/?storage=1'

/** Whether a location hash asks for the Match storage panel. */
export function wantsMatchStorage(hash: string): boolean {
  const query = hash.split('?')[1] ?? ''
  return new URLSearchParams(query).get('storage') === '1'
}

/** The existing sign-in flow: the match select page opens its device-code plate directly. */
export const SIGN_IN_ROUTE = '/matches?signin=1'

/** What the home page shows for a sign-in state. */
export type HomeMode = 'loading' | 'signin' | 'desk'

/**
 * homeMode: signed out, the home is a sign-in page (no Watch row, no featured card); signed in,
 * the desk. A read-only server never signs in (`readOnly` from its auth state), so it keeps the
 * desk with the Watch list. 'loading' until the first auth read answers (no flash of either).
 */
export function homeMode(phase: 'loading' | 'signed_out' | 'pending' | 'signed_in' | 'failed', readOnly: boolean): HomeMode {
  if (phase === 'signed_in' || readOnly) return 'desk'
  if (phase === 'loading') return 'loading'
  return 'signin'
}

/** The ticker's left-hand items: the stored-match count, and the coatings notice when
 *  there is one and the page does not show the "Set up coatings" control for it (the control
 *  carries the same text next to its button, so the ticker would repeat it). The server-state
 *  item (dot + text) is the page's to render. */
export function tickerItems(matchCount: number, coatingsNotice: string | null, canSetUp: boolean): string[] {
  const items: string[] = [`${matchCount} match${matchCount === 1 ? '' : 'es'} downloaded`]
  if (coatingsNotice && !canSetUp) items.push(coatingsNotice)
  return items
}
