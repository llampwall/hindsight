// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * layeredPlan3d.ts — THE PLAN FOR MERGING THE MAP'S LAYERED MATERIALS (pure logic).
 *
 * The merge (`layeredMerge3d`) packs layered materials' maps into a handful of texture arrays,
 * their constants into a parameter texture (one row per composition), and each vertex's row into
 * an attribute. This module decides, without three.js or the GPU:
 * - which map goes into which array (same size, same sampling settings), within the limits any
 *   WebGL 2 context guarantees; a composition that doesn't fit stays separate;
 * - what a composition's row contains (`packRow`);
 * - which vertices to duplicate: a vertex has only one row, the one two compositions share is
 *   copied for the second (`assignVertexRows`);
 * - a merged mesh's index (`concatIndices`) and the UV set to use for a composition's mask when
 *   it has none (`foldMaskSets`).
 */
import { DETAIL_LAYER, HEIGHT_FAMILY_OTHER, LAYER_ROWS, MAX_LAYERS, PACKED_LAYERS, packLayers, type Channels, type LayerInfo } from './layeredMaterial'

/**
 * A composition's map slots: color 0..4, normal 0..4, control 0..4 (the template layers 0..3, the
 * detail block at DETAIL_LAYER), mask.
 */
export const MASK_SLOT = 3 * PACKED_LAYERS
/** The base layer's own coh texture (`hauteurNiveau.texture`), when the material binds one. */
export const COH_SLOT = MASK_SLOT + 1
/** The wetness layer's mask and puddle normal (`mouille`, wetness3d). */
export const WET_MASK_SLOT = COH_SLOT + 1
export const WET_NORMAL_SLOT = WET_MASK_SLOT + 1
/** The base layer's second control map (`couches[0].controleUV2`), on the mask's coordinates. */
export const CTL_UV2_SLOT = WET_NORMAL_SLOT + 1
/** The macro control map (`macroControle`), on mesh UV0, read as a control map. */
export const MACRO_CTL_SLOT = CTL_UV2_SLOT + 1
/** The wetness's own height map (`mouille.rohg`), on the layers' coordinates, read as a wetness mask. */
export const WET_HEIGHT_SLOT = MACRO_CTL_SLOT + 1
export const SLOT_COUNT = WET_HEIGHT_SLOT + 1
export const colorSlot = (k: number) => k
export const normalSlot = (k: number) => PACKED_LAYERS + k
export const controlSlot = (k: number) => 2 * PACKED_LAYERS + k

/**
 * What a slot's map is read as in the merged shader: each kind has its own sampling function
 * (layeredArrays3d's fragmentHead), whose array choice covers only the arrays that hold maps of
 * that kind. The base layer's second control map is read as a control map.
 */
export type SampleRole = 'color' | 'normal' | 'control' | 'mask' | 'coh' | 'wetMask' | 'wetNormal'
export const SAMPLE_ROLES: readonly SampleRole[] = ['color', 'normal', 'control', 'mask', 'coh', 'wetMask', 'wetNormal']
export function roleOfSlot(slot: number): SampleRole {
  if (slot < PACKED_LAYERS) return 'color'
  if (slot < 2 * PACKED_LAYERS) return 'normal'
  if (slot < 3 * PACKED_LAYERS || slot === CTL_UV2_SLOT || slot === MACRO_CTL_SLOT) return 'control'
  if (slot === MASK_SLOT) return 'mask'
  if (slot === COH_SLOT) return 'coh'
  return slot === WET_MASK_SLOT || slot === WET_HEIGHT_SLOT ? 'wetMask' : 'wetNormal'
}

/** The arrays each role reads, sorted; a role absent from the map reads every array. */
export type RoleArrays = Partial<Record<SampleRole, readonly number[]>>

/** roleArrays: for each role, the arrays that `rows`' slots of that role fall in. */
export function roleArrays(rows: readonly (readonly Slot[])[]): RoleArrays {
  const sets = new Map<SampleRole, Set<number>>(SAMPLE_ROLES.map((r) => [r, new Set<number>()]))
  for (const slots of rows) slots.forEach((s, i) => { if (s) sets.get(roleOfSlot(i))?.add(s[0]) })
  return Object.fromEntries([...sets].map(([r, s]) => [r, [...s].sort((a, b) => a - b)]))
}

