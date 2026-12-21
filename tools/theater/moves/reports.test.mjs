// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freezesSince, pickSteps } from './reports.mjs'
import { addMark } from '../slotLib.mjs'

test('pickSteps: named steps whatever their size, every step with all, the missing ones named', () => {
  const steps = { big: { totalMs: 900, n: 1 }, tiny: { totalMs: 0.2, n: 3 }, mid: { totalMs: 40, n: 2 } }
  assert.deepEqual(pickSteps(steps, 'tiny'), { rows: [['tiny', steps.tiny]], missing: [] })
  assert.deepEqual(pickSteps(steps, 'tiny, nope ,big').missing, ['nope'])
  assert.deepEqual(pickSteps(steps, 'tiny, nope ,big').rows.map(([k]) => k), ['tiny', 'big'])
  assert.equal(pickSteps(steps, 'all').rows.length, 3)
  assert.deepEqual(pickSteps(undefined, 'x'), { rows: [], missing: ['x'] })
})

test('freezesSince: only the freezes after the last mark, each with the move running', () => {
  let marks = { last: null, recent: [] }
  assert.equal(freezesSince([], marks), null, 'no mark yet')
  marks = addMark(marks, { move: 'seek', args: '12', at: '2026-12-21T09:00:00.000Z' })
  marks = addMark(marks, { move: 'play', args: '', at: '2026-12-21T09:00:10.000Z' })
  const list = [
    { id: 'f1', started: '2026-12-21T09:00:05.000Z' },
    { id: 'f2', started: '2026-12-21T09:00:12.000Z' },
    { id: 'f3', started: '2026-12-21T09:00:30.000Z' },
  ]
  const got = freezesSince(list, marks)
  assert.deepEqual(got.map((l) => [l.id, l.during.move]), [['f2', 'play'], ['f3', 'play']])
})
