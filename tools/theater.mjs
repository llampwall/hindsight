// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// theater.mjs — drive Jordan's running Hindsight app over CDP (port 9333) from the command line.
// Plain Node 22 (built-in fetch and WebSocket), no Playwright. Never closes or reloads the app.
//
//   node tools/theater.mjs events <matchId> [k=v ...]   the match ledger: kind=, type=, player=, fromMs=, toMs=
//   node tools/theater.mjs clip <matchId> <eventId> <outDir> [--seconds 7] [--speed 0.5] [--follow <gamertag>] [--view <1st|3rd|...>]
//                                                       THE way to look at an event: opens the match if needed,
//                                                       reaches the event, records <outDir>\c-NNNN.jpg, writes
//                                                       <outDir>.mp4 and <outDir>-sheet.jpg; --follow/--view frame it from
//                                                       a player's eyes instead (a ping from its pinger: --view 1st --follow <pinger>)
//   node tools/theater.mjs install <exe> [--match <id>] close the installed app (its own close, else by PID after
//                                                       10 s), wait for it to exit and its
//                                                       ports to free, swap the exe in dist (old one to .exe~),
//                                                       launch with the dev port at BelowNormal priority
//                                                       (its whole tree: the Go server and its
//                                                       msedgewebview2.exe children; --priority overrides,
//                                                       default below), set once CDP answers and once more
//                                                       ~10 s later (Chromium can start a GPU process or
//                                                       extra renderer at its own priority in between),
//                                                       wait for its rebuilds to finish (as `builds`), open
//                                                       the match
//   node tools/theater.mjs builds                       wait until the app's build queue is idle, printing
//                                                       each change (never hand-write a wait on /api/builds)
//   node tools/theater.mjs priority <idle|below|normal|above>   sets that Windows priority class on the
//                                                       whole process tree of the app already running on
//                                                       the dev port (found from its HOST process, not the
//                                                       WebView2 process that happens to own the port),
//                                                       printing each PID, its name and its new class; for
//                                                       an app a check left at Normal while Jordan is using
//                                                       the PC. Chromium can raise a renderer's priority
//                                                       again later (e.g. on focus) - re-run this if so
//   node tools/theater.mjs close [--force] [--pid <n>]  closes the whole tree of the app on the dev port,
//                                                       found from its HOST process (its own graceful
//                                                       close, else taskkill /F by PID, children before
//                                                       parents, every descendant included); what to close
//                                                       a checked app with, never Stop-Process on the main
//                                                       PID alone. Refuses while the page reports a load in
//                                                       progress (or does not answer) unless --force;
//                                                       --pid names the host directly instead of looking
//                                                       it up from the CDP port
//   node tools/theater.mjs state                        where the page is (window.__it3dState)
//   node tools/theater.mjs defaults [on|off] [--resolution <native|1440p|1080p>] [--fov <deg, 104>]
//                                                       every measurement runs on the app's own defaults:
//                                                       no check fails on anything else (exit 7); `on` backs
//                                                       up the stored settings, clears them, sets only the
//                                                       resolution (1080p) and fov (104), skips the Halo files for
//                                                       the page session, reloads and reopens the match;
//                                                       `off` restores them (an app restart restores too)
//   node tools/theater.mjs event <matchId> <eventId>    the event finder reaches it: 2 s lead, paused, orbit riding its object
//   node tools/theater.mjs open <matchId>               open the match and return when ready (tools/open-match.mjs)
//   node tools/theater.mjs follow <gamertag|xuid>       the viewpoint ("free" for the free camera)
//   node tools/theater.mjs view <1st|3rd|free|orbit|3d|2d>
//   node tools/theater.mjs goto <x> <y> <z> [--look <x> <y> <z>] [--dist <units>]   switches to the
//                                                       free camera and jumps it (Halo coordinates, z up):
//                                                       with --look, AT <x y z> looking at the look point;
//                                                       without, <x y z> is the TARGET framed from --dist
//                                                       away (default 4), raised by half that, from the
//                                                       free camera's current side
//   node tools/theater.mjs look <subject> [--at <s>] [--from side|above|behind|front|x,y,z] [--dist <u>] [--out <file.jpg>]
//                                                       point the free camera at a subject and PROVE it is in
//                                                       the frame: shot/<n> or any ledger id, player:<gamertag>,
//                                                       point:x,y,z, points:x,y,z;x,y,z, object:weaponPad[#n].
//                                                       Seeks there paused (a shot: +60 ms), picks the first pose
//                                                       with a clear sight, a floor below and no near cover,
//                                                       prints the verdict; exit 7 when off screen, too small
//                                                       (< 15% of the smaller side) or occluded
//   node tools/theater.mjs warmpass [--offsets 0.05,0.5]  the open match's dry run: draw one moment of each kind of event, so
//                                                       first program loads (D3D, page paint) happen before anyone watches
//   node tools/theater.mjs seek <docSeconds>           exact; doc seconds = a ledger event's ms / 1000
//   node tools/theater.mjs play | pause | speed <x>
//   node tools/theater.mjs shot <out.jpg> [<w>x<h>]          with a size: laid out at that viewport for this picture only
//   node tools/theater.mjs record <dir> <seconds> [--from <docSeconds>] [--speed <x>] [--mp4 <out.mp4>]
//   node tools/theater.mjs intro <dir> [--mp4 <out.mp4>]   (replays the map intro flythrough and records it; frames.txt times are intro seconds)
//   node tools/theater.mjs sheet <dir> <out.jpg> [first] [step]   a 4x4 contact sheet of recorded frames
//   node tools/theater.mjs eval "<js>"
//   node tools/theater.mjs autoexport <matchId> <script name | script.json> [blur=8] [ss=2] [clean=1] [sound=0] [format=1080p] [out=<name>] [stills=<ms>,...] [--data <dir>] [--stall 300]
//                                                       upload a camera script (a .json), render it through the page's URL export
//                                                       (useAutoExport.ts; the match reloads), poll every 3 s, print the saved path
//   node tools/theater.mjs inspect <x> <y> [...]        the surface inspector (Alt+click) at fractions of the
//                                                       3D view: game material, shader, family, position
//   node tools/theater.mjs reload-with "<js>"           reload the page with <js> run before its first script
//   node tools/theater.mjs logpoint <urlRegex> <line> <col> "<expr>" [seconds]   read-only: a breakpoint that never
//                                                       pauses at <line>:<col> (1-based, as profiles print them) of the
//                                                       script; each hit counts String(<expr>) (null/false: skipped),
//                                                       evaluated in that frame, minified locals included; the counts
//                                                       print after <seconds> (default 5, max 30). The hit runs slower
//                                                       while it is set: a few seconds only
//                                                       (build-time switches); the only reload, on request
//   node tools/theater.mjs profile [seconds] [out.cpuprofile] [--under <substring>]   frame rate,
//                                                       the top JS self time, then the top total (inclusive)
//                                                       time: a function's total is the time of samples
//                                                       whose stack contains it, counted once per sample
//                                                       even when it recurses. --under counts only samples
//                                                       whose stack contains a function whose key includes
//                                                       <substring> (e.g. --under render: what is under the
//                                                       renderer) (read-only)
//   node tools/theater.mjs draws [n]                    the one-frame draw census (drawCensus3d): sets
//                                                       window.__it3dDrawCensus, wakes the view so a paused
//                                                       one renders the frame, and prints per pass its total
//                                                       draws and program switches, then the top n (default
//                                                       15) groups by draws (scene child / material type /
//                                                       mesh kind) with draws, materials, programs, triangles,
//                                                       and on a group with any, `N empty`: draws submitted
//                                                       with nothing to draw (drawCensus3d's emptyDraw)
//                                                       (read-only: the frame draws exactly what it would)
//   node tools/theater.mjs draws --why [n]              the same census, then per pass the top n (default
//                                                       12) programs used by 2+ materials by material count:
//                                                       which properties differ between those materials
//                                                       (uniform names, map/color/roughness/..., side,
//                                                       transparent, blending, depthWrite, polygonOffset,
//                                                       onBeforeRender, userData keys), with counts, and one
//                                                       sample object name (read-only, census frame only)
//   node tools/theater.mjs trace [seconds] [out.json]   frame rate and the main thread's script, style, layout,
//                                                       paint and composite time (one timeline trace, read-only)
//                                                       --deep adds Skia's program builds and shader sources and the
//                                                       compositor's layers (which element owns a cc layer id)
//   node tools/theater.mjs heap [seconds] [out.heapprofile]   the JS allocation over <seconds> by the function
//                                                       that allocated it (sampled, read-only): name a garbage flood
//   node tools/theater.mjs heap live [--diff <file>]    after a forced GC: heap and backing-store size, ArrayBuffer
//                                                       bytes, three.js objects by kind (geometries in and outside
//                                                       the shown scene, detached trees by name, render targets);
//                                                       --diff records a baseline, then prints the growth
//   node tools/theater.mjs heap who "<test of x>"      every live object the test accepts (who holds what)
//   node tools/theater.mjs heap free                    lets go of anything earlier heap runs pinned
//   node tools/theater.mjs heap snapshot <out>          a full heap snapshot after a GC (closure scopes included)
//   node tools/theater.mjs nodes <id> [...]             the elements behind DOM node ids from a trace (Paint events'
//                                                       nodeId, a layer's owner node): tag, class, size, paint effects
//   node tools/theater.mjs console [seconds]            the page's exceptions and console errors over <seconds>
//   node tools/theater.mjs loads [n | <id>]             the app's own report of every 3D load (no watching needed):
//                                                       phases, steps, freezes, late links, CPU, disk, GPU, rebuilds
//   node tools/theater.mjs freezes [n | <id>]           the app's own record of every freeze (>= 250 ms) in a film:
//                                                       film time, causes (late links, pools, paint, scripts), CPU/GPU
//   node tools/theater.mjs diag [on | off | default]    the Diagnostics switch that loads and freezes need (off ships)
//   node tools/theater.mjs links [--all]              shader programs a draw linked while the match was on
//   node tools/theater.mjs effects [n] [--reset]      the act step's CPU ms by layer and effect (effectCost3d)
//                                                       A placed level effect's systems, particles, blending and
//                                                       skip reasons: eval `__it3dEffectDebug('<effect id>')` once
//                                                       (arms it), let a frame draw, then eval
//                                                       "JSON.stringify(window.__it3dEffectDebug('<effect id>').systems)"
//                                                       (each row's `level`, levelEffectDebug3d.ts); a held weapon's
//                                                       idle effect or one particle id ('029c944c') gives `idle` rows
//                                                       (idleEffectDebug3d.ts) the same way
//                                                       screen (each one froze the view); --all adds the load's
//   node tools/theater.mjs readycheck <matchId> [--watch 60] [--profile <out.cpuprofile>] [--trace <out.json>] [--trace-from warmup]
//                                                       on demand, not per change: reopens the match fresh, plays
//                                                       <watch> s and lists every late link and frame stall (exit 7
//                                                       when the shown view stalled); --profile samples the main
//                                                       thread from the countdown, --trace records the browser
//                                                       (GPU process included) from the countdown and names the
//                                                       GPU process's longest work (stalls with the main thread idle)
//   node tools/theater.mjs lab <matchId> [--renderer webgl|webgpu|both] [--seconds 10] [--textures on|off]
//                                                       the WebGPU measurement lab (web/src/lab/webgpuLab.ts):
//                                                       loads the match's map as the viewer does, draws it with one
//                                                       simple material per texture on a fixed orbit and prints
//                                                       window.__it3dLab per renderer (draw calls, compile, first
//                                                       frame, render call CPU ms, frame ms, GPU ms), then puts the
//                                                       page back where it was. Leaves an open match (it reloads after)
//   node tools/theater.mjs compare <key> [outDir]      a visual change is "seen" only against real game footage:
//                                                       looks up <key> in docs/references.json, reaches that moment
//                                                       in our own viewer (open/follow/view/seek, never a hand wait),
//                                                       pulls the reference frame with ffmpeg, shoots our own 3D
//                                                       view (its own rect, read from the page) and writes one
//                                                       labeled side-by-side jpg; prints its path
//   node tools/theater.mjs compare --video <path> --t <s> --match <id> --at <s> [--follow X] [--view V] [outDir]
//                                                       the same, ad hoc, without a references.json entry
//   node tools/theater.mjs compare --list              lists the reference index's keys
//
// Options: --port <cdp port, 9333>, --server <app url, http://127.0.0.1:8177>, --page <main|output>
// (which app window: the main one, or the broadcast output window). --priority <idle|below|normal|above>
// (default below): the Windows priority class `install` launches the app's whole tree at; raise it
// (--priority normal or above) for frame-rate measurement work.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import { selfRows, totalRows } from './profileLib.mjs'
import { censusLines, whyLines } from './drawCensusLib.mjs'
import { parseLookSubject, verdictLines } from './lookLib.mjs'
import { validatePriority, priorityConstant, priorityClassName, descendantPids, priorityReportLine, parsePidPpidNameRows, findHostPid, isBusy } from './priorityLib.mjs'

const argv = process.argv.slice(2)
const flag = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return def
  const v = argv[i + 1]
  argv.splice(i, 2)
  return v
}
const port = Number(flag('port', 9333))
const server = flag('server', 'http://127.0.0.1:8177')
const from = flag('from', null)
const speedOpt = flag('speed', null)
const mp4 = flag('mp4', null)
const secondsOpt = flag('seconds', '7')
const followOpt = flag('follow', null)
const viewOpt = flag('view', null)
const atOpt = flag('at', null)
const matchOpt = flag('match', null)
const distOpt = flag('dist', null)
const outOpt = flag('out', null)
// install (and its own match open) launches the app at this Windows priority class by default, so a
// match load (shader warm-up, document rebuild, asset rebuilds) never pegs Jordan's PC while he is
// using it (Jordan, 2026-12-18). Frame-rate measurement work overrides it (never change a priority
// raise already in this file for measuring).
const priorityOpt = (() => {
  const v = flag('priority', 'below')
  try {
    return validatePriority(v)
  } catch (e) {
    fail(1, e.message)
  }
})()
const watchOpt = flag('watch', '60')
const profileOpt = flag('profile', null)
const traceOpt = flag('trace', null)
// readycheck: start the trace and profile at this scene phase (warmup, assets, ...) instead of the countdown.
const traceFromOpt = flag('trace-from', null)
// profile's total table: count only samples whose stack contains a function whose key includes
// this substring (e.g. --under render: what is under the renderer).
const underOpt = flag('under', null)
// compare's ad hoc mode: a reference frame with no docs/references.json entry.
const videoOpt = flag('video', null)
const tOpt = flag('t', null)
// autoexport: give up after this many seconds with no change; where the app keeps its data (the clip's folder).
const stallOpt = flag('stall', '300')
const dataOpt = flag('data', null)
// Which app window: the main one, or the broadcast output window (read here, before the command's
// own arguments are taken, so `--page output` works anywhere on the line).
const pageOpt = flag('page', 'main')
// lab: which renderer(s) draw the map (webgl, webgpu or both).
const rendererOpt = flag('renderer', 'both')
// lab: base color textures on or off (off: both renderers draw untextured, the same work).
const texturesOpt = flag('textures', 'off')
const allOpt = argv.includes('--all') ? (argv.splice(argv.indexOf('--all'), 1), true) : false
// eval: wake the resting view even though the expression has no assignment (a call that changes the picture).
const wakeFlag = argv.includes('--wake') ? (argv.splice(argv.indexOf('--wake'), 1), true) : false
const briefOpt = argv.includes('--brief') ? (argv.splice(argv.indexOf('--brief'), 1), true) : false
const listOpt = argv.includes('--list') ? (argv.splice(argv.indexOf('--list'), 1), true) : false
const [cmd, ...rest] = argv
const here = path.dirname(fileURLToPath(import.meta.url))
const fail = (code, line) => {
  console.log(`FAIL ${line}`)
  process.exit(code)
}

