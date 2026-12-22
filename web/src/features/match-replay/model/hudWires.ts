// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudWires.ts — the visor's "hud wires", the thin blue lines along the top of the HUD (above the
 * shield bar) and along its bottom, from the game's screen: `cusc 7f222033` (the shield holder
 * 1a714eb8's subscreen #4a8fbfac), over template da5b721e (Library docs/research/hud-wires.md).
 *
 * CONFIRMED (the data, `libtool cui 7f222033`, `libtool rtgo`):
 * - Two groups: the top #a45f24bd (v-align 0, margin_top -276) and the bottom #11a7c534 (v-align 1,
 *   height 350, margin_bottom -80). Each holds four stacks across (height 512, h-align 0.5): the main
 *   one (#2f82cb3e opacity 0.7 / #e269fc6a 0.4) and three ghosts (tint blend mode 1 at 0.2; opacity
 *   0.15, 0.1, 0.015 top; 0.09, 0.03, 0.015 bottom). Each stack is a pair of 2048 x 512 two-tone
 *   quads, additive (blend 41), Cur 0.5, the second with `prop_bitmap_flipx` 1. The root #2a8cc1bc
 *   is tinted hud_wires (cure b1241e79). Top: bitmap 11a040bc, mesh rtgo 3b3aa610; bottom: bitmap
 *   707fe9a9, mesh rtgo 35ced0e7. The meshes' positions lie in a unit square centered on the origin.
 * - The layout, tint and opacity chains and the two-tone program are `shieldScreen.ts`'s (its walk,
 *   `screenLightQuads`), the program the one `shieldLightGpu`/`slotBackdrop` run (shbc 631fd86e).
 *
 * INFERRED (Library hud-wires.md, named there):
 * - A mesh vertex maps onto its quad as quad_x = (x + 0.5) w, quad_y = (0.5 - y) h (the corner pins'
 *   uv0 equal those), sampled at the mesh's own uv0 (never a planar projection).
 * - `prop_bitmap_flipx` on a custom-geometry quad mirrors the geometry within its box (the right-hand
 *   wires mirror the left ones), uv0 kept.
 * - The main stacks' own tint (the hud_wires resource, tint blend mode unset = multiply) multiplies the
 *   root's hud_wires, by the chain's rule.
 * Not drawn: `prop_offset_z` (the ghosts' 90 and 180 under the groups' scale_z 0.5; no CUI depth
 * projection here), so the ghosts lie on their main stacks; the boot wipe, the zoom push and the
 * glitch loop (TODO.md).
 */
import type { ShieldLightQuad, TwoToneProgram } from './shieldScreen'
import type { BitmapPixels } from './slotBackdrop'

/** The wires screen. */
export const HUD_WIRES_SCREEN = '7f222033'
/**
 * The two groups, top then bottom, by element id (a game update can rename an element and keep its
 * id): screen 7f222033's template da5b721e, elements #a45f24bd and #11a7c534 (`libtool cui 7f222033`).
 */
export const HUD_WIRES_GROUPS = ['da5b721e:4ad21d789fae4518', 'da5b721e:4405571d8519cd61'] as const
/**
 * The HUD canvas region the wires' quads cover (units): the pairs span x -128..3968 (2 x 2048 centered),
 * the top stacks start at y -276 and the bottom ones end at 1890 + 512.
 */
export const HUD_WIRES_REGION = { x: -128, y: -276, w: 4096, h: 2402 + 276 } as const
/** The served meshes' file in the HUD set (`internal/weaponicons/hud_wires.go`). */
export const HUD_WIRES_URL = '/static/weapons-assets/halo_infinite/hud/hud-wires.json'

/** One served mesh: positions x, y, z per vertex (unit square on the origin, y up), uv0, a triangle list. */
export interface HudWireMesh { positions: number[]; uvs: number[]; indices: number[] }

