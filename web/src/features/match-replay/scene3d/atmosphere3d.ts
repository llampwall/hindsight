// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * atmosphere3d.ts: the game's Bruneton haze on map surfaces, the composite d538346b's Bruneton term
 * (docs/research/bruneton-atmosphere.md section 3, CONFIRMED register by register), drawn from the
 * tables bruneton3d.ts precomputes.
 *
 * Per pixel (km; the game works in m, the same numbers / 1000):
 *   x = camera x 0.328084e-3 + (0, Rg + 6.3705, 0) (three frame, y up); the view ray forced up,
 *   v' = normalize(v.x, max(|v.y|, 0.01), v.z); nu and the sun use the true ray.
 *   d = dist (world units) x 0.328084e-3 x Fog Depth Scale; T, S = the reference inscatter(x, v', d).
 *   T' = sat(T - g - Extinction Offset f T), f = sat(dist_m / Extinction Fade Distance).
 *   S_R = Rayleigh Strength f phaseR (Rayleigh multiplied tint x strength) (S + Rayleigh additive tint).
 *   S_M = Mie Strength f_m phaseM(0.8) (Mie multiplied tint) (getMie x Mie Scale + Mie additive tint).
 *   Fake inscattering past its distance D: S_R, T move toward the fake color x mean(S_R) x intensity
 *   and the fake extinction by t (1 - Inscattering Strength).
 *   Elevation falloff when the up and down starts sum under 2.
 *   Then the weight w = Bruneton Fog Intensity: T = 1 + w (T - 1), S x w; out = color x T + S.
 *
 * Values: the map's dwsg (`levelupSky.atmosphere`, `.scatteringFog`, himap atmosphere_dwsg.go),
 * then a Forge map's Light & Atmosphere panel over them (Library dwsg-sky-atmosphere.md: 32 Near
 * Falloff = Extinction Fade Distance, 34 Depth Scale, 37 Sky Fog Intensity = Rayleigh Strength
 * CONFIRMED; 31 Offset = Extinction Offset, 33 Intensity = Bruneton Fog Intensity, 35/36 Falloff
 * Up/Down = the falloff ends, 38 Inscattering INFERRED). The panel's Sky Rendering scalars go over
 * the dwsg's Dynamic Atmosphere too (FORGE_SKY_RENDERING), and its three tint picks replace the
 * dwsg's Rayleigh / Mie multiplied tints and fake inscattering color unless they are 0xfe
 * (FORGE_TINTS, INFERRED).
 *
 * Gated by the data alone: the term draws where Bruneton Fog Intensity > 0 (every Forge canvas;
 * the native maps read 0 and run the old height fog instead).
 */
import * as THREE from 'three'
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js'

import { ATMO_RG, ATMO_RT, prepareBruneton, type AtmosphereMedium, type BrunetonTables } from './bruneton3d'
import { LIGHT_TERM_UNIFORMS } from './lightTerms3d'
import { sharedResource } from './sharedResources3d'

type Rgb = [number, number, number]

/** Everything the term reads, after the Forge panel. */
export interface AtmosphereData {
  medium: AtmosphereMedium
  rayleighScale: number
  mieScale: number
  rayleighMultTint: Rgb
  rayleighMultTintStrength: number
  rayleighAddTint: Rgb
  rayleighAddTintStrength: number
  mieMultTint: Rgb
  mieMultTintStrength: number
  mieAddTint: Rgb
  mieAddTintStrength: number
  falloffDirection: Rgb
  extinctionOffset: number
  extinctionFadeDistance: number
  mieExtinctionFadeDistance: number
  depthScale: number
  brunetonIntensity: number
  brunetonFalloffStartUp: number
  brunetonFalloffEndUp: number
  brunetonFalloffStartDown: number
  brunetonFalloffEndDown: number
  brunetonFalloffPower: number
  rayleighStrength: number
  mieStrength: number
  inscatteringStrength: number
  fakeInscatteringIntensity: number
  fakeInscatteringDistance: number
  fakeInscatteringExtinction: number
  fakeInscatteringColor: Rgb
  /** 01d297dc's sky layer (dwsg +0x150..+0x1D8, sky-pixel.md): Sun Light Color, Sun Disk Size, Aerosol Density, Camera Height, Atmospheric Scattering Alpha, Falloff Min Alpha / Start / End. */
  sunLightColor: Rgb
  sunDiskSize: number
  aerosolDensity: number
  cameraHeight: number
  scatteringAlpha: number
  falloffMinAlpha: number
  falloffStart: number
  falloffEnd: number
  /** 2^(cfxs sky exposure offset), 1 when the offset is 0 (sky-radiance.md section 1). */
  skyScaledExposure: number
  /**
   * 01d297dc's auto_exposure_scalar (dwsg +0x1D4, `levelupSky.atmosphere.autoExposureScalar`): the
   * weight its sky layer writes into the meter's lighting-only target (`meterSkyLayer`); 0 when absent.
   */
  autoExposureScalar: number
  /** The Forge fields applied, by name (empty on a native map). */
  forge: string[]
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const rgb = (v: unknown): Rgb | null =>
  Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === 'number' && Number.isFinite(c)) ? [v[0], v[1], v[2]] : null

/** 2^(cfxs sky exposure offset) (`levelupExposure.skyOffset`), or 1 when it is 0 or absent. */
function skyScaledExposureOf(extras: unknown): number {
  const o = num((extras as { levelupExposure?: { skyOffset?: unknown } } | null)?.levelupExposure?.skyOffset)
  return o === null || o === 0 ? 1 : Math.pow(2, o)
}

