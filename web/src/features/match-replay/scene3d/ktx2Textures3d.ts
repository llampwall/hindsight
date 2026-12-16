// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * ktx2Textures3d.ts — GPU-compressed textures (KTX2, `KHR_texture_basisu`) in the map and Forge
 * variant GLBs.
 *
 * One `KTX2Loader` per renderer (`createKtx2Loader`, owned and released by the scene): it asks the
 * renderer which compressed formats the GPU takes, and its workers transcode each Basis texture to
 * one of them (BC7 / BC1 / BC3 on a desktop GPU). The Basis transcoder (three's
 * `examples/jsm/libs/basis`) is served by the app itself, never a CDN: the Vite plugin in
 * `vite.config.ts` serves it in development and writes it into the build's `assets/` folder, which
 * `tools/package.ps1` stages into the release.
 *
 * A GLB whose images are PNG loads as before: the KTX2 loader is only asked for an image that
 * declares `KHR_texture_basisu`.
 */
import * as THREE from 'three'
import type { GLTFLoader, GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

import { withMeshopt } from './meshoptGeometry3d'
import { measureSince, now } from './perf3d'
import { sharedLoad } from './sharedLoads3d'
import { TEXEL_SOURCE } from './texelRelease3d'

/** The folder that serves the Basis transcoder: the build's own assets, at the app's base URL. */
export const BASIS_TRANSCODER_PATH = `${import.meta.env.BASE_URL}assets/`

/** The two files `KTX2Loader` fetches from `BASIS_TRANSCODER_PATH` (see vite.config.ts). */
export const BASIS_TRANSCODER_FILES = ['basis_transcoder.js', 'basis_transcoder.wasm'] as const

/** What `KTX2Loader.detectSupport` reads from a WebGL renderer. */
export type Ktx2Renderer = Pick<THREE.WebGLRenderer, 'extensions'>

/**
 * ktx2WorkerCount sizes the KTX2 decode pool to the machine. three's `KTX2Loader` defaults to four
 * transcoding workers regardless of core count, which is a floor for a fast machine and a ceiling for
 * a slow one; here it is the logical cores minus two (the main thread and the headroom the OS keeps),
 * clamped to [2, 8]: a two-core machine keeps two workers and a many-core one does not flood the
 * page with transcoding workers.
 */
export function ktx2WorkerCount(): number {
  return Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 2))
}

/** createKtx2Loader builds the loader of one renderer, its formats chosen for that renderer's GPU. */
export function createKtx2Loader(renderer: Ktx2Renderer): KTX2Loader {
  return new KTX2Loader()
    .setTranscoderPath(BASIS_TRANSCODER_PATH)
    .setWorkerLimit(ktx2WorkerCount())
    .detectSupport(renderer as THREE.WebGLRenderer)
}

const MIPMAP_FILTERS = new Set<THREE.TextureFilter>([
  THREE.NearestMipmapNearestFilter, THREE.NearestMipmapLinearFilter, THREE.LinearMipmapNearestFilter, THREE.LinearMipmapLinearFilter,
])

/**
 * completeMips keeps a compressed texture without a mip chain drawable: GLTFLoader gives every
 * texture the sampler's filter (a mipmapped one by default), and a compressed texture cannot have
 * its levels generated, so a single-level one would sample black. It then reads its one level.
 */
export function completeMips(texture: THREE.Texture): void {
  if (!(texture as THREE.CompressedTexture).isCompressedTexture) return
  if ((texture.mipmaps?.length ?? 0) > 1 || !MIPMAP_FILTERS.has(texture.minFilter)) return
  const nearest = texture.minFilter === THREE.NearestMipmapNearestFilter || texture.minFilter === THREE.NearestMipmapLinearFilter
  texture.minFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter
}

/**
 * CompressedMips: the GLTFLoader plugin that runs `completeMips` on every texture the parser makes.
 * `loadTextureImage` is the parser step every glTF texture goes through, KTX2 or not; it applies the
 * sampler last, so the check wraps it (it resolves null for an image that failed to load).
 */
