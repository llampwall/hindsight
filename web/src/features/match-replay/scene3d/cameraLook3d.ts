// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cameraLook3d.ts — `window.__it3dPlayer.look` (`theater.mjs look`): point the free camera at a subject
 * and PROVE it is in the frame. The pose is chosen from candidate directions x elevations x a
 * distance ladder around the subject (a generalized `placeAround`), each rejected when the sight to a
 * subject point is blocked (`sightBlockOf`, both ways, near plane honored; a hit at the point's own
 * surface is clear; a shot's flight is sighted at samples and passes on most), there is no floor
 * below the camera within LOOK_MAX_DROP, the camera sits in a surface (LOOK_INSIDE_REACH), or map
 * geometry covers the near frame (`nearCoverOf` over LOOK_MAX_COVER). The verdict projects the
 * subject's points after the frame is drawn: off screen, too small or occluded is `ok: false`
 * with its reasons.
 *
 * Everything here is pure (GAME coordinates, z up); the scene supplies the probe and the
 * projection (`ReplayScene3d.lookProbe`, `lookProject`), the page the subject and the time.
 *
 * Optional verdict inputs (absent, every check is as before): a safe rectangle (`LookSafe`: every
 * subject point inside it, not merely in the frustum, so the HUD's edges never hide it), body
 * clearance (`clearOf`: the other players' body points; a sight ray through one of their capsules,
 * `bodyBlocks`, is blocked) and `stable` (a subject with no heading starts from game +x, never from
 * the camera's current side, so the same input gives the same pose run after run). The verdict a
 * pose is judged by outside `runLook` (a shot director, look's follow-up) is `poseVerdict` /
 * `poseVerdictDetail`, which take the same two inputs.
 *
 * ONE verdict and ONE search: `searchPose` is the pose search look (`runLook`) and a shot
 * director (its shot chooser) both call, each with its own options as inputs (orbits,
 * azimuth order, distance band, lens, safe, clearOf, candidate order, the caller's checks).
 */

import { answered } from './drawThread/answered'
import { BODY_RADIUS } from './body3d'

export type LookVec3 = [number, number, number]

/** A safe rectangle in normalized screen coordinates (0..1, x right, y down): every subject point must land inside it. */
export interface LookSafe { x0: number; y0: number; x1: number; y1: number }

/**
 * The safe rectangle `look` uses by default: 8% in from each side. NOT GAME DATA: the HUD's real
 * margins were not read; 8% clears the edge text (kill feed, score, timer) on the shots seen.
 */
export const LOOK_SAFE_DEFAULT: LookSafe = { x0: 0.08, y0: 0.08, x1: 0.92, y1: 0.92 }

/** The capsule radius a body's sight clearance is judged with (u): the body capsule's own (`body3d` BODY_RADIUS), the scale `lookBodyPoints` is built on. */
export const LOOK_BODY_RADIUS = BODY_RADIUS
export type LookFrom = 'side' | 'above' | 'behind' | 'front'

/** A look's subject, as the tool names it. */
export type LookSubject =
  | { event: string }
  | { player: string }
  | { point: LookVec3 }
  | { points: LookVec3[] }
  | { object: string; index?: number }

export interface LookOpts {
  /** Doc time (seconds); absent: the event's own time (a shot's + LOOK_SHOT_LEAD_S), else now. */
  at?: number
  from?: LookFrom | LookVec3
  /** Camera distance (u) from the subject's center; absent: from the subject's extent. */
  dist?: number
  /**
   * `dist` is the caller's own retry (the tool's steep-view retry at other distances), not a
   * distance the user asked: it is the middle of the distance ladder for every subject, never kept
   * as an asked one (`lookAsked`), so the size band is judged and no override line is printed.
   */
  distRetry?: boolean
  /** Every subject point inside this rectangle (`LookSafe`); absent: the frustum only. */
  safe?: LookSafe
  /** Other players' body points (`lookBodyPoints`) the sight must not pass through, added to the subject's own `clearOf`. */
  clearOf?: LookVec3[][]
  /** A subject with no heading starts from game +x, never the camera's current side: the same input, the same pose. */
  stable?: boolean
  /** The azimuth order (offsets from the heading), replacing `from`'s named one (`searchPose`'s orbit). */
  azimuths?: readonly number[]
  /** The search's candidate order (`searchPose`): 'fill' (default) or 'given'. */
  order?: 'fill' | 'given'
  /** A lens ladder (vertical fields, degrees; `searchPose`'s `lenses`): the chosen pose's lens is set (`LookDeps.lens`) before it is drawn and named in the verdict (`lens`). */
  lenses?: readonly number[]
}

/** What the scene measures from one candidate camera. */
export interface LookProbe {
  /** Per subject point: the distance to the first surface on the sight, null when clear. */
  blocked: (number | null)[]
  /** The drop to the first floor below the camera (u), null when none within LOOK_MAX_DROP. */
  floorDrop: number | null
  /** A surface within LOOK_INSIDE_REACH of the camera in any axis direction. */
  inside: boolean
  /** The share of the frame covered by near map geometry (`nearCoverOf`). */
  nearCover: number
  /** Per LOOK_SHELL_DIRS ray, its first hit (double-sided) or null; absent on scenes that cannot cast it. */
  shell?: (LookShellHit | null)[]
  /** How many subject points' sight passes through another player's body (`bodyBlocks`); absent: not judged. */
  bodies?: number
}

export interface LookScreenPoint {
  /** CSS px within the 3D view. */
  x: number
  y: number
  /** Inside the view frustum (NDC x, y in [-1, 1] and in front of the camera, within far). */
  inFrustum: boolean
}

export interface LookVerdict {
  ok: boolean
  camera: { position: LookVec3; target: LookVec3 }
  at: number
  subject: { points: LookVec3[]; extent: number }
  screen: { bbox: { x: number; y: number; w: number; h: number }; fraction: number; inFrustum: boolean }
  /** `clear`: every sight point clear; `open` of `of` sight points clear (a shot passes on LOOK_FLIGHT_RULE). */
  sight: { clear: boolean; blockedBy?: number; open: number; of: number }
  /** How many candidate poses were probed before one passed (or all of them). */
  tried: number
  /** Set when only part of the subject was framed (a shot's flight with no clear pose for all of it). */
  part?: 'muzzle half'
  /** The lens the pose was chosen in (vertical field, degrees), when a lens ladder was searched (`LookOpts.lenses`). */
  lens?: number
  reasons: string[]
  /** Per subject point, why its sight fails (`pointReasons` of `poseVerdictDetail`), when a caller judged the pose with it. */
  detail?: string[]
  /** What the look used instead of an asked `--dist` or `--from` and why (`lookOverride`), one line; absent when it kept them. */
  overridden?: string
  /** The asked distance was kept (`lookAsked`): the size band was not judged, the subject is the size it is there. */
  unsized?: true
  /** What was framed, when the subject's own state says more (a flag: on its stand, carried, on the ground). */
  note?: string
}

/** A resolved subject: the points framed, the heading, and for a shot its flight (sighted along samples, `flightSamples`). */
export interface LookResolved {
  points: LookVec3[]
  heading: number | null
  flight?: { from: LookVec3; to: LookVec3 }
  /** Where the camera aims, when not the points' middle (a player: the chest, LOOK_CHEST_SHARE up the body). */
  aim?: LookVec3
  /** The smallest extent the subject is framed and sized for (u), when not LOOK_MIN_EXTENT (a detonation: LOOK_DETONATION_EXTENT). */
  extent?: number
  /** The side tried first when the look names none (a placed object: 'front', from its placement forward). */
  prefer?: LookFrom
  /** Other players' body points at that time (`lookBodyPoints`): the sight must clear them (`bodyBlocks`). */
  clearOf?: LookVec3[][]
  /** Several subjects in one frame (a two-shot, `lookSubjects3d.twoShotOf`): each fits on its own (`poseVerdict`); `points` is all of them. */
  groups?: LookVec3[][]
}

/** One ray of a probe's inside test (`LOOK_SHELL_DIRS`): its first hit, either face, within LOOK_SHELL_REACH. */
export interface LookShellHit {
  /** Distance to the hit (u). */
  dist: number
  /** The hit face's normal points away from the ray (normal . dir > 0): the ray started behind that face. */
  back: boolean
}

/** Which sight points a pose needs clear: every one in `must`, and at least `minShare` of them all. */
export interface LookSightRule {
  must: readonly number[]
  minShare: number
}

/** A shot's look is this long after the shot (s): at age 0 its tracer has no length (`shotTracers3d`). */
export const LOOK_SHOT_LEAD_S = 0.06
/** The smallest extent a subject is framed for (u): a lone point is framed as a body's half height. */
export const LOOK_MIN_EXTENT = 0.35
/** The share of the view (along its tighter axis, `lookFraction`) the subject's extent is framed to fill (the 40 to 60% band's middle). */
export const LOOK_FILL = 0.5
/** The nearest a camera is put to the subject's center (u). */
export const LOOK_MIN_DIST = 0.6
/** A candidate with no floor within this drop below it is rejected (u; 1 u is about 3 m). */
export const LOOK_MAX_DROP = 15
/** A candidate with a surface this near in any axis direction is in it (u). */
export const LOOK_INSIDE_REACH = 0.08
/** A candidate whose near cover is above this share is rejected. */
export const LOOK_MAX_COVER = 0.15
/** The verdict's smallest subject: its size (`lookFraction`), its share of the view along its tighter axis. */
export const LOOK_MIN_FRACTION = 0.15
/** The distance ladder, both ways: every direction at the framed distance, then at each share of it (never under LOOK_MIN_DIST). */
export const LOOK_DIST_STEPS = [1, 0.75, 1.35, 0.5, 1.75, 0.35, 2.5] as const
/** A sight hit this near short of its subject point (u), or LOOK_SURFACE_SHARE of the distance if more, is the surface the point sits on: clear. */
export const LOOK_SURFACE_SLACK = 0.15
export const LOOK_SURFACE_SHARE = 0.02
/** Where a shot's flight is sighted, as shares of it from the muzzle: index 0 is the muzzle sample. */
export const LOOK_FLIGHT_SAMPLES = [0.05, 0.275, 0.5, 0.725, 0.95] as const
/** The share of a flight's samples a pose needs clear (the muzzle sample always). */
export const LOOK_FLIGHT_MIN_CLEAR = 0.6
/** The largest subject a pose may frame: its size (`lookFraction`), its share of the view along its tighter axis. */
export const LOOK_MAX_FRACTION = 0.85
/** A detonation is framed for this extent (u). INFERRED: a blast's visible size, not read from the effect's tags. */
export const LOOK_DETONATION_EXTENT = 1.5
/** A detonation's look is this long after it (s): past the first white flash. */
export const LOOK_DETONATION_LEAD_S = 0.25
/** The inside test's reach (u): each LOOK_SHELL_DIRS ray's first hit within it, either face. */
export const LOOK_SHELL_REACH = 3
/** A camera whose first hit is a back face in this many LOOK_SHELL_DIRS directions is inside geometry. */
export const LOOK_SHELL_MIN_BACK = 2
/** The inside test's 8 rays (GAME, unit): the cube's corners, spread over every octant. */
export const LOOK_SHELL_DIRS: readonly LookVec3[] = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z): LookVec3 => [x / Math.sqrt(3), y / Math.sqrt(3), z / Math.sqrt(3)])))

/**
 * shellInside: whether a camera's LOOK_SHELL_DIRS hits put it inside geometry: back faces first in
 * LOOK_SHELL_MIN_BACK directions or more (the sight casts skip back faces, so a camera in a rack's
 * solid reads a clear sight), or any first hit within LOOK_INSIDE_REACH (against a surface).
 */
export function shellInside(shell: readonly (LookShellHit | null)[] | undefined): boolean {
  if (!shell) return false
  return shell.filter((h) => h?.back).length >= LOOK_SHELL_MIN_BACK || shell.some((h) => h !== null && h.dist <= LOOK_INSIDE_REACH)
}

const ELEVATIONS_DEG = [25, 40, 10, 55, 70]
const ABOVE_ELEVATIONS_DEG = [75, 60, 45, 30]
/** Azimuth offsets (deg) from the subject's heading, in preference order. */
const AZIMUTHS_DEG: Record<LookFrom | 'keep', number[]> = {
  side: [90, -90, 135, -135, 45, -45, 180, 0],
  behind: [180, 135, -135, 90, -90, 45, -45, 0],
  front: [0, 45, -45, 90, -90, 135, -135, 180],
  above: [180, 90, -90, 0, 135, -135, 45, -45],
  keep: [0, 45, -45, 90, -90, 135, -135, 180],
}

/**
 * A subject with no facing of its own (a point, an objective zone, a flag): the named sides are
 * world axes, so the four words give four poses 90 degrees apart around it: `front` from game +x,
 * `side` from game +y, `behind` from game -x, `above` from high on game -y (its elevations, not the
 * level ones). Azimuth of the camera seen from the subject, game degrees.
 */
export const LOOK_HEADINGLESS_AXIS_DEG: Record<LookFrom, number> = { front: 0, side: 90, behind: 180, above: -90 }
/** The azimuth offsets (deg) from each LOOK_HEADINGLESS_AXIS_DEG axis, in preference order: the asked axis, then its neighbors. */
const HEADINGLESS_OFFSETS_DEG = [0, 45, -45, 90, -90, 135, -135, 180]

/** subjectFrame: the points' center (bounding box middle) and extent (the farthest point from it, at least LOOK_MIN_EXTENT). */
export function subjectFrame(points: readonly LookVec3[], minExtent = LOOK_MIN_EXTENT): { center: LookVec3; extent: number } {
  if (points.length === 0) return { center: [0, 0, 0], extent: minExtent }
  const lo: LookVec3 = [Infinity, Infinity, Infinity]
  const hi: LookVec3 = [-Infinity, -Infinity, -Infinity]
  for (const p of points) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]) }
  const center: LookVec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
  let extent = 0
  for (const p of points) extent = Math.max(extent, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]))
  return { center, extent: Math.max(minExtent, extent) }
}

