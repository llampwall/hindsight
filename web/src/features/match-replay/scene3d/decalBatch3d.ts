// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * decalBatch3d.ts — THE MAP'S BLENDED DECAL PRINTS IN A FEW DRAW CALLS.
 *
 * The map's colored sheet decals and layered decals (`mapModel.decalPrintMaterial`: hazard stripes,
 * graffiti, posters) are lit standard materials, normal alpha blended, depth write off, one per game
 * material, so one draw each in the after-occlusion pass (Streets: 101 meshes over 65 materials).
 * `batchDecalPrints` merges them across materials at load time, after the probes, the way
 * `plainBatch3d` merges the opaque color + emissive surfaces:
 *
 *  - the color maps go into one texture array per size and settings, the normal maps into another
 *    (`textureFacts` buckets, the layered merge's `LayeredAtlas` fills them);
 *  - each surface's tint (color), opacity, both picture layers, its probe-atlas slot and both uv
 *    transforms go into one row of a small float texture (`ROW_WIDTH` texels), rewritten from the
 *    member's own material once per renderer frame; each vertex carries its surface's row
 *    (`decalRow`);
 *  - one mesh per group of surfaces that share everything else (see `planDecalDraws`) and lie in
 *    the same `DECAL_BATCH_CELL` cell. Its material is a copy of the first member's that keeps that
 *    member's `onBeforeCompile` chain (level fog, guard and specular antialiasing, baked light with
 *    the probe atlas graft) and adds the row injection after it, so a decal is lit as before; its
 *    program key is the member's key plus `|decal-rows-v1-<arrays>`, so it carries every graft token
 *    the members' keys carry (`BAKED_TOKEN` included).
 *
 * Candidates are known by the mark `decalPrintMaterial` sets (`userData[DECAL_PRINT_KEY]`, kept by
 * the probe copies, `Lighting.copyPerProbe`), never guessed from their state. The stencil decals
 * (`decalStencilMaterial`: an `alphaMap`, no `map`) carry no mark and keep one draw each.
 *
 * TEXTURE UNITS (WebGL 2 guarantees 16 per fragment shader). A decal print as drawn before: its
 * color map, its normal map, its envMap (the probe atlas or a probe), the sun's shadow map, and the
 * baked light's `uBakedIrr` (the lamps, the indirect occlusion and the level fog read the same
 * sampler): 5. The merged material: the color array, the normal array and the row texture in place
 * of the two maps (the stand-in maps keep three's USE_MAP / USE_NORMALMAP paths and are never sampled,
 * so the compiler drops them), the same envMap, shadow map and `uBakedIrr`: 6, within 16. The row
 * texture is also read by the vertex shader (the uv transforms): one unit there.
 *
 * ORDER. These decals are normal alpha blended: where two of them overlap on screen, the one drawn
 * last is on top. Drawn apart, three sorted them back to front by their centers (render order
 * first). A merged mesh draws its members in index order, so a group holds only members of one
 * render order, and they are placed in a fixed order: the order of `candidates` as the caller gives
 * them (mapModel: the map's scene traversal order). Only members that share parent, local matrix,
 * render order, layers and every state field, in one spatial cell (like `planGlowDraws`), are merged.
 * No depth sort is invented. Whether members of one merged mesh overlap at all is counted at build
 * (`stats.overlaps`: member pairs whose world boxes intersect, touching counted), logged in dev.
 * Against other see-through objects (glass, glows, smoke), the merged mesh sorts by its own center;
 * the cell keeps that near each member's.
 *
 * The original surfaces stay in the scene, hidden (`markDrawnBy`), like the other batches'.
 */
import * as THREE from 'three'

import { markPure } from './flatDraw3d'
import { bucketOf, plainPicture, standIn } from './glowBatch3d'
import { batchAtlas, type LayeredAtlas } from './layeredArrays3d'
import { textureFacts } from './layeredMerge3d'
import { WEBGL2_LIMITS } from './layeredPlan3d'
import { attributeSignatures, centerOf, drawGeometry, envMapRotation, type PlainFacts } from './plainBatch3d'
import { liveProbeAtlas } from './probeAtlas3d'
import { clearDrawnBy, markDrawnBy } from './surfaceProbe3d'

/** The material mark `decalPrintMaterial` sets: the only way a surface becomes a candidate. */
export const DECAL_PRINT_KEY = 'decalPrint'

/** The cell (u, about 3 m each) the merged surfaces' centers share; 0 merges across the whole map. */
export const DECAL_BATCH_CELL = 16

/** The merged meshes' name, for the console and the scene census. */
export const DECAL_BATCH_NAME = 'merged-decal'

/**
 * Texels of a surface's row: 0 tint rgb + color layer; 1 opacity, normal layer, probe slot, spare;
 * 2-4 the color map's uv transform columns; 5-7 the normal map's (identity without one).
 */
export const ROW_WIDTH = 8

declare global {
  interface Window {
    /** The map's merged decal prints (`batchDecalPrints`): counts, the on/off switch for an A/B, and a rebuild at another cell size. */
    __it3dDecalBatches?: DecalBatches
  }
}

/** The facts the plain batch takes (probe, level reflection, atlas slot), read the same way here. */
export type DecalFacts = PlainFacts

type DecalMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

/** isDecalPrint: `material` was made by `decalPrintMaterial` (or is a probe copy of one). */
export function isDecalPrint(material: THREE.Material | THREE.Material[]): boolean {
  return !Array.isArray(material) && material.userData?.[DECAL_PRINT_KEY] === true
}

/** The uv attribute a map's channel reads. */
function uvName(channel: number): string {
  return channel === 0 ? 'uv' : `uv${channel}`
}

/**
 * decalCandidate: a plain mesh drawn by one marked decal print (`isDecalPrint`), a lit standard
 * material (not physical), transparent with no depth write, with a color map, an optional
 * tangent-space normal map, and no other map; its geometry indexed, ungrouped, unmorphed, drawn
 * whole, with the uv sets its maps read: what `batchDecalPrints` may merge.
 */
export function decalCandidate(o: THREE.Object3D): o is DecalMesh {
  const mesh = o as THREE.Mesh
  if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.BatchedMesh).isBatchedMesh) return false
  if (!mesh.visible || mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return false
  const m = mesh.material
  if (!isDecalPrint(m)) return false
  if (!(m instanceof THREE.MeshStandardMaterial) || m instanceof THREE.MeshPhysicalMaterial || !m.visible) return false
  if (!m.transparent || m.depthWrite || m.stencilWrite) return false
  if (!m.map || !plainPicture(m.map)) return false
  if (m.normalMap && (!plainPicture(m.normalMap) || m.normalMapType !== THREE.TangentSpaceNormalMap)) return false
  if (m.emissiveMap || m.alphaMap || m.aoMap || m.lightMap || m.bumpMap || m.displacementMap || m.roughnessMap || m.metalnessMap) return false
  if (m.vertexColors || m.wireframe || m.userData.armorUniforms) return false
  const g = mesh.geometry
  if (!g.index || g.groups.length > 0 || g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return false
  if (Object.keys(g.morphAttributes).length > 0) return false
  if (!g.hasAttribute('position') || !g.hasAttribute(uvName(m.map.channel))) return false
  return !m.normalMap || g.hasAttribute(uvName(m.normalMap.channel))
}

/**
 * The render state every member of a merged mesh shares: everything three reads off the material
 * but its tint, opacity, the two maps and the envmap (keyed apart, `planDecalDraws`).
 */
function stateKey(m: THREE.MeshStandardMaterial): string {
  return [
    m.side, m.shadowSide, m.flatShading, m.fog, m.dithering, m.depthTest, m.depthWrite, m.depthFunc,
    m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits, m.colorWrite, m.toneMapped, m.forceSinglePass,
    m.clippingPlanes?.length ?? 0, m.clipIntersection, m.clipShadows, m.premultipliedAlpha, m.transparent,
    m.blending, m.blendEquation, m.blendSrc, m.blendDst, m.blendEquationAlpha, m.blendSrcAlpha, m.blendDstAlpha, m.blendColor.getHexString(), m.blendAlpha,
    m.alphaTest, m.alphaHash, m.alphaToCoverage, m.roughness, m.metalness, m.emissive.getHexString(), m.emissiveIntensity,
    m.normalScale.x, m.normalScale.y, m.normalMapType, m.map?.channel, m.normalMap?.channel ?? '-',
  ].join(',')
}

/** The object's local matrix: its position, rotation and scale when three recomposes it (a part `drawParts` just placed has not been yet). */
function localMatrix(o: THREE.Object3D): THREE.Matrix4 {
  return o.matrixAutoUpdate ? new THREE.Matrix4().compose(o.position, o.quaternion, o.scale) : o.matrix
}

/** A planned merged mesh: its members in draw order, and the two texture arrays (color, normal or none) they read. */
export interface DecalDraw {
  key: string
  buckets: [string, string | null]
  meshes: DecalMesh[]
}

/**
 * planDecalDraws groups the `decalCandidate`s of `meshes` that one mesh may draw (see the header):
 * same parent and local matrix, render state (`stateKey`), program key, reflection (the probe and
 * level reflection, or the probe atlas, whose slot the row carries per fragment, as `planPlainDraws`
 * does), envmap rotation, picture arrays, render order, shadow and culling flags, layers, attribute
 * layout, and the same `cell` (0: one cell). Members keep the order of `meshes` (the caller's scene
 * order); a group's members share one render order. Pure. A group may hold a single mesh: the caller
 * leaves those as they are.
 */
export function planDecalDraws(meshes: readonly THREE.Object3D[], facts: DecalFacts, cell = DECAL_BATCH_CELL): DecalDraw[] {
  const ids = new Map<unknown, number>()
  const idOf = (o: unknown) => ids.get(o) ?? (ids.set(o, ids.size), ids.size - 1)
  const draws = new Map<string, DecalDraw>()
  const atlas = liveProbeAtlas()
  for (const o of meshes) {
    if (!decalCandidate(o) || !o.parent) continue
    const m = o.material
    const colorBucket = bucketOf(m.map as THREE.Texture)
    const normalBucket = m.normalMap ? bucketOf(m.normalMap) : null
    if (colorBucket === null || (m.normalMap && normalBucket === null)) continue
    const g = o.geometry
    const at = cell > 0 ? centerOf(g).divideScalar(cell).floor().toArray().join(',') : '-'
    const isAtlas = atlas !== null && m.envMap === atlas.target.texture
    const key = [
      idOf(o.parent), localMatrix(o).elements.join(','), stateKey(m), m.customProgramCacheKey(),
      isAtlas ? `atlas-${atlas.tiles.length}` : idOf(facts.probeOf(m) ?? m.envMap),
      isAtlas ? '' : m.envMapIntensity, isAtlas ? '' : facts.reflectionOf(m), envMapRotation(m),
      colorBucket, normalBucket ?? '-',
      o.renderOrder, o.castShadow, o.receiveShadow, o.frustumCulled, o.layers.mask,
      attributeSignatures(g), at,
    ].join('|')
    const draw = draws.get(key)
    if (draw) draw.meshes.push(o)
    else draws.set(key, { key, buckets: [colorBucket, normalBucket], meshes: [o] })
  }
  return [...draws.values()]
}

/** A texture array pair, their surfaces' rows, and the frame they were last read. */
interface Bucket {
  colorAtlas: LayeredAtlas
  normalAtlas: LayeredAtlas | null
  colorArray: THREE.Texture
  normalArray: THREE.Texture | null
  rows: THREE.DataTexture
  data: Float32Array
  members: DecalMesh[]
  colorLayerOf: Map<THREE.Source, number>
  normalLayerOf: Map<THREE.Source, number>
  frame: number
}

const IDENTITY3 = new THREE.Matrix3()

/**
 * writeDecalRows writes each member's row from its material (tint, the color map's layer; opacity,
 * the normal map's layer, the probe slot; both maps' uv transforms, three's `mapTransform` and
 * `normalMapTransform` with each map's matrix refreshed as three refreshes it); returns whether any
 * value changed. `facts` supplies the slot (-1 when the material's envMap is not the atlas).
 */
export function writeDecalRows(bucket: Pick<Bucket, 'data' | 'members' | 'colorLayerOf' | 'normalLayerOf'>, facts: Pick<DecalFacts, 'slotOf'>): boolean {
  const { data, members, colorLayerOf, normalLayerOf } = bucket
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
    const normalMap = m.normalMap
    if (map.matrixAutoUpdate) map.updateMatrix()
    if (normalMap?.matrixAutoUpdate) normalMap.updateMatrix()
    const o = r * ROW_WIDTH * 4
    // Float32 like the uniforms three uploads: compare after the same rounding.
    put(o + 0, Math.fround(m.color.r))
    put(o + 1, Math.fround(m.color.g))
    put(o + 2, Math.fround(m.color.b))
    put(o + 3, colorLayerOf.get(map.source) ?? 0)
    put(o + 4, Math.fround(m.opacity))
    put(o + 5, normalMap ? normalLayerOf.get(normalMap.source) ?? 0 : 0)
    // The member's probe-atlas slot (its fragment's `probeSlotRaw()` reads it); -1 when its envMap
    // is not the atlas, NEAREST_SLOT when it serves every captured probe.
    put(o + 6, Math.fround(facts.slotOf(m)))
    put(o + 7, 0)
    const ce = map.matrix.elements
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) put(o + 4 * (2 + c) + k, Math.fround(ce[c * 3 + k]))
    const ne = (normalMap?.matrix ?? IDENTITY3).elements
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) put(o + 4 * (5 + c) + k, Math.fround(ne[c * 3 + k]))
  })
  return changed
}

