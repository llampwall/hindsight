// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { readFileSync, writeFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { addLinearLight, boostTexels, DEFAULT_VFOV_RAD, encodeLight, evalExpression, evalTrack, lineFadeAt, linePrims, modulateTexels, paintReticleScreen, parseReticleScreens, quadAlpha, quadContentSize,reticleCones, reticlePrims, reticleScreenOf, RETICLE_BODY, ringFade, scopeScreenOf, setReticleScreens, sprintSettleMs, UI_FLAG_AIM_HELD, UI_FLAG_BLOOM_HELD, type Argb, type ReticleMoment, type ReticlePrim, type ReticleScreens, type SpecPart } from './reticleScreens'
import { hitTickAt, killMarkAt } from './hud3d_logic'
import { verticalFovOf, zoomedVerticalFovOf } from './fovLogic'
import { hudOpacityContext } from './hudOpacity'

// The screens are read from the user's install by the HUD build (reticle-screens.json, Go
// weaponicons.ReticleScreens); nothing of them is in the repository. RETICLE_SCREENS_JSON names a built
// file (the HUD set's, or the one TestReticleScreensFromGame keeps with RETICLE_OUT); without it the
// tests that read real screens are skipped.
const servedPath = process.env.RETICLE_SCREENS_JSON
const served: ReticleScreens | null = servedPath ? parseReticleScreens(JSON.parse(readFileSync(servedPath, 'utf8'))) : null
beforeAll(() => setReticleScreens(served))

const fills = (prims: ReticlePrim[]) => prims.filter((p): p is Extract<ReticlePrim, { kind: 'fill' }> => p.kind === 'fill')
const reach = (p: { pts: number[] }) => {
  let near = Infinity, far = 0
  for (let i = 0; i < p.pts.length; i += 2) {
    const d = Math.hypot(p.pts[i], p.pts[i + 1])
    near = Math.min(near, d)
    far = Math.max(far, d)
  }
  return { near, far }
}
// A line fill's centerline (`linePrims`: six points, start edge pair first and last, end pair in the
// middle): the distance of its start and of its end from the center. The polygon's own nearest point
// is off the start by the start taper's half width (the hit tick singles' 8, the kill lines' 6).
const axis = (p: { pts: number[] }) => {
  const q = p.pts
  return { near: Math.hypot((q[0] + q[10]) / 2, (q[1] + q[11]) / 2), far: Math.hypot((q[4] + q[6]) / 2, (q[5] + q[7]) / 2) }
}

describe.skipIf(!served)('reticleScreens (the served screens)', () => {
  const br75 = served ? (setReticleScreens(served), reticleScreenOf('hinf_br75')!) : (null as never)

  it('reads every weapon family the viewer labels', () => {
    expect(br75.weapon.screen).toBe('9bbb23ec')
    expect(reticleScreenOf('hinf_ma40_ar')?.weapon.screen).toBe('9dce37e0')
    expect(reticleScreenOf('hinf_not_a_weapon')).toBeNull()
  })

  it('sizes the cones with the exe projection under the field, held to the pixel bounds', () => {
    // The field is the drawn vertical (`verticalFovOf`: the setting a 4:3 horizontal angle, 0.785 of
    // the camera's vertical drawn): 49.1 degrees at 78, 72.1 at 108.
    // BR75 at a 78-degree field: 2160 x tan(0.0384 / 2) / tan(0.857 / 2) = 91, held to its 70 maximum
    // (the 4K capture).
    const v78 = (verticalFovOf(78) * Math.PI) / 180
    expect(reticleCones(br75.weapon, v78)).toEqual({ aim: 70, bloom: 20 })
    // At Jordan's 108 the half-angle spans 57, inside the bounds.
    expect(reticleCones(br75.weapon, DEFAULT_VFOV_RAD).aim).toBeCloseTo(57.0, 1)
    // The M41 sets Don't animate Aim Assist; its capture (mk-vi-hud.png) shows a cone of about 212
    // (bars a x 0.16 = 34 units wide), inside its 150..500 bounds.
    const m41 = reticleScreenOf('hinf_m41_spnkr')!.weapon
    expect(m41.uiFlags & 0x20).toBe(0x20)
    expect(reticleCones(m41, v78).aim).toBeCloseTo(206.5, 0)
    // The MA40 (no bounds): its full autoaim angle 0.0524 at 108 spans 77.7; its rest bloom, the error
    // angle 0.00436 as a half-angle, 13.0.
    const ma40 = reticleScreenOf('hinf_ma40_ar')!.weapon
    const c = reticleCones(ma40, DEFAULT_VFOV_RAD)
    expect(c.aim).toBeCloseTo(77.7, 1)
    expect(c.bloom).toBeCloseTo(12.95, 1)
  })

  it('keeps a cone whose ui flag is set at the unzoomed field while zoomed, and projects the others through the zoomed one', () => {
    // A 1.6x sight at 108 on 16:9 (`zoomedVerticalFovOf`).
    const zoomed = (zoomedVerticalFovOf(108, 1.6, 16 / 9) * Math.PI) / 180
    // The BR75 sets Don't animate Aim Assist (0x20): its aim cone is 57 at the hip and zoomed.
    expect(br75.weapon.uiFlags & UI_FLAG_AIM_HELD).toBe(UI_FLAG_AIM_HELD)
    expect(reticleCones(br75.weapon, DEFAULT_VFOV_RAD, 0, zoomed).aim).toBeCloseTo(reticleCones(br75.weapon, DEFAULT_VFOV_RAD).aim, 6)
    expect(reticleCones(br75.weapon, DEFAULT_VFOV_RAD, 0, zoomed).aim).toBeCloseTo(57.0, 1)
    // The MA40 sets neither flag and has no bounds: zoomed, both its cones span more of the canvas.
    const ma40 = reticleScreenOf('hinf_ma40_ar')!.weapon
    expect(ma40.uiFlags & (UI_FLAG_AIM_HELD | UI_FLAG_BLOOM_HELD)).toBe(0)
    const hip = reticleCones(ma40, DEFAULT_VFOV_RAD)
    const z = reticleCones(ma40, DEFAULT_VFOV_RAD, 0, zoomed)
    const ratio = Math.tan(DEFAULT_VFOV_RAD / 2) / Math.tan(zoomed / 2)
    expect(z.aim).toBeCloseTo(hip.aim * ratio, 6)
    expect(z.bloom).toBeCloseTo(hip.bloom * ratio, 6)
    expect(z.aim).toBeGreaterThan(hip.aim)
  })

  it('draws the BR75 at rest as its 4K screenshot: four 32-unit ticks 12 units out, four arcs, no hit or kill', () => {
    const prims = reticlePrims(br75, { aimCone: 70, bloomCone: 20 })
    const ticks = fills(prims)
    expect(ticks).toHaveLength(4)
    for (const t of ticks) {
      const { near, far } = reach(t)
      expect(near).toBeCloseTo(12, 0)
      expect(far).toBeGreaterThan(43)
      expect(far).toBeLessThan(45)
    }
    const arcs = prims.filter((p) => p.kind === 'stroke')
    expect(arcs).toHaveLength(4)
    // The arcs' ring: the 70 cone less its padding 3, stroked 4 wide outside: 32 to 36 from the center.
    for (const a of arcs) expect(reach(a).near).toBeCloseTo(34, 0)
  })

  it('draws the hit tick: four single lines from the 32-unit boxes on the aim cone\'s corners, in the other-hit tint, shrinking and fading', () => {
    const at0 = reticlePrims(br75, { aimCone: 70, bloomCone: 20, hit: { ageMs: 0, kind: 'other' } })
    const ticks = fills(at0).filter((p) => reach(p).far > 60)
    expect(ticks).toHaveLength(4)
    for (const t of ticks) {
      // Each line starts on the cone container's corner (its box's origin) and runs 40 out.
      expect(axis(t).near).toBeCloseTo(Math.SQRT2 * 35, 0)
      expect(axis(t).far).toBeCloseTo(Math.SQRT2 * 35 + 40, 0)
      // The other-hit state sets the container's tint (#59adba6e), replacing its own.
      expect(t.rgba[0]).toBeCloseTo(0.846, 2)
      // Opacity 1 times the root's `hudopacity` binding (the HUD Opacity setting's part above 1: 2 at
      // the viewer's default 200, 1 at the game's 100), multiplied down unclamped.
      expect(t.rgba[3]).toBeCloseTo(hudOpacityContext(), 5)
    }
    const later = fills(reticlePrims(br75, { aimCone: 70, bloomCone: 20, hit: { ageMs: 166.5, kind: 'other' } })).filter((p) => reach(p).near > 45)
    expect(later).toHaveLength(4)
    expect(later[0].rgba[3]).toBeCloseTo(0.5 * hudOpacityContext(), 2)
    expect(axis(later[0]).far - axis(later[0]).near).toBeCloseTo(22.5, 0)
  })

  it('draws the headshot tick as doubled, longer lines in the container\'s own tint', () => {
    const ticks = fills(reticlePrims(br75, { aimCone: 70, bloomCone: 20, hit: { ageMs: 0, kind: 'headshot' } })).filter((p) => reach(p).far > 60)
    expect(ticks).toHaveLength(8)
    for (const t of ticks) {
      expect(reach(t).far).toBeCloseTo(110, 0)
      expect(t.rgba[0]).toBeCloseTo(0.773, 2)
    }
  })

  it('tints a friendly hit blue', () => {
    const ticks = fills(reticlePrims(br75, { aimCone: 70, bloomCone: 20, hit: { ageMs: 0, kind: 'friendly' } })).filter((p) => reach(p).far > 60)
    expect(ticks).toHaveLength(4)
    expect(ticks[0].rgba[2]).toBeCloseTo(1, 2)
    expect(ticks[0].rgba[0]).toBeCloseTo(0.349, 2)
  })

  it('draws the kill marker in red: four lines from a 250 box closing to 6 (the capture: from about 130 out, closing in 200 ms), and the burst', () => {
    const at0 = reticlePrims(br75, { aimCone: 70, bloomCone: 20, kill: { ageMs: 0 } })
    const lines = fills(at0).filter((p) => p.additive)
    expect(lines).toHaveLength(4)
    for (const l of lines) {
      expect(axis(l).near).toBeCloseTo(Math.SQRT2 * 125, 0)
      expect(l.rgba[0]).toBeCloseTo(1, 5)
      expect(l.rgba[1]).toBeCloseTo(0.427, 2)
      expect(l.fade).toBeDefined()
    }
    // The second burst fades in from 0 over its first 100 ms.
    expect(at0.filter((p) => p.kind === 'image')).toHaveLength(1)
    expect(reticlePrims(br75, { aimCone: 70, bloomCone: 20, kill: { ageMs: 50 } }).filter((p) => p.kind === 'image')).toHaveLength(2)
    const at200 = fills(reticlePrims(br75, { aimCone: 70, bloomCone: 20, kill: { ageMs: 200 } })).filter((p) => p.additive)
    // Closed to the 6 box, each 20-unit line runs out from the box's corner, never across the center.
    for (const l of at200) {
      expect(axis(l).near).toBeCloseTo(Math.SQRT2 * 3, 0)
      expect(axis(l).far).toBeCloseTo(Math.SQRT2 * 3 + 20, 0)
    }
    expect(fills(reticlePrims(br75, { aimCone: 70, bloomCone: 20, kill: { ageMs: 950 } })).filter((p) => p.additive)).toHaveLength(0)
  })
})

