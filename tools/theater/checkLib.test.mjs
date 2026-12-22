// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// checkLib.test.mjs — the pure parts of `theater.mjs check` (node --test), with fake git output:
// the base choice, changed-file classing, the Go package list and each step's command line.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { changedFiles, checkCode, checkTable, chunkArgs, classify, commandsFor, dataRoots, docsOutcome, failedNodeTests, failedVitestTests, findGatedInput, findingsMissing, GATED_GROUPS, gatedPlan, goAbsentReason, goConstInt, goPackages, goRan, goTestsOf, leadingVersion, lockfileDisagreement, nodeTestFiles, parseSkip, resolveBase, sameText, skipReason, STEPS, treeLeftovers, vitestFiles, writeIfChanged } from './checkLib.mjs'

/** A fake git: <answers> maps an argv joined by spaces to its stdout; anything else exits 1. */
const fakeGit = (answers) => (args) => {
  const k = args.join(' ')
  return k in answers ? { code: 0, out: answers[k], err: '' } : { code: 1, out: '', err: `fatal: no answer for ${k}` }
}

test('base: the merge-base with origin/main when git config theater.checkBase is unset', () => {
  const git = fakeGit({ 'rev-parse --verify --quiet origin/main^{commit}': 'bbb\n', 'merge-base HEAD origin/main': 'm2\n' })
  assert.deepEqual(resolveBase(git), { ref: 'm2', sha: 'm2', how: 'merge-base HEAD origin/main' })
})

test('base: the merge-base with the integration branch git config theater.checkBase names', () => {
  const git = fakeGit({
    'config --get theater.checkBase': 'feat/integration\n',
    'rev-parse --verify --quiet feat/integration^{commit}': 'aaa\n',
    'rev-parse --verify --quiet origin/main^{commit}': 'bbb\n',
    'merge-base HEAD feat/integration': 'm1\n',
    'merge-base HEAD origin/main': 'm2\n',
  })
  assert.deepEqual(resolveBase(git), { ref: 'm1', sha: 'm1', how: 'merge-base HEAD feat/integration (git config theater.checkBase)' })
})

test('base: a theater.checkBase that is not a commit here is refused, never passed over for origin/main', () => {
  const git = fakeGit({
    'config --get theater.checkBase': 'feat/gone\n',
    'rev-parse --verify --quiet origin/main^{commit}': 'bbb\n',
    'merge-base HEAD origin/main': 'm2\n',
  })
  assert.match(resolveBase(git).error, /theater\.checkBase names feat\/gone, which is not a commit here/)
})

test('base: when HEAD is a merge, its first parent (the merge brought in that diff)', () => {
  const git = fakeGit({
    'rev-parse --verify --quiet HEAD^2^{commit}': 'p2\n',
    'rev-parse --verify --quiet HEAD^1^{commit}': 'p1\n',
    'config --get theater.checkBase': 'feat/integration\n',
    'rev-parse --verify --quiet feat/integration^{commit}': 'aaa\n',
    'merge-base HEAD feat/integration': 'm1\n',
  })
  assert.deepEqual(resolveBase(git), { ref: 'HEAD^1', sha: 'p1', how: 'HEAD is a merge: its first parent (what the merge brought in)' })
  // an explicit --base still wins over the merge rule
  assert.equal(resolveBase(fakeGit({ 'rev-parse --verify --quiet HEAD^2^{commit}': 'p2\n', 'rev-parse --verify --quiet m1^{commit}': 'm1\n' }), 'm1').how, '--base m1')
})

test('base: an explicit --base is used as given, and refused when it is not a commit', () => {
  const git = fakeGit({ 'rev-parse --verify --quiet HEAD^{commit}': 'h\n' })
  assert.deepEqual(resolveBase(git, 'HEAD'), { ref: 'HEAD', sha: 'h', how: '--base HEAD' })
  assert.match(resolveBase(git, 'nope').error, /--base nope is not a commit/)
  assert.match(resolveBase(fakeGit({})).error, /pass --base/)
})

