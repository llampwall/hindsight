// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * gameBloom3d.ts — THE LEVEL'S OWN BLOOM, drawn from its camera settings in the shape the game's
 * post-process shaders give it: every map's comes from its dwsg Dynamic Camera FX block (a Forge
 * map's canvas dwsg; `levelupSky.cameraFx.bloom`, himap camerafx_dwsg.go, `dwsgBloomOf`), the block
 * the game copies over the swapped-in cfxs and blends. An older export without it falls back to the
 * `cfxs` bloom blocks (himap camera_fx.go, `scenes[0].extras.levelupCameraFX.bloom`, a "use default"
 * block resolved against the globals' `cfxs` 0000005d). `levelBloomOf` picks. PORTED from infinite-library 250aee0 (`internal/viewer/web/bloom.js`,
 * docs/SOLVED.md "Bloom", where the DXC listing lines are cited).
 *
 * The game's chain, in the order bloom_pass (exe 0x140692610) runs it (infinite-library 3837f04,
 * SOLVED.md "Bloom", every step traced in the disassembly):
 *   1. Firefly downsample (cfff1fba, rasg explicit shader 0x18), ONCE, first: the exposed HDR frame
 *      through a 3x3 filter weighted 1 / (luma + 10) into the bloom source, eSurface_bloomHDR
 *      (manager slot +0x110), 640 x 360.
 *   2. Blur (shdv 8e0ad8fc) of that source, H then V.
 *   3. Extraction (shbc 31771cf3), +0x110 -> +0x218: from the exposed HDR color c, m = max(r, g, b);
 *      k = highlight * (m - threshold) / m when m > threshold, else 0; out = (k + ambient) * c. It
 *      writes the large layer itself, eSurface_bloomLarge, 320 x 180: there is no separate
 *      extraction target.
 *   4. The large layer blurred; the 16-tap box downsample (7c126439, rasg explicit shader 0x2e) to
 *      eSurface_bloomMedium (+0x4d8), 80 x 45, blurred; the same box to eSurface_bloomSmall (+0x588),
 *      20 x 11, blurred (bloom_pass 0x140692ccf..0x140692f2c).
 *   5. Combine (shbc 49cc8f57): (large * L0 + medium * L1 + small * L2) * tint x intensity, plus its
 *      fourth source, the crepuscular rays surface (`godRays3d`, drawn just before it), unweighted.
 *   6. Blur of the combined bloom, H then V.
 *   7. Composite (shbc 5dd5e792): added to the HDR frame before the tone map and the grade.
 * Every blur is a separable Gaussian of 9 bilinear taps (center weight 0.159676, pair weights
 * 0.263348, 0.122118, 0.030573, 0.004122 at 1.440, 3.364, 5.293, 7.231 texels) whose 8 off-center
 * taps are each clamped to ps_scale.x = 64.0 (rasg 0000005c +0xb8, the same on every map; the center
 * tap is not clamped): what keeps a few hundred-times-paper-white texels (the grenade sparks) from
 * spreading into round orbs.
 *
 * The target sizes are fixed pixels at every output size, CONFIRMED (`libtool exe surfaces`, the
 * descriptor table 0x1445aa880, and its allocator): the manager copies each record (0x140c72580)
 * and 0x140c72940 computes a size from the screen only when the record's flags set bit 0 (screen /
 * divisor, through 0x140c72ab8) or bit 16; otherwise the descriptor keeps the record's own size
 * pair (record +0x20 / +0x24, 0x140c72b98). The bloom records' flags are 0x840 (bloomHDR) and 0x42
 * (large, medium, small): neither bit, so 640 x 360, 320 x 180, 80 x 45 and 20 x 11 at 1080p, 1440p
 * and 4K alike (`BLOOM_SIZES`). Until 2026-12-24 they followed the frame here (half, then a quarter,
 * an eighth and a sixteenth: 480 x 270, 240 x 135, 120 x 67 at 1080p), each halved by one bilinear
 * tap, so the smallest layer was six times finer than the game's and a small bright source fell
 * between taps.
 * The box downsample (7c126439, `BOX_DOWN_FRAGMENT`, `BLOOM_BOX_TAPS`), CONFIRMED from its DXIL:
 * 16 bilinear taps at (+-1, +-3) x (+-1, +-3) ps_pixel_size, weight 1/16 each (plus 1e-8), every
 * coordinate clamped one pixel inside psViewportBounds (x to [.x + p, .y - p], y to [.z + p, .w - p]).
 * Each tap sits on a texel corner, so the 16 cover an 8 x 8 texel box around the target texel.
 * INFERRED: ps_pixel_size is the SOURCE surface's texel (CONFIRMED for the draw helper 0x140847c90;
 * the bloom's dispatch 0x140756cfc fills it from a descriptor at 0x1407577bb not traced to source or
 * target; the source reading is the one where the taps cover every texel); the viewport bounds the
 * whole surface (0..1).
 * INFERRED: the extraction reads its 640 x 360 source with one bilinear tap per 320 x 180 texel; the
 * blur's step the blurred target's own texel. OPEN: the combine's target size (kept at half the
 * frame here; bloom_pass 0x140692fbc's surfaces not read).
 * Exposure: three applies it in the output pass, after this one, so the chain runs on the frame
 * times the renderer's exposure (the game's exposed HDR) and the composite divides the bloom by it
 * again; the 64 ceiling is in those exposed units. On the level-grade path the game exposure pass
 * runs before this one (`frameExposed`): the frame is already exposed, so the chain takes it as it
 * is and the composite adds the bloom as it is (until 2026-11-29 it exposed the frame a second time:
 * the threshold fell at frame x E^2, x 64 on Streets, and the glow covered the whole frame).
 *
 * NOT CALIBRATED HERE: the view's light is its own (`lighting.ts`: a normalized sun, baked light
 * tuned on Recharge), not the game's exposed radiance, so the game's threshold falls where it falls
 * on the view's scale. It is the drawer's "Level bloom", on by default since 2026-11-23 (a shield
 * break's flash stays on the body under its threshold, where the view's glow, `bloom3d`, washed the
 * whole frame); a map without its own bloom takes the global default (`DEFAULT_GAME_BLOOM`).
 */
