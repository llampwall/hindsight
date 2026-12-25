// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cameraScriptStore.ts — THE LOADED 3D SCENE'S CAMERA, lent to a camera script.
 *
 * The 3D view (`Replay3DView`, loaded on demand with three.js) registers itself here once its
 * map is ready; a camera script reads the camera's pose and the players' feet from it. Like the
 * video export's (`replay3dExportStore`), this module carries only types plus the host's shape:
 * the page's bundle does not pull in three.js just for this. One 3D view per page.
 */
import { useSyncExternalStore } from 'react'

import { msToFrames } from '../../../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'
import type { BlockedMove } from '../camera-script/pathCheck'
import type { SightCast } from './cameraSight3d'
import type { LookProbe, LookScreenPoint } from './cameraLook3d'
import type { LifeAt3d } from './tracks3d'
import { scriptClockOf, type CameraScript, type SceneObject, type ScriptClockView, type ScriptSubjects, type ScriptVec3 } from './cameraScript3d'

/** The camera's pose in GAME coordinates (z up) and its vertical field of view in degrees. */
export interface CameraScriptCapture {
  position: ScriptVec3
  target: ScriptVec3
  verticalFov: number
}

/** A player's feet in GAME coordinates (z up) and heading in game degrees at a frame. */
export interface CameraScriptSubject {
  x: number
  y: number
  z: number
  h: number
}

/** What the scene lends to a camera script. */
export interface CameraScriptHost {
  /** Sets the camera script driving the free camera, or null to stop it. */
  setScript(script: CameraScript | null): void
  /** Sets the script's current time (script ms). */
  setScriptTime(sMs: number): void
  /** The camera's pose in GAME coordinates and its vertical field of view. */
  capture(): CameraScriptCapture
  /** A player's feet in GAME coordinates and heading at a frame; null out of life. */
  subjectAt(xuid: string, frame: number): CameraScriptSubject | null
  /** Whether a player is alive at a frame and, between lives, where he fell (`ReplayScene3d.lifeAtFrame`, GAME coordinates); absent on hosts that cannot. */
  lifeAt?(xuid: string, frame: number): LifeAt3d | null
  players(): string[]
  withSightCast<T>(measure: (cast: SightCast) => T): T | null
  /** A script's path against the map (`pathCheck.blockedMoves`), where the map is not on the page; null without surfaces. */
  checkPath?(script: CameraScript): Promise<(BlockedMove | null)[] | null>
  /** The match duration of a document frame (ms). */
  frameMs: number
  /**
   * Puts the orbit camera on the event at the replay instant `event.ms`: around its film object
   * `event.object` wherever it is, else around its place in GAME coordinates (an event's `pos`);
   * absent on hosts that cannot.
   */
  frameEvent?(x: number, y: number, z: number, event?: { ms: number; object?: SceneObject }): void
  /** The orbit camera's sweep around the event it framed (`EventShot`), null when it is not on one. */
  eventShot?(): EventShot | null
  /**
   * Switches to the free camera and puts it at `pos` looking at `target` (GAME coordinates, z
   * up): a direct jump (`theater.mjs goto`), unlike the free camera's usual start behind the
   * followed player. Absent on hosts that cannot.
   */
  setFreePose?(pos: ScriptVec3, target: ScriptVec3): void
  /** `cameraLook3d`'s scene side (`ReplayScene3d.lookProbe`, `lookProject`, `lookShot`, `lookObject`); absent on hosts that cannot. */
  lookProbe?(cam: ScriptVec3, target: ScriptVec3, points: readonly ScriptVec3[], vfovDeg?: number, above?: number | null): LookProbe
  /** Hides the map over GAME height `z` for a look from above (`ReplayScene3d.cutAbove`); null shows it again. */
  cutAbove?(z: number | null): void
  lookProject?(points: readonly ScriptVec3[]): { points: LookScreenPoint[]; width: number; height: number; vfov: number; aspect: number }
  lookShot?(index: number): { from: ScriptVec3; to: ScriptVec3 } | null
  /** A tool's free-camera lens (vertical deg, `ReplayScene3d.setLens`), null restores the FOV setting's; answers the drawn field. */
  setLens?(verticalDeg: number | null): number
  /** The tool's lens now (vertical deg), null when the FOV setting's field draws. */
  lens?(): number | null
  lookObject?(object: SceneObject): ScriptVec3 | null
  /** The weapon drawn in a player's hand at the shown frame, its box's two far corners (`ReplayScene3d.lookWeapon`); null when none draws. */
  lookWeapon?(xuid: string): ScriptVec3[] | null
  /** How far (u) a player's name tag is down with his lowered head at the shown frame (`ReplayScene3d.lookPlateDrop`). */
  lookPlateDrop?(xuid: string): number
  /** The subjects a script's anchors resolve against, as the camera uses them (the panel's path check); absent on hosts that cannot. */
  scriptSubjects?(): ScriptSubjects
}

