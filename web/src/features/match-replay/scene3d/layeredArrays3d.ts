// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * layeredArrays3d.ts — THE TEXTURE ARRAYS AND SHADER OF MERGED LAYERED MATERIALS.
 *
 * `LayeredAtlas` carries the arrays (one per size and settings, see `planArrays`) and the
 * parameter texture (one row of ROW_TEXELS texels per composition, see `packRow`). The arrays
 * receive their images at a merged material's first compile, the only point that has the
 * renderer: three allocates each array with no transfer (`dataReady` false), then each decoded
 * image is copied into it with `texSubImage3D` and mip levels are generated once per array. The
 * maps of a KTX2 GLB are GPU-compressed: their arrays are compressed arrays of the same format,
 * filled level by level with `compressedTexSubImage3D` (the levels come from the file, none are
 * generated).
 *
 * The merged shader is the layers' own (`LAYER_COMPOSE`), its uniforms replaced by the vertex's
 * row (`cRow`) read from the parameter texture, its maps by an array chosen by slot. A
 * triangle's three vertices carry the same row (`assignVertexRows`): the row travels through an
 * ordinary, rounded varying: a `flat` varying follows the last-vertex convention, which ANGLE's
 * D3D backend may have to emulate. Which array is chosen changes from one triangle to the next
 * within the same draw: the samples take explicit derivatives, computed outside any branch.
 */
import * as THREE from 'three'

import { isSignedNormal, releaseTexels } from './ktx2Textures3d'
import { LAYER_COMPOSE, LAYER_CUT_ALPHA, LAYER_INJECTIONS, LAYER_ROWS, LAYER_STRETCH_VERTEX, LAYER_VERTEX_HEAD, MAX_LAYERS } from './layeredMaterial'
import { CHANNEL_STRIDE, CLIP_TEXEL, WET_HEIGHT_TEXEL, WET_HXFORM_TEXEL, COH_BASE_TEXEL, COH_TEXEL, COH_XFORM_TEXEL, CTL_UV2_TEXEL, CTL_UV2_XFORM_TEXEL, GLOW_TEXEL, HEAD_TEXEL, KEEP_METAL_TEXEL, KEEP_ROUGH_TEXEL, MACRO_CTL_K_TEXEL, MACRO_CTL_TEXEL, MACRO_CTL_XFORM_TEXEL, METER_GLOW_TEXEL, ROW_TEXELS, SAMPLE_ROLES, SLOT_TEXEL, WET_MXFORM_TEXEL, WET_NXFORM_TEXEL, WET_PUDDLE_TEXEL, WET_SLOT_TEXEL, WET_TEXEL, WET_TINT_TEXEL, type PlannedArray, type RoleArrays, type SampleRole } from './layeredPlan3d'
import { LEVEL_HEIGHT_GLSL } from './levelHeight3d'
import { keepTexels } from './texelRelease3d'
import { MAP_SHADOW_GATE, MAP_TERM_UNIFORMS, MAP_TERMS_HEAD } from './mapTerms3d'

/** The `userData` key that flags a merged material (probe copies included, which share it). */
const MERGED_KEY = 'layersMerged'

/**
 * The alpha test of a cut merged material (`mergedMaterial` with a cut): each row's own threshold
 * is folded into the alpha it hands three.js (`mergedCutAlpha`), so one material serves rows of
 * different thresholds and stays a plain `alphaTest` cutout for every pass that knows one.
 */
export const MERGED_CUT_TEST = 0.5

/**
 * wetnessTerms: the wet and puddle factors applyWetness draws (3e65bef5 program 5a2835fa
 * %1056-%1098), for a water height `h` (sat(offset + mask red)), the water's own height `wetH`,
 * the blend's previous height term `prev` (influence x (running height - 0.5)), the wet contrast
 * `c`, the puddle offset `po` and the puddle contrast `pc`. The reference the shader is tested
 * against; the viewer does not call it.
 */
export function wetnessTerms(h: number, wetH: number, prev: number, c: number, po: number, pc: number): { wet: number; puddle: number } {
  const sat = (x: number) => Math.min(1, Math.max(0, x))
  const dry = 1 - sat(2 * h)
  const ov = sat(dry <= 0.5 ? 2 * dry * wetH : 1 - 2 * (1 - dry) * (1 - wetH))
  const wet = sat((1 - ov * (0.5 + prev)) * (1 - ov) * (1 + 10 * c) - 5 * c)
  const raw = sat(-1.5 + wetH - prev + 3 * sat((h - po) / Math.max(po, 1e-4)))
  return { wet, puddle: sat(raw * (1 + 10 * pc) - 5 * pc) }
}

/** The merged alpha line, in place of the per-material shader's (LAYER_CUT_ALPHA). */
const MERGED_CUT_ALPHA = 'diffuseColor.a = mergedCutAlpha();'

/**
 * The `userData` key that flags a map whose image, copied into a texture array, is held by no
 * kept material: `LayeredAtlas.upload` closes the image after the copy, and only then.
 */
export const IMAGE_LIBEREE = 'imageReleased'

/**
 * The atlases that will still copy a map (made, not yet uploaded). A map can be in two: a map's
 * structure and its instanced nodes each get a merge of their own (`mapModel`), and their layered
 * materials share maps (Live Fire: every map of the sandbags' and crates' instanced materials is a
 * structure map too). The first upload must not free a map the second has yet to copy: the second
 * copied nothing and those layers drew black (Live Fire on Batch R, 2026-12-05).
 */
const pendingCopies = new WeakMap<THREE.Texture, number>()

/** copied: one atlas has copied (or dropped) `texture`; frees its pixels when it was the last and no material holds it. */
function copied(texture: THREE.Texture): void {
  const left = (pendingCopies.get(texture) ?? 1) - 1
  if (left > 0) {
    pendingCopies.set(texture, left)
    return
  }
  pendingCopies.delete(texture)
  if (texture.userData[IMAGE_LIBEREE]) releaseImage(texture)
}

/**
 * releaseImage frees the CPU copy of `texture`'s pixels, once: an ImageBitmap is closed, a
 * compressed (KTX2) texture's levels are dropped.
 */
function releaseImage(texture: THREE.Texture): void {
  const image = texture.image as ImageBitmap | null | undefined
  if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
    image.close()
    texture.image = null
  }
  releaseTexels(texture)
}

