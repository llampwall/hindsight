// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { camoUsesBySlot, overshieldLoopAge } from './bodyFx3d'
import { frontPoint, litImpacts, makeShell, showShell, type BodyFxState } from './bodyShell3d'
import {
  bandMask, colorAt, constantOf, evalCurve, parseShieldEvents, parseShieldHit, plasmaExponent, propertyAt, shieldExposure, slotColor, termColor,
  type GeneratorColor, type GeneratorCurve, type ShieldEventLook, type ShieldGenerator, type ShieldHitLook,
} from './shieldGenerator3d'
import { CAMO_OVERLAY_ORDER } from './activeCamo3d'
import { BODY_EVENTS, eventInputs, eventLive, generatorBlend, inputOf, makeEventShell, makeEventShells, makeHealthShell, showEventShell, showHealthShell, type CamoShieldRow } from './shieldEventShell3d'
import type { ShieldImpact } from './shieldImpacts3d'
import { NO_SHIELD_FX } from './shields3d'

const FLT_MAX = 3.4028234663852886e38
/** The hit intensity's curve as the library build reads it from the tag: 90 -> 0, linear then cubic. */
const HIT_INTENSITY: GeneratorCurve = {
  rangeMin: 90, rangeMax: 0, saturate: true,
  segments: [
    { kind: 'linear', domainMax: 0.10333333, c: [7.6451616, 0, 0, 0] },
    { kind: 'cubic', domainMax: FLT_MAX, c: [0.49895266, -1.3106544, 1.1244504, 0.68725115] },
  ],
}
/** The hit radius's curve: 0.1 -> 0.05 u. */
const HIT_RADIUS: GeneratorCurve = {
  rangeMin: 0.1, rangeMax: 0.05, saturate: true,
  segments: [
    { kind: 'linear', domainMax: 0.6983333, c: [0.13842481, 0, 0, 0] },
    { kind: 'cubic', domainMax: FLT_MAX, c: [-1.8765619, -4.862851, 15.355386, -7.615974] },
  ],
}

/** The shield impact generator's entry as the library build writes it (efge 70e04608). */
function hitEntry(): ShieldGenerator {
  return {
    generator: '70e04608', additive: true, tintInsteadOfReplace: false,
    edgeColorMode: 0, plasmaCenterColorMode: 0, plasmaEdgeColorMode: 0, hitColorMode: 3, flatColorMode: 0,
    edgeGlowIntensity: { constant: 0 }, plasmaCenterIntensity: { constant: 0 }, plasmaEdgeIntensity: { constant: 0 },
    flatColorIntensity: { constant: 0 }, extrusionDistance: { constant: 0.005 }, oscillationAmplitude: { constant: 0 },
    hitIntensity: { input: 'impactTime', curve: HIT_INTENSITY }, hitRadius: { input: 'impactTime', curve: HIT_RADIUS },
    colorOverrideDesaturation: { constant: 0 }, inverseHitTime: 1,
    flatColor: [0, 0, 0],
    edgeOuterFadeRadius: 0, edgeInnerFadeRadius: 0.75, edgeScaleOuter: 19.999996, edgeScaleInner: -1.4285715,
    noiseBlendMode: 0, plasma0Intensity: 1, plasma0Sharpness: 1, noise1UScale: 1, noise1VScale: 1,
    plasma1Intensity: 1, plasma1Sharpness: 1, noise2UScale: 1, noise2VScale: 1,
    plasmaTileScale: 2, plasmaScrollSpeed: 0.1, plasmaEdgeSharpness: 0, plasmaCenterSharpness: 1,
    plasmaOuterFadeRadius: 0, plasmaInnerFadeRadius: 0.75, plasmaEdgeScaleInner: -1.4285715, plasmaEdgeScaleOuter: 19.999996,
    useHitBlob: false, exposureAmount: 1,
    noise1: { file: 'fx-83a84c7e.png', srgb: true },
    noise2: { file: 'fx-00003b45.png', srgb: true },
    hitBlob: { file: 'fx-00002520.png', srgb: true },
  }
}

const TEAM = new THREE.Color(1, 0, 1)

function look(): ShieldHitLook {
  return { gen: hitEntry(), noise1: new THREE.Texture(), noise2: new THREE.Texture() }
}

function fx(over: Partial<BodyFxState> = {}): BodyFxState {
  return {
    shield: { ...NO_SHIELD_FX },
    equip: { camo: 0, overshield: 0, overshieldAge: -1 },
    phase: 0,
    ally: false,
    teamColor: TEAM.clone(),
    outlineColor: TEAM.clone(),
    overshieldColor: new THREE.Color(),
    camoColor: new THREE.Color(),
    shieldHit: look(),
    impacts: [],
    shieldEvents: [],
    ...over,
  }
}

