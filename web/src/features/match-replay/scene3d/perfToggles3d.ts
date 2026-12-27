// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'

import { readStoredFlag, subscribePreference, subscribeReset } from '../settings/replayPreferences'

/**
 * perfToggles3d.ts — the 3D view's performance knobs, read from the browser console at each frame.
 *
 * `window.__it3dPerfToggles` is created with every knob at its default when a 3D scene is built;
 * flipping one (`__it3dPerfToggles.variant = false`) takes effect at the next frame, so each cost can
 * be measured alone against `window.__it3dPerf`. A missing or malformed field reads as its default:
 * the page never depends on what the console wrote. The knobs in `PERF_DRAWER_ORDER` are also the
 * drawer's Performance switches: `currentPerfToggles` draws one only when both have it on.
 *
 *  - outline: the team outline's mask and line passes
 *  - ao: the ambient occlusion pass (also off when the drawer turns it off)
 *  - smaa: the antialiasing pass
 *  - bloom: the bloom pass (only while the drawer's Bloom setting has it in the chain)
 *  - postFx: every pass after the scene render (outline, ao, bloom, output, grade, smaa): the scene goes
 *    straight to the screen, tone mapped by the renderer (no AO, no grade, no SMAA)
 *  - minimap: the corner minimap (its image and its square)
 *  - map, variant: the map's and the variant layer's meshes (drawn and shadow casting)
 *  - backFaces: the dark back faces of the map's and layer's structure (`backFaces3d`)
 *  - depthPrepass: the map's merged surfaces draw their depth first, so hidden ones are not shaded (`depthPrepass3d`)
 *  - depthOnce: a map surface whose depth the prepass drew does not write it again (`depthOnce3d`)
 *  - programSort: the opaque draws group by the program three last used for their material (`opaqueSort3d`);
 *    off, three's own painter order, for the program-switch A/B
 *  - liveUploads: effect pools and strips upload only what changed in their live front (`liveUpload3d`); off, the whole array every frame
 *  - shadows: the shadow map follows the replay (off: it keeps its last state)
 *  - shadowSplit: the static map is kept in the shadow map (`shadowSplit3d`; off: every caster each update)
 *  - labels: the name tags and markers
 *  - labelsInPicture: on by default; the draw thread draws them in the picture (`labelPaint3d`); off, as HTML over it,
 *    which is how the page draws them when the scene runs there (the A/B of docs/FRAME-RATE.md section 21)
 *  - fogCull: off by default; on, the variant's batches leave out what lies past the fog (`layerBatch3d`)
 *  - fastWalk: the frame's matrix walk skips hidden and frozen subtrees (`matrixWalk3d`); off, three's own walk
 *  - singlePass: transparent double-sided materials draw in one pass (`singlePass3d`); off, three's two
 *  - batchOnce: off by default; on, a layer batch culls once per view (`layerBatch3d` cullOnce); off, on every render call
 *  - bodyCull: the Spartans' meshes are culled by their posed body (`bodyCull3d`); off, drawn unculled
 *  - probeVolumes: the level's Cubemap Volumes blended per pixel with box parallax, and the game's Fresnel (`probeAtlas3d`); off, each material's one probe and three's Fresnel
 *  - rayVerify: off by default; on, every map ray cast through `Ground` (`nearestCast3d`) also runs
 *    three's full `intersectObjects`, returns that result and records any difference on
 *    `window.__it3dRayVerify` (`rayVerifyOn`, read at each cast)
 *  - casterVerify: off by default; on, every sight cast of the surface caster (surfaceCaster3d)
 *    also runs the old path (never lists a cube), returns that answer and records any difference on
 *    `window.__it3dCasterVerify` (`casterVerifyOn`, read at each sight cast)
 *  - mapLamps, mapBaked, mapLayers, mapDetail, mapShadowSample, mapFog, mapFlat: one term each of the map's merged-surface
 *    shading (mapTerms3d, uniforms the merged program branches on, never a new program): the clustered lamp loop,
 *    the baked indirect light, the layer blend beyond the first layer, the normal maps and detail block (flat normals),
 *    three's shadow map lookups, the material's level fog, and (mapFlat off) a constant color right after the alpha cut
 *  - mapCut: with mapFlat off only, off skips that alpha cut too (mapTerms3d uMapTermsB.w), so the flat bound splits into
 *    the cut and the raster under it; with mapFlat on it changes nothing
 *  - mapLampShadows, mapLampGobos: the lamp loop's static shadow tile taps and gobo taps (mapTerms3d uMapTermsC.x, .y)
 *  - lampRangeFirst: on by default; the lamp loop skips a lamp out of its bounding sphere before reading its terms
 *    and near texels (mapTerms3d uMapTermsC.z), the same lamps skipped and the same picture; off reads them first,
 *    as before (the A/B of docs/FRAME-RATE.md section 14)
 *  - lampFacingFirst: on by default; the lamp loop skips a lamp the surface faces away from (N.L <= 0, so its diffuse
 *    and specular are 0) before its color, gobo and shadow taps, foliage excepted (mapTerms3d uMapTermsC.w), the same
 *    picture; off goes on as before (the A/B of docs/FRAME-RATE.md section 14)
 *  - lampShadowPacked: on by default; a lamp shadow tap reads its four depths in one fetch, from a tile texel that
 *    packs its +x, +y and +x+y neighbours in g, b, a (lampShadows3d packShadowNeighbors, mapTerms3d uMapTermsD.x),
 *    the same depths and blend; off reads the four texels' r as before (the A/B of docs/FRAME-RATE.md section 14)
 *  - pyramidBlitGate: on by default; the depth pyramid copies the prepass depth only on a frame that can start a test
 *    (no answer in flight, `pyramidEvery` allowing), the only frames that use the copy (mapCullPyramid3d); off copies
 *    it every armed frame as before
 *  - bakedHwProbe: off by default; on, the baked light reads a probe's irradiance with one hardware bilinear fetch
 *    instead of four texel fetches blended in the shader (mapTerms3d BAKED_PROBE_FILTER), on every grafted material;
 *    the hardware's fixed-point weights make it a near match, not bit for bit (docs/FRAME-RATE.md section 14)
 *  - mapCull: on by default; on, the instanced map batches and their prepass and back siblings draw the main scene
 *    pass from their own list, the hidden placed objects' entries at 0 (`mapCull3d`); off, three's list
 *  - meterCull: on by default since 2026-12-20 (docs/FRAME-RATE.md section 12: the meter pass's GPU
 *    -40% Live Fire, -80% Aquarius, the metered answer identical; off is today's full list); on, the exposure meter's draw
 *    (`autoExposure3d`'s 192 x 108 lighting-only image) reads the instanced batches' culled list for
 *    this frame's camera (`mapCull3d` `withMeterPass`) instead of three's full one, so the metered
 *    frame's ~200 extra calls and ~20M extra triangles drop to the main pass's culled ones
 *  - hudHold: off by default, a diagnostic only (docs/FRAME-RATE.md, Round 1's HUD ceiling); on, the
 *    shield screen, the reticle and the scope sight screen keep their last completed paint and skip new
 *    paints (and so their uploads and shield readbacks) while the replay goes on: the HUD freezes
 *  - scopeHold: off by default, a diagnostic only (docs/FRAME-RATE.md, Round 5 step 1); on, the weapon's sight
 *    screen keeps its last paint while it stays up; showing and hiding it, the reticle, the shield and the rest of
 *    the HUD stay live
 *  - scopeLinear: off by default, a Round 5 step 1 prototype: the scope's additive light reaches the 3D
 *    pass as a half-float texture of its own float16 layer, with no canvas readback; the cover is unchanged
 *    (`reticleScreens`, `hudLight3d`, `ReplayHud3d`)
 *  - drawFamilies: off by default, a diagnostic only (docs/FRAME-RATE.md, Round 5 step 2): each draw goes
 *    through a wrapper named for its family (`rbdEligible`, `rbdSkinned`, ...) so a CPU profile splits three's
 *    per-draw cost by family; same draws, same order, same state (`drawFamilies3d`)
 *  - flatDraw: on by default (off: three draws everything); meshes three has drawn once are drawn by our own path
 *    (`flatDraw3d`, docs/RETAINED-RENDERER.md): the same draws, order and values, less script per draw
 *  - flatDrawVerify: off by default, a diagnostic only: under `flatDraw` every material is taken as still and read in
 *    full all the same; `window.__it3dFlatDraw.moved` names each value that changed, so what may be marked still
 *  - exposureFreeze, exposureDiscard: off by default, diagnostics only (docs/FRAME-RATE.md, Round 4's
 *    exposure meter cost); on, the picture's exposure is held at the value `auto.exposure` gave when the
 *    knob turned on (`exposureHold`): freeze stops the meter entirely, discard keeps the meter running
 *    and never lets its answer reach the screen
 *  - shieldSurface: on by default (docs/FRAME-RATE.md section 10, Round 3: the Live Fire recharge 44 to
 *    51 fps off, 65 to 72 on, the same picture); on, and when the renderer's context has the needed
 *    extension, the shield screen is produced as one view-sized texture on the main renderer's own
 *    context (`shieldSurfaceGpu`) and handed to `HudLightPass.setSurface`, instead of the
 *    CPU-cover-into-canvas plus two side WebGL contexts plus canvas re-upload path
 *    (`shieldScreenPaint`, `hudWarpGpu`), which stays for frames the surface cannot draw. Off (the
 *    console) draws the canvas path on every frame.
 *  - pixelRatio: a number forces the drawing buffer's pixel ratio; null keeps the view's own
 *  - pyramidPace: unset ('off') by default, a diagnostic only (docs/FRAME-RATE.md, Round 6 step 2): 'record'
 *    keeps each film frame's cull flags, 'read' and 'skip' replay them with the pyramid's answer read and
 *    discarded or not read at all (`pyramidPace3d`, read there, not by `readPerfToggles`)
 *  - meterLand: unset by default: another thread reads the exposure meter's image (`meterAnswer3d`); 'buffer' reads it here, as before.
 *  - answerRead: unset by default: that thread, and the pyramid's, read behind a fence (`cardRead3d`); 'canvas' reads through a 2D canvas, as before.
 *  - pyramidLand: unset ('thread') by default: how the pyramid's answer is read, 'thread' by another thread from a
 *    picture of it, 'mid' inside the frame's step, 'start' at the frame's start, 'latch' at the start after the
 *    fence was seen passed (also what 'thread' falls back to)
 *    (`pyramidPace3d`, read there, not by `readPerfToggles`)
 *  - pyramidEvery: unset (1) by default, a Round 6 candidate: a new pyramid test (and so its answer's read) at most
 *    once every this many frames, 1 to 8, the boxes grown for the older answer (`pyramidPace3d`, read there)
 */

