// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * framePick.ts — WHERE THE PLAYERS ARE ON THE PICTURE, read on the page from what the draw thread sent
 * with its last drawn frame (`DrawnFrame`: the camera and each player's feet). The answer is of the
 * picture on screen, not of the film frame the page is at.
 */
import { BODY_CENTER, BODY_LENGTH, BODY_RADIUS } from '../body3d'
import type { DrawnFrame } from './protocol'

/** A player on the picture: the middle of the body and its half size, CSS px of the canvas; `depth` in world units. */
export interface PlayerOnPicture {
  xuid: string
  x: number
  y: number
  halfHeight: number
  depth: number
}

type Point = readonly [number, number, number]

/** The world point in the camera's own axes: right, up, and the distance in front. */
function toView(m: Float32Array, [x, y, z]: Point): Point {
  const dx = x - m[12]!, dy = y - m[13]!, dz = z - m[14]!
  return [
    dx * m[0]! + dy * m[1]! + dz * m[2]!,
    dx * m[4]! + dy * m[5]! + dz * m[6]!,
    -(dx * m[8]! + dy * m[9]! + dz * m[10]!),
  ]
}

/** playersOnPicture: every player in front of the camera, for a canvas `width` x `height` (perspective views). */
export function playersOnPicture(frame: Pick<DrawnFrame, 'camera' | 'feet' | 'players'>, width: number, height: number): PlayerOnPicture[] {
  const { camera, feet, players } = frame
  const sx = camera[16]!, sy = camera[21]!
  const out: PlayerOnPicture[] = []
  players.forEach((xuid, i) => {
    const [vx, vy, depth] = toView(camera, [feet[i * 3]!, feet[i * 3 + 1]! + BODY_CENTER, feet[i * 3 + 2]!])
    if (depth <= 0.05) return
    out.push({
      xuid,
      x: (1 + (vx * sx) / depth) * width / 2,
      y: (1 - (vy * sy) / depth) * height / 2,
      halfHeight: ((BODY_LENGTH / 2 + BODY_RADIUS) * sy / depth) * height / 2,
      depth,
    })
  })
  return out
}

/** The smallest half width a player is picked at (px): far away the body is a few pixels. */
const MIN_REACH_PX = 14

/** playerUnder: the nearest player whose body covers the point (CSS px of the canvas), null when none does. */
export function playerUnder(on: readonly PlayerOnPicture[], x: number, y: number): PlayerOnPicture | null {
  let best: PlayerOnPicture | null = null
  for (const p of on) {
    const halfWidth = Math.max(MIN_REACH_PX, (p.halfHeight * BODY_RADIUS) / (BODY_LENGTH / 2 + BODY_RADIUS))
    if (Math.abs(x - p.x) > halfWidth || Math.abs(y - p.y) > Math.max(MIN_REACH_PX, p.halfHeight)) continue
    if (!best || p.depth < best.depth) best = p
  }
  return best
}
