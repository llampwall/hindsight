// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, expect, it, vi } from 'vitest'
import { testReplayDoc } from '../features/match-replay/test/testDoc'
import { ReplayViewer } from './MatchViewScreen'

vi.mock('../features/match-replay/ui/Replay3DView', () => ({ Replay3DView: () => <div>3D view</div> }))
// The overview stands in as one button per ask: a click on it is a click on the second player.
vi.mock('./OverviewMap', () => ({ OverviewMap: (p: { followed: string | null; onPick: (xuid: string) => void }) => <button type="button" onClick={() => p.onPick('b')}>overview of {p.followed}</button> }))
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

it('pops the picture out into its own window, its buttons still working there, and brings it back', () => {
  const popup = {
    document: document.implementation.createHTMLDocument('popup'), closed: false, innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1,
    screenX: 0, screenY: 0, addEventListener: vi.fn(), removeEventListener: vi.fn(), requestAnimationFrame: () => 1, cancelAnimationFrame: vi.fn(),
    close() { this.closed = true },
  }
  const opened = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  render(<ReplayViewer matchId="test" doc={testReplayDoc()} onBack={vi.fn()} />)
  const picture = screen.getByTestId('replay-view')
  expect(screen.queryByTestId('picture-out-slot')).toBeNull()
  const button = screen.getByRole('button', { name: 'Pop out picture' })
  fireEvent.click(button)
  expect(popup.document.body.contains(picture)).toBe(true)
  expect(screen.getByTestId('picture-out-slot')).toBeInTheDocument()
  expect(button).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(button)
  expect(popup.closed).toBe(true)
  expect(screen.getByTestId('replay-view')).toBe(picture)
  expect(screen.queryByTestId('picture-out-slot')).toBeNull()
  opened.mockRestore()
})

it('shows the overview while the picture is out, and a player picked there is watched in first person', () => {
  const popup = {
    document: document.implementation.createHTMLDocument('popup'), closed: false, innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1,
    screenX: 0, screenY: 0, addEventListener: vi.fn(), removeEventListener: vi.fn(), requestAnimationFrame: () => 1, cancelAnimationFrame: vi.fn(),
    close() { this.closed = true },
  }
  const opened = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  const doc = testReplayDoc({ roster: [{ filmIndex: 0, xuid: 'a', name: 'Alpha', team: 0 }, { filmIndex: 1, xuid: 'b', name: 'Bravo', team: 1 }] })
  render(<ReplayViewer matchId="test" doc={doc} onBack={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '2D' }))
  fireEvent.click(screen.getByRole('button', { name: 'Pop out picture' }))
  fireEvent.click(screen.getByRole('button', { name: /^overview of/ }))
  expect(screen.getByRole('button', { name: 'overview of b' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Followed player: Bravo' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '3D' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: '1st person' })).toHaveAttribute('aria-pressed', 'true')
  opened.mockRestore()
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
