// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * preGameModel — the pure logic of the pre-game screen (brief 125): the progress-line step
 * from the document and map-build states, the two rosters against each other, the build
 * line (what the map build says right now, and which action it offers), and the countdown
 * sequence (3, 2, 1 with skip). The screen renders it; nothing in here touches the network,
 * storage or the DOM, so it is tested with plain calls and fake timers only where a timer
 * is involved (the countdown hook).
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { REPLAY_TEXT, type ReplayLocale } from '../features/match-replay/i18n/i18n'
import type { LoadPhase3d, LoadState } from '../features/match-replay/model/loading3d_logic'
import type { TextureQuality } from '../features/match-replay/settings/useTextureQuality'
import { formatClock } from '../lib/replay/replayLogic'
import { displayPlayerName } from '../lib/players/displayName'

/** A player as the summary carries it: a name and the team that owns the slot. */
export interface PreGamePlayer {
  name: string
  xuid?: string
  teamId: number
}

/** The step the pre-game progress line shows for the document state. */
export function preGameStepOfDocument(step: 'document' | 'mesh'): string {
  return step === 'document' ? 'Loading the replay' : 'Checking the map'
}

/** `splitRosters`' result for a team match: the two sides against each other. */
export interface TeamRosterSplit {
  freeForAll: false
  own: string
  other: string
  ally: string[]
  enemy: string[]
}

/** `splitRosters`' result for a free-for-all match: one roster, no sides. */
export interface FfaRosterSplit {
  freeForAll: true
  players: string[]
}

export type RosterSplit = TeamRosterSplit | FfaRosterSplit

/**
 * The two rosters against each other, or one free-for-all roster. Teams are grouped in
 * ascending `teamId` order (the mockup's `teams`). When `gamertag` signs for one of the
 * teams, that team goes first and the sides read "Your team" / "Opponents"; otherwise
 * "Team 1" / "Team 2". A match with no players has no versus block at all (the screen
 * leaves it out).
 *
 * Free-for-all is decided from what the replay document's own team structure declares, never
 * from names or player count: either every player shares the film's "no team" sentinel
 * (`teamId === -1`, the same value `matchSelectModel.rostersOf` calls "campless"), or the
 * match has more than two teams and every one of them holds exactly one player (an FFA
 * slotted as one-player "teams"). A real one-team film (a team match with no opponents on
 * record) has a single team whose id is not the no-team sentinel, so it still reads "Your
 * team" / "Team 1", not "Players".
 */
export function splitRosters(players: PreGamePlayer[] | null, gamertag: string | null): RosterSplit | null {
  if (!players || players.length === 0) return null
  const teamIds = [...new Set(players.map((p) => p.teamId))].sort((a, b) => a - b)
  const sides = teamIds.map((id) => players.filter((p) => p.teamId === id))
  const allNoTeam = teamIds.length === 1 && teamIds[0] === -1
  const allSingles = teamIds.length > 2 && sides.every((side) => side.length === 1)
  if (allNoTeam || allSingles) {
    return { freeForAll: true, players: players.map((p) => displayPlayerName(p.name, p.xuid)) }
  }
  const named = sides.map((side) => side.map((p) => displayPlayerName(p.name, p.xuid)))
  const me = (gamertag ?? '').replace(/\s+/g, '').toLowerCase()
  const ownIndex = me
    ? named.findIndex((side) => side.some((n) => n.replace(/\s+/g, '').toLowerCase() === me))
    : -1
  const own = ownIndex >= 0 ? 'Your team' : 'Team 1'
  const other = ownIndex >= 0 ? 'Opponents' : 'Team 2'
  const ally = ownIndex >= 0 ? named[ownIndex] : (named[0] ?? [])
  const enemy = (ownIndex >= 0 ? named.filter((_, i) => i !== ownIndex) : named.slice(1)).flat()
  return { freeForAll: false, own, other, ally, enemy }
}

/** The one build line: the status text (the hook's own words, restyled), the real fraction
 *  the bar fills with (null while the server has not reported any, so the bar sweeps), and
 *  the action the state offers, if any. `checking` offers nothing yet (the state route
 *  still answers). While a build reports progress, the text names its stage with the
 *  percentage and an estimated time left once the progress is past 5% (from the elapsed
 *  time over the progress). */
