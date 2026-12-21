// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/state.test.mjs — `state` answers from the app's own server (node --test): against a fake
// server whose GET /api/system names the PID, readState makes no process-table read and answers
// in well under half a second; against one without the PID it falls back to the read. The test
// prints the time of both: the fallback with the real read is the old `state` (about 3.3 s on
// the drill), the server answer the new one.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { readState } from './state.mjs'
import { readProcesses } from '../procs.mjs'

/** A fake app server: /api/system with or without a pid, /api/diagnostics. */
async function fakeServer({ pid }) {
  const s = http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.url === '/api/system') return send(200, { nvidiaDriverOld: null, build: { version: '0.2.0', commit: 'abc1234', exe: 'ffee' }, ...(pid ? { pid } : {}) })
    if (req.url === '/api/diagnostics') return send(200, { enabled: true })
    if (req.url?.startsWith('/api/load-reports')) return send(200, [])
    send(404, {})
  })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${s.address().port}`, close: () => new Promise((r) => s.close(r)) }
}

// A fake page connection: the page read state evaluates.
const cdp = { evaluate: async () => ({ hash: '#/matches/m1', root: 1, state: { route: 'match', matchId: 'm1', match: { stage: 'ready' } }, now: { seconds: 1, frame: 30, playing: false, speed: 1 }, pov: { camera: 'free', followed: null, name: null, view: '3d', map: 'Live Fire', exposure: { exposure: 0.277, ribbon: 6.96 } }, layers: [] }) }

test('state --json reads the PID and build from /api/system with no process read, well under 500 ms', async (t) => {
  const srv = await fakeServer({ pid: 4242 })
  let reads = 0
  try {
    const t0 = performance.now()
    const rec = await readState({ port: 9333, server: srv.url }, cdp, { readProcs: () => { reads++; return { error: 'not called' } } })
    const ms = performance.now() - t0
    t.diagnostic(`after: state from the server in ${ms.toFixed(0)} ms`)
    assert.equal(reads, 0)
    assert.equal(rec.pid, 4242)
    assert.equal(rec.build.commit, 'abc1234')
    assert.equal(rec.build.from, 'server')
    assert.deepEqual(rec.exposure, { exposure: 0.277, ribbon: 6.96 })
    assert.ok(ms < 500, `took ${ms} ms`)
  } finally { await srv.close() }
})

test('a server without the PID falls back to the process read (the old path, timed with the real read)', async (t) => {
  const srv = await fakeServer({ pid: null })
  try {
    let reads = 0
    const rec = await readState({ port: 9333, server: srv.url }, cdp, { readProcs: () => { reads++; return { procs: [{ pid: 7, ppid: 1, name: 'hindsight.exe' }, { pid: 8, ppid: 7, name: 'msedgewebview2.exe' }], hosts: [{ pid: 7, exe: 'x', start: 's', priority: 'BelowNormal' }], listens: [{ port: 9333, pid: 8 }] } } })
    assert.equal(reads, 1)
    assert.equal(rec.pid, 7)
    const t0 = performance.now()
    await readState({ port: 9333, server: srv.url }, cdp, { readProcs: readProcesses })
    t.diagnostic(`before: state with the real process read in ${(performance.now() - t0).toFixed(0)} ms`)
  } finally { await srv.close() }
})
