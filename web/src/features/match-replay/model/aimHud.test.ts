// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * aimHud.test.ts — the first-person aim shared by the live HUD and the export: the hip reticle (every
 * weapon's own screen), and, at a frame, which ADS overlay is drawn and whether the hip
 * reticle stays (an overlay with its own reticle hides it past half the fade).
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { aimHudAt, altModeAt, gameScopeAt, gameReticleAt, heldModelKey, memoGameReticle, memoGameScope, sprintAt } from './aimHud'
import { setReticleScreens } from './reticleScreens'
import { testReplayDoc } from '../test/testDoc'
import { carriedObjectAt, weaponInHand } from './weaponInHand'

describe('gameReticleAt: every weapon draws its own hip screen, no stand-in', () => {
  const empty = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
  // The template: its hit tick list and kill container, one line each.
  const tick = { id: 'b12b25bd:49796c72c0de3b5e', order: 0, type: 'layout_container_widget', name: 'hit_tick_list', screen: 'b12b25bd', r: { prop_width: 32, prop_height: 32 } }
  const tickLine = { id: 't:line', parent: tick.id, order: 0, type: 'vectorlinewidget', name: 'l', screen: 'b12b25bd', r: { length: 40, strokethickness: 4 } }
  const template = { ...empty, nodes: [tick, tickLine] }
  // A weapon screen (any family, never named in code): one ring.
  const ring = { id: 'w:ring', order: 1, type: 'vectorarcwidget', name: 'ring', screen: 'w', r: { prop_width: 100, prop_height: 100, strokethickness: 3 } }
  const weapon = { weap: 'c3542946', screen: 'w', aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec: { ...empty, nodes: [ring] } }
  afterEach(() => setReticleScreens(null))

  it('draws the screen of a weapon that was never on a seen list', () => {
    setReticleScreens({ template, weapons: { hinf_plasma_pistol: weapon } })
    const got = gameReticleAt('hinf_plasma_pistol', null, null, undefined)
    expect(got?.prims.some((p) => p.kind === 'stroke')).toBe(true)
    // The hit tick draws over it while it lives.
    const hit = gameReticleAt('hinf_plasma_pistol', { ageMs: 10, kind: 'other' }, null, undefined)
    expect(hit!.prims.length).toBeGreaterThan(got!.prims.length)
  })

  it('a weapon with no hip screen in the data draws no reticle, only the hit tick, and says so once', () => {
    setReticleScreens({ template, weapons: {} })
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    expect(gameReticleAt('hinf_no_screen', null, null, undefined)?.prims).toEqual([])
    expect(gameReticleAt('hinf_no_screen', { ageMs: 10, kind: 'other' }, null, undefined)?.prims.map((p) => p.kind)).toEqual(['fill'])
    expect(info.mock.calls.filter((c) => String(c[0]).includes('hinf_no_screen: no hip reticle screen in the game data'))).toHaveLength(1)
    info.mockRestore()
  })

  it('nothing before the screens are served', () => {
    expect(gameReticleAt('hinf_plasma_pistol', null, null, undefined)).toBeNull()
  })

  it('the reticle path holds no weapon key list or class table: the screens are its only source', () => {
    const files = ['./aimHud.ts', './reticleScreens.ts', './hud3d_logic.ts', '../ui/ReplayHud3d.tsx', '../export/exportHud.ts']
    for (const f of files) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8')
      expect(src, f).not.toMatch(/['"`]hinf_/)
      expect(src, f).not.toMatch(/reticleShape|reticleGeometry|GAME_RETICLE_SEEN|weaponClassOfKey|drawnReticle/)
    }
  })
})
describe('heldModelKey', () => {
  it('is the first eight hex digits, lowercase, without the prefix', () => {
    expect(heldModelKey('0x0A1992BC42C9679F')).toBe('0a1992bc')
    expect(heldModelKey(undefined)).toBeUndefined()
  })
})

/** A life of 'A' zoomed to `level` from frame 0 to 100, at the hip after (20 ms frames). */
function zoomDoc(level: number): ReplayDocumentReady {
  // A normalized document: the reticle's inputs (reloads, hand changes) read its arrays.
  return testReplayDoc({
    frameIntervalMs: 20,
    tracks: [{ slot: 1, team: -1, xuid: 'A', startFrame: 0, endFrame: 1000, points: [{ t: 0, x: 0, y: 0, z: 0, h: 0, s: level }, { t: 100, x: 0, y: 0, z: 0, h: 0, s: 0 }] }],
  })
}

describe('aimHudAt', () => {
  it('feeds neither can-shoot nor the intro from the film (2026-12-24: the game keeps the reticle whole through a reload, a swap and a spawn)', () => {
    const doc = { ...zoomDoc(0), actions: [{ t: 40, ms: 800, slot: 1, kind: 'reload' }] } as ReplayDocumentReady
    const aim = aimHudAt(doc, 'A', 50, 'hinf_br75', null)
    expect(aim.canShoot).toBeUndefined()
    expect(aim.drawn).toBeUndefined()
  })
  it('without the HUD set: the zoom, no ADS overlay, the hip reticle at full size', () => {
    const aim = aimHudAt(zoomDoc(2), 'A', 50, 'hinf_s7_sniper', null)
    expect(aim.zoom.amount).toBe(1)
    expect(aim.gameScope).toBe(false)
    expect(aim.reticleShown).toBe(true)
  })
})

describe('the game scope screen', () => {
  const empty = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
  const quad = { id: 's:q', parent: 's:root', order: 0, type: 'fui_textured_quad_widget', name: 'q', screen: 's', r: { prop_width: 10, prop_height: 10 }, t: { prop_bitmap_reference: 'bitm:0000beef' } }
  const root = { id: 's:root', order: 0, type: 'layout_container_widget', name: 'root', screen: 's', r: { prop_width: 3840, prop_height: 2160 } }
  const weapon = { weap: '0a1992bc', screen: 'h', aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec: empty, scope: 'sc', mags: [5, 10], magazine: 4 }
  afterEach(() => setReticleScreens(null))

  it("is the only ADS overlay: drawn whenever the weapon's sight names one, over the hip reticle", () => {
    setReticleScreens({ template: empty, weapons: { hinf_s7_sniper: weapon }, scopes: { sc: { ...empty, nodes: [root, quad] } } })
    const zoomed = aimHudAt(zoomDoc(2), 'A', 50, 'hinf_s7_sniper', null)
    expect(zoomed.gameScope).toBe(true)
    expect(zoomed.reticleShown).toBe(true)
    expect(gameScopeAt('hinf_s7_sniper', zoomed.zoom, 4)?.map((p) => p.kind === 'image' && p.bitmap)).toEqual(['0000beef'])
    // At the hip nothing is drawn.
    const hip = aimHudAt(zoomDoc(0), 'A', 50, 'hinf_s7_sniper', null)
    expect(hip.gameScope).toBe(false)
    expect(gameScopeAt('hinf_s7_sniper', hip.zoom, 4)).toBeNull()
    // A weapon whose sight names no screen draws none.
    expect(aimHudAt(zoomDoc(1), 'A', 50, 'hinf_energy_sword', null).gameScope).toBe(false)
  })

  it('draws no sight screen while the skull is in hand, a stowed weapon\'s neither, to the carry\'s last frame', () => {
    setReticleScreens({ template: empty, weapons: { hinf_s7_sniper: weapon }, scopes: { sc: { ...empty, nodes: [root, quad] } } })
    // a Live Fire film: the carrier zoomed (s=1 from 1478) while the skull's carry ran to 1483.
    // The label is the in-hand object's, as the HUD reads it (`readHud`: `weaponInHand`'s label).
    const doc = testReplayDoc({
      frameIntervalMs: 20,
      tracks: [{ slot: 1, team: 0, xuid: 'A', startFrame: 0, endFrame: 1000, points: [{ t: 0, x: 0, y: 0, z: 0, h: 0, s: 1 }, { t: 100, x: 0, y: 0, z: 0, h: 0, s: 0 }] }],
      loadouts: [{ t: 0, slot: 1, w: ['0xAAAA'], src: 'birth', k: [0] }],
      weaponLabels: { '0xAAAA': { en: 'S7', fr: 'S7', key: 'hinf_s7_sniper' } },
      skullCarries: [{ xuid: 'A', t0: 40, t1: 60, closed: true }],
    })
    const scopeAt = (f: number) => aimHudAt(doc, 'A', f, doc.weaponLabels?.[weaponInHand(doc, 1, f)?.id ?? '']?.key, null).gameScope
    expect(scopeAt(30)).toBe(true)
    expect(scopeAt(50)).toBe(false)
    // The live HUD's fractional playhead inside the carry's last frame is still the carry.
    expect(carriedObjectAt(doc, 'A', 60.5)).toBe('skull')
    expect(scopeAt(60.5)).toBe(false)
    // From the next frame the weapon is back in hand and its sight screen draws.
    expect(scopeAt(61)).toBe(true)
  })
})

describe('memoGameScope and memoGameReticle (the live HUD repaints its canvases only on a change)', () => {
  const empty = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
  const quad = { id: 's:q', parent: 's:root', order: 0, type: 'fui_textured_quad_widget', name: 'q', screen: 's', r: { prop_width: 10, prop_height: 10 }, t: { prop_bitmap_reference: 'bitm:0000beef' } }
  const root = { id: 's:root', order: 0, type: 'layout_container_widget', name: 'root', screen: 's', r: { prop_width: 3840, prop_height: 2160 } }
  const weapon = { weap: '0a1992bc', screen: 'h', aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec: empty, scope: 'sc', mags: [5, 10], magazine: 4 }
  const serve = () => setReticleScreens({ template: empty, weapons: { hinf_s7_sniper: weapon }, scopes: { sc: { ...empty, nodes: [root, quad] } } })
  afterEach(() => setReticleScreens(null))

  it('hands back the same scope primitives for an unchanged zoom and magazine, new ones on a change', () => {
    serve()
    const at = memoGameScope()
    const zoom = aimHudAt(zoomDoc(2), 'A', 50, 'hinf_s7_sniper', null).zoom
    const first = at('hinf_s7_sniper', zoom, 4)
    expect(first).not.toBeNull()
    expect(at('hinf_s7_sniper', { ...zoom }, 4)).toBe(first)
    expect(at('hinf_s7_sniper', zoom, 3)).not.toBe(first)
    const mid = at('hinf_s7_sniper', { ...zoom, amount: 0.5 }, 3)
    expect(mid).not.toBe(first)
    expect(at('hinf_s7_sniper', { ...zoom, amount: 0.5 }, 3)).toBe(mid)
    // A replaced HUD set file is a new screen: read again.
    serve()
    expect(at('hinf_s7_sniper', { ...zoom, amount: 0.5 }, 3)).not.toBe(mid)
  })

  it('hands back the same reticle for equal inputs, a new one while a hit tick ages or the tint changes', () => {
    serve()
    const at = memoGameReticle()
    const first = at('hinf_s7_sniper', null, null, [1, 1, 0, 0], { thickness: 0.5, opacity: 1 })
    expect(first).not.toBeNull()
    expect(at('hinf_s7_sniper', null, null, [1, 1, 0, 0], { thickness: 0.5, opacity: 1 })).toBe(first)
    expect(at('hinf_s7_sniper', null, null, [1, 0, 1, 0], { thickness: 0.5, opacity: 1 })).not.toBe(first)
    const hit = at('hinf_s7_sniper', { ageMs: 10, kind: 'other' as const }, null, undefined, undefined)
    expect(at('hinf_s7_sniper', { ageMs: 10, kind: 'other' as const }, null, undefined, undefined)).toBe(hit)
    expect(at('hinf_s7_sniper', { ageMs: 43, kind: 'other' as const }, null, undefined, undefined)).not.toBe(hit)
    expect(at('hinf_s7_sniper', null, { ageMs: 43 }, undefined, undefined)).not.toBe(hit)
  })
})
// The alternate mode comes from the film's control spans, for a weapon whose own screen has the mode.
describe('altModeAt', () => {
  const part = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
  const state = (conv?: number) => ({ group: '#3cde1626', trigger: { target: 'state', prop: 'prop_active', source: 'isinaltmode', screen: 'h', ...(conv ? { conv } : {}) }, anim: { name: 'a', input: 0, screen: 'h', tracks: [{ node: 'n', prop: 'length', keys: [[400, conv ? 1 : 2]] }] } })
  const base = { weap: '0', screen: 'h', aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, spec: part }
  const serve = () => setReticleScreens({ template: part, weapons: { hinf_heatwave: { ...base, spec: { ...part, states: [state(), state(1)] } }, hinf_br75: base } })
  afterEach(() => setReticleScreens(null))
  const doc = {
    frameIntervalMs: 100,
    tracks: [{ xuid: 'me', slot: 3, startFrame: 0, endFrame: 99, points: [] }, { xuid: 'me', slot: 9, startFrame: 120, endFrame: 200, points: [] }],
    controlSpans: [
      { kind: 'altMode', slot: 3, t0: 10, t1: 30, ms0: 1050, ms1: 3000 },
      { kind: 'altMode', slot: 3, t0: 50, t1: 60, ms0: 5000, ms1: 6000 },
      { kind: 'trigger', slot: 3, t0: 0, t1: 99, ms0: 0, ms1: 9900 },
    ],
  } as unknown as ReplayDocumentReady
  const at = (frame: number, key = 'hinf_heatwave') => altModeAt(doc, 'me', frame, key)

  it('is on inside a span and off after it, aged on the span\'s own milliseconds', () => {
    serve()
    expect(at(5)).toBeUndefined()
    expect(at(20)).toEqual({ on: true, ageMs: 950, priorMs: Infinity })
    expect(at(30)).toEqual({ on: false, ageMs: 0, priorMs: 1950 })
    expect(at(55)).toEqual({ on: true, ageMs: 500, priorMs: 2000 })
  })

  it('is absent for a weapon without the mode, in the next life, and before the screens are served', () => {
    serve()
    expect(at(20, 'hinf_br75')).toBeUndefined()
    expect(at(150)).toBeUndefined()
    setReticleScreens(null)
    expect(at(20)).toBeUndefined()
  })

  it('the reticle is painted anew while the switch plays, then once', () => {
    serve()
    const paint = memoGameReticle()
    const draw = (ageMs: number) => paint('hinf_heatwave', null, null, undefined, undefined, undefined, 0, { on: true, ageMs, priorMs: Infinity })
    const first = draw(100)
    expect(draw(200)).not.toBe(first)
    const settled = draw(400)
    expect(draw(5000)).toBe(settled)
  })
})
// The charge comes from the film's trigger holds, over the reticle's own charging time.
describe('the reticle charge', () => {
  const part = { nodes: [], binds: [], exprs: [], anims: [], states: [] }
  const weapon = { weap: '0', screen: 'h', aimAssistPixels: [0, 0] as [number, number], bloomPixels: [0, 0] as [number, number], autoaimAngle: 0, errorAngle: null, uiFlags: 0, chargeSeconds: 2, spec: part }
  afterEach(() => setReticleScreens(null))
  const doc = testReplayDoc({
    frameIntervalMs: 100, frameCount: 101,
    tracks: [{ slot: 1, team: 0, xuid: 'A', startFrame: 0, endFrame: 100, points: [{ t: 0, x: 0, y: 0, z: 0, h: 0 }] }],
    loadouts: [{ t: 0, slot: 1, w: ['0xC3542946'] }],
    inventory: [{ t: 0, slot: 1, d: 0 }],
    controlSpans: [{ slot: 1, kind: 'trigger', t0: 20, t1: 50, ms0: 2000, ms1: 5000 }],
  } as unknown as Parameters<typeof testReplayDoc>[0])

  it('climbs with the hold for a weapon that charges, and stays 0 for one that does not', () => {
    setReticleScreens({ template: part, weapons: { hinf_a: weapon, hinf_b: { ...weapon, chargeSeconds: undefined } } })
    expect(aimHudAt(doc, 'A', 30, 'hinf_a', null).charge).toEqual({ fraction: 0.5 })
    expect(aimHudAt(doc, 'A', 45, 'hinf_a', null).charge).toEqual({ fraction: 1, fullMs: 500 })
    expect(aimHudAt(doc, 'A', 60, 'hinf_a', null).charge).toEqual({ fraction: 0 })
    expect(aimHudAt(doc, 'A', 30, 'hinf_b', null).charge).toEqual({ fraction: 0 })
  })

  it('drives the screen: an animation on `charge` plays at the fraction', () => {
    const arc = { id: 'h:arc', order: 1, type: 'vectorarcwidget', name: 'arc', screen: 'h', r: { prop_width: 100, prop_height: 100, strokethickness: 3, endcompletion: 0 } }
    const spec = {
      ...part, nodes: [arc],
      binds: [{ target: 'anim:fill', prop: 'prop_animation_input', source: 'charge', screen: 'h' }],
      anims: [{ name: 'fill', input: 1, screen: 'h', tracks: [{ node: 'h:arc', prop: 'endcompletion', keys: [[0, 0], [1000, 1]] }] }],
    }
    setReticleScreens({ template: part, weapons: { hinf_a: { ...weapon, spec } } })
    const at = memoGameReticle()
    const draw = (fraction: number) => at('hinf_a', null, null, undefined, undefined, undefined, 0, undefined, undefined, undefined, { charge: { fraction } })
    expect(JSON.stringify(draw(0.5)?.prims)).not.toBe(JSON.stringify(draw(1)?.prims))
    expect(draw(1)).toBe(draw(1))
  })

  // The template holds the trigger and an empty animation, the weapon's screen the tracks and no trigger.
  it('pulses once full, by the template\'s state of the same group and animation, and repeats', () => {
    const arc = { id: 'h:arc', order: 1, type: 'vectorarcwidget', name: 'arc', screen: 'h', r: { prop_width: 100, prop_height: 100, strokethickness: 6, endcompletion: 1 } }
    const template = { ...part, states: [{ group: 'charge', trigger: { target: 't', prop: 'prop_active', source: 'charge', screen: 'tpl' }, anim: { name: 'pulse', input: 0, screen: 'tpl', tracks: [] } }] }
    const own = { group: 'charge', trigger: { target: 't', prop: 'prop_active', source: '#00000000', screen: 'h' }, anim: { name: 'pulse', input: 0, screen: 'h', tracks: [{ node: 'h:arc', prop: 'strokethickness', ending: 1, iterations: -1, keys: [[0, 6], [200, 4], [400, 6]] }] } }
    const draw = (state: typeof own, charge: { fraction: number; fullMs?: number }) => {
      setReticleScreens({ template, weapons: { hinf_a: { ...weapon, spec: { ...part, nodes: [arc], states: [state] } } } })
      return JSON.stringify(gameReticleAt('hinf_a', null, null, undefined, undefined, undefined, 0, undefined, undefined, undefined, { charge })?.prims)
    }
    const rest = draw(own, { fraction: 0 })
    expect(draw(own, { fraction: 0.9 })).toBe(rest)
    expect(draw(own, { fraction: 1, fullMs: 200 })).not.toBe(rest)
    expect(draw(own, { fraction: 1, fullMs: 600 })).toBe(draw(own, { fraction: 1, fullMs: 200 }))
    // A state of another group has no such trigger in the template.
    expect(draw({ ...own, group: 'other' }, { fraction: 1, fullMs: 200 })).toBe(rest)
  })
})
// The sprint state comes from the film's sprint stances (`doc.stances` kind `sprint`) of the player's lives.
describe('sprintAt', () => {
  const doc = {
    frameIntervalMs: 1000 / 30,
    tracks: [
      { xuid: 'me', slot: 3, startFrame: 0, endFrame: 300, points: [] },
      { xuid: 'other', slot: 4, startFrame: 0, endFrame: 300, points: [] },
    ],
    stances: [
      { kind: 'sprint', slot: 3, t0: 30, t1: 89 },
      { kind: 'sprint', slot: 3, t0: 150, t1: 179 },
      { kind: 'crouch', slot: 3, t0: 0, t1: 300 },
      { kind: 'sprint', slot: 4, t0: 0, t1: 300 },
    ],
  } as unknown as ReplayDocumentReady

  // A slot is a biped, not a player: the engine reassigns it on every respawn, so an OLD slot a
  // player once had tells nothing about a later life, even one of the SAME xuid in a different
  // slot. The frame being asked about must only ever see the stances of the ONE life (slot) whose
  // own window covers it.
  const livesDoc = {
    frameIntervalMs: 1000 / 30,
    tracks: [
      // The player's first life: slot 10, frames 0..100. It sprinted the whole time.
      { xuid: 'me', slot: 10, startFrame: 0, endFrame: 100, points: [] },
      // The player's SECOND life, a respawn: a new slot (20), frames 200..300, which never
      // sprinted. A frame in this life must never see the first life's (slot 10) sprint stance.
      { xuid: 'me', slot: 20, startFrame: 200, endFrame: 300, points: [] },
    ],
    stances: [
      { kind: 'sprint', slot: 10, t0: 0, t1: 100 },
    ],
  } as unknown as ReplayDocumentReady

  it('never leaks an old life\'s sprint stance into a later life of the same xuid in a different slot', () => {
    // Frame 50 falls inside the first life (slot 10, 0..100): sprinting, from the stance that life owns.
    expect(sprintAt(livesDoc, 'me', 50)).toMatchObject({ on: true })
    // Frame 250 falls inside the SECOND life (slot 20): it has no sprint stance of its own, so the
    // first life's (slot 10) must not leak in, even though both lives belong to the same xuid.
    expect(sprintAt(livesDoc, 'me', 250)).toBeUndefined()
  })

  it('is absent before the first sprint and for another player', () => {
    expect(sprintAt(doc, 'me', 10)).toBeUndefined()
    expect(sprintAt(doc, 'nobody', 100)).toBeUndefined()
  })

  it('is on inside a sprint, aged from its start; the first sprint has no prior state', () => {
    const s = sprintAt(doc, 'me', 45)!
    expect(s.on).toBe(true)
    expect(s.ageMs).toBeCloseTo(500, 5)
    expect(s.priorMs).toBeUndefined()
  })

  it('is off after it ends (t1 is the last sprint frame), aged from the end, the sprint as prior', () => {
    expect(sprintAt(doc, 'me', 89)!.on).toBe(true)
    const s = sprintAt(doc, 'me', 105)!
    expect(s.on).toBe(false)
    expect(s.ageMs).toBeCloseTo(500, 5)
    expect(s.priorMs).toBeCloseTo(2000, 5)
  })

  it('a second sprint takes the time since the first as its prior', () => {
    const s = sprintAt(doc, 'me', 150)!
    expect(s).toMatchObject({ on: true, ageMs: 0 })
    expect(s.priorMs).toBeCloseTo(2000, 5)
  })
})
