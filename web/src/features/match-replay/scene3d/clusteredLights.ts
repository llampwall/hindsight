// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** World-space lamp grid, independent of the camera. */
import * as THREE from 'three'
import { FORGE_STATIC_SHADOW_RESOLUTION, shadowLampOrder, shadowNearFar, usesDynamicShadowFade, type LampShadowTile } from './lampShadows3d'
import type { GoboPixels, PlacedLight } from './placedLights'

// Bound of the shader loop: a more crowded cell keeps only its strongest lamps at its center.
export const MAX_CELL_LAMPS = 32
export const LAMP_CELL_SIZE = 2
/**
 * Texels per lamp record: position + range, color + cos outer, direction + cos inner, near +
 * far start + gobo offset, the light's own up axis + a flag (the gobo's roll; w 0: none), its
 * static shadow tile: first texel (0: none), side, the shadow camera's near and far (lampShadows3d),
 * and the record's terms: camera fade start and end (end 0: none), minRoughness, and the diffuse
 * + 2 x specular scalars.
 */
export const LAMP_RECORD_TEXELS = 7
/**
 * THE GAME'S PER-LIGHT ATTENUATION (CONFIRMED, the deferred light passes' DXC listings, Library
 * SOLVED.md "How the engine lights with one"; spot pass 78ba01f6 L1556-L1605):
 *   d = |light - P| in game units; begin = sat(d x beginScale + beginOffset);
 *   c = clamp(d, farStart, farEnd); far = 1 / c^2 - (c x farScale + farOffset);
 *   spot = sat(dot(L, axis) x cosineCutoffScale + cosineCutoffOffset);
 *   atten = spot^2 x begin^3 x far, the light skipped where atten <= 0.
 * The scene is in game units (1 u = 3.048 m, `replayScene3d`) and so are the lamp records, so d
 * here is the game's d and the inverse square needs no 3.048^2. The CPU fill of the near and far
 * pairs is traced (CONFIRMED, Library SOLVED.md "Near window", 2026-12-01: the runtime light
 * 0x1404b3134 and the record builder 0x1405b24a4): beginScale = 1 / max(nearEnd - nearStart,
 * 0.0001), beginOffset = -nearStart x beginScale; farStart, farEnd as given (start clamped to the
 * end), farScale = 1 / (end^2 x max(end - start, 0.0001)), farOffset = 0.0001 / end^2 - farScale x
 * start. nearStart is the record's +0x44, nearEnd its +0xE8, farStart its +0xBC, farEnd (`range`)
 * its +0x40, each times the instance's scale (1 for a placed light, INFERRED). The cone pair is the
 * game's (CONFIRMED, Library forge-light-bag.md "The light record, field by field"): scale 1 /
 * (cos(inner/2) - cos(outer/2)), offset -cos(outer/2) x scale, full angles from the tag.
 */
// In game units, three.js divides diffuse by pi and the game's pass has no pi, so game energy
// becomes pi x energy (no 3.048^2: distances are not in meters).
export const LAMP_SCALE = Math.PI

/** The near window, begin^3, begin = sat((d - start) / max(end - start, 0.0001)) (the exe's fill). */
export function nearWindow(distance: number, near: readonly [number, number]): number {
  const [start, end] = near
  if (start <= 0 && end <= 0) return 1
  const t = THREE.MathUtils.clamp((distance - start) / Math.max(end - start, 1e-4), 0, 1)
  return t * t * t
}

/**
 * The far falloff, the game's (CONFIRMED form and fill): c = clamp(d, start, end), far = 1 / c^2 -
 * (c x scale + offset) with scale = 1 / (end^2 x max(end - start, 0.0001)), offset = 0.0001 / end^2
 * - scale x start; 0 where it falls to 0 or below (the pass skips the light). Flat at 1 / start^2
 * inside `start`. The guard c^2 >= 0.01 (start 0, a surface on the lamp) is the viewer's.
 * Mirrored in `LAMP_APPLY` (`lampFar`).
 *
 * 0 at and past `range`, the light's bounding sphere (the volume `intersects` lists it by). For
 * F0 < F1 the formula is already 0 there (-0.0001 / F1^2 at c = F1), so this changes nothing. For
 * F0 = F1 (the fill caps F0 at F1 and floors the span at 0.0001, Library forge-light-bag.md
 * `0x1422d38d0`) the clamp holds c at F1 and the formula stays (1 - 0.0001) / F1^2 at every
 * distance: such a light is bounded only by its cull volume, which the game tests per froxel and
 * the lamp grid per cell (2 m or coarser). Without this test every surface in the cells around it
 * took the full 1 / F1^2 (Serenity's light cube, objects 4655-4659: Brightness 1000, .19 = .20 =
 * 0.2, a glowing square of the cells it touches).
 */
