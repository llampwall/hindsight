// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldSurfaceGpu.ts — the `shieldSurface` perf knob's GPU surface (`perfToggles3d.ts`,
 * docs/FRAME-RATE.md section 6 "HUD dominates", second step).
 *
 * Produces the recharging shield bar as one view-sized texture on the main renderer's own WebGL2
 * context (premultiplied LINEAR light P with coverage A), handed to the already-existing
 * `HudLightPass.setSurface('shield', ...)` (scene3d/hudLight3d.ts), instead of today's path
 * (`shieldLightGpu.ts`'s separate context, `shieldScreenPaint.ts`'s CPU cover, `hudWarpGpu.ts`'s
 * separate warp context, then a canvas re-upload).
 *
 * Stage 1 (this file, `drawShieldQuadsThree`/`drawShieldExtrasThree`): `shieldLightGpu.ts`'s
 * QUAD_FRAGMENT and EXTRA_FRAGMENT drawn verbatim (`#version 300 es` stripped: three's GLSL3
 * RawShaderMaterial prepends its own) as two RawShaderMaterial passes on the renderer's own context,
 * accumulating into a HalfFloat RGBA WebGLRenderTarget sized like `shieldLightGpu`'s accumulator
 * (`accumulator`, W x H at the view's scale). No ENCODE_FRAGMENT port: that pass only exists to
 * write what a 2D canvas can hold (sRGB bytes, Skia-rounded premultiply) for the old canvas-based
 * warp; here the accumulator's raw premultiplied linear (rgb, a) is exactly the surface
 * `HudLightPass.surfaceOf` wants, so it is handed straight to Stage 2's warp.
 *
 * Stage 2 (`warpShieldSurfaceThree`): `hudWarpGpu.ts`'s HUD_WARP_VERTEX/FRAGMENT drawn as a
 * RawShaderMaterial over a mesh built from `warpMeshPlaces`/`warpMeshIndices`, sampling Stage 1's
 * target, into a view-sized HalfFloat RGBA target. `HUD_WARP_FRAGMENT`'s one `texture2D` sample is
 * already a straight copy (no sRGB step, no unpremultiply): ported unchanged.
 *
 * Stage 3 (`bloomShieldLightThree`): `shieldLightGpu.ts`'s bloom (BLOOM_CURVE/BLUR/OUT_FRAGMENT)
 * ported the same way, its output texture handed to Stage 1 as a `ShieldSurfaceExtra`.
 *
 * None of this can be exercised by a test: it needs a real WebGL2 context with float render target
 * and blending support, which jsdom/vitest do not provide and no app may be run to check here
 * (CLAUDE.md "Builder agents"). Every drawing function below is therefore INFERRED correct from
 * reading `shieldLightGpu.ts`/`hudWarpGpu.ts` line by line, not confirmed by running it; the lead
 * checks it on the app. Only the pure, non-GPU pieces (uniform-struct mapping, rect/size math, the
 * warp mesh and texcoord math already covered by `hudWarpGpu.test.ts`) are unit tested here.
 */
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

import { HUD_CANVAS_H, HUD_CANVAS_W, type HudWarp } from '../model/hudWarp'
import type { UvRect } from '../scene3d/hudLight3d'
import { warpMeshIndices, warpMeshPlaces } from './hudWarpGpu'
import { WARP_CELL, type CanvasRegion } from './hudWarpPaint'
import { BLOOM_BLUR_FRAGMENT, BLOOM_CURVE_FRAGMENT, BLOOM_OUT_FRAGMENT, EXTRA_FRAGMENT, GPU_MAX_CLIPS, QUAD_FRAGMENT, type GpuLightQuad } from './shieldLightGpu'
import { gpuItems, rasterSize, type Images, type Level, type Prepared } from './shieldLightPaint'
import type { ShieldLightQuad } from '../model/shieldScreen'
import { SHIELD_BLOOM_BLUR, SHIELD_BLOOM_LAYERS } from '../model/shieldBloom'

/** The shield surface always covers the whole view: a fixed full UV rect. */
export const SHIELD_SURFACE_RECT: UvRect = [0, 0, 1, 1]

/** shieldSurfaceSize: the texture's pixel size, the renderer's own drawing buffer (as `hudLight` reads `gl.width`/`gl.height`). */
export function shieldSurfaceSize(renderer: Pick<THREE.WebGLRenderer, 'domElement'>): { width: number; height: number } {
  const gl = renderer.domElement
  return { width: Math.max(1, gl.width | 0), height: Math.max(1, gl.height | 0) }
}

/** stripVersion: drops a leading `#version ...` line; three's GLSL3 RawShaderMaterial prepends its own. */
function stripVersion(src: string): string {
  return src.replace(/^#version[^\n]*\n/, '')
}

/** The full-screen triangle vertex shader (GLSL3, `FullScreenQuad`'s own geometry: `position` in clip space already). */
const FSQ_VERTEX_GLSL3 = `
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

/** blendOver: the premultiplied-over blend every quad and extra pass here uses (`drawQuads`' ONE, ONE_MINUS_SRC_ALPHA, both channels). */
function blendOver(params: THREE.ShaderMaterialParameters): THREE.ShaderMaterialParameters {
  return {
    ...params,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  }
}

/** One `Q` struct uniform (QUAD_FRAGMENT): a fresh, zeroed value tree three's struct-uniform reflection walks. */
export interface QUniformValue {
  inv: THREE.Vector4
  rel: THREE.Vector2
  wh: THREE.Vector2
  flip: THREE.Vector2
  tile: THREE.Vector3
  op: number
  tt0: THREE.Vector4
  tt1: THREE.Vector4
  left: THREE.Vector4
  right: THREE.Vector4
}

/** freshQUniform: a zeroed `Q` struct value (`QUniformValue`), tile.z (its "on" flag) and op at the CPU path's defaults. */
export function freshQUniform(): QUniformValue {
  return {
    inv: new THREE.Vector4(1, 0, 0, 1),
    rel: new THREE.Vector2(),
    wh: new THREE.Vector2(1, 1),
    flip: new THREE.Vector2(),
    tile: new THREE.Vector3(1, 1, 0),
    op: 1,
    tt0: new THREE.Vector4(),
    tt1: new THREE.Vector4(),
    left: new THREE.Vector4(),
    right: new THREE.Vector4(),
  }
}

/** setQUniform: `target`'s fields from `p`/`at`, exactly as `shieldLightGpu.setQuad` sets its GL uniforms. */
export function setQUniform(target: QUniformValue, p: Prepared, at: CanvasRegion): void {
  const q = p.q, tt = q.twoTone
  target.inv.set(p.ia, p.ib, p.ic, p.id)
  target.rel.set(at.x - q.m[4], at.y - q.m[5])
  target.wh.set(q.w, q.h)
  target.flip.set(q.flipX ? 1 : 0, q.flipY ? 1 : 0)
  target.tile.set(q.tile?.[0] ?? 1, q.tile?.[1] ?? 1, q.tile ? 1 : 0)
  target.op = p.op
  target.tt0.set(tt ? 1 : 0, tt?.max ?? 0, tt?.maxEdge ?? 0, tt?.min ?? 0)
  target.tt1.set(tt?.minEdge ?? 0, tt?.cur ?? 0, tt?.edge ?? 0, 0)
  target.left.set(tt?.left[0] ?? 0, tt?.left[1] ?? 0, tt?.left[2] ?? 0, tt?.left[3] ?? 0)
  target.right.set(tt?.right[0] ?? 0, tt?.right[1] ?? 0, tt?.right[2] ?? 0, tt?.right[3] ?? 0)
}

/** The quad program's uniforms shape (QUAD_FRAGMENT), one struct per clip slot (GPU_MAX_CLIPS = 4). */
interface QuadUniforms {
  u_k: THREE.IUniform<number>
  u_tint: THREE.IUniform<THREE.Vector3>
  u_cover: THREE.IUniform<number>
  u_tex: THREE.IUniform<THREE.Texture | null>
  u_nclip: THREE.IUniform<number>
  u_q: THREE.IUniform<QUniformValue>
  u_c0: THREE.IUniform<QUniformValue>
  u_c1: THREE.IUniform<QUniformValue>
  u_c2: THREE.IUniform<QUniformValue>
  u_c3: THREE.IUniform<QUniformValue>
  u_t0: THREE.IUniform<THREE.Texture | null>
  u_t1: THREE.IUniform<THREE.Texture | null>
  u_t2: THREE.IUniform<THREE.Texture | null>
  u_t3: THREE.IUniform<THREE.Texture | null>
}

/** makeQuadMaterial: QUAD_FRAGMENT as a GLSL3 RawShaderMaterial, blended the same ONE, ONE_MINUS_SRC_ALPHA as `drawQuads`. */
function makeQuadMaterial(): THREE.RawShaderMaterial & { uniforms: QuadUniforms } {
  const uniforms: QuadUniforms = {
    u_k: { value: 1 },
    u_tint: { value: new THREE.Vector3(1, 1, 1) },
    u_cover: { value: 0 },
    u_tex: { value: null },
    u_nclip: { value: 0 },
    u_q: { value: freshQUniform() },
    u_c0: { value: freshQUniform() },
    u_c1: { value: freshQUniform() },
    u_c2: { value: freshQUniform() },
    u_c3: { value: freshQUniform() },
    u_t0: { value: null },
    u_t1: { value: null },
    u_t2: { value: null },
    u_t3: { value: null },
  }
  return new THREE.RawShaderMaterial(blendOver({
    glslVersion: THREE.GLSL3,
    vertexShader: FSQ_VERTEX_GLSL3,
    fragmentShader: stripVersion(QUAD_FRAGMENT),
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
  })) as THREE.RawShaderMaterial & { uniforms: QuadUniforms }
}

/** The extra-light program's uniforms shape (EXTRA_FRAGMENT). */
interface ExtraUniforms {
  u_at: THREE.IUniform<THREE.Vector2>
  u_k: THREE.IUniform<number>
  u_eat: THREE.IUniform<THREE.Vector4>
  u_es: THREE.IUniform<THREE.Vector2>
  u_e: THREE.IUniform<THREE.Texture | null>
}

/** makeExtraMaterial: EXTRA_FRAGMENT as a GLSL3 RawShaderMaterial. Same blend as the quad pass: its
 * fragment writes alpha 0, so ONE, ONE_MINUS_SRC_ALPHA adds its rgb and leaves the target's alpha (its
 * coverage) untouched, exactly as `rasterizeLightGpu` draws extras in the quads' own blend state. */
function makeExtraMaterial(): THREE.RawShaderMaterial & { uniforms: ExtraUniforms } {
  const uniforms: ExtraUniforms = {
    u_at: { value: new THREE.Vector2() },
    u_k: { value: 1 },
    u_eat: { value: new THREE.Vector4() },
    u_es: { value: new THREE.Vector2() },
    u_e: { value: null },
  }
  return new THREE.RawShaderMaterial(blendOver({
    glslVersion: THREE.GLSL3,
    vertexShader: FSQ_VERTEX_GLSL3,
    fragmentShader: stripVersion(EXTRA_FRAGMENT),
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
  })) as THREE.RawShaderMaterial & { uniforms: ExtraUniforms }
}

/** One `Level`'s raw channels as a float texture, cached per `Level.px` (as `shieldLightGpu.levelTexture` caches per context). */
const levelTextureCache = new WeakMap<Float32Array, THREE.DataTexture>()
function levelTextureThree(L: Level): THREE.DataTexture {
  let t = levelTextureCache.get(L.px)
  if (!t) {
    t = new THREE.DataTexture(L.px as unknown as Float32Array<ArrayBuffer>, L.w, L.h, THREE.RGBAFormat, THREE.FloatType)
    t.minFilter = THREE.NearestFilter
    t.magFilter = THREE.NearestFilter
    t.wrapS = THREE.ClampToEdgeWrapping
    t.wrapT = THREE.ClampToEdgeWrapping
    t.generateMipmaps = false
    t.flipY = false
    t.needsUpdate = true
    levelTextureCache.set(L.px, t)
  }
  return t
}

/** Each renderer's own accumulator target (HalfFloat RGBA), grown like `shieldLightGpu.accumulator`. */
interface Accumulator { target: THREE.WebGLRenderTarget; width: number; height: number }
const accumulators = new WeakMap<THREE.WebGLRenderer, Accumulator>()

/**
 * accumulatorTarget: `renderer`'s own render target, grown-and-kept to at least (width+1) x
 * (height+1): one extra texel margin on the right and bottom, left transparent by the clear (quads
 * are drawn only inside the requested viewport, 0,0,width,height), so the warp's LINEAR sample never
 * reads a live texel past the drawn region's right/bottom edge (the old path's one-texel border,
 * `hudWarpGpu.textureOf`). The left/top edge still clamps (CLAMP_TO_EDGE): accepted, the drawn
 * region already carries its own transparent padding (`shieldScreenRegion`'s bloom-blur pad).
 * LINEAR filtering (not NEAREST): the warp samples it bilinearly, as the original's flat-layer
 * texture does (`hudWarpGpu.ts` textureOf, LINEAR min/mag).
 */
function accumulatorTarget(renderer: THREE.WebGLRenderer, width: number, height: number): THREE.WebGLRenderTarget {
  let acc = accumulators.get(renderer)
  const needW = width + 1, needH = height + 1
  if (!acc || acc.width < needW || acc.height < needH) {
    const w = Math.max(needW, acc?.width ?? 0), h = Math.max(needH, acc?.height ?? 0)
    acc?.target.dispose()
    const target = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    })
    acc = { target, width: w, height: h }
    accumulators.set(renderer, acc)
  }
  return acc.target
}

let quadMaterial: (THREE.RawShaderMaterial & { uniforms: QuadUniforms }) | null = null
let quadQuad: FullScreenQuad | null = null
function quadPass(): { material: THREE.RawShaderMaterial & { uniforms: QuadUniforms }; quad: FullScreenQuad } {
  if (!quadMaterial || !quadQuad) { quadMaterial = makeQuadMaterial(); quadQuad = new FullScreenQuad(quadMaterial) }
  return { material: quadMaterial, quad: quadQuad }
}

let extraMaterial: (THREE.RawShaderMaterial & { uniforms: ExtraUniforms }) | null = null
let extraQuad: FullScreenQuad | null = null
function extraPass(): { material: THREE.RawShaderMaterial & { uniforms: ExtraUniforms }; quad: FullScreenQuad } {
  if (!extraMaterial || !extraQuad) { extraMaterial = makeExtraMaterial(); extraQuad = new FullScreenQuad(extraMaterial) }
  return { material: extraMaterial, quad: extraQuad }
}

/** One extra light for `drawShieldExtrasThree`: either a raw linear RGB raster (`rgb`, row-major, row 0
 * first, as `ShieldExtraLight.rgb`) or an already-GPU texture (Stage 3's bloom output). */
export interface ShieldSurfaceExtra { at: CanvasRegion; w: number; h: number; rgb?: Float32Array; texture?: THREE.Texture }

// One scratch conversion buffer and one scratch texture, reused across calls (as `shieldLightGpu`
// reuses its one `extraTex`): grown, never reallocated per call, and the texture only remade when
// its size changes (`shieldLightGpu.extraTex`'s own texImage2D re-upload at a new size).
let extraScratchBuf = new Float32Array(0)
let extraScratchTex: THREE.DataTexture | null = null
let extraScratchW = 0, extraScratchH = 0

/** extraTextureThree: `e`'s texture (its own, or the one scratch texture, reused up to its size). */
function extraTextureThree(e: ShieldSurfaceExtra): THREE.Texture | null {
  if (e.texture) return e.texture
  if (!e.rgb) return null
  const n = e.w * e.h * 4
  if (extraScratchBuf.length < n) extraScratchBuf = new Float32Array(n)
  // RGB (no alpha) float data, padded to RGBA for three's texture formats; the shader never reads .a.
  for (let i = 0, o = 0; i < e.w * e.h; i++, o += 4) { extraScratchBuf[o] = e.rgb[i * 3]; extraScratchBuf[o + 1] = e.rgb[i * 3 + 1]; extraScratchBuf[o + 2] = e.rgb[i * 3 + 2]; extraScratchBuf[o + 3] = 1 }
  const view = extraScratchBuf.subarray(0, n) as unknown as Float32Array<ArrayBuffer>
  if (!extraScratchTex || extraScratchW !== e.w || extraScratchH !== e.h) {
    extraScratchTex?.dispose()
    extraScratchTex = new THREE.DataTexture(view, e.w, e.h, THREE.RGBAFormat, THREE.FloatType)
    extraScratchTex.minFilter = THREE.NearestFilter
    extraScratchTex.magFilter = THREE.NearestFilter
    extraScratchTex.wrapS = THREE.ClampToEdgeWrapping
    extraScratchTex.wrapT = THREE.ClampToEdgeWrapping
    extraScratchTex.generateMipmaps = false
    extraScratchTex.flipY = false
    extraScratchW = e.w; extraScratchH = e.h
  } else {
    (extraScratchTex.image.data as unknown as Float32Array<ArrayBuffer>).set(view)
  }
  extraScratchTex.needsUpdate = true
  return extraScratchTex
}

/** A renderer's saved state, around our off-screen draws (`drawShieldQuadsThree`/`drawShieldExtrasThree`/`warpShieldSurfaceThree`). */
interface SavedRendererState {
  target: THREE.WebGLRenderTarget | null
  autoClear: boolean
  scissorTest: boolean
  scissor: THREE.Vector4
  viewport: THREE.Vector4
  clearColor: THREE.Color
  clearAlpha: number
}

function saveRendererState(renderer: THREE.WebGLRenderer): SavedRendererState {
  const scissor = new THREE.Vector4(), viewport = new THREE.Vector4(), clearColor = new THREE.Color()
  renderer.getScissor(scissor)
  renderer.getViewport(viewport)
  renderer.getClearColor(clearColor)
  return {
    target: renderer.getRenderTarget(),
    autoClear: renderer.autoClear,
    scissorTest: renderer.getScissorTest(),
    scissor,
    viewport,
    clearColor,
    clearAlpha: renderer.getClearAlpha(),
  }
}

function restoreRendererState(renderer: THREE.WebGLRenderer, saved: SavedRendererState): void {
  renderer.setRenderTarget(saved.target)
  renderer.setViewport(saved.viewport)
  renderer.setScissor(saved.scissor)
  renderer.setScissorTest(saved.scissorTest)
  renderer.autoClear = saved.autoClear
  renderer.setClearColor(saved.clearColor, saved.clearAlpha)
}

/**
 * drawShieldQuadsThree: `shieldLightGpu.drawQuads` on `renderer`'s own context: `renderer`'s
 * accumulator target (grown to at least W x H, `accumulatorTarget`) cleared and every quad of
 * `quads` drawn into it in order, blended ONE, ONE_MINUS_SRC_ALPHA (an additive quad's `cover` false
 * writes alpha 0, so it only adds). Null when a quad has more than `GPU_MAX_CLIPS` cmask quads (the
 * CPU path's job, as the original). Caller must restore blend-affecting renderer state is handled
 * here (save/restore around the draws); the returned target stays bound to nothing in particular.
 */
export function drawShieldQuadsThree(renderer: THREE.WebGLRenderer, at: CanvasRegion, k: number, W: number, H: number, quads: readonly GpuLightQuad[]): THREE.WebGLRenderTarget | null {
  return drawQuadsInto(renderer, accumulatorTarget(renderer, W, H), at, k, W, H, quads, true)
}

/** drawQuadsInto: `drawShieldQuadsThree` into `target` (its W x H corner), cleared first only with `clear` (layers in other quad spaces add into the same raster). */
function drawQuadsInto(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, at: CanvasRegion, k: number, W: number, H: number, quads: readonly GpuLightQuad[], clear: boolean): THREE.WebGLRenderTarget | null {
  if (quads.some((x) => (x.clips?.length ?? 0) > GPU_MAX_CLIPS)) return null
  const saved = saveRendererState(renderer)
  try {
    // A render target's own viewport and scissor are what `setRenderTarget` applies (in its texels);
    // `renderer.setViewport` / `setScissor` set the canvas's, scaled by the pixel ratio. Before, every
    // quad ran over the whole target unscissored (1 fps at the Live Fire recharge).
    target.scissorTest = false
    target.viewport.set(0, 0, target.width, target.height)
    renderer.setRenderTarget(target)
    renderer.autoClear = false
    if (clear) {
      renderer.setClearColor(0x000000, 0)
      renderer.clear(true, false, false)
    }
    target.viewport.set(0, 0, W, H)
    target.scissorTest = true
    const { material, quad } = quadPass()
    material.uniforms.u_k.value = k
    for (const item of quads) {
      const tex = levelTextureThree(item.p.L)
      setQUniform(material.uniforms.u_q.value, item.p, at)
      material.uniforms.u_tint.value.set(item.p.q.tint[0], item.p.q.tint[1], item.p.q.tint[2])
      material.uniforms.u_cover.value = item.cover ? 1 : 0
      material.uniforms.u_tex.value = tex
      const clips = item.clips ?? []
      material.uniforms.u_nclip.value = item.clips ? clips.length : 0
      const slots = [material.uniforms.u_t0, material.uniforms.u_t1, material.uniforms.u_t2, material.uniforms.u_t3] as const
      const structs = [material.uniforms.u_c0, material.uniforms.u_c1, material.uniforms.u_c2, material.uniforms.u_c3] as const
      for (let i = 0; i < GPU_MAX_CLIPS; i++) {
        const c = clips[i]
        slots[i].value = c ? levelTextureThree(c.L) : tex
        if (c) setQUniform(structs[i].value, c, at)
      }
      target.scissor.set(item.xs, item.ys, Math.max(0, item.xe - item.xs), Math.max(0, item.ye - item.ys))
      renderer.setRenderTarget(target)
      quad.render(renderer)
    }
    return target
  } finally {
    target.scissorTest = false
    target.viewport.set(0, 0, target.width, target.height)
    restoreRendererState(renderer, saved)
  }
}

/**
 * drawShieldExtrasThree: `shieldLightGpu.rasterizeLightGpu`'s extra loop on `renderer`'s own
 * context, added into `target` (already drawn by `drawShieldQuadsThree`, same `at`/`k`): each
 * extra's resample and add, in the same ONE, ONE_MINUS_SRC_ALPHA blend (its fragment's alpha is
 * always 0, so only rgb adds and the target's own coverage alpha is kept).
 */
export function drawShieldExtrasThree(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, at: CanvasRegion, k: number, W: number, H: number, extra: readonly ShieldSurfaceExtra[]): void {
  if (!extra.length) return
  const saved = saveRendererState(renderer)
  try {
    target.scissorTest = false
    target.viewport.set(0, 0, W, H)
    renderer.setRenderTarget(target)
    renderer.autoClear = false
    const { material, quad } = extraPass()
    material.uniforms.u_at.value.set(at.x, at.y)
    material.uniforms.u_k.value = k
    for (const e of extra) {
      const tex = extraTextureThree(e)
      if (!tex) continue
      material.uniforms.u_e.value = tex
      material.uniforms.u_eat.value.set(e.at.x, e.at.y, e.at.w, e.at.h)
      material.uniforms.u_es.value.set(e.w / e.at.w, e.h / e.at.h)
      quad.render(renderer)
    }
  } finally {
    target.viewport.set(0, 0, target.width, target.height)
    restoreRendererState(renderer, saved)
  }
}

// ---------------------------------------------------------------------------------------------
// Stage 2: the warp, into a view-sized target.
// ---------------------------------------------------------------------------------------------

/**
 * HUD_WARP_VERTEX's math (`warpNdc`/the view placement), GLSL3 syntax (`in`/`out`, not the WebGL1
 * `attribute`/`varying` the original uses in its own separate WebGL1 context), normalized by the
 * VIEW itself (CSS px, `u_view.xy`), not the render target's device-pixel drawing-buffer size:
 * `view` (CSS px) is already the true view-space position the old path scales by dpr only to reach
 * device pixels for its small offscreen canvas (`hudWarpGpu.ts`'s `px = view * u_view.z`, normalized
 * by the box's own device-pixel size). Our target covers the whole 3D view's drawing buffer exactly
 * (`shieldSurfaceSize`), so `view / viewCss` and `(view * dpr) / (viewCss * dpr)` are the same ratio:
 * dpr cancels, and normalizing by `u_view.xy` directly needs no dpr or target-size uniform (lead
 * review, 2026-12-19: the drawing-buffer size is the app's Resolution setting, not `view * dpr`).
 */
function hudWarpVertexGlsl3(canvasW: number, canvasH: number): string {
  const f = (n: number) => n.toFixed(1)
  return `
in vec2 a_uv;
uniform vec4 u_region;  // x, y, w, h of the region (canvas units)
uniform vec3 u_scale;
uniform vec3 u_center;
uniform vec3 u_offset;
uniform vec2 u_view;    // the 3D view's own size, CSS px
uniform vec4 u_tex;     // texcoord scale x, y, offset x, y
out vec2 v_st;
vec2 warpNdc(vec2 p) {
  vec3 d = normalize(vec3(p.x / u_scale.x, p.y / u_scale.y, 1.0 / u_scale.z));
  float dc = dot(d, u_center);
  float disc = dc * dc - dot(u_center, u_center) + 1.0;
  if (!(disc > 0.0)) return p;
  float t = dc + sqrt(disc);
  float pz = t * d.z - u_offset.z;
  return (t * d.xy - u_offset.xy) / pz;
}
void main() {
  vec2 c = u_region.xy + u_region.zw * a_uv;
  vec2 n = warpNdc(vec2(2.0 * c.x / ${f(canvasW)} - 1.0, 1.0 - 2.0 * c.y / ${f(canvasH)}));
  float s = u_view.y / ${f(canvasH)};
  // The view-space position (CSS px, hudWarpGpu's HUD_WARP_VERTEX "view" before its dpr scale),
  // normalized directly by the view's own CSS size: the surface covers exactly the whole view
  // (SHIELD_SURFACE_RECT = [0,0,1,1]), so no box, density or dpr term is needed.
  vec2 view = vec2(u_view.x * 0.5 + n.x * ${f(canvasW / 2)} * s, u_view.y * 0.5 - n.y * ${f(canvasH / 2)} * s);
  gl_Position = vec4(view.x / u_view.x * 2.0 - 1.0, 1.0 - view.y / u_view.y * 2.0, 0.0, 1.0);
  v_st = u_tex.zw + a_uv * u_tex.xy;
}
`
}

/** The fragment program: one bilinear sample of Stage 1's premultiplied linear target, unchanged (`HUD_WARP_FRAGMENT`'s
 * one `texture2D` sample, GLSL3 `in`/`out` instead of `varying`/`gl_FragColor`; no sRGB step either version has). */
const HUD_WARP_FRAGMENT_GLSL3 = `
precision highp float;
uniform sampler2D u_src;
in vec2 v_st;
out vec4 o;
void main() { o = texture(u_src, v_st); }
`

interface WarpUniforms {
  u_region: THREE.IUniform<THREE.Vector4>
  u_scale: THREE.IUniform<THREE.Vector3>
  u_center: THREE.IUniform<THREE.Vector3>
  u_offset: THREE.IUniform<THREE.Vector3>
  u_view: THREE.IUniform<THREE.Vector2>
  u_tex: THREE.IUniform<THREE.Vector4>
  u_src: THREE.IUniform<THREE.Texture | null>
}

let warpMaterial: (THREE.RawShaderMaterial & { uniforms: WarpUniforms }) | null = null
let warpCamera: THREE.OrthographicCamera | null = null
function warpPassOf(): { material: THREE.RawShaderMaterial & { uniforms: WarpUniforms }; camera: THREE.OrthographicCamera } {
  if (!warpMaterial) {
    const uniforms: WarpUniforms = {
      u_region: { value: new THREE.Vector4() },
      u_scale: { value: new THREE.Vector3() },
      u_center: { value: new THREE.Vector3() },
      u_offset: { value: new THREE.Vector3() },
      u_view: { value: new THREE.Vector2() },
      u_tex: { value: new THREE.Vector4() },
      u_src: { value: null },
    }
    warpMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: hudWarpVertexGlsl3(HUD_CANVAS_W, HUD_CANVAS_H),
      fragmentShader: HUD_WARP_FRAGMENT_GLSL3,
      uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
      transparent: false,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      // The mesh runs down the HUD canvas, so on screen its triangles wind clockwise: one-sided, all of
      // them were culled and the surface stayed empty (no shield bar, 2026-12-19 to 12-22).
      side: THREE.DoubleSide,
    }) as THREE.RawShaderMaterial & { uniforms: WarpUniforms }
    warpCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  }
  return { material: warpMaterial, camera: warpCamera! }
}

const warpGeometries = new Map<string, THREE.BufferGeometry>()
function warpGeometryOf(cols: number, rows: number): THREE.BufferGeometry {
  const key = `${cols}x${rows}`
  let g = warpGeometries.get(key)
  if (g) return g
  g = new THREE.BufferGeometry()
  g.setAttribute('a_uv', new THREE.BufferAttribute(warpMeshPlaces(cols, rows), 2))
  g.setIndex(new THREE.BufferAttribute(warpMeshIndices(cols, rows), 1))
  if (warpGeometries.size > 16) { for (const old of warpGeometries.values()) old.dispose(); warpGeometries.clear() }
  warpGeometries.set(key, g)
  return g
}

const warpMeshes = new Map<string, THREE.Mesh>()
function warpMeshOf(cols: number, rows: number, material: THREE.Material): THREE.Mesh {
  const key = `${cols}x${rows}`
  let m = warpMeshes.get(key)
  if (!m) {
    m = new THREE.Mesh(warpGeometryOf(cols, rows), material)
    m.frustumCulled = false
    if (warpMeshes.size > 16) { warpMeshes.clear() }
    warpMeshes.set(key, m)
  }
  return m
}

const warpTargets = new WeakMap<THREE.WebGLRenderer, Accumulator>()

/** warpTargetOf: `renderer`'s own view-sized HalfFloat RGBA target, remade on a view resize (never grow-only: this is the surface `HudLightPass.setSurface` is handed, which must match the current view). */
function warpTargetOf(renderer: THREE.WebGLRenderer, width: number, height: number): THREE.WebGLRenderTarget {
  let acc = warpTargets.get(renderer)
  if (!acc || acc.width !== width || acc.height !== height) {
    acc?.target.dispose()
    // Linear: the HUD pass samples it at its own pass size (the slot's box in the 3D view).
    const target = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    })
    acc = { target, width, height }
    warpTargets.set(renderer, acc)
  }
  return acc.target
}

/**
 * shieldSurfaceTexcoords: the warp's texcoord scale (no offset: `source`'s accumulator has no
 * manual texel border, unlike the old path's padded flat-layer texture, `hudWarpGpu.warpTexcoords`)
 * for a region drawn at `W` x `H` pixels (`k = W / at.w`) inside a texture whose real backing size is
 * `texW` x `texH` (the accumulator's grown-and-kept size, almost always larger than `W` x `H`; lead
 * review 2026-12-19).
 */
export function shieldSurfaceTexcoords(at: CanvasRegion, W: number, _H: number, texW: number, texH: number): [number, number, number, number] {
  const k = W / at.w
  return [W / texW, (at.h * k) / texH, 0, 0]
}

/**
 * warpShieldSurfaceThree: Stage 1's `source` target (drawn by `drawShieldQuadsThree`/
 * `drawShieldExtrasThree` at `at`/`sourceW`/`sourceH`) warped (`hudWarpGpu`'s mesh warp) into a
 * view-sized HalfFloat RGBA target (`renderer`'s own drawing buffer size, cleared to 0 first): the
 * premultiplied linear (rgb, a) `HudLightPass.setSurface` wants. `sourceW`/`sourceH` must be the
 * exact pixel size `source` was drawn at this call (`drawShieldQuadsThree`'s own W, H), never
 * `source`'s possibly-larger grown-and-kept texture size; `shieldSurfaceTexcoords` reads that real
 * texture size off `source` itself. Null when the view has no size yet.
 */
export function warpShieldSurfaceThree(renderer: THREE.WebGLRenderer, source: THREE.WebGLRenderTarget, at: CanvasRegion, sourceW: number, sourceH: number, warp: HudWarp, viewW: number, viewH: number): THREE.WebGLRenderTarget | null {
  const size = shieldSurfaceSize(renderer)
  if (size.width <= 0 || size.height <= 0 || sourceW <= 0 || sourceH <= 0) return null
  const cols = Math.max(1, Math.ceil(at.w / WARP_CELL)), rows = Math.max(1, Math.ceil(at.h / WARP_CELL))
  const { material, camera } = warpPassOf()
  const mesh = warpMeshOf(cols, rows, material)
  material.uniforms.u_region.value.set(at.x, at.y, at.w, at.h)
  material.uniforms.u_scale.value.set(warp.scale[0], warp.scale[1], warp.scale[2])
  material.uniforms.u_center.value.set(warp.center[0], warp.center[1], warp.center[2])
  material.uniforms.u_offset.value.set(warp.offset[0], warp.offset[1], warp.offset[2])
  material.uniforms.u_view.value.set(viewW, viewH)
  const tc = shieldSurfaceTexcoords(at, sourceW, sourceH, source.width, source.height)
  material.uniforms.u_tex.value.set(tc[0], tc[1], tc[2], tc[3])
  material.uniforms.u_src.value = source.texture
  const target = warpTargetOf(renderer, size.width, size.height)
  const saved = saveRendererState(renderer)
  try {
    // The target's own viewport, in its texels: `renderer.setViewport` is the canvas's, scaled by the pixel
    // ratio, and put the bar above the target's top at any ratio over 1.
    target.viewport.set(0, 0, size.width, size.height)
    renderer.setRenderTarget(target)
    renderer.setScissorTest(false)
    renderer.autoClear = false
    renderer.setClearColor(0x000000, 0)
    renderer.clear(true, false, false)
    renderer.render(mesh, camera)
    return target
  } finally {
    restoreRendererState(renderer, saved)
  }
}

// ---------------------------------------------------------------------------------------------
// Stage 3: the bloom, on the renderer's own context.
// ---------------------------------------------------------------------------------------------

interface CurveUniforms { u_src: THREE.IUniform<THREE.Texture | null>; u_pad: THREE.IUniform<number> }
interface BlurUniforms { u_in: THREE.IUniform<THREE.Texture | null>; u_dir: THREE.IUniform<THREE.Vector2>; u_sd: THREE.IUniform<number>; u_w: THREE.IUniform<number> }
interface OutUniforms { u_sum: THREE.IUniform<THREE.Texture | null> }

let curveMaterial: (THREE.RawShaderMaterial & { uniforms: CurveUniforms }) | null = null
let blurMaterial: (THREE.RawShaderMaterial & { uniforms: BlurUniforms }) | null = null
let outMaterial: (THREE.RawShaderMaterial & { uniforms: OutUniforms }) | null = null
let curveQuad: FullScreenQuad | null = null
let blurQuad: FullScreenQuad | null = null
let outQuad: FullScreenQuad | null = null

/** bloomPassesOf: the three bloom materials (curve, blur, out), made once. No blending (`curve`/`out` overwrite); `blur` toggles blending per call (`bloomShieldLightThree`: its first direction overwrites, its second adds). */
function bloomPassesOf() {
  if (!curveMaterial) {
    curveMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FSQ_VERTEX_GLSL3,
      fragmentShader: stripVersion(BLOOM_CURVE_FRAGMENT),
      uniforms: { u_src: { value: null }, u_pad: { value: 0 } } as unknown as Record<string, THREE.IUniform>,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    }) as THREE.RawShaderMaterial & { uniforms: CurveUniforms }
    curveQuad = new FullScreenQuad(curveMaterial)
    blurMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FSQ_VERTEX_GLSL3,
      fragmentShader: stripVersion(BLOOM_BLUR_FRAGMENT),
      uniforms: { u_in: { value: null }, u_dir: { value: new THREE.Vector2() }, u_sd: { value: 1 }, u_w: { value: 1 } } as unknown as Record<string, THREE.IUniform>,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    }) as THREE.RawShaderMaterial & { uniforms: BlurUniforms }
    blurQuad = new FullScreenQuad(blurMaterial)
    outMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FSQ_VERTEX_GLSL3,
      fragmentShader: stripVersion(BLOOM_OUT_FRAGMENT),
      uniforms: { u_sum: { value: null } } as unknown as Record<string, THREE.IUniform>,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    }) as THREE.RawShaderMaterial & { uniforms: OutUniforms }
    outQuad = new FullScreenQuad(outMaterial)
  }
  return { curveMaterial: curveMaterial!, curveQuad: curveQuad!, blurMaterial: blurMaterial!, blurQuad: blurQuad!, outMaterial: outMaterial!, outQuad: outQuad! }
}

interface BloomTargets { curve: THREE.WebGLRenderTarget; blurA: THREE.WebGLRenderTarget; sum: THREE.WebGLRenderTarget; out: THREE.WebGLRenderTarget; w: number; h: number; key: unknown; keyS: string }
const bloomTargets = new WeakMap<THREE.WebGLRenderer, BloomTargets>()

function makeBloomRT(w: number, h: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false })
}

/** bloomTargetsOf: `renderer`'s own bloom targets (curve, one blur direction, the sum, the decoded out), remade at a new padded size. */
function bloomTargetsOf(renderer: THREE.WebGLRenderer, w: number, h: number): BloomTargets {
  let b = bloomTargets.get(renderer)
  if (!b || b.w !== w || b.h !== h) {
    b?.curve.dispose(); b?.blurA.dispose(); b?.sum.dispose(); b?.out.dispose()
    b = { curve: makeBloomRT(w, h), blurA: makeBloomRT(w, h), sum: makeBloomRT(w, h), out: makeBloomRT(w, h), w, h, key: null, keyS: '' }
    bloomTargets.set(renderer, b)
  }
  return b
}

const bloomSourceTextures = new WeakMap<THREE.WebGLRenderer, THREE.CanvasTexture>()

/**
 * bloomSourceTextureOf: `src`'s texture for the curve pass, straight (unpremultiplied) alpha, as
 * `shieldLightGpu.bloomLightGpu`'s `UNPACK_PREMULTIPLY_ALPHA_WEBGL = false` upload (`CanvasTexture`'s
 * own default, `premultiplyAlpha = false`): reused per renderer, its image swapped each call.
 */
function bloomSourceTextureOf(renderer: THREE.WebGLRenderer, src: HTMLCanvasElement): THREE.CanvasTexture {
  let t = bloomSourceTextures.get(renderer)
  if (!t) {
    t = new THREE.CanvasTexture(src)
    t.minFilter = THREE.NearestFilter
    t.magFilter = THREE.NearestFilter
    t.wrapS = THREE.ClampToEdgeWrapping
    t.wrapT = THREE.ClampToEdgeWrapping
    t.generateMipmaps = false
    t.flipY = false
    bloomSourceTextures.set(renderer, t)
  }
  if (t.image !== src) t.image = src
  t.needsUpdate = true
  return t
}

/** The bloom's output: its linear light, `w` x `h` texels (the source's size plus `pad` on every side, as `shieldLightGpu.BloomGpu`). */
export interface BloomSurfaceThree { texture: THREE.Texture; w: number; h: number }

/**
 * bloomShieldLightThree: `shieldLightGpu.bloomLightGpu` on `renderer`'s own context: `source`'s
 * canvas through the curve, blurred at each `SHIELD_BLOOM_BLUR` size (`unitPx` pixels a quad unit),
 * the layers summed with min(1, `intensity` x weight) and saturated (`lighter`-equivalent additive
 * blend), decoded to linear light, into a target `pad` texels larger than the source on every side.
 * Kept while `key`/`keyS` hold (the bar's frame, the intensity/density/pad), per renderer. Null when
 * `source` has no canvas yet.
 */
export function bloomShieldLightThree(renderer: THREE.WebGLRenderer, source: () => HTMLCanvasElement | null, pad: number, unitPx: number, intensity: number, key: object, keyS: string): BloomSurfaceThree | null {
  const existing = bloomTargets.get(renderer)
  if (existing && existing.w && existing.key === key && existing.keyS === keyS) return { texture: existing.out.texture, w: existing.w, h: existing.h }
  const src = source()
  if (!src || !src.width || !src.height) return null
  return bloomFromTexture(renderer, bloomSourceTextureOf(renderer, src), src.width, src.height, pad, unitPx, intensity, key, keyS)
}

/**
 * bloomFromTexture: the bloom's passes on a source texture of exactly `sw` x `sh` texels (the curve
 * reads its `textureSize`): straight sRGB color and alpha, canvas row r at texel row r, as the canvas
 * upload holds it (`bloomSourceTextureOf`) or as `BLOOM_SOURCE_FRAGMENT` writes it from the bar's raster.
 */
function bloomFromTexture(renderer: THREE.WebGLRenderer, srcTex: THREE.Texture, sw: number, sh: number, pad: number, unitPx: number, intensity: number, key: unknown, keyS: string): BloomSurfaceThree | null {
  const W = sw + 2 * pad, H = sh + 2 * pad
  const targets = bloomTargetsOf(renderer, W, H)
  const { curveMaterial: curveMat, curveQuad: curveQ, blurMaterial: blurMat, blurQuad: blurQ, outMaterial: outMat, outQuad: outQ } = bloomPassesOf()
  const saved = saveRendererState(renderer)
  try {
    renderer.setScissorTest(false)
    renderer.autoClear = false
    // The curve, into `curve`.
    renderer.setRenderTarget(targets.curve)
    curveMat.uniforms.u_src.value = srcTex
    curveMat.uniforms.u_pad.value = pad
    curveQ.render(renderer)
    // Each layer: across into `blurA` (overwrite), then down, added into `sum` (ONE, ONE).
    renderer.setRenderTarget(targets.sum)
    renderer.setClearColor(0x000000, 0)
    renderer.clear(true, false, false)
    for (let i = 0; i < SHIELD_BLOOM_BLUR.length; i++) {
      const sd = Math.max(0.5, SHIELD_BLOOM_BLUR[i] * unitPx)
      blurMat.blending = THREE.NoBlending
      blurMat.uniforms.u_sd.value = sd
      blurMat.uniforms.u_dir.value.set(1, 0)
      blurMat.uniforms.u_w.value = 1
      blurMat.uniforms.u_in.value = targets.curve.texture
      renderer.setRenderTarget(targets.blurA)
      blurQ.render(renderer)
      blurMat.blending = THREE.CustomBlending
      blurMat.blendEquation = THREE.AddEquation
      blurMat.blendSrc = THREE.OneFactor
      blurMat.blendDst = THREE.OneFactor
      blurMat.transparent = true
      blurMat.uniforms.u_dir.value.set(0, 1)
      blurMat.uniforms.u_w.value = Math.min(1, intensity * SHIELD_BLOOM_LAYERS[i])
      blurMat.uniforms.u_in.value = targets.blurA.texture
      renderer.setRenderTarget(targets.sum)
      blurQ.render(renderer)
    }
    // Decode to linear, into `out`.
    renderer.setRenderTarget(targets.out)
    outMat.uniforms.u_sum.value = targets.sum.texture
    outQ.render(renderer)
    targets.key = key
    targets.keyS = keyS
    return { texture: targets.out.texture, w: W, h: H }
  } finally {
    restoreRendererState(renderer, saved)
  }
}

const capableCache = new WeakMap<WebGLRenderingContext | WebGL2RenderingContext, boolean>()

/**
 * shieldSurfaceCapable: whether `renderer`'s context can hold the premultiplied linear light surface
 * in a float render target (EXT_color_buffer_float on a WebGL2 context); cached per context. False
 * means the knob silently keeps today's canvas path.
 */
export function shieldSurfaceCapable(renderer: Pick<THREE.WebGLRenderer, 'getContext' | 'capabilities'>): boolean {
  const gl = renderer.getContext() as WebGL2RenderingContext | WebGLRenderingContext | null
  if (!gl) return false
  const cached = capableCache.get(gl)
  if (cached !== undefined) return cached
  const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext
  const ok = isWebGL2 && !!gl.getExtension('EXT_color_buffer_float')
  capableCache.set(gl, ok)
  return ok
}

/**
 * buildShieldSurface: Stage 1 (`drawShieldQuadsThree`/`drawShieldExtrasThree`) plus Stage 2
 * (`warpShieldSurfaceThree`), composed: `quads`' and `extra`'s light accumulated at `at`/`k`/`W`/`H`
 * on `renderer`'s own context, then warped through `warp` into a view-sized texture, ready for
 * `HudLightPass.setSurface('shield', texture, SHIELD_SURFACE_RECT, gain)`. Null when any step
 * cannot draw (too many cmask quads, or the view has no size yet): the caller falls back to today's
 * canvas path. Stage 3's bloom is not composed here yet (docs/TODO.md): pass its extra in `extra`
 * once `bloomShieldLightThree` lands.
 */
export function buildShieldSurface(renderer: THREE.WebGLRenderer, at: CanvasRegion, k: number, W: number, H: number, quads: readonly GpuLightQuad[], extra: readonly ShieldSurfaceExtra[], warp: HudWarp, viewW: number, viewH: number): THREE.Texture | null {
  const accumulated = drawShieldQuadsThree(renderer, at, k, W, H, quads)
  if (!accumulated) return null
  drawShieldExtrasThree(renderer, accumulated, at, k, W, H, extra)
  const warped = warpShieldSurfaceThree(renderer, accumulated, at, W, H, warp, viewW, viewH)
  return warped?.texture ?? null
}

// ---------------------------------------------------------------------------------------------
// The whole shield screen (ShieldBar3d's knob path).
// ---------------------------------------------------------------------------------------------

/**
 * The bloom's source from the bar's raster (premultiplied linear P, coverage A): what the canvas path's
 * bloom source holds (`shieldScreenPaint`'s `bloomSourceOf`: the bar's covering layer, sRGB-encoded at
 * its alpha, with its light canvas, `encodeLightRgb`'s srgb(L) premultiplied at the brightest channel,
 * drawn over it 'lighter'), read back straight as `getImageData` gives the curve: the cover
 * min(P, A) / A (`splitCoverLight`), the light P - min(P, A), the sum clamped per channel and in alpha
 * as 'lighter' clamps, then unpremultiplied. Without the canvas's 8-bit steps.
 */
export const BLOOM_SOURCE_FRAGMENT = `
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 o;
uniform sampler2D u_bar;
float enc1(float c) { c = clamp(c, 0.0, 1.0); return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
vec3 enc3(vec3 c) { return vec3(enc1(c.r), enc1(c.g), enc1(c.b)); }
void main() {
  vec4 s = texelFetch(u_bar, ivec2(gl_FragCoord.xy), 0);
  float A = min(1.0, s.a);
  vec3 n = min(s.rgb, vec3(A));
  vec3 cover = A > 0.0 ? n / A : vec3(0.0);
  vec3 le = enc3(max(s.rgb - n, vec3(0.0)));
  float la = max(le.r, max(le.g, le.b));
  vec3 sum = min(vec3(1.0), enc3(cover) * A + le);
  float a = min(1.0, A + la);
  o = a > 0.0 ? vec4(sum / a, a) : vec4(0.0);
}
`

let sourceMaterial: (THREE.RawShaderMaterial & { uniforms: { u_bar: THREE.IUniform<THREE.Texture | null> } }) | null = null
let sourceQuad: FullScreenQuad | null = null
function sourcePass() {
  if (!sourceMaterial || !sourceQuad) {
    sourceMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FSQ_VERTEX_GLSL3,
      fragmentShader: BLOOM_SOURCE_FRAGMENT,
      uniforms: { u_bar: { value: null } } as unknown as Record<string, THREE.IUniform>,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    }) as THREE.RawShaderMaterial & { uniforms: { u_bar: THREE.IUniform<THREE.Texture | null> } }
    sourceQuad = new FullScreenQuad(sourceMaterial)
  }
  return { material: sourceMaterial, quad: sourceQuad }
}

/** Targets of exactly one size, by name, per renderer (the bloom's curve reads its source's `textureSize`). */
const exactTargets = new WeakMap<THREE.WebGLRenderer, Map<string, THREE.WebGLRenderTarget>>()
function exactTarget(renderer: THREE.WebGLRenderer, name: string, w: number, h: number): THREE.WebGLRenderTarget {
  let m = exactTargets.get(renderer)
  if (!m) { m = new Map(); exactTargets.set(renderer, m) }
  let t = m.get(name)
  if (!t || t.width !== w || t.height !== h) {
    t?.dispose()
    t = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false })
    m.set(name, t)
  }
  return t
}

/** One layer of the screen: quads in their own space, whose origin sits at `origin` of the HUD canvas (canvas units). */
export interface ShieldSurfaceLayer { quads: readonly ShieldLightQuad[]; origin: { x: number; y: number }; additive?: boolean }

/**
 * The bar's bloom (`paintShieldScreen`'s): the bar's quads rasterized alone on the `w` x `h` unit quad at
 * `kq` pixels a unit (`barFromData`'s raster), its source built from that raster (`BLOOM_SOURCE_FRAGMENT`),
 * bloomed with `pad` texels of margin at `unitPx`, laid back with its origin at `origin`.
 */
export interface ShieldSurfaceBloom { quads: readonly ShieldLightQuad[]; origin: { x: number; y: number }; w: number; h: number; kq: number; pad: number; unitPx: number; intensity: number }

/**
 * composeShieldSurface: the whole shield screen as one premultiplied linear surface on `renderer`'s
 * own context (FRAME-RATE.md section 6, the HUD branch's second step): every layer's quads drawn into
 * one raster over `region` (HUD canvas units) at `k` pixels a unit, in order (the covering ones with
 * their coverage, `additive` ones adding only), the bloom added as light, then warped through `warp`
 * over the view (`viewW` x `viewH` CSS px). What the canvas path composites as scene x (1 - a) + cover +
 * light: P = the covering raster's light unsplit plus the light layers and the bloom, A = coverage.
 * Null when a layer cannot draw on the GPU (a quad past GPU_MAX_CLIPS): the caller paints the canvas path.
 */
export function composeShieldSurface(renderer: THREE.WebGLRenderer, region: CanvasRegion, k: number, layers: readonly ShieldSurfaceLayer[], bloom: ShieldSurfaceBloom | null, images: Images, warp: HudWarp, viewW: number, viewH: number): THREE.Texture | null {
  const { W, H } = rasterSize(region, k)
  const items: { at: CanvasRegion; items: GpuLightQuad[] }[] = []
  for (const layer of layers) {
    const at = { x: region.x - layer.origin.x, y: region.y - layer.origin.y, w: region.w, h: region.h }
    const got = gpuItems(layer.quads, images, at, k, W, H)
    if (!got) return null
    items.push({ at, items: layer.additive ? got.map((x) => (x.cover ? { ...x, cover: false } : x)) : got })
  }
  let bloomExtra: ShieldSurfaceExtra | null = null
  if (bloom && bloom.intensity > 0) {
    const at = { x: 0, y: 0, w: bloom.w, h: bloom.h }
    const { W: bw, H: bh } = rasterSize(at, bloom.kq)
    const barItems = gpuItems(bloom.quads, images, at, bloom.kq, bw, bh)
    if (!barItems) return null
    const bar = drawQuadsInto(renderer, exactTarget(renderer, 'bar', bw, bh), at, bloom.kq, bw, bh, barItems, true)
    if (!bar) return null
    const src = exactTarget(renderer, 'bloomSource', bw, bh)
    const saved = saveRendererState(renderer)
    try {
      src.viewport.set(0, 0, bw, bh)
      renderer.setRenderTarget(src)
      renderer.setScissorTest(false)
      renderer.autoClear = false
      const { material, quad } = sourcePass()
      material.uniforms.u_bar.value = bar.texture
      quad.render(renderer)
    } finally {
      restoreRendererState(renderer, saved)
    }
    const out = bloomFromTexture(renderer, src.texture, bw, bh, bloom.pad, bloom.unitPx, bloom.intensity, null, '')
    if (out) {
      const u = bloom.kq
      bloomExtra = { at: { x: bloom.origin.x - bloom.pad / u, y: bloom.origin.y - bloom.pad / u, w: out.w / u, h: out.h / u }, w: out.w, h: out.h, texture: out.texture }
    }
  }
  const acc = accumulatorTarget(renderer, W, H)
  let first = true
  for (const layer of items) {
    if (!drawQuadsInto(renderer, acc, layer.at, k, W, H, layer.items, first)) return null
    first = false
  }
  if (first) drawQuadsInto(renderer, acc, region, k, W, H, [], true)
  if (bloomExtra) drawShieldExtrasThree(renderer, acc, region, k, W, H, [bloomExtra])
  const warped = warpShieldSurfaceThree(renderer, acc, region, W, H, warp, viewW, viewH)
  return warped?.texture ?? null
}

/** warmShieldSurfaceSource: the bloom-source pass drawn once (the warm-up, `ReplayScene3d.warmShieldSurface`). */
export function warmShieldSurfaceSource(renderer: THREE.WebGLRenderer): void {
  const src = exactTarget(renderer, 'warmSource', 4, 4)
  const saved = saveRendererState(renderer)
  try {
    renderer.setRenderTarget(src)
    renderer.setScissorTest(false)
    renderer.autoClear = false
    const { material, quad } = sourcePass()
    material.uniforms.u_bar.value = exactTarget(renderer, 'warmBar', 4, 4).texture
    quad.render(renderer)
  } finally {
    restoreRendererState(renderer, saved)
  }
}
