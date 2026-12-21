// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/povMoves.mjs — the POV letter's registry moves with their own run: `pov` (and `follow`,
// its alias) and `view`. Each sets the view the way the viewer does (`__it3dPlayer.follow`, which
// is userSetViewpoint, and the transport's own camera buttons) and returns only when
// `window.__it3dPov()` reads the new view back (povLib.mjs has the rules). moves/pov.mjs lists them.
import { createCdp } from '../cdp.mjs'
import { drillPlayers, resolvePlayerOnPage } from '../playersLib.mjs'
import { clickButtonJs, LAND_MS, parsePovArgs, parseViewArg, POLL_MS, povLanded, povLeaves2d, readPhrase, viewLanded } from '../povLib.mjs'

const POV_JS = 'window.__it3dPov ? window.__it3dPov() : null'

/** Polls the read every POLL_MS up to LAND_MS, printing each read that differs: the last read and whether it landed. */
async function untilLanded(cdp, landed) {
  const t0 = Date.now()
  let last
  let lastPhrase = null
  for (;;) {
    last = await cdp.evaluate(POV_JS)
    const phrase = readPhrase(last)
    if (phrase !== lastPhrase) {
      console.log(`  +${String(Date.now() - t0).padStart(5)} ms  ${phrase}`)
      lastPhrase = phrase
    }
    if (landed(last)) return { read: last, ok: true, ms: Date.now() - t0 }
    if (Date.now() - t0 >= LAND_MS) return { read: last, ok: false, ms: Date.now() - t0 }
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
}

// The registry's dispatch has already checked the hooks each entry names in needsHooks
// (hooksLib.mjs: one evaluate, exit 6 naming the missing one, or "no match open").
async function connected(ctx, name, argv) {
  const cdp = createCdp({ port: ctx.port, page: ctx.page, cmd: name, rest: argv })
  await cdp.connect()
  return cdp
}

async function runPov(ctx, argv, name) {
  const want = parsePovArgs(argv)
  if (want.error) { console.log(`FAIL ${want.error}`); return 1 }
  const cdp = await connected(ctx, name, argv)
  if (!cdp) return 6
  let player = null
  if (!want.free) {
    // The player from the match's own ledger (playersLib.mjs): a gamertag or part of one, an
    // xuid, a team slot (red:2) or `followed`.
    const r = await resolvePlayerOnPage({ evaluate: cdp.evaluate, server: ctx.server, who: want.who })
    if (r.error) { console.log(`FAIL ${r.error}`); cdp.close(); return r.code }
    player = { xuid: r.player.xuid, name: r.player.gamertag }
  }
  // A 3D view asked from 2D: leave 2D first, the way `view 3d` does (its button, then the read).
  if (povLeaves2d(await cdp.evaluate(POV_JS), want)) {
    console.log('  in 2D: leaving it for the 3D view first')
    if (!(await cdp.evaluate(clickButtonJs(['3D'])))) { console.log('FAIL no "3D" button on the page to leave 2D'); cdp.close(); return 2 }
    const flat = await untilLanded(cdp, (x) => viewLanded(x, '3d'))
    if (!flat.ok) { console.log(`FAIL the page did not leave 2D in ${LAND_MS / 1000} s; last read: ${readPhrase(flat.read)}`); cdp.close(); return 7 }
  }
  await cdp.evaluate(`window.__it3dPlayer.follow(${JSON.stringify(player?.xuid ?? null)})`)
  if (want.camera) {
    // The camera after the viewpoint: the transport's own button, once the follow has landed.
    const first = await untilLanded(cdp, (r) => povLanded(r, { xuid: player.xuid }))
    if (!first.ok) { console.log(`FAIL the viewpoint did not reach ${player.name} in ${LAND_MS / 1000} s; last read: ${readPhrase(first.read)}`); cdp.close(); return 7 }
    const label = want.camera === '1st' ? '1st' : '3rd'
    if (!(await cdp.evaluate(clickButtonJs([label, `${label} person`])))) { console.log(`FAIL no "${label}" button on the page`); cdp.close(); return 2 }
  }
  const r = await untilLanded(cdp, (x) => povLanded(x, { free: want.free, xuid: player?.xuid, camera: want.camera }))
  cdp.close()
  if (!r.ok) { console.log(`FAIL the view did not land in ${LAND_MS / 1000} s (wanted ${want.free ? 'free' : `${player.name}${want.camera ? ` ${want.camera}` : ''}`}); last read: ${readPhrase(r.read)}`); return 7 }
  console.log(`pov ${readPhrase(r.read)} (read back after ${r.ms} ms)`)
  return 0
}

// The drill's players come from the match ledger, each alive or not at the film's time
// (__it3dPlayer.lifeAt): playersLib.mjs drillPlayers, never a page control.
async function povDrill(ctx, verb) {
  const got = await drillPlayers(ctx)
  if (got.error) return { ok: false, detail: got.error }
  const p = got.players.find((x) => x.alive)
  if (!p) return { ok: false, detail: `no player alive at the film's time among ${got.players.length} the ledger names` }
  // From 2D first: 1st must leave it (the firstplay cold run's case).
  const flat = await ctx.tool(['view', '2d'], { timeoutMs: 20000 })
  if (flat.code !== 0) return { ok: false, detail: `view 2d exit ${flat.code}: ${flat.last}` }
  const a = await ctx.tool([verb, p.xuid, '1st'], { timeoutMs: 30000 })
  const b = await ctx.tool([verb, p.xuid, '3rd'], { timeoutMs: 20000 })
  const ok = a.code === 0 && / 1st, view 3d /.test(a.last) && b.code === 0 && / 3rd, view 3d /.test(b.last)
  return { ok, detail: ok ? `from 2D, ${verb} 1st then 3rd read back in 3D (${a.last.match(/after (\d+) ms/)?.[1]} ms, ${b.last.match(/after (\d+) ms/)?.[1]} ms)` : `1st exit ${a.code}: ${a.last} / 3rd exit ${b.code}: ${b.last}` }
}

const POV_HOOKS = ['__it3dPov', '__it3dPlayer.follow']

const POV_DETAIL = [
  '  node tools/theater.mjs pov <player|free> [1st|3rd]   the viewpoint as the viewer\'s pick sets it',
  '                                                      (<player>: a gamertag or a unique part of one, an xuid, a team',
  '                                                      slot red:2 / blue:1 / t0:2, or followed; from the match ledger)',
  '                                                      (__it3dPlayer.follow, userSetViewpoint), then the camera',
  '                                                      button; from 2D, a 1st/3rd/free ask leaves 2D first (the',
  '                                                      3D button, read back); returns when window.__it3dPov() reads it back',
  '                                                      (polls every 100 ms, prints each read, exit 7 after 10 s)',
]

export default [
  {
    name: 'pov',
    needsHooks: POV_HOOKS,
    drives: true,
    args: '<player|free> [1st|3rd]',
    does: 'sets the viewpoint (a player, or the free camera) and optionally 1st or 3rd person (leaving 2D first for either), and returns when the page reads it back',
    verdict: 'polls window.__it3dPov() every 100 ms up to 10 s, printing each read; exit 7 with the last read when it does not land, 2 no such player (listing the ledger roster) or an ambiguous part of a gamertag (listing the matches), 6 a build without the read',
    detail: POV_DETAIL,
    drill: { needs: 'match', run: (ctx) => povDrill(ctx, 'pov') },
    run: (ctx, argv) => runPov(ctx, argv, 'pov'),
  },
  {
    name: 'follow',
    needsHooks: POV_HOOKS,
    drives: true,
    args: '<player|free> [1st|3rd]',
    does: 'an alias of pov',
    verdict: 'as pov: exit 7 with the last read when the view does not read back in 10 s',
    detail: POV_DETAIL,
    drill: { needs: 'match', run: (ctx) => povDrill(ctx, 'follow') },
    run: (ctx, argv) => runPov(ctx, argv, 'follow'),
  },
  {
    name: 'view',
    needsHooks: ['__it3dPov'],
    drives: true,
    args: '<1st|3rd|free|orbit|3d|2d>',
    does: 'clicks the camera button (1st, 3rd, Free, Orbit, 3D or 2D) and returns when the page reads the new view back',
    verdict: 'polls window.__it3dPov() every 100 ms up to 10 s, printing each read; exit 7 with the last read when it does not land, 2 no such button',
    detail: ['  node tools/theater.mjs view <1st|3rd|free|orbit|3d|2d>   the transport\'s camera button; returns on the readback'],
    drill: { needs: 'match', run: async (ctx) => {
      const a = await ctx.tool(['view', 'free'], { timeoutMs: 20000 })
      const b = await ctx.tool(['view', '2d'], { timeoutMs: 20000 })
      const c = await ctx.tool(['view', '3d'], { timeoutMs: 20000 })
      const ok = a.code === 0 && b.code === 0 && / view 2d /.test(b.last) && c.code === 0 && / view 3d /.test(c.last)
      return { ok, detail: ok ? 'free, 2d, 3d each read back' : `free ${a.code}: ${a.last} / 2d ${b.code}: ${b.last} / 3d ${c.code}: ${c.last}` }
    } },
    run: async (ctx, argv) => {
      const want = parseViewArg(argv[0])
      if (want.error) { console.log(`FAIL ${want.error}`); return 1 }
      const cdp = await connected(ctx, 'view', argv)
      if (!cdp) return 6
      if (!(await cdp.evaluate(clickButtonJs([want.label, `${want.label} person`])))) { console.log(`FAIL no "${want.label}" button on the page (is a match open?)`); cdp.close(); return 2 }
      const r = await untilLanded(cdp, (x) => viewLanded(x, want.word))
      cdp.close()
      if (!r.ok) { console.log(`FAIL view ${want.word} did not land in ${LAND_MS / 1000} s; last read: ${readPhrase(r.read)}`); return 7 }
      console.log(`view ${readPhrase(r.read)} (read back after ${r.ms} ms)`)
      return 0
    },
  },
]