/**
 * A composition's row in the parameter texture, in RGBA texels:
 * - 0 .. HEAD_TEXEL-1: the layers' constants and the detail block's, packed like `uLayer` (cf.
 *   `packLayers`);
 * - HEAD_TEXEL: layer count, has a mask, mask slot (array, layer);
 * - KEEP_ROUGH_TEXEL, KEEP_METAL_TEXEL: the roughness / metal switches of the template layers 0
 *   to 3 in the texel's four components (1: the layer keeps the one below), packed by `packLayers`;
 * - GLOW_TEXEL: self-light (linear RGB, strength included), 0;
 * - COH_TEXEL: the coh height sample (curvature, occlusion, height) and its variant (0 none,
 *   1 "coh", 2 "macro"): the base layer's height comes from a constant, the game's level blend
 *   (levelHeight3d);
 * - COH_BASE_TEXEL: the base height scale (`hauteurNiveau.hauteur`), the base normal intensity
 *   (`intensiteNormale`), 1 for a rohm base, and (METER_GLOW_TEXEL.w, written by the merge) the
 *   self-light's exposure-meter factor (emitterMeter3d);
 * - SLOT_TEXEL + 2k: layer k's color and normal slots; SLOT_TEXEL + 2k + 1: its control slot,
 *   0, 0 (k = DETAIL_LAYER: the detail block's), except k = 0, whose .zw is the coh texture's
 *   slot (COH_SLOT);
 * - COH_XFORM_TEXEL: the coh texture's transform (scale.xy, offset.xy);
 * - WET_TEXEL: the wetness layer's height offset, previous height influence, height blend
 *   contrast, and 1 when the row has one (0: dry, nothing else of it read);
 * - WET_PUDDLE_TEXEL: puddle offset, puddle blend contrast, puddle normal intensity, its uv scale;
 * - WET_SLOT_TEXEL: the mask's slot (xy), the puddle normal's (zw);
 * - WET_MXFORM_TEXEL, WET_NXFORM_TEXEL: the mask's and the puddle normal's transforms;
 * - WET_TINT_TEXEL: the color tint (rgb), 0; WET_PAN_TEXEL: the ripples' panning (u/s), 0, 0;
 * - CTL_UV2_TEXEL: the base layer's second control map's slot (xy), layer1_height_offset, and
 *   1 when the row has one (2: its gradient index is cross-faded too; 0: nothing else of it read);
 * - CTL_UV2_XFORM_TEXEL: that map's transform (scale.xy, offset.xy);
 * - CLIP_TEXEL: the cutout's threshold (0: no cut; a cut layered material's alphaTest, himap's
 *   `extras.decoupe`), 1 when it reads the style mask's alpha (`decoupeMasque`) rather than the
 *   first layer's color map's, 0, 0.
 * - MACRO_CTL_TEXEL: the macro control map's slot (xy), 0, and 1 when the row has one (0: nothing
 *   else of it read); MACRO_CTL_XFORM_TEXEL its transform (scale.xy, offset.xy); MACRO_CTL_K_TEXEL
 *   the roughness, occlusion and metal intensities, 0.
 * - WET_HEIGHT_TEXEL: the wetness's own height map's slot (xy), wetness_heightScale, and 1 when
 *   the row draws it (0: the neutral height 0.5); WET_HXFORM_TEXEL its transform.
 * A slot's value is (array, layer); a missing map has array -1. A color, control or second
 * control map whose image is the game's raw channels adds CHANNEL_STRIDE x its Channels to the
 * array.
 */