describe.skipIf(!served)('every weapon screen', () => {
  it('starts every hit tick line on its aim cone\'s corner and runs it outward, the center clear, whatever the cone', () => {
    const tickFills = (s: NonNullable<ReturnType<typeof reticleScreenOf>>, aimCone: number, bloomCone: number, kind: 'other' | 'headshot') => {
      const rest = new Set(fills(reticlePrims(s, { aimCone, bloomCone })).map((p) => p.pts.join(',')))
      return fills(reticlePrims(s, { aimCone, bloomCone, hit: { ageMs: 0, kind } })).filter((p) => !rest.has(p.pts.join(',')))
    }
    for (const key of Object.keys(served!.weapons)) {
      const s = reticleScreenOf(key)!
      const cones = reticleCones(s.weapon, DEFAULT_VFOV_RAD)
      // The weapon's own cone, and the small cones that used to cross (the S7's 6, a screenless 0).
      for (const aim of [cones.aim, 6, 0]) {
        const singles = tickFills(s, aim, cones.bloom, 'other')
        expect(singles, `${key} at ${aim}`).toHaveLength(4)
        for (const t of singles) {
          const { near, far } = axis(t)
          expect(near, `${key} at ${aim}`).toBeCloseTo((Math.SQRT2 * aim) / 2, 0)
          expect(far, `${key} at ${aim}`).toBeCloseTo((Math.SQRT2 * aim) / 2 + 40, 0)
        }
        for (const t of tickFills(s, aim, cones.bloom, 'headshot')) expect(reach(t).near, `${key} headshot at ${aim}`).toBeGreaterThan((Math.SQRT2 * aim) / 2 - 9)
      }
    }
  })

  it('lays out at rest into finite primitives near the center', () => {
    const survey: string[] = []
    for (const key of Object.keys(served!.weapons)) {
      const s = reticleScreenOf(key)!
      const cones = reticleCones(s.weapon, DEFAULT_VFOV_RAD)
      const prims = reticlePrims(s, { aimCone: cones.aim, bloomCone: cones.bloom })
      let far = 0
      for (const p of prims) {
        if (p.kind === 'image' || p.kind === 'text') continue
        expect(p.pts.every(Number.isFinite)).toBe(true)
        far = Math.max(far, reach(p).far)
      }
      expect(far).toBeLessThan(1080)
      survey.push(`${key}: aim ${cones.aim.toFixed(1)} bloom ${cones.bloom.toFixed(1)} prims ${prims.length} reach ${far.toFixed(0)}${s.unsupported.length ? ` not drawn: ${s.unsupported.join(',')}` : ''}`)
    }
    // RETICLE_SURVEY=<file> writes each screen's cones, primitive count, reach and undrawn element types;
    // RETICLE_SURVEY_PRIMS=<file> each screen's primitives at rest (to rasterize for a side by side),
    // under the horizontal field RETICLE_SURVEY_FOV (degrees; the default 108 without it).
    if (process.env.RETICLE_SURVEY) writeFileSync(process.env.RETICLE_SURVEY, survey.join('\n') + '\n')
    if (process.env.RETICLE_SURVEY_PRIMS) {
      const all: Record<string, ReticlePrim[]> = {}
      for (const key of Object.keys(served!.weapons)) {
        const s = reticleScreenOf(key)!
        const fov = Number(process.env.RETICLE_SURVEY_FOV)
        const cones = reticleCones(s.weapon, fov > 0 ? (verticalFovOf(fov) * Math.PI) / 180 : DEFAULT_VFOV_RAD)
        all[key] = reticlePrims(s, { aimCone: cones.aim, bloomCone: cones.bloom })
      }
      writeFileSync(process.env.RETICLE_SURVEY_PRIMS, JSON.stringify(all))
    }
    // RETICLE_SURVEY_SCOPES=<file> every sight screen's primitives, zoomed in at each of its levels
    // (key `<weapon>@<level>`), for a side by side with a scoped capture.
    if (process.env.RETICLE_SURVEY_SCOPES) {
      const all: Record<string, ReticlePrim[]> = {}
      for (const [key, w] of Object.entries(served!.weapons)) {
        const s = scopeScreenOf(key)
        if (!s) continue
        ;(w.mags ?? []).forEach((mag, i) => {
          all[`${key}@${i + 1}`] =reticlePrims(s, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: i + 1, mag } })
        })
      }
      writeFileSync(process.env.RETICLE_SURVEY_SCOPES, JSON.stringify(all))
    }
    // RETICLE_SURVEY_MOMENTS=<file> one weapon's (RETICLE_SURVEY_KEY) primitives under an aim cone
    // (RETICLE_SURVEY_CONE) at a hit tick's or the kill marker's ages, every 33.3 ms (a 30 fps capture's
    // frames), for a frame-by-frame side by side with a capture.
    if (process.env.RETICLE_SURVEY_MOMENTS) {
      const s = reticleScreenOf(process.env.RETICLE_SURVEY_KEY ?? 'hinf_ma40_ar')!
      const aim = Number(process.env.RETICLE_SURVEY_CONE) || reticleCones(s.weapon, DEFAULT_VFOV_RAD).aim
      const bloom = reticleCones(s.weapon, DEFAULT_VFOV_RAD).bloom
      const out: Record<string, ReticlePrim[]> = {}
      for (let f = 0; f < 12; f++) {
        const ageMs = (f * 1000) / 30
        out[`hit ${f}`] = reticlePrims(s, { aimCone: aim, bloomCone: bloom, hit: { ageMs, kind: 'other' } })
        out[`kill ${f}`] = reticlePrims(s, { aimCone: aim, bloomCone: bloom, hit: { ageMs, kind: 'other' }, kill: { ageMs } })
      }
      writeFileSync(process.env.RETICLE_SURVEY_MOMENTS, JSON.stringify(out))
    }
  })
})

// Four weapons the lead's look found drawing a dot or nothing at rest (Hydra, Pulse Carbine:
// center dot; Stalker Rifle, VK78 Commando: nothing), though all four have full hip reticles in the
// game. Checked against the served screens: reticlePrims at rest (no sprint, no sight) draws a full
// reticle for every one of them (a BR75-sized element count and reach, not a lone dot). Hydra has no
// sight screen (scope undefined, never zoomed) but has the template's sprint collapse; Pulse Carbine,
// Stalker and VK78 Commando each name a sight screen (scope set), so a zoomed instant replaces their
// hip screen with it (aimHud.ts: `aimHudAt` draws the sight instead of the hip reticle while zoomed).
// CONFIRMED from the data and this code path: the parser and drawer are not the cause for any of the
// four; what the lead saw is state-dependent (sprinting collapses the hip screen to the template's
// dot; a zoomed instant replaces it with the sight screen), not a draw bug. No fix applies here.
describe.skipIf(!served)('the four weapons the lead saw draw a dot or nothing', () => {
  const restPrims = (key: string) => {
    const s = reticleScreenOf(key)!
    const cones = reticleCones(s.weapon, DEFAULT_VFOV_RAD)
    return reticlePrims(s, { aimCone: cones.aim, bloomCone: cones.bloom })
  }
  it('draws a full reticle (not a lone dot) for the Hydra, Pulse Carbine, Stalker Rifle and VK78 Commando at rest', () => {
    for (const key of ['hinf_hydra', 'hinf_pulse_carbine', 'hinf_stalker_rifle', 'hinf_vk78_commando']) {
      const prims = restPrims(key)
      expect(prims.length, key).toBeGreaterThan(3)
      const far = Math.max(...prims.flatMap((p) => (p.kind === 'fill' || p.kind === 'stroke' ? reach(p).far : 0)))
      expect(far, key).toBeGreaterThan(5)
    }
  })
  it('names a sight screen for Pulse Carbine, Stalker Rifle and VK78 Commando (a zoomed instant hides their hip screen by design); the Hydra names none (never zoomed, only the sprint dot applies)', () => {
    expect(served!.weapons.hinf_hydra.scope).toBeUndefined()
    expect(served!.weapons.hinf_pulse_carbine.scope).toBeTruthy()
    expect(served!.weapons.hinf_stalker_rifle.scope).toBeTruthy()
    expect(served!.weapons.hinf_vk78_commando.scope).toBeTruthy()
  })
})

describe('evalTrack and evalExpression', () => {
  it('interpolates keys and starts a late first key from the un-animated value', () => {
    expect(evalTrack([[0, 40], [333, 5]], 166.5, [80])[0]).toBeCloseTo(22.5)
    expect(evalTrack([[933, 0]], 466.5, [1])[0]).toBeCloseTo(0.5)
  })
  it('evaluates the screens\' expressions', () => {
    expect(evalExpression('(16+(a*21.8))*2', { a: 1 })).toBeCloseTo(75.6)
    expect(evalExpression('0.5 <= a && a < 1', { a: 0.7 })).toBe(1)
    expect(evalExpression('a==4||a==5||a==6', { a: 2 })).toBe(0)
  })
})

describe('hit tick and kill marker timing', () => {
  it('keeps the last hit for the tick persist time, friendly or not', () => {
    const ticks = { ms: [1000, 2000], friendly: [false, true] }
    expect(hitTickAt(ticks, 999)).toBeNull()
    expect(hitTickAt(ticks, 1100)).toEqual({ ageMs: 100, kind: 'other' })
    expect(hitTickAt(ticks, 1250)).toBeNull()
    expect(hitTickAt(ticks, 2010)).toEqual({ ageMs: 10, kind: 'friendly' })
  })
  it('shows the headshot state on a headshot kill\'s fatal hit', () => {
    const ticks = { ms: [1000, 1100], friendly: [false, false], headshot: [false, true] }
    expect(hitTickAt(ticks, 1050)).toEqual({ ageMs: 50, kind: 'other' })
    expect(hitTickAt(ticks, 1150)).toEqual({ ageMs: 50, kind: 'headshot' })
  })
  it('plays the kill marker for its animation\'s length', () => {
    expect(killMarkAt([5000], 5900)).toEqual({ ageMs: 900 })
    expect(killMarkAt([5000], 5933)).toBeNull()
  })
})

