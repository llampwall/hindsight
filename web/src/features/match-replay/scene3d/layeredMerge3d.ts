// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * layeredMerge3d.ts — THE MAP'S LAYERED MATERIALS MERGE, AT LOAD TIME.
 *
 * Changing material from one draw call to the next costs more, on a map, than the draws
 * themselves: a thousand layered materials, thirteen maps and a hundred-thirty constants each.
 * The merge happens in two steps, without changing the GLB:
 * 1. `convertLayered`, at load time and before any render: the map's opaque layered materials
 *    give way to a handful of merged materials (one per drawn face and coordinate sets); their
 *    maps go into texture arrays, their constants into one row of a parameter texture, each
 *    vertex's row into the `cRow` attribute (a vertex shared by two compositions is
 *    duplicated). Each surface stays a mesh: probes capture and get assigned as before, one
 *    material copy per probe.
 * 2. `batchLayered` (layeredBatch3d), after probe assignment: surfaces of the same node and
 *    the same material (probe included) are drawn as a single mesh.
 * A composition that WebGL 2's limits do not allow to merge keeps its own material.
 */
import * as THREE from 'three'

import { meterGlowOf } from './emitterMeter3d'
import { meshReflectionProbe } from './gameReflections3d'
import { MERGED_ORDER } from './opaqueSort3d'
import { IMAGE_LIBEREE, LayeredAtlas, mergedCutDepth, mergedMaterial, ROW_FEATURES, type RowFeature } from './layeredArrays3d'
import { DETAIL_LAYER, familyOf, layeredComposition, layerUvSelectors, ownProgram, usesMaskSet, UV_NAMES, type ControlUV2Info, type LayeredComposition, type MacroControlInfo, type WetInfo } from './layeredMaterial'
import {
  CLIP_TEXEL, COH_SLOT, CTL_UV2_SLOT, GLOW_TEXEL, MACRO_CTL_SLOT, MASK_SLOT, METER_GLOW_TEXEL, ROW_TEXELS, SLOT_COUNT, WEBGL2_LIMITS, WET_HEIGHT_SLOT, WET_MASK_SLOT, WET_NORMAL_SLOT, assignVertexRows, colorSlot, controlSlot, foldMaskSets, normalSlot, packRow, planArrays, roleArrays,
  type ArrayLimits, type ClipRow, type CohRow, type ControlUV2Row, type MacroControlRow, type Slot, type TextureFacts, type WetRow,
} from './layeredPlan3d'
import { NEAREST_SLOT } from './probeAtlas3d'

/**
 * Comparison switch for the merge (read only by `loadMapModel`): false, the map keeps one
 * material per composition. On by default since 2026-11-10; remove by 2026-12-10, once the
 * merged view is judged identical to the other one on Recharge (same captures, draw calls
 * counted).
 */
export const MERGE_LAYERED = true

/** The merge's counts, for the load's log line. */
export interface MergeStats {
  /** Layered materials replaced, then merged materials placed. */
  materialsBefore: number
  materialsAfter: number
  /** Surfaces moved to merged materials. */
  meshes: number
  /** Compositions (parameter texture rows), and compositions left apart. */
  rows: number
  rejected: number
  /** Arrays built: width x height x layers. */
  arrays: string[]
  duplicated: number
  ms: number
}

export interface LayeredMerge {
  atlas: LayeredAtlas
  materials: THREE.MeshStandardMaterial[]
  stats: MergeStats
}

interface Row {
  composition: LayeredComposition
  slots: (THREE.Texture | null)[]
  glow: [number, number, number]
  /**
   * The probe atlas slot the row's surfaces read (`LAYERED_PROBE_SLOT`): the level's own probe
   * index (`meshReflectionProbe`, game data: the atlas puts the level probes first, so the index
   * is the slot whatever the film), NEAREST_SLOT without one (the fragment picks the captured probe).
   */
  probeSlot: number
  /** The cutout (CLIP_TEXEL): the classic material's alphaTest and its source; undefined uncut. */
  clip?: ClipRow
  /** The surfaces' exposure-meter factor (emitterMeter3d), METER_GLOW_TEXEL's spare channel. */
  meterGlow: number
}