export const HEAD_TEXEL = PACKED_LAYERS * LAYER_ROWS
export const KEEP_ROUGH_TEXEL = HEAD_TEXEL + 1
export const KEEP_METAL_TEXEL = KEEP_ROUGH_TEXEL + 1
export const GLOW_TEXEL = KEEP_METAL_TEXEL + 1
export const COH_TEXEL = GLOW_TEXEL + 1
export const COH_BASE_TEXEL = GLOW_TEXEL + 2
/** The texel whose spare channel (.w) holds the row's exposure-meter factor (layeredMerge3d). */
export const METER_GLOW_TEXEL = COH_BASE_TEXEL
export const SLOT_TEXEL = COH_BASE_TEXEL + 1
export const COH_XFORM_TEXEL = SLOT_TEXEL + 2 * PACKED_LAYERS
export const WET_TEXEL = COH_XFORM_TEXEL + 1
export const WET_PUDDLE_TEXEL = WET_TEXEL + 1
export const WET_SLOT_TEXEL = WET_PUDDLE_TEXEL + 1
export const WET_MXFORM_TEXEL = WET_SLOT_TEXEL + 1
export const WET_NXFORM_TEXEL = WET_MXFORM_TEXEL + 1
export const WET_TINT_TEXEL = WET_NXFORM_TEXEL + 1
export const WET_PAN_TEXEL = WET_TINT_TEXEL + 1
export const CTL_UV2_TEXEL = WET_PAN_TEXEL + 1
export const CTL_UV2_XFORM_TEXEL = CTL_UV2_TEXEL + 1
export const CLIP_TEXEL = CTL_UV2_XFORM_TEXEL + 1
export const MACRO_CTL_TEXEL = CLIP_TEXEL + 1
export const MACRO_CTL_XFORM_TEXEL = MACRO_CTL_TEXEL + 1
export const MACRO_CTL_K_TEXEL = MACRO_CTL_XFORM_TEXEL + 1
export const WET_HEIGHT_TEXEL = MACRO_CTL_K_TEXEL + 1
export const WET_HXFORM_TEXEL = WET_HEIGHT_TEXEL + 1
export const ROW_TEXELS = WET_HXFORM_TEXEL + 1
const ABSENT = -1

export interface ArrayLimits {
  /** Layers per array. */
  maxLayers: number
  /** Arrays per material (texture units left for arrays). */
  maxArrays: number
  /** Rows of the parameter texture (its height). */
  maxRows: number
  /**
   * Which arrays a plan over `maxArrays` keeps: the most used ones (default), or those of the
   * compositions that fit together (`fittingRows`), for what an earlier merge left apart: its maps
   * are of rare sizes, which no count of uses would pick.
   */
  pick?: 'mostUsed' | 'fitting'
}

/**
 * The guaranteed minimums of any WebGL 2 context: 256 layers per array, 16 texture units per
 * fragment shader (minus the reflection, the sun's shadow, baked light, and the parameter
 * texture), 2048 texels per side. A plan that respects them holds on any machine, with no need
 * to query the context.
 */
export const WEBGL2_LIMITS: ArrayLimits = { maxLayers: 256, maxArrays: 16 - 4, maxRows: 2048 }
/**
 * The limits of a model whose merged surfaces are drawn as batches (layerBatch3d, the variant layer):
 * a batched draw reads its instance matrices and draw ids from two more textures, so two arrays fewer.
 */
export const BATCHED_LIMITS: ArrayLimits = { ...WEBGL2_LIMITS, maxArrays: WEBGL2_LIMITS.maxArrays - 2 }

/** What files a map under: its size, and its settings (color space, filters, wrap...). */
export interface TextureFacts {
  width: number
  height: number
  settings: string
}

export interface PlannedArray<T> {
  width: number
  height: number
  settings: string
  /** The array's maps, in the order of its layers. */
  members: T[]
}

export interface LayeredPlan<T> {
  arrays: PlannedArray<T>[]
  /** The (array, layer) slot of each accepted map. */
  slotOf: Map<T, readonly [number, number]>
  /** The ranks (in the input) of accepted compositions: texture row i is `accepted[i]`. */
  accepted: number[]
  /** The ranks of compositions left on their own material. */
  rejected: number[]
}

type Slots<T> = readonly (T | null)[]

function groupArrays<T>(rows: readonly Slots<T>[], kept: readonly number[], facts: (t: T) => TextureFacts, maxLayers: number): PlannedArray<T>[] {
  const groups = new Map<string, PlannedArray<T>>()
  const seen = new Set<T>()
  for (const i of kept) {
    for (const t of rows[i]) {
      if (t === null || seen.has(t)) continue
      seen.add(t)
      const f = facts(t)
      const key = `${f.width}x${f.height}|${f.settings}`
      let g = groups.get(key)
      if (!g) groups.set(key, (g = { width: f.width, height: f.height, settings: f.settings, members: [] }))
      g.members.push(t)
    }
  }
  const out: PlannedArray<T>[] = []
  for (const g of groups.values()) {
    for (let o = 0; o < g.members.length; o += maxLayers) out.push({ ...g, members: g.members.slice(o, o + maxLayers) })
  }
  return out
}

