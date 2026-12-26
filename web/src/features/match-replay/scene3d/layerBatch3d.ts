// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * layerBatch3d.ts — THE VARIANT LAYER'S SURFACES IN A FEW DRAW CALLS.
 *
 * A variant layer is thousands of placed Forge objects, each its own node and transform: Fortress
 * draws 4650 placements (5150 surfaces, 16.1M triangles) from 673 meshes, plus one back-face mesh per
 * placement (`backFaces3d`). Drawn one by one, that is thousands of draw calls a frame, and the script
 * time to submit them is what makes Fortress slow. `batchLayer` regroups them once the layer is posed
 * and lit (after the probes chose each surface's material):
 *
 *  - a surface whose material leaves room for two more textures (the merged layered materials, made
 *    two arrays short for this, `BATCHED_LIMITS`; the plain family materials; the back faces) goes into
 *    a `THREE.BatchedMesh` with every surface of the same material: one multi-draw per material, each
 *    placement still frustum culled and sorted front to back;
 *  - a surface on a classic layered material (cutouts, compositions the arrays refused: thirteen
 *    samplers, no room left) shares a `THREE.InstancedMesh` with the placements of the same mesh and
 *    material: one draw per pair, culled as a whole (a single placement too: a material drawn both
 *    instanced and not would switch programs at every draw);
 *  - anything else (transparent, multi-material, ordered) stays as it is.
 *
 * Off by default, a batch can also leave out the placements wholly past the fog (`fogCullDistance`,
 * `batchCulling.fog`, the console's `fogCull` knob): beyond it the haze covers a surface to within
 * half a color level (three's fog, like the far plane, measures depth along the view axis). It is not
 * invisible: a fogged object still stands out against the sky in the haze's color, and culled, the
 * sky shows instead. The camera's far plane stays (the sky needs it).
 *
 * The original surfaces stay in the layer, hidden: they keep the ray index (ground, bodies, reticle),
 * the inspector's tag (`markDrawnBy`, so the inspector and the top-down rules follow the batch) and
 * their materials (probes, reflections, game light apply to the shared material). The batches answer
 * no ray. Every surface's vertices are copied compacted into its batch (the GLB's surfaces share large
 * vertex buffers), only the attributes its material reads.
 *
 * The batches join the hidden-map culling (`mapCull3d`): each is a `LevelBatch` (no level pick here,
 * only its culled draw counts for the main scene pass) and registers every instance as a unit, keyed
 * by its source surface, with its triangles and world box. The instanced meshes do not join yet (an
 * InstancedMesh draws no multi-draw list the cull could zero; docs/TODO.md).
 */
import * as THREE from 'three'

// three r170's per-draw program check of a BatchedMesh, made to agree with its program (workaround).
import './batchedColorTexture3d'
import { pureAs } from './flatDraw3d'
import { motionNodeOf } from './mapMotion3d'
import { BACK_FACE_NAME, backSourcesOf } from './backFaces3d'
import { concatIndices } from './layeredPlan3d'
import { shareShadowDepth } from './bodyShadow3d'
import { isMergedMaterial } from './layeredArrays3d'
import { LevelBatch } from './levelBatch3d'
import { registerCullBatch, unregisterCullBatch, type BatchPlacements } from './mapCull3d'
import { attachPieceStream } from './pieceStream3d'
import { batchedLayerSources } from './compileReady3d'
import { clearDrawnBy, drawnBy, markDrawnBy, surfaceFamily } from './surfaceProbe3d'

/** The attributes a merged layered material reads (`layeredArrays3d`); `normal` too when it is smooth. */
const MERGED_ATTRIBUTES = ['position', 'cMacro', 'cUv', 'cRow', 'cCoh']

/**
 * mergedAttributesOf: the attributes a merged layered material's surfaces draw with, in a batch:
 * `normal` too when the material is shaded from the vertices' normals (a smooth one, on
 * geometries that carry them). The batch key is an attribute signature of these names, so it
 * separates smooth from faceted members, and a geometry without normals has no signature and
 * stays out of the batch: a batch never mixes geometries with and without normals.
 */
function mergedAttributesOf(material: THREE.MeshStandardMaterial): string[] {
  return material.flatShading ? MERGED_ATTRIBUTES : [...MERGED_ATTRIBUTES, 'normal']
}
/** What the fog leaves of a surface at the cull distance: under half an 8-bit color level. */
const FOG_RESIDUAL = 1 / 1024

/**
 * fogCullDistance — the view depth (u) past which `fog` leaves less than FOG_RESIDUAL of a surface's
 * color; null without fog (top-down renders, probe captures) or with a fog that never closes.
 */
export function fogCullDistance(fog: THREE.Fog | THREE.FogExp2 | null): number | null {
  if (!fog) return null
  if ((fog as THREE.FogExp2).isFogExp2) {
    const density = (fog as THREE.FogExp2).density
    return density > 0 ? Math.sqrt(Math.log(1 / FOG_RESIDUAL)) / density : null
  }
  return (fog as THREE.Fog).far > 0 ? (fog as THREE.Fog).far : null
}

/** The batches' optional culling: `fog`, the fog distance (see the header). */
export const batchCulling = { fog: false }

const cullCamera = new THREE.PerspectiveCamera()

/** cullCameraOf: camera with its far plane at the fog's cull distance, for a batch's culling; the camera itself when that would not cut. */
function cullCameraOf(scene: THREE.Scene | null, camera: THREE.Camera): THREE.Camera {
  const p = camera as THREE.PerspectiveCamera
  const far = scene && batchCulling.fog ? fogCullDistance(scene.fog as THREE.Fog | THREE.FogExp2 | null) : null
  if (!p.isPerspectiveCamera || far === null || far >= p.far || far <= p.near) return camera
  const c = cullCamera
  c.fov = p.fov
  c.aspect = p.aspect
  c.near = p.near
  c.far = far
  c.zoom = p.zoom
  c.filmGauge = p.filmGauge
  c.filmOffset = p.filmOffset
  c.view = p.view
  c.updateProjectionMatrix()
  c.matrixWorld.copy(p.matrixWorld)
  c.matrixWorldInverse.copy(p.matrixWorldInverse)
  return c
}

/** The name of the batches, for the console and the scene graph. */
export const LAYER_BATCH_NAME = 'layer-batch'

export interface LayerBatches {
  /** The batches and instanced meshes posed under the layer's root. */
  meshes: THREE.Mesh[]
  /** Surfaces now drawn by a batch or an instanced mesh. */
  batched: number
  /** Draw objects before and after (surfaces left alone count once each). */
  before: number
  after: number
  dispose(): void
}

type Kind = 'batch' | 'instance'

/** A surface the pass may regroup: visible, simple, indexed, opaque, in the default order. */
function candidate(o: THREE.Object3D): o is THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  const mesh = o as THREE.Mesh
  if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.BatchedMesh).isBatchedMesh) return false
  if (!mesh.visible || drawnBy(mesh) || mesh.renderOrder !== 0 || Array.isArray(mesh.material)) return false
  const m = mesh.material
  // Shadow proxies (`shadowProxy3d`) write no color and draw nothing outside the shadow pass.
  if (!m.visible || m.transparent || !m.colorWrite) return false
  return mesh.geometry.index !== null && mesh.geometry.getAttribute('position') !== undefined
}

