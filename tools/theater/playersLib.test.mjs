// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aliveRowsJs, drillPlayers, liveMoment, livesJs, loadRoster, markAlive, parseTeamSlot, resolvePlayerIn, resolvePlayerOnPage, rosterFromLedger, rosterLine } from './playersLib.mjs'

// A fake ledger: two teams, slots out of order, a gamertag only on a later event, a score event
// with a team and no xuid.
const LEDGER = {
  events: [
    { kind: 'kill', actor: { xuid: 'x3', gamertag: 'Cobra Lead', team: 1, slot: 4 }, target: { xuid: 'x1', team: 0, slot: 1 } },
    { kind: 'shot', actor: { xuid: 'x2', gamertag: 'Player Two', team: 0, slot: 2 } },
    { kind: 'shot', actor: { xuid: 'x1', gamertag: 'Player One', team: 0, slot: 1 } },
    { kind: 'shot', actor: { xuid: 'x4', gamertag: 'Red Second', team: 1, slot: 5 } },
    { kind: 'score', actor: { team: 1 } },
  ],
}
const R = rosterFromLedger(LEDGER)

test('rosterFromLedger: each xuid once, team then slot order, gamertags filled from any event', () => {
  assert.deepEqual(R.map((p) => p.xuid), ['x1', 'x2', 'x3', 'x4'])
  assert.equal(R[0].gamertag, 'Player One')
  assert.equal(R[2].team, 1)
  assert.equal(rosterLine(R), 'blue (t0): Player One, Player Two; red (t1): Cobra Lead, Red Second')
  assert.match(rosterLine([]), /names no player/)
})

test('resolvePlayerIn: a gamertag case ignored, an xuid', () => {
  assert.equal(resolvePlayerIn(R, 'PLAYER one').player.xuid, 'x1')
  assert.equal(resolvePlayerIn(R, 'x3').player.gamertag, 'Cobra Lead')
  assert.equal(resolvePlayerIn(R, 'X4').player.xuid, 'x4')
})

test('resolvePlayerIn: a unique part resolves, an ambiguous one exits 2 listing the matches', () => {
  assert.equal(resolvePlayerIn(R, 'cobra').player.xuid, 'x3', 'a unique prefix')
  assert.equal(resolvePlayerIn(R, 'second').player.xuid, 'x4', 'a unique substring')
  const amb = resolvePlayerIn(R, 'player')
  assert.equal(amb.code, 2)
  assert.match(amb.error, /names 2 players: Player One, Player Two/)
})

test('resolvePlayerIn: team slots in the roster order', () => {
  assert.deepEqual(parseTeamSlot('red:2'), { team: 1, n: 2 })
  assert.deepEqual(parseTeamSlot('T0:1'), { team: 0, n: 1 })
  assert.equal(parseTeamSlot('player one'), null)
  assert.equal(resolvePlayerIn(R, 'blue:1').player.xuid, 'x1')
  assert.equal(resolvePlayerIn(R, 'blue:2').player.xuid, 'x2')
  assert.equal(resolvePlayerIn(R, 'red:2').player.xuid, 'x4')
  assert.equal(resolvePlayerIn(R, 't1:1').player.xuid, 'x3')
  assert.equal(resolvePlayerIn(R, 'eagle:1').player.xuid, 'x1')
  const none = resolvePlayerIn(R, 'red:3')
  assert.equal(none.code, 2)
  assert.match(none.error, /no red \(t1\) player 3: that team has 2/)
})

test('resolvePlayerIn: followed', () => {
  assert.equal(resolvePlayerIn(R, 'followed', { followed: 'x2' }).player.gamertag, 'Player Two')
  assert.match(resolvePlayerIn(R, 'followed', { followed: null }).error, /follows nobody/)
  assert.match(resolvePlayerIn(R, 'followed').error, /did not say who it follows/)
  assert.match(resolvePlayerIn(R, 'followed', { followed: 'x9' }).error, /does not name/)
})

