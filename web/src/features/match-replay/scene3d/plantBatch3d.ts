// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * plantBatch3d.ts — THE INSTANCED MAP MESHES DRAWN AT THEIR GAME LOD (docs/PERFORMANCE.md 7.2).
 *
 * The export writes each repeated mesh (placed 16+ times: the plants since BuildFormat 128, every
 * category since 133; the "plant" names stayed) as an instanced `plante*` / `decorPlante*` node (himap
 * glb_plantes.go) with its coarser LOD record sets as node-less glTF meshes:
 * `extras.levelupPlant.levelMeshes[j - 1]` is geometry j's mesh index, `levelGeometry[k]` the
 * geometry level k draws (0 the node's own mesh, j >= 1 a coarser set, -1 nothing), and `starts[i]`
 * placement i's switch distances. three's GLTFLoader loads only node-referenced meshes, so the
 * levels are loaded here (`parser.getDependency('mesh', i)`), the primitive of the same glTF
 * material as the node's primitive taken from each.
 *
 * The InstancedMeshes drawn with the same material, probe, label and flags (`batchKeyOf`) become ONE
 * `LevelBatch` (a BatchedMesh): every level of every node as a geometry, every placement as an
 * instance (its node's transform folded in), the same material object (so the same probe, family and
 * cutout), shadow flags and depth material. One draw per pass per material, however many meshes share
 * it. Per-object culling and sorting are off (no per-frame walk over instances); the level pick is
 * `LevelCells` (cells re-picked only when the camera crosses a cell's distance edge), each instance
 * with its own switch distances and its own node's levels. The levels get the finest's load-time
 * changes (the packed normals, the layered UV sets, the merge's `cRow`); a level that still differs
 * draws the finest, and a node whose finest differs stays an InstancedMesh by itself. A node with a
 * layered material of its own (the merge rejected its composition) stays instanced: that material
 * fills the texture units, and a batch's program binds two more.
 *
 * `window.__it3dPlantsPinFinest = true` (read at load) draws every placement with the node's own
 * mesh, the picture the instanced path drew before: `levelGeometry[0]` may be -1 or a coarser set,
 * so the pin does not go through it.
 *
 * Made at load inside `prepareSurfaces`, before the warm-up, so the batching program variant
 * (USE_BATCHING) and its shadow depth are compiled there.
 */
import * as THREE from 'three'

// three r170's per-draw program check of a BatchedMesh, made to agree with its program (workaround).
import './batchedColorTexture3d'
import { markPure } from './flatDraw3d'
import { shadowOnlyBatches } from './compileReady3d'
import { MESH_PROBE_KEY } from './gameReflections3d'
import { isLayersMerged } from './layeredArrays3d'
import { compactGeometry, kindOf } from './layerBatch3d'
import { isPackable, packedNormal } from './normalPack3d'
import { batchedSibling, instancedSibling } from './depthPrepass3d'
import { SHADOW_PROXY_LAYER } from './shadowProxy3d'
import { activeLevelOverrides, levelOverrideFor, pinnedLevel, type LevelOverride } from './levelOverrides3d'
import { tagInstances } from './surfaceProbe3d'
import { surfaceFamily } from './surfaceProbe3d'
import { LevelBatch, LevelCells, type LevelInstance } from './levelBatch3d'
import { registerCullBatch, unregisterCullBatch, type BatchPlacements } from './mapCull3d'
import { attachPieceStream } from './pieceStream3d'

/** The side of a pick cell, in world units (meters): cells take the nearest point of their box. */
export const PLANT_CELL_SIZE = 8

/** An instanced node's level data (himap glb_plantes.go `levelupPlant`). */
export interface PlantLevels {
  levelMeshes: number[]
  levelGeometry: number[]
  starts: number[][]
  /**
   * A plant (asset category foliage_decorators). Since BuildFormat 133 every mesh placed 16+ times is
   * an instanced node; the plants stay out of the ray index (`instancedRays3d`), the others get rays.
   */
  foliage: boolean
  /** The game's identity of the mesh: its rtgo tag id and mesh index (null when the extras lack them). */
  rtgo: number | null
  mesh: number | null
}

/** The `levelupPlant` extras of an instanced mesh: on the mesh (one primitive) or its node group. */
export function plantLevelsOf(o: THREE.Object3D): PlantLevels | null {
  const raw = (o.userData?.levelupPlant ?? o.parent?.userData?.levelupPlant) as Partial<PlantLevels> | undefined
  if (!raw) return null
  return {
    levelMeshes: Array.isArray(raw.levelMeshes) ? raw.levelMeshes : [],
    levelGeometry: Array.isArray(raw.levelGeometry) ? raw.levelGeometry : [],
    starts: Array.isArray(raw.starts) ? raw.starts : [],
    // Before BuildFormat 133 only plants were instanced.
    foliage: typeof raw.foliage === 'boolean' ? raw.foliage : true,
    rtgo: typeof raw.rtgo === 'number' ? raw.rtgo : null,
    mesh: typeof raw.mesh === 'number' ? raw.mesh : null,
  }
}

/** Whether `g` carries every attribute of `names` as `ref` does (item size, normalization) and an index. */
function sameAttributes(g: THREE.BufferGeometry, ref: THREE.BufferGeometry, names: readonly string[]): boolean {
  if (!g.index) return false
  for (const n of names) {
    const a = g.getAttribute(n)
    const r = ref.getAttribute(n)
    if (!a || a.itemSize !== r.itemSize || a.normalized !== r.normalized) return false
  }
  return true
}

export interface PlantBatch {
  batch: LevelBatch
  /** The pick, or null when pinned to the finest mesh. */
  cells: LevelCells | null
  /** levelGeometry in batch geometry ids (-1 nothing). */
  levelIds: number[]
  /** Per instance id: its placed object's key, finest triangles and world box (`mapCull3d`). */
  placements: BatchPlacements
}

/** The key of placement `index` of `inst`'s node: the node group carrying the levels (all its primitives share it), else the mesh. */
function placementKey(inst: THREE.InstancedMesh, index: number): string {
  const node = inst.parent?.userData?.levelupPlant ? inst.parent : inst
  return `${node.uuid}#${index}`
}

/**
 * buildPlantBatch: the LevelBatch drawing `inst`'s placements, `levels[j - 1]` as geometry j (null
 * when the level has no primitive of this material: that geometry draws nothing). Null when a level
 * cannot join the batch (attributes differ) or the finest has no index: the node stays instanced.
 * The batch is not placed in the scene (see `replaceWithBatch`).
 */
export function buildPlantBatch(inst: THREE.InstancedMesh, levels: readonly (THREE.BufferGeometry | null)[], plant: PlantLevels, pinFinest: boolean, cellSize = PLANT_CELL_SIZE): PlantBatch | null {
  return buildLevelBatch([{ inst, levels, plant }], pinFinest, inst.parent, cellSize)
}

/** One instanced node's primitive joining a batch: its InstancedMesh, its coarser level geometries, its levels. */
export interface BatchPart {
  inst: THREE.InstancedMesh
  levels: readonly (THREE.BufferGeometry | null)[]
  plant: PlantLevels
  /** A level every placement draws (Jordan's marks, `levelOverrides3d`): no distance pick for this part. */
  pin?: number
}

/**
 * buildLevelBatch: ONE LevelBatch drawing every placement of every part (instanced nodes drawn with
 * the same material, `batchKeyOf`): each part's levels are its own geometries in the batch, each
 * placement an instance picking among its part's levels with its own switch distances. One draw per
 * pass for all of them, where a batch per node and material cost one each (Aquarius: hundreds once the
 * architecture went instanced). The instances are expressed in `frame`'s space (the object the batch
 * will be placed under; null: world), each part's node transform folded into its placements, so the
 * batch itself sits at identity. Null when a part cannot join (its attributes differ from the first's,
 * a level's from its finest, or a finest has no index): the caller keeps those nodes instanced.
 */
export function buildLevelBatch(parts: readonly BatchPart[], pinFinest: boolean, frame: THREE.Object3D | null, cellSize = PLANT_CELL_SIZE): PlantBatch | null {
  if (parts.length === 0) return null
  const first = parts[0].inst
  const names = Object.keys(first.geometry.attributes)
  const sets: (THREE.BufferGeometry | null)[][] = []
  for (const { inst, levels } of parts) {
    const finest = inst.geometry
    if (!finest.getAttribute('position') || Object.keys(finest.attributes).length !== names.length || !sameAttributes(finest, first.geometry, names)) return null
    for (const g of levels) if (g && !sameAttributes(g, finest, names)) return null
  }
  // A level that is the finest itself (`batchPlants`: a level that could not join) reuses its geometry.
  for (const { inst, levels } of parts) sets.push([compactGeometry(inst.geometry, names), ...levels.map((g) => (g && g !== inst.geometry ? compactGeometry(g, names) : null))])
  let vertices = 0
  let indices = 0
  let count = 0
  for (const set of sets) for (const g of set) {
    if (!g) continue
    vertices += g.getAttribute('position').count
    indices += (g.index as THREE.BufferAttribute).count
  }
  for (const { inst } of parts) count += inst.count
  const batch = new LevelBatch(count, vertices, indices, first.material as THREE.Material)
  const partIds = sets.map((set, p) => {
    const ids = set.map((g) => (g ? batch.addGeometry(g) : -1))
    parts[p].levels.forEach((g, j) => { if (g === parts[p].inst.geometry) ids[j + 1] = ids[0] })
    return ids
  })
  for (const set of sets) for (const g of set) g?.dispose()
  const levelIdsOf = parts.map(({ plant }, p) => (plant.levelGeometry.length > 0 ? plant.levelGeometry : [0]).map((j) => (j < 0 || j >= partIds[p].length ? -1 : partIds[p][j])))
  frame?.updateMatrixWorld(true)
  const toFrame = frame ? frame.matrixWorld.clone().invert() : new THREE.Matrix4()
  const local = new THREE.Matrix4()
  const world = new THREE.Matrix4()
  const placements: { id: number; part: number; index: number; world: THREE.Matrix4 }[] = []
  // A pinned part (`pin`, a level that draws) starts at that level and stays out of the pick; the
  // finest pin (`pinFinest`, the gate) overrides it.
  const pinnedIds = parts.map(({ pin }, p) => (pinFinest || pin === undefined || pin < 0 ? -1 : levelIdsOf[p][pin] ?? -1))
  parts.forEach(({ inst }, p) => {
    inst.updateMatrixWorld(true)
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, local)
      world.multiplyMatrices(inst.matrixWorld, local)
      const id = batch.addInstance(pinnedIds[p] >= 0 ? pinnedIds[p] : partIds[p][0])
      batch.setMatrixAt(id, local.multiplyMatrices(toFrame, world))
      placements.push({ id, part: p, index: i, world: world.clone() })
    }
  })
  attachPieceStream(batch)
  // The inspector names the part an instance draws, not the batch's first (`tagInstances`).
  const sources: THREE.Object3D[] = []
  for (const { id, part } of placements) sources[id] = parts[part].inst
  tagInstances(batch, sources)
  // Every placement goes to the GPU; the level pick, not three's per-item walk, decides what draws.
  batch.perObjectFrustumCulled = false
  batch.sortObjects = false
  batch.name = first.name
  batch.castShadow = first.castShadow
  batch.receiveShadow = first.receiveShadow
  if (first.customDepthMaterial) batch.customDepthMaterial = first.customDepthMaterial
  batch.frustumCulled = first.frustumCulled
  batch.renderOrder = first.renderOrder
  batch.layers.mask = first.layers.mask
  batch.visible = first.visible
  // The surface label, family and probe the parts share (`batchKeyOf`); a node's own level table does not describe the batch.
  batch.userData = { ...first.userData }
  delete batch.userData.levelupPlant
  const levelIds = levelIdsOf[0]
  const box = new THREE.Box3()
  const bounds = parts.map(({ inst }) => {
    if (!inst.geometry.boundingBox) inst.geometry.computeBoundingBox()
    return inst.geometry.boundingBox as THREE.Box3
  })
  // Each instance's placed object, finest triangles and world box at the finest (the map cull's units and inventory).
  const finestTris = parts.map(({ inst }) => Math.floor((inst.geometry.index?.count ?? 0) / 3))
  const placed: BatchPlacements = { keys: [], triangles: new Uint32Array(count), boxes: new Float32Array(count * 6) }
  for (const { id, part, index, world: m } of placements) {
    placed.keys[id] = placementKey(parts[part].inst, index)
    placed.triangles[id] = finestTris[part]
    box.copy(bounds[part]).applyMatrix4(m)
    placed.boxes.set([box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z], id * 6)
  }
  if (pinFinest) return { batch, cells: null, levelIds, placements: placed }

  // Cells by placement position, in world space (the camera's frame).
  const center = new THREE.Vector3()
  const cells = new Map<string, { box: THREE.Box3; instances: LevelInstance[] }>()
  for (const { id, part, index, world: m } of placements) {
    if (pinnedIds[part] >= 0) continue
    box.copy(bounds[part]).applyMatrix4(m)
    box.getCenter(center)
    const key = `${Math.floor(center.x / cellSize)},${Math.floor(center.y / cellSize)},${Math.floor(center.z / cellSize)}`
    let cell = cells.get(key)
    if (!cell) cells.set(key, (cell = { box: new THREE.Box3(), instances: [] }))
    cell.box.union(box)
    cell.instances.push({ instanceId: id, starts: parts[part].plant.starts[index] ?? [], levelGeometry: levelIdsOf[part] })
  }
  // Every part pinned: nothing to pick.
  if (cells.size === 0) return { batch, cells: null, levelIds, placements: placed }
  const pick = new LevelCells()
  for (const c of cells.values()) pick.addCell(c.box, c.instances)
  return { batch, cells: pick, levelIds, placements: placed }
}

const objectIds = new WeakMap<object, number>()
let nextObjectId = 0
const idOf = (o: object | null | undefined): number => {
  if (!o) return -1
  let id = objectIds.get(o)
  if (id === undefined) objectIds.set(o, (id = nextObjectId++))
  return id
}

/**
 * batchKeyOf: what instanced nodes must share to draw as one batch: the material object (so the same
 * program, textures and cutout; after the layered merge, `convertLayered`, a handful of merged
 * materials serve every layered node, each vertex's composition in its `cRow`), the family (read off
 * the batch: back faces, bodies), the build probe of a material that is not merged (the light's probe
 * pick reads it off the batch; a merged row carries its own), the shadow flags and depth material,
 * the draw flags, and the vertex attributes (name, size, normalization).
 */
export function batchKeyOf(inst: THREE.InstancedMesh): string {
  const material = Array.isArray(inst.material) ? null : inst.material
  const attributes = Object.entries(inst.geometry.attributes).map(([n, a]) => `${n}:${a.itemSize}:${a.normalized ? 1 : 0}`).sort().join(',')
  return [
    material ? idOf(material) : `array${idOf(inst)}`,
    material && isLayersMerged(material) ? 'merged' : JSON.stringify(inst.userData[MESH_PROBE_KEY] ?? null),
    surfaceFamily(inst),
    inst.castShadow, inst.receiveShadow, idOf(inst.customDepthMaterial), inst.frustumCulled, inst.renderOrder, inst.layers.mask, inst.visible,
    attributes,
  ].join('|')
}

/**
 * mergeAttributesLike gives a coarser level geometry the layered merge's attributes its node's finest
 * carries (`convertLayered` writes them on the finest only): `cRow`, the composition row, one value for
 * the whole primitive (a primitive is one material, so all its vertices read one row), and `cMacro`,
 * the folded mask set, an alias of one of the geometry's own UV sets (the same set on the level).
 */
export function mergeAttributesLike(level: THREE.BufferGeometry, finest: THREE.BufferGeometry): void {
  const rows = finest.getAttribute('cRow')
  const index = finest.index
  if (rows && index && index.count > 0 && !level.getAttribute('cRow')) {
    const row = rows.getX(index.getX(0))
    const n = level.getAttribute('position').count
    const Ctor = rows.array.constructor as new (n: number) => Float32Array
    level.setAttribute('cRow', new THREE.BufferAttribute(new Ctor(n).fill(row), 1, rows.normalized))
  }
  const macro = finest.getAttribute('cMacro')
  if (macro && !level.getAttribute('cMacro')) {
    const name = Object.keys(finest.attributes).find((k) => k !== 'cMacro' && finest.getAttribute(k) === macro)
    const own = name ? level.getAttribute(name) : undefined
    if (own) level.setAttribute('cMacro', own)
  }
}

/**
 * attachLevelPick runs the pick before the batch's own onBeforeRender (which rebuilds the multi-draw
 * list only when a swap raised `_visibilityChanged`): a walk of the cells' boxes when the camera
 * moved, instances only on a band crossing.
 *
 * Only a perspective camera picks (the view, and the probe captures at load): the orthographic
 * top-down and minimap views and the sun's shadow camera draw the levels the view picked. A shadow
 * render reaches the batch through three's `onBeforeShadow`, which calls `onBeforeRender` with the
 * shadow camera (a spot lamp's is perspective): it goes straight to the base, so a shadow update
 * never re-picks the map for the lamp's position and back for the view's.
 */
export function attachLevelPick(batch: LevelBatch, cells: LevelCells): void {
  const base = batch.onBeforeRender.bind(batch)
  const last = new THREE.Vector3(Number.NaN, 0, 0)
  const at = new THREE.Vector3()
  batch.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
    if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      at.setFromMatrixPosition(camera.matrixWorld)
      if (!at.equals(last)) {
        last.copy(at)
        cells.update(at, batch)
      }
    }
    base(renderer, scene, camera, geometry, material, group)
  }
  markPure(batch.onBeforeRender)
  batch.onBeforeShadow = (renderer, _object, _camera, shadowCamera, geometry, depthMaterial, group) => {
    base(renderer, null as unknown as THREE.Scene, shadowCamera, geometry, depthMaterial, group)
  }
}