/** visibleInTree: the mesh and all its ancestors up to `root` are visible (hidden `ombre*` nodes stay out). */
function visibleInTree(o: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let n: THREE.Object3D | null = o; n && n !== root; n = n.parent) if (!n.visible) return false
  return true
}

/** kindOf: how a surface's material is regrouped (see the header). */
export function kindOf(material: THREE.Material, isBackFace: boolean): Kind {
  if (isBackFace || isMergedMaterial(material)) return 'batch'
  const textures = material.userData?.textures
  return Array.isArray(textures) && textures.length > 0 ? 'instance' : 'batch'
}

/** drawnAttributes: the attributes a batch copies for a surface (what its material reads). */
function drawnAttributes(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>, isBackFace: boolean): string[] {
  if (isBackFace) return ['position']
  if (isMergedMaterial(mesh.material)) return mergedAttributesOf(mesh.material)
  return Object.keys(mesh.geometry.attributes).sort()
}

function attributeSignature(g: THREE.BufferGeometry, names: readonly string[]): string | null {
  const parts: string[] = []
  for (const name of names) {
    const a = g.getAttribute(name)
    if (!a) return null
    const array = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data.array : (a as THREE.BufferAttribute).array
    parts.push(`${name}:${a.itemSize}:${a.normalized}:${array.constructor.name}`)
  }
  return parts.join(',')
}

/**
 * compactGeometry: a geometry holding only the vertices `g`'s index references, with the attributes
 * `names` (same item size, type and normalization), its index renumbered. `indices`: the triangles
 * to read, when the geometry's own index array has left the CPU (`readableIndices`).
 */