export function lampFalloff(distance: number, range: number, farStart = 0): number {
  if (!(distance < range)) return 0
  const start = Math.min(Math.max(farStart, 0), range)
  const c = THREE.MathUtils.clamp(distance, start, range)
  const end2 = range * range
  const scale = 1 / (end2 * Math.max(range - start, 1e-4))
  const far = 1 / Math.max(c * c, 0.01) - (c * scale + (1e-4 / end2 - scale * start))
  return far > 0 ? far : 0
}

/**
 * The spot cone, sat(linear in cos)^2 as the game's pass squares it (CONFIRMED form, 78ba01f6
 * L1595-L1604): 0 at the outer half-angle's cosine, 1 at the inner's (CONFIRMED, the record builder
 * 0x1405b24a4). Mirrored in `LAMP_APPLY`; three's smoothstep (`getSpotAttenuation`) gave more light
 * inside the cone.
 */
export function spotCone(cosAngle: number, cosOuter: number, cosInner: number): number {
  const t = THREE.MathUtils.clamp((cosAngle - cosOuter) / Math.max(cosInner - cosOuter, 1e-6), 0, 1)
  return t * t
}

/**
 * The game's local-light specular lobe for one color channel, the CPU mirror of
 * `lampSpecularGame` in `LAMP_APPLY` (CONFIRMED, forward pass f4a173c7, pixel listing
 * L2356-L2590): F x a^2 x N.L / ((N.H^2 (a^2 - 1) + 1)^2 x (N.L (1 - k) + k)(N.V (1 - k) + k)) with
 * a = r^2, k = (r + 1)^2 / 4, F = F0 + (max(1 - r, F0) - F0)(1 - L.H)^5, times the light's game
 * energy x color x attenuation. No pi and no 4: at normal incidence it is four times three.js's GGX
 * (`RE_Direct`) at the same diffuse.
 */
export function lampSpecularLobe(noL: number, noV: number, noH: number, loH: number, roughness: number, f0: number): number {
  const a2 = roughness ** 4
  const d = noH * noH * (a2 - 1) + 1
  const k = (roughness + 1) ** 2 / 4
  const vis = (noL * (1 - k) + k) * (noV * (1 - k) + k)
  const fresnel = f0 + (Math.max(1 - roughness, f0) - f0) * (1 - loH) ** 5
  return fresnel * a2 * noL / Math.max(d * d * vis, 1e-10)
}

/**
 * gameF0: the pass's F0 remapped by roughness before its Fresnel, one channel, the CPU mirror of
 * `gameF0` in `GAME_LOBE_HEAD` (CONFIRMED, f4a173c7 sun L3414-L3447, lights L2462-L2494):
 * m = min(F0, 1 - r), F0r = m + (F0 - m)(1 - r), then mix(F0r, F0, metal).
 */
export function gameF0(f0: number, roughness: number, metal: number): number {
  const g = 1 - roughness
  const m = Math.min(f0, g)
  const rough = m + (f0 - m) * g
  return rough + (f0 - rough) * metal
}

/**
 * The cone's outer and inner cosines, cos(outer/2) and cos(inner/2), from the record's full angles
 * in degrees (the record builder 0x1405b24a4's cosf of the half angles). No clamp of the outer
 * half-angle: the game has none (onyx clamped it at 90 degrees until fix/placed-lights). The inner
 * angle is capped at the outer as the fill caps a native light's (0x1404b3645).
 */
