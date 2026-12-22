// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { extend, clearExtensions } from './extend.mjs'
import { MATCH_LIST, idWordsOf, pickId, resolveId } from './idLib.mjs'

const A = 'abb84d42-faed-4bb8-aaa1-8c25452a8ae2'
const B = 'abc00000-0000-4000-8000-000000000000'
const OTHER = { key: 'otherId', what: 'other', path: '/other', ids: (rows) => rows, complete: true }

async function withServer(answers, run) {
  const asked = []
  const s = http.createServer((q, r) => {
    asked.push(q.url)
    const a = answers[q.url]
    const [code, body] = Array.isArray(a) && typeof a[0] === 'number' ? a : [a ? 200 : 404, a ?? {}]
    r.writeHead(code).end(JSON.stringify(body))
  })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  try { return await run(`http://127.0.0.1:${s.address().port}`, asked) } finally { s.closeAllConnections(); s.close() }
}

test('pickId: one start is the id, none and several say so', () => {
  assert.deepEqual(pickId('ABB8', [A, B]), { id: A })
  assert.match(pickId('ffff', [A, B]).error, /no match id starts with "ffff" \(2 listed\)/)
  assert.match(pickId('ab', [A, B]).error, /starts 2 match ids/)
  assert.deepEqual(pickId('ab', ['ab', 'abc']), { id: 'ab' })
})

test('idWordsOf reads the usage: the leading ids, never a filter or a file', () => {
  assert.deepEqual(idWordsOf('<matchId> [k=v ...]'), ['matchId'])
  assert.deepEqual(idWordsOf('<matchId> <otherId> [--x]'), ['matchId'])
  extend('id.lists', OTHER)
  try { assert.deepEqual(idWordsOf('<matchId> <otherId> [--x]'), ['matchId', 'otherId']) } finally { clearExtensions('id.lists') }
  assert.deepEqual(idWordsOf('<exe> [--match <id>]'), [])
  assert.deepEqual(idWordsOf('<filters...>'), [])
  assert.deepEqual(idWordsOf(''), [])
})

test('resolveId: a short match id is looked up and named, a whole one asks nothing', () => withServer({ '/api/matches': [{ matchId: A }, { matchId: B }] }, async (server, asked) => {
  assert.deepEqual(await resolveId(server, A, [MATCH_LIST, OTHER]), { id: A })
  assert.deepEqual(asked, [])
  assert.deepEqual(await resolveId(server, 'abb84d42', [MATCH_LIST]), { id: A, note: `id abb84d42 is ${A}` })
  assert.match((await resolveId(server, 'ffff', [MATCH_LIST])).error, /no match id/)
}))

test('resolveId: a complete list refuses a whole id it lacks', () => withServer({ '/other': [A] }, async (server) => {
  assert.deepEqual(await resolveId(server, A, [OTHER]), { id: A })
  assert.match((await resolveId(server, B, [OTHER])).error, /no other id/)
}))

test('resolveId: an app still indexing or failing is an error with the reason; no app at all leaves the id', async () => {
  await withServer({ '/api/matches': [202, { indexing: {} }] }, async (server) => {
    assert.match((await resolveId(server, 'abb8', [MATCH_LIST], { waitMs: 0 })).error, /still indexing/)
  })
  await withServer({}, async (server) => assert.match((await resolveId(server, 'abb8', [MATCH_LIST])).error, /HTTP 404/))
  assert.deepEqual(await resolveId('http://127.0.0.1:1', 'abb8', [MATCH_LIST]), { id: 'abb8', unasked: true })
})