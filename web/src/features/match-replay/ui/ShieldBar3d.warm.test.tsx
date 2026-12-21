// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SHIELD_WARM_FRAMES, useShieldWarmStep } from './ShieldBar3d'

afterEach(() => vi.unstubAllGlobals())

it('steps through every warm shield state once, one per frame, then gives the real state back', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const { result } = renderHook(() => useShieldWarmStep(true))
  const seen: (number | null)[] = [result.current]
  while (result.current !== null && frames.length > 0) {
    const cb = frames.shift()!
    act(() => cb(0))
    seen.push(result.current)
  }
  expect(seen).toEqual([...SHIELD_WARM_FRAMES.map((_, i) => i), null])
  expect(new Set(SHIELD_WARM_FRAMES.map((f) => f.state))).toEqual(new Set(['low', 'broken', 'recharging', 'damaged']))
})

it('paints no warm state without warm', () => {
  const { result } = renderHook(() => useShieldWarmStep(false))
  expect(result.current).toBeNull()
})
