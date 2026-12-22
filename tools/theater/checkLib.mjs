// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// checkLib.mjs — the pure parts of `theater.mjs check` (moves/checkMove.mjs), the builders' gates
// as one command: which base the diff is taken from, which files changed, what class each one is
// (web source or test, tools, Go package, registry), and the exact command line of each step.
// No process is started here: git is a function the caller passes in ({ code, out } for an argv),
// and the file system is read through the small listers the caller passes, so checkLib.test.mjs
// drives every rule with fake git output.
//
// The rules each step encodes are the ones builders got wrong by hand (CLAUDE.md "Testing:
// targeted only, never full", tools-common "Checks"):
// - tsc runs the web's OWN install (web\node_modules\.bin\tsc.cmd, cwd web\, -p .), never npx and
//   never from the checkout root: from a worktree root, npx found an older TypeScript in the main
//   checkout's untracked node_modules and failed with a false TS5103 (2026-12-21).
// - vitest is always `related --run <files>`, never a bare run: the changed web source files plus
//   the changed test files, paths relative to web\.
// - node --test always gets explicit file names (a directory argument is read wrongly here).
// - go builds into a temp folder (a main package would leave its exe in the repo otherwise), vets,
//   and tests ONLY with -run <names>: never a package-wide test.
import fs from 'node:fs'
import path from 'node:path'

/** The steps, in the order they run (docs before node: registry.test.mjs reads the fresh docs file). */
export const STEPS = ['tsc', 'vitest', 'docs', 'node', 'go']

/** Game-decoding Go code: a commit touching it needs a `Library-Finding:` trailer (CLAUDE.md). */
export const DECODING_PREFIXES = [
  'third_party/map-images/', 'third_party/files-reader/', 'third_party/film-decoder/',
  'internal/meshbuild/', 'internal/mapmesh/', 'internal/weapons/', 'internal/weaponicons/', 'internal/build/',
]

/** The files `moves --md` generates docs/theater-moves.md from. */
const REGISTRY_RE = /^tools\/theater\/(registry\.mjs|toolMoves\.mjs|moves\/[^/]+\.mjs)$/

const WEB_CODE_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/
const WEB_TEST_RE = /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/

const slash = (p) => String(p).replace(/\\/g, '/')
const lines = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)

/** Parses --skip <a,b>: { skip: Set } or { error }. */
export function parseSkip(value) {
  const skip = new Set()
  if (value == null) return { skip }
  for (const w of String(value).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    if (!STEPS.includes(w)) return { error: `--skip takes ${STEPS.join(',')} (got "${w}")` }
    skip.add(w)
  }
  return { skip }
}

/** The local git config key that names an integration branch to diff against instead of origin/main. */
export const BASE_CONFIG_KEY = 'theater.checkBase'

/**
 * The base the diff is taken from. <git>(argv) -> { code, out (stdout), err (stderr) }. An explicit --base is used as it is
 * (`--base HEAD` means nothing committed has changed). Without one, when HEAD is a merge: its
 * first parent (the merge's own diff). Otherwise: the merge-base with the integration branch the
 * local git config names (`git config theater.checkBase <branch>`, when set), else the merge-base
 * with origin/main (the point this branch left it: a diff against origin/main's tip would list
 * main's own later changes as ours). A config value that is not a commit here is refused, never
 * passed over for origin/main: a silent other base would check the wrong files.
 * Returns { ref, sha, how } or { error }.
 */
export function resolveBase(git, explicit = null) {
  const verify = (ref) => {
    const r = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    return r.code === 0 ? lines(r.out)[0] ?? null : null
  }
  if (explicit) {
    const sha = verify(explicit)
    if (!sha) return { error: `--base ${explicit} is not a commit here` }
    return { ref: explicit, sha, how: `--base ${explicit}` }
  }
  // HEAD is a merge (it has a second parent): check what the merge brought in, the first-parent
  // diff, so a lead checking its own merge needs no --base.
  if (verify('HEAD^2')) {
    const sha = verify('HEAD^1')
    if (sha) return { ref: 'HEAD^1', sha, how: 'HEAD is a merge: its first parent (what the merge brought in)' }
  }
  const mergeBase = (branch, why) => {
    const r = git(['merge-base', 'HEAD', branch])
    const sha = r.code === 0 ? lines(r.out)[0] : null
    if (!sha) return { error: `git merge-base HEAD ${branch} failed: ${lines(r.err || r.out).at(-1) ?? `exit ${r.code}`}` }
    return { ref: sha, sha, how: `merge-base HEAD ${branch}${why}` }
  }
  // `git config --get` exits 1 when the key is unset: then origin/main.
  const conf = git(['config', '--get', BASE_CONFIG_KEY])
  const configured = conf.code === 0 ? lines(conf.out)[0] ?? null : null
  if (configured) {
    if (!verify(configured)) return { error: `git config ${BASE_CONFIG_KEY} names ${configured}, which is not a commit here: fix the setting or pass --base <ref>` }
    return mergeBase(configured, ` (git config ${BASE_CONFIG_KEY})`)
  }
  if (verify('origin/main')) return mergeBase('origin/main', '')
  return { error: `origin/main does not exist here and git config ${BASE_CONFIG_KEY} is unset: pass --base <ref>` }
}

