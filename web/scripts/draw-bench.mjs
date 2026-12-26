// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * draw-bench.mjs: what a frame's draw loop costs in script alone, with no app and no graphics card.
 * It runs three's own WebGLRenderer on a context that draws nothing (`draw-bench/glStub.ts`) over a scene
 * shaped like the Live Fire fight (`draw-bench/scene.ts`), and prints the time of each arm in
 * `draw-bench/bench.ts`. Compare arms of one run only: it says how a change moves the script, never what
 * the app's frame rate will be.
 *
 *   node --experimental-strip-types web/scripts/draw-bench.mjs [--check] [--layouts] [--no-fields] [--only=three|flat|lists|draws [--frames=900]] [--prof <out dir>]
 *
 * It then draws the same frames through three alone and through our path and compares all the card holds at
 * every draw (`draw-bench/drawnState.ts`); any difference is exit 1. `--check` runs only that.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { rolldown } from 'rolldown'

import { threeInternals } from '../threeInternals.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'draw-bench-'))
const file = path.join(out, 'bench.mjs')
const bundle = await rolldown({ input: path.join(here, 'draw-bench', 'bench.ts'), platform: 'node', plugins: [threeInternals(!process.argv.includes('--no-fields'))], logLevel: 'silent' })
await bundle.write({ file, format: 'esm' })
const at = process.argv.indexOf('--prof')
// The engine's own settings to try, DRAW_BENCH_V8='--max-valid-polymorphic-map-count=16 ...'.
const v8 = (process.env.DRAW_BENCH_V8 ?? '').split(' ').filter(Boolean).concat(process.argv.includes('--layouts') ? ['--allow-natives-syntax'] : [])
const prof = at > 0 ? ['--cpu-prof', '--cpu-prof-interval=200', `--cpu-prof-dir=${path.resolve(process.argv[at + 1])}`] : []
const run = spawnSync(process.execPath, [...v8, ...prof, file, ...process.argv.slice(2).filter((a) => a === '--check' || a === '--layouts' || a.startsWith('--only=') || a.startsWith('--frames='))], { stdio: 'inherit', windowsHide: true })
fs.rmSync(file, { force: true })
fs.rmdirSync(out)
process.exit(run.status ?? 1)
