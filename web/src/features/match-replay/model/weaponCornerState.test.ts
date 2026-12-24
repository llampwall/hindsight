// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { boostTexels, cuiVertexColor, lineFadeAt, modulateTexels, type ReticlePrim } from './reticleScreens'
import type { CornerLayout } from './weaponCornerLayout'
import { type CornerSkip, cornerArtNeeded, cornerLiveKey, cornerPrims, cornerStateRects, cornerStaticKey, stateEntered, weaponCornerState, type CornerHudReading } from './weaponCornerState'
import { cornerLayout, cornerState } from './weaponCornerState.fixture'
import { iconIndexFromUrl } from './damageTypeGlyph'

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
    expect(s.bound.equipment).toMatchObject({ SpriteBitmap: null, NumberOfDeployments: 0, State: 0 })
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

  // The stowed weapon slot (cradle instance B: no stowed weapon, so IsWeaponSlotEmpty hides it), the
  // states that hide a widget (the empty equipment slot, the percentage, infinite and bottomless
  // forms, the unlimited-energy glyphs) and the open bindings the state has no source for.
  it('skips only named states and open bindings (static layer)', () => {
    expect(byReason(stat.skipped)).toEqual({
      'hidden: IsWeaponSlotEmpty = 1': ['@00b86c', '@0958ad', '@0eaffc', '@168ced', '@16a5d2', '@18a444', '@2d352d', '@30244a', '@347917', '@3c4b57', '@45306a', '@9bec7b', '@9d9ca4', '@a53eec', '@bcee20', '@cb182e', '@d0b683', '@f98003'],
      'hidden: empty slot (no AltSpriteBitmap)': ['@eb5487'],
      'hidden: empty slot (no SpriteBitmap)': ['@524c2d'],
      'hidden: HasUnlimitedEnergy = 0': ['@efefc7', '@efefc7'],
      'hidden: HasInfiniteAmmo = 0': ['@9bec7b'],
      'hidden: HasBottomlessClip = 0': ['@45306a'],
      'hidden: ShowAmmoAsPercentage = 0': ['@2d352d'],
      'open binding: NormalizedTimeUntilAvailable': ['@54857b', '@54857b', '@f636a0', '@f636a0'],
      'open binding: InverseNormalizedTimeUntilAvailable': ['@e840a9', '@e840a9'],
    })
  })

  it('skips only named states and open bindings (live layer)', () => {
    expect(byReason(live.skipped)).toEqual({
      'hidden: IsWeaponSlotEmpty = 1': ['@238ea3', '@4ddc67', '@6eef23', '@7bc0e4', '@937b23', '@ae9f62', '@bed870', '@dbfd75', '@dc8486'],
      'hidden: empty slot (no item)': ['@d347f2'],
      'hidden: ShowAmmoAsPercentage = 0': ['@4ddc67', '@bed870'],
    })
  })

  it('draws quads, a text, lines and polygons', () => {
    const kinds: Record<string, number> = {}
    for (const p of [...stat.prims, ...live.prims]) kinds[p.kind] = (kinds[p.kind] ?? 0) + 1
    // 31 images (the grenade's damage-type badge and the two LB / RB glyphs included): the format 15 sample's pickup flash `@30244a` (the in-hand slot's) is hidden at rest now.
    expect(kinds).toEqual({ image: 31, text: 1, fill: 2, stroke: 2 })
    const types: Record<string, number> = {}
    for (const d of stat.drawn) types[layout.widgets[d.id].type] = (types[layout.widgets[d.id].type] ?? 0) + 1
    expect(Object.keys(types).sort()).toEqual(['fui_text_widget', 'fui_textured_quad_widget', 'fui_two_tone_gradient_quad_widget'])
    expect(stat.drawn.length).toBe(23)
    expect(stat.drawn.some((d) => local(layout.widgets[d.id].name) === '@30244a')).toBe(false)
    expect(stat.hidden.filter((h) => local(h.name) === '@30244a').map((h) => h.reason)).toContain('opacity 0 at rest')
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

  it('draws the grenade\'s damage-type badge @db8416 at its frame on 0afb6816 (Frag and Spike 1, Plasma 2, Dynamo 4) in its damage type\'s colour, and none for an empty slot', () => {
    const badge = (grenade: { filled: boolean; sprite: number | null; count: number | null }) =>
      cornerPrims(layout, cornerState({ slots: { grenade, equipment: { filled: false, sprite: null, count: null } } }), 'static')
    for (const [sprite, frame] of [[0, '#1'], [1, '#2'], [2, '#1'], [3, '#4']] as const) {
      const drawn = badge({ filled: true, sprite, count: 1 }).drawn.filter((d) => local(layout.widgets[d.id].name) === '@db8416')
      expect(drawn.map((d) => d.image)).toEqual([`0afb6816${frame}`])
      expect(drawn[0].rect).toEqual(cornerStateRects(layout, cornerState()).rects[drawn[0].id])
    }
    // Its colour: the parent `@bd100d` (tint blend 3, replace) enters one state per ItemDamageType
    // (group #98c0697c, conversion 2, operator 0): 1 kinetic yellow, 2 plasma blue, 4 shock cyan.
    const colour: Record<number, [number, number, number]> = { 0: [0.8941177, 0.7019608, 0.09411765], 1: [0.1411765, 0.6588235, 1], 2: [0.8941177, 0.7019608, 0.09411765], 3: [0, 1, 0.9843137] }
    for (const sprite of [0, 1, 2, 3]) {
      const p = badge({ filled: true, sprite, count: 1 }).prims.find((q) => q.kind === 'image' && q.bitmap.startsWith('0afb6816'))
      if (p?.kind !== 'image') throw new Error('no badge drawn')
      for (let k = 0; k < 3; k++) expect(p.rgba[k]).toBeCloseTo(colour[sprite][k], 5)
    }
    const empty = badge({ filled: false, sprite: null, count: null })
    expect(empty.drawn.some((d) => local(layout.widgets[d.id].name) === '@db8416')).toBe(false)
    expect([...empty.skipped, ...empty.hidden].some((x) => local(x.name) === '@db8416')).toBe(true)
  })

  it('draws the two frame rules (and their glow copies) and the divider at their record rectangles', () => {
    const rules = stat.drawn.filter((d) => d.image === '0a337e40')
    expect(rules.map((d) => [local(layout.widgets[d.id].name), d.rect[1]]).sort()).toEqual([['@00b86c', 2049], ['@0eaffc', 2049], ['@168ced', 1915], ['@f98003', 1915]])
    for (const d of rules) expect(d.rect).toEqual(layout.widgets[d.id].rect)
    // The divider (@0958ad, a vector line in hud_wires at 0.2 x the cradle's 1.1) at the case's x.
    const { rects } = cornerStateRects(layout, s)
    const notDrawn = new Set([...stat.skipped, ...stat.hidden].map((x) => x.id))
    const dividerId = Object.keys(layout.widgets).find((id) => local(layout.widgets[id].name) === '@0958ad' && !notDrawn.has(id))!
    const divider = stat.prims.find((p) => p.kind === 'fill' && Math.abs(p.rgba[3] - 0.22) < 1e-6)
    if (divider?.kind !== 'fill') throw new Error('no divider drawn')
    expect(divider.rgba.slice(0, 3)).toEqual([0.5529412, 0.7843137, 1])
    expect(Math.abs(divider.pts[0] - rects[dividerId][0])).toBeLessThan(2)
  })

  it('draws "15" | "45" from the sheets at the digit cells, the glow copies in their own ink', () => {
    const cells = layout.cases.digits['ammo:2:2']
    expect(live.drawn.map((d) => d.image)).toEqual(['b3bca237#1', 'b3bca237#5', '704476dd#1', '704476dd#5', 'b3bca237#4', 'b3bca237#5', '704476dd#4', '704476dd#5'])
    for (const d of live.drawn) expect(cells[d.id].some((c) => c.every((v, i) => v === d.rect[i]))).toBe(true)
    const glow = live.prims.find((p) => p.kind === 'image' && p.bitmap === 'b3bca237#1')
    if (glow?.kind !== 'image') throw new Error('no glow copy drawn')
    expect(glow.rgba[3]).toBeCloseTo(0.11, 6)
  })
})