export function coneCosines(cone: readonly [number, number]): [number, number] {
  const outer = THREE.MathUtils.degToRad(Math.max(cone[1], 0) / 2)
  const inner = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(cone[0], 0, Math.max(cone[1], 0)) / 2)
  return [Math.cos(outer), Math.cos(inner)]
}

/**
 * cameraFadeFactor: what the light update 0x1404a9b48 leaves of a light's color at camera-to-light
 * distance `d` (CONFIRMED arithmetic; the distance being to the camera is INFERRED): 1 before the
 * fade's start, linear to 0 at its end, 0 past it (the light skipped). No fade: 1. Mirrored in
 * `LAMP_APPLY`.
 */
export function cameraFadeFactor(lamp: Pick<PlacedLight, 'cameraFade'>, d: number): number {
  const fade = lamp.cameraFade
  if (!fade || !(fade[1] > 0)) return 1
  if (d >= fade[1]) return 0
  return 1 - THREE.MathUtils.clamp((d - fade[0]) / Math.max(fade[1] - fade[0], 1e-4), 0, 1)
}

/**
 * lampAttenuation: what multiplies a lamp's color x energy x N.L at a point, the CPU mirror of
 * `LAMP_APPLY` (spot^2 x begin^3 x far). `toPoint` runs from the lamp to the point, game units.
 */
export function lampAttenuation(lamp: PlacedLight, toPoint: THREE.Vector3): number {
  const distance = toPoint.length()
  let atten = lampFalloff(distance, lamp.range, lamp.farStart ?? 0) * nearWindow(distance, lamp.near ?? [0, 0])
  if (lamp.kind === 'spot') {
    const [cosOuter, cosInner] = coneCosines(lamp.cone)
    atten *= spotCone(distance > 0 ? toPoint.dot(lamp.direction) / distance : 1, cosOuter, cosInner)
  }
  return atten
}
export interface LampGrid {
  min: THREE.Vector3
  size: number
  dims: THREE.Vector3
  cells: number[][]
  indices: number[]
  overflow: number
  maxBeforeCap: number
}

function strength(lamp: PlacedLight, center: THREE.Vector3): number {
  return lamp.energy * Math.max(lamp.color.r, lamp.color.g, lamp.color.b) * lampAttenuation(lamp, center.clone().sub(lamp.position))
}

/**
 * intersects: the cell (corner `min`, side `size`) touches the lamp's bounding volume, its range
 * sphere and, for a Forge light with its OBB on, its box (`lamp.box`). The game builds a lit
 * light's bounding volume from the box instead of the sphere when "Enable light OBB" is set (the
 * per-frame update 0x1404aa25a) and its GPU light record carries no box, so the box acts where
 * lights are listed by region (INFERRED: the cluster cull): a cell outside it lists no light.
 */
export function intersects(lamp: PlacedLight, min: THREE.Vector3, size: number): boolean {
  let distance = 0
  for (const axis of ['x', 'y', 'z'] as const) {
    const d = Math.max(min[axis] - lamp.position[axis], 0, lamp.position[axis] - min[axis] - size)
    distance += d * d
  }
  if (distance > lamp.range * lamp.range) return false
  const box = lamp.box
  if (!box) return true
  for (const axis of ['x', 'y', 'z'] as const) {
    if (min[axis] > box.max[axis] || min[axis] + size < box.min[axis]) return false
  }
  return true
}

/**
 * dark: a lamp whose color x energy is 0 in every channel (switched off, energy 0). `LAMP_APPLY`
 * multiplies its whole contribution by that color, so listing it in no cell draws the same.
 */
export function dark(lamp: PlacedLight): boolean {
  return lamp.energy === 0 || (lamp.color.r === 0 && lamp.color.g === 0 && lamp.color.b === 0)
}

// Margin on the cone and near tests (game units): a cell this close to the boundary stays listed,
// so float rounding in the shader can never light a pixel of a cell the list left out.
const CULL_MARGIN = 1e-3

