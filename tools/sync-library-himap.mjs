// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * sync-library-himap.mjs — carries the Library's CUI layout solver and HUD warp into
 * third_party/map-images/himap/, unchanged but for the one import path rewrite the carried CUI
 * reader files already have (the Library's internal files reader is this repo's
 * github.com/JGtm/halo-infinite-files-reader), and records the Library commit it came from in
 * cui_layout_rev.go (CuiLayoutSolverRevision: the HUD data file is rebuilt when it changes).
 *
 * Usage: node tools/sync-library-himap.mjs <library checkout> [commit]
 *   commit defaults to the checkout's `main` head. Files are read with `git show <commit>:...`,
 *   so the checkout's working tree is never read and need not be clean.
 *
 * A carried file is refused (the run stops, nothing is written) when the repo's copy holds a
 * LOCAL-CHANGE marker other than the one this script writes: such a file was edited here and must
 * not be overwritten.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The carried files, by name. */
export const CARRIED = [
  'cui_layout.go',
  'cui_layout_measure.go',
  'cui_layout_states.go',
  'cui_warp.go',
  'cui_layout_test.go',
  'cui_layout_instance_test.go',
  'cui_warp_test.go',
]

const LIBRARY_DIR = 'mapextractor/internal/himap'
const IMPORT_FROM = 'github.com/llampwall/infinite-library/mapextractor/internal/filesreader/'
const IMPORT_TO = 'github.com/JGtm/halo-infinite-files-reader/'
const MARKER =
  '// LOCAL-CHANGE (infinite-theater-3d): carried from the Library\'s mapextractor/internal/himap by\n' +
  '// tools/sync-library-himap.mjs at CuiLayoutSolverRevision (see third_party/README.md); do not edit.\n'

/** carry: the file as it is written here (marker line, import path rewritten). */
export function carry(src) {
  return MARKER + src.split(IMPORT_FROM).join(IMPORT_TO)
}

/** editedHere: the repo's copy has a LOCAL-CHANGE marker that is not this script's. */
export function editedHere(existing) {
  if (existing === null) return false
  const body = existing.startsWith(MARKER) ? existing.slice(MARKER.length) : existing
  return body.includes('LOCAL-CHANGE')
}

function revisionFile(commit) {
  return (
    '// LOCAL-CHANGE (infinite-theater-3d): written by tools/sync-library-himap.mjs; do not edit.\n\n' +
    'package himap\n\n' +
    '// CuiLayoutSolverRevision is the Library commit the CUI layout solver and HUD warp files were\n' +
    '// carried from. A HUD data file written by another revision is rebuilt.\n' +
    `const CuiLayoutSolverRevision = "${commit}"\n`
  )
}

function git(lib, args) {
  return execFileSync('git', ['-C', lib, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20 })
}

function main(argv) {
  const [lib, commitArg] = argv
  if (!lib) {
    console.error('usage: node tools/sync-library-himap.mjs <library checkout> [commit]')
    process.exit(2)
  }
  const commit = git(lib, ['rev-parse', '--verify', `${commitArg ?? 'main'}^{commit}`]).trim()
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const dest = join(repo, 'third_party', 'map-images', 'himap')

  const out = []
  for (const name of CARRIED) {
    const target = join(dest, name)
    const existing = existsSync(target) ? readFileSync(target, 'utf8') : null
    if (editedHere(existing)) {
      console.error(`refused: ${name} has local changes here; carry it by hand or drop them first`)
      process.exit(3)
    }
    out.push([target, carry(git(lib, ['show', `${commit}:${LIBRARY_DIR}/${name}`]))])
  }
  for (const [target, text] of out) writeFileSync(target, text)
  writeFileSync(join(dest, 'cui_layout_rev.go'), revisionFile(commit))
  console.log(`carried ${out.length} files from ${commit}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