// The template's sprint state group #8ca0a756 (libtool cui b12b25bd): on `issprinting` the center dot
// container #7980b255 goes to opacity 1 at 0 ms and the body #1946c16a to 0 at 66 ms; the `conv 1`
// state hides the dot at 0 ms and brings the body back to 1 at 66 ms.
describe('sprint states', () => {
  const T = 'b12b25bd'
  const DOT = `${T}:dot`
  const trigger = (conv?: number) => ({ target: 'state', prop: 'prop_active', source: 'issprinting', sourceNode: `${T}:dc`, sourceType: 'weaponreticledc', screen: T, ...(conv ? { conv } : {}) })
  const fade = (dot: number, body: number) => [{ node: DOT, prop: 'prop_opacity', keys: [[0, dot]] }, { node: RETICLE_BODY, prop: 'prop_opacity', keys: [[66, body]] }]
  const template: SpecPart = {
    nodes: [
      { id: `${T}:root`, order: 0, type: 'layout_container_widget', name: 'root', screen: T, r: { prop_width: 3840, prop_height: 2160 } },
      { id: RETICLE_BODY, parent: `${T}:root`, order: 0, type: 'layout_container_widget', name: 'body', screen: T, r: { prop_width: 420, prop_height: 420, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 } },
      { id: `${T}:ring`, parent: RETICLE_BODY, order: 0, type: 'vectorarcwidget', name: 'ring', screen: T, r: { prop_width: 100, prop_height: 100, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, strokethickness: 3, strokeopacity: 1 }, c: { strokecolor: [1, 1, 1, 1] as Argb } },
      { id: DOT, parent: `${T}:root`, order: 1, type: 'layout_container_widget', name: 'dotbox', screen: T, r: { prop_width: 16, prop_height: 16, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_opacity: 0 } },
      { id: `${T}:dotarc`, parent: DOT, order: 0, type: 'vectorarcwidget', name: 'dot', screen: T, r: { prop_width: 4, prop_height: 4, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, fillopacity: 1 }, c: { fillcolor: [1, 1, 1, 1] as Argb } },
    ],
    binds: [], exprs: [], anims: [],
    states: [
      { group: '#8ca0a756', trigger: trigger(1), anim: { name: 'off', input: 0, screen: T, tracks: fade(0, 1) } },
      { group: '#8ca0a756', trigger: trigger(), anim: { name: 'on', input: 0, screen: T, tracks: fade(1, 0) } },
    ],
  }
  const empty = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
  const weapon = { weap: '0a1992bc', screen: 'h', aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec: empty }
  const screen = () => (setReticleScreens({ template, weapons: { w: weapon }, scopes: {} }), reticleScreenOf('w')!)
  // The dot is a 4-unit fill at the center; the body's ring is a 100-unit stroke.
  const look = (moment: Partial<ReticleMoment>) => {
    const prims = reticlePrims(screen(), { aimCone: 0, bloomCone: 0, ...moment })
    const dot = prims.find((p) => p.kind === 'fill' && reach(p).far < 3)
    const ring = prims.find((p) => p.kind === 'stroke')
    return { dot: dot ? dot.rgba[3] : 0, ring: ring ? ring.rgba[3] : 0 }
  }

  it('draws the weapon reticle and no dot when the film has no sprint, as before', () => {
    expect(look({})).toEqual({ dot: 0, ring: 1 })
    expect(look({ sprint: undefined, markersOnly: false })).toEqual({ dot: 0, ring: 1 })
  })

  it('collapses to the dot while sprinting: the dot at once, the body gone after 66 ms', () => {
    const start = look({ sprint: { on: true, ageMs: 0 } })
    expect(start.dot).toBe(1)
    expect(start.ring).toBe(1)
    expect(look({ sprint: { on: true, ageMs: 33 } }).ring).toBeCloseTo(0.5, 5)
    expect(look({ sprint: { on: true, ageMs: 500 } })).toEqual({ dot: 1, ring: 0 })
  })

  it('restores the weapon reticle when the sprint ends: the dot gone at once, the body back over 66 ms', () => {
    const end = look({ sprint: { on: false, ageMs: 0, priorMs: 2000 } })
    expect(end).toEqual({ dot: 0, ring: 0 })
    expect(look({ sprint: { on: false, ageMs: 33, priorMs: 2000 } }).ring).toBeCloseTo(0.5, 5)
    expect(look({ sprint: { on: false, ageMs: 66, priorMs: 2000 } })).toEqual({ dot: 0, ring: 1 })
    // A sprint shorter than the fade: the body comes back from where it had faded to.
    expect(look({ sprint: { on: false, ageMs: 0, priorMs: 33 } }).ring).toBeCloseTo(0.5, 5)
  })

  it('the template alone (markers only) draws neither body nor dot, and the settle time is the data\'s 66 ms', () => {
    expect(look({ sprint: { on: true, ageMs: 500 }, markersOnly: true })).toEqual({ dot: 0, ring: 0 })
    expect(look({ markersOnly: true })).toEqual({ dot: 0, ring: 0 })
    expect(sprintSettleMs(screen())).toBe(66)
  })

  it('a scope screen at a zoom is unchanged by the sprint flag at rest', () => {
    expect(look({ sight: { amount: 1, level: 1, mag: 2 } })).toEqual({ dot: 0, ring: 1 })
  })
})

// A hip screen's own state groups play from their sources, generically (by source kind, never by
// weapon): the Heatwave's shape (73a17690: a pair on `isinaltmode`, the `conv 1` state at rest), a pair
// on the plasma weapons' overheat context (98901cd9: `overheatdc` #be54fcb0, a property the viewer has
// no value for, so neither state plays and the data values stay), and the template's own states (the
// zoom pair here) left to the template's events.
describe('hip screen state groups', () => {
  const T = 'b12b25bd', W = 'w'
  const bar = { id: `${W}:bar`, order: 0, type: 'vectorlinewidget', name: 'bar', screen: W, r: { length: 50, strokethickness: 4, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 } }
  const vent = { id: `${W}:vent`, order: 1, type: 'vectorlinewidget', name: 'vent', screen: W, r: { length: 80, strokethickness: 4, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 } }
  const len = (node: string, l: number) => ({ node, prop: 'length', keys: [[0, l]] })
  const trig = (source: string, sourceNode: string, sourceType: string, conv?: number) => ({ target: 'state', prop: 'prop_active', source, sourceNode, sourceType, screen: W, ...(conv ? { conv } : {}) })
  const spec: SpecPart = {
    nodes: [bar, vent, { id: `${W}:heat`, order: 2, type: 'overheatdc', name: 'overheatdc', screen: '98901cd9' }],
    binds: [], exprs: [], anims: [],
    states: [
      { group: '#3cde1626', trigger: trig('isinaltmode', `${T}:dc`, 'weaponreticledc'), anim: { name: 'alt', input: 0, screen: W, tracks: [len(bar.id, 200)] } },
      { group: '#3cde1626', trigger: trig('isinaltmode', `${T}:dc`, 'weaponreticledc', 1), anim: { name: 'rest', input: 0, screen: W, tracks: [len(bar.id, 120)] } },
      { group: '#02c63a69', trigger: trig('#be54fcb0', `${W}:heat`, ''), anim: { name: 'venting', input: 0, screen: W, tracks: [len(vent.id, 10)] } },
      { group: '#02c63a69', trigger: trig('#be54fcb0', `${W}:heat`, '', 1), anim: { name: 'cool', input: 0, screen: W, tracks: [len(vent.id, 20)] } },
    ],
  }
  const template: SpecPart = {
    nodes: [], binds: [], exprs: [], anims: [],
    states: [{ group: '#d6a68a03', trigger: { ...trig('zoomlevel', `${T}:dc`, 'weaponreticledc', 1), screen: T }, anim: { name: 'tz', input: 0, screen: T, tracks: [len(bar.id, 999)] } }],
  }
  const weapon = { weap: '2ac9c2ff', screen: W, aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec }
  const lengths = (moment: Partial<ReticleMoment> = {}) => {
    setReticleScreens({ template, weapons: { any: weapon } })
    const prims = fills(reticlePrims(reticleScreenOf('any')!, { aimCone: 0, bloomCone: 0, ...moment }))
    return prims.map((p) => Math.round(reach(p).far))
  }

  it('plays the alt-mode pair from its source: the rest state at the hip, the alt state when zoomed', () => {
    expect(lengths()[0]).toBe(120)
    expect(lengths({ sight: { amount: 1, level: 1, mag: 1 } })[0]).toBe(200)
  })

  it('the film\'s alternate mode at the hip plays the pair, whatever the sight says', () => {
    expect(lengths({ alt: { on: true, ageMs: 1000, priorMs: Infinity } })[0]).toBe(200)
    expect(lengths({ alt: { on: false, ageMs: 1000, priorMs: 500 }, sight: { amount: 1, level: 1, mag: 1 } })[0]).toBe(120)
  })

  it('the switch plays its transition, each way from where the other state had brought it', () => {
    const turn = (l: number) => ({ node: bar.id, prop: 'length', keys: [[400, l]] })
    const [on, off, ...rest] = spec.states
    const turning = { ...weapon, spec: { ...spec, states: [{ ...on, anim: { ...on.anim, tracks: [turn(200)] } }, off, ...rest] } }
    const at = (alt: ReticleMoment['alt']) => {
      setReticleScreens({ template, weapons: { any: turning } })
      return Math.round(reach(fills(reticlePrims(reticleScreenOf('any')!, { aimCone: 0, bloomCone: 0, alt }))[0]).far)
    }
    expect(at({ on: true, ageMs: 0, priorMs: Infinity })).toBe(120)
    expect(at({ on: true, ageMs: 200, priorMs: Infinity })).toBe(160)
    expect(at({ on: true, ageMs: 400, priorMs: Infinity })).toBe(200)
    expect(at({ on: false, ageMs: 0, priorMs: 1000 })).toBe(120)
  })

  // The Heatwave's box (73a17690 @7a965e): its width 45 in the alt mode, else the aim cone's; its height
  // the other way round, through the same source with `conv` 1.
  it('a bind with conv 1 holds when its source does not: a level box at rest, an upright one in the alt mode', () => {
    const root = { id: `${W}:root`, order: 0, type: 'layout_container_widget', name: 'root', screen: W, r: {} }
    const side = (id: string, order: number, angle: number, end: Record<string, number>) => ({ ...bar, id: `${W}:${id}`, parent: root.id, order, r: { length: 1, strokethickness: 1, angle, ...end } })
    const pick = (id: string) => ({ id: `${W}:${id}`, order: 1, type: 'decision_maker', name: id, screen: W, r: { prop_then: 45 } })
    const bind = (target: string, prop: string, source: string, sourceNode: string, more = {}) => ({ target: `${W}:${target}`, prop, source, sourceNode, screen: W, ...more })
    const dc = { sourceType: 'weaponreticledc', ctx: true }
    const box: SpecPart = {
      nodes: [{ ...root, r: { prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 } }, pick('w'), pick('h'),
        side('right', 0, 0, { prop_horizontal_alignment: 1, prop_vertical_alignment: 0.5 }), side('bottom', 1, 90, { prop_horizontal_alignment: 0.5, prop_vertical_alignment: 1 })],
      binds: [
        bind('w', 'prop_if', 'isinaltmode', `${T}:dc`, dc), bind('w', 'prop_else', 'fovadjustedaimassist_adjustedconeincanvasunitsx', `${T}:dc`, dc),
        bind('h', 'prop_if', 'isinaltmode', `${T}:dc`, { ...dc, conv: 1 }), bind('h', 'prop_else', 'fovadjustedaimassist_adjustedconeincanvasunitsy', `${T}:dc`, dc),
        bind('root', 'prop_width', '#4c6b7e16', `${W}:w`), bind('root', 'prop_height', '#4c6b7e16', `${W}:h`),
      ],
      exprs: [], anims: [], states: [],
    }
    const size = (on: boolean) => {
      setReticleScreens({ template, weapons: { any: { ...weapon, spec: box } } })
      const prims = fills(reticlePrims(reticleScreenOf('any')!, { aimCone: 150, bloomCone: 0, alt: { on, ageMs: 1000, priorMs: 1000 } }))
      // Each line starts on its side of the box and runs 1 unit out.
      return [Math.max(...prims[0].pts.filter((_, i) => i % 2 === 0)) - 1, Math.max(...prims[1].pts.filter((_, i) => i % 2 === 1)) - 1].map((v) => 2 * v)
    }
    expect(size(false)).toEqual([150, 45])
    expect(size(true)).toEqual([45, 150])
  })

  // The twins of the Mangler's, the Ravager's and the Heatwave's screens: which side of its own box each draws.
  it('a polygon\'s span starts at its base angle, and runs backwards when its end comes first', () => {
    const side = (r: Record<string, number>) => {
      const node = { id: `${W}:poly`, order: 0, type: 'vectorpolygonwidget', name: 'poly', screen: W, r: { prop_width: 20, prop_height: 20, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, expandtobounds: 1, strokethickness: 2, fillopacity: 0, ...r } }
      setReticleScreens({ template, weapons: { any: { ...weapon, spec: { nodes: [node], binds: [], exprs: [], anims: [], states: [] } } } })
      const [p] = reticlePrims(reticleScreenOf('any')!, { aimCone: 0, bloomCone: 0 }) as { pts: number[] }[]
      const xs = p.pts.filter((_, i) => i % 2 === 0), ys = p.pts.filter((_, i) => i % 2 === 1)
      return [Math.min(...xs) + Math.max(...xs), Math.min(...ys) + Math.max(...ys)].map((v) => Math.sign(Math.round(v)) + 0)
    }
    expect(side({ sidecount: 6, baseangle: 0, startingangle: 0, endingangle: 180 })).toEqual([1, 0])
    expect(side({ sidecount: 6, baseangle: 180, startingangle: 0, endingangle: 180 })).toEqual([-1, 0])
    expect(side({ sidecount: 6, baseangle: 0, startingangle: 120, endingangle: 60 })).toEqual([1, 0])
    expect(side({ sidecount: 4, baseangle: 135, startingangle: 78, endingangle: 192 })).toEqual([-1, 0])
    // The Hydra's top left corner.
    expect(side({ sidecount: 4, baseangle: -135, startingangle: 0, endingangle: 180, startcompletion: 0.4, endcompletion: 0.6 })).toEqual([-1, -1])
  })

  // The polygon's `strokealignment` indexes the arc's table (exe 0x14384c208, polygon build
  // 0x14158b0b1): 0 inside, 1 centered on the outline (the constructor's default), 2 outside.
  it('a polygon\'s stroke lies on the side its alignment names, corners mitered', () => {
    const extent = (strokealignment?: number) => {
      const r: Record<string, number> = { prop_width: 20, prop_height: 40, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, expandtobounds: 1, sidecount: 4, baseangle: 135, strokethickness: 4, fillopacity: 0 }
      if (strokealignment !== undefined) r.strokealignment = strokealignment
      const node = { id: `${W}:poly`, order: 0, type: 'vectorpolygonwidget', name: 'poly', screen: W, r }
      setReticleScreens({ template, weapons: { any: { ...weapon, spec: { nodes: [node], binds: [], exprs: [], anims: [], states: [] } } } })
      const [p] = reticlePrims(reticleScreenOf('any')!, { aimCone: 0, bloomCone: 0 }) as { pts: number[] }[]
      return [0, 1].map((o) => Math.max(...p.pts.filter((_, i) => i % 2 === o)))
    }
    for (const [align, x, y] of [[1, 10, 20], [undefined, 10, 20], [2, 12, 22], [0, 8, 18]] as const) {
      const [ex, ey] = extent(align)
      expect(ex).toBeCloseTo(x)
      expect(ey).toBeCloseTo(y)
    }
  })

  it('a state pair on a property the viewer has no value for keeps the data values', () => {
    expect(lengths()[1]).toBe(80)
  })

  it('the template\'s own state groups are not played on a hip screen', () => {
    expect(lengths()).not.toContain(999)
  })
})