export interface PerfToggles {
  outline: boolean
  ao: boolean
  smaa: boolean
  volumetric: boolean
  lightCones: boolean
  bloom: boolean
  postFx: boolean
  minimap: boolean
  map: boolean
  variant: boolean
  backFaces: boolean
  depthPrepass: boolean
  depthOnce: boolean
  programSort: boolean
  liveUploads: boolean
  shadows: boolean
  shadowSplit: boolean
  labels: boolean
  labelsInPicture: boolean
  fogCull: boolean
  fastWalk: boolean
  bodyCull: boolean
  batchOnce: boolean
  singlePass: boolean
  probeVolumes: boolean
  /** Prepare the native map atlas before the first capture compile. Read once at map load. */
  oneMapCompile: boolean
  /** Warm player copies with the reflection they actually carry. Read at map load. */
  onePlayerCompile: boolean
  /** Omit the color program of a shadow-only batch outside the compiling camera's layers. */
  skipShadowColorCompile: boolean
  /** Compile only what can draw: no map node hidden for good, and no more than the masks for the outline. */
  compileDrawnOnly: boolean
  /** Drop an unused Three material label on submission. Set before the first compile. */
  omitShaderName: boolean
  /** Drop unused Three cube dimensions in probe atlas shaders only. Set before compile. */
  omitAtlasCubeUV: boolean
  /** Share a 112-row probe table where it fits. Set before opening a map. */
  padProbeTable: boolean
  /** Load-time experiment. Keep the six lamp-shadow samples in one loop in the driver. */
  loopLampShadowTaps: boolean
  rayVerify: boolean
  casterVerify: boolean
  mapLamps: boolean
  mapBaked: boolean
  mapLayers: boolean
  mapDetail: boolean
  mapShadowSample: boolean
  mapFog: boolean
  mapFlat: boolean
  mapCut: boolean
  mapLampShadows: boolean
  mapLampGobos: boolean
  lampRangeFirst: boolean
  lampFacingFirst: boolean
  lampShadowPacked: boolean
  pyramidBlitGate: boolean
  bakedHwProbe: boolean
  mapCull: boolean
  meterCull: boolean
  hudHold: boolean
  scopeHold: boolean
  scopeLinear: boolean
  drawFamilies: boolean
  flatDraw: boolean
  flatDrawVerify: boolean
  exposureFreeze: boolean
  exposureDiscard: boolean
  shieldSurface: boolean
  poseAhead: boolean
  pixelRatio: number | null
}

