// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * KillFeedPanel — every kill of the match in a column to the right of the picture, with a search.
 * The picture narrows for it (`killFeed.css`), so it never covers the match. The transport's Kill
 * feed button opens and closes it.
 *
 * The list follows the playhead: the last kill so far is lit and kept three rows down, except while
 * the pointer is over the list. A row plays from 2 s before its kill and follows the killer (the
 * player who died, when nobody else is credited). The search keeps the kills that match every word;
 * the team lanes show the same ones.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'

import '../ui/teamLanes.css'
import '../ui/killFeed.css'
import { WeaponIcon } from '../components/ui/WeaponIcon'
import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import type { MatchScoreboardRow } from '../lib/api/types'
import { framesPerSecond } from '../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { setKillQuery, useKillFeedState, useKillSearch, type FeedKill, type FeedPlayer } from './killFeedSearch'
import { bright, fit, useFontsReady, useWidth } from './laneText'
import { useMatchTeams } from './matchTeams'
import type { PlaybackFrameStore } from './playbackFrameStore'
import { leadFrame } from './scrubMarks'
import { clockText } from './teamLanesModel'

export interface KillFeedPanelProps {
  doc: ReplayDocumentReady
  frameStore: PlaybackFrameStore
  kills?: readonly ReplayKill[]
  /** The match sheet: it only names the teams. */
  sheet?: readonly MatchScoreboardRow[]
  teamColorOfXuid?: (xuid: string) => string | null
  onFollow: (xuid: string) => void
  onScrub: (frame: number) => void
}

/** The width (px) the design is drawn at, and the smallest scale its rows still read at. */
const DESIGN_WIDTH = 640
const MIN_SCALE = 0.62
/** How many rows stay above the lit one. */
const ROWS_ABOVE = 3
/** A kill counts as reached this long before its time, so a seek to it lights it. */
const REACHED_MS = 50

export function KillFeedPanel(props: KillFeedPanelProps) {
  const { open } = useKillFeedState()
  // The search belongs to the open match.
  useEffect(() => () => setKillQuery(''), [])
  return open ? <Panel {...props} /> : null
}

function Panel({ doc, frameStore, kills, sheet, teamColorOfXuid, onFollow, onScrub }: KillFeedPanelProps) {
  const rootRef = useRef<HTMLElement>(null)
  const width = useWidth(rootRef, DESIGN_WIDTH)
  const fontsReady = useFontsReady()
  const { teams } = useMatchTeams(doc, sheet, teamColorOfXuid)
  const { query, hits, total, hitKeys } = useKillSearch(kills, teams)
  const fps = framesPerSecond(doc)
  const { frameCount } = doc
  const reach = useCallback((k: FeedKill) => {
    const who = k.killer ?? k.victim
    if (who) onFollow(who.xuid)
    onScrub(leadFrame(k.ms, fps, frameCount))
  }, [onFollow, onScrub, fps, frameCount])
  // The lit row: the last kill so far (-1 before the first). The list redraws only when it changes.
  const current = useSyncExternalStore(frameStore.subscribe, () => {
    const now = (frameStore.get() / fps) * 1000 + REACHED_MS
    let at = -1
    while (at + 1 < hits.length && hits[at + 1].ms <= now) at++
    return at
  })
  return (
    <aside ref={rootRef} className="feed-panel" aria-label="Kill feed" data-testid="kill-feed">
      <div className="feed-top">
        <label className="feed-search" data-on={hitKeys !== null || undefined}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#969696" strokeWidth="2.2"><circle cx="10.5" cy="10.5" r="7" /><path d="M16 16l6 6" /></svg>
          <input type="text" aria-label="Search kills" placeholder="Search kills" title="Search by player, team, weapon or medal" value={query} spellCheck={false} autoComplete="off"
            onChange={(event) => setKillQuery(event.target.value)}
            onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') { setKillQuery(''); event.currentTarget.blur() } }} />
          <span className="feed-count">{hits.length} / {total}</span>
          {hitKeys && <button type="button" className="feed-clear" aria-label="Clear search" onClick={() => setKillQuery('')}><ClearIcon /></button>}
        </label>
      </div>
      <List hits={hits} current={current} width={width} reach={reach} fontsReady={fontsReady} />
    </aside>
  )
}

function ClearIcon() {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2"><path d="M4 4l16 16M20 4L4 20" /></svg>
}

