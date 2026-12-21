// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { cuiVertexRgb, parseReticleScreens, type ReticleScreens, type SpecTrack } from './reticleScreens'
import { mappingCurve, SHIELD_BAR_GROUP, SHIELD_SCREEN, shieldBarQuads, shieldGroupBox, shieldHealthQuads, shieldLightQuads, trackAt } from './shieldScreen'
import { SHIELD_GLOW_TOP } from './shieldAlert'
import { hudOpacityContext } from './hudOpacity'
import { SHIELD_SCREEN_CENTER_Y } from '../ui/shieldScreenPaint'
import { SHIELD_QUAD_H } from '../ui/shieldBarGeometry'

// The screens come from the user's install (reticle-screens.json, Go weaponicons.ReticleScreens);
// nothing of them is in the repository. RETICLE_SCREENS_JSON names a built file (format 6 or later);
// without it the tests that read the real screen are skipped.
const servedPath = process.env.RETICLE_SCREENS_JSON
const served: ReticleScreens | null = servedPath ? parseReticleScreens(JSON.parse(readFileSync(servedPath, 'utf8'))) : null

// A transition (type 2) with curve 1, and an exponent (type 9) of 2, as the screen's keys carry them.
const LATE = '02340000000000000000803f000000000000000000000000000000000c00000001000000000000000000803f'
const EXP2 = '09340000000000000000803f000000000000000000000000000000000c000000000000000000803f00000040'

describe('mappingCurve', () => {
  it('is linear without a function', () => {
    expect(mappingCurve(undefined, 0.3)).toBeCloseTo(0.3)
    expect(mappingCurve('', 0.3)).toBeCloseTo(0.3)
  })
  it('reads the transition curve index and the exponent', () => {
    expect(mappingCurve(LATE, 0.5)).toBeCloseTo(0.25)
    expect(mappingCurve(EXP2, 0.5)).toBeCloseTo(0.25)
    expect(mappingCurve(LATE, 1)).toBeCloseTo(1)
  })
})

describe('trackAt', () => {
  const pulse: SpecTrack = { node: 'n', prop: 'p', iterations: -1, keys: [[0, 0], [333, 1], [666, 0]], fn: [LATE, LATE, LATE] }
  it('runs each segment through its key curve and loops over the last key', () => {
    expect(trackAt(pulse, 0, [0])[0]).toBeCloseTo(0)
    expect(trackAt(pulse, 166.5, [0])[0]).toBeCloseTo(0.25)
    expect(trackAt(pulse, 333, [0])[0]).toBeCloseTo(1)
    expect(trackAt(pulse, 666 + 166.5, [0])[0]).toBeCloseTo(0.25)
  })
  it('holds the last key of a track that does not repeat', () => {
    expect(trackAt({ node: 'n', prop: 'p', keys: [[0, 1], [766, 0]] }, 2000, [0])[0]).toBe(0)
  })
})