/**
 * reaches: the cell (corner `min`, side `size`) can hold a point the lamp lights, a superset test
 * of `LAMP_APPLY`'s nonzero contribution. On top of `intersects` (range sphere, OBB):
 * - spot cone: spotCone is 0 at or beyond the outer half-angle, so a cell whose bounding sphere
 *   lies wholly outside the outer cone gets nothing. The sphere-to-cone distance
 *   cos(t) |V x a| - sin(t) (V . a) is the distance to the cone's side line, never more than the
 *   distance to the cone itself, so the test never drops a cell the cone touches.
 * - near window: begin is 0 where d <= near start, so a cell whose farthest corner is still inside
 *   the start gets nothing (only when the shader's near branch is active: start or end > 0).
 */
export function reaches(lamp: PlacedLight, min: THREE.Vector3, size: number): boolean {
  if (!intersects(lamp, min, size)) return false
  const half = size / 2
  const vx = min.x + half - lamp.position.x
  const vy = min.y + half - lamp.position.y
  const vz = min.z + half - lamp.position.z
  const near = lamp.near ?? [0, 0]
  if (near[0] > 0 || near[1] > 0) {
    // The farthest corner from the lamp.
    const fx = Math.abs(vx) + half, fy = Math.abs(vy) + half, fz = Math.abs(vz) + half
    if (Math.sqrt(fx * fx + fy * fy + fz * fz) < near[0] - CULL_MARGIN) return false
  }
  if (lamp.kind === 'spot') {
    const axisLength = lamp.direction.length()
    if (axisLength > 0) {
      const radius = half * Math.sqrt(3)
      const [cosOuter] = coneCosines(lamp.cone)
      const sinOuter = Math.sqrt(Math.max(1 - cosOuter * cosOuter, 0))
      const along = (vx * lamp.direction.x + vy * lamp.direction.y + vz * lamp.direction.z) / axisLength
      const across = Math.sqrt(Math.max(vx * vx + vy * vy + vz * vz - along * along, 0))
      if (cosOuter * across - sinOuter * along > radius + CULL_MARGIN) return false
    }
  }
  return true
}

/** The grid's origin and cell counts: every lamp's sphere, in cells of `size`. */
function gridBounds(lamps: readonly PlacedLight[], size: number): { min: THREE.Vector3; dims: THREE.Vector3 } {
  const min = new THREE.Vector3(Infinity, Infinity, Infinity)
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity)
  for (const lamp of lamps) {
    min.min(lamp.position.clone().addScalar(-lamp.range))
    max.max(lamp.position.clone().addScalar(lamp.range))
  }
  min.divideScalar(size).floor().multiplyScalar(size)
  const dims = max.sub(min).divideScalar(size).ceil().max(new THREE.Vector3(1, 1, 1))
  return { min, dims }
}

/**
 * Builds the lists of lamps that reach each cell (`reaches`: range sphere, OBB, spot cone, near
 * window; dark lamps in none) and counts the entries dropped. Built once per lamp set at load; the
 * grid is in world space, so the camera never rebuilds it.
 */
export function buildLampGrid(lamps: readonly PlacedLight[], size = LAMP_CELL_SIZE): LampGrid {
  const grid: LampGrid = { min: new THREE.Vector3(), size, dims: new THREE.Vector3(), cells: [], indices: [], overflow: 0, maxBeforeCap: 0 }
  if (!lamps.length) return grid
  const bounds = gridBounds(lamps, size)
  grid.min.copy(bounds.min)
  grid.dims.copy(bounds.dims)
  const { x: nx, y: ny, z: nz } = grid.dims
  grid.cells = Array.from({ length: nx * ny * nz }, () => [])
  for (let i = 0; i < lamps.length; i++) {
    const lamp = lamps[i]
    if (dark(lamp)) continue
    const lo =lamp.position.clone().addScalar(-lamp.range).sub(grid.min).divideScalar(size).floor().max(new THREE.Vector3())
    const hi = lamp.position.clone().addScalar(lamp.range).sub(grid.min).divideScalar(size).floor().min(grid.dims.clone().addScalar(-1))
    for (let z = lo.z; z <= hi.z; z++) for (let y = lo.y; y <= hi.y; y++) for (let x = lo.x; x <= hi.x; x++) {
      const corner = new THREE.Vector3(x, y, z).multiplyScalar(size).add(grid.min)
      if (reaches(lamp, corner, size)) grid.cells[x + nx * (y + ny * z)].push(i)
    }
  }
  for (let k = 0; k < grid.cells.length; k++) {
    const cell = grid.cells[k]
    grid.maxBeforeCap = Math.max(grid.maxBeforeCap, cell.length)
    if (cell.length > MAX_CELL_LAMPS) {
      const center = new THREE.Vector3(k % nx, Math.floor(k / nx) % ny, Math.floor(k / (nx * ny))).addScalar(0.5).multiplyScalar(size).add(grid.min)
      cell.sort((a, b) => strength(lamps[b], center) - strength(lamps[a], center))
      grid.overflow += cell.length - MAX_CELL_LAMPS
      cell.length = MAX_CELL_LAMPS
    }
    grid.indices.push(...cell)
  }
  return grid
}

