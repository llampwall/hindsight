// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cameraScriptModel.ts — THE PURE MODEL of the camera panel (docs/design/camera-scripts.md,
 * unit 4a). Pure functions over immutable camera scripts: new-script construction, the script
 * time the panel acts at, the field-of-view conversion, turning a captured camera pose into a
 * key anchored to the world or to a player, the key-list operations (all revalidated through
 * `parseCameraScript`), the dirty state, and a short English label for a key. No scene, no
 * React; the panel and its tests are built on this.
 */
import {
  parseCameraScript,
  scriptClockOf,
  type CameraKey,
  type CameraScript,
  type ParseResult,
  type SceneObject,
  type ScriptPoint,
} from '../scene3d/cameraScript3d'
import { frameToMs } from '../../../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'
import type { CameraScriptCapture, CameraScriptSubject } from '../scene3d/cameraScriptStore'
import { HOLD_BLEND_DEFAULT_MS, HOLD_TURN_DEFAULT_MS, type Hold } from '../scene3d/hold3d'

/** A fresh, empty script: version 1, no keys, no clock (script time is document time), and an
 * even pace (one speed over each run, `CameraScript.pace`), the better default for a short shot. */
export function newCameraScript(matchId: string, name: string): CameraScript {
  return { version: 1, matchId, name, keys: [], pace: 'even' }
}

/**
 * A typed script name as a valid one (`[a-z0-9_-]`, 1 to 64): lower case, spaces and other
 * characters as single dashes, no dash at either end. "Kill Clip" is "kill-clip"; text with no
 * letter or digit gives ''.
 */
export function slugScriptName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-]+|[-]+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '')
}

/**
 * A default name for a new script: "shot-1m36" for a shot made at 1:36 of the film, with "-2",
 * "-3"... when that name is taken.
 */
export function suggestScriptName(filmMs: number, taken: readonly string[]): string {
  const total = Math.max(0, Math.floor(filmMs / 1000))
  const s = total % 60
  const stem = `shot-${Math.floor(total / 60)}m${s < 10 ? '0' : ''}${s}`
  if (!taken.includes(stem)) return stem
  for (let n = 2; ; n++) if (!taken.includes(`${stem}-${n}`)) return `${stem}-${n}`
}

/** A script's shot on the film: the document ms where it starts and ends, and its length in script ms. */
export interface ShotRange {
  fromDocMs: number
  toDocMs: number
  lengthMs: number
}

/**
 * The script's shot: its range (first key to last, `scriptClockOf`) on the film's clock, or null
 * when it has nothing to play. The panel's header reads it as "Shot 1:36 to 1:47, 11 s".
 */
export function shotRange(script: CameraScript): ShotRange | null {
  if (script.keys.length === 0 && (script.povs?.length ?? 0) === 0) return null
  const clock = scriptClockOf(script)
  return {
    fromDocMs: clock.docMsAt(clock.startMs),
    toDocMs: clock.docMsAt(clock.lengthMs),
    lengthMs: Math.max(0, clock.lengthMs - clock.startMs),
  }
}

/** A film time as m:ss (whole seconds, floored, as the transport shows it). */
export function formatFilmClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const s = total % 60
  return `${Math.floor(total / 60)}:${s < 10 ? '0' : ''}${s}`
}

/** "Shot 1:36 to 1:47, 11 s": the shot's range on the film and its length (one decimal under 10 s). */
export function formatShotRange(range: ShotRange): string {
  const sec = range.lengthMs / 1000
  const len = sec < 10 ? `${Math.round(sec * 10) / 10}` : `${Math.round(sec)}`
  return `Shot ${formatFilmClock(range.fromDocMs)} to ${formatFilmClock(range.toDocMs)}, ${len} s`
}

/** The inputs to `scriptTimeNow`: the script, the film frame being drawn, the document, and the
 * panel's own cursor in script ms. */
export interface ScriptTimeNowArgs {
  script: CameraScript
  frame: number
  doc: ReplayDocumentReady
  cursorMs: number
}

