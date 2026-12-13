// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * srgb8.ts — the sRGB encode of linear light to 8 bits, as a 256-entry table. `c` holds c/255
 * (the value the split cover kept), and every painted pixel looks it up against the table rather
 * than through `** (1 / 2.4)` on both channels (0.15-0.2 ms a frame per 40 px strip, and the bar's
 * 940 x 80 cover on a rebuild). A value outside 0..1 clamps to its end, as the loop did.
 */
export const SRGB8 = Uint8ClampedArray.from({ length: 256 }, (_, i) => { const c = i / 255; return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)) })
export const srgb8 = (v: number): number => (v > 1 ? 255 : v < 0 ? 0 : SRGB8[(v * 255) | 0])
