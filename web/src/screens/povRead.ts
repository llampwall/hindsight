// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * povRead.ts — the open match's point of view as tools read it, `window.__it3dPov()`
 * (MatchViewScreen installs it; `theater.mjs state`, `pov` and `view` read it back).
 *
 * Before it, a tool could set the viewpoint (`__it3dPlayer.follow`) and click the camera buttons
 * but never read either back, so `follow` and `view` returned before the view had switched and
 * the caller polled by hand (gap: "pov: follow and view call the setter and return"). This is a
 * pure read of the camera choice the transport shows (useCameraChoice), the 2D/3D view and the
 * map name: no second copy of state, nothing seeks, wakes or moves.
 *
 * Exposure (state prints it): the scene exposure the last frame drew with,
 * `renderer.toneMappingExposure` (lighting sets it before each frame; the output pass swaps in a
 * film look's boost for its own pass and gives it back). A read only, so a tool never hooks the
 * scene's onBeforeRender to learn it.
 */
import type { CameraMode3d } from '../features/match-replay/scene3d/replayScene3d'
import type { SceneView3d } from '../features/match-replay/scene3d/topDownLogic'

/** The camera as the transport's buttons name it. */
export type PovCamera = '1st' | '3rd' | 'free' | 'orbit'

export interface PovRead {
  /** Which camera button is on. */
  camera: PovCamera
  /** The followed player's xuid (null in the free and orbit cameras with nobody followed). */
  followed: string | null
  /** The followed player's gamertag as the viewer names him (null when nobody is followed). */
  name: string | null
  view: '2d' | '3d'
  /** The map's name as the player bar shows it (null before the summary arrives). */
  map: string | null
  /** The scene exposure at the last render (null without a 3D view). */
  exposure: { exposure: number } | null
}

const CAMERA_OF: Record<CameraMode3d, PovCamera> = { fp: '1st', tp: '3rd', free: 'free', orbit: 'orbit' }

/** The read for one render's camera choice. */
export function povReadOf(s: {
  mode: CameraMode3d
  followed: string | null
  /** The drawing view: perspective, or the top-down view the 2D button shows. */
  view: SceneView3d
  map: string | null
  nameOf: (xuid: string) => string | null | undefined
  /** The renderer's toneMappingExposure now (null or absent: no 3D view). */
  exposure?: number | null
}): PovRead {
  const e = s.exposure
  return {
    camera: CAMERA_OF[s.mode] ?? 'free',
    followed: s.followed,
    name: s.followed ? s.nameOf(s.followed) ?? s.followed : null,
    view: s.view === 'top' ? '2d' : '3d',
    map: s.map,
    exposure: typeof e === 'number' && Number.isFinite(e) ? { exposure: e } : null,
  }
}

declare global {
  interface Window {
    __it3dPov?: () => PovRead
  }
}
