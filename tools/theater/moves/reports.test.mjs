// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freezesSince, pickSteps } from './reports.mjs'
import { addMark, pickMark } from '../slotLib.mjs'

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

test('a labeled hand mark survives the driving moves\' own marks; --since <label> reads from it', () => {
  let marks = { last: null, recent: [] }
  assert.match(pickMark(marks, 'mark').error, /no mark yet/)
  const hand = { move: 'mark', args: 'capture', at: '2026-12-21T09:00:00.000Z' }
  marks = addMark(marks, hand, { named: 'capture' })
  // Every driving move writes its own mark as it starts: pause, seek, play.
  marks = addMark(marks, { move: 'pause', args: '', at: '2026-12-21T09:00:05.000Z' })
  marks = addMark(marks, { move: 'seek', args: '12', at: '2026-12-21T09:00:10.000Z' })
  assert.equal(marks.named.capture.at, hand.at)
  const byLabel = pickMark(marks, 'capture')
  assert.equal(byLabel.mark, hand)
  assert.match(byLabel.which, /hand mark "capture"/)
  assert.equal(pickMark(marks, 'mark:capture').mark, hand)
  // Plain `mark` keeps today's meaning: the latest mark.
  assert.equal(pickMark(marks, 'mark').mark.move, 'seek')
  assert.match(pickMark(marks, 'nope').error, /no hand mark "nope".*hand marks: capture/)
  const list = [{ id: 'f1', started: '2026-12-21T09:00:03.000Z' }, { id: 'f2', started: '2026-12-21T09:00:12.000Z' }]
  assert.deepEqual(freezesSince(list, marks, byLabel.mark).map((l) => [l.id, l.during.move]), [['f1', 'mark'], ['f2', 'seek']])
  assert.deepEqual(freezesSince(list, marks).map((l) => l.id), ['f2'])
  // Another hand mark with the label replaces it.
  const again = { move: 'mark', args: 'capture', at: '2026-12-21T09:01:00.000Z' }
  marks = addMark(marks, again, { named: 'capture' })
  assert.equal(pickMark(marks, 'capture').mark, again)
})
