// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/heavyMove.mjs — `heavy`: the PC's heavy-job lock by hand (heavyLib.mjs has the rules).
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extendLock, giveLock, HAND_MINUTES, HEAVY_EXIT, HEAVY_MOVES, heavyFile, holderIn, holderPhrase, holdHeavy, laneName, leftoversIn, LIMITS, limitsFor, measure, nameJob, onRig, overLimits, PLAIN_FREE_MEM_GB, QUIET_PAGES, readingPhrase, readLock, takeLock, under } from '../heavyLib.mjs'
import { takeOpt } from '../toolMoves.mjs'

const USAGE = 'heavy status | run [--wait <s>] [--lane <l>] [--no-gpu] -- <command...> | take [<lane>] [--minutes <n>] [--note <text>] | give'

/** Whether a command is a plain test run, type check or build, which starts no browser (pure). */
export const drawsNothing = (command) => /^(node(\.exe)? --test\b|(npx )?(vitest|tsc)\b|go(\.exe)? (test|build|vet)\b)/i.test(command.join(' '))

/** `run`'s own options and the command, from the words after `heavy run` (pure). */
export function parseRun(words) {
  const opts = { waitS: 0, lane: null, gpu: true }
  let i = 0
  for (; i < words.length; i++) {
    if (words[i] === '--') { i++; break }
    if (words[i] === '--wait') opts.waitS = Number(words[++i])
    else if (words[i] === '--lane') opts.lane = words[++i] ?? null
    else if (words[i] === '--no-gpu') opts.gpu = false
    else break
  }
  if (!Number.isFinite(opts.waitS) || opts.waitS < 0) return { error: '--wait takes seconds' }
  const command = words.slice(i)
  return command.length ? { ...opts, gpu: opts.gpu && !drawsNothing(command), command } : { error: 'heavy run needs a command: heavy run -- <command...>' }
}

