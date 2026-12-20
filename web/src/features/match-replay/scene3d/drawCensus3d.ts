// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawCensus3d.ts — a live draw census by pass, program and material (`window.__it3dDrawCensus`),
 * for the console. The lead's 2026-11-28 profile of the 60 fps misses shows the scene pass alone
 * at 7-9 ms a frame: roughly 500 draws across ~70 shader programs, a program or material switch on
 * nearly every draw (three's `setProgram` ~20% of the main thread). The fix is to draw by shader
 * family (one material per family, per-surface parameters in a table, textures in arrays) as was
 * already done for the Spartans' armor and the weapons; this census decides which families to
 * merge first. Read it per pass: `programs` and `programSwitches` say how many distinct programs a
 * pass binds and how often the binding changes (a pass with 300 draws over 30 programs and 290
 * switches is the merge target; one with 50 draws, 2 programs and 4 switches already is not).
 *
 * The census v2 (2026-11-28, after the first census showed the scene pass at 320 draws a frame
 * over 264 distinct materials, all unnamed `MeshStandardMaterial` on a few programs, ~16 us a
 * draw) answers WHO draws and whether the 264 materials are really 264 different looks:
 *   - each record carries an `origin` (the first two named ancestors below the scene root, e.g.
 *     `map/structure`, `layer-batch`, `forge-props`) and the `family` (`structure`/`decor`/
 *     `seeThrough`) the map deposited on the mesh (`surfaceProbe3d.tagSurface`, kept on
 *     `userData.surface.family`);
 *   - each material carries a `content` hash: a short string over its maps (by source uuid),
 *     `color`/`emissive`, the scalar fields three's program cache ignores and a
 *     `customProgramCacheKey`/`onBeforeCompile` where present. Two materials that differ only in
 *     name or uuid hash equal: those meshes can be merged into one material.
 * The report adds `byOrigin` (per pass, per origin: draws, distinct materials, distinct content
 * hashes, object classes, index-count histogram), `contentCollapse` (per pass, distinct materials
 * vs distinct content hashes, and the top content hashes by number of materials sharing them) and
 * `fieldsThatDiffer` (for the scene pass's top origin, which hashed fields take more than one
 * value); each top program row names the passes it draws in and keeps its full key (no truncation;
 * the console output can be long).
 *
 * Nothing is installed until the census is started (zero cost when idle). Running it changes
 * nothing about the scene: the original `renderBufferDirect` is called first, untouched, and the
 * wrapper only reads what the draw just left behind (the program on
 * `renderer.properties.get(material).currentProgram`) and appends one small record. The pass a
 * draw belongs to is the pass `PassGpuTimer`'s enter/leave has open (its stack, `currentPass()`);
 * a draw outside any pass reads 'none'.
 */
import type * as THREE from 'three'

import { levelReflectionValue } from './bakedLightShader'
import { drawFamily, type DrawFamily } from './drawFamilies3d'
import { plainRejection } from './plainBatch3d'

/** The hash's fields, in order: what two materials must match for their content to be equal. */
export const CONTENT_FIELDS = [
  'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap',
  'color', 'emissive', 'roughness', 'metalness', 'opacity', 'side', 'transparent', 'alphaTest', 'vertexColors',
  'cacheKey', 'onBeforeCompile',
  // The reflection: a per-probe copy (`Lighting.assignProbes`) differs from its source only here.
  'envMap', 'envMapIntensity', 'levelReflection',
] as const

/**
 * materialContentFields: the material's content, one value per `CONTENT_FIELDS` entry: each map's
 * source uuid (the texture's own uuid where there is no source), `color` and `emissive` as hex,
 * the scalar fields, three's `customProgramCacheKey` and whether `onBeforeCompile` is set. Two
 * materials with the same fields hash equal whatever their uuid or name is: that is what makes
 * them mergeable into one material.
 */
export function materialContentFields(material: THREE.Material): string[] {
  const m = material as unknown as Record<string, unknown>
  const tex = (key: string): string => {
    const t = m[key] as { uuid?: string; source?: { uuid?: string } } | null | undefined
    return t?.source?.uuid ?? t?.uuid ?? ''
  }
  const color = (key: string): string => ((m[key] as { getHexString?: () => string } | null | undefined)?.getHexString?.() ?? '')
  return CONTENT_FIELDS.map((key) => {
    if (key === 'cacheKey') return String((material.customProgramCacheKey as (() => string) | undefined)?.call(material) ?? '')
    if (key === 'onBeforeCompile') return String(material.onBeforeCompile !== undefined)
    if (key === 'color' || key === 'emissive') return color(key)
    if (key === 'levelReflection') return String(levelReflectionValue(material))
    if (key === 'envMap') return tex(key)
    if (key === 'roughness' || key === 'metalness' || key === 'opacity' || key === 'envMapIntensity') return String(m[key] ?? '')
    if (key === 'map' || key === 'normalMap' || key === 'roughnessMap' || key === 'metalnessMap' || key === 'emissiveMap' || key === 'aoMap' || key === 'alphaMap') return tex(key)
    return String(m[key] ?? '')
  })
}

/** djb2 of the joined fields: a short, stable content hash. */
export function materialContentHash(fields: readonly string[]): string {
  let h = 5381
  for (const v of fields) {
    for (let i = 0; i < v.length; i++) h = ((h << 5) + h + v.charCodeAt(i)) | 0
  }
  return (h >>> 0).toString(16)
}

/**
 * One draw, as the census wrapper sees it (a record the pure `aggregateDraws` consumes): the pass
 * open at the draw, the program it bound, the material it drew with, the object it drew, where the
 * object sits in the scene (`origin`, `family`) and the material's look (its `content` hash).
 */
export interface DrawRecord {
  pass: string
  /** The program's `cacheKey` (its `id` where there is no key), untruncated. */
  program: string
  /** The material's `uuid`. */
  material: string
  materialType: string
  materialName: string
  /** The object's kind: Mesh, SkinnedMesh, InstancedMesh, BatchedMesh, Points, Line, Sprite, ... */
  kind: string
  objectName: string
  /** The first two named ancestors below the scene root, joined closest-first (e.g.
   *  `structure/map`, `layer-batch`), or 'root' where the object sits directly under the scene
   *  with no named ancestor. */
  origin: string
  /** The view's family deposited on the mesh (`tagSurface`), where present. */
  family: string
  /** The draw's index count (`geometry.index?.count ?? position.count`). */
  indexCount: number
  /** A short content hash of the material (`materialContentFields` through djb2). */
  content: string
  /** The per-field values the hash was taken over: `aggregateDraws` counts their distinct values
   *  for `fieldsThatDiffer` (one value per `CONTENT_FIELDS` entry, in order). */
  contentFields?: string[]
}

/** Top-N lists: how many programs and materials a pass draws with, most draws first. */
export interface DrawCensusTopRow {
  key: string
  draws: number
  /** Programs: the distinct materials it drew. Materials: its program's key. */
  detail: string[]
  /** Up to 5 example material names (programs) or object names (materials). */
  examples: string[]
  /** Programs only: the passes it draws in (per-pass draws, most first). */
  passes?: { pass: string; draws: number }[]
}

/**
 * The census's per-pass numbers, per frame: how much the pass drew, and how much of it was spent
 * switching programs or materials (a switch is a draw that bound a different program or material
 * than the pass's previous draw: the `setProgram` and uniform-upload work a switch costs).
 */
export interface DrawCensusPassRow {
  pass: string
  draws: number
  programs: number
  materials: number
  programSwitches: number
  materialSwitches: number
}

/** Per-origin counts (per pass): who draws there and how. */
export interface DrawCensusOriginRow {
  pass: string
  origin: string
  draws: number
  materials: number
  contents: number
  classes: string[]
  indexHistogram: { lt100: number; lt1k: number; lt10k: number; gte10k: number }
}

/** Per-pass material collapse: how many of its distinct materials share one content hash. */
export interface DrawCensusCollapseRow {
  pass: string
  materials: number
  contents: number
  topContents: { content: string; materials: number; origins: string[]; draws: number }[]
}

/** For the scene pass's top origin, which hashed material fields take more than one value. */
export interface DrawCensusFieldsRow {
  origin: string
  fields: { field: string; values: number }[]
}

/** The census's report: per-frame averages, the passes, and the top programs and materials. */
export interface DrawCensusReport {
  frames: number
  perFrame: DrawCensusPassRow[]
  topPrograms: DrawCensusTopRow[]
  topMaterials: DrawCensusTopRow[]
  byOrigin: DrawCensusOriginRow[]
  contentCollapse: DrawCensusCollapseRow[]
  fieldsThatDiffer: DrawCensusFieldsRow[]
}

const TOP_N = 15
const EXAMPLES_N = 5

/**
 * originOf: the first two named ancestors below the scene root, joined with '/', falling back to
 * the object's own name and then 'root'. Walked at draw time: a few parent hops, every access
 * defensive because the census must never break the draw.
 */
export function originOf(object: THREE.Object3D): string {
  const named: string[] = []
  for (let n: THREE.Object3D | null = object.parent; n && !((n as unknown as { isScene?: boolean }).isScene); n = n.parent) {
    if (n.name) named.push(n.name)
    if (named.length === 2) break
  }
  return named.slice(0, 2).join('/') || 'root'
}

/**
 * aggregateDraws: the census's arithmetic, pure, on a run of draw records (the wrapper's or a
 * test's): the per-pass rows (counts, distinct programs and materials, program and material
 * switches, each divided by the frames seen), the top `TOP_N` programs and materials by draws
 * (most first), the per-origin and content-collapse rows (averaged per frame as the pass rows)
 * and `fieldsThatDiffer` for the scene pass's top origin by draws. A program row's `detail` lists
 * its distinct materials' types and its `passes` the passes it draws in; a material row's, its
 * program's key.
 */
export function aggregateDraws(records: readonly DrawRecord[], frames: number): DrawCensusReport {
  const f = frames > 0 ? frames : 1
  interface PassAgg {
    draws: number
    programs: Map<string, number>
    materials: Map<string, { draws: number; type: string; name: string; program: string; content: string }>
    origins: Map<string, OriginAgg>
    programSwitches: number
    materialSwitches: number
    lastProgram: string
    lastMaterial: string
  }
  interface OriginAgg {
    draws: number
    materials: Set<string>
    contents: Set<string>
    classes: Map<string, number>
    index: [number, number, number, number]
  }
  const passes = new Map<string, PassAgg>()
  const programs = new Map<string, { draws: number; materials: Map<string, number>; names: Map<string, number>; passes: Map<string, number> }>()
  const materials = new Map<string, { draws: number; type: string; name: string; program: string; content: string }>()
  for (const r of records) {
    let p = passes.get(r.pass)
    if (!p) passes.set(r.pass, (p = { draws: 0, programs: new Map(), materials: new Map(), origins: new Map(), programSwitches: 0, materialSwitches: 0, lastProgram: '', lastMaterial: '' }))
    p.draws++
    p.programs.set(r.program, (p.programs.get(r.program) ?? 0) + 1)
    if (r.program !== p.lastProgram) p.programSwitches++
    p.lastProgram = r.program
    const m = p.materials.get(r.material) ?? { draws: 0, type: r.materialType, name: r.materialName, program: r.program, content: r.content }
    m.draws++
    p.materials.set(r.material, m)
    if (r.material !== p.lastMaterial) p.materialSwitches++
    p.lastMaterial = r.material
    let o = p.origins.get(r.origin)
    if (!o) p.origins.set(r.origin, (o = { draws: 0, materials: new Set(), contents: new Set(), classes: new Map(), index: [0, 0, 0, 0] }))
    o.draws++
    o.materials.add(r.material)
    o.contents.add(r.content)
    o.classes.set(r.kind, (o.classes.get(r.kind) ?? 0) + 1)
    o.index[r.indexCount < 100 ? 0 : r.indexCount < 1000 ? 1 : r.indexCount < 10_000 ? 2 : 3]++
    const pr = programs.get(r.program) ?? { draws: 0, materials: new Map(), names: new Map(), passes: new Map() }
    pr.draws++
    pr.materials.set(r.materialType, (pr.materials.get(r.materialType) ?? 0) + 1)
    pr.passes.set(r.pass, (pr.passes.get(r.pass) ?? 0) + 1)
    const nm = r.materialName || r.materialType
    pr.names.set(nm, (pr.names.get(nm) ?? 0) + 1)
    programs.set(r.program, pr)
    const mm = materials.get(r.material) ?? { draws: 0, type: r.materialType, name: r.materialName, program: r.program, content: r.content }
    mm.draws++
    materials.set(r.material, mm)
  }
  const perFrame: DrawCensusPassRow[] = [...passes].map(([pass, p]) => ({
    pass,
    draws: p.draws / f,
    programs: p.programs.size,
    materials: p.materials.size,
    programSwitches: p.programSwitches / f,
    materialSwitches: p.materialSwitches / f,
  })).sort((a, b) => b.draws - a.draws)
  const topPrograms: DrawCensusTopRow[] = [...programs]
    .sort((a, b) => b[1].draws - a[1].draws)
    .slice(0, TOP_N)
    .map(([key, v]) => ({
      key,
      draws: v.draws / f,
      detail: [...v.materials.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} x${n}`),
      examples: [...v.names.entries()].sort((a, b) => b[1] - a[1]).slice(0, EXAMPLES_N).map(([n]) => n),
      passes: [...v.passes.entries()].sort((a, b) => b[1] - a[1]).map(([pass, draws]) => ({ pass, draws: draws / f })),
    }))
  const topMaterials: DrawCensusTopRow[] = [...materials]
    .sort((a, b) => b[1].draws - a[1].draws)
    .slice(0, TOP_N)
    .map(([key, v]) => ({
      key,
      draws: v.draws / f,
      detail: [v.program],
      examples: v.name ? [v.name] : [],
    }))
  const byOrigin: DrawCensusOriginRow[] = [...passes].flatMap(([pass, p]) => [...p.origins].map(([origin, o]) => ({
    pass,
    origin,
    draws: o.draws / f,
    materials: o.materials.size,
    contents: o.contents.size,
    classes: [...o.classes.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} x${n}`),
    indexHistogram: { lt100: o.index[0], lt1k: o.index[1], lt10k: o.index[2], gte10k: o.index[3] },
  }))).sort((a, b) => b.draws - a.draws)
  const contentCollapse: DrawCensusCollapseRow[] = [...passes].map(([pass, p]) => {
    const byContent = new Map<string, { materials: Set<string>; origins: Set<string>; draws: number }>()
    for (const [material, m] of p.materials) {
      let c = byContent.get(m.content)
      if (!c) byContent.set(m.content, (c = { materials: new Set(), origins: new Set(), draws: 0 }))
      c.materials.add(material)
      c.draws += m.draws
      for (const [origin, o] of p.origins) if (o.materials.has(material)) c.origins.add(origin)
    }
    return {
      pass,
      materials: p.materials.size,
      contents: byContent.size,
      topContents: [...byContent.entries()]
        .sort((a, b) => b[1].materials.size - a[1].materials.size)
        .slice(0, TOP_N)
        .map(([content, c]) => ({ content, materials: c.materials.size, origins: [...c.origins].sort(), draws: c.draws / f })),
    }
  }).sort((a, b) => b.materials - a.materials)
  // The scene pass's top origin by draws: which of the hashed fields take more than one value
  // across its materials. The wrapper records each material's field values once per record
  // (`contentFields`, in `CONTENT_FIELDS` order); a material seen twice contributes its values
  // once (keyed by uuid, first record wins).
  const fieldsThatDiffer: DrawCensusFieldsRow[] = []
  const scene = passes.get('scene')
  if (scene) {
    const top = [...scene.origins.entries()].sort((a, b) => b[1].draws - a[1].draws)[0]
    if (top) {
      const [topOrigin] = top
      const seen = new Set<string>()
      const perField = new Map<number, Set<string>>()
      for (const r of records) {
        if (r.pass !== 'scene' || r.origin !== topOrigin || !r.contentFields) continue
        if (seen.has(r.material)) continue
        seen.add(r.material)
        for (let i = 0; i < CONTENT_FIELDS.length; i++) {
          const field = r.contentFields[i]
          if (field === undefined) continue
          let s = perField.get(i)
          if (!s) perField.set(i, (s = new Set()))
          s.add(field)
        }
      }
      fieldsThatDiffer.push({
        origin: topOrigin,
        fields: [...perField.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([i, values]) => ({ field: CONTENT_FIELDS[i], values: values.size }))
          .filter((x) => x.values > 1),
      })
    }
  }
  return { frames, perFrame, topPrograms, topMaterials, byOrigin, contentCollapse, fieldsThatDiffer }
}

