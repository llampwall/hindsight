// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import type { SpecNode, SpecPart } from './reticleScreens'
import { SLOT_BACKDROP_QUADS, SLOT_BOX, SLOT_EMPTY_STATE, SLOT_ROOT, slotBackdropAt, slotBackdropLayers, type BitmapPixels, type SlotSample } from './slotBackdrop'

const HUD_WIRES: [number, number, number, number] = [1, 0.553, 0.784, 1]

/** The slot screen's backdrop path as `libtool cui af8a25b4` prints it (values the template's). */
function slotPart(): SpecPart {
  const nodes: SpecNode[] = [
    { id: SLOT_ROOT, type: 'layout_container_widget', name: '#79a28502', screen: 'bd9fbb75', r: { prop_scale_x: 0.9 }, c: { prop_tint_color: HUD_WIRES } },
    { id: 'box', parent: SLOT_ROOT, type: 'layout_container_widget', name: '#d734e251', screen: 'bd9fbb75', r: { prop_width: 150, prop_height: 94 } },
    { id: 'g1', parent: 'box', type: 'layout_container_widget', name: '#26169548', screen: 'bd9fbb75', r: {} },
    { id: SLOT_BACKDROP_QUADS[0], parent: 'g1', type: 'fui_two_tone_gradient_quad_widget', name: '#a4c50876', screen: 'bd9fbb75', r: { prop_alpha_blend_mode: 25, prop_opacity: 0.3, prop_scale_to_bounds: 0 }, c: { prop_tint_color: [1, 0.361, 0.361, 0.361] }, t: { prop_bitmap_reference: 'bitm:dd5dbc0a' } },
    { id: SLOT_BACKDROP_QUADS[1], parent: 'g1', type: 'fui_two_tone_gradient_quad_widget', name: '#a41cfe10', screen: 'bd9fbb75', r: { prop_scale_to_bounds: 0, prop_additive_blend: 1, prop_opacity: 0.75, prop_current_meter_value: 0, prop_edge_filter_amount: 0.5 }, c: { prop_color_right: [1, 1, 1, 1], prop_color_left: [0, 0, 0, 0] }, t: { prop_bitmap_reference: 'bitm:3b705542' } },
    { id: 'g2', parent: 'box', type: 'layout_container_widget', name: 'layoutcontainer', screen: 'bd9fbb75', r: {} },
    { id: 'stack', parent: 'g2', type: 'layout_container_widget', name: '#10b628c5', screen: 'bd9fbb75', r: { prop_orientation: 1 } },
    { id: SLOT_BACKDROP_QUADS[2], parent: 'stack', type: 'fui_two_tone_gradient_quad_widget', name: '#ce885514', screen: 'bd9fbb75', r: { prop_opacity: 0.5, prop_edge_filter_amount: 0.65, minedgefilteramount: 0, prop_current_meter_value: 0.8 }, c: { prop_color_right: [0, 0, 0, 0], prop_color_left: [1, 1, 1, 1], prop_tint_color: [1, 0, 0, 0] }, t: { prop_bitmap_reference: 'bitm:09904c52' } },
    { id: SLOT_BACKDROP_QUADS[3], parent: 'stack', type: 'fui_two_tone_gradient_quad_widget', name: '#02fb24f6', screen: 'bd9fbb75', r: { prop_alpha_blend_mode: 41, prop_tint_blend_mode: 1, prop_opacity: 0.25, prop_current_meter_value: 0.25, prop_edge_filter_amount: 0.65, prop_tint_blend_alpha: 0.2 }, c: { prop_color_right: [0, 1, 1, 1], prop_tint_color: [1, 1, 1, 1] }, t: { prop_bitmap_reference: 'bitm:dd5dbc0a' } },
  ]
  return { nodes, binds: [], exprs: [], anims: [], states: [] }
}

/** A 160 x 104 bitmap, opaque over the box (x 5..155, y 5..99), R 255, B from `blue(x, y)`. */
function bitmap(blue: (x: number, y: number) => number): BitmapPixels {
  const w = 160, h = 104, data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4
    const inside = x >= 5 && x < 155 && y >= 5 && y < 99
    data[o] = 255
    data[o + 2] = Math.round(255 * blue(x, y))
    data[o + 3] = inside ? 255 : 0
  }
  return { w, h, data }
}
// dd5dbc0a: blue 1 at the box's top to 0 at its bottom; 09904c52: 0.2 at the center rising to 1 at the edges.
const vertical = bitmap((_, y) => Math.max(0, Math.min(1, 1 - (y - 5) / 94)))
const centered = bitmap((x, y) => Math.min(1, 0.2 + 0.8 * Math.max(Math.abs(x - 80) / 75, Math.abs(y - 52) / 47) ** 3))
/** 3b705542: the outline, 3-unit uprights (x 6..8, 151..153) at 255 and the top and bottom rules at 46; blue 0 at the top to 1 at the bottom. */
const outline = ((): BitmapPixels => {
  const p = bitmap((_, y) => Math.max(0, Math.min(1, (y - 5) / 94)))
  const d = p.data as Uint8ClampedArray
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
    const o = (y * p.w + x) * 4
    const upright = (x >= 6 && x <= 8) || (x >= 151 && x <= 153)
    const rule = (y >= 5 && y <= 7) || (y >= 97 && y <= 99)
    d[o + 3] = y < 5 || y > 99 || x < 6 || x > 153 ? 0 : upright ? 255 : rule ? 46 : 0
  }
  return p
})()
const pixels = (b: string) => (b === 'dd5dbc0a' ? vertical : b === '09904c52' ? centered : b === '3b705542' ? outline : null)
const sample = (): SlotSample => ({ cover: [0, 0, 0, 0], light: [0, 0, 0] })