/** A hit `age` seconds old along the ray from `origin` toward -Z. */
function impact(age: number, origin = new THREE.Vector3(0, 0, 5)): ShieldImpact {
  return { origin, dir: new THREE.Vector3(0, 0, -1), age }
}

/** A skinned mesh under a root, as a Spartan copy holds them: a 1 x 2 x 1 box at the origin, one bone. */
function spartan(): THREE.Object3D {
  const root = new THREE.Group()
  const geo = new THREE.BoxGeometry(1, 2, 1, 4, 8, 4)
  const n = geo.attributes.position.count
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4))
  const bone = new THREE.Bone()
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial())
  mesh.add(bone)
  mesh.bind(new THREE.Skeleton([bone]))
  root.add(mesh)
  return root
}

describe('parseShieldHit', () => {
  it('reads the library entry', () => {
    expect(parseShieldHit({ shield_hit: hitEntry() })?.generator).toBe('70e04608')
  })

  it('answers null without the entry or with a malformed one', () => {
    expect(parseShieldHit({ shield_hit: null })).toBeNull()
    expect(parseShieldHit({})).toBeNull()
    expect(parseShieldHit({ shield_hit: { ...hitEntry(), plasmaTileScale: 'x' } })).toBeNull()
    expect(parseShieldHit({ shield_hit: { ...hitEntry(), hitIntensity: { constant: 'x' } } })).toBeNull()
    expect(parseShieldHit({ shield_hit: { ...hitEntry(), noise1: null } })).toBeNull()
    expect(parseShieldHit({ shield_hit: { ...hitEntry(), hitIntensity: { input: 'impactTime', curve: { ...HIT_INTENSITY, segments: [] } } } })).toBeNull()
    expect(parseShieldHit({ shield_hit: { ...hitEntry(), inverseHitTime: undefined } })).toBeNull()
  })
})

