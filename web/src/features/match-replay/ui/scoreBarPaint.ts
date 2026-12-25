// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scoreBarPaint.ts — the team modes' score bar (`cusc 7342a592`, two `scorebaritem` 21a7dab4)
 * painted flat on the HUD canvas, in canvas units, to be bent through the mode screens' HUD warp
 * (`HUD_WARP_MODE_NAME`, served; `hudWarpPaint`).
 *
 * LAYOUT (CONFIRMED from the screens, the CUI layout rules of `model/reticleScreens`: alignment -1
 * stretches, else start + margin + align x (room - size)):
 * - The row sits bottom-aligned at canvas y 2040: the mode screens put it in a container at
 *   margin_top 1799 under the canvas's 120 padding (5defe251's 804f8481 #7546ee7f), 120 tall,
 *   items 40 tall at its bottom.
 * - A team item: a stacked row 50 tall centered on the item's 40 (so 5 over and under): the meter
 *   box 256 x 50, a 2 gutter, then the emblem box 44 wide with margins 2 and 40. The left item is
 *   the same screen mirrored (scale_x -1), so both meters start at the center side.
 * - Between the two items a gap of 175 + 4 + 4 (#d782a7fa, its width the cure resource #631f3819;
 *   the screen's `textsize` states widen it to 210 at size 1 and 240 at size 2, `textsize` =
 *   murmur3 ad0dd4d3). INFERRED: the gap is between the items (the tree lists it last; the clock's
 *   own 180-wide container is centered, and the gap is what the text size widens).
 *
 * THE METER (CONFIRMED from the game's two-tone quad program `shbc 631fd86e` and the bitmap
 * 8bec9da9, 256 x 64 bc7, decoded): the bitmap's channels are R = (192 + x / 4) / 255, B = x / 255
 * (the meter coordinate), A = 0 outside rows 12..51, 217 in them, 255 in rows 27..36. The quad is
 * 80 tall centered on the 50 meter box, so its body (rows 12..51) is exactly the box and the bright
 * band rows 27..36 are 18.75..31.25 of it. The program, per pixel: a = mask A color.a, rgb = mask R
 * color.rgb a (premultiplied), alpha out = a (1 - additiveness), with mask = min(below the current
 * value, past the start) and each edge smoothed over its filter amount (smoothstep): the fill
 * quad's start edge is minedgefilteramount 1 from min value 0, so it fades in from 0.5 at the
 * center side to 1 at the far end, and the far end is brightest (R).
 * The layers, bottom to top:
 * - the track (#b1261d23): the box in grey 0.271 (cure b1241e79 #fa73e0e5) at opacity 0.65;
 * - the fill (#13a46082): the two-tone quad, white, edge 0, start edge 1, normal blend;
 * - the highlight (#7a32985e): the same quad additive, color (0.725 grey, alpha 0.573), opacity
 *   0.7, start edge 0.35;
 * - the line (#5147e194): additive (blend 41), 16 thick through the middle, the meter's length,
 *   opacity 0.1;
 * - three 3-wide marks: at the start (2 before it), at the fill's end, at the far end (2 past).
 * The team color reaches all of them through the item's tint (#6db5620b bound to the stacked
 * row's tint color). INFERRED: the tint multiplies each layer's own color, the start/edge and
 * color fields map to the program's inputs as named (the input order is not traced), and the
 * colors are linear (CUI floats are, `cui-colors-linear.md`).
 * Not drawn: the divider ticks (#d99b266a, shown while the score to win is 10 or less), the
 * score's change animations.
 *
 * HUD OPACITY (CONFIRMED, `libtool cui 5defe251 -ink -hud-opacity=2`): the mode screens hold the bar
 * under #deec81e9, the canvas root bound to `hudopacity` (`model/hudOpacity`), so every layer's
 * running opacity carries the setting's factor: at 200 the track 1.3, the fill 2, the highlight 1.4,
 * the line 0.2, the emblem 1.4. The quad programs multiply color by that alpha unclamped and only
 * then saturate (`quadAlpha`), so at 200 the fill's body (bitmap alpha 0.851) covers the scene and
 * brightens. The HUD group's CSS opacity takes the factor up to 1; the painter takes the part above
 * (`hudOpacityContext`). INFERRED: the vector primitives (the track polygon, the line, the marks)
 * clamp their alpha to 1 (their pixel program is not decoded, as `hudOpacity.ts` notes).
 * The score and the clock are glyph text: their alpha clamps (0x141491cfc), so the factor leaves them.
 *
 * TEXT: the score in Industry Bold 48, tracking 46, shadow (2, 2), 12 in from the meter's start;
 * the clock in Industry 48 centered in the gap. INFERRED: both centered on the meter's middle.
 * The emblem (#af27f428): 62 x 62, opacity 0.7, its right edge 27 past the emblem box's.
 */
import { GAME_TEXT, HUD_SCORE_FONT_FAMILY, type GameTextStyle } from './hudFonts'
import { CPU_2D, drawImageFiltered } from './hudWarpPaint'
import { hudOpacityContext } from '../model/hudOpacity'

/** The row's bottom on the HUD canvas, and the meter box's middle (items 40 tall at the bottom, the box 50 on them). */
export const SCORE_ROW_BOTTOM = 2040
export const SCORE_METER_MID_Y = SCORE_ROW_BOTTOM - 20
export const SCORE_METER_W = 256
export const SCORE_METER_H = 50
/** One item's width: meter, gutter, emblem box with its margins. */
export const SCORE_ITEM_W = SCORE_METER_W + 2 + 2 + 44 + 40
/** The gap between the items by the game's Text Size setting (0, 1, 2), with its 4 + 4 margins. */
export const SCORE_GAP_BY_TEXT_SIZE: readonly number[] = [175 + 8, 210 + 8, 240 + 8]

/** The meter box's start (center side) x and its direction (+1 right item, -1 left item). */
export function scoreMeterAt(side: 'left' | 'right', textSize = 0): { x0: number; dir: 1 | -1 } {
  const gap = SCORE_GAP_BY_TEXT_SIZE[textSize] ?? SCORE_GAP_BY_TEXT_SIZE[0]
  return side === 'right' ? { x0: 1920 + gap / 2, dir: 1 } : { x0: 1920 - gap / 2, dir: -1 }
}

const smooth = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }
/** The bitmap's red at meter coordinate u (0..1). */
const redAt = (u: number) => (192 + Math.min(255, u * 255) / 4) / 255
/** The bitmap's alpha at the box's row v (0..50 from the top): body 217, band rows 27..36 (18.75..31.25) 255. */
const alphaAt = (v: number) => (v >= 18.75 && v < 31.25 ? 1 : 217 / 255)
/** The program's mask: below `value` (hard at edge 0) and past `min` with its start edge. */
const maskAt = (u: number, value: number, startEdge: number) => (u <= value ? 1 : 0) * (startEdge > 0 ? 1 - smooth((0 + startEdge - u) / (2 * startEdge)) : 1)

const sat = (x: number) => (x > 1 ? 1 : x < 0 ? 0 : x)

/**
 * scoreMeterPixel: the meter's premultiplied linear color at (u along the meter from the center
 * side, v down the 50 box) for a fill `value` (0..1) and team color `t` (linear): [r, g, b, a].
 * `h` is the HUD Opacity factor above the HUD group's (`hudOpacityContext`, 1 to 2): each layer's
 * alpha is multiplied by it, a quad's color x alpha then saturated (`quadAlpha`), a vector
 * primitive's alpha clamped to 1 (INFERRED).
 */
export function scoreMeterPixel(u: number, v: number, value: number, t: readonly [number, number, number], h = 1): [number, number, number, number] {
  // The track (vector polygon, opacity 0.65).
  const ta = sat(0.65 * h)
  let r = 0.271 * t[0] * ta, g = 0.271 * t[1] * ta, b = 0.271 * t[2] * ta, a = ta
  const R = redAt(u), A = alphaAt(v)
  // The fill (two-tone quad, opacity 1), over the track: color x alpha saturated, alpha saturated.
  const m1 = maskAt(u, value, 1)
  const fRaw = m1 * A * h
  if (fRaw > 0) {
    const k = m1 * R * fRaw, fa = sat(fRaw)
    r = sat(t[0] * k) + r * (1 - fa); g = sat(t[1] * k) + g * (1 - fa); b = sat(t[2] * k) + b * (1 - fa)
    a = fa + a * (1 - fa)
  }
  // The highlight (the quad additive, opacity 0.7), added saturated.
  const m2 = maskAt(u, value, 0.35)
  const ha = m2 * A * 0.573 * 0.7 * h
  if (ha > 0) { const k = m2 * R * 0.725 * ha; r += sat(t[0] * k); g += sat(t[1] * k); b += sat(t[2] * k) }
  // The line (vector, additive, opacity 0.1), added: 16 thick through the middle.
  const la = sat(0.1 * h)
  if (Math.abs(v - SCORE_METER_H / 2) < 8) { r += la * t[0]; g += la * t[1]; b += la * t[2] }
  return [r, g, b, a]
}

/** The emblem quad's own opacity (#af27f428). */
const EMBLEM_OPACITY = 0.7

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
/** A CSS hex color as linear RGB. */
export function linearOfHex(hex: string): [number, number, number] {
  const h = hex.trim().replace(/^#/, '')
  const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  if (!/^[0-9a-f]{6}/i.test(f)) return [0.5, 0.5, 0.5]
  return [0, 2, 4].map((i) => toLinear(parseInt(f.slice(i, i + 2), 16) / 255)) as [number, number, number]
}

const meters = new Map<string, HTMLCanvasElement>()
/** The meter box painted at `k` pixels a unit, from the center side (u 0) to the far end (cached). */
function meterCanvas(value: number, hex: string, k: number, boost: number): HTMLCanvasElement | null {
  const key = `${value.toFixed(4)}|${hex}|${k.toFixed(3)}|${boost.toFixed(3)}`
  const hit = meters.get(key)
  if (hit) return hit
  if (typeof document === 'undefined') return null
  const w = Math.max(1, Math.round(SCORE_METER_W * k)), h = Math.max(1, Math.round(SCORE_METER_H * k))
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  const g = c.getContext('2d', CPU_2D)
  if (!g || typeof g.createImageData !== 'function') return null
  const img = g.createImageData(w, h)
  const d = img.data
  const t = linearOfHex(hex)
  for (let y = 0; y < h; y++) {
    const v = ((y + 0.5) / h) * SCORE_METER_H
    for (let x = 0; x < w; x++) {
      const [r, gg, b, a] = scoreMeterPixel((x + 0.5) / w, v, value, t, boost)
      const i = (y * w + x) * 4
      // Straight color for the canvas, sRGB-encoded; light added past the alpha is clamped.
      d[i] = 255 * toSrgb(Math.min(1, r / a)); d[i + 1] = 255 * toSrgb(Math.min(1, gg / a)); d[i + 2] = 255 * toSrgb(Math.min(1, b / a)); d[i + 3] = 255 * a
    }
  }
  g.putImageData(img, 0, 0)
  if (meters.size > 64) meters.clear()
  meters.set(key, c)
  return c
}

/** One team's side of the bar. */
export interface ScoreSide { score: number; part: number; color: string; emblem?: CanvasImageSource | null }

function text(ctx: CanvasRenderingContext2D, s: GameTextStyle, str: string, x: number, y: number, align: CanvasTextAlign, k: number): void {
  ctx.save()
  ctx.font = `${s.weight} ${s.size * k}px ${HUD_SCORE_FONT_FAMILY}`
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${(s.tracking / 1000) * s.size * k}px`
  if (s.shadow) { ctx.fillStyle = '#000'; ctx.fillText(str, x + s.shadow[0] * k, y + s.shadow[1] * k) }
  ctx.fillStyle = '#fff'
  ctx.fillText(str, x, y)
  ctx.restore()
}

/** The region of the HUD canvas the bar paints into, for a text size. */
export function scoreBarRegion(textSize = 0): { x: number; y: number; w: number; h: number } {
  const gap = SCORE_GAP_BY_TEXT_SIZE[textSize] ?? SCORE_GAP_BY_TEXT_SIZE[0]
  const half = gap / 2 + SCORE_ITEM_W + 20
  return { x: Math.floor(1920 - half), y: SCORE_METER_MID_Y - 60, w: Math.ceil(2 * half), h: 120 }
}

/** One objective icon above the bar, ready to paint: its offset from the clock and its images bottom first (canvas units). */
export interface ScoreObjectivePaint { dx: number; images: { src: HTMLCanvasElement; w: number; h: number }[] }

/** The region of the HUD canvas the objective icons paint into (`scoreBarObjectives` layout). */
export function scoreObjectivesRegion(pitch: number, lift: number, size: number): { x: number; y: number; w: number; h: number } {
  const half = pitch + size
  const cy = SCORE_METER_MID_Y - lift
  return { x: Math.floor(1920 - half), y: Math.floor(cy - size), w: Math.ceil(2 * half), h: Math.ceil(2 * size) }
}

/**
 * paintScoreObjectives: paint the objective icons flat onto `ctx` (origin the HUD canvas point
 * `at`, `k` pixels a unit), each stack centered at (1920 + dx, the meter's middle - `lift`).
 */
export function paintScoreObjectives(ctx: CanvasRenderingContext2D, icons: readonly ScoreObjectivePaint[], lift: number, at: { x: number; y: number }, k: number): void {
  const cy = SCORE_METER_MID_Y - lift
  for (const icon of icons) {
    const cx = 1920 + icon.dx
    for (const l of icon.images) {
      drawImageFiltered(ctx, l.src,(cx - l.w / 2 - at.x) * k, (cy - l.h / 2 - at.y) * k, l.w * k, l.h * k)
    }
  }
}

/**
 * paintScoreBar: paint the bar flat onto `ctx`, whose origin is the HUD canvas point
 * (`at.x`, `at.y`) at `k` pixels a canvas unit, with the clock text `clock` in the middle.
 */
export function paintScoreBar(ctx: CanvasRenderingContext2D, left: ScoreSide | null, right: ScoreSide | null, clock: string, at: { x: number; y: number }, k: number, textSize = 0): void {
  const X = (u: number) => (u - at.x) * k, Y = (u: number) => (u - at.y) * k
  const top = SCORE_METER_MID_Y - SCORE_METER_H / 2
  // The HUD Opacity factor above the HUD group's (see the header).
  const h = hudOpacityContext()
  for (const [side, s] of [['left', left], ['right', right]] as const) {
    if (!s) continue
    const { x0, dir } = scoreMeterAt(side, textSize)
    const value = Math.max(0, Math.min(1, s.part))
    const meter = meterCanvas(value, s.color, k, h)
    if (meter) {
      ctx.save()
      ctx.translate(X(x0), Y(top))
      ctx.scale(dir, 1)
      ctx.drawImage(meter, 0, 0, SCORE_METER_W * k, SCORE_METER_H * k)
      // The marks: the start (2 before), the fill's end, the far end (2 past), 3 wide, full height.
      ctx.fillStyle = s.color
      for (const mx of [-2, value * (SCORE_METER_W - 3), SCORE_METER_W - 1]) ctx.fillRect(mx * k, 0, 3 * k, SCORE_METER_H * k)
      ctx.restore()
    }
    if (s.emblem) {
      const boxRight = x0 + dir * (SCORE_METER_W + 2 + 2 + 44)
      const cx = boxRight + dir * (27 - 31)
      ctx.save()
      // A textured quad: its alpha (0.7 x the factor) is unclamped, color x alpha saturated. The
      // part up to 1 is drawn over; the part above is added as light on the same texels, which is
      // that saturate for the emblem's opaque texels (INFERRED on its soft edges).
      const ea = EMBLEM_OPACITY * h
      ctx.globalAlpha = Math.min(1, ea)
      // Not mirrored on the left: its quad sets bitmap_flipx under the item's own mirror.
      ctx.translate(X(cx), Y(SCORE_METER_MID_Y))
      drawImageFiltered(ctx, s.emblem as HTMLCanvasElement, -31 * k, -31 * k, 62 * k, 62 * k)
      if (ea > 1) {
        ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = Math.min(1, ea - 1)
        drawImageFiltered(ctx, s.emblem as HTMLCanvasElement, -31 * k, -31 * k, 62 * k, 62 * k)
      }
      ctx.restore()
    }
    text(ctx, GAME_TEXT.teamScore, String(s.score), X(x0 + dir * 12), Y(SCORE_METER_MID_Y), dir > 0 ? 'left' : 'right', k)
  }
  text(ctx, GAME_TEXT.clock, clock, X(1920), Y(SCORE_METER_MID_Y), 'center', k)
}
