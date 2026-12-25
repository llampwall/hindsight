// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { drawSession, dropDrawSession } from './drawSession'
import type { ToWorker } from './protocol'
import { drawLockName, earlierThreadGone } from './threadLock'

const locks = { request: vi.fn() }
const sent: string[] = []
const worker = { onmessage: null, onerror: null, terminate: vi.fn(), postMessage: (m: ToWorker) => sent.push(m.type) }

beforeEach(() => {
  sent.length = 0
  sessionStorage.clear()
  locks.request.mockReset()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  dropDrawSession()
})
afterEach(() => { Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }) })

it('keeps one lock name for the window', () => {
  const name = drawLockName()
  expect(name).toBeTruthy()
  expect(drawLockName()).toBe(name)
})

it('holds a match back until the earlier thread is gone, in order, and passes the lock name at once', async () => {
  let gone = () => {}
  locks.request.mockImplementation((_name: string, _o: unknown, then: () => unknown) => new Promise<void>((resolve) => { gone = () => { then(); resolve() } }))
  const session = drawSession(() => worker as unknown as Worker)
  session.post({ type: 'film', film: 1, at: 0 })
  session.post({ type: 'close' })
  expect(sent).toEqual(['hold'])
  gone()
  await vi.waitFor(() => expect(sent).toEqual(['hold', 'film', 'close']))
  session.post({ type: 'close' })
  expect(sent).toHaveLength(4)
})

it('goes on when the earlier thread never goes', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  locks.request.mockRejectedValue(new DOMException('timed out', 'TimeoutError'))
  await expect(earlierThreadGone('x', 5)).resolves.toBeUndefined()
  expect(warn).toHaveBeenCalled()
  warn.mockRestore()
})
