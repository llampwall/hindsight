// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * PlayerTransport — the lower third of the player: the controls row, then the timeline under it.
 *
 * The controls row is three columns, `1fr auto 1fr`, so the clock sits dead center whatever the
 * sides hold:
 *  - left: view (3D / 2D) and camera mode (the one home of every camera choice); then, hugging
 *    the clock, restart, previous event, play/pause (gold, wider) and next event;
 *  - center: the big clock "/ total";
 *  - right: the speed segments, then sound, a divider, and the icon buttons (scoreboard,
 *    settings, camera script, video render, film export, fullscreen) with hover tooltips.
 * In a narrow bar the clock takes a row of its own (still centered) and the two sides share the
 * row under it.
 *
 * The timeline (`ScrubBar`) is a thick lane for the followed player. At its left, a plate in his
 * team's color (name, team, kills and deaths) opens the follow picker (the teams in columns, plus
 * Free camera); in free camera it reads the match instead. Above the plate, the two angled
 * buttons: "Marks" opens the kinds the lane draws (its rows carry each kind's glyph, so it
 * doubles as the legend, and its search box), and the "Event follow" checkbox: checked, a mark's
 * click puts the orbit camera on its event's object (`useEventFollow`). Beside the plate, a
 * narrow column names each row. While the camera follows an event, a chip over the transport
 * names it ("Following: plasma grenade") with "Back to my view".
 *
 * In a match with exactly two teams, the "Marks | Teams" switch leads the buttons: Marks is the
 * lane above, Teams puts `TeamLanes` (a lane per team, or per player) in its place.
 *
 * There are no seek buttons: Left and Right seek from anywhere through the viewer's shortcuts.
 * It owns no playback state: every control calls back into the viewer. Left and Right are not
 * handled on the slider because those shortcuts already seek on them (handling them here too
 * would seek twice); the slider adds Home and End.
 */
import { useEffect, useMemo, useState, type CSSProperties, type RefObject } from 'react'

import { useFrame, type PlaybackFrameStore } from './playbackFrameStore'
import { inkOn } from '../ui/teamInk'
import { formatClock, frameToMs, trackWindow } from '../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import type { MatchScoreboardRow } from '../lib/api/types'
import type { TeamNamingText } from '../lib/halo/teamLabel'
import { campLabel } from '../lib/replay/replayCamps'
import { buildPlayers, groupByTeam, rosterEntryKey } from '../lib/replay/rosterLogic'
import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import { assistsRecorded, playerCountersOf } from '../features/match-replay/model/replayScoreboardLogic'
import { scoreTimelineOf } from '../lib/replay/scoreTimeline'
import { SPEED_MULTIPLIERS } from '../features/match-replay/settings/useReplaySettings'
import type { SceneView3d } from '../features/match-replay/scene3d/topDownLogic'
import type { CameraMode3d } from '../features/match-replay/scene3d/replayScene3d'
import { SCENE3D_TEXT } from '../features/match-replay/i18n/scene3dText'
import { ReplaySoundControls } from '../features/match-replay/sound/ReplaySoundControls'
import type { ReplaySound } from '../features/match-replay/sound/useReplaySound'
import { displayPlayerName } from '../lib/players/displayName'
import { ScrubBar } from './ScrubBar'
import { TeamLanes } from './TeamLanes'
import { laneTeamsOf } from './teamLanesModel'
import { useTimelineView, type TimelineView } from './useTimelineView'
import { markGlyphClass } from './markStyles'
import { MARK_LEAD_SECONDS, matchCounts, matchEvents, playerEvents, type PlayerEvent, type ScrubMedal } from './scrubMarks'
import { deadSpans, laneKinds, rowBaseKind, type LaneSpan } from './timelineLane'
import type { PlayerMarkKind, TimelineMarks } from './useTimelineMarks'
import { timelineShown, usePageSwitch } from '../features/match-replay/model/pageSwitch'
import {
  CameraScriptIcon,
  ExitFullscreenIcon,
  ExportFilmIcon,
  ExportIcon,
  FullscreenIcon,
  IconButton,
  NextEventIcon,
  PauseIcon,
  PlayIcon,
  PrevEventIcon,
  RestartIcon,
  ScoreboardIcon,
  SettingsIcon,
} from './PlayerTransportIcons'