/**
 * FORGE_SKY_RENDERING: the Light & Atmosphere panel's Sky Rendering scalars
 * (`levelupForgeLighting.skyRendering`, mapvar fields 23, 24, 27, 30) and the dwsg Dynamic
 * Atmosphere fields they set. CONFIRMED by value: a Forge panel left at its canvas's values stores
 * them, as a native variant stores its dwsg sun. Fortress (fo09_academy) reads Sky Intensity 40,
 * Sun Intensity 10, Sky Tint Intensity 1.15, Sun Tint Intensity 0.75, exactly fo09_academy's
 * Rayleigh Scale, Mie Scale, Rayleigh and Mie multiplied tint strengths (dwsg +0x17C, +0x180,
 * +0x184, +0x1A4); Vacancy on the same canvas keeps the first three; Recharge's panel and dwsg read
 * 0 for all four (Library native-fog-sky-sources.md section 1). Origin sets its own (22, 0.43, 0.1,
 * 2.25 over fo08_wetland's 35.68, 18, 0.5, 0.15), which the view used to drop.
 */
const FORGE_SKY_RENDERING: [string, keyof AtmosphereData][] = [
  ['skyIntensity', 'rayleighScale'], ['sunIntensity', 'mieScale'],
  ['skyTintIntensity', 'rayleighMultTintStrength'], ['sunTintIntensity', 'mieMultTintStrength'],
]

/** The pick index the game stores for "no color" (the Forge Sunlight color's default, m_sunColor). */
export const FORGE_NO_COLOR = 0xfe

/**
 * FORGE_TINTS: the panel's three tint color picks, each beside its palette RGB as the build
 * resolved it (`<pick>Rgb`, internal/meshbuild forgeAtmosphere: type 1 the object palette, type 2
 * the lighting palette, as stored), and the dwsg color each replaces: Sky Tint (fields 25/26) the
 * Rayleigh multiplied tint (dwsg +0x188), Sun Tint (28/29) the Mie multiplied tint (+0x1A8),
 * Inscatter Tint (39/40) the fake inscattering color.
 *
 * INFERRED: the tints' own live consumer is not traced. The rule mirrors the Forge Sunlight color,
 * stored the same way (palette int + type, 0xfe = none): the game's probe baker skips 0xfe and
 * otherwise copies the palette entry's RGB unchanged at weight 1 (CONFIRMED, Library
 * sun-intensity-fill.md rounds 6-7), and the game's defaults leave all three tints at 0xfe
 * (CONFIRMED, round 8). So 0xfe, or a pick the build could not resolve, keeps the canvas's tint.
 */
const FORGE_TINTS: ['skyRendering' | 'atmosphericFog', string, keyof AtmosphereData][] = [
  ['skyRendering', 'skyTint', 'rayleighMultTint'],
  ['skyRendering', 'sunTint', 'mieMultTint'],
  ['atmosphericFog', 'inscatterTint', 'fakeInscatteringColor'],
]

/** forgeTintOf returns a panel tint's palette RGB, or null when the pick is absent, 0xfe or unresolved. */
export function forgeTintOf(section: Record<string, unknown> | undefined, key: string): Rgb | null {
  const pick = section?.[key] as { index?: unknown } | undefined
  if (!pick || typeof pick !== 'object') return null
  const index = num(pick.index)
  if (index === null || index === FORGE_NO_COLOR) return null
  return rgb(section?.[`${key}Rgb`])
}

