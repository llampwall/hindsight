// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useMinimap3d: the corner minimap is on by default and toggled with `N`; a host that draws its own
 * 2D view turns it off for good (`allowed` false: `SceneHost.minimap`), whatever the key says.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ReplayScene3d } from '../scene3d/replayScene3d'
import { useMinimap3d } from './useMinimap3d'

function sceneRef() {
  const setMinimap = vi.fn()
  return { ref: { current: { setMinimap } as unknown as ReplayScene3d }, setMinimap }
}

afterEach(() => {
  try {
    window.localStorage.clear()
  } catch {
    // no storage here: nothing to clear
  }
})

describe('useMinimap3d', () => {
  it('draws the minimap by default, and the N key toggles it', () => {
    const { ref, setMinimap } = sceneRef()
    renderHook(() => useMinimap3d(ref, true))
    expect(setMinimap).toHaveBeenLastCalledWith(true)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n' }))
    })
    expect(setMinimap).toHaveBeenLastCalledWith(false)
  })

  it('never draws it when the host does not allow it, and the N key does not bring it back', () => {
    const { ref, setMinimap } = sceneRef()
    renderHook(() => useMinimap3d(ref, true, false, false))
    expect(setMinimap).toHaveBeenLastCalledWith(false)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n' }))
    })
    expect(setMinimap.mock.calls.every(([on]) => on === false)).toBe(true)
  })

  it('draws it again when the host allows it again', () => {
    const { ref, setMinimap } = sceneRef()
    const { rerender } = renderHook(({ allowed }) => useMinimap3d(ref, true, false, allowed), { initialProps: { allowed: false } })
    expect(setMinimap).toHaveBeenLastCalledWith(false)
    rerender({ allowed: true })
    expect(setMinimap).toHaveBeenLastCalledWith(true)
  })

  it('touches nothing before the scene is ready', () => {
    const { ref, setMinimap } = sceneRef()
    renderHook(() => useMinimap3d(ref, false))
    expect(setMinimap).not.toHaveBeenCalled()
  })
})
