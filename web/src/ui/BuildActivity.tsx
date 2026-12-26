// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * BuildActivity — the header's "Building: Vacancy Forge layer · 2 queued" indicator, with a
 * small pulsing mark; the tooltip lists the queue. Hidden when nothing builds. At narrow
 * widths the queue count goes first, then the label shortens to "Building…" (broadcast.css).
 * A click opens the list, where a build with a stored match behind it (the server names it) can
 * be cancelled.
 */
import { useState } from 'react'
import type { MeshQuality } from '../lib/api/standalone'
import { cancelMap } from '../screens/mapBuilds'
import { useBuildActivity } from './buildActivityModel'

export function BuildActivity({ pollMs }: { pollMs?: { active: number; idle: number } }) {
  const view = useBuildActivity(pollMs?.active, pollMs?.idle)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  if (!view) return null
  return (
    <div className="bc-builds" title={view.title} data-testid="build-activity">
      <button type="button" className="bc-builds-trigger" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="bc-builds-mark" aria-hidden="true" />
      <span className="bc-builds-full">Building: {view.label}</span>
      <span className="bc-builds-short">Building…</span>
      {view.queued > 0 && <span className="bc-builds-queue">· {view.queued} queued</span>}
      </button>
      {open && <div className="bc-builds-menu">{view.jobs.map(job => {
        const id = job.matchId
        const quality: MeshQuality = job.key.endsWith('.high') ? 'high' : 'standard'
        return <div key={job.key}>{job.label}{id && <button type="button" onClick={() => void cancelMap(id, quality).catch(() => setError('Could not cancel build'))}>Cancel</button>}</div>
      })}{error && <div role="alert">{error}</div>}</div>}
    </div>
  )
}
