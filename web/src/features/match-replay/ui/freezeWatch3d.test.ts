// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, expect, it, vi } from 'vitest'

import { noteGpuRead } from '../scene3d/gpuReads3d'
import { FLUSH_MS, FreezeWatch3d, MERGE_MS } from './freezeWatch3d'

afterEach(() => {
  vi.useRealTimers()
  delete (window as { __it3dLateLinks?: unknown }).__it3dLateLinks
})

type Posted = { path: string; body: Record<string, unknown>; keepalive: boolean }

function watch() {
  const posts: Posted[] = []
  const w = new FreezeWatch3d({ post: (path, body, keepalive) => { posts.push({ path, body: body as Record<string, unknown>, keepalive }) }, origin: 1_000_000, observe: false })
  return { w, posts }
}

it('holds the server watch, records a long frame with its film time and causes, posts it later', () => {
  vi.useFakeTimers()
  ;(window as { __it3dLateLinks?: unknown }).__it3dLateLinks = {
    list: [{ at: 1100, ms: 2400, shown: true, stage: 'ready', matchId: 'm', material: 'mat_1', path: 'p', target: 't', otherPrograms: 0, keyDiff: '' }],
    objects: [{ at: 1050, stage: 'ready', matchId: 'm', path: 'fx/plasma', pool: true }],
  }
  const { w, posts } = watch()
  expect(posts[0]).toMatchObject({ path: '/api/freezes/watch', body: { id: w.id } })
  // 60 fps, then a 3 s frame at film frame 100 (16.67 ms each), then 60 fps again.
  let t = 1000
  for (let i = 0; i < 5; i++) { w.frame(t, 100, 1000 / 60); t += 16 }
  t += 3000
  w.frame(t, 280, 1000 / 60)
  for (let i = 0; i < 80; i++) { t += 16; w.frame(t, 281 + i, 1000 / 60) }
  expect(posts.filter((p) => p.path === '/api/freezes')).toHaveLength(0)
  vi.advanceTimersByTime(FLUSH_MS)
  const sent = posts.filter((p) => p.path === '/api/freezes')
  expect(sent).toHaveLength(1)
  const [freeze] = (sent[0].body as { freezes: Record<string, unknown>[] }).freezes
  expect(freeze).toMatchObject({ id: `${w.id}-1`, epochMs: 1_001_064, frames: 1, filmMs: 1667, seek: false })
  expect(freeze.ms).toBeCloseTo(3016, 0)
  expect(freeze.causes).toEqual(['1 late link 2400 ms', 'late pool fx/plasma'])
  // The settings it ran on; no renderer here, so no canvas size.
  expect(freeze.view).toEqual({ resolution: 'native', fov: 108, appDefaults: false, width: null, height: null })
  w.dispose()
  expect(posts.at(-1)).toMatchObject({ path: '/api/freezes/watch', body: { id: w.id, end: true }, keepalive: true })
})

const freezesOf = (posts: Posted[]) => posts.filter((p) => p.path === '/api/freezes').flatMap((p) => (p.body as { freezes: Record<string, unknown>[] }).freezes)

it('merges long frames that come close together, calls a backward jump a seek, keeps separate freezes apart', () => {
  vi.useFakeTimers()
  const { w, posts } = watch()
  let t = 0
  w.frame(t, 500, 20)
  t += 400; w.frame(t, 520, 20)
  t += 16; w.frame(t, 521, 20)
  t += 300; w.frame(t, 10, 20) // jumped back: sought; 16 ms after the first long frame, the same freeze
  for (let i = 0; i < 70; i++) { t += 16; w.frame(t, 11 + i, 20) } // smooth for longer than MERGE_MS
  t += 500; w.frame(t, 200, 20) // a second freeze
  t += 16; w.frame(t, 201, 20)
  w.dispose() // sends what is pending
  const freezes = freezesOf(posts)
  expect(MERGE_MS).toBeLessThan(70 * 16)
  expect(freezes).toHaveLength(2)
  expect(freezes[0]).toMatchObject({ frames: 2, seek: true, filmFrames: [500, 10] })
  expect(freezes[0].causes).toContain('seek')
  expect(freezes[1]).toMatchObject({ frames: 1, seek: false })
  expect(posts.filter((p) => p.path === '/api/freezes').every((p) => p.keepalive)).toBe(true)
})