interface Member {
  mesh: THREE.Mesh
  classic: THREE.MeshStandardMaterial
  row: number
}

/** wetRowOf: the wetness layer's row constants from the GLB's `mouille` (ad1c73c1's defaults where a field is missing). */
export function wetRowOf(w: WetInfo | undefined): WetRow | undefined {
  if (!w) return undefined
  return {
    decalage: w.decalage, precedente: w.precedente, contraste: w.contraste,
    flaqueDecalage: w.flaqueDecalage, flaqueContraste: w.flaqueContraste,
    intensiteNormale: w.intensiteNormale ?? 0.5, normaleUV: w.normaleUV ?? 4,
    maskXform: [...(w.masqueEchelle ?? [1, 1]), ...(w.masqueDecalage ?? [0, 0])] as [number, number, number, number],
    normalXform: [...(w.normaleEchelle ?? [1, 1]), ...(w.normaleDecalage ?? [0, 0])] as [number, number, number, number],
    teinte: w.teinte ?? [1, 1, 1], defilement: w.defilement ?? [0, 0],
    echelleHauteur: w.rohg !== undefined ? (w.echelleHauteur ?? 0) : 0,
    heightXform: [...(w.rohgEchelle ?? [1, 1]), ...(w.rohgDecalage ?? [0, 0])] as [number, number, number, number],
  }
}

/** controlUV2RowOf: the base layer's second control map's row constants from the GLB's `controleUV2`. */
export function controlUV2RowOf(c: ControlUV2Info | undefined): ControlUV2Row | undefined {
  if (!c) return undefined
  return {
    decalageHauteur: c.decalageHauteur ?? 0,
    xform: [...(c.echelle ?? [1, 1]), ...(c.decalage ?? [0, 0])] as [number, number, number, number],
    indice: c.indice === true,
    canaux: c.canaux,
  }
}

/** macroControlRowOf: the macro control map's row constants from the GLB's `macroControle`. */
export function macroControlRowOf(c: MacroControlInfo | undefined): MacroControlRow | undefined {
  if (!c) return undefined
  return {
    xform: [...(c.echelle ?? [1, 1]), ...(c.decalage ?? [0, 0])] as [number, number, number, number],
    k: [c.rugosite, c.occlusion, c.metal],
    canaux: c.canaux,
  }
}

function slotsOf(c: LayeredComposition): (THREE.Texture | null)[] {
  const slots: (THREE.Texture | null)[] = []
  c.layers.forEach((_, k) => {
    slots[colorSlot(k)] = c.maps[k] ?? null
    slots[normalSlot(k)] = c.normals[k] ?? null
    slots[controlSlot(k)] = c.controls[k] ?? null
  })
  if (c.detail) {
    slots[colorSlot(DETAIL_LAYER)] = c.detailMap
    slots[normalSlot(DETAIL_LAYER)] = c.detailNormal
    slots[controlSlot(DETAIL_LAYER)] = c.detailControl
  } else if (c.baseNormal) {
    // A Forge style material's own normal map (normaleBase) rides the detail block's normal slot,
    // which its row never draws (no detail color map): a normal-role map like the layers' own, read
    // on the mask's coordinates by the merged shader's forge chain (layeredArrays3d's layered()).
    slots[normalSlot(DETAIL_LAYER)] = c.baseNormal
  }
  slots[MASK_SLOT] = c.mask
  slots[COH_SLOT] = c.coh
  slots[WET_MASK_SLOT] = c.wetMask
  slots[WET_NORMAL_SLOT] = c.wetNormal
  slots[CTL_UV2_SLOT] = c.controlUV2
  slots[MACRO_CTL_SLOT] = c.macroControl ?? null
  slots[WET_HEIGHT_SLOT] = c.wetHeight ?? null
  return Array.from({ length: SLOT_COUNT }, (_, i) => slots[i] ?? null)
}

