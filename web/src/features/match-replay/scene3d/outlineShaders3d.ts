// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * outlineShaders3d.ts — THE TEAM OUTLINE'S SHADERS (`outline3d`).
 *
 * The outline is X-ray: it sees through the map, as in the game's theater. Neither shader reads
 * the scene's depth; a player hidden behind a wall is still traced.
 *
 * The mask is a full-resolution target with one sample a pixel, read texel by texel
 * (`texelFetch`): a covered pixel carries (ally, enemy, highlighted, player depth), an empty one zeros, as
 * the game's outline stencil holds an object index per pixel.
 *
 * The line is the game's outline resolve (`shbc b928f0b9`, Library SOLVED.md "The outline/highlight
 * engine subsystem") on the spectator outline style (`ostd 32f668d4`, `outline3d` SPECTATOR_OUTLINE).
 * The resolve reads, per pixel, a whole-pixel vector to its nearest seed (signed 4-bit fields) and
 * its distance; s = that distance - 1 outside the silhouette, the distance itself inside; drawn
 * while s <= w, the weight w in pixels thinned by the player's depth, with alpha opacity
 * (1 - s / w), times w when w < 1, times the distance fade; the color is added as
 * color a + scene (1 - a (1 - additiveness)). Here the seeds are the covered pixels (outside: the
 * nearest covered pixel is on the silhouette's edge) and the edge pixels (inside: a covered pixel
 * with an uncovered neighbour, s = 0; INFERRED, the seed pass was not read). At weight 1 the
 * pixels touching the silhouette are drawn (s = 0), its diagonal ones at s = 0.41 more faintly.
 */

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

/** The player in the mask: their side, whether the host highlights them, and their depth; the mask keeps them even hidden. */
export const SUBJECT_FRAGMENT = /* glsl */ `
uniform vec3 uSide;
varying float vDepth;
void main() {
  gl_FragColor = vec4(uSide, vDepth);
}`

/**
 * The line, at full resolution, over the image (a wall in front does not stop it). Outside the
 * silhouette: the nearest covered pixel within the reach (whole-pixel offsets, the widest line
 * plus one) is the seed; its distance less one is s, its side and depth the line's. Inside: an
 * edge pixel (a covered pixel with an uncovered neighbour) takes the inline weight at s = 0.
 *
 * Uniforms: `uWeight` (outline, inline) in pixels, already scaled by the target's height / 1080
 * and capped at 6 (the kernel's `min(weight x ocWeightResolutionScale, 6)`); `uThin` and `uFade`
 * (start, end, end value) in world units of the player's depth; `uBlend` (opacity, additiveness).
 */
export const LINE_FRAGMENT = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tMask;
uniform vec2 uWeight;
// The host's highlight: the weight scale of a highlighted player (1 when none is drawn) and the mix toward white.
uniform vec2 uHighlight;
uniform vec3 uThin;
uniform vec3 uFade;
uniform vec2 uBlend;
uniform vec3 uAlly;
uniform vec3 uEnemy;
varying vec2 vUv;
vec3 inkOf(vec4 q) {
  vec3 ink = q.r >= q.g ? uAlly : uEnemy;
  return q.b > 0.5 ? mix(ink, vec3(1.0), uHighlight.y) : ink;
}
// The weight scale of a pixel's player: highlighted ones draw a thicker line.
float scaleOf(vec4 q) {
  return q.b > 0.5 ? uHighlight.x : 1.0;
}
bool covered(vec4 q) {
  return q.r + q.g >= 0.5;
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
// The kernel's composite: color a + scene (1 - a (1 - additiveness)).
vec3 addLine(vec3 base, vec3 ink, float a) {
  return min(ink * a + base * clamp(1.0 - a * (1.0 - uBlend.y), 0.0, 1.0), vec3(1.0));
}
void main() {
  vec4 base = texture2D(tDiffuse, vUv);
  gl_FragColor = base;
  ivec2 size = textureSize(tMask, 0);
  ivec2 p = ivec2(vUv * vec2(size));
  vec4 here = texelFetch(tMask, p, 0);
  if (covered(here)) {
    bool edge = false;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        ivec2 c = p + ivec2(x, y);
        if (c.x < 0 || c.y < 0 || c.x >= size.x || c.y >= size.y) continue;
        if (!covered(texelFetch(tMask, c, 0))) edge = true;
      }
    }
    if (!edge) return;
    float a = lineAlpha(0.0, uWeight.y * scaleOf(here) * ramp(here.a, uThin), ramp(here.a, uFade));
    if (a <= 0.0) return;
    gl_FragColor = vec4(addLine(base.rgb, inkOf(here), a), base.a);
    return;
  }
  // The reach: the widest line plus the first ring.
  int r = int(ceil(uWeight.x * uHighlight.x)) + 1;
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
  float a = lineAlpha(nearest - 1.0, min(uWeight.x * scaleOf(hit), 6.0) * ramp(hit.a, uThin), ramp(hit.a, uFade));
  if (a <= 0.0) return;
  gl_FragColor = vec4(addLine(base.rgb, inkOf(hit), a), base.a);
}`
