// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * textureArrayStore3d.ts — A SESSION'S TEXTURE ARRAYS, built from many materials' own 2D textures,
 * so one draw can read the textures of many meshes (`weaponMerge3d`).
 *
 * `place(texture)` returns the array and the layer holding `texture`'s pixels: an array per exact
 * group of the settings a sample depends on (`arrayKeyOf`: size, format and type, color space,
 * mip levels, wraps, filters, anisotropy, flip, premultiplication, alignment), so a layer samples
 * as the source texture does. The same texture is placed once.
 *
 * - A decoded image (a PNG map: an ImageBitmap, an image element, a canvas, or a DataTexture's
 *   bytes) goes to a `DataArrayTexture`: its pixels are copied with `texSubImage3D` under the
 *   unpack settings three uses for the source (flip, premultiplication, alignment, no color
 *   conversion), then the levels are generated with `generateMipmap`, as three does for the source.
 * - A GPU-compressed map (KTX2, transcoded) goes to a `CompressedArrayTexture` of its format,
 *   filled level by level from the source's `mipmaps` (no decode, no generated level).
 *
 * The arrays are allocated by three with nothing transferred (`dataReady` false, as
 * `layeredArrays3d` does) and filled by `flush`, which needs the renderer: the merged material
 * calls it at its compile and its meshes before each draw (a no-op once nothing is pending). An
 * array grows by reallocation (capacity doubled, every layer copied again from its source) and
 * the materials follow through the array's shared `uniform`; after the load (`TextureArrayStore.settle`)
 * a full array is left as is and the next layers go to a new one. Layers are never freed: the store
 * lives as long as something draws from it, and its sources stay the library's.
 *
 * Not placed (null: the caller keeps the mesh on its own draw): a texture whose pixels are not on
 * the CPU any more, a video, an uncompressed format other than RGBA bytes, an uncompressed texture
 * with its own levels or a custom internal format, a mipmapped filter without generated levels,
 * typed pixels with a flip or a premultiplication (WebGL refuses those for 3D uploads).
 */
import * as THREE from 'three'

import { noteTouched } from './flatDraw3d'

export type ArrayTexture = THREE.DataArrayTexture | THREE.CompressedArrayTexture

const FIRST_CAPACITY = 4

/** settledDepth: an array's layers at the load's end, its held layers and a quarter more (at least FIRST_CAPACITY more). */
export function settledDepth(held: number): number {
  return held + Math.max(FIRST_CAPACITY, Math.ceil(held / 4))
}

/** roomAfterSettle: a new array opened after the load, when its key's array is full: a quarter of that one's layers. */
export function roomAfterSettle(fullDepth: number): number {
  return Math.max(FIRST_CAPACITY, Math.ceil(fullDepth / 4))
}

const MIPMAPPED = new Set<THREE.TextureFilter>([
  THREE.NearestMipmapNearestFilter, THREE.NearestMipmapLinearFilter, THREE.LinearMipmapNearestFilter, THREE.LinearMipmapLinearFilter,
])

const isCompressed = (t: THREE.Texture): t is THREE.CompressedTexture => (t as THREE.CompressedTexture).isCompressedTexture === true

/** The decoded image kinds a 3D upload takes as they are (each guarded: none exist in node). */
function isImageSource(image: unknown): image is TexImageSource {
  if (!image || typeof image !== 'object') return false
  if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) return true
  if (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) return true
  if (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement) return true
  if (typeof OffscreenCanvas !== 'undefined' && image instanceof OffscreenCanvas) return true
  if (typeof ImageData !== 'undefined' && image instanceof ImageData) return true
  return false
}

/** typedPixels: a DataTexture's RGBA bytes, `width` x `height`, null for anything else. */
function typedPixels(image: unknown): { data: Uint8Array | Uint8ClampedArray; width: number; height: number } | null {
  const i = image as { data?: unknown; width?: unknown; height?: unknown } | null
  if (!i || typeof i.width !== 'number' || typeof i.height !== 'number') return null
  if (!(i.data instanceof Uint8Array || i.data instanceof Uint8ClampedArray)) return null
  if (i.data.length !== i.width * i.height * 4) return null
  return { data: i.data, width: i.width, height: i.height }
}