/** atmosphereOf reads a map's scene extras; null when the mesh carries no atmosphere blocks. */
export function atmosphereOf(extras: unknown): AtmosphereData | null {
  const e = extras as {
    levelupSky?: { atmosphere?: Record<string, unknown>; scatteringFog?: Record<string, unknown> }
    levelupForgeLighting?: { atmosphericFog?: Record<string, unknown>; skyRendering?: Record<string, unknown> }
  } | null
  const a = e?.levelupSky?.atmosphere
  const f = e?.levelupSky?.scatteringFog
  if (!a || !f) return null
  const n = (o: Record<string, unknown>, k: string): number => num(o[k]) ?? 0
  const c = (o: Record<string, unknown>, k: string): Rgb => rgb(o[k]) ?? [0, 0, 0]
  const d: AtmosphereData = {
    medium: { density: n(a, 'atmosphereDensity'), ozone: n(a, 'ozone'), wavelengthVariance: c(a, 'wavelengthVariance') },
    rayleighScale: n(a, 'rayleighScale'), mieScale: n(a, 'mieScale'),
    rayleighMultTint: c(a, 'rayleighMultTint'), rayleighMultTintStrength: n(a, 'rayleighMultTintStrength'),
    rayleighAddTint: c(a, 'rayleighAddTint'), rayleighAddTintStrength: n(a, 'rayleighAddTintStrength'),
    mieMultTint: c(a, 'mieMultTint'), mieMultTintStrength: n(a, 'mieMultTintStrength'),
    mieAddTint: c(a, 'mieAddTint'), mieAddTintStrength: n(a, 'mieAddTintStrength'),
    falloffDirection: c(a, 'falloffDirection'),
    extinctionOffset: n(f, 'extinctionOffset'), extinctionFadeDistance: n(f, 'extinctionFadeDistance'),
    mieExtinctionFadeDistance: n(f, 'mieExtinctionFadeDistance'), depthScale: n(f, 'depthScale'),
    brunetonIntensity: n(f, 'brunetonIntensity'),
    brunetonFalloffStartUp: n(f, 'brunetonFalloffStartUp'), brunetonFalloffEndUp: n(f, 'brunetonFalloffEndUp'),
    brunetonFalloffStartDown: n(f, 'brunetonFalloffStartDown'), brunetonFalloffEndDown: n(f, 'brunetonFalloffEndDown'),
    brunetonFalloffPower: n(f, 'brunetonFalloffPower'),
    rayleighStrength: n(f, 'rayleighStrength'), mieStrength: n(f, 'mieStrength'),
    inscatteringStrength: n(f, 'inscatteringStrength'),
    fakeInscatteringIntensity: n(f, 'fakeInscatteringIntensity'), fakeInscatteringDistance: n(f, 'fakeInscatteringDistance'),
    fakeInscatteringExtinction: n(f, 'fakeInscatteringExtinction'), fakeInscatteringColor: c(f, 'fakeInscatteringColor'),
    sunLightColor: c(a, 'sunLightColor'), sunDiskSize: n(a, 'sunDiskSize'), aerosolDensity: n(a, 'aerosolDensity'),
    cameraHeight: n(a, 'cameraHeight'), scatteringAlpha: n(a, 'scatteringAlpha'), falloffMinAlpha: n(a, 'falloffMinAlpha'),
    falloffStart: n(a, 'falloffStart'), falloffEnd: n(a, 'falloffEnd'),
    skyScaledExposure: skyScaledExposureOf(extras),
    autoExposureScalar: n(a, 'autoExposureScalar'),
    forge: [],
  }
  const forge = e?.levelupForgeLighting?.atmosphericFog
  if (forge) {
    const over: [string, keyof AtmosphereData][] = [
      ['offset', 'extinctionOffset'], ['nearFalloff', 'extinctionFadeDistance'], ['intensity', 'brunetonIntensity'],
      ['depthScale', 'depthScale'], ['falloffUp', 'brunetonFalloffEndUp'], ['falloffDown', 'brunetonFalloffEndDown'],
      ['skyFogIntensity', 'rayleighStrength'], ['inscattering', 'inscatteringStrength'],
    ]
    for (const [k, field] of over) {
      const v = num(forge[k])
      if (v === null) continue
      ;(d as unknown as Record<string, number>)[field] = v
      d.forge.push(k)
    }
  }
  const sky = e?.levelupForgeLighting?.skyRendering
  if (sky) {
    for (const [k, field] of FORGE_SKY_RENDERING) {
      // A published value is applied, 0 included: since forgeMeshRevision fbits1 the variant reader
      // publishes a field only when its override bit is set (mapvar OverrideBits), and the game then
      // applies the stored value, 0.0 when absent (Library forge-sky-atmosphere.md, SOLVED
      // 2026-12-04). A clear bit leaves the field out and the canvas's value stays.
      const v = num(sky[k])
      if (v === null) continue
      ;(d as unknown as Record<string, number>)[field] = v
      d.forge.push(k)
    }
  }
  const sections = { skyRendering: sky, atmosphericFog: forge }
  for (const [section, k, field] of FORGE_TINTS) {
    const tint = forgeTintOf(sections[section], k)
    if (!tint) continue
    ;(d as unknown as Record<string, Rgb>)[field] = tint
    d.forge.push(k)
  }
  return d
}

/** game (x, y, z up) to three (x, z, -y). */
const toThree = (g: Rgb): THREE.Vector3 => new THREE.Vector3(g[0], g[2], -g[1])

/** The term's uniforms, shared by every grafted map program and set in place. */
export const ATMO_UNIFORMS = {
  atmoTransmittance: { value: null as THREE.Texture | null },
  atmoInscatter: { value: null as THREE.Texture | null },
  /** (on, depth scale, Bruneton intensity, extinction offset) */
  atmoOn: { value: new THREE.Vector4() },
  /** (Rayleigh fade distance m, Mie fade distance m, Rayleigh strength, Mie strength) */
  atmoFade: { value: new THREE.Vector4() },
  /** three frame, toward the sun */
  atmoSun: { value: new THREE.Vector3(0, 1, 0) },
  /** rgb tint x strength */
  atmoRayMult: { value: new THREE.Vector3() },
  atmoRayAdd: { value: new THREE.Vector3() },
  atmoMieMult: { value: new THREE.Vector3() },
  atmoMieAdd: { value: new THREE.Vector3() },
  /** the sky struct's mie_strength (Mie Scale) */
  atmoSkyMie: { value: 0 },
  /** (inscattering strength, fake intensity, fake distance wu, fake extinction) */
  atmoFake: { value: new THREE.Vector4() },
  atmoFakeColor: { value: new THREE.Vector3() },
  /** (start up, end up, start down, end down) */
  atmoFalloff: { value: new THREE.Vector4() },
  /** xyz three frame, w power */
  atmoFalloffDir: { value: new THREE.Vector4(0, 1, 0, 1) },
  /** 01d297dc: (on, rayleigh_strength = Rayleigh Scale, atmospheric_scattering_alpha, scaled_exposure) */
  atmoSkyLayer: { value: new THREE.Vector4() },
  /** 01d297dc: (falloff min alpha, start, end, camera_height m) */
  atmoSkyFalloff: { value: new THREE.Vector4() },
  /** 01d297dc: falloff_direction as stored (game frame) */
  atmoSkyFalloffDir: { value: new THREE.Vector3() },
  /** 01d297dc: (sun_color rgb, sun_disk_size deg) */
  atmoSkySun: { value: new THREE.Vector4() },
  atmoSkyAerosol: { value: 0 },
}