export function compactGeometry(g: THREE.BufferGeometry, names: readonly string[], indices: ArrayLike<number> = (g.index as THREE.BufferAttribute).array): THREE.BufferGeometry {
  const remap = new Map<number, number>()
  const order: number[] = []
  const out = new Uint32Array(indices.length)
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i]
    let n = remap.get(v)
    if (n === undefined) {
      n = order.length
      remap.set(v, n)
      order.push(v)
    }
    out[i] = n
  }
  const compact = new THREE.BufferGeometry()
  for (const name of names) {
    const a = g.getAttribute(name)
    const source = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data.array : (a as THREE.BufferAttribute).array
    const Ctor = source.constructor as new (n: number) => THREE.TypedArray
    // Through the attribute's own setter: a normalized attribute (the 8-bit normals, `packNormals`)
    // reads back denormalized and must be normalized again, not truncated into its integer array.
    const out = new THREE.BufferAttribute(new Ctor(order.length * a.itemSize), a.itemSize, a.normalized)
    for (let i = 0; i < order.length; i++) for (let c = 0; c < a.itemSize; c++) out.setComponent(i, c, a.getComponent(order[i], c))
    compact.setAttribute(name, out)
  }
  compact.setIndex(new THREE.BufferAttribute(order.length > 65535 ? out : new Uint16Array(out), 1))
  return compact
}

/**
 * readableIndices: the indices a surface draws, as the CPU can still read them; null when it cannot.
 * A back mesh's index is a draw-only one, emptied once uploaded (`releaseIndexAfterUpload`, keeping
 * its count): the probe capture and the warm-up draw the layer before this pass, so by now it is
 * usually gone. Its sources' own indices are intact, and concatenated they are the same triangles
 * (`backGeometry`, in the cell order aside). Read through the emptied array instead, every entry is
 * undefined: one vertex at NaN, a degenerate batch member and a NaN bounding box.
 */
export function readableIndices(mesh: THREE.Mesh): ArrayLike<number> | null {
  const index = mesh.geometry.index
  if (!index) return null
  if (index.array.length >= index.count) return index.array
  const sources = mesh.name === BACK_FACE_NAME ? backSourcesOf(mesh) : undefined
  if (!sources || sources.length === 0) return null
  const parts: ArrayLike<number>[] = []
  for (const s of sources) {
    const own = s.geometry.index
    if (!own || own.array.length < own.count || s.geometry.getAttribute('position') !== mesh.geometry.getAttribute('position')) return null
    parts.push(own.array)
  }
  const joined = concatIndices(parts, mesh.geometry.getAttribute('position').count)
  return joined.length === index.count ? joined : null
}

interface Member {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>
  names: string[]
  indices: ArrayLike<number>
}

/**
 * batchLayer regroups the surfaces under `root` (a posed, lit variant layer; see the header) and
 * writes one console line; the result's `dispose` removes and frees the batches.
 */
