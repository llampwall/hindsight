// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudLight3d — the HUD's additive light, added over the scene in linear light as the game does.
 *
 * The game's CUI quad shader writes alpha x (1 - Additiveness), and blend mode 41 sets Additiveness
 * to 1, so an additive widget leaves the UI surface's alpha alone and the composite to display
 * (scene x (1 - ui.a) + ui.rgb) adds its color over the scene in linear light (CONFIRMED, Library
 * hud-reticle.md "How an additive CUI widget composites"). A CSS blend works on sRGB-encoded values
 * and cannot add linear light, so the HUD hands its additive light here instead. The last pass of
 * the composer decodes the displayed image, adds each source's light and encodes it again.
 *
 * Each source is a canvas holding sRGB-encoded light, premultiplied (a pixel's stored color is
 * srgb(L) of its linear light L, as `paintReticleScreen` writes its `light`), laid over a box of the
 * view (`uvRectOf`) at a gain (the HUD Opacity). The slots are fixed (`HUD_LIGHT_SOURCES`), so the
 * pass is one program, compiled by the warm-up's first render whatever is shown (`PostFx3d`): the
 * reticle, the scope screen, the shield bar's light, and the weapon corner's slot backdrop
 * ('corner': its covering layer and its light, `slotBackdropPaint`); the kill feed's "Killed" band can
 * take its slot.
 */
import * as THREE from 'three'
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js'
import { frameColumn, frameRecorder } from './frameRecord3d'
import { HUD_LIGHT_SOURCES, type HudLightSource } from './hudLightSources3d'

export { HUD_LIGHT_SOURCES, type HudLightSource }

/** The frame record's upload columns per slot (`up.<source>.ms`, `up.<source>.px`). */
const UP_MS = HUD_LIGHT_SOURCES.map((s) => frameColumn(`up.${s}.ms`))
const UP_PX = HUD_LIGHT_SOURCES.map((s) => frameColumn(`up.${s}.px`))

/** A box of the view in the pass's UV (0..1, y up): x0, y0, x1, y1. */
export type UvRect = [number, number, number, number]

interface BoxLike { left: number; top: number; width: number; height: number }

/** uvRectOf: an element's box (`src`, CSS pixels) as a UV box of the 3D canvas's box (`view`). */
export function uvRectOf(src: BoxLike, view: BoxLike): UvRect | null {
  if (view.width <= 0 || view.height <= 0 || src.width <= 0 || src.height <= 0) return null
  const x0 = (src.left - view.left) / view.width
  const x1 = (src.left + src.width - view.left) / view.width
  // UV y runs up; the canvas's top row is the box's top.
  const y1 = 1 - (src.top - view.top) / view.height
  const y0 = 1 - (src.top + src.height - view.top) / view.height
  return [x0, y0, x1, y1]
}

/**
 * containedBox: where a canvas drawn with `object-fit: contain` (the 3D canvas) shows its `bw` x `bh`
 * drawing buffer inside its element's `box`, centered.
 */
export function containedBox(box: BoxLike, bw: number, bh: number): BoxLike {
  if (bw <= 0 || bh <= 0 || box.width <= 0 || box.height <= 0) return box
  const k = Math.min(box.width / bw, box.height / bh)
  const width = bw * k, height = bh * k
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height }
}

/**
 * lightRectOf: the UV box (of the view) of a light layer canvas `layerW` x `layerH` whose top-left sits
 * at (`x`, `y`) in the device pixels of a cover canvas `viewW` x `viewH` laid over `rect` (the cover's
 * own `uvRectOf`). The cover's UV 0..1 maps onto `rect`, y up, and the layer's top row is at `y`.
 */
export function lightRectOf(rect: UvRect, x: number, y: number, viewW: number, viewH: number, layerW: number, layerH: number): UvRect {
  const sx = (rect[2] - rect[0]) / viewW, sy = (rect[3] - rect[1]) / viewH
  return [rect[0] + x * sx, rect[3] - (y + layerH) * sy, rect[0] + (x + layerW) * sx, rect[3] - y * sy]
}

