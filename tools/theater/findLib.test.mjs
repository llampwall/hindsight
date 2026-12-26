// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { aliveAt, decodeProgressLine, decodeStartLine, decodeWaits, eventLine, findLines, parseFindArgs, revisionNote, rosterRows, takeWait, trackPosAt, waitForAnswer } from './findLib.mjs'

test('events lines: a span names its end and length, a kill its weapon', () => {
  assert.equal(eventLine({ id: 'stance/3', kind: 'stance', type: 'crouch', ms: 10000, facts: { endMs: 14250 }, actor: { gamertag: 'A' } }),
    '   10.00 s - 14.25 s (4.25 s)  stance crouch  A  [stance/3]')
  assert.equal(eventLine({ id: 'kill/1/2/0', kind: 'kill', ms: 412869, weapon: 'hinf_br75', facts: { weapon_label: 'BR75', headshot: true }, actor: { gamertag: 'A' }, target: { gamertag: 'B' } }),
    '  412.87 s  kill weapon hinf_br75 "BR75" headshot  A > B  [kill/1/2/0]')
  // A kill the ledger names no weapon for prints none; a shot typed by its weapon prints it once.
  assert.equal(eventLine({ id: 'kill/x', kind: 'kill', ms: 1000, facts: {} }), '    1.00 s  kill    [kill/x]')
  assert.equal(eventLine({ id: 'shot/1', kind: 'shot', ms: 500, type: 'hinf_br75', weapon: 'hinf_br75', pos: { x: 1, y: 2, z: 3 } }), '    0.50 s  shot hinf_br75   at (1, 2, 3)  [shot/1]')
  assert.equal(eventLine({ id: 'shot/2', kind: 'shot', ms: 500, weapon: 'hinf_br75' }), '    0.50 s  shot hinf_br75    [shot/2]')
})

test('events lines: a shot with an offset prints its own time to the ms and names its step', () => {
  assert.equal(eventLine({ id: 'shot/12', kind: 'shot', ms: 196020, type: 'hinf_br75', weapon: 'hinf_br75', facts: { offsetMs: 11 }, actor: { gamertag: 'A' } }),
    ' 196.031 s  shot hinf_br75 step 196.020  A  [shot/12]')
  // An offset of 0 is the step itself, still to the ms.
  assert.equal(eventLine({ id: 'shot/3', kind: 'shot', ms: 500, facts: { offsetMs: 0 } }), '   0.500 s  shot step 0.500    [shot/3]')
  // Another kind carrying an offsetMs fact prints its ms as before.
  assert.equal(eventLine({ id: 'kill/y', kind: 'kill', ms: 1000, facts: { offsetMs: 7 } }), '    1.00 s  kill    [kill/y]')
})

test('decode waits: the start line, progress lines and the find row note', () => {
  assert.equal(decodeWaits({ state: 'outdated' }), true)
  assert.equal(decodeWaits({ state: 'current' }), false)
  assert.equal(decodeWaits(null), false)
  assert.equal(decodeStartLine('m1', { state: 'outdated' }), 're-decoding m1 (document from an older decoder revision); this takes a while')
  assert.match(decodeStartLine('m1', { state: 'undecoded' }), /^decoding m1 /)
  assert.equal(decodeProgressLine({ state: 'decoding', pct: 0.42, step: 'decoding', docRevision: 141, revision: 142 }, 12400), '  decoding 42% (decoding), rev 141 -> 142, 12 s')
  assert.match(decodeProgressLine({ state: 'queued', queuePosition: 2, revision: 142 }, 5000), /^ {2}queued for the decoder \(position 2\)/)
  assert.match(decodeProgressLine(null, 8000), /no decode progress/)
  assert.match(revisionNote({ decoded: true, docRevision: 141 }, 142), /rev 141 behind 142/)
  assert.equal(revisionNote({ decoded: true, docRevision: 142 }, 142), '')
  assert.match(revisionNote({ decoded: false }, 142), /not decoded/)
})

test('find words: k=v, unquoted values continue, bare arena/btb, unknown keys refused', () => {
  const p = parseFindArgs(['map=live', 'fire', 'weapon=br', 'arena']).params
  assert.equal(p.get('map'), 'live fire')
  assert.equal(p.get('weapon'), 'br')
  assert.equal(p.get('arena'), 'arena')
  assert.match(parseFindArgs(['color=red']).error, /unknown filter color=/)
  assert.match(parseFindArgs([]).error, /needs a filter/)
  assert.match(parseFindArgs(['fire']).error, /k=v/)
})

