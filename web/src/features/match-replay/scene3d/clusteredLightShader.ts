// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { DYNAMIC_SHADOW_FADE, FORGE_SHADOW_FILTER_WIDTH, FORGE_STATIC_GOBO_FADE, FORGE_STATIC_SHADOW_RESOLUTION, LAMP_SHADOW_BIAS, LAMP_SHADOW_DISC } from './lampShadows3d'
import { LAMP_RECORD_TEXELS, MAX_CELL_LAMPS } from './clusteredLights'
import { AO_OMNI_WEIGHT, AO_SPOT_WEIGHT } from './indirectAo3d'
import { mapTermGate } from './mapTerms3d'

/**
 * The game's direct-light lobe, shared by the sun and every local light (forward pass f4a173c7: the
 * light loop L2356-L2590, the sun L3380-L3543, the same lobe in both). Grafted onto every material
 * `BakedLight.apply` touches, before three's physical lighting chunk so `RE_Direct_Physical` can
 * call it (`DIRECT_SPECULAR_STATEMENT`).
 *
 * gameF0: the pass's F0 remapped by roughness before its Fresnel (sun L3414-L3447, lights
 * L2462-L2494, CONFIRMED): m = min(F0, 1 - r), F0r = m + (F0 - m)(1 - r), F0' = mix(F0r, F0, metal).
 * The pass's F0 is mix(its dielectric scalar, albedo, metal) (L2169-L2181), as three's
 * specularColor is, so three's value goes in as F0. A dielectric's 0.04 changes only where
 * r > 0.96; a metal never.
 *
 * gameMetal: the fragment's metalness, copied after three's lights_physical_fragment
 * (`GAME_METAL_STATEMENT`), for the remap inside RE_Direct; 0 in a program without one.
 */
export const GAME_LOBE_HEAD = /* glsl */ `
// The Fresnel exponent: 5 everywhere except the level glass, which defines its custom_FPower
// (gameGlass3d, Library level-glass.md section 2).
#ifndef GAME_FRESNEL_POWER
#define GAME_FRESNEL_POWER 5.0
#endif
float gameMetal = 0.0;
vec3 gameF0(vec3 f0, float roughness, float metal) {
  float g = 1.0 - roughness;
  vec3 m = min(f0, vec3(g));
  return mix(m + (f0 - m) * g, f0, metal);
}
// The game's specular lobe (forward pass f4a173c7; the CPU mirror is lampSpecularLobe in
// clusteredLights.ts): D = a^2 / (NoH^2 (a^2 - 1) + 1)^2 with a = r^2, the visibility
// 1 / ((NoL (1 - k) + k)(NoV (1 - k) + k)) with k = (r + 1)^2 / 4, no pi and no 4, and Fresnel
// F0 + (max(1 - r, F0) - F0)(1 - LoH)^5. Times NoL. A light's color here is game energy x pi
// (LAMP_SCALE, the sun's intensity x pi in lighting.ts), so the lobe divides it back out.
vec3 lampSpecularGame(vec3 lightDir, vec3 normal, vec3 viewDir, float roughness, vec3 f0) {
  vec3 halfDir = normalize(lightDir + viewDir);
  float noL = saturate(dot(normal, lightDir));
  float noV = saturate(dot(normal, viewDir));
  float noH = saturate(dot(normal, halfDir));
  float loH = saturate(dot(lightDir, halfDir));
  float a = roughness * roughness;
  float a2 = a * a;
  float d = noH * noH * (a2 - 1.0) + 1.0;
  float k = (roughness + 1.0) * (roughness + 1.0) * 0.25;
  float vis = (noL * (1.0 - k) + k) * (noV * (1.0 - k) + k);
  vec3 fresnel = f0 + (max(vec3(1.0 - roughness), f0) - f0) * pow(1.0 - loH, GAME_FRESNEL_POWER);
  return fresnel * (a2 * noL / max(d * d * vis, 1e-10)) / PI;
}`