describe.skipIf(!served?.hud?.[SHIELD_SCREEN])('shieldLightQuads (the served shield screen)', () => {
  const part = served?.hud?.[SHIELD_SCREEN] ?? (null as never)
  const size = (b: string) => served?.bitmapSizes?.[b] ?? null
  it('draws nothing while the shield holds', () => {
    expect(shieldLightQuads(part, { shield: 0.5, brokenAgeMs: null }, size)).toEqual([])
  })
  it('lays the glow along the helmet contour and plays the burst on the break', () => {
    const quads = shieldLightQuads(part, { shield: 0, brokenAgeMs: 100 }, size)
    const glow = quads.filter((q) => q.bitmap === 'f47d743f')
    expect(glow).toHaveLength(2)
    // The stack: 2 x 1080 centered on the canvas, its top at 120 - 242.
    const xs = glow.map((q) => [q.m[4], q.m[4] + q.m[0] * q.w].sort((a, b) => a - b))
    expect(xs.map((r) => r.map(Math.round))).toEqual([[840, 1920], [1920, 3000]])
    for (const q of glow) {
      expect(q.m[5]).toBeCloseTo(-122)
      expect(q.h).toBe(256)
      // The quads' own prop_opacity 2 times the root's `hudopacity` binding (the HUD Opacity setting's
      // part above 1: 2 at the viewer's default 200, 1 at the game's 100), multiplied down unclamped.
      expect(q.opacity).toBeCloseTo(2 * hudOpacityContext())
      // The group's red (1, 0.242, 0.242): the quads set no tint of their own. As the two-tone
      // program gets it: their white left color times it, through the CUI vertex decode.
      expect(q.tint).toEqual([1, 1, 1])
      expect(q.twoTone!.left[0]).toBeCloseTo(1); expect(q.twoTone!.left[1]).toBeCloseTo(cuiVertexRgb(0.242), 3)
      expect(q.twoTone?.edge).toBeCloseTo(0.5)
      // Cur: 0 -> 1 over 333 ms on the late curve: 100 ms in, (100 / 333)^2.
      expect(q.twoTone?.cur).toBeCloseTo((100 / 333) ** 2, 3)
    }
    const burst = quads.find((q) => q.bitmap === '7139ad8e')
    expect(burst).toBeDefined()
    // The group's red through the CUI vertex decode, as every textured quad's tint.
    expect(burst!.tint[1]).toBeCloseTo(cuiVertexRgb(0.242), 3)
    expect(burst!.flipY).toBe(true)
  })
  it('ends the burst after its 766 ms and keeps the glow', () => {
    const quads = shieldLightQuads(part, { shield: 0, brokenAgeMs: 1000 }, size)
    expect(quads.map((q) => q.bitmap)).toEqual(['f47d743f', 'f47d743f'])
  })
})

describe.skipIf(!served?.hud?.[SHIELD_SCREEN])('the bar and the glow on one layout (the served shield screen)', () => {
  const part = served?.hud?.[SHIELD_SCREEN] ?? (null as never)
  const size = (b: string) => served?.bitmapSizes?.[b] ?? null
  it('puts the bar group where the painter draws it', () => {
    const box = shieldGroupBox(part, SHIELD_BAR_GROUP, size)!
    expect(box).toEqual({ x: 1480, y: 80, w: 880, h: 64 })
    // The painter centers the group on the 940 x 80 quad whose middle is SHIELD_SCREEN_CENTER_Y.
    expect(SHIELD_SCREEN_CENTER_Y).toBe(box.y + box.h / 2)
    expect(SHIELD_SCREEN_CENTER_Y - SHIELD_QUAD_H / 2 + (SHIELD_QUAD_H - box.h) / 2).toBe(box.y)
  })
  it('puts the glow where the alert constants say', () => {
    const glow = shieldLightQuads(part, { shield: 0, brokenAgeMs: 1000 }, size)
    for (const q of glow) expect(q.m[5]).toBeCloseTo(SHIELD_GLOW_TOP)
  })
})

