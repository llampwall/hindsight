// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/find.mjs — the theater tool's FIND: which match holds a moment, and the moments a match
// holds. One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true`
// entries still run from theater.mjs's own dispatch.
//
// - `find <filters...>`: ONE query across every copied match (GET /api/find,
//   serve_find.go): map, mode, arena or btb, kill weapon, medal, event kind, player.
// - `roster <matchId>`: the match's players (team, gamertag, weapons of their kills, alive
//   spans), from the find summary (id=) and the ledger's kill and spawn events. Not slot `who`,
//   which lists the running apps.
// - `alive <matchId> <t>`: who is alive at doc time t (seconds) and where (ledger spawns, the
//   document's tracks), plus `onScreen` from the page when an app has that match open.
// - `events <matchId> [k=v ...]`: the ledger, now a registry move: a never-opened copied match is
//   decoded by the server on the first ask; a match it cannot decode is exit 2 `not_decoded`.
// - `moment <matchId> <player> hip|scoped`: a provably hip or scoped first-person moment of one
//   player from the ledger's spans (momentMove.mjs, momentLib.mjs).
// The pure parts are findLib.mjs (findLib.test.mjs).
import { fail, peekPage } from '../cdp.mjs'
import { aliveAt, decodeProgressLine, decodeStartLine, decodeWaits, eventLine, findLines, parseFindArgs, rosterLines, rosterRows, takeWait, trackPosAt, waitForAnswer } from '../findLib.mjs'
import momentMove from './momentMove.mjs'

// A ledger ask may decode the match first (the open path's re-code: up to a few minutes).
const LEDGER_TIMEOUT_MS = 300000

async function getJSON(ctx, p, timeoutMs = 30000) {
  let res
  try { res = await fetch(`${ctx.server}${p}`, { signal: AbortSignal.timeout(timeoutMs) }) } catch (e) {
    // A timeout is a server that is up but slow on this ask (another long request): not "no server".
    if (e.name === 'TimeoutError') fail(4, `the app is busy: no answer to ${p} in ${Math.round(timeoutMs / 1000)} s; ask again in a moment (theater.mjs state shows what it is doing)`)
    fail(5, `no app server answers at ${ctx.server} (${e.message})`)
  }
  let body = null
  try { body = await res.json() } catch {}
  return { status: res.status, body }
}

// While a ledger ask waits, the decode is read and a line printed this often (never a silent wait).
const PROGRESS_MS = 4000

/** The match's decode state (GET /api/matches/<id>/decode), or null when this build has none. */
async function decodeState(ctx, matchId) {
  try {
    const res = await fetch(`${ctx.server}/api/matches/${encodeURIComponent(matchId)}/decode`, { signal: AbortSignal.timeout(10000) })
    return res.status === 200 ? await res.json() : null
  } catch { return null }
}

/**
 * GET <p> on the ledger, saying what it waits on: when the ask decodes the match first, it prints
 * so at once, then a progress line every PROGRESS_MS from the decode state, then the time it took;
 * any ask still waiting after PROGRESS_MS prints too. At LEDGER_TIMEOUT_MS it prints what it last
 * saw and exits 4.
 */
async function askLedger(ctx, matchId, p) {
  const t0 = Date.now()
  const first = await decodeState(ctx, matchId)
  const decodes = decodeWaits(first)
  if (decodes) console.log(decodeStartLine(matchId, first))
  let last = first
  let lastLine = null
  const ask = fetch(`${ctx.server}${p}`, { signal: AbortSignal.timeout(LEDGER_TIMEOUT_MS) })
    .then(async (res) => { let body = null; try { body = await res.json() } catch {} return { status: res.status, body } })
    .catch((e) => ({ error: e }))
  for (;;) {
    const r = await Promise.race([ask, new Promise((ok) => setTimeout(() => ok(null), PROGRESS_MS))])
    const waited = Date.now() - t0
    if (r) {
      if (r.error) {
        if (r.error.name === 'TimeoutError') fail(4, `${matchId}: no ledger answer after ${Math.round(waited / 1000)} s; last seen:${lastLine ? `\n${lastLine}` : ' nothing (no progress was reported)'}`)
        fail(5, `no app server answers at ${ctx.server} (${r.error.message})`)
      }
      if (decodes || waited > PROGRESS_MS) {
        const end = await decodeState(ctx, matchId)
        if (end?.state === 'failed') console.log(`the decode of ${matchId} failed (${end.error ?? 'no reason'}): the stored document answered`)
        console.log(`${decodes ? `${first.state === 'undecoded' ? 'decoded' : 're-decoded'} ${matchId} and read its ledger` : 'ledger answered'} in ${(waited / 1000).toFixed(1)} s`)
      }
      return r
    }
    last = (await decodeState(ctx, matchId)) ?? (first ? last : null)
    lastLine = decodeProgressLine(last, waited)
    console.log(lastLine)
  }
}

