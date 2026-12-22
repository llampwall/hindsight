// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * gameReflections3d.ts — THE LEVEL'S OWN REFLECTION CUBE MAPS.
 *
 * Ported from The Library (infinite-library 85a64c2, internal/viewer/web/viewer3d.js
 * gameReflections / cubeFacesFromStrip / loadReflectionCubes). The map GLB carries
 * `scenes[0].extras.levelupReflections`: one entry per decodable reflection probe the level places
 * (himap reflection_probes.go, all 1493 of the installation decode), each a position (Halo axes) and
 * a texture holding the probe's six faces stacked vertically, already in three.js's cube order
 * (+X -X +Y -Y +Z -Z, himap cube_remap.go). Each map material the build assigned a probe carries its
 * index into that array (`reflectionProbe` extra, himap probe_assign.go: the probe nearest the
 * centroid of the material group's own vertices). The view builds one prefiltered environment per
 * probe and gives it to the surfaces that name it, in place of the probes the view captures itself
 * (`lighting.captureProbes`); a surface with no index keeps a captured probe.
 *
 * The strips stay PNG in the built GLB (texcompress keptImages): they are sliced on a canvas, which
 * a GPU-compressed image cannot be.
 */
import * as THREE from 'three'
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js'

import { ownedTexture } from './ownedTexture3d'
import { sessionPmrem } from './sessionPmrem3d'

/** The scene extras key (himap glb_reflection.go CleReflexionGLB). */
const KEY = 'levelupReflections'

/**
 * A probe's faces in LINEAR light (himap glb_reflection_hdr.go, 2026-11-29): a buffer view of six
 * `size` x `size` faces stacked in three.js's cube order, RGBA half floats. The game stores its
 * probes HDR (BC6H); the PNG strip is a tone-mapped picture of them whose white point is not kept,
 * so lighting with it left the reflections near black beside the sun and baked light in the
 * game's units (Streets, 2026-11-29). Same units as the baked irradiance (glb_sondes.go).
 */
export interface ReflectionHdr {
  bufferView: number
  size: number
}

/** One probe entry of the GLB: its position (Halo axes), its strip's glTF texture index, and its linear faces when published. */
export interface ReflectionEntry {
  position: [number, number, number]
  texture: number
  hdr: ReflectionHdr | null
}

function readHdr(h: unknown): ReflectionHdr | null {
  const { bufferView, size, format } = (h ?? {}) as { bufferView?: unknown; size?: unknown; format?: unknown }
  if (format !== 'rgba16f' || !Number.isInteger(bufferView) || !Number.isInteger(size) || (size as number) <= 0) return null
  return { bufferView: bufferView as number, size: size as number }
}

/**
 * readReflections reads the scene extras' probe list, in the array's own order (the order the
 * materials' `reflectionProbe` index into); a malformed entry is null in its slot, so the indices
 * stay aligned. [] without any.
 */
export function readReflections(extras: unknown): (ReflectionEntry | null)[] {
  const list = (extras as Record<string, unknown> | null | undefined)?.[KEY]
  if (!Array.isArray(list)) return []
  return list.map((r: unknown) => {
    const { position: p, texture: t, hdr } = (r ?? {}) as { position?: unknown; texture?: unknown; hdr?: unknown }
    if (!Array.isArray(p) || p.length < 3 || !Number.isInteger(t)) return null
    const position = [Number(p[0]), Number(p[1]), Number(p[2])] as [number, number, number]
    return position.every(Number.isFinite) ? { position, texture: t as number, hdr: readHdr(hdr) } : null
  })
}

/**
 * reflectionPlaces: each level probe's position in the view's world (Halo x, y, z -> x, z, -y, the
 * map drawn untransformed), aligned with `readReflections`; null where an entry is malformed.
 */
export function reflectionPlaces(extras: unknown): (THREE.Vector3 | null)[] {
  return readReflections(extras).map((r) => (r ? new THREE.Vector3(r.position[0], r.position[2], -r.position[1]) : null))
}

/**
 * A probe's Cubemap Volume (`levelupReflections[i].volume`, Library himap.ReflectionVolume): the
 * box or sphere the game's deferred reflection pass weighs it in (Library
 * docs/research/reflection-probe-volumes.md, the CPU fill 0x14048f84c and compute 28297e68, every
 * field CONFIRMED). Halo axes and units.
 */
export interface ReflectionVolume {
  shape: 'box' | 'sphere'
  center: [number, number, number]
  /** Box half-extents; a sphere's radius on all three. */
  extents: [number, number, number]
  /** Blend Distance (+0xe8): the width of the fade toward each boundary, world units. */
  blendDistance: number
  /** Cubemap Volume Priority (+0x76): 0 sums with the others, nonzero is laid over the sum. */
  priority: number
  /** Intensity Scale (+0x114): the GPU record's color factor on the cube sample (+0x50), never the weight. */
  intensityScale: number
  /** Active Volume (+0x9c): an inactive volume is never uploaded. */
  active: boolean
  /** Cubemap Origin (+0x78): the capture point as an offset from the center (GPU +0x40); [0, 0, 0] when absent. */
  captureOffset?: [number, number, number]
  /** Enable Parallax Correction (+0x74 == 1, GPU +0x4c): the cube is read along the box-projected direction. */
  parallax?: boolean
}

function vec3Of(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length < 3) return null
  const out = [Number(v[0]), Number(v[1]), Number(v[2])] as [number, number, number]
  return out.every(Number.isFinite) ? out : null
}

