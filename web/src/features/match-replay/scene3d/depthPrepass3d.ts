// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * depthPrepass3d.ts — THE MAP'S DEPTH, DRAWN FIRST, so its expensive shading runs once per pixel.
 *
 * The 3D frame is GPU-bound, and most of it is the scene pass shading the map's merged surfaces
 * (`layeredBatch3d`, `merged-map`): a surface drawn behind a nearer one is shaded and then hidden.
 * `buildDepthPrepass` gives each opaque, front-facing, uncut merged mesh a sibling that shares its
 * geometry and draws depth alone (one shared `MeshBasicMaterial`, no color write), at a render order
 * below every other opaque draw. The real surface then draws at the same depth (three's default
 * LessEqual test) and every fragment behind a nearer one is rejected before it is shaded. Measured
 * live on Aquarius's busiest fight: scene pass 28.1 -> 23.2 ms of GPU, picture unchanged.
 *
 * WHERE IT DRAWS. On `DEPTH_PREPASS_LAYER` alone: the main camera sees that layer only for the scene
 * pass's own render (`postFx3d`'s scene pass wrapper, like `PLAYER_QUERY_LAYER`), so the exposure
 * meter, the outline mask, the after-occlusion pass, the no-bloom redraw, the minimap, the top-down
 * view and every probe or reflection capture never draw it. Like the structure's back faces
 * (`backFaces3d`), a sibling answers no ray, casts and receives no shadow, carries no surface label
 * and no standard material, and the team outline ignores it (`noOutline`). Its name,
 * `DEPTH_PREPASS_NAME`, lets a census or the inspector skip it; the console's `depthPrepass` knob
 * (`perfToggles3d`) hides it for an A/B.
 *
 * WHAT GETS ONE. The map's merged meshes and its probe parts (`batchLayered`'s placed meshes), and a
 * Forge variant layer's batches and instanced meshes (`batchLayer`). A batch's sibling draws the
 * source's instances from the source's own storage (`batchedSibling`), an instanced mesh's from its
 * instance buffer (`instancedSibling`): nothing is copied, at load or per frame.
 *
 * THE GRASS TOO, WITH ITS HOLES. A terrain's clumps (`clumpPatches3d`) are cutout cards in front of each
 * other: Live Fire lit about seven blades for each one that showed. Their sibling (`cutSibling`) draws
 * their shadow depth program, which cuts the same holes, and the pass then lights the blades at exactly
 * that depth (`depthOnce3d`): 1.09 -> 0.71 ms of the card, the sibling included (RTX 3090, 1080p,
 * 2026-12-24). After the depth pyramid's own draw, so no cutout ever counts as a wall.
 *
 * MADE AT LOAD. Built with the merged meshes (`MapModel.batchDraws`) and the layer's batches
 * (`ReplayScene3d.finishLayer`, before the variant settles and the warm-up runs), before the map cut installs
 * its plane on every map material (`mapCut3d`: the prepass is cut with the map, so a cut wall
 * writes no depth either) and before the warm-up, whose scene compile walks every mesh whatever its
 * layer or visibility (three's `compile`) and whose first composer render draws it.
 */
import * as THREE from 'three'
// three r170's per-draw program check of a BatchedMesh, made to agree with its program (workaround).
import './batchedColorTexture3d'
import { depthOnceHook, noteCopy, noteCutCopy } from './depthOnce3d'
import { markPure, pureAs } from './flatDraw3d'
import { joinClumps } from './joinedClumps3d'
import { joinDepthBatches } from './joinedDepth3d'
import { shareCells } from './mapCells3d'
import { noteSibling } from './mapPieces3d'

/** The name of the depth-only siblings. */
export const DEPTH_PREPASS_NAME = 'depth-prepass'
/** Their layer: the scene pass alone enables it (0 to 2 and 9 to 12 are taken, 3 to 8 reserved). */
export const DEPTH_PREPASS_LAYER = 13
/** Their render order: before every other opaque draw (the map and its back faces are at 0). */
export const DEPTH_PREPASS_ORDER = -1
/** The cutouts' render order: after the solid depth and the pyramid made from it, before every shaded draw. */
export const CUT_PREPASS_ORDER = DEPTH_PREPASS_ORDER + 0.75

export interface DepthPrepass {
  /** The depth-only siblings, already placed beside their sources. */
  meshes: THREE.Mesh[]
  /** Removes the siblings and frees the shared material (not the geometries, which are their sources'). */
  dispose(): void
}

/**
 * hasPrepass: a simple mesh, visible, drawn front-facing, opaque and uncut, that writes depth. A
 * cutout (alphaTest) keeps its holes; a see-through or double-sided surface is left as it draws.
 */
export function hasPrepass(mesh: THREE.Mesh): boolean {
  if (!mesh.visible || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return false
  const m = mesh.material
  if (Array.isArray(m)) return false
  if (!m.visible || m.side !== THREE.FrontSide || m.transparent || m.alphaTest > 0 || !m.depthWrite || !m.depthTest || !m.colorWrite) return false
  // A depth bias or another depth test would not draw at the prepass's depth: left as it draws.
  if (m.polygonOffset || m.depthFunc !== THREE.LessEqualDepth) return false
  return mesh.geometry.getAttribute('position') !== undefined
}

type Kind = 'mesh' | 'instanced' | 'batched'

function kindOf(mesh: THREE.Mesh): Kind {
  if ((mesh as unknown as THREE.BatchedMesh).isBatchedMesh) return 'batched'
  return (mesh as THREE.InstancedMesh).isInstancedMesh ? 'instanced' : 'mesh'
}

/** The fields of three's r170 BatchedMesh a sibling shares with its source (see `batchedSibling`). */
interface BatchedState {
  _instanceInfo: unknown[]
  _geometryInfo: unknown[]
  _matricesTexture: THREE.DataTexture | null
  _indirectTexture: THREE.DataTexture | null
  _colorsTexture: THREE.DataTexture | null
  _multiDrawStarts: Int32Array
  _multiDrawCounts: Int32Array
  _multiDrawCount: number
  _multiDrawInstances: Int32Array | null
}

/**
 * batchedSibling: a BatchedMesh that draws `source`'s instances from `source`'s own storage, with no
 * copy and no per-frame work of its own. It shares the source's geometry (one vertex and index
 * buffer), its matrices, indirect and color textures, its instance and geometry tables and its draw
 * list (`_multiDrawStarts`, `_multiDrawCounts`; the counts and the list's length are read through from the source).
 * Its `onBeforeRender` runs the source's (the source's own cull and sort, `layerBatch3d` cullOnce
 * included) for this camera; the source, drawn next in the same render from the same camera, finds
 * the list already built and skips its own walk. The cull moves to the sibling: it is not doubled.
 * The bounds are the source's (the same instances), so both pass or fail the object-level cull.
 * Also the structure's back of an instanced map batch (`backFaces3d`). Siblings stack: each wraps the
 * source's `onBeforeRender` as it stands, so they are removed in reverse order (`restoreSource`).
 */
export function batchedSibling(source: THREE.BatchedMesh, material: THREE.Material): THREE.BatchedMesh {
  const mesh = new THREE.BatchedMesh(1, 1, 1, material)
  const own = mesh as unknown as BatchedState
  const from = source as unknown as BatchedState
  // The sibling's own storage, made by the constructor and never uploaded, is replaced by the source's.
  own._matricesTexture?.dispose()
  own._indirectTexture?.dispose()
  own._colorsTexture?.dispose()
  mesh.geometry.dispose()
  mesh.geometry = source.geometry
  own._instanceInfo = from._instanceInfo
  own._geometryInfo = from._geometryInfo
  own._matricesTexture = from._matricesTexture
  own._indirectTexture = from._indirectTexture
  own._colorsTexture = from._colorsTexture
  own._multiDrawStarts = from._multiDrawStarts
  // Read through, like the list's length: a map batch answers the main scene pass with its culled counts (`mapCull3d`).
  Object.defineProperty(mesh, '_multiDrawCounts', { get: () => from._multiDrawCounts, set: () => {}, configurable: true })
  Object.defineProperty(mesh, '_multiDrawCount', { get: () => from._multiDrawCount, set: () => {}, configurable: true })
  Object.defineProperty(mesh, 'drawnTotal', { get: () => (source as { drawnTotal?: number }).drawnTotal, configurable: true })
  Object.defineProperty(mesh, '_multiDrawInstances', { get: () => from._multiDrawInstances, set: () => {}, configurable: true })
  if (source.boundingSphere === null) source.computeBoundingSphere()
  if (source.boundingBox === null) source.computeBoundingBox()
  mesh.boundingSphere = source.boundingSphere
  mesh.boundingBox = source.boundingBox
  // The render (`info.render.frame`) and camera whose list the sibling built: the source skips its walk there.
  let builtFrame = -1
  let builtCamera: THREE.Camera | null = null
  const sourceBefore = source.onBeforeRender
  mesh.onBeforeRender = (renderer, scene, camera, _geometry, _material, group) => {
    sourceBefore.call(source, renderer, scene, camera, source.geometry, source.material as THREE.Material, group)
    builtFrame = renderer.info.render.frame
    builtCamera = camera
  }
  source.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
    if (builtCamera === camera && builtFrame === renderer.info.render.frame) {
      builtCamera = null
      return
    }
    sourceBefore.call(this, renderer, scene, camera, geometry, material, group)
  }
  pureAs(mesh.onBeforeRender, sourceBefore)
  pureAs(source.onBeforeRender, sourceBefore)
  // With nothing of the source visible, neither is drawn (`mapPieces3d`).
  const forget = noteSibling(source, mesh)
  mesh.userData.restoreSource = () => {
    source.onBeforeRender = sourceBefore
    forget()
  }
  return mesh
}

/**
 * instancedSibling: an InstancedMesh drawing `source`'s instances from its own instance matrix
 * buffer (the same attribute: one GPU buffer), count and bounds.
 */
export function instancedSibling(source: THREE.InstancedMesh, material: THREE.Material): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(source.geometry, material, 0)
  mesh.instanceMatrix = source.instanceMatrix
  mesh.count = source.count
  if (source.boundingSphere === null) source.computeBoundingSphere()
  if (source.boundingBox === null) source.computeBoundingBox()
  mesh.boundingSphere = source.boundingSphere
  mesh.boundingBox = source.boundingBox
  return mesh
}

