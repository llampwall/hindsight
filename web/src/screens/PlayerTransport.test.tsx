// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { dispositionEntry, observerTeamEntry } from '../features/match-replay/settings/dispositionPalette'
import { observerPair } from '../features/match-replay/settings/observerColors'
import { teamColorsByTeam } from '../features/match-replay/settings/teamColorRule'
import { testReplayDoc } from '../features/match-replay/test/testDoc'
import { buildDocumentTeamIdentity } from '../lib/replay/teamIdentityFromDocument'
import { PlayerTransport } from './PlayerTransport'
import { createFrameStore } from './playbackFrameStore'
import { frameAt } from './scrubMath'
import { leadFrame, matchEvents, playerEvents } from './scrubMarks'
import type { TimelineMarks } from './useTimelineMarks'
import type { ReplayKill } from '../features/match-replay/model/killFeedLogic'
import { framesPerSecond } from '../lib/replay/replayLogic'

const noop = vi.fn()
const sound = { available: false } as any

function baseProps(): Record<string, unknown> {
  return {
    doc: testReplayDoc(),
    frameStore: createFrameStore(0),
    playing: false,
    speed: 1,
    viewpoint: null,
    cameraMode: 'fp',
    onSetCameraMode: noop,
    events: [],
    onStepEvent: noop,
    eventFollow: true,
    onSetEventFollow: noop,
    sound,
    onTogglePlay: noop,
    onRestart: noop,
    onSetSpeed: noop,
    onSetViewpoint: noop,
    view: '3d',
    onSetView: noop,
    onScrub: noop,
    onToggleScoreboard: noop,
    scoreboardOn: false,
    onToggleSettings: noop,
    settingsRef: { current: null },
    onToggleExport: noop,
    exportDisabled: true,
    onExportFilm: noop,
    exportFilmBusy: false,
    onToggleFullscreen: noop,
    fullscreenActive: false,
  }
}

function renderTransport(overrides: Record<string, unknown> = {}) {
  const props = { ...baseProps(), ...overrides }
  return { doc: props.doc as ReturnType<typeof testReplayDoc>, utils: render(<PlayerTransport {...(props as any)} />) }
}

describe('fixed team colors on the plate and the picker (teamColorRule)', () => {
  // Alpha on Eagle (film team 0), Bravo on Cobra (film team 1).
  const teamDoc = () => testReplayDoc({
    roster: [
      { filmIndex: 0, xuid: 'a', name: 'Alpha', team: 0 },
      { filmIndex: 1, xuid: 'b', name: 'Bravo', team: 1 },
    ],
  })
  const FRIENDLY = dispositionEntry('friendly', 'light_blue')
  const ENEMY = dispositionEntry('enemy', 'light_red')
  const OBSERVER = [observerTeamEntry('purple')!, observerTeamEntry('yellow')!] as const

  /** The chain the match screen runs: the rule, the observer pair, then the document identity. */
  function teamColorOfXuidFor(doc: ReturnType<typeof testReplayDoc>, viewpoint: string, ownTeam: number | null) {
    const allyTeam = buildDocumentTeamIdentity(doc, viewpoint, () => '', '#888').allegiance.allyTeam
    const byTeam = teamColorsByTeam({ camps: [0, 1], ownTeam, freeCamera: false, friendly: FRIENDLY, enemy: ENEMY, observer: OBSERVER })
    const pair = observerPair(FRIENDLY, ENEMY, { byTeam, allyTeam })
    return buildDocumentTeamIdentity(doc, viewpoint, (ally) => (ally ? pair.ally : pair.enemy).killFeed, '#888').colorOfXuid
  }

  /** The plate's color (the followed player's team) and the picker's team headers, Eagle first. */
  function plateColors(viewpoint: string, ownTeam: number | null) {
    const doc = teamDoc()
    const { utils } = renderTransport({ doc, viewpoint, teamColorOfXuid: teamColorOfXuidFor(doc, viewpoint, ownTeam) })
    const tl = utils.container.querySelector('.bc-tl') as HTMLElement
    fireEvent.click(screen.getByRole('button', { name: /^Followed player/ }))
    const headers = [...utils.container.querySelectorAll('.bc-pov-team')].map((el) => (el as HTMLElement).style.getPropertyValue('--bc-team'))
    const out = { plate: tl.style.getPropertyValue('--bc-team'), headers }
    utils.unmount()
    return out
  }

  it('in his own match (Cobra), his team is friendly and the other enemy, whoever is followed', () => {
    expect(plateColors('b', 1)).toEqual({ plate: FRIENDLY.killFeed, headers: [ENEMY.killFeed, FRIENDLY.killFeed] })
    expect(plateColors('a', 1)).toEqual({ plate: ENEMY.killFeed, headers: [ENEMY.killFeed, FRIENDLY.killFeed] })
  })

  it('in a match he is not in, Eagle takes Observer Team 1 and Cobra Team 2, whoever is followed', () => {
    expect(plateColors('a', null)).toEqual({ plate: OBSERVER[0].killFeed, headers: [OBSERVER[0].killFeed, OBSERVER[1].killFeed] })
    expect(plateColors('b', null)).toEqual({ plate: OBSERVER[1].killFeed, headers: [OBSERVER[0].killFeed, OBSERVER[1].killFeed] })
  })
})