/** The tallest atlas WebGL2 guarantees (its minimum MAX_TEXTURE_SIZE), and the float-index limit. */
const ATLAS_MAX_HEIGHT = 2048
const ATLAS_MAX_TEXELS = 16777216
/** The coarsest cell fitLampGrid tries before leaving the lamps out. */
export const LAMP_CELL_MAX = 64

/** The atlas texels a grid's tables and records take after the probes. */
function lampTexels(grid: LampGrid, lampCount: number): number {
  return grid.cells.length + Math.ceil(grid.indices.length / 4) + lampCount * LAMP_RECORD_TEXELS
}

/**
 * fitLampGrid: the finest lamp grid (LAMP_CELL_SIZE, then doubling) whose tables fit in the
 * atlas after its `base` probe texels at `width` texels a row; null when even LAMP_CELL_MAX
 * cells do not. A large map's lamps spread over a box of 2 m cells could need more rows than
 * WebGL2 guarantees (Bazaar, 235 lamps, 2026-11-18: the map did not load at all); a coarser cell
 * lists more lamps per cell, of which the shader keeps the strongest MAX_CELL_LAMPS. The cell
 * count is checked before a grid is built, so an oversized one is never allocated.
 */
export function fitLampGrid(lamps: readonly PlacedLight[], width: number, base: number): LampGrid | null {
  if (!lamps.length || width <= 0) return null
  const rows = (texels: number) => Math.ceil(texels / width)
  for (let size = LAMP_CELL_SIZE; size <= LAMP_CELL_MAX; size *= 2) {
    const { dims } = gridBounds(lamps, size)
    const cells = dims.x * dims.y * dims.z
    if (rows(base + cells + lamps.length * LAMP_RECORD_TEXELS) > ATLAS_MAX_HEIGHT) continue
    const grid = buildLampGrid(lamps, size)
    const end = base + lampTexels(grid, lamps.length)
    if (rows(end) <= ATLAS_MAX_HEIGHT && end < ATLAS_MAX_TEXELS) return grid
  }
  return null
}

/**
 * lampAtlasCoord: the CPU twin of the shader's `lampTexelIn` row and column, for its tests. The
 * quotient goes through float32 as the GPU's does (`quotientError` adds the GPU's own rounding, up
 * to one row either way), then one exact correction.
 */
export function lampAtlasCoord(offset: number, width: number, quotientError = 0): [number, number] {
  let row = Math.trunc(Math.fround(Math.fround(offset) / Math.fround(width))) + quotientError
  let col = offset - row * width
  if (col < 0) { row -= 1; col += width } else if (col >= width) { row += 1; col -= width }
  return [col, row]
}

/** What the lamp grid holds, for `window.__it3dLampGrid` (lamp loop cost work, PERFORMANCE.md). */
export interface LampGridStats {
  lamps: number
  cellSize: number
  dims: [number, number, number]
  cells: number
  nonEmpty: number
  meanPerNonEmpty: number
  maxPerCell: number
  maxBeforeCap: number
  overflow: number
  shadowTiles: number
  /** Cells by list length: [1-4, 5-8, 9-16, 17-32]. */
  histogram: [number, number, number, number]
}

