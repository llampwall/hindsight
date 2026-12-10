// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pack-embed.ts — PACKS THE LIBRARY BUILD OF THE SCENE into the archive a host installs.
 *
 * `npm run pack:embed` builds the module (`npm run build:embed`), then makes
 * `infinite-theater-3d-scene-<version>.tgz`: a `package/` folder holding `scene3d.js`, `scene3d.css`,
 * `scene3d.d.ts` (the one self-contained declaration), the two Basis transcoder files under `assets/`,
 * `README.md`, `LICENSE` and a `package.json`. The version is `0.0.0-integration.<first 8 of the commit>`
 * and `sourceCommit` the full commit: the archive names the commit it was built from, so the tree must be
 * clean (`--allow-dirty` for a trial run, whose commit is then NOT the sources).
 *
 *   node scripts/pack-embed.ts [--out <dir>] [--allow-dirty]      (the output folder defaults to web/dist-pack)
 *
 * The packing STOPS when the declaration is missing from the build output or is not self-contained
 * (`checkDeclaration`, the check the build itself runs): an archive that ships no type, or types that
 * point into the fork, is the defect this packaging exists to prevent. It prints the archive's SHA-512
 * integrity, the string a host's lockfile holds.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { DECLARATION_FILE, checkDeclaration, exportedNames } from '../vite.dts.ts'

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoDir = resolve(webDir, '..')

const PACKAGE_NAME = '@jgtm/infinite-theater-3d-scene'

/** The files of the build output the package ships, relative to `dist-embed/` and to `package/`. */
export const PACKAGE_FILES = ['scene3d.js', 'scene3d.css', DECLARATION_FILE, 'assets/basis_transcoder.js', 'assets/basis_transcoder.wasm']

/** versionOf: the version the archive of a commit carries. */
export function versionOf(commit: string): string {
  return `0.0.0-integration.${commit.slice(0, 8)}`
}

/** packageManifest: the `package.json` of the archive built from `commit` (the full 40-character hash). */
export function packageManifest(commit: string) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`the manifest names the full commit, got '${commit}'`)
  return {
    name: PACKAGE_NAME,
    version: versionOf(commit),
    description: 'The 3D replay scene of Installation 08 (Infinite Theater 3D) as one ES module for a host page: mountScene(el, host).',
    type: 'module',
    main: 'scene3d.js',
    module: 'scene3d.js',
    types: DECLARATION_FILE,
    style: 'scene3d.css',
    exports: {
      // `types` first: a resolver takes the first condition it understands.
      '.': { types: `./${DECLARATION_FILE}`, default: './scene3d.js' },
      './scene3d.css': './scene3d.css',
      './assets/*': './assets/*',
      './package.json': './package.json',
    },
    sideEffects: ['./scene3d.js', '*.css'],
    files: [...PACKAGE_FILES, 'README.md', 'LICENSE'],
    license: 'AGPL-3.0-only',
    sourceCommit: commit,
    repository: { type: 'git', url: 'git+https://github.com/JGtm/installation-08.git' },
  }
}

/** readmeOf: the README of the archive. */
export function readmeOf(commit: string): string {
  return `# ${PACKAGE_NAME}

Library build of the 3D replay scene of Installation 08 (formerly Infinite Theater 3D),
built at commit \`${commit.slice(0, 8)}\` of https://github.com/JGtm/installation-08
(\`npm run pack:embed\` in \`web/\`).

Credit: the scene is the work of Jordan Hewitt (https://github.com/llampwall),
Copyright (C) 2026, licensed under the GNU Affero General Public License v3 with the
additional term of the upstream \`NOTICE.md\` (the copyright line and the author credit
must be preserved). Basis Universal transcoder: Binomial LLC, Apache-2.0.
No game asset is part of this package.

Files: \`scene3d.js\` (ES module, its own React inside), \`scene3d.css\` (no global reset),
\`scene3d.d.ts\` (the types: ONE file with no import, everything the entry exports and the types
those reference), \`assets/basis_transcoder.js\` and \`assets/basis_transcoder.wasm\` (loaded at run
time from \`assets/\` beside the module; the host must serve them from the same folder).

Use: \`import('${PACKAGE_NAME}')\` then \`mountScene(el, host)\`. \`host.document\` is the replay
document exactly as the server serves it (\`ServedReplayDocument\`): the scene prepares it itself.
\`releaseSceneSession()\` frees what the scene keeps between two openings (cache, renderer, WebGL
context, decoding workers), for a host page that leaves the scene for good.
`
}

/**
 * checkBuildOutput lists what keeps the build output \`dir\` (the \`dist-embed/\` folder) from being packed:
 * a file of the package that is missing, or a declaration that does not stand alone. \`names\` are the names
 * the entry exports, which the declaration must declare.
 */
export function checkBuildOutput(dir: string, names: readonly string[]): string[] {
  const problems: string[] = []
  for (const file of PACKAGE_FILES) {
    if (!existsSync(join(dir, file))) problems.push(`${file} is missing: run \`npm run build:embed\` first`)
  }
  if (problems.length > 0) return problems
  return checkDeclaration(readFileSync(join(dir, DECLARATION_FILE), 'utf8'), names)
}

function git(args: string[]): string {
  const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`)
  return r.stdout.trim()
}

function parseArgs(argv: string[]) {
  const out = { out: join(webDir, 'dist-pack'), allowDirty: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out.out = resolve(argv[++i])
    else if (argv[i] === '--allow-dirty') out.allowDirty = true
    else throw new Error(`unknown argument '${argv[i]}'`)
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const commit = git(['rev-parse', 'HEAD'])
  const dirty = git(['status', '--porcelain', '--untracked-files=no']) !== ''
  if (dirty && !args.allowDirty) {
    throw new Error('the working tree has uncommitted changes: the archive names a commit that would not be its sources (commit first, or --allow-dirty for a trial)')
  }

  const dist = join(webDir, 'dist-embed')
  const names = exportedNames(readFileSync(join(webDir, 'src/embed/index.ts'), 'utf8'))
  const problems = checkBuildOutput(dist, names)
  if (problems.length > 0) throw new Error(`cannot pack:\n  ${problems.slice(0, 10).join('\n  ')}`)

  const stage = mkdtempSync(join(tmpdir(), 'it3d-scene-pack-'))
  try {
    const pkg = join(stage, 'package')
    for (const file of PACKAGE_FILES) {
      mkdirSync(dirname(join(pkg, file)), { recursive: true })
      copyFileSync(join(dist, file), join(pkg, file))
    }
    copyFileSync(join(repoDir, 'LICENSE'), join(pkg, 'LICENSE'))
    writeFileSync(join(pkg, 'README.md'), readmeOf(commit))
    const manifest = packageManifest(commit)
    writeFileSync(join(pkg, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')

    mkdirSync(args.out, { recursive: true })
    const archive = join(args.out, `infinite-theater-3d-scene-${manifest.version}.tgz`)
    rmSync(archive, { force: true })
    // The archive is named relative to its folder: a GNU tar reads `C:\...` as `host:file`.
    const tar = spawnSync('tar', ['-czf', basename(archive), '-C', stage, 'package'], { cwd: args.out, encoding: 'utf8' })
    if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr.trim()}`)

    const integrity = 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64')
    console.log(`[pack-embed] ${archive}${dirty ? ' (DIRTY TREE: trial only)' : ''}`)
    console.log(`[pack-embed] version ${manifest.version}, types ${manifest.types}`)
    console.log(`[pack-embed] integrity ${integrity}`)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (err) {
    console.error(`[pack-embed] ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  }
}
