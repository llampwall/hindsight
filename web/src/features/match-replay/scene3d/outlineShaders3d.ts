// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * outlineShaders3d.ts — THE TEAM OUTLINE'S SHADERS (`outline3d`).
 *
 * The outline is X-ray: it sees through the map, as in the game's theater. Neither shader reads
 * the scene's depth; a player hidden behind a wall is still traced.
 *
 * The mask is a full-resolution target with one sample a pixel, read texel by texel
 * (`texelFetch`): a covered pixel carries (ally, enemy, 0, player depth), an empty one zeros, as
 * the game's outline stencil holds an object index per pixel.
 *
 * The line is the game's outline resolve (`shbc b928f0b9`, Library SOLVED.md "The outline/highlight
 * engine subsystem") on the observer outline style (`ostd 747b452e`, `outline3d` OBSERVER_OUTLINE).
 * The resolve reads, per pixel, a whole-pixel vector to its nearest seed (signed 4-bit fields) and
 * its distance; s = that distance - 1 outside the silhouette, the distance itself inside; drawn
 * while s <= w, the weight w in pixels thinned by the player's depth, with alpha opacity
 * (1 - s / w), times w when w < 1, times the distance fade; the color is added as
 * color a + scene (1 - a (1 - additiveness)). Here the seeds are the covered pixels (outside: the
 * nearest covered pixel is on the silhouette's edge) and the edge pixels (inside: a covered pixel
 * with an uncovered neighbour, s = 0; INFERRED, the seed pass was not read). At weight 1 the
 * pixels touching the silhouette are drawn (s = 0), its diagonal ones at s = 0.41 more faintly.
 *
 * Most of the screen is near no player, and there the search for a seed read its whole square (81
 * texels a pixel at 1080 lines) to find none. `TILE_FRAGMENT` notes first which blocks of
 * `MASK_TILE` pixels hold a covered one, and the line searches only where a block in its reach does.
 */

/** The side of a block of the mask's note (`TILE_FRAGMENT`), in pixels. */
export const MASK_TILE = 8

/** One texel a block of the mask: 1 where any of its pixels is covered (the line's own test). */
export const TILE_FRAGMENT = /* glsl */ `
uniform sampler2D tMask;
void main() {
  ivec2 size = textureSize(tMask, 0);
  ivec2 from = ivec2(gl_FragCoord.xy) * ${MASK_TILE};
  ivec2 to = min(from + ${MASK_TILE}, size);
  float any = 0.0;
  for (int y = from.y; y < to.y; y++) {
    for (int x = from.x; x < to.x; x++) {
      vec4 q = texelFetch(tMask, ivec2(x, y), 0);
      if (q.r + q.g >= 0.5) any = 1.0;
    }
  }
  gl_FragColor = vec4(any);
}`

export const QUAD_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