/** Puts `batch` where `inst` was and frees the batch's textures with its geometry. */
export function replaceWithBatch(inst: THREE.InstancedMesh, batch: LevelBatch): void {
  const parent = inst.parent
  if (parent) {
    parent.add(batch)
    parent.remove(inst)
  }
  freeWithGeometry(batch)
}

/** freeWithGeometry: the batch's textures are freed with its geometry (the model's dispose frees the scene's geometries). */
function freeWithGeometry(batch: LevelBatch): void {
  let disposed = false
  batch.geometry.addEventListener('dispose', () => {
    if (disposed) return
    disposed = true
    unregisterCullBatch(batch)
    batch.dispose()
  })
}

/** The primitive of `mesh` (a Mesh or a node Group) drawn with glTF material `materialIndex`. */
function primitiveOf(root: THREE.Object3D, materialIndex: number, parser: GltfParserLike): THREE.BufferGeometry | null {
  let found: THREE.BufferGeometry | null = null
  root.traverse((o) => {
    if (found || !(o instanceof THREE.Mesh)) return
    const mat = Array.isArray(o.material) ? o.material[0] : o.material
    if (parser.associations.get(mat)?.materials === materialIndex) found = o.geometry
  })
  return found
}

/** The part of three's GLTFParser this needs. */
export interface GltfParserLike {
  getDependency(type: string, index: number): Promise<unknown>
  associations: Map<unknown, { materials?: number } | undefined>
}