describe('the generator shader helpers', () => {
  it('bandMask rises from the outer radius and falls to the inner one', () => {
    const g = hitEntry()
    const band = (nv: number) => bandMask(nv, g.plasmaOuterFadeRadius, g.plasmaInnerFadeRadius, g.plasmaEdgeScaleOuter, g.plasmaEdgeScaleInner)
    expect(band(-0.1)).toBe(0) // a back face
    expect(band(0)).toBe(0)
    expect(band(0.025)).toBeCloseTo(0.5, 3)
    expect(band(0.05)).toBeCloseTo(1, 3)
    expect(band(0.4)).toBeCloseTo(0.5, 3)
    expect(band(0.75)).toBeCloseTo(0, 5)
    expect(band(1)).toBe(0) // facing the camera
  })

  it('plasmaExponent: the pattern face-on, solid at the silhouette band', () => {
    const g = hitEntry()
    expect(plasmaExponent(g, 0)).toBe(1)
    expect(plasmaExponent(g, 1)).toBe(0)
    expect(plasmaExponent(g, 0.5)).toBe(0.5)
  })

  it('evalCurve reads the hit curves as the compute shader does', () => {
    expect(evalCurve(HIT_INTENSITY, 0)).toBe(90)
    expect(evalCurve(HIT_INTENSITY, 0.10333333)).toBeCloseTo(18.86, 1)
    expect(evalCurve(HIT_INTENSITY, 0.5)).toBeCloseTo(1.42, 1)
    expect(evalCurve(HIT_INTENSITY, 1)).toBeCloseTo(0, 3)
    // The input saturates: before the impact is the impact, past 1 s is 1 s.
    expect(evalCurve(HIT_INTENSITY, -1)).toBe(90)
    expect(evalCurve(HIT_INTENSITY, 5)).toBeCloseTo(0, 3)
    expect(evalCurve(HIT_RADIUS, 0)).toBeCloseTo(0.1, 6)
    expect(evalCurve(HIT_RADIUS, 1)).toBeCloseTo(0.05, 4)
    expect(evalCurve({ rangeMin: 2, rangeMax: 4, saturate: false, segments: [{ kind: 'identity', domainMax: 1, c: [0, 0, 0, 0] }] }, 0.5)).toBe(3)
    expect(evalCurve({ rangeMin: 0, rangeMax: 1, saturate: false, segments: [{ kind: 'power', domainMax: 1, c: [0, 1, 2, 0] }] }, 0.5)).toBe(0.25)
  })

  it('propertyAt: a constant, a read curve, or null for an unread one', () => {
    expect(propertyAt({ constant: 0.005 }, 0.3)).toBe(0.005)
    expect(propertyAt({ input: 'impactTime', curve: HIT_INTENSITY }, 0)).toBe(90)
    expect(propertyAt({ input: 'impactTime' }, 0)).toBeNull()
  })
  it('propertyAt: a combined property adds or multiplies its second input, unread without it', () => {
    const p = { input: 'effectScaleA', curve: HIT_INTENSITY, combine: 2, combineInput: 'effectScaleA' }
    expect(propertyAt(p, 0)).toBeNull()
    expect(propertyAt(p, 0, 0.5)).toBe(45)
    expect(propertyAt({ ...p, combine: 1 }, 0, 0.5)).toBe(90.5)
  })
  it('constantOf falls back for an undecoded function', () => {
    expect(constantOf({ constant: 0.005 }, 9)).toBe(0.005)
    expect(constantOf({ input: 'impactTime' }, 9)).toBe(9)
  })

  it('slotColor: slot 3 the team color, the others white; slots 1..3 desaturated', () => {
    const out = new THREE.Color()
    for (const s of [0, 1, 2, 4]) expect(slotColor(s, TEAM, 0, out).getHex()).toBe(0xffffff)
    expect(slotColor(3, TEAM, 0, out).equals(TEAM)).toBe(true)
    const grey = 0.2125 + 0.0721
    slotColor(3, TEAM, 1, out)
    expect([out.r, out.g, out.b].map((v) => +v.toFixed(4))).toEqual([grey, grey, grey].map((v) => +v.toFixed(4)))
    // White stays white desaturated; slot 4 is not desaturated.
    expect(slotColor(1, TEAM, 1, out).toArray().map((v) => +v.toFixed(4))).toEqual([1, 1, 1])
    expect(slotColor(4, TEAM, 1, out).getHex()).toBe(0xffffff)
  })

  it('termColor: the slot color times the intensity, times the own color unless the slot replaces it', () => {
    const out = new THREE.Color()
    const own = new THREE.Color(0.5, 1, 0.25)
    termColor(hitEntry(), 3, 0.5, TEAM, out, own)
    expect([out.r, out.g, out.b]).toEqual([0.5, 0, 0.5])
    // A tinting generator multiplies the slot color by the property's own.
    termColor({ ...hitEntry(), tintInsteadOfReplace: true }, 3, 2, TEAM, out, own)
    expect([out.r, out.g, out.b]).toEqual([1, 0, 0.5])
    // Slot 0: white times the own color.
    termColor(hitEntry(), 0, 2, TEAM, out, own)
    expect([out.r, out.g, out.b]).toEqual([1, 2, 0.5])
    expect(termColor(hitEntry(), 3, 0, TEAM, out).getHex()).toBe(0)
    // The evaluated desaturation, when given, wins over the property's constant.
    termColor(hitEntry(), 3, 1, TEAM, out, own, 1)
    const grey = +(0.2125 + 0.0721).toFixed(4)
    expect([out.r, out.g, out.b].map((v) => +v.toFixed(4))).toEqual([grey, grey, grey])
  })

  it('shieldExposure: lerp(1, alt, amount) over the view exposure, 1 with the view standing in', () => {
    expect(shieldExposure(1, 1.7)).toBeCloseTo(1, 9)
    expect(shieldExposure(0, 2)).toBeCloseTo(0.5, 9)
    expect(shieldExposure(1, 2, 4)).toBeCloseTo(2, 9)
    expect(shieldExposure(Number.NaN, 0)).toBe(1)
  })
})