/**
 * clipOf: a cut layered material's row clip (its alphaTest, on the style mask's alpha with
 * `decoupeMasque`, else on the first layer's color map's), undefined uncut; null when the map
 * the cut reads is missing (the material keeps its own drawing).
 */
function clipOf(classic: THREE.MeshStandardMaterial, c: LayeredComposition): ClipRow | undefined | null {
  if (!(classic.alphaTest > 0)) return undefined
  const masque = c.mask !== null && c.info.decoupeMasque === true
  if (!(masque ? c.mask : c.maps[0])) return null
  return { seuil: classic.alphaTest, masque }
}

/**
 * collect: the surfaces to merge (opaque layered material, indexed, cut or not) and their
 * distinct compositions. A cut material (glTF MASK: Streets' torn posters, foliage atlases) merges
 * with its clip in its row: until 2026-11-30 it kept its own material, and that per-material draw
 * lost the torn posters' color live (Streets, mat_df7b57de) where the merged draw had kept it.
 */
function collect(meshes: readonly THREE.Mesh[]): { rows: Row[]; members: Member[] } {
  const rows: Row[] = []
  const bySignature = new Map<string, number>()
  const members: Member[] = []
  for (const mesh of meshes) {
    const classic = mesh.material
    if (Array.isArray(classic) || !(classic instanceof THREE.MeshStandardMaterial)) continue
    const composition = layeredComposition(classic)
    if (!composition || classic.transparent || !mesh.geometry.index) continue
    // A terrain (texture bombing, the height blend between layers) keeps its own small program:
    // drawn through the merged one's dynamic array reads, it compiled for 91 s and lost the WebGL
    // context on Live Fire (2026-12-01, BuildFormat 100).
    if (ownProgram(composition.info)) continue
    const clip = clipOf(classic, composition)
    if (clip === null) continue
    const e = classic.emissive
    const glow: [number, number, number] = [e.r * classic.emissiveIntensity, e.g * classic.emissiveIntensity, e.b * classic.emissiveIntensity]
    // Keyed by the level probe too: one merged material then serves every probe (its slot is in
    // the row), and the layered batch stops splitting surfaces by probe (2026-11-29: Streets'
    // structure drew 144 surfaces over 142 materials, all level probes, on shared buffers).
    const probeSlot = meshReflectionProbe(mesh) ?? NEAREST_SLOT
    const meterGlow = meterGlowOf(classic)
    const signature = `${glow.join(',')}|m${meterGlow}|${JSON.stringify(composition.info)}|p${probeSlot}|${clip ? `c${clip.seuil}:${clip.masque}` : ''}`
    let row = bySignature.get(signature)
    if (row === undefined) {
      row = rows.length
      bySignature.set(signature, row)
      rows.push({ composition, slots: slotsOf(composition), glow, probeSlot, clip, meterGlow })
    }
    members.push({ mesh, classic, row })
  }
  return { rows, members }
}

/**
 * textureFacts: the decoded image's size and the settings that bucket it, null with no readable
 * image. A compressed (KTX2) map has no decoded image: its size is its first level's, and it only
 * shares an array with maps of the same compressed format (in `format`) and level count (they are
 * copied as they are); one whose levels were already released is not readable.
 */
export function textureFacts(t: THREE.Texture): TextureFacts | null {
  const image = t.image as { width?: number; height?: number } | undefined
  if (!image?.width || !image.height) return null
  const compressed = (t as THREE.CompressedTexture).isCompressedTexture === true
  const levels = t.mipmaps?.length ?? 0
  if (compressed && levels === 0) return null
  const settings = [
    t.colorSpace, t.wrapS, t.wrapT, t.magFilter, t.minFilter, t.anisotropy, t.generateMipmaps, t.flipY, t.premultiplyAlpha,
    t.unpackAlignment, t.format, t.type, compressed ? `compressed${levels}` : 'decoded',
  ].join('|')
  return { width: image.width, height: image.height, settings }
}

