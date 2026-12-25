// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// playersLib.mjs — the one player resolver every theater move uses (pov, follow,
// warmpass and the drill's player lists).
//
// The roster comes from the match's data, never a page control: the match ledger
// (`GET /api/matches/<id>/ledger`, cmd/infinite-theater-3d/serve_ledger.go) names every actor and
// target with xuid, gamertag, team and slot. Before this, every move read the players off the
// viewer's `select[aria-label=Viewpoint]`; the viewer replaced that menu with a "Followed player"
// button, and every drill case and move that resolved a player from it found nobody ("no alive
// player to follow", "no player in the Viewpoint menu").
//
// What a caller may name (resolvePlayerIn):
//   a gamertag, case ignored                 "Player One", "player one"
//   a part of one (a unique prefix or substring; an ambiguous one is exit 2 listing the matches)
//   an xuid                                  "2533274800000000"
//   a team slot, 1-based in the roster's team order (slot, then first seen)
//                                            "blue:1", "red:2", "eagle:1", "cobra:3", "t0:2"
//   followed                                 the player the view follows (window.__it3dPov().followed)
// An unknown name is exit 2 listing who is there.
//
// Team colors: team 0 is Eagle (blue), team 1 is Cobra (red), as web/src/lib/halo/teamNames.ts
// names them (Halo Infinite's team_id order).
//
// Alive at a film time: window.__it3dPlayer.lifeAt(xuid, docMs) on the page (markAlive takes the
// answers). The pure part is tested with a fake ledger (playersLib.test.mjs).

/** Team words -> team id (teamNames.ts: 0 Eagle, 1 Cobra). */
export const TEAM_WORDS = { blue: 0, eagle: 0, red: 1, cobra: 1 }
const TEAM_COLOR = { 0: 'blue', 1: 'red' }

/** A team id as a caller can type it: "blue (t0)", "t3". */
export const teamWord = (t) => (t == null ? 'no team' : TEAM_COLOR[t] ? `${TEAM_COLOR[t]} (t${t})` : `t${t}`)

/**
 * The roster from a ledger answer ({ events: [{ actor, target }] }): [{ xuid, gamertag, team,
 * slot }], each player once (by xuid), ordered by team, then slot, then first seen. A gamertag
 * missing on one event is taken from another.
 */
export function rosterFromLedger(body) {
  const byXuid = new Map()
  let seen = 0
  for (const e of body?.events ?? []) {
    for (const p of [e.actor, e.target]) {
      if (!p?.xuid) continue
      let r = byXuid.get(p.xuid)
      if (!r) { r = { xuid: String(p.xuid), gamertag: null, team: null, slot: null, seen: seen++ }; byXuid.set(p.xuid, r) }
      if (!r.gamertag && p.gamertag) r.gamertag = String(p.gamertag)
      if (r.team == null && typeof p.team === 'number') r.team = p.team
      if (r.slot == null && typeof p.slot === 'number') r.slot = p.slot
    }
  }
  const order = (a, b) => (a.team ?? 1e9) - (b.team ?? 1e9) || (a.slot ?? 1e9) - (b.slot ?? 1e9) || a.seen - b.seen
  return [...byXuid.values()].sort(order).map(({ seen: _s, ...r }) => ({ ...r, gamertag: r.gamertag ?? r.xuid }))
}

/** The roster as one line: "blue (t0): A, B; red (t1): C, D". */
export function rosterLine(roster) {
  if (!roster?.length) return '(nobody: the match ledger names no player)'
  const teams = [...new Set(roster.map((p) => p.team))]
  return teams.map((t) => `${teamWord(t)}: ${roster.filter((p) => p.team === t).map((p) => p.gamertag).join(', ')}`).join('; ')
}

/** `red:2`, `blue:1`, `t0:2` -> { team, n } (n 1-based), or null when <who> is no team slot. */
export function parseTeamSlot(who) {
  const m = /^(red|blue|eagle|cobra|t(\d+)):(\d+)$/i.exec(String(who).trim())
  if (!m) return null
  const team = m[2] != null ? Number(m[2]) : TEAM_WORDS[m[1].toLowerCase()]
  return { team, n: Number(m[3]) }
}

/**
 * The player <who> names among <roster> ({ xuid, gamertag, team }): { player } or { code: 2,
 * error } naming who is there (or the matches, for an ambiguous part of a gamertag). `followed`
 * is the followed player's xuid (null: the free camera).
 */
export function resolvePlayerIn(roster, who, { followed = undefined } = {}) {
  const w = String(who ?? '').trim()
  const have = `have: ${rosterLine(roster)}`
  if (!w) return { code: 2, error: `name a player; ${have}` }
  const lw = w.toLowerCase()
  if (lw === 'followed') {
    if (followed === undefined) return { code: 2, error: 'followed: the page did not say who it follows (a build without window.__it3dPov)' }
    if (!followed) return { code: 2, error: `followed: the view follows nobody (the free camera); ${have}` }
    const p = roster.find((x) => x.xuid === followed)
    return p ? { player: p } : { code: 2, error: `followed: the view follows ${followed}, whom the ledger does not name; ${have}` }
  }
  const byXuid = roster.find((p) => p.xuid === w || p.xuid.toLowerCase() === lw)
  if (byXuid) return { player: byXuid }
  const slot = parseTeamSlot(w)
  if (slot) {
    const team = roster.filter((p) => p.team === slot.team)
    const p = team[slot.n - 1]
    return p ? { player: p } : { code: 2, error: `no ${teamWord(slot.team)} player ${slot.n}: that team has ${team.length}; ${have}` }
  }
  const exact = roster.filter((p) => p.gamertag.toLowerCase() === lw)
  if (exact.length === 1) return { player: exact[0] }
  const prefix = roster.filter((p) => p.gamertag.toLowerCase().startsWith(lw))
  if (prefix.length === 1) return { player: prefix[0] }
  const part = prefix.length > 1 ? prefix : roster.filter((p) => p.gamertag.toLowerCase().includes(lw))
  if (part.length === 1) return { player: part[0] }
  if (part.length > 1) return { code: 2, error: `"${w}" names ${part.length} players: ${part.map((p) => p.gamertag).join(', ')}; type more of the gamertag` }
  return { code: 2, error: `no player "${w}"; ${have}` }
}