// Replacements in three's MeshStandardMaterial (physical) shader (r170 chunks): the uniforms the row replaces.
const VERTEX_HEAD = /* glsl */ `
attribute float decalRow;
varying float vDecalRow;
uniform highp sampler2D uDecalRows;`
const VERTEX_UV = /* glsl */ `
	{
		// The surface's uv transforms (three's mapTransform and normalMapTransform): the row's texels 2-4 and 5-7, its columns.
		int decalR = int( decalRow + 0.5 );
		mat3 decalMapTransform = mat3( texelFetch( uDecalRows, ivec2( 2, decalR ), 0 ).xyz, texelFetch( uDecalRows, ivec2( 3, decalR ), 0 ).xyz, texelFetch( uDecalRows, ivec2( 4, decalR ), 0 ).xyz );
		vMapUv = ( decalMapTransform * vec3( MAP_UV, 1 ) ).xy;
		#ifdef USE_NORMALMAP
		mat3 decalNormalTransform = mat3( texelFetch( uDecalRows, ivec2( 5, decalR ), 0 ).xyz, texelFetch( uDecalRows, ivec2( 6, decalR ), 0 ).xyz, texelFetch( uDecalRows, ivec2( 7, decalR ), 0 ).xyz );
		vNormalMapUv = ( decalNormalTransform * vec3( NORMALMAP_UV, 1 ) ).xy;
		#endif
		vDecalRow = decalRow;
	}`
