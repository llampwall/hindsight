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

it('records the warm states as one it3d:hud-shield-warm step, once', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const measure = vi.spyOn(performance, 'measure')
  const { result, rerender } = renderHook(() => useShieldWarmStep(true))
  while (result.current !== null && frames.length > 0) {
    const cb = frames.shift()!
    act(() => cb(0))
  }
  rerender()
  const steps = measure.mock.calls.filter(([name]) => name === 'it3d:hud-shield-warm')
  expect(steps).toHaveLength(1)
  measure.mockRestore()
})

it('records no shield warm step without warm', () => {
  const measure = vi.spyOn(performance, 'measure')
  renderHook(() => useShieldWarmStep(false))
  expect(measure.mock.calls.filter(([name]) => name === 'it3d:hud-shield-warm')).toHaveLength(0)
  measure.mockRestore()
})
