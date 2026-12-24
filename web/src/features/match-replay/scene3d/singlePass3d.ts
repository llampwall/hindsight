// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * singlePass3d.ts — TRANSPARENT DOUBLE-SIDED MATERIALS DRAWN IN ONE PASS.
 *
 * three draws a transparent double-sided material twice per object, its back faces then its front
 * faces, switching `side` and setting `needsUpdate` before each draw (WebGLRenderer renderObject,
 * r170): every such draw makes three resolve the material's program again (WebGLPrograms
 * getParameters and its cache key). The 2026-11-23 trap (`perfToggles3d` materialTrap) counted
 * ~1080 of these bumps a second on Empyrean (the particles, the shots' and flights' shapes, the
 * objectives' volumes, the map's glass and decals): the profile's fifth script function, and
 * twice the draws.
 *
 * `forceSinglePass` draws such a material once, both sides together. The look is the same where
 * the order of the two sides does not change the blend: additive and multiplied blending
 * (commutative), and a volume of one color and opacity (the zones, the walls). A textured
 * alpha-blended surface that overlaps itself can differ in which side lands on top; none of the
 * view's do in a way checked on screen so far.
 *
 * The factories set it as they create a material (`drawOnce`). The sweep, from the frame loop at a
 * slow cadence, is the perf switch `singlePass` (off: three's two passes back, for the A/B) and a census
 * of what the factories missed (`singlePassMissed`), which it also sets.
 */
import * as THREE from 'three'

declare global {
  interface Window {
    /** The materials the last single-pass sweep had to set: what the factories missed (debug). */
    __it3dSinglePassMissed?: number
  }
}

/**
 * drawOnce marks `m` to draw in one pass when it is transparent and double-sided (the factories call it
 * as they create a material, so a new effect never draws twice); returns `m`.
 */
export function drawOnce<T extends THREE.Material>(m: T): T {
  if (m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true
  return m
}

/** The materials the last sweep found still two-pass with the switch on: what the factories missed (debug). */
export let singlePassMissed = 0

/** Frames between two sweeps of the scene's materials. */
export const SINGLE_PASS_SWEEP_FRAMES = 60

/** The switch the frame loop's last sweep applied (on until the first sweep says otherwise). */
let sweptOn = true

/**
 * applySinglePass gives every transparent double-sided material under `root` the `forceSinglePass`
 * the frame loop's sweep would give it, without counting it as missed. A compile calls it first
 * (`compileReady`): `forceSinglePass` is part of a program's key (three's `prepareMaterial`
 * compiles such a material as its back and front sides, a single-pass draw links the both-sides
 * program), so a material the sweep switched after the warm-up linked its program again inside a
 * draw (Empyrean, 2026-11-30: map structure pieces, 1.6 to 4.6 s each in the load's last render).
 */
export function applySinglePass(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material
    if (!m) return
    for (const x of Array.isArray(m) ? m : [m]) {
      if (x.transparent && x.side === THREE.DoubleSide && x.forceSinglePass !== sweptOn) x.forceSinglePass = sweptOn
    }
  })
}

/** Roots whose materials are all made at load: the switch they were swept with, and how often (`still`). */
const sweptStill = new WeakMap<THREE.Object3D, { on: boolean; times: number }>()
/** A still root is left alone after this many sweeps: the first ones run while it may still be filling. */
const STILL_SWEEPS = 5

/**
 * sweepSinglePass sets `forceSinglePass` = `on` on every transparent double-sided material under `root`.
 * `still`: roots under it that get no new material after load (the map and its layer, most of the scene's
 * objects): swept a few times per switch, then no more. Walking them once a second took 4 ms of one picture.
 */
export function sweepSinglePass(root: THREE.Object3D, on: boolean, still: readonly THREE.Object3D[] = []): number {
  sweptOn = on
  let n = 0
  let missed = 0
  const skip = still.filter((r) => { const s = sweptStill.get(r); return s !== undefined && s.on === on && s.times >= STILL_SWEEPS })
  const visit = (o: THREE.Object3D): void => {
    if (skip.length > 0 && skip.includes(o)) return
    look(o)
    for (const c of o.children) visit(c)
  }
  const look = (o: THREE.Object3D): void => {
    const m = (o as THREE.Mesh).material
    if (!m) return
    for (const x of Array.isArray(m) ? m : [m]) {
      if (!x.transparent || x.side !== THREE.DoubleSide) continue
      if (x.forceSinglePass !== on) {
        if (on) missed++
        x.forceSinglePass = on
      }
      n++
    }
  }
  visit(root)
  for (const r of still) { const s = sweptStill.get(r); if (s !== undefined && s.on === on) s.times++; else sweptStill.set(r, { on, times: 1 }) }
  singlePassMissed = missed
  if (typeof window !== 'undefined') window.__it3dSinglePassMissed = missed
  return n
}
