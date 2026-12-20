// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'

import type { PerfToggles } from './perfToggles3d'

/**
 * mapTerms3d.ts — the console knobs that switch off one term of the map's merged-surface shading
 * (`perfToggles3d`: mapLamps, mapBaked, mapLayers, mapDetail, mapShadowSample, mapFog, mapFlat), to
 * measure where the map's GPU shading time goes.
 *
 * Every knob is a uniform the merged program branches on, never a define or a new program: flipping
 * one links nothing. The two vectors are ONE pair of uniform objects shared by every merged material
 * (`layeredArrays3d.mergedMaterial`), written in place once per frame (`setMapTerms`); three's
 * per-location cache skips the upload while they hold their value. At the defaults (all 1) every
 * branch takes the path the shader always took, so the picture is unchanged.
 *
 * Only the merged program declares them (`MAP_TERMS_HEAD`, which also defines `MAP_TERMS`); the
 * shared chunks that carry a term (the lamp loop, the baked light, the level fog) branch on them
 * under `#ifdef MAP_TERMS`, so every other program (players, first-person rig, unmerged surfaces)
 * keeps its text and behavior.
 *
 *  uMapTermsA: x lamps (clustered lamp loop), y baked (indirect light lookup), z layers (blend
 *              beyond the first layer), w detail (normal maps and the detail block)
 *  uMapTermsB: x shadow sample (three's getShadow), y fog (the material's level fog), z flat
 *              (constant color right after the alpha cut), w cut (0: the flat path skips its alpha
 *              cut as well; read only on the flat path)
 *  uMapTermsC: x lamp shadows (the lamp loop's static shadow tile taps), y lamp gobos (the gobo
 *              taps), z lamp range first (1: a lamp out of its bounding sphere is skipped before its
 *              terms and near texels are read; 0: read first, as before; the same picture either
 *              way, `lampRangeFirst`), w lamp facing first (1: a lamp the surface faces away from
 *              is skipped before its color, gobo and shadow taps, foliage excepted; the same
 *              picture either way, `lampFacingFirst`)
 *  uMapTermsD: x lamp shadow packed (1: a shadow tap's four depths in one fetch from the tile texel's
 *              packed neighbours, lampShadows3d packShadowNeighbors; 0: four fetches of r as before;
 *              the same depths, `lampShadowPacked`), y, z, w unused
 */

export const MAP_TERM_UNIFORMS = {
  uMapTermsA: { value: new THREE.Vector4(1, 1, 1, 1) },
  uMapTermsB: { value: new THREE.Vector4(1, 1, 1, 1) },
  uMapTermsC: { value: new THREE.Vector4(1, 1, 1, 1) },
  uMapTermsD: { value: new THREE.Vector4(1, 1, 1, 1) },
} as const

/**
 * The baked probe tiles' filter (`bakedHwProbe`, perfToggles3d): 1 reads a probe's irradiance with one hardware
 * bilinear fetch, 0 (default) with the four texel fetches blended in the shader as before. Every grafted material
 * (`BakedLight.apply`: map, players, first-person rig) declares it, so it is its own uniform, not a map term.
 * The hardware's filter weights are fixed point (8 bits on Direct3D 11 class hardware), so the two differ by
 * up to about 1/512 of the step between neighbouring texels: not the same picture bit for bit. Written each frame
 * by `bakedLightShader.resolveHwProbe`, 1 only where the bound texture filters linearly.
 */
export const BAKED_PROBE_FILTER = { uBakedHwProbe: { value: 0 } }

const on = (b: boolean) => (b ? 1 : 0)

/** setMapTerms writes the knobs into the shared uniforms (in place: no new value objects). */
export function setMapTerms(k: Pick<PerfToggles, 'mapLamps' | 'mapBaked' | 'mapLayers' | 'mapDetail' | 'mapShadowSample' | 'mapFog' | 'mapFlat' | 'mapCut' | 'mapLampShadows' | 'mapLampGobos' | 'lampRangeFirst' | 'lampFacingFirst' | 'lampShadowPacked'>): void {
  MAP_TERM_UNIFORMS.uMapTermsD.value.set(on(k.lampShadowPacked), 1, 1, 1)
  MAP_TERM_UNIFORMS.uMapTermsA.value.set(on(k.mapLamps), on(k.mapBaked), on(k.mapLayers), on(k.mapDetail))
  MAP_TERM_UNIFORMS.uMapTermsB.value.set(on(k.mapShadowSample), on(k.mapFog), on(k.mapFlat), on(k.mapCut))
  MAP_TERM_UNIFORMS.uMapTermsC.value.set(on(k.mapLampShadows), on(k.mapLampGobos), on(k.lampRangeFirst), on(k.lampFacingFirst))
}

/** The merged program's declarations (fragmentHead): the uniforms and the MAP_TERMS switch the shared chunks test. */
export const MAP_TERMS_HEAD = /* glsl */ `
#define MAP_TERMS
uniform vec4 uMapTermsA;
uniform vec4 uMapTermsB;
uniform vec4 uMapTermsC;
uniform vec4 uMapTermsD;
`

/**
 * MAP_SHADOW_GATE: three's `getShadow` (the sun's and the spot lights' shadow map lookups) wrapped
 * so the merged program skips it when uMapTermsB.x is 0; placed after `shadowmap_pars_fragment`
 * and before `main`. The macro is defined after the wrapper, so the wrapper calls the original.
 */
export const MAP_SHADOW_GATE = /* glsl */ `
#ifdef USE_SHADOWMAP
float mapGetShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
  return uMapTermsB.x > 0.5 ? getShadow( shadowMap, shadowMapSize, shadowIntensity, shadowBias, shadowRadius, shadowCoord ) : 1.0;
}
#define getShadow mapGetShadow
#endif
`

/** mapTermGate: a GLSL macro `name` that reads `term` in the merged program and is `true` elsewhere (used inside `main`). */
export function mapTermGate(name: string, term: string): string {
  return `\n#ifdef MAP_TERMS\n#define ${name} (${term} > 0.5)\n#else\n#define ${name} true\n#endif\n`
}
