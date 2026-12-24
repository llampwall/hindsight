// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cameraScript3d.ts — THE PURE PART of camera scripts (docs/design/camera-scripts.md, unit 1).
 *
 * A camera script is a list of keyframes on the match's time axis that places the 3D replay
 * camera at every frame: types, `parseCameraScript` (validation, version 1), and
 * `evaluateCameraScript` (one pose per drawn script time). No scene, no three.js objects.
 *
 * The contract uses the replay's own terms: points in GAME coordinates (z up, headings in
 * degrees from +x toward +y). Key times are SCRIPT milliseconds; an optional `clock` maps
 * script time to document milliseconds (the film's own time) through a rate track, so a shot
 * can slow, speed or freeze the world while the camera keeps moving. An optional `holds` array
 * takes players out of the film to pose for the camera (docs/design/hold.md). The pose is
 * returned in THREE coordinates via `toThree`. Player anchors resolve at the clock's document time, not at
 * the key's script time; without a clock, script time is document time. A `cut` splits the
 * script into runs the Catmull-Rom spline never crosses.
 *
 * The LENS: a key's optional `aperture` (f-number) and `focus` point give the pose a focus
 * distance and an f-number for the depth of field pass (`dof3d.ts`); no aperture on any key, no
 * depth of field. The optional top-level `shakes` add a deterministic jolt (`shakeAt`) on top of
 * the pose's orientation, and the optional `noise` the game's steady OpenSimplex rotation noise
 * (`noiseAt`, the map intro's). All are pure functions of script time, like the rest of the pose.
 * A key's optional `near` cuts the map nearer than it away (a cutaway through a wall, `mapCut3d`;
 * players and effects are never cut), and
 * the top-level `outlines: false` takes the team outline out of the shot (`scriptOutlines`), and
 * the top-level `shockLook: 'arc'` draws the Shock Rifle's shot as forking electricity (`scriptShockLook`),
 * and `shockLook: 'game'` draws it with the game's own firing, flight and impact effects (`gameShotEffects3d`).
 * A key's optional `weight` (and `lookWeight`) puts a spring between the scripted path and the
 * camera (`cameraWeight3d`): a heavy rig's lag and settle, still a pure function of script time.
 */
import { toThree, type Vec3 } from './tracks3d'
import { verticalFovOf } from '../model/fovLogic'
import { BODY_CENTER } from './body3d'
import { parseHolds, type Hold } from './hold3d'
import { AIDS3D_ORDER, type Aids3d } from './aids3d'
import { parseFilmLook, type FilmLook } from './filmLook3d'
import { parseHeroLights, type HeroLight } from './heroLights3d'
import { openSimplex2d, type OpenSimplex2d } from './openSimplex2d'
import {
  CAMERA_WEIGHT_MIN_S,
  CAMERA_WEIGHT_STEP_MS,
  CAMERA_WEIGHT_STEPS_PER_SETTLE,
  CAMERA_WEIGHT_WINDOW,
  springApply,
  springOf,
} from './cameraWeight3d'

export type Ease = 'smooth' | 'linear' | 'in' | 'out' | 'cut'
export type ScriptVec3 = [number, number, number]

export interface WorldPoint { at: 'world'; point: ScriptVec3 }
export interface PlayerPoint {
  at: 'player'
  xuid: string
  offset?: ScriptVec3
  relative?: 'world' | 'heading'
  window?: number
  /** Document ms, 0 to 2000: the feet are a centered Gaussian average over ±smooth (default 250, 0 = raw). */
  smooth?: number
}
/**
 * A moving object of the film a camera can turn around (the orbit camera, an `object` point): a
 * player, a projectile's flight (a thrown grenade or a fired round, `projectiles[index]`: on its
 * thrower `by` before launch, along its flight, at its detonation after), the Oddball, a team's
 * flag, the bomb, or a vehicle (`vehicles[index]`).
 */
export type SceneObject =
  | { kind: 'player'; xuid: string }
  | { kind: 'projectile'; index: number; by?: string }
  | { kind: 'ball' }
  | { kind: 'flag'; team: number }
  | { kind: 'bomb' }
  | { kind: 'vehicle'; index: number }
/** An object's center at the time drawn (`ScriptSubjects.objectAt`), plus `offset` (game axes). */
export interface ObjectPoint {
  at: 'object'
  object: SceneObject
  offset?: ScriptVec3
}
export type ScriptPoint = WorldPoint | PlayerPoint | ObjectPoint

export interface ClockRate {
  s: number
  rate: number
  ease: Ease
}
export interface ScriptClock {
  startMs: number
  rates: ClockRate[]
}
export interface CameraKey {
  t: number
  pos: ScriptPoint
  look: ScriptPoint
  fov?: number
  roll?: number
  ease?: Ease
  /** The point the lens focuses on (default: this key's `look`). */
  focus?: ScriptPoint
  /** The lens's f-number; absent on every key, the script has no depth of field. */
  aperture?: number
  /**
   * The map's cutaway depth (world units, CAMERA_SCRIPT_NEAR_MIN to CAMERA_SCRIPT_NEAR_MAX, along
   * the view axis): map geometry nearer than this is cut away, so the camera can sit behind a wall
   * and see through it (a cutaway, `mapCut3d`); players and effects are never cut. Absent on every
   * key of a run, nothing is cut.
   */
  near?: number
  /**
   * The camera's weight: the settle time (seconds, 0 to CAMERA_SCRIPT_WEIGHT_MAX) of a spring
   * between the scripted path and the camera, on the position and on the look point, each on its
   * own (`cameraWeight3d`). 0 or absent on every key of a run: the camera is the scripted path
   * exactly. A key without one takes the nearest earlier key's in its run, else the nearest later
   * key's; a cut resets it.
   */
  weight?: number
  /** The look point's own settle time (seconds, same range and carry as `weight`); absent on every key of the run, `weight`. */
  lookWeight?: number
}
/**
 * One camera jolt: from script ms `at`, a smooth deterministic wobble of yaw, pitch and roll whose
 * size starts at `amp` degrees and falls by e every `decay` ms; `freq` (Hz, default 12) is its
 * main frequency.
 */
export interface CameraShake {
  at: number
  amp: number
  decay: number
  freq?: number
}
/**
 * The game's camera rotation noise (`Cage_TransformOSNSetRotationOffsetScale`): a steady wobble
 * whose peak offsets are these degrees, each lane one 2D OpenSimplex field (`openSimplex2d`,
 * seeded by `seed`) read at (lane, script seconds). Lane 0 is yaw, 1 pitch, 2 roll (`noiseAt`).
 */
export interface CameraNoise {
  yawDeg: number
  pitchDeg: number
  rollDeg: number
  seed: number
}
export type PovMode = 'fp' | 'tp'
export interface CameraPov { from: number; to: number; xuid: string; mode: PovMode }

export interface CameraScript {
  version: 1 | 2
  povs?: CameraPov[]
  matchId: string
  name: string
  keys: CameraKey[]
  clock?: ScriptClock
  holds?: Hold[]
  shakes?: CameraShake[]
  /** The game's steady rotation noise (`noiseAt`), added on top of the pose like `shakes`. */
  noise?: CameraNoise
  /** An opt-in film look for the shot (`filmLook3d`); absent, the view's default look. */
  look?: FilmLook
  /** Hero light rigs on players while the script plays (`heroLights3d`). */
  lights?: HeroLight[]
  /**
   * How long a dead body stays on the floor while the script plays (document ms, 0 to
   * CAMERA_SCRIPT_DEATH_HOLD_MAX_MS); absent, the view's default hold (`deaths3d`).
   */
  deathHoldMs?: number
  /**
   * Whether the team outline (`outline3d`) is drawn while the script plays (default true); false
   * takes its mask and line passes out of the frame, X-ray silhouettes included.
   */
  outlines?: boolean
  /**
   * How the Shock Rifle's shot draws while the script plays (`shots3d`): 'beam' (default) the three
   * jagged beams, 'arc' a thin forking electric bolt (`shockArcShot3d`), 'game' the game's own
   * firing, flight and impact effects from the weapon library (`gameShotEffects3d`; the beams while
   * the library has none).
   */
  shockLook?: ShockLook
  /**
   * How the camera is timed along a run (`evenRunTiming`): 'even' moves it at one speed over the
   * whole run, easing only at the run's ends, so the keys' spacing in time no longer sets the
   * speed (the default for scripts made in the panel); 'keys', or absent, passes each key at its
   * own `t` (a script written before `pace` keeps its timing).
   */
  pace?: CameraPace
  /**
   * The analysis aids this script's own export draws (`aids3d`): each named aid true or false. A
   * clean export draws no aid at all unless this field names some; the script's explicit choice
   * wins over the viewer's stored toggles for that export only. Absent: the stored toggles.
   */
  aids?: Partial<Aids3d>
}

/** The run timings (`CameraScript.pace`). */
export type CameraPace = 'even' | 'keys'
export const CAMERA_PACES: readonly CameraPace[] = ['even', 'keys']

/** The Shock Rifle shot's looks (`CameraScript.shockLook`). */
export type ShockLook = 'beam' | 'arc' | 'game'
export const SHOCK_LOOKS: readonly ShockLook[] = ['beam', 'arc', 'game']

export const CAMERA_SCRIPT_POV_MIN_MS = 1000
export const CAMERA_SCRIPT_POVS_MAX = 256
export const CAMERA_SCRIPT_MAX_KEYS = 512
export const CAMERA_SCRIPT_FOV_MIN = 10
export const CAMERA_SCRIPT_FOV_MAX = 150
export const HEADING_WINDOW_DEFAULT_MS = 400
export const CLOCK_RATE_MIN = 0
export const CLOCK_RATE_MAX = 4
/**
 * The closest two keys of one run may be (script ms). A camera move is a few keys with the
 * spline between them; a path sampled into dense keys loses the spline and carries every
 * sample's error as jitter. A cut starts a new run, so it may follow at any gap.
 */
export const CAMERA_SCRIPT_MIN_KEY_GAP_MS = 250
/** The f-numbers a key's `aperture` accepts: from a very fast cine lens to a pinhole-like stop. */
export const CAMERA_SCRIPT_APERTURE_MIN = 0.7
export const CAMERA_SCRIPT_APERTURE_MAX = 32
/** The nearest the lens focuses (world units, about 15 cm): a focus point at or behind the camera reads as this. */
export const CAMERA_SCRIPT_MIN_FOCUS_U = 0.05
export const CAMERA_SHAKES_MAX = 64
/** A shake's starting size (degrees) is in (0, CAMERA_SHAKE_AMP_MAX]. */
export const CAMERA_SHAKE_AMP_MAX = 10
/** A shake's e-folding time (ms) is in (0, CAMERA_SHAKE_DECAY_MAX]. */
export const CAMERA_SHAKE_DECAY_MAX = 10000
/** A shake's main frequency (Hz) is in (0, CAMERA_SHAKE_FREQ_MAX]; absent, CAMERA_SHAKE_FREQ_DEFAULT. */
export const CAMERA_SHAKE_FREQ_MAX = 60
export const CAMERA_SHAKE_FREQ_DEFAULT = 12
/** A noise lane's peak offset (degrees) is in [0, CAMERA_NOISE_DEG_MAX]. */
export const CAMERA_NOISE_DEG_MAX = 10
/** A script's `deathHoldMs` (document ms) is in [0, CAMERA_SCRIPT_DEATH_HOLD_MAX_MS]. */
export const CAMERA_SCRIPT_DEATH_HOLD_MAX_MS = 30000
/** A key's `near` (world units): from 0.01 u (3 cm) to 10 u (30 m). */
export const CAMERA_SCRIPT_NEAR_MIN = 0.01
export const CAMERA_SCRIPT_NEAR_MAX = 10
/** A key's `weight` and `lookWeight` (settle time, seconds) are in [0, CAMERA_SCRIPT_WEIGHT_MAX]. */
export const CAMERA_SCRIPT_WEIGHT_MAX = 3

export type ParseResult = { ok: true; script: CameraScript } | { ok: false; error: string }

const NAME_RE = /^[a-z0-9_-]{1,64}$/
const EASES: readonly Ease[] = ['smooth', 'linear', 'in', 'out', 'cut']
/** Below this knot interval the Catmull-Rom degenerates; fall back to a linear lerp. */
const CR_EPS = 1e-6

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isVec3(v: unknown): v is ScriptVec3 {
  return Array.isArray(v) && v.length === 3 && v.every(isFiniteNumber)
}

/** Validates one `pos`/`look` point; returns a clean copy with only the known fields, or a short reason. */
function parsePoint(raw: unknown): { point: ScriptPoint } | { error: string } {
  if (typeof raw !== 'object' || raw === null) return { error: 'not an object' }
  const p = raw as Record<string, unknown>
  if (p.at === 'world') {
    if (!isVec3(p.point)) return { error: 'point must be 3 finite numbers' }
    return { point: { at: 'world', point: [p.point[0], p.point[1], p.point[2]] } }
  }
  if (p.at === 'player') {
    if (typeof p.xuid !== 'string' || p.xuid.length === 0) return { error: 'xuid must be a non-empty string' }
    const out: PlayerPoint = { at: 'player', xuid: p.xuid }
    if (p.offset !== undefined) {
      if (!isVec3(p.offset)) return { error: 'offset must be 3 finite numbers' }
      out.offset = [p.offset[0], p.offset[1], p.offset[2]]
    }
    if (p.relative !== undefined) {
      if (p.relative !== 'world' && p.relative !== 'heading') return { error: "relative must be 'world' or 'heading'" }
      out.relative = p.relative
    }
    if (p.window !== undefined) {
      if (!isFiniteNumber(p.window) || p.window <= 0 || p.window > 5000) {
        return { error: 'window must be a finite number in (0, 5000]' }
      }
      out.window = p.window
    }
    if (p.smooth !== undefined) {
      if (!isFiniteNumber(p.smooth) || p.smooth < 0 || p.smooth > PLAYER_SMOOTH_MAX_MS) {
        return { error: `smooth must be a finite number in [0, ${PLAYER_SMOOTH_MAX_MS}]` }
      }
      out.smooth = p.smooth
    }
    return { point: out }
  }
  if (p.at === 'object') {
    const object = parseSceneObject(p.object)
    if (object === null) return { error: 'object must be a player, projectile, ball, flag, bomb or vehicle' }
    const out: ObjectPoint = { at: 'object', object }
    if (p.offset !== undefined) {
      if (!isVec3(p.offset)) return { error: 'offset must be 3 finite numbers' }
      out.offset = [p.offset[0], p.offset[1], p.offset[2]]
    }
    return { point: out }
  }
  return { error: "at must be 'world', 'player' or 'object'" }
}

/** parseSceneObject: a clean copy of a raw `SceneObject`, null when it is not one. */
export function parseSceneObject(raw: unknown): SceneObject | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  const index = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0
  switch (o.kind) {
    case 'player': return typeof o.xuid === 'string' && o.xuid.length > 0 ? { kind: 'player', xuid: o.xuid } : null
    case 'projectile':
      if (!index(o.index)) return null
      return typeof o.by === 'string' && o.by.length > 0 ? { kind: 'projectile', index: o.index, by: o.by } : { kind: 'projectile', index: o.index }
    case 'ball': return { kind: 'ball' }
    case 'flag': return index(o.team) ? { kind: 'flag', team: o.team } : null
    case 'bomb': return { kind: 'bomb' }
    case 'vehicle': return index(o.index) ? { kind: 'vehicle', index: o.index } : null
    default: return null
  }
}

