// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/state.mjs — the theater tool's STATE: what the page and the app report about themselves.
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
//
// `state` is a registry move (its own run): one line from stateLib.mjs, then the LATE notes.
import { createCdp } from '../cdp.mjs'
import { lateNote, soundNote } from '../notes.mjs'
import { stateLine, stateRecord, STATE_READ_JS } from '../stateLib.mjs'
import { diagnosticsOf, systemOf } from '../appInfo.mjs'
import { appOnPort, appsOf, readProcesses } from '../procs.mjs'
import { takeOpt } from '../toolMoves.mjs'
import REPORT_MOVES from './reports.mjs'

/**
 * The state record of the app on ctx's port (exits 5 with no app, 3 when the page does not answer).
 * The page read and the server's answers run at once. The PID, build commit and exe hash come
 * from the app's own server (`GET /api/system`); the process-table read (procs.mjs, one hidden
 * pwsh call: about 3.3 s of the old 3.3 s `state`) runs only when the server gives no PID.
 * `readProcs` is the fallback read (a test hands a fake).
 */
export async function readState(ctx, cdp, { readProcs = readProcesses } = {}) {
  const [page, sys, diag] = await Promise.all([cdp.evaluate(STATE_READ_JS), systemOf(ctx.server), diagnosticsOf(ctx.server)])
  let pid = sys.pid
  // A rig's app is not in this PC's process table: its server's PID or none.
  if (pid == null && !ctx.rig) {
    const read = readProcs()
    pid = read.error ? null : appOnPort(appsOf(read), ctx.port)?.pid ?? null
  }
  return stateRecord({ page, build: sys.build, diag, pid })
}

const STATE_ENTRY = {
  name: 'state',
  args: '[--json]',
  does: 'one line: route, match and map, film time and frame, playing and speed, pov, 2D/3D, exposure (with the ribbon compensation), changed layers, Diagnostics, build commit and exe hash, app PID; then the LATE notes',
  verdict: 'exit 6 WEDGED: <why> when #root is empty or the hash and __it3dState disagree (gap 12); 5 no app, 3 the page does not answer',
  detail: [
    '  node tools/theater.mjs state [--json]               one line (or one JSON object with --json): route, match id,',
    '                                                      the match\'s stage ("ready" once it is loaded) and',
    '                                                      map, film seconds and frame (__it3dPlayer.now()), playing and',
    '                                                      speed, pov (followed player, 1st/3rd/free/orbit), view 2D/3D,',
    '                                                      the scene exposure at the last render and the ribbon',
    '                                                      compensation at it ("exposure 0.277 (ribbon x6.96)", from',
    '                                                      __it3dPov, n/a without it),',
    '                                                      changed layers (__it3dLayers, n/a without it), Diagnostics,',
    '                                                      the build and the app\'s host PID (GET /api/system;',
    '                                                      the process table only when the server gives no PID);',
    '                                                      then LATE LINKS / LATE POOLS / SOUND lines.',
    '                                                      A wedged page (#root empty, hash and state disagree) prints',
    '                                                      WEDGED: <why> and exits 6',
  ],
  drill: { needs: 'app', run: async (ctx) => {
    const r = await ctx.tool(['state', '--json'])
    let rec = null
    try { rec = JSON.parse(r.out.trim().split(/\r?\n/)[0]) } catch {}
    const ok = r.code === 0 && rec && 'route' in rec && 'film' in rec && Number.isInteger(rec.pid) && rec.wedged === null
    return { ok, detail: ok ? `route ${rec.route}, pid ${rec.pid}, ${rec.build ? `commit ${rec.build.commit}` : 'no build'}` : `exit ${r.code}: ${r.last}` }
  } },
  run: async (ctx, argv) => {
    const json = takeOpt(argv, 'json', { value: false })
    const cdp = createCdp({ port: ctx.port, page: ctx.page, cmd: 'state', rest: argv })
    await cdp.connect()
    const rec = await readState(ctx, cdp)
    if (json) console.log(JSON.stringify(rec))
    else {
      console.log(stateLine(rec))
      await lateNote(cdp.send)
      await soundNote(cdp.send)
    }
    cdp.close()
    if (rec.wedged) {
      console.log(`WEDGED: ${rec.wedged}`)
      return 6
    }
    return 0
  },
}