const FRAGMENT_HEAD = /* glsl */ `
#define PROBE_SLOT_OVERRIDE
uniform highp sampler2DArray uDecalMap;
#ifdef USE_NORMALMAP
uniform highp sampler2DArray uDecalNormal;
#endif
uniform highp sampler2D uDecalRows;
varying float vDecalRow;
// The probe slot per fragment: the surface's row texel 1's z (the member's atlas slot), as the plain
// batch reads its own; the merged material's uProbeSlot is unused.
float probeSlotRaw() { return texelFetch( uDecalRows, ivec2( 1, int( vDecalRow + 0.5 ) ), 0 ).z; }`
const DIFFUSE = 'vec4 diffuseColor = vec4( diffuse, opacity );'
// The row's texels 0 and 1: tint (diffuse) + color layer; opacity + normal layer. A triangle's three
// vertices carry the same row: the interpolated value rounds to it.
const ROW_DIFFUSE = /* glsl */ `vec4 decalRow0 = texelFetch( uDecalRows, ivec2( 0, int( vDecalRow + 0.5 ) ), 0 );
	vec4 decalRow1 = texelFetch( uDecalRows, ivec2( 1, int( vDecalRow + 0.5 ) ), 0 );
	vec4 diffuseColor = vec4( decalRow0.rgb, decalRow1.x );`