class CompressedMips implements GLTFLoaderPlugin {
  readonly name = 'IT3D_compressed_mips'
  private readonly parser: GLTFParser
  constructor(parser: GLTFParser) {
    this.parser = parser
  }

  beforeRoot(): null {
    const parser = this.parser
    const load = parser.loadTextureImage.bind(parser)
    parser.loadTextureImage = (textureIndex, sourceIndex, loader) => load(textureIndex, sourceIndex, loader).then((t) => {
      if (t) completeMips(t)
      return t
    })
    return null
  }
}

/** The KTX2 vkFormats of the game's own blocks a map GLB carries (himap blocs_bc.go). */
const VK_BC5_SNORM = 142
const VK_BC7_UNORM = 145
const VK_BC7_SRGB = 146

/**
 * bcTexture reads a KTX2 file of the game's own blocks (himap blocs_bc.go: BC7 color maps, signed
 * BC5 normal maps, no supercompression) as a compressed texture of the same format: nothing to
 * transcode, the levels are the file's bytes (views on `bytes`, largest first). Null for any other
 * KTX2 (a Basis file, for the KTX2 loader). three's KTX2 loader would reject these formats.
 */
export function bcTexture(bytes: ArrayBuffer): THREE.CompressedTexture | null {
  if (bytes.byteLength < 80) return null
  const v = new DataView(bytes)
  const vk = v.getUint32(12, true)
  if (vk !== VK_BC5_SNORM && vk !== VK_BC7_UNORM && vk !== VK_BC7_SRGB) return null
  if (v.getUint32(44, true) !== 0) return null // supercompressed: not written by himap
  const width = v.getUint32(20, true)
  const height = v.getUint32(24, true)
  const levels = Math.max(1, v.getUint32(40, true))
  if (bytes.byteLength < 80 + 24 * levels) return null
  const mipmaps: THREE.CompressedTextureMipmap[] = []
  for (let i = 0; i < levels; i++) {
    const offset = Number(v.getBigUint64(80 + 24 * i, true))
    const length = Number(v.getBigUint64(88 + 24 * i, true))
    if (offset + length > bytes.byteLength) return null
    mipmaps.push({ data: new Uint8Array(bytes, offset, length), width: Math.max(1, width >> i), height: Math.max(1, height >> i) })
  }
  const format = vk === VK_BC5_SNORM ? THREE.SIGNED_RED_GREEN_RGTC2_Format : THREE.RGBA_BPTC_Format
  const texture = new THREE.CompressedTexture(mipmaps, width, height, format, THREE.UnsignedByteType)
  texture.colorSpace = vk === VK_BC7_SRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace
  texture.minFilter = levels > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return texture
}

/** isSignedNormal: the texture is a signed two-channel normal map (`bcTexture`'s BC5): its samples
 *  run -1..1, the layered shaders remap them to the 0..1 convention of the encoded maps. */
export function isSignedNormal(texture: THREE.Texture | null | undefined): boolean {
  return texture?.format === THREE.SIGNED_RED_GREEN_RGTC2_Format
}

/**
 * parseKtx2Bytes decodes one embedded KTX2 image as the load does (`countedBy`'s `parseBytes`,
 * uncounted): the game's own blocks read straight, a Basis file through `ktx2`. For a released map
 * texture that has to come back (`texelRelease3d`).
 */
export function parseKtx2Bytes(ktx2: KTX2Loader, bytes: ArrayBuffer): Promise<THREE.CompressedTexture> {
  const bc = bcTexture(bytes)
  if (bc) return Promise.resolve(bc)
  return new Promise<THREE.CompressedTexture>((resolve, reject) => {
    ktx2.parse(bytes, (texture) => resolve(texture as THREE.CompressedTexture), reject)
  })
}

/** Where a GLB's bytes come from, for its images' `TEXEL_SOURCE` (`texelRelease3d`). */
export interface GlbOrigin {
  /** The served path the GLB was fetched from. */
  path: string
  /** Where its binary chunk data starts in the file (`glbBinStart`). */
  binStart: number
}

/** The loader GLTFLoader is handed for KTX2 images: `load` for an image behind a URL (what
 *  GLTFLoader calls), `parseBytes` for one embedded in the GLB (what `DirectKtx2Images` calls). */