export const PERF_TOGGLES_DEFAULT: Readonly<PerfToggles> = Object.freeze({
  outline: true,
  ao: true,
  smaa: true,
  volumetric: true,
  lightCones: true,
  bloom: true,
  postFx: true,
  minimap: true,
  map: true,
  variant: true,
  backFaces: true,
  depthPrepass: true,
  depthOnce: true,
  programSort: true,
  liveUploads: true,
  shadows: true,
  shadowSplit: true,
  labels: true,
  labelsInPicture: true,
  fogCull: false,
  fastWalk: true,
  bodyCull: true,
  // Off by default: the 2026-11-23 A/B in the app (Empyrean CTF a129c58d, rounds 2-3) measured
  // 21.1 ms a frame with it off against 22.55 ms on, the fastest of the three variants in every round.
  batchOnce: false,
  singlePass: true,
  probeVolumes: true,
  oneMapCompile: true,
  onePlayerCompile: true,
  skipShadowColorCompile: true,
  compileDrawnOnly: true,
  omitShaderName: false,
  omitAtlasCubeUV: false,
  padProbeTable: false,
  loopLampShadowTaps: false,
  rayVerify: false,
  casterVerify: false,
  mapLamps: true,
  mapBaked: true,
  mapLayers: true,
  mapDetail: true,
  mapShadowSample: true,
  mapFog: true,
  mapFlat: true,
  mapCut: true,
  mapLampShadows: true,
  mapLampGobos: true,
  lampRangeFirst: true,
  lampFacingFirst: true,
  lampShadowPacked: true,
  pyramidBlitGate: true,
  bakedHwProbe: false,
  // On by default from 2026-12-18 (Jordan): the instanced batches' own draw list (`mapCull3d`), every map's
  // batches registered (plants, Forge layer batches); off draws three's list.
  mapCull: true,
  meterCull: true,
  hudHold: false,
  scopeHold: false,
  scopeLinear: false,
  drawFamilies: false,
  flatDraw: true,
  flatDrawVerify: false,
  exposureFreeze: false,
  exposureDiscard: false,
  shieldSurface: true,
  poseAhead: false,
  pixelRatio: null,
})