/** One command line for cmd.exe: words with spaces or cmd's own characters are quoted (pure). */
export const cmdLine = (words) => words.map((w) => (w === '' || /[\s"&|<>^()]/.test(w) ? `"${w.replace(/"/g, '\\"')}"` : w)).join(' ')

async function run(ctx, words) {
  const o = parseRun(words)
  if (o.error) { console.log(`FAIL ${o.error}`); return 1 }
  const file = heavyFile()
  const got = await holdHeavy({ what: o.command.join(' ').slice(0, 120), lane: o.lane, dir: process.cwd(), gpu: o.gpu, waitS: o.waitS })
  if (!got.ok) { console.log(`FAIL ${got.line}`); return HEAVY_EXIT }
  console.error(got.note)
  // Lowered before the command starts: Windows hands a BelowNormal class down to each child.
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL) } catch {}
  const win = process.platform === 'win32'
  const child = win
    ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine(o.command)}"`], { windowsHide: true, stdio: 'inherit', windowsVerbatimArguments: true })
    : spawn(o.command[0], o.command.slice(1), { stdio: 'inherit' })
  const ended = new Promise((resolve) => { child.on('error', (e) => { console.log(`FAIL ${e.message}`); resolve(1) }); child.on('close', (code) => resolve(code ?? 1)) })
  if (got.lock && child.pid) await Promise.race([nameJob(file, got.lock.token, child.pid).catch((e) => console.error(`WARN the lock does not name the command: ${e.message}`)), ended])
  return ended
}

async function status() {
  const file = heavyFile()
  const r = await measure()
  if (r.error) { console.log(`FAIL ${r.error}`); return 2 }
  const lock = readLock(file)
  const holder = holderIn(lock, r.procs)
  const lim = limitsFor(r)
  console.log(holder ? `HELD by ${holderPhrase(holder)}` : `free${lock?.token ? `; the last job ${lock.until && Date.now() > Date.parse(lock.until) ? 'ran out of its time' : 'CRASHED or was killed'} without giving the lock back: ${holderPhrase(lock)}. Nothing to do: the next job takes it` : ''}`)
  console.log(readingPhrase(r))
  console.log(`limits: CPU at most ${lim.cpuPct}%, at least ${lim.freeMemGB.toFixed(0)} GB memory free${lim.freeVideoGB ? ` and ${lim.freeVideoGB.toFixed(0)} GB video memory free` : ''}`)
  const why = overLimits(r)
  const plain = !holder && why.length > 0 && !overLimits(r, lim, { gpu: false }).length
  if (why.length) console.log(`OVER: ${why.join('; ')}`)
  const left = leftoversIn(r.procs)
  if (left.length) console.log(`leftovers of a closed app (close, install and launch stop them): PID ${left.map((p) => p.pid).join(', ')}`)
  console.log(plain ? 'a heavy job that draws would be refused; one that draws nothing may start' : holder || why.length ? 'a heavy job would be refused' : 'a heavy job may start')
  return 0
}

/** take, take again, give, on a lock file of its own: null when the second take moved the end of the first, else what went wrong. */
export function takeTwice(toolPath) {
  const file = path.join(os.tmpdir(), `theater-drill-heavy-${process.pid}.json`)
  const env = { ...process.env, THEATER_HEAVY_TEST: file, THEATER_HEAVY: '', CLAUDE_PID: String(process.pid) }
  const heavy = (...words) => {
    const r = spawnSync(process.execPath, [toolPath, 'heavy', ...words], { encoding: 'utf8', windowsHide: true, timeout: 30000, env })
    return { code: r.status, last: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split(/\r?\n/).at(-1) }
  }
  try {
    const first = heavy('take', 'drill', '--minutes', '5')
    const before = readLock(file)
    const again = heavy('take', 'drill', '--minutes', '20')
    const after = readLock(file)
    const given = heavy('give')
    const ok = [first, again, given].every((r) => r.code === 0) && before?.token === after?.token && Date.parse(after?.until) > Date.parse(before?.until) && !readLock(file)
    return ok ? null : `take ${first.code}: ${first.last} / take again ${again.code}: ${again.last} / give ${given.code}: ${given.last}`
  } finally { fs.rmSync(file, { force: true }) }
}

export default [
  {
    name: 'heavy',
    args: USAGE.replace(/^heavy /, ''),
    does: 'the one heavy-job lock of this PC: a load, an export, a recording, a check, a test run or a decode holds it alone, and none starts while CPU, memory or video memory is over its limit',
    verdict: `exit ${HEAVY_EXIT} with the holder or the measured numbers when it is refused; take prints when the hold ends; run exits with the command's own code; status prints who holds it and whether a job may start`,
    detail: [
      '  node tools/theater.mjs heavy status                 who holds the lock, the PC\'s numbers, the limits',
      '  node tools/theater.mjs heavy run -- <command...>    takes the lock, runs the command hidden at BelowNormal,',
      '                                                      gives it back when the command ends, however it ends;',
      '                                                      --wait <s> before the -- waits its turn that long',
      '  node tools/theater.mjs heavy take [<lane>]          holds it for this session by hand; it ends by itself',
      `                                                      after ${HAND_MINUTES} minutes (--minutes) or with the session;`,
      '                                                      taken again by the session that holds it, it ends',
      '                                                      that long from now instead, never earlier',
      '  node tools/theater.mjs heavy give                   gives back the one this session took',
      `      Limits: CPU at most ${LIMITS.cpuPct}%, at least ${LIMITS.freeMemGB} GB memory and ${LIMITS.freeVideoGB} GB video memory free (the app a move`,
      `      drives does not count against the video memory; ${PLAIN_FREE_MEM_GB} GB memory are enough for a job that draws`,
      '      nothing; a smaller PC gets smaller ones).',
      `      These moves take it themselves: ${HEAVY_MOVES.join(', ')}, defaults on, an eval that`,
      '      loads the page, tools/open-match.mjs, and every other move whose help says heavy.',
      `      An eval that only goes to a page with no match on it takes no lock and has no floor: location.hash =`,
      `      '<address>', written out, one of ${QUIET_PAGES.join(' ')}. It is refused only while a job uses the app.`,
      '      run --no-gpu: the command draws nothing, so video memory an open app holds does not stop it;',
      '      said by itself for check and for node --test, vitest, tsc, go test, go build and go vet.',
      '      Wrap everything else that is heavy by hand: npx vitest, npx tsc, go test, go build, node --test over',
      '      many files, a decode, tools/package.ps1 (pwsh -File ...), any script that starts several processes.',
    ],
    drill: { needs: 'none', run: async (ctx) => {
      const twice = takeTwice(ctx.toolPath)
      if (twice) return { ok: false, detail: `a second take by the holder did not extend its hold: ${twice}` }
      const s = await ctx.tool(['heavy', 'status'], { timeoutMs: 60000 })
      if (s.code !== 0) return { ok: false, detail: `status exit ${s.code}: ${s.last}` }
      // The last -- keeps the port and server ctx.tool adds from being read as node's own options.
      const r = await ctx.tool(['heavy', 'run', '--', 'node', '-e', 'process.exit(5)', '--'], { timeoutMs: 60000 })
      const refused = r.code === HEAVY_EXIT
      return { ok: r.code === 5 || refused, detail: `a second take extended the hold; ${refused ? `run refused by name: ${r.last}` : `run passed the command's exit ${r.code} through`}` }
    } },
    run: async (ctx, argv) => {
      const verb = argv.shift() ?? 'status'
      if (verb === 'status') return status()
      if (verb === 'run') {
        // The raw words: the command's own flags are the command's (theater.mjs leaves them alone).
        const raw = process.argv.slice(2)
        return run(ctx, raw.slice(raw.indexOf('run') + 1))
      }
      const file = heavyFile()
      if (verb === 'give') {
        const lock = readLock(file)
        if (!lock?.token) { console.log('nobody holds the heavy-job lock'); return 0 }
        if (!(lock.hand && under(lock))) { console.log(`FAIL not this session's to give: ${holderPhrase(lock)}`); return HEAVY_EXIT }
        giveLock(file, lock.token)
        console.log('given back')
        return 0
      }
      if (verb === 'take') {
        const minutes = Number(takeOpt(argv, 'minutes') ?? HAND_MINUTES)
        const note = takeOpt(argv, 'note')
        const lane = laneName(takeOpt(argv, 'lane') ?? argv[0])
        const pid = Number(process.env.CLAUDE_PID)
        if (!(minutes > 0 && minutes <= 120)) { console.log('FAIL --minutes takes 1 to 120'); return 1 }
        if (onRig(ctx.repoRoot) && !process.env.THEATER_HEAVY_TEST) { console.log('a rig run: no lock to take'); return 0 }
        if (!pid) { console.log('FAIL take holds the lock for a Claude Code session, and this is not one: use heavy run -- <command>'); return 1 }
        const r = await measure()
        if (r.error) { console.log(`FAIL ${r.error}`); return 2 }
        const until = new Date(Date.now() + minutes * 60000).toISOString()
        const longer = await extendLock(file, { until, note }, r.procs)
        if (longer) { console.log(`extended: ${holderPhrase(longer.lock)}; give it back with: heavy give`); return 0 }
        const got = await takeLock(file, { lane, what: note ?? 'taken by hand', hand: true, pid, start: r.procs.find((p) => p.pid === pid)?.start ?? null, until }, r)
        if (got.refused) { console.log(`FAIL ${got.refused}`); return HEAVY_EXIT }
        console.log(`taken: ${holderPhrase(got.lock)}; give it back with: heavy give`)
        return 0
      }
      console.log(`FAIL usage: ${USAGE}`)
      return 1
    },
  },
]
