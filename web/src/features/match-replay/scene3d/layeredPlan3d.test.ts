// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { DETAIL_LAYER, HEIGHT_FAMILY_COMPOSITE, HEIGHT_FAMILY_DEFAULT, HEIGHT_FAMILY_OTHER, LAYER_ROWS, PACKED_LAYERS, packLayers, type LayerInfo } from './layeredMaterial'
import {
  CHANNEL_STRIDE, CLIP_TEXEL, COH_BASE_TEXEL, COH_SLOT, COH_XFORM_TEXEL, CTL_UV2_SLOT, CTL_UV2_TEXEL, CTL_UV2_XFORM_TEXEL, GLOW_TEXEL, HEAD_TEXEL, KEEP_METAL_TEXEL, KEEP_ROUGH_TEXEL, MACRO_CTL_K_TEXEL, MACRO_CTL_SLOT, MACRO_CTL_TEXEL, MACRO_CTL_XFORM_TEXEL, MASK_SLOT, ROW_TEXELS, SLOT_COUNT, SLOT_TEXEL, assignVertexRows, colorSlot,
  concatIndices, controlSlot, foldMaskSets, normalSlot, packRow, planArrays, roleArrays, roleOfSlot, WET_HEIGHT_SLOT, WET_HEIGHT_TEXEL, WET_HXFORM_TEXEL, WET_MASK_SLOT, WET_MXFORM_TEXEL, WET_NORMAL_SLOT, WET_PAN_TEXEL, WET_PUDDLE_TEXEL, WET_SLOT_TEXEL, WET_TEXEL, WET_TINT_TEXEL, type Slot, type TextureFacts,
} from './layeredPlan3d'

const limits = { maxLayers: 256, maxArrays: 12, maxRows: 2048 }

/** A composition whose maps are `textures` in the first slots. */
const row = (...textures: string[]) => Array.from({ length: SLOT_COUNT }, (_, i) => textures[i] ?? null)

const facts = (table: Record<string, TextureFacts | null>) => (t: string) => table[t] ?? null
const srgb = (w: number, h = w): TextureFacts => ({ width: w, height: h, settings: 'srgb' })
const lin = (w: number, h = w): TextureFacts => ({ width: w, height: h, settings: 'lin' })

const texel = (data: Float32Array, i: number) => Array.from(data.slice(i * 4, i * 4 + 4))

describe('planArrays', () => {
  it('sorts maps by size and settings, one layer per distinct map', () => {
    const table = { a: srgb(512), b: srgb(512), c: lin(512), d: srgb(64) }
    const plan = planArrays([row('a', 'c'), row('b', 'a', 'd')], facts(table), limits)
    expect(plan.arrays.map((a) => [a.width, a.height, a.settings, a.members])).toEqual([
      [512, 512, 'srgb', ['a', 'b']],
      [512, 512, 'lin', ['c']],
      [64, 64, 'srgb', ['d']],
    ])
    expect([plan.slotOf.get('a'), plan.slotOf.get('b'), plan.slotOf.get('c'), plan.slotOf.get('d')]).toEqual([[0, 0], [0, 1], [1, 0], [2, 0]])
    expect([plan.accepted, plan.rejected]).toEqual([[0, 1], []])
  })

  it('splits a group bigger than an array\'s layer count', () => {
    const table = { a: lin(8), b: lin(8), c: lin(8) }
    const plan = planArrays([row('a', 'b', 'c')], facts(table), { ...limits, maxLayers: 2 })
    expect(plan.arrays.map((a) => a.members)).toEqual([['a', 'b'], ['c']])
    expect(plan.slotOf.get('c')).toEqual([1, 0])
  })

  it('rejects a composition with one unreadable map', () => {
    const plan = planArrays([row('a'), row('a', 'x')], facts({ a: lin(4), x: null }), limits)
    expect([plan.accepted, plan.rejected]).toEqual([[0], [1]])
  })

  it('drops the least-used arrays beyond the texture unit budget', () => {
    const table = { a: lin(4), b: lin(8), c: lin(16) }
    const rows = [row('a'), row('a', 'b'), row('a'), row('c')]
    const plan = planArrays(rows, facts(table), { ...limits, maxArrays: 1 })
    expect(plan.arrays.map((a) => a.members)).toEqual([['a']])
    expect([plan.accepted, plan.rejected]).toEqual([[0, 2], [1, 3]])
  })

  it('picks the compositions that fit one set of arrays together when asked to', () => {
    // Counting uses keeps e and one of a to d, which no composition reads both of alone but the last.
    const table = { a: lin(4), b: lin(8), c: lin(16), d: lin(32), e: lin(64) }
    const rows = [row('a', 'b'), row('c', 'd'), row('b', 'a'), row('e'), row('e', 'c')]
    const plan = planArrays(rows, facts(table), { ...limits, maxArrays: 2, pick: 'fitting' })
    expect([plan.accepted, plan.rejected]).toEqual([[0, 2], [1, 3, 4]])
    expect(plan.arrays.map((a) => a.members)).toEqual([['a'], ['b']])
    // A composition that reads more arrays than the budget is never picked.
    const wide = planArrays([row('a', 'b', 'c'), row('d')], facts(table), { ...limits, maxArrays: 2, pick: 'fitting' })
    expect([wide.accepted, wide.rejected]).toEqual([[1], [0]])
  })

  it('keeps no more compositions than the parameter texture has rows', () => {
    const plan = planArrays([row('a'), row('b'), row('c')], facts({ a: lin(4), b: lin(4), c: lin(8) }), { ...limits, maxRows: 2 })
    expect([plan.accepted, plan.rejected]).toEqual([[0, 1], [2]])
    expect(plan.arrays.map((a) => a.members)).toEqual([['a', 'b']])
  })
})

