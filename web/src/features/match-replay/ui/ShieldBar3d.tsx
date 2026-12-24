// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { ReplayScene3d } from '../scene3d/replayScene3d'
import { hudScreenPart, servedBitmapSize } from '../model/reticleScreens'
import { SHIELD_SCREEN, shieldLightQuads } from '../model/shieldScreen'
import { paintShieldLight, takeShieldRasterBehind, type ShieldExtraLight } from './shieldLightPaint'
import { reticleImage, reticleImagesGen } from './reticleImages'
import { tokenCssVar } from '@/lib/accessibility/semantic-tokens'
import { SHIELD_CHASE_INK, SHIELD_CHASE_URL, SHIELD_QUAD_URL, type ShieldHudState } from '../model/shieldHud'
import { shieldBarPath, shieldGlossPath, shieldStreakPaths, SHIELD_BAR_H, SHIELD_BAR_W, SHIELD_CENTER } from './shieldBarGeometry'
import { shieldBloomIntensity } from '../model/shieldBloom'
import { HEALTH_BAR_URL, SHIELD_BURST_URL, SHIELD_GLOW_URL } from '../model/shieldAlert'
import { HUD_WARP_SHIELD_NAME, onServedHudWarps, servedHudWarp, servedHudWarps, type HudWarp } from '../model/hudWarp'
import { alertArtOf, type ShieldAlertArt } from './shieldAlertPaint'
import { paintShieldScreen, shieldInks, shieldScreenRegion } from './shieldScreenPaint'
import { canvasUnitPx, CPU_2D, paintWarped } from './hudWarpPaint'
import { useReplay3dUiBloom } from '../settings/useReplay3dUiBloom'
import { frameColumn, frameRecorder, hudPaintEnd, hudPaintStart } from '../scene3d/frameRecord3d'
import { hudHoldOn, shieldSurfaceOn } from '../scene3d/perfToggles3d'
import { measureSince, now } from '../scene3d/perf3d'
import { shieldBarQuads, shieldHealthQuads } from '../model/shieldScreen'
import { healthStripBox, healthStripShown } from '../model/shieldAlert'
import { SHIELD_BLOOM_BLUR } from '../model/shieldBloom'
import { SHIELD_QUAD_CENTER, SHIELD_QUAD_H, SHIELD_QUAD_W } from './shieldBarGeometry'
import { barQuadsOnQuad, SHIELD_SCREEN_X, SHIELD_SCREEN_Y, type ShieldScreenFrame } from './shieldScreenPaint'
import { lightRegionOf } from './shieldLightPaint'
import type { CanvasRegion } from './hudWarpPaint'
import type { ShieldSurfaceLayer } from './shieldSurfaceGpu'
import type * as THREE from 'three'

/** The frame record's shield columns (`frameRecord3d`): paints that completed, and those whose GPU raster was behind. */
const RECORD_SHIELD_DONE = frameColumn('hudShieldDone')
const RECORD_SHIELD_BEHIND = frameColumn('hudShieldBehind')

/** A bitmap loaded once for every shield bar. */
function loadOnce(url: string): HTMLImageElement {
  const img = new Image()
  img.src = url
  return img
}
const quadImage = loadOnce(SHIELD_QUAD_URL)
const chaseImage = loadOnce(SHIELD_CHASE_URL)
const glowImage = loadOnce(SHIELD_GLOW_URL)
const burstImage = loadOnce(SHIELD_BURST_URL)
const healthImage = loadOnce(HEALTH_BAR_URL)
const ready = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0

/** useLoaded: re-render once `img` has loaded (a paused frame would otherwise stay without it). */
function useLoaded(img: HTMLImageElement): boolean {
  const [loaded, setLoaded] = useState(() => ready(img))
  useEffect(() => {
    if (loaded) return
    const onLoad = () => setLoaded(true)
    img.addEventListener('load', onLoad)
    if (ready(img)) setLoaded(true)
    return () => img.removeEventListener('load', onLoad)
  }, [img, loaded])
  return loaded
}

