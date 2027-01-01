// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// rigLib.mjs — the rig target: drive the Hindsight app that runs as a service on another machine
// (`--rig <name>` or $env:THEATER_RIG) with the same moves as the app on this PC.
//
// - The rigs are named in a private file, `<data>/theater/rigs.json` (the data root as gaps.mjs
//   resolves it, shared by every worktree and never committed; $env:THEATER_RIGS_FILE names another).
//   `tools/theater/rigs.example.json` is the tracked shape.
// - The connection is one ssh local forward per command (the rig's CDP and server ports to two free
//   local ports, never 9333 or 8177): opened when a move that reads the app starts, and ended with
//   the command. It is a child of this process spawned with windowsHide and not detached, and Node
//   puts such a child in a job that Windows ends with its parent, so a crashed or killed command
//   leaves no tunnel behind either. Child commands (clip, compare, open-match) inherit the ports
//   through $env:THEATER_RIG_PORTS and open no tunnel of their own.
// - The app is started, stopped and read only through the rig's control commands, which the rig's
//   entry names as argument arrays (`control`, below): this tool runs exactly those, hidden, and
//   prints their answers as they come; a refusal is the move's failure.
// - A move that assumes this PC (its processes, its priority classes, files the rig's server writes
//   into the rig's data folder) refuses by name. Anything not classified here refuses too: a new
//   move is not silently run against the local app while a rig is targeted.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

export const RIG_ENV = 'THEATER_RIG'
export const PORTS_ENV = 'THEATER_RIG_PORTS'
/** Exit code of a move that refuses a rig target. */
export const RIG_REFUSED = 11
/** The local app's own ports: a tunnel never listens on them. */
export const LOCAL_PORTS = [9333, 8177]

/** The rig named by --rig or $env:THEATER_RIG, or null for this PC ('local' and '' mean this PC). */
export function rigNameOf(flagValue, env = process.env) {
  const v = flagValue ?? env[RIG_ENV] ?? null
  return v && v !== 'local' ? v : null
}

/** The private rigs file: $env:THEATER_RIGS_FILE, else <data>/theater/rigs.json. */
export const rigsFile = (data, env = process.env) => env.THEATER_RIGS_FILE || path.join(data, 'theater', 'rigs.json')

const isArgv = (a) => Array.isArray(a) && a.length > 0 && a.every((w) => typeof w === 'string' && w !== '')
/**
 * One rig's configuration from the rigs file text: { rig } or { error }. The shape is
 * tools/theater/rigs.example.json:
 * - ssh: the ssh destination (an alias or user@host) the tunnel and file copies use.
 * - devtoolsPort, serverPort: the app's ports on the rig (9333 and 8177 by default).
 * - control.start, control.stop, control.status: argument arrays (program first, no shell) that
 *   start, stop and read the rig's app. A command succeeded when it exits with control.okExit (0).
 * - How the status answer is read: control.row, a JSON path (below) to the app's record in the
 *   status command's JSON output ("" or absent: the whole output); control.state, a path inside
 *   that record to its state word, or control.stateRegex, a regex over the raw output whose first
 *   group is the state word; control.running and control.stopped, the words that mean each
 *   (default ["running"] and ["stopped"]); control.show, paths inside the record printed after the
 *   state (a process id, a detail line).
 * - control.card (optional): the rig's card as the status answer reports it, read before every
 *   start: { path, free, need } starts only when the number at <path>.<free> is at least <need>.
 * - exe (for install): the app's exe path on the rig. control.build (optional, for install <ref>):
 *   an argument array run on this PC with {repo}, {ref} and {result} replaced, which builds the ref
 *   and writes a JSON result file with exe (the built exe's path on the rig) or out (its folder).
 */
export function rigFrom(text, name, file = 'rigs.json') {
  let all
  try { all = JSON.parse(text) } catch (e) { return { error: `${file} is not readable JSON (${e.message})` } }
  const rigs = all?.rigs ?? {}
  const r = rigs[name]
  if (!r) return { error: `no rig named "${name}" in ${file} (it names: ${Object.keys(rigs).filter((k) => !k.startsWith('_')).join(', ') || 'none'})` }
  const c = r.control ?? {}
  const missing = [
    ...(typeof r.ssh === 'string' && r.ssh ? [] : ['ssh']),
    ...['start', 'stop', 'status'].filter((k) => !isArgv(c[k])).map((k) => `control.${k} (an argument array)`),
    ...(typeof c.state === 'string' || typeof c.stateRegex === 'string' ? [] : ['control.state or control.stateRegex']),
  ]
  if (missing.length) return { error: `rig "${name}" in ${file} lacks ${missing.join(', ')}` }
  if (c.build !== undefined && !isArgv(c.build)) return { error: `rig "${name}": control.build is not an argument array` }
  if (c.stateRegex !== undefined) { try { new RegExp(c.stateRegex) } catch (e) { return { error: `rig "${name}": control.stateRegex: ${e.message}` } } }
  const rig = { name, devtoolsPort: 9333, serverPort: 8177, ...r, control: { okExit: 0, running: ['running'], stopped: ['stopped'], show: [], ...c } }
  for (const k of ['devtoolsPort', 'serverPort']) if (!Number.isInteger(rig[k]) || rig[k] < 1 || rig[k] > 65535) return { error: `rig "${name}": ${k} ${rig[k]} is not a port` }
  return { rig }
}