test('resolvePlayerIn: an unknown name exits 2 and lists who is there', () => {
  const r = resolvePlayerIn(R, 'nobody')
  assert.equal(r.code, 2)
  assert.match(r.error, /no player "nobody"; have: blue \(t0\): Player One, Player Two; red \(t1\): Cobra Lead, Red Second/)
})

test('markAlive and livesJs: alive only on a proven lifeAt answer', () => {
  const lives = { x1: { alive: true }, x2: { alive: false }, x3: { error: 'no such player' } }
  assert.deepEqual(markAlive(R, lives).map((p) => p.alive), [true, false, false, false])
  // The expression runs on a fake page with a fake lifeAt.
  const calls = []
  const window = { __it3dPlayer: { now: () => ({ seconds: 12 }), lifeAt: (x, ms) => { calls.push([x, ms]); return { alive: x === 'x1' } } } }
  const out = new Function('window', `return ${livesJs(['x1', 'x2'])}`)(window)
  assert.deepEqual(out, { x1: { alive: true }, x2: { alive: false } })
  assert.deepEqual(calls, [['x1', 12000], ['x2', 12000]])
  assert.equal(new Function('window', `return ${livesJs(['x1'], 500)}`)(window).x1.alive, true)
  assert.equal(new Function('window', `return ${livesJs(['x1'])}`)({}), null)
})

const fakeFetch = (body, status = 200) => async () => ({ ok: status === 200, status, json: async () => body })

test('loadRoster and resolvePlayerOnPage over a fake page and ledger', async () => {
  const page = (matchId, followed) => async (js) => (js.includes('matchId') ? matchId : followed)
  assert.match((await loadRoster({ evaluate: page(null), server: 'http://s', fetchImpl: fakeFetch(LEDGER) })).error, /no match open/)
  assert.match((await loadRoster({ evaluate: page('m1'), server: 'http://s', fetchImpl: fakeFetch({}, 404) })).error, /HTTP 404/)
  assert.equal((await resolvePlayerOnPage({ evaluate: page('m1'), server: 'http://s', who: 'red:1', fetchImpl: fakeFetch(LEDGER) })).player.xuid, 'x3')
  assert.equal((await resolvePlayerOnPage({ evaluate: page('m1', 'x4'), server: 'http://s', who: 'followed', fetchImpl: fakeFetch(LEDGER) })).player.xuid, 'x4')
})

test('drillPlayers: the roster from the ledger, alive from lifeAt', async () => {
  const { createServer } = await import('node:http')
  const srv = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url.includes('/m1/ledger') ? LEDGER : {})) })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    const server = `http://127.0.0.1:${srv.address().port}`
    const tool = async ([, js]) => (js.includes('matchId') ? { code: 0, out: '"m1"\n', last: '"m1"' } : { code: 0, out: JSON.stringify({ x2: { alive: true } }), last: '' })
    const got = await drillPlayers({ tool, server })
    assert.deepEqual(got.players.filter((p) => p.alive).map((p) => p.xuid), ['x2'])
    const noMatch = await drillPlayers({ tool: async () => ({ code: 0, out: 'null', last: 'null' }), server })
    assert.match(noMatch.error, /no match open/)
  } finally {
    srv.close()
  }
})

test('liveMoment: the nearest second with two players alive for 3 s, read off the page', () => {
  // x1 lives from 5 s, x2 from 7 s to 20 s; x3 has no life at all.
  const lifeAt = (x, ms) => { if (x === 'x3') throw new Error('none'); return { alive: x === 'x1' ? ms >= 5000 : ms >= 7000 && ms <= 20000 } }
  const rows = (from, to) => new Function('window', `return ${aliveRowsJs(['x1', 'x2', 'x3'], from, to)}`)({ __it3dPlayer: { lifeAt } })
  assert.deepEqual(liveMoment(rows(-5, 40), 0), { at: 10, players: ['x1', 'x2'] })
  assert.equal(liveMoment(rows(0, 40), 14).at, 14)
  assert.equal(liveMoment(rows(0, 40), 39).at, 20)
  assert.equal(liveMoment(rows(21, 40), 30), null)
  assert.equal(liveMoment(null, 3), null)
})