// ---- CDP ----
let ws = null
let nextId = 0
const pending = new Map()
const listeners = new Map()
async function connect() {
  let pages
  try {
    pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })).json()
  } catch {
    fail(5, `no app answers CDP on port ${port} (start it with IT3D_DEVTOOLS_PORT=${port}, or its own --devtools-port ${port})`)
  }
  // The app's own page, not another tab it opened (a video export opens edge://downloads first).
  // The main window by default; `--page output` the broadcast output window (an about:blank popup
  // of the main page, titled by web/src/screens/broadcastOutput.ts).
  const want = pageOpt
  // Either product name: the app is being renamed Hindsight (2026-12-05), and older builds stay installed.
  const isOutput = (p) => p.type === 'page' && /^(Installation 08|Hindsight) output$/.test(p.title)
  const page = want === 'output'
    ? pages.find(isOutput)
    : (pages.find((p) => p.type === 'page' && /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(p.url)) ?? pages.find((p) => p.type === 'page' && !isOutput(p)))
  if (!page) fail(5, `port ${port} has no page`)
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => {
    ws.addEventListener('open', r)
    ws.addEventListener('error', j)
  })
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id != null && pending.has(m.id)) {
      pending.get(m.id)(m)
      pending.delete(m.id)
    } else if (m.method && listeners.has(m.method)) listeners.get(m.method)(m.params)
  })
}
// outputPage connects to the broadcast output window's page (a popup titled "Hindsight
// output", or "Installation 08 output" on older builds, about:blank, holding the main page's picture), null when none is open. Its `evaluate`
// awaits the expression there; `{ timeout: true }` when it does not answer in time.
async function outputPage() {
  let pages = []
  try { pages = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })).json() } catch { return null }
  const p = pages.find((x) => x.type === 'page' && /output/i.test(x.title ?? '') && !/^https?:/.test(x.url))
  if (!p) return null
  const sock = new WebSocket(p.webSocketDebuggerUrl)
  try {
    await new Promise((r, j) => { sock.addEventListener('open', r); sock.addEventListener('error', j) })
  } catch { return null }
  let id = 0
  const waiting = new Map()
  sock.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id != null && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id) } })
  return {
    evaluate: (expression, timeoutMs) => new Promise((resolve) => {
      const n = ++id
      const t = setTimeout(() => { waiting.delete(n); resolve({ timeout: true }) }, timeoutMs)
      waiting.set(n, (m) => { clearTimeout(t); resolve(m) })
      sock.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    }),
  }
}
function send(method, params = {}, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const id = ++nextId
    const t = setTimeout(() => {
      pending.delete(id)
      resolve({ timeout: true })
    }, timeoutMs)
    pending.set(id, (m) => {
      clearTimeout(t)
      resolve(m)
    })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
// Commands that only read the page never wake the view: a poll of `state` every few seconds kept a
// paused or ended film drawing at full GPU (cache-master, 2026-12-04: Jordan's fans at the film's
// end during a soak whose recovery loop polled `state` every 3 s).
const READ_ONLY = new Set(['state', 'links', 'loads', 'freezes', 'events', 'diag', 'console', 'nodes', 'pick', 'retained'])
// `eval` wakes when its expression assigns (a toggle, a uniform) or with `--wake` (a call that
// changes the picture without an assignment); a plain read does not.
const writes = (js) => /(^|[^=!<>])=(?![=>])|\+\+|--/.test(js)
function wakes(expression) {
  if (READ_ONLY.has(cmd)) return false
  if (cmd === 'eval') return wakeFlag || writes(expression)
  return true
}
async function evaluate(expression) {
  // What a tool changes (a seek, a toggle, a uniform) must reach the picture: a resting paused
  // view (Replay3DView's IdleDraw) draws again. Reads leave it resting (`wakes`).
  if (wakes(expression)) await send('Runtime.evaluate', { expression: 'window.__it3dWake?.()' }, 3000)
  const m = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (m.timeout) fail(3, 'the page did not answer in 10 s (busy loading?)')
  if (m.result?.exceptionDetails) fail(2, `page error: ${m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.text}`)
  return m.result?.result?.value
}
const done = (line) => {
  if (line !== undefined) console.log(typeof line === 'string' ? line : JSON.stringify(line, null, 1))
  ws?.close()
  process.exit(0)
}
async function needPlayer() {
  const ok = await evaluate('!!window.__it3dPlayer')
  if (!ok) {
    const s = await evaluate('window.__it3dState ?? null')
    if (s?.route === 'match' && s.match?.stage === 'ready') fail(6, 'the match is open but this build predates window.__it3dPlayer; package a current build')
    fail(2, s ? `no match player on the page (state: route ${s.route}${s.match ? `, ${s.match.stage}` : ''}); run: node tools/theater.mjs open <matchId>` : 'this build has no window.__it3dState either; package a current build')
  }
  // The map intro flythrough (useMapIntro) would fight a tool's camera and seeks: skip it.
  await evaluate('(() => { window.__it3dIntro?.skip(); return true })()')
}
// ---- the GPU process in a trace ----
// A stall with the main thread idle and no animation frame (Vacancy's countdown, 2026-11-30: 5 to
// 13 s) is work the page waits on in the GPU process (ANGLE translating a shader for a new input
// layout or target format at its first draw, texture uploads): the late-link watch cannot see it.
const GPU_CATEGORIES = ['gpu', 'gpu.angle', 'gpu.service', 'disabled-by-default-gpu.service', 'disabled-by-default-gpu.angle', 'toplevel', 'viz']
// Scheduler wrappers: they hold the real work, never name it.
const GPU_WRAPPERS = /^(ThreadControllerImpl::RunTask|ThreadPool_RunTask|RunTask|TaskQueueManager::ProcessTaskFromWorkQueue|SequenceManager|MessageLoop|ThreadController::|Scheduler::RunTask|CommandBufferStub::OnAsyncFlush|GpuChannel::HandleMessage|GpuChannel::ExecuteDeferredRequest|GpuScheduler)/
// writeTrace writes a trace file event by event: a minute of it is more than one string can hold
// (readycheck --trace on Vacancy, 2026-11-30: "Invalid string length").
function writeTrace(file, events) {
  const fd = fs.openSync(file, 'w')
  try {
    fs.writeSync(fd, '{"traceEvents":[\n')
    let chunk = []
    for (let i = 0; i < events.length; i++) {
      chunk.push(JSON.stringify(events[i]))
      if (chunk.length === 5000 || i === events.length - 1) {
        fs.writeSync(fd, chunk.join(',\n') + (i === events.length - 1 ? '\n' : ',\n'))
        chunk = []
      }
    }
    fs.writeSync(fd, ']}\n')
  } finally {
    fs.closeSync(fd)
  }
}
function printGpu(events, top = 15) {
  const procs = new Map()
  const threads = new Map()
  for (const e of events) {
    if (e.ph !== 'M') continue
    if (e.name === 'process_name') procs.set(e.pid, e.args?.name)
    if (e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, e.args?.name)
  }
  const gpuPids = [...procs.entries()].filter(([, n]) => /gpu/i.test(n ?? '')).map(([p]) => p)
  if (!gpuPids.length) return console.log(`no GPU process in the trace (processes: ${[...new Set(procs.values())].join(', ')})`)
  const mine = events.filter((e) => gpuPids.includes(e.pid) && e.ph === 'X' && e.dur > 0)
  const total = new Map()
  for (const e of mine) {
    if (GPU_WRAPPERS.test(e.name)) continue
    const t = total.get(e.name) ?? { ms: 0, n: 0, max: 0 }
    t.ms += e.dur / 1000
    t.n++
    t.max = Math.max(t.max, e.dur / 1000)
    total.set(e.name, t)
  }
  console.log(`GPU process (${gpuPids.join(', ')}), named work by total time (nested slices count in their parents too):`)
  for (const [k, t] of [...total.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, top)) console.log(`${t.ms.toFixed(0).padStart(8)} ms  ${String(t.n).padStart(6)}x  max ${t.max.toFixed(0).padStart(6)} ms  ${k}`)
  let t0 = Infinity // a loop: a long trace has too many events to spread into Math.min
  for (const e of events) if (e.ts > 0 && e.ts < t0) t0 = e.ts
  console.log('its longest single slices:')
  for (const e of mine.filter((e) => !GPU_WRAPPERS.test(e.name)).sort((a, b) => b.dur - a.dur).slice(0, top)) {
    const args = e.args && Object.keys(e.args).length ? ` ${JSON.stringify(e.args).slice(0, 120)}` : ''
    console.log(`${(e.dur / 1000).toFixed(0).padStart(8)} ms  at +${((e.ts - t0) / 1e6).toFixed(1)} s  ${threads.get(`${e.pid}:${e.tid}`) ?? e.tid}  ${e.name}${args}`)
  }
}
// ---- late links (web/src/features/match-replay/scene3d/lateLinks3d.ts) ----
// Every shader program a draw linked instead of a compile froze the page for its link. The
// commands that look at a shown match end with one line when any happened, so the check an agent
// runs anyway flags a change that adds one; `links` lists them, `readycheck` hunts them.
// Objects made after the warm-up while the match was shown (`linkThenShow`, lateLinks3d.ts
// `LateObject`) link off the main thread but can still freeze at their first draw (ANGLE builds the
// draw's D3D executable there). An effect pool among them is a miss (pools are made at load,
// `prepareEffects`), and counts as a failure like a late link.
// First draws (firstDraws3d.ts, with Diagnostics on): each draw in a state the session had not drawn
// before, timed once the match showed; a slow one is ANGLE building a D3D executable for that state.
const LINKS_EXPR = `(() => { const l = window.__it3dLateLinks; if (!l) return null; const m = window.__it3dState?.matchId ?? null; const f = window.__it3dFirstDraws; return { matchId: m, s: l.summary(), list: l.list.filter((x) => !m || x.matchId === m), objects: (l.objects ?? []).filter((x) => !m || x.matchId === m), firstDraws: f ? { on: f.on, warmed: f.warmed, late: f.late, list: f.list.filter((x) => !m || x.matchId === m) } : null } })()`
const SLOW_FIRST_DRAW_MS = 100
function firstDrawLine(d) {
  return `${String(d.ms).padStart(8)} ms  film ${d.filmS ?? '-'} s  ${d.material}  at ${d.path}  into ${d.target}  ${d.mode}  layout ${d.layout || '(none)'}  (new ${d.newIn})`
}
function linkLine(l) {
  const kind = l.otherPrograms ? `variant (${l.keyDiff || 'key differs'})` : 'new material'
  return `${String(l.ms).padStart(8)} ms  ${(l.stage ?? '-').padEnd(9)} ${l.material}  at ${l.path}  into ${l.target}  ${kind}`
}
function printLinks(v, all) {
  const shown = v.list.filter((l) => l.shown)
  const loading = v.list.filter((l) => !l.shown)
  const sum = (a) => Math.round(a.reduce((t, l) => t + l.ms, 0))
  console.log(`late links while shown: ${shown.length} (${sum(shown)} ms of freeze); while loading: ${loading.length} (${sum(loading)} ms)`)
  for (const l of [...shown, ...(all ? loading : [])].sort((a, b) => b.ms - a.ms).slice(0, 40)) console.log(linkLine(l))
  const objects = v.objects ?? []
  const pools = objects.filter((o) => o.pool)
  console.log(`objects made after the load while shown: ${objects.length}, of which effect pools (a miss: make them at load): ${pools.length}`)
  for (const o of [...pools, ...objects.filter((o) => !o.pool)].slice(0, 40)) console.log(`  ${o.pool ? 'POOL  ' : 'object'} ${(o.stage ?? '-').padEnd(9)} ${o.path}`)
  const f = v.firstDraws
  if (!f) console.log('first draws: not recorded (a build older than the first-draw watch)')
  else if (!f.on) console.log('first draws: not recorded (Diagnostics off: node tools/theater.mjs diag on)')
  else {
    const slow = f.list.filter((d) => d.ms >= SLOW_FIRST_DRAW_MS).sort((a, b) => b.ms - a.ms)
    console.log(`first draws in a new state: ${f.warmed} before the match showed (warm-up), ${f.late} after; ${slow.length} took ${SLOW_FIRST_DRAW_MS} ms or more (${Math.round(slow.reduce((t, d) => t + d.ms, 0))} ms)`)
    for (const d of (all ? f.list.slice().sort((a, b) => b.ms - a.ms) : slow).slice(0, 40)) console.log(firstDrawLine(d))
  }
}
// GPU generator pools whose pass or draw program did not link (genGpuPool3d.ts checkLink,
// window.__it3dGenGpu.linkFailures): the pool draws nothing. A bug to fix, never a CPU fallback.
const GEN_LINK_EXPR = `(() => { const g = window.__it3dGenGpu; if (!g || !g.linkFailures) return null; const m = window.__it3dState?.matchId ?? null; return g.linkFailures.filter((x) => !m || !x.matchId || x.matchId === m) })()`
/** The GPU GENERATOR LINK FAILED line for these records (null: none). */
function genLinkLine(list) {
  if (!list?.length) return null
  const pools = new Set(list.map((x) => x.pool))
  const first = list[0]
  const line = (first.log || '(no info log)').split(/\r?\n/).find((s) => s.trim()) ?? '(no info log)'
  return `GPU GENERATOR LINK FAILED ${pools.size} pools (${first.pool}: ${first.program}: ${line.trim()})`
}
// Every program the renderer holds whose link failed (any material, not only the generator pools):
// three's shader check is off in shipped builds, so a program that does not compile draws nothing,
// silently (Batch W: both it3d-game-glass2 programs on Aquarius). Only programs the driver says are
// finished (isReady) are read, so this never waits on a compile. Bounded: names and one log line.
const PROGRAM_LINK_EXPR = `(() => { const r = window.__it3dView?.renderer; if (!r || !r.info?.programs) return null; const gl = r.getContext(); const bad = []; for (const p of r.info.programs) { if (p.isReady && !p.isReady()) continue; if (gl.getProgramParameter(p.program, gl.LINK_STATUS)) continue; const log = (gl.getShaderInfoLog(p.fragmentShader) || gl.getShaderInfoLog(p.vertexShader) || gl.getProgramInfoLog(p.program) || '').split(/\\r?\\n/).find((s) => s.trim()) || '(no info log)'; bad.push({ name: p.name || '', key: String(p.cacheKey || '').slice(0, 60), log: log.trim().slice(0, 160) }) } return { total: r.info.programs.length, bad } })()`
/** The PROGRAM LINK FAILED line (null: every finished program linked). */
function programLinkLine(v) {
  if (!v?.bad?.length) return null
  const first = v.bad[0]
  return `PROGRAM LINK FAILED ${v.bad.length} of ${v.total} programs draw nothing (${first.name || first.key}: ${first.log})`
}
/** One line when programs linked inside draws, or effect pools were made, while the match was shown; nothing otherwise. */
async function lateNote() {
  const g = await send('Runtime.evaluate', { expression: GEN_LINK_EXPR, returnByValue: true }, 3000)
  const genLine = genLinkLine(g.result?.result?.value)
  if (genLine) console.log(genLine)
  const pl = await send('Runtime.evaluate', { expression: PROGRAM_LINK_EXPR, returnByValue: true }, 3000)
  const progLine = programLinkLine(pl.result?.result?.value)
  if (progLine) console.log(progLine)
  const m = await send('Runtime.evaluate', { expression: LINKS_EXPR, returnByValue: true }, 3000)
  const v = m.result?.result?.value
  if (!v) return
  const shown = v.list.filter((l) => l.shown)
  if (shown.length) {
    const worst = shown.reduce((a, b) => (b.ms > a.ms ? b : a))
    console.log(`LATE LINKS ${shown.length} programs linked inside draws while the match was shown (${Math.round(shown.reduce((t, l) => t + l.ms, 0))} ms of freeze; worst ${worst.ms} ms ${worst.material}); list: node tools/theater.mjs links`)
  }
  const slow = (v.firstDraws?.list ?? []).filter((d) => d.ms >= SLOW_FIRST_DRAW_MS)
  if (slow.length) {
    const worst = slow.reduce((a, b) => (b.ms > a.ms ? b : a))
    console.log(`SLOW FIRST DRAWS ${slow.length} draws in a state the warm-up never drew froze the view (${Math.round(slow.reduce((t, d) => t + d.ms, 0))} ms; worst ${worst.ms} ms ${worst.material} into ${worst.target}); list: node tools/theater.mjs links`)
  }
  const pools = (v.objects ?? []).filter((o) => o.pool)
  if (pools.length) console.log(`LATE POOLS ${pools.length} effect pools made while the match was shown (each can freeze its first draw; first: ${pools[0].path}); list: node tools/theater.mjs links`)
}
const SOUND_EXPR = `(() => { const s = window.__it3dSound; if (!s) return null; return { own: { compressor: s.own.compressor, bypassed: s.own.bypassed, reductionDb: s.own.reductionDb, maxReductionDb: s.own.maxReductionDb }, world: { compressor: s.world.compressor, bypassed: s.world.bypassed, reductionDb: s.world.reductionDb, maxReductionDb: s.world.maxReductionDb }, mode: s.settings ? (s.settings.dynamicRange === 1 ? 'compressed' : 'dynamic') : null } })()`
/** One line on the game's master compressors (own and world buses), or nothing without the hook. */
async function soundNote() {
  const s = await send('Runtime.evaluate', { expression: SOUND_EXPR, returnByValue: true }, 3000)
  const v = s.result?.result?.value
  if (!v) return
  console.log(`SOUND compressor own=${v.own.compressor} world=${v.world.compressor} mode=${v.mode ?? '-'} reduction own=${v.own.reductionDb.toFixed(1)} world=${v.world.reductionDb.toFixed(1)} max own=${v.own.maxReductionDb.toFixed(1)} world=${v.world.maxReductionDb.toFixed(1)}`)
}
// clickButton clicks the first button whose text is one of `labels` (case and spaces ignored:
// the broadcast operator's view buttons read "1ST PERSON" where the transport's read "1st").
const clickButton = (...labels) =>
  evaluate(`(() => { const norm = (s) => s.replace(/\\s+/g, '').toLowerCase(); const want = ${JSON.stringify(labels.map((l) => l.replace(/\s+/g, '').toLowerCase()))}; const all = [...document.querySelectorAll('button')]; for (const w of want) { const b = all.find((x) => norm(x.textContent) === w); if (b) { b.click(); return true } } return false })()`)
const nowLine = () => evaluate(`(() => { const n = window.__it3dPlayer?.now(); return n ? 'at ' + n.seconds.toFixed(2) + ' s (frame ' + Math.round(n.frame) + ')' + (n.playing ? ' playing' : ' paused') + ' speed ' + n.speed : 'no player' })()`)

// ---- sheet (no CDP) ----
// A sheet tile's label font (ffmpeg's drawtext needs a file on Windows: without one it falls back
// to fontconfig, which crashes here). The colon is escaped twice: once for the filter graph, once
// for the filter's own options.
const FONT = 'C\\\\:/Windows/Fonts/arial.ttf'

/** The game time of each recorded frame (record's frames.json), or null for an older recording. */
function frameTimes(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'frames.json'), 'utf8'))
  } catch {
    return null
  }
}

function sheet(dir, out, first = 0, step = 0, at = null) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')))
  if (!files.length) fail(2, `no .jpg frames in ${dir}`)
  if (step <= 0) step = Math.max(1, Math.floor((files.length - 1 - first) / 15))
  const times = frameTimes(dir)
  const inputs = []
  const picks = []
  for (let k = 0; k < 16; k++) {
    const i = Math.min(files.length - 1, first + k * step)
    picks.push(i)
    inputs.push('-i', path.join(dir, files[i]))
  }
  // Each tile is labeled with its frame, its game time and, with `at`, its time from the event.
  const label = (i) => {
    const t = times?.[i]
    if (t === undefined || !Number.isFinite(t)) return `${i}`
    const rel = at !== null ? `  ${t - at >= 0 ? '+' : '-'}${Math.abs(t - at).toFixed(2)}` : ''
    return `${i}  ${t.toFixed(2)}s${rel}`
  }
  let fc = picks
    .map((i, k) => `[${k}]crop=iw*0.7:ih*0.75:iw*0.15:ih*0.05,scale=400:-2,drawtext=fontfile=${FONT}:text='${label(i)}':x=6:y=6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4[v${k}]`)
    .join(';')
  fc += ';[v0][v1][v2][v3]hstack=4[r0];[v4][v5][v6][v7]hstack=4[r1];[v8][v9][v10][v11]hstack=4[r2];[v12][v13][v14][v15]hstack=4[r3];[r0][r1][r2][r3]vstack=4'
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, '-filter_complex', fc, out], { windowsHide: true, stdio: 'inherit' })
  if (r.status !== 0) fail(2, `ffmpeg exit ${r.status}`)
  console.log(`sheet ${out}: frames ${files.length}, first ${first}, step ${step}; each tile is labeled frame, game time${at !== null ? ', time from the event' : ''}`)
  if (at !== null && times) {
    let best = 0
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - at) < Math.abs(times[best] - at)) best = i
    console.log(`the event (${at.toFixed(2)} s) is frame ${files[best]} (${times[best].toFixed(2)} s)`)
  }
}

