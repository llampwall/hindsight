// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sceneLoad.ts — A MATCH LOADED INTO A SCENE, WITHOUT REACT: the draw thread's version of
 * `Replay3DView`'s load effects, in the same order (map, variant layer, models and armor, the first
 * frame's pose, the warm-up, the first drawn frame), with the same waits.
 */
import * as THREE from 'three'

import { fetchBVHCache, uploadBVHCache } from '@/lib/api/standalone'

import type { LoadProgress3d } from '../../model/loading3d_logic'
import type { Action3dInputs } from '../action3dInputs'
import { ArmorLibrary } from '../armorLibrary3d'
import { SpartanArmory } from '../armory3d'
import { COMPILE_WAIT_MAX_MS, waitWhileLinking } from '../compileReady3d'
import { cssColor } from '../cssColor'
import { holdIndexReads } from '../indexField3d'
import { LoadGate } from '../loadGate3d'
import { mapFileAddress } from '../mapFileAddress3d'
import { loadLayerModel, loadMapModel } from '../mapModel'
import { applyMapOverrides } from '../mapOverrides3d'
import { fetchMesh } from '../meshFetch'
import { missingTexturesSince } from '../missingTextures3d'
import { mark, runWhenIdle, timed, timedSync } from '../perf3d'
import { preloadAssets3d } from '../preloadAssets3d'
import type { ReplayScene3d } from '../replayScene3d'
import { armorLibraryKey, cachedArmorLibrary, cachedLayerModel, cachedMapModel, cachedWeaponCoatLibrary, cachedWeaponModels, evictOtherLayers, evictOtherMaps, layerModelKey, mapModelKey, sessionAssetCache, storeArmorLibrary, storeLayerModel, storeMapModel, storeWeaponCoatLibrary, storeWeaponModels, weaponCoatLibraryKey, weaponModelsKey } from '../sessionAssetCache3d'
import { buildTracks3d } from '../tracks3d'
import { fetchVariantBuffer } from '../variantLayer'
import { waitWeaponModelBuilds } from '../weaponModelBuilds3d'
import { WeaponModels } from '../weaponModels3d'
import type { MatchSource, ViewState } from './protocol'

const NEUTRAL = new THREE.Color(0.8, 0.8, 0.8)
/** The view's own limits (`Replay3DView`). */
const MODELS_FIRST_WAIT_MS = 20_000
const ASSET_STALL_MS = 20_000
const ASSET_WAIT_CAP_MS = 600_000
const WARMUP_WAIT_MS = 2 * COMPILE_WAIT_MAX_MS + 30_000

export interface SceneLoad {
  scene: ReplayScene3d
  match: MatchSource
  progress: LoadProgress3d
  signal: AbortSignal
  /** Read at each use: the page can change them while the match loads. */
  view: () => ViewState
  inputs: () => Action3dInputs
  film: () => number
  /** What the match holds of the session's cache, given back when it closes. */
  onClose: (release: () => void) => void
  /** Map textures that did not load. */
  onMissing: (textures: number) => void
}

const bounded = (work: Promise<unknown>, ms: number) => Promise.race([work.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, ms))])

