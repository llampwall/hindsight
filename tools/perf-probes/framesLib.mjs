// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// framesLib.mjs — the pure computation behind frames-analyze.mjs (docs/FRAME-RATE.md, decision rule):
// a raw frame record (frameRecord3d) scored per film segment, and the A/B folder's pair verdicts.
//
// A segment is a half-open film-frame range [from, until). A row i of a record is SCORED for a
// segment only when BOTH film[i] and film[i+1] are inside it, row i linked no shader (`newPrograms`)
// and was not a seek frame; the row's delivery gap is `gap[i+1]`, the time until the NEXT frame began
// (the cost of frame i's work), and the attribution columns (script, HUD, readback, gpu, cpu, calls,
// tris, metered) come from row i. Callback gaps are a proxy for presentation: they say when the
// page's frame began, not when it reached the screen.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** A frame is late when its delivery gap came more than this many refreshes after the previous one. */
export const LATE_REFRESHES = 2.5
export const DEFAULT_REFRESH_HZ = 120

export const q = (xs, p) => {
  const s = xs.filter((x) => x !== null && x !== undefined && Number.isFinite(x)).sort((a, b) => a - b)
  if (s.length === 0) return null
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))
  return s[i]
}
export const mean = (xs) => {
  const s = xs.filter((x) => x !== null && x !== undefined && Number.isFinite(x))
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : null
}
export const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100)

/** parseSegment: 'name:from:until' (film frames, half-open). The name may not contain a colon. */
export function parseSegment(text) {
  const m = /^([^:]+):(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)$/.exec(String(text))
  if (!m) throw new Error(`segment "${text}": expected name:from:until`)
  const from = Number(m[2])
  const until = Number(m[3])
  if (!(until > from)) throw new Error(`segment "${text}": until must be after from`)
  return { name: m[1], from, until }
}

/** defaultSegments: with no --segment, one segment covering the whole record. */
export function defaultSegments(rec) {
  const film = rec.columns?.film ?? []
  let from = Infinity
  let until = -Infinity
  for (const f of film) {
    if (f === null || f === undefined || !Number.isFinite(f)) continue
    from = Math.min(from, f)
    until = Math.max(until, f)
  }
  if (!Number.isFinite(from)) return [{ name: 'all', from: -Infinity, until: Infinity }]
  return [{ name: 'all', from, until: until + 1 }]
}

/** inSegment: a film frame inside the half-open [from, until). */
const inSegment = (f, s) => f !== null && f !== undefined && Number.isFinite(f) && f >= s.from && f < s.until

/**
 * scoredRows: the record's rows scored for one segment (the row rule above), each with its
 * delivery gap (`gap[i+1]`), its film frame and its row index.
 */
export function scoredRows(rec, segment) {
  const c = rec.columns ?? {}
  const n = rec.frames ?? 0
  const film = c.film ?? []
  const out = []
  for (let i = 0; i + 1 < n; i++) {
    if (!inSegment(film[i], segment) || !inSegment(film[i + 1], segment)) continue
    if ((c.newPrograms?.[i] ?? 0) > 0) continue
    if ((c.seeked?.[i] ?? 0) === 1) continue
    const gap = c.gap?.[i + 1]
    if (gap === null || gap === undefined || !Number.isFinite(gap)) continue
    out.push({ i, film: film[i], gap })
  }
  return out
}

/** A gap over this is a long one (two 60 Hz frames): the scope hitch's count (Round 5 step 1). */
export const LONG_GAP_MS = 1000 / 30
/** A scope paint over this is a big one (FRAME-RATE.md Round 5 step 1: every such interval was late). */
export const SCOPE_BIG_PAINT_MS = 5

const sumCol = (c, k, rows) => rows.reduce((a, r) => a + (Number.isFinite(c[k]?.[r.i]) ? c[k][r.i] : 0), 0)

const hudMs = (c, i) => (c.hudShieldMs?.[i] ?? 0) + (c.hudReticleMs?.[i] ?? 0) + (c.hudScopeMs?.[i] ?? 0)

/**
 * analyzeSegment: one window's record scored for one segment. `opts`: refreshHz, loadLine.
 */