// A sight screen plays its zoom-level states from their sources (the S7's 9ff17183 shape: an expression
// `a<=1` on the sight's zoom level, its first state on true, the `conv 1` one on false), at the
// transition the sight gives.
describe('scope screens', () => {
  const box = (w: number) => ({ id: 's:box', parent: 's:root', order: 0, type: 'fui_textured_quad_widget', name: 'box', screen: 's', r: { prop_width: w, prop_height: 10, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 }, t: { prop_bitmap_reference: 'bitm:00000001' } })
  const anim = (name: string, w: number) => ({ name, input: 0, screen: 's', tracks: [{ node: 's:box', prop: 'prop_width', keys: [[0, w]] }] })
  const trigger = (conv?: number) => ({ target: 'state', prop: 'prop_active', source: 'prop_result_value', sourceNode: 's:expr', screen: 's', ...(conv ? { conv } : {}) })
  const part = {
    nodes: [
      { id: 's:root', order: 0, type: 'layout_container_widget', name: 'root', screen: 's', r: { prop_width: 3840, prop_height: 2160 } },
      box(100),
      { id: 's:expr', order: 1, type: 'expression', name: 'expr', screen: 's' },
      { id: 's:dc', order: 2, type: 'weaponsightdc', name: 'weaponsightdc', screen: 's' },
    ],
    binds: [{ target: 's:expr', prop: 'prop_variable_a', source: 'zoomlevel', sourceNode: 's:dc', sourceType: 'weaponsightdc', ctx: true, screen: 's' }],
    exprs: [{ id: 's:expr', text: 'a<=1' }],
    anims: [],
    states: [{ group: 'g', trigger: trigger(), anim: anim('first', 502) }, { group: 'g', trigger: trigger(1), anim: anim('second', 280) }],
  }
  const empty = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
  const weapon = { weap: '0a1992bc', screen: 'h', aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec: empty }
  const widthAt = (level: number) => {
    setReticleScreens({ template: empty, weapons: { s7: { ...weapon, scope: 'sc', mags: [5, 10] } }, scopes: { sc: part } })
    const prims = reticlePrims(scopeScreenOf('s7')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level, mag: [5, 10][level - 1] } })
    return prims.find((p) => p.kind === 'image')?.w
  }

  it('plays the first state at zoom level 1 and the negated one at level 2', () => {
    expect(widthAt(1)).toBe(502)
    expect(widthAt(2)).toBe(280)
  })

  it('a weapon whose sight names no screen has none', () => {
    setReticleScreens({ template: empty, weapons: { br: weapon }, scopes: {} })
    expect(scopeScreenOf('br')).toBeNull()
  })

  // The S7's quads: a sprite frame, a flipped corner, a tiled line, a mode-3 tint, a multiply
  // blend, and the magazine meter bound to `hudweapon`'s fill.
  it('reads sprite frames, flips, tiling, tint blend, multiply and the magazine meter', () => {
    const quad = (id: string, type: string, r: Record<string, number>) => ({ id, parent: 's:root', order: 0, type, name: id, screen: 's', r: { prop_width: 10, prop_height: 10, ...r }, t: { prop_bitmap_reference: `bitm:${id.slice(2)}` } })
    const s7 = {
      nodes: [
        { id: 's:root', order: 0, type: 'layout_container_widget', name: 'root', screen: 's', r: { prop_width: 3840, prop_height: 2160 } },
        quad('s:707a0e95', 'fui_textured_quad_widget', { prop_sprite_frame: 3 }),
        quad('s:af7046c0', 'fui_textured_quad_widget', { prop_bitmap_flipx: 1, prop_bitmap_flipy: 1 }),
        quad('s:4b95981b', 'fui_textured_quad_widget', { autotileu: 0, autotilev: 1, prop_tint_blend_mode: 3 }),
        quad('s:0000beef', 'fui_textured_quad_widget', { prop_alpha_blend_mode: 2, prop_tint_blend_mode: 1, prop_tint_blend_alpha: 0 }),
        { ...quad('s:345e40c0', 'fui_meter_two_tone_quad_widget', { prop_meter_value_current: 0.5 }), c: { prop_color_left: [1, 1, 1, 1] as Argb, prop_color_right: [0.0078, 1, 1, 1] as Argb } },
        { id: 's:dc', order: 1, type: '#4d1df888', name: 'hudweapon', screen: 's' },
      ],
      binds: [{ target: 's:345e40c0', prop: 'prop_meter_value_current', source: '#fb7c58fa', sourceNode: 's:345e40c0', sourceType: '#4d1df888', ctx: true, screen: 's' }],
      exprs: [],
      anims: [],
      states: [],
    }
    setReticleScreens({ template: empty, weapons: { s7: { ...weapon, scope: 'sc', mags: [5, 10], magazine: 4 } }, scopes: { sc: s7 } })
    const at = (ammo?: { mag: number; size: number }) => reticlePrims(scopeScreenOf('s7')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 5 }, ammo })
    const images = new Map(at({ mag: 4, size: 4 }).flatMap((p) => (p.kind === 'image' ? [[p.bitmap, p] as const] : [])))
    expect([...images.keys()].sort()).toEqual(['0000beef', '345e40c0', '4b95981b', '707a0e95#3', 'af7046c0'])
    expect(images.get('af7046c0')).toMatchObject({ flipX: true, flipY: true })
    expect(images.get('4b95981b')).toMatchObject({ tileV: true, tint: 'override' })
    expect(images.get('4b95981b')?.tileU).toBeUndefined()
    expect(images.get('0000beef')).toMatchObject({ multiply: true, tint: 'linear', tintAlpha: 0 })
    expect(images.get('345e40c0')?.meter).toEqual({ left: [1, 1, 1, 1], right: [1, 1, 1, 0.0078], value: 1 })
    // Three rounds of four; without the magazine, the screen's own value.
    const meter = (ammo?: { mag: number; size: number }) => at(ammo).find((p) => p.kind === 'image' && p.bitmap === '345e40c0')
    expect(meter({ mag: 3, size: 4 })).toMatchObject({ meter: { value: 0.75 } })
    expect(meter()).toMatchObject({ meter: { value: 0.5 } })
  })

  it('writes text widgets (strings, value tokens, formatters, faces) and sprite-font counters', () => {
    const node = (id: string, type: string, r: Record<string, number>, t?: Record<string, string>, name = id) =>
      ({ id, parent: 's:root', order: 0, type, name, screen: 's', r: { prop_height: 100, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, ...r }, ...(t ? { t } : {}), c: { prop_tint_color: [1, 0.98, 0.85, 0.2] as Argb } })
    // The Commando's magnification: U+E305, the ids 0x9552d18e and 0x8892d2c8 a byte a character, then "x".
    const token = '' + [0x8e, 0xd1, 0x52, 0x95, 0xc8, 0xd2, 0x92, 0x88].map((b, i) => String.fromCharCode(b + 0x100 * (1 + (i % 4)))).join('') + 'x'
    const spec = {
      nodes: [
        { id: 's:root', order: 0, type: 'layout_container_widget', name: 'root', screen: 's', r: { prop_width: 3840, prop_height: 2160 } },
        node('s:fmt', 'number_formatter', { prop_decimal_count: 1 }, undefined, '#9552d18e'),
        node('s:mag', 'fui_text_widget', { prop_text_font_size: 16, prop_text_uppercasing: 1, prop_text_horizontal_alignment: 2 }, { prop_text_id: '#6e748641', typeface: '#00000000' }),
        node('s:zoom', 'fui_text_widget', { prop_text_font_size: 56, prop_text_tracking_horizontal: 4, prop_alpha_blend_mode: 41 }, { prop_text_id: '#4de2cf6d', typeface: '#f7e5726e' }),
        node('s:ammo', 'fui_text_widget', { prop_formatter: 1, prop_text_font_size: 56 }, { typeface: '#2567d89d' }),
        node('s:pad', 'fui_text_widget', { prop_formatter: 1, prop_digit_count: 3, prop_leading_zeroes: 1, prop_number_value: 7 }, { typeface: '#2567d89d' }),
        node('s:digits', 'fui_numeric_display', { paddingcount: 3, paddingopacity: 0.2, tracking: -30 }, { prop_bitmap_reference: 'bitm:704476dd' }),
        { id: 's:sight', order: 1, type: 'weaponsightdc', name: 'weaponsightdc', screen: 's' },
        { id: 's:dc', order: 2, type: '#4d1df888', name: 'hudweapon', screen: 's' },
      ],
      binds: [
        { target: 's:fmt', prop: 'prop_number_value', source: 'magnificationlevel', sourceNode: 's:sight', sourceType: 'weaponsightdc', ctx: true, screen: 's' },
        { target: 's:ammo', prop: 'prop_number_value', source: '#a71641c5', sourceNode: 's:dc', sourceType: '#4d1df888', ctx: true, screen: 's' },
        { target: 's:digits', prop: 'asciitext', source: '#eb870048', sourceNode: 's:dc', sourceType: '#4d1df888', ctx: true, screen: 's' },
      ],
      exprs: [], anims: [], states: [],
    }
    setReticleScreens({ template: empty, weapons: { cmd: { ...weapon, scope: 'sc', mags: [2] } }, scopes: { sc: spec }, strings: { '#6e748641': 'Mag', '#4de2cf6d': token } })
    const at = (ammo?: { mag: number; size: number }) => reticlePrims(scopeScreenOf('cmd')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 2 }, ammo })
    const texts = (ammo?: { mag: number; size: number }) => at(ammo).flatMap((p) => (p.kind === 'text' ? [p] : []))
    const full = texts({ mag: 14, size: 32 })
    expect(full.map((p) => p.text)).toEqual(['MAG', '2.0x', '14', '007'])
    expect(full[0]).toMatchObject({ size: 16, align: 1, valign: 0, face: { family: 'Normative Pro', weight: 400 }, rgba: [0.98, 0.85, 0.2, 1] })
    expect(full[1]).toMatchObject({ size: 56, tracking: 4, additive: true, face: { family: 'Industry', weight: 600 } })
    expect(full[2].face).toEqual({ family: 'Consolas', weight: 700 })
    // Without the magazine the ammo number and the counter are not drawn.
    expect(texts().map((p) => p.text)).toEqual(['MAG', '2.0x', '007'])
    const glyphs = at({ mag: 9, size: 32 }).flatMap((p) => (p.kind === 'image' ? [p] : []))
    expect(glyphs.map((g) => g.bitmap)).toEqual(['704476dd', '704476dd', '704476dd#9'])
    expect(glyphs.map((g) => g.rgba[3])).toEqual([0.2, 0.2, 1])
    expect(glyphs[2].m[4] - glyphs[0].m[4]).toBeCloseTo(2 * (100 - 30))
  })

  it('carries a quad\'s running opacity above 1 to its col.a unclamped (the S7 tab stack 1.5 over 0.8 tabs)', () => {
    const spec = {
      nodes: [
        { id: 's:root', order: 0, type: 'layout_container_widget', name: 'root', screen: 's', r: { prop_width: 3840, prop_height: 2160 } as Record<string, number> },
        { id: 's:stack', parent: 's:root', order: 0, type: 'stacked_layout_container_widget', name: 'stack', screen: 's', r: { prop_opacity: 1.5, prop_orientation: 1 } as Record<string, number> },
        { id: 's:tab', parent: 's:stack', order: 0, type: 'fui_textured_quad_widget', name: 'tab', screen: 's', r: { prop_opacity: 0.8, prop_alpha_blend_mode: 41, prop_width: 172, prop_height: 50 } as Record<string, number>, t: { prop_bitmap_reference: 'bitm:707a0e95' } },
      ],
      binds: [], exprs: [], anims: [], states: [],
    }
    setReticleScreens({ template: empty, weapons: { s7: { ...weapon, scope: 'sc', mags: [5, 10] } }, scopes: { sc: spec } })
    const tab = reticlePrims(scopeScreenOf('s7')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 5 } }).find((p) => p.kind === 'image')
    // 1.5 x 0.8 = 1.2 in the tree and in the quad's col.a (`quadAlpha`): the program saturates at its output.
    expect(tab?.rgba[3]).toBeCloseTo(1.2, 9)
    expect(tab?.additive).toBe(true)
    expect(quadAlpha(0.4)).toBe(0.4)
    expect(quadAlpha(2)).toBe(2)
    expect(quadAlpha(-1)).toBe(0)
  })

  it('saturates color x alpha per texel at the end (boostTexels)', () => {
    // Texel A: sRGB 128 (linear 0.2158), alpha 0.5, at col.a 2: x = 1, covers fully, color unchanged.
    // Texel B: same color, alpha 1, at col.a 2: x = 2, linear 0.4317 -> sRGB about 175.
    // Texel C: white, alpha 1, at col.a 2: saturates to white. Texel D: alpha 0.25 at 2: x 0.5, color kept.
    const src = new Uint8ClampedArray([128, 128, 128, 128, 128, 128, 128, 255, 255, 255, 255, 255, 128, 64, 0, 64])
    const out = new Uint8ClampedArray(src.length)
    boostTexels(src, 2, false, out)
    expect(Array.from(out.slice(0, 4))).toEqual([128, 128, 128, 255])
    expect(out[4]).toBe(Math.round(255 * (1.055 * (2 * ((128 / 255 + 0.055) / 1.055) ** 2.4) ** (1 / 2.4) - 0.055)))
    expect(out[7]).toBe(255)
    expect(Array.from(out.slice(8, 12))).toEqual([255, 255, 255, 255])
    expect(Array.from(out.slice(12, 16))).toEqual([128, 64, 0, 128])
    // Linear texels (the light layer): doubled and saturated as stored.
    boostTexels(new Uint8ClampedArray([100, 200, 0, 255]), 2, true, out)
    expect(Array.from(out.slice(0, 4))).toEqual([200, 255, 0, 255])
  })

  it('stretches a stack\'s fillers to the room left, centers by half the margins, and sizes a quad from its bitmap', () => {
    // The S7 scope's vignette: filler, the 4050-wide lens, filler, in a stack 550 past each side.
    const node = (id: string, parent: string, order: number, type: string, r: Record<string, number>, bitmap?: string) =>
      ({ id, parent, order, type, name: id, screen: 's', r, ...(bitmap ? { t: { prop_bitmap_reference: `bitm:${bitmap}` } } : {}) })
    const spec = {
      nodes: [
        node('s:root', '', 0, 'layout_container_widget', { prop_width: 3840, prop_height: 2160 }),
        node('s:stack', 's:root', 0, 'stacked_layout_container_widget', { childrenstretchtofillremaining: 1, prop_orientation: 1, prop_horizontal_alignment: -1, prop_vertical_alignment: -1, prop_padding_left: -550, prop_padding_right: -550 }),
        node('s:fill1', 's:stack', 1, 'fui_textured_quad_widget', { prop_width: 3500, prop_height: 1600, prop_horizontal_alignment: -1, prop_vertical_alignment: -1 }, '0000f111'),
        node('s:lens', 's:stack', 2, 'fui_textured_quad_widget', { prop_width: 4050, prop_height: 4000, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 }, '0000a1e5'),
        node('s:fill2', 's:stack', 3, 'fui_textured_quad_widget', { prop_width: 3500, prop_height: 1600, prop_horizontal_alignment: -1, prop_vertical_alignment: -1 }, '0000f222'),
        // A tab with no size of its own (its bitmap's, 172 x 50), 1370 of bottom margin: 685 above center.
        node('s:tab', 's:root', 1, 'fui_textured_quad_widget', { prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_margin_bottom: 1370 }, '0000ab01'),
      ].map((n) => (n.parent ? n : { ...n, parent: undefined })),
      binds: [], exprs: [], anims: [], states: [],
    }
    setReticleScreens({ template: empty, weapons: { s7: { ...weapon, scope: 'sc', mags: [5, 10] } }, scopes: { sc: spec }, bitmapSizes: { '0000ab01': [172, 50] } })
    const prims = reticlePrims(scopeScreenOf('s7')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 5 } })
    const box = (b: string) => {
      const p = prims.find((q) => q.kind === 'image' && q.bitmap === b)
      if (!p || p.kind !== 'image') throw new Error(`no ${b}`)
      const [a, , , d, e, f] = p.m
      return { cx: Math.round(e + (a * p.w) / 2), cy: Math.round(f + (d * p.h) / 2), w: Math.round(p.w * Math.abs(a)), h: Math.round(p.h * Math.abs(d)) }
    }
    expect(box('0000a1e5')).toMatchObject({ cx: 0, w: 4050 })
    // (3840 + 2 x 550 - 4050) / 2 = 445 each, centered 2247.5 out.
    expect(Math.abs(box('0000f111').cx + 2247.5)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(box('0000f222').cx - 2247.5)).toBeLessThanOrEqual(0.5)
    expect([box('0000f111').w, box('0000f222').w]).toEqual([445, 445])
    expect(box('0000ab01')).toEqual({ cx: 0, cy: -685, w: 172, h: 50 })
  })

  it('quadContentSize: scale_to_bounds 0 is the bitmap\'s own size, anything else the quad\'s', () => {
    expect(quadContentSize(0, [32, 160])).toEqual([32, 160])
    expect(quadContentSize(1, [32, 160])).toBeNull()
    expect(quadContentSize(0, null)).toBeNull()
    expect(quadContentSize(0, [0, 160])).toBeNull()
  })

  // The BR75 sight (a5bbf481): its range numbers #c508c063 set 800 x 800 with scale_to_bounds 0 over a
  // 32 x 160 bitmap (23aae9d9: "100", "400", "500" stacked); its side posts #28d62cd4 set 32 x 160
  // over 32 x 128. Drawn at the set size the digits came out 25x wide and 5x tall.
  it('draws a scale_to_bounds 0 quad at its bitmap\'s size and aspect, laid out by that size', () => {
    const node = (id: string, parent: string, order: number, type: string, r: Record<string, number>, bitmap?: string) =>
      ({ id, parent, order, type, name: id, screen: 's', r, ...(bitmap ? { t: { prop_bitmap_reference: `bitm:${bitmap}` } } : {}) })
    const spec = {
      nodes: [
        node('s:root', '', 0, 'layout_container_widget', { prop_width: 3840, prop_height: 2160 }),
        node('s:range', 's:root', 0, 'fui_textured_quad_widget', { prop_width: 800, prop_height: 800, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_margin_left: 120, prop_margin_top: 338, prop_scale_to_bounds: 0 }, '23aae9d9'),
        node('s:post', 's:root', 1, 'fui_textured_quad_widget', { prop_width: 32, prop_height: 160, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_margin_left: 1000, prop_scale_to_bounds: 0 }, 'fc3c34bd'),
        // Stretched (alignment -1) the content size still holds, from the room's start.
        node('s:fill', 's:root', 2, 'fui_textured_quad_widget', { prop_horizontal_alignment: -1, prop_vertical_alignment: -1, prop_scale_to_bounds: 0 }, '0000f111'),
        // Unset scale_to_bounds is 1 (the quad constructor): the set size stretches the bitmap.
        node('s:ring', 's:root', 3, 'fui_textured_quad_widget', { prop_width: 800, prop_height: 800, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5 }, '20e6f96d'),
      ].map((n) => (n.parent ? n : { ...n, parent: undefined })),
      binds: [], exprs: [], anims: [], states: [],
    }
    setReticleScreens({ template: empty, weapons: { br: { ...weapon, scope: 'sc', mags: [2.5] } }, scopes: { sc: spec }, bitmapSizes: { '23aae9d9': [32, 160], fc3c34bd: [32, 128], '0000f111': [16, 16], '20e6f96d': [800, 800] } })
    const prims = reticlePrims(scopeScreenOf('br')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 2.5 } })
    const box = (b: string) => {
      const p = prims.find((q) => q.kind === 'image' && q.bitmap === b)
      if (!p || p.kind !== 'image') throw new Error(`no ${b}`)
      const [a, , , d, e, f] = p.m
      return { cx: e + (a * p.w) / 2, cy: f + (d * p.h) / 2, w: p.w * Math.abs(a), h: p.h * Math.abs(d) }
    }
    // Centered by half its margins: (120 / 2, 338 / 2) off the screen's center, 32 x 160 (aspect 1:5).
    expect(box('23aae9d9')).toEqual({ cx: 60, cy: 169, w: 32, h: 160 })
    expect(box('fc3c34bd')).toEqual({ cx: 500, cy: 0, w: 32, h: 128 })
    expect(box('0000f111')).toEqual({ cx: -1920 + 8, cy: -1080 + 8, w: 16, h: 16 })
    expect(box('20e6f96d')).toMatchObject({ w: 800, h: 800 })
  })

  // The BR75 sight's shade #b47acae3: a 10-unit circle at scale 146 with an 1800-unit stroke outside it.
  // Its opening is 730 units (365 px at 1080p), its edge fading over one WIDGET unit (146), as the exe's
  // arc build lays it. Stroked along its 80 chords the opening came out 628 units with a hard edge.
  it('draws a scaled ring with its exact edges and the arc build\'s one-unit fade', () => {
    const node = (id: string, parent: string | undefined, type: string, r: Record<string, number>, c?: Record<string, Argb>) =>
      ({ id, parent, order: 0, type, name: id, screen: 's', r, ...(c ? { c } : {}) })
    const spec = {
      nodes: [
        node('s:root', undefined, 'layout_container_widget', { prop_width: 3840, prop_height: 2160 }),
        node('s:shade', 's:root', 'vectorarcwidget', { prop_width: 10, prop_height: 10, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_pivot_x: 0.5, prop_pivot_y: 0.5, prop_scale_x: 146, prop_scale_y: 146, prop_opacity: 0.8, segmentcount: 80, strokealignment: 2, strokethickness: 1800 }, { strokecolor: [1, 0, 0, 0] }),
      ],
      binds: [], exprs: [], anims: [], states: [],
    }
    setReticleScreens({ template: empty, weapons: { br: { ...weapon, scope: 'sc', mags: [2.5] } }, scopes: { sc: spec } })
    const prims = reticlePrims(scopeScreenOf('br')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 2.5 } })
    const shade = prims.find((p) => p.kind === 'stroke')
    if (shade?.kind !== 'stroke' || !shade.ring) throw new Error('no ring')
    const { m, x, y, inner, outer } = shade.ring
    expect([m[0] * x + m[4], m[3] * y + m[5]].map((v) => Math.round(v))).toEqual([0, 0])
    expect(ringFade(shade.ring)!.slice(0, 2).map((r) => r * m[0])).toEqual([657, 803])
    expect([inner, outer]).toEqual([5, 1805])
    // A stroke thinner than its two fades keeps the plain stroke.
    expect(ringFade({ ...shade.ring, outer: inner + 1 })).toBeNull()

    vi.stubGlobal('DOMMatrix', class {})
    try {
      const paint = (k: number) => {
        const stops: [number, string][] = [], radii: number[][] = []
        let strokes = 0
        const g = {
          canvas: { width: 1920, height: 1080 }, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
          stroke() { strokes++ }, fill() {}, fillRect() {}, setTransform() {}, getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, multiply: (o: unknown) => o }),
          createRadialGradient: (...a: number[]) => { radii.push(a); return { addColorStop: (at: number, c: string) => stops.push([at, c]) } },
        }
        paintReticleScreen(g as unknown as CanvasRenderingContext2D, prims, 960, 540, k, () => null)
        return { stops, radii, strokes }
      }
      const at1080 = paint(0.5)
      expect(at1080.strokes).toBe(0)
      expect(at1080.radii).toEqual([[5, 5, 4.5, 5, 5, 1805.5]])
      expect(at1080.stops.map(([at]) => at)).toEqual([0, 1 / 1801, 1800 / 1801, 1])
      expect(at1080.stops[0][1]).not.toBe(at1080.stops[1][1])
      // Where the fade is under a pixel the canvas's own antialiasing is the fade.
      expect(paint(0.001).strokes).toBe(1)
    } finally { vi.unstubAllGlobals() }
  })

  // The Commando sight (0cebbdc9): its MAG label sets a height of 100 and no width, centered, 1320 of
  // right margin, its text right-aligned. The text widget is the base widget's 240 wide (exe), so the
  // text ends 540 left of center, not 660.
  it('gives a text widget that sets no width the base widget\'s 240', () => {
    const node = (id: string, parent: string, order: number, type: string, r: Record<string, number>, t?: Record<string, string>) =>
      ({ id, parent, order, type, name: id, screen: 's', r, ...(t ? { t } : {}) })
    const spec = {
      nodes: [
        node('s:root', '', 0, 'layout_container_widget', { prop_width: 3840, prop_height: 2160 }),
        node('s:mag', 's:root', 0, 'fui_text_widget', { prop_height: 100, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_margin_right: 1320, prop_margin_bottom: 862, prop_text_font_size: 16, prop_text_horizontal_alignment: 2 }, { prop_text_id: '#6e748641' }),
        node('s:ammo', 's:root', 1, 'fui_text_widget', { prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_margin_left: 1320, prop_text_font_size: 16 }, { prop_text_id: '#8e7ba2d1' }),
      ].map((n) => (n.parent ? n : { ...n, parent: undefined })),
      binds: [], exprs: [], anims: [], states: [],
    }
    setReticleScreens({ template: empty, weapons: { cmd: { ...weapon, scope: 'sc', mags: [2] } }, scopes: { sc: spec }, strings: { '#6e748641': 'Mag', '#8e7ba2d1': 'Ammo' } })
    const prims = reticlePrims(scopeScreenOf('cmd')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 2 } })
    const text = (s: string) => {
      const p = prims.find((q) => q.kind === 'text' && q.text === s)
      if (!p || p.kind !== 'text') throw new Error(`no ${s}`)
      return { left: p.m[4], top: p.m[5], w: p.w, h: p.h, align: p.align }
    }
    // Box -780..-540 (center -660), right-aligned: the text ends at -540.
    expect(text('Mag')).toEqual({ left: -780, top: -481, w: 240, h: 100, align: 1 })
    // No height either: 160 tall, centered.
    expect(text('Ammo')).toEqual({ left: 540, top: -80, w: 240, h: 160, align: 0 })
  })

  // The BR75 sight's shape: a centered container that resizes to its content and sets no size
  // (#fc4daca8) holds a 1600 ring container that sets no alignment (#ad3c3311: 0, top-left), its
  // four 800 quarters in its corners. Measured to its content the container is 1600 square and the
  // ring is centered; measured at 0 x 0 the ring's corner sat on the center.
  it('sizes a plain container that resizes to its content, so a top-left child of a centered one is centered', () => {
    const node = (id: string, parent: string, order: number, type: string, r: Record<string, number>, bitmap?: string) =>
      ({ id, parent, order, type, name: id, screen: 's', r, ...(bitmap ? { t: { prop_bitmap_reference: `bitm:${bitmap}` } } : {}) })
    const quarter = (id: string, ha: number, va: number) => node(id, 's:ring', 0, 'fui_textured_quad_widget', { prop_width: 800, prop_height: 800, prop_horizontal_alignment: ha, prop_vertical_alignment: va }, id.slice(2))
    const spec = {
      nodes: [
        node('s:root', '', 0, 'layout_container_widget', { prop_width: 3840, prop_height: 2160, prop_horizontal_alignment: -1, prop_vertical_alignment: -1 }),
        node('s:fit', 's:root', 0, 'layout_container_widget', { prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_resize_width_to_content: 1, prop_resize_height_to_content: 1 }),
        node('s:ring', 's:fit', 0, 'layout_container_widget', { prop_width: 1600, prop_height: 1600 }),
        quarter('s:0000aa01', 0, 0), quarter('s:0000aa02', 1, 0), quarter('s:0000aa03', 0, 1), quarter('s:0000aa04', 1, 1),
      ].map((n) => (n.parent ? n : { ...n, parent: undefined })),
      binds: [], exprs: [], anims: [], states: [],
    }
    setReticleScreens({ template: empty, weapons: { br: { ...weapon, scope: 'sc', mags: [2] } }, scopes: { sc: spec } })
    const prims = reticlePrims(scopeScreenOf('br')!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 2 } })
    const centers = prims.flatMap((p) => (p.kind === 'image' ? [[p.m[4] + (p.m[0] * p.w) / 2, p.m[5] + (p.m[3] * p.h) / 2]] : []))
    expect(centers).toEqual([[-400, -400], [400, -400], [-400, 400], [400, 400]])
  })
})

