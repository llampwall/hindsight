// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useTimelineMarks — the timeline's marks filter: which kinds the scrub bar draws. Two sets at
 * once: the selected player's own kinds (kills, deaths, medals) and the match's ledger kinds
 * (every kind from `eventFinder.finderGroups`, a checked one optionally narrowed to a type; with a
 * player selected, only that player's events of it and the match's own, `eventFinder.ofPlayer`).
 * `player` is the FOLLOWED player: in free camera it is null and every kind reads the whole match
 * (the player kinds through `scrubMarks.matchEvents`). The default is kills and deaths only.
 *
 * The selection is remembered in this browser under its own key, `it3d.timelineMarks`. The old
 * event finder's key (`it3d.eventFinder`, one choice an agent tool could leave anywhere) is
 * ignored entirely, so a polluted value no longer applies. A remembered kind the match does not
 * hold is simply not drawn (the menu does not offer it).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { fetchLedger, type LedgerEvent } from '../features/match-replay/export/renderCoverage'
import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import { displayPlayerName } from '../lib/players/displayName'
import { frameToMs } from '../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { finderEvents, finderGroups, ofPlayer, queryWords, searchEvents, type FinderGroup } from './eventFinder'
import { matchEvents, playerEvents, type PlayerEvent, type ScrubMedal } from './scrubMarks'

/** The selection's own key; the old finder's keys are read neither here nor anywhere. */
export const MARKS_KEY = 'it3d.timelineMarks'
/** What a bar without a stored selection draws: the player's kills and deaths. */
export const DEFAULT_PLAYER_MARKS: readonly PlayerMarkKind[] = ['kill', 'death']
export type PlayerMarkKind = 'kill' | 'death' | 'medal'
/** The shortest gap between two ledger fetches of a live match (a server call at each update otherwise). */
export const LEDGER_REFETCH_MS = 10_000

/** One stored selection: the player's kinds, and each checked ledger kind with its type ('' = all). */
interface Stored {
  player: PlayerMarkKind[]
  ledger: Record<string, { type: string }>
}

function defaults(): Stored {
  return { player: [...DEFAULT_PLAYER_MARKS], ledger: {} }
}

function readStored(): Stored {
  try {
    const raw = window.localStorage.getItem(MARKS_KEY)
    if (!raw) return defaults()
    const v = JSON.parse(raw) as { player?: unknown; ledger?: unknown }
    const player: PlayerMarkKind[] = Array.isArray(v.player)
      ? v.player.filter((k): k is PlayerMarkKind => k === 'kill' || k === 'death' || k === 'medal')
      : [...DEFAULT_PLAYER_MARKS]
    const ledger: Stored['ledger'] = {}
    if (v.ledger && typeof v.ledger === 'object') {
      for (const [key, entry] of Object.entries(v.ledger as Record<string, unknown>)) {
        if (entry && typeof entry === 'object' && typeof (entry as { type?: unknown }).type === 'string') ledger[key] = { type: (entry as { type: string }).type }
      }
    }
    return { player, ledger }
  } catch {
    return defaults()
  }
}

function store(v: Stored): void {
  try {
    window.localStorage.setItem(MARKS_KEY, JSON.stringify(v))
  } catch {
    // Storage blocked: the selection lasts for this page only.
  }
}

