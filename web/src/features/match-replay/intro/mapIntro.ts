// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapIntro.ts — THE MAP INTRO FLYTHROUGH as a camera script (pure, no scene).
 *
 * A matchmade game shows the map before it starts: a list of intro cameras the server serves
 * (`GET /api/matches/{id}/intro-cameras`, `serve_intro_cameras.go`), already in play order. The
 * game plays them in turn: from the current camera to the next over `blendS` seconds on an
 * EaseOutQuad curve (`blendS` 0 is a hard cut), then a hold of `holdS` seconds. The camera looks
 * along `forward` with `up` as its up; `hFov` is a horizontal FOV at 16:9 (the key `fov`
 * convention), the lens focuses `focusDistance` units along forward at f-number `fStop`.
 *
 * `compileMapIntro` turns that list into a `CameraScript` the camera-script player runs:
 *  - The film is frozen at `startMs` (a clock of rate 0): the world does not move during the intro.
 *  - A blend turns the view along the TRUE rotation (a quaternion slerp of the two orientations),
 *    not a lerp of look points, which cuts the corner of a pan made almost in place. The script
 *    player interpolates look POINTS on a spline, so each blend is sampled every
 *    `INTRO_SAMPLE_MS` with the slerped orientation at the eased progress 1 - (1 - u)^2; the
 *    samples sit exactly on the path and the spline between them stays on it.
 *  - Key eases: the player times a run of keys as one move whose ends ease only as the first and
 *    last segment's ease says (`easesFromRest`, `easesToRest`). EaseOutQuad leaves at full speed and
 *    arrives at rest, so a blend's run starts on a `cut` key (the pose it leaves, a new run), its
 *    samples are `linear` (the first segment does not start from rest), and its last sample is `out`
 *    (it comes to rest). Inside the run the distance-over-time curve passes every sample at its time,
 *    so the sampled EaseOutQuad speed carries through.
 *  - A hold is a `cut` key on the same pose at its end: the previous key holds until then.
 *  - The game's rotation noise rides on top of the path (`INTRO_NOISE`, the script's `noise`).
 *  - The length is clamped to the game's intro screen sequence: at most INTRO_MAX_MS, at least
 *    INTRO_MIN_MS.
 *
 * The fades are not decoded: `IntroFades` holds lengths Jordan sets by eye (straight cuts by
 * default), drawn as a black overlay (`introBlackAt`, `useMapIntro`).
 */
import type { CameraKey, CameraNoise, CameraScript, Ease, ScriptVec3 } from '../scene3d/cameraScript3d'
import {
  CAMERA_SCRIPT_APERTURE_MAX,
  CAMERA_SCRIPT_APERTURE_MIN,
  CAMERA_SCRIPT_FOV_MAX,
  CAMERA_SCRIPT_FOV_MIN,
  CAMERA_SCRIPT_MIN_KEY_GAP_MS,
} from '../scene3d/cameraScript3d'

/** One intro camera, as `GET /api/matches/{id}/intro-cameras` answers it. */
export interface IntroCamera {
  index: number
  order: number
  type: 'start' | 'end' | 'custom'
  pos: ScriptVec3
  forward: ScriptVec3
  up: ScriptVec3
  blendS: number
  holdS: number
  fade: 'in' | 'out' | 'none'
  hFov: number
  focusDistance: number
  fStop: number
}

/**
 * The blend's sample spacing (script ms). The camera-script parser's minimum key gap: the compiled
 * intro stays a valid script. A 60 degree pan over 5 s turns 3 degrees per sample; the spline
 * between samples on that arc stays within about 1e-5 of the radius.
 */
export const INTRO_SAMPLE_MS = CAMERA_SCRIPT_MIN_KEY_GAP_MS
/**
 * The intro's ceiling (script ms): the game's map intro screen sequence (wgtz 5292074c) ends at
 * 40 s (its endTime). CONFIRMED by the Library.
 */