test('changed files: committed diff plus uncommitted and untracked, deduplicated; --committed only the first', () => {
  const git = fakeGit({
    'diff --name-only --no-renames B HEAD': 'web/src/a.ts\ntools/theater/x.mjs\n',
    'diff --name-only --no-renames HEAD': 'web/src/a.ts\r\ninternal/meshbuild/m.go\n',
    'ls-files --others --exclude-standard': 'tools/theater/x.test.mjs\n',
  })
  assert.deepEqual(changedFiles(git, 'B').files, ['internal/meshbuild/m.go', 'tools/theater/x.mjs', 'tools/theater/x.test.mjs', 'web/src/a.ts'])
  assert.deepEqual(changedFiles(git, 'B', { committedOnly: true }).files, ['tools/theater/x.mjs', 'web/src/a.ts'])
  assert.match(changedFiles(fakeGit({}), 'B').error, /^git diff --name-only/)
})

test('classing: web sources and tests apart, deleted files kept for the trigger only, registry files', () => {
  const gone = new Set(['web/src/old.ts'])
  const c = classify([
    'web/src/a.ts', 'web/src/a.test.ts', 'web/src/b.spec.tsx', 'web/src/old.ts', 'web/package.json', 'web/node_modules/x/y.js',
    'tools/theater/moves/look.mjs', 'tools/theater/registry.mjs', 'tools/theater/moves/state.test.mjs', 'tools/live-scene.mjs', 'tools/x.ps1',
    'internal/weapons/w.go', 'internal/x/testdata/t.go', 'docs/TODO.md',
  ], (f) => !gone.has(f))
  assert.deepEqual(c.web, ['web/src/a.ts', 'web/src/a.test.ts', 'web/src/b.spec.tsx', 'web/src/old.ts', 'web/package.json'])
  assert.deepEqual(c.webCode, ['web/src/a.ts'])
  assert.deepEqual(c.webTests, ['web/src/a.test.ts', 'web/src/b.spec.tsx'])
  assert.deepEqual(c.registry, ['tools/theater/moves/look.mjs', 'tools/theater/registry.mjs'])
  assert.deepEqual(c.toolsMjs, ['tools/theater/moves/look.mjs', 'tools/theater/registry.mjs', 'tools/theater/moves/state.test.mjs', 'tools/live-scene.mjs'])
  assert.equal(c.tools.length, 5)
  assert.deepEqual(c.goFiles, ['internal/weapons/w.go'])
  assert.deepEqual(vitestFiles(c), ['src/a.ts', 'src/a.test.ts', 'src/b.spec.tsx'])
})

test('go packages: grouped by module (third_party modules apart), test-only packages vetted not built, decoding named', () => {
  const mods = new Set(['third_party/map-images'])
  const mods2 = goPackages(
    ['internal/weapons/w.go', 'internal/weapons/w_test.go', 'cmd/infinite-theater-3d/serve.go', 'third_party/map-images/pkg/a/a.go', 'internal/onlytests/x_test.go', 'main.go'],
    (d) => mods.has(d),
    (d) => d !== 'internal/onlytests',
    (d) => d === '' || d === 'cmd/infinite-theater-3d',
  )
  assert.deepEqual(mods2, [
    { module: '', pkgs: ['.', './cmd/infinite-theater-3d', './internal/onlytests', './internal/weapons'], build: ['.', './cmd/infinite-theater-3d', './internal/weapons'], mains: ['.', './cmd/infinite-theater-3d'], decoding: ['internal/weapons'] },
    { module: 'third_party/map-images', pkgs: ['./pkg/a'], build: ['./pkg/a'], mains: [], decoding: ['third_party/map-images/pkg/a'] },
  ])
})

test('node --test files: every *.test.mjs in tools, tools/theater and tools/theater/moves, named one by one', () => {
  const dirs = { tools: ['aidLib.test.mjs', 'theater.mjs'], 'tools/theater': ['checkLib.test.mjs', 'checkLib.mjs'], 'tools/theater/moves': ['state.test.mjs'] }
  assert.deepEqual(nodeTestFiles((d) => dirs[d]), ['tools/aidLib.test.mjs', 'tools/theater/checkLib.test.mjs', 'tools/theater/moves/state.test.mjs'])
})

