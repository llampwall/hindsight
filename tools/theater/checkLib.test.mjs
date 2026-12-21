// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// checkLib.test.mjs — the pure parts of `theater.mjs check` (node --test), with fake git output:
// the base choice, changed-file classing, the Go package list and each step's command line.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { STEPS, changedFiles, checkCode, checkTable, classify, commandsFor, chunkArgs, docsOutcome, findingsMissing, goAbsentReason, goPackages, lockfileDisagreement, nodeTestFiles, parseSkip, resolveBase, sameText, skipReason, vitestFiles, writeIfChanged } from './checkLib.mjs'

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
  assert.deepEqual(node.map((x) => x.args), [['--check', 'tools\\theater\\checkLib.mjs'], ['--test', 'tools\\theater\\checkLib.test.mjs']])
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
