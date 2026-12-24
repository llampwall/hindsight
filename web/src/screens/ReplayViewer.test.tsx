// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, expect, it, vi } from 'vitest'
import { testReplayDoc } from '../features/match-replay/test/testDoc'
import { ReplayViewer } from './MatchViewScreen'
import { frameAt } from './scrubMath'

vi.mock('../features/match-replay/ui/Replay3DView', () => ({ Replay3DView: () => <div>3D view</div> }))
vi.mock('./useVariantLayer', () => ({ useVariantLayer: () => null, useVariantSource: () => ({ path: null, pending: false }) }))
vi.mock('./useMatchReplayContext', () => ({ useMatchReplayContext: () => ({ kills: [], medals: [], context: null, playWindow: null, timeLimitMs: null }) }))
vi.mock('./useMatchSummary', () => ({ useMatchSummary: () => null, useRemoteMatch: () => null }))
vi.mock('../features/match-replay/sound/useReplaySound', () => ({ useReplaySound: () => ({ available: false, setTransportPlaying: vi.fn(), seek: vi.fn(), wake: vi.fn(), intro: vi.fn(), categories: new Proxy({}, { get: () => true }), toggleCategory: vi.fn() }) }))
vi.mock('./useFilmFiles', () => ({ useFilmExport: () => ({ note: null, start: vi.fn(), dismiss: vi.fn() }) }))

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})

it('offers Render video and Export film on the match view, beside each other', () => {
  render(<ReplayViewer matchId="test" doc={testReplayDoc()} onBack={vi.fn()} />)
  // Both are icon buttons in the transport's tools row, adjacent.
  const tools = screen.getAllByRole('button', { name: /Render video|Export film/ })
    .filter((b) => b.parentElement?.className?.includes('bc-ctl-tools'))
  const renderVideo = tools.find((b) => b.getAttribute('aria-label') === 'Render video')!
  const exportFilm = tools.find((b) => b.getAttribute('aria-label') === 'Export film')!
  expect(renderVideo).toBeTruthy()
  expect(exportFilm).toBeTruthy()
  expect([...renderVideo.parentElement!.children].indexOf(renderVideo) + 1).toBe([...renderVideo.parentElement!.children].indexOf(exportFilm))
})

/** The viewer on a paused film, its timeline 200 px wide. */
function pausedViewer() {
  const doc = testReplayDoc({ frameCount: 600 })
  const { container } = render(<ReplayViewer matchId="test" doc={doc} onBack={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
  const bar = container.querySelector('.bc-scrub')!
  vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 200, height: 18, right: 200, bottom: 18, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect)
  return { doc, bar }
}
const now = () => window.__it3dPlayer!.now()

it('a click on the timeline of a paused film plays there and stays paused at the spot', async () => {
  const { doc, bar } = pausedViewer()
  const target = frameAt(0.5, doc.frameCount)
  fireEvent.pointerDown(bar, { clientX: 100 })
  expect(now().frame).toBeLessThan(target) // it does not jump
  await waitFor(() => expect(now().frame).toBe(target), { timeout: 5000 })
  expect(now().playing).toBe(false)
  expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
})

it("a tool's seek is exact at once, and the glide it interrupts never moves the film again", async () => {
  const { doc, bar } = pausedViewer()
  fireEvent.pointerDown(bar, { clientX: 200 })
  act(() => window.__it3dPlayer!.seek(0))
  expect(now().frame).toBe(0)
  await act(() => new Promise((done) => setTimeout(done, 100)))
  expect(now().frame).toBe(0)
  // The page's own cut (a right-click here) is exact as well.
  fireEvent.contextMenu(bar, { clientX: 100 })
  expect(now().frame).toBe(frameAt(0.5, doc.frameCount))
})

it('uses a full-window viewer and requests fullscreen on that container', () => {
  render(<ReplayViewer matchId="test" doc={testReplayDoc()} onBack={vi.fn()} />)
  const viewer = screen.getByTestId('replay-viewer')
  expect(screen.getByTestId('replay-view')).toBeInTheDocument()
  const requestFullscreen = vi.fn().mockResolvedValue(undefined)
  viewer.requestFullscreen = requestFullscreen
  fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }))
  expect(requestFullscreen).toHaveBeenCalledOnce()
  // Windowed, the strip and the bar sit outside the scene; fullscreen lays them over it.
  expect(viewer).not.toHaveClass('bc-player-full')
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: viewer })
  fireEvent(document, new Event('fullscreenchange'))
  expect(viewer).toHaveClass('bc-player-full')
  const exitFullscreen = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exitFullscreen })
  fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }))
  expect(exitFullscreen).toHaveBeenCalledOnce()
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
  fireEvent(document, new Event('fullscreenchange'))
  expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeInTheDocument()
})