import * as THREE from 'three'
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js'

import { LIGHT_SHAFT_HEIGHT, LIGHT_SHAFT_WIDTH, SHAFT_CUTOFF_FRAGMENT, SHAFT_MARCH_FRAGMENT, lightShaftFrame, type LightShaftFrame, type LightShaftSettings } from './godRays3d'

declare global {
  interface Window {
    /** Debug A/B: `true` exposes a pre-exposed frame a second time in the bloom (the pre-2026-11-29 chain). */
    __it3dBloomDoubleExposure?: boolean
    /** Debug A/B: the weight of the crepuscular rays (godRays3d) in the combine, 1 (the game's) when unset, 0 hides them. */
    __it3dBloomShafts?: number
    /** Read-only: the last frame's cbLightShaftBuffer (null: the pass was skipped). */
    __it3dLightShafts?: LightShaftFrame | null
  }
}

/** The bloom of a level (`levelupCameraFX.bloom`): the extraction curve, the layer weights (large, medium, small), the tint. */
export interface GameBloomSettings {
  highlight: number
  threshold: number
  ambient: number
  intensity: number
  layers: [number, number, number]
  tint: [number, number, number]
}

/** The blurred layers the combine weighs (large, medium, small). */
const BLOOM_LAYERS = 3

/**
 * The bloom of the game's global camera settings, `cfxs 0000005d` (the `cfxs` `matg 000024a6`
 * names, module globals-rtx-new): highlight 0.1, threshold 1, ambient 0, intensity 1, layers
 * 0.3 / 0.5 / 0.7, white tint. CONFIRMED values (infinite-library docs/research/look-values.md,
 * from the field dump). A map whose mesh carries no bloom block takes it: a Forge canvas that
 * names no `cfxs` (fo09_academy: Vacancy, Fortress, infinite-library docs/research/forge-exposure.md)
 * and a mesh exported before the block was. INFERRED: that the game falls back to this `cfxs` when
 * the level names none (the same reading as camera_fx.go's "use default").
 * Until 2026-11-30 such a map kept the view's glow (`bloom3d`), whose threshold sits before
 * exposure: under Vacancy's sun of 19 every sunlit surface passed it and the frame went milky.
 */
export const DEFAULT_GAME_BLOOM: GameBloomSettings = { highlight: 0.1, threshold: 1, ambient: 0, intensity: 1, layers: [0.3, 0.5, 0.7], tint: [1, 1, 1] }

/**
 * dwsgBloomOf reads a native map's bloom from its dwsg Dynamic Camera FX block
 * (`levelupSky.cameraFx.bloom`, himap camerafx_dwsg.go) as the game resolves it: the copier
 * 0x14092d044 moves the dwsg Bloom struct over the swapped-in cfxs, multiplying the highlight by the
 * Highlight Offset, and the bloom blender in 0x140596ca8 reads that copy; a block whose flags set bit
 * 0 ("use default") is taken from cfxs 0000005d's (`DEFAULT_GAME_BLOOM`, its stored value, no offset)
 * (infinite-library docs/research/livefire-look-audit.md "Sun glare and bloom" item 1, CONFIRMED).
 * Live Fire: highlight 0.1, threshold 1, ambient 0, intensity 0.2, layers 0.3 / 0.5 / 0.4, tint
 * (0.333, 0.568, 1). Null when the export carries no block (BuildFormat < 135) or a value is malformed.
 */
