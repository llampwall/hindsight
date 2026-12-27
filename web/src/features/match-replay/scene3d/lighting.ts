// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * lighting.ts — THE 3D VIEW'S PHYSICAL LIGHTING.
 *
 * Materials are standard (roughness, metal). A sun casts shadows; its shadow map is recomputed
 * on every new replay frame, so players and vehicles cast one (nothing while paused). The map's
 * own casters are drawn into it once and kept (shadowSplit3d): each frame redraws only what
 * moves. The environment (reflections and indirect light) is the map itself, captured as a cube
 * from several played points then prefiltered: each triangle takes the nearest probe
 * (`probes3d`). A surface the build gave one of the level's own reflection cube maps
 * (`gameReflections3d`) takes that one instead, whole. The map's placed lamps light directly, without shadows, through a world grid
 * (`clusteredLights`). The action's brief flashes (muzzles, detonations) have their own fixed
 * set of lights (`flash3d`), placed at construction.
 *
 * The drawer's settings (`Look3d`) apply without recompiling the map for shadows (shadow
 * intensity at zero, shadow map frozen) and game light (baked probes' uniform, shared lamps'
 * uniform); reflections remove materials' probes, and the sky replaces them so shadow doesn't
 * fall to black.
 */
import * as THREE from 'three'

import { SHADOW_PROXY_LAYER } from './shadowProxy3d'
import { compileReady, primeClipping } from './compileReady3d'
import { compileShadowDepth } from './shadowDepth3d'
import { seenAfterAo } from './afterAoLayer3d'
import { BAKED_ROWS, bakedLightOf, compositeRegions, packBakedRegions, probeAtlasGraftReady, regionEdgeWeight, setGlobalCubeMask, setLevelReflection, type BakedLight } from './bakedLightShader'
import { isLayersMerged } from './layeredArrays3d'
import { touchArrayValue } from './arrayUniformCache3d'
import { NEAREST_SLOT, PROBE_SPOTS, ProbeAtlas, fillProbePlace, fillProbeSpots, fillProbeTables, fillProbeVolumes, liveProbeAtlas, probeSlotOf, probeTablePlan, probeTables, probeTablesSlots, setDeferredReflection, setLiveProbeAtlas, setProbeSlot, setProbeVolumesOn, setUncoveredFill } from './probeAtlas3d'
import { ownedTexture } from './ownedTexture3d'
import type { MapModel } from './mapModel'
import type { CarriedReflection, PlayerCompileProbes } from './playerProbe3d'
import { MAX_REGIONS, PROBE_MEAN_WEIGHTS, type BakedAtlas, type BakedRegion } from './bakedLight'
import { FlashLights } from './flash3d'
import { setMeterPass } from './emitterMeter3d'
import { buildReflectionCubes, meshReflectionProbe, planVolumeTexels, strongestVolume, volumeInView, type DeferredReflectionSettings, type ReflectionVolume } from './gameReflections3d'
import { ShadowSplit } from './shadowSplit3d'
import type { Look3d } from './look3d'
import { chooseProbes, nearestProbe, probeParts, splitByProbe, type ProbePart } from './probes3d'
import { filterAnisotropically, specularAntialias } from './specularAA3d'
import { graftTopShade } from './topDownShade3d'
import { mapSpecularSnapshot } from './mapSpecular3d'
import { DEPTH_FOG_BEGIN, DEPTH_FOG_END, DEPTH_FOG_PARS, DEPTH_FOG_UNIFORMS, withDepthFogOff } from './depthFog3d'
import { ATMO_UNIFORMS } from './atmosphere3d'
import { LIGHT_TERM_FILL_APPLY, LIGHT_TERM_FILL_PARS, LIGHT_TERM_UNIFORMS, syncLightTerms } from './lightTerms3d'
import { sessionBlankProbe, sessionPmrem } from './sessionPmrem3d'
import { mapTermGate } from './mapTerms3d'

const SHADOW_SIZE = 4096
// Environment probes: at most PROBE_MAX, spaced at least PROBE_SPACING (u) apart.
const PROBE_MAX = 8
/**
 * The most Forge Reflection Volumes captured (one cube each, at load): a bound on load time and atlas
 * tiles, not a game limit (INFERRED ample: Solitude places 8; the 70 stored variants 307 in all).
 */
const FORGE_VOLUME_MAX = 32

/**
 * forgeCapturePoint: where a Forge Reflection Volume's cube is captured, in the view's frame: its
 * center plus its Cubemap Origin offset (`volumeInView`; the offset is 0 on all of Solitude's).
 * INFERRED: the game captures at the same point its parallax reads from (the native volumes' +0x78).
 */
function forgeCapturePoint(v: ReflectionVolume): THREE.Vector3 {
  const { center, origin } = volumeInView(v)
  return new THREE.Vector3(center[0] + origin[0], center[1] + origin[1], center[2] + origin[2])
}
const PROBE_SPACING = 12
// Sky light with no reflections: replaces the light the map gives back.
const HEMI_BARE_INTENSITY = 0.4
// Shadow map depth bias: the GLB carries no vertex normals, so the normal-based bias has no
// effect and this one alone avoids shadow acne.
const SHADOW_BIAS = -0.0002
const ENV_SIZE = 256
// The captured probes (and the scene environment) are drawn at intensity 1, the game's own scale:
// its deferred reflection pass 28297e68 adds cube radiance x specular occlusion x pvExposure x
// Fresnel x m_deferredReflectionIntensity (1 in every cfxs read: 0000005d, Recharge 1a6b8b19, Live
// Fire 8529952c, Streets d3792499) x the volume's Intensity Scale, with the cube stored as linear
// bc6h_uf16 radiance and no other factor (Library reflection-probe-volumes.md 2b, SOLVED.md
// "Deferred reflection pass"). A Forge map's cubes are its own Cubemap objects' (the map variant's
// CubemapVolumeProperties, the asset's cubemap.blob: HaloInfinite.exe blob table 0x143cefda8),
// rendered from the scene like ours. The former 1.5 was fitted to an official Recharge capture.
const EXPOSURE = 1.15

/** ACES exposure relative to the Recharge calibration, or the tuned default. */
export function levelAcesExposure(stops: number | null): number {
  return stops === null ? EXPOSURE : EXPOSURE * 2 ** (stops - 1)
}
// The game's sun (Library docs/research/forward-sun-probe.md a3d6f95, sun-intensity-fill.md 94179ba):
// pvSunIntensity = sun color.rgb x sun intensity x 2^ev (ev at dwsg +0x18), added 1:1 with the
// baked probe term in the surface BRDF, with no pi anywhere. three.js multiplies both a
// DirectionalLight's intensity and the `irradiance` the baked shader adds by albedo / pi
// (BRDF_Lambert), so the game value becomes three.js's at x pi:
//   sun DirectionalLight intensity = game sun intensity x 2^ev x pi,  BAKED_INTENSITY = pi.
// ev is not in the map format yet (INFERRED: 0, as on Recharge); a later map-format change will
// export it. The sun's own intensity is the map's published value, no fitted reference.
export const SUN_FALLBACK_INTENSITY = 9
export const BAKED_INTENSITY = Math.PI
/**
 * emissionLevel: the three.js emissive intensity of a game light declared at strength `force` (a
 * material's color x force, a pad's or lens flare's intensity, a particle's intensity). The game
 * adds that light as radiance, in the units the sun (game intensity x pi here, albedo / pi in
 * BRDF_Lambert) and the baked probes (BAKED_INTENSITY) already light a surface in, and three adds
 * the emissive term as it is, so the level is the strength itself, with no compression and no cap.
 *
 * Exposure (Library emissive-units.md §3, alt-exposure.md "H and w", CONFIRMED from DXIL and the
 * exe): the game multiplies the WHOLE pixel, emission included, by lerp(pvExposure, pvAltExposure,
 * saturate(luma(emission))) (fa04e237's shbc 886634ef lines 2375-2383); VFX multiply by
 * pvAltExposure. pvAltExposure = 2^A with A = H + (E - H) w (0x140597916-0x140597948), and the
 * level cfxs of Streets, Recharge and Live Fire mark both blocks "use default", so H = 0 and w = 1
 * (cfxs 0000005d) and A = E: pvAltExposure = pvExposure, the same exposure as every other light
 * (INFERRED that one cfxs record at weight 1 is active). The view's single scene exposure (ACES
 * toneMappingExposure) is therefore the game's for emitters too. The level's own reflection probes
 * record the game's signs at this scale: on Streets the probe beside the plaza's magenta neon
 * (force 120) holds magenta texels at 84 (2026-11-29, glb levelupReflections hdr).
 */
export function emissionLevel(force: number): number {
  return Number.isFinite(force) && force > 0 ? force : 0
}
// The hemisphere light's intensity: a material without baked light only (FRAGMENT_APPLY replaces
// it), and the level fog's fallback color.
const HEMI_INTENSITY = 0.25
// Light hues (not UI colors): warm sun, cool sky, brown ground.
const SUN_TINT = 0xfff4e5
const SKY_TINT = 0xdfe8f0
const GROUND_TINT = 0x3a3530
// The game's distance haze: air hue, and density (per u, squared-exponential law).
const HAZE_TINT = 0x4a5a66
const HAZE_DENSITY = 0.02
const HAZE_TINT_RGB: [number, number, number] = [((HAZE_TINT >> 16) & 0xff) / 255, ((HAZE_TINT >> 8) & 0xff) / 255, (HAZE_TINT & 0xff) / 255]

/**
 * The level's own volumetric fog (`levelupFog`, himap brouillard.go): the `fogg` the
 * structure's `LigS` names, overridden field by field by the level's `dwsg`. The tint is the
 * fog's color1, the light the medium scatters (the Library's stageFog draws it the same way);
 * the density is per u; the window near..far is in u (the unit is not measured).
 */
export interface FogRamp { near: number; far: number; from: number; to: number }

export interface LevelFog {
  tint: [number, number, number]
  colorA?: [number, number, number]
  colorB?: [number, number, number]
  naturalRamp?: FogRamp
  localRamp?: FogRamp
  nearFade?: [number, number]
  density: number
  /** The Beer-Lambert window (u): the haze is counted from `near`, no further than `far`. */
  near: number
  far: number
  /** The level's indirect light the haze scatters, its multiplier (the extras' indirectIntensity). */
  indirectIntensity: number
  /** The level's placed-lights scattering multiplier (the extras' lightIntensity). */
  lightIntensity: number
  /** The sun's scattering multiplier (the extras' sunIntensity), absent when the GLB carries none. */
  sunIntensity?: number
  /** The haze's flat ambient light multiplier (the extras' ambientIntensity); absent when 0 or missing. */
  ambientIntensity?: number
  /** The haze noise's mean coverage (`hazeCoverage` of the extras' noiseRemap); HAZE_NOISE_MEAN when the GLB carries no remap. */
  coverage?: number
  /** The terrain density factor where no terrain is sampled (`terrainFogFactor`); 1 when the level's fog has none. */
  terrain?: number
  /** The terrain block, when its gate is on (`terrainFogFactor`'s): the march's per-sample factor reads it. */
  terrainFog?: TerrainFog
  /** The terrain the fog measures height from (the extras' terrainFog.heights); absent when the map build carries none. */
  terrainHeights?: TerrainHeights
}

/** A level fog's terrain density block (the extras' terrainFog: volumetric flags bit 1, +0x44..+0x50). */
export interface TerrainFog { on: boolean; low: number; high: number; maxHeight: number; exponent: number }

/**
 * A terrain's height grid in Halo world units (himap terrain_hauteurs.go): sample (i, j) sits at
 * (originX + i x stepX, originY + j x stepY), height `heights[j x width + i]`.
 */
export interface TerrainHeights { originX: number; originY: number; stepX: number; stepY: number; width: number; height: number; heights: Float32Array<ArrayBuffer> }

/**
 * terrainFogFactor: the game's terrain density factor on the fog where no terrain is sampled (the
 * cbVolumetricFogConstants fill, HaloInfinite.exe 0x1406596d4, CONFIRMED; Library
 * breaker-volumetric.md "Runtime world-state mirror"). Gated on flags bit 1 and a max height above
 * 0 (12 of 31 levels, Breaker among them; Recharge fails it). Where terrain is sampled the factor
 * depends on the height above it (`terrainFogAt`, drawn per sample by the march).
 */
export function terrainFogFactor(t: TerrainFog | undefined): number {
  return t && t.on && t.maxHeight > 0 ? Math.max(0, t.high) : 1
}

/**
 * terrainFogAt: the fog injection's terrain factor at a Halo world point (262d576b_compute.txt
 * 673-811; Library breaker-volumetric.md "Terrain under the fog (2026-11-30)", CONFIRMED). The
 * terrain height th is a bilinear sample of the grid. Outside the grid, or where th <= 0 (the
 * shader's "no terrain"), it is `high`; at or below the surface 1; above it the falloff
 * high + (low - high) x (max(0, maxH - d) / maxH)^exp at d = z - th. The march's GLSL
 * (volumetric3d.ts `terrainFactor`) is the same function.
 */
export function terrainFogAt(t: TerrainFog, m: TerrainHeights, x: number, y: number, z: number): number {
  const gx = (x - m.originX) / m.stepX, gy = (y - m.originY) / m.stepY
  if (!(gx >= 0 && gy >= 0 && gx <= m.width - 1 && gy <= m.height - 1)) return t.high
  const ix = Math.min(Math.floor(gx), m.width - 2), iy = Math.min(Math.floor(gy), m.height - 2)
  const fx = gx - ix, fy = gy - iy, h = (i: number, j: number) => m.heights[j * m.width + i]
  const a = h(ix, iy) + (h(ix + 1, iy) - h(ix, iy)) * fx
  const b = h(ix, iy + 1) + (h(ix + 1, iy + 1) - h(ix, iy + 1)) * fx
  const th = a + (b - a) * fy
  if (!(th > 0)) return t.high
  const d = z - th
  if (d <= 0) return 1
  return t.high + (t.low - t.high) * Math.pow(Math.max(0, t.maxHeight - d) / t.maxHeight, t.exponent)
}

/** terrainHeightsOf decodes the extras' terrainFog.heights (base64 little-endian u16, height = base + amplitude x v / 65535); null when absent or malformed. */
export function terrainHeightsOf(v: unknown): TerrainHeights | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
  const o = r.origin, s = r.step, w = num(r.width), h = num(r.height), base = num(r.base), amp = num(r.amplitude)
  if (!Array.isArray(o) || !Array.isArray(s) || o.length !== 2 || s.length !== 2 || w === null || h === null || base === null || amp === null || typeof r.values !== 'string') return null
  const [ox, oy, sx, sy] = [num(o[0]), num(o[1]), num(s[0]), num(s[1])]
  if (ox === null || oy === null || sx === null || sy === null || !(sx > 0) || !(sy > 0) || w < 2 || h < 2) return null
  let raw: string
  try { raw = atob(r.values) } catch { return null }
  if (raw.length !== 2 * w * h) return null
  const heights = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) heights[i] = base + amp * (raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8)) / 65535
  return { originX: ox, originY: oy, stepX: sx, stepY: sy, width: w, height: h, heights }
}

/**
 * hazeAmbientScale: the haze's flat ambient light. The fill copies `I x ambient` into
 * cbVolumetricFogConstants.ambientIntensity (@236, 0x1406597cf, no divide; Library
 * breaker-volumetric.md), and the injection adds it 1:1 to the probe x indirect, sky and sun light,
 * untinted (262d576b_compute.txt:3831-3833; forward-sun-probe.md). In the probe term's unit
 * (bakedIntensity / pi, as `hazeAirScale`).
 */
export function hazeAmbientScale(bakedIntensity: number, ambientIntensity: number): number {
  return (bakedIntensity / Math.PI) * Math.max(0, ambientIntensity)
}

