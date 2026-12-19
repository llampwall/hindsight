// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * plainBatch3d.ts — THE MAP'S PLAIN COLOR + EMISSIVE SURFACES, MERGED ACROSS MATERIALS IN A FEW DRAWS.
 *
 * The map's opaque lit surfaces that carry a color map AND an emissive map (mapModel's plain surfaces)
 * are one material and one draw each (146 on Streets). No two share a material, so `batchPlainSurfaces`
 * merges them across materials, the way `glowBatch3d` merges the glows: the pictures go into two texture
 * arrays per group (one for the color maps, one for the emissive maps), each surface's color, emissive
 * (times intensity), roughness, metalness, both picture layers and both uv transforms go into one row of a
 * small float texture (rewritten from the member's own material once per renderer frame), and one mesh
 * per group of surfaces that share everything else draws them. The merged material keeps the first
 * member's `onBeforeCompile` chain (baked light, fog guard) and adds the row injection after it.
 */
import * as THREE from 'three'

import { LayeredAtlas } from './layeredArrays3d'
import { textureFacts } from './layeredMerge3d'
import { ROW_TEXELS, WEBGL2_LIMITS, type PlannedArray } from './layeredPlan3d'
import { SCREEN_KEY, SCREEN_OUTGOING, injectScreenFamily, registerScreenMaterial, screenKeyOf, type ScreenInfo } from './screenFamily3d'
import { markDrawnBy, clearDrawnBy } from './surfaceProbe3d'
import { bucketOf, plainPicture, standIn } from './glowBatch3d'
import { meterGlowOf } from './emitterMeter3d'
import { liveProbeAtlas } from './probeAtlas3d'

/** The merged meshes' name, for the console and the scene census. */
export const PLAIN_BATCH_NAME = 'merged-plain'

/**
 * Texels of a surface's row: color, emissive, rough/metal (texel 2's spare channels carry the
 * probe slot: the atlas slot the fragment reads, -1 when the material's envMap is not the
 * atlas; and the exposure-meter factor, emitterMeter3d), then the color and emissive uv
 * transforms (3 columns each).
 */
export const ROW_WIDTH = 9

declare global {
  interface Window {
    /** The map's merged plain surfaces (`batchPlainSurfaces`): counts, the on/off switch for an A/B, and a rebuild at another cell size. */
    __it3dPlainBatches?: PlainBatches
  }
}

type PlainMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

/**
 * The caller's facts about a member's material: the reflection probe it was assigned, its
 * level-reflection value, and its probe-atlas slot (-1 when the material's envMap is not the
 * atlas). The slot is what the plain batch merges on instead of the probe: members whose
 * envMap is the atlas differ from one another only in the slot, which the row carries per
 * fragment.
 */
export interface PlainFacts {
  probeOf(m: THREE.Material): unknown
  reflectionOf(m: THREE.Material): number
  slotOf(m: THREE.Material): number
}

/**
 * plainCandidate: a plain mesh drawn by one opaque MeshStandardMaterial (not physical) with a color map
 * and an emissive map, no other maps, no vertex colors or wireframe, no armor uniforms. Its geometry is
 * indexed, ungrouped, unmorphed, drawn whole, and carries no `cMacro` attribute: what `batchPlainSurfaces`
 * may merge.
 */
export function plainCandidate(o: THREE.Object3D): o is PlainMesh {
  return plainRejection(o) === null
}

/**
 * plainRejection: why `o` is not a `plainCandidate`, the first test it fails (null when it is one). The
 * residual-material census (`drawCensus3d`, FRAME-RATE.md Round 1) reads it for the draws left alone.
 */
export function plainRejection(o: THREE.Object3D): string | null {
  const mesh = o as THREE.Mesh
  if (!mesh.isMesh) return 'not a mesh'
  if ((mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.BatchedMesh).isBatchedMesh) return 'instanced, skinned or batched'
  if (!mesh.visible) return 'hidden'
  if (mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return 'own onBeforeRender'
  const m = mesh.material
  if (Array.isArray(m)) return 'material array'
  if (!(m instanceof THREE.MeshStandardMaterial)) return 'not MeshStandardMaterial'
  if (m instanceof THREE.MeshPhysicalMaterial) return 'physical'
  if (!m.visible) return 'material hidden'
  if (m.transparent) return 'transparent'
  if (m.alphaTest !== 0 || m.alphaHash) return 'alpha cut'
  if (m.stencilWrite) return 'stencil'
  if (!m.map) return 'no color map'
  if (!plainPicture(m.map)) return 'color map not plain'
  if (!m.emissiveMap) return 'no emissive map'
  if (!plainPicture(m.emissiveMap)) return 'emissive map not plain'
  if (m.normalMap) return 'normal map'
  if (m.bumpMap || m.displacementMap) return 'bump or displacement map'
  if (m.roughnessMap || m.metalnessMap) return 'roughness or metalness map'
  if (m.aoMap || m.lightMap || m.alphaMap) return 'ao, light or alpha map'
  if (m.vertexColors) return 'vertex colors'
  if (m.wireframe) return 'wireframe'
  if (m.userData.armorUniforms) return 'armor uniforms'
  const g = mesh.geometry
  if (!g.index) return 'not indexed'
  if (g.groups.length > 0) return 'geometry groups'
  if (g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return 'draw range'
  if (Object.keys(g.morphAttributes).length > 0) return 'morph attributes'
  if (!g.hasAttribute('position')) return 'no position'
  if (g.hasAttribute('cMacro')) return 'cMacro attribute'
  return null
}

/** attributeSignature: an attribute's layout (size, normalization, array type), null when absent. */
function attributeSignature(g: THREE.BufferGeometry, name: string): string | null {
  const a = g.getAttribute(name)
  if (!a) return null
  const array = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data.array : (a as THREE.BufferAttribute).array
  return `${name}:${a.itemSize}:${a.normalized}:${array.constructor.name}`
}

/** The layout of every attribute the geometry carries, sorted: the key must match across a group (also `decalBatch3d`). */
export function attributeSignatures(g: THREE.BufferGeometry): string {
  return Object.keys(g.attributes).sort().map((n) => attributeSignature(g, n) ?? `!${n}`).join(',')
}

/** The render state every member of a merged mesh shares: everything three reads off the material but its color, emissive, roughness, metalness, the two maps and envmap. */
function stateKey(m: THREE.MeshStandardMaterial): string {
  return [
    m.side, m.shadowSide, m.flatShading, m.fog, m.dithering, m.depthTest, m.depthWrite, m.depthFunc,
    m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits, m.colorWrite, m.toneMapped, m.forceSinglePass,
    m.clippingPlanes?.length ?? 0, m.clipIntersection, m.clipShadows, m.premultipliedAlpha, m.opacity, m.blending,
  ].join(',')
}

/** The material's envmap rotation, as an array (three r170 keeps it on the material). */
export function envMapRotation(m: THREE.Material): string {
  const rot = (m as THREE.Material & { envMapRotation?: THREE.Euler }).envMapRotation
  return rot?.toArray().join(',') ?? ''
}

/** centerOf: the center of the box of the vertices `g`'s index reads (the node's frame). */
export function centerOf(g: THREE.BufferGeometry): THREE.Vector3 {
  const index = g.index as THREE.BufferAttribute
  const position = g.getAttribute('position')
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  for (let i = 0; i < index.count; i++) box.expandByPoint(v.fromBufferAttribute(position, index.getX(i)))
  return box.getCenter(v)
}

/** A planned merged mesh: its members, and the two texture arrays (color, emissive) they read. */
export interface PlainDraw {
  key: string
  buckets: [string, string]
  meshes: PlainMesh[]
}

/**
 * planPlainDraws groups the `plainCandidate`s of `meshes` that one mesh may draw (see the header): same
 * render state (`stateKey`), parent and local matrix, the material's program-cache key, the reflection
 * probe and level-reflection value, the two uv channels, the two picture arrays, render order, shadow and
 * culling flags, layers, attribute layout, and the same `cell` (0: one cell). Pure. A group may hold a
 * single mesh: the caller leaves those as they are.
 *
 * When the member materials' envMap is the probe atlas (`liveProbeAtlas`), the per-probe values
 * (the probe, the `envMapIntensity`, the level-reflection flag) come from the atlas's shared
 * tables instead, and the key merges across probes: it drops those three parts and adds
 * `atlas-<n>` (the slot count), so atlas and non-atlas members never mix. The slot itself is
 * per FRAGMENT (the row carries it), not per draw: a merged draw may hold members of
 * different probes.
 */
export function planPlainDraws(meshes: readonly THREE.Object3D[], facts: PlainFacts, cell = 0): PlainDraw[] {
  const ids = new Map<unknown, number>()
  const idOf = (o: unknown) => ids.get(o) ?? (ids.set(o, ids.size), ids.size - 1)
  const draws = new Map<string, PlainDraw>()
  const atlas = liveProbeAtlas()
  for (const o of meshes) {
    if (!plainCandidate(o) || !o.parent) continue
    const m = o.material
    const map = m.map as THREE.Texture
    const emissiveMap = m.emissiveMap as THREE.Texture
    const colorBucket = bucketOf(map)
    const emissiveBucket = bucketOf(emissiveMap)
    if (colorBucket === null || emissiveBucket === null) continue
    const g = o.geometry
    const at = cell > 0 ? centerOf(g).divideScalar(cell).floor().toArray().join(',') : '-'
    const probe = facts.probeOf(m)
    // The atlas merges across probes: its members' per-probe values are table reads, and the
    // key says so (an atlas and a non-atlas member never share a draw).
    const isAtlas = atlas !== null && m.envMap === atlas.target.texture
    const key = [
      idOf(o.parent), o.matrix.elements.join(','), stateKey(m), m.customProgramCacheKey(),
      isAtlas ? `atlas-${atlas.tiles.length}` : idOf(probe ?? m.envMap),
      isAtlas ? '' : m.envMapIntensity, isAtlas ? '' : facts.reflectionOf(m), envMapRotation(m),
      map.channel, emissiveMap.channel, colorBucket, emissiveBucket,
      o.renderOrder, o.castShadow, o.receiveShadow, o.frustumCulled, o.layers.mask,
      attributeSignatures(g), at, screenKeyOf(m),
    ].join('|')
    const draw = draws.get(key)
    if (draw) draw.meshes.push(o)
    else draws.set(key, { key, buckets: [colorBucket, emissiveBucket], meshes: [o] })
  }
  return [...draws.values()]
}

/** A texture array pair, their surfaces' rows, and the frame they were last read. */
interface Bucket {
  colorAtlas: LayeredAtlas
  emissiveAtlas: LayeredAtlas
  colorArray: THREE.Texture
  emissiveArray: THREE.Texture
  rows: THREE.DataTexture
  data: Float32Array
  members: PlainMesh[]
  colorLayerOf: Map<THREE.Source, number>
  emissiveLayerOf: Map<THREE.Source, number>
  frame: number
}

/**
 * writePlainRows writes each member's row from its material (color, the color map's layer, emissive times
 * intensity, the emissive map's layer, roughness and metalness, the probe slot, both maps' uv transforms,
 * three's `mapTransform` with each map's matrix refreshed as three refreshes it); returns whether any
 * value changed. `facts` supplies the slot (the caller's `PlainFacts.slotOf`; -1 when the
 * material's envMap is not the atlas).
 */
export function writePlainRows(bucket: Pick<Bucket, 'data' | 'members' | 'colorLayerOf' | 'emissiveLayerOf'>, facts: Pick<PlainFacts, 'slotOf'>): boolean {
  const { data, members, colorLayerOf, emissiveLayerOf } = bucket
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
    const emissiveMap = m.emissiveMap as THREE.Texture
    if (map.matrixAutoUpdate) map.updateMatrix()
    if (emissiveMap.matrixAutoUpdate) emissiveMap.updateMatrix()
    const o = r * ROW_WIDTH * 4
    put(o + 0, Math.fround(m.color.r))
    put(o + 1, Math.fround(m.color.g))
    put(o + 2, Math.fround(m.color.b))
    put(o + 3, colorLayerOf.get(map.source) ?? 0)
    put(o + 4, Math.fround(m.emissive.r * m.emissiveIntensity))
    put(o + 5, Math.fround(m.emissive.g * m.emissiveIntensity))
    put(o + 6, Math.fround(m.emissive.b * m.emissiveIntensity))
    put(o + 7, emissiveLayerOf.get(emissiveMap.source) ?? 0)
    put(o + 8, Math.fround(m.roughness))
    put(o + 9, Math.fround(m.metalness))
    // Texel 2's spare channel (element 10): the member's probe-atlas slot (its fragment's
    // `probeSlotRaw()` reads it); -1 when the member's envMap is not the atlas, NEAREST_SLOT
    // when it serves every captured probe (the chunk picks the nearest per fragment).
    put(o + 10, Math.fround(facts.slotOf(m)))
    // Texel 2's last channel (element 11): the member's exposure-meter factor (emitterMeter3d).
    put(o + 11, Math.fround(meterGlowOf(m)))
    const ce = map.matrix.elements
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) put(o + 4 * (3 + c) + k, Math.fround(ce[c * 3 + k]))
    const ee = emissiveMap.matrix.elements
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) put(o + 4 * (6 + c) + k, Math.fround(ee[c * 3 + k]))
  })
  return changed
}

