// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * TeamLanes — the timeline's Teams view: a ruler and a white playhead with the clock on its handle,
 * over one lane per team. It takes the place of the marks lane (`ScrubBar`) in the transport.
 *
 * A team's lane has a full-height tick per kill, with that kill's major medals beside it. Expanded,
 * the team has one lane per player: his kills (close ones chained into one mark) with their medals,
 * and a dark block from each death to his next life. A team can be hidden: its lane becomes a thin
 * strip that brings it back.
 *
 * Moving: a click or a drag on the ruler or a lane's background goes there. A kill's mark goes to
 * 2 s before the kill and follows the killer, a death's block follows the player who died, and a
 * player's plate follows him.
 *
 * Everything is sized from the container's width (`laneLayout`), and time is read from the same
 * frame store the transport reads. Only the playhead redraws with every frame.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'

import '../ui/teamLanes.css'
import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import { roundTransitions } from '../features/match-replay/model/roundsLogic'
import { framesPerSecond } from '../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { scoreTimelineOf, teamScoreAtFrame, type ReplayScoreTimelineReady } from '../lib/replay/scoreTimeline'
import { useFrame, type PlaybackFrameStore } from './playbackFrameStore'
import { clampUnit, fractionAtFrame, frameAt } from './scrubMath'
import { leadFrame } from './scrubMarks'
import {
  bandRows, chainsOf, clockText, deathEndMs, DESIGN_WIDTH, laneHeights, laneKillsOf, laneLayout, lifeStartsOf,
  type LaneKill, type LaneLayout, type LaneMedal, type LanePlayer, type LaneTeam, type Side, type SidePair,
} from './teamLanesModel'

export interface TeamLanesProps {
  doc: ReplayDocumentReady
  frameStore: PlaybackFrameStore
  teams: SidePair<LaneTeam>
  kills: readonly ReplayKill[]
  /** The followed player, null in free view: his plate is white. */
  followed: string | null
  onFollow: (xuid: string) => void
  onScrub: (frame: number) => void
  onScrubbingChange?: (scrubbing: boolean) => void
}

const FONT = "'Barlow Condensed', 'Bahnschrift', 'DIN Alternate', 'Arial Narrow', sans-serif"

// ---------------------------------------------------------------------------------------------
// Text fitting: the display face, letter-spacing included.

let measureCtx: CanvasRenderingContext2D | null = null
function measure(text: string, weight: number, size: number, ls: number): number {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  let w = text.length * size * 0.56
  if (measureCtx) {
    measureCtx.font = `${weight} condensed ${size}px ${FONT}`
    w = measureCtx.measureText(text).width
  }
  return w + text.length * size * ls
}
/** The largest size up to `base` at which `text` fits `avail` px on one line. */
function fit(text: string, weight: number, base: number, avail: number, ls: number): number {
  const w = measure(text, weight, base, ls) + 2
  return w > avail ? Math.max(9, Math.floor((base * avail / w) * 10) / 10) : base
}
/** A team name on the narrow plate: whole words, three lines at most, at one of `sizes`. */
function wrapFit(text: string, avail: number, sizes: readonly number[]): number {
  const words = text.toUpperCase().split(/\s+/).filter(Boolean)
  for (const fs of sizes) {
    const sp = measure(' ', 800, fs, 0.04)
    let lines = 1, cur = 0, ok = true
    for (const word of words) {
      const ww = measure(word, 800, fs, 0.04) + 2
      if (ww > avail) { ok = false; break }
      if (cur && cur + sp + ww > avail) { lines++; cur = ww } else cur += (cur ? sp : 0) + ww
    }
    if (ok && lines <= 3) return fs
  }
  return sizes[sizes.length - 1]
}
/** Re-renders once the faces are loaded, so every fit is measured in them. */
function useFontsReady(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let live = true
    const loads = ['600', '700', '800'].map((w) => document.fonts?.load(`${w} 20px 'Barlow Condensed'`))
    Promise.all([...loads, document.fonts?.load("600 12px 'Chakra Petch'")]).catch(() => {}).finally(() => { if (live) setReady(true) })
    return () => { live = false }
  }, [])
  return ready
}