/** loadLayer downloads and places the match variant's objects; the map stays alone when it fails. */
async function loadLayer(load: SceneLoad): Promise<void> {
  const { scene, match, progress, signal } = load
  const path = match.variantPath
  if (!path) { progress.variantNone(); return }
  try {
    evictOtherLayers(path)
    let layer = cachedLayerModel(path)
    let pack: (() => ArrayBuffer) | null = null
    if (layer) {
      mark('cache-hit:layer')
      progress.variantBytes(1, 1)
      progress.step('variant-decode', 1, 1)
      progress.step('variant-index', 1, 1)
    } else {
      const [buffer, bvh] = await Promise.all([
        fetchVariantBuffer(path, signal, (loaded, total) => progress.variantBytes(loaded, total)),
        fetchBVHCache(path, signal),
      ])
      if (!buffer) progress.variantNone()
      else {
        layer = await loadLayerModel(buffer, scene.mapLight, (step, done = 0, total = 0) =>
          progress.step(step === 'materials' ? 'variant-decode' : 'variant-index', done, total), scene.textureLoader, bvh)
        storeLayerModel(path, layer)
        pack = layer.bvhUpload
      }
    }
    if (signal.aborted) return
    if (layer) {
      // Held before the scene draws it, until the match closes: what the cache still counts as free may be dropped.
      const key = layerModelKey(path)
      sessionAssetCache.acquire(key)
      load.onClose(() => { scene.detachLayer(); sessionAssetCache.release(key) })
      const { root } = layer
      if (scene.beginLayer(layer)) {
        progress.step('variant-compile', 0, 100)
        await scene.compileForCapture(root, (done, total) => { if (total > 0) progress.step('variant-compile', Math.round((70 * done) / total), 100) })
        if (signal.aborted) return
        await scene.compileForCapture(root)
        if (signal.aborted) return
        scene.finishLayer(layer)
        if (pack) runWhenIdle(() => { if (!signal.aborted && pack) void uploadBVHCache(path, pack(), signal) })
      }
    }
  } catch (err) {
    if (signal.aborted) return
    console.warn('draw thread: variant object layer not loaded, map stays alone', err)
  }
  progress.variantSettled()
}

/** weaponLibrary: the session's weapon models, sized again in the cache as each one arrives. */
function weaponLibrary({ scene, onClose }: SceneLoad, path: string, gate: LoadGate): WeaponModels {
  const key = weaponModelsKey(path)
  const kept = cachedWeaponModels(path)
  const weapons = kept ?? new WeaponModels(path, gate, undefined, undefined, undefined, scene.textureLoader, () => storeWeaponModels(path, weapons))
  if (kept) {
    mark('cache-hit:weapon-library')
    kept.useGate(gate)
  } else storeWeaponModels(path, weapons)
  sessionAssetCache.acquire(key)
  onClose(() => { scene.setWeaponModels(null); sessionAssetCache.release(key) })
  return weapons
}

/** armorLibrary: the same for the armor pieces and for the weapon coatings. */
function armorLibrary({ onClose }: SceneLoad, path: string, keyOf: (path: string) => string, cached: (path: string) => ArmorLibrary | undefined, store: (path: string, library: ArmorLibrary) => void): ArmorLibrary {
  const key = keyOf(path)
  const kept = cached(path)
  const library = kept ?? new ArmorLibrary(path, undefined, () => store(path, library))
  if (kept) mark('cache-hit:armor-library')
  else store(path, library)
  sessionAssetCache.acquire(key)
  onClose(() => sessionAssetCache.release(key))
  return library
}