export const SUBJECT_VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
varying float vDepth;
void main() {
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vDepth = -mvPosition.z;
}`

/**
 * The player in the mask: their side, the fill's pattern factor P and their depth; the mask keeps
 * them even hidden. P is the fill kernel's (`shbc c6e4eae7`, `outlinePatterns3d`): the product over
 * the four osgd 023bc98e slots of 1 + fillInfluence x (sample.r - 1), each slot sampled at LOD 0 at
 * uv = (pixel + screenPos) x scale / size + scroll, the pixel in D3D's convention (y down, from the
 * top row) and `uScreenPos` the player's (-0.5 ndc.x width, 0.5 ndc.y height), so the patterns ride
 * the player's projected center. Written here, where the player's own uniforms are at hand; the
 * nearer player wins a pixel two share, as the mask's depth test decides it.
 */
export const SUBJECT_FRAGMENT = /* glsl */ `
uniform vec3 uSide;
uniform vec2 uScreenPos;
uniform float uMaskHeight;
uniform sampler2D uPattern0;
uniform sampler2D uPattern1;
uniform sampler2D uPattern2;
uniform sampler2D uPattern3;
uniform vec4 uPatScaleA;
uniform vec4 uPatScaleB;
uniform vec4 uPatOffsetA;
uniform vec4 uPatOffsetB;
uniform vec4 uPatInfluence;
varying float vDepth;
float pat(sampler2D t, vec2 q, vec2 scale, vec2 offset, float influence) {
  return 1.0 + influence * (textureLod(t, q * scale + offset, 0.0).r - 1.0);
}
void main() {
  vec2 q = vec2(gl_FragCoord.x, uMaskHeight - gl_FragCoord.y) + uScreenPos;
  float p = pat(uPattern0, q, uPatScaleA.xy, uPatOffsetA.xy, uPatInfluence.x)
    * pat(uPattern1, q, uPatScaleA.zw, uPatOffsetA.zw, uPatInfluence.y)
    * pat(uPattern2, q, uPatScaleB.xy, uPatOffsetB.xy, uPatInfluence.z)
    * pat(uPattern3, q, uPatScaleB.zw, uPatOffsetB.zw, uPatInfluence.w);
  gl_FragColor = vec4(uSide.xy, p, vDepth);
}`

/**
 * The line and the fill, at full resolution, over the image (a wall in front does not stop them).
 * Outside the silhouette: the nearest covered pixel within the reach (whole-pixel offsets, the
 * widest line plus one) is the seed; its distance less one is s, its side and depth the line's.
 * Inside: the fill (`shbc c6e4eae7`) on every covered pixel, then, on an edge pixel (a covered pixel
 * with an uncovered neighbour), the inline weight at s = 0 (the order of the two kernels INFERRED).
 *
 * Both composite as the game's kernels do, after tone mapping and grading in linear light where 1 is
 * paper white: the image here is in screen (sRGB-encoded) colors, so it is decoded, composited and
 * encoded again. Line: team color x the style's intensity (`uIntensity` x ally, y enemy) at alpha a.
 * Fill: team color x fill intensity (`uIntensity.z`) at A = opacity x distance fade (`uFillFade`) x P
 * (the mask's b, `SUBJECT_FRAGMENT`); the occlusion term is 1 (drawn un-occluded, `outline3d`).
 *
 * Uniforms: `uWeight` (outline, inline) in pixels, already scaled by the target's height / 1080
 * and capped at 6 (the kernel's `min(weight x ocWeightResolutionScale, 6)`); `uThin`, `uFade` and
 * `uFillFade` (start, end, end value) in world units of the player's depth; `uBlend` (opacity,
 * additiveness), the opacity the request's, which replaces the line's and the fill's alike; `uAlly`
 * and `uEnemy` the team colors, linear.
 */
export const LINE_FRAGMENT = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tMask;
uniform sampler2D tTiles;
uniform vec2 uWeight;
uniform vec3 uThin;
uniform vec3 uFade;
uniform vec3 uFillFade;
uniform vec2 uBlend;
uniform vec3 uIntensity;
uniform vec3 uAlly;
uniform vec3 uEnemy;
varying vec2 vUv;
vec3 inkOf(vec4 q) {
  return q.r >= q.g ? uAlly : uEnemy;
}
float intensityOf(vec4 q) {
  return q.r >= q.g ? uIntensity.x : uIntensity.y;
}
bool covered(vec4 q) {
  return q.r + q.g >= 0.5;
}
vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 toScreen(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
// The kernel's distance ramps: 1 at the start, the end value from the end on.
float ramp(float depth, vec3 r) {
  float k = r.y > r.x ? clamp((r.y - depth) / (r.y - r.x), 0.0, 1.0) : 1.0;
  return mix(r.z, 1.0, k);
}
// The kernel's alpha for a pixel s past the seeds under weight w and distance fade f.
float lineAlpha(float s, float w, float f) {
  if (w <= 1e-6 || s > w) return 0.0;
  float a = uBlend.x * (1.0 - max(s, 0.0) / w);
  if (w < 1.0) a *= w;
  return a * f;
}
// The kernels' composite, in linear light: color a + scene (1 - a (1 - additiveness)).
vec3 addLine(vec3 base, vec3 ink, float a) {
  return ink * a + base * clamp(1.0 - a * (1.0 - uBlend.y), 0.0, 1.0);
}
void main() {
  vec4 base = texture2D(tDiffuse, vUv);
  gl_FragColor = base;
  ivec2 size = textureSize(tMask, 0);
  ivec2 p = ivec2(vUv * vec2(size));
  vec4 here = texelFetch(tMask, p, 0);
  if (covered(here)) {
    vec3 lin = toLinear(base.rgb);
    float fill = uBlend.x * ramp(here.a, uFillFade) * here.b;
    lin = addLine(lin, inkOf(here) * uIntensity.z, fill);
    bool edge = false;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        ivec2 c = p + ivec2(x, y);
        if (c.x < 0 || c.y < 0 || c.x >= size.x || c.y >= size.y) continue;
        if (!covered(texelFetch(tMask, c, 0))) edge = true;
      }
    }
    if (edge) {
      float a = lineAlpha(0.0, uWeight.y * ramp(here.a, uThin), ramp(here.a, uFade));
      if (a > 0.0) lin = addLine(lin, inkOf(here) * intensityOf(here), a);
    }
    gl_FragColor = vec4(toScreen(lin), base.a);
    return;
  }
  // The reach: the widest line plus the first ring.
  int r = int(ceil(uWeight.x)) + 1;
  // No covered pixel in any block the reach touches: no line here.
  ivec2 lo = max(p - r, ivec2(0)) / ${MASK_TILE}, hi = min(p + r, size - 1) / ${MASK_TILE};
  float near = 0.0;
  for (int y = lo.y; y <= hi.y; y++) {
    for (int x = lo.x; x <= hi.x; x++) near = max(near, texelFetch(tTiles, ivec2(x, y), 0).r);
  }
  if (near < 0.5) return;
  float nearest = 1e9;
  vec4 hit = vec4(0.0);
  for (int y = -r; y <= r; y++) {
    for (int x = -r; x <= r; x++) {
      float d = length(vec2(float(x), float(y)));
      if (d >= nearest) continue;
      ivec2 c = p + ivec2(x, y);
      if (c.x < 0 || c.y < 0 || c.x >= size.x || c.y >= size.y) continue;
      vec4 q = texelFetch(tMask, c, 0);
      if (!covered(q)) continue;
      nearest = d;
      hit = q;
    }
  }
  if (nearest > 1e8) return;
  float a = lineAlpha(nearest - 1.0, uWeight.x * ramp(hit.a, uThin), ramp(hit.a, uFade));
  if (a <= 0.0) return;
  gl_FragColor = vec4(toScreen(addLine(toLinear(base.rgb), inkOf(hit) * intensityOf(hit), a)), base.a);
}`