/** extendAttribute: `attribute` followed by copies of the `sources` vertices. */
function extendAttribute(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, sources: Uint32Array): THREE.BufferAttribute {
  const { count, itemSize } = attribute
  const Ctor = (attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.array : attribute.array).constructor as new (n: number) => THREE.TypedArray
  const out = new THREE.BufferAttribute(new Ctor((count + sources.length) * itemSize), itemSize, attribute.normalized)
  // A flat attribute is copied as one block; an interleaved one, vertex by vertex.
  const first = attribute instanceof THREE.BufferAttribute ? count : 0
  if (first > 0) out.array.set((attribute as THREE.BufferAttribute).array)
  for (let v = first; v < count + sources.length; v++) {
    const from = v < count ? v : sources[v - count]
    for (let c = 0; c < itemSize; c++) out.setComponent(v, c, attribute.getComponent(from, c))
  }
  return out
}

/**
 * applyVertexRows sets `cRow` on the merged surfaces, per shared vertex buffer. A buffer that
 * receives copies is replaced, for every surface that reads it (`all`), by its extended
 * version: the original indices stay valid. Returns the number of vertices copied.
 */
function applyVertexRows(members: readonly Member[], rowOf: readonly number[], all: readonly THREE.Mesh[]): number {
  const byBuffer = new Map<THREE.BufferAttribute | THREE.InterleavedBufferAttribute, Member[]>()
  for (const m of members) {
    const position = m.mesh.geometry.getAttribute('position')
    const list = byBuffer.get(position) ?? []
    list.push(m)
    byBuffer.set(position, list)
  }
  let duplicated = 0
  for (const [position, list] of byBuffer) {
    const split = assignVertexRows(position.count, list.map((m) => ({ index: (m.mesh.geometry.index as THREE.BufferAttribute).array, row: rowOf[m.row] })))
    duplicated += split.duplicated
    if (split.duplicated > 0) {
      const extended = new Map<unknown, THREE.BufferAttribute>()
      for (const mesh of all) {
        const g = mesh.geometry
        if (g.getAttribute('position') !== position) continue
        for (const [name, a] of Object.entries(g.attributes)) {
          if (!extended.has(a)) extended.set(a, extendAttribute(a, split.sources))
          g.setAttribute(name, extended.get(a) as THREE.BufferAttribute)
        }
      }
    }
    const rows = new THREE.BufferAttribute(split.rows, 1)
    list.forEach((m, i) => {
      const index = split.indices[i]
      if (index) m.mesh.geometry.setIndex(new THREE.BufferAttribute(index, 1))
      m.mesh.geometry.setAttribute('cRow', rows)
    })
  }
  return duplicated
}

/** featuresOf: the rare layer features a composition's row draws with (layeredArrays3d's RowFeature). */
export function featuresOf(c: LayeredComposition): RowFeature[] {
  const has: Record<RowFeature, boolean> = { forge: c.info.etirementObjet === true, wet: c.info.mouille !== undefined, crossControl: c.layers[0]?.controleUV2 !== undefined }
  return ROW_FEATURES.filter((f) => has[f])
}

/**
 * assignMaterials sets on each surface the merged material for its drawn face and its
 * coordinate sets. A composition with no mask takes its neighbors' mask set (same buffer, same
 * layer set) when its geometry carries it.
 */
