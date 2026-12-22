// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * lookPose3d.ts — a look at a pose somebody chose by hand (`theater.mjs goto --subject`), judged as
 * a found pose is; whether the view on screen is still the one a look proved; and the height a look
 * from above hides the map over. Pure: the scene's probe and projection come in as functions.
 */
import { LOOK_MIN_EXTENT, lookFraction, screenVerdict, subjectFrame, surfaceClear, type LookProbeFn, type LookResolved, type LookScreenPoint, type LookVec3, type LookVerdict } from './cameraLook3d'

/** How far over the subject's highest point a look from above hides the map (u): a body's head stays whole, the ceiling goes. NOT GAME DATA. */
export const LOOK_CUT_CLEARANCE = 0.2

/** cutHeight: the height (GAME z) a look from above hides the map over, for a subject's points; null without points. */
export function cutHeight(points: readonly LookVec3[]): number | null {
  return points.length > 0 ? Math.max(...points.map((p) => p[2])) + LOOK_CUT_CLEARANCE : null
}

export interface HandPose { position: LookVec3; target: LookVec3 }

/**
 * handVerdict: the measured half of the verdict for a hand-placed pose, drawn now: the subject on
 * screen and its sight. `reasons` stays empty here: the caller judges the pose with `followUp`, as
 * it does a found one.
 */
export function handVerdict(pose: HandPose, at: number, r: LookResolved, probe: LookProbeFn, project: (points: readonly LookVec3[]) => { points: LookScreenPoint[]; width: number; height: number; vfov: number; aspect: number }): LookVerdict {
  const shown = project(r.points)
  const screen = screenVerdict(shown.points, shown.width, shown.height)
  const minExtent = r.extent ?? LOOK_MIN_EXTENT
  const { position: c, target: t } = pose
  const fraction = lookFraction(shown.points, shown.width, shown.height, minExtent, Math.hypot(t[0] - c[0], t[1] - c[1], t[2] - c[2]), shown.vfov, shown.aspect)
  const blocked = surfaceClear(c, r.points, probe(c, t, r.points).blocked)
  const hit = blocked.find((b) => b !== null)
  return {
    ok: true,
    camera: { position: c, target: t },
    at,
    subject: { points: r.points, extent: subjectFrame(r.points, minExtent).extent },
    screen: { bbox: screen.bbox, fraction, inFrustum: screen.inFrustum },
    sight: { clear: hit == null, ...(hit == null ? {} : { blockedBy: hit }), open: blocked.filter((b) => b === null).length, of: blocked.length },
    tried: 1,
    reasons: [],
  }
}

/** The last view a look proved: the camera as drawn and the film's frame. */
export interface LookProof extends HandPose { frame: number }

/** Two poses this near (u) are the same view. */
const SAME_POSE_U = 0.02

/** unprovenWhy: why the free camera's view now is not the one the last look proved; null when it is. */
export function unprovenWhy(proof: LookProof | null, now: LookProof): string | null {
  if (!proof) return 'no look has proven this view'
  const off = (a: LookVec3, b: LookVec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > SAME_POSE_U
  if (off(proof.position, now.position) || off(proof.target, now.target)) return 'the camera has moved since the last look that held'
  if (proof.frame !== now.frame) return `the film has moved since the last look that held (frame ${proof.frame}, now ${now.frame})`
  return null
}
