// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * texelRelease3d.ts — THE MAP'S TEXTURE LEVELS LEAVE THE CPU ONCE THEY ARE ON THE GPU, AND COME
 * BACK FROM THE CACHED MAP FILE IF EVER NEEDED AGAIN.
 *
 * three keeps a compressed texture's levels (`mipmaps[i].data`) after uploading them: on Live Fire
 * High that was up to 2.3 GB of CPU copies of what the GPU already holds (rc.6, theater.mjs
 * retained, 2026-12-08). Each embedded KTX2 image of a map GLB records where its bytes are in the
 * served file (`TEXEL_SOURCE`, `DirectKtx2Images`); once the match is ready, every map texture
 * already uploaded drops its levels (`releaseUploadedTexels`). The level objects are shared by the
 * clones GLTFLoader hands out (`cloneShared`), so emptying them frees the bytes for all.
 *
 * The pictures the map's batches copy into texture arrays (glows, plain surfaces, decal prints) keep
 * their levels (`keepTexels`): the batches belong to one match's scene, and the next match on the
 * cached map builds them again from the same levels. Emptied, the arrays came up blank: on a
 * reopened Aquarius the wall stripes, signs, a lamp and a console screen were missing (2026-12-21).
 *
 * Nothing else is expected to upload a map texture again: the session renderer keeps its GPU copies,
 * a cached map is reattached as is, and a lost context reloads the page (`gpuRecovery3d`). If one does
 * (a texture's `needsUpdate`, a clone with another sampler), three uploads the empty levels, and the
 * texture's `onUpdate` (three calls it after each upload) fetches its bytes again with a Range
 * request, decodes them as at load, puts them back and uploads once more. The texture draws without
 * its picture for that moment; `window.__it3dTexelRestores` counts these, so a build shows any.
 */
import * as THREE from 'three'

import { resolve } from '@/lib/api/client'

/** userData key: the served file and the byte range of a texture's image (`DirectKtx2Images`). */
export const TEXEL_SOURCE = 'it3dTexelSource'

export interface TexelSource {
  path: string
  start: number
  length: number
}

/** Where a GLB's binary chunk data starts in the file: after the 12-byte header, the JSON chunk and the binary chunk's own 8-byte header. Null for a buffer that is not a GLB. */
export function glbBinStart(buffer: ArrayBuffer): number | null {
  if (buffer.byteLength < 20) return null
  const v = new DataView(buffer)
  if (v.getUint32(0, true) !== 0x46546c67) return null // 'glTF'
  return 12 + 8 + v.getUint32(12, true) + 8
}

type Mip = { data: ArrayBufferView; width: number; height: number }

interface Group {
  source: TexelSource
  mips: Mip[]
  textures: Set<THREE.Texture>
  restoring: Promise<void> | null
  /** The `releaseUploadedTexels` call that emptied the levels (`passes`). */
  pass: number
}

/** How many times `releaseUploadedTexels` has run: a group's `pass` names the run that emptied it. */
let passes = 0

const EMPTY = new Uint8Array(0)
/** Level sets a batch copies again at the next match (`keepTexels`), by their first level object. */
const kept = new WeakSet<object>()

/** keepTexels: `texture`'s levels (shared by its clones) stay on the CPU; see the header. */
export function keepTexels(texture: THREE.Texture): void {
  const first = (texture as THREE.CompressedTexture).mipmaps?.[0]
  if (first) kept.add(first)
}

/** Released level sets, by their first level object (shared by every clone of one image). */
const groups = new WeakMap<object, Group>()

/** How many released textures had to come back (window.__it3dTexelRestores). */
export const texelRestores = { count: 0 }
if (typeof window !== 'undefined') (window as unknown as { __it3dTexelRestores?: typeof texelRestores }).__it3dTexelRestores = texelRestores

/** The textures a material reads: its own texture properties and its uniforms' (`value`, or arrays of them). */
function texturesOf(material: THREE.Material, out: Set<THREE.Texture>): void {
  const add = (v: unknown) => {
    if (v && (v as THREE.Texture).isTexture) out.add(v as THREE.Texture)
    else if (Array.isArray(v)) for (const x of v) if (x && (x as THREE.Texture).isTexture) out.add(x as THREE.Texture)
  }
  for (const v of Object.values(material)) add(v)
  const uniforms = (material as THREE.ShaderMaterial).uniforms
  if (uniforms) for (const u of Object.values(uniforms)) add(u?.value)
}

/**
 * releaseUploadedTexels drops the CPU levels of every compressed texture under `root` that has a
 * recorded source and is already on the GPU in its current version. `reparse` decodes an image's
 * bytes as the load did (`parseKtx2Bytes`). Returns how many images and bytes were released,
 * and how many stay for the batches (`keepTexels`).
 */
export function releaseUploadedTexels(
  root: THREE.Object3D,
  renderer: Pick<THREE.WebGLRenderer, 'properties'>,
  reparse: (bytes: ArrayBuffer) => Promise<THREE.Texture>,
): { images: number; bytes: number; kept: { images: number; bytes: number } } {
  const textures = new Set<THREE.Texture>()
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material
    if (!m) return
    for (const x of Array.isArray(m) ? m : [m]) texturesOf(x, textures)
  })
  let images = 0
  let bytes = 0
  const stay = new Map<object, number>()
  const pass = ++passes
  for (const t of textures) {
    const source = t.userData?.[TEXEL_SOURCE] as TexelSource | undefined
    const mips = (t as THREE.CompressedTexture).mipmaps as Mip[] | undefined
    if (!source || !(t as THREE.CompressedTexture).isCompressedTexture || !mips?.length) continue
    const p = renderer.properties.get(t) as { __webglTexture?: unknown; __version?: number }
    if (!p.__webglTexture || p.__version !== t.version) continue
    if (kept.has(mips[0])) {
      stay.set(mips[0], mips.reduce((n, m) => n + (m.data?.byteLength ?? 0), 0))
      continue
    }
    let group = groups.get(mips[0])
    if (!group) {
      if (mips.every((m) => !m.data || m.data.byteLength === 0)) continue
      group = { source, mips: mips.slice(), textures: new Set(), restoring: null, pass }
      groups.set(mips[0], group)
      for (const m of group.mips) {
        bytes += m.data?.byteLength ?? 0
        m.data = EMPTY
      }
      images++
    }
    if (group.textures.has(t)) continue
    group.textures.add(t)
    const g = group
    const before = t.onUpdate
    t.onUpdate = () => {
      before?.call(t)
      if (g.mips[0].data === EMPTY) restore(g, reparse)
    }
    // A clone first seen on the GPU in a later run than the one that emptied its levels was
    // uploaded after they left (it was not on the GPU, or did not exist, then): what it holds is
    // the empty levels, and no further upload would call its `onUpdate`. Its bytes come back now.
    if (g.pass < pass && g.mips[0].data === EMPTY) restore(g, reparse)
  }
  return { images, bytes, kept: { images: stay.size, bytes: [...stay.values()].reduce((a, b) => a + b, 0) } }
}

/** restore fetches a released image's bytes again, decodes them, puts its levels back and uploads every texture of it once more. */
function restore(group: Group, reparse: (bytes: ArrayBuffer) => Promise<THREE.Texture>): void {
  if (group.restoring) return
  texelRestores.count++
  console.warn(`3D replay: a released map texture is uploaded again; its bytes come back from ${group.source.path} (${group.source.length} B)`)
  const { path, start, length } = group.source
  group.restoring = fetch(resolve(path), { headers: { Range: `bytes=${start}-${start + length - 1}` } })
    .then((r) => {
      if (r.status !== 206 && r.status !== 200) throw new Error(`HTTP ${r.status}`)
      return r.arrayBuffer()
    })
    .then((buf) => reparse(buf.byteLength === length ? buf : buf.slice(start, start + length)))
    .then((fresh) => {
      const levels = (fresh as THREE.CompressedTexture).mipmaps as Mip[]
      group.mips.forEach((m, i) => { m.data = levels[i]?.data ?? EMPTY })
      for (const t of group.textures) t.needsUpdate = true
    })
    .catch((err: unknown) => console.warn('3D replay: a released map texture could not come back', path, err))
    .finally(() => { group.restoring = null })
}