function assignMaterials(members: readonly Member[], rows: readonly Row[], atlas: LayeredAtlas): THREE.MeshStandardMaterial[] {
  const fold = new Map<unknown, Map<number, number>>()
  const setsOf = (m: Member) => {
    const info = rows[m.row].composition.info
    return { layer: info.jeuCouches, mask: usesMaskSet(info) ? info.jeuMasque : null }
  }
  for (const m of members) {
    const position = m.mesh.geometry.getAttribute('position')
    if (fold.has(position)) continue
    fold.set(position, foldMaskSets(members.filter((o) => o.mesh.geometry.getAttribute('position') === position).map(setsOf)))
  }
  const materials = new Map<string, THREE.MeshStandardMaterial>()
  /** The materials' order of appearance without their features: one with features sorts beside the one without (MERGED_ORDER). */
  const orders = new Map<string, number>()
  // The rows with a rare feature draw with one program that carries every feature they use between
  // them, all the others with one that carries none (RowFeature).
  const rare = new Set(members.flatMap((m) => featuresOf(rows[m.row].composition)))
  const shared = ROW_FEATURES.filter((f) => rare.has(f))
  let depth: THREE.MeshDepthMaterial | undefined
  for (const m of members) {
    const g = m.mesh.geometry
    const { layer } = setsOf(m)
    let { mask } = setsOf(m)
    const folded = mask === null ? fold.get(g.getAttribute('position'))?.get(layer) : undefined
    const macro = folded === undefined ? undefined : g.getAttribute(UV_NAMES[folded] ?? '')
    if (folded !== undefined && macro) {
      g.setAttribute('cMacro', macro)
      mask = folded
    }
    // A cut row draws with a cut material of its own (alpha-tested, `mergedMaterial`'s `cut`), so
    // the uncut surfaces keep a program without a discard; its shadow cuts the same holes. The
    // classic's shading too (placeMaterial's smooth twin on a geometry with normals): a smooth
    // merged material is never shared with a surface whose geometry carries no normals.
    const cut = rows[m.row].clip !== undefined
    const faceted = m.classic.flatShading ? 'f' : 's'
    const features = featuresOf(rows[m.row].composition).length > 0 ? shared : []
    const plain = `${m.classic.side}|${layer}|${mask ?? '-'}|${faceted}|${cut ? 'cut' : ''}`
    const key = `${plain}|${features.join('.')}`
    if (!orders.has(plain)) orders.set(plain, orders.size)
    let material = materials.get(key)
    if (!material) {
      materials.set(key, (material = mergedMaterial(m.classic, atlas, cut, features)))
      material.userData[MERGED_ORDER] = orders.get(plain)! + (features.length > 0 ? 0.5 : 0)
    }
    m.mesh.material = material
    // In place of the classic material's (`layeredCutDepth`), whose maps the arrays now hold.
    if (cut) m.mesh.customDepthMaterial = (depth ??= mergedCutDepth(atlas))
  }
  if (depth) {
    // Released with the first cut merged material.
    const owner = [...materials.values()].find((x) => x.alphaTest > 0)
    owner?.addEventListener('dispose', () => depth?.dispose())
  }
  return [...materials.values()]
}

declare global {
  interface Window {
    /** The merged layered rows (`cRow`): each row's source materials and its layers' kinds and maps, names only (`theater.mjs pick`). */
    __it3dLayerRows?: LayerRowSource[]
  }
}

/** One merged row's sources: the glTF material names (`mat_<id>`) and per layer its kind, map name and uv transform. */
export interface LayerRowSource {
  materials: string[]
  layers: string[]
}

