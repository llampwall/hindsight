// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// findLib.mjs — the pure part of the FIND moves (moves/find.mjs): reading `find`'s filter words,
// the lines of a /api/find answer, the roster from a find summary and a ledger, and who is alive
// at an instant. No page, no server: find.test.mjs checks it.

import { eventOwnMs } from '../lookLib.mjs'

export const FIND_KEYS = ['map', 'mode', 'arena', 'weapon', 'medal', 'kind', 'player', 'limit', 'id']

/**
 * `find` words to the /api/find query: `k=v` words, where a word without `=` continues the
 * previous value (`map=live fire` unquoted), and the bare words `arena` and `btb` set the format.
 * { params: URLSearchParams } or { error }.
 */
export function parseFindArgs(argv) {
  const pairs = []
  for (const w of argv) {
    const low = w.toLowerCase()
    if (low === 'arena' || low === 'btb') { pairs.push(['arena', low]); continue }
    const i = w.indexOf('=')
    if (i > 0) {
      const k = w.slice(0, i).toLowerCase()
      if (!FIND_KEYS.includes(k)) return { error: `unknown filter ${k}= (filters: ${FIND_KEYS.join(', ')}; bare arena or btb)` }
      pairs.push([k, w.slice(i + 1)])
    } else if (pairs.length && pairs.at(-1)[0] !== 'arena') pairs.at(-1)[1] += ` ${w}`
    else return { error: `${w}: a filter is k=v (filters: ${FIND_KEYS.join(', ')}; bare arena or btb)` }
  }
  if (!pairs.length) return { error: 'find needs a filter: map=, mode=, arena, btb, weapon=, medal=, kind=, player=' }
  return { params: new URLSearchParams(pairs) }
}

const date = (s) => (s ? String(s).slice(0, 10) : '-')

/** What matched one copied match, in one phrase. */
export function matchedPhrase(m = {}) {
  const out = []
  if (m.map) out.push(`map ${m.map}`)
  if (m.mode) out.push(`mode ${m.mode}`)
  if (m.format) out.push(m.format)
  if (m.players?.length) out.push(`players ${m.players.map((p) => `${p.gamertag} t${p.team}`).join(', ')}`)
  if (m.weapons?.length) out.push(`weapons ${m.weapons.map((w) => `${w.name || w.key} x${w.kills}`).join(', ')}`)
  if (m.medals) out.push(`medals ${Object.entries(m.medals).map(([k, n]) => `${k} x${n}`).join(', ')}`)
  if (m.kinds) out.push(`kinds ${Object.entries(m.kinds).map(([k, n]) => `${k} x${n}`).join(', ')}`)
  return out.join('; ') || 'every filter'
}

/**
 * A find row's document note: not decoded, or a document revision behind the decoder's (the first
 * ledger ask re-decodes it, minutes), else nothing.
 */
export function revisionNote(r, revision) {
  if (!r.decoded) return '  (not decoded: the first ledger ask decodes it, minutes)'
  if (revision && r.docRevision && r.docRevision < revision) return `  (document rev ${r.docRevision} behind ${revision}: the first ledger ask re-decodes it, minutes)`
  return ''
}

// ---- A ledger ask that decodes first (GET /api/matches/<id>/decode, serve_decode_status.go) ----

/** The decode states in which a ledger ask waits on a decode. */
export const DECODE_WAITS = ['outdated', 'undecoded', 'queued', 'decoding']

/** Whether a ledger ask on a match in decode state st waits on a decode. */
export const decodeWaits = (st) => !!st && DECODE_WAITS.includes(st.state)

/** The line printed the moment a ledger ask starts a decode. */
export function decodeStartLine(matchId, st) {
  if (st?.state === 'undecoded') return `decoding ${matchId} (no document stored yet); this takes a while`
  return `re-decoding ${matchId} (document from an older decoder revision); this takes a while`
}