describe('the shell draws the game impact generator around each hit', () => {
  it('a fresh hit lights a patch of the decoded radius where its ray meets the front of the body', () => {
    const shell = makeShell(spartan())
    showShell(shell, fx({ impacts: [impact(0)] }))
    const u = shell.material.uniforms
    expect(shell.meshes.every((m) => m.visible)).toBe(true)
    expect(u.uGen.value).toBe(1)
    expect(u.uImpactCount.value).toBe(1)
    const p = (u.uImpacts.value as THREE.Vector4[])[0]
    // The box's front face (z = 0.5), at the ray (x = y = 0), radius 0.1 u at the impact.
    expect([p.x, p.y, p.z]).toEqual([0, 0, 0.5])
    expect(p.w).toBeCloseTo(0.1, 6)
    expect((u.uImpactGlow.value as number[])[0]).toBeCloseTo(90, 6)
    expect(u.uExtrude.value).toBe(0.005)
    // The hit color is the slot's (its strength is per hit); the edge and plasma colors are constants of 0.
    expect((u.uHitCol.value as THREE.Color).equals(TEAM)).toBe(true)
    expect((u.uEdgeCol.value as THREE.Color).getHex()).toBe(0)
    expect((u.uCenterCol.value as THREE.Color).getHex()).toBe(0)
    expect((u.uPlasmaShape.value as THREE.Vector4).toArray()).toEqual([2, 0.1, 1, 0])
  })

  it('hits decay along the decoded curves, overlap, and are gone at 1 s', () => {
    const shell = makeShell(spartan())
    showShell(shell, fx({ impacts: [impact(0.1), impact(0.5, new THREE.Vector3(5, 0, 0))] }))
    const u = shell.material.uniforms
    expect(u.uImpactCount.value).toBe(2)
    const glow = u.uImpactGlow.value as number[]
    expect(glow[0]).toBeCloseTo(evalCurve(HIT_INTENSITY, 0.1), 6)
    expect(glow[1]).toBeCloseTo(evalCurve(HIT_INTENSITY, 0.5), 6)
    // The ray from +X along -Z misses the box: the samples nearest it, the nearest one first.
    expect((u.uImpacts.value as THREE.Vector4[])[1].w).toBeCloseTo(evalCurve(HIT_RADIUS, 0.5), 6)
    showShell(shell, fx({ impacts: [impact(1)] }))
    expect(shell.meshes.every((m) => !m.visible)).toBe(true)
  })

  it('a shield hit with no placed impact, or an unread curve, draws nothing (no whole-body flood)', () => {
    const shell = makeShell(spartan())
    showShell(shell, fx({ shield: { ...NO_SHIELD_FX, hit: 0.6, broke: 1, breakAge: 0 } }))
    expect(shell.meshes.every((m) => !m.visible)).toBe(true)
    const unread = { ...look(), gen: { ...hitEntry(), hitRadius: { input: 'impactTime' } } }
    showShell(shell, fx({ shieldHit: unread, impacts: [impact(0)] }))
    expect(shell.meshes.every((m) => !m.visible)).toBe(true)
    showShell(shell, fx({ shieldHit: null, impacts: [impact(0)] }))
    expect(shell.meshes.every((m) => !m.visible)).toBe(true)
  })

  it('litImpacts keeps the hits the curves still draw', () => {
    // The intensity curve reaches 0 (saturated) near 0.62 s.
    expect(evalCurve(HIT_INTENSITY, 0.6)).toBeGreaterThan(0)
    expect(evalCurve(HIT_INTENSITY, 0.65)).toBe(0)
    expect(litImpacts(hitEntry(), [impact(0), impact(0.5), impact(0.7), impact(1.2)])).toBe(2)
  })

  it('frontPoint takes the body point nearest the shooter along the ray', () => {
    const world = new Float32Array([0, 0, -0.5, 0, 0, 0.5, 0.01, 0, 0.45, 2, 0, 0])
    const out = new THREE.Vector3()
    expect(frontPoint(world, 4, new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1), out)).toBe(true)
    expect(out.toArray()).toEqual([0, 0, 0.5])
    expect(frontPoint(world, 4, new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, 1), out)).toBe(false)
  })

  it('carries the generator exposure amount to the draw', () => {
    const shell = makeShell(spartan())
    showShell(shell, fx({ shieldHit: { ...look(), gen: { ...hitEntry(), exposureAmount: 0 } }, impacts: [impact(0)] }))
    shell.material.onBeforeRender({ toneMappingExposure: 2 } as THREE.WebGLRenderer, null!, null!, null!, null!, null!)
    expect(shell.material.uniforms.uExposure.value).toBeCloseTo(0.5, 9)
  })

  it('the overshield alone draws neither the generator nor its extrusion', () => {
    const shell = makeShell(spartan())
    showShell(shell, fx({ equip: { camo: 0, overshield: 1, overshieldAge: -1 } }))
    expect(shell.material.uniforms.uGen.value).toBe(0)
    expect(shell.material.uniforms.uExtrude.value).toBe(0)
  })

  it('while the pickup\'s own decoded overshield event plays, the invented continuous shimmer stands aside (no double stack)', () => {
    const shell = makeShell(spartan())
    const overshieldLook: ShieldEventLook = { ...look(), name: 'overshield', hitBlob: new THREE.Texture(), delay: 0, duration: 1, marker: '' }
    showShell(shell, fx({ equip: { camo: 0, overshield: 1, overshieldAge: 0.6 }, shieldEvents: [{ look: overshieldLook, age: 0.6 }] }))
    expect(shell.material.uniforms.uOvershield.value).toBe(0)
    // Past the event's duration, the continuous shimmer is the only look left and resumes.
    showShell(shell, fx({ equip: { camo: 0, overshield: 1, overshieldAge: -1 }, shieldEvents: [] }))
    expect(shell.material.uniforms.uOvershield.value).toBe(1)
    // An unrelated live event (break) does not suppress the overshield shimmer.
    const breakLook: ShieldEventLook = { ...look(), name: 'break', hitBlob: new THREE.Texture(), delay: 0, duration: 0.75, marker: 'fx_root' }
    showShell(shell, fx({ equip: { camo: 0, overshield: 1, overshieldAge: -1 }, shieldEvents: [{ look: breakLook, age: 0.1 }] }))
    expect(shell.material.uniforms.uOvershield.value).toBe(1)
  })

  it('the shell is not drawn when its uniforms output nothing', () => {
    const shell = makeShell(spartan())
    // The overshield lit while its own event plays: the shimmer stands aside (uOvershield 0), no
    // camo, no hits — the shell would draw black; it is hidden instead of drawn.
    const overshieldLook: ShieldEventLook = { ...look(), name: 'overshield', hitBlob: new THREE.Texture(), delay: 0, duration: 1, marker: '' }
    showShell(shell, fx({ equip: { camo: 0, overshield: 1, overshieldAge: 0.6 }, shieldEvents: [{ look: overshieldLook, age: 0.6 }] }))
    expect(shell.material.uniforms.uOvershield.value).toBe(0)
    expect(shell.meshes.every((m) => !m.visible)).toBe(true)
    // A hit the curves still light whose ray meets no front of the body: uGen stays 0, nothing to draw.
    const away = { origin: new THREE.Vector3(0, 0, 5), dir: new THREE.Vector3(0, 0, 1), age: 0 }
    showShell(shell, fx({ impacts: [away] }))
    expect(shell.material.uniforms.uGen.value).toBe(0)
    expect(shell.meshes.every((m) => !m.visible)).toBe(true)
    // Past the event, the continuous shimmer lights the shell again.
    showShell(shell, fx({ equip: { camo: 0, overshield: 1, overshieldAge: -1 }, shieldEvents: [] }))
    expect(shell.meshes.every((m) => m.visible)).toBe(true)
  })
})
describe('colorAt', () => {
  it('colorAt reads a constant entry and blends a function along the table', () => {
    const table = [[0, 0, 0], [1, 0.5, 0], [1, 1, 1]]
    const out = new THREE.Color()
    expect(colorAt({ constant: 0, from: 1, to: 1 }, table, 0, out).toArray()).toEqual([1, 0.5, 0])
    const fn: GeneratorColor = { input: 'systemAge', from: 0, to: 2, curve: { rangeMin: 0, rangeMax: 1, saturate: true, segments: [{ kind: 'identity', domainMax: FLT_MAX, c: [0, 0, 0, 0] }] } }
    // s = 0.75: n = 1.99998, i = 1, f = n s - 1 ~ 0.5, halfway from entry 1 to entry 2.
    const c = colorAt(fn, table, 0.75, out)
    expect(c.r).toBeCloseTo(1, 4)
    expect(c.g).toBeCloseTo(0.75, 3)
    expect(c.b).toBeCloseTo(0.5, 3)
  })
})

