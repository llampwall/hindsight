// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listThreads, threadRow } from './threadList.mjs'

/** A browser whose page has `draw`, `draw` has `cast`; `busy` never answers a question. */
function browser() {
  const listeners = new Map()
  const say = (targetId, sessionId) => listeners.get('Target.attachedToTarget')?.({ sessionId, targetInfo: { targetId, type: 'worker' } })
  const send = async (method, _params, _ms, on) => {
    if (method === 'Target.setAutoAttach') { if (!on) { say('draw0000', 's1'); say('busy0000', 's3') } else if (on === 's1') say('cast0000', 's2'); return { result: {} } }
    if (on === 's3') return { timeout: true }
    if (method === 'Runtime.getHeapUsage') return { result: { usedSize: 10 * 1048576, backingStorageSize: 6000 * 1048576 } }
    return { result: { result: { value: JSON.stringify({ script: on === 's1' ? 'drawWorker-x.js' : 'cast.js', name: on === 's1' ? 'draw' : '', began: on === 's1' ? 50_000 : 1000 }) } } }
  }
  return { listeners, send }
}

test('threads of the page say what they hold, threads of theirs too, and an earlier page\'s are marked', async () => {
  const list = await listThreads({ ids: ['draw0000', 'cast0000', 'gone0000', 'busy0000'], ...browser(), settleMs: 5 })
  assert.deepEqual(list.map((t) => threadRow(t, 50_000, 100_000)), [
    'draw0000 drawWorker-x.js "draw": 50 s old, 10 MB of objects, 6000 MB of buffers',
    'cast0000 cast.js: 99 s old, 10 MB of objects, 6000 MB of buffers  OUTLIVED ITS PAGE',
    'gone0000 not the shown page\'s  OUTLIVED ITS PAGE',
    'busy0000 gave no answer: busy, or stuck since an earlier page',
  ])
})
