// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { atPath, buildArgv, controlVerb, freePort, lentPorts, LOCAL_PORTS, rigFrom, rigInstallTarget, rigNameOf, rigPlan, rigState, stateLine, stateOf, THROUGH_TUNNEL, tunnelArgs, wsUrlAt } from './rigLib.mjs'
import { cardRefusal, swapScript } from './rigMoves.mjs'
import { MOVES } from './registry.mjs'
import { slotFile, markFile } from './slotLib.mjs'
import { backupFile } from './defaultsLib.mjs'

const CONTROL = { start: ['rigctl', 'start', 'box', 'hindsight'], stop: ['rigctl', 'stop', 'box', 'hindsight'], status: ['rigctl', 'status', '--json'], row: 'machines[id=box].services[id=hindsight]', state: 'status' }
const RIGS = JSON.stringify({ rigs: { box: { ssh: 'user@box', control: CONTROL }, bad: { ssh: 'x', control: { start: 'rigctl start' } } } })

test('the rig name: --rig, then $env:THEATER_RIG; local and empty mean this PC', () => {
  assert.equal(rigNameOf('box', {}), 'box')
  assert.equal(rigNameOf(null, { THEATER_RIG: 'box' }), 'box')
  assert.equal(rigNameOf('local', { THEATER_RIG: 'box' }), null)
  assert.equal(rigNameOf(null, {}), null)
})

test('install on a rig: install <exe> and install --exe <exe> are the same; another word is a ref', () => {
  const opts = { exists: (f) => f === 'builds/app', resolve: (f) => `/abs/${f}` }
  assert.deepEqual(rigInstallTarget(['dist/hindsight.exe'], opts), { exe: '/abs/dist/hindsight.exe', ref: null })
  assert.deepEqual(rigInstallTarget(['--exe', 'dist/hindsight.exe'], opts), { exe: '/abs/dist/hindsight.exe', ref: null })
  assert.deepEqual(rigInstallTarget(['builds/app'], opts), { exe: '/abs/builds/app', ref: null })
  assert.deepEqual(rigInstallTarget(['--force', 'main'], opts), { exe: null, ref: 'main' })
  assert.deepEqual(rigInstallTarget([], opts), { exe: null, ref: null })
  assert.match(rigInstallTarget(['--exe'], opts).error, /needs the local exe/)
})

test('a rig from the private file: defaults for the ports, missing fields and unknown names named', () => {
  assert.deepEqual(rigFrom(RIGS, 'box').rig, { name: 'box', devtoolsPort: 9333, serverPort: 8177, ssh: 'user@box', control: { okExit: 0, running: ['running'], stopped: ['stopped'], show: [], ...CONTROL } })
  assert.match(rigFrom(RIGS, 'bad').error, /lacks control\.start \(an argument array\), control\.stop .*control\.status .*control\.state or control\.stateRegex/)
  assert.match(rigFrom(RIGS, 'nope').error, /no rig named "nope".*box, bad/)
  assert.match(rigFrom('{', 'box').error, /not readable JSON/)
})

test('every move the brief names for a rig runs on one; the local-only ones refuse by name; unknown moves refuse', () => {
  const mustRun = ['who', 'state', 'open', 'find', 'events', 'roster', 'alive', 'pov', 'view', 'seek', 'play', 'pause', 'look', 'shot', 'clip', 'compare', 'layers', 'layer', 'slot', 'close', 'loads', 'freezes', 'links', 'launch', 'install', 'trails', 'fight']
  for (const m of mustRun) assert.ok(!rigPlan(m).refuse, `${m} runs on a rig`)
  for (const m of ['priority', 'autoexport', 'readycheck']) assert.ok(rigPlan(m).refuse, `${m} refuses`)
  assert.match(rigPlan('some-new-move').refuse, /not checked on a rig/)
  assert.equal(rigPlan('close').tunnel, false)
  assert.equal(rigPlan('look').tunnel, true)
  // Every name the plan lists is a real move of this checkout (no stale names), feature moves aside.
  const names = new Set(MOVES.map((e) => e.name))
  for (const m of THROUGH_TUNNEL) if (!['sight', 'trails', 'fight', 'crowd', 'flagpath', 'hover', 'menu', 'scoreboard-tip', 'altclick', 'runs', 'open-clip', 'compare-runs'].includes(m)) assert.ok(names.has(m), `${m} is a move`)
})

