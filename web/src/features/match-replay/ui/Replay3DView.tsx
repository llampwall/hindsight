// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * Replay3DView — THE REPLAY'S 3D VIEW, laid over the 2D canvas, in the same frame.
 *
 * It doesn't own time: the page's playback advances `frameRef` (scrub bar, timeline,
 * shortcuts, sound) and the view reads it on every screen frame. The followed player is
 * the page's POINT OF VIEW; with no point of view, the roster's first player.
 *
 * The mesh (hundreds of MiB, cached locally on the machine) streams down when the view
 * opens, never before: the 2D view alone doesn't pay for it. Loaded on demand
 * (`React.lazy`), the view also keeps three.js out of the page's bundle. Once opened, it
 * stays mounted when going back to the 2D view (`active` false: no more rendering), so it
 * can light back up without reloading the map.
 *
 * The match variant's object layer (`variantPath`) downloads alongside the map and gets
 * prepared once the map is placed (`useVariantLayer`). The load is one honest progress
 * (`LoadProgress3d`): map and variant downloads, decode, ray index, variant preparation, models,
 * shader warm-up (with the variant posed, so its shaders compile too) and a first drawn frame.
 * The view reports `ready` only when all of them are over.
 */
import { guardHudScene, hudWarmFrame, warmHudMount } from './hudMountWarm'
import { resolveToken } from '@/lib/accessibility/resolveToken'
import { buildLivesByXuid } from '../model/livesPosition'
import { inkArgb } from '../model/aimHud'
import { DAMAGE_ARC_URL } from './damageArcPaint'
import { PROBE_READOUT_CLASS, VIEW_GRIP_CLASS } from './probeChrome'
import type { MatchScoreboardRow } from '@/lib/api/types'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import * as THREE from 'three'

import { cancelFrame, requestFrame } from '@/lib/frameClock'
import { framesPerSecond } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { useReplaySpartans, type ReplayArmorSource } from '@/lib/replay/spartanArmor'

import { registerReplay3DExport } from '../export/replay3dExportStore'
import { registerOverviewSource, useOverviewShown } from './overviewSource'
import { registerCameraScriptHost } from '../scene3d/cameraScriptStore'
import { sixteenByNineBox } from '../model/aspectLockLogic'
import { newPlaybackMeter, recordFrame, recordScript } from '../model/playbackMeter_logic'
import { frameColumn, frameRecorder } from '../scene3d/frameRecord3d'
import { hudHoldOn, scopeHoldOn } from '../scene3d/perfToggles3d'

import { IDLE_WAKE_EVENTS, IdleDraw } from './idleDraw'
import { LOAD_STALL_MS, LoadProgress3d, phaseSeconds, sceneLoadSignal, type LearnedCosts3d, type LoadState } from '../model/loading3d_logic'
import { reportClientError } from '@/lib/clientLog'
import { clearFreshRetry, notePageLoad, retryOnFreshPage } from './freshPageRetry3d'
import { LoadProfile3d } from './loadProfile3d'
import { installLayersHook } from './layersHook'
import { missingTexturesSince } from '../scene3d/missingTextures3d'
import { FreezeWatch3d } from './freezeWatch3d'
import { diagnostics, whileDiagnostics } from '../settings/diagnostics3d'
import { peekSessionRenderer } from '../scene3d/sessionRenderer3d'
import { hudLevelOf } from '../model/hudLevel'
import type { ReplayLocale } from '../i18n/i18n'
import { SCENE3D_TEXT } from '../i18n/scene3dText'
import type { Action3dInputs, PageAction3dInputs } from '../scene3d/action3dInputs'
import { ArmorLibrary } from '../scene3d/armorLibrary3d'
import { SpartanArmory } from '../scene3d/armory3d'
import { COMPILE_WAIT_MAX_MS } from '../scene3d/compileReady3d'
import { mark, runWhenIdle, timed, timedSync } from '../scene3d/perf3d'
import { cssColor } from '../scene3d/cssColor'
import { mapFileAddress } from '../scene3d/mapFileAddress3d'
import { loadMapModel } from '../scene3d/mapModel'
import { LoadGate } from '../scene3d/loadGate3d'
import { waitWeaponModelBuilds } from '../scene3d/weaponModelBuilds3d'
import { applyMapOverrides } from '../scene3d/mapOverrides3d'
import { preloadAssets3d } from '../scene3d/preloadAssets3d'
import { fetchMesh } from '../scene3d/meshFetch'
import {
  armorLibraryKey, cachedArmorLibrary, cachedMapModel, cachedWeaponCoatLibrary, cachedWeaponModels, evictOtherMaps, mapModelKey,
  sessionAssetCache, storeArmorLibrary, storeMapModel, storeWeaponCoatLibrary, storeWeaponModels,
  weaponCoatLibraryKey, weaponModelsKey,
} from '../scene3d/sessionAssetCache3d'
import { fetchBVHCache, uploadBVHCache } from '@/lib/api/standalone'
import { ReplayScene3d, type CameraMode3d, type PovStatus } from '../scene3d/replayScene3d'
import type { SceneView3d } from '../scene3d/topDownLogic'
import { buildTracks3d } from '../scene3d/tracks3d'
import { WeaponModels } from '../scene3d/weaponModels3d'
import { useReplay3dAids } from '../settings/useReplay3dAids'
import { useReplay3dAspectLock } from '../settings/useReplay3dAspectLock'
import { useReplay3dFov } from '../settings/useReplay3dFov'
import { useReplay3dLook } from '../settings/useReplay3dLook'
import { useReplay3dNavpointOpacity } from '../settings/useReplay3dNavpointOpacity'
import { useReplay3dResolution } from '../settings/useReplay3dResolution'
import { RESOLUTION_3D_CAP } from '../scene3d/settledResize3d'
import type { ReplayWindowBounds } from '../model/replayWindow'
import { ReplayHud3d } from './ReplayHud3d'
import { listenerOfCamera } from '../scene3d/soundListener3d'
import { holdIndexReads } from '../scene3d/indexField3d'
import { prepareFootsteps } from '../sound/footstepSound'
import type { SoundListener } from '../sound/soundSpatial'
import { ReplayCadence3d } from './ReplayCadence3d'
import { ReplayLoading3d } from './ReplayLoading3d'
import { useMapCallouts } from './useMapCallouts'
import { loadNameplates } from '../model/nameplates'
import { useMinimap3d } from './useMinimap3d'
import { useSurfaceProbe } from './useSurfaceProbe'
import { useViewGripTuner } from './useViewGripTuner'
import { useVariantLayer } from './useVariantLayer'

/** The frame record's columns the frame loop writes (`frameRecord3d`). */
const RECORD_SCRIPT = frameColumn('script')
const RECORD_HUD_HOLD = frameColumn('hudHold')
const RECORD_SCOPE_HOLD = frameColumn('scopeHold')