export function buildLineOf(
  phase: { phase: string; queuePosition?: number; elapsedMs?: number; error?: string; progress?: number; stage?: string },
  cancelling: boolean,
  locale: ReplayLocale = 'en',
): { text: string; action: 'build' | 'retry' | 'cancel' | null; actionLabel: string | null; fraction: number | null } {
  switch (phase.phase) {
    case 'checking':
      return { text: 'Checking build status…', action: null, actionLabel: null, fraction: null }
    case 'absent':
      return { text: 'Map not built yet · a first build takes minutes', action: 'build', actionLabel: 'Build map', fraction: null }
    case 'outdated':
      return { text: 'Built by an older version · update for the new textures', action: 'build', actionLabel: 'Update map', fraction: null }
    case 'queued':
      return {
        text: typeof phase.queuePosition === 'number' ? `Queued (position ${phase.queuePosition})…` : 'Queued…',
        action: null,
        actionLabel: null,
        fraction: null,
      }
    case 'building':
      return buildLineBuilding(phase, cancelling, locale)
    case 'ready':
      return { text: 'Map built, loading…', action: null, actionLabel: null, fraction: null }
    case 'failed':
      return { text: buildFailureText(phase.error), action: 'retry', actionLabel: 'Retry', fraction: null }
    case 'cancelled':
      return { text: 'Build cancelled.', action: 'build', actionLabel: 'Build map', fraction: null }
    default:
      return { text: 'Checking build status…', action: null, actionLabel: null, fraction: null }
  }
}

/** A failed build in words. The server sends the build's raw error (`internal/meshjobs/runner.go`);
 *  the ones a player can do something about are named, the rest pass through. */
export function buildFailureText(error: string | undefined): string {
  if (!error) return 'Build failed'
  if (/disk full/.test(error)) return 'Disk full: free some space, then Retry'
  if (/game install/.test(error)) return 'Halo Infinite not found: install it, then Retry'
  if (/himodule: |module not installed/.test(error)) return 'Game files missing or damaged: verify Halo Infinite, then Retry'
  return `Build failed: ${error}`
}

// buildLineBuilding is the `building` arm of buildLineOf: the elapsed count while the server
// has not reported a fraction yet (the bar sweeps), the stage with its percentage once it has
// (the bar fills), and the estimated time left once the progress is past 5%.
function buildLineBuilding(
  phase: { phase: string; elapsedMs?: number; progress?: number; stage?: string },
  cancelling: boolean,
  locale: ReplayLocale,
): { text: string; action: 'build' | 'retry' | 'cancel' | null; actionLabel: string | null; fraction: number | null } {
  const fraction = typeof phase.progress === 'number' && phase.progress > 0 ? phase.progress : null
  if (fraction === null) {
    return {
      text: typeof phase.elapsedMs === 'number' ? `Building… ${Math.round(phase.elapsedMs / 1000)}s elapsed` : 'Building…',
      action: 'cancel',
      actionLabel: cancelling ? 'Cancelling…' : 'Cancel',
      fraction: null,
    }
  }
  const t = REPLAY_TEXT[locale]
  const stage = phase.stage && phase.stage in t.buildStage ? t.buildStage[phase.stage as keyof typeof t.buildStage] : 'Building'
  let text = t.buildProgressFmt(stage, Math.round(fraction * 100))
  if (fraction > 0.05 && typeof phase.elapsedMs === 'number') {
    const remainingMs = (phase.elapsedMs * (1 - fraction)) / fraction
    text += ` · ${t.buildEtaFmt(formatClock(remainingMs))}`
  }
  return { text, action: 'cancel', actionLabel: cancelling ? 'Cancelling…' : 'Cancel', fraction }
}

/**
 * The rough cost of building a map at each texture quality, shown on the pre-game's quality
 * choice so the pick is informed. The server exposes no size for a map before it is built (the
 * state route's `bytes` exists only once a file does), so these are measured constants, stated
 * as approximate: Streets, the largest map, built on 2026-11-15 took about 2 minutes and up to
 * about 850 MB at Standard, and about 8 minutes and up to about 1.6 GB at High. Smaller maps
 * cost less, which is why the text says "up to".
 */
