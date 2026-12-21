// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/momentMove.mjs — the FIND move `moment`: a provably hip or provably scoped first-person
// moment of one player, from the match ledger alone (no page, no seek). The rule and its margins
// are momentLib.mjs (momentLib.test.mjs); this file reads the ledger and prints.
//
// It is a factory: find.mjs hands it its ledger reader (the decode-aware ask with progress lines),
// so a never-opened copied match is decoded on the first ask the way `events` does it.
import { fail } from '../cdp.mjs'
import { rosterFromLedger, resolvePlayerIn } from '../playersLib.mjs'
import { checkMoment, MOMENT_USAGE, momentLines, parseMomentArgs, pickMoment, resolveWeapon } from '../momentLib.mjs'

const KINDS = 'spawn,zoom,stance,hand'

/** The `moment` entry; <ledger>(ctx, matchId, query) answers the ledger body or exits. */
export default function momentMove({ ledger, timeoutMs }) {
  return {
    name: 'moment',
    args: '<matchId> <player> hip|scoped [--weapon <key or name>] [--near <s>]',
    does: 'a provably hip (clear of every scope-in by 1 s, of sprint/slide/clamber by 0.3 s, 1 s before death; --weapon: held, not inferred) or provably scoped (at the span\'s max level, held weapon) first-person moment of one player, from the ledger',
    verdict: 'rules over the ledger\'s spawn, zoom, stance and hand spans, every candidate a film frame: exit 0 with the time, frame and the spans it ruled on; 3 no moment (the rule that removed the last candidate and what each removed); 1 bad arguments or an unknown player; 2 not decoded; 5 no server',
    detail: [
      `  node tools/theater.mjs ${MOMENT_USAGE}`,
      '                                                      player: gamertag, part of one, or xuid; --near: doc seconds (else the earliest)',
      '                                                      prints the life, zoom, stance and hand spans ruled on, a line per rule, then',
      '                                                      moment <hip|scoped> <player> at <t> s (frame <F>): <why>',
    ],
    drill: { needs: 'match', run: async (ctx) => {
      const id = ctx.matchId ?? ctx.match
      const res = await fetch(`${ctx.server}/api/matches/${encodeURIComponent(id)}/ledger?kind=${KINDS}`, { signal: AbortSignal.timeout(timeoutMs) })
      const body = await res.json()
      const all = body.events ?? []
      // The player with the longest held max-level stretch: the likeliest to have a scoped moment.
      const zooms = all.filter((e) => e.kind === 'zoom' && e.actor?.xuid)
      if (!zooms.length) return { skip: true, detail: `${id}: the ledger has no zoom span` }
      const score = (e) => (e.facts?.weaponFrom === 'held' ? (e.facts?.endMs ?? e.ms) - e.ms : 0)
      const xuid = zooms.reduce((p, e) => (score(e) > score(p) ? e : p)).actor.xuid
      const mine = all.filter((e) => e.actor?.xuid === xuid)
      const out = []
      for (const mode of ['hip', 'scoped']) {
        const r = await ctx.tool(['moment', id, xuid, mode], { timeoutMs })
        const m = r.out.match(new RegExp(`^moment ${mode} .* at ([\\d.]+) s \\(frame (\\d+)\\)`, 'm'))
        if (r.code !== 0 || !m) return { ok: false, detail: `moment ${mode}: exit ${r.code}: ${r.last}` }
        const ms = Number(m[1]) * 1000
        const bad = checkMoment(mode, mine, ms)
        if (bad) return { ok: false, detail: `moment ${mode}: ${bad}` }
        out.push(`${mode} ${m[1]} s`)
      }
      return { ok: true, detail: `${id} player ${xuid}: ${out.join(', ')}, each checked against the ledger's zoom spans` }
    } },
    run: async (ctx, argv) => {
      const a = parseMomentArgs(argv)
      if (a.error) fail(1, a.error)
      // The roster from the lives (every player has one), resolved the way the other moves do.
      const lives = await ledger(ctx, a.matchId, 'kind=spawn')
      const who = resolvePlayerIn(rosterFromLedger(lives), a.player)
      if (!who.player) fail(1, who.error)
      const p = who.player
      const body = await ledger(ctx, a.matchId, `kind=${KINDS}&player=${encodeURIComponent(p.xuid)}`)
      const events = (body.events ?? []).filter((e) => e.actor?.xuid === p.xuid)
      if (!Object.keys(body.types ?? {}).some((k) => k.startsWith('hand/'))) {
        console.log('note: this server lists no hand spans (a build before kind=hand): --weapon cannot be proven for hip')
      }
      let weaponKey = null
      if (a.weapon) {
        const keys = events.filter((e) => e.kind === 'hand' || e.kind === 'zoom').map((e) => e.type)
        const w = resolveWeapon(keys, a.weapon)
        if (!w.key) {
          if (w.code === 3) { console.log(`no moment ${a.mode} ${p.gamertag}: ${w.error}`); return 3 }
          fail(1, w.error)
        }
        weaponKey = w.key
      }
      const pick = pickMoment({ mode: a.mode, events, weaponKey, nearS: a.nearS, frameIntervalMs: body.clock?.frameIntervalMs })
      for (const l of momentLines({ mode: a.mode, playerName: p.gamertag, pick })) console.log(l)
      return pick.ok ? 0 : 3
    },
  }
}