export function dwsgBloomOf(extras: unknown): GameBloomSettings | null {
  const b = (extras as { levelupSky?: { cameraFx?: { bloom?: Record<string, unknown> } } } | null)?.levelupSky?.cameraFx?.bloom
  if (!b || typeof b !== 'object') return null
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const triple = (a: unknown) => (Array.isArray(a) && a.length === 3 && a.every((v) => num(v) !== null) ? ([...a] as [number, number, number]) : null)
  const flags = Array.isArray(b.blockFlags) && b.blockFlags.length === 6 && b.blockFlags.every((v) => num(v) !== null) ? (b.blockFlags as number[]) : null
  const highlight = num(b.highlight)
  const offset = num(b.highlightOffset)
  const threshold = num(b.threshold)
  const ambient = num(b.ambient)
  const intensity = num(b.intensity)
  const layers = triple(b.layers)
  const tint = triple(b.tint)
  if (!flags || highlight === null || offset === null || threshold === null || ambient === null || intensity === null || !layers || !tint) return null
  const own = (i: number) => (flags[i] & 1) === 0
  const d = DEFAULT_GAME_BLOOM
  return {
    highlight: own(0) ? highlight * offset : d.highlight,
    threshold: own(1) ? threshold : d.threshold,
    ambient: own(2) ? ambient : d.ambient,
    intensity: own(3) ? intensity : d.intensity,
    layers: own(4) ? layers : [...d.layers],
    tint: own(5) ? tint : [...d.tint],
  }
}

/**
 * levelBloomOf: the bloom a map draws, native or Forge: its dwsg Camera FX bloom (`dwsgBloomOf`; a
 * Forge map's comes from its canvas dwsg). The sred "Enable DWS" bit is set on all 31 installed maps
 * and canvases, so the per-view override always copies the dwsg Camera FX whole (0x14092d044) and
 * the blender reads that copy (Library SOLVED.md "the dwsg Camera FX is the exposure and DWS grade on
 * every map", CONFIRMED); the LigS cfxs bloom is never read (Live Fire's layers (0, 0, 0): no native
 * map drew bloom before). INFERRED (Library): a Forge variant changes no bloom on top (no bloom field
 * in the Light & Atmosphere schema). An export without the dwsg block (native BuildFormat < 135,
 * Forge before "fbloom1") keeps the cfxs bloom (`gameBloomOf`).
 */
export function levelBloomOf(extras: unknown): GameBloomSettings | null {
  return dwsgBloomOf(extras) ?? gameBloomOf(extras)
}

/** gameBloomOf reads a map's cfxs bloom from its scene extras: the global default when it carries none, null when a value is not a number. */
export function gameBloomOf(extras: unknown): GameBloomSettings | null {
  const b = (extras as { levelupCameraFX?: { bloom?: Record<string, unknown> } } | null)?.levelupCameraFX?.bloom
  if (!b || typeof b !== 'object') return DEFAULT_GAME_BLOOM
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const triple = (a: unknown) => (Array.isArray(a) && a.length === 3 && a.every((v) => num(v) !== null) ? (a as [number, number, number]) : null)
  const highlight = num(b.highlight)
  const threshold = num(b.threshold)
  const ambient = num(b.ambient)
  const intensity = num(b.intensity)
  const layers = triple(b.layers)
  const tint = triple(b.tint)
  if (highlight === null || threshold === null || ambient === null || intensity === null || !layers || !tint) return null
  return { highlight, threshold, ambient, intensity, layers: [...layers], tint: [...tint] }
}

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

/**
 * The firefly downsample (cfff1fba, shdv 65a50d84): the frame times the exposure, read through the
 * game's 3x3 filter, each tap weighted 1 / (luma + 10) with luma 0.3086 / 0.6094 / 0.082, one frame
 * texel apart, into the 640 x 360 bloom source (at 1080p the 3 x 3 taps tile the frame exactly). Its place, first and once, is CONFIRMED (rasg
 * explicit shader 0x18, run at bloom_pass's entry, exe 0x1405593bc; infinite-library 3837f04). A NaN
 * or infinite pixel gives no bloom (the game writes it magenta, a debug marker). localStorage
 * `it3d.bloomFirefly` = '0' reads the frame through one tap instead (a debug switch, read when the
 * pass is built).
 */
