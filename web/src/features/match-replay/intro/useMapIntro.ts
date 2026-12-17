// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useMapIntro — plays the map's intro flythrough once per open of a stored match, as a matchmade
 * game shows it before it starts (`mapIntro.ts` compiles the cameras into a camera script).
 *
 * When the viewer is released (the match is ready) and the 3D view has lent its camera
 * (`cameraScriptHost`), it fetches `/api/matches/{id}/intro-cameras`; with any camera, it switches
 * to the free camera and starts the intro script. The intro ends at its last key, or on a skip:
 * any key, any pointer press on the player, the "Skip intro" button, or `window.__it3dIntro.skip()`
 * (tools). Then the camera mode goes back to the page's choice from before, the film to the frame
 * it was on, and playback runs. A script stopped by anything else (a scrub, a seek, a camera
 * choice) only puts the camera mode back.
 *
 * The film is frozen for the intro at the frame the page opened on (the playback start,
 * `playbackStart.ts`): every track opens at frames 0 to 2 and stands frozen at its spawn through
 * the pre-match stretch, so the players are drawn at their spawns, as the film has them. Whether
 * the game draws players during its flyby is OPEN (Library map-intro-cameras.md); nothing is
 * hidden until that is settled. The page hides the HUD while it plays.
 *
 * Only HTML is added (the button): the intro uses the existing camera and draws nothing new.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import { publishAppState } from '../../../lib/appState'
import type { CameraMode3d } from '../scene3d/replayScene3d'
import { scriptPlayback, startScript, stopScript, useCameraScriptHost } from '../scene3d/cameraScriptStore'
import type { CameraScript } from '../scene3d/cameraScript3d'
import { compileMapIntro, type IntroCamera } from './mapIntro'
import { frameToMs } from '../../../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'

declare global {
  interface Window {
    /**
     * The map intro, for tools: `skip()` ends a playing intro, or stops one from starting this
     * open; `replay()` plays it again from its first camera (`theater.mjs intro`), false when the
     * map has none; `time()` is the playing intro's script ms, null when none plays.
     */
    __it3dIntro?: { skip: () => void; playing: () => boolean; replay: () => Promise<boolean>; time: () => number | null }
  }
}

/** How often a playing intro is checked for its end or an outside stop (ms). */
const INTRO_WATCH_MS = 100

export interface MapIntroDeps {
  matchId: string
  /** The match document: the frame the intro freezes on, in document ms. */
  doc: ReplayDocumentReady
  /** The viewer is held (the match is not ready yet): the intro waits. */
  held: boolean
  /** The setting and the page allow an intro this open (a stored match, not a resumed one). */
  enabled: boolean
  camera: { mode: CameraMode3d; setMode: (mode: CameraMode3d) => void }
  frameRef: { current: number }
  /** Whether the film plays now: the intro hands this state back when it ends or is skipped. */
  playing: boolean
  showFrame: (frame: number) => void
  setPlaying: (on: boolean) => void
  /** The player element: a pointer press on it skips. */
  scopeRef: RefObject<HTMLElement | null>
}

export interface MapIntro {
  playing: boolean
  skip: () => void
}

