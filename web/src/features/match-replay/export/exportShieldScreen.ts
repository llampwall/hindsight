// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * exportShieldScreen — the game's shield screen in a video frame, from the live HUD's own paint
 * (`ShieldScreen3d`): `paintShieldScreen` flat, bent through its served warp (`HUD_WARP_SHIELD_NAME`), its light quads by
 * `paintShieldLight`. On screen the 3D view's HUD pass (`hudLight3d`, slot 'shield') lays the
 * screen canvas as a covering layer and adds the light, in linear light. The export renders with
 * that pass suspended (its slots hold the SCREEN's live HUD, b5a3e44f), so the same composite is
 * done here on the frame's pixels: scene x (1 - a) + color x a, then + light (`coverOf`, `lightOf`).
 *
 * The bar's raster and the warp run on the CPU (`paintExact`, `paintWarpedCpu`, the references of the
 * GPU paths): a GPU readback can answer an older raster, and a video frame must carry its own.
 */
import { hudScreenPart, servedBitmapSize } from '../model/reticleScreens'
import { SHIELD_SCREEN, shieldLightQuads } from '../model/shieldScreen'
import { HUD_WARP_SHIELD_NAME, servedHudWarp } from '../model/hudWarp'
import { canvasUnitPx, CPU_2D, paintWarpedCpu } from '../ui/hudWarpPaint'
import { reticleImage } from '../ui/reticleImages'
import { paintExact, paintShieldLight, type ShieldExtraLight } from '../ui/shieldLightPaint'
import { paintShieldScreen, shieldInks, shieldScreenRegion, type ShieldScreenArt, type ShieldScreenFrame } from '../ui/shieldScreenPaint'

const srgb = (v: number) => { const c = v > 1 ? 1 : v < 0 ? 0 : v; return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055 }
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })

/**
 * compositeCoverLight: `cover` (the covering layer) then `light` (srgb(L), its alpha the
 * premultiplying share) over `frame`'s pixels in linear light, at `gain`, as `hudLight3d`'s
 * `coverOf` + `lightOf` with premultiplied textures. All three are the same size; `frame` is changed.
 */
export function compositeCoverLight(frame: Uint8ClampedArray, cover: Uint8ClampedArray | null, light: Uint8ClampedArray | null, gain: number): void {
  for (let o = 0; o < frame.length; o += 4) {
    const ca = cover ? Math.min(1, (cover[o + 3] / 255) * gain) : 0
    const la = light ? light[o + 3] / 255 : 0
    if (ca <= 0 && la <= 0) continue
    for (let i = 0; i < 3; i++) {
      let s = LINEAR[frame[o + i]]
      if (ca > 0 && cover) s = s * (1 - ca) + LINEAR[cover[o + i]] * ca
      if (la > 0 && light) {
        const e = (light[o + i] / 255) * la
        s += (e <= 0.04045 ? e / 12.92 : ((e + 0.055) / 1.055) ** 2.4) * gain
      }
      frame[o + i] = Math.round(255 * srgb(s))
    }
  }
}

/**
 * exportShieldScreen paints the shield screen over `ctx` (its current transform: logical units
 * times the frame's density, `view` in logical units). A HUD set without the screen's data draws
 * the screen canvas as it is (the live HUD shows its canvas then, `ShieldScreen3d`). Without the served
 * warp nothing is drawn, as on screen.
 */
export function exportShieldScreen(ctx: CanvasRenderingContext2D, view: { w: number; h: number }, f: ShieldScreenFrame, art: Pick<ShieldScreenArt, 'quad' | 'chase' | 'alert'>): void {
  const m = ctx.getTransform()
  const dpr = m.a || 1
  const vw = view.w, vh = view.h
  const W = Math.round(vw * dpr), H = Math.round(vh * dpr)
  if (W <= 0 || H <= 0) return
  const warp = servedHudWarp(HUD_WARP_SHIELD_NAME, vw, vh)
  if (!warp) return
  const part = hudScreenPart(SHIELD_SCREEN)
  const region = shieldScreenRegion(f, !!part)
  const unit = canvasUnitPx(vh, dpr)
  const k = Math.max(0.5, unit)
  const flat = document.createElement('canvas')
  flat.width = Math.max(1, Math.ceil(region.w * k)); flat.height = Math.max(1, Math.ceil(region.h * k))
  const fctx = flat.getContext('2d', CPU_2D)
  if (!fctx) return
  const barLight: ShieldExtraLight[] = []
  paintExact(() => paintShieldScreen(fctx, {
    quad: art.quad, chase: art.chase, alert: art.alert, dataAlert: !!part,
    bar: part ? { part, images: reticleImage, size: servedBitmapSize } : undefined,
    ...(part ? { lightOut: (l: ShieldExtraLight) => { barLight.push(l) } } : {}),
  }, f, shieldInks(f.state), region, flat.width / region.w))
  const screen = document.createElement('canvas')
  screen.width = W; screen.height = H
  const sctx = screen.getContext('2d', CPU_2D)
  if (!sctx) return
  paintWarpedCpu(sctx, flat, region, warp, vw, vh, dpr)
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  try {
    if (!part) { ctx.drawImage(screen, m.e, m.f); return }
    const light = document.createElement('canvas')
    const quads = shieldLightQuads(part, { shield: f.fraction, brokenAgeMs: f.state === 'broken' ? f.stateAgeMs : null }, servedBitmapSize)
    const lit = paintShieldLight(light, quads, reticleImage, vw, vh, dpr, unit, barLight)
    const x = Math.round(m.e), y = Math.round(m.f)
    const out = ctx.getImageData(x, y, W, H)
    const cover = sctx.getImageData(0, 0, W, H).data
    const lightPx = lit && light.width === W && light.height === H ? light.getContext('2d')?.getImageData(0, 0, W, H).data ?? null : null
    compositeCoverLight(out.data, cover, lightPx, 1)
    ctx.putImageData(out, x, y)
  } finally {
    ctx.restore()
  }
}