test('command lines: web\'s own tsc and vitest related from web, never npx; go into a temp output, tests only with -run', () => {
  const c = classify(['web/src/a.ts', 'web/src/a.test.ts', 'tools/theater/checkLib.mjs'])
  const [tsc] = commandsFor('tsc', { c })
  assert.deepEqual([tsc.cwd, tsc.file, tsc.args], ['web', 'node_modules\\.bin\\tsc.cmd', ['--noEmit', '-p', '.']])
  const [vt] = commandsFor('vitest', { c })
  assert.deepEqual([vt.cwd, vt.file, vt.args], ['web', 'node_modules\\.bin\\vitest.cmd', ['related', '--run', 'src/a.ts', 'src/a.test.ts', '--maxWorkers=2']])
  const node = commandsFor('node', { c, testFiles: ['tools/theater/checkLib.test.mjs'], node: 'node' })
  assert.deepEqual(node.map((x) => x.args), [['--check', 'tools\\theater\\checkLib.mjs'], ['--test', '--test-reporter=tap', 'tools\\theater\\checkLib.test.mjs']])
  const goMods = [{ module: '', pkgs: ['./internal/weapons'], build: ['./internal/weapons'], decoding: [] }]
  const noRun = commandsFor('go', { c, goMods, goOut: 'T' })
  assert.deepEqual(noRun.map((x) => x.args[0]), ['build', 'vet'])
  assert.ok(noRun[0].args.includes('-o') && noRun[0].args[noRun[0].args.indexOf('-o') + 1].startsWith('T'))
  assert.equal(noRun[0].env.GOMAXPROCS, '4')
  const withRun = commandsFor('go', { c, goMods, goOut: 'T', goRun: 'TestA|TestB' })
  assert.deepEqual(withRun[2].args, ['test', './internal/weapons', '-run', 'TestA|TestB', '-count=1'])
  for (const cmd of [tsc, vt, ...node, ...withRun]) assert.ok(!/npx/.test(cmd.file) && !cmd.args.includes('npx'))
})

test('skips: nothing changed skips every step; --skip names only known steps', () => {
  const c = classify([])
  for (const s of STEPS) assert.ok(skipReason(s, { c, goMods: [], skip: new Set() }))
  assert.equal(skipReason('tsc', { c: classify(['web/package.json']), goMods: [], skip: new Set() }), null)
  assert.equal(skipReason('vitest', { c: classify(['web/package.json']), goMods: [], skip: new Set() }), 'no web source or test changed')
  assert.equal(skipReason('tsc', { c: classify(['web/a.ts']), goMods: [], skip: new Set(['tsc']) }), '--skip')
  assert.deepEqual([...parseSkip('tsc, go').skip], ['tsc', 'go'])
  assert.match(parseSkip('tsc,lint').error, /got "lint"/)
})

test('table and exit: 7 on any FAIL, else 0', () => {
  const rows = [{ step: 'tsc', result: 'PASS', ms: 10, why: 'no errors' }, { step: 'go', result: 'SKIP', ms: 0, why: 'no Go package changed' }]
  assert.equal(checkCode(rows), 0)
  assert.equal(checkCode([...rows, { step: 'node', result: 'FAIL', ms: 5, why: 'node --test exit 1' }]), 7)
  const t = checkTable(rows)
  assert.match(t[1], /^tsc\s+PASS\s+10\s+no errors$/)
  assert.match(t[2], /^go\s+SKIP\s+0\s+no Go package changed$/)
})

test('table: a gated note prints under its step, has no result and never fails the check', () => {
  const rows = [{ step: 'vitest', result: 'PASS', ms: 9, why: 'related' }, { step: 'vitest', note: 'gated: reticle screens SKIP: format 5, the code wants 7' }]
  assert.equal(checkCode(rows), 0)
  assert.equal(checkTable(rows)[2], 'vitest  gated: reticle screens SKIP: format 5, the code wants 7')
})

// ---- env-gated groups (the file system mocked: <exists> is a set of paths) ----
const RS = GATED_GROUPS.find((g) => g.env === 'RETICLE_SCREENS_JSON')
const CO = path.join(path.sep, 'src', 'checkout')
const WT = path.join(CO, '.worktrees', 'one')
const LAD = path.join(path.sep, 'local')
const rsUnder = (dataDir) => path.join(dataDir, 'assets', 'weapons-icons', 'halo_infinite', 'hud', 'reticle-screens.json')