/** Where `GAME_METAL_STATEMENT` goes: after three's physical material setup, in main. */
export const LIGHTS_PHYSICAL_FRAGMENT = '#include <lights_physical_fragment>'
export const GAME_METAL_STATEMENT = '\ngameMetal = metalnessFactor;'

/**
 * The direct specular of three's `RE_Direct_Physical` (the sun, three's point lights), rewritten to
 * the game's lobe: three's GGX has the 4 in its visibility term the game's lacks, a quarter of the
 * game's highlight (f4a173c7 L3471-L3543 for the sun). Matched on three's exact statement in
 * `lights_physical_pars_fragment`; when three changed it the graft keeps three's and warns once.
 */
export const DIRECT_SPECULAR_STATEMENT: readonly [string, string] = [
  'reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );',
  'reflectedLight.directSpecular += directLight.color * lampSpecularGame( directLight.direction, geometryNormal, geometryViewDir, material.roughness, gameF0( material.specularColor, material.roughness, gameMetal ) );',
]

/**
 * The game's far window (clusteredLights.lampFalloff): c = clamp(d, start, end), 1 / c^2 minus a
 * line reaching 0 at the end (the record builder 0x1405b24a4's scale and offset); 0 beyond. Shared
 * by the surfaces' lamp loop and the volumetric fog's lamps (volumetric3d), as the game's light
 * record feeds both. 0 at and past the end, the light's bounding sphere: a no-op for start < end,
 * the bound for a light whose start equals its end (lampFalloff).
 */
export const LAMP_FAR_GLSL = /* glsl */ `
float lampFar(float d, float start, float end) {
  if (d >= end) return 0.0;
  float s = min(max(start, 0.0), end);
  float c = clamp(d, s, end);
  float end2 = end * end;
  float scale = 1.0 / (end2 * max(end - s, 1e-4));
  float far = 1.0 / max(c * c, 0.01) - (c * scale + (1e-4 / end2 - scale * s));
  return max(far, 0.0);
}
`

/** The lamp's frustum (`lampFrustumUv`), shared by the surfaces' lamp loop and the volumetric fog's lamps. */
export const LAMP_FRUSTUM_GLSL = /* glsl */ `
// The lamp's frustum, shared by its gobo and its shadow (the game's spot shadow camera 0x1405dd814,
// which carries both): at the lamp, looking along its forward, up its own up axis (w 1) or a world
// reference, the outer cone as the full field of view, aspect 1. uv: 0..1 across the frustum, rows
// top to bottom (the gobo images' order); z: the distance along the forward. False behind the lamp.
// Mirrored on the CPU by lampShadows3d.lampFrustumUv.
bool lampFrustumUv(vec3 delta, vec3 fwd, vec4 up, float cosOuter, out vec2 uv, out float z) {
  z = dot(delta, fwd);
  if (z <= 1e-4) return false;
  vec3 ref = mod(up.w, 2.0) > 0.5 ? up.xyz : (abs(fwd.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0));
  vec3 right = normalize(cross(ref, fwd));
  vec3 upAxis = cross(fwd, right);
  float c = clamp(cosOuter, 0.001, 0.9999);
  float span = max(z * sqrt(max(1.0 - c * c, 0.0)) / c, 1e-4);
  uv = vec2(0.5 + 0.5 * dot(delta, right) / span, 0.5 - 0.5 * dot(delta, upAxis) / span);
  return true;
}
`

// The driver can retain a loop when its bound comes from a uniform. Match the
// expanded path's offset precision, order of addition and rotation.
const loopedTaps = /* glsl */ `  const vec2 disc[${LAMP_SHADOW_DISC.length}] = vec2[${LAMP_SHADOW_DISC.length}](${LAMP_SHADOW_DISC.map(([x, y]) => `vec2(${x.toFixed(3)}, ${y.toFixed(3)})`).join(', ')});
  for (int i = 0; i < uLampTapCount; ++i) {
    vec2 t = disc[i];
    s += lampShadowTap(base, side, uv + vec2(t.x * rc.x - t.y * rc.y, t.x * rc.y + t.y * rc.x), d);
  }`

