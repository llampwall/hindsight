// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * ScrubBar — the viewer's timeline: a ruler (minute labels, 10 s / 30 s / 60 s ticks, the gold
 * progress line) over a thick lane, one row per enabled mark kind (`timelineLane`), tinted with
 * the followed player's team color. Each mark's art is centered on its moment, with no tick
 * line: a kill's reticle (the weapon named in the hover text), a medal's art, a death's red X,
 * every other kind's glyph (`markStyles`). The whole lane darkens evenly across each of the
 * player's respawns (one shade, no extra block in the death row). A
 * white playhead runs down through ruler and lane, with the gold clock tab riding it.
 *
 * Click or drag anywhere on ruler or lane to seek (the pointer is captured, so a drag keeps
 * following outside the bar); Home and End on the keyboard. With `glide` a click or drag
 * plays the picture quickly to the spot, a ghost head marking it (a click far away cuts), and a right-click, a
 * double-click or a Shift+click cuts straight there (`onScrub`, always exact). A mark is its own
 * hit target: clicking it seeks `MARK_LEAD_SECONDS` before the event (or hands it to
 * `onPickEvent`), always as a cut, and never starts a drag. Hovering a mark names it and its clock (the browser's tooltip: the lane clips).
 *
 * The bar stays one tab stop; `[` and `]` (the viewer's shortcuts) step through the marks.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'

import { formatClock, frameToMs, framesPerSecond } from '../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { markGlyphClass } from './markStyles'
import { useFrame, type PlaybackFrameStore } from './playbackFrameStore'
import { atWholePixel, clampUnit, frameAt, fractionAtFrame } from './scrubMath'
import { rateLabel } from './scrubMotion'
import type { PlayerEvent, ScrubMark } from './scrubMarks'
import { laneHeight, laneKinds, laneRows, rulerTicks, type LaneSpan } from './timelineLane'

export interface ScrubBarProps {
  doc: ReplayDocumentReady
  frame: number
  /** The events the marks filter checked, in time order. */
  events: readonly PlayerEvent[]
  /** The kinds the marks filter has on: each gets a row, even while it has no event. */
  kinds?: readonly string[]
  /** The followed player's dead stretches (death to next life), as bar fractions. */
  dead?: readonly LaneSpan[]
  /** A row's own ink, by row key (free camera's per-team kill rows): its kill reticles take it. */
  rowInk?: Readonly<Record<string, string>>
  onScrub: (frame: number) => void
  onScrubbingChange?: (scrubbing: boolean) => void
  /** A mark's click, with its first event (the page seeks, and frames it while Event follow is
   *  checked); absent: the mark seeks. */
  onPickEvent?: (event: PlayerEvent) => void
  /** How many mark nodes the lane keeps from its first draw: at least as many as any lane the
   *  viewer can switch to draws, so a lane switch (another followed player, the free camera) and
   *  marks that arrive later only fill slots and paint no new element. */
  markPool?: number
  /** How many dead-stretch nodes the lane keeps from its first draw: the most any player's lane
   *  draws, so a follow switch paints none new. */
  deadPool?: number
  /** Every lane the viewer can switch to (the whole match's and each player's events, as `events`):
   *  the pools take the most any of them draws at the bar's width, from the first draw. */
  lanes?: readonly (readonly PlayerEvent[])[]
  /** Each of `lanes`' checked kinds (as `kinds`), by the same index. */
  laneKindLists?: readonly (readonly string[])[]
  /** Every player's dead stretches (as `dead`). */
  deadLanes?: readonly (readonly LaneSpan[])[]
  /** The page's glide, for a click or drag on the bar, with its target and rate (drawn as a ghost
   *  head and a speed badge); absent: every click is `onScrub`. */
  glide?: ScrubGlide
}

/** What the bar needs of the page's motion (`useScrubMotion`). */
export interface ScrubGlide {
  target: PlaybackFrameStore
  rate: PlaybackFrameStore
  /** A drag: plays the picture to this frame, however far. */
  to: (frame: number) => void
  /** A click: plays the picture to this frame, or cuts there when it is far. */
  seek: (frame: number) => void
}

/** The ghost head at a glide's target and the speed badge over the head, each subscribed to its
 *  own store so the bar does not re-render with them. */
export function GlideMarks({ glide, pct, at }: { glide: ScrubGlide; pct: string; at: (frame: number) => number }) {
  const target = useFrame(glide.target)
  const rate = useFrame(glide.rate)
  const fast = Math.abs(rate) > 1.05 || rate < 0
  return (
    <>
      {target >= 0 && <div className="bc-scrub-ghost" style={{ left: `${at(target) * 100}%` }} />}
      {fast && <div className="bc-scrub-rate" style={{ left: pct }}>{rateLabel(rate)}</div>}
    </>
  )
}

const NO_LANES: readonly never[] = []

/** The most any lane draws: mark slots, art children in one slot, rows, dead stretches. */
function lanePools(
  lanes: readonly (readonly PlayerEvent[])[],
  kindLists: readonly (readonly string[])[],
  deadLanes: readonly (readonly LaneSpan[])[],
  timing: { fps: number; frameCount: number },
  width: number,
): { marks: number; art: number; rows: number; dead: number } {
  let marks = 0
  let art = 1
  let rows = 0
  lanes.forEach((events, i) => {
    const laneR = laneRows(laneKinds(kindLists[i] ?? [], events), events, timing, width)
    rows = Math.max(rows, laneR.length)
    let n = 0
    for (const row of laneR) for (const mark of row.marks) { n++; art = Math.max(art, artOf(mark, ART_COUNT_ONLY).length) }
    marks = Math.max(marks, n)
  })
  let dead = 0
  for (const spans of deadLanes) dead = Math.max(dead, spans.length)
  return { marks, art, rows, dead }
}

/** The bar's width in px, followed as it resizes; Infinity until measured (no grouping). */
function useBarWidth(barRef: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY)
  useEffect(() => {
    const bar = barRef.current
    if (!bar || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width
      setWidth(w > 0 ? w : Number.POSITIVE_INFINITY)
    })
    observer.observe(bar)
    return () => observer.disconnect()
  }, [barRef])
  return width
}