test('dataRoots: IT3D_DATA_DIR, the checkout data folder (a worktree climbs to its checkout), then LOCALAPPDATA', () => {
  const roots = dataRoots({ env: { IT3D_DATA_DIR: path.join(path.sep, 'mine'), LOCALAPPDATA: LAD }, repoRoot: WT, declaresModule: (d) => d === CO })
  assert.deepEqual(roots, [
    { dir: path.join(path.sep, 'mine'), how: 'IT3D_DATA_DIR' },
    { dir: path.join(CO, 'data'), how: "the checkout's data folder" },
    { dir: path.join(LAD, 'infinite-theater-3d', 'data'), how: '%LOCALAPPDATA%' },
  ])
  // a worktree whose parent folder is not this module's checkout keeps its own data folder
  assert.equal(dataRoots({ env: {}, repoRoot: WT, declaresModule: () => false })[0].dir, path.join(WT, 'data'))
  // a worktree nested in a worktree climbs level by level
  assert.equal(dataRoots({ env: {}, repoRoot: path.join(WT, '.worktrees', 'two'), declaresModule: (d) => d === CO || d === WT })[0].dir, path.join(CO, 'data'))
})

test('findGatedInput: the first data root holding the file; the variable when set; else why not', () => {
  const roots = dataRoots({ env: { LOCALAPPDATA: LAD }, repoRoot: CO })
  const inLocal = new Set([rsUnder(path.join(LAD, 'infinite-theater-3d', 'data'))])
  assert.deepEqual(findGatedInput(RS, roots, { env: {}, exists: (p) => inLocal.has(p) }), { path: [...inLocal][0], how: '%LOCALAPPDATA%' })
  const both = new Set([...inLocal, rsUnder(path.join(CO, 'data'))])
  assert.equal(findGatedInput(RS, roots, { env: {}, exists: (p) => both.has(p) }).how, "the checkout's data folder")
  const none = findGatedInput(RS, roots, { env: {}, exists: () => false })
  assert.match(none.missing, /^no reticle-screens\.json under /)
  assert.ok(none.missing.includes(path.join(CO, 'data')))
  const named = path.join(path.sep, 'elsewhere', 'reticle-screens.json')
  assert.deepEqual(findGatedInput(RS, roots, { env: { RETICLE_SCREENS_JSON: named }, exists: (p) => p === named }), { path: named, how: 'RETICLE_SCREENS_JSON' })
  assert.match(findGatedInput(RS, roots, { env: { RETICLE_SCREENS_JSON: named }, exists: () => false }).missing, /names .* which does not exist/)
})

test('versions: the leading "version" of the file, the Go constant from its source', () => {
  assert.equal(leadingVersion('{"version":9,"template":{"nodes":['), 9)
  assert.equal(leadingVersion('﻿{ "version" : 12 }'), 12)
  assert.equal(leadingVersion('{"template":{},"version":9}'), null)
  assert.equal(leadingVersion(''), null)
  assert.equal(goConstInt('// doc\nconst ReticleScreensVersion = 9\n', 'ReticleScreensVersion'), 9)
  assert.equal(goConstInt('const ReticleScreensVersionX = 9', 'ReticleScreensVersion'), null)
})

test('gatedPlan: runs with the variable set when the format matches; every SKIP says why and clears the variable', () => {
  const found = { path: rsUnder(path.join(CO, 'data')), how: "the checkout's data folder" }
  const ran = gatedPlan(RS, { found, fileVersion: 7, codeVersion: 7 })
  assert.equal(ran.run, true)
  assert.deepEqual(ran.env, { RETICLE_SCREENS_JSON: found.path })
  assert.deepEqual(ran.tests, RS.tests)
  assert.equal(ran.line, `gated: reticle screens ran (3 files, format 7, the checkout's data folder)`)
  const stale = gatedPlan(RS, { found, fileVersion: 5, codeVersion: 7 })
  assert.equal(stale.run, false)
  assert.match(stale.line, /^gated: reticle screens SKIP: format 5, the code wants 7 .*rebuilds it on its next launch/)
  const newer = gatedPlan(RS, { found, fileVersion: 10, codeVersion: 9 })
  assert.match(newer.line, /format 10, the code wants 9 .*written by a newer build than this checkout/)
  assert.deepEqual(stale.env, { RETICLE_SCREENS_JSON: null })
  assert.deepEqual(stale.tests, [])
  assert.match(gatedPlan(RS, { found: { missing: 'no reticle-screens.json under X' } }).line, /SKIP: no reticle-screens\.json under X$/)
  assert.match(gatedPlan(RS, { found, fileVersion: null, codeVersion: 7 }).line, /SKIP: .* has no leading "version" field$/)
  assert.match(gatedPlan(RS, { found, fileVersion: 7, codeVersion: null }).line, /SKIP: no ReticleScreensVersion in internal\/weaponicons\/reticle_screens\.go$/)
  assert.match(gatedPlan(RS, { vitestRuns: false }).line, /SKIP: the vitest step did not run$/)
  assert.match(gatedPlan(RS, { found, fileVersion: 7, codeVersion: 7, tests: [] }).line, /SKIP: none of its test files exist/)
})