export const FIREFLY_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
uniform sampler2D tNoBloom;
uniform float uNoBloom;
uniform float uExposure;
uniform vec2 uTexel;
varying vec2 vUv;
vec3 tap(vec2 uv) {
  vec3 c = texture2D(tSource, uv).rgb;
  if (uNoBloom > 0.0) c = max(c - texture2D(tNoBloom, uv).rgb * uNoBloom, vec3(0.0));
  c *= uExposure;
  return (any(isnan(c)) || any(isinf(c))) ? vec3(0.0) : c;
}
void main() {
#ifdef FIREFLY
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int i = -1; i <= 1; i++) {
    for (int j = -1; j <= 1; j++) {
      vec3 s = tap(vUv + vec2(float(i), float(j)) * uTexel);
      float w = 1.0 / (dot(s, vec3(0.3086, 0.6094, 0.082)) + 10.0);
      sum += s * w;
      wsum += w;
    }
  }
  gl_FragColor = vec4(sum / wsum, 1.0);
#else
  gl_FragColor = vec4(tap(vUv), 1.0);
#endif
}`

/** The extraction (31771cf3), on the blurred bloom source (already exposed). */
export const EXTRACT_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
uniform vec3 uCurve;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSource, vUv).rgb;
  float m = max(max(c.r, c.g), c.b);
  float k = m > uCurve.z ? uCurve.x * (m - uCurve.z) / m : 0.0;
  gl_FragColor = vec4((k + uCurve.y) * c, 1.0);
}`

/** The blur's per-tap ceiling, ps_scale.x: rasg 0000005c +0xb8 = 64.0, passed to every blur dispatch (exe 0x140683224 to 0x140757860). */
export const BLOOM_BLUR_TAP_CEILING = 64

/**
 * One bilinear tap at the target texel's center. The bloom chain itself no longer uses it (its
 * layers are the game's box downsample, `BOX_DOWN_FRAGMENT`); the crepuscular rays' step into
 * 320 x 180 keeps it (livefire-look-audit.md "The three draws", draw 2).
 */
export const DOWN_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(tSource, vUv).rgb, 1.0);
}`

/**
 * The game's bloom target sizes in pixels (eSurface_bloomHDR, bloomLarge, bloomMedium, bloomSmall;
 * `libtool exe surfaces`): fixed at every output size (see the header). `source` is the firefly
 * downsample's target, blurred, which the extraction reads; the extraction writes `layers[0]`.
 */
export const BLOOM_SIZES = {
  source: [640, 360],
  layers: [[320, 180], [80, 45], [20, 11]],
} as const satisfies { source: readonly [number, number]; layers: readonly (readonly [number, number])[] }

/**
 * bloomSizes: the bloom targets for an output of `width` x `height`. The game's do not depend on
 * it (flags 0x840 / 0x42: no screen divisor, allocator 0x140c72940), so neither do these; the
 * arguments are kept so a caller states the frame it asked for.
 */
export function bloomSizes(_width: number, _height: number): { source: [number, number]; layers: [number, number][] } {
  return { source: [BLOOM_SIZES.source[0], BLOOM_SIZES.source[1]], layers: BLOOM_SIZES.layers.map(([w, h]) => [w, h] as [number, number]) }
}

/**
 * The box downsample's taps (7c126439, shdv e3dff301): per axis at -3, -1, +1, +3 times
 * ps_pixel_size (the source texel), 4 x 4 bilinear taps, weight 1/16 each. CONFIRMED from the DXIL
 * listing (lines 133-160 offsets and clamps, 169-432 the 16 samples, 433-436 the x 0.0625).
 */
export const BLOOM_BOX_TAPS: readonly { x: number; y: number; weight: number }[] = [-3, -1, 1, 3].flatMap((y) => [-3, -1, 1, 3].map((x) => ({ x, y, weight: 1 / 16 })))

/**
 * The box downsample (7c126439): `BLOOM_BOX_TAPS`, each coordinate clamped one source pixel inside
 * the viewport bounds (min(uv + k p, 1 - p) and max(uv - k p, p) with psViewportBounds the whole
 * surface), the sum plus 1e-8 (the listing adds it to the first tap) times 1/16. uPixel is the
 * source texel.
 */
export const BOX_DOWN_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uPixel;
varying vec2 vUv;
void main() {
  vec2 lo = uPixel;
  vec2 hi = vec2(1.0) - uPixel;
  float xs[4];
  float ys[4];
  xs[0] = max(vUv.x - 3.0 * uPixel.x, lo.x);
  xs[1] = max(vUv.x - uPixel.x, lo.x);
  xs[2] = min(vUv.x + uPixel.x, hi.x);
  xs[3] = min(vUv.x + 3.0 * uPixel.x, hi.x);
  ys[0] = max(vUv.y - 3.0 * uPixel.y, lo.y);
  ys[1] = max(vUv.y - uPixel.y, lo.y);
  ys[2] = min(vUv.y + uPixel.y, hi.y);
  ys[3] = min(vUv.y + 3.0 * uPixel.y, hi.y);
  vec3 sum = vec3(1e-8);
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      sum += texture2D(tSource, vec2(xs[i], ys[j])).rgb;
    }
  }
  gl_FragColor = vec4(sum * 0.0625, 1.0);
}`