/**
 * lookDistance: how far from the center a sphere of radius `extent` fills LOOK_FILL of the view
 * along its tighter axis (`extentFraction`: a sphere's square box, so the view's smaller side):
 * vertical field of view `vfovDeg`, width over height `aspect`.
 */
export function lookDistance(extent: number, vfovDeg: number, aspect: number): number {
  const tanV = Math.tan((vfovDeg * Math.PI) / 360)
  const tanSmall = aspect < 1 ? tanV * aspect : tanV
  return Math.max(LOOK_MIN_DIST, extent / (LOOK_FILL * Math.max(1e-3, tanSmall)))
}

/**
 * lookCandidates: the camera places to try, in preference order (GAME coordinates): an explicit
 * `from` point first, then the elevations x azimuth offsets around `headingDeg` (the subject's
 * facing; null keeps the side the camera is on, `currentCamera`, unless `from` names a side: then
 * that side's world axis, LOOK_HEADINGLESS_AXIS_DEG) x LOOK_DIST_STEPS. With `line`
 * (a shot's flight direction), each distance's poses go side views first: by how square the view
 * is to the line (`|cos|` in 0.1 steps), the preference order kept among equals.
 */
export function lookCandidates(center: LookVec3, dist: number, from: LookFrom | LookVec3 | undefined, headingDeg: number | null, currentCamera: LookVec3 | null, line?: LookVec3, azimuths?: readonly number[]): LookVec3[] {
  const out: LookVec3[] = []
  if (Array.isArray(from)) out.push([from[0], from[1], from[2]])
  const named = Array.isArray(from) ? undefined : from
  let base = headingDeg
  // `azimuths` (offsets from the heading, in preference order) replace the named order: a caller's preferred side of a line.
  let order: readonly number[] = azimuths ?? AZIMUTHS_DEG[named ?? 'side']
  if (base === null && named && !azimuths) {
    // No facing, a side named: that side's world axis (front +x, side +y, behind -x, above -y), so
    // each word is its own pose; the camera's current side would make front and side one pose.
    order = HEADINGLESS_OFFSETS_DEG
    base = LOOK_HEADINGLESS_AXIS_DEG[named]
  } else if (base === null) {
    order = azimuths ?? AZIMUTHS_DEG.keep
    base = currentCamera && Math.hypot(currentCamera[0] - center[0], currentCamera[1] - center[1]) > 1e-6
      ? (Math.atan2(currentCamera[1] - center[1], currentCamera[0] - center[0]) * 180) / Math.PI
      : 0
  }
  const elevations = named === 'above' ? ABOVE_ELEVATIONS_DEG : ELEVATIONS_DEG
  const seen: number[] = []
  const len = line ? Math.hypot(...line) : 0
  for (const k of LOOK_DIST_STEPS) {
    const d = Math.max(LOOK_MIN_DIST, dist * k)
    if (seen.some((s) => Math.abs(d - s) < 1e-9)) continue // a rung clamped onto another adds nothing
    seen.push(d)
    const rung: { c: LookVec3; key: number }[] = []
    for (const e of elevations) {
      const el = (e * Math.PI) / 180
      for (const a of order) {
        const az = ((base + a) * Math.PI) / 180
        const v: LookVec3 = [Math.cos(az) * Math.cos(el), Math.sin(az) * Math.cos(el), Math.sin(el)]
        const key = line && len > 1e-9 ? Math.round((Math.abs(v[0] * line[0] + v[1] * line[1] + v[2] * line[2]) / len) * 10) : 0
        rung.push({ c: [center[0] + v[0] * d, center[1] + v[1] * d, center[2] + v[2] * d], key })
      }
    }
    rung.sort((x, y) => x.key - y.key) // stable: the preference order holds among equals
    for (const r of rung) out.push(r.c)
  }
  return out
}

