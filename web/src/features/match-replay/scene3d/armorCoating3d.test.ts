// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'

import {
  ANY_REGION,
  VISOR_REGION,
  hexId,
  paintOf,
  visorSwatch,
  type CoatingFile,
  type CoatingSwatch,
  type CoatingTable,
  type MaterialStyle,
} from './armorCoating3d'
import { packPaint, VEC4_PER_SLOT } from './armorMaterial3d'

function swatch(index: number, top: number, extra: Partial<CoatingSwatch> = {}): CoatingSwatch {
  return {
    index, gradient_scale: [1, 1], roughness: 4, roughness_white: 0.3, roughness_black: 0.6, metallic: 0, emissive: 0,
    top: [top, top, top], mid: [0.5, 0.5, 0.5], bot: [0, 0, 0], scratch_color: [0, 0, 0], scratch_roughness: 0, scratch_metallic: 0,
    ...extra,
  }
}

const OWN = 'd37e845f'
const BASE = '229d91fa'
const RED = 'ee77d118'
const GLOBAL = '11111111'
const CHAINED = '22222222'

/** The table: a default style, a global that falls back to `BASE`, another without a fallback, a visor. */
function table(): CoatingTable {
  return {
    schema: 1,
    globals: { [GLOBAL]: { fallback: BASE, layer: swatch(0, 0.11) }, [CHAINED]: { layer: swatch(0, 0.22) } },
    default_styles: { b0799de3: 'dddddddd', aaaaaaaa: 'eeeeeeee' },
    styles: {
      dddddddd: { grime_amount: 0.1, scratch_amount: 0.2, regions: { [ANY_REGION]: { [BASE]: swatch(0, 0.9) } } },
      eeeeeeee: { old_system: true, grime_amount: 0, scratch_amount: 0, regions: { [OWN]: { a: swatch(0, 0.31), b: swatch(1, 0.32), c: swatch(2, 0.33) } } },
    },
    visors: {
      patterns: { [hexId(936780723)]: { gradient: 'f37a7146', gradient_scale: [6, 6], roughness_white: 0.1, roughness_black: 0.2, metallic: 1, scratch_color: [0, 0, 0], scratch_roughness: 0, scratch_metallic: 0 } },
      colors: { [hexId(-382869120)]: { top: [0.497, 0, 0], mid: [0.133, 0.133, 0.133], bot: [0.133, 0.133, 0.133] } },
    },
  }
}

/** The coating: list `b0799de3` takes `cccccccc`, own region then shared, red zone off. */
function coating(): CoatingFile {
  return {
    style: '2c5251bc',
    lists: { b0799de3: 'cccccccc' },
    styles: {
      cccccccc: {
        grime_amount: 0.55, scratch_amount: 0.5, grime_swatch: swatch(0, 0.05),
        regions: { [OWN]: { [BASE]: swatch(0, 0.7) }, [ANY_REGION]: { [RED]: swatch(1, 0.8, { disabled: true }), [BASE]: swatch(0, 0.6) } },
      },
    },
  }
}

function style(over: Partial<MaterialStyle> = {}): MaterialStyle {
  return { stylelist: 'b0799de3', region: OWN, intentions: [BASE, RED, '00000000', '00000000', '00000000', '00000000', '00000000'], layers: 7, texel_density: [2, 3], offset: [0.1, 0.2], ...over }
}

const tops = (zones: (CoatingSwatch | null)[]) => zones.map((z) => z?.top[0] ?? null)

