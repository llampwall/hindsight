// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * bakedLightShader.ts — THE BAKED LIGHT IN THE MAP MATERIALS' SHADER (see `bakedLight`).
 *
 * Per pixel: world position and normal brought into Halo axes, then, from the highest-priority
 * regions to the lowest, each same-priority group's irradiance (its regions summed, times the
 * game's edge fade on bounds widened by the blend radius, normalized when the group's weight
 * exceeds 1) composited front to back with what is not covered yet; what no region covers takes
 * the game's sky term. That light replaces the view's indirect diffuse (hemisphere light, probe
 * IBL diffuse) entirely, as the game has neither. Captured probes' reflections dim by the ratio
 * of the light the view once kept to the view's indirect light (`BAKED_LIFT`); the level's own
 * cubes are already lit and keep their radiance. Direct light is untouched. Gridded lamps share the atlas and the switch
 * with no recompile, and light every grafted material, the map as much as the Spartans.
 * A material flagged as a character or first-person part (`setCvwFlags`) takes the level's CVW
 * multipliers on its probe bounce and sky term (`bakedCvw`), the same program as every other.
 * Every material's probe bounce takes the probe factor k (`PROBE_GAIN`, uniform `uProbeGain`).
 */
import * as THREE from 'three'
import { trackArrayValue } from './arrayUniformCache3d'
import { appendLampData, buildLampGrid, fitLampGrid, LAMP_CELL_MAX, LAMP_CELL_SIZE, lampGridStats } from './clusteredLights'
import { renderLampShadows, shadowNearFar, type LampShadowTile } from './lampShadows3d'
import { DIRECT_SPECULAR_STATEMENT, GAME_LOBE_HEAD, GAME_METAL_STATEMENT, LAMP_APPLY, LAMP_HEAD, LIGHTS_PHYSICAL_FRAGMENT } from './clusteredLightShader'
import type { PlacedLight } from './placedLights'
import { AO_APPLY, AO_HEAD, AO_TAKE, DIRECT_AO_HEAD, IndirectAo } from './indirectAo3d'
import { METER_GLOW_UNIFORM, METER_LUMA_GLSL, meterGlowUniform } from './emitterMeter3d'
import { LIGHT_TERM_FILL_PARS, LIGHT_TERM_UNIFORMS } from './lightTerms3d'
import { BAKED_PROBE_FILTER } from './mapTerms3d'
import { LAYER_VIEW_BEFORE_LIGHTS, LAYER_VIEW_PARS, LAYER_VIEW_UNIFORMS, layerViewApply } from './layerView3d'
import { isLayersMerged, LAYERED_PROBE_SLOT } from './layeredArrays3d'
import { mapTermGate } from './mapTerms3d'
import { ATLAS_ENVMAP_STATEMENTS, ATLAS_FRESNEL_STATEMENT, ATLAS_MAIN_STATEMENT, atlasCacheKey, atlasReflectionChunk, liveProbeAtlas, probeSlotOf, probeTables, probeTableSlots } from './probeAtlas3d'

import { appendMoments, MAX_REGIONS, MOMENTS_COLUMNS, MOMENTS_INNER, MOMENTS_TILE, packAtlas, readBakedRegions, readSkyLight, PROBE_INNER, PROBE_TILE, type BakedAtlas, type BakedRegion, type CvwControls, type CvwDirect, type DepthRamp, type SkyLight } from './bakedLight'

declare global {
  interface Window {
    /** The live sky-term uniforms (shared by every grafted material), for a same-frame look. */
    __it3dSkyLight?: { uSkyTint: THREE.IUniform<THREE.Vector3>; uStaticTint: THREE.IUniform<THREE.Vector3> }
    /** The baked probe read's mode this frame (`resolveHwProbe`): asked, effective, the bound texture's filter and type. */
    __it3dBakedHwProbe?: HwProbeMode
  }
}

const levelReflections = new WeakMap<THREE.Material, THREE.IUniform<number>>()

/**
 * BAKED_TOKEN: the baked-light graft's token in a program key (`BakedLight.apply`), followed there
 * by `|lamps-<bool>` and the probe atlas part (`atlasCacheKey`). `materialGrafts3d` reads it to
 * replay the graft on a merged draw: a version bump here must be seen there, so both use this.
 * v8: the region edge is the game's six-saturate fade and same-priority regions blend by
 * normalization (Library indirect-scale.md Round 4).
 */
export const BAKED_TOKEN = '|baked-v8'
function levelReflection(material: THREE.Material): THREE.IUniform<number> {
  let uniform = levelReflections.get(material)
  if (!uniform) { uniform = { value: 0 }; levelReflections.set(material, uniform) }
  return uniform
}
/** levelReflectionValue: the level-reflection uniform's value for `material` (0 when never set). */
export function levelReflectionValue(material: THREE.Material): number {
  return levelReflections.get(material)?.value ?? 0
}
export function setLevelReflection(material: THREE.Material, level: boolean): void {
  levelReflection(material).value = level ? 1 : 0
}
/** levelReflectionOf: `material`'s own `uLevelReflection` value (0 until one is set), without creating it. */
export function levelReflectionOf(material: THREE.Material): number {
  return levelReflections.get(material)?.value ?? 0
}

/**
 * A material's per-part CVW bits (the game's `cbPerPartConstants.ppGBufferMask`, written to the
 * G-buffer's flags nibble by the render-model shaders, Library indirect-scale.md Round 3 section 2):
 * bit 0 CVW, bit 1 first person. 0 (every map material, the default) never passes the CVW test.
 */
const cvwFlagsByMaterial = new WeakMap<THREE.Material, THREE.IUniform<number>>()
function cvwFlags(material: THREE.Material): THREE.IUniform<number> {
  let uniform = cvwFlagsByMaterial.get(material)
  if (!uniform) { uniform = { value: 0 }; cvwFlagsByMaterial.set(material, uniform) }
  return uniform
}
/**
 * CVW_FIRST_PERSON: the bits of a first-person part, CVW and first person (INFERRED, Library
 * indirect-scale.md Round 3 section 4: the second mask bit is named "Enabled For First Person
 * Objects" and the test lets bit 1 only narrow a pixel that already carries bit 0; the exe's fill of
 * `cbPerPartConstants` offset 96 would confirm it).
 */
export const CVW_FIRST_PERSON = 3
/**
 * playerCvwFlags: a third-person player's per-part CVW bits (bit 0, INFERRED as for the first-person
 * rig: the CPU fill of `ppGBufferMask` is not traced) after the render-model shaders' team filter
 * (Library indirect-scale.md Round 3 section 2, `08f2f833`): with a team override `mode` (the
 * level's `pvCvwMode`), bit 0 is cleared for an object with no team (`ally` null), for a friend
 * under mode 2 (only foes) and for a foe under mode 1 (only friends). The viewer's team
 * (`pvTeamIndex`) is the page's allegiance here (INFERRED: the theater's value is not read).
 */
export function playerCvwFlags(mode: number, ally: boolean | null): number {
  if (mode === 0) return 1
  if (ally === null) return 0
  if (mode === 2 && ally) return 0
  if (mode === 1 && !ally) return 0
  return 1
}
/** setCvwFlags gives `material` its per-part CVW bits (`CVW_FIRST_PERSON` for the first-person rig). */
export function setCvwFlags(material: THREE.Material, flags: number): void {
  cvwFlags(material).value = flags
}
/** cvwFlagsOf: `material`'s per-part CVW bits (0 until set), without creating its uniform. */
export function cvwFlagsOf(material: THREE.Material): number {
  return cvwFlagsByMaterial.get(material)?.value ?? 0
}

/**
 * cvwScalars: the game's CVW multipliers on the sky term and the probe bounce (Library
 * indirect-scale.md Round 3 section 1; e3685f08 DXIL 6491-6536), the TS mirror of the shader's
 * `bakedCvw` (kept term for term the same, tested here). `flags` the part's bits, `d` the camera
 * distance, `nz` the world normal's up component. A failed test gives 1 for both:
 * pass = (flags & 1 & mask) && (!(flags & 2) || (flags & 2 & mask)); then
 * t = lerp(nearAmount, farAmount, sat((d - near) / (far - near))), sky = 1 + (skyScalar - 1) t,
 * bounce = (1 + (bounceScalar - 1) t) (1 - shaping sat(-nz)).
 */
export function cvwScalars(c: CvwControls | null | undefined, flags: number, d: number, nz: number): { sky: number; bounce: number } {
  const mask = c?.mask ?? 0
  const pass = (flags & 1 & mask) !== 0 && ((flags & 2) === 0 || (flags & 2 & mask) !== 0)
  if (!c || !pass) return { sky: 1, bounce: 1 }
  const sat = (x: number) => Math.min(Math.max(x, 0), 1)
  const t = c.indirectNearAmount + (c.indirectFarAmount - c.indirectNearAmount) * sat((d - c.indirectNear) * cvwRcpSpan(c))
  return {
    sky: 1 + (c.skyScalar - 1) * t,
    bounce: (1 + (c.bounceScalar - 1) * t) * (1 - c.bounceShaping * sat(-nz)),
  }
}

/**
 * bakedDiffuseTerms: the baked diffuse light from its probe `bounce` and `sky` term, the TS mirror of
 * the shader's split (kept term for term the same, tested here): `plain` at probe factor 1, which
 * the reflection correction reads, and `extra`, what the probe factor `gain` (PROBE_GAIN) and the
 * part's CVW scalars (`cvwScalars`) add, so plain + extra = gain bounce cvw.bounce + sky cvw.sky.
 */
export function bakedDiffuseTerms(bounce: number, sky: number, gain: number, cvw: { sky: number; bounce: number }): { plain: number; extra: number } {
  return { plain: bounce + sky, extra: bounce * (gain * cvw.bounce - 1) + sky * (cvw.sky - 1) }
}

/**
 * CVW_RCP_EQUAL: the CVW ramp's reciprocal when far equals near, a finite stand-in for the game's
 * +inf. The fill `0x1408e4c64` divides with no guard (`rcpIndirectFarMinusNear = 1 / (far - near)`
 * at `0x1408e4d91`, the direct one at `0x1408e4dad`; CONFIRMED, Library indirect-scale.md "Forge
 * maps" section 1), so equal distances give +inf, and the pass's saturate((d - near) x rcp) is 1 for
 * every d > near: t = the FAR amount (saturate(+inf) = 1 is INFERRED, IEEE and D3D define it). All
 * eight Forge canvases (fo*) store 0 / 0. 1e30 keeps the same results (1 above near, 0 at or below
 * it, where the game's NaN or -inf saturates to 0) without uploading an infinity. A negative span is
 * divided as the game divides it.
 */
export const CVW_RCP_EQUAL = 1e30

/** cvwRcp: the CVW ramp's 1 / (far - near) as the game's fill computes it (CVW_RCP_EQUAL when equal). */
export function cvwRcp(near: number, far: number): number {
  return far !== near ? 1 / (far - near) : CVW_RCP_EQUAL
}

/** The indirect ramp's reciprocal (`cvwRcp`). */
function cvwRcpSpan(c: CvwControls): number {
  return cvwRcp(c.indirectNear, c.indirectFar)
}