/**
 * projectPose: GAME points as a camera at `cam` looking at `target` (z up, `lookAt`) would show
 * them in a `width` x `height` view of vertical fov `vfovDeg` and `aspect`: pure math, no render.
 */
export function projectPose(cam: LookVec3, target: LookVec3, points: readonly LookVec3[], vfovDeg: number, aspect: number, width: number, height: number): LookScreenPoint[] {
  const sub = (a: LookVec3, b: LookVec3): LookVec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a: LookVec3, b: LookVec3): LookVec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const dot = (a: LookVec3, b: LookVec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const unit = (a: LookVec3): LookVec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
  const f = unit(sub(target, cam))
  let r = cross(f, [0, 0, 1])
  if (Math.hypot(...r) < 1e-6) r = cross(f, [1, 0, 0]) // straight down or up
  r = unit(r)
  const u = cross(r, f)
  const tanV = Math.tan((vfovDeg * Math.PI) / 360)
  const tanH = tanV * aspect
  return points.map((p) => {
    const d = sub(p, cam)
    const z = dot(d, f)
    if (z <= 1e-6) return { x: NaN, y: NaN, inFrustum: false }
    const nx = dot(d, r) / (z * tanH)
    const ny = dot(d, u) / (z * tanV)
    return { x: ((nx + 1) / 2) * width, y: ((1 - ny) / 2) * height, inFrustum: Math.abs(nx) <= 1 && Math.abs(ny) <= 1 }
  })
}

/**
 * axisFraction: how much of the view a `w` x `h` screen box fills along its tighter axis:
 * max(w / width, h / height). A wide subject is measured against the view's width and a tall one
 * against its height, so at 16:9 two players side by side fill the wide axis, not the height.
 */
export function axisFraction(w: number, h: number, width: number, height: number): number {
  return Math.max(w / Math.max(1, width), h / Math.max(1, height))
}

/**
 * lookFraction: the subject's size on screen, per axis (`axisFraction`: its share of the view
 * along its tighter axis): the larger of its points' projected bbox and the projected diameter of
 * a sphere of radius `minExtent` (the subject's floor extent, never its spread: a line keeps its
 * own projected length) at the camera's distance `aimDist` from the aim. A lone point or
 * coincident points never read 0%. The pose check and the verdict both use it.
 */
export function lookFraction(points: readonly LookScreenPoint[], width: number, height: number, minExtent: number, aimDist: number, vfovDeg: number, aspect: number): number {
  const shown = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
  let box = 0
  if (shown.length > 0) {
    const xs = shown.map((p) => p.x)
    const ys = shown.map((p) => p.y)
    box = axisFraction(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), width, height)
  }
  return Math.max(box, extentFraction(minExtent, aimDist, vfovDeg, aspect))
}

/** A pose's fit (`poseFit`): the subject's size (`lookFraction`), whether every point is in frame, and why it misfits. */
export interface LookFit { fraction: number; inFrustum: boolean; reasons: string[] }

/** fitReasons: why a size and frame misfit (empty: every point in frame, size within LOOK_MIN_FRACTION to LOOK_MAX_FRACTION). */
export function fitReasons(fraction: number, offScreen: number, count: number, outsideSafe = 0, safe?: LookSafe): string[] {
  const r: string[] = []
  if (offScreen > 0) r.push(`${offScreen} of ${count} subject point(s) off screen`)
  if (outsideSafe > 0 && safe) r.push(`${outsideSafe} of ${count} subject point(s) outside the safe frame (x ${pct(safe.x0)}-${pct(safe.x1)}, y ${pct(safe.y0)}-${pct(safe.y1)})`)
  if (fraction < LOOK_MIN_FRACTION) r.push(`subject fills ${(fraction * 100).toFixed(0)}% of the view along its tighter axis (< ${LOOK_MIN_FRACTION * 100}%)`)
  if (fraction > LOOK_MAX_FRACTION) r.push(`subject fills ${(fraction * 100).toFixed(0)}% of the view along its tighter axis (> ${LOOK_MAX_FRACTION * 100}%)`)
  return r
}

const pct = (v: number) => `${Math.round(v * 100)}%`

/** isSizeReason: whether a fit reason is the size band's (`fitReasons`, `groupFitReasons`: "fills N% of the view"), not a point off screen or outside the safe frame. */
export function isSizeReason(reason: string): boolean {
  return /fills [\d.]+% of the view along its tighter axis/.test(reason)
}

/**
 * What a look's `--dist` and `--from` ask of a subject with no facing of its own (`lookAsked`):
 * `dist`, the distance kept (tried first, its size band not judged), null when none was asked or
 * it is refused; `insideWhy`, why an asked distance is refused; `axis`, the asked side's world
 * azimuth (LOOK_HEADINGLESS_AXIS_DEG), tried first.
 */
export interface LookAsked { dist: number | null; insideWhy: string | null; axis: number | null }

/**
 * lookAsked: the asked framing a look honors (`LookAsked`). Only a subject with no facing
 * (`heading` null): a subject with one (a player) is searched as it always was, `--dist` the
 * middle of its distance ladder. An asked distance under the subject's extent, or under
 * LOOK_MIN_DIST, would put the camera inside it and is refused. A caller's retry distance
 * (`distRetry`) is not asked: it stays the ladder's middle, as for a subject with a facing.
 */
export function lookAsked(heading: number | null, extent: number, opts: Pick<LookOpts, 'dist' | 'distRetry' | 'from' | 'azimuths'>): LookAsked {
  if (heading !== null) return { dist: null, insideWhy: null, axis: null }
  const axis = typeof opts.from === 'string' && !opts.azimuths ? LOOK_HEADINGLESS_AXIS_DEG[opts.from] : null
  const d = opts.distRetry ? undefined : opts.dist
  if (d === undefined || !Number.isFinite(d)) return { dist: null, insideWhy: null, axis }
  if (d < extent) return { dist: null, insideWhy: `would put the camera inside the subject (its extent is ${extent.toFixed(2)} u)`, axis }
  if (d < LOOK_MIN_DIST) return { dist: null, insideWhy: `is under the nearest a look stands (${LOOK_MIN_DIST} u)`, axis }
  return { dist: d, insideWhy: null, axis }
}

/** azimuthDiff: the angle between two azimuths (deg), 0 to 180. */
const azimuthDiff = (a: number, b: number) => Math.abs((((a - b) % 360) + 540) % 360 - 180)

/** lookAtAsked: whether a camera stands at the asked distance and on the asked side (`LookAsked`) of `center`; each false when not asked. */
export function lookAtAsked(asked: LookAsked, cam: LookVec3, center: LookVec3): { dist: boolean; side: boolean } {
  const d = Math.hypot(cam[0] - center[0], cam[1] - center[1], cam[2] - center[2])
  const az = headingOf(center, cam)
  return {
    dist: asked.dist !== null && Math.abs(d - asked.dist) <= 1e-6 * Math.max(1, asked.dist),
    side: asked.axis !== null && az !== null && azimuthDiff(az, asked.axis) < 1e-6,
  }
}

/**
 * lookOverride: the one line a look prints when it did not keep what was asked of a subject with
 * no facing (`lookAsked`): the distance it used instead of the asked `--dist` and why (inside the
 * subject, or `distWhy`: the first refusal at that distance), the side it used instead of the
 * asked `--from` and why (`sideWhy`). Null when the pose is the asked one, or nothing was asked.
 */
