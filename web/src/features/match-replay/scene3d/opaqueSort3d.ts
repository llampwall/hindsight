// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * opaqueSort3d.ts — the opaque draw order of the session renderer.
 *
 * three r170 sorts opaque draws with `painterSortStable` (its `WebGLRenderLists.js`): groupOrder,
 * renderOrder, `material.id`, z, object id. Materials that share a shader program are not kept
 * together, so a frame scatters one program's draws among other programs' (the 2026-12 draw census
 * on Recharge's fight: about 393 opaque draws with 71 to 78 program switches), and every switch
 * (`WebGLRenderer.setProgram`) re-uploads the camera, the lights and every material uniform.
 *
 * `programGroupSort` keeps three's order and inserts the material's program between renderOrder and
 * material.id: the draws of one program form one contiguous run, so a frame switches programs once
 * per run instead of per material. Inside a run the order is three's own (material.id, z, id), so
 * nothing that drew in three's order within one program moves.
 *
 * The order does not change the picture for depth-tested, depth-written opaque geometry (the map
 * draws one mesh per material and the scene has a depth prepass, `depthPrepass3d`): only coplanar or
 * depth-equal draws could change, and every one of them either carries an explicit renderOrder (the
 * depth prepass at -1, the sky at -1003 and up, the map base at -1000, the camo, the markers, the
 * flares), is transparent (the decal, camo and shell materials, sorted apart), or shares a single
 * material (the map's back faces, whose relative order three's ties keep inside one program).
 *
 * Two surfaces of the map in the same place do exist (Streets: a cabinet drawn grey by the merged map and
 * dark by a surface of its own), and there the last one drawn shows. So a merged material whose rows have a
 * rare feature (layeredArrays3d's RowFeature) sorts at the program of the rows without and right after the
 * material it was split from (`MERGED_ORDER`): with its own program's later place the cabinet turned grey
 * (2026-12-24).
 *
 * The comparators are pure: they read only the render item's fields and the program key function
 * handed to `programGroupSort`, so `opaqueSort3d.test.ts` tests them with plain objects.
 * `rendererProgramKey` is the live key: the id of the program three last used for the material
 * (`renderer.properties.get(material).currentProgram`), or, for a material with none yet, its
 * custom program cache key or type, so it still groups until its first draw.
 */
import { withoutFeatures } from './layeredArrays3d'


/** The render item fields the opaque sorts read (three's `WebGLRenderList` render items). */
export interface OpaqueSortItem {
  /** The drawing object's id. */
  id: number
  material: OpaqueSortMaterial
  groupOrder: number
  renderOrder: number
  z: number
  /** What the grouped sort asks of the material, noted before a sort (`noteKeys`): its program's key, its place among merged ones, its id. */
  it3dProgram?: string | number
  it3dMerged?: number
  it3dMaterial?: number
}

/** An opaque sort; `noteKeys` runs over the items before each sort (web/threeInternals.ts calls it), so no comparison looks a program up. */
export type OpaqueSort = ((a: OpaqueSortItem, b: OpaqueSortItem) => number) & { noteKeys?: (items: readonly OpaqueSortItem[]) => void }

/** The material fields the opaque sorts read. */
export interface OpaqueSortMaterial {
  id: number
  type: string
  customProgramCacheKey?: () => string
  userData?: Record<string, unknown>
}

/** `userData`: a merged map material's place among them, copied with it (layeredMerge3d's assignMaterials). */
export const MERGED_ORDER = 'mergedOrder'
const mergedOrder = (material: OpaqueSortMaterial): number | undefined => material.userData?.[MERGED_ORDER] as number | undefined

/**
 * painterSortStable: three r170's own opaque order, copied: groupOrder, renderOrder, material.id, z,
 * id. The `programSort` knob's off state installs this, so the A/B is the two sorts and nothing else.
 */
export function painterSortStable(a: OpaqueSortItem, b: OpaqueSortItem): number {
  if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder
  if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder
  if (a.material.id !== b.material.id) return a.material.id - b.material.id
  if (a.z !== b.z) return a.z - b.z
  return a.id - b.id
}

/** What the sort reads of three's program. */
export interface SortProgram {
  id?: number
  cacheKey?: string
}

/** The program key of a material: what the grouped sort puts between renderOrder and material.id. */
export type OpaqueProgramKey = (material: OpaqueSortMaterial) => string | number

/**
 * programGroupSort: the opaque order grouped by program: groupOrder, renderOrder, then the
 * material's program key, then material.id, z and id. Draws of one program form one contiguous
 * run; inside a run the order is three's own, so the two sorts differ only across programs.
 */
export function programGroupSort(programKey: OpaqueProgramKey): OpaqueSort {
  let noted = false
  const note = (item: OpaqueSortItem): void => {
    const m = item.material
    item.it3dProgram = programKey(m)
    item.it3dMerged = mergedOrder(m)
    item.it3dMaterial = m.id
  }
  const sort: OpaqueSort = (a, b) => {
    if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder
    if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder
    // A three without our patch (the dev server) never asks for the notes: made at each comparison then.
    if (!noted) { note(a); note(b) }
    const ka = a.it3dProgram!, kb = b.it3dProgram!
    if (ka !== kb) return ka < kb ? -1 : 1
    if (a.it3dMaterial !== b.it3dMaterial) {
      const ma = a.it3dMerged, mb = b.it3dMerged
      return ma !== undefined && mb !== undefined && ma !== mb ? ma - mb : a.it3dMaterial! - b.it3dMaterial!
    }
    if (a.z !== b.z) return a.z - b.z
    return a.id - b.id
  }
  sort.noteKeys = (items) => { noted = true; for (let i = 0; i < items.length; i++) note(items[i]) }
  return sort
}

/**
 * rendererProgramKey: the program key reading a renderer's `properties`: the id of the program three
 * last used for the material. A material with none yet (never drawn since the renderer was made)
 * keys by its custom program cache key, or its type, so it still groups with its own kind.
 */
export function rendererProgramKey(properties: { get(object: unknown): unknown }, programs: () => readonly SortProgram[] | null | undefined = () => null): OpaqueProgramKey {
  const places = new WeakMap<SortProgram, { place: number; seen: number }>()
  /** Where a program sorts: its id, or the id of the one it was split from. */
  const placeOf = (program: SortProgram, id: number): number => {
    const known = places.get(program)
    const list = programs() ?? []
    if (known && (known.seen < 0 || known.seen === list.length)) return known.place
    const from = withoutFeatures(program.cacheKey ?? '')
    const origin = from === null ? undefined : list.find((p) => p.cacheKey === from)?.id
    const place = origin ?? id
    // Settled, unless its origin is not compiled yet: looked for again once the renderer has another program.
    places.set(program, { place, seen: from === null || origin !== undefined ? -1 : list.length })
    return place
  }
  return (material) => {
    const props = properties.get(material) as { currentProgram?: SortProgram } | undefined | null
    const program = props?.currentProgram
    if (program && typeof program.id === 'number') return placeOf(program, program.id)
    try {
      return material.customProgramCacheKey?.() ?? material.type
    } catch {
      return material.type
    }
  }
}