/** pinFinestAtLoad: `window.__it3dPlantsPinFinest` as the load reads it. */
export function pinFinestAtLoad(): boolean {
  return typeof window !== 'undefined' && (window as { __it3dPlantsPinFinest?: boolean }).__it3dPlantsPinFinest === true
}

/**
 * A plant to batch: its InstancedMesh, its glTF source material (the one before the view's material
 * was placed), and the per-geometry preparation its finest got (the layered UV sets,
 * `prepareLayerUVs`), applied to each level so their attributes match.
 */
export interface PlantEntry {
  mesh: THREE.InstancedMesh
  source: THREE.Material
  prepare?: (g: THREE.BufferGeometry) => void
}

/** What draws an instanced node after `batchPlants`: its LevelBatch, or the InstancedMesh it kept. */
export interface PlantDraw {
  entry: PlantEntry
  draw: THREE.Mesh
  /** The node's levels (null when its extras are missing). */
  levels: PlantLevels | null
}

/** The topmost ancestor of `o` (the GLB's scene): where a batch of several nodes is placed. */
function topOf(o: THREE.Object3D): THREE.Object3D {
  let r = o
  while (r.parent) r = r.parent
  return r
}

/**
 * batchPlants replaces the instanced nodes' InstancedMeshes by LevelBatches, one per `batchKeyOf`
 * (every node drawn with the same material, probe, label and flags shares one), placed under the
 * GLB's scene at identity; returns what draws each node. A group that cannot be batched keeps its
 * nodes instanced.
 */