export interface TimelineMarks {
  /** The ledger's kinds in menu order, with their types and counts; empty until the ledger arrives.
   *  With a player selected, counted over his events and the match's own (`ofPlayer`), as drawn. */
  groups: FinderGroup[]
  /** The match's whole ledger: for tools, and for looking up a player event's place (`matchPos`). */
  ledger: LedgerEvent[]
  /** Which of the player's own kinds are checked. */
  playerOn: Record<PlayerMarkKind, boolean>
  togglePlayer: (which: PlayerMarkKind) => void
  /** Whether a ledger kind is checked (a kind the menu does not offer is not). */
  ledgerOn: (kind: string) => boolean
  toggleLedger: (kind: string) => void
  /** The type checked under a kind: '' for all of it. */
  ledgerType: (kind: string) => string
  setLedgerType: (kind: string, type: string) => void
  /** The keyword search box: not remembered, cleared returns to the checked kinds/types above. */
  searchQuery: string
  setSearchQuery: (query: string) => void
  /** Whether a search is active (the query has a non-blank word): `events` is then the search's
   *  matches instead of the checked kinds, and the marks controls show the dropdown as inert. */
  searchActive: boolean
  /** Every checked kind's events (or, while a search is active, its matches), in time order:
   *  what the bar draws and `[` / `]` step through. */
  events: PlayerEvent[]
}