describe('slotBackdropLayers', () => {
  it("reads the four quads in draw order with the screen's tint chain and blends", () => {
    const layers = slotBackdropLayers(slotPart())!
    expect(layers.map((l) => l.bitmap)).toEqual(['dd5dbc0a', '3b705542', '09904c52', 'dd5dbc0a'])
    // The frame: hud_wires (no tint of its own), alpha-blended at 0.75: `prop_additive_blend` is not its blend.
    const frame = layers.splice(1, 1)[0]
    expect(frame.tint).toEqual([0.553, 0.784, 1])
    expect(frame.opacity).toBeCloseTo(0.75)
    expect(frame.additive).toBe(false)
    expect([frame.cur, frame.edge]).toEqual([0, 0.5])
    // The fill: hud_wires (the root, mode 0 over white) times its own 0.361, alpha-blended at 0.3.
    expect(layers[0].tint.map((v) => +v.toFixed(3))).toEqual([0.2, 0.283, 0.361])
    expect(layers[0].opacity).toBeCloseTo(0.3)
    expect(layers[0].additive).toBe(false)
    // The dark center: black (mode 0, its own black tint), not additive (no blend set on its path).
    expect(layers[1].tint).toEqual([0, 0, 0])
    expect(layers[1].additive).toBe(false)
    // The bottom light: 0.2 of the way from hud_wires to white (mode 1), additive.
    expect(layers[2].tint.map((v) => +v.toFixed(3))).toEqual([0.642, 0.827, 1])
    expect(layers[2].additive).toBe(true)
    expect(layers[2].left).toEqual([1, 1, 1, 1])
    expect(layers[2].right).toEqual([1, 1, 1, 0])
  })

  it("draws the empty slot in its state 0: the root's tint and opacity replaced (SLOT_EMPTY_STATE)", () => {
    const rest = slotBackdropLayers(slotPart())!
    const empty = slotBackdropLayers(slotPart(), SLOT_EMPTY_STATE)!
    // The frame takes the root's tint alone: the state's dark blue-grey instead of hud_wires, at 0.7 of its opacity.
    expect(empty[1].tint).toEqual([0.255, 0.29, 0.333])
    expect(empty[1].opacity).toBeCloseTo(rest[1].opacity * 0.7)
    expect(empty[0].tint.map((v) => +v.toFixed(3))).toEqual([0.092, 0.105, 0.12])
  })

  it('is null when the screen lacks a quad', () => {
    const part = slotPart()
    expect(slotBackdropLayers({ ...part, nodes: part.nodes.filter((n) => n.name !== '#ce885514') })).toBeNull()
  })
})

describe('slotBackdropAt', () => {
  const layers = slotBackdropLayers(slotPart())!
  it('covers the middle darker than the edges, and adds light at the bottom only', () => {
    const mid = slotBackdropAt(layers, pixels, SLOT_BOX[0] / 2, SLOT_BOX[1] / 2, sample())
    // Inside the frame's upright (box x 1..3).
    const edge = slotBackdropAt(layers, pixels, 5, SLOT_BOX[1] / 2, sample())
    const top = slotBackdropAt(layers, pixels, SLOT_BOX[0] / 2, 1, sample())
    const bottom = slotBackdropAt(layers, pixels, SLOT_BOX[0] / 2, SLOT_BOX[1] - 1, sample())
    // The fill 0.3, then black 0.5 at the center: 1 - 0.7 x 0.5 = 0.65.
    expect(mid.cover[3]).toBeCloseTo(0.65, 2)
    expect(edge.cover[3]).toBeLessThan(mid.cover[3])
    expect(edge.cover[3]).toBeGreaterThan(0.3)
    // The covering color stays dark: the fill's blue-grey times what the black leaves.
    expect(mid.cover[2] / mid.cover[3]).toBeLessThan(0.2)
    expect(top.light[2]).toBeCloseTo(0, 3)
    expect(bottom.light[2]).toBeGreaterThan(0.1)
    expect(bottom.light[0]).toBeLessThan(bottom.light[2])
  })

  it('draws the frame: hud_wires uprights, stronger at the bottom, a faint rule between', () => {
    // The upright at box x 2 (bitmap x 7): at the bottom Right (white, opaque) at 0.75.
    const low = slotBackdropAt(layers, pixels, 2, SLOT_BOX[1] - 4, sample())
    const high = slotBackdropAt(layers, pixels, 2, 4, sample())
    const inner = slotBackdropAt(layers, pixels, 20, SLOT_BOX[1] - 4, sample())
    expect(low.cover[3]).toBeGreaterThan(inner.cover[3] + 0.3)
    expect(high.cover[3]).toBeLessThan(low.cover[3])
    expect(high.cover[3]).toBeGreaterThan(inner.cover[3])
    // Light blue: its blue over its red as hud_wires's (1 / 0.553), under what the dark center leaves.
    expect(low.cover[2]).toBeGreaterThan(low.cover[0])
    // The bottom rule (bitmap y 98, A 46) over the inner box.
    const rule = slotBackdropAt(layers, pixels, 40, SLOT_BOX[1] - 1, sample())
    expect(rule.cover[2]).toBeGreaterThan(inner.cover[2])
  })

  it('draws nothing outside the bitmaps\' opaque area or without them', () => {
    const outside = slotBackdropAt(layers, pixels, -20, -20, sample())
    expect(outside.cover[3]).toBe(0)
    const none = slotBackdropAt(layers, () => null, 75, 47, sample())
    expect(none.cover[3]).toBe(0)
    expect(none.light).toEqual([0, 0, 0])
  })
})