describe('the weapon slot cases on the real record', () => {
  const si = layout.slotInstances!
  const instOf = (id: string) => layout.widgets[id]?.instance
  const isIcon = (image: string) => image.startsWith('bc17adf1') || image.startsWith('e39747c8')
  const draw = (slot: 'a' | 'a+b' | 'b+a', l = layout) => {
    const s = cornerState(slot === 'a' ? { slot } : { slot, stowed: { sprite: 5 } })
    return { stat: cornerPrims(l, s, 'static'), live: cornerPrims(l, s, 'live') }
  }

  // With a stowed weapon (a+b): no stowed-weapon or IsWeaponSlotEmpty entries; the stowed slot's
  // ammo row, rules and held icon line are hidden by its slot case, the pickup flash at rest.
  it('a+b: skips only named states and open bindings, and hides what the slot case hides', () => {
    const { stat, live } = draw('a+b')
    expect(byReason(stat.skipped)).toEqual({
      'open binding: NormalizedTimeUntilAvailable': ['@54857b', '@54857b', '@f636a0', '@f636a0'],
      'hidden: empty slot (no AltSpriteBitmap)': ['@eb5487'],
      'hidden: HasUnlimitedEnergy = 0': ['@efefc7', '@efefc7'],
      'open binding: InverseNormalizedTimeUntilAvailable': ['@e840a9', '@e840a9'],
      'hidden: empty slot (no SpriteBitmap)': ['@524c2d'],
      'hidden: HasInfiniteAmmo = 0': ['@9bec7b'],
      'hidden: HasBottomlessClip = 0': ['@45306a'],
      'hidden: ShowAmmoAsPercentage = 0': ['@2d352d'],
    })
    expect(byReason(stat.hidden)).toEqual({
      'not visible at rest': ['@906a83', '@906a83', '@a83df1'],
      'collapsed in this case': ['@37bdf7', '@690803'],
      'opacity 0 at rest': ['@00b86c', '@0958ad', '@0eaffc', '@168ced', '@16a5d2', '@16a5d2', '@18a444', '@2d352d', '@30244a', '@30244a', '@30244a', '@347917', '@347917', '@347917', '@3c4b57', '@45306a', '@4f6823', '@4f6823', '@9bec7b', '@9d9ca4', '@9d9ca4', '@9d9ca4', '@a53eec', '@a53eec', '@a53eec', '@a83df1', '@bcee20', '@cb182e', '@d0b683', '@d0b683', '@d0b683', '@f98003'],
      'hidden in slot case a+b': ['@00b86c', '@0958ad', '@0eaffc', '@168ced', '@16a5d2', '@2d352d', '@45306a', '@9bec7b', '@bcee20', '@f98003'],
    })
    expect(byReason(live.skipped)).toEqual({
      'hidden: empty slot (no item)': ['@d347f2'],
      'hidden: ShowAmmoAsPercentage = 0': ['@4ddc67', '@bed870'],
    })
  })

  it('names the three slot instances and has every case', () => {
    expect(si.a && si.b && si.d).toBeTruthy()
    expect(Object.keys(layout.cases.slots ?? {}).sort()).toEqual(['a', 'a+b', 'b+a', 'd'])
  })

  for (const [slot, hand, other] of [['a+b', 'a', 'b'], ['b+a', 'b', 'a']] as const) {
    it(`${slot}: the in-hand slot draws the digits and the held icon, the other slot the stowed silhouette`, () => {
      const { stat, live } = draw(slot)
      const digitInst = new Set(live.drawn.map((d) => instOf(d.id)))
      expect([...digitInst]).toEqual([si[hand]])
      const held = stat.drawn.filter((d) => isIcon(d.image) && d.image.endsWith('#2'))
      expect(held.length).toBeGreaterThan(0)
      for (const d of held) expect(instOf(d.id)).toBe(si[hand])
      const stowed = stat.drawn.filter((d) => isIcon(d.image) && d.image.endsWith('#5'))
      expect(stowed.length).toBeGreaterThan(0)
      const box = layout.cases.icons['5']
      for (const d of stowed) {
        expect(instOf(d.id)).toBe(si[other])
        expect(d.rect).toEqual(slot === 'b+a' ? box.awayA ?? box.away : box.away)
      }
      expect(stat.skipped.filter((x) => /stowed weapon/.test(x.reason))).toEqual([])
    })
  }

  // Each weapon draws its own frame of both atlases, the index its built icon names (`contour-NN`):
  // the served frames `bc17adf1#k` / `e39747c8#k` are the built icon set's image k (the game-files
  // test TestCornerAtlasFrameOrder: frames 0, 1, 2 and 33 identical, 40 images; 33 is the Bandit
  // Evo's line art, the rifle with the stock emblem, not the VK78's frame 2).
  const ICON_URL: Record<string, string> = {
    '0x6ACDC44D': '/static/weapons-assets/halo_infinite/jeu/contour-33.png', // Bandit Evo
    '0x2B1824D5': '/static/weapons-assets/halo_infinite/jeu/contour-01.png', // BR75
    '0xFD98554C': '/static/weapons-assets/halo_infinite/jeu/contour-02.png', // VK78 Commando
  }
  const spriteOf = (id: string) => iconIndexFromUrl(ICON_URL[id])
  const swapReading = (held: string, heldSlot: number, away: string): CornerHudReading => ({
    weaponId: held, heldSlot, away: { id: away, weaponSlot: 1 - heldSlot }, ammo: { mag: 9, res: 45 }, grenade: { rank: 0, name: 'Frag', count: 2, markers: [] }, equipment: null, nameTag: null,
  })
  const iconFrames = (s: NonNullable<ReturnType<typeof weaponCornerState>>, inst: string | undefined) =>
    [...new Set(cornerPrims(layout, s, 'static').drawn.filter((d) => isIcon(d.image) && instOf(d.id) === inst).map((d) => d.image.replace(/^[0-9a-f]{8}#?/, '') || '0'))]

  it('a+b with the Bandit Evo (33) in hand and the BR75 (1) stowed: the held quads take frame 33 at the active box, the stowed ones frame 1 at the away box', () => {
    const s = weaponCornerState(swapReading('0x6ACDC44D', 0, '0x2B1824D5'), { spriteOf, magazineSize: 15, hudOpacity: 100 })!
    expect(s.slot).toBe('a+b')
    expect(iconFrames(s, si.a)).toEqual(['33'])
    expect(iconFrames(s, si.b)).toEqual(['1'])
    const { icons } = cornerStateRects(layout, s)
    const stat = cornerPrims(layout, s, 'static').drawn
    const line = stat.filter((d) => d.image === 'bc17adf1#33')
    expect(line.length).toBeGreaterThan(0)
    for (const d of line) expect(d.rect).toEqual(icons.active)
    for (const d of stat.filter((d) => d.image === 'e39747c8#1')) expect(d.rect).toEqual(icons.away)
  })

  for (const [id, frame] of [['0x6ACDC44D', '33'], ['0x2B1824D5', '1'], ['0xFD98554C', '2']] as const) {
    it(`the line art in hand is the weapon's own frame: ${id} draws bc17adf1#${frame}`, () => {
      const s = weaponCornerState(swapReading(id, 1, id === '0x2B1824D5' ? '0x6ACDC44D' : '0x2B1824D5'), { spriteOf, magazineSize: 15, hudOpacity: 100 })!
      expect(iconFrames(s, si.b)).toEqual([frame])
      expect(cornerPrims(layout, s, 'static').drawn.some((d) => d.image === `bc17adf1#${frame}` && instOf(d.id) === si.b)).toBe(true)
    })
  }

  it('a: draws no stowed weapon', () => {
    const { stat, live } = draw('a')
    expect(stat.drawn.filter((d) => instOf(d.id) === si.b)).toEqual([])
    expect(live.drawn.filter((d) => instOf(d.id) === si.b)).toEqual([])
    expect(stat.drawn.some((d) => isIcon(d.image) && instOf(d.id) === si.a)).toBe(true)
  })

  it('the stowed slot takes the tint its entered state sets (the record\'s spec.states), not a constant', () => {
    expect(layout.spec.states.length).toBeGreaterThan(0)
    const plain = { ...layout, spec: { ...layout.spec, states: [] } }
    const rgbOf = (r: ReturnType<typeof draw>) => {
      // Each image primitive is pushed with its `drawn` entry, in the same order.
      const images = r.stat.prims.filter((p) => p.kind === 'image')
      return images.filter((_, i) => isIcon(r.stat.drawn[i].image) && r.stat.drawn[i].image.endsWith('#5')).map((p) => p.rgba.slice(0, 3))
    }
    const tinted = rgbOf(draw('a+b')), untinted = rgbOf(draw('a+b', plain))
    expect(tinted.length).toBeGreaterThan(0)
    expect(tinted).not.toEqual(untinted)
    for (let i = 0; i < tinted.length; i++) for (let c = 0; c < 3; c++) expect(tinted[i][c]).toBeLessThanOrEqual(untinted[i][c] + 1e-9)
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
    expect(need).toContain('1814877d#10')
    expect(need).toContain('1814877d#11')
  })
})

describe('the LB / RB labels (@1e6082, ActivationButtonString)', () => {
  // Go cornerSlotButtons: the gamepad glyph dictionary maps Left Bumper to 1814877d frame 10 and Right
  // Bumper to frame 11 (82 x 44); the grenade slot's button is the left shoulder, the equipment's the right.
  it('draws each slot\'s button glyph centred over its slot at the frame\'s size times the label\'s 0.8, bottom on its text box', () => {
    const s = cornerState({ slots: { grenade: { filled: true, sprite: 0, count: 2 }, equipment: { filled: true, sprite: 1, count: 1 } } })
    const { prims, drawn } = cornerPrims(layout, s, 'static')
    const labels = drawn.filter((d) => local(layout.widgets[d.id].name) === '@1e6082').sort((a, b) => a.rect[0] - b.rect[0])
    expect(labels.map((d) => d.image)).toEqual(['1814877d#10', '1814877d#11'])
    for (const d of labels) {
      const w = layout.widgets[d.id]
      expect(d.rect[2]).toBeCloseTo(82 * 0.8, 4)
      expect(d.rect[3]).toBeCloseTo(44 * 0.8, 4)
      expect(d.rect[0] + d.rect[2] / 2).toBeCloseTo(w.rect[0] + w.rect[2] / 2, 4)
      expect(d.rect[1] + d.rect[3]).toBeCloseTo(w.rect[1] + w.rect[3], 4)
    }
    const q = prims.find((p) => p.kind === 'image' && p.bitmap === '1814877d#10')
    if (q?.kind !== 'image') throw new Error('no LB glyph drawn')
    // The label's tint 0.859 under the slot's hud_wires, at its opacity 0.85.
    expect(q.rgba[0]).toBeCloseTo(0.5529412 * 0.8588235, 4)
    expect(q.rgba[3]).toBeCloseTo(0.85, 4)
  })
})

describe('the divider @0958ad (vectorline, angle 90, length 80, both end opacities 0)', () => {
  // Line build 0x1415873e3 and program a2593777 (CONFIRMED): from the widget's origin along its angle,
  // its ends at their own opacities (0) and its middle at the stroke's (the chain's 0.2 here), linear.
  it('runs down its 80 units from 0 at the top to full at the middle and back to 0 at the bottom', () => {
    const { prims, drawn } = cornerPrims(layout, cornerState(), 'static')
    const d = drawn.find((x) => local(layout.widgets[x.id].name) === '@0958ad')
    if (!d) throw new Error('the divider is not drawn')
    const fades = prims.filter((q) => q.kind === 'fill' && q.fade)
    expect(fades).toHaveLength(1)
    const p = fades[0]
    if (p.kind !== 'fill' || !p.fade) throw new Error('the divider is not a faded fill')
    const r = d.rect
    expect(p.fade.x0).toBeCloseTo(p.fade.x1, 6)
    expect(p.fade.y0).toBeCloseTo(r[1], 6)
    expect(p.fade.y1 - p.fade.y0).toBeCloseTo(80, 6)
    expect([0, 0.5, 1].map((t) => lineFadeAt(p.fade!.a0, p.fade!.a1, t) * p.rgba[3])).toEqual([0, p.rgba[3], 0])
    expect(p.rgba[3]).toBeGreaterThan(0)
  })
})

describe('the ability slots\' type-list dashes (@37bdf7 under the list item @badfb6)', () => {
  // A dash: a light fill about 27 x 3.6 at the slot's bottom (the rim @690803 under it is black).
  const dashes = (grenade: boolean, equipment: boolean) => {
    const slot = (filled: boolean, sprite: number) => (filled ? { filled: true, sprite, count: 1 } : { filled: false, sprite: null, count: null })
    const out = cornerPrims(layout, cornerState({ slots: { grenade: slot(grenade, 0), equipment: slot(equipment, 1) } }), 'static')
    const fills = out.prims.filter((p): p is Extract<ReticlePrim, { kind: 'fill' }> => {
      if (p.kind !== 'fill' || p.fade || p.rgba[0] < 0.3) return false
      const xs = p.pts.filter((_, i) => i % 2 === 0), ys = p.pts.filter((_, i) => i % 2 === 1)
      const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys)
      return w > 20 && w < 32 && h < 6
    })
    return { fills: fills.map((p) => Math.round(Math.min(...p.pts.filter((_, i) => i % 2 === 0)))).sort((a, b) => a - b), out }
  }
  it('draws one selected dash under each filled slot, and none under an empty slot (its list has no item)', () => {
    expect(dashes(true, true).fills).toHaveLength(2)
    const right = dashes(true, false)
    expect(right.fills).toHaveLength(1)
    expect(right.fills[0]).toBeLessThan(3500)
    expect(right.out.skipped.some((x) => x.reason === 'hidden: empty slot (no ItemTypesAvailableList entry)' && local(x.name) === '@37bdf7')).toBe(true)
  })
})

describe('the damage badge over the slot sheen', () => {
  // The painter composites in draw order (weaponCornerPaint `inOrder`): the badge, a covering quad,
  // takes away the light of the additive sheen @4394e3 only when it is drawn after it.
  it('draws the badge after the grenade slot\'s additive sheen and frame copy', () => {
    const { drawn } = cornerPrims(layout, cornerState(), 'static')
    const at = (local_: string) => drawn.map((d, i) => (local(layout.widgets[d.id].name) === local_ ? i : -1)).filter((i) => i >= 0)
    const badge = at('@db8416')
    expect(badge).toHaveLength(1)
    const lights = [...at('@4394e3'), ...at('@4ed69c')]
    expect(lights.length).toBeGreaterThan(0)
    // The grenade slot's own lights (the left slot's, at the smallest x) come before its badge.
    const left = Math.min(...lights.map((i) => drawn[i].rect[0]))
    const own = lights.filter((i) => drawn[i].rect[0] < left + 1)
    expect(own.length).toBeGreaterThan(0)
    for (const i of own) expect(i).toBeLessThan(badge[0])
  })
})

describe('the ability slots\' empty state (format 18 comparisons)', () => {
  it('enters a conversion 2 state by its comparisons, none without them', () => {
    expect(stateEntered({ conv: 2, cmp: [[0, 0]] }, 0)).toBe(true)
    expect(stateEntered({ conv: 2, cmp: [[0, 0]] }, 3)).toBe(false)
    expect(stateEntered({ conv: 2, cmp: [[3, 0]] }, 0)).toBe(true)
    expect(stateEntered({ conv: 2, cmp: [[5, 0]] }, 0)).toBe(false)
    expect(stateEntered({ conv: 2, cmp: [[5, 0]] }, 2)).toBe(true)
    expect(stateEntered({ conv: 2 }, 0)).toBe(false)
    expect(stateEntered({ conv: 2, cmp: [[9, 0]] }, 0)).toBe(false)
    expect(stateEntered({ conv: 1 }, 0)).toBe(true)
    expect(stateEntered({}, 1)).toBe(true)
  })

  // The record's State and NumberOfDeployments states with the comparisons `libtool cui bd9fbb75`
  // prints (a sample from before format 18 lacks them; with them this is the record as served).
  const withCmp: CornerLayout = {
    ...layout,
    spec: {
      ...layout.spec,
      states: layout.spec.states.map((st) => {
        if (st.trigger.cmp) return st
        const name = layout.bindings[st.trigger.source]?.name
        const cmp: [number, number][] | undefined = name === 'State' ? [[0, 0]] : name === 'NumberOfDeployments' ? [[st.anim.name === '#4b3e20af' ? 3 : 5, 0]] : undefined
        return cmp ? { ...st, trigger: { ...st.trigger, cmp } } : st
      }),
    },
  }
  /** The equipment slot glass `@e1f4c9` (the box's outline, alpha-blended): its primitive. */
  const glass = (s: ReturnType<typeof cornerState>) => {
    const p = cornerPrims(withCmp, s, 'static').prims.find((q) => q.kind === 'image' && q.bitmap === '3b705542' && q.m[4] > 3500 && q.twoTone?.meter === 0)
    if (p?.kind !== 'image') throw new Error('no equipment glass drawn')
    return p
  }

  it('dims the empty slot to its state 0 tint at 0.7, the filled one as before', () => {
    const empty = glass(cornerState())
    const filled = glass(cornerState({ slots: { grenade: { filled: true, sprite: 0, count: 2 }, equipment: { filled: true, sprite: 3, count: 1 } } }))
    // The root's own tint: the instance's (1, 0.553, 0.784, 1) when filled, the state's (0.255, 0.29, 0.333) when empty.
    const want = [0.25490198 / 0.5529412, 0.2901961 / 0.7843137, 0.33333334 / 1]
    for (let i = 0; i < 3; i++) expect(empty.rgba[i] / filled.rgba[i]).toBeCloseTo(want[i], 3)
    expect(empty.rgba[3] / filled.rgba[3]).toBeCloseTo(0.7, 5)
    // The filled grenade slot is not dimmed.
    const grenadeGlass = (s: ReturnType<typeof cornerState>) => cornerPrims(withCmp, s, 'static').prims.find((q) => q.kind === 'image' && q.bitmap === '3b705542' && q.m[4] < 3500 && q.twoTone?.meter === 0)
    expect(grenadeGlass(cornerState())).toEqual(grenadeGlass(cornerState({ slots: { grenade: { filled: true, sprite: 0, count: 2 }, equipment: { filled: true, sprite: 3, count: 1 } } })))
  })

  it('an empty grenade slot dims the same way and shows no count', () => {
    const s = cornerState({ slots: { grenade: { filled: false, sprite: null, count: null }, equipment: { filled: false, sprite: null, count: null } } })
    const live = cornerPrims(withCmp, s, 'live')
    expect(live.prims.some((p) => p.kind === 'text' && p.text === '0')).toBe(false)
    const g = cornerPrims(withCmp, s, 'static').prims.find((q) => q.kind === 'image' && q.bitmap === '3b705542' && q.m[4] < 3500 && q.twoTone?.meter === 0)
    if (g?.kind !== 'image') throw new Error('no grenade glass drawn')
    expect(g.rgba.slice(0, 3).every((v) => v < 0.34)).toBe(true)
  })
})
describe('cornerPrims: the two-tone quads as the record sets them', () => {
  const twoTones = (s: ReturnType<typeof cornerState>, bitmap: RegExp) =>
    cornerPrims(layout, s, 'static').prims.filter((q): q is Extract<ReticlePrim, { kind: 'image' }> => q.kind === 'image' && bitmap.test(q.bitmap) && !!q.twoTone)

  // Library hud-layout.md 5.4: the inactive state 75380a sets the fill @3c4b57 to meter 1, edge 0 (the
  // solid silhouette); the active state keeps its rest 0.22 / 0.4. The slot cases carry no meter.
  it('the stowed fill takes its inactive state\'s meter 1 and edge 0, the held fill its own 0.22 / 0.4', () => {
    const s = cornerState({ stowed: { sprite: 12 } })
    const fills = twoTones(s, /^e39747c8#/).filter((q) => q.twoTone?.left[3] === 1)
    const stowed = fills.find((q) => q.bitmap === 'e39747c8#12')
    const held = fills.find((q) => q.bitmap === 'e39747c8#2')
    expect(stowed?.twoTone).toMatchObject({ meter: 1, edge: 0 })
    expect(stowed?.rgba[3]).toBeCloseTo(0.825, 5)
    expect(held?.twoTone).toMatchObject({ meter: 0.22, edge: 0.4 })
  })

  // Additiveness is 1 for blend 41 only (shieldScreen.ts, 0x1415872f2): the frame @e1f4c9 sets only
  // prop_additive_blend and alpha-blends; the sheen @4394e3 (blend 41) and the frame copy @4ed69c add.
  it('adds only the quads whose blend is 41', () => {
    const frames = twoTones(cornerState(), /^3b705542$/)
    expect(frames.find((q) => q.twoTone?.meter === 0 && q.twoTone.edge === 0.5)?.additive).toBe(false)
    expect(frames.find((q) => Math.abs(q.rgba[3] - 0.05) < 1e-6)?.additive).toBe(true)
    const sheen = twoTones(cornerState(), /^dd5dbc0a$/).find((q) => q.twoTone?.meter === 0.25)
    expect(sheen?.additive).toBe(true)
  })

  // An unset current meter is 1 (the two-tone constructor, Library hud-wires.md); the glass @d2d1d3 sets none.
  it('an unset meter is 1', () => {
    const glass = twoTones(cornerState(), /^dd5dbc0a$/).find((q) => !q.additive)
    expect(glass?.twoTone?.meter).toBe(1)
  })
})

describe('cornerPrims: the HUD Opacity (the canvas container @89d7bc binds hudopacity)', () => {
  const srgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  // What the painter writes for a white, opaque texel of a non-additive quad (`paintReticleScreen`):
  // the ink sRGB-decoded as the vertex program does, modulated on the canvas (`tintedImage`), then a
  // col.a over 1 brightened in linear light and saturated (`boostedImage`).
  const shown = (q: Extract<ReticlePrim, { kind: 'image' }>): number[] => {
    const ink = cuiVertexColor(q.rgba)
    const texel = new Uint8ClampedArray([255, 255, 255, 255])
    modulateTexels(texel, [srgb(ink[0]), srgb(ink[1]), srgb(ink[2])])
    if (q.rgba[3] <= 1) return [...texel.slice(0, 3)]
    const out = new Uint8ClampedArray(4)
    boostTexels(texel, q.rgba[3], false, out)
    return [...out.slice(0, 3)]
  }
  const magazine = (hudOpacity: number) => {
    const q = cornerPrims(layout, cornerState({ hudOpacity }), 'live').prims.find((p) => p.kind === 'image' && p.bitmap === '704476dd#1')
    if (q?.kind !== 'image') throw new Error('no magazine digit drawn')
    return q
  }

  // Library cui-colors-linear.md "Against the capture": (0.754, 0.881, 1) at 1.1 shows #c8ebff at H 1
  // and saturates to white at H 2 (`cui 869eb7e0 -ink -hud-opacity=2`).
  it('the magazine digits show #c8ebff at HUD Opacity 100 and white at 200', () => {
    const at100 = magazine(100), at200 = magazine(200)
    expect(at100.rgba[3]).toBeCloseTo(1.1, 5)
    expect(at200.rgba[3]).toBeCloseTo(2.2, 5)
    shown(at100).forEach((v, i) => expect(Math.abs(v - [200, 235, 255][i])).toBeLessThanOrEqual(1))
    expect(shown(at200)).toEqual([255, 255, 255])
  })

  it('the held fill @3c4b57 draws at its running opacity times the factor above 1', () => {
    const fill = (hudOpacity: number) => cornerPrims(layout, cornerState({ hudOpacity }), 'static').prims.find((q) => q.kind === 'image' && q.bitmap === 'e39747c8#2' && q.twoTone?.left[3] === 1)
    expect(fill(100)?.rgba[3]).toBeCloseTo(0.55, 5)
    expect(fill(200)?.rgba[3]).toBeCloseTo(1.1, 5)
  })
})