/**
 * The script time the panel acts at (when it adds a key, seeks one, and so on). Without a
 * clock, script time IS document time, so the film frame being drawn is the script time: the
 * panel follows the film's own clock (`frameToMs`). With a clock, script time is decoupled from
 * the film (the world may be slow, frozen, or fast under the camera), so the film frame no
 * longer is the script time; the panel's own cursor is, set by Go to, a script-time slider, or
 * the end of a playback.
 */
export function scriptTimeNow({ script, frame, doc, cursorMs }: ScriptTimeNowArgs): number {
  if (script.clock === undefined) return frameToMs(frame, doc)
  return cursorMs
}

/**
 * gameFovOfVertical is the inverse of `verticalFovOf` (`model/fovLogic.ts`): it gives the game
 * field setting in degrees (a 4:3 horizontal angle) that draws a VERTICAL field `verticalDeg`.
 * Inverting `verticalFovOf`: the drawn vertical is 0.785 of the camera's own vertical angle, and
 * the camera's half-field compares to the setting's half-field by tangent at a 4:3 ratio.
 * Rounded to the nearest 0.1 degree, a script `fov` (the game's own convention, a setting) round-
 * trips from the camera's drawn vertical field.
 */
export function gameFovOfVertical(verticalDeg: number): number {
  const drawnDemi = (verticalDeg * Math.PI) / 360
  const cameraDemi = drawnDemi / 0.785
  const gameDeg = (2 * Math.atan(Math.tan(cameraDemi) / 0.75) * 180) / Math.PI
  return Math.round(gameDeg * 10) / 10
}

/** The position anchor of a captured key: a world point, or a player (world-aligned or turning
 * with the player's heading). */
export type PosAnchor = { kind: 'world' } | { kind: 'player'; xuid: string; relative: 'world' | 'heading' }
/** The look anchor of a captured key: the orbit point, or a player. */
export type LookAnchor = { kind: 'orbit' } | { kind: 'player'; xuid: string }

/** The inputs to `captureKey`: the script time, the camera pose, the anchors, the subject
 * lookup, and whether the key carries the captured field of view. */
export interface CaptureKeyArgs {
  t: number
  capture: CameraScriptCapture
  pos: PosAnchor
  look: LookAnchor
  /** A player's `CameraScriptSubject` at the drawn time, or null (out of life). */
  subject: (xuid: string) => CameraScriptSubject | null
  /** 'capture' carries the camera's field of view on the key; 'base' omits it (the key uses the
   * viewer's FOV setting). */
  fov: 'capture' | 'base'
}

/** The answer of `captureKey`: the key, and whether a player anchor fell back to a world point
 * because its subject was not in the film. */
export interface CaptureKeyResult {
  key: CameraKey
  fellBack: boolean
}

/**
 * captureKey turns the captured camera pose into a key at script time `t`. A world anchor takes
 * the captured point directly. A player anchor is the captured point expressed relative to that
 * player's feet: world-aligned keeps the offset in game axes (position minus feet, all three),
 * while heading-relative puts it in the player's frame (x forward along the heading, y to the
 * player's left, z up). A player anchor whose subject is null falls back to the captured world
 * point, so a capture never fails, and `fellBack` says so.
 */
export function captureKey({ t, capture, pos, look, subject, fov }: CaptureKeyArgs): CaptureKeyResult {
  let posPoint: ScriptPoint
  let fellBack = false
  if (pos.kind === 'world') {
    posPoint = { at: 'world', point: capture.position }
  } else {
    const s = subject(pos.xuid)
    if (s === null) {
      posPoint = { at: 'world', point: capture.position }
      fellBack = true
    } else {
      const dx = capture.position[0] - s.x
      const dy = capture.position[1] - s.y
      const dz = capture.position[2] - s.z
      if (pos.relative === 'heading') {
        const rad = (s.h * Math.PI) / 180
        const cos = Math.cos(rad)
        const sin = Math.sin(rad)
        // Forward along the heading is (cos h, sin h); to the player's left is (-sin h, cos h).
        posPoint = {
          at: 'player',
          xuid: pos.xuid,
          offset: [dx * cos + dy * sin, -dx * sin + dy * cos, dz],
          relative: 'heading',
        }
      } else {
        posPoint = { at: 'player', xuid: pos.xuid, offset: [dx, dy, dz], relative: 'world' }
      }
    }
  }

  let lookPoint: ScriptPoint
  if (look.kind === 'orbit') {
    lookPoint = { at: 'world', point: capture.target }
  } else {
    const s = subject(look.xuid)
    if (s === null) {
      lookPoint = { at: 'world', point: capture.target }
      fellBack = true
    } else {
      // A look at a player is world-aligned: the captured target relative to that player's feet.
      lookPoint = {
        at: 'player',
        xuid: look.xuid,
        offset: [capture.target[0] - s.x, capture.target[1] - s.y, capture.target[2] - s.z],
      }
    }
  }

  const key: CameraKey = { t, pos: posPoint, look: lookPoint, ease: 'smooth' }
  if (fov === 'capture') key.fov = gameFovOfVertical(capture.verticalFov)
  return { key, fellBack }
}

