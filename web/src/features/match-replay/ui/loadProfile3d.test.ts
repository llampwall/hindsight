// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { LoadProgress3d } from '../model/loading3d_logic'
import type { LateLink } from '../scene3d/lateLinks3d'
import { SessionCache3d } from '../scene3d/sessionCache3d'
import { AFTER_READY_MS, cacheOf, lateSince, LoadProfile3d, resetLoadProfilesForTests, stepsSince } from './loadProfile3d'

beforeEach(() => resetLoadProfilesForTests())
afterEach(() => vi.useRealTimers())

const entry = (name: string, startTime: number, duration: number) => ({ name, startTime, duration, entryType: 'measure' }) as PerformanceEntry

it('stepsSince sums the it3d measures since the load began, by name, the largest first', () => {
  const steps = stepsSince([
    entry('it3d:meshopt', 5, 2), entry('it3d:meshopt', 9, 3), entry('it3d:warmup', 20, 40),
    entry('it3d:old', 1, 99), entry('other', 30, 50),
  ], 4)
  expect(Object.keys(steps)).toEqual(['warmup', 'meshopt'])
  expect(steps.meshopt).toEqual({ n: 2, totalMs: 5, maxMs: 3, firstAt: 1 })
})

it('lateSince splits the links since the load began into loading and shown', () => {
  const link = (at: number, ms: number, shown: boolean) => ({ at, ms, shown, stage: shown ? 'ready' : 'scene', matchId: 'm', material: 'm', path: 'p', target: 't', otherPrograms: 0, keyDiff: '' }) as LateLink
  const late = lateSince([link(1, 900, false), link(10, 20, false), link(12, 300, true)], 5)
  expect(late).toMatchObject({ loading: 1, loadingMs: 20, shown: 1, shownMs: 300 })
  expect(late.largest.map((l) => l.ms)).toEqual([300, 20])
})

it('opens with the load, reports ready AFTER_READY_MS later, once, with the session counts', () => {
  vi.useFakeTimers()
  const posts: { path: string; body: Record<string, unknown>; keepalive: boolean }[] = []
  const post = (path: string, body: unknown, keepalive: boolean) => { posts.push({ path, body: body as Record<string, unknown>, keepalive }) }
  const progress = new LoadProgress3d()
  const first = new LoadProfile3d('/api/matches/a/mesh.glb?quality=high', post)
  expect(posts[0]).toMatchObject({ path: '/api/load-reports/start', body: { id: first.id } })
  first.ready(progress, () => null)
  expect(posts).toHaveLength(1)
  vi.advanceTimersByTime(AFTER_READY_MS)
  expect(posts[1]).toMatchObject({ path: '/api/load-reports', keepalive: false, body: { id: first.id, outcome: 'ready', sessionLoad: 1, mapSeenInSession: false } })
  first.finish('left', progress)
  expect(posts).toHaveLength(2)
  // The same map again: the session's second load, its map seen; left before ready.
  const again = new LoadProfile3d('/api/matches/a/mesh.glb?quality=low', post)
  again.noteVariantBuilding()
  again.finish('left', progress)
  expect(posts[3]).toMatchObject({ keepalive: true, body: { outcome: 'left', sessionLoad: 2, mapSeenInSession: true, variantBuilt: true } })
})

it('cacheOf lists what the session cache keeps, with its pins, against the cap', () => {
  const cache = new SessionCache3d()
  cache.set('map:/m.glb', { value: 1, bytes: 5 * 2 ** 20, dispose: () => {} })
  cache.acquire('map:/m.glb')
  expect(cacheOf(cache)).toEqual({ capMB: 3072, totalMB: 5, entries: [{ key: 'map:/m.glb', mb: 5, pins: 1 }] })
})

it('stamps the settings the load was ready at, with the canvas size it settled at', () => {
  vi.useFakeTimers()
  localStorage.setItem('replay-3d-resolution', '1080p')
  localStorage.setItem('replay-3d-fov', '104')
  const posts: Record<string, unknown>[] = []
  const canvas = { width: 2382, height: 1339 } // uncapped until the first settled frame
  const renderer = { domElement: canvas } as unknown as import('three').WebGLRenderer
  const profile = new LoadProfile3d('/api/matches/v/mesh.glb', (_path, body) => { posts.push(body as Record<string, unknown>) })
  profile.ready(new LoadProgress3d(), () => renderer)
  Object.assign(canvas, { width: 1920, height: 1080 })
  localStorage.setItem('replay-3d-resolution', 'native')
  vi.advanceTimersByTime(AFTER_READY_MS)
  localStorage.clear()
  expect(posts[1].view).toEqual({ resolution: '1080p', fov: 104, appDefaults: false, width: 1920, height: 1080 })
})

it('a ready load whose page goes away inside AFTER_READY_MS reports ready with keepalive', () => {
  // pkg62 2026-12-04: a Solitude load ready at 04:21:02 wrote no report; the app was closed for
  // the next build before the 15 s timer, and the full-size post without keepalive was dropped.
  vi.useFakeTimers()
  const posts: { path: string; body: Record<string, unknown>; keepalive: boolean }[] = []
  const post = (path: string, body: unknown, keepalive: boolean) => { posts.push({ path, body: body as Record<string, unknown>, keepalive }) }
  const progress = new LoadProgress3d()
  const profile = new LoadProfile3d('/api/matches/s/mesh.glb', post)
  profile.ready(progress, () => null)
  vi.advanceTimersByTime(AFTER_READY_MS / 3)
  profile.finish('left', progress)
  expect(posts[1]).toMatchObject({ path: '/api/load-reports', keepalive: true, body: { id: profile.id, outcome: 'ready' } })
  vi.advanceTimersByTime(AFTER_READY_MS)
  expect(posts).toHaveLength(2)
})
