// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useScrubMotion — the player's glides and shuttle (the rules are `scrubMotion.ts`).
 *
 * While a glide or a shuttle runs this hook owns the film frame: it runs its own animation-frame
 * loop, writes `frameRef` and the frame store, and keeps the sound cursor placed (silent: the
 * caller holds the transport's sound stopped while `active`, and suspends the ordinary playback
 * loop). When a glide lands, playback goes on from there if the film was playing; a paused film
 * stays paused at the target.
 *
 * SCHEDULES EXACTLY ONE FRAME AT A TIME, like `usePlaybackLoop` (see its header for why a second
 * schedule freezes the tab). The loop is started by `begin` and not by an effect on `active`: a
 * drag's next move can arrive between a landing and React's render of it, `active` then never
 * changes, and an effect would leave the new glide with no loop.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { scriptPlayback, stopScript } from '../features/match-replay/scene3d/cameraScriptStore'
import { cancelFrame, requestFrame } from '../lib/frameClock'
import { createFrameStore, type PlaybackFrameStore } from './playbackFrameStore'
import { glideStep, shuttlePress, tooFarToGlide, GLIDE_TUNING, type GlideTuning } from './scrubMotion'

export interface ScrubMotionDeps {
  frameCount: number
  fps: number
  frameRef: { current: number }
  setFrame: (frame: number) => void
  playing: boolean
  setPlaying: (playing: boolean) => void
  /** Places the sound cursor at a doc ms without playing anything (`useReplaySound().seek`). */
  soundSeek: (ms: number) => void
  /** The inclusive frames the page keeps to; every glide, cut and shuttle stays inside. Absent or
   *  null: the whole film. */
  range?: { f0: number; f1: number } | null
  /** The film stands still for now (a video export draws it): a running motion ends, a glide is a
   *  cut and the shuttle does nothing. */
  still?: boolean
  tuning?: GlideTuning
}

export interface ScrubMotion {
  /** A glide or a shuttle is running: the ordinary playback loop and its sound must stand down. */
  active: boolean
  /** Plays toward this frame however far it is (a drag); replaces a running shuttle. */
  glideTo: (frame: number) => void
  /** A click or a key seek: plays toward this frame, or cuts there when it is too far
   *  (`tooFarToGlide`, from where the picture is now). */
  seekTo: (frame: number) => void
  /** Moves the picture at once; stops any motion. */
  cut: (frame: number) => void
  /** One press backward (-1, the J key) or forward (1, the L key). */
  shuttle: (dir: -1 | 1) => void
  /** Stops any motion where the picture is; ordinary playback keeps its playing state. */
  cancel: () => void
  /** The frame the picture is headed for: the running glide's target, else where it is. */
  heading: () => number
  /** Where a glide is headed, in frames; -1 when no glide runs (for the timeline's ghost head). */
  target: PlaybackFrameStore
  /** The signed rate the picture runs at during a motion, in x to a tenth; 0 without one. */
  rate: PlaybackFrameStore
}

export function useScrubMotion(deps: ScrubMotionDeps): ScrubMotion {
  const target = useMemo(() => createFrameStore(-1), [])
  const rate = useMemo(() => createFrameStore(0), [])
  const [active, setActive] = useState(false)
  // The loop reads the page's current values each tick, and the commands below keep one identity.
  const live = useRef(deps)
  live.current = deps
  // The motion itself: a glide's goal, or a shuttle's rate, and the loop's one pending frame.
  const goal = useRef<number | null>(null)
  const shuttleRate = useRef(0)
  const raf = useRef<number | null>(null)
  const prev = useRef(0)

  const commands = useMemo(() => {
    const bounds = () => {
      const { frameCount, range } = live.current
      const end = Math.max(0, frameCount - 1)
      const lo = Math.min(end, Math.max(0, range?.f0 ?? 0))
      return { lo, hi: Math.min(end, Math.max(lo, range?.f1 ?? end)) }
    }
    const clamp = (frame: number) => {
      const { lo, hi } = bounds()
      return Math.min(hi, Math.max(lo, frame))
    }
    const place = (frame: number) => {
      const { frameRef, soundSeek, fps, setFrame } = live.current
      frameRef.current = frame
      soundSeek(frame * 1000 / fps)
      setFrame(Math.round(frame))
    }
    const finish = () => {
      if (raf.current !== null) cancelFrame(raf.current)
      raf.current = null
      goal.current = null
      shuttleRate.current = 0
      target.set(-1)
      rate.set(0)
      setActive(false)
    }
    const step = (now: number) => {
      raf.current = null
      // A camera script started since (the motion stopped any older one): it owns the film now.
      if (scriptPlayback() !== null) { finish(); return }
      const { frameRef, fps, tuning = GLIDE_TUNING } = live.current
      const dt = Math.min(0.1, Math.max(0, (now - prev.current) / 1000))
      prev.current = now
      if (goal.current !== null) {
        const s = glideStep(frameRef.current, clamp(goal.current), dt, fps, tuning)
        place(s.pos)
        if (s.landed) { finish(); return }
        rate.set(Math.round(s.rate * 10) / 10)
      } else {
        const r = shuttleRate.current
        const { lo, hi } = bounds()
        const next = clamp(frameRef.current + r * fps * dt)
        place(next)
        // A shuttle stops at either end, paused there.
        if (r === 0 || (r < 0 && next <= lo) || (r > 0 && next >= hi)) { finish(); return }
        rate.set(r)
      }
      raf.current = requestFrame(step)
    }
    const begin = () => {
      // The user's own motion stops a playing camera script.
      if (scriptPlayback() !== null) stopScript()
      setActive(true)
      if (raf.current !== null) return
      prev.current = performance.now()
      raf.current = requestFrame(step)
    }
    const cut = (frame: number) => {
      if (scriptPlayback() !== null) stopScript()
      finish()
      place(clamp(frame))
    }
    const glideTo = (frame: number) => {
      if (live.current.still) { cut(frame); return }
      shuttleRate.current = 0
      goal.current = clamp(frame)
      target.set(Math.round(goal.current))
      begin()
    }
    const seekTo = (frame: number) => {
      const { frameRef, fps, tuning } = live.current
      if (tooFarToGlide(frameRef.current, clamp(frame), fps, tuning)) cut(frame)
      else glideTo(frame)
    }
    const shuttle = (dir: -1 | 1) => {
      const { still, playing, setPlaying } = live.current
      if (still) return
      const next = shuttlePress({ shuttle: shuttleRate.current, playing }, dir)
      setPlaying(next.playing)
      if (next.shuttle === 0) { finish(); return }
      goal.current = null
      target.set(-1)
      shuttleRate.current = next.shuttle
      begin()
    }
    const heading = () => goal.current ?? live.current.frameRef.current
    return { glideTo, seekTo, cut, shuttle, cancel: finish, heading }
  }, [target, rate])

  const still = deps.still ?? false
  useEffect(() => { if (still) commands.cancel() }, [still, commands])
  const stopLoop = useCallback(() => {
    if (raf.current !== null) cancelFrame(raf.current)
    raf.current = null
  }, [])
  useEffect(() => stopLoop, [stopLoop])

  return { active, target, rate, ...commands }
}