const FLAGS = ['outline', 'ao', 'smaa', 'volumetric', 'lightCones', 'bloom', 'postFx', 'minimap', 'map', 'variant', 'backFaces', 'depthPrepass', 'depthOnce', 'programSort', 'liveUploads', 'shadows', 'shadowSplit', 'labels', 'labelsInPicture', 'fogCull', 'fastWalk', 'bodyCull', 'batchOnce', 'singlePass', 'probeVolumes', 'oneMapCompile', 'onePlayerCompile', 'skipShadowColorCompile', 'compileDrawnOnly', 'omitShaderName', 'omitAtlasCubeUV', 'padProbeTable', 'loopLampShadowTaps', 'rayVerify', 'casterVerify', 'mapLamps', 'mapBaked', 'mapLayers', 'mapDetail', 'mapShadowSample', 'mapFog', 'mapFlat', 'mapCut', 'mapLampShadows', 'mapLampGobos', 'lampRangeFirst', 'lampFacingFirst', 'lampShadowPacked', 'pyramidBlitGate', 'bakedHwProbe', 'mapCull', 'meterCull', 'hudHold', 'scopeHold', 'scopeLinear', 'drawFamilies', 'flatDraw', 'flatDrawVerify', 'exposureFreeze', 'exposureDiscard', 'shieldSurface', 'poseAhead'] as const