/** The element's width, followed as it resizes; the design's full width until it is measured. */
function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(DESIGN_WIDTH)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const take = (w: number) => { if (w > 0) setWidth(Math.floor(w)) }
    take(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => take(entry.contentRect.width))
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}

const mix = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, #080808)`
// Plates and lanes are a wash of the team's color, the name in it: no solid team fills.
const PLATE_PCT = 26
const LANE_PCT = 13
const bright = (c: string) => `color-mix(in srgb, ${c} 55%, #ffffff)`
const r1 = (v: number) => Math.round(v * 10) / 10
const stop = (e: React.PointerEvent) => e.stopPropagation()

type Reach = (ms: number, who: LanePlayer | null) => void

// ---------------------------------------------------------------------------------------------

export const TeamLanes = memo(function TeamLanes({ doc, frameStore, teams, kills, followed, onFollow, onScrub, onScrubbingChange }: TeamLanesProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const rulerRef = useRef<HTMLDivElement>(null)
  const width = useWidth(rootRef)
  const layout = useMemo(() => laneLayout(width), [width])
  const fontsReady = useFontsReady()
  const [on, setOn] = useState<SidePair<boolean>>([true, true])
  const [expanded, setExpanded] = useState<SidePair<boolean>>([false, false])

  const { frameCount } = doc
  const fps = framesPerSecond(doc)
  const endMs = (Math.max(1, frameCount - 1) / fps) * 1000
  const { laneW } = layout
  const X = useCallback((ms: number) => r1((ms / endMs) * laneW), [endMs, laneW])

  const laneKills = useMemo(() => laneKillsOf(kills, teams), [kills, teams])
  const score = useMemo(() => scoreTimelineOf(doc), [doc])
  const lifeStarts = useMemo(() => lifeStartsOf(doc.tracks), [doc.tracks])
  const roundEnds = useMemo(() => roundTransitions(score).map((t) => t.frame), [score])
  const deadUntil = useCallback(
    (k: LaneKill) => deathEndMs(k.ms, k.victim ? lifeStarts.get(k.victim.xuid) : undefined, roundEnds, fps, endMs),
    [lifeStarts, roundEnds, fps, endMs],
  )

  const flipTeam = useCallback((side: Side) => setOn((p) => flipped(p, side)), [])
  const flipExpand = useCallback((side: Side) => setExpanded((p) => flipped(p, side)), [])
  const reach = useCallback<Reach>((ms, who) => {
    if (who) onFollow(who.xuid)
    onScrub(leadFrame(ms, fps, frameCount))
  }, [onFollow, onScrub, fps, frameCount])

  // The pointer on the ruler or a lane's background seeks; marks and plates keep their own clicks.
  const dragging = useRef(false)
  const seekAt = (clientX: number) => {
    const rect = rulerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    onScrub(frameAt(clampUnit((clientX - rect.left) / rect.width), frameCount))
  }
  const endDrag = () => {
    if (!dragging.current) return
    dragging.current = false
    onScrubbingChange?.(false)
  }
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = rulerRef.current?.getBoundingClientRect()
    if (event.button !== 0 || !rect || event.clientX < rect.left || event.clientX > rect.right) return
    event.preventDefault()
    rulerRef.current?.focus()
    dragging.current = true
    onScrubbingChange?.(true)
    seekAt(event.clientX)
    // Capture keeps a drag following outside the lanes. It throws for a pointer the browser no
    // longer tracks (a synthetic or already-released one): the click has still sought.
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { endDrag() }
  }

  return (
    <div ref={rootRef} className="lanes-root" data-testid="team-lanes" style={{ height: layout.rulerH + layout.areaH }}
      onPointerDown={onPointerDown}
      onPointerMove={(event) => { if (dragging.current) seekAt(event.clientX) }}
      onPointerUp={endDrag} onPointerCancel={endDrag}>
      <Ruler rulerRef={rulerRef} frameStore={frameStore} frameCount={frameCount} fps={fps} layout={layout} onScrub={onScrub} />
      <Lanes teams={teams} on={on} expanded={expanded} layout={layout} kills={laneKills} X={X} deadUntil={deadUntil} score={score}
        frameStore={frameStore} fps={fps} fontsReady={fontsReady} followed={followed} follow={onFollow} reach={reach}
        flipTeam={flipTeam} flipExpand={flipExpand} />
      <Head frameStore={frameStore} frameCount={frameCount} fps={fps} layout={layout} />
    </div>
  )
})

