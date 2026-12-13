// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { selfRows, totalRows } from './profileLib.mjs'

// A tiny hand-made profile: root -> a -> b, and root -> a -> a (recursion: node 4 is `a`'s
// second instance, a child of node 2). Samples sit on b (1 ms), on the recursive `a` (two
// samples of 2 ms each) and on `a` itself (0.5 ms). timeDeltas are microseconds.
const prof = {
  nodes: [
    { id: 1, callFrame: { functionName: '(root)', url: '' }, children: [2] },
    { id: 2, callFrame: { functionName: 'a', url: 'file:///app/x.js', lineNumber: 9 }, children: [3, 4] },
    { id: 3, callFrame: { functionName: 'b', url: 'file:///app/x.js', lineNumber: 19 }, children: [] },
    { id: 4, callFrame: { functionName: 'a', url: 'file:///app/x.js', lineNumber: 9 }, children: [] },
  ],
  samples: [3, 4, 4, 2],
  timeDeltas: [1000, 2000, 2000, 500],
}

const row = (rows, key) => rows.find(([k]) => k === key)?.[1]

test('selfRows sums self time per key, sorted descending', () => {
  const rows = selfRows(prof)
  // Both `a` nodes share the key `a x.js:10`: 0.5 (the outer sample) + 4 (the recursive ones).
  assert.equal(row(rows, 'a x.js:10'), 4.5)
  assert.equal(row(rows, 'b x.js:20'), 1)
  assert.equal(rows[0][0], 'a x.js:10')
  assert.equal(row(rows, '(root)'), 0)
})

test('totalRows counts each function on a sample stack once, recursion included once', () => {
  const rows = totalRows(prof)
  // `a`: 1 ms (sample on b, stack root/a/b) + 4 ms (the two recursive samples, `a` counted once
  // even though the stack holds it twice) + 0.5 ms (sample on a itself) = 5.5.
  assert.equal(row(rows, 'a x.js:10'), 5.5)
  assert.equal(row(rows, 'b x.js:20'), 1)
  // The synthetic keys never appear in the total table.
  assert.ok(!rows.some(([k]) => k === '(root)'))
  assert.equal(rows[0][0], 'a x.js:10')
})

test('totalRows --under counts only samples whose stack contains the substring', () => {
  // Only the sample on b (stack contains `b`) counts: 1 ms for `b` and for `a` above it.
  const underB = totalRows(prof, { under: 'b' })
  assert.equal(row(underB, 'b x.js:20'), 1)
  assert.equal(row(underB, 'a x.js:10'), 1)
  // Every sample's stack contains `a`, so the table equals the unfiltered one.
  const underA = totalRows(prof, { under: 'a' })
  assert.equal(row(underA, 'a x.js:10'), 5.5)
  assert.equal(row(underA, 'b x.js:20'), 1)
  // A substring no function matches: no sample counts.
  assert.equal(totalRows(prof, { under: 'zzz' }).length, 0)
})