/** fogDensityScale: what multiplies the level fog's density on the surfaces: noise coverage x the terrain factor where none is sampled. */
export function fogDensityScale(fog: LevelFog): number {
  return (fog.coverage ?? HAZE_NOISE_MEAN) * (fog.terrain ?? 1)
}

/** marchedFogDensityScale: the march's density scale; with a terrain grid the terrain factor is drawn per sample (`terrainFogAt`), not here. */
export function marchedFogDensityScale(fog: LevelFog): number {
  return fog.terrainHeights && fog.terrainFog ? fog.coverage ?? HAZE_NOISE_MEAN : fogDensityScale(fog)
}

/**
 * debugFogDensity: a calibration override of the level fog's density, from localStorage
 * `it3d-debug-fog-density` (a positive number; read at map load). Used to match I08 against the
 * game's Forge Test Mode shots taken at a set density; null when unset.
 */
function debugFogDensity(): number | null {
  try {
    const v = Number(globalThis.localStorage?.getItem('it3d-debug-fog-density') ?? NaN)
    return Number.isFinite(v) && v > 0 ? v : null
  } catch {
    return null
  }
}

/** levelFogOf reads a map's fog from its scene extras; null when it carries none, its fog is off, or a value is not a number. indirectIntensity and lightIntensity default to 1 when absent, as the Library's gameFog does; sunIntensity is carried when present, dropped otherwise. */
export function levelFogOf(extras: unknown): LevelFog | null {
  const f = (extras as { levelupFog?: Record<string, unknown> } | null)?.levelupFog
  if (!f || typeof f !== 'object') return null
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const tint = Array.isArray(f.color1) && f.color1.length === 3 && f.color1.every((v) => num(v) !== null && (v as number) >= 0)
    ? (f.color1 as [number, number, number])
    : null
  const density = num(f.density)
  const near = num(f.nearRange)
  const far = num(f.farRange)
  if (f.enabled !== true || density === null || !(density > 0) || !tint || near === null || far === null || !(far > near)) return null
  const mult = (v: unknown) => { const n = num(v); return n !== null && n >= 0 ? n : 1 }
  const fadeStart = num(f.fadeStart), fadeRange = num(f.fadeRange)
  const sun = num(f.sunIntensity)
  const nr = f.noiseRemap as Record<string, unknown> | undefined
  const remap = nr && typeof nr === 'object' ? { inMin: num(nr.inMin), inMax: num(nr.inMax), outMin: num(nr.outMin), outMax: num(nr.outMax) } : null
  // An export older than the remap, or one that read none (all zero), keeps the Recharge mean.
  const hasRemap = remap !== null && Object.values(remap).every((v) => v !== null) && Object.values(remap).some((v) => v !== 0)
  const coverage = hasRemap ? hazeCoverage(remap as NoiseRemap) : HAZE_NOISE_MEAN
  const tr = f.terrainFog as Record<string, unknown> | undefined
  const block: TerrainFog | null = tr && typeof tr === 'object' && tr.on === true
    ? { on: true, low: num(tr.low) ?? 0, high: num(tr.high) ?? 1, maxHeight: num(tr.maxHeight) ?? 0, exponent: num(tr.exponent) ?? 1 }
    : null
  const terrain = block ? terrainFogFactor(block) : 1
  const fog: LevelFog = { tint, density: debugFogDensity() ?? density, near, far, indirectIntensity: mult(f.indirectIntensity), lightIntensity: mult(f.lightIntensity), coverage }
  const ambient = num(f.ambientIntensity)
  if (ambient !== null && ambient > 0) fog.ambientIntensity = ambient
  if (terrain !== 1) fog.terrain = terrain
  // The gate (maxHeight > 0) passed: the march draws the factor per sample over the terrain grid.
  const heights = block && block.maxHeight > 0 ? terrainHeightsOf(tr?.heights) : null
  if (block && heights) { fog.terrainFog = block; fog.terrainHeights = heights }
  const color = (v: unknown): [number, number, number] | undefined => Array.isArray(v) && v.length === 3 && v.every(x => num(x) !== null && x >= 0) ? v as [number, number, number] : undefined
  const ramp = (v: unknown): FogRamp | undefined => {
    if (!v || typeof v !== 'object') return undefined
    const r = v as Record<string, unknown>, near = num(r.near), far = num(r.far), from = num(r.from), to = num(r.to)
    return near !== null && far !== null && far > near && from !== null && to !== null ? { near, far, from, to } : undefined
  }
  if (fadeStart !== null && fadeRange !== null && fadeRange > 0) fog.nearFade = [fadeStart, fadeRange]
  fog.colorA = color(f.colorA); fog.colorB = color(f.colorB)
  fog.naturalRamp = ramp(f.naturalRamp); fog.localRamp = ramp(f.localRamp)
  if (!fog.colorA) delete fog.colorA; if (!fog.colorB) delete fog.colorB
  if (!fog.naturalRamp) delete fog.naturalRamp; if (!fog.localRamp) delete fog.localRamp
  if (sun !== null) fog.sunIntensity = sun
  return fog
}

/**
 * levelHaze: the FogExp2's color and density (per u) while the level haze setting (`on`) is on
 * and the level publishes a fog (`fog`): the fog's tint and density; the constant haze is
 * thinned by `thin` for distant layers.
 */
export function levelHaze(fog: LevelFog | null, on: boolean, thin: number): { tint: [number, number, number]; density: number } {
  if (on && fog) return { tint: fog.tint, density: fog.density }
  return { tint: HAZE_TINT_RGB, density: HAZE_DENSITY * thin }
}

/**
 * hazeAirScale: what the haze multiplies a probe mean by to get its air light, the probe mean x
 * bakedIntensity / pi x the level's indirect intensity, from the level's data alone.
 *
 * A footage-fitted factor of 0.01 on this term (0b521fb5) took the haze's light away on every map:
 * the haze kept only its extinction and Recharge went dark (Jordan, 2026-11-24: "all of the
 * fog/haze is completely gone"). Removed; no factor fitted by eye.
 *
 * The game's air term is `indirectLightIntensity x air probe x pvStaticLightingTint` (262d576b
 * 3760-3833), with no phase or pi constant anywhere in its four fog programs; its scale lives in the
 * air probes' own data and the CPU-filled `densityFactor`, neither readable from the files. I08
 * stands the surface probes in for the air probes, and with them the haze's air is twice a white
 * wall's radiance in Batteries (an open gap: the air probes' own scale is not decoded).
 */
/**
 * HAZE_NOISE_MEAN: the game's haze density is densityFactor x saturate(remap(noise)) with the
 * noise remapped into [noiseOutputMin, noiseOutputMax] = [0.8, 1.0] (262d576b_compute.txt:833-859,
 * Library forward-sun-probe.md, Haze 3). I08 draws no noise texture: the remap's mean, 0.9.
 */
export const HAZE_NOISE_MEAN = 0.9

/** A level's noise remap (dwsg volumetric +0x5c/+0x60/+0x64/+0x68; the extras' noiseRemap). */
export interface NoiseRemap { inMin: number; inMax: number; outMin: number; outMax: number }

/**
 * The haze noise's red channel, a histogram of 20 equal bins over [0, 1] (2,097,152 texels): the
 * 128^3 CPU model of the game's Perlin-Worley generator 3c9105d0 (Library fog-noise.md; INFERRED,
 * its GPU fidelity and resolution unverified).
 */
const HAZE_NOISE_BINS = [32, 178, 1175, 7153, 26751, 69257, 129721, 194897, 248191, 272705, 258201, 235381, 201519, 157772, 114283, 77501, 49060, 28149, 15703, 9523]

/**
 * hazeCoverage: the haze noise's mean coverage under a level's remap, E[clamp(remap(n), 0, 1)] over
 * the noise histogram, the density uniform within each bin (the shader's remap, 262d576b_compute
 * 835-859, CONFIRMED; the tag-to-cbuffer order INFERRED). It replaces HAZE_NOISE_MEAN, a Recharge
 * value: Breaker's near-binary 0.54..0.55 -> 0..1 covers 0.436, not 0.9. A per-map MEAN, INFERRED:
 * I08 draws no noise texture, so the haze keeps no spatial structure.
 */
export function hazeCoverage(r: NoiseRemap): number {
  const span = r.inMax - r.inMin
  const m = (n: number) => {
    const t = span > 0 ? (n - r.inMin) / span : n < r.inMin ? 0 : 1
    return Math.min(1, Math.max(0, r.outMin + t * (r.outMax - r.outMin)))
  }
  const SUB = 64
  let total = 0, sum = 0
  HAZE_NOISE_BINS.forEach((count, i) => {
    let s = 0
    for (let k = 0; k < SUB; k++) s += m((i + (k + 0.5) / SUB) / HAZE_NOISE_BINS.length)
    sum += (count * s) / SUB
    total += count
  })
  return sum / total
}

/**
 * fogIndirect: the game's indirectLightIntensity from the level's raw indirect intensity (dwsg/fogg
 * volumetric +0x20). The cbVolumetricFogConstants fill divides it by pi (`divss` at
 * 0x1406597aa..0x1406597ba, CONFIRMED, decoder 2026-11-30); a pi apart from hazeAirScale's, which
 * only cancels three's BAKED_INTENSITY. Without it the haze's air was pi too bright on every map.
 */
export function fogIndirect(raw: number): number {
  return raw / Math.PI
}

export function hazeAirScale(bakedIntensity: number, indirectIntensity: number): number {
  return bakedIntensity / Math.PI * fogIndirect(indirectIntensity)
}

/**
 * levelFogColor: the color the haze scatters toward the eye, the Library's setStageFog: the
 * level's color1 x the mean indirect radiance at the stage x the level's indirect intensity.
 * INFERRED: the Lighting's hemisphere light stands in for the Library's probe radiance; `sky`
 * and `ground` are its colors, linear, `intensity` its strength.
 */
export function levelFogColor(
  tint: readonly [number, number, number],
  sky: readonly [number, number, number],
  ground: readonly [number, number, number],
  intensity: number,
  indirect: number,
): [number, number, number] {
  const k = intensity * indirect * 0.5
  return [tint[0] * (sky[0] + ground[0]) * k, tint[1] * (sky[1] + ground[1]) * k, tint[2] * (sky[2] + ground[2]) * k]
}

// Solid angles of the 6 x 6 octahedral texels (bakedLight's, normalized).
const probeWeights = PROBE_MEAN_WEIGHTS
const probeWeightSum = probeWeights.reduce((a, b) => a + b, 0)

/** Highest-priority containing cell, in the atlas; world coordinates are three.js axes. */
function probeCell(regions: readonly BakedRegion[], p: THREE.Vector3): number {
  const x = p.x, y = -p.z, z = p.y
  if (![x, y, z].every(Number.isFinite)) return -1
  let best: BakedRegion | undefined
  for (const r of regions) {
    if (x < r.min.x || x > r.max.x || y < r.min.y || y > r.max.y || z < r.min.z || z > r.max.z ||
        r.max.x <= r.min.x || r.max.y <= r.min.y || r.max.z <= r.min.z) continue
    if (!best || r.priority > best.priority) best = r
  }
  if (!best) return -1
  const ix = Math.min(best.count.x - 1, Math.floor((x - best.min.x) / (best.max.x - best.min.x) * best.count.x))
  const iy = Math.min(best.count.y - 1, Math.floor((y - best.min.y) / (best.max.y - best.min.y) * best.count.y))
  const iz = Math.min(best.count.z - 1, Math.floor((z - best.min.z) / (best.max.z - best.min.z) * best.count.z))
  return best.base + ix + best.count.x * (iy + best.count.y * iz)
}

/** Mean linear irradiance of the nearest cell; false outside regions or in a buried cell. */
export function sampleProbeMean(regions: readonly BakedRegion[], atlas: BakedAtlas, position: THREE.Vector3, out: THREE.Color): boolean {
  const cell = probeCell(regions, position)
  if (cell < 0 || cell >= atlas.total) return false
  const image = atlas.irradiance.image as unknown as { data: Uint16Array | Float32Array; width: number }
  const x = (cell % atlas.columns) * 8, y = Math.floor(cell / atlas.columns) * 8
  if (!image.data[(y * image.width + x) * 4 + 3]) return false
  const read = image.data instanceof Float32Array ? (v: number) => v : THREE.DataUtils.fromHalfFloat
  let r = 0, g = 0, b = 0
  for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
    const o = ((y + j + 1) * image.width + x + i + 1) * 4, w = probeWeights[j * 6 + i]
    r += read(image.data[o]) * w
    g += read(image.data[o + 1]) * w
    b += read(image.data[o + 2]) * w
  }
  if (![r, g, b].every(Number.isFinite) || (r === 0 && g === 0 && b === 0)) return false
  out.setRGB(r / probeWeightSum, g / probeWeightSum, b / probeWeightSum, THREE.LinearSRGBColorSpace)
  return true
}

/**
 * Sky visibility: each region's trilinear sky term, weighted by the game's region edge
 * (`regionEdgeWeight`) and the same-priority groups composited by `compositeRegions`
 * (bakedLightShader; Library indirect-scale.md Round 4, e3685f08 lines 933-970 and 983-1018),
 * the same as LEVEL_FOG_AIR.
 */
export function hazeSkyVisibility(regions: readonly BakedRegion[], atlas: BakedAtlas, position: THREE.Vector3): number {
  if (!atlas.skyVis || atlas.means === undefined) return 0
  const image = atlas.irradiance.image as unknown as { data: Uint16Array | Float32Array; width: number }
  const read = image.data instanceof Float32Array ? (v: number) => v : THREE.DataUtils.fromHalfFloat
  const p: [number, number, number] = [position.x, -position.z, position.y]
  // Highest priority first, so a group is the run of consecutive same-priority regions.
  const ordered = [...regions].sort((a, b) => b.priority - a.priority).slice(0, MAX_REGIONS)
  const groups: { weights: number[]; values: number[] }[] = []
  let lastPriority: number | null = null
  for (const r of ordered) {
    const lo = r.min.toArray() as [number, number, number], hi = r.max.toArray() as [number, number, number], c = r.count.toArray()
    // The game's region edge weight, on the region's bounds widened by its blend radius.
    const w = regionEdgeWeight(p, lo, hi, r.blend.x, r.blend.y, 1)
    let value = 0
    if (w > 0) {
      const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
      const g = p.map((v, i) => clamp((v - lo[i]) / Math.max((hi[i] - lo[i]) / c[i], 1e-4) - 0.5, 0, c[i] - 1))
      const g0 = g.map((v, i) => Math.min(Math.floor(v), Math.max(c[i] - 2, 0)))
      const f = g.map((v, i) => v - g0[i])
      let total = 0, sum = 0
      for (let i = 0; i < 8; i++) {
        const off = [i & 1, (i >> 1) & 1, (i >> 2) & 1]
        const q = off.map((v, j) => Math.min(g0[j] + v, c[j] - 1))
        const index = atlas.means + r.base + q[0] + c[0] * (q[1] + c[1] * q[2])
        const a = read(image.data[index * 4 + 3])
        if (!(a > 0)) continue
        const t = off.reduce((v, x, j) => v * (x ? f[j] : 1 - f[j]), 1)
        sum += t * Math.max(a - 1, 0); total += t
      }
      if (total >= 1e-5) value = sum / total
    }
    if (lastPriority !== r.priority) {
      groups.push({ weights: [w], values: [value] })
      lastPriority = r.priority
    } else {
      const group = groups[groups.length - 1]
      group.weights.push(w)
      group.values.push(value)
    }
  }
  return compositeRegions(groups).sum
}

/** CPU reference for the shader's midpoint sample; leaves the fallback untouched on a miss. */
export function sampleHazeProbe(regions: readonly BakedRegion[], atlas: BakedAtlas, camera: THREE.Vector3, fragment: THREE.Vector3, near: number, far: number, out: THREE.Color): boolean {
  const ray = fragment.clone().sub(camera)
  const distance = ray.length()
  if (!(distance > 0)) return false
  const path = Math.min(Math.max(distance - near, 0), Math.max(far - near, 0))
  if (!(path > 0)) return false
  return sampleProbeMean(regions, atlas, camera.clone().addScaledVector(ray, (near + path * 0.5) / distance), out)
}