/** The pass the GPU timer has open right now (its nested stack, outermost first, none as 'none'). */
export interface PassCensusSource {
  currentPass(): string
}

declare global {
  interface Window {
    /**
     * Two forms share this name. As a function, `installDrawCensus`'s multi-frame console census.
     * Set to `true`, the one-frame flag census (`armDrawCensusFrame`): the next rendered frame
     * records its draws and writes `__it3dDrawCensusResult`, then resets this to `false`. Setting
     * the flag replaces the function form for the session (the two are not both live at once).
     */
    __it3dDrawCensus?: ((frames?: number) => Promise<DrawCensusReport>) | boolean
    /** The one-frame census's result (`accumulateFrameCensus`), written when the flag census runs. */
    __it3dDrawCensusResult?: FrameCensusResult
    /** With the flag census running, `true` also records why the materials sharing a program are
     *  distinct (`whyMaterialsDistinct`, `theater.mjs draws --why`). Reset to `false` when it finishes. */
    __it3dDrawCensusWhy?: boolean
    /** With the flag census running, `true` also groups the draws by merge key and prices each group
     *  (`aggregateMerge`, the result's `merge`). Reset to `false` when it finishes. */
    __it3dDrawCensusMerge?: boolean
  }
}

/** The surface tag `surfaceProbe3d.tagSurface` deposits on the map's meshes, where present. */
interface SurfaceTagLike {
  family?: string
}