/** Validates a raw `clock` (version 1); returns a clean copy with only the known fields, or a short reason. */
function parseClock(raw: unknown): { clock: ScriptClock } | { error: string } {
  if (typeof raw !== 'object' || raw === null) return { error: 'clock is not an object' }
  const c = raw as Record<string, unknown>
  if (!isFiniteNumber(c.startMs) || c.startMs < 0) return { error: 'clock.startMs must be a finite number >= 0' }
  if (!Array.isArray(c.rates)) return { error: 'clock.rates must be an array' }
  if (c.rates.length === 0) return { error: 'clock.rates must have at least one entry' }
  if (c.rates.length > CAMERA_SCRIPT_MAX_KEYS) {
    return { error: `clock.rates has ${c.rates.length} entries; at most ${CAMERA_SCRIPT_MAX_KEYS}` }
  }
  const rates: ClockRate[] = []
  for (let i = 0; i < c.rates.length; i++) {
    const e = c.rates[i]
    if (typeof e !== 'object' || e === null) return { error: `clock.rates[${i}] is not an object` }
    const re = e as Record<string, unknown>
    if (!isFiniteNumber(re.s) || re.s < 0) return { error: `clock.rates[${i}].s must be a finite number >= 0` }
    if (i > 0 && re.s < rates[i - 1].s) return { error: `clock.rates[${i}].s: rates are not sorted by s` }
    if (!isFiniteNumber(re.rate) || re.rate < CLOCK_RATE_MIN || re.rate > CLOCK_RATE_MAX) {
      return { error: `clock.rates[${i}].rate must be a finite number in [${CLOCK_RATE_MIN}, ${CLOCK_RATE_MAX}]` }
    }
    let ease: Ease = 'smooth'
    if (re.ease !== undefined) {
      if (typeof re.ease !== 'string' || !EASES.includes(re.ease as Ease)) {
        return { error: `clock.rates[${i}].ease must be one of ${EASES.join(', ')}` }
      }
      ease = re.ease as Ease
    }
    rates.push({ s: re.s, rate: re.rate, ease })
  }
  return { clock: { startMs: c.startMs, rates } }
}

/**
 * Validates a raw camera script (version 1) and returns a clean copy with only the known
 * fields, or a short English error naming the problem (and the key index, when there is one).
 */