/**
 * hazeKeep: the share of a surface's color kept at `distance` (u) by the Library's Beer-Lambert
 * blend: path = clamp(distance - near, 0, far - near), kept = exp(-density x path). 1 before
 * `near`, capped at exp(-density x (far - near)) past `far`.
 */
export function hazeKeep(density: number, near: number, far: number, distance: number, nearFade?: readonly [number, number]): number {
  const path = Math.min(Math.max(distance - near, 0), Math.max(far - near, 0))
  const d = (distance - near) / (far - near)
  const fade = nearFade && nearFade[1] > 0 ? Math.min(1, Math.max(0, (nearFade[0] - d) / nearFade[1])) : 0
  return 1 - (1 - Math.exp(-density * path)) * (1 - fade)
}

/**
 * naturalSpan: the stretch of distances from the camera (u) where the fog's natural ramp is above
 * 0, the only place the game injects the natural term (CONFIRMED, light-injection program
 * `7002eaff_compute.txt` 674-685 and 1153-1166: the ramp `naturalLightIntensityNear/Far` over
 * `naturalLightRangeNear..` is the lerp factor from color0 to color1, and the whole natural term
 * is skipped where it is <= 0; it does not scale the term). [0, Infinity) without a ramp.
 */
export function naturalSpan(ramp?: FogRamp): [number, number] {
  if (!ramp || !(ramp.far > ramp.near)) return [0, Infinity]
  const { from, to, near, far } = ramp
  if (from > 0 && to > 0) return [0, Infinity]
  if (from <= 0 && to <= 0) return [0, 0]
  // The ramp crosses 0 once between near and far.
  const zero = near + (0 - from) / (to - from) * (far - near)
  return from <= 0 ? [zero, Infinity] : [0, zero]
}

/**
 * hazeScatter: the share of the haze's light (its natural term: air probe x indirect, colors)
 * that reaches the eye from a surface at `distance` (u), the game's froxel integral in closed form:
 * S = integral of sigma x exp(-sigma x (t - near)) dt over the part of the path, from `near` to
 * the surface capped at `far`, where the natural ramp is above 0 (`naturalSpan`), times (1 - the
 * near fade). Without a ramp S = 1 - exp(-sigma x path). Recharge's ramp (0 -> 1 over 5..50 u)
 * leaves out the first 5 u of each ray only.
 */
export function hazeScatter(density: number, near: number, far: number, distance: number, ramp?: FogRamp, nearFade?: readonly [number, number]): number {
  const sigma = Math.max(density, 1e-6)
  const a = near
  const b = near + Math.min(Math.max(distance - near, 0), Math.max(far - near, 0))
  if (!(b > a)) return 0
  const d = (distance - near) / (far - near)
  const fade = nearFade && nearFade[1] > 0 ? Math.min(1, Math.max(0, (nearFade[0] - d) / nearFade[1])) : 0
  const [lo, hi] = naturalSpan(ramp)
  const p = Math.max(a, lo), q = Math.min(b, hi)
  if (!(q > p)) return 0
  return (Math.exp(-sigma * (p - a)) - Math.exp(-sigma * (q - a))) * (1 - fade)
}

/**
 * sunLightColor: the view's sun color for the game's sun color `game` (linear RGB), as the game
 * has it: pvSunIntensity = sun color x intensity x 2^ev (forward-sun-probe.md, 6bc4a85c), so the
 * color carries its own luminance. A Forge map's Sunlight color override (Origin's warm orange,
 * (1, 0.712, 0.410)) is the light's hue in game, not only the sun disc's. SUN_TINT when `game` is
 * null or black.
 * Until 2026-11-30 the color was rescaled to SUN_TINT's luminance, a leftover of the fitted sun
 * (68173018) that the move to game units kept: Breaker's (0.975, 0.533, 0.264) drew 1.51x too
 * bright on surfaces and in the volumetric haze (Library breaker-volumetric.md 65dcfcb6).
 */
export function sunLightColor(game: readonly [number, number, number] | null): THREE.Color {
  if (!game || !(game[0] + game[1] + game[2] > 0)) return new THREE.Color(SUN_TINT)
  return new THREE.Color().setRGB(game[0], game[1], game[2], THREE.LinearSRGBColorSpace)
}

/** farthestCorner: the distance from `center` to the farthest corner of `box`; 0 for an empty box. */
export function farthestCorner(box: THREE.Box3, center: THREE.Vector3): number {
  if (box.isEmpty()) return 0
  const dx = Math.max(Math.abs(box.min.x - center.x), Math.abs(box.max.x - center.x))
  const dy = Math.max(Math.abs(box.min.y - center.y), Math.abs(box.max.y - center.y))
  const dz = Math.max(Math.abs(box.min.z - center.z), Math.abs(box.max.z - center.z))
  return Math.hypot(dx, dy, dz)
}

/**
 * hazeDensity: the haze's density for a layer that reaches `reach` (u) from the play area's center,
 * the play area reaching `playReach` (its half diagonal). HAZE_DENSITY is the native maps' haze:
 * their world mesh is cut to the play area and a margin (mapmesh.FrameOf), and their variant layer
 * stays inside it. A layer that reaches further thins the haze in proportion, so its edge takes the
 * haze the play area's edge takes: a Forge map's own backdrop (cliffs and hills, 80 to 91% of the
 * placed surface area past 100 u on Origin, Fortress and Vacancy) drew as flat haze color (98% haze
 * at 100 u) where the game shows it sunlit.
 */
export function hazeDensity(playReach: number, reach: number): number {
  if (!(playReach > 0) || !(reach > playReach)) return HAZE_DENSITY
  return (HAZE_DENSITY * playReach) / reach
}

const guarded = new WeakSet<THREE.Material>()
const fogGuarded = new WeakSet<THREE.Material>()

/**
 * The level fog's uniforms (`graftLevelFog`), shared by every guarded map program: the values
 * are updated in place (`applyHaze`), so turning the Level haze setting on and off never
 * recompiles.
 */
/**
 * withoutHaze runs `run` with the scene's haze drawn as none, by uniforms only: three's fog at no
 * density (FogExp2) or pushed past any depth (Fog), and the level fog's switch off. `scene.fog`
 * stays, so the draw keeps the view's programs: setting it to null changed every program's key,
 * and a cold map compiled again, synchronously, for each such draw (Recharge, 2026-11-25 profile:
 * 34 s for the minimap image, 6 s for the probe captures).
 */
export function withoutHaze<T>(scene: THREE.Scene, run: () => T): T {
  const fog = scene.fog
  const levelFog = LEVEL_FOG_UNIFORMS.levelFogEnabled.value
  const density = fog instanceof THREE.FogExp2 ? fog.density : 0
  const span = fog instanceof THREE.Fog ? [fog.near, fog.far] : [0, 0]
  if (fog instanceof THREE.FogExp2) fog.density = 0
  if (fog instanceof THREE.Fog) { fog.near = 1e9; fog.far = 2e9 }
  LEVEL_FOG_UNIFORMS.levelFogEnabled.value = 0
  try {
    return withDepthFogOff(run)
  } finally {
    if (fog instanceof THREE.FogExp2) fog.density = density
    if (fog instanceof THREE.Fog) [fog.near, fog.far] = span
    LEVEL_FOG_UNIFORMS.levelFogEnabled.value = levelFog
  }
}

export const LEVEL_FOG_UNIFORMS = {
  levelFogDensity: { value: HAZE_DENSITY },
  levelFogNear: { value: 0 },
  levelFogFar: { value: 0 },
  levelFogColor: { value: new THREE.Color(HAZE_TINT) },
  /** 1: the level's Beer-Lambert blend; 0: three's own fog (FogExp2). */
  levelFogEnabled: { value: 0 },
  levelFogRamp: { value: new THREE.Vector4(0, 1, 1, 1) },
  levelFogColorA: { value: new THREE.Color(1, 1, 1) },
  levelFogColorB: { value: new THREE.Color(1, 1, 1) },
  levelFogNearFade: { value: new THREE.Vector2() },
  levelFogProbeTint: { value: new THREE.Color(1, 1, 1) },
  levelFogProbeScale: { value: 0 },
  /** The haze's flat ambient light (`hazeAmbientScale`), added to the light it scatters; 0 without one. */
  levelFogAmbient: { value: 0 },
  levelFogSkyAir: { value: new THREE.Vector3() },
  levelFogSkyOn: { value: 1 },
  /** The atlas texel of probe 0's mean (`BakedAtlas.means`); -1: none, the haze keeps levelFogColor. */
  levelFogMeans: { value: -1 },
  /** The light the haze scatters where no probe region covers: the sky's (hemisphere), fixed. */
  levelFogSkyColor: { value: new THREE.Color(HAZE_TINT) },
  uBakedIrr: { value: null as THREE.Texture | null },
  uBakedColumns: { value: 1 },
  uBakedCount: { value: 0 },
  uBaked: { value: packBakedRegions([]) },
  /** 1 while the volumetric pass marches the in-scatter (volumetric3d): surfaces keep only extinction. */
  levelFogMarched: { value: 0 },
}

/** The level fog's shared uniform objects, for the marched haze (volumetric3d) to read by reference. */
export function levelFogUniforms(): typeof LEVEL_FOG_UNIFORMS {
  return LEVEL_FOG_UNIFORMS
}

interface LevelFogSnapshot {
  enabled: boolean
  color: [number, number, number]
  density: number
  near: number
  far: number
  probe: [number, number, number] | null
  probeMeaning: string
  cell: number | null
  position: [number, number, number] | null
  bakedIntensity: number | null
  indirectIntensity: number | null
  /** The probe-mean-to-air-light factor the haze draws with (`hazeAirScale`), its footage factor included. */
  airScale: number | null
  nearFade: boolean
  opacityAt: Record<4 | 10 | 20 | 40, number>
  /** The share of the haze's light added at those distances (`hazeScatter`). */
  scatterAt: Record<4 | 10 | 20 | 40, number>
  volumetricScale: [number, number, number] | null
  volumetric: { on: boolean; lamps: number; scale: number }
}

declare global {
  interface Window { __it3dHazeSky?: { on: boolean }; __it3dLevelFog?: LevelFogSnapshot; __it3dMapSpecular?: ReturnType<typeof mapSpecularSnapshot> }
}

/**
 * graftLevelFog gives a fragment shader the level fog's uniforms and replaces its
 * level fog before tone mapping, and three's own fog_fragment at its original position otherwise (an include
 * cannot nest inside a runtime branch); the branch is a uniform, not a define, so switching the
 * setting does not recompile. A shader without the include (shadow passes, depth materials)
 * is left as is.
 */
function graftLevelFog(fragment: string): string {
  if (!fragment.includes('#include <fog_fragment>')) return fragment
  return fragment
    .replace(
      '#include <fog_pars_fragment>',
      `#include <fog_pars_fragment>
${mapTermGate('MAP_FOG_ON', 'uMapTermsB.y')}
uniform float levelFogDensity;
uniform float levelFogNear;
uniform float levelFogFar;
uniform vec3 levelFogColor;
uniform float levelFogEnabled;
uniform vec4 levelFogRamp;
uniform vec3 levelFogColorA;
uniform vec3 levelFogColorB;
uniform vec2 levelFogNearFade;
uniform vec3 levelFogProbeTint;
uniform float levelFogProbeScale;
uniform float levelFogAmbient;
uniform vec3 levelFogSkyAir;
uniform float levelFogSkyOn;
uniform float levelFogMeans;
uniform vec3 levelFogSkyColor;
uniform float levelFogMarched;
${DEPTH_FOG_PARS}
#ifndef BAKED_PROBE_UNIFORMS
#define BAKED_REGIONS ${MAX_REGIONS}
#define BAKED_ROWS ${BAKED_ROWS}
uniform sampler2D uBakedIrr;
uniform float uBakedColumns;
uniform int uBakedCount;
uniform vec4 uBaked[BAKED_REGIONS * BAKED_ROWS];
#endif
#ifdef USE_FOG
varying vec3 vLevelFogPosition;
// The natural term's share over [a, b] (hazeScatter): sigma x exp(-sigma (t - a)) integrated where
// the natural ramp (near, far, from, to) is above 0, the only place the game injects it.
float levelFogRampScatter(float sigma, float a, float b, vec4 ramp) {
  sigma = max(sigma, 1e-6);
  if (b <= a) return 0.0;
  float lo = 0.0, hi = 1e30;
  if (ramp.y > ramp.x && !(ramp.z > 0.0 && ramp.w > 0.0)) {
    if (ramp.z <= 0.0 && ramp.w <= 0.0) return 0.0;
    float zero = ramp.x + (0.0 - ramp.z) / (ramp.w - ramp.z) * (ramp.y - ramp.x);
    if (ramp.z <= 0.0) lo = zero; else hi = zero;
  }
  float p = max(a, lo), q = min(b, hi);
  if (q <= p) return 0.0;
  return exp(-sigma * (p - a)) - exp(-sigma * (q - a));
}
${LEVEL_FOG_AIR}
#endif`,
    )
    .replace(
      '#include <tonemapping_fragment>',
      `#ifdef USE_FOG
${DEPTH_FOG_BEGIN}
  // The fog start plane (depthFogPast, DEPTH_FOG_BEGIN) cuts this fog too: the game's one plane
  // gates the height and the volumetric fog together (0x140ac03c7, 0x140ac03e1).
  if (MAP_FOG_ON && levelFogEnabled > 0.5 && depthFogParams.w > 0.5 && depthFogPast) {
    // The game's froxel slices are view-depth planes from near to far (262d576b:584-623), the
    // composite fades by view depth (54a97903:490-512), while the light ramps read the ray's own
    // distance (262d576b:667-672, 860-884) and the extinction its length (7c94a8b3:291-307). So
    // the window [near, far] is in view depth and becomes ray distance [a, a + path] through
    // k = ray length / view depth.
    float levelFogDist = length(vLevelFogPosition);
    float levelFogZ = max(-vLevelFogPosition.z, 1e-4);
    float levelFogK = levelFogDist / levelFogZ;
    float levelFogA = levelFogNear * levelFogK;
    float levelFogPath = (clamp(levelFogZ, levelFogNear, max(levelFogFar, levelFogNear)) - levelFogNear) * levelFogK;
    float levelFogKept = exp(-levelFogDensity * levelFogPath);
    float levelFogD = (levelFogZ - levelFogNear) / (levelFogFar - levelFogNear);
    float levelFogFade = levelFogNearFade.y > 0.0 ? clamp((levelFogNearFade.x - levelFogD) / levelFogNearFade.y, 0.0, 1.0) : 0.0;
    levelFogKept = mix(levelFogKept, 1.0, levelFogFade);
    // Marched (volumetric3d): the pass adds the in-scatter slice by slice, as the game does; the
    // surface keeps only its extinction here.
    if (levelFogMarched < 0.5) {
    float levelFogT = mix(levelFogRamp.z, levelFogRamp.w, clamp((levelFogDist-levelFogRamp.x)/(levelFogRamp.y-levelFogRamp.x), 0.0, 1.0));
    // The flat ambient adds to the probe, sky and sun light 1:1, untinted (262d576b:3831-3833).
    vec3 fogLight = levelFogColor + vec3(levelFogAmbient);
    if (uBakedCount > 0 && levelFogMeans >= 0.0 && levelFogPath > 0.0) {
      // One sample at the path's midpoint, of a field continuous across cells and regions.
      vec3 rayWorld = (vec4(vLevelFogPosition, 0.0) * viewMatrix).xyz;
      vec3 samplePosition = cameraPosition + rayWorld * ((levelFogA + 0.5 * levelFogPath) / levelFogDist);
      vec3 air;
      float skyVis;
      float uncovered = levelFogAir(samplePosition, air, skyVis);
      air += levelFogSkyAir * levelFogSkyOn * skyVis;
      if (any(isnan(air)) || any(isinf(air))) { air = vec3(0.0); uncovered = 1.0; }
      // Where no region covers, the sky lights the haze (the game: its sky ambient cube).
      fogLight = air * levelFogProbeTint * levelFogProbeScale + uncovered * levelFogSkyColor + vec3(levelFogAmbient);
      levelFogT = mix(levelFogRamp.z, levelFogRamp.w, clamp((levelFogA + 0.5 * levelFogPath - levelFogRamp.x) / (levelFogRamp.y - levelFogRamp.x), 0.0, 1.0));
    }
    vec3 scatter = fogLight * mix(levelFogColorA, levelFogColorB, levelFogT);
    // The natural ramp gates the light the haze scatters (where it is above 0), not the extinction (hazeScatter).
    float levelFogScatter = levelFogRampScatter(levelFogDensity, levelFogA, levelFogA + levelFogPath, levelFogRamp) * (1.0 - levelFogFade);
    gl_FragColor.rgb = gl_FragColor.rgb * levelFogKept + scatter * levelFogScatter;
    } else {
    gl_FragColor.rgb *= levelFogKept;
    }
  }
${DEPTH_FOG_END}
#endif
#include <tonemapping_fragment>`,
    )
    .replace(
      '#include <fog_fragment>',
      `#ifdef USE_FOG
  if (MAP_FOG_ON && levelFogEnabled <= 0.5 && depthFogParams.w > 0.5) {
    #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
    #else
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    #endif
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
  }
#endif`,
    )
}