export default [
  STATE_ENTRY,
  {
    name: "links",
    args: "[--all]",
    does: "shader programs a draw linked while the match was on",
    verdict: null,
    detail: [
      "  node tools/theater.mjs links [--all]              shader programs a draw linked while the match was on",
      "                                                      screen (each one froze the view); --all adds the load's;",
      "                                                      exits 6 on a match on its own draw thread; --brief prints only",
      "                                                      the LATE notes other moves end with (NOT CHECKED there, exit 0)",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "effects",
    args: "[n] [--reset]",
    does: "the act step's CPU ms by layer and effect (effectCost3d)",
    verdict: null,
    detail: [
      "  node tools/theater.mjs effects [n] [--reset]      the act step's CPU ms by layer and effect (effectCost3d), read",
      "                                                      where the scene draws: the page or its own draw thread.",
      "                                                      A placed level effect's systems, particles, blending and",
      "                                                      skip reasons: eval `__it3dEffectDebug('<effect id>')` once",
      "                                                      (arms it), let a frame draw, then eval",
      "                                                      \"JSON.stringify(window.__it3dEffectDebug('<effect id>').systems)\"",
      "                                                      (each row's `level`, levelEffectDebug3d.ts); a held weapon's",
      "                                                      idle effect or one particle id ('029c944c') gives `idle` rows",
      "                                                      (idleEffectDebug3d.ts) the same way",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "draws",
    args: "[--why] [n]",
    does: "the one-frame draw census per pass, and with --why which material properties split shared programs",
    verdict: null,
    detail: [
      "  node tools/theater.mjs draws [n]                    the one-frame draw census (drawCensus3d): sets",
      "                                                      window.__it3dDrawCensus, wakes the view so a paused",
      "                                                      one renders the frame, and prints per pass its total",
      "                                                      draws and program switches, then the top n (default",
      "                                                      15) groups by draws (scene child / material type /",
      "                                                      mesh kind) with draws, materials, programs, triangles,",
      "                                                      and on a group with any, `N empty`: draws submitted",
      "                                                      with nothing to draw (drawCensus3d's emptyDraw)",
      "                                                      (read-only: the frame draws exactly what it would)",
      "  node tools/theater.mjs draws --why [n]              the same census, then per pass the top n (default",
      "                                                      12) programs used by 2+ materials by material count:",
      "                                                      which properties differ between those materials",
      "                                                      (uniform names, map/color/roughness/..., side,",
      "                                                      transparent, blending, depthWrite, polygonOffset,",
      "                                                      onBeforeRender, userData keys), with counts, and one",
      "                                                      sample object name (read-only, census frame only)",
    ],
    drill: null,
    legacy: true,
  },
  ...REPORT_MOVES,
  {
    name: "console",
    args: "[seconds] [--stack] [--objects]",
    does: "the page's exceptions and console errors over some seconds, grouped",
    verdict: null,
    detail: [
      "  node tools/theater.mjs console [seconds] [--stack] [--objects]   the page's exceptions and console errors over",
      "                                                      <seconds>; --stack names what logged each error, --objects",
      "                                                      describes the geometry it logged (counts, vertices not finite)",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "nodes",
    args: "<id> [...]",
    does: "the elements behind DOM node ids from a trace: tag, class, size, paint effects",
    verdict: null,
    detail: [
      "  node tools/theater.mjs nodes <id> [...]             the elements behind DOM node ids from a trace (Paint events'",
      "                                                      nodeId, a layer's owner node): tag, class, size, paint effects",
    ],
    drill: null,
    legacy: true,
  },
]
