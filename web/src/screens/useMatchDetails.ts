// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useMatchDetails — a large match store copied in or moved is listed at once, and the server reads
 * the rows' details (mode, playlist, score) from the match folders in the background, which takes
 * minutes on a hard drive. While it does, this asks how far that is, has the page fetch its list
 * again every so often so the rows fill in from the top, and once more when it is done.
 */
import { useEffect, useRef, useState } from 'react'

import { fetchMatchDetails, waitFor, type IndexingProgress } from '../lib/api/standalone'

/** How often the progress is asked for, and how often the list is fetched again meanwhile. */
export const DETAILS_POLL_MS = 1000
export const DETAILS_REFRESH_MS = 15000

/** `listed`: the page has its list. `refresh` fetches the list again, keeping the one on screen
 *  until the new one is there. Returns the progress while the server reads, else null. */
export function useMatchDetails(listed: boolean, refresh: () => void): IndexingProgress | null {
  const [progress, setProgress] = useState<IndexingProgress | null>(null)
  const latest = useRef(refresh)
  latest.current = refresh
  useEffect(() => {
    if (!listed) return
    const controller = new AbortController()
    const { signal } = controller
    void (async () => {
      let since = Date.now()
      for (let read = false; ; read = true) {
        const p = await fetchMatchDetails(signal)
        if (!p.running) {
          setProgress(null)
          if (read) latest.current()
          return
        }
        setProgress(p)
        if (Date.now() - since >= DETAILS_REFRESH_MS) {
          since = Date.now()
          latest.current()
        }
        await waitFor(DETAILS_POLL_MS, signal)
      }
    })().catch(() => {
      if (!signal.aborted) setProgress(null)
    })
    return () => {
      controller.abort()
      setProgress(null)
    }
  }, [listed])
  return progress
}
