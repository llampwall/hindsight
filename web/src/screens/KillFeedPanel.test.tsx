// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import { testReplayDoc } from '../features/match-replay/test/testDoc'
import { framesPerSecond } from '../lib/replay/replayLogic'
import { KillFeedPanel } from './KillFeedPanel'
import { feedKillsOf, KILL_FEED_OPEN_KEY, resetKillFeedState, searchKills, setKillFeedOpen } from './killFeedSearch'
import { createFrameStore } from './playbackFrameStore'
import { PlayerTransport } from './PlayerTransport'
import { leadFrame } from './scrubMarks'
import { TIMELINE_VIEW_KEY } from './useTimelineView'

const ROSTER = [
  { filmIndex: 0, xuid: 'a1', name: 'Alpha', team: 0 },
  { filmIndex: 1, xuid: 'a2', name: 'Bravo', team: 0 },
  { filmIndex: 2, xuid: 'b1', name: 'Charlie', team: 1 },
  { filmIndex: 3, xuid: 'b2', name: 'Delta', team: 1 },
]
const TEAMS = [
  { key: 't0', teamId: 0, name: 'Eagle', color: '#3366ff', players: [{ key: 'a1', name: 'Alpha' }, { key: 'a2', name: 'Bravo' }] },
  { key: 't1', teamId: 1, name: 'Cobra', color: '#ff3333', players: [{ key: 'b1', name: 'Charlie' }, { key: 'b2', name: 'Delta' }] },
]

function kill(ms: number, killer: string, victim: string, weapon: string, medals: string[] = []): ReplayKill {
  return {
    replayMs: ms, xuid: killer, victimXuid: victim, weaponLabel: weapon, weaponImageUrl: '/w.png', weaponTinted: true,
    medals: medals.map((name) => ({ name, label: name, imageUrl: `/m/${name}.png` })),
  } as unknown as ReplayKill
}
const KILLS = [
  kill(20_000, 'a1', 'b1', 'S7 Sniper', ['Snipe']),
  kill(60_000, 'b2', 'a2', 'BR75'),
  kill(90_000, 'a2', 'a2', ''),
  kill(120_000, 'a1', 'b2', 'BR75', ['Perfect']),
]

beforeEach(() => { localStorage.clear(); resetKillFeedState() })

describe('the kill search', () => {
  const all = feedKillsOf(KILLS, TEAMS)
  const at = (query: string) => searchKills(all, query).map((k) => k.ms / 1000)
  it('needs every word, across players, teams, weapon and medals', () => {
    expect(at('s7 alpha')).toEqual([20])
    expect(at('BR75')).toEqual([60, 120])
    expect(at('br75 perfect')).toEqual([120])
    expect(at('  ')).toEqual([20, 60, 90, 120])
    expect(at('nobody')).toEqual([])
  })
  it('credits nobody when a player kills himself', () => {
    expect([all[2].killer, all[2].victim?.name]).toEqual([null, 'Bravo'])
  })
})

function setup() {
  const doc = testReplayDoc({ roster: ROSTER })
  const fps = framesPerSecond(doc)
  doc.frameCount = 240 * fps + 1
  const frameStore = createFrameStore(0)
  const onFollow = vi.fn()
  const onScrub = vi.fn()
  const noop = vi.fn()
  const transport = {
    doc, frameStore, playing: false, speed: 1, viewpoint: null, cameraMode: 'fp', onSetCameraMode: noop, events: [], onStepEvent: noop,
    eventFollow: true, onSetEventFollow: noop, kills: KILLS, sound: { available: false }, onTogglePlay: noop, onRestart: noop, onSetSpeed: noop,
    onSetViewpoint: onFollow, view: '3d', onSetView: noop, onScrub, onToggleScoreboard: noop, scoreboardOn: false, onToggleSettings: noop,
    settingsRef: { current: null }, onToggleExport: noop, exportDisabled: true, onExportFilm: noop, exportFilmBusy: false,
    onToggleFullscreen: noop, fullscreenActive: false,
  } as unknown as Parameters<typeof PlayerTransport>[0]
  const view = render(
    <>
      <KillFeedPanel doc={doc} frameStore={frameStore} kills={KILLS} onFollow={onFollow} onScrub={onScrub} />
      <PlayerTransport {...transport} />
    </>,
  )
  return { doc, fps, frameStore, onFollow, onScrub, view }
}
const rows = () => within(screen.getByTestId('kill-feed')).getAllByRole('button').filter((b) => b.className === 'feed-row')
const search = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Search kills' }), { target: { value } })

