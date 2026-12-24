// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// rigMoves.mjs — the rig forms of the app moves (rigLib.mjs has the target, the tunnel and the control
// commands):
//   launch --rig <r>                 reads the rig's card, starts the app with the rig's control command,
//                                    then waits for the app's page and its rebuilds (and --match)
//   close --rig <r> [--force]        stops it with the rig's control command (refused while the page
//                                    reports a load, unless --force)
//   install --rig <r> --exe <file>   copies a locally built exe to the rig over ssh beside the installed
//                                    one, compares hashes, stops, swaps (the old exe kept as <exe>~),
//                                    then launches as above
//   install --rig <r> <ref>          the rig entry's build command, then the same stage, stop, swap, launch
//   who --rig <r>                    the control status, the app's build, PID, open match and the slot holder
//   rig [list | status]              the rigs the private file names, and one rig's control status
// The control commands' answers are printed verbatim (control: lines); a refusal is the move's exit code.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { peekPage } from './cdp.mjs'
import { systemOf } from './appInfo.mjs'
import { dataRoot } from './gaps.mjs'
import { isBusy } from '../priorityLib.mjs'
import { buildArgv, controlVerb, listRigs, openTunnel, PORTS_ENV, rigState, stateLine, waitState } from './rigLib.mjs'
import { EMPTY_SLOT, holderOf, holderPhrase, readSlot, slotFile, writeSlot } from './slotLib.mjs'

/** Exit code of a launch refused because the rig's card is not free. */
export const CARD_NOT_FREE = 12

/** The tunnel this command already holds (lent through the environment), else a new one. */
async function tunnelFor(rig) {
  const m = /^(\d+),(\d+)$/.exec(process.env[PORTS_ENV] ?? '')
  if (m) return { dev: Number(m[1]), server: Number(m[2]) }
  const t = await openTunnel(rig)
  if (!t.error) {
    process.env[PORTS_ENV] = `${t.dev},${t.server}`
    console.log(`rig ${rig.name}: tunnel pid ${t.pid}, cdp 127.0.0.1:${t.dev}, server 127.0.0.1:${t.server} (ends with this command)`)
  }
  return t
}

/** This tool as a child command on the tunnel's ports: its exit code (output shown as it comes). */
function toolStep(o, t, args) {
  const r = spawnSync(process.execPath, [o.toolPath, ...args, '--port', String(t.dev), '--server', `http://127.0.0.1:${t.server}`], { windowsHide: true, stdio: 'inherit' })
  return r.status ?? 1
}

/** Waits until the rig app's page answers through the tunnel: true, or false after timeoutMs. */
async function pageAnswers(t, timeoutMs, log = console.log) {
  for (const t0 = Date.now(); Date.now() - t0 < timeoutMs; await new Promise((r) => setTimeout(r, 2000))) {
    const s = await peekPage(t.dev, 'window.__it3dState?.route ?? "loading"', 3000)
    if (s !== undefined) { log(`page answers after ${((Date.now() - t0) / 1000).toFixed(0)} s (route ${s})`); return true }
  }
  return false
}

/** Whether a start may go ahead on the card the status reports: null, or the refusal line (pure). */
export function cardRefusal(rig, s) {
  if (!rig.control.card) return null
  if (!s.card) return `the status answer does not hold the card at ${rig.control.card.path}`
  if (!s.card.ok) return `the rig's card is not free: ${s.card.free ?? 'unknown'} free, ${s.card.need} needed`
  return null
}

export async function rigLaunch(o) {
  const { rig } = o
  const now = rigState(rig)
  if (now.error) { console.log(`FAIL ${now.error}`); return 2 }
  console.log(stateLine(rig, now))
  if (!now.running) {
    const refused = cardRefusal(rig, now)
    if (refused) { console.log(`FAIL ${refused}; nothing was started`); return CARD_NOT_FREE }
    if (!rig.control.card) console.log(`card: not checked (the rig entry has no control.card)`)
    const f = controlVerb('start', rig)
    if (!f.ok) { console.log(`FAIL the rig's control command refused to start the app (exit ${f.code}); nothing was retried or stopped`); return f.code || 2 }
    const w = await waitState(rig, 'running', { timeoutMs: ((rig.control.startTimeoutS ?? 180) + 30) * 1000 })
    if (w.error) { console.log(`FAIL ${w.error}`); return 4 }
  } else console.log(`the app on ${rig.name} already runs: not started again`)
  const t = await tunnelFor(rig)
  if (t.error) { console.log(`FAIL ${t.error}`); return 5 }
  if (!(await pageAnswers(t, 120000))) { console.log(`FAIL the app on ${rig.name} runs but its page did not answer through the tunnel in 120 s`); return 4 }
  const b = toolStep(o, t, ['builds'])
  if (b !== 0) return b
  if (!o.match) { console.log(`LAUNCHED the app on ${rig.name}`); return 0 }
  return toolStep(o, t, ['open', o.match, ...o.quality])
}