/**
 * encodeLightTwin: the linear light the pass adds (before gain) for a linear-mode texel of premultiplied
 * linear light `L` (`linearLightOf`), the twin of the readback path's `encodeLight` then `lightOf`
 * decode. `encodeLight`'s `srgb` clamps each channel to 0..1 (reticleScreens.ts), so its largest channel
 * never passes 1 and its round trip is a per-channel clamp of L.
 */
export function encodeLightTwin(L: readonly [number, number, number]): [number, number, number] {
  const c = (v: number) => Math.min(1, Math.max(0, v))
  return [c(L[0]), c(L[1]), c(L[2])]
}

/** A linear-mode light layer's place (`HudLightPass.set`'s `lightRect` from `lightRectOf`). */
export interface LinearPlacement {
  /** The layer's top-left in the cover canvas's device pixels. */
  x: number
  y: number
  /** The cover canvas's size in device pixels. */
  viewW: number
  viewH: number
}

const SLOTS = HUD_LIGHT_SOURCES.length

const sampleLight = (i: number) => `if (uSurface${i} > 0.5) s = surfaceOf(s, tLight${i}, uRect${i}, uGain${i});\n  else {\n    s = coverOf(s, tCover${i}, uRect${i}, uGain${i} * uCover${i});\n    if (uLinear${i} > 0.5) s += linearLightOf(tLight${i}, uLightRect${i}, uGain${i});\n    else s += lightOf(tLight${i}, uRect${i}, uGain${i});\n  }`

/** The pass's fragment: decode the displayed color, add the light, encode again. */
export const HUD_LIGHT_FRAGMENT = `
varying vec2 vUv;
uniform sampler2D tDiffuse;
${HUD_LIGHT_SOURCES.map((_, i) => `uniform sampler2D tLight${i};\nuniform sampler2D tCover${i};\nuniform float uCover${i};\nuniform float uSurface${i};\nuniform vec4 uRect${i};\nuniform float uGain${i};\nuniform float uLinear${i};\nuniform vec4 uLightRect${i};`).join('\n')}
vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
vec3 lightOf(sampler2D t, vec4 r, float gain) {
  vec2 uv = (vUv - r.xy) / max(r.zw - r.xy, vec2(1e-6));
  float inside = step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0);
  return toLinear(texture2D(t, clamp(uv, 0.0, 1.0)).rgb) * gain * inside;
}
// A linear-mode light (the scope's own float16 layer, scopeLinear): a half-float texture of
// premultiplied LINEAR light L, clamped as the readback path's encodeLight does (its srgb clamps each
// channel to 0..1, so its round trip is clamp(L, 0, 1); encodeLightTwin).
vec3 linearLightOf(sampler2D t, vec4 r, float gain) {
  vec2 uv = (vUv - r.xy) / max(r.zw - r.xy, vec2(1e-6));
  float inside = step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0);
  return clamp(texture2D(t, clamp(uv, 0.0, 1.0)).rgb, 0.0, 1.0) * gain * inside;
}
// The source's covering layer (premultiplied, sRGB-encoded colors): the scene under it is kept by
// 1 - a and its color laid on, as the game's composite does with the UI surface's alpha.
vec3 coverOf(vec3 s, sampler2D t, vec4 r, float gain) {
  if (gain <= 0.0) return s;
  vec2 uv = (vUv - r.xy) / max(r.zw - r.xy, vec2(1e-6));
  float inside = step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0);
  vec4 p = texture2D(t, clamp(uv, 0.0, 1.0));
  float a = clamp(p.a * gain * inside, 0.0, 1.0);
  vec3 col = p.a > 0.0 ? toLinear(clamp(p.rgb / p.a, 0.0, 1.0)) : vec3(0.0);
  return s * (1.0 - a) + col * a;
}
// A UI surface made in this context (setSurface): premultiplied LINEAR light P with its coverage A,
// composited the game's way in one step, scene x (1 - A g) + P g (shbc f41d7c88). It equals the
// canvas pair's cover then light (splitCoverLight: min(P, A) / A laid at A, then P - min(P, A)).
vec3 surfaceOf(vec3 s, sampler2D t, vec4 r, float gain) {
  vec2 uv = (vUv - r.xy) / max(r.zw - r.xy, vec2(1e-6));
  float inside = step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0);
  vec4 p = texture2D(t, clamp(uv, 0.0, 1.0)) * inside;
  return s * (1.0 - clamp(p.a * gain, 0.0, 1.0)) + max(p.rgb, vec3(0.0)) * gain;
}
void main() {
  vec4 c = texture2D(tDiffuse, vUv);
  vec3 s = toLinear(c.rgb);
  ${HUD_LIGHT_SOURCES.map((_, i) => sampleLight(i)).join('\n  ')}
  gl_FragColor = vec4(toSrgb(s), c.a);
}
`

