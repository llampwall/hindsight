// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'

import { SessionCache3d } from './sessionCache3d'

function silence() {
  return vi.spyOn(console, 'info').mockImplementation(() => undefined)
}

describe('SessionCache3d', () => {
  it('evictUnpinned disposes released entries of the given kinds under the cap, keeping pinned, kept and other kinds', () => {
    silence()
    const cache = new SessionCache3d(10_000)
    const d = { a: vi.fn(), b: vi.fn(), c: vi.fn(), lib: vi.fn(), lay: vi.fn() }
    cache.set('map:a', { value: 1, bytes: 100, dispose: d.a })
    cache.set('map:b', { value: 2, bytes: 100, dispose: d.b })
    cache.set('map:c', { value: 3, bytes: 100, dispose: d.c })
    cache.set('armor-lib:x', { value: 4, bytes: 100, dispose: d.lib })
    cache.set('layer:v', { value: 5, bytes: 100, dispose: d.lay })
    cache.acquire('map:b')
    expect(cache.evictUnpinned(['map:', 'layer:'], new Set(['map:c']))).toEqual(['map:a', 'layer:v'])
    expect(d.a).toHaveBeenCalledOnce()
    expect(d.lay).toHaveBeenCalledOnce()
    expect(d.b).not.toHaveBeenCalled()
    expect(d.c).not.toHaveBeenCalled()
    expect(d.lib).not.toHaveBeenCalled()
    expect(cache.totalBytes).toBe(300)
  })

  it('misses on an empty key and hits the same value after set', () => {
    silence()
    const cache = new SessionCache3d(1000)
    expect(cache.get('a')).toBeUndefined()
    const value = { name: 'map-a' }
    const dispose = vi.fn()
    cache.set('a', { value, bytes: 100, dispose })
    expect(cache.get('a')).toBe(value)
    expect(dispose).not.toHaveBeenCalled()
  })

  it('evicts the least recently used unpinned entry first once the cap is exceeded', () => {
    silence()
    const cache = new SessionCache3d(250)
    const disposeA = vi.fn()
    const disposeB = vi.fn()
    const disposeC = vi.fn()
    cache.set('a', { value: 'A', bytes: 100, dispose: disposeA })
    cache.set('b', { value: 'B', bytes: 100, dispose: disposeB })
    // Touch 'a' so it is more recently used than 'b': the next entry over the cap evicts 'b', not 'a'.
    cache.get('a')
    cache.set('c', { value: 'C', bytes: 100, dispose: disposeC })
    expect(disposeB).toHaveBeenCalledTimes(1)
    expect(disposeA).not.toHaveBeenCalled()
    expect(disposeC).not.toHaveBeenCalled()
    expect(cache.has('a')).toBe(true)
    expect(cache.has('b')).toBe(false)
    expect(cache.has('c')).toBe(true)
  })

  it('never evicts a pinned (acquired) entry even over the cap, and evicts it once released and still over cap', () => {
    silence()
    const cache = new SessionCache3d(250)
    const disposeA = vi.fn()
    const disposeB = vi.fn()
    const disposeC = vi.fn()
    const disposeD = vi.fn()
    cache.set('a', { value: 'A', bytes: 100, dispose: disposeA })
    cache.acquire('a') // a live scene still points at it
    cache.set('b', { value: 'B', bytes: 100, dispose: disposeB })
    cache.set('c', { value: 'C', bytes: 100, dispose: disposeC }) // total 300 > 250: evicts the oldest UNPINNED entry
    expect(disposeA).not.toHaveBeenCalled() // pinned: skipped even though it is the oldest
    expect(disposeB).toHaveBeenCalledTimes(1) // the oldest unpinned entry instead
    expect(cache.has('a')).toBe(true)
    expect(cache.has('c')).toBe(true)
    cache.release('a') // unpinned again, but total (200) is not over the cap yet: not evicted by this alone
    expect(disposeA).not.toHaveBeenCalled()
    cache.set('d', { value: 'D', bytes: 100, dispose: disposeD }) // total 300 > 250 again: now 'a' is evictable
    expect(disposeA).toHaveBeenCalledTimes(1)
    expect(cache.has('a')).toBe(false)
  })

  it('does not dispose a shared resource while any user still holds it (balanced acquire/release)', () => {
    silence()
    const cache = new SessionCache3d(250)
    const dispose = vi.fn()
    cache.set('shared', { value: 'S', bytes: 100, dispose })
    cache.acquire('shared')
    cache.acquire('shared') // two live users
    cache.set('x', { value: 'X', bytes: 100, dispose: vi.fn() })
    cache.set('y', { value: 'Y', bytes: 100, dispose: vi.fn() }) // total 300 > 250: 'shared' pinned, 'x' evicted instead
    cache.release('shared') // one user leaves: still pinned (refCount 1)
    expect(dispose).not.toHaveBeenCalled()
    cache.release('shared') // the second user leaves: now unpinned, but total (200) is under the cap
    expect(dispose).not.toHaveBeenCalled()
    cache.set('z', { value: 'Z', bytes: 100, dispose: vi.fn() }) // total 300 > 250: 'shared' is now evictable
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('re-set on an existing key updates its size and reorders it as most recently used', () => {
    silence()
    const cache = new SessionCache3d(1000)
    cache.set('a', { value: 'A', bytes: 100, dispose: vi.fn() })
    cache.set('b', { value: 'B', bytes: 100, dispose: vi.fn() })
    const disposeNewA = vi.fn()
    cache.set('a', { value: 'A2', bytes: 50, dispose: disposeNewA })
    expect(cache.totalBytes).toBe(150) // 50 (a) + 100 (b)
    expect(cache.get('a')).toBe('A2')
  })

  it('clear disposes every entry, pinned or not', () => {
    silence()
    const cache = new SessionCache3d(1000)
    const disposeA = vi.fn()
    cache.set('a', { value: 'A', bytes: 10, dispose: disposeA })
    cache.acquire('a')
    cache.clear()
    expect(disposeA).toHaveBeenCalledTimes(1)
    expect(cache.size).toBe(0)
    expect(cache.totalBytes).toBe(0)
  })

  it('an entry bigger than the whole cap is kept alone instead of evicting itself too', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    silence()
    const cache = new SessionCache3d(250)
    const disposeA = vi.fn()
    const disposeB = vi.fn()
    const disposeHuge = vi.fn()
    cache.set('a', { value: 'A', bytes: 100, dispose: disposeA })
    cache.set('b', { value: 'B', bytes: 100, dispose: disposeB })
    cache.set('huge', { value: 'HUGE', bytes: 10_000, dispose: disposeHuge }) // alone over the cap
    // Every other entry is evicted to make room, but the huge one survives: it never evicts
    // itself right after being stored (the bug this guards against).
    expect(disposeA).toHaveBeenCalledTimes(1)
    expect(disposeB).toHaveBeenCalledTimes(1)
    expect(disposeHuge).not.toHaveBeenCalled()
    expect(cache.has('huge')).toBe(true)
    expect(cache.get('huge')).toBe('HUGE')
    expect(cache.totalBytes).toBe(10_000)
    expect(cache.size).toBe(1)
    expect(warn).toHaveBeenCalled() // logged distinctly, not silently cleared
  })

  it('a dispose that throws during eviction is logged and does not stop the cache from working', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    silence()
    const cache = new SessionCache3d(100)
    cache.set('a', { value: 'A', bytes: 100, dispose: () => { throw new Error('boom') } })
    cache.set('b', { value: 'B', bytes: 100, dispose: vi.fn() })
    expect(warn).toHaveBeenCalled()
    expect(cache.get('b')).toBe('B')
  })
})

