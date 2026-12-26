// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// heavyLib.mjs — the heavy-job lock of this PC, and the sweep of an app's leftover processes.
//
// Loads, exports, recordings, checks and test runs started side by side by several sessions can
// take a whole PC down. So a heavy job takes ONE lock first, and gives it back when it ends:
//
//   <LOCALAPPDATA>\infinite-theater-3d\heavy.json   { token, lane, what, pid, start, job, since, until }
//
// - One file for the PC (not per checkout or data root). `pid` and its `start` time name the
//   holder, so a holder that crashed holds nothing, and a reused PID is not mistaken for it.
//   `job` is the wrapped command of `heavy run`: it still holds when only the wrapper was killed.
// - Taking it measures the whole PC and refuses, with the numbers, over LIMITS.
// - A move that opens, reloads, exports or records says so in the registry (`heavy`) and holds it
//   before it touches anything (heavyGate); anything else heavy is wrapped by hand:
//   `theater.mjs heavy run -- <command>`. A page load without it is refused where it is sent (cdp.mjs).
// - An open app sent to a page with no match on it (QUIET_PAGES) loads nothing heavy: it takes no lock
//   and has no floor, and is refused only while a job is using the app, which it would cut off.
// - A job that draws nothing (`gpu: false`: a test run, a check, `heavy run --no-gpu`) skips the
//   video memory limit and has a lower memory floor, and nothing that draws may start under it.
// - A job that waits its turn reads only what costs nothing (`waitsStill`) until that passes: the full
//   read starts a shell that lists every process, and two waiting jobs held the CPU over the limit with it.
// - A job inside a job does not take it twice: children inherit THEATER_HEAVY (the token), and a
//   lock taken by hand belongs to the session (CLAUDE_PID), so that session's moves run under it.
// - A test never takes this lock or reads this PC: THEATER_HEAVY_TEST=<temp file> is its lock, on a
//   reading that is always calm. A test that starts a heavy move without it fails by name.
// - A rig run passes: whatever runs rigs admits its jobs (a `.rig-runs` folder above the checkout).
//
// A leftover is a WebView2 process on the app's own profile whose parent chain ends in a process
// that is gone, while no copy of the app runs at all: two copies on one profile share one browser,
// whose parent is whichever started first, so with any copy open a missing parent proves nothing.
// Only those are ever stopped, by PID and start time, after two reads that agree.
// A stuck process has ended but is still listed. Nearly every one is on its way out, holding
// gigabytes, and is gone within a minute; one whose driver never lets it go stays until a reboot.
// No heavy job starts while one is there. Signal 0 calls such a process gone, so it is read from
// the process table instead.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { descendantPids, findHostPid } from '../priorityLib.mjs'

/**
 * Over any of these no heavy job starts. The only settings there are. Memory: a map opened at High and playing (Live Fire,
 * 2026-12-26) never held more than 11.2 GB, the sum of its processes' own peaks; 5 GB stay for everybody else.
 */
export const LIMITS = { cpuPct: 50, freeMemGB: 16, freeVideoGB: 8 }
/** The memory floor of a job that draws nothing: a compile or a test run takes about 4 GB at most. */
export const PLAIN_FREE_MEM_GB = 12
/** The core moves that take the lock, whatever their words (registry.mjs; a move's own `heavy` adds to these). */
export const HEAVY_MOVES = ['install', 'launch', 'open', 'reload-with', 'readycheck', 'compare', 'clip', 'record', 'autoexport', 'check', 'lab']
export const HEAVY_EXIT = 10
/**
 * The addresses that open no match. An address not here is heavy, so a new page is until it is listed.
 * A branch with pages of its own lists them here.
 */
export const QUIET_PAGES = ['#/', '#/?storage=1', '#/matches']
/** A lock taken by hand ends by itself after this long. */
export const HAND_MINUTES = 30
/** How long an ended process may take to go before it is stuck: a big one can need seconds. */
const STUCK_MS = 10000
const GB = 1024 ** 3

export const heavyFile = (env = process.env) => env.THEATER_HEAVY_TEST || path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'infinite-theater-3d', 'heavy.json')