/**
 * installDrawCensus: `window.__it3dDrawCensus(frames)` wraps the renderer's `renderBufferDirect`
 * for `frames` animation frames, records one `DrawRecord` per draw under the pass open then,
 * restores the original, and resolves the `aggregateDraws` report. The renderer and the pass
 * source (a `PassGpuTimer`) are remembered at install; nothing is installed until it is called.
 * Every read the wrapper does is wrapped in try/catch: the census must never break the draw.
 */
export function installDrawCensus(renderer: THREE.WebGLRenderer, passSource: PassCensusSource): void {
  if (typeof window === 'undefined') return
  window.__it3dDrawCensus = (frames = 60) => new Promise<DrawCensusReport>((resolve) => {
    const original = renderer.renderBufferDirect
    const records: DrawRecord[] = []
    let count = 0
    let raf = 0
    const stop = () => {
      cancelAnimationFrame(raf)
      renderer.renderBufferDirect = original
      resolve(aggregateDraws(records, count))
    }
    renderer.renderBufferDirect = function (...args: Parameters<typeof original>) {
      const ret = original.apply(this, args)
      try {
        const object = args[4] as THREE.Object3D | null | undefined
        const material = (args[3] as THREE.Material) || null
        const material0 = material && Array.isArray(material) ? material[0] : material
        if (material0 && object) {
          const program = (renderer.properties.get(material0) as { currentProgram?: { id?: number; cacheKey?: string } }).currentProgram
          const m = object as unknown as {
            isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean
            isPoints?: boolean; isLine?: boolean; isSprite?: boolean
            geometry?: { index?: { count?: number } | null; attributes?: { position?: { count?: number } } }
            userData?: Record<string, unknown>
          }
          const tag = object.userData?.surface as SurfaceTagLike | undefined
          const fields = materialContentFields(material0)
          records.push({
            pass: passSource.currentPass(),
            program: program?.cacheKey ?? String(program?.id ?? ''),
            material: material0.uuid,
            materialType: material0.type,
            materialName: material0.name,
            kind: m.isSkinnedMesh ? 'SkinnedMesh' : m.isInstancedMesh ? 'InstancedMesh' : m.isBatchedMesh ? 'BatchedMesh' : m.isPoints ? 'Points' : m.isLine ? 'Line' : m.isSprite ? 'Sprite' : object.type,
            objectName: object.name,
            origin: originOf(object),
            family: tag?.family ?? '',
            indexCount: m.geometry?.index?.count ?? m.geometry?.attributes?.position?.count ?? 0,
            content: materialContentHash(fields),
            contentFields: fields,
          })
        }
      } catch {
        // the census must never break the draw
      }
      return ret
    }
    const tick = () => {
      count++
      if (count >= frames) {
        stop()
        return
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
  })
}

// ---- the one-frame flag census (`window.__it3dDrawCensus = true`) ----
//
// The lead's 2026-12-12 profile of the 60 fps misses names WHAT the ~700-1,100 draws a frame are:
// the `scene` pass at 310-550 calls and the `afterAo` pass at ~300, three's `setProgram` 19% of the
// main thread. This census answers that in one frame, read-only: every draw three submits records
// its pass (the pass `PassGpuTimer`'s enter/leave has open, the same boundary the meter uses — no
// second one), a group key (the drawn object's named ancestor path — the named ancestors between
// the scene and it, the 3 nearest to the scene, the scene child's label where none is named — then
// material type and mesh kind, then the object's own name and its material's name, each when
// non-empty), and is counted per (pass, group): draws, distinct materials, distinct programs and
// triangles, plus per-pass program switches. The result lands on `window.__it3dDrawCensusResult`
// (`theater.mjs draws` reads it). Off by default: with the flag unset the render loop's single
// `=== true` check is the only cost and nothing is wrapped.

/** One draw, as the flag census's wrapper sees it (a record the pure `accumulateFrameCensus` consumes). */
export interface FrameDrawRecord {
  /** The pass open at the draw (`PassGpuTimer.currentPass()`), or 'none'. */
  pass: string
  /** The group key: `<named ancestor path>/<material type>/<mesh kind>/<object name>/<material name>`, the two names appended when non-empty (`groupKeyOf`). */
  group: string
  /** The material's `uuid` (distinct-material counting). */
  material: string
  /** The bound program's `cacheKey` (its `id` where there is no key). */
  program: string
  /** The draw's triangles (`geometry` indices/vertices over 3, times the instance count). */
  triangles: number
  /** Whether the draw had nothing to draw (`emptyDraw`): an empty draw range, no instances, or no
   *  indices/vertices left after the draw range. Three still ran the material's full setup for it. */
  empty: boolean
}

/** A group row: one (pass, group) cell's counts. */
export interface FrameCensusGroup {
  group: string
  draws: number
  /** Of `draws`, the ones with nothing to draw (`emptyDraw`): three still ran the material's full
   *  setup for each before the zero-sized draw. */
  empty: number
  /** Distinct materials that drew in this group. */
  materials: number
  /** Distinct programs this group bound. */
  programs: number
  triangles: number
}

/** A pass row: the pass's totals and its groups, most draws first. */
export interface FrameCensusPass {
  pass: string
  draws: number
  /** Consecutive draws of this pass whose program differs from the previous one. */
  programSwitches: number
  groups: FrameCensusGroup[]
}

/** The one-frame census's report, plain JSON-able (`window.__it3dDrawCensusResult`). */
export interface FrameCensusResult {
  draws: number
  passes: FrameCensusPass[]
  /** Per (pass, program) used by 2 or more materials: what differs between them (`whyMaterialsDistinct`).
   *  Present only when the census ran with `window.__it3dDrawCensusWhy = true` (`theater.mjs draws --why`). */
  why?: ProgramWhyRow[]
  /** The draws grouped by everything that decides whether they could merge (`mergeKeyOf`), each group
   *  priced by its draws' CPU time. Present only with `window.__it3dDrawCensusMerge = true`. */
  merge?: MergeGroupRow[]
  /** Per (pass, family) over every merge record, before the top-N cut (`aggregateFamilies`); present when `merge` is. */
  families?: FamilyRow[]
  /** Per family over every pass (`familyTotals`); present when `merge` is. */
  familyTotals?: FamilyTotal[]
}

// ---- the residual-material census (the flag census's merge form, FRAME-RATE.md Round 1) ----
//
// "77 plain map MeshStandardMaterial draws" was a family count with no pass or program in its key. This
// form groups every draw by what decides whether two draws could share one merged draw: the pass, the
// material type and program, the render state (side, blend, depth, alpha cut, stencil, clipping, order),
// the mesh kind and attribute layout, and each bound map's layout (format, type, size, color space,
// sampler). Draws with the same key differ only in values a table could carry. Each group is priced
// by its draws' own `renderBufferDirect` time on the census frame (the census's wrapper adds to that
// time evenly, so the ranking holds; the absolute figure is an upper bound), and names why its meshes
// stayed out of the plain batch (`plainRejection`).

/** The map slots whose layout enters the merge key. */
export const MERGE_MAP_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'lightMap', 'envMap', 'specularMap', 'bumpMap'] as const

/** textureLayout: a texture's layout as the key compares it (not its content): kind, format, type, size, color space, sampler. */
export function textureLayout(t: THREE.Texture | null | undefined): string {
  if (!t) return ''
  const x = t as THREE.Texture & { isCompressedTexture?: boolean; isDataArrayTexture?: boolean; isCompressedArrayTexture?: boolean; isCubeTexture?: boolean; mipmaps?: { width?: number; height?: number }[] }
  const img = (t.image ?? {}) as { width?: number; height?: number; depth?: number }
  const w = img.width ?? x.mipmaps?.[0]?.width ?? 0
  const h = img.height ?? x.mipmaps?.[0]?.height ?? 0
  const kind = x.isCubeTexture ? 'cube' : x.isCompressedArrayTexture ? 'carray' : x.isDataArrayTexture ? 'array' : x.isCompressedTexture ? 'comp' : '2d'
  return `${kind}:${t.format}:${t.type}:${w}x${h}${img.depth ? `x${img.depth}` : ''}:${t.colorSpace}:${t.wrapS}/${t.wrapT}:${t.minFilter}/${t.magFilter}:${t.anisotropy}`
}

/**
 * mergeKeyOf: the key two draws must share to be drawn by one merged draw with a value table: the
 * pass, the material type, the bound program, the render state, the mesh kind, the attribute layout
 * and each map slot's texture layout. Defensive reads: the census must never break the draw.
 */
export function mergeKeyOf(pass: string, program: string, object: THREE.Object3D, material: THREE.Material, geometry: THREE.BufferGeometry): string {
  const m = material as THREE.Material & Record<string, unknown>
  const kind = (object as { isSkinnedMesh?: boolean }).isSkinnedMesh ? 'skinned' : (object as { isInstancedMesh?: boolean }).isInstancedMesh ? 'instanced' : (object as { isBatchedMesh?: boolean }).isBatchedMesh ? 'batched' : object.type
  const state = [
    material.side, material.transparent, material.blending, material.depthTest, material.depthWrite, material.depthFunc,
    material.alphaTest > 0, (m.alphaHash as boolean | undefined) ?? false, material.stencilWrite, material.clippingPlanes?.length ?? 0,
    material.polygonOffset, material.colorWrite, object.renderOrder, (m.vertexColors as boolean | undefined) ?? false,
  ].join(',')
  const attrs = Object.keys(geometry.attributes).sort().map((n) => {
    const a = geometry.getAttribute(n) as THREE.BufferAttribute
    return `${n}:${a.itemSize}:${a.normalized}:${(a.array as { constructor: { name: string } } | undefined)?.constructor.name ?? '?'}`
  }).join(',')
  const maps = MERGE_MAP_SLOTS.map((slot) => {
    const t = m[slot] as THREE.Texture | null | undefined
    return t ? `${slot}=${textureLayout(t)}` : ''
  }).filter(Boolean).join(';')
  return `${pass}|${material.type}|${program}|${state}|${kind}|${attrs}|${maps}`
}

/** One draw of the merge census. */
export interface MergeDrawRecord {
  pass: string
  key: string
  material: string
  object: string
  name: string
  triangles: number
  /** The draw's own `renderBufferDirect` time on the census frame, ms. */
  ms: number
  /** Why the mesh is not a plain-batch candidate (`plainRejection`), 'candidate' when it is one. */
  plain: string
  /** The draw's family (`drawFamily`, the retained renderer's eligibility rule). */
  family: DrawFamily
}

/** One group of the merge census: draws that share a merge key. */
export interface MergeGroupRow {
  pass: string
  materialType: string
  draws: number
  materials: number
  objects: number
  triangles: number
  ms: number
  /** The plain batch's verdicts on the group's draws, most first. */
  plain: { reason: string; draws: number }[]
  examples: string[]
  key: string
}

/** The merge census keeps this many groups, costliest first. */
export const MERGE_TOP_N = 60

/** aggregateMerge: the merge census's arithmetic, pure: groups by key, costliest first. */
export function aggregateMerge(records: readonly MergeDrawRecord[], top = MERGE_TOP_N): MergeGroupRow[] {
  const groups = new Map<string, { pass: string; materials: Set<string>; objects: Set<string>; draws: number; triangles: number; ms: number; plain: Map<string, number>; names: Map<string, number> }>()
  for (const r of records) {
    let g = groups.get(r.key)
    if (!g) groups.set(r.key, (g = { pass: r.pass, materials: new Set(), objects: new Set(), draws: 0, triangles: 0, ms: 0, plain: new Map(), names: new Map() }))
    g.draws++
    g.materials.add(r.material)
    g.objects.add(r.object)
    g.triangles += r.triangles
    g.ms += r.ms
    g.plain.set(r.plain, (g.plain.get(r.plain) ?? 0) + 1)
    if (r.name) g.names.set(r.name, (g.names.get(r.name) ?? 0) + 1)
  }
  return [...groups.entries()].map(([key, g]) => ({
    pass: g.pass,
    materialType: key.split('|')[1] ?? '',
    draws: g.draws,
    materials: g.materials.size,
    objects: g.objects.size,
    triangles: Math.round(g.triangles),
    ms: Math.round(g.ms * 1000) / 1000,
    plain: [...g.plain.entries()].sort((a, b) => b[1] - a[1]).map(([reason, draws]) => ({ reason, draws })),
    examples: [...g.names.entries()].sort((a, b) => b[1] - a[1]).slice(0, EXAMPLES_N).map(([n]) => n),
    key,
  })).sort((a, b) => b.ms - a.ms).slice(0, top)
}

/** One (pass, family) row of the merge census, over all its draws. */
export interface FamilyRow {
  pass: string
  family: DrawFamily
  draws: number
  ms: number
  triangles: number
}

/** One family's total over every pass. */
export interface FamilyTotal {
  family: DrawFamily
  draws: number
  ms: number
}

const roundMs = (ms: number) => Math.round(ms * 1000) / 1000

/** aggregateFamilies: the merge records per (pass, family), every record counted (no top-N cut), costliest first. */
export function aggregateFamilies(records: readonly MergeDrawRecord[]): FamilyRow[] {
  const rows = new Map<string, FamilyRow>()
  for (const r of records) {
    const key = `${r.pass}|${r.family}`
    let row = rows.get(key)
    if (!row) rows.set(key, (row = { pass: r.pass, family: r.family, draws: 0, ms: 0, triangles: 0 }))
    row.draws++
    row.ms += r.ms
    row.triangles += r.triangles
  }
  return [...rows.values()].map((r) => ({ ...r, ms: roundMs(r.ms), triangles: Math.round(r.triangles) })).sort((a, b) => b.ms - a.ms)
}

/** familyTotals: the merge records per family over every pass, costliest first. */
export function familyTotals(records: readonly MergeDrawRecord[]): FamilyTotal[] {
  const rows = new Map<DrawFamily, FamilyTotal>()
  for (const r of records) {
    let row = rows.get(r.family)
    if (!row) rows.set(r.family, (row = { family: r.family, draws: 0, ms: 0 }))
    row.draws++
    row.ms += r.ms
  }
  return [...rows.values()].map((r) => ({ ...r, ms: roundMs(r.ms) })).sort((a, b) => b.ms - a.ms)
}

/**
 * accumulateFrameCensus: the census's arithmetic, pure, on one frame's draw records: per pass the
 * draws, the program switches (each draw whose program differs from the pass's previous draw's, the
 * first not counting) and the groups, each group's draws, the draws with nothing to draw (`empty`,
 * `emptyDraw`), distinct materials, distinct programs and triangles. Passes sort by draws (most
 * first); a pass's groups sort by draws (most first).
 */
export function accumulateFrameCensus(records: readonly FrameDrawRecord[]): FrameCensusResult {
  interface PassAgg {
    draws: number
    programSwitches: number
    lastProgram: string
    groups: Map<string, { draws: number; empty: number; materials: Set<string>; programs: Set<string>; triangles: number }>
  }
  const passes = new Map<string, PassAgg>()
  for (const r of records) {
    let p = passes.get(r.pass)
    if (!p) passes.set(r.pass, (p = { draws: 0, programSwitches: 0, lastProgram: '', groups: new Map() }))
    if (p.draws > 0 && r.program !== p.lastProgram) p.programSwitches++
    p.lastProgram = r.program
    p.draws++
    let g = p.groups.get(r.group)
    if (!g) p.groups.set(r.group, (g = { draws: 0, empty: 0, materials: new Set(), programs: new Set(), triangles: 0 }))
    g.draws++
    if (r.empty) g.empty++
    g.materials.add(r.material)
    g.programs.add(r.program)
    g.triangles += r.triangles
  }
  const out: FrameCensusPass[] = [...passes.entries()].map(([pass, p]) => ({
    pass,
    draws: p.draws,
    programSwitches: p.programSwitches,
    groups: [...p.groups.entries()].map(([group, g]) => ({
      group, draws: g.draws, empty: g.empty, materials: g.materials.size, programs: g.programs.size, triangles: g.triangles,
    })).sort((a, b) => b.draws - a.draws),
  })).sort((a, b) => b.draws - a.draws)
  return { draws: records.length, passes: out }
}

/** The nearest ancestor of `object` whose parent is `scene` (the direct scene child); `object` itself when it is one. */
export function sceneChildOf(object: THREE.Object3D, scene: THREE.Object3D): THREE.Object3D {
  let n = object
  let guard = 0
  while (n.parent && n.parent !== scene && guard++ < 64) n = n.parent
  return n
}

/** The scene child's label: its `name`, else a `userData.label` string, else its `type`. */
export function sceneChildLabel(child: THREE.Object3D): string {
  if (child.name) return child.name
  const label = (child.userData as { label?: unknown } | undefined)?.label
  if (typeof label === 'string' && label) return label
  return child.type
}

/**
 * namedAncestorPath: the named ancestors between the scene and `object`, the 3 nearest to the scene,
 * joined '/' top-down (objects with an empty name are skipped). Where none of them is named, the
 * scene child's label: keyed by the scene child alone, a census put every draw under the one root
 * Group (2026-12-12 census: the whole scene pass under `Group`), so the path reaches into the named
 * containers below it. Walked defensively (a guard, like `sceneChildOf`): the census must never
 * break the draw.
 */
export function namedAncestorPath(object: THREE.Object3D, scene: THREE.Object3D): string {
  const named: string[] = []
  let guard = 0
  for (let n: THREE.Object3D | null = object.parent; n && n !== scene && guard++ < 64; n = n.parent) {
    if (n.name) named.push(n.name)
  }
  // `named` is closest-to-the-object first; the key keeps the 3 nearest to the scene, top-down.
  const path = named.slice(-3).reverse()
  return path.length > 0 ? path.join('/') : sceneChildLabel(sceneChildOf(object, scene))
}

/**
 * groupKeyOf: the census's group key for a draw — `<named ancestor path>/<material type>/<mesh kind>`,
 * the mesh kind named InstancedMesh/BatchedMesh/SkinnedMesh where the object is one, else its type,
 * then the drawn object's own name and its material's name, each appended when non-empty: the rows
 * then say what they are (the 2026-12-12 census's `Group/ShaderMaterial/SkinnedMesh` rows were the
 * player shells — shield, event, health, translocator — and nothing named them). The path is
 * `namedAncestorPath`: the named ancestors between the scene and the object (the 3 nearest to the
 * scene; the scene child's label where none is named), so a whole sub-tree under a named container
 * shares one key. `paths` caches the path per object: the census passes one Map for the frame in
 * progress, nothing is kept after it.
 */
export function groupKeyOf(object: THREE.Object3D, material: THREE.Material, scene: THREE.Object3D, paths?: Map<THREE.Object3D, string>): string {
  const kind = (object as unknown as { isSkinnedMesh?: boolean }).isSkinnedMesh ? 'SkinnedMesh'
    : (object as unknown as { isInstancedMesh?: boolean }).isInstancedMesh ? 'InstancedMesh'
    : (object as unknown as { isBatchedMesh?: boolean }).isBatchedMesh ? 'BatchedMesh'
    : object.type
  let path = paths?.get(object)
  if (path === undefined) {
    path = namedAncestorPath(object, scene)
    paths?.set(object, path)
  }
  const own = object.name ? `/${object.name}` : ''
  const mat = material.name ? `/${material.name}` : ''
  return `${path}/${material.type}/${kind}${own}${mat}`
}

/** A draw's triangles: the geometry's indices (or vertices) over three, times the instance count. */
export function trianglesOf(geometry: THREE.BufferGeometry, object: THREE.Object3D): number {
  const count = geometry.index ? geometry.index.count : (geometry.attributes.position?.count ?? 0)
  const inst = object as unknown as { isInstancedMesh?: boolean; count?: number }
  return (count / 3) * (inst.isInstancedMesh ? (inst.count ?? 1) : 1)
}

/**
 * emptyDraw: whether three would draw nothing for this object's `renderBufferDirect` call — an
 * instanced draw with no instances (an InstancedMesh's `count`, an InstancedBufferGeometry's
 * `instanceCount`), or no indices/vertices left after the draw range (a zero count, or a start past
 * the attribute). Three's `renderBufferDirect` runs the material's full setup (`setProgram`) before
 * it returns on such a draw, so each one cost a complete per-material setup for nothing (the
 * 2026-12-13 Recharge census: 74 empty particle-pool draws a frame in the after-AO pass alone).
 * The same test `afterAoLayer3d`'s walk applies to leave empty leaves out of its flat list.
 */
export function emptyDraw(geometry: THREE.BufferGeometry, object: THREE.Object3D): boolean {
  const g = geometry as THREE.BufferGeometry & { isInstancedBufferGeometry?: boolean; instanceCount?: number }
  const o = object as THREE.Object3D & { isInstancedMesh?: boolean; count?: number }
  if (o.isInstancedMesh === true && o.count === 0) return true
  if (g.isInstancedBufferGeometry === true && g.instanceCount === 0) return true
  const range = geometry.drawRange
  const n = geometry.index !== null ? geometry.index.count : geometry.attributes.position !== undefined ? geometry.attributes.position.count : Infinity
  // What is left to draw after the draw range: zero for a zero count or a start past the attribute.
  return Math.min(range.start + range.count, n) - Math.max(range.start, 0) <= 0
}

// ---- why materials that share a program are distinct (the flag census's `--why` form) ----
//
// The lead's 2026-12-13 profile: `setProgram` re-runs a material's uniform setup whenever the
// material changes between consecutive draws, so the cost scales with DISTINCT materials drawn,
// not draws. The census shows groups with as many materials as draws; this answers WHY a program's
// materials are distinct from each other: for each (pass, program) used by 2 or more materials,
// every material (at most `WHY_COMPARE_CAP`) is compared against the group's first, and the names
// of the properties that differ are histogrammed. Only the census frame pays for it, and only with
// `window.__it3dDrawCensusWhy = true` (`theater.mjs draws --why`); with the census off nothing here
// runs.

/** The texture properties three uploads per material, compared by identity. */
export const COMPARE_TEXTURE_PROPS = [
  'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'envMap', 'lightMap',
] as const

/** The scalar and color properties three uploads per material, compared with `sameMaterialValue`. */
export const COMPARE_VALUE_PROPS = ['color', 'emissive', 'roughness', 'metalness', 'opacity', 'alphaTest'] as const

/** The draw-state properties three sets per draw (not uniforms), compared with `sameMaterialValue`. */
export const COMPARE_STATE_PROPS = ['side', 'transparent', 'blending', 'depthWrite', 'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits'] as const

/** At most this many of a program's materials are compared against the group's first. */
export const WHY_COMPARE_CAP = 64

/**
 * sameMaterialValue: whether two material/uniform values are equal for the census's purpose.
 * Identical objects are equal; numbers compare with `===` (two NaNs equal); colors compare by their
 * r/g/b components and vectors by x/y/z(/w) so two equal-valued copies compare equal; arrays
 * compare elementwise; anything else (textures, matrices, functions) compares by identity.
 */
export function sameMaterialValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b)
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameMaterialValue(v, b[i]))
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const av = a as Record<string, unknown>
    const bv = b as Record<string, unknown>
    if (typeof av.r === 'number' && typeof bv.r === 'number') {
      return av.r === bv.r && av.g === bv.g && av.b === bv.b && sameMaterialValue(av.w, bv.w)
    }
    if (typeof av.x === 'number' && typeof bv.x === 'number') {
      return av.x === bv.x && av.y === bv.y && av.z === bv.z && sameMaterialValue(av.w, bv.w)
    }
  }
  return false
}

