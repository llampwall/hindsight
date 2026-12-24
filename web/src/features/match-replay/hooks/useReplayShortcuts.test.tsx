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

it('J and L shuttle once per press, however long they are held, and K stops', () => {
  const h = handlers({ shuttle: vi.fn(), stop: vi.fn() })
  const { unmount } = renderHook(() => useReplayShortcuts(h))
  press('j')
  press('L')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', repeat: true, bubbles: true, cancelable: true }))
  press('k')
  expect(vi.mocked(h.shuttle!).mock.calls).toEqual([[-1], [1]])
  expect(h.stop).toHaveBeenCalledOnce()
  expect(h.seekBy).not.toHaveBeenCalled()
  expect(h.togglePlay).not.toHaveBeenCalled()
  unmount()
})

it('lists every key the player listens to, generated from its table', () => {
  const find = (does: string) => REPLAY_SHORTCUT_LIST.find((s) => s.does === does)?.keys
  expect(find('Play / pause')).toEqual(['Space'])
  expect(find('Back 10 seconds')).toEqual(['Left'])
  expect(find('Stop')).toEqual(['K'])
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
