// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// fakePage.mjs — for tests: a page that keeps its storage as the app's does, behind a CDP endpoint,
// and the tools run against it as child processes on a heavy-job lock of their own.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { slotFile, writeSlot } from './slotLib.mjs'

export const MINE = { 'replay-3d-fov': '120', 'replay-sound-on': 'false', 'replay-texture-quality': 'high' }
export const MATCH = 'f9a8ab62-99e9-49c6-88d8-036816ba9b0a'

/** The app's page: `disk` outlives a restart, the session storage only a reload. */
export function fakeApp(stored = MINE) {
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
export async function served(app, run) {
  const server = http.createServer((q, r) => {
    const port = server.address().port
    if (q.url === '/json') return r.end(JSON.stringify([{ type: 'page', title: 'Hindsight', url: `http://127.0.0.1:${port}/`, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/ws` }]))
    if (q.url === '/api/matches') return r.end(JSON.stringify([{ matchId: MATCH }]))
    if (q.url.startsWith('/api/freezes')) return r.end('[]')
    if (q.url.startsWith('/api/')) return r.end(JSON.stringify([{ id: MATCH }]))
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
        const out = Buffer.from(JSON.stringify({ id: m.id, result: m.method === 'Page.reload' || m.method === 'Page.navigate' ? (app.win.location.reload(), {}) : m.method === 'Runtime.evaluate' ? { result: { value: await app.eval(m.params.expression) } } : {} }))
        s.write(Buffer.concat([out.length < 126 ? Buffer.from([0x81, out.length]) : Buffer.from([0x81, 126, out.length >> 8, out.length & 255]), out]))
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try { return await run(server.address().port) } finally { for (const s of sockets) s.destroy(); server.close() }
}
/** Runs a tool against the fake page on its own data folder, lock and app slot (<slot>: the record in it). */
export function tool(port, file, args, lock = null, slot = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theater-settings-'))
  if (lock) fs.writeFileSync(path.join(dir, 'heavy.json'), JSON.stringify(lock))
  if (slot) writeSlot(slotFile(dir), slot)
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [new URL(file, import.meta.url).pathname.slice(1), ...args, '--port', String(port), '--server', `http://127.0.0.1:${port}`, '--data', dir], { windowsHide: true, env: { ...process.env, TEMP: dir, TMP: dir, THEATER_LANE: 'test', THEATER_SLOT_TEST: dir, THEATER_HEAVY_TEST: path.join(dir, 'heavy.json') } })
    let out = ''
    for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { out += d })
    c.on('close', (code) => {
      // The folder is this run's alone: every run left one behind in the temp folder before (2,289 on one PC).
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* still held by a child: the test's answer stands */ }
      resolve({ code, out })
    })
  })
}
