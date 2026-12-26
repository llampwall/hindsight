// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Every move that opens, reloads, exports or records holds the heavy-job lock before it touches the
// page: refused, it has changed nothing. The moves come from the registry, so a new one is in here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fakeApp, MATCH, served, tool } from './fakePage.mjs'
import { loadsPage, loadsQuietPage, QUIET_PAGES } from './heavyLib.mjs'
import { isHeavy, MOVES } from './registry.mjs'

const skip = process.platform !== 'win32' && 'the lock is Windows only'
const held = () => ({ token: 't', lane: 'another', what: 'check', pid: process.pid, start: null, since: new Date().toISOString() })
const NOWHERE = path.join(os.tmpdir(), 'theater-no-such-file')
/** The words a heavy move is tried with; a move not here has its own (`sample`) or takes two ids. */
const WORDS = {
  install: [[NOWHERE]], launch: [[NOWHERE]], open: [[MATCH], [MATCH, '--my-settings']], 'reload-with': [['void 0']], readycheck: [[MATCH, '--current-settings']],
  compare: [['no.such-key'], ['--video', NOWHERE, '--t', '1', '--match', MATCH, '--at', '1']], clip: [[MATCH, 'kill/1', NOWHERE]], record: [[NOWHERE]], autoexport: [[MATCH, 'x']],
  check: [['--base', 'HEAD', '--committed']], lab: [[MATCH]],
  defaults: [['on'], ['off', '--reload']], eval: [["location.hash = '#/'"], ['location.reload()']],
}
const wordsOf = (e) => WORDS[e.name] ?? e.sample ?? [[MATCH, MATCH]]
const heavy = MOVES.filter((e) => e.heavy)

test('every move with a heavy form is tried in it', () => {
  assert.ok(heavy.length >= Object.keys(WORDS).length)
  for (const name of Object.keys(WORDS)) assert.ok(heavy.some((e) => e.name === name), name)
  for (const e of heavy) for (const words of wordsOf(e)) assert.ok(isHeavy(e, words), `${e.name} ${words.join(' ')}`)
})

for (const e of heavy) {
  test(`${e.name}: refused by the lock, it has changed nothing`, { skip }, () => {
    const app = fakeApp()
    // On a match, as when somebody is using the app.
    app.win.location.hash = `#/matches/${MATCH}`
    const before = { hash: app.hash, disk: { ...app.disk } }
    return served(app, async (port) => {
      for (const words of wordsOf(e)) {
        const r = await tool(port, '../theater.mjs', [e.name, ...words], held())
        assert.equal(r.code, 10, r.out)
        assert.match(r.out, /a heavy job is running: another: check/)
      }
      assert.equal(app.reloads, 0)
      assert.deepEqual({ hash: app.hash, disk: app.disk }, before)
    })
  })
}

test('install and launch read the slot as `slot` does: a live holder stops them, one whose app is gone does not', { skip }, () => {
  const app = fakeApp()
  return served(app, async (port) => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    const holder = (pid) => ({ lane: 'another', since: new Date().toISOString(), pid, note: null, history: [] })
    for (const verb of ['install', 'launch']) {
      const live = await tool(port, '../theater.mjs', [verb, NOWHERE], held(), holder(process.pid))
      assert.equal(live.code, 9, live.out)
      assert.match(live.out, /held by lane another/)
      const free = await tool(port, '../theater.mjs', [verb, NOWHERE], held(), holder(gone))
      assert.equal(free.code, 10, free.out)
      assert.match(free.out, /WARN nobody holds the app slot/)
    }
  })
})

test('open-match by itself: refused by the lock, it has changed nothing', { skip }, () => {
  const app = fakeApp()
  return served(app, async (port) => {
    const r = await tool(port, '../open-match.mjs', [MATCH], held())
    assert.equal(r.code, 10, r.out)
    assert.equal(app.reloads, 0)
    assert.equal(app.hash, '#/')
  })
})

