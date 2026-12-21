// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { restoreDiff, restoreLine, storedOffDefaults, storedRestore, storedRestoreJs } from './defaultsLib.mjs'

test('a restore read back against its backup: equal gives RESTORED, a difference names the key', () => {
  const backup = { 'replay-sound-on': 'false', 'replay-3d-fov': '108' }
  assert.deepEqual(restoreDiff(backup, { ...backup }), [])
  assert.equal(restoreLine([], 2), 'RESTORED 2 stored setting(s), read back against the backup')
  const diff = restoreDiff(backup, { 'replay-3d-fov': '104', 'replay-3d-resolution': '1080p' })
  assert.deepEqual(diff, [
    { key: 'replay-3d-fov', want: '108', got: '104' },
    { key: 'replay-3d-resolution', want: null, got: '1080p' },
    { key: 'replay-sound-on', want: 'false', got: null },
  ])
  assert.match(restoreLine(diff, 2), /^NOT RESTORED: replay-3d-fov is 104, backup 108; replay-3d-resolution is 1080p, backup unset; replay-sound-on is unset, backup false$/)
})

test('the measurement pins are not counted as off the defaults', () => {
  assert.deepEqual(storedOffDefaults({ 'replay-3d-fov': '104', 'replay-sound-on': 'true' }), [['replay-sound-on', 'true']])
})

test('a stored setting absent at the start is removed again, never written as a value', () => {
  const start = { 'replay-3d-fov': '108' }
  const after = { 'replay-3d-fov': '104', 'replay-sound-on': 'false' }
  assert.deepEqual(storedRestore(start, after), { remove: ['replay-sound-on'], set: [['replay-3d-fov', '108']] })
  assert.deepEqual(storedRestore(start, { ...start }), { remove: [], set: [] })
  assert.deepEqual(restoreDiff(start, { ...start }), [])
  const js = storedRestoreJs({ remove: ['replay-sound-on'], set: [] })
  assert.match(js, /localStorage\.removeItem\(k\)/)
  assert.ok(js.includes('["replay-sound-on"]'))
})