describe('encodeLight', () => {
  // The kill flare's two quads over each other: pink (1, 0.427, 0.427) light at 1.2 and 0.48 sums to
  // 1.68 x 0.427 = 0.717 linear in green, which encodes to 220: pink-white, where adding the encoded
  // colors (176 x 1.2 + 176 x 0.48) clamps at 255.
  it('keeps summed pink light pink', () => {
    const out = new Uint8ClampedArray(4)
    encodeLight([255, Math.round(0.717 * 255), Math.round(0.717 * 255), 255], 255, out)
    expect(out[0]).toBe(255)
    expect(out[1]).toBeGreaterThan(215)
    expect(out[1]).toBeLessThan(225)
    expect(out[3]).toBe(255)
  })
  // Half the light: its alpha is its brightest channel encoded (0.5 -> 188), so adding it adds
  // the encoded light (a line's fade, a glow's edge, brighter than the encoded color at half alpha).
  it('gives partial light the alpha of its brightest channel', () => {
    const out = new Uint8ClampedArray(4)
    encodeLight([1, 0.427, 0.427, 0.5], 1, out)
    expect(out[3]).toBeGreaterThan(185)
    expect(out[3]).toBeLessThan(190)
    expect(out[0]).toBe(255)
    expect((out[1] * out[3]) / 255).toBeGreaterThan(125)
  })
  it('leaves no light transparent', () => {
    const out = new Uint8ClampedArray([9, 9, 9, 9])
    encodeLight([1, 1, 1, 0], 1, out)
    expect([...out]).toEqual([0, 0, 0, 0])
  })
})

