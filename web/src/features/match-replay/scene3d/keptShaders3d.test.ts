// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { DELETE_LOOK_MS, heldDeletes, installKeptShaders, LINK_LOOK_MS, LINK_QUERIES_HELD } from './keptShaders3d'

/** A program: how long its compile takes once the graphics process has come to its link (0: from the store). */
type Fake = { name?: string; takes: number; doneAt?: number }

/**
 * A context and its graphics process as Chromium runs them. The page holds at most 128 completion
 * queries and drops the oldest for a new one. The graphics process, at every switch to the context,
 * works its own list of them off from the front, puts an unfinished one last and stops there; a
 * compile it finds finished that way is lost. Then it runs the commands: a question about a program
 * without a query, which writes a finished one to the store, is one of them, and a delete, which
 * waits for the compile (`stood`: for how long the graphics process stood still).
 */
function fakeContext(parallel = true) {
  const held: Fake[] = [], answered = new Set<Fake>(), listeners: (() => void)[] = []
  const deleted = new Set<Fake>()
  const seen = { askedAfterDelete: 0, made: 0, trips: 0, busy: false, kept: [] as string[], lost: [] as string[], deleted: [] as string[], stood: 0 }
  let list: Fake[] = [], commands: (() => void)[] = [], sent = false
  const finished = (p: Fake): boolean => p.doneAt !== undefined && p.doneAt <= Date.now()
  const found = (p: Fake, into: string[]): void => {
    if (p.name && p.takes && !seen.kept.includes(p.name) && !seen.lost.includes(p.name)) into.push(p.name)
  }
  const visit = (): void => {
    if (seen.busy) return
    while (list.length) {
      const p = list.shift()!
      if (!finished(p)) { list.push(p); break }
      answered.add(p)
      found(p, seen.lost)
    }
    for (const run of commands.splice(0)) run()
  }
  const send = (): void => {
    if (!sent) setTimeout(() => { sent = false; visit() }, 1)
    sent = true
  }
  const drop = (p: Fake): void => { commands.push(() => { list = list.filter((q) => q !== p) }) }
  const gl = {
    canvas: { addEventListener: (_: string, f: () => void) => { listeners.push(f) } },
    getExtension: () => (parallel ? {} : null),
    createProgram: (): Fake => { seen.made++; return { takes: 0 } },
    getProgramParameter(p: Fake) {
      if (deleted.has(p)) { seen.askedAfterDelete++; return null }
      if (held.includes(p)) { send(); return answered.has(p) }
      seen.trips++
      visit()
      if (finished(p)) found(p, seen.kept)
      return finished(p)
    },
    linkProgram(p: Fake) {
      const at = held.indexOf(p)
      if (at >= 0) { held.splice(at, 1); drop(p) }
      answered.delete(p)
      commands.push(() => { p.doneAt = Date.now() + p.takes; list.push(p) })
      held.push(p)
      if (held.length > 128) drop(held.shift()!)
    },
    deleteProgram(p: Fake | null) {
      if (!p) return
      deleted.add(p)
      commands.push(() => {
        if (!finished(p)) seen.stood += p.doneAt! - Date.now()
        seen.deleted.push(p.name ?? '')
      })
      send()
    },
  }
  return { gl: gl as unknown as WebGL2RenderingContext, seen, lose: () => { listeners.forEach((f) => f()) } }
}

