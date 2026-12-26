// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * MatchViewScreen — fetches one match's replay document from the standalone server, checks
 * its map mesh is built, and mounts the lifted 3D view with its match context.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { createPortal } from 'react-dom'

import { answered } from '../features/match-replay/scene3d/drawThread/answered'
import { DrawThread3DView, drawThreadOn } from '../features/match-replay/ui/DrawThread3DView'
import { Replay3DView } from '../features/match-replay/ui/Replay3DView'
import type { LoadState } from '../features/match-replay/model/loading3d_logic'
import type { PageAction3dInputs } from '../features/match-replay/scene3d/action3dInputs'
import { useReplayInks } from '../features/match-replay/layers/useReplayInks'
import { usePublishTeamColors } from '../features/match-replay/settings/teamColorRule'
import { normalizeMapObjectives } from '../features/match-replay/layers/objectivesLayer'
import { buildShotFx } from '../features/match-replay/model/shotFx'
import { atPlaybackStart, firstSpawnFrame } from '../features/match-replay/model/playbackStart'
import { displayPlayerName } from '../lib/players/displayName'
import { useMatchReplayContext, type ReplayContext } from './useMatchReplayContext'
import type { MatchScoreboardRow } from '../lib/api/types'
import { buildDocumentTeamIdentity } from '../lib/replay/teamIdentityFromDocument'
import { framesPerSecond } from '../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { ambienceFileUrl, ambienceLayoutUrl, meshUrl } from '../lib/api/standalone'
import { useReplaySettings } from '../features/match-replay/settings/useReplaySettings'
import { useTextureQuality } from '../features/match-replay/settings/useTextureQuality'
import { useReplayFullscreen } from '../features/match-replay/hooks/useReplayFullscreen'
import { useReplayShortcuts } from '../features/match-replay/hooks/useReplayShortcuts'
import type { SceneView3d } from '../features/match-replay/scene3d/topDownLogic'
import type { CameraMode3d } from '../features/match-replay/scene3d/replayScene3d'
import { hasGpuResume, peekGpuResume, setGpuResumeSource, takeGpuResume } from '../features/match-replay/scene3d/gpuRecovery3d'
import { ReplaySettingsDrawer } from '../features/match-replay/settings/ReplaySettingsDrawer'
import { useCameraScriptEditor } from '../features/match-replay/camera-script/useCameraScriptEditor'
import { CameraScriptPanel } from '../features/match-replay/camera-script/CameraScriptPanel'
import type { Action3dShow } from '../features/match-replay/scene3d/action3dInputs'
import { INTRO_BLACK_CLASS, SKIP_INTRO_CLASS } from './introChrome'
import { usePlaybackLoop } from './usePlaybackLoop'
import { cameraScriptHost, scriptPlayback, setScriptPlaybackTime, stopScript } from '../features/match-replay/scene3d/cameraScriptStore'
import { GOTO_DEFAULT_DIST, gotoFramePose } from '../features/match-replay/scene3d/replayCamera3d'
import { headingOf, isSizeReason, lookBodyAim, lookBodyPoints, LOOK_DETONATION_EXTENT, LOOK_DETONATION_LEAD_S, LOOK_SAFE_DEFAULT, LOOK_SHOT_LEAD_S, lookObjectsOf, runLook, settleFrames, type LookResolved, type LookVec3 } from '../features/match-replay/scene3d/cameraLook3d'
import { cutHeight, handVerdict, unprovenWhy, type LookProof } from '../features/match-replay/scene3d/lookPose3d'
import { flagSpanAt } from '../features/match-replay/layers/flagCarriesLayer'
import { followUp, lensReason, lookFlagNote, lookFlagPick, lookObjectRows, lookPathFrames, lookPlateAnchor, otherBodies, pathOf, twoShotOf, type LookToolSubject } from '../features/match-replay/scene3d/lookSubjects3d'
import { povReadOf } from './povRead'
import { useScoreboardHold } from './useScoreboardHold'
import { timelineShown, uiHidden, usePageSwitch } from '../features/match-replay/model/pageSwitch'
import { readReplayScoreboard } from '../features/match-replay/model/replayScoreboardLogic'
import { ReplayScoreboardOverlay } from '../features/match-replay/ui/ReplayScoreboardOverlay'
import { useCameraChoice } from './useCameraChoice'
import { usePlayerChromeInsets } from './usePlayerChromeInsets'
import { usePlayerMarks } from './usePlayerMarks'
import { useScrubMotion } from './useScrubMotion'
import { useTimelineMarks } from './useTimelineMarks'
import { followingLabel, frameEventSpec, useEventFollow, type ReachVia } from './useEventFollow'
import { labelOf, objectOf } from './eventFinder'
import type { LedgerEvent } from '../features/match-replay/export/renderCoverage'
import type { PlayerEvent } from './scrubMarks'
import { useVariantSource } from './useVariantLayer'
import { MatchId } from './MatchId'
import { MESH_BUILD_POLL_MS, useMeshBuild } from './useMeshBuild'
import { buildLineOf } from './preGameModel'
import { ProgressLine } from './ProgressLine'
import { PreGameScreen } from './PreGameScreen'
import { useMatchSummary, useRemoteMatch } from './useMatchSummary'
import { useCoatingsNotice, COATING_NOTICE_TOOLTIP } from './useCoatingsNotice'
import { CoatingsSetupControl } from './CoatingsSetupControl'
import { useReplaySound } from '../features/match-replay/sound/useReplaySound'
import { replaySpartanPiecesPath, type ReplayArmorSource } from '../lib/replay/spartanArmor'
import { endMatchSoundSpec } from '../features/match-replay/sound/endMatchSound'
import { useAutoExport } from '../features/match-replay/export/useAutoExport'
import { useReplayCapture } from '../features/match-replay/export/useReplayCapture'
import { isExportBusy, ReplayExportDialog } from '../features/match-replay/export/ReplayExportDialog'
import { exportLayoutRequested, useExportLayout } from '../features/match-replay/export/exportLayoutStore'
import { useReplay3DExport } from '../features/match-replay/export/replay3dExportStore'
import { KillFeedPanel } from './KillFeedPanel'
import { PlayerTransport } from './PlayerTransport'
import { OverviewMap } from './OverviewMap'
import { usePictureWindow } from './pictureWindow'
import { useOverviewSource } from '../features/match-replay/ui/overviewSource'
import { useFilmExport } from './useFilmFiles'
import { createFrameStore, useFrame, type PlaybackFrameStore } from './playbackFrameStore'
import { usePlayerChromeVisibility } from './usePlayerChromeVisibility'
import { cleanMapName, playerTopParts } from './matchSelectModel'
import { useMapIntro } from '../features/match-replay/intro/useMapIntro'
import { useMapIntroSetting } from '../features/match-replay/settings/useMapIntroSetting'

/** The arrow/J/L seek step, in seconds. */
const SKIP_SECONDS = 10

function useAction3dShow(): { show: Action3dShow; toggle: { [K in keyof Action3dShow]: () => void } } {
  const settings = useReplaySettings()
  return {
    show: {
      shots: settings.showShotFx,
      kills: settings.showKillFx,
      weaponPads: settings.showWeaponPads,
      groundWeapons: settings.showGroundWeapons,
      groundWeaponsSpecialOnly: settings.showGroundWeaponsSpecialOnly,
      groundWeaponsStarting: settings.showGroundWeaponsStarting,
      placements: settings.showPlacements,
      vehicles: settings.showVehicles,
      objectives: settings.showModeObjectives,
      flags: settings.showFlagCarries,
      vipCrown: settings.showVipCrown,
      bombCarrier: settings.showBombCarrier,
    },
    toggle: {
      shots: settings.toggleShotFx,
      kills: settings.toggleKillFx,
      weaponPads: settings.toggleWeaponPads,
      groundWeapons: settings.toggleGroundWeapons,
      groundWeaponsSpecialOnly: settings.toggleGroundWeaponsSpecialOnly,
      groundWeaponsStarting: settings.toggleGroundWeaponsStarting,
      placements: settings.togglePlacements,
      vehicles: settings.toggleVehicles,
      objectives: settings.toggleModeObjectives,
      flags: settings.toggleFlagCarries,
      vipCrown: settings.toggleVipCrown,
      bombCarrier: settings.toggleBombCarrier,
    },
  }
}