/** prepassMesh places `source`'s depth-only sibling beside it (same parent, same transform, same geometry). */
function prepassMesh(source: THREE.Mesh, material: THREE.Material): THREE.Mesh {
  const kind = kindOf(source)
  const mesh = kind === 'batched'
    ? batchedSibling(source as unknown as THREE.BatchedMesh, material)
    : kind === 'instanced'
      ? instancedSibling(source as THREE.InstancedMesh, material)
      : new THREE.Mesh(source.geometry, material)
  mesh.name = DEPTH_PREPASS_NAME
  noteCopy(mesh, source)
  mesh.position.copy(source.position)
  mesh.quaternion.copy(source.quaternion)
  mesh.scale.copy(source.scale)
  mesh.matrixAutoUpdate = source.matrixAutoUpdate
  mesh.matrix.copy(source.matrix)
  mesh.frustumCulled = source.frustumCulled
  mesh.layers.set(DEPTH_PREPASS_LAYER)
  mesh.renderOrder = DEPTH_PREPASS_ORDER
  mesh.castShadow = false
  mesh.receiveShadow = false
  mesh.raycast = () => {}
  mesh.userData.noOutline = true
  source.parent?.add(mesh)
  // The merged map's prepass draws the cells its source draws.
  if (kind === 'mesh') shareCells(source, mesh)
  return mesh
}

