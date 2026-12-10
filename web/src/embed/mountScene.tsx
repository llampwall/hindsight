// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mountScene.tsx — THE 3D SCENE AS A COMPONENT FOR A HOST PAGE.
 *
 * A host page (another app, built with its own React) calls `mountScene(el, host)`: the scene
 * creates its own React root inside `el`, composes the view (`Replay3DView`) with what the
 * standalone app keeps in `screens/` around it (the map build gate, the variant layer) and
 * follows the size of `el`. No component crosses the boundary, so host and scene need not share
 * a React version. The playback bar, the timeline and the player cards stay the host's.
 *
 * ONE SCENE PER PAGE. The view registers itself in page-wide stores (the export source, the
 * camera-script host, the mesh batcher, the loaded-scene signal on the document element) and
 * the server base is one setting of the page: a second `mountScene` while a scene is mounted
 * throws.
 *
 * It mounts neither `App` nor the hooks that read `location.hash` (`useDefaultViewpoint`,
 * `useAutoExport`): the page's address is the host's.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'

import { replay3DExportEntry, type Replay3DExportSource } from '@/features/match-replay/export/replay3dExportStore'
import type { LoadState } from '@/features/match-replay/model/loading3d_logic'
import type { ReplayWindowBounds } from '@/features/match-replay/model/replayWindow'
import type { PageAction3dInputs } from '@/features/match-replay/scene3d/action3dInputs'
import type { CameraMode3d } from '@/features/match-replay/scene3d/replayScene3d'
import type { TopDownImageRequest } from '@/features/match-replay/scene3d/topDownFrameLogic'
import type { SceneView3d } from '@/features/match-replay/scene3d/topDownLogic'
import { playerFilterOf } from '@/features/match-replay/scene3d/playerVisibility3d'
import { sessionAssetCache } from '@/features/match-replay/scene3d/sessionAssetCache3d'
import { HOST_PAGE_CACHE_CAP_BYTES } from '@/features/match-replay/scene3d/sessionCache3d'
import { disposeSessionRenderer } from '@/features/match-replay/scene3d/sessionRenderer3d'
import { releaseSharedResources } from '@/features/match-replay/scene3d/sharedResources3d'
import { Replay3DView } from '@/features/match-replay/ui/Replay3DView'
import { setServerBase, serverUrl } from '@/lib/api/client'
import { meshUrl, type MeshQuality } from '@/lib/api/standalone'
import { normalizeLocale } from '@/lib/i18n/locale'
import { replaySpartanPiecesPath, type ReplayArmorSource } from '@/lib/replay/spartanArmor'
import { MESH_BUILD_POLL_MS, useMeshBuild, type MeshBuildPhase } from '@/screens/useMeshBuild'
import { useVariantSource } from '@/screens/useVariantLayer'

import { preparedDocumentOf, type ServedReplayDocument } from './sceneDocument'