/** One progress line: what the decode reports now, and how long the ask has waited. */
export function decodeProgressLine(st, waitedMs) {
  const s = `${Math.round(waitedMs / 1000)} s`
  if (!st) return `  waiting on the ledger answer, ${s} (this build reports no decode progress)`
  const rev = st.docRevision ? `rev ${st.docRevision} -> ${st.revision}` : `rev ${st.revision}`
  switch (st.state) {
    case 'queued': return `  queued for the decoder${st.queuePosition ? ` (position ${st.queuePosition})` : ''}, ${rev}, ${s}`
    case 'decoding': return `  decoding ${Math.round((st.pct ?? 0) * 100)}%${st.step ? ` (${st.step})` : ''}, ${rev}, ${s}`
    case 'outdated': case 'undecoded': return `  waiting for the decode to start, ${rev}, ${s}`
    case 'current': return `  document current (${rev}); reading the ledger, ${s}`
    case 'failed': return `  the decode failed (${st.error ?? 'no reason'}): the stored document answers, ${s}`
    default: return `  decode state ${st.state}, ${s}`
  }
}

/** The lines of a /api/find answer and the exit code: 0 on any hit, else 3. */
export function findLines(body) {
  const lines = []
  const ms = body.matches ?? []
  for (const r of ms) lines.push(`${r.matchId}  ${r.map || '-'}  ${r.mode || r.playlist || '-'}  ${r.format}  ${date(r.date)}${revisionNote(r, body.revision)}  matched: ${matchedPhrase(r.matched)}`)
  lines.push(`${body.total ?? ms.length} copied match(es) of ${body.scanned ?? '?'}${ms.length < (body.total ?? 0) ? ` (first ${ms.length}; limit=)` : ''}`)
  for (const n of body.notes ?? []) lines.push(`note: ${n}`)
  if (!ms.length) lines.push('none')
  return { lines, code: ms.length ? 0 : 3 }
}

const fmtS = (ms) => (ms == null ? '?' : (ms / 1000).toFixed(1))

/**
 * The roster of one match: each player of the find summary with team, the weapons of his
 * kills and his alive spans, from the ledger's kill and spawn events (spawn facts.endMs ends a life).
 */
export function rosterRows(summary, events) {
  const rows = (summary?.players ?? []).map((p) => ({ gamertag: p.gamertag, xuid: p.xuid, team: p.team, weapons: {}, spans: [] }))
  const by = new Map(rows.map((r) => [r.xuid, r]))
  for (const e of events ?? []) {
    const r = by.get(e.actor?.xuid)
    if (!r) continue
    if (e.kind === 'kill') { const w = e.weapon || e.type || 'unknown'; r.weapons[w] = (r.weapons[w] ?? 0) + 1 }
    if (e.kind === 'spawn') r.spans.push([e.ms, e.facts?.endMs ?? null])
  }
  for (const r of rows) r.spans.sort((a, b) => a[0] - b[0])
  return rows
}