/** A ramp's uniform (near, far, near distance, 1 / (far - near), 0 when equal); (1, 1, 0, 0) without one. */
function rampUniform(r: DepthRamp | undefined): THREE.Vector4 {
  if (!r) return new THREE.Vector4(1, 1, 0, 0)
  return new THREE.Vector4(r.near, r.far, r.nearDistance, r.farDistance !== r.nearDistance ? 1 / (r.farDistance - r.nearDistance) : 0)
}

/**
 * depthRampAt: a ramp's value at camera distance `d`, the TS mirror of the shader's `bakedRamp`
 * (kept term for term the same, tested here); 1 without a ramp.
 */
export function depthRampAt(r: DepthRamp | null | undefined, d: number): number {
  const u = rampUniform(r ?? undefined)
  return u.x + Math.min(Math.max((d - u.z) * u.w, 0), 1) * (u.y - u.x)
}

let probeAtlasGraftWarningShown = false

// The probe-atlas debug tint: a small hue function of the probe slot (the golden ratio keeps
// the slots' hues distinct across the tile range, and NEAREST_SLOT's negative slot gets one too).
const PROBE_DEBUG = /* glsl */ `
if ( uProbeDebug > 0.5 ) {
	float probeHue = fract( gProbeSlot * 0.618033988749895 );
	gl_FragColor = vec4( 1.0 - abs( fract( probeHue + vec3( 0.0, 0.33333333, 0.66666667 ) ) * 6.0 - 3.0 ), 1.0 );
}`

/**
 * graftProbeAtlas steers a material whose envMap is the probe atlas (`probeAtlas3d`) to read
 * its probe's tile from the shared tables: `#include <cube_uv_reflection_fragment>` is
 * replaced by the rewritten chunk (the CUBEUV_* program defines become table reads through
 * the material's slot) exactly once, the two shared table uniforms and the per-material
 * `uProbeSlot` are added, and the shader's `envMapIntensity` and `uLevelReflection` reads are
 * rewritten to the table. The decision is `shader.envMapCubeUVHeight === the atlas's
 * height`: the very value three puts in the program cache key (and the program's CUBEUV_
 * defines), so the graft and the key always agree for the same program. It runs from
 * `BakedLight.apply`'s onBeforeCompile, which fires before any program compiles. `this` is
 * the material (or the plain batch's first member material, `plainBatch3d`): the batch
 * defines `PROBE_SLOT_OVERRIDE` and reads the slot per fragment from the row, so its
 * material's `uProbeSlot` is unused. The CUBEUV_* names must be gone from the final
 * fragment except on their `#define` lines: three still emits those defines for the atlas
 * (its image is not a PMREM, the values are nonsense, the macros are referenced nowhere).
 */
