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
 */

export type LookVec3 = [number, number, number]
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
  reasons: string[]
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
/** The share of the view's smaller side the subject's extent is framed to fill (the 40 to 60% band's middle). */
export const LOOK_FILL = 0.5
/** The nearest a camera is put to the subject's center (u). */
export const LOOK_MIN_DIST = 0.6
/** A candidate with no floor within this drop below it is rejected (u; 1 u is about 3 m). */
export const LOOK_MAX_DROP = 15
/** A candidate with a surface this near in any axis direction is in it (u). */
export const LOOK_INSIDE_REACH = 0.08
/** A candidate whose near cover is above this share is rejected. */
export const LOOK_MAX_COVER = 0.15
/** The verdict's smallest subject: its bbox's larger side over the view's smaller side. */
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
/** The largest subject a pose may frame: its size (`lookFraction`) over the view's smaller side. */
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
 * lookDistance: how far from the center a sphere of radius `extent` fills LOOK_FILL of the
 * view's smaller side: vertical field of view `vfovDeg`, width over height `aspect`.
 */
export function lookDistance(extent: number, vfovDeg: number, aspect: number): number {
  const tanV = Math.tan((vfovDeg * Math.PI) / 360)
  const tanSmall = aspect < 1 ? tanV * aspect : tanV
  return Math.max(LOOK_MIN_DIST, extent / (LOOK_FILL * Math.max(1e-3, tanSmall)))
}

/**
 * lookCandidates: the camera places to try, in preference order (GAME coordinates): an explicit
 * `from` point first, then the elevations x azimuth offsets around `headingDeg` (the subject's
 * facing; null keeps the side the camera is on, `currentCamera`) x LOOK_DIST_STEPS. With `line`
 * (a shot's flight direction), each distance's poses go side views first: by how square the view
 * is to the line (`|cos|` in 0.1 steps), the preference order kept among equals.
 */
