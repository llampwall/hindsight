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