/** What the host page gives the scene. Every field but the callbacks and the optional ones is read at each `update`. */
export interface SceneHost {
  /**
   * Where the server serves the scene's data (e.g. `/api/v1/scene3d`); empty for the same origin
   * at the root. Read at `mountScene` only: the base is one setting of the page.
   */
  serverBase: string
  matchId: string
  /**
   * The replay document EXACTLY as the server serves it. The scene prepares it itself, once per document
   * object (see `sceneDocument.ts`): a host copies none of the scene's boundary and adds no field. Hand a new
   * object to change it; the same object handed again is not prepared again.
   */
  document: ServedReplayDocument
  /** The host's clock: the frame to draw, read at every drawn image. */
  frameRef: { current: number }
  /** The player followed (first and third person, the free camera's start); null for none. */
  followedXuid: string | null
  cameraMode: CameraMode3d
  view: SceneView3d
  /** The texture quality of the map and the variant layer the server serves. */
  quality: MeshQuality
  /** A locale code of the host; one the scene does not ship falls back to its default. */
  locale: string
  /** What the host has computed to draw the action: colors, shown layers, kills, names (`colorOfXuid` colors the players). */
  action: PageAction3dInputs
  /** The gameplay window that realigns the HUD clock with the match; null (default) for the whole film. */
  playWindow?: ReplayWindowBounds | null
  /** The match's time limit in ms: the HUD clock counts down from it; null (default) counts up. */
  timeLimitMs?: number | null
  /**
   * Start the build of the map at once when the server says it is absent (or outdated). False by
   * default: the scene only asks, and reports the state through `onBuildState`; building costs the
   * server time and disk, so it is the host's call. Read when a (match, quality) check answers.
   */
  autoBuild?: boolean
  /**
   * PLAYER KEYS (`solo`, `hidden`, `highlighted`). A player is named by its xuid. A BOT has no xuid: it is named
   * by the string `bot:<name>`, where `<name>` is the roster entry's `name`, byte for byte (an entry with `bot: true`;
   * the film's tracks carry the same string in `bot`). A host reads it from the replay document it already holds:
   * `xuid || (bot ? 'bot:' + name : '')`. Two bots of the same name share one key.
   *
   * Solo: when it names anyone, the scene shows only these players (xuids or bot keys) and what belongs to no
   * player. Everything that belongs to a player follows: body, name tag, outline, shots, projectiles,
   * grenades, trails, equipment, kill markers and bodies, carried objects, and the followed player's own HUD.
   * An element that names several players (a kill, a knockback, a vehicle and its occupants, a feed line) is
   * shown as soon as one of them is, or when none can be read; only a player's own body, tag, outline and weapon
   * follows that player alone. Empty or absent: no solo. Read at each `update`.
   */
  solo?: string[]
  /** Hide: the scene shows none of these players (xuids or bot keys), in the same way as a solo hides the others; a player in both lists is hidden. Read at each `update`. */
  hidden?: string[]
  /** The players (xuids or bot keys) drawn with a stronger outline: thicker and brighter, under camouflage too. Read at each `update`. */
  highlighted?: string[]
  /** False hides the scene's own corner minimap, for a host that draws its own 2D view. True by default. */
  minimap?: boolean
  /** False hides the scene's own kill feed, for a host that draws its own. True by default. Read at each `update`. */
  killFeed?: boolean
  /**
   * True marks, with a diamond over the name tag, each player who carries a power weapon or has a power-up
   * (camouflage, overshield) running. False by default.
   */
  carriers?: boolean
  /** Each load state of the view (download, decoding, assets, warm-up, ready, error). */
  onLoadState?: (state: LoadState) => void
  /**
   * The map build gate: `phase` is the server's state (`checking`, `absent`, `queued`, `building`,
   * `ready`, `failed`, `cancelled`, `outdated`). The scene draws nothing until the map is ready.
   */
  onBuildState?: (state: { phase: string; progress?: number; error?: string }) => void
}

/** What `mountScene` gives back. */
export interface SceneHandle {
  /** Applies a change of the host; the fields not given keep their value (`serverBase` is not re-read). */
  update(next: Partial<SceneHost>): void
  /** The loaded scene, for rendering it frame by frame (`beginExport`, `exportFrame`, `endExport`); null until the view has loaded its map. */
  exportSource(): Replay3DExportSource | null
  /**
   * The map alone seen from above as a PNG or WebP file, framed on the world rectangle and the pixel size asked: a host
   * that draws its own 2D map passes that map's calibration and lays the image on its background pixel for pixel.
   * Rejects until the view has loaded its map.
   */
  renderTopDownImage(req: TopDownImageRequest): Promise<Blob>
  /** Removes the scene from the page and frees its page-wide registrations; a scene can then be mounted again. */
  unmount(): void
}

let mounted = false

/** buildStateOf: the gate's phase as the host reads it. */
function buildStateOf(phase: MeshBuildPhase): { phase: string; progress?: number; error?: string } {
  if (phase.phase === 'building') return { phase: 'building', ...(phase.progress !== undefined ? { progress: phase.progress } : {}) }
  if (phase.phase === 'failed') return { phase: 'failed', error: phase.error }
  return { phase: phase.phase }
}

/** The size of `el`, followed with a ResizeObserver (zero until measured). */
function useElementSize(el: HTMLElement): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: el.clientWidth, height: el.clientHeight }))
  useEffect(() => {
    const read = () => setSize((prev) => (prev.width === el.clientWidth && prev.height === el.clientHeight ? prev : { width: el.clientWidth, height: el.clientHeight }))
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])
  return size
}