/** A merged array: decoded images (PNG maps) or encoded levels (KTX2 maps, GPU-compressed). */
type ArrayTexture = THREE.DataArrayTexture | THREE.CompressedArrayTexture

const isCompressed = (t: THREE.Texture): t is THREE.CompressedTexture => (t as THREE.CompressedTexture).isCompressedTexture === true

/** isMergedMaterial: the material is a merged layered material (`mergedMaterial`) or one of its copies. */
export function isMergedMaterial(material: THREE.Material | THREE.Material[]): material is THREE.MeshStandardMaterial {
  return !Array.isArray(material) && material.userData?.[MERGED_KEY] === true
}

function arrayTexture(plan: PlannedArray<THREE.Texture>): ArrayTexture {
  const like = plan.members[0]
  const depth = plan.members.length
  // A compressed map cannot be decoded nor have levels generated: its array takes the same format
  // and as many levels (the plan groups by both), allocated empty, filled by `upload`.
  const t = isCompressed(like)
    ? new THREE.CompressedArrayTexture(
      (like.mipmaps ?? []).map((m) => ({ data: new Uint8Array(0), width: m.width, height: m.height })),
      plan.width, plan.height, depth, like.format, like.type,
    )
    : new THREE.DataArrayTexture(null, plan.width, plan.height, depth)
  Object.assign(t, {
    colorSpace: like.colorSpace,
    wrapS: like.wrapS,
    wrapT: like.wrapT,
    magFilter: like.magFilter,
    minFilter: like.minFilter,
    anisotropy: like.anisotropy,
    generateMipmaps: like.generateMipmaps,
    flipY: like.flipY,
    premultiplyAlpha: like.premultiplyAlpha,
    unpackAlignment: like.unpackAlignment,
    format: like.format,
    type: like.type,
  })
  // three allocates the array with nothing transferred to it: `upload` copies the images into it.
  t.source.dataReady = false
  t.needsUpdate = true
  return t
}

const MIPMAPPED = new Set<THREE.TextureFilter>([
  THREE.NearestMipmapNearestFilter, THREE.NearestMipmapLinearFilter, THREE.LinearMipmapNearestFilter, THREE.LinearMipmapLinearFilter,
])

/** uploadDecoded copies decoded images (PNG maps) into the bound array, then generates its levels. */
function uploadDecoded(gl: WebGL2RenderingContext, texture: THREE.DataArrayTexture, members: readonly THREE.Texture[]): void {
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, texture.flipY)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, texture.premultiplyAlpha)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, texture.unpackAlignment)
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
  const { width, height } = texture.image
  members.forEach((t, layer) => {
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, t.image as TexImageSource)
  })
  if (texture.generateMipmaps && MIPMAPPED.has(texture.minFilter)) gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
}

/**
 * uploadCompressed copies each member's encoded levels (KTX2 maps, transcoded) into the bound
 * compressed array, level by level, in the array's GL format: the one three allocated it with
 * (its format and color space). Compressed uploads take no flip nor premultiplication.
 */
function uploadCompressed(
  renderer: THREE.WebGLRenderer, gl: WebGL2RenderingContext, texture: THREE.CompressedArrayTexture, members: readonly THREE.Texture[],
): void {
  const format = new THREE.WebGLUtils(gl, renderer.extensions).convert(texture.format, texture.colorSpace)
  if (format === null) {
    console.warn('3D replay: compressed format not supported by the GPU, layers array left empty', texture.format, texture.colorSpace)
    return
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  const levels = texture.mipmaps?.length ?? 0
  // Levels that left the CPU (`texelRelease3d`) would be refused by GL without a word: the layer stays blank.
  const blank = members.filter((t) => !t.mipmaps?.length || (t.mipmaps[0] as THREE.CompressedTextureMipmap).data.byteLength === 0).length
  if (blank > 0) console.warn(`3D replay: ${blank} of ${members.length} pictures of a ${texture.image.width}x${texture.image.height} texture array have no levels left to copy; they draw blank`)
  members.forEach((t, layer) => {
    const mipmaps = t.mipmaps ?? []
    for (let level = 0; level < Math.min(levels, mipmaps.length); level++) {
      const m = mipmaps[level] as THREE.CompressedTextureMipmap
      if (m.data.byteLength === 0) continue
      gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, m.width, m.height, 1, format, m.data)
    }
  })
}

/** A map's merged layers: texture arrays and parameter texture. */
export class LayeredAtlas {
  readonly arrays: ArrayTexture[]
  readonly params: THREE.DataTexture
  private pending: readonly (readonly THREE.Texture[])[] | null
  /** Duration of the image transfer (ms), null until it has happened. */
  uploadMs: number | null = null

  /** The arrays each kind of read reaches (`roleArrays`); a role left out reads every array. */
  readonly roles: RoleArrays

  /** `rows`: `rowCount` rows of ROW_TEXELS RGBA texels (see `packRow`). */
  constructor(arrays: readonly PlannedArray<THREE.Texture>[], rows: Float32Array<ArrayBuffer>, rowCount: number, roles: RoleArrays = {}) {
    this.roles = roles
    this.arrays = arrays.map(arrayTexture)
    this.pending = arrays.map((a) => a.members)
    for (const t of this.members()) pendingCopies.set(t, (pendingCopies.get(t) ?? 0) + 1)
    this.params = new THREE.DataTexture(rows, ROW_TEXELS, rowCount, THREE.RGBAFormat, THREE.FloatType)
    this.params.needsUpdate = true
  }

  /** The maps still to copy, each once. */
  private members(): Set<THREE.Texture> {
    return new Set((this.pending ?? []).flat())
  }

  /** The textures to release with the map. */
  get textures(): THREE.Texture[] {
    return [...this.arrays, this.params]
  }