export function parseCameraScript(raw: unknown, expectedMatchId?: string): ParseResult {
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'script is not an object' }
  const r = raw as Record<string, unknown>
  if (r.version !== 1 && r.version !== 2) return { ok: false, error: 'version must be 1 or 2' }
  if (r.version === 1 && 'povs' in r) return { ok: false, error: 'povs requires version 2' }
  if (typeof r.matchId !== 'string' || r.matchId.length === 0) {
    return { ok: false, error: 'matchId must be a non-empty string' }
  }
  if (expectedMatchId !== undefined && r.matchId !== expectedMatchId) {
    return { ok: false, error: `matchId '${r.matchId}' does not match the route's '${expectedMatchId}'` }
  }
  if (typeof r.name !== 'string' || !NAME_RE.test(r.name)) {
    return { ok: false, error: 'name must be 1 to 64 characters of [a-z0-9_-]' }
  }
  if (!Array.isArray(r.keys)) return { ok: false, error: 'keys must be an array' }
  if (r.keys.length > CAMERA_SCRIPT_MAX_KEYS) {
    return { ok: false, error: `keys has ${r.keys.length} entries; at most ${CAMERA_SCRIPT_MAX_KEYS}` }
  }

  let povs: CameraPov[] | undefined
  if (r.version === 2 && 'povs' in r) {
    if (!Array.isArray(r.povs)) return { ok: false, error: 'povs must be an array' }
    if (r.povs.length > CAMERA_SCRIPT_POVS_MAX) return { ok: false, error: `povs has ${r.povs.length} entries; at most ${CAMERA_SCRIPT_POVS_MAX}` }
    povs = []
    for (let i = 0; i < r.povs.length; i++) {
      const rawPov = r.povs[i]
      if (typeof rawPov !== 'object' || rawPov === null) return { ok: false, error: `povs[${i}] is not an object` }
      const p = rawPov as Record<string, unknown>
      if (!isFiniteNumber(p.from) || p.from < 0) return { ok: false, error: `povs[${i}].from must be a finite number >= 0` }
      if (!isFiniteNumber(p.to) || p.to - p.from < CAMERA_SCRIPT_POV_MIN_MS) return { ok: false, error: `povs[${i}].to must be finite and at least ${CAMERA_SCRIPT_POV_MIN_MS} ms after from` }
      if (typeof p.xuid !== 'string' || p.xuid.length === 0) return { ok: false, error: `povs[${i}].xuid must be a non-empty string` }
      if (p.mode !== 'fp' && p.mode !== 'tp') return { ok: false, error: `povs[${i}].mode must be fp or tp` }
      if (i > 0 && p.from < povs[i - 1].from) return { ok: false, error: `povs[${i}]: entries are not sorted by from` }
      if (i > 0 && p.from < povs[i - 1].to) return { ok: false, error: `povs[${i}]: entries overlap` }
      povs.push({ from: p.from, to: p.to, xuid: p.xuid, mode: p.mode })
    }
  }

  const keys: CameraKey[] = []
  for (let i = 0; i < r.keys.length; i++) {
    const raw = r.keys[i]
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: `key ${i} is not an object` }
    const k = raw as Record<string, unknown>
    if (!isFiniteNumber(k.t) || k.t < 0) return { ok: false, error: `key ${i}: t must be a finite number >= 0` }
    const keyTime = k.t
    if (povs?.some(p => p.from < keyTime && keyTime < p.to)) return { ok: false, error: `key ${i}: inside a pov segment` }
    if (i > 0) {
      const prevT = keys[i - 1].t
      if (k.t < prevT) return { ok: false, error: `key ${i}: keys are not sorted by t` }
      if (k.t === prevT && k.ease !== 'cut') {
        return { ok: false, error: `key ${i}: a key sharing its time with key ${i - 1} must be a cut` }
      }
      if (k.ease !== 'cut' && k.t - prevT < CAMERA_SCRIPT_MIN_KEY_GAP_MS) {
        return {
          ok: false,
          error:
            `key ${i}: ${k.t - prevT} ms after key ${i - 1}; keys in a run must be at least ${CAMERA_SCRIPT_MIN_KEY_GAP_MS} ms apart ` +
            '(a move is a few keys with the spline between them, not a sampled path; a jump is a cut)',
        }
      }
    }
    const pos = parsePoint(k.pos)
    if ('error' in pos) return { ok: false, error: `key ${i}: pos ${pos.error}` }
    const look = parsePoint(k.look)
    if ('error' in look) return { ok: false, error: `key ${i}: look ${look.error}` }
    const out: CameraKey = { t: k.t, pos: pos.point, look: look.point }
    if (k.fov !== undefined) {
      if (!isFiniteNumber(k.fov) || k.fov < CAMERA_SCRIPT_FOV_MIN || k.fov > CAMERA_SCRIPT_FOV_MAX) {
        return { ok: false, error: `key ${i}: fov must be a finite number in [${CAMERA_SCRIPT_FOV_MIN}, ${CAMERA_SCRIPT_FOV_MAX}]` }
      }
      out.fov = k.fov
    }
    if (k.roll !== undefined) {
      if (!isFiniteNumber(k.roll)) return { ok: false, error: `key ${i}: roll must be a finite number` }
      out.roll = k.roll
    }
    if (k.ease !== undefined) {
      if (typeof k.ease !== 'string' || !EASES.includes(k.ease as Ease)) {
        return { ok: false, error: `key ${i}: ease must be one of ${EASES.join(', ')}` }
      }
      out.ease = k.ease as Ease
    }
    if (k.focus !== undefined) {
      const focus = parsePoint(k.focus)
      if ('error' in focus) return { ok: false, error: `key ${i}: focus ${focus.error}` }
      out.focus = focus.point
    }
    if (k.aperture !== undefined) {
      if (!isFiniteNumber(k.aperture) || k.aperture < CAMERA_SCRIPT_APERTURE_MIN || k.aperture > CAMERA_SCRIPT_APERTURE_MAX) {
        return {
          ok: false,
          error: `key ${i}: aperture must be an f-number in [${CAMERA_SCRIPT_APERTURE_MIN}, ${CAMERA_SCRIPT_APERTURE_MAX}]`,
        }
      }
      out.aperture = k.aperture
    }
    if (k.near !== undefined) {
      if (!isFiniteNumber(k.near) || k.near < CAMERA_SCRIPT_NEAR_MIN || k.near > CAMERA_SCRIPT_NEAR_MAX) {
        return {
          ok: false,
          error: `key ${i}: near must be world units in [${CAMERA_SCRIPT_NEAR_MIN}, ${CAMERA_SCRIPT_NEAR_MAX}]`,
        }
      }
      out.near = k.near
    }
    for (const field of ['weight', 'lookWeight'] as const) {
      const v = k[field]
      if (v === undefined) continue
      if (!isFiniteNumber(v) || v < 0 || v > CAMERA_SCRIPT_WEIGHT_MAX) {
        return { ok: false, error: `key ${i}: ${field} must be seconds in [0, ${CAMERA_SCRIPT_WEIGHT_MAX}]` }
      }
      out[field] = v
    }
    keys.push(out)
  }

  let clock: ScriptClock | undefined
  if (r.clock !== undefined) {
    const parsed = parseClock(r.clock)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    clock = parsed.clock
  }

  let holds: Hold[] | undefined
  if (r.holds !== undefined) {
    const parsed = parseHolds(r.holds)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    holds = parsed.holds
  }

  let shakes: CameraShake[] | undefined
  if (r.shakes !== undefined) {
    const parsed = parseShakes(r.shakes)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    shakes = parsed.shakes
  }

  let noise: CameraNoise | undefined
  if (r.noise !== undefined) {
    const parsed = parseNoise(r.noise)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    noise = parsed.noise
  }

  let look: FilmLook | undefined
  if (r.look !== undefined) {
    const parsed = parseFilmLook(r.look)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    look = parsed.look
  }
  let lights: HeroLight[] | undefined
  if (r.lights !== undefined) {
    const parsed = parseHeroLights(r.lights)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    lights = parsed.lights
  }

  let aids: Partial<Aids3d> | undefined
  if (r.aids !== undefined) {
    const parsed = parseScriptAids(r.aids)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    aids = parsed.aids
  }

  const script: CameraScript = { version: r.version, matchId: r.matchId, name: r.name, keys }
  if (povs !== undefined) script.povs = povs
  if (clock !== undefined) script.clock = clock
  if (holds !== undefined) script.holds = holds
  if (shakes !== undefined) script.shakes = shakes
  if (noise !== undefined) script.noise = noise
  if (look !== undefined) script.look = look
  if (lights !== undefined) script.lights = lights
  if (aids !== undefined) script.aids = aids
  if (r.deathHoldMs !== undefined) {
    const v = r.deathHoldMs
    if (!isFiniteNumber(v) || v < 0 || v > CAMERA_SCRIPT_DEATH_HOLD_MAX_MS) {
      return { ok: false, error: `deathHoldMs must be document milliseconds in [0, ${CAMERA_SCRIPT_DEATH_HOLD_MAX_MS}]` }
    }
    script.deathHoldMs = v
  }
  if (r.outlines !== undefined) {
    if (typeof r.outlines !== 'boolean') return { ok: false, error: 'outlines must be true or false' }
    script.outlines = r.outlines
  }
  if (r.pace !== undefined) {
    if (!CAMERA_PACES.includes(r.pace as CameraPace)) return { ok: false, error: `pace must be one of ${CAMERA_PACES.join(', ')}` }
    script.pace = r.pace as CameraPace
  }
  if (r.shockLook !== undefined) {
    if (!SHOCK_LOOKS.includes(r.shockLook as ShockLook)) return { ok: false, error: `shockLook must be one of ${SHOCK_LOOKS.join(', ')}` }
    script.shockLook = r.shockLook as ShockLook
  }
  return { ok: true, script }
}

/** Validates a raw `aids` object; returns a clean partial copy of only the known boolean fields, or a short reason. */
function parseScriptAids(raw: unknown): { aids: Partial<Aids3d> } | { error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { error: 'aids must be an object' }
  const r = raw as Record<string, unknown>
  const aids: Partial<Aids3d> = {}
  for (const key of Object.keys(r)) {
    const k = key as keyof Aids3d
    if (!AIDS3D_ORDER.includes(k)) return { error: `aids.${key} is not a known aid (one of ${AIDS3D_ORDER.join(', ')})` }
    const v = r[key]
    if (typeof v !== 'boolean') return { error: `aids.${key} must be true or false` }
    aids[k] = v
  }
  return { aids }
}

/** Validates a raw `shakes` array; returns a clean copy with only the known fields, or a short reason. */
function parseShakes(raw: unknown): { shakes: CameraShake[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'shakes must be an array' }
  if (raw.length > CAMERA_SHAKES_MAX) return { error: `shakes has ${raw.length} entries; at most ${CAMERA_SHAKES_MAX}` }
  const shakes: CameraShake[] = []
  for (let i = 0; i < raw.length; i++) {
    const e = raw[i]
    if (typeof e !== 'object' || e === null) return { error: `shakes[${i}] is not an object` }
    const s = e as Record<string, unknown>
    if (!isFiniteNumber(s.at) || s.at < 0) return { error: `shakes[${i}].at must be a finite number >= 0` }
    if (i > 0 && s.at < shakes[i - 1].at) return { error: `shakes[${i}].at: shakes are not sorted by at` }
    if (!isFiniteNumber(s.amp) || s.amp <= 0 || s.amp > CAMERA_SHAKE_AMP_MAX) {
      return { error: `shakes[${i}].amp must be degrees in (0, ${CAMERA_SHAKE_AMP_MAX}]` }
    }
    if (!isFiniteNumber(s.decay) || s.decay <= 0 || s.decay > CAMERA_SHAKE_DECAY_MAX) {
      return { error: `shakes[${i}].decay must be milliseconds in (0, ${CAMERA_SHAKE_DECAY_MAX}]` }
    }
    const out: CameraShake = { at: s.at, amp: s.amp, decay: s.decay }
    if (s.freq !== undefined) {
      if (!isFiniteNumber(s.freq) || s.freq <= 0 || s.freq > CAMERA_SHAKE_FREQ_MAX) {
        return { error: `shakes[${i}].freq must be Hz in (0, ${CAMERA_SHAKE_FREQ_MAX}]` }
      }
      out.freq = s.freq
    }
    shakes.push(out)
  }
  return { shakes }
}

/** Validates a raw `noise` object; returns a clean copy with only the known fields, or a short reason. */
function parseNoise(raw: unknown): { noise: CameraNoise } | { error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { error: 'noise must be an object' }
  const r = raw as Record<string, unknown>
  const out: CameraNoise = { yawDeg: 0, pitchDeg: 0, rollDeg: 0, seed: 0 }
  for (const field of ['yawDeg', 'pitchDeg', 'rollDeg'] as const) {
    const v = r[field]
    if (!isFiniteNumber(v) || v < 0 || v > CAMERA_NOISE_DEG_MAX) {
      return { error: `noise.${field} must be degrees in [0, ${CAMERA_NOISE_DEG_MAX}]` }
    }
    out[field] = v
  }
  if (!isFiniteNumber(r.seed) || !Number.isSafeInteger(r.seed)) return { error: 'noise.seed must be a safe integer' }
  out.seed = r.seed
  return { noise: out }
}