// three's map_fragment, its sample taken from the color array at the row's color layer.
const ROW_MAP = /* glsl */ `vec4 sampledDiffuseColor = texture( uDecalMap, vec3( vMapUv, decalRow0.w ) );
	diffuseColor *= sampledDiffuseColor;`
// three's normal_fragment_maps for a tangent-space map (the only kind a candidate carries), its sample
// taken from the normal array at the row's normal layer; nothing without a normal map, as three's.
const ROW_NORMAL = /* glsl */ `#ifdef USE_NORMALMAP_TANGENTSPACE
	vec3 mapN = texture( uDecalNormal, vec3( vNormalMapUv, decalRow1.y ) ).xyz * 2.0 - 1.0;
	mapN.xy *= normalScale;
	normal = normalize( tbn * mapN );
#endif`

const REPLACEMENTS: readonly { vertex: boolean; from: string; to: string }[] = [
  { vertex: true, from: '#include <common>', to: `#include <common>${VERTEX_HEAD}` },
  { vertex: true, from: '#include <uv_vertex>', to: `#include <uv_vertex>${VERTEX_UV}` },
  { vertex: false, from: '#include <common>', to: `#include <common>${FRAGMENT_HEAD}` },
  { vertex: false, from: DIFFUSE, to: ROW_DIFFUSE },
  { vertex: false, from: '#include <map_fragment>', to: ROW_MAP },
  { vertex: false, from: '#include <normal_fragment_maps>', to: ROW_NORMAL },
]