export interface PlayerTransportProps {
  doc: ReplayDocumentReady
  /** The playback frame, read through `useFrame` (an external store, not a per-render prop):
   *  this bar re-renders only when the frame changes. */
  frameStore: PlaybackFrameStore
  playing: boolean
  speed: number
  /** The followed player: null in free view (the plate then reads the match). */
  viewpoint: string | null
  cameraMode: CameraMode3d
  onSetCameraMode: (mode: CameraMode3d) => void
  /** The events the marks filter checked, drawn as the lane's marks. */
  events: readonly PlayerEvent[]
  /** Seeks to the previous (-1) or next (1) event. */
  onStepEvent: (direction: -1 | 1) => void
  /** A mark's click with its event (seek, then frame it while Event follow is checked;
   *  `useEventFollow.frameEventSpec`). */
  onPickEvent?: (event: PlayerEvent) => void
  /** The marks filter: which kinds the timeline draws (`useTimelineMarks`). */
  timeline?: TimelineMarks
  /** The match's kills (replay axis): the plate's kills and deaths, the lane's dead stretches. */
  kills?: readonly ReplayKill[]
  /** The match's medals (replay axis), the same list the lane's medal marks come from: the
   *  Marks menu's Medals count. */
  medals?: readonly ScrubMedal[]
  /** A player's team color (the app's ally/enemy ink): the plate, the lane's tint, the picker. */
  teamColorOfXuid?: (xuid: string) => string | null
  /** The match sheet: it only names the teams (`campLabel`). */
  sheet?: readonly MatchScoreboardRow[]
  /** The Event follow checkbox: a mark's click frames its event with the orbit camera
   *  (`useEventFollow`, persisted, on by default). */
  eventFollow: boolean
  onSetEventFollow: (on: boolean) => void
  /** What the camera follows since a reach framed it ("plasma grenade"): the chip; null hides it. */
  following?: string | null
  /** The chip's "Back to my view": the camera mode and followed player from before. */
  onBackToMyView?: () => void
  sound: ReplaySound
  onTogglePlay: () => void
  onRestart: () => void
  onSetSpeed: (speed: number) => void
  onSetViewpoint: (xuid: string | null) => void
  view: SceneView3d
  onSetView: (view: SceneView3d) => void
  onScrub: (frame: number) => void
  onToggleScoreboard: () => void
  scoreboardOn: boolean
  onToggleSettings: () => void
  settingsRef: RefObject<HTMLButtonElement | null>
  /** Toggles the camera-script panel; the button is shown only when this is given (the 3D view). */
  onToggleCamera?: () => void
  /** The camera-script panel is open (the button is pressed). */
  cameraOpen?: boolean
  onToggleExport: () => void
  exportDisabled: boolean
  /** The running export's progress (0..100), null when none runs: the button carries it, so
   *  closing the dialog mid-export never loses the way back to its Cancel. */
  exportProgress?: number | null
  /** Saves the open match as a `.film` file (the server's native save dialog); the button is
   *  disabled while it runs and the result is reported to the screen. */
  onExportFilm: () => void
  exportFilmBusy: boolean
  onToggleFullscreen: () => void
  fullscreenActive: boolean
  onScrubbingChange?: (scrubbing: boolean) => void
  /** The transport's own element, for the player's safe insets in fullscreen (`usePlayerChromeInsets`). */
  rootRef?: RefObject<HTMLDivElement | null>
}

const CAMERA_TEXT = SCENE3D_TEXT.en
/** The bar shows the short name; the full one is the accessible name and leads the tooltip. */
const CAMERA_MODES: { mode: CameraMode3d; short: string; name: string; title: string }[] = [
  { mode: 'fp', short: CAMERA_TEXT.cameraFirstShort, name: CAMERA_TEXT.cameraFirst, title: `${CAMERA_TEXT.cameraFirst} (1)` },
  { mode: 'tp', short: CAMERA_TEXT.cameraThirdShort, name: CAMERA_TEXT.cameraThird, title: `${CAMERA_TEXT.cameraThird} (2)` },
  { mode: 'free', short: CAMERA_TEXT.cameraFreeShort, name: CAMERA_TEXT.cameraFree, title: `${CAMERA_TEXT.cameraFree} (3). ${CAMERA_TEXT.cameraFreeHint}` },
  { mode: 'orbit', short: CAMERA_TEXT.cameraOrbitShort, name: CAMERA_TEXT.cameraOrbit, title: `${CAMERA_TEXT.cameraOrbit} (4). ${CAMERA_TEXT.cameraOrbitHint}` },
]

/** Team names as the plate and the picker write them: the bare name (Cobra), else "Team N". */
const TEAM_TEXT: TeamNamingText = {
  teamLabelFmt: (name) => name,
  teamNumberedFmt: (n) => `Team ${n}`,
}

/** The plate's ink when nobody is followed. */
const NEUTRAL_TEAM = '#3a3046'