type Uniforms = Record<string, THREE.IUniform>

/** A 1x1 black texture, every slot's light while it has none. */
function blackTexture(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1)
  t.needsUpdate = true
  return t
}

/**
 * HudLightPass: the composer's last pass. Drawn only while a source has light (`active`), and once
 * in the warm-up (`PostFx3d`), which links its program at load.
 */
export class HudLightPass extends Pass {
  private readonly uniforms: Uniforms
  private readonly black = blackTexture()
  private readonly textures: (THREE.Texture | null)[] = new Array(SLOTS).fill(null)
  private readonly covers: (THREE.Texture | null)[] = new Array(SLOTS).fill(null)
  /** Each slot's light and cover marked for upload since the last render (the frame record's upload timing). */
  private readonly texturesPending: boolean[] = new Array(SLOTS).fill(false)
  private readonly coversPending: boolean[] = new Array(SLOTS).fill(false)
  /** The canvas size each texture's storage was made at (`canvasTexture`). */
  private readonly sizes = new WeakMap<object, readonly [number, number]>()
  /** Each slot's GPU-made surface (`setSurface`), owned by its painter (not disposed here). */
  private readonly surfaces: (THREE.Texture | null)[] = new Array(SLOTS).fill(null)
  private readonly quad: FullScreenQuad
  /** While above 0, the light is not added (a frame drawn for the video export, which adds its own). */
  private suspended = 0