export async function rigClose(o) {
  const { rig } = o
  const now = rigState(rig)
  if (now.error) { console.log(`FAIL ${now.error}`); return 2 }
  console.log(stateLine(rig, now))
  if (now.stopped) { console.log(`the app on ${rig.name} is already stopped: nothing to close`); freeSlot(rig); return 0 }
  if (!o.force) {
    const t = await tunnelFor(rig)
    const state = t.error ? undefined : await peekPage(t.dev, 'window.__it3dState ?? null', 3000)
    if (isBusy(state)) {
      console.log(`FAIL ${state === undefined ? 'the rig app did not answer over the tunnel while checking whether it is busy' : `the rig app looks busy (route ${state?.route ?? '-'}${state?.match ? `, match stage ${state.match.stage}` : ''})`}; pass --force to stop it anyway`)
      return 3
    }
  }
  const f = controlVerb('stop', rig)
  if (!f.ok) { console.log(`FAIL the rig's control command refused to stop the app (exit ${f.code})`); return f.code || 2 }
  const w = await waitState(rig, 'stopped', { timeoutMs: 90000 })
  if (w.error) { console.log(`FAIL ${w.error}`); return 3 }
  freeSlot(rig)
  console.log(`CLOSED the app on ${rig.name} with the rig's control command`)
  return 0
}

/** A stopped rig app holds no slot (the local app frees its slot by exiting; a rig slot names no local PID). */
function freeSlot(rig) {
  const file = slotFile(dataRoot({ start: import.meta.dirname }), rig.name)
  try {
    const s = readSlot(file)
    if (!s.lane) return
    writeSlot(file, { ...EMPTY_SLOT, history: [...(s.history ?? []), { at: new Date().toISOString(), lane: s.lane, what: 'give', reason: 'the rig app was stopped' }].slice(-100) })
    console.log(`slot on ${rig.name} freed (lane ${s.lane} held it)`)
  } catch (e) { console.log(`WARN ${e.message}`) }
}