/** LIMITS on a PC too small for them: at most a third of its memory, half of its video memory. */
export function limitsFor({ memTotalGB, videoTotalGB }, limits = LIMITS) {
  return {
    cpuPct: limits.cpuPct,
    freeMemGB: Math.min(limits.freeMemGB, memTotalGB / 3),
    freeVideoGB: videoTotalGB ? Math.min(limits.freeVideoGB, videoTotalGB / 2) : null,
  }
}

/** The reading in one phrase: "CPU 12%, 39.4 of 63.8 GB memory free, 13.9 of 16.0 GB video memory free". */
export function readingPhrase(r) {
  const video = r.videoTotalGB ? (r.videoFreeGB == null ? 'video memory unreadable' : `${r.videoFreeGB.toFixed(1)} of ${r.videoTotalGB.toFixed(1)} GB video memory free${r.appVideoGB ? ` (${r.appVideoGB.toFixed(1)} GB more is this app's own)` : ''}`) : 'no video memory to measure'
  return `CPU ${Math.round(r.cpuPct)}%, ${r.memFreeGB.toFixed(1)} of ${r.memTotalGB.toFixed(1)} GB memory free, ${video}`
}

/** Why a heavy job may not start on this reading: [] when it may (pure). The app the job drives (`appVideoGB`) does not count against video memory, and a job that draws nothing has no floor there and a lower one for memory. The memory an open app holds (`appMemGB`) does count, and is named. */
export function overLimits(r, limits = limitsFor(r), { gpu = true } = {}) {
  const why = []
  const memFloor = gpu ? limits.freeMemGB : Math.min(limits.freeMemGB, PLAIN_FREE_MEM_GB)
  if (r.cpuPct > limits.cpuPct) why.push(`CPU ${Math.round(r.cpuPct)}% is over ${limits.cpuPct}%`)
  if (r.memFreeGB < memFloor) why.push(`${r.memFreeGB.toFixed(1)} GB memory free is under ${memFloor.toFixed(0)} GB${r.appMemGB ? `, and the open app holds about ${r.appMemGB.toFixed(1)} GB` : ''}`)
  if (limits.freeVideoGB != null) {
    if (r.videoFreeGB == null) why.push('the video memory did not answer: the graphics driver may be stuck')
    else if (gpu && r.videoFreeGB + (r.appVideoGB ?? 0) < limits.freeVideoGB) why.push(`${r.videoFreeGB.toFixed(1)} GB video memory free is under ${limits.freeVideoGB.toFixed(0)} GB`)
  }
  for (const s of r.stuck ?? []) why.push(`${s.name} PID ${s.pid} has ended but is still there (${s.handles} handles): try again in a minute, only one that stays for minutes needs a reboot`)
  return why
}

/** Why a test may not go on (node sets NODE_TEST_CONTEXT for a test file and all it starts), or null (pure). */
export const testProblem = (env = process.env) => (env.NODE_TEST_CONTEXT && !env.THEATER_HEAVY_TEST ? 'a test started a heavy move on the real lock of this PC: set THEATER_HEAVY_TEST to a temp file in its environment' : null)

const sameStart = (a, b) => a != null && b != null && Math.abs(a - b) < 1500

/** Whether { pid, start } is running in this process table. */
export function runs(who, procs) {
  return !!who?.pid && procs.some((p) => p.pid === who.pid && (who.start == null || sameStart(p.start, who.start)))
}

/**
 * Whether a wrapped command still runs: itself, or a child it left. Windows ends the command's own
 * shell with a killed wrapper but not what that shell started, which is the part that is heavy.
 */
export function jobRuns(job, procs) {
  return runs(job, procs) || (!!job?.pid && procs.some((p) => p.ppid === job.pid && p.start >= job.start - 1500))
}

/** The lock's live holder, or null: none, its process (and wrapped job) gone, or a hand-taken one past its end (pure). */
export function holderIn(lock, procs, now = Date.now()) {
  if (!lock?.token) return null
  if (lock.until && now > Date.parse(lock.until)) return null
  return runs(lock, procs) || jobRuns(lock.job, procs) ? lock : null
}

export const holderPhrase = (l) => `${l.lane}: ${l.what}${l.noGpu ? ' (no GPU)' : ''} since ${new Date(l.since).toLocaleTimeString('en-US')} (PID ${l.job?.pid ?? l.pid}${l.until ? `, by hand until ${new Date(l.until).toLocaleTimeString('en-US')}` : ''})`

/** Whether this process already runs under the lock: it inherited the token, or its session holds it by hand (pure). */
export function under(lock, env = process.env) {
  if (!lock?.token) return false
  return env.THEATER_HEAVY === lock.token || (lock.hand === true && String(lock.pid) === env.CLAUDE_PID)
}

const PROFILE = /\\infinite-theater-3d\\webview2/i
/** The app's own program, under any name a build of it has had (a pattern PowerShell reads the same). */
const HOST = '^(hindsight|installation-08|infinite-theater-3d)'
const isHost = (p) => new RegExp(HOST, 'i').test(p.name)

/**
 * The leftovers in a process table (pure): WebView2 processes on the app's profile whose parent
 * chain ends in a missing process. A parent younger than its child is another process on a reused PID.
 * A living parent under any name keeps its children, and one running copy of the app keeps them all.
 */
export function leftoversIn(procs) {
  if (procs.some((p) => isHost(p) && !p.exited)) return []
  const by = new Map(procs.map((p) => [p.pid, p]))
  const parentOf = (p) => { const q = by.get(p.ppid); return q && q.pid !== p.pid && !(q.start > p.start + 1500) ? q : null }
  const isApp = (p) => /^msedgewebview2\.exe$/i.test(p.name) && PROFILE.test(p.cmd ?? '')
  return procs.filter((p) => {
    if (!isApp(p) || p.exited) return false
    const seen = new Set()
    let top = p
    while (/^msedgewebview2\.exe$/i.test(top.name) && !seen.has(top.pid)) {
      seen.add(top.pid)
      const up = parentOf(top)
      if (!up) return true
      top = up
    }
    return false
  })
}

/**
 * Which of a closing app's processes (<pids>) may be ended by force (pure): all of them, but not its
 * WebView2 ones while another copy of the app runs, which may be showing its window through them.
 */
export function mayForce(pids, procs) {
  if (!procs.some((p) => isHost(p) && !p.exited && !pids.includes(p.pid))) return pids
  const views = new Set(procs.filter((p) => /^msedgewebview2\.exe$/i.test(p.name)).map((p) => p.pid))
  return pids.filter((pid) => !views.has(pid))
}

/** The memory every open copy of the app holds with its WebView2 processes, in GB (pure). Memory they share counts more than once, so it reads a little high. */
export function appMemory(procs) {
  const pids = new Set(procs.filter((p) => isHost(p) && !p.exited).flatMap((p) => [...descendantPids(procs, p.pid)]))
  return procs.filter((p) => pids.has(p.pid)).reduce((s, p) => s + (p.mem ?? 0), 0) / GB
}

/** Processes in both reads, by PID and start time. */
export const inBoth = (a, b) => a.filter((p) => b.some((q) => q.pid === p.pid && sameStart(q.start, p.start)))

// One hidden read. The process table (a WebView2's command line, whether an app process has ended),
// the port's owner, and the video memory: the adapter's total from the registry, its use and each
// process's from the performance counters (never nvidia-smi: it hangs beside a hung driver).
const readScript = (port, video) => [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$ms = { param($d) [int64](([DateTimeOffset]$d).ToUnixTimeMilliseconds()) }',
  `$procs = @(Get-CimInstance Win32_Process | ForEach-Object { $wv = $_.Name -eq 'msedgewebview2.exe'; $ended = $false; if ($wv -or $_.Name -match '${HOST}') { $g = Get-Process -Id $_.ProcessId; if ($g) { $ended = [bool]$g.HasExited } }; [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; start = $(if ($_.CreationDate) { & $ms $_.CreationDate } else { 0 }); handles = [int]$_.HandleCount; mem = [int64]$_.WorkingSetSize; exited = $ended; cmd = $(if ($wv) { [string]$_.CommandLine } else { '' }) } })`,
  port ? `$port = [int](Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} | Select-Object -First 1 -ExpandProperty OwningProcess)` : '$port = 0',
  ...(video ? [
    "$total = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -Name 'HardwareInformation.qwMemorySize' | ForEach-Object { [int64]$_.'HardwareInformation.qwMemorySize' } | Measure-Object -Maximum).Maximum",
    "$use = @((Get-Counter '\\GPU Adapter Memory(*)\\Dedicated Usage').CounterSamples | ForEach-Object { [int64]$_.CookedValue })",
    "$by = @((Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage').CounterSamples | Where-Object { $_.CookedValue -gt 0 } | ForEach-Object { ,@([int]($_.InstanceName -replace '^pid_(\\d+)_.*', '$1'), [int64]$_.CookedValue) })",
  ] : ['$total = $null; $use = @(); $by = @()']),
  '[pscustomobject]@{ procs = $procs; port = $port; total = $total; use = $use; by = $by } | ConvertTo-Json -Compress -Depth 4',
].join('; ')

/** Runs a hidden pwsh and answers its stdout, or null after timeoutMs: it never waits on a child that will not die. */
function pwsh(script, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    const end = (v) => { clearTimeout(t); child.stdout.destroy(); child.unref(); resolve(v) }
    const t = setTimeout(() => { try { child.kill() } catch {} ; end(null) }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d) => { out += d })
    child.on('error', () => end(null))
    child.on('close', () => end(out))
  })
}