/** usedArrays: the most-used arrays (by composition count) that fit within `max`, their maps. */
function usedArrays<T>(arrays: readonly PlannedArray<T>[], rows: readonly Slots<T>[], kept: readonly number[], max: number): Set<T> {
  const arrayOf = new Map<T, number>()
  arrays.forEach((a, i) => a.members.forEach((t) => arrayOf.set(t, i)))
  const usage = arrays.map(() => 0)
  for (const i of kept) {
    for (const a of new Set(rows[i].filter((t): t is T => t !== null).map((t) => arrayOf.get(t) as number))) usage[a]++
  }
  const ranked = arrays.map((_, i) => i).sort((a, b) => usage[b] - usage[a] || a - b)
  return new Set(ranked.slice(0, max).flatMap((i) => arrays[i].members))
}

/**
 * fittingRows: the compositions one set of at most `max` arrays holds, chosen to be many: the one
 * that reads the most arrays first, then each time the one that adds the fewest (the one reading the
 * most among equals). A composition that reads more than `max` alone is never chosen.
 */
function fittingRows<T>(arrays: readonly PlannedArray<T>[], rows: readonly Slots<T>[], kept: readonly number[], max: number): number[] {
  const arrayOf = new Map<T, number>()
  arrays.forEach((a, i) => a.members.forEach((t) => arrayOf.set(t, i)))
  const reads = new Map(kept.map((i) => [i, new Set(rows[i].filter((t): t is T => t !== null).map((t) => arrayOf.get(t) as number))]))
  const held = new Set<number>()
  const chosen: number[] = []
  for (;;) {
    let best: number | null = null
    let bestAdds = Infinity
    for (const [i, needs] of reads) {
      const adds = chosen.length === 0 ? -needs.size : [...needs].filter((a) => !held.has(a)).length
      if (chosen.length === 0 ? needs.size > max : held.size + adds > max) continue
      if (best === null || adds < bestAdds || (adds === bestAdds && needs.size > (reads.get(best) as Set<number>).size)) {
        best = i
        bestAdds = adds
      }
    }
    if (best === null) return chosen.sort((a, b) => a - b)
    for (const a of reads.get(best) as Set<number>) held.add(a)
    reads.delete(best)
    chosen.push(best)
  }
}

/**
 * planArrays packs the maps of compositions `rows` (SLOT_COUNT slots each, null for a missing
 * map) into arrays. A composition is rejected if one of its maps is unreadable (`facts` returns
 * null), if its array no longer fits within `maxArrays` (the least-used arrays are dropped), or
 * past `maxRows` compositions.
 */
export function planArrays<T>(rows: readonly Slots<T>[], facts: (t: T) => TextureFacts | null, limits: ArrayLimits): LayeredPlan<T> {
  const known = new Map<T, TextureFacts | null>()
  const factsOf = (t: T) => {
    if (!known.has(t)) known.set(t, facts(t))
    return known.get(t) ?? null
  }
  const readable = (t: T) => factsOf(t) as TextureFacts
  let kept = rows.map((_, i) => i).filter((i) => rows[i].every((t) => t === null || factsOf(t) !== null))
  let arrays = groupArrays(rows, kept, readable, limits.maxLayers)
  // One pass is enough: arrays recomposed on the kept maps are never more numerous.
  if (arrays.length > limits.maxArrays && limits.pick === 'fitting') {
    kept = fittingRows(arrays, rows, kept, limits.maxArrays)
  } else if (arrays.length > limits.maxArrays) {
    const allowed = usedArrays(arrays, rows, kept, limits.maxArrays)
    kept = kept.filter((i) => rows[i].every((t) => t === null || allowed.has(t)))
  }
  kept = kept.slice(0, limits.maxRows)
  arrays = groupArrays(rows, kept, readable, limits.maxLayers)
  const slotOf = new Map<T, readonly [number, number]>()
  arrays.forEach((a, i) => a.members.forEach((t, layer) => slotOf.set(t, [i, layer])))
  const accepted = new Set(kept)
  return { arrays, slotOf, accepted: kept, rejected: rows.map((_, i) => i).filter((i) => !accepted.has(i)) }
}

