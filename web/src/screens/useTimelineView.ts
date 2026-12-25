// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useTimelineView — which timeline the transport shows: the marks lane (the default) or the team
 * lanes. The choice is kept on this machine.
 */
import { useCallback, useState } from 'react'

export type TimelineView = 'marks' | 'teams'

export const TIMELINE_VIEW_KEY = 'it3d.timeline.view.v1'

function readView(): TimelineView {
  try {
    return localStorage.getItem(TIMELINE_VIEW_KEY) === 'teams' ? 'teams' : 'marks'
  } catch {
    return 'marks'
  }
}

export function useTimelineView(): [TimelineView, (view: TimelineView) => void] {
  const [view, setView] = useState(readView)
  const set = useCallback((next: TimelineView) => {
    setView(next)
    try { localStorage.setItem(TIMELINE_VIEW_KEY, next) } catch { /* not kept */ }
  }, [])
  return [view, set]
}