/** loadRig: rigFrom over the file on disk. */
export function loadRig(name, data, { env = process.env, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const file = rigsFile(data, env)
  let text
  try { text = read(file) } catch (e) {
    return { error: e.code === 'ENOENT' ? `no rigs file at ${file}: copy tools/theater/rigs.example.json there and fill it in` : `${file}: ${e.message}` }
  }
  return rigFrom(text, name, file)
}

/** Every rig the file names (for `rig list`), or { error }. Keys starting with _ are comments. */
export function listRigs(data, { env = process.env, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const file = rigsFile(data, env)
  try {
    const rigs = Object.fromEntries(Object.entries(JSON.parse(read(file)).rigs ?? {}).filter(([k]) => !k.startsWith('_')))
    return { file, rigs }
  } catch (e) { return { file, error: e.code === 'ENOENT' ? `no rigs file at ${file}` : e.message } }
}

// ---- what each move does with a rig target ----
/** Moves that read and drive the app only through its CDP page and its server: they run through the tunnel. */
export const THROUGH_TUNNEL = new Set([
  'find', 'roster', 'alive', 'events', 'moment', 'decode', 'event',
  'look', 'goto', 'compare', 'inspect', 'pick', 'sight',
  'pov', 'follow', 'view', 'seek', 'play', 'pause', 'speed',
  'layers', 'layer', 'clean', 'aid', 'trails', 'crowd', 'flagpath',
  'click', 'type', 'choose', 'drawer', 'popout', 'key', 'eval', 'hover', 'menu', 'scoreboard-tip', 'altclick',
  'shot', 'record', 'intro', 'clip', 'profile', 'trace',
  'state', 'links', 'effects', 'draws', 'loads', 'freezes', 'console', 'nodes', 'runs',
  'open', 'open-clip', 'compare-runs', 'builds', 'diag', 'gap', 'who',
  'heap', 'retained', 'retainers',
])
/** Moves with their own rig form (rigMoves / theater.mjs): the control commands' start and stop, install, the per-rig slot. */
export const RIG_FORMS = new Set(['who', 'slot', 'close', 'launch', 'install', 'rig'])
/** Moves that never touch the app: they run as they do without a rig, and open no tunnel. */
export const NO_APP = new Set(['help', 'moves', 'gaps', 'check', 'heavy', 'watch', 'grip', 'sheet', 'mark', 'slot', 'rig'])
/** Moves that refuse a rig target, each with its reason. */
export const REFUSED = {
  priority: 'it sets Windows priority classes on processes of this PC; the rig app\'s priority is its own start line\'s --priority',
  autoexport: 'the rig\'s server writes the export into the rig\'s data folder, which this PC does not read',
  export: 'the rig\'s server writes the export into the rig\'s data folder, which this PC does not read',
  slowclip: 'the rig\'s server writes the clip into the rig\'s data folder, which this PC does not read',
  readycheck: 'it reads this PC\'s processes and load figures around a fresh open',
  defaults: 'it reloads the page and keeps the settings backup in this PC\'s temp folder; not checked on a rig yet',
  'reload-with': 'not checked on a rig yet',
  drill: 'its cases include moves that read this PC (who, slot files, priority); not checked on a rig yet',
  fight: 'not checked on a rig yet',
}

/**
 * What a move does with a rig target: { tunnel: bool } to run (with or without the tunnel), or
 * { refuse: reason }. Unclassified moves refuse: the failure designed against is a move acting on the
 * local app while a rig is targeted.
 */
export function rigPlan(move) {
  if (REFUSED[move]) return { refuse: REFUSED[move] }
  if (move === 'close' || move === 'launch' || move === 'install') return { tunnel: false, form: true }
  if (NO_APP.has(move)) return { tunnel: false, form: RIG_FORMS.has(move) }
  if (THROUGH_TUNNEL.has(move)) return { tunnel: true, form: RIG_FORMS.has(move) }
  return { refuse: 'not checked on a rig yet (rigLib.mjs classifies every move that may run on one)' }
}

// ---- the tunnel ----
/** One free local TCP port that is not one of the local app's own. */
export async function freePort(avoid = LOCAL_PORTS) {
  for (let i = 0; i < 20; i++) {
    const p = await new Promise((resolve, reject) => {
      const s = net.createServer()
      s.once('error', reject)
      s.listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => resolve(n)) })
    })
    if (!avoid.includes(p)) return p
  }
  throw new Error('no free local port')
}