/** The result of a key-list operation: the new script (and the key's index, where it moves),
 * or a validation error that leaves the input untouched. */
export type KeyOpResult = { ok: true; script: CameraScript; index?: number } | { ok: false; error: string }

/**
 * Builds a candidate script around the new keys and runs it through `parseCameraScript`. Every
 * other field of the script (its clock, and any later addition such as holds) is carried over.
 */
function validateKeys(script: CameraScript, keys: CameraKey[]): ParseResult {
  return parseCameraScript({ ...script, keys }, script.matchId)
}

/**
 * Builds a candidate script with `patch` over its clock and holds and runs it through
 * `parseCameraScript`. Every other field is carried over.
 */
function validateScript(
  script: CameraScript,
  patch: Partial<Pick<CameraScript, 'clock' | 'holds'>>,
): ParseResult {
  return parseCameraScript({ ...script, ...patch }, script.matchId)
}

/**
 * insertKey inserts `key` keeping the keys sorted by `t` (stable for equal `t`: the new key goes
 * after any key that shares its time). A key at the same `t` as an existing non-cut key REPLACES
 * it. The result is revalidated; an invalid result is returned as an error and the input is left
 * unchanged.
 */
export function insertKey(script: CameraScript, key: CameraKey): KeyOpResult {
  const keys = script.keys
  let newKeys: CameraKey[]
  const sameT = keys.findIndex((k) => k.t === key.t && k.ease !== 'cut')
  if (sameT !== -1) {
    newKeys = keys.map((k, i) => (i === sameT ? key : k))
  } else {
    // After every key with t <= key.t: stable for equal t.
    let idx = keys.findIndex((k) => k.t > key.t)
    if (idx === -1) idx = keys.length
    newKeys = [...keys.slice(0, idx), key, ...keys.slice(idx)]
  }
  const result = validateKeys(script, newKeys)
  if (!result.ok) return result
  return { ok: true, script: result.script }
}

/** replaceKey replaces the key at `index` (in place, no re-sort) and revalidates. */
export function replaceKey(script: CameraScript, index: number, key: CameraKey): KeyOpResult {
  if (index < 0 || index >= script.keys.length) return { ok: false, error: `index ${index} out of range` }
  const newKeys = script.keys.map((k, i) => (i === index ? key : k))
  const result = validateKeys(script, newKeys)
  if (!result.ok) return result
  return { ok: true, script: result.script }
}

/** removeKey removes the key at `index` and revalidates. */
export function removeKey(script: CameraScript, index: number): KeyOpResult {
  if (index < 0 || index >= script.keys.length) return { ok: false, error: `index ${index} out of range` }
  const newKeys = script.keys.filter((_, i) => i !== index)
  const result = validateKeys(script, newKeys)
  if (!result.ok) return result
  return { ok: true, script: result.script }
}

/**
 * updateKey applies `patch` to the key at `index` and, after a `t` change, re-sorts the keys
 * (stable for equal `t`), returning the key's new `index` too. The result is revalidated; an
 * invalid result is returned as an error and the input is left unchanged.
 */