/** One material's compared surface, as the census snapshots it (pure reads; nothing kept after the census). */
export interface MaterialSnapshot {
  /** ShaderMaterial/RawShaderMaterial uniforms: `[name, value]` per entry, in the object's key order. */
  uniforms: [string, unknown][]
  /** The fixed compared props (`COMPARE_TEXTURE_PROPS`, `COMPARE_VALUE_PROPS`, `COMPARE_STATE_PROPS`):
   *  `[name, value]`, textures as the texture objects themselves (compared by identity). */
  props: [string, unknown][]
  /** Whether `onBeforeRender` is set. */
  hook: boolean
  /** The material's `userData` keys, sorted. */
  userDataKeys: string[]
}

/**
 * materialSnapshot: the material's compared surface — its uniforms' values (a ShaderMaterial's
 * `{ value }` entries unwrapped; built-in materials have no `uniforms`), the fixed props as they
 * are, the `onBeforeRender` presence and the sorted `userData` keys. Pure reads, every access
 * defensive: the census must never break the draw.
 */
export function materialSnapshot(material: THREE.Material): MaterialSnapshot {
  const m = material as unknown as Record<string, unknown>
  const uniforms: [string, unknown][] = []
  const u = m.uniforms as Record<string, unknown> | undefined
  if (u && typeof u === 'object') {
    for (const [name, entry] of Object.entries(u)) {
      const e = entry as { value?: unknown } | null
      uniforms.push([name, e && typeof e === 'object' && 'value' in e ? e.value : entry])
    }
  }
  const props: [string, unknown][] = []
  for (const key of COMPARE_TEXTURE_PROPS) props.push([key, m[key]])
  for (const key of COMPARE_VALUE_PROPS) props.push([key, m[key]])
  for (const key of COMPARE_STATE_PROPS) props.push([key, m[key]])
  const userData = m.userData as Record<string, unknown> | undefined
  const userDataKeys = userData && typeof userData === 'object' ? Object.keys(userData).sort() : []
  return { uniforms, props, hook: material.onBeforeRender !== undefined, userDataKeys }
}