export function useMapIntro({ matchId, doc, held, enabled, camera, frameRef, playing: filmPlaying, showFrame, setPlaying, scopeRef }: MapIntroDeps): MapIntro {
  const docRef = useRef(doc)
  docRef.current = doc
  const filmPlayingRef = useRef(filmPlaying)
  filmPlayingRef.current = filmPlaying
  const host = useCameraScriptHost()
  const [playing, setIntroPlaying] = useState(false)
  const cameraRef = useRef(camera)
  cameraRef.current = camera
  const showFrameRef = useRef(showFrame)
  showFrameRef.current = showFrame
  const setPlayingRef = useRef(setPlaying)
  setPlayingRef.current = setPlaying
  // Once per open: set when the fetch starts, or when a skip comes first.
  const done = useRef(false)
  const mounted = useRef(true)
  const intro = useRef<{ script: CameraScript; mode: CameraMode3d; frame: number; wasPlaying: boolean } | null>(null)

  const finish = useCallback((how: 'end' | 'skip' | 'outside') => {
    done.current = true
    const run = intro.current
    if (run === null) return
    intro.current = null
    if (scriptPlayback()?.script === run.script) stopScript()
    cameraRef.current.setMode(run.mode)
    if (how !== 'outside') {
      showFrameRef.current(run.frame)
      // The play state it found: playing on a fresh open (the page plays at ready), paused when a
      // tool replays it on a paused film.
      setPlayingRef.current(run.wasPlaying)
    }
    if (mounted.current) setIntroPlaying(false)
  }, [])
  const skip = useCallback(() => finish('skip'), [finish])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // The compiled intro of this open, kept for `replay()`.
  const compiled = useRef<CameraScript | null>(null)
  const load = useCallback(async (): Promise<CameraScript | null> => {
    const r = await fetch(`/api/matches/${encodeURIComponent(matchId)}/intro-cameras`)
    const body = (r.ok ? await r.json() : null) as { cameras?: IntroCamera[] } | null
    compiled.current = compileMapIntro(body?.cameras ?? [], matchId, frameToMs(frameRef.current, docRef.current))
    return compiled.current
  }, [matchId, frameRef])
  const begin = useCallback((script: CameraScript) => {
    intro.current = { script, mode: cameraRef.current.mode, frame: frameRef.current, wasPlaying: filmPlayingRef.current }
    startScript(script, 0)
    cameraRef.current.setMode('free')
    setPlayingRef.current(true)
    setIntroPlaying(true)
  }, [frameRef])

  useEffect(() => {
    if (held || !enabled || host === null || done.current) return
    done.current = true
    load()
      .then((script) => {
        if (!mounted.current || intro.current !== null) return
        // Nothing to play, or something else already drives the camera.
        if (script === null || scriptPlayback() !== null) return
        begin(script)
      })
      .catch((e: unknown) => console.warn('it3d: map intro not played', e))
  }, [held, enabled, host, load, begin])

  const replay = useCallback(async (): Promise<boolean> => {
    if (intro.current !== null) finish('skip')
    const script = compiled.current ?? (await load())
    if (script === null || !mounted.current) return false
    if (scriptPlayback() !== null) stopScript()
    begin(script)
    return true
  }, [finish, load, begin])

  // While it plays: its end, an outside stop, and the skips.
  useEffect(() => {
    if (!playing) return
    const watch = window.setInterval(() => {
      const run = intro.current
      if (run === null) return
      const pb = scriptPlayback()
      if (pb === null || pb.script !== run.script) finish('outside')
      else if (pb.sMs >= pb.clock.lengthMs) finish('end')
    }, INTRO_WATCH_MS)
    const onKey = (e: KeyboardEvent) => {
      // The key that skips does nothing else (a space would pause the film it hands back).
      e.preventDefault()
      e.stopPropagation()
      finish('skip')
    }
    const onPointer = () => finish('skip')
    const scope = scopeRef.current
    window.addEventListener('keydown', onKey, { capture: true })
    scope?.addEventListener('pointerdown', onPointer, { capture: true })
    return () => {
      window.clearInterval(watch)
      window.removeEventListener('keydown', onKey, { capture: true })
      scope?.removeEventListener('pointerdown', onPointer, { capture: true })
    }
  }, [playing, finish, scopeRef])

  // Leaving the match ends a playing intro (its script is stopped by the page's own unmount).
  useEffect(() => () => { intro.current = null }, [])

  useEffect(() => {
    publishAppState({ intro: playing ? 'playing' : null })
  }, [playing])
  useEffect(() => {
    const api = {
      skip,
      replay,
      playing: () => intro.current !== null,
      time: () => {
        const run = intro.current
        const pb = scriptPlayback()
        return run !== null && pb !== null && pb.script === run.script ? pb.sMs : null
      },
    }
    window.__it3dIntro = api
    return () => {
      if (window.__it3dIntro === api) delete window.__it3dIntro
      publishAppState({ intro: null })
    }
  }, [skip, replay])

  return { playing, skip }
}