it('keeps a newly inserted library alive when pinned assets already exceed the cap', () => {
  silence()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const cache = new SessionCache3d(100)
  const map = {}
  cache.set('map', { value: map, bytes: 90, dispose: vi.fn() })
  cache.acquire('map')
  cache.set('map', { value: map, bytes: 120, dispose: vi.fn() })
  const dispose = vi.fn()
  cache.set('weapon-coatings', { value: 'library', bytes: 0, dispose })
  cache.acquire('weapon-coatings')
  expect(cache.get('weapon-coatings')).toBe('library')
  expect(dispose).not.toHaveBeenCalled()
})

it('keeps pinned assets when a new asset exceeds the cap', () => {
  silence()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const cache = new SessionCache3d(100)
  const dispose = vi.fn()
  cache.set('map', { value: 'map', bytes: 80, dispose })
  cache.acquire('map')
  cache.set('layer', { value: 'layer', bytes: 120, dispose: vi.fn() })
  expect(cache.get('map')).toBe('map')
  expect(dispose).not.toHaveBeenCalled()
})

it('setCap lowers the cap and evicts the oldest unpinned entries at once, never a pinned one', () => {
  silence()
  const cache = new SessionCache3d(1000)
  const disposeOld = vi.fn()
  const disposePinned = vi.fn()
  const disposeRecent = vi.fn()
  cache.set('old', { value: 'old', bytes: 300, dispose: disposeOld })
  cache.set('pinned', { value: 'pinned', bytes: 300, dispose: disposePinned })
  cache.acquire('pinned')
  cache.set('recent', { value: 'recent', bytes: 300, dispose: disposeRecent })
  cache.setCap(650)
  expect(cache.cap).toBe(650)
  expect(disposeOld).toHaveBeenCalledTimes(1)
  expect(disposePinned).not.toHaveBeenCalled()
  expect(disposeRecent).not.toHaveBeenCalled()
  expect(cache.totalBytes).toBe(600)
})

it('a second set of the same key keeps one entry and frees the copy it replaces, once', () => {
  silence()
  const cache = new SessionCache3d(1000)
  const disposeFirst = vi.fn()
  cache.set('map:a', { value: { copy: 1 }, bytes: 400, dispose: disposeFirst })
  cache.set('map:a', { value: { copy: 2 }, bytes: 400, dispose: vi.fn() })
  expect(cache.size).toBe(1)
  expect(cache.totalBytes).toBe(400)
  expect(disposeFirst).toHaveBeenCalledTimes(1)
})