/**
 * diffMaterialSnapshots: the names of the properties on which two snapshots differ — uniform names
 * (a name present on one side only counts as differing), the fixed prop names, `onBeforeRender` and
 * one `userData.<key>` name per key present on one side only. Deterministic order: a's uniforms
 * first, then b's extra names, props in list order, the hook, then the userData keys sorted.
 */
export function diffMaterialSnapshots(a: MaterialSnapshot, b: MaterialSnapshot): string[] {
  const diff: string[] = []
  const au = new Map(a.uniforms)
  const bu = new Map(b.uniforms)
  for (const [name, va] of a.uniforms) {
    if (!bu.has(name) || !sameMaterialValue(va, bu.get(name))) diff.push(name)
  }
  for (const name of bu.keys()) if (!au.has(name)) diff.push(name)
  const ap = new Map(a.props)
  const bp = new Map(b.props)
  for (const key of new Set([...ap.keys(), ...bp.keys()])) {
    const va = ap.get(key)
    const vb = bp.get(key)
    if (va === undefined && vb === undefined) continue
    if (!sameMaterialValue(va, vb)) diff.push(key)
  }
  if (a.hook !== b.hook) diff.push('onBeforeRender')
  const aKeys = new Set(a.userDataKeys)
  const bKeys = new Set(b.userDataKeys)
  for (const k of a.userDataKeys) if (!bKeys.has(k)) diff.push(`userData.${k}`)
  for (const k of b.userDataKeys) if (!aKeys.has(k)) diff.push(`userData.${k}`)
  return diff
}

