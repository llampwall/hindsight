// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// idLib.mjs — a match id on the command line, whole or the start of one. The app's routes and its
// API know whole ids only: a page sent to `#/matches/abb84d42` never becomes ready, so a short id
// used to sit out the open's whole timeout. Every move whose usage starts with an id resolves it
// here first (theater.mjs's dispatch, open-match.mjs): one id that starts with it is used and named,
// none or several fail at once with the reason.
//
// A list is { key, what, path, ids(body), complete? }: `key` is the usage word it answers
// (`<matchId>`), `complete` means the list holds every id there is, so a whole id it lacks is wrong
// too. An optional module adds its own to the extension point `id.lists` (extend.mjs).
import { extensionsOf } from './extend.mjs'

const WHOLE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const MATCH_LIST = { key: 'matchId', what: 'match', path: '/api/matches', ids: (rows) => rows.map((r) => r.matchId) }

/** The one id of <ids> that is <given> or starts with it: { id } or { error }. */
export function pickId(given, ids, what = 'match') {
  const w = String(given).toLowerCase()
  const hits = [...new Set(ids.filter((id) => typeof id === 'string' && id.toLowerCase().startsWith(w)))]
  const exact = hits.find((id) => id.toLowerCase() === w)
  if (exact || hits.length === 1) return { id: exact ?? hits[0] }
  if (!hits.length) return { error: `no ${what} id starts with "${given}" (${ids.length} listed)` }
  return { error: `"${given}" starts ${hits.length} ${what} ids: ${hits.slice(0, 5).join(', ')}${hits.length > 5 ? ', ...' : ''}; give more of it` }
}

/** The lists that can answer the usage word <key>, its own first; a match id may name any list's item. */
export function listsFor(key) {
  const all = [MATCH_LIST, ...extensionsOf('id.lists')]
  return key === 'matchId' ? all : all.filter((l) => l.key === key)
}

/** The id words a move's usage starts with, in order (`<matchId> <eventId>` is [matchId]). */
export function idWordsOf(args) {
  const out = []
  for (const w of String(args ?? '').split(/\s+/)) {
    const key = /^<(\w+)>$/.exec(w)?.[1]
    if (!key || !listsFor(key).length) break
    out.push(key)
  }
  return out
}

/** One list's ids, waiting out the app's first index of its matches (HTTP 202) up to <waitMs>. */
async function idsOf(server, list, waitMs) {
  for (const t0 = Date.now(); ; ) {
    const res = await fetch(`${server}${list.path}`, { signal: AbortSignal.timeout(15000) })
    if (res.status === 200) return list.ids(await res.json())
    if (res.status !== 202) throw new Error(`${list.path}: HTTP ${res.status}`)
    if (Date.now() - t0 > waitMs) throw new Error(`the app is still indexing its matches after ${Math.round(waitMs / 1000)} s; give the whole id`)
    await new Promise((r) => setTimeout(r, 1000))
  }
}

/**
 * <given> as a whole id: { id, note? } (`note` says what a short one became), { error } when it
 * names none or several, { id: given, unasked: true } when no app answers at <server> (the move
 * then says so itself).
 */
export async function resolveId(server, given, lists, { waitMs = 20000 } = {}) {
  const whole = WHOLE.test(given)
  const ask = whole ? lists.filter((l) => l.complete) : lists
  if (!ask.length || (whole && ask.length < lists.length)) return { id: given }
  const ids = []
  for (const list of ask) {
    try { ids.push(...await idsOf(server, list, waitMs)) } catch (e) {
      if (e instanceof TypeError) return { id: given, unasked: true }
      return { error: `cannot look up the id "${given}": ${e.message}` }
    }
  }
  const got = pickId(given, ids, ask.map((l) => l.what).join(' or '))
  return got.id && got.id !== given ? { ...got, note: `id ${given} is ${got.id}` } : got
}