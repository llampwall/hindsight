// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hostSystem.ts — THE MACHINE'S NVIDIA DRIVER, as the page sees it (the host reads it:
 * cmd/infinite-theater-3d/system_info.go, `GET /api/system`). `nvidiaDriverOld` is true when the
 * oldest NVIDIA driver is older than the one the app is measured good on (621.47,
 * docs/DRIVERS.md); null with no NVIDIA adapter, an unreadable driver, or a host that cannot answer.
 * Read once and kept, like the diagnostics switch (diagnostics3d.ts).
 */
import { useEffect, useState } from 'react'

import { serverUrl } from '@/lib/api/client'

export interface HostDriver {
  nvidiaDriver: string
  nvidiaDriverOld: boolean | null
}

const UNKNOWN: HostDriver = { nvidiaDriver: '', nvidiaDriverOld: null }

let current: HostDriver | null = null
let pending: Promise<HostDriver> | null = null

async function readJson(r: Response): Promise<HostDriver> {
  if (!r.ok) return UNKNOWN
  const s = (await r.json()) as Partial<HostDriver>
  return {
    nvidiaDriver: typeof s.nvidiaDriver === 'string' ? s.nvidiaDriver : '',
    nvidiaDriverOld: typeof s.nvidiaDriverOld === 'boolean' ? s.nvidiaDriverOld : null,
  }
}

/** hostDriver: the host's answer (asked once; unknown when it cannot answer). */
export function hostDriver(): Promise<HostDriver> {
  if (current) return Promise.resolve(current)
  pending ??= Promise.resolve()
    .then(() => fetch(serverUrl('/api/system')))
    .then(readJson)
    .catch(() => UNKNOWN)
    .then((s) => (current = s))
  return pending
}

/** useHostDriver: the host's answer, null until known. */
export function useHostDriver(): HostDriver | null {
  const [state, setState] = useState<HostDriver | null>(current)
  useEffect(() => {
    let live = true
    void hostDriver().then((s) => { if (live) setState(s) })
    return () => { live = false }
  }, [])
  return state
}

/** Test seam: forget the answer (or set it). */
export function resetHostDriverForTests(s: HostDriver | null = null): void {
  current = s
  pending = null
}
