// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/checkMove.mjs — `check`, the builders' gates as one command (letter diag). It works on the
// checkout the tool lives in (ctx.repoRoot, from theater.mjs's own path, never the cwd), takes
// the changed files from a base, and runs exactly the steps those files call for, each the one
// right way (checkLib.mjs has the rules and why): tsc and vitest related from web\'s own install,
// moves --md when the registry changed, node --check and node --test with every tools test file
// named, go build (into a temp folder), go vet, and go test only with --go-run.
//
// Every child runs hidden (windowsHide, never detached) at BelowNormal: this process lowers
// itself before it spawns anything, and Windows hands a BelowNormal class down to each child.
// GOMAXPROCS=4 for the Go steps.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { takeOpt } from '../toolMoves.mjs'
import { changedFiles, checkCode, checkTable, treeLeftovers, classify, commandLine, commandsFor, dataRoots, docsOutcome, failedNodeTests, failedVitestTests, findGatedInput, findingsMissing, GATED_GROUPS, gatedPlan, goAbsentReason, goConstInt, goPackages, goRan, goTestsOf, leadingVersion, LOCKFILE_CHECK, lockfileDisagreement, nodeTestFiles, parseSkip, resolveBase, sameText, skipReason, STEPS, tail } from '../checkLib.mjs'

const USAGE = 'check [--base <ref>] [--go-run \'<test names>\'] [--skip tsc,vitest,docs,node,go] [--committed] [--keep-docs]'

