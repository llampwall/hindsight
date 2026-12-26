// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * look-audit.mjs — one command that audits every map's look against Jordan's game tours.
 *
 * For every <tour>_tour.mp4 in the tours folder it runs footage-compare in the open app
 * (DevTools port 9333, the tour's kept alignment), one map at a time, into
 * compare/<tour>/<label>, then reads each run's metrics.json and writes one table to
 * compare/audit-<label>.md: one row per map, I08 relative to the game (frame mean, highlights
 * p95, shadows p5, sunlit and shadow luminance in stops; frame and shadow saturation in
 * points) and the run's exit. --against <label> adds a second table, the per-cell delta
 * against an earlier label's run, so a fix can be compared with the run before it.
 *
 *   node scripts/look-audit.mjs --label <name> [--tours <dir>] [--samples 12]
 *     [--only <comma list of tour names>] [--against <label>]
 *
 * Without --tours, the tours folder is map_reference/tours under the references root (the folder
 * `theater.mjs compare` resolves relative reference videos against: tools/compareLib.mjs
 * readReferencesRoot, $env:IT3D_REFERENCES_ROOT or <data>/logs/references-root.json).
 *
 * A failure on one map is recorded (its row's exit, its cells dashed) and the next map still
 * runs. Exits 0 when every run succeeded, 1 when any failed.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readReferencesRoot } from '../../tools/compareLib.mjs'
import { dataRoot } from '../../tools/theater/gaps.mjs'
import { auditMarkdown, auditRow } from './look-audit-lib.mjs'

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const log = (msg) => console.log(`[look-audit] ${msg}`)

/** The tours folder when --tours is not given: map_reference/tours under the references root. */
function defaultTours() {
  const got = readReferencesRoot({ data: dataRoot({ start: webDir }), readFile: (f) => readFileSync(f, 'utf8') })
  if (got.missing) throw new Error(`pass --tours <dir>, or set the references root: ${got.missing}`)
  return join(got.root, 'map_reference', 'tours')
}

function parseArgs(argv) {
  const out = { samples: 12, tours: null, only: [], against: null }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = argv[i + 1]
    if (k === '--label') { out.label = v; i++ }
    else if (k === '--tours') { out.tours = resolve(v); i++ }
    else if (k === '--samples') { out.samples = Number(v); i++ }
    else if (k === '--only') { out.only = v.split(',').map((s) => s.trim()).filter(Boolean); i++ }
    else if (k === '--against') { out.against = v; i++ }
    else throw new Error(`unknown argument ${k}`)
  }
  if (!out.label) throw new Error('--label <name> is required (the run\'s folder name)')
  out.tours ??= defaultTours()
  if (!Number.isInteger(out.samples) || out.samples < 1) throw new Error('--samples takes a whole number of samples per map')
  if (!existsSync(out.tours)) throw new Error(`--tours <dir> does not exist: ${out.tours}`)
  return out
}

/** The tour videos in the folder, sorted; --only narrows to a comma list of their names. */
function pickTours(toursDir, only) {
  const tours = readdirSync(toursDir)
    .filter((n) => n.endsWith('_tour.mp4'))
    .map((n) => ({ name: basename(n, extname(n)), video: join(toursDir, n) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  if (!only.length) return tours
  const named = (o) => tours.some((t) => t.name === o || t.name === `${o}_tour`)
  const missing = only.filter((o) => !named(o))
  if (missing.length) throw new Error(`--only names no such tours: ${missing.join(', ')}`)
  return tours.filter((t) => only.some((o) => t.name === o || t.name === `${o}_tour`))
}

/** Run footage-compare for one tour, in the open app, and resolve { out, exit }. */
function runTour(label, tour, samples) {
  const out = join(dirname(tour.video), 'compare', tour.name, label)
  const args = [join('scripts', 'footage-compare.mjs'), '--video', tour.video, '--in-app', '--samples', String(samples), '--out', out]
  log(`${tour.name}: node ${args.join(' ')}`)
  return new Promise((res) => {
    // windowsHide, no detached: the child and its ffmpeg children inherit a hidden console.
    const child = spawn(process.execPath, args, { cwd: webDir, windowsHide: true, stdio: 'inherit' })
    child.on('error', (e) => { log(`${tour.name}: spawn failed: ${e.message}`); res({ out, exit: -1 }) })
    child.on('close', (code) => res({ out, exit: code ?? -1 }))
  })
}

/** The run's map-average row, or null when it has no readable metrics.json. */
function metricsRow(dir) {
  const file = join(dir, 'metrics.json')
  return existsSync(file) ? auditRow(JSON.parse(readFileSync(file, 'utf8'))) : null
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const tours = pickTours(args.tours, args.only)
  if (!tours.length) throw new Error(`no *_tour.mp4 in ${args.tours}`)
  // One map at a time: the open app is the single serial resource (footage-compare's own rule).
  const results = []
  for (const tour of tours) {
    const { out, exit } = await runTour(args.label, tour, args.samples)
    results.push({ tour, out, exit })
    log(`${tour.name}: exit ${exit}`)
  }
  const rows = results.map((r) => ({ map: r.tour.name, row: r.exit === 0 ? metricsRow(r.out) : null, exit: r.exit }))
  const against = args.against
    ? { label: args.against, rows: results.map((r) => ({ map: r.tour.name, row: metricsRow(join(dirname(r.out), args.against)) })) }
    : null
  const md = auditMarkdown({ label: args.label, samples: args.samples, rows, against })
  const auditFile = join(args.tours, 'compare', `audit-${args.label}.md`)
  mkdirSync(dirname(auditFile), { recursive: true })
  writeFileSync(auditFile, md)
  log(`audit: ${auditFile}`)
  return results.every((r) => r.exit === 0) ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  (err) => { log(`FAIL: ${err?.stack ?? err}`); process.exit(1) },
)
