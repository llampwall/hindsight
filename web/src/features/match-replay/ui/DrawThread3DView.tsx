// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * DrawThread3DView — the 3D view, with its scene on the draw thread (`drawThread/drawWorker`). It stands in
 * for `Replay3DView`, which draws on the page, unless the switch is off (`drawThreadOn`). The page keeps what is the
 * page's: the film's clock, the controls, the HUD, and the labels, played from the draw thread.
 *
 * Absent here: the first-person grip tuner (a developer's key tool) and the freeze records of the draw
 * thread's own stalls (docs/TODO.md).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import * as THREE from 'three'

import { cancelFrame, requestFrame } from '@/lib/frameClock'
import type { FilmAllegiance } from '@/lib/replay/filmAllegiance'
import { framesPerSecond } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { useReplaySpartans } from '@/lib/replay/spartanArmor'

import { registerReplay3DExport } from '../export/replay3dExportStore'
import { SCENE3D_TEXT } from '../i18n/scene3dText'
import { sixteenByNineBox } from '../model/aspectLockLogic'
import { hudLevelOf } from '../model/hudLevel'
import { buildLivesByXuid } from '../model/livesPosition'
import { sceneLoadSignal, type LoadState } from '../model/loading3d_logic'
import { newPlaybackMeter, recordFrame, recordScript } from '../model/playbackMeter_logic'
import type { Action3dInputs } from '../scene3d/action3dInputs'
import { registerCameraScriptHost } from '../scene3d/cameraScriptStore'
import { enemiesOf, packActionInputs } from '../scene3d/drawThread/actionInputsWire'
import { drawCameraHost } from '../scene3d/drawThread/drawCameraHost'
import { drawExportSource } from '../scene3d/drawThread/drawExportSource'
import { drawOverviewSource } from '../scene3d/drawThread/drawOverviewSource'
import { DrawClient } from '../scene3d/drawThread/drawClient'
import type { ViewState } from '../scene3d/drawThread/protocol'
import { containedBox, uvRectOf } from '../scene3d/hudLight3d'
import type { HudLightSource } from '../scene3d/hudLightSources3d'
import type { RenderProfile } from '../scene3d/renderProfile3d'
import type { PovStatus, ReplayScene3d } from '../scene3d/replayScene3d'
import { RESOLUTION_3D_CAP } from '../scene3d/settledResize3d'
import { listenerOfCamera } from '../scene3d/soundListener3d'
import { useReplay3dAids } from '../settings/useReplay3dAids'
import { useReplay3dAspectLock } from '../settings/useReplay3dAspectLock'
import { useReplay3dFov } from '../settings/useReplay3dFov'
import { useReplay3dLook } from '../settings/useReplay3dLook'
import { useReplay3dNavpointOpacity } from '../settings/useReplay3dNavpointOpacity'
import { useReplay3dResolution } from '../settings/useReplay3dResolution'
import { notePageLoad, retryOnFreshPage } from './freshPageRetry3d'
import { guardHudScene, hudWarmFrame, warmHudFor } from './hudMountWarm'
import { registerOverviewSource, useOverviewShown } from './overviewSource'
import { installLayersHook } from './layersHook'
import { PROBE_READOUT_CLASS } from './probeChrome'
import type { Replay3DViewProps } from './Replay3DView'
import { ReplayCadence3d } from './ReplayCadence3d'
import { ReplayHud3d } from './ReplayHud3d'
import { ReplayLoading3d } from './ReplayLoading3d'
import { prepareFootsteps } from '../sound/footstepSound'
import { useMapCallouts } from './useMapCallouts'
import { useMinimap3d } from './useMinimap3d'
import { useMinimapClick } from './useMinimapClick'
import { useSurfaceProbe } from './useSurfaceProbe'

/** Ready does not wait longer than this for the HUD's first paints (`Replay3DView`'s own limit). */
const HUD_WARM_MAX_MS = 15_000

declare global {
  interface Window {
    /** The shown draw thread's page end (`DrawClient`), for the console and the tools. */
    __it3dDraw?: DrawClient
  }
}

/**
 * hudSceneOf: the scene as the HUD calls it. Lights go across; an answer the HUD needs at once is the
 * last one the draw thread gave (the red reticle, a weapon's zoom steps), asked again at each call.
 */
function hudSceneOf(client: DrawClient, doc: ReplayDocumentReady): ReplayScene3d {
  const known = new Map<string, unknown>()
  const asking = new Set<string>()
  const ask = (key: string, once: boolean, method: string, ...args: unknown[]): unknown => {
    if (!asking.has(key) && !(once && known.get(key))) {
      asking.add(key)
      void client.call(method, ...args).then((v) => known.set(key, v), () => undefined).finally(() => asking.delete(key))
    }
    return known.get(key)
  }
  const scene = {
    hudLight: (source: HudLightSource, canvas: HTMLCanvasElement | null, over: Element | null, gain: number, cover: HTMLCanvasElement | null = null) => {
      const size = client.frame?.size ?? [0, 0]
      const rect = canvas && over ? uvRectOf(over.getBoundingClientRect(), containedBox(client.canvas.getBoundingClientRect(), size[0], size[1])) : null
      void client.light(source, canvas, cover, rect, gain)
    },
    // Not made on the page's side: the shield draws its canvases (`shieldSurfaceOf` null).
    hudLightSurface: () => undefined,
    shieldSurface: () => null,
    setMinimap: (on: boolean) => client.tell('setMinimap', on),
    probe: (x: number, y: number) => {
      const box = client.canvas.getBoundingClientRect()
      return client.call('probe', x - box.left, y - box.top)
    },
    redReticle: (frame: number, allegiance: Pick<FilmAllegiance, 'ofXuid'>, held: unknown) => ask('red', false, 'redReticle', frame, held, enemiesOf(doc, allegiance)) === true,
    magnifications: (key: string) => (key ? ask(`mag:${key}`, true, 'magnifications', key) as number[] | null : null) ?? null,
    scopeTiming: (key: string) => (key ? ask(`scope:${key}`, true, 'scopeTiming', key) : null) ?? null,
  }
  return scene as unknown as ReplayScene3d
}

export const DrawThread3DView = memo(function DrawThread3DView({
  meshPath, variantPath, variantPending = false, weaponsPath, armor, doc, frameRef, viewpoint, locale, width, height, compact = false, fill = false, active = true, action, playWindow, timeLimitMs, soundListenerRef, onLoadState, view = '3d', onMinimapClick, cameraMode: mode, hideHud = false,
}: Replay3DViewProps) {
  const t = SCENE3D_TEXT[locale]
  const hostRef = useRef<HTMLDivElement>(null)
  const clientRef = useRef<DrawClient | null>(null)
  const meterRef = useRef(newPlaybackMeter())
  const sceneRef = useRef<ReplayScene3d | null>(null)
  const [load, setLoad] = useState<LoadState>({ kind: 'loading', phase: 'download', fraction: 0, done: 0, total: 0 } as LoadState)
  const [povStatus, setPovStatus] = useState<PovStatus>('none')
  const ready = load.kind === 'ready'

  const [aspectLock] = useReplay3dAspectLock()
  const [resolution] = useReplay3dResolution()
  const { look } = useReplay3dLook()
  const { fov } = useReplay3dFov()
  const { aids } = useReplay3dAids()
  useReplay3dNavpointOpacity()
  const boxed = !fill && aspectLock
  const box = useMemo(() => (boxed ? sixteenByNineBox(width, height) : { x: 0, y: 0, width, height }), [boxed, width, height])
  const pov = viewpoint ?? doc.roster[0]?.xuid ?? null
  const matchStartMs = playWindow?.startMs ?? null
  const shown = useMemo<ViewState>(
    () => ({ pov, mode, view, look, fov, resolutionCap: RESOLUTION_3D_CAP[resolution], width: box.width, height: box.height, matchStartMs }),
    [pov, mode, view, look, fov, resolution, box.width, box.height, matchStartMs],
  )
  const inputs = useMemo<Action3dInputs>(() => ({ ...action, aids }), [action, aids])
  const latest = useRef({ shown, inputs, doc })
  latest.current = { shown, inputs, doc }

  const onLoadStateRef = useRef(onLoadState)
  onLoadStateRef.current = onLoadState
  useEffect(() => {
    document.documentElement.dataset.it3dSceneLoad = sceneLoadSignal(load)
    onLoadStateRef.current?.(load)
  }, [load])

  // THE DRAW THREAD, one per match, once the server has settled its variant layer and its armor.
  const spartans = useReplaySpartans(armor)
  const settled = !variantPending && (!armor || spartans.fetchStatus === 'idle') && box.width > 0 && box.height > 0
  // The armor's first state is idle too, before it asks: opened a task later, when it has.
  const [asked, setAsked] = useState(false)
  useEffect(() => { setAsked(true) }, [])
  const open = settled && asked
  const matchId = doc.matchId
  useEffect(() => {
    const host = hostRef.current
    if (!host || !open) return
    const now = latest.current
    const status: { shown: PovStatus } = { shown: 'none' }
    const client = new DrawClient(host, {
      // After earlier matches on this page, a map that fails is tried once on a fresh one.
      onLoad: (state) => { if (state.kind !== 'error' || !retryOnFreshPage(meshPath, 'the map did not load')) setLoad(state) },
      onMissing: (textures) => { retryOnFreshPage(meshPath, `${textures} map texture(s) did not load`) },
      // Ready once the HUD's own first paints are done too (`hudMountWarm`).
      onReady: () => { void pageWarm.then(() => { if (clientRef.current === client) setLoad({ kind: 'ready' } as LoadState) }) },
      onFrame: (f) => {
        recordFrame(meterRef.current, performance.now(), f.film)
        recordScript(meterRef.current, f.cost.script)
        if (f.status !== status.shown) { status.shown = f.status; setPovStatus(f.status) }
      },
    })
    notePageLoad()
    const abort = new AbortController()
    // The footsteps' moments are read from the film here too, not at the first sound.
    const pageWarm = Promise.race([
      Promise.all([warmHudFor(now.doc).catch(() => 0), prepareFootsteps(now.doc, abort.signal).catch(() => undefined)]),
      new Promise((resolve) => setTimeout(resolve, HUD_WARM_MAX_MS)),
    ])
    clientRef.current = client
    sceneRef.current = hudSceneOf(client, now.doc)
    window.__it3dDraw = client
    const wake = () => client.wake()
    window.__it3dWake = wake
    client.open({
      match: { meshPath, variantPath, weaponsPath, piecesPath: armor?.piecesPath ?? null, spartans: spartans.data ?? null, doc: now.doc, mapEffects: now.shown.look.levelEffects ?? false, killEffects: now.shown.look.killEffects ?? true },
      view: now.shown,
      inputs: packActionInputs(now.inputs, now.doc),
      film: frameRef.current ?? 0,
    })
    return () => {
      clientRef.current = null
      sceneRef.current = null
      abort.abort()
      if (window.__it3dDraw === client) delete window.__it3dDraw
      if (window.__it3dWake === wake) delete window.__it3dWake
      client.close()
    }
  }, [open, matchId, meshPath, variantPath, weaponsPath]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { clientRef.current?.view(shown) }, [shown])
  // A later document of the open match.
  const sentDoc = useRef(doc)
  useEffect(() => {
    if (doc === sentDoc.current) return
    sentDoc.current = doc
    clientRef.current?.document(doc, packActionInputs(latest.current.inputs, doc))
  }, [doc])
  useEffect(() => { clientRef.current?.inputs(packActionInputs(inputs, latest.current.doc)) }, [inputs])

  // The camera for camera scripts, the map intro and the tools' `look` and `goto`.
  useEffect(() => {
    const client = clientRef.current
    if (!ready || !client) return
    return registerCameraScriptHost(drawCameraHost(client, doc))
  }, [ready, doc])
  // The whole map and its players, for the control window's overview.
  useEffect(() => {
    const client = clientRef.current
    if (ready && client) return registerOverviewSource(drawOverviewSource(client))
  }, [ready])
  // The layer registry for tools (`theater.mjs layers`): the page's own stores, which the draw thread follows.
  useEffect(() => installLayersHook(), [])
  const callouts = useMapCallouts(matchId)
  const heightRef = useRef(box.height)
  heightRef.current = box.height
  // The scene for the video export.
  const exportSource = useMemo(() => ready && clientRef.current ? drawExportSource(clientRef.current, doc) : null, [ready, doc])
  useEffect(() => {
    if (exportSource) return registerReplay3DExport({ source: exportSource, live: active, camera: mode, pov, callouts, viewHeight: () => heightRef.current })
  }, [exportSource, active, mode, pov, callouts])
  const overviewShown = useOverviewShown()
  useMinimap3d(sceneRef, ready && !compact, overviewShown)
  useMinimapClick(hostRef, () => clientRef.current, ready && view === '3d', onMinimapClick)
  const surface = useSurfaceProbe(sceneRef)
  // The playback meter: the drawn pictures, and the draw thread's own profile read as it is shown.
  const profileRef = useRef<RenderProfile | null>(null)
  const readProfile = useCallback(() => {
    void clientRef.current?.evaluate<RenderProfile>('scene.profile').then((p) => { profileRef.current = p }, () => undefined)
    return profileRef.current
  }, [])

  // The HUD, mounted from the warm-up on in its real slot (`hudMountWarm`): its light held until ready,
  // its film frame the follow's first living one. From ready on it reads the frame of the last picture drawn,
  // so it shows the picture's own moment and renders once a picture (an unchanged frame renders nothing).
  const hudGuard = useMemo(() => guardHudScene(sceneRef), [matchId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready) hudGuard.release() }, [ready, hudGuard])
  const hudMounted = ready || (load.kind === 'loading' && (load.phase === 'warmup' || load.phase === 'first-frame'))
  const docTracks = doc.tracks
  const lives = useMemo(() => buildLivesByXuid(docTracks), [docTracks])
  const readyRef = useRef(ready)
  readyRef.current = ready
  const hudFrameRef = useMemo(() => ({
    get current(): number {
      const frame = frameRef.current ?? 0
      if (readyRef.current) return clientRef.current?.frame?.film ?? frame
      return pov ? hudWarmFrame(lives.get(pov), frame) : frame
    },
  }) as RefObject<number>, [frameRef, lives, pov])

  // The film's clock, sent at the screen's rate; the sound hears from the picture's own camera.
  useEffect(() => {
    if (!ready || !active) return
    const camera = new THREE.PerspectiveCamera()
    camera.matrixAutoUpdate = false
    let raf = 0
    const step = () => {
      raf = requestFrame(step)
      const client = clientRef.current
      if (!client) return
      client.film(frameRef.current ?? 0)
      if (soundListenerRef && client.frame) {
        camera.matrix.fromArray(client.frame.camera)
        camera.matrix.decompose(camera.position, camera.quaternion, camera.scale)
        camera.updateMatrixWorld(true)
        soundListenerRef.current = listenerOfCamera(camera)
      }
    }
    raf = requestFrame(step)
    return () => { cancelFrame(raf); if (soundListenerRef) soundListenerRef.current = null }
  }, [ready, active, frameRef, soundListenerRef])

  return (
    <div className="absolute inset-0 overflow-hidden bg-background" style={{ width, height }}>
      <div
        className="absolute overflow-hidden bg-background"
        style={boxed ? { left: box.x, top: box.y, width: box.width, height: box.height, containerType: 'size' } : { left: 0, top: 0, width, height, containerType: 'size' }}
      >
        <div ref={hostRef} className="absolute inset-0" onClick={surface.onClick} />
        {hudMounted && active && pov && (
          <div style={{ display: hideHud ? 'none' : 'contents' }}>
            <ReplayHud3d doc={doc} xuid={pov} frameRef={hudFrameRef} locale={locale} kills={action.kills} nameOfXuid={action.nameOfXuid} playWindow={playWindow} timeLimitMs={timeLimitMs} sceneRef={hudGuard.ref} hud={ready ? hudLevelOf(view, mode) : 'full'} callouts={callouts} warmShield={!ready} />
          </div>
        )}
        {surface.probe && (
          <button type="button" onClick={surface.clear} className={PROBE_READOUT_CLASS}>
            {surface.probe.line} {surface.probe.copied ? `(${t.probeCopied})` : ''}
          </button>
        )}
        {ready && active && <ReplayCadence3d meterRef={meterRef} profile={readProfile} filmFps={framesPerSecond(doc)} locale={locale} />}
        {!ready && <ReplayLoading3d load={load} t={t} compact={compact} />}
        {ready && (mode === 'fp' || mode === 'tp') && povStatus !== 'alive' && povStatus !== 'dead' && (
          <div className={`pointer-events-none absolute inset-x-0 top-[45%] text-center font-semibold text-muted-foreground ${compact ? 'text-xs' : 'text-sm'}`}>
            {povStatus === 'unspawned' ? t.povUnspawned : t.noPov}
          </div>
        )}
      </div>
    </div>
  )
})

/**
 * drawThreadOn: whether a match opens on the draw thread, read as it opens. On by default;
 * `localStorage['it3d.drawThread'] = '0'` keeps the scene on the page, and so does a browser that cannot
 * hand a canvas to a worker.
 */
export function drawThreadOn(): boolean {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return false
  if (!('transferControlToOffscreen' in HTMLCanvasElement.prototype)) return false
  try { return window.localStorage.getItem('it3d.drawThread') !== '0' } catch { return true }
}