/** GLSL declarations and the term, for a fragment shader's prelude. */
export const ATMO_PARS = `
uniform sampler2D atmoTransmittance;
uniform highp sampler3D atmoInscatter;
uniform vec4 atmoOn;
uniform vec4 atmoFade;
uniform vec3 atmoSun;
uniform vec3 atmoRayMult;
uniform vec3 atmoRayAdd;
uniform vec3 atmoMieMult;
uniform vec3 atmoMieAdd;
uniform float atmoSkyMie;
uniform vec4 atmoFake;
uniform vec3 atmoFakeColor;
uniform vec4 atmoFalloff;
uniform vec4 atmoFalloffDir;
uniform vec4 atmoSkyLayer;
uniform vec4 atmoSkyFalloff;
uniform vec3 atmoSkyFalloffDir;
uniform vec4 atmoSkySun;
uniform float atmoSkyAerosol;
vec3 atmoTrans(float r, float mu) {
  float uR = clamp(sqrt(max(r - ${ATMO_RG.toFixed(1)}, 0.0) / ${(ATMO_RT - ATMO_RG).toFixed(1)}), 0.025, 1.0);
  float uMu = atan((mu + 0.15) * 12.26239) * 0.6666667;
  return texture(atmoTransmittance, vec2(uMu, uR)).rgb;
}
vec4 atmoTable(float r, float mu, float muS, float nu) {
  const float H = ${Math.sqrt(ATMO_RT * ATMO_RT - ATMO_RG * ATMO_RG).toFixed(4)};
  float rho = sqrt(max(r * r - ${(ATMO_RG * ATMO_RG).toFixed(1)}, 0.0));
  float rmu = r * mu;
  float delta = rmu * rmu - r * r + ${(ATMO_RG * ATMO_RG).toFixed(1)};
  vec4 cst = rmu < 0.0 && delta > 0.0 ? vec4(1.0, 0.0, 0.0, 0.49609375) : vec4(-1.0, H * H, H, 0.50390625);
  float uR = 0.015625 + rho / H * 0.96875;
  float uMu = cst.w + (rmu * cst.x + sqrt(max(delta + cst.y, 0.0))) / (rho + cst.z) * 0.4921875;
  float uMuS = atan(max(muS, -0.1975) * 5.349625) * 0.4403409 + 0.3740625;
  float lerpNu = (nu + 1.0) * 3.5;
  float uNu = floor(lerpNu);
  lerpNu -= uNu;
  return texture(atmoInscatter, vec3((uNu + uMuS) * 0.125, uMu, uR)) * (1.0 - lerpNu)
    + texture(atmoInscatter, vec3((uNu + uMuS + 1.0) * 0.125, uMu, uR)) * lerpNu;
}
// The term along the view vector v (world units, three frame) from the camera. fakeDist is the
// distance the fake inscattering reads: the path's own, or 2 x its distance on a sky pixel.
void atmoTermFake(vec3 cam, vec3 v, float fakeDist, out vec3 T, out vec3 S) {
  T = vec3(1.0);
  S = vec3(0.0);
  float distWu = length(v);
  vec3 dir = v / max(distWu, 1e-6);
  vec3 dirUp = normalize(vec3(dir.x, max(abs(dir.y), 0.01), dir.z));
  vec3 sun = normalize(atmoSun);
  vec3 x = vec3(cam.x, cam.y, cam.z) * 3.28084e-4 + vec3(0.0, 6366.3705, 0.0);
  float r = length(x);
  float rMu = dot(x, dirUp);
  float dIn = max(-rMu - sqrt(${(ATMO_RT * ATMO_RT).toFixed(1)} - r * r + rMu * rMu), 0.0);
  if (dIn > 0.0) {
    x += dIn * dirUp;
    rMu += dIn;
    r = ${ATMO_RT.toFixed(1)};
  }
  if (r > ${ATMO_RT.toFixed(1)}) return;
  float mu = rMu / r;
  float nu = dot(dir, sun);
  float muS = dot(x, sun) / r;
  float distKm = distWu * 3.28084e-4;
  float d = distKm * atmoOn.y;
  float r1 = clamp(sqrt(d * d + 2.0 * r * mu * d + r * r), ${ATMO_RG.toFixed(1)}, ${ATMO_RT.toFixed(1)});
  float mu1 = clamp((r * mu + d) / r1, -1.0, 1.0);
  float muS1 = (muS * r + d * nu) / r1;
  vec3 tr = min(atmoTrans(r, mu) / atmoTrans(r1, mu1), vec3(1.0));
  vec4 i0 = atmoTable(r, mu, muS, nu);
  vec4 i1 = atmoTable(r1, mu1, muS1, nu);
  vec3 s = max(i0.rgb - tr * i1.rgb, vec3(0.0));
  float sa = max(i0.a - tr.r * i1.a, 0.0);
  // Fades (m): the game's fade distances are in meters of the unscaled path.
  float distM = distKm * 1000.0;
  float fadeScaled = max(atmoFade.x * atmoOn.y, 1.0);
  float g = 0.2 * clamp((distM - atmoFade.x) * atmoOn.y, 0.0, 1.0) / fadeScaled;
  float f = clamp(distM * atmoOn.y / fadeScaled, 0.0, 1.0);
  T = clamp(tr - g - atmoOn.w * f * tr, 0.0, 1.0);
  float fm = clamp(distM * atmoOn.y / max(atmoFade.y * atmoOn.y, 10.0), 0.0, 1.0);
  float smoothS = clamp(muS * 50.0, 0.0, 1.0);
  sa *= smoothS * smoothS * (3.0 - 2.0 * smoothS);
  float phaseR = (1.0 + nu * nu) * 0.05968310;
  vec3 sR = atmoFade.z * f * phaseR * atmoRayMult * (s + atmoRayAdd);
  vec3 mie = s * sa / max(s.r, 1e-4) * vec3(1.0, 0.4296296, 0.1752266) * atmoSkyMie;
  float phaseM = (1.0 + nu * nu) * 0.01627740 * pow(max(1.64 - 1.6 * nu, 0.0), -1.5);
  vec3 sM = atmoFade.w * fm * phaseM * atmoMieMult * (mie + atmoMieAdd);
  // Fake inscattering past its distance (world units; sky pixels read twice the distance).
  if (fakeDist > atmoFake.z) {
    float t = atmoFake.z > 0.0 ? clamp((fakeDist - atmoFake.z) / atmoFake.z, 0.0, 1.0) : 1.0;
    float k = t * (1.0 - atmoFake.x);
    sR += k * (atmoFakeColor * ((sR.r + sR.g + sR.b) / 3.0) * atmoFake.y - sR);
    T += k * (vec3(atmoFake.w) - T);
  }
  S = sR + sM;
  if (atmoFalloff.x + atmoFalloff.z < 2.0) {
    float up = dot(atmoFalloffDir.xyz, dir);
    float start = up < 0.0 ? atmoFalloff.z : atmoFalloff.x;
    float end = up < 0.0 ? atmoFalloff.w : atmoFalloff.y;
    float p = pow(clamp((abs(up) - start) / max(end - start, 1e-6), 0.0, 1.0), atmoFalloffDir.w);
    S *= 1.0 - p;
    T += p * (1.0 - T);
  }
  S *= atmoOn.z;
  T = 1.0 + atmoOn.z * (T - 1.0);
}
void atmoTerm(vec3 cam, vec3 v, out vec3 T, out vec3 S) { atmoTermFake(cam, v, length(v), T, S); }
// 01d297dc's procedural sky layer along the unit view dir (three frame) from the camera: rgb and
// alpha (Library sky-pixel.md, formula CONFIRMED; sky-radiance.md section 1 for the camera radius).
// Unexposed (pvExposure is the view's tone map). CONFIRMED (libtool shader 01d297dc, listing
// lines 539-610): the position is (0, 0, r), so below the atmosphere's top mu = the view's up
// component and muS = the sun's; the entry step to the top (553-570) only runs above it.
vec4 atmoSkyLayerOf(vec3 cam, vec3 dir) {
  vec3 g = vec3(dir.x, -dir.z, dir.y); // game frame, z up
  vec3 sun = normalize(atmoSun);
  vec3 sg = vec3(sun.x, -sun.z, sun.y);
  float span = max(atmoSkyFalloff.z - atmoSkyFalloff.y, 1e-6);
  vec3 fd = atmoSkyFalloffDir;
  float falloff = mix(atmoSkyFalloff.x, 1.0, clamp((dot(vec3(fd.x, fd.z, fd.y), g) + 1.0) / 2.0, 0.0, span) / span);
  float alpha = clamp(atmoSkyLayer.z * falloff, 0.0, 1.0);
  float rM = 6360010.0 + cam.y * 0.03048 + atmoSkyFalloff.w + (clamp(-g.z, -0.01, 0.35) + 0.01) * 55555.55;
  float r = rM / 1000.0;
  // Above the top the color is 0 and the alpha is still written (listing 661-662, 749-754, 798-806).
  if (r > ${ATMO_RT.toFixed(1)}) return vec4(0.0, 0.0, 0.0, alpha);
  float nu = dot(g, sg);
  vec4 I = atmoTable(r, g.z, sg.z, nu);
  vec3 T = atmoTrans(r, g.z);
  float PR = 0.0596831 * (1.0 + nu * nu);
  float PM = 0.1193662 * (0.36 * (1.0 + nu * nu)) / (2.64 * pow(max(1.64 - 1.6 * nu, 0.0), 1.5));
  vec3 getMie = I.rgb * I.a / max(I.r, 1e-4) * vec3(1.0, 0.4296, 0.1752);
  vec3 R = PR * atmoRayMult * (I.rgb + atmoRayAdd);
  vec3 M = PM * atmoMieMult * (atmoSkyMie * getMie + atmoMieAdd);
  float aureole = atmoSkyAerosol * 9.549297e-8 / pow(max(1.9604 - 1.96 * nu, 1e-6), 1.5);
  float disk = nu < cos(atmoSkySun.w * 0.008726646) ? 0.0 : 20.0;
  vec3 sunTerm = clamp(atmoSkySun.rgb * (disk + aureole), 0.0, 100.0);
  vec3 rgb = atmoSkyLayer.w * atmoSkyLayer.y * (R + M) * (1.0 + T * sunTerm);
  return vec4(max(rgb, vec3(0.0)), alpha);
}
`