test('the tunnel never listens on the local app ports and forwards both rig ports', () => {
  const rig = { name: 'box', ssh: 'box-alias', devtoolsPort: 9333, serverPort: 8177 }
  const a = tunnelArgs(rig, 50001, 50002)
  assert.ok(a.includes('127.0.0.1:50001:127.0.0.1:9333') && a.includes('127.0.0.1:50002:127.0.0.1:8177'))
  assert.equal(a.at(-1), 'box-alias')
  assert.ok(a.includes('ExitOnForwardFailure=yes') && a.includes('BatchMode=yes'))
  assert.throws(() => tunnelArgs(rig, 9333, 50002), /never listens/)
})

test('a free port is never one of the local app ports', async () => {
  const p = await freePort()
  assert.ok(Number.isInteger(p) && !LOCAL_PORTS.includes(p))
})

test('lent ports and websocket URLs aimed at the tunnel', () => {
  assert.deepEqual(lentPorts({ THEATER_RIG_PORTS: '51000,51001' }), { dev: 51000, server: 51001 })
  assert.equal(lentPorts({}), null)
  assert.equal(wsUrlAt('ws://127.0.0.1:9333/devtools/page/AB', 51000), 'ws://127.0.0.1:51000/devtools/page/AB')
  assert.equal(wsUrlAt('ws://localhost:9333/devtools/page/AB', 51000), 'ws://127.0.0.1:51000/devtools/page/AB')
  assert.equal(wsUrlAt('ws://127.0.0.1:9333/x', 9333), 'ws://127.0.0.1:9333/x')
})

test('the slot, the marks and the settings backup are per target', () => {
  const d = path.join(os.tmpdir(), 'd')
  assert.equal(slotFile(d, null), path.join(d, 'logs', 'slot.json'))
  assert.equal(slotFile(d, 'box'), path.join(d, 'logs', 'slot-box.json'))
  assert.equal(markFile(d, 'box'), path.join(d, 'logs', 'mark-box.json'))
  assert.notEqual(backupFile('box'), backupFile(null))
})

test('a JSON path: keys, indexes and [field=value] selectors, compared as text', () => {
  const j = { machines: [{ id: 'box', gpu: { gpus: [{ index: 0, free_gb: 2 }, { index: 1, free_gb: 23.8 }] }, services: [{ id: 'hindsight', status: 'running', pid: 7 }] }] }
  assert.equal(atPath(j, 'machines[id=box].services[id=hindsight].status'), 'running')
  assert.equal(atPath(j, 'machines[0].gpu.gpus[index=1].free_gb'), 23.8)
  assert.equal(atPath(j, ''), j)
  assert.equal(atPath(j, 'machines[id=other].services'), undefined)
  assert.equal(atPath(j, 'nope.deeper'), undefined)
})

test('the state, the show fields and the card from a status answer; a regex form too', () => {
  const rig = rigFrom(JSON.stringify({ rigs: { box: { ssh: 'user@box', control: { ...CONTROL, show: ['pid', 'detail'], stopped: ['stopped', 'errored'], card: { path: 'machines[id=box].gpu.gpus[index=1]', free: 'free_gb', need: 6 } } } } }), 'box').rig
  const answer = (status, free) => JSON.stringify({ machines: [{ id: 'box', gpu: { gpus: [{ index: 1, free_gb: free }] }, services: [{ id: 'hindsight', status, pid: status === 'running' ? 42 : null, detail: 'port 8177' }] }] })
  const up = stateOf(rig, answer('running', 17.8))
  assert.deepEqual([up.state, up.running, up.stopped, up.card], ['running', true, false, { free: 17.8, need: 6, ok: true }])
  assert.equal(stateLine(rig, up), 'rig box: running; pid 42; detail port 8177; card 17.8 free of 6 needed')
  const errored = stateOf(rig, answer('errored', 1.8))
  assert.ok(errored.stopped && !errored.running && !errored.card.ok)
  assert.match(cardRefusal(rig, errored), /not free: 1\.8 free, 6 needed/)
  assert.equal(cardRefusal(rig, up), null)
  assert.match(stateOf(rig, 'not json').error, /not JSON/)
  assert.match(stateOf(rig, JSON.stringify({ machines: [] })).error, /nothing at machines\[id=box\]/)
  const rx = rigFrom(JSON.stringify({ rigs: { box: { ssh: 'h', control: { start: ['a'], stop: ['b'], status: ['c'], stateRegex: '^state: (\\w+)$' } } } }), 'box').rig
  assert.equal(stateOf(rx, 'service hindsight\nstate: stopped\n').stopped, true)
  assert.match(stateOf(rx, 'nothing here').error, /names no state/)
})

