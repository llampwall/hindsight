// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { expect, it } from 'vitest'

import { JsSampler, stacksIn, type ProfilerCtor, type ProfilerTrace } from './jsSampler3d'

/** A trace: frame 0 the render loop, 1 a bounding-sphere walk under it, 2 a draw under the loop. */
function trace(times: { at: number; stack?: number }[]): ProfilerTrace {
  return {
    resources: ['http://127.0.0.1:8177/assets/index-abc.js'],
    frames: [
      { name: 'r', resourceId: 0, line: 4050, column: 260191 },
      { name: 'computeBoundingSphere', resourceId: 0, line: 4050, column: 59871 },
      { name: 'renderBufferDirect', resourceId: 0, line: 4050, column: 3000 },
    ],
    stacks: [{ frameId: 0 }, { frameId: 1, parentId: 0 }, { frameId: 2, parentId: 0 }],
    samples: times.map((t) => ({ timestamp: t.at, stackId: t.stack })),
  }
}

it('names the heaviest stacks inside the window, leaf first, idle and outside samples left out', () => {
  const t = trace([
    { at: 90, stack: 2 }, // before the window
    { at: 100, stack: 1 }, { at: 110, stack: 1 }, { at: 120, stack: 1 },
    { at: 130, stack: 2 }, { at: 140 }, // idle
    { at: 300, stack: 1 }, // after
  ])
  const rows = stacksIn([t], 100, 200)
  expect(rows.map((r) => r.samples)).toEqual([3, 1])
  expect(rows[0].ms).toBe(30)
  expect(rows[0].stack).toEqual(['computeBoundingSphere index-abc.js:4050:59871', 'r index-abc.js:4050:260191'])
})

it('times a stack by when its samples were taken, not by the interval asked for, and counts overlapping traces once', () => {
  // One call sampled every 26 ms, one 200 ms hole in it, and a second profiler that saw the same time.
  const slow = trace([{ at: 0, stack: 1 }, { at: 26, stack: 1 }, { at: 52, stack: 1 }, { at: 252, stack: 2 }, { at: 260 }])
  const also = trace([{ at: 30, stack: 1 }, { at: 56, stack: 1 }])
  const rows = stacksIn([slow, also], 0, 300)
  expect(rows.map((r) => [r.ms, r.samples, r.gapMs])).toEqual([[252, 5, 196], [8, 1, 8]])
})

it('rotates profilers and answers from the current trace and the one before', async () => {
  const traces = [trace([{ at: 50, stack: 2 }]), trace([{ at: 150, stack: 1 }])]
  let made = 0
  const Ctor = class { private readonly n = made++; stop() { return Promise.resolve(traces[this.n] ?? trace([])) } } as unknown as ProfilerCtor
  const s = JsSampler.create(Ctor)!
  expect(s).not.toBeNull()
  const first = await s.stacks(0, 100)
  expect(first.map((r) => r.stack[0])).toEqual(['renderBufferDirect index-abc.js:4050:3000'])
  const second = await s.stacks(0, 200)
  expect(second.map((r) => r.stack[0]).sort()).toEqual(['computeBoundingSphere index-abc.js:4050:59871', 'renderBufferDirect index-abc.js:4050:3000'])
  s.dispose()
})

it('is none where the page may not profile (no API, or the policy refuses)', () => {
  expect(JsSampler.create(undefined)).toBeNull()
  const Refused = class { constructor() { throw new Error('Document policy violation: js-profiling') } } as unknown as ProfilerCtor
  expect(JsSampler.create(Refused)).toBeNull()
})
