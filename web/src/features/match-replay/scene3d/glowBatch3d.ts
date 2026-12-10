// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * glowBatch3d.ts — THE MAP'S SEE-THROUGH GLOWS IN A FEW DRAW CALLS.
 *
 * The map's self-lit see-through surfaces (signs, holograms, light strips: `seeThroughGlowMaterial`
 * in mapModel) are one glTF primitive per game material, so one material and one draw each: 106 on
 * Streets, every one drawn by the after-occlusion pass (`afterAoLayer3d`). No two share a material
 * (each has its own picture, color, uv transform and, for 39 of them, its own animation), so they
 * cannot be merged by material: `batchGlows` merges them across materials, at load time, after the
 * probes (`batchDraws`), the way the layered merge does for the opaque map:
 *
 *  - the pictures go into one texture array per size and settings (`textureFacts`, the layered
 *    merge's `planArrays` buckets), filled by the layered merge's `LayeredAtlas` (compressed KTX2
 *    levels copied as they are, decoded images copied then their levels generated);
 *  - each surface's color, uv transform and exposure-meter factor (`emitterMeter3d`) go into one
 *    row of a small float texture (`ROW_WIDTH` texels a row), rewritten from the surface's own
 *    material before a draw when the glow animator (`glowAnimation3d`) changed them; each vertex
 *    carries its surface's row (`glowRow`);
 *  - one mesh per group of surfaces that share everything else (blending, side, depth, offset,
 *    render order, node, attribute layout, texture array, a holographic sign's border mask and its
 *    floor: `signMask3d`) and lie in the same `GLOW_BATCH_CELL` cell, its material a copy of the
 *    members' with the row read in place of its uniforms.
 *
 * ORDER. three sorts transparent objects back to front by their center, and a merged mesh draws its
 * members in index order. Only materials whose blend cannot depend on order are merged
 * (`orderFreeBlend`: additive, multiply, subtract, min / max, and custom blends of the same forms);
 * normal alpha blending stays one draw per surface. Inside a group the result is the same sum (or
 * product, or max) in any order; on the half-float target the sum of overlapping additive members
 * can round differently in its last bit. Against other see-through objects that do not commute with
 * it (normal-blended glass, smoke, a see-through Spartan, a max-blended glow), the merged mesh sorts
 * by its own center, not each member's: where one of them overlaps a member on screen, which is
 * drawn first can change. The cell (members' centers in the same one) keeps the merged center near
 * each member's, and so those changes rare; `rebuild(0)` merges across the map for fewer draws.
 *
 * CULLING. A merged mesh is drawn when any member is in view; the others' triangles are clipped
 * before rasterization, so what that costs is their vertices (all of Streets' glows: 42,850
 * triangles), never their pixels.
 *
 * The original surfaces stay in the scene, hidden, like the opaque batch's (`layeredBatch3d`): they
 * keep their materials (the animator still writes them, the rows are read from them), the
 * inspector's tag (`markDrawnBy`) and the ray index. The merged meshes answer no ray.
 */
import * as THREE from 'three'

import { LayeredAtlas } from './layeredArrays3d'
import { textureFacts } from './layeredMerge3d'
import { ROW_TEXELS, WEBGL2_LIMITS, type PlannedArray } from './layeredPlan3d'
import { guardMaterial } from './lighting'
import { injectGlowMeter, meterGlowOf, meterPass } from './emitterMeter3d'
import { injectSignFloor, signFloorOf, signMaskKey } from './signMask3d'
import { clearDrawnBy, markDrawnBy } from './surfaceProbe3d'
import { DisposableMap, sharedResource } from './sharedResources3d'

/** The cell (u, about 3 m each) the merged surfaces' centers share; 0 merges across the whole map. */
export const GLOW_BATCH_CELL = 16

/** The merged meshes' name, for the console and the scene census. */
export const GLOW_BATCH_NAME = 'merged-glow'

/** Texels of a surface's row: color and layer, then the uv transform's three columns (texel 1's spare channel: the meter factor). */
const ROW_WIDTH = 4

declare global {
  interface Window {
    /** The map's merged glows (`batchGlows`): counts, the on/off switch for an A/B, and a rebuild at another cell size. */
    __it3dGlowBatches?: GlowBatches
  }
}

type GlowMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>

const SRC_ONLY_FACTORS: ReadonlySet<THREE.BlendingSrcFactor> = new Set([
  THREE.ZeroFactor, THREE.OneFactor, THREE.SrcAlphaFactor, THREE.SrcColorFactor, THREE.OneMinusSrcAlphaFactor, THREE.OneMinusSrcColorFactor,
])

/**
 * equationFree: one channel group's blend `src * fs + dst * fd` (or min / max) gives the same
 * result whatever the order of the fragments: min and max (GL ignores their factors), a sum that
 * keeps the destination whole (fd = 1, fs reading the source only), or a product of the destination
 * by the source (fs = 0, fd reading the source only).
 */
function equationFree(equation: THREE.BlendingEquation, src: THREE.BlendingSrcFactor, dst: THREE.BlendingDstFactor | THREE.BlendingSrcFactor): boolean {
  if (equation === THREE.MinEquation || equation === THREE.MaxEquation) return true
  if (equation !== THREE.AddEquation) return false
  if (dst === THREE.OneFactor) return SRC_ONLY_FACTORS.has(src)
  if (src === THREE.ZeroFactor) return SRC_ONLY_FACTORS.has(dst as THREE.BlendingSrcFactor) && dst !== THREE.ZeroFactor
  return false
}

/**
 * orderFreeBlend: the material's blend gives the same image whatever order its fragments land in
 * (see `equationFree`; color and alpha both). three's additive, multiply and subtractive presets
 * are (premultiplied or not: a destination scaled by, or added to, a term of the source alone);
 * normal blending and no blending are not.
 */
export function orderFreeBlend(m: THREE.Material): boolean {
  switch (m.blending) {
    case THREE.AdditiveBlending:
    case THREE.MultiplyBlending:
    case THREE.SubtractiveBlending:
      return true
    case THREE.CustomBlending:
      return equationFree(m.blendEquation, m.blendSrc, m.blendDst)
        && equationFree(
          (m.blendEquationAlpha ?? m.blendEquation) as THREE.BlendingEquation,
          (m.blendSrcAlpha ?? m.blendSrc) as THREE.BlendingSrcFactor,
          (m.blendDstAlpha ?? m.blendDst) as THREE.BlendingDstFactor,
        )
    default:
      return false
  }
}

/** A picture three uploads as it is: a decoded RGBA image or compressed levels (not a data, canvas, video or render texture). */
export function plainPicture(t: THREE.Texture): boolean {
  const k = t as THREE.Texture & Record<string, unknown>
  if (k.isDataTexture || k.isDataArrayTexture || k.isData3DTexture || k.isCubeTexture || k.isVideoTexture || k.isCanvasTexture || k.isFramebufferTexture || k.isDepthTexture || k.isCompressedArrayTexture) return false
  if ((t as THREE.CompressedTexture).isCompressedTexture) return true
  return t.format === THREE.RGBAFormat && t.type === THREE.UnsignedByteType
}

/** The uv attribute a map's channel reads. */
function uvName(channel: number): string {
  return channel === 0 ? 'uv' : `uv${channel}`
}

/** attributeSignature: an attribute's layout (size, normalization, array type), null when absent. */
function attributeSignature(g: THREE.BufferGeometry, name: string): string | null {
  const a = g.getAttribute(name)
  if (!a) return null
  const array = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data.array : (a as THREE.BufferAttribute).array
  return `${name}:${a.itemSize}:${a.normalized}:${array.constructor.name}`
}

/**
 * glowCandidate: a plain mesh drawn by one unlit, see-through, textured material whose blend does not
 * depend on order (`orderFreeBlend`) and that writes no depth: what `batchGlows` may merge. Its
 * geometry is indexed, ungrouped, unmorphed, drawn whole.
 */
export function glowCandidate(o: THREE.Object3D): o is GlowMesh {
  const mesh = o as THREE.Mesh
  if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.BatchedMesh).isBatchedMesh) return false
  if (!mesh.visible || mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return false
  const m = mesh.material
  if (Array.isArray(m) || !(m instanceof THREE.MeshBasicMaterial) || !m.visible) return false
  if (!m.transparent || m.depthWrite || m.stencilWrite || !orderFreeBlend(m)) return false
  // An aoMap is taken only as a holographic sign's border mask (signMask3d): the members of one draw share it.
  if (m.aoMap && signFloorOf(m) === null) return false
  if (!m.map || !plainPicture(m.map) || m.alphaMap || m.lightMap || m.envMap || m.specularMap || m.vertexColors || m.wireframe) return false
  const g = mesh.geometry
  if (!g.index || g.groups.length > 0 || g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return false
  if (Object.keys(g.morphAttributes).length > 0) return false
  if (m.aoMap && attributeSignature(g, uvName(m.aoMap.channel)) === null) return false
  return attributeSignature(g, 'position') !== null && attributeSignature(g, uvName(m.map.channel)) !== null
}

/** The uv attributes a candidate's draw reads: its picture's, and its border mask's when it has one. */
function uvNames(m: THREE.MeshBasicMaterial): string[] {
  const names = [uvName((m.map as THREE.Texture).channel)]
  if (m.aoMap && !names.includes(uvName(m.aoMap.channel))) names.push(uvName(m.aoMap.channel))
  return names
}

/** The render state every member of a merged mesh shares: everything three reads off the material but its color and map. */
function stateKey(m: THREE.MeshBasicMaterial): string {
  return [
    m.blending, m.blendEquation, m.blendSrc, m.blendDst, m.blendEquationAlpha, m.blendSrcAlpha, m.blendDstAlpha, m.blendColor.getHexString(), m.blendAlpha,
    m.premultipliedAlpha, m.side, m.shadowSide, m.opacity, m.alphaTest, m.alphaHash, m.alphaToCoverage, m.depthTest, m.depthFunc,
    m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits, m.colorWrite, m.toneMapped, m.fog, m.dithering, m.forceSinglePass,
    m.clipIntersection, m.clipShadows, m.clippingPlanes?.length ?? 0, m.map?.channel,
  ].join(',')
}

/** bucketOf: the texture array a map goes into (its size and settings, `textureFacts`), null when unreadable. */
export function bucketOf(t: THREE.Texture): string | null {
  const f = textureFacts(t)
  return f ? `${f.width}x${f.height}|${f.settings}` : null
}

/** centerOf: the center of the box of the vertices `g`'s index reads (the node's frame). */
function centerOf(g: THREE.BufferGeometry): THREE.Vector3 {
  const index = g.index as THREE.BufferAttribute
  const position = g.getAttribute('position')
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  for (let i = 0; i < index.count; i++) box.expandByPoint(v.fromBufferAttribute(position, index.getX(i)))
  return box.getCenter(v)
}

/** A planned merged mesh: its members, and the texture array they read. */
export interface GlowDraw {
  key: string
  bucket: string
  meshes: GlowMesh[]
}

/**
 * planGlowDraws groups the `glowCandidate`s of `meshes` that one mesh may draw (see the header): same
 * render state (`stateKey`), node and local matrix, render order, shadow and culling flags, layers,
 * attribute layout, texture array, and the same `cell` (0: one cell). Pure. A group may hold a single
 * mesh: the caller leaves those as they are.
 */
export function planGlowDraws(meshes: readonly THREE.Object3D[], cell = GLOW_BATCH_CELL): GlowDraw[] {
  const ids = new Map<object, number>()
  const idOf = (o: object) => ids.get(o) ?? (ids.set(o, ids.size), ids.size - 1)
  const draws = new Map<string, GlowDraw>()
  for (const o of meshes) {
    if (!glowCandidate(o) || !o.parent) continue
    const m = o.material
    const map = m.map as THREE.Texture
    const bucket = bucketOf(map)
    if (bucket === null) continue
    const g = o.geometry
    const at = cell > 0 ? centerOf(g).divideScalar(cell).floor().toArray().join(',') : '-'
    // A sign's border mask (its image, transform and floor: signMaskKey) is the draw's own, not a row's.
    const key = [
      idOf(o.parent), o.matrix.elements.join(','), stateKey(m), bucket, o.renderOrder, o.castShadow, o.receiveShadow, o.frustumCulled, o.layers.mask,
      attributeSignature(g, 'position'), ...uvNames(m).map((n) => attributeSignature(g, n)), signMaskKey(m), at,
    ].join('|')
    const draw = draws.get(key)
    if (draw) draw.meshes.push(o)
    else draws.set(key, { key, bucket, meshes: [o] })
  }
  return [...draws.values()]
}

/** A texture array, its surfaces' rows, and the frame they were last read. */
interface Bucket {
  atlas: LayeredAtlas
  array: THREE.Texture
  rows: THREE.DataTexture
  data: Float32Array
  members: GlowMesh[]
  layerOf: Map<THREE.Source, number>
  frame: number
}

/**
 * writeRows writes each member's row from its material (color, the map's layer, the map's uv
 * transform: three's `mapTransform`, the map's matrix refreshed as three refreshes it); returns
 * whether any value changed.
 */
export function writeRows(bucket: Pick<Bucket, 'data' | 'members' | 'layerOf'>): boolean {
  const { data, members, layerOf } = bucket
  let changed = false
  const put = (i: number, v: number) => {
    if (data[i] !== v) {
      data[i] = v
      changed = true
    }
  }
  members.forEach((mesh, r) => {
    const m = mesh.material
    const map = m.map as THREE.Texture
    if (map.matrixAutoUpdate) map.updateMatrix()
    const o = r * ROW_WIDTH * 4
    // Float32 like the uniforms three uploads: compare after the same rounding.
    put(o, Math.fround(m.color.r))
    put(o + 1, Math.fround(m.color.g))
    put(o + 2, Math.fround(m.color.b))
    put(o + 3, layerOf.get(map.source) ?? 0)
    const e = map.matrix.elements
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) put(o + 4 * (c + 1) + k, Math.fround(e[c * 3 + k]))
    // Texel 1's spare channel: the member's exposure-meter factor (emitterMeter3d's METER_GLOW_K).
    put(o + 7, Math.fround(meterGlowOf(m)))
  })
  return changed
}

// Replacements in three's MeshBasicMaterial shader (r170 chunks): the uniforms the row replaces.
const VERTEX_HEAD = /* glsl */ `
attribute float glowRow;
varying float vGlowRow;
uniform highp sampler2D uGlowRows;`
const VERTEX_UV = /* glsl */ `
	{
		// The surface's uv transform (three's mapTransform), its row's texels 1 to 3: the same columns.
		int glowR = int( glowRow + 0.5 );
		mat3 glowTransform = mat3( texelFetch( uGlowRows, ivec2( 1, glowR ), 0 ).xyz, texelFetch( uGlowRows, ivec2( 2, glowR ), 0 ).xyz, texelFetch( uGlowRows, ivec2( 3, glowR ), 0 ).xyz );
		vMapUv = ( glowTransform * vec3( MAP_UV, 1 ) ).xy;
	}
	vGlowRow = glowRow;`
const FRAGMENT_HEAD = /* glsl */ `
uniform highp sampler2DArray uGlowMap;
uniform highp sampler2D uGlowRows;
varying float vGlowRow;
// The member's exposure-meter factor, its row's texel 1 spare channel (emitterMeter3d), and its
// color for a sign's floor (signMask3d).
#define METER_GLOW_K ( texelFetch( uGlowRows, ivec2( 1, int( vGlowRow + 0.5 ) ), 0 ).w )
#define SIGN_DIFFUSE glowRowTexel.rgb`
const DIFFUSE = 'vec4 diffuseColor = vec4( diffuse, opacity );'
// The row's texel 0: the surface's color (three's diffuse) and its picture's layer. A triangle's three
// vertices carry the same row: the interpolated value rounds to it.
const ROW_DIFFUSE = /* glsl */ `vec4 glowRowTexel = texelFetch( uGlowRows, ivec2( 0, int( vGlowRow + 0.5 ) ), 0 );
	vec4 diffuseColor = vec4( glowRowTexel.rgb, opacity );`
// three's map_fragment, its sample taken from the array at the row's layer.
const ROW_MAP = /* glsl */ `vec4 sampledDiffuseColor = texture( uGlowMap, vec3( vMapUv, glowRowTexel.w ) );
	diffuseColor *= sampledDiffuseColor;`

const REPLACEMENTS: readonly { vertex: boolean; from: string; to: string }[] = [
  { vertex: true, from: '#include <common>', to: `#include <common>${VERTEX_HEAD}` },
  { vertex: true, from: '#include <uv_vertex>', to: `#include <uv_vertex>${VERTEX_UV}` },
  { vertex: false, from: '#include <common>', to: `#include <common>${FRAGMENT_HEAD}` },
  { vertex: false, from: DIFFUSE, to: ROW_DIFFUSE },
  { vertex: false, from: '#include <map_fragment>', to: ROW_MAP },
]

/**
 * injectGlowRows rewrites a MeshBasicMaterial shader to read its color, uv transform and picture from
 * the surface's row and the array; returns false (shader unchanged) if three's shader lacks one of
 * the lines it replaces.
 */
export function injectGlowRows(shader: { vertexShader: string; fragmentShader: string }): boolean {
  if (!REPLACEMENTS.every((r) => (r.vertex ? shader.vertexShader : shader.fragmentShader).includes(r.from))) return false
  for (const r of REPLACEMENTS) {
    if (r.vertex) shader.vertexShader = shader.vertexShader.replace(r.from, r.to)
    else shader.fragmentShader = shader.fragmentShader.replace(r.from, r.to)
  }
  return true
}

/** One white texel per uv channel: the merged material's `map`, so three keeps its map path (USE_MAP, MAP_UV) without binding a member's picture. */
const standIns = sharedResource(() => new DisposableMap<number, THREE.DataTexture>())
export function standIn(channel: number): THREE.DataTexture {
  const byChannel = standIns()
  let t = byChannel.get(channel)
  if (!t) {
    t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
    t.channel = channel
    t.needsUpdate = true
    byChannel.set(channel, t)
  }
  return t
}

/** rowMaterial: the members' material (a copy of the first's), its color, uv transform and picture read from the row. */
function rowMaterial(first: THREE.MeshBasicMaterial, bucket: Bucket): THREE.MeshBasicMaterial {
  const m = first.clone()
  m.userData = {}
  m.color.set(1, 1, 1)
  m.map = standIn((first.map as THREE.Texture).channel)
  // The map cut's one shared plane array (`mapCut3d`), not the copy `clone` made of it.
  m.clippingPlanes = first.clippingPlanes
  // The exposure meter's pass (its factor read from the row) and, for signs, the shared border
  // mask's floor (the members' aoMap: first's, the plan keys them by it).
  const uniforms = { uGlowMap: { value: bucket.array }, uGlowRows: { value: bucket.rows }, uMeterPass: meterPass, uMeterGlow: { value: 1 } }
  const floor = signFloorOf(first)
  m.onBeforeCompile = (shader, renderer) => {
    if (renderer instanceof THREE.WebGLRenderer) bucket.atlas.upload(renderer)
    Object.assign(shader.uniforms, uniforms)
    if (floor && m.aoMap) injectSignFloor(shader, floor)
    injectGlowRows(shader)
    injectGlowMeter(shader)
  }
  m.customProgramCacheKey = () => (floor && m.aoMap ? 'glow-rows-v2-floor' : 'glow-rows-v2')
  // The members' own preparation (level fog, NaN guard, top-down shade): the same shader around the rows.
  guardMaterial(m)
  return m
}

/** drawGeometry: the members' referenced vertices (position and the map's uv, copied as they are) and their rows, one index. */
function drawGeometry(members: readonly GlowMesh[], rowOf: (m: GlowMesh) => number): THREE.BufferGeometry {
  const names = ['position', ...uvNames(members[0].material)]
  const parts = members.map((mesh) => {
    const index = mesh.geometry.index as THREE.BufferAttribute
    const remap = new Map<number, number>()
    const order: number[] = []
    const local = new Uint32Array(index.count)
    for (let i = 0; i < index.count; i++) {
      const v = index.getX(i)
      let n = remap.get(v)
      if (n === undefined) {
        n = order.length
        remap.set(v, n)
        order.push(v)
      }
      local[i] = n
    }
    return { mesh, order, local }
  })
  const vertices = parts.reduce((n, p) => n + p.order.length, 0)
  const indices = parts.reduce((n, p) => n + p.local.length, 0)
  const geometry = new THREE.BufferGeometry()
  for (const name of names) {
    const like = members[0].geometry.getAttribute(name)
    const source = (like as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (like as THREE.InterleavedBufferAttribute).data.array : (like as THREE.BufferAttribute).array
    const Ctor = source.constructor as new (n: number) => THREE.TypedArray
    const out = new Ctor(vertices * like.itemSize)
    let o = 0
    for (const { mesh, order } of parts) {
      const a = mesh.geometry.getAttribute(name)
      const size = a.itemSize
      // The raw stored values (no normalization round trip), interleaved or flat.
      const interleaved = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
      const array = interleaved ? (a as THREE.InterleavedBufferAttribute).data.array : (a as THREE.BufferAttribute).array
      const stride = interleaved ? (a as THREE.InterleavedBufferAttribute).data.stride : size
      const offset = interleaved ? (a as THREE.InterleavedBufferAttribute).offset : 0
      for (const v of order) for (let c = 0; c < size; c++) out[o++] = array[v * stride + offset + c]
    }
    geometry.setAttribute(name, new THREE.BufferAttribute(out, like.itemSize, like.normalized))
  }
  const rows = new Float32Array(vertices)
  const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
  let v0 = 0
  let i0 = 0
  for (const { mesh, order, local } of parts) {
    rows.fill(rowOf(mesh), v0, v0 + order.length)
    for (let i = 0; i < local.length; i++) index[i0 + i] = local[i] + v0
    v0 += order.length
    i0 += local.length
  }
  geometry.setAttribute('glowRow', new THREE.BufferAttribute(rows, 1))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

/** The batches' counts, for the console line and the A/B. */
export interface GlowBatchStats {
  /** Candidate surfaces, and those a merged mesh draws. */
  surfaces: number
  merged: number
  /** Merged meshes placed, texture arrays built. */
  meshes: number
  arrays: number
  cell: number
}

/**
 * GlowBatches: the merged meshes `batchGlows` placed. `enabled` (the console's A/B) shows either them
 * or the original surfaces; `rebuild(cell)` merges again at another cell size; `dispose` removes them
 * and shows the originals.
 */
export class GlowBatches {
  stats: GlowBatchStats = { surfaces: 0, merged: 0, meshes: 0, arrays: 0, cell: 0 }
  private placed: THREE.Mesh[] = []
  private hidden: GlowMesh[] = []
  private buckets: Bucket[] = []
  private on = true
  private readonly candidates: readonly THREE.Object3D[]

  constructor(candidates: readonly THREE.Object3D[], cell: number) {
    this.candidates = candidates
    this.build(cell)
  }

  get enabled(): boolean {
    return this.on
  }

  set enabled(on: boolean) {
    this.on = on
    for (const m of this.placed) m.visible = on
    for (const m of this.hidden) m.visible = !on
  }

  /** The merged meshes (read-only view). */
  get meshes(): readonly THREE.Mesh[] {
    return this.placed
  }

  rebuild(cell: number): GlowBatchStats {
    this.release()
    this.build(cell)
    return this.stats
  }

  dispose(): void {
    this.release()
    if (typeof window !== 'undefined' && window.__it3dGlowBatches === this) delete window.__it3dGlowBatches
  }

  private build(cell: number): void {
    const start = performance.now()
    // The candidates the last build hid are shown again by `release`: plan on what draws itself.
    const draws = planGlowDraws(this.candidates, cell).filter((d) => d.meshes.length > 1)
    const surfaces = this.candidates.filter((o) => glowCandidate(o)).length
    const byBucket = new Map<string, GlowMesh[]>()
    for (const d of draws) byBucket.set(d.bucket, [...(byBucket.get(d.bucket) ?? []), ...d.meshes])
    const bucketOfMesh = new Map<GlowMesh, Bucket>()
    for (const members of byBucket.values()) {
      // One array (and one row texture) per WebGL 2 minimum: 256 layers, 2048 rows.
      for (const part of chunks(members, WEBGL2_LIMITS.maxLayers, WEBGL2_LIMITS.maxRows)) {
        const bucket = makeBucket(part)
        for (const m of part) bucketOfMesh.set(m, bucket)
        this.buckets.push(bucket)
      }
    }
    for (const d of draws) {
      // Members of one draw read one array: a draw split across two chunks becomes two draws.
      const split = new Map<Bucket, GlowMesh[]>()
      for (const m of d.meshes) {
        const b = bucketOfMesh.get(m) as Bucket
        split.set(b, [...(split.get(b) ?? []), m])
      }
      for (const [bucket, members] of split) {
        if (members.length < 2) continue
        this.placed.push(this.place(bucket, members))
      }
    }
    for (const b of this.buckets) writeRows(b)
    this.stats = { surfaces, merged: this.hidden.length, meshes: this.placed.length, arrays: this.buckets.length, cell }
    this.enabled = this.on
    if (this.placed.length > 0) {
      console.info(
        `3D replay: see-through glows, ${surfaces} surfaces -> ${surfaces - this.hidden.length + this.placed.length} draws ` +
          `(${this.placed.length} merged meshes for ${this.hidden.length}, ${this.buckets.length} arrays, cell ${cell || 'none'}), ${Math.round(performance.now() - start)} ms`,
      )
    }
  }

  /** place puts under the members' node the mesh that draws them, and hides them. */
  private place(bucket: Bucket, members: GlowMesh[]): THREE.Mesh {
    const first = members[0]
    const rowOf = new Map(bucket.members.map((m, r) => [m, r]))
    const mesh = new THREE.Mesh(drawGeometry(members, (m) => rowOf.get(m) as number), rowMaterial(first.material, bucket))
    mesh.name = GLOW_BATCH_NAME
    mesh.position.copy(first.position)
    mesh.quaternion.copy(first.quaternion)
    mesh.scale.copy(first.scale)
    mesh.matrix.copy(first.matrix)
    mesh.matrixAutoUpdate = first.matrixAutoUpdate
    mesh.renderOrder = first.renderOrder
    mesh.castShadow = first.castShadow
    mesh.receiveShadow = first.receiveShadow
    mesh.frustumCulled = first.frustumCulled
    // The members' layer (0 as loaded, the after-occlusion layer once the walk has moved them):
    // on 0, the walk moves the merged mesh the way it moved them.
    mesh.layers.mask = first.layers.mask
    mesh.raycast = () => {}
    // The rows follow the animator's writes into the members' materials, once per render call.
    mesh.onBeforeRender = (renderer) => {
      const frame = renderer.info.render.frame
      if (bucket.frame === frame) return
      bucket.frame = frame
      if (writeRows(bucket)) bucket.rows.needsUpdate = true
    }
    first.parent?.add(mesh)
    // The map root is frozen (`freezeStatic`): the mesh gets its world matrix here, once.
    mesh.updateMatrixWorld(true)
    for (const m of members) {
      markDrawnBy(m, mesh)
      this.hidden.push(m)
    }
    return mesh
  }

  private release(): void {
    for (const mesh of this.placed) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    for (const b of this.buckets) {
      b.atlas.dispose()
      b.rows.dispose()
    }
    for (const m of this.hidden) {
      m.visible = true
      clearDrawnBy(m)
    }
    this.placed = []
    this.hidden = []
    this.buckets = []
  }
}

/** chunks: `members` in runs whose pictures fit `maxLayers` layers and whose rows fit `maxRows`. */
function chunks(members: readonly GlowMesh[], maxLayers: number, maxRows: number): GlowMesh[][] {
  const out: GlowMesh[][] = []
  let run: GlowMesh[] = []
  let sources = new Set<THREE.Source>()
  for (const m of members) {
    const source = (m.material.map as THREE.Texture).source
    const grows = !sources.has(source)
    if (run.length > 0 && (run.length >= maxRows || (grows && sources.size >= maxLayers))) {
      out.push(run)
      run = []
      sources = new Set()
    }
    run.push(m)
    sources.add(source)
  }
  if (run.length > 0) out.push(run)
  return out
}

/** makeBucket: the array of the members' pictures (one layer per image: a uv-animated map's copy shares its original's) and their rows. */
function makeBucket(members: GlowMesh[]): Bucket {
  const layerOf = new Map<THREE.Source, number>()
  const pictures: THREE.Texture[] = []
  for (const m of members) {
    const map = m.material.map as THREE.Texture
    if (layerOf.has(map.source)) continue
    layerOf.set(map.source, pictures.length)
    pictures.push(map)
  }
  const facts = textureFacts(pictures[0])
  if (!facts) throw new Error('3D replay: a glow picture became unreadable between plan and batch')
  const plan: PlannedArray<THREE.Texture> = { width: facts.width, height: facts.height, settings: facts.settings, members: pictures }
  // The layered merge's arrays and upload; its one-row parameter texture is unused (never bound).
  const atlas = new LayeredAtlas([plan], new Float32Array(ROW_TEXELS * 4), 1)
  const data = new Float32Array(members.length * ROW_WIDTH * 4)
  const rows = new THREE.DataTexture(data, ROW_WIDTH, members.length, THREE.RGBAFormat, THREE.FloatType)
  rows.needsUpdate = true
  return { atlas, array: atlas.arrays[0], rows, data, members, layerOf, frame: -1 }
}

/**
 * batchGlows merges the map's see-through glows among `meshes` (see the header) into one mesh per
 * group and `cell`; the result's `dispose` removes the merged meshes and shows the originals again.
 * The result is also `window.__it3dGlowBatches`, for the console's A/B (`enabled`) and cell size
 * (`rebuild`).
 */
export function batchGlows(meshes: readonly THREE.Object3D[], cell = GLOW_BATCH_CELL): GlowBatches {
  if (!injectGlowRows({ vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader })) {
    console.warn('3D replay: three\'s basic shader changed, the see-through glows are left one draw each')
    return new GlowBatches([], cell)
  }
  const batches = new GlowBatches(meshes, cell)
  if (typeof window !== 'undefined') window.__it3dGlowBatches = batches
  return batches
}