export async function batchPlants(plants: readonly PlantEntry[], parser: GltfParserLike, pinFinest = pinFinestAtLoad(), map: string | null = null): Promise<PlantDraw[]> {
  const counts = { batches: 0, batched: 0, kept: 0, ownLayered: 0, unjoined: 0, levelsAtFinest: 0, pinnedNodes: 0, pinnedPlacements: 0, pinnedKept: 0 }
  const marks = new Set<LevelOverride>()
  // The checked-in marks and any trial rows (`activeLevelOverrides`), read once per build.
  const rows = activeLevelOverrides()
  const draws: PlantDraw[] = []
  const keep = (entry: PlantEntry, levels: PlantLevels | null) => {
    counts.kept++
    draws.push({ entry, draw: entry.mesh, levels })
  }
  const groups = new Map<string, { entry: PlantEntry; part: BatchPart }[]>()
  for (const entry of plants) {
    const { mesh, source, prepare } = entry
    const plant = plantLevelsOf(mesh)
    const materialIndex = parser.associations.get(source)?.materials
    if (!plant || materialIndex === undefined) {
      keep(entry, plant)
      continue
    }
    // A layered material of its own (a composition the merge's plan rejected) already fills the GPU's
    // texture units: a batch's two more (its matrices and draw ids) would not bind (layerBatch3d's
    // `kindOf`, the variant layer's same rule). Those nodes stay instanced.
    // Jordan's marks (`levelOverrides3d`): a covered mesh draws one level everywhere.
    const mark = levelOverrideFor(map, plant, rows)
    if (Array.isArray(mesh.material) || kindOf(mesh.material, false) === 'instance') {
      counts.ownLayered++
      if (mark) counts.pinnedKept++ // an InstancedMesh draws its finest: the mark does not reach it
      keep(entry, plant)
      continue
    }
    const levels: (THREE.BufferGeometry | null)[] = []
    for (const index of plant.levelMeshes) {
      const root = (await parser.getDependency('mesh', index)) as THREE.Object3D
      let g = primitiveOf(root, materialIndex, parser)
      if (g) {
        prepare?.(g)
        packNormalLike(g, mesh.geometry)
        mergeAttributesLike(g, mesh.geometry)
        // A level that still cannot join its finest draws the finest at its distances (the same
        // look, more triangles), not the whole group kept instanced.
        if (!sameAttributes(g, mesh.geometry, Object.keys(mesh.geometry.attributes))) {
          counts.levelsAtFinest++
          g = mesh.geometry
        }
      }
      levels.push(g)
    }
    const pin = mark ? pinnedLevel(mark.level, plant.levelGeometry) : -1
    if (mark && pin >= 0) {
      marks.add(mark)
      counts.pinnedNodes++
      counts.pinnedPlacements += mesh.count
    }
    const key = batchKeyOf(mesh)
    let group = groups.get(key)
    if (!group) groups.set(key, (group = []))
    group.push({ entry, part: { inst: mesh, levels, plant, pin: pin >= 0 ? pin : undefined } })
  }
  for (const all of groups.values()) {
    // A node whose finest cannot join the group's first (no index, its attributes stored otherwise)
    // stays instanced by itself; the others batch.
    const names = Object.keys(all[0].part.inst.geometry.attributes)
    const ref = all.find((g) => joins(g.part.inst.geometry, names))?.part.inst.geometry
    const group = ref ? all.filter((g) => g.part.inst.geometry === ref || (joins(g.part.inst.geometry, names) && sameAttributes(g.part.inst.geometry, ref, names))) : []
    for (const g of all) {
      if (group.includes(g)) continue
      counts.unjoined++
      keep(g.entry, g.part.plant)
    }
    if (group.length === 0) continue
    const frame = topOf(group[0].entry.mesh)
    const built = buildLevelBatch(group.map((g) => g.part), pinFinest, frame)
    for (const { part } of group) for (const g of part.levels) if (g !== part.inst.geometry) g?.dispose()
    if (!built) {
      for (const { entry, part } of group) keep(entry, part.plant)
      continue
    }
    if (built.cells) attachLevelPick(built.batch, built.cells)
    // The map cull's units (`mapCull3d`): its own counts for the main scene pass, all visible until told otherwise.
    built.batch.cullUnitOf = registerCullBatch(built.batch, built.batch.name, built.placements)
    frame.add(built.batch)
    for (const { entry } of group) {
      const node = entry.mesh.parent
      entry.mesh.removeFromParent()
      // Its glTF node, when nothing else is on it, leaves the draws' walks (Live Fire: 227 of them).
      if (node && node !== frame && node.children.length === 0) node.visible = false
    }
    freeWithGeometry(built.batch)
    for (const { entry, part } of group) draws.push({ entry, draw: built.batch, levels: part.plant })
    counts.batches++
    counts.batched += group.length
  }
  // The meshes the merged map drew before 133 cast to the sun alone, as the merged map's do
  // (`shadowSibling`); the plants (instanced since 128) keep casting as they did.
  let shadows = 0
  const plantsIn = new Map<THREE.Mesh, boolean>()
  for (const d of draws) plantsIn.set(d.draw, (plantsIn.get(d.draw) ?? false) || d.levels?.foliage !== false)
  for (const [draw, plant] of plantsIn) if (!plant && shadowSibling(draw)) shadows++
  plantBatchCounts = { ...counts, shadows, marks: [...marks].map((m) => `${m.map} ${m.category ?? `rtgo ${m.rtgo}${m.mesh !== undefined ? `/${m.mesh}` : ''}`} -> ${m.level} (${m.date})`) }
  for (const line of plantBatchCounts.marks) console.info(`3D replay: Jordan's level mark active: ${line}`)
  if (typeof window !== 'undefined') (window as { __it3dPlantBatch?: typeof plantBatchCounts }).__it3dPlantBatch = plantBatchCounts
  console.info(`3D replay: instanced meshes, ${counts.batched} nodes in ${counts.batches} level batches${pinFinest ? ' (pinned to the finest)' : ''}, ${counts.kept} kept instanced (${counts.ownLayered} with a layered material of their own, ${counts.unjoined} whose attributes differ), ${counts.levelsAtFinest} levels drawn with the finest, ${counts.pinnedNodes} nodes (${counts.pinnedPlacements} placements) pinned by Jordan's marks`)
  return draws
}