/** The pixel ratios accepted from the console. */
const RATIO_MIN = 0.25
const RATIO_MAX = 3

/** readPerfToggles: the knobs `raw` asks for, each missing or malformed field at its default; writes into `out`. */
export function readPerfToggles(raw: unknown, out: PerfToggles): PerfToggles {
  const src = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  for (const k of FLAGS) out[k] = typeof src[k] === 'boolean' ? (src[k] as boolean) : PERF_TOGGLES_DEFAULT[k]
  const r = src.pixelRatio
  out.pixelRatio = typeof r === 'number' && Number.isFinite(r) && r >= RATIO_MIN && r <= RATIO_MAX ? r : null
  return out
}

declare global {
  interface Window {
    __it3dPerfToggles?: Partial<PerfToggles>
  }
}

/** installPerfToggles: put the knobs on `window` at their defaults, unless the console already set some. */
export function installPerfToggles(): void {
  if (typeof window === 'undefined') return
  if (typeof window.__it3dPerfToggles !== 'object' || window.__it3dPerfToggles === null) window.__it3dPerfToggles = { ...PERF_TOGGLES_DEFAULT }
}

/** rayVerifyOn: the console's `rayVerify` knob now (read at each map ray cast, without a full read of the knobs). */
export function rayVerifyOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.rayVerify === true
}

/** poseAheadOn: the console's `poseAhead` knob now (read by the draw thread at each signal, without a full read of the knobs). */
export function poseAheadOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.poseAhead === true
}

/** hudHoldOn: the console's `hudHold` knob now (read at each HUD paint, without a full read of the knobs). */
export function hudHoldOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.hudHold === true
}

/** scopeHoldOn: the console's `scopeHold` knob now (read at each scope paint, without a full read of the knobs). */
export function scopeHoldOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.scopeHold === true
}

/** scopeLinearOn: the console's `scopeLinear` knob now (read at each scope paint, without a full read of the knobs). */
export function scopeLinearOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.scopeLinear === true
}

/** drawFamiliesOn: the console's `drawFamilies` knob now (read at each draw, without a full read of the knobs). */
export function drawFamiliesOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.drawFamilies === true
}

/** exposureFreezeOn: the console's `exposureFreeze` knob now (read at the frame's start, before the
 *  knobs are read in full, for the surface caster's build budget). */
export function exposureFreezeOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.exposureFreeze === true
}

/**
 * exposureHold: one frame of the exposure-hold rule (the `exposureFreeze` / `exposureDiscard`
 * diagnostics). Both knobs off, today's path: the frame shows `current` (what `auto.exposure` gives)
 * and the meter runs (`meter`: 'run'). Either knob on, the displayed exposure is held: `previous` is
 * the value captured on the first held frame (`undefined`: not captured yet, so this frame captures
 * `current` and holds it), shown from then on without calling `auto.exposure` again; the capture
 * happens the first frame the knob is seen. `exposureFreeze` (which wins if both are on) also stops
 * the meter (`meter`: 'skip'). `current` is asked only when the frame needs the live value (an unheld
 * frame and the capture frame), so a held frame past the capture never calls it.
 */
export function exposureHold(freeze: boolean, discard: boolean, previous: number | null | undefined, current: () => number | null): { show: number | null; held: number | null | undefined; meter: 'run' | 'skip' } {
  if (!freeze && !discard) return { show: current(), held: undefined, meter: 'run' }
  const value = previous === undefined ? current() : previous
  return { show: value, held: value, meter: freeze ? 'skip' : 'run' }
}

/** shieldSurfaceOn: the console's `shieldSurface` knob now (read at each shield paint, without a full read of
 *  the knobs); on unless the console set it to false (a knob object the console made before the defaults
 *  were installed may not hold the field). */
export function shieldSurfaceOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.shieldSurface !== false
}

/** casterVerifyOn: the console's `casterVerify` knob now (read at each sight cast, without a full read of the knobs). */
export function casterVerifyOn(): boolean {
  return typeof window !== 'undefined' && window.__it3dPerfToggles?.casterVerify === true
}

