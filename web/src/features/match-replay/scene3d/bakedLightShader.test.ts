// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { MAX_REGIONS, packAtlas, type BakedAtlas, type BakedRegion, type CvwControls, type CvwDirect } from './bakedLight'
import { BAKED_ROWS, BakedLight, bakedDiffuseTerms, compositeRegions, CVW_FIRST_PERSON, CVW_RCP_EQUAL, cvwDirectBrdf, cvwRcp,cvwDirectStrength, cvwDirectUniforms, cvwFlagsOf, cvwScalars,PROBE_GAIN,PROBE_GAIN_FORGE,PROBE_GAIN_NATIVE,GLOBAL_CUBE_MASK_EXPONENT,globalCubeMaskValue,setGlobalCubeMask,isForgeProbeBake,probeGainOf,loadBakedLight, playerCvwFlags, momentsWeight, packBakedRegions, regionEdgeWeight, setCvwFlags, setLevelReflection, hwProbeUsable, resolveHwProbe } from './bakedLightShader'
import { BAKED_PROBE_FILTER } from './mapTerms3d'
import { DIRECT_SPECULAR_STATEMENT } from './clusteredLightShader'
import { LAMP_SHADOW_DISC } from './lampShadows3d'
import { installGlowMeter, setMeterGlow } from './emitterMeter3d'
import { injectPlainRows } from './plainBatch3d'
import { setLiveProbeAtlas, type ProbeAtlas } from './probeAtlas3d'

/**
 * declaredOnce: how many times `line` survives a minimal preprocessor pass over `src` (`#ifndef` /
 * `#define` / `#endif` of plain names; every other directive's block is kept).
 */
