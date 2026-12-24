// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * lensVisibility3d.ts — THE GAME'S LENS FLARE VISIBILITY RULE, as the Library decoded it from the
 * exe (infinite-library docs/research/coverage-lens.md, "Visibility rule, decoded from the exe";
 * CONFIRMED there, not re-derived here). Pure functions, shared by every flare the viewer draws
 * (levelLensFlares3d.ts: the map's placed flares and the moving ones of gadgets and pad items):
 *
 * 1. the drop rule on the occlusion reflection (`occlusionReflectionDropped`, 0x14048c945);
 * 2. the test center moved by the occlusion offset (`occlusionTestCenter`, 0x14048ccc4);
 * 3. the test box's half-size with the min / max pixel bounds (`occlusionTestRadius`, 0x14048cc08);
 * 5. its tested pixels (`occlusionTestPixels`, 0x14048d1a0);
 * 7. the visible fraction with its 10-pixel floors (`visibleFraction`, 0x1405b17b3);
 * 8. the 3-frame box average (`smoothVisible`, 0x1405b17eb), 9. the 0.05 gate and
 * 10. the falloff function (`lensOcclusionFactor`, 0x1405b182c, 0x1408484d6);
 * and the angle fade (`lensAngleFade`, 0x140527ccc, read in 0x14048b047): the marker's forward axis
 * against the direction from the source to the viewer.
 *
 * Step 6, the visible pixel count, is the game's depth-tested draw of the box against the full-screen
 * depth buffer; the viewer does not draw it (see `LevelLensFlares3d`).
 */
import * as THREE from 'three'

/** A lens flare's occlusion box as served (Go `weapons.FlareOcclusion`). */
export interface LensOcclusion {
  reflectionRadius: number
  innerRadius: number
  pixels: [number, number]
  /** Occlusion offset distance (+0x30) and its direction (+0x34: 0 toward viewer, 1 marker forward, 2 none). */
  offset?: number
  direction?: number
  /** The occlusion reflection's intensity curve max (absent in an older build: no drop rule). */
  reflectionIntensity?: number
  /** The occlusion reflection's scale X / Y curve maxima (absent in an older build: 1, 1). */
  reflectionScale?: [number, number]
  /** The lens root's falloff function (+0x7c enum; absent: 0, linear). */
  falloffFunction?: number
}

/** The exe skips the angle fade when the cutoff is at or below this (radians, 0x14048b047). */
export const ANGLE_FADE_MIN_CUTOFF = 0.0001

/**
 * lensAngleFade: the reflection's angle fade (0x140527ccc): theta = acos(clamp(dot(forward,
 * toViewer))), 1 below `falloff`, 0 above `cutoff`, linear between; 1 when cutoff <= 0.0001.
 * `forward` is the marker's forward axis and `toViewer` the unit vector from the source to the
 * camera, both unit length in one space.
 */
export function lensAngleFade(forward: THREE.Vector3, toViewer: THREE.Vector3, falloff: number, cutoff: number): number {
  if (!(cutoff > ANGLE_FADE_MIN_CUTOFF)) return 1
  const theta = Math.acos(Math.min(1, Math.max(-1, forward.dot(toViewer))))
  if (theta <= falloff) return 1
  if (theta >= cutoff) return 0
  return (cutoff - theta) / (cutoff - falloff)
}

/**
 * occlusionReflectionDropped: step 1. The occlusion reflection is evaluated with visibility 1 and
 * its radius curve alone; if its intensity (times `fades`, its angle and distance fades) or its
 * radius is <= 0, the whole flare is not drawn. False for a build that serves no intensity.
 */
export function occlusionReflectionDropped(o: LensOcclusion | null, fades: number): boolean {
  if (!o || typeof o.reflectionIntensity !== 'number') return false
  return !(o.reflectionIntensity * fades > 0) || !(o.reflectionRadius > 0)
}

/**
 * occlusionTestCenter writes into `out` the test box's center: the source moved by the occlusion
 * offset along its direction (0 toward the viewer, 1 the marker's forward, 2 none). `forward` null
 * (no marker frame) leaves direction 1 at the source.
 */
export function occlusionTestCenter(o: LensOcclusion | null, source: THREE.Vector3, eye: THREE.Vector3, forward: THREE.Vector3 | null, out: THREE.Vector3): THREE.Vector3 {
  out.copy(source)
  const d = o?.offset ?? 0
  if (!o || d === 0) return out
  if (o.direction === 0) {
    const len = out.distanceTo(eye)
    if (len > 0) out.lerp(eye, d / len)
  } else if (o.direction === 1 && forward) out.addScaledVector(forward, d)
  return out
}

/**
 * occlusionTestRadius: step 3, the test box's half-size r (world units). r = the occlusion
 * reflection's radius x the inner radius scale; its pixel estimate r x 0.5 x (H x scaleX + W x
 * scaleY) / w (the exe pairs height with scale X, no focal term) is held within (min, max) pixels by
 * rescaling r. `w` is the source's view depth (clip w). 0 without a box or in front of the eye.
 */
export function occlusionTestRadius(o: LensOcclusion | null, w: number, viewWidthPx: number, viewHeightPx: number): number {
  if (!o || !(w > 0)) return 0
  const [sx, sy] = o.reflectionScale ?? [1, 1]
  let r = o.reflectionRadius * o.innerRadius
  const est = (r * 0.5 * (viewHeightPx * sx + viewWidthPx * sy)) / w
  if (!(est > 0)) return r
  if (est < o.pixels[0]) r *= o.pixels[0] / est
  else if (est > o.pixels[1]) r *= o.pixels[1] / est
  return r
}

/**
 * occlusionTestPixels: step 5, T, the test rectangle's screen area in pixels: corners (+-r x scaleX,
 * +-r x scaleY) on a plane facing the camera at view depth `w`, with a vertical field of view of
 * `fovDeg` over `viewHeightPx` lines. Exact for a plane parallel to the image; the game's plane faces
 * the eye's position, so an off-axis box is a little larger there (INFERRED small).
 */
export function occlusionTestPixels(o: LensOcclusion | null, r: number, w: number, fovDeg: number, viewHeightPx: number): number {
  if (!o || !(r > 0) || !(w > 0)) return 0
  const [sx, sy] = o.reflectionScale ?? [1, 1]
  const pxPerUnit = viewHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2) * w)
  return Math.floor(Math.abs(4 * r * r * sx * sy) * pxPerUnit * pxPerUnit)
}

