// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoRoot } from './gaps.mjs'
import { appWords, argWord, launchArgs, launchData, makeHome, openAppsLine } from './launchLib.mjs'

const app = (pid) => ({ pid, exe: `C:\\apps\\${pid}\\hindsight.exe` })

test('install makes the folder it installs into, or names it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-'))
  const exe = path.join(dir, 'dist', 'hindsight.exe')
  const file = path.join(dir, 'a file')
  try {
    assert.deepEqual(makeHome(exe), { line: `made ${path.dirname(exe)}` })
    assert.deepEqual(makeHome(exe), {})
    fs.writeFileSync(file, '')
    assert.match(makeHome(path.join(file, 'dist', 'hindsight.exe')).error, /no folder to install into: .*a file.*Nothing was closed/)
  } finally { fs.rmSync(file, { force: true }); fs.rmdirSync(path.dirname(exe)); fs.rmdirSync(dir) }
})

test('the words: an exe or none, and the apps to start beside', () => {
  assert.deepEqual(launchArgs([]), { exe: null, ignore: [] })
  assert.deepEqual(launchArgs(['a.exe', '--ignore', '12,34']), { exe: 'a.exe', ignore: [12, 34] })
  assert.deepEqual(launchArgs(['--ignore', '12', 'a.exe', '--ignore', '34']), { exe: 'a.exe', ignore: [12, 34] })
  for (const bad of [['a.exe', 'b.exe'], ['--ignore'], ['--ignore', 'all'], ['--ignore', '12,'], ['--force']]) assert.ok(launchArgs(bad).error, bad.join(' '))
})

test('the app is started at its priority, with or without a match', () => {
  assert.deepEqual(appWords(null, 'below', 'D'), ['--priority', 'below', '--data', 'D'])
  assert.deepEqual(appWords('a1b2', 'normal', 'D'), ['--priority', 'normal', '--data', 'D', '--match', 'a1b2'])
  assert.deepEqual(['--data', 'D:\\my data'].map(argWord), ['--data', '"D:\\my data"'])
})

test('the data folder is the one the app would find from its own folder, --data first', () => {
  const root = repoRoot(path.dirname(fileURLToPath(import.meta.url)))
  const inside = path.join(root, 'dist', 'hindsight.exe')
  const env = { LOCALAPPDATA: path.resolve('/L') }
  assert.deepEqual(launchData({ exe: inside, env }), { dir: path.join(root, 'data'), line: `data: ${path.join(root, 'data')} (the checkout the exe is in)` })
  assert.equal(launchData({ exe: inside, env: { ...env, IT3D_DATA_DIR: path.resolve('/Y') } }).dir, path.resolve('/Y'))
  assert.equal(launchData({ exe: inside, flag: 'x', env: { ...env, IT3D_DATA_DIR: path.resolve('/Y') }, cwd: path.resolve('/w') }).dir, path.resolve('/w/x'))
})

test("an exe outside any checkout is refused the user's own data folder unless it is named", () => {
  const exe = path.join(os.tmpdir(), 'hindsight.exe')
  const env = { LOCALAPPDATA: path.resolve('/L') }
  const user = path.resolve('/L/infinite-theater-3d/data')
  const refused = launchData({ exe, env })
  assert.ok(refused.error.includes(user) && refused.error.includes('--data') && !refused.dir, refused.error)
  assert.equal(launchData({ exe, flag: user, env }).dir, user)
  assert.equal(launchData({ exe, env: { ...env, IT3D_DATA_DIR: user } }).dir, user)
  assert.match(launchData({ exe, env: {} }).error, /no data directory/)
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