  /**
   * upload copies the images into the arrays, once. The transfer settings are those three sets
   * for each source map (flip, premultiplication, alignment; no color conversion: sRGB and
   * linear share the working space's primaries). A compressed array receives each map's
   * encoded levels as they are (no decode, no generated levels).
   */
  upload(renderer: THREE.WebGLRenderer): void {
    const pending = this.pending
    if (!pending) return
    const members = this.members()
    this.pending = null
    const start = performance.now()
    const gl = renderer.getContext() as WebGL2RenderingContext
    this.arrays.forEach((texture, a) => {
      renderer.initTexture(texture)
      const handle = (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture
      if (!handle) {
        console.warn('3D replay: layers texture array not allocated', texture.image.width, texture.image.height)
        return
      }
      renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, handle)
      if (isCompressed(texture)) uploadCompressed(renderer, gl, texture, pending[a])
      else uploadDecoded(gl, texture, pending[a])
      renderer.state.unbindTexture()
    })
    // The copied images no material reads are closed once no other atlas has them to copy (see IMAGE_LIBEREE).
    for (const t of members) copied(t)
    this.uploadMs = performance.now() - start
  }

  dispose(): void {
    // Never uploaded: its maps no longer wait on it.
    const members = this.members()
    this.pending = null
    for (const t of members) copied(t)
    for (const t of this.textures) t.dispose()
  }
}

/**
 * batchAtlas: one array of `pictures` (one layer each) for a batch that lives with one match's
 * scene (`glowBatch3d`, `plainBatch3d`, `decalBatch3d`). The next match on the cached map builds it
 * again from the same pictures, so their levels stay on the CPU (`keepTexels`). Its one-row
 * parameter texture is unused (never bound).
 */
export function batchAtlas(pictures: readonly THREE.Texture[], facts: { width: number; height: number; settings: string }): LayeredAtlas {
  for (const t of pictures) keepTexels(t)
  const plan: PlannedArray<THREE.Texture> = { width: facts.width, height: facts.height, settings: facts.settings, members: [...pictures] }
  return new LayeredAtlas([plan], new Float32Array(ROW_TEXELS * 4), 1)
}

const VERTEX_HEAD = /* glsl */ `${LAYER_VERTEX_HEAD}
attribute float cRow;
varying float vRow;`

/**
 * signedArrays: which of `atlas`'s arrays hold signed normal maps (the game's BC5, `isSignedNormal`),
 * as a key part ('' when none) and per array.
 */
export function signedArrays(atlas: LayeredAtlas): { key: string; signed: boolean[] } {
  const signed = atlas.arrays.map((t) => isSignedNormal(t))
  return { key: signed.some(Boolean) ? `-s${signed.map((s) => (s ? 1 : 0)).join('')}` : '', signed }
}

/** The GLSL suffix of each role's sampling functions (`fromArrayC`, `layerSampleOnK`...). */
/**
 * RowFeature: a layer feature few rows have, compiled only into the program of the surfaces that need
 * it: the Forge style chain, the wetness layer, the base layer's second control map. A program holds
 * registers for the code it carries whether or not a pixel runs it, and the card then keeps fewer
 * pixels in flight: without these three the merged shading costs 15% less (Live Fire, RTX 3090,
 * 2026-12-24).
 */
export type RowFeature = 'forge' | 'wet' | 'crossControl'
export const ROW_FEATURES: readonly RowFeature[] = ['forge', 'wet', 'crossControl']
/**
 * withoutFeatures: the cache key of the program that draws a merged material's rows without a rare feature
 * (`mergedMaterial`'s key and settings, its feature part left out); null for a key that has none.
 */
export function withoutFeatures(cacheKey: string): string | null {
  const at = cacheKey.replace(FEATURE_KEY, '$1')
  return at === cacheKey ? null : at
}
const FEATURE_KEY = new RegExp(`(layers-arrays-v[^|,]*?)-f(?:${ROW_FEATURES.join('|')})(?:\\.(?:${ROW_FEATURES.join('|')}))*`, 'g')
const FEATURE_DEFINE: Record<RowFeature, string> = { forge: 'LAYER_FORGE', wet: 'LAYER_WET', crossControl: 'LAYER_CROSS_CONTROL' }

const ROLE_SUFFIX: Record<SampleRole, string> = { color: 'C', normal: 'N', control: 'K', mask: 'M', coh: 'H', wetMask: 'W', wetNormal: 'R' }

/**
 * roleSampling: one role's sampling functions, choosing among the arrays `ids` only. `fromArray`
 * reads the map at slot (array + CHANNEL_STRIDE x Channels, layer) in the channel order of its use
 * (`channels`, LAYER_COMPOSE), a negative array meaning no map; `layerSample` on the layers'
 * coordinates; `layerSampleOn` on the mask's for a map flagged 2 (see atOn). An array outside
 * `ids` reads 0, as no map: the merge puts every slot of the role in `ids` (`roleArrays`).
 */
function roleSampling(s: string, ids: readonly number[], signed: readonly boolean[]): string {
  const branches = ids.map((a) => signed[a]
    ? `  if (a == ${a}) return textureGrad(uArr${a}, p, dx, dy) * vec4(0.5, 0.5, 1.0, 1.0) + vec4(0.5, 0.5, 0.0, 0.0);`
    : `  if (a == ${a}) return textureGrad(uArr${a}, p, dx, dy);`).join('\n')
  return /* glsl */ `vec4 arraySample${s}(int a, vec3 p, vec2 dx, vec2 dy) {
${branches}
  return vec4(0.0);
}
vec4 fromArray${s}(vec2 slot, vec2 uv, vec2 dx, vec2 dy) {
  if (slot.x < 0.0) return vec4(0.0);
  int code = int(slot.x + 0.5);
  return channels(arraySample${s}(code % ${CHANNEL_STRIDE}, vec3(uv, slot.y), dx, dy), code / ${CHANNEL_STRIDE});
}
vec4 layerSample${s}(vec2 slot, vec4 xf) { return fromArray${s}(slot, at(xf), gDx * xf.xy, gDy * xf.xy); }
vec4 layerSampleOn${s}(vec2 slot, vec4 xf, float on) {
  return on > 1.5 ? fromArray${s}(slot, atOn(xf, on), gMx * xf.xy, gMy * xf.xy) : layerSample${s}(slot, xf);
}`
}

/** rolesKey: the program cache key part of `atlas`'s role arrays ('' when every role reads every array). */
function rolesKey(atlas: LayeredAtlas): string {
  const parts = SAMPLE_ROLES.filter((r) => atlas.roles[r]).map((r) => `${ROLE_SUFFIX[r]}${(atlas.roles[r] ?? []).join('.')}`)
  return parts.length > 0 ? `-r${parts.join('')}` : ''
}

