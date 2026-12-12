// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * corpseLife3d.ts — HOW LONG A BODY STAYS: from the start of its fall until the victim's next life
 * starts (the game's death camera orbits the corpse until the respawn), never shorter than the
 * death's cross. Shared by the deaths layer (`deaths3d`, what it draws) and the ragdoll bakery
 * (`ragdollBakery3d`, what it bakes first), which must agree.
 */
import type { Death3d } from './deaths3d'

/**
 * bodyShown: is death `d`'s body drawn at `frame`? From the start of its fall until the victim's
 * next life starts (`respawn`; with none, to the film's end), and never shorter than the cross
 * (`hold` frames after the death), so a script's longer hold keeps it as before. One body per
 * player at most past the cross: a player's body goes when they respawn. A pure function of the frame.
 */
export function bodyShown(d: Pick<Death3d, 'frame' | 'body'>, frame: number, hold: number): boolean {
  const body = d.body
  if (!body || body.start > frame || frame < d.frame) return false
  if (frame - d.frame <= hold) return true
  return body.respawn === null || frame < body.respawn
}
