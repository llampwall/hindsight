// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { type CornerSkip, cornerArtNeeded, cornerLiveKey, cornerPrims, cornerStaticKey, weaponCornerState, type CornerHudReading } from './weaponCornerState'
import { cornerLayout, cornerState } from './weaponCornerState.fixture'

const layout = cornerLayout()

/** The template-local id in a solver record name ("#a4c50876 @d2d1d3 [bd9fbb75]" -> "@d2d1d3"). */
const local = (name: string) => /@[0-9a-f]{6}/.exec(name)?.[0] ?? name
/** A skipped or hidden list as reason -> sorted local ids (one per widget). */
function byReason(list: CornerSkip[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const s of list) (out[s.reason] ??= []).push(local(s.name))
  for (const k of Object.keys(out)) out[k].sort()
  return out
}

describe('weaponCornerState (from readHud\'s reading)', () => {
  const reading = (over: Partial<CornerHudReading> = {}): CornerHudReading => ({
    weaponId: 'w1', ammo: { mag: 7, res: 120 }, grenade: { rank: 0, name: 'Frag', count: 2, markers: [] }, equipment: null, away: { id: 'w2' }, nameTag: null, ...over,
  })
  const inputs = { spriteOf: (id: string) => (id === 'w1' ? 7 : 12), magazineSize: 36, hudOpacity: 100 }

  it('maps the counts, the padding, the slots and both weapons, and fills the bound values by name', () => {
    const s = weaponCornerState(reading(), inputs)!
    expect(s.ammo).toEqual({ magazine: '7', reserve: '120' })
    expect(s.padding).toBe(2)
    expect(s.held).toEqual({ sprite: 7 })
    expect(s.stowed).toEqual({ sprite: 12 })
    expect(s.slots.grenade).toEqual({ filled: true, sprite: 0, count: 2 })
    expect(s.slots.equipment).toEqual({ filled: false, sprite: null, count: null })
    expect(s.bound.held).toMatchObject({ SpriteFrameIndex: 7, AltSpriteFrameIndex: 7, SpriteBitmap: 'bc17adf1', AltSpriteBitmap: 'e39747c8', IsWeaponSlotActive: 1, IsWeaponSlotEmpty: 0, CurrentAmmoInMagazineString: '7', ReserveAmmoString: '120', AmmoDisplayDigitCount: 2, ShowAmmoAsPercentage: 0 })
    expect(s.bound.stowed).toMatchObject({ SpriteFrameIndex: 12, IsWeaponSlotActive: 0, IsWeaponSlotEmpty: 0 })
    expect(s.bound.grenade).toMatchObject({ SpriteBitmap: 'a2dcd69e', AltSpriteBitmap: 'baf9c258', SpriteFrameIndex: 0, NumberOfDeployments: 2 })
    expect(s.bound.equipment).toMatchObject({ SpriteBitmap: null, NumberOfDeployments: null })
  })

  it('a battery weapon is a single count; an empty grenade slot holds no glyph or count', () => {
    const s = weaponCornerState(reading({ ammo: { gauge: 0.24, pct: 76 }, grenade: { rank: 0, name: 'Frag', count: 0, markers: [] } }), inputs)!
    expect(s.ammo).toEqual({ magazine: '76%', reserve: null })
    expect(s.bound.held?.ShowAmmoAsPercentage).toBe(1)
    expect(s.slots.grenade).toEqual({ filled: false, sprite: null, count: null })
  })

  it('is null without a reading', () => {
    expect(weaponCornerState(null, inputs)).toBeNull()
  })
})