/** The ssh words of the tunnel (pure). */
export function tunnelArgs(rig, dev, srv) {
  if (LOCAL_PORTS.includes(dev) || LOCAL_PORTS.includes(srv)) throw new Error(`a tunnel never listens on the local app's ports (${LOCAL_PORTS.join(', ')})`)
  return ['-N', '-T',
    '-o', 'ExitOnForwardFailure=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-L', `127.0.0.1:${dev}:127.0.0.1:${rig.devtoolsPort}`,
    '-L', `127.0.0.1:${srv}:127.0.0.1:${rig.serverPort}`,
    rig.ssh]
}

const listening = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port })
  s.once('connect', () => { s.destroy(); resolve(true) })
  s.once('error', () => resolve(false))
})

/**
 * Opens the tunnel for this command: { dev, server, pid } once both local ports accept, or
 * { error }. The ssh child ends with this process (an exit handler kills it as well).
 */
export async function openTunnel(rig, { timeoutMs = 15000, spawnImpl = spawn } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const dev = await freePort()
    let srv = await freePort([...LOCAL_PORTS, dev])
    const child = spawnImpl('ssh', tunnelArgs(rig, dev, srv), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    let exited = null
    child.stderr?.on('data', (d) => { err += d })
    child.on('exit', (code) => { exited = code ?? 'signal' })
    child.on('error', (e) => { exited = 'error'; err += e.message })
    process.on('exit', () => { try { child.kill() } catch {} })
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs) {
      if (exited !== null) break
      if ((await listening(dev)) && (await listening(srv))) {
        // The tunnel must stay out of the way of this process ending: it holds no event loop open.
        child.unref(); child.stderr?.unref?.()
        return { dev, server: srv, pid: child.pid }
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    try { child.kill() } catch {}
    // A forward that lost the race for its port is tried once more on new ports.
    if (exited !== null && /forwarding|bind|Address already in use/i.test(err) && attempt === 0) continue
    return { error: `the ssh tunnel to ${rig.name} (${rig.ssh}) ${exited !== null ? `exited (${exited})` : `did not open in ${timeoutMs / 1000} s`}${err.trim() ? `: ${err.trim().split(/\r?\n/).slice(-2).join(' ')}` : ''}` }
  }
  return { error: `the ssh tunnel to ${rig.name} could not bind a local port` }
}

/** The ports a parent command's tunnel lent through $env:THEATER_RIG_PORTS ("dev,server"), or null. */
export function lentPorts(env = process.env) {
  const m = /^(\d+),(\d+)$/.exec(env[PORTS_ENV] ?? '')
  return m ? { dev: Number(m[1]), server: Number(m[2]) } : null
}

/** A DevTools websocket URL aimed at <port> (the page list names the rig's own port when the Host header is not honored). */
export function wsUrlAt(url, port) {
  if (!port) return url
  try {
    const u = new URL(url)
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') { u.hostname = '127.0.0.1'; u.port = String(port) }
    return u.toString()
  } catch { return url }
}

// ---- the rig's control commands ----
/**
 * A value at a JSON path (pure): segments joined by dots; a segment is a key, a key followed by
 * [<n>] (an array index) or by [<field>=<value>] (the array element whose field reads <value>, compared
 * as text), or a bare [...] on the value itself. "" is the value itself. undefined when it is absent.
 */
export function atPath(value, p) {
  if (!p) return value
  let v = value
  for (const seg of p.split('.')) {
    const m = /^([^[\]]*)((?:\[[^\]]*\])*)$/.exec(seg)
    if (!m) return undefined
    if (m[1]) v = v?.[m[1]]
    for (const [, sel] of m[2].matchAll(/\[([^\]]*)\]/g)) {
      if (!Array.isArray(v)) return undefined
      const eq = sel.indexOf('=')
      v = eq < 0 ? v[Number(sel)] : v.find((x) => String(x?.[sel.slice(0, eq)]) === sel.slice(eq + 1))
    }
    if (v === undefined) return undefined
  }
  return v
}

