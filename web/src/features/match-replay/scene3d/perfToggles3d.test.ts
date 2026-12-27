// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it } from 'vitest'

import { MAP_TERM_UNIFORMS, setMapTerms } from './mapTerms3d'
import { PERF_TOGGLES_DEFAULT, currentPerfToggles, exposureFreezeOn, exposureHold, installPerfToggles, readPerfToggles, shieldSurfaceOn, type PerfToggles } from './perfToggles3d'

const fresh = (): PerfToggles => ({ ...PERF_TOGGLES_DEFAULT })

describe('perfToggles3d', () => {
  afterEach(() => { delete window.__it3dPerfToggles })

  it('compiles the map, the players and the shadow-only copies once, and only what can draw, each with its own switch', () => {
    const steps = ['oneMapCompile', 'onePlayerCompile', 'skipShadowColorCompile', 'compileDrawnOnly'] as const
    for (const name of steps) {
      expect(PERF_TOGGLES_DEFAULT[name]).toBe(true)
      expect(readPerfToggles({ [name]: false }, fresh())).toEqual({ ...PERF_TOGGLES_DEFAULT, [name]: false })
    }
  })

  it('requires an explicit opt-in for each shader store experiment', () => {
    for (const name of ['omitShaderName', 'omitAtlasCubeUV', 'padProbeTable', 'loopLampShadowTaps'] as const) {
      expect(PERF_TOGGLES_DEFAULT[name]).toBe(false)
      expect(readPerfToggles({ [name]: true }, fresh())).toEqual({ ...PERF_TOGGLES_DEFAULT, [name]: true })
      expect(readPerfToggles({ [name]: 1 }, fresh())[name]).toBe(false)
    }
  })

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

  it('reads the switch that draws the name tags in the picture, on by default', () => {
    expect(PERF_TOGGLES_DEFAULT.labelsInPicture).toBe(true)
    expect(readPerfToggles({ labelsInPicture: false }, fresh()).labelsInPicture).toBe(false)
  })

  it('reads the map cull knob, on by default', () => {
    expect(PERF_TOGGLES_DEFAULT.mapCull).toBe(true)
    expect(readPerfToggles({}, fresh()).mapCull).toBe(true)
    expect(readPerfToggles({ mapCull: false }, fresh()).mapCull).toBe(false)
    expect(readPerfToggles({ mapCull: 'no' }, fresh()).mapCull).toBe(true)
  })

  it('reads the meter cull knob, on by default', () => {
    expect(PERF_TOGGLES_DEFAULT.meterCull).toBe(true)
    expect(readPerfToggles({}, fresh()).meterCull).toBe(true)
    expect(readPerfToggles({ meterCull: false }, fresh()).meterCull).toBe(false)
    expect(readPerfToggles({ meterCull: 'no' }, fresh()).meterCull).toBe(true)
  })

  it('reads the map shading knobs, on by default, into the shared uniforms', () => {
    const keys = ['mapLamps', 'mapBaked', 'mapLayers', 'mapDetail', 'mapShadowSample', 'mapFog', 'mapFlat', 'mapCut', 'mapLampShadows', 'mapLampGobos', 'lampRangeFirst', 'lampFacingFirst', 'lampShadowPacked'] as const
    for (const k of keys) expect(PERF_TOGGLES_DEFAULT[k]).toBe(true)
    const t = readPerfToggles({ mapLamps: false, mapLayers: false, mapFog: false, mapFlat: 'no', mapCut: false, mapLampGobos: false, lampRangeFirst: false }, fresh())
    expect(t).toEqual({ ...PERF_TOGGLES_DEFAULT, mapLamps: false, mapLayers: false, mapFog: false, mapCut: false, mapLampGobos: false, lampRangeFirst: false })
    const a = MAP_TERM_UNIFORMS.uMapTermsA.value
    const b = MAP_TERM_UNIFORMS.uMapTermsB.value
    const c = MAP_TERM_UNIFORMS.uMapTermsC.value
    setMapTerms(t)
    expect(MAP_TERM_UNIFORMS.uMapTermsA.value).toBe(a)
    expect(a.toArray()).toEqual([0, 1, 0, 1])
    expect(b.toArray()).toEqual([1, 0, 1, 0])
    expect(c.toArray()).toEqual([1, 0, 0, 1])
    const d = MAP_TERM_UNIFORMS.uMapTermsD.value
    setMapTerms(readPerfToggles({ lampShadowPacked: false }, fresh()))
    expect(d.x).toBe(0)
    setMapTerms(fresh())
    expect([...a.toArray(), ...b.toArray(), ...c.toArray(), ...d.toArray()]).toEqual(Array(16).fill(1))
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

  it('reads the exposure diagnostics knobs, off by default', () => {
    expect(PERF_TOGGLES_DEFAULT.exposureFreeze).toBe(false)
    expect(PERF_TOGGLES_DEFAULT.exposureDiscard).toBe(false)
    const t = readPerfToggles({}, fresh())
    expect(t.exposureFreeze).toBe(false)
    expect(t.exposureDiscard).toBe(false)
    const u = readPerfToggles({ exposureFreeze: true, exposureDiscard: 'no' }, fresh())
    expect(u.exposureFreeze).toBe(true)
    expect(u.exposureDiscard).toBe(false)
  })

  it('exposureFreezeOn reads the console knob directly', () => {
    expect(exposureFreezeOn()).toBe(false)
    window.__it3dPerfToggles = { exposureFreeze: true }
    expect(exposureFreezeOn()).toBe(true)
    window.__it3dPerfToggles = {}
    expect(exposureFreezeOn()).toBe(false)
  })

  it('exposureHold: both knobs off, the frame shows the live value', () => {
    let asked = 0
    const r = exposureHold(false, false, 1.5, () => { asked++; return 2.5 })
    expect(r.show).toBe(2.5)
    expect(r.held).toBeUndefined() // the held value clears when both knobs are off
    expect(r.meter).toBe('run')
    expect(asked).toBe(1)
  })

  it('exposureHold: the first held frame captures, later frames hold without asking', () => {
    let asked = 0
    const current = () => { asked++; return 2.5 }
    const first = exposureHold(true, false, undefined, current)
    expect(first.show).toBe(2.5)
    expect(first.held).toBe(2.5)
    expect(first.meter).toBe('skip') // freeze wins: the meter does nothing
    expect(asked).toBe(1)
    const later = exposureHold(false, true, first.held, current)
    expect(later.show).toBe(2.5)
    expect(later.held).toBe(2.5)
    expect(later.meter).toBe('run') // discard: the meter runs, its answer never reaches the screen
    expect(asked).toBe(1) // a held frame past the capture never asks for the live value
  })

  it('exposureHold: freeze wins if both on, and a captured null holds', () => {
    const both = exposureHold(true, true, undefined, () => 3)
    expect(both.meter).toBe('skip')
    expect(both.show).toBe(3)
    const nullHold = exposureHold(false, true, null, () => { throw new Error('must not ask') })
    expect(nullHold.show).toBeNull() // a captured null is a held value, not "not captured yet"
    expect(nullHold.held).toBeNull()
    expect(nullHold.meter).toBe('run')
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