/** layerRowTable: per packed row (the `cRow` value), the names of what it came from. Names and numbers only. */
export function layerRowTable(merged: readonly { classic: THREE.Material; row: number }[], rowOf: readonly number[], rows: readonly { composition: LayeredComposition }[], count: number): LayerRowSource[] {
  const table: LayerRowSource[] = Array.from({ length: count }, () => ({ materials: [], layers: [] }))
  const seen = new Set<number>()
  for (const m of merged) {
    const i = rowOf[m.row]
    if (i < 0 || i >= count) continue
    const name = m.classic.name || m.classic.uuid
    if (!table[i].materials.includes(name) && table[i].materials.length < 8) table[i].materials.push(name)
    if (seen.has(i)) continue
    seen.add(i)
    const c = rows[m.row].composition
    table[i].layers = c.layers.map((l, k) => {
      return `${l.sorte} ${c.maps[k]?.name || '(unnamed)'} scale ${l.echelle?.join(',') ?? '1,1'} offset ${l.decalage?.join(',') ?? '0,0'} uv set ${l.jeu ?? c.info.jeuCouches}`
    })
  }
  return table
}

/** texturesOf: the textures a material holds (fields and the layers' maps). */
function texturesOf(m: THREE.Material): THREE.Texture[] {
  const layers = (m.userData.textures ?? []) as THREE.Texture[]
  return [...Object.values(m), ...layers].filter((v): v is THREE.Texture => v instanceof THREE.Texture)
}

/**
 * retire releases the layered materials no surface draws anymore (they leave `owned`) and
 * their maps that no material in `owned` holds anymore. Nothing has been sent to the GPU yet.
 * A released map carries `IMAGE_LIBEREE`: the array's upload (the last reader of its image)
 * closes the image, not here, since the first render still reads it.
 */
function retire(replaced: ReadonlySet<THREE.Material>, owned: THREE.Material[], all: readonly THREE.Mesh[]): number {
  const still = new Set(all.flatMap((m) => [m.material].flat()))
  const gone = [...replaced].filter((m) => !still.has(m))
  const goneSet = new Set<THREE.Material>(gone)
  // A map stays while any material still drawn holds it, owned or not: a plant's plain material
  // shares the merged surfaces' maps (Aquarius, 2026-12-05).
  const kept = new Set([...owned.filter((m) => !goneSet.has(m)), ...still].flatMap(texturesOf))
  for (const t of new Set(gone.flatMap(texturesOf))) if (!kept.has(t)) {
    t.userData[IMAGE_LIBEREE] = true
    t.dispose()
  }
  for (const m of gone) m.dispose()
  const remaining = owned.filter((m) => !goneSet.has(m))
  owned.splice(0, owned.length, ...remaining)
  return gone.length
}

/**
 * convertLayered moves `drawn` surfaces with an opaque layered material to merged materials
 * (see header). `all`: every surface of the model (they share vertex buffers with the merged
 * ones). Updates `owned` (replaced materials removed, merged ones added). Returns null if
 * nothing could be merged.
 */
export function convertLayered(drawn: readonly THREE.Mesh[], all: readonly THREE.Mesh[], owned: THREE.Material[], limits: ArrayLimits = WEBGL2_LIMITS): LayeredMerge | null {
  return convertOnce(drawn, all, owned, limits, true)
}

/** The merges `convertLayeredRest` makes at most: each is one more program or so to compile at the load. */
export const MAX_REST_MERGES = 6

/**
 * convertLayeredRest merges what the merges before it left apart for want of texture units, in as
 * few more merges as their maps allow (`ArrayLimits.pick`). A map at High has more map sizes than one
 * merge reads (Live Fire: 19 groups for 12 units), and each surface left apart is a draw of its
 * own, front and back, with the per-material shader, which reads neither the coh, the wetness nor the
 * macro control map: 53 surfaces at High against 5 at Standard (2026-12-24). Returns the
 * merges made.
 */
export function convertLayeredRest(drawn: readonly THREE.Mesh[], all: readonly THREE.Mesh[], owned: THREE.Material[], limits: ArrayLimits): LayeredMerge[] {
  const merges: LayeredMerge[] = []
  while (merges.length < MAX_REST_MERGES) {
    const merge = convertOnce(drawn, all, owned, { ...limits, pick: 'fitting' }, false)
    if (!merge) break
    merges.push(merge)
    if (merge.stats.rejected === 0) break
  }
  return merges
}