export const QUALITY_BUILD_COST: Record<TextureQuality, { name: string; time: string; size: string }> = {
  standard: { name: 'Standard', time: 'about 2 min', size: 'up to about 850 MB on disk' },
  high: { name: 'High', time: 'about 8 min', size: 'up to about 1.6 GB on disk' },
}

/**
 * What High costs in video memory, said where the quality is picked. Measured from the GPU
 * process's dedicated memory on Live Fire at defaults (0.2.1-rc.9, 2026-12-08): High 5.7 to
 * 5.8 GB, Standard 4.8 GB, so an 8 GB card has room at Standard and is tight at High.
 */
export const HIGH_VIDEO_MEMORY_NOTE = 'High uses about 6 GB of video memory; on an 8 GB card, pick Standard.'

/** The same line for a card whose memory is known: 8 GB or less is named, with what to pick. */
export function videoMemoryNote(videoMemoryGB: number | null | undefined): string {
  if (videoMemoryGB == null || videoMemoryGB < 1 || videoMemoryGB > 8.5) return HIGH_VIDEO_MEMORY_NOTE
  return `This PC has ${Math.round(videoMemoryGB)} GB of video memory: pick Standard (High uses about 6 GB)`
}

/** Whether the pre-game offers the texture-quality choice before a build: only when the map
 *  is not built at the current quality and nothing is building (a first build, or a build the
 *  user cancelled). An outdated map is an update of a file already built at this quality, a
 *  failed build offers its retry, and an in-flight build shows its progress. */
export function offersQualityChoice(phase: { phase: string }): boolean {
  return phase.phase === 'absent' || phase.phase === 'cancelled'
}

/** The countdown steps, one per second (the mockup's 3, 2, 1). */
export const COUNTDOWN_STEPS = [3, 2, 1] as const

/**
 * usePreGameCountdown — the 3, 2, 1 before the replay starts, one number per second,
 * skipping straight to done on any key press or a click, and calling `onDone` exactly once
 * when the last number has been shown for a second, and `onTick(n)` as each number appears
 * (the countdown beep). The effect binds once and reads the latest `onDone` and `onTick`
 * through refs; the unmount and skip both clear the timer, so a page
 * change mid-count never fires the callback.
 */
/** How long after the countdown starts a key or click cannot skip it yet. */
export const COUNTDOWN_SKIP_GUARD_MS = 400

/** How long the full bar stays on screen before the countdown replaces it. */
export const READY_HOLD_MS = 600

const MB = 1024 * 1024

function megabytes(bytes: number): string {
  return String(Math.round(bytes / MB))
}

function counted(label: string, done: number, total: number): string {
  return total > 0 ? `${label} ${Math.min(done, total)} / ${total}` : label
}

/**
 * The share of the pre-game's one bar that the map build takes when the open has to build the
 * map first. ESTIMATE from the first Streets open of 2026-11-29: about 160 s of server build
 * (map and match objects) against about 100 s of scene load.
 */
export const BUILD_SHARE = 0.6

/**
 * overallLoad: the pre-game's one bar over the whole open. Without a map build it is the scene
 * load's own fraction; with one, the build fills the first `BUILD_SHARE` of the bar and the scene
 * load the rest, so the bar never starts over, and the label says up front that there are two
 * steps. `part` is where the open is: building the map, or loading the scene (`between`: the build
 * is done and the scene has not reported yet). A null fraction (an indeterminate step) stays null.
 */
export function overallLoad(
  hadBuild: boolean,
  part: 'build' | 'between' | 'scene',
  fraction: number | null,
  label: string,
): { fraction: number | null; label: string } {
  if (!hadBuild) return { fraction, label }
  if (part === 'build') {
    return { fraction: fraction === null ? null : BUILD_SHARE * fraction, label: `Step 1 of 2 · ${label}` }
  }
  const f = part === 'between' ? 0 : fraction
  return {
    fraction: f === null ? null : BUILD_SHARE + (1 - BUILD_SHARE) * f,
    label: `Step 2 of 2 · ${label}`,
  }
}