type CameraGroupProps = Pick<PlayerTransportProps, 'cameraMode' | 'onSetCameraMode' | 'view' | 'onSetView'>

/** The camera group: view (3D / 2D), camera mode. In 2D the mode segment is disabled (kept in
 *  place, so the bar does not jump). */
function CameraGroup({ cameraMode, onSetCameraMode, view, onSetView }: CameraGroupProps) {
  const in2d = view === 'top'
  return (
    <div className="bc-ctl-group bc-camera" role="group" aria-label={CAMERA_TEXT.cameraGroup}>
      <div className="bc-seg" role="group" aria-label="View" title="View (V)">
        <button type="button" className={view === '3d' ? 'on' : ''} aria-pressed={view === '3d'} onClick={() => onSetView('3d')}>3D</button>
        <button type="button" className={in2d ? 'on' : ''} aria-pressed={in2d} onClick={() => onSetView('top')}>2D</button>
      </div>
      <div className="bc-seg" role="group" aria-label="Camera mode">
        {CAMERA_MODES.map(({ mode, short, name, title }) => (
          <button
            key={mode}
            type="button"
            className={mode === cameraMode ? 'on' : ''}
            aria-pressed={mode === cameraMode}
            aria-label={name}
            disabled={in2d}
            title={in2d ? `${name}: camera modes apply to the 3D view` : title}
            onClick={() => onSetCameraMode(mode)}
          >
            {short}
          </button>
        ))}
      </div>
    </div>
  )
}

/** The player's own mark kinds, in menu order. */
const PLAYER_MARK_ROWS: { kind: PlayerMarkKind; label: string }[] = [
  { kind: 'kill', label: 'Kills' },
  { kind: 'death', label: 'Deaths' },
  { kind: 'medal', label: 'Medals' },
]

/** A row's name in the lane's key column (its tooltip). */
function kindLabel(kind: string, timeline?: TimelineMarks): string {
  const own = PLAYER_MARK_ROWS.find((r) => r.kind === kind)
  if (own) return own.label
  return timeline?.groups.find((g) => g.kind === kind)?.label ?? kind
}

/** A search's match count, as the popover's header reads it: "No matches", "1 match", "12 matches". */
function matchCountLabel(count: number): string {
  if (count === 0) return 'No matches'
  return `${count} match${count === 1 ? '' : 'es'}`
}

/** The marks filter's menu: the search, then the player's and the match's kinds (with their
 *  glyphs, the legend, and their counts where known). The search box keeps Escape (it blurs
 *  instead, see `onKeyDown`) and every other key from the viewer's shortcuts, being a plain
 *  `<input>` (`isEditableTarget`). */
export function MarksPopup({ timeline, style, playerCounts, freeCamera }: {
  timeline: TimelineMarks
  style?: CSSProperties
  /** Nobody followed: the lane has no deaths row, so the menu offers none. */
  freeCamera?: boolean
  /** The followed player's own counts, by kind, where the bar knows them. */
  playerCounts?: Partial<Record<PlayerMarkKind, number>>
}) {
  return (
        <div className="bc-marks-pop" style={style} data-tl-menu="">
          <div className="bc-marks-search-row">
            <input
              type="text"
              className="bc-marks-search"
              value={timeline.searchQuery}
              onChange={(event) => timeline.setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') event.currentTarget.blur()
              }}
              placeholder="Search events (s7, headshot, lucid kill...)"
              aria-label="Search events"
            />
            {timeline.searchActive && <span className="bc-marks-search-count">{matchCountLabel(timeline.events.length)}</span>}
          </div>
          {timeline.searchActive && (
            <div className="bc-marks-foot bc-marks-search-note">Showing search matches; clear the box for the kinds below.</div>
          )}
          <div className={timeline.searchActive ? 'bc-marks-inert' : undefined}>
            <div className="bc-marks-sec">Player</div>
            {PLAYER_MARK_ROWS.filter((r) => !freeCamera || r.kind !== 'death').map(({ kind, label }) => (
              <label key={kind} className="bc-marks-row">
                <input type="checkbox" checked={timeline.playerOn[kind]} onChange={() => timeline.togglePlayer(kind)} />
                <i className={`bc-mark-glyph ${markGlyphClass(kind)}`} />
                <span>{label}</span>
                {playerCounts?.[kind] != null && <span className="bc-marks-count">{playerCounts[kind]}</span>}
              </label>
            ))}
            {timeline.groups.length > 0 && <div className="bc-marks-sec">Match</div>}
            {timeline.groups.map((g) => {
              const on = timeline.ledgerOn(g.kind)
              const hasTypes = g.choices.length > 1
              return (
                <div key={g.kind} className="bc-marks-item">
                  <label className="bc-marks-row">
                    <input type="checkbox" checked={on} onChange={() => timeline.toggleLedger(g.kind)} />
                    <i className={`bc-mark-glyph ${markGlyphClass(g.kind)}`} />
                    <span>{g.label}</span>
                    <span className="bc-marks-count">{g.choices[0].count}</span>
                  </label>
                  {on && hasTypes && (
                    <select
                      className="bc-marks-type"
                      value={timeline.ledgerType(g.kind)}
                      onChange={(event) => timeline.setLedgerType(g.kind, event.target.value)}
                      aria-label={`${g.label}: type`}
                      title="Narrow to one type"
                    >
                      <option value="">All</option>
                      {g.choices.slice(1).map((c) => (
                        <option key={c.key} value={c.type ?? ''}>{c.label}</option>
                      ))}
                    </select>
                  )}
                </div>
              )
            })}
          </div>
          <div className="bc-marks-foot">Marks jump to {MARK_LEAD_SECONDS} s before their event</div>
        </div>
  )
}

