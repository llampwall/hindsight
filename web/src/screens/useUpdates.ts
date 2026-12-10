// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useUpdates — both update checks for the top bar's update line and its dialog, in one hook
 * (cmd/infinite-theater-3d/update_check.go and self_update.go):
 *
 *   GET  /api/update             the public release check (version, page, release notes)
 *   GET  /api/update/self        the in-place update channel (available, apply progress)
 *   POST /api/update/check       ask both again now (the server answers its cache when the last
 *                                check is under 5 minutes old)
 *   POST /api/update/self/apply  download and install the channel's update
 *
 * Both are asked on mount, then every few seconds until the server says its checks have run
 * (capped at about 2 minutes), so a page opened before the server's startup check finished still
 * gets the answer. While an update is being applied the channel is asked every second for its
 * progress. The home screen and the match library both use it; the match library calls
 * `recheck()` on open.
 */
import { serverUrl } from '@/lib/api/client'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { SelfUpdateState } from './useSelfUpdate'

/** The public release check's answer (`GET /api/update`). */
export interface ReleaseState {
  current: string
  latest: string
  url: string
  newer: boolean
  checked: boolean
  error?: string
  /** The release's title and its notes (markdown). */
  name?: string
  notes?: string
}

/** How often the checks are asked while the server's first check has not run. */
export const WAIT_POLL_MS = 5_000
/** How long the page keeps asking for the server's first check. */
export const WAIT_CAP_MS = 120_000

const BUSY = new Set(['downloading', 'installing', 'restarting'])

/** Whether the server's checks are still to answer: the release check has neither a result nor
 *  an error, or the channel is on and has not checked yet. Null states (no answer yet) count as
 *  waiting. */
export function checksPending(release: ReleaseState | null, self: SelfUpdateState | null): boolean {
  const releaseSettled = release !== null && (release.checked || !!release.error)
  const selfSettled = self !== null && (!self.enabled || self.checked === true)
  return !releaseSettled || !selfSettled
}

/** Whether to ask again after `elapsedMs` since mount. */
export function keepWaiting(release: ReleaseState | null, self: SelfUpdateState | null, elapsedMs: number): boolean {
  return elapsedMs < WAIT_CAP_MS && checksPending(release, self)
}

/** The update the top bar and the dialog offer, or null when there is none. `inPlace` is true
 *  when the channel has it (the dialog's Update now); otherwise the release page is the way. */
export interface UpdateOffer {
  version: string
  inPlace: boolean
  /** The release page (or the channel's download link when there is no release page). */
  url?: string
  /** The release's notes (markdown); else the channel's one-line notes. */
  notes?: string
  title?: string
}

export function updateOffer(release: ReleaseState | null, self: SelfUpdateState | null): UpdateOffer | null {
  const releaseNewer = !!release && release.newer && !!release.latest && !!release.url
  if (self && self.enabled && self.available && self.version) {
    // The release notes belong to the channel's update only when they name the same version.
    const sameRelease = releaseNewer && release!.latest === self.version
    return {
      version: self.version,
      inPlace: true,
      url: releaseNewer ? release!.url : self.download,
      notes: sameRelease && release!.notes ? release!.notes : self.notes,
      title: sameRelease ? release!.name : undefined,
    }
  }
  if (releaseNewer) {
    return { version: release!.latest, inPlace: false, url: release!.url, notes: release!.notes, title: release!.name }
  }
  return null
}

export interface Updates {
  release: ReleaseState | null
  self: SelfUpdateState | null
  /** Ask both checks again now (POST /api/update/check). */
  recheck: () => void
  /** Download and install the channel's update. */
  apply: () => void
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  try {
    const res = await fetch(url, init)
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    // No server, an old server without the route, or an abort: no update line.
    return null
  }
}

export function useUpdates(): Updates {
  const [release, setRelease] = useState<ReleaseState | null>(null)
  const [self, setSelf] = useState<SelfUpdateState | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const askSelf = useCallback(async () => {
    const s = await getJson<SelfUpdateState>(serverUrl('/api/update/self'))
    if (s && mounted.current) setSelf(s)
  }, [])

  const askBoth = useCallback(async () => {
    const [r, s] = await Promise.all([getJson<ReleaseState>(serverUrl('/api/update')), getJson<SelfUpdateState>(serverUrl('/api/update/self'))])
    if (!mounted.current) return { r: null, s: null }
    if (r) setRelease(r)
    if (s) setSelf(s)
    return { r, s }
  }, [])

  // On mount, and again every few seconds until the server's checks have run (or the cap).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const started = Date.now()
    const round = async () => {
      const { r, s } = await askBoth()
      if (stopped) return
      if (keepWaiting(r, s, Date.now() - started)) timer = setTimeout(() => void round(), WAIT_POLL_MS)
    }
    void round()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }, [askBoth])

  const recheck = useCallback(() => {
    void (async () => {
      const ans = await getJson<{ release?: ReleaseState; self?: SelfUpdateState }>(serverUrl('/api/update/check'), { method: 'POST' })
      if (!ans || !mounted.current) return
      if (ans.release) setRelease(ans.release)
      if (ans.self) setSelf(ans.self)
    })()
  }, [])

  // Every second while an update is being applied (download progress).
  const busy = self !== null && BUSY.has(self.phase)
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => void askSelf(), 1000)
    return () => clearInterval(timer)
  }, [busy, askSelf])

  const apply = useCallback(() => {
    setSelf((s) => (s ? { ...s, phase: 'downloading', done: 0, total: 0, error: undefined } : s))
    void (async () => {
      try {
        const res = await fetch(serverUrl('/api/update/self/apply'), { method: 'POST' })
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string }
          setSelf((s) => (s ? { ...s, phase: 'failed', error: body.error ?? `status ${res.status}` } : s))
          return
        }
        await askSelf()
      } catch (e: unknown) {
        setSelf((s) => (s ? { ...s, phase: 'failed', error: e instanceof Error ? e.message : String(e) } : s))
      }
    })()
  }, [askSelf])

  return { release, self, recheck, apply }
}
