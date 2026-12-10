// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { serverUrl } from '@/lib/api/client'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MatchHighlightEvent, MatchScoreboardRow, MatchViewHeader } from '../lib/api/types'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { collectKillEvents } from '../features/match-view/_momentum'
import { buildFeedEntries, collectMedalEvents, killsOfFeed } from '../features/match-replay/model/killFeedLogic'
import { replayWindow } from '../features/match-replay/model/replayWindow'
import { medalsOfFeed } from '../features/match-replay/sound/announcerSound'
import { spokenModeName } from '../features/match-replay/sound/announcerMatchCalls'
import { buildKillsFromDocument } from '../lib/replay/killsFromDocument'
import { useSameContent } from '../lib/replay/keepSame'
import { useAuthState } from './useAuthState'
import { xuidOfGamertag } from './useDefaultViewpoint'

export interface ReplayContext {
  header: MatchViewHeader
  scoreboard: MatchScoreboardRow[]
  highlight_events: MatchHighlightEvent[]
  media: { media_items: unknown[] }
  source_unavailable: boolean
  regulation_seconds?: number
  /** The mode the match declares (`decfilm.DeclaredMode.Mode`: "ctf", "koth", ...). */
  declared_mode?: string
}

/** The least time between two context reads a live match's updates trigger. */
export const LIVE_CONTEXT_REFETCH_MS = 5_000

async function fetchReplayContext(matchId: string, xuid: string | undefined | null, signal: AbortSignal): Promise<ReplayContext> {
  const query = xuid ? `?xuid=${encodeURIComponent(xuid)}` : ''
  const response = await fetch(serverUrl(`/api/matches/${encodeURIComponent(matchId)}/context${query}`), { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as ReplayContext
}

export function useMatchReplayContext(matchId: string, doc: ReplayDocumentReady) {
  const auth = useAuthState()
  const gamertag = auth.phase.phase === 'signed_in' ? auth.phase.gamertag : ''
  const xuid = xuidOfGamertag(doc.roster, gamertag)
  const [context, setContext] = useState<ReplayContext | null>(null)
  // When the last context fetch started (0: none yet for this match): a live update re-reads the
  // context at most once per LIVE_CONTEXT_REFETCH_MS.
  const lastFetch = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    setContext(null)
    lastFetch.current = 0
    const load = async () => {
      try {
        lastFetch.current = Date.now()
        const data = await fetchReplayContext(matchId, xuid, controller.signal)
        if (controller.signal.aborted) return
        setContext(data)
        if (data.source_unavailable) timer = setTimeout(() => void load(), 30_000)
      } catch (err) {
        if (!controller.signal.aborted) console.warn('Failed to load match context', err)
      }
    }
    void load()
    return () => { controller.abort(); if (timer) clearTimeout(timer) }
  }, [matchId, xuid])

  // A live match grows its document (`frameCount`) at each update, and its kill feed and
  // scoreboard grow with it on the server: the context is re-read, throttled, and the one on screen
  // stays until the new one lands (no reset to null, so the feed never blinks out).
  const frameCount = doc.frameCount
  const seenFrames = useRef(frameCount)
  useEffect(() => {
    if (seenFrames.current === frameCount || lastFetch.current === 0) return
    seenFrames.current = frameCount
    const controller = new AbortController()
    const wait = Math.max(0, lastFetch.current + LIVE_CONTEXT_REFETCH_MS - Date.now())
    const timer = setTimeout(() => {
      lastFetch.current = Date.now()
      fetchReplayContext(matchId, xuid, controller.signal)
        .then((data) => { if (!controller.signal.aborted) setContext(data) })
        .catch((err) => { if (!controller.signal.aborted) console.warn('Failed to refresh match context', err) })
    }, wait)
    return () => { clearTimeout(timer); controller.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read on growth only; the match and viewer reset above
  }, [frameCount])

  // The feed aligns the kills to the tracks' life ends, so it is re-read at every new `doc` (a live
  // update grows the lives); what it gives keeps its object when its content did not move
  // (`useSameContent`), so a live update without a new kill renews no kills, medals or window
  // downstream (sound timeline, HUD, shot effects, timeline marks).
  const derived = useMemo(() => {
    const identity = new Map((context?.scoreboard ?? []).map((row) => [row.xuid, { ally: false }]))
    const events = context?.highlight_events ?? []
    const feed = buildFeedEntries(collectKillEvents(events, identity), collectMedalEvents(events), context?.header.t0_ms ?? 0, doc)
    return {
      playWindow: replayWindow(doc, context?.header),
      // Until the context arrives (or if it cannot load), the kills the document itself
      // carries keep the kill feed and kill markers drawn.
      kills: context ? killsOfFeed(feed) : buildKillsFromDocument(doc),
      medals: medalsOfFeed(feed),
    }
  }, [context, doc])
  const playWindow = useSameContent(derived.playWindow)
  const kills = useSameContent(derived.kills)
  const medals = useSameContent(derived.medals)

  return useMemo(() => {
    const timeLimitMs = context?.regulation_seconds != null ? context.regulation_seconds * 1000 : null
    return {
      context,
      // The signed-in user's own film key in this match (his gamertag on the roster), null when he
      // is not in it or not signed in: the team colors read his team from it (`teamColorRule.ts`).
      ownXuid: xuid,
      kills,
      medals,
      playWindow,
      timeLimitMs,
      // What the announcer reads of the match: its mode's name, its clock, whether it went to overtime.
      announcerMatch: { mode: spokenModeName(context?.declared_mode), timeLimitMs, playWindow, overtime: context?.header.is_overtime === true },
    }
  }, [context, xuid, kills, medals, playWindow])
}