describe('packRow', () => {
  const layers: LayerInfo[] = [
    { sorte: 'couleur', echelle: [2, 3], teinte: [0.25, 0.5, 1] },
    { sorte: 'degrade', opacite: 0.75, melangeNormale: 1, intensiteNormale: 2 },
  ]

  it('adds a raw image\'s channel order to its slot\'s array, per use (color, control, second control)', () => {
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    slots[colorSlot(1)] = [2, 5]
    slots[controlSlot(0)] = [2, 1]
    slots[controlSlot(1)] = [2, 5]
    slots[normalSlot(0)] = [3, 0]
    slots[CTL_UV2_SLOT] = [2, 6]
    const raw: LayerInfo[] = [{ sorte: 'couleur', canauxControle: 2 }, { sorte: 'degrade', canauxTexture: 3, canauxControle: 3 }]
    const data = packRow(raw, slots, [0, 0, 0], undefined, undefined, undefined, { decalageHauteur: 0, xform: [1, 1, 0, 0], indice: false, canaux: 2 })
    expect(texel(data, SLOT_TEXEL)).toEqual([-1, 0, 3, 0]) // no color; the normal never carries one
    expect(texel(data, SLOT_TEXEL + 1)).toEqual([2 + 2 * CHANNEL_STRIDE, 1, -1, 0])
    expect(texel(data, SLOT_TEXEL + 2)).toEqual([2 + 3 * CHANNEL_STRIDE, 5, -1, 0])
    expect(texel(data, SLOT_TEXEL + 3)).toEqual([2 + 3 * CHANNEL_STRIDE, 5, 0, 0])
    expect(texel(data, CTL_UV2_TEXEL).slice(0, 2)).toEqual([2 + 2 * CHANNEL_STRIDE, 6])
  })

  it('carries the constants uLayer would have, the head, the self-light, and the slots', () => {
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    slots[colorSlot(0)] = [0, 3]
    slots[normalSlot(1)] = [1, 7]
    slots[controlSlot(0)] = [2, 1]
    slots[MASK_SLOT] = [1, 4]
    const data = packRow(layers, slots, [0.5, 0.25, 0])
    expect(data.length).toBe(ROW_TEXELS * 4)
    expect(data.slice(0, HEAD_TEXEL * 4)).toEqual(packLayers(layers, [false, true], [true, false]).uLayer)
    expect(texel(data, HEAD_TEXEL)).toEqual([2, 1, 1, 4])
    // No switch on: the layers' roughness and metal mix.
    expect(texel(data, KEEP_ROUGH_TEXEL)).toEqual([0, 0, 0, 0])
    expect(texel(data, KEEP_METAL_TEXEL)).toEqual([0, 0, 0, 0])
    expect(texel(data, GLOW_TEXEL)).toEqual([0.5, 0.25, 0, 0])
    expect(texel(data, SLOT_TEXEL)).toEqual([0, 3, -1, 0])
    expect(texel(data, SLOT_TEXEL + 1)).toEqual([2, 1, -1, 0])
    expect(texel(data, SLOT_TEXEL + 2)).toEqual([-1, 0, 1, 7])
    expect(texel(data, SLOT_TEXEL + 3)).toEqual([-1, 0, 0, 0])
    // A missing layer: no map.
    expect(texel(data, SLOT_TEXEL + 6)).toEqual([-1, 0, -1, 0])
  })

  it('has no mask without a mask map, and only reads four layers', () => {
    const five = Array.from({ length: 5 }, (): LayerInfo => ({ sorte: 'couleur' }))
    const data = packRow(five, Array.from({ length: SLOT_COUNT }, () => null), [0, 0, 0])
    expect(texel(data, HEAD_TEXEL)).toEqual([4, 0, -1, 0])
    expect(HEAD_TEXEL).toBe(PACKED_LAYERS * LAYER_ROWS)
  })

  it('packs the detail block and its slots at DETAIL_LAYER only when its color map has a slot', () => {
    const detail: LayerInfo = { sorte: 'degrade', melange: 1, melangeNormale: 1, opacite: 1 }
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    const none = packRow(layers, slots, [0, 0, 0], detail)
    expect(none.slice(0, HEAD_TEXEL * 4)).toEqual(packLayers(layers, [false, false], [false, false]).uLayer)
    slots[colorSlot(DETAIL_LAYER)] = [3, 5]
    slots[normalSlot(DETAIL_LAYER)] = [2, 9]
    slots[controlSlot(DETAIL_LAYER)] = [3, 5]
    const data = packRow(layers, slots, [0, 0, 0], detail)
    expect(data.slice(0, HEAD_TEXEL * 4)).toEqual(packLayers(layers, [false, false], [false, false], detail, true, true).uLayer)
    expect(texel(data, SLOT_TEXEL + 2 * DETAIL_LAYER)).toEqual([3, 5, 2, 9])
    expect(texel(data, SLOT_TEXEL + 2 * DETAIL_LAYER + 1)).toEqual([3, 5, 0, 0])
    // The head still counts the template layers only.
    expect(texel(data, HEAD_TEXEL)[0]).toBe(2)
  })

  it('keeps the switches in their own texels, without touching the glow or the slots', () => {
    const four = Array.from({ length: 4 }, (): LayerInfo => ({ sorte: 'couleur' }))
    four[0].sansRugosite = true
    four[1].sansMetal = true
    four[3].sansRugosite = true
    four[3].sansMetal = true
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, (_, i) => ([0, i] as Slot))
    const data = packRow(four, slots, [0.25, 0.5, 0.75])
    // The switches pack into one vec4 texel each (the template layers in its four components).
    expect(texel(data, KEEP_ROUGH_TEXEL)).toEqual([1, 0, 0, 1])
    expect(texel(data, KEEP_METAL_TEXEL)).toEqual([0, 1, 0, 1])
    // The head, the glow and every slot read back their own values.
    expect(texel(data, HEAD_TEXEL)).toEqual([4, 1, 0, MASK_SLOT])
    expect(texel(data, GLOW_TEXEL)).toEqual([0.25, 0.5, 0.75, 0])
    for (let k = 0; k < PACKED_LAYERS; k++) {
      expect(texel(data, SLOT_TEXEL + 2 * k)).toEqual([0, k, 0, PACKED_LAYERS + k])
      // The base layer's control texel also carries the coh texture's slot.
      expect(texel(data, SLOT_TEXEL + 2 * k + 1)).toEqual([0, 2 * PACKED_LAYERS + k, 0, k === 0 ? COH_SLOT : 0])
    }
  })

  it('carries the coh texture slot and its transform', () => {
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    slots[controlSlot(0)] = [1, 2]
    slots[COH_SLOT] = [3, 4]
    const data = packRow([{ sorte: 'degrade' }], slots, [0, 0, 0], undefined, { coh: [0.5, 1, 0.5], variante: 2, h0s: 1, ni0: 1, xform: [2, 3, 0.25, 0.5] })
    expect(texel(data, SLOT_TEXEL + 1)).toEqual([1, 2, 3, 4])
    expect(texel(data, COH_XFORM_TEXEL)).toEqual([2, 3, 0.25, 0.5])
    // Without a coh source: no slot, the neutral transform.
    const none = packRow([{ sorte: 'degrade' }], Array.from({ length: SLOT_COUNT }, () => null), [0, 0, 0])
    expect(texel(none, SLOT_TEXEL + 1)).toEqual([-1, 0, -1, 0])
    expect(texel(none, COH_XFORM_TEXEL)).toEqual([1, 1, 0, 0])
  })

  it('flags a rohm base, whose height is raw blue, in COH_BASE_TEXEL.z', () => {
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    const coh = { coh: [0.5, 1, 0.5] as [number, number, number], variante: 2 as const, h0s: 1, ni0: 0.5 }
    expect(texel(packRow([{ sorte: 'couleur' }], slots, [0, 0, 0], undefined, { ...coh, baseBlue: true }), COH_BASE_TEXEL)).toEqual([1, 0.5, 1, 0])
    expect(texel(packRow([{ sorte: 'degrade' }], slots, [0, 0, 0], undefined, coh), COH_BASE_TEXEL)).toEqual([1, 0.5, 0, 0])
  })

  it('packs the wetness layer only with its mask slot', () => {
    const wet = {
      decalage: 0, precedente: 1, contraste: 0.125, flaqueDecalage: 0.5, flaqueContraste: 0.5, intensiteNormale: 0.5, normaleUV: 4,
      maskXform: [2, 2, 0.5, 0] as const, normalXform: [1, 1, 0, 0] as const, teinte: [0.5, 0.5, 0.5] as const, defilement: [0.25, 0] as const,
      echelleHauteur: 0.8, heightXform: [0.6, 0.4, 0, 0] as const,
    }
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    slots[WET_MASK_SLOT] = [1, 2]
    slots[WET_NORMAL_SLOT] = [3, 4]
    const data = packRow([{ sorte: 'degrade' }], slots, [0, 0, 0], undefined, undefined, wet)
    expect(texel(data, WET_TEXEL)).toEqual([0, 1, 0.125, 1])
    expect(texel(data, WET_PUDDLE_TEXEL)).toEqual([0.5, 0.5, 0.5, 4])
    expect(texel(data, WET_SLOT_TEXEL)).toEqual([1, 2, 3, 4])
    expect(texel(data, WET_MXFORM_TEXEL)).toEqual([2, 2, 0.5, 0])
    expect(texel(data, WET_TINT_TEXEL)).toEqual([0.5, 0.5, 0.5, 0])
    expect(texel(data, WET_PAN_TEXEL)).toEqual([0.25, 0, 0, 0])
    // The water's own height only with its map's slot (c2517e5a: scale 0.8, transform 0.6 x 0.4).
    expect(texel(data, WET_HEIGHT_TEXEL)).toEqual([0, 0, 0, 0])
    const withHeight = slots.slice()
    withHeight[WET_HEIGHT_SLOT] = [5, 6]
    const tall = packRow([{ sorte: 'degrade' }], withHeight, [0, 0, 0], undefined, undefined, wet)
    expect(texel(tall, WET_HEIGHT_TEXEL).map((v) => Math.round(v * 100) / 100)).toEqual([5, 6, 0.8, 1])
    expect(texel(tall, WET_HXFORM_TEXEL).map((v) => Math.round(v * 100) / 100)).toEqual([0.6, 0.4, 0, 0])
    expect(roleOfSlot(WET_HEIGHT_SLOT)).toBe('wetMask')
    // A mask that did not fit: the row stays dry.
    const dry = packRow([{ sorte: 'degrade' }], Array.from({ length: SLOT_COUNT }, () => null), [0, 0, 0], undefined, undefined, wet)
    expect(texel(dry, WET_TEXEL)).toEqual([0, 0, 0, 0])
  })

  it('packs the base layer\'s second control map only beside its own control slot', () => {
    const ctl2 = { decalageHauteur: 0.25, xform: [2, 2, 0.5, 0] as const, indice: true }
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    slots[controlSlot(0)] = [0, 1]
    slots[CTL_UV2_SLOT] = [2, 3]
    const data = packRow([{ sorte: 'degrade' }], slots, [0, 0, 0], undefined, undefined, undefined, ctl2)
    expect(texel(data, CTL_UV2_TEXEL)).toEqual([2, 3, 0.25, 2])
    expect(texel(data, CTL_UV2_XFORM_TEXEL)).toEqual([2, 2, 0.5, 0])
    // A couleur base keeps its own color: presence 1, no index cross-fade.
    expect(texel(packRow([{ sorte: 'couleur' }], slots, [0, 0, 0], undefined, undefined, undefined, { ...ctl2, indice: false }), CTL_UV2_TEXEL)).toEqual([2, 3, 0.25, 1])
    // Without the base control slot, or without its own slot, the row has none.
    const noBase = slots.slice()
    noBase[controlSlot(0)] = null
    expect(texel(packRow([{ sorte: 'degrade' }], noBase, [0, 0, 0], undefined, undefined, undefined, ctl2), CTL_UV2_TEXEL)).toEqual([0, 0, 0, 0])
    const none = packRow([{ sorte: 'degrade' }], Array.from({ length: SLOT_COUNT }, () => null), [0, 0, 0], undefined, undefined, undefined, ctl2)
    expect(texel(none, CTL_UV2_TEXEL)).toEqual([0, 0, 0, 0])
    expect(texel(none, CTL_UV2_XFORM_TEXEL)).toEqual([1, 1, 0, 0])
    expect(CLIP_TEXEL).toBe(CTL_UV2_XFORM_TEXEL + 1)
    expect(MACRO_CTL_TEXEL).toBe(CLIP_TEXEL + 1)
    expect(WET_HEIGHT_TEXEL).toBe(MACRO_CTL_K_TEXEL + 1)
    expect(ROW_TEXELS).toBe(WET_HXFORM_TEXEL + 1)
  })

  it('packs the macro control map with its slot, transform and intensities', () => {
    const mc = { xform: [2, 2, 0.5, 0] as const, k: [0.2, 0, 1] as const, canaux: 1 as const }
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    slots[MACRO_CTL_SLOT] = [2, 3]
    expect(roleOfSlot(MACRO_CTL_SLOT)).toBe('control')
    const data = packRow([{ sorte: 'degrade' }], slots, [0, 0, 0], undefined, undefined, undefined, undefined, undefined, undefined, mc)
    expect(texel(data, MACRO_CTL_TEXEL)).toEqual([2 + CHANNEL_STRIDE, 3, 0, 1])
    expect(texel(data, MACRO_CTL_XFORM_TEXEL)).toEqual([2, 2, 0.5, 0])
    expect(texel(data, MACRO_CTL_K_TEXEL).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0.2, 0, 1, 0])
    // Without its slot (the map did not fit), the row has none.
    const none = packRow([{ sorte: 'degrade' }], Array.from({ length: SLOT_COUNT }, () => null), [0, 0, 0], undefined, undefined, undefined, undefined, undefined, undefined, mc)
    expect(texel(none, MACRO_CTL_TEXEL)).toEqual([0, 0, 0, 0])
    expect(texel(none, MACRO_CTL_XFORM_TEXEL)).toEqual([1, 1, 0, 0])
  })

  it("packs a cut row's threshold and its source, and nothing for an uncut row", () => {
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    slots[colorSlot(0)] = [0, 1]
    const cut = packRow([{ sorte: 'couleur' }], slots, [0, 0, 0], undefined, undefined, undefined, undefined, undefined, { seuil: 0.3, masque: false })
    expect(texel(cut, CLIP_TEXEL)[0]).toBeCloseTo(0.3)
    expect(texel(cut, CLIP_TEXEL).slice(1)).toEqual([0, 0, 0])
    expect(texel(packRow([{ sorte: 'couleur' }], slots, [0, 0, 0], undefined, undefined, undefined, undefined, undefined, { seuil: 0.5, masque: true }), CLIP_TEXEL)).toEqual([0.5, 1, 0, 0])
    expect(texel(packRow([{ sorte: 'couleur' }], slots, [0, 0, 0]), CLIP_TEXEL)).toEqual([0, 0, 0, 0])
  })

  it("packs the height blend's family on layer 0 beside the layers' height parameters", () => {
    const layers: LayerInfo[] = [
      { sorte: 'couleur', hauteur: [1, 0, 0] },
      { sorte: 'degrade', hauteur: [0.5, 0.1, 1], opacite: 1 },
      { sorte: 'degrade', hauteur: [0.25, 0.6234, 0.5], opacite: 1, hauteurNiveau: { precedente: 0.75 } },
    ]
    const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
    const at = (data: Float32Array, k: number, i: number) => texel(data, k * LAYER_ROWS + i)
    for (const family of [HEIGHT_FAMILY_COMPOSITE, HEIGHT_FAMILY_DEFAULT]) {
      const data = packRow(layers, slots, [0, 0, 0], undefined, undefined, undefined, undefined, family)
      expect(data.slice(0, HEAD_TEXEL * 4)).toEqual(packLayers(layers, [false, false, false], [false, false, false], undefined, false, false, family).uLayer)
      expect(at(data, 0, 12)).toEqual([0, 0, family, 0])
      expect(at(data, 1, 12)).toEqual([0, 0, 0, 0])
      // The layers' scale, range (the composite threshold's R, the Default remap's contrast) and
      // accumulation, and the Default form's previous height influence.
      expect(at(data, 1, 8)).toEqual(Array.from(new Float32Array([0.5, 0.1, 1, 1])))
      expect(at(data, 2, 8)).toEqual(Array.from(new Float32Array([0.25, 0.6234, 0.5, 1])))
      expect(at(data, 2, 12)[0]).toBe(0.75)
    }
    // No kind read: the older form.
    expect(at(packRow(layers, slots, [0, 0, 0]), 0, 12)).toEqual([0, 0, HEIGHT_FAMILY_OTHER, 0])
  })
})

