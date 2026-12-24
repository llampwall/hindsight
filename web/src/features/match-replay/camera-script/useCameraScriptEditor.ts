// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useCameraScriptEditor.ts — THE STATE AND ACTIONS of the camera panel (docs/design/camera-scripts.md,
 * unit 4b-1). One hook that owns the script list, the script being edited, its saved copy, the
 * capture anchors, the panel's script-time cursor, and every panel action: open/create/save/delete,
 * capture a key from the free camera, seek a key as a preview, play and stop, and the key-list
 * edits (all through the pure model in `cameraScriptModel.ts`). It lives in the page, not the
 * panel, so closing the panel keeps the edits. A script set on the camera (previewed while the
 * page is paused, or playing with it) is `previewing`/`scriptPlaying`; edits to the script while
 * one is set are re-started on the camera at the same script time so the preview shows them.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  addHold as addHoldModel,
  captureKey,
  faceCameraHeading,
  insertKey,
  isDirty,
  isFrozenAt,
  newCameraScript,
  newHold,
  objectName,
  removeKey,
  removeHold as removeHoldModel,
  replaceKey,
  scriptTimeNow,
  setFreezeAt as setFreezeAtModel,
  slugScriptName,
  suggestScriptName,
  updateKey,
  updateHold as updateHoldModel,
  type KeyOpResult,
  type LookAnchor,
  type PosAnchor,
} from './cameraScriptModel'
import {
  deleteCameraScript,
  fetchCameraScript,
  listCameraScripts,
  listPoses,
  saveCameraScript,
  type CameraScriptSummary,
  type PoseSummary,
} from './cameraScriptApi'
import {
  scriptDocFrame,
  scriptPlayback,
  startScript,
  stopScript,
  useCameraScriptHost,
  useScriptPlayback,
} from '../scene3d/cameraScriptStore'
import { scriptClockOf, type CameraKey, type CameraPace, type CameraScript, type PovMode } from '../scene3d/cameraScript3d'
import { addPov, keysInside, removePov, retimePov, setPovMode, setPovPlayer, type PovOpResult } from '../scene3d/cameraScriptPovs'
import type { Hold } from '../scene3d/hold3d'
import type { CameraMode3d } from '../scene3d/replayScene3d'
import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'
import { formatClock, frameToMs } from '../../../lib/replay/replayLogic'
import {
  applyEventShot,
  clipNameOf,
  clipObjectOf,
  EVENT_CLIP_LEAD_MS,
  EVENT_CLIP_SEARCH_MS,
  EVENT_CLIP_TAIL_MS,
  nearestClipEvent,
} from './eventShot'
import { fetchLedger, type LedgerEvent } from '../export/renderCoverage'
import { answered } from '../scene3d/drawThread/answered'
import { blockedMoves, type BlockedMove } from './pathCheck'

const NAME_RE = /^[a-z0-9_-]{1,64}$/

/** The inputs to `useCameraScriptEditor`; all of them come from the page that hosts the panel. */
export interface UseCameraScriptEditorArgs {
  matchId: string
  doc: ReplayDocumentReady
  /** The film frame the page is drawing. */
  frameRef: { current: number }
  playing: boolean
  setPlaying: (playing: boolean) => void
  cameraMode: CameraMode3d
  setCameraMode: (mode: CameraMode3d) => void
  /** Moves the film to a frame WITHOUT stopping a script that is set on the camera. */
  showFrame: (frame: number) => void
}

