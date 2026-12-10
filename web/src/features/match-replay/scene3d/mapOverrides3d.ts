// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapOverrides3d.ts — Jordan's texture overrides (theater-only test): PNGs and json files in the
 * server's overrides folder (`serve_overrides.go`, default `Documents\Hindsight\overrides`, or the older `Documents\Installation 08` folder's where it exists)
 * replace a map material's color map and tint each time a map loads.
 *
 * Keyed by GAME MATERIAL id, not bitmap id: the map GLB's images carry no bitmap id (himap
 * glb_masques.go `gltfImage` has no name), while every surface keeps its material's name
 * (`mat_%08x`, `surfaceProbe3d.surfaceMaterialId`). So `<materialId>.png` replaces that material's
 * color map and `<materialId>.json` `{"tint":[r,g,b],"opacity":a}` its tint (linear RGB, as the
 * game's decal_tint_color) and opacity; without a json the original tint stays.
 *
 * Each surface of a matching material draws with a COPY of its material (one copy per original
 * material) carrying the PNG; the original is kept, never disposed, and put back at the next load
 * before the folder is read again (the map model is session-cached: `sessionAssetCache3d`), so a
 * deleted PNG brings the original back on the next open. Applied before the capture compile and
 * the warm-up (Replay3DView), so the copies' programs compile at load.
 *
 * A stencil decal (`decalStencilMaterial`: tint color, the stencil as its alphaMap, no map, shader
 * c0b84a6a: out.rgb = tint x color_map.rgb, out.a = opacity x color_map.a) takes the PNG as its
 * map and drops its alphaMap: the PNG's own alpha is the coverage. A decal print's copy loses its
 * batch mark (`DECAL_PRINT_KEY`) and is drawn on its own, out of the decal batch's texture arrays.
 * A merged layered material (`isLayersMerged`) is shared across materials and is skipped.
 */
import { serverUrl } from '@/lib/api/client'
import * as THREE from 'three'
import { DECAL_PRINT_KEY } from './decalBatch3d'
import { isLayersMerged } from './layeredArrays3d'
import { surfaceMaterialId } from './surfaceProbe3d'

/** The folder's contents: the ids with a PNG and the ids with a json. */
export interface OverrideList {
  png: Set<string>
  json: Set<string>
}

/** A material's tint and opacity override (`<id>.json`). */
export interface OverrideLook {
  tint?: [number, number, number]
  opacity?: number
}

const ID = /^[0-9a-f]{8}$/

function ids(v: unknown): Set<string> {
  const out = new Set<string>()
  if (!Array.isArray(v)) return out
  for (const x of v) if (typeof x === 'string' && ID.test(x.toLowerCase())) out.add(x.toLowerCase())
  return out
}

/** parseOverrideList reads GET /api/overrides's answer; anything unreadable is an empty list. */
export function parseOverrideList(body: unknown): OverrideList {
  const b = (body ?? {}) as { png?: unknown; json?: unknown }
  return { png: ids(b.png), json: ids(b.json) }
}

/** parseOverrideLook reads a `<id>.json`; null when it carries neither a valid tint nor opacity. */
export function parseOverrideLook(body: unknown): OverrideLook | null {
  if (!body || typeof body !== 'object') return null
  const b = body as { tint?: unknown; opacity?: unknown }
  const look: OverrideLook = {}
  if (Array.isArray(b.tint) && b.tint.length === 3 && b.tint.every((x) => typeof x === 'number' && Number.isFinite(x))) {
    look.tint = [b.tint[0], b.tint[1], b.tint[2]] as [number, number, number]
  }
  if (typeof b.opacity === 'number' && Number.isFinite(b.opacity)) look.opacity = Math.min(1, Math.max(0, b.opacity))
  return look.tint || look.opacity !== undefined ? look : null
}

/** overrideTargets: the meshes under `root` per overridden material id (an id with a PNG or a json). */
export function overrideTargets(root: THREE.Object3D, list: OverrideList): Map<string, THREE.Mesh[]> {
  const out = new Map<string, THREE.Mesh[]>()
  if (list.png.size === 0 && list.json.size === 0) return out
  root.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return
    const id = surfaceMaterialId(o)
    if (id === null || (!list.png.has(id) && !list.json.has(id))) return
    const meshes = out.get(id) ?? []
    meshes.push(o as THREE.Mesh)
    out.set(id, meshes)
  })
  return out
}

/** Copies the original map's sampling (UV set, KHR_texture_transform, wrap) onto the PNG. */
function adoptSampling(picture: THREE.Texture, like: THREE.Texture | null): void {
  picture.colorSpace = THREE.SRGBColorSpace
  picture.flipY = false // glTF UVs
  picture.generateMipmaps = true
  picture.minFilter = THREE.LinearMipmapLinearFilter
  picture.magFilter = THREE.LinearFilter
  if (!like) return
  picture.channel = like.channel
  picture.wrapS = like.wrapS
  picture.wrapT = like.wrapT
  picture.anisotropy = like.anisotropy
  picture.offset.copy(like.offset)
  picture.repeat.copy(like.repeat)
  picture.center.copy(like.center)
  picture.rotation = like.rotation
  picture.matrixAutoUpdate = like.matrixAutoUpdate
  picture.matrix.copy(like.matrix)
  picture.needsUpdate = true
}

/**
 * overrideMaterial: a copy of `original` with `picture` as its color map and `look`'s tint and
 * opacity. The copy keeps the original's shader hooks and userData (baked light, probe), loses
 * the decal batch mark. A stencil (alphaMap, no map) takes the picture as its map, its alpha the
 * coverage. Null when `original` cannot take an override (not a standard material, or merged).
 */