/**
 * One axis of the Gaussian (8e0ad8fc), uStep the texel along that axis; each off-center tap clamped
 * to uCeiling (min(ps_scale.x, tap), a0761d92 / 4d2354ab), the center tap not.
 */
export const BLUR_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uStep;
uniform float uCeiling;
varying vec2 vUv;
const float W0 = 0.159675941;
const float W1 = 0.263348013;
const float W2 = 0.122118495;
const float W3 = 0.0305731595;
const float W4 = 0.00412237272;
const float O1 = 1.4402864;
const float O2 = 3.36354756;
const float O3 = 5.2931776;
const float O4 = 7.23147535;
vec3 pair(float o) {
  vec3 cap = vec3(uCeiling);
  return min(texture2D(tSource, vUv + uStep * o).rgb, cap) + min(texture2D(tSource, vUv - uStep * o).rgb, cap);
}
void main() {
  vec3 s = texture2D(tSource, vUv).rgb * W0 + pair(O1) * W1 + pair(O2) * W2 + pair(O3) * W3 + pair(O4) * W4;
  gl_FragColor = vec4(s, 1.0);
}`

/**
 * The combine (49cc8f57): the layers weighed and tinted, plus S3, the crepuscular rays surface
 * (`godRays3d`), unweighted and after the tint (lines 178-206, `0x140692845..0x1406928f8`). uShafts
 * is 1 while the rays are drawn (0 when skipped; `window.__it3dBloomShafts` overrides it for an A/B).
 */
export const COMBINE_FRAGMENT = /* glsl */ `
uniform sampler2D tLarge;
uniform sampler2D tMedium;
uniform sampler2D tSmall;
uniform sampler2D tShafts;
uniform vec3 uLayers;
uniform vec3 uTint;
uniform float uShafts;
varying vec2 vUv;
void main() {
  vec3 b = uLayers.x * texture2D(tLarge, vUv).rgb + uLayers.y * texture2D(tMedium, vUv).rgb + uLayers.z * texture2D(tSmall, vUv).rgb;
  vec3 s = uShafts > 0.0 ? uShafts * texture2D(tShafts, vUv).rgb : vec3(0.0);
  gl_FragColor = vec4(b * uTint + s, 1.0);
}`

/** The composite (06b11fe7): the blurred bloom brought back to the unexposed frame and added. */
export const COMPOSITE_FRAGMENT = /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform float uInvExposure;
varying vec2 vUv;
void main() {
  vec4 scene = texture2D(tScene, vUv);
  gl_FragColor = vec4(scene.rgb + texture2D(tBloom, vUv).rgb * uInvExposure, scene.a);
}`

function target(): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false })
}

function material(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader, depthTest: false, depthWrite: false, blending: THREE.NoBlending })
}

/** fireflyDefine turns on the FIREFLY filter (see FIREFLY_FRAGMENT) unless its switch is '0'. */
function fireflyDefine(m: THREE.ShaderMaterial): THREE.ShaderMaterial {
  let on = true
  try {
    on = typeof window === 'undefined' || window.localStorage.getItem('it3d.bloomFirefly') !== '0'
  } catch {
    on = true
  }
  if (on) m.defines = { ...m.defines, FIREFLY: '' }
  return m
}

/**
 * bloomExposure: the factor the chain applies to its input (the composite divides by it): the
 * renderer's exposure, or 1 when the frame reaching the bloom is already exposed.
 */
export function bloomExposure(rendererExposure: number, frameExposed: boolean): number {
  if (frameExposed) return 1
  return rendererExposure > 0 ? rendererExposure : 1
}

let warmTemplate: GameBloomPass | null = null

/**
 * gameBloomWarmMaterials: the materials of one GameBloomPass kept for the session, for the warm-up
 * to compile. The real pass is made only when the level's look is applied, at the countdown, after
 * the warm-up: its six programs then linked inside its first draws (Vacancy 2026-11-30, 0.04 to
 * 3.7 s of the countdown). three shares a program between materials of the same shader, so the
 * real pass finds them built; the template is never disposed, or its programs would go with it.
 */