/** What is searched, over the team lanes' plates, with a button that clears it. */
export function KillSearchChip({ query, hits, total }: { query: string; hits: number; total: number }) {
  return (
    <span className="feed-chip" data-testid="kill-search-chip" title={`The lanes show the kills that match "${query.trim()}"`}>
      <span className="feed-chip-text">{query.trim()}</span>
      <span className="feed-count">{hits} / {total}</span>
      <button type="button" aria-label="Clear the kill search" onClick={() => setKillQuery('')}><ClearIcon /></button>
    </span>
  )
}

const List = memo(function List({ hits, current, width, reach }: {
  hits: readonly FeedKill[]; current: number; width: number; reach: (k: FeedKill) => void
  /** Changes once the faces load, so the names are fitted again. */
  fontsReady: boolean
}) {
  const scale = Math.min(1, Math.max(MIN_SCALE, width / DESIGN_WIDTH))
  const u = (v: number) => Math.round(v * scale)
  const rowH = u(84), gap = u(6), timeW = u(82), iconW = u(60)
  const frameRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const over = useRef(false)

  // Whole rows only: the list is as tall as the rows that fit, so none is ever cut at the bottom.
  const [rows, setRows] = useState(0)
  useLayoutEffect(() => {
    const el = frameRef.current
    if (!el) return
    const take = () => setRows(Math.max(1, Math.floor((el.clientHeight + gap) / (rowH + gap))))
    take()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(take)
    observer.observe(el)
    return () => observer.disconnect()
  }, [rowH, gap])

  const follow = useCallback(() => {
    const el = listRef.current
    if (el && !over.current) el.scrollTop = Math.max(0, (current - Math.min(ROWS_ABOVE, rows - 1)) * (rowH + gap))
  }, [current, rows, rowH, gap])
  useLayoutEffect(follow, [follow, hits])

  // Half of what the time, the weapon and the gaps leave, for each of the two names.
  const nameW = Math.max(40, Math.floor((width - 2 * u(20) - 8 - timeW - u(26) - iconW - 2 * u(10)) / 2))
  const nameSize = Math.max(13, u(21))
  const player = (p: FeedPlayer, weight: number, color: string) => (
    <span className="feed-name" style={{ fontSize: fit(p.name, weight, nameSize, nameW, 0.02), fontWeight: weight, color }}>{p.name}</span>
  )
  return (
    <div ref={frameRef} className="feed-frame" style={{ margin: `${u(14)}px ${u(20)}px ${u(16)}px` }}>
      <div ref={listRef} className="feed-list" data-testid="kill-feed-list" style={{ maxHeight: rows > 0 ? rows * (rowH + gap) - gap : undefined, gap }}
        onPointerEnter={() => { over.current = true }} onPointerLeave={() => { over.current = false; follow() }}>
        {hits.map((k, i) => (
          <button key={k.key} type="button" className="feed-row" aria-current={i === current || undefined} onClick={() => reach(k)}
            title={`${k.killer ? `${k.killer.name} killed ${k.victim?.name ?? 'someone'}` : `${k.victim?.name ?? 'Someone'} died`}, ${clockText(k.ms / 1000)}`}
            style={{ height: rowH, gridTemplateColumns: `${timeW}px minmax(0, 1fr)` } as CSSProperties}>
            <span className="feed-time" style={{ fontSize: u(30) }}>{clockText(k.ms / 1000)}</span>
            <span className="feed-body" style={{ gap: u(9), padding: `0 ${u(14)}px 0 ${u(12)}px` }}>
              <span className="feed-line" style={{ gap: u(10) }}>
                {k.killer && player(k.killer, 700, bright(k.killer.color))}
                {k.weaponUrl
                  ? <WeaponIcon className="feed-weapon" imageUrl={k.weaponUrl} tinted={k.weaponTinted} label={k.weaponLabel} width={iconW} height={u(20)} style={{ flex: 'none', objectFit: 'contain' }} />
                  : <span className="lanes-skull" style={{ position: 'static', flex: 'none', width: u(20), height: u(20) }} />}
                {k.victim && player(k.victim, 600, '#cecece')}
              </span>
              <span className="feed-detail">
                {k.weaponLabel && <span>{k.weaponLabel}</span>}
                {k.medals.map((m, j) => (
                  <span key={j} className="feed-medal">
                    {m.imageUrl && <img src={m.imageUrl} alt="" draggable={false} style={{ width: Math.max(14, u(20)), height: Math.max(14, u(20)) }} />}
                    {m.label}
                  </span>
                ))}
              </span>
            </span>
          </button>
        ))}
        {hits.length === 0 && <p className="feed-none">No kills match.</p>}
      </div>
    </div>
  )
})