/**
 * The knobs the drawer's Performance section also switches, costliest first (GPU ms measured on
 * Aquarius 2026-12-05: back faces about 2, shadow updates 0.7-0.8, light cones 0.5, outline 0.1,
 * SMAA 0.08; probe volumes and name tags not measured). Each is a persisted setting, on by default;
 * the scene draws a knob only when both the drawer and the console have it on.
 */
export type PerfDrawerKnob = 'backFaces' | 'shadows' | 'lightCones' | 'outline' | 'smaa' | 'probeVolumes' | 'labels'

export const PERF_DRAWER_ORDER: readonly PerfDrawerKnob[] = ['backFaces', 'shadows', 'lightCones', 'outline', 'smaa', 'probeVolumes', 'labels']

export const PERF_DRAWER_KEYS: Readonly<Record<PerfDrawerKnob, string>> = {
  backFaces: 'replay-3d-perf-back-faces',
  shadows: 'replay-3d-perf-shadow-updates',
  lightCones: 'replay-3d-perf-light-cones',
  outline: 'replay-3d-perf-outline',
  smaa: 'replay-3d-perf-smaa',
  probeVolumes: 'replay-3d-perf-probe-volumes',
  labels: 'replay-3d-perf-name-tags',
}

/** The drawer's values, read from storage once and kept current by the preference subscriptions (never a storage read per frame). */
let drawerPerf: Record<PerfDrawerKnob, boolean> | null = null

function drawerPerfNow(): Record<PerfDrawerKnob, boolean> {
  if (drawerPerf) return drawerPerf
  const d = {} as Record<PerfDrawerKnob, boolean>
  for (const k of PERF_DRAWER_ORDER) {
    const key = PERF_DRAWER_KEYS[k]
    d[k] = readStoredFlag(key, true)
    subscribePreference(key, (raw) => { d[k] = raw === 'true' })
    subscribeReset(key, () => { d[k] = true })
  }
  drawerPerf = d
  return d
}

/** currentPerfToggles: the knobs on `window` now, each drawer-switched one ANDed with the drawer's setting, read into `out`. */
export function currentPerfToggles(out: PerfToggles): PerfToggles {
  readPerfToggles(typeof window === 'undefined' ? undefined : window.__it3dPerfToggles, out)
  const d = drawerPerfNow()
  for (const k of PERF_DRAWER_ORDER) out[k] = out[k] && d[k]
  return out
}

/** One group of the scene census: visible meshes, their draw objects and triangles. */
export interface CensusRow {
  path: string
  meshes: number
  batched: number
  instanced: number
  skinned: number
  materials: number
  triangles: number
}

/**
 * sceneCensus: the visible meshes of `scene` grouped by their ancestors' names `levels` (2) down
 * (`window.__it3dSceneCensus()`, for the console's draw-call budget): where the draws go. Counts
 * every visible mesh, frustum culled or not.
 */
export function sceneCensus(scene: THREE.Object3D, levels = 2): CensusRow[] {
  const rows = new Map<string, CensusRow & { mats: Set<string> }>()
  const walk = (o: THREE.Object3D, path: string, depth: number) => {
    if (!o.visible) return
    const here = depth <= levels ? `${path}/${o.name || o.type}` : path
    const m = o as THREE.Mesh
    if (m.isMesh) {
      let r = rows.get(here)
      if (!r) rows.set(here, (r = { path: here, meshes: 0, batched: 0, instanced: 0, skinned: 0, materials: 0, triangles: 0, mats: new Set() }))
      r.meshes++
      if ((m as unknown as THREE.BatchedMesh).isBatchedMesh) r.batched++
      if ((m as THREE.InstancedMesh).isInstancedMesh) r.instanced++
      if ((m as THREE.SkinnedMesh).isSkinnedMesh) r.skinned++
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) r.mats.add(mat.uuid)
      const g = m.geometry
      const n = g.index ? g.index.count : (g.getAttribute('position')?.count ?? 0)
      r.triangles += Math.round(n / 3) * ((m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1)
    }
    for (const c of o.children) walk(c, here, depth + 1)
  }
  walk(scene, '', 0)
  return [...rows.values()].map(({ mats, ...r }) => ({ ...r, materials: mats.size })).sort((a, b) => b.meshes - a.meshes)
}