function flipped(pair: SidePair<boolean>, side: Side): SidePair<boolean> {
  return side === 0 ? [!pair[0], pair[1]] : [pair[0], !pair[1]]
}

// ---------------------------------------------------------------------------------------------
// The ruler and the playhead

/** The ruler, and the timeline's one tab stop: Home and End here, the rest by the page's shortcuts. */
function Ruler({ rulerRef, frameStore, frameCount, fps, layout, onScrub }: {
  rulerRef: React.RefObject<HTMLDivElement | null>; frameStore: PlaybackFrameStore; frameCount: number; fps: number; layout: LaneLayout
  onScrub: (frame: number) => void
}) {
  const frame = useFrame(frameStore)
  const last = Math.max(0, frameCount - 1)
  return (
    <div ref={rulerRef} className="lanes-ruler" role="slider" tabIndex={0} aria-label="Match time" data-replay-timeline=""
      aria-valuemin={0} aria-valuemax={last} aria-valuenow={Math.round(frame)} aria-valuetext={clockText(frame / fps)}
      title="Click or drag to seek"
      onKeyDown={(event) => {
        if (event.key === 'Home') { event.preventDefault(); onScrub(0) }
        else if (event.key === 'End') { event.preventDefault(); onScrub(last) }
      }}
      style={{ left: layout.plateW + layout.gap, width: layout.laneW, height: layout.rulerH }}>
      <Ticks durS={last / fps} layout={layout} />
    </div>
  )
}