// ---- identifying the `--why` row's sample object and material ----
//
// The lead's 2026-12-13 census: an after-AO group of 74 identical ShaderMaterials printed
// `sample (unnamed)` — the drawn objects and materials had no names, so the row said nothing about
// what it was. These helpers identify the row's sample by WHERE its object sits (a path down from
// the scene, unnamed nodes by their type) and WHAT its material is (name, type, and for a shader
// material its uniform names and the head of its vertex shader). Pure reads, defensive: the census
// must never break the draw. Census frame only; with the census off none of this runs.

/** The sample object's path keeps this many labels nearest the object (a deeper chain's far end is cut). */
export const WHY_PATH_N = 6
/** The sample object's `userData` keys line keeps at most this many. */
export const WHY_USERDATA_N = 6
/** A shader material's uniform names are printed this many, the rest as `+N` (formatting, in `whyLines`). */
export const WHY_UNIFORMS_N = 20
/** The vertex shader head is this many characters of the whitespace-collapsed source. */
export const WHY_SHADER_HEAD_N = 60

/**
 * objectPathOf: the sample object's path from the scene down — every node on the chain from the
 * scene's child to the object itself, each by its `name` where it has one and by its `type` where it
 * does not, joined '/' top-down, the `WHY_PATH_N` nearest the object. Where `scene` is given the walk
 * stops there; otherwise it runs to the root. Walked with a guard, like `sceneChildOf`: the census
 * must never break the draw.
 */
