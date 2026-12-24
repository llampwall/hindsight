// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// hud-census.mjs: the HUD coverage census (docs/research/hud-coverage.md), both halves in order.
//
//   node tools/hud-census.mjs [--out <dir>]
//
// 1. Go, with the game files: internal/weaponicons TestHudCensusFromGame (build tag gamefiles) builds
//    reticle-screens.json and reads every screen it handles again into hud-census-record.json.
// 2. The page: web model/hudCensus.census.test.ts merges each screen as the viewer does, runs the real
//    prim code over it and writes hud-census.json and hud-census-summary.txt.
// Default folder web/test-output/hud-census (gitignored): everything in it is game-derived, never committed.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const i = process.argv.indexOf('--out')
const out = resolve(i > 0 ? process.argv[i + 1] : join(root, 'web', 'test-output', 'hud-census'))
const env = { ...process.env, HUD_CENSUS_OUT: out, HUD_CENSUS_DIR: out, GOMAXPROCS: process.env.GOMAXPROCS ?? '4' }

function run(cmd, args, cwd) {
  console.log(`> ${cmd} ${args.join(' ')}`)
  const r = spawnSync(cmd, args, { cwd, env, stdio: 'inherit', windowsHide: true })
  if (r.status !== 0) {
    console.error(`hud-census: ${cmd} exited ${r.status ?? r.error}`)
    process.exit(r.status || 1)
  }
}

run('go', ['test', '-tags', 'gamefiles', './internal/weaponicons', '-run', '^TestHudCensusFromGame$', '-count=1', '-v'], root)
const vitest = join(root, 'web', 'node_modules', 'vitest', 'vitest.mjs')
if (!existsSync(vitest)) {
  console.error('hud-census: web/node_modules is missing (npm ci in web first)')
  process.exit(1)
}
run(process.execPath, [vitest, 'run', 'src/features/match-replay/model/hudCensus.census.test.ts'], join(root, 'web'))
const summary = join(out, 'hud-census-summary.txt')
if (!existsSync(join(out, 'hud-census.json')) || !existsSync(summary)) {
  console.error('hud-census: the page half wrote nothing (was the test skipped?)')
  process.exit(1)
}
console.log(readFileSync(summary, 'utf8').split('\n').slice(0, 1).join('\n'))
console.log(`hud-census: wrote ${join(out, 'hud-census.json')}`)