describe('shield events (infinite-library c8fdc47, the trigger table)', () => {
  const entry = () => ({
    shield_events: {
      stunTime: 4, stunDuration: 5, rechargeTime: 2,
      events: {
        break: { effect: '85659616', marker: 'fx_root', generators: [hitEntry()], delay: [0, 0], duration: [0.75, 0.75] },
        depleted: { effect: '5f5e948b', marker: 'fx_root', generators: [], delay: [0, 0], duration: [0, 0] },
      },
    },
  })

  it('reads the section times and each event, and refuses a malformed one', () => {
    const e = parseShieldEvents(entry())
    expect(e?.rechargeTime).toBe(2)
    expect(e?.events.break.marker).toBe('fx_root')
    expect(e?.events.break.generators).toHaveLength(1)
    expect(e?.events.depleted.generators).toHaveLength(0)
    const bad = entry()
    ;(bad.shield_events.events.break as { duration: unknown }).duration = [0.75]
    expect(parseShieldEvents(bad)).toBeNull()
    expect(parseShieldEvents({})).toBeNull()
  })

  function eventLook(): ShieldEventLook {
    return { ...look(), name: 'break', hitBlob: new THREE.Texture(), delay: 0, duration: 0.75, marker: 'fx_root' }
  }

  it('plays from its delay for its duration, its properties on the engine inputs', () => {
    const l = eventLook()
    expect(eventLive({ look: l, age: 0 })).toBe(true)
    expect(eventLive({ look: l, age: 0.74 })).toBe(true)
    expect(eventLive({ look: l, age: 0.75 })).toBe(false)
    expect(eventLive({ look: { ...l, delay: 0.2 }, age: 0.1 })).toBe(false)
    const inputs = eventInputs(l.gen, 'break', 0.3, 12, l.duration)
    // The age over the event's 0.75 s.
    expect(inputOf({ input: 'systemAge' }, inputs)).toBeCloseTo(0.4)
    expect(inputOf({ input: 'shieldVitality' }, inputs)).toBe(0)
    expect(inputOf({ input: 'effectScaleB' }, inputs)).toBe(1)
    expect(inputOf({ input: 'damage' }, inputs)).toBe(0)
  })

  it('draws on the body\'s own meshes, centered on fx_root, hidden past its time', () => {
    const shell = makeEventShell(spartan())
    expect(shell.meshes.length).toBeGreaterThan(0)
    showEventShell(shell, { look: eventLook(), age: 0.1 }, TEAM, 0)
    expect(shell.meshes.every((m) => m.visible)).toBe(true)
    const at = shell.material.uniforms.uHitPos.value as THREE.Vector3
    expect(at.distanceTo(shell.center.clone().applyMatrix4(shell.root.matrixWorld))).toBeLessThan(1e-6)
    showEventShell(shell, { look: eventLook(), age: 1 }, TEAM, 0)
    expect(shell.meshes.some((m) => m.visible)).toBe(false)
    showEventShell(shell, null, TEAM, 0)
    expect(shell.meshes.some((m) => m.visible)).toBe(false)
  })

  it('centers an fx_root event on the posed b_pelvis bone when the copy has one', () => {
    const root = spartan()
    const pelvis = new THREE.Bone()
    pelvis.name = 'b_pelvis'
    pelvis.position.set(0.1, 0.33, -0.2)
    root.add(pelvis)
    root.position.set(5, 0, 2)
    const shell = makeEventShell(root)
    expect(shell.pelvis).toBe(pelvis)
    showEventShell(shell, { look: { ...eventLook(), marker: 'fx_root' }, age: 0.1 }, TEAM, 0)
    const at = shell.material.uniforms.uHitPos.value as THREE.Vector3
    expect(at.distanceTo(new THREE.Vector3(5.1, 0.33, 1.8))).toBeLessThan(1e-6)
    // The pose moves the hit with it.
    pelvis.position.y = 0.2
    showEventShell(shell, { look: { ...eventLook(), marker: 'fx_root' }, age: 0.1 }, TEAM, 0)
    expect(at.y).toBeCloseTo(0.2, 9)
  })

  it('the overshield holds for its whole episode, looping its 1 s part', () => {
    const over = { delay: 0, duration: 1 }
    expect(overshieldLoopAge(over, -1)).toBe(-1)
    expect(overshieldLoopAge(over, 0.4)).toBeCloseTo(0.4)
    expect(overshieldLoopAge(over, 7.25)).toBeCloseTo(0.25)
    expect(eventLive({ look: { ...eventLook(), name: 'overshield', duration: 1 }, age: overshieldLoopAge(over, 12.5) })).toBe(true)
    expect(overshieldLoopAge(null, 3)).toBe(3)
  })

  it('a break under a running camo activation draws both, each on its own pass', () => {
    const shell = makeShell(spartan())
    const camo: ShieldEventLook = { ...eventLook(), name: 'camo', delay: 1.1, duration: 1.5, marker: '' }
    const passOf = (name: string) => shell.event.passes[BODY_EVENTS.indexOf(name as (typeof BODY_EVENTS)[number])]
    showShell(shell, fx({ shieldEvents: [{ look: camo, age: 1.3 }, { look: eventLook(), age: 0.1 }] }))
    expect(passOf('camo').meshes.every((m) => m.visible)).toBe(true)
    expect(passOf('break').meshes.every((m) => m.visible)).toBe(true)
    expect(passOf('recharge').meshes.some((m) => m.visible)).toBe(false)
    // The break ends: the camo pass keeps drawing.
    showShell(shell, fx({ shieldEvents: [{ look: camo, age: 1.3 }] }))
    expect(passOf('camo').meshes.every((m) => m.visible)).toBe(true)
    expect(passOf('break').meshes.some((m) => m.visible)).toBe(false)
  })

  it('draws both sides where the tag says so, fixed when the pass is made, in one pass', () => {
    const shells = makeEventShells(spartan())
    const sideOf = (name: (typeof BODY_EVENTS)[number]) => shells.passes[BODY_EVENTS.indexOf(name)].material.side
    expect(['break', 'recharge', 'camo', 'overshield'].map((n) => sideOf(n as (typeof BODY_EVENTS)[number])))
      .toEqual([THREE.DoubleSide, THREE.DoubleSide, THREE.DoubleSide, THREE.FrontSide])
    expect(shells.passes[BODY_EVENTS.indexOf('break')].material.forceSinglePass).toBe(true)
  })

  it('holds the ripple noise still: the scroll is a fixed offset, not a speed', () => {
    const shell = makeEventShell(spartan())
    const look: ShieldEventLook = { ...eventLook(), gen: { ...eventLook().gen, oscillationScrollSpeed: 0.1 } }
    for (const gameTime of [0, 75.5]) {
      showEventShell(shell, { look, age: 0.1 }, TEAM, gameTime)
      expect(shell.material.uniforms.uOscScroll.value).toBeCloseTo(0.1)
    }
  })

  it('the pass is not drawn when every color term is zero', () => {
    const shell = makeEventShell(spartan())
    // The hit's intensity carries the event (its curve at the event's impact time): drawn.
    showEventShell(shell, { look: eventLook(), age: 0.1 }, TEAM, 0)
    expect(shell.meshes.every((m) => m.visible)).toBe(true)
    // A generator whose every intensity is 0: the pass outputs black; hidden, not drawn.
    const dark: ShieldEventLook = { ...eventLook(), gen: { ...hitEntry(), hitIntensity: { constant: 0 } } }
    showEventShell(shell, { look: dark, age: 0.1 }, TEAM, 0)
    expect(shell.meshes.every((m) => !m.visible)).toBe(true)
  })
  it('draws after a cloaking body\'s camo overlay, which would cover it', () => {
    const shell = makeEventShell(spartan())
    expect(shell.meshes.length).toBeGreaterThan(0)
    expect(shell.meshes.every((m) => m.renderOrder > CAMO_OVERLAY_ORDER)).toBe(true)
  })

  it('plays the camo activate event from a powerup_camo ability use, lit inside its window', () => {
    // b89a996c's shape: the carried object's label family is powerup_camo (the ledger's abilityUse type).
    const doc = { carriedEquipment: [{ slot: 3, r: 8, uses: [2524] }], abilityLabels: { '8': { family: 'powerup_camo' } } }
    const uses = camoUsesBySlot(doc as unknown as Parameters<typeof camoUsesBySlot>[0])
    expect(uses.get(3)).toEqual([2524])
    const fps = 30
    const camo: ShieldEventLook = { ...eventLook(), name: 'camo', delay: 1.1, duration: 1.5, marker: '' }
    const shell = makeEventShell(spartan())
    const ageAt = (frame: number) => (frame - uses.get(3)![0]) / fps
    // 1.2 s after the use: 0.1 s into effe b6c254ee event 3.
    showEventShell(shell, { look: camo, age: ageAt(2524 + 36), slot: 3 }, TEAM, 0)
    expect(shell.meshes.every((m) => m.visible)).toBe(true)
    const row = (window as { __it3dCamoShield?: CamoShieldRow[] }).__it3dCamoShield?.find((r) => r.slot === 3)
    expect(row?.visible).toBe(true)
    expect(Math.max(row!.edge, row!.flat, row!.center, row!.plasmaEdge, row!.hit)).toBeGreaterThan(0)
    // Before its 1.1 s delay: not drawn, and off the readout.
    showEventShell(shell, { look: camo, age: ageAt(2524 + 15), slot: 3 }, TEAM, 0)
    expect(shell.meshes.some((m) => m.visible)).toBe(false)
    expect((window as { __it3dCamoShield?: CamoShieldRow[] }).__it3dCamoShield?.some((r) => r.slot === 3)).toBe(false)
  })
})
describe('the health pass (efge 89f05d91 on the biped health attachment)', () => {
  /** The edge intensity's curve of A (250 -> 0 by the cubic), times A (combine 2). */
  const EDGE: GeneratorCurve = { rangeMin: 250, rangeMax: 0, saturate: true, segments: [{ kind: 'cubic', domainMax: FLT_MAX, c: [2.1304345, -5.260869, 4.1304345, 0] }] }
  /** The edge color's curve of B: 0 up to 0.705, then up to 1 at 1. */
  const EDGE_COLOR: GeneratorCurve = { rangeMin: 0, rangeMax: 1, saturate: true, segments: [{ kind: 'linear', domainMax: 0.705, c: [0, 0, 0, 0] }, { kind: 'linear', domainMax: FLT_MAX, c: [3.3898304, -2.3898304, 0, 0] }] }
  const healthLook = () => {
    const gen: ShieldGenerator = {
      ...hitEntry(), generator: '89f05d91', tintInsteadOfReplace: true, edgeColorMode: 3, hitColorMode: 0,
      edgeGlowIntensity: { input: 'effectScaleA', curve: EDGE, combine: 2, combineInput: 'effectScaleA' },
      hitIntensity: { constant: 0 }, hitRadius: { constant: 0 },
      edgeGlowColor: { input: 'effectScaleB', curve: EDGE_COLOR, from: 0, to: 1 },
      colors: [[0, 0, 0], [0.7379107, 0.7379107, 0.7379107]],
    }
    return { gen, noise1: new THREE.Texture(), noise2: new THREE.Texture(), hitBlob: new THREE.Texture(), scaleA: 'a', scaleB: 'b', functions: [] }
  }

  it('is hidden at a scale A of 0 and drawn above it', () => {
    const shell = makeHealthShell(spartan())
    expect(shell.meshes.length).toBe(1)
    expect(shell.meshes[0].visible).toBe(false)
    showHealthShell(shell, { look: healthLook(), a: 0, b: 1 }, TEAM, 0)
    expect(shell.meshes[0].visible).toBe(false)
    showHealthShell(shell, { look: healthLook(), a: 0.1, b: 1 }, TEAM, 0)
    expect(shell.meshes[0].visible).toBe(true)
  })

  it('the edge: its curve of A times A, in the team color tinted by its color at B', () => {
    const shell = makeHealthShell(spartan())
    showHealthShell(shell, { look: healthLook(), a: 0.1, b: 1 }, TEAM, 0)
    const edge = shell.material.uniforms.uEdgeCol.value as THREE.Color
    const want = evalCurve(EDGE, 0.1) * 0.1 * 0.7379107
    expect(edge.r).toBeCloseTo(want, 3)
    expect(edge.g).toBe(0)
    // Camo (B = 0): the colors are black.
    showHealthShell(shell, { look: healthLook(), a: 0.1, b: 0 }, TEAM, 0)
    expect(edge.r).toBe(0)
  })

  it('the pass is not drawn when its colors are all black (camo at B = 0)', () => {
    const shell = makeHealthShell(spartan())
    showHealthShell(shell, { look: healthLook(), a: 0.1, b: 0 }, TEAM, 0)
    expect((shell.material.uniforms.uEdgeCol.value as THREE.Color).r).toBe(0)
    expect(shell.meshes[0].visible).toBe(false)
    showHealthShell(shell, { look: healthLook(), a: 0.1, b: 1 }, TEAM, 0)
    expect(shell.meshes[0].visible).toBe(true)
  })

  it('parseShieldEvents reads the health entry, null without one', () => {
    const doc: { shield_events: Record<string, unknown> } = { shield_events: { stunTime: 4, stunDuration: 5, rechargeTime: 2, events: {} } }
    expect(parseShieldEvents(doc)?.health).toBeNull()
    doc.shield_events.health = { effect: 'e38f201a', marker: 'c510bc96', scaleA: '#4cdfc14a', scaleB: 'fx_camo', functions: [{ import: 'shield_effects_vitality', default: 1, export: '#4cdfc14a' }], generators: [healthLook().gen] }
    const h = parseShieldEvents(doc)?.health
    expect(h?.effect).toBe('e38f201a')
    expect(h?.generators[0].edgeGlowIntensity.combine).toBe(2)
  })
})