export function batchLayer(root: THREE.Object3D, beforeCapture = false): LayerBatches {
  const start = performance.now()
  root.updateMatrixWorld(true)
  const toRoot = root.matrixWorld.clone().invert()
  const groups = new Map<string, { kind: Kind; members: Member[] }>()
  let before = 0
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || !visibleInTree(mesh, root)) return
    before++
    if (!candidate(mesh) || motionNodeOf(mesh)) return
    const isBackFace = mesh.name === BACK_FACE_NAME
    const kind = kindOf(mesh.material, isBackFace)
    const names = drawnAttributes(mesh, isBackFace)
    const signature = attributeSignature(mesh.geometry, names)
    if (signature === null) return
    // A surface whose index cannot be read stays as it is: it draws its own uploaded index.
    const indices = readableIndices(mesh)
    if (indices === null) return
    // A batch draws many meshes of one material; an instanced mesh, one mesh's placements.
    const key = `${kind}|${mesh.material.uuid}|${kind === 'instance' ? mesh.geometry.uuid : signature}|${surfaceFamily(mesh)}|${mesh.castShadow}|${mesh.receiveShadow}|${isBackFace}`
    const group = groups.get(key) ?? groups.set(key, { kind, members: [] }).get(key)!
    group.members.push({ mesh, names, indices })
  })
  const meshes: THREE.Mesh[] = []
  const hidden: THREE.Mesh[] = [] // every original surface this pass hides, so `dispose` can undo it
  const compacted = new Map<string, THREE.BufferGeometry>()
  const matrix = new THREE.Matrix4()
  const box = new THREE.Box3()
  const culled: LevelBatch[] = [] // the batches registered with the map cull, unregistered by `dispose`
  let batched = 0
  for (const { kind, members } of groups.values()) {
    const first = members[0].mesh
    let drawer: THREE.Mesh
    let placements: BatchPlacements | null = null
    if (kind === 'batch') {
      const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>()
      for (const { mesh, names, indices } of members) {
        if (geometries.has(mesh.geometry)) continue
        const key = `${mesh.geometry.uuid}|${names.join(',')}`
        const c = compacted.get(key) ?? compacted.set(key, compactGeometry(mesh.geometry, names, indices)).get(key)!
        geometries.set(mesh.geometry, c)
      }
      let vertices = 0
      let indices = 0
      for (const c of geometries.values()) {
        vertices += c.getAttribute('position').count
        indices += (c.index as THREE.BufferAttribute).count
      }
      const batch = new LevelBatch(members.length, vertices, indices, first.material)
      const ids = new Map<THREE.BufferGeometry, number>()
      // Each geometry's own box, from its compacted vertices (the source's shared buffer would give the whole buffer's).
      const bounds = new Map<THREE.BufferGeometry, THREE.Box3>()
      for (const [g, c] of geometries) {
        ids.set(g, batch.addGeometry(c))
        if (!c.boundingBox) c.computeBoundingBox()
        bounds.set(g, (c.boundingBox as THREE.Box3).clone())
      }
      // Each instance's unit (its source surface), finest triangles and world box: the map cull's units and inventory.
      placements = { keys: [], triangles: new Uint32Array(members.length), boxes: new Float32Array(members.length * 6) }
      for (const { mesh } of members) {
        const id = batch.addInstance(ids.get(mesh.geometry) as number)
        batch.setMatrixAt(id, matrix.multiplyMatrices(toRoot, mesh.matrixWorld))
        placements.keys[id] = mesh.uuid
        placements.triangles[id] = Math.floor((mesh.geometry.index as THREE.BufferAttribute).count / 3)
        box.copy(bounds.get(mesh.geometry) as THREE.Box3).applyMatrix4(mesh.matrixWorld)
        placements.boxes.set([box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z], id * 6)
      }
      attachPieceStream(batch)
      // Culled against the fog's distance as well as the view (the shadow pass passes no scene: unchanged).
      // An opaque batch draws its instances unsorted (the depth test orders them; three sorts every
      // render by default). A batch culls once per view: the passes that draw the scene again from the
      // same camera (occlusion, outline mask) reuse its draw list (`cullOnce`).
      if (!first.material.transparent) batch.sortObjects = false
      cullOnce(batch as unknown as THREE.BatchedMesh, !first.material.transparent && members.length <= STATIC_BATCH_MAX)
      drawer = batch
    } else {
      const inst = new THREE.InstancedMesh(first.geometry, first.material, members.length)
      members.forEach(({ mesh }, i) => inst.setMatrixAt(i, matrix.multiplyMatrices(toRoot, mesh.matrixWorld)))
      inst.instanceMatrix.needsUpdate = true
      inst.computeBoundingSphere()
      inst.computeBoundingBox()
      drawer = inst
    }
    const isBackFace = first.name === BACK_FACE_NAME
    drawer.name = isBackFace ? BACK_FACE_NAME : LAYER_BATCH_NAME
    drawer.castShadow = first.castShadow
    drawer.receiveShadow = first.receiveShadow
    // Its kind's own depth material in the shadow pass (no program re-resolve per caster switch).
    shareShadowDepth(drawer)
    drawer.raycast = () => {}
    if (first.userData.noOutline) drawer.userData.noOutline = true
    if (placements && drawer instanceof LevelBatch) {
      // The map cull's units (`mapCull3d`): its own counts for the main scene pass, all visible until told otherwise.
      drawer.cullUnitOf = registerCullBatch(drawer, drawer.name, placements)
      culled.push(drawer)
    }
    root.add(drawer)
    meshes.push(drawer)
    for (const { mesh } of members) {
      mesh.visible = false
      markDrawnBy(mesh, drawer)
      if (beforeCapture) batchedLayerSources.add(mesh)
      hidden.push(mesh)
    }
    batched += members.length
  }
  for (const c of compacted.values()) c.dispose()
  const after = before - batched + meshes.length
  const kinds = meshes.reduce((n, m) => n + ((m as THREE.BatchedMesh).isBatchedMesh ? 1 : 0), 0)
  console.info(`3D replay: layer batches, ${before} meshes -> ${after} (${kinds} batches, ${meshes.length - kinds} instanced, ${before - batched} alone), ${Math.round(performance.now() - start)} ms`)
  return {
    meshes,
    batched,
    before,
    after,
    dispose() {
      for (const b of culled) unregisterCullBatch(b)
      culled.length = 0
      for (const m of meshes) {
        m.removeFromParent()
        if ((m as THREE.BatchedMesh).isBatchedMesh) (m as THREE.BatchedMesh).dispose()
        else (m as THREE.InstancedMesh).dispose()
      }
      // Undo exactly what this pass did to the original surfaces (see the module header and
      // `clearDrawnBy`'s own doc): a layer root released back to the session cache must come back
      // to a later `batchLayer` call looking as it would right after loading, not with everything
      // this pass batched stuck invisible and un-candidate forever.
      for (const m of hidden) {
        m.visible = true
        clearDrawnBy(m)
        if (beforeCapture) batchedLayerSources.delete(m)
      }
    },
  }
}