describe('KillFeedPanel', () => {
  it('starts closed; the transport\'s button opens it, and the choice is remembered', () => {
    setup()
    expect(screen.queryByTestId('kill-feed')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Kill feed' }))
    expect(screen.getByTestId('kill-feed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Kill feed' })).toHaveAttribute('aria-pressed', 'true')
    expect(localStorage.getItem(KILL_FEED_OPEN_KEY)).toBe('1')
    act(resetKillFeedState)
    fireEvent.click(screen.getByRole('button', { name: 'Kill feed' }))
    expect(screen.queryByTestId('kill-feed')).toBeNull()
  })

  it('a row shows the time, both players, the weapon and medals, and plays from 2 s before following the killer', () => {
    act(() => setKillFeedOpen(true))
    const { doc, fps, onFollow, onScrub } = setup()
    const [first, , own] = rows()
    expect(first).toHaveTextContent(/0:20.*Alpha.*Charlie.*S7 Sniper.*Snipe/)
    fireEvent.click(first)
    expect(onFollow).toHaveBeenLastCalledWith('a1')
    expect(onScrub).toHaveBeenLastCalledWith(leadFrame(20_000, fps, doc.frameCount))
    fireEvent.click(own)
    expect(onFollow).toHaveBeenLastCalledWith('a2')
  })

  it('lights the last kill so far, and does not scroll while the pointer is over the list', () => {
    act(() => setKillFeedOpen(true))
    const { fps, frameStore } = setup()
    const lit = () => rows().findIndex((r) => r.getAttribute('aria-current') === 'true')
    expect(lit()).toBe(-1)
    act(() => frameStore.set(61 * fps))
    expect(lit()).toBe(1)
    const list = screen.getByTestId('kill-feed-list')
    fireEvent.pointerEnter(list)
    list.scrollTop = 7
    act(() => frameStore.set(130 * fps))
    expect(lit()).toBe(3)
    expect(list.scrollTop).toBe(7)
    fireEvent.pointerLeave(list)
    expect(list.scrollTop).not.toBe(7)
  })

  it('a search keeps the matching kills in the feed and the team lanes, and Escape or the chip clears it', () => {
    localStorage.setItem(TIMELINE_VIEW_KEY, 'teams')
    act(() => setKillFeedOpen(true))
    const { view } = setup()
    const lanes = within(screen.getByTestId('team-lanes'))
    expect(lanes.getByRole('button', { name: 'Alpha killed Charlie, 0:20' })).toBeInTheDocument()
    expect(view.container.querySelectorAll('[data-hit]')).toHaveLength(0)
    search('br75')
    expect(rows()).toHaveLength(2)
    expect(screen.getByTestId('kill-feed')).toHaveTextContent('2 / 4')
    expect(lanes.queryByRole('button', { name: 'Alpha killed Charlie, 0:20' })).toBeNull()
    expect(lanes.getByRole('button', { name: 'Delta killed Bravo, 1:00' })).toBeInTheDocument()
    expect(view.container.querySelectorAll('[data-hit]')).toHaveLength(2)
    expect(screen.getByTestId('kill-search-chip')).toHaveTextContent('br752 / 4')
    fireEvent.click(screen.getByRole('button', { name: 'Clear the kill search' }))
    expect(rows()).toHaveLength(4)
    expect(screen.queryByTestId('kill-search-chip')).toBeNull()
    search('nobody')
    expect(screen.getByText('No kills match.')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search kills' }), { key: 'Escape' })
    expect(rows()).toHaveLength(4)
  })
})
