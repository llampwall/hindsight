// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { entryRuns, summarizeMultiDraw, type MultiDrawCallRecord } from './multiDrawCensus3d'

describe('entryRuns', () => {
  it('counts runs of equal ranges across zero entries, id runs and distinct ranges', () => {
    // entries: A A 0 A B B A ; ids 0 1 2 3 4 6 7
    const starts = [0, 0, 0, 0, 30, 30, 0]
    const counts = [9, 9, 0, 9, 6, 6, 9]
    const ids = [0, 1, 2, 3, 4, 6, 7]
    const r = entryRuns(starts, counts, 7, ids)
    expect(r.nonzero).toBe(6)
    expect(r.indices).toBe(9 * 4 + 6 * 2)
    expect(r.runs).toBe(3) // AAA (the zero skipped), BB, A
    // ids: 0,1 then 3 (2 was the zero) breaks; 4; 6 breaks (5 missing); 7
    expect(r.runsConsecutiveIds).toBe(5)
    expect(r.ranges).toBe(2)
  })

  it('reads only drawCount entries and handles a missing indirect map', () => {
    const r = entryRuns([0, 0, 5], [3, 3, 3], 2, null)
    expect(r.nonzero).toBe(2)
    expect(r.runs).toBe(1)
    expect(r.runsConsecutiveIds).toBeNull()
  })

  it('is all zero for a fully culled list', () => {
    const r = entryRuns([0, 0], [0, 0], 2, [0, 1])
    expect(r).toEqual({ nonzero: 0, indices: 0, runs: 0, runsConsecutiveIds: 0, ranges: 0 })
  })
})

describe('summarizeMultiDraw', () => {
  it('sums per (pass, batch) and per pass, most entries first', () => {
    const rec = (pass: string, batch: string, entries: number, nonzero: number, runs: number, ids: number | null): MultiDrawCallRecord => ({
      pass, batch, path: 'multi', entries, nonzero, indices: nonzero * 3, runs, runsConsecutiveIds: ids, ranges: runs, ms: 0.5,
    })
    const s = summarizeMultiDraw([rec('scene', 'plants', 100, 60, 10, 20), rec('shadow', 'plants', 100, 100, 12, 30), rec('scene', 'rocks', 5, 5, 1, null)], true, false)
    expect(s.extension).toBe(true)
    expect(s.calls).toBe(3)
    expect(s.entries).toBe(205)
    expect(s.nonzero).toBe(165)
    expect(s.runsConsecutiveIds).toBe(20 + 30 + 5) // unknown ids count as no grouping
    expect(s.passes[0].pass).toBe('scene')
    expect(s.passes[0].entries).toBe(105)
    expect(s.rows.find((r) => r.batch === 'rocks')?.runsConsecutiveIds).toBeNull()
    expect(s.ms).toBe(1.5)
  })
})