/**
 * injectDecalRows rewrites a MeshStandardMaterial (physical) shader to read its tint, opacity, both uv
 * transforms, both pictures and its probe slot from the surface's row and the arrays; returns false
 * (shader unchanged) if three's shader lacks one of the lines it replaces.
 */
export function injectDecalRows(shader: { vertexShader: string; fragmentShader: string }): boolean {
  if (!REPLACEMENTS.every((r) => (r.vertex ? shader.vertexShader : shader.fragmentShader).includes(r.from))) return false
  for (const r of REPLACEMENTS) {
    if (r.vertex) shader.vertexShader = shader.vertexShader.replace(r.from, r.to)
    else shader.fragmentShader = shader.fragmentShader.replace(r.from, r.to)
  }
  return true
}

/** The token the merged material adds to its first member's program key, with its array count. */
export function decalRowsToken(arrays: number): string {
  return `|decal-rows-v1-${arrays}`
}

/**
 * rowMaterial: the members' material (a copy of the first's, keeping its `onBeforeCompile` chain and
 * its constant normal, `giveFiniteNormal`), its tint, opacity, uv transforms and pictures read from
 * the row and the arrays.
 */
function rowMaterial(first: DecalMesh, bucket: Bucket): THREE.MeshStandardMaterial {
  const src = first.material
  const { userData } = src
  src.userData = {}
  const m = src.clone()
  src.userData = userData
  // No mark: the merged material is never a candidate itself.
  m.userData = {}
  const chain = src.onBeforeCompile
  const key = src.customProgramCacheKey.bind(src)
  const defaults = (src as THREE.Material & { defaultAttributeValues?: unknown }).defaultAttributeValues
  if (defaults !== undefined) Object.assign(m, { defaultAttributeValues: defaults })
  m.color.set(1, 1, 1)
  m.opacity = 1
  m.map = standIn((src.map as THREE.Texture).channel)
  m.normalMap = src.normalMap ? standIn(src.normalMap.channel) : null
  // The map cut's one shared plane array (`mapCut3d`), not the copy `clone` made of it.
  m.clippingPlanes = src.clippingPlanes
  const uniforms: Record<string, THREE.IUniform> = { uDecalMap: { value: bucket.colorArray }, uDecalRows: { value: bucket.rows } }
  if (bucket.normalArray) uniforms.uDecalNormal = { value: bucket.normalArray }
  m.onBeforeCompile = function (shader, renderer) {
    // `this` is the first member: the baked light's chain reads its per-material uniforms through it
    // (`levelReflection(this)`, `probeSlotOf(this)`), as the plain batch's does.
    chain.call(src, shader, renderer)
    if (renderer instanceof THREE.WebGLRenderer) {
      bucket.colorAtlas.upload(renderer)
      bucket.normalAtlas?.upload(renderer)
    }
    Object.assign(shader.uniforms, uniforms)
    if (!injectDecalRows(shader)) console.warn('3D replay: decal print rows not injected')
  }
  const token = decalRowsToken(bucket.normalArray ? 2 : 1)
  m.customProgramCacheKey = () => key() + token
  // Not guarded again: the members' own chain (level fog, guard, baked light) already is, and is kept here.
  return m
}

