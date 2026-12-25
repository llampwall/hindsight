// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/slot.mjs — the theater tool's SLOT: the app itself: open, install, close, priority, builds.
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import SLOT_MOVES from './slotMoves.mjs'
import HEAVY from './heavyMove.mjs'
import WATCH from './watchMove.mjs'
import { RIG_MOVE } from '../rigMoves.mjs'

/** install's drill opens and closes no app: it checks the refusal that comes before anything is closed. */
async function installDrill(ctx) {
  if (ctx.rig || process.env.THEATER_RIG) return { skip: true, detail: "a rig target installs through its own command" }
  const file = path.join(os.tmpdir(), `theater-drill-install-${process.pid}`)
  fs.writeFileSync(file, "")
  try {
    const r = await ctx.tool(["install", process.execPath, "--dist", path.join(file, "dist", "hindsight.exe"), "--data", os.tmpdir()], { timeoutMs: 60000 })
    if (r.code === 9 || r.code === 10) return { skip: true, detail: r.last }
    const ok = r.code === 1 && /no folder to install into/.test(r.last)
    return { ok, detail: ok ? "a folder that cannot be made is refused by name before anything is closed" : `exit ${r.code}: ${r.last}` }
  } finally {
    fs.rmSync(file, { force: true })
  }
}