interface ImageLoader extends Pick<KTX2Loader, 'load'> {
  parseBytes(bytes: ArrayBuffer): Promise<THREE.CompressedTexture>
}

/** The KTX2 images behind a URL in flight or recently transcoded, per KTX2 loader (one per
 *  renderer: its formats are that GPU's), by URL (`sharedLoad`: its lifetime). */
const sharedKtx2 = new WeakMap<KTX2Loader, Map<string, Promise<THREE.CompressedTexture>>>()

/**
 * sharedKtx2Image: the transcoded image at `url`, fetched and transcoded once for every GLB parser
 * that asks for it (GLTFLoader's own `sourceCache` is per parser, so two loaders of the same
 * first-person texture transcoded it twice). The texture it resolves is never handed out: callers
 * take a `cloneShared` of it.
 */
function sharedKtx2Image(ktx2: KTX2Loader, url: string): Promise<THREE.CompressedTexture> {
  let byUrl = sharedKtx2.get(ktx2)
  if (!byUrl) sharedKtx2.set(ktx2, byUrl = new Map())
  return sharedLoad(byUrl, url, () => {
    const start = now()
    return new Promise<THREE.CompressedTexture>((resolve, reject) => {
      ktx2.load(url, (texture) => {
        measureSince('ktx2', start)
        resolve(texture as THREE.CompressedTexture)
      }, undefined, reject)
    })
  })
}

/**
 * cloneShared: a texture of its own for one caller (GLTFLoader sets its name, flipY, sampler and
 * color space on what it is handed) that shares `texture`'s `source`, so three uploads the texels
 * once per sampler setting (WebGLTextures keys its GL textures by source, and by the sampler, and
 * counts their users: disposing one clone frees the GL texture only when no other clone of the same
 * source and sampler uses it). `clone` marks the shared source changed, which would send the same
 * texels to the GPU again for every later clone; the source's version is put back.
 */
export function cloneShared<T extends THREE.Texture>(texture: T): T {
  const version = texture.source.version
  const copy = texture.clone() as T
  copy.source.version = version
  return copy
}

/** Test hook: forget every shared KTX2 image of `ktx2`. */
export function resetSharedKtx2(ktx2: KTX2Loader): void {
  sharedKtx2.delete(ktx2)
}

/**
 * countedBy hands `ktx2`'s images to GLTFLoader counted by `manager` from request to transcoded
 * texture, as the PNG images are counted (the loading bar's `materials` step). The shared loader
 * keeps its own manager: the map and the variant layer each count their own images. An image
 * behind a URL is fetched and transcoded once for every caller (`sharedKtx2Image`); each caller
 * still counts it as its own item.
 */
function countedBy(ktx2: KTX2Loader, manager: THREE.LoadingManager): ImageLoader {
  let embedded = 0
  return {
    load(url, onLoad, _onProgress, onError) {
      manager.itemStart(url)
      sharedKtx2Image(ktx2, url).then((texture) => {
        manager.itemEnd(url)
        onLoad(cloneShared(texture))
      }, (err: unknown) => {
        manager.itemError(url)
        manager.itemEnd(url)
        onError?.(err)
      })
    },
    parseBytes(bytes) {
      // The game's own blocks need no transcoder (and the KTX2 loader would reject them).
      const bc = bcTexture(bytes)
      if (bc) return Promise.resolve(bc)
      const item = `ktx2-embedded:${embedded++}`
      manager.itemStart(item)
      const start = now()
      return new Promise<THREE.CompressedTexture>((resolve, reject) => {
        ktx2.parse(bytes, (texture) => {
          measureSince('ktx2', start)
          manager.itemEnd(item)
          resolve(texture as THREE.CompressedTexture)
        }, (err: unknown) => {
          manager.itemError(item)
          manager.itemEnd(item)
          reject(err)
        })
      })
    },
  }
}