export const INTRO_MAX_MS = 40000
/**
 * The intro's floor (script ms): the setting IngameScreenSequences_MinMapIntroTime, 4 s.
 * CONFIRMED by the Library.
 */
export const INTRO_MIN_MS = 4000
/**
 * The game's rotation noise on every intro camera: `Cage_TransformOSNSetRotationOffsetScale(
 * transform, (0.5, 0.5, 0.25))`, peak offsets in degrees (the native code multiplies by pi/180),
 * one OpenSimplex unit per second, position noise off. CONFIRMED by the Library (exe static
 * reads, 0x140b98bdc). The game seeds it from game time, so any seed is faithful: 0 keeps the
 * intro deterministic. The lane-to-axis order is CONFIRMED by the Library (4db7d4c0: 0x140cdda78
 * reverses the lanes, 0x14048ec0c builds Rz(o0) Ry(-o1) Rx(o2)): lane 0 yaw, 1 pitch, 2 roll.
 */
export const INTRO_NOISE: Readonly<CameraNoise> = { yawDeg: 0.5, pitchDeg: 0.5, rollDeg: 0.25, seed: 0 }
/**
 * The fades between shots, in seconds. Not decoded: the game's fade lengths live in client script
 * the installed files do not carry (Library, 2026-12-16), so Jordan sets them by eye against his
 * VOD (his call, replacing the no-fitted-values rule for these values only). All 0: straight cuts.
 *  - `fadeInS`: from black at each Start camera (a camera whose `fade` is 'in').
 *  - `fadeOutS`: to black over the last seconds of each End camera's shot (`fade` 'out').
 *  - `holdS`: the End camera rests on its pose this long after its blend, before its shot ends.
 *  - `blackS`: full black after each End camera's shot, the camera still on its pose.
 */
export interface IntroFades {
  fadeInS: number
  fadeOutS: number
  holdS: number
  blackS: number
}
export const INTRO_FADES_DEFAULT: Readonly<IntroFades> = { fadeInS: 0, fadeOutS: 0, holdS: 0, blackS: 0 }

/** One stretch of the black overlay (script ms): 'in' fades from black, 'out' to black, 'black' stays black. */
export interface IntroFadeWindow {
  fromMs: number
  toMs: number
  kind: 'in' | 'out' | 'black'
}

/** The fade windows each compiled intro carries (`introFadeWindowsOf`), kept off the script's own fields. */
const fadeWindows = new WeakMap<CameraScript, IntroFadeWindow[]>()

/** introFadeWindowsOf: the black overlay's windows of a script `compileMapIntro` made; [] for any other. */
export function introFadeWindowsOf(script: CameraScript): readonly IntroFadeWindow[] {
  return fadeWindows.get(script) ?? []
}

/** introBlackAt: the black overlay's opacity (0 to 1) at script ms `sMs`. */
export function introBlackAt(windows: readonly IntroFadeWindow[], sMs: number): number {
  let a = 0
  for (const w of windows) {
    if (sMs < w.fromMs || sMs > w.toMs) continue
    const span = w.toMs - w.fromMs
    const u = span > 0 ? (sMs - w.fromMs) / span : 1
    a = Math.max(a, w.kind === 'black' ? 1 : w.kind === 'out' ? u : 1 - u)
  }
  return Math.min(1, Math.max(0, a))
}

/** Below this focus distance (world units) the camera has no usable focus: the look point uses INTRO_LOOK_FALLBACK_U and no focus is set. */
const MIN_FOCUS_U = 0.05
/** The look point's distance along forward when the camera has no focus distance (direction only). */
const INTRO_LOOK_FALLBACK_U = 10

type Quat = [number, number, number, number] // x, y, z, w

/** One intro camera's pose: place, orientation, lens. */
interface IntroPose {
  pos: ScriptVec3
  q: Quat
  focus: number
  hFov: number
  fStop: number
}