export function overrideMaterial(original: THREE.Material, picture: THREE.Texture | null, look: OverrideLook | null): THREE.MeshStandardMaterial | null {
  if (!(original instanceof THREE.MeshStandardMaterial) || isLayersMerged(original)) return null
  const m = original.clone()
  m.onBeforeCompile = original.onBeforeCompile
  m.customProgramCacheKey = original.customProgramCacheKey
  m.userData = { ...original.userData }
  delete m.userData[DECAL_PRINT_KEY]
  m.name = original.name
  if (picture) {
    const stencil = !original.map && original.alphaMap !== null
    adoptSampling(picture, original.map ?? original.alphaMap)
    m.map = picture
    if (stencil) m.alphaMap = null
    m.transparent = original.transparent || stencil
  }
  if (look?.tint) m.color.setRGB(look.tint[0], look.tint[1], look.tint[2], THREE.LinearSRGBColorSpace)
  if (look?.opacity !== undefined) {
    m.opacity = look.opacity
    if (look.opacity < 1) m.transparent = true
  }
  m.needsUpdate = true
  return m
}

interface Applied {
  original: THREE.Material
  override: THREE.Material
}
const applied = new WeakMap<THREE.Mesh, Applied>()
/** The overrides placed under each root, released at the next restore. */
const owned = new WeakMap<THREE.Object3D, { materials: Set<THREE.Material>; textures: Set<THREE.Texture> }>()

/** restoreOverrides puts every original material back under `root` and releases the copies and PNGs. */
export function restoreOverrides(root: THREE.Object3D): void {
  root.traverse((o) => {
    const a = applied.get(o as THREE.Mesh)
    if (!a) return
    ;(o as THREE.Mesh).material = a.original
    applied.delete(o as THREE.Mesh)
  })
  const own = owned.get(root)
  if (!own) return
  for (const m of own.materials) m.dispose()
  for (const t of own.textures) t.dispose()
  owned.delete(root)
}

/**
 * placeOverrides swaps the copies in under `root`: `pictures` and `looks` by material id. One copy
 * per original material. Returns the ids that matched at least one surface.
 */
export function placeOverrides(root: THREE.Object3D, list: OverrideList, pictures: ReadonlyMap<string, THREE.Texture>, looks: ReadonlyMap<string, OverrideLook>): string[] {
  const own = { materials: new Set<THREE.Material>(), textures: new Set<THREE.Texture>(pictures.values()) }
  owned.set(root, own)
  const matched: string[] = []
  for (const [id, meshes] of overrideTargets(root, list)) {
    const copies = new Map<THREE.Material, THREE.Material | null>()
    let any = false
    for (const mesh of meshes) {
      const original = mesh.material
      if (Array.isArray(original)) continue
      let copy = copies.get(original)
      if (copy === undefined) {
        copy = overrideMaterial(original, pictures.get(id) ?? null, looks.get(id) ?? null)
        copies.set(original, copy)
        if (copy) own.materials.add(copy)
        else console.warn(`3D replay: override ${id} skipped on a ${original.type}${original instanceof THREE.MeshStandardMaterial ? ' (merged layered material)' : ''}`)
      }
      if (!copy) continue
      applied.set(mesh, { original, override: copy })
      mesh.material = copy
      any = true
    }
    if (any) matched.push(id)
  }
  return matched
}

/**
 * applyMapOverrides: restores the previous load's overrides on `root`, reads the folder and places
 * the current ones. Never rejects: a failed read leaves the originals (a warning names it).
 */
export async function applyMapOverrides(root: THREE.Object3D, signal?: AbortSignal): Promise<string[]> {
  restoreOverrides(root)
  try {
    const res = await fetch(serverUrl('/api/overrides'), { credentials: 'include', cache: 'no-store', signal })
    if (!res.ok) return []
    const list = parseOverrideList(await res.json())
    if (list.png.size === 0 && list.json.size === 0) return []
    const wanted = overrideTargets(root, list)
    const loader = new THREE.TextureLoader()
    const pictures = new Map<string, THREE.Texture>()
    const looks = new Map<string, OverrideLook>()
    await Promise.all([...wanted.keys()].map(async (id) => {
      if (list.png.has(id)) {
        try {
          pictures.set(id, await loader.loadAsync(serverUrl(`/api/overrides/${id}.png?t=${Date.now()}`)))
        } catch (err) {
          console.warn(`3D replay: override ${id}.png unreadable`, err)
        }
      }
      if (list.json.has(id)) {
        try {
          const r = await fetch(serverUrl(`/api/overrides/${id}.json`), { credentials: 'include', cache: 'no-store', signal })
          const look = r.ok ? parseOverrideLook(await r.json()) : null
          if (look) looks.set(id, look)
          else console.warn(`3D replay: override ${id}.json carries no tint or opacity`)
        } catch (err) {
          console.warn(`3D replay: override ${id}.json unreadable`, err)
        }
      }
    }))
    if (signal?.aborted) {
      for (const t of pictures.values()) t.dispose()
      return []
    }
    const matched = placeOverrides(root, list, pictures, looks)
    if (matched.length > 0) console.info(`3D replay: overrides placed on material(s) ${matched.join(', ')}`)
    return matched
  } catch (err) {
    if (!signal?.aborted) console.warn('3D replay: overrides unreadable; the map keeps its own textures', err)
    return []
  }
}