/** The match's ledger (query string q): exits 2 with the server's reason when it has none. */
async function ledger(ctx, matchId, q = '') {
  const { status, body } = await askLedger(ctx, matchId, `/api/matches/${encodeURIComponent(matchId)}/ledger${q ? `?${q}` : ''}`)
  if (status === 409) fail(2, `${matchId}: ${body?.error ?? 'not_decoded: open it first'}`)
  if (status === 404) fail(2, `${matchId}: match_not_found (no such copied match; find it with \`find\`)`)
  if (status !== 200 || !body) fail(2, `${matchId}: ledger HTTP ${status}${body?.error ? ` ${body.error}` : ''}`)
  return body
}

/**
 * The match's find summary. With `waitS`, the ask waits that long (a busy app reading films for its
 * own pages answers /api/find slowly, or 202 while it rebuilds the index), saying so every 5 s,
 * and gives up with exit 4 naming the request and the limit; without, the old 30 s getJSON.
 */
async function summaryOf(ctx, matchId, waitS = null) {
  const p = `/api/find?id=${encodeURIComponent(matchId)}&limit=1`
  let status
  let body
  if (waitS) {
    const r = await waitForAnswer({
      what: `GET ${p}`,
      limitMs: waitS * 1000,
      ask: async (ms) => { const res = await fetch(`${ctx.server}${p}`, { signal: AbortSignal.timeout(ms) }); let b = null; try { b = await res.json() } catch {} return { status: res.status, body: b } },
    })
    if (r.error) fail(r.code, r.error)
    ;({ status, body } = r)
  } else ({ status, body } = await getJSON(ctx, p))
  if (status === 404) fail(2, 'this build has no /api/find (too old)')
  if (status !== 200) fail(2, `/api/find: HTTP ${status}${body?.error ? ` ${body.error}` : ''}`)
  const row = body?.matches?.[0]
  if (!row?.summary) fail(2, `${matchId}: not a copied match (find it with \`find\`)`)
  return row.summary
}

/** The drill's match: the open arena one (ctx.matchId from the need check), else --match. */
const drillMatch = (ctx) => ctx.matchId ?? ctx.match

