// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// framesLib.test.mjs — node --test tools/perf-probes/framesLib.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeSegment,
  analyzeWindow,
  defaultSegments,
  parseSegment,
  pairVerdicts,
  scoredRows,
  windowUnfit,
} from './framesLib.mjs'

/** A fake record: `n` rows, film 0..n-1, the given columns (the rest blank). */
function recOf(n, cols = {}) {
  const film = Array.from({ length: n }, (_, i) => i)
  const zeros = Array(n).fill(0)
  return {
    meta: { label: 'w' },
    frames: n,
    columns: {
      film,
      gap: [null, ...Array(n - 1).fill(10)],
      newPrograms: zeros,
      seeked: zeros,
      metered: zeros,
      script: Array(n).fill(5),
      ...cols,
    },
  }
}

test('parseSegment reads name:from:until and rejects malformed segments', () => {
  assert.deepEqual(parseSegment('fight:970:1138'), { name: 'fight', from: 970, until: 1138 })
  assert.deepEqual(parseSegment('a:1.5:2.5'), { name: 'a', from: 1.5, until: 2.5 })
  assert.throws(() => parseSegment('fight:1138:970'), /until must be after from/)
  assert.throws(() => parseSegment('fight:970'), /expected name:from:until/)
  assert.throws(() => parseSegment('a:b:c'), /expected name:from:until/)
})

test('defaultSegments covers the whole record', () => {
  const rec = recOf(5)
  const [seg] = defaultSegments(rec)
  assert.equal(seg.name, 'all')
  assert.equal(seg.from, 0)
  assert.ok(seg.until > 4)
  // A record without a film column still gets a whole-record segment.
  const [fallback] = defaultSegments({ frames: 0, columns: {} })
  assert.equal(fallback.from, -Infinity)
  assert.equal(fallback.until, Infinity)
})

test('the row rule: a row whose successor falls outside the segment is not scored, gap[i+1] is the gap, newPrograms and seeked rows are skipped', () => {
  const rec = recOf(6, { gap: [null, 5, 7, 9, 11, 13] })
  const seg = { name: 's', from: 2, until: 5 }
  // Rows 2 (film 2,3) and 3 (film 3,4) are inside; row 4's successor (film 5) is outside; row 1's
  // film is below; row 5 has no successor. The scored gaps are gap[3] and gap[4].
  const rows = scoredRows(rec, seg)
  assert.deepEqual(rows.map((r) => r.i), [2, 3])
  assert.deepEqual(rows.map((r) => r.gap), [9, 11])
  assert.deepEqual(rows.map((r) => r.film), [2, 3])
  const s = analyzeSegment(rec, seg)
  assert.equal(s.scored, 2)
  assert.equal(s.firstFilm, 2)
  assert.equal(s.lastFilm, 3)
  // The mean scored gap is 10 (not gap[i]'s 7 and 9): fps is 1000 / mean scored gap.
  assert.equal(s.fps, 100)
  assert.deepEqual(s.gap, { p50: 9, p95: 11, p99: 11 })
  // A newPrograms row is not a timing sample; a seeked row is skipped too.
  const linked = recOf(6, { gap: [null, 5, 7, 9, 11, 13], newPrograms: [0, 0, 1, 0, 0, 0] })
  assert.deepEqual(scoredRows(linked, seg).map((r) => r.i), [3])
  const seeked = recOf(6, { gap: [null, 5, 7, 9, 11, 13], seeked: [0, 0, 1, 0, 0, 0] })
  assert.deepEqual(scoredRows(seeked, seg).map((r) => r.i), [3])
})

test('the metered groups split the scored rows: metered, right after a metered one, and plain', () => {
  // Rows 0..4 are scored (film 0..5, segment [0, 7)). metered on rows 1, 2 and 4: row 2 follows a
  // metered row but is metered itself (the groups stay disjoint), row 3 follows a metered row,
  // row 0 is plain. Scored gaps: row i carries gap[i+1] = 10 * (i + 1).
  const rec = recOf(6, { metered: [0, 1, 1, 0, 1, 0], gap: [null, 10, 20, 30, 40, 50] })
  const s = analyzeSegment(rec, { name: 'all', from: 0, until: 7 })
  assert.equal(s.scored, 5)
  assert.deepEqual(s.metered, { count: 3, gapMean: 33.33, lateShare: 66.67, autoExposureGpuP50: null })
  assert.deepEqual(s.afterMetered, { count: 1, gapMean: 40, lateShare: 100 })
  assert.deepEqual(s.plain, { count: 1, gapMean: 10, lateShare: 0 })
})

test('long gaps and the scope paint sums: gaps over 33.33 ms counted, scope columns summed over scored rows, absent columns read 0', () => {
  // Rows 0..4 scored; row i carries gap[i+1].
  const rec = recOf(6, {
    gap: [null, 10, 34, 40, 33.3, 50],
    hudScopeMs: [0, 6, 2, 0, 12, 99],
    scopeReadMs: [0, 4, 1, 0, 8, 99],
    'up.scope.ms': [0, 1, 0, 0, 1, 99],
    'up.scope.px': [0, 2e6, 0, 0, 2e6, 99],
    scopeHold: [0, 0, 0, 0, 0, 0],
  })
  const s = analyzeSegment(rec, { name: 'all', from: 0, until: 7 })
  assert.equal(s.scored, 5)
  assert.equal(s.longGaps, 3) // 34, 40, 50 (33.3 is not over 33.33)
  assert.equal(s.scope.paintMs, 20) // row 5 is not scored
  assert.equal(s.scope.bigPaints, 2)
  assert.equal(s.scope.readMs, 13)
  assert.equal(s.scope.encodeMs, 0)
  assert.equal(s.scope.uploadMs, 2)
  assert.equal(s.scope.uploadMpx, 4)
  assert.equal(s.scope.held, false)
})