describe('paintOf', () => {
  it("the coating's style for the material's list: own region before the shared one, an off zone is null", () => {
    const note = vi.fn()
    const p = paintOf(style(), { table: table(), coating: coating(), visor: null }, note)
    expect(tops(p.zones)).toEqual([0.7, null, null, null, null, null, null])
    expect([p.grimeAmount, p.scratchAmount, p.grime?.top[0], p.density, p.offset]).toEqual([0.55, 0.5, 0.05, [2, 3], [0.1, 0.2]])
    expect(note).not.toHaveBeenCalled()
  })

  it("a list the coating does not name: the list's default style, named", () => {
    const note = vi.fn()
    const p = paintOf(style({ region: 'ffffffff' }), { table: table(), coating: { ...coating(), lists: {} }, visor: null }, note)
    expect(tops(p.zones)[0]).toBe(0.9)
    expect(note).toHaveBeenCalledWith('style_not_in_list', 'b0799de3')
  })

  it('without a coating: the default style, with no list fallback', () => {
    const note = vi.fn()
    expect(tops(paintOf(style(), { table: table(), coating: null, visor: null }, note).zones)[0]).toBe(0.9)
    expect(note).toHaveBeenCalledWith('intention_unknown', RED)
    expect(note).not.toHaveBeenCalledWith('style_not_in_list', expect.anything())
  })

  it('a list unknown to the table, material without a style: neutral, named', () => {
    const note = vi.fn()
    expect(tops(paintOf(style({ stylelist: '99999999' }), { table: table(), coating: null, visor: null }, note).zones).every((z) => z === null)).toBe(true)
    expect(note).toHaveBeenCalledWith('stylelist_unknown', '99999999')
    expect(paintOf(null, { table: table(), coating: null, visor: null }, note).grime).toBeNull()
    expect(note).toHaveBeenCalledWith('material_without_style', '')
  })

  it("globals: the fallback first (new system), the fallback-less global's own layer", () => {
    const note = vi.fn()
    const p = paintOf(style({ intentions: [GLOBAL, CHAINED] , layers: 2 }), { table: table(), coating: coating(), visor: null }, note)
    expect(tops(p.zones).slice(0, 2)).toEqual([0.7, 0.22])
  })

  it("old system: the region's same-rank layer, beyond the declared zones", () => {
    const note = vi.fn()
    const p = paintOf(style({ stylelist: 'aaaaaaaa', intentions: [GLOBAL, CHAINED, GLOBAL], layers: 2 }), { table: table(), coating: null, visor: null }, note)
    expect(tops(p.zones).slice(0, 3)).toEqual([0.31, 0.32, 0.33])
  })

  it("visor: only the visor material's base zone takes its swatch", () => {
    const note = vi.fn()
    const visor = visorSwatch(table(), { visor_id: 936780723, color_variant: -382869120 }, note)
    expect(visor?.top).toEqual([0.497, 0, 0])
    expect([visor?.gradient, visor?.metallic, visor?.roughness]).toEqual(['f37a7146', 1, 4])
    const src = { table: table(), coating: coating(), visor }
    expect(paintOf(style({ region: VISOR_REGION }), src, note).zones[0]).toBe(visor)
    expect(paintOf(style(), src, note).zones[0]).not.toBe(visor)
    expect(note).not.toHaveBeenCalled()
  })

  it('a zone that names no intention gets no swatch and is packed off, whatever its mask holds', () => {
    // The Vestige shroud's shape (fb1934a4): zone 0 and zones 1 to 3 name intentions found in
    // the shared region, zones 4 to 6 name none. Its mask 1 is all blue in the game; the shader
    // skips a slot packed off (`uPaint[k].x`), so mask 1 cannot paint anything here.
    const note = vi.fn()
    const p = paintOf(
      style({ intentions: [BASE, BASE, BASE, BASE, '00000000', '00000000', '00000000'] }),
      { table: table(), coating: coating(), visor: null },
      note,
    )
    expect(tops(p.zones)).toEqual([0.7, 0.7, 0.7, 0.7, null, null, null])
    const packed = packPaint(p, () => 0, note)
    const on = Array.from({ length: 7 }, (_, k) => packed.data[k * VEC4_PER_SLOT * 4])
    expect(on).toEqual([1, 1, 1, 1, 0, 0, 0])
    expect(note).not.toHaveBeenCalled()
  })

  it('zones that name an intention fill the slots in order: after an empty zone, every later zone moves down one slot', () => {
    // The Vestige magazine's shape (b3ff1f43): intentions a, b, none, c, c, c, c. Mask 0 has red
    // on 36.86% and no green or blue; mask 1 has green on 2.51%, blue on 100%, red 0. The game's
    // slot writer packs the six listed zones into slots 0 to 5, so the fourth list entry (zone 4)
    // sits in slot 3 on mask 0 blue (empty here), the sixth (zone 6) in slot 5 on mask 1 green
    // (the 2.5% strip), and slot 6, on mask 1's all-blue channel, is past the list: off.
    const A = 'ae3601c5', B = '968a62b1', C = '46ec02bd'
    const mag: CoatingFile = {
      style: '4b5bb03d', lists: { b0799de3: 'cccccccc' },
      styles: { cccccccc: { grime_amount: 0, scratch_amount: 0, regions: { [ANY_REGION]: { [A]: swatch(0, 0.1), [B]: swatch(1, 0.2), [C]: swatch(2, 0.3) } } } },
    }
    const note = vi.fn()
    const p = paintOf(style({ intentions: [A, B, '00000000', C, C, C, C] }), { table: table(), coating: mag, visor: null }, note)
    expect(tops(p.zones)).toEqual([0.1, 0.2, 0.3, 0.3, 0.3, 0.3, null])
    const packed = packPaint(p, () => 0, note)
    const on = Array.from({ length: 7 }, (_, k) => packed.data[k * VEC4_PER_SLOT * 4])
    expect(on).toEqual([1, 1, 1, 1, 1, 1, 0])
    // Slot weights by the shader's channel order (armorMaterial3d `armorPaint`): what each listed
    // zone covers on the magazine.
    const [m0, m1] = [[0.3686, 0, 0], [0, 0.0251, 1]]
    const weight = [1, m0[0], m0[1], m0[2], m1[0], m1[1], m1[2]]
    const covered = tops(p.zones).map((t, slot) => (t === null ? 0 : weight[slot]))
    expect(covered).toEqual([1, 0.3686, 0, 0, 0, 0.0251, 0])
    expect(note).not.toHaveBeenCalled()
  })

  it('the list keeps zone order and skips intention -1 like 0', () => {
    const [D, E, F, G] = ['d0000001', 'd0000002', 'd0000003', 'd0000004']
    const own: CoatingFile = {
      style: 'x', lists: { b0799de3: 'cccccccc' },
      styles: { cccccccc: { grime_amount: 0, scratch_amount: 0, regions: { [OWN]: { [D]: swatch(0, 0.1), [E]: swatch(1, 0.2), [F]: swatch(2, 0.3), [G]: swatch(3, 0.4) } } } },
    }
    const note = vi.fn()
    const p = paintOf(style({ intentions: [D, 'ffffffff', E, '00000000', F, 'ffffffff', G] }), { table: table(), coating: own, visor: null }, note)
    expect(tops(p.zones)).toEqual([0.1, 0.2, 0.3, 0.4, null, null, null])
    expect(note).not.toHaveBeenCalled()
  })

  it('a listed zone whose swatch is missing or disabled still holds its slot and paints nothing', () => {
    const note = vi.fn()
    const p = paintOf(style({ intentions: [BASE, RED, '00000000', BASE] }), { table: table(), coating: coating(), visor: null }, note)
    expect(tops(p.zones)).toEqual([0.7, null, 0.7, null, null, null, null])
  })

  it('old system: zones keep their own index, an empty zone moves nothing', () => {
    const note = vi.fn()
    const p = paintOf(style({ stylelist: 'aaaaaaaa', intentions: [GLOBAL, '00000000', GLOBAL], layers: 3 }), { table: table(), coating: null, visor: null }, note)
    expect(tops(p.zones)).toEqual([0.31, null, 0.33, null, null, null, null])
  })

  it('old system: a zone that names no intention stays off even when the region has more layers', () => {
    const note = vi.fn()
    const p = paintOf(
      style({ stylelist: 'aaaaaaaa', intentions: [GLOBAL, '00000000', '00000000'], layers: 1 }),
      { table: table(), coating: null, visor: null },
      note,
    )
    expect(tops(p.zones)).toEqual([0.31, null, null, null, null, null, null])
  })

  it('unknown or absent visor: null, unknown named', () => {
    const note = vi.fn()
    expect(visorSwatch(table(), { visor_id: 1, color_variant: 2 }, note)).toBeNull()
    expect(note).toHaveBeenCalledWith('visor_unknown', '00000001/00000002')
    expect(visorSwatch(table(), undefined, note)).toBeNull()
    expect(note).toHaveBeenCalledTimes(1)
  })
})

