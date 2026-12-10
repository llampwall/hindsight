// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * embed — THE ENTRY POINT OF THE 3D SCENE FOR A HOST PAGE (the library build, `npm run build:embed`).
 *
 * `mountScene(el, host)` draws the replay scene of a match in `el`; the host keeps the clock, the
 * playback bar and everything around the view. See `mountScene.tsx` for the contract.
 * `releaseSceneSession()` frees what the scene keeps from one opening to the next, for a host page
 * that leaves the scene for good.
 */
// The window globals the scene's sources read (`window.__it3dState`): the declaration build compiles only what the entry
// reaches, so it needs this file in its program. Nothing is imported from it.
import type {} from '@/lib/appState'

export { mountScene, releaseSceneSession } from './mountScene'
export type { SceneHandle, SceneHost } from './mountScene'
export type { Replay3DExportSource, Export3dSetup, Export3dOverlays, Export3dHudInputs, ExportSubframe3d, ExportTag3d } from '@/features/match-replay/export/replay3dExportStore'
export type { LoadState } from '@/features/match-replay/model/loading3d_logic'
export type { ReplayInks } from '@/features/match-replay/layers/useReplayInks'
export type { Action3dShow, PageAction3dInputs } from '@/features/match-replay/scene3d/action3dInputs'
export type { CameraMode3d } from '@/features/match-replay/scene3d/replayScene3d'
export type { SceneView3d } from '@/features/match-replay/scene3d/topDownLogic'
export type { HeightRange, TopDownImageRequest, WorldBounds } from '@/features/match-replay/scene3d/topDownFrameLogic'
export type { MeshQuality } from '@/lib/api/standalone'
export type { ServedReplayDocument, ServedProjectileAttach } from './sceneDocument'