/**
 * reflectionVolumes reads each probe's volume, aligned with `readReflections` (the materials'
 * probe indices); null where the entry or its volume is missing or malformed (a GLB built before
 * the volumes were exported). Intensity Scale defaults to 1 and priority to 0 when absent.
 */
export function reflectionVolumes(extras: unknown): (ReflectionVolume | null)[] {
  const list = (extras as Record<string, unknown> | null | undefined)?.[KEY]
  if (!Array.isArray(list)) return []
  return list.map((r: unknown) => readVolume((r as { volume?: unknown } | null | undefined)?.volume))
}

/** The `scenes[0].extras` key of a Forge variant's Reflection Volumes (himap forge_reflections.go). */
const FORGE_KEY = 'levelupForgeReflections'

/**
 * forgeReflectionVolumes: a Forge map's placed Reflection Volumes (`levelupForgeReflections`, each
 * entry a volume in `reflectionVolumes`'s shape, Halo axes), the active, well-formed ones in order.
 * The game publishes no cube for them (cubemap.blob 404s on every Forge map): its client renders
 * one per volume at load (Library forge-cubemap-blob.md), so the view captures them
 * (`Lighting.captureProbes`). Empty on a native map or a GLB built before VariantRevision 11.
 */
export function forgeReflectionVolumes(extras: unknown): ReflectionVolume[] {
  const list = (extras as Record<string, unknown> | null | undefined)?.[FORGE_KEY]
  if (!Array.isArray(list)) return []
  return list.map(readVolume).filter((v): v is ReflectionVolume => v !== null && v.active)
}

function readVolume(raw: unknown): ReflectionVolume | null {
  {
    const v = raw as Record<string, unknown> | null | undefined
    if (!v || (v.shape !== 'box' && v.shape !== 'sphere')) return null
    const center = vec3Of(v.center)
    const extents = vec3Of(v.extents)
    if (!center || !extents || !extents.every((e) => e > 0)) return null
    const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d)
    return {
      shape: v.shape,
      center,
      extents,
      blendDistance: Math.max(0, num(v.blendDistance, 0)),
      priority: num(v.priority, 0),
      intensityScale: Math.max(0, num(v.intensityScale, 1)),
      active: v.active !== false,
      captureOffset: vec3Of(v.captureOffset) ?? [0, 0, 0],
      parallax: v.parallax === true,
    }
  }
}

/**
 * The level's deferred reflection settings (`levelupCameraFX.reflections`, himap
 * camera_fx_reflections.go: the `cfxs` "deferred_reflections_settings" block, which the game's
 * reflection passes copy field for field, HaloInfinite.exe 0x1404d1b84 and 0x140690a18; see
 * docs/research/ssr-and-deferred-reflections.md).
 */