/** The OpenSimplex field per noise seed (its permutation is built once). */
const noiseFields = new Map<number, OpenSimplex2d>()

/**
 * The game's camera rotation noise at script ms `sMs`, in degrees about the camera's own axes:
 * lane i's offset is its peak times `noise2(i, t)` with t in script seconds (the game advances
 * t by 1.0 * dt: one noise unit per second). CONFIRMED (the Library, exe static reads): the
 * OpenSimplex 2D field, x = lane, y = t, peaks in degrees. INFERRED: lane 0 is yaw (about game Z),
 * lane 1 pitch (about Y), lane 2 roll (about X), from the engine's Euler-to-quaternion taking
 * the offsets in (z, y, x) order with Halo's +X forward and Z up.
 */
export function noiseAt(noise: CameraNoise | undefined, sMs: number): ShakeAngles {
  if (!noise) return { yawDeg: 0, pitchDeg: 0, rollDeg: 0 }
  let field = noiseFields.get(noise.seed)
  if (!field) {
    field = openSimplex2d(noise.seed)
    noiseFields.set(noise.seed, field)
  }
  const t = sMs / 1000
  return {
    yawDeg: noise.yawDeg * field.noise2(0, t),
    pitchDeg: noise.pitchDeg * field.noise2(1, t),
    rollDeg: noise.rollDeg * field.noise2(2, t),
  }
}

/** A shake's rotations at one time, in degrees about the camera's own axes (zero: no shake). */
export interface ShakeAngles {
  yawDeg: number
  pitchDeg: number
  rollDeg: number
}

/** The camera pose in THREE coordinates. */
export interface ScriptPose {
  position: ScriptVec3
  target: ScriptVec3
  verticalFov: number
  rollDeg: number
  /**
   * The lens's focus distance (world units, along the view axis), or null when the script has
   * no depth of field (no key carries an `aperture`).
   */
  focusDistance: number | null
  /** The lens's f-number, or null when the script has no depth of field. */
  aperture: number | null
  /** The camera shake at this time (`shakeAt`), applied on top of the pose's orientation. */
  shake: ShakeAngles
  /**
   * The map's cutaway depth (world units, `mapCut3d`), or null when no key of the current run
   * carries a `near` (nothing is cut).
   */
  near: number | null
}

/** scriptOutlines: whether a script lets the team outline draw (`outlines`, default true); no script, true. */
export function scriptOutlines(script: CameraScript | null): boolean {
  return script?.outlines !== false
}

/** scriptShockLook: the Shock Rifle shot's look a script asks for (`shockLook`, default 'beam'); no script, 'beam'. */
export function scriptShockLook(script: CameraScript | null): ShockLook {
  return script?.shockLook ?? 'beam'
}

/**
 * A player's feet in GAME coordinates (already floor-adjusted by the caller) and heading (deg) at
 * document ms `tMs`; null when unknown. `sMs` is the script time the answer is for (the holds
 * active then, `hold3d`); absent, the current script time. The camera's weight reads the path at
 * past script times, so their answers must not depend on the time being drawn.
 */
export interface ScriptSubjects {
  feetAt(xuid: string, tMs: number, sMs?: number): { x: number; y: number; z: number; h: number } | null
  /** An object's center (a player's body) in GAME coordinates at document ms `tMs`; null when unknown. Absent: object points resolve to nothing. */
  objectAt?(object: SceneObject, tMs: number): Vec3 | null
}

/** circularMeanDeg — the mean direction of a set of angles in degrees, in [0, 360). */
export function circularMeanDeg(degs: readonly number[]): number {
  let sx = 0
  let sy = 0
  for (const d of degs) {
    const rad = (d * Math.PI) / 180
    sx += Math.cos(rad)
    sy += Math.sin(rad)
  }
  let deg = (Math.atan2(sy, sx) * 180) / Math.PI
  if (deg < 0) deg += 360
  // A mean that sits on the 359/0 seam within float noise reads as just under 360; it is 0.
  if (deg > 360 - 1e-9) deg = 0
  return deg
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u
}

function easeOf(ease: Ease, u: number): number {
  switch (ease) {
    case 'smooth':
      return u * u * (3 - 2 * u)
    case 'linear':
      return u
    case 'in':
      return u * u
    case 'out':
      return 1 - (1 - u) * (1 - u)
    case 'cut':
      return u
  }
}

/** The integral of an ease curve from 0 to u; E(u) in the closed form. 0 for cut, which holds the previous rate until it jumps. */
function easeIntegral(ease: Ease, u: number): number {
  switch (ease) {
    case 'smooth':
      return u * u * u - (u * u * u * u) / 2
    case 'linear':
      return (u * u) / 2
    case 'in':
      return (u * u * u) / 3
    case 'out':
      return u * u - (u * u * u) / 3
    case 'cut':
      return 0
  }
}

/** The POV active at script time, with an exclusive end. */
export function scriptPovAt(script: CameraScript, sMs: number): CameraPov | null {
  return script.povs?.find(p => p.from <= sMs && sMs < p.to) ?? null
}

/**
 * The script's clock view: script time to document time, the rate at script time, and the
 * script's RANGE in script ms: `startMs` (its first key, segment, hold or rate entry) to
 * `lengthMs` (its last). Preview and export play the range, never script time 0 to the start.
 */
export interface ScriptClockView {
  docMsAt(s: number): number
  rateAt(s: number): number
  startMs: number
  lengthMs: number
}

/**
 * The script ms where the shot starts: the earliest of its first key, first player segment,
 * first hold and first clock entry (0 for an empty script). A clock-less script made on the film
 * keys at document time, so its shot starts at its first key, not at the film's start.
 */
export function scriptStartMs(script: CameraScript): number {
  let start = Infinity
  if (script.keys.length > 0) start = Math.min(start, script.keys[0].t)
  if (script.povs !== undefined && script.povs.length > 0) start = Math.min(start, script.povs[0].from)
  for (const h of script.holds ?? []) start = Math.min(start, h.at)
  if (script.clock !== undefined && script.clock.rates.length > 0) start = Math.min(start, script.clock.rates[0].s)
  return Number.isFinite(start) ? Math.max(0, start) : 0
}

/**
 * Maps a script's clock to document time. Without a clock, script time IS document time
 * (start 0, rate 1). With one, `docMs(s) = startMs + ∫₀ˢ rate`, in closed form per segment
 * (each ease's integral), so it is a pure function of s and the export samples it exactly.
 */
export function scriptClockOf(script: CameraScript): ScriptClockView {
  const keys = script.keys
  const lastKeyT = keys.length > 0 ? keys[keys.length - 1].t : 0

  const lastPovT = script.povs?.[script.povs.length - 1]?.to ?? 0
  const clock = script.clock
  if (clock === undefined) {
    const lengthMs = Math.max(lastKeyT, lastPovT)
    return {
      docMsAt: (s: number): number => s,
      rateAt: (): number => 1,
      startMs: Math.min(scriptStartMs(script), lengthMs),
      lengthMs,
    }
  }

  const { startMs, rates } = clock
  const n = rates.length
  const firstS = rates[0].s
  const lastS = rates[n - 1].s

  // Cumulative document ms at each entry's s: cum[i] = ∫₀^{s_i} rate.
  const cum: number[] = new Array(n)
  cum[0] = rates[0].rate * firstS // constant first rate on [0, s_0]
  for (let i = 1; i < n; i++) {
    const L = rates[i].s - rates[i - 1].s
    const r0 = rates[i - 1].rate
    const r1 = rates[i].rate
    cum[i] = cum[i - 1] + (L === 0 ? 0 : L * (r0 + (r1 - r0) * easeIntegral(rates[i].ease, 1)))
  }

  // The entry i such that rates[i-1].s <= s <= rates[i].s (callers ensure firstS < s < lastS).
  const segment = (s: number): number => {
    let i = 1
    while (rates[i].s < s) i++
    return i
  }

  return {
    docMsAt(s: number): number {
      if (s <= firstS) return startMs + rates[0].rate * s // constant first rate
      if (s >= lastS) return startMs + cum[n - 1] + rates[n - 1].rate * (s - lastS) // constant last rate
      const i = segment(s)
      const s0 = rates[i - 1].s
      const s1 = rates[i].s
      if (s0 === s1) return startMs + cum[i - 1] // zero-length segment: no integral
      const L = s1 - s0
      const u = (s - s0) / L
      const r0 = rates[i - 1].rate
      const r1 = rates[i].rate
      return startMs + cum[i - 1] + L * (r0 * u + (r1 - r0) * easeIntegral(rates[i].ease, u))
    },
    rateAt(s: number): number {
      if (s < firstS) return rates[0].rate
      if (s >= lastS) return rates[n - 1].rate
      const i = segment(s)
      const s0 = rates[i - 1].s
      const s1 = rates[i].s
      const r0 = rates[i - 1].rate
      const r1 = rates[i].rate
      if (s0 === s1) return r1 // two entries at one s: the later wins from that s on
      const u = (s - s0) / (s1 - s0)
      if (rates[i].ease === 'cut') return u >= 1 ? r1 : r0 // cut: the previous rate holds until s1, then jumps
      return r0 + (r1 - r0) * easeOf(rates[i].ease, u)
    },
    startMs: Math.min(scriptStartMs(script), Math.max(lastKeyT, lastS, lastPovT)),
    lengthMs: Math.max(lastKeyT, lastS, lastPovT),
  }
}

/** A player point's default smoothing (document ms, `PlayerPoint.smooth`). */
export const PLAYER_SMOOTH_DEFAULT_MS = 250
export const PLAYER_SMOOTH_MAX_MS = 2000
/**
 * The smoothing's sample spacing target (document ms) and its bounds per side. Samples finer than
 * the tracks' 30 Hz points keep the replication noise from aliasing through a coarse comb: the
 * default 250 ms takes 13 per side (27 in all, every 19 ms); 2000 ms takes the cap, 24 per side.
 */