export function lampGridStats(grid: LampGrid, lamps: number, shadowTiles: number): LampGridStats {
  const histogram: [number, number, number, number] = [0, 0, 0, 0]
  let nonEmpty = 0, entries = 0, maxPerCell = 0
  for (const cell of grid.cells) {
    const n = cell.length
    if (!n) continue
    nonEmpty++
    entries += n
    maxPerCell = Math.max(maxPerCell, n)
    histogram[n <= 4 ? 0 : n <= 8 ? 1 : n <= 16 ? 2 : 3]++
  }
  return {
    lamps,
    cellSize: grid.size,
    dims: [grid.dims.x, grid.dims.y, grid.dims.z],
    cells: grid.cells.length,
    nonEmpty,
    meanPerNonEmpty: nonEmpty ? Math.round((entries / nonEmpty) * 100) / 100 : 0,
    maxPerCell,
    maxBeforeCap: grid.maxBeforeCap,
    overflow: grid.overflow,
    shadowTiles,
    histogram,
  }
}

declare global {
  interface Window {
    /** The current map's lamp grid (`lampGridStats`), written when its light is built. */
    __it3dLampGrid?: LampGridStats
  }
}

/** Returns the indices of the cell containing a world point. */
export function cellLamps(grid: LampGrid, point: THREE.Vector3): number[] {
  const p = point.clone().sub(grid.min).divideScalar(grid.size).floor()
  const { x, y, z } = p, d = grid.dims
  if (x < 0 || y < 0 || z < 0 || x >= d.x || y >= d.y || z >= d.z) return []
  return grid.cells[x + d.x * (y + d.y * z)]
}

/** Downsamples a linear RGB square gobo to `side x side` by averaging source pixels per cell. */
function downsampleGobo(src: GoboPixels, side: number): Float32Array {
  if (src.size === side) return src.data
  const out = new Float32Array(side * side * 3)
  const scale = src.size / side
  for (let y = 0; y < side; y++) {
    const y0 = Math.floor(y * scale)
    const y1 = Math.max(y0 + 1, Math.min(src.size, Math.floor((y + 1) * scale)))
    for (let x = 0; x < side; x++) {
      const x0 = Math.floor(x * scale)
      const x1 = Math.max(x0 + 1, Math.min(src.size, Math.floor((x + 1) * scale)))
      let r = 0, g = 0, b = 0, count = 0
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * src.size + sx) * 3
          r += src.data[i]; g += src.data[i + 1]; b += src.data[i + 2]
          count++
        }
      }
      const o = (y * side + x) * 3
      out[o] = r / count; out[o + 1] = g / count; out[o + 2] = b / count
    }
  }
  return out
}

/** fitShadowSide: the largest shadow tile side (the tag's 512, halved down to 64) whose `count` tiles fit after `base`; 0 when none. */
export function fitShadowSide(base: number, width: number, count: number): number {
  if (count <= 0 || width <= 0) return 0
  for (let side = FORGE_STATIC_SHADOW_RESOLUTION; side >= 64; side /= 2) {
    const end = base + count * side * side
    if (Math.ceil(end / width) <= ATLAS_MAX_HEIGHT && end < ATLAS_MAX_TEXELS) return side
  }
  return 0
}

/** The smallest shadow tile side fitShadowSide halves down to. */
export const MIN_SHADOW_SIDE = 64

/**
 * fitShadowTiles: the tile side and how many of `count` tiles the atlas holds after `base`. Every
 * tile when some side from 512 down to 64 fits them all (fitShadowSide); otherwise as many 64-texel
 * tiles as fit (the caller keeps the head of its ranked list).
 */
export function fitShadowTiles(base: number, width: number, count: number): { side: number; count: number } {
  const side = fitShadowSide(base, width, count)
  if (side > 0) return { side, count }
  if (count <= 0 || width <= 0) return { side: 0, count: 0 }
  const maxTexels = Math.min(ATLAS_MAX_HEIGHT * width, ATLAS_MAX_TEXELS - 1)
  const fit = Math.max(0, Math.floor((maxTexels - base) / (MIN_SHADOW_SIDE * MIN_SHADOW_SIDE)))
  return fit > 0 ? { side: MIN_SHADOW_SIDE, count: Math.min(fit, count) } : { side: 0, count: 0 }
}