const COMPLETION_STATUS_KHR = 0x91b1
const program = (name: string, takes = 0) => ({ name, takes }) as unknown as WebGLProgram
const batch = (n: number, takes: number) => Array.from({ length: n }, (_, i) => program(`p${i}`, takes))
const names = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`)

/** wait asks for the programs every 10 ms until all are done, the way `compileReady` does. */
function wait(gl: WebGL2RenderingContext, programs: WebGLProgram[], ms = 5000): void {
  let left = programs
  for (let t = 0; t < ms && left.length; t += 10) {
    vi.advanceTimersByTime(10)
    left = left.filter((p) => gl.getProgramParameter(p, COMPLETION_STATUS_KHR) === false)
  }
  expect(left).toEqual([])
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('has the store get every program of a batch that takes longer than two looks', () => {
  const { gl, seen } = fakeContext()
  installKeptShaders(gl, Date.now)
  const programs = batch(14, 60)
  for (const p of programs) gl.linkProgram(p)
  wait(gl, programs)
  expect(seen.kept.sort()).toEqual(names(14).sort())
  expect(seen.lost).toEqual([])
  expect(seen.made).toBe(LINK_QUERIES_HELD) // the empty programs are made once
  gl.linkProgram(program('the next', 60))
  vi.advanceTimersByTime(5 * LINK_LOOK_MS)
  expect(seen.made).toBe(LINK_QUERIES_HELD)
  expect(vi.getTimerCount()).toBe(0)
})

it('loses them without it (the browser as it is)', () => {
  const { gl, seen } = fakeContext()
  const programs = batch(14, 60)
  for (const p of programs) gl.linkProgram(p)
  wait(gl, programs)
  expect(seen.kept).toEqual([])
})

it('leaves the programs from the store alone, however far behind the graphics process is', () => {
  const { gl, seen } = fakeContext()
  installKeptShaders(gl, Date.now)
  seen.busy = true
  const programs = batch(40, 0)
  for (const p of programs) gl.linkProgram(p)
  vi.advanceTimersByTime(20 * LINK_LOOK_MS)
  seen.busy = false
  wait(gl, programs)
  expect(seen.trips).toBe(0)
  expect(seen.made).toBe(1) // the one ahead of them
  vi.advanceTimersByTime(3 * LINK_LOOK_MS)
  expect(vi.getTimerCount()).toBe(0)
})

it('finds a compile among programs from the store', () => {
  const { gl, seen } = fakeContext()
  installKeptShaders(gl, Date.now)
  const programs = [...batch(5, 0), program('compiling', 200), ...batch(5, 0)]
  for (const p of programs) gl.linkProgram(p)
  wait(gl, programs)
  expect(seen.kept).toEqual(['compiling'])
})

it('looks on its way through a compile that holds the thread', () => {
  const { gl, seen } = fakeContext()
  let t = 0
  installKeptShaders(gl, () => t)
  // A look every 20 ms here: sent, the one ahead answered, the first one seen, and still the same.
  for (; t <= 80; t += 10) {
    gl.linkProgram(program(`p${t}`, 500))
    vi.advanceTimersByTime(2) // the graphics process, not the page's own timer
  }
  expect(seen.made).toBe(LINK_QUERIES_HELD)
})

it('takes more links than there are queries, and asks for none before the graphics process has come to them', () => {
  const { gl, seen } = fakeContext()
  installKeptShaders(gl, Date.now)
  seen.busy = true
  const programs = batch(LINK_QUERIES_HELD - 1, 60)
  for (const p of programs) gl.linkProgram(p)
  expect(seen.made).toBe(LINK_QUERIES_HELD)
  for (const p of programs) expect(gl.getProgramParameter(p, COMPLETION_STATUS_KHR)).toBe(false)
  expect(seen.trips).toBe(0)
  seen.busy = false
  wait(gl, programs)
  expect(seen.kept.length).toBe(LINK_QUERIES_HELD - 1)
})

it('holds the delete of a program back until its compile is done', () => {
  const { gl, seen } = fakeContext()
  installKeptShaders(gl, Date.now)
  const before = heldDeletes.held, programs = batch(4, 90_000)
  for (const p of programs) gl.linkProgram(p)
  gl.deleteProgram(programs[1])
  gl.deleteProgram(programs[2])
  expect(heldDeletes).toMatchObject({ held: before + 2, waiting: 2 })
  vi.advanceTimersByTime(80_000)
  expect(seen.deleted).toEqual([])
  vi.advanceTimersByTime(10_000 + 2 * DELETE_LOOK_MS)
  expect(seen.deleted).toEqual(['p1', 'p2'])
  expect(seen.stood).toBe(0)
  expect(heldDeletes.waiting).toBe(0)
  expect(heldDeletes.longest).toBeGreaterThanOrEqual(90_000)
  vi.advanceTimersByTime(4 * LINK_LOOK_MS)
  expect(vi.getTimerCount()).toBe(0)
})

it('stands still for as long as the compile takes without it (the browser as it is)', () => {
  const { gl, seen } = fakeContext(), slow = program('slow', 90_000)
  gl.linkProgram(slow)
  gl.deleteProgram(slow)
  vi.advanceTimersByTime(10)
  expect(seen.stood).toBeGreaterThan(89_000)
})

it('deletes a program seen done at once, without a question', () => {
  const { gl, seen } = fakeContext()
  installKeptShaders(gl, Date.now)
  const programs = batch(3, 60)
  for (const p of programs) gl.linkProgram(p)
  wait(gl, programs)
  const trips = seen.trips
  for (const p of programs) gl.deleteProgram(p)
  gl.deleteProgram(null)
  vi.advanceTimersByTime(2)
  expect(seen.deleted).toEqual(names(3))
  expect(seen.trips).toBe(trips)
  expect(seen.stood).toBe(0)
})

it('never polls a finished program deleted before the first scheduled look', () => {
  const { gl, seen } = fakeContext()
  installKeptShaders(gl, Date.now)
  const [done, next] = batch(2, 0)
  gl.linkProgram(done)
  gl.linkProgram(next)
  // Two visits send the links and then answer them, before the timer looks at the batch.
  for (let i = 0; i < 2; i++) {
    gl.getProgramParameter(next, COMPLETION_STATUS_KHR)
    vi.advanceTimersByTime(1)
  }
  gl.deleteProgram(done)
  vi.advanceTimersByTime(2 * LINK_LOOK_MS)
  expect(seen.deleted).toEqual(['p0'])
  expect(seen.askedAfterDelete).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('holds a repeated delete only once, even after completion but before the sweep', () => {
  const { gl, seen } = fakeContext()
  installKeptShaders(gl, Date.now)
  const p = program('slow', 60)
  gl.linkProgram(p)
  gl.deleteProgram(p)
  gl.deleteProgram(p)
  wait(gl, [p], 200)
  gl.deleteProgram(p)
  vi.advanceTimersByTime(DELETE_LOOK_MS)
  expect(seen.deleted).toEqual(['slow'])
  expect(seen.askedAfterDelete).toBe(0)
  expect(seen.stood).toBe(0)
  expect(heldDeletes.waiting).toBe(0)
})

it('drops the held deletes with a lost context', () => {
  const { gl, seen, lose } = fakeContext()
  installKeptShaders(gl, Date.now)
  const slow = program('slow', 500)
  gl.linkProgram(slow)
  gl.deleteProgram(slow)
  lose()
  vi.advanceTimersByTime(1000)
  expect(seen.deleted).toEqual([])
  expect(heldDeletes.waiting).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('does nothing without the extension, and starts over after a lost context', () => {
  const plain = fakeContext(false), before = plain.gl.linkProgram
  installKeptShaders(plain.gl)
  expect(plain.gl.linkProgram).toBe(before)

  const { gl, seen, lose } = fakeContext()
  installKeptShaders(gl, Date.now)
  gl.linkProgram(program('a', 500))
  vi.advanceTimersByTime(4 * LINK_LOOK_MS)
  expect(seen.made).toBe(LINK_QUERIES_HELD)
  gl.linkProgram(program('b', 500))
  lose()
  gl.linkProgram(program('c', 500))
  vi.advanceTimersByTime(4 * LINK_LOOK_MS)
  expect(seen.made).toBe(2 * LINK_QUERIES_HELD)
  vi.advanceTimersByTime(4 * LINK_LOOK_MS)
  expect(vi.getTimerCount()).toBe(0)
})