// Replacements in three's MeshStandardMaterial (physical) shader (r170 chunks): the uniforms the row replaces.
const VERTEX_HEAD = /* glsl */ `
attribute float plainRow;
varying float vPlainRow;
uniform highp sampler2D uPlainRows;`
const VERTEX_UV = /* glsl */ `
	{
		// The surface's two uv transforms (three's mapTransform and emissiveMapTransform): the row's texels 3-5 and 6-8, its columns.
		int plainR = int( plainRow + 0.5 );
		mat3 plainColorTransform = mat3( texelFetch( uPlainRows, ivec2( 3, plainR ), 0 ).xyz, texelFetch( uPlainRows, ivec2( 4, plainR ), 0 ).xyz, texelFetch( uPlainRows, ivec2( 5, plainR ), 0 ).xyz );
		mat3 plainEmissiveTransform = mat3( texelFetch( uPlainRows, ivec2( 6, plainR ), 0 ).xyz, texelFetch( uPlainRows, ivec2( 7, plainR ), 0 ).xyz, texelFetch( uPlainRows, ivec2( 8, plainR ), 0 ).xyz );
		vMapUv = ( plainColorTransform * vec3( MAP_UV, 1 ) ).xy;
		vEmissiveMapUv = ( plainEmissiveTransform * vec3( EMISSIVEMAP_UV, 1 ) ).xy;
		vPlainRow = plainRow;
	}`
