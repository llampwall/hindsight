// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { REPLAY_SHORTCUT_LIST, useReplayShortcuts, type ReplayShortcutHandlers } from './useReplayShortcuts'

function handlers(overrides: Partial<ReplayShortcutHandlers> = {}): ReplayShortcutHandlers {
  return {
    togglePlay: vi.fn(),
    seekBy: vi.fn(),
    stepFrames: vi.fn(),
    restart: vi.fn(),
    toggleSound: vi.fn(),
    toggleFullscreen: vi.fn(),
    skipSeconds: 10,
    enabled: true,
    ...overrides,
  }
}

function press(key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  window.dispatchEvent(event)
  return event
}

it('chooses the camera mode with 1, 2 and 3, in the order of the control bar', () => {
  const setCameraMode = vi.fn()
  const { unmount } = renderHook(() => useReplayShortcuts(handlers({ setCameraMode })))
  press('1')
  press('2')
  press('3')
  expect(setCameraMode.mock.calls).toEqual([['fp'], ['tp'], ['free']])
  unmount()
})

it('leaves the camera keys to the browser when the page has no camera choice (2D)', () => {
  const { unmount } = renderHook(() => useReplayShortcuts(handlers()))
  expect(press('1').defaultPrevented).toBe(false)
  unmount()
})

it('steps to the previous and next event with [ and ]', () => {
  const stepEvent = vi.fn()
  const { unmount } = renderHook(() => useReplayShortcuts(handlers({ stepEvent })))
  press('[')
  press(']')
  expect(stepEvent.mock.calls).toEqual([[-1], [1]])
  unmount()
})

it('J and L shuttle and K stops, once per press however long it is held; the arrows still seek', () => {
  const h = handlers({ shuttle: vi.fn(), stop: vi.fn() })
  const { unmount } = renderHook(() => useReplayShortcuts(h))
  for (const key of ['j', 'L', 'l', 'k']) press(key)
  for (const key of ['j', 'k', 'l']) {
    const held = new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true })
    window.dispatchEvent(held)
    expect(held.defaultPrevented).toBe(true)
  }
  expect(vi.mocked(h.shuttle!).mock.calls).toEqual([[-1], [1], [1]])
  expect(h.stop).toHaveBeenCalledTimes(1)
  expect(h.togglePlay).not.toHaveBeenCalled()
  press('ArrowLeft'); press('ArrowRight')
  expect(vi.mocked(h.seekBy).mock.calls).toEqual([[-10], [10]])
  unmount()
})

it('without a shuttle J and L seek like the arrows and K toggles', () => {
  const h = handlers()
  const { unmount } = renderHook(() => useReplayShortcuts(h))
  press('j'); press('l'); press('k')
  expect(vi.mocked(h.seekBy).mock.calls).toEqual([[-10], [10]])
  expect(h.togglePlay).toHaveBeenCalledTimes(1)
  unmount()
})

it('lists every key the player listens to, generated from its table', () => {
  const find = (does: string) => REPLAY_SHORTCUT_LIST.find((s) => s.does === does)?.keys
  expect(find('Play / pause')).toEqual(['Space'])
  expect(find('Stop, or play when stopped')).toEqual(['K'])
  expect(find('Back 10 seconds')).toEqual(['Left'])
  expect(REPLAY_SHORTCUT_LIST.filter((s) => /16x/.test(s.does)).map((s) => s.keys)).toEqual([['J'], ['L']])
  expect(find('Orbit camera')).toEqual(['4'])
  expect(find('Scoreboard')).toEqual(['Tab (hold)'])
  // Each listed single key really does something: pressing it calls a handler.
  const h = handlers({ setCameraMode: vi.fn(), toggleView: vi.fn(), stepEvent: vi.fn() })
  const { unmount } = renderHook(() => useReplayShortcuts(h))
  for (const entry of REPLAY_SHORTCUT_LIST) {
    for (const label of entry.keys) {
      if (label === 'Tab (hold)') continue
      const key = label === 'Space' ? ' ' : label === 'Left' ? 'ArrowLeft' : label === 'Right' ? 'ArrowRight' : label.toLowerCase()
      expect(press(key).defaultPrevented, `${label} (${entry.does})`).toBe(true)
    }
  }
  unmount()
})
