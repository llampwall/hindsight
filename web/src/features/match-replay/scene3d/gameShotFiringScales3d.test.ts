// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * A firing effect's scale A and B, from its effe root's own scale overrides evaluated on the firing
 * weapon at the shot (`firingScales`; infinite-library firing-effect-scales.md, CONFIRMED). The BR
 * family's 54e44bf4 names B = a7442a48 = min(1, 40 x zoom_level) and A = 8a55b5c9 from
 * precision_aim_percent; its first-person systems' alpha is 1 - curve(B).
 */
import { describe, expect, it } from 'vitest'
import { firingScales, zoomLevelInput, type ShotEffect, type WeaponShot } from './gameShotEffects3d'
import { FN_CONSTANT, FN_IDENTITY, IN_SCALE_B, propertyAt, type IdleFunction, type ParticleFunction } from './weaponIdleEffects3dModel'

/** a7442a48 as both rifles export it: zoom_level through 40x, clamped to 1. */
const ZOOM_B: IdleFunction = { import: 'zoom_level', default: 0, export: '#a7442a48', mapping: { type: FN_IDENTITY, input: 0, rangeInput: 0, min: 0, max: 40 } }
/** 8a55b5c9: precision_aim_percent (0 at the hip; zoomed, not fed: OPEN), turned off with a4878874. */
const AIM_A: IdleFunction = { import: 'precision_aim_percent', default: 1, export: '#8a55b5c9', turnOffWith: '#a4878874' }

const FIRING = { effect: '54e44bf4', cameraRange: [0, 1], deathDelay: 0, systems: [], scaleAOverride: '#8a55b5c9', scaleBOverride: '#a7442a48' } as unknown as ShotEffect
const weapon = (zoomLevels: number): WeaponShot => ({ functions: [AIM_A, ZOOM_B], zoomLevels } as unknown as WeaponShot)
const BR75 = weapon(1)
const MA40 = weapon(0)
const S7 = weapon(2)

/** The first-person systems' alpha2, 1 - B (the curve taken as the identity for the check). */
const ALPHA_ONE_MINUS_B: ParticleFunction = { type: FN_IDENTITY, input: IN_SCALE_B, rangeInput: 0, min: 1, max: 0 }
const alphaAt = (scaleB: number) => propertyAt(ALPHA_ONE_MINUS_B, (k) => (k === IN_SCALE_B ? scaleB : 0))

describe('firing effect scale overrides', () => {
  it('zoom_level is the level over the magnification levels, 0 unzoomed or with no level', () => {
    expect(zoomLevelInput(0, 1)).toBe(0)
    expect(zoomLevelInput(1, 1)).toBe(1)
    expect(zoomLevelInput(1, 2)).toBe(0.5)
    expect(zoomLevelInput(2, 2)).toBe(1)
    expect(zoomLevelInput(1, 0)).toBe(0)
    expect(zoomLevelInput(1, undefined)).toBe(0)
  })

  it('BR75 at the hip: B = 0, so its first-person flash is no longer drawn at alpha 0', () => {
    const s = firingScales(FIRING, BR75, 0)
    expect(s.scaleB).toBe(0)
    expect(alphaAt(s.scaleB)).toBe(1)
  })

  it('BR75 scoped: B = 1, the flash hidden in the scope (alpha 0)', () => {
    const s = firingScales(FIRING, BR75, 1)
    expect(s.scaleB).toBe(1)
    expect(alphaAt(s.scaleB)).toBe(0)
  })

  it('S7 scoped at either level: B = 1', () => {
    expect(firingScales(FIRING, S7, 1).scaleB).toBe(1)
    expect(firingScales(FIRING, S7, 2).scaleB).toBe(1)
  })

  it('MA40 (no magnification level): B = 0 at the hip and aiming', () => {
    expect(firingScales(FIRING, MA40, 0).scaleB).toBe(0)
    expect(firingScales(FIRING, MA40, 1).scaleB).toBe(0)
  })

  it('A from precision_aim_percent: 0 at the hip; zoomed, its ramp is not fed and A stays 1 (OPEN), never the function default', () => {
    expect(firingScales(FIRING, BR75, 0).scaleA).toBe(0)
    expect(firingScales(FIRING, { ...BR75, functions: [{ ...AIM_A, default: 0.25 }, ZOOM_B] }, 1).scaleA).toBe(1)
  })

  it('an import the view does not feed at a shot keeps 1 (the Needler on a full magazine)', () => {
    const needler = { ...FIRING, scaleAOverride: undefined, scaleBOverride: '#0ba647d6' } as unknown as ShotEffect
    const w = { functions: [{ import: 'primary_ammunition', default: 0, export: '#0ba647d6' }] } as unknown as WeaponShot
    expect(firingScales(needler, w, 0).scaleB).toBe(1)
  })

  it('a function whose mapping is a constant does not wait on its import (the Ravager heat function, 1)', () => {
    const ravager = { ...FIRING, scaleAOverride: undefined, scaleBOverride: '#86b59a72' } as unknown as ShotEffect
    const w = { functions: [{ import: 'heat', default: 0, export: '#86b59a72', mapping: { type: FN_CONSTANT, input: 0, rangeInput: 0, min: 1, max: 1 } }] } as unknown as WeaponShot
    expect(firingScales(ravager, w, 0).scaleB).toBe(1)
  })

  it('an effect with no override keeps 1 and 1', () => {
    const plain = { ...FIRING, scaleAOverride: undefined, scaleBOverride: undefined } as ShotEffect
    expect(firingScales(plain, BR75, 1)).toEqual({ scaleA: 1, scaleB: 1 })
  })

  it('an override name nothing exports reads 0 (the Shock Rifle and Skewer 3d52840a), at the hip and zoomed', () => {
    const shock = { ...FIRING, scaleAOverride: undefined, scaleBOverride: '#3d52840a' } as unknown as ShotEffect
    expect(firingScales(shock, BR75, 0)).toEqual({ scaleA: 1, scaleB: 0 })
    expect(firingScales(shock, BR75, 1).scaleB).toBe(0)
    expect(alphaAt(firingScales(shock, BR75, 0).scaleB)).toBe(1)
  })

  it('two simultaneous shots of one weapon, one scoped and one not, keep their own scales', () => {
    const hip = firingScales(FIRING, BR75, 0)
    const scoped = firingScales(FIRING, BR75, 1)
    expect(hip).not.toBe(scoped)
    expect([hip.scaleB, scoped.scaleB]).toEqual([0, 1])
    // Reading the second does not change the first (no shared state between instances).
    expect(hip.scaleB).toBe(0)
  })
})