// ---- install: stage the exe on the rig, compare, stop, swap, launch ----
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`

/** Runs a PowerShell script on the rig over ssh (encoded, so no shell quoting): { code, out }. */
export function onRig(rig, script, { run = spawnSync, timeout = 180000 } = {}) {
  // No progress records: a remote Windows PowerShell writes them to stderr as CLIXML.
  const b64 = Buffer.from(`$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; ${script}`, 'utf16le').toString('base64')
  const r = run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', rig.ssh, `powershell -NoProfile -NonInteractive -EncodedCommand ${b64}`], { windowsHide: true, encoding: 'utf8', timeout })
  return { code: r.status ?? 2, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}

/** The SHA-256 of a file on the rig (upper-case hex), or { error }. */
function rigHash(rig, file) {
  const r = onRig(rig, `(Get-FileHash -LiteralPath ${psq(file)} -Algorithm SHA256).Hash`, { timeout: 120000 })
  const h = /\b([0-9A-F]{64})\b/i.exec(r.out)?.[1]
  return r.code === 0 && h ? { hash: h.toUpperCase() } : { error: `hashing ${file} on ${rig.name} exited ${r.code}: ${r.out.split(/\r?\n/).pop() ?? ''}` }
}

/** The swap script (pure): the staged exe replaces the installed one, which is kept as <exe>~. */
export function swapScript(exe) {
  const staged = `${exe}.new`
  const back = `${exe}~`
  // The exe can stay locked a moment after the app stops, so the swap retries for a minute.
  return `for ($i = 0; $i -lt 60; $i++) { try { if (Test-Path -LiteralPath ${psq(exe)}) { [IO.File]::Replace(${psq(staged)}, ${psq(exe)}, ${psq(back)}) } else { Move-Item -LiteralPath ${psq(staged)} -Destination ${psq(exe)} }; Write-Output 'swapped'; exit 0 } catch { $last = $_; Start-Sleep 1 } }; Write-Output ('swap failed: ' + $last); exit 1`
}

export async function rigInstall(o) {
  const { rig } = o
  if (!rig.exe) { console.log(`FAIL rig ${rig.name} has no exe in the rigs file: install needs the app's exe path on the rig`); return 1 }
  const staged = `${rig.exe}.new`
  const t0 = Date.now()
  let want
  let what
  if (o.exe) {
    // --exe: a build made on this PC, copied over ssh beside the installed exe.
    if (!fs.existsSync(o.exe)) { console.log(`FAIL no file at ${o.exe}`); return 1 }
    want = crypto.createHash('sha256').update(fs.readFileSync(o.exe)).digest('hex').toUpperCase()
    what = `${path.basename(o.exe)} ${want.slice(0, 16)}`
    console.log(`copying ${o.exe} (${want.slice(0, 16)}) to ${rig.name}:${staged}`)
    const c = spawnSync('scp', ['-q', '-o', 'BatchMode=yes', o.exe, `${rig.ssh}:${staged.replaceAll('\\', '/')}`], { windowsHide: true, encoding: 'utf8', timeout: 600000 })
    if (c.status !== 0) { console.log(`FAIL the copy to ${rig.name} exited ${c.status}: ${(c.stderr || c.stdout || '').trim()}; nothing was stopped`); return 20 }
  } else {
    if (!o.ref) { console.log('FAIL install --rig <r> --exe <local exe>, or install --rig <r> <ref> with a build command in the rig entry'); return 1 }
    if (!rig.control.build) { console.log(`FAIL rig ${rig.name} has no control.build in the rigs file: use install --rig ${rig.name} --exe <local exe>`); return 1 }
    const result = path.join(os.tmpdir(), `theater-rig-build-${process.pid}.json`)
    const argv = buildArgv(rig, { repo: o.repoRoot, ref: o.ref, result })
    console.log(`build: ${argv.join(' ')}`)
    const b = spawnSync(argv[0], argv.slice(1), { windowsHide: true, stdio: 'inherit' })
    if (b.status !== 0) { console.log(`FAIL the build of ${o.ref} exited ${b.status}`); return b.status ?? 2 }
    let r
    try { r = JSON.parse(fs.readFileSync(result, 'utf8')); fs.unlinkSync(result) } catch (e) { console.log(`FAIL the build wrote no result (${e.message})`); return 2 }
    const built = r.exe ?? (r.out ? `${String(r.out).replace(/[\\/]+$/, '')}\\hindsight.exe` : null)
    if (!built) { console.log('FAIL the build result names neither exe nor out'); return 2 }
    what = `${r.branch ?? o.ref} ${String(r.sha ?? '').slice(0, 10)}`.trim()
    console.log(`built ${what}${r.seconds ? ` in ${r.seconds} s` : ''}: ${built}`)
    const h = rigHash(rig, built)
    if (h.error) { console.log(`FAIL ${h.error}`); return 2 }
    want = h.hash
    const c = onRig(rig, `Copy-Item -LiteralPath ${psq(built)} -Destination ${psq(staged)} -Force; 'staged'`)
    if (c.code !== 0) { console.log(`FAIL staging on ${rig.name} exited ${c.code}: ${c.out}; nothing was stopped`); return 20 }
  }
  const got = rigHash(rig, staged)
  if (got.error) { console.log(`FAIL ${got.error}; nothing was stopped`); return 2 }
  if (got.hash !== want) { console.log(`FAIL the staged exe on ${rig.name} hashes ${got.hash.slice(0, 16)}, not ${want.slice(0, 16)}; nothing was stopped`); return 21 }
  console.log(`staged on ${rig.name}: hash ${got.hash.slice(0, 16)} matches`)
  const now = rigState(rig)
  if (now.error) { console.log(`FAIL ${now.error}`); return 2 }
  if (!now.stopped) {
    const f = controlVerb('stop', rig)
    if (!f.ok) { console.log(`FAIL the rig's control command refused to stop the app (exit ${f.code}); the staged exe waits at ${staged}`); return f.code || 2 }
    const w = await waitState(rig, 'stopped')
    if (w.error) { console.log(`FAIL ${w.error}; nothing was swapped`); return 3 }
  }
  const s = onRig(rig, swapScript(rig.exe), { timeout: 120000 })
  console.log(`swap on ${rig.name}: ${s.out}`)
  if (s.code !== 0) { console.log(`FAIL the swap over ${rig.exe} failed (exit ${s.code}); the app is stopped: launch --rig ${rig.name} starts the old exe`); return 20 }
  const after = rigHash(rig, rig.exe)
  if (after.error || after.hash !== want) { console.log(`FAIL ${after.error ?? `the installed exe hashes ${after.hash.slice(0, 16)}, not ${want.slice(0, 16)}`}; the app is stopped`); return 21 }
  console.log(`installed on ${rig.name}: ${rig.exe} hash ${after.hash.slice(0, 16)} (the previous exe is ${rig.exe}~)`)
  const code = await rigLaunch(o)
  if (code === 0) console.log(`INSTALLED ${what} on ${rig.name} after ${((Date.now() - t0) / 1000).toFixed(0)} s`)
  return code
}