/** The panel's state and actions, as one bundle. */
export interface CameraScriptEditor {
  scripts: CameraScriptSummary[]
  loading: boolean
  error: string | null
  /** A short line for the panel (e.g. "Saved", "Player not in the film here: key pinned to the world"). */
  notice: string | null
  script: CameraScript | null
  /** Dirty against the last saved or loaded copy; a new unsaved script is dirty once it has a key. */
  dirty: boolean
  posAnchor: PosAnchor
  setPosAnchor: (anchor: PosAnchor) => void
  lookAnchor: LookAnchor
  setLookAnchor: (anchor: LookAnchor) => void
  fovMode: 'base' | 'capture'
  setFovMode: (mode: 'base' | 'capture') => void
  /** The panel's own cursor in script ms (see `scriptTimeNow`). */
  cursorMs: number
  /** A script is set on the camera while the page is paused. */
  previewing: boolean
  /** A script is set on the camera and the page is playing. */
  scriptPlaying: boolean
  /** There is a script, a host is registered, and the camera mode is free. */
  canCapture: boolean
  /** The orbit camera is on a framed event and a script is open: ddEventShot can write its sweep. */
  canEventShot: boolean
  hasHost: boolean
  scriptSaved: boolean
  confirmingDelete: boolean
  refresh: () => void
  open: (name: string) => Promise<void>
  /** Starts a new script named from the typed text (slugged; empty takes `suggestedName()`).
   * False when refused, with the reason in `error`: the panel then keeps the typed text. */
  create: (name: string) => boolean
  /** A default name for a new script, from the film time ("shot-1m36"), unique in the match. */
  suggestedName: () => string
  save: () => Promise<void>
  /** Two-step: the first call arms the confirm, the second deletes on the server. */
  remove: () => Promise<void>
  cancelDelete: () => void
  play: () => void
  /** Stops a script set on the camera, taking its script time into the cursor. */
  stop: () => void
  addKey: () => void
  /** Writes a sweep around the framed event into the script (`eventShot`): three keys, a cut first. */
  addEventShot: () => void
  /** One click to a short shot: the kill or medal nearest the playhead, swept in three keys over
   * 6 s on the free camera, its own script when nothing unsaved is open, then played. */
  shotFromEvent: () => Promise<void>
  /** A 3D host that can frame an event is registered (Shot from event can run). */
  canShotFromEvent: boolean
  goToKey: (i: number) => void
  setKeyFromCamera: (i: number) => void
  updateKey: (i: number, patch: Partial<Pick<CameraKey, 'ease' | 'fov' | 'roll' | 't'>>) => void
  deleteKey: (i: number) => void
  /** Sets the script's run timing: 'even' (one speed) or 'keys' (each key at its own time). */
  setPace: (pace: CameraPace) => void
  /** The pose catalog (idle, emote, stance clips); empty when the game is not installed. */
  poses: PoseSummary[]
  /** Adds a hold for `xuid` at the current script time with the documented defaults; the
   * default clip is the first emote of the pose catalog, else 'combat:rifle:idle'. */
  addHold: (xuid: string) => void
  /** Applies `patch` to the hold at `index`; a re-sort of the holds is kept. */
  updateHold: (i: number, patch: Partial<Omit<Hold, 'xuid'>> & { xuid?: string }) => void
  /** Removes the hold at `index`. */
  removeHold: (i: number) => void
  /** Sets the hold's `at` to the current script time (Hold here). */
  holdHere: (i: number) => void
  /** Sets the hold's `heading` so the player faces the free camera's current position. */
  faceCamera: (i: number) => void
  /** Freezes (or unfreezes) the world at the hold's `at`: a rate-0 entry in the script clock. */
  setFreeze: (i: number, frozen: boolean) => void
  /** The script's clock has a rate-0 entry at the hold's `at`. */
  frozen: (i: number) => boolean
  /** Starts adding a player segment at the playhead, on `xuid` (the followed player by
   * default). When the span would cover keys, this only arms `pendingPov` and asks the panel to
   * choose move/drop/cancel (`resolvePendingPov`); with no keys covered it adds immediately. */
  requestAddPov: (xuid: string, mode: PovMode) => void
  /** The pending add-segment choice ("N keys inside: move them out / drop them / cancel"), or
   * null when there is none. */
  pendingPov: { xuid: string; mode: PovMode; count: number } | null
  /** Resolves `pendingPov`: 'move' or 'drop' adds the segment that way, 'cancel' clears it. */
  resolvePendingPov: (choice: 'move' | 'drop' | 'cancel') => void
  retimePov: (i: number, edge: 'from' | 'to', at: number) => void
  setPovMode: (i: number, mode: PovMode) => void
  setPovPlayer: (i: number, xuid: string) => void
  removePov: (i: number) => void
  /** The playhead in script ms, for a segment's "set to playhead" buttons. */
  playheadMs: () => number
  /** Per key, the move after it that passes through or behind the map (`pathCheck`), else null. */
  blocked: (BlockedMove | null)[]
}

