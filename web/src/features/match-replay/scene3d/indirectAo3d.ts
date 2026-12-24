// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * indirectAo3d.ts — AMBIENT OCCLUSION ON THE INDIRECT LIGHT ALONE, as the game applies it: its
 * surface shader scales the indirect light (probe + sky term) by the occlusion, never the sun,
 * the lamps or the particles (Library forward-sun-probe.md). The screen-space occlusion (GTAO,
 * `postFx3d`) needs the frame's depth, which exists only once the surfaces are shaded; a depth
 * prepass would submit the whole scene twice on a view whose cost is draw submission. So the lit
 * materials read LAST frame's occlusion, reprojected: a pixel's world position through last
 * frame's view and projection gives where it was on screen, and the occlusion stored there is
 * taken where the depth stored with it agrees (a surface that was hidden, or a thing that moved,
 * gets none for that frame).
 *
 * Where it lives: the map's layered materials already use all 16 texture units of the GPU (ANGLE
 * D3D11 reports 16), so the occlusion cannot be one more texture. It rides in rows below the
 * baked-light atlas (`bakedLight`), which every grafted material, the haze and the marched light
 * already sample: the atlas becomes a render target holding the atlas's own texels (copied once)
 * and, below them, the occlusion and its view depth at half the screen's resolution, cut in strips
 * as wide as the atlas. The atlas's own rows never change, and every reader addresses them with
 * the same texel coordinates.
 */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

/** Half the screen's resolution: the occlusion is denoised over 6 px and smooth at that scale. */
export const AO_SCALE = 2
/** How far (share of the view depth) a stored depth may sit from the pixel's to count as the same surface. */
export const AO_DEPTH_TOLERANCE = 0.08

/** Where the occlusion sits below the atlas: its first row, its size, the strips it is cut in. */
export interface AoRegion {
  /** The first row below the atlas's own. */
  row: number
  /** The occlusion's size in texels. */
  width: number
  height: number
  /** The strip width (the atlas's width) and the strip count. */
  strip: number
  strips: number
  /** The render target's full height (atlas rows + strips × height). */
  total: number
  /** The screen pixels per occlusion texel. */
  scale: number
}

/**
 * aoRegion: the occlusion's place below an atlas of `atlasWidth` × `atlasHeight` for a screen of
 * `width` × `height`, at half resolution or coarser until it fits `maxSize` texels tall; null if
 * nothing fits.
 */
export function aoRegion(atlasWidth: number, atlasHeight: number, width: number, height: number, maxSize: number): AoRegion | null {
  for (let scale = AO_SCALE; scale <= 16; scale *= 2) {
    const w = Math.max(1, Math.ceil(width / scale))
    const h = Math.max(1, Math.ceil(height / scale))
    const strips = Math.ceil(w / atlasWidth)
    const total = atlasHeight + strips * h
    if (total <= maxSize) return { row: atlasHeight, width: w, height: h, strip: atlasWidth, strips, total, scale }
  }
  return null
}

/** The shader's head: after the baked light's own (it declares `uBakedIrr`). */
export const AO_HEAD = /* glsl */ `
uniform float uAoOn;
// row, width, height, strip width (see aoRegion).
uniform vec4 uAoRegion;
uniform mat4 uAoView;
float indirectAoFetch(ivec2 s, out float z) {
  int sw = int(uAoRegion.w);
  int strip = s.x / sw;
  vec4 t = texelFetch(uBakedIrr, ivec2(s.x - strip * sw, int(uAoRegion.x) + strip * int(uAoRegion.z) + s.y), 0);
  z = t.g;
  return t.r;
}
// Last frame's occlusion at world point w, where its stored depth agrees; 1 elsewhere.
float indirectAo(vec3 w) {
  vec4 c = uAoView * vec4(w, 1.0);
  if (c.w <= 0.0) return 1.0;
  vec2 uv = c.xy / c.w * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  vec2 t = uv * uAoRegion.yz - 0.5;
  ivec2 p = ivec2(floor(t));
  vec2 f = t - vec2(p);
  ivec2 hi = ivec2(uAoRegion.yz) - 1;
  float tol = ${AO_DEPTH_TOLERANCE} * c.w;
  float sum = 0.0;
  float wsum = 0.0;
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 2; i++) {
      float z;
      float a = indirectAoFetch(clamp(p + ivec2(i, j), ivec2(0), hi), z);
      float wt = (i == 1 ? f.x : 1.0 - f.x) * (j == 1 ? f.y : 1.0 - f.y) * step(abs(z - c.w), tol);
      sum += wt * a;
      wsum += wt;
    }
  }
  return wsum > 1e-4 ? sum / wsum : 1.0;
}`