/** imageSize: the size three uploads a decoded image at (r170 `getDimensions`), null without pixels. */
function imageSize(image: unknown): { width: number; height: number } | null {
  if (typedPixels(image)) {
    const p = typedPixels(image) as { width: number; height: number }
    return { width: p.width, height: p.height }
  }
  if (!isImageSource(image)) return null
  if (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) {
    return { width: image.naturalWidth || image.width, height: image.naturalHeight || image.height }
  }
  const s = image as { width: number; height: number }
  if (!(s.width > 0 && s.height > 0)) return null
  return { width: s.width, height: s.height }
}

/** The sampling settings every array shares with each of its sources. */
function samplingKey(t: THREE.Texture): string {
  return [t.colorSpace, t.wrapS, t.wrapT, t.magFilter, t.minFilter, t.anisotropy, t.flipY, t.premultiplyAlpha, t.unpackAlignment].join('|')
}

/**
 * arrayKeyOf: the group of texture `t` (the array it can share), null when it cannot be placed
 * (see the file's head). Two textures with the same key sample alike from one array.
 */
export function arrayKeyOf(t: THREE.Texture): string | null {
  const any = t as THREE.Texture & { isDataArrayTexture?: boolean; isCompressedArrayTexture?: boolean; isData3DTexture?: boolean; isCubeTexture?: boolean; isVideoTexture?: boolean; isRenderTargetTexture?: boolean; isFramebufferTexture?: boolean; isDepthTexture?: boolean }
  if (any.isDataArrayTexture || any.isCompressedArrayTexture || any.isData3DTexture || any.isCubeTexture || any.isVideoTexture || any.isRenderTargetTexture || any.isFramebufferTexture || any.isDepthTexture) return null
  if (t.internalFormat !== null) return null
  if (isCompressed(t)) {
    const mips = t.mipmaps ?? []
    if (mips.length === 0) return null
    for (const m of mips) {
      const data = (m as THREE.CompressedTextureMipmap | undefined)?.data
      if (!data || !ArrayBuffer.isView(data) || data.byteLength === 0) return null
    }
    const first = mips[0] as THREE.CompressedTextureMipmap
    return `c|${t.format}|${t.type}|${first.width}x${first.height}|${mips.length}|${samplingKey(t)}`
  }
  if (t.format !== THREE.RGBAFormat || t.type !== THREE.UnsignedByteType) return null
  if (t.mipmaps && t.mipmaps.length > 0) return null
  if (MIPMAPPED.has(t.minFilter) && !t.generateMipmaps) return null
  const size = imageSize(t.image)
  if (!size) return null
  if (typedPixels(t.image) && (t.flipY || t.premultiplyAlpha)) return null
  return `u|${size.width}x${size.height}|${t.generateMipmaps}|${samplingKey(t)}`
}

/** One array: its sources, in layer order, and its current texture (in `uniform`). */
export class ArrayGroup {
  readonly id: number
  readonly key: string
  /** The array's sampler value, shared by every material reading it: it follows a reallocation. */
  readonly uniform: THREE.IUniform<ArrayTexture>
  readonly members: THREE.Texture[] = []
  /** The members copied into the current texture. */
  uploaded = 0
  /** The GPU refused it (a format it does not take, no handle): its readers fall back. */
  broken = false
  private capacity: number

  constructor(id: number, key: string, like: THREE.Texture, capacity = FIRST_CAPACITY) {
    this.id = id
    this.key = key
    this.capacity = capacity
    this.uniform = { value: arrayTexture(like, capacity) }
  }

  /** The layers the current texture holds. */
  get depth(): number {
    return this.capacity
  }

  /** Every layer holds a source: the next one reallocates, or opens a new array once settled (`TextureArrayStore.settle`). */
  get full(): boolean {
    return this.members.length >= this.capacity
  }

  /** add places `t` on the next layer, reallocating the array when it is full; returns its layer. */
  add(t: THREE.Texture): number {
    if (this.members.length >= this.capacity) this.grow(this.capacity * 2)
    this.members.push(t)
    return this.members.length - 1
  }

  /**
   * grow reallocates the array to `capacity` layers (more than it holds): the shared uniform takes
   * the new array and every layer is copied again at the next flush.
   */
  grow(capacity: number): void {
    if (capacity <= this.capacity) return
    this.resize(capacity)
  }

