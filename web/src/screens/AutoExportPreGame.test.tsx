// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * AutoExportPreGame.test.tsx — the `?autoexport=` route's page side while the viewer is HELD
 * under the pre-game (PreGameScreen mounts `ReplayViewer held` and lets it load its scene).
 *
 * THE BUG THIS GUARDS (2026-12-20, feat/hook-all 4de0f7743, CONFIRMED on the running app): every
 * URL autoexport, a plain v1 script with no clock, no povs and sound off included, showed its pill
 * ("waiting") while the scene loaded and then, at the countdown, the pill was gone, the page
 * ignored hash changes and `window.__it3dState` froze: the page's React tree had died. The dialog
 * export on the same app worked. The run starts here, in the held viewer, as soon as the 3D scene
 * registers for export (`useAutoExport`), which is the moment the scene reports ready.
 *
 * The harness mounts the REAL ReplayViewer (its heavy children mocked as `ReplayViewer.test.tsx`
 * does), asks for an autoexport in the hash, registers an export scene, and checks that the tree
 * is still alive afterwards: the pill still there, no uncaught error.
 */
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { testReplayDoc } from '../features/match-replay/test/testDoc'
import { registerReplay3DExport, type Replay3DExportEntry } from '../features/match-replay/export/replay3dExportStore'
import type { CameraScript } from '../features/match-replay/scene3d/cameraScript3d'
import { ReplayViewer } from './MatchViewScreen'

const api = vi.hoisted(() => ({
  fetchCameraScript: vi.fn(),
  uploadExport: vi.fn(),
  uploadExportCamera: vi.fn(),
}))

vi.mock('../features/match-replay/camera-script/cameraScriptApi', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...api,
}))
// THE RENDER FUSE: the 3D view renders with every render of the viewer, so it counts them. A
// render loop (the page burning renders with no end, its memory climbing) would otherwise hang
// the worker for good; past the fuse it throws, and the test fails at once with the count.
const renders = vi.hoisted(() => ({ n: 0 }))
const RENDER_FUSE = 400
vi.mock('../features/match-replay/ui/Replay3DView', () => ({
  Replay3DView: () => {
    if (++renders.n > RENDER_FUSE) throw new Error(`render loop: the viewer rendered more than ${RENDER_FUSE} times`)
    return <div>3D view</div>
  },
}))
vi.mock('./useVariantLayer', () => ({ useVariantLayer: () => null, useVariantSource: () => ({ path: null, pending: false }) }))
vi.mock('./useMatchReplayContext', () => ({ useMatchReplayContext: () => ({ kills: [], medals: [], context: null, playWindow: null, timeLimitMs: null }) }))
vi.mock('./useMatchSummary', () => ({ useMatchSummary: () => null, useRemoteMatch: () => null }))
vi.mock('../features/match-replay/sound/useReplaySound', () => ({ useReplaySound: () => ({ available: false, setTransportPlaying: vi.fn(), seek: vi.fn(), wake: vi.fn(), intro: vi.fn(), categories: new Proxy({}, { get: () => true }), toggleCategory: vi.fn() }) }))
vi.mock('./useFilmFiles', () => ({ useFilmExport: () => ({ note: null, start: vi.fn(), dismiss: vi.fn() }) }))

/** A plain v1 script, the peer's second repro: two world-point keys two seconds apart, no clock, no povs. */
const SCRIPT_V1 = {
  version: 1,
  matchId: 'test',
  name: 'plain-v1',
  keys: [
    { t: 1000, pos: { at: 'world', point: [0, 0, 5] }, look: { at: 'world', point: [10, 0, 0] }, fov: 70 },
    { t: 3000, pos: { at: 'world', point: [5, 0, 5] }, look: { at: 'world', point: [10, 0, 0] }, fov: 70 },
  ],
} satisfies CameraScript

/** The export scene the 3D view registers once its map is ready: a source that takes no frame. */
const SCENE = {
  source: { beginExport: vi.fn(), endExport: vi.fn(), exportListeners: undefined },
  live: true,
  camera: 'free',
  pov: null,
} as unknown as Replay3DExportEntry

const errors: unknown[] = []
const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message)

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})

beforeEach(() => {
  errors.length = 0
  renders.n = 0
  window.addEventListener('error', onError)
  window.location.hash = '#/matches/test?autoexport=plain-v1&sound=0&format=1080p&out=plain-v1'
  api.fetchCameraScript.mockResolvedValue(SCRIPT_V1)
  // The page can export: the WebCodecs surface `canExportVideo` checks.
  vi.stubGlobal('VideoEncoder', Object.assign(class {}, { isConfigSupported: async () => ({ supported: true }) }))
  vi.stubGlobal('VideoFrame', class {})
  if (!('fonts' in document)) Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } })
})

afterEach(() => {
  window.removeEventListener('error', onError)
  window.location.hash = ''
  vi.unstubAllGlobals()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})

it('a plain v1 autoexport started in the held viewer leaves the page alive (pill still there, no uncaught error)', async () => {
  render(<ReplayViewer matchId="test" doc={testReplayDoc()} onBack={vi.fn()} held />)
  expect(screen.getByRole('status')).toHaveAttribute('data-autoexport-state', 'waiting')
  // The scene reports ready: it registers for export, and the run starts.
  let unregister = () => {}
  await act(async () => {
    unregister = registerReplay3DExport(SCENE)
  })
  // Let the fetch, the run's first steps and every render they cause land.
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
  expect(api.fetchCameraScript).toHaveBeenCalledWith('test', 'plain-v1')
  expect(errors).toEqual([])
  expect(renders.n).toBeLessThan(RENDER_FUSE)
  expect(screen.getByRole('status')).toHaveAttribute('data-autoexport-state')
  unregister()
})