export function lookOverride(ask: { dist?: number; from?: LookFrom | LookVec3 }, asked: LookAsked, cam: LookVec3, center: LookVec3, distWhy: string | null, sideWhy: string | null): string | null {
  const at = lookAtAsked(asked, cam, center)
  const used = Math.hypot(cam[0] - center[0], cam[1] - center[1], cam[2] - center[2])
  const parts: string[] = []
  if (ask.dist !== undefined && asked.insideWhy) parts.push(`--dist ${ask.dist} u ${asked.insideWhy}: used ${used.toFixed(2)} u`)
  else if (asked.dist !== null && !at.dist) parts.push(`--dist ${asked.dist} u had no pose that passed (${distWhy ?? 'none fit the frame'}): used ${used.toFixed(2)} u`)
  if (asked.axis !== null && typeof ask.from === 'string' && !at.side) {
    const az = headingOf(center, cam)
    parts.push(`--from ${ask.from} (the camera at ${asked.axis} deg, a subject with no facing) had no pose that passed (${sideWhy ?? 'none fit the frame'}): used ${az === null ? 'straight above' : `${az.toFixed(0)} deg`}`)
  }
  return parts.length > 0 ? parts.join('; ') : null
}

/** outsideSafe: how many in-frustum points land outside `safe` (normalized: x / width, y / height); 0 without one. Off-screen points are counted as off screen, not here. */
export function outsideSafe(points: readonly LookScreenPoint[], width: number, height: number, safe?: LookSafe): number {
  if (!safe) return 0
  return points.filter((p) => {
    if (!p.inFrustum) return false
    const x = p.x / Math.max(1, width)
    const y = p.y / Math.max(1, height)
    return !(x >= safe.x0 && x <= safe.x1 && y >= safe.y0 && y <= safe.y1)
  }).length
}

/** poseFit: how the subject's `points` would fit a pose at `cam` aimed at `aim` (`projectPose`, `lookFraction`, `fitReasons`); with `safe`, inside that rectangle too. */
export function poseFit(cam: LookVec3, aim: LookVec3, points: readonly LookVec3[], minExtent: number, view: { width: number; height: number; vfov: number; aspect: number }, safe?: LookSafe): LookFit {
  const shown = projectPose(cam, aim, points, view.vfov, view.aspect, view.width, view.height)
  const fraction = lookFraction(shown, view.width, view.height, minExtent, Math.hypot(aim[0] - cam[0], aim[1] - cam[1], aim[2] - cam[2]), view.vfov, view.aspect)
  const off = shown.filter((p) => !p.inFrustum).length
  const unsafe = outsideSafe(shown, view.width, view.height, safe)
  return { fraction, inFrustum: off === 0, reasons: fitReasons(fraction, off, points.length, unsafe, safe) }
}

/** segmentDistance: the closest distance between segments a0-a1 and b0-b1, and where on a (0 at a0, 1 at a1). */
export function segmentDistance(a0: LookVec3, a1: LookVec3, b0: LookVec3, b1: LookVec3): { dist: number; s: number } {
  const d1: LookVec3 = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]]
  const d2: LookVec3 = [b1[0] - b0[0], b1[1] - b0[1], b1[2] - b0[2]]
  const r: LookVec3 = [a0[0] - b0[0], a0[1] - b0[1], a0[2] - b0[2]]
  const dot = (u: LookVec3, v: LookVec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r)
  let s = 0, t = 0
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  if (a <= 1e-12 && e <= 1e-12) { s = 0; t = 0 } else if (a <= 1e-12) { t = clamp(f / e) } else {
    const c = dot(d1, r)
    if (e <= 1e-12) { s = clamp(-c / a) } else {
      const b = dot(d1, d2)
      const den = a * e - b * b
      s = den > 1e-12 ? clamp((b * f - c * e) / den) : 0
      t = (b * s + f) / e
      if (t < 0) { t = 0; s = clamp(-c / a) } else if (t > 1) { t = 1; s = clamp((b - c) / a) }
    }
  }
  const p: LookVec3 = [a0[0] + d1[0] * s - (b0[0] + d2[0] * t), a0[1] + d1[1] * s - (b0[1] + d2[1] * t), a0[2] + d1[2] * s - (b0[2] + d2[2] * t)]
  return { dist: Math.hypot(...p), s }
}

/**
 * bodyBlocks: how many of `points` a camera at `cam` sees through another player's body: the sight
 * segment passes within `radius` (LOOK_BODY_RADIUS) of a body's axis (its points in order, as
 * `lookBodyPoints` gives them, feet then head). A body the point itself is within `radius` of is
 * that point's own (a point on him) and is skipped for it.
 */
export function bodyBlocks(cam: LookVec3, points: readonly LookVec3[], bodies: readonly (readonly LookVec3[])[], radius = LOOK_BODY_RADIUS): number {
  let n = 0
  for (const p of points) {
    const hit = bodies.some((body) => {
      const segs: [LookVec3, LookVec3][] = body.length === 1 ? [[body[0], body[0]]] : body.slice(1).map((q, i) => [body[i], q])
      if (segs.some(([b0, b1]) => segmentDistance(p, p, b0, b1).dist <= radius)) return false // his own body
      return segs.some(([b0, b1]) => segmentDistance(cam, p, b0, b1).dist <= radius)
    })
    if (hit) n++
  }
  return n
}

/**
 * surfaceClear: `blocked` (a probe's per point hits, distances from `cam`) with each hit within
 * max(LOOK_SURFACE_SLACK, LOOK_SURFACE_SHARE x distance) short of its point taken as clear: that
 * hit is the surface the point sits on (a shot's end is always on the wall it struck).
 */
export function surfaceClear(cam: LookVec3, points: readonly LookVec3[], blocked: readonly (number | null)[]): (number | null)[] {
  return blocked.map((b, i) => {
    const p = points[i]
    if (b === null || !p) return b
    const d = Math.hypot(p[0] - cam[0], p[1] - cam[1], p[2] - cam[2])
    return d - b <= Math.max(LOOK_SURFACE_SLACK, LOOK_SURFACE_SHARE * d) ? null : b
  })
}

/** flightSamples: the points a shot's flight is sighted at (LOOK_FLIGHT_SAMPLES, from the muzzle). */
export function flightSamples(from: LookVec3, to: LookVec3): LookVec3[] {
  return LOOK_FLIGHT_SAMPLES.map((t): LookVec3 => [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t])
}

/** The rule for a flight's samples: the muzzle sample and LOOK_FLIGHT_MIN_CLEAR of them all. */
export const LOOK_FLIGHT_RULE: LookSightRule = { must: [0], minShare: LOOK_FLIGHT_MIN_CLEAR }

/** sightPasses: whether a probe's sight meets `rule` (absent: every point clear). */
export function sightPasses(blocked: readonly (number | null)[], rule?: LookSightRule): boolean {
  const open = blocked.filter((b) => b === null).length
  if (!rule) return open === blocked.length
  return rule.must.every((i) => blocked[i] == null) && open >= rule.minShare * blocked.length - 1e-9
}

/** probeReasons: why a candidate's probe rejects it (empty: clear); the sight is judged by `rule` (absent: every point). */
export function probeReasons(p: LookProbe, rule?: LookSightRule): string[] {
  const r: string[] = []
  if (p.inside || shellInside(p.shell)) r.push('camera inside or against geometry')
  if (p.floorDrop === null) r.push(`no floor within ${LOOK_MAX_DROP} u below the camera`)
  const blocked = p.blocked.filter((b) => b !== null).length
  if (!sightPasses(p.blocked, rule)) {
    const muzzle = rule && rule.must.some((i) => p.blocked[i] != null) ? ', the muzzle among them' : ''
    r.push(`sight to ${blocked} of ${p.blocked.length} subject point(s) blocked${muzzle}`)
  }
  if (p.nearCover > LOOK_MAX_COVER) r.push(`near geometry covers ${(p.nearCover * 100).toFixed(0)}% of the frame`)
  if (p.bodies !== undefined && p.bodies > 0) r.push(`sight to ${p.bodies} of ${p.blocked.length} subject point(s) passes through another player's body`)
  return r
}

/**
 * chooseLook: the pose to take, by the full verdict. With `fit` (pure, `poseFit`), the candidates
 * that fit (every point in frame, size in band) are probed nearest LOOK_FILL first (|size - fill|
 * in 5% steps, the preference order kept among equals) and the first whose probe is clear (its
 * sight judged by `rule`) wins; the first `pinned` candidates (an explicit `from`) go first, fit or
 * not. Misfits are probed only when no fitting pose exists. With none clear: the probed one with
 * the fewest reasons (probe's and fit's; the first among equals). `tried` counts the probes.
 */