/** A sky pixel's path (world units): 1e7 u is 3,280 km, past the atmosphere's 60 km at any depth scale. */
export const SKY_PATH_WU = 1e7
const PASS_VERTEX = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }'
// Every pixel: its view vector rebuilt from the depth, color · T + S. A sky pixel (depth 1 here,
// depth 0 in the game's reversed depth) goes through the same term, as d538346b runs it (Library
// sky-pixel.md, CONFIRMED: no depth-zero skip; the fake inscattering reads 2 x
// fake_inscattering_distance there, :977-987). Its path length is the game's reconstruction at
// depth 0, INFERRED to lie past the atmosphere's top: SKY_PATH_WU is far enough that every fade
// and the path saturate, so the term is that limit. The fog-volume branch at depth 0
// (fog_sky_falloff_start/end, :1241-1323) belongs to the height fog onyx does not draw on these maps.
const PASS_FRAGMENT = `
${ATMO_PARS}
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform mat4 invProjection;
uniform mat4 cameraWorld;
// The light terms diagnostic's fog multiplier (lightTerms3d), on surfaces only: 1 unless set.
uniform float uTermFog;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(tColor, vUv);
  float d = texture2D(tDepth, vUv).x;
  vec3 T, S;
  if (d >= 1.0) {
    vec4 q = invProjection * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = normalize(mat3(cameraWorld) * (q.xyz / q.w));
    // 01d297dc's layer over what the sky already holds (the dome): src-alpha blend, INFERRED from
    // its alpha output (its blend state and order are not decoded), then the composite over both.
    if (atmoSkyLayer.x > 0.5) {
      vec4 layer = atmoSkyLayerOf(cameraWorld[3].xyz, dir);
      c.rgb = layer.rgb * layer.a + c.rgb * (1.0 - layer.a);
    }
    atmoTermFake(cameraWorld[3].xyz, dir * ${SKY_PATH_WU.toFixed(1)}, 2.0 * atmoFake.z, T, S);
  } else {
    vec4 p = invProjection * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    atmoTerm(cameraWorld[3].xyz, mat3(cameraWorld) * (p.xyz / p.w), T, S);
    T = mix(vec3(1.0), T, uTermFog);
    S *= uTermFog;
  }
  gl_FragColor = vec4(c.rgb * clamp(T, 0.0, 1.0) + S, c.a);
}
`

