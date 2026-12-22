// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** texelRelease3d: uploaded map texture levels leave the CPU, and come back by range when uploaded again. */
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'

import { batchAtlas } from './layeredArrays3d'
import { textureFacts } from './layeredMerge3d'
import { TEXEL_SOURCE, glbBinStart, releaseUploadedTexels, texelRestores } from './texelRelease3d'

afterEach(() => vi.unstubAllGlobals())

function compressed(bytes: number): THREE.CompressedTexture {
  const mips = [{ data: new Uint8Array(bytes), width: 4, height: 4 }, { data: new Uint8Array(bytes / 4), width: 2, height: 2 }]
  const t = new THREE.CompressedTexture(mips, 4, 4, THREE.RGBA_BPTC_Format)
  t.userData[TEXEL_SOURCE] = { path: '/api/matches/m/mesh.glb', start: 100, length: 64 }
  t.needsUpdate = true
  return t
}

const level = (t: THREE.Texture, i: number) => ((t as THREE.CompressedTexture).mipmaps as { data: ArrayBufferView }[])[i].data

const meshWith = (...maps: THREE.Texture[]) => {
  const root = new THREE.Group()
  for (const map of maps) root.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map })))
  return root
}

/** A renderer whose properties say every texture in `uploaded` is on the GPU in its current version. */
const rendererFor = (uploaded: THREE.Texture[]) => ({
  properties: { get: (t: THREE.Texture) => (uploaded.includes(t) ? { __webglTexture: {}, __version: t.version } : {}) },
}) as unknown as Pick<THREE.WebGLRenderer, 'properties'>

it('reads where a GLB binary chunk data starts', () => {
  const glb = new ArrayBuffer(40)
  const v = new DataView(glb)
  v.setUint32(0, 0x46546c67, true)
  v.setUint32(12, 16, true) // JSON chunk length
  expect(glbBinStart(glb)).toBe(12 + 8 + 16 + 8)
  expect(glbBinStart(new ArrayBuffer(40))).toBeNull()
})

it('drops the levels of an uploaded texture once, for every clone sharing them', () => {
  const t = compressed(64)
  const clone = t.clone()
  const out = releaseUploadedTexels(meshWith(t, clone), rendererFor([t, clone]), async () => t)
  expect(out).toEqual({ images: 1, bytes: 64 + 16, kept: { images: 0, bytes: 0 } })
  expect(level(t, 0).byteLength).toBe(0)
  expect(level(clone, 1).byteLength).toBe(0)
})

it('keeps a texture not on the GPU yet', () => {
  const t = compressed(64)
  expect(releaseUploadedTexels(meshWith(t), rendererFor([]), async () => t).images).toBe(0)
  expect(level(t, 0).byteLength).toBe(64)
})

it('a clone uploaded after its levels left gets them back at the next run', async () => {
  const t = compressed(64)
  const clone = t.clone()
  const fresh = compressed(64)
  ;(level(fresh, 0) as Uint8Array).fill(9)
  const fetchMock = vi.fn(async () => new Response(new ArrayBuffer(64), { status: 206 }))
  vi.stubGlobal('fetch', fetchMock)
  const root = meshWith(t, clone)
  // First run: only `t` is on the GPU; the levels both share are emptied.
  releaseUploadedTexels(root, rendererFor([t]), async () => fresh)
  expect(level(clone, 0).byteLength).toBe(0)
  expect(fetchMock).not.toHaveBeenCalled()
  // Second run: the clone has been uploaded since, with the empty levels.
  const before = clone.version
  releaseUploadedTexels(root, rendererFor([t, clone]), async () => fresh)
  await vi.waitFor(() => expect(clone.version).toBe(before + 1))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect((level(clone, 0) as Uint8Array)[0]).toBe(9)
})

it('an upload of a released texture fetches its bytes by range and uploads them again', async () => {
  const t = compressed(64)
  const fresh = compressed(64)
  ;(level(fresh, 0) as Uint8Array).fill(7)
  const reparse = vi.fn(async () => fresh)
  const fetchMock = vi.fn(async () => new Response(new ArrayBuffer(64), { status: 206 }))
  vi.stubGlobal('fetch', fetchMock)
  releaseUploadedTexels(meshWith(t), rendererFor([t]), reparse)
  const before = t.version
  const restores = texelRestores.count
  t.onUpdate?.()
  await vi.waitFor(() => expect(t.version).toBe(before + 1))
  expect((fetchMock.mock.calls[0] as unknown[])[1]).toEqual({ headers: { Range: 'bytes=100-163' } })
  expect((level(t, 0) as Uint8Array)[0]).toBe(7)
  expect(texelRestores.count).toBe(restores + 1)
  // Restored: a later upload fetches nothing.
  t.onUpdate?.()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

/** A renderer that records the bytes of each level copied into a texture array. */
function copyingRenderer(copied: number[]): THREE.WebGLRenderer {
  const gl = {
    pixelStorei: () => {},
    compressedTexSubImage3D: (...args: unknown[]) => copied.push((args[9] as ArrayBufferView).byteLength),
  }
  return {
    getContext: () => gl,
    initTexture: () => {},
    properties: { get: () => ({ __webglTexture: {} }) },
    state: { bindTexture: () => {}, unbindTexture: () => {} },
    extensions: { get: () => ({ COMPRESSED_RGBA_BPTC_UNORM_EXT: 1, COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT: 2 }) },
  } as unknown as THREE.WebGLRenderer
}

it('a cached map reopened copies its batched pictures again: their levels stay, the others leave', () => {
  const batched = compressed(64)
  const alone = compressed(64)
  const facts = textureFacts(batched)
  if (!facts) throw new Error('unreadable')
  const first = batchAtlas([batched], facts)
  first.upload(copyingRenderer([]))
  // The picture is also on the GPU by itself (drawn before the batch took it over), through a clone.
  const clone = batched.clone()
  const out = releaseUploadedTexels(meshWith(batched, clone, alone), rendererFor([batched, clone, alone]), async () => batched)
  expect(out).toEqual({ images: 1, bytes: 80, kept: { images: 1, bytes: 80 } })
  expect(level(alone, 0).byteLength).toBe(0)
  // The scene is released, the next match on the cached map builds the batch again.
  first.dispose()
  const copied: number[] = []
  const second = batchAtlas([batched], facts)
  second.upload(copyingRenderer(copied))
  expect(copied).toEqual([64, 16])
  second.dispose()
})

it('says so when a batch copies a picture whose levels already left', () => {
  const t = compressed(64)
  releaseUploadedTexels(meshWith(t), rendererFor([t]), async () => t)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const facts = textureFacts(t)
  if (!facts) throw new Error('unreadable')
  const atlas = batchAtlas([t], facts)
  const copied: number[] = []
  atlas.upload(copyingRenderer(copied))
  expect(copied).toEqual([])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 of 1'))
  warn.mockRestore()
  atlas.dispose()
})