it('renders the scrub bar as a slider with the match time', () => {
  renderTransport()
  const slider = screen.getByRole('slider', { name: 'Match time' })
  expect(slider).toHaveAttribute('data-replay-timeline', '')
})

it('shows the clock and the total time', () => {
  renderTransport()
  const time = document.querySelector('.bc-time')
  expect(time).toBeTruthy()
  expect(time!.textContent).toMatch(/0:00 \/ \d+:\d\d/)
})

it('renders one speed segment per multiplier, with the current one pressed', () => {
  renderTransport()
  const segments = screen.getByRole('group', { name: 'Speed' }).querySelectorAll('button')
  expect(segments.length).toBeGreaterThan(1)
  expect(screen.getByRole('button', { name: '1×', pressed: true })).toBeInTheDocument()
})

it('the player plate opens the follow picker: Free camera, then every roster entry', () => {
  const onSetViewpoint = vi.fn()
  const { doc, utils } = renderTransport({ onSetViewpoint })
  fireEvent.click(screen.getByRole('button', { name: /^Followed player/ }))
  const items = utils.container.querySelectorAll('.bc-pov-pop .bc-pov-item')
  expect(items.length).toBe(doc.roster.length + 1) // the roster plus "Free camera"
  fireEvent.click(screen.getByRole('button', { name: 'Free camera' }))
  expect(onSetViewpoint).toHaveBeenCalledWith(null)
  expect(utils.container.querySelector('.bc-pov-pop')).toBeNull()
})

it('calls onTogglePlay when the play button is clicked', () => {
  const onTogglePlay = vi.fn()
  renderTransport({ onTogglePlay })
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  expect(onTogglePlay).toHaveBeenCalledOnce()
})

it('calls onScrub with the frame under the pointer when the scrub bar is clicked', () => {
  const onScrub = vi.fn()
  const { doc, utils } = renderTransport({ onScrub })
  const bar = utils.container.querySelector('.bc-scrub')!
  vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 200, height: 18, right: 200, bottom: 18, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect)
  fireEvent.pointerDown(bar, { clientX: 100, clientY: 9 })
  expect(onScrub).toHaveBeenCalledOnce()
  expect(onScrub).toHaveBeenCalledWith(frameAt(0.5, doc.frameCount))
})

it('calls onScrub(0) on Home and onScrub(last) on End', () => {
  const onScrub = vi.fn()
  const { doc, utils } = renderTransport({ onScrub })
  const bar = utils.container.querySelector('.bc-scrub')!
  fireEvent.keyDown(bar, { key: 'Home' })
  expect(onScrub).toHaveBeenLastCalledWith(0)
  fireEvent.keyDown(bar, { key: 'End' })
  expect(onScrub).toHaveBeenLastCalledWith(doc.frameCount - 1)
})

it('renders the view segments with the current one pressed', () => {
  renderTransport()
  expect(screen.getByRole('button', { name: '3D', pressed: true })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '2D', pressed: false })).toBeInTheDocument()
})

it('calls onSetView with the view of the clicked segment', () => {
  const onSetView = vi.fn()
  renderTransport({ view: '3d', onSetView })
  fireEvent.click(screen.getByRole('button', { name: '2D' }))
  expect(onSetView).toHaveBeenCalledOnce()
  expect(onSetView).toHaveBeenCalledWith('top')
})

it('calls onSetSpeed with the value of the clicked speed segment', () => {
  const onSetSpeed = vi.fn()
  renderTransport({ onSetSpeed })
  fireEvent.click(screen.getByRole('button', { name: '2×' }))
  expect(onSetSpeed).toHaveBeenCalledOnce()
  expect(onSetSpeed).toHaveBeenCalledWith(2)
})

