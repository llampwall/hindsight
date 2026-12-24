// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudWarp.ts — THE HUD'S WARP: the game draws its HUD screens bent onto an ellipsoid (the helmet's
 * visor), which is what bends the shield bar and makes its red glow follow a curved contour.
 *
 * CONFIRMED from the game's FUI vertex program (`shbc 03f2db57`, its `cbHudWarpConstants`:
 * `ellipsoidScale`, `hudWarpEnabled`, `ellipsoidCenter`, `outputOffset`): with the warp enabled,
 * each vertex's normalized device position (x, y) becomes the ray d = normalize(x / sx, y / sy,
 * 1 / sz) from the origin, which meets the unit sphere centered at C at t = d.C + sqrt((d.C)^2 -
 * |C|^2 + 1) (the program's (sqrt(b^2 - 4c) - b) / 2 with b = -2 d.C, c = |C|^2 - 1); the point
 * P = t d is projected back as (P.xy - o.xy) / (P.z - o.z), o the output offset. With no real
 * root the vertex is left where it was. The program warps vertices only: every widget quad is
 * tessellated into a grid first (`tessellation X/Y`), so the edges are straight between grid
 * points.
 *
 * CONFIRMED where the values come from: the exe copies the block from its HUD render state
 * (`0x14147f930` reads +0x34ad8..+0x34b07 and passes it to `0x1414803a0`, which uploads it as
 * cbuffer key 0x55), filled by `0x1414b2fb0` from a record whose fields match the HUD globals'
 * (`uihg 0000397e`) "warp params" block entry by entry: ellipsoid scale, ellipsoid center, output
 * offset, tessellation X and Y, flags bit 0 "enabled". Each CUI screen names its entry by a string
 * id (`warpdataname`): the shield bar screen `cusc 9299c419` names e2d732b0, the mode HUD screens
 * that hold the score bar (11f5e178, 2bc73ed5, 5defe251, 83849991 and the rest, 20 dumped screens)
 * name fe55f816. The other three entries (34beb8f5, 1ace7118, a05f60c6) are not used here.
 *
 * The values are served, never typed in here: the HUD set's reticle-screens.json carries every entry
 * (`warps`, read from the tag by the Go side's `weaponicons.ReadHudWarps`), `reticleScreens.ts`
 * hands them to `setServedHudWarps`, and each screen asks for its own by name (`servedHudWarp`).
 * Until they arrive (or from an older file without them) there is no warp, and a warped screen is
 * not drawn.
 *
 * CONFIRMED, the ultrawide descale (the screen's WarpDataName setter `0x141537d70`; the Library's
 * `hudWarp.atAspect`): on a view wider than 16:9 the entry's scale z, center z and offset z are
 * multiplied by 1 - (aspect / (16/9) - 1) x descale; at 16:9 or narrower nothing changes.
 *
 * INFERRED: the device position is the HUD canvas (3840 x 2160) laid over the whole view, x right
 * and y up.
 */

/** One warp entry of the HUD globals. */
export interface HudWarp {
  /** The entry's name, a string id (`warpdataname`). */
  name: string
  scale: readonly [number, number, number]
  center: readonly [number, number, number]
  offset: readonly [number, number, number]
  /** The grid each widget quad is cut into. */
  tessellation: readonly [number, number]
  /** "warp descale in ultrawide factor" (`warpAtAspect`). */
  descale: number
}

/** One entry as reticle-screens.json serves it (`warps`, keyed by its name as 8 hex digits). */
export interface ServedHudWarp {
  scale: [number, number, number]
  center: [number, number, number]
  offset: [number, number, number]
  tess: [number, number]
  descale: number
  enabled: boolean
}

/** The shield bar screen's warp name (`cusc 9299c419`'s `warpdataname`, `uihg 0000397e` warp params [4]). */
export const HUD_WARP_SHIELD_NAME = 'e2d732b0'
/** The mode HUD screens' warp name, the score bar's (their `warpdataname`, warp params [1]). */
export const HUD_WARP_MODE_NAME = 'fe55f816'

let servedWarps: Readonly<Record<string, ServedHudWarp>> | null = null
const warpListeners = new Set<() => void>()

/** setServedHudWarps: the served entries (reticle-screens.json `warps`; a test's own); null for none. */
export function setServedHudWarps(warps: Readonly<Record<string, ServedHudWarp>> | null | undefined): void {
  const next = warps && typeof warps === 'object' ? warps : null
  if (next === servedWarps) return
  servedWarps = next
  for (const cb of warpListeners) cb()
}

/** servedHudWarps: the served entries as they are now, null before they arrive. */
export function servedHudWarps(): Readonly<Record<string, ServedHudWarp>> | null {
  return servedWarps
}

/** onServedHudWarps: `cb` runs each time the served entries change; returns the unsubscribe. */
export function onServedHudWarps(cb: () => void): () => void {
  warpListeners.add(cb)
  return () => { warpListeners.delete(cb) }
}

function isVec(v: unknown, n: number): v is number[] {
  return Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x))
}