/**
 * An event shot's geometry, measured by the scene (`camera-script/eventShot`): the framed event's
 * instant (document ms), the orbit's center and the camera's three places along the sweep (GAME
 * coordinates, each in front of the walls), and the film object the orbit turns around (null on a
 * still place).
 */
export interface EventShot {
  eventMs: number
  center: ScriptVec3
  positions: [ScriptVec3, ScriptVec3, ScriptVec3]
  object: SceneObject | null
  /** The height of a body's center above the feet (u): a player object's center. */
  bodyCenter: number
}

let entry: CameraScriptHost | null = null
const listeners = new Set<() => void>()

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function snapshot(): CameraScriptHost | null {
  return entry
}

function notify(): void {
  for (const fn of listeners) fn()
}

/** The PLAYBACK state of a camera script: the script, its clock view, and the current script time (ms). */
export interface ScriptPlayback {
  script: CameraScript
  clock: ScriptClockView
  sMs: number
}

let playback: ScriptPlayback | null = null

/** Starts playback of a camera script from `fromSMs` and hands it to the registered 3D view. */
export function startScript(script: CameraScript, fromSMs = 0): void {
  playback = { script, clock: scriptClockOf(script), sMs: fromSMs }
  entry?.setScript(script)
  entry?.setScriptTime(fromSMs)
  notify()
}

/** Stops playback; the 3D view's free camera goes back to being unscripted. */
export function stopScript(): void {
  if (playback === null) return
  playback = null
  entry?.setScript(null)
  notify()
}

/**
 * Advances the script's current time (it runs every animation frame). It does NOT notify
 * subscribers: React must not re-render per frame, so it mutates `playback.sMs` in place.
 */
export function setScriptPlaybackTime(sMs: number): void {
  if (playback === null) return
  playback.sMs = sMs
  entry?.setScriptTime(sMs)
}

/** The playback state, null when no script is playing. */
export function scriptPlayback(): ScriptPlayback | null {
  return playback
}

function snapshotPlayback(): ScriptPlayback | null {
  return playback
}

/** Same read, and a re-render on start/stop only (the per-frame time advance is silent). */
export function useScriptPlayback(): ScriptPlayback | null {
  return useSyncExternalStore(subscribe, snapshotPlayback, snapshotPlayback)
}

/** The document frame a playback is showing: the film time the script's clock maps to, in frames. */
export function scriptDocFrame(p: ScriptPlayback, doc: Pick<ReplayDocumentReady, 'frameIntervalMs'>): number {
  return msToFrames(p.clock.docMsAt(p.sMs), doc)
}

/** Registers the 3D view; returns the unregister function (a no-op if another registration replaced it).
 * A script already playing is applied to the newly registered host, so it takes effect on load. */
export function registerCameraScriptHost(host: CameraScriptHost): () => void {
  entry = host
  if (playback !== null) {
    host.setScript(playback.script)
    host.setScriptTime(playback.sMs)
  }
  notify()
  return () => {
    if (entry !== host) return
    entry = null
    notify()
  }
}

/** The registered 3D view's camera-script host, `null` with no 3D map loaded. */
export function cameraScriptHost(): CameraScriptHost | null {
  return entry
}

/** Same read, and a re-render on every registration change. */
export function useCameraScriptHost(): CameraScriptHost | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
