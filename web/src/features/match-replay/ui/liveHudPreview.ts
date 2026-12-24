// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * liveHudPreview.ts — a look tool, not part of the app: bundled on its own and run in the running
 * app's page (tools/live-scene.mjs), it draws the warped shield screen (`shieldScreenPaint` through
 * the served `HUD_WARP_SHIELD_NAME` warp) over the HUD of the build that is running, from the state the running shield
 * bar shows on its element (`data-shield-state`, `aria-valuenow`), and hides that bar while it
 * runs. `window.__it3dHudPreview.stop()` removes it and shows the running bar again. Whatever a
 * build without these changes draws stays as it is; nothing is stored.
 */
import { HUD_WARP_MODE_NAME, HUD_WARP_SHIELD_NAME, servedHudWarp } from '../model/hudWarp'
import { resolveToken } from '@/lib/accessibility/resolveToken'
import { tintedIconCanvas } from '../layers/replayDraw'
import { ensureHudFonts } from './hudFonts'
import { paintScoreBar, scoreBarRegion, type ScoreSide } from './scoreBarPaint'
import { SHIELD_CHASE_URL, SHIELD_QUAD_URL, type ShieldHudState } from '../model/shieldHud'
import { HEALTH_BAR_URL, HEALTH_BAR_W, SHIELD_BURST_URL, SHIELD_GLOW_URL } from '../model/shieldAlert'
import { shieldBloomIntensity } from '../model/shieldBloom'
import { alertArtOf } from './shieldAlertPaint'
import { paintShieldScreen, shieldInks, shieldScreenRegion } from './shieldScreenPaint'
import { canvasUnitPx, CPU_2D, paintWarped } from './hudWarpPaint'
import { ensureReticleScreens, hudScreenPart, servedBitmapSize } from '../model/reticleScreens'
import { SHIELD_SCREEN } from '../model/shieldScreen'
import { reticleImage } from './reticleImages'
import { cachedClientSize } from './ReplayHud3d'

interface Preview { stop: () => void; state: () => unknown }

const load = (url: string) => new Promise<HTMLImageElement | undefined>((resolve) => {
  const img = new Image()
  img.onload = () => resolve(img)
  img.onerror = () => resolve(undefined)
  img.src = url
})