/** parseHudWires: the served file's meshes by rtgo id, null when malformed. */
export function parseHudWires(raw: unknown): Record<string, HudWireMesh> | null {
  const meshes = (raw as { meshes?: Record<string, HudWireMesh> } | null)?.meshes
  if (!meshes || typeof meshes !== 'object') return null
  for (const m of Object.values(meshes)) {
    if (!Array.isArray(m.positions) || !Array.isArray(m.uvs) || !Array.isArray(m.indices)) return null
    if (m.positions.length / 3 !== m.uvs.length / 2) return null
  }
  return meshes
}

/**
 * wireVertex: mesh vertex `i` on the HUD canvas (units, y down) for `quad` (its box `w` x `h` through
 * its matrix `m`): quad_x = (x + 0.5) w, quad_y = (0.5 - y) h, mirrored within the box when flipped.
 */
export function wireVertex(mesh: HudWireMesh, i: number, quad: Pick<ShieldLightQuad, 'm' | 'w' | 'h' | 'flipX' | 'flipY'>): [number, number] {
  let lx = (mesh.positions[3 * i] + 0.5) * quad.w
  let ly = (0.5 - mesh.positions[3 * i + 1]) * quad.h
  if (quad.flipX) lx = quad.w - lx
  if (quad.flipY) ly = quad.h - ly
  const m = quad.m
  return [m[0] * lx + m[2] * ly + m[4], m[1] * lx + m[3] * ly + m[5]]
}

const clamp01 = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v)
function smoothRatio(num: number, den: number): number {
  if (den <= 0) return num > 0 ? 1 : 0
  const t = clamp01(num / den)
  return t * t * (3 - 2 * t)
}

/**
 * twoToneLight: the two-tone program at one texel (R, B, A of the bitmap, 0..1) for an additive quad:
 * its linear light, saturated per channel (shbc 631fd86e: mask, c, color = Right + c (Left - Right),
 * a = mask A color.a op, rgb = mask R color.rgb a), written to `out`; returns false when nothing adds.
 */
export function twoToneLight(tt: TwoToneProgram, opacity: number, R: number, B: number, A: number, out: number[]): boolean {
  // CONFIRMED (Library hud-wires.md "How the game draws a custom-geometry quad", pixel 631fd86e):
  // m = min(1 - hi, lo); w = sat(0.999 s(...)); CurMeter clamped to [min, max]; an edge of 0 is a step
  // whose 0/0 at the band edge is NaN, which sat makes 0 (smoothRatio's num > 0 test).
  const lo = smoothRatio(tt.max + tt.maxEdge - B, 2 * tt.maxEdge)
  const hi = smoothRatio(tt.min + tt.minEdge - B, 2 * tt.minEdge)
  const mask = Math.min(1 - hi, lo)
  if (mask <= 0) return false
  const cur = Math.min(tt.max, Math.max(tt.min, tt.cur))
  const c = clamp01(0.999 * smoothRatio(cur + tt.edge - B, 2 * tt.edge))
  const a = mask * A * (tt.right[3] + c * (tt.left[3] - tt.right[3])) * opacity
  if (a <= 0) return false
  const k = mask * R * a
  for (let i = 0; i < 3; i++) out[i] = clamp01(k * (tt.right[i] + c * (tt.left[i] - tt.right[i])))
  return true
}

