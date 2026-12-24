// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import type { HudWarp } from './hudWarp'
import {
  type CornerLayout, type CornerRect, type CornerState,
  cornerCase, cornerDigits, cornerRects, cornerRegion, glyphImage, parseCornerLayout, warpedBox,
} from './weaponCornerLayout'
import fixture from './weaponCornerLayout.fixture.json'
import sample from './weaponCornerLayout.sample.json'

/** `fe55f816` (`uihg 0000397e` warp params [1]), written the way hudWarp.ts writes HUD_WARP_MODE. */
const WARP_FE55F816: HudWarp = { name: 'fe55f816', scale: [0.875, 0.91, 0.71], center: [0, 0, 0.15], offset: [0, 0, 0.16], tessellation: [20, 20], descale: 0.0065 }

interface FixtureWidget { id: string; local: string; screen: string; type: string; canvas: number[]; warped: number[]; corners: number[][] }
const widgets = fixture.widgets as FixtureWidget[]
const asRect = (r: number[]): CornerRect => [r[0], r[1], r[2], r[3]]

describe('warpedBox against the Library (ecab1ddc at 1920x1080 through fe55f816)', () => {
  it('agrees within 0.2 px on every widget, box and corners', () => {
    expect(widgets.length).toBeGreaterThan(100)
    let worst = 0, worstId = ''
    for (const w of widgets) {
      const got = warpedBox(asRect(w.canvas), WARP_FE55F816, fixture.res[0], fixture.res[1])
      const diffs = [
        ...got.box.map((v, i) => Math.abs(v - w.warped[i])),
        ...got.corners.flatMap((c, i) => [Math.abs(c[0] - w.corners[i][0]), Math.abs(c[1] - w.corners[i][1])]),
      ]
      const d = Math.max(...diffs)
      if (d > worst) { worst = d; worstId = w.id }
    }
    expect(worst, `worst on ${worstId}`).toBeLessThan(0.2)
  })
})

/** A record in the export's shape: the fixture's widgets as the base, and made-up cases. */
function rawRecord(): { layout: Record<string, unknown> } {
  const base: Record<string, unknown> = {}
  for (const w of widgets) base[w.id] = { name: w.local, type: w.type, rect: w.canvas, anchor: [0, 0] }
  base['48e88205'] = { ...(base['48e88205'] as object), opacity: 0.8, text: { size: 32, tracking: 0, scaleX: 1, justify: 2 }, bound: ['prop_visible'] }
  return {
    layout: {
      ecab1ddc: {
        warp: 'fe55f816',
        solver: 'test',
        widgets: base,
        cases: {
          abilities: {
            g1e1: { '6a9a81aa': [3308, 2074, 40, 40] },
            g1e0: { '6a9a81aa': [3300, 2074, 40, 40] },
            g0e1: { '6a9a81aa': [3290, 2074, 40, 40] },
            g0e0: { '6a9a81aa': [3280, 2074, 40, 40] },
          },
          cradle: {
            away1: { '3a6b54f3': [3420, 1801, 216, 84.6] },
            away0: { '3a6b54f3': [3420, 1801, 0, 0] },
            'ammo:2:2': { '1e35aa57': [2852, 1908.5, 200, 160], '4c83fd3b': [3062, 1908.5, 200, 160] },
          },
          icons: {
            '7': { active: [3473, 1802, 81, 81], away: [3260, 1810, 67.5, 67.5] },
            '12': { active: [3470, 1790, 100, 100], away: [3250, 1800, 80, 80] },
          },
        },
        iconWidgets: { active: ['746711ed'], away: ['e6a7160c'] },
      },
    },
  }
}

const layout = parseCornerLayout(rawRecord()) as CornerLayout
const state = (over: Partial<CornerState> = {}): CornerState => ({
  away: true, grenadeFilled: true, equipmentFilled: true, magDigits: 2, resDigits: 2, spriteIndex: 7, awaySpriteIndex: 12, ...over,
})