/**
 * The changed files, repo-relative with forward slashes, sorted: the committed diff from <base> to
 * HEAD, plus (unless committedOnly) the uncommitted ones: staged, unstaged and untracked. Deleted
 * files are listed too (a deleted web file still means tsc must run); the steps keep the ones that
 * still exist where they need a file. Returns { files } or { error }.
 */
export function changedFiles(git, base, { committedOnly = false } = {}) {
  const asks = [['diff', '--name-only', '--no-renames', base, 'HEAD']]
  if (!committedOnly) {
    asks.push(['diff', '--name-only', '--no-renames', 'HEAD'])
    asks.push(['ls-files', '--others', '--exclude-standard'])
  }
  const out = new Set()
  for (const a of asks) {
    const r = git(a)
    if (r.code !== 0) return { error: `git ${a.join(' ')}: ${lines(r.err || r.out).at(-1) ?? `exit ${r.code}`}` }
    for (const f of lines(r.out)) out.add(slash(f))
  }
  return { files: [...out].sort() }
}

/**
 * The changed files by class. <exists>(rel) says whether a file is still there.
 * { web: every web/ file (outside node_modules), webCode: existing web source files (not tests),
 *   webTests: existing web test files, tools: every tools/ file, toolsMjs: existing tools .mjs,
 *   goFiles: existing .go files, registry: the registry files among them }
 */