/** worldBox: the world box of the vertices `mesh`'s index reads. */
function worldBox(mesh: THREE.Mesh, matrixWorld: THREE.Matrix4): THREE.Box3 {
  const g = mesh.geometry
  const index = g.index as THREE.BufferAttribute
  const position = g.getAttribute('position')
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  for (let i = 0; i < index.count; i++) box.expandByPoint(v.fromBufferAttribute(position, index.getX(i)))
  return box.applyMatrix4(matrixWorld)
}

/** overlapPairs: the member pairs whose world boxes intersect (touching counted), under `matrixWorld` (the members share it). */
export function overlapPairs(members: readonly THREE.Mesh[], matrixWorld: THREE.Matrix4): number {
  const boxes = members.map((m) => worldBox(m, matrixWorld))
  let pairs = 0
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (boxes[i].intersectsBox(boxes[j])) pairs++
  return pairs
}

/** The batches' counts, for the console line and the A/B. */
export interface DecalBatchStats {
  /** Candidate surfaces, and those a merged mesh draws. */
  surfaces: number
  merged: number
  /** Merged meshes placed, texture arrays built. */
  meshes: number
  arrays: number
  cell: number
  /** Member pairs of one merged mesh whose world boxes intersect: where the fixed member order could show. */
  overlaps: number
}

/**
 * DecalBatches: the merged meshes `batchDecalPrints` placed. `enabled` (the console's A/B) shows either
 * them or the original surfaces; `rebuild(cell)` merges again at another cell size; `dispose` removes
 * them and shows the originals.
 */
export class DecalBatches {
  stats: DecalBatchStats = { surfaces: 0, merged: 0, meshes: 0, arrays: 0, cell: 0, overlaps: 0 }
  private placed: THREE.Mesh[] = []
  private hidden: DecalMesh[] = []
  private buckets: Bucket[] = []
  private on = true
  private readonly candidates: readonly THREE.Object3D[]
  private readonly facts: DecalFacts