export function useTimelineMarks(p: {
  matchId: string
  doc: ReplayDocumentReady
  player: string | null
  kills: readonly ReplayKill[]
  medals: readonly ScrubMedal[]
  nameOfXuid: (xuid: string) => string | null
}): TimelineMarks {
  const { matchId, doc, player, kills, medals, nameOfXuid } = p
  const [ledger, setLedger] = useState<LedgerEvent[]>([])
  const [stored, setStored] = useState<Stored>(readStored)
  const [searchQuery, setSearchQuery] = useState('')

  // The ledger is fetched once per match, and again as a live match grows (`frameCount` moves at
  // a live update). At most one fetch is in flight, a growth step never aborts it, and two fetch
  // starts are at least LEDGER_REFETCH_MS apart: the newest length waits for the fetch in flight
  // and the rest of the interval, so the last update is always fetched. A failed fetch is not
  // retried on its own (the server keeps no failed ledger, so each ask rebuilds it): the next
  // growth asks again, a whole interval after the failure. Only a match change or an unmount aborts.
  const endMs = frameToMs(doc.frameCount, doc)
  const ledgerFetch = useRef<{
    matchId: string
    wantEnd: number
    abort: AbortController | null
    timer: ReturnType<typeof setTimeout> | undefined
    lastStart: number
  } | null>(null)
  useEffect(() => {
    const f = { matchId, wantEnd: 0, abort: null as AbortController | null, timer: undefined as ReturnType<typeof setTimeout> | undefined, lastStart: 0 }
    ledgerFetch.current = f
    return () => {
      f.abort?.abort()
      if (f.timer !== undefined) clearTimeout(f.timer)
      if (ledgerFetch.current === f) ledgerFetch.current = null
    }
  }, [matchId])
  useEffect(() => {
    const f = ledgerFetch.current
    if (!f || f.matchId !== matchId) return
    f.wantEnd = endMs
    // A fetch in flight or one already waiting picks the newest length up when its turn comes.
    if (f.abort || f.timer !== undefined) return
    const start = () => {
      f.timer = undefined
      const abort = new AbortController()
      const end = f.wantEnd
      f.abort = abort
      f.lastStart = Date.now()
      let failed = false
      fetchLedger(matchId, 0, end, abort.signal)
        .then((l) => {
          if (!abort.signal.aborted) setLedger(l.events)
        })
        .catch((err: unknown) => {
          if (abort.signal.aborted) return
          failed = true
          console.warn('[timeline-marks] ledger unavailable', err)
        })
        .finally(() => {
          if (abort.signal.aborted) return
          f.abort = null
          if (failed) f.lastStart = Date.now()
          if (f.wantEnd !== end) schedule()
        })
    }
    const schedule = () => {
      const wait = f.lastStart + LEDGER_REFETCH_MS - Date.now()
      if (f.lastStart === 0 || wait <= 0) start()
      else f.timer = setTimeout(start, wait)
    }
    schedule()
  }, [matchId, endMs])

  // What a checked kind draws: with a player selected, his events and the match's own (no player in
  // them); with nobody selected, everyone's (`ofPlayer`). The menu's kinds and counts come from the
  // same events, so a count matches the marks the bar draws.
  const shown = useMemo(() => (player ? ledger.filter((e) => ofPlayer(e, player)) : ledger), [ledger, player])
  const groups = useMemo(() => finderGroups(shown), [shown])
  const togglePlayer = useCallback((which: PlayerMarkKind) => {
    setStored((prev) => {
      const on = prev.player.includes(which)
      const next = { ...prev, player: on ? prev.player.filter((k) => k !== which) : [...prev.player, which] }
      store(next)
      return next
    })
  }, [])
  // A kind the menu does not offer (the ledger does not hold it) is not on, whatever was stored.
  const ledgerOn = useCallback(
    (kind: string) => kind in stored.ledger && groups.some((g) => g.kind === kind),
    [stored, groups],
  )
  const toggleLedger = useCallback((kind: string) => {
    setStored((prev) => {
      const next = { ...prev, ledger: { ...prev.ledger } }
      if (kind in next.ledger) delete next.ledger[kind]
      else next.ledger[kind] = { type: '' }
      store(next)
      return next
    })
  }, [])
  const ledgerType = useCallback((kind: string) => stored.ledger[kind]?.type ?? '', [stored])
  const setLedgerType = useCallback((kind: string, type: string) => {
    setStored((prev) => {
      if (!(kind in prev.ledger)) return prev
      const next = { ...prev, ledger: { ...prev.ledger, [kind]: { type } } }
      store(next)
      return next
    })
  }, [])

  const nameOf = useCallback(
    (xuid: string, fallback?: string) => displayPlayerName((xuid ? nameOfXuid(xuid) : null) ?? fallback, xuid),
    [nameOfXuid],
  )
  // The weapon's own display label, by the id the ledger carries (`ReplayDocument.weaponLabels`'
  // entries each hold the normalized id as `.key` and the English name as `.en`): no hand-written
  // alias table, so "s7" matches "S7 Sniper" straight from the document.
  const weaponLabels = doc.weaponLabels
  const weaponLabelOf = useMemo(() => {
    const byKey = new Map<string, string>()
    for (const label of Object.values(weaponLabels ?? {})) {
      if (label?.key && label.en) byKey.set(label.key, label.en)
    }
    return (weaponKey: string) => byKey.get(weaponKey)
  }, [weaponLabels])
  const searchActive = queryWords(searchQuery).length > 0
  const searchMatches = useMemo(
    () => (searchActive ? searchEvents(ledger, searchQuery, nameOf, weaponLabelOf) : []),
    [searchActive, ledger, searchQuery, nameOf, weaponLabelOf],
  )
  const events = useMemo(() => {
    if (searchActive) return searchMatches
    // The followed player's own kills, deaths and medals; in free camera, the whole match's.
    const own = (player ? playerEvents(player, kills, medals, nameOf) : matchEvents(kills, medals, nameOf))
      .filter((e) => stored.player.includes(e.kind as PlayerMarkKind))
    const match: PlayerEvent[] = []
    for (const g of groups) {
      const entry = stored.ledger[g.kind]
      if (!entry) continue
      match.push(...finderEvents(shown, { key: g.kind, kind: g.kind, label: g.label, count: g.choices[0].count, ...(entry.type ? { type: entry.type } : {}) }, nameOf))
    }
    return [...own, ...match].sort((a, b) => a.ms - b.ms)
  }, [searchActive, searchMatches, player, kills, medals, nameOf, stored, groups, shown])

  const playerOn: Record<PlayerMarkKind, boolean> = {
    kill: stored.player.includes('kill'),
    death: stored.player.includes('death'),
    medal: stored.player.includes('medal'),
  }
  return {
    groups, ledger, playerOn, togglePlayer, ledgerOn, toggleLedger, ledgerType, setLedgerType,
    searchQuery, setSearchQuery, searchActive, events,
  }
}
