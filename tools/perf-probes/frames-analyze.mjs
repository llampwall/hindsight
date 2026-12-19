// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Reads a folder of raw frame records (frames.ps1 / frames-ab.ps1, frameRecord3d) and prints, per
// window, the delivery numbers (callback gaps against the 120 Hz refresh: late frames, the longest
// late streak) and the attribution numbers (script, HUD paints outside it, readback inside it, GPU
// per frame and per pass, metered frames apart); then, for an A/B folder, each pair's deltas, the
// direction count and the A/A spread (docs/FRAME-RATE.md, decision rule). Callback gaps are a proxy
// for presentation: they say when the page's frame began, not when it reached the screen.
//
//   node tools/perf-probes/frames-analyze.mjs <folder> [--refresh 120] [--json out.json]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const dir = args[0]
if (!dir) {
  console.error('usage: frames-analyze.mjs <folder> [--refresh 120] [--json out.json]')
  process.exit(2)
}
const opt = (name, def) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : def
}
const refreshHz = Number(opt('--refresh', '120'))
const jsonOut = opt('--json', null)
const refreshMs = 1000 / refreshHz
// A frame is late for 60 fps when its callback came more than two refreshes after the previous one
// (half a refresh of slack for timestamp jitter).
const LATE_MS = 2.5 * refreshMs

const q = (xs, p) => {
  const s = xs.filter((x) => x !== null && Number.isFinite(x)).sort((a, b) => a - b)
  if (s.length === 0) return null
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))
  return s[i]
}
const mean = (xs) => {
  const s = xs.filter((x) => x !== null && Number.isFinite(x))
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : null
}
const r2 = (x) => (x === null || x === undefined ? null : Math.round(x * 100) / 100)

function analyze(rec, name) {
  const c = rec.columns
  const n = rec.frames
  // Frames that linked a shader are not timing samples (the decision rule); the first row has no gap.
  const skip = (i) => (c.newPrograms[i] ?? 0) > 0 || c.gap[i] === null
  const idx = [...Array(n).keys()].filter((i) => !skip(i))
  const col = (k) => idx.map((i) => c[k]?.[i] ?? null)
  const gaps = col('gap')
  let late = 0
  let streak = 0
  let worstStreak = 0
  let missed = 0
  for (const g of gaps) {
    if (g === null) continue
    if (g > LATE_MS) {
      late++
      streak++
      worstStreak = Math.max(worstStreak, streak)
    } else streak = 0
    // Refreshes this frame missed beyond the two a 60 fps frame may take.
    missed += Math.max(0, Math.round(g / refreshMs) - 2)
  }
  const hud = idx.map((i) => (c.hudShieldMs[i] ?? 0) + (c.hudReticleMs[i] ?? 0) + (c.hudScopeMs[i] ?? 0))
  const mainThread = idx.map((i, k) => (c.script[i] === null ? null : c.script[i] + hud[k]))
  const span = gaps.reduce((a, g) => a + (g ?? 0), 0)
  const metered = idx.filter((i) => c.metered[i] === 1)
  const plain = idx.filter((i) => c.metered[i] === 0)
  const passes = Object.keys(c).filter((k) => k.startsWith('gpu.')).map((k) => k.slice(4))
  const gpuPass = Object.fromEntries(passes.map((p) => [p, r2(q(col(`gpu.${p}`), 0.5))]).filter(([, v]) => v !== null && v > 0.05))
  const cpuPass = Object.fromEntries(passes.map((p) => [p, r2(q(col(`cpu.${p}`), 0.5))]).filter(([, v]) => v !== null && v > 0.05))
  return {
    name,
    label: rec.meta?.label ?? name,
    frames: n,
    samples: idx.length,
    linkedFrames: n - idx.length - 1,
    fps: span > 0 ? r2((1000 * gaps.length) / span) : null,
    gap: { p50: r2(q(gaps, 0.5)), p95: r2(q(gaps, 0.95)), p99: r2(q(gaps, 0.99)), max: r2(q(gaps, 1)) },
    lateFrames: late,
    lateShare: idx.length ? r2((100 * late) / idx.length) : null,
    missedRefreshes: missed,
    worstLateStreak: worstStreak,
    script: { p50: r2(q(col('script'), 0.5)), p95: r2(q(col('script'), 0.95)), p99: r2(q(col('script'), 0.99)) },
    mainThread: { p50: r2(q(mainThread, 0.5)), p95: r2(q(mainThread, 0.95)), p99: r2(q(mainThread, 0.99)) },
    readback: { p50: r2(q(col('readback'), 0.5)), p99: r2(q(col('readback'), 0.99)) },
    hud: {
      msPerFrame: r2(mean(hud)),
      p99: r2(q(hud, 0.99)),
      shieldPaints: idx.reduce((a, i) => a + (c.hudShieldN[i] ?? 0), 0),
      shieldDone: idx.reduce((a, i) => a + (c.hudShieldDone[i] ?? 0), 0),
      shieldBehind: idx.reduce((a, i) => a + (c.hudShieldBehind[i] ?? 0), 0),
      shieldSkip: idx.reduce((a, i) => a + (c.hudShieldSkip?.[i] ?? 0), 0),
      reticlePaints: idx.reduce((a, i) => a + (c.hudReticleN[i] ?? 0), 0),
      scopePaints: idx.reduce((a, i) => a + (c.hudScopeN[i] ?? 0), 0),
      held: idx.some((i) => c.hudHold[i] === 1),
    },
    gpu: { p50: r2(q(col('gpu'), 0.5)), p95: r2(q(col('gpu'), 0.95)), timedFrames: col('gpu').filter((x) => x !== null).length },
    gpuPass,
    cpuPass,
    metered: {
      frames: metered.length,
      gapP50: r2(q(metered.map((i) => c.gap[i]), 0.5)),
      lateShare: metered.length ? r2((100 * metered.filter((i) => c.gap[i] > LATE_MS).length) / metered.length) : null,
      // The meter's own pass on its frames; the frame after a meter frame is where its gap shows.
      autoExposureGpuP50: r2(q(metered.map((i) => c['gpu.autoExposure']?.[i] ?? null), 0.5)),
      scriptP50: r2(q(metered.map((i) => c.script[i]), 0.5)),
    },
    unmetered: { gapP50: r2(q(plain.map((i) => c.gap[i]), 0.5)), lateShare: plain.length ? r2((100 * plain.filter((i) => c.gap[i] > LATE_MS).length) / plain.length) : null, scriptP50: r2(q(plain.map((i) => c.script[i]), 0.5)) },
    drawingBuffer: { w: q(col('bufW'), 0.5), h: q(col('bufH'), 0.5) },
    meta: { adapter: rec.meta?.adapter, multiDraw: rec.meta?.multiDraw, drawingBuffer: rec.meta?.drawingBuffer, composerTargets: rec.meta?.composerTargets, perfOn: rec.meta?.perfOn },
  }
}