/**
 * AtmospherePass: the term on the lit scene, from its depth, after the ambient occlusion and before
 * the particles. A screen pass, as in the game (the composite d538346b applies it to the frame):
 * the map materials take no sampler for it (grafted into them, its two tables pushed the heaviest
 * past the GPU's 16 texture units, Vacancy 2026-11-30). Skipped while the term is off.
 */
export class AtmospherePass extends Pass {
  private readonly quad = new FullScreenQuad()
  readonly material = new THREE.ShaderMaterial({
    vertexShader: PASS_VERTEX,
    fragmentShader: PASS_FRAGMENT,
    uniforms: { ...ATMO_UNIFORMS, uTermFog: LIGHT_TERM_UNIFORMS.uTermFog, tColor: { value: null }, tDepth: { value: null }, invProjection: { value: new THREE.Matrix4() }, cameraWorld: { value: new THREE.Matrix4() } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  })
  /** Copies the hazed image back into the frame's buffer. */
  readonly copyMaterial = new THREE.ShaderMaterial({
    vertexShader: PASS_VERTEX,
    fragmentShader: 'uniform sampler2D tSource; varying vec2 vUv; void main(){ gl_FragColor = texture2D(tSource, vUv); }',
    uniforms: { tSource: { value: null } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  })
  /** The hazed image: its own target, with no depth attached. */
  private readonly out = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false })
  private readonly camera: THREE.PerspectiveCamera
  private readonly depth: () => THREE.DepthTexture | null

  constructor(camera: THREE.PerspectiveCamera, depth: () => THREE.DepthTexture | null) {
    super()
    this.camera = camera
    this.depth = depth
    // The scene's depth is attached to one of the compositor's two buffers: drawn into that buffer
    // while sampling it, the draw is a feedback loop WebGL refuses (a black frame, 2026-11-30). So
    // the haze goes to `out`, then back into the buffer it was read from: no swap, every later pass
    // reads the buffer it read before.
    this.needsSwap = false
  }

  setSize(width: number, height: number): void {
    this.out.setSize(width, height)
  }

  render(renderer: THREE.WebGLRenderer, _writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    const depth = this.depth()
    if (!depth || ATMO_UNIFORMS.atmoOn.value.x < 0.5) return
    const u = this.material.uniforms
    u.tColor.value = readBuffer.texture
    u.tDepth.value = depth
    u.invProjection.value.copy(this.camera.projectionMatrixInverse)
    u.cameraWorld.value.copy(this.camera.matrixWorld)
    // No clear on either draw: the copy lands in a buffer whose depth and stencil the later passes
    // still test against (cleared, the particles behind walls drew over everything, 2026-11-30).
    const autoClear = renderer.autoClear
    renderer.autoClear = false
    try {
      this.quad.material = this.material
      renderer.setRenderTarget(this.out)
      this.quad.render(renderer)
      this.copyMaterial.uniforms.tSource.value = this.out.texture
      this.quad.material = this.copyMaterial
      renderer.setRenderTarget(this.renderToScreen ? null : readBuffer)
      this.quad.render(renderer)
    } finally {
      renderer.autoClear = autoClear
    }
  }

  dispose(): void {
    this.material.dispose()
    this.copyMaterial.dispose()
    this.out.dispose()
    this.quad.dispose()
  }
}

/**
 * The sky layer's meter write. 01d297dc's second target (CONFIRMED, `libtool shader 01d297dc -stage
 * pixel`, listing lines 788-810): rgb = pvExposure x scaled_exposure (cbPerView reg 81) x the layer,
 * then target 1 = auto_exposure_scalar (reg 80, offset 1280) x dot(rgb, Haeberli 0.3086, 0.6094,
 * 0.0820) in r, g and b, alpha 1. That target is the lighting-only image the meter histograms
 * (Library sky-radiance.md section 5). The view meters unexposed light, so pvExposure is left out
 * here as everywhere in the meter's image; scaled_exposure stays (`atmoSkyLayerOf` applies it).
 * Its alpha 1 replaces what the sky pixel held (INFERRED: target 1's blend state is not decoded;
 * with source alpha 1 a src-alpha blend replaces too).
 */
