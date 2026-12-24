// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { cornerArtNeeded, cornerLiveKey, cornerPrims, cornerStaticKey, weaponCornerState, type CornerHudReading } from './weaponCornerState'
import { cornerLayout, cornerState, INKS, QUAD_WITH_BITMAP } from './weaponCornerState.fixture'

const layout = cornerLayout()

describe('weaponCornerState (from readHud\'s reading)', () => {
  const reading = (over: Partial<CornerHudReading> = {}): CornerHudReading => ({
    weaponId: 'w1', ammo: { mag: 7, res: 120 }, grenade: { rank: 0, name: 'Frag', count: 2, markers: [] }, equipment: null, away: { id: 'w2' }, nameTag: null, ...over,
  })
  const inputs = { spriteOf: (id: string) => (id === 'w1' ? 7 : 12), magazineSize: 36, hudOpacity: 100, inks: INKS, grenadeGlyph: () => 'frag' }

  it('maps the counts, the padding, the slots and both weapons', () => {
    const s = weaponCornerState(reading(), inputs)!
    expect(s.ammo).toEqual({ magazine: '7', reserve: '120' })
    expect(s.padding).toBe(2)
    expect(s.held).toEqual({ sprite: 7 })
    expect(s.stowed).toEqual({ sprite: 12 })
    expect(s.slots.grenade).toEqual({ filled: true, glyph: 'frag', count: 2 })
    expect(s.slots.equipment).toEqual({ filled: false, glyph: null, count: null })
  })

  it('a battery weapon is a single count; an empty grenade slot holds no glyph or count', () => {
    const s = weaponCornerState(reading({ ammo: { gauge: 0.24, pct: 76 }, grenade: { rank: 0, name: 'Frag', count: 0, markers: [] } }), inputs)!
    expect(s.ammo).toEqual({ magazine: '76%', reserve: null })
    expect(s.slots.grenade).toEqual({ filled: false, glyph: null, count: null })
  })

  it('is null without a reading', () => {
    expect(weaponCornerState(null, inputs)).toBeNull()
  })
})

describe('cornerPrims', () => {
  it('draws a quad with a bitmap at its record rectangle and frame, tinted at its opacity', () => {
    const p = cornerPrims(layout, cornerState(), 'static')
    const quad = p.drawn.find((d) => d.id === QUAD_WITH_BITMAP)!
    expect(quad.image).toBe('aa11bb22#3')
    expect(quad.rect).toEqual(layout.widgets[QUAD_WITH_BITMAP].rect)
    const prim = p.prims.find((q) => q.kind === 'image' && q.bitmap === 'aa11bb22#3')
    if (prim?.kind !== 'image') throw new Error('no quad drawn')
    expect(prim.rgba).toEqual([0.2, 0.4, 0.6, 0.5])
    expect(prim.m).toEqual([1, 0, 0, 1, quad.rect[0], quad.rect[1]])
  })

  it('draws the held icon from the record\'s box on the icon atlas', () => {
    const icon = cornerPrims(layout, cornerState(), 'static').drawn.find((d) => d.id === 'icon:active')!
    expect(icon).toEqual({ id: 'icon:active', image: 'e39747c8#7', rect: [3473, 1802, 81, 81] })
  })

  it('lists a quad without a bitmap, the vector widgets, the stowed weapon and the slot glyph as skipped', () => {
    const p = cornerPrims(layout, cornerState({ stowed: { sprite: 12 } }), 'static')
    const reasons = new Map(p.skipped.map((s) => [s.id, s.reason]))
    expect(reasons.get('divider')).toBe('no bitmap in the record')
    expect(reasons.get('icon:away')).toMatch(/cradle instance/)
    expect(reasons.get('glyph:grenade')).toMatch(/slot glyph/)
    expect(p.skipped.some((s) => s.type === 'vectorlinewidget')).toBe(true)
    // Every drawable widget is either drawn or skipped.
    const drawn = new Set(p.drawn.map((d) => d.id))
    for (const [id, w] of Object.entries(layout.widgets)) {
      if (w.type.endsWith('container_widget') || w.type.startsWith('viewonlylist') || w.type === 'fui_numeric_display') continue
      if (!(w.rect[2] > 0 && w.rect[3] > 0)) continue
      expect(drawn.has(id) || reasons.has(id), id).toBe(true)
    }
  })

  it('draws "15" | "45" from the sheet at the digit cells, once per cell (the glow copy skipped)', () => {
    const p = cornerPrims(layout, cornerState(), 'live')
    expect(p.drawn.map((d) => [d.id, d.image, d.rect[0]])).toEqual([
      ['mag', '704476dd#1', 3135], ['mag', '704476dd#5', 3173], ['res', '704476dd#4', 3254], ['res', '704476dd#5', 3254 + 28.4],
    ])
    expect(p.skipped.map((s) => s.id)).toContain('magGlow')
  })

  it('draws the padding glyph at the padding opacity for a padded count', () => {
    const p = cornerPrims(layout, cornerState({ ammo: { magazine: '7', reserve: '45' } }), 'live')
    const mag = p.prims.filter((q) => q.kind === 'image' && q.bitmap.startsWith('704476dd') && q.m[5] === 1930 && q.w === 64)
    expect(mag.map((q) => (q.kind === 'image' ? [q.bitmap, q.rgba[3]] : null))).toEqual([['704476dd', 0.5], ['704476dd#7', 1]])
  })

  it('the single-count form draws no divider and no reserve', () => {
    const s = cornerState({ ammo: { magazine: '76%', reserve: null } })
    const live = cornerPrims(layout, s, 'live')
    expect(live.drawn.every((d) => d.id === 'single')).toBe(true)
    expect(live.drawn.map((d) => d.image)).toEqual(['704476dd#7', '704476dd#6', '704476dd#10'])
    expect(cornerPrims(layout, s, 'static').drawn.some((d) => d.id === 'divider')).toBe(false)
  })

  it('an empty slot draws no glyph and no count', () => {
    const s = cornerState({ slots: { grenade: { filled: false, glyph: null, count: null }, equipment: { filled: false, glyph: null, count: null } } })
    const all = [...cornerPrims(layout, s, 'static').skipped, ...cornerPrims(layout, s, 'live').skipped]
    expect(all.some((x) => x.id.startsWith('glyph:') || x.id.startsWith('count:'))).toBe(false)
  })
})

describe('the layer keys', () => {
  it('a shot changes the live key only', () => {
    const a = cornerState(), b = cornerState({ ammo: { magazine: '14', reserve: '45' } })
    expect(cornerLiveKey(layout, a)).not.toBe(cornerLiveKey(layout, b))
    expect(cornerStaticKey(layout, a)).toBe(cornerStaticKey(layout, b))
  })

  it('a weapon swap changes the static key', () => {
    expect(cornerStaticKey(layout, cornerState())).not.toBe(cornerStaticKey(layout, cornerState({ held: { sprite: 12 } })))
  })

  it('a pickup into an empty slot changes the static key', () => {
    const empty = cornerState({ slots: { grenade: { filled: false, glyph: null, count: null }, equipment: { filled: false, glyph: null, count: null } } })
    expect(cornerStaticKey(layout, empty)).not.toBe(cornerStaticKey(layout, cornerState()))
  })
})

describe('cornerArtNeeded', () => {
  it('names the static frames and every digit sheet frame', () => {
    const need = cornerArtNeeded(layout, cornerState())
    expect(need).toContain('aa11bb22#3')
    expect(need).toContain('e39747c8#7')
    expect(need).toContain('704476dd')
    expect(need).toContain('704476dd#13')
    expect(need).toContain('b3bca237#9')
  })
})