const SMOOTH_STEP_MS = 20
const SMOOTH_SIDE_MIN = 3
const SMOOTH_SIDE_MAX = 24
/**
 * Faster than this between two neighboring smoothing samples (world units per second, about
 * 150 m/s, beyond any vehicle) is a teleport, a respawn or a gap, not motion: the window stops
 * on that side, so the camera cuts with the player instead of gliding across the map.
 */
const SMOOTH_JUMP_U_PER_S = 50

/**
 * smoothedFeet: the feet of `xuid` around document ms `tMs` as a centered Gaussian average over
 * ±`smooth` (sigma = smooth / 2, samples every ~20 ms, `SMOOTH_STEP_MS`). The film is known
 * ahead, so a centered window removes the tracks' remaining micro-jitter with no lag: on a
 * constant velocity the average is the center itself (on a curve it sits slightly inside the
 * turn, by about acceleration * sigma^2 / 2). A side stops at an unknown sample or at a jump
 * (`SMOOTH_JUMP_U_PER_S`), and the weights renormalize. A pure function of `tMs`.
 */
function smoothedFeet(xuid: string, tMs: number, sMs: number, smooth: number, subjects: ScriptSubjects, center: Vec3): Vec3 {
  if (smooth <= 0) return center
  const sigma = smooth / 2
  const side = Math.min(SMOOTH_SIDE_MAX, Math.max(SMOOTH_SIDE_MIN, Math.ceil(smooth / SMOOTH_STEP_MS)))
  const step = smooth / side
  const maxStep = (SMOOTH_JUMP_U_PER_S * step) / 1000
  let sx = center[0]
  let sy = center[1]
  let sz = center[2]
  let sw = 1
  for (const dir of [-1, 1]) {
    let px = center[0]
    let py = center[1]
    let pz = center[2]
    for (let i = 1; i <= side; i++) {
      const s = subjects.feetAt(xuid, tMs + dir * i * step, sMs)
      if (s === null || Math.hypot(s.x - px, s.y - py, s.z - pz) > maxStep) break
      const d = i * step
      const w = Math.exp(-(d * d) / (2 * sigma * sigma))
      sx += s.x * w
      sy += s.y * w
      sz += s.z * w
      sw += w
      px = s.x
      py = s.y
      pz = s.z
    }
  }
  return [sx / sw, sy / sw, sz / sw]
}

/**
 * Resolves a point at the time being drawn (document ms `tMs`, script ms `sMs`) into GAME
 * coordinates; null when the player is unknown.
 */
function resolvePoint(point: ScriptPoint, tMs: number, sMs: number, subjects: ScriptSubjects, isLook: boolean): Vec3 | null {
  if (point.at === 'world') return point.point
  if (point.at === 'object') {
    const c = subjects.objectAt?.(point.object, tMs) ?? null
    if (c === null) return null
    const o = point.offset ?? [0, 0, 0]
    return [c[0] + o[0], c[1] + o[1], c[2] + o[2]]
  }
  const raw = subjects.feetAt(point.xuid, tMs, sMs)
  if (raw === null) return null
  const [x, y, z] = smoothedFeet(point.xuid, tMs, sMs, point.smooth ?? PLAYER_SMOOTH_DEFAULT_MS, subjects, [raw.x, raw.y, raw.z])
  const feet = { x, y, z, h: raw.h }
  // A look point WITHOUT an offset aims at the body center; every other point uses [0,0,0].
  const offset: ScriptVec3 = point.offset ?? (isLook ? [0, 0, BODY_CENTER] : [0, 0, 0])
  if (point.relative === 'heading') {
    // The heading is a circular mean over 8 samples ending at tMs; a pure function of tMs.
    const window = point.window ?? HEADING_WINDOW_DEFAULT_MS
    const samples: number[] = []
    for (let i = 0; i < 8; i++) {
      const s = subjects.feetAt(point.xuid, tMs - (window * i) / 7, sMs)
      if (s !== null) samples.push(s.h)
    }
    const h = samples.length > 0 ? circularMeanDeg(samples) : feet.h
    const rad = (h * Math.PI) / 180
    // fwd = (cos h, sin h, 0), left = (-sin h, cos h, 0); the offset's axes are x fwd, y left, z up.
    const fx = Math.cos(rad)
    const fy = Math.sin(rad)
    return [
      feet.x + fx * offset[0] - fy * offset[1],
      feet.y + fy * offset[0] + fx * offset[1],
      feet.z + offset[2],
    ]
  }
  return [feet.x + offset[0], feet.y + offset[1], feet.z + offset[2]]
}

/** The reflection of `other` across `base` (the phantom a run's end mirrors through its neighbor). */
function mirrorVec(base: Vec3, other: Vec3): Vec3 {
  return [2 * base[0] - other[0], 2 * base[1] - other[1], 2 * base[2] - other[2]]
}

/**
 * Centripetal Catmull-Rom (alpha 0.5, Barry-Goldman form) between P1 and P2 at u, steered by P0 and P3.
 * P1 and P2 coinciding has nothing to interpolate: the result is P1. A neighbor that coincides with an
 * end point would collapse a centripetal knot to a forced straight line, so it is replaced by the
 * mirrored phantom (2*P1 - P2, or 2*P2 - P1) and its distance recomputed: the segment keeps curving,
 * and the result is never NaN.
 */
function catmullRom(P0: Vec3, P1: Vec3, P2: Vec3, P3: Vec3, u: number): Vec3 {
  const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const d2 = Math.sqrt(dist(P1, P2))
  if (d2 < CR_EPS) return [P1[0], P1[1], P1[2]]
  let Q0 = P0
  let Q3 = P3
  let d1 = Math.sqrt(dist(P0, P1))
  if (d1 < CR_EPS) {
    Q0 = mirrorVec(P1, P2)
    d1 = Math.sqrt(dist(Q0, P1))
  }
  let d3 = Math.sqrt(dist(P2, P3))
  if (d3 < CR_EPS) {
    Q3 = mirrorVec(P2, P1)
    d3 = Math.sqrt(dist(Q3, P2))
  }
  // Knots: P1 at T1, P2 at T2; the span P1..P2 is normalized to u.
  const T1 = d1
  const T2 = d1 + d2
  const T3 = T2 + d3
  const T = T1 + u * d2
  // First pass: three linear interpolations.
  const ax = lerp(Q0[0], P1[0], T / T1)
  const ay = lerp(Q0[1], P1[1], T / T1)
  const az = lerp(Q0[2], P1[2], T / T1)
  const bx = lerp(P1[0], P2[0], u)
  const by = lerp(P1[1], P2[1], u)
  const bz = lerp(P1[2], P2[2], u)
  const cx = lerp(P2[0], Q3[0], (T - T2) / d3)
  const cy = lerp(P2[1], Q3[1], (T - T2) / d3)
  const cz = lerp(P2[2], Q3[2], (T - T2) / d3)
  // Second pass.
  const dx = lerp(ax, bx, T / T2)
  const dy = lerp(ay, by, T / T2)
  const dz = lerp(az, bz, T / T2)
  const ex = lerp(bx, cx, (T - T1) / (T3 - T1))
  const ey = lerp(by, cy, (T - T1) / (T3 - T1))
  const ez = lerp(bz, cz, (T - T1) / (T3 - T1))
  return [lerp(dx, ex, u), lerp(dy, ey, u), lerp(dz, ez, u)]
}

/**
 * The scripted camera pose at script ms `sMs`, in THREE coordinates, or null for a keyless
 * script. Keys interpolate on script time; every player anchor resolves at the clock's document
 * time `docMsAt(sMs)` (the time the world is at), so the camera can move on a slow or frozen
 * world. A key before the first key holds the first key, a cut key holds the previous key, both
 * still resolved at the document time, so a held player key keeps following its player.
 *
 * A run with a `weight` puts a spring between that scripted path and the camera (`weightedPose`):
 * the camera lags, settles and slightly overshoots, still a pure function of `sMs`.
 */
export function evaluateCameraScript(
  script: CameraScript,
  sMs: number,
  subjects: ScriptSubjects,
  baseGameFov: number,
): ScriptPose | null {
  const raw = rawPose(script, sMs, subjects, baseGameFov)
  if (raw === null) return null
  return weightedPose(script, sMs, subjects, baseGameFov, raw)
}

/** How the pose's focus distance follows the camera (`RawPose.focus`). */
type FocusRule = { kind: 'look' } | { kind: 'point'; point: Vec3 } | { kind: 'curve' } | { kind: 'none' }

/** The scripted pose at one time with what the weight needs: the run, the segment, the points in GAME coordinates. */
interface RawPose {
  pose: ScriptPose
  a: number
  b: number
  k: number
  /** The run's timing, or null when key k is held (before the first key, or after the run's last). */
  run: RunTiming | null
  pos: Vec3
  look: Vec3
  /** `look`: the distance to the target; `point`: the axial distance to a fixed focus; `curve`: a pulled focus (kept). */
  focus: FocusRule
}