export function lookCandidates(center: LookVec3, dist: number, from: LookFrom | LookVec3 | undefined, headingDeg: number | null, currentCamera: LookVec3 | null, line?: LookVec3): LookVec3[] {
  const out: LookVec3[] = []
  if (Array.isArray(from)) out.push([from[0], from[1], from[2]])
  const named = Array.isArray(from) ? undefined : from
  let base = headingDeg
  let order = AZIMUTHS_DEG[named ?? 'side']
  if (base === null) {
    order = named && named !== 'side' ? AZIMUTHS_DEG[named] : AZIMUTHS_DEG.keep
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
 * lookFraction: the subject's size on screen over the view's smaller side: the larger of its
 * points' projected bbox and the projected diameter of a sphere of radius `minExtent` (the
 * subject's floor extent, never its spread: a line keeps its own projected length) at the
 * camera's distance `aimDist` from the aim. A lone point or coincident points never read 0%.
 * The pose check and the verdict both use it.
 */
export function lookFraction(points: readonly LookScreenPoint[], width: number, height: number, minExtent: number, aimDist: number, vfovDeg: number, aspect: number): number {
  const shown = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
  let box = 0
  if (shown.length > 0) {
    const xs = shown.map((p) => p.x)
    const ys = shown.map((p) => p.y)
    box = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / Math.max(1, Math.min(width, height))
  }
  return Math.max(box, extentFraction(minExtent, aimDist, vfovDeg, aspect))
}

/** A pose's fit (`poseFit`): the subject's size (`lookFraction`), whether every point is in frame, and why it misfits. */
export interface LookFit { fraction: number; inFrustum: boolean; reasons: string[] }

/** fitReasons: why a size and frame misfit (empty: every point in frame, size within LOOK_MIN_FRACTION to LOOK_MAX_FRACTION). */
export function fitReasons(fraction: number, offScreen: number, count: number): string[] {
  const r: string[] = []
  if (offScreen > 0) r.push(`${offScreen} of ${count} subject point(s) off screen`)
  if (fraction < LOOK_MIN_FRACTION) r.push(`subject fills ${(fraction * 100).toFixed(0)}% of the view's smaller side (< ${LOOK_MIN_FRACTION * 100}%)`)
  if (fraction > LOOK_MAX_FRACTION) r.push(`subject fills ${(fraction * 100).toFixed(0)}% of the view's smaller side (> ${LOOK_MAX_FRACTION * 100}%)`)
  return r
}

/** poseFit: how the subject's `points` would fit a pose at `cam` aimed at `aim` (`projectPose`, `lookFraction`, `fitReasons`). */
export function poseFit(cam: LookVec3, aim: LookVec3, points: readonly LookVec3[], minExtent: number, view: { width: number; height: number; vfov: number; aspect: number }): LookFit {
  const shown = projectPose(cam, aim, points, view.vfov, view.aspect, view.width, view.height)
  const fraction = lookFraction(shown, view.width, view.height, minExtent, Math.hypot(aim[0] - cam[0], aim[1] - cam[1], aim[2] - cam[2]), view.vfov, view.aspect)
  const off = shown.filter((p) => !p.inFrustum).length
  return { fraction, inFrustum: off === 0, reasons: fitReasons(fraction, off, points.length) }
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
  type Pick = { camera: LookVec3; probe: LookProbe; fit?: LookFit; reasons: string[]; tried: number }
  const fits = candidates.map((c) => (fit ? fit(c) : undefined))
  const idx = candidates.map((_c, i) => i)
  const first = idx.slice(0, pinned)
  const rest = idx.slice(pinned)
  const fitting = rest.filter((i) => !fits[i] || fits[i]!.reasons.length === 0)
  const misfit = rest.filter((i) => fits[i] && fits[i]!.reasons.length > 0)
  const near = (i: number) => (fits[i] ? Math.round(Math.abs(fits[i]!.fraction - LOOK_FILL) / 0.05) : 0)
  fitting.sort((a, b) => near(a) - near(b)) // stable
  let best: Pick | null = null
  let tried = 0
  const run = (order: number[]): Pick | null => {
    for (const i of order) {
      tried++
      const c = candidates[i]
      const p = probe(c)
      const reasons = [...probeReasons(p, rule), ...(fits[i]?.reasons ?? [])]
      const pick: Pick = { camera: c, probe: p, ...(fits[i] ? { fit: fits[i] } : {}), reasons, tried }
      if (reasons.length === 0) return pick
      if (!best || reasons.length < best.reasons.length) best = pick
    }
    return null
  }
  const won = run([...first, ...fitting]) ?? (fitting.length === 0 ? run(misfit) : null)
  if (won) return { ...won, tried }
  return best ? { ...(best as Pick), tried } : null
}

/**
 * screenVerdict: the subject's points on screen (`LookScreenPoint`, CSS px of a `width` x `height`
 * view): their bbox, its larger side over the view's smaller side, and whether every point is in
 * the frustum; reasons when off screen or below LOOK_MIN_FRACTION.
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
  const small = Math.max(1, Math.min(width, height))
  const fraction = Math.max(x1 - x0, y1 - y0) / small
  return { bbox: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, fraction, inFrustum, reasons }
}

/**
 * The extent's screen fraction (for a lone point or a tight set): the projected diameter of a
 * sphere of radius `extent` at `dist` over the view's smaller side.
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
  /** The scene's look side (`CameraScriptHost`). */
  probe: (cam: LookVec3, target: LookVec3, points: readonly LookVec3[]) => LookProbe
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
 * pose was clear, a subject point is off screen, or the subject is under LOOK_MIN_FRACTION of the
 * view's smaller side.
 */
export async function runLook(deps: LookDeps, at: number, opts: LookOpts): Promise<LookVerdict | { error: string }> {
  deps.seekPaused(at)
  await deps.settle() // the film placed at the new frame: the shot's flight and the bodies are where they draw
  const subject = deps.resolve()
  if (typeof subject === 'string') return { error: subject }
  const view = deps.project([])
  const current = deps.currentCamera()
  const minExtent = subject.extent ?? LOOK_MIN_EXTENT
  const plan = (points: LookVec3[], flight: LookResolved['flight']) => {
    const framedBox = subjectFrame(points, minExtent)
    const center = subject.aim ?? framedBox.center
    const extent = framedBox.extent
    const sight = flight ? flightSamples(flight.from, flight.to) : points
    const rule = flight ? LOOK_FLIGHT_RULE : undefined
    const dist = opts.dist ?? lookDistance(extent, view.vfov, view.aspect)
    const line: LookVec3 | undefined = flight ? [flight.to[0] - flight.from[0], flight.to[1] - flight.from[1], flight.to[2] - flight.from[2]] : undefined
    const candidates = lookCandidates(center, dist, opts.from ?? subject.prefer, subject.heading, current, line)
    const probe = (cam: LookVec3): LookProbe => {
      const p = deps.probe(cam, center, sight)
      return { ...p, blocked: surfaceClear(cam, sight, p.blocked) }
    }
    const fit = (cam: LookVec3) => poseFit(cam, center, points, minExtent, view)
    return { points, center, extent, chosen: chooseLook(candidates, probe, rule, fit, Array.isArray(opts.from) ? 1 : 0) }
  }
  let framed = plan(subject.points, subject.flight)
  let part: LookVerdict['part']
  let tried = framed.chosen?.tried ?? 0
  const f = subject.flight
  if (f && framed.chosen && framed.chosen.reasons.length > 0) {
    const mid: LookVec3 = [(f.from[0] + f.to[0]) / 2, (f.from[1] + f.to[1]) / 2, (f.from[2] + f.to[2]) / 2]
    const half = plan([f.from, mid], { from: f.from, to: mid })
    tried += half.chosen?.tried ?? 0
    if (half.chosen && half.chosen.reasons.length < framed.chosen.reasons.length) { framed = half; part = 'muzzle half' }
  }
  const { chosen, center, extent } = framed
  if (!chosen) return { error: 'no candidate pose' }
  deps.pose(chosen.camera, center)
  await deps.settle()
  const shown = deps.project(framed.points)
  const screen = screenVerdict(shown.points, shown.width, shown.height)
  const camDist = Math.hypot(chosen.camera[0] - center[0], chosen.camera[1] - center[1], chosen.camera[2] - center[2])
  // The same size as the pose check (`lookFraction`): coincident points read their floor extent.
  const fraction = lookFraction(shown.points, shown.width, shown.height, minExtent, camDist, shown.vfov, shown.aspect)
  const drawn = fitReasons(fraction, shown.points.filter((p) => !p.inFrustum).length, shown.points.length)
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
    reasons,
  }
}

/** Display frames a settle waits after a wake: the frame loop renders the next one, the second is on screen. */
export const LOOK_SETTLE_FRAMES = 3

/** settleFrames: wake the idle draw (`window.__it3dWake`) and resolve after LOOK_SETTLE_FRAMES animation frames. */
export function settleFrames(wake: (() => void) | undefined, frames = LOOK_SETTLE_FRAMES): Promise<void> {
  wake?.()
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