/** Direct lighting from the grid, in the view-space frame three.js uses. */
const lampHead = (loop: boolean) => /* glsl */ `${loop ? '\nuniform int uLampTapCount;' : ''}
uniform vec3 uLampMin;
uniform ivec3 uLampDims;
uniform float uLampCellSize;
uniform ivec4 uLampOffsets;
// The light terms diagnostic's lamps multiplier (lightTerms3d, window.__it3dLightTerms.lamps).
uniform float uTermLamps;
// 1 the lamp diffuse takes the game's (1 - r/3) x Burley x (1 - F.a), 0 the old bare Lambert
// (lightTerms3d, window.__it3dLampDiffuseGame).
uniform float uLampDiffuseGame;
${LAMP_FAR_GLSL}
const float LAMP_SHADOW_BIAS = ${LAMP_SHADOW_BIAS.toFixed(6)};
// The game's static shadow filter radius in tile uv (lampShadows3d FORGE_SHADOW_FILTER_WIDTH).
const float LAMP_SHADOW_RADIUS = ${(FORGE_SHADOW_FILTER_WIDTH / FORGE_STATIC_SHADOW_RESOLUTION).toFixed(8)};
const vec2 LAMP_GOBO_FADE = vec2(${FORGE_STATIC_GOBO_FADE[0].toFixed(1)}, ${FORGE_STATIC_GOBO_FADE[1].toFixed(1)});
const vec2 LAMP_DYNAMIC_SHADOW_FADE = vec2(${DYNAMIC_SHADOW_FADE[0].toFixed(1)}, ${DYNAMIC_SHADOW_FADE[1].toFixed(1)});
// The atlas texel at a linear offset. Its row and column come without an integer divide or
// modulo, which Direct3D under ANGLE emulates in many instructions (and this runs for every record
// texel, index texel, gobo tap and shadow tap of every lamp, per pixel): a float quotient, exact to
// within one row below 2^24 texels (the atlas's ATLAS_MAX_TEXELS), then one exact correction.
// lampAtlasCoord in clusteredLights.ts is its CPU twin.
vec4 lampTexelIn(int offset, int width) {
  int row = int(float(offset) / float(width));
  int col = offset - row * width;
  if (col < 0) { row -= 1; col += width; } else if (col >= width) { row += 1; col -= width; }
  return texelFetch(uBakedIrr, ivec2(col, row), 0);
}
vec4 lampTexel(int offset) {
  return lampTexelIn(offset, int(uBakedSize.x));
}
// Sample a gobo packed into the shared lamp atlas (bilinear across the side x side texels).
vec3 sampleLampGobo(int base, int side, vec2 uv) {
  vec2 p = clamp(uv, vec2(0.0), vec2(1.0)) * float(side) - 0.5;
  vec2 f = clamp(p - floor(p), vec2(0.0), vec2(1.0));
  ivec2 p0 = clamp(ivec2(floor(p)), ivec2(0), ivec2(side - 1));
  ivec2 p1 = min(p0 + ivec2(1), ivec2(side - 1));
  vec3 c00 = lampTexel(base + p0.y * side + p0.x).rgb;
  vec3 c10 = lampTexel(base + p0.y * side + p1.x).rgb;
  vec3 c01 = lampTexel(base + p1.y * side + p0.x).rgb;
  vec3 c11 = lampTexel(base + p1.y * side + p1.x).rgb;
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}
${LAMP_FRUSTUM_GLSL}
// One comparison tap: lit (1) where the point (window depth d) is no deeper than the caster, at the
// four nearest texels blended bilinearly (a linear comparison sampler, INFERRED).
float lampShadowTap(int base, int side, vec2 uv, float d) {
  vec2 p = clamp(uv, vec2(0.0), vec2(1.0)) * float(side) - 0.5;
  vec2 f = clamp(p - floor(p), vec2(0.0), vec2(1.0));
  ivec2 p0 = clamp(ivec2(floor(p)), ivec2(0), ivec2(side - 1));
  ivec2 p1 = min(p0 + ivec2(1), ivec2(side - 1));
#ifdef MAP_TERMS
  bool packedTap = uMapTermsD.x > 0.5;
#else
  bool packedTap = true;
#endif
  // Each tile texel holds its own depth in r and its +x, +y and +x+y neighbours' (clamped at the tile's
  // edge, as p1 is) in g, b and a (lampShadows3d packShadowNeighbors; Codex, Round 6): one fetch for the
  // four, the same depths, comparisons and blend (lampShadowPacked).
  if (packedTap) {
    vec4 s = step(vec4(d), lampTexel(base + p0.y * side + p0.x));
    return mix(mix(s.r, s.g, f.x), mix(s.b, s.a, f.x), f.y);
  }
  float s00 = step(d, lampTexel(base + p0.y * side + p0.x).r);
  float s10 = step(d, lampTexel(base + p0.y * side + p1.x).r);
  float s01 = step(d, lampTexel(base + p1.y * side + p0.x).r);
  float s11 = step(d, lampTexel(base + p1.y * side + p1.x).r);
  return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
}
// A lamp's static shadow (lampShadows3d): its tile holds the nearest caster's depth as three's
// perspective shadow camera writes it (0..1 window depth, the D3D projected z/w, near and far from
// the record). The game's filter (036dcaa0 L9762-9849): the projected depth minus the tag's bias
// (lit outside 0..1), six taps on LAMP_SHADOW_DISC rotated per pixel by pi x frac(cos(dot(pixel,
// (23.1407, 2.6651))) x 12345.6789) (its frame term left out), radius the Filter Width in tile uv,
// averaged.
float sampleLampShadow(int base, int side, vec2 uv, float z, float near, float far) {
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return 1.0;
  float d = 0.5 * ((far + near) / (far - near) - 2.0 * far * near / ((far - near) * z)) + 0.5 - LAMP_SHADOW_BIAS;
  if (d < 0.0 || d > 1.0) return 1.0;
  float angle = fract(cos(dot(gl_FragCoord.xy, vec2(23.14069, 2.6651442))) * 12345.679) * 3.14159265;
  vec2 rc = LAMP_SHADOW_RADIUS * vec2(cos(angle), sin(angle));
  // Each tap (x, y) of the disc, rotated: (x rc.x - y rc.y, x rc.y + y rc.x).
  float s = 0.0;
${loop ? loopedTaps : LAMP_SHADOW_DISC.map(([x, y]) => `  s += lampShadowTap(base, side, uv + vec2(${x.toFixed(3)} * rc.x - (${y.toFixed(3)}) * rc.y, ${x.toFixed(3)} * rc.y + (${y.toFixed(3)}) * rc.x), d);`).join('\n')}
  return s / ${LAMP_SHADOW_DISC.length.toFixed(1)};
}
// The Forge light tag's static shadow + gobo fade at camera-to-light distance dCam (lampShadows3d
// staticGoboFade): 0 full, 1 none; the shaders apply lerp(term, 1, fade).
float lampStaticGoboFade(float dCam) {
  return clamp((dCam - LAMP_GOBO_FADE.x) / (LAMP_GOBO_FADE.y - LAMP_GOBO_FADE.x), 0.0, 1.0);
}
// The dynamic shadow's fade (lampShadows3d dynamicShadowFade): 0 full, 1 none.
float lampDynamicShadowFade(float dCam) {
  return clamp((dCam - LAMP_DYNAMIC_SHADOW_FADE.x) / (LAMP_DYNAMIC_SHADOW_FADE.y - LAMP_DYNAMIC_SHADOW_FADE.x), 0.0, 1.0);
}`