export function gameBloomWarmMaterials(): THREE.Material[] {
  warmTemplate ??= new GameBloomPass({ highlight: 1, threshold: 1, ambient: 0, intensity: 1, layers: [1, 1, 1], tint: [1, 1, 1] })
  return warmTemplate.materials()
}

/** GameBloomPass — the chain above as an EffectComposer pass, at the level's settings (`setSettings`). */
export class GameBloomPass extends Pass {
  /** The frame reaching this pass is already exposed (the level-grade path's game exposure pass ran first). */
  frameExposed = false
  /** The bloom source (the firefly downsample, then blurred), eSurface_bloomHDR, 640 x 360. */
  private readonly source = target()
  private readonly sourceTemp = target()
  /** bloomLarge (the extraction's target), bloomMedium, bloomSmall: `BLOOM_SIZES.layers`. */
  private readonly layers = Array.from({ length: BLOOM_LAYERS }, target)
  private readonly temps = Array.from({ length: BLOOM_LAYERS }, target)
  /** The combined bloom, then blurred, at half the frame. */
  private readonly bloom = target()
  private readonly bloomTemp = target()
  private readonly fireflyMat = fireflyDefine(material(FIREFLY_FRAGMENT, { tSource: { value: null }, tNoBloom: { value: null }, uNoBloom: { value: 0 }, uExposure: { value: 1 }, uTexel: { value: new THREE.Vector2() } }))
  /**
   * What the bloom leaves out, set each frame by the page: the no-bloom sparks drawn alone (the
   * scene pass's `noBloom`, unexposed) and the factor the frame took before this pass (the game
   * exposure pass, 1 without it). Null: nothing left out.
   */
  noBloom: { texture: THREE.Texture; scale: number } | null = null
  private readonly extractMat = material(EXTRACT_FRAGMENT, { tSource: { value: null }, uCurve: { value: new THREE.Vector3() } })
  private readonly downMat = material(DOWN_FRAGMENT, { tSource: { value: null } })
  private readonly boxMat = material(BOX_DOWN_FRAGMENT, { tSource: { value: null }, uPixel: { value: new THREE.Vector2() } })
  private readonly blurMat = material(BLUR_FRAGMENT, { tSource: { value: null }, uStep: { value: new THREE.Vector2() }, uCeiling: { value: BLOOM_BLUR_TAP_CEILING } })
  private readonly combineMat: THREE.ShaderMaterial
  private readonly compositeMat = material(COMPOSITE_FRAGMENT, { tScene: { value: null }, tBloom: { value: this.bloom.texture }, uInvExposure: { value: 1 } })
  private readonly quad = new FullScreenQuad()
  settings: GameBloomSettings | null = null
  /**
   * The crepuscular rays (`godRays3d`): the level's fogg block (null: none drawn) and, set by the
   * page, the view they need each frame (the camera, the direction toward the level's sun, the
   * scene's depth). Drawn here, before the combine that takes them as S3, so the drawer's Level
   * bloom setting turns them on and off with the bloom.
   */
  lightShafts: LightShaftSettings | null = null
  shaftView: { camera: THREE.PerspectiveCamera; towardSun: () => THREE.Vector3 | null; depth: () => THREE.Texture | null } | null = null
  /** Draw 1's target (eSurface_auxVolumetricLightShaftsDepthCutoff), at the frame's size. */
  private readonly shaftCut = target()
  /** eSurface_auxVolumetricLightShaftsTemp and eSurface_auxVolumetricLightShafts, 320 x 180. */
  private readonly shaftSmall = target()
  private readonly shafts = target()
  private readonly shaftCutMat = material(SHAFT_CUTOFF_FRAGMENT, { tSource: { value: null }, tDepth: { value: null }, tNoBloom: { value: null }, uNoBloom: { value: 0 }, uExposure: { value: 1 }, uNearPlaneDepth: { value: 1 }, uSaturation: { value: 1 } })
  private readonly shaftMarchMat = material(SHAFT_MARCH_FRAGMENT, GameBloomPass.marchUniforms())
  private readonly shaftMarchRedMat = Object.assign(material(SHAFT_MARCH_FRAGMENT, GameBloomPass.marchUniforms()), { defines: { RED_ONLY: '' } })

