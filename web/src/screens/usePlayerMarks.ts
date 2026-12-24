// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * usePlayerMarks — the timeline events for the scrub bar (`scrubMarks`) and the previous / next
 * step the `[` / `]` keys and the bar's buttons share: the events the marks filter checked
 * (`useTimelineMarks.events`), the selected player's kills, deaths and medals plus every checked
 * match kind. A step or a mark's click seeks to `MARK_LEAD_SECONDS` before the event and then
 * calls `onReach` with it and how it was reached (`ReachVia`: a mark's pick, a step, a tool);
 * whether the reach also frames it with the camera is the caller's (`useEventFollow.frameEventSpec`:
 * a step only seeks, a pick frames with Event follow checked, a tool's reach always frames).
 */
import { useCallback, type RefObject } from 'react'

import { framesPerSecond } from '../lib/replay/replayLogic'
import type { ReplayDocumentReady } from '../lib/replay/replayNormalize'
import { leadFrame, nextEvent, previousEvent, type PlayerEvent } from './scrubMarks'
import type { ReachVia } from './useEventFollow'

export interface UsePlayerMarksParams {
  doc: ReplayDocumentReady
  /** The events the marks filter checked, in time order. */
  events: readonly PlayerEvent[]
  frameRef: RefObject<number>
  /** Where a step counts from, when that is not the frame shown: a glide under way counts from its
   *  target, so quick presses walk on through the events. */
  heading?: () => number
  /** The seek, and how the event was reached (a tool's reach must land at once). */
  onSeek: (frame: number, via: ReachVia) => void
  /** Called with the event a step, a mark or a tool reached, and how, after the seek. */
  onReach?: (event: PlayerEvent, via: ReachVia) => void
}

export function usePlayerMarks(p: UsePlayerMarksParams): {
  events: readonly PlayerEvent[]
  stepEvent: (direction: -1 | 1) => void
  /** Seek to an event and hand it on; `via` defaults to a mark's pick. */
  reach: (event: PlayerEvent, via?: ReachVia) => void
} {
  const { doc, events, frameRef, heading, onSeek, onReach } = p
  const reach = useCallback((event: PlayerEvent, via: ReachVia = 'pick') => {
    onSeek(leadFrame(event.ms, framesPerSecond(doc), doc.frameCount), via)
    onReach?.(event, via)
  }, [doc, onSeek, onReach])
  const stepEvent = useCallback(
    (direction: -1 | 1) => {
      const fps = framesPerSecond(doc)
      const frame = heading?.() ?? frameRef.current ?? 0
      const target = direction > 0 ? nextEvent(events, frame, fps, doc.frameCount) : previousEvent(events, frame, fps, doc.frameCount)
      if (target) reach(target, 'step')
    },
    [doc, events, frameRef, heading, reach],
  )
  return { events, stepEvent, reach }
}