export const LAMP_HEAD = lampHead(false)
export const LAMP_LOOP_HEAD = lampHead(true)

/**
 * A foliage pixel (shading model 2, foliageTranslucency3d) under a lamp: the deferred pass lights
 * model 2 the same way for the sun and the local lights (shbc 7ef7bccd: one function serves both),
 * so a lamp takes RE_Direct_Foliage's two terms on top of its Lambert and game lobe: the N.L wrap
 * ((saturate(N.L) + w) / (1 + w), on the diffuse and the specular's N.L) and the transmission lobe
 * scaled by the G-buffer amount. Only in programs that carry FOLIAGE_TRANSLUCENCY (a material's own
 * program, compiled at load), whose declarations (foliageWrap, foliageLobe, foliageColor,
 * foliageTransmission, gFoliageAmount) precede the lights.
 */
export const LAMP_FOLIAGE = /* glsl */ `
#ifdef FOLIAGE_TRANSLUCENCY
      {
        float lampWrapped = foliageWrap(lampNoL);
        reflectedLight.directDiffuse += (lampWrapped - lampNoL) * clusteredLamp.color * lampLambert;
        reflectedLight.directSpecular += clusteredLamp.color * (foliageLobe(clusteredLamp.direction, geometryNormal, geometryViewDir, material.roughness, lampF0, lampWrapped) - foliageLobe(clusteredLamp.direction, geometryNormal, geometryViewDir, material.roughness, lampF0, lampNoL));
        reflectedLight.directDiffuse += clusteredLamp.color * RECIPROCAL_PI * gFoliageAmount * uFoliageC.x * foliageColor(material.diffuseColor) * foliageTransmission(clusteredLamp.direction, dot(geometryNormal, clusteredLamp.direction), geometryViewDir, material);
      }
#endif`