export function chooseLook(
  candidates: readonly LookVec3[],
  probe: (camera: LookVec3) => LookProbe,
  rule?: LookSightRule,
  fit?: (camera: LookVec3) => LookFit,
  pinned = 0,
): { camera: LookVec3; probe: LookProbe; fit?: LookFit; reasons: string[]; tried: number } | null {
  const r = searchLoop(candidates.map((cam, i) => ({ cam, pinned: i < pinned })), fit ? (c) => fit(c.cam) : undefined, 'fill', [], (c) => probe(c.cam), rule, true)
  const pick = r.pose ?? r.best
  if (!pick) return null
  return { camera: pick.pose.cam, probe: pick.probe!, ...(pick.fit ? { fit: pick.fit } : {}), reasons: pick.reasons, tried: r.tried }
}

/**
 * A pose a search judges: the camera, where it aims, each subject's points then, and its lens
 * (`vfov`, vertical field in degrees; absent: the search's `view`). A caller's own pose type may
 * carry more (the director's placement).
 */
export interface LookPose { cam: LookVec3; aim: LookVec3; subjects: readonly (readonly LookVec3[])[]; vfov?: number }

/** One orbit the candidates go around (`lookCandidates`): its center, the subject's heading, the preferred side or azimuth order, a shot's line, the camera's side kept when no heading. */
export interface PoseOrbit {
  center: LookVec3
  heading: number | null
  from?: LookFrom | LookVec3
  azimuths?: readonly number[]
  line?: LookVec3
  current?: LookVec3 | null
}

/**
 * The one pose search's input (`searchPose`), as look (`runLook`) and a shot director
 * (its shot chooser) both give it:
 * - `around`: the orbits the candidates go around (`lookCandidates` each, concatenated in order;
 *   a two-shot a director rides from either subject is two); or `poses`, a fixed list;
 * - `subjects`: each subject's points at the pose's moment (the fit), unless `poseAt` maps a
 *   candidate camera to its own pose (a camera that rides a subject, a crane);
 * - `dist`: the distance band's middle (the LOOK_DIST_STEPS ladder runs around it); `view`: the
 *   lens (vertical field) and size the fit is judged in; `minExtent`, `safe`, `clearOf`: the verdict's inputs;
 * - `order`: 'fill' (look's: the fitting candidates nearest LOOK_FILL first, an explicit `from`
 *   first) or 'given' (the candidates' own order); `rank`: a stable sort key applied first (the
 *   director's preferred side of the line);
 * - `checks`: the caller's own judges after the fit, in order (the director's damped path over
 *   time, `shotVerdict`, and its pose as played); `probe` (with its sight `rule`) the last;
 * - `fallback`: when nothing passes, also report the candidate with the fewest reasons (look's
 *   exit-7 verdict), probing misfits when none fits;
 * - `lenses`: a lens ladder (vertical fields, degrees): every candidate place is tried at each lens
 *   in ladder order before the next place (candidate-major: the place is the caller's preference,
 *   `rank` and the orbit order, the lens the second choice inside it), each pose carrying its lens
 *   (`LookPose.vfov`), fitted in `{ ...view, vfov }` and probed with it. A pose that carries its
 *   own `vfov` keeps it (one try, not the ladder). Absent: every pose in `view`, as before.
 */
export interface PoseSearchInput<T extends LookPose = LookPose> {
  around?: readonly PoseOrbit[]
  poses?: readonly T[]
  subjects?: readonly (readonly LookVec3[])[]
  poseAt?: (cam: LookVec3, orbit: number) => T
  dist: number
  view: LookView
  lenses?: readonly number[]
  minExtent?: number
  safe?: LookSafe
  clearOf?: readonly (readonly LookVec3[])[]
  /** Judge the fit (default true); false: the caller's checks and the probe only (a camera riding a round). */
  fit?: boolean
  order?: 'fill' | 'given'
  rank?: (pose: T, orbit: number) => number
  checks?: readonly ((pose: T) => readonly string[])[]
  /** The full probe of a pose (`LookProbe`, its sight already surface-cleared); absent, the sight is not judged here. */
  probe?: (pose: T) => LookProbe
  rule?: LookSightRule
  fallback?: boolean
  /** A tier per pose, lower first, ahead of the size order (`order`): a look's asked distance and side (`lookAsked`) are tried before the rest. Absent: one tier. */
  tier?: (pose: T, orbit: number) => number
  /** Poses whose size band is not judged (`isSizeReason`): an asked distance is kept whatever size the subject has there. */
  unsized?: (pose: T) => boolean
}

/** One candidate as the search judged it; `vfov`: the lens it was judged in, when a ladder or the pose named one (absent: the search's `view`). */
export interface PoseSearchPick<T extends LookPose = LookPose> { pose: T; orbit: number; index: number; vfov?: number; fit?: LookFit; probe?: LookProbe; reasons: string[] }

/** The search's answer: the first passing pose (null when none), the fewest-reasons one (`fallback`), every refused candidate's reasons, and how many were judged past the fit. */
export interface PoseSearchResult<T extends LookPose = LookPose> { pose: PoseSearchPick<T> | null; best: PoseSearchPick<T> | null; refused: PoseSearchPick<T>[]; tried: number }

/**
 * searchPose: THE pose search (look and a shot director both call it): the candidates
 * (`lookCandidates` around each orbit, or the fixed `poses`), ranked, fitted by the one verdict
 * (`poseVerdict`'s fit: every subject in frame and sized, `safe` honored), ordered (`order`), then
 * judged in that order by the caller's checks and the probe; the first with no reasons wins.
 * Deterministic: the same input, the same pose.
 */
export function searchPose<T extends LookPose = LookPose>(input: PoseSearchInput<T>): PoseSearchResult<T> {
  type C = { cam: LookVec3; pinned: boolean; orbit: number; pose: T }
  const cands: C[] = []
  if (input.poses) input.poses.forEach((p) => cands.push({ cam: p.cam, pinned: false, orbit: 0, pose: p }))
  ;(input.around ?? []).forEach((o, k) => {
    const list = lookCandidates(o.center, input.dist, o.from, o.heading, o.current ?? null, o.line, o.azimuths)
    const explicit = Array.isArray(o.from)
    list.forEach((cam, i) => {
      const pose = input.poseAt ? input.poseAt(cam, k) : ({ cam, aim: o.center, subjects: input.subjects ?? [] } as unknown as T)
      cands.push({ cam, pinned: explicit && i === 0, orbit: k, pose })
    })
  })
  const ranked = input.rank ? cands.map((c, i) => ({ c, i, r: input.rank!(c.pose, c.orbit) })).sort((x, y) => x.r - y.r || x.i - y.i).map((x) => x.c) : cands
  // The lens ladder (`lenses`), candidate-major: each ranked place at every lens in ladder order
  // before the next place; a pose with its own lens keeps it. No ladder: the ranked list as is.
  const ladder = input.lenses && input.lenses.length > 0 ? input.lenses : null
  const laddered = ladder ? ranked.flatMap((c) => (c.pose.vfov !== undefined ? [c] : ladder.map((vfov) => ({ ...c, pose: { ...c.pose, vfov } })))) : ranked
  const opts: LookVerdictOpts = { ...(input.minExtent !== undefined ? { minExtent: input.minExtent } : {}), ...(input.safe ? { safe: input.safe } : {}) }
  const fit = input.fit === false ? undefined : (c: C): LookFit => {
    const p = c.pose
    // The fit in the candidate's own lens (its `vfov`), else the search's view.
    const view = p.vfov !== undefined ? { ...input.view, vfov: p.vfov } : input.view
    const all = poseFit(p.cam, p.aim, p.subjects.flat(), input.minExtent ?? LOOK_MIN_EXTENT, view, input.safe)
    const reasons = poseVerdict(p.cam, p.aim, p.subjects, view, undefined, opts)
    return { ...all, reasons: input.unsized?.(p) ? reasons.filter((x) => !isSizeReason(x)) : reasons }
  }
  const tier = input.tier ? (c: C) => input.tier!(c.pose, c.orbit) : undefined
  const r = searchLoop(laddered, fit, input.order ?? 'fill', (input.checks ?? []).map((ch) => (c: C) => ch(c.pose)), input.probe ? (c) => input.probe!(c.pose) : undefined, input.rule, input.fallback ?? false, tier)
  const pick = (x: (typeof r)['refused'][number]): PoseSearchPick<T> => ({ pose: x.pose.pose, orbit: x.pose.orbit, index: x.index, ...(x.pose.pose.vfov !== undefined ? { vfov: x.pose.pose.vfov } : {}), ...(x.fit ? { fit: x.fit } : {}), ...(x.probe ? { probe: x.probe } : {}), reasons: x.reasons })
  return { pose: r.pose ? pick(r.pose) : null, best: r.best ? pick(r.best) : null, refused: r.refused.map(pick), tried: r.tried }
}