/** The scripted pose (no weight) at script ms `sMs`: the path the camera's spring follows. */
function rawPose(script: CameraScript, sMs: number, subjects: ScriptSubjects, baseGameFov: number): RawPose | null {
  const keys = script.keys
  if (keys.length === 0) return null

  const tMs = scriptClockOf(script).docMsAt(sMs) // document time: where the world is

  const isCut = (i: number): boolean => keys[i].ease === 'cut' || (i > 0 && (script.povs?.some(p => keys[i - 1].t < p.to && keys[i].t >= p.to) ?? false))
  // Two keys are in the same run when no cut key sits between them (a cut key starts a new run).
  const sameRun = (a: number, b: number): boolean => {
    for (let i = Math.min(a, b) + 1; i <= Math.max(a, b); i++) if (isCut(i)) return false
    return true
  }

  // k = the last key at or before sMs (script time); before key 0, k = 0 and key 0 holds.
  let k = 0
  for (let i = 0; i < keys.length; i++) if (keys[i].t <= sMs) k = i

  // An unresolved point takes the resolved point of the same field on the nearest earlier key
  // in the same run, else the nearest later key in the same run, else the world origin.
  const resolve = (i: number, field: 'pos' | 'look'): Vec3 => {
    const point = keys[i][field]
    const direct = resolvePoint(point, tMs, sMs, subjects, field === 'look')
    if (direct !== null) return direct
    for (let j = i - 1; j >= 0; j--) {
      if (!sameRun(j, i)) break
      const earlier = resolvePoint(keys[j][field], tMs, sMs, subjects, field === 'look')
      if (earlier !== null) return earlier
    }
    for (let j = i + 1; j < keys.length; j++) {
      if (!sameRun(i, j)) break
      const later = resolvePoint(keys[j][field], tMs, sMs, subjects, field === 'look')
      if (later !== null) return later
    }
    return [0, 0, 0]
  }

  // The run holding key k: from key a (key 0, or the cut that starts it) to key b (its last).
  let a = k
  while (a > 0 && !isCut(a)) a--
  let b = k
  while (b + 1 < keys.length && !isCut(b + 1)) b++

  const jolt = shakeAt(script.shakes, sMs)
  const wobble = noiseAt(script.noise, sMs)
  // The camera turns by the sum of the jolts and the steady noise (both small offsets about its own axes).
  const shake: ShakeAngles = {
    yawDeg: jolt.yawDeg + wobble.yawDeg,
    pitchDeg: jolt.pitchDeg + wobble.pitchDeg,
    rollDeg: jolt.rollDeg + wobble.rollDeg,
  }
  const apertures = apertureTrack(keys)
  const nears = nearTrack(keys, a, b)
  // A key's focus point: its own `focus`, else (or unresolved) its look point.
  const focusPoint = (i: number, look: Vec3): Vec3 => {
    const focus = keys[i].focus
    return (focus && resolvePoint(focus, tMs, sMs, subjects, true)) ?? look
  }

  if (sMs < keys[0].t || k === b) {
    // Hold key k: its points, resolved at the document time.
    const pos = resolve(k, 'pos')
    const look = resolve(k, 'look')
    const focus = apertures ? focusPoint(k, look) : look
    const pose: ScriptPose = {
      position: toThree(...pos),
      target: toThree(...look),
      verticalFov: verticalFovOf(keys[k].fov ?? baseGameFov),
      rollDeg: keys[k].roll ?? 0,
      focusDistance: apertures ? axialDistance(pos, look, focus) : null,
      aperture: apertures ? apertures[k] : null,
      shake,
      near: nears ? nears[k] : null,
    }
    const rule: FocusRule = !apertures ? { kind: 'none' } : focus === look ? { kind: 'look' } : { kind: 'point', point: focus }
    return { pose, a, b, k, run: null, pos, look, focus: rule }
  }

  // A RUN IS ONE MOVE (docs/design/camera-scripts.md, "Timing"): its ends ease as the first and
  // last segment's `ease` asks, and in between the motion never stops at a key: distance along
  // the spline, fov and roll each follow one C1 monotone curve of time through the keys.
  const run: RunTiming = {
    a,
    b,
    t: (i) => keys[i].t,
    easeStart: easesFromRest(keys[a + 1].ease),
    easeEnd: easesToRest(keys[b].ease),
  }
  const cache = new Map<string, Vec3>()
  const at = (field: 'pos' | 'look') => (i: number): Vec3 => {
    const id = `${field}${i}`
    let p = cache.get(id)
    if (p === undefined) {
      p = resolve(i, field)
      cache.set(id, p)
    }
    return p
  }
  const fovOf = (i: number): number => keys[i].fov ?? baseGameFov
  const rollOf = (i: number): number => keys[i].roll ?? 0

  // EVEN PACE: the camera's position moves at one speed over the run, and every other curve
  // (look, fov, roll, lens, weight) passes each key when the position does: the run's key times
  // are replaced by the times the even motion reaches them, and k by the segment it is in.
  const even = script.pace === 'even' ? evenRun(at('pos'), run, sMs) : null
  if (even !== null) {
    run.t = (i) => even.times[i - a]
    k = a
    while (k + 1 < b && even.times[k + 1 - a] <= sMs) k++
  }

  const gamePos = even !== null ? even.pos : pathAt(at('pos'), run, k, sMs)
  const gameLook = pathAt(at('look'), run, k, sMs)
  const position = toThree(...gamePos)
  const target = toThree(...gameLook)
  let focusDistance: number | null = null
  let aperture: number | null = null
  let focus: FocusRule = { kind: 'none' }
  if (apertures) {
    // The aperture moves in stops (log2 of the f-number), the way a lens's iris ring turns.
    aperture = 2 ** curveAt((i) => Math.log2(apertures[i]), run, k, sMs)
    let runFocuses = false
    for (let i = a; i <= b; i++) if (keys[i].focus) runFocuses = true
    if (runFocuses) {
      // A pulled focus: the key's focus distances, on the same C1 curve as fov.
      const focusCache = new Map<number, number>()
      const focusOf = (i: number): number => {
        let d = focusCache.get(i)
        if (d === undefined) {
          const look = at('look')(i)
          d = axialDistance(at('pos')(i), look, focusPoint(i, look))
          focusCache.set(i, d)
        }
        return d
      }
      focusDistance = Math.max(CAMERA_SCRIPT_MIN_FOCUS_U, curveAt(focusOf, run, k, sMs))
      focus = { kind: 'curve' }
    } else {
      focus = { kind: 'look' }
      // Focus on the look point: exactly the distance to the target being looked at, at every frame.
      focusDistance = Math.max(
        CAMERA_SCRIPT_MIN_FOCUS_U,
        Math.hypot(target[0] - position[0], target[1] - position[1], target[2] - position[2]),
      )
    }
  }

  const pose: ScriptPose = {
    position,
    target,
    verticalFov: verticalFovOf(curveAt(fovOf, run, k, sMs)),
    rollDeg: curveAt(rollOf, run, k, sMs),
    focusDistance,
    aperture,
    shake,
    // The monotone curve never leaves the keys' range; the clamp only guards float noise.
    near: nears
      ? Math.min(CAMERA_SCRIPT_NEAR_MAX, Math.max(CAMERA_SCRIPT_NEAR_MIN, curveAt((i) => nears[i], run, k, sMs)))
      : null,
  }
  return { pose, a, b, k, run, pos: gamePos, look: gameLook, focus }
}

/**
 * The settle times of one field (`weight` or `lookWeight`) on every key of the run [a, b]
 * (indexed by key), or null when no key of the run carries one. A key without one takes the
 * nearest earlier key's in the run, else the nearest later key's (the `near` rule): a weight
 * never crosses a cut.
 */
function weightTrack(keys: readonly CameraKey[], a: number, b: number, field: 'weight' | 'lookWeight'): number[] | null {
  let last: number | undefined
  for (let i = a; i <= b && last === undefined; i++) last = keys[i][field]
  if (last === undefined) return null
  const out: number[] = []
  for (let i = a; i <= b; i++) {
    const v = keys[i][field]
    if (v !== undefined) last = v
    out[i] = last
  }
  return out
}

/** A run's settle time at script ms `sMs` (seconds): the key's on a held key, else the run's C1 curve through its keys. */
function settleAt(track: readonly number[] | null, raw: RawPose, sMs: number): number {
  if (track === null) return 0
  const v = raw.run === null ? track[raw.k] : curveAt((i) => track[i], raw.run, raw.k, sMs)
  return v >= CAMERA_WEIGHT_MIN_S ? v : 0
}

/** The path samples of one run, by grid key (`gridKey`: game pos xyz, look xyz), plus the run's first pose. */
interface RunSamples {
  grid: Map<number, Float64Array>
  start: Float64Array | null
  /** The run's subjects as they answered when the samples were taken (`subjectsPrint`). */
  print: string
}
/** At most this many samples are kept per run (a window holds at most about 100); past it the run starts over. */
const WEIGHT_CACHE_MAX = 4096
/**
 * The weight's path samples, per script object, per subjects object, per run (its first key).
 * A sample is the scripted pose at a grid time, a pure function of (script, subjects, time): the
 * subjects answer for the script time asked (`ScriptSubjects.feetAt`'s `sMs`, the holds then), so
 * a cached sample is exactly what a fresh evaluation gives. The run starts over when its
 * subjects answer differently at its first key (`subjectsPrint`: a new followed player's floor,
 * tracks that finished loading).
 */
const weightCache = new WeakMap<CameraScript, WeakMap<ScriptSubjects, Map<number, RunSamples>>>()

function runSamplesOf(script: CameraScript, subjects: ScriptSubjects, a: number, print: string): RunSamples {
  let bySubjects = weightCache.get(script)
  if (!bySubjects) {
    bySubjects = new WeakMap()
    weightCache.set(script, bySubjects)
  }
  let runs = bySubjects.get(subjects)
  if (!runs) {
    runs = new Map()
    bySubjects.set(subjects, runs)
  }
  let samples = runs.get(a)
  if (!samples || samples.print !== print || samples.grid.size > WEIGHT_CACHE_MAX) {
    samples = { grid: new Map(), start: null, print }
    runs.set(a, samples)
  }
  return samples
}

/** The run's players' raw answers at its first key (script ms `tA`, document ms `docMs`), as one string. */
function subjectsPrint(keys: readonly CameraKey[], a: number, b: number, subjects: ScriptSubjects, docMs: number, tA: number): string {
  let print = ''
  for (let i = a; i <= b; i++) {
    for (const p of [keys[i].pos, keys[i].look]) {
      if (p.at !== 'player') continue
      const f = subjects.feetAt(p.xuid, docMs, tA)
      print += f === null ? `${p.xuid}:-;` : `${p.xuid}:${f.x},${f.y},${f.z},${f.h};`
    }
  }
  return print
}

/** The scripted pose's points at script ms `s` (game pos, then look), as one sample. */
function sampleAt(script: CameraScript, s: number, subjects: ScriptSubjects, baseGameFov: number): Float64Array {
  const raw = rawPose(script, s, subjects, baseGameFov) as RawPose // the script has keys: the caller has a pose
  const out = new Float64Array(6)
  out[0] = raw.pos[0]
  out[1] = raw.pos[1]
  out[2] = raw.pos[2]
  out[3] = raw.look[0]
  out[4] = raw.look[1]
  out[5] = raw.look[2]
  return out
}

/** Scratch knots for `weightedPose` (ages in seconds, 6 values per knot), grown as needed. */
let knotTaus = new Float64Array(0)
let knotValues = new Float64Array(0)

/** The coarsest grid level: a step of CAMERA_WEIGHT_STEP_MS * 8 (15 Hz). */
const GRID_LEVEL_MAX = 3