export function analyzeSegment(rec, segment, opts = {}) {
  const refreshHz = opts.refreshHz ?? DEFAULT_REFRESH_HZ
  const refreshMs = 1000 / refreshHz
  const lateMs = LATE_REFRESHES * refreshMs
  const c = rec.columns ?? {}
  const rows = scoredRows(rec, segment)
  const gaps = rows.map((r) => r.gap)
  const meanGap = mean(gaps)
  let late = 0
  let streak = 0
  let worstStreak = 0
  let missed = 0
  let long = 0
  for (const g of gaps) {
    if (g > LONG_GAP_MS) long++
    if (g > lateMs) {
      late++
      streak++
      worstStreak = Math.max(worstStreak, streak)
    } else streak = 0
    // Refreshes this frame missed beyond the two a 60 fps frame may take.
    missed += Math.max(0, Math.round(g / refreshMs) - 2)
  }
  const mainHud = rows.map((r) => (c.script?.[r.i] === null || c.script?.[r.i] === undefined ? null : c.script[r.i] + hudMs(c, r.i)))
  const gpuVals = rows.map((r) => c.gpu?.[r.i] ?? null)
  const timed = gpuVals.filter((x) => x !== null && Number.isFinite(x))
  // Metered frames, the scored row right after a metered one, and the rest (disjoint).
  const groups = { metered: [], afterMetered: [], plain: [] }
  for (const r of rows) {
    if ((c.metered?.[r.i] ?? 0) === 1) groups.metered.push(r)
    else if ((c.metered?.[r.i - 1] ?? 0) === 1) groups.afterMetered.push(r)
    else groups.plain.push(r)
  }
  const group = (rs) => ({
    count: rs.length,
    gapMean: rs.length ? r2(mean(rs.map((r) => r.gap))) : null,
    lateShare: rs.length ? r2((100 * rs.filter((r) => r.gap > lateMs).length) / rs.length) : null,
  })
  const passes = Object.keys(c).filter((k) => k.startsWith('gpu.')).map((k) => k.slice(4))
  const passCol = (k) => rows.map((r) => c[k]?.[r.i] ?? null)
  const gpuPass = Object.fromEntries(passes.map((p) => [p, r2(q(passCol(`gpu.${p}`), 0.5))]).filter(([, v]) => v !== null && v > 0.05))
  const cpuPass = Object.fromEntries(passes.map((p) => [p, r2(q(passCol(`cpu.${p}`), 0.5))]).filter(([, v]) => v !== null && v > 0.05))
  return {
    segment: { ...segment },
    scored: rows.length,
    firstFilm: rows.length ? rows[0].film : null,
    lastFilm: rows.length ? rows[rows.length - 1].film : null,
    fps: meanGap !== null && meanGap > 0 ? r2(1000 / meanGap) : null,
    gap: { p50: r2(q(gaps, 0.5)), p95: r2(q(gaps, 0.95)), p99: r2(q(gaps, 0.99)) },
    lateShare: rows.length ? r2((100 * late) / rows.length) : null,
    longGaps: long,
    worstLateStreak: worstStreak,
    missedRefreshes: missed,
    script: { p50: r2(q(rows.map((r) => c.script?.[r.i] ?? null), 0.5)), p95: r2(q(rows.map((r) => c.script?.[r.i] ?? null), 0.95)), p99: r2(q(rows.map((r) => c.script?.[r.i] ?? null), 0.99)) },
    mainHud: { mean: r2(mean(mainHud)), p50: r2(q(mainHud, 0.5)), p95: r2(q(mainHud, 0.95)) },
    hud: {
      msPerFrame: r2(mean(rows.map((r) => hudMs(c, r.i)))),
      p99: r2(q(rows.map((r) => hudMs(c, r.i)), 0.99)),
      shieldPaints: rows.reduce((a, r) => a + (c.hudShieldN?.[r.i] ?? 0), 0),
      shieldDone: rows.reduce((a, r) => a + (c.hudShieldDone?.[r.i] ?? 0), 0),
      shieldBehind: rows.reduce((a, r) => a + (c.hudShieldBehind?.[r.i] ?? 0), 0),
      reticlePaints: rows.reduce((a, r) => a + (c.hudReticleN?.[r.i] ?? 0), 0),
      scopePaints: rows.reduce((a, r) => a + (c.hudScopeN?.[r.i] ?? 0), 0),
      held: rows.some((r) => c.hudHold?.[r.i] === 1),
    },
    // The scope screen's paint, summed over the scored rows (Round 5 step 1): the whole paint, its
    // light layer's read, encode, write and draw, the light box's pixels, and the uploads of the
    // scope's canvases (`up.scope.*`, recorded only by the Round 5 build); 0 where a column is absent.
    scope: {
      held: rows.some((r) => c.scopeHold?.[r.i] === 1),
      paintMs: r2(sumCol(c, 'hudScopeMs', rows)),
      bigPaints: rows.filter((r) => (c.hudScopeMs?.[r.i] ?? 0) > SCOPE_BIG_PAINT_MS).length,
      readMs: r2(sumCol(c, 'scopeReadMs', rows)),
      encodeMs: r2(sumCol(c, 'scopeEncodeMs', rows)),
      putMs: r2(sumCol(c, 'scopePutMs', rows)),
      drawMs: r2(sumCol(c, 'scopeDrawMs', rows)),
      boxMpx: r2(sumCol(c, 'scopeBoxPx', rows) / 1e6),
      uploadMs: r2(sumCol(c, 'up.scope.ms', rows)),
      uploadMpx: r2(sumCol(c, 'up.scope.px', rows) / 1e6),
    },
    gpu: { mean: r2(mean(timed)), p50: r2(q(gpuVals, 0.5)), timedShare: rows.length ? r2((100 * timed.length) / rows.length) : null },
    gpuPass,
    cpuPass,
    metered: { ...group(groups.metered), autoExposureGpuP50: r2(q(groups.metered.map((r) => c['gpu.autoExposure']?.[r.i] ?? null), 0.5)) },
    afterMetered: group(groups.afterMetered),
    plain: group(groups.plain),
    callsMean: r2(mean(rows.map((r) => c.calls?.[r.i] ?? null))),
    trisMean: r2(mean(rows.map((r) => c.tris?.[r.i] ?? null))),
    drawingBuffer: { w: q(rows.map((r) => c.bufW?.[r.i] ?? null), 0.5), h: q(rows.map((r) => c.bufH?.[r.i] ?? null), 0.5) },
    load: opts.loadLine ?? null,
  }
}