test('a page load nobody declared is refused where it is sent; a read of the address is not', { skip }, () => {
  const app = fakeApp()
  return served(app, async (port) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theater-load-'))
    const file = path.join(dir, 'try.mjs')
    fs.writeFileSync(file, `import { createCdp } from ${JSON.stringify(new URL('./cdp.mjs', import.meta.url).href)}
const c = createCdp({ port: ${port}, cmd: 'state', rig: process.argv[3] === 'rig' }); await c.connect(); console.log(await c.evaluate('location.hash'))
process.argv[2] === 'reload' ? await c.send('Page.reload') : await c.evaluate("location.hash = '#/x'"); c.done('SENT')`)
    const go = (...words) => new Promise((done) => {
      const c = spawn(process.execPath, [file, ...words], { windowsHide: true, env: { ...process.env, THEATER_HEAVY_TEST: path.join(dir, 'heavy.json') } })
      let out = ''
      for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { out += d })
      c.on('close', (code) => done({ code, out }))
    })
    for (const how of ['reload', 'hash']) {
      const r = await go(how)
      assert.equal(r.code, 10, r.out)
      assert.match(r.out, /^#\/\n?[^]*without the heavy-job lock/)
      assert.doesNotMatch(r.out, /SENT/)
    }
    assert.equal(app.reloads, 0)
    assert.equal(app.hash, '#/')
    // The lock is this PC's: a page on a rig is not its business.
    const far = await go('hash', 'rig')
    assert.equal(far.code, 0, far.out)
    assert.equal(app.hash, '#/x')
  })
})

test('an eval to a page with no match: refused while a job uses the app, free of the lock otherwise', { skip }, () => {
  const app = fakeApp()
  return served(app, async (port) => {
    const go = async (js, lock) => { app.win.location.hash = `#/matches/${MATCH}`; const r = await tool(port, '../theater.mjs', ['eval', js], lock); return { ...r, hash: app.hash } }
    const [quiet, busy] = ["location.hash = '#/matches'", held()]
    const cut = await go(quiet, busy)
    assert.equal(cut.code, 10, cut.out)
    assert.match(cut.out, /a heavy job is running: another: check .*would cut it off/)
    assert.equal(cut.hash, `#/matches/${MATCH}`)
    // A check draws nothing: it is not using the app. The lock stays its own.
    for (const lock of [undefined, { ...busy, noGpu: true }]) {
      const r = await go(quiet, lock)
      assert.equal(r.code, 0, r.out)
      assert.equal(r.hash, '#/matches')
      assert.doesNotMatch(r.out, /lock taken/)
    }
    const match = await go(`location.hash = '#/matches/${MATCH}?x=1'`, { ...busy, noGpu: true })
    assert.equal(match.code, 10, match.out)
  })
})

test('loadsQuietPage: only a listed address, written out whole', () => {
  for (const to of QUIET_PAGES) assert.ok(loadsQuietPage(`location.hash = '${to}'`), to)
  for (const js of ["window.location.hash='#/matches'; 'gone'", 'location.hash = "/matches"', "(() => { location.hash = '#/' })()", "location.hash = '#/' --lane x"]) assert.ok(loadsQuietPage(js), js)
  for (const js of [
    "location.hash = '#/matches/abc'", "location.hash = '#/matches?signin=1'", "location.hash = '#/lab/webgpu?match=abc'", "location.hash = '#/new'",
    "location.hash = '#/matches' + '/abc'", "location.hash = '#/matches'\n + id", "location.hash = '#/matches'.concat(id)", 'location.hash = to', 'location.hash = `#/matches/${id}`',
    "location.hash = '#/'; location.reload()", "location.hash = '#/'; location.hash = '#/matches/abc'", "location.href = location.hash = '#/'", "location = '/'", 'location.reload()',
    'location.hash', "location.hash === '#/'",
  ]) assert.ok(!loadsQuietPage(js), js)
})

test('loadsPage: what loads a page, and what only reads or compares its address', () => {
  for (const js of ["location.hash = '#/'", "window.location.href='x'", 'location.reload()', "location = '/'", 'history.back()', 'setTimeout(() => location.reload(), 0)']) assert.ok(loadsPage(js), js)
  for (const js of ['location.hash', "location.hash === '#/'", "location.hash == '#/'", 'const relocation = 1', "history.replaceState(null, '', location.pathname)", '({ hash: location.hash, root: 1 })']) assert.ok(!loadsPage(js), js)
})