/** sampleRBA: R, B, A (0..1) of `p` at uv (u right, v down), bilinear, clamped. */
function sampleRBA(p: BitmapPixels, u: number, v: number, out: number[]): void {
  const fx = Math.min(p.w - 1, Math.max(0, u * p.w - 0.5)), fy = Math.min(p.h - 1, Math.max(0, v * p.h - 0.5))
  const x0 = Math.floor(fx), y0 = Math.floor(fy)
  const x1 = Math.min(p.w - 1, x0 + 1), y1 = Math.min(p.h - 1, y0 + 1)
  const ax = fx - x0, ay = fy - y0
  for (let k = 0; k < 3; k++) {
    const ch = k === 0 ? 0 : k === 1 ? 2 : 3
    const v00 = p.data[(y0 * p.w + x0) * 4 + ch], v10 = p.data[(y0 * p.w + x1) * 4 + ch]
    const v01 = p.data[(y1 * p.w + x0) * 4 + ch], v11 = p.data[(y1 * p.w + x1) * 4 + ch]
    out[k] = ((v00 * (1 - ax) + v10 * ax) * (1 - ay) + (v01 * (1 - ax) + v11 * ax) * ay) / 255
  }
}

/**
 * rasterizeWires: every wire quad's mesh drawn into `light` (linear RGB, `w` x `h` pixels, row major,
 * added to), the HUD canvas from (`ox`, `oy`) scaled by `k` pixels per unit. Each pixel center inside a triangle takes
 * the triangle's interpolated uv0, the bitmap there and the quad's two-tone program. A quad without
 * a mesh, a program or its bitmap's pixels is skipped. Returns how many triangles were drawn.
 */
export function rasterizeWires(quads: readonly ShieldLightQuad[], meshes: Record<string, HudWireMesh>, pixels: (bitmap: string) => BitmapPixels | null, light: Float32Array, w: number, h: number, k: number, ox = 0, oy = 0): number {
  const s = [0, 0, 0], add = [0, 0, 0]
  let drawn = 0
  for (const q of quads) {
    const mesh = q.geo ? meshes[q.geo] : undefined
    const px = pixels(q.bitmap)
    if (!mesh || !px || !q.twoTone) continue
    const n = mesh.positions.length / 3
    const xy = new Float64Array(2 * n)
    for (let i = 0; i < n; i++) { const [x, y] = wireVertex(mesh, i, q); xy[2 * i] = (x - ox) * k; xy[2 * i + 1] = (y - oy) * k }
    for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
      const i0 = mesh.indices[t], i1 = mesh.indices[t + 1], i2 = mesh.indices[t + 2]
      const x0 = xy[2 * i0], y0 = xy[2 * i0 + 1], x1 = xy[2 * i1], y1 = xy[2 * i1 + 1], x2 = xy[2 * i2], y2 = xy[2 * i2 + 1]
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
      if (area === 0) continue
      drawn++
      const xs = Math.max(0, Math.floor(Math.min(x0, x1, x2))), xe = Math.min(w - 1, Math.ceil(Math.max(x0, x1, x2)))
      const ys = Math.max(0, Math.floor(Math.min(y0, y1, y2))), ye = Math.min(h - 1, Math.ceil(Math.max(y0, y1, y2)))
      for (let py = ys; py <= ye; py++) {
        const cy = py + 0.5
        for (let pxl = xs; pxl <= xe; pxl++) {
          const cx = pxl + 0.5
          const b0 = ((x1 - cx) * (y2 - cy) - (x2 - cx) * (y1 - cy)) / area
          const b1 = ((x2 - cx) * (y0 - cy) - (x0 - cx) * (y2 - cy)) / area
          const b2 = 1 - b0 - b1
          if (b0 < 0 || b1 < 0 || b2 < 0) continue
          const u = b0 * mesh.uvs[2 * i0] + b1 * mesh.uvs[2 * i1] + b2 * mesh.uvs[2 * i2]
          const v = b0 * mesh.uvs[2 * i0 + 1] + b1 * mesh.uvs[2 * i1 + 1] + b2 * mesh.uvs[2 * i2 + 1]
          sampleRBA(px, u, v, s)
          if (!twoToneLight(q.twoTone, q.opacity, s[0], s[1], s[2], add)) continue
          const o = (py * w + pxl) * 3
          light[o] += add[0]; light[o + 1] += add[1]; light[o + 2] += add[2]
        }
      }
    }
  }
  return drawn
}
