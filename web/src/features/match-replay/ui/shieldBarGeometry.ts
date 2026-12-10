// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldBarGeometry.ts — pure geometry of the first-person shield bar, in a 1000 × 74 box.
 *
 * The bar's edges sag toward the center and its ends are chamfered to a point below the middle
 * (read off the 1280x720 and 1920x1080 in-game captures). `ShieldBar3d.tsx` traces the same
 * shape in SVG and the video export traces it on a canvas; both read their numbers here. The
 * game's own quad (`SHIELD_QUAD_*`) carries the bar's shape in the game's 940x80 units when the
 * quad bitmap is loaded, in place of the hand-made 1000x74 shape.
 */

export const SHIELD_BAR_W = 1000
export const SHIELD_BAR_H = 74
/** The fill clip's center: the bar is symmetric about x 500, the fill drains from both ends. */
export const SHIELD_CENTER = 500

/**
 * The game's own quad (`shieldQuadUrl()`), a 940x80 bitmap whose alpha is the bar's shape: the
 * numbers below are the bar's shape in the game's own units, as `ShieldBar3d.tsx` uses them in
 * quad mode and the video export paints them on a canvas.
 */
export const SHIELD_QUAD_W = 940
export const SHIELD_QUAD_H = 80
/** The fill clip's center in quad units: the fill drains from both ends toward it. */
export const SHIELD_QUAD_CENTER = 470
/** The half-width in quad units: a full shield spans the whole quad. */
export const SHIELD_QUAD_HALF = 470
/** The chase bitmap's own height in quad units (the bitmap is quad-width). */
export const SHIELD_QUAD_CHASE_H = 64
// INFERRED: where the 64-tall chase sits vertically in the 80-tall quad. The screen dump does not
// settle a clean nested offset (both quads render at the same 40-unit height from bitmaps of
// different native heights, the main quad's margin_top -8 vs the chase's 0), so it is centered.
export const SHIELD_QUAD_CHASE_Y = (SHIELD_QUAD_H - SHIELD_QUAD_CHASE_H) / 2
// The four constants below now serve only the hand-made bar: the low-shield alert (its red is not in
// the screen's data) and a HUD set without the screen. With the screen's data the bar is drawn from
// it (`shieldScreenPaint.barFromData`), with no gain, opacity or saturation of ours.
// The quad's alpha is the outline at full strength and the hex cells at only 20 to 50 %, made
// for the game's additive HDR draw; used raw as the bar's shape it leaves the fill see-through
// and the bar reads white. NOT IN THE GAME'S DATA (set by eye in the viewer): the shape is the
// alpha times SHIELD_QUAD_SHAPE_GAIN (clamped), so the cells become the bar's solid inside and
// the glow outside the outline stays faint; the raw alpha is then drawn in white at
// SHIELD_QUAD_HEX_OPACITY over the fill, for the hex pattern and the outline.
export const SHIELD_QUAD_SHAPE_GAIN = 4
export const SHIELD_QUAD_HEX_OPACITY = 0.18
// The fill's opacity in quad mode. Set by eye: 1 read as a flat sticker on Jordan's 2026-11-29
// comparison; the game's bar lets the scene show through it.
export const SHIELD_QUAD_FILL_OPACITY = 0.9
// The bar's saturation after its bloom (a CSS `saturate()`, in sRGB). NOT IN THE GAME'S DATA: the
// bloom's curve (`model/shieldBloom`) lifts the fill's green and blue toward full, so any blue
// fill came out cyan and far more saturated than the game's steel blue (Jordan, 2026-11-29: "a
// little too saturated"). The bloom's tint (`hud_wires`) is not decoded; this stands in for it.
// Set by eye against Jordan's capture, with the shield stops in index.css.
export const SHIELD_QUAD_SATURATION = 0.55

/**
 * The bar's own shape inside the quad: the inner bar, inside the quad's bright outline. The quad
 * also carries a faint outer rim (alpha about 0.37) about 9 units outside it, with a weaker glow in
 * between; at SHIELD_QUAD_SHAPE_GAIN all of that turned solid and the bar read about 60 units tall
 * where the game's reads about 50 (Jordan's 2026-11-29 capture: 15 px tall on a 280 px wide bar).
 * Traced off the bitmap (`ShieldQuad.png`, game bitmap 1a9b2c75): per column, the first and last
 * row whose alpha is 200 or more, widened by one unit for the outline's soft edge. The left half,
 * top edge left to right then bottom edge right to left; the right half is its mirror about x 470.
 * The quad's own edges already sag 5 units toward the center (top 18 at the ends, 23 at x 470).
 */
const SHIELD_QUAD_INNER_TOP: readonly (readonly [number, number])[] = [
  [13, 45], [18, 39], [23, 35], [29, 29], [35, 23], [40, 18], [43, 17], [51, 17], [57, 18],
  [100, 19], [200, 20], [300, 21], [400, 22], [470, 22],
]
const SHIELD_QUAD_INNER_BOTTOM: readonly (readonly [number, number])[] = [
  [470, 63], [400, 63], [300, 62], [200, 61], [100, 59], [60, 58], [24, 58], [19, 57], [17, 56],
  [15, 51],
]