export async function startHudPreview(opts: { bloom?: boolean; state?: ShieldHudState; fraction?: number; health?: number | null; stateAgeMs?: number; chase?: number } = {}): Promise<string> {
  const w = window as unknown as { __it3dHudPreview?: Preview }
  w.__it3dHudPreview?.stop()
  const [quad, chaseImg, glow, burst, healthImg] = await Promise.all([SHIELD_QUAD_URL, SHIELD_CHASE_URL, SHIELD_GLOW_URL, SHIELD_BURST_URL, HEALTH_BAR_URL].map(load))
  if (!quad) return 'no shield quad bitmap'
  // The screen's data, from which the bar is drawn (the hand-made bar without it).
  await ensureReticleScreens().catch(() => undefined)
  const part = hudScreenPart(SHIELD_SCREEN)
  const barData = part ? { part, images: reticleImage, size: servedBitmapSize } : undefined
  const canvas = document.createElement('canvas')
  canvas.dataset.hudPreview = 'shield'
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '5' })
  let host: HTMLElement | null = null
  let hidden: HTMLElement | null = null
  let since = performance.now(), lastState = ''
  let raf = 0
  let last: unknown = null
  // The alert's art is a function of the loaded bitmaps only: once per run, not per tick.
  const alert = alertArtOf(glow, burst, healthImg)
  // The flat canvas is kept: its size (even to the same value) clears it and its context.
  const flat = document.createElement('canvas')
  const tick = () => {
    raf = requestAnimationFrame(tick)
    const bar = document.querySelector<HTMLElement>('[data-shield-state]:not([data-shield-screen])')
    const holder = bar?.closest<HTMLElement>('div[style*="translateX"]') ?? bar?.parentElement ?? null
    if (!bar || !holder) { canvas.style.display = 'none'; return }
    canvas.style.display = ''
    // The HUD root: the nearest ancestor filling the view.
    const root = holder.parentElement
    if (root && host !== root) { host = root; root.appendChild(canvas) }
    if (hidden !== holder) { if (hidden) hidden.style.visibility = ''; hidden = holder; holder.style.visibility = 'hidden' }
    // A canvas just added to the page has not answered the observer yet: read its box directly
    // once (and prime the cache) before the first paint.
    if (canvas.width < 1) { const p = cachedClientSize(canvas); const d = window.devicePixelRatio || 1; canvas.width = Math.max(1, Math.round(p.w * d)); canvas.height = Math.max(1, Math.round(p.h * d)) }
    const state = (opts.state ?? bar.dataset.shieldState ?? 'full') as ShieldHudState
    const fraction = opts.fraction ?? Number(bar.getAttribute('aria-valuenow') ?? 100) / 100
    // A fixed age (past the break burst) for a still look, else the time since the state began.
    const age = opts.stateAgeMs ?? performance.now() - since
    const dpr = window.devicePixelRatio || 1
    // The view's box from the observer's cache, not a forced layout at every tick (`cachedClientSize`).
    const { w: vw, h: vh } = cachedClientSize(canvas)
    if (!vw || !vh) return
    // The running bar's health strip: its clip rect is 2 x healthStripHalf(health) = HEALTH_BAR_W x health wide.
    const healthRect = bar.querySelector('clipPath[id$="-health"] rect')
    // The running bar's chase band: its clip's second rect starts at center + half and is chaseHalf - half wide (quad units, half-width 470).
    const chaseRect = bar.querySelectorAll('clipPath[id$="-chase"] rect')[1]
    const chase = opts.chase ?? (chaseRect ? Math.min(1, fraction + Number(chaseRect.getAttribute('width')) / 470) : fraction)
    const health = opts.health !== undefined ? opts.health : healthRect ? Number(healthRect.getAttribute('width')) / HEALTH_BAR_W : null
    if (state !== lastState) { lastState = state; since = performance.now() }
    const W = Math.round(vw * dpr), H = Math.round(vh * dpr)
    if (canvas.width !== W) canvas.width = W
    if (canvas.height !== H) canvas.height = H
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)
    const flash = 0.5 + 0.5 * Math.cos((age / 666) * 2 * Math.PI)
    const frame = { fraction, chase, state, flash, stateAgeMs: age, health, bloom: opts.bloom === false ? 0 : shieldBloomIntensity(state, age) }
    const region = shieldScreenRegion(frame)
    const k = Math.max(0.5, canvasUnitPx(vh, dpr))
    flat.width = Math.max(1, Math.ceil(region.w * k)); flat.height = Math.max(1, Math.ceil(region.h * k))
    const f = flat.getContext('2d', CPU_2D)
    if (!f) return
    const t0 = performance.now()
    // The screen's served warp; none (a HUD set without it): nothing drawn.
    const warp = servedHudWarp(HUD_WARP_SHIELD_NAME, vw, vh)
    if (!warp) return
    paintShieldScreen(f, { quad, chase: chaseImg, alert, bar: barData }, frame, shieldInks(state), region, flat.width / region.w)
    paintWarped(ctx, flat, region, warp, vw, vh, dpr)
    last = { state, fraction, region, ms: +(performance.now() - t0).toFixed(1), view: [vw, vh, dpr] }
  }
  raf = requestAnimationFrame(tick)
  w.__it3dHudPreview = {
    stop: () => { cancelAnimationFrame(raf); canvas.remove(); if (hidden) hidden.style.visibility = ''; delete w.__it3dHudPreview },
    state: () => last,
  }
  return 'started'
}

/**
 * startScorePreview: the warped score bar (`scoreBarPaint` through the served `HUD_WARP_MODE_NAME` warp) over the
 * running build's banner, read from its DOM (each `[data-score-bar]` side's number, its emblem's
 * mask image and team token; the clock's text), the fill as score / `target` (the mode's score to
 * win, CTF 3 by default). The running banner is hidden while it runs; `__it3dScorePreview.stop()`.
 */