const FRAGMENT_HEAD = /* glsl */ `
#define PROBE_SLOT_OVERRIDE
uniform highp sampler2DArray uPlainMap;
uniform highp sampler2DArray uPlainEmissive;
uniform highp sampler2D uPlainRows;
varying float vPlainRow;
// The probe slot per fragment: the surface's row texel 2's spare channel (element 10: the
// member's atlas slot), -1 when the member's envMap is not the atlas, NEAREST_SLOT (-2) when
// the member serves every captured probe (the chunk's probeSlot() then picks per fragment).
// The merged material's own uProbeSlot is unused: the row is the slot for every member, and
// the merged draw may hold members of different probes.
float probeSlotRaw() { return texelFetch( uPlainRows, ivec2( 2, int( vPlainRow + 0.5 ) ), 0 ).z; }
// The member's exposure-meter factor (emitterMeter3d), its row's texel 2 last channel: the baked
// light's lighting-only chunk reads it in place of the material's own uniform.
#define METER_GLOW_K ( texelFetch( uPlainRows, ivec2( 2, int( vPlainRow + 0.5 ) ), 0 ).w )`
const DIFFUSE = 'vec4 diffuseColor = vec4( diffuse, opacity );'
// The row's texels 0-2: color (diffuse) + color layer; emissive x intensity + emissive layer; roughness + metalness.
const ROW_DIFFUSE = /* glsl */ `vec4 plainRow0 = texelFetch( uPlainRows, ivec2( 0, int( vPlainRow + 0.5 ) ), 0 );
	vec4 plainRow1 = texelFetch( uPlainRows, ivec2( 1, int( vPlainRow + 0.5 ) ), 0 );
	vec4 plainRow2 = texelFetch( uPlainRows, ivec2( 2, int( vPlainRow + 0.5 ) ), 0 );
	vec4 diffuseColor = vec4( plainRow0.rgb, opacity );`