describe('paintOf: the zero base', () => {
  // A real disabled swatch: it keeps its gradient transform, its three colours are zero.
  const ZERO = swatch(0, 0, { mid: [0, 0, 0], disabled: true })
  // A null swatch reference as the export writes it: disabled, every field zero.
  const NULL_REF: CoatingSwatch = {
    index: 0, disabled: true, gradient_scale: [0, 0], roughness: 0, roughness_white: 0, roughness_black: 0, metallic: 0, emissive: 0,
    top: [0, 0, 0], mid: [0, 0, 0], bot: [0, 0, 0], scratch_color: [0, 0, 0], scratch_roughness: 0, scratch_metallic: 0,
  }
  const SLOT = VEC4_PER_SLOT * 4
  /** The coating with `base` as the own region's BASE swatch (and `rest` merged into the style). */
  function withBase(base: CoatingSwatch, rest: Partial<CoatingFile['styles'][string]> = {}): CoatingFile {
    const c = coating()
    c.styles.cccccccc.regions[OWN][BASE] = base
    Object.assign(c.styles.cccccccc, rest)
    return c
  }
  const weaponPaint = (c: CoatingFile, s: MaterialStyle = style(), weapon = true) => paintOf(s, { table: table(), coating: c, visor: null, weapon }, vi.fn())

  it("a weapon's slot-0 swatch that is real, disabled and all zero colours packs an active, all-zero base", () => {
    const note = vi.fn()
    const p = paintOf(style({ intentions: [BASE, GLOBAL, CHAINED, RED] }), { table: table(), coating: withBase(ZERO), visor: null, weapon: true }, note)
    expect(p.zeroBase).toBe(true)
    // The later slots keep today's rule: GLOBAL falls back to the disabled BASE (off), RED is disabled (off).
    expect(tops(p.zones).slice(0, 4)).toEqual([null, null, 0.22, null])
    const data = packPaint(p, () => 2, note).data
    expect([data[0], data[1]]).toEqual([1, -1])
    expect([...data.slice(2, SLOT)]).toEqual(Array(SLOT - 2).fill(0))
    expect(data[SLOT]).toBe(0)
    expect(data[2 * SLOT]).toBe(1)
    expect(note).not.toHaveBeenCalled()
  })

  it('the same swatch on a material that is not a weapon: no zero base, the slot stays off', () => {
    const p = weaponPaint(withBase(ZERO), style(), false)
    expect(p.zeroBase).toBeUndefined()
    expect(p.zones[0]).toBeNull()
    expect(packPaint(p, () => 2, vi.fn()).data[0]).toBe(0)
  })

  it('a null reference at slot 0 (every field zero): no zero base', () => {
    const p = weaponPaint(withBase(NULL_REF))
    expect(p.zeroBase).toBeUndefined()
    expect(packPaint(p, () => 2, vi.fn()).data[0]).toBe(0)
  })

  it('the old system: no zero base', () => {
    const p = weaponPaint(withBase(ZERO, { old_system: true }))
    expect(p.zeroBase).toBeUndefined()
    expect(p.zones[0]).toBeNull()
  })

  it('a disabled all-zero swatch at a later slot: no zero base, the slot stays off', () => {
    const c = coating()
    c.styles.cccccccc.regions[OWN][RED] = ZERO
    const p = weaponPaint(c, style({ intentions: [BASE, RED] }))
    expect(p.zeroBase).toBeUndefined()
    expect(tops(p.zones).slice(0, 2)).toEqual([0.7, null])
  })

  it('a slot-0 swatch with any non-zero colour: no zero base', () => {
    const overs: Partial<CoatingSwatch>[] = [{ top: [0.01, 0, 0] }, { mid: [0, 0.2, 0] }, { bot: [0, 0, 0.5] }]
    for (const over of overs) {
      expect(weaponPaint(withBase({ ...ZERO, ...over })).zeroBase).toBeUndefined()
    }
  })

  it('a weapon material without a style: neutral, no zero base', () => {
    const p = paintOf(null, { table: table(), coating: withBase(ZERO), visor: null, weapon: true }, vi.fn())
    expect(p.zeroBase).toBeUndefined()
    expect(packPaint(p, () => 2, vi.fn()).data[0]).toBe(0)
  })
})

describe('hexId', () => {
  it('signed API identifiers as an 8-digit key', () => {
    expect([hexId(743592380), hexId(-382869120), hexId(1)]).toEqual(['2c5251bc', 'e92de180', '00000001'])
  })
})