/** The process table and, with `video`, the video memory: { procs, port, total, use, by }, or { error }. */
export async function readTable({ port = null, video = false, timeoutMs = 15000 } = {}) {
  const out = await pwsh(readScript(port, video), timeoutMs)
  // A read that printed nothing useful (a JSON null, on a PC too busy to list its processes) is no answer either.
  try { const table = JSON.parse(out); if (table && typeof table === 'object') return table } catch { /* not JSON: no answer */ }
  return { error: `the process read did not answer in ${timeoutMs / 1000} s` }
}

const cpuTimes = () => os.cpus().reduce((s, c) => { const t = c.times; const all = t.user + t.nice + t.sys + t.idle + t.irq; return { idle: s.idle + t.idle, all: s.all + all } }, { idle: 0, all: 0 })

/** The CPU over 2 s and the memory: { cpuPct, memFreeGB, memTotalGB }, read without starting anything. */
async function glance() {
  const a = cpuTimes()
  await new Promise((r) => setTimeout(r, 2000))
  const b = cpuTimes()
  return { cpuPct: 100 * (1 - (b.idle - a.idle) / Math.max(1, b.all - a.all)), memFreeGB: os.freemem() / GB, memTotalGB: os.totalmem() / GB }
}

/** Whether a waiting job is still refused by what a glance and the lock file show (pure but for <alive>): no need for the full read yet. */
export function waitsStill(seen, lock, { gpu = true, now = Date.now(), isAlive = alive } = {}) {
  if (lock?.token && !(lock.until && now > Date.parse(lock.until)) && [lock.pid, lock.job?.pid].some((pid) => pid && isAlive(pid))) return true
  return overLimits({ ...seen, videoFreeGB: null, videoTotalGB: null }, undefined, { gpu }).length > 0
}