/** The name of an instanced node's shadow-only sibling (`shadowSibling`). */
export const INSTANCED_SHADOW_NAME = 'instanced-shadow'

/**
 * shadowSibling moves `source`'s cast shadow (a LevelBatch, or an InstancedMesh a batch kept) to a
 * sibling the SUN's shadow camera alone draws: on SHADOW_PROXY_LAYER, the layer of the merged map's
 * shadow meshes (`shadowProxy3d`), which only the sun's shadow camera enables. The merged map casts
 * that way, so the placed lamps' shadow cameras never drew it; the instanced meshes cast with their
 * own `castShadow` instead, and every shadowed lamp redrew every batch (Aquarius on Batch J: 589 to
 * 793 calls a frame paused where G drew 252 to 353, GPU 40 to 43 ms against 36 to 39). The sibling
 * shares the source's storage (`batchedSibling`, `instancedSibling`: no copy) and its picked levels,
 * and draws nothing for a camera that is not a shadow camera (one that sees every layer), as the
 * shadow meshes do. Returns null when `source` casts no shadow.
 */
export function shadowSibling(source: THREE.Mesh): THREE.Mesh | null {
  if (!source.castShadow) return null
  const material = source.material as THREE.Material
  let mesh: THREE.Mesh
  if ((source as unknown as THREE.BatchedMesh).isBatchedMesh) {
    const batched = batchedSibling(source as unknown as THREE.BatchedMesh, material)
    const read = Object.getOwnPropertyDescriptor(batched, '_multiDrawCount')!.get!
    let shadow = false
    Object.defineProperty(batched, '_multiDrawCount', { get: () => (shadow ? read() : 0), set: () => {}, configurable: true })
    const build = batched.onBeforeRender
    batched.onBeforeRender = markPure(() => { shadow = false })
    batched.onBeforeShadow = (renderer, _scene, _camera, shadowCamera, geometry, depthMaterial, group) => {
      shadow = true
      build(renderer, null as unknown as THREE.Scene, shadowCamera, geometry, depthMaterial, group)
    }
    mesh = batched as unknown as THREE.Mesh
    shadowOnlyBatches.add(mesh)
  } else {
    const inst = source as THREE.InstancedMesh
    const sibling = instancedSibling(inst, material)
    sibling.onBeforeRender = markPure(() => { sibling.count = 0 })
    sibling.onAfterRender = markPure(() => { sibling.count = inst.count })
    sibling.onBeforeShadow = () => { sibling.count = inst.count }
    mesh = sibling
  }
  mesh.name = INSTANCED_SHADOW_NAME
  mesh.position.copy(source.position)
  mesh.quaternion.copy(source.quaternion)
  mesh.scale.copy(source.scale)
  mesh.matrixAutoUpdate = source.matrixAutoUpdate
  mesh.matrix.copy(source.matrix)
  mesh.frustumCulled = source.frustumCulled
  mesh.customDepthMaterial = source.customDepthMaterial
  mesh.layers.set(SHADOW_PROXY_LAYER)
  mesh.castShadow = true
  mesh.receiveShadow = false
  mesh.raycast = () => {}
  mesh.userData.noOutline = true
  source.castShadow = false
  source.parent?.add(mesh)
  return mesh
}