/**
 * The game's GTAO intensity multiplier per AO quality (`gtaoqN_intensityMultiplier`, the gfpd
 * `db7eb270` AO presets Low, Medium, High, Ultra = gtao_quality 0..3; `0x1408d9db8`).
 */
export const GTAO_INTENSITY_MULTIPLIER = { low: 1.35, medium: 1.35, high: 1.0, ultra: 0.9 } as const
/** layers = clamp(hierarchyDepth - skipLayers, 1, hierarchyDepth): 3 - 0 at every quality. */
export const GTAO_LAYERS = 3
/**
 * gtaoFinalIntensity: `finalIntensity` = 3 / layers x 0.75 x multiplier (`0x1408d8b3b-0x1408d8b77`,
 * cbGTAOTemporalFilterConstants @80), the exponent the temporal filter raises the occlusion to.
 */
export function gtaoFinalIntensity(multiplier: number): number {
  return (3 / GTAO_LAYERS) * 0.75 * multiplier
}
/**
 * The viewer has no AO quality tiers: it takes the engine's registered default, gtao_quality 2
 * (High, multiplier 1.0), so 0.75. (Jordan's PC runs AO Low, 1.0125.)
 */
export const GTAO_FINAL_INTENSITY = gtaoFinalIntensity(GTAO_INTENSITY_MULTIPLIER.high)

/**
 * The AO each direct light takes (deferred light pass 7ef7bccd): lerp(cav, min(macroAO, GTAO, cav),
 * w), w = `pvAoParams` sun 0.15, spot 0.5, omni 1.0 (constructor `0x14092a868`; sun 4165,
 * 4244-4246, spot 2714-2716, omni 1945-1947), on both the diffuse and the specular. cav, the
 * material's cavity term, is not exported: 1, so the factor is mix(1, ao, w) and the micro-shadow
 * sat(2 cav^2 - 1 + N.L) (4251-4262) is 1 wherever the light reaches (N.L >= 0).
 */
export const AO_SUN_WEIGHT = 0.15
export const AO_SPOT_WEIGHT = 0.5
export const AO_OMNI_WEIGHT = 1.0

/**
 * DIRECT_AO_HEAD, after `lights_pars_begin` (guarded: the layered materials and the baked light's
 * graft both insert it): `gAoMin`, the pixel's ao (min of the material's occlusion and the
 * screen-space one, each graft taking its share before the lights begin), and the sun's info
 * wrapped so the sun takes its AO weight. The map's lamps take theirs in their own loop
 * (`clusteredLightShader` LAMP_APPLY).
 */
export const DIRECT_AO_HEAD = /* glsl */ `
#ifndef DIRECT_AO_HEAD_DONE
#define DIRECT_AO_HEAD_DONE
float gAoMin = 1.0;
// The indirect light's ao: gAoMin's terms, the material AO times the macro control map's occlusion
// where a layered material has one (layeredMaterial applyMacroControl), which the direct lights
// do not take.
float gAoIndirect = 1.0;
float aoLightWeight(float w) { return mix(1.0, gAoMin, w); }
#if NUM_DIR_LIGHTS > 0
void aoSunLightInfo(const in DirectionalLight directionalLight, out IncidentLight light) {
  getDirectionalLightInfo(directionalLight, light);
  light.color *= aoLightWeight(${AO_SUN_WEIGHT.toFixed(2)});
}
#define getDirectionalLightInfo(l, i) aoSunLightInfo(l, i)
#endif
#endif`

/** The baked light's share of `gAoMin`, before the lights begin: last frame's GTAO, reprojected. */
export const AO_TAKE = /* glsl */ `
if (uAoOn > 0.5) {
  float aoScreen = indirectAo(vBakedWorld);
  gAoMin = min(gAoMin, aoScreen);
  gAoIndirect = min(gAoIndirect, aoScreen);
}
`

/**
 * indirectOcclusion: the game's occlusion of the indirect light, for an `ao` expression (lighting
 * shader e3685f08, Library indirect-scale.md "What darkens shade"): the indirect irradiance (the
 * probe, the sky, the captured probes' diffuse share) times ao, and the reflections times the
 * specular occlusion sat(ao - 1 + pow(sat(N.V) + ao, exp2(-1 - 16 r))) (e3685f08 6637-6648; the
 * same formula in the cube map reflection pass 28297e68 L788-L870), r the surface's roughness
 * clamped to 0.99 as that pass reads it. The direct light (sun, lamps) is untouched. Under
 * RE_IndirectSpecular only (the standard materials, which declare `radiance` and `roughnessFactor`).
 */