test('vitest command: a running group adds its tests (deduped) and its variable; a skipped one clears it', () => {
  const c = classify(['web/src/features/match-replay/model/shieldScreen.test.ts', 'web/src/a.ts'])
  const found = { path: rsUnder(path.join(CO, 'data')), how: 'x' }
  const [vt] = commandsFor('vitest', { c, gated: [gatedPlan(RS, { found, fileVersion: 7, codeVersion: 7 })] })
  assert.deepEqual(vt.args, ['related', '--run', 'src/a.ts', 'src/features/match-replay/model/shieldScreen.test.ts',
    'src/features/match-replay/model/reticleScreens.test.ts', 'src/features/match-replay/ui/shieldBarPixels.test.ts', '--maxWorkers=2'])
  assert.deepEqual(vt.env, { RETICLE_SCREENS_JSON: found.path })
  const [skipped] = commandsFor('vitest', { c, gated: [gatedPlan(RS, { found, fileVersion: 5, codeVersion: 7 })] })
  assert.deepEqual(skipped.args, ['related', '--run', 'src/a.ts', 'src/features/match-replay/model/shieldScreen.test.ts', '--maxWorkers=2'])
  assert.deepEqual(skipped.env, { RETICLE_SCREENS_JSON: null })
})

test('lockfileDisagreement: names what npm ci says is missing, null when the lockfile agrees', () => {
  const refused = [
    'npm error code EUSAGE',
    'npm error',
    'npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are',
    'npm error in sync. Please update your lock file with `npm install` before continuing.',
    'npm error',
    'npm error Missing: @emnapi/wasi-threads@2.2.0 from lock file',
    'npm error Missing: @emnapi/core@2.0.0-beta.2 from lock file',
  ].join('\r\n')
  assert.equal(lockfileDisagreement(refused), 'Missing: @emnapi/wasi-threads@2.2.0 from lock file; Missing: @emnapi/core@2.0.0-beta.2 from lock file')
  assert.equal(lockfileDisagreement('up to date in 766ms'), null)
  assert.equal(lockfileDisagreement('npm error code ENOTFOUND (offline)'), null)
})

test('the docs compare ignores line endings, so an autocrlf checkout reads unchanged', () => {
  assert.equal(sameText('a\r\nb\r\n', 'a\nb\n'), true)
  assert.equal(sameText('a\nb\n', 'a\nc\n'), false)
  assert.equal(sameText(null, 'a'), false)
})

test('the go step skips, named, on a machine without go on PATH', () => {
  assert.equal(goAbsentReason({ error: { code: 'ENOENT' } }), 'go is not on PATH on this machine')
  assert.equal(goAbsentReason({ status: 0 }), null)
  assert.equal(goAbsentReason({ error: { code: 'EACCES' } }), null)
})

test('the docs step leaves the checkout as it found it', () => {
  assert.deepEqual(docsOutcome('a\nb\n', 'a\nb\n', false), { result: 'PASS', why: 'unchanged by the regenerate', restore: undefined })
  assert.equal(docsOutcome('a\r\nb\r\n', 'a\nb\n', false).restore, 'a\r\nb\r\n')
  const stale = docsOutcome('a\n', 'b\n', false)
  assert.equal(stale.result, 'FAIL')
  assert.equal(stale.restore, 'a\n')
  assert.equal(docsOutcome(null, 'b\n', false).restore, null)
  const kept = docsOutcome('a\n', 'b\n', true)
  assert.equal(kept.result, 'PASS')
  assert.equal(kept.restore, undefined)
})

