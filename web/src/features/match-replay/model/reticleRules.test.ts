// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// The hip reticle's record rules: the can-shoot pair switched through a binding into the states'
// `prop_active`, the intro on a weapon drawn, the hit tick's out animation, and arcs whose end is below
// their start (reticleScreens.ts; libtool cui b12b25bd; the arc build 0x141582f90).
import { describe, expect, it } from 'vitest'
import { CAN_SHOOT_SOURCE, HIT_OUT_ANIMATION, HIT_TICK_LIST, RETICLE_BODY, RETICLE_IN_ANIMATION, canShootSettleMs, reticlePrims, reticleScreenOf, setReticleScreens, type Argb, type ReticleMoment, type ReticlePrim, type SpecPart } from './reticleScreens'

const T = 'b12b25bd'
const ROOT = `${T}:root`
const GROUP = `${T}:group`
const empty: SpecPart = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
const weaponOf = (spec: SpecPart) => ({ weap: '0a1992bc', screen: 'h', aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec })
const ring = (id: string, parent: string, r: Record<string, number> = {}) => ({ id, parent, order: 0, type: 'vectorarcwidget', name: id, screen: T, r: { prop_width: 100, prop_height: 100, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, strokethickness: 4, strokeopacity: 1, ...r }, c: { strokecolor: [1, 1, 1, 1] as Argb } })

// The template's shape: the root (pivot 0.5) with the intro, the body group under it with the can-shoot
// pair, whose two states' own triggers are empty and whose sources are two screen bindings into
// the states' `prop_active` (the HUD set's export: the state's own id as the binding's target).
const template: SpecPart = {
  nodes: [
    { id: ROOT, order: 0, type: 'layout_container_widget', name: 'root', screen: T, r: { prop_width: 3840, prop_height: 2160 } },
    { id: RETICLE_BODY, parent: ROOT, order: 0, type: 'layout_container_widget', name: 'body', screen: T, r: { prop_width: 420, prop_height: 420, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 } },
    { id: GROUP, parent: RETICLE_BODY, order: 0, type: 'layout_container_widget', name: '#5da220ac', screen: T, r: { prop_width: 420, prop_height: 420 } },
    ring(`${T}:ring`, GROUP),
    { id: HIT_TICK_LIST, parent: ROOT, order: 1, type: 'viewonlylistwidget', name: 'hit_tick_list', screen: T, r: { prop_width: 30, prop_height: 30, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 } },
    { id: `${T}:tick`, parent: HIT_TICK_LIST, order: 0, type: 'layout_container_widget', name: '#14292226', screen: T, r: { prop_width: 30, prop_height: 30 } },
    ring(`${T}:tickring`, `${T}:tick`, { prop_width: 30, prop_height: 30 }),
  ],
  binds: [
    { target: '0e8e2535bb05218b', prop: 'prop_active', source: CAN_SHOOT_SOURCE, sourceNode: `${T}:dc`, screen: T },
    { target: '043f9cbea0346dbf', prop: 'prop_active', source: CAN_SHOOT_SOURCE, sourceNode: `${T}:dc`, conv: 1, screen: T },
  ],
  exprs: [],
  anims: [
    { name: RETICLE_IN_ANIMATION, input: 0, screen: T, tracks: [
      { node: ROOT, prop: 'prop_pivot_x', keys: [[0, 0.5]] }, { node: ROOT, prop: 'prop_pivot_y', keys: [[0, 0.5]] },
      { node: ROOT, prop: 'prop_scale_x', keys: [[0, 1.4], [1667, 1]] }, { node: ROOT, prop: 'prop_scale_y', keys: [[0, 1.4], [1667, 1]] },
      { node: ROOT, prop: 'prop_opacity', keys: [[0, 0], [1667, 1]] },
    ] },
    { name: 'hit_in_animation', input: 0, screen: T, tracks: [{ node: `${T}:tick`, prop: 'prop_opacity', keys: [[0, 1], [333, 0]] }] },
    { name: HIT_OUT_ANIMATION, input: 0, screen: T, tracks: [{ node: `${T}:tick`, prop: 'prop_opacity', keys: [[0, 0]] }] },
  ],
  states: [
    { group: '#c1331299', trigger: { target: '0e8e2535bb05218b', prop: 'prop_active', source: '#00000000', screen: T }, anim: { name: '#6891966e', input: 0, screen: T, tracks: [{ node: GROUP, prop: 'prop_opacity', keys: [[167, 1]] }] } },
    { group: '#c1331299', trigger: { target: '043f9cbea0346dbf', prop: 'prop_active', source: '#00000000', screen: T }, anim: { name: '#2e59e01c', input: 0, screen: T, tracks: [{ node: GROUP, prop: 'prop_opacity', keys: [[133, 0.35]] }] } },
  ],
}