export interface DeferredReflectionSettings {
  /** Intensity (m_deferredReflectionIntensity): the cube map reflection's final scale. */
  intensity: number
  /** Intensity First Person: the same result scaled again on first-person pixels (28297e68 L2443-L2451). */
  intensityFirstPerson: number
  /** Fade to Cubemap (m_fadeToCubemap). */
  fadeToCubemap: number
  /** SSR Far Fade Distance: the SSR trace's distance gate (0: nothing is traced, c8b517bc). */
  ssrFarFadeDistance: number
  /** SSR Roughness Threshold. */
  ssrRoughnessThreshold: number
  /** Where the block came from: "level", "default" (the globals' cfxs) or "stored". */
  source: string
}

/** cameraReflectionsOf: the level's deferred reflection settings, or null (a GLB built before BuildFormat 105, or malformed). */
export function cameraReflectionsOf(extras: unknown): DeferredReflectionSettings | null {
  const r = (extras as { levelupCameraFX?: { reflections?: Record<string, unknown> | null } } | null | undefined)?.levelupCameraFX?.reflections
  if (!r || typeof r !== 'object') return null
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
  const intensity = num(r.intensity)
  const intensityFirstPerson = num(r.intensityFirstPerson)
  if (intensity === null || intensityFirstPerson === null) return null
  return {
    intensity: Math.max(0, intensity),
    intensityFirstPerson: Math.max(0, intensityFirstPerson),
    fadeToCubemap: num(r.fadeToCubemap) ?? 0,
    ssrFarFadeDistance: num(r.ssrFarFadeDistance) ?? 0,
    ssrRoughnessThreshold: num(r.ssrRoughnessThreshold) ?? 0,
    source: typeof r.source === 'string' ? r.source : '',
  }
}

/** Texels (RGBA half floats) per volume record in the probe atlas's data rows (`planVolumeTexels`). */
export const VOLUME_TEXELS = 5
/** Volume indices per grid cell (two texels). */
export const CELL_SLOTS = 8

/**
 * The volumes packed for the shader (`planVolumeTexels`): `texels` (RGBA half floats, `count`
 * texels) holds one record per level probe slot (`VOLUME_TEXELS` each, slot i at i x 5), then the
 * grid's cells (two texels each, `CELL_SLOTS` indices, -1 for none) from texel `gridOffset`.
 * `origin`, `cell` and `dims` place the grid in the view's world.
 */
export interface VolumeTexels {
  texels: Uint16Array
  count: number
  gridOffset: number
  origin: [number, number, number]
  cell: number
  dims: [number, number, number]
  /** Cells that held more volumes than `CELL_SLOTS` (the extra ones dropped, smallest overlap first). */
  overflow: number
  /** Volumes packed (active, usable). */
  volumes: number
}

/**
 * A volume in the view's frame (Halo x, y, z -> x, z, -y; every volume is axis aligned,
 * Orientation 0 on all 1526 records): center, half-extents, capture offset.
 */
export function volumeInView(v: ReflectionVolume): { center: [number, number, number]; extents: [number, number, number]; origin: [number, number, number] } {
  const o = v.captureOffset ?? [0, 0, 0]
  return {
    center: [v.center[0], v.center[2], -v.center[1]],
    extents: [v.extents[0], v.extents[2], v.extents[1]],
    origin: [o[0], o[2], -o[1]],
  }
}

/**
 * planVolumeTexels packs the level's Cubemap Volumes for the per-pixel blend (`probeAtlas3d`
 * ATLAS_VOLUME_FUNCTIONS): a record per slot and a uniform grid over their bounds, each cell
 * listing (ascending, the GPU order the Library takes) the volumes whose box overlaps it. The game
 * lists each froxel's volumes in a cluster bitmask (28297e68 L909-L957); the grid stands in for it
 * (a lookup structure, not a look). Values that need more than a half float's precision (center,
 * extents) are split into a half and its remainder. Null when no volume is active and usable.
 * `usable(i)`: slot i holds the probe's own cube (a missing probe's stand-in is left out).
 */