export function updateKey(
  script: CameraScript,
  index: number,
  patch: Partial<Pick<CameraKey, 'ease' | 'fov' | 'roll' | 't'>>,
): KeyOpResult {
  if (index < 0 || index >= script.keys.length) return { ok: false, error: `index ${index} out of range` }
  const updated: CameraKey = { ...script.keys[index], ...patch }
  // Stable sort by the (possibly new) t, then by original order for equal t.
  const order = script.keys.map((_, i) => i)
  order.sort((a, b) => {
    const ka = a === index ? updated : script.keys[a]
    const kb = b === index ? updated : script.keys[b]
    return ka.t !== kb.t ? ka.t - kb.t : a - b
  })
  const newIdx = order.indexOf(index)
  const newKeys = order.map((i) => (i === index ? updated : script.keys[i]))
  const result = validateKeys(script, newKeys)
  if (!result.ok) return result
  return { ok: true, script: result.script, index: newIdx }
}

/** A JSON form of `value` whose object keys are sorted, for a stable deep comparison. */
function canonicalJSON(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value !== null && typeof value === 'object') {
    const src = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(src).sort()) out[k] = sortKeys(src[k])
    return out
  }
  return value
}

/** isDirty compares a saved script (null for one that has not been saved) to the current one by
 * their canonical JSON, so key order within a key and object field order do not matter. */
export function isDirty(saved: CameraScript | null, current: CameraScript): boolean {
  if (saved === null) return true
  return canonicalJSON(saved) !== canonicalJSON(current)
}

/**
 * keySummary is a short English label for a key, in the form `<position> → <look>`: the position
 * says where the camera sits (a world point, or following a player, turning with their heading)
 * and the look says what it aims at (the orbit point, or a player).
 */
export function keySummary(key: CameraKey, nameOfXuid: (xuid: string) => string): string {
  const pos =
    key.pos.at === 'world'
      ? 'World'
      : key.pos.at === 'object'
        ? `Follow ${objectName(key.pos.object, nameOfXuid)}`
        : `Follow ${nameOfXuid(key.pos.xuid)}${key.pos.relative === 'heading' ? ' (heading)' : ''}`
  const look =
    key.look.at === 'world'
      ? 'orbit point'
      : key.look.at === 'object'
        ? `look at ${objectName(key.look.object, nameOfXuid)}`
        : `look at ${nameOfXuid(key.look.xuid)}`
  return `${pos} → ${look}`
}

/** objectName: a scene object as a key summary names it ("grenade flight 12", "the Oddball"). */
export function objectName(o: SceneObject, nameOfXuid: (xuid: string) => string): string {
  switch (o.kind) {
    case 'player': return nameOfXuid(o.xuid)
    case 'projectile': return `flight ${o.index}`
    case 'ball': return 'the Oddball'
    case 'flag': return `team ${o.team}'s flag`
    case 'bomb': return 'the bomb'
    case 'vehicle': return `vehicle ${o.index}`
  }
}

// ---- Holds (docs/design/hold.md): take a player out of the film to pose.

/**
 * A hold with the documented defaults (docs/design/hold.md, "Format addition"): no loop, a
 * 250 ms crossfade, the heading kept at `at` (null), a 400 ms turn, a level pitch, the weapon
 * kept in hand, and no rejoin.
 */
export function newHold(xuid: string, at: number, clip: string): Hold {
  return {
    xuid,
    at,
    clip,
    loop: false,
    blendMs: HOLD_BLEND_DEFAULT_MS,
    heading: null,
    turnMs: HOLD_TURN_DEFAULT_MS,
    pitch: 0,
    weapon: 'keep',
    until: null,
  }
}

/**
 * addHold adds `hold` keeping the holds sorted by `at` (stable: the new hold goes after any
 * hold that shares its time). A second hold for the same player, or a 17th hold, is a
 * validation error; the input is left unchanged.
 */
export function addHold(script: CameraScript, hold: Hold): KeyOpResult {
  const newHolds = [...(script.holds ?? []), hold]
  newHolds.sort((a, b) => a.at - b.at)
  return validateScript(script, { holds: newHolds })
}

/**
 * updateHold applies `patch` to the hold at `index` and, after an `at` change, re-sorts the
 * holds (stable for equal `at`), returning the hold's new `index` too. A second hold for the
 * same player is a validation error; the input is left unchanged.
 */
