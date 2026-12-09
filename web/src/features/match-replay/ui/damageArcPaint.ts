// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * damageArcPaint.ts — THE DRAWING OF THE HUD'S DIRECTIONAL DAMAGE INDICATOR.
 *
 * The data is `damageArcs.ts`; this is the pixels. Everything below is read from the game's own
 * damage indicator screen, `cusc 0583f411` (`damageindicatordc`, `libtool cui 0583f411`), laid out
 * on the 3840 x 2160 (Res4k) HUD canvas by the CONFIRMED CUI layout rule (Library
 * cui-screen-layout.md: start + margin + align x (room - size); a quad with `prop_scale_to_bounds` 0
 * is laid out at its bitmap's own size), and run through the two-tone quad program (`shbc 631fd86e`,
 * `model/shieldScreen.ts`). Nothing is fitted to footage.
 *
 * Placement (CONFIRMED from the screen's tree):
 * - Each damage instance is a list item (200 x 200, pivot 0.5, 0.5) of the list #e6ce64ed, resized to
 *   its content and centered (align 0.5) in the screen's 3840 x 2160 container, so the item's pivot
 *   is the screen center. The item's `prop_rotation_z` is bound to the instance's
 *   `damagedegreeangle` (#d32bb8b2): the whole arc turns about the screen center.
 * - The item holds the container #f6ba8a9a, 780 x 780, centered (align 0.5, 0.5) on the item: its
 *   center is the pivot.
 * - In it, the quad #591c4d2a (bitmap `41d89be1`, 720 x 390, `prop_scale_to_bounds` 0, so laid out at
 *   720 x 390 whatever its 1024 x 512 width and height) sits at align (0.5, 0): x 30..750, y 0..390.
 *   Its bottom edge is the container's middle row, so the bitmap's bottom-center texel (360, 390) is
 *   the rotation pivot, and the quad's own pivot (0.5, 1) is that same point (the pulse scales there).
 * - One canvas unit is one bitmap texel: the ring is drawn at its native size, H / 2160 on screen.
 *   The bitmap's ring runs at about 305 texels from (360, 390) (its crisp line at row 85 on the middle
 *   column), so the arc sits at 0.141 H from the screen center, several times a hip reticle's ring
 *   (BR75 `9bbb23ec`: 48 and 100 unit arcs, radius 24 to 50).
 *
 * The look (CONFIRMED values from the tag, the program and the tint chain of `shieldScreen.ts`):
 * - The two-tone program on the bitmap's channels: Cur = the meter (0.15 to 1, the animation #492e21eb
 *   driven by `normalizedaccumulateddamage`), Edge 0.15, Max 1, MaxEdge 0.15, Min 0, MinEdge 0, Left
 *   unset (opaque white), Right argb(0, 1, 1, 1): mask = smooth((1.15 - B) / 0.3), c = smooth((Cur +
 *   0.15 - B) / 0.3), a = mask A c x opacity, rgb = mask R a x color. B is the ramp along the arc (0 in
 *   the middle, 1 from about 72 degrees out), so the meter grows the arc from its middle out, with a
 *   soft 0.15 edge, and the ends taper through the mask.
 * - The quad's own opacity is 3 (#591c4d2a `prop_opacity`), multiplied in unclamped; the program
 *   saturates only its output, so the arc's thin alpha (0.18 to 0.66 on the ring) is tripled.
 * - The tint: #f6ba8a9a lerps (mode 1, w 0.9) toward the state color of `isfriendlyfire` (#bd6baec3):
 *   off (enemy) `#ed8d76c7` = (1, 0.242, 0.242), on `#835c0245` = (0.553, 0.784, 1). The quad sets no
 *   tint (its spawn `prop_tint_blend_alpha` 0.5 -> 0 animates a weight with no own color: INFERRED no
 *   effect, the rule of `shieldScreen.ts`). The tinted color is sRGB-decoded by the CUI vertex program.
 * - The item's opacity runs 1 -> 0 linearly over the instance's normalized lifetime (#16e0b906).
 * - The hit pulse is the second quad #e0078812, the same program at rest opacity 0, played on each hit
 *   (#f207a309): opacity 0.5 -> 0 over 300 ms, scale 1 -> 1.2 over 633 ms about its pivot. Its
 *   `prop_additive_blend` 1 is not what makes a CUI quad add: Additiveness is 1 only for
 *   `prop_alpha_blend_mode` 41 (0x1415872f2), which no node of this screen sets, so it blends normally.
 *
 * INFERRED / approximate:
 * - The list's orientation 4 stacks its items on one spot (as the reticle's hit tick list does).
 * - The lifetime fade is applied as the draw's alpha after the program's saturation; the game
 *   multiplies it in before (they differ only where the opacity-3 core saturates).
 * - Friendly fire is not in the replay document: every arc draws the enemy (red) state.
 * - The canvas composites in sRGB, the game in linear light.
 */
import { DAMAGE_ARC_MS, type DamageArc } from '../model/damageArcs'
import { cuiVertexRgb } from '../model/reticleScreens'

/** The game's damage-arc bitmap, served by the app (game bitmap 41d89be1). */
export const DAMAGE_ARC_URL = '/static/weapons-assets/halo_infinite/hud/DamageArc.png'
/**
 * The rotation pivot, in the bitmap's own texels: its bottom-center (CONFIRMED from `cusc 0583f411`'s
 * layout, see the file header). It lands on the screen center.
 */
export const DAMAGE_ARC_PIVOT = { x: 360, y: 390 }
/** The HUD canvas height the screen is authored on (Res4k): one texel is H / 2160 screen pixels. */
export const DAMAGE_ARC_REFERENCE_H = 2160

/** The bitmap's own size, in pixels (`libtool bitmap 41d89be1`: 720 x 390, bc7, linear). */
const ARC_W = 720
const ARC_H = 390

/** The two-tone program's inputs on both quads (#591c4d2a, #e0078812). */
const EDGE = 0.15 // prop_edge_filter_amount
const MAX = 1 // prop_max_meter_value (unset on the pulse quad: 1)
const MAX_EDGE = 0.15 // maxedgefilteramount
/** The arc quad's own opacity (#591c4d2a prop_opacity), unclamped. */
const ARC_OPACITY = 3
/** The enemy-state tint (#ed8d76c7) and the container's lerp weight toward it (#f6ba8a9a, mode 1). */
const ENEMY_TINT = [1, 0.242, 0.242] as const
const TINT_WEIGHT = 0.9

/** The hit pulse (#f207a309 on the quad #e0078812). */
const PULSE_MS = 633 // scale 1 -> 1.2 over 633 ms
const PULSE_GROWTH = 0.2
const PULSE_FADE_MS = 300 // opacity 0.5 -> 0 over 300 ms
const PULSE_ALPHA = 0.5
const METER_STEPS = 32 // the reveal is quantized to steps of 1/32 and cached per step

/** The running tint as the program receives it: the lerp, then the vertex program's sRGB decode. */
const TINT = ENEMY_TINT.map((c) => cuiVertexRgb(1 + TINT_WEIGHT * (c - 1))) as [number, number, number]

const smooth = (t: number) => { const x = t > 1 ? 1 : t < 0 ? 0 : t; return x * x * (3 - 2 * x) }
/** The program's edge: smooth(num / 2 edge); at edge 0 a hard step where num > 0 (`shieldLightPaint`). */
const edgeOf = (num: number, edge: number) => (edge > 0 ? smooth(num / (2 * edge)) : num > 0 ? 1 : 0)
const sat = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v)
const toSrgb = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)

