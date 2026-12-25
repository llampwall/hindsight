// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * bone-bench.mjs: what the players' bones cost a picture, three's way and ours, in Node.
 *   node --experimental-strip-types web/scripts/bone-bench.mjs
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import { threeInternals } from '../threeInternals.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bone-bench-'))
const file = path.join(out, 'bench.mjs')
const bundle = await rolldown({ input: path.join(here, 'bone-bench', 'bench.ts'), platform: 'node', plugins: [threeInternals()], logLevel: 'silent' })
await bundle.write({ file, format: 'esm' })
const run = spawnSync(process.execPath, [file], { stdio: 'inherit', windowsHide: true })
fs.rmSync(file, { force: true })
fs.rmdirSync(out)
process.exit(run.status ?? 1)