export function updateHold(
  script: CameraScript,
  index: number,
  patch: Partial<Omit<Hold, 'xuid'>> & { xuid?: string },
): KeyOpResult {
  const holds = script.holds ?? []
  if (index < 0 || index >= holds.length) return { ok: false, error: `index ${index} out of range` }
  const updated: Hold = { ...holds[index], ...patch }
  // Stable sort by the (possibly new) at, then by original order for equal at.
  const order = holds.map((_, i) => i)
  order.sort((a, b) => {
    const ha = a === index ? updated : holds[a]
    const hb = b === index ? updated : holds[b]
    return ha.at !== hb.at ? ha.at - hb.at : a - b
  })
  const newIdx = order.indexOf(index)
  const newHolds = order.map((i) => (i === index ? updated : holds[i]))
  const result = validateScript(script, { holds: newHolds })
  if (!result.ok) return result
  return { ok: true, script: result.script, index: newIdx }
}

/** removeHold removes the hold at `index` and revalidates. */
export function removeHold(script: CameraScript, index: number): KeyOpResult {
  const holds = script.holds ?? []
  if (index < 0 || index >= holds.length) return { ok: false, error: `index ${index} out of range` }
  const newHolds = holds.filter((_, i) => i !== index)
  return validateScript(script, { holds: newHolds })
}

/**
 * faceCameraHeading is the game heading (degrees in [0, 360), from +x toward +y) that faces
 * a player at `feet` toward a camera at `camera` (both in game coordinates; only the x, y
 * axes matter, the camera's height does not change the heading).
 */
export function faceCameraHeading(
  camera: [number, number, number],
  feet: { x: number; y: number },
): number {
  const deg = (Math.atan2(camera[1] - feet.y, camera[0] - feet.x) * 180) / Math.PI
  return ((deg % 360) + 360) % 360
}

/** The script's clock has a rate-0 entry exactly at `at`: the world is frozen from `at` on. */
export function isFrozenAt(script: CameraScript, at: number): boolean {
  return (script.clock?.rates ?? []).some((r) => r.s === at && r.rate === 0)
}

/**
 * setFreezeAt freezes (frozen) or unfreezes the world at script time `at`, as a rate-0 entry
 * of the script's clock. Freezing a clock-less script first creates a clock that is identical
 * to no clock (script time is document time): `{ startMs: 0, rates: [{ s: 0, rate: 1, ease:
 * 'smooth' }] }`, and then inserts the freeze entry `{ s: at, rate: 0, ease: 'cut' }` sorted
 * by `s`; freezing twice is a no-op. Unfreezing removes the rate-0 entry at `at`; when the
 * clock is then exactly that identical-to-no-clock clock it is removed altogether (back to
 * no clock). Note the effect of creating a clock on a clock-less script: `scriptTimeNow`
 * then puts the panel at its own cursor instead of the film frame being drawn. The result is
 * revalidated; an invalid result is returned as an error and the input is left unchanged.
 */
export function setFreezeAt(script: CameraScript, at: number, frozen: boolean): KeyOpResult {
  const clock = script.clock
  if (frozen) {
    if (clock === undefined) {
      const rates = [
        { s: 0, rate: 1, ease: 'smooth' as const },
        { s: at, rate: 0, ease: 'cut' as const },
      ]
      rates.sort((a, b) => a.s - b.s)
      return validateScript(script, { clock: { startMs: 0, rates } })
    }
    if (clock.rates.some((r) => r.s === at && r.rate === 0)) return { ok: true, script }
    const rates = [...clock.rates, { s: at, rate: 0, ease: 'cut' as const }]
    rates.sort((a, b) => a.s - b.s)
    return validateScript(script, { clock: { startMs: clock.startMs, rates } })
  }
  if (clock === undefined) return { ok: true, script }
  const idx = clock.rates.findIndex((r) => r.s === at && r.rate === 0)
  if (idx === -1) return { ok: true, script }
  const rates = clock.rates.filter((_, i) => i !== idx)
  // A clock that is now identical to no clock goes away with the freeze.
  if (clock.startMs === 0 && rates.length === 1 && rates[0].s === 0 && rates[0].rate === 1) {
    return validateScript(script, { clock: undefined })
  }
  return validateScript(script, { clock: { startMs: clock.startMs, rates } })
}