describe.skipIf(!served?.hud?.[SHIELD_SCREEN])('shieldBarQuads (the served shield screen)', () => {
  const part = served?.hud?.[SHIELD_SCREEN] ?? (null as never)
  const size = (b: string) => served?.bitmapSizes?.[b] ?? null
  const bar = (shield: number, chase = shield) => shieldBarQuads(part, { shield, brokenAgeMs: null, chase }, size)
  it('paints the track in the group tint times its own grey, normal blend, at its bitmap size', () => {
    const g = bar(1)
    expect(g).not.toBeNull()
    const track = g!.quads.find((q) => q.bitmap === '43cb4f34' && !q.clip)!
    expect(track.additive).toBe(false)
    expect(track.opacity).toBeCloseTo(0.75 * hudOpacityContext())
    expect(track.twoTone!.left[0]).toBeCloseTo(cuiVertexRgb(0.553 * 0.204), 3)
    expect(track.twoTone!.left[2]).toBeCloseTo(cuiVertexRgb(0.204), 3)
    expect([track.w, track.h]).toEqual([940, 64])
  })
  it('clips the fill container through the cmask whose Cur is the shield', () => {
    const fill = bar(0.4)!.quads.filter((q) => q.clip)
    expect(fill.length).toBeGreaterThan(0)
    expect(fill.every((q) => q.additive)).toBe(true)
    expect(fill[0].clip![0].bitmap).toBe('43cb4f34')
    expect(fill[0].clip![0].twoTone!.cur).toBeCloseTo(0.4)
    const tiles = fill.filter((q) => q.bitmap === '56fd7021')
    expect(tiles.length).toBe(2)
    expect(tiles[0].tile).toEqual([0.5, 0.5])
    // The not-recharging state lerps the group's #835c0245 halfway to white; a textured quad's tint
    // reaches its program through the CUI vertex decode.
    expect(tiles[0].tint[0]).toBeCloseTo(cuiVertexRgb((0.553 + 1) / 2), 2)
  })
  it('lays every bar quad and the cmask on one middle (the exe layout, scale_to_bounds 0 at the bitmap size)', () => {
    const g = bar(1)!
    const all = [...g.quads, ...g.quads.flatMap((q) => q.clip ?? [])]
    const middle = (q: { m: number[]; h: number }) => q.m[5] + q.h / 2
    // The bar's own quads (not the 256-tall tiles or the 128-tall cap and glints, centered too).
    for (const q of all) expect(middle(q)).toBeCloseTo(32, 5)
    const track = g.quads.find((q) => q.bitmap === '43cb4f34' && !q.clip)!
    const mask = all.find((q) => q.bitmap === '43cb4f34' && q !== track)!
    expect([track.m[4], track.m[5], track.w, track.h]).toEqual([mask.m[4], mask.m[5], mask.w, mask.h])
  })
  it('runs the chase band from the shield to the lagging shield', () => {
    const chase = bar(0.3, 0.6)!.quads.find((q) => q.bitmap === '1a61d06e')!
    expect(chase.twoTone!.min).toBeCloseTo(0.3)
    expect(chase.twoTone!.max).toBeCloseTo(0.6)
    expect(chase.twoTone!.right.slice(0, 3)).toEqual([1, 0.506, 0.506].map((v) => expect.closeTo(cuiVertexRgb(v), 2)))
  })
})

describe.skipIf(!served?.hud?.[SHIELD_SCREEN])('shieldHealthQuads (the served shield screen)', () => {
  const part = served?.hud?.[SHIELD_SCREEN] ?? (null as never)
  const size = (b: string) => served?.bitmapSizes?.[b] ?? null
  const quads = (shield: number, health: number) => shieldHealthQuads(part, { shield, brokenAgeMs: null, health }, size)!.quads

  it('draws the black backing, the lost-health band and the health fill, all on bitmap 30099cc7', () => {
    const q = quads(0, 0.6)
    expect(q.map((x) => x.bitmap)).toEqual(['30099cc7', '30099cc7', '30099cc7'])
    // #9b72b82f sets blend 41; #99f777cc sets only prop_additive_blend, which the exe does not read
    // for Additiveness, and no ancestor sets 41: it covers.
    expect(q.map((x) => !!x.additive)).toEqual([false, true, false])
    expect(q[0].twoTone!.left.slice(0, 3)).toEqual([0, 0, 0])
    const lost = q[1].twoTone!.right
    expect(lost[0]).toBeCloseTo(1, 6); expect(lost[1]).toBeCloseTo(cuiVertexRgb(0.242353), 5); expect(lost[2]).toBeCloseTo(cuiVertexRgb(0.242353), 5)
    expect(q[2].twoTone?.cur).toBeCloseTo(0.6, 6)
  })

  it('tints the health fill with #91607cab on the shield: amber when empty, toward white when full', () => {
    const empty = quads(0, 1)[2].twoTone!.left
    expect(empty[0]).toBeCloseTo(1, 5); expect(empty[1]).toBeCloseTo(cuiVertexRgb(0.7212794), 5); expect(empty[2]).toBeCloseTo(cuiVertexRgb(0.2486274), 5)
    // Full: the group's running tint (white lerped toward its blue 0.553, 0.784, 1 by the default 0.5)
    // lerped toward white by 0.65.
    const group = 1 + (0.5529412 - 1) * 0.5
    const full = quads(1, 1)[2].twoTone!.left
    expect(full[0]).toBeCloseTo(cuiVertexRgb(group + (1 - group) * 0.65), 4)
    expect(full[2]).toBeCloseTo(1, 5)
  })
})