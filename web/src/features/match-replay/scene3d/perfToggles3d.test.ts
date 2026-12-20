// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it } from 'vitest'

import { MAP_TERM_UNIFORMS, setMapTerms } from './mapTerms3d'
import { PERF_TOGGLES_DEFAULT, currentPerfToggles, installPerfToggles, readPerfToggles, shieldSurfaceOn, type PerfToggles } from './perfToggles3d'

const fresh = (): PerfToggles => ({ ...PERF_TOGGLES_DEFAULT })

describe('perfToggles3d', () => {
  afterEach(() => { delete window.__it3dPerfToggles })

  it('reads defaults from nothing or garbage', () => {
    expect(readPerfToggles(undefined, fresh())).toEqual(PERF_TOGGLES_DEFAULT)
    expect(readPerfToggles('x', fresh())).toEqual(PERF_TOGGLES_DEFAULT)
    expect(readPerfToggles({ outline: 'no', pixelRatio: '1' }, fresh())).toEqual(PERF_TOGGLES_DEFAULT)
  })

  it('takes booleans and a bounded pixel ratio', () => {
    const t = readPerfToggles({ variant: false, shadows: false, pixelRatio: 0.5 }, fresh())
    expect(t).toEqual({ ...PERF_TOGGLES_DEFAULT, variant: false, shadows: false, pixelRatio: 0.5 })
    expect(readPerfToggles({ pixelRatio: 10 }, fresh()).pixelRatio).toBeNull()
    expect(readPerfToggles({ pixelRatio: NaN }, fresh()).pixelRatio).toBeNull()
  })

  it('reads the map cull knob, on by default', () => {
    expect(PERF_TOGGLES_DEFAULT.mapCull).toBe(true)
    expect(readPerfToggles({}, fresh()).mapCull).toBe(true)
    expect(readPerfToggles({ mapCull: false }, fresh()).mapCull).toBe(false)
    expect(readPerfToggles({ mapCull: 'no' }, fresh()).mapCull).toBe(true)
  })

  it('reads the map shading knobs, on by default, into the shared uniforms', () => {
    const keys = ['mapLamps', 'mapBaked', 'mapLayers', 'mapDetail', 'mapShadowSample', 'mapFog', 'mapFlat', 'mapCut', 'mapLampShadows', 'mapLampGobos'] as const
    for (const k of keys) expect(PERF_TOGGLES_DEFAULT[k]).toBe(true)
    const t = readPerfToggles({ mapLamps: false, mapLayers: false, mapFog: false, mapFlat: 'no', mapCut: false, mapLampGobos: false }, fresh())
    expect(t).toEqual({ ...PERF_TOGGLES_DEFAULT, mapLamps: false, mapLayers: false, mapFog: false, mapCut: false, mapLampGobos: false })
    const a = MAP_TERM_UNIFORMS.uMapTermsA.value
    const b = MAP_TERM_UNIFORMS.uMapTermsB.value
    const c = MAP_TERM_UNIFORMS.uMapTermsC.value
    setMapTerms(t)
    expect(MAP_TERM_UNIFORMS.uMapTermsA.value).toBe(a)
    expect(a.toArray()).toEqual([0, 1, 0, 1])
    expect(b.toArray()).toEqual([1, 0, 1, 0])
    expect(c.toArray()).toEqual([1, 0, 1, 1])
    setMapTerms(fresh())
    expect([...a.toArray(), ...b.toArray(), ...c.toArray()]).toEqual(Array(12).fill(1))
  })

  it('returns a field to its default once the console deletes it', () => {
    const out = fresh()
    readPerfToggles({ outline: false }, out)
    readPerfToggles({}, out)
    expect(out.outline).toBe(true)
  })

  it('reads the shield surface knob, on by default', () => {
    expect(PERF_TOGGLES_DEFAULT.shieldSurface).toBe(true)
    expect(readPerfToggles({}, fresh()).shieldSurface).toBe(true)
    expect(readPerfToggles({ shieldSurface: false }, fresh()).shieldSurface).toBe(false)
    expect(readPerfToggles({ shieldSurface: 'no' }, fresh()).shieldSurface).toBe(true)
  })

  it('shieldSurfaceOn reads the console knob directly, on unless set to false', () => {
    expect(shieldSurfaceOn()).toBe(true)
    window.__it3dPerfToggles = {}
    expect(shieldSurfaceOn()).toBe(true)
    installPerfToggles()
    window.__it3dPerfToggles!.shieldSurface = false
    expect(shieldSurfaceOn()).toBe(false)
  })

  it('installs the defaults on window without overwriting what the console set', () => {
    installPerfToggles()
    expect(window.__it3dPerfToggles).toEqual(PERF_TOGGLES_DEFAULT)
    window.__it3dPerfToggles!.minimap = false
    installPerfToggles()
    expect(currentPerfToggles(fresh()).minimap).toBe(false)
  })
})
