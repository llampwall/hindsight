// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { appWords, launchArgs, openAppsLine } from './launchLib.mjs'

const app = (pid) => ({ pid, exe: `C:\\apps\\${pid}\\hindsight.exe` })

test('the words: an exe or none, and the apps to start beside', () => {
  assert.deepEqual(launchArgs([]), { exe: null, ignore: [] })
  assert.deepEqual(launchArgs(['a.exe', '--ignore', '12,34']), { exe: 'a.exe', ignore: [12, 34] })
  assert.deepEqual(launchArgs(['--ignore', '12', 'a.exe', '--ignore', '34']), { exe: 'a.exe', ignore: [12, 34] })
  for (const bad of [['a.exe', 'b.exe'], ['--ignore'], ['--ignore', 'all'], ['--ignore', '12,'], ['--force']]) assert.ok(launchArgs(bad).error, bad.join(' '))
})

test('the app is started at its priority, with or without a match', () => {
  assert.deepEqual(appWords(null, 'below'), ['--priority', 'below'])
  assert.deepEqual(appWords('a1b2', 'normal'), ['--priority', 'normal', '--match', 'a1b2'])
})

test('an open app refuses the launch by PID and path, unless it is named', () => {
  assert.equal(openAppsLine([]), null)
  assert.match(openAppsLine([app(12)]), /PID 12 {2}C:\\apps\\12\\hindsight\.exe/)
  assert.equal(openAppsLine([app(12)], [12]), null)
  const line = openAppsLine([app(12), app(34)], [12])
  assert.match(line, /PID 34/)
  assert.doesNotMatch(line, /PID 12/)
})

test('--help prints how a move works and never runs it', () => {
  for (const move of ['launch', 'install', 'close']) {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../theater.mjs', import.meta.url)), move, '--help', '--port', '1'], { windowsHide: true, encoding: 'utf8', timeout: 20000 })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.ok(r.stdout.startsWith(`node tools/theater.mjs ${move} `), r.stdout)
    assert.doesNotMatch(r.stdout, /FAIL|closed:|launched/)
  }
})