describe('roleArrays', () => {
  it('names each slot by the read the merged shader makes of it', () => {
    for (let k = 0; k < PACKED_LAYERS; k++) {
      expect([roleOfSlot(colorSlot(k)), roleOfSlot(normalSlot(k)), roleOfSlot(controlSlot(k))]).toEqual(['color', 'normal', 'control'])
    }
    expect([MASK_SLOT, COH_SLOT, WET_MASK_SLOT, WET_NORMAL_SLOT, CTL_UV2_SLOT].map(roleOfSlot)).toEqual(['mask', 'coh', 'wetMask', 'wetNormal', 'control'])
  })

  it('collects, per role, the arrays its slots fall in across every row', () => {
    const row = (entries: [number, Slot][]) => {
      const slots: Slot[] = Array.from({ length: SLOT_COUNT }, () => null)
      for (const [i, s] of entries) slots[i] = s
      return slots
    }
    const roles = roleArrays([
      row([[colorSlot(0), [2, 0]], [normalSlot(0), [1, 0]], [controlSlot(0), [0, 3]], [MASK_SLOT, [0, 1]]]),
      row([[colorSlot(3), [4, 1]], [CTL_UV2_SLOT, [3, 0]], [controlSlot(DETAIL_LAYER), [0, 2]]]),
    ])
    expect(roles).toMatchObject({ color: [2, 4], normal: [1], control: [0, 3], mask: [0], coh: [], wetMask: [], wetNormal: [] })
  })
})