/**
 * DirectKtx2Images: the GLTFLoader plugin that hands each KTX2 image embedded in the GLB (an image
 * read from a buffer view) to the KTX2 loader as its bytes. GLTFLoader's own path copies the bytes
 * into a Blob, makes an object URL and has the loader fetch it back: thousands of blobs at once on
 * a large map (Streets High: 2349 images, 803 MB), past the browser's blob storage limit when it
 * cannot page blobs to disk (`net::ERR_BLOB_OUT_OF_MEMORY`, the textures then missing), and two
 * extra copies of every image. The result is the same texture GLTFLoader's path makes: cached per
 * image (a second use is a clone), the image's extras in userData, its MIME type recorded. An image
 * behind a URI, or one for another loader, takes GLTFLoader's own path.
 */
class DirectKtx2Images implements GLTFLoaderPlugin {
  readonly name = 'IT3D_direct_ktx2_images'
  private readonly parser: GLTFParser
  private readonly images: ImageLoader
  private readonly origin: GlbOrigin | null
  constructor(parser: GLTFParser, images: ImageLoader, origin: GlbOrigin | null) {
    this.parser = parser
    this.images = images
    this.origin = origin
  }

  beforeRoot(): null {
    const parser = this.parser as GLTFParser & { sourceCache: Record<number, Promise<THREE.Texture>> }
    const images = this.images
    const origin = this.origin
    const load = parser.loadImageSource.bind(parser)
    parser.loadImageSource = (sourceIndex, loader) => {
      const def = (parser.json.images as Array<{ bufferView?: number; mimeType?: string; extras?: unknown }> | undefined)?.[sourceIndex]
      if ((loader as unknown) !== images || def?.bufferView === undefined) return load(sourceIndex, loader)
      const cached = parser.sourceCache[sourceIndex]
      if (cached !== undefined) return cached.then((t) => t.clone())
      // The buffer view is its own copy (GLTFLoader slices it) and is read once: the transcoder
      // worker may take it.
      const promise = parser.getDependency('bufferView', def.bufferView).then((bytes: ArrayBuffer) => images.parseBytes(bytes)).then((texture) => {
        if (def.extras && typeof def.extras === 'object') Object.assign(texture.userData, def.extras)
        texture.userData.mimeType = def.mimeType ?? 'image/ktx2'
        // Where its bytes are in the served file, so its levels may leave the CPU once uploaded.
        const view = (parser.json.bufferViews as Array<{ buffer?: number; byteOffset?: number; byteLength: number }> | undefined)?.[def.bufferView as number]
        if (origin && view && (view.buffer ?? 0) === 0) {
          texture.userData[TEXEL_SOURCE] = { path: origin.path, start: origin.binStart + (view.byteOffset ?? 0), length: view.byteLength }
        }
        return texture as THREE.Texture
      })
      parser.sourceCache[sourceIndex] = promise
      return promise
    }
    return null
  }
}

/**
 * withKtx2 lets `loader` read compressed geometry (`withMeshopt`) and KTX2 images through `ktx2` (the renderer's loader, `createKtx2Loader`),
 * counted by `loader`'s manager. Without one, the GLB loads as before (an image that only exists as
 * KTX2 then has no texture). Returns `loader`.
 */
export function withKtx2(loader: GLTFLoader, ktx2: KTX2Loader | null, origin: GlbOrigin | null = null): GLTFLoader {
  // The same GLBs carry compressed geometry (build format 3): every caller reads it.
  withMeshopt(loader)
  if (!ktx2) return loader
  // GLTFLoader only calls `load` on it (GLTFParser.loadImageSource); embedded images go through
  // `parseBytes` (DirectKtx2Images).
  const images = countedBy(ktx2, loader.manager)
  return loader
    .setKTX2Loader(images as unknown as KTX2Loader)
    .register((parser) => new CompressedMips(parser))
    .register((parser) => new DirectKtx2Images(parser, images, origin))
}

/**
 * releaseTexels drops the CPU copy of a compressed texture's levels (the copy three keeps to upload
 * it), once it is on the GPU elsewhere (a merged texture array) and no material reads the texture.
 */
export function releaseTexels(texture: THREE.Texture): void {
  if ((texture as THREE.CompressedTexture).isCompressedTexture) texture.mipmaps = []
}
