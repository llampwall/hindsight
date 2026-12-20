// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// Reads a folder of raw frame records (frames.ps1 / frames-ab.ps1, frameRecord3d) and prints, per
// film segment and window, the delivery numbers (callback gaps against the refresh: fps, late frames,
// the longest late streak) and the attribution numbers (script, HUD paints outside it, readback inside
// it, GPU per frame and per pass, metered frames apart); then, per segment, an A/B folder's pair
// deltas, the direction count and the A/A spread (docs/FRAME-RATE.md, decision rule). Segments are
// half-open film-frame ranges, --segment name:from:until (repeatable); with none, one segment covers
// the whole record. The computation lives in framesLib.mjs. Callback gaps are a proxy for
// presentation: they say when the page's frame began, not when it reached the screen.
//
//   node tools/perf-probes/frames-analyze.mjs <folder> [--refresh 120] [--segment name:from:until]... [--json out.json]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyzeWindow, parseSegment, pairVerdicts, readLoadLine } from './framesLib.mjs'

const args = process.argv.slice(2)
const dir = args[0]
if (!dir) {
  console.error('usage: frames-analyze.mjs <folder> [--refresh 120] [--segment name:from:until]... [--json out.json]')
  process.exit(2)
}
const opt = (name, def) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : def
}
const refreshHz = Number(opt('--refresh', '120'))
const jsonOut = opt('--json', null)
const segments = []
for (let i = 1; i < args.length; i++) {
  if (args[i] !== '--segment') continue
  if (!args[i + 1]) {
    console.error('--segment needs name:from:until')
    process.exit(2)
  }
  segments.push(parseSegment(args[i + 1]))
  i++
}

const files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('summary')).sort()
const windows = files.map((f) => {
  const name = f.replace(/\.json$/, '')
  const rec = JSON.parse(readFileSync(join(dir, f), 'utf8'))
  const label = rec.meta?.label ?? name
  return analyzeWindow(rec, name, { refreshHz, segments, loadLine: readLoadLine(dir, label) })
})

const segNames = segments.length ? segments.map((s) => s.name) : ['all']
const summary = { windows, segments: [] }
for (const segName of segNames) {
  const seg = segments.find((s) => s.name === segName) ?? null
  console.log(`segment ${segName}${seg ? ` [${seg.from}, ${seg.until}):` : ': (whole record)'}`)
  for (const w of windows) {
    const s = w.segments.find((x) => x.segment?.name === segName)
    if (!s) continue
    console.log([
      `  ${w.name.padEnd(12)}`,
      `scored ${s.scored}`,
      `film ${s.firstFilm ?? '-'}-${s.lastFilm ?? '-'}`,
      `fps ${s.fps}`,
      `gap p50/p95/p99 ${s.gap.p50}/${s.gap.p95}/${s.gap.p99}`,
      `late ${s.lateShare}% streak ${s.worstLateStreak} missed ${s.missedRefreshes} long ${s.longGaps}`,
      s.scope && s.scope.paintMs > 0 ? `scope ${s.scope.paintMs} ms (big ${s.scope.bigPaints}; read ${s.scope.readMs} enc ${s.scope.encodeMs} put ${s.scope.putMs} draw ${s.scope.drawMs} box ${s.scope.boxMpx} Mpx; up ${s.scope.uploadMs} ms ${s.scope.uploadMpx} Mpx)${s.scope.held ? ' HELD' : ''}` : '',
      `script ${s.script.p50}/${s.script.p95}`,
      `main+hud ${s.mainHud.mean}/${s.mainHud.p50}/${s.mainHud.p95}`,
      `gpu ${s.gpu.mean}/${s.gpu.p50} timed ${s.gpu.timedShare}%`,
      `metered ${s.metered.count} (gap ${s.metered.gapMean}, late ${s.metered.lateShare}%)`,
      `after-metered ${s.afterMetered.count} (gap ${s.afterMetered.gapMean}, late ${s.afterMetered.lateShare}%)`,
      `plain ${s.plain.count} (gap ${s.plain.gapMean}, late ${s.plain.lateShare}%)`,
      `calls ${s.callsMean} tris ${s.trisMean}`,
      `buf ${s.drawingBuffer.w}x${s.drawingBuffer.h}`,
      s.load ?? '',
    ].filter(Boolean).join(' | '))
  }
  const verdict = pairVerdicts(windows, segName)
  const segSummary = { segment: seg ? { ...seg } : { name: segName }, ...verdict }
  if (verdict.inconclusive && !verdict.pairs.length && !verdict.aa.length) {
    console.log(`  INCONCLUSIVE: every pair and control dropped (${verdict.dropped.length} windows: ${[...new Set(verdict.dropped.map((x) => x.why))].join(', ')})`)
  }
  if (verdict.pairs.length > 0 || verdict.aa.length > 0) {
    console.log('  paired deltas (B - A; negative is better for B, positive for fps):')
    for (const row of verdict.pairs) {
      console.log(`    ${row.pair}: ${Object.entries(row).filter(([k]) => k !== 'pair').map(([k, v]) => `${k} ${v}`).join(' | ')}`)
    }
    if (verdict.inconclusive) {
      console.log(`  INCONCLUSIVE: dropped ${verdict.dropped.map((x) => `${x.window} (${x.why})`).join(', ')}; ${verdict.pairs.length} clean pairs, ${verdict.aa.length} clean A/A`)
    }
    console.log('  per metric: median paired delta, pairs with B better, A/A max |delta|:')
    for (const [k, v] of Object.entries(verdict.verdict)) {
      console.log(`    ${k.padEnd(15)} median ${v.median} | B better ${v.better}/${v.pairs}, worse ${v.worse} | A/A spread ${v.aaSpread}`)
    }
  }
  summary.segments.push({ ...segSummary, windows: windows.map((w) => w.segments.find((x) => x.segment?.name === segName)).filter(Boolean) })
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(summary, null, 1))