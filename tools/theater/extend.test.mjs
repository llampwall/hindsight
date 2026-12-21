// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearExtensions, extend, extensionsOf } from './extend.mjs'

test('extend: items join a point in order, a read is a copy, an unknown point is empty', () => {
  assert.deepEqual(extensionsOf('test.point'), [])
  assert.equal(extend('test.point', 'a', 'b'), 2)
  assert.equal(extend('test.point', 'c'), 3)
  const got = extensionsOf('test.point')
  assert.deepEqual(got, ['a', 'b', 'c'])
  got.push('x')
  assert.deepEqual(extensionsOf('test.point'), ['a', 'b', 'c'])
  clearExtensions('test.point')
  assert.deepEqual(extensionsOf('test.point'), [])
  assert.throws(() => extend('', 'a'), /point name/)
})
