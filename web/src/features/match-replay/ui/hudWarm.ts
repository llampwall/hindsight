// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudWarm.ts — the sight screens painted once during the load, so a first scope-in builds nothing.
 *
 * A 2D canvas draws on the GPU too: the first paint of a new kind of draw (a transformed bitmap, a
 * gradient, a blend) has the GPU process build a program for it, and that build blocks every draw,
 * WebGL included, for up to seconds (the 8.4 s first-ADS freeze of the drawn SVG overlays,
 * 2026-12-01). The warm-up paints every sight screen the match's weapons can show, at each zoom level,
 * mid-transition and settled, with its light layer, into canvases the size of the view, then waits
 * for the GPU to take them (`createImageBitmap`). The programs are the GPU process's own, shared by
 * every canvas of the page, so the HUD's first real paint finds them built.
 */
import { gameReticleScale } from '../model/aimHud'
import { paintReticleScreen, reticlePrims, scopeScreenOf } from '../model/reticleScreens'
import { ensureReticleImages, reticleImage } from './reticleImages'
import { HUD_WARP_MODE_NAME, HUD_WARP_SHIELD_NAME, servedHudWarp, type HudWarp } from '../model/hudWarp'
import { hudWarpGpuReady, paintWarpedGpu, warmHudWarpGpu } from './hudWarpGpu'
import { canvasUnitPx } from './hudWarpPaint'
import { warmShieldLightGpu } from './shieldLightGpu'

/** warmSightScreens: paints the sight screens of weapon families `keys` once; resolves with the count painted. */
export async function warmSightScreens(keys: Iterable<string>, width: number, height: number): Promise<number> {
  await ensureReticleImages()
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return 0
  const canvas = document.createElement('canvas')
  const light = document.createElement('canvas')
  canvas.width = light.width = width
  canvas.height = light.height = height
  const ctx = canvas.getContext('2d')
  const lightCtx = light.getContext('2d')
  if (!ctx || !lightCtx) return 0
  let painted = 0
  for (const key of new Set(keys)) {
    const screen = scopeScreenOf(key)
    if (!screen) continue
    const mags = screen.weapon.mags ?? []
    const size = screen.weapon.magazine ?? 0
    for (let level = 1; level <= Math.max(1, mags.length); level++) {
      for (const amount of [0.5, 1]) {
        ctx.clearRect(0, 0, width, height)
        lightCtx.clearRect(0, 0, width, height)
        const prims = reticlePrims(screen, { aimCone: 0, bloomCone: 0, sight: { amount, level, mag: mags[level - 1] ?? 1 }, ammo: size > 0 ? { mag: size, size } : undefined })
        paintReticleScreen(ctx, prims, width / 2, height / 2, gameReticleScale(height), reticleImage, lightCtx)
        painted++
      }
    }
  }
  // The HUD warp's own WebGL program (`hudWarpGpu`, the shield and score bar screens): compiled,
  // linked and drawn once through each warp, and its copy onto a 2D canvas, before the match shows.
  // The warps are the served ones (`ensureReticleImages` above brought the file); a file without
  // them draws no warped screen, so there is nothing to warm.
  ctx.clearRect(0, 0, width, height)
  const shield = servedHudWarp(HUD_WARP_SHIELD_NAME, width, height)
  const mode = servedHudWarp(HUD_WARP_MODE_NAME, width, height)
  const warps = [shield, mode].filter((w): w is HudWarp => w !== null)
  let warped = warps.length > 0 && warmHudWarpGpu(ctx, warps, width, height)
  // The shield light's WebGL programs (`shieldLightGpu`) drawn once, and their canvas through the
  // warp once (its upload from a WebGL canvas), before the match shows.
  const lightLayer = warmShieldLightGpu(canvasUnitPx(height, 1))
  if (lightLayer && shield && hudWarpGpuReady()) warped = paintWarpedGpu(ctx, lightLayer, { x: 1600, y: 1900, w: 4, h: 4 }, shield, width, height, 1) || warped
  // Hand both canvases to the GPU and wait for it: their draws run, and their programs are built, now.
  if ((painted > 0 || warped) && typeof createImageBitmap === 'function') {
    const bitmaps = await Promise.all([createImageBitmap(canvas), createImageBitmap(light)])
    for (const b of bitmaps) b.close()
  }
  canvas.width = canvas.height = light.width = light.height = 0
  return painted
}