/**
 * hasCutPrepass: a cutout whose shadow depth material cuts the same holes (`layeredCutDepth`), so its
 * depth can be drawn first with them.
 */
export function hasCutPrepass(mesh: THREE.Mesh): boolean {
  const m = mesh.material
  if (Array.isArray(m) || !mesh.visible || !(mesh.customDepthMaterial instanceof THREE.MeshDepthMaterial)) return false
  return m.visible && !m.transparent && m.alphaTest > 0 && m.depthWrite && m.depthTest && m.colorWrite && !m.polygonOffset && m.depthFunc === THREE.LessEqualDepth
}

/** cutDepthOf: `source`'s shadow depth material as a depth-only one of the scene pass: its cut, the drawn sides. */
function cutDepthOf(source: THREE.Mesh): THREE.MeshDepthMaterial {
  const cut = source.customDepthMaterial as THREE.MeshDepthMaterial
  const drawn = source.material as THREE.Material
  const m = new THREE.MeshDepthMaterial({ depthPacking: cut.depthPacking, colorWrite: false, side: drawn.side, alphaTest: drawn.alphaTest })
  m.name = DEPTH_PREPASS_NAME
  m.onBeforeCompile = cut.onBeforeCompile
  m.customProgramCacheKey = cut.customProgramCacheKey
  m.onBeforeRender = markPure((renderer: THREE.WebGLRenderer, scene: THREE.Scene) => depthOnceHook(renderer, scene))
  return m
}