const EMISSIVE = 'vec3 totalEmissiveRadiance = emissive;'
const ROW_EMISSIVE = 'vec3 totalEmissiveRadiance = plainRow1.rgb;'
// three's map_fragment, its sample taken from the color array at the row's color layer.
const ROW_MAP = /* glsl */ `vec4 sampledDiffuseColor = texture( uPlainMap, vec3( vMapUv, plainRow0.w ) );
	diffuseColor *= sampledDiffuseColor;`
// three's roughnessmap_fragment / metalnessmap_fragment, their scalar from the row.
const ROW_ROUGHNESS = 'float roughnessFactor = plainRow2.x;'
const ROW_METALNESS = 'float metalnessFactor = plainRow2.y;'
// three's emissivemap_fragment, its sample taken from the emissive array at the row's emissive layer.
const ROW_EMISSIVEMAP = /* glsl */ `vec4 emissiveColor = texture( uPlainEmissive, vec3( vEmissiveMapUv, plainRow1.w ) );
	totalEmissiveRadiance *= emissiveColor.rgb;`

const REPLACEMENTS: readonly { vertex: boolean; from: string; to: string }[] = [
  { vertex: true, from: '#include <common>', to: `#include <common>${VERTEX_HEAD}` },
  { vertex: true, from: '#include <uv_vertex>', to: `#include <uv_vertex>${VERTEX_UV}` },
  { vertex: false, from: '#include <common>', to: `#include <common>${FRAGMENT_HEAD}` },
  { vertex: false, from: DIFFUSE, to: ROW_DIFFUSE },
  { vertex: false, from: EMISSIVE, to: ROW_EMISSIVE },
  { vertex: false, from: '#include <map_fragment>', to: ROW_MAP },
  { vertex: false, from: '#include <roughnessmap_fragment>', to: ROW_ROUGHNESS },
  { vertex: false, from: '#include <metalnessmap_fragment>', to: ROW_METALNESS },
  { vertex: false, from: '#include <emissivemap_fragment>', to: ROW_EMISSIVEMAP },
]

