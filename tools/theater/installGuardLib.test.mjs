// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installRefusal } from './installGuardLib.mjs'

const cwd = 'C:\\repo'
const dist = 'C:\\repo\\dist\\hindsight.exe'

test('the dist file itself is refused', () => {
  assert.match(installRefusal(dist, dist, cwd), /installed exe/)
})

test('the same path in another letter case is refused', () => {
  assert.ok(installRefusal('c:\\REPO\\Dist\\HINDSIGHT.EXE', dist, cwd))
})

test('forward slashes against back slashes are refused', () => {
  assert.ok(installRefusal('C:/repo/dist/hindsight.exe', dist, cwd))
  assert.ok(installRefusal(dist, 'C:/repo/dist/hindsight.exe', cwd))
})

test('a relative spelling of the same path is refused', () => {
  assert.ok(installRefusal('dist\\hindsight.exe', dist, cwd))
  assert.ok(installRefusal('./build/../dist/hindsight.exe', dist, cwd))
})

test('the ~ backup as the source is refused', () => {
  assert.match(installRefusal('C:\\repo\\dist\\hindsight.exe~', dist, cwd), /backup/)
  assert.ok(installRefusal('dist/Hindsight.exe~', dist, cwd))
})

test('an empty source is refused', () => {
  assert.ok(installRefusal('', dist, cwd))
  assert.ok(installRefusal(undefined, dist, cwd))
  assert.ok(installRefusal('   ', dist, cwd))
})

test('two different paths are allowed', () => {
  assert.equal(installRefusal('C:\\repo\\.worktrees\\x\\dist\\hindsight.exe', dist, cwd), null)
  assert.equal(installRefusal('dist\\hindsight-new.exe', dist, cwd), null)
})
