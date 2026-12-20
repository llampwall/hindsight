// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * cameraLook3d.ts — `window.__it3dPlayer.look` (`theater.mjs look`): point the free camera at a subject
 * and PROVE it is in the frame. The pose is chosen from candidate directions x elevations x two
 * distances around the subject (a generalized `placeAround`), each rejected when the sight to any
 * subject point is blocked (`sightBlockOf`, both ways, near plane honored), there is no floor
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
  sight: { clear: boolean; blockedBy?: number }
  /** How many candidate poses were probed before one passed (or all of them). */
  tried: number
  reasons: string[]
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
/** Each direction is tried at the framed distance, then pulled in to this share of it. */
export const LOOK_DIST_STEPS = [1, 0.6] as const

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
export function subjectFrame(points: readonly LookVec3[]): { center: LookVec3; extent: number } {
  if (points.length === 0) return { center: [0, 0, 0], extent: LOOK_MIN_EXTENT }
  const lo: LookVec3 = [Infinity, Infinity, Infinity]
  const hi: LookVec3 = [-Infinity, -Infinity, -Infinity]
  for (const p of points) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]) }
  const center: LookVec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]
  let extent = 0
  for (const p of points) extent = Math.max(extent, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]))
  return { center, extent: Math.max(LOOK_MIN_EXTENT, extent) }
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
 * facing; null keeps the side the camera is on, `currentCamera`) x LOOK_DIST_STEPS.
 */
export function lookCandidates(center: LookVec3, dist: number, from: LookFrom | LookVec3 | undefined, headingDeg: number | null, currentCamera: LookVec3 | null): LookVec3[] {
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
  for (const k of LOOK_DIST_STEPS) {
    for (const e of elevations) {
      const el = (e * Math.PI) / 180
      for (const a of order) {
        const az = ((base + a) * Math.PI) / 180
        const d = dist * k
        out.push([center[0] + Math.cos(az) * Math.cos(el) * d, center[1] + Math.sin(az) * Math.cos(el) * d, center[2] + Math.sin(el) * d])
      }
    }
  }
  return out
}

/** probeReasons: why a candidate's probe rejects it (empty: clear). */
export function probeReasons(p: LookProbe): string[] {
  const r: string[] = []
  if (p.inside) r.push('camera inside or against geometry')
  if (p.floorDrop === null) r.push(`no floor within ${LOOK_MAX_DROP} u below the camera`)
  const blocked = p.blocked.filter((b) => b !== null).length
  if (blocked > 0) r.push(`sight to ${blocked} of ${p.blocked.length} subject point(s) blocked`)
  if (p.nearCover > LOOK_MAX_COVER) r.push(`near geometry covers ${(p.nearCover * 100).toFixed(0)}% of the frame`)
  return r
}

/**
 * chooseLook: the first candidate whose probe is clear; with none, the one with the fewest reasons
 * (the first among equals), with its reasons. `probe` is asked in order and stops at the first clear one.
 */
export function chooseLook(candidates: readonly LookVec3[], probe: (camera: LookVec3) => LookProbe): { camera: LookVec3; probe: LookProbe; reasons: string[]; tried: number } | null {
  let best: { camera: LookVec3; probe: LookProbe; reasons: string[]; tried: number } | null = null
  let tried = 0
  for (const c of candidates) {
    tried++
    const p = probe(c)
    const reasons = probeReasons(p)
    if (reasons.length === 0) return { camera: c, probe: p, reasons, tried }
    if (!best || reasons.length < best.reasons.length) best = { camera: c, probe: p, reasons, tried }
  }
  return best ? { ...best, tried } : null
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
  /** Resolves the subject's points and heading once the frame is shown; a string is an error. */
  resolve: () => { points: LookVec3[]; heading: number | null } | string
  /** Wakes the idle draw and resolves once the frame is drawn (`settleFrames`). */
  settle: () => Promise<void>
}

/**
 * runLook: seek to `at` and stay paused, resolve the subject, choose the first clear pose
 * (`lookCandidates`, `chooseLook`), pose it, let it draw, then judge what is on screen
 * (`screenVerdict`). `ok` is false, with reasons, when no pose was clear, a subject point is off
 * screen, or the subject is under LOOK_MIN_FRACTION of the view's smaller side.
 */
export async function runLook(deps: LookDeps, at: number, opts: LookOpts): Promise<LookVerdict | { error: string }> {
  deps.seekPaused(at)
  await deps.settle() // the film placed at the new frame: the shot's flight and the bodies are where they draw
  const subject = deps.resolve()
  if (typeof subject === 'string') return { error: subject }
  const { center, extent } = subjectFrame(subject.points)
  const view = deps.project([])
  const dist = opts.dist ?? lookDistance(extent, view.vfov, view.aspect)
  const candidates = lookCandidates(center, dist, opts.from, subject.heading, deps.currentCamera())
  const chosen = chooseLook(candidates, (cam) => deps.probe(cam, center, subject.points))
  if (!chosen) return { error: 'no candidate pose' }
  deps.pose(chosen.camera, center)
  await deps.settle()
  const shown = deps.project(subject.points)
  const screen = screenVerdict(shown.points, shown.width, shown.height)
  const camDist = Math.hypot(chosen.camera[0] - center[0], chosen.camera[1] - center[1], chosen.camera[2] - center[2])
  // A lone point (or a tight set) is judged on the extent it was framed for.
  const fraction = Math.max(screen.fraction, subject.points.length > 1 ? 0 : extentFraction(extent, camDist, shown.vfov, shown.aspect))
  const reasons = [...chosen.reasons, ...screen.reasons]
  if (fraction < LOOK_MIN_FRACTION) reasons.push(`subject fills ${(fraction * 100).toFixed(0)}% of the view's smaller side (< ${LOOK_MIN_FRACTION * 100}%)`)
  const blockedAt = chosen.probe.blocked.find((b) => b !== null)
  return {
    ok: reasons.length === 0,
    camera: { position: chosen.camera, target: center },
    at,
    subject: { points: subject.points, extent },
    screen: { bbox: screen.bbox, fraction, inFrustum: screen.inFrustum },
    sight: blockedAt == null ? { clear: true } : { clear: false, blockedBy: blockedAt },
    tried: chosen.tried,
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
/** A weapon pad's look point above the pad's place (u): where its weapon floats (INFERRED, about a body's half height). */
export const LOOK_PAD_RISE = 0.35

/**
 * lookObjectsOf: the placed objects a look can name (`object:<kind>[#n]`), each as its points
 * (GAME coordinates), from what the replay document already carries. Supported kinds:
 * `weaponPad` (`doc.weaponPads`, the pad and its weapon above it; a pad without a z is left out).
 */
export function lookObjectsOf(doc: { weaponPads?: readonly { x: number; y: number; z?: number }[] | null }): Record<string, LookVec3[][]> {
  const pads = (doc.weaponPads ?? []).filter((p) => typeof p.z === 'number').map((p): LookVec3[] => [[p.x, p.y, p.z as number], [p.x, p.y, (p.z as number) + LOOK_PAD_RISE]])
  return { weaponPad: pads }
}