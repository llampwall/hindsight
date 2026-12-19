// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldScreenPaint.ts — the shield bar screen (`cusc 9299c419`) painted on a canvas, flat, in the
 * game's own units: the empty-shield glow, the bar (track, frame flash, fill, hex pattern,
 * recharge edges, chase band, masked to the quad's shape), its bloom, the health strip and the
 * break burst. The live HUD (`ShieldScreen3d`) and the video export both draw it this way and then
 * bend it with the game's HUD warp (`hudWarpPaint.paintWarped`, `HUD_WARP_SHIELD`): the bar's bend
 * and the glow's curved contour are the warp's, not drawn here.
 *
 * Where it sits on the HUD canvas: the quad at its own 940 x 80 (`SHIELD_QUAD_W/H`, the bitmap's
 * size; drawn at that size it lands, after the warp, about 38 % of the view's height wide, as the
 * owner's 2026-11-29 capture measured), centered across, its middle at `SHIELD_SCREEN_CENTER_Y`.
 */
import { resolveToken } from '@/lib/accessibility/resolveToken'
import { SHIELD_CHASE_INK } from '../model/shieldHud'
import { SHIELD_BLOOM_BLUR, SHIELD_BLOOM_LAYERS, shieldBloomSource } from '../model/shieldBloom'
import { SHIELD_BURST_H, SHIELD_BURST_TOP_ABOVE_CENTER, SHIELD_BURST_W, SHIELD_GLOW_BOTTOM_BELOW_CENTER, SHIELD_GLOW_H, SHIELD_GLOW_W, shieldBurstAt, shieldGlowShown } from '../model/shieldAlert'
import type { ShieldHudState } from '../model/shieldHud'
import { SHIELD_QUAD_CENTER, SHIELD_QUAD_CHASE_H, SHIELD_QUAD_CHASE_Y, SHIELD_QUAD_FILL_OPACITY, SHIELD_QUAD_H, SHIELD_QUAD_HALF, SHIELD_QUAD_HEX_OPACITY, SHIELD_QUAD_SATURATION, SHIELD_QUAD_SHAPE_GAIN, SHIELD_QUAD_W, shieldQuadInnerPoints } from './shieldBarGeometry'
import { paintShieldGlow, paintShieldOver, type ShieldAlertArt } from './shieldAlertPaint'
import { tintedChase } from './shieldChaseArt'
import { CPU_2D, drawImageFiltered, type CanvasRegion } from './hudWarpPaint'
import { shieldBarQuads, shieldHealthQuads, type ShieldLightQuad } from '../model/shieldScreen'
import { hudOpacityContext } from '../model/hudOpacity'
import { healthStripBox, healthStripShown } from '../model/shieldAlert'
import { srgb8Steps } from './srgb8'
import { shieldBloomGpuOn, shieldLightLutOn } from '../scene3d/perfToggles3d'
import { bloomLightGpu } from './shieldLightGpu'

/** The empty RGB of an extra that is only a GPU texture. */
const NO_RGB = new Float32Array(0)
import type { Mat, SpecPart } from '../model/reticleScreens'
import { encodeLightRgb, rasterizeQuadsBest, type ShieldExtraLight } from './shieldLightPaint'

/**
 * The quad's middle on the HUD canvas, in canvas units from the top: the bar's group #cd9666b3 (880 x
 * 64) where the screen's layout rule puts it (`shieldScreen.shieldGroupBox`, pinned by its test on the
 * served screen): the panel #cca12790 at the canvas's 120 padding less its margin_top 120 (y 0), the
 * row #5274dfaf at margin_top 80, the group at the row's top, so 80..144, middle 112. The empty-shield
 * glow (#e9508852, laid out by the same rule at -122, `SHIELD_GLOW_TOP`) ends its notch at 64
 * (`SHIELD_GLOW_NOTCH_BOTTOM`), so the bar hangs 16 units under the notch's edge, inside it, and the
 * health row #7d136844 (margin_top 94) is 14 below the bar's middle (`HEALTH_BELOW_BAR_CENTER`).
 * INFERRED: the row's and the group's `prop_position_y` (42, -120) take no part in the layout (the
 * exe's layout rule reads none; with them the bar would sit at 2, above the glow, where no capture
 * shows it). Was 79 (the panel's middle, an inference): the bar's top at 47, 17 units up into the glow.
 */
export const SHIELD_SCREEN_CENTER_Y = 112
/** The quad's top-left on the HUD canvas. */
export const SHIELD_SCREEN_X = 1920 - SHIELD_QUAD_W / 2
export const SHIELD_SCREEN_Y = SHIELD_SCREEN_CENTER_Y - SHIELD_QUAD_H / 2

/** The inks the bar takes from the viewer's tokens (sRGB CSS colors), `main`/`deep` already the alert's when low. */
export interface ShieldInks { track: string; main: string; deep: string; rim: string }

/** `color-mix(in srgb, hex, #000)` at `amount` of the color, as a hex color. */
function darken(hex: string, amount: number): string {
  const h = hex.trim().replace(/^#/, '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  if (!/^[0-9a-f]{6}/i.test(full)) return hex
  return `#${[0, 2, 4].map((i) => Math.round(parseInt(full.slice(i, i + 2), 16) * amount).toString(16).padStart(2, '0')).join('')}`
}

/** shieldInks: the bar's inks for `state` from the viewer's tokens (low: the alert red, its deep end 65 % of it). */
export function shieldInks(state: ShieldHudState): ShieldInks {
  const low = state === 'low'
  const alert = resolveToken('replay-hud-shield-alert')
  return {
    track: resolveToken('replay-hud-shield-track'),
    main: low ? alert : resolveToken('replay-hud-shield'),
    deep: low ? darken(alert, 0.65) : resolveToken('replay-hud-shield-deep'),
    rim: resolveToken('replay-hud-shield-rim'),
  }
}

/** One frame of the shield screen. */
export interface ShieldScreenFrame {
  fraction: number
  chase: number
  state: ShieldHudState
  /** The alert pulse of the moment (`shieldFlash`). */
  flash: number
  stateAgeMs: number
  health: number | null
  /** The bloom's global intensity (`shieldBloomIntensity`), 0 when UI bloom is off. */
  bloom: number
}

/**
 * The loaded bitmaps: the quad (required), the chase band, the alert's recolored art. `dataAlert`: the
 * glow and the burst come from the screen's data as light (`shieldLightPaint`), so they are not
 * painted here.
 */
export interface ShieldScreenArt {
  quad: HTMLImageElement; chase?: HTMLImageElement; alert: ShieldAlertArt; dataAlert?: boolean; bar?: ShieldBarData
  /** Takes the bar's light past its coverage (linear, HUD canvas units) for the HUD pass's linear light; without it the light is added on the canvas. */
  lightOut?: (light: ShieldExtraLight) => void
}

/** The screen's data and its bitmaps, from which the bar (track, fill, chase, frame flash, recharge) is drawn. */
export interface ShieldBarData {
  part: SpecPart
  images: (bitmap: string) => (CanvasImageSource & { width: number; height: number }) | null | undefined
  size: (bitmap: string) => [number, number] | null
}

const masks = new WeakMap<HTMLImageElement, { solid: CanvasImageSource; hex: CanvasImageSource }>()
/**
 * quadMasks: the quad's two masks, built once from its alpha: `solid` (the alpha times
 * SHIELD_QUAD_SHAPE_GAIN, stopped at the inner bar's outline: the bar's shape) and `hex` (the raw
 * alpha in white: the hex pattern). Where a canvas cannot be read both are the bitmap itself.
 */
export function quadMasks(img: HTMLImageElement): { solid: CanvasImageSource; hex: CanvasImageSource } {
  const hit = masks.get(img)
  if (hit) return hit
  let out: { solid: CanvasImageSource; hex: CanvasImageSource } = { solid: img, hex: img }
  try {
    const make = (scale: number): HTMLCanvasElement | null => {
      const c = document.createElement('canvas'); c.width = SHIELD_QUAD_W; c.height = SHIELD_QUAD_H
      const g = c.getContext('2d', CPU_2D)
      if (!g) return null
      g.drawImage(img, 0, 0, SHIELD_QUAD_W, SHIELD_QUAD_H)
      const data = g.getImageData(0, 0, SHIELD_QUAD_W, SHIELD_QUAD_H)
      const px = data.data
      for (let i = 0; i < px.length; i += 4) { px[i] = 255; px[i + 1] = 255; px[i + 2] = 255; px[i + 3] = Math.min(255, px[i + 3] * scale) }
      g.putImageData(data, 0, 0)
      return c
    }
    const solid = make(SHIELD_QUAD_SHAPE_GAIN), hex = make(1)
    const s = solid?.getContext('2d', CPU_2D)
    if (s) {
      s.globalCompositeOperation = 'destination-in'
      s.beginPath()
      shieldQuadInnerPoints().forEach(([x, y], i) => (i === 0 ? s.moveTo(x, y) : s.lineTo(x, y)))
      s.closePath(); s.fillStyle = '#fff'; s.fill()
    }
    if (solid && hex) out = { solid, hex }
  } catch { /* keep the bitmap fallback */ }
  masks.set(img, out)
  return out
}

/**
 * shieldFillEdge: where the fill ends for a shield `value`, in the quad's units from its left. The
 * fill is the two-tone quad #c3b4302b on bitmap 43cb4f34 with Cur = the shield: it lights where the
 * bitmap's blue (its meter coordinate) is below the value, and that blue ramps left to right, read off
 * the decoded bitmap's middle row as (x - 18) / 903 (x 20: 2/255, 235: 62, 470: 128, 900: 248). So the
 * bar fills from the LEFT and drains toward it, as shields_broken_from_behind.mp4 shows (half a shield
 * lights the left half; the bar was drawn draining from both ends).
 */
export function shieldFillEdge(value: number): number {
  return 18 + 903 * Math.max(0, Math.min(1, value))
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
/**
 * linearLightOf: a canvas of sRGB-encoded light (a premultiplied pixel stores srgb(L), as the HUD
 * pass reads a light canvas) as linear RGB light, row-major; null where the canvas cannot be read.
 */
function linearLightOf(c: HTMLCanvasElement): Float32Array | null {
  const g = c.getContext('2d', CPU_2D)
  if (!g || typeof g.getImageData !== 'function' || !c.width || !c.height) return null
  const d = g.getImageData(0, 0, c.width, c.height).data
  const out = new Float32Array(c.width * c.height * 3)
  decodeLightPixels(d, out, shieldLightLutOn())
  return out
}

/**
 * decodeLightPixels: straight RGBA bytes of sRGB-encoded light (`getImageData`) as linear RGB into
 * `out`: each channel's stored (premultiplied) value is the straight color times alpha, decoded
 * with `toLinear`. With `table`, each (channel byte, alpha byte) pair is read from a table of the
 * same expression (`lightPairTable`): the same values without a pow per channel (FRAME-RATE.md
 * Round 2: the pow loop was 477 ms in 5 s of a recharge with UI Bloom on).
 */
export function decodeLightPixels(d: Uint8ClampedArray, out: Float32Array, table: boolean): void {
  if (table) {
    const t = lightPairTable()
    for (let i = 0, o = 0; i < d.length; i += 4, o += 3) {
      const a = d[i + 3]
      if (a === 0) continue
      out[o] = t[d[i] * 256 + a]; out[o + 1] = t[d[i + 1] * 256 + a]; out[o + 2] = t[d[i + 2] * 256 + a]
    }
    return
  }
  for (let i = 0, o = 0; i < d.length; i += 4, o += 3) {
    const a = d[i + 3] / 255
    if (a <= 0) continue
    // getImageData answers straight color; the stored (premultiplied) value is it times alpha.
    out[o] = toLinear((d[i] / 255) * a); out[o + 1] = toLinear((d[i + 1] / 255) * a); out[o + 2] = toLinear((d[i + 2] / 255) * a)
  }
}

/** toLinear((c / 255) * (a / 255)) for every channel byte c and alpha byte a, at index c * 256 + a; built at its first use. */
let lightPairs: Float64Array | null = null
function lightPairTable(): Float64Array {
  if (lightPairs) return lightPairs
  const t = new Float64Array(256 * 256)
  for (let c = 0; c < 256; c++) for (let a = 0; a < 256; a++) t[c * 256 + a] = toLinear((c / 255) * (a / 255))
  lightPairs = t
  return t
}

/** The bloom's source curve on 8-bit sRGB values, run in linear light (`model/shieldBloom`). */
const BLOOM_LUT = Uint8ClampedArray.from({ length: 256 }, (_, v) => Math.round(255 * toSrgb(shieldBloomSource(toLinear(v / 255)))))

/**
 * The region of the HUD canvas a frame of the screen paints into (canvas units): the bar and its
 * bloom's reach, widened to the glow while it shows and to the break burst while it plays.
 */
export function shieldScreenRegion(f: ShieldScreenFrame, dataAlert = false): CanvasRegion {
  const pad = 3 * SHIELD_BLOOM_BLUR[SHIELD_BLOOM_BLUR.length - 1]
  let x0 = SHIELD_SCREEN_X - pad, x1 = SHIELD_SCREEN_X + SHIELD_QUAD_W + pad
  let y0 = SHIELD_SCREEN_Y - pad, y1 = SHIELD_SCREEN_Y + SHIELD_QUAD_H + pad
  if (shieldGlowShown(f.state) && !dataAlert) {
    x0 = Math.min(x0, 1920 - SHIELD_GLOW_W); x1 = Math.max(x1, 1920 + SHIELD_GLOW_W)
    y0 = Math.min(y0, SHIELD_SCREEN_CENTER_Y + SHIELD_GLOW_BOTTOM_BELOW_CENTER - SHIELD_GLOW_H)
    const burst = shieldBurstAt(f.stateAgeMs)
    if (burst) {
      const w = SHIELD_BURST_W * burst.scaleX, h = SHIELD_BURST_H * burst.scaleY
      const cy = SHIELD_SCREEN_CENTER_Y - SHIELD_BURST_TOP_ABOVE_CENTER + SHIELD_BURST_H / 2 + burst.drop
      x0 = Math.min(x0, 1920 - w / 2); x1 = Math.max(x1, 1920 + w / 2)
      y0 = Math.min(y0, cy - h / 2); y1 = Math.max(y1, cy + h / 2)
    }
  }
  // Never wider than the canvas plus the warp's pull at the edges.
  x0 = Math.max(x0, -200); x1 = Math.min(x1, 3840 + 200); y0 = Math.max(y0, -400); y1 = Math.min(y1, 2160)
  return { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0) }
}

/**
 * paintShieldScreen: paint frame `f` flat onto `ctx`, whose origin is the HUD canvas point
 * (`at.x`, `at.y`) at `k` pixels a canvas unit (`ctx` is the size of `at` times `k`).
 */
export function paintShieldScreen(ctx: CanvasRenderingContext2D, art: ShieldScreenArt, f: ShieldScreenFrame, inks: ShieldInks, at: CanvasRegion, k: number): void {
  const ox = (SHIELD_SCREEN_X - at.x) * k, oy = (SHIELD_SCREEN_Y - at.y) * k
  const placement = { ox, oy, u: k, cx: SHIELD_QUAD_CENTER, barH: SHIELD_QUAD_H }
  // The empty-shield glow, under the bar (unless it is the data's light).
  if (!art.dataAlert) paintShieldGlow(ctx, art.alert, placement, f.state)
  const pw = Math.max(1, Math.round(SHIELD_QUAD_W * k)), ph = Math.max(1, Math.round(SHIELD_QUAD_H * k))
  // From the screen's data in every state. The screen has no low-shield state (its states key on
  // recharging, empty, disabled and #d3315127; no expression reads a threshold), so a low shield is
  // the bar's own blue, shorter. Before, a low shield took a hand-picked red (#ff4b3e, its deep end
  // 65 %) at 45-90 % over the track, then desaturated to 0.55 (`saturate`): the washed red.
  const fromData = art.bar ? barFromData(art.bar, f, pw, ph) : null
  const bar = fromData?.cover ?? handBar(art, f, inks, pw, ph)
  // The bar's light past its coverage (sRGB-encoded light, `encodeLightRgb`), for the canvas add
  // and the bloom's source.
  // Made only when something reads it (the bloom's source, the canvas add without a HUD pass).
  let lightCanvas: HTMLCanvasElement | null | undefined
  const lightCanvasOf = (): HTMLCanvasElement | null => {
    if (lightCanvas !== undefined) return lightCanvas
    lightCanvas = null
    if (fromData?.lit) {
      const lc = document.createElement('canvas')
      lc.width = fromData.w; lc.height = fromData.h
      const lg = lc.getContext('2d', CPU_2D)
      const img = lg && typeof lg.createImageData === 'function' ? lg.createImageData(fromData.w, fromData.h) : null
      if (lg && img && encodeLightRgb(fromData.light, img.data)) { lg.putImageData(img, 0, 0); lightCanvas = lc }
    }
    return lightCanvas
  }
  // The bloom reads the bar before its saturation (the old filter's order: bloom, then saturate),
  // the whole bar: its covering layer with its light added, as the bar canvas held it before the
  // light went to the HUD pass.
  const bloomSourceOf = (): HTMLCanvasElement => {
    const lc = lightCanvasOf()
    if (!lc) return bar
    const s = document.createElement('canvas')
    s.width = bar.width; s.height = bar.height
    const sg = s.getContext('2d', CPU_2D)
    if (sg) { sg.drawImage(bar, 0, 0); sg.globalCompositeOperation = 'lighter'; sg.drawImage(lc, 0, 0, bar.width, bar.height) }
    return s
  }
  // With the `shieldBloomGpu` knob, the bloom on the shield GPU context, handed to the light raster
  // as a texture (only the data's bar, whose light goes to the HUD pass; FRAME-RATE.md section 10).
  const bloomPad = Math.ceil(3 * SHIELD_BLOOM_BLUR[SHIELD_BLOOM_BLUR.length - 1] * k)
  const gpuBloom = f.bloom > 0 && fromData && art.lightOut && shieldBloomGpuOn()
    ? bloomLightGpu(bloomSourceOf, bloomPad, k, f.bloom, fromData, `${k}|${f.bloom}|${bloomPad}`)
    : null
  const glow = f.bloom > 0 && !gpuBloom ? bloomOf(bloomSourceOf(), k, f.bloom, !fromData) : null
  if (!fromData) saturate(bar, SHIELD_QUAD_SATURATION)
  ctx.drawImage(bar, ox, oy, SHIELD_QUAD_W * k, SHIELD_QUAD_H * k)
  // The bar's light and its bloom: to the HUD pass's linear light when there is one, else added on
  // the canvas ('lighter' on sRGB-encoded values, the live preview's approximation).
  if (fromData?.lit) {
    if (art.lightOut) art.lightOut({ at: { x: SHIELD_SCREEN_X, y: SHIELD_SCREEN_Y, w: SHIELD_QUAD_W, h: SHIELD_QUAD_H }, w: fromData.w, h: fromData.h, rgb: fromData.light })
    else {
      const lc = lightCanvasOf()
      if (lc) {
        ctx.save(); ctx.globalCompositeOperation = 'lighter'
        ctx.drawImage(lc, ox, oy, SHIELD_QUAD_W * k, SHIELD_QUAD_H * k)
        ctx.restore()
      }
    }
  }
  if (gpuBloom && art.lightOut) {
    const u = pw / SHIELD_QUAD_W
    art.lightOut({ at: { x: SHIELD_SCREEN_X - bloomPad / u, y: SHIELD_SCREEN_Y - bloomPad / u, w: gpuBloom.w / u, h: gpuBloom.h / u }, w: gpuBloom.w, h: gpuBloom.h, rgb: NO_RGB, tex: gpuBloom.tex })
  }
  if (glow) {
    const scale = (SHIELD_QUAD_W * k) / pw
    const bloomLight = art.lightOut ? linearLightOf(glow.canvas) : null
    if (art.lightOut && bloomLight) {
      // The bloom canvas holds sRGB-encoded light (its pixels srgb(L), summed by 'lighter'): its linear L.
      const u = pw / SHIELD_QUAD_W
      art.lightOut({ at: { x: SHIELD_SCREEN_X - glow.pad / u, y: SHIELD_SCREEN_Y - glow.pad / u, w: glow.canvas.width / u, h: glow.canvas.height / u }, w: glow.canvas.width, h: glow.canvas.height, rgb: bloomLight })
    } else {
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.drawImage(glow.canvas, ox - glow.pad * scale, oy - glow.pad * scale, glow.canvas.width * scale, glow.canvas.height * scale)
      ctx.restore()
    }
  }
  // The health strip, from the screen's data when it is there (its tint and blend the data's), and
  // the break burst, over the bar.
  const strip = art.bar && healthStripShown(f.state, f.health) ? healthFromData(art.bar, f.fraction, f.health, k) : null
  if (strip) {
    const box = healthStripBox(SHIELD_QUAD_CENTER, SHIELD_QUAD_H)
    // The group's box centered on the strip's place (the bitmap's own size, the same box).
    const at = { x: SHIELD_SCREEN_X + box.x + box.w / 2 - strip.gw / 2, y: SHIELD_SCREEN_Y + box.y + box.h / 2 - strip.gh / 2, w: strip.gw, h: strip.gh }
    ctx.drawImage(strip.cover, (at.x - SHIELD_SCREEN_X) * k + ox, (at.y - SHIELD_SCREEN_Y) * k + oy, at.w * k, at.h * k)
    if (strip.lit) {
      if (art.lightOut) art.lightOut({ at, w: strip.w, h: strip.h, rgb: strip.light })
      else {
        const lc = document.createElement('canvas')
        lc.width = strip.w; lc.height = strip.h
        const lg = lc.getContext('2d', CPU_2D)
        const img = lg && typeof lg.createImageData === 'function' ? lg.createImageData(strip.w, strip.h) : null
        if (lg && img && encodeLightRgb(strip.light, img.data)) {
          lg.putImageData(img, 0, 0)
          ctx.save(); ctx.globalCompositeOperation = 'lighter'
          ctx.drawImage(lc, (at.x - SHIELD_SCREEN_X) * k + ox, (at.y - SHIELD_SCREEN_Y) * k + oy, at.w * k, at.h * k)
          ctx.restore()
        }
      }
    }
  }
  const overArt = strip ? { ...art.alert, health: undefined } : art.alert
  paintShieldOver(ctx, art.dataAlert ? { health: overArt.health } : overArt, placement, f.state, f.stateAgeMs, f.health)
}

/**
 * healthFromData: the health strip's group (`shieldHealthQuads`, cusc 9299c419 #7d136844) rasterized
 * as the game's quad programs compute it, at `k` pixels a unit: its covering layer (the black backing,
 * sRGB-encoded at its alpha) and its linear light past it (the additive health fill and lost-health
 * band), split as the bar's (`splitCoverLight`). Null when nothing drew (bitmap still loading).
 */
/**
 * The last health strip rasterized from the data, kept while its inputs hold: the strip's quads
 * (`shieldHealthQuads`) read only the shield and the health, and its canvas only `k` (the HUD
 * Opacity is none of its inputs: the strip's group has no `hudopacity` binding), so a full or
 * damaged bar repaints nothing of it. One entry is enough: the strip shows in one state at a time,
 * and a state or value change rebuilds it in place.
 */
let healthCache: { key: string; part: SpecPart; frame: NonNullable<ReturnType<typeof healthFromData>> } | null = null

function healthFromData(data: ShieldBarData, shield: number, health: number, k: number): { cover: HTMLCanvasElement; light: Float32Array; w: number; h: number; gw: number; gh: number; lit: boolean } | null {
  const key = `${k}|${shield}|${health}|${hudOpacityContext()}`
  if (healthCache && healthCache.key === key && healthCache.part === data.part) return healthCache.frame
  const group = shieldHealthQuads(data.part, { shield, brokenAgeMs: null, health }, data.size)
  if (!group || group.quads.length === 0) return null
  const r = rasterizeQuadsBest(group.quads, data.images, { x: 0, y: 0, w: group.w, h: group.h }, k, 'health')
  const canvas = document.createElement('canvas')
  canvas.width = r.w; canvas.height = r.h
  const g = canvas.getContext('2d', CPU_2D)
  if (!g || typeof g.createImageData !== 'function') return null
  const covered = g.createImageData(r.w, r.h)
  const { light, anyCover: any, lit } = coverPixels(r.rgb, r.alpha, covered.data)
  if (!any) return null
  g.putImageData(covered, 0, 0)
  const frame = { cover: canvas, light, w: r.w, h: r.h, gw: group.w, gh: group.h, lit }
  healthCache = { key, part: data.part, frame }
  return frame
}

/**
 * saturate: `canvas`'s pixels through the CSS saturate(s) matrix (the W3C filter's, in sRGB
 * values), done on the pixels: a canvas `filter` is a Skia filter whose first use can stall the
 * view, so this painter uses plain draws only.
 */
function saturate(canvas: HTMLCanvasElement, s: number): void {
  const g = canvas.getContext('2d', CPU_2D)
  if (!g || typeof g.getImageData !== 'function' || !canvas.width || !canvas.height) return
  const img = g.getImageData(0, 0, canvas.width, canvas.height)
  const d = img.data
  const a = 0.213, b = 0.715, c = 0.072
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    const r = d[i], gr = d[i + 1], bl = d[i + 2]
    d[i] = (a + (1 - a) * s) * r + (b - b * s) * gr + (c - c * s) * bl
    d[i + 1] = (a - a * s) * r + (b + (1 - b) * s) * gr + (c - c * s) * bl
    d[i + 2] = (a - a * s) * r + (b - b * s) * gr + (c + (1 - c) * s) * bl
  }
  g.putImageData(img, 0, 0)
}

/**
 * blurByScale: `src` blurred by drawing it small and back (the canvas's filtered resampling), to a
 * standard deviation near `sd` pixels: a shrink by about 2.45 sd averages over a box whose
 * deviation is that. INFERRED stand-in for a Gaussian (the bloom's blur sizes are inferred anyway).
 */
function blurByScale(src: HTMLCanvasElement, sd: number): HTMLCanvasElement {
  const f = Math.max(1, 2.45 * sd)
  const small = document.createElement('canvas')
  small.width = Math.max(1, Math.round(src.width / f)); small.height = Math.max(1, Math.round(src.height / f))
  const s = small.getContext('2d', CPU_2D)
  const out = document.createElement('canvas')
  out.width = src.width; out.height = src.height
  const o = out.getContext('2d', CPU_2D)
  if (!s || !o) return src
  s.imageSmoothingEnabled = true; s.imageSmoothingQuality = 'high'
  s.drawImage(src, 0, 0, small.width, small.height)
  o.imageSmoothingEnabled = true; o.imageSmoothingQuality = 'high'
  o.drawImage(small, 0, 0, out.width, out.height)
  return out
}

/**
 * bloomOf: the screen's bloom of the bar (`model/shieldBloom`): the bright part of each channel,
 * blurred at the three sizes, summed with their weights times `intensity`, saturated as the bar
 * is; a canvas `pad` pixels larger than `bar` on every side, to be added over it.
 */
/**
 * The last bloom built off `bar`, kept while its inputs hold: the blur stack (three shrinks and
 * upscales of the bar plus the LUT pass) is a function only of the bar's pixels, its density and
 * the intensity, and the bar is rebuilt (`barFromData`) only when its own inputs change. A steady
 * broken or recharging bar paid it on every frame (about 0.2 ms).
 */
let bloomCache: { key: string; bar: HTMLCanvasElement; out: NonNullable<ReturnType<typeof bloomOf>> } | null = null

function bloomOf(bar: HTMLCanvasElement, unitPx: number, intensity: number, desaturate: boolean): { canvas: HTMLCanvasElement; pad: number } | null {
  const pad = Math.ceil(3 * SHIELD_BLOOM_BLUR[SHIELD_BLOOM_BLUR.length - 1] * unitPx)
  const key = `${bar.width}x${bar.height}|${unitPx}|${intensity}|${desaturate ? 1 : 0}|${pad}`
  if (bloomCache && bloomCache.key === key && bloomCache.bar === bar) return bloomCache.out
  const hi = document.createElement('canvas')
  hi.width = bar.width + 2 * pad; hi.height = bar.height + 2 * pad
  const h = hi.getContext('2d', CPU_2D)
  if (!h || typeof h.getImageData !== 'function') return null
  h.drawImage(bar, pad, pad)
  const pixels = h.getImageData(0, 0, hi.width, hi.height)
  const d = pixels.data
  for (let i = 0; i < d.length; i += 4) { d[i] = BLOOM_LUT[d[i]]; d[i + 1] = BLOOM_LUT[d[i + 1]]; d[i + 2] = BLOOM_LUT[d[i + 2]] }
  h.putImageData(pixels, 0, 0)
  const sum = document.createElement('canvas')
  sum.width = hi.width; sum.height = hi.height
  const g = sum.getContext('2d', CPU_2D)
  if (!g) return null
  g.globalCompositeOperation = 'lighter'
  SHIELD_BLOOM_BLUR.forEach((sd, i) => {
    g.globalAlpha = Math.min(1, intensity * SHIELD_BLOOM_LAYERS[i])
    g.drawImage(blurByScale(hi, sd * unitPx), 0, 0)
  })
  if (desaturate) saturate(sum, SHIELD_QUAD_SATURATION)
  const out = { canvas: sum, pad }
  bloomCache = { key, bar, out }
  return out
}

const shiftMat = (m: Mat, dx: number, dy: number): Mat => [m[0], m[1], m[2], m[3], m[4] + dx, m[5] + dy]

/** The last bar painted from the data, kept while its inputs hold (a paused or steady bar is not rasterized again). */
/** The bar from the data: its covering layer, and its linear light past that coverage. */
interface BarFrame { cover: HTMLCanvasElement; light: Float32Array; w: number; h: number; lit: boolean }
let barCache: { key: string; part: SpecPart; frame: BarFrame } | null = null

/**
 * splitCoverLight: a composite (premultiplied linear `rgb`, coverage `alpha`) as the HUD pass takes
 * it (`hudLight3d`: the scene kept by 1 - a under the covering layer's color, then light added, in
 * linear light): the covering layer's straight linear color min(P, A) / A at alpha A, and the light
 * past it P - min(P, A). Together they give scene (1 - A) + P exactly, the game's UI composite
 * (shbc f41d7c88: scene x (1 - ui.a) + ui.rgb, in linear light).
 */
export function splitCoverLight(rgb: Float32Array, alpha: Float32Array): { color: Float32Array; light: Float32Array } {
  const color = new Float32Array(rgb.length), light = new Float32Array(rgb.length)
  for (let i = 0; i < alpha.length; i++) {
    const A = Math.min(1, alpha[i])
    for (let ch = 0; ch < 3; ch++) {
      const P = rgb[i * 3 + ch], n = Math.min(P, A)
      light[i * 3 + ch] = P - n
      color[i * 3 + ch] = A > 0 ? n / A : 0
    }
  }
  return { color, light }
}

/**
 * coverPixels: `splitCoverLight` and the covering layer's 8-bit encode in one pass (FRAME-RATE.md
 * Round 2): the same values (the color rounded to float32 as `splitCoverLight` stores it, then
 * `srgb8Steps`, the same byte as `srgb8`), without the color array, the second loop or a pow per
 * channel, and a clear pixel (no coverage, no light) written at once. Before, the split and a pow
 * per channel were 64% of the shield paint during a recharge. `out` takes the straight RGBA; `light` is the light past the cover (as `splitCoverLight`'s).
 * `anyRgb`: some channel of `rgb` above 0 (the bar's test); `anyCover`: some pixel with coverage or
 * red light (the health strip's); `lit`: some light past the cover.
 */
export function coverPixels(rgb: Float32Array, alpha: Float32Array, out: Uint8ClampedArray): { light: Float32Array; anyRgb: boolean; anyCover: boolean; lit: boolean } {
  const light = new Float32Array(rgb.length)
  let anyRgb = false, anyCover = false, lit = false
  for (let i = 0; i < alpha.length; i++) {
    const o = i * 4, j = i * 3
    const a = alpha[i]
    const P0 = rgb[j], P1 = rgb[j + 1], P2 = rgb[j + 2]
    if (a > 0 || P0 > 0) anyCover = true
    // A clear pixel (most of the raster): color 0 and alpha 0, the light P - min(P, A) = 0 (the array's own zero).
    if (a === 0 && P0 === 0 && P1 === 0 && P2 === 0) { out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0; continue }
    const A = Math.min(1, a)
    for (let ch = 0; ch < 3; ch++) {
      const P = rgb[j + ch], n = Math.min(P, A)
      light[j + ch] = P - n
      out[o + ch] = srgb8Steps(A > 0 ? Math.fround(n / A) : 0)
      if (P > 0) anyRgb = true
      if (light[j + ch] > 0) lit = true
    }
    out[o + 3] = Math.round(255 * A)
  }
  return { light, anyRgb, anyCover, lit }
}

/**
 * The last hand-made bar (the screen's data is absent), kept while its inputs hold: every pixel is
 * a function only of the frame's drawn values, the inks and its size (the masks and the chase art
 * are the same objects every frame). A HUD set without the quad would otherwise repaint it at every
 * frame that `ShieldScreen3d`'s key does not hold (the bloom's fall, the flash).
 */
let handBarCache: { key: string; canvas: HTMLCanvasElement } | null = null
/** What reaches the hand-made bar's pixels (nothing else: the quad's masks and the chase art are module constants). */
function handBarKey(f: ShieldScreenFrame, inks: ShieldInks): string {
  return `${f.fraction}|${f.chase}|${f.state}|${f.flash}|${inks.track}|${inks.main}|${inks.deep}|${inks.rim}`
}
/** handBar: the hand-made bar of `f` at `pw` x `ph`, repainted only when its inputs changed. */
function handBar(art: ShieldScreenArt, f: ShieldScreenFrame, inks: ShieldInks, pw: number, ph: number): HTMLCanvasElement {
  const key = `${pw}x${ph}|${handBarKey(f, inks)}`
  if (handBarCache && handBarCache.key === key) return handBarCache.canvas
  const bar = document.createElement('canvas')
  bar.width = pw; bar.height = ph
  const b = bar.getContext('2d', CPU_2D)
  if (b) {
    const low = f.state === 'low'
    const u = pw / SHIELD_QUAD_W
    b.fillStyle = inks.track; b.fillRect(0, 0, pw, ph)
    // The empty frame: the game's broken state draws no hex over it (its flash is the outline,
    // #b45421c1 on bitmap 6a4c867b, not drawn yet).
    const fillEnd = shieldFillEdge(f.fraction)
    const half = SHIELD_QUAD_HALF * Math.max(0, Math.min(1, f.fraction))
    if (half > 0) {
      const grad = b.createLinearGradient(0, 0, pw, 0)
      grad.addColorStop(0, inks.deep); grad.addColorStop(0.5, inks.main); grad.addColorStop(1, inks.deep)
      b.save()
      b.beginPath(); b.rect(0, 0, fillEnd * u, ph); b.clip()
      b.globalAlpha = low ? 0.45 + 0.45 * f.flash : SHIELD_QUAD_FILL_OPACITY
      b.fillStyle = grad; b.fillRect(0, 0, pw, ph)
      b.globalAlpha = SHIELD_QUAD_HEX_OPACITY
      drawImageFiltered(b, quadMasks(art.quad).hex as HTMLCanvasElement, 0, 0, pw, ph)
      b.restore()
      if (f.state === 'recharging' && half < SHIELD_QUAD_HALF) {
        b.save()
        b.globalAlpha = 0.9; b.strokeStyle = inks.rim; b.lineWidth = Math.max(1, 2 * u)
        b.beginPath()
        b.moveTo(fillEnd * u, 0); b.lineTo(fillEnd * u, ph)
        b.stroke()
        b.restore()
      }
    }
    // The chase band: the shield just lost, from the fill's end to the lagging value, additive.
    const chaseEnd = shieldFillEdge(f.chase)
    if (f.chase > f.fraction && chaseEnd > fillEnd) {
      b.save()
      b.globalCompositeOperation = 'lighter'
      b.beginPath()
      b.rect(fillEnd * u, 0, (chaseEnd - fillEnd) * u, ph)
      b.clip()
      if (art.chase) drawImageFiltered(b, tintedChase(art.chase) as HTMLCanvasElement, 0, SHIELD_QUAD_CHASE_Y * u, pw, SHIELD_QUAD_CHASE_H * u)
      else { b.fillStyle = SHIELD_CHASE_INK; b.fillRect(0, 0, pw, ph) }
      b.restore()
    }
    // The bar's shape.
    b.globalCompositeOperation = 'destination-in'
    drawImageFiltered(b, quadMasks(art.quad).solid as HTMLCanvasElement, 0, 0, pw, ph)
    b.globalCompositeOperation = 'source-over'
  }
  handBarCache = { key, canvas: bar }
  return bar
}
/**
 * barFromData: the bar's group (`shieldBarQuads`, cusc 9299c419 #cd9666b3) rasterized as the game's
 * quad programs compute it (`rasterizeQuads`) on a `pw` x `ph` canvas of the 940 x 80 quad, the
 * group's box centered on it (INFERRED, the placement the old bar had). The data gives every color:
 * the track (#0e5237f3, 43cb4f34, tint 0.204 grey times the group's #835c0245, opacity 0.75, normal
 * blend), the fill (the cmask container #affb1637: its additive quads eb9e8b3b, 56fd7021 tiled and
 * f27e26a5, through the cmask #c3b4302b whose Cur is the shield, their tint the group's lerped toward
 * white by the not-recharging state), the fill's glow (#882448f4, 50ed0002), the chase band
 * (#054edaea, 1a61d06e, its own tint (1, 0.506, 0.506), between the shield and the lagging shield),
 * the empty state's frame flash (#b45421c1) and the recharge layers. Composited in linear light and
 * split (`splitCoverLight`) into the covering layer (sRGB-encoded at its alpha) and the light past it,
 * which goes to the HUD pass's linear light (`ShieldScreenArt.lightOut`). Null when no quad drew
 * (bitmaps still loading).
 */
function barFromData(data: ShieldBarData, f: ShieldScreenFrame, pw: number, ph: number): BarFrame | null {
  const moving = f.state === 'broken' || f.state === 'recharging'
  const group = shieldBarQuads(data.part, { shield: f.fraction, brokenAgeMs: f.state === 'broken' ? f.stateAgeMs : null, chase: f.chase, recharging: f.state === 'recharging' }, data.size)
  if (!group || group.quads.length === 0) return null
  const loaded = [...new Set(group.quads.flatMap((q) => [q.bitmap, ...(q.clip ?? []).map((c) => c.bitmap)]))].map((b) => (data.images(b) ? 1 : 0)).join('')
  const key = `${pw}x${ph}|${f.fraction}|${f.chase}|${f.state}|${moving ? Math.round(f.stateAgeMs) : ''}|${loaded}|${hudOpacityContext()}`
  if (barCache && barCache.key === key && barCache.part === data.part) return barCache.frame
  const r = rasterizeQuadsBest(barQuadsOnQuad(group), data.images, { x: 0, y: 0, w: SHIELD_QUAD_W, h: SHIELD_QUAD_H }, pw / SHIELD_QUAD_W, 'bar')
  const canvas = document.createElement('canvas')
  canvas.width = r.w; canvas.height = r.h
  const g = canvas.getContext('2d', CPU_2D)
  if (!g || typeof g.createImageData !== 'function') return null
  const covered = g.createImageData(r.w, r.h)
  const { light, anyRgb: any, lit } = coverPixels(r.rgb, r.alpha, covered.data)
  if (!any) return null
  g.putImageData(covered, 0, 0)
  const frame = { cover: canvas, light, w: r.w, h: r.h, lit }
  // A GPU raster still behind its inputs (async readback) is shown but never kept for them.
  if (!r.behind) barCache = { key, part: data.part, frame }
  return frame
}

/** barQuadsOnQuad: the group's quads (and their cmasks) moved onto the 940 x 80 quad, the group's box centered on it. */
export function barQuadsOnQuad(group: { quads: ShieldLightQuad[]; w: number; h: number }): ShieldLightQuad[] {
  const dx = SHIELD_QUAD_CENTER - group.w / 2, dy = SHIELD_QUAD_H / 2 - group.h / 2
  const clips = new Map<readonly ShieldLightQuad[], ShieldLightQuad[]>()
  return group.quads.map((q) => {
    let clip = q.clip ? clips.get(q.clip) : undefined
    if (q.clip && !clip) { clip = q.clip.map((c) => ({ ...c, m: shiftMat(c.m, dx, dy) })); clips.set(q.clip, clip) }
    return { ...q, m: shiftMat(q.m, dx, dy), ...(clip ? { clip } : {}) }
  })
}