/**
 * searchLoop: the one candidate loop under `searchPose` and `chooseLook`: fit every candidate,
 * the misfits refused with their fit's reasons; the pinned ones first, then the fitting ones
 * ('fill': nearest LOOK_FILL first in 5% steps, stable; 'given': as given); each judged by the
 * checks in order, then the probe (`probeReasons` by `rule`, plus the fit's reasons); the first with
 * none wins. `fallback`: the misfits are probed when none fits, and the fewest-reasons pick kept.
 */
function searchLoop<C extends { cam: LookVec3; pinned: boolean }>(
  cands: readonly C[],
  fit: ((c: C) => LookFit) | undefined,
  order: 'fill' | 'given',
  checks: readonly ((c: C) => readonly string[])[],
  probe: ((c: C) => LookProbe) | undefined,
  rule: LookSightRule | undefined,
  fallback: boolean,
  tier?: (c: C) => number,
): { pose: Judged<C> | null; best: Judged<C> | null; refused: Judged<C>[]; tried: number } {
  const fits = cands.map((c) => (fit ? fit(c) : undefined))
  const idx = cands.map((_c, i) => i)
  const first = idx.filter((i) => cands[i].pinned)
  const rest = idx.filter((i) => !cands[i].pinned)
  const fitting = rest.filter((i) => !fits[i] || fits[i]!.reasons.length === 0)
  const misfit = rest.filter((i) => fits[i] && fits[i]!.reasons.length > 0)
  // The tier first (an asked distance and side), then the order's own key; stable among equals.
  const tierOf = tier ? cands.map((c) => tier(c)) : null
  const byTier = (a: number, b: number) => (tierOf ? tierOf[a] - tierOf[b] : 0)
  if (order === 'fill') {
    const near = (i: number) => (fits[i] ? Math.round(Math.abs(fits[i]!.fraction - LOOK_FILL) / 0.05) : 0)
    fitting.sort((a, b) => byTier(a, b) || near(a) - near(b)) // stable
  } else if (tierOf) fitting.sort(byTier)
  if (tierOf) misfit.sort(byTier)
  const refused: Judged<C>[] = []
  let best: Judged<C> | null = null
  let tried = 0
  const run = (list: number[]): Judged<C> | null => {
    for (const i of list) {
      const c = cands[i]
      const f = fits[i]
      let reasons: string[] = []
      for (const check of checks) {
        reasons = [...check(c)]
        if (reasons.length > 0) break
      }
      let p: LookProbe | undefined
      if (reasons.length === 0) {
        tried++
        if (probe) { p = probe(c); reasons = [...probeReasons(p, rule), ...(f?.reasons ?? [])] } else reasons = [...(f?.reasons ?? [])]
      }
      const j: Judged<C> = { pose: c, index: i, ...(f ? { fit: f } : {}), ...(p ? { probe: p } : {}), reasons }
      if (reasons.length === 0) return j
      refused.push(j)
      if (fallback && p && (!best || reasons.length < best.reasons.length)) best = j
    }
    return null
  }
  for (const i of fallback ? [] : misfit) refused.push({ pose: cands[i], index: i, fit: fits[i], reasons: [...fits[i]!.reasons] })
  const won = run([...first, ...fitting]) ?? (fallback && fitting.length === 0 ? run(misfit) : null)
  return { pose: won, best: won ? null : best, refused, tried }
}

type Judged<C> = { pose: C; index: number; fit?: LookFit; probe?: LookProbe; reasons: string[] }

/**
 * screenVerdict: the subject's points on screen (`LookScreenPoint`, CSS px of a `width` x `height`
 * view): their bbox, its share of the view along its tighter axis (`axisFraction`), and whether
 * every point is in the frustum; reasons when off screen.
 */
export function screenVerdict(points: readonly LookScreenPoint[], width: number, height: number): { bbox: { x: number; y: number; w: number; h: number }; fraction: number; inFrustum: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (points.length === 0) return { bbox: { x: 0, y: 0, w: 0, h: 0 }, fraction: 0, inFrustum: false, reasons: ['no subject points'] }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
  const inFrustum = points.every((p) => p.inFrustum)
  const out = points.filter((p) => !p.inFrustum).length
  if (out > 0) reasons.push(`${out} of ${points.length} subject point(s) off screen`)
  // A lone point has no size of its own: it is framed for LOOK_MIN_EXTENT and judged on that.
  const fraction = axisFraction(x1 - x0, y1 - y0, width, height)
  return { bbox: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, fraction, inFrustum, reasons }
}

/**
 * The extent's screen fraction (for a lone point or a tight set): the projected diameter of a
 * sphere of radius `extent` at `dist`, per axis like `lookFraction`. A sphere projects to a square
 * box, so its share along the view's tighter axis is its diameter over the view's smaller side.
 */
export function extentFraction(extent: number, dist: number, vfovDeg: number, aspect: number): number {
  const tanV = Math.tan((vfovDeg * Math.PI) / 360)
  const tanSmall = aspect < 1 ? tanV * aspect : tanV
  return dist > 0 ? extent / (dist * Math.max(1e-3, tanSmall)) : 0
}

/** headingOf: the azimuth (game degrees) from `a` toward `b` in the ground plane, null when they stand on one spot. */
export function headingOf(a: LookVec3, b: LookVec3): number | null {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  return Math.hypot(dx, dy) > 1e-6 ? (Math.atan2(dy, dx) * 180) / Math.PI : null
}

/** What `runLook` needs from the page and the scene. */
export interface LookDeps {
  /** The scene's look side (`CameraScriptHost`); `vfov`: the candidate's lens from a ladder (absent: the drawn one). */
  probe: (cam: LookVec3, target: LookVec3, points: readonly LookVec3[], vfov?: number) => LookProbe
  /** Sets the camera's lens (vertical degrees) before a laddered pose is drawn, answering the drawn field; absent, a ladder look fails. */
  lens?: (vfov: number) => number
  project: (points: readonly LookVec3[]) => { points: LookScreenPoint[]; width: number; height: number; vfov: number; aspect: number }
  /** The camera's place now (GAME): the side kept when the subject has no heading. */
  currentCamera: () => LookVec3 | null
  /** Seeks to doc seconds and pauses (the intro skipped for a tool, never playing after). */
  seekPaused: (seconds: number) => void
  /** Puts the free camera at `position` looking at `target`, through the page's own mode state. */
  pose: (position: LookVec3, target: LookVec3) => void
  /** Resolves the subject's points and heading (and a shot's flight) once the frame is shown; a string is an error. */
  resolve: () => LookResolved | string
  /** Wakes the idle draw and resolves once the frame is drawn (`settleFrames`). */
  settle: () => Promise<void>
}

/**
 * runLook: seek to `at` and stay paused, resolve the subject, choose the first clear pose
 * (`lookCandidates` down the LOOK_DIST_STEPS ladder, `chooseLook`; a point on a surface is clear,
 * `surfaceClear`; a shot's flight is sighted at `flightSamples` under LOOK_FLIGHT_RULE), pose it,
 * let it draw, then judge what is on screen (`screenVerdict`). A shot with no clear pose for its
 * whole flight is framed again on its muzzle half (`part`). `ok` is false, with reasons, when no
 * pose was clear, a subject point is off screen, or the subject's size (`lookFraction`) is outside
 * LOOK_MIN_FRACTION to LOOK_MAX_FRACTION of the view along its tighter axis.
 */
