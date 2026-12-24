// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { useEffect, useRef, useState } from 'react'
import { resolveToken } from '@/lib/accessibility/resolveToken'
import { HUD_WARP_MODE_NAME, onServedHudWarps, servedHudWarp, warpCanvasToView } from '../model/hudWarp'
import { teamEmblemUrl } from '../model/teamEmblem'
import { tintedIconCanvas } from '../layers/replayDraw'
import { ensureHudFonts } from './hudFonts'
import { canvasUnitPx, CPU_2D, paintWarped } from './hudWarpPaint'
import type { HudWarp } from '../model/hudWarp'
import { paintScoreBar, paintScoreObjectives, scoreBarRegion, scoreObjectivesRegion, type ScoreObjectivePaint, type ScoreSide } from './scoreBarPaint'
import { SCORE_OBJECTIVE_LIFT, SCORE_OBJECTIVE_PITCH, SCORE_OBJECTIVE_SIZE, type ScoreBarObjective } from '../model/scoreBarObjectives'
import { objectiveImageFiles, objectiveStyleOf, zoneGlyphSprite, type ObjectiveNavpointStyle, type ObjectiveSprite } from '../scene3d/objectiveNavpointModel3d'
import { METER_STEPS, meterStep } from '../scene3d/zoneMeter3d'
import { paintZoneIcon, ZONE_ICON_CANVAS } from './scoreZoneIcon'
import { useTeamColors } from '../settings/useTeamColors'
import { hudOpacityContext } from '../model/hudOpacity'

/** One side as the HUD reads it. */
export interface ScoreBarSide { team: 'team-ally' | 'team-enemy'; teamId: number; score: number; part: number }

const emblems = new Map<string, HTMLImageElement>()
// A number per tinted emblem canvas, for the repaint key.
const emblemIds = new WeakMap<object, number>()
let emblemSeq = 0
// The tinted emblems, one per image and ink: `tintedIconCanvas` makes a new canvas on every call, so
// before this the emblem's id (and so the repaint key) changed on every render and the bar was
// painted and warped at every film frame.
const tinted = new WeakMap<HTMLImageElement, Map<string, HTMLCanvasElement>>()

/** tintedEmblem: the emblem `img` tinted `color` (`tintedIconCanvas`), the same canvas for the same pair. */
export function tintedEmblem(img: HTMLImageElement, color: string): HTMLCanvasElement {
  let byColor = tinted.get(img)
  if (!byColor) { byColor = new Map(); tinted.set(img, byColor) }
  let c = byColor.get(color)
  if (!c) { c = tintedIconCanvas(img, color, { readable: true }); byColor.set(color, c) }
  return c
}
function emblemImage(url: string, onLoad: () => void): HTMLImageElement {
  return emblemImageIn(emblems, url, onLoad)
}
function emblemImageIn(cache: Map<string, HTMLImageElement>, url: string, onLoad: () => void): HTMLImageElement {
  let img = cache.get(url)
  if (!img) { img = new Image(); img.src = url; cache.set(url, img) }
  if (!(img.complete && img.naturalWidth > 0)) img.addEventListener('load', onLoad, { once: true })
  return img
}

