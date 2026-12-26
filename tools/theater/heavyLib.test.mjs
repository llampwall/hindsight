// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { appMemory, extendLock, giveLock, HEAVY_MOVES, holderIn, holderPhrase, inBoth, laneName, leftoversIn, LIMITS, limitsFor, mayForce, onRig, overLimits, PLAIN_FREE_MEM_GB, readLock, stopScript, takeLock, testProblem, under, waitsStill } from './heavyLib.mjs'
import { cmdLine, drawsNothing, parseRun, takeTwice } from './moves/heavyMove.mjs'
import { findMove } from './registry.mjs'

const calm = { cpuPct: 10, memFreeGB: 40, memTotalGB: 64, videoFreeGB: 12, videoTotalGB: 16, appVideoGB: 0, stuck: [], procs: [{ pid: 7, ppid: 1, start: 1000 }] }
const wv = (pid, ppid, start, more = {}) => ({ pid, ppid, start, name: 'msedgewebview2.exe', cmd: '"x" --type=gpu-process --user-data-dir="C:\\u\\AppData\\Local\\infinite-theater-3d\\webview2\\EBWebView"', ...more })

test('overLimits: each limit refuses with its number, and a calm PC passes', () => {
  assert.deepEqual(overLimits(calm), [])
  assert.match(overLimits({ ...calm, cpuPct: 94 })[0], /CPU 94% is over 50%/)
  assert.match(overLimits({ ...calm, memFreeGB: 12 })[0], /12\.0 GB memory free is under 20 GB$/)
  assert.match(overLimits({ ...calm, memFreeGB: 19.1, appMemGB: 10.1 })[0], /19\.1 GB memory free is under 20 GB, and the open app holds about 10\.1 GB$/)
  assert.match(overLimits({ ...calm, videoFreeGB: 3 })[0], /3\.0 GB video memory free is under 8 GB/)
})

test('the video memory of the app the job drives does not count; an unreadable card refuses; no card has no limit', () => {
  assert.deepEqual(overLimits({ ...calm, videoFreeGB: 3, appVideoGB: 7 }), [])
  assert.match(overLimits({ ...calm, videoFreeGB: null })[0], /did not answer/)
  assert.deepEqual(overLimits({ ...calm, videoFreeGB: null, videoTotalGB: null }), [])
})

test('a job that draws nothing has a lower memory floor, never one above the PC\'s own', () => {
  assert.deepEqual(overLimits({ ...calm, memFreeGB: 13 }, undefined, { gpu: false }), [])
  assert.match(overLimits({ ...calm, memFreeGB: 13 })[0], /under 20 GB/)
  assert.match(overLimits({ ...calm, memFreeGB: PLAIN_FREE_MEM_GB - 1 }, undefined, { gpu: false })[0], /11\.0 GB memory free is under 12 GB/)
  assert.deepEqual(overLimits({ ...calm, memFreeGB: 6, memTotalGB: 16 }, undefined, { gpu: false }), [])
})

test('waitsStill: a waiting job asks for the full read only when the lock looks free and CPU and memory pass', () => {
  const seen = { cpuPct: 10, memFreeGB: 40, memTotalGB: 64 }, gone = { isAlive: () => false }, there = { isAlive: (pid) => pid === 8 }
  assert.equal(waitsStill(seen, null, gone), false)
  assert.equal(waitsStill({ ...seen, cpuPct: 60 }, null, gone), true)
  assert.equal(waitsStill({ ...seen, memFreeGB: 15 }, null, gone), true)
  assert.equal(waitsStill({ ...seen, memFreeGB: 15 }, null, { ...gone, gpu: false }), false)
  assert.equal(waitsStill(seen, { token: 't', pid: 7 }, gone), false)
  assert.equal(waitsStill(seen, { token: 't', pid: 7, job: { pid: 8 } }, there), true)
  assert.equal(waitsStill(seen, { token: 't', pid: 8, until: new Date(5000).toISOString() }, { ...there, now: 6000 }), false)
})

test('appMemory: every open copy of the app with its processes, and nothing else', () => {
  const GB = 1024 ** 3
  const procs = [{ pid: 1, ppid: 0, start: 1, name: 'hindsight.exe', mem: GB }, wv(2, 1, 2, { mem: GB }), wv(3, 2, 3, { mem: 9 * GB }), { pid: 4, ppid: 0, start: 1, name: 'chrome.exe', mem: 4 * GB }]
  assert.equal(appMemory(procs), 11)
  assert.equal(appMemory(procs.slice(1)), 0)
})

