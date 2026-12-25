// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import { testReplayDoc } from '../features/match-replay/test/testDoc'
import { framesPerSecond } from '../lib/replay/replayLogic'
import { createFrameStore } from './playbackFrameStore'
import { PlayerTransport } from './PlayerTransport'
import type { ScrubGlide } from './ScrubBar'
import { leadFrame } from './scrubMarks'
import { TeamLanes } from './TeamLanes'
import { laneTeamsOf } from './teamLanesModel'
import { TIMELINE_VIEW_KEY } from './useTimelineView'

const ROSTER = [
  { filmIndex: 0, xuid: 'a1', name: 'Alpha', team: 0 },
  { filmIndex: 1, xuid: 'a2', name: 'Bravo', team: 0 },
  { filmIndex: 2, xuid: 'b1', name: 'Charlie', team: 1 },
  { filmIndex: 3, xuid: 'b2', name: 'Delta', team: 1 },
]

/** A 4 minute match; Charlie dies at 20 s and is back at 30 s. */
function smallMatch(roster = ROSTER) {
  const doc = testReplayDoc({ roster })
  const fps = framesPerSecond(doc)
  doc.frameCount = 240 * fps + 1
  doc.tracks = [
    { xuid: 'b1', slot: 0, startFrame: 0, points: [] },
    { xuid: 'b1', slot: 0, startFrame: 30 * fps, points: [] },
  ] as unknown as typeof doc.tracks
  return { doc, fps }
}

function kill(ms: number, killer: string, victim: string, medal?: { name: string; type: string; difficulty: string }): ReplayKill {
  return { replayMs: ms, xuid: killer, victimXuid: victim, medals: medal ? [{ ...medal, label: medal.name, imageUrl: `/m/${medal.name}.png` }] : [] } as unknown as ReplayKill
}
const KILLS = [
  kill(20_000, 'a1', 'b1', { name: 'Triple Kill', type: 'multikill', difficulty: 'Legendary' }),
  kill(60_000, 'b2', 'a2', { name: 'Perfect', type: 'skill', difficulty: 'Heroic' }),
]
const TEAMS = laneTeamsOf([
  { teamId: 0, name: 'Eagle', color: '#3366ff', players: [{ key: 'a1', name: 'Alpha' }, { key: 'a2', name: 'Bravo' }] },
  { teamId: 1, name: 'Cobra', color: '#ff3333', players: [{ key: 'b1', name: 'Charlie' }, { key: 'b2', name: 'Delta' }] },
])!

function renderLanes(followed: string | null = null, glide?: ScrubGlide) {
  const { doc, fps } = smallMatch()
  const frameStore = createFrameStore(0)
  const onFollow = vi.fn()
  const onScrub = vi.fn()
  render(<TeamLanes doc={doc} frameStore={frameStore} teams={TEAMS} kills={KILLS} followed={followed} onFollow={onFollow} onScrub={onScrub} glide={glide} />)
  return { doc, fps, frameStore, onFollow, onScrub }
}
const button = (name: RegExp | string) => screen.getByRole('button', { name })