const NEUTRAL = new THREE.Color(0.8, 0.8, 0.8)
const MB = 1024 * 1024
/** The session renderer for a load report's counts, never made for it. */
const sessionRendererOrNull = () => peekSessionRenderer()
/** The models' wait: over after this long with none finished, or at the cap. */
const ASSET_STALL_MS = 20_000
const ASSET_WAIT_CAP_MS = 180_000
/** How long the load waits on the warm-up: its two compiles' own limits (the scene's, the minimap's) and its passes. */
const WARMUP_WAIT_MS = 2 * COMPILE_WAIT_MAX_MS + 30_000
/** The stall watchdog's period. */
const STALL_CHECK_MS = 5000

/** Where each map's last load times are kept (this viewer's browser only: a bar's weights, nothing more). */
const loadTimesKey = (meshPath: string | null | undefined) => `it3d:load-times:${meshPath ?? ''}`

/** The phase seconds of this map's last load here; none when unknown or storage is unavailable. */
function readLoadTimes(meshPath: string | null | undefined): LearnedCosts3d {
  try {
    const raw = window.localStorage.getItem(loadTimesKey(meshPath))
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? (parsed as LearnedCosts3d) : {}
  } catch {
    return {}
  }
}

function writeLoadTimes(meshPath: string | null | undefined, times: LearnedCosts3d): void {
  try { window.localStorage.setItem(loadTimesKey(meshPath), JSON.stringify(times)) } catch { /* the bar falls back to its estimates */ }
}
/** How far a pointer may move (CSS px) over the minimap before it is a drag, not a click. */
const MINIMAP_DRAG_PX = 4

/**
 * loadDocumentFor: the document the scene loads with, given the one it loaded with and the latest.
 * The loaded one stays while the latest is of the same match (a growing film's later rebuild, taken in
 * place by `extendDocument`); a document of another match is a new load.
 */
export function loadDocumentFor(loaded: ReplayDocumentReady, latest: ReplayDocumentReady): ReplayDocumentReady {
  return loaded.matchId === latest.matchId ? loaded : latest
}

/**
 * downloadMapModel fetches the map's GLB with its ray-index sidecar and decodes them. A function of
 * its own so the downloaded GLB (hundreds of MB) is named only here: in the scene effect, an inner
 * closure that outlives the load (the scene's color callback, the idle upload) keeps that
 * function's whole closure context, and with it every variable an inner closure uses (V8), alive
 * for the scene's lifetime.
 */
async function downloadMapModel(
  meshPath: string,
  /** The map file's own address (`mapFileAddress`): the GLB comes from it, the index from the match's. */
  mapFile: string,
  onProgress: (loaded: number, total: number) => void,
  onStep: Parameters<typeof loadMapModel>[1],
  ktx2: Parameters<typeof loadMapModel>[2],
  signal: AbortSignal,
  onDownloaded: () => void,
): ReturnType<typeof loadMapModel> {
  const [buffer, bvhCache] = await Promise.all([fetchMesh(mapFile, onProgress, signal), fetchBVHCache(meshPath, signal)])
  onDownloaded()
  return timed('map:load', () => loadMapModel(buffer, onStep, ktx2, bvhCache, mapFile))
}

export interface Replay3DViewProps {
  meshPath: string
  /** The variant's object layer, placed on the map once loaded; null with no layer. */
  variantPath: string | null
  /** True while the server still checks or builds the variant layer: the load waits for it. */
  variantPending?: boolean
  variantProgress?: number
  /** The served folder of weapon models (`weaponModels3d`), loaded on demand; null with no models. */
  weaponsPath: string | null
  /** The match players' armor (manifest and piece library), placed once it arrives; null with no armor. */
  armor: ReplayArmorSource | null
  doc: ReplayDocumentReady
  frameRef: RefObject<number>
  viewpoint: string | null
  colorOfXuid: (xuid: string) => string | null
  locale: ReplayLocale
  width: number
  height: number
  /** A reduced corner view: smaller loading and status text. */
  compact?: boolean
  /**
   * The view fills its container whatever the 16:9 lock and the Resolution setting say (the
   * broadcast operator's picture, already a 16:9 box): no bars and no window growing; the
   * Resolution setting still caps the drawing buffer's height.
   */
  fill?: boolean
  /** False when 3D is turned off: the view stays mounted (map loaded) but renders no more frames. */
  active?: boolean
  /** What the page has already computed to draw the action (shots, deaths, colors, drawer). */
  action: PageAction3dInputs
  /** The page's gameplay window: it realigns the HUD clock with the match, like the timeline. */
  playWindow: ReplayWindowBounds | null
  /**
   * The match's time limit (in ms, from the context's regulation time): the HUD clock counts
   * down from it. `null` = variant with no known limit: it shows elapsed time instead.
   */
  timeLimitMs: number | null
  /** The sound listener: the rendered frame's camera, `null` when the view isn't rendering. */
  soundListenerRef?: RefObject<SoundListener | null>
  /** The drawing view: the perspective 3D view (default) or the orthographic top-down. */
  view?: SceneView3d
  /** Called on a click inside the corner minimap (while the 3D view draws it): the page opens the 2D view. */
  onMinimapClick?: () => void
  /** The camera mode, chosen by the page's control bar (`cameraChoiceLogic`). In free view
   *  `viewpoint` is the player followed last: the free camera starts behind him. */
  cameraMode: CameraMode3d
  /** Called with each load state (download, decoding, assets, warm-up, ready, error), so a
   *  page can show the scene's real progress and know when it is ready. */
  onLoadState?: (load: LoadState) => void
  /** Hides the HUD (the map intro flythrough, `intro/useMapIntro`). */
  hideHud?: boolean
  /** The match's scoreboard rows, for the HUD paint warm-up's scoreboard sample (`hudPaintWarm`). */
  scoreboardSheet?: ReadonlyArray<MatchScoreboardRow>
}

