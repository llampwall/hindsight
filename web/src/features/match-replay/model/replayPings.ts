// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * replayPings.ts — THE MATCH'S PINGS, as the HUD shows them.
 *
 * The film writes a ping as two game events (decoder `grammar/pings.go`, schema 133): the feed
 * line ("<pinger> Enemy at <location>", "<pinger> <n> Enemies at <location>", or the location line)
 * and the marker at the pinged spot. The document publishes each as one `pings[]` entry with
 * `event`, the pinger's participant index (`roster[].filmIndex`), the location's string id (a
 * callout's `id`), the line's text id (`text`, which line it is), `enemy`, `kind` (the count of
 * the several-enemy line), and the marker's position; `enemiesOf` reads the line.
 *
 * WHO SEES A PING: the pinger's team only (the game sends both events to the pinger and each
 * teammate, never to the other team). The viewer shows the pings of the viewpoint's allies.
 *
 * HOW LONG THE MARKER STAYS: not in the data read so far (no end event is decoded);
 * `PING_MARKER_MS` is a stand-in, NOT GAME DATA (docs/TODO.md, Pings).
 */
import { frameToMs } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import type { PreparedCallouts } from './mapCallouts'

/** How long a ping's marker shows, in ms. A stand-in, not read from the game. */
export const PING_MARKER_MS = 5000

/** How long a ping's feed line shows, in ms: the kill feed's own window (`readKillFeed`). */
export const PING_FEED_MS = 6000

/** One ping, on the document's time axis. */
export interface ReplayPingEvent {
  /** Doc time of the ping, in ms. */
  ms: number
  /** The pinger's participant index and xuid (null when the roster has no such seat). */
  pinger: number
  xuid: string | null
  /** An enemy ping (one enemy or several); false for a location ping. */
  enemy: boolean
  /** How many enemies the line names: 1 ("Enemy at"), 2 or more ("<n> Enemies at"), 0 for a location ping. */
  enemies: number
  /** The location's string id, null when the feed line named none. */
  location: number | null
  /** The pinged spot, in the tracks' frame; null when the film wrote no marker. */
  pos: readonly [number, number, number] | null
}

export interface RawPing {
  t?: unknown
  event?: unknown
  pinger?: unknown
  enemy?: unknown
  kind?: unknown
  text?: unknown
  location?: unknown
  x?: unknown
  y?: unknown
  z?: unknown
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The feed line text ids (the game's string table, Library `awareness.md` 2.2). */
export const PING_TEXT_ENEMY = 0xfa73402f // "Enemy at %s": one enemy
export const PING_TEXT_ENEMIES = 0x34078605 // "%i Enemies at %s": the count is the line's `kind`
export const PING_TEXT_LOCATION = 0x5752b16e // the location line

/**
 * enemiesOf reads how many enemies a ping names (0 for a location ping) from the line's text id,
 * the count of the several-enemy line from its `kind` (decoder `Ping.EnemyCount`, the same rule).
 * Without a text id it reads the older rule: that decoder published only the two enemy lines, with
 * `enemy` set on the several-enemy one, so `enemy: false` there was one enemy, never a location.
 * Documents written before 2026-12-24 carry `enemy` that way; their `text` reads them right.
 */
export function enemiesOf(p: RawPing): number {
  const kind = num(p.kind)
  const several = kind !== null && kind >= 2 && kind <= 32 ? Math.trunc(kind) : 2
  switch (num(p.text)) {
    case PING_TEXT_ENEMY: return 1
    case PING_TEXT_ENEMIES: return several
    case PING_TEXT_LOCATION: return 0
  }
  if (num(p.text) !== null && num(p.text) !== 0) return 0
  return p.enemy === true ? several : 1
}

/** pingsOf reads the document's event pings (schema 133), in time order; none before it. */
export function pingsOf(doc: ReplayDocumentReady): ReplayPingEvent[] {
  const raw = (doc as { pings?: unknown }).pings
  if (!Array.isArray(raw)) return []
  const byIndex = new Map(doc.roster.map((r) => [r.filmIndex, r.xuid]))
  const out: ReplayPingEvent[] = []
  for (const p of raw as RawPing[]) {
    const t = num(p?.t)
    const pinger = num(p?.pinger)
    if (p?.event !== true || t === null || pinger === null) continue
    const x = num(p.x)
    const y = num(p.y)
    const z = num(p.z)
    const enemies = enemiesOf(p)
    out.push({
      ms: frameToMs(t, doc),
      pinger,
      xuid: byIndex.get(pinger) ?? null,
      enemy: enemies > 0,
      enemies,
      location: num(p.location),
      pos: x !== null && y !== null && z !== null ? [x, y, z] : null,
    })
  }
  return out.sort((a, b) => a.ms - b.ms)
}

/** The pings a viewpoint sees: those whose pinger is its ally. */
export function seenPings(pings: readonly ReplayPingEvent[], ofXuid: (xuid: string | null | undefined) => boolean | null): ReplayPingEvent[] {
  return pings.filter((p) => ofXuid(p.xuid) === true)
}

/** The pings whose marker shows at doc time `ms`, with their age in ms. */
export function activePingMarkers(pings: readonly ReplayPingEvent[], ms: number): { ping: ReplayPingEvent; ageMs: number }[] {
  const out: { ping: ReplayPingEvent; ageMs: number }[] = []
  for (const ping of pings) {
    const age = ms - ping.ms
    if (ping.pos && age >= 0 && age < PING_MARKER_MS) out.push({ ping, ageMs: age })
  }
  return out
}

/** A location's name by its string id, from the map's callouts; null when unknown. */
export function locationNameOf(callouts: PreparedCallouts | null | undefined, id: number | null): string | null {
  if (id === null || !callouts) return null
  return callouts.zones.find((z) => z.zone.id === id)?.zone.en ?? null
}

/** A ping's feed line at doc time `ms`: its ping and its opacity (the kill feed's fade, `readKillFeed`). */
export interface PingFeedRow {
  ping: ReplayPingEvent
  opacity: number
}

/** The ping lines the feed shows at doc time `ms`: the last four within `PING_FEED_MS`, oldest first. */
export function readPingFeed(pings: readonly ReplayPingEvent[], ms: number): PingFeedRow[] {
  return pings
    .filter((p) => p.ms <= ms && ms - p.ms < PING_FEED_MS)
    .slice(-4)
    .map((ping) => ({ ping, opacity: Math.min(1, (PING_FEED_MS - (ms - ping.ms)) / 1000) }))
}

/**
 * The feed's text after the glyph, by the game's strings: "Enemy at <location>" for one enemy
 * (`callout_message_enemy_player`), "<n> Enemies at <location>" for several
 * (`callout_message_enemies_player`), the location alone for a location ping; a missing place
 * leaves "Enemy" / "<n> Enemies" (the game's no-place variants say the same).
 */
export function pingFeedText(enemies: number, location: string | null): { enemy: string | null; rest: string } {
  if (enemies > 0) return { enemy: enemies === 1 ? 'Enemy' : `${enemies} Enemies`, rest: location ? `at ${location}` : '' }
  return { enemy: null, rest: location ?? 'Ping' }
}
