// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ON_THREAD_JS, onThreadLine } from './hooksLib.mjs'
import { LINKS_EXPR, NOT_CHECKED_LINE, lateNote } from './notes.mjs'

/** The lines lateNote prints on a page answering `values` by expression. */
async function lines(values) {
  const out = []
  const log = console.log
  console.log = (l) => out.push(l)
  try {
    await lateNote(async (_method, { expression }) => ({ result: { result: { value: values[expression] ?? null } } }))
  } finally { console.log = log }
  return out
}

test('a match on its draw thread says its records were not read', async () => {
  assert.deepEqual(await lines({ [ON_THREAD_JS]: true }), [NOT_CHECKED_LINE])
})

test('clip\'s links --brief step on the draw thread: no refusal, one NOT CHECKED line; the direct links move still refuses', async () => {
  assert.equal(onThreadLine('links', true, true), null)
  const out = await lines({ [ON_THREAD_JS]: true })
  assert.deepEqual(out, [NOT_CHECKED_LINE])
  assert.match(out[0], /^NOT CHECKED: late links.*draws on its own thread/)
  assert.match(onThreadLine('links', true), /draws on its own thread/)
})

test('a match drawn on the page is silent when clean and names a late link', async () => {
  const clean = { matchId: 'm', list: [], objects: [], firstDraws: null }
  assert.deepEqual(await lines({ [ON_THREAD_JS]: false, [LINKS_EXPR]: clean }), [])
  const late = { ...clean, list: [{ shown: true, ms: 300, material: 'glass' }] }
  assert.match((await lines({ [ON_THREAD_JS]: false, [LINKS_EXPR]: late }))[0], /^LATE LINKS 1 programs/)
})