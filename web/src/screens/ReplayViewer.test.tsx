// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, expect, it, vi } from 'vitest'
import { testReplayDoc } from '../features/match-replay/test/testDoc'
import { resetKillFeedState, setKillFeedOpen } from './killFeedSearch'
import { ReplayViewer } from './MatchViewScreen'
import { framesPerSecond } from '../lib/replay/replayLogic'
import { frameAt } from './scrubMath'
import { GLIDE_TUNING } from './scrubMotion'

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

/** The viewer on a paused film, its timeline 200 px wide. */
function pausedViewer(frameCount = 600) {
  const doc = testReplayDoc({ frameCount })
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
  fireEvent.pointerDown(bar, { clientX: 20 })
  expect(now().frame).toBeLessThan(frameAt(0.1, doc.frameCount))
  act(() => window.__it3dPlayer!.seek(0))
  expect(now().frame).toBe(0)
  await act(() => new Promise((done) => setTimeout(done, 100)))
  expect(now().frame).toBe(0)
  // The page's own cut (a right-click here) is exact as well.
  fireEvent.contextMenu(bar, { clientX: 100 })
  expect(now().frame).toBe(frameAt(0.5, doc.frameCount))
})

it('a click far down the timeline cuts there at once', () => {
  const { doc, bar } = pausedViewer(20_000)
  const target = frameAt(0.5, doc.frameCount)
  expect(target).toBeGreaterThan(2 * GLIDE_TUNING.capX * framesPerSecond(doc))
  fireEvent.pointerDown(bar, { clientX: 100 })
  expect(now().frame).toBe(target)
  expect(now().playing).toBe(false)
})

it('L plays and then runs faster, K stops it there and plays again, J runs back', async () => {
  const { bar } = pausedViewer(20_000)
  fireEvent.contextMenu(bar, { clientX: 100 })
  const start = now().frame
  const badge = () => document.querySelector('.bc-scrub-rate')?.textContent
  fireEvent.keyDown(document.body, { key: 'l' })
  expect(now().playing).toBe(true)
  fireEvent.keyDown(document.body, { key: 'l' })
  fireEvent.keyDown(document.body, { key: 'l' })
  await waitFor(() => expect(badge()).toBe('4x ▶▶'))
  await waitFor(() => expect(now().frame).toBeGreaterThan(start))
  fireEvent.keyDown(document.body, { key: 'k' })
  const stopped = now().frame
  expect(now().playing).toBe(false)
  expect(badge()).toBeUndefined()
  await act(() => new Promise((done) => setTimeout(done, 80)))
  expect(now().frame).toBe(stopped)
  fireEvent.keyDown(document.body, { key: 'k' })
  expect(now().playing).toBe(true)
  fireEvent.keyDown(document.body, { key: 'k' })
  expect(now().playing).toBe(false)
  const from = now().frame
  fireEvent.keyDown(document.body, { key: 'j' })
  await waitFor(() => expect(badge()).toBe('◀◀ 1x'))
  await waitFor(() => expect(now().frame).toBeLessThan(from))
  fireEvent.keyDown(document.body, { key: 'k' })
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
  // The shuttle's keys pressed in that window run the film here.
  const keyThere = popup.addEventListener.mock.calls.find(([type]) => type === 'keydown')![1] as (e: KeyboardEvent) => void
  act(() => keyThere(new KeyboardEvent('keydown', { key: 'k', cancelable: true })))
  expect(now().playing).toBe(false)
  act(() => keyThere(new KeyboardEvent('keydown', { key: 'l', cancelable: true })))
  expect(now().playing).toBe(true)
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

it('the picture, and the overview standing in for it, give up the open kill feed\'s width', () => {
  // jsdom does no layout: the sheet's own selectors must reach the elements the page renders.
  const css = readFileSync(join(__dirname, '../ui/killFeed.css'), 'utf8')
  const narrowed = [...css.matchAll(/^(\.bc-player-box[^{]*)\{ right: var\(--feed-w\); \}/gm)].map((m) => m[1].trim()).join(', ')
  expect(narrowed).not.toBe('')
  const popup = {
    document: document.implementation.createHTMLDocument('popup'), closed: false, innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1,
    screenX: 0, screenY: 0, addEventListener: vi.fn(), removeEventListener: vi.fn(), requestAnimationFrame: () => 1, cancelAnimationFrame: vi.fn(),
    close() { this.closed = true },
  }
  const opened = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  resetKillFeedState()
  try {
    render(<ReplayViewer matchId="test" doc={testReplayDoc()} onBack={vi.fn()} />)
    const picture = screen.getByTestId('replay-view')
    expect(picture.matches(narrowed)).toBe(false)
    act(() => setKillFeedOpen(true))
    expect(screen.getByTestId('kill-feed')).toBeInTheDocument()
    expect(picture.matches(narrowed)).toBe(true)
    // In its own window the picture keeps all of it.
    fireEvent.click(screen.getByRole('button', { name: 'Pop out picture' }))
    expect(picture.matches(narrowed)).toBe(false)
    expect(screen.getByTestId('picture-out-slot').matches(narrowed)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Pop out picture' }))
  } finally {
    act(() => setKillFeedOpen(false))
    resetKillFeedState()
    opened.mockRestore()
  }
})