export function rosterLines(rows) {
  return rows.map((r) => `t${r.team}  ${r.gamertag.padEnd(16)}  weapons ${Object.entries(r.weapons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} x${n}`).join(', ') || '-'}  alive ${r.spans.map(([a, b]) => `${fmtS(a)}-${fmtS(b)}`).join(' ') || '-'}`)
}

/**
 * One `events` line for a ledger event: doc seconds, then the end and length of a span (any event
 * with facts.endMs: stance, zoom, hand, spawn), kind and type, the weapon when the event carries one
 * apart from its type (a kill's `weapon`, its facts.weapon_label and headshot), who, where and the id.
 * A shot with facts.offsetMs prints its own time (`eventOwnMs`: the step's ms plus the offset, to the
 * ms) and names the step it falls in as `step <s>`; every other line is the event's `ms`.
 */
export function eventLine(e) {
  const who = [e.actor?.gamertag, e.target?.gamertag].filter(Boolean).join(' > ')
  const pos = e.pos ? ` at (${e.pos.x}, ${e.pos.y}, ${e.pos.z ?? '?'})` : ''
  const end = typeof e.facts?.endMs === 'number' ? e.facts.endMs : null
  const span = end == null ? '' : ` - ${(end / 1000).toFixed(2)} s (${((end - e.ms) / 1000).toFixed(2)} s)`
  const bits = []
  if (e.type) bits.push(e.type)
  if (e.weapon && e.weapon !== e.type) bits.push(e.kind === 'shot' && !e.type ? e.weapon : `weapon ${e.weapon}`)
  const label = e.facts?.weapon_label
  if (label && label !== e.weapon) bits.push(`"${label}"`)
  if (e.kind === 'kill' && e.facts?.headshot === true) bits.push('headshot')
  const own = eventOwnMs(e)
  const stepped = e.kind === 'shot' && typeof e.facts?.offsetMs === 'number'
  if (stepped) bits.push(`step ${(e.ms / 1000).toFixed(3)}`)
  const what = bits.length ? ` ${bits.join(' ')}` : ''
  const at = stepped ? (own / 1000).toFixed(3) : (e.ms / 1000).toFixed(2)
  return `${at.padStart(8)} s${span}  ${e.kind}${what}  ${who}${pos}  [${e.id}]`
}

/** The spawn events whose life covers <ms> (doc ms). */
export function aliveAt(events, ms) {
  return (events ?? []).filter((e) => e.kind === 'spawn' && e.ms <= ms && (e.facts?.endMs ?? Infinity) >= ms)
}

/** A track's position at <frame>: its last point at or before it (null when none). */
export function trackPosAt(track, frame) {
  let best = null
  for (const p of track?.points ?? []) {
    if (p.t > frame) break
    best = p
  }
  return best ? { x: best.x, y: best.y, z: best.z ?? 0 } : null
}

/** How long roster waits on its find summary by default (s), and how often it says so while it waits (ms). */
export const ROSTER_WAIT_S = 90
export const WAIT_TICK_MS = 5000

/** `--wait <s>` out of argv: { argv without it, waitS } or { error }. */
export function takeWait(argv, defaultS = ROSTER_WAIT_S) {
  const i = argv.indexOf('--wait')
  if (i < 0) return { argv: [...argv], waitS: defaultS }
  const s = Number(argv[i + 1])
  if (!Number.isFinite(s) || s <= 0) return { error: `--wait takes seconds (a number above 0), not ${argv[i + 1] ?? 'nothing'}` }
  return { argv: [...argv.slice(0, i), ...argv.slice(i + 2)], waitS: s }
}

/**
 * Asks the app server one request and waits for its answer up to `limitMs`, never silently: a line
 * every `tickMs` names the request and how long it has waited. `ask(msLeft)` makes the request with
 * that much time left (rejecting with a TimeoutError when it runs out) and resolves to { status, body }.
 * A 202 (the match index is being rebuilt while the app reads films) is asked again after a tick.
 * Resolves to the answer, or { error, code }: 4 no answer within the limit (names the request and
 * the limit), 5 no server answers at all.
 */
export async function waitForAnswer({ ask, what, limitMs = ROSTER_WAIT_S * 1000, tickMs = WAIT_TICK_MS, log = console.log, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const t0 = now()
  const left = () => limitMs - (now() - t0)
  const secs = (ms) => `${ms >= 1000 ? Math.round(ms / 1000) : (ms / 1000).toFixed(2)} s`
  let pending = null
  while (left() > 0) {
    if (!pending) pending = Promise.resolve().then(() => ask(Math.max(1, left()))).then((r) => ({ r }), (e) => ({ e }))
    const got = await Promise.race([pending, sleep(Math.min(tickMs, Math.max(1, left()))).then(() => null)])
    if (!got) {
      if (left() > 0) log(`waiting on ${what}: ${secs(now() - t0)} of ${secs(limitMs)}`)
      continue
    }
    pending = null
    if (got.e) {
      if (got.e.name === 'TimeoutError' || got.e.name === 'AbortError') break
      return { error: `no app server answers ${what} (${got.e.message})`, code: 5 }
    }
    if (got.r?.status !== 202) return got.r
    log(`${what} answered 202 (the match index is being rebuilt): asking again, ${secs(now() - t0)} of ${secs(limitMs)}`)
    await sleep(Math.min(tickMs, Math.max(1, left())))
  }
  return { error: `no answer to ${what} within ${secs(limitMs)} (the app may be busy reading films; --wait <s> waits longer)`, code: 4 }
}