export function planVolumeTexels(volumes: readonly (ReflectionVolume | null)[], usable: (i: number) => boolean, maxCells = 32768): VolumeTexels | null {
  const live = volumes.map((v, i) => (v && v.active && usable(i) ? { i, v, ...volumeInView(v) } : null)).filter((x): x is NonNullable<typeof x> => x !== null)
  if (live.length === 0) return null
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const l of live) for (let a = 0; a < 3; a++) {
    lo[a] = Math.min(lo[a], l.center[a] - l.extents[a])
    hi[a] = Math.max(hi[a], l.center[a] + l.extents[a])
  }
  const size = [0, 1, 2].map((a) => Math.max(hi[a] - lo[a], 1e-3))
  let cell = Math.max(Math.cbrt((size[0] * size[1] * size[2]) / maxCells), 0.25)
  let dims = size.map((s) => Math.max(1, Math.ceil(s / cell))) as [number, number, number]
  while (dims[0] * dims[1] * dims[2] > maxCells) {
    cell *= 1.1
    dims = size.map((s) => Math.max(1, Math.ceil(s / cell))) as [number, number, number]
  }
  const cells = dims[0] * dims[1] * dims[2]
  const gridOffset = volumes.length * VOLUME_TEXELS
  const count = gridOffset + cells * 2
  const texels = new Uint16Array(count * 4)
  const half = THREE.DataUtils.toHalfFloat
  const back = THREE.DataUtils.fromHalfFloat
  const put = (k: number, x: number, y: number, z: number, w: number) => {
    texels[4 * k] = half(x); texels[4 * k + 1] = half(y); texels[4 * k + 2] = half(z); texels[4 * k + 3] = half(w)
  }
  const split = (x: number): [number, number] => { const h = back(half(x)); return [h, x - h] }
  for (const l of live) {
    const k = l.i * VOLUME_TEXELS
    const c = l.center.map(split)
    const e = l.extents.map(split)
    const flags = (l.v.parallax ? 1 : 0) + (l.v.shape === 'sphere' ? 2 : 0)
    put(k, c[0][0], c[1][0], c[2][0], l.v.blendDistance)
    put(k + 1, c[0][1], c[1][1], c[2][1], l.v.priority)
    put(k + 2, e[0][0], e[1][0], e[2][0], flags)
    put(k + 3, l.origin[0], l.origin[1], l.origin[2], l.v.intensityScale)
    put(k + 4, e[0][1], e[1][1], e[2][1], 0)
  }
  // Every cell slot starts empty (-1).
  const empty = half(-1)
  for (let k = gridOffset * 4; k < count * 4; k++) texels[k] = empty
  let overflow = 0
  const lists: { i: number; overlap: number }[][] = Array.from({ length: cells }, () => [])
  for (const l of live) {
    const from = [0, 1, 2].map((a) => Math.max(0, Math.floor((l.center[a] - l.extents[a] - lo[a]) / cell)))
    const to = [0, 1, 2].map((a) => Math.min(dims[a] - 1, Math.floor((l.center[a] + l.extents[a] - lo[a]) / cell)))
    for (let z = from[2]; z <= to[2]; z++) for (let y = from[1]; y <= to[1]; y++) for (let x = from[0]; x <= to[0]; x++) {
      const at = [x, y, z]
      let overlap = 1
      for (let a = 0; a < 3; a++) {
        const c0 = lo[a] + at[a] * cell
        overlap *= Math.max(0, Math.min(c0 + cell, l.center[a] + l.extents[a]) - Math.max(c0, l.center[a] - l.extents[a]))
      }
      lists[(z * dims[1] + y) * dims[0] + x].push({ i: l.i, overlap })
    }
  }
  lists.forEach((list, n) => {
    let kept = list
    if (list.length > CELL_SLOTS) {
      overflow++
      kept = [...list].sort((a, b) => b.overlap - a.overlap).slice(0, CELL_SLOTS)
    }
    kept.sort((a, b) => a.i - b.i).forEach((e, s) => { texels[(gridOffset + 2 * n) * 4 + s] = half(e.i) })
  })
  return { texels, count, gridOffset, origin: [lo[0], lo[1], lo[2]], cell, dims, overflow, volumes: live.length }
}

/**
 * volumeFade: the game's weight of volume `v` at point `p` (Halo axes), before the runtime score
 * (taken as 1) and visibility (no depth cube on Recharge or Live Fire): 0 outside; inside, with
 * q = (p - center) / extents, a box takes f = prod_i min((1 - |q_i|) / (blend / extents_i), 1) (all
 * 1 when any blend / extents_i is 0) and a sphere f = min((1 - |q|) / (blend / radius), 1); then the
 * smoothstep f^2 (3 - 2 f). Library reflection-probe-volumes.md section 2 (28297e68 L1336-L1378,
 * L1042-L1069, L1103-L1106). Orientation is 0 on all 1526 records, so the local frame is p - center.
 */