describe('parseCornerLayout', () => {
  it('reads a whole record', () => {
    expect(layout).not.toBeNull()
    expect(layout.warp).toBe('fe55f816')
    expect(Object.keys(layout.widgets)).toHaveLength(widgets.length)
    expect(layout.widgets['48e88205'].text?.justify).toBe(2)
    expect(layout.widgets['48e88205'].opacity).toBe(0.8)
    expect(layout.iconWidgets?.active).toEqual(['746711ed'])
  })

  it('is null on a missing layout, a missing screen, a widget without a rectangle', () => {
    expect(parseCornerLayout({})).toBeNull()
    expect(parseCornerLayout(null)).toBeNull()
    expect(parseCornerLayout({ layout: {} })).toBeNull()
    expect(parseCornerLayout({ layout: { '9299c419': rawRecord().layout.ecab1ddc } })).toBeNull()
    const noRect = rawRecord()
    const s = noRect.layout.ecab1ddc as { widgets: Record<string, Record<string, unknown>> }
    delete s.widgets['6a9a81aa'].rect
    expect(parseCornerLayout(noRect)).toBeNull()
  })

  it('is null on a malformed case rectangle or icon box', () => {
    const bad = rawRecord()
    const s = bad.layout.ecab1ddc as { cases: { cradle: Record<string, unknown>; icons: Record<string, unknown> } }
    s.cases.cradle['ammo:2:2'] = { '1e35aa57': [1, 2, 3] }
    expect(parseCornerLayout(bad)).toBeNull()
    const bad2 = rawRecord()
    ;(bad2.layout.ecab1ddc as { cases: { icons: Record<string, unknown> } }).cases.icons['7'] = { active: [0, 0, 1, 1] }
    expect(parseCornerLayout(bad2)).toBeNull()
  })
})

describe('cornerCase and cornerRects', () => {
  it('picks each abilities key', () => {
    const want: Record<string, number> = { g1e1: 3308, g1e0: 3300, g0e1: 3290, g0e0: 3280 }
    for (const g of [true, false]) {
      for (const e of [true, false]) {
        const key = cornerCase(state({ grenadeFilled: g, equipmentFilled: e })).abilities
        expect(key).toBe(`g${g ? 1 : 0}e${e ? 1 : 0}`)
        const r = cornerRects(layout, state({ grenadeFilled: g, equipmentFilled: e }))
        expect(r.rects['6a9a81aa'][0]).toBe(want[key])
        expect(r.missing).toEqual([])
      }
    }
  })

  it('picks away1 and away0', () => {
    expect(cornerRects(layout, state({ away: true })).rects['3a6b54f3'][2]).toBe(216)
    expect(cornerRects(layout, state({ away: false })).rects['3a6b54f3'][2]).toBe(0)
    expect(cornerCase(state({ away: false })).cradle[0]).toBe('away0')
  })

  it('applies an ammo key present and keeps the base for one absent', () => {
    const present = cornerRects(layout, state({ magDigits: 2, resDigits: 2 }))
    expect(present.rects['4c83fd3b']).toEqual([3062, 1908.5, 200, 160])
    expect(present.missing).toEqual([])
    const absent = cornerRects(layout, state({ magDigits: 3, resDigits: 3 }))
    expect(absent.rects['4c83fd3b']).toEqual(layout.widgets['4c83fd3b'].rect)
    expect(absent.missing).toEqual(['cradle:ammo:3:3'])
  })

  it('places the icon boxes for an index present and reports one absent', () => {
    const r = cornerRects(layout, state({ spriteIndex: 7, awaySpriteIndex: 12 }))
    expect(r.icons.active).toEqual([3473, 1802, 81, 81])
    expect(r.icons.away).toEqual([3250, 1800, 80, 80])
    expect(r.rects['746711ed']).toEqual([3473, 1802, 81, 81])
    expect(r.rects['e6a7160c']).toEqual([3250, 1800, 80, 80])
    const absent = cornerRects(layout, state({ spriteIndex: 99, awaySpriteIndex: 12 }))
    expect(absent.icons.active).toBeNull()
    expect(absent.rects['746711ed']).toEqual(layout.widgets['746711ed'].rect)
    expect(absent.missing).toEqual(['icons:99'])
  })

  it('asks for no away icon when there is no second weapon', () => {
    expect(cornerCase(state({ away: false })).icons.away).toBeNull()
    expect(cornerRects(layout, state({ away: false, spriteIndex: null })).icons).toEqual({ active: null, away: null })
  })
})

