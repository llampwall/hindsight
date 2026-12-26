// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ON_THREAD_JS, sceneJs } from './hooksLib.mjs'
import { GEN_LINK_EXPR, LINKS_EXPR, NOT_CHECKED_LINE, lateNote } from './notes.mjs'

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

const CLEAN = { matchId: 'm', stage: 'ready', list: [], objects: [], firstDraws: null }
const onThread = (values) => ({ [ON_THREAD_JS]: true, ...Object.fromEntries(Object.entries(values).map(([expr, v]) => [sceneJs(expr, true), v])) })

test('a match on its draw thread is read there: silent when clean, a late link and a failed pool named', async () => {
  assert.deepEqual(await lines(onThread({ [LINKS_EXPR]: CLEAN })), [])
  const late = { ...CLEAN, list: [{ shown: true, ms: 300, material: 'glass' }, { shown: false, ms: 9000, material: 'map' }] }
  const out = await lines(onThread({ [LINKS_EXPR]: late, [GEN_LINK_EXPR]: [{ pool: 'sparks', program: 'pass', log: 'no' }] }))
  assert.match(out[0], /^GPU GENERATOR LINK FAILED 1 pools \(sparks/)
  assert.match(out[1], /^LATE LINKS 1 programs .*300 ms of freeze.*glass/)
})

test('a draw thread that gives no answer, or does not know its match shows, is said to be not checked', async () => {
  // The page's own records are of no scene there, and must not be read as clean.
  assert.deepEqual(await lines({ [ON_THREAD_JS]: true, [LINKS_EXPR]: CLEAN }), [NOT_CHECKED_LINE])
  assert.deepEqual(await lines(onThread({ [LINKS_EXPR]: { ...CLEAN, stage: null } })), [NOT_CHECKED_LINE])
  assert.match(NOT_CHECKED_LINE, /^NOT CHECKED: late links/)
})
test('a match drawn on the page is silent when clean and names a late link', async () => {
  const clean = { ...CLEAN, stage: null }
  assert.deepEqual(await lines({ [ON_THREAD_JS]: false, [LINKS_EXPR]: clean }), [])
  const late = { ...clean, list: [{ shown: true, ms: 300, material: 'glass' }] }
  assert.match((await lines({ [ON_THREAD_JS]: false, [LINKS_EXPR]: late }))[0], /^LATE LINKS 1 programs/)
})