it('has no seek buttons (Left and Right seek through the shortcuts)', () => {
  renderTransport()
  expect(screen.queryByRole('button', { name: /10 seconds/ })).toBeNull()
})

it('lays the row out as left side, centered clock, right side', () => {
  const { utils } = renderTransport()
  const row = utils.container.querySelector('.bc-ctl')!
  const cells = [...row.children].map((el) => el.className)
  expect(cells).toEqual(['bc-ctl-side bc-ctl-left', 'bc-time', 'bc-ctl-side bc-ctl-right'])
  // The view segment is the first control at the far left (the POV moved to the timeline's plate).
  expect(row.querySelector('.bc-ctl-left button')).toHaveTextContent('3D')
})

it('draws scoreboard, kill feed, settings, render video, export film and fullscreen as icon buttons with tooltips, in that order', () => {
  const { utils } = renderTransport({ exportDisabled: false })
  const tools = [...utils.container.querySelectorAll('.bc-ctl-tools .bc-icon-btn')]
  expect(tools.map((b) => b.getAttribute('aria-label'))).toEqual(['Scoreboard', 'Kill feed', 'Settings', 'Render video', 'Export film', 'Fullscreen'])
  for (const button of tools) {
    expect(button.textContent).toBe('')
    expect(button.querySelector('svg')).toBeTruthy()
    const label = button.getAttribute('aria-label')!
    const tip = button.getAttribute('data-tip')!
    // Most tooltips start with the label; Export film has a custom tip.
    if (label !== 'Export film') {
      expect(tip).toMatch(new RegExp('^' + label))
    } else {
      expect(tip).toBe('Save this match as a .film file you can share')
    }
  }
})

it('shows the camera-script button only when onToggleCamera is given, and calls it', () => {
  renderTransport()
  expect(screen.queryByRole('button', { name: 'Camera script' })).toBeNull()

  const onToggleCamera = vi.fn()
  renderTransport({ onToggleCamera })
  fireEvent.click(screen.getByRole('button', { name: 'Camera script' }))
  expect(onToggleCamera).toHaveBeenCalledOnce()
})

it('sits between settings and render video and is pressed while the panel is open', () => {
  const { utils } = renderTransport({ onToggleCamera: noop, cameraOpen: true })
  const tools = [...utils.container.querySelectorAll('.bc-ctl-tools .bc-icon-btn')].map((b) => b.getAttribute('aria-label'))
  expect(tools).toEqual(['Scoreboard', 'Kill feed', 'Settings', 'Camera script', 'Render video', 'Export film', 'Fullscreen'])
  expect(screen.getByRole('button', { name: 'Camera script' })).toHaveAttribute('aria-pressed', 'true')
})

it('fires the handler of every icon button', () => {
  const handlers = {
    onToggleScoreboard: vi.fn(), onToggleSettings: vi.fn(), onToggleExport: vi.fn(), onExportFilm: vi.fn(), onToggleFullscreen: vi.fn(),
    onRestart: vi.fn(), onTogglePlay: vi.fn(),
  }
  const settingsRef = { current: null as HTMLButtonElement | null }
  renderTransport({ ...handlers, settingsRef, exportDisabled: false })
  for (const name of ['Scoreboard', 'Kill feed', 'Settings', 'Render video', 'Export film', 'Fullscreen', 'Restart', 'Play']) {
    fireEvent.click(screen.getByRole('button', { name }))
  }
  for (const handler of Object.values(handlers)) expect(handler).toHaveBeenCalledOnce()
  expect(settingsRef.current).toBe(screen.getByRole('button', { name: 'Settings' }))
})

