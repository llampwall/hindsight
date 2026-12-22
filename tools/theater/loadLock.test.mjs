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
import { loadsPage } from './heavyLib.mjs'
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
const c = createCdp({ port: ${port}, cmd: 'state' }); await c.connect(); console.log(await c.evaluate('location.hash'))
process.argv[2] === 'reload' ? await c.send('Page.reload') : await c.evaluate("location.hash = '#/x'"); console.log('SENT')`)
    for (const how of ['reload', 'hash']) {
      const r = await new Promise((done) => {
        const c = spawn(process.execPath, [file, how], { windowsHide: true, env: { ...process.env, THEATER_HEAVY_TEST: path.join(dir, 'heavy.json') } })
        let out = ''
        for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { out += d })
        c.on('close', (code) => done({ code, out }))
      })
      assert.equal(r.code, 10, r.out)
      assert.match(r.out, /^#\/\n?[^]*without the heavy-job lock/)
      assert.doesNotMatch(r.out, /SENT/)
    }
    assert.equal(app.reloads, 0)
    assert.equal(app.hash, '#/')
  })
})

test('loadsPage: what loads a page, and what only reads or compares its address', () => {
  for (const js of ["location.hash = '#/'", "window.location.href='x'", 'location.reload()', "location = '/'", 'history.back()', 'setTimeout(() => location.reload(), 0)']) assert.ok(loadsPage(js), js)
  for (const js of ['location.hash', "location.hash === '#/'", "location.hash == '#/'", 'const relocation = 1', "history.replaceState(null, '', location.pathname)", '({ hash: location.hash, root: 1 })']) assert.ok(!loadsPage(js), js)
})