describe('cornerRegion', () => {
  it('covers every case rectangle and icon box', () => {
    const region = cornerRegion(layout)
    expect(region).not.toBeNull()
    const [x, y, w, h] = region as CornerRect
    const inside = (r: CornerRect) => r[0] >= x && r[1] >= y && r[0] + r[2] <= x + w + 1e-9 && r[1] + r[3] <= y + h + 1e-9
    const all: CornerRect[] = []
    for (const c of [...Object.values(layout.cases.abilities), ...Object.values(layout.cases.cradle)]) all.push(...Object.values(c))
    for (const b of Object.values(layout.cases.icons)) all.push(b.active, b.away)
    for (const wd of Object.values(layout.widgets)) if (!wd.type.endsWith('container_widget')) all.push(wd.rect)
    for (const r of all) if (r[2] > 0 && r[3] > 0) expect(inside(r), String(r)).toBe(true)
    // the screen's full-canvas root containers draw nothing and stay out of the region
    expect(w).toBeLessThan(3840)
  })

  it('grows when a case reaches past the base', () => {
    const raw = rawRecord()
    ;(raw.layout.ecab1ddc as { cases: { cradle: Record<string, unknown> } }).cases.cradle['ammo:3:3'] = { '1e35aa57': [2000, 1908.5, 200, 160] }
    const r = cornerRegion(parseCornerLayout(raw) as CornerLayout) as CornerRect
    expect(r[0]).toBe(2000)
  })
})

/** A record with the ammo digits: magazine (drawn + glow), reserve, single count, and their cases. */
function digitsRecord(): { layout: Record<string, unknown> } {
  const num = (bitmap: string, characters: string, scale: number, paddingCount: number, bound: boolean) => ({
    bitmap, images: 14, characters, paddingCharacter: '0', paddingOpacity: 0.5, paddingCount,
    ...(bound ? { paddingCountFrom: '#4d1df888.#64aabf0b' } : {}), tracking: -26, scale: [scale, scale], glyphsTakeScale: true,
  })
  const w = (name: string, numeric: object) => ({ name, type: 'fui_numeric_display', rect: [0, 0, 50, 160], anchor: [0, 0], numeric })
  // Cells per position: 64 wide magazine cells 38 apart from x 3135, reserve 46.24 from 3254.
  const cells = (x0: number, step: number, size: number, n: number) => Array.from({ length: n }, (_, i) => [x0 + i * step, 1930, size, size])
  const digits: Record<string, Record<string, number[][]>> = {}
  const cradle: Record<string, Record<string, number[]>> = {}
  for (let m = 1; m <= 3; m++) for (let r = 1; r <= 3; r++) {
    const key = `ammo:${m}:${r}`
    digits[key] = { mag: cells(3135, 38, 64, m), magGlow: cells(3135, 38, 64, m), res: cells(3254, 28.4, 46.24, r), single: cells(3000, 38, 64, m) }
    cradle[key] = { divider: [3245 - 10 * (m - 2), 1920, 8, 82] }
  }
  for (let n = 1; n <= 4; n++) {
    digits[`ammo:${n}`] = { single: cells(3200 - 38 * n, 38, 64, n) }
    cradle[`ammo:${n}`] = { divider: [0, 0, 0, 0] }
  }
  return {
    layout: {
      ecab1ddc: {
        warp: 'fe55f816', solver: 'test',
        widgets: {
          mag: w('digits @ae9f62', num('704476dd', '0123456789%', 1, 2, true)),
          magGlow: w('glow @937b23', num('b3bca237', '0123456789%', 1, 2, true)),
          res: w('digits @dc8486', num('704476dd', '0123456789.', 0.85, 0, false)),
          single: w('digits @bed870', num('704476dd', '0123456789%.+', 1, 4, true)),
          divider: { name: 'divider @0958ad', type: 'fui_textured_quad_widget', rect: [3245, 1920, 8, 82], anchor: [0, 0] },
        },
        cases: { abilities: {}, cradle, icons: {}, digits },
        digitGroups: { single: ['single'], magazine: ['mag', 'magGlow'], reserve: ['res'] },
        notes: ['digits: INFERRED the doubled scale'],
      },
    },
  }
}