export function indirectOcclusion(ao: string): string {
  return /* glsl */ `
{
  float aoIndirect = ${ao};
  irradiance *= aoIndirect;
  iblIrradiance *= aoIndirect;
#if defined( RE_IndirectSpecular )
  float aoNv = saturate(dot(geometryNormal, geometryViewDir));
  float aoR = clamp(roughnessFactor, 0.0, 0.99);
  radiance *= saturate(aoIndirect - 1.0 + pow(aoNv + aoIndirect, exp2(-1.0 - 16.0 * aoR)));
#endif
}`
}

/**
 * The application, in `lights_fragment_maps` after the baked light: ao = `gAoMin`, min(the
 * material's own occlusion, the screen-space one), as the game takes it (`min(Target2.y, SSAO,
 * cavityAO)`, e3685f08 6424-6435, 6636), on the indirect light (`indirectOcclusion`). A layered
 * material without this graft applies it before the lights end, unless `INDIRECT_AO_APPLIED`.
 */
export const AO_APPLY = /* glsl */ `
#if defined( RE_IndirectDiffuse )
${indirectOcclusion('gAoIndirect')}
#define INDIRECT_AO_APPLIED
#endif`

const COPY_FRAGMENT = /* glsl */ `
uniform sampler2D tAtlas;
void main() {
  gl_FragColor = texelFetch(tAtlas, ivec2(gl_FragCoord.xy), 0);
}`

const WRITE_FRAGMENT = /* glsl */ `
#include <packing>
uniform sampler2D tAo;
uniform sampler2D tDepth;
uniform vec2 uSrcSize;
uniform float uNear;
uniform float uFar;
// The game's finalIntensity: the temporal filter writes pow(ao, finalIntensity) (08675a6a 397-401).
uniform float uExponent;
uniform float uScale;
// x: the strip's first occlusion column, y: its first row in the target.
uniform vec2 uStrip;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy) - ivec2(0, int(uStrip.y)) + ivec2(int(uStrip.x), 0);
  ivec2 src = min(at * int(uScale), ivec2(uSrcSize) - 1);
  // The occlusion comes with one texel for each stored one (graftEvery, postFx3d).
  float ao = texelFetch(tAo, at, 0).r;
  float d = texelFetch(tDepth, src, 0).r;
  float z = d >= 1.0 ? 1e9 : -perspectiveDepthToViewZ(d, uNear, uFar);
  gl_FragColor = vec4(pow(clamp(ao, 1e-6, 1.0), uExponent), z, 0.0, 1.0);
}`