  constructor(candidates: readonly THREE.Object3D[], facts: DecalFacts, cell: number) {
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

  rebuild(cell: number): DecalBatchStats {
    this.release()
    this.build(cell)
    return this.stats
  }

  dispose(): void {
    this.release()
    if (typeof window !== 'undefined' && window.__it3dDecalBatches === this) delete window.__it3dDecalBatches
  }

  private build(cell: number): void {
    const start = performance.now()
    // The candidates the last build hid are shown again by `release`: plan on what draws itself.
    const draws = planDecalDraws(this.candidates, this.facts, cell).filter((d) => d.meshes.length > 1)
    const surfaces = this.candidates.filter((o) => decalCandidate(o)).length
    const byPair = new Map<string, DecalMesh[]>()
    for (const d of draws) {
      const pair = `${d.buckets[0]}\u0000${d.buckets[1] ?? '-'}`
      byPair.set(pair, [...(byPair.get(pair) ?? []), ...d.meshes])
    }
    const bucketOfMesh = new Map<DecalMesh, Bucket>()
    for (const members of byPair.values()) {
      // One color array, one normal array (and one row texture) per WebGL 2 minimum: 256 layers, 2048 rows.
      for (const part of chunks(members, WEBGL2_LIMITS.maxLayers, WEBGL2_LIMITS.maxRows)) {
        const bucket = makeBucket(part)
        for (const m of part) bucketOfMesh.set(m, bucket)
        this.buckets.push(bucket)
      }
    }
    let overlaps = 0
    for (const d of draws) {
      // Members of one draw read one array pair: a draw split across two chunks becomes two draws.
      const split = new Map<Bucket, DecalMesh[]>()
      for (const m of d.meshes) {
        const b = bucketOfMesh.get(m) as Bucket
        split.set(b, [...(split.get(b) ?? []), m])
      }
      for (const [bucket, members] of split) {
        if (members.length < 2) continue
        const mesh = this.place(bucket, members)
        overlaps += overlapPairs(members, mesh.matrixWorld)
        this.placed.push(mesh)
      }
    }
    for (const b of this.buckets) writeDecalRows(b, this.facts)
    const arrays = this.buckets.reduce((n, b) => n + (b.normalArray ? 2 : 1), 0)
    this.stats = { surfaces, merged: this.hidden.length, meshes: this.placed.length, arrays, cell, overlaps }
    this.enabled = this.on
    if (this.placed.length > 0) {
      console.info(
        `3D replay: decal prints, ${surfaces} surfaces -> ${surfaces - this.hidden.length + this.placed.length} draws ` +
          `(${this.placed.length} merged meshes for ${this.hidden.length}, ${arrays} arrays, cell ${cell || 'none'}), ${Math.round(performance.now() - start)} ms`,
      )
      if (import.meta.env.DEV) console.info(`3D replay: decal prints, ${overlaps} member pairs of a merged mesh with intersecting world boxes`)
    }
  }

  /** place puts under the members' node the mesh that draws them (in their order), and hides them. */
  private place(bucket: Bucket, members: DecalMesh[]): THREE.Mesh {
    const first = members[0]
    const rowOf = new Map(bucket.members.map((m, r) => [m, r]))
    const mesh = new THREE.Mesh(drawGeometry(members, (m) => rowOf.get(m) as number, 'decalRow'), rowMaterial(first, bucket))
    mesh.name = DECAL_BATCH_NAME
    mesh.position.copy(first.position)
    mesh.quaternion.copy(first.quaternion)
    mesh.scale.copy(first.scale)
    mesh.matrix.copy(localMatrix(first))
    mesh.matrixAutoUpdate = first.matrixAutoUpdate
    mesh.renderOrder = first.renderOrder
    mesh.castShadow = first.castShadow
    mesh.receiveShadow = first.receiveShadow
    mesh.frustumCulled = first.frustumCulled
    // The members' layer: on it, the after-occlusion walk moves the merged mesh the way it moved them.
    mesh.layers.mask = first.layers.mask
    mesh.raycast = () => {}
    // The envmap follows the first member's (the members share it, the key says so); the rows follow
    // any write into the members' materials, once per renderer frame.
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
      if (writeDecalRows(bucket, this.facts)) bucket.rows.needsUpdate = true
    }
    markPure(mesh.onBeforeRender)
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
      b.normalAtlas?.dispose()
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

/** chunks: `members` in runs whose pictures fit `maxLayers` layers (color and normal) and whose rows fit `maxRows`. */
function chunks(members: readonly DecalMesh[], maxLayers: number, maxRows: number): DecalMesh[][] {
  const out: DecalMesh[][] = []
  let run: DecalMesh[] = []
  let colorSources = new Set<THREE.Source>()
  let normalSources = new Set<THREE.Source>()
  for (const m of members) {
    const csrc = (m.material.map as THREE.Texture).source
    const nsrc = m.material.normalMap?.source ?? null
    const grows = !colorSources.has(csrc) || (nsrc !== null && !normalSources.has(nsrc))
    if (run.length > 0 && (run.length >= maxRows || (grows && (colorSources.size >= maxLayers || normalSources.size >= maxLayers)))) {
      out.push(run)
      run = []
      colorSources = new Set()
      normalSources = new Set()
    }
    run.push(m)
    colorSources.add(csrc)
    if (nsrc) normalSources.add(nsrc)
  }
  if (run.length > 0) out.push(run)
  return out
}

/** atlasOf: one texture array of `pictures` (one layer each), the layered merge's arrays and upload; its one-row parameter texture is unused (never bound). */
function atlasOf(pictures: THREE.Texture[]): LayeredAtlas {
  const facts = textureFacts(pictures[0])
  if (!facts) throw new Error('3D replay: a decal print picture became unreadable between plan and batch')
  return batchAtlas(pictures, facts)
}

/** makeBucket: the color and normal arrays of the members' pictures (one layer per image) and their rows. */
function makeBucket(members: DecalMesh[]): Bucket {
  const colorLayerOf = new Map<THREE.Source, number>()
  const normalLayerOf = new Map<THREE.Source, number>()
  const colorPictures: THREE.Texture[] = []
  const normalPictures: THREE.Texture[] = []
  for (const m of members) {
    const map = m.material.map as THREE.Texture
    if (!colorLayerOf.has(map.source)) {
      colorLayerOf.set(map.source, colorPictures.length)
      colorPictures.push(map)
    }
    const normalMap = m.material.normalMap
    if (normalMap && !normalLayerOf.has(normalMap.source)) {
      normalLayerOf.set(normalMap.source, normalPictures.length)
      normalPictures.push(normalMap)
    }
  }
  const colorAtlas = atlasOf(colorPictures)
  const normalAtlas = normalPictures.length > 0 ? atlasOf(normalPictures) : null
  const data = new Float32Array(members.length * ROW_WIDTH * 4)
  const rows = new THREE.DataTexture(data, ROW_WIDTH, members.length, THREE.RGBAFormat, THREE.FloatType)
  rows.needsUpdate = true
  return {
    colorAtlas, normalAtlas, colorArray: colorAtlas.arrays[0], normalArray: normalAtlas?.arrays[0] ?? null,
    rows, data, members, colorLayerOf, normalLayerOf, frame: -1,
  }
}

/**
 * batchDecalPrints merges the map's marked decal prints among `candidates` (see the header; their
 * order is the members' draw order) into one mesh per group and `cell`; the result's `dispose` removes
 * the merged meshes and shows the originals again. The result is also `window.__it3dDecalBatches`, for
 * the console's A/B (`enabled`) and cell size (`rebuild`).
 */
export function batchDecalPrints(candidates: readonly THREE.Object3D[], facts: DecalFacts, cell = DECAL_BATCH_CELL): DecalBatches {
  if (!injectDecalRows({ vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader })) {
    console.warn('3D replay: three\'s standard shader changed, the decal prints are left one draw each')
    return new DecalBatches([], facts, cell)
  }
  const batches = new DecalBatches(candidates, facts, cell)
  if (typeof window !== 'undefined') window.__it3dDecalBatches = batches
  return batches
}