export function volumeFade(v: ReflectionVolume, p: readonly [number, number, number]): number {
  if (!v.active) return 0
  // No array is made: it runs for every volume of the map, several times a picture (`strongestVolume`).
  const { center, extents, blendDistance } = v
  const x = Math.abs((p[0] - center[0]) / extents[0])
  const y = Math.abs((p[1] - center[1]) / extents[1])
  const z = Math.abs((p[2] - center[2]) / extents[2])
  let f: number
  if (v.shape === 'sphere') {
    const len = Math.hypot(x, y, z)
    if (len >= 1) return 0
    const r = blendDistance / extents[2]
    f = r === 0 ? 1 : Math.min((1 - len) / r, 1)
  } else {
    if (x >= 1 || y >= 1 || z >= 1) return 0
    const rx = blendDistance / extents[0]
    const ry = blendDistance / extents[1]
    const rz = blendDistance / extents[2]
    f = 1
    if (rx !== 0 && ry !== 0 && rz !== 0) f = Math.min((1 - x) / rx, 1) * Math.min((1 - y) / ry, 1) * Math.min((1 - z) / rz, 1)
  }
  return f * f * (3 - 2 * f)
}

/**
 * strongestVolume: the probe whose volume weighs most at `p` (Halo axes) after the game's
 * combination (section 2: priority-0 weights sum, a nonzero-priority volume is laid over the sum
 * with its weight as alpha, the last one winning), or null when no volume holds the point (the
 * game's global cube then fills). One probe per object stands in for the game's per-pixel blend.
 */
export function strongestVolume(volumes: readonly (ReflectionVolume | null)[], p: readonly [number, number, number], usable: (i: number) => boolean = () => true): { index: number; share: number } | null {
  // One pass keeps what the combination needs: the priority-0 sum (W = sum w) and its heaviest volume,
  // and the last nonzero-priority volume. Scaling every priority-0 share alike never changes which one leads.
  let total = 0
  let base = -1
  let baseWeight = 0
  let over = -1
  let wo = 0
  for (let i = 0; i < volumes.length; i++) {
    const v = volumes[i]
    if (!v) continue
    const w = volumeFade(v, p)
    // `usable(i)` leaves out a probe that did not load (weight 0, as if absent).
    if (!(w > 0) || !usable(i)) continue
    if ((v.priority ?? 0) !== 0) { over = i; wo = w } else {
      total += w
      if (w > baseWeight) { base = i; baseWeight = w }
    }
  }
  // The last nonzero-priority volume with a weight wo is laid over: wo > 1 replaces everything,
  // otherwise C = C + wo (co - C), W = W + wo (1 - W).
  if (over >= 0) {
    if (wo > 1) return { index: over, share: 1 }
    baseWeight *= 1 - wo
    total += wo * (1 - total)
  }
  // W > 1 normalizes.
  const scale = total > 1 ? total : 1
  // Of two equal shares, the earlier volume.
  if (over >= 0 && (wo > baseWeight || (wo === baseWeight && over < base))) return { index: over, share: wo / scale }
  return baseWeight > 0 ? { index: base, share: baseWeight / scale } : null
}

/**
 * hdrCube builds the probe's linear cube from its buffer view's bytes (`ReflectionHdr`): six
 * half-float data faces, linear color; null when the bytes do not hold six faces of that size.
 */
export function hdrCube(bytes: ArrayBuffer, size: number): THREE.CubeTexture | null {
  const face = size * size * 4
  if (bytes.byteLength < face * 6 * 2) return null
  const halves = new Uint16Array(bytes, 0, face * 6)
  const faces = Array.from({ length: 6 }, (_, i) => {
    const t = new THREE.DataTexture(halves.subarray(i * face, (i + 1) * face), size, size, THREE.RGBAFormat, THREE.HalfFloatType)
    t.colorSpace = THREE.LinearSRGBColorSpace
    t.needsUpdate = true
    return t
  })
  const cube = new THREE.CubeTexture(faces, THREE.CubeReflectionMapping, undefined, undefined, THREE.LinearFilter, THREE.LinearFilter, THREE.RGBAFormat, THREE.HalfFloatType)
  cube.colorSpace = THREE.LinearSRGBColorSpace
  cube.generateMipmaps = false
  cube.needsUpdate = true
  return cube
}