export function classify(files, exists = () => true) {
  const c = { web: [], webCode: [], webTests: [], tools: [], toolsMjs: [], goFiles: [], registry: [] }
  for (const raw of files) {
    const f = slash(raw)
    if (f.startsWith('web/') && !f.includes('/node_modules/')) {
      c.web.push(f)
      if (WEB_CODE_RE.test(f) && exists(f)) (WEB_TEST_RE.test(f) ? c.webTests : c.webCode).push(f)
    }
    if (f.startsWith('tools/')) {
      c.tools.push(f)
      if (f.endsWith('.mjs') && exists(f)) c.toolsMjs.push(f)
    }
    if (REGISTRY_RE.test(f) && !f.endsWith('.test.mjs')) c.registry.push(f)
    if (f.endsWith('.go') && exists(f) && !/(^|\/)(testdata|vendor|node_modules)\//.test(f)) c.goFiles.push(f)
  }
  return c
}

/**
 * The touched Go packages, grouped by the Go module each lives in (third_party/* are modules of
 * their own: the root module cannot build them). <isModule>(dirRel) says whether dirRel ('' is
 * the checkout root) holds a go.mod; <hasBuildable>(dirRel) whether the package has a non-test
 * .go file (`go build` refuses a test-only package; vet still checks it); <isMain>(dirRel) whether it is
 * `package main` (only a main package is built with -o: `go build -o <dir>` fails on a library).
 * Returns [{ module, pkgs: ['./x/y'], build: ['./x/y'], mains: ['./x/y'], decoding: ['x/y'] }], modules sorted.
 */
export function goPackages(goFiles, isModule, hasBuildable = () => true, isMain = () => true) {
  const byModule = new Map()
  for (const f of goFiles) {
    const dir = path.posix.dirname(slash(f))
    const pkgDir = dir === '.' ? '' : dir
    let mod = pkgDir
    while (mod !== '' && !isModule(mod)) mod = path.posix.dirname(mod) === '.' ? '' : path.posix.dirname(mod)
    const rel = mod === '' ? pkgDir : pkgDir.slice(mod.length + 1)
    const pkg = rel === '' ? '.' : `./${rel}`
    if (!byModule.has(mod)) byModule.set(mod, { module: mod, pkgs: new Set(), build: new Set(), mains: new Set(), decoding: new Set() })
    const m = byModule.get(mod)
    m.pkgs.add(pkg)
    if (hasBuildable(pkgDir)) {
      m.build.add(pkg)
      if (isMain(pkgDir)) m.mains.add(pkg)
    }
    if (DECODING_PREFIXES.some((p) => `${pkgDir}/`.startsWith(p))) m.decoding.add(pkgDir)
  }
  return [...byModule.values()]
    .sort((a, b) => a.module.localeCompare(b.module))
    .map((m) => ({ module: m.module, pkgs: [...m.pkgs].sort(), build: [...m.build].sort(), mains: [...(m.mains ?? [])].sort(), decoding: [...m.decoding].sort() }))
}

/** Every *.test.mjs node --test runs: the ones in tools/, tools/theater/ and tools/theater/moves/ (repo-relative, sorted). <list>(dirRel) -> file names. */
export function nodeTestFiles(list) {
  const out = []
  for (const dir of ['tools', 'tools/theater', 'tools/theater/moves']) {
    for (const name of list(dir) ?? []) if (name.endsWith('.test.mjs')) out.push(`${dir}/${name}`)
  }
  return out.sort()
}

/** The web-relative paths vitest related takes: the changed sources, then the changed tests, then <extra> (repo-relative, deduped). */
export function vitestFiles(c, extra = []) {
  return [...new Set([...c.webCode, ...c.webTests, ...extra])].map((f) => f.slice('web/'.length))
}

// ---- env-gated test groups ----------------------------------------------------------------------
// Some web tests read a file the app builds on the user's machine, named by an environment variable;
// without it they skip, and a skip nobody sees let their expectations go stale while every check was
// green. check finds the file where the app writes it, checks its format against the Go writer's
// version, and either runs the group with the variable set (adding its tests to vitest related even
// when no changed file selected them) or prints why it did not. Nothing game-derived is in the
// repository: the file is found on the machine, only its path goes to the test run.

/**
 * The groups. <file> is relative to the app's data root; <version> names the Go constant the writer
 * stamps into the file's leading "version" field, and the file that declares it.
 */
export const GATED_GROUPS = [
  {
    name: 'reticle screens',
    env: 'RETICLE_SCREENS_JSON',
    file: 'assets/weapons-icons/halo_infinite/hud/reticle-screens.json',
    version: { go: 'internal/weaponicons/reticle_screens.go', name: 'ReticleScreensVersion' },
    tests: [
      'web/src/features/match-replay/model/reticleScreens.test.ts',
      'web/src/features/match-replay/model/shieldScreen.test.ts',
      'web/src/features/match-replay/ui/shieldBarPixels.test.ts',
    ],
  },
]

/**
 * The data roots the app would use, in the Go resolver's order (cmd/infinite-theater-3d/datadir.go,
 * dataDirFrom): IT3D_DATA_DIR, then the checkout's `data` folder (a worktree under `.worktrees`
 * climbs to the checkout that holds it, as repoRoot does), then %LOCALAPPDATA%\infinite-theater-3d\data.
 * The app takes the first; check looks in each, because the app that built the file may have run
 * from inside a checkout or outside one. <declaresModule>(dir) says whether dir's go.mod is this
 * repo's module. Returns [{ dir, how }].
 */
export function dataRoots({ env = {}, repoRoot, declaresModule = () => true }) {
  const out = []
  if (env.IT3D_DATA_DIR) out.push({ dir: env.IT3D_DATA_DIR, how: 'IT3D_DATA_DIR' })
  if (repoRoot) {
    let dir = repoRoot
    for (;;) {
      const parent = path.dirname(path.dirname(dir))
      if (path.basename(path.dirname(dir)).toLowerCase() !== '.worktrees' || parent === dir || !declaresModule(parent)) break
      dir = parent
    }
    out.push({ dir: path.join(dir, 'data'), how: "the checkout's data folder" })
  }
  if (env.LOCALAPPDATA) out.push({ dir: path.join(env.LOCALAPPDATA, 'infinite-theater-3d', 'data'), how: '%LOCALAPPDATA%' })
  return out
}

/**
 * Where a group's file is: the path its variable already names when set (it must exist), else the
 * first data root that holds it. <exists>(absPath). Returns { path, how } or { missing: reason }.
 */
export function findGatedInput(group, roots, { env = {}, exists }) {
  const base = path.basename(group.file)
  if (env[group.env]) return exists(env[group.env]) ? { path: env[group.env], how: group.env } : { missing: `${group.env} names ${env[group.env]}, which does not exist` }
  for (const r of roots) {
    const p = path.join(r.dir, ...group.file.split('/'))
    if (exists(p)) return { path: p, how: r.how }
  }
  return { missing: `no ${base} under ${roots.length ? roots.map((r) => r.dir).join(' or ') : 'any data root (no IT3D_DATA_DIR, checkout or LOCALAPPDATA)'}` }
}

/** The format version from a file's first bytes: the leading "version" field Go's writer puts first. null when absent. */
export function leadingVersion(head) {
  const m = /^﻿?\s*\{\s*"version"\s*:\s*(\d+)/.exec(String(head ?? ''))
  return m ? Number(m[1]) : null
}

/** An integer `const <name> = <n>` from Go source, null when it is not there. */
export function goConstInt(src, name) {
  const m = new RegExp(`\\bconst\\s+${name}\\s*=\\s*(\\d+)\\b`).exec(String(src ?? ''))
  return m ? Number(m[1]) : null
}

/**
 * What check does with a group: { run, env, tests, line }. <found> findGatedInput's answer,
 * <fileVersion> leadingVersion of the file's head, <codeVersion> goConstInt of the writer's source,
 * <tests> the group's test files that exist, <vitestRuns> whether the vitest step runs at all.
 * A skipped group's variable is cleared (null: removed from the child's environment), so a stale or
 * missing file the caller's own environment names is not read behind the SKIP.
 */
export function gatedPlan(group, { found, fileVersion = null, codeVersion = null, tests = group.tests, vitestRuns = true }) {
  const skip = (why) => ({ run: false, env: { [group.env]: null }, tests: [], line: `gated: ${group.name} SKIP: ${why}` })
  if (!vitestRuns) return skip('the vitest step did not run')
  if (!found || found.missing) return skip(found?.missing ?? `no ${path.basename(group.file)} found`)
  if (codeVersion == null) return skip(`no ${group.version.name} in ${group.version.go}`)
  if (fileVersion == null) return skip(`${found.path} has no leading "version" field`)
  if (fileVersion !== codeVersion) return skip(`format ${fileVersion}, the code wants ${codeVersion} (${found.path}; ${fileVersion < codeVersion ? 'the app rebuilds it on its next launch' : 'written by a newer build than this checkout: test on a checkout at least that new'})`)
  if (!tests.length) return skip(`none of its test files exist (${group.tests.join(', ')})`)
  return { run: true, env: { [group.env]: found.path }, tests, line: `gated: ${group.name} ran (${tests.length} files, format ${fileVersion}, ${found.how})` }
}

/**
 * One step's commands: [{ label, cwd (repo-relative, '' the root), file, args, env? }]. `file` and
 * `args` are what is spawned; a .cmd is run through `cmd.exe /d /s /c` by the caller (Node will
 * not spawn a .cmd directly). Paths in args are relative to cwd.
 */
/** Whether a `go test` run's output shows a package that ran a test: a name that matches none still ends in ok. */
export const goRan = (out) => /^ok\s(?!.*\[no tests to run\])/m.test(out)

/**
 * The tests in the changed Go test files, one entry per package: { tests: [{ module, pkg, names }],
 * left: [files whose build tag (game files, research) a check does not set] }. <read>(rel) is a file's text.
 */
export function goTestsOf(goFiles, goMods, read) {
  const by = new Map()
  const left = []
  for (const f of goFiles.filter((x) => x.endsWith('_test.go'))) {
    const text = read(f)
    const names = [...text.matchAll(/^func (Test(?![a-z])\w*)\(\w+ \*testing\.T\)/gm)].map((m) => m[1]).filter((n) => n !== 'TestMain')
    if (!names.length) continue
    const tag = /^\/\/go:build (.+)$/m.exec(text)?.[1]?.trim()
    if (tag && tag !== 'windows') { left.push(f); continue }
    const dir = path.posix.dirname(f)
    // The deepest module over it, as goPackages chose.
    const m = goMods.filter((x) => x.module === '' || dir === x.module || dir.startsWith(`${x.module}/`)).sort((a, b) => b.module.length - a.module.length)[0]
    if (!m) continue
    const rel = m.module === '' ? dir : dir.slice(m.module.length + 1)
    const pkg = rel === '' || rel === '.' ? '.' : `./${rel}`
    const key = `${m.module}:${pkg}`
    if (!by.has(key)) by.set(key, { module: m.module, pkg, names: [] })
    by.get(key).names.push(...names)
  }
  return { tests: [...by.values()], left }
}

export function commandsFor(step, { c, goMods = [], goRun = null, goTests = [], testFiles = [], goOut = null, node = 'node', gated = [] }) {
  const win = (p) => p.replace(/\//g, '\\')
  if (step === 'tsc') return [{ label: 'tsc', cwd: 'web', file: win('node_modules/.bin/tsc.cmd'), args: ['--noEmit', '-p', '.'] }]
  if (step === 'vitest') {
    // <gated> gatedPlan answers: the groups that run add their tests and set their variable; the
    // ones that skip clear theirs (null). A .cmd runs through cmd.exe, whose command line stops at
    // 8191 characters: a long diff is split into runs that each fit (VITEST_ARG_BUDGET).
    const env = Object.assign({}, ...gated.map((g) => g.env))
    const extra = gated.flatMap((g) => g.tests)
    const chunks = chunkArgs(vitestFiles(c, extra), VITEST_ARG_BUDGET)
    return chunks.map((files, i) => ({ label: chunks.length > 1 ? `vitest related (${i + 1}/${chunks.length})` : 'vitest related', cwd: 'web', file: win('node_modules/.bin/vitest.cmd'), args: ['related', '--run', ...files, '--maxWorkers=2'], ...(gated.length ? { env } : {}) }))
  }
  if (step === 'docs') return [{ label: 'moves --md', cwd: '', file: node, args: [win('tools/theater.mjs'), 'moves', '--md'] }]
  if (step === 'node') {
    return [
      // node --check: one file per call (a syntax error in a file no test imports still shows).
      ...c.toolsMjs.map((f) => ({ label: `node --check ${f}`, cwd: '', file: node, args: ['--check', win(f)] })),
      ...(testFiles.length ? [{ label: 'node --test', cwd: '', file: node, args: ['--test', '--test-reporter=tap', ...testFiles.map(win)] }] : []),
    ]
  }
  if (step === 'go') {
    const env = { GOMAXPROCS: '4' }
    const out = []
    for (const m of goMods) {
      const at = m.module || '.'
      // A main package is linked into the temp dir; a library is compiled with no output (`go build`
      // discards a non-main package's result, and `-o <dir>` refuses one).
      const mains = m.mains ?? m.build
      const libs = m.build.filter((p) => !mains.includes(p))
      if (mains.length) out.push({ label: `go build (${at})`, cwd: m.module, file: 'go', args: ['build', '-o', `${goOut}${path.sep}`, ...mains], env })
      if (libs.length) out.push({ label: `go build libraries (${at})`, cwd: m.module, file: 'go', args: ['build', ...libs], env })
      out.push({ label: `go vet (${at})`, cwd: m.module, file: 'go', args: ['vet', ...m.pkgs], env })
      if (goRun) out.push({ label: `go test -run (${at})`, cwd: m.module, file: 'go', args: ['test', ...m.pkgs, '-run', goRun, '-count=1'], env })
      else for (const t of goTests.filter((x) => x.module === m.module)) out.push({ label: `go test ${t.pkg} (${at})`, cwd: m.module, file: 'go', args: ['test', t.pkg, '-run', `^(${t.names.join('|')})$`, '-count=1'], env })
    }
    return out
  }
  throw new Error(`no step ${step}`)
}

/**
 * Whether a step runs, and why not: null when it runs, else the SKIP reason.
 * <c> the classes, <goMods> goPackages' answer, <skip> the --skip set.
 */
/**
 * sameText: two texts equal apart from line endings. A checkout with core.autocrlf holds the
 * generated move reference with CRLF while the generator writes LF, so a byte compare would call an
 * unchanged regenerate a change on one machine and not on another.
 */
export function sameText(a, b) {
  return a !== null && b !== null && a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n')
}

/**
 * docsOutcome: what the docs step leaves on disk and reports, from the move reference before and
 * after the regenerate. A check leaves the checkout as it found it: text equal apart from line
 * endings is written back byte for byte (`restore`), and a real difference is put back too unless
 * `keep` (--keep-docs), failing the step as stale. `restore` is the text to write back, `null` to
 * remove a file the regenerate created, `undefined` to leave the file as written.
 */
export function docsOutcome(before, after, keep) {
  if (sameText(before, after)) return { result: 'PASS', why: 'unchanged by the regenerate', restore: after === before ? undefined : before }
  if (keep) return { result: 'PASS', why: 'regenerated with changes, kept (--keep-docs): commit docs/theater-moves.md', restore: undefined }
  return { result: 'FAIL', why: 'docs/theater-moves.md is stale: rerun with --keep-docs to write it, then commit it (the checkout copy was put back)', restore: before }
}

/**
 * writeIfChanged: write `text` to `file` only when the file does not already hold it apart from
 * line endings; true when it wrote. An autocrlf checkout's CRLF copy is left byte for byte (and stat
 * for stat) as it was, so a regenerate never leaves the worktree looking modified.
 */
export function writeIfChanged(file, text, fsys = fs) {
  let disk = null
  try { disk = fsys.readFileSync(file, 'utf8') } catch {}
  if (sameText(disk, text)) return false
  fsys.writeFileSync(file, text)
  return true
}

/** The characters of file arguments one vitest command takes, well under cmd.exe's 8191. */
export const VITEST_ARG_BUDGET = 6000

/** chunkArgs: `args` in order, split into runs whose joined length (with spaces) stays within `budget`; never an empty run. */
export function chunkArgs(args, budget) {
  const out = []
  let run = []
  let len = 0
  for (const a of args) {
    if (run.length && len + a.length + 1 > budget) { out.push(run); run = []; len = 0 }
    run.push(a)
    len += a.length + 1
  }
  if (run.length) out.push(run)
  return out.length ? out : [[]]
}

/** findingsMissing: the commits ([{ sha, body }]) whose message carries no `Library-Finding:` trailer line. */
export function findingsMissing(commits) {
  return (commits ?? []).filter((c) => !/^Library-Finding:/m.test(c.body ?? ''))
}

/** goAbsentReason: the go step's skip reason when probing `go version` found no go on PATH, else null. */
export function goAbsentReason(probe) {
  return probe?.error?.code === 'ENOENT' ? 'go is not on PATH on this machine' : null
}

export function skipReason(step, { c, goMods, skip }) {
  if (skip.has(step)) return '--skip'
  if (step === 'tsc') return c.web.length ? null : 'no web/ file changed'
  if (step === 'vitest') return c.webCode.length || c.webTests.length ? null : 'no web source or test changed'
  if (step === 'docs') return c.registry.length ? null : 'the registry did not change'
  if (step === 'node') return c.tools.length ? null : 'no tools/ file changed'
  if (step === 'go') return goMods.length ? null : 'no Go package changed'
  return `no step ${step}`
}

/**
 * The web lockfile check, run before any web step: `npm ci --dry-run` reads package.json against
 * package-lock.json and refuses when they disagree, in about a second, writing nothing. A lockfile
 * missing entries made every worktree's `npm ci` fail (2026-12-21, @emnapi for rolldown's wasm binding).
 */
export const LOCKFILE_CHECK = { label: 'npm ci --dry-run', cwd: 'web', file: 'npm.cmd', args: ['ci', '--dry-run', '--ignore-scripts', '--no-audit', '--no-fund'] }

/** From `npm ci --dry-run`'s output: null when package.json and the lockfile agree, else what is missing or wrong. */
export function lockfileDisagreement(out) {
  const text = String(out ?? '')
  if (!/can only install packages when your package\.json and package-lock\.json/.test(text)) return null
  const what = text.split(/\r?\n/).map((l) => l.replace(/^npm error\s*/, '').trim()).filter((l) => /^(Missing|Invalid):/.test(l))
  return what.length ? what.join('; ') : 'package.json and package-lock.json disagree'
}

/** A command line as printed: the file and its args, an arg with a space or quote quoted. */
export function commandLine(cmd) {
  const q = (a) => (/[\s"']/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)
  return `${cmd.cwd ? `(in ${cmd.cwd}) ` : ''}${[cmd.file, ...cmd.args].map(q).join(' ')}`
}

/** The last <n> non-empty lines of a step's output. */
export function tail(text, n = 12) {
  return String(text ?? '').split(/\r?\n/).filter((l) => l.trim()).slice(-n)
}

/**
 * The tests that failed in a `node --test` TAP output, in order: [{ file, line, name, error }]. One
 * that failed only through its own subtests is left out (they are listed). A file that never ran or
 * ended by itself is named by its path. `error` is the message's first lines on one line.
 */
export function failedNodeTests(out) {
  const lines = String(out ?? '').split(/\r?\n/)
  const found = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)not ok \d+ - (.*)$/.exec(lines[i])
    if (!m || /# (SKIP|TODO)\b/i.test(m[2])) continue
    const f = { file: '', line: 0, name: m[2].replaceAll('\\\\', '\\'), error: '' }
    let through = false
    for (i++; i < lines.length && lines[i].trim() !== '...'; i++) {
      const [, key, value] = /^\s*(\w+): (.*)$/.exec(lines[i]) ?? []
      if (key === 'location' && !f.file) {
        const at = /^'(.*):(\d+):\d+'$/.exec(value)
        if (at) { f.file = at[1].replaceAll('\\\\', '\\'); f.line = Number(at[2]) }
      } else if (key === 'failureType') through = value.includes('subtestsFailed')
      else if (key === 'error' && !f.error) {
        if (!/^[|>]/.test(value)) f.error = value.replace(/^'(.*)'$/, '$1')
        else {
          const deep = /^\s*/.exec(lines[i])[0].length
          const text = []
          while (i + 1 < lines.length && (!lines[i + 1].trim() || /^\s*/.exec(lines[i + 1])[0].length > deep)) text.push(lines[++i].trim())
          f.error = text.filter(Boolean).slice(0, 4).join(' ')
        }
      }
    }
    if (!through) found.push(f)
  }
  return found
}

/**
 * The tests that failed in a vitest run's output, in order, once each: [{ file, name, error }]. <file>
 * is web-relative; a file that failed to load has no test name.
 */
export function failedVitestTests(out) {
  const lines = String(out ?? '').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)
  const found = new Map()
  lines.forEach((l, i) => {
    const m = /^\s*FAIL\s+(\S+\.test\.[cm]?[jt]sx?)(?:\s+>\s+(.*?)|\s+\[.*\])?\s*$/.exec(l)
    if (!m) return
    const key = `${m[1]} ${m[2] ?? ''}`
    // Tests that failed for one reason share it: the reason follows the last of their lines.
    const error = lines.slice(i + 1).find((x) => x.trim() && !/^\s*FAIL\s/.test(x))?.trim() ?? ''
    if (!found.has(key)) found.set(key, { file: m[1], name: m[2] ?? '', error })
  })
  return [...found.values()]
}

/**
 * The table: one row per step, PASS / FAIL / SKIP (why), ms. Rows: [{ step, result, ms, why }], or
 * a note under its step, [{ step, note }] (the gated groups under vitest), printed as the step and
 * the note: it has no result and never fails the check.
 */
export function checkTable(rows) {
  const w = Math.max(4, ...rows.map((r) => r.step.length))
  const out = [`${'step'.padEnd(w)}  result  ${'ms'.padStart(7)}  detail`]
  for (const r of rows) {
    if (r.note != null) { out.push(`${r.step.padEnd(w)}  ${r.note}`.trimEnd()); continue }
    out.push(`${r.step.padEnd(w)}  ${r.result.padEnd(6)}  ${String(r.ms ?? 0).padStart(7)}  ${r.why ?? ''}`.trimEnd())
  }
  return out
}

/** The exit code: 7 when any row FAILs, else 0. */
export function checkCode(rows) {
  return rows.some((r) => r.result === 'FAIL') ? 7 : 0
}

/**
 * treeLeftovers: what a check run left in the checkout, from `git status --porcelain
 * --untracked-files=all` before and after it. `remove`: untracked files that appeared during the run
 * with zero bytes (`sizeOf`: a path's size, null when gone), which nothing a step writes on purpose
 * leaves behind; `changed`: every other entry that was not there before (a check leaves the tree as
 * it found it, so these FAIL the run, named).
 */
export function treeLeftovers(before, after, sizeOf) {
  const lines = (s) => (s ?? '').split(/\r?\n/).filter(Boolean)
  const had = new Set(lines(before))
  const remove = []
  const changed = []
  for (const l of lines(after)) {
    if (had.has(l)) continue
    const file = l.slice(3)
    if (l.startsWith('?? ') && sizeOf(file) === 0) remove.push(file)
    else changed.push(l)
  }
  return { remove, changed }
}