/**
 * LEVEL_FOG_AIR: the air light at a point (three frame), every region's probe means, trilinear
 * over the eight probes around it (buried ones left out), each region weighted by the game's
 * region edge and the same-priority groups blended by normalization, as the map's surfaces take
 * them (bakedLightShader bakedIrradiance; Library indirect-scale.md Round 4, e3685f08 lines
 * 933-970 and 983-1018). Returns the share no region covers. The game's volumetric fog reads its
 * air probes the same way (8 probes, trilinear; Library SOLVED.md 1933): no box or cell edge
 * shows. Shared by the material haze (graftLevelFog) and the marched haze (volumetric3d); it
 * reads uBakedIrr, uBaked, uBakedCount and levelFogMeans.
 */
export const LEVEL_FOG_AIR = `
// Region r's air probe light at point p; w = the game's region edge weight (Library
// indirect-scale.md Round 4, "region edge"; e3685f08 DXIL lines 983-1018): the product of six
// saturates on the bounds widened by the blend radius, scale 0.5 / radius per axis; vis = its sky
// visibility (each probe's sample squared, weighted as the light).
vec3 fogAirRegion(int r, vec3 p, out float w, out float vis) {
  vec4 row0 = uBaked[r * BAKED_ROWS];
  vec4 row1 = uBaked[r * BAKED_ROWS + 1];
  vec4 row2 = uBaked[r * BAKED_ROWS + 2];
  vec3 lo = row0.xyz, hi = row1.xyz, c = row2.xyz;
  // The 1e-4 floor: a zero blend radius is a hard edge (dividing by it gives NaN through clamp).
  vec2 b = max(vec2(row1.w, row2.w), vec2(1e-3));
  vec3 radius = max(vec3(b.x, b.x, b.y), vec3(1e-4));
  vec3 e = clamp((p - (lo - radius)) / (2.0 * radius), 0.0, 1.0) * clamp((hi + radius - p) / (2.0 * radius), 0.0, 1.0);
  w = e.x * e.y * e.z;
  vis = 0.0;
  if (w <= 0.0) return vec3(0.0);
  int width = textureSize(uBakedIrr, 0).x;
  vec3 spacing = (hi - lo) / c;
  vec3 last = c - 1.0;
  vec3 g = clamp((p - lo) / max(spacing, vec3(1e-4)) - 0.5, vec3(0.0), last);
  vec3 g0 = min(floor(g), max(c - 2.0, vec3(0.0)));
  vec3 f = g - g0;
  vec3 sum = vec3(0.0);
  float visSum = 0.0;
  float total = 0.0;
  for (int i = 0; i < 8; i++) {
    vec3 off = vec3(float(i & 1), float((i >> 1) & 1), float((i >> 2) & 1));
    vec3 q = min(g0 + off, last);
    int k = int(levelFogMeans + row0.w + q.x + c.x * (q.y + c.y * q.z));
    vec4 m = texelFetch(uBakedIrr, ivec2(k % width, k / width), 0);
    if (m.a <= 0.0) continue;
    vec3 tri = mix(1.0 - f, f, off);
    float t = tri.x * tri.y * tri.z;
    sum += t * m.rgb;
    visSum += t * max(m.a - 1.0, 0.0);
    total += t;
  }
  if (total < 1e-5) {
    w = 0.0;
    return vec3(0.0);
  }
  vis = visSum / total;
  return sum / total;
}
float levelFogAir(vec3 pThree, out vec3 air, out float skyVis) {
  vec3 p = vec3(pThree.x, -pThree.z, pThree.y);
  air = vec3(0.0);
  skyVis = 0.0;
  float rest = 1.0;
  // The game's same-priority compositing (Library indirect-scale.md Round 4; e3685f08 DXIL lines
  // 933-970): regions are packed highest priority first, so a group is the run of consecutive
  // regions sharing row3.z; each group sums its weights times the light and sky visibility,
  // normalizes by its weight sum above 1, and is composited front to back with the uncovered
  // share, stopping once the covered share reaches 1.
  for (int r = 0; r < BAKED_REGIONS; r++) {
    if (r >= uBakedCount || rest < 1e-3) break;
    float priority = uBaked[r * BAKED_ROWS + 3].z;
    float gw = 0.0;
    vec3 ge = vec3(0.0);
    float gv = 0.0;
    int groupSize = 0;
    for (int g = r; g < uBakedCount && uBaked[g * BAKED_ROWS + 3].z == priority; g++) {
      float w;
      float rv;
      vec3 e = fogAirRegion(g, p, w, rv);
      gw += w;
      ge += w * e;
      gv += w * rv;
      groupSize++;
    }
    if (gw > 1.0) { ge /= gw; gv /= gw; }
    air += rest * ge;
    skyVis += rest * gv;
    rest *= 1.0 - min(gw, 1.0);
    r += groupSize - 1; // the group had at least one region; step to the next priority
  }
  return rest;
}
`

/** Attach the same level fog to ordinary and layered materials. */
export function guardLevelFog(material: THREE.Material): void {
  if (fogGuarded.has(material)) return
  fogGuarded.add(material)
  const previous = material.onBeforeCompile
  const previousKey = material.customProgramCacheKey.bind(material)
  material.customProgramCacheKey = () => `${previousKey()}|level-fog4`
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    if (!shader.fragmentShader.includes('#include <fog_fragment>') || !shader.vertexShader.includes('#include <fog_vertex>')) return
    Object.assign(shader.uniforms, LEVEL_FOG_UNIFORMS, DEPTH_FOG_UNIFORMS)
    shader.vertexShader = shader.vertexShader
      .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\n#ifdef USE_FOG\nvarying vec3 vLevelFogPosition;\n#endif')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\n#ifdef USE_FOG\nvLevelFogPosition = mvPosition.xyz;\n#endif')
    shader.fragmentShader = graftLevelFog(shader.fragmentShader)
  }
}

/** The constant vertex normal given to surfaces whose GLB carries none (`giveFiniteNormal`). */
export const FINITE_NORMAL: readonly number[] = [0, 1, 0]

/**
 * giveFiniteNormal gives `material` a constant vertex normal (`FINITE_NORMAL`) for geometries
 * that carry no `normal` attribute (the map's GLB, and Spartan, armor and weapon GLBs built before
 * they carried the game's normals). Without it the attribute reads WebGL's generic vertex value,
 * (0, 0, 0) unless another program left something at that location: three's shadow pass
 * normalizes it (`shadowmap_vertex`, `shadowWorldNormal`), the sun's shadow coordinate becomes
 * NaN, and the sun's shadow test on that surface is undefined (the GPU's compiler decides: never
 * shadowed, or always shadowed). Shading never reads it: faceted rendering takes its normal from
 * screen-space derivatives, and the shadow's normal bias is zero, so any finite normal gives the
 * true shadow lookup.
 *
 * It never overrides a geometry's own normals: three binds a material's default attribute value
 * only for an attribute the geometry lacks (`WebGLBindingStates.setupVertexAttributes`), so a
 * material shared by geometries with and without normals is safe.
 */
export function giveFiniteNormal(material: THREE.Material): void {
  const withDefaults = material as THREE.Material & { defaultAttributeValues?: Record<string, readonly number[]> }
  withDefaults.defaultAttributeValues = { ...withDefaults.defaultAttributeValues, normal: FINITE_NORMAL }
}

/**
 * shadesFaceted: whether a model's surface is shaded per face (screen-space derivative normals)
 * rather than from its vertex normals. The tool writes the game's own vertex normals into the
 * Spartan, armor, attachment, first-person and weapon GLBs (himap `geometry_normales.go`); a GLB
 * built before that carries none and keeps the faceted look.
 */
export function shadesFaceted(geometry: THREE.BufferGeometry): boolean {
  return !geometry.hasAttribute('normal')
}

/**
 * guardMaterial prepares a map material for lighting.
 * - Constant vertex normal (`giveFiniteNormal`): the GLB carries none, and the missing attribute
 *   reads as (0, 0, 0), whose normalization yields NaN in the shadow coordinate. Faceted
 *   rendering derives its normals from screen-space derivatives, not this attribute.
 * - A non-finite pixel is written black: degenerate game triangles give a NaN faceted normal;
 *   invisible on screen, a few of them in the environment capture are enough to poison the
 *   whole prefilter, and so every reflection.
 * - The flat light of the top-down views (`topDownShade3d`), off outside them.
 * - Anisotropic filtering of its textures and specular antialiasing (`specularAA3d`).
 */
export function guardMaterial(material: THREE.Material | undefined): void {
  if (!material || guarded.has(material)) return
  guarded.add(material)
  giveFiniteNormal(material)
  filterAnisotropically(material)
  guardLevelFog(material)
  const previous = material.onBeforeCompile
  const previousKey = material.customProgramCacheKey.bind(material)
  material.customProgramCacheKey = () => `${previousKey()}|guard-specaa2`
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    graftTopShade(shader)
    // The light terms diagnostic's IBL specular (lightTerms3d) on a lit material without baked light.
    if (shader.fragmentShader.includes('#include <lights_fragment_maps>')) {
      Object.assign(shader.uniforms, { uTermIblSpecular: LIGHT_TERM_UNIFORMS.uTermIblSpecular })
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>${LIGHT_TERM_FILL_PARS}`)
        .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>${LIGHT_TERM_FILL_APPLY}`)
    }
    shader.fragmentShader = specularAntialias(shader.fragmentShader).replace(
      '#include <dithering_fragment>',
      '#include <dithering_fragment>\nif (any(isnan(gl_FragColor)) || any(isinf(gl_FragColor))) gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);',
    )
  }
}

