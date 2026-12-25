// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { exportStall, RENDER_STALL_S } from './exportStall.mjs'

test('a rendering that stands still closes the app, however long --stall is', () => {
  const at = (s) => exportStall({ status: 'rendering', stillMs: s * 1000, stallS: 1200 })
  assert.equal(at(67), null, 'the slowest first frames seen')
  assert.equal(at(RENDER_STALL_S), null)
  assert.deepEqual(at(RENDER_STALL_S + 1), { close: true, afterS: RENDER_STALL_S })
})

test('a load that stands still only ends the waiting, at --stall', () => {
  for (const status of ['waiting', 'uploading', null]) {
    assert.equal(exportStall({ status, stillMs: 290_000, stallS: 300 }), null)
    assert.deepEqual(exportStall({ status, stillMs: 301_000, stallS: 300 }), { close: false, afterS: 300 })
  }
})

test('--render-stall moves the limit', () => {
  assert.equal(exportStall({ status: 'rendering', stillMs: 200_000, stallS: 300, renderStallS: 240 }), null)
  assert.deepEqual(exportStall({ status: 'rendering', stillMs: 241_000, stallS: 300, renderStallS: 240 }), { close: true, afterS: 240 })
})
