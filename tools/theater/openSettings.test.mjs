// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// The measuring settings (defaultsLib.mjs): applied before a match opens, the player's own kept
// through reloads and restarts, and the gate before a move that measures. A fake page keeps its
// storage as the app's does (replayPreferences.ts: a start without the session flag restores).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { applyJs, openSettings, recordSettings, restoreSource, settingsLine, settingsProblems, settleSettings } from './defaultsLib.mjs'
import { onRig } from './heavyLib.mjs'
import { MOVES, registryProblems } from './registry.mjs'

const MINE = { 'replay-3d-fov': '120', 'replay-sound-on': 'false', 'replay-texture-quality': 'high' }
const MATCH = 'f9a8ab62-99e9-49c6-88d8-036816ba9b0a'

/** The app's page: `disk` outlives a restart, the session storage only a reload. */
function fakeApp(stored = MINE) {
  const app = { disk: { ...stored, 'other-key': 'x' }, reloads: 0, born: 0, hash: '#/', win: null }
  const storage = (o) => ({ getItem: (k) => o[k] ?? null, setItem: (k, v) => { o[k] = String(v) }, removeItem: (k) => { delete o[k] } })
  let session = {}
  const replay = () => Object.fromEntries(Object.entries(app.disk).filter(([k]) => k.startsWith('replay-')))
  const load = () => {
    const only = session['it3d.appDefaults'] === '1'
    if (!only && app.disk['it3d.prefsBackup']) {
      const saved = JSON.parse(app.disk['it3d.prefsBackup'])
      for (const k of Object.keys(replay())) delete app.disk[k]
      Object.assign(app.disk, saved)
      delete app.disk['it3d.prefsBackup']
    }
    const win = { localStorage: storage(app.disk), sessionStorage: storage(session), setTimeout, performance: { timeOrigin: ++app.born, now: () => 1 }, document: { querySelectorAll: () => [], querySelector: () => null }, __it3dPrefs: { appDefaultsOnly: only, halo: () => (only ? {} : { 'replay-bloom': 'off' }), stored: replay, set: (k, v) => { app.disk[k] = v } } }
    const route = () => { const m = /^#\/matches\/([^?]+)/.exec(app.hash); win.__it3dState = m ? { route: 'match', matchId: m[1], quality: 'standard', at: 1, match: { stage: 'ready' } } : { route: 'list', at: 1 } }
    win.location = { get hash() { return app.hash }, set hash(h) { app.hash = h; route() }, reload: () => { app.reloads++; load() } }
    win.window = win
    route()
    app.win = vm.createContext(win)
  }
  app.restart = () => { session = {}; load() }
  app.eval = async (js) => { const v = vm.runInContext(js, app.win); return v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v }
  app.replay = replay
  load()
  return app
}
const copies = []
const settle = (app, mode = 'measured') => settleSettings(app.eval, mode, { sleep: () => new Promise((r) => setTimeout(r, 1)), waitMs: 2000, keepCopy: (raw) => copies.push(raw) })
const PINS = { 'replay-3d-resolution': '1080p', 'replay-3d-fov': '104' }

test('an open applies the measuring settings and keeps the player\'s own', async () => {
  const app = fakeApp()
  const r = await settle(app)
  assert.equal(r.changed, true, r.fail)
  assert.match(r.line, /resolution 1080p, .*fov 104: AT DEFAULTS/)
  assert.deepEqual(app.replay(), PINS)
  assert.deepEqual(JSON.parse(app.disk['it3d.prefsBackup']), MINE)
  assert.equal(app.disk['other-key'], 'x')
  // A second open: no reload, and the backup is still the player's.
  assert.equal((await settle(app)).changed, false)
  assert.equal(app.reloads, 1)
  assert.deepEqual(JSON.parse(app.disk['it3d.prefsBackup']), MINE)
  // Even the apply itself, run again, never saves the measuring settings as the player's.
  assert.equal((await app.eval(applyJs())).fresh, false)
  assert.deepEqual(JSON.parse(app.disk['it3d.prefsBackup']), MINE)
})

test('ten restarts with an open after each: the player\'s settings come back every time, a change between them included', async () => {
  const app = fakeApp()
  let want = { ...MINE }
  for (let i = 0; i < 10; i++) {
    await settle(app)
    app.restart()
    assert.deepEqual(app.replay(), want, `restart ${i}`)
    assert.equal(app.disk['it3d.prefsBackup'], undefined)
    want = { ...want, 'replay-3d-fov': String(90 + i) }
    app.disk['replay-3d-fov'] = String(90 + i)
  }
})

test('--my-settings puts the player\'s own back before the match opens; keep changes nothing', async () => {
  const app = fakeApp()
  await settle(app)
  assert.match((await settle(app, 'keep')).line, /AT DEFAULTS \(left as they are\)/)
  const r = await settle(app, 'player')
  assert.match(r.line, /fov 120: NOT AT DEFAULTS .*--my-settings/)
  assert.deepEqual(app.replay(), MINE)
  assert.equal(app.disk['it3d.prefsBackup'], undefined)
  assert.equal((await settle(app, 'player')).changed, false)
})

test('beside footage: 1080p and the fov named, the player\'s look and Halo files kept, and all of it put back', async () => {
  for (const first of ['none', 'measured']) {
    const app = fakeApp()
    if (first === 'measured') await settle(app)
    const had = app.reloads
    const r = await settle(app, 'compare-108')
    assert.match(r.line, /resolution 1080p, .*fov 108: FOR A COMPARISON .*1 from Halo, 2 stored/)
    assert.equal(app.reloads - had, first === 'measured' ? 1 : 0)
    assert.deepEqual(app.replay(), { ...MINE, 'replay-3d-resolution': '1080p', 'replay-3d-fov': '108' })
    assert.deepEqual(JSON.parse(app.disk['it3d.prefsBackup']), MINE)
    assert.equal((await settle(app, 'compare-108')).changed, false)
    assert.deepEqual(JSON.parse(app.disk['it3d.prefsBackup']), MINE)
    // The next plain open measures again, and a restart is the player's own.
    assert.match((await settle(app)).line, /AT DEFAULTS$/)
    app.restart()
    assert.deepEqual(app.replay(), MINE)
  }
})

test('a page that does not keep the settings is a failure, one that cannot say them is only noted', async () => {
  const app = fakeApp()
  app.win.sessionStorage.setItem = () => {}
  const r = await settle(app)
  assert.equal(r.code, 7)
  assert.deepEqual(app.replay(), MINE, 'the page put the player\'s own back')
  app.win.__it3dPrefs = {}
  assert.match((await settle(app)).line, /SETTINGS unknown/)
})

test('restoreSource: the copy on disk never replaces settings the page has already put back', () => {
  const file = () => '{"replay-3d-fov":"108"}'
  assert.equal(restoreSource({ pageBackup: '{}', stored: PINS, only: true }, file).from, 'page')
  assert.equal(restoreSource({ pageBackup: null, stored: MINE, only: false }, file), null)
  assert.equal(restoreSource({ pageBackup: null, stored: MINE, only: true }, file), null)
  assert.equal(restoreSource({ pageBackup: null, stored: PINS, only: true }, file).from, 'file')
})

test('settingsProblems: another resolution or fov, a view still too tall, Halo files and stored settings', () => {
  const s = { only: true, halo: [], stored: PINS, view: { width: 1920, height: 1080 } }
  assert.deepEqual(settingsProblems(s), [])
  assert.match(settingsProblems({ ...s, stored: { ...PINS, 'replay-3d-resolution': 'native' } })[0], /resolution is native, not 1080p/)
  assert.match(settingsProblems({ ...s, view: { width: 2382, height: 1339 } })[0], /still draws 1339/)
  assert.match(settingsLine({ only: false, halo: [], stored: MINE, view: null }), /resolution native, 3D view not open, fov 120: NOT AT DEFAULTS \(resolution .*fov .*Halo files.*replay-sound-on=false/)
  assert.equal(recordSettings(undefined), 'settings not recorded')
})

test('openSettings passes down to the processes a command starts, and no further', () => {
  const env = {}
  assert.equal(openSettings('player', env, { pid: 10, ppid: 1 }), 'player')
  assert.equal(openSettings(null, { ...env }, { pid: 11, ppid: 10 }), 'player')
  assert.equal(openSettings(null, { ...env }, { pid: 12, ppid: 99 }), 'measured')
  assert.equal(openSettings(null, { THEATER_OPEN_SETTINGS: 'player' }, { pid: 1, ppid: 2 }), 'measured')
})

test('a move that speaks of numbers has to say whether it measures', () => {
  assert.deepEqual(registryProblems(), [])
  const e = { name: 'x', args: '', does: 'the fps of the view', letter: 'state', legacy: true }
  assert.match(registryProblems([e])[0], /say measures/)
  assert.deepEqual(registryProblems([{ ...e, measures: false }]), [])
  for (const n of ['readycheck', 'links', 'loads', 'freezes', 'profile', 'drill']) assert.equal(MOVES.find((m) => m.name === n).measures, true, n)
})

// ---- the commands themselves, against that page behind a CDP endpoint ----

async function served(app, run) {
  const server = http.createServer((q, r) => {
    const port = server.address().port
    if (q.url === '/json') return r.end(JSON.stringify([{ type: 'page', title: 'Hindsight', url: `http://127.0.0.1:${port}/`, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/ws` }]))
    if (q.url === '/api/matches') return r.end(JSON.stringify([{ matchId: MATCH }]))
    if (q.url.startsWith('/api/freezes')) return r.end('[]')
    return r.writeHead(404).end('{}')
  })
  const sockets = new Set()
  server.on('connection', (s) => { sockets.add(s); s.on('error', () => {}) })
  server.on('upgrade', (q, s) => {
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`)
    let buf = Buffer.alloc(0)
    s.on('data', async (d) => {
      buf = Buffer.concat([buf, d])
      while (buf.length >= 6) {
        const short = buf[1] & 127
        const at = short === 126 ? 4 : 2
        const len = short === 126 ? buf.readUInt16BE(2) : short
        if (buf.length < at + 4 + len) return
        const body = Buffer.from(buf.subarray(at + 4, at + 4 + len)).map((b, i) => b ^ buf[at + (i % 4)])
        const text = (buf[0] & 15) === 1 ? body.toString() : null
        buf = buf.subarray(at + 4 + len)
        if (!text) continue
        const m = JSON.parse(text)
        const out = Buffer.from(JSON.stringify({ id: m.id, result: m.method === 'Runtime.evaluate' ? { result: { value: await app.eval(m.params.expression) } } : {} }))
        s.write(Buffer.concat([out.length < 126 ? Buffer.from([0x81, out.length]) : Buffer.from([0x81, 126, out.length >> 8, out.length & 255]), out]))
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try { return await run(server.address().port) } finally { for (const s of sockets) s.destroy(); server.close() }
}
function tool(port, file, args, lock = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theater-settings-'))
  if (lock) fs.writeFileSync(path.join(dir, 'heavy.json'), JSON.stringify(lock))
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [new URL(file, import.meta.url).pathname.slice(1), ...args, '--port', String(port), '--server', `http://127.0.0.1:${port}`, '--data', dir], { windowsHide: true, env: { ...process.env, TEMP: dir, TMP: dir, THEATER_LANE: 'test', THEATER_HEAVY_TEST: path.join(dir, 'heavy.json') } })
    let out = ''
    for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { out += d })
    c.on('close', (code) => resolve({ code, out }))
  })
}

test('a measuring move refuses at the player\'s settings; an open fixes them; then it runs', () => {
  const app = fakeApp()
  return served(app, async (port) => {
    const no = await tool(port, '../theater.mjs', ['freezes'])
    assert.equal(no.code, 7, no.out)
    assert.match(no.out, /NOT AT DEFAULTS[^]*Run: node tools\/theater\.mjs defaults on --resolution 1080p/)
    const asIs = await tool(port, '../theater.mjs', ['freezes', '--current-settings'])
    assert.equal(asIs.code, 0, asIs.out)
    assert.match(asIs.out, /NOT AT DEFAULTS .*\(--current-settings\)/)
    const open = await tool(port, '../open-match.mjs', [MATCH])
    assert.equal(open.code, 0, open.out)
    assert.match(open.out, /AT DEFAULTS, applied now[^]*SETTINGS resolution 1080p[^]*READY/)
    assert.equal(app.hash, `#/matches/${MATCH}?quality=standard`)
    const yes = await tool(port, '../theater.mjs', ['freezes'])
    assert.equal(yes.code, 0, yes.out)
    const mine = await tool(port, '../theater.mjs', ['open', MATCH, '--my-settings'])
    assert.equal(mine.code, 0, mine.out)
    assert.match(mine.out, /--my-settings: the player's own/)
    assert.deepEqual(app.replay(), MINE)
    // The note a clip ends with is no measurement: it runs on the player's settings too.
    assert.doesNotMatch((await tool(port, '../theater.mjs', ['links', '--brief'])).out, /measures only/)
  })
})

test('an open keeps an address that already holds more than the match', () => {
  const app = fakeApp()
  const hash = `#/matches/${MATCH}?extra=1&quality=standard`
  app.win.location.hash = hash
  return served(app, async (port) => {
    const r = await tool(port, '../open-match.mjs', [MATCH])
    assert.equal(r.code, 0, r.out)
    assert.equal(app.reloads, 1)
    assert.equal(app.hash, hash)
  })
})

test('defaults on, and an open, refused by the heavy-job lock have changed nothing', { skip: process.platform !== 'win32' || onRig(import.meta.dirname) }, () => {
  const app = fakeApp()
  const held = { token: 't', lane: 'another', what: 'check', pid: process.pid, start: null, since: new Date().toISOString() }
  return served(app, async (port) => {
    for (const [file, args] of [['../theater.mjs', ['defaults', 'on']], ['../open-match.mjs', [MATCH]]]) {
      const r = await tool(port, file, args, held)
      assert.equal(r.code, 10, r.out)
      assert.match(r.out, /another: check/)
    }
    assert.equal(app.reloads, 0)
    assert.deepEqual(app.replay(), MINE)
    assert.equal(app.disk['it3d.prefsBackup'], undefined)
  })
})