it('a freeze where theater.mjs marked a heap walk names the walk', () => {
  vi.useFakeTimers()
  ;(window as { __it3dInspected?: number[] }).__it3dInspected = [1050]
  const { w, posts } = watch()
  let t = 1000
  for (let i = 0; i < 5; i++) { w.frame(t, 100 + i, 20); t += 16 }
  t += 3000
  w.frame(t, 110, 20)
  for (let i = 0; i < 80; i++) { t += 16; w.frame(t, 111 + i, 20) }
  w.dispose()
  delete (window as { __it3dInspected?: unknown }).__it3dInspected
  expect(freezesOf(posts)[0].causes).toContain('devtools heap walk (theater.mjs heap)')
})

it('a gap while the page was hidden is not a freeze', () => {
  const posts: Posted[] = []
  const w = new FreezeWatch3d({ post: (path, body, keepalive) => { posts.push({ path, body: body as Record<string, unknown>, keepalive }) }, origin: 0 })
  w.frame(0, 1, 20)
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  w.frame(5000, 2, 20)
  w.dispose()
  expect(freezesOf(posts)).toHaveLength(0)
})

it('a freeze names the first draws in its frames as a cause and keeps the second before on its own line, by time not main-thread ms', () => {
  vi.useFakeTimers()
  const draw = (at: number, material: string) => ({ at, ms: 0, stage: 'ready', matchId: 'm', filmS: 30, material, path: 'p', target: 'rt 192x108 [1: 1023/1015]', layout: '0:f32x3', mode: 'triangles', newIn: 'target' })
  ;(window as { __it3dFirstDraws?: unknown }).__it3dFirstDraws = {
    list: [draw(100, 'too early'), draw(1050, 'just before'), draw(2100, 'inside')],
    warmed: 10, late: 3, on: true, setOn: () => {}, reset: () => {},
  }
  const { w, posts } = watch()
  let t = 2000
  w.frame(t, 100, 20)
  t += 1800; w.frame(t, 190, 20)
  w.dispose()
  delete (window as { __it3dFirstDraws?: unknown }).__it3dFirstDraws
  const [freeze] = freezesOf(posts)
  expect((freeze.firstDraws as { material: string }[]).map((d) => d.material)).toEqual(['inside'])
  expect((freeze.firstDrawsBefore as { material: string }[]).map((d) => d.material)).toEqual(['just before'])
  expect(freeze.causes).toContain('1 first draw (inside into rt 192x108 [1: 1023/1015], new target)')
  expect((freeze.causes as string[]).some((c) => c.includes('just before'))).toBe(false)
})

it('a freeze names the GPU readback that held it and keeps its calls', () => {
  vi.useFakeTimers()
  const { w, posts } = watch()
  w.frame(50_000, 100, 20)
  noteGpuRead('cull pyramid', 'getBufferSubData', 50_010, 51_400)
  w.frame(51_445, 170, 20)
  w.dispose()
  const [freeze] = freezesOf(posts)
  expect(freeze.causes).toContain('GPU readback: cull pyramid getBufferSubData 1390 ms')
  expect(freeze.gpuReads).toEqual([{ at: 10, ms: 1390, owner: 'cull pyramid', call: 'getBufferSubData' }])
})

it('a freeze carries the JS stacks sampled inside it, and names the heaviest as a cause', async () => {
  vi.useFakeTimers()
  const posts: Posted[] = []
  const asked: [number, number][] = []
  const sampler = {
    stacks: (from: number, to: number) => { asked.push([from, to]); return Promise.resolve([{ ms: 1100, samples: 110, gapMs: 12, stack: ['computeBoundingSphere index.js:4050:59871', 'Ge index.js:4050:28943', 'render index.js:4050:27256', 'r index.js:4050:260191'] }]) },
    dispose: () => {},
  }
  const w = new FreezeWatch3d({ post: (path, body, keepalive) => { posts.push({ path, body: body as Record<string, unknown>, keepalive }) }, origin: 0, observe: false, sampler })
  let t = 1000
  w.frame(t, 100, 20)
  t += 1200; w.frame(t, 160, 20)
  for (let i = 0; i < 80; i++) { t += 16; w.frame(t, 161 + i, 20) }
  await vi.advanceTimersByTimeAsync(FLUSH_MS)
  const [freeze] = freezesOf(posts)
  expect(asked[0]).toEqual([950, 2250])
  expect((freeze.jsStacks as { ms: number }[])[0].ms).toBe(1100)
  expect(freeze.causes).toContain('js computeBoundingSphere index.js:4050:59871 < Ge index.js:4050:28943 < render index.js:4050:27256 1100 ms')
  w.dispose()
})