test('a process that has ended but is still there refuses every heavy job', () => {
  assert.match(overLimits({ ...calm, stuck: [{ pid: 9, name: 'msedgewebview2.exe', handles: 761 }] })[0], /PID 9 has ended but is still there \(761 handles\)/)
})

test('a small PC gets limits it can meet', () => {
  assert.deepEqual(limitsFor({ memTotalGB: 64, videoTotalGB: 16 }), LIMITS)
  assert.ok(limitsFor({ memTotalGB: 16, videoTotalGB: 8 }).freeMemGB < 6)
  assert.equal(limitsFor({ memTotalGB: 16, videoTotalGB: 8 }).freeVideoGB, 4)
})

test('holderIn: gone with its process, on a reused PID or past its hand-taken end; its wrapped command still holds', () => {
  const l = { token: 't', pid: 7, start: 1000 }
  assert.equal(holderIn(l, calm.procs), l)
  assert.equal(holderIn(l, []), null)
  assert.equal(holderIn(l, [{ pid: 7, start: 90000 }]), null)
  assert.equal(holderIn({ ...l, until: new Date(5000).toISOString() }, calm.procs, 6000), null)
  const job = { ...l, job: { pid: 8, start: 2000 } }
  assert.equal(holderIn(job, [{ pid: 8, start: 2000 }]), job)
  // The wrapper and the command's shell killed, what the shell started still running.
  assert.equal(holderIn(job, [{ pid: 9, ppid: 8, start: 2500 }]), job)
  assert.equal(holderIn(job, [{ pid: 9, ppid: 8, start: 100 }]), null)
})

test('under: an inherited token, or the session that took it by hand; never another session, nor the same one beside its own running move', () => {
  assert.equal(under({ token: 't', pid: 7 }, { THEATER_HEAVY: 't' }), true)
  assert.equal(under({ token: 't', pid: 7, hand: true }, { CLAUDE_PID: '7' }), true)
  assert.equal(under({ token: 't', pid: 7, hand: true }, { CLAUDE_PID: '8' }), false)
  assert.equal(under({ token: 't', pid: 7 }, { CLAUDE_PID: '7' }), false)
  assert.equal(under(null, {}), false)
})

test('takeLock: one holder; the next is refused by name; many at once give one winner; give frees it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-'))
  const file = path.join(dir, 'heavy.json')
  try {
    const me = (lane) => ({ lane, what: 'check', pid: 7, start: 1000 })
    const got = await Promise.all(['a', 'b', 'c', 'd'].map((l) => takeLock(file, me(l), calm)))
    const won = got.filter((g) => g.lock)
    assert.equal(won.length, 1)
    assert.match(got.find((g) => g.refused).refused, new RegExp(`a heavy job is running: ${won[0].lock.lane}: check since`))
    assert.equal(giveLock(file, 'another token'), false)
    assert.equal(giveLock(file, won[0].lock.token), true)
    assert.equal(readLock(file), null)
    assert.match((await takeLock(file, me('a'), { ...calm, cpuPct: 99 })).refused, /too busy: CPU 99%/)
    assert.equal(readLock(file), null)
    // A holder whose process is gone is taken over, and named.
    await takeLock(file, me('a'), calm)
    const over = await takeLock(file, { ...me('b'), pid: 8 }, { ...calm, procs: [{ pid: 8, start: 1 }] })
    assert.equal(over.gone.lane, 'a')
  } finally { fs.rmSync(file, { force: true }); fs.rmdirSync(dir) }
})

test('extendLock: the session that holds it by hand moves its end, never to earlier; nobody else does', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-'))
  const file = path.join(dir, 'heavy.json')
  const at = (s) => new Date(s * 1000).toISOString()
  const mine = { now: 60000, env: { CLAUDE_PID: '7' } }
  try {
    assert.equal(await extendLock(file, { until: at(900) }, calm.procs, mine), null)
    const { lock } = await takeLock(file, { lane: 'a', what: 'look', hand: true, pid: 7, start: 1000, until: at(300) }, calm, { now: 0 })
    assert.equal(await extendLock(file, { until: at(900) }, calm.procs, { ...mine, env: { CLAUDE_PID: '8' } }), null)
    const longer = await extendLock(file, { until: at(900) }, calm.procs, mine)
    assert.deepEqual(longer.lock, { ...lock, until: at(900) })
    assert.deepEqual(readLock(file), longer.lock)
    assert.equal((await extendLock(file, { until: at(400), note: 'the drill' }, calm.procs, mine)).lock.until, at(900))
    assert.equal(readLock(file).what, 'the drill')
    // Past its end it is free, and is taken anew.
    assert.equal(await extendLock(file, { until: at(2000) }, calm.procs, { ...mine, now: 901000 }), null)
    // A lock a running command holds is not a hold by hand.
    fs.writeFileSync(file, JSON.stringify({ ...lock, hand: undefined }))
    assert.equal(await extendLock(file, { until: at(900) }, calm.procs, mine), null)
  } finally { fs.rmSync(file, { force: true }); fs.rmdirSync(dir) }
})