/** `who` for a rig: the control status, then the app as its server and page report it, and the rig's slot holder. */
export async function rigWho(ctx, { json = false } = {}) {
  const { rig } = ctx
  const st = rigState(rig)
  const slotPath = slotFile(dataRoot({ flag: ctx.data, start: path.dirname(ctx.toolPath) }), rig.name)
  let holder = null
  try { holder = holderOf(readSlot(slotPath)) } catch (e) { console.log(`WARN ${e.message}`) }
  const [page, sys] = await Promise.all([peekPage(ctx.port, 'window.__it3dState ?? null'), systemOf(ctx.server)])
  const rec = { rig: rig.name, control: st.error ? { error: st.error } : { state: st.state, running: st.running, card: st.card }, pid: sys.pid, build: sys.build, page: page ?? null, holder }
  if (json) { console.log(JSON.stringify(rec)); return 0 }
  console.log(st.error ? `control: ${st.error}` : stateLine(rig, st))
  if (page === undefined && !sys.pid) console.log(`app: no answer through the tunnel (start it: node tools/theater.mjs launch --rig ${rig.name})`)
  else {
    const b = sys.build
    const m = page ? `${page.route}${page.matchId ? ` ${page.matchId}` : ''}${page.match?.stage && page.match.stage !== 'ready' ? ` (${page.match.stage})` : ''}` : 'page -'
    console.log(`app on ${rig.name}: pid ${sys.pid ?? '-'}  ${b ? `commit ${b.commit || '-'} exe ${b.exe || '-'}${b.from !== 'server' ? ` (${b.from})` : ''}` : 'build -'}  ${m}  via cdp ${ctx.port} server ${ctx.server}`)
  }
  console.log(`slot on ${rig.name}: ${holder ? `held by ${holderPhrase(holder)}` : 'free'} (${slotPath})`)
  return 0
}

export const RIG_MOVE = {
  name: 'rig',
  args: '[list | status]',
  does: 'the rig target: the rigs the private rigs file names (list), or the targeted rig\'s state as its control command reports it (status, with --rig); every app move takes --rig <name> or $env:THEATER_RIG',
  verdict: 'list exits 1 with no rigs file; status exits 2 when the rig\'s status command fails or names no state; refusals of other moves on a rig exit 11 by name',
  detail: [
    '  node tools/theater.mjs rig [list]                   the rigs <data>/theater/rigs.json names (ssh destination, ports, install forms)',
    '  node tools/theater.mjs rig status --rig <name>      the rig app\'s state, the entry\'s show fields and its card, from the rig\'s control command',
    '  Any move with --rig <name> (or $env:THEATER_RIG=<name>) drives the app on that rig: one ssh tunnel per',
    '  command to free local ports, ended with the command; launch and close run the rig\'s control command',
    '  (launch reads the card first), install --exe <file> copies a local build over, install <ref> runs the',
    '  rig entry\'s build command; a move that assumes this PC exits 11 naming why. Shape: tools/theater/rigs.example.json.',
  ],
  drill: { needs: 'none', run: async (ctx) => {
    // Fail closed, touching nothing: a local-only move refuses by name on a rig, before any config is read.
    const p = await ctx.tool(['priority', 'below', '--rig', 'drill-no-such-rig'])
    const u = await ctx.tool(['seek', '1', '--rig', 'drill-no-such-rig'])
    const ok = p.code === 11 && /RIG REFUSED priority/.test(p.out) && u.code === 1 && /no rig named "drill-no-such-rig"|no rigs file/.test(u.out)
    return { ok, detail: ok ? 'priority refused by name (11); an unknown rig stops before any tunnel (1)' : `exits ${p.code} ${u.code}: ${p.last} / ${u.last}` }
  } },
  run: async (ctx, argv) => {
    const sub = argv[0] ?? 'list'
    if (sub === 'list') {
      const l = listRigs(dataRoot({ flag: ctx.data, start: path.dirname(ctx.toolPath) }))
      if (l.error) { console.log(`FAIL ${l.error} (shape: tools/theater/rigs.example.json)`); return 1 }
      for (const [n, r] of Object.entries(l.rigs)) {
        const forms = [r.exe ? 'install --exe' : null, r.exe && r.control?.build ? 'install <ref>' : null, r.control?.card ? 'card checked' : null].filter(Boolean)
        console.log(`${n}: ssh ${r.ssh}, ports cdp ${r.devtoolsPort ?? 9333} server ${r.serverPort ?? 8177}${forms.length ? `, ${forms.join(', ')}` : ''}`)
      }
      console.log(`(${l.file})`)
      return 0
    }
    if (sub === 'status') {
      if (!ctx.rig) { console.log('FAIL rig status needs --rig <name>'); return 1 }
      const st = rigState(ctx.rig)
      if (st.error) { console.log(`FAIL ${st.error}`); return 2 }
      console.log(stateLine(ctx.rig, st))
      return 0
    }
    console.log('FAIL rig [list | status]')
    return 1
  },
}