export type Slot = readonly [number, number] | null

/** The base layer's coh height constants (`layeredMaterial`'s `hauteurNiveau`), packed in a row. */
export interface CohRow {
  /** The coh sample: [curvature, occlusion, height], a per-material constant. */
  coh: [number, number, number]
  /** The variant: 1 "coh" (program 7ac74a0a), 2 "macro" (program f0399499). */
  variante: 1 | 2
  /** The base height scale (`hauteurNiveau.hauteur`). */
  h0s: number
  /** The base normal intensity (`hauteurNiveau.intensiteNormale`). */
  ni0: number
  /** The coh texture's transform (`hauteurNiveau.echelle`, `decalage`): [sx, sy, ox, oy]. */
  xform?: readonly [number, number, number, number]
  /**
   * The base layer's height is its packed rohm map's raw blue (the export's `.a`), not a control
   * map's raw alpha: a `couleur` base (layer1_rohm_map, shader b43894aa's DXIL, infinite-library
   * aquarius-floor-macro.md). Packed in COH_BASE_TEXEL.z.
   */
  baseBlue?: boolean
}

/** The wetness layer's constants (`layeredMaterial`'s `mouille`), packed in a row. */
export interface WetRow {
  decalage: number
  precedente: number
  contraste: number
  flaqueDecalage: number
  flaqueContraste: number
  intensiteNormale: number
  normaleUV: number
  maskXform: readonly [number, number, number, number]
  normalXform: readonly [number, number, number, number]
  teinte: readonly [number, number, number]
  defilement: readonly [number, number]
  /** wetness_heightScale (0: the neutral height) and its map's transform. */
  echelleHauteur: number
  heightXform: readonly [number, number, number, number]
}

/** The base layer's second control map's constants (`LayerInfo.controleUV2`), packed in a row. */
export interface ControlUV2Row {
  /** layer1_height_offset. */
  decalageHauteur: number
  /** The map's transform: [sx, sy, ox, oy]. */
  xform: readonly [number, number, number, number]
  /** The base is a gradient indexed by its own control map. */
  indice: boolean
  /** The map's channel order (Channels) when its image is the game's raw channels. */
  canaux?: Channels
}

/** The macro control map's constants (`LayeredInfo.macroControle`), packed in a row. */
export interface MacroControlRow {
  /** The map's transform: [sx, sy, ox, oy]. */
  xform: readonly [number, number, number, number]
  /** Roughness, occlusion and metal intensities. */
  k: readonly [number, number, number]
  /** The map's channel order (Channels) when its image is the game's raw channels. */
  canaux?: Channels
}

/** A cut composition's row constants (CLIP_TEXEL). */
export interface ClipRow {
  /** The threshold under which a fragment is discarded (the material's alphaTest). */
  seuil: number
  /** The cut reads the style mask's alpha (`decoupeMasque`), not the first layer's color map's. */
  masque: boolean
}

const pair = (s: Slot | undefined) => (s ? [s[0], s[1]] : [ABSENT, 0])

/**
 * The array value of a slot read in a raw image's channel order: array + CHANNEL_STRIDE x Channels
 * (the merged shader's `fromArray` splits them). A plan has at most WEBGL2_LIMITS.maxArrays arrays.
 */
export const CHANNEL_STRIDE = 16

const pairIn = (s: Slot | undefined, channels: Channels | undefined) => (s ? [s[0] + CHANNEL_STRIDE * (channels ?? 0), s[1]] : [ABSENT, 0])

/**
 * packRow: a composition's row (ROW_TEXELS RGBA texels, cf. HEAD_TEXEL). Its layer constants are
 * what `packLayers` would give `uLayer` for the same material; `slots` carries each map's slot
 * (SLOT_COUNT, null if missing); `glow` is the self-light; `detail` the detail block, packed only
 * when its color map has a slot; `coh` the base layer's coh height constants (COH_TEXEL and
 * COH_BASE_TEXEL), zero with no coh source; `wet` the wetness layer; `controlUV2` the base layer's
 * second control map; `family` the height blend's family (layeredMaterial's heightFamily of the
 * material's `traitement`), on layer 0's row 12.z like packLayers; `clip` the cutout (CLIP_TEXEL);
 * `macroControl` the macro control map (MACRO_CTL_TEXEL); `uvSets` each layer's coordinate source
 * (layeredMaterial's layerUvSelectors, row 12.w bits 8-9).
 */