test('find lines: hits exit 0 with what matched, none exits 3', () => {
  const body = { scanned: 2, total: 1, matches: [{ matchId: 'a1', map: 'Live Fire', mode: 'Arena:Slayer', format: 'arena', date: '2026-01-01T00:00:00Z', decoded: true, matched: { players: [{ gamertag: 'P', team: 0 }] } }] }
  const r = findLines(body)
  assert.equal(r.code, 0)
  assert.ok(r.lines.some((l) => l.includes('players P t0')))
  const none = findLines({ scanned: 2, total: 0, matches: [] })
  assert.equal(none.code, 3)
  assert.equal(none.lines.at(-1), 'none')
})

test('roster: weapons from kills, alive spans from spawns; alive at an instant', () => {
  const summary = { players: [{ gamertag: 'A', xuid: '1', team: 0 }, { gamertag: 'B', xuid: '2', team: 1 }] }
  const events = [
    { kind: 'spawn', ms: 0, actor: { xuid: '1' }, facts: { endMs: 5000 } },
    { kind: 'kill', ms: 1000, actor: { xuid: '1' }, weapon: 'hinf_br75' },
    { kind: 'spawn', ms: 7000, actor: { xuid: '1' }, facts: { endMs: 9000 } },
    { kind: 'spawn', ms: 0, actor: { xuid: '2' }, facts: { endMs: 1000 } },
  ]
  const rows = rosterRows(summary, events)
  assert.deepEqual(rows[0].weapons, { hinf_br75: 1 })
  assert.deepEqual(rows[0].spans, [[0, 5000], [7000, 9000]])
  assert.equal(aliveAt(events, 6000).length, 0)
  assert.equal(aliveAt(events, 800).length, 2)
  assert.deepEqual(trackPosAt({ points: [{ t: 0, x: 1, y: 2 }, { t: 10, x: 3, y: 4, z: 5 }] }, 12), { x: 3, y: 4, z: 5 })
  assert.equal(trackPosAt({ points: [{ t: 5, x: 1, y: 2 }] }, 1), null)
})

test('roster waits on a busy server, says what it waits on every tick, and gives up naming the request and the limit', async () => {
  const lines = []
  const log = (l) => lines.push(l)
  const what = 'GET /api/find?id=<matchId>&limit=1'
  // Answers after two ticks: the answer comes back, with a waiting line per tick.
  const slow = await waitForAnswer({ what, limitMs: 200, tickMs: 5, log, ask: () => new Promise((ok) => setTimeout(() => ok({ status: 200, body: { matches: [] } }), 14)) })
  assert.equal(slow.status, 200)
  assert.ok(lines.length >= 1 && lines.every((l) => l.startsWith(`waiting on ${what}: `) && / of 0\.20 s$/.test(l)), lines.join(' / '))
  // A 202 (index rebuilding) is asked again; the second ask answers.
  lines.length = 0
  let asks = 0
  const busy = await waitForAnswer({ what, limitMs: 200, tickMs: 2, log, ask: async () => (++asks === 1 ? { status: 202, body: {} } : { status: 200, body: {} }) })
  assert.deepEqual([busy.status, asks], [200, 2])
  assert.match(lines[0], /answered 202 \(the match index is being rebuilt\): asking again/)
  // Never answers: exit 4 naming the request and the limit.
  const never = await waitForAnswer({ what, limitMs: 20, tickMs: 5, log: () => {}, ask: () => new Promise(() => {}) })
  assert.equal(never.code, 4)
  assert.match(never.error, /^no answer to GET \/api\/find\?id=<matchId>&limit=1 within 0\.02 s .*--wait <s>/)
  // The ask's own timeout ends the wait the same way; a dead server is exit 5 at once.
  const timedOut = await waitForAnswer({ what, limitMs: 20, tickMs: 50, log: () => {}, ask: async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }) } })
  assert.equal(timedOut.code, 4)
  const dead = await waitForAnswer({ what, limitMs: 20, tickMs: 5, log: () => {}, ask: async () => { throw new Error('ECONNREFUSED') } })
  assert.deepEqual([dead.code, /no app server answers .*ECONNREFUSED/.test(dead.error)], [5, true])
})

test('roster --wait takes seconds, 90 by default', () => {
  assert.deepEqual(takeWait(['m1']), { argv: ['m1'], waitS: 90 })
  assert.deepEqual(takeWait(['m1', '--wait', '30']), { argv: ['m1'], waitS: 30 })
  assert.match(takeWait(['m1', '--wait', 'x']).error, /--wait takes seconds/)
  assert.match(takeWait(['m1', '--wait']).error, /not nothing/)
})