export function useCameraScriptEditor({
  matchId,
  doc,
  frameRef,
  playing,
  setPlaying,
  cameraMode,
  setCameraMode,
  showFrame,
}: UseCameraScriptEditorArgs): CameraScriptEditor {
  const [scripts, setScripts] = useState<CameraScriptSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [script, setScript] = useState<CameraScript | null>(null)
  const [savedCopy, setSavedCopy] = useState<CameraScript | null>(null)
  const [posAnchor, setPosAnchor] = useState<PosAnchor>({ kind: 'world' })
  const [lookAnchor, setLookAnchor] = useState<LookAnchor>({ kind: 'orbit' })
  const [fovMode, setFovMode] = useState<'base' | 'capture'>('base')
  const [cursorMs, setCursorMs] = useState(0)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [poses, setPoses] = useState<PoseSummary[]>([])
  const [pendingPov, setPendingPov] = useState<{ at: number; xuid: string; mode: PovMode; count: number } | null>(null)

  const host = useCameraScriptHost()
  const playback = useScriptPlayback()

  const previewing = playback !== null && !playing
  const scriptPlaying = playback !== null && playing
  const canCapture = script !== null && host !== null && (cameraMode === 'free' || cameraMode === 'orbit')
  const canEventShot = script !== null && host?.eventShot !== undefined && cameraMode === 'orbit'
  const dirty =
    script === null ? false : savedCopy === null ? script.keys.length > 0 || (script.povs?.length ?? 0) > 0 || script.version === 2 : isDirty(savedCopy, script)

  const refresh = useCallback((): void => {
    setLoading(true)
    listCameraScripts(matchId)
      .then(setScripts)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false))
  }, [matchId])

  useEffect(() => {
    refresh()
  }, [refresh])

  // The pose catalog is loaded once on mount; a 503 (game not installed) already resolves to
  // [], so a rejection here is a real failure and goes to `error`.
  useEffect(() => {
    listPoses()
      .then(setPoses)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [])

  // `scriptPlayback` is read at the moment each action is called (not from the render): actions
  // act on the store as it is, and a re-render follows (start/stop notify the subscribers).
  /** Stops a script set on the camera: its script time becomes the cursor, the page stops if it
   * was playing. A no-op with none set. */
  const stop = useCallback((): void => {
    const pb = scriptPlayback()
    if (pb === null) return
    setCursorMs(pb.sMs)
    stopScript()
    if (playing) setPlaying(false)
  }, [playing, setPlaying])

  const open = useCallback(
    async (name: string): Promise<void> => {
      try {
        const s = await fetchCameraScript(matchId, name)
        stopScript()
        setScript(s)
        setSavedCopy(s)
        setCursorMs(0)
        setError(null)
        setNotice(null)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      }
    },
    [matchId],
  )

  const suggestedName = useCallback(
    (): string => suggestScriptName(frameToMs(frameRef.current, doc), scripts.map((s) => s.name)),
    [frameRef, doc, scripts],
  )

  const create = useCallback(
    (typed: string): boolean => {
      // An empty field takes the suggested name; any other text is made a valid name ("Kill
      // Clip" is "kill-clip"), so only text with no letter or digit, or a taken name, is refused.
      const name = typed.trim() === '' ? suggestedName() : slugScriptName(typed)
      if (!NAME_RE.test(name)) {
        setError('A name needs at least one letter or digit')
        return false
      }
      if (scripts.some((s) => s.name === name)) {
        setError(`A script named '${name}' already exists`)
        return false
      }
      setScript(newCameraScript(matchId, name))
      setSavedCopy(null)
      setCursorMs(0)
      setConfirmingDelete(false)
      setError(null)
      setNotice(null)
      return true
    },
    [matchId, scripts, suggestedName],
  )

  const save = useCallback(async (): Promise<void> => {
    if (script === null) return
    try {
      await saveCameraScript(script)
      setSavedCopy(script)
      setNotice('Saved')
      setError(null)
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [script, refresh])

  const remove = useCallback(async (): Promise<void> => {
    if (script === null) return
    if (!confirmingDelete) {
      setConfirmingDelete(true)
      return
    }
    try {
      await deleteCameraScript(matchId, script.name)
      setConfirmingDelete(false)
      setScript(null)
      setSavedCopy(null)
      setCursorMs(0)
      setNotice(null)
      setError(null)
      refresh()
    } catch (e) {
      setConfirmingDelete(false)
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [script, confirmingDelete, matchId, refresh])

  const cancelDelete = useCallback((): void => setConfirmingDelete(false), [])

  const play = useCallback((): void => {
    if (script === null || (script.keys.length === 0 && (script.povs?.length ?? 0) === 0)) return
    if (cameraMode !== 'free') setCameraMode('free')
    // The shot is the script's range, first key to last: Play starts at the first key, or
    // resumes at the cursor when a Stop or a Go to left it strictly inside the range. The
    // playback loop stops at the last key.
    const { startMs, lengthMs } = scriptClockOf(script)
    const from = cursorMs > startMs && cursorMs < lengthMs ? cursorMs : startMs
    startScript(script, from)
    const pb = scriptPlayback()
    if (pb !== null) showFrame(scriptDocFrame(pb, doc))
    setPlaying(true)
  }, [script, cameraMode, setCameraMode, cursorMs, doc, showFrame, setPlaying])

  const addKey = useCallback((): void => {
    if (script === null) return
    if (host === null || (cameraMode !== 'free' && cameraMode !== 'orbit')) {
      setError('The camera must be on Free or Orbit to capture a key')
      return
    }
    const pb = scriptPlayback()
    if (pb !== null) stop()
    // The stop takes the script's time into the cursor; `scriptTimeNow` only reads the cursor
    // for a clocked script (without one it acts at the film frame), so pass the stopped time.
    const t = scriptTimeNow({ script, frame: frameRef.current, doc, cursorMs: pb !== null ? pb.sMs : cursorMs })
    const { key, fellBack } = captureKey({
      t,
      capture: host.capture(),
      pos: posAnchor,
      look: lookAnchor,
      subject: (xuid: string) => host.subjectAt(xuid, frameRef.current),
      fov: fovMode,
    })
    const res = insertKey(script, key)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setScript(res.script)
    if (fellBack) setNotice('Player not in the film here: key pinned to the world')
  }, [script, host, cameraMode, posAnchor, lookAnchor, fovMode, cursorMs, frameRef, doc, stop])

  /** addEventShot writes the orbit's sweep around the event it is framed on into the script (`eventShot`). */
  const addEventShot = useCallback(async (): Promise<void> => {
    if (script === null) return
    const shot = await answered(() => host?.eventShot?.() ?? null)
    if (shot === null) {
      setError('Frame an event first: the event finder with Frame on puts the orbit camera on it')
      return
    }
    if (scriptPlayback() !== null) stop()
    const res = applyEventShot(script, shot)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setScript(res.script)
    setError(null)
    setNotice(`Event shot: 3 keys around ${formatClock(shot.eventMs)}${shot.object ? ', riding ' + objectName(shot.object, (x) => x) : ''}`)
  }, [script, host, stop])

  /**
   * shotFromEvent: the one-click short shot. The kill or medal nearest the playhead (within
   * EVENT_CLIP_SEARCH_MS, from the match ledger) is framed by the orbit camera (`frameEvent`, the
   * event finder's own framing) and its sweep (`eventShot`) written as three keys from
   * EVENT_CLIP_LEAD_MS before the event to EVENT_CLIP_TAIL_MS after it, riding the player. With no
   * script, or an empty one, or a saved one, the shot gets a new script of its own named after the
   * event; an open script with unsaved keys takes it as its own shot (a cut first). Then it plays.
   */
  const shotFromEvent = useCallback(async (): Promise<void> => {
    if (host === null || host.frameEvent === undefined || host.eventShot === undefined) {
      setError('The 3D view is not ready for an event shot')
      return
    }
    const nowMs = frameToMs(frameRef.current, doc)
    let event: LedgerEvent | null = null
    try {
      const ledger = await fetchLedger(matchId, Math.max(0, nowMs - EVENT_CLIP_SEARCH_MS), nowMs + EVENT_CLIP_SEARCH_MS)
      event = nearestClipEvent(ledger.events, nowMs)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return
    }
    if (event === null || event.pos === undefined) {
      setError('No kill or medal within 15 s of the playhead: move the playhead near one')
      return
    }
    if (scriptPlayback() !== null) stop()
    host.frameEvent(event.pos.x, event.pos.y, event.pos.z, { ms: event.ms, object: clipObjectOf(event) })
    const shot = await answered(() => host.eventShot!())
    if (shot === null) {
      setError('The camera could not frame that event')
      return
    }
    const ownScript = script === null || script.keys.length === 0 || !dirty
    let base: CameraScript
    if (ownScript) {
      const taken = scripts.map((s) => s.name)
      const stem = clipNameOf(event.kind, event.ms)
      let name = stem
      for (let n = 2; taken.includes(name); n++) name = `${stem}-${n}`
      base = script !== null && script.keys.length === 0 ? { ...script } : newCameraScript(matchId, name)
    } else {
      base = script
    }
    // A kill's victim is gone after the kill: the keys from the kill on hold the camera's place there.
    const res = applyEventShot(base, shot, { leadMs: EVENT_CLIP_LEAD_MS, tailMs: EVENT_CLIP_TAIL_MS, endsLife: event.kind === 'kill' })
    if (!res.ok) {
      setError(res.error)
      return
    }
    if (ownScript && base !== script) {
      setSavedCopy(null)
      setConfirmingDelete(false)
    }
    setScript(res.script)
    setError(null)
    const who = event.kind === 'kill' ? event.target?.gamertag : event.actor?.gamertag
    setNotice(`Shot from the ${event.kind === 'kill' ? 'kill' : (event.type ?? 'medal')} at ${formatClock(event.ms)}${who ? ', on ' + who : ''}`)
    // Play it from its first key, on the free camera.
    if (cameraMode !== 'free') setCameraMode('free')
    const from = Math.max(0, shot.eventMs - EVENT_CLIP_LEAD_MS) // the shot's first key
    setCursorMs(from)
    startScript(res.script, from)
    const pb = scriptPlayback()
    if (pb !== null) showFrame(scriptDocFrame(pb, doc))
    setPlaying(true)
  }, [host, frameRef, doc, matchId, script, dirty, scripts, stop, cameraMode, setCameraMode, showFrame, setPlaying])

  /** Applies a script edit (keys, holds, clock) through the model; an error goes to `error`,
   * and an edit made while a script is set on the camera is re-started on it at the same
   * script time. */
  const applyScriptChange = useCallback(
    (op: KeyOpResult): void => {
      if (!op.ok) {
        setError(op.error)
        return
      }
      const pb = scriptPlayback()
      setScript(op.script)
      if (pb !== null) startScript(op.script, pb.sMs)
    },
    [],
  )

  const goToKey = useCallback(
    (i: number): void => {
      if (script === null || i < 0 || i >= script.keys.length) return
      const t = script.keys[i].t
      stop()
      if (cameraMode !== 'free') setCameraMode('free')
      setCursorMs(t)
      startScript(script, t)
      const pb = scriptPlayback()
      if (pb !== null) showFrame(scriptDocFrame(pb, doc))
    },
    [script, cameraMode, setCameraMode, doc, showFrame, stop],
  )

  const setKeyFromCamera = useCallback(
    (i: number): void => {
      if (script === null) return
      if (host === null || cameraMode !== 'free') {
        setError('The camera must be in free flight to capture a key')
        return
      }
      if (i < 0 || i >= script.keys.length) return
      const original = script.keys[i]
      const pb = scriptPlayback()
      if (pb !== null) stop()
      const { key } = captureKey({
        t: original.t,
        capture: host.capture(),
        pos: posAnchor,
        look: lookAnchor,
        subject: (xuid: string) => host.subjectAt(xuid, frameRef.current),
        fov: fovMode,
      })
      // Keep the key's own ease, fov and roll; only a 'capture' fov re-captures the field.
      const merged: CameraKey = { t: key.t, pos: key.pos, look: key.look, ease: original.ease }
      const fov = fovMode === 'capture' ? key.fov : original.fov
      if (fov !== undefined) merged.fov = fov
      if (original.roll !== undefined) merged.roll = original.roll
      applyScriptChange(replaceKey(script, i, merged))
    },
    [script, host, cameraMode, posAnchor, lookAnchor, fovMode, frameRef, stop, applyScriptChange],
  )

  const updateKeyAction = useCallback(
    (i: number, patch: Partial<Pick<CameraKey, 'ease' | 'fov' | 'roll' | 't'>>): void => {
      if (script === null) return
      applyScriptChange(updateKey(script, i, patch))
    },
    [script, applyScriptChange],
  )

  const setPace = useCallback(
    (pace: CameraPace): void => {
      if (script === null) return
      applyScriptChange({ ok: true, script: { ...script, pace } })
    },
    [script, applyScriptChange],
  )

  const deleteKey = useCallback(
    (i: number): void => {
      if (script === null) return
      applyScriptChange(removeKey(script, i))
    },
    [script, applyScriptChange],
  )

  const addHold = useCallback(
    (xuid: string): void => {
      if (script === null) return
      const pb = scriptPlayback()
      if (pb !== null) stop()
      // As in addKey: a stopped playback puts its time in the cursor, and a clocked script
      // acts at the cursor, so pass the stopped time.
      const at = scriptTimeNow({ script, frame: frameRef.current, doc, cursorMs: pb !== null ? pb.sMs : cursorMs })
      const clip = poses.find((p) => p.kind === 'emote')?.id ?? 'combat:rifle:idle'
      applyScriptChange(addHoldModel(script, newHold(xuid, at, clip)))
    },
    [script, poses, cursorMs, frameRef, doc, stop, applyScriptChange],
  )

  const updateHoldAction = useCallback(
    (i: number, patch: Partial<Omit<Hold, 'xuid'>> & { xuid?: string }): void => {
      if (script === null) return
      applyScriptChange(updateHoldModel(script, i, patch))
    },
    [script, applyScriptChange],
  )

  const removeHoldAction = useCallback(
    (i: number): void => {
      if (script === null) return
      applyScriptChange(removeHoldModel(script, i))
    },
    [script, applyScriptChange],
  )

  const holdHere = useCallback(
    (i: number): void => {
      if (script === null) return
      const pb = scriptPlayback()
      if (pb !== null) stop()
      const at = scriptTimeNow({ script, frame: frameRef.current, doc, cursorMs: pb !== null ? pb.sMs : cursorMs })
      applyScriptChange(updateHoldModel(script, i, { at }))
    },
    [script, cursorMs, frameRef, doc, stop, applyScriptChange],
  )

  const faceCamera = useCallback(
    (i: number): void => {
      if (script === null) return
      const holds = script.holds ?? []
      if (i < 0 || i >= holds.length) return
      if (host === null) {
        setError('The 3D view is not loaded')
        return
      }
      const feet = host.subjectAt(holds[i].xuid, frameRef.current)
      if (feet === null) {
        setError(`Player ${holds[i].xuid} is not in the film here`)
        return
      }
      applyScriptChange(updateHoldModel(script, i, { heading: faceCameraHeading(host.capture().position, feet) }))
    },
    [script, host, frameRef, applyScriptChange],
  )

  const setFreeze = useCallback(
    (i: number, frozen: boolean): void => {
      if (script === null) return
      const holds = script.holds ?? []
      if (i < 0 || i >= holds.length) return
      applyScriptChange(setFreezeAtModel(script, holds[i].at, frozen))
    },
    [script, applyScriptChange],
  )

  const frozen = useCallback(
    (i: number): boolean => {
      const s = script
      const holds = s?.holds ?? []
      return s !== null && i >= 0 && i < holds.length && isFrozenAt(s, holds[i].at)
    },
    [script],
  )

  /** playheadMs: the script ms the panel acts at right now (as `addKey` computes it), 0 without
   * a script. Used by the segment rows' "set to playhead" buttons and by `requestAddPov`. */
  const playheadMs = useCallback((): number => {
    if (script === null) return 0
    const pb = scriptPlayback()
    return scriptTimeNow({ script, frame: frameRef.current, doc, cursorMs: pb !== null ? pb.sMs : cursorMs })
  }, [script, frameRef, doc, cursorMs])

  const requestAddPov = useCallback(
    (xuid: string, mode: PovMode): void => {
      if (script === null) return
      if (scriptPlayback() !== null) stop()
      const at = playheadMs()
      const filmEndMs = frameToMs(doc.frameCount, doc)
      const nextPovStart = script.povs?.find((p) => p.from >= at)?.from
      const to = Math.min(nextPovStart ?? Infinity, at + 5000, filmEndMs)
      const count = keysInside(script, at, to)
      if (count > 0) {
        setPendingPov({ at, xuid, mode, count })
        return
      }
      const res = addPov(script, at, xuid, mode, { filmEndMs })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setScript(res.script)
      setError(null)
    },
    [script, doc, stop, playheadMs],
  )

  const resolvePendingPov = useCallback(
    (choice: 'move' | 'drop' | 'cancel'): void => {
      const pending = pendingPov
      if (pending === null) return
      setPendingPov(null)
      if (choice === 'cancel' || script === null) return
      const filmEndMs = frameToMs(doc.frameCount, doc)
      const res: PovOpResult = addPov(script, pending.at, pending.xuid, pending.mode, { keysInside: choice, filmEndMs })
      if (!res.ok) {
        setError(res.error)
        return
      }
      setScript(res.script)
      setError(null)
    },
    [pendingPov, script, doc],
  )

  const retimePovAction = useCallback(
    (i: number, edge: 'from' | 'to', at: number): void => {
      if (script === null) return
      applyScriptChange(retimePov(script, i, edge, at))
    },
    [script, applyScriptChange],
  )

  const setPovModeAction = useCallback(
    (i: number, mode: PovMode): void => {
      if (script === null) return
      applyScriptChange(setPovMode(script, i, mode))
    },
    [script, applyScriptChange],
  )

  const setPovPlayerAction = useCallback(
    (i: number, xuid: string): void => {
      if (script === null) return
      applyScriptChange(setPovPlayer(script, i, xuid))
    },
    [script, applyScriptChange],
  )

  const removePovAction = useCallback(
    (i: number): void => {
      if (script === null) return
      applyScriptChange(removePov(script, i))
    },
    [script, applyScriptChange],
  )

  // The path against the map, after each edit (`pathCheck`): per key, the move after it that
  // passes through or behind map geometry. Null entries without a 3D host or map surfaces.
  // A map on the draw thread answers a moment later (`checkPath`).
  const [checked, setChecked] = useState<{ script: CameraScript; moves: (BlockedMove | null)[] | null } | null>(null)
  useEffect(() => {
    if (script === null || !host?.checkPath) return
    let live = true
    host.checkPath(script).then((moves) => { if (live) setChecked({ script, moves }) }, (e: unknown) => console.warn('camera script: path not checked', e))
    return () => { live = false }
  }, [script, host])
  const blocked = useMemo((): (BlockedMove | null)[] => {
    if (script === null) return []
    if (host?.checkPath) return (checked?.script === script ? checked.moves : null) ?? script.keys.map(() => null)
    const subjects = host?.scriptSubjects?.()
    if (host === null || subjects === undefined) return script.keys.map(() => null)
    return host.withSightCast((cast) => blockedMoves(script, subjects, cast)) ?? script.keys.map(() => null)
  }, [script, host, checked])

  // When the page stops playing with the script still set (a pause, or the loop reaching the
  // script's end), the cursor takes the script time it stopped at: its length at the end.
  const wasPlaying = useRef(playing)
  useEffect(() => {
    const prev = wasPlaying.current
    wasPlaying.current = playing
    const pb = scriptPlayback()
    if (prev && !playing && pb !== null) setCursorMs(pb.sMs)
  }, [playing, playback])

  return {
    scripts,
    loading,
    error,
    notice,
    script,
    dirty,
    posAnchor,
    setPosAnchor,
    lookAnchor,
    setLookAnchor,
    fovMode,
    setFovMode,
    cursorMs,
    previewing,
    scriptPlaying,
    canCapture,
    canEventShot,
    hasHost: host !== null,
    scriptSaved: savedCopy !== null,
    confirmingDelete,
    refresh,
    open,
    create,
    suggestedName,
    save,
    remove,
    cancelDelete,
    play,
    stop,
    addKey,
    addEventShot,
    shotFromEvent,
    canShotFromEvent: host !== null && host.frameEvent !== undefined && host.eventShot !== undefined,
    goToKey,
    setKeyFromCamera,
    updateKey: updateKeyAction,
    setPace,
    deleteKey,
    poses,
    addHold,
    updateHold: updateHoldAction,
    removeHold: removeHoldAction,
    holdHere,
    faceCamera,
    setFreeze,
    frozen,
    requestAddPov,
    pendingPov: pendingPov === null ? null : { xuid: pendingPov.xuid, mode: pendingPov.mode, count: pendingPov.count },
    resolvePendingPov,
    retimePov: retimePovAction,
    setPovMode: setPovModeAction,
    setPovPlayer: setPovPlayerAction,
    removePov: removePovAction,
    playheadMs,
    blocked,
  }
}