function declaredOnce(src: string, line: string): number {
  const defined = new Set<string>()
  const live: boolean[] = []
  let n = 0
  for (const raw of src.split('\n')) {
    const l = raw.trim()
    const on = live.every(Boolean)
    const ifndef = /^#ifndef\s+(\w+)/.exec(l)
    if (ifndef) { live.push(!defined.has(ifndef[1])); continue }
    if (/^#if/.test(l)) { live.push(true); continue }
    if (/^#endif/.test(l)) { live.pop(); continue }
    const def = /^#define\s+(\w+)/.exec(l)
    if (def) { if (on) defined.add(def[1]); continue }
    if (on && l === line) n++
  }
  return n
}

const row =(data: Float32Array, r: number, i: number) => Array.from(data.slice((r * BAKED_ROWS + i) * 4, (r * BAKED_ROWS + i) * 4 + 4))

function region(priority: number, base: number): BakedRegion {
  return {
    min: new THREE.Vector3(-10, -20, -0.5),
    max: new THREE.Vector3(30, 40, 12),
    count: new THREE.Vector3(5, 6, 3),
    priority,
    blend: new THREE.Vector2(2, 0.75),
    base,
  }
}

describe('packBakedRegions', () => {
  it("places min + base, max + blend x, grid + blend y at the region's three rows", () => {
    const data = packBakedRegions([region(1, 0), region(1, 90)])
    expect(data.length).toBe(MAX_REGIONS * BAKED_ROWS * 4)
    expect(row(data, 1, 0)).toEqual([-10, -20, -0.5, 90])
    expect(row(data, 1, 1)).toEqual([30, 40, 12, 2])
    expect(row(data, 1, 2)).toEqual([5, 6, 3, 0.75])
  })

  it('fills the slots without a region with neutral values', () => {
    const data = packBakedRegions([region(1, 0)])
    for (let r = 1; r < MAX_REGIONS; r++) {
      expect(row(data, r, 0)).toEqual([0, 0, 0, 0])
      expect(row(data, r, 1)).toEqual([0, 0, 0, 1])
      expect(row(data, r, 2)).toEqual([1, 1, 1, 1])
      expect(row(data, r, 3)).toEqual([-1, 0, 0, 0])
    }
  })

  it('places the moments base, the normal bias and the priority in row 3, -1 and 0 for a region without moments', () => {
    const data = packBakedRegions([region(1, 0), { ...region(5, 90), momentsBase: 12, normalBias: 0.25 }, { ...region(9, 9), momentsBase: -1, normalBias: 0.25 }])
    expect(row(data, 0, 3)).toEqual([-1, 0, 1, 0])
    expect(row(data, 1, 3)).toEqual([12, 0.25, 5, 0])
    expect(row(data, 2, 3)).toEqual([-1, 0, 9, 0])
  })
})

describe('momentsWeight (Library indirect-scale.md Round 3, the game\'s moments test)', () => {
  it('keeps the face term when the corner is no farther than the mean distance', () => {
    expect(momentsWeight(0.8, 1, 1.5, 2.25)).toBeCloseTo(0.8, 12)
    expect(momentsWeight(1.2, 1.5, 1.5, 2.25)).toBeCloseTo(1.2, 12)
  })

  it('takes the Chebyshev bound past the mean, floored at 0.05, then 25 phi^3 under 0.2', () => {
    // mean 1, variance 0.0 (mean2 1), d 1.1: q = 0.02 / (0.02 + 0.01) = 2/3.
    const q = 0.02 / 0.03
    const phi = 1 * Math.max(0.05, 1.07526886 * Math.max(0, q ** 3 - 0.07))
    expect(phi).toBeGreaterThan(0.2)
    expect(momentsWeight(1, 1.1, 1, 1)).toBeCloseTo(phi, 12)
    // Far past the mean: q^3 - 0.07 < 0, so phi = align x 0.05 = 0.06, under 0.2: 25 x 0.06^3.
    expect(momentsWeight(1.2, 5, 1, 1)).toBeCloseTo(25 * 0.06 ** 3, 12)
  })

  it('uses the variance mean2 - mean^2 plus 0.02', () => {
    // mean 1, mean2 1.5: variance 0.5; d 2: q = 0.52 / (0.52 + 1).
    const q = 0.52 / 1.52
    const phi = 0.5 * Math.max(0.05, 1.07526886 * Math.max(0, q ** 3 - 0.07))
    expect(momentsWeight(0.5, 2, 1, 1.5)).toBeCloseTo(phi < 0.2 ? 25 * phi ** 3 : phi, 12)
  })
})

describe('regionEdgeWeight (Library indirect-scale.md Round 4, "region edge")', () => {
  // Box 0 to 10, fade width 2 on x/y and 1 on z: the weight is 0 at the widened bounds
  // (+/-(2,2,1) around the box) and 1 a full fade in.
  it('is 1 for a point inside by more than the fade, 0 on the widened bound', () => {
    expect(regionEdgeWeight([2, 2, 1], [0, 0, 0], [10, 10, 10], 2, 1, 1)).toBe(1)
    expect(regionEdgeWeight([-2, 2, 0], [0, 0, 0], [10, 10, 10], 2, 1, 1)).toBe(0)
    expect(regionEdgeWeight([12, 2, 0], [0, 0, 0], [10, 10, 10], 2, 1, 1)).toBe(0)
  })

  it('is a hard edge when the blend radius is 0', () => {
    expect(regionEdgeWeight([0.1, 0.1, 0.1], [0, 0, 0], [10, 10, 10], 0, 0, 1)).toBe(1)
    expect(regionEdgeWeight([-0.1, 0.1, 0.1], [0, 0, 0], [10, 10, 10], 0, 0, 1)).toBe(0)
  })

  it('is 0.5 per axis term halfway through the fade, times the region weight', () => {
    expect(regionEdgeWeight([0, 0, 0], [0, 0, 0], [10, 10, 10], 2, 1, 1)).toBeCloseTo(0.5 ** 3, 12)
    expect(regionEdgeWeight([0, 0, 0], [0, 0, 0], [10, 10, 10], 2, 1, 0.25)).toBeCloseTo(0.25 * 0.5 ** 3, 12)
    // Each axis fades on its own width: the z fade is 1 wide, x/y are 2.
    expect(regionEdgeWeight([0, 0, -0.5], [0, 0, 0], [10, 10, 10], 2, 1, 1)).toBeCloseTo(0.5 ** 4, 12)
    expect(regionEdgeWeight([1, 0, 0], [0, 0, 0], [10, 10, 10], 2, 1, 1)).toBeCloseTo(0.75 * 0.5 ** 2, 12)
  })
})

describe('compositeRegions (Library indirect-scale.md Round 4, the same-priority blend)', () => {
  it('averages two same-priority regions overlapping at full weight, without chaining them', () => {
    const { sum, rest } = compositeRegions([{ weights: [1, 1], values: [0.2, 0.6] }])
    expect(sum).toBeCloseTo(0.4, 12)
    expect(rest).toBe(0)
  })

  it('lets a higher-priority region at full weight hide the lower one', () => {
    const { sum } = compositeRegions([{ weights: [1], values: [0.3] }, { weights: [1], values: [0.9] }])
    expect(sum).toBeCloseTo(0.3, 12)
  })

  it('composites lower priorities with only the uncovered share', () => {
    const { sum } = compositeRegions([{ weights: [0.5], values: [0.2] }, { weights: [1], values: [0.8] }])
    expect(sum).toBeCloseTo(0.5 * 0.2 + 0.5 * 0.8, 12)
  })
})

describe('BakedLight', () => {
  it('grafts a single array of regions, packed from highest to lowest priority', () => {
    const atlas = { irradiance: new THREE.DataTexture(new Uint16Array(4), 1, 1), columns: 1, activeCount: 1, total: 1 } as BakedAtlas
    const light = new BakedLight([region(1, 0), region(5, 30)], atlas, 1)
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>' }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    const arrays = Object.entries(shader.uniforms).filter(([, u]) => u.value instanceof Float32Array)
    expect(arrays.map(([name]) => name)).toEqual(['uBaked'])
    expect(row(shader.uniforms.uBaked.value as Float32Array, 0, 0)[3]).toBe(30)
    expect(shader.uniforms.uBakedCount.value).toBe(2)
    expect(m.customProgramCacheKey()).toContain('|baked-v8')
  })

  it('declares uMeterGlow once on a glow that also carries the exposure meter chunk', () => {
    // The map grafts the baked light on every material, see-through glows included, after the
    // glow got its meter chunk (mapModel): both declared uMeterGlow, and ANGLE refused the program
    // ("'uMeterGlow' : redefinition"), so every unbatched glow drew nothing.
    const atlas = { irradiance: new THREE.DataTexture(new Uint16Array(4), 1, 1), columns: 1, activeCount: 1, total: 1 } as BakedAtlas
    const light = new BakedLight([region(1, 0)], atlas, 1)
    const glow = new THREE.MeshBasicMaterial()
    installGlowMeter(glow)
    light.apply(glow)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader }
    glow.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(declaredOnce(shader.fragmentShader, 'uniform float uMeterGlow;')).toBe(1)
  })

  it('leaves level cube radiance unscaled while correcting captured probes', () => {
    const atlas = { irradiance: new THREE.DataTexture(new Uint16Array(4), 1, 1), columns: 1, activeCount: 1, total: 1 } as BakedAtlas
    const light = new BakedLight([region(1, 0)], atlas, 1)
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    setLevelReflection(m, true)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>\n#include <lights_fragment_maps>' }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    const s = shader.fragmentShader
    expect(shader.uniforms.uLevelReflection.value).toBe(1)
    expect(s).toContain('mix(reflect, 1.0, uLevelReflection)')
    setLevelReflection(m, false)
    expect(shader.uniforms.uLevelReflection.value).toBe(0)
    const copy = m.clone()
    copy.onBeforeCompile = m.onBeforeCompile
    setLevelReflection(copy, true)
    const copyShader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>\n#include <lights_fragment_maps>' }
    copy.onBeforeCompile(copyShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(copyShader.uniforms.uLevelReflection.value).toBe(1)
    expect(shader.uniforms.uLevelReflection.value).toBe(0)
  })
})

// Live Fire's CVW Light Controls as read from its dwsg (himap TestCvwDwsgLiveFire; Library
// indirect-scale.md Round 2 table).
const LIVE_FIRE_CVW: CvwControls = { mask: 3, skyScalar: 1.5, bounceScalar: 1.5, indirectNear: 5, indirectFar: 30, indirectNearAmount: 3, indirectFarAmount: 15, bounceShaping: 0.98, teamOverride: 0 }
/** Live Fire's CVW direct half (Library indirect-scale.md section 2: intensity 1, FP 0.03, 5..30 u, 0.2..1.5). */
const LIVE_FIRE_DIRECT: CvwDirect = { direction: [0, 0, 1], color: [0.391573, 0.491021, 0.701102], intensityFirstPerson: 0.03, near: 5, far: 30, nearAmount: 0.2, farAmount: 1.5 }

describe('playerCvwFlags (the render-model team filter, Library indirect-scale.md Round 3 section 2)', () => {
  it('no override: every third-person player carries bit 0, never the first-person bit', () => {
    expect(playerCvwFlags(0, true)).toBe(1)
    expect(playerCvwFlags(0, false)).toBe(1)
    expect(playerCvwFlags(0, null)).toBe(1)
    expect(cvwScalars(LIVE_FIRE_CVW, playerCvwFlags(0, false), 17.5, 0).sky).toBeCloseTo(1 + 0.5 * 9)
  })

  it('only friends (1) clears foes, only foes (2) clears friends, either clears a player with no team', () => {
    expect(playerCvwFlags(1, true)).toBe(1)
    expect(playerCvwFlags(1, false)).toBe(0)
    expect(playerCvwFlags(2, true)).toBe(0)
    expect(playerCvwFlags(2, false)).toBe(1)
    expect(playerCvwFlags(1, null)).toBe(0)
    expect(playerCvwFlags(2, null)).toBe(0)
  })
})

describe('cvwScalars (Library indirect-scale.md Round 3, e3685f08 DXIL 6491-6536)', () => {
  it('gives a first-person part on Live Fire 2.5x sky and bounce near the camera', () => {
    const s = cvwScalars(LIVE_FIRE_CVW, CVW_FIRST_PERSON, 0.4, 0.3)
    expect(s.sky).toBeCloseTo(2.5)
    expect(s.bounce).toBeCloseTo(2.5)
  })

  it('ramps the amount from near to far over the camera distance (8.5x from 30 u)', () => {
    expect(cvwScalars(LIVE_FIRE_CVW, 1, 17.5, 0).sky).toBeCloseTo(1 + 0.5 * 9)
    expect(cvwScalars(LIVE_FIRE_CVW, 1, 60, 0).sky).toBeCloseTo(8.5)
  })

  it('shapes the bounce away on a face turned down, not the sky', () => {
    const s = cvwScalars(LIVE_FIRE_CVW, CVW_FIRST_PERSON, 1, -1)
    expect(s.bounce).toBeCloseTo(2.5 * (1 - 0.98))
    expect(s.sky).toBeCloseTo(2.5)
  })

  it("holds the FAR amount when near equals far, as the game's unguarded 1 / (far - near) does (every Forge canvas: 0 / 0)", () => {
    // fo11_blank's block (Library indirect-scale.md "Forge maps" section 1): scalars 1.5, shaping 0,
    // amounts 0 / 1, distances 0 / 0.
    const forge: CvwControls = { mask: 3, skyScalar: 1.5, bounceScalar: 1.5, indirectNear: 0, indirectFar: 0, indirectNearAmount: 0, indirectFarAmount: 1, bounceShaping: 0, teamOverride: 0 }
    expect(cvwRcp(0, 0)).toBe(CVW_RCP_EQUAL)
    for (const d of [0.05, 0.4, 12, 300]) {
      expect(cvwScalars(forge, CVW_FIRST_PERSON, d, 0)).toEqual({ sky: 1.5, bounce: 1.5 })
      expect(cvwScalars(forge, 1, d, 0.5)).toEqual({ sky: 1.5, bounce: 1.5 })
    }
    // A normal span is unchanged.
    expect(cvwRcp(5, 30)).toBeCloseTo(1 / 25)
    expect(cvwScalars(LIVE_FIRE_CVW, 1, 17.5, 0).sky).toBeCloseTo(1 + 0.5 * 9)
    // The direct ramp divides the same way (0x1408e4dad).
    expect(cvwDirectUniforms({ ...LIVE_FIRE_DIRECT, near: 0, far: 0 }).ramp.w).toBe(CVW_RCP_EQUAL)
    expect(cvwDirectStrength({ ...LIVE_FIRE_CVW, direct: { ...LIVE_FIRE_DIRECT, near: 0, far: 0 } }, 1, 3)).toBeCloseTo(1.5)
  })

  it('gives 1 for a material without bits, a zero mask, or a first-person part when the mask lacks bit 1', () => {
    expect(cvwScalars(LIVE_FIRE_CVW, 0, 1, 0)).toEqual({ sky: 1, bounce: 1 })
    expect(cvwScalars({ ...LIVE_FIRE_CVW, mask: 0 }, CVW_FIRST_PERSON, 1, 0)).toEqual({ sky: 1, bounce: 1 })
    expect(cvwScalars({ ...LIVE_FIRE_CVW, mask: 1 }, CVW_FIRST_PERSON, 1, 0)).toEqual({ sky: 1, bounce: 1 })
    expect(cvwScalars({ ...LIVE_FIRE_CVW, mask: 1 }, 1, 1, 0).sky).toBeCloseTo(2.5)
    expect(cvwScalars(null, CVW_FIRST_PERSON, 1, 0)).toEqual({ sky: 1, bounce: 1 })
  })
})

describe('the CVW direct light (Library indirect-scale.md "CVW direct light", 9f9792d4:2466-2665)', () => {
  const lf: CvwControls = { ...LIVE_FIRE_CVW, direct: LIVE_FIRE_DIRECT }

  it('gives a first-person part its own intensity flat, with no distance ramp', () => {
    expect(cvwDirectStrength(lf, CVW_FIRST_PERSON, 0.4)).toBe(0.03)
    expect(cvwDirectStrength(lf, CVW_FIRST_PERSON, 60)).toBe(0.03)
  })

  it('ramps a third-person part from the near to the far amount over 5..30 u', () => {
    expect(cvwDirectStrength(lf, 1, 2)).toBeCloseTo(0.2)
    expect(cvwDirectStrength(lf, 1, 17.5)).toBeCloseTo(0.85)
    expect(cvwDirectStrength(lf, 1, 60)).toBeCloseTo(1.5)
  })

  it('gives 0 where the indirect half would fail the mask, and without the direct half', () => {
    expect(cvwDirectStrength(lf, 0, 10)).toBe(0)
    expect(cvwDirectStrength({ ...lf, mask: 1 }, CVW_FIRST_PERSON, 10)).toBe(0)
    expect(cvwDirectStrength({ ...lf, mask: 0 }, 1, 10)).toBe(0)
    expect(cvwDirectStrength(LIVE_FIRE_CVW, 1, 10)).toBe(0)
    expect(cvwDirectStrength(null, 1, 10)).toBe(0)
  })

  it('turns the direction from Halo axes into the three frame, as supplied (not normalized)', () => {
    expect(cvwDirectUniforms(LIVE_FIRE_DIRECT).dir.toArray()).toEqual([0, 1, -0, 0.03])
    expect(cvwDirectUniforms({ ...LIVE_FIRE_DIRECT, direction: [1, 2, 3] }).dir.toArray()).toEqual([1, 3, -2, 0.03])
    expect(cvwDirectUniforms(null).color.toArray()).toEqual([0, 0, 0])
  })

  it('lights a face toward the light with diffuse c (1 - r/3)(1 - F.a) albedo (1 - metal) and specular c F / r^4', () => {
    const r = 0.5
    const f0 = 0.04
    const out = cvwDirectBrdf({ c: 0.7, nl: 1, nv: 1, nh: 1, lh: 1, r, f0, f0a: f0, metal: 0, albedo: 0.6, q: 1 })
    // The remap: min(f0, 1 - r) = f0 here, so the base is f0, and lh = 1 leaves no Fresnel rise.
    expect(out.diffuse).toBeCloseTo(0.7 * (1 - r / 3) * (1 - f0) * 0.6)
    expect(out.specular).toBeCloseTo(0.7 * f0 / r ** 4)
  })

  it('adds nothing to a face turned away, and the material occlusion darkens both terms', () => {
    const base = { c: 1, nv: 1, nh: 0.5, lh: 0.7, r: 0.4, f0: 0.04, f0a: 0.04, metal: 0, albedo: 0.5 }
    const away = cvwDirectBrdf({ ...base, nl: 0, q: 1 })
    expect(away.diffuse).toBe(0)
    expect(away.specular).toBe(0)
    const lit = cvwDirectBrdf({ ...base, nl: 0.8, q: 1 })
    const occluded = cvwDirectBrdf({ ...base, nl: 0.8, q: 0.5 })
    expect(occluded.diffuse).toBeLessThan(lit.diffuse)
    expect(occluded.specular / lit.specular).toBeCloseTo(occluded.diffuse / lit.diffuse)
  })
})

describe('the CVW graft', () => {
  const sky = { colors: Array.from({ length: 5 }, () => new THREE.Vector3(1, 1, 1)), tint: new THREE.Vector3(1, 1, 1), staticTint: new THREE.Vector3(1, 1, 1), cvw: LIVE_FIRE_CVW }
  const compile = (m: THREE.Material) => {
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>' }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    return shader
  }

  it("multiplies the sky term and the probe bounce by the part's CVW scalars, one program for every material", () => {
    const light = new BakedLight([region(1, 0)], packAtlas([]), 1, [], sky)
    const map = new THREE.MeshStandardMaterial()
    const rig = new THREE.MeshStandardMaterial()
    light.apply(map)
    light.apply(rig)
    setCvwFlags(rig, CVW_FIRST_PERSON)
    const a = compile(map)
    const b = compile(rig)
    expect(a.fragmentShader).toBe(b.fragmentShader)
    expect(map.customProgramCacheKey()).toBe(rig.customProgramCacheKey())
    expect(a.uniforms.uCvwFlags.value).toBe(0)
    expect(b.uniforms.uCvwFlags.value).toBe(CVW_FIRST_PERSON)
    expect(cvwFlagsOf(rig)).toBe(CVW_FIRST_PERSON)
    expect((b.uniforms.uCvwIndirect.value as THREE.Vector4).toArray()).toEqual([1.5, 1.5, 5, 1 / 25])
    expect((b.uniforms.uCvwAmount.value as THREE.Vector4).toArray()).toEqual([3, 15, 0.98, 3])
    expect(b.fragmentShader).toContain('float camDistance = length(cameraPosition - pThree);')
    expect(b.fragmentShader).toContain('vec2 cvw = bakedCvw(camDistance, n.z);')
    expect(b.fragmentShader).toContain('extra = (bounce * (uProbeGain * cvw.y - 1.0) + sky * (cvw.x - 1.0)) * uBakedIntensity;')
    expect(b.fragmentShader).toContain('return (bounce + sky) * uBakedIntensity;')
    light.dispose()
  })

  it('gives every material the probe factor k = 2 on the bounce, never on the sky term (indirect-scale.md Round 4)', () => {
    expect(PROBE_GAIN).toBe(2)
    const light = new BakedLight([region(1, 0)], packAtlas([]), Math.PI, [], sky)
    const map = new THREE.MeshStandardMaterial()
    light.apply(map)
    expect(compile(map).uniforms.uProbeGain.value).toBe(PROBE_GAIN)
    // The haze's scale still reads the unit only (its air probes are not the surface probes).
    expect(light.intensity).toBe(Math.PI)
    light.dispose()
  })

  it('draws a Forge map\'s own probe bake at factor 1 and a native bake at 2, the same program (indirect-scale.md "Forge maps" 5)', () => {
    expect(PROBE_GAIN_NATIVE).toBe(2)
    expect(PROBE_GAIN_FORGE).toBe(1)
    expect(isForgeProbeBake({ forgeProbes: true })).toBe(true)
    expect(isForgeProbeBake({ buildFormat: 129 })).toBe(false)
    expect(isForgeProbeBake(undefined)).toBe(false)
    expect(probeGainOf(true)).toBe(PROBE_GAIN_FORGE)
    expect(probeGainOf(false)).toBe(PROBE_GAIN_NATIVE)
    const native = new BakedLight([region(1, 0)], packAtlas([]), 1, [], sky, false)
    const forge = new BakedLight([region(1, 0)], packAtlas([]), 1, [], sky, true)
    const a = new THREE.MeshStandardMaterial()
    const b = new THREE.MeshStandardMaterial()
    native.apply(a)
    forge.apply(b)
    const sa = compile(a)
    const sb = compile(b)
    expect(sa.uniforms.uProbeGain.value).toBe(2)
    expect(sb.uniforms.uProbeGain.value).toBe(1)
    expect(sa.fragmentShader).toBe(sb.fragmentShader)
    expect(a.customProgramCacheKey()).toBe(b.customProgramCacheKey())
    native.dispose()
    forge.dispose()
  })

  it('masks the global cube reflection by sky visibility squared through one shared uniform (forge-reflections.md)', () => {
    const light = new BakedLight([region(1, 0)], packAtlas([]), 1, [], sky)
    const a = new THREE.MeshStandardMaterial()
    const b = new THREE.MeshStandardMaterial()
    light.apply(a)
    light.apply(b)
    const shader = (m: THREE.Material) => {
      const s = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>\n#include <lights_fragment_maps>' }
      m.onBeforeCompile(s as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
      return s
    }
    const sa = shader(a)
    const sb = shader(b)
    expect(sa.uniforms.uGlobalCubeMask).toBe(sb.uniforms.uGlobalCubeMask)
    expect(sa.fragmentShader).toContain('float globalCubeMask = mix(1.0, pow(max(bakedSkyVis, 0.0), uGlobalCubeMask.y), uGlobalCubeMask.x);')
    // The mask follows the level-reflection correction, so the global cube is masked, never dimmed.
    expect(sa.fragmentShader.indexOf('radiance *= globalCubeMask;')).toBeGreaterThan(sa.fragmentShader.indexOf('clearcoatRadiance *= mix(reflect, 1.0, uLevelReflection);'))
    expect(GLOBAL_CUBE_MASK_EXPONENT).toBe(2)
    setGlobalCubeMask(true)
    expect(globalCubeMaskValue()).toEqual({ on: 1, exponent: 2 })
    expect((sa.uniforms.uGlobalCubeMask.value as THREE.Vector2).x).toBe(1)
    setGlobalCubeMask(false)
    expect(globalCubeMaskValue().on).toBe(0)
    light.dispose()
  })

  it('lets the diagnostic hooks rewrite the shared probe gain and cube mask, reset by the next map', () => {
    const w = window as unknown as { __it3dProbeGain: { native: number; forge: number; current: string | null }; __it3dCubeMask: { on: boolean; exponent: number; active: boolean } }
    const light = new BakedLight([region(1, 0)], packAtlas([]), 1, [], sky, true)
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    const s = compile(m)
    expect(w.__it3dProbeGain).toEqual({ native: 2, forge: 1, current: 'forge' })
    ;(window as unknown as { __it3dProbeGain: unknown }).__it3dProbeGain = { forge: 0.5 }
    expect(s.uniforms.uProbeGain.value).toBe(0.5)
    ;(window as unknown as { __it3dProbeGain: unknown }).__it3dProbeGain = { native: 3 }
    expect(s.uniforms.uProbeGain.value).toBe(0.5)
    setGlobalCubeMask(true)
    ;(window as unknown as { __it3dCubeMask: unknown }).__it3dCubeMask = { exponent: 1 }
    expect(globalCubeMaskValue()).toEqual({ on: 1, exponent: 1 })
    ;(window as unknown as { __it3dCubeMask: unknown }).__it3dCubeMask = { on: false }
    expect(globalCubeMaskValue().on).toBe(0)
    expect(w.__it3dCubeMask).toEqual({ on: false, exponent: 1, active: true })
    // The next map starts from the data's values.
    setGlobalCubeMask(false)
    expect(w.__it3dCubeMask).toEqual({ on: true, exponent: 2, active: false })
    const next = new BakedLight([region(1, 0)], packAtlas([]), 1, [], sky, false)
    expect(w.__it3dProbeGain).toEqual({ native: 2, forge: 1, current: 'native' })
    light.dispose()
    next.dispose()
    expect(w.__it3dProbeGain.current).toBeNull()
  })

  it('splits the diffuse light into the plain light and what k and CVW add (bakedDiffuseTerms)', () => {
    const none = { sky: 1, bounce: 1 }
    // A map material: k doubles the bounce, the sky term stays.
    const map = bakedDiffuseTerms(0.3, 0.5, PROBE_GAIN, none)
    expect(map.plain).toBeCloseTo(0.8)
    expect(map.plain + map.extra).toBeCloseTo(2 * 0.3 + 0.5)
    // A first-person part near the camera on Live Fire: k x 2.5 on the bounce, 2.5 on the sky.
    const fp = bakedDiffuseTerms(0.3, 0.5, PROBE_GAIN, cvwScalars(LIVE_FIRE_CVW, CVW_FIRST_PERSON, 0.4, 0.3))
    expect(fp.plain + fp.extra).toBeCloseTo(2 * 2.5 * 0.3 + 2.5 * 0.5)
    // At k = 1 and no CVW nothing is added.
    expect(bakedDiffuseTerms(0.3, 0.5, 1, none).extra).toBe(0)
  })

  it("adds the CVW light after the view's lift and the reflection correction, which read the plain baked light", () => {
    const light = new BakedLight([region(1, 0)], packAtlas([]), 1, [], sky)
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>\n#include <lights_fragment_maps>' }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    const s = shader.fragmentShader
    const extra = s.indexOf('irradiance += bakedExtra;')
    expect(extra).toBeGreaterThan(s.indexOf('clearcoatRadiance *= mix(reflect, 1.0, uLevelReflection);'))
    expect(s.indexOf('irradiance = baked;')).toBeGreaterThan(-1)
    expect(extra).toBeGreaterThan(s.indexOf('irradiance = baked;'))
    expect(extra).toBeLessThan(s.indexOf('float aoIndirect = gAoIndirect;'))
    light.dispose()
  })

  it('adds the CVW direct light after the material occlusion, one program for map and rig, not in the meter image', () => {
    const light = new BakedLight([region(1, 0)], packAtlas([]), 1, [], { ...sky, cvw: { ...LIVE_FIRE_CVW, direct: LIVE_FIRE_DIRECT } })
    const map = new THREE.MeshStandardMaterial()
    const rig = new THREE.MeshStandardMaterial()
    light.apply(map)
    light.apply(rig)
    setCvwFlags(rig, CVW_FIRST_PERSON)
    const physical = () => ({ uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>\n#include <metalnessmap_fragment>\n#include <aomap_fragment>\nvec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;' })
    const a = physical()
    const b = physical()
    map.onBeforeCompile(a as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    rig.onBeforeCompile(b as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(a.fragmentShader).toBe(b.fragmentShader)
    const s = b.fragmentShader
    const at = s.indexOf('float cvwStrength = bakedCvwDirectStrength(length(cameraPosition - vBakedWorld));')
    expect(at).toBeGreaterThan(s.indexOf('#include <aomap_fragment>'))
    expect(at).toBeLessThan(s.indexOf('vec3 totalDiffuse'))
    expect(s).toContain('if (uBakedOn > 0.5 && uLightingOnly < 0.5) {')
    expect(s).toContain('reflectedLight.directDiffuse += cvwC * cvwNl * (1.0 - cvwR / 3.0) * cvwQ * cvwBurley * (1.0 - cvwF.a) * material.diffuseColor;')
    expect(s).toContain('reflectedLight.directSpecular += cvwC * cvwNl * cvwQ * cvwR4 * cvwF.rgb / max(cvwDen, 1e-10);')
    // No shadow and no screen occlusion in the branch.
    const block = s.slice(at, s.indexOf('vec3 totalDiffuse'))
    expect(block).not.toMatch(/shadow|indirectAo/i)
    expect((b.uniforms.uCvwDirectDir.value as THREE.Vector4).toArray()).toEqual([0, 1, -0, 0.03])
    expect((b.uniforms.uCvwDirectColor.value as THREE.Vector3).toArray()).toEqual([0.391573, 0.491021, 0.701102])
    expect((b.uniforms.uCvwDirectRamp.value as THREE.Vector4).toArray()).toEqual([0.2, 1.5, 5, 1 / 25])
    light.dispose()
  })

  it('leaves a program without the physical chunks alone, and zeroes the direct uniforms without the direct half', () => {
    const light = new BakedLight([region(1, 0)], packAtlas([]), 1, [], sky)
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    const shader = compile(m)
    expect(shader.fragmentShader).not.toContain('float cvwStrength')
    expect((shader.uniforms.uCvwDirectColor.value as THREE.Vector3).toArray()).toEqual([0, 0, 0])
    light.dispose()
  })

  it('keeps a zero mask without the map\'s CVW controls', () => {
    const light = new BakedLight([region(1, 0)], packAtlas([]), 1, [], { ...sky, cvw: null })
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    expect((compile(m).uniforms.uCvwAmount.value as THREE.Vector4).w).toBe(0)
    light.dispose()
  })
})

it("samples the baked light at the surface with the game's trilinear floor (indirect-scale.md Round 3)", () => {
  const light = new BakedLight([region(1, 0)], packAtlas([]), 1)
  const m = new THREE.MeshStandardMaterial()
  light.apply(m)
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>' }
  m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  const s = shader.fragmentShader
  // No normal offset on the sample point (DXIL lines 902-925).
  expect(s).toContain('vec3 p = vec3(pThree.x, -pThree.z, pThree.y);')
  expect(s).not.toMatch(/vec3 p = vec3\(pThree\.x, -pThree\.z, pThree\.y\) \+ n \*/)
  // Each trilinear factor floored at 0.001 (DXIL lines 1148-1162); the face term kept.
  expect(s).toContain('vec3 tri = max(mix(1.0 - f, f, off), vec3(0.001));')
  expect(s).toContain('float align = face * face + 0.2;')
  light.dispose()
})

it('takes the region edge from six saturates on the widened bounds and blends same-priority regions (indirect-scale.md Round 4)', () => {
  const light = new BakedLight([region(1, 0)], packAtlas([]), 1)
  const m = new THREE.MeshStandardMaterial()
  light.apply(m)
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>' }
  m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  const s = shader.fragmentShader
  // The six-saturate edge fade: bounds widened by the blend radius, scale 0.5 / radius per axis.
  expect(s).toContain('vec3 radius = max(vec3(b.x, b.x, b.y), vec3(1e-4));')
  expect(s).toContain('vec3 e = clamp((p - (lo - radius)) / (2.0 * radius), 0.0, 1.0) * clamp((hi + radius - p) / (2.0 * radius), 0.0, 1.0);')
  expect(s).not.toContain('clamp(min(inside.x, inside.y) / b.x, 0.0, 1.0)')
  // Same-priority groups: row3.z is the key, the group sums, normalizes above weight 1, and the
  // front-to-back chain runs on the uncovered share, stopping at full coverage.
  expect(s).toContain('float priority = uBaked[r * BAKED_ROWS + 3].z;')
  expect(s).toContain('for (int g = r; g < uBakedCount && uBaked[g * BAKED_ROWS + 3].z == priority; g++) {')
  expect(s).toContain('if (gw > 1.0) { ge /= gw; gv /= gw; }')
  expect(s).toContain('sum += rest * ge;')
  expect(s).toContain('vis += rest * gv;')
  expect(s).toContain('rest *= 1.0 - min(gw, 1.0);')
  light.dispose()
})

it("weighs a region's corners by the game's moments test when it has moments, the plain path otherwise", () => {
  const light = new BakedLight([region(1, 0)], packAtlas([]), 1)
  const m = new THREE.MeshStandardMaterial()
  light.apply(m)
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>' }
  m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  const s = shader.fragmentShader
  // m = p - corner + b (N + 4V), V toward the camera.
  expect(s).toContain('vec3 momentsBias = row3.y * (n + 4.0 * v);')
  expect(s).toContain('vec3 m = p - probe + momentsBias;')
  expect(s).toContain('vec3 vThree = normalize(cameraPosition - pThree);')
  // The GLSL weight is momentsWeight's, term for term.
  for (const line of [
    'float variance = mo.y - mo.x * mo.x;',
    'float q = (variance + 0.02) / (variance + 0.02 + dm * dm);',
    'phi *= max(0.05, 1.07526886 * max(0.0, q * q * q - 0.07));',
    'return phi < 0.2 ? 25.0 * phi * phi * phi : phi;',
  ]) expect(s).toContain(line)
  expect(s).toContain('weight *= bakedMomentsWeight(align, md, mo);')
  // Without moments: the face term alone, buried probes skipped.
  expect(s).toContain('weight *= align;')
  expect(s).toContain('if (!moments && bakedActive(k) <= 0.0) continue;')
  // The moments slot address matches bakedLight.momentsSlot (64 tiles of 16 per row, RG / BA).
  expect(s).toContain('vec2 tile = vec2(mod(pair, 64.0), floor(pair / 64.0));')
  expect(s).toContain('return mod(m, 2.0) < 0.5 ? s.rg : s.ba;')
  expect(shader.uniforms.uBakedMomentsRow.value).toBe(0)
  light.dispose()
})

it('adds an emitter\'s own light to the lighting-only image at its meter factor, which the material carries', () => {
  const light = new BakedLight([], packAtlas([]), 1)
  const m = new THREE.MeshStandardMaterial()
  light.apply(m)
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>', fragmentShader: '#include <common>\n#include <dithering_fragment>' }
  m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  const s = shader.fragmentShader
  expect(s).toContain('float loEmit = METER_GLOW_K * dot(max(totalEmissiveRadiance, vec3(0.0)), vec3( 0.299, 0.587, 0.114 ));')
  expect(s).toContain('#define METER_GLOW_K uMeterGlow')
  // Bare metal writes only its own light, and is skipped (alpha 0) when it has none.
  expect(s).toContain('loBare && !(loEmit > 0.0) ? 0.0 : gl_FragColor.a')
  expect(shader.uniforms.uMeterGlow.value).toBe(1)
  setMeterGlow(m, 42)
  expect(shader.uniforms.uMeterGlow.value).toBe(42)
  light.dispose()
})

const lampShader = () => ({ uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <common>\n#include <project_vertex>', fragmentShader: '#include <common>\n#include <lights_pars_begin>\n#include <lights_fragment_begin>\n#include <lights_fragment_maps>' })
const oneLamp = () => [{ kind: 'omni' as const, position: new THREE.Vector3(), direction: new THREE.Vector3(0, -1, 0), color: new THREE.Color(1, 1, 1), energy: 1, range: 2, cone: [0, 90] as [number, number], fogIntensity: 0 }]

it('keeps the ordered lamp disc and separates shader keys only for lit materials using the loop', () => {
  const before = window.__it3dPerfToggles
  const lit = new BakedLight([], packAtlas([]), 1, oneLamp())
  const dark = new BakedLight([], packAtlas([]), 1)
  const build = (light: BakedLight, loopLampShadowTaps: boolean) => {
    window.__it3dPerfToggles = { loopLampShadowTaps }
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    const shader = lampShader()
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    return { ...shader, key: m.customProgramCacheKey() }
  }
  try {
    const base = build(lit, false), loop = build(lit, true)
    expect(base.key).not.toBe(loop.key)
    expect(base.fragmentShader.match(/s \+= lampShadowTap/g)).toHaveLength(LAMP_SHADOW_DISC.length)
    expect(base.uniforms.uLampTapCount).toBeUndefined()
    expect(loop.uniforms.uLampTapCount.value).toBe(LAMP_SHADOW_DISC.length)
    expect(loop.fragmentShader.match(/s \+= lampShadowTap/g)).toHaveLength(1)
    expect(loop.fragmentShader).toContain('i < uLampTapCount')
    expect(loop.fragmentShader).toContain('t.x * rc.x - t.y * rc.y, t.x * rc.y + t.y * rc.x')
    expect(loop.fragmentShader).toContain('return s / 6.0;')
    const disc = loop.fragmentShader.match(/const vec2 disc\[6\] = vec2\[6\]\((.*)\);/)?.[1] ?? ''
    const offsets = [...disc.matchAll(/vec2\(([-.\d]+), ([-.\d]+)\)/g)].map(([, x, y]) => [Number(x), Number(y)])
    expect(offsets).toEqual(LAMP_SHADOW_DISC.map(pair => pair.map(n => Number(n.toFixed(3)))))
    const unlit = build(dark, true)
    expect(unlit.key).toBe(build(dark, false).key)
    expect(unlit.fragmentShader).not.toContain('uLampTapCount')
    expect(unlit.uniforms.uLampTapCount).toBeUndefined()
  } finally {
    if (before) window.__it3dPerfToggles = before
    else delete window.__it3dPerfToggles
    lit.dispose()
    dark.dispose()
  }
})

it('grafts the lamps onto every material, the map like a Spartan, and shares their switch', () => {
  // A Spartan on a night map is lit by the same lamps as the street it stands on (Streets: the
  // lamps are 96% of the light on the ground where the 0:39 corpse lies, the baked probes 4%).
  const light = new BakedLight([], packAtlas([]), 1, oneLamp())
  const map = new THREE.MeshStandardMaterial()
  const spartan = new THREE.MeshStandardMaterial()
  light.apply(map)
  light.apply(spartan)
  const mapShader = lampShader(), spartanShader = lampShader()
  map.onBeforeCompile(mapShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  spartan.onBeforeCompile(spartanShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  for (const s of [mapShader, spartanShader]) expect(s.fragmentShader).toContain('lampSpecularGame(clusteredLamp.direction')
  expect(spartan.customProgramCacheKey()).toContain('|lamps-true')
  light.enabled = false
  expect(mapShader.uniforms.uBakedOn.value).toBe(0)
  expect(spartanShader.uniforms.uBakedOn.value).toBe(0)
  light.dispose()
})

it('gives the sun (every RE_Direct light) the game lobe on every grafted physical material, lamps or not', () => {
  for (const lamps of [oneLamp(), []]) {
    const light = new BakedLight([], packAtlas([]), 1, lamps)
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader }
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    const s = shader.fragmentShader
    expect(s).not.toContain(DIRECT_SPECULAR_STATEMENT[0])
    expect(s).toContain(DIRECT_SPECULAR_STATEMENT[1])
    // The lobe is declared before three's lights chunk calls it, the metalness copied in main.
    expect(s.indexOf('vec3 lampSpecularGame(')).toBeGreaterThan(-1)
    expect(s.indexOf('vec3 lampSpecularGame(')).toBeLessThan(s.indexOf(DIRECT_SPECULAR_STATEMENT[1]))
    expect(s.indexOf('gameMetal = metalnessFactor;')).toBeGreaterThan(s.indexOf('void main()'))
    // Diffuse stays three's Lambert (the lamp's carries pi in its color the same way).
    expect(s).toContain('reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );')
    light.dispose()
  }
})

describe('bakedHwProbe resolves against the bound texture', () => {
  const tex = (type: THREE.TextureDataType, filter: THREE.MagnificationTextureFilter) => {
    const t = new THREE.DataTexture(type === THREE.FloatType ? new Float32Array(4) : new Uint16Array(4), 1, 1, THREE.RGBAFormat, type)
    t.minFilter = t.magFilter = filter
    return t
  }

  it('needs linear min and mag, and float-linear for a float texture', () => {
    expect(hwProbeUsable(tex(THREE.HalfFloatType, THREE.LinearFilter), false)).toBe(true)
    expect(hwProbeUsable(tex(THREE.FloatType, THREE.LinearFilter), false)).toBe(false)
    expect(hwProbeUsable(tex(THREE.FloatType, THREE.LinearFilter), true)).toBe(true)
    expect(hwProbeUsable(tex(THREE.HalfFloatType, THREE.NearestFilter), true)).toBe(false)
    expect(hwProbeUsable(null, true)).toBe(false)
  })

  it('writes the uniform from the live atlas, switching a nearest float atlas to linear only with float-linear', () => {
    const light = new BakedLight([], packAtlas([]), 1)
    expect(resolveHwProbe(false, true).effective).toBe(false)
    expect(BAKED_PROBE_FILTER.uBakedHwProbe.value).toBe(0)
    const half = resolveHwProbe(true, false)
    expect(half).toMatchObject({ asked: true, effective: light.boundAtlas.minFilter === THREE.LinearFilter, type: 'half' })
    const float = tex(THREE.FloatType, THREE.NearestFilter)
    ;(light as unknown as { uniforms: { uBakedIrr: { value: THREE.Texture } } }).uniforms.uBakedIrr.value = float
    expect(resolveHwProbe(true, false)).toMatchObject({ effective: false, filter: 'nearest', type: 'float', floatLinear: false })
    expect(BAKED_PROBE_FILTER.uBakedHwProbe.value).toBe(0)
    expect(float.minFilter).toBe(THREE.NearestFilter)
    expect(resolveHwProbe(true, true)).toMatchObject({ effective: true, filter: 'linear', type: 'float' })
    expect(BAKED_PROBE_FILTER.uBakedHwProbe.value).toBe(1)
    resolveHwProbe(false, true)
    expect(BAKED_PROBE_FILTER.uBakedHwProbe.value).toBe(0)
    light.dispose()
    expect(resolveHwProbe(true, true)).toMatchObject({ effective: false, filter: 'none' })
  })
})

it("grafts no lamp loop when the map doesn't publish any", () => {
  const light = new BakedLight([], packAtlas([]), 1)
  const m = new THREE.MeshStandardMaterial()
  light.apply(m)
  const s = lampShader()
  m.onBeforeCompile(s as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  expect(s.fragmentShader).not.toContain('lampSpecularGame(clusteredLamp.direction')
  expect(m.customProgramCacheKey()).toContain('|lamps-false')
  light.dispose()
})

it('creates an atlas for lamps without probes, and no shader without light', async () => {
  const parser = { getDependency: async () => new ArrayBuffer(0) }
  expect(await loadBakedLight({}, parser, 1)).toBeNull()
  const light = await loadBakedLight({}, parser, 1, oneLamp())
  expect(light?.regions).toHaveLength(0)
  expect(light?.atlas.irradiance.type).toBe(THREE.FloatType)
  light?.dispose()
})

describe('the probe atlas graft', () => {
  // A live atlas stand-in: the graft needs only its height (the program's envMapCubeUVHeight).
  const fakeAtlas = { height: 513, failed: false, target: { texture: new THREE.Texture() }, tiles: [] } as unknown as ProbeAtlas
  const graft = (plainRows: boolean) => {
    const light = new BakedLight([region(1, 0)], packAtlas([]), 1)
    const m = new THREE.MeshStandardMaterial()
    light.apply(m)
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, envMapCubeUVHeight: fakeAtlas.height }
    // The plain batch's row variant: PROBE_SLOT_OVERRIDE, a row that can carry NEAREST_SLOT.
    if (plainRows) expect(injectPlainRows(shader)).toBe(true)
    m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    light.dispose()
    return shader.fragmentShader
  }

  it('resolves the probe slot once per fragment, at the top of main, in both slot variants', () => {
    setLiveProbeAtlas(fakeAtlas)
    try {
      for (const plainRows of [false, true]) {
        // Line comments stripped: only code counts.
        const s = graft(plainRows).replace(/\/\/.*$/gm, '')
        expect(s.includes('#define PROBE_SLOT_OVERRIDE')).toBe(plainRows)
        // One call of probeSlot() outside its definition: probeSlotInit's.
        const calls = (s.match(/\bprobeSlot\(\s*\)/g) ?? []).length - (s.match(/float probeSlot\(\s*\)\s*\{/g) ?? []).length
        expect(calls).toBe(1)
        expect(s).toContain('void main() {\n\tprobeSlotInit();')
        // No table read through probeSlot() survives; the rewrites read the resolved rows.
        expect(s).not.toMatch(/probe(Params|Tiles)\(\s*probeSlot\(\s*\)\s*\)/)
        expect(s).toContain('mix(keep, bakedRest, gProbeParam.z)')
        expect(s).toContain('return PI * envMapColor.rgb * gProbeParam.y;')
        expect(s).toContain('uv = ( uv + gProbeTile.xy ) * gProbeTile.zw;')
        expect(s).toContain('fract( gProbeSlot * 0.618033988749895 )')
      }
    } finally {
      setLiveProbeAtlas(null)
    }
  })
})