describe('modulateTexels', () => {
  // The Vestige rim's texels (28f93cf0): black at alpha 187 at the edge, a faint dark red inside.
  // Under a white ink they stay as they are; a canvas 'multiply' fill turned the partly clear ones
  // near white (ink x (1 - a) + ink x color x a), the grey hex wash over the Vestige sight.
  it('multiplies each texel by the ink and keeps its alpha', () => {
    const d = new Uint8ClampedArray([1, 0, 0, 187, 14, 1, 0, 7, 200, 100, 50, 0])
    modulateTexels(d, [1, 1, 1])
    expect([...d]).toEqual([1, 0, 0, 187, 14, 1, 0, 7, 200, 100, 50, 0])
    modulateTexels(d, [0.5, 1, 0])
    expect([...d]).toEqual([1, 0, 0, 187, 7, 1, 0, 7, 100, 100, 0, 0])
  })
})

describe.skipIf(!served)('the sights drawn from their screens', () => {
  const at = (key: string) => (setReticleScreens(served), reticlePrims(scopeScreenOf(key)!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level: 1, mag: 2 } }))
  // The Vestige's sight lists its fade-in #823c0a58 twice, the tracks first and an empty entry after.
  it('draws the Vestige sight (an empty animation entry keeps the tracks)', () => {
    const prims = at('hinf_vestige_carbine')
    expect(prims.length).toBeGreaterThan(8)
    expect(prims.some((p) => p.kind === 'image' && p.bitmap === '28f93cf0')).toBe(true)
  })
  // The Vestige's two rims (28f93cf0, blend 25, white tint, no tint blend mode) are covering quads
  // at full opacity and Modulate: drawn as the bitmap's own dark color, never toward the ink. The
  // 1x1 black fillers (ddcfa2a6) get no room at 16:9 (the rims take the stack's 3840).
  it('covers with the Vestige rims in their own color and gives the fillers no room', () => {
    const prims = at('hinf_vestige_carbine').filter((p) => p.kind === 'image')
    const rims = prims.filter((p) => p.kind === 'image' && p.bitmap === '28f93cf0')
    expect(rims).toHaveLength(2)
    for (const r of rims) {
      expect(r.additive).toBe(false)
      expect(r.rgba).toEqual([1, 1, 1, 1])
      expect(r.kind === 'image' && r.tint).toBeUndefined()
    }
    expect(prims.filter((p) => p.kind === 'image' && p.bitmap === 'ddcfa2a6').every((p) => p.kind === 'image' && p.w === 0)).toBe(true)
  })
  // The Shock's housing glow (bitm e68cfc46): one half sets blend 41, its mirror only prop_additive_blend.
  it('adds both halves of the Shock housing glow', () => {
    const glow = at('hinf_shock_rifle').filter((p) => p.kind === 'image' && p.bitmap === 'e68cfc46')
    expect(glow).toHaveLength(2)
    expect(glow.every((p) => p.additive)).toBe(true)
  })
  // The three sights placed one rule (layoutBox; -1 stretches, a missing alignment is 0, a container
  // resizing to its content has its content's size): the BR75 tick ring (a5bbf481, bitm 20e6f96d
  // quarters) is centered, and the Commando (0cebbdc9) and Evo (7fab055c) sights stay left-right
  // symmetric. The Commando's #02e12fab sets -1/-1, which stretches it to the screen: its MAG/AMMO
  // quads (bitm 488a49a8, margin_top 430) sit 800 out, 215 below center.
  it('centers the BR75 tick ring and keeps the Commando and Evo sights symmetric', () => {
    const centers = (key: string, bitmap: string) => at(key).flatMap((p) => (p.kind === 'image' && p.bitmap === bitmap ? [[Math.round(p.m[4] + (p.m[0] * p.w) / 2), Math.round(p.m[5] + (p.m[3] * p.h) / 2)]] : []))
    const ring = centers('hinf_br75', '20e6f96d')
    expect(ring).toHaveLength(4)
    expect(ring.reduce((s, c) => s + c[0], 0)).toBe(0)
    expect(ring.reduce((s, c) => s + c[1], 0)).toBe(0)
    expect(centers('hinf_vk78_commando', '488a49a8').sort((a, b) => a[0] - b[0])).toEqual([[-800, 215], [800, 215]])
    const evo = at('hinf_bandit_evo').flatMap((p) => (p.kind === 'image' ? [p.m[4] + (p.m[0] * p.w) / 2] : []))
    expect(Math.abs(evo.reduce((s, x) => s + x, 0))).toBeLessThan(8)
  })
})

