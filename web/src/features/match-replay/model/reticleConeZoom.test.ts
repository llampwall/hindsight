// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { testReplayDoc } from '../test/testDoc'
import { aimHudAt, coneZoomAt } from './aimHud'
import { verticalFovOf, zoomedVerticalFovOf } from './fovLogic'
import { adsEnabledFraction, zoomDivisor } from './reticleBloom'
import { CANVAS_H, DEFAULT_VFOV_RAD, reticleCones, type PenaltyFunction, type WeaponReticle } from './reticleScreens'

// The zoom fields as the HUD set (format 10, TestReticleScreensFromGame) exports them on the installed
// build: the BR75's and Stalker's sights read the cubic 0.786 x^3 - 2.572 x^2 + 2.786 x from 0.3 (0.2),
// the small arms' and the Bandit Evo's the smoothstep -2 x^3 + 3 x^2, both clamped, range 0..1. The
// cone fields beside them are the BR75's and MA40's as reticleScreens.test.ts reads them; the M41's and
// Bandit Evo's error angles are fixtures (bloom bounds unset) so their bloom cones are not 0.
const BR_CURVE: PenaltyFunction = { type: 8, min: 0, max: 1, curves: [[{ end: 3.4028235e38, coefs: [0.7859335, -2.571867, 2.7859335, 0] }]] }
const SMOOTH: PenaltyFunction = { type: 8, min: 0, max: 1, curves: [[{ end: 3.4028235e38, coefs: [-2, 3, 0, 0] }]] }
const base = { screen: '', spec: { nodes: [], binds: [], exprs: [], anims: [], states: [] }, adsCurveClamp: true }
const BR75: WeaponReticle = { ...base, weap: 'br75', aimAssistPixels: [20, 70], bloomPixels: [20, 30], autoaimAngle: 0.038397245, errorAngle: [0, 0], uiFlags: 0x20, mags: [2.5], adsEnabled: 0.3, adsCurve: BR_CURVE }
const MA40: WeaponReticle = { ...base, weap: 'ma40', aimAssistPixels: [0, 0], bloomPixels: [0, 0], autoaimAngle: 0.0523599, errorAngle: [0.00436332, 0.0366519], uiFlags: 0, mags: [1.4], adsEnabled: 0, adsCurve: SMOOTH }
const M41: WeaponReticle = { ...base, weap: 'm41', aimAssistPixels: [150, 500], bloomPixels: [0, 0], autoaimAngle: 0.15, errorAngle: [0.01, 0.01], uiFlags: 0x30, mags: [1.4], adsEnabled: 0, adsCurve: SMOOTH }
const EVO: WeaponReticle = { ...base, weap: 'evo', aimAssistPixels: [0, 0], bloomPixels: [0, 0], autoaimAngle: 0.04, errorAngle: [0.005, 0.005], uiFlags: 0, mags: [1.6], adsEnabled: 0.3, adsCurve: SMOOTH }

const rad = (deg: number) => (deg * Math.PI) / 180
const zoomedAt = (m: number) => rad(zoomedVerticalFovOf(108, m, 16 / 9))
// The exe's projection of a half-angle under a vertical field (0x1409b589c).
const span = (half: number, v: number) => (CANVAS_H * Math.tan(half)) / Math.tan(v / 2)

describe('the zoom divisor (0x14049b57c, 0x14049b808)', () => {
  it('reads t from the sight curve past the enabled fraction', () => {
    expect(adsEnabledFraction(BR75, 0)).toBe(0)
    expect(adsEnabledFraction(BR75, 0.3)).toBe(0)
    expect(adsEnabledFraction(BR75, 1)).toBeCloseTo(1, 6)
    // s 0.65: x = 0.35 / 0.7 = 0.5, the cubic there.
    expect(adsEnabledFraction(BR75, 0.65)).toBeCloseTo(0.7859335 / 8 - 2.571867 / 4 + 2.7859335 / 2, 6)
    expect(adsEnabledFraction(MA40, 0.5)).toBeCloseTo(0.5, 6)
    // An enabled fraction of 1 is a step at s = 1 (0x1422511f2).
    expect(adsEnabledFraction({ adsEnabled: 1, adsCurve: SMOOTH }, 0.99)).toBe(0)
    expect(adsEnabledFraction({ adsEnabled: 1, adsCurve: SMOOTH }, 1)).toBe(1)
  })

  it('is 1 at the hip and the sight magnification fully aimed', () => {
    for (const w of [BR75, MA40, M41, EVO]) expect(zoomDivisor(w, 0, 0)).toBe(1)
    expect(zoomDivisor(BR75, 1, 1)).toBeCloseTo(2.5, 6)
    expect(zoomDivisor(MA40, 1, 1)).toBeCloseTo(1.4, 6)
    expect(zoomDivisor(EVO, 1, 1)).toBeCloseTo(1.6, 6)
    expect(zoomDivisor(MA40, 1, 0.5)).toBeCloseTo(1.2, 6)
    expect(zoomDivisor({ mags: [] }, 1, 1)).toBe(1)
  })
})