describe('generatorBlend: the game\'s per-rank table (particleBlendOf), not a hand-picked pair of ranks', () => {
  const material = () => new THREE.ShaderMaterial()

  it('rank 1 (additive, 63 of the census\'s shield generators): One / One, Add -- unchanged from before this table', () => {
    const m = material()
    generatorBlend(m, { ...hitEntry(), alphaBlendMode: 1 })
    expect(m.blending).toBe(THREE.CustomBlending)
    expect(m.blendEquation).toBe(THREE.AddEquation)
    expect(m.blendSrc).toBe(THREE.OneFactor)
    expect(m.blendDst).toBe(THREE.OneFactor)
  })

  it('rank 4 (the one census armor shield shell): DestColor / SrcColor, Add -- the real change (used to fall through to additive)', () => {
    const m = material()
    generatorBlend(m, { ...hitEntry(), alphaBlendMode: 4 })
    expect(m.blending).toBe(THREE.CustomBlending)
    expect(m.blendEquation).toBe(THREE.AddEquation)
    expect(m.blendSrc).toBe(THREE.DstColorFactor)
    expect(m.blendDst).toBe(THREE.SrcColorFactor)
  })

  it('rank 9 (add_src_times_srcalpha): SrcAlpha / One, same factors as before', () => {
    const m = material()
    generatorBlend(m, { ...hitEntry(), alphaBlendMode: 9 })
    expect(m.blendSrc).toBe(THREE.SrcAlphaFactor)
    expect(m.blendDst).toBe(THREE.OneFactor)
  })

  it('additive=true with no alphaBlendMode reads as rank 1, same as before', () => {
    const m = material()
    generatorBlend(m, { ...hitEntry(), alphaBlendMode: undefined, additive: true })
    expect(m.blendSrc).toBe(THREE.OneFactor)
    expect(m.blendDst).toBe(THREE.OneFactor)
  })

  it('no known mode (additive=false, no alphaBlendMode) leaves the material\'s existing blend untouched', () => {
    const m = material()
    m.blending = THREE.NormalBlending
    generatorBlend(m, { ...hitEntry(), alphaBlendMode: undefined, additive: false })
    expect(m.blending).toBe(THREE.NormalBlending)
  })
})