/** The inner bar's outline as polygon points in quad units, clockwise from the left tip. */
export function shieldQuadInnerPoints(): [number, number][] {
  const mirror = (pts: readonly (readonly [number, number])[]) => [...pts].reverse().map(([x, y]) => [SHIELD_QUAD_W - x, y] as [number, number])
  const top = SHIELD_QUAD_INNER_TOP.map(([x, y]) => [x, y] as [number, number])
  const bottomLeft = SHIELD_QUAD_INNER_BOTTOM.map(([x, y]) => [x, y] as [number, number])
  // Top: left half, then its mirror (skipping the shared center point); bottom: the right half
  // (the mirror of the left half's bottom), then the left half's bottom.
  return [...top, ...mirror(SHIELD_QUAD_INNER_TOP).slice(1), ...mirror(SHIELD_QUAD_INNER_BOTTOM).slice(0, -1), ...bottomLeft]
}

/** The inner bar's outline as an SVG path string. */
export function shieldQuadInnerPath(): string {
  return shieldQuadInnerPoints().map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ') + ' Z'
}

/**
 * THE BAR'S BEND. The game's bar bows more than its quad: on Jordan's 2026-11-29 capture its edges
 * sag about 15 quad units from the ends to the center over the bar's 912-unit length, where the
 * quad's own edges sag 5. The HUD draws it bent the rest: the ends lifted SHIELD_QUAD_BEND units,
 * as a parabola, the center left in place (so the health strip and the break burst, placed at the
 * center, stay where they were). INFERRED: the shape of the bend (a parabola) and its amount are
 * read off that one capture, not from the HUD's tags.
 */
export const SHIELD_QUAD_BEND = 10
/** The bar's visible half-length in quad units (its tips at x 13 and 927). */
export const SHIELD_QUAD_BEND_HALF = 457

/** How far the bar is lifted at quad x, in quad units (0 at the center, SHIELD_QUAD_BEND at the tips and beyond). */
export function shieldBendAt(x: number): number {
  const u = (x - SHIELD_QUAD_CENTER) / SHIELD_QUAD_BEND_HALF
  return SHIELD_QUAD_BEND * Math.min(1, u * u)
}

/**
 * The displacement map for the live bar's SVG bend (`feDisplacementMap`, green channel, scale
 * `scale`), as an SVG data URL covering the filter region `x0`..`x0 + w` (any height): the green at
 * x is 0.5 + shieldBendAt(x) / scale, so a pixel drawn at y shows what was at y + lift.
 */
export function shieldBendMapUrl(x0: number, w: number, scale: number): string {
  const stops: string[] = []
  const n = 48
  for (let i = 0; i <= n; i++) {
    const x = x0 + (w * i) / n
    const g = Math.round(255 * Math.max(0, Math.min(1, 0.5 + shieldBendAt(x) / scale)))
    stops.push(`<stop offset='${(i / n).toFixed(4)}' stop-color='rgb(128,${g},128)'/>`)
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='256' height='4' viewBox='0 0 256 4' preserveAspectRatio='none'><linearGradient id='g' x1='0' x2='1' y1='0' y2='0'>${stops.join('')}</linearGradient><rect width='256' height='4' fill='url(%23g)'/></svg>`
  return `data:image/svg+xml,${svg.replace(/</g, '%3C').replace(/>/g, '%3E')}`
}

/** The minimal path interface the bar's tracers need (satisfied by `CanvasRenderingContext2D`). */
export interface ShieldBarPath {
  moveTo(x: number, y: number): void
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void
  lineTo(x: number, y: number): void
  closePath(): void
}

/** Trace the bar outline into a 2D context (canvas 2D or any `ShieldBarPath`). */
export function traceShieldBar(path: ShieldBarPath): void {
  path.moveTo(20, 6)
  path.quadraticCurveTo(500, 34, 980, 6)
  path.lineTo(1000, 40)
  path.lineTo(988, 56)
  path.quadraticCurveTo(500, 86, 12, 56)
  path.lineTo(0, 40)
  path.closePath()
}

/** The gloss line under the top edge. */
export function traceShieldGloss(path: ShieldBarPath): void {
  path.moveTo(24, 11)
  path.quadraticCurveTo(500, 39, 976, 11)
}

/** The two faint light streaks lower down. */
export function traceShieldStreak(path: ShieldBarPath, index: 0 | 1): void {
  path.moveTo(0, index === 0 ? 30 : 44)
  path.quadraticCurveTo(500, index === 0 ? 58 : 72, 1000, index === 0 ? 30 : 44)
}

/** The SVG path string for the bar outline. */
export function shieldBarPath(): string {
  return 'M20 6 Q500 34 980 6 L1000 40 L988 56 Q500 86 12 56 L0 40 Z'
}

/** The SVG path string for the gloss line. */
export function shieldGlossPath(): string {
  return 'M24 11 Q500 39 976 11'
}

/** The SVG path strings for the two streaks. */
export function shieldStreakPaths(): [string, string] {
  return ['M0 30 Q500 58 1000 30', 'M0 44 Q500 72 1000 44']
}
