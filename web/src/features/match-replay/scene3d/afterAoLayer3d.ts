// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * afterAoLayer3d.ts — the layer the particles are drawn on AFTER the ambient occlusion, and the
 * per-frame walk that puts them on it.
 *
 * The ambient occlusion darkens the frame's image (`postFx3d` multiplies it in place), so the
 * particles — the smoke, the sparks, the glows: the transparent objects that write no depth —
 * must not be in the image it multiplies. The main scene pass does not draw them any more; a
 * dedicated pass draws them on the occluded image (`postFx3d`'s AfterAoPass), unoccluded.
 *
 * WHAT ITS DRAWS ARE (read from the code, 2026-12-04; Aquarius' busy frame measured 274 calls).
 * Everything transparent with no depth write lands here, one draw per mesh (per material group):
 *  - effect pools, one instanced draw per pool, each pool one material (texture, blend, mode):
 *    `particleDraw3d`, `particleGenerators3d`, `litGenerators3d`, `effectDecals3d`; one draw per
 *    playing trail, beam and contrail (`trailGenerators3d`, `beamGenerators3d`,
 *    `contrailGenerators3d`), explosions, shots and tracers (`explosions3d`, `shots3d`,
 *    `shotTracers3d`, `shockArcShot3d`). They already hide when empty (`visible = n > 0`).
 *  - the map's see-through surfaces: the order-free glows merged by cell (`glowBatch3d`), every
 *    normal-blended glow one draw each, glass, sign black bases and see-through decals
 *    (`mapModel`); light cones and volumes (`lightCones3d`, `lightVolume3d`), pad glows.
 *  - world markers and objectives (`playerMarkers3d`, `objectives3d`, `pickups3d`, zone and
 *    stronghold walls, flag banner), and a player's see-through pieces for a moment (fade, camo).
 * Merging across pools or normal-blended surfaces would change their back-to-front order (they
 * do not commute), so what this layer does is cut the draws that draw nothing (`emptyDraw`).
 * `window.__it3dAfterAoCensus()` counts the live frame's by kind.
 *
 * `withLightsDark`'s own work is a parent walk over the few `seenAfterAo` lights (hemisphere, sun,
 * the flash pool); its inclusive time in a profile is three's render of the pass inside it.
 */
import * as THREE from 'three'

import { METER_PROBE_NAME } from './highlightMeter3d'
import { drawsOf, shownOf } from './shownChildren3d'

/** The layer of the objects drawn after the ambient occlusion (`moveAfterAoObjects` moves them on it). */
export const AFTER_AO_LAYER = 2

/** The lights `seenAfterAo` put on the layer, darkened for the after-occlusion pass (`withLightsDark`). */
const afterAoLights = new Set<THREE.Light>()

/**
 * seenAfterAo puts a scene light on `AFTER_AO_LAYER` too (it stays on its own layers). Every light
 * of the scene must be: three gathers a render's lights by the camera's layers, and keeps one light
 * state per scene, so an after-occlusion pass that saw fewer lights than the scene pass changed that
 * state twice a frame, and every lit material resolved its shader program again in the next pass
 * (about 540 a frame on Streets, 8 ms; 2026-11-28 profile). The pass draws with these lights at
 * zero (`withLightsDark`), so what it draws is lit exactly as before: no direct light (the look
 * Jordan approved for the glass, 2026-11-28).
 */
export function seenAfterAo<T extends THREE.Light>(light: T): T {
  light.layers.enable(AFTER_AO_LAYER)
  afterAoLights.add(light)
  return light
}

/** The intensities saved by `withLightsDark` (reused, no allocation per frame). */
const savedIntensity: number[] = []
const darkened: THREE.Light[] = []

/**
 * withLightsDark runs `draw` with every `seenAfterAo` light of `scene` at zero intensity, then puts
 * each back. Same lights, same count: three's light state does not change (no program resolve), and
 * the after-occlusion pass adds no direct light, as when it gathered none. A light no longer in a
 * scene (disposed) is forgotten; one in another scene is left alone.
 */
export function withLightsDark(scene: THREE.Object3D, draw: () => void): void {
  darkened.length = 0
  savedIntensity.length = 0
  for (const light of afterAoLights) {
    let root: THREE.Object3D = light
    while (root.parent) root = root.parent
    if (root === light) {
      afterAoLights.delete(light)
      continue
    }
    if (root !== scene) continue
    darkened.push(light)
    savedIntensity.push(light.intensity)
    light.intensity = 0
  }
  try {
    draw()
  } finally {
    for (let i = 0; i < darkened.length; i++) darkened[i].intensity = savedIntensity[i]
    darkened.length = 0
  }
}

/**
 * The mark of an object this walk moved (and only those: it never takes another layer's object back
 * to 0): a property read per object, not a WeakSet lookup.
 */
const MOVED = Symbol.for('afterAoMoved')
type Drawable = THREE.Object3D & { isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean; material?: THREE.Material | THREE.Material[]; [MOVED]?: boolean }

/** The walk's time has been reported (once, `console.info`). */
let reported = false

/** Every material of `o` is transparent and writes no depth (no allocation: it runs per object per frame). */
function seeThrough(material: THREE.Material | THREE.Material[] | undefined): boolean {
  if (!material) return false
  if (!Array.isArray(material)) return material.transparent === true && material.depthWrite === false
  for (let i = 0; i < material.length; i++) {
    const m = material[i]
    if (m.transparent !== true || m.depthWrite !== false) return false
  }
  return true
}

/** The walk's rule for object `o` alone (see `moveAfterAoObjects`); returns 1 when it moved it onto the layer. */
function settle(o: Drawable): number {
  // Only a drawable carries a material: the bones and groups (most of the walk) stop at one read.
  const material = o.material
  if (material === undefined || !(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return 0
  if (o[MOVED] === true) {
    // A material can turn see-through for a moment (a Spartan's fade, camo, a dissolve) and
    // back: the walk's move is undone as soon as the object no longer qualifies, or the
    // armor would stay off the occlusion and the outline mask for good.
    if (!seeThrough(material)) {
      o.layers.set(0)
      o[MOVED] = false
    }
  } else if (!(o.layers.mask & ~1) && seeThrough(material) && o.name !== METER_PROBE_NAME && o.userData.skyDomeMaterials === undefined) {
    // The sky dome's blended layers stay on the main layer: the game's composite (d538346b) hazes the
    // sky and the 01d297dc layer covers the dome, so the dome must be drawn before `AtmospherePass`.
    // Moved, it painted over both (Outlook's rings and stars, Solitude's nebula, seen 2026-12-01).
    o.layers.set(AFTER_AO_LAYER)
    o[MOVED] = true
    return 1
  }
  return 0
}

/**
 * settleAfterAo applies this frame's walk rule to object `o` alone, ahead of the walk: `o` ends on
 * the layer the walk would leave it on (a later walk finds nothing to do for it). `playerHide3d`
 * calls it before it takes a hidden player's pieces off their layers, so the walk, which does not
 * recognise those layers, has nothing left to judge on them.
 */
export function settleAfterAo(o: THREE.Object3D): void {
  settle(o as Drawable)
}

/**
 * THE FLAT LIST (the after-occlusion pass's fast path). The walk below collects, in walk order,
 * every visible object it reached whose `layers.mask` has `AFTER_AO_LAYER` (after `settle` ran on
 * it) and every visible `THREE.Light` it reached: exactly the objects the pass's render of the
 * whole scene would project for a camera on the layer alone. The pass temporarily sets this array
 * on the REAL scene's `children` and renders it, instead of three's `projectObject` walking the
 * whole scene graph (thousands of objects it only rejects; 4.2% of the main thread, 2026-11-28
 * profile, Streets). The real scene is used, not a proxy: three keeps one render state and one
 * light state per Scene object, and a lit material remembers the light-state version it last saw —
 * a second scene has a different version, so a material drawn in both the scene pass and this pass
 * would go through `getProgram` on every switch, twice a frame.
 *
 * Topmost only: once an object is collected, its descendants are not collected — three's
 * `projectObject` recurses into a collected object's children itself and reads no parent, and an
 * object collected under a collected ancestor would be projected twice (three's per-scene light
 * state would see a light twice). The walk still settles the descendants as always (a moved
 * object under a collected one keeps its layer state).
 *
 * Lights: every light the walk reaches with every ancestor visible is collected, whatever its
 * layer (three tests the layers at project time). Every `seenAfterAo` light is on this layer too,
 * and the collected set must contain exactly those visible lights (count and kinds), or three's
 * light state changes every pass and every lit material resolves its shader program again (the
 * `seenAfterAo` comment; it cost 8 ms a frame once).
 *
 * Unusable frames (then the pass renders the whole scene as before): the scene is not visible
 * (the walk ran over nothing), or the walk passed, as an ancestor of any collected object, a
 * `THREE.Group` with `renderOrder !== 0` — three would give the group's descendants its group
 * order, which a flat list cannot express (it taints whether the group is on the collected
 * objects' own path, or on the path to a light in a branch that collects nothing else).
 *
 * The list is this frame's only (cleared at each walk's start): the pass must render a list the
 * walk built for the same frame it is drawing.
 *
 * On the three we ship there is no walk (`collect`): the scene keeps the list of all that draws in it
 * (`drawsOf`), and every object of the pass is taken from there, not the topmost alone. The pass hands
 * three that list to draw each object by itself (`drawNext`), the scene's `children` untouched.
 */
const flatList: THREE.Object3D[] = []
/** The list holds every object of the pass (`collect`), not the topmost ones for three to walk into. */
let flatAlone = false
/** The current frame's collection is unusable (see the list's comment); a render must be full. */
let flatUnusable = true
/** Leaves with nothing to draw this frame left out of the flat list by the last walk (`emptyDraw`). */
let flatSkipped = 0

/** The last walk's count of leaves left out of the flat list because they draw nothing (`emptyDraw`). */
export function afterAoSkipped(): number {
  return flatSkipped
}

/**
 * The count three's `renderBufferDirect` would draw for `geometry` (before groups and wireframe),
 * or the instance count when it is instanced: zero or less means no fragment is drawn.
 */
function drawnCount(o: Drawable): number {
  const inst = o as Drawable & { isInstancedMesh?: boolean; count?: number; geometry?: THREE.BufferGeometry }
  if (inst.isInstancedMesh === true && inst.count === 0) return 0
  const g = inst.geometry as (THREE.BufferGeometry & { isInstancedBufferGeometry?: boolean; instanceCount?: number }) | undefined
  if (!g) return 1
  if (g.isInstancedBufferGeometry === true && g.instanceCount === 0) return 0
  const range = g.drawRange
  const n = g.index !== null ? g.index.count : g.attributes.position !== undefined ? g.attributes.position.count : Infinity
  return Math.min(range.start + range.count, n) - Math.max(range.start, 0)
}

const OBJECT_HOOK = THREE.Object3D.prototype.onBeforeRender
const OBJECT_AFTER_HOOK = THREE.Object3D.prototype.onAfterRender
const MATERIAL_HOOK = THREE.Material.prototype.onBeforeRender

/**
 * afterAoCensus: the drawables the last walk's flat list would draw (the collected objects and
 * their visible descendants on the layer), counted by kind: the object's name, else its parent's,
 * else its material's type. On demand only (`window.__it3dAfterAoCensus()` over CDP), never per
 * frame. Frustum culling is three's, so a count here is an upper bound on the pass's draw calls.
 */
export function afterAoCensus(): Record<string, number> {
  const out: Record<string, number> = {}
  const count = (o: THREE.Object3D): void => {
    const d = o as Drawable
    if ((d.isMesh || d.isPoints || d.isLine || d.isSprite) && (o.layers.mask & (1 << AFTER_AO_LAYER)) !== 0) {
      const m = Array.isArray(d.material) ? d.material[0] : d.material
      const kind = o.name || o.parent?.name || m?.type || 'unnamed'
      out[kind] = (out[kind] ?? 0) + 1
    }
    if (!flatAlone) for (const c of o.children) if (c.visible) count(c)
  }
  for (const o of flatList) count(o)
  out['(skipped: nothing to draw)'] = flatSkipped
  return out
}

declare global {
  interface Window {
    /** The after-occlusion pass's drawables by kind (`afterAoCensus`). */
    __it3dAfterAoCensus?: () => Record<string, number>
  }
}
try { window.__it3dAfterAoCensus = afterAoCensus } catch { /* no window (tests) */ }

/**
 * emptyDraw: `o` is a leaf (no children three would walk into), not a light, with no render hook
 * of its own (object or material: a hook may do work other draws depend on), and three would draw
 * nothing for it this frame: every material is `visible` false, or its instance count or draw
 * range is empty. Such an object still cost three a project, a sort slot and a full `setProgram`
 * (the uniform refresh) per material before the zero-sized draw, and a zero draw range still
 * issued a GL call. Leaving it out of the list draws exactly the same pixels; the others keep
 * their relative order (three's sort is stable on id).
 */
function emptyDraw(o: Drawable): boolean {
  if (o.children.length !== 0 || (o as { isLight?: boolean }).isLight === true) return false
  if (o.onBeforeRender !== OBJECT_HOOK || o.onAfterRender !== OBJECT_AFTER_HOOK) return false
  const material = o.material
  if (material === undefined) return false
  let anyVisible = false
  if (Array.isArray(material)) {
    for (let i = 0; i < material.length; i++) {
      if (material[i].onBeforeRender !== MATERIAL_HOOK) return false
      if (material[i].visible) anyVisible = true
    }
  } else {
    if (material.onBeforeRender !== MATERIAL_HOOK) return false
    anyVisible = material.visible
  }
  return !anyVisible || drawnCount(o) <= 0
}
/** A render-order Group sat on the path to a collected object this frame (see the list's comment). */
let flatGroupTainted = false

/**
 * The flat list this frame, or null when it is missing or unusable (render the whole scene). It is
 * taken once: a second call before the next walk answers null, so a pass that runs on a frame with
 * no walk (no scene pass) renders the whole scene rather than a list of objects from an older frame.
 */
export function afterAoList(): readonly THREE.Object3D[] | null {
  const list = flatUnusable || flatGroupTainted ? null : flatList
  flatUnusable = true
  return list
}

/** Whether each object of `afterAoList` is to be drawn alone (`drawNext`), or with its children. */
export function afterAoAlone(): boolean {
  return flatAlone
}

/** The walk's work over the scene's kept list of what draws: each object settled, the pass's own ones and the lights taken. Returns the moves. */
function collect(all: readonly Drawable[]): number {
  let moved = 0
  for (let i = 0; i < all.length; i++) {
    const o = all[i]
    moved += settle(o)
    const light = (o as { isLight?: boolean }).isLight === true
    if (!light && (o.layers.mask & (1 << AFTER_AO_LAYER)) === 0) continue
    if (!light && emptyDraw(o)) flatSkipped++
    else flatList.push(o)
  }
  flatUnusable = false
  return moved
}

/**
 * One object and its visible children (see `moveAfterAoObjects`). `collecting`: descend into this
 * branch with the flat list on. Returns the number of `settle`-moves (objects this branch put on
 * the layer). The flat-list state is tracked through the module booleans, not the return value.
 */
function visit(o: Drawable, collecting: boolean): number {
  const movedHere = settle(o)
  let collected = false
  if (collecting) {
    const l = o as Drawable & { isGroup?: boolean; isLight?: boolean }
    if (l.isGroup && o.renderOrder !== 0) {
      flatGroupTainted = true
    }
    if ((l.layers.mask & (1 << AFTER_AO_LAYER)) !== 0 || l.isLight) {
      // A leaf with nothing to draw is judged collected (the frame is usable, nothing below it)
      // but stays out of the list: three never projects it.
      if (!l.isLight && emptyDraw(o)) flatSkipped++
      else flatList.push(o)
      collected = true
      flatUnusable = false
    }
  }
  let moved = movedHere
  const children = shownOf(o)
  for (let i = 0; i < children.length; i++) {
    const c = children[i]
    if (c.it3dVisible !== false) {
      const n = visit(c as Drawable, collecting && !collected)
      moved += n
    }
  }
  if (moved > 0) flatUnusable = false
  return moved
}

/**
 * moveAfterAoObjects moves the scene's particle objects onto `AFTER_AO_LAYER`, which the main
 * scene pass does not draw: the ambient occlusion must not darken them, and a dedicated pass
 * draws them on the occluded image (`postFx3d`'s AfterAoPass).
 *
 * An object qualifies — a Mesh, Points, Line or Sprite — when every one of its materials is
 * transparent and writes no depth (a material array qualifies only when every entry does);
 * `layers.set` takes the object off layer 0 with it. The highlight meter probe (`METER_PROBE_NAME`)
 * is never moved (it meters the scene image from inside the scene pass), and neither is anything
 * already on a non-zero layer — which includes the objects this walk moved before, so a moved
 * object stays moved and a later walk finds nothing to do.
 *
 * The walk does not enter a hidden object (`visible` false) or its children: nothing under it is
 * drawn this frame, and the walk runs right before every draw, so an object shown again is
 * judged on the frame it shows. A moved object that is hidden keeps its layer until it shows.
 * No allocation per object (it runs every frame over a few thousand objects).
 *
 * Timed with `performance.now()`; the first walk past 1 ms is reported to the console, once, with
 * its time and the number of objects it moved.
 */
export function moveAfterAoObjects(scene: THREE.Object3D): void {
  const t0 = performance.now()
  flatList.length = 0
  flatUnusable = true
  flatGroupTainted = false
  flatSkipped = 0
  const all = scene.visible ? drawsOf(scene) : null
  flatAlone = all !== null
  const moved = all !== null ? collect(all as readonly Drawable[]) : scene.visible ? visit(scene as Drawable, true) : 0
  const ms = performance.now() - t0
  if (!reported && ms > 1) {
    reported = true
    console.info(`afterAoLayer3d: the after-occlusion walk took ${ms.toFixed(2)} ms and moved ${moved} objects`)
  }
}