/**
 * This PC now: { cpuPct, memFreeGB, memTotalGB, appMemGB, videoFreeGB, videoTotalGB, appVideoGB, procs, stuck },
 * or { error }. `port`: the CDP port of the app the job drives, whose video memory is `appVideoGB`.
 * CPU is measured over 2 s of its own, before the read, so the read is not in it.
 */
export async function measure({ port = null } = {}) {
  if (process.env.THEATER_HEAVY_TEST) return testReading(process.env.THEATER_HEAVY_TEST)
  const quick = await glance()
  let t = await readTable({ port, video: true })
  let videoDead = false
  // The video counters may be what hung: the table alone, and the video memory as unreadable.
  if (t.error) { videoDead = true; t = await readTable({ port }) }
  if (t.error) return t
  const total = t.total ? t.total / GB : null
  const use = t.use?.length ? Math.max(...t.use) / GB : null
  const host = t.port ? findHostPid(t.procs, t.port) : null
  const tree = host ? descendantPids(t.procs, host) : new Set()
  return {
    ...quick,
    appMemGB: appMemory(t.procs),
    videoTotalGB: videoDead ? LIMITS.freeVideoGB : total,
    videoFreeGB: total && use != null ? total - use : null,
    appVideoGB: (t.by ?? []).filter(([pid]) => tree.has(pid)).reduce((s, [, n]) => s + n, 0) / GB,
    procs: t.procs,
    stuck: await stuckOf(t.procs),
  }
}

/** A calm PC for a test, whose processes are this one and the test lock's own, while they run. */
export function testReading(file) {
  const lock = readLock(file)
  const pids = [process.pid, lock?.pid, lock?.job?.pid].filter((pid) => pid && alive(pid))
  return { cpuPct: 0, memFreeGB: 64, memTotalGB: 64, videoFreeGB: 16, videoTotalGB: 16, appVideoGB: 0, stuck: [], procs: [...new Set(pids)].map((pid) => ({ pid, ppid: 0, name: '', start: null })) }
}

