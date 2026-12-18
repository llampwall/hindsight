// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapCullLoop3d.ts — THE CAMERA RULES SHARED BY THE MAP CULL (docs/design/hidden-map-culling.md, 2a;
 * the query rules of section 3).
 *
 * Rounds 2 and 3 set the batches' visible flags from GPU occlusion queries; both failed on the app
 * (fill cost) and were removed (2026-12-17). The depth pyramid test (`mapCullPyramid3d`) is the flags'
 * only source now. What it keeps from the loop is here, pure:
 *
 * - A camera cut (travel above CUT_DISTANCE or a turn above CUT_TURN_DEGREES in a frame: a respawn, a
 *   teleport, a seek, a follow switch) draws everything that frame and starts every unit over.
 * - Travel above FAST_TRAVEL in a frame draws everything (no test).
 * - Boxes are inflated by INFLATE_FLOOR plus the camera's travel this frame times the measured latency
 *   (frames from test to answer).
 */
import type * as THREE from 'three'

/** Camera travel in one frame (m) that is a cut. */
export const CUT_DISTANCE = 2
/** Camera turn in one frame (degrees) that is a cut. */
export const CUT_TURN_DEGREES = 30
/** Camera travel in one frame (m) above which everything draws (no test). */
export const FAST_TRAVEL = 1
/** The boxes' inflation floor (m): the measured conservative margin (0.25 m saved as much as exact). */
export const INFLATE_FLOOR = 0.25
const CUT_TURN_COS = Math.cos((CUT_TURN_DEGREES * Math.PI) / 180)

/** The camera's move in one frame: travel (m), and whether it is a cut or a fast glide. */
export function cameraMove(prevPos: THREE.Vector3, prevDir: THREE.Vector3, pos: THREE.Vector3, dir: THREE.Vector3): { travel: number; cut: boolean; fast: boolean } {
  const travel = prevPos.distanceTo(pos)
  const cos = prevDir.dot(dir)
  const cut = travel > CUT_DISTANCE || cos < CUT_TURN_COS
  return { travel, cut, fast: !cut && travel > FAST_TRAVEL }
}

/** inflation: the boxes' margin (m) for this frame's travel and the measured latency (frames). */
export function inflation(travel: number, latencyFrames: number): number {
  return INFLATE_FLOOR + travel * Math.max(1, latencyFrames)
}