/** A glyph's size in the lane: the same as in the row key column (`.bc-tl-keys`), so a kind's
 *  shape reads the same in both (Jordan, 2026-12-09: larger in the lane looked bad). */
export const LANE_GLYPH_PX = 14

/** The art's sizes in px: a glyph (the kill reticle, the death X, every other kind's shape) at
 *  LANE_GLYPH_PX in every row; medal art nearly fills its row, `row - 2` square (at most 34): 26 px
 *  in a 28 px row. */
export function laneArtSizes(rowPx: number): { medal: number; glyph: number } {
  const row = Math.floor(rowPx)
  return { medal: Math.min(34, Math.max(10, row - 2)), glyph: LANE_GLYPH_PX }
}

type ArtSizes = ReturnType<typeof laneArtSizes>

/** Sizes for counting a mark's art children only (`lanePools`). */
const ART_COUNT_ONLY: ArtSizes = { medal: 0, glyph: 0 }

/** One art child of a mark: its class and inline style. */
interface Art { className: string; style?: CSSProperties }

/** A slot's art child while the slot's mark has fewer: kept, hidden, with no class. */
const ART_OFF: CSSProperties = { display: 'none' }

/** What a mark draws after its tick: the art of a medal (each event of a group, in a row), else
 *  its kind's glyph (a kill's reticle: the weapon is named in the hover text, not pictured). A
 *  medal's art is the element's background, so every art child is the same element. */
function artOf(mark: ScrubMark | undefined, icon: ArtSizes): Art[] {
  if (!mark) return []
  if (mark.style === 'medal' && mark.events.some((e) => e.medalUrl)) {
    return mark.events.map((e) => (e.medalUrl
      ? { className: 'bc-lane-art', style: { width: icon.medal, height: icon.medal, backgroundImage: `url("${e.medalUrl}")`, backgroundSize: '100% 100%', backgroundRepeat: 'no-repeat' } }
      : { className: `bc-mark-glyph ${markGlyphClass('medal')}` }))
  }
  return [{ className: `bc-mark-glyph ${markGlyphClass(mark.style)}` }]
}

/**
 * MarkArt — a slot's art children, kept like the slot itself: one `<i>` each, keyed by place, as
 * many as the slot ever drew (at least one from its first draw), the ones its mark does not use
 * hidden. A slot that takes another mark (a lane switch) only changes their class and style.
 */
function MarkArt({ mark, icon, pool }: { mark: ScrubMark | undefined; icon: ArtSizes; pool: number }) {
  const arts = artOf(mark, icon)
  const high = useRef(1)
  high.current = Math.max(high.current, pool, arts.length)
  return (
    <>
      {Array.from({ length: high.current }, (_, i) => {
        const art = arts[i]
        return <i key={i} className={art?.className} style={art ? art.style : ART_OFF} />
      })}
    </>
  )
}

/** A mark slot's place: its row, of how many, and the row's own ink (`rowInk`). */
interface Placed { mark: ScrubMark; row: number; rows: number; ink?: string }