function graftProbeAtlas(material: THREE.Material, shader: { uniforms: Record<string, unknown>; fragmentShader: string; envMapCubeUVHeight?: number | null }): void {
  if (shader.envMapCubeUVHeight === undefined) return
  const atlas = liveProbeAtlas()
  if (!atlas || shader.envMapCubeUVHeight !== atlas.height) return
  const include = '#include <cube_uv_reflection_fragment>'
  if (!shader.fragmentShader.includes(include)) {
    if (import.meta.env.DEV) throw new Error('[probe-atlas] the fragment shader has no cube_uv_reflection_fragment include while the atlas is its envMap')
    if (!probeAtlasGraftWarningShown) { probeAtlasGraftWarningShown = true; console.warn('[probe-atlas] the fragment shader has no cube_uv_reflection_fragment include while the atlas is its envMap') }
    return
  }
  if (!atlasReflectionChunk || !ATLAS_ENVMAP_STATEMENTS || !ATLAS_LEVEL_STATEMENTS || !ATLAS_FRESNEL_STATEMENT) {
    if (import.meta.env.DEV) throw new Error('[probe-atlas] a probe-atlas chunk no longer matches; the atlas cannot be sampled')
    if (!probeAtlasGraftWarningShown) { probeAtlasGraftWarningShown = true; console.warn('[probe-atlas] a probe-atlas chunk no longer matches; the map keeps its own probe textures') }
    return
  }
  // The slot count is part of the program: rewrite the chunk's PROBE_SLOTS define to the
  // live atlas's tile count (the chunk is spliced in place, so the define lands there too).
  // Built on a copy and assigned only when every rewrite applied: a half-grafted program (the
  // atlas chunk in, the tables missing) would sample tile 0 everywhere.
  // The table length, not the atlas's tile count: fixed per map (`probeTableSlots`).
  const chunk = atlasReflectionChunk.replace('#define PROBE_SLOTS 0', `#define PROBE_SLOTS ${probeTableSlots()}`)
  // A merged layered program reads its slot per fragment from its row (`LAYERED_PROBE_SLOT`).
  const slotted = isLayersMerged(material) ? `${LAYERED_PROBE_SLOT.before}${chunk}${LAYERED_PROBE_SLOT.after}` : chunk
  let fragment = shader.fragmentShader.replace(include, slotted)
  // onBeforeCompile sees the includes unexpanded: the envmap chunk whose intensity reads are
  // rewritten is expanded here (three resolves includes after this hook, so the expanded text
  // is what compiles).
  const envInclude = '#include <envmap_physical_pars_fragment>'
  if (fragment.includes(envInclude)) fragment = fragment.replace(envInclude, THREE.ShaderChunk.envmap_physical_pars_fragment)
  // The game's Fresnel on the indirect specular (ATLAS_FRESNEL_STATEMENT): the physical lights
  // chunk is expanded here the same way. A program without it (not a physical material) keeps
  // three's term.
  const lightsInclude = '#include <lights_physical_pars_fragment>'
  if (fragment.includes(lightsInclude)) {
    fragment = fragment.replace(lightsInclude, THREE.ShaderChunk.lights_physical_pars_fragment).replace(ATLAS_FRESNEL_STATEMENT[0], ATLAS_FRESNEL_STATEMENT[1])
  }
  // The env intensity and the level-reflection flag come from the table, not a material
  // uniform (the material's own values stay set: the plain batch's key and the capture's
  // zeroing read them).
  // The fragment's slot is resolved once at the top of main (ATLAS_MAIN_STATEMENT); every
  // rewritten read takes its globals.
  for (const [from, to] of [...ATLAS_ENVMAP_STATEMENTS, ...ATLAS_LEVEL_STATEMENTS, ATLAS_MAIN_STATEMENT]) {
    if (!fragment.includes(from)) {
      if (import.meta.env.DEV) throw new Error(`[probe-atlas] the fragment shader lost the statement '${from}'; the atlas cannot be sampled`)
      if (!probeAtlasGraftWarningShown) { probeAtlasGraftWarningShown = true; console.warn('[probe-atlas] the fragment shader lost a probe-atlas statement; the map keeps its own probe textures') }
      return
    }
    fragment = fragment.replace(from, to)
  }
  // The debug tint (`uProbeDebug` above 0.5: the final color is a hue per probe slot, the
  // nearest path's NEAREST_SLOT one hue of its own). Inserted after the final color; a
  // program without the include skips only the tint, never the graft.
  const opaqueInclude = '#include <opaque_fragment>'
  if (fragment.includes(opaqueInclude)) fragment = fragment.replace(opaqueInclude, `${opaqueInclude}\n${PROBE_DEBUG}`)
  shader.fragmentShader = fragment
  const tables = probeTables()
  Object.assign(shader.uniforms, { uProbeTiles: tables.tiles, uProbeParams: tables.params, uProbeSpots: tables.spots, uProbePlaces: tables.places, uProbeDebug: tables.debug, uProbeRows: tables.rows, uProbeVolGrid: tables.volGrid, uDeferredReflection: tables.deferred, uProbeSlot: probeSlotOf(material) })
  // The three CUBEUV_ names must survive only on their #define lines (three still emits them;
  // the rewritten body references none of them).
  const leftovers = shader.fragmentShader.replace(/^#define CUBEUV_\w+.*$/gm, '')
  if (/\bCUBEUV_(TEXEL_WIDTH|TEXEL_HEIGHT|MAX_MIP)\b/.test(leftovers)) {
    if (import.meta.env.DEV) throw new Error('[probe-atlas] a CUBEUV_ define name survived the chunk rewrite; the atlas would sample wrong')
    if (!probeAtlasGraftWarningShown) { probeAtlasGraftWarningShown = true; console.warn('[probe-atlas] a CUBEUV_ define name survived the chunk rewrite; the atlas would sample wrong') }
  }
}

let gameLobeWarningShown = false

/**
 * graftGameLobe gives three's direct lights (the sun, three's point lights, a camera script's hero
 * lights: everything through `RE_Direct_Physical`) the game's specular lobe (`GAME_LOBE_HEAD`,
 * `DIRECT_SPECULAR_STATEMENT`), the one the map's lamps already take in `LAMP_APPLY`: the game's
 * forward pass lights the sun with the same lobe as its local lights (f4a173c7 L3471-L3543). The
 * physical lights chunk is expanded here, after `graftProbeAtlas` (which expands it for its own
 * Fresnel rewrite when it applies); three resolves includes after this hook. A program without the
 * chunk (not a physical material) is left alone.
 */
function graftGameLobe(shader: { fragmentShader: string }): void {
  let fragment = shader.fragmentShader
  const lightsInclude = '#include <lights_physical_pars_fragment>'
  if (fragment.includes(lightsInclude)) fragment = fragment.replace(lightsInclude, THREE.ShaderChunk.lights_physical_pars_fragment)
  // The lobe goes right before three's physical lighting functions (the lamps' loop in main calls
  // it too), so any program that has them has it.
  if (!fragment.includes(PHYSICAL_MATERIAL_STRUCT) || !fragment.includes(LIGHTS_PHYSICAL_FRAGMENT)) return
  fragment = fragment.replace(PHYSICAL_MATERIAL_STRUCT, `${GAME_LOBE_HEAD}\n${PHYSICAL_MATERIAL_STRUCT}`).replace(LIGHTS_PHYSICAL_FRAGMENT, `${LIGHTS_PHYSICAL_FRAGMENT}${GAME_METAL_STATEMENT}`)
  const [from, to] = DIRECT_SPECULAR_STATEMENT
  // GAME_LOBE_DIRECT: RE_Direct_Physical adds the game lobe, which a foliage program's wrapped N.L
  // corrects (foliageTranslucency3d RE_Direct_Foliage).
  if (fragment.includes(from)) fragment = `#define GAME_LOBE_DIRECT\n${fragment.replace(from, to)}`
  else {
    if (import.meta.env.DEV) throw new Error('[game-lobe] three\'s direct specular statement changed; the sun would keep three\'s GGX')
    if (!gameLobeWarningShown) { gameLobeWarningShown = true; console.warn('[game-lobe] three\'s direct specular statement changed; the sun keeps three\'s GGX') }
  }
  shader.fragmentShader = fragment
}

/** The first line of three's `lights_physical_pars_fragment`, where the game lobe is declared. */
const PHYSICAL_MATERIAL_STRUCT = 'struct PhysicalMaterial {'

/**
 * The baked light grafted onto a material by `BakedLight.apply`, by material and by the compile hook
 * it installed (a copy that shares the hook, `pickups3d.glowMaterialOf`, shares the graft):
 * `bakedLightOf` lets a merged draw take the same graft as its pieces (`weaponMerge3d`).
 */
const bakedByMaterial = new WeakMap<THREE.Material, BakedLight>()
const bakedByHook = new WeakMap<object, BakedLight>()

/** bakedLightOf: the baked light grafted onto `material` (or onto the material whose hook it shares), null if none. */
export function bakedLightOf(material: THREE.Material): BakedLight | null {
  return bakedByMaterial.get(material) ?? bakedByHook.get(material.onBeforeCompile) ?? null
}

/**
 * PROBE_GAIN: the probe factor k on the baked probe bounce (Library indirect-scale.md Round 4,
 * SOLVED.md "the value of k"): k = 2.0 (10-90% of the error grid 1.5 to 2.5) on the decoded SDR
 * chain, paper white 200 nits and psSdrGamma 1/1.3, the chain this view's game grade runs
 * (postFx3d PAPER_WHITE_NITS, SDR_GAMMA). MEASURED-FROM-IMAGE, not a decode: solved from one
 * shipped Live Fire frame through the decoded display chain, as lit = sun + k x probe + sky
 * (indirect-scale.md "Solve (tower)", k = (S + Sky_s - R' Sky_d) / (R' P_d - P_s)), so k scales the
 * probe bounce only, never the sky term. Its source in the game is OPEN (no CPU fill or shader
 * constant found multiplies the stlm probe by more than 1), and it closes with a second shipped
 * frame. A constant on every surface the baked graft lights, the map and the characters alike,
 * before the CVW multipliers (they multiply the bounce as the deferred pass sees it). Not on the
 * level haze's air probes (`lighting.ts` hazeAirScale): their texel scale is a separate OPEN item.
 * Native maps only: a Forge map's probes take PROBE_GAIN_FORGE (`probeGainOf`).
 */
export const PROBE_GAIN = 2.0
/** PROBE_GAIN_NATIVE: the probe factor k on a native map's offline `stlm` bake (PROBE_GAIN). */
export const PROBE_GAIN_NATIVE = PROBE_GAIN
/**
 * PROBE_GAIN_FORGE: the probe factor on a Forge map's own bake (its lightprobes.blob), 1.0. The
 * game's Forge baker renders its cube faces at exposure 1 (postprocessForceExposureToOne, set at
 * 0x142cfed30), clamps them at 10 per channel, stores each texel as the cosine-weighted mean
 * radiance (irradiance / pi, program 3db8f5c9 at cosine power 1) and scales it only by
 * ForgeBakeBounceAmplificationFactor (default 1.0) before the pack: the unit the run-time pass
 * e3685f08 shades with, and that pass has no gain (Library indirect-scale.md "Forge maps"
 * section 5, CONFIRMED for the bake chain; that the blob's loader adds nothing is INFERRED). Live
 * Fire's k = 2 was measured on the offline bake and does not carry over: drawn at 2 a Forge map
 * doubled its probe bounce (Solitude's is blue, region mean blue over red 1.45).
 */
export const PROBE_GAIN_FORGE = 1.0
/**
 * probeGainOf: the probe factor for a map whose probes are (`forgeBake` true) or are not its
 * Forge variant's own lightprobes.blob. The map GLB says which: `asset.extras.forgeProbes`
 * (mapmesh ForgeProbesKey), true exactly when the probes are the blob (a Forge canvas carries no
 * probes of its own: fo11_blank's two stlm tags have 0 regions).
 */
export function probeGainOf(forgeBake: boolean): number {
  return forgeBake ? PROBE_GAIN_FORGE : PROBE_GAIN_NATIVE
}
/** isForgeProbeBake: whether a map GLB's asset extras mark its probes as the Forge variant's own bake (`forgeProbes`). */
export function isForgeProbeBake(assetExtras: unknown): boolean {
  return (assetExtras as { forgeProbes?: unknown } | null | undefined)?.forgeProbes === true
}

/**
 * GLOBAL_CUBE_MASK_EXPONENT: the power of the probe sky visibility the global cube is masked by,
 * 2. The deferred reflection pass multiplies the global fill by ccApplySkyvis x skyvis^2
 * (Library reflection-probe-volumes.md section 2 step 5, forge-reflections.md item 3; ccApplySkyvis
 * is the render setting RenderCubemapSkyvisFactor, default 1.0, registered at 0x1402ef850).
 * INFERRED: skyvis is the same probe sky visibility the diffuse pass reads (the buffer behind
 * ccSkyvisBindlessIndex is not traced), here before the camera-distance ramps.
 */
export const GLOBAL_CUBE_MASK_EXPONENT = 2
/**
 * The global cube's mask uniform, ONE object shared by every grafted material: x 1 where the
 * reflection is the global cube (`setGlobalCubeMask`), y the exponent. A uniform switch: no program
 * changes.
 */
const globalCubeMaskUniform: THREE.IUniform<THREE.Vector2> = { value: new THREE.Vector2(0, GLOBAL_CUBE_MASK_EXPONENT) }
/** The map's own state (`setGlobalCubeMask`) and the diagnostic hook's (`__it3dCubeMask`), combined into the uniform. */
const globalCubeMaskState = { map: false, on: true, exponent: GLOBAL_CUBE_MASK_EXPONENT }
function applyGlobalCubeMask(): void {
  globalCubeMaskUniform.value.set(globalCubeMaskState.map && globalCubeMaskState.on ? 1 : 0, globalCubeMaskState.exponent)
}
/**
 * setGlobalCubeMask: whether the map's reflection is its global cube (`Lighting.captureProbes`: a
 * Forge map with no Reflection Volume), which turns the sky visibility mask on.
 */
export function setGlobalCubeMask(on: boolean): void {
  // A new map starts from the data's values, whatever the diagnostic hook set before.
  Object.assign(globalCubeMaskState, { map: on, on: true, exponent: GLOBAL_CUBE_MASK_EXPONENT })
  applyGlobalCubeMask()
}
/**
 * THE LIGHT-TERM DIAGNOSTIC HOOKS, for separating light terms live in DevTools without a build. Not
 * tuning knobs: the shipped values come from the game data (PROBE_GAIN_NATIVE, PROBE_GAIN_FORGE,
 * the mask on and squared), and a value set here lasts only until the next map is placed.
 * - `window.__it3dProbeGain`: get `{ native, forge, current }`; set `{ native?, forge? }` writes the
 *   current map's shared `uProbeGain` with the value for its bake (map, players and first-person rig
 *   alike: one uniform object).
 * - `window.__it3dCubeMask`: get `{ on, exponent, active }`; set `{ on?, exponent? }` writes the
 *   global cube's shared `uGlobalCubeMask` (`active`: the map's reflection is the global cube).
 * Uniform writes only: no program changes, nothing runs per frame.
 */
let liveBakedLight: BakedLight | null = null

/** What `bakedHwProbe` asked for and what the bound atlas lets it do (`window.__it3dBakedHwProbe`, logged by the A/B). */
export interface HwProbeMode { asked: boolean; effective: boolean; filter: 'linear' | 'nearest' | 'none'; type: 'float' | 'half' | 'other' | 'none'; floatLinear: boolean }

/**
 * hwProbeUsable: one hardware bilinear fetch matches the shader's four only on a texture filtered linearly at both
 * min and mag that the GPU can filter (a float texture needs OES_texture_float_linear: without it a linear float
 * texture is incomplete and reads as nearest at best).
 */
export function hwProbeUsable(t: THREE.Texture | null | undefined, floatLinear: boolean): boolean {
  if (!t) return false
  if (t.minFilter !== THREE.LinearFilter || t.magFilter !== THREE.LinearFilter) return false
  return t.type !== THREE.FloatType || floatLinear
}

/**
 * resolveHwProbe: writes `BAKED_PROBE_FILTER` from the `bakedHwProbe` knob and the texture the live baked light's
 * `uBakedIrr` holds now (the atlas, or the occlusion's store once written), each frame. The lamp atlas is a float
 * texture made nearest (clusteredLights appendLampData), so asked with float-linear available the atlas is
 * switched to linear (once, re-uploaded; every texelFetch reader ignores the filter); without it the knob stays
 * on the manual path (Codex review, Round 6).
 */
export function resolveHwProbe(asked: boolean, floatLinear: boolean): HwProbeMode {
  const t = liveBakedLight?.boundAtlas
  if (asked && t && t.type === THREE.FloatType && floatLinear && t instanceof THREE.DataTexture && t.minFilter !== THREE.LinearFilter) {
    t.minFilter = t.magFilter = THREE.LinearFilter
    t.needsUpdate = true
  }
  const effective = asked && hwProbeUsable(t, floatLinear)
  BAKED_PROBE_FILTER.uBakedHwProbe.value = effective ? 1 : 0
  return {
    asked,
    effective,
    filter: !t ? 'none' : t.minFilter === THREE.LinearFilter && t.magFilter === THREE.LinearFilter ? 'linear' : 'nearest',
    type: !t ? 'none' : t.type === THREE.FloatType ? 'float' : t.type === THREE.HalfFloatType ? 'half' : 'other',
    floatLinear,
  }
}
const probeGainHook = { native: PROBE_GAIN_NATIVE, forge: PROBE_GAIN_FORGE }
if (typeof window !== 'undefined') {
  Object.defineProperty(window, '__it3dProbeGain', {
    configurable: true,
    get: () => ({ ...probeGainHook, current: liveBakedLight ? (liveBakedLight.forgeBake ? 'forge' : 'native') : null }),
    set: (v: { native?: number; forge?: number } | null) => {
      if (typeof v?.native === 'number' && Number.isFinite(v.native)) probeGainHook.native = v.native
      if (typeof v?.forge === 'number' && Number.isFinite(v.forge)) probeGainHook.forge = v.forge
      liveBakedLight?.setProbeGain(liveBakedLight.forgeBake ? probeGainHook.forge : probeGainHook.native)
    },
  })
  Object.defineProperty(window, '__it3dCubeMask', {
    configurable: true,
    get: () => ({ on: globalCubeMaskState.on, exponent: globalCubeMaskState.exponent, active: globalCubeMaskState.map }),
    set: (v: { on?: boolean; exponent?: number } | null) => {
      if (typeof v?.on === 'boolean') globalCubeMaskState.on = v.on
      if (typeof v?.exponent === 'number' && Number.isFinite(v.exponent)) globalCubeMaskState.exponent = v.exponent
      applyGlobalCubeMask()
    },
  })
}

/** globalCubeMaskValue: the mask uniform's current value (x on, y exponent), for tests and checks. */
export function globalCubeMaskValue(): { on: number; exponent: number } {
  return { on: globalCubeMaskUniform.value.x, exponent: globalCubeMaskUniform.value.y }
}

// The reflection correction's share of the view's indirect light (FRAGMENT_APPLY): a captured
// probe's radiance dims by the light the view once kept over the view's indirect light, and that
// kept light counted this share where the baked light is weaker. It no longer lights anything
// diffusely (the game has no lift; it stood in for the game's auto exposure reopening in a dark
// room), and it serves only that specular ratio, whose role is an open question.
export const BAKED_LIFT = 0.3

/** Number of vec4 per region in `uBaked`. */
export const BAKED_ROWS = 4

/**
 * packBakedRegions packs the regions into the single `uBaked` array: per region r, four vec4
 * starting at r * BAKED_ROWS:
 * - row 0: min.xyz, base (the region's first probe);
 * - row 1: max.xyz, blend.x (horizontal blend);
 * - row 2: grid.xyz (probes per axis), blend.y (vertical blend);
 * - row 3: moments base (the region's first moments slot, -1 without moments), normal bias (the
 *   game's m_normalBias), the region's priority (the same-priority group key in the shader), 0.
 * Slots without a region hold min = max = 0, grid 1, base 0, blend 1, no moments (never read: the
 * shader stops at `uBakedCount`). A single, already-flat array: one upload per material change.
 */
export function packBakedRegions(regions: readonly BakedRegion[]): Float32Array {
  const out = new Float32Array(MAX_REGIONS * BAKED_ROWS * 4)
  for (let r = 0; r < MAX_REGIONS; r++) {
    const region = regions[r]
    const o = r * BAKED_ROWS * 4
    if (!region) {
      out.set([0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, -1, 0, 0, 0], o)
      continue
    }
    out.set([region.min.x, region.min.y, region.min.z, region.base], o)
    out.set([region.max.x, region.max.y, region.max.z, region.blend.x], o + 4)
    out.set([region.count.x, region.count.y, region.count.z, region.blend.y], o + 8)
    const momentsBase = region.momentsBase ?? -1
    out.set([momentsBase, momentsBase >= 0 ? region.normalBias ?? 0 : 0, region.priority, 0], o + 12)
  }
  // Never written after the pack (a new set of regions packs a new array): a program checks it by
  // identity alone (`arrayUniformCache3d`).
  return trackArrayValue(out)
}

/**
 * momentsWeight: the game's per-corner weight factor inside its moments branch (Library
 * indirect-scale.md Round 3, "Fix for onyx" item 2; e3685f08 DXIL lines 1290-1302, 1355-1397), the
 * TS mirror of the shader's `bakedMomentsWeight` (kept term for term the same, tested here):
 * `align` the face term (0.5 + 0.5 cos)^2 + 0.2, `d` the biased corner distance, `mean` and
 * `mean2` the probe's moments toward it.
 */
export function momentsWeight(align: number, d: number, mean: number, mean2: number): number {
  const variance = mean2 - mean * mean
  let phi = align
  if (d > mean) {
    const dm = d - mean
    const q = (variance + 0.02) / (variance + 0.02 + dm * dm)
    phi *= Math.max(0.05, 1.07526886 * Math.max(0, q * q * q - 0.07))
  }
  return phi < 0.2 ? 25 * phi * phi * phi : phi
}

/**
 * regionEdgeWeight: the game's region edge weight (Library indirect-scale.md Round 4, "region
 * edge"; e3685f08 DXIL lines 983-1018), the TS mirror of the shader's edge fade (kept term for
 * term the same, tested here): the product of six saturates, `saturate((p - loW) * s)` and
 * `saturate((hiW - p) * s)` per axis, on the region's bounds `lo`/`hi` widened by the blend
 * radius (`blendXY` on x and y, `blendZ` on z: the map's fade widths in world units, the DXIL
 * m_boundsMin/Max are the grid box minus that radius), scale `s = 0.5 / radius` per axis (the
 * radius floored at 1e-4: a zero blend radius is a hard edge), times the region weight
 * (`weight`, the region transform's w: 1.0 for onyx's world-space regions).
 */
export function regionEdgeWeight(
  p: [number, number, number],
  lo: [number, number, number],
  hi: [number, number, number],
  blendXY: number,
  blendZ: number,
  weight: number,
): number {
  // The 1e-4 floor: a zero blend radius is a hard edge (dividing by it gives Infinity/NaN).
  const radius: [number, number, number] = [Math.max(blendXY, 1e-4), Math.max(blendXY, 1e-4), Math.max(blendZ, 1e-4)]
  const s: [number, number, number] = [0.5 / radius[0], 0.5 / radius[1], 0.5 / radius[2]]
  let w = weight
  for (let a = 0; a < 3; a++) {
    w *= Math.min(Math.max((p[a] - (lo[a] - radius[a])) * s[a], 0), 1)
    w *= Math.min(Math.max((hi[a] + radius[a] - p[a]) * s[a], 0), 1)
  }
  return w
}

/**
 * compositeRegions: the game's same-priority compositing (Library indirect-scale.md Round 4;
 * e3685f08 DXIL lines 933-970), the TS mirror of the shader's region loop (tested here):
 * `groups` are the runs of consecutive same-priority regions, highest first. Each group sums
 * its region weights times irradiance, and the sum is divided by the weight sum when it exceeds
 * 1; the groups are then composited front to back with weight the uncovered share (1 - acc),
 * stopping once the covered share reaches 1.
 */
export function compositeRegions(groups: readonly { weights: readonly number[]; values: readonly number[] }[]): { sum: number; rest: number } {
  let sum = 0
  let rest = 1
  for (const group of groups) {
    if (rest < 1e-3) break
    let gw = 0
    let ge = 0
    for (let i = 0; i < group.weights.length; i++) {
      gw += group.weights[i]
      ge += group.weights[i] * group.values[i]
    }
    if (gw > 1) ge /= gw
    sum += rest * ge
    rest *= 1 - Math.min(gw, 1)
  }
  return { sum, rest }
}

/**
 * The vertex's world position: through the batch's or the instance's matrix first when the mesh is
 * a `BatchedMesh` or an `InstancedMesh` (the variant layer's batches, `layerBatch3d`), as three's
 * own `worldpos_vertex` does.
 */
const BAKED_WORLD = /* glsl */ `vec4 bakedLocal = vec4(transformed, 1.0);
#ifdef USE_BATCHING
bakedLocal = batchingMatrix * bakedLocal;
#endif
#ifdef USE_INSTANCING
bakedLocal = instanceMatrix * bakedLocal;
#endif
vBakedWorld = (modelMatrix * bakedLocal).xyz;`

const VERTEX_HEAD = /* glsl */ `
varying vec3 vBakedWorld;`

const FRAGMENT_HEAD = /* glsl */ `
#define BAKED_REGIONS ${MAX_REGIONS}
#define BAKED_ROWS ${BAKED_ROWS}
#define BAKED_PROBE_UNIFORMS
uniform sampler2D uBakedIrr;
uniform float uBakedColumns;
uniform vec2 uBakedSize;
uniform int uBakedCount;
// Per region: min.xyz + base, max.xyz + blend x, grid.xyz + blend y, moments base + normal bias
// + priority (see packBakedRegions).
uniform vec4 uBaked[BAKED_REGIONS * BAKED_ROWS];
// The atlas's first row of moments tiles (bakedLight momentsSlot).
uniform float uBakedMomentsRow;
uniform float uBakedOn;
// 1: a probe's irradiance in one hardware bilinear fetch (mapTerms3d BAKED_PROBE_FILTER, perfToggles3d bakedHwProbe).
uniform float uBakedHwProbe;
uniform float uLevelReflection;
uniform float uBakedIntensity;
// The probe factor k on the probe bounce (bakedLightShader PROBE_GAIN).
uniform float uProbeGain;
// The global cube's sky visibility mask (setGlobalCubeMask): x on (1) or off (0), y the exponent.
uniform vec2 uGlobalCubeMask;
// The level's Dynamic Sky light (dwsg, GLB extras levelupSky; Library sky-consumer.md):
// uSkyColors in the tag's order +Z, +X, -X, +Y, -Y; uSkyTint = Sky Tint x Sky Intensity (0: no sky
// term); uStaticTint = Static Tint x Static Tint Intensity, the probe term's multiplier.
// Five vec3, not an array: three uploads an array on every material change, a vec3 only when it changes.
uniform vec3 uSkyColors0;
uniform vec3 uSkyColors1;
uniform vec3 uSkyColors2;
uniform vec3 uSkyColors3;
uniform vec3 uSkyColors4;
uniform vec3 uSkyTint;
uniform vec3 uStaticTint;
// The level's CVW Light Controls (bakedLight CvwControls): x sky scalar, y bounce scalar, z indirect
// near distance, w 1 / (far - near) (cvwRcp: CVW_RCP_EQUAL when equal, the game's +inf, so the far
// amount holds past near: every Forge canvas); and x/y the indirect near/far amount, z the
// bounce shaping, w the gBufferMask (bit 0 CVW Enabled, bit 1 for first person objects).
uniform vec4 uCvwIndirect;
uniform vec4 uCvwAmount;
// This material's per-part CVW bits (bakedLightShader setCvwFlags): 0 never passes.
uniform float uCvwFlags;
// The level's CVW direct light (bakedLight CvwDirect, cvwDirectUniforms): xyz the direction in the
// three world frame as supplied (not normalized), w the first-person intensity; the color; and
// x/y the near/far amount (Direct Light Intensity x Near/Far Amount), z the near distance, w
// 1 / (far - near) (cvwRcp, as the indirect one). All zero without the export's direct half.
uniform vec4 uCvwDirectDir;
uniform vec3 uCvwDirectColor;
uniform vec4 uCvwDirectRamp;
// The deferred pass's camera-distance ramps (bakedLight DepthRamps): x near value, y far value,
// z near distance, w 1 / (far - near) (0 when equal); (1, 1, 0, 0) without them.
uniform vec4 uRampSky;
uniform vec4 uRampProbe;
uniform vec4 uRampMaster;
// The light terms diagnostic (lightTerms3d): sky and bounce multipliers, 1 unless the lead sets them.
uniform float uTermSky;
uniform float uTermBounce;
${LIGHT_TERM_FILL_PARS}
varying vec3 vBakedWorld;

// The game's CVW multipliers (Library indirect-scale.md Round 3 section 1; e3685f08 DXIL
// 6491-6536): x on the sky term, y on the probe bounce, at camera distance d and world normal up
// component nz. Mirrored term for term by bakedLightShader.cvwScalars.
vec2 bakedCvw(float d, float nz) {
  int g = int(uCvwFlags + 0.5);
  int mask = int(uCvwAmount.w + 0.5);
  if (!((g & 1 & mask) != 0 && ((g & 2) == 0 || (g & 2 & mask) != 0))) return vec2(1.0);
  float t = mix(uCvwAmount.x, uCvwAmount.y, clamp((d - uCvwIndirect.z) * uCvwIndirect.w, 0.0, 1.0));
  return vec2(1.0 + (uCvwIndirect.x - 1.0) * t, (1.0 + (uCvwIndirect.y - 1.0) * t) * (1.0 - uCvwAmount.z * clamp(-nz, 0.0, 1.0)));
}

// The CVW direct light's strength at camera distance d (Library indirect-scale.md "CVW direct
// light", 9f9792d4): 0 when the part's bits fail the indirect half's mask test; the first-person
// intensity flat on a first-person part (bit 1), no distance ramp; else the near/far amounts over
// the direct near..far distance. Mirrored term for term by bakedLightShader.cvwDirectStrength.
float bakedCvwDirectStrength(float d) {
  int g = int(uCvwFlags + 0.5);
  int mask = int(uCvwAmount.w + 0.5);
  if (!((g & 1 & mask) != 0 && ((g & 2) == 0 || (g & 2 & mask) != 0))) return 0.0;
  if ((g & 2) != 0) return uCvwDirectDir.w;
  return mix(uCvwDirectRamp.x, uCvwDirectRamp.y, clamp((d - uCvwDirectRamp.z) * uCvwDirectRamp.w, 0.0, 1.0));
}

// A depth ramp at camera distance d (e3685f08 DXIL 3442-3475): near + sat((d - nearDistance) x
// inv) x (far - near). Mirrored term for term by bakedLightShader.depthRampAt.
float bakedRamp(vec4 r, float d) {
  return r.x + clamp((d - r.z) * r.w, 0.0, 1.0) * (r.y - r.x);
}

// The game's own octahedral encoding, Halo axes: center = +Z, columns +X, rows +Y.
vec2 bakedOct(vec3 n) {
  n /= abs(n.x) + abs(n.y) + abs(n.z);
  vec2 p = n.xy;
  if (n.z < 0.0) p = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return p;
}

// rgb: the probe's irradiance toward oct; a: 1 + its sky visibility as stored (r8), both bilinear
// in the tile.
vec4 bakedProbe(float k, vec2 oct) {
  vec2 tile = vec2(mod(k, uBakedColumns), floor(k / uBakedColumns));
  vec2 px = tile * ${PROBE_TILE}.0 + 1.0 + (oct * 0.5 + 0.5) * ${PROBE_INNER}.0;
  // The atlas samples linearly (bakedLight's LinearFilter; every texelFetch reader is unaffected):
  // the same four texels and weights, the weights in the hardware's fixed point.
  // The bound texture's own size: the occlusion's store (indirectAo3d) is taller than the atlas.
  if (uBakedHwProbe > 0.5) return textureLod(uBakedIrr, px / vec2(textureSize(uBakedIrr, 0)), 0.0);
  vec2 texel = px - 0.5;
  ivec2 p = ivec2(floor(texel));
  vec2 f = fract(texel);
  vec4 a = mix(texelFetch(uBakedIrr, p, 0), texelFetch(uBakedIrr, p + ivec2(1, 0), 0), f.x);
  vec4 b = mix(texelFetch(uBakedIrr, p + ivec2(0, 1), 0), texelFetch(uBakedIrr, p + ivec2(1, 1), 0), f.x);
  return mix(a, b, f.y);
}

// The tile's alpha: 1 active probe, 0 buried probe.
float bakedActive(float k) {
  ivec2 tile = ivec2(int(mod(k, uBakedColumns)), int(floor(k / uBakedColumns)));
  return texelFetch(uBakedIrr, tile * ${PROBE_TILE} + 1, 0).a;
}

// Moments slot m's (mean distance, mean squared distance) toward oct, bilinear in its tile: two
// slots per 16 x 16 tile, the even one in RG and the odd one in BA, ${MOMENTS_COLUMNS} tiles per
// row from uBakedMomentsRow (bakedLight momentsSlot); the tile's frame is the irradiance's.
vec2 bakedMoments(float m, vec2 oct) {
  float pair = floor(m * 0.5);
  vec2 tile = vec2(mod(pair, ${MOMENTS_COLUMNS}.0), floor(pair / ${MOMENTS_COLUMNS}.0));
  vec2 px = tile * ${MOMENTS_TILE}.0 + vec2(0.0, uBakedMomentsRow) + 1.0 + (oct * 0.5 + 0.5) * ${MOMENTS_INNER}.0;
  vec2 texel = px - 0.5;
  ivec2 p = ivec2(floor(texel));
  vec2 f = fract(texel);
  vec4 a = mix(texelFetch(uBakedIrr, p, 0), texelFetch(uBakedIrr, p + ivec2(1, 0), 0), f.x);
  vec4 b = mix(texelFetch(uBakedIrr, p + ivec2(0, 1), 0), texelFetch(uBakedIrr, p + ivec2(1, 1), 0), f.x);
  vec4 s = mix(a, b, f.y);
  return mod(m, 2.0) < 0.5 ? s.rg : s.ba;
}

// The game's corner weight factor inside its moments branch (Library indirect-scale.md Round 3,
// "Fix for onyx" item 2; e3685f08 DXIL lines 1290-1302, 1355-1397); align = the face term, d the
// biased corner distance, mo the probe's moments toward it. Mirrored term for term by
// bakedLightShader.momentsWeight.
float bakedMomentsWeight(float align, float d, vec2 mo) {
  float variance = mo.y - mo.x * mo.x;
  float phi = align;
  if (d > mo.x) {
    float dm = d - mo.x;
    float q = (variance + 0.02) / (variance + 0.02 + dm * dm);
    phi *= max(0.05, 1.07526886 * max(0.0, q * q * q - 0.07));
  }
  return phi < 0.2 ? 25.0 * phi * phi * phi : phi;
}

// Region r's irradiance at point p (normal n, view direction v toward the camera, Halo axes);
// w = its share (0 outside the box, ramps on the blend edge, 0 if no corner weighs); vis = its sky
// visibility, each probe's sample squared, then weighted as the irradiance (the game's skyVisRaw).
vec3 bakedRegion(int r, vec3 p, vec3 n, vec3 v, vec2 oct, out float w, out float vis) {
  vec4 row0 = uBaked[r * BAKED_ROWS];
  vec4 row1 = uBaked[r * BAKED_ROWS + 1];
  vec4 row2 = uBaked[r * BAKED_ROWS + 2];
  vec4 row3 = uBaked[r * BAKED_ROWS + 3];
  vec3 lo = row0.xyz;
  vec3 hi = row1.xyz;
  vec3 c = row2.xyz;
  float base = row0.w;
  // The region's moments (Library native-probe-moments.md): its first slot, -1 for none, and the
  // game's m_normalBias. Without them the plain path below stays as it was, with no test.
  float momentsBase = row3.x;
  bool moments = momentsBase >= 0.0;
  vec3 momentsBias = row3.y * (n + 4.0 * v);
  vec2 b = max(vec2(row1.w, row2.w), vec2(1e-3));
  // The game's region edge weight (Library indirect-scale.md Round 4, "region edge";
  // e3685f08 DXIL lines 983-1018): the product of six saturates on the bounds widened by the
  // blend radius (xy b.x, z b.y: the map's fade widths in world units, the DXIL m_boundsMin/Max
  // are the grid box minus that radius), scale 0.5 / radius per axis, times the region weight
  // (the region transform's w, 1.0 for onyx's world-space regions: it packs none). Mirrored
  // term for term by bakedLightShader.regionEdgeWeight.
  // The 1e-4 floor: a zero blend radius is a hard edge (dividing by it gives NaN through clamp).
  vec3 radius = max(vec3(b.x, b.x, b.y), vec3(1e-4));
  vec3 e = clamp((p - (lo - radius)) / (2.0 * radius), 0.0, 1.0) * clamp((hi + radius - p) / (2.0 * radius), 0.0, 1.0);
  w = e.x * e.y * e.z;
  vis = 0.0;
  if (w <= 0.0) return vec3(0.0);
  // Probes at cell centers: probe i is at lo + (i + 0.5) * spacing.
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
    float k = base + q.x + c.x * (q.y + c.y * q.z);
    // Without moments, buried probes (every texel of the tile zero) are skipped. The game has no
    // such skip: its moments test excludes them, so the plain path matches the game only where that
    // test would exclude the probe (Library indirect-scale.md Round 3, "buried corners"). With
    // moments every corner goes through the test, as in the game.
    if (!moments && bakedActive(k) <= 0.0) continue;
    // Each trilinear factor floored at 0.001, weight = prod_axes max(0.001, tri) (Library
    // indirect-scale.md Round 3; e3685f08 DXIL lines 1148-1162).
    vec3 tri = max(mix(1.0 - f, f, off), vec3(0.001));
    vec3 probe = lo + (q + 0.5) * spacing;
    vec3 toProbe = probe - p;
    float d = length(toProbe);
    float face = d > 1e-4 ? (dot(toProbe / d, n) + 1.0) * 0.5 : 1.0;
    // The face (align) term (0.5 + 0.5 cos)^2 + 0.2 (DXIL lines 1263-1289).
    float align = face * face + 0.2;
    float weight = tri.x * tri.y * tri.z;
    if (moments) {
      // The game's moments test (indirect-scale.md Round 3): m = p - corner + b (N + 4V), its
      // length against the probe's moments toward m / |m|.
      vec3 m = p - probe + momentsBias;
      float md = length(m);
      vec2 mo = bakedMoments(momentsBase + q.x + c.x * (q.y + c.y * q.z), bakedOct(md > 1e-6 ? m / md : n));
      weight *= bakedMomentsWeight(align, md, mo);
    } else {
      weight *= align;
    }
    vec4 e = bakedProbe(k, oct);
    // A buried tile's alpha is 0 (no visibility), an active one's 1 + its visibility.
    float sv = max(e.a - 1.0, 0.0);
    sum += weight * e.rgb;
    visSum += weight * sv * sv;
    total += weight;
  }
  if (moments ? total <= 0.0 : total < 1e-5) {
    w = 0.0;
    return vec3(0.0);
  }
  vis = visSum / total;
  return sum / total;
}

// The game's ambient cube of the five sky colors (Library probe-visibility.md section 3, DXIL):
// each axis takes its signed band by N squared, and -Z is half of +Z.
vec3 bakedSkyAmbient(vec3 n) {
  vec3 q = n * n;
  return q.x * (n.x > 0.0 ? uSkyColors1 : uSkyColors2)
    + q.y * (n.y > 0.0 ? uSkyColors3 : uSkyColors4)
    + q.z * (n.z > 0.0 ? uSkyColors0 : 0.5 * uSkyColors0);
}

// Baked irradiance at the point (three frame) at probe factor 1; rest = the share no region covers;
// extra = what the probe factor k and the part's CVW multipliers add to it; skyVis = the probes' sky
// visibility at the point, before the camera-distance ramps (the global cube's mask reads it).
vec3 bakedIrradiance(vec3 pThree, vec3 nThree, out float rest, out vec3 extra, out float skyVis) {
  vec3 n = normalize(vec3(nThree.x, -nThree.z, nThree.y));
  // The game samples at the surface point itself, no normal offset (Library indirect-scale.md
  // Round 3, "sample point"; e3685f08 DXIL lines 902-925). onyx's former 0.15 u offset was its own.
  vec3 p = vec3(pThree.x, -pThree.z, pThree.y);
  // V: toward the camera (the game's view cbuffer register 7, INFERRED the camera; Library
  // indirect-scale.md Round 3), for the moments bias.
  vec3 vThree = normalize(cameraPosition - pThree);
  vec3 v = vec3(vThree.x, -vThree.z, vThree.y);
  vec2 oct = bakedOct(n);
  vec3 sum = vec3(0.0);
  float vis = 0.0;
  rest = 1.0;
  // The game's same-priority compositing (Library indirect-scale.md Round 4; e3685f08 DXIL
  // lines 933-970): regions are packed highest priority first, so a group is the run of
  // consecutive regions sharing row3.z; each group sums its weights times irradiance (sky
  // visibility weighted the same way), normalizes by its weight sum above 1, and is
  // composited front to back with the uncovered share, stopping once the covered share
  // reaches 1. Mirrored term for term by bakedLightShader.compositeRegions.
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
      vec3 e = bakedRegion(g, p, n, v, oct, w, rv);
      gw += w;
      ge += w * e;
      gv += w * rv;
      groupSize++;
    }
    if (gw > 1.0) { ge /= gw; gv /= gw; }
    sum += rest * ge;
    vis += rest * gv;
    rest *= 1.0 - min(gw, 1.0);
    r += groupSize - 1; // the group had at least one region; step to the next priority
  }
  // The sky term (Library sky-consumer.md F1): what no probe covers takes the game's own bias
  // 0.6 + 0.4 N.z (e3685f08 DXIL 6206-6207, 6237-6238: the literals 0x3FE3333340000000 = 0.6 and
  // 0x3FD99999A0000000 = 0.4; the Library's F1 read them as 0.3 and 0.2). Every material's
  // uncovered share takes it on the G-buffer normal's z (DXIL 3428-3434, %139); only G-buffer
  // material type 6 (DXIL 3476) adds a second pass on a tangent-projected view vector, not a map's.
  vis += rest * (0.6 + 0.4 * n.z);
  skyVis = vis;
  // The deferred pass's camera-distance ramps (e3685f08 DXIL 3442-3475, 6237-6246; Library
  // sky-consumer.md F1/F2): the probe bounce takes master x probe depth; the sky visibility blends
  // from the same bias toward vis x sky depth by master, so past the master's far distance the
  // sky term keeps the bias and the bounce goes to the far value.
  float camDistance = length(cameraPosition - pThree);
  float master = bakedRamp(uRampMaster, camDistance);
  vis = mix(0.6 + 0.4 * n.z, vis * bakedRamp(uRampSky, camDistance), master);
  vec3 sky = bakedSkyAmbient(n) * uSkyTint * vis * uTermSky;
  vec3 bounce = sum * uStaticTint * (master * bakedRamp(uRampProbe, camDistance)) * uTermBounce;
  // The probe factor k (PROBE_GAIN) on the bounce, then a character or first-person part's CVW
  // multipliers (1 on every map material): diffuse = k bounce cvw.y + sky cvw.x (bakedDiffuseTerms).
  // Kept apart from the plain light: the game applies them to these two diffuse terms only, so the
  // view's lift and the reflection correction below read the light at k = 1, as they were set.
  vec2 cvw = bakedCvw(camDistance, n.z);
  extra = (bounce * (uProbeGain * cvw.y - 1.0) + sky * (cvw.x - 1.0)) * uBakedIntensity;
  // Same linear unit as the probe term, no pi between them (sky-consumer.md section 3).
  return (bounce + sky) * uBakedIntensity;
}`

const FRAGMENT_APPLY = /* glsl */ `
#if defined( RE_IndirectDiffuse )
${mapTermGate('MAP_BAKED_ON', 'uMapTermsA.y')}
if (uBakedOn > 0.5 && MAP_BAKED_ON) {
  float bakedRest;
  vec3 bakedExtra;
  float bakedSkyVis;
  vec3 baked = bakedIrradiance(vBakedWorld, inverseTransformDirection(geometryNormal, viewMatrix), bakedRest, bakedExtra, bakedSkyVis);
#if defined( RE_IndirectSpecular )
  // The reflection correction, unchanged by the diffuse below: a captured probe's radiance dims by
  // the ratio of the light the view once kept (the baked light, plus a share of the view's own
  // indirect light, BAKED_LIFT where the baked light is weaker) to the view's indirect light, both
  // read before the baked light replaces it. Level cubes carry their own radiance.
  float viewLight = luminance(irradiance + iblIrradiance);
  float dim = clamp(1.0 - luminance(baked) / max(viewLight, 1e-4), 0.0, 1.0);
  float keep = bakedRest + (1.0 - bakedRest) * ${BAKED_LIFT.toFixed(2)} * dim;
  vec3 keptLight = baked + keep * irradiance;
  keptLight += iblIrradiance * mix(keep, bakedRest, uLevelReflection);
  float reflect = clamp(luminance(keptLight) / max(viewLight, 1e-4), 0.0, 1.0);
  radiance *= mix(reflect, 1.0, uLevelReflection);
  clearcoatRadiance *= mix(reflect, 1.0, uLevelReflection);
  // The global cube's sky visibility mask (setGlobalCubeMask): ccApplySkyvis x skyvis^exponent, on
  // only where the reflection is the global cube (a Forge map with no Reflection Volume).
  float globalCubeMask = mix(1.0, pow(max(bakedSkyVis, 0.0), uGlobalCubeMask.y), uGlobalCubeMask.x);
  radiance *= globalCubeMask;
  clearcoatRadiance *= globalCubeMask;
  // The light terms diagnostic's IBL specular (lightTerms3d).
  radiance *= uTermIblSpecular;
  clearcoatRadiance *= uTermIblSpecular;
#endif
  // The game's diffuse indirect light is its baked probe bounce and sky term alone (bakedIrradiance:
  // the sky term covers what no region does). It has no hemisphere or ambient fill and samples its
  // reflection cubes for specular only (Library reflection-units.md, forward-sun-probe.md,
  // lit-generators.md), so the view's own indirect diffuse (three's HemisphereLight, the probes'
  // and level cubes' IBL diffuse) is replaced, none of it kept.
  irradiance = baked;
  iblIrradiance = vec3(0.0);
  // The probe factor k and the CVW light of a character or first-person part (bakedCvw), on top of
  // the game's diffuse terms and under the occlusion like them.
  irradiance += bakedExtra;
}
#endif`

/**
 * CVW_DIRECT_APPLY: the CVW direct light (Library indirect-scale.md "CVW direct light", the ordinary
 * material branch of the deferred local-light compute 9f9792d4:2504-2665, transcribed term for term;
 * mirrored by `cvwDirectStrength` and `cvwDirectBrdf`), after three's `aomap_fragment` and before
 * the diffuse and specular are summed. Only on a part whose CVW bits pass (`bakedCvwDirectStrength`
 * above 0): the map's materials (bits 0) skip it. The G-buffer terms come from three's physical
 * material, as the sun's and the lamps' game lobe already takes them (`clusteredLightShader`): r the
 * roughness, Target2.z the metalness, Target0.rgb the albedo (`material.diffuseColor` is albedo x
 * (1 - metal), the diffuse's albedo x (1 - Target2.z)), f0 three's specularColor (mix of the
 * dielectric and the albedo by metal, the game's f0 at %300..302), its fourth component the same
 * mix on the albedo's luminance, so f0.a = dot(f0, (0.3086, 0.6094, 0.082)) exactly (the weights sum
 * to 1). q, the G-buffer's material occlusion (Target0.a high nibble): three's `ambientOcclusion`
 * where the material has an aoMap, else 1 (INFERRED: no viewer material carries the game's nibble).
 * pvShaderDebugValues.y is taken as 0 (INFERRED: a debug value). The light has no shadow and no
 * screen occlusion (none in the branch, 2466-2665). L is used as supplied. The game adds its sum
 * times pvExposure into the scene color; three's direct terms are outgoing radiance in the game's
 * unit (the sun's pi and BRDF_Lambert's 1 / pi cancel, `lighting.ts`), and this view applies the
 * exposure once, in its output pass, to everything. Left out of the meter's lighting-only image:
 * the branch writes the scene color only (2666-2723).
 */
const CVW_DIRECT_APPLY = /* glsl */ `
#if defined( RE_IndirectDiffuse )
if (uBakedOn > 0.5 && uLightingOnly < 0.5) {
  float cvwStrength = bakedCvwDirectStrength(length(cameraPosition - vBakedWorld));
  if (cvwStrength > 0.0) {
    vec3 cvwC = uCvwDirectColor * cvwStrength;
    vec3 cvwL = mat3(viewMatrix) * uCvwDirectDir.xyz;
    vec3 cvwH = normalize(cvwL + geometryViewDir);
    float cvwNl = saturate(dot(geometryNormal, cvwL));
    float cvwNv = saturate(dot(geometryNormal, geometryViewDir));
    float cvwNh = saturate(dot(geometryNormal, cvwH));
    float cvwLh = saturate(dot(cvwL, cvwH));
    float cvwR = max(material.roughness, 0.0);
    vec4 cvwF0 = vec4(material.specularColor, dot(material.specularColor, vec3(0.3086, 0.6094, 0.082)));
    vec4 cvwBase = min(cvwF0, vec4(1.0 - cvwR));
    cvwBase = cvwBase + (cvwF0 - cvwBase) * (1.0 - cvwR);
    cvwBase = mix(cvwBase, cvwF0, metalnessFactor);
    vec4 cvwF = cvwBase + (max(vec4(1.0 - cvwR), cvwBase) - cvwBase) * pow(1.0 - cvwLh, 5.0);
#ifdef USE_AOMAP
    float cvwQ0 = saturate(ambientOcclusion);
#else
    float cvwQ0 = 1.0;
#endif
    float cvwAo = 0.1 + 0.9 * cvwQ0;
    float cvwQ = cvwAo * saturate((1.8 * cvwQ0 + 0.2) * cvwAo - 1.0 + cvwNl);
    float cvwFd90 = cvwR * (0.5 + 2.0 * cvwLh * cvwLh) - 1.0;
    float cvwBurley = (1.0 + cvwFd90 * pow(1.0 - cvwNl, 5.0)) * (1.0 + cvwFd90 * pow(1.0 - cvwNv, 5.0));
    float cvwK = (cvwR + 1.0) * (cvwR + 1.0) * 0.25;
    float cvwR4 = cvwR * cvwR * cvwR * cvwR;
    float cvwD = 1.0 + cvwNh * cvwNh * (cvwR4 - 1.0);
    float cvwDen = cvwD * cvwD * (cvwK + cvwNl * (1.0 - cvwK)) * (cvwK + cvwNv * (1.0 - cvwK));
    reflectedLight.directDiffuse += cvwC * cvwNl * (1.0 - cvwR / 3.0) * cvwQ * cvwBurley * (1.0 - cvwF.a) * material.diffuseColor;
    reflectedLight.directSpecular += cvwC * cvwNl * cvwQ * cvwR4 * cvwF.rgb / max(cvwDen, 1e-10);
  }
}
#endif
`

/** Where CVW_DIRECT_APPLY goes: after three's material occlusion, before the light is summed. */
const AOMAP_FRAGMENT = '#include <aomap_fragment>'

/**
 * graftCvwDirect splices CVW_DIRECT_APPLY after three's `aomap_fragment` in a physical program (one
 * with `metalnessmap_fragment`: the branch reads the metalness); any other program is left alone.
 * A uniform-driven branch in the program every baked material already compiles: no new define, no
 * new program.
 */
function graftCvwDirect(shader: { fragmentShader: string }): void {
  const fragment = shader.fragmentShader
  if (!fragment.includes(AOMAP_FRAGMENT) || !fragment.includes('#include <metalnessmap_fragment>')) return
  shader.fragmentShader = fragment.replace(AOMAP_FRAGMENT, `${AOMAP_FRAGMENT}${CVW_DIRECT_APPLY}`)
}

/**
 * cvwDirectUniforms: the shader's three CVW direct uniforms from the level's controls; the direction
 * goes from Halo axes to the three world frame (x, z, -y), as supplied otherwise. All zero without
 * the direct half (a zero color adds nothing).
 */
export function cvwDirectUniforms(d: CvwDirect | null | undefined): { dir: THREE.Vector4; color: THREE.Vector3; ramp: THREE.Vector4 } {
  if (!d) return { dir: new THREE.Vector4(), color: new THREE.Vector3(), ramp: new THREE.Vector4() }
  const [x, y, z] = d.direction
  return {
    dir: new THREE.Vector4(x, z, -y, d.intensityFirstPerson),
    color: new THREE.Vector3(...d.color),
    ramp: new THREE.Vector4(d.nearAmount, d.farAmount, d.near, cvwRcp(d.near, d.far)),
  }
}

/**
 * cvwDirectStrength: the CVW direct light's strength for a part with bits `flags` at camera distance
 * `d`, the TS mirror of the shader's `bakedCvwDirectStrength` (kept term for term the same, tested
 * here): 0 when the bits fail the mask, `intensityFirstPerson` on a first-person part, else
 * lerp(nearAmount, farAmount, sat((d - near) / (far - near))).
 */
export function cvwDirectStrength(c: CvwControls | null | undefined, flags: number, d: number): number {
  const mask = c?.mask ?? 0
  const pass = (flags & 1 & mask) !== 0 && ((flags & 2) === 0 || (flags & 2 & mask) !== 0)
  const direct = c?.direct
  if (!direct || !pass) return 0
  if (flags & 2) return direct.intensityFirstPerson
  const u = cvwDirectUniforms(direct).ramp
  return u.x + (u.y - u.x) * Math.min(Math.max((d - u.z) * u.w, 0), 1)
}

/**
 * cvwDirectBrdf: one channel of CVW_DIRECT_APPLY, the TS mirror (kept term for term the same, tested
 * here): the diffuse and specular the light of strength-times-color `c` adds, given the dots
 * (saturated), roughness `r`, f0 (`f0`, and `f0a` its luminance component), metalness `metal`,
 * albedo `albedo` and the material occlusion `q`.
 */
export function cvwDirectBrdf(o: { c: number; nl: number; nv: number; nh: number; lh: number; r: number; f0: number; f0a: number; metal: number; albedo: number; q: number }): { diffuse: number; specular: number } {
  const remap = (f0: number) => {
    const m = Math.min(f0, 1 - o.r)
    const b = m + (f0 - m) * (1 - o.r)
    return b + (f0 - b) * o.metal
  }
  const fresnel = (b: number) => b + (Math.max(1 - o.r, b) - b) * (1 - o.lh) ** 5
  const F = fresnel(remap(o.f0))
  const Fa = fresnel(remap(o.f0a))
  const sat = (x: number) => Math.min(Math.max(x, 0), 1)
  const ao = 0.1 + 0.9 * o.q
  const Q = ao * sat((1.8 * o.q + 0.2) * ao - 1 + o.nl)
  const fd90 = o.r * (0.5 + 2 * o.lh * o.lh) - 1
  const burley = (1 + fd90 * (1 - o.nl) ** 5) * (1 + fd90 * (1 - o.nv) ** 5)
  const k = (o.r + 1) * (o.r + 1) / 4
  const r4 = o.r ** 4
  const D = 1 + o.nh * o.nh * (r4 - 1)
  const den = D * D * (k + o.nl * (1 - k)) * (k + o.nv * (1 - k))
  return {
    diffuse: o.c * o.nl * (1 - o.r / 3) * Q * burley * (1 - Fa) * o.albedo * (1 - o.metal),
    specular: o.c * o.nl * Q * r4 * F / Math.max(den, 1e-10),
  }
}

/**
 * The baked graft's `uLevelReflection` reads (FRAGMENT_APPLY), rewritten to the table's slot
 * `z` in atlas programs. Matched on the exact statement, decided once at module load like
 * `ATLAS_ENVMAP_STATEMENTS`; the pairs are checked against the FRAGMENT_APPLY source itself
 * (it is the text that reaches the fragment, spliced by `BakedLight.apply`). The material's
 * own `setLevelReflection` value stays set: the plain batch's key reads it.
 */
const ATLAS_LEVEL_STATEMENTS: [string, string][] | null = ((): [string, string][] | null => {
  const pairs: [string, string][] = [
    // `gProbeParam`: the fragment's slot's params row, resolved once at the top of main (probeSlotInit).
    ['keptLight += iblIrradiance * mix(keep, bakedRest, uLevelReflection);', 'keptLight += iblIrradiance * mix(keep, bakedRest, gProbeParam.z);'],
    // FRAGMENT_APPLY's own spelling (no spaces inside the parentheses; seen live: the spaced
    // form never matched, the graft gave up and 48 programs compiled the atlas with three's
    // nonsense CUBEUV defines).
    // The volumes' share (`gVolumeRadiance`, ATLAS_VOLUME_FUNCTIONS) is the level's own cubes: never
    // dimmed by the view ratio, whatever the material's fill probe is.
    ['radiance *= mix(reflect, 1.0, uLevelReflection);', 'radiance = gVolumeRadiance + ( radiance - gVolumeRadiance ) * mix(reflect, 1.0, gProbeParam.z);'],
    ['clearcoatRadiance *= mix(reflect, 1.0, uLevelReflection);', 'clearcoatRadiance *= mix(reflect, 1.0, gProbeParam.z);'],
  ]
  if (!pairs.every(([from]) => FRAGMENT_APPLY.includes(from))) return null
  return pairs
})()

/**
 * probeAtlasGraftReady: every rewrite the atlas programs need is available for this three and
 * this FRAGMENT_APPLY. `Lighting` builds the atlas only when it is: a material bound to the
 * atlas without the full graft compiles three's CUBEUV defines for a non-PMREM image.
 */
export function probeAtlasGraftReady(): boolean {
  return atlasReflectionChunk !== null && ATLAS_ENVMAP_STATEMENTS !== null && ATLAS_LEVEL_STATEMENTS !== null && ATLAS_FRESNEL_STATEMENT !== null
}

/**
 * THE LIGHTING-ONLY IMAGE the auto exposure meters (`autoExposure3d`): while `uLightingOnly` is on,
 * a grafted material writes the diffuse light it receives without its own color (the game meters
 * `g_LightingOnlyTexture`, Library auto-exposure.md), plus the luminance of the light it gives off
 * at the game's radiance (`emitterMeter3d`: METER_GLOW_K x lum of its own light; a batched draw
 * defines METER_GLOW_K from its row). Placed after the emission mark (`emissionMark3d`), whose
 * alpha it keeps. A surface with almost no diffuse color (bare metal) cannot say what light it
 * gets: it writes only its own light, and alpha 0 (which the meter skips) when it has none. With
 * `meterBare` on (the default, the game's) no surface is bare here: `METER_BARE_ALBEDO` gave it white.
 */
const FRAGMENT_LIGHTING_ONLY = /* glsl */ `
#if defined( RE_IndirectDiffuse )
if (uLightingOnly > 0.5) {
#ifndef METER_GLOW_K
#define METER_GLOW_K uMeterGlow
#endif
  vec3 loAlbedo = material.diffuseColor;
  vec3 loLight = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) / max(loAlbedo, vec3(1e-3));
  float loEmit = METER_GLOW_K * dot(max(totalEmissiveRadiance, vec3(0.0)), ${METER_LUMA_GLSL});
  bool loBare = luminance(loAlbedo) < 0.02;
  gl_FragColor = vec4((loBare ? vec3(0.0) : loLight) + vec3(loEmit), loBare && !(loEmit > 0.0) ? 0.0 : gl_FragColor.a);
}
#endif
`

/**
 * METER_BARE_ALBEDO, before the lights: in the meter's pass, with `meterBare` on (`lightTerms3d`,
 * the default), a surface with almost no diffuse color (bare metal) takes a white diffuse color so
 * its light reaches `FRAGMENT_LIGHTING_ONLY` like any other surface's. The game's deferred
 * lighting-only write has no albedo or metal test (CONFIRMED, shbc e3685f08 listing lines
 * 6957-6988: target 1 = pvExposure x lumH(irradiance); the (1 - metal) x albedo factor reaches
 * target 0 only). Three's diffuse terms are linear in the diffuse color, so every other surface's
 * light / albedo is unchanged. A shared uniform: no program variant.
 */
const METER_BARE_ALBEDO = /* glsl */ `
#if defined( RE_IndirectDiffuse )
if (uLightingOnly > 0.5 && uMeterBare > 0.5 && luminance(material.diffuseColor) < 0.02) material.diffuseColor = vec3(1.0);
#endif
`

/** A map's baked light, ready to be grafted onto its materials. */
export class BakedLight {
  readonly regions: readonly BakedRegion[]
  readonly atlas: BakedAtlas
  readonly skyAir: THREE.Vector3
  /** The ambient occlusion on the indirect light (`indirectAo3d`), stored below this atlas. */
  readonly ao: IndirectAo
  private readonly uniforms: Record<string, THREE.IUniform>
  private readonly hasLamps: boolean
  /** The lamps and their static shadow tiles in the atlas (lampShadows3d), drawn by `renderLampShadows`. */
  private readonly lamps: readonly PlacedLight[]
  private readonly shadowTiles: readonly LampShadowTile[]
  /** The level's CVW team override (`CvwControls.teamOverride`, 0 without CVW controls), for `playerCvwFlags`. */
  readonly cvwTeamOverride: number

  /**
   * sky: the level's Dynamic Sky light (`readSkyLight`). The sky term draws only when every region
   * carries its sky visibility (`atlas.skyVis`); the static tint scales the probes either way.
   */
  /** Whether the probes are a Forge variant's own bake (`isForgeProbeBake`), which picks the probe factor. */
  readonly forgeBake: boolean

  constructor(regions: readonly BakedRegion[], atlas: BakedAtlas, intensity: number, lamps: readonly PlacedLight[] = [], sky: SkyLight | null = null, forgeBake = false) {
    this.forgeBake = forgeBake
    this.cvwTeamOverride = sky?.cvw?.teamOverride ?? 0
    const probes = atlas.irradiance.image as unknown as { width: number; height: number }
    const fitted = fitLampGrid(lamps, probes.width, probes.width * probes.height)
    if (lamps.length && !fitted) {
      console.warn(`3D replay: ${lamps.length} map lamps do not fit the light atlas at ${LAMP_CELL_MAX} m cells; drawn without them`)
    } else if (fitted && fitted.size !== LAMP_CELL_SIZE) {
      console.info(`3D replay: lamp grid coarsened to ${fitted.size} m cells to fit the light atlas (${lamps.length} lamps)`)
    }
    const grid = fitted ?? buildLampGrid([])
    const offsets = fitted ? appendLampData(atlas, fitted, lamps) : null
    this.hasLamps = offsets !== null
    this.lamps = lamps
    this.shadowTiles = offsets?.shadows ?? []
    if (typeof window !== 'undefined') window.__it3dLampGrid = lampGridStats(grid, offsets ? lamps.length : 0, this.shadowTiles.length)
    // The moments go below the lamp data (its offsets and row budget unchanged); when they cannot,
    // every region keeps the plain path.
    const moments = appendMoments(atlas, regions)
    // Highest priority first: the shader stops once they cover everything.
    this.regions = [...regions].sort((a, b) => b.priority - a.priority).slice(0, MAX_REGIONS).map(r => moments ? r : { ...r, momentsBase: -1 })
    this.atlas = atlas
    // Uniform-sphere mean: +Z and its half-strength -Z contribute 1/4; each horizontal band 1/6.
    this.skyAir = sky && atlas.skyVis ? sky.colors[0].clone().multiplyScalar(0.25).add(sky.colors[1].clone().add(sky.colors[2]).add(sky.colors[3]).add(sky.colors[4]).multiplyScalar(1 / 6)).multiply(sky.tint) : new THREE.Vector3()
    this.ao = new IndirectAo(atlas.irradiance)
    const direct = cvwDirectUniforms(sky?.cvw?.direct)
    this.uniforms = {
      ...this.ao.uniforms,
      uBakedIrr: { value: atlas.irradiance },
      uLampMin: { value: grid.min },
      uLampDims: { value: grid.dims },
      uLampCellSize: { value: grid.size },
      uLampOffsets: { value: offsets ? new THREE.Vector4(offsets.table, offsets.list, offsets.records, offsets.goboSide) : new THREE.Vector4() },
      uBakedColumns: { value: atlas.columns },
      uBakedSize: { value: new THREE.Vector2(atlas.irradiance.image.width, atlas.irradiance.image.height) },
      uBakedCount: { value: this.regions.length },
      uBakedMomentsRow: { value: atlas.momentsRow ?? 0 },
      // The regions as a single flat array: three uploads it as is on every material change (a
      // uniform array has no cache, every array costs an upload). No texture: layered materials
      // already occupy all 16 texture units of a typical GPU, with the reflection and the sun's
      // shadow.
      uBaked: { value: packBakedRegions(this.regions) },
      uBakedOn: { value: 1 },
      uBakedIntensity: { value: intensity },
      // The map's probe factor (`probeGainOf`): set once when the map is placed, one uniform shared
      // by every grafted material (map, players, first-person rig), so no program differs by map.
      uProbeGain: { value: probeGainOf(forgeBake) },
      ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`uSkyColors${i}`, { value: sky?.colors[i].clone() ?? new THREE.Vector3() }])),
      uSkyTint: { value: sky && atlas.skyVis ? sky.tint.clone() : new THREE.Vector3() },
      uStaticTint: { value: sky?.staticTint.clone() ?? new THREE.Vector3(1, 1, 1) },
      // Without the map's CVW controls (a map exported before BuildFormat 99) the mask is 0: the
      // test fails everywhere and both multipliers stay 1, as in the game with a zero mask.
      uCvwIndirect: { value: sky?.cvw ? new THREE.Vector4(sky.cvw.skyScalar, sky.cvw.bounceScalar, sky.cvw.indirectNear, cvwRcpSpan(sky.cvw)) : new THREE.Vector4(1, 1, 0, 0) },
      uCvwAmount: { value: sky?.cvw ? new THREE.Vector4(sky.cvw.indirectNearAmount, sky.cvw.indirectFarAmount, sky.cvw.bounceShaping, sky.cvw.mask) : new THREE.Vector4(0, 0, 0, 0) },
      uCvwDirectDir: { value: direct.dir },
      uCvwDirectColor: { value: direct.color },
      uCvwDirectRamp: { value: direct.ramp },
      // Without the map's ramps (an export before BuildFormat 109) every ramp is 1, as before.
      uRampSky: { value: rampUniform(sky?.ramps?.sky) },
      uRampProbe: { value: rampUniform(sky?.ramps?.probe) },
      uRampMaster: { value: rampUniform(sky?.ramps?.master) },
      uLightingOnly: { value: 0 },
    }
    // The atlas's sampler follows the occlusion's store once it becomes a render target.
    this.ao.share(this.uniforms.uBakedIrr)
    if (typeof window !== 'undefined') window.__it3dSkyLight = this.uniforms as NonNullable<Window['__it3dSkyLight']>
    liveBakedLight = this
    // A new map starts from the data's values, whatever the diagnostic hook set before.
    probeGainHook.native = PROBE_GAIN_NATIVE
    probeGainHook.forge = PROBE_GAIN_FORGE
  }

  /** The texture the grafted materials sample as `uBakedIrr` now: the atlas, or the occlusion's store once written. */
  get boundAtlas(): THREE.Texture {
    return this.uniforms.uBakedIrr.value
  }

  /** setProbeGain writes the shared `uProbeGain` (every grafted material, players and rig included): the diagnostic hook's path. */
  setProbeGain(gain: number): void {
    this.uniforms.uProbeGain.value = gain
  }

  /** setLightingOnly switches every grafted material to the lighting-only image (the meter's pass). */
  setLightingOnly(on: boolean): void {
    this.uniforms.uLightingOnly.value = on ? 1 : 0
  }

  /**
   * apply grafts the baked light onto a standard material (to be done before it compiles): the
   * map, its layer, and everything standing on it (Spartans, bodies, first-person arms and
   * weapon). The map's placed lamps come with it on every material: on a night map (Streets
   * declares a sun of 0.05 against the 8 of a day map) they are almost all of the light on the
   * ground, and a Spartan without them stood near black on a lamp-lit street.
   */
  apply(material: THREE.Material): void {
    const previous = material.onBeforeCompile
    const previousKey = material.customProgramCacheKey.bind(material)
    const uniforms = this.uniforms
    const hasLamps = this.hasLamps
    material.onBeforeCompile = function (shader, renderer) {
      previous.call(this, shader, renderer)
      Object.assign(shader.uniforms, uniforms, LIGHT_TERM_UNIFORMS, LAYER_VIEW_UNIFORMS, BAKED_PROBE_FILTER, { uLevelReflection: levelReflection(this), uMeterGlow: meterGlowUniform(this), uCvwFlags: cvwFlags(this), uGlobalCubeMask: globalCubeMaskUniform })
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>${VERTEX_HEAD}`)
        .replace('#include <project_vertex>', `#include <project_vertex>\n${BAKED_WORLD}`)
      const layerApply = layerViewApply(shader.fragmentShader)
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>${FRAGMENT_HEAD}${AO_HEAD}\nuniform float uLightingOnly;\nuniform float uMeterBare;${METER_GLOW_UNIFORM}${LAYER_VIEW_PARS}`)
        // The pixel's ao (`gAoMin`) for the direct lights' AO weights and the indirect light.
        .replace('#include <lights_pars_begin>', `#include <lights_pars_begin>${DIRECT_AO_HEAD}`)
        .replace('#include <lights_fragment_begin>', `${METER_BARE_ALBEDO}${LAYER_VIEW_BEFORE_LIGHTS}${AO_TAKE}#include <lights_fragment_begin>`)
        .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>${FRAGMENT_APPLY}${AO_APPLY}`)
        // The layer view diagnostic (layerView3d): before the level fog and tone mapping.
        .replace('#include <opaque_fragment>', `#include <opaque_fragment>${layerApply}`)
        .replace('#include <dithering_fragment>', `${FRAGMENT_LIGHTING_ONLY}#include <dithering_fragment>`)
      if (hasLamps) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <lights_pars_begin>', `#include <lights_pars_begin>${LAMP_HEAD}`).replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>${LAMP_APPLY}`)
      }
      graftProbeAtlas(this, shader)
      graftGameLobe(shader)
      graftCvwDirect(shader)
    }
    // `probe-atlas2-<n>`: the slot count (the program's PROBE_SLOTS define, the table sizes);
    // it is read from the live atlas at compile time, and the chunk rewrite is static.
    material.customProgramCacheKey = () => `${previousKey()}${BAKED_TOKEN}|lamps-${this.hasLamps}${atlasCacheKey()}`
    bakedByMaterial.set(material, this)
    bakedByHook.set(material.onBeforeCompile, this)
  }

  get intensity(): number { return this.uniforms.uBakedIntensity.value as number }

  /**
   * renderLampShadows draws the shadowed lamps' static depth tiles over `roots` (the map's static
   * casters) with three's stock shadow pass, into this atlas. Called at load wherever the map's
   * static casters are set; nothing per frame. Returns the tiles drawn.
   */
  renderLampShadows(renderer: THREE.WebGLRenderer, stock: Parameters<typeof renderLampShadows>[1], roots: readonly THREE.Object3D[], layers: THREE.Layers): number {
    if (!this.shadowTiles.length) return 0
    const drawn = renderLampShadows(renderer, stock, roots, this.lamps, this.shadowTiles, this.atlas.irradiance as THREE.DataTexture, layers)
    // The materials sample the occlusion store's copy of the atlas once it has one: it is copied again.
    if (drawn > 0) this.ao.refreshAtlas()
    return drawn
  }

  /** The static shadow tiles this atlas carries (lampShadows3d), for the load log. */
  get lampShadowCount(): number { return this.shadowTiles.length }

  /** shadowTileOf: lamp's static shadow tile (first texel, side, near, far), for the fog's lamps (volumetric3d); undefined without one. */
  shadowTileOf(lamp: PlacedLight): { offset: number; side: number; near: number; far: number } | undefined {
    const tile = this.shadowTiles.find((t) => this.lamps[t.lamp] === lamp)
    if (!tile) return undefined
    const [near, far] = shadowNearFar(lamp)
    return { offset: tile.offset, side: tile.side, near, far }
  }

  get specularFromLamps(): boolean { return this.hasLamps && this.uniforms.uBakedOn.value > 0.5 }

  set enabled(on: boolean) {
    this.uniforms.uBakedOn.value = on ? 1 : 0
  }

  dispose(): void {
    if (typeof window !== 'undefined' && window.__it3dSkyLight === (this.uniforms as unknown)) delete window.__it3dSkyLight
    if (liveBakedLight === this) liveBakedLight = null
    this.ao.dispose()
    this.atlas.irradiance.dispose()
  }
}

/**
 * Reads the map's probes and lamps; null if both are absent. `forgeBake`: the probes are the Forge
 * variant's own lightprobes.blob (`isForgeProbeBake`), drawn at PROBE_GAIN_FORGE.
 */
export async function loadBakedLight(extras: unknown, parser: Parameters<typeof readBakedRegions>[1], intensity: number, lamps: readonly PlacedLight[] = [], forgeBake = false): Promise<BakedLight | null> {
  const regions = await readBakedRegions(extras, parser)
  if (!regions && !lamps.length) return null
  return new BakedLight(regions ?? [], packAtlas(regions ?? []), intensity, lamps, readSkyLight(extras), forgeBake)
}