describe.skipIf(!served)('the reticle outline settings', () => {
  // The template's outline shader binds its width and alpha to the two settings (`reticleOutline`).
  it('scales the BR75 outline by the thickness setting and the opacity', () => {
    setReticleScreens(served)
    const s = reticleScreenOf('hinf_br75')!
    const outlines = (outline?: { thickness: number; opacity: number }) => reticlePrims(s, { aimCone: 75, bloomCone: 20, outline }).filter((p) => (p.kind === 'fill' || p.kind === 'stroke') && p.outline > 0).map((p) => (p as { outline: number }).outline)
    const base = outlines()
    expect(base.length).toBeGreaterThan(0)
    expect(outlines({ thickness: 1, opacity: 1 })).toEqual(base)
    expect(outlines({ thickness: 1.5, opacity: 1 })).toEqual(base.map((v) => v * 1.5))
    expect(outlines({ thickness: 1.5, opacity: 0.5 })).toEqual(base.map((v) => v * 0.75))
  })
})

describe('addLinearLight', () => {
  // The export adds the reticle's light over the frame in linear light, as the game's composite does.
  it('adds in linear light, not to the encoded value', () => {
    // A mid-grey frame pixel (sRGB 150, linear 0.305) and light 0.1 in red at full alpha.
    const frame = new Uint8ClampedArray([150, 150, 150, 255])
    addLinearLight(frame, [0.1, 0, 0, 1], 1)
    // srgb(0.305 + 0.1) x 255 = 170.6: an encoded add would give 150 + srgb(0.1) x 255 = 239.
    expect(frame[0]).toBe(171)
    expect([frame[1], frame[2], frame[3]]).toEqual([150, 150, 255])
  })
  it('weights the light by its alpha and leaves unlit pixels alone', () => {
    const frame = new Uint8ClampedArray([0, 0, 0, 255, 90, 90, 90, 255])
    addLinearLight(frame, [255, 0, 0, 128, 0, 0, 0, 0], 255)
    expect(frame[0]).toBe(Math.round(255 * (1.055 * (128 / 255) ** (1 / 2.4) - 0.055)))
    expect(Array.from(frame.slice(4))).toEqual([90, 90, 90, 255])
  })
})

describe.skipIf(!served)('every sight screen, the only ADS overlay', () => {
  // Every weapon whose sight names a screen draws it at each of its zoom levels, with every element
  // type drawn and every bitmap served: a screen that does not is a bug, never a fallback.
  it('draws at every level with nothing left undrawn', () => {
    setReticleScreens(served)
    const rows: string[] = []
    for (const [key, w] of Object.entries(served!.weapons)) {
      if (!w.scope) continue
      const s = scopeScreenOf(key)
      expect(s, key).not.toBeNull()
      expect(s!.unsupported, `${key} ${w.scope}`).toEqual([])
      const levels = Math.max(1, w.mags?.length ?? 0)
      for (let level = 1; level <= levels; level++) {
        const size = w.magazine ?? 0
        const prims = reticlePrims(s!, { aimCone: 0, bloomCone: 0, sight: { amount: 1, level, mag: w.mags?.[level - 1] ?? 1 }, ammo: size > 0 ? { mag: size, size } : undefined })
        expect(prims.length, `${key} level ${level}`).toBeGreaterThan(0)
        const missing = [...new Set(prims.filter((p) => p.kind === 'image' && !served!.bitmaps?.[p.bitmap]).map((p) => (p as { bitmap: string }).bitmap))]
        expect(missing, `${key} level ${level} bitmaps not served`).toEqual([])
        rows.push(`${key} ${w.scope} level ${level}: ${prims.length} prims`)
      }
    }
    expect(rows.length).toBeGreaterThan(0)
  })
})