/**
 * Mark — one slot of the lane's mark pool: a mark's button, or the same button hidden while the
 * slot holds no mark. The slot is one element type either way, so React keeps its node.
 */
function Mark({ placed, icon, art, onScrub, onPick, onCut }: { placed: Placed | undefined; icon: ArtSizes; art: number; onScrub: (frame: number) => void; onPick?: (event: PlayerEvent) => void; onCut?: (frame: number) => void }) {
  if (!placed) {
    return (
      <button type="button" tabIndex={-1} className="bc-scrub-mark" style={{ display: 'none' }} aria-hidden="true">
        <MarkArt mark={undefined} icon={icon} pool={art} />
      </button>
    )
  }
  const { mark, row, rows, ink } = placed
  const death = mark.style === 'death'
  // A right-click, a double-click or a Shift+click cuts straight to the mark's lead frame.
  const cut = onCut ? (event: React.MouseEvent) => { event.preventDefault(); event.stopPropagation(); onCut(mark.frame) } : undefined
  // The row's band of the lane (each row is an equal share, `.bc-tl-row`), inset as a mark sits
  // in its row (`.bc-scrub-mark`: 2 px from the top, 3 px from the bottom).
  const style = {
    left: `${mark.fraction * 100}%`,
    top: `calc(${(row * 100) / rows}% + 2px)`,
    bottom: `calc(${((rows - 1 - row) * 100) / rows}% + 3px)`,
    ...(ink ? { '--win': ink } : {}),
  } as CSSProperties
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`bc-scrub-mark bc-lane-mark${death ? ' bc-lane-mark-death' : ''}${mark.events.length > 1 ? ' bc-scrub-many' : ''}`}
      style={style}
      title={mark.title}
      aria-label={mark.title.replace(/\n/g, '; ')}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => { if (cut && event.shiftKey) { cut(event); return } event.stopPropagation(); if (onPick) onPick(mark.events[0]); else onScrub(mark.frame) }}
      onContextMenu={cut}
      onDoubleClick={cut}
    >
      <MarkArt mark={mark} icon={icon} pool={art} />
    </button>
  )
}