/**
 * buildDepthPrepass places a depth-only sibling beside each mesh of `meshes` that has one
 * (`hasPrepass`): plain meshes, instanced meshes and batches alike. One material per kind (a plain,
 * an instanced and a batched draw are three programs: one material shared by all would switch
 * programs between them at every draw). `cutouts`: meshes that get theirs with their holes (`hasCutPrepass`).
 */
export function buildDepthPrepass(meshes: readonly THREE.Mesh[], cutouts: readonly THREE.Mesh[] = []): DepthPrepass {
  const materials = new Map<Kind, THREE.MeshBasicMaterial>()
  const materialOf = (kind: Kind) => {
    let m = materials.get(kind)
    if (!m) {
      m = new THREE.MeshBasicMaterial({ colorWrite: false })
      m.name = DEPTH_PREPASS_NAME
      // The first copy of the scene pass finds the surfaces that need not write their depth again (`depthOnce3d`).
      m.onBeforeRender = markPure((renderer: THREE.WebGLRenderer, scene: THREE.Scene) => depthOnceHook(renderer, scene))
      materials.set(kind, m)
    }
    return m
  }
  const placed = meshes.filter((m) => m.parent && hasPrepass(m)).map((m) => prepassMesh(m, materialOf(kindOf(m))))
  const grass: [THREE.InstancedMesh, THREE.InstancedMesh][] = []
  const cuts = new Map<string, THREE.MeshDepthMaterial>()
  for (const source of cutouts) {
    if (!source.parent || !hasCutPrepass(source)) continue
    const drawn = source.material as THREE.Material
    const key = `${source.customDepthMaterial!.uuid}|${drawn.side}|${drawn.alphaTest}`
    let m = cuts.get(key)
    if (!m) cuts.set(key, (m = cutDepthOf(source)))
    const mesh = prepassMesh(source, m)
    mesh.renderOrder = CUT_PREPASS_ORDER
    noteCutCopy(mesh)
    if (source instanceof THREE.InstancedMesh && mesh instanceof THREE.InstancedMesh) grass.push([source, mesh])
    // Hidden with its source (`mapPieces3d`); a batch's sibling has noted itself.
    mesh.userData.restoreSource ??= noteSibling(source, mesh)
    placed.push(mesh)
  }
  const release = joinDepthBatches(placed)
  const releaseGrass = joinClumps(grass)
  return {
    meshes: placed,
    dispose() {
      release()
      releaseGrass()
      for (const mesh of placed) {
        // A sibling's storage is its source's: removed only, never disposed (three would free the source's buffers).
        ;(mesh.userData.restoreSource as (() => void) | undefined)?.()
        mesh.removeFromParent()
      }
      for (const m of materials.values()) m.dispose()
      for (const m of cuts.values()) m.dispose()
    },
  }
}