test('heavy take, taken again by its holder, extends the hold', { skip: process.platform !== 'win32' }, () => {
  assert.equal(takeTwice(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'theater.mjs')), null)
})

test('leftoversIn: only WebView2 of the app whose app is gone', () => {
  const app = { pid: 10, ppid: 1, start: 100, name: 'hindsight.exe', cmd: '' }
  const open = [app, wv(11, 10, 200), wv(12, 11, 300)]
  assert.deepEqual(leftoversIn(open), [])
  assert.deepEqual(leftoversIn(open.slice(1)).map((p) => p.pid), [11, 12])
  // Another program under the app's name or not: a living host keeps its children.
  assert.deepEqual(leftoversIn([{ ...app, name: 'review-build.exe' }, ...open.slice(1)]), [])
  // The host's PID now belongs to a younger process.
  assert.deepEqual(leftoversIn([{ ...app, name: 'notepad.exe', start: 90000 }, ...open.slice(1)]).map((p) => p.pid), [11, 12])
  // Another program's WebView2, and one that has already ended.
  assert.deepEqual(leftoversIn([wv(11, 10, 200, { cmd: '--user-data-dir="C:\\u\\Other\\EBWebView"' }), wv(13, 10, 200, { exited: true })]), [])
})

test('inBoth pairs by PID and start time', () => {
  assert.deepEqual(inBoth([{ pid: 1, start: 0 }, { pid: 2, start: 0 }], [{ pid: 1, start: 90000 }, { pid: 2, start: 10 }]).map((p) => p.pid), [2])
})

test('a rig run is told by its runs folder; the lane by its flag or variable', () => {
  assert.equal(onRig('/r/wt/repo', (p) => p === path.join(path.resolve('/r'), '.rig-runs')), true)
  assert.equal(onRig('/r/wt/repo', () => false), false)
  assert.equal(laneName('a', { THEATER_LANE: 'b' }), 'a')
  assert.equal(laneName(null, { THEATER_LANE: 'b' }), 'b')
})

test('heavy run: its options end at the command, whose own flags stay', () => {
  assert.deepEqual(parseRun(['--wait', '60', '--', 'npx', 'vitest', '--port', '3']), { waitS: 60, lane: null, gpu: false, command: ['npx', 'vitest', '--port', '3'] })
  assert.deepEqual(parseRun(['go', 'test', '-run', 'A|B']).command, ['go', 'test', '-run', 'A|B'])
  assert.match(parseRun(['--wait', '5']).error, /needs a command/)
  assert.equal(cmdLine(['go', 'test', '-run', 'A|B', 'x y']), 'go test -run "A|B" "x y"')
})

test('a test never takes the real lock: refused by name without its own, held and given back with it', { skip: process.platform !== 'win32' }, () => {
  assert.match(testProblem({ NODE_TEST_CONTEXT: 'child' }), /THEATER_HEAVY_TEST/)
  assert.equal(testProblem({}), null)
  const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'theater.mjs')
  const run = (env) => spawnSync(process.execPath, [tool, 'heavy', 'run', '--', process.execPath, '-e', 'process.exit(5)'], { windowsHide: true, encoding: 'utf8', env: { ...process.env, ...env } })
  const bare = run({ NODE_TEST_CONTEXT: 'child', THEATER_HEAVY_TEST: '' })
  assert.equal(bare.status, 10)
  assert.match(bare.stdout, /a test started a heavy move on the real lock/)
  const file = path.join(os.tmpdir(), `heavy-test-${process.pid}.json`)
  assert.equal(run({ THEATER_HEAVY_TEST: file }).status, 5)
  assert.equal(fs.existsSync(file), false)
})