export default [
  {
    name: "open",
    drives: true,
    args: "<matchId> [--quality <standard|high|saved>] [--my-settings]",
    does: "opens a match through tools/open-match.mjs and returns when it is ready",
    verdict: "open-match.mjs reads window.__it3dState: exit 0 ready, 2 error, 3 stalled, 4 timed out, 5 no app on the port, 7 the page opened at another map quality than --quality (6: a build that cannot choose)",
    detail: [
      "  node tools/theater.mjs open <matchId>               open the match and return when ready (tools/open-match.mjs)",
      "      The match opens on the measuring settings (1080p, fov 104, nothing else stored): applied first, with",
      "      the player's own saved, and printed as a SETTINGS line. --my-settings opens on the player's own.",
      "      --quality is for this open only and never changes the app's setting. Without it: Standard for",
      "      open, install --match, readycheck and the drill; High for clip, compare and autoexport.",
      "      saved: the app's own setting. look and record use the match as it is open (state says at",
      "      which quality): for a picture to show, open <matchId> --quality high first.",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "install",
    drives: true,
    args: "<exe> [--data <folder>] [--match <id>] [--quality <standard|high|saved>] [--my-settings] [--priority <idle|below|normal|above>]",
    does: "closes the installed app, swaps the exe in dist (made when missing; old to .exe~), launches it at BelowNormal and waits for its rebuilds",
    verdict: "prints the data folder; exit 1 (nothing closed) when that is the user's own and --data did not name it, or when the folder to install into cannot be made, 3 the old app or its ports still busy after 30 s, 2 the new app exited before its port opened, 4 no port 60 s after launch; then waits for the build queue as builds does",
    detail: [
      "  node tools/theater.mjs install <exe> [--match <id>] close the installed app (its own close, else by PID after",
      "                                                      10 s), wait for it to exit and its",
      "                                                      ports to free, swap the exe in dist (old one to .exe~),",
      "                                                      launch with the dev port at BelowNormal priority",
      "                                                      (its whole tree: the Go server and its",
      "                                                      msedgewebview2.exe children; --priority overrides,",
      "                                                      default below), set once CDP answers and once more",
      "                                                      ~10 s later (Chromium can start a GPU process or",
      "                                                      extra renderer at its own priority in between),",
      "                                                      wait for its rebuilds to finish (as `builds`), open",
      "                                                      the match",
      "  node tools/theater.mjs install --rig <r> --exe <exe> on a rig: copy the exe beside the installed one over",
      "                                                      ssh, compare hashes, stop with the rig's control",
      "                                                      command, swap (old one to <exe>~), launch --rig;",
      "                                                      install <exe> --rig <r> and $env:THEATER_RIG=<r>",
      "                                                      read the same (a word naming a file is the exe)",
      "  node tools/theater.mjs install --rig <r> <ref>       the same after the rig entry's build command",
    ],
    drill: { needs: "none", run: installDrill },
    legacy: true,
  },
  {
    name: "launch",
    drives: true,
    args: "[<exe>] [--data <folder>] [--ignore <pid>[,<pid>]] [--match <id>] [--quality <standard|high|saved>] [--my-settings] [--priority <idle|below|normal|above>]",
    does: "starts an exe where it lies (default dist\\hindsight.exe) as install does, copying and closing nothing; refuses while another app is open",
    verdict: "prints the data folder and the PID; exit 1 no such exe or the data folder is the user's own and --data did not name it, 2 the process table could not be read or the app exited before its port opened, 3 an app is open (its PID and path) or the ports are busy after 30 s, 4 no port 60 s after launch; then waits for the build queue as builds does",
    detail: [
      "  node tools/theater.mjs launch [<exe>]               list the running apps and refuse while one is open",
      "                                                      (--ignore <pid> starts beside it: its ports must not be",
      "                                                      the ones this app needs), then start the exe with the",
      "                                                      dev port at BelowNormal priority, wait for its rebuilds",
      "                                                      and, with --match, open the match. For a build that is",
      "                                                      already where it should run; a new one for dist: install",
      "      --data <folder>  the data folder, for install too. Without it the app's own order: IT3D_DATA_DIR,",
      "      the checkout the exe is in, the user's own folder, which is refused unless named.",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "builds",
    args: "",
    does: "waits until the app's build queue is idle, printing each change",
    verdict: null,
    detail: [
      "  node tools/theater.mjs builds                       wait until the app's build queue is idle, printing",
      "                                                      each change (never hand-write a wait on /api/builds)",
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const r = await ctx.tool(['builds'], { timeoutMs: 120000 })
      return { ok: r.code === 0, detail: r.code === 0 ? 'build queue idle' : `exit ${r.code}: ${r.last}` }
    } },
    legacy: true,
  },
  {
    name: "close",
    drives: true,
    args: "[--force] [--pid <n>]",
    does: "closes the whole process tree of the app on the dev port (graceful, else by PID), never mid-load without --force",
    verdict: "refuses (nonzero) while the page reports a load in progress or does not answer; after the close, names every PID still running",
    detail: [
      "  node tools/theater.mjs close [--force] [--pid <n>]  closes the whole tree of the app on the dev port,",
      "                                                      found from its HOST process (its own graceful",
      "                                                      close, else taskkill /F by PID, children before",
      "                                                      parents, every descendant included); what to close",
      "                                                      a checked app with, never Stop-Process on the main",
      "                                                      PID alone. Refuses while the page reports a load in",
      "                                                      progress (or does not answer) unless --force;",
      "                                                      --pid names the host directly instead of looking",
      "                                                      it up from the CDP port",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "priority",
    drives: true,
    args: "<idle|below|normal|above>",
    does: "sets a Windows priority class on the whole tree of the app on the dev port, printing each PID, name and new class",
    verdict: null,
    detail: [
      "  node tools/theater.mjs priority <idle|below|normal|above>   sets that Windows priority class on the",
      "                                                      whole process tree of the app already running on",
      "                                                      the dev port (found from its HOST process, not the",
      "                                                      WebView2 process that happens to own the port),",
      "                                                      printing each PID, its name and its new class; for",
      "                                                      an app a check left at Normal while Jordan is using",
      "                                                      the PC. Chromium can raise a renderer's priority",
      "                                                      again later (e.g. on focus) - re-run this if so",
    ],
    drill: null,
    legacy: true,
  },
  ...SLOT_MOVES,
  RIG_MOVE,
  ...HEAVY,
  ...WATCH,
]