// The alert's art, recolored once per set of loaded bitmaps.
let alertArt: { key: string; art: ShieldAlertArt } | null = null
function alertArtNow(): ShieldAlertArt {
  const key = [glowImage, burstImage, healthImage].map((i) => (ready(i) ? 1 : 0)).join('')
  if (alertArt?.key !== key) alertArt = { key, art: alertArtOf(ready(glowImage) ? glowImage : undefined, ready(burstImage) ? burstImage : undefined, ready(healthImage) ? healthImage : undefined) }
  return alertArt.art
}

interface ShieldProps {
  fraction: number; state: ShieldHudState; flash: number; chase: number; label: string; health?: number | null; stateAgeMs?: number
  /** The 3D view, which adds the screen's additive light (`hudLight('shield')`), at `hudAlpha`. */
  sceneRef?: RefObject<ReplayScene3d | null>
  hudAlpha?: number
  /** Mounted during the load (`hudMountWarm`): paint `SHIELD_WARM_FRAMES` once, then the given state. */
  warm?: boolean
}

/**
 * The shield states painted once during the load (`ShieldScreen3d`'s `warm`): low (with its pulse),
 * broken (its burst and frame flash), recharging and damaged, each at an age inside its animation,
 * and the bloom they carry. Each is a new kind of draw for the bar's canvases at its first paint.
 */
export const SHIELD_WARM_FRAMES: readonly Pick<ShieldProps, 'fraction' | 'state' | 'flash' | 'chase' | 'health' | 'stateAgeMs'>[] = [
  { fraction: 0.2, state: 'low', flash: 0.5, chase: 0.3, health: 1, stateAgeMs: 150 },
  { fraction: 0, state: 'broken', flash: 0, chase: 0, health: 0.6, stateAgeMs: 100 },
  { fraction: 0.5, state: 'recharging', flash: 0, chase: 0.5, health: 1, stateAgeMs: 300 },
  { fraction: 0.7, state: 'damaged', flash: 0, chase: 0.9, health: 1, stateAgeMs: 50 },
]

/**
 * useShieldWarmStep: the warm frame to paint (an index into `SHIELD_WARM_FRAMES`), advanced one per
 * animation frame from the mount while `warm`; null once they are all painted, or without `warm`.
 */
export function useShieldWarmStep(warm: boolean): number | null {
  const [step, setStep] = useState<number | null>(() => (warm && SHIELD_WARM_FRAMES.length > 0 ? 0 : null))
  // The load report's `it3d:hud-shield-warm`: from the first warm state's paint to the last one's
  // (one state per animation frame, so it includes those frames' waits).
  const started = useRef<number | null>(null)
  useEffect(() => {
    if (step !== null && started.current === null) started.current = now()
    if (step === null && started.current !== null) {
      measureSince('hud-shield-warm', started.current, { states: SHIELD_WARM_FRAMES.length })
      started.current = -1
    }
    if (step === null || typeof requestAnimationFrame !== 'function') {
      if (step !== null) setStep(null)
      return
    }
    const id = requestAnimationFrame(() => setStep((s) => (s === null || s + 1 >= SHIELD_WARM_FRAMES.length ? null : s + 1)))
    return () => cancelAnimationFrame(id)
  }, [step])
  return step
}

/** The shield screen's data (the HUD set's `hud["9299c419"]`), null on a HUD set built before it. */
const shieldPart = () => hudScreenPart(SHIELD_SCREEN)
const bitmapImage = (bitmap: string) => reticleImage(bitmap)

const unionOf = (a: CanvasRegion, b: CanvasRegion): CanvasRegion => {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y)
  return { x: x0, y: y0, w: Math.max(a.x + a.w, b.x + b.w) - x0, h: Math.max(a.y + a.h, b.y + b.h) - y0 }
}