function norm(v: ScriptVec3): ScriptVec3 {
  const l = Math.hypot(v[0], v[1], v[2])
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [1, 0, 0]
}
function cross(a: ScriptVec3, b: ScriptVec3): ScriptVec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function dot(a: ScriptVec3, b: ScriptVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** The camera frame (forward, left, up), orthonormal, from a forward and a rough up. */
function frameOf(forward: ScriptVec3, up: ScriptVec3): [ScriptVec3, ScriptVec3, ScriptVec3] {
  const f = norm(forward)
  let l = cross(up, f)
  if (Math.hypot(l[0], l[1], l[2]) < 1e-9) l = cross([0, 0, 1], f)
  if (Math.hypot(l[0], l[1], l[2]) < 1e-9) l = [0, 1, 0]
  l = norm(l)
  const u = cross(f, l)
  return [f, l, u]
}

/** The quaternion of the rotation whose matrix columns are (forward, left, up). */
function quatOfFrame([f, l, u]: [ScriptVec3, ScriptVec3, ScriptVec3]): Quat {
  // m[r][c]: column 0 = f, 1 = l, 2 = u.
  const m00 = f[0], m10 = f[1], m20 = f[2]
  const m01 = l[0], m11 = l[1], m21 = l[2]
  const m02 = u[0], m12 = u[1], m22 = u[2]
  const tr = m00 + m11 + m22
  let q: Quat
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2
    q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2
    q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2
    q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]
  }
  const n = Math.hypot(q[0], q[1], q[2], q[3])
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]
}

function rotate(q: Quat, v: ScriptVec3): ScriptVec3 {
  const [x, y, z, w] = q
  const qv: ScriptVec3 = [x, y, z]
  const t = cross(qv, v).map((c) => 2 * c) as ScriptVec3
  const c = cross(qv, t)
  return [v[0] + w * t[0] + c[0], v[1] + w * t[1] + c[1], v[2] + w * t[2] + c[2]]
}

/** slerp: the shortest rotation from a to b at fraction e. */
export function slerp(a: Quat, b: Quat, e: number): Quat {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3]
  let d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw
  if (d < 0) {
    d = -d
    bx = -bx; by = -by; bz = -bz; bw = -bw
  }
  let k0: number
  let k1: number
  if (d > 0.9995) {
    k0 = 1 - e
    k1 = e
  } else {
    const th = Math.acos(d)
    const s = Math.sin(th)
    k0 = Math.sin((1 - e) * th) / s
    k1 = Math.sin(e * th) / s
  }
  const q: Quat = [k0 * a[0] + k1 * bx, k0 * a[1] + k1 * by, k0 * a[2] + k1 * bz, k0 * a[3] + k1 * bw]
  const n = Math.hypot(q[0], q[1], q[2], q[3])
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]
}

/**
 * The key roll (degrees) of a camera looking along `f` with up `u`: the angle from the level up
 * (the up a camera looking along `f` has with no roll, from world +z) toward the camera's right.
 * The player turns a positive roll the same way (`replayCamera3d`: the camera's up toward its right).
 */
export function rollOf(f: ScriptVec3, u: ScriptVec3): number {
  const right = cross(f, [0, 0, 1])
  if (Math.hypot(right[0], right[1], right[2]) < 1e-6) return 0 // straight up or down: no level up
  const r = norm(right)
  const level = cross(r, f)
  return (Math.atan2(dot(u, r), dot(u, level)) * 180) / Math.PI
}

/** easeOutQuad: the game's blend curve. */
export function easeOutQuad(u: number): number {
  return 1 - (1 - u) * (1 - u)
}

function poseOf(cam: IntroCamera): IntroPose {
  return {
    pos: [cam.pos[0], cam.pos[1], cam.pos[2]],
    q: quatOfFrame(frameOf(cam.forward, cam.up)),
    focus: cam.focusDistance,
    hFov: cam.hFov,
    fStop: cam.fStop,
  }
}

