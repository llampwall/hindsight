// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * openSimplex2d.ts — 2D OpenSimplex noise, Kurt Spencer's (KdotJPG) original 2014 algorithm
 * (OpenSimplexNoise.java, public domain), not OpenSimplex2. Halo Infinite's camera rotation noise
 * (`Cage_TransformOSN*`) uses this one (the Library, static reads of the exe): the stretch and
 * squish constants, the 1/47 normalization, the 8-vector gradient table and the seeded permutation
 * built with the 64-bit LCG are the reference's. Pure: no state beyond the permutation.
 */

const STRETCH_2D = (1 / Math.sqrt(2 + 1) - 1) / 2
const SQUISH_2D = (Math.sqrt(2 + 1) - 1) / 2
const NORM_2D = 47

/** The reference's 2D gradients, read in pairs at an even index (`& 0x0E`). */
const GRADIENTS_2D = [5, 2, 2, 5, -5, 2, -2, 5, 5, -2, 2, -5, -5, -2, -2, -5]

const LCG_MUL = 6364136223846793005n
const LCG_ADD = 1442695040888963407n

/** The reference's seeded permutation of 0..255 (Java `long` arithmetic, wrapped to 64 bits). */
function permutationOf(seed: number | bigint): Uint8Array {
  const perm = new Uint8Array(256)
  const source = new Uint8Array(256)
  for (let i = 0; i < 256; i++) source[i] = i
  let s = BigInt.asIntN(64, BigInt(seed))
  const step = () => {
    s = BigInt.asIntN(64, s * LCG_MUL + LCG_ADD)
  }
  step()
  step()
  step()
  for (let i = 255; i >= 0; i--) {
    step()
    // Java: (int)((seed + 31) % (i + 1)), a truncated remainder, then lifted when negative.
    let r = Number(BigInt.asIntN(64, s + 31n) % BigInt(i + 1))
    if (r < 0) r += i + 1
    perm[i] = source[r]
    source[r] = source[i]
  }
  return perm
}

/** One 2D OpenSimplex field: `noise2(x, y)` in about [-1, 1], deterministic for its seed. */
export interface OpenSimplex2d {
  noise2(x: number, y: number): number
}

/** openSimplex2d: the reference's 2D eval for `seed` (any integer; Java's default is 0). */
export function openSimplex2d(seed: number | bigint = 0): OpenSimplex2d {
  const perm = permutationOf(seed)
  const extrapolate = (xsb: number, ysb: number, dx: number, dy: number): number => {
    const index = perm[(perm[xsb & 0xff] + ysb) & 0xff] & 0x0e
    return GRADIENTS_2D[index] * dx + GRADIENTS_2D[index + 1] * dy
  }
  const noise2 = (x: number, y: number): number => {
    // Place input coordinates onto the grid.
    const stretchOffset = (x + y) * STRETCH_2D
    const xs = x + stretchOffset
    const ys = y + stretchOffset
    // The rhombus super-cell origin, in grid and in real coordinates.
    let xsb = Math.floor(xs)
    let ysb = Math.floor(ys)
    const squishOffset = (xsb + ysb) * SQUISH_2D
    const xb = xsb + squishOffset
    const yb = ysb + squishOffset
    const xins = xs - xsb
    const yins = ys - ysb
    const inSum = xins + yins
    let dx0 = x - xb
    let dy0 = y - yb
    let dxExt: number
    let dyExt: number
    let xsvExt: number
    let ysvExt: number
    let value = 0

    // Contribution (1, 0).
    const dx1 = dx0 - 1 - SQUISH_2D
    const dy1 = dy0 - 0 - SQUISH_2D
    let attn1 = 2 - dx1 * dx1 - dy1 * dy1
    if (attn1 > 0) {
      attn1 *= attn1
      value += attn1 * attn1 * extrapolate(xsb + 1, ysb + 0, dx1, dy1)
    }
    // Contribution (0, 1).
    const dx2 = dx0 - 0 - SQUISH_2D
    const dy2 = dy0 - 1 - SQUISH_2D
    let attn2 = 2 - dx2 * dx2 - dy2 * dy2
    if (attn2 > 0) {
      attn2 *= attn2
      value += attn2 * attn2 * extrapolate(xsb + 0, ysb + 1, dx2, dy2)
    }

    if (inSum <= 1) {
      // Inside the triangle at (0, 0).
      const zins = 1 - inSum
      if (zins > xins || zins > yins) {
        if (xins > yins) {
          xsvExt = xsb + 1
          ysvExt = ysb - 1
          dxExt = dx0 - 1
          dyExt = dy0 + 1
        } else {
          xsvExt = xsb - 1
          ysvExt = ysb + 1
          dxExt = dx0 + 1
          dyExt = dy0 - 1
        }
      } else {
        xsvExt = xsb + 1
        ysvExt = ysb + 1
        dxExt = dx0 - 1 - 2 * SQUISH_2D
        dyExt = dy0 - 1 - 2 * SQUISH_2D
      }
    } else {
      // Inside the triangle at (1, 1).
      const zins = 2 - inSum
      if (zins < xins || zins < yins) {
        if (xins > yins) {
          xsvExt = xsb + 2
          ysvExt = ysb + 0
          dxExt = dx0 - 2 - 2 * SQUISH_2D
          dyExt = dy0 + 0 - 2 * SQUISH_2D
        } else {
          xsvExt = xsb + 0
          ysvExt = ysb + 2
          dxExt = dx0 + 0 - 2 * SQUISH_2D
          dyExt = dy0 - 2 - 2 * SQUISH_2D
        }
      } else {
        dxExt = dx0
        dyExt = dy0
        xsvExt = xsb
        ysvExt = ysb
      }
      xsb += 1
      ysb += 1
      dx0 = dx0 - 1 - 2 * SQUISH_2D
      dy0 = dy0 - 1 - 2 * SQUISH_2D
    }

    // Contribution (0, 0) or (1, 1).
    let attn0 = 2 - dx0 * dx0 - dy0 * dy0
    if (attn0 > 0) {
      attn0 *= attn0
      value += attn0 * attn0 * extrapolate(xsb, ysb, dx0, dy0)
    }
    // The extra vertex.
    let attnExt = 2 - dxExt * dxExt - dyExt * dyExt
    if (attnExt > 0) {
      attnExt *= attnExt
      value += attnExt * attnExt * extrapolate(xsvExt, ysvExt, dxExt, dyExt)
    }
    return value / NORM_2D
  }
  return { noise2 }
}