describe('the cones zoomed (0x140613c04, 0x1406152a4)', () => {
  it('BR75, aim-flagged: the aim cone keeps its hip size, undivided at the unzoomed field', () => {
    const z = coneZoomAt(BR75, { level: 1, shownLevel: 1, amount: 1, mag: 2.5 })
    expect(z.d).toBeCloseTo(2.5, 6)
    expect(z.zoomedVfovRad).toBeCloseTo(zoomedAt(2.5), 9)
    const hip = reticleCones(BR75, DEFAULT_VFOV_RAD)
    const zoomed = reticleCones(BR75, DEFAULT_VFOV_RAD, 0, z.zoomedVfovRad, z.d)
    expect(hip.aim).toBeCloseTo(span(0.038397245 / 2, DEFAULT_VFOV_RAD), 6)
    expect(zoomed.aim).toBeCloseTo(hip.aim, 9)
    // Its error angle is [0, 0]: the bloom cone is 0 at any d, held to its 20 minimum.
    expect(zoomed.bloom).toBe(20)
  })

  it('MA40, unflagged: both cones divide by d and project through the zoomed field', () => {
    const hip = reticleCones(MA40, DEFAULT_VFOV_RAD)
    expect(hip.aim).toBeCloseTo(span(0.0523599 / 2, DEFAULT_VFOV_RAD), 6)
    expect(hip.bloom).toBeCloseTo(span(0.00436332, DEFAULT_VFOV_RAD), 6)
    const v = zoomedAt(1.4)
    const z = reticleCones(MA40, DEFAULT_VFOV_RAD, 0, v, zoomDivisor(MA40, 1, 1))
    expect(z.aim).toBeCloseTo(span(0.0523599 / 2 / 1.4, v), 6)
    expect(z.bloom).toBeCloseTo(span(0.00436332 / 1.4, v), 6)
  })

  it('M41, aim- and bloom-flagged: the aim cone is held, the bloom cone divides by d at the unzoomed field', () => {
    const hip = reticleCones(M41, DEFAULT_VFOV_RAD)
    const z = reticleCones(M41, DEFAULT_VFOV_RAD, 0, zoomedAt(1.4), zoomDivisor(M41, 1, 1))
    expect(z.aim).toBeCloseTo(hip.aim, 9)
    expect(hip.bloom).toBeCloseTo(span(0.01, DEFAULT_VFOV_RAD), 6)
    expect(z.bloom).toBeCloseTo(span(0.01 / 1.4, DEFAULT_VFOV_RAD), 6)
  })

  it('Bandit Evo at its 1.6x: unflagged, divided by 1.6 through the zoomed field', () => {
    const hip = reticleCones(EVO, DEFAULT_VFOV_RAD, 0, DEFAULT_VFOV_RAD, zoomDivisor(EVO, 0, 0))
    expect(hip.aim).toBeCloseTo(span(0.02, DEFAULT_VFOV_RAD), 6)
    expect(hip.bloom).toBeCloseTo(span(0.005, DEFAULT_VFOV_RAD), 6)
    const c = coneZoomAt(EVO, { level: 1, shownLevel: 1, amount: 1, mag: 1.6 })
    const z = reticleCones(EVO, DEFAULT_VFOV_RAD, 0, c.zoomedVfovRad, c.d)
    expect(z.aim).toBeCloseTo(span(0.02 / 1.6, zoomedAt(1.6)), 6)
    expect(z.bloom).toBeCloseTo(span(0.005 / 1.6, zoomedAt(1.6)), 6)
  })

  it('skips the aim divisor on aim assist flags bit 0, never the bloom one', () => {
    const w = { ...EVO, aimAssistFlags: 1 }
    const v = zoomedAt(1.6)
    const z = reticleCones(w, DEFAULT_VFOV_RAD, 0, v, 1.6)
    expect(z.aim).toBeCloseTo(span(0.02, v), 6)
    expect(z.bloom).toBeCloseTo(span(0.005 / 1.6, v), 6)
  })

  it('follows the viewer field setting: the reference stills shot at 78 against the 108 default', () => {
    // The Mutilator's unbounded aim cone: 289 canvas units (145 px at 1080p) at 78, 182 at 108.
    const MUTILATOR: WeaponReticle = { ...base, weap: 'mutilator', aimAssistPixels: [0, 0], bloomPixels: [0, 0], autoaimAngle: 0.12217305, errorAngle: [0, 0], uiFlags: 0 }
    const v78 = rad(verticalFovOf(78))
    expect(reticleCones(MUTILATOR, v78).aim).toBeCloseTo(289.2, 0)
    expect(reticleCones(MUTILATOR, DEFAULT_VFOV_RAD).aim).toBeCloseTo(181.7, 0)
    const doc = testReplayDoc({ tracks: [] })
    expect(aimHudAt(doc, 'A', 0, null, null, null, null, 78).vfovRad).toBeCloseTo(v78, 9)
    expect(aimHudAt(doc, 'A', 0, null, null).vfovRad).toBeCloseTo(DEFAULT_VFOV_RAD, 9)
    expect(coneZoomAt(MA40, { level: 0, shownLevel: 0, amount: 0, mag: 1 }, 78).zoomedVfovRad).toBeCloseTo(v78, 9)
    expect(coneZoomAt(MA40, { level: 1, shownLevel: 1, amount: 1, mag: 1.4 }, 78).zoomedVfovRad).toBeCloseTo(rad(zoomedVerticalFovOf(78, 1.4, 16 / 9)), 9)
  })

  it('stays at the hip without a weapon or zoom', () => {
    expect(coneZoomAt(undefined, { level: 1, shownLevel: 1, amount: 1, mag: 2 })).toEqual({ zoomedVfovRad: DEFAULT_VFOV_RAD, d: 1 })
    expect(coneZoomAt(MA40, { level: 0, shownLevel: 0, amount: 0, mag: 1 })).toEqual({ zoomedVfovRad: DEFAULT_VFOV_RAD, d: 1 })
  })
})