  /**
   * resize reallocates the array to `capacity` layers, at least the ones it holds (`settle` may
   * shrink one that grew past its room); every layer is copied again at the next flush.
   */
  resize(capacity: number): void {
    if (capacity < this.members.length || capacity === this.capacity || this.members.length === 0) return
    this.capacity = capacity
    const old = this.uniform.value
    this.uniform.value = arrayTexture(this.members[0], this.capacity)
    old.dispose()
    this.uploaded = 0
  }

  dispose(): void {
    this.uniform.value.dispose()
  }
}

/** arrayTexture: an empty array of `depth` layers in the settings of `like`, filled by `flush`. */
function arrayTexture(like: THREE.Texture, depth: number): ArrayTexture {
  let t: ArrayTexture
  if (isCompressed(like)) {
    const mips = like.mipmaps as THREE.CompressedTextureMipmap[]
    t = new THREE.CompressedArrayTexture(
      mips.map((m) => ({ data: new Uint8Array(0), width: m.width, height: m.height })),
      mips[0].width, mips[0].height, depth, like.format as THREE.CompressedPixelFormat, like.type,
    )
  } else {
    const size = imageSize(like.image) as { width: number; height: number }
    t = new THREE.DataArrayTexture(null, size.width, size.height, depth)
  }
  Object.assign(t, {
    colorSpace: like.colorSpace,
    wrapS: like.wrapS,
    wrapT: like.wrapT,
    magFilter: like.magFilter,
    minFilter: like.minFilter,
    anisotropy: like.anisotropy,
    generateMipmaps: isCompressed(like) ? false : like.generateMipmaps,
    flipY: like.flipY,
    premultiplyAlpha: like.premultiplyAlpha,
    unpackAlignment: like.unpackAlignment,
    format: like.format,
    type: like.type,
  })
  // three allocates the array with nothing transferred to it: `flush` copies the layers in.
  t.source.dataReady = false
  t.needsUpdate = true
  return t
}

/** A texture's place: its array and its layer there. */
export interface ArrayPlace {
  group: ArrayGroup
  layer: number
}

/**
 * The store's arrays (see the file's head). During the load an array grows by reallocation (one array
 * per key, so a weapon's or a body's maps share their arrays and merge into few draws). `settle`, at
 * the end of the load's warm-up, gives every array room for as many layers again and uploads it;
 * from then on a full array is left as is and the next texture of its key opens a new array, so a
 * flush after ready copies only the new layers. Grown in place after ready, the doubled array copied
 * every layer again from its source inside the draw that placed the new one: a weapon first held
 * after a seek re-uploaded the session's armor and weapon maps, 9.1 s of `compressedTexSubImage3D`
 * in one frame (05dfe4e9 on nit29, 2026-12-01).
 */
export class TextureArrayStore {
  /** Every array, in creation order. */
  private readonly groups: ArrayGroup[] = []
  /** The array of each key that takes new layers (its newest). */
  private readonly open = new Map<string, ArrayGroup>()
  private readonly places = new Map<THREE.Texture, ArrayPlace>()
  private pending = false
  /** Past the load (`settle`): a full array opens a new one instead of growing. */
  private settled = false

  /** place: texture `t`'s array and layer (placed on first request), null when it cannot be placed. */
  place(t: THREE.Texture): ArrayPlace | null {
    const key = arrayKeyOf(t)
    if (key === null) return null
    const known = this.places.get(t)
    // A texture whose settings changed since it was placed is placed again (its old layer stays).
    if (known && known.group.key === key) return known
    let group = this.open.get(key)
    if (!group || (group.full && this.settled)) {
      group = new ArrayGroup(this.groups.length, key, t, group ? roomAfterSettle(group.depth) : FIRST_CAPACITY)
      this.groups.push(group)
      this.open.set(key, group)
    }
    const place = { group, layer: group.add(t) }
    this.places.set(t, place)
    this.pending = true
    return place
  }

