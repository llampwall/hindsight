// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

/**
 * The game's pick among an animation action's variants (exe 0x140639c38, the Library's read), and
 * a fixed draw for a replayed shot.
 *
 * Each variant of an action's chain carries a weight (animation graph clip record +0x14, the
 * first-person index's `actions[].weight`, schema 23), stored as a running total (0.4 then 1;
 * 0.333, 0.667, 1). The game's rule, copied as it is:
 *
 *   if w[first] >= 1: play first
 *   total = sum of w over the whole chain
 *   pick  = rand01 * total          (rand01 = n / 65535, n an integer 0..65535)
 *   i = first; while next[i] exists and w[i] < pick: i = next[i]
 *   play i
 *
 * The code multiplies by the SUM of the running totals, so the last variant plays more often than
 * the tag seems to intend (0.4, 1: 29% and 71%). That is the game's behaviour, kept on purpose.
 *
 * The film does not record the game's draw (INFERRED), so a replayed shot draws `n` from its own
 * fixed identity (`shotDraw`): the same shot plays the same variant on every play, rewind and seek,
 * on the main thread and on the draw thread alike. No state is kept between frames.
 */

/** The game's draw is n / 65535 with n an integer 0..65535. */
export const VARIANT_DRAW_MAX = 65535

/**
 * pickVariant: the index (0 = the action's own clip, k = the k-th of its chain) the game plays for
 * the chain whose stored weights are `weights`, in chain order, at draw `n` (0..65535). A chain of
 * one or none plays its first.
 */
export function pickVariant(weights: ArrayLike<number>, n: number): number {
  if (weights.length <= 1) return 0
  if (weights[0] >= 1) return 0
  let total = 0
  for (let i = 0; i < weights.length; i++) total += weights[i]
  const pick = (n / VARIANT_DRAW_MAX) * total
  let i = 0
  while (i + 1 < weights.length && weights[i] < pick) i++
  return i
}

/** A fixed salt so the fire draw does not line up with other hashes of the same frame. */
const SHOT_DRAW_SALT = 0x5f1ec1a9

/** mix32: an integer avalanche hash (the lowbias32 finalizer), unsigned 32-bit. */
function mix32(x: number): number {
  x = (x ^ (x >>> 16)) >>> 0
  x = Math.imul(x, 0x7feb352d) >>> 0
  x = (x ^ (x >>> 15)) >>> 0
  x = Math.imul(x, 0x846ca68b) >>> 0
  x = (x ^ (x >>> 16)) >>> 0
  return x
}

/**
 * shotDraw: the draw `n` (0..65535) for the shot fired at film frame `frame`, the one thing about a
 * shot that never changes between plays. The frame is taken to a thousandth (shot frames may be
 * fractional on a full-rate film) and run through a seeded integer hash.
 */
export function shotDraw(frame: number): number {
  const id = Math.round(frame * 1000) | 0
  return mix32((id ^ SHOT_DRAW_SALT) >>> 0) >>> 16
}
