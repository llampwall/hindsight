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