  private static marchUniforms(): Record<string, THREE.IUniform> {
    return {
      tSource: { value: null }, uScreenPos: { value: new THREE.Vector2() }, uColor: { value: new THREE.Vector3() }, uMaxDistance: { value: 0 },
      uSampleDensity: { value: 1 }, uRange: { value: 1 }, uDecay: { value: 0 }, uSize: { value: new THREE.Vector2(LIGHT_SHAFT_WIDTH, LIGHT_SHAFT_HEIGHT) },
    }
  }

  constructor(settings: GameBloomSettings) {
    super()
    this.needsSwap = true
    this.combineMat = material(COMBINE_FRAGMENT, {
      // The game's "large" layer is the least downsampled one (eSurface_bloomLarge, 320 x 180), weighed
      // by the first layer value; the smallest (bloomSmall, 20 x 11) takes the third (combine 49cc8f57
      // lines 182-206, its call 0x14069286f; infinite-library livefire-look-audit.md "The bloom layer
      // order", CONFIRMED). Until 2026-12-05 these were swapped: the 0.3 fell on the smallest texture.
      tLarge: { value: this.layers[0].texture }, tMedium: { value: this.layers[1].texture }, tSmall: { value: this.layers[2].texture },
      uLayers: { value: new THREE.Vector3() }, uTint: { value: new THREE.Vector3() },
      tShafts: { value: this.shafts.texture }, uShafts: { value: 0 },
    })
    this.shaftSmall.setSize(LIGHT_SHAFT_WIDTH, LIGHT_SHAFT_HEIGHT)
    this.shafts.setSize(LIGHT_SHAFT_WIDTH, LIGHT_SHAFT_HEIGHT)
    this.setSettings(settings)
  }

  /** Its programs (the warm-up compiles them: `gameBloomWarmMaterials`). */
  materials(): THREE.Material[] {
    return [this.fireflyMat, this.extractMat, this.downMat, this.boxMat, this.blurMat, this.combineMat, this.compositeMat, this.shaftCutMat, this.shaftMarchMat, this.shaftMarchRedMat]
  }

  /** setSettings takes a level's bloom (`gameBloomOf`). */
  setSettings(s: GameBloomSettings): void {
    this.settings = s
    ;(this.extractMat.uniforms.uCurve.value as THREE.Vector3).set(s.highlight, s.ambient, s.threshold)
    ;(this.combineMat.uniforms.uLayers.value as THREE.Vector3).set(s.layers[0], s.layers[1], s.layers[2])
    ;(this.combineMat.uniforms.uTint.value as THREE.Vector3).set(s.tint[0], s.tint[1], s.tint[2]).multiplyScalar(s.intensity)
  }

  override setSize(width: number, height: number): void {
    // The combined bloom stays at half the frame (its game target is OPEN, see the header).
    const w = Math.max(1, Math.floor(width / 2))
    const h = Math.max(1, Math.floor(height / 2))
    for (const t of [this.bloom, this.bloomTemp]) t.setSize(w, h)
    const sizes = bloomSizes(width, height)
    for (const t of [this.source, this.sourceTemp]) t.setSize(sizes.source[0], sizes.source[1])
    this.shaftCut.setSize(Math.max(1, width), Math.max(1, height))
    for (let i = 0; i < BLOOM_LAYERS; i++) {
      const [lw, lh] = sizes.layers[i]
      this.layers[i].setSize(lw, lh)
      this.temps[i].setSize(lw, lh)
    }
  }