test('every heavy move is a move', () => {
  assert.deepEqual(HEAVY_MOVES.filter((n) => !findMove(n)), [])
})

test('two copies of the app on one profile share a browser: it is no leftover while either runs', () => {
  const host = (pid, start, more = {}) => ({ pid, ppid: 1, start, name: 'hindsight.exe', cmd: '', ...more })
  // The browser (11) belongs to the first copy (10), the second copy's page (12) hangs under it.
  const shared = [wv(11, 10, 200), wv(12, 11, 60000)]
  assert.deepEqual(leftoversIn([host(10, 100), host(20, 50000), ...shared]), [])
  assert.deepEqual(leftoversIn([host(20, 50000), ...shared]), [], 'the first copy closed')
  assert.deepEqual(leftoversIn([host(10, 100), ...shared]), [], 'the second copy closed')
  for (const name of ['infinite-theater-3d.exe', 'installation-08.exe', 'hindsight-review.exe']) assert.deepEqual(leftoversIn([host(20, 50000, { name }), ...shared]), [], name)
  assert.deepEqual(leftoversIn(shared).map((p) => p.pid), [11, 12], 'both closed')
  assert.deepEqual(leftoversIn([host(20, 50000, { exited: true }), ...shared]).map((p) => p.pid), [11, 12], 'one that has ended runs nothing')
})

test('closing one of two copies by force leaves the browser they share', () => {
  const host = (pid) => ({ pid, ppid: 1, start: 100, name: 'hindsight.exe', cmd: '' })
  const shared = [wv(11, 10, 200), wv(12, 11, 300)]
  assert.deepEqual(mayForce([10, 11, 12], [host(10), host(20), ...shared]), [10])
  assert.deepEqual(mayForce([10, 11, 12], [host(10), ...shared]), [10, 11, 12])
})

test('stopping checks once more, at the kill, that it is that process and that no app has started', () => {
  const s = stopScript([{ pid: 11, start: 200 }])
  assert.match(s, /-not \(Get-Process.*infinite-theater-3d.*ProcessId=11'.*-eq 200\) \{ Stop-Process -Id 11 -Force/)
})

test('a job that draws nothing skips the video memory floor only, and nothing that draws starts under it', { skip: process.platform !== 'win32' }, async () => {
  const full = { ...calm, videoFreeGB: 2 }
  assert.equal(overLimits(full).length, 1)
  assert.deepEqual(overLimits(full, undefined, { gpu: false }), [])
  for (const [over, what] of [[{ cpuPct: 90 }, /CPU/], [{ memFreeGB: 3 }, /memory free/], [{ videoFreeGB: null }, /did not answer/]]) assert.match(overLimits({ ...full, ...over }, undefined, { gpu: false }).join(), what)
  assert.equal(parseRun(['--no-gpu', '--', 'node', 'x.mjs']).gpu, false)
  assert.equal(parseRun(['--', 'node', 'x.mjs']).gpu, true)
  for (const c of ['node --test a.test.mjs', 'npx vitest related --run x', 'npx tsc --noEmit -p web', 'go test ./x -run Y', 'go build ./x']) assert.ok(drawsNothing(c.split(' ')), c)
  for (const c of ['node tools/open-match.mjs x', 'npx playwright test', 'go run ./cmd/x']) assert.ok(!drawsNothing(c.split(' ')), c)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-nogpu-'))
  const file = path.join(dir, 'heavy.json')
  const { lock } = await takeLock(file, { lane: 'a', what: 'tests', pid: 7, start: 1000 }, full, { gpu: false })
  assert.equal(lock.noGpu, true)
  assert.match(holderPhrase(lock), /^a: tests \(no GPU\) since/)
  assert.doesNotMatch(holderPhrase({ ...lock, noGpu: undefined }), /GPU/)
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { holdHeavy } = await import(${JSON.stringify(new URL('./heavyLib.mjs', import.meta.url).href)}); const d = ${JSON.stringify(dir)}; console.log(JSON.stringify([await holdHeavy({ what: 'x', dir: d }), await holdHeavy({ what: 'x', dir: d, gpu: false })]))`], { encoding: 'utf8', windowsHide: true, env: { ...process.env, THEATER_HEAVY_TEST: file, THEATER_HEAVY: lock.token } })
  const [draws, not] = JSON.parse(r.stdout)
  assert.equal(draws.ok, false)
  assert.match(draws.line, /draws nothing/)
  assert.equal(not.ok, true)
})