export function packRow(
  layers: readonly LayerInfo[],
  slots: readonly Slot[],
  glow: readonly [number, number, number],
  detail?: LayerInfo,
  coh?: CohRow,
  wet?: WetRow,
  controlUV2?: ControlUV2Row,
  family = HEIGHT_FAMILY_OTHER,
  clip?: ClipRow,
  macroControl?: MacroControlRow,
  uvSets: readonly number[] = [],
): Float32Array {
  const out = new Float32Array(ROW_TEXELS * 4)
  const read = layers.slice(0, MAX_LAYERS)
  const ks = read.map((_, k) => k)
  const d = DETAIL_LAYER
  const drawn = slots[colorSlot(d)] ? detail : undefined
  const packed = packLayers(read, ks.map((k) => !!slots[normalSlot(k)]), ks.map((k) => !!slots[controlSlot(k)]), drawn, !!slots[normalSlot(d)], !!slots[controlSlot(d)], family, [], uvSets)
  out.set(packed.uLayer)
  const mask = slots[MASK_SLOT]
  out.set([read.length, mask ? 1 : 0, ...pair(mask)], HEAD_TEXEL * 4)
  out.set([packed.keepRough[0], packed.keepRough[1], packed.keepRough[2], packed.keepRough[3]], KEEP_ROUGH_TEXEL * 4)
  out.set([packed.keepMetal[0], packed.keepMetal[1], packed.keepMetal[2], packed.keepMetal[3]], KEEP_METAL_TEXEL * 4)
  out.set([...glow, 0], GLOW_TEXEL * 4)
  const [cr, cg, cb] = coh?.coh ?? [0, 0, 0]
  out.set([cr, cg, cb, coh?.variante ?? 0], COH_TEXEL * 4)
  out.set([coh?.h0s ?? 0, coh?.ni0 ?? 0, coh?.baseBlue ? 1 : 0, 0], COH_BASE_TEXEL * 4)
  for (let k = 0; k < PACKED_LAYERS; k++) {
    const l = k === d ? drawn : read[k]
    out.set([...pairIn(slots[colorSlot(k)], l?.canauxTexture), ...pair(slots[normalSlot(k)])], (SLOT_TEXEL + 2 * k) * 4)
    out.set([...pairIn(slots[controlSlot(k)], l?.canauxControle), ...(k === 0 ? pair(slots[COH_SLOT]) : [0, 0])], (SLOT_TEXEL + 2 * k + 1) * 4)
  }
  out.set(coh?.xform ?? [1, 1, 0, 0], COH_XFORM_TEXEL * 4)
  // The wetness layer: drawn only with its mask's slot (a row whose mask did not fit stays dry).
  const wetMask = slots[WET_MASK_SLOT]
  if (wet && wetMask) {
    out.set([wet.decalage, wet.precedente, wet.contraste, 1], WET_TEXEL * 4)
    out.set([wet.flaqueDecalage, wet.flaqueContraste, wet.intensiteNormale, wet.normaleUV], WET_PUDDLE_TEXEL * 4)
    out.set([...pair(wetMask), ...pair(slots[WET_NORMAL_SLOT])], WET_SLOT_TEXEL * 4)
    out.set(wet.maskXform, WET_MXFORM_TEXEL * 4)
    out.set(wet.normalXform, WET_NXFORM_TEXEL * 4)
    out.set([...wet.teinte, 0], WET_TINT_TEXEL * 4)
    out.set([...wet.defilement, 0, 0], WET_PAN_TEXEL * 4)
    // The water's own height: drawn only with its map's slot and a nonzero scale.
    const wetHeight = slots[WET_HEIGHT_SLOT]
    if (wetHeight && wet.echelleHauteur !== 0) {
      out.set([...pair(wetHeight), wet.echelleHauteur, 1], WET_HEIGHT_TEXEL * 4)
      out.set(wet.heightXform, WET_HXFORM_TEXEL * 4)
    }
  }
  // The base layer's second control map: drawn only with its slot beside the base layer's own
  // control slot (it cross-fades that one).
  const ctl2 = slots[CTL_UV2_SLOT]
  if (controlUV2 && ctl2 && slots[controlSlot(0)]) {
    out.set([...pairIn(ctl2, controlUV2.canaux), controlUV2.decalageHauteur, controlUV2.indice ? 2 : 1], CTL_UV2_TEXEL * 4)
    out.set(controlUV2.xform, CTL_UV2_XFORM_TEXEL * 4)
  } else {
    out.set([1, 1, 0, 0], CTL_UV2_XFORM_TEXEL * 4)
  }
  if (clip && clip.seuil > 0) out.set([clip.seuil, clip.masque ? 1 : 0, 0, 0], CLIP_TEXEL * 4)
  // The macro control map: drawn only with its slot (a row whose map did not fit keeps the layers').
  const mc = slots[MACRO_CTL_SLOT]
  if (macroControl && mc) {
    out.set([...pairIn(mc, macroControl.canaux), 0, 1], MACRO_CTL_TEXEL * 4)
    out.set(macroControl.xform, MACRO_CTL_XFORM_TEXEL * 4)
    out.set([...macroControl.k, 0], MACRO_CTL_K_TEXEL * 4)
  } else {
    out.set([1, 1, 0, 0], MACRO_CTL_XFORM_TEXEL * 4)
  }
  return out
}