/**
 * fragmentHead: the merged shader's declarations and sampling, for `arrays` arrays. A signed array
 * (`signed[a]`, the game's BC5 normal maps, -1..1) is read back in the 0..1 convention of the
 * encoded normal maps (rg * 0.5 + 0.5, exact: himap's decode wrote (s / 127 + 1) / 2), so every
 * reader's `* 2.0 - 1.0` stays as it is. `features`: the rare layer features the program carries (RowFeature).
 */
export function fragmentHead(arrays: number, signed: readonly boolean[] = [], roles: RoleArrays = {}, features: readonly RowFeature[] = ROW_FEATURES): string {
  const ids = Array.from({ length: arrays }, (_, a) => a)
  const samplers = ids.map((a) => `uniform highp sampler2DArray uArr${a};`).join('\n')
  // One set of sampling functions per role (ROLE_SUFFIX), each choosing only among the arrays that
  // role's maps live in: ANGLE's D3D compiler inlines every call, so each read site carries one
  // textureGrad per array it may choose. With one choice over all arrays (up to 12) at ~55 sites,
  // the merged program linked in 16-26 s cold on Live Fire (2026-12-01).
  const sampling = SAMPLE_ROLES.map((r) => roleSampling(ROLE_SUFFIX[r], (roles[r] ?? ids).filter((a) => a < arrays), signed)).join('\n')
  const defines = features.map((f) => `#define ${FEATURE_DEFINE[f]}\n`).join('')
  return /* glsl */ `
${defines}${samplers}
uniform highp sampler2D uParams;
varying float vRow;
// The console's map shading knobs (mapTerms3d): uniforms, never a new program.
${MAP_TERMS_HEAD}
// The coh texture's coordinates, vCoh: mesh UV0 (cCoh, layeredMaterial's prepareLayerUVs),
// declared by LAYER_COMPOSE.
#define LAYER_ROWS ${LAYER_ROWS}
// The triangle's composition row in the parameter texture (set by layered()).
int gRow;
#define P_TEXEL(i) texelFetch(uParams, ivec2(i, gRow), 0)
#define L_ROW(k, i) P_TEXEL((k) * LAYER_ROWS + (i))
// The roughness / metal switches live on the row's own texels (layeredPlan3d's KEEP_*_TEXEL, one
// vec4 each: the template layers' switches in its four components). The uniforms are read-only,
// so the merged path defines KEEP_* from the texel instead of a uniform array (the per-material
// shader defines them from uniforms, layeredMaterial's PER_MATERIAL_KEEP).
#define KEEP_ROUGH(k) (k < ${MAX_LAYERS} ? P_TEXEL(${KEEP_ROUGH_TEXEL})[k] : 0.0)
#define KEEP_METAL(k) (k < ${MAX_LAYERS} ? P_TEXEL(${KEEP_METAL_TEXEL})[k] : 0.0)
${LAYER_COMPOSE}
// LEVEL_HEIGHT_GLSL reads the row's coh base texel by this name (a GLSL macro: the index is a
// TypeScript constant, layeredPlan3d's COH_BASE_TEXEL).
#define COH_BASE_TEXEL ${COH_BASE_TEXEL}
${LEVEL_HEIGHT_GLSL}
// The layer coordinates' screen-space derivatives, taken outside any branch (gDx / gDy are
// LAYER_COMPOSE's: layerUse points them at each layer's own set).
vec2 gMx;
vec2 gMy;

${sampling}

// The row's cutout (CLIP_TEXEL): the alpha it reads (the style mask's, or the first layer's color
// map's) shifted so that three.js's alpha test at MERGED_CUT_TEST discards below the row's own
// threshold; 1 (kept) for a row without a cut. Reads gRow and the derivatives layered() sets.
float mergedCutAlpha() {
  vec4 cut = P_TEXEL(${CLIP_TEXEL});
  if (!(cut.x > 0.0)) return 1.0;
  float a = cut.y > 0.5 ? fromArrayM(P_TEXEL(${HEAD_TEXEL}).zw, vMacro, gMx, gMy).a : layerSampleC(P_TEXEL(${SLOT_TEXEL}).xy, L_XFORM(0)).a;
  return a - cut.x + ${MERGED_CUT_TEST.toFixed(1)};
}

// THE BASE LAYER'S SECOND CONTROL MAP (layer1_control_map_uv2; infinite-library
// detail-layer-dxil.md section 6.1, DXIL of shader 24d83521 lines 1644 and 1785-1812, CONFIRMED):
// a second sample of the base layer's control map on the mask's coordinates (TEXCOORD0.zw) with its
// own transform, height-blended with the primary sample on all four channels:
//   w = saturate((-1 - ctl0.g) + ctl1.b + saturate(layer1_height_offset + macroMask.r) * 3)
//   control = lerp(ctl0, ctl1, w)
// on the RAW channels. Our images reorder them (himap canauxControle: raw A, G, R as R, G, B; the
// second map's alpha is its raw blue, imageControleHauteur; the mask's alpha is its raw red,
// imageMacroHauteur), so ctl0.g is the export's .g, ctl1.b its .a, macroMask.r m.a; the per-channel
// lerp commutes with that reordering, so it runs on the export's channels before controlOf. The
// result replaces the base layer's control everywhere it is read: its occlusion, roughness and
// metal (layerControl), its height (.a: startHeight, the level blend's ct0) and, for a gradient
// indexed by its own control map (gC2Index), its gradient index (layerColor). Not drawn by the
// per-material shader (no texture unit left there).
float gC2W = 0.0;
vec4 gC2 = vec4(0.0);
bool gC2Index = false;
vec4 crossControl(vec4 c) { return gC2W > 0.0 ? mix(c, gC2, gC2W) : c; }

vec3 layerColor(int k) {
  vec4 c = layerSampleC(P_TEXEL(${SLOT_TEXEL} + 2 * k).xy, L_XFORM(k));
  if (k == 0 && gC2Index) c = crossControl(c);
  gColorG = c.g;
  return colorOf(c, k);
}

vec3 layerNormal(int k) {
  // mapDetail off (uMapTermsA.w 0): flat normals, no normal map read.
  if (L_HAS_NRM(k) < 0.5 || uMapTermsA.w < 0.5) return vec3(0.0, 0.0, 1.0);
  return normalOf(layerSampleOnN(P_TEXEL(${SLOT_TEXEL} + 2 * k).zw, L_NXFORM(k), L_HAS_NRM(k)).rg, k);
}

// had: layer k's control sample on the layers' own coordinates, as layered() read it for the weights
// (the base's through crossControl). Only a map flagged 2, on the mask's coordinates, is read here.
vec3 layerControl(int k, vec4 had) {
  float on = L_HAS_CTL(k);
  if (on < 0.5) return vec3(1.0, ROUGH_DEFAULT, 0.0);
  vec4 c = had;
  if (on > 1.5) {
    c = layerSampleOnK(P_TEXEL(${SLOT_TEXEL} + 2 * k + 1).xy, L_CXFORM(k), on);
    if (k == 0) c = crossControl(c);
  }
  return controlOf(c.rgb, k);
}

// THE WETNESS LAYER (infinite-library wetness-dxil.md, DXIL of ad1c73c1 / program 5b53188f,
// CONFIRMED), applied after the template layers and the detail block (INFERRED order: ad1c73c1
// has no detail block). H is the water height: the mask's red on the macro mask's coordinates
// (TEXCOORD0.zw) plus the height offset. heightBlendT says "wet", puddleBlendT "a puddle": wet
// roughness falls to 0.1, a puddle's to 0.02 (shader literals), and the puddle's ripple normal
// (the layers' coordinates, TEXCOORD2.xy) replaces the surface's by puddleBlendT; the color
// takes the tint by heightBlendT. prevLayerBlend is the stack's running height (%1131), lhRunning:
// the level blend's, or the Default stack's run.x (0.5 on any other row); not drawn yet:
// the puddle's specular push (its channel is not confirmed), the ripples' panning (Streets' speed
// is 0) and the sediment overlay (its opacity is 0 on every traced material).
void applyWetness(inout Surface s) {
  vec4 wt = P_TEXEL(${WET_TEXEL});
  vec4 wp = P_TEXEL(${WET_PUDDLE_TEXEL});
  vec4 ws = P_TEXEL(${WET_SLOT_TEXEL});
  vec4 mx = P_TEXEL(${WET_MXFORM_TEXEL});
  float H = clamp(wt.x + fromArrayW(ws.xy, vMacro * mx.xy + mx.zw, gMx * mx.xy, gMy * mx.xy).r, 0.0, 1.0);
  float prevBlend = lhRunning;
  float blendBase = 0.5 + wt.y * (prevBlend - 0.5);
  // The water's own height (3e65bef5 program 5a2835fa %1050-%1055): 0.5 + wetness_heightScale x
  // (wetness_rohg_map blue - 0.5) on the layers' coordinates; 0.5 where the row has none.
  vec4 wh = P_TEXEL(${WET_HEIGHT_TEXEL});
  float wetH = 0.5;
  if (wh.w > 0.5) {
    vec4 hx = P_TEXEL(${WET_HXFORM_TEXEL});
    wetH = 0.5 + wh.z * (fromArrayW(wh.xy, vCouche * hx.xy + hx.zw, gDx * hx.xy, gDy * hx.xy).b - 0.5);
  }
  // %1057-%1067: the dry factor overlaid with that height (equal to it at height 0.5).
  float dry = clamp(1.0 - clamp(2.0 * H, 0.0, 1.0), 0.0, 1.0);
  float ov = clamp(dry <= 0.5 ? 2.0 * dry * wetH : 1.0 - 2.0 * (1.0 - dry) * (1.0 - wetH), 0.0, 1.0);
  float wetT = clamp((1.0 - ov * blendBase) * (1.0 - ov) * (1.0 + 10.0 * wt.z) - 5.0 * wt.z, 0.0, 1.0);
  // %1076-%1079: the puddle term takes the height too (-1.5 + wetH, -1 at height 0.5).
  float puddleRaw = clamp(-1.5 + wetH - wt.y * (prevBlend - 0.5) + 3.0 * clamp((H - wp.x) / max(wp.x, 1e-4), 0.0, 1.0), 0.0, 1.0);
  float puddleT = clamp(puddleRaw * (1.0 + 10.0 * wp.y) - 5.0 * wp.y, 0.0, 1.0);
  s.color *= mix(vec3(1.0), P_TEXEL(${WET_TINT_TEXEL}).rgb, wetT);
  s.ctl.y = mix(mix(s.ctl.y, 0.1, wetT), 0.02, puddleT);
  if (ws.z > -0.5 && puddleT > 0.0) {
    vec4 nx = P_TEXEL(${WET_NXFORM_TEXEL});
    vec2 k = wp.w * nx.xy;
    vec2 xy = (fromArrayR(ws.zw, vCouche * k + nx.zw, gDx * k, gDy * k).rg * 2.0 - 1.0) * wp.z;
    vec3 ripple = vec3(xy, sqrt(clamp(1.0 - dot(xy, xy), 0.0, 1.0)));
    s.normal = normalize(mix(s.normal, ripple, puddleT));
  }
}

// A layer that hides all below it: at full weight, its color not an overlay, its normal not added to
// the one below, its roughness and metal its own. A Forge style row stacks its own chain (forgeStack).
bool layerCovers(float w, int k) {
  return !gForge && w >= 1.0 && L_BLEND(k) <= 0.5 && L_NBLEND(k) <= 0.5 && KEEP_ROUGH(k) <= 0.5 && KEEP_METAL(k) <= 0.5;
}

// THE WEIGHTS FIRST, THEN ONLY THE LAYERS THAT SHOW: every weight comes from the mask and the control
// maps (each read once, k0 to k3, and kept for the layer's own occlusion, roughness and metal), so a
// layer of weight 0 (stack leaves the surface as it is) and every layer under one that covers it read
// no color, normal or control map of their own. The same picture as stacking all of them in turn
// (Live Fire, every pixel of a paused view, 2026-12-24), at 0.6 of the card time.
Surface layered() {
  gRow = int(vRow + 0.5);
#ifdef LAYER_FORGE
  gForge = P_TEXEL(${CLIP_TEXEL}).z > 0.5;
#endif
  stretchLayers(gForge);
  gDx = dFdx(vCouche) * gStretch;
  gDy = dFdy(vCouche) * gStretch;
  vec2 mdx = dFdx(vMacro);
  vec2 mdy = dFdy(vMacro);
  gMx = mdx;
  gMy = mdy;
  vec2 cdx = dFdx(vCoh);
  vec2 cdy = dFdy(vCoh);
  vec4 head = P_TEXEL(${HEAD_TEXEL});
  int count = int(head.x + 0.5);
  vec4 m = head.y > 0.5 ? fromArrayM(head.zw, vMacro, mdx, mdy) : vec4(0.0);
  vec4 k0 = layerSampleK(P_TEXEL(${SLOT_TEXEL} + 1).xy, L_CXFORM(0));
#ifdef LAYER_CROSS_CONTROL
  // The base layer's second control map's weight (see crossControl), before any read of the base
  // control.
  vec4 c2t = P_TEXEL(${CTL_UV2_TEXEL});
  gC2W = 0.0;
  gC2Index = false;
  if (c2t.w > 0.5 && L_HAS_CTL(0) > 0.5) {
    vec4 x2 = P_TEXEL(${CTL_UV2_XFORM_TEXEL});
    gC2 = fromArrayK(c2t.xy, vMacro * x2.xy + x2.zw, mdx * x2.xy, mdy * x2.xy);
    float g0 = layerSampleOnK(P_TEXEL(${SLOT_TEXEL} + 1).xy, L_CXFORM(0), L_HAS_CTL(0)).g;
    gC2W = clamp(-1.0 - g0 + gC2.a + clamp(c2t.z + m.a, 0.0, 1.0) * 3.0, 0.0, 1.0);
    gC2Index = c2t.w > 1.5;
  }
  k0 = crossControl(k0);
#endif
  vec4 height0 = L_HEIGHT(0);
  bool baseHeight = height0.w > 0.5 && L_HAS_CTL(0) > 0.5;
  bool useHeight = head.y > 0.5 && baseHeight;
  vec4 k1 = vec4(0.0);
  vec4 k2 = vec4(0.0);
  vec4 k3 = vec4(0.0);
  float w1 = 0.0;
  float w2 = 0.0;
  float w3 = 0.0;
  lhRunning = 0.5;
  vec4 cohT = P_TEXEL(${COH_TEXEL});
  // mapLayers off (uMapTermsA.z 0): the base layer alone, no blend weights or upper layers read.
  if (uMapTermsA.z > 0.5) {
    if (count > 1) k1 = layerSampleK(P_TEXEL(${SLOT_TEXEL} + 3).xy, L_CXFORM(1));
    if (count > 2) k2 = layerSampleK(P_TEXEL(${SLOT_TEXEL} + 5).xy, L_CXFORM(2));
    if (count > 3) k3 = layerSampleK(P_TEXEL(${SLOT_TEXEL} + 7).xy, L_CXFORM(3));
    if (cohT.a > 0.5) {
      // The base layer's coh height (levelHeight3d's LEVEL_HEIGHT_GLSL, the game's level blend):
      // its weights replace the mask x opacity ones of the template layers 1 to 3.
      // The height each layer's control gives the blend. Variant "macro" (cohT.a 2): the control's
      // RAW ALPHA on every rank, the base's included (Library macro-blend-inputs.md, CONFIRMED in
      // the DXIL of 13dbef74 / 72991dc4), which the export puts in .r (canauxControle: raw A, G, R
      // as R, G, B); the export's .a is raw blue, a fine grain that switched the layers in hard
      // speckles. Variant "coh" (3ee58c8d) keeps .a, not re-traced.
      bool rawAlpha = cohT.a > 1.5;
      // The base layer's own height and occlusion (program 72991dc4: layer1_heightAccumulation x
      // (ctl height - 0.5) x layer1_heightScale, and sat((ctl.g - 1) x layer1_normal_intensity + 1));
      // a base without height settings is the neutral 0.5 and 1 (program f0399499).
      // A rohm base (COH_BASE_TEXEL.z, a couleur layer: shader b43894aa) keeps its height in raw
      // blue, the export's .a (infinite-library aquarius-floor-macro.md, DXIL lines 545-549); a
      // control-map base (13dbef74) in raw alpha, .r.
      bool baseBlue = P_TEXEL(${COH_BASE_TEXEL}).z > 0.5;
      float hb = baseHeight ? height0.z * ((rawAlpha && !baseBlue ? k0.r : k0.a) - 0.5) * height0.x + 0.5 : 0.5;
      float occB = baseHeight ? clamp((k0.g - 1.0) * L_NINT(0) + 1.0, 0.0, 1.0) : 1.0;
      // The coh sample: the material's own coh texture when it binds one (its slot in the base
      // control texel's .zw, its transform in COH_XFORM_TEXEL), else the per-material constant.
      // UV: mesh UV0 with the coh's own transform (infinite-library coh-binding.md, CONFIRMED
      // from vertex permutations 1e0bd25c / 22a22b56); the mask reads its own set.
      vec3 cohS = cohT.rgb;
      vec4 cohSlot = P_TEXEL(${SLOT_TEXEL} + 1);
      if (cohSlot.z > -0.5) {
        vec4 cx = P_TEXEL(${COH_XFORM_TEXEL});
        cohS = fromArrayH(cohSlot.zw, vCoh * cx.xy + cx.zw, cdx * cx.xy, cdy * cx.xy).rgb;
      }
      levelHeightWeights(int(cohT.a + 0.5), cohS, m, hb, occB, rawAlpha ? k1.r : k1.a, k1.g, rawAlpha ? k2.r : k2.a, k2.g, rawAlpha ? k3.r : k3.a, k3.g, w1, w2, w3);
    } else {
      // The Default family without a coh source (layeredMaterial's defaultWeight): the base layer's
      // height and occlusion, from the same control sample the running height starts from.
      float h = useHeight ? startHeight(k0.a, m.a) : 0.0;
      bool byDefault = useHeight && defaultFamily();
      vec2 run = byDefault ? defaultBase(k0) : vec2(0.5, 1.0);
      for (int k = 1; k < 4; k++) {
        if (k >= count) break;
        float mw = maskWeight(m, k);
        vec4 c = k == 1 ? k1 : (k == 2 ? k2 : k3);
        float w = useHeight && L_HEIGHT(k).w > 0.5 && L_HAS_CTL(k) > 0.5 ? (byDefault ? defaultWeight(run, c, m, k) : heightWeight(h, c.a, mw, k)) : mw * L_OPACITY(k);
        if (k == 1) w1 = w;
        else if (k == 2) w2 = w;
        else w3 = w;
      }
      // The wetness's previous height is the Default stack's running height after the last layer
      // (3e65bef5 program 5a2835fa: wetness_previous_height_influence x (%851 + %900), the base
      // height plus each layer's t^2 x accumulation step), not the neutral 0.5.
      if (byDefault) lhRunning = run.x;
    }
    if (count < 2) w1 = 0.0;
    if (count < 3) w2 = 0.0;
    if (count < 4) w3 = 0.0;
  }
  int first = 0;
  if (layerCovers(w1, 1)) first = 1;
  if (layerCovers(w2, 2)) first = 2;
  if (layerCovers(w3, 3)) first = 3;
  Surface s = Surface(vec3(0.0), vec3(0.0, 0.0, 1.0), vec3(1.0, ROUGH_DEFAULT, 0.0), 0.04);
  for (int k = 0; k < 4; k++) {
    float w = k == 0 ? 1.0 : (k == 1 ? w1 : (k == 2 ? w2 : w3));
    if (!(w > 0.0)) continue;
    if (k < first) {
      // Hidden, but its reflectance stays under a layer that declares none.
      vec4 f = L_F0(k);
      if (f.y > 0.5) s.f0 = mix(s.f0, f.x, min(w, 1.0));
      continue;
    }
    vec3 c = layerColor(k);
    float g = gForge ? gColorG : 1.0;
    vec3 n = layerNormal(k);
    vec3 ctl = layerControl(k, k == 0 ? k0 : (k == 1 ? k1 : (k == 2 ? k2 : k3)));
    if (k == first) {
      vec4 f = L_F0(k);
      s = Surface(k == 0 ? baseColorGate(c * g, m.a, useHeight) : c, n, ctl, f.y > 0.5 ? f.x : s.f0);
      gForgeXY = n.xy * g;
    } else {
      // A Forge style row's gradient-green weight and normal chain (forgeStack, LAYER_COMPOSE).
      stack(s, c, n, ctl, w * g, k);
      if (gForge) forgeStack(n, clamp(w * g, 0.0, 1.0), k);
    }
  }
#ifdef LAYER_FORGE
  // A Forge style row's own normal map rides the detail block's normal slot (a Forge row has no
  // detail block; layeredMerge3d's slotsOf), on the mask's coordinates.
  vec4 baseSlot = P_TEXEL(${SLOT_TEXEL} + 2 * DETAIL_LAYER);
  gForgeHasBase = gForge && baseSlot.z > -0.5 && uMapTermsA.w > 0.5;
  gForgeBase = gForgeHasBase ? forgeBaseOf(fromArrayN(baseSlot.zw, vMacro, mdx, mdy).rg) : vec3(0.0, 0.0, 1.0);
#endif
  if (hasDetail() && uMapTermsA.w > 0.5) {
    int d = DETAIL_LAYER;
    vec4 slots = P_TEXEL(${SLOT_TEXEL} + 2 * DETAIL_LAYER);
    applyDetail(s, layerSampleC(slots.xy, L_XFORM(d)), layerSampleOnN(slots.zw, L_NXFORM(d), L_HAS_NRM(d)).rg, layerSampleOnK(P_TEXEL(${SLOT_TEXEL} + 2 * DETAIL_LAYER + 1).xy, L_CXFORM(d), L_HAS_CTL(d)).rgb);
  }
  // The macro control map (LAYER_COMPOSE's applyMacroControl) on mesh UV0 (vCoh, TEXCOORD0.xy of
  // e0ef557f) with its own transform, after the layers' blend. INFERRED order: before the wetness
  // (no traced shader carries both).
  vec4 mct = P_TEXEL(${MACRO_CTL_TEXEL});
  if (mct.w > 0.5) {
    vec4 mx = P_TEXEL(${MACRO_CTL_XFORM_TEXEL});
    applyMacroControl(s, fromArrayK(mct.xy, vCoh * mx.xy + mx.zw, cdx * mx.xy, cdy * mx.xy), P_TEXEL(${MACRO_CTL_K_TEXEL}).xyz);
  }
#ifdef LAYER_WET
  if (P_TEXEL(${WET_TEXEL}).w > 0.5) applyWetness(s);
#endif
  return s;
}`
}