export async function runLook(deps: LookDeps, at: number, opts: LookOpts): Promise<LookVerdict | { error: string }> {
  deps.seekPaused(at)
  await deps.settle() // the film placed at the new frame: the shot's flight and the bodies are where they draw
  // A scene on the draw thread answers a moment later: the reads and the search wait for it (`answered`).
  const subject = await answered(() => deps.resolve())
  if (typeof subject === 'string') return { error: subject }
  const view = deps.project([])
  // `stable`: no current-camera side, so the candidates depend on the input alone (the same input once gave a different pose from call to call).
  const current = opts.stable ? null : deps.currentCamera()
  const minExtent = subject.extent ?? LOOK_MIN_EXTENT
  const safe = opts.safe
  const clearOf = [...(opts.clearOf ?? []), ...(subject.clearOf ?? [])]
  const ladder = opts.lenses && opts.lenses.length > 0 ? opts.lenses : null
  if (ladder && !deps.lens) return { error: 'this build cannot set a lens for a lens ladder' }
  const plan = (points: LookVec3[], flight: LookResolved['flight'], groups?: LookVec3[][]) => {
    const framedBox = subjectFrame(points, minExtent)
    const center = subject.aim ?? framedBox.center
    const extent = framedBox.extent
    const sight = flight ? flightSamples(flight.from, flight.to) : points
    const rule = flight ? LOOK_FLIGHT_RULE : undefined
    // A ladder's distance band is read from its first lens (the candidates' places are the same at every lens).
    const auto = () => lookDistance(extent, ladder ? ladder[0] : view.vfov, view.aspect)
    // A subject with no facing keeps an asked distance and side (`lookAsked`): tried first, the
    // asked distance whatever size the subject has there. One with a facing: as it always was.
    const asked = lookAsked(subject.heading, extent, opts)
    const dist = asked.dist ?? (asked.insideWhy !== null ? auto() : opts.dist ?? auto())
    const askedAny = asked.dist !== null || asked.axis !== null
    const atAsked = (cam: LookVec3) => lookAtAsked(asked, cam, center)
    const line: LookVec3 | undefined = flight ? [flight.to[0] - flight.from[0], flight.to[1] - flight.from[1], flight.to[2] - flight.from[2]] : undefined
    // THE pose search (`searchPose`), a director's too: a two-shot (`groups`) is fitted by the
    // one verdict per subject (`poseVerdict`), the size order goes by all of them.
    const found = searchPose({
      around: [{ center, heading: subject.heading, from: opts.from ?? subject.prefer, current, ...(line ? { line } : {}), ...(opts.azimuths ? { azimuths: opts.azimuths } : {}) }],
      subjects: groups && groups.length > 1 ? groups : [points],
      dist, view, minExtent, ...(safe ? { safe } : {}),
      ...(ladder ? { lenses: ladder } : {}),
      order: opts.order ?? 'fill',
      probe: ({ cam, vfov }) => {
        // The near cover measured in the candidate's lens (a ladder's), else the drawn one.
        const p = vfov !== undefined ? deps.probe(cam, center, sight, vfov) : deps.probe(cam, center, sight)
        return { ...p, blocked: surfaceClear(cam, sight, p.blocked), ...(clearOf.length > 0 ? { bodies: bodyBlocks(cam, sight, clearOf) } : {}) }
      },
      ...(rule ? { rule } : {}),
      fallback: true,
      ...(askedAny ? {
        tier: ({ cam }: LookPose) => { const a = atAsked(cam); return (a.dist ? 0 : 2) + (a.side ? 0 : 1) },
        unsized: ({ cam }: LookPose) => atAsked(cam).dist,
      } : {}),
    })
    const pick = found.pose ?? found.best
    const chosen = pick ? { camera: pick.pose.cam, probe: pick.probe!, reasons: pick.reasons, tried: found.tried, ...(pick.vfov !== undefined ? { vfov: pick.vfov } : {}) } : null
    // What was asked and not kept, in one line: the first refusal at the asked distance and side.
    const firstWhy = (want: (cam: LookVec3) => boolean) => found.refused.find((x) => want(x.pose.cam))?.reasons[0] ?? null
    const overridden = chosen ? lookOverride(opts, asked, chosen.camera, center, firstWhy((c) => atAsked(c).dist), firstWhy((c) => atAsked(c).side)) : null
    const unsized = chosen !== null && atAsked(chosen.camera).dist
    return { points, center, extent, chosen, overridden, unsized }
  }
  let framed = await answered(() => plan(subject.points, subject.flight, subject.groups))
  let part: LookVerdict['part']
  let tried = framed.chosen?.tried ?? 0
  const f = subject.flight
  if (f && framed.chosen && framed.chosen.reasons.length > 0) {
    const mid: LookVec3 = [(f.from[0] + f.to[0]) / 2, (f.from[1] + f.to[1]) / 2, (f.from[2] + f.to[2]) / 2]
    const half = await answered(() => plan([f.from, mid], { from: f.from, to: mid }))
    tried += half.chosen?.tried ?? 0
    if (half.chosen && half.chosen.reasons.length < framed.chosen.reasons.length) { framed = half; part = 'muzzle half' }
  }
  const { chosen, center, extent, overridden, unsized } = framed
  if (!chosen) return { error: 'no candidate pose' }
  // The chosen lens drawn for the shot (the screen verdict below reads the drawn field, so a lens that did not take shows there).
  if (chosen.vfov !== undefined) deps.lens!(chosen.vfov)
  deps.pose(chosen.camera, center)
  await deps.settle()
  const shown = deps.project(framed.points)
  const screen = screenVerdict(shown.points, shown.width, shown.height)
  const camDist = Math.hypot(chosen.camera[0] - center[0], chosen.camera[1] - center[1], chosen.camera[2] - center[2])
  // The same size as the pose check (`lookFraction`): coincident points read their floor extent.
  const fraction = lookFraction(shown.points, shown.width, shown.height, minExtent, camDist, shown.vfov, shown.aspect)
  const drawnAll = fitReasons(fraction, shown.points.filter((p) => !p.inFrustum).length, shown.points.length, outsideSafe(shown.points, shown.width, shown.height, safe), safe)
  // An asked distance kept (`lookAsked`): the subject is the size it is there, the band not judged.
  const drawn = unsized ? drawnAll.filter((x) => !isSizeReason(x)) : drawnAll
  const reasons = [...probeReasons(chosen.probe, subject.flight ? LOOK_FLIGHT_RULE : undefined), ...drawn]
  if (framed.points.length === 0) reasons.push(...screen.reasons) // 'no subject points'
  const blockedAt = chosen.probe.blocked.find((b) => b !== null)
  return {
    ok: reasons.length === 0,
    camera: { position: chosen.camera, target: center },
    at,
    subject: { points: framed.points, extent },
    screen: { bbox: screen.bbox, fraction, inFrustum: screen.inFrustum },
    sight: {
      clear: blockedAt == null,
      ...(blockedAt == null ? {} : { blockedBy: blockedAt }),
      open: chosen.probe.blocked.filter((b) => b === null).length,
      of: chosen.probe.blocked.length,
    },
    tried,
    ...(part ? { part } : {}),
    ...(chosen.vfov !== undefined ? { lens: chosen.vfov } : {}),
    ...(overridden ? { overridden } : {}),
    ...(unsized ? { unsized: true as const } : {}),
    reasons,
  }
}

/** Display frames a settle waits after a wake: the frame loop renders the next one, the second is on screen. */
export const LOOK_SETTLE_FRAMES = 3

/** settleFrames: wake the idle draw (`window.__it3dWake`) and resolve after LOOK_SETTLE_FRAMES animation frames. */
export function settleFrames(wake: (() => void) | undefined, frames = LOOK_SETTLE_FRAMES): Promise<void> {
  wake?.()
  // The scene on the draw thread: the frames counted are the ones it draws, after what was asked of it so far.
  const draw = typeof window === 'undefined' ? undefined : window.__it3dDraw
  if (draw) return draw.settle(frames)
  return new Promise((resolve) => {
    let left = frames
    const step = () => { if (--left <= 0) resolve(); else requestAnimationFrame(step) }
    requestAnimationFrame(step)
  })
}

/** A body's height (u) for a player subject's head point: twice its center (`body3d` BODY_CENTER, 0.345). */
export const LOOK_BODY_HEIGHT = 0.69
/** How far up the body (feet 0, head 1) a player look aims: the chest, the useful part (Jordan, 2026-12-19). */
export const LOOK_CHEST_SHARE = 0.7

/** lookBodyPoints: a player's look points from his feet: the feet and the head top (LOOK_BODY_HEIGHT up), as `look player:` frames him. */
export function lookBodyPoints(feet: readonly number[]): LookVec3[] {
  return [[feet[0], feet[1], feet[2]], [feet[0], feet[1], feet[2] + LOOK_BODY_HEIGHT]]
}

/** lookBodyAim: where a player look aims from his feet: the chest (LOOK_CHEST_SHARE up the body). */
export function lookBodyAim(feet: readonly number[]): LookVec3 {
  return [feet[0], feet[1], feet[2] + LOOK_BODY_HEIGHT * LOOK_CHEST_SHARE]
}

/** The scene's probe as a look takes it (`ReplayScene3d.lookProbe`); `vfovDeg` measures the near cover with that lens (absent: the view's). */
export type LookProbeFn = (cam: LookVec3, target: LookVec3, points: readonly LookVec3[], vfovDeg?: number) => LookProbe

/** A view a pose is judged in: its size (px), vertical field (deg) and aspect. */
export interface LookView { width: number; height: number; vfov: number; aspect: number }