const SEEN_VIEW = new THREE.Matrix4()

/** The perf switch `batchOnce` (`perfToggles3d`), on unless the console turned it off. */
function batchOnce(): boolean {
  return typeof window === 'undefined' || (window.__it3dPerfToggles as { batchOnce?: boolean } | undefined)?.batchOnce !== false
}

/**
 * cullOnce makes `batch` cull (and sort) its instances once per view: three's BatchedMesh rebuilds its
 * draw list on every render call, and a frame renders the scene from the same camera several times
 * (the scene, the occlusion's normals, the outline mask), each a walk of every instance (2026-11-23
 * profile: the top script function, ~2.8 ms a frame on Empyrean). The list is kept while the culling
 * camera's view-projection is the one it was built for; the shadow pass (onBeforeShadow, the light's
 * camera) rebuilds it, so the next render does too.
 */
/** A batch of at most this many instances keeps a static draw list (no per-item cull). */
const STATIC_BATCH_MAX = 48
/** The static draw list's switch: `window.__it3dStaticBatchOff = true` turns it off (live, for a look). */
function staticOn(): boolean {
  return typeof window === 'undefined' || (window as { __it3dStaticBatchOff?: boolean }).__it3dStaticBatchOff !== true
}
/** Batches made with a static draw list (live reading: `__it3dStaticBatches`). */
let staticBatches = 0
if (typeof window !== 'undefined') Object.defineProperty(window, '__it3dStaticBatches', { get: () => staticBatches, configurable: true })

/**
 * `small` (an opaque batch of at most STATIC_BATCH_MAX instances): while the fog cull is off, the
 * batch keeps ONE full draw list (every instance, no per-item cull) for every render and camera:
 * three's BatchedMesh then returns early (r170 onBeforeRender: no per-item walk, no list texture
 * upload; ~23 uploads a frame on Streets, 2026-11-28 census) and the GPU draws the few off-screen
 * instances. Entering that mode rebuilds the list once with the cull off (`_visibilityChanged`), so
 * no instance culled for an older view stays missing; leaving it (the fog cull turned on) rebuilds
 * as before.
 */
function cullOnce(batch: THREE.BatchedMesh, small = false): void {
  const view = new THREE.Matrix4()
  let valid = false
  let full = false
  const before = batch.onBeforeRender
  const cull = before.bind(batch)
  const flagged = batch as unknown as { _visibilityChanged: boolean }
  if (small) staticBatches++
  batch.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
    // Not under `batchOnce` (off by default since 2026-11-23): this path walks nothing at all.
    if (small && !batchCulling.fog && staticOn()) {
      if (!full) flagged._visibilityChanged = true // one full rebuild on entering the mode
      const { perObjectFrustumCulled, sortObjects } = batch
      batch.perObjectFrustumCulled = false
      batch.sortObjects = false
      try {
        cull(renderer, scene, camera, geometry, material, group)
      } finally {
        batch.perObjectFrustumCulled = perObjectFrustumCulled
        batch.sortObjects = sortObjects
      }
      full = true
      valid = false
      return
    }
    full = false
    const c = cullCameraOf(scene, camera)
    SEEN_VIEW.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)
    if (valid && SEEN_VIEW.equals(view) && batchOnce()) {
      const { perObjectFrustumCulled, sortObjects } = batch
      batch.perObjectFrustumCulled = false
      batch.sortObjects = false
      try {
        cull(renderer, scene, c, geometry, material, group)
      } finally {
        batch.perObjectFrustumCulled = perObjectFrustumCulled
        batch.sortObjects = sortObjects
      }
      return
    }
    cull(renderer, scene, c, geometry, material, group)
    view.copy(SEEN_VIEW)
    valid = true
  }
  pureAs(batch.onBeforeRender, before)
  const shadow = batch.onBeforeShadow.bind(batch)
  batch.onBeforeShadow = (...args) => {
    valid = false
    shadow(...args)
  }
}