/**
 * The sample grid's level for a settle time (seconds): the grid step is CAMERA_WEIGHT_STEP_MS
 * times 2^level, the coarsest power of two that keeps at least CAMERA_WEIGHT_STEPS_PER_SETTLE
 * steps in one settle time, at most GRID_LEVEL_MAX (120 Hz below a weight of 0.13 s, 60 Hz to
 * 0.27 s, 30 Hz to 0.53 s, 15 Hz beyond). A spring of a long weight passes only slow motion, so
 * the coarser grid loses nothing visible (a straight line between samples cuts a curve's corner
 * by its acceleration * step^2 / 12: about 0.003 u at 30 Hz for a sprinting turn) and keeps a
 * window at about 45 samples (135 at 3 s); a power of two keeps the levels' grid times nested.
 */
function gridLevel(settleS: number): number {
  const ratio = (settleS * 1000) / (CAMERA_WEIGHT_STEP_MS * CAMERA_WEIGHT_STEPS_PER_SETTLE)
  return ratio < 2 ? 0 : Math.min(GRID_LEVEL_MAX, Math.floor(Math.log2(ratio)))
}
/**
 * The pose with the run's weight (docs/design/camera-scripts.md, `weight`): the position and the
 * look point each follow the scripted path through their own spring (`cameraWeight3d`), as the
 * convolution of the path over the last CAMERA_WEIGHT_WINDOW settle times, sampled on an absolute
 * grid of SCRIPT time (`gridLevel`) and held at the run's first key before it (the camera starts
 * at rest on it; a cut starts the next run on its first key exactly). A still path gives exactly
 * the path, so a held last key is reached. While the clock is frozen the script time still runs,
 * so the camera settles onto the frozen world. Fov, roll, aperture and near are not weighted; a
 * focus that follows the look point is measured to the weighted target. No weight on the run:
 * the scripted pose as is.
 */
function weightedPose(script: CameraScript, sMs: number, subjects: ScriptSubjects, baseGameFov: number, raw: RawPose): ScriptPose {
  const keys = script.keys
  const { a, b, pose } = raw
  const tA = keys[a].t
  if (sMs <= tA) return pose // at (or before) the run's first key the camera is at rest on it
  const posTrack = weightTrack(keys, a, b, 'weight')
  const lookTrack = weightTrack(keys, a, b, 'lookWeight') ?? posTrack
  const posSettle = settleAt(posTrack, raw, sMs)
  const lookSettle = settleAt(lookTrack, raw, sMs)
  if (posSettle === 0 && lookSettle === 0) return pose

  // The knots: the pose now (age 0), the grid samples strictly between the run's start and now,
  // newest first, back to the window's edge, and the run's first pose when the window reaches it.
  const settle = Math.max(posSettle, lookSettle)
  const level = gridLevel(settle)
  const step = CAMERA_WEIGHT_STEP_MS * 2 ** level
  const edge = sMs - CAMERA_WEIGHT_WINDOW * settle * 1000
  let newest = Math.ceil(sMs / step) - 1 // the newest grid time strictly before sMs
  if (newest * step >= sMs) newest-- // float noise at a grid time
  let first = Math.floor(tA / step) + 1 // the oldest grid time strictly after tA
  // A grid time on tA itself can come out a rounding above it: its sample would sit on the first pose's, and the spring divides by the time between.
  if (first * step <= tA + 1e-6) first++
  const windowOldest = Math.floor(edge / step) // at or before the window's edge
  const clamped = windowOldest < first // the window reaches back to the run's first key
  let oldest = clamped ? first : windowOldest
  if (oldest > newest) oldest = newest + 1 // no grid time in (tA, sMs)
  const n = 1 + (newest - oldest + 1) + (clamped ? 1 : 0)
  if (knotTaus.length < n) {
    knotTaus = new Float64Array(n * 2)
    knotValues = new Float64Array(n * 12)
  }
  const taus = knotTaus
  const values = knotValues
  taus[0] = 0
  values[0] = raw.pos[0]
  values[1] = raw.pos[1]
  values[2] = raw.pos[2]
  values[3] = raw.look[0]
  values[4] = raw.look[1]
  values[5] = raw.look[2]

  const print = subjectsPrint(keys, a, b, subjects, scriptClockOf(script).docMsAt(tA), tA)
  const samples = runSamplesOf(script, subjects, a, print)
  // A grid time's key: its index on the finest grid (levels nest), so a sample is shared across levels.
  const sampleOf = (i: number): Float64Array => {
    const gridKey = i * 2 ** level
    let p = samples.grid.get(gridKey)
    if (p === undefined) {
      p = sampleAt(script, i * step, subjects, baseGameFov) // i * step is gridKey * CAMERA_WEIGHT_STEP_MS exactly (a power of two)
      samples.grid.set(gridKey, p)
    }
    return p
  }

  let j = 1
  for (let i = newest; i >= oldest; i--, j++) {
    const p = sampleOf(i)
    taus[j] = (sMs - i * step) / 1000
    values.set(p, j * 6)
  }
  if (clamped) {
    let p = samples.start
    if (p === null) {
      p = sampleAt(script, tA, subjects, baseGameFov)
      samples.start = p
    }
    taus[j] = (sMs - tA) / 1000
    values.set(p, j * 6)
  }

  const gamePos: Vec3 = [raw.pos[0], raw.pos[1], raw.pos[2]]
  const gameLook: Vec3 = [raw.look[0], raw.look[1], raw.look[2]]
  const out = [0, 0, 0]
  if (posSettle > 0) {
    springApply(springOf(posSettle), taus, values, n, 6, 0, out)
    gamePos[0] = out[0]
    gamePos[1] = out[1]
    gamePos[2] = out[2]
  }
  if (lookSettle > 0) {
    springApply(springOf(lookSettle), taus, values, n, 6, 3, out)
    gameLook[0] = out[0]
    gameLook[1] = out[1]
    gameLook[2] = out[2]
  }
  const position = toThree(...gamePos)
  const target = toThree(...gameLook)
  let focusDistance = pose.focusDistance
  if (raw.focus.kind === 'look') {
    focusDistance = Math.max(
      CAMERA_SCRIPT_MIN_FOCUS_U,
      Math.hypot(target[0] - position[0], target[1] - position[1], target[2] - position[2]),
    )
  } else if (raw.focus.kind === 'point') {
    focusDistance = axialDistance(gamePos, gameLook, raw.focus.point)
  }
  return { ...pose, position, target, focusDistance }
}

/**
 * The near plane of every key of the run [a, b] (indexed by key, entries outside the run left
 * empty), or null when no key of the run carries one (the view's own near plane). A key without
 * one takes the nearest earlier key's in the run, else the nearest later key's: a cutaway set on
 * one shot never leaks across a cut into the next.
 */
function nearTrack(keys: readonly CameraKey[], a: number, b: number): number[] | null {
  let last: number | undefined
  for (let i = a; i <= b && last === undefined; i++) last = keys[i].near
  if (last === undefined) return null
  const out: number[] = []
  for (let i = a; i <= b; i++) {
    const near = keys[i].near
    if (near !== undefined) last = near
    out[i] = last
  }
  return out
}

/**
 * Every key's f-number, or null when no key carries one (the script has no depth of field). A
 * key without one takes the nearest earlier key's, else the nearest later key's, across cuts: a
 * lens set once on the first key holds for the whole script.
 */
function apertureTrack(keys: readonly CameraKey[]): number[] | null {
  const first = keys.find((key) => key.aperture !== undefined)?.aperture
  if (first === undefined) return null
  const out: number[] = []
  let last = first
  for (const key of keys) {
    if (key.aperture !== undefined) last = key.aperture
    out.push(last)
  }
  return out
}

/**
 * The distance from `pos` to the plane of focus through `focus`, measured along the view axis
 * (`pos` toward `look`): a lens focuses on a plane, so a subject off the axis is sharp at its
 * depth, not at its slant distance. At least `CAMERA_SCRIPT_MIN_FOCUS_U`.
 */
function axialDistance(pos: Vec3, look: Vec3, focus: Vec3): number {
  const ax = look[0] - pos[0]
  const ay = look[1] - pos[1]
  const az = look[2] - pos[2]
  const dx = focus[0] - pos[0]
  const dy = focus[1] - pos[1]
  const dz = focus[2] - pos[2]
  const len = Math.hypot(ax, ay, az)
  const d = len < CR_EPS ? Math.hypot(dx, dy, dz) : (dx * ax + dy * ay + dz * az) / len
  return Math.max(CAMERA_SCRIPT_MIN_FOCUS_U, d)
}

/** The shake's per-axis gain (yaw, pitch, roll): the roll is half, as a hand-held or hit camera turns. */
const SHAKE_AXIS_GAIN = [1, 1, 0.5] as const
/** Each axis's wobble: three sines at about 1, 2.1 and 3.3 times the main frequency (each jittered per shake), weighted 1, 0.55, 0.3. */
const SHAKE_RATIOS = [1, 2.1, 3.3] as const
const SHAKE_WEIGHTS = [1, 0.55, 0.3] as const
const SHAKE_WEIGHT_SUM = SHAKE_WEIGHTS[0] + SHAKE_WEIGHTS[1] + SHAKE_WEIGHTS[2]
/** A shake is dropped after this many e-folding times (its size is then under 1e-5 of its start). */
const SHAKE_TAIL_EFOLDS = 12

/** mulberry32: a small seeded generator in [0, 1); the same seed gives the same sequence. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The summed camera shake at script ms `sMs`, in degrees about the camera's own axes: a pure,
 * deterministic function of `sMs` (preview and export agree). Each entry is zero until its `at`
 * and then wobbles smoothly from zero (every sine starts at phase 0, so the jolt has no jump),
 * inside an envelope `amp * exp(-(s - at) / decay)`. Its sines' frequency ratios and signs are
 * seeded from the entry's index and `at`, so two shakes never move in lockstep.
 */