export async function startScorePreview(opts: { target?: number } = {}): Promise<string> {
  const w = window as unknown as { __it3dScorePreview?: Preview }
  w.__it3dScorePreview?.stop()
  await ensureHudFonts()
  // The warp comes with the HUD set's screens file.
  await ensureReticleScreens().catch(() => undefined)
  const banner = document.querySelector<HTMLElement>('[data-map-inset="bottom"]')
  if (!banner) return 'no score banner'
  const host = banner.parentElement
  if (!host) return 'no host'
  const canvas = document.createElement('canvas')
  canvas.dataset.hudPreview = 'score'
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '5' })
  host.appendChild(canvas)
  banner.style.visibility = 'hidden'
  // A canvas just added to the page has not answered the observer yet: read its box directly
  // once (and prime the cache) before the first paint.
  { const p = cachedClientSize(canvas); const d = window.devicePixelRatio || 1; canvas.width = Math.max(1, Math.round(p.w * d)); canvas.height = Math.max(1, Math.round(p.h * d)) }
  const emblems = new Map<string, HTMLImageElement>()
  const emblemOf = (url: string | null) => {
    if (!url) return null
    let img = emblems.get(url)
    if (!img) { img = new Image(); img.src = url; emblems.set(url, img) }
    return img.complete && img.naturalWidth > 0 ? img : null
  }
  const target = opts.target ?? 3
  let raf = 0, last: unknown = null
  // The flat canvas is kept: its size (even to the same value) clears it and its context.
  const flat = document.createElement('canvas')
  const tick = () => {
    raf = requestAnimationFrame(tick)
    const sides = [...banner.querySelectorAll<HTMLElement>('[data-score-bar]')].map((el): ScoreSide => {
      const team = el.dataset.scoreBar as 'team-ally' | 'team-enemy'
      const color = resolveToken(team)
      const score = Number([...el.querySelectorAll('span')].map((s) => s.textContent ?? '').find((s) => /^\d+$/.test(s)) ?? 0)
      const mask = [...el.querySelectorAll<HTMLElement>('span')].map((s) => s.style.maskImage || s.style.getPropertyValue('-webkit-mask-image')).find((m) => m && m.includes('url('))
      const url = mask ? /url\("?([^")]+)"?\)/.exec(mask)?.[1] ?? null : null
      const img = emblemOf(url)
      return { score, part: Math.min(1, score / target), color, emblem: img ? tintedIconCanvas(img, color) : null }
    })
    const dpr = window.devicePixelRatio || 1
    // The view's box from the observer's cache, not a forced layout at every tick (`cachedClientSize`).
    const { w: vw, h: vh } = cachedClientSize(canvas)
    if (!vw || !vh) return
    const clock = banner.querySelector('[aria-label]:not([data-score-bar])')?.textContent ?? ''
    const W = Math.round(vw * dpr), H = Math.round(vh * dpr)
    if (canvas.width !== W) canvas.width = W
    if (canvas.height !== H) canvas.height = H
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)
    const region = scoreBarRegion()
    const k = Math.max(0.5, canvasUnitPx(vh, dpr))
    flat.width = Math.max(1, Math.ceil(region.w * k)); flat.height = Math.max(1, Math.ceil(region.h * k))
    const f = flat.getContext('2d', CPU_2D)
    if (!f) return
    const warp = servedHudWarp(HUD_WARP_MODE_NAME, vw, vh)
    if (!warp) return
    paintScoreBar(f, sides[0] ?? null, sides[1] ?? null, clock, region, flat.width / region.w)
    paintWarped(ctx, flat, region, warp, vw, vh, dpr)
    last = { sides: sides.map((s) => [s.score, s.part, s.color, !!s.emblem]), clock }
  }
  raf = requestAnimationFrame(tick)
  w.__it3dScorePreview = {
    stop: () => { cancelAnimationFrame(raf); canvas.remove(); banner.style.visibility = ''; delete w.__it3dScorePreview },
    state: () => last,
  }
  return 'started'
}

;(window as unknown as { __it3dStartHudPreview?: typeof startHudPreview }).__it3dStartHudPreview = startHudPreview
;(window as unknown as { __it3dStartScorePreview?: typeof startScorePreview }).__it3dStartScorePreview = startScorePreview