const screenWith = (spec: SpecPart = empty) => (setReticleScreens({ template, weapons: { w: weaponOf(spec) }, scopes: {} }), reticleScreenOf('w')!)
const strokes = (prims: ReticlePrim[]) => prims.filter((p): p is Extract<ReticlePrim, { kind: 'stroke' }> => p.kind === 'stroke')
const at = (moment: Partial<ReticleMoment>, spec?: SpecPart) => reticlePrims(screenWith(spec), { aimCone: 0, bloomCone: 0, ...moment })
const bodyAlpha = (moment: Partial<ReticleMoment>) => strokes(at(moment))[0].rgba[3]
const width = (p: { pts: number[] }) => Math.max(...p.pts.filter((_, i) => i % 2 === 0)) - Math.min(...p.pts.filter((_, i) => i % 2 === 0))

describe('can-shoot pair (#c1331299 on canshootweapon, bound into the states)', () => {
  it('takes the binding into the state as its trigger', () => {
    const s = screenWith()
    expect(s.states.map((st) => [st.trigger.source, st.trigger.conv ?? 0])).toEqual([[CAN_SHOOT_SOURCE, 0], [CAN_SHOOT_SOURCE, 1]])
    expect(canShootSettleMs(s)).toBe(167)
  })
  it('keeps the reticle whole at rest and while it can fire', () => {
    expect(bodyAlpha({})).toBe(1)
    expect(bodyAlpha({ canShoot: { on: true, ageMs: 5000 } })).toBe(1)
  })
  it('dims to 0.35 over 133 ms when it cannot fire, and back over 167 ms', () => {
    expect(bodyAlpha({ canShoot: { on: false, ageMs: 0 } })).toBe(1)
    expect(bodyAlpha({ canShoot: { on: false, ageMs: 133 } })).toBeCloseTo(0.35, 6)
    expect(bodyAlpha({ canShoot: { on: false, ageMs: 2000 } })).toBeCloseTo(0.35, 6)
    expect(bodyAlpha({ canShoot: { on: true, ageMs: 0, priorMs: 2000 } })).toBeCloseTo(0.35, 6)
    expect(bodyAlpha({ canShoot: { on: true, ageMs: 167, priorMs: 2000 } })).toBe(1)
  })
})

describe('the intro (#0e73db54) when the weapon is drawn', () => {
  it('starts invisible at 1.4x and ends whole at 1x after 1667 ms', () => {
    expect(at({ drawn: { ageMs: 0 } }).length).toBe(0)
    const mid = strokes(at({ drawn: { ageMs: 833.5 } }))[0]
    expect(mid.rgba[3]).toBeCloseTo(0.5, 3)
    const rest = strokes(at({}))[0]
    expect(width(mid) / width(rest)).toBeCloseTo(1.2, 2)
    expect(strokes(at({ drawn: { ageMs: 1667 } }))[0].rgba[3]).toBe(1)
    expect(width(strokes(at({ drawn: { ageMs: 5000 } }))[0])).toBeCloseTo(width(rest), 6)
  })
})

describe('the hit tick out animation (hit_out_animation)', () => {
  it('fades with hit_in until the persist time, then the out animation hides it at once', () => {
    const tick = (ageMs: number) => strokes(at({ hit: { ageMs, kind: 'other' } })).length - 1
    expect(tick(100)).toBe(1)
    expect(tick(249)).toBe(1)
    expect(tick(250)).toBe(0)
    expect(tick(300)).toBe(0)
  })
})

describe('arcs whose end is below their start (the arc build 0x141582f90)', () => {
  const arc = (r: Record<string, number>) => ({ nodes: [ring('h:arc', GROUP, { prop_width: 200, prop_height: 200, ...r })], binds: [], exprs: [], anims: [], states: [] })
  const arcOf = (r: Record<string, number>) => strokes(at({}, arc(r))).find((p) => width(p) < 199 && Math.abs(width(p) - 100) > 1)
  it('runs back from the start to the end: 41 to -41 is the 82 degrees across 12 o\'clock', () => {
    const p = arcOf({ startingangle: 41, endingangle: -41 })!
    const ys = p.pts.filter((_, i) => i % 2 === 1)
    // All above the center (y up is negative), the chord 2 x 100 x sin 41 wide.
    expect(Math.max(...ys)).toBeLessThan(-70)
    expect(width(p)).toBeCloseTo(2 * 100 * Math.sin((41 * Math.PI) / 180), 0)
  })
  it('draws the same span either way round, trimmed along the start-to-end way', () => {
    const back = arcOf({ startingangle: 106, endingangle: 74 })!, fwd = arcOf({ startingangle: 74, endingangle: 106 })!
    expect(width(back)).toBeCloseTo(width(fwd), 6)
    const trimmed = arcOf({ startingangle: 45, endingangle: -45, endcompletion: 0.5 })!
    const xs = trimmed.pts.filter((_, i) => i % 2 === 0)
    expect(Math.min(...xs)).toBeGreaterThan(-1)
  })
  it('draws nothing only when both angles and completions meet', () => {
    expect(arcOf({ startingangle: 30, endingangle: 30 })).toBeUndefined()
  })
})