/**
 * injectPlainRows rewrites a MeshStandardMaterial (physical) shader to read its color, emissive,
 * roughness, metalness, both uv transforms and both pictures from the surface's row and the two arrays;
 * returns false (shader unchanged) if three's shader lacks one of the lines it replaces.
 */
export function injectPlainRows(shader: { vertexShader: string; fragmentShader: string }): boolean {
  if (!REPLACEMENTS.every((r) => (r.vertex ? shader.vertexShader : shader.fragmentShader).includes(r.from))) return false
  for (const r of REPLACEMENTS) {
    if (r.vertex) shader.vertexShader = shader.vertexShader.replace(r.from, r.to)
    else shader.fragmentShader = shader.fragmentShader.replace(r.from, r.to)
  }
  return true
}

/**
 * rowMaterial: the members' material (a copy of the first's, keeping its `onBeforeCompile` chain), its
 * color, emissive, roughness, metalness, uv transforms and pictures read from the row and the two arrays.
 */
function rowMaterial(first: PlainMesh, colorAtlas: LayeredAtlas, emissiveAtlas: LayeredAtlas, colorArray: THREE.Texture, emissiveArray: THREE.Texture, rows: THREE.DataTexture): THREE.MeshStandardMaterial {
  const src = first.material
  const { userData } = src
  src.userData = {}
  const m = src.clone()
  src.userData = userData
  m.userData = {}
  const chain = src.onBeforeCompile
  const key = src.customProgramCacheKey.bind(src)
  m.color.set(1, 1, 1)
  m.emissive.set(1, 1, 1)
  m.emissiveIntensity = 1
  m.map = standIn((src.map as THREE.Texture).channel)
  m.emissiveMap = standIn((src.emissiveMap as THREE.Texture).channel)
  // The map cut's one shared plane array (`mapCut3d`), not the copy `clone` made of it.
  m.clippingPlanes = src.clippingPlanes
  // The screens' family (screenFamily3d): the members' terms from their first, the game's blend
  // over the row's lit and picture terms; '' for a draw of plain surfaces.
  const screen = (userData as Record<string, unknown> | undefined)?.[SCREEN_KEY] as ScreenInfo | undefined
  const screenKey = screenKeyOf(src)
  if (screen) registerScreenMaterial(m)
  const uniforms = { uPlainMap: { value: colorArray }, uPlainEmissive: { value: emissiveArray }, uPlainRows: { value: rows } }
  m.onBeforeCompile = function (shader, renderer) {
    // `this` is the first member: the baked light's chain reads its per-material level-reflection
    // uniform through `this` (`levelReflection(this)`), and that member's is the one `Lighting` sets.
    chain.call(src, shader, renderer)
    if (renderer instanceof THREE.WebGLRenderer) {
      colorAtlas.upload(renderer)
      emissiveAtlas.upload(renderer)
    }
    Object.assign(shader.uniforms, uniforms)
    if (!injectPlainRows(shader)) console.warn('3D replay: plain surface rows not injected')
    // The chain already injected the family through the member's own onBeforeCompile; this call
    // is idempotent and keeps the row material self-sufficient.
    if (screen && !injectScreenFamily(shader, screen)) console.warn('3D replay: a screen family was not injected into a batched draw')
  }
  m.customProgramCacheKey = () => key() + (screenKey ? '|plain-rows-v3' : '|plain-rows-v2')
  // Not guarded: the members' own chain (baked light, fog guard) already is, and is kept here.
  return m
}