export function shakeAt(shakes: readonly CameraShake[] | undefined, sMs: number): ShakeAngles {
  const out: ShakeAngles = { yawDeg: 0, pitchDeg: 0, rollDeg: 0 }
  if (!shakes) return out
  for (let i = 0; i < shakes.length; i++) {
    const s = shakes[i]
    const dt = sMs - s.at
    if (dt <= 0) break // sorted by at: every later entry starts later still
    if (dt > s.decay * SHAKE_TAIL_EFOLDS) continue
    const envelope = s.amp * Math.exp(-dt / s.decay)
    const cycles = (dt / 1000) * (s.freq ?? CAMERA_SHAKE_FREQ_DEFAULT)
    const rand = mulberry32(Math.imul(i + 1, 0x9e3779b1) ^ Math.round(s.at * 16))
    const axis = (): number => {
      let sum = 0
      for (let j = 0; j < 3; j++) {
        const ratio = SHAKE_RATIOS[j] * (0.85 + 0.3 * rand())
        const sign = rand() < 0.5 ? -1 : 1
        sum += sign * SHAKE_WEIGHTS[j] * Math.sin(2 * Math.PI * ratio * cycles)
      }
      return sum / SHAKE_WEIGHT_SUM
    }
    out.yawDeg += envelope * SHAKE_AXIS_GAIN[0] * axis()
    out.pitchDeg += envelope * SHAKE_AXIS_GAIN[1] * axis()
    out.rollDeg += envelope * SHAKE_AXIS_GAIN[2] * axis()
  }
  return out
}

/** One run's timing: its key range [a, b], key times, and whether each end eases from/to rest. */
interface RunTiming {
  a: number
  b: number
  t: (i: number) => number
  easeStart: boolean
  easeEnd: boolean
}

/** A run starts from rest when its first segment eases in (`smooth`, the default, or `in`). */
function easesFromRest(ease: Ease | undefined): boolean {
  const e = ease ?? 'smooth'
  return e === 'smooth' || e === 'in'
}

/** A run comes to rest when its last segment eases out (`smooth`, the default, or `out`). */
function easesToRest(ease: Ease | undefined): boolean {
  const e = ease ?? 'smooth'
  return e === 'smooth' || e === 'out'
}

/**
 * The slope of a run's value curve at key i (value per script ms). The run's ends: zero when
 * that end eases to rest, else the end segment's secant. Inside: the monotone (PCHIP,
 * Fritsch-Butland) slope, a weighted harmonic mean of the two neighboring secants, zero where
 * they disagree in sign, so the curve never overshoots a key and never runs backward.
 */
function runSlope(v: (i: number) => number, run: RunTiming, i: number): number {
  const { a, b, t } = run
  if (i === a) return run.easeStart ? 0 : (v(a + 1) - v(a)) / (t(a + 1) - t(a))
  if (i === b) return run.easeEnd ? 0 : (v(b) - v(b - 1)) / (t(b) - t(b - 1))
  const hPrev = t(i) - t(i - 1)
  const h = t(i + 1) - t(i)
  const dPrev = (v(i) - v(i - 1)) / hPrev
  const d = (v(i + 1) - v(i)) / h
  if (dPrev * d <= 0) return 0
  const w1 = 2 * h + hPrev
  const w2 = h + 2 * hPrev
  return (w1 + w2) / (w1 / dPrev + w2 / d)
}

/** Cubic Hermite between (t0, v0) and (t1, v1) with slopes m0, m1, at t. */
function hermite(t0: number, t1: number, v0: number, v1: number, m0: number, m1: number, t: number): number {
  const h = t1 - t0
  const x = (t - t0) / h
  const x2 = x * x
  const x3 = x2 * x
  return (2 * x3 - 3 * x2 + 1) * v0 + (x3 - 2 * x2 + x) * h * m0 + (-2 * x3 + 3 * x2) * v1 + (x3 - x2) * h * m1
}

/** A scalar key value (fov, roll) at script ms `sMs` inside segment k of the run: C1 through every key. */
function curveAt(v: (i: number) => number, run: RunTiming, k: number, sMs: number): number {
  return hermite(run.t(k), run.t(k + 1), v(k), v(k + 1), runSlope(v, run, k), runSlope(v, run, k + 1), sMs)
}

/** Segment j of a run's spline at u; a run's end is mirrored through its neighbor (a phantom), so the end segments still curve. */
function splineAt(pt: (i: number) => Vec3, run: RunTiming, j: number, u: number): Vec3 {
  const P1 = pt(j)
  const P2 = pt(j + 1)
  const P0 = j > run.a ? pt(j - 1) : mirrorVec(P1, P2)
  const P3 = j + 1 < run.b ? pt(j + 2) : mirrorVec(P2, P1)
  return catmullRom(P0, P1, P2, P3, u)
}

/** Samples per segment for its arc length. */
const ARC_STEPS = 96

/** Segment j's cumulative arc length at ARC_STEPS + 1 even steps of u (world units). */
function arcTable(pt: (i: number) => Vec3, run: RunTiming, j: number): number[] {
  const cum = [0]
  let prev = splineAt(pt, run, j, 0)
  for (let s = 1; s <= ARC_STEPS; s++) {
    const p = splineAt(pt, run, j, s / ARC_STEPS)
    cum.push(cum[s - 1] + Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]))
    prev = p
  }
  return cum
}

/** An even-paced run's eased end lasts a quarter of the run, at most this (script ms). */
export const EVEN_PACE_RAMP_MAX_MS = 1000
/** A segment shorter than this (world units) is a dwell: its run keeps the key timing. */
const EVEN_PACE_MIN_SEGMENT_U = 0.05

/** An even-paced run at one time: the times the motion passes each key (index i - a), and the position. */
interface EvenRun {
  times: number[]
  pos: Vec3
}

/**
 * EVEN PACE (`CameraScript.pace: 'even'`): the run's whole spline is traveled at one speed V,
 * easing only at its ends. An end that eases to rest (`easeStart`/`easeEnd`) ramps the speed
 * between 0 and V over R = min(T / 4, EVEN_PACE_RAMP_MAX_MS) on a half cosine (C1, no jolt); a
 * `linear` end starts or stops at V. V is set so the distance over the run's time T is its
 * length: L = V (T - R_start / 2 - R_end / 2). The key spacing in time then no longer sets the
 * speed. Null when the run has no length or no time (the key timing applies).
 */
function evenRun(pt: (i: number) => Vec3, run: RunTiming, sMs: number): EvenRun | null {
  const { a, b } = run
  const tA = run.t(a)
  const T = run.t(b) - tA
  const tables: number[][] = []
  const cum = [0]
  for (let j = a; j < b; j++) {
    const table = arcTable(pt, run, j)
    tables.push(table)
    cum.push(cum[cum.length - 1] + table[ARC_STEPS])
  }
  const L = cum[cum.length - 1]
  if (!(L > CR_EPS) || !(T > 0)) return null
  // A dwell (two keys at one place) is a stop the author asked for: the run keeps its key timing.
  for (const table of tables) if (table[ARC_STEPS] < EVEN_PACE_MIN_SEGMENT_U) return null
  const R = Math.min(T / 4, EVEN_PACE_RAMP_MAX_MS)
  const rs = run.easeStart ? R : 0
  const re = run.easeEnd ? R : 0
  const V = L / (T - rs / 2 - re / 2)
  const cruiseEnd = T - re
  // Distance traveled `tau` ms into the run: the ramps' closed-form integrals plus the cruise.
  const dist = (tau: number): number => {
    const x = Math.min(Math.max(tau, 0), T)
    let d = 0
    if (rs > 0) {
      const y = Math.min(x, rs)
      d += (V / 2) * (y - (rs / Math.PI) * Math.sin((Math.PI * y) / rs))
    }
    d += V * Math.max(0, Math.min(x, cruiseEnd) - rs)
    if (re > 0 && x > cruiseEnd) {
      const y = Math.min(x - cruiseEnd, re)
      d += (V / 2) * (y + (re / Math.PI) * Math.sin((Math.PI * y) / re))
    }
    return d
  }
  // The time each key is passed: `dist` is strictly increasing on (0, T), so bisection finds it.
  const times: number[] = [tA]
  for (let i = 1; i < cum.length - 1; i++) {
    let lo = 0
    let hi = T
    for (let it = 0; it < 48; it++) {
      const mid = (lo + hi) / 2
      if (dist(mid) < cum[i]) lo = mid
      else hi = mid
    }
    times.push(tA + (lo + hi) / 2)
  }
  times.push(tA + T)

  // The position: the distance at sMs, to its segment, to the spline's parameter through the table.
  const d = Math.min(L, Math.max(0, dist(sMs - tA)))
  let j = 0
  while (j + 1 < tables.length && cum[j + 1] <= d) j++
  const table = tables[j]
  const target = d - cum[j]
  let i = 1
  while (i < ARC_STEPS && table[i] < target) i++
  const span = table[i] - table[i - 1]
  const u = (i - 1 + (span > 0 ? Math.min(1, Math.max(0, (target - table[i - 1]) / span)) : 0)) / ARC_STEPS
  return { times, pos: splineAt(pt, run, a + j, u) }
}

/**
 * The point of a run's spline at script ms `sMs` inside segment k, timed BY DISTANCE: the
 * distance traveled is a C1 monotone curve of time through the keys (each key is passed at its
 * `t`), so the speed changes smoothly through every key and the camera never backs up. Only the
 * segments k-1..k+1 are measured: the slopes at keys k and k+1 need no more.
 */
function pathAt(pt: (i: number) => Vec3, run: RunTiming, k: number, sMs: number): Vec3 {
  const table = arcTable(pt, run, k)
  const len = table[ARC_STEPS]
  if (len < CR_EPS) return splineAt(pt, run, k, 0)
  const lenPrev = k > run.a ? arcTable(pt, run, k - 1)[ARC_STEPS] : 0
  const lenNext = k + 1 < run.b ? arcTable(pt, run, k + 1)[ARC_STEPS] : 0
  // Distance along the run, measured from key k (only differences enter the slopes).
  const dist = (i: number): number => (i <= k - 1 ? -lenPrev : i === k ? 0 : i === k + 1 ? len : len + lenNext)
  const s = hermite(run.t(k), run.t(k + 1), 0, len, runSlope(dist, run, k), runSlope(dist, run, k + 1), sMs)
  const target = Math.min(len, Math.max(0, s))
  // Distance back to the spline's parameter, through the segment's arc table.
  let i = 1
  while (i < ARC_STEPS && table[i] < target) i++
  const span = table[i] - table[i - 1]
  const u = (i - 1 + (span > 0 ? (target - table[i - 1]) / span : 0)) / ARC_STEPS
  return splineAt(pt, run, k, u)
}