/** Chooses the largest gobo side (from the gobos' own size down to 32, or 0) that fits the atlas. */
function fitGoboSide(baseEnd: number, width: number, distinct: readonly GoboPixels[]): number {
  if (distinct.length === 0) return 0
  const maxTexels = Math.min(ATLAS_MAX_HEIGHT * width, ATLAS_MAX_TEXELS - 1)
  const maxSide = Math.min(64, distinct.reduce((m, g) => Math.max(m, g.size), 0))
  for (let side = maxSide; side >= 1; side = side > 32 ? 32 : 0) {
    if (baseEnd + distinct.length * side * side <= maxTexels) return side
    if (side <= 32) break
  }
  return 0
}

/** The cell, index, lamp and gobo texels follow the probes in the same RGBA atlas. */
export function appendLampData(atlas: import('./bakedLight').BakedAtlas, grid: LampGrid, lamps: readonly PlacedLight[]): { table: number; list: number; records: number; goboSide: number; shadows: LampShadowTile[] } {
  const image = atlas.irradiance.image as unknown as { data: Uint16Array; width: number; height: number }
  const table = image.width * image.height
  const list = table + grid.cells.length
  const records = list + Math.ceil(grid.indices.length / 4)
  const baseEnd = records + lamps.length * LAMP_RECORD_TEXELS
  // Distinct spot gobos (the same image object shared by several lamps is packed once), after the
  // lamp records, in the same atlas (no extra WebGL texture unit).
  const distinctGobos: GoboPixels[] = []
  const goboRank = new Map<GoboPixels, number>()
  for (const lamp of lamps) {
    if (lamp.kind !== 'spot' || !lamp.gobo || !(lamp.gobo.size > 0) || lamp.gobo.data.length < lamp.gobo.size * lamp.gobo.size * 3) continue
    if (!goboRank.has(lamp.gobo)) {
      goboRank.set(lamp.gobo, distinctGobos.length)
      distinctGobos.push(lamp.gobo)
    }
  }
  const goboSide = fitGoboSide(baseEnd, image.width, distinctGobos)
  const goboTexels = goboSide > 0 ? distinctGobos.length * goboSide * goboSide : 0
  // The static shadow tiles (lampShadows3d), after the gobos: the light tag's Static Shadow
  // Resolution, halved until they fit (none when even 64 does not); filled lit (depth 1) until the
  // shadow pass draws them at load.
  const shadowBase = baseEnd + goboTexels
  // Ranked static first, then dynamic-only (shadowLampOrder); over capacity the tail is left
  // unshadowed and the count logged once here, at load.
  const shadowed = shadowLampOrder(lamps)
  const { side: shadowSide, count: shadowCount } = fitShadowTiles(shadowBase, image.width, shadowed.length)
  if (shadowCount < shadowed.length) console.warn(`3D replay: lamp shadow atlas holds ${shadowCount} of ${shadowed.length} shadowed lamps; ${shadowed.length - shadowCount} left unshadowed`)
  const shadows: LampShadowTile[] = shadowed.slice(0, shadowCount).map((lamp, k) => ({ lamp, offset: shadowBase + k * shadowSide * shadowSide, side: shadowSide }))
  const end = shadowBase + shadows.length * shadowSide * shadowSide
  const height = Math.ceil(end / image.width)
  if (height > ATLAS_MAX_HEIGHT || end >= ATLAS_MAX_TEXELS) throw new Error('Lamp atlas too large for WebGL2')
  const data = new Float32Array(image.width * height * 4)
  for (let i = 0; i < image.data.length; i++) data[i] = THREE.DataUtils.fromHalfFloat(image.data[i])
  let offset = 0
  grid.cells.forEach((cell, i) => {
    data.set([offset, cell.length, 0, 0], (table + i) * 4)
    offset += cell.length
  })
  grid.indices.forEach((index, i) => { data[list * 4 + i] = index })
  if (goboSide > 0) {
    distinctGobos.forEach((gobo, rank) => {
      const rgb = downsampleGobo(gobo, goboSide)
      const texelBase = baseEnd + rank * goboSide * goboSide
      for (let p = 0; p < goboSide * goboSide; p++) {
        data.set([rgb[p * 3], rgb[p * 3 + 1], rgb[p * 3 + 2], 1], (texelBase + p) * 4)
      }
    })
  }
  lamps.forEach((lamp, i) => {
    const [cosOuter, cosInner] = coneCosines(lamp.cone)
    const rank = goboSide > 0 && lamp.kind === 'spot' && lamp.gobo ? goboRank.get(lamp.gobo) : undefined
    const goboOffset = rank !== undefined ? baseEnd + rank * goboSide * goboSide : 0
    // The range; negative when the lamp has a static shadow tile (written below), the shader's flag.
    data.set([lamp.position.x, lamp.position.y, lamp.position.z, lamp.range], (records + i * LAMP_RECORD_TEXELS) * 4)
    data.set([lamp.color.r * lamp.energy * LAMP_SCALE, lamp.color.g * lamp.energy * LAMP_SCALE, lamp.color.b * lamp.energy * LAMP_SCALE, lamp.kind === 'spot' ? cosOuter : -2], (records + i * LAMP_RECORD_TEXELS + 1) * 4)
    data.set([lamp.direction.x, lamp.direction.y, lamp.direction.z, cosInner], (records + i * LAMP_RECORD_TEXELS + 2) * 4)
    // The near window's start and end, the far window's start (its end is `range`, texel 0), the
    // gobo's first texel (0: none; every gobo is `goboSide` square, returned for the shader).
    data.set([...(lamp.near ?? [0, 0]), lamp.farStart ?? 0, goboOffset], (records + i * LAMP_RECORD_TEXELS + 3) * 4)
    // The light's own up axis, the gobo's roll (the game's spot shadow camera, 0x1405dd814); w 0
    // leaves the shader's world-up reference.
    // w: 1 when the up axis is set, + 2 for a Forge light, whose static shadow and gobo take the
    // Forge light tag's camera-distance fade (lampShadows3d FORGE_STATIC_GOBO_FADE).
    const up = lamp.up
    // + 4 for a native spot asking only for dynamic shadows: its shadow takes the dynamic fade
    // (lampShadows3d DYNAMIC_SHADOW_FADE) instead of the static one.
    const flags = (up ? 1 : 0) + (lamp.forge ? 2 : 0) + (usesDynamicShadowFade(lamp) ? 4 : 0)
    data.set(up ? [up.x, up.y, up.z, flags] : [0, 0, 0, flags], (records + i * LAMP_RECORD_TEXELS + 4) * 4)
    data.set([0, 0, 0, 0], (records + i * LAMP_RECORD_TEXELS + 5) * 4)
    // The record's terms (fix/placed-lights): camera fade [start, end] (end 0: none), minRoughness
    // (0.05 when the build has none), diffuse + 2 x specular scalar (both 1 when absent).
    const fade = lamp.cameraFade ?? [0, 0]
    const switches = (lamp.diffuse ?? 1) + 2 * (lamp.specular ?? 1)
    data.set([fade[0], fade[1], lamp.minRoughness ?? 0.05, switches], (records + i * LAMP_RECORD_TEXELS + 6) * 4)
  })
  for (const tile of shadows) {
    const [near, far] = shadowNearFar(lamps[tile.lamp])
    data.set([tile.offset, tile.side, near, far], (records + tile.lamp * LAMP_RECORD_TEXELS + 5) * 4)
    data[(records + tile.lamp * LAMP_RECORD_TEXELS) * 4 + 3] = -lamps[tile.lamp].range
    // Lit (depth 1) in r and in the packed neighbours g, b, a (lampShadows3d packShadowNeighbors).
    data.fill(1, tile.offset * 4, (tile.offset + tile.side * tile.side) * 4)
  }
  atlas.irradiance.dispose()
  const texture = new THREE.DataTexture(data, image.width, height, THREE.RGBAFormat, THREE.FloatType)
  texture.generateMipmaps = false
  texture.needsUpdate = true
  atlas.irradiance = texture
  return { table, list, records, goboSide, shadows }
}