// The composition's own light replaces the material's (set after the layers' surface).
const GLOW_INJECTION = ['#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance = P_TEXEL(${GLOW_TEXEL}).rgb;`] as const

/**
 * mapFlat (uMapTermsB.z 0, mapTerms3d): the fragment does the row's alpha cut as the cut depth
 * program does (mergedCutDepth) and writes a constant grey before any layer is read: the raster
 * and quad cost of the merged surfaces with no shading. Placed ahead of the layers' surface (the
 * map_fragment injection, which follows it); the shadow gate goes after three's shadow functions.
 * mapCut off (uMapTermsB.w 0) skips the cut on this path as well: the raster alone.
 */
const MAP_FLAT_INJECTION = [
  '#include <map_fragment>',
  `if (uMapTermsB.z < 0.5) {\nif (uMapTermsB.w > 0.5) {\ngRow = int(vRow + 0.5);\nstretchLayers(P_TEXEL(${CLIP_TEXEL}).z > 0.5);\ngDx = dFdx(vCouche) * gStretch;\ngDy = dFdy(vCouche) * gStretch;\ngMx = dFdx(vMacro);\ngMy = dFdy(vMacro);\n#ifdef USE_ALPHATEST\nif (mergedCutAlpha() < alphaTest) discard;\n#endif\n}\ngl_FragColor = vec4(0.5, 0.5, 0.5, 1.0);\nreturn;\n}\n#include <map_fragment>`,
] as const
const MAP_SHADOW_INJECTION = ['#include <clipping_planes_pars_fragment>', `${MAP_SHADOW_GATE}#include <clipping_planes_pars_fragment>`] as const

/** isLayersMerged: whether `material` is a merged layered material (`mergedMaterial`). */
export function isLayersMerged(material: THREE.Material): boolean {
  return material.userData?.[MERGED_KEY] === true
}

/**
 * The merged layered program's probe slot per fragment, for the probe atlas graft
 * (`bakedLightShader.graftProbeAtlas`): `before` goes ahead of the atlas chunk (the override
 * switch and a prototype), `after` follows it (the body reads the chunk's `uProbeSlot`). The row's
 * glow texel's spare channel holds the surface's level probe slot (`layeredMerge3d.convertLayered`),
 * NEAREST_SLOT (-2) without one; `uProbeRows` 0 falls back to the material's slot (the per-probe
 * copies' path, `window.__it3dProbeLevelRows = false`).
 */
export const LAYERED_PROBE_SLOT = {
  before: '#define PROBE_SLOT_OVERRIDE\nfloat probeSlotRaw();\n',
  after: `\nfloat probeSlotRaw() { return uProbeRows > 0.5 ? texelFetch( uParams, ivec2( ${GLOW_TEXEL}, int( vRow + 0.5 ) ), 0 ).w : uProbeSlot; }\n`,
} as const

/**
 * mergedMaterial: a merged material, a copy of `base` (drawn face, flat-shaded rendering, fog)
 * whose color, normal, roughness, metalness and own light come from each vertex's row and
 * `atlas`'s arrays. The textures live in the uniforms: the material names them for whoever
 * releases them (`userData.textures`, see mapModel). `cut`: the material draws cut rows
 * (CLIP_TEXEL): it alpha-tests at MERGED_CUT_TEST, each row at its own threshold, and stays opaque
 * with depth write on; without it, no alpha test whatever `base` carries. `features`: the rare layer
 * features the rows it draws have (RowFeature); a row with one missing here would lose it.
 */
export function mergedMaterial(base: THREE.MeshStandardMaterial, atlas: LayeredAtlas, cut = false, features: readonly RowFeature[] = ROW_FEATURES): THREE.MeshStandardMaterial {
  const saved = base.userData
  // `clone` copies `userData` via JSON: a layered material's textures live there.
  base.userData = {}
  const m = base.clone()
  base.userData = saved
  m.color.set(1, 1, 1)
  m.emissive.set(0, 0, 0)
  m.emissiveIntensity = 1
  m.alphaTest = cut ? MERGED_CUT_TEST : 0
  m.userData = { textures: atlas.textures, [MERGED_KEY]: true }
  const uniforms: Record<string, THREE.IUniform> = { uParams: { value: atlas.params } }
  atlas.arrays.forEach((t, a) => (uniforms[`uArr${a}`] = { value: t }))
  const injections = LAYER_INJECTIONS.map(([from, to]) => [from, to.replace(LAYER_CUT_ALPHA, MERGED_CUT_ALPHA)] as const)
  // The row's exposure-meter factor (emitterMeter3d), read by the baked light's lighting-only chunk.
  const { key: signedKey, signed } = signedArrays(atlas)
  const head = `${fragmentHead(atlas.arrays.length, signed, atlas.roles, features)}\n#define METER_GLOW_K ( P_TEXEL(${METER_GLOW_TEXEL}).w )\n`
  m.onBeforeCompile = (shader, renderer) => {
    if (renderer instanceof THREE.WebGLRenderer) atlas.upload(renderer)
    // The map shading knobs (mapTerms3d): the same two uniform objects on every merged material.
    Object.assign(shader.uniforms, uniforms, MAP_TERM_UNIFORMS)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>${VERTEX_HEAD}`)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMacro = cMacro;\nvCouche = cUv;\nvRow = cRow;\nvCoh = cCoh;')
      .replace(...LAYER_STRETCH_VERTEX)
    shader.fragmentShader = [...injections, GLOW_INJECTION, MAP_FLAT_INJECTION, MAP_SHADOW_INJECTION].reduce(
      (s, [from, to]) => s.replace(from, to),
      shader.fragmentShader.replace('#include <common>', `#include <common>${head}`),
    )
  }
  const roleKey = rolesKey(atlas)
  const featureKey = features.length > 0 ? `-f${ROW_FEATURES.filter((f) => features.includes(f)).join('.')}` : ''
  m.customProgramCacheKey = () => `layers-arrays-v19-${atlas.arrays.length}${signedKey}${roleKey}${featureKey}`
  return m
}