/**
 * walkCensus: what three's per-render matrix walk visits (every object under an auto-updated
 * parent, visible or not), grouped by path three levels down: the objects, how many are hidden,
 * and the bones among them (`window.__it3dWalkCensus()`).
 */
export function walkCensus(scene: THREE.Object3D): { path: string; objects: number; hidden: number; bones: number }[] {
  const rows = new Map<string, { path: string; objects: number; hidden: number; bones: number }>()
  const walk = (o: THREE.Object3D, path: string, depth: number, hidden: boolean) => {
    const here = depth <= 3 ? `${path}/${o.name || o.type}` : path
    const h = hidden || !o.visible
    let r = rows.get(here)
    if (!r) rows.set(here, (r = { path: here, objects: 0, hidden: 0, bones: 0 }))
    r.objects++
    if (h) r.hidden++
    if ((o as THREE.Bone).isBone) r.bones++
    for (const c of o.children) if (c.matrixWorldAutoUpdate) walk(c, here, depth + 1, h)
  }
  walk(scene, '', 0, false)
  return [...rows.values()].sort((a, b) => b.objects - a.objects)
}

declare global {
  interface Window {
    __it3dSceneCensus?: (levels?: number) => CensusRow[]
    __it3dWalkCensus?: () => ReturnType<typeof walkCensus>
    __it3dMaterialChurn?: () => { name: string; type: string; bumps: number }[]
    __it3dMaterialTrap?: (ms: number) => Promise<{ stack: string; n: number }[]>
  }
}

/** installSceneCensus: `window.__it3dSceneCensus()` reads `scene`'s census (`sceneCensus`). */
export function installSceneCensus(scene: THREE.Object3D): void {
  if (typeof window === 'undefined') return
  window.__it3dSceneCensus = (levels?: number) => sceneCensus(scene, levels)
  window.__it3dWalkCensus = () => walkCensus(scene)
  const versions = new WeakMap<THREE.Material, number>()
  window.__it3dMaterialChurn = () => materialChurn(scene, versions)
  window.__it3dMaterialTrap = materialTrap
}

/**
 * materialTrap records, for `ms` milliseconds, the call stacks that bump a material's version (its`
 * needsUpdate or alphaTest setters), most frequent first: what makes three resolve a program again.
 */
export function materialTrap(ms: number): Promise<{ stack: string; n: number }[]> {
  const proto = THREE.Material.prototype
  const keys = ['needsUpdate', 'alphaTest'] as const
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)!] as const)
  const counts = new Map<string, number>()
  for (const [k, d] of saved) {
    Object.defineProperty(proto, k, {
      ...d,
      set(this: THREE.Material, v: unknown) {
        const before = this.version
        d.set!.call(this, v)
        if (this.version !== before) {
          const stack = (new Error().stack ?? '').split('\n').slice(2, 7).map((s) => s.trim()).join(' < ')
          const key = `${k}: ${stack}`
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
      },
    })
  }
  return new Promise((resolve) => setTimeout(() => {
    for (const [k, d] of saved) Object.defineProperty(proto, k, d)
    resolve([...counts].map(([stack, n]) => ({ stack, n })).sort((a, b) => b.n - a.n).slice(0, 20))
  }, ms))
}

/**
 * materialChurn: the materials under `scene` whose version moved since the last call (a `needsUpdate`
 * that makes three resolve the material's program again at its next draw), most bumps first.
 */
export function materialChurn(scene: THREE.Object3D, versions: WeakMap<THREE.Material, number>): { name: string; type: string; bumps: number }[] {
  const out = new Map<THREE.Material, number>()
  scene.traverse((o) => {
    const m = (o as THREE.Mesh).material
    for (const x of Array.isArray(m) ? m : m ? [m] : []) {
      const before = versions.get(x)
      if (before !== undefined && x.version !== before) out.set(x, x.version - before)
      versions.set(x, x.version)
    }
  })
  return [...out].map(([m, bumps]) => ({ name: m.name, type: m.type, bumps })).sort((a, b) => b.bumps - a.bumps).slice(0, 40)
}
