// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// stepTrace.test.mjs — the trace clock, the window around a freeze, and a tracer against a fake CDP.
// Run: node --test tools/theater/stepTrace.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import { CLOCK_MARK, clockOffset, sliceEvents, stepTracer, traceFile } from './stepTrace.mjs'

// Trace time 5 s is epoch 1,000,000 ms.
const mark = { ph: 'I', name: `${CLOCK_MARK}1000000`, ts: 5_000_000 }
const name = { ph: 'M', name: 'process_name', pid: 1, ts: 0, args: { name: 'GPU Process' } }

test('the clock mark places the trace on the page\'s clock; without one there is no offset', () => {
  assert.equal(clockOffset([name, mark]), 995000)
  assert.equal(clockOffset([name]), null)
})

test('a slice keeps what overlaps the window, a long event begun before it, and the names', () => {
  const long = { ph: 'X', name: 'long', ts: 1_000_000, dur: 3_500_000 }
  const early = { ph: 'X', name: 'early', ts: 1_000_000, dur: 1000 }
  const late = { ph: 'X', name: 'late', ts: 9_000_000, dur: 1000 }
  assert.deepEqual(sliceEvents([name, long, early, mark, late], 999000, 1001000, 995000), [name, long, mark])
})

test('a freeze\'s file is named for its step and id', () => {
  assert.equal(traceFile(path.join('a', 'gate.json'), 'hit', 'w1-4'), path.join('a', 'gate-hit-w1-4.json'))
})

function fake({ startError } = {}) {
  const listeners = new Map()
  const sent = []
  const send = async (method) => {
    sent.push(method)
    if (method === 'Tracing.start' && startError) return { error: { message: startError } }
    if (method === 'Tracing.end') {
      listeners.get('Tracing.dataCollected')({ value: [name, mark] })
      listeners.get('Tracing.tracingComplete')({})
    }
    return { result: {} }
  }
  const files = []
  const lines = []
  const t = stepTracer({ send, listeners, categories: ['gpu'], out: 'gate.json', write: (f, e) => files.push([f, e.length]), print: () => {}, log: (l) => lines.push(l) })
  return { t, sent, files, lines }
}

test('a step with a freeze writes its window; one without writes nothing', async () => {
  const { t, sent, files } = fake()
  await t.begin('hit')
  assert.equal(await t.end('hit'), true)
  t.save('hit', [{ id: 'w1-4', started: new Date(999500).toISOString(), ms: 600 }])
  assert.deepEqual(files, [['gate-hit-w1-4.json', 2]])
  assert.deepEqual(sent, ['Tracing.start', 'Runtime.evaluate', 'Tracing.end'])
  await t.begin('kill')
  await t.end('kill')
  t.save('kill', [])
  assert.equal(files.length, 1)
})

test('a trace that cannot start is one line, never a failure', async () => {
  const { t, files, lines } = fake({ startError: 'already tracing' })
  await t.begin('hit')
  assert.equal(await t.end('hit'), false)
  t.save('hit', [{ id: 'w1-4', started: new Date(999500).toISOString(), ms: 600 }])
  assert.equal(files.length, 0)
  assert.deepEqual(lines, ['  NO TRACE of hit: Tracing.start: already tracing'])
})