const SKY_METER_UNIFORMS = {
  /** auto_exposure_scalar while the layer draws, else 0 (no meter write). */
  atmoSkyMeter: { value: 0 },
  invProjection: { value: new THREE.Matrix4() },
  cameraWorld: { value: new THREE.Matrix4() },
}
// On the far plane, depth-tested: only pixels nothing drew (the sky) take it.
const SKY_METER_VERTEX = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,1.0,1.0); }'
export const SKY_METER_FRAGMENT = `
${ATMO_PARS}
uniform float atmoSkyMeter;
uniform mat4 invProjection;
uniform mat4 cameraWorld;
varying vec2 vUv;
void main() {
  vec4 q = invProjection * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize(mat3(cameraWorld) * (q.xyz / q.w));
  vec4 layer = atmoSkyLayerOf(cameraWorld[3].xyz, dir);
  gl_FragColor = vec4(atmoSkyMeter * dot(layer.rgb, vec3(0.3086, 0.6094, 0.0820)), 0.0, 0.0, 1.0);
}
`
/** The sky layer's meter program and the full-screen quad that draws it (made on the first draw). */
const skyMeter = sharedResource(() => {
  const material = new THREE.ShaderMaterial({
    vertexShader: SKY_METER_VERTEX,
    fragmentShader: SKY_METER_FRAGMENT,
    uniforms: { ...ATMO_UNIFORMS, ...SKY_METER_UNIFORMS },
    depthTest: true,
    depthFunc: THREE.LessEqualDepth,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
  })
  let quad: FullScreenQuad | null = null
  return {
    material,
    quad: () => (quad ??= new FullScreenQuad(material)),
    dispose(): void {
      quad?.dispose()
      quad = null
      material.dispose()
    },
  }
})

/** skyLayerMeters: whether the meter's image takes the sky layer (`meterSkyLayer`). */
export function skyLayerMeters(): boolean {
  return ATMO_UNIFORMS.atmoOn.value.x > 0.5 && ATMO_UNIFORMS.atmoSkyLayer.value.x > 0.5 && SKY_METER_UNIFORMS.atmoSkyMeter.value > 0
}

/**
 * meterSkyLayer draws 01d297dc's meter write (`SKY_METER_UNIFORMS`) into the bound meter target,
 * after the scene and before its readback, on every pixel the scene left at the far plane. Nothing
 * while the layer does not draw or its auto_exposure_scalar is 0.
 */
export function meterSkyLayer(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
  if (!skyLayerMeters()) return
  SKY_METER_UNIFORMS.invProjection.value.copy(camera.projectionMatrixInverse)
  SKY_METER_UNIFORMS.cameraWorld.value.copy(camera.matrixWorld)
  const autoClear = renderer.autoClear
  renderer.autoClear = false
  try {
    skyMeter().quad().render(renderer)
  } finally {
    renderer.autoClear = autoClear
  }
}

/** The sky layer's meter program, for the warm-up to compile at load (`passExtras`). */
export function atmosphereMeterMaterials(): THREE.Material[] {
  return [skyMeter().material]
}

let tables: BrunetonTables | null = null
let current: AtmosphereData | null = null
let enabled = true

/**
 * The one-texel stand-ins the two table samplers hold while no tables are drawn. Released with the
 * session: the samplers then hold nothing until the next `setAtmosphere` puts a fresh pair back.
 */
const blankTables = sharedResource(() => {
  const tex2d = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
  tex2d.needsUpdate = true
  const tex3d = new THREE.Data3DTexture(new Uint8Array(4), 1, 1, 1)
  tex3d.needsUpdate = true
  return {
    tex2d,
    tex3d,
    dispose(): void {
      tex2d.dispose()
      tex3d.dispose()
      if (ATMO_UNIFORMS.atmoTransmittance.value === tex2d) ATMO_UNIFORMS.atmoTransmittance.value = null
      if (ATMO_UNIFORMS.atmoInscatter.value === tex3d) ATMO_UNIFORMS.atmoInscatter.value = null
    },
  }
})
ATMO_UNIFORMS.atmoTransmittance.value = blankTables().tex2d
ATMO_UNIFORMS.atmoInscatter.value = blankTables().tex3d

const mulTint = (c: Rgb, s: number, into: THREE.Vector3): void => {
  into.set(c[0] * s, c[1] * s, c[2] * s)
}

/** skyLayerDraws: whether 01d297dc's sky layer draws: its Rayleigh Scale (rayleigh_strength) draws anything. */
function skyLayerDraws(d: AtmosphereData): boolean {
  return d.rayleighScale > 0
}

/**
 * skyFalloffDirection: falloff_direction as the game's fill writes it (HaloInfinite.exe 0x140a7ca74,
 * CONFIRMED): the dwsg +0x1D8..+0x1E0 copied in order (0x140a7ccae..0x140a7ccd2), except when every
 * component is within 1e-4 of 0 (0x140a7cc3a..0x140a7cc8b), where it is (0, -1, 0) (-1 from
 * 0x143cd84ec at 0x140a7cc8d, stored at 0x140a7cca4 and 0x140a7ccd2).
 */
export function skyFalloffDirection(fd: Rgb): Rgb {
  return fd.every((c) => Math.abs(c) <= 1e-4) ? [0, -1, 0] : [fd[0], fd[1], fd[2]]
}