/** The app processes that had ended in this read and are still listed as ended STUCK_MS later (one on its way out is not stuck). */
async function stuckOf(procs) {
  const ended = procs.filter((p) => p.exited)
  if (!ended.length) return []
  await new Promise((r) => setTimeout(r, STUCK_MS))
  const again = await readTable()
  return again.error ? ended : inBoth(ended, again.procs.filter((p) => p.exited))
}

const readLock = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
export { readLock }

/** Runs fn alone on this PC: a named pipe only one process can own, which Windows frees if that process dies. */
async function alone(file, fn) {
  const name = process.platform === 'win32' ? `\\\\.\\pipe\\it3d-heavy-${Buffer.from(file.toLowerCase()).toString('hex').slice(-60)}` : `${file}.sock`
  const srv = net.createServer()
  for (const t0 = Date.now(); ; ) {
    const e = await new Promise((r) => { srv.once('error', r); srv.listen(name, () => { srv.removeListener('error', r); r(null) }) })
    if (!e) break
    if (Date.now() - t0 > 10000) throw new Error(`the heavy-job lock is busy (${e.message})`)
    await new Promise((r) => setTimeout(r, 100))
  }
  try { return fn() } finally { await new Promise((r) => srv.close(r)) }
}

/**
 * Takes the lock for <me> ({ lane, what, pid, start, hand?, until? }) on this reading: { lock } or
 * { refused: '<why>' }. The one place that writes it.
 */
export async function takeLock(file, me, reading, { now = Date.now(), gpu = true } = {}) {
  return alone(file, () => {
    const had = readLock(file)
    const holder = holderIn(had, reading.procs, now)
    if (holder) return { refused: `a heavy job is running: ${holderPhrase(holder)}` }
    const why = overLimits(reading, undefined, { gpu })
    if (why.length) return { refused: `this PC is too busy: ${why.join('; ')} (${readingPhrase(reading)})` }
    const lock = { token: randomUUID(), since: new Date(now).toISOString(), ...(gpu ? {} : { noGpu: true }), ...me }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(lock, null, 1) + '\n')
    return { lock, ...(had?.token ? { gone: had } : {}) }
  })
}

/**
 * Moves the end of the hold this session took by hand to <until>, never to earlier: { lock }, or null when
 * it holds none now. The PC's numbers are not asked: the job already runs, and they are its own.
 */
export async function extendLock(file, { until, note = null }, procs, { now = Date.now(), env = process.env } = {}) {
  return alone(file, () => {
    const lock = holderIn(readLock(file), procs, now)
    if (!lock?.hand || !under(lock, env)) return null
    const end = Math.max(Date.parse(until), Date.parse(lock.until) || 0)
    const longer = { ...lock, until: new Date(end).toISOString(), ...(note ? { what: note } : {}) }
    fs.writeFileSync(file, JSON.stringify(longer, null, 1) + '\n')
    return { lock: longer }
  })
}

/** Gives the lock back if it is still this one (synchronous: it runs as the process exits). */
export function giveLock(file, token) {
  if (readLock(file)?.token !== token) return false
  fs.rmSync(file, { force: true })
  return true
}

/** Who asks: --lane, $env:THEATER_LANE, or the Claude Code session's own name. */
export function laneName(lane, env = process.env) {
  if (lane || env.THEATER_LANE) return lane || env.THEATER_LANE
  try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'sessions', `${Number(env.CLAUDE_PID)}.json`), 'utf8')).name || `session ${env.CLAUDE_PID}` } catch { return env.CLAUDE_PID ? `session ${env.CLAUDE_PID}` : 'a terminal' }
}

/** Whether a checkout is on a rig, below the folder its runs are kept in. */
export function onRig(dir, exists = fs.existsSync) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (exists(path.join(d, '.rig-runs'))) return true
    if (d === path.dirname(d)) return false
  }
}

/**
 * Takes the lock for this process until it exits, or answers why not: { ok: true, note } or
 * { ok: false, line }. `gpu: false`: the job draws nothing. `waitS` tries again until then. `log` gets one line per change.
 */