/**
 * poseVerdict: one pose (`cam` aimed at `aim`) against the look's verdict for one or more subjects
 * (a two-shot is a look with two): the probe over every subject's points (`surfaceClear`,
 * `probeReasons`: blocked sight both ways, no floor, inside or against geometry, near cover) and
 * each subject's own fit (`poseFit`: every point in frame, size in band). `fit: false` judges the
 * probe only (a camera riding a round frames no body). Without a probe the sight is unknown and
 * only the fit is judged. Empty: the pose passes.
 */
export function poseVerdict(cam: LookVec3, aim: LookVec3, subjects: readonly (readonly LookVec3[])[], view: LookView, probe?: LookProbeFn, opts: LookVerdictOpts = {}): string[] {
  return poseVerdictDetail(cam, aim, subjects, view, probe, opts).reasons
}

/**
 * poseVerdictDetail: `poseVerdict` with its inputs' answers: the reasons, and the probe's hit per
 * subject point after `surfaceClear` (every subject's points in order; null when the probe was not
 * asked: no probe, or the fit already failed). For a tool that shows why two judges disagree.
 * `bodies`: per subject point, whether its sight passes through a `clearOf` body (null without one).
 */
export function poseVerdictDetail(cam: LookVec3, aim: LookVec3, subjects: readonly (readonly LookVec3[])[], view: LookView, probe?: LookProbeFn, opts: LookVerdictOpts = {}): { reasons: string[]; blocked: (number | null)[] | null; bodies?: boolean[] | null } {
  const reasons: string[] = []
  if (opts.fit !== false) {
    reasons.push(...groupFitReasons(cam, aim, subjects, opts.minExtent ?? LOOK_MIN_EXTENT, view, opts.safe))
    if (reasons.length > 0) return { reasons, blocked: null }
  }
  if (!probe) return { reasons, blocked: null }
  const all = subjects.flat()
  const p = probe(cam, aim, all, view.vfov)
  const blocked = surfaceClear(cam, all, p.blocked)
  const clearOf = opts.clearOf && opts.clearOf.length > 0 ? opts.clearOf : null
  const bodies = clearOf ? all.map((q) => bodyBlocks(cam, [q], clearOf) > 0) : null
  reasons.push(...probeReasons({ ...p, blocked, ...(bodies ? { bodies: bodies.filter(Boolean).length } : {}) }))
  return { reasons, blocked, ...(bodies ? { bodies } : {}) }
}

/**
 * The smallest a subject of several may be (a two-shot): its own size (`lookFraction`), its share
 * of the view along its tighter axis. NOT GAME DATA: a body still read as a body at 3%, so two players 10 u apart
 * frame together; the size band itself (LOOK_MIN_FRACTION to LOOK_MAX_FRACTION) goes on the union.
 */
export const LOOK_MIN_SUBJECT_FRACTION = 0.03

/**
 * groupFitReasons: the fit of one or more subjects. One subject: its `poseFit`. Several: the size
 * band on the union of their points (every point at once, `lookFraction`), and each subject on its
 * own in frame, inside `safe`, and at least LOOK_MIN_SUBJECT_FRACTION, named by its number.
 */
export function groupFitReasons(cam: LookVec3, aim: LookVec3, subjects: readonly (readonly LookVec3[])[], minExtent: number, view: LookView, safe?: LookSafe): string[] {
  if (subjects.length <= 1) return poseFit(cam, aim, subjects[0] ?? [], minExtent, view, safe).reasons
  const out: string[] = []
  subjects.forEach((pts, i) => {
    const shown = projectPose(cam, aim, pts, view.vfov, view.aspect, view.width, view.height)
    const off = shown.filter((p) => !p.inFrustum).length
    const unsafe = outsideSafe(shown, view.width, view.height, safe)
    const own = lookFraction(shown, view.width, view.height, minExtent, Math.hypot(aim[0] - cam[0], aim[1] - cam[1], aim[2] - cam[2]), view.vfov, view.aspect)
    const r = fitReasons(LOOK_MIN_FRACTION, off, pts.length, unsafe, safe) // the band is the union's: only frame and safe here
    if (own < LOOK_MIN_SUBJECT_FRACTION) r.push(`fills ${(own * 100).toFixed(1)}% of the view along its tighter axis (< ${LOOK_MIN_SUBJECT_FRACTION * 100}% for one of several subjects)`)
    for (const x of r) out.push(`subject ${i + 1}: ${x}`)
  })
  const union = poseFit(cam, aim, subjects.flat(), minExtent, view)
  for (const x of fitReasons(union.fraction, 0, 0)) out.push(`the subjects together: ${x}`)
  return out
}

/**
 * pointReasons: per subject point, why its sight fails (a probe's hit after `surfaceClear`, a
 * `clearOf` body), one line each, for the exit-7 report; empty when every point is clear.
 */
export function pointReasons(points: readonly LookVec3[], blocked: readonly (number | null)[] | null, bodies?: readonly boolean[] | null): string[] {
  const out: string[] = []
  points.forEach((p, i) => {
    const at = `point ${i + 1} [${p.map((n) => n.toFixed(2)).join(', ')}]`
    if (blocked && blocked[i] != null) out.push(`${at}: sight blocked ${blocked[i]!.toFixed(2)} u from the camera`)
    if (bodies && bodies[i]) out.push(`${at}: sight passes through another player's body`)
  })
  return out
}

/**
 * The verdict's options (`poseVerdict`, `shotVerdict`): `fit: false` judges the probe only; `safe`
 * keeps every point inside that rectangle; `clearOf` (other players' body points) is judged with
 * the probe, a sight through one of them blocked (`bodyBlocks`).
 */
export interface LookVerdictOpts { fit?: boolean; minExtent?: number; safe?: LookSafe; clearOf?: readonly (readonly LookVec3[])[] }

/** One sampled moment of a moving shot: the camera, its aim and the subjects' points then. */
export interface LookShotSample { cam: LookVec3; aim: LookVec3; subjects: readonly (readonly LookVec3[])[] }

/**
 * shotVerdict: whether a pose holds for a shot's whole length (a moving subject sampled along the
 * shot): `poseVerdict` at every sample, the pure fit at all of them before any probe. The first
 * failing sample's index and reasons; `at` null and no reasons when every sample passes.
 */
export function shotVerdict(samples: readonly LookShotSample[], view: LookView, probe?: LookProbeFn, opts: LookVerdictOpts = {}): { at: number | null; reasons: string[] } {
  if (opts.fit !== false) {
    for (let i = 0; i < samples.length; i++) {
      const r = poseVerdict(samples[i].cam, samples[i].aim, samples[i].subjects, view, undefined, opts)
      if (r.length > 0) return { at: i, reasons: r }
    }
  }
  if (probe) {
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]
      const r = poseVerdict(s.cam, s.aim, s.subjects, view, probe, { ...opts, fit: false })
      if (r.length > 0) return { at: i, reasons: r }
    }
  }
  return { at: null, reasons: [] }
}
/** A weapon pad's look point above the pad's place (u): where its weapon floats (INFERRED, about a body's half height). */
export const LOOK_PAD_RISE = 0.35

/**
 * lookObjectsOf: the placed objects a look can name (`object:<kind>[#n]`), each as its points
 * (GAME coordinates) and its heading, from what the replay document already carries. Supported
 * kinds: `weaponPad` (`doc.weaponPads`, the pad and its weapon above it; a pad without a z is left
 * out). A pad's heading is its placement forward (`doc.mapWeaponPads.pads[].forward`, the map
 * spawner the film crossed to that match pad index, `crossedSlotsOf`), so the look starts from
 * its front (a wall rack's open side); null when no spawner was crossed.
 */
export function lookObjectsOf(doc: {
  weaponPads?: readonly { x: number; y: number; z?: number }[] | null
  mapWeaponPads?: { pads?: readonly { pad: number; forward?: readonly number[] | null }[] | null } | null
}): Record<string, LookObject[]> {
  const forward = new Map<number, readonly number[]>()
  for (const s of doc.mapWeaponPads?.pads ?? []) if (s.forward && s.forward.length >= 2 && !forward.has(s.pad)) forward.set(s.pad, s.forward)
  const pads: LookObject[] = []
  ;(doc.weaponPads ?? []).forEach((p, i) => {
    if (typeof p.z !== 'number') return
    const f = forward.get(i)
    pads.push({ points: [[p.x, p.y, p.z], [p.x, p.y, p.z + LOOK_PAD_RISE]], heading: f ? headingOf([0, 0, 0], [f[0], f[1], 0]) : null })
  })
  return { weaponPad: pads }
}

/** A placed object a look can name: its points, and its heading (game degrees) from its placement forward, null when unknown. */
export interface LookObject { points: LookVec3[]; heading: number | null }