// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import type { HudWarp } from './hudWarp'
import {
  type CornerLayout, type CornerRect, type CornerState,
  cornerCase, cornerRects, cornerRegion, parseCornerLayout, warpedBox,
} from './weaponCornerLayout'
import fixture from './weaponCornerLayout.fixture.json'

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