export async function holdHeavy({ what, lane = null, port = null, dir, gpu = true, waitS = 0, file = heavyFile(), log = console.log }) {
  const bad = testProblem()
  if (bad) return { ok: false, line: bad }
  if (process.platform !== 'win32') return { ok: true, note: 'no heavy-job lock off Windows' }
  if (onRig(dir) && !process.env.THEATER_HEAVY_TEST) return { ok: true, note: 'a rig run: no lock taken' }
  const mine = readLock(file)
  if (under(mine)) return gpu && mine.noGpu ? { ok: false, line: `${holderPhrase(mine)} said it draws nothing (no GPU), and this does: run it without --no-gpu` } : { ok: true, note: 'under the heavy job already running' }
  let last = null
  for (const t0 = Date.now(); ; ) {
    const late = () => Date.now() - t0 >= waitS * 1000
    while (last && !process.env.THEATER_HEAVY_TEST && !late() && waitsStill(await glance(), readLock(file), { gpu })) await new Promise((x) => setTimeout(x, 3000))
    const r = await measure({ port })
    if (r.error) return { ok: false, line: `no heavy job without a reading of this PC: ${r.error}` }
    const start = r.procs.find((p) => p.pid === process.pid)?.start ?? null
    const got = await takeLock(file, { lane: laneName(lane), what, pid: process.pid, start }, r, { gpu })
    if (got.lock) {
      if (got.gone) log(`the last heavy job CRASHED or was killed: ${holderPhrase(got.gone)}; its lock is taken over`)
      process.env.THEATER_HEAVY = got.lock.token
      process.on('exit', () => {
        // A wrapped command that outlived its wrapper still holds it.
        const l = readLock(file)
        if (l?.token === got.lock.token && l.job && alive(l.job.pid)) return
        giveLock(file, got.lock.token)
      })
      for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(130))
      return { ok: true, lock: got.lock, note: `heavy job lock taken (${readingPhrase(r)})` }
    }
    if (late()) return { ok: false, line: `${got.refused}. See: node tools/theater.mjs heavy status; to queue behind it: heavy run --wait <seconds> -- <command>` }
    if (got.refused !== last) log(`waiting: ${got.refused}`)
    last = got.refused
    await new Promise((x) => setTimeout(x, 5000))
  }
}

const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

/** Names the wrapped command in the lock, so it holds while the command runs even if the wrapper is killed. */
export async function nameJob(file, token, pid) {
  const t = await readTable()
  const start = t.procs?.find((p) => p.pid === pid)?.start
  if (start == null) return // it has already ended
  await alone(file, () => { const l = readLock(file); if (l?.token === token) fs.writeFileSync(file, JSON.stringify({ ...l, job: { pid, start } }, null, 1) + '\n') })
}