describe('assignVertexRows', () => {
  it('duplicates a vertex shared by two rows, one copy per row', () => {
    // Vertices 0..4; vertex 2 is read by rows 7 and 9, vertex 3 by 7, 9, and 9 again.
    const split = assignVertexRows(5, [
      { index: [0, 1, 2, 2, 3, 1], row: 7 },
      { index: [2, 3, 4], row: 9 },
      { index: [3, 4, 2], row: 9 },
    ])
    expect(split.duplicated).toBe(2)
    expect(Array.from(split.sources)).toEqual([2, 3])
    expect(Array.from(split.rows)).toEqual([7, 7, 7, 7, 9, 9, 9])
    expect(split.indices[0]).toBeNull()
    expect(Array.from(split.indices[1] as Uint32Array)).toEqual([5, 6, 4])
    expect(Array.from(split.indices[2] as Uint32Array)).toEqual([6, 4, 5])
  })

  it('copies nothing when two members on the same row share a vertex', () => {
    const split = assignVertexRows(3, [{ index: [0, 1, 2], row: 1 }, { index: [2, 1, 0], row: 1 }])
    expect([split.duplicated, split.indices]).toEqual([0, [null, null]])
    expect(Array.from(split.rows)).toEqual([1, 1, 1])
  })
})

describe('concatIndices', () => {
  it('concatenates indices, in 16 bits as long as the vertices fit', () => {
    const small = concatIndices([[0, 1, 2], [2, 3, 0]], 4)
    expect(small).toBeInstanceOf(Uint16Array)
    expect(Array.from(small)).toEqual([0, 1, 2, 2, 3, 0])
    expect(concatIndices([[70000, 1, 2]], 70001)).toBeInstanceOf(Uint32Array)
  })
})

describe('foldMaskSets', () => {
  it('gives each layer set its most frequent mask set', () => {
    const fold = foldMaskSets([
      { layer: 2, mask: 1 }, { layer: 2, mask: 0 }, { layer: 2, mask: 1 }, { layer: 2, mask: null }, { layer: 0, mask: null },
    ])
    expect([...fold]).toEqual([[2, 1]])
  })
})