function Scene({ el, host }: { el: HTMLElement; host: SceneHost }) {
  const size = useElementSize(el)
  const gate = useMeshBuild(host.matchId, MESH_BUILD_POLL_MS, host.quality, host.autoBuild ?? false)
  // As in the standalone page: the view mounts while the first check is still running, and a
  // quality switched to a not-yet-built file waits for its own build.
  const qualityAtMount = useRef(host.quality)
  const meshReady = gate.phase.phase === 'ready' || (qualityAtMount.current === host.quality && gate.phase.phase === 'checking')
  const variant = useVariantSource(host.matchId, host.quality)
  const armor = useMemo<ReplayArmorSource>(() => ({ matchId: host.matchId, piecesPath: replaySpartanPiecesPath() }), [host.matchId])

  // The host's lists, rebuilt only when their content changes (a host may hand fresh arrays at every update).
  const listsKey = JSON.stringify([host.solo ?? [], host.hidden ?? [], host.highlighted ?? []])
  const players = useMemo(() => {
    const [solo, hidden, highlighted] = JSON.parse(listsKey) as [string[], string[], string[]]
    return playerFilterOf({ solo, hidden, highlighted })
  }, [listsKey])

  const onBuildStateRef = useRef(host.onBuildState)
  onBuildStateRef.current = host.onBuildState
  const buildKey = JSON.stringify(buildStateOf(gate.phase))
  useEffect(() => {
    onBuildStateRef.current?.(JSON.parse(buildKey) as ReturnType<typeof buildStateOf>)
  }, [buildKey])

  if (!meshReady) return null
  // The scene's own boundary, once per served document (memoized on its identity, across mounts too).
  const doc = preparedDocumentOf(host.document)
  return (
    <Replay3DView
      meshPath={meshUrl(host.matchId, host.quality)}
      variantPath={variant.path}
      variantPending={variant.pending}
      variantProgress={variant.progress}
      weaponsPath={serverUrl('/api/weapons')}
      armor={armor}
      doc={doc}
      frameRef={host.frameRef as RefObject<number>}
      viewpoint={host.followedXuid}
      colorOfXuid={host.action.colorOfXuid}
      locale={normalizeLocale(host.locale)}
      width={size.width}
      height={size.height}
      action={host.action}
      playWindow={host.playWindow ?? null}
      timeLimitMs={host.timeLimitMs ?? null}
      view={host.view}
      cameraMode={host.cameraMode}
      onLoadState={host.onLoadState}
      players={players}
      minimap={host.minimap ?? true}
      killFeed={host.killFeed ?? true}
      carriers={host.carriers ?? false}
    />
  )
}

/**
 * mountScene mounts the 3D scene of `host` in `el` (an element with a size: the scene fills it)
 * and returns its handle. Throws if a scene is already mounted: one scene per page.
 */
export function mountScene(el: HTMLElement, host: SceneHost): SceneHandle {
  if (mounted) throw new Error('mountScene: one scene per page; unmount the mounted scene first')
  mounted = true
  setServerBase(host.serverBase)
  sessionAssetCache.setCap(HOST_PAGE_CACHE_CAP_BYTES)
  let current = host
  let root: Root | null = createRoot(el)
  const render = () => root?.render(<Scene el={el} host={current} />)
  render()
  return {
    update(next) {
      if (!root) return
      current = { ...current, ...next, serverBase: current.serverBase }
      render()
    },
    exportSource() {
      return root ? (replay3DExportEntry()?.source ?? null) : null
    },
    renderTopDownImage(req) {
      const source = root ? replay3DExportEntry()?.source : null
      if (!source?.renderTopDownImage) return Promise.reject(new Error('renderTopDownImage: the scene has not loaded its map'))
      return source.renderTopDownImage(req)
    },
    unmount() {
      if (!root) return
      root.unmount()
      root = null
      mounted = false
      drainStaleUpdates()
      if (releaseOnUnmount) releaseSession()
    },
  }
}

/** A release asked while a scene was mounted: done when that scene unmounts (`releaseSceneSession`). */
let releaseOnUnmount = false

/**
 * releaseSceneSession frees everything the scene keeps from one opening to the next: the session
 * cache (maps, variant layers, model libraries; their geometries and textures disposed, their
 * decoded pictures closed), the resources the scene's modules share (`sharedResources3d`), the
 * shared renderer and its WebGL context, and the KTX2 decoding workers. A host calls it when the page leaves the scene for good (not on a switch between its 2D
 * and 3D views). The next `mountScene` works as the first did and loads everything again.
 *
 * Called while a scene is mounted (a host page's own cleanup may run before the cleanup that
 * unmounts the scene), the release waits for that scene's `unmount`.
 */
export function releaseSceneSession(): void {
  if (mounted) {
    releaseOnUnmount = true
    return
  }
  releaseSession()
}

function releaseSession(): void {
  releaseOnUnmount = false
  // First the module-shared resources: their dispose takes the renderer's listeners off them.
  releaseSharedResources()
  sessionAssetCache.clear()
  disposeSessionRenderer()
}

/**
 * drainStaleUpdates renders and removes an empty root of the scene's own React. The scene bundles
 * its React, which renders nothing else: a state update queued while the view unmounts (an effect's
 * cleanup that resets a state) waits in React's module-level queue until that React renders again,
 * and keeps the previous state with it — the view's whole scene, its document and its players —
 * until the next `mountScene`. Any render drains that queue; the updates of the unmounted view are
 * then dropped with its fibers.
 */
function drainStaleUpdates(): void {
  if (typeof document === 'undefined') return
  const scratch = createRoot(document.createElement('div'))
  flushSync(() => scratch.render(null))
  scratch.unmount()
}