/** Runs one command from checkLib.commandsFor: { code, out }. A .cmd goes through cmd.exe /d /s /c. */
function runCommand(root, cmd) {
  const cwd = path.join(root, cmd.cwd)
  // A null value removes the variable (a skipped gated group clears its own).
  const env = { ...process.env }
  for (const [k, v] of Object.entries(cmd.env ?? {})) {
    for (const have of Object.keys(env)) if (have.toUpperCase() === k.toUpperCase()) delete env[have]
    if (v != null) env[k] = v
  }
  const opts = { cwd, env, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }
  let r
  if (/\.cmd$/i.test(cmd.file)) {
    const q = (a) => (/[\s"&|<>^]/.test(a) ? `"${a}"` : a)
    const line = [`"${path.join(cwd, cmd.file)}"`, ...cmd.args.map(q)].join(' ')
    r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...opts, windowsVerbatimArguments: true })
  } else {
    r = spawnSync(cmd.file, cmd.args, opts)
  }
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}`
  return { code: r.status ?? -1, out }
}

function gitOf(root) {
  return (args) => {
    const r = spawnSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
    return { code: r.status ?? -1, out: r.stdout ?? '', err: `${r.stderr ?? ''}${r.error ? r.error.message : ''}` }
  }
}

/** The first <n> bytes of a file as text, opened and closed at once (the app may rebuild it): '' when unreadable. */
function headOf(file, n = 256) {
  let fd = null
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(n)
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, n, 0))
  } catch { return '' } finally { if (fd != null) try { fs.closeSync(fd) } catch {} }
}

/** Whether <dir>\go.mod declares this repo's module (the root go.mod's own module line). */
function declaresModuleOf(root) {
  const want = /^module\s+(\S+)/m.exec(headOf(path.join(root, 'go.mod'), 4096))?.[1] ?? null
  return (dir) => want != null && /^module\s+(\S+)/m.exec(headOf(path.join(dir, 'go.mod'), 4096))?.[1] === want
}

/** gatedPlan for every gated group, from this machine's data roots. */
function gatedPlans(root, vitestRuns) {
  const roots = vitestRuns ? dataRoots({ env: process.env, repoRoot: root, declaresModule: declaresModuleOf(root) }) : []
  return GATED_GROUPS.map((g) => {
    if (!vitestRuns) return gatedPlan(g, { vitestRuns })
    const found = findGatedInput(g, roots, { env: process.env, exists: (p) => fs.existsSync(p) })
    let codeVersion = null
    try { codeVersion = goConstInt(fs.readFileSync(path.join(root, ...g.version.go.split('/')), 'utf8'), g.version.name) } catch {}
    const fileVersion = found.path ? leadingVersion(headOf(found.path)) : null
    const tests = g.tests.filter((t) => fs.existsSync(path.join(root, ...t.split('/'))))
    return gatedPlan(g, { found, fileVersion, codeVersion, tests })
  })
}

/** The checkout's uncommitted state (git status --porcelain), '' when clean. */
export function porcelain(root) {
  return gitOf(root)(['status', '--porcelain', '--untracked-files=all']).out.trim()
}

export default [
  {
    name: 'check',
    args: "[--base <ref>] [--go-run '<test names>'] [--skip tsc,vitest,docs,node,go] [--committed] [--keep-docs]",
    does: "the builders' gates as one command, on the checkout the tool lives in: from the files changed since the base (default: when HEAD is a merge, its first parent; else the merge-base with an integration branch set in git config theater.checkBase, else with origin/main; plus uncommitted ones unless --committed), web\\'s own tsc and vitest related, moves --md when the registry changed, node --check and node --test with every tools test named, go build (temp output) and vet per touched package, go test for --go-run's names, else for the tests in the changed Go test files",
    verdict: "a table, one row per step: PASS, FAIL (the failing command), SKIP (why) or BUILT (Go built and vetted, no test run), with its ms, and under vitest one line per env-gated test group (ran, or SKIP and why); exit 7 when any step fails, 2 when web deps or git are missing, 1 on a bad option",
    detail: [
      `  node tools/theater.mjs ${USAGE}`,
      '      prints the base and the changed files by class, then each step\'s command line and the tail of',
      '      its output, then the table. Steps: tsc (web\\node_modules\\.bin\\tsc.cmd --noEmit -p ., cwd web\\,',
      '      when any web/ file changed), vitest (related --run <changed web sources and tests> --maxWorkers=2;',
      '      env-gated groups run too when their input is on this machine: the reticle screens tests get',
      '      RETICLE_SCREENS_JSON set to the app\'s reticle-screens.json, found under the data root the way the',
      '      app finds it, when its format matches the Go writer\'s; a line under vitest says it ran or why it',
      '      SKIPped, and a SKIP never fails the check),',
      '      docs (moves --md when the registry changed; a stale reference FAILs and is put back unless --keep-docs,',
      '      so a check leaves the checkout as it found it),',
      '      node (node --check each touched tools .mjs, node --test every *.test.mjs in tools\\, tools\\theater\\',
      '      and tools\\theater\\moves\\ named one by one, when anything under tools/ changed), go (go build -o <temp>,',
      '      go vet, and go test -count=1 for --go-run <names>, else for each test in a changed _test.go file (not those',
      '      behind a build tag, which are named), per Go module, GOMAXPROCS=4; BUILT when no test ran;',
      '      a reminder when the package is game-decoding code: its commit needs a Library-Finding: trailer).',
      '      The tree is read before and after: an empty file a step left is removed (a tree row names it),',
      '      any other path changed during the run FAILs the check, named.',
      '      Everything runs hidden at BelowNormal priority. No app.',
    ],
    drill: { needs: 'none', run: async (ctx) => {
      // `check --base HEAD`: nothing committed changed. In a checkout with uncommitted work the
      // same case runs with --committed, so it still proves every step SKIPs on an empty diff.
      const dirty = porcelain(ctx.repoRoot) !== ''
      const args = ['check', '--base', 'HEAD', ...(dirty ? ['--committed'] : [])]
      const r = await ctx.tool(args, { timeoutMs: 60000 })
      const skipped = STEPS.filter((s) => new RegExp(`^${s}\\s+SKIP\\b`, 'm').test(r.out))
      const ok = r.code === 0 && skipped.length === STEPS.length
      return { ok, detail: ok ? `${args.join(' ')}: PASS, every step SKIP` : `${args.join(' ')}: exit ${r.code}, SKIP ${skipped.join(',') || 'none'}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const baseOpt = takeOpt(argv, 'base')
      const goRun = takeOpt(argv, 'go-run')
      const skipOpt = takeOpt(argv, 'skip')
      const committedOnly = takeOpt(argv, 'committed', { value: false })
      const keepDocs = takeOpt(argv, 'keep-docs', { value: false })
      if (argv.length) { console.log(`FAIL unknown words "${argv.join(' ')}"; usage: ${USAGE}`); return 1 }
      const { skip, error: skipError } = parseSkip(skipOpt)
      if (skipError) { console.log(`FAIL ${skipError}`); return 1 }

      const root = ctx.repoRoot
      try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL) } catch (e) { console.log(`WARN could not lower this process to BelowNormal: ${e.message}`) }
      const git = gitOf(root)
      const base = resolveBase(git, baseOpt)
      if (base.error) { console.log(`FAIL ${base.error}`); return 2 }
      const changed = changedFiles(git, base.ref, { committedOnly })
      if (changed.error) { console.log(`FAIL ${changed.error}`); return 2 }
      const exists = (rel) => fs.existsSync(path.join(root, rel))
      const c = classify(changed.files, exists)
      const goMods = goPackages(c.goFiles, (dir) => exists(path.posix.join(dir, 'go.mod')), (dir) => {
        try { return fs.readdirSync(path.join(root, dir)).some((n) => n.endsWith('.go') && !n.endsWith('_test.go')) } catch { return false }
      }, (dir) => {
        // The package clause of its first non-test .go file.
        try {
          const name = fs.readdirSync(path.join(root, dir)).find((n) => n.endsWith('.go') && !n.endsWith('_test.go'))
          return name ? /^package main\b/m.test(fs.readFileSync(path.join(root, dir, name), 'utf8')) : false
        } catch { return false }
      })
      console.log(`checkout ${root}`)
      console.log(`base ${base.sha.slice(0, 12)} (${base.how})${committedOnly ? ', committed changes only' : ', plus uncommitted changes'}`)
      console.log(`changed: ${changed.files.length} files (web ${c.web.length}, tools ${c.tools.length}, go packages ${goMods.reduce((n, m) => n + m.pkgs.length, 0)}, registry ${c.registry.length})`)

      const runs = Object.fromEntries(STEPS.map((s) => [s, skipReason(s, { c, goMods, skip })]))
      // A machine with no Go toolchain (a build rig for the web side) skips the go step, named.
      if (runs.go === null) runs.go = goAbsentReason(spawnSync('go', ['version'], { windowsHide: true, encoding: 'utf8' }))
      if (runs.tsc === null || runs.vitest === null) {
        const web = path.join(root, 'web')
        // The lockfile first: a lockfile out of step with package.json fails every `npm ci`, so it
        // stops the check here, named, before any web step runs on whatever install is lying around.
        const lock = runCommand(root, LOCKFILE_CHECK)
        const disagree = lockfileDisagreement(lock.out)
        if (disagree) { console.log(`FAIL web/package-lock.json is out of step with web/package.json (npm ci refuses): ${disagree}. Fix the lockfile (add the missing entries; do not regenerate it wholesale) and commit it.`); return 2 }
        if (!fs.existsSync(path.join(web, 'node_modules', '.bin'))) { console.log(`FAIL web deps missing: run npm ci in ${web}`); return 2 }
      }
      const goOut = path.join(os.tmpdir(), 'theater-check-go')
      if (runs.go === null) fs.mkdirSync(goOut, { recursive: true })
      const testFiles = runs.node === null ? nodeTestFiles((dir) => { try { return fs.readdirSync(path.join(root, dir)) } catch { return [] } }) : []
      const gated = gatedPlans(root, runs.vitest === null)
      const gatedNotes = gated.map((g) => ({ step: 'vitest', note: g.line }))

      // With no --go-run: the tests in the Go test files that changed.
      const own = goTestsOf(goRun ? [] : c.goFiles, goMods, (rel) => fs.readFileSync(path.join(root, rel), 'utf8'))
      const treeBefore = porcelain(root)
      const rows = []
      for (const step of STEPS) {
        if (runs[step] !== null) {
          rows.push({ step, result: 'SKIP', ms: 0, why: runs[step] })
          if (step === 'vitest') rows.push(...gatedNotes)
          continue
        }
        const t0 = Date.now()
        const docsFile = path.join(root, 'docs', 'theater-moves.md')
        const before = step === 'docs' ? (fs.existsSync(docsFile) ? fs.readFileSync(docsFile, 'utf8') : null) : null
        const cmds = commandsFor(step, { c, goMods, goRun, goTests: own.tests, testFiles, goOut, node: process.execPath, gated })
        let failed = null
        const badWeb = []
        let tested = false
        console.log(`\n== ${step}`)
        if (step === 'vitest') for (const g of gated) console.log(`  ${g.line}${g.run ? `: ${Object.entries(g.env).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''}`)
        for (const cmd of cmds) {
          console.log(`> ${commandLine(cmd)}`)
          const r = runCommand(root, cmd)
          for (const l of tail(r.out)) console.log(`  ${l}`)
          if (step === 'go' && cmd.args[0] === 'test') tested ||= goRan(r.out)
          if (r.code !== 0) {
            if (step === 'vitest') {
              // The other parts still run: a failure in one says nothing about them.
              const bad = failedVitestTests(r.out)
              for (const f of bad) console.log(`  FAILED web/${f.file}  ${f.name || 'the file itself'}: ${f.error.slice(0, 300)}`)
              badWeb.push(...bad)
              failed = `${failed ? `${failed}, ` : ''}${cmd.label} exit ${r.code}`
              console.log(`  FAIL ${cmd.label} exit ${r.code}`)
              continue
            }
            failed = `${cmd.label} exit ${r.code}`
            const bad = cmd.label === 'node --test' ? failedNodeTests(r.out) : []
            const at = (f) => (f.file ? path.relative(root, f.file) : '?')
            for (const f of bad) console.log(`  FAILED ${at(f)}:${f.line}  ${f.name === f.file ? 'the file itself' : f.name}: ${f.error.slice(0, 300)}`)
            if (bad.length) failed += `: ${bad.length} failing in ${[...new Set(bad.map(at))].join(', ')}`
            console.log(`  FAIL ${failed}`)
            break
          }
        }
        if (badWeb.length) failed += `: ${badWeb.length} failing in ${[...new Set(badWeb.map((f) => `web/${f.file}`))].join(', ')}`
        let why = failed ?? ''
        if (!failed && step === 'docs') {
          const after = fs.existsSync(docsFile) ? fs.readFileSync(docsFile, 'utf8') : null
          const out = docsOutcome(before, after, keepDocs)
          if (out.restore === null) fs.rmSync(docsFile, { force: true })
          else if (out.restore !== undefined) fs.writeFileSync(docsFile, out.restore)
          why = out.why
          if (out.result === 'FAIL') failed = out.why
        }
        if (!failed && step === 'node') why = `${c.toolsMjs.length} file(s) --check, ${testFiles.length} test file(s)`
        if (!failed && step === 'tsc') why = 'no errors'
        if (!failed && step === 'vitest') {
          const extra = gated.reduce((n, g) => n + g.tests.length, 0)
          why = `related to ${c.webCode.length} source(s), ${c.webTests.length} test(s)${extra ? `, plus ${extra} gated test file(s)` : ''}`
        }
        if (step === 'go') {
          const pkgs = goMods.flatMap((m) => m.pkgs.map((p) => (m.module ? `${m.module}:${p}` : p)))
          if (!failed) why = `${!tested ? `built and vetted, NO TESTS RUN (${goRun ? `none is named ${goRun}` : 'name them: --go-run <names>'})` : goRun ? `tests -run ${goRun}` : own.tests.length ? `${own.tests.reduce((n, t) => n + t.names.length, 0)} test(s) from the changed test files` : ''}; ${pkgs.join(' ')}`
          if (!failed && own.left.length) why += `; not run, they need a build tag: ${own.left.join(', ')}`
          const decoding = goMods.flatMap((m) => m.decoding)
          // On a merge the commits it brings in carry their own trailers: only those without one count.
          const merged = git(['rev-parse', '--verify', '--quiet', 'HEAD^2']).code === 0
          const bodies = merged
            ? git(['log', '--no-merges', '--format=%H%x1f%B%x1e', 'HEAD^1..HEAD', '--', ...decoding]).out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((s) => { const [sha, body = ''] = s.split('\x1f'); return { sha, body } })
            : null
          const missing = merged ? findingsMissing(bodies) : null
          if (decoding.length && merged && missing.length === 0) console.log(`  game-decoding code (${decoding.join(', ')}): every merged commit touching it carries a Library-Finding: trailer`)
          else if (decoding.length) {
            const who = merged ? `merged commit(s) ${missing.map((c) => c.sha.slice(0, 9)).join(', ')} lack` : 'its commit needs'
            console.log(`  REMINDER game-decoding code (${decoding.join(', ')}): ${who} a Library-Finding: trailer`)
            why += merged ? `; ${missing.length} merged commit(s) lack a Library-Finding: trailer` : '; needs a Library-Finding: trailer'
          }
        }
        rows.push({ step, result: failed ? 'FAIL' : step === 'go' && !tested ? 'BUILT' : 'PASS', ms: Date.now() - t0, why })
        if (step === 'vitest') rows.push(...gatedNotes)
      }
      // The tree as the check found it: a zero-byte file a step left is removed, anything else FAILs.
      const left = treeLeftovers(treeBefore, porcelain(root), (rel) => { try { return fs.statSync(path.join(root, rel)).size } catch { return null } })
      for (const rel of left.remove) fs.rmSync(path.join(root, rel), { force: true })
      if (left.remove.length || left.changed.length) {
        const parts = [...(left.remove.length ? [`removed ${left.remove.length} empty file(s) a step left: ${left.remove.join(', ')}`] : []), ...(left.changed.length ? [`changed during the check: ${left.changed.join(', ')}`] : [])]
        rows.push({ step: 'tree', result: left.changed.length ? 'FAIL' : 'PASS', ms: 0, why: parts.join('; ') })
      }
      console.log('')
      console.log(checkTable(rows).join('\n'))
      return checkCode(rows)
    },
  },
]