function blendPose(a: IntroPose, b: IntroPose, e: number): IntroPose {
  const lerp = (x: number, y: number) => x + (y - x) * e
  return {
    pos: [lerp(a.pos[0], b.pos[0]), lerp(a.pos[1], b.pos[1]), lerp(a.pos[2], b.pos[2])],
    q: slerp(a.q, b.q, e),
    focus: lerp(a.focus, b.focus),
    hFov: lerp(a.hFov, b.hFov),
    // The iris moves in stops, as the script player does between keys.
    fStop: a.fStop > 0 && b.fStop > 0 ? 2 ** lerp(Math.log2(a.fStop), Math.log2(b.fStop)) : b.fStop,
  }
}

function keyOf(p: IntroPose, t: number, ease: Ease): CameraKey {
  const f = rotate(p.q, [1, 0, 0])
  const u = rotate(p.q, [0, 0, 1])
  const focused = p.focus >= MIN_FOCUS_U
  const d = focused ? p.focus : INTRO_LOOK_FALLBACK_U
  const look: ScriptVec3 = [p.pos[0] + f[0] * d, p.pos[1] + f[1] * d, p.pos[2] + f[2] * d]
  const key: CameraKey = {
    t,
    pos: { at: 'world', point: p.pos },
    look: { at: 'world', point: look },
    roll: rollOf(f, u),
    ease,
  }
  if (p.hFov >= CAMERA_SCRIPT_FOV_MIN && p.hFov <= CAMERA_SCRIPT_FOV_MAX) key.fov = p.hFov
  if (focused) key.focus = { at: 'world', point: look }
  if (focused && p.fStop >= CAMERA_SCRIPT_APERTURE_MIN && p.fStop <= CAMERA_SCRIPT_APERTURE_MAX) key.aperture = p.fStop
  return key
}

/**
 * compileMapIntro: the intro cameras (in play order) as a camera script for `matchId`, with the
 * film frozen at document ms `startMs`; null when there is no camera (the map has no intro).
 * The first camera is a cut (there is no camera to blend from). The script is clamped to the
 * game's intro length: it ends at INTRO_MAX_MS and lasts at least INTRO_MIN_MS. It carries the
 * game's rotation noise (INTRO_NOISE).
 */
