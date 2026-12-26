// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { installKeptShaders, LINK_LOOK_MS, LINK_QUERIES_HELD } from './keptShaders3d'

type Fake = { name?: string; linked: boolean }

/** A context that holds completion queries the way Chromium does: at most 128, the oldest dropped for a new one. */
function fakeContext(parallel = true) {
  let made = 0
  const queries: Fake[] = [], listeners: (() => void)[] = [], graphics = { behind: false }
  const gl = {
    canvas: { addEventListener: (_: string, f: () => void) => { listeners.push(f) } },
    getExtension: () => (parallel ? {} : null),
    createProgram: () => { made++; return { linked: true } },
    getProgramParameter: (p: Fake) => !graphics.behind && p.linked,
    linkProgram(program: Fake) {
      const at = queries.indexOf(program)
      if (at >= 0) queries.splice(at, 1)
      queries.push(program)
      if (queries.length > 128) queries.shift()
    },
  }
  return {
    gl: gl as unknown as WebGL2RenderingContext,
    graphics,
    queried: () => queries.map((q) => q.name).filter(Boolean),
    made: () => made,
    lose: () => { listeners.forEach((f) => f()) },
  }
}

const program = (name: string, linked = false) => ({ name, linked }) as unknown as WebGLProgram
const looks = (n: number) => { vi.advanceTimersByTime(n * LINK_LOOK_MS) }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('takes the completion query from a program that proves to be compiling', () => {
  const { gl, queried, made } = fakeContext()
  installKeptShaders(gl)
  gl.linkProgram(program('stored', true))
  gl.linkProgram(program('compiling'))
  looks(2)
  expect(queried()).toEqual(['stored', 'compiling'])
  looks(1)
  expect(queried()).toEqual([])
  gl.linkProgram(program('the next'))
  looks(3)
  expect(queried()).toEqual([])
  expect(made()).toBe(LINK_QUERIES_HELD) // the empty programs are made once
})

it('leaves the programs that came from the store alone, however far behind the graphics process is', () => {
  const { gl, graphics, queried, made } = fakeContext()
  installKeptShaders(gl)
  graphics.behind = true
  gl.linkProgram(program('a', true))
  gl.linkProgram(program('b', true))
  looks(20)
  graphics.behind = false
  looks(20)
  expect(queried()).toEqual(['a', 'b'])
  expect(made()).toBe(1) // the mark alone
  expect(vi.getTimerCount()).toBe(0)
})

it('looks on its way through a compile that holds the thread', () => {
  const { gl, queried } = fakeContext()
  let t = 0
  installKeptShaders(gl, () => t)
  for (t = 0; t <= 60; t += 10) gl.linkProgram(program(`p${t}`))
  // Marked at 20 ms, reached at 40, pushed out at 60 with everything linked until then.
  expect(queried()).toEqual([])
})

it('does nothing without the extension, and starts over after a lost context', () => {
  const plain = fakeContext(false), before = plain.gl.linkProgram
  installKeptShaders(plain.gl)
  expect(plain.gl.linkProgram).toBe(before)

  const { gl, made, lose } = fakeContext()
  installKeptShaders(gl)
  gl.linkProgram(program('a'))
  looks(3)
  expect(made()).toBe(LINK_QUERIES_HELD)
  lose()
  expect(vi.getTimerCount()).toBe(0)
  gl.linkProgram(program('b'))
  looks(3)
  expect(made()).toBe(2 * LINK_QUERIES_HELD)
})