test('a regenerate equal apart from line endings leaves the CRLF file byte for byte and stat for stat', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-docs-'))
  const file = path.join(dir, 'moves.md')
  fs.writeFileSync(file, 'a\r\nb\r\n')
  const old = new Date(Date.now() - 60000)
  fs.utimesSync(file, old, old)
  const before = fs.statSync(file).mtimeMs
  assert.equal(writeIfChanged(file, 'a\nb\n'), false)
  assert.deepEqual(fs.readFileSync(file), Buffer.from('a\r\nb\r\n'))
  assert.equal(fs.statSync(file).mtimeMs, before)
  assert.equal(writeIfChanged(file, 'a\nc\n'), true)
  assert.equal(fs.readFileSync(file, 'utf8'), 'a\nc\n')
  fs.rmSync(file)
  fs.rmdirSync(dir)
})

test('go build: a main package links into the temp dir, a library compiles with no -o', () => {
  const c = classify(['internal/weaponicons/a.go', 'cmd/infinite-theater-3d/serve.go'])
  const goMods = [{ module: '', pkgs: ['./cmd/infinite-theater-3d', './internal/weaponicons'], build: ['./cmd/infinite-theater-3d', './internal/weaponicons'], mains: ['./cmd/infinite-theater-3d'], decoding: [] }]
  const cmds = commandsFor('go', { c, goMods, goOut: 'T' })
  assert.deepEqual(cmds.map((x) => x.args), [
    ['build', '-o', `T${path.sep}`, './cmd/infinite-theater-3d'],
    ['build', './internal/weaponicons'],
    ['vet', './cmd/infinite-theater-3d', './internal/weaponicons'],
  ])
})

test('vitest related: a long diff is split into runs that each fit cmd.exe', () => {
  assert.deepEqual(chunkArgs(['aaaa', 'bbbb', 'cccc'], 10), [['aaaa', 'bbbb'], ['cccc']])
  assert.deepEqual(chunkArgs([], 10), [[]])
  const many = Array.from({ length: 300 }, (_, i) => `web/src/features/match-replay/scene3d/file${i}.ts`)
  const cmds = commandsFor('vitest', { c: classify(many) })
  assert.ok(cmds.length > 1)
  for (const cmd of cmds) assert.ok(cmd.args.join(' ').length < 8000)
  assert.equal(cmds.flatMap((x) => x.args.filter((a) => a.startsWith('src/'))).length, 300)
})

test('a merge brings its own Library-Finding trailers: only commits without one are named', () => {
  const commits = [{ sha: 'a1', body: 'fix(x): y\n\nLibrary-Finding: none\n' }, { sha: 'b2', body: 'feat(x): z\n' }]
  assert.deepEqual(findingsMissing(commits).map((c) => c.sha), ['b2'])
  assert.deepEqual(findingsMissing([commits[0]]), [])
})

test('treeLeftovers: an empty file a run left is removed, any other new entry is named', () => {
  const before = ' M tools/a.mjs\n?? notes.txt'
  const after = ' M tools/a.mjs\n?? notes.txt\n?? slotBackdrop.test.ts\n?? web/out.log\n M docs/theater-moves.md'
  const sizes = { 'slotBackdrop.test.ts': 0, 'web/out.log': 12 }
  assert.deepEqual(treeLeftovers(before, after, (f) => sizes[f] ?? null), { remove: ['slotBackdrop.test.ts'], changed: ['?? web/out.log', ' M docs/theater-moves.md'] })
  assert.deepEqual(treeLeftovers(before, before, () => 0), { remove: [], changed: [] })
  assert.deepEqual(treeLeftovers('', '?? x.ts', () => 0), { remove: ['x.ts'], changed: [] })
})