export function compileMapIntro(
  cameras: readonly IntroCamera[],
  matchId: string,
  startMs = 0,
  fades: Readonly<IntroFades> = INTRO_FADES_DEFAULT,
): CameraScript | null {
  if (cameras.length === 0) return null
  const secs = (v: number) => (Number.isFinite(v) && v > 0 ? v * 1000 : 0)
  const fadeInMs = secs(fades.fadeInS)
  const fadeOutMs = secs(fades.fadeOutS)
  const endHoldMs = secs(fades.holdS)
  const blackMs = secs(fades.blackS)
  const windows: IntroFadeWindow[] = []
  const keys: CameraKey[] = []
  let t = 0
  let prev: IntroPose | null = null
  // Whether the last key is a hold's end (a cut on the pose already shown): it can move in time freely.
  let lastIsHold = false
  /** Ends the script at INTRO_MAX_MS on `pose` (still moving: `linear`), keeping the key gap. */
  const endAtCeiling = (pose: IntroPose, ease: Ease): void => {
    let last = keys[keys.length - 1]
    // A blend sample closer than the gap is dropped: the ceiling key sits on the same path.
    if (INTRO_MAX_MS - last.t < CAMERA_SCRIPT_MIN_KEY_GAP_MS && last.ease === 'linear') {
      keys.pop()
      last = keys[keys.length - 1]
    }
    // Under a gap after a cut, the script ends on that cut (less than 250 ms short of the ceiling).
    if (INTRO_MAX_MS - last.t >= CAMERA_SCRIPT_MIN_KEY_GAP_MS) keys.push(keyOf(pose, INTRO_MAX_MS, ease))
  }
  compile: for (const cam of cameras) {
    if (t >= INTRO_MAX_MS) break
    const target = poseOf(cam)
    const blendMs = Math.max(0, (Number.isFinite(cam.blendS) ? cam.blendS : 0) * 1000)
    if (prev === null || blendMs <= 0) {
      keys.push(keyOf(target, t, 'cut'))
      if (cam.fade === 'in' && fadeInMs > 0) windows.push({ fromMs: t, toMs: t + fadeInMs, kind: 'in' })
    } else {
      // The run starts on the pose it leaves (a cut onto the same pose: nothing jumps).
      const last = keys[keys.length - 1]
      if (!(last.t === t && last.ease === 'cut')) keys.push(keyOf(prev, t, 'cut'))
      const n = Math.max(1, Math.floor(blendMs / INTRO_SAMPLE_MS))
      for (let i = 1; i <= n; i++) {
        const u = i / n
        const at = t + blendMs * u
        if (at >= INTRO_MAX_MS) {
          // The ceiling cuts the blend: its pose at the ceiling, still moving unless the blend ends there.
          const uc = (INTRO_MAX_MS - t) / blendMs
          endAtCeiling(blendPose(prev, target, easeOutQuad(uc)), at === INTRO_MAX_MS && i === n ? 'out' : 'linear')
          lastIsHold = false
          break compile
        }
        keys.push(keyOf(blendPose(prev, target, easeOutQuad(u)), at, i === n ? 'out' : 'linear'))
      }
      t += blendMs
    }
    lastIsHold = false
    // An End camera's shot (`fade` 'out'): its own hold plus the tuned hold, fading out over its
    // last `fadeOutMs`, then `blackMs` of black on the same pose.
    const fadesOut = cam.fade === 'out'
    const ownHoldMs = Math.max(0, (Number.isFinite(cam.holdS) ? cam.holdS : 0) * 1000)
    const holdMs = ownHoldMs + (fadesOut ? endHoldMs + blackMs : 0)
    if (fadesOut) {
      const shotEnd = t + ownHoldMs + endHoldMs
      if (fadeOutMs > 0) windows.push({ fromMs: Math.max(0, shotEnd - fadeOutMs), toMs: shotEnd, kind: 'out' })
      if (blackMs > 0) windows.push({ fromMs: shotEnd, toMs: shotEnd + blackMs, kind: 'black' })
    }
    if (holdMs > 0) {
      if (t + holdMs >= INTRO_MAX_MS) {
        endAtCeiling(target, 'cut')
        lastIsHold = true
        break
      }
      t += holdMs
      keys.push(keyOf(target, t, 'cut'))
      lastIsHold = true
    }
    prev = target
  }
  // The floor: a shorter intro holds its last pose until INTRO_MIN_MS. INFERRED: the game's minimum
  // map intro time keeps the intro screen up that long; that the camera holds its last pose (rather
  // than, say, the sequence looping) is not decoded.
  const last = keys[keys.length - 1]
  if (last.t < INTRO_MIN_MS) {
    if (INTRO_MIN_MS - last.t >= CAMERA_SCRIPT_MIN_KEY_GAP_MS) keys.push({ ...last, t: INTRO_MIN_MS, ease: 'cut' })
    else if (lastIsHold && keys.length > 1) last.t = INTRO_MIN_MS // a hold's end moves to the floor
    else keys.push({ ...last, t: last.t + CAMERA_SCRIPT_MIN_KEY_GAP_MS, ease: 'cut' }) // under 250 ms past the floor
  }
  const script: CameraScript = {
    version: 1,
    matchId,
    name: 'map-intro',
    keys,
    // The world waits: film time stays at startMs for the whole intro.
    clock: { startMs: Math.max(0, startMs), rates: [{ s: 0, rate: 0, ease: 'cut' }] },
    noise: { ...INTRO_NOISE },
  }
  fadeWindows.set(script, windows)
  return script
}

/** introLengthMs: how long a compiled intro plays (script ms). */
export function introLengthMs(script: CameraScript): number {
  return script.keys.length > 0 ? script.keys[script.keys.length - 1].t : 0
}