export function objectPathOf(object: THREE.Object3D | null | undefined, scene?: THREE.Object3D | null): string {
  if (!object) return ''
  const labels: string[] = []
  let n: THREE.Object3D | null = object
  let guard = 0
  while (n && n !== scene && guard++ < 64) {
    labels.unshift(n.name || n.type)
    n = n.parent
  }
  return labels.slice(-WHY_PATH_N).join('/')
}

/**
 * userDataKeysOf: the object's `userData` key names, sorted, at most `max`. Empty where the object,
 * its `userData` or its keys are absent.
 */
export function userDataKeysOf(object: THREE.Object3D | null | undefined, max = WHY_USERDATA_N): string[] {
  const u = (object as { userData?: Record<string, unknown> } | null | undefined)?.userData
  return u && typeof u === 'object' ? Object.keys(u).sort().slice(0, max) : []
}

/** A material's identification for a `--why` row: what it is, and for a shader material its uniforms and shader head. */
export interface MaterialIdent {
  /** The material's `name` (empty when unnamed). */
  name: string
  /** The material's `type`. */
  type: string
  /** Shader materials (`ShaderMaterial`/`RawShaderMaterial`) with a `uniforms` object: every uniform
   *  name, sorted (`whyLines` prints the first `WHY_UNIFORMS_N` and `+N` for the rest). Empty for
   *  built-in materials. */
  uniformNames: string[]
  /** Shader materials only: the first `WHY_SHADER_HEAD_N` characters of the whitespace-collapsed
   *  `vertexShader`. Empty for built-in materials or where there is no shader source. */
  shaderHead: string
}

/**
 * materialIdentOf: the material's identification for a `--why` row — its name and type always, and
 * for a shader material (`ShaderMaterial`/`RawShaderMaterial`) its sorted uniform names and the head
 * of its vertex shader (whitespace collapsed, cut to `WHY_SHADER_HEAD_N`). Null where there is no
 * material. Pure reads, defensive: the census must never break the draw.
 */
export function materialIdentOf(material: THREE.Material | null | undefined): MaterialIdent | null {
  if (!material) return null
  const m = material as unknown as Record<string, unknown>
  const shader = material.type === 'ShaderMaterial' || material.type === 'RawShaderMaterial'
  const u = m.uniforms as Record<string, unknown> | undefined
  const uniformNames = shader && u && typeof u === 'object' ? Object.keys(u).sort() : []
  const shaderHead = shader && typeof m.vertexShader === 'string'
    ? (m.vertexShader as string).replace(/\s+/g, ' ').slice(0, WHY_SHADER_HEAD_N)
    : ''
  return { name: material.name, type: material.type, uniformNames, shaderHead }
}

/** One (pass, program)'s distinct materials and one sample drawn object, for `whyMaterialsDistinct`. */
export interface ProgramMaterialGroup {
  pass: string
  /** The program's `cacheKey` (its `id` where there is no key), as the census records it. */
  program: string
  /** The distinct materials that drew under this (pass, program), first-draw order. */
  materials: readonly THREE.Material[]
  /** One drawn object's name under this (pass, program), the first one drawn seen (may be empty). */
  sample: string
  /** The drawn object the row identifies: the first object drawn under this (pass, program), named
   *  or not, with the scene to path it (`objectPathOf`) and the material drawn with it. */
  sampleObject?: THREE.Object3D | null
  /** The scene the sample object's path runs down from (`objectPathOf`). */
  scene?: THREE.Object3D | null
  /** The material drawn with `sampleObject`: the row's identified material. */
  sampleMaterial?: THREE.Material | null
}

/** One program's row: how many materials, how many compared, and the histogram of differing names. */
export interface ProgramWhyRow {
  pass: string
  program: string
  /** Distinct materials that drew under this (pass, program) (more than `compared` when the cap cut). */
  materials: number
  /** How many were compared against the group's first (at most `WHY_COMPARE_CAP`). */
  compared: number
  /** Each differing property name and how many compared materials differ from the group's first on
   *  it, most first (ties by name). */
  differences: { name: string; count: number }[]
  /** One drawn object's name under this (pass, program). */
  sample: string
  /** The identified object (the first drawn under this (pass, program)): its path from the scene down
   *  (`objectPathOf`, the `WHY_PATH_N` nearest it) and its sorted `userData` keys (at most
   *  `WHY_USERDATA_N`). Empty where no object was seen. */
  objectPath: string
  userDataKeys: string[]
  /** The identified material (the one drawn with the object above): its name, type, sorted uniform
   *  names and shader head (shader materials only). Null where no material was seen. */
  material: MaterialIdent | null
}