export default [
  {
    name: 'find',
    args: '<filters...>',
    does: 'one query across every copied match: map=, mode=, arena|btb, weapon=, medal=, kind=, player= (comma lists, any case); each match with what matched',
    verdict: 'one server query (GET /api/find): exit 0 with every hit and what matched, 3 "none", 1 a bad filter, 4 the app is busy (no answer in 30 s), 5 no server',
    detail: [
      '  node tools/theater.mjs find <filters...>            map=live fire  mode=ctf  arena | btb  weapon=br  medal=perfect',
      '                                                      kind=medal  player=<gamertag>  limit=50   (a word without = continues the value before)',
      '                                                      prints the copied matches (id, map, mode, date, matched); exit 3 when none',
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const r = await ctx.tool(['find', 'arena'])
      const n = Number(r.out.match(/^(\d+) copied match/m)?.[1] ?? 0)
      const ok = r.code === 0 && n >= 1
      return { ok, detail: ok ? `find arena: ${n} copied arena match(es)` : `exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const p = parseFindArgs(argv)
      if (p.error) fail(1, p.error)
      const { status, body } = await getJSON(ctx, `/api/find?${p.params}`)
      if (status === 404) fail(2, 'this build has no /api/find (too old)')
      if (status === 202) fail(3, `the match index is being rebuilt (${JSON.stringify(body?.indexing ?? {})}): ask again in a moment`)
      if (status !== 200 || !body) fail(1, `find: HTTP ${status}${body?.error ? ` ${body.error}` : ''}`)
      const { lines, code } = findLines(body)
      for (const l of lines) console.log(l)
      return code
    },
  },
  {
    name: 'roster',
    args: '<matchId> [--wait <s>]',
    does: 'a match\'s players: team, gamertag, the weapons of their kills and their alive spans (doc seconds); slot `who` lists the running apps instead',
    verdict: 'reads the find summary (id=) and the ledger\'s kill and spawn events: exit 2 when the match is not copied or cannot be decoded, 7 when the summary has no players or no one has an alive span; a busy app (reading films, or a match just opened) is waited on up to --wait seconds (default 90) for the summary, and as long for the match list a short id is looked up in, with a line every 5 s naming the request, then exit 4 naming the request and the limit (exit 2 for the id lookup)',
    detail: [
      '  node tools/theater.mjs roster <matchId> [--wait <s>]   team, gamertag, kill weapons, alive spans (doc s); not `who` (the apps);',
      '                                                      waits up to 90 s (or --wait <s>) on a busy app, saying so every 5 s',
    ],
    drill: { needs: 'match', run: async (ctx) => {
      const r = await ctx.tool(['roster', drillMatch(ctx)], { timeoutMs: LEDGER_TIMEOUT_MS })
      const n = (r.out.match(/^t\d+ {2}/gm) ?? []).length
      const ok = r.code === 0 && n === 8
      return { ok, detail: ok ? `${drillMatch(ctx)}: 8 players listed` : `exit ${r.code}, ${n} players: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const w = takeWait(argv)
      if (w.error) fail(1, w.error)
      const [matchId] = w.argv
      if (!matchId) fail(1, 'roster <matchId> [--wait <s>]')
      const summary = await summaryOf(ctx, matchId, w.waitS)
      const l = await ledger(ctx, matchId, 'kind=kill,spawn')
      const rows = rosterRows(summary, l.events)
      console.log(`${matchId}  ${summary.map || '-'}  ${summary.mode || summary.playlist || '-'}  ${summary.format}`)
      for (const line of rosterLines(rows)) console.log(line)
      if (!rows.length) { console.log('FAIL the summary lists no players (match.json has no roster)'); return 7 }
      if (!rows.some((r) => r.spans.length)) { console.log('FAIL no player has an alive span (the ledger has no spawn events: a server older than spawns?)'); return 7 }
      console.log(`${rows.length} players`)
      return 0
    },
  },
  {
    name: 'alive',
    args: '<matchId> <t>',
    does: 'who is alive at doc time t (seconds) and where; onScreen from the page when an app has that match open',
    verdict: 'ledger spawn spans and the document\'s tracks: exit 2 not copied or not decoded, 3 no one alive at t, 4 the app is busy (no ledger or document answer in time); prints whether onScreen was read from the page or not',
    detail: [
      '  node tools/theater.mjs alive <matchId> <t>          who is alive at doc time t (s): team, gamertag, position; onScreen when the app has it open',
    ],
    drill: { needs: 'match', run: async (ctx) => {
      const id = drillMatch(ctx)
      const l = await (await fetch(`${ctx.server}/api/matches/${id}/ledger?kind=spawn`, { signal: AbortSignal.timeout(LEDGER_TIMEOUT_MS) })).json()
      const end = Math.max(0, ...(l.events ?? []).map((e) => e.facts?.endMs ?? e.ms))
      const t = (end / 2000).toFixed(1)
      const r = await ctx.tool(['alive', id, t], { timeoutMs: LEDGER_TIMEOUT_MS })
      const n = Number(r.out.match(/^(\d+) alive at/m)?.[1] ?? 0)
      const ok = r.code === 0 && n >= 1
      return { ok, detail: ok ? `${id} at ${t} s (midpoint): ${n} alive` : `exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const [matchId, tArg] = argv
      const t = Number(tArg)
      if (!matchId || !Number.isFinite(t)) fail(1, 'alive <matchId> <t seconds, doc time>')
      const ms = Math.round(t * 1000)
      const l = await ledger(ctx, matchId, 'kind=spawn')
      const alive = aliveAt(l.events, ms)
      const interval = l.clock?.frameIntervalMs || 1000 / 60
      const frame = Math.round(ms / interval)
      // Positions: the document's tracks (spawn/<i> is doc.tracks[i]), last point at or before t.
      const { status, body: doc } = await getJSON(ctx, `/api/matches/${encodeURIComponent(matchId)}/replay`, 120000)
      const tracks = status === 200 ? doc?.tracks ?? [] : []
      // onScreen: only when an app has this very match open (the page's projection of each player).
      const xuids = alive.map((e) => e.actor?.xuid).filter(Boolean)
      const page = await peekPage(ctx.port, `(() => { const s = window.__it3dState; const p = window.__it3dPlayer; if (!s || s.matchId !== ${JSON.stringify(matchId)} || !p?.screenOf) return null; const n = p.now?.(); return { seconds: n?.seconds ?? null, on: Object.fromEntries(${JSON.stringify(xuids)}.map((x) => [x, p.screenOf(x)])) } })()`)
      for (const e of alive) {
        const i = Number(String(e.id).split('/')[1])
        const pos = trackPosAt(tracks[i], frame)
        const at = pos ? `(${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})` : '(no position)'
        const on = page ? `  onScreen ${page.on[e.actor?.xuid] ? 'yes' : 'no'}` : ''
        console.log(`t${e.actor?.team ?? '?'}  ${(e.actor?.gamertag ?? e.actor?.xuid ?? '?').padEnd(16)}  ${at}  alive ${(e.ms / 1000).toFixed(1)}-${((e.facts?.endMs ?? 0) / 1000).toFixed(1)} s${on}`)
      }
      console.log(page ? `onScreen read from the page at film ${page.seconds ?? '?'} s (it is the page's own time, not t)` : 'onScreen not read: no app has this match open')
      console.log(`${alive.length} alive at ${t} s`)
      return alive.length ? 0 : 3
    },
  },
  {
    name: 'events',
    args: '<matchId> [k=v ...]',
    does: 'lists the match ledger\'s events (kind=, type=, player=, fromMs=, toMs=) with ids, doc seconds, actors and positions; kinds include jump, spawn, reload (typed by the weapon in hand) and stance (spans typed crouch, slide, sprint, clamber, jumpDerived, with facts.endMs) and round (type end at each round break, facts.round the round that ended; type match at the match end) and hand (spans of one weapon in hand per life, typed by the weapon key, with facts.endMs and facts.inferred where the shot rule names it; built only when kind=hand is asked), shot types are weapons, and a shot\'s time is its own (step ms + facts.offsetMs, with its step named); a never-opened copied match is decoded on the first ask',
    verdict: 'reads the server\'s ledger: exit 0 with the count (and the askable types on none), 2 not_decoded or not a copied match, 5 no server',
    detail: [
      '  node tools/theater.mjs events <matchId> [k=v ...]   the match ledger: kind=, type=, player=, fromMs=, toMs=  (kind=jump, kind=spawn,',
      '                                                      kind=shot type=hinf_br75, kind=reload, kind=stance type=slide,',
      '                                                      kind=round type=end|match);',
      '                                                      a span (facts.endMs: stance, zoom, hand, spawn) prints',
      '                                                      "<start> s - <end> s (<length> s)"; a kill prints its',
      '                                                      weapon, label and headshot when the ledger carries them;',
      '                                                      a shot prints its own time (the step ms + facts.offsetMs,',
      '                                                      to the ms, the time the page fires it) and its film step',
      '                                                      as "step <s>"; a copied match never opened is decoded first',
    ],
    drill: { needs: 'match', run: async (ctx) => {
      const r = await ctx.tool(['events', drillMatch(ctx), 'kind=spawn'], { timeoutMs: LEDGER_TIMEOUT_MS })
      const n = Number(r.out.match(/^(\d+) events/m)?.[1] ?? 0)
      // Each life is a span: its line names its end and length.
      const spans = (r.out.match(/ s - [\d.]+ s \([\d.]+ s\) {2}spawn/g) ?? []).length
      const ok = r.code === 0 && n >= 8 && spans === n
      return { ok, detail: ok ? `${drillMatch(ctx)} kind=spawn: ${n} lives, each with its end` : r.code === 0 ? `${n} lives, ${spans} lines with an end` : `exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const [matchId, ...kv] = argv
      if (!matchId) fail(1, 'events <matchId> [kind=detonation type=frag player=<name> fromMs= toMs=]')
      const q = new URLSearchParams(kv.map((p) => { const i = p.indexOf('='); return i > 0 ? [p.slice(0, i), p.slice(i + 1)] : [p, ''] }))
      const body = await ledger(ctx, matchId, String(q))
      const evs = body.events ?? []
      for (const e of evs) console.log(eventLine(e))
      console.log(`${evs.length} events (seconds are doc time: seek to them directly)`)
      if (!evs.length && body.types) console.log(`askable kinds/types: ${JSON.stringify(body.types).slice(0, 600)}`)
      return 0
    },
  },
  momentMove({ ledger, timeoutMs: LEDGER_TIMEOUT_MS }),
  {
    name: 'decode',
    args: '<matchId>',
    does: 'the match document\'s decode state (revision against the decoder\'s); a document behind it, or none, is decoded now through a ledger ask, with progress at least every 5 s and the time it took',
    verdict: 'reads GET /api/matches/<id>/decode before and after: exit 0 only when the document is current at the end, 2 when the decode failed or there is no film, 4 when the ledger ask outlasts 300 s (with what it last saw) or the app is busy, 5 no server',
    detail: [
      '  node tools/theater.mjs decode <matchId>             state and revision; an outdated or undecoded match is decoded now, with progress',
    ],
    // The case re-decodes one outdated copied match (minutes): `drill --quick` skips it.
    drill: { needs: 'app', slow: true, run: async (ctx) => {
      const f = await (await fetch(`${ctx.server}/api/find?arena&limit=500`, { signal: AbortSignal.timeout(30000) })).json()
      // The find row's revision can lag the document (a ledger ask earlier in the drill re-decodes
      // it), so each candidate is confirmed by its own decode state before it is used.
      let row = null
      for (const r of (f.matches ?? []).filter((m) => m.decoded && m.docRevision && f.revision && m.docRevision < f.revision)) {
        const st = await decodeState(ctx, r.matchId)
        if (st && st.state !== 'current' && st.state !== 'none' && st.state !== 'failed') { row = r; break }
      }
      if (!row) return { skip: true, detail: `no copied arena match has a document behind revision ${f.revision ?? '?'} by its own decode state: nothing to re-decode` }
      const r = await ctx.tool(['decode', row.matchId], { timeoutMs: LEDGER_TIMEOUT_MS + 30000 })
      const started = r.out.includes(`re-decoding ${row.matchId} (document from an older decoder revision)`)
      const progress = (r.out.match(/^ {2}(queued|decoding|waiting|document current)/gm) ?? []).length
      // A progress line is owed for each PROGRESS_MS the decode took: none for a decode under it.
      const took = Number(r.out.match(/^re-decoded .* in ([\d.]+) s$/m)?.[1] ?? NaN)
      const owed = Number.isFinite(took) ? Math.floor((took * 1000) / PROGRESS_MS) : Infinity
      const ok = r.code === 0 && started && progress >= owed
      return { ok, detail: ok ? `${row.matchId} rev ${row.docRevision} -> ${f.revision}: ${progress} progress line(s), ${r.last}` : `exit ${r.code}, start line ${started}, ${progress} progress line(s): ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const [matchId] = argv
      if (!matchId) fail(1, 'decode <matchId>')
      const st = await decodeState(ctx, matchId)
      if (!st) {
        await getJSON(ctx, '/api/find?limit=1') // exit 5 when no server answers at all, 4 when it is busy
        fail(2, 'this build has no GET /api/matches/<id>/decode (too old)')
      }
      console.log(`${matchId}  ${st.state}  document rev ${st.docRevision || '-'}, decoder rev ${st.revision}`)
      if (st.state === 'none') fail(2, `${matchId}: no document and no film stored (not a copied match? find it with \`find\`)`)
      if (st.state === 'failed') fail(2, `${matchId}: this server already failed its decode (${st.error ?? 'no reason'}); the stored document is served as-is`)
      if (st.state === 'current') return 0
      await ledger(ctx, matchId, 'kind=spawn')
      const end = await decodeState(ctx, matchId)
      if (end?.state !== 'current') fail(2, `${matchId}: after the ledger ask the document is ${end?.state ?? '?'} (rev ${end?.docRevision || '-'} of ${end?.revision ?? '?'})${end?.error ? `: ${end.error}` : ''}`)
      console.log(`${matchId}  current  document rev ${end.docRevision}`)
      return 0
    },
  },
  {
    name: 'event',
    drives: true,
    args: '<matchId> <eventId>',
    does: 'the event finder\'s own step: the 3D view, a 2 s lead seek, paused, the orbit camera riding the event\'s object',
    verdict: null,
    detail: [
      '  node tools/theater.mjs event <matchId> <eventId>    the event finder reaches it: 2 s lead, paused, orbit riding its object',
    ],
    drill: null,
    legacy: true,
  },
]