/**
 * The pass runs when the composite term (Bruneton Fog Intensity > 0) or the sky layer draws. The
 * 01d297dc listing reads no Bruneton Fog Intensity (cbPerView 1376, register 86) nor
 * is_sky_scattering_active (1512, register 94): its cbuffer loads are registers 7, 37, 71-83 and 85
 * only (CONFIRMED, `libtool shader 01d297dc`), so the layer draws on its own on a map whose
 * Bruneton is 0 (Breaker); the composite is then the identity (atmoOn.z = 0: T = 1, S = 0). That
 * the game dispatches the pass on such a map is INFERRED (its CPU-side gate is not traced).
 */
function passDraws(d: AtmosphereData): boolean {
  return d.brunetonIntensity > 0 || skyLayerDraws(d)
}

/** applyAtmosphere writes the current data into the uniforms (no recompile). */
function applyAtmosphere(): void {
  const u = ATMO_UNIFORMS
  const d = current
  const m = SKY_METER_UNIFORMS.atmoSkyMeter
  if (!d || !tables || !enabled || !passDraws(d)) {
    u.atmoOn.value.x = 0
    m.value = 0
    return
  }
  m.value = skyLayerDraws(d) ? Math.max(d.autoExposureScalar, 0) : 0
  u.atmoTransmittance.value = tables.transmittance
  u.atmoInscatter.value = tables.inscatter
  u.atmoOn.value.set(1, d.depthScale, d.brunetonIntensity, d.extinctionOffset)
  u.atmoFade.value.set(d.extinctionFadeDistance, d.mieExtinctionFadeDistance, d.rayleighStrength, d.mieStrength)
  mulTint(d.rayleighMultTint, d.rayleighMultTintStrength, u.atmoRayMult.value)
  mulTint(d.rayleighAddTint, d.rayleighAddTintStrength, u.atmoRayAdd.value)
  mulTint(d.mieMultTint, d.mieMultTintStrength, u.atmoMieMult.value)
  mulTint(d.mieAddTint, d.mieAddTintStrength, u.atmoMieAdd.value)
  u.atmoSkyMie.value = d.mieScale
  u.atmoFake.value.set(d.inscatteringStrength, d.fakeInscatteringIntensity, d.fakeInscatteringDistance, d.fakeInscatteringExtinction)
  u.atmoFakeColor.value.set(...d.fakeInscatteringColor)
  u.atmoFalloff.value.set(d.brunetonFalloffStartUp, d.brunetonFalloffEndUp, d.brunetonFalloffStartDown, d.brunetonFalloffEndDown)
  const fd = toThree(d.falloffDirection)
  if (fd.lengthSq() > 0) fd.normalize()
  u.atmoFalloffDir.value.set(fd.x, fd.y, fd.z, d.brunetonFalloffPower)
  u.atmoSkyLayer.value.set(skyLayerDraws(d) ? 1 : 0, d.rayleighScale, d.scatteringAlpha, d.skyScaledExposure)
  u.atmoSkyFalloff.value.set(d.falloffMinAlpha, d.falloffStart, d.falloffEnd, d.cameraHeight)
  u.atmoSkyFalloffDir.value.set(...skyFalloffDirection(d.falloffDirection))
  u.atmoSkySun.value.set(...d.sunLightColor, d.sunDiskSize)
  u.atmoSkyAerosol.value = d.aerosolDensity
}

/**
 * setAtmosphere takes a map's atmosphere (`atmosphereOf`) and the sun's direction (three frame,
 * toward the sun); null draws none. The tables are precomputed here, at load, when the term draws.
 */
export function setAtmosphere(data: AtmosphereData | null, renderer: THREE.WebGLRenderer, sun: THREE.Vector3): void {
  tables?.dispose()
  tables = null
  current = data
  ATMO_UNIFORMS.atmoTransmittance.value = blankTables().tex2d
  ATMO_UNIFORMS.atmoInscatter.value = blankTables().tex3d
  ATMO_UNIFORMS.atmoSun.value.copy(sun).normalize()
  // The sky layer samples the same tables (sky-pixel.md), so they are made whenever the pass draws.
  // Compiled off the main thread first, drawn once linked; the warm-up waits for it (`atmosphereReady`).
  if (data && passDraws(data)) {
    pendingTables = prepareBruneton(renderer, data.medium).then((draw) => {
      if (current !== data) return
      tables?.dispose()
      tables = draw()
      applyAtmosphere()
    }).catch((error: unknown) => console.warn('3D replay: atmosphere tables not made', error))
  } else pendingTables = Promise.resolve()
  installAtmosphereHandle()
  applyAtmosphere()
}

/** The tables of the last `setAtmosphere` drawn (or none to draw): the load's warm-up awaits it. */
let pendingTables: Promise<void> = Promise.resolve()
export function atmosphereReady(): Promise<void> {
  return pendingTables
}

/** `window.__it3dAtmosphere`: the data drawn, `enabled`, and every field writable (`.data.depthScale = 800`). */
function installAtmosphereHandle(): void {
  if (typeof window === 'undefined') return
  const w = window as unknown as { __it3dAtmosphere?: unknown }
  w.__it3dAtmosphere = {
    get enabled() {
      return enabled
    },
    set enabled(v: boolean) {
      enabled = !!v
      applyAtmosphere()
    },
    data: current
      ? new Proxy(current, {
          set(o, k, v) {
            ;(o as unknown as Record<string | symbol, unknown>)[k] = v
            applyAtmosphere()
            return true
          },
        })
      : null,
    apply: applyAtmosphere,
    get uniforms() {
      return Object.fromEntries(Object.entries(ATMO_UNIFORMS).map(([k, u]) => [k, u.value instanceof THREE.Texture ? u.value.constructor.name : typeof u.value === 'number' ? u.value : (u.value as THREE.Vector4).toArray()]))
    },
  }
}