/**
 * hudWarpFrom: entry `name` of `warps` as a `HudWarp`; null when it is missing, malformed or not
 * enabled (the game's setter takes a warp only from an enabled entry).
 */
export function hudWarpFrom(warps: Readonly<Record<string, ServedHudWarp>> | null | undefined, name: string): HudWarp | null {
  const e = warps?.[name]
  if (!e || !e.enabled || !isVec(e.scale, 3) || !isVec(e.center, 3) || !isVec(e.offset, 3) || !isVec(e.tess, 2)) return null
  return {
    name,
    scale: [e.scale[0]!, e.scale[1]!, e.scale[2]!],
    center: [e.center[0]!, e.center[1]!, e.center[2]!],
    offset: [e.offset[0]!, e.offset[1]!, e.offset[2]!],
    tessellation: [e.tess[0]!, e.tess[1]!],
    descale: typeof e.descale === 'number' && Number.isFinite(e.descale) ? e.descale : 0,
  }
}

/**
 * warpAtAspect: the entry as a screen holds it on a view of `aspect` (width / height), the setter
 * `0x141537d70`'s rule (the Library's `hudWarp.atAspect`): with a descale above 0 and a view wider
 * than 16:9, scale z, center z and offset z times 1 - (aspect / (16/9) - 1) x descale. Otherwise
 * the entry itself.
 */
export function warpAtAspect(w: HudWarp, aspect: number): HudWarp {
  const r = aspect / (16 / 9)
  if (!(w.descale > 0) || !(r > 1)) return w
  const k = 1 - (r - 1) * w.descale
  return { ...w, scale: [w.scale[0], w.scale[1], w.scale[2] * k], center: [w.center[0], w.center[1], w.center[2] * k], offset: [w.offset[0], w.offset[1], w.offset[2] * k] }
}

/**
 * servedHudWarp: the served entry `name` as a screen holds it on a `viewW` x `viewH` view (the
 * ultrawide descale applied); null until the served file brings it, and then that screen is not
 * drawn.
 */
export function servedHudWarp(name: string, viewW: number, viewH: number): HudWarp | null {
  const w = hudWarpFrom(servedWarps, name)
  return w && viewW > 0 && viewH > 0 ? warpAtAspect(w, viewW / viewH) : w
}

/** The HUD canvas the CUI screens are authored on. */
export const HUD_CANVAS_W = 3840
export const HUD_CANVAS_H = 2160

/** warpNdc: one device position (x right, y up, -1..1) through `w`, as the vertex program does. */
export function warpNdc(w: HudWarp, x: number, y: number): [number, number] {
  let dx = x / w.scale[0], dy = y / w.scale[1], dz = 1 / w.scale[2]
  const len = Math.hypot(dx, dy, dz)
  dx /= len; dy /= len; dz /= len
  const [cx, cy, cz] = w.center
  const dc = dx * cx + dy * cy + dz * cz
  const disc = dc * dc - (cx * cx + cy * cy + cz * cz) + 1
  if (!(disc > 0)) return [x, y]
  const t = dc + Math.sqrt(disc)
  const pz = t * dz - w.offset[2]
  return [(t * dx - w.offset[0]) / pz, (t * dy - w.offset[1]) / pz]
}

/**
 * warpCanvasToView: a point on the HUD canvas (units, y down) to view pixels, for a view
 * `viewW` x `viewH`. The canvas is laid at the view's height and centered across (as `canvasCqh`
 * sizes the HUD's texts), so on a 16:9 view its edges are the view's.
 */
export function warpCanvasToView(w: HudWarp, cx: number, cy: number, viewW: number, viewH: number): [number, number] {
  const [x, y] = warpNdc(w, (2 * cx) / HUD_CANVAS_W - 1, 1 - (2 * cy) / HUD_CANVAS_H)
  const s = viewH / HUD_CANVAS_H
  return [viewW / 2 + x * (HUD_CANVAS_W / 2) * s, viewH / 2 - y * (HUD_CANVAS_H / 2) * s]
}
