// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { beforeEach, expect, it, vi } from 'vitest'

import { DrawClient } from './drawClient'
import { CLOSE_AFTER_MS, drawSession, dropDrawSession } from './drawSession'
import type { FromWorker, ToWorker } from './protocol'

const sent: ToWorker[] = []
const worker = { onmessage: null as ((e: { data: FromWorker }) => void) | null, onerror: null, terminate: vi.fn(), postMessage: (m: ToWorker) => sent.push(m) }
const say = (m: unknown) => worker.onmessage!({ data: m as FromWorker })
const match = { match: {}, view: {}, inputs: {}, film: 0 } as never

beforeEach(() => {
  sent.length = 0
  dropDrawSession()
  HTMLCanvasElement.prototype.transferControlToOffscreen = function () { return {} as OffscreenCanvas }
})

it('keeps one thread and one canvas from match to match, and hears only the shown match', () => {
  const session = drawSession(() => worker as unknown as Worker)
  const host = document.createElement('div')
  const first = { onReady: vi.fn() }
  const a = new DrawClient(host, first, session)
  a.open(match)
  a.close()
  expect(host.childElementCount).toBe(0)
  const second = { onReady: vi.fn() }
  const b = new DrawClient(host, second, session)
  b.open(match)
  // Handed over once: the second match draws to the canvas the thread has.
  const opens = sent.filter((m) => m.type === 'open')
  expect(opens.map((m) => [m.number, m.canvas !== null])).toEqual([[1, true], [2, false]])
  expect(host.firstElementChild).toBe(session.canvas)
  say({ type: 'ready', match: 1 })
  expect(second.onReady).not.toHaveBeenCalled()
  say({ type: 'ready', match: 2 })
  expect(second.onReady).toHaveBeenCalledTimes(1)
  expect(first.onReady).not.toHaveBeenCalled()
  // A view closed late neither speaks nor takes the new one's picture off the page.
  a.film(5)
  expect(sent.some((m) => m.type === 'film')).toBe(false)
  expect(host.contains(session.canvas)).toBe(true)
})

it('closes a left match a moment later, never the one opened after it, and not at all when the page goes first', () => {
  vi.useFakeTimers()
  try {
    const session = drawSession(() => worker as unknown as Worker)
    const host = document.createElement('div')
    const closes = () => sent.filter((m) => m.type === 'close').length
    const a = new DrawClient(host, {}, session)
    a.open(match)
    a.close()
    expect(closes()).toBe(0) // a reload now ends the thread with its match open
    vi.advanceTimersByTime(CLOSE_AFTER_MS)
    expect(closes()).toBe(1)
    const b = new DrawClient(host, {}, session)
    b.open(match)
    b.close()
    const c = new DrawClient(host, {}, session)
    c.open(match)
    b.close() // late: the thread already has the next match
    vi.advanceTimersByTime(CLOSE_AFTER_MS * 2)
    expect(closes()).toBe(1)
  } finally { vi.useRealTimers() }
})

it('plays the labels a closed match took down', () => {
  const session = drawSession(() => worker as unknown as Worker)
  new DrawClient(document.createElement('div'), {}, session)
  say({ type: 'labels', match: 1, dom: [['new', 5, 'div', null], ['text', 5, 'Ann'], ['kids', 0, [5]]] })
  expect(session.labels.textContent).toBe('Ann')
  session.match++
  say({ type: 'labels', match: 1, dom: [['kids', 0, []]] })
  expect(session.labels.textContent).toBe('')
})

it('ends the thread when the page goes away, not when the page is only set aside', () => {
  worker.terminate.mockClear()
  drawSession(() => worker as unknown as Worker)
  const hide = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }))
  hide(true)
  expect(worker.terminate).not.toHaveBeenCalled()
  hide(false)
  expect(worker.terminate).toHaveBeenCalled()
})