/**
 * reflectionProbeOf: the probe index a map material's extras name (`reflectionProbe`), or null.
 */
export function reflectionProbeOf(extras: unknown): number | null {
  const i = (extras as { reflectionProbe?: unknown } | null | undefined)?.reflectionProbe
  return Number.isInteger(i) && (i as number) >= 0 ? (i as number) : null
}

/** The mesh userData key a surface's probe index is kept under, past the material merge. */
export const MESH_PROBE_KEY = 'reflectionProbe'

/** meshReflectionProbe: the probe index deposited on a surface (`MESH_PROBE_KEY`), or null. */
export function meshReflectionProbe(mesh: THREE.Object3D): number | null {
  return reflectionProbeOf({ reflectionProbe: mesh.userData[MESH_PROBE_KEY] })
}

/**
 * loadReflectionStrips loads every probe through the GLB's decoder, in order: its linear cube when
 * the GLB publishes one (`hdrCube`), else its strip texture; a probe that does not load is null in
 * its slot.
 */
export async function loadReflectionStrips(extras: unknown, parser: GLTFParser): Promise<(THREE.Texture | null)[]> {
  return Promise.all(readReflections(extras).map(async (r) => {
    if (!r) return null
    try {
      if (r.hdr) {
        const cube = hdrCube(await parser.getDependency('bufferView', r.hdr.bufferView) as ArrayBuffer, r.hdr.size)
        if (cube) return cube
      }
      return await parser.getDependency('texture', r.texture) as THREE.Texture
    } catch (error) {
      console.warn('3D replay: reflection cube map unreadable', r.texture, error)
      return null
    }
  }))
}

type StripImage = CanvasImageSource & { width: number; height: number }

/**
 * cubeFacesFromStrip slices a vertically stacked image (six equal square faces) into six canvases,
 * in the strip's order (three.js's +X -X +Y -Y +Z -Z); null when the image is not such a strip.
 */
export function cubeFacesFromStrip(image: StripImage): HTMLCanvasElement[] | null {
  const w = image.width
  const size = Math.round(image.height / 6)
  if (!(w > 0) || !(size > 0) || size * 6 !== image.height) return null
  const faces: HTMLCanvasElement[] = []
  for (let i = 0; i < 6; i++) {
    const c = document.createElement('canvas')
    c.width = w
    c.height = size
    c.getContext('2d')?.drawImage(image, 0, i * size, w, size, 0, 0, w, size)
    faces.push(c)
  }
  return faces
}

/**
 * buildReflectionCubes prefilters each strip into its own environment map (`PMREMGenerator`), in
 * order; a strip that is null or not a strip stays null in its slot. The caller owns the textures:
 * disposing one frees it (`ownedTexture`).
 */
export function buildReflectionCubes(strips: readonly (THREE.Texture | null)[], renderer: THREE.WebGLRenderer): (THREE.Texture | null)[] {
  if (strips.every((s) => s === null)) return strips.map(() => null)
  // The session's generator (sessionPmrem3d): its programs stay linked between matches.
  const pmrem = sessionPmrem(renderer, 'reflections')
  const out = strips.map((strip) => {
    // A linear cube (`hdrCube`) is prefiltered as it is; it stays the caller's (a recapture
    // prefilters it again), only its GPU copy is released.
    if ((strip as THREE.CubeTexture | null)?.isCubeTexture) {
      const target = pmrem.fromCubemap(strip as THREE.CubeTexture)
      strip!.dispose()
      return ownedTexture(target)
    }
    const image = strip?.image as StripImage | undefined
    const faces = image ? cubeFacesFromStrip(image) : null
    if (!faces) return null
    const cube = new THREE.CubeTexture(faces)
    cube.colorSpace = THREE.SRGBColorSpace
    cube.needsUpdate = true
    const target = pmrem.fromCubemap(cube)
    cube.dispose()
    return ownedTexture(target)
  })
  return out
}
