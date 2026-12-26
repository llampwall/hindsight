// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useMatchDetails.test.tsx — the list fills in while the server reads a large store's details:
 * the progress is shown, the list is fetched again on the way and once at the end, and a store
 * with nothing to read costs one question.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { detailsLabel } from './matchIndexModel'
import { DETAILS_REFRESH_MS, useMatchDetails } from './useMatchDetails'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** The server's answer, changed by the test; the questions asked are counted. */
function server(answer: { running: boolean; done: number; total: number }) {
  const fetched = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ...answer }) }))
  vi.stubGlobal('fetch', fetched)
  return { answer, fetched }
}

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

it('shows the progress, fetches the list on the way and once at the end', async () => {
  const { answer } = server({ running: true, done: 10, total: 14200 })
  const refresh = vi.fn()
  const { result } = renderHook(() => useMatchDetails(true, refresh))
  await settle()
  expect(result.current && detailsLabel(result.current)).toBe('Reading match details: 10 of 14,200')
  expect(refresh).not.toHaveBeenCalled()

  answer.done = 900
  await act(async () => { await vi.advanceTimersByTimeAsync(DETAILS_REFRESH_MS + 1000) })
  expect(result.current?.done).toBe(900)
  expect(refresh).toHaveBeenCalledTimes(1)

  Object.assign(answer, { running: false, done: 14200 })
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(result.current).toBeNull()
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('asks once when there is nothing to read, and nothing before the list is there', async () => {
  const { fetched } = server({ running: false, done: 0, total: 0 })
  const refresh = vi.fn()
  const { rerender, result } = renderHook(({ listed }) => useMatchDetails(listed, refresh), { initialProps: { listed: false } })
  await settle()
  expect(fetched).not.toHaveBeenCalled()
  rerender({ listed: true })
  await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
  expect(fetched).toHaveBeenCalledTimes(1)
  expect(result.current).toBeNull()
  expect(refresh).not.toHaveBeenCalled()
})

it('stops asking when the page goes away', async () => {
  const { fetched } = server({ running: true, done: 1, total: 2 })
  const { unmount } = renderHook(() => useMatchDetails(true, () => {}))
  await settle()
  unmount()
  const asked = fetched.mock.calls.length
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(fetched).toHaveBeenCalledTimes(asked)
})