export class Lighting {
  readonly sun: THREE.DirectionalLight
  /** The action's brief flashes (muzzles, detonations), a fixed set of lights (`flash3d`). */
  readonly flashes: FlashLights
  private readonly hemi: THREE.HemisphereLight
  private readonly haze = new THREE.FogExp2(HAZE_TINT, HAZE_DENSITY)
  private readonly box = new THREE.Box3()
  /** A point's box, for `probeAt` (a probe at the point, not at a surface's box). */
  private readonly pointBox = new THREE.Box3()
  private probes: THREE.Texture[] = []
  /**
   * The level's own reflection cube maps (`gameReflections3d`), prefiltered, in the order the
   * surfaces' probe indices name them (`meshReflectionProbe`). A surface that names one takes it in
   * place of a captured probe.
   */
  private gameProbes: (THREE.Texture | null)[] = []
  /** The probes' capture points (three.js frame), in the order of `probes`. */
  private spots: THREE.Vector3[] = []
  /** Each map material's probe (copies per probe included). */
  private readonly envOf = new Map<THREE.MeshStandardMaterial, THREE.Texture>()
  /**
   * The probe atlas: one 2D texture holding every probe's PMREM image as a tile (`probeAtlas3d`),
   * the map materials' `envMap` instead of the per-probe textures. The per-material tile uniforms
   * steer the existing `sampler2D envMap` into the tile, so no shader gains a sampler (the
   * layered-surface programs already hold all 16 texture units; a `sampler2DArray` failed the
   * link and took the map down). The originals stay live: players, effects and the Spartans read
   * them, and the tiles are re-copied in place on a recapture.
   */
  private probeAtlas: ProbeAtlas | null = null
  private preparedMap: {
    surfaces: readonly THREE.Mesh[]
    reflections: readonly (THREE.Texture | null)[]
    materials: Set<THREE.MeshStandardMaterial>
  } | null = null
  /** Each probe texture's tile in the atlas (absent: the atlas is off or failed). */
  private readonly probeTileOf = new Map<THREE.Texture, number>()
  /**
   * The nearest-probe-in-shader switch (`window.__it3dProbeNearest !== false`), read once per
   * `captureProbes`; effective only while the atlas is healthy. A/B: set the window value,
   * re-capture.
   */
  private probeNearestSwitch = true
  /**
   * The level-probe rows switch (`window.__it3dProbeLevelRows !== false`), read once per
   * `captureProbes`: a merged layered surface reads its level probe's slot from its row
   * (`layeredMerge3d`), so one copy per source serves every probe. Effective with the nearest path.
   */
  private probeLevelRowsSwitch = true
  /** The level probes' world positions (`captureProbes`), aligned with `gameProbes`. */
  private gameProbePlaces: readonly (THREE.Vector3 | null)[] = []
  /** The level probes' Cubemap Volumes (`captureProbes`), aligned with `gameProbes`. */
  private gameProbeVolumes: readonly (ReflectionVolume | null)[] = []
  /** The level's deferred reflection settings (cfxs), null without them (`captureProbes`). */
  private deferredReflections: DeferredReflectionSettings | null = null
  /** A Forge map's Reflection Volumes captured as its level probes (`captureProbes`); empty on a native map. */
  private forgeVolumes: readonly ReflectionVolume[] = []
  /**
   * True on a Forge map with no Reflection Volume (and, as every Forge canvas, no Cubemap Volume)
   * whose global cube loaded (`captureProbes`): its one "captured" probe is that cube, prefiltered,
   * reflected as the game does it, undimmed and masked by sky visibility squared (`setGlobalCubeMask`).
   */
  private globalCubeOnly = false
  /** The perf toggle `probeVolumes` (`setProbeVolumes`). */
  private probeVolumesOn = true
  /**
   * The one-per-source copies that serve EVERY captured probe (`NEAREST_SLOT`: the fragment
   * picks the nearest from the atlas's spots table), instead of one copy per probe.
   */
  private readonly nearestMaterials = new Set<THREE.MeshStandardMaterial>()
  /** Each probe texture's level-reflection flag (1: the level's own cube, 0: captured). */
  private readonly probeLevelOf = new Map<THREE.Texture, number>()
  /** The table slot values held out while a capture runs (`withCaptureState`). */
  private captureHeld: { slot: number; intensity: number }[] = []
  /** The black stand-in probe of a first capture (`blankProbe`). */
  private mapSurfaces: readonly THREE.Mesh[] = []
  private readonly specularSnapshot = () => mapSpecularSnapshot(this.mapSurfaces, this.gameProbes, this.baked?.specularFromLamps ?? false)
  private readonly copies: THREE.Material[] = []
  private shadows = true
  private reflections = true
  private shadowFrame = Number.NaN
  private baked: BakedLight | null = null
  private gameLight = true
  private readonly hazeSamplePosition = new THREE.Vector3(Infinity, Infinity, Infinity)
  private readonly hazeProbe = new THREE.Color()
  private readonly hazeTarget = new THREE.Color()
  private hazeCell = -2
  private hazeHasSample = false
  private hazeTime = 0
  /** The level exposure setting (`Look3d.levelExposure`), and the map's exposure in stops. */
  private levelExposure = false
  private gameGrade = false
  private levelStops: number | null = null
  /** The level's own fog (`levelFogOf`); null when the mesh publishes none. */
  private levelFog: LevelFog | null = null
  /** The drawer's Level haze setting (`Look3d.levelHaze`). */
  private levelHazeOn = false
  /** The haze's thinning (the layer's reach over the play area's, `fitHaze`); 1 without a layer. */
  private hazeThin = 1
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  volumetricStatus: () => { on: boolean; lamps: number; scale: number } = () => ({ on: false, lamps: 0, scale: 0 })
  private readonly fogSnapshot = (): LevelFogSnapshot => {
    const color = LEVEL_FOG_UNIFORMS.levelFogColor.value
    return {
      enabled: this.levelHazeOn && this.levelFog !== null,
      color: [color.r, color.g, color.b],
      density: LEVEL_FOG_UNIFORMS.levelFogDensity.value,
      near: LEVEL_FOG_UNIFORMS.levelFogNear.value,
      far: LEVEL_FOG_UNIFORMS.levelFogFar.value,
      probe: this.hazeHasSample ? [this.hazeProbe.r, this.hazeProbe.g, this.hazeProbe.b] : null,
      probeMeaning: 'camera-cell mean used for fallback; rendered fog samples the path midpoint',
      cell: this.hazeCell === -2 ? null : this.hazeCell,
      position: Number.isFinite(this.hazeSamplePosition.x) ? [this.hazeSamplePosition.x, -this.hazeSamplePosition.z, this.hazeSamplePosition.y] : null,
      bakedIntensity: this.baked?.intensity ?? null,
      indirectIntensity: this.levelFog?.indirectIntensity ?? null,
      airScale: this.levelFog && this.baked ? hazeAirScale(this.baked.intensity, this.levelFog.indirectIntensity) : null,
      nearFade: !!this.levelFog?.nearFade,
      opacityAt: Object.fromEntries([4, 10, 20, 40].map(d => [d, this.levelFog ? 1 - hazeKeep(this.levelFog.density, this.levelFog.near, this.levelFog.far, d, this.levelFog.nearFade) : 0])) as LevelFogSnapshot['opacityAt'],
      scatterAt: Object.fromEntries([4, 10, 20, 40].map(d => [d, this.levelFog ? hazeScatter(this.levelFog.density, this.levelFog.near, this.levelFog.far, d, this.levelFog.naturalRamp, this.levelFog.nearFade) : 0])) as LevelFogSnapshot['scatterAt'],
      volumetric: this.volumetricStatus(),
      volumetricScale: this.levelFog ? this.levelFog.tint.map(c => c * this.levelFog!.density * this.levelFog!.lightIntensity) as [number, number, number] : null,
    }
  }
  /** The static map's casters, kept; what moves is redrawn over them (shadowSplit3d). */
  readonly split: ShadowSplit
  /** Off: the shadow map is no longer updated (it keeps its last state), for A/B measurements. */
  shadowUpdates = true

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    this.renderer = renderer
    this.scene = scene
    LEVEL_FOG_UNIFORMS.levelFogSkyOn.value = 1
    if (typeof window !== 'undefined') {
      const setSky = (on: boolean) => {
        LEVEL_FOG_UNIFORMS.levelFogSkyOn.value = on ? 1 : 0
        this.hazeCell = -2
        if (Number.isFinite(this.hazeSamplePosition.x)) {
          this.updateHazeLight(this.hazeSamplePosition.clone(), this.hazeTime)
          LEVEL_FOG_UNIFORMS.levelFogColor.value.copy(this.hazeTarget)
          this.haze.color.copy(this.hazeTarget)
        }
      }
      const control = { get on() { return LEVEL_FOG_UNIFORMS.levelFogSkyOn.value > 0.5 }, set on(v: boolean) { setSky(v) } }
      Object.defineProperty(window, '__it3dHazeSky', { configurable: true, get: () => control, set: (v: { on: boolean }) => setSky(v.on) })
    }
    if (typeof window !== 'undefined') Object.defineProperty(window, '__it3dLevelFog', { configurable: true, get: this.fogSnapshot })
    if (typeof window !== 'undefined') Object.defineProperty(window, '__it3dMapSpecular', { configurable: true, get: this.specularSnapshot })
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = EXPOSURE
    scene.environmentIntensity = 1
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.shadowMap.autoUpdate = false
    // Both seen by the after-occlusion pass too (`seenAfterAo`: one light set for every pass).
    // The hemisphere light (LevelUp's fill, by eye, no counterpart in the game) lights only what has
    // no baked light: a material the baked graft covers replaces it (FRAGMENT_APPLY). It remains for
    // the game light switched off, a map without probes or lamps, and the level fog's color.
    this.hemi = seenAfterAo(new THREE.HemisphereLight(SKY_TINT, GROUND_TINT, HEMI_INTENSITY))
    this.sun = seenAfterAo(new THREE.DirectionalLight(SUN_TINT, SUN_FALLBACK_INTENSITY * Math.PI))
    this.sun.castShadow = true
    // The map's shadow meshes live on their own layer, seen by the shadow pass alone. three's shadow
    // pass tests casters against the view camera, not this one: ShadowSplit enables the layer on
    // the view camera for the pass (shadowSplit3d). Kept here for any culling that reads it.
    this.sun.shadow.camera.layers.enable(SHADOW_PROXY_LAYER)
    this.sun.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE)
    this.sun.shadow.bias = SHADOW_BIAS
    scene.add(this.hemi, this.sun, this.sun.target)
    this.split = new ShadowSplit(renderer, scene, this.sun)
    scene.fog = this.haze
    // Before any compilation: the number of lights enters the shader programs.
    this.flashes = new FlashLights(scene)
  }

  /**
   * fit bounds the shadow camera to `box` (three.js frame). A map carries distant scenery over
   * thousands of units: the box is the play area's, not the mesh's.
   */
  fit(box: THREE.Box3): void {
    this.box.copy(box)
    this.box.getCenter(this.sun.target.position)
  }

  /**
   * setGameSunIntensity gives the sun the map's published game intensity (the dwsg sun intensity,
   * ev 0 until the map format carries it): three.js's = game x 2^ev x pi (fact 2, 4). A map that
   * publishes none keeps Recharge's 9 (INFERRED fallback).
   */
  setGameSunIntensity(gameIntensity: number | null): void {
    this.sunBase = (gameIntensity ?? SUN_FALLBACK_INTENSITY) * Math.PI
    this.sun.intensity = this.sunBase * this.termSun
  }

  /** The sun's intensity before the light terms diagnostic's multiplier. */
  private sunBase = SUN_FALLBACK_INTENSITY * Math.PI
  /** The tone-mapping exposure before the light terms diagnostic's multiplier. */
  private exposureBase = EXPOSURE
  private termSun = 1
  private termExposure = 1

  /** Every write of the view's exposure: the base value, times the diagnostic's exposure term. */
  private setExposure(value: number): void {
    this.exposureBase = value
    this.renderer.toneMappingExposure = value * this.termExposure
  }

  /**
   * applyLightTerms reads the light terms diagnostic (`window.__it3dLightTerms`, lightTerms3d) once
   * per rendered frame: the shared shader uniforms (sky, bounce, IBL specular, fog), the sun's intensity
   * and the exposure. All 1 by default, so the frame is unchanged.
   */
  applyLightTerms(): void {
    const t = syncLightTerms()
    this.termSun = t.sun
    this.termExposure = t.exposure
    this.sun.intensity = this.sunBase * t.sun
    this.renderer.toneMappingExposure = this.exposureBase * t.exposure
  }

  /**
   * setLevelExposure keeps the level's camera exposure (stops, `levelExposureStops`; null: none)
   * and applies it when the level exposure setting is on (`applyExposure`).
   */
  setLevelExposure(stops: number | null): void {
    this.levelStops = stops
    this.applyExposure()
  }

  setGameGrade(on: boolean): void {
    this.gameGrade = on
    this.applyExposure()
  }

  /**
   * layerViewExposure: the fixed exposure of the layer view diagnostic's flat views (layerView3d),
   * the view's own with the level exposure off (`applyExposure` at no stops).
   */
  layerViewExposure(): number {
    return this.gameGrade ? 1.97 : levelAcesExposure(null)
  }

  /** Recharge's +1 stop is already included in the lighting calibration. */
  private applyExposure(): void {
    const stops = this.levelExposure ? this.levelStops : null
    // Inferred: 1.97 matches Recharge's LUT to tuned ACES at 0.18 gray when exposure is off.
    this.setExposure(this.gameGrade ? (stops === null ? 1.97 : 2 ** stops) : levelAcesExposure(stops))
  }

  /**
   * The game's auto exposure drives this view whenever the level exposure is on, with or without the
   * level's own grade (a map with no LUT, such as the Forge canvas fo09_academy, still auto-exposes:
   * Jordan, 2026-11-30).
   */
  get autoExposureActive(): boolean {
    return this.levelExposure && this.baked !== null
  }

  /**
   * setAutoExposure gives this frame the auto exposure's multiplier (`autoExposure3d`, 2^stops);
   * null keeps the level's fixed stops. Only while `autoExposureActive`. Without the level grade
   * the stops go through the ACES calibration the fixed stops use (`levelAcesExposure`).
   */
  setAutoExposure(multiplier: number | null): void {
    if (!this.autoExposureActive) return
    if (multiplier === null) this.applyExposure()
    else this.setExposure(this.gameGrade ? multiplier : levelAcesExposure(Math.log2(multiplier)))
  }

  /**
   * setLightingOnly switches the baked-light materials to the lighting-only image (the meter's
   * pass), and the see-through glows to their light's luminance for it (`emitterMeter3d`).
   */
  setLightingOnly(on: boolean): void {
    this.baked?.setLightingOnly(on)
    setMeterPass(on)
  }

  /** setSunColor gives the sun the game's sun color (`sunLightColor`); null keeps SUN_TINT. */
  setSunColor(game: readonly [number, number, number] | null, baked = false): void {
    if (baked && game) this.sun.color.setRGB(...game, THREE.LinearSRGBColorSpace)
    else this.sun.color.copy(sunLightColor(game))
  }

  /** setLevelFog takes the map's own fog (`levelFogOf`); null keeps the constant haze. */
  setLevelFog(fog: LevelFog | null): void {
    this.levelFog = fog
    this.hazeHasSample = false
    this.hazeCell = -2
    this.applyHaze()
  }

  /** setLevelHaze turns the level haze setting (`Look3d.levelHaze`) on or off. */
  setLevelHaze(on: boolean): void {
    this.levelHazeOn = on
    this.hazeHasSample = false
    this.hazeCell = -2
    this.applyHaze()
  }

  /**
   * applyHaze gives the map materials (`graftLevelFog`'s uniforms) the level's Beer-Lambert
   * blend when the Level haze setting is on and the map has a fog, the constant haze to the
   * shared FogExp2 for materials without the level fog graft.
   */
  private applyHaze(): void {
    const on = this.levelHazeOn && this.levelFog !== null
    const v = levelHaze(this.levelFog, on, this.hazeThin)
    if (on) {
      const fog = this.levelFog as LevelFog
      const useRamp = !!(fog.naturalRamp && fog.colorA && fog.colorB)
      const tint: [number, number, number] = useRamp ? [1, 1, 1] : fog.tint
      LEVEL_FOG_UNIFORMS.levelFogProbeTint.value.setRGB(...tint, THREE.LinearSRGBColorSpace)
      LEVEL_FOG_UNIFORMS.levelFogProbeScale.value = hazeAirScale(this.baked?.intensity ?? 0, fog.indirectIntensity)
      LEVEL_FOG_UNIFORMS.levelFogAmbient.value = hazeAmbientScale(this.baked?.intensity ?? Math.PI, fog.ambientIntensity ?? 0)
      // The natural ramp gates the haze (hazeScatter) whether or not the level gives two colors.
      const ramp = fog.naturalRamp ?? { near: 0, far: 1, from: 1, to: 1 }
      LEVEL_FOG_UNIFORMS.levelFogRamp.value.set(ramp.near, ramp.far, ramp.from, ramp.to)
      LEVEL_FOG_UNIFORMS.levelFogColorA.value.setRGB(...(useRamp ? fog.colorA! : [1, 1, 1] as [number, number, number]), THREE.LinearSRGBColorSpace)
      LEVEL_FOG_UNIFORMS.levelFogColorB.value.setRGB(...(useRamp ? fog.colorB! : [1, 1, 1] as [number, number, number]), THREE.LinearSRGBColorSpace)
      LEVEL_FOG_UNIFORMS.levelFogNearFade.value.set(...(fog.nearFade ?? [0, 0]))
      const rgb = (c: THREE.Color) => [c.r, c.g, c.b] as [number, number, number]
      const color = levelFogColor(tint, rgb(this.hemi.color), rgb(this.hemi.groundColor), this.hemi.intensity, fogIndirect(fog.indirectIntensity))
      LEVEL_FOG_UNIFORMS.levelFogSkyColor.value.setRGB(color[0], color[1], color[2], THREE.LinearSRGBColorSpace)
      if (this.hazeHasSample && this.baked) {
        const scale = hazeAirScale(this.baked.intensity, fog.indirectIntensity)
        color[0] = tint[0] * this.hazeProbe.r * scale
        color[1] = tint[1] * this.hazeProbe.g * scale
        color[2] = tint[2] * this.hazeProbe.b * scale
      }
      this.hazeTarget.setRGB(color[0], color[1], color[2], THREE.LinearSRGBColorSpace)
      LEVEL_FOG_UNIFORMS.levelFogDensity.value = v.density * fogDensityScale(fog)
      LEVEL_FOG_UNIFORMS.levelFogNear.value = fog.near
      LEVEL_FOG_UNIFORMS.levelFogFar.value = fog.far
      LEVEL_FOG_UNIFORMS.levelFogColor.value.setRGB(color[0], color[1], color[2], THREE.LinearSRGBColorSpace)
      LEVEL_FOG_UNIFORMS.levelFogEnabled.value = 1
      // INFERRED: effects without the graft keep FogExp2; half the level's density is an approximation.
      this.haze.color.setRGB(color[0], color[1], color[2], THREE.LinearSRGBColorSpace)
      this.haze.density = v.density / 2
      return
    }
    LEVEL_FOG_UNIFORMS.levelFogEnabled.value = 0
    this.haze.color.setRGB(v.tint[0], v.tint[1], v.tint[2], THREE.LinearSRGBColorSpace)
    this.haze.density = v.density
  }

  /** Update the level haze from the camera's cell, easing changes on the wall clock. */
  updateHazeLight(position: THREE.Vector3, now: number): void {
    if (!this.levelHazeOn || !this.levelFog || !this.baked || !this.baked.regions.length) return
    const cell = probeCell(this.baked.regions, position)
    if (cell !== this.hazeCell || this.hazeSamplePosition.distanceToSquared(position) > 1) {
      this.hazeCell = cell
      this.hazeSamplePosition.copy(position)
      this.hazeHasSample = sampleProbeMean(this.baked.regions, this.baked.atlas, position, this.hazeProbe)
      if (this.hazeHasSample && LEVEL_FOG_UNIFORMS.levelFogSkyOn.value > 0.5) {
        const sky = this.baked.skyAir.clone().multiplyScalar(hazeSkyVisibility(this.baked.regions, this.baked.atlas, position))
        this.hazeProbe.r += sky.x; this.hazeProbe.g += sky.y; this.hazeProbe.b += sky.z
      }
      const fog = this.levelFog
      const tint: [number, number, number] = fog.naturalRamp && fog.colorA && fog.colorB ? [1, 1, 1] : fog.tint
      if (this.hazeHasSample) {
        const k = hazeAirScale(this.baked.intensity, fog.indirectIntensity)
        this.hazeTarget.setRGB(tint[0] * this.hazeProbe.r * k, tint[1] * this.hazeProbe.g * k, tint[2] * this.hazeProbe.b * k, THREE.LinearSRGBColorSpace)
      } else {
        const c = levelFogColor(tint, [this.hemi.color.r, this.hemi.color.g, this.hemi.color.b], [this.hemi.groundColor.r, this.hemi.groundColor.g, this.hemi.groundColor.b], this.hemi.intensity, fogIndirect(fog.indirectIntensity))
        this.hazeTarget.setRGB(...c, THREE.LinearSRGBColorSpace)
      }
    }
    const alpha = this.hazeTime ? 1 - Math.exp(-Math.max(0, now - this.hazeTime) / 250) : 1
    this.hazeTime = now
    LEVEL_FOG_UNIFORMS.levelFogColor.value.lerp(this.hazeTarget, alpha)
    this.haze.color.copy(LEVEL_FOG_UNIFORMS.levelFogColor.value)
  }

  /** fitHaze thins the fallback haze for a layer reaching beyond the play area. */
  fitHaze(playReach: number, reach: number): void {
    this.hazeThin = playReach > 0 && reach > playReach ? playReach / reach : 1
    this.applyHaze()
  }

  /** setSkyColor gives the hemisphere light a Forge variant's sky color (linear); null keeps SKY_TINT. */
  setSkyColor(game: readonly [number, number, number] | null): void {
    if (game) this.hemi.color.setRGB(...game, THREE.LinearSRGBColorSpace)
    else this.hemi.color.setHex(SKY_TINT)
    // The level fog's color scatters the hemisphere light: it follows its color.
    this.applyHaze()
  }

  /** The haze's current density (per u). */
  get hazeDensity(): number { return this.haze.density }

  /**
   * setSun orients the sun (azimuth from +X toward -Z, elevation, in degrees) and reframes its
   * shadow camera on the play area's corners as seen from it.
   */
  setSun(azDeg: number, elDeg: number): void {
    const az = THREE.MathUtils.degToRad(azDeg)
    const el = THREE.MathUtils.degToRad(elDeg)
    const dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), -Math.cos(el) * Math.sin(az))
    // The Bruneton haze's sun (DWSSkySunDirection) follows the drawn sun.
    ATMO_UNIFORMS.atmoSun.value.copy(dir)
    const center = this.sun.target.position
    const radius = this.box.getSize(new THREE.Vector3()).length() / 2
    this.sun.position.copy(center).addScaledVector(dir, radius * 1.5)
    this.sun.updateMatrixWorld()
    this.sun.target.updateMatrixWorld()
    const cam = this.sun.shadow.camera
    cam.position.copy(this.sun.position)
    cam.lookAt(center)
    cam.updateMatrixWorld()
    const view = cam.matrixWorldInverse
    const lo = new THREE.Vector3(Infinity, Infinity, Infinity)
    const hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity)
    const { min, max } = this.box
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(view)
      lo.min(p)
      hi.max(p)
    }
    // Near, toward the sun: whatever extends past the box toward it (tall scenery) still casts its shadow.
    Object.assign(cam, { left: lo.x, right: hi.x, bottom: lo.y, top: hi.y, near: 0.1, far: -lo.z })
    cam.updateProjectionMatrix()
    this.split.invalidate()
    this.renderer.shadowMap.needsUpdate = true
  }

  /**
   * For the first compile only, give native maps the same atlas height and table
   * count as the final view. Keep the original meshes and material identities
   * through capture. No placeholder is owned, disposed or used as a map key.
   */
  prepareMapProbes(eyes: readonly THREE.Vector3[], model: Pick<MapModel, 'surfaces' | 'reflections' | 'reflectionPlaces' | 'reflectionVolumes' | 'forgeProbeBake' | 'forgeReflectionVolumes'>): void {
    if (!this.reflections || !eyes.length || model.forgeProbeBake || model.forgeReflectionVolumes.length ||
        !model.reflections.some(Boolean) || this.probes.length || this.preparedMap ||
        (typeof window !== 'undefined' && window.__it3dProbeAtlas === false) || !probeAtlasGraftReady()) return
    const materials = new Set<THREE.MeshStandardMaterial>()
    for (const { material } of model.surfaces) {
      if (material instanceof THREE.MeshStandardMaterial && bakedLightOf(material)) materials.add(material)
    }
    if (!materials.size) return
    this.spots = chooseProbes(eyes, Math.min(PROBE_MAX, PROBE_SPOTS), PROBE_SPACING)
    if (!this.spots.length) return
    this.preparedMap = { surfaces: model.surfaces, reflections: model.reflections, materials }
    this.gameProbePlaces = model.reflectionPlaces
    this.gameProbeVolumes = model.reflectionVolumes
    this.gameProbes = buildReflectionCubes(model.reflections, this.renderer)
    if (!this.gameProbes.some(Boolean)) return
    this.buildProbeAtlas(this.blankProbe())
  }

  /** Release early allocations on a cancelled load. The blank belongs to the renderer. */
  cancelPreparedMap(): void {
    if (!this.preparedMap) return
    this.preparedMap = null
    if (this.probeAtlas && liveProbeAtlas() === this.probeAtlas) {
      setLiveProbeAtlas(null)
      fillProbeVolumes(null, null)
    }
    this.probeAtlas?.dispose()
    this.probeAtlas = null
    this.probeTileOf.clear()
    this.probeLevelOf.clear()
    for (const t of this.gameProbes) t?.dispose()
    this.gameProbes = []
    this.spots = []
  }

  /** Replace the repeated black tile by index, after every face has been captured. */
  private finishPreparedAtlas(atlas: ProbeAtlas): void {
    const first = this.gameProbes.length
    this.probes.forEach((probe, i) => {
      atlas.write(this.renderer, first + i, probe)
      this.probeTileOf.set(probe, first + i)
      this.probeLevelOf.set(probe, 0)
    })
  }

  /**
   * captureProbes captures the map as a cube from played points (`eyes`, at eye height) and
   * gives each triangle of `meshes` the nearest probe. A material shared by surfaces with
   * different probes is copied per probe. `reflections`: the level's own cube map strips
   * (`MapModel.reflections`), prefiltered here; a surface naming one takes it in place of a
   * captured probe. Call once, before placing players. Returns the number of captured probes.
   * `globalCube`: a Forge map's global cube (`MapModel.globalCube`, null on a native map). With no
   * Reflection Volume placed, the game's deferred reflection pass has W = 0 on every pixel and fills
   * it all with that cube times ccApplySkyvis (1) x skyvis^2, tint (1, 1, 1) x 1 on fo11_blank
   * (Library forge-reflections.md, exe chain CONFIRMED, tag offsets INFERRED): it never reflects a
   * picture of the lit room. Then the single probe is that cube (`globalCubeOnly`), not a capture.
   */
  captureProbes(eyes: readonly THREE.Vector3[], meshes: readonly THREE.Mesh[], reflections: readonly (THREE.Texture | null)[] = [], places: readonly (THREE.Vector3 | null)[] = [], volumes: readonly (ReflectionVolume | null)[] = [], deferred: DeferredReflectionSettings | null = null, forge: readonly ReflectionVolume[] = [], globalCube: THREE.CubeTexture | null = null, globalCubeReferenced = true): number {
    this.nearestMaterials.clear()
    // A Forge map publishes no cube (cubemap.blob 404s): the game renders one per placed
    // Reflection Volume at load (Library forge-cubemap-blob.md). Those volumes become the level
    // probes, captured here (`captureForge`) and again once the variant's objects are placed
    // (`recaptureProbes`), so the per-pixel volume blend (probeAtlas3d ATLAS_VOLUME_FUNCTIONS:
    // box parallax, blend distance) weighs them exactly as a native map's; the captured spots stay
    // the fill outside every volume. Only when the map has no level probes of its own.
    this.forgeVolumes = reflections.length === 0 ? forge.slice(0, FORGE_VOLUME_MAX) : []
    this.gameProbePlaces = this.forgeVolumes.length > 0 ? this.forgeVolumes.map(forgeCapturePoint) : places
    this.gameProbeVolumes = this.forgeVolumes.length > 0 ? this.forgeVolumes : volumes
    this.deferredReflections = deferred
    // Without the level's block the reflection keeps its scale (1, first person included).
    setDeferredReflection(deferred?.intensity ?? 1, deferred?.intensityFirstPerson ?? 1, deferred?.fadeToCubemap ?? 0)
    // The share no Cubemap Volume covers (probeAtlas3d `setUncoveredFill`): the game fills it with
    // the global cube, so a level that names none (Live Fire) reflects nothing there. A Forge map's
    // global cube (`globalCube`) counts as named.
    setUncoveredFill(globalCube !== null || globalCubeReferenced)
    this.probeNearestSwitch = typeof window === 'undefined' ? true : window.__it3dProbeNearest !== false
    this.probeLevelRowsSwitch = typeof window === 'undefined' ? true : window.__it3dProbeLevelRows !== false
    if (this.preparedMap && (this.preparedMap.surfaces !== meshes || this.preparedMap.reflections !== reflections || !this.reflections)) this.cancelPreparedMap()
    if (!this.preparedMap) {
      for (const t of this.gameProbes) t?.dispose()
      this.gameProbes = buildReflectionCubes(reflections, this.renderer)
    }
    this.globalCubeOnly = globalCube !== null && reflections.length === 0 && this.forgeVolumes.length === 0
    setGlobalCubeMask(this.globalCubeOnly)
    if (this.globalCubeOnly) {
      // One spot, one probe: the global cube prefiltered (the level cubes' generator). Every path
      // (per material, nearest, a merged row, players) lands on it.
      this.spots = chooseProbes(eyes, 1, PROBE_SPACING)
      const cube = this.spots.length > 0 ? buildReflectionCubes([globalCube], this.renderer)[0] : null
      this.probes = cube ? [cube] : []
    } else {
      // The shader's spots table is fixed at PROBE_SPOTS: the capture never places more.
      if (!this.preparedMap) this.spots = chooseProbes(eyes, Math.min(PROBE_MAX, PROBE_SPOTS), PROBE_SPACING)
      this.probes = this.captureAll()
    }
    if (this.probes.length === 0) return 0
    if (this.forgeVolumes.length > 0) this.gameProbes = this.captureForge()
    if (this.preparedMap && this.probeAtlas && liveProbeAtlas() === this.probeAtlas) {
      this.finishPreparedAtlas(this.probeAtlas)
    } else {
      this.buildProbeAtlas()
    }
    this.preparedMap = null
    this.assignProbes(meshes)
    this.applyReflections()
    return this.probes.length
  }

  /**
   * buildProbeAtlas tiles every probe (the captured ones and the level's own) into the one 2D
   * texture the map materials sample instead of the per-probe copies. Built only when every
   * probe is a CubeUV texture with a valid image and the tiles fit: anything else (and
   * `window.__it3dProbeAtlas === false`) keeps the originals. `recaptureProbes` re-copies the
   * captured probes into the same tiles (same count, same sizes: the layout does not move).
   */
  private buildProbeAtlas(blank?: THREE.Texture): void {
    const captured = blank ? this.spots.map(() => blank) : this.probes
    this.probeTileOf.clear()
    this.probeLevelOf.clear()
    setLiveProbeAtlas(null)
    if (this.probeAtlas) { this.probeAtlas.dispose(); this.probeAtlas = null }
    const usable = (t: THREE.Texture | null): t is THREE.Texture => t !== null && t.mapping === THREE.CubeUVReflectionMapping && !!(t.image as { width?: number })?.width
    if (!captured.every(usable) || !this.gameProbes.every((t) => t === null || usable(t))) return
    // Never bind the atlas without the full graft (a refused rewrite compiles three's CUBEUV
    // defines for a non-PMREM image: the program fails).
    if (!probeAtlasGraftReady()) { console.warn('[probe-atlas] a graft rewrite is unavailable; the map keeps its own probe textures'); return }
    // The level's own probes first, at their game index (a slot fixed by the map, whatever the
    // film: the layered merge's rows carry it, `layeredMerge3d`), then the captured ones. A level
    // probe that did not load holds a stand-in tile whose entry redirects to the nearest captured
    // probe (`uProbeParams`.w); the stand-in is another level probe (the same tile size), else the
    // first captured one.
    const standIn = this.gameProbes.find((t) => t !== null) ?? captured[0] ?? null
    if (!standIn) return
    const levelCount = this.gameProbes.length
    const probes = [...this.gameProbes.map((t) => t ?? standIn), ...captured]
    // The level's Cubemap Volumes, per pixel (`planVolumeTexels`, probeAtlas3d
    // ATLAS_VOLUME_FUNCTIONS): their records and grid ride in the atlas's data rows. A level probe
    // that did not load is left out (its slot holds a stand-in).
    fillProbeVolumes(null, null)
    const plan = planVolumeTexels(this.gameProbeVolumes.slice(0, levelCount), (i) => this.gameProbes[i] !== null)
    const pad = typeof window !== 'undefined' && window.__it3dPerfToggles?.padProbeTable === true
    const { slots, levelLimit } = probeTablePlan(levelCount, this.renderer.capabilities?.maxFragmentUniforms, pad)
    this.probeAtlas = ProbeAtlas.build(this.renderer, probes, plan?.count ?? 0, slots)
    if (!this.probeAtlas) return
    // Neither the map's standard capacity nor the shared one depends on the film.
    probeTablesSlots(slots, probes.length, levelLimit)
    probes.forEach((probe, i) => {
      const level = i < levelCount
      const missing = level && this.gameProbes[i] === null
      const maxMip = Math.round(Math.log2((probe.image as { height: number }).height / 4))
      // Exactly the values `assignProbes` gives the materials of this probe.
      // The global cube (`globalCubeOnly`) is the level's own cube too: never dimmed by the view ratio.
      fillProbeTables(i, this.probeAtlas!.tiles[i], maxMip, level ? this.levelIntensity(i) : 1, level || this.globalCubeOnly, this.probeAtlas!.width, this.probeAtlas!.height, missing)
      // A level probe's place: a fragment it lies behind takes the nearest captured probe (`probeSlot`).
      fillProbePlace(i, level && !missing ? (this.gameProbePlaces[i] ?? null) : null)
      if (missing || (!level && blank)) return
      this.probeTileOf.set(probe, i)
      this.probeLevelOf.set(probe, level || this.globalCubeOnly ? 1 : 0)
    })
    // The shader's nearest pick walks the capture spots with each captured probe's tile; a
    // recapture keeps both, so the table stays valid.
    fillProbeSpots(this.spots, (i) => levelCount + i)
    if (plan && this.probeAtlas.writeData(this.renderer, plan.texels)) {
      fillProbeVolumes(plan, this.probeAtlas)
      if (typeof window !== 'undefined' && window.__it3dProbeAtlasStats) {
        Object.assign(window.__it3dProbeAtlasStats, { volumes: plan.volumes, cells: plan.dims[0] * plan.dims[1] * plan.dims[2], cell: plan.cell, overflow: plan.overflow })
      }
      if (plan.overflow > 0) console.warn(`[probe-atlas] ${plan.overflow} volume grid cells hold more than 8 volumes; the smallest overlaps are dropped there`)
    }
    setProbeVolumesOn(this.probeVolumesOn)
    setLiveProbeAtlas(this.probeAtlas)
  }

  /**
   * setProbeVolumes turns the per-pixel Cubemap Volumes (and the game's Fresnel) on or off: the
   * perf toggle `probeVolumes`. A uniform switch; no program changes.
   */
  setProbeVolumes(on: boolean): void {
    if (on === this.probeVolumesOn) return
    this.probeVolumesOn = on
    setProbeVolumesOn(on)
  }

  setMapSurfaces(meshes: readonly THREE.Mesh[]): void { this.mapSurfaces = meshes }

  /**
   * recaptureProbes captures the probes again at the same spots, with what the scene holds now
   * (the map AND the layer posed on it), and swaps each new capture in for the old one on every
   * material that used it: the surfaces keep their probe, only its picture changes. Without it, a
   * Forge map's surfaces took their indirect light from the bare canvas captured before its
   * variant layer existed: AIMBOTZ's closed white arena was lit by an open blue-grey sky.
   */
  /** probeOf: the reflection probe `assignProbes` gave a material (null: none), whatever reflections are set to. */
  probeOf(material: THREE.Material): THREE.Texture | null {
    return this.envOf.get(material as THREE.MeshStandardMaterial) ?? null
  }

  /**
   * probeSlotOf: the probe atlas's slot (tile index) of a material's probe — what the plain
   * batch's row carries and its program's `probeSlot()` reads; -1 when the material's envMap
   * is not the atlas (no probe, reflections off, the atlas off or failed).
   */
  probeSlotOf(material: THREE.Material): number {
    const m = material as THREE.MeshStandardMaterial
    const probe = this.envOf.get(m)
    if (!probe || !(m.envMap === this.probeAtlas?.target.texture)) return -1
    if (this.nearestMaterials.has(m)) return NEAREST_SLOT
    return this.probeTileOf.get(probe) ?? -1
  }

  recaptureProbes(): void {
    if (this.probes.length === 0) return
    // The global cube is the level's, not a picture of the scene: the variant's objects change nothing.
    if (this.globalCubeOnly) { this.applyReflections(); return }
    const old = this.probes
    this.probes = this.captureAll()
    const swap = new Map(old.map((t, k) => [t, this.probes[k]]))
    for (const [m, t] of this.envOf) {
      const next = swap.get(t)
      if (next) this.envOf.set(m, next)
    }
    // Freed at the end: until `applyReflections`, the scene and its materials still hold the old ones.
    const gone: (THREE.Texture | null)[] = [...old]
    // The captured probes' tiles keep their slots (same count, same sizes): the new captures are
    // copied in over the old ones and the new textures take the old tiles' addresses. The
    // materials keep the atlas texture as their envMap; only the tile contents move.
    if (this.probeAtlas && !this.probeAtlas.failed) {
      old.forEach((t, k) => {
        const tile = this.probeTileOf.get(t)
        const next = this.probes[k]
        if (tile === undefined || !next) return
        this.probeAtlas!.write(this.renderer, tile, next)
        this.probeTileOf.delete(t)
        this.probeTileOf.set(next, tile)
      })
    }
    // A Forge map's volume cubes again, now with the variant's objects in the scene; they keep their
    // level slots (same count, same size) the same way.
    if (this.forgeVolumes.length > 0) {
      const oldForge = this.gameProbes
      this.gameProbes = this.captureForge()
      const swapForge = new Map(oldForge.map((t, k) => [t, this.gameProbes[k]]))
      for (const [m, t] of this.envOf) {
        const next = swapForge.get(t)
        if (next) this.envOf.set(m, next)
      }
      if (this.probeAtlas && !this.probeAtlas.failed) {
        oldForge.forEach((t, k) => {
          const tile = t ? this.probeTileOf.get(t) : undefined
          const next = this.gameProbes[k]
          if (!t || tile === undefined || !next) return
          this.probeAtlas!.write(this.renderer, tile, next)
          this.probeTileOf.delete(t)
          this.probeTileOf.set(next, tile)
          const level = this.probeLevelOf.get(t)
          if (level !== undefined) { this.probeLevelOf.delete(t); this.probeLevelOf.set(next, level) }
        })
      }
      gone.push(...oldForge)
    }
    this.applyReflections()
    for (const t of gone) t?.dispose()
  }

  /**
   * compileCapture compiles, off the main thread (`compileReady`, KHR_parallel_shader_compile),
   * the programs a probe capture draws the scene with (`withCaptureState`, a half-float cube
   * target), which are the view's own. Awaited before a capture, the capture finds its programs
   * linked; without it each one compiled synchronously at its first draw (21 s of
   * `getProgramInfoLog` under Aquarius's layer recapture, 2026-11-25 load profile). The scene is
   * walked synchronously inside the call and restored before it returns.
   */
  compileCapture(clipPlanes: readonly THREE.Plane[] = [], onProgress?: (done: number, total: number) => void): Promise<unknown> {
    const previous = this.renderer.getRenderTarget()
    const target = new THREE.WebGLCubeRenderTarget(ENV_SIZE, { type: THREE.HalfFloatType })
    const cube = new THREE.CubeCamera(0.05, 500, target)
    try {
      this.renderer.setRenderTarget(target)
      const camera = cube.children[0] as THREE.Camera
      // The map's and the layer's materials carry the map cut's plane: three's compile takes the
      // plane count of the last draw, so it is primed to theirs first (`primeClipping`).
      return this.withCaptureState(() => {
        if (clipPlanes.length > 0) primeClipping(this.renderer, camera, clipPlanes)
        const drawn = compileReady(this.renderer, this.scene, camera, null, undefined, onProgress)
        // The capture draws the sun's shadow too: its depth programs, which `compile` never builds,
        // linked inside the capture (three of them, 2.3 s on Live Fire's cold open, 2026-12-01).
        return Promise.all([drawn, compileShadowDepth(this.renderer, this.scene, camera)])
      })
        .finally(() => target.dispose())
    } finally {
      this.renderer.setRenderTarget(previous)
    }
  }

  /**
   * Both the synchronous compile walk and the first real capture use the final
   * atlas program. The per-volume read bypasses the zeroed slot intensities, so
   * disable it here only. Later layer and sky recaptures keep their usual state.
   */
  private withPreparedMap<T>(run: () => T): T {
    const atlas = this.probeAtlas
    if (!this.preparedMap || !atlas || liveProbeAtlas() !== atlas) return run()
    const rows = probeTables().rows
    const previousRows = rows.value
    const saved = Array.from(this.preparedMap.materials, (m) => ({
      m, env: m.envMap, intensity: m.envMapIntensity, slot: probeSlotOf(m).value,
    }))
    try {
      rows.value = 0
      setProbeVolumesOn(false)
      for (const { m } of saved) {
        m.envMap = atlas.target.texture
        m.envMapIntensity = 0
        setProbeSlot(m, this.gameProbes.length)
      }
      return run()
    } finally {
      for (const { m, env, intensity, slot } of saved) {
        m.envMap = env
        m.envMapIntensity = intensity
        setProbeSlot(m, slot)
      }
      rows.value = previousRows
      setProbeVolumesOn(this.probeVolumesOn)
    }
  }

  /**
   * withCaptureState runs `run` with the scene the way every probe capture sees it: no probe
   * reflects into another (the surfaces' `envMapIntensity` and the scene's `environmentIntensity`
   * at 0), and no haze, which belongs to the eye, not to light given back (the haze's density and
   * the level fog's switch at 0). All by uniforms, so the capture draws with the view's own
   * programs: removing them instead (envMap, environment, fog null) changed every program's key,
   * and each map compiled a second, capture-only set (cold Recharge, 2026-11-25: 23 s for the
   * map, 17 s for its layer). With reflections on and no environment yet (a map's first capture,
   * before its surfaces have probes), a black probe of a captured probe's size stands in, so the
   * key is the one the surfaces take after it.
   */
  private withCaptureState<T>(run: () => T): T {
    const scene = this.scene
    const { environment, environmentIntensity } = scene
    const own = [...this.envOf.keys()].filter((m) => m.envMap)
    const intensities = own.map((m) => m.envMapIntensity)
    if (this.reflections && !environment) scene.environment = this.blankProbe()
    scene.environmentIntensity = 0
    for (const m of own) m.envMapIntensity = 0
    // The table's intensities must be zero with the materials': an atlas program reads the
    // slot's `y`, not the material's `envMapIntensity`, and a probe reflecting into another
    // would capture reflections of reflections.
    if (this.probeAtlas && !this.probeAtlas.failed) {
      const params = probeTables().params.value
      for (let slot = 0; slot < params.length; slot++) {
        this.captureHeld.push({ slot, intensity: params[slot].y })
        params[slot].y = 0
      }
      touchArrayValue(params)
    }
    scene.fog = this.haze
    try {
      return withoutHaze(scene, () => this.withPreparedMap(run))
    } finally {
      for (const held of this.captureHeld) probeTables().params.value[held.slot].y = held.intensity
      if (this.captureHeld.length > 0) touchArrayValue(probeTables().params.value)
      this.captureHeld = []
      scene.environment = environment
      scene.environmentIntensity = environmentIntensity
      own.forEach((m, i) => { m.envMapIntensity = intensities[i] })
    }
  }

  /** blankProbe: a black probe the size of a captured one (`fromScene` and `capture` both build 256 cubes, ENV_SIZE), made once. */
  private blankProbe(): THREE.Texture {
    // The session's (sessionPmrem3d): made once a session, its programs kept between matches.
    return sessionBlankProbe(this.renderer)
  }

  /** captureAll captures one probe per spot, the scene set up the way every capture sees it. */
  private captureAll(): THREE.Texture[] {
    // The probes capture the sky as it is drawn, at scale 1: the game renders a Forge map's Cubemap
    // objects from its scene, sky included, and adds the cube at its radiance (no sky share).
    // The session's generator (sessionPmrem3d): its copy and blur programs stay linked between captures and matches.
    const pmrem = sessionPmrem(this.renderer, 'capture')
    return this.withCaptureState(() => this.spots.map((spot) => this.capture(spot, pmrem)))
  }

  /**
   * captureForge captures one cube per Forge Reflection Volume at its capture point
   * (`forgeCapturePoint`), the same capture as the spots' (same size, same programs: no new
   * program, the same atlas tile size).
   */
  private captureForge(): THREE.Texture[] {
    const pmrem = sessionPmrem(this.renderer, 'capture')
    const points = this.gameProbePlaces.map((p) => p ?? new THREE.Vector3())
    return this.withCaptureState(() => points.map((p) => this.capture(p, pmrem)))
  }

  /**
   * lightLayer lights a layer placed on the map after the capture (the variant's objects): each
   * surface takes the nearest probe, and the shadow map is redone. Already-captured probes
   * don't see the layer.
   */
  lightLayer(meshes: readonly THREE.Mesh[]): void {
    if (this.probes.length > 0) {
      for (const m of this.assignProbes(meshes)) this.reflect(m)
    }
    this.shadowFrame = Number.NaN
  }

  /** releaseLayer removes a removed layer's surfaces from the probes, and frees the copies made for it. */
  releaseLayer(meshes: readonly THREE.Mesh[]): void {
    for (const mesh of meshes) {
      const materials = [mesh.material, ...(probeParts.get(mesh)?.map((p) => p.material) ?? [])]
      probeParts.delete(mesh)
      for (const m of materials) {
        if (!(m instanceof THREE.MeshStandardMaterial) || !this.envOf.delete(m)) continue
        this.nearestMaterials.delete(m)
        const i = this.copies.indexOf(m)
        if (i < 0) continue
        this.copies.splice(i, 1)
        m.dispose()
      }
    }
    this.shadowFrame = Number.NaN
  }

  /**
   * takeGameLight takes the map's game light (baked probes, placed lamps) that the drawer turns
   * on or off; once, before the first render.
   */
  takeGameLight(baked: BakedLight | null): void {
    this.baked = baked
    // The atlas's sampler follows the occlusion's store (`indirectAo3d`), which keeps the atlas's own texels.
    if (baked) baked.ao.share(LEVEL_FOG_UNIFORMS.uBakedIrr)
    else LEVEL_FOG_UNIFORMS.uBakedIrr.value = null
    LEVEL_FOG_UNIFORMS.levelFogSkyAir.value.copy(baked?.skyAir ?? new THREE.Vector3())
    LEVEL_FOG_UNIFORMS.levelFogMeans.value = baked?.atlas.means ?? -1
    LEVEL_FOG_UNIFORMS.uBakedColumns.value = baked?.atlas.columns ?? 1
    LEVEL_FOG_UNIFORMS.uBakedCount.value = baked?.regions.length ?? 0
    LEVEL_FOG_UNIFORMS.uBaked.value = packBakedRegions(baked?.regions ?? [])
    this.hazeHasSample = false
    this.hazeCell = -2
    this.applyGameLight()
    this.applyHaze()
  }

  /**
   * probeAt: the probe nearest point `position` (three.js frame), the same way `assignProbes`
   * picks one for a surface — players take their environment from it; null if reflections are
   * off or there's no capture.
   */
  probeAt(position: THREE.Vector3): THREE.Texture | null {
    if (!this.reflections || this.probes.length === 0) return null
    this.pointBox.min.copy(position)
    this.pointBox.max.copy(position)
    return this.probes[nearestProbe(this.pointBox, this.spots)] ?? null
  }

  /**
   * levelIntensity: level probe `i`'s Intensity Scale (its Cubemap Volume's +0x114, the GPU
   * record's color factor +0x50 on the cube sample: Library reflection-probe-volumes.md sections 3
   * and 4, CONFIRMED by the fill and the shader), 1 without a volume. A Tintable volume takes the
   * runtime tint times it; that tint (the cubemap manager's +0x2128) is not traced and is 1 here.
   */
  private levelIntensity(i: number): number {
    return this.gameProbeVolumes[i]?.intensityScale ?? 1
  }

  /**
   * reflectionAt: the reflection a player's armor or the first-person rig takes at `position`
   * (three.js frame). The game's deferred reflection pass gives every G-buffer pixel, characters and
   * the first-person weapon included, the level's own Cubemap Volumes that hold it (Library
   * reflection-probe-volumes.md section 2, docs/SOLVED.md "Deferred reflection pass"), not a
   * picture of the view. So when the level publishes its probes, this is the level probe whose
   * volume weighs most at the point (`strongestVolume`; one probe per object stands in for the
   * per-pixel blend), with its Intensity Scale; where no volume holds the point the game fills with
   * its global cube (not exported), and the nearest level probe stands in. Every level probe has the
   * same prefiltered size, so a change of probe never changes the program. Without level probes it
   * is the captured probe (`probeAt`) at intensity 1, as before. With the probe atlas live, the
   * probe's atlas slot rides along (`atlasSlotOf`): the per-pixel blend of every volume and the
   * game's Fresnel replace the one probe and three's term on grafted materials, the probe staying
   * as the fill outside every volume.
   */
  reflectionAt(position: THREE.Vector3): CarriedReflection | null {
    const r = this.probeReflectionAt(position)
    if (!r) return null
    const atlas = this.atlasSlotOf(r.probe)
    return atlas ? { ...r, atlas } : r
  }

  /**
   * atlasSlotOf: `probe`'s slot in the live probe atlas with the atlas texture, null when the atlas
   * is not live or the probe has no tile. Players and bodies carry it (`playerProbe3d`): their armor
   * then takes the level's own reflection per pixel, the same program path as the map's surfaces.
   */
  private atlasSlotOf(probe: THREE.Texture): { texture: THREE.Texture; slot: number } | null {
    const atlas = this.probeAtlas
    if (!atlas || atlas.failed || liveProbeAtlas() !== atlas) return null
    const slot = this.probeTileOf.get(probe)
    return slot !== undefined && atlas.tiles[slot] ? { texture: atlas.target.texture, slot } : null
  }

  /**
   * playerAtlasVariant: the probe atlas players' grafted materials draw under (`reflectionAt`), for
   * the warm-up to compile them in that state too; null when reflections are off or no atlas is live.
   */
  playerAtlasVariant(): THREE.Texture | null {
    if (!this.reflections) return null
    const atlas = this.probeAtlas
    return atlas && !atlas.failed && liveProbeAtlas() === atlas ? atlas.target.texture : null
  }

  /** probeReflectionAt: `reflectionAt` as one probe texture (no atlas slot). */
  private probeReflectionAt(position: THREE.Vector3): CarriedReflection | null {
    if (!this.reflections) return null
    const scale = this.deferredReflections?.intensity ?? 1
    const level = this.levelProbeAt(position)
    if (level !== null) return { probe: this.gameProbes[level]!, intensity: this.levelIntensity(level) * scale, level: true }
    const probe = this.probeAt(position)
    return probe ? { probe, intensity: scale, level: this.globalCubeOnly } : null
  }

  /**
   * firstPersonReflectionAt: `reflectionAt` for the first-person rig, as a third-person player takes
   * it (one probe texture, no atlas). The level's Intensity First Person is NOT applied. The game's
   * cube map pass multiplies its result by m_deferredReflectionIntensityFirstPerson on pixels whose
   * G-buffer flags carry bit 1 (28297e68 L2443-L2451, CONFIRMED), and the field is 0 on Recharge,
   * Streets, Live Fire and the globals' default (docs/research/ssr-and-deferred-reflections.md).
   * That bit 1 marks the first-person rig is INFERRED from the field's name, and the game
   * contradicts it: Jordan's Live Fire tour at 7 s (live_fire_tour.mp4, the Bandit in HOUSE) shows
   * the rig's sight and rails reflecting bronze, which ours matches only with the reflection on
   * (2026-12-07; at 0 the sight drew near black). Pending a decode of what bit 1 marks, the field
   * stays decoded and exported (`DeferredReflectionSettings.intensityFirstPerson`) and unused here.
   */
  firstPersonReflectionAt(position: THREE.Vector3): CarriedReflection | null {
    return this.probeReflectionAt(position)
  }

  /**
   * playerReflectionVariant: the level probe `reflectionAt` hands players when its prefiltered size
   * is not the captured probes' (Streets: level 64-texel faces, a 256-high image, against 1024),
   * for the warm-up to compile the players' materials in that state too (`warmUp3d`); null when
   * reflections are off, the level has no probe, or both are one size (one program).
   */
  playerReflectionVariant(): THREE.Texture | null {
    if (!this.reflections) return null
    const level = this.gameProbes.find((t) => t) ?? null
    const height = (t: THREE.Texture | null | undefined) => (t?.image as { height?: number } | undefined)?.height
    return level && height(level) !== height(this.probes[0]) ? level : null
  }

  /**
   * The nearest-place fallback in levelProbeAt guarantees a level probe even outside
   * every volume if one usable probe has a finite place. Every probe that can win
   * must also have a tile. Otherwise keep the full set of warm-up variants.
   */
  playerCompileProbes(): PlayerCompileProbes | null {
    const level = this.playerReflectionVariant()
    const atlas = this.playerAtlasVariant()
    if (!level || !atlas || !this.probes.length || this.forgeVolumes.length || this.globalCubeOnly) return null
    const height = (level.image as { height?: number } | undefined)?.height
    if (!height) return null
    let placed = false
    for (let i = 0; i < this.gameProbes.length; i++) {
      const t = this.gameProbes[i]
      if (!t || (t.image as { height?: number } | undefined)?.height !== height) continue
      if (!this.atlasSlotOf(t)) return null
      const p = this.gameProbePlaces[i]
      if (p && Number.isFinite(p.lengthSq())) placed = true
    }
    return placed ? { level, atlas } : null
  }

  /** levelProbeAt: the loaded level probe `reflectionAt` takes at `position` (three.js frame), or null when none loaded. */
  private levelProbeAt(position: THREE.Vector3): number | null {
    const halo: [number, number, number] = [position.x, -position.z, position.y]
    // Only probes of the first loaded one's prefiltered size: another size is another program.
    const height = (this.gameProbes.find((t) => t)?.image as { height?: number } | undefined)?.height
    const usable = (i: number) => (this.gameProbes[i]?.image as { height?: number } | undefined)?.height === height && height !== undefined
    const strongest = strongestVolume(this.gameProbeVolumes, halo, usable)
    if (strongest) return strongest.index
    let best: number | null = null
    let bestD = Infinity
    this.gameProbes.forEach((t, i) => {
      const place = this.gameProbePlaces[i]
      if (!t || !place || !usable(i)) return
      const d = place.distanceToSquared(position)
      if (d < bestD) { bestD = d; best = i }
    })
    return best
  }

  /** setLook applies the drawer's settings (ambient occlusion is a scene pass). */
  setLook(look: Look3d): void {
    if (look.shadows !== this.shadows) {
      this.shadows = look.shadows
      this.sun.shadow.intensity = look.shadows ? 1 : 0
      this.shadowFrame = Number.NaN
    }
    if (look.reflections !== this.reflections) {
      this.reflections = look.reflections
      this.applyReflections()
    }
    if (look.gameLight !== this.gameLight) {
      this.gameLight = look.gameLight
      this.applyGameLight()
    }
    const levelExposure = look.levelExposure ?? false
    if (levelExposure !== this.levelExposure) {
      this.levelExposure = levelExposure
      this.applyExposure()
    }
  }

  /**
   * setStaticCasters: the roots whose casters never move (the map and its layer), drawn once into
   * the kept shadow map; the map is redone at the next update.
   */
  setStaticCasters(roots: readonly THREE.Object3D[]): void {
    this.split.setStatic(roots)
    this.shadowFrame = Number.NaN
  }

  /** invalidateStaticShadows: the static casters changed (visibility), the kept map is redone. */
  invalidateStaticShadows(): void {
    this.split.invalidate()
    this.shadowFrame = Number.NaN
  }

  /** updateShadows: the shadow map follows frame `frame` (players, vehicles); nothing while paused. */
  updateShadows(frame: number): void {
    if (!this.shadows || !this.shadowUpdates || frame === this.shadowFrame) return
    this.shadowFrame = frame
    this.renderer.shadowMap.needsUpdate = true
  }

  dispose(): void {
    this.cancelPreparedMap()
    if (typeof window !== 'undefined' && Object.getOwnPropertyDescriptor(window, '__it3dLevelFog')?.get === this.fogSnapshot) delete window.__it3dLevelFog
    if (typeof window !== 'undefined' && Object.getOwnPropertyDescriptor(window, '__it3dMapSpecular')?.get === this.specularSnapshot) delete window.__it3dMapSpecular
    // The map's materials outlive this lighting: the session cache (`sessionAssetCache3d`) hands the
    // same model, its meshes still wearing the materials `reflect` pointed at this atlas or these
    // probes, to the next match on the map. Left set, the next scene's capture compiled them before
    // its own atlas was live: three wrote the dead atlas's CUBEUV defines (height 3086 on Live Fire:
    // `CUBEUV_MAX_MIP 9.59...`), `graftProbeAtlas` found no live atlas and skipped the rewrite, and
    // the programs failed to link (9 of 335 on Live Fire, 2026-12-05). They go back to
    // no envMap, the state of a first open, before the textures are disposed.
    for (const m of this.envOf.keys()) {
      if (m.envMap === null) continue
      m.envMap = null
      m.needsUpdate = true
    }
    this.envOf.clear()
    this.probeAtlas?.dispose()
    this.probeAtlas = null
    this.nearestMaterials.clear()
    setLiveProbeAtlas(null)
    for (const t of this.probes) t.dispose()
    for (const t of this.gameProbes) t?.dispose()
    for (const m of this.copies) m.dispose()
    this.sun.shadow.map?.dispose()
    this.split.dispose()
    this.flashes.dispose()
  }

  private capture(spot: THREE.Vector3, pmrem: THREE.PMREMGenerator): THREE.Texture {
    const target = new THREE.WebGLCubeRenderTarget(ENV_SIZE, { type: THREE.HalfFloatType })
    const cube = new THREE.CubeCamera(0.05, 500, target)
    cube.position.copy(spot)
    this.scene.add(cube)
    cube.update(this.renderer, this.scene)
    this.scene.remove(cube)
    const texture = ownedTexture(pmrem.fromCubemap(target.texture))
    target.dispose()
    return texture
  }

  private applyGameLight(): void {
    if (this.baked) this.baked.enabled = this.gameLight
  }

  /**
   * assignProbes gives each triangle of `meshes` the nearest probe (`splitByProbe`); a material
   * shared by surfaces or parts with different probes is copied per probe. A surface split
   * between probes keeps its largest part's material and publishes its parts (`probeParts`),
   * which `batchLayered` draws each with its own. When the nearest path is on (the switch and
   * a healthy atlas), a grafted source is NOT split: one copy serves every captured probe with
   * `NEAREST_SLOT` and the fragment picks the nearest from the atlas's spots table. A batch or an
   * instanced mesh never shares its material with a plain mesh (`drawKind`). Returns the assigned
   * materials.
   */
  private assignProbes(meshes: readonly THREE.Mesh[]): Set<THREE.MeshStandardMaterial> {
    // One table per kind of draw (`drawKind`).
    const perProbe = [0, 1, 2].map(() => new Map<THREE.MeshStandardMaterial, Map<number, THREE.MeshStandardMaterial>>())
    const nearestOf = [0, 1, 2].map(() => new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>())
    // The sources a surface keeps as its own material: another kind of draw takes a copy.
    const kept = new Set<THREE.MeshStandardMaterial>()
    const assigned = new Set<THREE.MeshStandardMaterial>()
    const nearest = this.probeNearestSwitch && this.probes.length > 0 && this.probeAtlas !== null && !this.probeAtlas.failed
    // The merged layered surfaces read their probe slot from their row (the level's own probe, or
    // NEAREST_SLOT): every probe on one copy per source. `uProbeRows` tells their programs so.
    const levelRows = nearest && this.probeLevelRowsSwitch
    probeTables().rows.value = levelRows ? 1 : 0
    const nearestCopy = (source: THREE.MeshStandardMaterial, kind: number): THREE.MeshStandardMaterial => {
      let m = nearestOf[kind].get(source)
      if (!m) {
        m = copyPerProbe(source)
        nearestOf[kind].set(source, m)
        this.copies.push(m)
        this.nearestMaterials.add(m)
      }
      m.envMapIntensity = 1
      setLevelReflection(m, this.globalCubeOnly)
      // The reflections switch and the recapture's swap read the probe; the tile is the
      // fragment's business now (the spots table, or the row's level slot).
      this.envOf.set(m, this.probes[0])
      assigned.add(m)
      return m
    }
    for (const mesh of meshes) {
      const source = mesh.material
      if (!(source instanceof THREE.MeshStandardMaterial)) continue
      const kind = drawKind(mesh)
      if (levelRows && isLayersMerged(source) && bakedLightOf(source)) {
        mesh.material = nearestCopy(source, kind)
        probeParts.delete(mesh)
        continue
      }
      let variants = perProbe[kind].get(source)
      // Key k >= 0: captured probe k; k < 0: the level's own probe -k - 1.
      const materialFor = (k: number): THREE.MeshStandardMaterial => {
        if (!variants) {
          perProbe[kind].set(source, (variants = new Map()))
          if (!kept.has(source)) {
            kept.add(source)
            variants.set(k, source)
          }
        }
        let m = variants.get(k)
        if (!m) {
          m = copyPerProbe(source)
          variants.set(k, m)
          this.copies.push(m)
        }
        m.envMapIntensity = k < 0 ? this.levelIntensity(-k - 1) : 1
        setLevelReflection(m, k < 0 || this.globalCubeOnly)
        this.envOf.set(m, k < 0 ? (this.gameProbes[-k - 1] as THREE.Texture) : this.probes[k])
        assigned.add(m)
        return m
      }
      // The level's own probe, when the build gave this surface one: the whole surface takes it.
      const game = meshReflectionProbe(mesh)
      if (game !== null && this.gameProbes[game]) {
        mesh.material = materialFor(-game - 1)
        probeParts.delete(mesh)
        continue
      }
      // The nearest path: the whole surface takes one copy for every captured probe; the
      // fragment picks the probe (no split, no parts).
      if (nearest && bakedLightOf(source)) {
        mesh.material = nearestCopy(source, kind)
        probeParts.delete(mesh)
        continue
      }
      // An instanced map mesh (`plantBatch3d`: a batch or the instanced mesh it kept) has no world
      // triangles to split: the whole of it takes the probe nearest its placements' box.
      if ((mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as unknown as THREE.BatchedMesh).isBatchedMesh) {
        const own = mesh as unknown as { boundingBox: THREE.Box3 | null; computeBoundingBox(): void }
        if (own.boundingBox === null) own.computeBoundingBox()
        mesh.material = materialFor(nearestProbe((own.boundingBox ?? new THREE.Box3()).clone().applyMatrix4(mesh.matrixWorld), this.spots))
        probeParts.delete(mesh)
        continue
      }
      // Each triangle takes its nearest probe; the mesh itself draws with its largest share's.
      const shares = splitByProbe(mesh, this.spots)
      const parts = shares.map((s) => ({ material: materialFor(s.probe), index: s.index }))
      mesh.material = parts[0].material
      if (parts.length > 1) probeParts.set(mesh, parts as ProbePart[])
      else probeParts.delete(mesh)
    }
    return assigned
  }

  /**
   * reflect applies (or removes, reflections off) a material's probe: the atlas texture when the
   * atlas is healthy and the material's probe has a tile (`setProbeSlot` points the material at
   * the slot the shared tables fill for that probe), otherwise the probe's own texture, as
   * before.
   */
  private reflect(m: THREE.MeshStandardMaterial): void {
    const probe = this.envOf.get(m)
    // Only a material that carries the baked-light graft (`BakedLight.apply`) gets the chunk
    // rewrite that reads a tile: any other keeps its own probe texture.
    if (this.reflections && probe && this.probeAtlas && !this.probeAtlas.failed && bakedLightOf(m)) {
      // The nearest path: every captured probe on one material; the fragment picks the tile.
      if (this.nearestMaterials.has(m)) {
        m.envMap = this.probeAtlas.target.texture
        setProbeSlot(m, NEAREST_SLOT)
        m.needsUpdate = true
        return
      }
      const slot = this.probeTileOf.get(probe)
      if (slot !== undefined && this.probeAtlas.tiles[slot]) {
        m.envMap = this.probeAtlas.target.texture
        setProbeSlot(m, slot)
        m.needsUpdate = true
        return
      }
    }
    m.envMap = this.reflections ? (probe ?? null) : null
    m.needsUpdate = true
  }

  private applyReflections(): void {
    const on = this.reflections
    for (const m of this.envOf.keys()) this.reflect(m)
    this.scene.environment = on ? (this.probes[0] ?? null) : null
    this.hemi.intensity = on ? HEMI_INTENSITY : HEMI_BARE_INTENSITY
    // The level fog's color scatters the hemisphere light: it follows its intensity.
    this.applyHaze()
  }
}