it('reflects the scoreboard and fullscreen states in the icon buttons', () => {
  renderTransport({ scoreboardOn: true, fullscreenActive: true, playing: true })
  expect(screen.getByRole('button', { name: 'Scoreboard' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toHaveAttribute('data-tip', 'Exit fullscreen (F)')
  expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
})

it('disables the render video button when the export is unavailable, and Export film while it runs', () => {
  renderTransport({ exportDisabled: true, exportFilmBusy: true })
  expect(screen.getByRole('button', { name: 'Render video' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Export film' })).toBeDisabled()
})

it('saves the match as a .film: the Export film button carries its tooltip and calls onExportFilm', () => {
  const onExportFilm = vi.fn()
  renderTransport({ onExportFilm, exportDisabled: false })
  const button = screen.getByRole('button', { name: 'Export film' })
  expect(button).not.toBeDisabled()
  expect(button).toHaveAttribute('data-tip', 'Save this match as a .film file you can share')
  fireEvent.click(button)
  expect(onExportFilm).toHaveBeenCalledOnce()
})

it('groups view and camera mode under one Camera label', () => {
  renderTransport()
  const group = screen.getByRole('group', { name: 'Camera' })
  expect(group.querySelector('[aria-label="View"]')).toBeTruthy()
  expect(group.querySelector('[aria-label="Camera mode"]')).toBeTruthy()
})

it('presses the current camera mode and calls onSetCameraMode with the clicked one', () => {
  const onSetCameraMode = vi.fn()
  renderTransport({ cameraMode: 'tp', onSetCameraMode })
  expect(screen.getByRole('button', { name: '3rd person', pressed: true })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Free view' }))
  expect(onSetCameraMode).toHaveBeenCalledWith('free')
})

it('keeps the camera mode segment in place but disabled in 2D', () => {
  renderTransport({ view: 'top' })
  for (const name of ['1st person', '3rd person', 'Free view']) {
    expect(screen.getByRole('button', { name })).toBeDisabled()
  }
  expect(screen.getByRole('button', { name: /^Followed player/ })).not.toBeDisabled()
})

it('reads Free camera on the plate when no player is followed', () => {
  const { utils } = renderTransport({ viewpoint: null, cameraMode: 'free' })
  expect(utils.container.querySelector('.bc-tl-plate-name')).toHaveTextContent('Free camera')
})

it('carries the running render progress on the render video button', () => {
  renderTransport({ exportProgress: 42.4, exportDisabled: true })
  const button = screen.getByRole('button', { name: 'Rendering 42%' })
  expect(button).not.toBeDisabled()
})
const markKills = [
  { xuid: 'A', victimXuid: 'B', victimGamertag: 'Bravo', replayMs: 20_000, weaponLabel: 'BR75', medals: [] },
  { xuid: 'B', victimXuid: 'A', victimGamertag: 'Alpha', replayMs: 40_000, weaponLabel: '', medals: [] },
] as unknown as ReplayKill[]
const markMedals = [{ ms: 20_000, xuid: 'A', name: 'Double Kill' }]
const markName = (xuid: string, fallback?: string) => fallback ?? xuid

it('seeks to the lead frame of a clicked mark without a track seek', () => {
  const onScrub = vi.fn()
  const doc = testReplayDoc()
  const events = playerEvents('A', markKills, markMedals, markName)
  renderTransport({ onScrub, events })
  const kill = screen.getByRole('button', { name: /^Kill: Bravo \(BR75\)/ })
  fireEvent.pointerDown(kill, { clientX: 5 })
  fireEvent.click(kill)
  expect(onScrub).toHaveBeenCalledOnce()
  expect(onScrub).toHaveBeenCalledWith(leadFrame(20_000, framesPerSecond(doc), doc.frameCount))
})

const glideStub = () => ({ target: createFrameStore(-1), rate: createFrameStore(0), to: vi.fn(), seek: vi.fn() })
const barAt200 = (bar: Element) => vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({
  left: 0, top: 0, width: 200, height: 18, right: 200, bottom: 18, x: 0, y: 0, toJSON: () => ({}),
} as DOMRect)

it('a click on the scrub bar seeks by hand and a drag glides', () => {
  const onScrub = vi.fn()
  const glide = glideStub()
  const { doc, utils } = renderTransport({ onScrub, glide })
  const bar = utils.container.querySelector('.bc-scrub')!
  barAt200(bar)
  ;(bar as HTMLElement).setPointerCapture = vi.fn()
  fireEvent.pointerDown(bar, { clientX: 100 })
  fireEvent.pointerMove(bar, { clientX: 150 })
  expect(glide.seek.mock.calls).toEqual([[frameAt(0.5, doc.frameCount)]])
  expect(glide.to.mock.calls).toEqual([[frameAt(0.75, doc.frameCount)]])
  expect(onScrub).not.toHaveBeenCalled()
})

it('a right-click on the scrub bar cuts there and never starts a glide', () => {
  const onScrub = vi.fn()
  const glide = glideStub()
  const { doc, utils } = renderTransport({ onScrub, glide })
  const bar = utils.container.querySelector('.bc-scrub')!
  barAt200(bar)
  fireEvent.pointerDown(bar, { clientX: 50, button: 2 })
  const menu = fireEvent.contextMenu(bar, { clientX: 50 })
  expect(menu).toBe(false) // the browser's menu is suppressed
  expect(glide.to).not.toHaveBeenCalled()
  expect(glide.seek).not.toHaveBeenCalled()
  expect(onScrub).toHaveBeenCalledWith(frameAt(0.25, doc.frameCount))
})

it('a double-click or a Shift+click on the scrub bar cuts there', () => {
  const onScrub = vi.fn()
  const glide = glideStub()
  const { doc, utils } = renderTransport({ onScrub, glide })
  const bar = utils.container.querySelector('.bc-scrub')!
  barAt200(bar)
  fireEvent.doubleClick(bar, { clientX: 150 })
  expect(onScrub).toHaveBeenLastCalledWith(frameAt(0.75, doc.frameCount))
  fireEvent.pointerDown(bar, { clientX: 50, shiftKey: true })
  expect(onScrub).toHaveBeenLastCalledWith(frameAt(0.25, doc.frameCount))
  expect(glide.to).not.toHaveBeenCalled()
  expect(glide.seek).not.toHaveBeenCalled()
})

it("a click, a right-click and a Shift+click on a mark all cut to the mark's lead frame", () => {
  const onScrub = vi.fn()
  const glide = glideStub()
  const doc = testReplayDoc()
  renderTransport({ onScrub, glide, events: playerEvents('A', markKills, markMedals, markName) })
  const kill = screen.getByRole('button', { name: /^Kill: Bravo \(BR75\)/ })
  fireEvent.click(kill)
  fireEvent.contextMenu(kill)
  fireEvent.click(kill, { shiftKey: true })
  expect(glide.to).not.toHaveBeenCalled()
  expect(glide.seek).not.toHaveBeenCalled()
  expect(onScrub.mock.calls).toEqual(Array(3).fill([leadFrame(20_000, framesPerSecond(doc), doc.frameCount)]))
})

it('a glide shows its ghost head and its speed, and both go when it ends', () => {
  const glide = glideStub()
  const { doc, utils } = renderTransport({ glide })
  expect(utils.container.querySelector('.bc-scrub-ghost, .bc-scrub-rate')).toBeNull()
  act(() => { glide.target.set(doc.frameCount - 1); glide.rate.set(16) })
  expect(utils.container.querySelector<HTMLElement>('.bc-scrub-ghost')!.style.left).toBe('100%')
  expect(utils.container.querySelector('.bc-scrub-rate')!.textContent).toBe('16x ▶▶')
  act(() => { glide.target.set(-1); glide.rate.set(0) })
  expect(utils.container.querySelector('.bc-scrub-ghost, .bc-scrub-rate')).toBeNull()
})

it("draws the selected player's kill, death and medal marks, and changes them with the viewpoint", () => {
  const { utils } = renderTransport({ events: playerEvents('A', markKills, markMedals, markName) })
  // Each mark carries its kind's glyph (markStyles), which is the legend.
  const kinds = () => [...utils.container.querySelectorAll('.bc-scrub-mark i.bc-mark-glyph')].map((i) => i.className.match(/bc-mark-glyph-(kill|death|medal)/)?.[1]).sort()
  expect(kinds()).toEqual(['death', 'kill', 'medal'])
  expect(screen.getByRole('button', { name: /^Double Kill 0:20/ })).toBeInTheDocument()
  utils.rerender(<PlayerTransport {...({ ...baseProps(), events: playerEvents('B', markKills, markMedals, markName) } as any)} />)
  expect(kinds()).toEqual(['death', 'kill'])
  expect(screen.getByRole('button', { name: /^Kill: Alpha/ })).toBeInTheDocument()
})

it('a lane switch (another player, the free camera) reuses every node of the lane and adds none', () => {
  // A medal with art (its own background), so a slot's art switches between a medal and a glyph.
  const medals = [{ ms: 20_000, xuid: 'A', name: 'Double Kill', imageUrl: 'double.png' }]
  // A and B each die once (B at 0:20, A at 0:40) and come back: one dead stretch in each lane.
  const life = (slot: number, xuid: string, from: number, to: number) => ({ slot, team: -1, xuid, startFrame: from, endFrame: to, points: [{ t: from, x: 0, y: 0 }, { t: to, x: 1, y: 0 }] })
  const doc = testReplayDoc({ frameIntervalMs: 1000, tracks: [life(1, 'A', 0, 40), life(1, 'A', 45, 199), life(2, 'B', 0, 20), life(2, 'B', 25, 199)] })
  const props = (events: unknown, viewpoint: string | null) => ({ ...baseProps(), doc, kills: markKills, medals, viewpoint, events }) as any
  const { utils } = renderTransport(props(playerEvents('A', markKills, medals, markName), 'A'))
  const lane = utils.container.querySelector('.bc-tl-lane')!
  const visible = (selector: string) => [...lane.querySelectorAll(selector)].filter((n) => (n as HTMLElement).style.display !== 'none')
  const everything = () => [...lane.querySelectorAll('*')]
  const first = everything()
  expect(visible('.bc-scrub-mark').length).toBeGreaterThan(1)
  expect(visible('.bc-lane-art')).toHaveLength(1)
  // A died once: his dead stretch shows.
  expect(visible('.bc-tl-dead')).toHaveLength(1)
  const added: Node[] = []
  const record = (records: MutationRecord[]) => { for (const r of records) added.push(...r.addedNodes) }
  const observer = new MutationObserver(record)
  observer.observe(lane, { childList: true, subtree: true })
  utils.rerender(<PlayerTransport {...props(matchEvents(markKills, medals, markName), null)} />)
  expect(screen.getByRole('button', { name: /^Kill: A > Bravo/ })).toBeInTheDocument()
  expect(visible('.bc-lane-art')).toHaveLength(1)
  // The free camera has no dead stretches.
  expect(visible('.bc-tl-dead')).toHaveLength(0)
  utils.rerender(<PlayerTransport {...props(playerEvents('B', markKills, medals, markName), 'B')} />)
  expect(screen.getByRole('button', { name: /^Kill: Alpha/ })).toBeInTheDocument()
  expect(visible('.bc-lane-art')).toHaveLength(0)
  expect(visible('.bc-tl-dead')).toHaveLength(1)
  utils.rerender(<PlayerTransport {...props(playerEvents('A', markKills, medals, markName), 'A')} />)
  expect(visible('.bc-lane-art')).toHaveLength(1)
  record(observer.takeRecords())
  observer.disconnect()
  expect(added).toEqual([])
  expect(everything()).toEqual(first)
})
it('the pools are sized from every lane at mount: the first switch to the biggest lane adds no node', () => {
  // C dies three times and comes back each time, and earns three medals at one moment (one mark
  // with three art children); A, followed at mount, has one kill, one death and no medal art.
  const kills = [
    ...markKills,
    { xuid: 'A', victimXuid: 'C', victimGamertag: 'Charlie', replayMs: 60_000, weaponLabel: '', medals: [] },
    { xuid: 'B', victimXuid: 'C', victimGamertag: 'Charlie', replayMs: 100_000, weaponLabel: '', medals: [] },
    { xuid: 'C', victimXuid: 'B', victimGamertag: 'Bravo', replayMs: 120_000, weaponLabel: '', medals: [] },
    { xuid: 'A', victimXuid: 'C', victimGamertag: 'Charlie', replayMs: 140_000, weaponLabel: '', medals: [] },
  ] as unknown as ReplayKill[]
  const medals = ['Double Kill', 'Triple Kill', 'Overkill'].map((name) => ({ ms: 150_000, xuid: 'C', name, imageUrl: `${name}.png` }))
  const life = (slot: number, xuid: string, from: number, to: number) => ({ slot, team: -1, xuid, startFrame: from, endFrame: to, points: [{ t: from, x: 0, y: 0 }, { t: to, x: 1, y: 0 }] })
  const doc = testReplayDoc({
    frameIntervalMs: 1000,
    tracks: [life(1, 'A', 0, 40), life(1, 'A', 45, 199), life(2, 'B', 0, 199), life(3, 'C', 0, 60), life(3, 'C', 65, 100), life(3, 'C', 105, 140), life(3, 'C', 145, 199)],
  })
  const props = (events: unknown, viewpoint: string | null) => ({ ...baseProps(), doc, kills, medals, viewpoint, events }) as any
  const { utils } = renderTransport(props(playerEvents('A', kills, medals, markName), 'A'))
  const lane = utils.container.querySelector('.bc-tl-lane')!
  const visible = (selector: string) => [...lane.querySelectorAll(selector)].filter((n) => (n as HTMLElement).style.display !== 'none')
  expect(visible('.bc-lane-art')).toHaveLength(0)
  expect(visible('.bc-tl-dead')).toHaveLength(1)
  const added: Node[] = []
  const observer = new MutationObserver((records) => { for (const r of records) added.push(...r.addedNodes) })
  observer.observe(lane, { childList: true, subtree: true })
  // Straight to the player with the most deaths and medal art, then to the whole match.
  utils.rerender(<PlayerTransport {...props(playerEvents('C', kills, medals, markName), 'C')} />)
  expect(visible('.bc-tl-dead')).toHaveLength(3)
  expect(visible('.bc-lane-art')).toHaveLength(3)
  utils.rerender(<PlayerTransport {...props(matchEvents(kills, medals, markName), null)} />)
  expect(visible('.bc-lane-art')).toHaveLength(3)
  for (const r of observer.takeRecords()) added.push(...r.addedNodes)
  observer.disconnect()
  expect(added).toEqual([])
})
it('steps to the previous and next event from the bar buttons', () => {
  const onStepEvent = vi.fn()
  renderTransport({ onStepEvent, events: playerEvents('A', markKills, markMedals, markName) })
  fireEvent.click(screen.getByRole('button', { name: 'Previous event' }))
  fireEvent.click(screen.getByRole('button', { name: 'Next event' }))
  expect(onStepEvent.mock.calls).toEqual([[-1], [1]])
})

const stubTimeline = (overrides: Partial<TimelineMarks> = {}): TimelineMarks => ({
  groups: [
    {
      kind: 'detonation', label: 'Detonations (2)',
      choices: [
        { key: 'detonation', kind: 'detonation', label: 'All detonations (2)', count: 2 },
        { key: 'detonation/frag', kind: 'detonation', type: 'frag', label: 'frag (1)', count: 1 },
      ],
    },
  ],
  ledger: [],
  playerOn: { kill: true, death: true, medal: false },
  togglePlayer: noop,
  ledgerOn: (kind: string) => kind === 'detonation',
  toggleLedger: noop,
  ledgerType: () => '',
  setLedgerType: noop,
  searchQuery: '',
  setSearchQuery: noop,
  searchActive: false,
  events: [],
  ...overrides,
})

it('shows no marks controls without a timeline', () => {
  renderTransport()
  expect(screen.queryByRole('button', { name: 'Marks' })).toBeNull()
  expect(screen.queryByRole('checkbox', { name: 'Event follow' })).toBeNull()
})

it('the Marks menu lists the player kinds and the ledger kinds, each row carrying its glyph', () => {
  const { utils } = renderTransport({ timeline: stubTimeline(), viewpoint: 'A' })
  fireEvent.click(screen.getByRole('button', { name: 'Marks' }))
  const rows = [...utils.container.querySelectorAll('.bc-marks-pop .bc-marks-row label, .bc-marks-pop .bc-marks-row')]
  expect(rows.map((r) => r.textContent?.replace(/\d+$/, ''))).toEqual(['Kills', 'Deaths', 'Medals', 'Detonations (2)'])
  const glyphs = [...utils.container.querySelectorAll('.bc-marks-pop i.bc-mark-glyph')].map((i) => i.className)
  expect(glyphs).toEqual(['bc-mark-glyph bc-mark-glyph-kill', 'bc-mark-glyph bc-mark-glyph-death', 'bc-mark-glyph bc-mark-glyph-medal', 'bc-mark-glyph bc-mark-glyph-detonation'])
  expect(utils.container.textContent).toContain('Marks jump to 2 s before their event')
})

it('in free camera the Marks menu offers no deaths (the lane has no deaths row)', () => {
  const { utils } = renderTransport({ timeline: stubTimeline() })
  fireEvent.click(screen.getByRole('button', { name: 'Marks' }))
  const rows = [...utils.container.querySelectorAll('.bc-marks-pop .bc-marks-row')]
  expect(rows.map((r) => r.textContent)).toEqual(['Kills', 'Medals', 'Detonations (2)2'])
  expect(utils.container.textContent).toContain('Marks jump to 2 s before their event')
})

it("the Marks menu counts the followed player's kills, deaths and medals", () => {
  const { utils } = renderTransport({ timeline: stubTimeline(), viewpoint: 'A', kills: markKills, medals: markMedals })
  fireEvent.click(screen.getByRole('button', { name: 'Marks' }))
  const rows = [...utils.container.querySelectorAll('.bc-marks-pop .bc-marks-row')].slice(0, 3)
  expect(rows.map((r) => r.textContent)).toEqual(['Kills1', 'Deaths1', 'Medals1'])
})

it("the plate counts the followed player's K / D / A up to the playhead, never the match totals", () => {
  const feedDoc = testReplayDoc({ frameCount: 3000 })
  const fps = framesPerSecond(feedDoc)
  const series = (total: { t: number; v: number }[]) => ({ rounds: [], total })
  // The film's counters for A: a kill at frame 100, a death at 200, an assist at 300.
  const doc = testReplayDoc({
    frameCount: 3000,
    roster: [{ filmIndex: 0, xuid: 'A', name: 'A', team: 0 }],
    scoreTimeline: {
      teams: [{ teamId: 0, rounds: [], total: [] }],
      players: [{
        xuid: 'A',
        score: series([]),
        kills: series([{ t: 100, v: 1 }]),
        deaths: series([{ t: 200, v: 1 }]),
        assists: series([{ t: 300, v: 1 }]),
      }],
    },
  })
  // The match sheet's whole-match totals are never what the plate shows.
  const sheet = [{ xuid: 'A', gamertag: 'A', team_side: null, kills: 8, deaths: 12, assists: 3 }]
  const frameStore = createFrameStore(0)
  const live = renderTransport({ doc, frameStore, timeline: stubTimeline(), viewpoint: 'A', kills: markKills, sheet })
  const plate = () => live.utils.container.querySelector('.bc-tl-plate-kd')?.textContent
  expect(plate()).toBe('0 / 0 / 0')
  act(() => frameStore.set(250))
  expect(plate()).toBe('1 / 1 / 0')
  act(() => frameStore.set(300))
  expect(plate()).toBe('1 / 1 / 1')
  act(() => frameStore.set(50)) // a seek back counts back down
  expect(plate()).toBe('0 / 0 / 0')
  live.utils.unmount()

  // A film with no counters for him: the kill feed's kills and deaths up to the playhead.
  const feedStore = createFrameStore(0)
  const feed = renderTransport({ doc: feedDoc, frameStore: feedStore, timeline: stubTimeline(), viewpoint: 'A', kills: markKills })
  const feedPlate = () => feed.utils.container.querySelector('.bc-tl-plate-kd')?.textContent
  expect(feedPlate()).toBe('0 / 0')
  act(() => feedStore.set(Math.ceil(30 * fps)))
  expect(feedPlate()).toBe('1 / 0')
  act(() => feedStore.set(Math.ceil(45 * fps)))
  expect(feedPlate()).toBe('1 / 1')
})

it('a checked kind with several types offers a type select, and toggling a row calls the timeline', () => {
  const toggleLedger = vi.fn()
  renderTransport({ timeline: stubTimeline({ toggleLedger }) })
  fireEvent.click(screen.getByRole('button', { name: 'Marks' }))
  const type = screen.getByRole('combobox', { name: 'Detonations (2): type' })
  expect(type).toHaveValue('')
  fireEvent.change(type, { target: { value: 'frag' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Detonations (2)2' }))
  expect(toggleLedger).toHaveBeenCalledWith('detonation')
})

it('the Event follow checkbox reports its state, calls onSetEventFollow, and is disabled in 2D', () => {
  const onSetEventFollow = vi.fn()
  const { utils } = renderTransport({ timeline: stubTimeline(), eventFollow: true, onSetEventFollow })
  const box = screen.getByRole('checkbox', { name: 'Event follow' })
  expect(box).toBeChecked()
  fireEvent.click(box)
  expect(onSetEventFollow).toHaveBeenCalledWith(false)
  expect(screen.queryByRole('button', { name: 'Finder' })).toBeNull()
  utils.rerender(<PlayerTransport {...({ ...baseProps(), timeline: stubTimeline(), view: 'top' } as any)} />)
  expect(screen.getByRole('checkbox', { name: 'Event follow' })).toBeDisabled()
})

it('the Following chip names what the camera follows, and its button goes back to the view before', () => {
  const onBackToMyView = vi.fn()
  const { utils } = renderTransport({ timeline: stubTimeline() })
  expect(utils.container.querySelector('.bc-follow-chip')).toBeNull()
  utils.rerender(<PlayerTransport {...({ ...baseProps(), timeline: stubTimeline(), following: 'plasma grenade', onBackToMyView } as any)} />)
  expect(utils.container.querySelector('.bc-follow-chip')?.textContent).toContain('Following: plasma grenade')
  fireEvent.click(screen.getByRole('button', { name: 'Back to my view' }))
  expect(onBackToMyView).toHaveBeenCalledOnce()
})