/** The merged cut depth program's cache key, bumped when its injection changes. */
export const MERGED_CUT_DEPTH_CACHE_KEY = 'layers-arrays-cut-depth-v3'

/**
 * mergedCutDepth: the shadow depth material of the surfaces a cut merged material draws: the same
 * row clip (`mergedCutAlpha`, from the vertex's row and the atlas's arrays) on three.js's depth
 * program, an opaque depth write. three.js copies the drawn material's alphaTest (MERGED_CUT_TEST)
 * onto it at each shadow draw. One per atlas, shared; released with the atlas's materials.
 */
export function mergedCutDepth(atlas: LayeredAtlas): THREE.MeshDepthMaterial {
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  depth.alphaTest = MERGED_CUT_TEST
  const uniforms: Record<string, THREE.IUniform> = { uParams: { value: atlas.params } }
  atlas.arrays.forEach((t, a) => (uniforms[`uArr${a}`] = { value: t }))
  const { key: signedKey, signed } = signedArrays(atlas)
  const head = fragmentHead(atlas.arrays.length, signed, atlas.roles, [])
  depth.onBeforeCompile = (shader, renderer) => {
    // The shadow pass may compile first: the arrays are filled at the first compile either way.
    if (renderer instanceof THREE.WebGLRenderer) atlas.upload(renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>${VERTEX_HEAD}`)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMacro = cMacro;\nvCouche = cUv;\nvRow = cRow;\nvCoh = cCoh;')
      .replace(...LAYER_STRETCH_VERTEX)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>${head}`)
      .replace('#include <alphatest_fragment>', `#ifdef USE_ALPHATEST\ngRow = int(vRow + 0.5);\nstretchLayers(P_TEXEL(${CLIP_TEXEL}).z > 0.5);\ngDx = dFdx(vCouche) * gStretch;\ngDy = dFdy(vCouche) * gStretch;\ngMx = dFdx(vMacro);\ngMy = dFdy(vMacro);\n${MERGED_CUT_ALPHA}\n#endif\n#include <alphatest_fragment>`)
  }
  const roleKey = rolesKey(atlas)
  depth.customProgramCacheKey = () => `${MERGED_CUT_DEPTH_CACHE_KEY}-${atlas.arrays.length}${signedKey}${roleKey}`
  return depth
}
