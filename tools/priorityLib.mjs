// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// priorityLib.mjs — the pure parts of theater.mjs's process-priority handling: the
// idle/below/normal/above option name, and walking a flat parent/child process table down to the
// PID set a launched app's whole tree touches (the Go server plus its msedgewebview2.exe children).
// No CDP, no process.kill, no I/O beyond what the caller passes in, so this is unit tested with
// `node --test`.
import os from 'node:os'

/** --priority <name> values, in the order theater.mjs's help text lists them. */
export const PRIORITY_NAMES = ['idle', 'below', 'normal', 'above']

const CONSTANTS = {
  idle: os.constants.priority.PRIORITY_LOW,
  below: os.constants.priority.PRIORITY_BELOW_NORMAL,
  normal: os.constants.priority.PRIORITY_NORMAL,
  above: os.constants.priority.PRIORITY_ABOVE_NORMAL,
}

/** The Windows class name theater.mjs prints for a priority option (for its one summary line). */
const CLASS_NAMES = {
  idle: 'IDLE',
  below: 'BELOW_NORMAL',
  normal: 'NORMAL',
  above: 'ABOVE_NORMAL',
}

/** Validates a --priority value (case-insensitive). Throws a descriptive Error, never returns a bad name. */
export function validatePriority(name) {
  const v = String(name ?? '').toLowerCase()
  if (!PRIORITY_NAMES.includes(v)) throw new Error(`--priority must be one of ${PRIORITY_NAMES.join('|')} (got "${name}")`)
  return v
}

/** The os.setPriority() constant for a validated --priority name. */
export function priorityConstant(name) {
  const v = validatePriority(name)
  return CONSTANTS[v]
}

/** The Windows priority class name theater.mjs prints for a validated --priority name. */
export function priorityClassName(name) {
  const v = validatePriority(name)
  return CLASS_NAMES[v]
}

/**
 * Parses "pid,ppid" lines (as printed by a `Get-CimInstance Win32_Process | Select ProcessId,
 * ParentProcessId` -> CSV-ish projection) into { pid, ppid } rows. Blank lines and anything that
 * does not parse as two integers are skipped rather than thrown on, since a process can exit
 * mid-listing and leave a partial or stray line.
 */
export function parsePidPpidRows(text) {
  const rows = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s*,\s*(\d+)$/)
    if (!m) continue
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]) })
  }
  return rows
}

/**
 * Walks a flat parent/child process table (as parsePidPpidRows returns) down from rootPid to every
 * descendant, returning the whole tree's PIDs (root included) as a Set, in discovery order via the
 * Set's own iteration. Cycle-safe (a row can never make a process its own ancestor on a real
 * process tree, but a stale or malformed snapshot could loop without a visited guard).
 */
export function descendantPids(rows, rootPid) {
  const byParent = new Map()
  for (const { pid, ppid } of rows) {
    if (!byParent.has(ppid)) byParent.set(ppid, [])
    byParent.get(ppid).push(pid)
  }
  const seen = new Set([rootPid])
  const queue = [rootPid]
  while (queue.length) {
    const pid = queue.shift()
    for (const child of byParent.get(pid) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      queue.push(child)
    }
  }
  return seen
}

/** The one summary line theater.mjs prints after setting a tree's priority. */
export function priorityReportLine(name, pidSet, rootPid) {
  const className = priorityClassName(name)
  const n = pidSet.size
  const childCount = n - 1
  return `PRIORITY ${name}: ${n} process${n === 1 ? '' : 'es'} (pid ${rootPid} and ${childCount} child${childCount === 1 ? '' : 'ren'}) set to ${className}`
}

/**
 * True for the app's own host process name (the Go server that owns the CDP port and launches the
 * WebView2 tree): hindsight.exe / hindsight-broadcast.exe, or the pre-rename installation-08*.exe.
 * Matches with or without a trailing ".exe" since Win32_Process.Name and ExecutablePath basenames
 * both appear in the wild depending on the caller's query.
 */
export function isHostProcessName(name) {
  return /^(hindsight|installation-08)(-broadcast)?(\.exe)?$/i.test(String(name ?? '').trim())
}

/**
 * Parses "pid,ppid,name" lines (as printed by a `Get-CimInstance Win32_Process | Select ProcessId,
 * ParentProcessId, Name` -> CSV-ish projection) into { pid, ppid, name } rows. Blank or malformed
 * lines are skipped, as in parsePidPpidRows.
 */
export function parsePidPpidNameRows(text) {
  const rows = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.match(/^(\d+),(\d+),(.*)$/)
    if (!m) continue
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), name: m[3].trim() })
  }
  return rows
}

/**
 * Walks UP the parent chain from startPid (as CDP's port owner, a WebView2 process, hands us) until
 * it finds the app's own host process (isHostProcessName), and returns that PID. Returns null when
 * the walk reaches a PID not in the table (or loops) without ever finding a host: either startPid
 * belongs to another program's WebView2 tree, or the table is stale. Cycle-safe.
 */
export function findHostPid(rows, startPid) {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  let cur = startPid
  const seen = new Set()
  while (byPid.has(cur) && !seen.has(cur)) {
    seen.add(cur)
    const row = byPid.get(cur)
    if (isHostProcessName(row.name)) return cur
    cur = row.ppid
  }
  return null
}

/**
 * Whether the app's page looks busy loading: `state` is window.__it3dState (or null/undefined when
 * CDP did not answer, which is treated as busy since a load in progress is one reason it would not
 * answer in time). A match whose stage is not "ready" is busy; any other route (or state with no
 * match stage) is not.
 */
export function isBusy(state) {
  if (!state) return true
  if (state.route !== 'match') return false
  return (state.match?.stage ?? null) !== 'ready'
}