  /**
   * settle, at the end of the load (its warm-up, before ready): every array a key adds to is sized
   * to the layers it holds and a quarter more (`settledDepth`), the layers are copied (`flush`), and
   * from then on a full array opens a new one (see the class). The room is for the weapons first
   * held later in the film; one placed past it costs its own layers only. The doubling this replaces
   * left Live Fire's 256 x 256 array at 512 layers for 206 (rc.8, `theater.mjs heap gpu`,
   * 2026-12-08): about 200 MB of empty layers across the arrays.
   */
  settle(renderer: THREE.WebGLRenderer): void {
    for (const g of this.open.values()) {
      const capacity = settledDepth(g.members.length)
      if (capacity !== g.depth) { g.resize(capacity); this.pending = true }
    }
    this.settled = true
    this.flush(renderer)
  }

  /** Layers waiting for `flush`. */
  get dirty(): boolean {
    return this.pending
  }

  get arrayCount(): number {
    return this.groups.length
  }

  get layerCount(): number {
    let n = 0
    for (const g of this.groups) n += g.members.length
    return n
  }

  /** groupList: the arrays, in creation order (tests, the stats). */
  groupList(): ArrayGroup[] {
    return [...this.groups]
  }

  /**
   * flush copies every layer not yet in its array (all of them after a reallocation). A no-op
   * when nothing is pending: it runs before every merged draw.
   */
  flush(renderer: THREE.WebGLRenderer): void {
    if (!this.pending) return
    this.pending = false
    noteTouched()
    const gl = renderer.getContext() as WebGL2RenderingContext
    for (const g of this.groups) {
      if (g.broken || g.uploaded >= g.members.length) continue
      const texture = g.uniform.value
      renderer.initTexture(texture)
      const handle = (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture
      if (!handle) {
        console.warn('3D replay: texture array not allocated, its meshes keep their own draws', g.key)
        g.broken = true
        continue
      }
      renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, handle)
      try {
        if ((texture as THREE.CompressedArrayTexture).isCompressedArrayTexture) {
          if (!uploadCompressed(renderer, gl, texture as THREE.CompressedArrayTexture, g.members, g.uploaded)) g.broken = true
        } else uploadDecoded(gl, texture as THREE.DataArrayTexture, g.members, g.uploaded)
      } finally {
        renderer.state.unbindTexture()
      }
      g.uploaded = g.members.length
    }
  }

  dispose(): void {
    for (const g of this.groups) g.dispose()
    this.groups.length = 0
    this.open.clear()
    this.settled = false
    this.places.clear()
    this.pending = false
  }
}

/**
 * uploadDecoded copies members `from`.. into the bound array (level 0) under three's unpack
 * settings for the sources, then generates the levels when the filter reads them (three's
 * `generateMipmap` for the source, on the whole array).
 */
function uploadDecoded(gl: WebGL2RenderingContext, texture: THREE.DataArrayTexture, members: readonly THREE.Texture[], from: number): void {
  const { width, height } = texture.image
  for (let layer = from; layer < members.length; layer++) {
    const t = members[layer]
    const typed = typedPixels(t.image)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, typed ? false : t.flipY)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, typed ? false : t.premultiplyAlpha)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, t.unpackAlignment)
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
    if (typed) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, typed.data)
    else gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, t.image as TexImageSource)
  }
  if (texture.generateMipmaps && MIPMAPPED.has(texture.minFilter)) gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
}

/**
 * uploadCompressed copies members `from`.. into the bound compressed array, level by level, in
 * the GL format three allocated it with. False when the GPU has no such format.
 */
function uploadCompressed(
  renderer: THREE.WebGLRenderer, gl: WebGL2RenderingContext, texture: THREE.CompressedArrayTexture, members: readonly THREE.Texture[], from: number,
): boolean {
  const format = new THREE.WebGLUtils(gl, renderer.extensions).convert(texture.format, texture.colorSpace)
  if (format === null) {
    console.warn('3D replay: compressed format not supported by the GPU, its meshes keep their own draws', texture.format, texture.colorSpace)
    return false
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  const levels = texture.mipmaps?.length ?? 0
  for (let layer = from; layer < members.length; layer++) {
    const mipmaps = members[layer].mipmaps ?? []
    for (let level = 0; level < Math.min(levels, mipmaps.length); level++) {
      const m = mipmaps[level] as THREE.CompressedTextureMipmap
      gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, m.width, m.height, 1, format, m.data)
    }
  }
  return true
}