export const LAMP_APPLY = /* glsl */ `
#if defined( RE_Direct )
${mapTermGate('MAP_LAMPS_ON', 'uMapTermsA.x')}${mapTermGate('MAP_LAMP_SHADOWS_ON', 'uMapTermsC.x')}${mapTermGate('MAP_LAMP_GOBOS_ON', 'uMapTermsC.y')}${mapTermGate('MAP_LAMP_RANGE_FIRST', 'uMapTermsC.z')}${mapTermGate('MAP_LAMP_FACING_FIRST', 'uMapTermsC.w')}
if (uBakedOn > 0.5 && MAP_LAMPS_ON) {
  ivec3 lampCell = ivec3(floor((vBakedWorld - uLampMin) / uLampCellSize));
  if (all(greaterThanEqual(lampCell, ivec3(0))) && all(lessThan(lampCell, uLampDims))) {
    int lampCellIndex = lampCell.x + uLampDims.x * (lampCell.y + uLampDims.y * lampCell.z);
    // Per-pixel constants, out of the loop: the atlas width, the view rotation, the F0 remap and
    // the Lambert term are the same for every lamp.
    int lampWidth = int(uBakedSize.x);
    mat3 lampViewRotation = mat3(viewMatrix);
    vec3 lampF0 = gameF0(material.specularColor, material.roughness, gameMetal);
    vec3 lampLambert = BRDF_Lambert(material.diffuseColor);
    vec4 lampEntry = lampTexelIn(uLampOffsets.x + lampCellIndex, lampWidth);
    int lampStart = int(lampEntry.x);
    int lampCount = int(lampEntry.y);
    vec4 lampIndices = vec4(0.0);
    for (int lampI = 0; lampI < ${MAX_CELL_LAMPS}; lampI++) {
      if (lampI >= lampCount) break;
      int lampIndexOffset = lampStart + lampI;
      int lampLane = lampIndexOffset % 4;
      // One fetch per four indices: the texel holds the next four, read again only at a new texel.
      if (lampI == 0 || lampLane == 0) lampIndices = lampTexelIn(uLampOffsets.y + lampIndexOffset / 4, lampWidth);
      // The component by a mask, not lampIndices[i]: Direct3D's compiler under ANGLE reads a
      // vec4 indexed at run time as "potentially uninitialized" (warning X4000, every lit program).
      int lampIndex = int(dot(lampIndices, vec4(equal(ivec4(lampLane), ivec4(0, 1, 2, 3)))));
      int lampRecord = uLampOffsets.z + lampIndex * ${LAMP_RECORD_TEXELS};
      vec4 lampPosition = lampTexelIn(lampRecord, lampWidth);
      vec3 lampView = (viewMatrix * vec4(lampPosition.xyz, 1.0)).xyz;
      vec3 lampVector = lampView - geometryPosition;
      float lampDistance = length(lampVector);
      // The bounding sphere (|position.w|, where lampFar is 0 and the lamp skipped) before the terms and
      // near texels are read: the same lamps skipped, two texels fewer for each one out of reach.
      // MAP_LAMP_RANGE_FIRST (mapTerms3d uMapTermsC.z, perfToggles3d lampRangeFirst) off in the merged
      // program reads them first as before, for the A/B (docs/FRAME-RATE.md section 14).
      if (MAP_LAMP_RANGE_FIRST && lampDistance >= abs(lampPosition.w)) continue;
      vec3 lampDir = normalize(lampVector);
#ifndef FOLIAGE_TRANSLUCENCY
      // A surface facing away (N.L <= 0, so lampNoL below is 0): its diffuse and lampSpecularGame both
      // carry N.L, so the lamp adds exactly 0; skipped before its color, direction, gobo and shadow
      // taps (Codex, Round 6). Foliage keeps every lamp: its wrap and transmission light the back.
      // MAP_LAMP_FACING_FIRST (mapTerms3d uMapTermsC.w, perfToggles3d lampFacingFirst) off in the
      // merged program goes on as before, for the A/B (docs/FRAME-RATE.md section 14).
      if (MAP_LAMP_FACING_FIRST && dot(geometryNormal, lampDir) <= 0.0) continue;
#endif
      // The record's terms (clusteredLights.appendLampData texel 6): the Camera Distance Fade, the
      // light update's (0x1404a9b48, clusteredLights.cameraFadeFactor): the color fades out
      // linearly between start and end and the light is skipped past the end (camera at the
      // view-space origin; the distance being to the camera is INFERRED).
      vec4 lampTerms = lampTexelIn(lampRecord + 6, lampWidth);
      float lampCamDistance = length(lampView);
      float lampCamFade = 1.0;
      if (lampTerms.y > 0.0) {
        if (lampCamDistance >= lampTerms.y) continue;
        lampCamFade = 1.0 - clamp((lampCamDistance - lampTerms.x) / max(lampTerms.y - lampTerms.x, 1e-4), 0.0, 1.0);
      }
      vec4 lampNearGobo = lampTexelIn(lampRecord + 3, lampWidth);
      vec2 lampNear = lampNearGobo.xy;
      // The game's spot^2 x begin^3 x far (clusteredLights lampAttenuation, its GPU twin), d in
      // game units. Each factor that is 0 skips the lamp before the rest is fetched or computed:
      // its contribution is the color times that 0.
      // A negative range flags a static shadow tile (clusteredLights.appendLampData): the range is its size.
      float lampFarFactor = lampFar(lampDistance, lampNearGobo.z, abs(lampPosition.w));
      if (lampFarFactor <= 0.0) continue;
      // The game's begin^3, begin = sat((d - near start) / max(near end - near start, 0.0001))
      // (the exe's fill, clusteredLights.nearWindow).
      float nearFactor = 1.0;
      if (lampNear.x > 0.0 || lampNear.y > 0.0) {
        float t = clamp((lampDistance - lampNear.x) / max(lampNear.y - lampNear.x, 1e-4), 0.0, 1.0);
        nearFactor = t * t * t;
        if (nearFactor <= 0.0) continue;
      }
      vec4 lampColor = lampTexelIn(lampRecord + 1, lampWidth);
      IncidentLight clusteredLamp;
      clusteredLamp.direction = lampDir;
      // Spot: sat(linear in cos)^2, the game's form; INFERRED endpoints (outer, inner). A point
      // lamp (w -2) never reads its direction texel.
      float lampSpot = 1.0;
      vec3 lampGoboTint = vec3(1.0);
      float lampShadow = 1.0;
      if (lampColor.w > -1.5) {
        vec4 lampDirection = lampTexelIn(lampRecord + 2, lampWidth);
        vec3 lampAxis = normalize(lampViewRotation * lampDirection.xyz);
        float spotT = clamp((dot(-clusteredLamp.direction, lampAxis) - lampColor.w) / max(lampDirection.w - lampColor.w, 1e-6), 0.0, 1.0);
        lampSpot = spotT * spotT;
        if (lampSpot <= 0.0) continue;
        // The lamp's frustum (lampFrustumUv), shared by its gobo (himap gobo.go, infinite-library
        // 76c8ae9) and its static shadow (lampShadows3d): the game's spot shadow camera carries both.
        // A negative range flags a static shadow tile (clusteredLights.appendLampData), so a lamp
        // without one reads no more texels than before.
        bool lampHasShadow = lampPosition.w < 0.0 && MAP_LAMP_SHADOWS_ON;
        bool lampHasGobo = lampNearGobo.w > 0.5 && uLampOffsets.w > 0 && MAP_LAMP_GOBOS_ON;
        if (lampHasGobo || lampHasShadow) {
          vec4 lampUp = lampTexelIn(lampRecord + 4, lampWidth);
          vec2 lampUv;
          float lampZ;
          if (lampFrustumUv(vBakedWorld - lampPosition.xyz, normalize(lampDirection.xyz), lampUp, lampColor.w, lampUv, lampZ)) {
            // A Forge light (up w bit 2): its gobo fades with the camera's distance to the light
            // (view space: the camera at the origin); other gobos stay whole. Every shadow fades:
            // a dynamic-only native spot (w bit 4) 10..15 u, every other one 35..45 u (the game's
            // static and dynamic shadow fades, Library Q-lampspec); past the end it is unshadowed.
            float lampFade = mod(lampUp.w, 4.0) > 1.5 ? lampStaticGoboFade(lampCamDistance) : 0.0;
            if (lampHasGobo) lampGoboTint = mix(sampleLampGobo(int(lampNearGobo.w + 0.5), uLampOffsets.w, lampUv), vec3(1.0), lampFade);
            float lampShadowFade = lampUp.w > 3.5 ? lampDynamicShadowFade(lampCamDistance) : lampStaticGoboFade(lampCamDistance);
            if (lampHasShadow && lampShadowFade < 1.0) {
              vec4 lampShadowTile = lampTexelIn(lampRecord + 5, lampWidth);
              lampShadow = mix(sampleLampShadow(int(lampShadowTile.x + 0.5), int(lampShadowTile.y + 0.5), lampUv, lampZ, lampShadowTile.z, lampShadowTile.w), 1.0, lampShadowFade);
            }
          }
        }
      }
      // The lamp's AO (indirectAo3d DIRECT_AO_HEAD): lerp(1, ao, pvAoParams spot 0.5 / omni 1.0), deferred pass 7ef7bccd.
      float lampAo = aoLightWeight(lampColor.w > -1.5 ? ${AO_SPOT_WEIGHT.toFixed(2)} : ${AO_OMNI_WEIGHT.toFixed(2)});
      clusteredLamp.color = lampColor.rgb * lampGoboTint * lampShadow * lampSpot * nearFactor * lampFarFactor * uTermLamps * lampCamFade * lampAo;
      // The record's diffuse and specular scalars (0 or 1, the light's switches; w = diffuse + 2 x
      // specular) and its minRoughness, [0.05, 1] (the light update's clamp; its use as a floor on
      // the pixel's roughness is INFERRED).
      float lampDiffuseScalar = mod(lampTerms.w, 2.0) > 0.5 ? 1.0 : 0.0;
      float lampSpecularScalar = lampTerms.w > 1.5 ? 1.0 : 0.0;
      float lampRoughness = max(material.roughness, lampTerms.z);
      // Diffuse as three's Lambert (the pass's albedo x (1 - metal) x color x N.L, no pi, L3550; LAMP_SCALE
      // carries the pi three divides by) times the deferred lamp loop's own factors (78ba01f6, spot
      // loop L1827-L1859, point loop the same; Library indirect-scale.md "dig Q-kgain", CONFIRMED):
      // diffuseScalar x atten x color x N.L x (1 - r/3) x Q x Burley x (1 - F.a), no pi.
      // - r: max(G-buffer roughness, the record's value beside the color), %935 L1681: lampRoughness.
      // - Q (%1080, L1826): select(debug, sat(sat(N.L) + 1) x lerp(1, ao, w), lerp(1, ao, w)), so
      //   lerp(1, ao, w) either way; that is lampAo, already in clusteredLamp.color.
      // - Burley (%1093, %1099): fd90 = r (0.5 + 2 LoH^2) - 1 on (1 - N.L)^5 and (1 - N.V)^5.
      // - F.a (%1067, L1856): the lamp Fresnel's fourth lane, its F0 the luminance
      //   (0.3086, 0.6094, 0.082) of the specular's F0 (%307): f0a + (max(1 - r, f0a) - f0a)(1 - LoH)^5.
      // The listing's Fresnel takes LoH at the area light's representative point and Burley at the
      // light's centre; onyx has no representative point (INFERRED gap: Area Light Radius/Length), so
      // both use the centre. Specular is the game's own lobe: three's GGX (RE_Direct) has the 4 in
      // its visibility term the game's lacks, a quarter of the game's highlight. F0 takes the pass's
      // remap (gameF0). uLampDiffuseGame (window.__it3dLampDiffuseGame, lightTerms3d) 0 draws the old
      // bare Lambert for a comparison on a paused frame.
      float lampNoL = saturate(dot(geometryNormal, clusteredLamp.direction));
      float lampNoV = saturate(dot(geometryNormal, geometryViewDir));
      float lampLoH = saturate(dot(clusteredLamp.direction, normalize(clusteredLamp.direction + geometryViewDir)));
      float lampFd90 = lampRoughness * (0.5 + 2.0 * lampLoH * lampLoH) - 1.0;
      float lampBurley = (1.0 + lampFd90 * pow(1.0 - lampNoL, 5.0)) * (1.0 + lampFd90 * pow(1.0 - lampNoV, 5.0));
      float lampF0a = dot(lampF0, vec3(0.3086, 0.6094, 0.082));
      float lampFa = lampF0a + (max(1.0 - lampRoughness, lampF0a) - lampF0a) * pow(1.0 - lampLoH, GAME_FRESNEL_POWER);
      float lampDiffuseGame = mix(1.0, (1.0 - lampRoughness / 3.0) * lampBurley * (1.0 - lampFa), uLampDiffuseGame);
      reflectedLight.directDiffuse += lampDiffuseScalar * lampNoL * lampDiffuseGame * clusteredLamp.color * lampLambert;
      reflectedLight.directSpecular += lampSpecularScalar * clusteredLamp.color * lampSpecularGame(clusteredLamp.direction, geometryNormal, geometryViewDir, lampRoughness, lampF0);
${LAMP_FOLIAGE}
    }
  }
}
#endif`