// ---- commands ----
if (!cmd || cmd === 'help' || cmd === '--help') {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1).filter((l, i, a) => a.slice(0, i + 1).every((x) => x.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'))
  process.exit(0)
}
if (cmd === 'sheet') {
  sheet(rest[0], rest[1], Number(rest[2] ?? 0), Number(rest[3] ?? 0), atOpt === null ? null : Number(atOpt))
  process.exit(0)
}
if (cmd === 'events') {
  const [matchId, ...kv] = rest
  if (!matchId) fail(1, 'events <matchId> [kind=detonation type=frag player=<name> fromMs= toMs=]')
  const q = new URLSearchParams(kv.map((p) => p.split('=')))
  let body
  try {
    body = await (await fetch(`${server}/api/matches/${matchId}/ledger?${q}`, { signal: AbortSignal.timeout(10000) })).json()
  } catch (e) {
    fail(5, `no app server at ${server} (${e.message})`)
  }
  const evs = body.events ?? []
  for (const e of evs) {
    const who = [e.actor?.gamertag, e.target?.gamertag].filter(Boolean).join(' > ')
    const pos = e.pos ? ` at (${e.pos.x}, ${e.pos.y}, ${e.pos.z ?? '?'})` : ''
    console.log(`${(e.ms / 1000).toFixed(2).padStart(8)} s  ${e.kind}${e.type ? ` ${e.type}` : ''}  ${who}${pos}  [${e.id}]`)
  }
  console.log(`${evs.length} events (seconds are doc time: seek to them directly)`)
  if (!evs.length && body.types) console.log(`askable kinds/types: ${JSON.stringify(body.types).slice(0, 600)}`)
  process.exit(0)
}
// diagNote: why there may be no reports (the Diagnostics switch, serve_diagnostics.go), "" when on.
async function diagNote() {
  try {
    const res = await fetch(`${server}/api/diagnostics`, { signal: AbortSignal.timeout(5000) })
    if (res.status === 404) return ' (this build has no Diagnostics switch: it records every load)'
    const s = await res.json()
    return s.enabled ? '' : ` (Diagnostics is OFF, source ${s.source}: \`theater.mjs diag on\` or set ${s.env}=1)`
  } catch { return '' }
}
if (cmd === 'diag') {
  // The Diagnostics switch (serve_diagnostics.go): load reports and freeze records only while on.
  // `diag` reads it; `diag on|off` sets the app's setting; `diag default` goes back to IT3D_DIAGNOSTICS.
  const want = rest[0]
  const body = want === undefined ? null : { on: { enabled: true }, off: { enabled: false }, default: { enabled: null } }[want]
  if (want !== undefined && !body) fail(1, 'diag [on | off | default]')
  let res
  try {
    res = await fetch(`${server}/api/diagnostics`, body ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) } : { signal: AbortSignal.timeout(10000) })
  } catch (e) { fail(5, `no app answers at ${server}: ${e.message}`) }
  if (res.status === 404 || res.status === 405) fail(2, 'this build has no Diagnostics switch (it records every load, and no freezes)')
  if (!res.ok) fail(2, `diagnostics: HTTP ${res.status} ${await res.text()}`)
  const s = await res.json()
  console.log(`diagnostics ${s.enabled ? 'ON' : 'OFF'} (source ${s.source}; the machine's default is the ${s.env} user variable)`)
  process.exit(0)
}
// systemLine: a record's machine (serve system_info.go): the renderer, the active adapter's driver,
// WebView2 and Windows. Null for a record older than the stamp.
const systemLine = (s) => {
  if (!s) return null
  const ads = s.adapters ?? []
  const a = ads.find((x) => x.active) ?? ads.find((x) => x.nvidia) ?? ads[0]
  const driver = a ? `driver ${a.driver}${a.nvidia ? ` (${a.nvidia})` : ''}` : 'driver -'
  return `  system: ${s.renderer || a?.name || '-'} · ${driver} · WebView2 ${s.webview2 || '-'} · Windows ${s.windowsBuild || '-'}`
}
if (cmd === 'freezes') {
  // The app's own freeze records (serve_freezes.go, freezeWatch3d.ts): with Diagnostics on, every
  // frame of 250 ms or more while a film shows writes one, with nobody watching. `freezes [n]` lists
  // the latest; `freezes <id>` details one. Server only.
  const arg = rest[0]
  const get = async (p) => {
    let res
    try { res = await fetch(`${server}${p}`, { signal: AbortSignal.timeout(10000) }) } catch (e) { fail(5, `no app answers at ${server}: ${e.message}`) }
    if (res.status === 404) fail(2, p.startsWith('/api/freezes?') ? 'this build records no freezes (older than the freeze recorder)' : `no freeze ${arg}`)
    if (!res.ok) fail(2, `${p}: HTTP ${res.status}`)
    return res.json()
  }
  const s1 = (x) => (x == null ? '-' : Number(x).toFixed(1))
  if (arg && !/^\d+$/.test(arg)) {
    const r = await get(`/api/freezes/${arg}`)
    const c = r.client ?? {}
    console.log(`${new Date(r.started).toLocaleString()}  ${r.label}\n  build ${r.build}; match ${r.matchId ?? '-'} (${c.stage ?? '-'}); ${c.frames} long frame(s), worst ${s1(c.worstFrameMs)} ms; film frames ${JSON.stringify(c.filmFrames)}; programs ${JSON.stringify(c.programs)}`)
    if (systemLine(r.system)) console.log(systemLine(r.system))
    const sm = r.summary ?? {}
    console.log(`  during it: app CPU max ${s1(sm.cpuMax)}% (machine ${s1(sm.sysCpuMax)}%); GPU max ${s1(sm.gpuMax)}%; disk read ${s1(sm.readMB)} MB write ${s1(sm.writeMB)} MB; ${sm.requests} requests`)
    console.log('  seconds around it (t from its start): ' + (r.samples ?? []).map((x) => `${s1(x.t)}s cpu ${Math.round(x.cpu)}% gpu ${x.gpu ?? '-'}% rd ${s1(x.readMB)}`).join(' | '))
    for (const l of c.lateLinks ?? []) console.log(`  late link +${s1(l.at)} ms: ${s1(l.ms)} ms ${l.material} into ${l.target}  (${l.path})`)
    for (const o of c.lateObjects ?? []) console.log(`  made late +${s1(o.at)} ms: ${o.pool ? 'POOL ' : ''}${o.path}`)
    for (const d of c.firstDrawsBefore ?? []) console.log(`  first draw in the second before, ${s1(d.at)} ms: ${firstDrawLine(d)}`)
    for (const d of c.firstDraws ?? []) console.log(`  first draw +${s1(d.at)} ms: ${firstDrawLine(d)}`)
    for (const s of c.jsStacks ?? []) console.log(`  js stack ${s1(s.ms)} ms (${s.samples} samples): ${s.stack.join(' < ')}`)
    for (const f of c.longFrames ?? []) console.log(`  long animation frame +${s1(f.at)} ms: ${s1(f.ms)} ms (blocking ${s1(f.blockingMs)}, render at ${f.renderAt ?? '-'}, layout at ${f.layoutAt ?? '-'})`)
    for (const s of c.scripts ?? []) console.log(`    script ${s1(s.ms)} ms ${s.fn || '?'} (${s.file}) via ${s.type} ${s.invoker}${s.layoutMs ? `, forced layout ${s1(s.layoutMs)} ms` : ''}`)
    for (const t of c.longTasks ?? []) console.log(`  long task +${s1(t.at)} ms: ${s1(t.ms)} ms`)
    if (c.added?.count) console.log(`  page elements added: ${c.added.count} ${JSON.stringify(c.added.kinds)}`)
    for (const [k, v] of Object.entries(c.steps ?? {})) console.log(`  step ${k}: ${s1(v.totalMs)} ms x${v.n}`)
    for (const q of (r.requests ?? []).slice(0, 10)) console.log(`  request +${s1(q.t)} s ${q.path} ${q.status} ${s1(q.bytes / 1048576)} MB ${s1(q.ms)} ms`)
    console.log(`  full record: ${server}/api/freezes/${r.id}`)
    process.exit(0)
  }
  const lines = await get(`/api/freezes?limit=${arg ?? 20}`)
  if (!lines.length) { console.log(`no freezes recorded${await diagNote()}`); process.exit(0) }
  for (const l of lines) console.log(`${l.id}  ${new Date(l.started).toLocaleString()}  ${l.label}  | CPU ${s1(l.summary?.cpuMax)}% GPU ${s1(l.summary?.gpuMax)}% read ${s1(l.summary?.readMB)} MB`)
  process.exit(0)
}
if (cmd === 'loads') {
  // The app's own load reports (serve_loadreports.go, loadProfile3d.ts): every 3D load writes one,
  // with nobody watching. `loads [n]` lists the latest; `loads <id>` details one. Server only.
  const arg = rest[0]
  const get = async (p) => {
    let res
    try { res = await fetch(`${server}${p}`, { signal: AbortSignal.timeout(10000) }) } catch (e) { fail(5, `no app answers at ${server}: ${e.message}`) }
    if (res.status === 404) fail(2, p === '/api/load-reports' || p.startsWith('/api/load-reports?') ? 'this build has no load reports (too old)' : `no load report ${arg}`)
    if (!res.ok) fail(2, `${p}: HTTP ${res.status}`)
    return res.json()
  }
  const s1 = (x) => (x == null ? '-' : Number(x).toFixed(1))
  if (arg && !/^\d+$/.test(arg)) {
    const r = await get(`/api/load-reports/${arg}`)
    const c = r.client ?? {}
    console.log(`${r.started}  ${r.label}\n  build ${r.build}; outcome ${r.outcome}; ${s1(r.totalS)} s (ready at ${s1((c.readyMs ?? 0) / 1000)} s)`)
    if (systemLine(r.system)) console.log(systemLine(r.system))
    if (r.error || r.contextLost) console.log(`  FAILED: ${r.error || '(no text)'}${r.contextLost ? '; WebGL context LOST' : ''}`)
    console.log(`  phases (s): ${Object.entries(c.phases ?? {}).map(([k, v]) => `${k} ${s1(v)}`).join(', ')}`)
    const sm = r.summary ?? {}
    console.log(`  app CPU avg ${s1(sm.cpuAvg)}% max ${s1(sm.cpuMax)}% (machine ${s1(sm.sysCpuAvg)}%); disk read ${s1(sm.readMB)} MB, write ${s1(sm.writeMB)} MB; working set peak ${s1(sm.workingSetPeakMB)} MB`)
    if (sm.gpuMax != null) console.log(`  GPU avg ${s1(sm.gpuAvg)}% max ${s1(sm.gpuMax)}%; GPU memory peak ${s1(sm.gpuMemPeakMB)} MB`)
    console.log(`  ${sm.requests} requests, ${s1(sm.requestMB)} MB; slowest ${sm.slowestRequest ?? '-'} ${s1(sm.slowestRequestMs)} ms`)
    console.log(`  main thread long tasks: ${c.longTasks?.count ?? 0}, ${s1(c.longTasks?.totalMs)} ms, max ${s1(c.longTasks?.maxMs)} ms`)
    console.log(`  late links: loading ${c.late?.loading ?? 0} (${s1(c.late?.loadingMs)} ms), shown ${c.late?.shown ?? 0} (${s1(c.late?.shownMs)} ms); compile waits run out: ${(c.compileTimeouts ?? []).length}`)
    for (const l of (c.late?.largest ?? []).slice(0, 8)) console.log(`    ${s1(l.ms).padStart(8)} ms ${l.shown ? 'SHOWN ' : 'load  '} ${l.material}  into ${l.target}  ${l.keyDiff ?? ''}`)
    // The first-person coat (rigPaint3d's `fp-paint`, from the paint's start to the coat being on):
    // started after ready, the followed player's arms and weapon showed plain while it ran.
    const fp = c.steps?.['fp-paint']
    if (fp && c.readyMs != null) {
      const late = fp.firstAt > c.readyMs
      console.log(`  first-person paint: ${fp.n} rig(s), first started at ${s1(fp.firstAt / 1000)} s, longest ${s1(fp.maxMs)} ms${late ? `  LATE: started ${s1((fp.firstAt - c.readyMs) / 1000)} s after ready, the rig showed plain meanwhile` : ' (inside the load)'}`)
    } else if (c.readyMs != null) console.log('  first-person paint: none recorded (no first person, or a build older than fp-paint)')
    console.log('  steps (total ms, count):')
    for (const [k, v] of Object.entries(c.steps ?? {}).slice(0, 15)) console.log(`    ${s1(v.totalMs).padStart(9)}  x${String(v.n).padEnd(5)} ${k}`)
    for (const st of r.setupSteps ?? []) console.log(`  rebuilt before it: ${st.step} ${s1(st.seconds)} s`)
    // Work redone since the previous report (serve_redone.go): empty on a repeat open of an
    // unchanged build. Absent in reports older than the list.
    if (!Array.isArray(r.workRedone)) console.log('  work redone: not recorded (a build older than the list)')
    else if (!r.workRedone.length) console.log('  work redone: none')
    else {
      console.log(`  WORK REDONE: ${r.workRedone.length}`)
      for (const w of r.workRedone) console.log(`    ${s1(w.t).padStart(7)} s  ${w.what}  ${w.key ?? ''}  (${w.reason})`)
    }
    const b = r.system?.build
    if (b) console.log(`  build id: ${b.version} commit ${b.commit || '-'}${b.commitFrom === 'vcs' ? ' (vcs stamp)' : ''} exe ${b.exe || '-'}; IT3D_: ${(b.env ?? []).join(' ') || 'none'}`)
    console.log(`  full report: ${server}/api/load-reports/${r.id}`)
    process.exit(0)
  }
  const lines = await get(`/api/load-reports?limit=${arg ?? 10}`)
  if (!lines.length) { console.log(`no load reports yet${await diagNote()}`); process.exit(0) }
  for (const l of lines) {
    const p = l.phases ?? {}
    const sm = l.summary ?? {}
    console.log(`${l.id}  ${new Date(l.started).toLocaleString()}  ${l.label}`)
    console.log(`    ${l.outcome} ${s1(l.totalS)} s | variant-prepare ${s1(p['variant-prepare'])} warmup ${s1(p.warmup)} | late load ${s1(l.lateLoadingMs)} ms shown ${s1(l.lateShownMs)} ms | long tasks ${s1(l.longTaskMs)} ms (max ${s1(l.longTaskMaxMs)}) | CPU ${s1(sm.cpuAvg)}% GPU ${s1(sm.gpuAvg)}% | read ${s1(sm.readMB)} MB | working set peak ${s1(sm.workingSetPeakMB)} MB`)
    if (l.error || l.contextLost) console.log(`    FAILED: ${l.error || '(no text)'}${l.contextLost ? '; WebGL context LOST' : ''}`)
    if (l.redone) console.log(`    WORK REDONE: ${l.redone} (loads ${l.id} lists them)`)
  }
  process.exit(0)
}
if (cmd === 'clip') {
  // open, event, record (with its mp4), sheet: each step this script's own command, stopping at the first failure.
  const [matchId, eventId, out] = rest
  if (!matchId || !eventId || !out) fail(1, 'clip <matchId> <eventId> <outDir> [--seconds 7] [--speed 0.5]')
  const dir = path.resolve(out)
  const step = (...a) => {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a, '--port', String(port), '--server', server], { windowsHide: true, encoding: 'utf8' })
    const text = (r.stdout ?? '').trim()
    if (r.status !== 0) fail(r.status ?? 1, `${a[0]}: ${text.split('\n').pop().replace(/^FAIL /, '')}`)
    return text.split('\n').pop()
  }
  console.log(step('open', matchId))
  const reached = step('event', matchId, eventId)
  console.log(reached)
  // A player's own view, after the finder's step (which keeps the instant): never a hand seek.
  if (followOpt) console.log(step('follow', followOpt))
  if (viewOpt) console.log(step('view', viewOpt))
  const at = /event at ([\d.]+) s/.exec(reached)?.[1]
  console.log(step('record', dir, secondsOpt, '--speed', speedOpt ?? '0.5', '--mp4', `${dir}.mp4`))
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'sheet', dir, `${dir}-sheet.jpg`, ...(at ? ['--at', at] : [])], { windowsHide: true, encoding: 'utf8' })
  if (r.status !== 0) fail(r.status ?? 1, `sheet: ${(r.stdout ?? '').trim().split('\n').pop()}`)
  console.log((r.stdout ?? '').trim())
  const late = step('links', '--brief')
  if (late) console.log(late)
  console.log(`look at: ${dir}-sheet.jpg (overview), ${dir}\\c-NNNN.jpg (full size; ${dir}\\frames.txt gives each frame's game time), ${dir}.mp4 (send this)`)
  process.exit(0)
}
if (cmd === 'compare') {
  // Pure parsing/validation/ffmpeg-command-line building lives in compareLib.mjs (unit tested with
  // `node --test tools/compareLib.test.mjs`); this block is only CDP calls, ffmpeg spawns and files.
  const lib = await import('./compareLib.mjs')
  const refsPath = path.join(here, '..', 'docs', 'references.json')
  const readIndex = () => {
    let text
    try {
      text = fs.readFileSync(refsPath, 'utf8')
    } catch (e) {
      fail(2, `no reference index at ${refsPath}: ${e.message}`)
    }
    try {
      return lib.loadReferenceIndex(text)
    } catch (e) {
      fail(2, `bad reference index ${refsPath}: ${e.message}`)
    }
  }
  if (listOpt) {
    for (const k of lib.listKeys(readIndex())) console.log(k)
    process.exit(0)
  }
  let plan
  try {
    plan = lib.planCompare({ rest, videoOpt, tOpt, matchOpt, atOpt, followOpt, viewOpt, index: videoOpt ? null : readIndex() })
  } catch (e) {
    fail(1, e.message)
  }
  const { ref, outDir, key } = plan
  if (!ref.ours) fail(2, `${key ? `"${key}"` : 'this reference'} has no "ours" moment yet (add one to docs/references.json, or pass --match/--at)`)
  if (ref.unsure) console.log(`NOTE "${key}"'s ours moment is marked unsure — check it still lands on the right frame`)
  fs.mkdirSync(outDir, { recursive: true })

  // Reach the moment the way `clip` and `seek` do: open, then follow/view, then seek. Never a hand wait.
  const step = (...a) => {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a, '--port', String(port), '--server', server], { windowsHide: true, encoding: 'utf8' })
    const text = (r.stdout ?? '').trim()
    if (r.status !== 0) fail(r.status ?? 1, `${a[0]}: ${text.split('\n').pop().replace(/^FAIL /, '')}`)
    return text.split('\n').pop()
  }
  console.log(step('open', ref.ours.match))
  if (ref.ours.follow) console.log(step('follow', ref.ours.follow))
  if (ref.ours.view) console.log(step('view', ref.ours.view))
  // Paused first: an opened match plays, and the reference frame's ffmpeg grab below takes seconds,
  // so a playing film was shot seconds past the moment (Solitude 2026-12-03: 11 s late).
  step('pause')
  console.log(step('seek', String(ref.ours.t)))

  // The reference frame: a video needs ffmpeg's own seek+grab, an image needs at most a crop.
  const gameFrame = path.join(outDir, 'game-frame.jpg')
  const ffmpeg = (args, what) => {
    const r = spawnSync('ffmpeg', args, { windowsHide: true, stdio: 'inherit' })
    if (r.status !== 0) fail(2, `ffmpeg (${what}) exit ${r.status}`)
  }
  if (ref.video) ffmpeg(lib.buildFrameExtractArgs(ref.video, ref.t, gameFrame), 'extract reference frame')
  else if (ref.crop) ffmpeg(lib.buildCropArgs(ref.image, ref.crop, gameFrame), 'crop reference image')
  else ffmpeg(lib.buildCopyArgs(ref.image, gameFrame), 'copy reference image')

  // Our own frame: the 3D view's own rect, read from the page (the largest canvas), never a fixed box.
  await connect()
  await send('Runtime.evaluate', { expression: 'window.__it3dWake?.(); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true }, 3000)
  const rect = await evaluate(`(() => { const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]; if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height } })()`)
  if (!rect || !rect.width || !rect.height) fail(2, 'no 3D canvas on the page to shoot (is a match open and the view 3D?)')
  const shotM = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90, clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } })
  if (!shotM.result?.data) fail(3, 'no screenshot (page busy?)')
  const oursFrame = path.join(outDir, 'ours-frame.jpg')
  fs.writeFileSync(oursFrame, Buffer.from(shotM.result.data, 'base64'))
  const shotAt = await evaluate('window.__it3dPlayer?.now()?.seconds ?? null')
  if (typeof shotAt === 'number' && Math.abs(shotAt - Number(ref.ours.t)) > 0.1) fail(3, `our frame was shot at ${shotAt.toFixed(2)} s, not ${Number(ref.ours.t).toFixed(2)} s (did something play the film?)`)

  const outImg = path.join(outDir, 'compare.jpg')
  const gameLabel = ref.video ? `game: ${path.basename(ref.video)} @ ${Number(ref.t).toFixed(2)}s` : `game: ${path.basename(ref.image)}`
  const oursLabel = `ours: ${ref.ours.match} @ ${Number(ref.ours.t).toFixed(2)}s, ${ref.ours.view ?? 'current view'}`
  ffmpeg(lib.buildSideBySideArgs(gameFrame, oursFrame, outImg, gameLabel, oursLabel, FONT), 'side-by-side')
  console.log(`compare: ${outImg}`)
  if (ref.note) console.log(`reference note: ${ref.note}`)
  done()
}
/**
 * waitBuilds: polls the app's build queue (`GET /api/builds`: `active` is null and `queued` empty when
 * nothing builds) every 2 s, prints each change, and returns the moment it is idle. Fails at once when
 * the app (`pid`, when given) exits, and after 20 minutes.
 */
async function waitBuilds(pid) {
  let last = ''
  for (const t0 = Date.now(); ; ) {
    if (pid) {
      try {
        process.kill(pid, 0)
      } catch {
        fail(2, `the app (PID ${pid}) exited while its builds ran`)
      }
    }
    let body = null
    try {
      body = await (await fetch(`${server}/api/builds`, { signal: AbortSignal.timeout(3000) })).json()
    } catch {
      // The server is still starting: keep polling.
    }
    if (body) {
      const queued = Array.isArray(body.queued) ? body.queued : []
      const o = body.overall ?? {}
      const line = body.active
        ? `building ${body.active.label ?? body.active.kind ?? JSON.stringify(body.active).slice(0, 80)}${queued.length ? `, ${queued.length} queued` : ''} (${o.done ?? '?'}/${o.total ?? '?'})`
        : queued.length ? `${queued.length} queued` : ''
      if (!line) {
        console.log(`builds idle after ${((Date.now() - t0) / 1000).toFixed(0)} s${o.total ? ` (${o.done}/${o.total} done)` : ''}`)
        return
      }
      if (line !== last) console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s  ${line}`)
      last = line
    }
    if (Date.now() - t0 > 20 * 60_000) fail(4, `builds still running after 20 min: ${last || 'no answer from ' + server}`)
    await new Promise((r) => setTimeout(r, 2000))
  }
}
if (cmd === 'builds') {
  await waitBuilds(null)
  process.exit(0)
}
// setTreePriority sets the Windows priority class of rootPid (the app's HOST process) and its
// whole descendant tree (its msedgewebview2.exe children: a browser process, a GPU process,
// per-renderer processes). One hidden `Get-CimInstance Win32_Process` call lists every process's
// parent (and name, for the verbose per-PID line) so the tree can be walked (priorityLib.mjs's
// descendantPids); os.setPriority() by PID does the actual setting (no console program spawned for
// that part). A PID that already exited by the time this runs (os.setPriority throws ESRCH), or
// that this session has no permission to touch (another account's process), is named as refused,
// not fatal. `{ verbose: true }` (the `priority` command) also prints each PID, its name and its
// class after the change; a plain launch pass just prints the one summary line.
async function setTreePriority(rootPid, name, { verbose = false } = {}) {
  const rows = processTableWithNames()
  const pids = descendantPids(rows, rootPid)
  const nameByPid = new Map(rows.map((r) => [r.pid, r.name]))
  const constant = priorityConstant(name)
  const refused = []
  let n = 0
  for (const pid of pids) {
    try {
      os.setPriority(pid, constant)
      n++
      if (verbose) console.log(`  PID ${pid}  ${nameByPid.get(pid) ?? '(unknown)'}  -> ${priorityClassName(name)}`)
    } catch {
      // Exited between the listing and here, or no permission (not our process) - named below, not fatal.
      refused.push(pid)
    }
  }
  console.log(priorityReportLine(name, pids, rootPid) + (refused.length ? ` (refused: PID ${refused.join(', ')})` : ''))
  return { pids, refused }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
// The live Win32_Process table with names, for findHostPid (walking up from the CDP port's owner,
// a WebView2 process, to the app's own host: hindsight.exe / installation-08.exe, see
// priorityLib.mjs's isHostProcessName). One hidden pwsh call, no console window.
function processTableWithNames() {
  const sh = (script) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8' })
  const out = sh(`Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId),$($_.Name)" }`).stdout
  return parsePidPpidNameRows(out)
}
// hostPidOnPort finds the app's host PID from the process listening on the CDP port (never the
// WebView2 process that happens to own the port itself): Jordan, 2026-12-18, `close` closed only a
// WebView2 subtree and the host then started a brand new WebView2 tree.
function hostPidOnPort(p) {
  const sh = (script) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8' })
  const pidOut = sh(`(Get-NetTCPConnection -LocalPort ${p} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)`).stdout.trim()
  const cdpPid = Number(pidOut)
  if (!cdpPid) fail(5, `no process is listening on CDP port ${p} (is the app running with IT3D_DEVTOOLS_PORT=${p} or --devtools-port ${p}?)`)
  const rows = processTableWithNames()
  const hostPid = findHostPid(rows, cdpPid)
  if (!hostPid) fail(2, `could not find the app's host process (hindsight*.exe / installation-08*.exe) walking up from the CDP port's owner, PID ${cdpPid}; pass --pid <host> to name it directly`)
  return hostPid
}
// readAppState reads window.__it3dState over CDP without going through the long-lived `connect()`
// (used by `close`'s busy check, before anything else on the page is touched). undefined: CDP did
// not answer at all (no page, no socket, no reply in time) - isBusy() treats that as busy too.
async function readAppState(p) {
  let pages
  try {
    pages = await (await fetch(`http://127.0.0.1:${p}/json`, { signal: AbortSignal.timeout(2000) })).json()
  } catch { return undefined }
  const page = pages.find((x) => x.type === 'page' && /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(x.url))
  if (!page) return undefined
  return new Promise((resolve) => {
    let sock
    const t = setTimeout(() => { try { sock?.close() } catch {} resolve(undefined) }, 3000)
    try { sock = new WebSocket(page.webSocketDebuggerUrl) } catch { clearTimeout(t); resolve(undefined); return }
    sock.addEventListener('open', () => sock.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'window.__it3dState ?? null', returnByValue: true } })))
    sock.addEventListener('message', (e) => {
      clearTimeout(t)
      try { resolve(JSON.parse(e.data).result?.result?.value ?? null) } catch { resolve(undefined) }
      try { sock.close() } catch {}
    })
    sock.addEventListener('error', () => { clearTimeout(t); resolve(undefined) })
  })
}
// busyLine: the clear refusal line for isBusy(state), naming what it saw.
const busyLine = (state) => state === undefined
  ? 'the app did not answer over CDP while checking whether it is busy (a load may be in progress)'
  : `the app looks busy (route ${state?.route ?? '-'}${state?.match ? `, match stage ${state.match.stage}` : ''})`