/**
 * analyzeWindow: one window's record scored for every segment (`opts.segments`, or the whole record
 * when none). `opts`: refreshHz, loadLine.
 */
export function analyzeWindow(rec, name, opts = {}) {
  const segments = opts.segments?.length ? opts.segments : defaultSegments(rec)
  return {
    name,
    label: rec.meta?.label ?? name,
    frames: rec.frames ?? 0,
    meta: {
      adapter: rec.meta?.adapter,
      multiDraw: rec.meta?.multiDraw,
      drawingBuffer: rec.meta?.drawingBuffer,
      composerTargets: rec.meta?.composerTargets,
      perfOn: rec.meta?.perfOn,
      firstFilm: rec.meta?.firstFilm ?? null,
      lastFilm: rec.meta?.lastFilm ?? null,
      untilFilm: rec.meta?.untilFilm ?? null,
    },
    segments: segments.map((s) => analyzeSegment(rec, s, opts)),
  }
}

/** The load line frames.ps1 saved for a window (`<label>.load.txt`), or null. */
export function readLoadLine(dir, label) {
  try {
    return readFileSync(join(dir, `${label}.load.txt`), 'utf8').trim()
  } catch {
    return null
  }
}

/** The verdict metrics, per segment report. `fps` is the one where higher is better. */
export const VERDICT_METRICS = [
  { key: 'fps', get: (s) => s.fps, higherIsBetter: true },
  { key: 'gap p50', get: (s) => s.gap.p50 },
  { key: 'gap p95', get: (s) => s.gap.p95 },
  { key: 'late %', get: (s) => s.lateShare },
  { key: 'long gaps', get: (s) => s.longGaps },
  { key: 'scope paint ms', get: (s) => s.scope?.paintMs ?? null },
  { key: 'worst streak', get: (s) => s.worstLateStreak },
  { key: 'script p50', get: (s) => s.script.p50 },
  { key: 'main+hud mean', get: (s) => s.mainHud.mean },
  { key: 'main+hud p50', get: (s) => s.mainHud.p50 },
  { key: 'main+hud p95', get: (s) => s.mainHud.p95 },
  { key: 'gpu mean', get: (s) => s.gpu.mean },
  { key: 'gpu p50', get: (s) => s.gpu.p50 },
]