function aimHoldFramesOf(doc: ReplayDocumentReady): number {
  return Math.round(0.6 * framesPerSecond(doc))
}

export interface ReplayViewerProps {
  matchId: string
  doc: ReplayDocumentReady
  onBack: () => void
  held?: boolean
  onLoadState?: (load: LoadState) => void
  /** Filled with the replay sound's countdown tick while mounted: the pre-game countdown calls it
   *  on each number, through this viewer's player (sound settings and volume included). */
  countdownTickRef?: MutableRefObject<((n: number) => void) | null>
}

export function ReplayViewer({ matchId, doc, onBack, held = false, onLoadState, countdownTickRef }: ReplayViewerProps) {
  // Playback begins at the first spawn, not at frame zero (`playbackStart.ts`): the film opens
  // before anyone is on the map. The timeline still reaches frame zero.
  const startFrame = useMemo(() => firstSpawnFrame(doc), [doc])
  // The playback frame lives in an external store, not in this component's state: the 3D view
  // reads it per frame without React (the scene gets a ref below), and only the small displays
  // (the transport's clock and scrub position, the scoreboard) subscribe with `useFrame`.
  // A `useState` here re-rendered this screen on every doc frame (~30 Hz, 2026-11-28 profile:
  // ~1.7% of the main thread per render).
  const frameStore = useMemo(() => createFrameStore(startFrame), [])
  const frameRef = useRef(startFrame)
  // The displayed (rounded) frame. It never writes `frameRef`: every caller sets the ref's
  // FRACTIONAL frame itself first, and the playback loop advances from that fraction.
  const setFrame = frameStore.set
  const [playing, setPlaying] = useState(!held)
  const [speed, setSpeed] = useState(1)
  const camera = useCameraChoice(doc.roster)
  // The reference player: team colors, the HUD and the export read from his side (free view included).
  const viewpoint = camera.player
  const [view, setView] = useState<SceneView3d>('3d')
  const toggleView = useCallback(() => setView((v) => (v === '3d' ? 'top' : '3d')), [])
  const onMinimapClick = useCallback(() => setView('top'), [])
  const [size, setSize] = useState({ width: 960, height: 540 })
  const hostRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const topRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  usePlayerChromeInsets(boxRef, topRef, barRef)
  // One panel opens from the bar at a time, on the right inside the scene's box (in fullscreen,
  // between the strip and the bar laid over it).
  const [panel, setPanel] = useState<'settings' | 'export' | 'camera' | null>(null)
  // The match's `.film` export (the same hook as the match library's "Export film").
  const filmExport = useFilmExport()
  const togglePanel = useCallback((which: 'settings' | 'export' | 'camera') => setPanel((open) => (open === which ? null : which)), [])
  const closePanel = useCallback((which: 'settings' | 'export' | 'camera') => setPanel((open) => (open === which ? null : open)), [])
  const settingsOpen = panel === 'settings'
  const exportOpen = panel === 'export'
  const cameraOpen = panel === 'camera'
  const settingsButtonRef = useRef<HTMLButtonElement>(null)
  const [scoreboardHeld, setScoreboard] = useScoreboardHold()
  const [scrubbing, setScrubbing] = useState(false)
  const { show, toggle } = useAction3dShow()
  const fullscreen = useReplayFullscreen(viewerRef)
  // The picture's own host element, in the box's slot or in its own window (`pictureWindow`).
  const [pictureHost] = useState(() => {
    const el = document.createElement('div')
    el.style.cssText = 'position:absolute;inset:0'
    return el
  })
  const slotRef = useRef<HTMLElement | null>(null)
  const pictureSlot = useCallback((slot: HTMLDivElement | null) => {
    slotRef.current = slot
    slot?.appendChild(pictureHost)
  }, [pictureHost])
  const pictureWindow = usePictureWindow(pictureHost, () => slotRef.current)
  // The whole map from above, in the box the picture left (`OverviewMap`).
  const overview = useOverviewSource()
  const fps = framesPerSecond(doc)
  // The texture-quality preference: which map and variant files the server serves this viewer.
  const { quality } = useTextureQuality()
  // The mesh build gate for the chosen quality: on a first open it is already `ready` (Standard
  // was checked and built by the pre-game), so the scene mounts at once; when the quality is
  // switched to a not-yet-built file it re-checks and, if absent, runs the same build flow and
  // progress the pre-game used, so "done" means the chosen files are actually ready to load.
  const gate = useMeshBuild(matchId, MESH_BUILD_POLL_MS, quality)
  const qualityAtMount = useRef(quality)
  const qualitySwitched = quality !== qualityAtMount.current
  const meshReady =
    gate.phase.phase === 'ready' || (!qualitySwitched && gate.phase.phase === 'checking')
  const buildLine = buildLineOf(gate.phase, gate.cancelling, 'en')
  const meshPath = useMemo(() => meshUrl(matchId, quality), [matchId, quality])
  const variant = useVariantSource(matchId, quality)
  const replayContext = useMatchReplayContext(matchId, doc)
  const inks = useReplayInks(0)
  const identity = useMemo(
    () => buildDocumentTeamIdentity(doc, viewpoint, inks.teamColorOf, inks.neutral),
    [doc, viewpoint, inks],
  )
  // One fixed color per team (`teamColorRule.ts`): the user's own team in his Friendly color when
  // he played in the match and a player is followed, else the Observer Team pair. The allegiance
  // above stays relative to the followed player; only the color each slot carries moves.
  const ownXuid = replayContext.ownXuid ?? null
  usePublishTeamColors({
    camps: identity.allegiance.camps.map((c) => c.team),
    ownTeam: ownXuid ? identity.allegiance.teamOfXuid(ownXuid) : null,
    freeCamera: camera.followed === null,
    allyTeam: identity.allegiance.allyTeam,
  })
  const endMatch = useMemo(() => endMatchSoundSpec(identity.allegiance, replayContext.context?.scoreboard ?? [], replayContext.context?.header.outcome_code, 'en'), [identity.allegiance, replayContext.context])
  // Memoized on the match: the ambience seam compares its urls by reference, a fresh object per
  // render would dispose and rebuild the beds at every re-render of this screen.
  const ambience = useMemo(() => ({ layoutUrl: ambienceLayoutUrl(matchId), fileUrl: (file: string) => ambienceFileUrl(matchId, file) }), [matchId])
  const sound = useReplaySound(doc, replayContext.kills, speed, { allegiance: identity.allegiance, endMatch, locale: 'en', followed: camera.followed, medals: replayContext.medals, match: replayContext.announcerMatch, ambience, modeCategory: replayContext.context?.header.mode_category ?? null })
  const exportCanvasRef = useRef<HTMLCanvasElement>(null)
  const exportLayout = useExportLayout()
  const exportScene = useReplay3DExport()
  const redrawExport = useCallback(() => {
    const canvas = exportCanvasRef.current
    const layout = exportLayoutRequested()
    if (canvas && layout) {
      canvas.width = Math.round(layout.width * layout.pixelRatio)
      canvas.height = Math.round(layout.height * layout.pixelRatio)
    }
  }, [])
  void exportLayout
  const capture = useReplayCapture({
    canvasRef: exportCanvasRef, doc, frameRef, playing, play: () => setPlaying((p) => !p),
    redraw: redrawExport, playWindow: replayContext.playWindow,
    scoreboard: replayContext.context?.scoreboard ?? [], allegiance: identity.allegiance,
    kills: replayContext.kills, timeLimitMs: replayContext.timeLimitMs,
    outcome: { code: replayContext.context?.header.outcome_code }, viewpoint, locale: 'en',
    soundTrack: sound.exportTrack, soundVolume: sound.volume,
  })
  // The driven run: a URL that asks the page to render a camera script and upload the clip,
  // with no clicks. It runs at most once per page load, only when the URL asks, and says each
  // step in its pill (bottom-left), the title, and the console.
  const autoExport = useAutoExport({ matchId, videoExport: capture.videoExport, exportScene })
  // The film stands still while a clip renders, whatever asks it to play (the countdown's end): its
  // tick moves the camera script on, and a frame still being drawn on the draw thread took that time.
  const exporting = !!capture.videoExport && isExportBusy(capture.videoExport.state)

  // A hand's click or drag on the timeline and the arrow keys play the picture quickly to their
  // target (`useScrubMotion`; a click or key seek too far for that cuts), and J and L shuttle; every seek the page or a tool makes stays exact and ends a glide.
  // While one runs it owns the frame: the playback loop and the sound stand down, and `playing`
  // says what the film does once it lands.
  const motion = useScrubMotion({ frameCount: doc.frameCount, fps, frameRef, setFrame, playing, setPlaying, soundSeek: sound.seek, still: exporting })
  const { glideTo, seekTo, shuttle, cancel: cancelMotion, heading } = motion
  const transportRunning = playing && !motion.active
  const glide = useMemo(() => ({ target: motion.target, rate: motion.rate, to: glideTo, seek: seekTo }), [motion.target, motion.rate, glideTo, seekTo])
  useEffect(() => sound.setTransportPlaying(transportRunning), [transportRunning, sound.setTransportPlaying])

  const stepFrames = useCallback(
    (delta: number) => {
      cancelMotion()
      // The user's own seeks stop a playing camera script (restart runs through here).
      if (scriptPlayback() !== null) stopScript()
      const next = Math.min(doc.frameCount - 1, Math.max(0, frameRef.current + delta))
      frameRef.current = next
      sound.seek(next * 1000 / fps)
      setFrame(Math.round(next))
    },
    [doc.frameCount, fps, sound.seek, cancelMotion],
  )
  // showFrame moves the film to a frame WITHOUT stopping a playing script: the camera script's
  // preview/playback drives the camera here, so a script must keep its own set time.
  const showFrame = useCallback((f: number) => {
    cancelMotion()
    frameRef.current = f
    sound.seek(f * 1000 / fps)
    setFrame(Math.round(f))
  }, [fps, sound.seek, cancelMotion])
  // The arrows count from where the picture is headed, so quick presses add up.
  const seekBy = useCallback((seconds: number) => seekTo(heading() + seconds * fps), [seekTo, heading, fps])
  const togglePlay = useCallback(() => {
    if (held) return
    // Play or pause where the picture is now: a glide ends here.
    cancelMotion()
    // Pressing play again with a script at its end restarts the script from its first key.
    if (!playing && !exporting) {
      const script = scriptPlayback()
      if (script !== null && script.sMs >= script.clock.lengthMs) setScriptPlaybackTime(script.clock.startMs)
    }
    sound.wake(); if (!playing && atPlaybackStart(frameRef.current, startFrame)) sound.intro(); setPlaying((p) => !p)
  }, [held, playing, exporting, startFrame, sound.wake, sound.intro, cancelMotion])
  // J and L: the shuttle. L on a stopped film is an ordinary play, with all that a play does.
  const shuttleBy = useCallback((dir: -1 | 1) => {
    if (held) return
    if (dir === 1 && !playing && !motion.active) { togglePlay(); return }
    sound.wake()
    shuttle(dir)
  }, [held, playing, motion.active, togglePlay, sound.wake, shuttle])
  // K: stops a moving picture where it is, and plays a stopped one.
  const stopOrPlay = useCallback(() => {
    if (!playing && !motion.active) { togglePlay(); return }
    cancelMotion()
    setPlaying(false)
  }, [playing, motion.active, togglePlay, cancelMotion])
  useEffect(() => {
    if (!countdownTickRef) return
    countdownTickRef.current = sound.countdownTick
    return () => { countdownTickRef.current = null }
  }, [countdownTickRef, sound.countdownTick])
  const wasHeld = useRef(held)
  useEffect(() => {
    // A match reloaded after a lost WebGL context goes back to its place instead (the effect below).
    if (wasHeld.current && !held && !hasGpuResume(matchId)) { sound.wake(); if (atPlaybackStart(frameRef.current, startFrame)) sound.intro(); setPlaying(true) }
    wasHeld.current = held
  }, [held, startFrame, sound.wake, sound.intro, matchId])
  // Restart returns to the start of playback (the first spawn); scrubbing still reaches frame zero.
  const restart = useCallback(() => { sound.wake(); stepFrames(startFrame - frameRef.current) }, [stepFrames, startFrame, sound.wake])

  // Leaving free view stops a playing camera script; the script only drives the free camera.
  useEffect(() => {
    if (camera.mode !== 'free' && scriptPlayback() !== null) stopScript()
  }, [camera.mode])
  // Leaving the match stops any playing script.
  useEffect(() => stopScript, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) setSize({ width, height })
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  // The scene draws on its own thread unless that is switched off (`drawThreadOn`).
  const [View3D] = useState(() => drawThreadOn() ? DrawThread3DView : Replay3DView)
  const summary = useMatchSummary(matchId)
  const remote = useRemoteMatch(matchId)
  const coatings = useCoatingsNotice()
  const armor = useMemo<ReplayArmorSource>(
    () => ({ matchId, piecesPath: replaySpartanPiecesPath() }),
    [matchId],
  )

  const mapObjectives = useMemo(() => normalizeMapObjectives(doc.mapObjectives), [doc])
  const kills = replayContext.kills
  const shotFx = useMemo(() => buildShotFx(doc, aimHoldFramesOf(doc)), [doc])
  const scoreboardSheet = replayContext.context?.scoreboard ?? []

  const action = useMemo<PageAction3dInputs>(() => {
    const inputs: PageAction3dInputs = {
      shotFx,
      kills,
      mapObjectives,
      allegiance: identity.allegiance,
      pageAllegiance: identity.allegiance,
      inks,
      show,
      shotHoldFrames: Math.round(0.6 * framesPerSecond(doc)),
      framesPerSecond: framesPerSecond(doc),
      deathHoldFrames: Math.round(1.4 * framesPerSecond(doc)),
      colorOfSlot: identity.colorOfSlot,
      colorOfXuid: identity.colorOfXuid,
      nameOfSlot: identity.nameOfSlot,
      nameOfXuid: (xuid: string) => {
        const entry = doc.roster.find((r) => r.xuid === xuid)
        return entry ? displayPlayerName(entry.name, entry.xuid) : identity.nameOfXuid(xuid)
      },
      seatedOfXuid: () => true,
      locale: 'en',
    }
    return inputs
  }, [doc, shotFx, kills, mapObjectives, identity, inks, show])

  // The marks filter: which kinds the timeline draws (the player's own, plus the match's ledger
  // kinds), and Event follow: checked (the default, persisted), a mark's click frames its event
  // with the orbit camera riding its object (a grenade from the thrower's hand to the blast);
  // `[` and `]` only seek (`frameEventSpec`). A framed event shows the "Following" chip.
  const timeline = useTimelineMarks({
    // The followed player (null in free camera: the whole match), not the reference player the
    // free camera keeps for its start pose.
    matchId, doc, player: camera.followed, kills, medals: replayContext.medals, nameOfXuid: action.nameOfXuid,
  })
  const follow = useEventFollow(camera)
  // The camera choices made by the user: they take over from a followed event (the chip goes);
  // the Event follow setting never changes with them.
  const { userSetMode: followUserSetMode, userSetPov: followUserSetPov } = follow
  const userSetCameraMode = useCallback((mode: CameraMode3d) => followUserSetMode(mode), [followUserSetMode])
  const userSetViewpoint = useCallback((xuid: string | null) => followUserSetPov(xuid), [followUserSetPov])
  // A click on a player on the overview: his own eyes, whatever the camera was.
  const watchFromOverview = useCallback((xuid: string) => { setView('3d'); followUserSetPov(xuid); followUserSetMode('fp') }, [followUserSetPov, followUserSetMode])
  // The camera-script editor lives in the page, not the panel, so closing the panel keeps the
  // edits. It is always mounted; the panel is a view over it (rendered only in the 3D view).
  const editor = useCameraScriptEditor({
    matchId,
    doc,
    frameRef,
    playing,
    setPlaying,
    cameraMode: camera.mode,
    setCameraMode: userSetCameraMode,
    showFrame,
  })
  // A lost WebGL context reloads the page (`gpuRecovery3d`): the viewer says where it is, and
  // after the reload, once the match is live, it goes back there (frame, play state, speed,
  // viewpoint, camera, view).
  useEffect(() => {
    setGpuResumeSource(() => ({ matchId, frame: frameRef.current, playing, speed, viewpoint: camera.player, cameraMode: camera.mode, view, at: 0 }))
    return () => setGpuResumeSource(null)
  }, [matchId, playing, speed, camera.player, camera.mode, view])
  // The resumed viewpoint, camera and view are set as the match view mounts, while the match loads:
  // the load then prepares and paints that player's first-person rig under its gate, as for a normal
  // open. Set after ready, the follow painted while shown (rc.6: a 4.7 s freeze after a relaunch).
  const viewpointResumed = useRef(false)
  useEffect(() => {
    if (viewpointResumed.current) return
    viewpointResumed.current = true
    const place = peekGpuResume(matchId)
    if (!place) return
    if (place.viewpoint !== camera.player) camera.setPov(place.viewpoint)
    camera.setMode(place.cameraMode)
    setView(place.view)
  }, [matchId, camera])
  const resumed = useRef(false)
  useEffect(() => {
    if (held || resumed.current) return
    resumed.current = true
    const place = takeGpuResume(matchId)
    if (!place) return
    stepFrames(place.frame - frameRef.current)
    setSpeed(place.speed)
    if (place.viewpoint !== camera.player) camera.setPov(place.viewpoint)
    camera.setMode(place.cameraMode)
    setView(place.view)
    sound.wake()
    setPlaying(place.playing)
    console.info('it3d: back where the match was before the graphics process restarted', place)
  }, [held, matchId, stepFrames, camera, sound.wake])
  // The camera panel names players; `action.nameOfXuid` can be null for an absent xuid, so fall
  // back to the xuid itself (a display name is always a string).
  const cameraNameOfXuid = (xuid: string): string => action.nameOfXuid(xuid) ?? xuid

  // The map intro flythrough, once per open when the match is ready (`useMapIntro`): not on a
  // match reloaded after a lost WebGL context (it goes back to its place), nor in a driven export.
  const [mapIntroOn] = useMapIntroSetting()
  const [resumingAtMount] = useState(() => hasGpuResume(matchId))
  const intro = useMapIntro({
    matchId, doc, held, enabled: mapIntroOn && !resumingAtMount && autoExport.state === null,
    camera, frameRef, playing, showFrame, setPlaying, scopeRef: viewerRef,
  })
  // A tool's skip: the mode goes back, never the intro's frame or play state (the tool's own seek wins).
  const skipIntro = intro.skipForTool
  // The free camera's direct pose through the page's own mode (React's `mode`, the one source the
  // scene follows), so nothing re-applies an older mode over the pose afterward.
  // The last view a look proved (`viewProof`): `theater.mjs shot` marks a free-camera picture of any other.
  const lookProof = useRef<LookProof | null>(null)
  const freePose = useCallback((position: LookVec3, target: LookVec3) => {
    const host = cameraScriptHost()
    if (camera.mode !== 'free') camera.setMode('free')
    host?.setFreePose?.(position, target)
  }, [camera])

  // The playback loop lives here (it did in the old PlaybackBar).
  usePlaybackLoop({ doc, playing: transportRunning && !exporting, speed, fps, frameRef, setFrame, setPlaying, tick: sound.tick, seek: sound.seek, onEnded: sound.endMatch })

  // The page's exact seek: the film is at `next` when this returns (a mark's click, a step to an
  // event and a tool's reach read the frame right after). The bar's own click and drag glide.
  const onScrub = useCallback((next: number) => {
    cancelMotion()
    // The user's own scrub stops a playing camera script.
    if (scriptPlayback() !== null) stopScript()
    frameRef.current = next
    sound.seek(next * 1000 / fps)
    setFrame(next)
  }, [frameRef, sound.seek, fps, cancelMotion])
  const { enabled: followEnabled, began: followBegan } = follow
  const frameReached = useCallback((event: PlayerEvent, via: ReachVia) => {
    const spec = frameEventSpec({ follow: followEnabled, via, view, player: camera.player, ledger: timeline.ledger }, event)
    if (!spec) return
    const host = cameraScriptHost()
    if (!host?.frameEvent) return
    // The chip first: it remembers the camera from before this reach switches it. A tool's reach
    // (`frameLedgerEvent`, a clip being recorded) shows none.
    if (via !== 'tool') followBegan(followingLabel(event, spec.object, action.nameOfXuid))
    host.frameEvent(spec.pos.x, spec.pos.y, spec.pos.z, { ms: event.ms, object: spec.object })
    // The page's own camera act: the raw setter (a user's choice would clear the chip).
    if (camera.mode !== 'orbit') camera.setMode('orbit')
  }, [followEnabled, followBegan, view, camera, timeline.ledger, action])
  const marks = usePlayerMarks({
    doc, events: timeline.events, frameRef, onSeek: onScrub, onReach: frameReached,
  })
  // The player for tools (tools/theater.mjs): an exact seek in doc seconds (the ledger's `ms` /
  // 1000, the timeline's labels), play/pause and speed, and `frameLedgerEvent`: the step to one
  // of the match's ledger events (its lead seek and, in the 3D view, the orbit camera on its
  // object).
  useEffect(() => {
    // A tool's camera or time move first skips the map intro, so the intro never fights it.
    window.__it3dPlayer = {
      seek: (seconds: number) => { skipIntro(); stepFrames(Math.round(seconds * fps) - frameRef.current) },
      play: (on: boolean) => { if (on !== playing) togglePlay() },
      speed: (x: number) => setSpeed(x),
      now: () => ({ seconds: frameRef.current / fps, frame: frameRef.current, playing, speed }),
      // The viewpoint, as a viewer's pick sets it, without the transport's menu.
      follow: (xuid) => { skipIntro(); userSetViewpoint(xuid) },
      // The free camera's direct jump (`theater.mjs goto`), GAME coordinates (z up). With
      // `opts.look`, `pos` IS the camera's place, looking at `opts.look`. Without it, `pos` is
      // the TARGET to frame: `gotoFramePose` puts the camera `opts.dist` away (default
      // GOTO_DEFAULT_DIST), on the side the free camera is already on so the jump does not flip.
      goto: (pos, opts) => {
        skipIntro()
        const host = cameraScriptHost()
        if (!host?.setFreePose || !host.capture) return { error: 'this build cannot jump the free camera' }
        if (opts?.look) { freePose(pos, opts.look); return { position: pos, target: opts.look } }
        const { position: current } = host.capture()
        const { position, target } = gotoFramePose(pos, current, opts?.dist ?? GOTO_DEFAULT_DIST)
        freePose(position, target)
        return { position, target }
      },
      // The free camera's lens for a tool (`theater.mjs look --lens`): the FOV setting's own path
      // (`ReplayScene3d.setLens`), null restores the setting's field; answers the drawn field.
      setLens: (deg) => {
        if (view !== '3d') return { error: 'the view is 2D' }
        const host = cameraScriptHost()
        if (!host?.setLens) return { error: 'this build cannot set a lens' }
        if (deg !== null && !(deg > 1 && deg < 170)) return { error: `lens ${deg} deg is outside 1 to 170` }
        lookProof.current = null // another lens draws another view
        return { vfov: host.setLens(deg) }
      },
      // The tool's lens now (null: the FOV setting's field draws), the drill's read back.
      lensNow: () => cameraScriptHost()?.lens?.() ?? null,
      // The subject kinds `look` below resolves (the tool's subject keys). The tool reads this once
      // and refuses a subject the build cannot resolve by name (exit 6), so an older build never
      // answers a new subject with a wrong frame. Add a kind here when look learns one.
      lookSubjects: ['event', 'player', 'plate', 'weapon', 'path', 'point', 'points', 'object', 'all'],
      // The objects an `object:<kind>#<n>` subject names, read from the document (`look --objects`).
      lookObjects: () => lookObjectRows(doc),
      // Point the free camera at a subject and prove it is in the frame (`theater.mjs look`,
      // `cameraLook3d`): seek there paused, choose a clear pose, draw, judge the screen.
      look: async (subject, opts) => {
        if (view !== '3d') return { error: 'the view is 2D' }
        skipIntro()
        const host = cameraScriptHost()
        if (!host?.setFreePose || !host.lookProbe || !host.lookProject || !host.capture) return { error: 'this build cannot look' }
        const { lens, pose: handPose, ...lookOpts } = opts ?? {}
        lookProof.current = null
        // The look's lens (`--lens`) measures every probe; a caller's own lens (the follow-up's view) wins.
        // `cut`: the height the map is hidden over for this look (`cutAbove`), null: none.
        let cut: number | null = null
        const probe = (c: LookVec3, t: LookVec3, p: readonly LookVec3[], v?: number) => host.lookProbe!(c, t, p, v ?? lens, cut)
        const project = host.lookProject.bind(host)
        // Every read is at the ASKED frame (set below, before the seek), never whatever frame is
        // drawn: the same input reads the same bodies (no drift between runs); a seek that did not land fails.
        let askedFrame = 0
        const docFrame = () => askedFrame

        const xuidOf = (who: string) => {
          const want = who.toLowerCase()
          return host.players().find((x) => x === who || (action.nameOfXuid(x) ?? '').toLowerCase() === want) ?? null
        }
        // One subject's resolver (a two-shot is several), its own time, and what the follow-up judges.
        // `who`: the subject's own players, whose bodies the sight need not clear; `path`: a moving subject (no body clearance).
        // `note`: what was framed, when the subject's state says more (a flag: on its stand, carried, on the ground).
        type Part = { resolve: () => LookResolved | string; at?: number; kind?: 'plate' | 'path'; who?: string[]; note?: () => string }
        const partOf = (s: LookToolSubject): Part | { error: string } => {
          if ('event' in s) {
            const e = s.event as LedgerEvent & { id?: string }
            const shot = /^shot\/(\d+)$/.exec(e.id ?? '')
            const blast = e.kind === 'detonation'
            const party = e as { actor?: { xuid?: string }; target?: { xuid?: string } }
            return {
              who: [party.actor?.xuid, party.target?.xuid].filter((x): x is string => !!x),
              at: e.ms / 1000 + (shot ? LOOK_SHOT_LEAD_S : blast ? LOOK_DETONATION_LEAD_S : 0),
              resolve: () => {
                const pos: LookVec3 | null = e.pos ? [e.pos.x, e.pos.y, e.pos.z] : null
                if (shot) {
                  const f = host.lookShot?.(Number(shot[1]))
                  if (f) return { points: [f.from, f.to], heading: headingOf(f.from, f.to), flight: f }
                }
                const object = objectOf(e)
                const c = object ? host.lookObject?.(object) ?? null : null
                const points = [pos, c].filter((p): p is LookVec3 => p !== null)
                return points.length > 0 ? { points, heading: null, ...(blast ? { extent: LOOK_DETONATION_EXTENT } : {}) } : `event ${e.id ?? ''} has no place`
              },
            }
          }
          if ('player' in s || 'plate' in s || 'weapon' in s) {
            const who = 'player' in s ? s.player : 'plate' in s ? s.plate : s.weapon
            const xuid = xuidOf(who)
            if (!xuid) return { error: `no player ${who}` }
            if ('plate' in s) {
              return {
                kind: 'plate',
                who: [xuid],
                resolve: () => {
                  const st = host.subjectAt(xuid, docFrame())
                  if (!st) return `${who} has no state here`
                  const a = lookPlateAnchor([st.x, st.y, st.z], host.lookPlateDrop?.(xuid))
                  return { points: [a], aim: a, heading: st.h }
                },
              }
            }
            if ('weapon' in s) {
              return {
                who: [xuid],
                resolve: () => {
                  if (!host.lookWeapon) return 'this build cannot place a weapon'
                  const pts = host.lookWeapon(xuid)
                  if (!pts) return `${who} has no weapon drawn in his hand at this frame`
                  return { points: pts, heading: host.subjectAt(xuid, docFrame())?.h ?? null }
                },
              }
            }
            return {
              who: [xuid],
              resolve: () => {
                // A dead player (the tool's --dead-ok) is framed at his death spot, where `subjectAt`
                // places him between lives; the tool's answer says so.
                const st = host.subjectAt(xuid, docFrame())
                return st ? { points: lookBodyPoints([st.x, st.y, st.z]), aim: lookBodyAim([st.x, st.y, st.z]), heading: st.h } : `${who} has no state here`
              },
            }
          }
          if ('path' in s) {
            const xuid = xuidOf(s.path)
            if (!xuid) return { error: `no player ${s.path}` }
            if (!(s.to > s.from)) return { error: `path ${s.path}: the stretch's end (${s.to} s) is not after its start (${s.from} s)` }
            return {
              kind: 'path',
              who: [xuid],
              at: s.to,
              resolve: () => {
                const samples: LookVec3[][] = []
                for (const f of lookPathFrames(s.from, s.to, fps)) {
                  const life = host.lifeAt?.(xuid, f)
                  if (life && !life.alive) return `${s.path} is dead at ${(f / fps).toFixed(2)} s, inside the stretch`
                  const st = host.subjectAt(xuid, f)
                  if (!st) return `${s.path} has no state at ${(f / fps).toFixed(2)} s`
                  samples.push(lookBodyPoints([st.x, st.y, st.z]))
                }
                return pathOf(samples)
              },
            }
          }
          if ('point' in s) return { resolve: () => ({ points: [s.point], heading: null }) }
          if ('points' in s) return { resolve: () => (s.points.length > 0 ? { points: s.points, heading: null } : 'no points') }
          if ('all' in s) {
            if (s.all.length < 2) return { error: 'a two-shot needs two subjects (a+b)' }
            const parts: Part[] = []
            for (const one of s.all) {
              const p = partOf(one)
              if ('error' in p) return p
              parts.push(p)
            }
            return {
              ...(parts.find((p) => p.at !== undefined)?.at !== undefined ? { at: parts.find((p) => p.at !== undefined)!.at } : {}),
              ...(parts.some((p) => p.kind === 'path') ? { kind: 'path' as const } : {}),
              who: parts.flatMap((p) => p.who ?? []),
              resolve: () => {
                const resolved: LookResolved[] = []
                for (const p of parts) {
                  const r = p.resolve()
                  if (typeof r === 'string') return r
                  resolved.push(r)
                }
                return twoShotOf(resolved)
              },
            }
          }
          // A flag in a whole match (`object:flag[#team]`): where the scene places it at the asked
          // frame (`lookObject`: on its stand, carried, on the ground), the same read on the draw thread.
          if (s.object === 'flag') {
            const carry = lookFlagPick(doc.flagCarries, s.index)
            if (typeof carry === 'string') return { error: carry }
            return {
              resolve: () => {
                if (!host.lookObject) return 'this build cannot place a flag'
                const c = host.lookObject({ kind: 'flag', team: carry.team })
                return c ? { points: [c], heading: null } : `team ${carry.team}'s flag is not placed at frame ${docFrame()} (not in play then)`
              },
              note: () => {
                const now = flagSpanAt(carry, docFrame())
                return lookFlagNote(carry.team, now?.state ?? null, now?.xuid ? action.nameOfXuid(now.xuid) ?? now.xuid : null)
              },
            }
          }
          const objects = lookObjectsOf(doc)
          const list = objects[s.object]
          if (!list) return { error: `no object kind ${s.object}; have: ${[...Object.keys(objects), ...(doc.flagCarries.length > 0 ? ['flag'] : [])].join(', ')}` }
          const one = list[s.index ?? 0]
          if (!one) return { error: `${s.object} #${s.index ?? 0} not found (${list.length})` }
          return { resolve: () => ({ points: one.points, heading: one.heading, ...(one.heading !== null ? { prefer: 'front' as const } : {}) }) }
        }
        const part = partOf(subject as LookToolSubject)
        if ('error' in part) return part
        const atS = lookOpts.at ?? part.at ?? frameRef.current / fps
        askedFrame = Math.round(atS * fps)
        // The other players' bodies at the asked frame: the sight must clear them (a moving path is not judged this way).
        const skip = new Set(part.who ?? [])
        const clearOf = part.kind === 'path' ? [] : await answered(() => otherBodies(host.players(), skip, askedFrame, (x, f) => host.subjectAt(x, f), host.lifeAt ? (x, f) => host.lifeAt!(x, f) : undefined))
        const safe = lookOpts.safe ?? LOOK_SAFE_DEFAULT
        let resolved: LookResolved | null = null
        // The search runs in the lens the free pose draws. A first-person camera draws its scope's
        // zoom (`scopeView3d`, `placeScope`), and the search reads the camera's field before it poses
        // (`lookProject`'s vfov, every probe's near cover), so the same ask from first person and
        // then from the free camera chose two poses (Streets, round 11 drill). The free camera first,
        // where the camera is now (`setFreePose` switches the scene at once; the seek's settle draws
        // the base field); `stable` keeps the current side out of the candidates.
        const now = host.capture()
        freePose(now.position, now.target)
        const resolve = () => {
          if (frameRef.current !== askedFrame) return `the film shows frame ${frameRef.current}, not the asked frame ${askedFrame} (the seek did not land)`
          const r = part.resolve()
          if (typeof r === 'string') return r
          resolved = clearOf.length > 0 ? { ...r, clearOf } : r
          return resolved
        }
        const seekPaused = (seconds: number) => { setPlaying(false); stepFrames(Math.round(seconds * fps) - frameRef.current) }
        const settle = () => settleFrames(window.__it3dWake)
        const search = () => runLook({
          probe, project,
          // A lens ladder's chosen lens, drawn through the FOV setting's path (`setLens`); the tool restores it after.
          ...(host.setLens ? { lens: (deg: number) => host.setLens!(deg) } : {}),
          resolve,
          currentCamera: () => host.capture().position,
          seekPaused,
          pose: (position, target) => { freePose(position, target); if (cut !== null) host.cutAbove?.(cut) },
          settle,
        }, atS, { ...lookOpts, safe, stable: true })
        // A pose placed by hand (`goto --subject`): that camera and no other, judged below like a found one.
        const placed = async (pose: NonNullable<typeof handPose>) => {
          seekPaused(atS)
          await settle()
          const r = await answered(resolve)
          if (typeof r === 'string') return { error: r }
          freePose(pose.position, pose.target)
          await settle()
          return answered(() => handVerdict(pose, atS, r, probe, project))
        }
        const judged = async () => {
          const v = await (handPose ? placed(handPose) : search())
          if ('error' in v || !resolved) return v
          // The posed frame judged again by the one look verdict (`poseVerdictDetail`): every subject
          // without a flight (a two-shot per subject), a path at every sample, a plate by its
          // distance; its per-point lines say which sight failed. A lens the view does not draw is not proven.
          const r = resolved as LookResolved & { samples?: LookVec3[][] }
          const shownView = project([])
          // The lens the pose was chosen in: a ladder's pick (`v.lens`), else the asked one.
          const used = v.lens ?? lens
          const more = await answered(() => followUp({
            ...(r.groups ? { groups: r.groups } : {}),
            ...(r.samples ? { samples: r.samples } : {}),
            ...(part.kind === 'plate' ? { plate: r.points[0] } : {}),
            ...(r.flight && !handPose ? {} : { points: r.points }),
          }, v.camera.position, v.camera.target, used !== undefined ? { ...shownView, vfov: used } : shownView, used !== undefined ? (c: LookVec3, t: LookVec3, p: readonly LookVec3[], vv?: number) => host.lookProbe!(c, t, p, vv ?? used, cut) : probe, {
            safe, ...(clearOf.length > 0 ? { clearOf } : {}), ...(r.extent !== undefined ? { minExtent: r.extent } : {}),
          }))
          const lensWhy = lensReason(used, shownView.vfov)
          // An asked distance the look kept (`v.unsized`, `lookAsked`): the size band is not judged here either.
          const moreReasons = v.unsized ? more.reasons.filter((x) => !isSizeReason(x)) : more.reasons
          const reasons = [...v.reasons, ...moreReasons.filter((x) => !v.reasons.includes(x)), ...(lensWhy ? [lensWhy] : [])]
          const note = part.note?.()
          return { ...v, ok: reasons.length === 0, reasons, ...(more.points.length > 0 ? { detail: more.points } : {}), ...(note ? { note } : {}) }
        }
        let v: Awaited<ReturnType<NonNullable<typeof window.__it3dPlayer>['look']>> = await judged()
        // From above with no clear pose: under a roof, tried again with the map over the subject hidden.
        if (!('error' in v) && !v.ok && !handPose && lookOpts.from === 'above' && host.cutAbove && resolved) {
          cut = cutHeight((resolved as LookResolved).points)
          const tried = v.tried
          v = await judged()
          if (!('error' in v) && cut !== null) v = { ...v, tried: v.tried + tried, cutAbove: cut }
        }
        if (!('error' in v) && v.ok) {
          const { position, target } = host.capture()
          lookProof.current = { position, target, frame: frameRef.current }
        }
        return v
      },
      uncut: () => {
        lookProof.current = null
        cameraScriptHost()?.cutAbove?.(null)
        window.__it3dWake?.()
      },
      viewProof: () => {
        const host = cameraScriptHost()
        if (view !== '3d' || camera.mode !== 'free' || !host?.capture || scriptPlayback() !== null) return { hand: false, why: null }
        const { position, target } = host.capture()
        return { hand: true, why: unprovenWhy(lookProof.current, { position, target, frame: frameRef.current }) }
      },
      // Alive or dead at a doc time (`theater.mjs look player:` refuses a dead one): a pure read,
      // the player named as `look` names him, the frames turned to doc ms as `seek` turns them.
      lifeAt: (who, docMs) => {
        const host = cameraScriptHost()
        if (!host?.lifeAt) return { error: view !== '3d' ? 'the view is 2D' : 'this build cannot read lives' }
        const want = who.toLowerCase()
        const xuid = host.players().find((x) => x === who || (action.nameOfXuid(x) ?? '').toLowerCase() === want)
        if (!xuid) return { error: `no player ${who}` }
        const name = action.nameOfXuid(xuid) ?? xuid
        // The frame `look`'s paused seek lands on (`Math.round(seconds * fps)`).
        const life = host.lifeAt(xuid, Math.round((docMs / 1000) * fps))
        if (!life) return { error: 'no tracks yet' }
        if (life.alive) return { name, alive: true }
        const ms = (f: number | null) => (f === null ? null : Math.round((f * 1000) / fps))
        return { name, alive: false, diedMs: ms(life.diedFrame), respawnMs: ms(life.respawnFrame), deathPos: life.deathPos }
      },
      frameLedgerEvent: (event) => {
        if (view !== '3d') return 'the view is 2D'
        skipIntro()
        // The tool sends the ledger's own JSON; the ref type is the page's minimal reading of it.
        const e = event as unknown as LedgerEvent
        const nameOf = (xuid: string, fallback?: string) => displayPlayerName((xuid ? action.nameOfXuid(xuid) : null) ?? fallback, xuid)
        const object = objectOf(e)
        const target: PlayerEvent = { kind: 'event', ledgerKind: e.kind, ms: e.ms, label: labelOf(e, nameOf), pos: e.pos, ...(object ? { object } : {}) }
        // Always framed, whatever the Event follow checkbox says, and the setting is left alone.
        marks.reach(target, 'tool')
        return `reached ${target.label}${object ? ` (orbit on ${object.kind})` : ''}`
      },
    }
    return () => { delete window.__it3dPlayer }
  }, [stepFrames, togglePlay, playing, speed, fps, view, marks, action, userSetViewpoint, skipIntro, freePose, camera.mode, doc, frameRef])
  useReplayShortcuts({
    togglePlay,
    seekBy,
    stepFrames,
    restart,
    toggleSound: sound.toggle,
    toggleFullscreen: fullscreen.toggle,
    toggleView,
    setCameraMode: view === '3d' ? userSetCameraMode : undefined,
    stepEvent: marks.stepEvent,
    shuttle: shuttleBy,
    stop: stopOrPlay,
    skipSeconds: SKIP_SECONDS,
    enabled: !held,
  })

  const menuOpen = settingsOpen || exportOpen || cameraOpen || scoreboardHeld
  // Windowed, the strip and the bar sit above and below the scene; in fullscreen they are laid
  // over it and auto-hide.
  const chrome = usePlayerChromeVisibility({ overlay: fullscreen.active, menuOpen, scrubbing })
  // "UI hidden" (`model/pageSwitch`, the tools' `page-chrome` layer and `clean`) hides the strip and
  // the bar the way the idle hide does, whatever the auto-hide says; the page puts it back on close.
  const chromeHidden = usePageSwitch(uiHidden)
  useEffect(() => () => { uiHidden.reset(); timelineShown.reset() }, [])
  const chromeClass = `bc-chrome ${chrome.visible && !chromeHidden ? '' : 'bc-hidden'}`

  // The top strip content. `playerTopParts` formats the match date with `toLocaleDateString`;
  // memoize it on its inputs, not per render of this screen.
  const mapName = summary ? cleanMapName(summary.mapName || summary.mapModule || '') : remote?.map ? cleanMapName(remote.map) : null
  const meta = useMemo(() => playerTopParts(summary, remote), [summary, remote])
  // The point of view for tools (`theater.mjs state`, `pov`, `view`; povRead.ts): a read of the
  // camera choice, the 2D/3D view and the map, so a move can prove the view it set.
  useEffect(() => {
    // The exposure is read from the 3D view's renderer at call time (replayScene3d's __it3dView).
    const exposureNow = () => (window as { __it3dView?: { renderer?: { toneMappingExposure?: number } } }).__it3dView?.renderer?.toneMappingExposure ?? null
    window.__it3dPov = () => povReadOf({ mode: camera.mode, followed: camera.followed, view, map: mapName, nameOf: action.nameOfXuid, exposure: exposureNow() })
    return () => { delete window.__it3dPov }
  }, [camera.mode, camera.followed, view, mapName, action.nameOfXuid])

  return (
    <div
      ref={(el) => { viewerRef.current = el; chrome.scopeRef.current = el }}
      data-testid="replay-viewer"
      className={`bc-player ${fullscreen.active ? 'bc-player-full' : ''}`}
    >
      <div
        ref={topRef}
        className={`bc-player-top ${chromeClass}`}
        onPointerEnter={chrome.onScopeEnter}
        onPointerLeave={chrome.onScopeLeave}
      >
        <button type="button" className="bc-player-backlink" onClick={onBack} aria-label="Back to matches" title="Back to matches">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"><path d="M20 12H5M11 5l-7 7 7 7" /></svg>
        </button>
        <span className="bc-player-title">
          {mapName && <span className="bc-player-map">{mapName}</span>}
          {meta.mode && <span className="bc-player-mode">{meta.mode}</span>}
        </span>
        {/* The wordmark, centered on the window (not on the gap); hidden when the strip is too
            narrow for it to clear the left and right content. */}
        <span className="bc-player-wordmark" aria-hidden="true"><img src="/hindsight-wordmark.svg" alt="" draggable={false} /></span>
        <span className="bc-spacer" />
        {meta.played && <span className="bc-player-meta">{meta.played}</span>}
        {filmExport.note && (
          <span data-testid="film-export-note" title="Clear" className="bc-player-notice" onClick={filmExport.dismiss}>
            {filmExport.note}
          </span>
        )}
        <MatchId matchId={matchId} />
        {coatings.notice && coatings.canSetUp && <CoatingsSetupControl notice={coatings.notice} />}
        {coatings.notice && !coatings.canSetUp && (
          <span data-testid="coatings-notice" title={COATING_NOTICE_TOOLTIP} className="bc-player-notice">
            {coatings.notice}
          </span>
        )}
      </div>

      <div className="bc-player-stage">
        <div ref={boxRef} className="bc-player-box">
          <div ref={pictureSlot} className="absolute inset-0" />
          {pictureWindow.open && (
            <div data-testid="picture-out-slot" className="absolute inset-0">
              <OverviewMap source={overview} colorOf={identity.colorOfXuid} nameOf={cameraNameOfXuid} followed={camera.followed} onPick={watchFromOverview} />
            </div>
          )}
          {/* The picture is rendered once, into a host element of its own: moving that element to the
              picture window and back moves the live canvas, nothing reloads, and the clicks inside
              it still reach React there. */}
          {createPortal(
            <div ref={hostRef} data-testid="replay-view" className="absolute inset-0">
              {meshReady ? (
                <View3D
                  meshPath={meshPath}
                  variantPath={variant.path}
                  variantPending={variant.pending}
                  variantProgress={variant.progress}
                  weaponsPath="/api/weapons"
                  armor={armor}
                  doc={doc}
                  frameRef={frameRef}
                  viewpoint={viewpoint}
                  colorOfXuid={identity.colorOfXuid}
                  locale="en"
                  width={size.width}
                  height={size.height}
                  action={action}
                  playWindow={replayContext.playWindow}
                  timeLimitMs={replayContext.timeLimitMs}
                  soundListenerRef={sound.listener}
                  onLoadState={onLoadState}
                  view={view}
                  onMinimapClick={onMinimapClick}
                  cameraMode={camera.mode}
                  hideHud={intro.playing}
                  scoreboardSheet={scoreboardSheet}
                />
              ) : (
                <MeshBuildGate line={buildLine} build={gate.build} cancel={gate.cancel} cancelling={gate.cancelling} />
              )}
              {scoreboardHeld && (
                <ScoreboardReading
                  store={frameStore}
                  context={replayContext.context}
                  doc={doc}
                  sheet={scoreboardSheet}
                  followedXuid={camera.followed}
                  teamColorOfXuid={identity.colorOfXuid}
                />
              )}
              <canvas ref={exportCanvasRef} hidden />
              {intro.playing && <div ref={intro.blackRef} className={INTRO_BLACK_CLASS} style={{ opacity: 0 }} />}
              {intro.playing && (
                <button
                  type="button"
                  data-testid="skip-intro"
                  onClick={intro.skip}
                  className={SKIP_INTRO_CLASS}
                >
                  Skip intro
                </button>
              )}
            </div>,
            pictureHost,
          )}

          <KillFeedPanel doc={doc} frameStore={frameStore} kills={kills} sheet={scoreboardSheet} teamColorOfXuid={identity.colorOfXuid} onFollow={userSetViewpoint} onScrub={onScrub} />

          {(settingsOpen || cameraOpen || (exportOpen && exportScene)) && (
            <div className="bc-panel">
              {settingsOpen && (
                <ReplaySettingsDrawer
                  locale="en"
                  sound={sound}
                  show={show}
                  toggle={toggle}
                  triggerRef={settingsButtonRef}
                  onClose={() => closePanel('settings')}
                />
              )}
              {cameraOpen && view === '3d' && (
                <CameraScriptPanel
                  editor={editor}
                  players={doc.roster.map((r) => ({ xuid: r.xuid, name: cameraNameOfXuid(r.xuid) }))}
                  nameOfXuid={cameraNameOfXuid}
                  onClose={() => closePanel('camera')}
                  followedXuid={camera.followed}
                />
              )}
              {exportOpen && exportScene && capture.videoExport && (
                <ReplayExportDialog
                  exporter={capture.videoExport}
                  locale="en"
                  onClose={() => closePanel('export')}
                  threeDOnly
                  cameraScript={editor.script}
                  playheadFrame={() => frameRef.current}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <div
        className={`bc-player-bottom ${chromeClass}`}
        onPointerEnter={chrome.onScopeEnter}
        onPointerLeave={chrome.onScopeLeave}
      >
        <PlayerTransport
          doc={doc}
          frameStore={frameStore}
          playing={playing}
          speed={speed}
          viewpoint={camera.followed}
          cameraMode={camera.mode}
          onSetCameraMode={userSetCameraMode}
          events={marks.events}
          onStepEvent={marks.stepEvent}
          onPickEvent={marks.reach}
          timeline={timeline}
          kills={kills}
          medals={replayContext.medals}
          teamColorOfXuid={identity.colorOfXuid}
          sheet={scoreboardSheet}
          eventFollow={follow.enabled}
          onSetEventFollow={follow.setEnabled}
          following={view === '3d' ? follow.following : null}
          onBackToMyView={follow.backToMyView}
          sound={sound}
          onTogglePlay={togglePlay}
          onRestart={restart}
          onSetSpeed={setSpeed}
          onSetViewpoint={userSetViewpoint}
          view={view}
          onSetView={setView}
          onScrub={onScrub}
          glide={glide}
          onToggleScoreboard={() => setScoreboard(!scoreboardHeld)}
          scoreboardOn={scoreboardHeld}
          onToggleSettings={() => togglePanel('settings')}
          settingsRef={settingsButtonRef}
          onToggleCamera={view === '3d' ? () => togglePanel('camera') : undefined}
          cameraOpen={cameraOpen}
          onToggleExport={() => togglePanel('export')}
          exportDisabled={!exportScene || !capture.videoExport?.supported}
          exportProgress={capture.videoExport && isExportBusy(capture.videoExport.state) ? capture.videoExport.state.pct : null}
          onExportFilm={() => filmExport.start(matchId)}
          exportFilmBusy={filmExport.note === 'Exporting…'}
          onTogglePictureWindow={pictureWindow.toggle}
          pictureWindowOpen={pictureWindow.open}
          onToggleFullscreen={fullscreen.toggle}
          fullscreenActive={fullscreen.active}
          onScrubbingChange={setScrubbing}
          rootRef={barRef}
        />
      </div>

      {autoExport.pill}
    </div>
  )
}

/** The in-viewer mesh gate: shown while the chosen quality's map is not ready (a quality
 *  switched to a not-yet-built file). It renders `useMeshBuild`'s line and the same build,
 *  retry and cancel actions the pre-game offers, so a High switch runs the real build flow
 *  with its progress before the scene loads the new files. */
export function MeshBuildGate({
  line,
  build,
  cancel,
  cancelling,
}: {
  line: { text: string; action: 'build' | 'retry' | 'cancel' | null; actionLabel: string | null; fraction?: number | null }
  build: () => void
  cancel: () => void
  cancelling: boolean
}) {
  return (
    <div data-testid="mesh-build-gate" className="bc-gate absolute inset-0 flex flex-col items-center justify-center gap-4">
      <ProgressLine label={line.text} fraction={line.fraction ?? null} />
      {line.action && line.actionLabel ? (
        <button
          type="button"
          className={line.action === 'cancel' ? 'bc-signout' : 'bc-cta'}
          onClick={line.action === 'cancel' ? cancel : build}
          disabled={line.action === 'cancel' ? cancelling : false}
        >
          {line.actionLabel}
        </button>
      ) : null}
    </div>
  )
}

/** The scoreboard, mounted only while it is held: it reads the film's counters at the current
 *  frame through `useFrame`, so the frame subscription lives in this small component instead of
 *  in `ReplayViewer` (which then does not re-render on every doc frame). */
function ScoreboardReading({
  store,
  context,
  doc,
  sheet,
  followedXuid,
  teamColorOfXuid,
}: {
  store: PlaybackFrameStore
  context: ReplayContext | null
  doc: ReplayDocumentReady
  sheet: ReadonlyArray<MatchScoreboardRow>
  followedXuid: string | null
  teamColorOfXuid: (xuid: string) => string | null
}) {
  const frame = useFrame(store)
  const reading = useMemo(
    () => (context ? readReplayScoreboard(doc, sheet, frame) : null),
    [doc, sheet, frame, context],
  )
  return (
    <ReplayScoreboardOverlay
      reading={reading}
      sheet={sheet}
      followedXuid={followedXuid}
      teamColorOfXuid={teamColorOfXuid}
      teamMmrs={context?.header.team_mmrs}
    />
  )
}

export function MatchViewScreen({
  matchId,
  onBack,
}: {
  matchId: string
  onBack: () => void
}) {
  // Keyed by match: going from one match straight to another must start a fresh pre-game
  // (its countdown runs once per mount).
  return <PreGameScreen key={matchId} matchId={matchId} onBack={onBack} />
}