/**
 * The roster with `alive` at a film time, from <lives> (xuid -> lifeAt's answer). A player whose
 * answer is missing or an error is not counted alive: a case that needs a live player never picks
 * one it cannot prove alive.
 */
export function markAlive(roster, lives) {
  return roster.map((p) => {
    const l = lives?.[p.xuid]
    return { ...p, alive: !!l && !l.error && l.alive === true }
  })
}

/** The page expression that answers { xuid: lifeAt(xuid, ms) } for <xuids> at doc <ms> (now when null). */
export function livesJs(xuids, ms = null) {
  return `(() => { const p = window.__it3dPlayer; if (!p || typeof p.lifeAt !== 'function') return null; const ms = ${ms == null ? 'p.now().seconds * 1000' : Number(ms)}; const out = {}; for (const x of ${JSON.stringify(xuids)}) { try { out[x] = p.lifeAt(x, ms) } catch (e) { out[x] = { error: String(e) } } } return out })()`
}

/** The page expression that answers [[seconds, [xuids alive then]], ...], one row a second over <from>..<to> (doc seconds). */
export function aliveRowsJs(xuids, from, to) {
  return `(() => { const p = window.__it3dPlayer; if (!p || typeof p.lifeAt !== 'function') return null; const rows = []; for (let s = ${Math.max(0, Math.floor(from))}; s <= ${Math.floor(to)}; s++) rows.push([s, ${JSON.stringify(xuids)}.filter((x) => { try { const l = p.lifeAt(x, s * 1000); return !!l && !l.error && l.alive === true } catch { return false } })]); return rows })()`
}

/**
 * The time nearest <at> when at least two players are alive and were for the 3 s before, from
 * aliveRowsJs rows: { at, players: [xuids] }, or null.
 */
export function liveMoment(rows, at) {
  const by = new Map(rows ?? [])
  let best = null
  for (const [s, now] of rows ?? []) {
    const players = now.filter((x) => [1, 2, 3].every((k) => by.get(s - k)?.includes(x)))
    if (players.length >= 2 && (!best || Math.abs(s - at) < Math.abs(best.at - at))) best = { at: s, players }
  }
  return best
}

/** The followed xuid as the page reads it (window.__it3dPov), undefined when the build has no read. */
export const FOLLOWED_JS = 'window.__it3dPov ? (window.__it3dPov()?.followed ?? null) : undefined'

/**
 * The open match's roster: { roster, matchId } or { error } (no match open, the ledger did not
 * answer). <evaluate> reads the page, <server> is the app server's base URL.
 */
export async function loadRoster({ evaluate, server, fetchImpl = fetch }) {
  const matchId = await evaluate('window.__it3dState?.matchId ?? null')
  if (!matchId) return { error: 'no match open (window.__it3dState has no matchId): open an arena match first' }
  try {
    const r = await fetchImpl(`${server}/api/matches/${encodeURIComponent(matchId)}/ledger`, { signal: AbortSignal.timeout(15000) })
    if (!r.ok) return { error: `the match ledger answered HTTP ${r.status} for ${matchId}` }
    return { roster: rosterFromLedger(await r.json()), matchId }
  } catch (e) {
    return { error: `the match ledger did not answer (${server}): ${e?.message ?? e}` }
  }
}

/**
 * <who> resolved on the open match: { player } or { code, error }. Reads the followed player
 * only when asked for `followed`.
 */
export async function resolvePlayerOnPage({ evaluate, server, who, fetchImpl = fetch }) {
  const got = await loadRoster({ evaluate, server, fetchImpl })
  if (got.error) return { code: 2, error: got.error }
  const followed = String(who ?? '').trim().toLowerCase() === 'followed' ? await evaluate(FOLLOWED_JS) : undefined
  return resolvePlayerIn(got.roster, who, { followed })
}

/**
 * The drill's players over theater.mjs itself (ctx.tool, ctx.server): the roster from the ledger,
 * each marked alive at the film's time. { players } or { error }.
 */
export async function drillPlayers(ctx) {
  const lastJson = (r) => { try { return JSON.parse(r.out.trim().split(/\r?\n/).at(-1)) } catch { return undefined } }
  const id = await ctx.tool(['eval', 'JSON.stringify(window.__it3dState?.matchId ?? null)'], { timeoutMs: 15000 })
  const evaluate = async () => lastJson(id) ?? null
  const got = await loadRoster({ evaluate, server: ctx.server })
  if (got.error) return { error: got.error }
  if (!got.roster.length) return { error: `the ledger of ${got.matchId} names no player` }
  const lv = await ctx.tool(['eval', `JSON.stringify(${livesJs(got.roster.map((p) => p.xuid))})`], { timeoutMs: 15000 })
  const lives = lastJson(lv)
  if (!lives) return { error: `no lifeAt answers (eval exit ${lv.code}: ${lv.last})` }
  return { players: markAlive(got.roster, lives) }
}