describe('TeamLanes', () => {
  it('draws a tick per kill on the killer\'s team, with the art of its major medals only', () => {
    renderLanes()
    expect(button('Alpha killed Charlie, 0:20')).toBeInTheDocument()
    expect(button('Delta killed Bravo, 1:00')).toBeInTheDocument()
    expect(button(/^Triple Kill: Alpha/).querySelector('img')).toHaveAttribute('src', '/m/Triple Kill.png')
    expect(screen.queryByRole('button', { name: /^Perfect/ })).toBeNull()
  })

  it('a kill goes to 2 s before it and follows the killer', () => {
    const { doc, fps, onFollow, onScrub } = renderLanes()
    fireEvent.click(button('Alpha killed Charlie, 0:20'))
    expect(onFollow).toHaveBeenCalledWith('a1')
    expect(onScrub).toHaveBeenCalledWith(leadFrame(20_000, fps, doc.frameCount))
  })

  it('an expanded team has a lane per player; a death follows the player who died, a plate its player', () => {
    const { doc, fps, onFollow, onScrub } = renderLanes('b2')
    expect(screen.getByTestId('lanes-followed')).toHaveTextContent('Delta')
    fireEvent.click(button('Expand Cobra to player lanes'))
    expect(button('Follow Delta')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(button('Charlie died, 0:20'))
    expect(onFollow).toHaveBeenLastCalledWith('b1')
    expect(onScrub).toHaveBeenLastCalledWith(leadFrame(20_000, fps, doc.frameCount))
    fireEvent.click(button('Follow Charlie'))
    expect(onFollow).toHaveBeenLastCalledWith('b1')
    expect(onScrub).toHaveBeenCalledTimes(1)
    fireEvent.click(button('Collapse Cobra to one lane'))
    expect(screen.queryByRole('button', { name: 'Follow Charlie' })).toBeNull()
  })

  it('a death\'s block runs to the next life, and his plate is dimmed inside it', () => {
    const { fps, frameStore } = renderLanes()
    fireEvent.click(button('Expand Cobra to player lanes'))
    // 10 s of a 240 s match, on the full design's 2104 px lane.
    expect(parseFloat(button('Charlie died, 0:20').style.width)).toBeCloseTo((10 / 240) * 2104, 0)
    const plate = button('Follow Charlie')
    expect(plate).not.toHaveAttribute('data-dead')
    act(() => frameStore.set(25 * fps))
    expect(plate).toHaveAttribute('data-dead')
    act(() => frameStore.set(31 * fps))
    expect(plate).not.toHaveAttribute('data-dead')
  })

  it('a hidden team is a strip that brings it back', () => {
    renderLanes()
    fireEvent.click(button('Hide Eagle'))
    expect(screen.queryByRole('button', { name: 'Alpha killed Charlie, 0:20' })).toBeNull()
    fireEvent.click(button('Show Eagle'))
    expect(button('Alpha killed Charlie, 0:20')).toBeInTheDocument()
  })

  it('the handle\'s clock follows the frame store, and the minute label under it steps aside', () => {
    const { fps, frameStore } = renderLanes()
    expect(screen.getByText('1:00')).toBeInTheDocument()
    act(() => frameStore.set(60 * fps))
    expect(screen.getByTestId('lanes-clock')).toHaveTextContent('1:00.0')
    expect(screen.queryByText('1:00')).toBeNull()
  })

  it('a click on the ruler scrubs through the page\'s handler', () => {
    const { doc, onScrub } = renderLanes()
    const ruler = screen.getByRole('slider', { name: 'Match time' })
    ruler.getBoundingClientRect = () => ({ left: 100, right: 300, width: 200, top: 0, bottom: 44, height: 44, x: 100, y: 0, toJSON: () => ({}) })
    fireEvent.pointerDown(ruler, { button: 0, clientX: 200, pointerId: 1 })
    expect(onScrub).toHaveBeenCalledWith(Math.round((doc.frameCount - 1) / 2))
  })
})

describe('a glide on the team lanes', () => {
  function setup() {
    const glide = { target: createFrameStore(-1), rate: createFrameStore(0), to: vi.fn(), seek: vi.fn() }
    const page = renderLanes(null, glide)
    const ruler = screen.getByRole('slider', { name: 'Match time' })
    ruler.getBoundingClientRect = () => ({ left: 100, right: 300, width: 200, top: 0, bottom: 44, height: 44, x: 100, y: 0, toJSON: () => ({}) })
    const at = (share: number) => Math.round((page.doc.frameCount - 1) * share)
    return { ...page, glide, lanes: screen.getByTestId('team-lanes'), at }
  }

  it('a click on the lanes seeks by hand and a drag glides; a click left of them does nothing', () => {
    const { glide, lanes, at, onScrub } = setup()
    lanes.setPointerCapture = vi.fn()
    fireEvent.pointerDown(lanes, { button: 0, clientX: 200, pointerId: 1 })
    fireEvent.pointerMove(lanes, { clientX: 250, pointerId: 1 })
    fireEvent.pointerUp(lanes, { clientX: 250, pointerId: 1 })
    fireEvent.pointerDown(lanes, { button: 0, clientX: 50, pointerId: 1 })
    expect(glide.seek.mock.calls).toEqual([[at(0.5)]])
    expect(glide.to.mock.calls).toEqual([[at(0.75)]])
    expect(onScrub).not.toHaveBeenCalled()
  })

  it('a right-click, a double-click and a Shift+click on the lanes cut there', () => {
    const { glide, lanes, at, onScrub } = setup()
    fireEvent.contextMenu(lanes, { clientX: 200 })
    fireEvent.doubleClick(lanes, { clientX: 250 })
    fireEvent.pointerDown(lanes, { button: 0, shiftKey: true, clientX: 150, pointerId: 1 })
    expect(onScrub.mock.calls).toEqual([[at(0.5)], [at(0.75)], [at(0.25)]])
    expect(glide.to).not.toHaveBeenCalled()
    expect(glide.seek).not.toHaveBeenCalled()
  })

  it("a kill's mark still cuts to 2 s before it and follows the killer, and its right-click seeks nothing", () => {
    const { doc, fps, glide, onFollow, onScrub } = setup()
    const mark = button('Alpha killed Charlie, 0:20')
    fireEvent.contextMenu(mark, { clientX: 200 })
    expect(onScrub).not.toHaveBeenCalled()
    fireEvent.pointerDown(mark, { button: 0, clientX: 200, pointerId: 1 })
    fireEvent.click(mark)
    expect(onScrub.mock.calls).toEqual([[leadFrame(20_000, fps, doc.frameCount)]])
    expect(onFollow).toHaveBeenCalledWith('a1')
    expect(glide.to).not.toHaveBeenCalled()
    expect(glide.seek).not.toHaveBeenCalled()
  })

  it('shows the ghost at the target and the speed over the head, and both go when it ends', () => {
    const { glide, lanes, at } = setup()
    act(() => { glide.target.set(at(1)); glide.rate.set(16) })
    expect((lanes.querySelector('.bc-scrub-ghost') as HTMLElement).style.left).toBe('100%')
    expect(lanes.querySelector('.bc-scrub-rate')).not.toBeNull()
    act(() => { glide.target.set(-1); glide.rate.set(0) })
    expect(lanes.querySelector('.bc-scrub-ghost, .bc-scrub-rate')).toBeNull()
  })
})

describe('the Player | Teams switch', () => {
  beforeEach(() => localStorage.clear())

  function renderTransport(roster = ROSTER) {
    const noop = vi.fn()
    const { doc } = smallMatch(roster)
    const props = {
      doc, frameStore: createFrameStore(0), playing: false, speed: 1, viewpoint: null, cameraMode: 'fp', onSetCameraMode: noop,
      events: [], onStepEvent: noop, eventFollow: true, onSetEventFollow: noop, kills: KILLS, sound: { available: false },
      onTogglePlay: noop, onRestart: noop, onSetSpeed: noop, onSetViewpoint: noop, view: '3d', onSetView: noop, onScrub: noop,
      onToggleScoreboard: noop, scoreboardOn: false, onToggleSettings: noop, settingsRef: { current: null }, onToggleExport: noop,
      exportDisabled: true, onExportFilm: noop, exportFilmBusy: false, onToggleFullscreen: noop, fullscreenActive: false,
    }
    return render(<PlayerTransport {...(props as unknown as Parameters<typeof PlayerTransport>[0])} />)
  }

  it('starts on Marks, shows the team lanes on Teams, and remembers the choice', () => {
    const first = renderTransport()
    expect(button('Player timeline')).toHaveAttribute('aria-pressed', 'true')
    expect(first.container.querySelector('.bc-scrub')).not.toBeNull()
    fireEvent.click(button('Teams timeline'))
    expect(screen.getByTestId('team-lanes')).toBeInTheDocument()
    expect(first.container.querySelector('.bc-scrub')).toBeNull()
    expect(localStorage.getItem(TIMELINE_VIEW_KEY)).toBe('teams')
    first.unmount()

    renderTransport()
    expect(screen.getByTestId('team-lanes')).toBeInTheDocument()
    fireEvent.click(button('Player timeline'))
    expect(screen.queryByTestId('team-lanes')).toBeNull()
  })

  it('is hidden, on the marks lane, when the match does not have exactly two teams', () => {
    localStorage.setItem(TIMELINE_VIEW_KEY, 'teams')
    const { container } = renderTransport(ROSTER.map((r, i) => ({ ...r, team: i })))
    expect(screen.queryByRole('group', { name: 'Timeline view' })).toBeNull()
    expect(container.querySelector('.bc-scrub')).not.toBeNull()
  })
})