/** Runs one control command (an argument array, no shell, hidden): { code, out, ok }. */
export function runControl(rig, argv, { run = spawnSync, timeout = 180000 } = {}) {
  const r = run(argv[0], argv.slice(1), { windowsHide: true, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || (r.error ? r.error.message : '')
  const code = r.status ?? 2
  return { code, out, ok: code === (rig.control.okExit ?? 0) }
}

/** `start` or `stop` through the rig's control command, its answer printed verbatim: { code, out, ok }. */
export function controlVerb(verb, rig, { log = console.log, run = spawnSync } = {}) {
  const argv = rig.control[verb]
  log(`control: ${argv.join(' ')}`)
  const r = runControl(rig, argv, { run })
  for (const l of r.out.split(/\r?\n/).filter(Boolean)) log(`control: ${l}`)
  return r
}

/**
 * The app's state from a status answer (pure): { state, running, stopped, row, card } or { error }.
 * state is the word the entry's path or regex reads; card is { free, need, ok } when control.card
 * is set and the answer holds it.
 */
export function stateOf(rig, out) {
  const c = rig.control
  let json = null
  if (c.state !== undefined || c.row || c.card) {
    try { json = JSON.parse(out) } catch (e) { if (c.stateRegex === undefined) return { error: `the status answer is not JSON (${e.message})` } }
  }
  const row = json === null ? null : atPath(json, c.row ?? '')
  let state
  if (c.stateRegex !== undefined) state = new RegExp(c.stateRegex, 'm').exec(out)?.[1]
  else {
    if (row === undefined) return { error: `the status answer has nothing at ${c.row}` }
    state = atPath(row, c.state)
  }
  if (state === undefined || state === null) return { error: `the status answer names no state (${c.stateRegex !== undefined ? `regex ${c.stateRegex}` : `path ${c.state}`})` }
  state = String(state)
  let card = null
  if (c.card && json !== null) {
    const at = atPath(json, c.card.path ?? '')
    const free = Number(atPath(at, c.card.free ?? ''))
    card = { free: Number.isFinite(free) ? free : null, need: c.card.need ?? 0 }
    card.ok = card.free !== null && card.free >= card.need
  }
  return { state, running: c.running.includes(state), stopped: c.stopped.includes(state), row: row ?? null, card }
}

/** The rig app's state through its status command: stateOf's answer, or { error }. */
export function rigState(rig, { run = spawnSync } = {}) {
  const r = runControl(rig, rig.control.status, { run, timeout: 60000 })
  if (!r.ok) return { error: `the status command exited ${r.code}: ${r.out.split(/\r?\n/).pop() ?? ''}` }
  return stateOf(rig, r.out)
}

/** One line for a state (pure): the state word, the entry's show fields, and the card. */
export function stateLine(rig, s) {
  const bits = [`rig ${rig.name}: ${s.state}`]
  for (const p of rig.control.show ?? []) {
    const v = atPath(s.row, p)
    if (v !== undefined && v !== null && v !== '') bits.push(`${p} ${typeof v === 'object' ? JSON.stringify(v) : v}`)
  }
  if (s.card) bits.push(`card ${s.card.free ?? '?'} free of ${s.card.need} needed${s.card.ok ? '' : ' (NOT FREE)'}`)
  return bits.join('; ')
}

/** Polls the status until it reads running or stopped (<want>): { state } or { error } after timeoutMs. */
export async function waitState(rig, want, { timeoutMs = 90000, log = console.log, read = rigState } = {}) {
  let last = ''
  for (const t0 = Date.now(); Date.now() - t0 < timeoutMs; await new Promise((r) => setTimeout(r, 3000))) {
    const s = read(rig)
    if (s.error) { log(`control: ${s.error}`); continue }
    if (s.state !== last) log(`control: ${s.state} after ${((Date.now() - t0) / 1000).toFixed(0)} s`)
    last = s.state
    if (want === 'running' ? s.running : s.stopped) return { state: s }
  }
  return { error: `the status still reads ${last || 'unknown'} after ${timeoutMs / 1000} s, not ${want}` }
}

/**
 * What `install` on a rig installs, from its own words (pure but for `exists`): `--exe <file>`, else
 * the first word that is not a flag. That word is a local exe when it names a file or ends in .exe
 * (`install <exe>`, the form this PC's install takes), else a ref for the rig entry's build command.
 * Returns { exe, ref } with the exe resolved, or { error } for an --exe with no file after it.
 */
export function rigInstallTarget(words, { exists = fs.existsSync, resolve = path.resolve } = {}) {
  const ei = words.indexOf('--exe')
  if (ei >= 0) {
    const f = words[ei + 1]
    if (!f || f.startsWith('--')) return { error: 'install --exe needs the local exe after it' }
    return { exe: resolve(f), ref: null }
  }
  const word = words.find((w) => !w.startsWith('--')) ?? null
  if (!word) return { exe: null, ref: null }
  if (/\.exe$/i.test(word) || exists(word)) return { exe: resolve(word), ref: null }
  return { exe: null, ref: word }
}

/** The build command with its placeholders filled (pure). */
export function buildArgv(rig, { repo, ref, result }) {
  return rig.control.build.map((w) => w.replaceAll('{repo}', repo).replaceAll('{ref}', ref).replaceAll('{result}', result))
}