/** The revealed-arc canvases, cached per image, opacity and quantized meter step. */
const revealedCache = new Map<object, Map<string, HTMLCanvasElement>>()

/**
 * revealedArc: the 720 x 390 bitmap run through the two-tone program at `meter` (quantized to 1/32)
 * and quad opacity `opacity` (3 for the arc, 1 for the pulse), tinted, as a straight-alpha sRGB
 * canvas. Cached per image, opacity and step.
 */
export function revealedArc(img: HTMLImageElement | ImageBitmap, meter: number, opacity = ARC_OPACITY): HTMLCanvasElement {
  const step = Math.round(meter * METER_STEPS) / METER_STEPS
  let byStep = revealedCache.get(img)
  if (!byStep) {
    byStep = new Map()
    revealedCache.set(img, byStep)
  }
  const key = `${opacity}:${step}`
  let canvas = byStep.get(key)
  if (canvas) return canvas
  canvas = buildRevealed(img, step, opacity)
  byStep.set(key, canvas)
  return canvas
}

/**
 * The bitmap's own pixels, read back ONCE per image: a readback (`getImageData`) of a canvas the
 * image was drawn into waits on the GPU, 8.6 ms on average and up to 24 ms in a frame (2026-11-28
 * profile, 9 of the 155 slowest frames). Every quantized step is then built from this copy.
 */
const sourceCache = new Map<object, Uint8ClampedArray>()