const Ticks = memo(function Ticks({ durS, layout }: { durS: number; layout: LaneLayout }) {
  const ticks: ReactNode[] = []
  for (let s = 0; durS > 0 && s <= durS; s += 10) {
    const minute = s % 60 === 0
    const h = minute ? 14 : s % 30 === 0 ? 9 : 5
    ticks.push(<i key={s} style={{ position: 'absolute', left: r1((s / durS) * layout.laneW), bottom: 0, width: 1, height: Math.round(h * layout.scale), background: minute ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.22)' }} />)
  }
  return <>{ticks}</>
})

/** A minute label's width at its 11 px size ("12:00"). */
const LABEL_W = 44

/** The playhead: its line down the lanes and its handle with the clock on the ruler. */
function Head({ frameStore, frameCount, fps, layout }: { frameStore: PlaybackFrameStore; frameCount: number; fps: number; layout: LaneLayout }) {
  const frame = useFrame(frameStore)
  const { laneW, scale } = layout
  const u = (v: number) => Math.round(v * scale)
  const px = r1(fractionAtFrame(frame, frameCount) * laneW)
  const handleW = u(132)
  const handleL = r1(Math.min(px - handleW / 2, laneW + u(14) - handleW))
  // The minute labels live here so the one under the handle can step aside.
  const durS = Math.max(0, frameCount - 1) / fps
  const labels: ReactNode[] = []
  for (let s = 60; s <= durS; s += 60) {
    const x = r1((s / durS) * laneW)
    // A label too near the end goes on the tick's left, so it is not cut by the lane's edge.
    const before = x + 6 + LABEL_W > laneW
    const from = before ? x - 6 - LABEL_W : x + 6
    if (from + LABEL_W > handleL - 4 && from < handleL + handleW + 4) continue
    labels.push(<span key={s} className="lanes-label" style={{ left: before ? x - 6 : x + 6, transform: before ? 'translateX(-100%)' : undefined, top: u(12) }}>{clockText(s)}</span>)
  }
  const grip = <span style={{ width: u(10), height: u(16), background: 'repeating-linear-gradient(90deg, #080808 0 2px, transparent 2px 4px)' }} />
  return (
    <div aria-hidden="true" style={{ position: 'absolute', left: layout.plateW + layout.gap, top: 0, width: laneW, height: '100%', zIndex: 4, pointerEvents: 'none' }}>
      {labels}
      <div style={{ position: 'absolute', left: px, top: layout.rulerH - 4, bottom: 0, width: 2, marginLeft: -1, background: '#ffffff', boxShadow: '0 0 0 1px rgba(8,8,8,0.75)' }} />
      <div style={{ position: 'absolute', left: handleL, top: 0, width: handleW, height: layout.rulerH, filter: 'drop-shadow(0 2px 6px rgba(0,0,0,0.6))' }}>
        <div className="lanes-handle" style={{ padding: `0 ${u(10)}px ${u(10)}px` }}>
          {grip}
          <span data-testid="lanes-clock" style={{ fontSize: u(29), fontWeight: 700, lineHeight: 1, letterSpacing: '0.02em' }}>{clockText(frame / fps, true)}</span>
          {grip}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// The lanes

interface LanesProps {
  teams: SidePair<LaneTeam>
  on: SidePair<boolean>
  expanded: SidePair<boolean>
  layout: LaneLayout
  kills: readonly LaneKill[]
  X: (ms: number) => number
  deadUntil: (k: LaneKill) => number
  score: ReplayScoreTimelineReady | undefined
  frameStore: PlaybackFrameStore
  fps: number
  /** Changes once the faces load, so the memoized lanes re-fit their text. */
  fontsReady: boolean
  followed: string | null
  follow: (xuid: string) => void
  reach: Reach
  flipTeam: (side: Side) => void
  flipExpand: (side: Side) => void
}

/** Under this height (at full size) a merged team's plate is the compact one, its medals one row. */
const COMPACT_BELOW = 100

const Lanes = memo(function Lanes(p: LanesProps) {
  const { layout } = p
  const u = (v: number) => Math.round(v * layout.scale)
  const hs = laneHeights(p.on, p.expanded, layout)
  const compactAt = (side: Side) => hs[side] < u(COMPACT_BELOW)
  const killsOf = (side: Side) => p.kills.filter((k) => k.killer?.side === side)
  const sideKills = [killsOf(0), killsOf(1)] as const

  // A merged team is one band: every kill a tick of the band's full height, and its major medals
  // packed into one row, or two when they crowd. Both merged teams share the count, so their
  // medals are the same size.
  const bandMarks = (side: Side) => sideKills[side]
    .map((k) => ({ x: p.X(k.ms), k, majors: k.medals.filter((m) => m.major) }))
    .filter((it) => it.majors.length > 0)
  const pack = (side: Side, minRows: number) => bandRows(
    bandMarks(side),
    (it, rows) => bandMarkW(bandGeo(hs[side], rows, layout.scale), it.majors.length),
    minRows,
    compactAt(side) ? 1 : 2,
  )
  const need = ([0, 1] as const).some((s) => p.on[s] && !p.expanded[s] && pack(s, 1).rows === 2) ? 2 : 1

  return (
    <div style={{ position: 'absolute', left: 0, right: 0, top: layout.rulerH, height: layout.areaH, display: 'flex', flexDirection: 'column', gap: layout.gap }}>
      {([0, 1] as const).map((side) => {
        const team = p.teams[side]
        const h = hs[side]
        const { color, name } = team
        const score = (size: number, style: CSSProperties) => (
          <TeamScore score={p.score} teamId={team.teamId} frameStore={p.frameStore} style={{ fontSize: u(size), fontWeight: 800, lineHeight: 0.9, ...style }} />
        )
        const row: CSSProperties = { flex: 'none', display: 'flex', gap: layout.gap, height: h }

        if (!p.on[side]) {
          return (
            <button key={side} type="button" className="lanes-plate" aria-label={`Show ${name}`} title={`Show ${name}`} onPointerDown={stop} onClick={() => p.flipTeam(side)} style={{ ...row, width: '100%' }}>
              <span style={{ flex: 'none', width: layout.plateW, height: h, boxSizing: 'border-box', padding: `0 ${u(10)}px`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: u(10), border: `1px solid ${mix(color, 80)}`, background: '#080808', color: bright(color) }}>
                <span style={{ minWidth: 0, fontSize: fit(name.toUpperCase(), 800, Math.max(11, u(16)), u(320), 0.06), fontWeight: 800, lineHeight: 1, letterSpacing: '0.06em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{name}</span>
                {score(18, { flex: 'none' })}
              </span>
              <span style={{ position: 'relative', flex: 'none', width: layout.laneW, height: h, overflow: 'hidden', background: mix(color, 6) }}>
                {sideKills[side].map((k) => <span key={k.key} style={{ position: 'absolute', left: p.X(k.ms), top: '20%', width: 2, height: '60%', opacity: 0.5, background: bright(color) }} />)}
              </span>
            </button>
          )
        }

        const boxes = (open: boolean, boxW: number, boxH: number, pad: string) => (
          <>
            <button type="button" className="lanes-box" aria-label={open ? `Collapse ${name} to one lane` : `Expand ${name} to player lanes`} aria-expanded={open}
              title={open ? 'One lane for the team' : 'One lane per player'} onPointerDown={stop} onClick={() => p.flipExpand(side)} style={{ flex: 'none', padding: pad }}>
              <span style={{ width: u(boxW), height: u(boxH) }}>
                <svg aria-hidden="true" width={u(20)} height={u(20)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2"><path d={open ? 'M4 16l8-8 8 8' : 'M4 8l8 8 8-8'} /></svg>
              </span>
            </button>
            <button type="button" className="lanes-box" aria-label={`Hide ${name}`} title={`Hide ${name}`} onPointerDown={stop} onClick={() => p.flipTeam(side)} style={{ flex: 'none', padding: pad }}>
              <span style={{ width: u(boxW), height: u(boxH) }}>
                <svg aria-hidden="true" width={u(20)} height={u(20)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"><path d="M2 12c3-4.7 6.3-7 10-7s7 2.3 10 7c-3 4.7-6.3 7-10 7s-7-2.3-10-7zM4 21L20 3" /></svg>
              </span>
            </button>
          </>
        )

        if (!p.expanded[side]) {
          const band = pack(side, need)
          const geo = bandGeo(h, band.rows, layout.scale)
          const top0 = r1((h - band.rows * geo.rowH) / 2)
          const compact = compactAt(side)
          // The followed player, when he is one of this team's: a white chip on its plate.
          const live = team.players.find((pl) => pl.xuid === p.followed)
          const chipH = u(compact ? 22 : 32), chipW = u(compact ? 160 : 170)
          return (
            <div key={side} style={row}>
              <div onPointerDown={stop} style={{ position: 'relative', flex: 'none', width: layout.plateW, height: h, boxSizing: 'border-box', padding: `${u(compact ? 6 : 10)}px ${u(12)}px 0`, overflow: 'hidden', background: mix(color, PLATE_PCT) }}>
                <div style={{ fontSize: fit(name.toUpperCase(), 800, u(compact ? 22 : 27), u(compact ? 300 : 388), 0.04), fontWeight: 800, lineHeight: 1, letterSpacing: '0.04em', textTransform: 'uppercase', whiteSpace: 'nowrap', color: bright(color) }}>{name}</div>
                <div style={{ display: 'flex', alignItems: 'flex-start' }}>
                  {compact ? boxes(false, 48, 22, `${u(4)}px ${u(10)}px ${u(6)}px 0`) : boxes(false, 56, 32, `${u(8)}px ${u(10)}px ${u(12)}px 0`)}
                  {live && (
                    <span data-testid="lanes-followed" style={{ flex: '0 1 auto', minWidth: 0, maxWidth: chipW, height: chipH, marginTop: u(compact ? 4 : 8), boxSizing: 'border-box', padding: `0 ${u(10)}px`, lineHeight: `${chipH}px`, background: '#f0f0f0', color: '#080808', fontSize: fit(live.name, 700, Math.max(12, u(compact ? 18 : 21)), chipW - 2 * u(10) - 2, 0.02), fontWeight: 700, letterSpacing: '0.02em', whiteSpace: 'nowrap', overflow: 'hidden' }}>{live.name}</span>
                  )}
                </div>
                {compact
                  ? score(36, { position: 'absolute', right: u(14), top: '50%', transform: 'translateY(-50%)' })
                  : score(48, { position: 'absolute', right: u(14), bottom: u(6) })}
              </div>
              <div style={{ position: 'relative', flex: 'none', width: layout.laneW, height: h, overflow: 'hidden', background: mix(color, LANE_PCT) }}>
                {sideKills[side].map((k) => <BandTick key={k.key} kill={k} x={p.X(k.ms)} h={h} scale={layout.scale} tick={bright(color)} reach={p.reach} />)}
                {band.out.map(({ it, r }) => <BandMedals key={it.k.key} kill={it.k} majors={it.majors} x={it.x} top={top0 + r * geo.rowH} geo={geo} reach={p.reach} />)}
              </div>
            </div>
          )
        }

        // Expanded: the team plate and the name plates share the plates' column.
        const n = Math.max(1, team.players.length)
        const laneH = Math.max(1, Math.floor((h - 2 * (n - 1)) / n))
        const teamW = u(148), plateGap = u(4)
        return (
          <div key={side} style={{ ...row, gap: plateGap }}>
            <div onPointerDown={stop} style={{ position: 'relative', flex: 'none', width: teamW, height: h, boxSizing: 'border-box', padding: `${u(10)}px ${u(12)}px 0`, overflow: 'hidden', background: mix(color, PLATE_PCT) }}>
              <div style={{ fontSize: wrapFit(name, u(122), [21, 19, 17, 15].map(u)), fontWeight: 800, lineHeight: 0.96, letterSpacing: '0.04em', textTransform: 'uppercase', overflowWrap: 'anywhere', color: bright(color) }}>{name}</div>
              <div style={{ display: 'flex' }}>{boxes(true, 56, 32, `${u(8)}px ${u(6)}px ${u(12)}px 0`)}</div>
              {score(40, { position: 'absolute', right: u(12), bottom: u(6) })}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {team.players.map((pl) => (
                <PlayerLane key={pl.xuid} player={pl} h={laneH} plateW={layout.plateW - teamW - plateGap} layout={layout} color={color} kills={p.kills} X={p.X} deadUntil={p.deadUntil}
                  frameStore={p.frameStore} fps={p.fps} followed={pl.xuid === p.followed} follow={p.follow} reach={p.reach} />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
})

/** A team band's row height and medal size for a lane `h` px tall in `rows` rows. */
interface BandGeo { rowH: number; medal: number }
function bandGeo(h: number, rows: number, scale: number): BandGeo {
  const rowH = Math.min(Math.round(56 * scale), Math.floor((h - 8 * scale) / rows))
  return { rowH, medal: Math.max(16, Math.min(Math.round(38 * scale), rowH - Math.round(10 * scale))) }
}

/** A kill's medals beside its tick (packing width). */
function bandMarkW(geo: BandGeo, majors: number): number {
  return 9 + majors * (geo.medal + 4)
}

const killLabel = (k: LaneKill) => `${k.killer?.name ?? 'Someone'} killed ${k.victim?.name ?? 'someone'}, ${clockText(k.ms / 1000)}`

/** A mark's clicks: its own, never the start of a drag. */
function markProps(kill: LaneKill, who: LanePlayer | null, label: string, reach: Reach) {
  return {
    type: 'button' as const,
    tabIndex: -1,
    className: 'lanes-mark',
    title: label,
    'aria-label': label,
    onPointerDown: stop,
    onClick: () => reach(kill.ms, who),
  }
}

/** A kill on a team's lane: a tick in the team's color, the lane's full height. */
function BandTick({ kill, x, h, scale, tick, reach }: { kill: LaneKill; x: number; h: number; scale: number; tick: string; reach: Reach }) {
  const w = Math.max(3, Math.round(6 * scale)), hit = Math.max(12, Math.round(18 * scale)), inset = Math.round(6 * scale)
  return (
    <button {...markProps(kill, kill.killer, killLabel(kill), reach)} style={{ left: r1(x - hit / 2), top: 0, width: hit, height: h }}>
      <span style={{ position: 'absolute', left: (hit - w) / 2, top: inset, width: w, height: h - 2 * inset, background: tick }} />
    </button>
  )
}

/** A kill's major medals in the game's art, beside its tick; clicking them goes to the kill too. */
function BandMedals({ kill, majors, x, top, geo, reach }: { kill: LaneKill; majors: readonly LaneMedal[]; x: number; top: number; geo: BandGeo; reach: Reach }) {
  const label = `${majors.map((m) => m.label).join(', ')}: ${killLabel(kill)}`
  return (
    <button {...markProps(kill, kill.killer, label, reach)} style={{ left: x + 9, top, width: bandMarkW(geo, majors.length) - 6, height: geo.rowH, zIndex: 1 }}>
      {majors.map((m, j) => <Medal key={j} medal={m} left={j * (geo.medal + 4)} top={r1((geo.rowH - geo.medal) / 2)} size={geo.medal} />)}
    </button>
  )
}

function Medal({ medal, left, top, size }: { medal: LaneMedal; left: number; top: number; size: number }) {
  if (!medal.imageUrl) return null
  return <img src={medal.imageUrl} alt="" draggable={false} style={{ position: 'absolute', left, top, width: size, height: size, maxWidth: 'none', objectFit: 'contain' }} />
}

const PlayerLane = memo(function PlayerLane({ player, h, plateW, layout, color, kills, X, deadUntil, frameStore, fps, followed, follow, reach }: {
  player: LanePlayer; h: number; plateW: number; layout: LaneLayout; color: string; kills: readonly LaneKill[]; X: (ms: number) => number
  deadUntil: (k: LaneKill) => number; frameStore: PlaybackFrameStore; fps: number; followed: boolean; follow: (xuid: string) => void; reach: Reach
}) {
  const chains = useMemo(() => chainsOf(kills.filter((k) => k.killer?.xuid === player.xuid)), [kills, player.xuid])
  const deaths = useMemo(() => kills.filter((k) => k.victim?.xuid === player.xuid).map((k) => ({ k, until: deadUntil(k) })), [kills, player.xuid, deadUntil])
  // Art as large as the lane lets it be, up to the design's size: small windows keep it readable.
  const medal = Math.max(8, Math.min(h - 4, 28))
  const skull = Math.max(8, Math.min(h - 6, 20))
  const inset = Math.min(3, Math.floor(h / 8))
  return (
    <div style={{ flex: 'none', display: 'flex', gap: layout.gap, height: h }}>
      <PlayerPlate player={player} h={h} w={plateW} color={color} deaths={deaths} frameStore={frameStore} fps={fps} followed={followed} follow={follow} />
      <div style={{ position: 'relative', flex: 'none', width: layout.laneW, height: h, overflow: 'hidden', background: mix(color, LANE_PCT) }}>
        {chains.map(({ first, medals, kills: chained }) => {
          const label = `${chained.map(killLabel).join('\n')}${medals.length ? `\n${medals.map((m) => m.label).join(', ')}` : ''}`
          const art = medals.filter((m) => m.imageUrl)
          return (
            <button key={first.key} {...markProps(first, first.killer, label, reach)} style={{ left: X(first.ms) - 7, top: 0, width: art.length ? 13 + art.length * (medal + 4) : 16, height: h }}>
              <span style={{ position: 'absolute', left: 5, top: inset, width: 4, height: h - 2 * inset, background: bright(color) }} />
              {art.map((m, j) => <Medal key={j} medal={m} left={13 + j * (medal + 4)} top={r1((h - medal) / 2)} size={medal} />)}
            </button>
          )
        })}
        {deaths.map(({ k, until }) => {
          const w = Math.max(2, r1(X(until) - X(k.ms)))
          const s = Math.min(skull, Math.max(8, Math.floor(w)))
          return (
            <button key={k.key} {...markProps(k, k.victim, `${player.name} died, ${clockText(k.ms / 1000)}`, reach)} data-death="" style={{ left: X(k.ms), top: 0, width: w, height: h, background: 'rgba(8,8,8,0.9)' }}>
              <span className="lanes-skull" style={{ left: r1((w - s) / 2), top: r1((h - s) / 2), width: s, height: s }} />
            </button>
          )
        })}
      </div>
    </div>
  )
})

/** A player's plate: click to follow him. The followed player's plate is white; a dead player's dims. */
function PlayerPlate({ player, h, w, color, deaths, frameStore, fps, followed, follow }: {
  player: LanePlayer; h: number; w: number; color: string; deaths: ReadonlyArray<{ k: LaneKill; until: number }>; frameStore: PlaybackFrameStore; fps: number
  followed: boolean; follow: (xuid: string) => void
}) {
  const isDead = () => {
    const ms = (frameStore.get() / fps) * 1000
    return deaths.some((d) => ms >= d.k.ms && ms < d.until)
  }
  const dead = useSyncExternalStore(frameStore.subscribe, isDead)
  const background = followed ? '#f0f0f0' : mix(color, dead ? 10 : PLATE_PCT)
  const ink = followed ? (dead ? '#5e5e5e' : '#080808') : dead ? '#969696' : '#f0f0f0'
  const pad = Math.min(10, Math.round(w / 26))
  const size = Math.max(9, Math.min(22, h * 0.62))
  return (
    <button type="button" className="lanes-plate" aria-label={`Follow ${player.name}`} title={`Follow ${player.name}`} aria-pressed={followed} data-dead={dead || undefined}
      onPointerDown={stop} onClick={() => follow(player.xuid)}
      style={{ flex: 'none', width: w, height: h, boxSizing: 'border-box', padding: `0 ${pad}px`, display: 'flex', alignItems: 'center', overflow: 'hidden', background, color: ink }}>
      <span style={{ fontSize: fit(player.name, 600, r1(size), w - 2 * pad, 0.02), fontWeight: 600, letterSpacing: '0.02em', lineHeight: 1, whiteSpace: 'nowrap' }}>{player.name}</span>
    </button>
  )
}

/** A team's score at the playhead, from the film's score timeline; nothing when the film has none. */
function TeamScore({ score, teamId, frameStore, style }: { score: ReplayScoreTimelineReady | undefined; teamId: number; frameStore: PlaybackFrameStore; style: CSSProperties }) {
  const value = useSyncExternalStore(frameStore.subscribe, () => (score ? teamScoreAtFrame(score, teamId, frameStore.get()) : null))
  return value === null ? null : <span style={style}>{value}</span>
}