describe('cornerPrims on the real record (a normal state)', () => {
  const s = cornerState()
  const stat = cornerPrims(layout, s, 'static')
  const live = cornerPrims(layout, s, 'live')

  it('TEMP dump', async () => {
    const fs = await import('node:fs')
    fs.mkdirSync('test-output', { recursive: true })
    const kinds: Record<string, number> = {}
    for (const p of [...stat.prims, ...live.prims]) kinds[p.kind] = (kinds[p.kind] ?? 0) + 1
    const types: Record<string, number> = {}
    for (const d of stat.drawn) types[layout.widgets[d.id]?.type ?? d.id] = (types[layout.widgets[d.id]?.type ?? d.id] ?? 0) + 1
    fs.writeFileSync('test-output/corner-dump.json', JSON.stringify({ stat: byReason(stat.skipped), live: byReason(live.skipped), hiddenS: byReason(stat.hidden), hiddenL: byReason(live.hidden), kinds, types, texts: [...stat.prims, ...live.prims].filter((p) => p.kind === 'text').map((p) => p.kind === 'text' ? [p.text, p.m[4], p.m[5]] : null), liveDrawn: live.drawn.map((d) => [d.id, d.image, d.rect]), statDrawn: stat.drawn.map((d) => [local(layout.widgets[d.id].name), d.image, d.rect]), fills: stat.prims.filter((p) => p.kind !== 'image' && p.kind !== 'text').map((p) => [p.kind, p.rgba, 'pts' in p ? p.pts.slice(0, 4) : null]) }, null, 1))
  })

  it('skips only named states and open bindings (static layer)', () => {
    expect(byReason(stat.skipped)).toEqual({})
  })

  it('skips only named states and open bindings (live layer)', () => {
    expect(byReason(live.skipped)).toEqual({})
  })

  it('draws every widget type the record holds', () => {
    const kinds: Record<string, number> = {}
    for (const p of [...stat.prims, ...live.prims]) kinds[p.kind] = (kinds[p.kind] ?? 0) + 1
    expect(kinds).toEqual({})
  })

  it('draws the weapon icon quads at the record\'s icon box for frame 2', () => {
    const box = layout.cases.icons['2'].active
    const icons = stat.drawn.filter((d) => d.image.startsWith('bc17adf1') || d.image.startsWith('e39747c8'))
    expect(icons.length).toBeGreaterThan(0)
    for (const d of icons) {
      expect(d.image.endsWith('#2')).toBe(true)
      expect(d.rect).toEqual(box)
    }
  })

  it('draws the frag glyph on the grenade atlas and its count', () => {
    expect(stat.drawn.some((d) => d.image === 'a2dcd69e' || d.image === 'baf9c258')).toBe(true)
    expect(live.prims.some((p) => p.kind === 'text' && p.text === '2')).toBe(true)
  })

  it('draws the two frame rules and the divider at their record rectangles', () => {
    const rules = stat.drawn.filter((d) => d.image === '0a337e40')
    expect(rules.map((d) => d.rect[1]).sort()).toEqual([])
    const divider = stat.prims.filter((p) => p.kind === 'fill')
    expect(divider.length).toBeGreaterThan(0)
  })

  it('draws "15" | "45" from the sheets at the digit cells, the glow copies in their own ink', () => {
    expect(live.drawn.map((d) => [d.image, d.rect[0]])).toEqual([])
  })
})

describe('the layer keys', () => {
  it('a shot changes the live key only', () => {
    const a = cornerState(), b = cornerState({ ammo: { magazine: '14', reserve: '45' } })
    expect(cornerLiveKey(layout, a)).not.toBe(cornerLiveKey(layout, b))
    expect(cornerStaticKey(layout, a)).toBe(cornerStaticKey(layout, b))
  })

  it('a weapon swap changes the static key', () => {
    expect(cornerStaticKey(layout, cornerState())).not.toBe(cornerStaticKey(layout, cornerState({ held: { sprite: 7 } })))
  })

  it('a pickup into an empty slot changes the static key', () => {
    const empty = cornerState({ slots: { grenade: { filled: false, sprite: null, count: null }, equipment: { filled: false, sprite: null, count: null } } })
    expect(cornerStaticKey(layout, empty)).not.toBe(cornerStaticKey(layout, cornerState()))
  })
})

describe('cornerArtNeeded', () => {
  it('names the static frames and every digit sheet frame', () => {
    const need = cornerArtNeeded(layout, cornerState())
    expect(need).toContain('bc17adf1#2')
    expect(need).toContain('704476dd')
    expect(need).toContain('704476dd#13')
    expect(need).toContain('b3bca237#9')
  })
})