export const Replay3DView = memo(function Replay3DView({
  meshPath, variantPath, variantPending = false, variantProgress, weaponsPath, armor, doc, frameRef, viewpoint, colorOfXuid, locale, width, height, compact = false, fill = false, active = true, action, playWindow, timeLimitMs, soundListenerRef, onLoadState, view = '3d', onMinimapClick, cameraMode: mode, hideHud = false, scoreboardSheet,
}: Replay3DViewProps) {
  // The latest sheet and colors, read when the warm-up starts (the sheet can arrive after the mount).
  const scoreboardRef = useRef({ sheet: scoreboardSheet ?? [], colorOfXuid })
  scoreboardRef.current = { sheet: scoreboardSheet ?? [], colorOfXuid }
  const t = SCENE3D_TEXT[locale]
  const hostRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<ReplayScene3d | null>(null)
  const gateRef = useRef<LoadGate | null>(null)
  const weaponsRef = useRef<WeaponModels | null>(null)
  const armoryRef = useRef<SpartanArmory | null>(null)
  // The scene whose map is placed: what the variant layer waits for before loading.
  const [mapScene, setMapScene] = useState<ReplayScene3d | null>(null)
  // The drawer's "Map effects" switch, read as the match opens (`enableAction`): it decides whether
  // the level effects layer is built for this match; set from the look below on every render.
  const mapEffectsRef = useRef(false)
  const killEffectsRef = useRef(true)
  // The document the scene LOADED with: the first one of this match. A later document of the same
  // match (a growing film rebuilt while it is played) extends the open scene in place
  // (`extendDocument`, below) and never reloads it; only another match does. The load-time effects
  // key on `loadDoc`; what follows the film as it grows (the HUD, the film's rate) reads `doc`.
  const [heldLoadDoc, setHeldLoadDoc] = useState(doc)
  const loadDoc = loadDocumentFor(heldLoadDoc, doc)
  if (loadDoc !== heldLoadDoc) setHeldLoadDoc(loadDoc)
  // One progress per map and loaded document: the loaders report into it, the view shows its snapshot.
  const progress = useMemo(() => new LoadProgress3d(undefined, readLoadTimes(meshPath)), [meshPath, loadDoc])
  // With diagnostics on (diagnostics3d), every load reports itself to the server (loadProfile3d):
  // opened with the load, closed once. Off, no profile exists.
  const profileRef = useRef<LoadProfile3d | null>(null)
  useEffect(() => {
    let live = true
    let profile: LoadProfile3d | null = null
    // Closing the app does not unmount the view: the page going away reports the load as left
    // (a ready one still reports ready), or a window closed inside AFTER_READY_MS loses it.
    const onPageHide = () => profile?.finish('left', progress, sessionRendererOrNull)
    window.addEventListener('pagehide', onPageHide)
    void diagnostics().then((s) => {
      if (!live || !s.enabled) return
      profile = new LoadProfile3d(meshPath ?? '')
      profileRef.current = profile
      // The GPU's name read now, under the load screen, never at the report's write.
      const renderer = sessionRendererOrNull()
      if (renderer) LoadProfile3d.noteContext(renderer.getContext())
    })
    return () => {
      live = false
      window.removeEventListener('pagehide', onPageHide)
      profile?.finish('left', progress, sessionRendererOrNull)
      if (profileRef.current === profile) profileRef.current = null
    }
  }, [progress, meshPath])
  useEffect(() => {
    if (!variantPending) return
    progress.variantBuilding(variantProgress)
    profileRef.current?.noteVariantBuilding()
  }, [progress, variantPending, variantProgress])
  const [load, setLoad] = useState<LoadState>(() => progress.snapshot())
  const onLoadStateRef = useRef(onLoadState)
  onLoadStateRef.current = onLoadState
  const onMinimapClickRef = useRef(onMinimapClick)
  onMinimapClickRef.current = onMinimapClick
  useEffect(() => {
    onLoadStateRef.current?.(load)
  }, [load])
  // One render per visible change (a tenth of a percent, the phase, the count), not one per chunk.
  useEffect(() => {
    let shown = ''
    const push = () => {
      const next = progress.snapshot()
      const key = next.kind === 'loading'
        ? `${next.phase}|${Math.floor(next.fraction * 1000)}|${next.phase === 'download' ? Math.floor(next.done / MB) : next.done}|${next.total}`
        : next.kind
      if (key === shown) return
      shown = key
      document.documentElement.dataset.it3dSceneLoad = sceneLoadSignal(next)
      if (next.kind === 'ready') {
        const report = progress.report()
        console.info('3D replay: load', report)
        writeLoadTimes(meshPath, phaseSeconds(report.phasesMs))
        profileRef.current?.ready(progress, sessionRendererOrNull)
        // Everything is uploaded: the map's texture levels leave the CPU (`texelRelease3d`).
        sceneRef.current?.releaseMapTexels()
      } else if (next.kind === 'error') {
        profileRef.current?.finish(next.stalled ? `stalled:${next.stalled}` : 'error', progress, sessionRendererOrNull)
      }
      setLoad(next)
    }
    push()
    return progress.subscribe(push)
  }, [progress, meshPath])
  // The stall watchdog: a load with no progress at all for LOAD_STALL_MS fails with the phase it
  // sat in, shown on screen and written to server.log, instead of spinning forever. Time the page
  // was blocked (this timer came late: a synchronous compile wait) is not silence.
  useEffect(() => {
    let lastTick = performance.now()
    const timer = window.setInterval(() => {
      const tick = performance.now()
      const late = tick - lastTick - STALL_CHECK_MS
      lastTick = tick
      const state = progress.snapshot()
      if (state.kind !== 'loading') {
        window.clearInterval(timer)
        return
      }
      const stalled = progress.checkStall(LOAD_STALL_MS, late > STALL_CHECK_MS ? late : 0)
      if (stalled) {
        window.clearInterval(timer)
        const message = `match load made no progress for ${LOAD_STALL_MS / 1000} s in phase "${stalled}"`
        console.error(`3D replay: ${message}`, progress.report())
        reportClientError('load-stalled', message, JSON.stringify(progress.report()))
      }
    }, STALL_CHECK_MS)
    return () => window.clearInterval(timer)
  }, [progress])
  const [loadId, setLoadId] = useState(0)
  const [povStatus, setPovStatus] = useState<PovStatus>('none')
  // The first published player: the default follow target when the page has no point of view.
  const [fallbackPov, setFallbackPov] = useState<string | null>(null)
  // Colors change (theme) without reloading the map: construction reads the latest one.
  const colorRef = useRef(colorOfXuid)
  useEffect(() => {
    colorRef.current = colorOfXuid
  }, [colorOfXuid])
  // The action layers re-read their inputs on every frame: theme and drawer change without
  // rebuilding the scene. Analysis aids are specific to 3D: the view adds them in here.
  const { aids } = useReplay3dAids()
  const inputs = useMemo<Action3dInputs>(() => ({ ...action, aids }), [action, aids])
  const actionRef = useRef(inputs)
  useEffect(() => {
    actionRef.current = inputs
  }, [inputs])

  // THE SCENE, one per mesh and per document: download, decode, then attach.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const scene = new ReplayScene3d(host)
    gateRef.current = new LoadGate()
    setLoadId((id) => id + 1)
    const abort = new AbortController()
    // The match's weapon models build on the server from now on (one batch per kind): the load
    // waits on the batch, counted by the gate, and the weapon model files are fetched once it has
    // settled (`fetchMesh`), so they answer from the cache.
    void waitWeaponModelBuilds(loadDoc.matchId, gateRef.current, abort.signal)
    // The footsteps' moments are read from the film here, in slices, not at the first sound click.
    void gateRef.current.track(prepareFootsteps(loadDoc, abort.signal))
    let alive = true
    const onProgress = (loaded: number, total: number) => {
      if (alive) progress.mapBytes(loaded, total)
    }
    const onStep = (step: 'materials' | 'index', done = 0, total = 0) => {
      if (alive) progress.step(step === 'materials' ? 'decode' : 'index', done, total)
    }
    /** The cache key this scene holds its map by, once it holds it. */
    let mapPinned: string | null = null
    notePageLoad()
    const loadStart = performance.now()
    void (async () => {
      try {
        // The map is filed under its file's own address, so another match on it finds it too.
        const mapFile = await mapFileAddress(meshPath, abort.signal)
        if (!alive) return
        // The previous match's map (released by its cleanup) is disposed now, not kept, unless it is
        // this one: see evictOtherMaps.
        evictOtherMaps(mapFile)
        let model = cachedMapModel(mapFile)
        // Packs the freshly built ray index to store server-side, once the map is shown; stays
        // null on a cache hit (the cached model's own index was already good) and when a used
        // sidecar matched (`loadMapModel`'s `bvhUpload` is then null too).
        let packBvhUpload: (() => ArrayBuffer) | null = null
        if (model) {
          // Warm load: the map is already decoded and indexed, from an earlier match on it this
          // session. Nothing to download, decode, or fetch a ray-index sidecar for: the progress
          // jumps straight to done, and nothing new needs to be uploaded.
          mark('cache-hit:map')
          progress.mapBytes(1, 1)
          progress.mapDownloaded()
          progress.step('decode', 1, 1)
          progress.step('index', 1, 1)
          progress.finish('decode')
          progress.finish('index')
        } else {
          // The sidecar is small next to the GLB: fetched alongside it, never after, so a cache
          // hit never adds a round trip to the critical path.
          model = await downloadMapModel(meshPath, mapFile, onProgress, onStep, scene.textureLoader, abort.signal, () => {
            if (alive) progress.mapDownloaded()
          })
          if (!alive) {
            model.dispose()
            return
          }
          // Textures that did not load (`missingTextures3d`): after earlier matches on this page,
          // the same map loads whole on a fresh one (`freshPageRetry3d`); otherwise it draws
          // without them and the load report lists them.
          const missing = missingTexturesSince(loadStart).length
          if (missing > 0 && retryOnFreshPage(meshPath, `${missing} map texture(s) did not load`)) {
            model.dispose()
            return
          }
          progress.finish('decode')
          progress.finish('index')
          storeMapModel(mapFile, model)
          packBvhUpload = model.bvhUpload
        }
        // Pinned from here: the waits below must not let the cap evict the map this match is about to draw.
        mapPinned = mapModelKey(mapFile)
        sessionAssetCache.acquire(mapPinned)
        // Jordan's texture overrides (`mapOverrides3d`): on every load, cache hit included (the
        // previous load's are put back first), before the compile and the warm-up see the map.
        const overriding = applyMapOverrides(model.root, abort.signal)
        await (gateRef.current?.track(overriding) ?? overriding)
        if (!alive) return
        // The probe captures inside `attach` draw the map for the first time: its programs are
        // compiled off the main thread first.
        await timed('map:capture-compile', () => scene.compileForCapture(model.root))
        if (!alive) return
        const posedModel = model
        const tracks = buildTracks3d(loadDoc)
        timedSync('map:attach', () => scene.attach(posedModel, tracks, (xuid) => cssColor(colorRef.current(xuid), NEUTRAL)))
        // The layers re-read these inputs every frame. During an export the scene's aids choice
        // (`exportAids`, set by the export before its first frame) stands in for the stored aids
        // for the export's duration only; otherwise the inputs pass through unchanged. The same
        // getter serves a later document's layers (`extendDocument` rebuilds them with it).
        scene.enableAction(loadDoc, () => {
          const base = actionRef.current
          const exportAids = scene.exportAidsNow(base.aids)
          return exportAids === null ? base : { ...base, aids: exportAids }
        }, meshPath, mapEffectsRef.current, killEffectsRef.current)
        sceneRef.current = scene
        setMapScene(scene)
        setFallbackPov(tracks.players[0]?.xuid ?? null)
        // Off the critical path, after an idle moment (so the browser gets to paint first): a map
        // built before this shipped has no sidecar yet (`bvhCache` null); this is the lazy upload
        // that gives it one, read back by every later load of the same build. Never runs on a
        // cache hit or when a used sidecar already matched (`packBvhUpload` null either way).
        // Packing itself (`serializeBVHCache`, real work for a map the size of Streets) happens
        // here too, not before: see `mapModel.ts`'s `bvhUpload` doc comment.
        if (packBvhUpload) {
          const pack = packBvhUpload
          runWhenIdle(() => {
            if (abort.signal.aborted) return
            void uploadBVHCache(meshPath, pack(), abort.signal)
          })
        }
        if (missingTexturesSince(loadStart).length === 0) clearFreshRetry(meshPath)
      } catch (err) {
        if (!alive) return
        console.error('3D replay: map load', err)
        // After earlier matches on this page, a failed map load is tried once on a fresh page.
        if (retryOnFreshPage(meshPath, `the map did not load (${err instanceof Error ? err.message : String(err)})`)) return
        reportClientError('map-load', err, meshPath)
        // The load report records the error's text (a failed load once recorded none, 2026-12-03).
        progress.fail(`map load: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`)
      }
    })()
    return () => {
      alive = false
      abort.abort()
      sceneRef.current = null
      setMapScene(null)
      scene.dispose()
      if (mapPinned) sessionAssetCache.release(mapPinned)
    }
  }, [meshPath, loadDoc, progress])
  const variantSettled = useVariantLayer(mapScene, variantPath, variantPending, progress)
  const spartansQuery = useReplaySpartans(armor)
  const spartans = spartansQuery.data
  const piecesPath = armor?.piecesPath ?? null
  // The armor still in flight: the model-wait loop reads it, without re-running its effect.
  const waitingArmor = useRef(false)
  const armorLoading = !!armor && spartansQuery.fetchStatus === 'fetching' && !spartans
  useEffect(() => {
    waitingArmor.current = armorLoading
  }, [armorLoading])
  // The desired point of view and camera, read by the trial frame before opening.
  const warmRef = useRef<{ pov: string | null; mode: CameraMode3d }>({ pov: null, mode })
  useEffect(() => {
    if (!mapScene || !weaponsPath) return
    const key = weaponModelsKey(weaponsPath)
    let weapons = cachedWeaponModels(weaponsPath)
    if (weapons) {
      mark('cache-hit:weapon-library')
      weapons.useGate(gateRef.current ?? undefined)
    } else {
      weapons = new WeaponModels(
        weaponsPath, gateRef.current ?? undefined, undefined, undefined, undefined, mapScene.textureLoader,
        // Re-sizes this SAME cache entry (no dispose, `SessionCache3d.set`'s same-value path) every
        // time a new weapon/Spartan/grenade GLB finishes loading: without this, `loadedBytes()` at
        // store time (just the index, nothing decoded yet) would stay ~0 forever and the library
        // would never count against the cap or be evicted (`storeWeaponModels`'s own doc comment).
        () => storeWeaponModels(weaponsPath, weapons!),
      )
      storeWeaponModels(weaponsPath, weapons)
    }
    sessionAssetCache.acquire(key)
    weaponsRef.current = weapons
    mapScene.setWeaponModels(weapons)
    return () => {
      weaponsRef.current = null
      mapScene.setWeaponModels(null)
      sessionAssetCache.release(key)
    }
  }, [mapScene, weaponsPath])
  useEffect(() => {
    if (!mapScene || !piecesPath || !spartans) return
    const key = armorLibraryKey(piecesPath)
    let library = cachedArmorLibrary(piecesPath)
    if (library) mark('cache-hit:armor-library')
    else {
      library = new ArmorLibrary(piecesPath, undefined, () => storeArmorLibrary(piecesPath, library!))
      storeArmorLibrary(piecesPath, library)
    }
    sessionAssetCache.acquire(key)
    // The weapon-coating library (swatches, coating tables, weapon-piece GLBs): the same session
    // cache as armor-lib/weapon-lib, so a later match whose players share a weapon's coating or
    // swatch with an earlier one neither refetches nor redecodes it. Previously built fresh inside
    // every `SpartanArmory` instance (`libraryArme`, one per match, thrown away with it) — the
    // actual cause of `/api/weapons` swatch/coating requests repeating on every warm step.
    let weaponKey: string | null = null
    let libraryArme: ArmorLibrary | undefined
    if (weaponsPath) {
      weaponKey = weaponCoatLibraryKey(weaponsPath)
      libraryArme = cachedWeaponCoatLibrary(weaponsPath)
      if (libraryArme) mark('cache-hit:weapon-coat-library')
      else {
        libraryArme = new ArmorLibrary(weaponsPath, undefined, () => storeWeaponCoatLibrary(weaponsPath, libraryArme!))
        storeWeaponCoatLibrary(weaponsPath, libraryArme)
      }
      sessionAssetCache.acquire(weaponKey)
    }
    // The library (geometries, textures, coatings) is session-cached and NOT owned by this armory:
    // `ownsLibrary: false` keeps `dispose()` from releasing it, since this cache's own release
    // below (and eventual eviction) is what frees it. Same for `libraryArme` (implicit:
    // `ownsLibraryArme` is false whenever a `libraryArme` argument is given at all).
    const armory = new SpartanArmory(library, spartans.players, gateRef.current ?? undefined, weaponsPath, undefined, false, libraryArme)
    armoryRef.current = armory
    mapScene.setSpartanArmory(armory)
    preloadAssets3d(loadDoc, null, armory)
    return () => {
      armoryRef.current = null
      mapScene.setSpartanArmory(null)
      sessionAssetCache.release(key)
      if (weaponKey) sessionAssetCache.release(weaponKey)
    }
  }, [mapScene, piecesPath, spartans, loadDoc, weaponsPath])
  // The models (weapons, armor, arms): counted by the gate, over when it stays idle.
  const [assetsFor, setAssetsFor] = useState<ReplayScene3d | null>(null)
  useEffect(() => {
    if (!mapScene) return
    const gate = gateRef.current!
    const abort = new AbortController()
    const deadline = performance.now() + 20_000
    // The step is over only when the gate stays idle (`finish` below): more models may follow.
    const count = () => progress.step('assets', gate.finished, gate.started)
    const unsubscribe = gate.subscribe(count)
    count()
    void (async () => {
      preloadAssets3d(loadDoc, weaponsRef.current, null)
      while (waitingArmor.current && performance.now() < deadline && !abort.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (abort.signal.aborted) return
      preloadAssets3d(loadDoc, null, armoryRef.current)
      // The first frame's pose, under the loading screen: it requests what the view shows first
      // (the held first-person rig, gated) and, with `compile`, starts the background shader
      // compile, without drawing frames nobody sees.
      const poseFirstFrame = (compile: boolean) => {
        mapScene.setPov(warmRef.current.pov)
        mapScene.setMode(warmRef.current.mode)
        mapScene.primeFirstFrame(frameRef.current ?? 0, compile)
        // The followed player's carried rigs, dressed and painted, inside the gate's wait below:
        // made after the first frame, their first use froze the shown match.
        mapScene.preparePlayerRigs()
      }
      // The same requests early, as soon as what they need exists (the armory, here; the
      // first-person index, `armsIndexed`), so the rig and its paint load alongside the other
      // models instead of after them (gate-idle-2, 4.7 s mean on 32 warm opens, 2026-12-04).
      // Only with the armor in hand: the rig's paint is the followed player's armor. The pose
      // after gate-idle-1 stays (the final first-frame pose, and the compile); posing twice
      // requests nothing twice (`primeFirstFrame`).
      let posed = false
      if (!waitingArmor.current) {
        void mapScene.armsIndexed().then(() => {
          if (abort.signal.aborted || posed) return
          timedSync('early-first-frame', () => poseFirstFrame(false))
        })
      }
      await timed('gate-idle-1', () => gate.idle(Math.max(0, deadline - performance.now()), abort.signal))
      if (abort.signal.aborted) return
      posed = true
      timedSync('test-render', () => poseFirstFrame(true))
      // Past the first deadline, waited on for as long as models keep arriving: a big match's armor
      // dressed after ready otherwise, each outfit linking its programs in a draw.
      const result = await timed('gate-idle-2', () => gate.idleWhileProgress(ASSET_STALL_MS, ASSET_WAIT_CAP_MS, abort.signal))
      if (abort.signal.aborted) return
      if (result.timedOut || waitingArmor.current) console.warn('3D replay: load timeout exceeded', gate.pending + Number(waitingArmor.current))
      progress.finish('assets')
      setAssetsFor(mapScene)
      // The loading screen is gone: start the deferred first-person preload now, off the critical path.
      mapScene.startRigPreload()
    })()
    return () => { unsubscribe(); abort.abort() }
  }, [mapScene, loadDoc, frameRef, progress])
  // With the models loaded and the variant posed (or absent): the shaders compile, then one frame
  // is drawn and presented. Only then is the scene ready.
  const assetsReady = !!mapScene && assetsFor === mapScene
  // With the map (and the variant, when present) attached and the models still loading: the
  // scene's programs start compiling now, off the main thread and undrawn (`precompile`, the
  // warm-up's own first compile), so the warm-up's compile later finds most of them linked
  // (warmup-compile 3.6 s mean, 17.0 s p90, over 32 warm opens, 2026-12-04). The warm-up itself
  // is unchanged: it compiles and draws everything, including what arrives after this. A task
  // later, so the attach's frame paints first, and after any lamp shadow render (`precompile`
  // waits for it); cancelled with the view.
  useEffect(() => {
    if (!mapScene || !variantSettled || assetsReady) return
    const abort = new AbortController()
    const start = setTimeout(() => { void mapScene.precompile(abort.signal) }, 0)
    return () => { clearTimeout(start); abort.abort() }
  }, [mapScene, variantSettled, assetsReady])
  useEffect(() => {
    if (!mapScene || !assetsReady || !variantSettled) return
    const abort = new AbortController()
    const bounded = (work: Promise<unknown>, ms: number) => new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timeout)
        abort.signal.removeEventListener('abort', finish)
        resolve()
      }
      const timeout = setTimeout(finish, ms)
      abort.signal.addEventListener('abort', finish, { once: true })
      void work.then(finish, finish)
    })
    // The in-play HUD mounts now, under the pre-game page, and stays mounted through ready
    // (`hudMountWarm`): its canvases are built and first painted during the warm-up.
    setHudFor(mapScene)
    void (async () => {
      mapScene.setPov(warmRef.current.pov)
      mapScene.setMode(warmRef.current.mode)
      // What the load brought in since the first frame's pose (outfits, weapon coats) goes on the
      // players now, so the warm-up below compiles and draws it.
      timedSync('restage-avatars', () => mapScene.restageAvatars(frameRef.current ?? 0))
      mapScene.onWarmProgress = (done, total) => progress.step('warmup', done, total)
      // The film's own weapon icons and medal art, for the HUD paint warm-up's image kinds.
      mapScene.hudPaintSources = { kills: action.kills, doc: loadDoc, scoreboard: scoreboardRef.current }
      // Bounded by the compile's own limit, not 20 s: a cold warm-up runs 55 to 96 s (2026-11-30),
      // and a cut-off one left its programs to link inside the final render and the first frames
      // after ready.
      await bounded(timed('warmup', () => mapScene.warmUp()), WARMUP_WAIT_MS)
      mapScene.onWarmProgress = null
      if (abort.signal.aborted) return
      progress.finish('warmup')
      // The HUD's states its opening frame does not show (`hudMountWarm`): the hip reticle's hit
      // tick, kill marker, sprint and bloom, in the enemy ink too, the damage ring, and every sight
      // screen the match's weapons can show. A 2D canvas's first paint of a new draw builds a GPU
      // program that blocks the view for seconds. Gate-tracked: the load waits for it.
      const sightKeys = Object.values(loadDoc.weaponLabels ?? {}).map((l) => l.key).filter((k): k is string => !!k)
      const dpr = window.devicePixelRatio || 1
      const enemyHex = resolveToken('team-enemy')
      const arcImage = new Image()
      arcImage.src = DAMAGE_ARC_URL
      const hudWarm = timed('hud-mount-warm', async () => {
        await arcImage.decode().catch(() => undefined)
        return warmHudMount({ keys: sightKeys, width: Math.round(window.innerWidth * dpr), height: Math.round(window.innerHeight * dpr), enemyInk: enemyHex ? inkArgb(enemyHex) : null, arcImage: arcImage.naturalWidth > 0 ? arcImage : null })
      })
      void gateRef.current?.track(hudWarm)
      await bounded(hudWarm, 15_000)
      if (abort.signal.aborted) return
      // The shieldSurface knob's GPU materials, compiled and drawn once now, whether or not the
      // knob is on (CLAUDE.md "Anything new that draws"; `shieldSurfaceGpu.ts`/`ReplayScene3d.warmShieldSurface`).
      timedSync('shield-surface-warmup', () => mapScene.warmShieldSurface())
      if (abort.signal.aborted) return
      timedSync('final-render', () => mapScene.render(frameRef.current ?? 0))
      // Two animation frames: the drawn frame has gone to the screen (bounded: a hidden tab has none).
      await bounded(timed('first-frame-wait', () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))), 500)
      if (abort.signal.aborted) return
      // The marker looks drawn under the pre-game page since the warm-up come down before it lifts.
      mapScene.releaseHudWarm()
      // The first frame is on screen: front the hidden corpse copies the first deaths would
      // otherwise pay lazily, off the load's critical path.
      mapScene.prepCorpses()
      // Warm the followed player's first-person rigs (every weapon he carries) off the load's
      // critical path; a followed-player change is picked up by placeAvatars (armsPlayerReady).
      mapScene.warmUpPlayer()
      progress.finish('first-frame')
    })()
    return () => abort.abort()
  }, [mapScene, assetsReady, variantSettled, frameRef, progress, loadDoc])
  // A later document of the open match (same matchId, `loadDocumentFor`): the scene takes it
  // (`extendDocument`: tracks and action layers rebuilt against it), and the weapons, grenades and
  // armor new in it are requested. `mapScene` is set only after `enableAction`, so the scene is
  // ready to take it; a document that arrived during the load is taken as soon as the map is
  // placed. Whatever is new links after ready (no warm-up).
  useEffect(() => {
    if (!mapScene || doc === loadDoc) return
    mapScene.extendDocument(doc)
    preloadAssets3d(doc, weaponsRef.current, armoryRef.current)
  }, [mapScene, doc, loadDoc])
  const pov = viewpoint ?? fallbackPov
  useEffect(() => {
    warmRef.current = { pov, mode }
  }, [pov, mode])
  const ready = load.kind === 'ready'
  // The in-play HUD (`hudMountWarm`): mounted from the warm-up on, once. While the load runs it reads
  // the scene through a guard that holds its light (replayed at ready), and the film frame of the
  // follow's first living moment, at the first-person level, so its own effects paint the reticle,
  // shield, slot backdrop, wires and weapon corner under the pre-game page.
  const [hudFor, setHudFor] = useState<ReplayScene3d | null>(null)
  const hudMounted = ready || (!!mapScene && hudFor === mapScene)
  const hudGuard = useMemo(() => guardHudScene(sceneRef), [mapScene]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (ready) hudGuard.release()
  }, [ready, hudGuard])
  const docTracks = doc.tracks
  const livesByXuid = useMemo(() => buildLivesByXuid(docTracks), [docTracks])
  const readyRef = useRef(ready)
  readyRef.current = ready
  const hudFrameRef = useMemo(() => ({
    get current(): number {
      const frame = frameRef.current ?? 0
      return readyRef.current || !pov ? frame : hudWarmFrame(livesByXuid.get(pov), frame)
    },
  }) as RefObject<number>, [frameRef, livesByXuid, pov])
  // The shared index reads (the 19.7 MB weapon index) stay shared for the whole load, however long
  // a rebuild makes it, and for SHARED_INDEX_MS after ready (`holdIndexReads`).
  useEffect(() => {
    if (ready) return
    return holdIndexReads()
  }, [ready])
  // The playback meter: the loop records each drawn frame (no allocation), the corner reads it.
  const meterRef = useRef(newPlaybackMeter())
  const readProfile = useCallback(() => sceneRef.current?.profile ?? null, [])
  useEffect(() => {
    if (ready) sceneRef.current?.setPov(pov)
  }, [ready, pov])
  useEffect(() => {
    if (ready) sceneRef.current?.setMode(mode)
  }, [ready, mode])
  // The match clock's 12:00 on the film (the HUD's play window): the map's moving nodes run from it.
  const matchStartMs = playWindow?.startMs ?? null
  useEffect(() => {
    if (ready) sceneRef.current?.setMatchStart(matchStartMs)
  }, [ready, matchStartMs])
  useEffect(() => {
    if (ready) sceneRef.current?.setView(view)
  }, [ready, view])
  // A click on the corner minimap (a pointerup without a drag inside its square, while the 3D view
  // draws it) opens the 2D view. Captured on the host, before the canvas's camera gestures see it,
  // so the click never starts a drag; hovering the square shows a pointer cursor.
  useEffect(() => {
    if (!ready || view !== '3d') return
    const host = hostRef.current
    const scene = sceneRef.current
    if (!host || !scene) return
    let down: { id: number; x: number; y: number } | null = null
    const canvasPoint = (e: PointerEvent): [number, number] => {
      const box = scene.canvas.getBoundingClientRect()
      return [e.clientX - box.left, e.clientY - box.top]
    }
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      const [x, y] = canvasPoint(e)
      if (!scene.minimapHit(x, y)) return
      down = { id: e.pointerId, x, y }
      e.stopPropagation()
    }
    const onMove = (e: PointerEvent) => {
      const [x, y] = canvasPoint(e)
      host.style.cursor = scene.minimapHit(x, y) ? 'pointer' : ''
      if (down && down.id === e.pointerId && Math.hypot(x - down.x, y - down.y) > MINIMAP_DRAG_PX) down = null
    }
    const onUp = (e: PointerEvent) => {
      if (!down || down.id !== e.pointerId) return
      down = null
      e.stopPropagation()
      onMinimapClickRef.current?.()
    }
    const onCancel = (e: PointerEvent) => {
      if (down && down.id === e.pointerId) down = null
    }
    host.addEventListener('pointerdown', onDown, true)
    host.addEventListener('pointermove', onMove, true)
    host.addEventListener('pointerup', onUp, true)
    host.addEventListener('pointercancel', onCancel, true)
    return () => {
      host.style.cursor = ''
      host.removeEventListener('pointerdown', onDown, true)
      host.removeEventListener('pointermove', onMove, true)
      host.removeEventListener('pointerup', onUp, true)
      host.removeEventListener('pointercancel', onCancel, true)
    }
  }, [ready, view])
  // The top-down view follows the chosen viewpoint only: in free camera its cut follows the living players.
  useEffect(() => {
    if (ready) sceneRef.current?.setTopFollowed(mode === 'fp' || mode === 'tp' ? viewpoint ?? null : null)
  }, [ready, viewpoint, mode])
  // Lighting follows the drawer (shadows, reflections, ambient occlusion). Applied from the moment
  // the map is placed, before the warm-up, so the warm-up compiles the look that is shown: applied
  // at ready, the scene's own defaults (level grade, bloom, haze, volumetric light, sky light all
  // off) were warmed instead, and the drawer's passes and level effects were made and linked at the
  // countdown (Breaker, 2026-11-30: the level grade's two passes linked in a draw, 2.5 s cold).
  const { look } = useReplay3dLook()
  // The HUD Marker Opacity setting's document token, applied while the view shows (`navpointOpacity`).
  useReplay3dNavpointOpacity()
  mapEffectsRef.current = look.levelEffects ?? false
  killEffectsRef.current = look.killEffects ?? true
  useEffect(() => {
    mapScene?.setLook(look)
  }, [mapScene, look])
  // The game's field-of-view setting follows the drawer: the camera's base vertical field.
  const { fov } = useReplay3dFov()
  useEffect(() => {
    if (ready) sceneRef.current?.setFovPreference(fov)
  }, [ready, fov])
  // The 16:9 lock (drawer): the canvas is letterboxed/pillarboxed to a 16:9 box inside its
  // container; the renderer size and the camera's aspect follow the box, the HUD stays inside it.
  const [aspectLock] = useReplay3dAspectLock()
  // The Resolution setting (drawer): 1440p or 1080p caps the drawing buffer's height
  // (`setResolutionCap`, `resolutionPixelRatio`); the view's box always follows the window, filling
  // it or 16:9 with the lock (Jordan, 2026-12-08: the window resized and the view stayed a pinned
  // 1920x1080 box, the fixed test size of a483dc47).
  const [resolution] = useReplay3dResolution()
  const boxed = !fill && aspectLock
  const box = useMemo(
    () => (boxed ? sixteenByNineBox(width, height) : { x: 0, y: 0, width, height }),
    [boxed, width, height],
  )
  useEffect(() => {
    sceneRef.current?.resize(box.width, box.height)
  }, [ready, box.width, box.height])
  useEffect(() => {
    if (ready) sceneRef.current?.setResolutionCap(RESOLUTION_3D_CAP[resolution])
  }, [ready, resolution])
  // The map's named areas: the HUD's place label, and the export HUD's (lent with the scene).
  const callouts = useMapCallouts(doc.matchId)
  // The players' nameplates (card and emblem images), fetched and decoded in the background while the
  // match loads, so the HUD's card (`FollowedNameplate3d`) is whole when it first shows. Never blocks the load.
  useEffect(() => { void loadNameplates(doc.matchId) }, [doc.matchId])
  // The layer registry for tools (`window.__it3dLayers`, `theater.mjs layers`), while the 3D view is mounted.
  useEffect(() => installLayersHook(), [])
  // The HUD's size container is the view's box (CSS px, below): the export HUD sizes its em on it.
  const viewHeightRef = useRef(box.height)
  viewHeightRef.current = box.height
  // The loaded scene can be used for video export; screen state serves as its dialog's default.
  useEffect(() => {
    const scene = sceneRef.current
    if (!ready || !scene) return
    return registerReplay3DExport({ source: scene, live: active, camera: mode, pov, callouts, viewHeight: () => viewHeightRef.current })
  }, [ready, active, mode, pov, callouts])
  // The loaded scene lends its map image and player poses to the broadcast control window's overview.
  useEffect(() => {
    const scene = sceneRef.current
    if (!ready || !scene) return
    return registerOverviewSource(scene)
  }, [ready])
  // The loaded scene lends its camera to a camera script: its placement and its subjects' feet.
  useEffect(() => {
    const scene = sceneRef.current
    if (!ready || !scene) return
    return registerCameraScriptHost({
      setScript: (script) => scene.setCameraScript(script),
      setScriptTime: (sMs) => scene.setCameraScriptTime(sMs),
      capture: () => scene.captureCamera(),
      subjectAt: (xuid, frame) => scene.scriptSubjectAt(xuid, frame),
      lifeAt: (xuid, frame) => scene.lifeAtFrame(xuid, frame),
      players: () => scene.players.map((player) => player.xuid),
      withSightCast: (measure) => scene.withGameSightCast(measure),
      frameEvent: (x, y, z, event) => scene.frameEvent(x, y, z, event),
      eventShot: () => scene.eventShot(),
      setFreePose: (pos, target) => scene.setFreePose(pos, target),
      // The lens goes through (`look --lens` measures with it).
      lookProbe: (cam, target, points, vfovDeg, above) => scene.lookProbe(cam, target, points, vfovDeg, above),
      cutAbove: (z) => scene.cutAbove(z),
      lookProject: (points) => scene.lookProject(points),
      lookShot: (index) => scene.lookShot(index),
      setLens: (deg) => scene.setLens(deg),
      lens: () => scene.lens(),
      lookObject: (object) => scene.lookObject(object),
      lookWeapon: (xuid) => scene.lookWeapon(xuid),
      scriptSubjects: () => scene.cameraScriptSubjects(),
      get frameMs() { return scene.frameMs }, // read live: the document's rate is set when its action scene builds
    })
  }, [ready])

  // THE FRAME LOOP: the scene is set to the player's current frame, at screen refresh rate.
  useEffect(() => {
    if (!ready || !active) return
    let raf = 0
    let shown: PovStatus = 'none'
    let failed = 0
    // Whether the frame about to be shown (rendered last callback) also drew the auto exposure
    // meter's extra image (`ReplayScene3d.lastFrameMetered`): read here, before this callback's own
    // render overwrites it, so it tags the interval `recordFrame` is about to close.
    let metered = false
    // A still picture (paused, camera and exposure settled) is not redrawn (`IdleDraw`); input,
    // a resize or a tool (`window.__it3dWake`) draws again.
    const idle = new IdleDraw()
    const viewKey: number[] = []
    const wake = () => idle.wake(performance.now())
    for (const e of IDLE_WAKE_EVENTS) window.addEventListener(e, wake, { passive: true })
    window.__it3dWake = wake
    const idleState = () => idle.state(performance.now())
    window.__it3dIdle = idleState
    // With diagnostics on, every freeze while the film shows is recorded (freezeWatch3d).
    let watch: FreezeWatch3d | null = null
    const stopWatching = whileDiagnostics(() => {
      const w = new FreezeWatch3d({ renderer: sessionRendererOrNull })
      watch = w
      return () => { w.dispose(); if (watch === w) watch = null }
    })
    const step = (instantMs: number) => {
      // The next frame is asked for first: a frame that throws costs that frame, never the loop
      // (it used to stop for good, freezing the view on its last image while the HUD went on).
      raf = requestFrame(step)
      const filmFrame = frameRef.current ?? 0
      watch?.frame(instantMs, filmFrame, sceneRef.current?.frameMs ?? 0)
      frameRecorder.callback()
      if (!idle.shouldDraw(filmFrame)) return
      if (idle.isResting) sceneRef.current?.noteRest()
      recordFrame(meterRef.current, instantMs, filmFrame, metered)
      // The raw frame record (`frameRecord3d`, off unless started): this frame's row opens here.
      const recording = frameRecorder.beginFrame(instantMs, filmFrame) >= 0
      if (recording) {
        frameRecorder.set(RECORD_HUD_HOLD, hudHoldOn() ? 1 : 0)
        frameRecorder.set(RECORD_SCOPE_HOLD, scopeHoldOn() ? 1 : 0)
      }
      const start = performance.now()
      let status: PovStatus = shown
      try {
        status = sceneRef.current?.render(filmFrame) ?? 'none'
      } catch (e) {
        // Reported for the first few, then counted quietly (a frame that throws throws every frame).
        if (failed++ < 3) console.error('3D replay: a frame failed to render', e)
      }
      metered = sceneRef.current?.lastFrameMetered ?? false
      if (sceneRef.current) idle.drawn(filmFrame, sceneRef.current.viewKey(viewKey), performance.now())
      if (soundListenerRef && sceneRef.current) soundListenerRef.current = listenerOfCamera(sceneRef.current.camera)
      recordScript(meterRef.current, performance.now() - start)
      if (recording) frameRecorder.set(RECORD_SCRIPT, performance.now() - start)
      if (status !== shown) {
        shown = status
        setPovStatus(status)
      }
    }
    raf = requestFrame(step)
    return () => {
      cancelFrame(raf)
      stopWatching()
      for (const e of IDLE_WAKE_EVENTS) window.removeEventListener(e, wake)
      if (window.__it3dWake === wake) delete window.__it3dWake
      if (window.__it3dIdle === idleState) delete window.__it3dIdle
      if (soundListenerRef) soundListenerRef.current = null
    }
  }, [ready, active, frameRef, meterRef, soundListenerRef])

  // The broadcast overview on screen: the corner minimap would repeat it in the output picture.
  const overviewShown = useOverviewShown()
  useMinimap3d(sceneRef, ready && !compact, overviewShown)
  const surface = useSurfaceProbe(sceneRef)
  const viewGrip = useViewGripTuner(sceneRef, ready && mode === 'fp')
  return (
    <div className="absolute inset-0 overflow-hidden bg-background" style={{ width, height }}>
      {/* The 16:9 box: full container when the lock is off, letterboxed or pillarboxed when on
          (black bars outside). The canvas and every HUD overlay live inside it. */}
      <div
        className="absolute overflow-hidden bg-background"
        style={
          boxed
            ? { left: box.x, top: box.y, width: box.width, height: box.height, containerType: 'size' }
            : { left: 0, top: 0, width, height, containerType: 'size' }
        }
      >
        <div ref={hostRef} className="absolute inset-0" onClick={surface.onClick} />
        {/* How much of the HUD each view draws: `hudLevelOf` (first person all, third person no aim, free view score and feed, 2D score). */}
        {/* `hideHud` hides it with CSS and keeps it mounted: nothing it draws is made again after. */}
        {/* Mounted from the warm-up on (`hudMounted`), under the pre-game page, at the first-person level until ready. */}
        {hudMounted && active && pov && <div style={{ display: hideHud ? 'none' : 'contents' }}><ReplayHud3d doc={doc} xuid={pov} frameRef={hudFrameRef} locale={locale} kills={action.kills} nameOfXuid={action.nameOfXuid} playWindow={playWindow} timeLimitMs={timeLimitMs} sceneRef={hudGuard.ref} hud={ready ? hudLevelOf(view, mode) : 'full'} callouts={callouts} warmShield={!ready} /></div>}
        {surface.probe && (
          <button
            type="button"
            onClick={surface.clear}
            className={PROBE_READOUT_CLASS}
          >
            {surface.probe.line} {surface.probe.copied ? `(${t.probeCopied})` : ''}
          </button>
        )}
        {viewGrip && (
          <div className={VIEW_GRIP_CLASS}>
            {viewGrip.line} {viewGrip.copied ? `(${t.probeCopied})` : ''}
          </div>
        )}
        {!ready && <ReplayLoading3d key={loadId} load={load} t={t} compact={compact} />}
        {ready && (mode === 'fp' || mode === 'tp') && povStatus !== 'alive' && povStatus !== 'dead' && (
          <div className={`pointer-events-none absolute inset-x-0 top-[45%] text-center font-semibold text-muted-foreground ${compact ? 'text-xs' : 'text-sm'}`}>
            {povStatus === 'unspawned' ? t.povUnspawned : t.noPov}
          </div>
        )}
        {ready && active && <ReplayCadence3d meterRef={meterRef} profile={readProfile} filmFps={framesPerSecond(doc)} locale={locale} />}
      </div>
    </div>
  )
})