/** loadScene loads `match` into `scene`; resolved once its first frame is drawn (or the load is aborted), with what a later document's new models are asked from. */
export async function loadScene(load: SceneLoad): Promise<{ weapons: WeaponModels | null; armory: SpartanArmory | null } | null> {
  const { scene, match, progress, signal, view, inputs, film } = load
  const gate = new LoadGate()
  const releaseIndexes = holdIndexReads()
  try {
    void waitWeaponModelBuilds(match.doc.matchId, gate, signal)
    const mapFile = await mapFileAddress(match.meshPath, signal)
    if (signal.aborted) return null
    evictOtherMaps(mapFile)
    let kept = cachedMapModel(mapFile)
    let pack: (() => ArrayBuffer) | null = null
    if (kept) {
      mark('cache-hit:map')
      progress.mapBytes(1, 1)
      progress.mapDownloaded()
      progress.step('decode', 1, 1)
      progress.step('index', 1, 1)
    } else {
      const start = performance.now()
      const [buffer, bvh] = await Promise.all([
        fetchMesh(mapFile, (loaded, total) => progress.mapBytes(loaded, total), signal),
        fetchBVHCache(match.meshPath, signal),
      ])
      progress.mapDownloaded()
      kept = await timed('map:load', () => loadMapModel(buffer, (step, done = 0, total = 0) =>
        progress.step(step === 'materials' ? 'decode' : 'index', done, total), scene.textureLoader, bvh, mapFile))
      if (signal.aborted) { kept.dispose(); return null }
      const missing = missingTexturesSince(start).length
      if (missing > 0) load.onMissing(missing)
      storeMapModel(mapFile, kept)
      pack = kept.bvhUpload
    }
    const model = kept
    progress.finish('decode')
    progress.finish('index')
    const mapKey = mapModelKey(mapFile)
    sessionAssetCache.acquire(mapKey)
    load.onClose(() => sessionAssetCache.release(mapKey))
    await gate.track(applyMapOverrides(model.root, signal))
    if (signal.aborted) return null
    await timed('map:capture-compile', () => scene.compileForCapture(model.root))
    if (signal.aborted) return null
    timedSync('map:attach', () => scene.attach(model, buildTracks3d(match.doc), (xuid) => cssColor(inputs().colorOfXuid(xuid), NEUTRAL)))
    // An export's own aids over the stored ones while it runs (`exportAidsNow`), as the view gives them.
    const actionInputs = () => {
      const base = inputs()
      const aids = scene.exportAidsNow(base.aids)
      return aids ? { ...base, aids } : base
    }
    scene.enableAction(match.doc, actionInputs, match.meshPath, match.mapEffects, match.killEffects)
    scene.setLook(view().look)
    scene.setResolutionCap(view().resolutionCap) // the labels' tiles are made for it in the warm-up
    scene.resize(view().width, view().height)

    // A map built before its collision index was kept has none yet: made here once, read by every later load.
    if (pack) runWhenIdle(() => { if (!signal.aborted && pack) void uploadBVHCache(match.meshPath, pack(), signal) })
    const layer = loadLayer(load)
    const weapons = match.weaponsPath ? weaponLibrary(load, match.weaponsPath, gate) : null
    if (weapons) scene.setWeaponModels(weapons)
    const armory = match.piecesPath && match.spartans
      ? new SpartanArmory(armorLibrary(load, match.piecesPath, armorLibraryKey, cachedArmorLibrary, storeArmorLibrary), match.spartans.players, gate, match.weaponsPath ?? undefined, undefined, false,
        match.weaponsPath ? armorLibrary(load, match.weaponsPath, weaponCoatLibraryKey, cachedWeaponCoatLibrary, storeWeaponCoatLibrary) : undefined)
      : null
    if (armory) scene.setSpartanArmory(armory)
    const unsubscribe = gate.subscribe(() => progress.step('assets', gate.finished, gate.started))
    preloadAssets3d(match.doc, weapons, armory)
    const poseFirstFrame = (compile: boolean) => {
      scene.setPov(view().pov)
      scene.setMode(view().mode)
      scene.primeFirstFrame(film(), compile)
      scene.preparePlayerRigs()
    }
    await scene.armsIndexed()
    if (signal.aborted) return null
    poseFirstFrame(false)
    await gate.idle(MODELS_FIRST_WAIT_MS, signal)
    if (signal.aborted) return null
    poseFirstFrame(true)
    await gate.idleWhileProgress(ASSET_STALL_MS, ASSET_WAIT_CAP_MS, signal)
    unsubscribe()
    if (signal.aborted) return null
    progress.finish('assets')
    scene.startRigPreload()
    await layer
    if (signal.aborted) return null

    scene.setPov(view().pov)
    scene.setMode(view().mode)
    scene.restageAvatars(film())
    scene.onWarmProgress = (done, total) => progress.step('warmup', done, total)
    await waitWhileLinking(timed('warmup', () => scene.warmUp()), WARMUP_WAIT_MS)
    scene.onWarmProgress = null
    if (signal.aborted) return null
    progress.finish('warmup')
    scene.warmShieldSurface()
    scene.render(film())
    await bounded(new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))), 500)
    scene.releaseHudWarm()
    scene.prepCorpses()
    scene.warmUpPlayer()
    progress.finish('first-frame')
    scene.releaseMapTexels()
    return { weapons, armory }
  } finally {
    releaseIndexes()
  }
}