test('pairVerdicts: median delta, the direction count (fps higher is better) and the A/A spread', () => {
  const mk = (name, fps, gapP50) => ({
    name,
    segments: [{
      segment: { name: 'all' },
      fps,
      gap: { p50: gapP50, p95: null, p99: null },
      lateShare: null,
      worstLateStreak: 0,
      script: { p50: null, p95: null, p99: null },
      mainHud: { mean: null, p50: null, p95: null },
      gpu: { mean: null, p50: null },
    }],
  })
  const windows = [
    mk('00-p0-A', 60, 16.7),
    mk('01-p0-B', 61, 16.4),
    mk('02-aa0-A', 60, 16.7),
    mk('03-aa0-A2', 59, 17.0),
    mk('stray', 70, 12), // no pair label: ignored
  ]
  const v = pairVerdicts(windows, 'all')
  assert.equal(v.pairs.length, 1)
  assert.equal(v.pairs[0].pair, 'p0')
  assert.equal(v.pairs[0].fps, 1)
  assert.equal(v.pairs[0]['gap p50'], -0.3)
  assert.equal(v.aa.length, 1)
  assert.equal(v.verdict.fps.median, 1)
  assert.equal(v.verdict.fps.better, 1) // B's fps is higher: B better
  assert.equal(v.verdict.fps.worse, 0)
  assert.equal(v.verdict.fps.pairs, 1)
  assert.equal(v.verdict.fps.aaSpread, 1) // |59 - 60|
  assert.equal(v.verdict['gap p50'].median, -0.3)
  assert.equal(v.verdict['gap p50'].better, 1) // B's gap is lower: B better
  assert.equal(v.verdict['gap p50'].aaSpread, 0.3)
  // A segment no window has: nothing to pair.
  const empty = pairVerdicts(windows, 'fight')
  assert.equal(empty.pairs.length, 0)
  assert.equal(empty.aa.length, 0)
  assert.equal(v.inconclusive, false)
})

test('pairVerdicts drops a disturbed or GPU-unknown window with its pair or control, and says inconclusive', () => {
  const mk = (name, fps, load) => ({ name, segments: [{ segment: { name: 'all' }, fps, gap: { p50: 16, p95: null }, lateShare: null, worstLateStreak: 0, script: { p50: null }, mainHud: { mean: null, p50: null, p95: null }, gpu: { mean: null, p50: null }, load }] })
  const clean = 'other load 0.5 cores (x 0.1); other gpu (9 samples, sum 3.1%) dwm 2.9%'
  const windows = [
    mk('00-aa0-A', 60, clean),
    mk('01-aa0-A2', 61, 'other load 0.5 cores; other gpu (9 samples, sum 11.1%) dwm 6.0%, Ribbons 5.1% DISTURBED(gpu)'),
    mk('02-p0-A', 60, clean),
    mk('03-p0-B', 62, clean),
    mk('04-p1-B', 63, 'other load 0.5 cores; other gpu (0 samples, sum 0%) '),
    mk('05-p1-A', 60, clean),
  ]
  const v = pairVerdicts(windows, 'all')
  assert.deepEqual(v.pairs.map((p) => p.pair), ['p0'])
  assert.equal(v.aa.length, 0)
  assert.equal(v.verdict.fps.pairs, 1)
  assert.equal(v.inconclusive, true)
  assert.deepEqual(v.dropped.map((d) => [d.window, d.why]), [['01-aa0-A2', 'disturbed'], ['04-p1-B', 'gpu unknown']])
  assert.equal(windowUnfit(clean), null)
  assert.equal(windowUnfit('other load 0.6 cores; other gpu (9 samples) dwm 5.9%, Ribbons 5.1%, System 0.1%'), 'screensaver')
  assert.equal(windowUnfit(null), null)
})

test('analyzeWindow scores every segment and keeps the label and meta', () => {
  const rec = recOf(6, { gap: [null, 5, 7, 9, 11, 13] })
  rec.meta = { label: 'lbl', adapter: 'x', untilFilm: 4 }
  const w = analyzeWindow(rec, '00-p0-A', { segments: [{ name: 'fight', from: 2, until: 5 }, { name: 'post', from: 4, until: 6 }] })
  assert.equal(w.label, 'lbl')
  assert.equal(w.meta.untilFilm, 4)
  assert.deepEqual(w.segments.map((s) => s.segment.name), ['fight', 'post'])
  assert.equal(w.segments[0].scored, 2)
  assert.equal(w.segments[1].scored, 1) // only row 4 (film 4,5)
  // With no segments: one whole-record segment.
  const whole = analyzeWindow(rec, 'w')
  assert.equal(whole.segments.length, 1)
  assert.equal(whole.segments[0].segment.name, 'all')
  assert.equal(whole.segments[0].scored, 5)
})