/**
 * windowUnfit: why a window's load line rules it out of a verdict, or null. DISTURBED (one outside process
 * at half a core, or outside GPU use: one process at 10%, a sum over the limit, a screensaver) and a GPU
 * sampler that took no samples (outside GPU use unknown) both rule it out; frames-ab.ps1 keeps the last
 * try when its retakes run out, so the verdict must drop it (Codex, Round 6).
 */
export function windowUnfit(load) {
  if (!load) return null
  if (/DISTURBED/.test(load)) return 'disturbed'
  // Windows' own screensavers by process name: load lines from before the sum and .scr checks (Round 5's
  // recheck, early Round 6) name the process without marking it.
  if (/other gpu .*\b(Ribbons|Mystify|Bubbles|ssText3d|PhotoScreensaver|scrnsave)\b/i.test(load)) return 'screensaver'
  if (/other gpu \(0 samples/.test(load)) return 'gpu unknown'
  return null
}

/**
 * pairVerdicts: the A/B verdict for one segment over analyzed windows (labels NN-pK-A / NN-pK-B and
 * NN-aaK-A / NN-aaK-A2): each AB pair's deltas (B - A), each A/A pair's spread, and per metric the
 * median delta, the direction count and the A/A max |delta|. A window `windowUnfit` rules out drops its
 * pair or A/A control (`dropped`), and `inconclusive` is set when any was dropped: a win needs every pair
 * and both controls clean.
 */
export function pairVerdicts(windows, segmentName) {
  const seg = (w) => w.segments?.find((s) => s.segment?.name === segmentName) ?? null
  const byPair = new Map()
  const dropped = []
  for (const w of windows) {
    const m = /^\d+-(p\d+|aa\d+)-(A2|A|B)$/.exec(w.name)
    if (!m) continue
    const [, pair, side] = m
    if (!byPair.has(pair)) byPair.set(pair, {})
    const s = seg(w)
    const why = s ? windowUnfit(s.load) : null
    if (why) dropped.push({ window: w.name, pair, why })
    byPair.get(pair)[side] = why ? null : s
  }
  const keys = VERDICT_METRICS.map((x) => x.key)
  const deltas = Object.fromEntries(keys.map((k) => [k, []]))
  const spreads = Object.fromEntries(keys.map((k) => [k, []]))
  const pairs = []
  const aa = []
  for (const [pair, sides] of [...byPair.entries()].sort()) {
    const A = sides.A
    const B = sides.B
    const A2 = sides.A2
    if (A && B) {
      const row = { pair }
      for (const { key, get } of VERDICT_METRICS) {
        const a = get(A)
        const b = get(B)
        const d = a !== null && b !== null ? r2(b - a) : null
        row[key] = d
        if (d !== null) deltas[key].push(d)
      }
      pairs.push(row)
    }
    if (A && A2) {
      const row = { pair }
      for (const { key, get } of VERDICT_METRICS) {
        const a = get(A)
        const a2 = get(A2)
        const d = a !== null && a2 !== null ? r2(a2 - a) : null
        row[key] = d
        if (d !== null) spreads[key].push(Math.abs(d))
      }
      aa.push(row)
    }
  }
  const verdict = {}
  for (const { key, higherIsBetter } of VERDICT_METRICS) {
    const d = deltas[key]
    const better = d.filter((x) => (higherIsBetter ? x > 0 : x < 0)).length
    const worse = d.filter((x) => (higherIsBetter ? x < 0 : x > 0)).length
    const med = q(d, 0.5)
    const spread = spreads[key].length ? Math.max(...spreads[key]) : null
    verdict[key] = { median: r2(med), better, worse, pairs: d.length, aaSpread: r2(spread) }
  }
  return { pairs, aa, verdict, dropped, inconclusive: dropped.length > 0 }
}