/**
 * shieldSurfaceOf: the `shieldSurface` knob's paint (FRAME-RATE.md section 6, the HUD branch): the
 * screen's data layers as `paintShieldScreen` and `paintShieldLight` draw them (the bar's group on the
 * 940 x 80 quad, the health strip's group centered in its box, the light quads in canvas units, the
 * bar's bloom), composed on the 3D view's own context into one surface (`composeShieldSurface`), so
 * the frame does no readback, no CPU split, no canvas and no upload. Null for a frame only the canvas
 * path draws (the hand-made bar, the drawn health art, a raster past the GPU's clip count): the
 * caller paints that frame on the canvas path.
 */
function shieldSurfaceOf(scene: ReplayScene3d, part: NonNullable<ReturnType<typeof shieldPart>>, f: ShieldScreenFrame, region: CanvasRegion, k: number, warp: HudWarp, vw: number, vh: number): THREE.Texture | null {
  const broken = f.state === 'broken' ? f.stateAgeMs : null
  const group = shieldBarQuads(part, { shield: f.fraction, brokenAgeMs: broken, chase: f.chase, recharging: f.state === 'recharging' }, servedBitmapSize)
  if (!group || group.quads.length === 0) return null
  const barQuads = barQuadsOnQuad(group)
  const barOrigin = { x: SHIELD_SCREEN_X, y: SHIELD_SCREEN_Y }
  const layers: ShieldSurfaceLayer[] = [{ quads: barQuads, origin: barOrigin }]
  if (healthStripShown(f.state, f.health)) {
    const strip = shieldHealthQuads(part, { shield: f.fraction, brokenAgeMs: null, health: f.health }, servedBitmapSize)
    if (!strip || strip.quads.length === 0) return null
    const box = healthStripBox(SHIELD_QUAD_CENTER, SHIELD_QUAD_H)
    layers.push({ quads: strip.quads, origin: { x: SHIELD_SCREEN_X + box.x + box.w / 2 - strip.w / 2, y: SHIELD_SCREEN_Y + box.y + box.h / 2 - strip.h / 2 } })
  }
  const light = shieldLightQuads(part, { shield: f.fraction, brokenAgeMs: broken }, servedBitmapSize)
  const lightAt = light.length ? lightRegionOf(light) : null
  if (light.length) layers.push({ quads: light, origin: { x: 0, y: 0 }, additive: true })
  const pw = Math.max(1, Math.round(SHIELD_QUAD_W * k))
  const bloom = f.bloom > 0
    ? { quads: barQuads, origin: barOrigin, w: SHIELD_QUAD_W, h: SHIELD_QUAD_H, kq: pw / SHIELD_QUAD_W, pad: Math.ceil(3 * SHIELD_BLOOM_BLUR[SHIELD_BLOOM_BLUR.length - 1] * k), unitPx: k, intensity: f.bloom }
    : null
  return scene.shieldSurface(lightAt ? unionOf(region, lightAt) : region, k, layers, bloom, bitmapImage, warp, vw, vh)
}

/** What one shield paint reads (`ShieldScreen3d`), before it is reduced to a key (`shieldPaintKey`). */
export interface ShieldPaintInputs {
  /** The canvas's CSS size, device pixel ratio and place on the page (the 3D pass lays the light over that box). */
  vw: number; vh: number; dpr: number; left: number; top: number
  fraction: number; chase: number; state: ShieldHudState; flash: number; stateAgeMs: number; health: number | null
  /** The bloom's intensity as painted (`shieldBloomIntensity`, 0 with UI bloom off). */
  bloom: number
  hudAlpha: number
  chaseReady: boolean
  /** The alert's art (`alertArtNow`): a new object whenever one of its bitmaps arrives. */
  alert: unknown
  /** The reticle bitmaps as loaded (`reticleImagesGen`): changes whenever one of them arrives or fails. */
  images: number
  /** The screen's data (the HUD set's part, kept while the served file is the same) and the 3D view. */
  part: unknown
  scene: unknown
  /** The served HUD warps (`servedHudWarps`, kept while the served file is the same). */
  warps: unknown
}