/**
 * drawGeometry: the members' referenced vertices (every attribute they share, copied as they are) and
 * their rows (the `rowName` attribute), one index, in the members' order. Also `decalBatch3d`'s.
 */
export function drawGeometry<M extends THREE.Mesh>(members: readonly M[], rowOf: (m: M) => number, rowName = 'plainRow'): THREE.BufferGeometry {
  const names = Object.keys(members[0].geometry.attributes).sort()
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
  geometry.setAttribute(rowName, new THREE.BufferAttribute(rows, 1))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

/** The batches' counts, for the console line and the A/B. */
export interface PlainBatchStats {
  /** Candidate surfaces, and those a merged mesh draws. */
  surfaces: number
  merged: number
  /** Merged meshes placed, texture arrays built. */
  meshes: number
  arrays: number
  cell: number
}

/**
 * PlainBatches: the merged meshes `batchPlainSurfaces` placed. `enabled` (the console's A/B) shows either
 * them or the original surfaces; `rebuild(cell)` merges again at another cell size; `dispose` removes them
 * and shows the originals.
 */
export class PlainBatches {
  stats: PlainBatchStats = { surfaces: 0, merged: 0, meshes: 0, arrays: 0, cell: 0 }
  private placed: THREE.Mesh[] = []
  private hidden: PlainMesh[] = []
  private buckets: Bucket[] = []
  private on = true
  private readonly candidates: readonly THREE.Object3D[]
  private readonly facts: PlainFacts

  constructor(candidates: readonly THREE.Object3D[], facts: PlainFacts, cell: number) {
    this.candidates = candidates
    this.facts = facts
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

  rebuild(cell: number): PlainBatchStats {
    this.release()
    this.build(cell)
    return this.stats
  }

  dispose(): void {
    this.release()
    if (typeof window !== 'undefined' && window.__it3dPlainBatches === this) delete window.__it3dPlainBatches
  }

  private build(cell: number): void {
    const start = performance.now()
    // The candidates the last build hid are shown again by `release`: plan on what draws itself.
    const draws = planPlainDraws(this.candidates, this.facts, cell).filter((d) => d.meshes.length > 1)
    const surfaces = this.candidates.filter((o) => plainCandidate(o)).length
    const byPair = new Map<string, PlainMesh[]>()
    for (const d of draws) {
      const pair = d.buckets.join('\u0000')
      byPair.set(pair, [...(byPair.get(pair) ?? []), ...d.meshes])
    }
    const bucketOfMesh = new Map<PlainMesh, Bucket>()
    for (const members of byPair.values()) {
      // One color array, one emissive array (and one row texture) per WebGL 2 minimum: 256 layers, 2048 rows.
      for (const part of chunks(members, WEBGL2_LIMITS.maxLayers, WEBGL2_LIMITS.maxRows)) {
        const bucket = makeBucket(part)
        for (const m of part) bucketOfMesh.set(m, bucket)
        this.buckets.push(bucket)
      }
    }
    for (const d of draws) {
      // Members of one draw read one array pair: a draw split across two chunks becomes two draws.
      const split = new Map<Bucket, PlainMesh[]>()
      for (const m of d.meshes) {
        const b = bucketOfMesh.get(m) as Bucket
        split.set(b, [...(split.get(b) ?? []), m])
      }
      for (const [bucket, members] of split) {
        if (members.length < 2) continue
        this.placed.push(this.place(bucket, members))
      }
    }
    for (const b of this.buckets) writePlainRows(b, this.facts)
    this.stats = { surfaces, merged: this.hidden.length, meshes: this.placed.length, arrays: this.buckets.length * 2, cell }
    this.enabled = this.on
    if (this.placed.length > 0) {
      console.info(
        `3D replay: plain surfaces, ${surfaces} surfaces -> ${surfaces - this.hidden.length + this.placed.length} draws ` +
          `(${this.placed.length} merged meshes for ${this.hidden.length}, ${this.buckets.length * 2} arrays, cell ${cell || 'none'}), ${Math.round(performance.now() - start)} ms`,
      )
    }
  }

  /** place puts under the members' node the mesh that draws them, and hides them. */
  private place(bucket: Bucket, members: PlainMesh[]): THREE.Mesh {
    const first = members[0]
    const rowOf = new Map(bucket.members.map((m, r) => [m, r]))
    const mesh = new THREE.Mesh(
      drawGeometry(members, (m) => rowOf.get(m) as number),
      rowMaterial(first, bucket.colorAtlas, bucket.emissiveAtlas, bucket.colorArray, bucket.emissiveArray, bucket.rows),
    )
    mesh.name = PLAIN_BATCH_NAME
    mesh.position.copy(first.position)
    mesh.quaternion.copy(first.quaternion)
    mesh.scale.copy(first.scale)
    mesh.matrix.copy(first.matrix)
    mesh.matrixAutoUpdate = first.matrixAutoUpdate
    mesh.renderOrder = first.renderOrder
    mesh.castShadow = first.castShadow
    mesh.receiveShadow = first.receiveShadow
    mesh.frustumCulled = first.frustumCulled
    // The members' layer: on it, the walk moves the merged mesh the way it moved them.
    mesh.layers.mask = first.layers.mask
    mesh.raycast = () => {}
    // The envmap follows the first member's (the members share it, the key says so); the rows follow the
    // animators' writes into the members' materials, once per renderer frame.
    mesh.onBeforeRender = (renderer) => {
      const f = first.material
      // A recapture swaps the probe texture (same presence), reflections off removes it: follow both;
      // only a change of presence changes the program.
      if (mesh.material.envMap !== f.envMap) {
        if (Boolean(mesh.material.envMap) !== Boolean(f.envMap)) mesh.material.needsUpdate = true
        mesh.material.envMap = f.envMap
      }
      mesh.material.envMapIntensity = f.envMapIntensity
      const frame = renderer.info.render.frame
      if (bucket.frame === frame) return
      bucket.frame = frame
      if (writePlainRows(bucket, this.facts)) bucket.rows.needsUpdate = true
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
      b.colorAtlas.dispose()
      b.emissiveAtlas.dispose()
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

/** chunks: `members` in runs whose pictures fit `maxLayers` layers (color and emissive) and whose rows fit `maxRows`. */
function chunks(members: readonly PlainMesh[], maxLayers: number, maxRows: number): PlainMesh[][] {
  const out: PlainMesh[][] = []
  let run: PlainMesh[] = []
  let colorSources = new Set<THREE.Source>()
  let emissiveSources = new Set<THREE.Source>()
  for (const m of members) {
    const csrc = (m.material.map as THREE.Texture).source
    const esrc = (m.material.emissiveMap as THREE.Texture).source
    const grows = !colorSources.has(csrc) || !emissiveSources.has(esrc)
    if (run.length > 0 && (run.length >= maxRows || (grows && (colorSources.size >= maxLayers || emissiveSources.size >= maxLayers)))) {
      out.push(run)
      run = []
      colorSources = new Set()
      emissiveSources = new Set()
    }
    run.push(m)
    colorSources.add(csrc)
    emissiveSources.add(esrc)
  }
  if (run.length > 0) out.push(run)
  return out
}

/** makeBucket: the color and emissive arrays of the members' pictures (one layer per image) and their rows. */
function makeBucket(members: PlainMesh[]): Bucket {
  const colorLayerOf = new Map<THREE.Source, number>()
  const emissiveLayerOf = new Map<THREE.Source, number>()
  const colorPictures: THREE.Texture[] = []
  const emissivePictures: THREE.Texture[] = []
  for (const m of members) {
    const map = m.material.map as THREE.Texture
    if (!colorLayerOf.has(map.source)) {
      colorLayerOf.set(map.source, colorPictures.length)
      colorPictures.push(map)
    }
    const emissiveMap = m.material.emissiveMap as THREE.Texture
    if (!emissiveLayerOf.has(emissiveMap.source)) {
      emissiveLayerOf.set(emissiveMap.source, emissivePictures.length)
      emissivePictures.push(emissiveMap)
    }
  }
  const colorFacts = textureFacts(colorPictures[0])
  const emissiveFacts = textureFacts(emissivePictures[0])
  if (!colorFacts || !emissiveFacts) throw new Error('3D replay: a plain surface picture became unreadable between plan and batch')
  const colorPlan: PlannedArray<THREE.Texture> = { width: colorFacts.width, height: colorFacts.height, settings: colorFacts.settings, members: colorPictures }
  const emissivePlan: PlannedArray<THREE.Texture> = { width: emissiveFacts.width, height: emissiveFacts.height, settings: emissiveFacts.settings, members: emissivePictures }
  // The layered merge's arrays and upload; its one-row parameter texture is unused (never bound).
  const colorAtlas = new LayeredAtlas([colorPlan], new Float32Array(ROW_TEXELS * 4), 1)
  const emissiveAtlas = new LayeredAtlas([emissivePlan], new Float32Array(ROW_TEXELS * 4), 1)
  const data = new Float32Array(members.length * ROW_WIDTH * 4)
  const rows = new THREE.DataTexture(data, ROW_WIDTH, members.length, THREE.RGBAFormat, THREE.FloatType)
  rows.needsUpdate = true
  return { colorAtlas, emissiveAtlas, colorArray: colorAtlas.arrays[0], emissiveArray: emissiveAtlas.arrays[0], rows, data, members, colorLayerOf, emissiveLayerOf, frame: -1 }
}

/**
 * batchPlainSurfaces merges the map's plain color + emissive surfaces among `candidates` (see the header)
 * into one mesh per group and `cell`; the result's `dispose` removes the merged meshes and shows the
 * originals again. The result is also `window.__it3dPlainBatches`, for the console's A/B (`enabled`) and
 * cell size (`rebuild`).
 */
export function batchPlainSurfaces(candidates: readonly THREE.Object3D[], facts: PlainFacts, cell = 0): PlainBatches {
  if (!injectPlainRows({ vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader }) ||
    !THREE.ShaderLib.physical.fragmentShader.includes(SCREEN_OUTGOING)) {
    console.warn('3D replay: three\'s standard shader changed, the plain surfaces are left one draw each')
    return new PlainBatches([], facts, cell)
  }
  const batches = new PlainBatches(candidates, facts, cell)
  if (typeof window !== 'undefined') window.__it3dPlainBatches = batches
  return batches
}