/** The last `batchPlants`' counts (tests and the console line read them; `window.__it3dPlantBatch` too). */
export let plantBatchCounts = { batches: 0, batched: 0, kept: 0, ownLayered: 0, unjoined: 0, levelsAtFinest: 0, pinnedNodes: 0, pinnedPlacements: 0, pinnedKept: 0, shadows: 0, marks: [] as string[] }

/** joins: `g` has an index and a position, and exactly the attribute names `names` (a batch's geometries share them). */
function joins(g: THREE.BufferGeometry, names: readonly string[]): boolean {
  return !!g.index && !!g.getAttribute('position') && Object.keys(g.attributes).length === names.length && names.every((n) => !!g.getAttribute(n))
}

/**
 * packNormalLike stores a level's float normal as its finest's 8-bit normalized one (`packedNormal`,
 * the packing `mapModel.packNormals` gives the scene's normals). The levels are loaded here, out of
 * the scene that packing walks: left as floats, every node with levels failed to join its batch
 * (Aquarius on Batch H, 2026-12-05: 1,385 draws a frame where the merged map drew 300 to 500).
 */
export function packNormalLike(level: THREE.BufferGeometry, finest: THREE.BufferGeometry): void {
  const want = finest.getAttribute('normal')
  const have = level.getAttribute('normal')
  if (!want || !want.normalized || !(want.array instanceof Int8Array) || !isPackable(have)) return
  level.setAttribute('normal', packedNormal(have))
}