/** The step a stalled load sat in, in the words its progress line used. */
const STALLED_STEP: Record<LoadPhase3d, string> = {
  download: 'downloading the map',
  decode: 'decoding textures',
  index: 'preparing geometry',
  'variant-build': 'building the map objects',
  'variant-prepare': 'preparing the map objects',
  assets: 'loading players and weapons',
  warmup: 'compiling shaders',
  'first-frame': 'drawing the first frame',
}

export const NO_3D_TEXT = '3D graphics not available on this PC: update the graphics driver'

let drawable: boolean | undefined

/** Whether this PC can draw 3D at all, tried once on a canvas that is thrown away. Asked only after
 *  a scene failed to load. */
export function canDraw3d(): boolean {
  if (drawable === undefined) {
    try {
      const gl = document.createElement('canvas').getContext('webgl2')
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
      drawable = gl !== null
    } catch {
      drawable = false
    }
  }
  return drawable
}

/** The progress line for the 3D scene's own load: the phase in plain words (with its count when
 *  the phase has one) and the scene's real overall fraction (null when the scene failed, so no
 *  bar claims progress). */
export function sceneStepOf(load: LoadState, can3d: () => boolean = canDraw3d): { label: string; fraction: number | null } {
  if (load.kind === 'ready') return { label: 'Ready', fraction: 1 }
  if (load.kind === 'error') {
    if (load.stalled) {
      return {
        label: `Loading stopped (${STALLED_STEP[load.stalled]}). Press Ctrl+R to try again; the log has the details.`,
        fraction: null,
      }
    }
    return { label: can3d() ? 'The map could not be loaded' : NO_3D_TEXT, fraction: null }
  }
  const { fraction, done, total } = load
  switch (load.phase) {
    case 'download':
      return {
        label: total > 0 ? `Downloading the map ${megabytes(done)} / ${megabytes(total)} MB` : `Downloading the map ${megabytes(done)} MB`,
        fraction,
      }
    case 'decode': return { label: counted('Decoding textures', done, total), fraction }
    case 'index': return { label: counted('Preparing geometry', done, total), fraction }
    case 'variant-build': return { label: 'Building the map objects', fraction }
    case 'variant-prepare':
      return { label: load.compiling ? 'Compiling the map objects’ shaders' : counted('Preparing the map objects', done, total), fraction }
    case 'assets': return { label: counted('Loading players and weapons', done, total), fraction }
    // The warm-up counts materials whose shader is ready (compileReady3d: pending materials plus
    // a few extra programs), not shaders: thousands of materials share a few hundred programs.
    case 'warmup':
      return { label: total > 0 ? `Compiling shaders · ${done} / ${total} materials ready` : 'Compiling shaders', fraction }
    case 'first-frame': return { label: 'Drawing the first frame', fraction }
  }
}
export function usePreGameCountdown(onDone: () => void, started: boolean = true, onTick?: (n: number) => void) {
  const [value, setValue] = useState<number | null>(COUNTDOWN_STEPS[0] ?? null)
  const [tick, setTick] = useState(0)
  const doneRef = useRef(false)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const onTickRef = useRef(onTick)
  onTickRef.current = onTick

  useEffect(() => {
    if (!started || doneRef.current) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      doneRef.current = true
      onDoneRef.current()
    }
    // A key or a click skips, except Escape (it goes back) and anything in the first moments
    // (the key press or click that opened the match must not skip its countdown).
    const armedAt = Date.now() + COUNTDOWN_SKIP_GUARD_MS
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && Date.now() >= armedAt) finish()
    }
    const onPointer = () => {
      if (Date.now() >= armedAt) finish()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    const step = (i: number) => {
      if (i >= COUNTDOWN_STEPS.length) return finish()
      const n = COUNTDOWN_STEPS[i]
      setValue(n ?? null)
      // The game's countdown beep, on each number as it appears (a skip cuts the rest).
      if (n !== undefined) onTickRef.current?.(n)
      setTick((t) => t + 1)
      timer = setTimeout(() => step(i + 1), 1000)
    }
    step(0)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
      if (timer !== null) clearTimeout(timer)
    }
    // The countdown starts when `started` becomes true and runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started])

  const skip = useCallback(() => {
    if (!started || doneRef.current) return
    doneRef.current = true
    onDoneRef.current()
  }, [started])

  return { value, tick, skip }
}