// closeTree closes rootPid's (the app's HOST process) whole descendant tree (collected by a
// parent-PID walk BEFORE anything is killed, so the WebView2 browser/GPU/renderer children are in
// the set even if the host exits first). First asks the host to close gracefully: `taskkill /PID
// <host>` without /F posts WM_CLOSE to its main window, which saves window placement and flushes
// the page's last localStorage writes (the same graceful step `install` already relied on). Waits
// up to 30 s for the whole tree to exit, printing what remains every few seconds; whatever is still
// alive after that (the host if WM_CLOSE failed or timed out, AND any child the host's own exit did
// not take with it, such as a WebView2 GPU process left running) is forced one at a time, children
// before parents, never by name.
// Jordan, 2026-12-18: a hand-run Stop-Process on the main PID alone left the GPU process running,
// 490 CPU-seconds of shader compiles, and froze the PC; this is the one path every command uses.
async function closeTree(rootPid) {
  const rows = processTableWithNames()
  const pids = [...descendantPids(rows, rootPid)]
  spawnSync('taskkill', ['/PID', String(rootPid)], { windowsHide: true })
  const t0 = Date.now()
  let lastPrint = 0
  while (Date.now() - t0 < 30000) {
    const left = pids.filter(alive)
    if (!left.length) break
    if (Date.now() - lastPrint >= 5000) {
      console.log(`waiting for ${left.length} of ${pids.length} process(es) to exit: PID ${left.join(', ')}`)
      lastPrint = Date.now()
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  // Children before parents: pids is root-first (BFS from descendantPids), so force in reverse.
  const stillLeft = pids.filter(alive).reverse()
  for (const pid of stillLeft) {
    if (!alive(pid)) continue
    console.log(`forcing PID ${pid}`)
    spawnSync('taskkill', ['/F', '/PID', String(pid)], { windowsHide: true })
    const t1 = Date.now()
    while (alive(pid) && Date.now() - t1 < 10000) await new Promise((r) => setTimeout(r, 250))
  }
  const survivors = pids.filter(alive)
  return { pids: new Set(pids), survivors }
}
if (cmd === 'close') {
  // Standalone: close the app's whole tree, found from the HOST process (never the WebView2
  // process that owns the dev port's CDP listener itself - see hostPidOnPort). This is what an
  // agent closes a check's app with (never Stop-Process on the main PID alone: see closeTree).
  // --force skips the busy check (refuses by default while the page is mid-load); --pid <n> names
  // the host directly instead of discovering it from the CDP port.
  const forceOpt = argv.includes('--force') ? (argv.splice(argv.indexOf('--force'), 1), true) : false
  const pidArg = flag('pid', null)
  const rootPid = pidArg ? Number(pidArg) : hostPidOnPort(port)
  if (!forceOpt) {
    const state = await readAppState(port)
    if (isBusy(state)) fail(3, `${busyLine(state)}; pass --force to close anyway`)
  }
  const { pids, survivors } = await closeTree(rootPid)
  if (survivors.length) fail(3, `after close, ${survivors.length} of ${pids.size} process(es) still running: PID ${survivors.join(', ')}`)
  console.log(`CLOSED pid ${rootPid} and ${pids.size - 1} children`)
  process.exit(0)
}
if (cmd === 'priority') {
  // Standalone: lower (or raise) an app already running, found from the HOST process the same way
  // `close` does (hostPidOnPort), never by process name alone. Chromium can raise a renderer's
  // priority again later (e.g. when the window gains focus): re-run this if that happens.
  const name = (() => {
    try {
      return validatePriority(rest[0])
    } catch (e) {
      fail(1, `priority <idle|below|normal|above>  (${e.message})`)
    }
  })()
  const rootPid = hostPidOnPort(port)
  await setTreePriority(rootPid, name, { verbose: true })
  process.exit(0)
}
if (cmd === 'install') {
  // Close the installed copy (its own close, else by PID with its WebView tree), wait until it is gone and its ports
  // are free, swap in the new exe (the old one kept as <name>.exe~), launch it with the dev port,
  // watch that it stays up, and open the match.
  const exe = rest[0] && path.resolve(rest[0])
  if (!exe || !fs.existsSync(exe)) fail(1, 'install <new exe> [--match <matchId>] [--dist <installed exe>]')
  const sh = (script) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8' })
  const git = (...a) => spawnSync('git', a, { cwd: here, windowsHide: true, encoding: 'utf8' }).stdout.trim()
  const dist = distOpt
    ? path.resolve(distOpt)
    : path.join(path.dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir')), 'dist', 'hindsight.exe')
  const quoted = (s) => `'${s.replace(/'/g, "''")}'`
  // The same build under the other product name in the same folder (installation-08.exe <->
  // hindsight.exe, renamed 2026-12-05): a running older build is closed too, by its path.
  const base = path.basename(dist)
  const legacyBases = /^hindsight/i.test(base) ? [base.replace(/^hindsight/i, 'installation-08')]
    : /^installation-08/i.test(base) ? [base.replace(/^installation-08/i, 'hindsight')]
    : []
  const paths = [dist, ...legacyBases.map((n) => path.join(path.dirname(dist), n))]
  const pids = sh(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -in @(${paths.map(quoted).join(', ')}) } | ForEach-Object { $_.ProcessId }`).stdout.split(/\s+/).filter(Boolean).map(Number)
  // Each matching root's whole descendant tree (its own close, else taskkill /F by PID): see
  // closeTree. A survivor (e.g. a WebView2 GPU process the root's own exit did not take with it) is
  // named, never silently left running.
  for (const pid of pids) {
    const { pids: treePids, survivors } = await closeTree(pid)
    if (survivors.length) fail(3, `${dist} (PID ${pid}): ${survivors.length} of ${treePids.size} process(es) still running after close: PID ${survivors.join(', ')}`)
    console.log(`closed: ${dist} (PID ${pid} and ${treePids.size - 1} children)`)
  }
  if (!pids.length) console.log(`${dist} was not running`)
  const answers = async (url) => {
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) })
      return true
    } catch {
      return false
    }
  }
  const cdpUrl = `http://127.0.0.1:${port}/json`
  for (const t0 = Date.now(); ; ) {
    const left = pids.filter(alive)
    const cdpBusy = await answers(cdpUrl)
    const serverBusy = await answers(server)
    if (!left.length && !cdpBusy && !serverBusy) break
    if (Date.now() - t0 > 30000) {
      fail(3, `after 30 s ${left.length ? `PID ${left.join(', ')} still running` : ''}${cdpBusy ? ` port ${port} still answers` : ''}${serverBusy ? ` ${server} still answers (another app or serve holds it: find it by port and stop it by PID)` : ''}`)
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  if (fs.existsSync(dist)) {
    if (fs.existsSync(`${dist}~`)) fs.unlinkSync(`${dist}~`)
    fs.renameSync(dist, `${dist}~`)
  }
  fs.copyFileSync(exe, dist)
  if (fs.statSync(dist).size !== fs.statSync(exe).size) fail(2, `copy of ${exe} to ${dist} is incomplete`)
  const args = matchOpt ? `-ArgumentList '--match', ${quoted(matchOpt)} ` : ''
  const launched = sh(`$env:IT3D_DEVTOOLS_PORT = '${port}'; (Start-Process -FilePath ${quoted(dist)} ${args}-WorkingDirectory ${quoted(path.dirname(dist))} -PassThru).Id`)
  const pid = Number(launched.stdout.trim())
  if (!pid) fail(2, `launch failed: ${launched.stderr.trim()}`)
  console.log(`installed ${dist} (old one at ${dist}~), launched PID ${pid}`)
  for (const t0 = Date.now(); !(await answers(cdpUrl)); ) {
    if (!alive(pid)) fail(2, `the app (PID ${pid}) exited ${((Date.now() - t0) / 1000).toFixed(0)} s after launch, before opening port ${port}`)
    if (Date.now() - t0 > 60000) fail(4, `no port ${port} 60 s after launch (PID ${pid} still running)`)
    await new Promise((r) => setTimeout(r, 500))
  }
  console.log(`port ${port} up`)
  // Chromium sets its own priority on the processes it spawns after this point (a GPU process,
  // extra renderers), which can leave some of the tree at Normal/Above even though the host and its
  // first child were set BelowNormal at launch (Jordan, 2026-12-18, first live run: the GPU process
  // came up AboveNormal). So the walk runs once CDP answers, and once more ~10 s later to catch
  // whatever Chromium started in between. --priority normal keeps the old behavior for frame-rate
  // measurement work.
  await setTreePriority(pid, priorityOpt)
  await new Promise((r) => setTimeout(r, 10000))
  await setTreePriority(pid, priorityOpt)
  // The app rebuilds what the new build's schemas changed (weapons, sounds, maps) right after launch:
  // wait for that here, so no caller writes its own wait on /api/builds (Jordan, 2026-12-08, after a
  // hand-written loop read the wrong field and sat on an idle app).
  await waitBuilds(pid)
  if (!matchOpt) process.exit(0)
  // Set again right before the match open: a match load can start more WebView2 renderers, and this
  // covers any that started between the second pass above and now.
  await setTreePriority(pid, priorityOpt)
  const r = spawnSync(process.execPath, [path.join(here, 'open-match.mjs'), matchOpt, '--port', String(port)], { windowsHide: true, stdio: 'inherit' })
  process.exit(r.status ?? 1)
}
if (cmd === 'open') {
  const r = spawnSync(process.execPath, [path.join(here, 'open-match.mjs'), ...rest, '--port', String(port)], { windowsHide: true, stdio: 'inherit' })
  process.exit(r.status ?? 1)
}

await connect()
switch (cmd) {
  case 'autoexport': {
    // Render a camera script to <data>\matches\<id>\exports\<out>.mp4 (+ .camera.json) through the
    // page's own URL export (useAutoExport.ts), with no hand-written CDP. A `.json` argument is
    // uploaded first (PUT /api/matches/<id>/camera-scripts/<its name>). The page reads the request
    // once, when the match screen mounts, so the page leaves for the match list and comes back with
    // the query: the match loads again. Polls every 3 s, prints each change, stops on a failure, a
    // page that left the match, or no change for --stall s (default 300).
    const [matchId, scriptArg, ...kv] = rest
    if (!matchId || !scriptArg) fail(1, 'autoexport <matchId> <script name | script.json> [blur=8] [shutter=180] [ss=1|2] [clean=1] [sound=1] [format=1080p] [out=<name>] [stills=<ms>,<ms>]')
    let name = scriptArg
    if (scriptArg.endsWith('.json')) {
      const doc = JSON.parse(fs.readFileSync(scriptArg, 'utf8'))
      name = doc.name ?? path.basename(scriptArg, '.json')
      const r = await fetch(`${server}/api/matches/${matchId}/camera-scripts/${name}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(doc) })
      const body = await r.text()
      if (!r.ok) fail(2, `script upload refused (${r.status}): ${body}`)
      console.log(`uploaded script ${name}: ${body}`)
    }
    const params = new URLSearchParams({ autoexport: name })
    for (const p of kv) {
      const i = p.indexOf('=')
      if (i < 1) fail(1, `option '${p}' is not k=v`)
      params.set(p.slice(0, i), p.slice(i + 1))
    }
    const out = params.get('out') ?? name
    const stallS = Number(stallOpt) || 300
    const t0 = Date.now()
    const secs = () => ((Date.now() - t0) / 1000).toFixed(0)
    await evaluate(`location.hash = '#/matches'`)
    for (let i = 0; i < 20 && (await evaluate('window.__it3dState?.route ?? null')) === 'match'; i++) await new Promise((r) => setTimeout(r, 250))
    await evaluate(`location.hash = ${JSON.stringify(`#/matches/${matchId}?${params}`)}`)
    console.log(`0 s  asked: #/matches/${matchId}?${params}`)
    let last = ''
    let lastChange = Date.now()
    for (;;) {
      await new Promise((r) => setTimeout(r, 3000))
      const m = await send('Runtime.evaluate', { expression: `(() => { const s = window.__it3dState ?? null; const pill = document.querySelector('[data-autoexport-state]'); return { route: s?.route, matchId: s?.matchId, stage: s?.match?.stage, phase: s?.match?.phase, fraction: s?.match?.fraction, status: pill?.dataset.autoexportState ?? null, text: pill?.textContent ?? null, title: document.title } })()`, returnByValue: true }, 8000)
      if (m.timeout) {
        console.log(`${secs()} s  page busy (no answer in 8 s)`)
        if (Date.now() - lastChange > stallS * 1000) fail(3, `STALLED busy for ${stallS} s`)
        continue
      }
      const v = m.result?.result?.value ?? {}
      if (v.route !== 'match' || v.matchId !== matchId) fail(2, `the page left the match (route ${v.route}, match ${v.matchId}) after ${secs()} s`)
      if (v.stage === 'quality-choice') {
        await evaluate(`(() => { const b = document.querySelector('.bc-quality-option.on') ?? document.querySelector('[data-testid^="build-quality-"]'); b?.click() })()`)
      }
      if (v.stage === 'error') fail(2, `the match failed to load after ${secs()} s`)
      const now = v.status ? v.text : `${v.stage ?? 'no stage'}${v.phase ? ` ${v.phase} ${Math.round((v.fraction ?? 0) * 100)}%` : ''}`
      if (now !== last) {
        console.log(`${secs()} s  ${now}`)
        last = now
        lastChange = Date.now()
      }
      if (v.status === 'failed') fail(2, `${v.text} after ${secs()} s`)
      if (v.status === 'done') {
        // Drop the query from the address (no hashchange, the match stays as it is): a later reload
        // of the page would otherwise render the clip again.
        await evaluate(`history.replaceState(null, '', location.pathname + location.search + ${JSON.stringify(`#/matches/${matchId}`)})`)
        // The server's own path (the pill's "saved <path>"); --data <app data folder> also checks the file.
        const file = dataOpt ? path.join(dataOpt, 'matches', matchId, 'exports', `${out}.mp4`) : null
        const size = file ? (fs.existsSync(file) ? ` ${file} ${(fs.statSync(file).size / 1e6).toFixed(1)} MB` : ` NOT FOUND: ${file}`) : ''
        done(`DONE ${out} in ${secs()} s: ${v.text}${size}; camera track <data>\\matches\\${matchId}\\exports\\${out}.camera.json`)
      }
      if (Date.now() - lastChange > stallS * 1000) fail(3, `STALLED at "${now}" for ${stallS} s`)
    }
  }
  case 'event': {
    // The finder's own step: the 3D view, then the ledger event framed (the 2 s lead seek, the
    // orbit camera riding the event's object, whatever the viewer's Event follow checkbox says).
    const [matchId, eventId] = rest
    if (!matchId || !eventId) fail(1, 'event <matchId> <eventId>  (ids from: events <matchId> ...)')
    let body
    try {
      body = await (await fetch(`${server}/api/matches/${matchId}/ledger`, { signal: AbortSignal.timeout(10000) })).json()
    } catch (e) {
      fail(5, `no app server at ${server} (${e.message})`)
    }
    const e = (body.events ?? []).find((x) => x.id === eventId)
    if (!e) fail(2, `no event ${eventId} in the ledger of ${matchId}`)
    await needPlayer()
    // Paused, so the reached frame is still the lead frame when the caller plays or records.
    await evaluate('window.__it3dPlayer.play(false)')
    if (!(await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '3D'); if (b && !b.classList.contains('on') && b.getAttribute('aria-pressed') !== 'true') b.click(); return true })()`))) fail(2, 'no 3D view')
    let said = ''
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150))
      said = await evaluate(`window.__it3dPlayer.frameLedgerEvent(${JSON.stringify(e)})`)
      if (said.startsWith('reached')) done(`${said}; event at ${(e.ms / 1000).toFixed(2)} s; now at ${(await nowLine()).replace(/^at /, '')}. Play or record from here (record without --from).`)
      if (said.startsWith('the view is 2D')) continue
      break
    }
    fail(2, said)
  }
  case 'profile': {
    // The page's main-thread JS over <seconds>: the frame rate, then the functions with the most
    // self time and the most total (inclusive) time (the sampling profiler, read-only).
    // <out.cpuprofile> keeps the raw profile. Up to 180 s, so a whole match open fits (a long one
    // samples every 1 ms instead of 0.2 ms).
    const secs = Math.min(180, Math.max(1, Number(rest[0] ?? 5)))
    await send('Profiler.enable')
    await send('Profiler.setSamplingInterval', { interval: secs > 30 ? 1000 : 200 })
    await evaluate(`(() => { const w = window; w.__it3dProfileFrames = []; let last = performance.now(); const t0 = last; const tick = (t) => { w.__it3dProfileFrames.push(t - last); last = t; if (t - t0 < ${secs * 1000}) requestAnimationFrame(tick) }; requestAnimationFrame(tick); return true })()`)
    await send('Profiler.start')
    await new Promise((r) => setTimeout(r, secs * 1000))
    // A page frozen in a long task answers the stop only when the task ends (a match open's
    // variant prepare held it for minutes), so the stop waits up to 5 minutes.
    const m = await send('Profiler.stop', {}, 300000)
    const prof = m.result?.profile
    if (!prof) fail(3, 'no profile came back')
    if (rest[1]) fs.writeFileSync(rest[1], JSON.stringify(prof))
    const dts = ((await evaluate('window.__it3dProfileFrames')) ?? []).slice().sort((a, b) => a - b)
    const q = (p) => (dts.length ? dts[Math.min(dts.length - 1, Math.floor(p * dts.length))].toFixed(1) : '-')
    const selfTable = selfRows(prof)
    let total = 0
    for (const [, ms] of selfTable) total += ms
    const selfOf = (key) => selfTable.find(([k]) => k === key)?.[1] ?? 0
    const idle = selfOf('(idle)') + selfOf('(program)')
    console.log(`${(dts.length / secs).toFixed(1)} fps over ${secs} s (frame ms p50 ${q(0.5)}, p90 ${q(0.9)}, max ${q(1)}); JS busy ${(((total - idle) / total) * 100).toFixed(0)}% of the main thread`)
    for (const [k, ms] of selfTable.slice(0, 30)) console.log(`${ms.toFixed(0).padStart(6)} ms ${((ms / total) * 100).toFixed(1).padStart(5)}%  ${k}`)
    // The total (inclusive) table: who OWNS the time, not just where samples landed. --under
    // narrows it to samples whose stack contains a function whose key includes the substring
    // (e.g. --under render: what is under the renderer). profileLib.totalRows is tested.
    console.log(`\ntotal (inclusive) time${underOpt ? ` (samples under "${underOpt}" only)` : ''}:`)
    for (const [k, ms] of totalRows(prof, { under: underOpt }).slice(0, 30)) console.log(`${ms.toFixed(0).padStart(6)} ms ${((ms / total) * 100).toFixed(1).padStart(5)}%  ${k}`)
    done()
  }
  case 'memdump': {
    // One detailed memory-infra dump (read-only): per process, its footprint and its allocators'
    // sizes as Chromium and ANGLE report them (gpu/gl, gpu/shared_images, skia, malloc,
    // partition_alloc, shared_memory, v8...). `memdump [depth] [process filter]`: allocator path
    // depth shown (default 2), and a process name to keep (gpu, renderer, browser).
    const depth = Math.max(1, Number(rest[0] ?? 2))
    const only = rest[1] ?? null
    const events = []
    listeners.set('Tracing.dataCollected', (p) => events.push(...p.value))
    const complete = new Promise((r) => listeners.set('Tracing.tracingComplete', r))
    const started = await send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], memoryDumpConfig: { triggers: [] } } })
    if (started.error) fail(3, `Tracing.start: ${started.error.message}`)
    const dump = await send('Tracing.requestMemoryDump', { deterministic: false, levelOfDetail: 'detailed' }, 120000)
    if (dump.error || !dump.result?.success) console.log(`memory dump: ${dump.error?.message ?? 'not successful'}`)
    await send('Tracing.end')
    await Promise.race([complete, new Promise((r) => setTimeout(r, 60000))])
    const names = new Map()
    for (const e of events) if (e.ph === 'M' && e.name === 'process_name') names.set(e.pid, e.args?.name ?? '?')
    const hex = (v) => (typeof v === 'string' ? parseInt(v, 16) : Number(v ?? 0))
    const mb = (b) => `${(b / 1048576).toFixed(0).padStart(7)} MB`
    for (const e of events) {
      const dumps = e.args?.dumps
      if (e.ph !== 'v' || !dumps) continue
      const name = names.get(e.pid) ?? '?'
      if (only && !name.toLowerCase().includes(only.toLowerCase())) continue
      const totals = dumps.process_totals ?? {}
      console.log(`${name} (pid ${e.pid}): private footprint ${mb(hex(totals.private_footprint_bytes)).trim()}, resident ${mb(hex(totals.resident_set_bytes)).trim()}`)
      const rows = []
      for (const [path, a] of Object.entries(dumps.allocators ?? {})) {
        if (path.split('/').length > depth) continue
        const size = hex(a.attrs?.size?.value)
        if (size >= 8 * 1048576) rows.push([path, size, hex(a.attrs?.effective_size?.value)])
      }
      for (const [path, size, eff] of rows.sort((x, y) => y[1] - x[1]).slice(0, 40)) console.log(`  ${mb(size)}${eff && eff !== size ? `  (effective ${mb(eff).trim()})` : ''}  ${path}`)
    }
    done()
  }
  case 'trace': {
    // One timeline trace over <seconds> (read-only): the frame rate, then the renderer main
    // thread's time by kind (script, style, layout, paint, composite), so DOM overlay cost shows
    // next to the script. <out.json> keeps the raw trace (opens in DevTools' Performance panel).
    // Up to 90 s: a cold first use (a follow, then a whole kill pass) spans tens of seconds.
    const secs = Math.min(90, Math.max(1, Number(rest[0] ?? 5)))
    // --deep: Skia's program builds with their shader sources, and the layer snapshots that map a
    // cc layer id to its owner element (a DOM paint whose first program stalls the GPU process).
    const deep = rest.includes('--deep')
    const deepCategories = deep ? ['skia', 'disabled-by-default-skia', 'disabled-by-default-skia.gpu', 'disabled-by-default-skia.shaders', 'disabled-by-default-devtools.timeline.layers', 'cc.debug'] : []
    const events = []
    listeners.set('Tracing.dataCollected', (p) => events.push(...p.value))
    const complete = new Promise((r) => listeners.set('Tracing.tracingComplete', r))
    await evaluate(`(() => { const w = window; w.__it3dProfileFrames = []; let last = performance.now(); const t0 = last; const tick = (t) => { w.__it3dProfileFrames.push(t - last); last = t; if (t - t0 < ${secs * 1000}) requestAnimationFrame(tick) }; requestAnimationFrame(tick); return true })()`)
    // The page's added elements with their time and paint effects (a transient element whose first
    // paint stalls the GPU process is gone by the trace's end), against a user-timing mark that
    // ties page time to trace time.
    await evaluate(`(() => { const w = window; w.__it3dAdded = []; const fx = (el) => { const s = getComputedStyle(el); const o = {}; for (const k of ['filter', 'backdropFilter', 'mixBlendMode', 'boxShadow', 'maskImage', 'clipPath', 'opacity']) { const x = s[k]; if (x && x !== 'none' && x !== 'normal' && x !== '1' && x !== 'auto') o[k] = String(x).slice(0, 80) } if (el.querySelector) { const f = [...el.querySelectorAll('filter, [filter], [mask], linearGradient, radialGradient')].slice(0, 6).map((e) => e.tagName + (e.getAttribute('filter') ? '=' + e.getAttribute('filter') : '')); if (f.length) o.svg = f.join(' ') } return o }; w.__it3dAddedObs?.disconnect(); w.__it3dAddedObs = new MutationObserver((list) => { const t = performance.now(); for (const m of list) for (const n of m.addedNodes) { if (n.nodeType !== 1 || w.__it3dAdded.length > 4000) continue; const b = n.getBoundingClientRect(); w.__it3dAdded.push({ t, tag: n.tagName.toLowerCase() + (typeof n.className === 'string' && n.className ? '.' + n.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''), parent: n.parentElement ? n.parentElement.tagName.toLowerCase() + (typeof n.parentElement.className === 'string' && n.parentElement.className ? '.' + n.parentElement.className.trim().split(/\\s+/)[0] : '') : '', rect: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)], fx: fx(n) }) } }); w.__it3dAddedObs.observe(document.body, { childList: true, subtree: true }); w.__it3dMark0 = performance.now(); performance.mark('it3d-trace-start'); return true })()`)
    const started = await send('Tracing.start', {
      transferMode: 'ReportEvents',
      // The garbage collector's own events (v8, v8.gc): a long collection reads as a long script otherwise.
      traceConfig: { includedCategories: [...new Set(['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink', 'cc', 'v8.execute', 'v8', 'disabled-by-default-v8.gc', 'blink.user_timing', ...GPU_CATEGORIES, ...deepCategories])] },
    })
    if (started.error) fail(3, `Tracing.start: ${started.error.message}`)
    await new Promise((r) => setTimeout(r, secs * 1000))
    await send('Tracing.end')
    await Promise.race([complete, new Promise((r) => setTimeout(r, 30000))])
    if (rest[1] && rest[1] !== '--deep') writeTrace(rest[1], events)
    const added = (await evaluate('(() => { window.__it3dAddedObs?.disconnect(); return { mark: window.__it3dMark0, list: window.__it3dAdded ?? [] } })()')) ?? { mark: 0, list: [] }
    // The renderer main thread: the thread named CrRendererMain that ran the most animation frames.
    const names = new Map()
    for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args?.name)
    const rafs = new Map()
    for (const e of events) if (e.name === 'FireAnimationFrame' && names.get(`${e.pid}:${e.tid}`) === 'CrRendererMain') rafs.set(`${e.pid}:${e.tid}`, (rafs.get(`${e.pid}:${e.tid}`) ?? 0) + 1)
    const main = [...rafs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    if (!main) fail(3, `no animation frames in the trace (${events.length} events)`)
    const kind = {
      FireAnimationFrame: 'script (requestAnimationFrame)', FunctionCall: 'script (other)', EvaluateScript: 'script (other)', TimerFire: 'script (other)', EventDispatch: 'script (other)', RunMicrotasks: 'script (other)', V8Console: 'script (other)', GCEvent: 'gc', MinorGC: 'gc', MajorGC: 'gc', 'V8.GC_SCAVENGER': 'gc', 'V8.GC_MARK_COMPACTOR': 'gc',
      UpdateLayoutTree: 'style', ParseAuthorStyleSheet: 'style', Layout: 'layout', PrePaint: 'paint', Paint: 'paint', PaintImage: 'paint', RasterTask: 'paint', Layerize: 'composite', UpdateLayer: 'composite', UpdateLayerTree: 'composite', CompositeLayers: 'composite', Commit: 'composite',
    }
    // Top-level time on the main thread only (an event nested in another counted one is skipped).
    const mine = events.filter((e) => `${e.pid}:${e.tid}` === main && e.ph === 'X' && kind[e.name]).sort((a, b) => a.ts - b.ts)
    const by = new Map()
    const count = new Map()
    let end = -Infinity
    let t0 = Infinity
    let t1 = -Infinity
    for (const e of mine) {
      t0 = Math.min(t0, e.ts)
      t1 = Math.max(t1, e.ts + (e.dur ?? 0))
      const k = kind[e.name]
      // Style, layout and paint inside a script call are forced by it: count them as themselves.
      if (e.ts < end && k.startsWith('script')) continue
      by.set(k, (by.get(k) ?? 0) + (e.dur ?? 0) / 1000)
      count.set(e.name, (count.get(e.name) ?? 0) + 1)
      if (k.startsWith('script')) end = Math.max(end, e.ts + (e.dur ?? 0))
    }
    const dts = ((await evaluate('window.__it3dProfileFrames')) ?? []).slice().sort((a, b) => a - b)
    const q = (p) => (dts.length ? dts[Math.min(dts.length - 1, Math.floor(p * dts.length))].toFixed(1) : '-')
    const span = (t1 - t0) / 1000
    const busy = [...by.values()].reduce((a, b) => a + b, 0)
    // Per drawn frame (several rAF callbacks run in one frame, so not their count).
    const frames = dts.length
    console.log(`${(dts.length / secs).toFixed(1)} fps over ${secs} s (frame ms p50 ${q(0.5)}, p90 ${q(0.9)}, max ${q(1)}); main thread busy ${((busy / span) * 100).toFixed(0)}% of ${span.toFixed(0)} ms`)
    for (const [k, ms] of [...by.entries()].sort((a, b) => b[1] - a[1])) console.log(`${ms.toFixed(0).padStart(7)} ms ${((ms / span) * 100).toFixed(1).padStart(5)}%  ${(frames ? ms / frames : 0).toFixed(2).padStart(6)} ms/frame  ${k}`)
    // The main thread's longest single events of any kind (a freeze shows here by name: a script,
    // a garbage collection, a synchronous GPU wait), with the time from the trace's start.
    const longest = events.filter((e) => `${e.pid}:${e.tid}` === main && e.ph === 'X' && (e.dur ?? 0) > 50000).sort((a, b) => b.dur - a.dur).slice(0, 15)
    if (longest.length) console.log('main thread, longest single events:')
    for (const e of longest) console.log(`${(e.dur / 1000).toFixed(0).padStart(7)} ms  at +${((e.ts - t0) / 1e6).toFixed(1)} s  ${e.name} ${JSON.stringify(e.args?.data ?? e.args ?? {}).slice(0, 140)}`)
    printGpu(events, 10)
    // Each GPU-process main-thread task over 1 s: the elements added in the 2 s before it (page time
    // tied to trace time by the start mark; without the mark, by the trace's first event).
    const markEv = events.find((e) => e.name === 'it3d-trace-start')
    const pageToTrace = (ms) => (markEv ? markEv.ts : t0) + (ms - added.mark) * 1000
    const gpuMain = new Set(events.filter((e) => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrGpuMain').map((e) => `${e.pid}:${e.tid}`))
    const stalls = events.filter((e) => e.ph === 'X' && e.name === 'GPUTask' && gpuMain.has(`${e.pid}:${e.tid}`) && (e.dur ?? 0) > 1e6).sort((a, b) => a.ts - b.ts)
    for (const s of stalls) {
      console.log(`GPU main thread task ${(s.dur / 1000).toFixed(0)} ms at +${((s.ts - t0) / 1e6).toFixed(1)} s; elements added in the 2 s before:`)
      const near = added.list.filter((a) => { const ts = pageToTrace(a.t); return ts > s.ts - 2e6 && ts <= s.ts + 1e4 })
      for (const a of near.slice(-25)) console.log(`  ${((pageToTrace(a.t) - s.ts) / 1000).toFixed(0).padStart(6)} ms  ${a.tag} in ${a.parent} ${JSON.stringify(a.rect)} ${JSON.stringify(a.fx)}`)
      if (!near.length) console.log('  (none)')
    }
    const labels = await evaluate(`(() => { const els = [...document.querySelectorAll('div')].filter((d) => d.style.transform && d.style.transform.startsWith('translate(') && d.style.display !== 'none'); return els.length })()`)
    done(`${frames} frames drawn (${count.get('FireAnimationFrame') ?? 0} rAF callbacks); ${labels} positioned labels on screen now`)
  }
  case 'heap': {
    // A heap walk stops the page for seconds (its GC and object query): marked on the page, so the
    // freeze it causes is recorded as this walk (`freezeWatch3d`), not a GPU stall.
    await send('Runtime.evaluate', { expression: '((window.__it3dInspected ??= []).push(performance.now()), true)' })
    if (rest[0] === 'free') {
      // Lets go of what earlier heap runs pinned: inspector object groups and the heap profiler
      // (a queryObjects result stayed alive while the profiler stayed enabled, pinning the heap).
      for (const g of ['it3d-heap', 'console', '', 'default']) await send('Runtime.releaseObjectGroup', { objectGroup: g })
      await send('Runtime.discardConsoleEntries')
      await send('HeapProfiler.enable')
      await send('HeapProfiler.collectGarbage', {}, 120000)
      await send('HeapProfiler.disable')
      done('released the inspector object groups and the heap profiler, collected')
    }
    if (rest[0] === 'snapshot') {
      // A full heap snapshot to <out.heapsnapshot> after a GC (the page stalls while it is taken):
      // the one view of closure scopes, which `heap who` cannot walk. Off-heap bytes (ArrayBuffer
      // backing stores) are sizes only, so the file is about the JS heap's size, not the process's.
      const out = rest[1]
      if (!out) fail(1, 'heap snapshot <out.heapsnapshot>')
      const fd = fs.openSync(out, 'w')
      let bytes = 0
      listeners.set('HeapProfiler.addHeapSnapshotChunk', (p) => { fs.writeSync(fd, p.chunk); bytes += p.chunk.length })
      await send('HeapProfiler.enable')
      await send('HeapProfiler.collectGarbage', {}, 120000)
      const r = await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }, 600000)
      fs.closeSync(fd)
      listeners.delete('HeapProfiler.addHeapSnapshotChunk')
      await send('HeapProfiler.disable')
      if (r.error) fail(3, `takeHeapSnapshot: ${r.error.message}`)
      done(`wrote ${(bytes / 1048576).toFixed(0)} MB to ${out}`)
    }
    if (rest[0] === 'who') {
      // Which live objects hold a value: `heap who "<js test of x>"` walks every object on the heap
      // (queryObjects on Object.prototype, after a GC) and lists the ones the test accepts, by
      // constructor, with their own keys, e.g. heap who "x.ciel && x.ciel.name === 'skyDome'".
      const test = rest.slice(1).join(' ')
      if (!test) fail(1, 'heap who "<js test of x>"')
      await send('HeapProfiler.enable')
      await send('HeapProfiler.collectGarbage', {}, 120000)
      const id = (await send('Runtime.evaluate', { expression: 'Object.prototype', objectGroup: 'it3d-heap' })).result?.result?.objectId
      const q = await send('Runtime.queryObjects', { prototypeObjectId: id, objectGroup: 'it3d-heap' }, 300000)
      const arr = q.result?.objects?.objectId
      if (!arr) fail(3, `queryObjects: ${q.error?.message ?? 'timeout'}`)
      const r = await send('Runtime.callFunctionOn', { objectId: arr, returnByValue: true, functionDeclaration: `function () {
        const out = []
        for (const x of this) { let ok = false; try { ok = (${test}) } catch {} if (ok && out.length < 30) { let keys = []; try { keys = Object.keys(x).slice(0, 14) } catch {} if (typeof ok === 'string') keys.unshift(ok); out.push((x.constructor && x.constructor.name || '?') + ' {' + keys.join(',') + '}') } }
        return { n: this.length, out }
      }` }, 300000)
      await send('Runtime.releaseObjectGroup', { objectGroup: 'it3d-heap' })
      await send('HeapProfiler.disable') // an enabled profiler kept the walked array alive
      const v = r.result?.result?.value
      if (!v) fail(3, `callFunctionOn: ${r.error?.message ?? JSON.stringify(r.result?.exceptionDetails ?? 'timeout')}`)
      console.log(`${v.n} objects walked; ${v.out.length} match:`)
      for (const l of v.out) console.log(`  ${l.slice(0, 200)}`)
      done()
    }
    if (rest[0] === 'gpu') {
      // What the WebGL context holds, from three's side (ANGLE reports none of it): every texture
      // three has uploaded (renderer.properties) sized from its format, mips and layers; every render
      // target with its MSAA samples and depth; every vertex and index buffer of a live mesh. Counted
      // once each, totaled by kind and format, biggest first. Estimates: no driver padding.
      await send('HeapProfiler.enable')
      await send('HeapProfiler.collectGarbage', {}, 120000)
      const id = (await send('Runtime.evaluate', { expression: 'Object.prototype', objectGroup: 'it3d-heap' })).result?.result?.objectId
      const q = await send('Runtime.queryObjects', { prototypeObjectId: id, objectGroup: 'it3d-heap' }, 300000)
      const arr = q.result?.objects?.objectId
      if (!arr) fail(3, `queryObjects: ${q.error?.message ?? 'timeout'}`)
      const r = await send('Runtime.callFunctionOn', { objectId: arr, returnByValue: true, functionDeclaration: `function () {
        const renderer = window.__it3dView && window.__it3dView.renderer
        if (!renderer) return { error: 'no renderer' }
        const props = renderer.properties
        // Bytes per texel or per 4x4 block (compressed), by three's format and type constants.
        const BLOCK = { 33776: 8, 33777: 8, 33778: 16, 33779: 16, 36492: 16, 36494: 16, 36495: 16, 36283: 8, 36284: 8, 36285: 16, 36286: 16 }
        const CH = { 1021: 4, 1023: 4, 1028: 1, 1030: 2, 1024: 1, 1025: 2, 1029: 1, 1031: 2, 1026: 1, 1027: 2, 1033: 4, 1034: 4, 1035: 4 }
        const TYPE = { 1009: 1, 1010: 1, 1011: 2, 1012: 2, 1013: 4, 1014: 4, 1015: 4, 1016: 2, 1017: 2, 1018: 2, 1019: 4, 1020: 4 }
        const texBytes = (t, w, h, layers, mips) => {
          const f = t.format
          if (BLOCK[f]) { let b = 0, ww = w, hh = h; for (let i = 0; i < mips; i++) { b += Math.ceil(ww / 4) * Math.ceil(hh / 4) * BLOCK[f]; ww = Math.max(1, ww >> 1); hh = Math.max(1, hh >> 1) } return b * layers }
          const per = (CH[f] ?? 4) * (TYPE[t.type] ?? 1)
          let b = 0, ww = w, hh = h; for (let i = 0; i < mips; i++) { b += ww * hh * per; ww = Math.max(1, ww >> 1); hh = Math.max(1, hh >> 1) }
          return b * layers
        }
        const by = {}
        const add = (k, b) => { const e = by[k] || (by[k] = { n: 0, mb: 0 }); e.n++; e.mb += b / 1048576 }
        const seen = new Set()
        const rtTextures = new Set()
        for (const x of this) {
          let rt = false; try { rt = x && x.isRenderTarget === true } catch {} if (!rt) continue
          let p = null; try { p = props.get(x) } catch {} if (!p || !p.__webglFramebuffer) continue
          const w = x.width, h = x.height, layers = x.depth || 1, samples = Math.max(1, x.samples || 0)
          let b = 0
          for (const t of (x.textures || [x.texture])) { if (!t) continue; rtTextures.add(t); b += texBytes(t, w, h, x.isWebGLCubeRenderTarget ? 6 : layers, t.generateMipmaps ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1) * (samples > 1 ? 1 + samples : 1) }
          if (x.depthBuffer) b += w * h * 4 * layers * samples
          add('render target ' + w + 'x' + h + (samples > 1 ? ' x' + samples + ' MSAA' : '') + (layers > 1 ? ' [' + layers + ']' : ''), b)
        }
        for (const x of this) {
          let t = false; try { t = x && x.isTexture === true } catch {} if (!t || rtTextures.has(x)) continue
          let p = null; try { p = props.get(x) } catch {} if (!p || !p.__webglTexture) continue
          // Clones share one GL texture per source (three keys uploads by source): count each once.
          const key = p.__webglTexture
          if (seen.has(key)) continue
          seen.add(key)
          const img = x.image || {}
          const mips = x.mipmaps && x.mipmaps.length ? x.mipmaps.length : (x.generateMipmaps ? Math.floor(Math.log2(Math.max(img.width || 1, img.height || 1))) + 1 : 1)
          const w = (x.mipmaps && x.mipmaps[0] && x.mipmaps[0].width) || img.width || 0
          const h = (x.mipmaps && x.mipmaps[0] && x.mipmaps[0].height) || img.height || 0
          const layers = x.isCubeTexture ? 6 : (img.depth || 1)
          const b = texBytes(x, w, h, layers, mips)
          const kind = x.isCompressedArrayTexture ? 'compressed array' : x.isCompressedTexture ? 'compressed' : x.isDataArrayTexture ? 'data array' : x.isData3DTexture ? 'data 3D' : x.isDataTexture ? 'data' : x.isCubeTexture ? 'cube' : x.isCanvasTexture ? 'canvas' : 'image'
          add('texture ' + kind + ' fmt ' + x.format + '/' + x.type + (Math.max(w, h) >= 2048 ? ' >=2048' : Math.max(w, h) >= 1024 ? ' 1024' : ' <1024'), b)
        }
        const bufs = new Set()
        let vb = 0, ib = 0, vn = 0, inn = 0
        for (const x of this) {
          let g = false; try { g = x && x.isBufferGeometry === true } catch {} if (!g) continue
          let p = null; try { for (const a of Object.values(x.attributes || {})) { const d = a.isInterleavedBufferAttribute ? a.data : a; if (bufs.has(d)) continue; bufs.add(d); vb += d.count * (d.stride || d.itemSize) * (d.array ? d.array.BYTES_PER_ELEMENT : 4); vn++ } if (x.index && !bufs.has(x.index)) { bufs.add(x.index); ib += x.index.count * x.index.array.BYTES_PER_ELEMENT; inn++ } } catch {}
        }
        by['buffers vertex (live geometries)'] = { n: vn, mb: vb / 1048576 }
        by['buffers index (live geometries)'] = { n: inn, mb: ib / 1048576 }
        return by
      }` }, 300000)
      await send('Runtime.releaseObjectGroup', { objectGroup: 'it3d-heap' })
      await send('HeapProfiler.disable')
      const v = r.result?.result?.value
      if (!v || v.error) fail(3, `callFunctionOn: ${v?.error ?? r.error?.message ?? JSON.stringify(r.result?.exceptionDetails ?? 'timeout')}`)
      const rows = Object.entries(v).sort((a, b) => b[1].mb - a[1].mb)
      console.log(`  total ${rows.reduce((a, [, e]) => a + e.mb, 0).toFixed(0)} MB (estimate)`)
      for (const [k, e] of rows.slice(0, Number(rest[1] ?? 40))) console.log(`  ${String(e.n).padStart(6)}  ${e.mb.toFixed(0).padStart(6)} MB  ${k}`)
      done()
    }
    if (rest[0] === 'geometry') {
      // Every live mesh's geometry CPU bytes (attribute and index arrays, each array counted once),
      // totaled by what the mesh is: shown or hidden, with a ray index (BVH) or not, and its name's
      // first word. Arrays no mesh reaches are totaled apart. Which geometry copies are only drawn.
      await send('HeapProfiler.enable')
      await send('HeapProfiler.collectGarbage', {}, 120000)
      const id = (await send('Runtime.evaluate', { expression: 'Object.prototype', objectGroup: 'it3d-heap' })).result?.result?.objectId
      const q = await send('Runtime.queryObjects', { prototypeObjectId: id, objectGroup: 'it3d-heap' }, 300000)
      const arr = q.result?.objects?.objectId
      if (!arr) fail(3, `queryObjects: ${q.error?.message ?? 'timeout'}`)
      const r = await send('Runtime.callFunctionOn', { objectId: arr, returnByValue: true, functionDeclaration: `function () {
        // An array any ray-indexed (BVH) mesh uses is kept: counted under 'kept (bvh)'. Every other
        // array goes to the first mesh met that uses it, split vertex / index.
        const by = {}; const seen = new Set()
        const arrays = (g) => { const out = []; try { for (const a of Object.values(g.attributes || {})) { const x = a && (a.array || (a.data && a.data.array)); if (x && x.byteLength) out.push(['v', x]) } if (g.index && g.index.array) out.push(['i', g.index.array]) } catch {} return out }
        const meshes = []
        for (const x of this) { let ok = false; try { ok = x && (x.isMesh === true || x.isLine === true || x.isPoints === true) && !!x.geometry } catch {} if (ok) meshes.push(x) }
        const add = (kind, n, v, i) => { const e = by[kind] || (by[kind] = { n: 0, mb: 0, vmb: 0, imb: 0 }); e.n += n; e.vmb += v / 1048576; e.imb += i / 1048576; e.mb = e.vmb + e.imb }
        for (const x of meshes) {
          if (!x.geometry.boundsTree) continue
          let v = 0, i = 0; for (const [t, a] of arrays(x.geometry)) if (!seen.has(a)) { seen.add(a); if (t === 'v') v += a.byteLength; else i += a.byteLength }
          add('kept (bvh)', 1, v, i)
        }
        for (const x of meshes) {
          let v = 0, i = 0; for (const [t, a] of arrays(x.geometry)) if (!seen.has(a)) { seen.add(a); if (t === 'v') v += a.byteLength; else i += a.byteLength }
          if (v + i === 0) continue
          let name = ''; try { name = String(x.name || x.geometry.name || '') } catch {}
          const known = /^(merged-map|merged-glow|merged-plain|merged-decal|structure-back|depth-prepass|map-shadow)$/.test(name) ? name : (name.split(/[^A-Za-z]+/).filter(Boolean)[0] || '').slice(0, 24)
          add((x.isInstancedMesh ? 'Instanced' : x.isSkinnedMesh ? 'Skinned' : x.isMesh ? 'Mesh' : 'Line/Points') + (x.visible ? ' shown' : ' hidden') + (known ? ' ' + known : ''), 1, v, i)
        }
        // Geometries no mesh holds (libraries, casters, ragdolls), by name and ray index.
        for (const x of this) {
          let g = false; try { g = x && x.isBufferGeometry === true } catch {} if (!g) continue
          let v = 0, i = 0; for (const [t, a] of arrays(x)) if (!seen.has(a)) { seen.add(a); if (t === 'v') v += a.byteLength; else i += a.byteLength }
          if (v + i === 0) continue
          let name = '', sig = ''
          try {
            name = (String(x.name || '').split(/[^A-Za-z]+/).filter(Boolean)[0] || '').slice(0, 24)
            // Its attribute names and userData keys: what made it (a loader, a merge, a library).
            sig = ' [' + Object.keys(x.attributes || {}).sort().join(',') + (x.index ? ',idx' : '') + ']' + (Object.keys(x.userData || {}).length ? ' ud=' + Object.keys(x.userData).sort().slice(0, 5).join('|') : '') + (Object.keys(x.morphAttributes || {}).length ? ' morph' : '')
          } catch {}
          add('geometry, no mesh' + (x.boundsTree ? ' +bvh' : '') + (name ? ' ' + name : '') + sig, 1, v, i)
        }
        let loose = 0, looseN = 0
        for (const x of this) { let a = null; try { if (x && x.isBufferAttribute === true) a = x.array } catch {} if (a && a.byteLength && !seen.has(a)) { seen.add(a); loose += a.byteLength; looseN++ } }
        by['(attributes no mesh reaches)'] = { n: looseN, mb: loose / 1048576, vmb: loose / 1048576, imb: 0 }
        return by
      }` }, 300000)
      await send('Runtime.releaseObjectGroup', { objectGroup: 'it3d-heap' })
      await send('HeapProfiler.disable')
      const v = r.result?.result?.value
      if (!v) fail(3, `callFunctionOn: ${r.error?.message ?? JSON.stringify(r.result?.exceptionDetails ?? 'timeout')}`)
      const rows = Object.entries(v).sort((a, b) => b[1].mb - a[1].mb)
      console.log(`  total ${rows.reduce((a, [, e]) => a + e.mb, 0).toFixed(0)} MB`)
      for (const [k, e] of rows.slice(0, Number(rest[1] ?? 30))) console.log(`  ${String(e.n).padStart(6)}  ${e.mb.toFixed(0).padStart(6)} MB (vertex ${e.vmb.toFixed(0)}, index ${e.imb.toFixed(0)})  ${k}`)
      done()
    }
    if (rest[0] === 'textures') {
      // Every live texture's CPU level bytes (mipmaps' and image data), totaled by kind, each
      // array once (clones share their levels): which textures hold the CPU copies.
      await send('HeapProfiler.enable')
      await send('HeapProfiler.collectGarbage', {}, 120000)
      const id = (await send('Runtime.evaluate', { expression: 'Object.prototype', objectGroup: 'it3d-heap' })).result?.result?.objectId
      const q = await send('Runtime.queryObjects', { prototypeObjectId: id, objectGroup: 'it3d-heap' }, 300000)
      const arr = q.result?.objects?.objectId
      if (!arr) fail(3, `queryObjects: ${q.error?.message ?? 'timeout'}`)
      const r = await send('Runtime.callFunctionOn', { objectId: arr, returnByValue: true, functionDeclaration: `function () {
        const by = {}; const seen = new Set()
        for (const x of this) {
          let isTex = false; try { isTex = x && x.isTexture === true } catch {} if (!isTex) continue
          let b = 0, shared = 0
          try {
            for (const m of (x.mipmaps || [])) { const d = m && m.data; if (d && d.byteLength) { if (seen.has(d)) shared += d.byteLength; else { seen.add(d); b += d.byteLength } } }
            const d = x.image && x.image.data; if (d && d.byteLength) { if (seen.has(d)) shared += d.byteLength; else { seen.add(d); b += d.byteLength } }
          } catch {}
          const kind = (x.isCompressedArrayTexture ? 'CompressedArray' : x.isDataArrayTexture ? 'DataArray' : x.isCompressedTexture ? 'Compressed' : x.isDataTexture ? 'Data' : x.isCubeTexture ? 'Cube' : 'Texture')
          const e = by[kind] || (by[kind] = { n: 0, mb: 0, sharedMb: 0 }); e.n++; e.mb += b / 1048576; e.sharedMb += shared / 1048576
        }
        return by
      }` }, 300000)
      await send('Runtime.releaseObjectGroup', { objectGroup: 'it3d-heap' })
      await send('HeapProfiler.disable')
      const v = r.result?.result?.value
      if (!v) fail(3, `callFunctionOn: ${r.error?.message ?? JSON.stringify(r.result?.exceptionDetails ?? 'timeout')}`)
      for (const [k, e] of Object.entries(v).sort((a, b) => b[1].mb - a[1].mb)) console.log(`  ${String(e.n).padStart(6)}  ${e.mb.toFixed(0).padStart(6)} MB own  ${e.sharedMb.toFixed(0).padStart(6)} MB shared  ${k}`)
      done()
    }
    if (rest[0] === 'live') {
      // What is alive after a forced GC (read-only): the heap's size, every ArrayBuffer's bytes, and
      // every three.js object (EventDispatcher and up: Object3D by type, geometries with their
      // attribute bytes, materials, textures, render targets) plus WebGLRenderers, by kind, found
      // with Runtime.queryObjects on their prototypes (no snapshot: a 6 GB heap would not stream).
      // `--diff <file>`: the first run records a baseline there, every later run prints the growth.
      const diffIdx = rest.indexOf('--diff')
      const diffFile = diffIdx >= 0 ? rest[diffIdx + 1] : null
      await send('HeapProfiler.enable')
      for (let i = 0; i < 2; i++) await send('HeapProfiler.collectGarbage', {}, 120000)
      const use = (await send('Runtime.getHeapUsage')).result ?? {}
      const protoId = async (expr) => (await send('Runtime.evaluate', { expression: expr, objectGroup: 'it3d-heap' }, 10000)).result?.result?.objectId
      const census = async (expr, fn) => {
        const id = await protoId(expr)
        if (!id) return null
        const q = await send('Runtime.queryObjects', { prototypeObjectId: id, objectGroup: 'it3d-heap' }, 120000)
        const arr = q.result?.objects?.objectId
        if (!arr) return null
        const r = await send('Runtime.callFunctionOn', { objectId: arr, returnByValue: true, functionDeclaration: fn }, 120000)
        await send('Runtime.releaseObjectGroup', { objectGroup: 'it3d-heap' })
        return r.result?.result?.value ?? null
      }
      const rows = {}
      const add = (k, n, b) => { rows[k] = { count: (rows[k]?.count ?? 0) + n, bytes: (rows[k]?.bytes ?? 0) + b } }
      const ab = await census('ArrayBuffer.prototype', 'function () { let b = 0; for (const x of this) b += x.byteLength; return { n: this.length, b } }')
      if (ab) add('ArrayBuffer', ab.n, ab.b)
      const sab = await census('SharedArrayBuffer.prototype', 'function () { let b = 0; for (const x of this) b += x.byteLength; return { n: this.length, b } }')
      if (sab?.n) add('SharedArrayBuffer', sab.n, sab.b)
      const ren = await census('window.__it3dView && Object.getPrototypeOf(window.__it3dView.renderer)', 'function () { return { n: this.length, lost: this.filter((r) => { try { return r.getContext().isContextLost() } catch { return true } }).length } }')
      if (ren) add(`WebGLRenderer (${ren.lost} lost)`, ren.n, 0)
      const three = await census(
        "(() => { let p = window.__it3dView && window.__it3dView.scene; while (p && !Object.prototype.hasOwnProperty.call(p, 'dispatchEvent')) p = Object.getPrototypeOf(p); return p })()",
        `function () {
          const o = {}
          const put = (k, b) => { const r = o[k] ?? (o[k] = [0, 0]); r[0]++; r[1] += b }
          const img = (t) => { const i = t.image; if (!i) return 0; const d = i.data; if (d && d.byteLength) return seen.has(d.buffer) ? 0 : (seen.add(d.buffer), d.byteLength); return (i.width || 0) * (i.height || 0) * (i.depth || 1) * 4 }
          // Bytes count each ArrayBuffer once (attributes share interleaved and merged buffers).
          const seen = new Set()
          const own = (a) => { const buf = a && (a.array ?? a.data?.array); if (!buf || !buf.buffer || seen.has(buf.buffer)) return 0; seen.add(buf.buffer); return buf.buffer.byteLength }
          // What the shown scene reaches: a geometry outside it is held by something else (a cache,
          // a pool, or a leak); the scenes are listed by name and size so an old match's shows.
          const live = new Set()
          const root = window.__it3dView && window.__it3dView.scene
          if (root) root.traverse((n) => { if (n.geometry) live.add(n.geometry) })
          for (const x of this) {
            if (x.isScene) put('Scene ' + (x === root ? '(shown) ' : '') + (x.name || '-') + ' ' + x.children.length + ' children', 0)
            else if (x.isObject3D && !x.parent && x.children.length) {
              // A detached tree (no parent): a cached model, a pool, or an old match's leftovers.
              let b = 0
              const s2 = new Set()
              x.traverse((n) => { const g = n.geometry; if (!g || s2.has(g)) return; s2.add(g); if (g.index) b += own(g.index); for (const k in g.attributes) b += own(g.attributes[k]) })
              put('detached tree: ' + (x.name || x.type).slice(0, 60), b)
            }
            else if (x.isObject3D) put('Object3D:' + (x.isMesh ? 'Mesh' : x.isLight ? 'Light' : x.isCamera ? 'Camera' : x.type), 0)
            else if (x.isBufferGeometry) { let b = own(x.index); for (const k in x.attributes) b += own(x.attributes[k]); put(live.has(x) ? 'BufferGeometry in the shown scene' : 'BufferGeometry outside it', b) }
            else if (x.isMaterial) put('Material', 0)
            else if (x.isTexture) put(x.isRenderTargetTexture ? 'Texture (render target)' : 'Texture', x.isRenderTargetTexture ? 0 : img(x))
            else if (x.isRenderTarget || x.isWebGLRenderTarget) put('RenderTarget', (x.width || 0) * (x.height || 0) * 8 * (x.textures ? x.textures.length : 1))
            else put('other:' + (x.constructor && x.constructor.name || '?'), 0)
          }
          return o
        }`,
      )
      for (const [k, [n, b]] of Object.entries(three ?? {})) add(k, n, b)
      await send('HeapProfiler.disable') // an enabled profiler kept the query arrays alive
      const mb = (b) => (b / 1048576).toFixed(0)
      console.log(`after GC: JS heap used ${mb(use.usedSize ?? 0)} MB of ${mb(use.totalSize ?? 0)} MB${use.backingStorageSize != null ? `, backing stores ${mb(use.backingStorageSize)} MB` : ''}${use.embedderHeapUsedSize != null ? `, embedder ${mb(use.embedderHeapUsedSize)} MB` : ''}`)
      const now = { at: new Date().toISOString(), used: use.usedSize ?? 0, rows }
      let base = null
      if (diffFile && fs.existsSync(diffFile)) base = JSON.parse(fs.readFileSync(diffFile, 'utf8'))
      else if (diffFile) { fs.writeFileSync(diffFile, JSON.stringify(now)); console.log(`baseline recorded to ${diffFile}`) }
      if (base) console.log(`growth since ${base.at}: heap ${mb(now.used - base.used)} MB`)
      const keys = Object.keys(rows).concat(base ? Object.keys(base.rows).filter((k) => !rows[k]) : [])
      const line = (k) => { const r = rows[k] ?? { count: 0, bytes: 0 }; const b = base?.rows[k] ?? { count: 0, bytes: 0 }; return base ? `${String(r.count - b.count).padStart(8)} ${mb(r.bytes - b.bytes).padStart(7)} MB  (now ${r.count}, ${mb(r.bytes)} MB)  ${k}` : `${String(r.count).padStart(8)} ${mb(r.bytes).padStart(7)} MB  ${k}` }
      const order = keys.sort((a, b) => base ? Math.abs((rows[b]?.bytes ?? 0) - (base.rows[b]?.bytes ?? 0)) + Math.abs((rows[b]?.count ?? 0) - (base.rows[b]?.count ?? 0)) - Math.abs((rows[a]?.bytes ?? 0) - (base.rows[a]?.bytes ?? 0)) - Math.abs((rows[a]?.count ?? 0) - (base.rows[a]?.count ?? 0)) : (rows[b].bytes - rows[a].bytes) || (rows[b].count - rows[a].count))
      console.log(base ? '  +count     +MB  kind' : '   count      MB  kind')
      for (const k of order.slice(0, 30)) console.log(line(k))
      done()
    }
    // Read-only: V8's sampling heap profiler over <seconds>, with the objects already collected
    // kept in the sample (a flood of short-lived garbage shows by the function that allocated it).
    const secs = Math.min(90, Math.max(1, Number(rest[0] ?? 5)))
    await send('HeapProfiler.enable')
    const started = await send('HeapProfiler.startSampling', { samplingInterval: 32768, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
    if (started.error) fail(3, `HeapProfiler.startSampling: ${started.error.message}`)
    await new Promise((r) => setTimeout(r, secs * 1000))
    const r = await send('HeapProfiler.stopSampling', {}, 60000)
    const profile = r.result?.profile
    if (!profile) fail(3, 'no heap profile')
    if (rest[1]) fs.writeFileSync(rest[1], JSON.stringify(profile))
    const self = new Map()
    let total = 0
    const walk = (n, stack) => {
      const f = n.callFrame
      const name = `${f.functionName || '(anonymous)'} ${f.url ? `${f.url.split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}` : ''}`.trim()
      const path = [...stack, name]
      if (n.selfSize > 0) { total += n.selfSize; const k = path.slice(-4).reverse().join(' < '); self.set(k, (self.get(k) ?? 0) + n.selfSize) }
      for (const c of n.children ?? []) walk(c, path)
    }
    walk(profile.head, [])
    console.log(`${(total / 1048576).toFixed(0)} MB allocated (sampled) over ${secs} s; by allocating function, with its 3 callers:`)
    for (const [k, b] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`${(b / 1048576).toFixed(1).padStart(8)} MB  ${k}`)
    done()
  }
  case 'logpoint': {
    // Read-only: count what an expression says at one place of the page's code, over a few seconds.
    // The breakpoint's condition records and returns false, so the page never stops; should a pause
    // still happen (a condition the debugger could not run), it is resumed at once and counted.
    const [urlRegex, lineArg, colArg, expr] = rest
    const line = Number(lineArg), col = Number(colArg)
    if (!urlRegex || !(line > 0) || !(col > 0) || !expr) fail(1, 'logpoint <urlRegex> <line> <col> "<expr>" [seconds]')
    const secs = Math.min(30, Math.max(1, Number(rest[4] ?? 5)))
    const store = '__it3dLogpoint'
    // The wrapper's own names must not shadow the frame's (minified locals are one or two letters).
    const condition = `(() => { const __lpMap = (globalThis.${store} ??= new Map()); try { const __lpKey = (${expr}); if (__lpKey != null && __lpKey !== false) __lpMap.set(String(__lpKey), (__lpMap.get(String(__lpKey)) ?? 0) + 1) } catch (__lpErr) { const __lpKey = 'error: ' + __lpErr; __lpMap.set(__lpKey, (__lpMap.get(__lpKey) ?? 0) + 1) } return false })()`
    let pauses = 0
    listeners.set('Debugger.paused', () => { pauses++; void send('Debugger.resume') })
    await send('Debugger.enable')
    await send('Runtime.evaluate', { expression: `globalThis.${store} = new Map()` })
    const bp = await send('Debugger.setBreakpointByUrl', { urlRegex, lineNumber: line - 1, columnNumber: col - 1, condition })
    if (bp.error || !bp.result?.breakpointId) { await send('Debugger.disable'); fail(2, `setBreakpointByUrl: ${bp.error?.message ?? 'no breakpoint'}`) }
    const at = bp.result.locations?.[0]
    console.log(`set at ${at ? `${at.lineNumber + 1}:${at.columnNumber + 1}` : 'no resolved location (no script matched yet)'}; counting ${secs} s`)
    await new Promise((r) => setTimeout(r, secs * 1000))
    await send('Debugger.removeBreakpoint', { breakpointId: bp.result.breakpointId })
    await send('Debugger.disable')
    const got = await send('Runtime.evaluate', { expression: `(() => { const m = globalThis.${store}; delete globalThis.${store}; return m ? [...m] : [] })()`, returnByValue: true })
    const rows = (got.result?.result?.value ?? []).sort((a, b) => b[1] - a[1])
    const total = rows.reduce((s, r) => s + r[1], 0)
    console.log(`${total} counted hits in ${secs} s (${(total / secs).toFixed(0)} a second)${pauses ? `; ${pauses} pause(s) resumed` : ''}`)
    for (const [k, n] of rows.slice(0, 40)) console.log(`${String(n).padStart(7)}  ${k}`)
    done()
  }
  case 'nodes': {
    // Read-only: DOM node ids from a trace (DOMNodeIds, CDP's backendNodeId) to the elements now.
    const ids = rest.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    if (!ids.length) fail(1, 'nodes <id> [...]')
    await send('DOM.getDocument', { depth: 0 })
    for (const id of ids) {
      const r = await send('DOM.resolveNode', { backendNodeId: id })
      const objectId = r.result?.object?.objectId
      if (!objectId) { console.log(`  ${id}: gone (${r.error?.message ?? 'no node'})`); continue }
      const v = await send('Runtime.callFunctionOn', { objectId, returnByValue: true, functionDeclaration: `function () {
        const el = this.nodeType === 1 ? this : this.parentElement
        if (!el) return { node: this.nodeName }
        const s = getComputedStyle(el), b = el.getBoundingClientRect()
        const path = []
        for (let e = el; e && e !== document.body && path.length < 5; e = e.parentElement) path.push(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : ''))
        const fx = {}
        for (const k of ['filter', 'backdropFilter', 'mixBlendMode', 'boxShadow', 'textShadow', 'backgroundImage', 'maskImage', 'clipPath', 'opacity', 'transform', 'willChange']) { const x = s[k]; if (x && x !== 'none' && x !== 'normal' && x !== '1' && x !== 'auto') fx[k] = String(x).slice(0, 120) }
        const svgFx = [...el.querySelectorAll('filter, [filter], [mask], [style*=mix-blend], linearGradient, radialGradient')].slice(0, 8).map((e) => e.tagName + (e.id ? '#' + e.id : '') + (e.getAttribute('filter') ? ' filter=' + e.getAttribute('filter') : ''))
        return { node: this.nodeName, path: path.join(' < '), rect: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)], fx, svgFx, html: el.outerHTML.slice(0, 160) }
      }` })
      console.log(`  ${id}: ${JSON.stringify(v.result?.result?.value ?? v.error ?? null)}`)
    }
    done()
  }
  case 'console': {
    // The page's exceptions and console errors/warnings over <seconds> (read-only), grouped.
    const secs = Math.min(30, Math.max(1, Number(rest[0] ?? 2)))
    const seen = new Map()
    const note = (k) => seen.set(k, (seen.get(k) ?? 0) + 1)
    listeners.set('Runtime.exceptionThrown', (p) => note(`exception: ${(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text ?? '').split('\n').slice(0, 6).join('\n    ')}`))
    listeners.set('Runtime.consoleAPICalled', (p) => {
      const text = p.args.map((a) => a.value ?? a.description ?? '').join(' ')
      // Errors, warnings, and the viewer's own info lines (load facts such as "N of M lamp shadow
      // maps drawn" or "lamp grid coarsened to ..."), which are logged at info.
      const own = (p.type === 'info' || p.type === 'log') && /^(3D replay|replay 3D):/.test(text)
      if (p.type !== 'error' && p.type !== 'warning' && !own) return
      note(`${p.type}: ${text.slice(0, 400)}`)
    })
    await send('Runtime.enable')
    await new Promise((r) => setTimeout(r, secs * 1000))
    if (!seen.size) done(`no exceptions or console errors in ${secs} s`)
    for (const [k, n] of [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`${String(n).padStart(5)}x ${k}`)
    done()
  }
  case 'state': {
    const s = await evaluate('window.__it3dState ?? null')
    console.log(s ? JSON.stringify(s, null, 1) : 'no state (this build does not publish window.__it3dState)')
    await lateNote()
    await soundNote()
    done()
  }
  case 'eval':
    done(await evaluate(rest.join(' ')))
  case 'retainers': {
    // Who holds objects of a class: one heap snapshot (after a forced GC), then for each node
    // named <name> (up to --max 4) its shortest path from the GC roots over strong edges.
    // Take it on a page that holds little (the match list), never on a multi-GB one: a snapshot
    // doubles the heap while it is taken.
    const name = rest[0]
    if (!name) fail(1, 'retainers <constructor name, e.g. AudioContext> [--max 4]')
    const maxI = process.argv.indexOf('--max')
    const max = maxI > 0 ? Number(process.argv[maxI + 1]) : 4
    const chunks = []
    listeners.set('HeapProfiler.addHeapSnapshotChunk', (p) => chunks.push(p.chunk))
    await send('HeapProfiler.enable')
    await send('HeapProfiler.collectGarbage', {}, 60000)
    const t = await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: false }, 600000)
    if (t.timeout) fail(3, 'the snapshot did not finish in 10 min')
    let snap
    try { snap = JSON.parse(chunks.join('')) } catch (e) { fail(2, `snapshot too large to read (${chunks.reduce((a, c) => a + c.length, 0)} chars): ${e.message}`) }
    chunks.length = 0
    const meta = snap.snapshot.meta
    const N = meta.node_fields.length
    const E = meta.edge_fields.length
    const nType = meta.node_fields.indexOf('type'), nName = meta.node_fields.indexOf('name'), nEdges = meta.node_fields.indexOf('edge_count'), nSize = meta.node_fields.indexOf('self_size')
    const eType = meta.edge_fields.indexOf('type'), eName = meta.edge_fields.indexOf('name_or_index'), eTo = meta.edge_fields.indexOf('to_node')
    const nodeTypes = meta.node_types[nType], edgeTypes = meta.edge_types[eType]
    const { nodes, edges, strings } = snap
    const count = nodes.length / N
    const firstEdge = new Uint32Array(count + 1)
    for (let i = 0, e = 0; i < count; i++) { firstEdge[i] = e; e += nodes[i * N + nEdges] * E; firstEdge[i + 1] = e }
    const weak = edgeTypes.indexOf('weak'), shortcut = edgeTypes.indexOf('shortcut')
    const parentNode = new Int32Array(count).fill(-1), parentEdge = new Int32Array(count).fill(-1)
    const seen = new Uint8Array(count); seen[0] = 1
    let queue = [0]
    while (queue.length) {
      const next = []
      for (const i of queue) {
        for (let e = firstEdge[i]; e < firstEdge[i + 1]; e += E) {
          const ty = edges[e + eType]
          if (ty === weak || ty === shortcut) continue
          const j = edges[e + eTo] / N
          if (seen[j]) continue
          seen[j] = 1; parentNode[j] = i; parentEdge[j] = e; next.push(j)
        }
      }
      queue = next
    }
    const label = (i) => `${nodeTypes[nodes[i * N + nType]]}:${String(strings[nodes[i * N + nName]]).slice(0, 60)}`
    const edgeLabel = (e) => { const ty = edgeTypes[edges[e + eType]]; const n = edges[e + eName]; return ty === 'element' || ty === 'hidden' ? `[${n}]` : `.${String(strings[n]).slice(0, 40)}` }
    const hits = []
    for (let i = 0; i < count; i++) if (strings[nodes[i * N + nName]] === name && nodeTypes[nodes[i * N + nType]] !== 'hidden') hits.push(i)
    console.log(`${hits.length} node(s) named ${name}; snapshot ${count} nodes`)
    for (const i of hits.slice(0, max)) {
      const path = []
      for (let j = i; j > 0 && parentNode[j] >= 0; j = parentNode[j]) path.unshift(`${edgeLabel(parentEdge[j])} -> ${label(j)}`)
      console.log(`\n${label(i)} (self ${nodes[i * N + nSize]} B): ${seen[i] ? `${path.length} steps from the roots` : 'not reachable over strong edges'}`)
      for (const step of path.slice(-24)) console.log(`   ${step}`)
    }
    done()
  }
  case 'retained': {
    // What the page holds after a forced GC, by kind, without a heap snapshot (a snapshot of a
    // multi-GB page doubles its memory): every live ArrayBuffer (count, bytes, the largest),
    // AudioBuffer (count, seconds, bytes) and three.js Object3D / BufferGeometry / Texture /
    // Material, found with CDP's Runtime.queryObjects on their prototypes. Compare two runs (an
    // open of A, then A again after B) to see what a match open leaves behind.
    const top = Number(rest[0] ?? 12)
    await send('HeapProfiler.enable')
    await send('HeapProfiler.collectGarbage', {}, 60000)
    const group = 'it3d-heap'
    const protoId = async (expr) => (await send('Runtime.evaluate', { expression: expr, objectGroup: group }, 20000)).result?.result?.objectId ?? null
    const stats = async (expr, fn) => {
      const id = await protoId(expr)
      if (!id) return null
      const q = await send('Runtime.queryObjects', { prototypeObjectId: id, objectGroup: group }, 120000)
      const arr = q.result?.objects?.objectId
      if (!arr) return q.timeout ? 'timed out' : null
      const r = await send('Runtime.callFunctionOn', { objectId: arr, functionDeclaration: fn, returnByValue: true, arguments: [{ value: top }] }, 120000)
      return r.result?.result?.value ?? r.result?.exceptionDetails?.text ?? null
    }
    // A three.js object reachable from the page's own debug hooks (shallow), for the prototypes.
    const find3 = (flag) => `(() => { const seen = new Set(); const hit = (o, d) => { if (!o || typeof o !== 'object' || seen.has(o) || d > 3) return null; seen.add(o); if (o.${flag} === true) return o; for (const k of Object.keys(o).slice(0, 200)) { let v; try { v = o[k] } catch { continue } const h = hit(v, d + 1); if (h) return h } return null }; for (const k of Object.keys(window).filter((k) => k.startsWith('__it3d'))) { let v; try { v = window[k] } catch { continue } const h = hit(typeof v === 'function' ? null : v, 0); if (h) { let p = Object.getPrototypeOf(h); while (p && Object.getPrototypeOf(p) && Object.getPrototypeOf(p).${flag} === true) p = Object.getPrototypeOf(p); return p } } return null })()`
    const out = {}
    out.memory = await evaluate('(() => { const m = performance.memory; return m ? { usedMB: Math.round(m.usedJSHeapSize / 1048576), totalMB: Math.round(m.totalJSHeapSize / 1048576) } : null })()')
    out.arrayBuffers = await stats('ArrayBuffer.prototype', `function (top) { const s = this.map((b) => b.byteLength).sort((a, b) => b - a); const total = s.reduce((a, b) => a + b, 0); const big = s.filter((x) => x >= 1048576); return { count: s.length, totalMB: Math.round(total / 1048576), over1MB: big.length, over1MBTotalMB: Math.round(big.reduce((a, b) => a + b, 0) / 1048576), largestMB: s.slice(0, top).map((x) => Math.round(x / 104857.6) / 10) } }`)
    out.audioBuffers = await stats('AudioBuffer.prototype', `function (top) { const s = this.map((b) => ({ ch: b.numberOfChannels, s: Math.round(b.duration * 10) / 10, mb: Math.round(b.length * b.numberOfChannels * 4 / 104857.6) / 10 })).sort((a, b) => b.mb - a.mb); return { count: s.length, totalMB: Math.round(s.reduce((a, b) => a + b.mb, 0)), seconds: Math.round(s.reduce((a, b) => a + b.s, 0)), largest: s.slice(0, top) } }`)
    // The audio contexts alive (each match's player owns one; a closed one still held means its
    // player, and the buffers it decoded, are still held).
    out.audioContexts = await stats('BaseAudioContext.prototype', `function () { const by = {}; let n = 0; for (const c of this) { let k; try { k = (c.constructor?.name || '?') + ':' + c.state } catch { continue } n++; by[k] = (by[k] || 0) + 1 } return { count: n, byKindState: by } }`)
    // three's EventDispatcher is the base of Object3D, BufferGeometry, Material and Texture: one
    // query over it, classified by the instances' own flags.
    out.three = await stats(`(() => { const p = ${find3('isObject3D')}; if (!p) return null; let q = p; while (Object.getPrototypeOf(q) && Object.getPrototypeOf(q) !== Object.prototype) q = Object.getPrototypeOf(q); return q })()`, `function (top) {
      const kinds = { scenes: 0, object3d: 0, meshes: 0, geometries: 0, materials: 0, textures: 0, renderTargets: 0, other: 0 }
      const bufs = new Set(); let geoBytes = 0; let texBytes = 0; const byName = {}
      const add = (arr) => { if (arr && arr.buffer && !bufs.has(arr.buffer)) { bufs.add(arr.buffer); geoBytes += arr.buffer.byteLength } }
      for (const o of this) {
        try {
          if (o.isObject3D) { kinds.object3d++; if (o.isScene) kinds.scenes++; if (o.isMesh) kinds.meshes++; const n = (o.name || o.type || '?').replace(/[_-]?\\d+$/, ''); byName[n] = (byName[n] || 0) + 1 }
          else if (o.isBufferGeometry) { kinds.geometries++; for (const a of Object.values(o.attributes || {})) add(a.array || a.data?.array); add(o.index?.array) }
          else if (o.isMaterial) kinds.materials++
          else if (o.isTexture) { kinds.textures++; for (const m of o.mipmaps || []) texBytes += m?.data?.byteLength || 0; try { texBytes += o.image?.data?.byteLength || 0 } catch {} }
          else if (o.isWebGLRenderTarget || o.isRenderTarget) kinds.renderTargets++
          else kinds.other++
        } catch { kinds.other++ }
      }
      return { ...kinds, geometryCpuMB: Math.round(geoBytes / 1048576), textureCpuMB: Math.round(texBytes / 1048576), topObjectNames: Object.fromEntries(Object.entries(byName).sort((a, b) => b[1] - a[1]).slice(0, top)) }
    }`)
    await send('Runtime.releaseObjectGroup', { objectGroup: group })
    done(out)
  }
  case 'inspect': {
    // The view's surface inspector (useSurfaceProbe: Alt+click) at fractions of the 3D canvas,
    // 0..1 from the top left: prints the line it logs (game material, shader, family, position).
    if (rest.length < 2 || rest.length % 2) fail(1, 'inspect <x> <y> [<x> <y> ...] (fractions of the 3D view, 0..1 from top left)')
    await send('Runtime.enable')
    const lines = []
    listeners.set('Runtime.consoleAPICalled', (p) => {
      const text = (p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')
      if (text.includes('surface inspected')) lines.push(text.replace(/^.*surface inspected\s*/, ''))
    })
    const box = await evaluate(`(() => { const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]; const r = c.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] })()`)
    for (let i = 0; i < rest.length; i += 2) {
      const x = box[0] + box[2] * Number(rest[i])
      const y = box[1] + box[3] * Number(rest[i + 1])
      const before = lines.length
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers: 1 })
      for (let t = 0; t < 20 && lines.length === before; t++) await new Promise((r) => setTimeout(r, 50))
      console.log(`${rest[i]} ${rest[i + 1]}: ${lines.length > before ? lines.at(-1) : 'nothing (no surface, or a click the view did not take)'}`)
    }
    done()
  }
  case 'pick': {
    // What the shown 3D view draws under a page pixel (CSS pixels of the page, as a screenshot of
    // the page reads them): the nearest hits' object, parents, material, bound textures, uv and
    // userData keys. tools/pickLib.mjs: visible meshes only, bounding spheres first, 200 ms cap.
    const flag = (name, dflt) => {
      const i = rest.indexOf(name)
      return i >= 0 ? Number(rest[i + 1]) : dflt
    }
    const [px, py] = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--'))).map(Number)
    if (!Number.isFinite(px) || !Number.isFinite(py)) fail(1, 'pick <x> <y> [--cap 60] [--n 3] [--time 200] (page CSS pixels)')
    const { pickExpression } = await import('./pickLib.mjs')
    const r = await evaluate(pickExpression(px, py, { cap: flag('--cap', 60), n: flag('--n', 3), budgetMs: flag('--time', 200) }))
    if (!r || r.error) fail(2, r?.error ?? 'no answer from the page')
    console.log(`pick ${px},${py}: ${r.hits.length} hit(s) within ${r.cap} u; ${r.meshes} meshes, ${r.triangles} triangles in ${r.ms} ms${r.cut ? ` (CUT at the ${flag('--time', 200)} ms cap: farther or later meshes were not tested; raise --time)` : ''}`)
    r.hits.forEach((h, i) => {
      console.log(`#${i + 1} ${h.distance} u  ${h.object}  <- ${h.parents.join(' <- ')}`)
      console.log(`   at scene ${h.point.join(',')} (Halo ${h.halo.join(',')} if the scene is in glTF axes)${h.mergedTextures !== undefined ? `   merged material, ${h.mergedTextures} textures` : ''}`)
      if (h.rowSource !== undefined) console.log(`   layered row: ${typeof h.rowSource === 'string' ? h.rowSource : JSON.stringify(h.rowSource)}`)
      console.log(`   instanced: ${h.instanced}   material: ${h.material}`)
      for (const t of h.textures) console.log(`   ${t}`)
      console.log(`   uv: ${Object.entries(h.uv).map(([k, v]) => `${k} ${v?.join(',')}`).join('  ') || '(none)'}${Object.keys(h.attributes).length ? `   attrs: ${Object.entries(h.attributes).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''}`)
      if (h.objectUserData.length) console.log(`   object userData: ${h.objectUserData.join(', ')}`)
      if (h.materialUserData.length) console.log(`   material userData: ${h.materialUserData.join(', ')}`)
    })
    done()
  }
  case 'reload-with': {
    // The one reload this tool does, on request: build-time switches (`window.__it3dProbeAtlas =
    // false` and the like) are read when the map builds, so they must exist before the page's
    // first script. The source runs at the new document's start, then is unregistered: a later
    // reload is plain again. Open the match afterwards (open-match.mjs), the switches persist
    // through the page's own navigation.
    const source = rest.join(' ')
    if (!source) fail(1, 'reload-with "<js run before the page loads>"')
    await send('Page.enable')
    const added = await send('Page.addScriptToEvaluateOnNewDocument', { source })
    const loaded = new Promise((r) => listeners.set('Page.loadEventFired', r))
    await send('Page.reload', { ignoreCache: false })
    await Promise.race([loaded, new Promise((r) => setTimeout(r, 30000))])
    if (added.result?.identifier) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.result.identifier })
    done(`reloaded with: ${source}`)
  }
  case 'follow': {
    const who = rest.join(' ')
    const r = await evaluate(`(() => { const sel = document.querySelector('select[aria-label=Viewpoint]'); if (!sel) return 'no viewpoint menu'; const want = ${JSON.stringify(who.toLowerCase())}; const o = [...sel.options].find((o) => o.value === want || o.textContent.trim().toLowerCase() === want || (want === 'free' && o.value === '')); if (!o) return 'no player ' + want + '; have: ' + [...sel.options].map((o) => o.textContent.trim()).join(', '); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, o.value); sel.dispatchEvent(new Event('change', { bubbles: true })); return 'following ' + o.textContent.trim() })()`)
    if (r === 'no viewpoint menu') {
      // No menu: the page's own follow, the player found in
      // the ledger by gamertag or xuid.
      if (!(await evaluate('typeof window.__it3dPlayer?.follow === "function"'))) fail(2, 'no viewpoint menu and no follow hook')
      const want = who.toLowerCase()
      if (want === 'free') { await evaluate('window.__it3dPlayer.follow(null)'); done('free camera') }
      const matchId = await evaluate('window.__it3dState?.matchId ?? null')
      const lr = matchId ? await fetch(`${server}/api/matches/${matchId}/ledger`) : null
      const actors = new Map()
      for (const e of lr?.ok ? (await lr.json()).events ?? [] : []) if (e.actor?.xuid) actors.set(e.actor.xuid, e.actor.gamertag ?? e.actor.xuid)
      const hit = [...actors].find(([x, g]) => x === who || String(g).toLowerCase() === want)
      if (!hit) fail(2, `no player ${want}; have: ${[...actors.values()].join(', ')}`)
      await evaluate(`window.__it3dPlayer.follow(${JSON.stringify(hit[0])})`)
      done(`following ${hit[1]}`)
    }
    if (r.startsWith('no ')) fail(2, r)
    done(r)
  }
  case 'look': {
    // Point the free camera at a subject and prove it is in the frame (`cameraLook3d.runLook`):
    // seeks there paused, chooses a clear pose, draws, judges the screen. Exit 0 on ok, 7 on a
    // failed verdict (reasons printed). `--out` shoots the 3D view's own rect (no page resize).
    let subject
    try { subject = parseLookSubject(rest.join(' ')) } catch (e) { fail(1, `look <subject> [--at <s>] [--from side|above|behind|front|x,y,z] [--dist <u>] [--out <file.jpg>]: ${e.message}`) }
    await needPlayer()
    if (!(await evaluate('typeof window.__it3dPlayer?.look === "function"'))) fail(6, 'this build has no __it3dPlayer.look; package a current build')
    if (subject.ledgerId) {
      const matchId = await evaluate('window.__it3dState?.matchId ?? null')
      if (!matchId) fail(2, 'no match open')
      const body = await (await fetch(`${server}/api/matches/${matchId}/ledger`, { signal: AbortSignal.timeout(10000) })).json()
      const e = (body.events ?? []).find((x) => x.id === subject.ledgerId)
      if (!e) fail(2, `no ledger event ${subject.ledgerId} in ${matchId} (list them: theater.mjs events ${matchId} kind=...)`)
      subject = { event: e }
    }
    const opts = {}
    if (atOpt !== null) opts.at = Number(atOpt)
    if (distOpt !== null) opts.dist = Number(distOpt)
    if (from !== null) opts.from = /,/.test(from) ? from.split(',').map(Number) : from
    if (opts.from && !Array.isArray(opts.from) && !['side', 'above', 'behind', 'front'].includes(opts.from)) fail(1, '--from side|above|behind|front|x,y,z')
    const v = await evaluate(`window.__it3dPlayer.look(${JSON.stringify(subject)}, ${JSON.stringify(opts)})`)
    if (!v || v.error) fail(2, v?.error ?? 'look answered nothing')
    for (const line of verdictLines(v)) console.log(line)
    if (outOpt) {
      const rect = await evaluate(`(() => { const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]; if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height } })()`)
      if (!rect || !rect.width || !rect.height) fail(2, 'no 3D canvas on the page to shoot')
      const m = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90, clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } })
      if (!m.result?.data) fail(3, 'no screenshot (page busy?)')
      fs.mkdirSync(path.dirname(path.resolve(outOpt)), { recursive: true })
      fs.writeFileSync(outOpt, Buffer.from(m.result.data, 'base64'))
      console.log(`shot: ${path.resolve(outOpt)}`)
    }
    if (!v.ok) fail(7, `look failed: ${v.reasons.join('; ')}`)
    done()
  }
  case 'goto': {
    // `--look` takes 3 numbers right after it: pull them out before the positional x y z are read.
    const li = rest.indexOf('--look')
    let look = null
    if (li >= 0) {
      look = rest.slice(li + 1, li + 4).map(Number)
      rest.splice(li, 4)
    }
    const pos = rest.slice(0, 3).map(Number)
    if (pos.length !== 3 || pos.some(Number.isNaN)) fail(1, 'goto <x> <y> <z> [--look <x> <y> <z>] [--dist <units>] (Halo coordinates)')
    if (look && (look.length !== 3 || look.some(Number.isNaN))) fail(1, 'goto <x> <y> <z> --look <x> <y> <z> needs 3 numbers after --look')
    await needPlayer()
    const opts = { ...(look ? { look } : {}), ...(distOpt !== null ? { dist: Number(distOpt) } : {}) }
    const r = await evaluate(`window.__it3dPlayer.goto(${JSON.stringify(pos)}, ${JSON.stringify(opts)})`)
    if (r?.error) fail(2, r.error)
    const fmt = (v) => v.map((n) => Number(n).toFixed(2)).join(', ')
    done(`camera at [${fmt(r.position)}] looking at [${fmt(r.target)}] (Halo coordinates)`)
  }
  case 'view': {
    const name = { '1st': '1st', '3rd': '3rd', free: 'Free', orbit: 'Orbit', '3d': '3D', '2d': '2D' }[rest[0]?.toLowerCase()]
    if (!name) fail(1, 'view <1st|3rd|free|orbit|3d|2d>')
    if (!(await clickButton(name, `${name} person`))) fail(2, `no "${name}" button on the page (is a match open?)`)
    done(`view ${name}`)
  }
  case 'warmpass': {
    // The open match's dry run: on Direct3D (ANGLE), the first draw of anything in a fresh app
    // process (a 3D effect, a HUD element's paint) loads its program for 1 to 6 s on the GPU's
    // main thread, cache or not, and the whole page freezes (docs/TODO.md, nit57 2026-12-02). This
    // seeks to one moment of each distinct kind of event (kind, type, weapon) in the ledger,
    // following its player, and draws there, so each first load happens now, not while watched.
    // The page stays paused afterwards. Steps over 400 ms are printed: those were first loads.
    await needPlayer()
    const matchId = await evaluate('window.__it3dState?.matchId ?? null')
    if (!matchId) fail(2, 'no match open')
    const offsets = (flag('offsets', '0.05,0.5') || '0.05').split(',').map(Number)
    const r = await fetch(`${server}/api/matches/${matchId}/ledger`)
    if (!r.ok) fail(3, `ledger ${r.status}`)
    const events = (await r.json()).events ?? []
    const picked = new Map()
    for (const e of events) {
      const key = `${e.kind}|${e.type ?? ''}|${e.weapon ?? ''}`
      if (!picked.has(key)) picked.set(key, e)
    }
    // --limit N: only the first N moments (a quick check of the pass itself, not a warm-up).
    const list = [...picked.values()].sort((a, b) => a.ms - b.ms).slice(0, Number(flag('limit', '0')) || undefined)
    console.log(`warmpass ${matchId}: ${events.length} events, ${list.length} distinct moments`)
    await evaluate('window.__it3dPlayer.play(false)')
    // First person draws the most: the followed player's own rig plus everyone in sight. The pass
    // runs there and leaves the view there (INFERRED: third person adds only the followed body,
    // drawn with the same programs as the others').
    if (!(await clickButton('1st', '1st person'))) console.log('  WARNING: no 1st-person button: the first-person rig is not warmed')
    const drawn ='new Promise((r) => { window.__it3dWake?.(); requestAnimationFrame(() => requestAnimationFrame(() => r(true))) })'
    // While the broadcast output window holds the picture, the draw runs on ITS frames
    // (frameClock), not this window's: a step waits for two of them, or a seek could move on
    // before the picture drew the moment.
    const out = await outputPage()
    if (out) console.log('  output window open: steps wait for its frames')
    const frames = async () => {
      if (!out) return send('Runtime.evaluate', { expression: drawn, awaitPromise: true }, 90000)
      await send('Runtime.evaluate', { expression: 'window.__it3dWake?.()' }, 3000)
      return out.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))', 90000)
    }
    const t0 = Date.now()
    let slow = 0
    let followed = null
    let unfollowed = 0
    for (const e of list) {
      const who = e.actor?.gamertag
      const xuid = e.actor?.xuid ?? null
      if ((who || xuid) && (xuid ?? who) !== followed) {
        // The page's own follow first, the
        // transport's menu otherwise.
        const f = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const p = window.__it3dPlayer; const xuid = ${JSON.stringify(xuid)}; if (p?.follow && xuid) { p.follow(xuid); return true } const sel = document.querySelector('select[aria-label=Viewpoint]'); if (!sel) return false; const want = ${JSON.stringify((who ?? '').toLowerCase())}; const o = [...sel.options].find((o) => o.value === want || o.value === xuid || o.textContent.trim().toLowerCase() === want); if (!o) return false; if (sel.value !== o.value) { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, o.value); sel.dispatchEvent(new Event('change', { bubbles: true })) } return true })()` }, 5000)
        if (f.result?.result?.value === true) followed = xuid ?? who
        else unfollowed++
      }
      for (const off of offsets) {
        const at = Math.max(0, e.ms / 1000 + off)
        const t = Date.now()
        await send('Runtime.evaluate', { expression: `window.__it3dPlayer.seek(${at})` }, 90000)
        const m = await frames()
        const ms = Date.now() - t
        if (m.timeout) console.log(`  ${at.toFixed(2)} s ${e.kind}/${e.type ?? ''} ${e.weapon ?? ''}: no frame in 90 s`)
        else if (ms > 400) {
          slow++
          console.log(`  ${String(ms).padStart(6)} ms  at ${at.toFixed(2)} s  ${e.kind}/${e.type ?? ''} ${e.weapon ?? ''} ${who ?? ''}`)
        }
      }
    }
    if (unfollowed) console.log(`  WARNING: ${unfollowed} moments could not follow their player (no follow hook, no Viewpoint menu): their first-person draws are not warmed`)
    // Hover looks paint only under the pointer: a :hover rule with a filter or a shadow is a new
    // paint on the first hover, as cold as any other (the broadcast operator's kill marks). One
    // element per such rule is hovered by DevTools' forced state and drawn twice.
    const marked = await evaluate(`(() => {
      const heavy = (s) => ['filter', 'box-shadow', 'backdrop-filter', 'mix-blend-mode', 'text-shadow'].some((k) => s.getPropertyValue(k))
      const rules = []
      const walk = (list) => { for (const r of list) { if (r.cssRules && !r.selectorText) walk(r.cssRules); else if (r.selectorText?.includes(':hover') && heavy(r.style)) rules.push(r.selectorText) } }
      for (const sheet of document.styleSheets) { try { walk(sheet.cssRules) } catch { /* another origin */ } }
      let n = 0
      for (const text of rules) for (const sel of text.split(',')) {
        let el = null
        try { el = [...document.querySelectorAll(sel.replace(/:hover/g, '').trim() || '*')].find((x) => { const b = x.getBoundingClientRect(); return b.width > 0 && b.height > 0 }) } catch { /* a selector this engine refuses */ }
        if (el && !el.hasAttribute('data-it3d-warmhover')) { el.setAttribute('data-it3d-warmhover', ''); n++ }
      }
      return n
    })()`)
    if (marked) {
      await send('DOM.enable')
      await send('CSS.enable')
      const doc = await send('DOM.getDocument', { depth: 0 })
      const q = await send('DOM.querySelectorAll', { nodeId: doc.result?.root?.nodeId, selector: '[data-it3d-warmhover]' })
      const nodes = q.result?.nodeIds ?? []
      const th = Date.now()
      for (const nodeId of nodes) {
        await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
        await send('Runtime.evaluate', { expression: drawn, awaitPromise: true }, 30000)
        await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] })
        await send('Runtime.evaluate', { expression: drawn, awaitPromise: true }, 30000)
      }
      await evaluate(`document.querySelectorAll('[data-it3d-warmhover]').forEach((el) => el.removeAttribute('data-it3d-warmhover'))`)
      console.log(`  hover looks: ${nodes.length} elements hovered and drawn in ${Date.now() - th} ms`)
    }
    // --play <speed>: then play the film through at that speed (from --from, default 0, to --to,
    // default the end), following --player when given. A seek draws one still per moment; things
    // first drawn between ledger moments (a part of the map coming into view, a HUD piece) still
    // paid their load while watched (Live Fire deb8c6b1, 4 to 9 s at 0:37, 1:03, 1:51, 2:16, in
    // three processes, 2026-12-02). Every poll gap over 500 ms is printed with its film time.
    const playSpeed = Number(flag('play', '0'))
    if (playSpeed > 0) {
      const player = flag('player', null)
      if (player) {
        const want = player.toLowerCase()
        const hit = events.map((e) => e.actor).find((a) => a && (a.xuid === player || String(a.gamertag).toLowerCase() === want))
        if (hit) await evaluate(`window.__it3dPlayer.follow(${JSON.stringify(hit.xuid)})`)
        else console.log(`  WARNING: no player ${player} in the ledger; playing on the current view`)
      }
      const start = Number(from ?? 0)
      const end = Number(flag('to', '0')) || null
      const prior = await evaluate('window.__it3dPlayer.now()?.speed ?? 1')
      await evaluate(`window.__it3dPlayer.seek(${start})`)
      await frames()
      await evaluate(`window.__it3dPlayer.speed(${playSpeed})`)
      await evaluate('window.__it3dPlayer.play(true)')
      const tp = Date.now()
      let last = Date.now()
      let stalls = 0
      let previous = start
      for (;;) {
        await new Promise((r) => setTimeout(r, 200))
        const n = await evaluate('window.__it3dPlayer.now()')
        const gap = Date.now() - last
        last = Date.now()
        if (gap > 500) { stalls++; console.log(`  ${String(gap).padStart(6)} ms  stall near ${previous.toFixed(1)}-${(n?.seconds ?? 0).toFixed(1)} s`) }
        previous = n?.seconds ?? previous
        if (!n?.playing || (end && n.seconds >= end)) break
        if (Date.now() - tp > 20 * 60 * 1000) { console.log('  play-through stopped at 20 min'); break }
      }
      await evaluate('window.__it3dPlayer.play(false)')
      await evaluate(`window.__it3dPlayer.speed(${Number(prior) || 1})`)
      await evaluate(`window.__it3dPlayer.seek(${start})`)
      console.log(`  play-through ${start}-${previous.toFixed(0)} s at ${playSpeed}x in ${((Date.now() - tp) / 1000).toFixed(0)} s, ${stalls} stalls; paused back at ${start} s`)
    }
    done(`warmpass done in ${((Date.now() - t0) / 1000).toFixed(0)} s; ${slow} slow steps (first loads, now paid)`)
  }
  case 'seek': {
    await needPlayer()
    await evaluate(`window.__it3dPlayer.seek(${Number(rest[0])})`)
    done(await nowLine())
  }
  case 'play':
  case 'pause': {
    await needPlayer()
    await evaluate(`window.__it3dPlayer.play(${cmd === 'play'})`)
    console.log(await nowLine())
    await lateNote()
    done()
  }
  case 'speed': {
    await needPlayer()
    await evaluate(`window.__it3dPlayer.speed(${Number(rest[0])})`)
    done(await nowLine())
  }
  case 'shot': {
    // `shot <file> [<w>x<h>]`: with a size, the page is laid out at that CSS viewport for this
    // picture only (a device-metrics override on this session, cleared before it ends), so a
    // narrow-window check never resizes Jordan's window.
    const size = /^(\d+)x(\d+)$/.exec(rest[1] ?? '')
    if (size) {
      await send('Emulation.setDeviceMetricsOverride', { width: Number(size[1]), height: Number(size[2]), deviceScaleFactor: 0, mobile: false })
      // The 3D view re-lays out its buffers and HUD only after the size settles
      // (settledResize3d RESIZE_SETTLE_MS, 150 ms): wait past it, or the HUD is the old layout's.
      await new Promise((r) => setTimeout(r, 750))
    }
    try {
      // A resting paused view (Replay3DView's IdleDraw) draws again before the picture is taken.
      await send('Runtime.evaluate', { expression: 'window.__it3dWake?.(); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true }, 3000)
      const m = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 })
      if (!m.result?.data) fail(3, 'no screenshot (page busy?)')
      fs.writeFileSync(rest[0], Buffer.from(m.result.data, 'base64'))
    } finally {
      if (size) await send('Emulation.clearDeviceMetricsOverride', {})
    }
    done(`shot ${rest[0]}${size ? ` at ${size[1]}x${size[2]}` : ''}`)
  }
  case 'record': {
    const [dir, secs = '4'] = rest
    if (!dir) fail(1, 'record <dir> <seconds> [--from <docSeconds>] [--speed <x>] [--mp4 <out.mp4>]')
    await needPlayer()
    fs.mkdirSync(dir, { recursive: true })
    for (const f of fs.readdirSync(dir)) if (/^c-\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(dir, f))
    await evaluate('window.__it3dPlayer.play(false)')
    // The match view keeps its speed until the match is closed: a recording's speed is put back
    // when it ends, or Jordan, sharing the app, goes on watching at the recording's speed.
    const priorSpeed = await evaluate('window.__it3dPlayer.now()?.speed ?? 1')
    if (speedOpt) await evaluate(`window.__it3dPlayer.speed(${Number(speedOpt)})`)
    if (from !== null) await evaluate(`window.__it3dPlayer.seek(${Number(from)})`)
    const start = await nowLine()
    let n = 0
    const t0 = Date.now()
    // Each frame's capture instant (epoch ms), and the player's clock sampled against the page's
    // own wall clock every ~100 ms: a frame's game time is interpolated between the samples.
    const wall = []
    const clock = []
    const sample = async () => {
      const v = await evaluate('(() => { const n = window.__it3dPlayer.now(); return [Date.now(), n.seconds] })()')
      if (Array.isArray(v)) clock.push(v)
    }
    listeners.set('Page.screencastFrame', (p) => {
      fs.writeFileSync(path.join(dir, `c-${String(n).padStart(4, '0')}.jpg`), Buffer.from(p.data, 'base64'))
      wall.push(p.metadata?.timestamp ? p.metadata.timestamp * 1000 : Date.now())
      n++
      ws.send(JSON.stringify({ id: ++nextId, method: 'Page.screencastFrameAck', params: { sessionId: p.sessionId } }))
    })
    await send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 })
    await sample()
    await evaluate('window.__it3dPlayer.play(true)')
    const until = Date.now() + Number(secs) * 1000
    while (Date.now() < until) {
      await sample()
      await new Promise((r) => setTimeout(r, 100))
    }
    await evaluate('window.__it3dPlayer.play(false)')
    await sample()
    await send('Page.stopScreencast')
    if (speedOpt) await evaluate(`window.__it3dPlayer.speed(${Number(priorSpeed) || 1})`)
    const ms = Date.now() - t0
    const timeAt = (w) => {
      if (!clock.length) return NaN
      if (w <= clock[0][0]) return clock[0][1]
      for (let i = 1; i < clock.length; i++) {
        const [w1, s1] = clock[i]
        if (w <= w1) {
          const [w0, s0] = clock[i - 1]
          return w1 > w0 ? s0 + ((s1 - s0) * (w - w0)) / (w1 - w0) : s1
        }
      }
      return clock[clock.length - 1][1]
    }
    const times = wall.slice(0, n).map(timeAt)
    fs.writeFileSync(path.join(dir, 'frames.txt'), ['# frame  game seconds (doc time, as the ledger and the timeline)', ...times.map((t, i) => `c-${String(i).padStart(4, '0')}.jpg  ${t.toFixed(3)}`)].join('\n'))
    fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify(times))
    const fps = n / (ms / 1000)
    console.log(`recorded ${n} frames in ${ms} ms (${fps.toFixed(1)} fps), from ${start.replace(/^at /, '')} to ${(await nowLine()).replace(/^at /, '')}`)
    if (fps < 10) console.log('WARN under 10 fps: too few frames to judge motion')
    if (mp4) {
      const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', fps.toFixed(2), '-i', path.join(dir, 'c-%04d.jpg'), '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', mp4], { windowsHide: true, stdio: 'inherit' })
      console.log(r.status === 0 ? `mp4 ${mp4}` : `FAIL ffmpeg exit ${r.status}`)
    }
    done()
  }
  case 'intro': {
    // The map intro flythrough (useMapIntro), replayed from its first camera and recorded to its
    // end; each frame is timed in intro seconds (the intro freezes the film, so game time is flat).
    const [dir] = rest
    if (!dir) fail(1, 'intro <dir> [--mp4 <out.mp4>]')
    await needPlayer()
    if (!(await evaluate('typeof window.__it3dIntro?.replay === "function"'))) fail(6, 'this build has no window.__it3dIntro.replay (older than the map intro replay); package a current build')
    fs.mkdirSync(dir, { recursive: true })
    for (const f of fs.readdirSync(dir)) if (/^c-\d+\.jpg$/.test(f)) fs.unlinkSync(path.join(dir, f))
    let n = 0
    const wall = []
    const clock = []
    const sample = async () => {
      const v = await evaluate('[Date.now(), window.__it3dIntro?.time() ?? null]')
      if (Array.isArray(v) && v[1] !== null) clock.push([v[0], v[1] / 1000])
      return Array.isArray(v) ? v[1] : null
    }
    listeners.set('Page.screencastFrame', (p) => {
      fs.writeFileSync(path.join(dir, `c-${String(n).padStart(4, '0')}.jpg`), Buffer.from(p.data, 'base64'))
      wall.push(p.metadata?.timestamp ? p.metadata.timestamp * 1000 : Date.now())
      n++
      ws.send(JSON.stringify({ id: ++nextId, method: 'Page.screencastFrameAck', params: { sessionId: p.sessionId } }))
    })
    await send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 })
    const t0 = Date.now()
    if (!(await evaluate('window.__it3dIntro.replay()'))) {
      await send('Page.stopScreencast')
      fail(2, 'this map has no intro cameras (GET /api/matches/<id>/intro-cameras is empty)')
    }
    // Poll its clock until it ends (the page's 40 s ceiling bounds it; 60 s is the tool's own stop).
    while (Date.now() - t0 < 60000) {
      if ((await sample()) === null && clock.length) break
      await new Promise((r) => setTimeout(r, 100))
    }
    await send('Page.stopScreencast')
    const ms = Date.now() - t0
    const timeAt = (w) => {
      if (!clock.length) return NaN
      if (w <= clock[0][0]) return clock[0][1]
      for (let i = 1; i < clock.length; i++) {
        const [w1, s1] = clock[i]
        if (w <= w1) {
          const [w0, s0] = clock[i - 1]
          return w1 > w0 ? s0 + ((s1 - s0) * (w - w0)) / (w1 - w0) : s1
        }
      }
      return clock[clock.length - 1][1]
    }
    const times = wall.slice(0, n).map(timeAt)
    fs.writeFileSync(path.join(dir, 'frames.txt'), ['# frame  intro seconds', ...times.map((t, i) => `c-${String(i).padStart(4, '0')}.jpg  ${t.toFixed(3)}`)].join('\n'))
    fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify(times))
    const fps = n / (ms / 1000)
    console.log(`recorded the intro: ${n} frames in ${ms} ms (${fps.toFixed(1)} fps), intro clock ${clock.length ? clock[clock.length - 1][1].toFixed(2) : '?'} s at the last sample`)
    if (fps < 10) console.log('WARN under 10 fps: too few frames to judge motion')
    sheet(dir, `${dir.replace(/[\\/]+$/, '')}-sheet.jpg`)
    if (mp4) {
      const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', fps.toFixed(2), '-i', path.join(dir, 'c-%04d.jpg'), '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', mp4], { windowsHide: true, stdio: 'inherit' })
      console.log(r.status === 0 ? `mp4 ${mp4}` : `FAIL ffmpeg exit ${r.status}`)
    }
    done()
  }
  case 'defaults': {
    // Every measurement on the app's own defaults (docs/FRAME-RATE.md; Jordan, 2026-12-19, after
    // rounds measured at native resolution and then with his Halo files' UI Bloom off). The page
    // side is `replayPreferences` (window.__it3dPrefs, the session flag, the backup it restores).
    const sub = rest[0] && !rest[0].startsWith('--') ? rest[0] : 'check'
    const ri = rest.indexOf('--resolution')
    const resolution = ri >= 0 ? rest[ri + 1] : '1080p'
    if (!['native', '1440p', '1080p'].includes(resolution)) fail(1, 'defaults [on|off] [--resolution <native|1440p|1080p>] [--fov <deg>]')
    // The measurement field of view: 104, the most common player setting (Jordan, 2026-12-19); the
    // app's own default is 108 (the owner's setting, `fovLogic.GAME_FOV_DEFAULT`).
    const fi = rest.indexOf('--fov')
    const fov = fi >= 0 ? Number(rest[fi + 1]) : 104
    if (!Number.isInteger(fov) || fov < 65 || fov > 120) fail(1, '--fov takes a whole number of degrees')
    const SET = new Set(['replay-3d-resolution', 'replay-3d-fov'])
    if (!(await evaluate("typeof window.__it3dPrefs?.stored === 'function'"))) fail(6, 'this build predates the defaults check (window.__it3dPrefs.stored); package a current build')
    const FLAG = 'it3d.appDefaults', BACKUP = 'it3d.prefsBackup'
    const reloadAndReopen = async (matchId) => {
      await send('Page.enable')
      const loaded = new Promise((r) => listeners.set('Page.loadEventFired', r))
      await send('Page.reload', { ignoreCache: false })
      await Promise.race([loaded, new Promise((r) => setTimeout(r, 30000))])
      if (!matchId) return 0
      const r = spawnSync(process.execPath, [path.join(here, 'open-match.mjs'), matchId, '--port', String(port)], { windowsHide: true, stdio: 'inherit' })
      return r.status ?? 1
    }
    if (sub === 'check') {
      const s = await evaluate('({ only: window.__it3dPrefs.appDefaultsOnly, halo: window.__it3dPrefs.halo(), stored: window.__it3dPrefs.stored() })')
      const others = Object.entries(s.stored).filter(([k]) => !SET.has(k))
      const halo = Object.keys(s.halo)
      const line = `resolution ${s.stored['replay-3d-resolution'] ?? 'native (default)'}, fov ${s.stored['replay-3d-fov'] ?? '108 (default)'}; Halo files ${s.only ? 'skipped' : `applied (${halo.join(', ') || 'none mapped'})`}; other stored settings ${others.map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`
      if (!s.only || others.length || halo.length) {
        console.log(`NOT ON DEFAULTS: ${line}`)
        fail(7, 'run: node tools/theater.mjs defaults on --resolution 1080p')
      }
      done(`DEFAULTS ok: ${line}`)
    }
    if (sub === 'on') {
      const matchId = await evaluate('window.__it3dState?.matchId ?? null')
      // The backup is the player's own settings: never overwritten by a second `on`.
      const saved = await evaluate(`(() => {
        if (localStorage.getItem('${BACKUP}') === null) localStorage.setItem('${BACKUP}', JSON.stringify(window.__it3dPrefs.stored()))
        const b = localStorage.getItem('${BACKUP}')
        for (const k of Object.keys(window.__it3dPrefs.stored())) localStorage.removeItem(k)
        localStorage.setItem('replay-3d-resolution', '${resolution}')
        localStorage.setItem('replay-3d-fov', '${fov}')
        sessionStorage.setItem('${FLAG}', '1')
        return b
      })()`)
      const file = path.join(os.tmpdir(), 'hindsight-prefs-backup.json')
      fs.writeFileSync(file, saved)
      console.log(`DEFAULTS on: ${Object.keys(JSON.parse(saved)).length} stored settings backed up (page and ${file}), resolution ${resolution}, fov ${fov}, Halo files skipped; reloading`)
      const status = await reloadAndReopen(matchId)
      const s = await evaluate('({ only: window.__it3dPrefs?.appDefaultsOnly, halo: window.__it3dPrefs?.halo() ?? {}, stored: window.__it3dPrefs?.stored() ?? {} })')
      const bad = !s.only || Object.keys(s.halo).length || Object.keys(s.stored).some((k) => !SET.has(k))
      if (bad) fail(7, `defaults did not hold after the reload: ${JSON.stringify(s)}`)
      ws?.close()
      process.exit(status)
    }
    if (sub === 'off') {
      const matchId = await evaluate('window.__it3dState?.matchId ?? null')
      const n = await evaluate(`(() => {
        sessionStorage.removeItem('${FLAG}')
        const b = localStorage.getItem('${BACKUP}')
        if (b === null) return null
        for (const k of Object.keys(window.__it3dPrefs.stored())) localStorage.removeItem(k)
        const saved = JSON.parse(b)
        for (const [k, v] of Object.entries(saved)) localStorage.setItem(k, v)
        localStorage.removeItem('${BACKUP}')
        return Object.keys(saved).length
      })()`)
      console.log(n === null ? 'DEFAULTS off: no backup on the page (nothing was cleared); reloading' : `DEFAULTS off: ${n} stored settings restored; reloading`)
      const status = await reloadAndReopen(matchId)
      ws?.close()
      process.exit(status)
    }
    fail(1, 'defaults [on|off] [--resolution <native|1440p|1080p>]')
  }
  case 'links': {
    if (briefOpt) {
      await lateNote()
      done()
    }
    const v = await evaluate(LINKS_EXPR)
    if (!v) fail(6, 'this build has no window.__it3dLateLinks (older than the late-link watch); package a current build')
    printLinks(v, allOpt)
    done()
  }
  case 'effects': {
    // The `act` step's CPU by layer and effect (`effectCost3d`), measured while the perf meter is
    // shown or window.__it3dPerfOn is set: rows are mean ms a frame over the last 240 frames.
    const reset = rest.includes('--reset')
    const n = Number(rest.find((a) => /^\d+$/.test(a)) ?? 40)
    const has = await evaluate('typeof window.__it3dEffectCosts === "function"')
    if (!has) fail(6, 'this build has no window.__it3dEffectCosts (older than the effect cost rows); package a current build')
    if (reset) {
      await evaluate('window.__it3dPerfOn = true, window.__it3dEffectCostsReset(), true')
      console.log('effect costs reset; measuring on (window.__it3dPerfOn). Let it play a few seconds, then run `effects` again.')
      done()
    }
    const on = await evaluate('window.__it3dPerfOn === true')
    const rows = await evaluate(`window.__it3dEffectCosts(${n})`)
    if (!on) console.log('note: window.__it3dPerfOn is off; rows hold only frames measured while the perf meter was shown (`effects --reset` turns it on)')
    const f = (x, d = 2) => (x === null || x === undefined ? '-' : Number(x).toFixed(d))
    console.log(`${'ms'.padStart(7)} ${'smooth'.padStart(7)} ${'plays'.padStart(7)} ${'parts'.padStart(7)} ${'vis'.padStart(6)} ${'dist'.padStart(7)} ${'frames'.padStart(6)}  layer / effect (label)`)
    for (const r of rows) {
      console.log(`${f(r.ms, 3).padStart(7)} ${f(r.smoothMs, 3).padStart(7)} ${f(r.plays, 1).padStart(7)} ${f(r.particles, 0).padStart(7)} ${f(r.visible, 1).padStart(6)} ${f(r.distance, 1).padStart(7)} ${String(r.frames).padStart(6)}  ${r.layer} / ${r.effect}${r.label ? ` (${r.label})` : ''}`)
    }
    if (!rows.length) console.log('(no rows yet: show the perf meter or run `effects --reset`, play, then ask again)')
    console.log("rows nest: a layer row (effect '*') holds its effects' rows; gen:<pool> rows sit inside the effect that played them")
    done()
  }
  case 'draws': {
    // The one-frame draw census (drawCensus3d's flag form): what the frame's draws ARE, per pass and
    // group. Clear any earlier result, set the flag and wake: a resting paused view draws one frame on
    // the wake and that frame is the census (`evaluate`'s own wake lands before the flag is set, harmlessly;
    // the expression's wake is the one the census rides). Poll the result without waking (the polls are
    // reads; waking each would keep the view drawing). Read-only: the frame draws what it would anyway.
    // `--why`: the census also records why the materials sharing a program are distinct
    // (`window.__it3dDrawCensusWhy`, the census frame only) and whyLines prints that instead of the
    // group rows.
    const why = rest.includes('--why')
    const topArg = rest.find((a) => !a.startsWith('--'))
    const topN = Math.max(1, Number(topArg ?? (why ? 12 : 15)))
    await evaluate(`window.__it3dDrawCensusResult = null, window.__it3dDrawCensus = true, window.__it3dDrawCensusWhy = ${why}, window.__it3dWake?.(), true`)
    const peek = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true }, 4000)).result?.result?.value
    let result = null
    for (let i = 0; i < 20; i++) { // up to 5 s at 250 ms
      await new Promise((r) => setTimeout(r, 250))
      result = await peek('window.__it3dDrawCensusResult ?? null')
      if (result) break
    }
    if (!result) fail(3, 'the draw census produced no result in 5 s (is a 3D view open and rendering? run `theater.mjs state`)')
    for (const line of why ? whyLines(result, topN) : censusLines(result, topN)) console.log(line)
    done()
  }
  case 'lab': {
    // The WebGPU measurement lab (web/src/lab/webgpuLab.ts): the match's map drawn with one simple
    // material per texture on a fixed orbit, by WebGLRenderer and/or WebGPURenderer, each in a fresh
    // lab route; prints each renderer's window.__it3dLab, then puts the page back where it was.
    const [matchId] = rest
    if (!matchId) fail(1, 'lab <matchId> [--renderer webgl|webgpu|both] [--seconds 10] [--textures on|off]')
    const which = rendererOpt === 'both' ? ['webgl', 'webgpu'] : [rendererOpt]
    if (which.some((r) => r !== 'webgl' && r !== 'webgpu')) fail(1, `--renderer must be webgl, webgpu or both, not ${rendererOpt}`)
    const seconds = process.argv.includes('--seconds') ? Math.max(1, Number(secondsOpt)) : 10
    const peek = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }, 4000)).result?.result?.value
    const before = await evaluate('location.hash')
    const results = {}
    for (const r of which) {
      await evaluate(`window.__it3dLab = undefined, location.hash = '#/lab/webgpu?match=${encodeURIComponent(matchId)}&renderer=${r}&seconds=${seconds}&textures=${texturesOpt === 'on' ? 'on' : 'off'}', true`)
      console.log(`lab ${r}: ${matchId}, ${seconds} s orbit`)
      // The map load is the long part (download, decode, ray index): 10 minutes, then give up.
      let last = ''
      let lab = null
      for (let i = 0; ; i++) {
        if (i > 600 + seconds && lab) console.log(JSON.stringify(lab, null, 1))
        if (i > 600 + seconds) fail(4, `lab ${r}: no result in ${600 + seconds} s (last stage: ${last || 'none'})`)
        await new Promise((res) => setTimeout(res, 1000))
        lab = await peek('window.__it3dLab ?? null')
        if (!lab) continue
        const line = `${lab.stage}${lab.frames ? ` ${lab.frames} frames` : ''}`
        if (line !== last) console.log(`  ${i + 1}s ${line}`)
        last = line
        if (lab.done) break
      }
      results[r] = lab
      console.log(JSON.stringify(lab, null, 1))
    }
    await evaluate(`location.hash = ${JSON.stringify(before || '#/')}, true`)
    console.log(`page back at ${before || '#/'}`)
    const failed = Object.values(results).some((x) => x?.error)
    if (failed) fail(2, `lab: ${Object.entries(results).filter(([, x]) => x?.error).map(([k, x]) => `${k}: ${x.error}`).join('; ')}`)
    done()
  }
  case 'readycheck': {
    // On demand (load-time work, a periodic sweep), never a gate on every change: it reopens the
    // match, which takes the match's whole load. The match is left first, so its scene and its
    // programs are torn down and the reopen loads it the way a viewer's open does.
    const [matchId] = rest
    if (!matchId) fail(1, 'readycheck <matchId> [--watch 60]')
    const watch = Math.max(10, Number(watchOpt))
    // A long freeze can hold the page past evaluate's 10 s: these reads just come back empty.
    const peek = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }, 4000)).result?.result?.value
    // The log exists once the session's renderer does (the first match); a just-launched app has none yet.
    const hadLog = await evaluate('!!window.__it3dLateLinks')
    const s0 = await evaluate('window.__it3dState ?? null')
    if (s0?.route === 'match') {
      await evaluate(`location.hash = '#/'`)
      for (let i = 0; (await peek('window.__it3dState?.route')) === 'match'; i++) {
        if (i > 30) fail(3, 'the page stayed on the match 30 s after leaving it')
        await new Promise((r) => setTimeout(r, 1000))
      }
      console.log('left the open match, so it reopens fresh')
    }
    if (hadLog) await evaluate('window.__it3dLateLinks.reset(); window.__it3dFirstDraws?.reset(); true')
    await evaluate('(() => { const l = window.__it3dGenGpu?.linkFailures; if (l) l.length = 0; return true })()')
    const t0 = Date.now()
    // open-match runs beside this loop, so a profile can start at the countdown: the stall a viewer
    // sees between the countdown and the first frames is inside the window it samples.
    const child = spawn(process.execPath, [path.join(here, 'open-match.mjs'), matchId, '--port', String(port)], { windowsHide: true, stdio: 'inherit' })
    const exited = new Promise((r) => child.on('exit', (code) => r({ code })))
    let profiling = false
    let tracing = false
    const traceEvents = []
    const traceDone = new Promise((r) => listeners.set('Tracing.tracingComplete', r))
    if (traceOpt) listeners.set('Tracing.dataCollected', (p) => { for (const e of p.value) traceEvents.push(e) })
    if (profileOpt) {
      await send('Profiler.enable')
      await send('Profiler.setSamplingInterval', { interval: 500 })
    }
    let openCode
    for (;;) {
      const r = await Promise.race([exited, new Promise((res) => setTimeout(() => res(null), 1000))])
      if ((profileOpt && !profiling) || (traceOpt && !tracing)) {
        const m = await peek('window.__it3dState?.match ?? null')
        const stage = m?.stage === 'scene' && traceFromOpt && m.phase === traceFromOpt ? `scene ${m.phase}` : m?.stage ?? null
        if (stage === 'countdown' || stage === 'ready' || (traceFromOpt && stage === `scene ${traceFromOpt}`)) {
          if (profileOpt && !profiling) {
            await send('Profiler.start')
            profiling = true
            console.log(`profiling the main thread from the ${stage}`)
          }
          if (traceOpt && !tracing) {
            // The whole browser's trace (the GPU process included), from the countdown: what a stall
            // with the main thread idle waits on.
            const started = await send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: [...GPU_CATEGORIES, 'devtools.timeline'] } })
            if (started.error) console.log(`no trace: Tracing.start: ${started.error.message}`)
            else { tracing = true; console.log(`tracing the GPU process from the ${stage}`) }
          }
        }
      }
      if (r) {
        openCode = r.code
        break
      }
    }
    if (openCode !== 0) fail(openCode ?? 1, 'the match did not open (see above)')
    const readyS = ((Date.now() - t0) / 1000).toFixed(0)
    if (!(await evaluate('!!window.__it3dLateLinks'))) fail(6, 'this build has no window.__it3dLateLinks (older than the late-link watch); package a current build')
    await needPlayer()
    const priorSpeed = await evaluate('window.__it3dPlayer.now()?.speed ?? 1')
    await evaluate('window.__it3dPlayer.speed(1)')
    // Frame gaps from the page's own rAF: the stalls a viewer sees, whatever their cause.
    await evaluate(`(() => { const s = window.__it3dReadyFrames = { n: 0, max: 0, over100: 0, over500: 0, last: performance.now(), on: true }; const tick = (t) => { if (!s.on) return; const d = t - s.last; s.last = t; s.n++; if (d > s.max) s.max = d; if (d > 100) s.over100++; if (d > 500) s.over500++; requestAnimationFrame(tick) }; requestAnimationFrame(tick); return true })()`)
    await evaluate('window.__it3dPlayer.play(true)')
    console.log(`playing ${watch} s at 1x`)
    for (const until = Date.now() + watch * 1000; Date.now() < until; ) {
      await new Promise((r) => setTimeout(r, 5000))
      const v = await peek(LINKS_EXPR)
      const shown = v ? v.list.filter((l) => l.shown) : null
      console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s  ${shown ? `${shown.length} late links shown so far, ${(v.objects ?? []).filter((o) => o.pool).length} late pools` : 'page busy'}`)
    }
    await evaluate('window.__it3dPlayer.play(false)')
    await evaluate(`window.__it3dPlayer.speed(${Number(priorSpeed) || 1})`)
    const f = await evaluate('(() => { const s = window.__it3dReadyFrames; s.on = false; return { n: s.n, max: Math.round(s.max), over100: s.over100, over500: s.over500 } })()')
    console.log(`ready after ${readyS} s; then ${f.n} frames in ${watch} s, worst ${f.max} ms, ${f.over100} over 100 ms, ${f.over500} over 500 ms`)
    if (profiling) {
      const m = await send('Profiler.stop', {}, 300000)
      const prof = m.result?.profile
      if (prof) {
        fs.writeFileSync(profileOpt, JSON.stringify(prof))
        const dt = new Map()
        for (let i = 0; i < prof.samples.length; i++) dt.set(prof.samples[i], (dt.get(prof.samples[i]) ?? 0) + (prof.timeDeltas[i] ?? 0) / 1000)
        const self = new Map()
        for (const n of prof.nodes) {
          const f = n.callFrame
          const key = `${f.functionName || '(anonymous)'} ${f.url ? `${f.url.split('/').pop()}:${f.lineNumber + 1}` : ''}`.trim()
          self.set(key, (self.get(key) ?? 0) + (dt.get(n.id) ?? 0))
        }
        console.log(`main thread from the ${traceFromOpt ? `scene ${traceFromOpt}` : 'countdown'} (raw: ${profileOpt}), top self time:`)
        for (const [k, ms] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`${ms.toFixed(0).padStart(7)} ms  ${k}`)
      }
    }
    if (tracing) {
      await send('Tracing.end')
      await Promise.race([traceDone, new Promise((r) => setTimeout(r, 60000))])
      console.log(`trace from the ${traceFromOpt ? `scene ${traceFromOpt}` : 'countdown'} (raw: ${traceOpt}, ${traceEvents.length} events; opens in DevTools' Performance panel):`)
      printGpu(traceEvents)
      writeTrace(traceOpt, traceEvents)
    }
    const v = await evaluate(LINKS_EXPR)
    printLinks(v, true)
    const shown = v.list.filter((l) => l.shown)
    if (shown.length) fail(7, `${shown.length} programs linked inside draws while the match was shown (${Math.round(shown.reduce((t, l) => t + l.ms, 0))} ms of freeze)`)
    const latePools = (v.objects ?? []).filter((o) => o.pool)
    if (latePools.length) fail(7, `${latePools.length} effect pools were made while the match was shown instead of at load (prepareEffects)`)
    const genLine = genLinkLine(await evaluate(GEN_LINK_EXPR))
    if (genLine) fail(7, `${genLine}; window.__it3dGenGpuPools() lists each pool's link state`)
    const progLine = programLinkLine(await evaluate(PROGRAM_LINK_EXPR))
    if (progLine) fail(7, progLine)
    done(`OK nothing linked inside a draw after the match showed, no effect pool made late, every GPU generator and every program linked${f.over500 ? ` (but ${f.over500} frames over 500 ms had another cause: profile them)` : ''}`)
  }
  default:
    fail(1, `unknown command "${cmd}" (node tools/theater.mjs help)`)
}