/**
 * whyMaterialsDistinct: the pure arithmetic of the `--why` census. For each group used by 2 or more
 * materials, up to `cap` materials are snapshotted and each compared against the group's first
 * (`diffMaterialSnapshots`); the differing names are counted per name. Rows sort by material count
 * (most first), then pass, then program.
 */
export function whyMaterialsDistinct(groups: readonly ProgramMaterialGroup[], cap = WHY_COMPARE_CAP): ProgramWhyRow[] {
  const rows: ProgramWhyRow[] = []
  for (const g of groups) {
    if (g.materials.length < 2) continue
    const compared = g.materials.slice(0, Math.max(1, cap))
    const base = materialSnapshot(compared[0])
    const counts = new Map<string, number>()
    for (let i = 1; i < compared.length; i++) {
      for (const name of diffMaterialSnapshots(base, materialSnapshot(compared[i]))) {
        counts.set(name, (counts.get(name) ?? 0) + 1)
      }
    }
    rows.push({
      pass: g.pass,
      program: g.program,
      materials: g.materials.length,
      compared: compared.length,
      differences: [...counts.entries()]
        .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
        .map(([name, count]) => ({ name, count })),
      sample: g.sample,
      objectPath: g.sampleObject ? objectPathOf(g.sampleObject, g.scene) : '',
      userDataKeys: g.sampleObject ? userDataKeysOf(g.sampleObject) : [],
      material: materialIdentOf(g.sampleMaterial),
    })
  }
  return rows.sort((a, b) => b.materials - a.materials || a.pass.localeCompare(b.pass) || a.program.localeCompare(b.program))
}

/**
 * armDrawCensusFrame: the one-frame census. Called with the flag already `true` (the render loop
 * checks), it wraps `renderer.renderBufferDirect` for the frame in progress, records one
 * `FrameDrawRecord` per draw (the original runs first, untouched; the wrapper only reads what the
 * draw left behind and appends a record, so the frame draws exactly what it would have), and returns
 * the finish function: restoring the original, writing `window.__it3dDrawCensusResult` and resetting
 * the flag to `false`. Every read is wrapped in try/catch — the census must never break the draw. A
 * wrapper left by an interrupted earlier census is unwrapped to the true original first, so a leak
 * can never double-wrap.
 */
export function armDrawCensusFrame(renderer: THREE.WebGLRenderer, passSource: PassCensusSource, scene: THREE.Object3D): () => void {
  const original = renderer.renderBufferDirect
  const marked = original as typeof original & { __it3dCensusOriginal?: typeof original }
  const base = marked.__it3dCensusOriginal ?? original // a leaked wrapper's true original, if any
  const records: FrameDrawRecord[] = []
  const paths = new Map<THREE.Object3D, string>() // each drawn object's group path, this frame only
  // The `--why` collection, only when asked: per (pass, program) the distinct materials (uuid →
  // material, first-draw order) and the first drawn object with the material drawn with it — the
  // row's sample, identified by its scene path and its material's uniforms/shader (`whyMaterialsDistinct`).
  // Held for the frame in progress only; nothing is kept after the census finishes.
  const why = typeof window !== 'undefined' && window.__it3dDrawCensusWhy === true
  const whyGroups = new Map<string, Map<string, { materials: Map<string, THREE.Material>; sampleObject: THREE.Object3D | null; sampleMaterial: THREE.Material | null }>>()
  // The merge form, only when asked: each draw's merge key, its own time and the plain batch's verdict.
  const merge = typeof window !== 'undefined' && window.__it3dDrawCensusMerge === true
  const mergeRecords: MergeDrawRecord[] = []
  renderer.renderBufferDirect = function (this: THREE.WebGLRenderer, ...args: Parameters<typeof original>) {
    const t0 = merge ? performance.now() : 0
    const ret = base.apply(this, args)
    const ms = merge ? performance.now() - t0 : 0
    if (merge) {
      try {
        const material = args[3] as THREE.Material | THREE.Material[] | null | undefined
        const object = args[4] as THREE.Object3D | null | undefined
        const geometry = args[2] as THREE.BufferGeometry | null | undefined
        if (material && object && geometry) {
          const m0 = Array.isArray(material) ? material[0] : material
          const pass = passSource.currentPass()
          const program = (renderer.properties.get(m0) as { currentProgram?: { cacheKey?: string; id?: number } } | undefined)?.currentProgram
          mergeRecords.push({
            pass,
            key: mergeKeyOf(pass, String(program?.id ?? ''), object, m0, geometry),
            material: m0.uuid,
            object: object.uuid,
            name: object.name || m0.name,
            triangles: trianglesOf(geometry, object),
            ms,
            plain: plainRejection(object) ?? 'candidate',
            family: drawFamily(object, m0, geometry),
          })
        }
      } catch {
        // the census must never break the draw
      }
    }
    try {
      const material = args[3] as THREE.Material | THREE.Material[] | null | undefined
      const object = args[4] as THREE.Object3D | null | undefined
      const geometry = args[2] as THREE.BufferGeometry | null | undefined
      if (material && object && geometry) {
        const m0 = Array.isArray(material) ? material[0] : material
        const pass = passSource.currentPass()
        const program = (renderer.properties.get(m0) as { currentProgram?: { cacheKey?: string; id?: number } } | undefined)?.currentProgram
        const programKey = program?.cacheKey ?? String(program?.id ?? '')
        records.push({
          pass,
          group: groupKeyOf(object, m0, scene, paths),
          material: m0.uuid,
          program: programKey,
          triangles: trianglesOf(geometry, object),
          empty: emptyDraw(geometry, object),
        })
        if (why) {
          let perProgram = whyGroups.get(pass)
          if (!perProgram) whyGroups.set(pass, (perProgram = new Map()))
          let acc = perProgram.get(programKey)
          if (!acc) perProgram.set(programKey, (acc = { materials: new Map(), sampleObject: null, sampleMaterial: null }))
          if (!acc.materials.has(m0.uuid)) acc.materials.set(m0.uuid, m0)
          if (!acc.sampleObject) { acc.sampleObject = object; acc.sampleMaterial = m0 }
        }
      }
    } catch {
      // the census must never break the draw
    }
    return ret
  } as typeof original
  ;(renderer.renderBufferDirect as { __it3dCensusOriginal?: typeof original }).__it3dCensusOriginal = base
  return () => {
    renderer.renderBufferDirect = base
    const result = accumulateFrameCensus(records)
    if (why) {
      try {
        const groups: ProgramMaterialGroup[] = []
        for (const [pass, perProgram] of whyGroups) {
          for (const [program, acc] of perProgram) {
            groups.push({
              pass,
              program,
              materials: [...acc.materials.values()],
              sample: acc.sampleObject?.name ?? '',
              sampleObject: acc.sampleObject,
              scene,
              sampleMaterial: acc.sampleMaterial,
            })
          }
        }
        result.why = whyMaterialsDistinct(groups)
      } catch {
        // the census must never break the draw
      }
      window.__it3dDrawCensusWhy = false
    }
    if (merge) {
      try {
        result.merge = aggregateMerge(mergeRecords)
        result.families = aggregateFamilies(mergeRecords)
        result.familyTotals = familyTotals(mergeRecords)
      } catch { /* the census must never break the draw */ }
      window.__it3dDrawCensusMerge = false
    }
    window.__it3dDrawCensusResult = result
    window.__it3dDrawCensus = false
  }
}