const files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('summary')).sort()
const windows = files.map((f) => analyze(JSON.parse(readFileSync(join(dir, f), 'utf8')), f.replace(/\.json$/, '')))

const line = (w) => [
  w.name.padEnd(16),
  `fps ${w.fps}`,
  `gap p50/p95/p99 ${w.gap.p50}/${w.gap.p95}/${w.gap.p99}`,
  `late ${w.lateShare}% streak ${w.worstLateStreak} missed ${w.missedRefreshes}`,
  `script ${w.script.p50}/${w.script.p95}`,
  `main+hud ${w.mainThread.p50}/${w.mainThread.p95}`,
  `hud ${w.hud.msPerFrame} ms/f (${w.hud.shieldPaints} shield, ${w.hud.shieldBehind} behind, ${w.hud.shieldSkip} skip, ${w.hud.shieldDone} done, ${w.hud.reticlePaints} ret)`,
  `gpu ${w.gpu.p50}/${w.gpu.p95}`,
  w.linkedFrames > 0 ? `LINKED ${w.linkedFrames}` : '',
].join(' | ')
for (const w of windows) console.log(line(w))

// A/B folders (frames-ab.ps1): labels NN-pK-A / NN-pK-B and NN-aaK-A / NN-aaK-A2.
const byPair = new Map()
for (const w of windows) {
  const m = /^\d+-(p\d+|aa\d+)-(A2|A|B)$/.exec(w.name)
  if (!m) continue
  const [, pair, side] = m
  if (!byPair.has(pair)) byPair.set(pair, {})
  byPair.get(pair)[side] = w
}
const metrics = {
  'gap p50': (w) => w.gap.p50,
  'gap p95': (w) => w.gap.p95,
  'late %': (w) => w.lateShare,
  'worst streak': (w) => w.worstLateStreak,
  'script p50': (w) => w.script.p50,
  'main+hud p50': (w) => w.mainThread.p50,
  'main+hud p95': (w) => w.mainThread.p95,
  'gpu p50': (w) => w.gpu.p50,
}
const summary = { windows, pairs: [], aa: [] }
if (byPair.size > 0) {
  console.log('\npaired deltas (B - A; negative is better for B):')
  const deltas = Object.fromEntries(Object.keys(metrics).map((k) => [k, []]))
  const aa = Object.fromEntries(Object.keys(metrics).map((k) => [k, []]))
  for (const [pair, sides] of [...byPair.entries()].sort()) {
    if (sides.A && sides.B) {
      const row = { pair }
      for (const [k, f] of Object.entries(metrics)) {
        const d = f(sides.B) !== null && f(sides.A) !== null ? r2(f(sides.B) - f(sides.A)) : null
        row[k] = d
        if (d !== null) deltas[k].push(d)
      }
      summary.pairs.push(row)
      console.log(`  ${pair}: ${Object.entries(row).filter(([k]) => k !== 'pair').map(([k, v]) => `${k} ${v}`).join(' | ')}`)
    }
    if (sides.A && sides.A2) {
      const row = { pair }
      for (const [k, f] of Object.entries(metrics)) {
        const d = f(sides.A2) !== null && f(sides.A) !== null ? r2(f(sides.A2) - f(sides.A)) : null
        row[k] = d
        if (d !== null) aa[k].push(Math.abs(d))
      }
      summary.aa.push(row)
    }
  }
  console.log('\nper metric: median paired delta, pairs with B better, A/A max |delta|:')
  summary.verdict = {}
  for (const k of Object.keys(metrics)) {
    const d = deltas[k]
    const better = d.filter((x) => x < 0).length
    const worse = d.filter((x) => x > 0).length
    const spread = aa[k].length ? Math.max(...aa[k]) : null
    const med = q(d, 0.5)
    summary.verdict[k] = { median: r2(med), better, worse, pairs: d.length, aaSpread: r2(spread) }
    console.log(`  ${k.padEnd(14)} median ${r2(med)} | B better ${better}/${d.length}, worse ${worse} | A/A spread ${r2(spread)}`)
  }
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(summary, null, 1))
