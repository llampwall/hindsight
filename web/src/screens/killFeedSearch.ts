// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * killFeedSearch — the kill feed panel's state and its search: whether the panel is open (kept on
 * this machine), what is searched (kept while the match is open), and the kills that match. The
 * panel, the transport's button and the team lanes all read it here, so they always agree.
 */
import { useMemo, useSyncExternalStore } from 'react'

import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import type { MatchTeam } from './matchTeams'
import { killKey } from './teamLanesModel'

export const KILL_FEED_OPEN_KEY = 'it3d.killfeed.open.v1'

interface KillFeedState { open: boolean; query: string }

function readOpen(): boolean {
  try { return localStorage.getItem(KILL_FEED_OPEN_KEY) === '1' } catch { return false }
}

let state: KillFeedState | null = null
const listeners = new Set<() => void>()
const read = (): KillFeedState => (state ??= { open: readOpen(), query: '' })
function write(next: Partial<KillFeedState>): void {
  state = { ...read(), ...next }
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function setKillFeedOpen(open: boolean): void {
  write({ open })
  try { localStorage.setItem(KILL_FEED_OPEN_KEY, open ? '1' : '0') } catch { /* not kept */ }
}
export function setKillQuery(query: string): void {
  if (query !== read().query) write({ query })
}
export function useKillFeedState(): KillFeedState {
  return useSyncExternalStore(subscribe, read)
}
/** Reads the stored choice again, with nothing searched (tests). */
export function resetKillFeedState(): void {
  state = null
}

export interface FeedPlayer { xuid: string; name: string; color: string }

export interface FeedKill {
  /** The same key the team lanes give this kill. */
  key: string
  ms: number
  /** Null when nobody in the match is credited, or the player killed himself. */
  killer: FeedPlayer | null
  victim: FeedPlayer | null
  weaponLabel: string
  weaponUrl: string
  weaponTinted: boolean
  medals: { label: string; imageUrl: string }[]
  /** What the search reads, lowercased: names, teams, weapon and medals. */
  text: string
}

/** The match's kills as the feed lists them, in time order. */
export function feedKillsOf(kills: readonly ReplayKill[], teams: readonly MatchTeam[]): FeedKill[] {
  const byXuid = new Map<string, FeedPlayer & { team: string }>()
  for (const t of teams) for (const p of t.players) byXuid.set(p.key, { xuid: p.key, name: p.name, color: t.color, team: t.name })
  return kills
    .map((k, i): FeedKill => {
      const killer = k.xuid && k.xuid !== k.victimXuid ? byXuid.get(k.xuid) ?? null : null
      const victim = k.victimXuid ? byXuid.get(k.victimXuid) ?? null : null
      const text = [
        killer?.name, killer?.team, victim?.name, victim?.team, k.weaponLabel,
        ...k.medals.flatMap((m) => [m.name, m.label]), 'kill',
      ].filter(Boolean).join(' ').toLowerCase()
      return {
        key: killKey(k, i), ms: k.replayMs, killer, victim,
        weaponLabel: k.weaponLabel ?? '', weaponUrl: k.weaponImageUrl ?? '', weaponTinted: Boolean(k.weaponTinted),
        medals: k.medals.map((m) => ({ label: m.label || m.name, imageUrl: m.imageUrl })), text,
      }
    })
    .filter((k) => k.killer || k.victim)
    .sort((a, b) => a.ms - b.ms)
}

/** The kills whose text has every word of the search. */
export function searchKills(kills: readonly FeedKill[], query: string): readonly FeedKill[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length === 0 ? kills : kills.filter((k) => words.every((w) => k.text.includes(w)))
}

const NO_KILLS: readonly ReplayKill[] = []

export interface KillSearch {
  query: string
  total: number
  hits: readonly FeedKill[]
  /** The hits' keys; null while nothing is searched. */
  hitKeys: ReadonlySet<string> | null
}

export function useKillSearch(kills: readonly ReplayKill[] = NO_KILLS, teams: readonly MatchTeam[]): KillSearch {
  const { query } = useKillFeedState()
  const all = useMemo(() => feedKillsOf(kills, teams), [kills, teams])
  return useMemo(() => {
    const hits = searchKills(all, query)
    return { query, total: all.length, hits, hitKeys: query.trim() ? new Set(hits.map((k) => k.key)) : null }
  }, [all, query])
}