// Two hip faults, fed the served widgets' own values (reticle-screens.json, `libtool cui`).
describe('discs and repeated template instances', () => {
  const empty: SpecPart = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
  const weaponOf = (screen: string, spec: SpecPart) => ({ weap: '', screen, aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec })
  const strokes = (prims: ReticlePrim[]) => prims.filter((p): p is Extract<ReticlePrim, { kind: 'stroke' }> => p.kind === 'stroke')

  // The Shock Rifle's center dot (cusc 27000c0d, #536bab00): an arc 4 x 4, stroke 4 at alignment 1,
  // which the exe centers on the edge (0x14384ba78: 0 inside, 1 centered, 2 outside), so the stroke
  // runs from radius 0 to 4: a disc of radius 4.
  it('a stroke lies inside, on or outside the edge by its alignment, and a dot\'s reaches the center', () => {
    const dot = { id: '27000c0d:4d701f78a62570bd', order: 0, type: 'vectorarcwidget', name: '#536bab00', screen: '27000c0d', r: { prop_height: 4, prop_width: 4, prop_horizontal_alignment: 0.5, prop_vertical_alignment: 0.5, prop_margin_bottom: 0, prop_margin_left: 0, prop_margin_right: 0, prop_margin_top: 0, prop_visible: 1, segmentcount: 60, strokealignment: 1, strokethickness: 4 } }
    setReticleScreens({ template: empty, weapons: { shock: weaponOf('27000c0d', { ...empty, nodes: [dot] }) } })
    const [s] = strokes(reticlePrims(reticleScreenOf('shock')!, { aimCone: 40, bloomCone: 0 }))
    expect(s.ring).toMatchObject({ inner: 0, outer: 4 })
    expect(s.width).toBe(4)
    const radii: number[] = []
    for (let i = 0; i < s.pts.length; i += 2) radii.push(Math.hypot(s.pts[i], s.pts[i + 1]))
    expect(Math.min(...radii)).toBeCloseTo(2)
    expect(Math.max(...radii)).toBeCloseTo(2)
    expect(ringFade(s.ring!)).toEqual([0, 0, 3.5, 4.5])
    // A ring of 40 x 40, stroke 4: alignment 0 inside (16 to 20), 1 or none centered (18 to 22), 2 outside (20 to 24).
    const ringAt = (strokealignment?: number) => {
      const r: Record<string, number> = { ...dot.r, prop_width: 40, prop_height: 40 }
      if (strokealignment === undefined) delete r.strokealignment
      else r.strokealignment = strokealignment
      setReticleScreens({ template: empty, weapons: { shock: weaponOf('27000c0d', { ...empty, nodes: [{ ...dot, r }] }) } })
      const [ring] = strokes(reticlePrims(reticleScreenOf('shock')!, { aimCone: 40, bloomCone: 0 }))
      expect(ring.width).toBe(4)
      return [ring.ring!.inner, ring.ring!.outer]
    }
    expect(ringAt(0)).toEqual([16, 20])
    expect(ringAt(1)).toEqual([18, 22])
    expect(ringAt()).toEqual([18, 22])
    expect(ringAt(2)).toEqual([20, 24])
    expect(ringFade({ m: [1, 0, 0, 1, 0, 0], x: 20, y: 20, inner: 16, outer: 20 })).toEqual([15.5, 16.5, 19.5, 20.5])
  })

  // The Stalker Rifle's hip screen 98d726d4 places the chevron screen bf243f01 four times (format 11
  // names the later instances "/2" to "/4"): each draws, at its own rotation (225, -45, 135, 45).
  it('each instance of a template placed more than once draws its own chevron', () => {
    const C = 'bf243f01:43a1a9e94abed340', L = 'bf243f01:4dfa93b4bd0cb519'
    const nodes: SpecPart['nodes'] = []
    const binds: SpecPart['binds'] = []
    for (const [suffix, rot] of [['', 225], ['/2', -45], ['/3', 135], ['/4', 45]] as const) {
      nodes.push({ id: C + suffix, order: 0, type: 'layout_container_widget', name: `#${rot}`, screen: 'bf243f01', r: { prop_resize_width_to_content: 1, prop_height: 120, prop_vertical_alignment: 0.5, prop_horizontal_alignment: 0.5, prop_pivot_x: 0.5, prop_pivot_y: 0.5, prop_rotation_z: rot } })
      nodes.push({ id: L + suffix, parent: C + suffix, order: 0, type: 'vectorlinewidget', name: '#c4563dc4', screen: 'bf243f01', r: { prop_width: 0, prop_height: 24, prop_vertical_alignment: 1, prop_horizontal_alignment: 0.5, length: 16, angle: 90, endtaper: 1, starttaper: 8, strokethickness: 4, prop_margin_top: 4 } })
      binds.push({ target: C + suffix, prop: 'prop_height', source: 'fovadjustedbloom_adjustedconeincanvasunitsx', sourceNode: 'b12b25bd:48cb882552693664', sourceType: 'weaponreticledc', ctx: true, screen: '98d726d4' })
    }
    setReticleScreens({ template: empty, weapons: { hinf_stalker_rifle: weaponOf('98d726d4', { ...empty, nodes, binds }) } })
    const fills = reticlePrims(reticleScreenOf('hinf_stalker_rifle')!, { aimCone: 44, bloomCone: 60 }).filter((p) => p.kind === 'fill') as { pts: number[] }[]
    expect(fills).toHaveLength(4)
    const quadrant = (pts: number[]) => {
      let x = 0, y = 0
      for (let i = 0; i < pts.length; i += 2) { x += pts[i]; y += pts[i + 1] }
      return `${Math.sign(x)},${Math.sign(y)}`
    }
    expect(new Set(fills.map((f) => quadrant(f.pts))).size).toBe(4)
  })

  // A container that resizes to its content measures padding + content, a negative padding shrinking
  // it (exe 0x141572db0 / 0x1415730b0). The Stalker chevron (bf243f01, values from `libtool cui
  // bf243f01`): the group #182b4df6 has `prop_padding_bottom` -10 and holds the wedge (a 24-tall box,
  // margin_top 4, bottom-aligned) and the 5 x 6 block; the faint copy #8204d42d has -20 and
  // margin_top -5. At a 10-unit cone each wedge runs from 21 to 5 units out, the faint ones from 26 to
  // 10: four separate arrows, opposite tips 10 apart.
  it('a content-sized group counts its padding, so the Stalker wedges stop 5 units from the center', () => {
    const nodes: SpecPart['nodes'] = []
    const binds: SpecPart['binds'] = []
    for (const [suffix, rot] of [['', 225], ['/2', -45], ['/3', 135], ['/4', 45]] as const) {
      const C = 'bf243f01:43a1a9e94abed340' + suffix
      nodes.push({ id: C, order: 0, type: 'layout_container_widget', name: '#79c57078', screen: 'bf243f01', r: { prop_resize_width_to_content: 1, prop_height: 120, prop_vertical_alignment: 0.5, prop_horizontal_alignment: 0.5, prop_pivot_x: 0.5, prop_pivot_y: 0.5, prop_rotation_z: rot } })
      binds.push({ target: C, prop: 'prop_height', source: 'fovadjustedbloom_adjustedconeincanvasunitsx', sourceNode: 'b12b25bd:48cb882552693664', sourceType: 'weaponreticledc', ctx: true, screen: '98d726d4' })
      for (const [g, pad, top, opacity] of [['8b9473', -10, 0, 1], ['c06fbd', -20, -5, 0.1]] as const) {
        const G = `bf243f01:0000000000${g}${suffix}`
        nodes.push({ id: G, parent: C, order: g === '8b9473' ? 0 : 1, type: 'layout_container_widget', name: '#group', screen: 'bf243f01', r: { prop_resize_height_to_content: 1, prop_resize_width_to_content: 1, prop_vertical_alignment: 0, prop_horizontal_alignment: 0.5, prop_padding_bottom: pad, prop_pivot_x: 0.5, prop_pivot_y: 1, prop_width: 24, prop_height: 24, prop_margin_top: top, prop_opacity: opacity, prop_offset_y: -20 } })
        nodes.push({ id: `${G}L`, parent: G, order: 0, type: 'vectorlinewidget', name: '#wedge', screen: 'bf243f01', r: { prop_width: 0, prop_height: 24, prop_vertical_alignment: 1, prop_horizontal_alignment: 0.5, length: 16, angle: 90, endtaper: 1, starttaper: 8, strokethickness: 4, prop_margin_top: 4 } })
        nodes.push({ id: `${G}P`, parent: G, order: 1, type: 'vectorpolygonwidget', name: '#block', screen: 'bf243f01', r: { sidecount: 4, expandtobounds: 1, strokealignment: 2, prop_vertical_alignment: 0, prop_horizontal_alignment: 0.5, prop_width: 5, prop_height: 6, prop_pivot_x: 0.5 }, c: { fillcolor: [1, 1, 1, 1] } })
      }
    }
    setReticleScreens({ template: empty, weapons: { hinf_stalker_rifle: weaponOf('98d726d4', { ...empty, nodes, binds }) } })
    const fills = reticlePrims(reticleScreenOf('hinf_stalker_rifle')!, { aimCone: 44, bloomCone: 10 }).filter((p) => p.kind === 'fill') as Extract<ReticlePrim, { kind: 'fill' }>[]
    const wedges = fills.filter((f) => f.pts.length === 12)
    expect(wedges).toHaveLength(8)
    const radii = (pts: number[]) => {
      const r: number[] = []
      for (let i = 0; i < pts.length; i += 2) r.push(Math.hypot(pts[i], pts[i + 1]))
      return r
    }
    // The tip is 1 wide: its two corners sit sqrt(5^2 + 0.5^2) out; the wide end 8 wide at 21.
    const solid = wedges.filter((f) => f.rgba[3] > 0.5), faint = wedges.filter((f) => f.rgba[3] < 0.5)
    expect(solid).toHaveLength(4)
    for (const f of solid) {
      expect(Math.min(...radii(f.pts))).toBeCloseTo(Math.hypot(5, 0.5), 5)
      expect(Math.max(...radii(f.pts))).toBeCloseTo(Math.hypot(21, 4), 5)
    }
    for (const f of faint) expect(Math.min(...radii(f.pts))).toBeCloseTo(Math.hypot(10, 0.5), 5)
    // Four separate arrows: no wedge reaches the center, one in each diagonal quadrant.
    const quadrant = (pts: number[]) => {
      let x = 0, y = 0
      for (let i = 0; i < pts.length; i += 2) { x += pts[i]; y += pts[i + 1] }
      return `${Math.sign(x)},${Math.sign(y)}`
    }
    expect(new Set(solid.map((f) => quadrant(f.pts))).size).toBe(4)
  })

  // A positive padding grows the content-sized box: a bottom-aligned group with padding 10 / 6 over a
  // 20-tall line is 36 tall, and the line starts 10 below its top (padding_top is the content origin).
  it('a content-sized group with positive padding is padding + content tall', () => {
    const R = 'aaaaaaaa:0000000000000001', G = 'aaaaaaaa:0000000000000002', L = 'aaaaaaaa:0000000000000003'
    const nodes: SpecPart['nodes'] = [
      { id: R, order: 0, type: 'layout_container_widget', name: '#root', screen: 'aaaaaaaa', r: { prop_width: 100, prop_height: 100, prop_vertical_alignment: 0.5, prop_horizontal_alignment: 0.5 } },
      { id: G, parent: R, order: 0, type: 'layout_container_widget', name: '#group', screen: 'aaaaaaaa', r: { prop_resize_height_to_content: 1, prop_width: 0, prop_vertical_alignment: 1, prop_horizontal_alignment: 0.5, prop_padding_top: 10, prop_padding_bottom: 6 } },
      { id: L, parent: G, order: 0, type: 'vectorlinewidget', name: '#line', screen: 'aaaaaaaa', r: { prop_width: 0, prop_height: 20, length: 20, angle: 90, strokethickness: 2 } },
    ]
    setReticleScreens({ template: empty, weapons: { hinf_test_rifle: weaponOf('aaaaaaaa', { ...empty, nodes }) } })
    const fills = reticlePrims(reticleScreenOf('hinf_test_rifle')!, { aimCone: 44, bloomCone: 10 }).filter((p) => p.kind === 'fill') as Extract<ReticlePrim, { kind: 'fill' }>[]
    expect(fills).toHaveLength(1)
    const ys = fills[0].pts.filter((_, i) => i % 2 === 1)
    // The root spans -50..50; the 36-tall group sits on its bottom (14..50), the line from 24 to 44.
    expect(Math.min(...ys)).toBeCloseTo(24, 5)
    expect(Math.max(...ys)).toBeCloseTo(44, 5)
  })
})

describe('linePrims: end opacities and completions (vertex program a2593777, line build 0x1415873e3)', () => {
  const run = (r: Record<string, number>) => {
    const out: ReticlePrim[] = []
    linePrims(out, (_id, prop, fb = prop === 'startcompletion' ? 0 : 1) => r[prop] ?? fb, () => undefined, 'l', [1, 0, 0, 1, 0, 0], 1, [1, 1, 1, 1], 0, false)
    return out[0] as Extract<ReticlePrim, { kind: 'fill' }> | undefined
  }
  it('runs start -> stroke -> end, linear over each half, 0 a real 0 and below 0 the stroke opacity', () => {
    expect([0, 0.25, 0.5, 0.75, 1].map((t) => lineFadeAt(0, 0, t))).toEqual([0, 0.5, 1, 0.5, 0])
    expect(run({ length: 80, strokethickness: 3, angle: 90, startstrokeopacity: 0, endstrokeopacity: 0 })?.fade).toMatchObject({ a0: 0, a1: 0 })
    expect(run({ length: 80, strokethickness: 3, startstrokeopacity: -1, endstrokeopacity: -1 })?.fade).toBeUndefined()
  })
  it('cuts the line at its completions and keeps the whole line\'s fade', () => {
    const p = run({ length: 80, strokethickness: 4, startcompletion: 0, endcompletion: 0.25, startstrokeopacity: 0, endstrokeopacity: 0 })!
    // Two points per side (no middle row inside the cut), ending at 20 units along the x axis.
    expect(p.pts.length).toBe(8)
    expect(Math.max(...p.pts.filter((_, i) => i % 2 === 0))).toBeCloseTo(20, 6)
    expect(p.fade).toMatchObject({ x0: 0, x1: 80, a0: 0, a1: 0 })
    expect(run({ length: 80, strokethickness: 4, startcompletion: 0.5, endcompletion: 0.5 })).toBeUndefined()
  })
})
