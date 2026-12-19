// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * srgb8.ts — the sRGB encode of linear light to 8 bits. Exact on any linear input: a 256-entry
 * table indexed by the linear value would floor it to 1/255 steps first and band the darks (a
 * linear 1/255 step is about 13 sRGB levels at the bottom). The paint keeps its rasters while
 * their inputs hold (shieldScreenPaint.ts), so the encode runs only on a repaint. A value outside
 * 0..1 clamps to its end.
 */
export const srgb8 = (v: number): number => {
  const c = v > 1 ? 1 : v < 0 ? 0 : v
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055))
}

/**
 * The linear value where `srgb8` first answers each level: `SRGB8_FROM[k]` is the smallest double
 * c with `srgb8(c) >= k` (k 1..255; entry 0 is -Infinity), found by bisecting `srgb8` itself down to
 * adjacent doubles, so the table holds the function's own steps and nothing rounded.
 */
const SRGB8_FROM = (() => {
  const t = new Float64Array(256)
  t[0] = -Infinity
  for (let k = 1; k < 256; k++) {
    let lo = 0, hi = 1
    for (;;) {
      const mid = (lo + hi) / 2
      if (mid === lo || mid === hi) break
      if (srgb8(mid) >= k) hi = mid
      else lo = mid
    }
    t[k] = hi
  }
  return t
})()

/**
 * srgb8Steps: `srgb8` without the power: the count of levels whose first linear value is at or
 * below the input (an unrolled binary search of `SRGB8_FROM`, 8 comparisons). The same answer as
 * `srgb8` for every input, NaN included (-0 answers 0 where `srgb8` answers -0: the same byte), because `srgb8` never steps down as its input grows
 * (`srgb8.test.ts` checks both against each other). FRAME-RATE.md Round 2: the pow in `srgb8` was
 * 8.8% of the main thread during a shield recharge.
 */
export const srgb8Steps = (v: number): number => {
  if (v !== v) return NaN
  const c = v > 1 ? 1 : v < 0 ? 0 : v
  const t = SRGB8_FROM
  let i = 0
  if (t[i + 128] <= c) i += 128
  if (t[i + 64] <= c) i += 64
  if (t[i + 32] <= c) i += 32
  if (t[i + 16] <= c) i += 16
  if (t[i + 8] <= c) i += 8
  if (t[i + 4] <= c) i += 4
  if (t[i + 2] <= c) i += 2
  if (t[i + 1] <= c) i += 1
  return i
}