// The objective icons' art: the objective waypoints' own served style and images (`objectiveNavpoints3d`).
const HUD_SET = '/static/weapons-assets/halo_infinite/hud/'
let objectiveStyle: ObjectiveNavpointStyle | null = null
let objectiveStyleLoad: Promise<void> | null = null
/** ensureObjectiveStyle: fetch the waypoints' style once (a HUD set built before it: none, never an error). */
function ensureObjectiveStyle(): Promise<void> {
  objectiveStyleLoad ??= fetch(`${HUD_SET}objective-navpoint.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => { objectiveStyle = objectiveStyleOf(v) })
    .catch(() => undefined)
  return objectiveStyleLoad
}
const spriteImages = new Map<string, HTMLImageElement>()
const spriteInks = new Map<string, HTMLCanvasElement>()
/** spriteCanvas: a waypoint image in `ink` (its alpha as a mask), or in its own colors with no ink; null until loaded. */
function spriteCanvas(file: string, ink: string | null, onLoad: () => void): HTMLCanvasElement | null {
  const img = emblemImageIn(spriteImages, `${HUD_SET}${file}`, onLoad)
  if (!(img.complete && img.naturalWidth > 0)) return null
  const key = `${file}|${ink ?? ''}`
  let c = spriteInks.get(key)
  if (!c) {
    c = document.createElement('canvas')
    c.width = img.naturalWidth; c.height = img.naturalHeight
    const g = c.getContext('2d')
    if (!g) return null
    g.drawImage(img, 0, 0)
    if (ink) { g.globalCompositeOperation = 'source-in'; g.fillStyle = ink; g.fillRect(0, 0, c.width, c.height) }
    spriteInks.set(key, c)
  }
  return c
}
/** Pixels a CUI unit in a zone icon's own canvas (drawn scaled onto the bar). */
const ZONE_ICON_PX = 3
/** A zone icon painted from the area list screen (`scoreZoneIcon`), made once per look. */
const zoneIcons = new Map<string, HTMLCanvasElement>()
/**
 * zonePaint: a Strongholds zone icon as the game's area list screen draws it (`scoreZoneIcon`,
 * cusc 56410710 / 66d56c01): its own shape, outline and capture ring at the screen's sizes, the
 * waypoint's letter. Null while the letter loads, or for a set without it.
 */
function zonePaint(o: ScoreBarObjective, style: ObjectiveNavpointStyle, onLoad: () => void): ScoreObjectivePaint | null {
  const glyph = zoneGlyphSprite(style, o.glyph)
  if (!glyph) return null
  const letter = spriteCanvas(glyph.file, spriteInk(glyph.color, style.colors), onLoad)
  if (!letter) return null
  const fillInk = spriteInk(style.states[o.ownership].fill.color, style.colors) ?? '#fff'
  const ringInk = spriteInk(o.capturer === 'enemy' || o.capturer === 'friendly' ? o.capturer : 'white', style.colors) ?? '#fff'
  const step = meterStep(o.progress ?? null)
  const key = `${glyph.file}|${o.ownership}|${fillInk}|${step}|${ringInk}`
  let c = zoneIcons.get(key)
  if (!c) {
    c = document.createElement('canvas')
    c.width = c.height = ZONE_ICON_CANVAS * ZONE_ICON_PX
    const g = c.getContext('2d')
    if (!g) return null
    const half = (ZONE_ICON_CANVAS / 2) * ZONE_ICON_PX
    paintZoneIcon(g, half, half, ZONE_ICON_PX, o.ownership === 'friendly', fillInk, letter, step > 0 ? step / METER_STEPS : null, ringInk)
    zoneIcons.set(key, c)
  }
  return { dx: o.dx, images: [{ src: c, w: ZONE_ICON_CANVAS, h: ZONE_ICON_CANVAS }] }
}
/** A navpoint color name's ink on the bar: the bar's own side tokens for friendly and enemy, the style's palette else; null: the image's own colors. */
function spriteInk(color: string, palette: Record<string, string> | undefined): string | null {
  if (color === '') return null
  if (color === 'friendly') return resolveToken('team-ally')
  if (color === 'enemy') return resolveToken('team-enemy')
  if (color === 'black') return palette?.black ?? '#000'
  return palette?.white ?? '#fff'
}
/**
 * objectivePaint: an icon's images ready to paint, scaled so its stack is `SCORE_OBJECTIVE_SIZE`
 * tall: a zone is its waypoint's stack for the ownership (fill, outline, letter); a flag is the
 * flag glyph in its side's ink. Null while an image loads, or for a set without the glyph.
 */
function objectivePaint(o: ScoreBarObjective, style: ObjectiveNavpointStyle, onLoad: () => void): ScoreObjectivePaint | null {
  if (o.kind === 'zone') return zonePaint(o, style, onLoad)
  const sprites: { s: ObjectiveSprite; ink: string | null }[] = [{ s: style.glyphs.flag, ink: spriteInk(o.ownership === 'neutral' ? 'white' : o.ownership, style.colors) }]
  const k = SCORE_OBJECTIVE_SIZE / Math.max(...sprites.map(({ s }) => s.height))
  const images: ScoreObjectivePaint['images'] = []
  for (const { s, ink } of sprites) {
    const src = spriteCanvas(s.file, ink, onLoad)
    if (!src) return null
    images.push({ src, w: s.width * k, h: s.height * k })
  }
  return { dx: o.dx, images }
}

/**
 * prepareScoreObjectives: the icons' style and every image they may paint, loaded and decoded
 * (the video export calls it before its first frame). False for a HUD set without the style.
 */
export async function prepareScoreObjectives(): Promise<boolean> {
  await ensureObjectiveStyle()
  const style = objectiveStyle
  if (!style) return false
  await Promise.all(objectiveImageFiles(style).map((file) => emblemImageIn(spriteImages, `${HUD_SET}${file}`, () => {}).decode().catch(() => undefined)))
  return true
}

/** scoreObjectivePaints: the icons ready to paint (`objectivePaint`); those whose images are not loaded yet are left out. */
export function scoreObjectivePaints(objectives: readonly ScoreBarObjective[], onLoad: () => void = () => {}): ScoreObjectivePaint[] {
  const style = objectiveStyle
  return style ? objectives.map((o) => objectivePaint(o, style, onLoad)).filter((p): p is ScoreObjectivePaint => p !== null) : []
}

/**
 * paintScoreObjectivesScreen: the objective icons above the bar, painted flat on the HUD canvas
 * and bent through the mode screens' warp onto `ctx` (a view `vw` x `vh` CSS px at `dpr`), as the
 * bar is. `warp` is the warp's painter (the video export passes the CPU reference).
 */
export function paintScoreObjectivesScreen(
  ctx: CanvasRenderingContext2D,
  icons: readonly ScoreObjectivePaint[],
  vw: number,
  vh: number,
  dpr: number,
  warp: (ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, at: { x: number; y: number; w: number; h: number }, mode: HudWarp, vw: number, vh: number, dpr: number) => void = paintWarped,
): void {
  if (icons.length === 0) return
  // No served warp yet (the HUD set's file has not arrived, or predates it): not drawn.
  const mode = servedHudWarp(HUD_WARP_MODE_NAME, vw, vh)
  if (!mode) return
  const k = Math.max(0.5, canvasUnitPx(vh, dpr))
  const at = scoreObjectivesRegion(SCORE_OBJECTIVE_PITCH, SCORE_OBJECTIVE_LIFT, Math.max(SCORE_OBJECTIVE_SIZE, ZONE_ICON_CANVAS / 2))
  const o = document.createElement('canvas')
  o.width = Math.max(1, Math.ceil(at.w * k)); o.height = Math.max(1, Math.ceil(at.h * k))
  const g = o.getContext('2d', CPU_2D)
  if (!g) return
  paintScoreObjectives(g, icons, SCORE_OBJECTIVE_LIFT, at, o.width / at.w)
  warp(ctx, o, at, mode, vw, vh, dpr)
}

/** The score read of a frame, as far as the bar needs it (`readScoreHud`). */
interface ScoreRead { allyOnLeft: boolean; ally: { teamId: number; score: number; fill: number }; enemy: { teamId: number; score: number; fill: number } }
/**
 * scoreBarSides: the bar's two sides from the frame's score read, arranged as the read says
 * (`allyOnLeft`: the color mode's rule, `readScoreHud`). The left side carries `towardCenter`, and
 * the color (`team`) stays that of each team's own allegiance.
 */
export function scoreBarSides(score: ScoreRead | null | undefined): { left: ScoreBarSide | null; right: ScoreBarSide | null } {
  if (!score) return { left: null, right: null }
  const ally = { team: 'team-ally' as const, teamId: score.ally.teamId, score: score.ally.score, part: score.ally.fill }
  const enemy = { team: 'team-enemy' as const, teamId: score.enemy.teamId, score: score.enemy.score, part: score.enemy.fill }
  return score.allyOnLeft ? { left: ally, right: enemy } : { left: enemy, right: ally }
}

/** scoreSideOf: a side ready to paint: its team's color and its emblem tinted in it (`image`: the emblem's loaded image, or null). */
export function scoreSideOf(s: ScoreBarSide | null, image: (url: string) => HTMLImageElement | null | undefined): ScoreSide | null {
  if (!s) return null
  const color = resolveToken(s.team)
  const url = teamEmblemUrl(s.teamId)
  const img = url ? image(url) : null
  const emblem = img && img.complete && img.naturalWidth > 0 ? tintedEmblem(img, color) : null
  return { score: s.score, part: s.part, color, emblem }
}

/**
 * paintScoreBarScreen: the score bar (meters, scores, emblems, clock) painted flat on the HUD
 * canvas and bent through the mode screens' warp onto `ctx` (a view `vw` x `vh` CSS px at `dpr`).
 * Returns the bar's region on the HUD canvas. `warp` is the warp's painter (the video export
 * passes the CPU reference).
 */
export function paintScoreBarScreen(
  ctx: CanvasRenderingContext2D,
  left: ScoreSide | null,
  right: ScoreSide | null,
  clock: string,
  vw: number,
  vh: number,
  dpr: number,
  warp: (ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, at: { x: number; y: number; w: number; h: number }, mode: HudWarp, vw: number, vh: number, dpr: number) => void = paintWarped,
): { x: number; y: number; w: number; h: number } | null {
  // No served warp yet (the HUD set's file has not arrived, or predates it): not drawn.
  const mode = servedHudWarp(HUD_WARP_MODE_NAME, vw, vh)
  if (!mode) return null
  const region = scoreBarRegion()
  const k = Math.max(0.5, canvasUnitPx(vh, dpr))
  const flat = document.createElement('canvas')
  flat.width = Math.max(1, Math.ceil(region.w * k)); flat.height = Math.max(1, Math.ceil(region.h * k))
  const f = flat.getContext('2d', CPU_2D)
  if (!f) return null
  paintScoreBar(f, left, right, clock, region, flat.width / region.w)
  warp(ctx, flat, region, mode, vw, vh, dpr)
  return region
}
/**
 * ScoreBar3d — the score and clock, bottom center, as the game's team score bar screen draws
 * them (`scoreBarPaint`, cusc 7342a592 / 21a7dab4): painted flat on the HUD canvas, then bent
 * through the mode screens' HUD warp (`HUD_WARP_MODE_NAME`, served) onto a canvas over the whole view. The
 * game's Text Size is 0 (its default; the setting's other sizes widen the clock's gap). A box over
 * the bar's warped extent carries `data-map-inset` (the 2D view's map fits above it) and the clock
 * as text for screen readers.
 */
export function ScoreBar3d({ left, right, clock, label, clockLabel, objectives = [] }: { left: ScoreBarSide | null; right: ScoreBarSide | null; clock: string; label: string; clockLabel: string; objectives?: readonly ScoreBarObjective[] }) {
  // Subscribed to the team colors so a change repaints at once, paused included. Called before
  // the paint effect, so its CSS variables are set first.
  useTeamColors()
  const ref = useRef<HTMLCanvasElement | null>(null)
  const [inset, setInset] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const [tick, setTick] = useState(0)
  const repaint = () => setTick((n) => n + 1)
  const paintedKey = useRef('')
  // The served warps arriving (or a rebuilt HUD set replacing them) repaint the bar.
  useEffect(() => onServedHudWarps(repaint), [])
  useEffect(() => { let live = true; void ensureHudFonts().then(() => { if (live) repaint() }); return () => { live = false } }, [])
  // The objective icons' style, fetched once the bar has icons to show.
  const wantsObjectives = objectives.length > 0
  useEffect(() => { if (!wantsObjectives) return; let live = true; void ensureObjectiveStyle().then(() => { if (live) repaint() }); return () => { live = false } }, [wantsObjectives])
  const paintRef = useRef<() => void>(() => {})
  const size = useRef<{ w: number; h: number } | null>(null)
  paintRef.current = () => {
    const canvas = ref.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    // The canvas's size is read once, then when the ResizeObserver reports a change (layout is clean
    // then): reading clientWidth at every film frame forced a layout (271 ms over 25 s of playback).
    // Without a ResizeObserver it is read at every paint, as before.
    if (!size.current || typeof ResizeObserver === 'undefined') size.current = { w: canvas.clientWidth, h: canvas.clientHeight }
    const vw = size.current.w, vh = size.current.h
    if (vw === 0 || vh === 0) return
    const W = Math.round(vw * dpr), H = Math.round(vh * dpr)
    if (canvas.width !== W) canvas.width = W
    if (canvas.height !== H) canvas.height = H
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const l = scoreSideOf(left, (url) => emblemImage(url, repaint)), r = scoreSideOf(right, (url) => emblemImage(url, repaint))
    // The parent renders every film frame, the bar changes when a score or the clock does: a
    // repaint with everything it draws unchanged is skipped (the canvas still holds it).
    const emblemId = (s: ScoreSide | null) => (s?.emblem ? (emblemIds.get(s.emblem) ?? (emblemIds.set(s.emblem, ++emblemSeq), emblemSeq)) : 0)
    const style = objectiveStyle
    const icons = scoreObjectivePaints(objectives, repaint)
    const iconsKey = style ? objectives.map((o) => `${o.glyph}:${o.ownership}:${o.dx}:${meterStep(o.progress ?? null)}:${o.capturer ?? ''}`).join(',') + `/${icons.length}/${resolveToken('team-ally')}/${resolveToken('team-enemy')}` : ''
    // The HUD Opacity factor above the group's changes the meters and emblems (`scoreBarPaint`).
    const key = [W, H, vw, vh, dpr, tick, clock, l?.score, l?.part, l?.color, emblemId(l), r?.score, r?.part, r?.color, emblemId(r), iconsKey, hudOpacityContext()].join('|')
    if (key === paintedKey.current && canvas.width === W && canvas.height === H) return
    paintedKey.current = key
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)
    const region = paintScoreBarScreen(ctx, l, r, clock, vw, vh, dpr)
    if (!region) return
    // The objective icons above the bar, bent through the same warp.
    paintScoreObjectivesScreen(ctx, icons, vw, vh, dpr)

    // The bar's warped extent, for the 2D view's inset.
    const mode = servedHudWarp(HUD_WARP_MODE_NAME, vw, vh)
    if (!mode) return
    const corners = [[region.x, region.y + 30], [region.x + region.w, region.y + 30], [region.x, region.y + region.h - 30], [region.x + region.w, region.y + region.h - 30], [1920, region.y + region.h - 30]]
      .map(([x, y]) => warpCanvasToView(mode, x, y, vw, vh))
    const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1])
    const next = { left: Math.min(...xs), top: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
    if (!inset || Math.abs(inset.left - next.left) > 0.5 || Math.abs(inset.top - next.top) > 0.5 || Math.abs(inset.width - next.width) > 0.5 || Math.abs(inset.height - next.height) > 0.5) setInset(next)
  }
  useEffect(() => paintRef.current())
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { size.current = { w: el.clientWidth, h: el.clientHeight }; paintRef.current() })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const hidden = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const
  return <>
    <canvas ref={ref} aria-hidden="true" data-score-bar-screen="game" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
    <div role="group" data-map-inset="bottom" aria-label={label} style={inset ? { position: 'absolute', ...inset } : { position: 'absolute', bottom: '6%', left: '50%' }}>
      <span aria-label={clockLabel} style={hidden}>{clock}</span>
    </div>
  </>
}