test('failedNodeTests: each failing test by file and line, not the ones that only hold it', () => {
  const tap = String.raw`TAP version 13
    # Subtest: inner
    not ok 1 - inner
      ---
      location: 'P:\\x\\a.test.mjs:3:38'
      failureType: 'testCodeFailure'
      error: |-
        Expected values to be strictly equal:

        1 !== 2

      code: 'ERR_ASSERTION'
      ...
    1..1
not ok 1 - outer
  ---
  location: 'P:\\x\\a.test.mjs:2:1'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
ok 2 - fine
  ---
  duration_ms: 0.1
  ...
not ok 3 - later # TODO
  ---
  location: 'P:\\x\\a.test.mjs:9:1'
  ...
not ok 4 - P:\\x\\b.test.mjs
  ---
  location: 'P:\\x\\b.test.mjs:1:1'
  failureType: 'testCodeFailure'
  error: 'test failed'
  ...`
  const bs = String.fromCharCode(92)
  assert.deepEqual(failedNodeTests(tap), [
    { file: ['P:', 'x', 'a.test.mjs'].join(bs), line: 3, name: 'inner', error: 'Expected values to be strictly equal: 1 !== 2' },
    { file: ['P:', 'x', 'b.test.mjs'].join(bs), line: 1, name: ['P:', 'x', 'b.test.mjs'].join(bs), error: 'test failed' },
  ])
  assert.deepEqual(failedNodeTests('ok 1 - fine'), [])
})

test('goTestsOf: the tests of the changed test files, per package; a tagged file is named, not run', () => {
  const text = {
    'cmd/app/a_test.go': 'package main\nfunc TestOne(t *testing.T) {}\nfunc TestMain(m *testing.M) {}\nfunc helper() {}\nfunc Testify(t *testing.T) {}\n',
    'cmd/app/b_test.go': '//go:build windows\n\npackage main\nfunc TestTwo(t *testing.T) {}\n',
    'cmd/app/a.go': 'package main\nfunc TestNot(t *testing.T) {}\n',
    'third_party/x/lib/c_test.go': 'package lib\nfunc TestThree(tt *testing.T) {}\n',
    'internal/g_test.go': '//go:build gamefiles\n\npackage internal\nfunc TestGame(t *testing.T) {}\n',
  }
  const goFiles = Object.keys(text)
  const goMods = goPackages(goFiles, (d) => d === 'third_party/x')
  const got = goTestsOf(goFiles, goMods, (f) => text[f])
  assert.deepEqual(got, { tests: [{ module: '', pkg: './cmd/app', names: ['TestOne', 'TestTwo'] }, { module: 'third_party/x', pkg: './lib', names: ['TestThree'] }], left: ['internal/g_test.go'] })
  const c = classify(goFiles)
  const runs = commandsFor('go', { c, goMods, goTests: got.tests, goOut: 'T' }).filter((x) => x.args[0] === 'test')
  assert.deepEqual(runs.map((x) => [x.cwd, ...x.args]), [['', 'test', './cmd/app', '-run', '^(TestOne|TestTwo)$', '-count=1'], ['third_party/x', 'test', './lib', '-run', '^(TestThree)$', '-count=1']])
})

test('goRan: a run whose names matched nothing ran no test, though go says ok', () => {
  assert.equal(goRan('ok  \tx/y\t0.5s\n'), true)
  assert.equal(goRan('ok  \tx/y\t0.5s [no tests to run]\n?   \tx/z\t[no test files]\n'), false)
  assert.equal(goRan('ok  \tx/y\t0.5s [no tests to run]\nok  \tx/z\t0.1s\n'), true)
})

test('failedVitestTests names each failing test and file once, colors aside', () => {
  const out = [
    ' \x1b[31m❯\x1b[39m src/a/one.test.ts (3 tests | 2 failed) 12ms',
    '⎯⎯⎯ Failed Suites 1 ⎯⎯⎯',
    ' \x1b[41m FAIL \x1b[49m src/b/two.test.tsx [ src/b/two.test.tsx ]',
    "Error: Cannot find module './gone'",
    '⎯⎯⎯ Failed Tests 2 ⎯⎯⎯',
    ' FAIL  src/a/one.test.ts > the group > adds',
    ' FAIL  src/a/one.test.ts > the group > takes away',
    'AssertionError: expected 1 to be 2',
    ' FAIL  src/a/one.test.ts > the group > adds',
    '      Tests  2 failed | 1 passed (3)',
  ].join('\r\n')
  assert.deepEqual(failedVitestTests(out), [
    { file: 'src/b/two.test.tsx', name: '', error: "Error: Cannot find module './gone'" },
    { file: 'src/a/one.test.ts', name: 'the group > adds', error: 'AssertionError: expected 1 to be 2' },
    { file: 'src/a/one.test.ts', name: 'the group > takes away', error: 'AssertionError: expected 1 to be 2' },
  ])
  assert.deepEqual(failedVitestTests(' Tests  4 passed (4)'), [])
})
