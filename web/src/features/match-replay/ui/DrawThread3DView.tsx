// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * DrawThread3DView — the 3D view with its scene on the draw thread (`drawThread/drawWorker`), in place
 * of `Replay3DView` while the switch is on (`drawThreadOn`, off by default). The page keeps what is the
 * page's: the film's clock, the controls, the HUD, and the labels, played from the draw thread.
 *
 * In progress (docs/TODO.md): the export, the camera script editor's shot checks, the operator overview,
 * the top-down minimap's click and the surface probe still read a scene on the page, so they are absent here.
 */
import { memo, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import * as THREE from 'three'

import { cancelFrame, requestFrame } from '@/lib/frameClock'
import { useReplaySpartans } from '@/lib/replay/spartanArmor'

import { SCENE3D_TEXT } from '../i18n/scene3dText'
import { sixteenByNineBox } from '../model/aspectLockLogic'
import { hudLevelOf } from '../model/hudLevel'
import { sceneLoadSignal, type LoadState } from '../model/loading3d_logic'
import type { Action3dInputs } from '../scene3d/action3dInputs'
import { registerCameraScriptHost } from '../scene3d/cameraScriptStore'
import { packActionInputs } from '../scene3d/drawThread/actionInputsWire'
import { drawCameraHost } from '../scene3d/drawThread/drawCameraHost'
import { DrawClient } from '../scene3d/drawThread/drawClient'
import type { ViewState } from '../scene3d/drawThread/protocol'
import { containedBox, uvRectOf } from '../scene3d/hudLight3d'
import type { HudLightSource } from '../scene3d/hudLightSources3d'
import type { PovStatus, ReplayScene3d } from '../scene3d/replayScene3d'
import { RESOLUTION_3D_CAP } from '../scene3d/settledResize3d'
import { listenerOfCamera } from '../scene3d/soundListener3d'
import { useReplay3dAids } from '../settings/useReplay3dAids'
import { useReplay3dAspectLock } from '../settings/useReplay3dAspectLock'
import { useReplay3dFov } from '../settings/useReplay3dFov'
import { useReplay3dLook } from '../settings/useReplay3dLook'
import { useReplay3dNavpointOpacity } from '../settings/useReplay3dNavpointOpacity'
import { useReplay3dResolution } from '../settings/useReplay3dResolution'
import type { Replay3DViewProps } from './Replay3DView'
import { ReplayHud3d } from './ReplayHud3d'
import { ReplayLoading3d } from './ReplayLoading3d'
import { useMapCallouts } from './useMapCallouts'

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
function hudSceneOf(client: DrawClient): ReplayScene3d {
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
    redReticle: (frame: number, _allegiance: unknown, held: unknown) => ask('red', false, 'redReticle', frame, held) === true,
    magnifications: (key: string) => (key ? ask(`mag:${key}`, true, 'magnifications', key) as number[] | null : null) ?? null,
    scopeTiming: (key: string) => (key ? ask(`scope:${key}`, true, 'scopeTiming', key) : null) ?? null,
  }
  return scene as unknown as ReplayScene3d
}

export const DrawThread3DView = memo(function DrawThread3DView({
  meshPath, variantPath, variantPending = false, weaponsPath, armor, doc, frameRef, viewpoint, locale, width, height, compact = false, fill = false, active = true, action, playWindow, timeLimitMs, soundListenerRef, onLoadState, view = '3d', cameraMode: mode, hideHud = false,
}: Replay3DViewProps) {
  const t = SCENE3D_TEXT[locale]
  const hostRef = useRef<HTMLDivElement>(null)
  const clientRef = useRef<DrawClient | null>(null)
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
      onLoad: setLoad,
      onReady: () => setLoad({ kind: 'ready' } as LoadState),
      onFrame: (f) => { if (f.status !== status.shown) { status.shown = f.status; setPovStatus(f.status) } },
    })
    clientRef.current = client
    sceneRef.current = hudSceneOf(client)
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
      if (window.__it3dDraw === client) delete window.__it3dDraw
      if (window.__it3dWake === wake) delete window.__it3dWake
      client.close()
    }
  }, [open, matchId, meshPath, variantPath, weaponsPath]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { clientRef.current?.view(shown) }, [shown])
  useEffect(() => { clientRef.current?.inputs(packActionInputs(inputs, latest.current.doc)) }, [inputs])

  // The camera for camera scripts, the map intro and the tools' `look` and `goto`.
  useEffect(() => {
    const client = clientRef.current
    if (!ready || !client) return
    return registerCameraScriptHost(drawCameraHost(client, latest.current.doc))
  }, [ready])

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

  const callouts = useMapCallouts(matchId)
  return (
    <div className="absolute inset-0 overflow-hidden bg-background" style={{ width, height }}>
      <div
        className="absolute overflow-hidden bg-background"
        style={boxed ? { left: box.x, top: box.y, width: box.width, height: box.height, containerType: 'size' } : { left: 0, top: 0, width, height, containerType: 'size' }}
      >
        <div ref={hostRef} className="absolute inset-0" />
        {ready && active && pov && (
          <div style={{ display: hideHud ? 'none' : 'contents' }}>
            <ReplayHud3d doc={doc} xuid={pov} frameRef={frameRef as RefObject<number>} locale={locale} kills={action.kills} nameOfXuid={action.nameOfXuid} playWindow={playWindow} timeLimitMs={timeLimitMs} sceneRef={sceneRef} hud={hudLevelOf(view, mode)} callouts={callouts} />
          </div>
        )}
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

/** drawThreadOn: the switch (`localStorage['it3d.drawThread'] = '1'`), read as a match opens; off by default. */
export function drawThreadOn(): boolean {
  try { return window.localStorage.getItem('it3d.drawThread') === '1' } catch { return false }
}