const VERTEX = /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`

/**
 * IndirectAo — the occlusion's store below one map's baked-light atlas, and the uniforms its
 * materials read it with. `share` hands it the uniforms that sample the atlas (`uBakedIrr` of the
 * baked light, the haze's): they follow the render target once it exists.
 */
export class IndirectAo {
  readonly uniforms = {
    uAoOn: { value: 0 },
    uAoRegion: { value: new THREE.Vector4() },
    uAoView: { value: new THREE.Matrix4() },
  }
  private readonly atlas: THREE.DataTexture
  private readonly shared = new Set<THREE.IUniform>()
  private target: THREE.WebGLRenderTarget | null = null
  private region: AoRegion | null = null
  private screen = { width: 0, height: 0 }
  /** An occlusion has been written for the current target: the materials may read it. */
  private written = false
  private readonly copy = new THREE.ShaderMaterial({ uniforms: { tAtlas: { value: null } }, vertexShader: VERTEX, fragmentShader: COPY_FRAGMENT, depthTest: false, depthWrite: false })
  private readonly write = new THREE.ShaderMaterial({
    uniforms: {
      tAo: { value: null },
      tDepth: { value: null },
      uSrcSize: { value: new THREE.Vector2() },
      uNear: { value: 0.1 },
      uFar: { value: 1000 },
      uExponent: { value: GTAO_FINAL_INTENSITY },
      uScale: { value: AO_SCALE },
      uStrip: { value: new THREE.Vector2() },
    },
    vertexShader: VERTEX,
    fragmentShader: WRITE_FRAGMENT,
    depthTest: false,
    depthWrite: false,
  })
  private readonly quad = new FullScreenQuad()

  constructor(atlas: THREE.DataTexture) {
    this.atlas = atlas
  }

  /** The texture the atlas's readers sample: the render target once written, the atlas before. */
  get texture(): THREE.Texture {
    return this.target?.texture ?? this.atlas
  }

  /**
   * refreshAtlas: the atlas's own texels changed after load (the lamps' static shadow tiles,
   * lampShadows3d): the render target holds the copy made at its first store, so the next store
   * makes a new one (the occlusion is off for that one frame).
   */
  refreshAtlas(): void {
    this.screen = { width: 0, height: 0 }
  }

  /** share: `uniform` (a sampler of the atlas) follows the store's texture from now on. */
  share(uniform: THREE.IUniform): void {
    this.shared.add(uniform)
    uniform.value = this.texture
  }

  /** setOn: the materials read the occlusion (the main scene draw, once one is written) or not (any other draw). */
  setOn(on: boolean): void {
    this.uniforms.uAoOn.value = on && this.written ? 1 : 0
  }

  /**
   * keep: the size of the occlusion stored for a `width` x `height` screen and the screen pixels per
   * stored one (the first of each `scale` x `scale` square is the one kept), or null when nothing fits.
   */
  keep(renderer: THREE.WebGLRenderer, width: number, height: number): Pick<AoRegion, 'width' | 'height' | 'scale'> | null {
    return this.ensure(renderer, width, height) ? this.region : null
  }

  /**
   * store writes this frame's occlusion (`ao`, its red channel, denoised, at the size `keep` gives)
   * and the view depth of `depth` for the next frame's materials, as seen by `camera`, raised to
   * the game's `exponent` (finalIntensity, `GTAO_FINAL_INTENSITY`).
   */
  store(renderer: THREE.WebGLRenderer, ao: THREE.Texture, depth: THREE.DepthTexture, camera: THREE.PerspectiveCamera, exponent: number = GTAO_FINAL_INTENSITY): void {
    const image = depth.image as { width: number; height: number }
    if (!this.ensure(renderer, image.width, image.height)) return
    const target = this.target!
    const region = this.region!
    const u = this.write.uniforms
    u.tAo.value = ao
    u.tDepth.value = depth
    u.uSrcSize.value.set(image.width, image.height)
    u.uNear.value = camera.near
    u.uFar.value = camera.far
    u.uExponent.value = exponent
    u.uScale.value = region.scale
    const viewport = target.viewport.clone()
    const autoClear = renderer.autoClear
    const previous = renderer.getRenderTarget()
    renderer.autoClear = false
    this.quad.material = this.write
    try {
      for (let s = 0; s < region.strips; s++) {
        const row = region.row + s * region.height
        const width = Math.min(region.strip, region.width - s * region.strip)
        u.uStrip.value.set(s * region.strip, row)
        target.viewport.set(0, row, width, region.height)
        renderer.setRenderTarget(target)
        this.quad.render(renderer)
      }
    } finally {
      target.viewport.copy(viewport)
      renderer.setRenderTarget(previous)
      renderer.autoClear = autoClear
    }
    this.uniforms.uAoView.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.written = true
  }

  /** ensure: a render target sized for a `width` × `height` screen, the atlas copied in; false if none fits. */
  private ensure(renderer: THREE.WebGLRenderer, width: number, height: number): boolean {
    if (this.target && this.screen.width === width && this.screen.height === height) return true
    const atlas = this.atlas.image as { width: number; height: number }
    const region = aoRegion(atlas.width, atlas.height, width, height, renderer.capabilities.maxTextureSize)
    if (!region) return false
    this.target?.dispose()
    // Linear where it can be: the texelFetch readers ignore the filter, and the probe read's hardware
    // bilinear (mapTerms3d BAKED_PROBE_FILTER) needs it, as on the atlas itself. Nearest for a float
    // target without the float-linear extension, which would otherwise be incomplete.
    const filter = this.atlas.type !== THREE.FloatType || renderer.extensions?.has('OES_texture_float_linear') ? THREE.LinearFilter : THREE.NearestFilter
    const target = new THREE.WebGLRenderTarget(atlas.width, region.total, {
      type: this.atlas.type,
      format: THREE.RGBAFormat,
      minFilter: filter,
      magFilter: filter,
      generateMipmaps: false,
      depthBuffer: false,
      stencilBuffer: false,
    })
    // The atlas's own texels, once, into its rows.
    const autoClear = renderer.autoClear
    const previous = renderer.getRenderTarget()
    renderer.autoClear = false
    this.copy.uniforms.tAtlas.value = this.atlas
    this.quad.material = this.copy
    try {
      target.viewport.set(0, 0, atlas.width, atlas.height)
      renderer.setRenderTarget(target)
      this.quad.render(renderer)
      target.viewport.set(0, 0, atlas.width, region.total)
    } finally {
      renderer.setRenderTarget(previous)
      renderer.autoClear = autoClear
    }
    this.target = target
    this.region = region
    this.screen = { width, height }
    this.written = false
    this.uniforms.uAoRegion.value.set(region.row, region.width, region.height, region.strip)
    for (const uniform of this.shared) uniform.value = target.texture
    return true
  }

  dispose(): void {
    for (const uniform of this.shared) if (uniform.value === this.target?.texture) uniform.value = this.atlas
    this.target?.dispose()
    this.target = null
    this.written = false
    this.uniforms.uAoOn.value = 0
    this.copy.dispose()
    this.write.dispose()
    this.quad.dispose()
  }
}