  private draw(renderer: THREE.WebGLRenderer, m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void {
    this.quad.material = m
    renderer.setRenderTarget(to)
    this.quad.render(renderer)
  }

  /** blur runs the capped Gaussian on `t` in place, H into `temp` then V back (8e0ad8fc). */
  private blur(renderer: THREE.WebGLRenderer, t: THREE.WebGLRenderTarget, temp: THREE.WebGLRenderTarget): void {
    const step = this.blurMat.uniforms.uStep.value as THREE.Vector2
    this.blurMat.uniforms.tSource.value = t.texture
    step.set(1 / t.width, 0)
    this.draw(renderer, this.blurMat, temp)
    this.blurMat.uniforms.tSource.value = temp.texture
    step.set(0, 1 / t.height)
    this.draw(renderer, this.blurMat, t)
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    // `window.__it3dBloomDoubleExposure = true`: the old double exposure, for a same-frame A/B.
    const twice = typeof window !== 'undefined' && window.__it3dBloomDoubleExposure === true
    const exposure = bloomExposure(renderer.toneMappingExposure, this.frameExposed && !twice)
    // 1-2. The firefly downsample of the exposed frame, then its blur.
    this.fireflyMat.uniforms.tSource.value = readBuffer.texture
    this.fireflyMat.uniforms.uExposure.value = exposure
    this.fireflyMat.uniforms.tNoBloom.value = this.noBloom?.texture ?? null
    this.fireflyMat.uniforms.uNoBloom.value = this.noBloom ? this.noBloom.scale : 0
    ;(this.fireflyMat.uniforms.uTexel.value as THREE.Vector2).set(1 / readBuffer.width, 1 / readBuffer.height)
    this.draw(renderer, this.fireflyMat, this.source)
    this.blur(renderer, this.source, this.sourceTemp)
    // 3. The extraction, 640 x 360 into the large layer (320 x 180).
    this.extractMat.uniforms.tSource.value = this.source.texture
    this.draw(renderer, this.extractMat, this.layers[0])
    // 4. The large layer blurred; each smaller one the box downsample (7c126439) of the blurred
    // previous one, then blurred.
    this.blur(renderer, this.layers[0], this.temps[0])
    for (let i = 1; i < BLOOM_LAYERS; i++) {
      const from = this.layers[i - 1]
      this.boxMat.uniforms.tSource.value = from.texture
      ;(this.boxMat.uniforms.uPixel.value as THREE.Vector2).set(1 / from.width, 1 / from.height)
      this.draw(renderer, this.boxMat, this.layers[i])
      this.blur(renderer, this.layers[i], this.temps[i])
    }
    // 4b. The crepuscular rays (godRays3d), S3 of the combine.
    this.combineMat.uniforms.uShafts.value = this.drawShafts(renderer, readBuffer, exposure)
    // 5-6. The combine, then its blur.
    this.draw(renderer, this.combineMat, this.bloom)
    this.blur(renderer, this.bloom, this.bloomTemp)
    // 7. The composite.
    this.compositeMat.uniforms.tScene.value = readBuffer.texture
    this.compositeMat.uniforms.uInvExposure.value = 1 / exposure
    this.draw(renderer, this.compositeMat, this.renderToScreen ? null : writeBuffer)
  }

  /**
   * drawShafts runs the three crepuscular draws into `shafts` and renders the combine's S3 weight:
   * 0 when the pass is skipped (no level block, gate off, sun behind the camera, no depth).
   */
  private drawShafts(renderer: THREE.WebGLRenderer, readBuffer: THREE.WebGLRenderTarget, exposure: number): number {
    const view = this.shaftView
    const towardSun = view?.towardSun() ?? null
    const depth = view?.depth() ?? null
    const frame = view && towardSun && depth ? lightShaftFrame(this.lightShafts, view.camera, towardSun) : null
    if (typeof window !== 'undefined') window.__it3dLightShafts = frame
    const s = this.lightShafts
    if (!frame || !s) return 0
    // 1. Far pixels, saturated, at full resolution.
    const cut = this.shaftCutMat.uniforms
    cut.tSource.value = readBuffer.texture
    cut.tDepth.value = depth
    // The no-bloom sparks left out, as in the firefly tap (same texture, same scale).
    cut.tNoBloom.value = this.noBloom?.texture ?? null
    cut.uNoBloom.value = this.noBloom ? this.noBloom.scale : 0
    cut.uExposure.value = exposure
    cut.uNearPlaneDepth.value = frame.nearPlaneDepth
    cut.uSaturation.value = s.saturation
    this.draw(renderer, this.shaftCutMat, this.shaftCut)
    // 2. One bilinear tap per texel into 320 x 180.
    this.downMat.uniforms.tSource.value = this.shaftCut.texture
    this.draw(renderer, this.downMat, this.shaftSmall)
    // 3. The march toward the sun (the red-channel program when the saturation is 0).
    const march = Math.abs(s.saturation) >= 0.0001 ? this.shaftMarchMat : this.shaftMarchRedMat
    const u = march.uniforms
    u.tSource.value = this.shaftSmall.texture
    ;(u.uScreenPos.value as THREE.Vector2).set(frame.screen[0], frame.screen[1])
    ;(u.uColor.value as THREE.Vector3).set(frame.color[0], frame.color[1], frame.color[2])
    u.uMaxDistance.value = s.maxScreenDistance
    u.uSampleDensity.value = s.sampleDensity
    u.uRange.value = frame.range
    u.uDecay.value = s.decay
    this.draw(renderer, march, this.shafts)
    const w = typeof window !== 'undefined' ? window.__it3dBloomShafts : undefined
    return typeof w === 'number' && Number.isFinite(w) ? w : 1
  }

  override dispose(): void {
    for (const t of [this.source, this.sourceTemp, this.bloom, this.bloomTemp, this.shaftCut, this.shaftSmall, this.shafts, ...this.layers, ...this.temps]) t.dispose()
    for (const m of this.materials()) m.dispose()
    this.quad.dispose()
  }
}