/** The pixel floor both counts are raised to (0x1405b17b3). */
export const VISIBLE_PIXEL_FLOOR = 10

/**
 * visibleFraction: step 7. V' = 10 when 1 <= V <= 9, else V; T' = max(T, 10); f = min(V' / T', 1).
 */
export function visibleFraction(visiblePx: number, testedPx: number): number {
  const v = visiblePx >= 1 && visiblePx <= 9 ? VISIBLE_PIXEL_FLOOR : visiblePx
  return Math.min(v / Math.max(testedPx, VISIBLE_PIXEL_FLOOR), 1)
}

/**
 * smoothVisible: step 8. `history` holds the two previous fractions (an entry < 0 is seeded with
 * `f`); returns (f + h1 + h2) / 3 and replaces the older entry (`history[2]`, the ring index) with f.
 */
export function smoothVisible(history: [number, number, number], f: number): number {
  if (history[0] < 0) history[0] = f
  if (history[1] < 0) history[1] = f
  const v = (f + history[0] + history[1]) / 3
  const i = history[2] & 1
  history[i] = f
  history[2] = i ^ 1
  return v
}

/** A new smoothing ring for `smoothVisible`: both entries unseeded, index 0. */
export function newVisibleHistory(): [number, number, number] {
  return [-1, -1, 0]
}

/** The smoothed fraction must exceed this for the flare to draw (0x1405b182c). */
export const VISIBLE_DRAW_GATE = 0.05
/** After the falloff function, a factor at or below this draws nothing (0x1408484d6). */
export const VISIBLE_MIN_FACTOR = 0.0001

/**
 * lensOcclusionFactor: steps 9 and 10, the factor every reflection's intensity is multiplied by,
 * from the smoothed fraction `v`: 0 unless v > 0.05, then clamp(v, 0, 1) through the falloff
 * function, 0 at or below 0.0001. Only enum 0 (linear) is applied exactly: the other curves are a
 * 1024-entry table in the exe (0x144728380) the Library has not exported, so they pass `v` as
 * linear (open, docs/TODO.md).
 */
export function lensOcclusionFactor(v: number, falloffFunction = 0): number {
  if (!(v > VISIBLE_DRAW_GATE)) return 0
  void falloffFunction
  const out = Math.min(1, Math.max(0, v))
  return out > VISIBLE_MIN_FACTOR ? out : 0
}

/** Root flags bit 1, "no occlusion test": the fraction is 1 (0x1405b1780). */
export const LENS_NO_OCCLUSION_TEST = 1 << 1
/** Reflection flags bit 2, "radius scaled by occlusion factor": radius x sat(0.5 + 0.5 v') (0x14048b487). */
export const REFLECTION_RADIUS_BY_OCCLUSION = 1 << 2

/** reflectionRadiusFactor: 1, or sat(0.5 + 0.5 x factor) for a reflection flagged bit 2. */
export function reflectionRadiusFactor(flags: number, factor: number): number {
  return flags & REFLECTION_RADIUS_BY_OCCLUSION ? Math.min(1, Math.max(0, 0.5 + 0.5 * factor)) : 1
}

/**
 * haloForward: the forward axis (Halo X) of Halo object Euler angles (yaw, pitch, roll), in the
 * view's axes: (cos yaw cos pitch, sin yaw cos pitch, sin pitch) in Halo axes, CONFIRMED in the exe
 * for a levl placement (levelEffects3d.ts `levelEffectAnchor`); roll does not move it.
 */
export function haloForward(yaw: number, pitch: number, out = new THREE.Vector3()): THREE.Vector3 {
  const x = Math.cos(yaw) * Math.cos(pitch)
  const y = Math.sin(yaw) * Math.cos(pitch)
  const z = Math.sin(pitch)
  // game (x, y, z up) to three (x, z up, -y)
  return out.set(x, z, -y).normalize()
}