/** JavaScript that loads a page: it reloads, or goes to another address (pure). A read of the address does not match, nor a hash that is compared. */
export const loadsPage = (js) => /\blocation(\.(hash|href))?\s*=(?!=)|\blocation\.(reload|assign|replace)\(|\bhistory\.(back|forward|go)\(/.test(js)

// `location.hash = '<address>'` with the whole address written out and nothing added to it: what
// follows ends the statement, or is a flag of the move itself (`eval "..." --lane x`).
const PLAIN_GOTO = /\blocation\.hash\s*=\s*(['"`])([^'"`\\]*)\1(?=\s*(?:[;,)}]|--[a-z]|$))/g

/** Whether everything this JavaScript loads is a page with no match on it (pure). An address it works out, or one not in <pages>, is not. */
export function loadsQuietPage(js, pages = QUIET_PAGES) {
  return loadsPage(js) && !loadsPage(js.replace(PLAIN_GOTO, (all, _, to) => (pages.includes(to.startsWith('#') ? to : `#${to}`) ? ' ' : all)))
}

/** The job that is using the app now, by its lock, or null. One that draws nothing (a check, a test run) is not using it. */
function usingApp(lock, now = Date.now()) {
  if (!lock?.token || lock.noGpu || (lock.until && now > Date.parse(lock.until))) return null
  return [lock.pid, lock.job?.pid].some((pid) => pid && alive(pid)) ? lock : null
}

/**
 * Why a page may not be loaded from here now, or null: only under the lock, which the move takes first
 * (`heavy` in its registry entry). A `quiet` page (loadsQuietPage) needs no lock, only that no other
 * job is using the app.
 */
export function loadProblem(dir, file = heavyFile(), { quiet = false } = {}) {
  const lock = readLock(file)
  if (process.platform !== 'win32' || (onRig(dir) && !process.env.THEATER_HEAVY_TEST) || under(lock)) return null
  if (quiet) {
    const busy = usingApp(lock)
    return busy && `a heavy job is running: ${holderPhrase(busy)}. Leaving the page now would cut it off`
  }
  return 'this would load the page without the heavy-job lock, so nothing was sent: the move has to say `heavy` in its registry entry'
}

/** theater.mjs's gate before a move that is `heavy`: prints and exits 10 when the lock is refused. */
export async function heavyGate({ name, args = [], lane, port, dir, log = console.log, exit = process.exit }) {
  if (name === 'eval' && loadsQuietPage(args.join(' '))) {
    const why = testProblem() ?? loadProblem(dir, undefined, { quiet: true })
    if (why) { log(`FAIL ${why}`); return exit(HEAVY_EXIT) }
    return
  }
  const r = await holdHeavy({ what: [name, ...args].join(' ').slice(0, 120), lane, port: name === 'check' ? null : port, dir, gpu: name !== 'check', log })
  if (!r.ok) { log(`FAIL ${r.line}`); return exit(HEAVY_EXIT) }
  if (r.lock) console.error(r.note)
}

/** Stops each { pid, start } that is still that process, unless a copy of the app has started since. */
export const stopScript = (due) => [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$ms = { param($d) [int64](([DateTimeOffset]$d).ToUnixTimeMilliseconds()) }',
  ...due.map((p) => `if (-not (Get-Process | Where-Object { $_.Name -match '${HOST}' -and -not $_.HasExited })) { $c = Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(p.pid)}'; if ($c -and (& $ms $c.CreationDate) -eq ${Number(p.start)}) { Stop-Process -Id ${Number(p.pid)} -Force } }`),
].join('; ')

/**
 * Stops the app's leftovers: seen twice 3 s apart, then each by its PID. Answers { stopped, left,
 * stuck } and logs a line per process. `left` would not go; `stuck` ended but is still there.
 */
export async function sweepLeftovers({ log = console.log } = {}) {
  const none = { stopped: [], left: [], stuck: [] }
  if (process.platform !== 'win32') return none
  const first = await readTable()
  if (first.error) { log(`WARN leftovers not checked: ${first.error}`); return { ...none, error: first.error } }
  const a = leftoversIn(first.procs)
  if (!a.length && !first.procs.some((p) => p.exited)) return none
  await new Promise((r) => setTimeout(r, 3000))
  const second = await readTable()
  if (second.error) { log(`WARN leftovers not checked: ${second.error}`); return { ...none, error: second.error } }
  const due = inBoth(a, leftoversIn(second.procs))
  if (due.length) await pwsh(stopScript(due), 15000)
  if (due.length) await new Promise((r) => setTimeout(r, 2000))
  const ended = first.procs.some((p) => p.exited) || (due.length > 0 && (await readTable()).procs?.some((p) => p.exited))
  if (ended) await new Promise((r) => setTimeout(r, STUCK_MS - 3000))
  const after = due.length || ended ? await readTable() : second
  if (after.error) { log(`WARN ${due.length} leftover(s) stopped, not read back: ${after.error}`); return { ...none, error: after.error } }
  const gone = after.procs.filter((p) => p.exited)
  const stuck = [...inBoth(first.procs.filter((p) => p.exited), gone), ...inBoth(due, gone)]
  const still = inBoth(due, after.procs.filter((p) => !p.exited))
  const kind = (p) => /--type=([\w-]+)/.exec(p.cmd ?? '')?.[1] ?? 'browser'
  for (const p of due) if (!still.includes(p) && !stuck.includes(p)) log(`stopped a leftover: PID ${p.pid} (${kind(p)}), its app was gone`)
  for (const p of still) log(`LEFTOVER WILL NOT STOP: PID ${p.pid} (${kind(p)})`)
  for (const p of stuck) log(`STUCK: ${p.name} PID ${p.pid} has ended but is still there (${p.handles} handles); one that stays for minutes needs a reboot`)
  return { stopped: due.filter((p) => !still.includes(p) && !stuck.includes(p)), left: still, stuck }
}