export interface VertexRows {
  /** Each vertex's row (the original `vertexCount`, then the copies). */
  rows: Uint16Array
  /** For each copy, the original vertex it repeats. */
  sources: Uint32Array
  /** Each member's index, null if unchanged (no copy made for it). */
  indices: (Uint32Array | null)[]
  duplicated: number
}

/**
 * assignVertexRows gives a row to every vertex of a buffer shared by `members` (their index and
 * their composition's row). The first member to read a vertex keeps it; a member on another row
 * reads a copy of the vertex, one per (vertex, row), shared by the members on that row.
 */
export function assignVertexRows(vertexCount: number, members: readonly { index: ArrayLike<number>; row: number }[]): VertexRows {
  const owner = new Int32Array(vertexCount).fill(-1)
  const copies = new Map<number, number>()
  const sources: number[] = []
  const copyRows: number[] = []
  const indices = members.map(({ index, row }) => {
    let out: Uint32Array | null = null
    for (let j = 0; j < index.length; j++) {
      const v = index[j]
      if (owner[v] === -1) owner[v] = row
      if (owner[v] === row) continue
      const key = v * 65536 + row
      let copy = copies.get(key)
      if (copy === undefined) {
        copy = vertexCount + sources.length
        copies.set(key, copy)
        sources.push(v)
        copyRows.push(row)
      }
      out ??= Uint32Array.from(index)
      out[j] = copy
    }
    return out
  })
  const rows = new Uint16Array(vertexCount + sources.length)
  for (let v = 0; v < vertexCount; v++) rows[v] = Math.max(owner[v], 0)
  rows.set(copyRows, vertexCount)
  return { rows, sources: Uint32Array.from(sources), indices, duplicated: sources.length }
}

/** concatIndices concatenates the indices of `parts`, in 16 bits if the `vertexCount` vertices fit. */
export function concatIndices(parts: readonly ArrayLike<number>[], vertexCount: number): Uint16Array | Uint32Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = vertexCount <= 65536 ? new Uint16Array(total) : new Uint32Array(total)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

/** A composition's UV sets: the layers' set, the mask's set (null with no mask). */
export interface UvSets {
  layer: number
  mask: number | null
}

/**
 * foldMaskSets: for each layer set, the most frequent mask set among `sets` (the smallest on a
 * tie). A composition with no mask doesn't read its mask set: it can take this one and share its
 * neighbors' merged material.
 */
export function foldMaskSets(sets: readonly UvSets[]): Map<number, number> {
  const counts = new Map<number, Map<number, number>>()
  for (const { layer, mask } of sets) {
    if (mask === null) continue
    const c = counts.get(layer) ?? new Map<number, number>()
    c.set(mask, (c.get(mask) ?? 0) + 1)
    counts.set(layer, c)
  }
  const out = new Map<number, number>()
  for (const [layer, c] of counts) {
    const [best] = [...c].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]
    out.set(layer, best)
  }
  return out
}