export function ScrubBar({ doc, frame, events, kinds = [], dead = [], rowInk, onScrub, onScrubbingChange, onPickEvent, markPool = 0, deadPool = 0, lanes = NO_LANES, laneKindLists = NO_LANES, deadLanes = NO_LANES, glide }: ScrubBarProps) {
  const barRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const last = doc.frameCount - 1
  const fps = framesPerSecond(doc)
  const width = useBarWidth(barRef)
  const durationMs = frameToMs(Math.max(0, last), doc)

  /** Hands the frame under the pointer on: to a seek, or to a cut. */
  const sendAt = useCallback((clientX: number, send: (frame: number) => void) => {
    const rect = barRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    send(frameAt(clampUnit((clientX - rect.left) / rect.width), doc.frameCount))
  }, [doc.frameCount])

  const endDrag = useCallback(() => {
    if (!dragging.current) return
    dragging.current = false
    onScrubbingChange?.(false)
  }, [onScrubbingChange])

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // Only the main button seeks here: a right-click is the cut (`onContextMenu`).
    if (glide && event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus()
    if (glide && event.shiftKey) { sendAt(event.clientX, onScrub); return }
    dragging.current = true
    onScrubbingChange?.(true)
    sendAt(event.clientX, glide?.seek ?? onScrub)
    // Capture keeps a drag following outside the bar. It throws for a pointer the browser no
    // longer tracks (a synthetic or already-released one): the click has still sought.
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      endDrag()
    }
  }
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragging.current) sendAt(event.clientX, glide?.to ?? onScrub)
  }
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Home') { event.preventDefault(); onScrub(0) }
    else if (event.key === 'End') { event.preventDefault(); onScrub(last) }
  }

  const rowKinds = useMemo(() => laneKinds(kinds, events), [kinds, events])
  const rows = useMemo(() => laneRows(rowKinds, events, { fps, frameCount: doc.frameCount }, width), [rowKinds, events, fps, doc.frameCount, width])
  const ticks = useMemo(() => rulerTicks(durationMs), [durationMs])
  const height = laneHeight(Math.max(1, rows.length))
  const rowPx = height / Math.max(1, rows.length)
  const icon = laneArtSizes(rowPx)
  // THE MARK POOL: every row's marks in row order, drawn into slots keyed by index. The pool only
  // grows (to `markPool`, or past it when a lane draws more), so a lane switch reuses the nodes.
  const placed = useMemo(
    () => rows.flatMap((row, r) => row.marks.map((mark): Placed => ({ mark, row: r, rows: rows.length, ...(rowInk?.[row.kind] ? { ink: rowInk[row.kind] } : {}) }))),
    [rows, rowInk],
  )
  // Every lane's needs at this width (`lanes`): the pools hold the biggest from the first draw.
  const most = useMemo(
    () => lanePools(lanes, laneKindLists, deadLanes, { fps, frameCount: doc.frameCount }, width),
    [lanes, laneKindLists, deadLanes, fps, doc.frameCount, width],
  )
  const poolHigh = useRef(0)
  poolHigh.current = Math.max(poolHigh.current, markPool, most.marks, placed.length)
  const slots = poolHigh.current
  const artHigh = useRef(1)
  artHigh.current = Math.max(artHigh.current, most.art)
  const art = artHigh.current
  // The rows and the dead stretches are pooled the same way: a lane switch (the free camera's
  // per-team kill rows, another player's deaths) refills the nodes and hides the rest. The rows
  // start with one more than the checked kinds (a followed player's deaths row, or the free
  // camera's second kill row); the stretches with `deadPool`.
  const rowHigh = useRef(0)
  rowHigh.current = Math.max(rowHigh.current, rows.length, kinds.length + 1, most.rows)
  const rowSlots = rowHigh.current
  const deadHigh = useRef(0)
  deadHigh.current = Math.max(deadHigh.current, deadPool, dead.length, most.dead)
  const deadSlots = deadHigh.current
  // The playhead moves when it moves a pixel: about 3 times a second on a ten-minute film, not on each of its 30 frames.
  const fraction = atWholePixel(fractionAtFrame(frame, doc.frameCount), width, window.devicePixelRatio || 1)
  const pct = `${fraction * 100}%`
  const clock = formatClock(frameToMs(frame, doc))
  return (
    <div
      ref={barRef}
      role="slider"
      aria-label="Match time"
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={Math.round(frame)}
      aria-valuetext={clock}
      data-replay-timeline=""
      tabIndex={0}
      title={`Click or drag to seek.${glide ? ' Right-click, double-click or Shift+click to jump straight there.' : ''} Marks: the events the Marks filter checked; [ and ] step through them`}
      className="bc-scrub"
      style={{ '--bc-lane-h': `${height}px`, '--bc-lane-glyph': `${icon.glyph}px` } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      onContextMenu={glide ? (event) => { event.preventDefault(); sendAt(event.clientX, onScrub) } : undefined}
      onDoubleClick={glide ? (event) => sendAt(event.clientX, onScrub) : undefined}
    >
      <div className="bc-tl-ruler" aria-hidden="true">
        {ticks.map((t) => (
          <i key={t.fraction} className={`bc-tl-tick bc-tl-tick-${t.size}`} style={{ left: `${t.fraction * 100}%` }} />
        ))}
        {ticks.filter((t) => t.label).map((t) => (
          <span key={`l${t.fraction}`} className="bc-tl-label" style={{ left: `${t.fraction * 100}%` }}>{t.label}</span>
        ))}
        <div className="bc-scrub-played" style={{ width: pct }} />
      </div>
      <div className="bc-tl-lane">
        {Array.from({ length: rowSlots }, (_, i) => {
          const row = rows[i]
          if (!row) return <div key={i} className="bc-tl-row" style={ART_OFF} />
          // The last row draws no separator (`.bc-tl-row:last-child`, which the pooled nodes after it hide).
          const style = { ...(rowInk?.[row.kind] ? { '--win': rowInk[row.kind] } : {}), ...(i === rows.length - 1 ? { boxShadow: 'none' } : {}) } as CSSProperties
          return <div key={i} className="bc-tl-row" data-kind={row.kind} style={style} />
        })}
        {Array.from({ length: slots }, (_, i) => <Mark key={i} placed={placed[i]} icon={icon} art={art} onScrub={onScrub} onPick={onPickEvent} onCut={glide ? onScrub : undefined} />)}
        {Array.from({ length: deadSlots }, (_, i) => {
          const s = dead[i]
          return <i key={i} className="bc-tl-dead" style={s ? { left: `${s.from * 100}%`, width: `${(s.to - s.from) * 100}%` } : ART_OFF} />
        })}
      </div>
      <div className="bc-scrub-head" style={{ left: pct }} />
      {glide && <GlideMarks glide={glide} pct={pct} at={(f) => fractionAtFrame(f, doc.frameCount)} />}
      <div className="bc-tl-tab" style={{ left: `clamp(40px, ${pct}, calc(100% - 40px))` }} aria-hidden="true">
        <span className="bc-tl-tab-grip" />
        <span>{clock}</span>
        <span className="bc-tl-tab-grip" />
      </div>
    </div>
  )
}