/**
 * shieldPaintKey: a paint's inputs reduced to what reaches its pixels, compared item by item
 * (`sameShieldPaint`); equal keys paint equal pixels, so `ShieldScreen3d` skips the paint. Before,
 * the whole screen was composited and warped pixel by pixel on the CPU at every render (13.6-15.4%
 * of the main thread in a fight, 2026-12-04 profiles). The film-time inputs enter where the picture
 * reads them, so every animation advances at the rate it did:
 *  - `stateAgeMs` while broken or recharging: the bar's frame flash and recharge layers
 *    (`barFromData`, which caches on the same rule), the break burst (`shieldBurstAt`, read only
 *    while broken: `shieldGlowShown`) and the light quads' `brokenAgeMs`. In the other states the
 *    age reaches the picture only through the bloom, which is in the key as its value;
 *  - `flash` while low: the fill's pulse is the only read of it (`paintShieldScreen`);
 *  - `fraction`, `chase`, `health`, `state` and the bloom as they are.
 */
export function shieldPaintKey(p: ShieldPaintInputs): readonly unknown[] {
  const aged = p.state === 'broken' || p.state === 'recharging'
  return [p.vw, p.vh, p.dpr, p.left, p.top, p.fraction, p.chase, p.state, p.state === 'low' ? p.flash : null, aged ? p.stateAgeMs : null, p.health, p.bloom, p.hudAlpha, p.chaseReady, p.alert, p.images, p.part, p.scene, p.warps]
}

/** sameShieldPaint: two keys of `shieldPaintKey` paint the same pixels. */
export function sameShieldPaint(a: readonly unknown[] | null, b: readonly unknown[]): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

/**
 * ShieldHud3d — the first-person shield bar: the game's shield screen on a canvas over the whole
 * view (`ShieldScreen3d`) once the game's quad bitmap has loaded, the hand-made bar before that
 * (a HUD set built before the quad). `legacyStyle` places the hand-made bar.
 */
export function ShieldHud3d(props: ShieldProps & { legacyStyle: CSSProperties }) {
  const quadReady = useLoaded(quadImage)
  if (quadReady) return <ShieldScreen3d {...props} />
  return <div style={props.legacyStyle}><ShieldBar3d {...props} /></div>
}

/**
 * ShieldScreen3d — the game's shield bar screen (`cusc 9299c419`) as the game draws it: painted
 * flat in its own units (`shieldScreenPaint`), then bent through the screen's HUD warp
 * (`HUD_WARP_SHIELD_NAME`, served; `hudWarpPaint`) onto a canvas over the whole view. The bend of the bar and
 * the curved reach of the empty-shield glow both come from the warp. The bloom follows the UI
 * Bloom setting (`useReplay3dUiBloom`, the game's default on).
 */