test('a rig entry\'s control commands run as written, hidden, and their answers are read (a fake command that echoes)', async () => {
  const node = process.execPath
  const echo = (text, code = 0) => [node, '-e', `process.stdout.write(${JSON.stringify(text)}); process.exit(${code})`]
  const status = JSON.stringify({ app: { state: 'running', pid: 9 } })
  const rig = rigFrom(JSON.stringify({ rigs: { box: { ssh: 'user@box', control: { start: echo('started hindsight'), stop: echo('refused: busy', 3), status: echo(status), row: 'app', state: 'state', show: ['pid'] } } } }), 'box').rig
  const lines = []
  const started = controlVerb('start', rig, { log: (l) => lines.push(l) })
  assert.ok(started.ok && started.code === 0)
  assert.equal(lines[1], 'control: started hindsight')
  assert.match(lines[0], /^control: .*node.* -e /)
  const stopped = controlVerb('stop', rig, { log: () => {} })
  assert.deepEqual([stopped.ok, stopped.code, stopped.out], [false, 3, 'refused: busy'])
  const s = rigState(rig)
  assert.equal(stateLine(rig, s), 'rig box: running; pid 9')
  // Every run is hidden and never detached.
  const seen = []
  controlVerb('start', rig, { log: () => {}, run: (cmd, args, opts) => { seen.push({ cmd, args, opts }); return { status: 0, stdout: 'ok' } } })
  assert.equal(seen[0].cmd, node)
  assert.ok(seen[0].opts.windowsHide === true && !seen[0].opts.detached && !seen[0].opts.shell)
})

test('the build command\'s placeholders and the install swap script', () => {
  const rig = rigFrom(JSON.stringify({ rigs: { box: { ssh: 'h', control: { ...CONTROL, build: ['pwsh', '-File', 'build.ps1', '{repo}', '{ref}', '-ResultFile', '{result}'] } } } }), 'box').rig
  assert.deepEqual(buildArgv(rig, { repo: 'R', ref: 'main', result: 'out.json' }), ['pwsh', '-File', 'build.ps1', 'R', 'main', '-ResultFile', 'out.json'])
  const s = swapScript("C:\\apps\\it's\\hindsight.exe")
  assert.match(s, /\[IO\.File\]::Replace\('C:\\apps\\it''s\\hindsight\.exe\.new', 'C:\\apps\\it''s\\hindsight\.exe', 'C:\\apps\\it''s\\hindsight\.exe~'\)/)
})
test('theater.mjs: a refused move exits 11 by name before reading any rigs file; an unknown rig exits 1 before any tunnel', () => {
  const tool = fileURLToPath(new URL('../theater.mjs', import.meta.url))
  const file = path.join(os.tmpdir(), `theater-rigs-test-${process.pid}.json`)
  const env = { ...process.env, THEATER_NESTED: '1', THEATER_RIGS_FILE: file }
  try {
    const p = spawnSync(process.execPath, [tool, 'priority', 'below', '--rig', 'box'], { windowsHide: true, encoding: 'utf8', env, timeout: 20000 })
    assert.equal(p.status, 11)
    assert.match(p.stdout, /RIG REFUSED priority on rig box/)
    fs.writeFileSync(file, RIGS)
    const u = spawnSync(process.execPath, [tool, 'seek', '1', '--rig', 'nope'], { windowsHide: true, encoding: 'utf8', env, timeout: 20000 })
    assert.equal(u.status, 1)
    assert.match(u.stdout, /no rig named "nope"/)
  } finally { try { fs.unlinkSync(file) } catch {} }
})