  constructor() {
    super()
    this.uniforms = { tDiffuse: { value: null } }
    for (let i = 0; i < SLOTS; i++) {
      this.uniforms[`tLight${i}`] = { value: this.black }
      this.uniforms[`tCover${i}`] = { value: this.black }
      this.uniforms[`uCover${i}`] = { value: 0 }
      this.uniforms[`uSurface${i}`] = { value: 0 }
      this.uniforms[`uRect${i}`] = { value: new THREE.Vector4(0, 0, 1, 1) }
      this.uniforms[`uGain${i}`] = { value: 0 }
      this.uniforms[`uLinear${i}`] = { value: 0 }
      this.uniforms[`uLightRect${i}`] = { value: new THREE.Vector4(0, 0, 1, 1) }
    }
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: HUD_LIGHT_FRAGMENT,
      uniforms: this.uniforms,
      depthTest: false,
      depthWrite: false,
    }))
  }

  /** Whether any source has light to add. */
  get active(): boolean {
    for (let i = 0; i < SLOTS; i++) if ((this.textures[i] || this.surfaces[i]) && (this.uniforms[`uGain${i}`].value as number) > 0) return true
    return false
  }

  /**
   * setSurface: `source`'s whole UI surface as a texture of this renderer's context (premultiplied
   * linear light P, coverage A: a render target a GPU paint drew, no canvas and no readback), laid
   * over `rect` at `gain`; null clears the slot. The slot's canvases (`set`) are dropped while it has one.
   */
  setSurface(source: HudLightSource, texture: THREE.Texture | null, rect: UvRect | null, gain: number): void {
    const i = HUD_LIGHT_SOURCES.indexOf(source)
    if (!texture || !rect || gain <= 0) {
      if (this.surfaces[i]) this.set(source, null, null, 0)
      return
    }
    this.surfaces[i] = texture
    this.uniforms[`uSurface${i}`].value = 1
    this.uniforms[`uLinear${i}`].value = 0
    this.uniforms[`tLight${i}`].value = texture
    this.uniforms[`tCover${i}`].value = this.black
    this.uniforms[`uCover${i}`].value = 0
    ;(this.uniforms[`uRect${i}`].value as THREE.Vector4).set(rect[0], rect[1], rect[2], rect[3])
    this.uniforms[`uGain${i}`].value = gain
  }

  /**
   * set: `source`'s light. `canvas` holds it (sRGB-encoded, premultiplied), laid over `rect` of the
   * view at `gain`; null (or no rect) clears the slot. Call it after every repaint of the canvas.
   * `lightRect`: linear mode (the `scopeLinear` knob): `canvas` is a float16 layer of premultiplied
   * LINEAR light, uploaded as a half-float texture and laid over `lightRect` (`lightRectOf`); the cover
   * keeps `rect`. Null: today's sRGB-encoded light canvas over `rect`.
   */
  set(source: HudLightSource, canvas: HTMLCanvasElement | null, rect: UvRect | null, gain: number, cover: HTMLCanvasElement | null = null, lightRect: UvRect | null = null): void {
    const i = HUD_LIGHT_SOURCES.indexOf(source)
    // A canvas pair (or a clear) replaces the slot's surface, if it had one.
    this.surfaces[i] = null
    this.uniforms[`uSurface${i}`].value = 0
    this.uniforms[`uLinear${i}`].value = 0
    if (!canvas || !rect || gain <= 0) {
      this.uniforms[`uGain${i}`].value = 0
      this.uniforms[`tLight${i}`].value = this.black
      this.uniforms[`tCover${i}`].value = this.black
      this.uniforms[`uCover${i}`].value = 0
      return
    }
    this.uniforms[`tLight${i}`].value = this.canvasTexture(this.textures, this.texturesPending, i, canvas, !!lightRect)
    this.uniforms[`tCover${i}`].value = cover ? this.canvasTexture(this.covers, this.coversPending, i, cover) : this.black
    this.uniforms[`uCover${i}`].value = cover ? 1 : 0
    ;(this.uniforms[`uRect${i}`].value as THREE.Vector4).set(rect[0], rect[1], rect[2], rect[3])
    if (lightRect) {
      this.uniforms[`uLinear${i}`].value = 1
      ;(this.uniforms[`uLightRect${i}`].value as THREE.Vector4).set(lightRect[0], lightRect[1], lightRect[2], lightRect[3])
    }
    this.uniforms[`uGain${i}`].value = gain
  }

  /**
   * canvasTexture: slot `i`'s texture of `canvas` in `list`, made once per canvas AND size and marked
   * for upload. three (0.170) allocates a texture's storage once (`texStorage2D`, immutable) and later
   * uploads go to its corner (`texSubImage2D` at 0, 0): a canvas resized after its first upload landed
   * as a scaled copy in the bottom-left of the old storage, over the old picture's leftover pixels
   * (two shield bars after the 16:9 box changed size, 0.2.1-rc.4); a larger canvas did not upload at
   * all. A new size therefore gets a new texture.
   *
   * `half`: a float16 canvas uploaded as an RGBA16F / HALF_FLOAT texture (linear mode), its values
   * kept as the canvas's premultiplied ones (UNPACK_PREMULTIPLY_ALPHA, the f16upload probe).
   */
  private canvasTexture(list: (THREE.Texture | null)[], pending: boolean[], i: number, canvas: HTMLCanvasElement, half = false): THREE.Texture {
    let tex = list[i]
    const sized = tex ? this.sizes.get(tex) : undefined
    const type = half ? THREE.HalfFloatType : THREE.UnsignedByteType
    if (!tex || tex.image !== canvas || tex.type !== type || !sized || sized[0] !== canvas.width || sized[1] !== canvas.height) {
      tex?.dispose()
      tex = new THREE.CanvasTexture(canvas)
      if (half) {
        tex.type = THREE.HalfFloatType
        tex.format = THREE.RGBAFormat
        tex.internalFormat = 'RGBA16F'
      }
      // The canvas keeps its pixels premultiplied: taken as they are (a light pixel is srgb(L) already).
      tex.premultiplyAlpha = true
      tex.colorSpace = THREE.NoColorSpace
      tex.generateMipmaps = false
      tex.minFilter = THREE.LinearFilter
      tex.magFilter = THREE.LinearFilter
      list[i] = tex
      this.sizes.set(tex, [canvas.width, canvas.height])
    }
    tex.needsUpdate = true
    pending[i] = true
    return tex
  }

  /**
   * setBitmap: `source`'s light and cover as the page's copies of its canvases (the draw thread has no
   * canvas to read), top row last as a texture's rows run, premultiplied; laid over `rect` at `gain`.
   * Same sizes upload into the same texture. The pass owns the bitmaps and closes each at its successor.
   */
  setBitmap(source: HudLightSource, light: ImageBitmap | null, cover: ImageBitmap | null, rect: UvRect | null, gain: number): void {
    const i = HUD_LIGHT_SOURCES.indexOf(source)
    this.set(source, null, null, 0)
    if (!light || !rect || gain <= 0) return
    this.uniforms[`tLight${i}`].value = this.bitmapTexture(this.textures, i, light)
    if (cover) this.uniforms[`tCover${i}`].value = this.bitmapTexture(this.covers, i, cover)
    this.uniforms[`uCover${i}`].value = cover ? 1 : 0
    ;(this.uniforms[`uRect${i}`].value as THREE.Vector4).set(rect[0], rect[1], rect[2], rect[3])
    this.uniforms[`uGain${i}`].value = gain
  }

  private bitmapTexture(list: (THREE.Texture | null)[], i: number, bitmap: ImageBitmap): THREE.Texture {
    let tex = list[i]
    const was = tex?.image as ImageBitmap | undefined
    const sized = tex ? this.sizes.get(tex) : undefined
    if (!tex || !sized || sized[0] !== bitmap.width || sized[1] !== bitmap.height) {
      tex?.dispose()
      tex = new THREE.Texture(bitmap)
      tex.flipY = false
      tex.colorSpace = THREE.NoColorSpace
      tex.generateMipmaps = false
      tex.minFilter = THREE.LinearFilter
      tex.magFilter = THREE.LinearFilter
      list[i] = tex
      this.sizes.set(tex, [bitmap.width, bitmap.height])
    } else tex.image = bitmap
    was?.close?.()
    tex.needsUpdate = true
    return tex
  }

  /** without: runs `draw` with the light not added (the export's frames: the export adds its own). */
  without<T>(draw: () => T): T {
    this.suspended++
    try {
      return draw()
    } finally {
      this.suspended--
    }
  }

  get isSuspended(): boolean {
    return this.suspended > 0
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    this.uniforms.tDiffuse.value = readBuffer.texture
    const gains = this.suspended > 0 ? HUD_LIGHT_SOURCES.map((_, i) => this.uniforms[`uGain${i}`].value as number) : null
    if (gains) for (let i = 0; i < SLOTS; i++) this.uniforms[`uGain${i}`].value = 0
    const autoClear = renderer.autoClear
    renderer.autoClear = false
    try {
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer)
      if (frameRecorder.active) this.uploadTimed(renderer)
      this.quad.render(renderer)
    } finally {
      renderer.autoClear = autoClear
      if (gains) for (let i = 0; i < SLOTS; i++) this.uniforms[`uGain${i}`].value = gains[i]
      this.texturesPending.fill(false)
      this.coversPending.fill(false)
    }
  }

  /**
   * uploadTimed: while the frame record runs (docs/FRAME-RATE.md Round 5), each slot's canvas marked
   * for upload is uploaded here (`initTexture`, the same upload three does at the quad's draw a moment
   * later in the same frame), timed, and charged to `up.<source>.ms` with the canvas's pixels (three
   * uploads the whole canvas) in `up.<source>.px`. With the record off, three uploads as before.
   */
  private uploadTimed(renderer: THREE.WebGLRenderer): void {
    for (let i = 0; i < SLOTS; i++) {
      for (const [list, pending] of [[this.textures, this.texturesPending], [this.covers, this.coversPending]] as const) {
        const tex = list[i]
        if (!pending[i] || !tex) continue
        pending[i] = false
        const canvas = tex.image as HTMLCanvasElement
        const t0 = performance.now()
        renderer.initTexture(tex)
        frameRecorder.add(UP_MS[i], performance.now() - t0)
        frameRecorder.add(UP_PX[i], canvas.width * canvas.height)
      }
    }
  }

  dispose(): void {
    for (const t of this.textures) t?.dispose()
    for (const t of this.covers) t?.dispose()
    this.black.dispose()
    this.quad.dispose()
    ;(this.quad.material as THREE.Material).dispose()
  }
}