export function ShieldScreen3d(props: ShieldProps) {
  // During the load (`warm`), the states the opening frame does not show are painted first, one per
  // animation frame (each its own raster), then the opening frame's own state is painted back.
  const warmStep = useShieldWarmStep(props.warm === true)
  const shown = warmStep === null ? props : { ...props, ...SHIELD_WARM_FRAMES[warmStep] }
  const { fraction, state, flash, chase, label, health = null, stateAgeMs = 0, sceneRef, hudAlpha = 1 } = shown
  const ref = useRef<HTMLCanvasElement | null>(null)
  const lightRef = useRef<HTMLCanvasElement | null>(null)
  const [uiBloom] = useReplay3dUiBloom()
  const chaseReady = useLoaded(chaseImage)
  const glowReady = useLoaded(glowImage)
  const burstReady = useLoaded(burstImage)
  const healthReady = useLoaded(healthImage)
  const paintRef = useRef<() => void>(() => {})
  // The last complete paint's key (`shieldPaintKey`): null until a paint drew with every bitmap it asked for.
  const paintedRef = useRef<readonly unknown[] | null>(null)
  const flatRef = useRef<HTMLCanvasElement | null>(null)
  // The frame a repaint is queued for while a GPU composite is behind (`takeShieldRasterBehind`).
  const behindFrameRef = useRef(0)
  // The frame record times every paint (`frameRecord3d`, outside the frame loop's script time); the
  // `hudHold` diagnostic keeps the last completed paint and skips new ones (FRAME-RATE.md, Round 1).
  // The `shieldSurface` knob as the last paint saw it: a change repaints (the key does not hold it).
  const surfaceWasRef = useRef(false)
  paintRef.current = () => {
    const surface = shieldSurfaceOn()
    if (surface !== surfaceWasRef.current) { surfaceWasRef.current = surface; paintedRef.current = null }
    if (paintedRef.current && hudHoldOn()) return
    const t0 = hudPaintStart()
    try { paint() } finally { hudPaintEnd('shield', t0) }
  }
  const paint = () => {
    const canvas = ref.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    const vw = canvas.clientWidth, vh = canvas.clientHeight
    if (vw === 0 || vh === 0) return
    const box = canvas.getBoundingClientRect()
    const bloom = uiBloom ? shieldBloomIntensity(state, stateAgeMs) : 0
    // The empty-shield glow and the break burst: the screen's own additive quads as light, added
    // over the view in linear light by the 3D output pass (`hudLight3d`), when the HUD set carries
    // the screen and the 3D view takes light; else the drawn alert art.
    const part = sceneRef ? shieldPart() : null
    const barPart = part ?? shieldPart()
    const alert = alertArtNow()
    // A reticle bitmap that arrives (or fails) changes `reticleImagesGen`, so the paint after it draws
    // with it. Before, a paint that missed a bitmap was never kept, so a bitmap that never loads (a
    // failed or unserved one) repainted the whole screen at every render.
    const key = shieldPaintKey({ vw, vh, dpr, left: box.left, top: box.top, fraction, chase, state, flash, stateAgeMs, health, bloom, hudAlpha, chaseReady, alert, images: reticleImagesGen(), part: barPart, scene: sceneRef?.current ?? null, warps: servedHudWarps() })
    if (sameShieldPaint(paintedRef.current, key)) return
    paintedRef.current = null
    // The screen's warp (`cusc 9299c419` names e2d732b0), served with the HUD set. Without it (the
    // file has not arrived, or predates the warps) the screen is not drawn: never flat, never typed in.
    const warp = servedHudWarp(HUD_WARP_SHIELD_NAME, vw, vh)
    if (!warp) {
      canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
      if (sceneRef) sceneRef.current?.hudLight('shield', null, null, 0)
      paintedRef.current = key
      return
    }
    takeShieldRasterBehind()
    // The knob's path: the whole screen on the 3D view's own context (`shieldSurfaceOf`); a frame it
    // cannot draw goes on to the canvas path below, whose `hudLight` replaces the surface.
    const surfaceScene = part && shieldSurfaceOn() ? sceneRef?.current ?? null : null
    if (surfaceScene && part) {
      const sf = { fraction, chase, state, flash, stateAgeMs, health, bloom }
      const tex = shieldSurfaceOf(surfaceScene, part, sf, shieldScreenRegion(sf, true), Math.max(0.5, canvasUnitPx(vh, dpr)), warp, vw, vh)
      if (tex) {
        surfaceScene.hudLightSurface('shield', tex, canvas, hudAlpha)
        canvas.style.visibility = 'hidden'
        paintedRef.current = key
        if (frameRecorder.active) frameRecorder.add(RECORD_SHIELD_DONE, 1)
        return
      }
    }
    const images = bitmapImage
    const W = Math.round(vw * dpr), H = Math.round(vh * dpr)
    if (canvas.width !== W) canvas.width = W
    if (canvas.height !== H) canvas.height = H
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)
    const frame = { fraction, chase, state, flash, stateAgeMs, health, bloom }
    const dataAlert = !!part
    // The bar's light past its coverage goes to the same linear light pass (`splitCoverLight`).
    const barLight: ShieldExtraLight[] = []
    const region = shieldScreenRegion(frame, dataAlert)
    // Painted flat at the view's own pixel density (or finer), then warped. One canvas kept: setting
    // its size (even to the same value) clears it and its context, as a new canvas would be.
    const k = Math.max(0.5, canvasUnitPx(vh, dpr))
    const flat = flatRef.current ?? (flatRef.current = document.createElement('canvas'))
    flat.width = Math.max(1, Math.ceil(region.w * k)); flat.height = Math.max(1, Math.ceil(region.h * k))
    const f = flat.getContext('2d', CPU_2D)
    if (!f) return
    const bar = barPart ? { part: barPart, images, size: servedBitmapSize } : undefined
    const lightOut = part && sceneRef ? (l: ShieldExtraLight) => { barLight.push(l) } : undefined
    paintShieldScreen(f, { quad: quadImage, chase: chaseReady ? chaseImage : undefined, alert, dataAlert, bar, ...(lightOut ? { lightOut } : {}) }, frame, shieldInks(state), region, flat.width / region.w)
    paintWarped(ctx, flat, region, warp, vw, vh, dpr)
    // With the 3D view's HUD pass, the whole screen composites there as the game's UI surface: this
    // canvas is the slot's covering layer (scene x (1 - a) + color, in linear light) and the light is
    // added after it, so the canvas itself is hidden. Before, the canvas stayed over the 3D view and
    // covered the light already added there: the fill, chase band and health fill came out at
    // (1 - a) of their light (0.43 under the full bar's track), blended on sRGB values (the full bar's
    // middle over black: sRGB 143, 197, 218 against the game composite's 195, 226, 251).
    const scene = part ? sceneRef?.current ?? null : null
    if (part && scene) {
      const quads = shieldLightQuads(part, { shield: fraction, brokenAgeMs: state === 'broken' ? stateAgeMs : null }, servedBitmapSize)
      const light = lightRef.current ?? (lightRef.current = document.createElement('canvas'))
      // Painted (sized and cleared) even when nothing adds light: the slot still lays the cover.
      paintShieldLight(light, quads, images, vw, vh, dpr, canvasUnitPx(vh, dpr), barLight)
      scene.hudLight('shield', light, canvas, hudAlpha, canvas)
    } else if (part && sceneRef) sceneRef.current?.hudLight('shield', null, null, 0)
    canvas.style.visibility = scene ? 'hidden' : 'visible'
    // The bar's or the strip's GPU composite answered an older raster (its readback is asynchronous):
    // painted, but not kept, and painted again next frame until the raster of these inputs lands.
    if (takeShieldRasterBehind()) {
      if (frameRecorder.active) frameRecorder.add(RECORD_SHIELD_BEHIND, 1)
      if (!behindFrameRef.current && typeof requestAnimationFrame === 'function') {
        behindFrameRef.current = requestAnimationFrame(() => { behindFrameRef.current = 0; paintRef.current() })
      }
      return
    }
    paintedRef.current = key
    if (frameRecorder.active) frameRecorder.add(RECORD_SHIELD_DONE, 1)
  }
  useEffect(() => () => {
    if (behindFrameRef.current && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(behindFrameRef.current)
    behindFrameRef.current = 0
  }, [])
  useEffect(() => () => sceneRef?.current?.hudLight('shield', null, null, 0), [sceneRef])
  // The served warps arriving (or a rebuilt HUD set replacing them) repaint the screen.
  useEffect(() => onServedHudWarps(() => paintRef.current()), [])
  useEffect(() => paintRef.current())
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => paintRef.current())
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  void glowReady; void burstReady; void healthReady
  return <canvas ref={ref} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)} data-shield-state={state} data-shield-screen="game"
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
}

