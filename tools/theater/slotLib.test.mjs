// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { addMark, EMPTY_SLOT, gateOf, giveSlot, holderOf, markAt, markFile, pidAlive, readMarks, slotGate, slotFile, startOf, takeSlot, writeSlot } from './slotLib.mjs'
import { whoLine } from './moves/slotMoves.mjs'

const alive = (pid) => pid === 100
const now = '2026-12-21T09:00:00.000Z'

test('take, a refused take, a steal kept in history, give', () => {
  const a = takeSlot(EMPTY_SLOT, { lane: 'A', pid: 100, note: 'look', now }, alive)
  assert.equal(a.slot.lane, 'A')
  const b = takeSlot(a.slot, { lane: 'B', pid: 100, now }, alive)
  assert.match(b.error, /held by lane A since 2026-12-21T09:00:00.000Z \(app pid 100; look\)/)
  const s = takeSlot(a.slot, { lane: 'B', pid: 100, steal: 'A went quiet', now }, alive)
  assert.equal(s.slot.lane, 'B')
  assert.deepEqual(s.slot.history.at(-1), { at: now, lane: 'B', what: 'steal', from: 'A', reason: 'A went quiet' })
  assert.match(giveSlot(s.slot, 'A', {}, alive).error, /held by lane B/)
  const g = giveSlot(s.slot, 'B', { now }, alive)
  assert.equal(holderOf(g.slot, alive), null)
  assert.equal(g.slot.history.length, 3)
  assert.match(takeSlot(EMPTY_SLOT, { lane: null }).error, /a lane is needed/)
})

test('a holder whose app is gone holds nothing', () => {
  const s = takeSlot(EMPTY_SLOT, { lane: 'A', pid: 200, now }, alive).slot
  assert.equal(holderOf(s, alive), null)
  assert.equal(takeSlot(s, { lane: 'B', pid: 100, now }, alive).slot.lane, 'B')
})

test('a holder whose PID went to another process holds nothing', () => {
  const start = '2026-12-21T01:00:00.1234560-08:00'
  const reads = (at) => (pid, s) => pidAlive(pid, s, () => at)
  const s = takeSlot(EMPTY_SLOT, { lane: 'A', pid: process.pid, start, now }, () => true).slot
  assert.equal(s.start, start)
  assert.equal(holderOf(s, reads('2026-12-21T01:00:00.1234567-08:00')).lane, 'A')
  assert.equal(holderOf(s, reads('2026-12-21T01:07:00.0000000-08:00')), null)
  assert.match(gateOf(s, 'B', reads('2026-12-21T01:07:00.0000000-08:00')).warn, /^WARN nobody holds/)
  // An unreadable start, and a record from before starts were kept, go by the PID.
  assert.equal(holderOf(s, reads(null)).lane, 'A')
  const { start: _, ...old } = s
  assert.equal(holderOf(old, (pid, st) => pidAlive(pid, st, () => assert.fail('nothing to compare'))).lane, 'A')
  assert.deepEqual(gateOf(s, 'A', (pid, st) => pidAlive(pid, st, () => assert.fail('the holder pays no read'))), {})
})

test('startOf reads this process, and nothing for a gone one', { skip: !!spawnSync('pwsh', ['-v'], { windowsHide: true }).error && 'no pwsh here' }, () => {
  const at = Date.parse(startOf(process.pid))
  assert.ok(Math.abs(at - (Date.now() - process.uptime() * 1000)) < 1500, String(at))
  assert.equal(startOf(spawnSync(process.execPath, ['-e', '']).pid), null)
})

test('gateOf: 9 for another lane, a warning for nobody, quiet for the holder', () => {
  const s = takeSlot(EMPTY_SLOT, { lane: 'A', pid: 100, now }, alive).slot
  assert.equal(gateOf(s, 'B', alive).code, 9)
  assert.match(gateOf(s, null, alive).line, /THEATER_LANE/)
  assert.deepEqual(gateOf(s, 'A', alive), {})
  assert.match(gateOf(EMPTY_SLOT, 'A', alive).warn, /^WARN nobody holds/)
})

test('slotGate: exits 9 naming the holder, else writes the move mark', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'slotgate-'))
  writeSlot(slotFile(data), takeSlot(EMPTY_SLOT, { lane: 'A', pid: 100, now }, alive).slot)
  const lines = []
  let code = null
  slotGate({ data, entry: { name: 'look', drives: true }, lane: 'B', args: ['player:x'], alive, log: (l) => lines.push(l), exit: (c) => { code = c } })
  assert.equal(code, 9)
  assert.match(lines[0], /^FAIL the app slot is held by lane A/)
  slotGate({ data, entry: { name: 'look', drives: true }, lane: 'A', args: ['player:x'], alive, log: (l) => lines.push(l), exit: (c) => { code = c } })
  assert.equal(readMarks(markFile(data)).last.move, 'look')
  assert.equal(readMarks(markFile(data)).last.args, 'player:x')
  slotGate({ data, entry: { name: 'events' }, lane: 'B', args: [], alive, log: (l) => lines.push(l), exit: () => assert.fail('a read-only move never checks') })
})

test('markAt: the mark that was the latest at a time', () => {
  let m = { last: null, recent: [] }
  m = addMark(m, { move: 'seek', at: '2026-12-21T09:00:00.000Z' })
  m = addMark(m, { move: 'play', at: '2026-12-21T09:00:10.000Z' })
  assert.equal(markAt(m, Date.parse('2026-12-21T09:00:05.000Z')).move, 'seek')
  assert.equal(markAt(m, Date.parse('2026-12-21T09:01:00.000Z')).move, 'play')
  assert.equal(markAt(m, Date.parse('2026-12-21T08:00:00.000Z')), null)
})

test('whoLine: one app, its ports, build, match and holder', () => {
  const line = whoLine({ pid: 7, exe: 'C:\\x\\hindsight.exe', start: 's', priority: 'BelowNormal', devPorts: [9333], serverPorts: [8177], build: { commit: 'abc', exe: 'ff', from: 'server' }, page: { route: 'match', matchId: 'm1', match: { stage: 'ready' } }, holder: { lane: 'A', since: 't', pid: 7, note: null } })
  assert.equal(line, 'pid 7  BelowNormal  started s  cdp 9333 server 8177  commit abc exe ff  match m1  held by lane A since t (app pid 7)\n    C:\\x\\hindsight.exe')
})

test('takeSlot refuses a flag in the lane\'s place (slot take --lane lane-a)', () => {
  const r = takeSlot(EMPTY_SLOT, { lane: '--lane' }, () => false)
  assert.match(r.error, /"--lane" is a flag, not a lane/)
})

test('compare --list reads its index while another lane holds the app', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'slotlist-'))
  writeSlot(slotFile(data), { ...EMPTY_SLOT, lane: 'A', since: new Date().toISOString() })
  const tool = fileURLToPath(new URL('../theater.mjs', import.meta.url))
  const run = (...a) => spawnSync(process.execPath, [tool, ...a, '--data', data], { encoding: 'utf8', windowsHide: true, env: { ...process.env, THEATER_LANE: 'B' } })
  const list = run('compare', '--list')
  assert.equal(list.status, 0, list.stdout + list.stderr)
  assert.match(list.stdout, /weapon\.br75-hip/)
  assert.equal(run('compare', 'weapon.br75-hip').status, 9)
})
