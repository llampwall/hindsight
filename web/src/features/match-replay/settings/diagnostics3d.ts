// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * diagnostics3d.ts — THE DIAGNOSTICS SWITCH, as the page sees it (the server owns it:
 * serve_diagnostics.go). With it on, every 3D load reports itself (`loadProfile3d`) and every
 * freeze in a film is recorded (`freezeWatch3d`); off (the default, so a shipped build), neither
 * exists: no observers, no posts, no sampling.
 *
 * Read once from `GET /api/diagnostics` and kept; the drawer's toggle sets it
 * (`PUT /api/diagnostics`) and everyone listening hears the change.
 */
import { useEffect, useState } from 'react'

import { serverUrl } from '@/lib/api/client'

export interface DiagnosticsState {
  enabled: boolean
  /** setting: the drawer's toggle; env: the machine's variable (`env`); default: off. */
  source: 'setting' | 'env' | 'default'
  env: string
}

const OFF: DiagnosticsState = { enabled: false, source: 'default', env: 'IT3D_DIAGNOSTICS' }

let current: DiagnosticsState | null = null
let pending: Promise<DiagnosticsState> | null = null
const listeners = new Set<(s: DiagnosticsState) => void>()

function settle(s: DiagnosticsState): DiagnosticsState {
  current = s
  for (const fn of listeners) fn(s)
  return s
}

async function readJson(r: Response): Promise<DiagnosticsState> {
  if (!r.ok) return OFF
  const s = (await r.json()) as Partial<DiagnosticsState>
  return { ...OFF, ...s, enabled: s.enabled === true }
}

/** diagnostics: the switch's state (asked of the server once; off when it cannot answer). */
export function diagnostics(): Promise<DiagnosticsState> {
  if (current) return Promise.resolve(current)
  pending ??= fetch(serverUrl('/api/diagnostics')).then(readJson).catch(() => OFF).then(settle)
  return pending
}

/** setDiagnostics: the drawer's choice; null goes back to the machine's default. */
export async function setDiagnostics(enabled: boolean | null): Promise<DiagnosticsState> {
  try {
    const r = await fetch(serverUrl('/api/diagnostics'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) })
    return settle(await readJson(r))
  } catch {
    return current ?? OFF
  }
}

/** onDiagnostics calls `fn` at each change; the returned function stops it. */
export function onDiagnostics(fn: (s: DiagnosticsState) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** useDiagnostics: the state (null until known) and a setter, for the drawer. */
export function useDiagnostics(): [DiagnosticsState | null, (enabled: boolean) => void] {
  const [state, setState] = useState<DiagnosticsState | null>(current)
  useEffect(() => {
    let live = true
    void diagnostics().then((s) => { if (live) setState(s) })
    const stop = onDiagnostics((s) => setState(s))
    return () => { live = false; stop() }
  }, [])
  return [state, (enabled: boolean) => { void setDiagnostics(enabled) }]
}

/**
 * whileDiagnostics runs `start` while the switch is on (now or later) and its returned stop when
 * it goes off or `whileDiagnostics`' own stop runs.
 */
export function whileDiagnostics(start: () => () => void): () => void {
  let stop: (() => void) | null = null
  let live = true
  const apply = (s: DiagnosticsState) => {
    if (!live) return
    if (s.enabled && !stop) stop = start()
    else if (!s.enabled && stop) { stop(); stop = null }
  }
  void diagnostics().then(apply)
  const unlisten = onDiagnostics(apply)
  return () => {
    live = false
    unlisten()
    stop?.()
    stop = null
  }
}

/** Test seam: forget the state (or set it). */
export function resetDiagnosticsForTests(s: DiagnosticsState | null = null): void {
  current = s
  pending = null
  listeners.clear()
}
