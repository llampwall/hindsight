// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * A weapon corner record for the painter's tests: the Library solver's widgets (the layout test's
 * fixture) as the base, one textured quad given a bitmap and a tint the way the export will write
 * them, and the ammo digits (drawn copy and glow copy at the same cells) with their cases.
 */
import { type CornerLayout, parseCornerLayout } from './weaponCornerLayout'
import type { WeaponCornerState } from './weaponCornerState'
import fixture from './weaponCornerLayout.fixture.json'

interface FixtureWidget { id: string; local: string; screen: string; type: string; canvas: number[] }

/** The quad given a bitmap (the first textured quad of the fixture with area). */
export const QUAD_WITH_BITMAP = (fixture.widgets as FixtureWidget[]).find((w) => w.type === 'fui_textured_quad_widget' && w.canvas[2] > 0 && w.canvas[3] > 0)!.id

export function cornerRecord(): { layout: Record<string, unknown> } {
  const widgets: Record<string, unknown> = {}
  for (const w of fixture.widgets as FixtureWidget[]) widgets[w.id] = { name: `#node @${w.local} [${w.screen}]`, type: w.type, rect: w.canvas, anchor: [0, 0] }
  widgets[QUAD_WITH_BITMAP] = { ...(widgets[QUAD_WITH_BITMAP] as object), opacity: 0.5, bitmap: { bitmap: 'aa11bb22', spriteIndex: 3 }, tint: [1, 0.2, 0.4, 0.6] }
  const num = (bitmap: string, characters: string, paddingCount: number, bound: boolean) => ({
    bitmap, images: 14, characters, paddingCharacter: '0', paddingOpacity: 0.5, paddingCount,
    ...(bound ? { paddingCountFrom: '#4d1df888.#64aabf0b' } : {}), tracking: -26, scale: [1, 1], glyphsTakeScale: true,
  })
  const nd = (name: string, numeric: object) => ({ name, type: 'fui_numeric_display', rect: [3100, 1920, 50, 64], anchor: [0, 0], numeric })
  widgets.mag = nd('digits @ae9f62 [f79ae875]', num('704476dd', '0123456789%', 2, true))
  widgets.magGlow = nd('glow @937b23 [f79ae875]', num('b3bca237', '0123456789%', 2, true))
  widgets.res = nd('digits @dc8486 [f79ae875]', num('704476dd', '0123456789.', 0, false))
  widgets.single = nd('digits @bed870 [f79ae875]', num('704476dd', '0123456789%.+', 4, true))
  widgets.divider = { name: 'divider @0958ad [f79ae875]', type: 'fui_textured_quad_widget', rect: [3245, 1920, 8, 82], anchor: [0, 0] }
  const cells = (x0: number, step: number, size: number, n: number) => Array.from({ length: n }, (_, i) => [x0 + i * step, 1930, size, size])
  const digits: Record<string, Record<string, number[][]>> = {}
  const cradle: Record<string, Record<string, number[]>> = {}
  for (let m = 1; m <= 3; m++) for (let r = 1; r <= 3; r++) {
    const key = `ammo:${m}:${r}`
    digits[key] = { mag: cells(3135, 38, 64, m), magGlow: cells(3135, 38, 64, m), res: cells(3254, 28.4, 46.24, r) }
    cradle[key] = { divider: [3245 - 10 * (m - 2), 1920, 8, 82], single: [3100, 1920, 0, 0] }
  }
  for (let n = 1; n <= 4; n++) {
    digits[`ammo:${n}`] = { single: cells(3200 - 38 * n, 38, 64, n) }
    cradle[`ammo:${n}`] = { divider: [0, 0, 0, 0] }
  }
  return {
    layout: {
      ecab1ddc: {
        warp: 'fe55f816', solver: 'test', widgets,
        cases: {
          abilities: { g1e1: {}, g1e0: {}, g0e1: {}, g0e0: {} },
          cradle,
          icons: { '7': { active: [3473, 1802, 81, 81], away: [3260, 1810, 67.5, 67.5] }, '12': { active: [3470, 1790, 100, 100], away: [3250, 1800, 80, 80] } },
          digits,
        },
        digitGroups: { single: ['single'], magazine: ['mag', 'magGlow'], reserve: ['res'] },
        iconBitmap: 'e39747c8',
      },
    },
  }
}

export const cornerLayout = (): CornerLayout => parseCornerLayout(cornerRecord()) as CornerLayout

export const INKS = { icon: '#d0e8ff', mag: '#e0f0ff', reserve: '#a0d0ff' }

export function cornerState(over: Partial<WeaponCornerState> = {}): WeaponCornerState {
  return {
    held: { sprite: 7 }, stowed: null, ammo: { magazine: '15', reserve: '45' }, padding: 2,
    slots: { grenade: { filled: true, glyph: 'frag', count: 2 }, equipment: { filled: false, glyph: null, count: null } },
    nameTag: null, hudOpacity: 100, inks: INKS, ...over,
  }
}