interface PickerTeam {
  key: string
  /** The film's team id; absent on the group of players the film files under no team. */
  teamId?: number
  name: string
  color: string
  players: { key: string; name: string }[]
}

/** The follow picker: Free camera, then the teams side by side, each player a button. */
function PovPicker({ teams, viewpoint, onPick }: { teams: PickerTeam[]; viewpoint: string | null; onPick: (xuid: string | null) => void }) {
  return (
    <div className="bc-tl-pop bc-pov-pop" data-tl-menu="" role="group" aria-label="Follow a player">
      <button type="button" className="bc-pov-item bc-pov-free" aria-pressed={viewpoint === null} onClick={() => onPick(null)}>Free camera</button>
      <div className="bc-pov-teams" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(teams.length, 1), 4)}, minmax(0, 1fr))` }}>
        {teams.map((team) => (
          <div key={team.key} className="bc-pov-team" style={{ '--bc-team': team.color, '--bc-team-ink': inkOn(team.color) } as CSSProperties}>
            <div className="bc-pov-team-name">{team.name}</div>
            {team.players.map((p) => (
              <button key={p.key} type="button" className="bc-pov-item" aria-pressed={p.key === viewpoint} onClick={() => onPick(p.key)}>
                {p.name}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

const TIMELINE_VIEWS: { view: TimelineView; label: string; title: string }[] = [
  { view: 'marks', label: 'Marks', title: 'One lane: the followed player, or the whole match' },
  { view: 'teams', label: 'Teams', title: 'A lane per team; expand one for a lane per player' },
]

/** The timeline's two views, "Marks | Teams". */
function TimelineViewSwitch({ view, onSet }: { view: TimelineView; onSet: (view: TimelineView) => void }) {
  return (
    <div className="bc-tl-views" role="group" aria-label="Timeline view">
      {TIMELINE_VIEWS.map((v) => (
        <button key={v.view} type="button" aria-label={`${v.label} timeline`} aria-pressed={v.view === view} title={v.title} onClick={() => onSet(v.view)}>{v.label}</button>
      ))}
    </div>
  )
}

const NO_KILLS: readonly ReplayKill[] = []

type Menu = 'marks' | 'pov' | null

/** One menu open at a time; it closes on a click outside every menu part and on Escape. */
function useMenu(): [Menu, (m: Menu) => void] {
  const [menu, setMenu] = useState<Menu>(null)
  useEffect(() => {
    if (!menu) return
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target?.closest?.('[data-tl-menu]')) setMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])
  return [menu, setMenu]
}

export function PlayerTransport(props: PlayerTransportProps) {
  const { doc, playing, speed, sound, viewpoint, timeline, kills, medals, teamColorOfXuid, sheet } = props
  const frame = useFrame(props.frameStore)
  const clock = formatClock(frameToMs(frame, doc))
  const total = formatClock(frameToMs(doc.frameCount - 1, doc))
  const exporting = props.exportProgress != null
  const exportPct = Math.round(props.exportProgress ?? 0)
  const renderLabel = exporting ? `Rendering ${exportPct}%` : 'Render video'
  const noEvents = props.events.length === 0
  const fullscreenLabel = props.fullscreenActive ? 'Exit fullscreen' : 'Fullscreen'
  const [menu, setMenu] = useMenu()
  const toggleMenu = (m: Exclude<Menu, null>) => setMenu(menu === m ? null : m)

  // The players by team (the film decides, the sheet names), for the plate and the picker.
  const players = useMemo(() => buildPlayers(doc, [...(sheet ?? [])]), [doc, sheet])
  const teams = useMemo<PickerTeam[]>(() => {
    const groups = groupByTeam(players)
    const nameOf = (key: string) => {
      const entry = doc.roster.find((r) => rosterEntryKey(r) === key)
      return entry ? displayPlayerName(entry.name, entry.xuid) : displayPlayerName(players.find((p) => p.xuid === key)?.filmName, key)
    }
    const out: PickerTeam[] = groups.map((g) => ({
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

  const followedTeam = viewpoint ? teams.find((t) => t.players.some((p) => p.key === viewpoint)) : undefined
  const followedName = viewpoint ? followedTeam?.players.find((p) => p.key === viewpoint)?.name ?? viewpoint : null
  const teamColor = viewpoint ? (teamColorOfXuid?.(viewpoint) || followedTeam?.color || NEUTRAL_TEAM) : NEUTRAL_TEAM

  // The followed player's kills and deaths (the plate), and for the Marks menu his medals, each
  // counted as `playerEvents` builds the lane's marks; and his dead stretches (death to next life).
  const counts = useMemo(() => {
    if (!viewpoint || !kills) return null
    let k = 0
    let d = 0
    for (const kill of kills) {
      if (kill.victimXuid === viewpoint) d++
      else if (kill.xuid === viewpoint) k++
    }
    return { kill: k, death: d }
  }, [kills, viewpoint])
  // The plate's K / D / A, as Halo writes it, AT THE PLAYHEAD: the film's counters for him read
  // by the scoreboard's own rule (`playerCountersOf`, assists only when the film records any,
  // `assistsRecorded`), so the plate and the scoreboard always agree; when the film publishes no
  // counters for him, the kill feed's kills and deaths up to the playhead with no assists. The
  // plate re-renders with the clock (`useFrame`), so this is one series lookup per frame.
  const scoreTimeline = useMemo(() => scoreTimelineOf(doc), [doc])
  const hasAssists = useMemo(() => assistsRecorded(scoreTimeline), [scoreTimeline])
  const followedPlayer = useMemo(() => (viewpoint ? players.find((p) => p.xuid === viewpoint) : undefined), [players, viewpoint])
  const kda = useMemo(() => {
    if (!viewpoint) return null
    const live = playerCountersOf(scoreTimeline, followedPlayer ?? { xuid: viewpoint }, frame)
    if (live) return hasAssists ? `${live.kills} / ${live.deaths} / ${live.assists}` : `${live.kills} / ${live.deaths}`
    if (!kills) return null
    const nowMs = frameToMs(frame, doc)
    let k = 0
    let d = 0
    for (const kill of kills) {
      if (kill.replayMs > nowMs) continue
      if (kill.victimXuid === viewpoint) d++
      else if (kill.xuid === viewpoint) k++
    }
    return `${k} / ${d}`
  }, [viewpoint, scoreTimeline, followedPlayer, frame, hasAssists, kills, doc])
  const menuCounts = useMemo(() => {
    if (!viewpoint) return kills ? matchCounts(kills, medals ?? []) : undefined
    const medal = medals ? medals.filter((m) => m.xuid === viewpoint).length : undefined
    return { ...(counts ?? {}), ...(medal != null ? { medal } : {}) }
  }, [counts, kills, medals, viewpoint])
  const dead = useMemo(() => {
    if (!viewpoint || !kills) return []
    const player = players.find((p) => p.xuid === viewpoint)
    const starts = (player?.lives ?? []).map((life) => frameToMs(trackWindow(life).start, doc))
    const deaths = kills.filter((k) => k.victimXuid === viewpoint).map((k) => k.replayMs)
    return deadSpans(deaths, starts, frameToMs(Math.max(0, doc.frameCount - 1), doc))
  }, [viewpoint, kills, players, doc])

  // Free camera in a two-sided match splits the kills into one row per team (the first team's on
  // top), each row's reticles in its team's color; it has no deaths row (every death is a kill).
  const sides = useMemo(() => (viewpoint ? [] : teams.filter((t) => t.key !== 'rest')), [teams, viewpoint])
  const split = sides.length === 2
  const laneEvents = useMemo(() => {
    if (!split) return props.events
    const teamOf = new Map(sides.flatMap((t) => t.players.map((p) => [p.key, t.key] as const)))
    return props.events.map((e) => {
      const team = e.kind === 'kill' && e.actor ? teamOf.get(e.actor) : undefined
      return team ? { ...e, row: `kill:${team}` } : e
    })
  }, [split, sides, props.events])
  const rowInk = useMemo(
    () => (split ? Object.fromEntries(sides.map((t) => [`kill:${t.key}`, t.color])) : undefined),
    [split, sides],
  )
  // The lane's rows: the kinds the marks filter has on (kills, deaths, medals: the followed
  // player's, or the whole match's in free camera).
  const enabledKinds = useMemo(() => {
    if (!timeline || timeline.searchActive) return []
    const own = PLAYER_MARK_ROWS
      .filter((r) => timeline.playerOn[r.kind] && (viewpoint || r.kind !== 'death'))
      .flatMap((r) => (r.kind === 'kill' && split ? sides.map((t) => `kill:${t.key}`) : [r.kind as string]))
    return [...own, ...timeline.groups.filter((g) => timeline.ledgerOn(g.kind)).map((g) => g.kind)]
  }, [timeline, viewpoint, split, sides])
  const rowKinds = useMemo(() => laneKinds(enabledKinds, laneEvents), [enabledKinds, laneEvents])
  // The marks any lane can draw at most, whoever is followed: every kill (a player's kills and
  // deaths are kills of the match), every medal and every checked ledger kind's events. The bar
  // keeps that many mark nodes from its first draw (`ScrubBar` markPool), so switching who is
  // followed, or the free camera, paints no new mark.
  const ledger = timeline?.ledger
  const ledgerOn = timeline?.ledgerOn
  const markPool = useMemo(() => {
    let n = (kills?.length ?? 0) + (medals?.length ?? 0)
    if (ledger && ledgerOn) for (const e of ledger) if (ledgerOn(e.kind)) n++
    return n
  }, [kills, medals, ledger, ledgerOn])
  // The dead stretches any player's lane draws at most: one per death of the player who died most.
  const deadPool = useMemo(() => {
    const deaths = new Map<string, number>()
    let most = 0
    for (const k of kills ?? []) {
      if (!k.victimXuid) continue
      const n = (deaths.get(k.victimXuid) ?? 0) + 1
      deaths.set(k.victimXuid, n)
      if (n > most) most = n
    }
    return most + 1
  }, [kills])
  // EVERY LANE the viewer can switch to, as the bar would draw it: the whole match's (free camera)
  // and each player's, each with the checked ledger kinds' events (the same in every lane), and each
  // player's dead stretches. The bar sizes its pools (mark slots, their art children, rows, dead
  // stretches) from the most any of them draws at its width (`ScrubBar` lanes), so the first switch
  // to the biggest lane paints no node either: counts alone left a slot's art and the lane's rows to
  // grow at the first follow that drew more than any lane before.
  const playerOn = timeline?.playerOn
  const searching = timeline?.searchActive ?? false
  const lanes = useMemo((): readonly (readonly PlayerEvent[])[] => {
    if (searching || !kills) return []
    const shared = props.events.filter((e) => e.ledgerKind)
    // With no marks filter (no timeline), the lane draws the events it is given: every kind.
    const on = (e: PlayerEvent) => (playerOn ? playerOn[e.kind as PlayerMarkKind] ?? false : true)
    const noName = () => ''
    const teamOf = new Map(teams.filter((t) => t.key !== 'rest').flatMap((t) => t.players.map((p) => [p.key, t.key] as const)))
    const twoSides = teams.filter((t) => t.key !== 'rest').length === 2
    const free = matchEvents(kills, medals ?? [], noName).filter(on).map((e) => {
      const team = twoSides && e.kind === 'kill' && e.actor ? teamOf.get(e.actor) : undefined
      return team ? { ...e, row: `kill:${team}` } : e
    })
    const sorted = (own: PlayerEvent[]) => [...own, ...shared].sort((a, b) => a.ms - b.ms)
    return [sorted(free), ...players.map((p) => sorted(playerEvents(p.xuid, kills, medals ?? [], noName).filter(on)))]
  }, [searching, kills, medals, props.events, playerOn, teams, players])
  const laneKindLists = useMemo((): readonly (readonly string[])[] => {
    if (!timeline || searching) return []
    const extra = timeline.groups.filter((g) => timeline.ledgerOn(g.kind)).map((g) => g.kind)
    const sideKinds = teams.filter((t) => t.key !== 'rest')
    const rowsOf = (followed: boolean) => [
      ...PLAYER_MARK_ROWS
        .filter((r) => timeline.playerOn[r.kind] && (followed || r.kind !== 'death'))
        .flatMap((r) => (r.kind === 'kill' && !followed && sideKinds.length === 2 ? sideKinds.map((t) => `kill:${t.key}`) : [r.kind as string])),
      ...extra,
    ]
    return [rowsOf(false), ...players.map(() => rowsOf(true))]
  }, [timeline, searching, teams, players])
  const deadLanes = useMemo((): readonly (readonly LaneSpan[])[] => {
    if (!kills) return []
    const end = frameToMs(Math.max(0, doc.frameCount - 1), doc)
    return players.map((p) => deadSpans(
      kills.filter((k) => k.victimXuid === p.xuid).map((k) => k.replayMs),
      (p.lives ?? []).map((life) => frameToMs(trackWindow(life).start, doc)),
      end,
    ))
  }, [kills, players, doc])
  const rowLabel = (kind: string) => {
    const team = kind.startsWith('kill:') ? sides.find((t) => `kill:${t.key}` === kind) : undefined
    return team ? `Kills: ${team.name}` : kindLabel(kind, timeline)
  }
  const marksOn = timeline ? (timeline.searchActive ? 'Search' : String(enabledKinds.length)) : ''
  const canFollow = props.view === '3d'
  // The timeline row's visibility (`model/pageSwitch`, the tools' `timeline` layer): hidden by
  // visibility, so the bar keeps its height and the 3D view its size.
  const tlShown = usePageSwitch(timelineShown)
  // The Teams view, offered only when the match has exactly two teams.
  const laneTeams = useMemo(() => laneTeamsOf(teams.flatMap((t) => (t.teamId === undefined ? [] : [{ ...t, teamId: t.teamId }]))), [teams])
  const [timelineView, setTimelineView] = useTimelineView()
  const teamLanes = timelineView === 'teams' ? laneTeams : null

  return (
    <div ref={props.rootRef} className="bc-player-transport">
      {props.following && (
        <div className="bc-follow-chip" role="status">
          <span className="bc-follow-chip-what">Following: <b>{props.following}</b></span>
          {props.onBackToMyView && (
            <button type="button" className="bc-follow-chip-back" onClick={props.onBackToMyView}>Back to my view</button>
          )}
        </div>
      )}
      <div className="bc-ctl">
        <div className="bc-ctl-side bc-ctl-left">
          <CameraGroup
            cameraMode={props.cameraMode}
            onSetCameraMode={props.onSetCameraMode}
            view={props.view}
            onSetView={props.onSetView}
          />
          <div className="bc-ctl-group bc-ctl-play" role="group" aria-label="Playback">
            <IconButton label="Restart" tip="Restart (R)" className="bc-box" onClick={props.onRestart}><RestartIcon /></IconButton>
            <IconButton label="Previous event" tip="Previous event ([)" className="bc-box" disabled={noEvents} onClick={() => props.onStepEvent(-1)}>
              <PrevEventIcon />
            </IconButton>
            <IconButton label={playing ? 'Pause' : 'Play'} tip={`${playing ? 'Pause' : 'Play'} (Space)`} className="bc-play" onClick={props.onTogglePlay}>
              {playing ? <PauseIcon /> : <PlayIcon />}
            </IconButton>
            <IconButton label="Next event" tip="Next event (])" className="bc-box" disabled={noEvents} onClick={() => props.onStepEvent(1)}>
              <NextEventIcon />
            </IconButton>
          </div>
        </div>
        <span className="bc-time">
          <b>{clock}</b> <i>/</i> <span>{total}</span>
        </span>
        <div className="bc-ctl-side bc-ctl-right">
          <div className="bc-seg bc-speed" role="group" aria-label="Speed">
            {SPEED_MULTIPLIERS.map((value) => (
              <button key={value} type="button" className={value === speed ? 'on' : ''} aria-pressed={value === speed} onClick={() => props.onSetSpeed(value)}>
                {value}×
              </button>
            ))}
          </div>
          <div className="bc-ctl-group bc-ctl-tools">
            <span className="bc-sound"><ReplaySoundControls sound={sound} locale="en" /></span>
            <span className="bc-ctl-divider" aria-hidden="true" />
            <IconButton label="Scoreboard" tip="Scoreboard (hold Tab)" pressed={props.scoreboardOn} onClick={props.onToggleScoreboard}>
              <ScoreboardIcon />
            </IconButton>
            <IconButton label="Settings" tip="Settings" buttonRef={props.settingsRef} onClick={props.onToggleSettings}>
              <SettingsIcon />
            </IconButton>
            {props.onToggleCamera && (
              <IconButton label="Camera script" tip="Camera script" pressed={props.cameraOpen} onClick={props.onToggleCamera}>
                <CameraScriptIcon />
              </IconButton>
            )}
            <IconButton
              label={renderLabel}
              tip={renderLabel}
              className={exporting ? 'bc-exporting' : undefined}
              style={exporting ? ({ '--bc-progress-ratio': exportPct / 100 } as CSSProperties) : undefined}
              disabled={props.exportDisabled && !exporting}
              onClick={props.onToggleExport}
            >
              <ExportIcon />
            </IconButton>
            <IconButton
              label="Export film"
              tip="Save this match as a .film file you can share"
              tipEnd
              disabled={props.exportFilmBusy}
              onClick={props.onExportFilm}
            >
              <ExportFilmIcon />
            </IconButton>
            <IconButton label={fullscreenLabel} tip={`${fullscreenLabel} (F)`} tipEnd onClick={props.onToggleFullscreen}>
              {props.fullscreenActive ? <ExitFullscreenIcon /> : <FullscreenIcon />}
            </IconButton>
          </div>
        </div>
      </div>

      <div className={`bc-tl${laneTeams ? ' bc-tl-switched' : ''}`} style={{ '--bc-team': teamColor, '--bc-team-ink': inkOn(teamColor), ...(tlShown ? {} : { visibility: 'hidden' }) } as CSSProperties}>
        <div className="bc-tl-tools" role="group" aria-label="Timeline marks">
          {laneTeams && <TimelineViewSwitch view={timelineView} onSet={(v) => { setMenu(null); setTimelineView(v) }} />}
          {timeline && !teamLanes && (
            <>
              <button type="button" className="bc-ol" data-tl-menu="" aria-label="Marks" aria-expanded={menu === 'marks'}
                title="Marks: which events the timeline shows; the glyphs are the legend" onClick={() => toggleMenu('marks')}>
                Marks<span className="bc-ol-val">{marksOn}</span>
              </button>
              <label className={`bc-ol bc-ol-check${canFollow ? '' : ' bc-ol-off'}`}
                title={canFollow
                  ? 'Event follow: clicking a mark puts the orbit camera on its event (a grenade from the throw to the blast, a kill\'s victim). [ and ] only seek'
                  : 'Event follow: camera modes apply to the 3D view'}>
                <input type="checkbox" checked={props.eventFollow} disabled={!canFollow}
                  onChange={(e) => props.onSetEventFollow(e.currentTarget.checked)} />
                Event follow
              </label>
            </>
          )}
        </div>
        {teamLanes ? (
          <TeamLanes doc={doc} frameStore={props.frameStore} teams={teamLanes} kills={kills ?? NO_KILLS} followed={viewpoint}
            onFollow={props.onSetViewpoint} onScrub={props.onScrub} onScrubbingChange={props.onScrubbingChange} />
        ) : (<>
        <button type="button" className="bc-tl-plate" data-tl-menu="" aria-label={viewpoint ? `Followed player: ${followedName}` : 'Followed player: free camera'}
          aria-expanded={menu === 'pov'} title="Follow a player" onClick={() => toggleMenu('pov')}>
          <span className="bc-tl-plate-top">
            <span className="bc-tl-plate-name">{viewpoint ? followedName : 'Free camera'}</span>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2"><path d="M4 8l8 8 8-8" /></svg>
          </span>
          <span className="bc-tl-plate-foot">
            <span className="bc-tl-plate-team">{viewpoint ? (followedTeam?.name ?? '') : 'Whole match'}</span>
            {kda && <span className="bc-tl-plate-kd" title="Kills / Deaths / Assists">{kda}</span>}
          </span>
        </button>
        <div className="bc-tl-keys" aria-hidden="true">
          {rowKinds.map((kind) => (
            <span key={kind} title={rowLabel(kind)} style={rowInk?.[kind] ? { '--win': rowInk[kind] } as CSSProperties : undefined}>
              <i className={`bc-mark-glyph ${markGlyphClass(rowBaseKind(kind))}`} />
            </span>
          ))}
        </div>
        <ScrubBar
          doc={doc}
          frame={frame}
          events={laneEvents}
          rowInk={rowInk}
          kinds={enabledKinds}
          dead={dead}
          markPool={markPool}
          deadPool={deadPool}
          lanes={lanes}
          laneKindLists={laneKindLists}
          deadLanes={deadLanes}
          onScrub={props.onScrub}
          onScrubbingChange={props.onScrubbingChange}
          onPickEvent={props.onPickEvent}
        />
        </>)}
        {menu === 'marks' && timeline && <MarksPopup timeline={timeline} playerCounts={menuCounts} freeCamera={!viewpoint} />}
        {menu === 'pov' && (
          <PovPicker teams={teams} viewpoint={viewpoint} onPick={(key) => { props.onSetViewpoint(key); setMenu(null) }} />
        )}
      </div>
    </div>
  )
}