describe('ammo digits', () => {
  it('parses the numeric fields, digit cases and groups', () => {
    const l = parseCornerLayout(digitsRecord())
    expect(l).not.toBeNull()
    expect(l!.widgets.mag.numeric).toMatchObject({ bitmap: '704476dd', images: 14, paddingCountFrom: '#4d1df888.#64aabf0b', scale: [1, 1] })
    expect(l!.widgets.res.numeric?.paddingCountFrom).toBeUndefined()
    expect(l!.cases.digits['ammo:2:2'].res).toHaveLength(2)
    expect(l!.digitGroups.magazine).toEqual(['mag', 'magGlow'])
    expect(l!.notes).toHaveLength(1)
  })

  it('refuses a malformed numeric block or digit cell', () => {
    const bad = digitsRecord()
    const s = bad.layout.ecab1ddc as { widgets: Record<string, { numeric: Record<string, unknown> }>; cases: { digits: Record<string, Record<string, unknown>> } }
    s.widgets.mag.numeric.characters = 7
    expect(parseCornerLayout(bad)).toBeNull()
    const bad2 = digitsRecord()
    ;(bad2.layout.ecab1ddc as typeof s).cases.digits['ammo:1:1'].mag = [[1, 2, 3]]
    expect(parseCornerLayout(bad2)).toBeNull()
  })

  it('still parses a record without digits', () => {
    const l = parseCornerLayout(rawRecord())
    expect(l?.cases.digits).toEqual({})
    expect(l?.digitGroups).toEqual({ single: [], magazine: [], reserve: [] })
  })

  const l = parseCornerLayout(digitsRecord())!

  it('places "15" | "45" by the ammo:2:2 cells, drawn and glow copies both', () => {
    const d = cornerDigits(l, '15', '45', 2)!
    expect(d.key).toBe('ammo:2:2')
    expect(d.rects.divider).toEqual([3245, 1920, 8, 82])
    const mag = d.glyphs.filter(g => g.widget === 'mag')
    expect(mag.map(g => [g.char, g.image, g.cell[0], g.padding])).toEqual([['1', 1, 3135, false], ['5', 5, 3173, false]])
    expect(d.glyphs.filter(g => g.widget === 'magGlow').map(g => g.bitmap)).toEqual(['b3bca237', 'b3bca237'])
    const res = d.glyphs.filter(g => g.widget === 'res')
    expect(res.map(g => [g.char, g.image, g.cell[2]])).toEqual([['4', 4, 46.24], ['5', 5, 46.24]])
  })

  it('pads "7" to the magazine padding count and keeps "120" at three positions', () => {
    const d = cornerDigits(l, '7', '120', 2)!
    expect(d.key).toBe('ammo:2:3')
    const mag = d.glyphs.filter(g => g.widget === 'mag')
    expect(mag.map(g => [g.char, g.image, g.padding, g.opacity])).toEqual([['0', 0, true, 0.5], ['7', 7, false, 1]])
    expect(d.glyphs.filter(g => g.widget === 'res').map(g => g.char).join('')).toBe('120')
  })

  it('without a padding count, "7" is one position', () => {
    expect(cornerDigits(l, '7', '120')!.key).toBe('ammo:1:3')
  })

  it('draws a single count from the single-count digits only', () => {
    const d = cornerDigits(l, '75%', null)!
    expect(d.key).toBe('ammo:3')
    expect(d.glyphs.map(g => [g.widget, g.char, g.image])).toEqual([['single', '7', 7], ['single', '5', 5], ['single', '%', 10]])
    expect(d.glyphs[0].cell[0]).toBe(3200 - 38 * 3)
  })

  it('is null for counts the record has no case for', () => {
    expect(cornerDigits(l, '1000', '45')).toBeNull()
  })

  it('names no image for a character outside the list or the sheet', () => {
    expect(glyphImage(l.widgets.res.numeric!, '%')).toBe(-1)
    expect(glyphImage(l.widgets.res.numeric!, '.')).toBe(10)
    expect(glyphImage({ ...l.widgets.single.numeric!, images: 12 }, '+')).toBe(-1)
  })
})
describe('the real record (weaponCornerLayout.sample.json, written by TestCornerLayoutSample)', () => {
  const real = parseCornerLayout(sample) as CornerLayout
  it('parses, and every widget joins to an element of its spec', () => {
    expect(real).not.toBeNull()
    const unjoined = Object.entries(real.widgets).filter(([, w]) => !w.node || !real.spec.nodes[w.node]).map(([id]) => id)
    expect(unjoined).toEqual([])
  })
  it('names the run-time bindings by the Library property name with the stated normal value', () => {
    const byName = Object.fromEntries(Object.values(real.bindings).map((b) => [b.name, b]))
    expect(byName.SpriteFrameIndex).toEqual({ name: 'SpriteFrameIndex', normal: 2, mark: 'CONFIRMED' })
  })
})