function sourcePixels(img: HTMLImageElement | ImageBitmap): Uint8ClampedArray | null {
  const known = sourceCache.get(img)
  if (known) return known
  const canvas = document.createElement('canvas')
  canvas.width = ARC_W
  canvas.height = ARC_H
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | null
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, ARC_W, ARC_H)
  const px = new Uint8ClampedArray(ctx.getImageData(0, 0, ARC_W, ARC_H).data)
  sourceCache.set(img, px)
  return px
}

/**
 * arcTexel: the two-tone program's output for one texel (channels 0..1) as a straight-alpha sRGB
 * pixel (0..255): a = mask A c op, rgb = sat(mask R a x tint), shown as rgb / sat(a). Null where
 * nothing is drawn.
 */
export function arcTexel(R: number, B: number, A: number, meter: number, opacity: number): [number, number, number, number] | null {
  const mask = edgeOf(MAX + MAX_EDGE - B, MAX_EDGE) * (1 - edgeOf(0 - B, 0))
  const c = edgeOf(meter + EDGE - B, EDGE)
  const a = mask * A * c * opacity
  if (!(a > 0)) return null
  const k = mask * R * a
  const cover = sat(a)
  const ch = (t: number) => Math.round(255 * toSrgb(sat(k * t) / cover))
  return [ch(TINT[0]), ch(TINT[1]), ch(TINT[2]), Math.round(255 * cover)]
}

function buildRevealed(img: HTMLImageElement | ImageBitmap, meter: number, opacity: number): HTMLCanvasElement {
  const src = sourcePixels(img)
  const canvas = document.createElement('canvas')
  canvas.width = ARC_W
  canvas.height = ARC_H
  const ctx = canvas.getContext('2d')
  if (!ctx || !src) return canvas
  const px = new Uint8ClampedArray(src.length)
  for (let i = 0; i < px.length; i += 4) {
    if (src[i + 3] === 0) continue // nothing drawn here
    const out = arcTexel(src[i] / 255, src[i + 2] / 255, src[i + 3] / 255, meter, opacity)
    if (!out) continue
    px[i] = out[0]; px[i + 1] = out[1]; px[i + 2] = out[2]; px[i + 3] = out[3]
  }
  // A new ImageData over the built pixels: no readback of the new canvas.
  const data = typeof ImageData === 'function' ? new ImageData(px, ARC_W, ARC_H) : ({ data: px, width: ARC_W, height: ARC_H } as unknown as ImageData)
  ctx.putImageData(data, 0, 0)
  return canvas
}

/**
 * paintDamageArcs: the live and exported ring. For each arc, the revealed canvas is drawn with the
 * bitmap's bottom-center texel (`DAMAGE_ARC_PIVOT`) on the screen center, rotated to the arc's
 * bearing, at H / 2160 and faded by the arc's age; the hit pulse is a second copy at the pulse's
 * opacity, scaled about the same pivot, for the first 633 ms. Nothing when the image is not loaded.
 */
export function paintDamageArcs(
  ctx: CanvasRenderingContext2D,
  arcs: readonly DamageArc[],
  center: { x: number; y: number },
  screenH: number,
  img: HTMLImageElement | ImageBitmap | null | undefined,
): void {
  if (!img) return
  const scale = screenH / DAMAGE_ARC_REFERENCE_H
  const px = DAMAGE_ARC_PIVOT.x * scale
  const py = DAMAGE_ARC_PIVOT.y * scale
  for (const arc of arcs) {
    const life = 1 - arc.ageMs / DAMAGE_ARC_MS
    if (!(life > 0)) continue
    ctx.save()
    ctx.translate(center.x, center.y)
    ctx.rotate((arc.bearingDeg * Math.PI) / 180)
    ctx.globalAlpha = life
    ctx.drawImage(revealedArc(img, arc.meter), -px, -py, ARC_W * scale, ARC_H * scale)
    if (arc.pulseMs < PULSE_MS) {
      const pulseOpacity = PULSE_ALPHA * Math.max(0, 1 - arc.pulseMs / PULSE_FADE_MS)
      if (pulseOpacity > 0) {
        // Opacity at most 0.5 never saturates the program, so the opacity-1 build scales exactly.
        const grow = 1 + PULSE_GROWTH * (arc.pulseMs / PULSE_MS)
        ctx.globalAlpha = life * pulseOpacity
        ctx.drawImage(revealedArc(img, arc.meter, 1), -px * grow, -py * grow, ARC_W * scale * grow, ARC_H * scale * grow)
      }
    }
    ctx.restore()
  }
}
