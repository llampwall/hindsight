// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// procs.mjs — every running Hindsight app on this PC, read in ONE hidden pwsh call (windowsHide:
// a child console never shows): the process table (pid, parent, name), each app host's exe,
// start time and priority class, and the TCP ports listening. `who` and `state` read it.
//
// An app is its HOST process (hindsight.exe, hindsight-broadcast.exe, or the pre-rename
// installation-08.exe: priorityLib's isHostProcessName) and its WebView2 tree. The host itself
// listens on the app server's port; a WebView2 child listens on the CDP port (the dev port), so a
// port is the CDP port when a descendant owns it, the server's when the host does.
import { spawnSync } from 'node:child_process'
import { descendantPids, isHostProcessName } from '../priorityLib.mjs'

const SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$all = Get-CimInstance Win32_Process',
  "$procs = @($all | ForEach-Object { ,@([int]$_.ProcessId, [int]$_.ParentProcessId, [string]$_.Name) })",
  "$hosts = @($all | Where-Object { $_.Name -match '^(hindsight|installation-08)(-broadcast)?\\.exe$' } | ForEach-Object { $g = Get-Process -Id $_.ProcessId; [pscustomobject]@{ pid = [int]$_.ProcessId; exe = [string]$_.ExecutablePath; start = $_.CreationDate.ToString('o'); priority = [string]$g.PriorityClass } })",
  '$listens = @(Get-NetTCPConnection -State Listen | ForEach-Object { ,@([int]$_.LocalPort, [int]$_.OwningProcess) })',
  '[pscustomobject]@{ procs = $procs; hosts = $hosts; listens = $listens } | ConvertTo-Json -Compress -Depth 4',
].join('; ')

/** The raw read: { procs: [{pid, ppid, name}], hosts: [{pid, exe, start, priority}], listens: [{port, pid}] }, or { error }. */
export function readProcesses() {
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0 || !r.stdout?.trim()) return { error: `the process read failed (pwsh exit ${r.status}${r.error ? `: ${r.error.message}` : ''})` }
  try {
    const v = JSON.parse(r.stdout)
    return {
      procs: (v.procs ?? []).map(([pid, ppid, name]) => ({ pid, ppid, name })),
      hosts: v.hosts ?? [],
      listens: (v.listens ?? []).map(([port, pid]) => ({ port, pid })),
    }
  } catch (e) {
    return { error: `the process read gave no JSON (${e.message})` }
  }
}

/**
 * Each app from a read: { pid, exe, start, priority, children, serverPorts, devPorts } (pure).
 * `children` counts the host's descendants; the ports are unique and sorted.
 */
export function appsOf(read) {
  const out = []
  for (const h of read.hosts ?? []) {
    const tree = descendantPids(read.procs ?? [], h.pid)
    const own = (pred) => [...new Set((read.listens ?? []).filter(pred).map((l) => l.port))].sort((a, b) => a - b)
    out.push({
      pid: h.pid,
      exe: h.exe || '-',
      start: h.start || null,
      priority: h.priority || '-',
      children: tree.size - 1,
      serverPorts: own((l) => l.pid === h.pid),
      devPorts: own((l) => l.pid !== h.pid && tree.has(l.pid)),
    })
  }
  return out.sort((a, b) => String(a.start).localeCompare(String(b.start)))
}

/** The app whose tree listens on CDP <port> (its host's row from appsOf), or null. */
export function appOnPort(apps, port) {
  return apps.find((a) => a.devPorts.includes(Number(port))) ?? null
}

export { isHostProcessName }
