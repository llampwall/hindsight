// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { aliveAt, decodeProgressLine, decodeStartLine, decodeWaits, eventLine, findLines, parseFindArgs, revisionNote, rosterRows, trackPosAt } from './findLib.mjs'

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