/** One merge (`convertLayered`); `first`: its row table is the console's (`__it3dLayerRows`). */
function convertOnce(drawn: readonly THREE.Mesh[], all: readonly THREE.Mesh[], owned: THREE.Material[], limits: ArrayLimits, first: boolean): LayeredMerge | null {
  const start = performance.now()
  const { rows, members } = collect(drawn)
  if (rows.length === 0) return null
  const plan = planArrays(rows.map((r) => r.slots), textureFacts, limits)
  if (plan.rejected.length > 0) {
    console.info('3D replay: layered compositions beyond the arrays\' limits, left to the next merge', plan.rejected.length)
  }
  if (plan.accepted.length === 0) return null
  const rowOf: number[] = rows.map(() => -1)
  const data = new Float32Array(plan.accepted.length * ROW_TEXELS * 4)
  const packedSlots: Slot[][] = []
  plan.accepted.forEach((r, i) => {
    rowOf[r] = i
    const slots: Slot[] = rows[r].slots.map((t) => (t ? (plan.slotOf.get(t) ?? null) : null))
    packedSlots.push(slots)
    const hn = rows[r].composition.info.hauteurNiveau
    const xform = [...(hn?.echelle ?? [1, 1]), ...(hn?.decalage ?? [0, 0])] as [number, number, number, number]
    const baseBlue = rows[r].composition.layers[0]?.sorte === 'couleur'
    const coh: CohRow | undefined = hn ? { coh: hn.coh, variante: hn.variante === 'macro' ? 2 : 1, h0s: hn.hauteur ?? 1, ni0: hn.intensiteNormale ?? 1, xform, baseBlue } : undefined
    const c = rows[r].composition
    data.set(packRow(c.layers, slots, rows[r].glow, c.detail, coh, wetRowOf(c.info.mouille), controlUV2RowOf(c.layers[0]?.controleUV2), familyOf(c.info), rows[r].clip, macroControlRowOf(c.info.macroControle), layerUvSelectors(c.info)), i * ROW_TEXELS * 4)
    // The glow texel's spare channel: the surfaces' probe slot (`LAYERED_PROBE_SLOT`).
    data[i * ROW_TEXELS * 4 + GLOW_TEXEL * 4 + 3] = rows[r].probeSlot
    // The coh base texel's spare channel: the surfaces' exposure-meter factor (emitterMeter3d).
    data[i * ROW_TEXELS * 4 + METER_GLOW_TEXEL * 4 + 3] = rows[r].meterGlow
    // The clip texel's spare .z: the layers follow the object's stretch (stretchLayers).
    data[i * ROW_TEXELS * 4 + CLIP_TEXEL * 4 + 2] = c.info.etirementObjet ? 1 : 0
  })
  // Each kind of read chooses only among the arrays its maps live in (fragmentHead's roleSampling).
  const atlas = new LayeredAtlas(plan.arrays, data, plan.accepted.length, roleArrays(packedSlots))
  const merged = members.filter((m) => rowOf[m.row] >= 0)
  if (first && typeof window !== 'undefined') window.__it3dLayerRows = layerRowTable(merged, rowOf, rows, plan.accepted.length)
  const duplicated = applyVertexRows(merged, rowOf, all)
  const materials = assignMaterials(merged, rows, atlas)
  const replaced = retire(new Set(merged.map((m) => m.classic)), owned, all)
  owned.push(...materials)
  const stats: MergeStats = {
    materialsBefore: replaced,
    materialsAfter: materials.length,
    meshes: merged.length,
    rows: plan.accepted.length,
    rejected: plan.rejected.length,
    arrays: plan.arrays.map((a) => `${a.width}x${a.height}x${a.members.length}`),
    duplicated,
    ms: performance.now() - start,
  }
  return { atlas, materials, stats }
}