/**
 * ShieldBar3d — the hand-made first-person shield bar, drawn in a 1000 x SHIELD_BAR_H box until
 * the game's own quad is loaded (`ShieldHud3d`). The fill drains from both ends toward the
 * center, `low` turns the fill red and pulses it, `broken` leaves the empty glass with a pulsing
 * red alert, `recharging` marks the fill's growing edges, and right after a drop the bar carries
 * the chase band (`chase`, `shieldChaseAt`), additive over the fill. `flash` (0..1) is the pulse
 * of the moment (`shieldFlash`), so the drawing stays a function of the frame.
 */
export function ShieldBar3d({ fraction, state, flash, chase, label }: ShieldProps) {
  const id = `shield${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const W = SHIELD_BAR_W, H = SHIELD_BAR_H, cx = SHIELD_CENTER, hw = SHIELD_CENTER
  const half = hw * Math.max(0, Math.min(1, fraction))
  const chaseHalf = hw * Math.max(0, Math.min(1, chase))
  const low = state === 'low'
  const alert = low || state === 'broken'
  const pulse = alert ? 0.35 + 0.65 * flash : 1
  const alertInk = tokenCssVar('replay-hud-shield-alert')
  const main = low ? alertInk : tokenCssVar('replay-hud-shield')
  const deep = low ? `color-mix(in srgb, ${alertInk} 65%, #000)` : tokenCssVar('replay-hud-shield-deep')
  return <svg viewBox={`0 0 ${W} ${H}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)} data-shield-state={state}
    style={{ display: 'block', width: '100%', height: 'auto', overflow: 'visible' }}>
    <defs>
      <clipPath id={`${id}-bar`}><path d={shieldBarPath()} /></clipPath>
      <clipPath id={`${id}-fill`}><rect x={cx - half} y={0} width={2 * half} height={H} /></clipPath>
      <linearGradient id={`${id}-ink`} gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={W} y2={0}>
        <stop offset={0} style={{ stopColor: deep }} />
        <stop offset={0.5} style={{ stopColor: main }} />
        <stop offset={1} style={{ stopColor: deep }} />
      </linearGradient>
    </defs>
    <g clipPath={`url(#${id}-bar)`}>
      <rect width={W} height={H} style={{ fill: tokenCssVar('replay-hud-shield-track') }} />
      {state === 'broken' && <rect width={W} height={H} style={{ fill: alertInk }} opacity={0.18 * flash} />}
      {half > 0 && <g clipPath={`url(#${id}-fill)`}>
        <rect width={W} height={H} fill={`url(#${id}-ink)`} opacity={low ? 0.45 + 0.45 * flash : 0.82} />
        <path d={shieldGlossPath()} fill="none" stroke="#fff" strokeOpacity={0.45} strokeWidth={6} />
        {shieldStreakPaths().map((d) => <path key={d} d={d} fill="none" stroke="#fff" strokeOpacity={0.1} strokeWidth={3} />)}
      </g>}
      {chaseHalf > half && <g style={{ mixBlendMode: 'plus-lighter', fill: SHIELD_CHASE_INK }}>
        <rect x={cx - chaseHalf} y={0} width={chaseHalf - half} height={H} />
        <rect x={cx + half} y={0} width={chaseHalf - half} height={H} />
      </g>}
      {state === 'recharging' && half > 0 && half < hw && <g style={{ stroke: tokenCssVar('replay-hud-shield-rim') }} strokeWidth={2} vectorEffect="non-scaling-stroke" opacity={0.9}>
        <line x1={cx - half} y1={0} x2={cx - half} y2={H} vectorEffect="non-scaling-stroke" />
        <line x1={cx + half} y1={0} x2={cx + half} y2={H} vectorEffect="non-scaling-stroke" />
      </g>}
    </g>
    <path d={shieldBarPath()} fill="none" style={{ stroke: alert ? alertInk : tokenCssVar('replay-hud-shield-rim') }} strokeWidth={1.25} vectorEffect="non-scaling-stroke" opacity={alert ? pulse : 0.9} strokeLinejoin="round" />
  </svg>
}