/**
 * drawKind: a plain mesh (0), an instanced one (1) or a batch (2). three keeps one program at a time on
 * a material and resolves it again (its parameters, its key, its uniform list) at every draw whose kind
 * differs from the last one's: three map materials worn by both a plain piece and a batch cost Live
 * Fire about 0.3 ms a frame (the draw thread, 2026-12-22).
 */
function drawKind(mesh: THREE.Mesh): number {
  return (mesh as unknown as THREE.BatchedMesh).isBatchedMesh ? 2 : (mesh as THREE.InstancedMesh).isInstancedMesh ? 1 : 0
}

/**
 * copyPerProbe: a copy of the material for another probe, which keeps its compile-time
 * preparation (guard, layers) and shares its textures without recopying them. A pool's lit copy
 * (`weaponModels3d.WeaponModelPool`, the vehicles) is made the same way.
 */
export function copyPerProbe(source: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const { userData } = source
  // `clone` copies `userData` through JSON: the layers' textures live there.
  source.userData = {}
  const copy = source.clone()
  source.userData = userData
  copy.userData = userData
  copy.onBeforeCompile = source.onBeforeCompile
  copy.customProgramCacheKey = source.customProgramCacheKey
  const defaults = (source as THREE.Material & { defaultAttributeValues?: unknown }).defaultAttributeValues
  Object.assign(copy, { defaultAttributeValues: defaults })
  return copy
}
