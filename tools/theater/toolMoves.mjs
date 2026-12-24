// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// toolMoves.mjs — the theater tool's own moves (letter diag): help, moves and drill, all made from
// the registry (registry.mjs), and the gap intake (gap, gaps; gaps.mjs). They are registry moves with `run`, dispatched before any legacy
// verb, so they work with no app on the port.
//
// ctx (built by theater.mjs): { port, server, page, match, data, toolPath, repoRoot, registry },
// where `registry` is registry.mjs's exports (passed in, so this file never imports the registry
// that imports it).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appAnswers } from './cdp.mjs'
import { sameText, writeIfChanged } from './checkLib.mjs'
import { hooksCheckJs } from './hooksLib.mjs'
import { routeIdOf } from './stateLib.mjs'
import { appendRecord, closeProblem, dataRoot, gapLine, gapsFile, nextId, pacificStamp, readGaps, SEED, SEED_LANE, textProblem } from './gaps.mjs'
import { runDrill, drillTable, selectEntries, snapshotDiff, SNAPSHOT_JS, restoreJs } from './drill.mjs'

/** The words of <argv> with a `--name value` pair or a `--name` switch taken out. */
export function takeOpt(argv, name, { value = true } = {}) {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return value ? null : false
  const v = value ? argv[i + 1] ?? null : true
  argv.splice(i, value ? 2 : 1)
  return v
}

/**
 * Runs theater.mjs itself with <args> on ctx's port and server: { code, out, last } (out is
 * stdout and stderr together, last its last non-empty line). A drill case checks a move this way,
 * so it exercises the move exactly as a caller would. Killed (by its own PID) after timeoutMs.
 */
export function runTool(ctx, args, { timeoutMs = 60000 } = {}) {
  // A case may name the window itself (`--page output`): one --page only, or the second is left among the move's words.
  const page = args.includes('--page') ? [] : ['--page', ctx.page ?? 'main']
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [ctx.toolPath, ...args, '--port', String(ctx.port), '--server', ctx.server, ...page], { windowsHide: true, env: { ...process.env, THEATER_NESTED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    const t = setTimeout(() => child.kill(), timeoutMs)
    child.on('close', (code) => {
      clearTimeout(t)
      const last = out.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? ''
      resolve({ code: code ?? -1, out, last })
    })
  })
}

const docsFile = (ctx) => path.join(ctx.repoRoot, 'docs', 'theater-moves.md')

/** The drill's need check against the real app: null when met, else the SKIP reason. */
export function realNeed(ctx) {
  return async (need) => {
    if (!(await appAnswers(ctx.port))) return `needs app (nothing answers CDP on port ${ctx.port})`
    if (need === 'app') return null
    // need 'match': --match, or the match open and ready; arena only (CLAUDE.md, 2026-12-09).
    const r = await runTool(ctx, ['eval', 'window.__it3dState ?? null'], { timeoutMs: 15000 })
    let s = null
    try { s = JSON.parse(r.out) } catch {}
    const id = ctx.match ?? (s?.route === 'match' && s.match?.stage === 'ready' ? s.matchId : null)
    if (!id) return 'needs match (pass --match <matchId> or open an arena match)'
    try {
      const list = await (await fetch(`${ctx.server}/api/matches`, { signal: AbortSignal.timeout(10000) })).json()
      const m = (Array.isArray(list) ? list : list?.matches ?? []).find((x) => x.matchId === id || x.id === id)
      if (m && /big team/i.test(`${m.playlistName ?? ''} ${m.modeName ?? ''}`)) return `refuses ${id}: Big Team Battle (arena matches only)`
    } catch {}
    ctx.matchId = id
    return null
  }
}

/** The drill's hook check against the real app: the names the page lacks (one eval for all). */
export function realHooks(ctx) {
  return async (names) => {
    if (!names.length) return { miss: [] }
    const r = await runTool(ctx, ['eval', `JSON.stringify(${hooksCheckJs(names)})`], { timeoutMs: 15000 })
    let v = null
    try { v = JSON.parse(r.out) } catch {}
    if (typeof v === 'string') try { v = JSON.parse(v) } catch { v = null }
    return v && Array.isArray(v.miss) ? v : { miss: [] }
  }
}

async function snapshotPage(ctx) {
  const r = await runTool(ctx, ['eval', SNAPSHOT_JS], { timeoutMs: 20000 })
  if (r.code !== 0) throw new Error(`snapshot: exit ${r.code}: ${r.last}`)
  return JSON.parse(r.out)
}
async function restorePage(ctx, snap) {
  const r = await runTool(ctx, ['eval', restoreJs(snap)], { timeoutMs: 20000 })
  if (r.code !== 0) throw new Error(`restore: exit ${r.code}: ${r.last}`)
}

/** The data root's gaps file for ctx (gaps.mjs: --data, IT3D_DATA_DIR, the checkout, LOCALAPPDATA). */
const gapsOf = (ctx) => gapsFile(dataRoot({ flag: ctx.data, start: path.dirname(ctx.toolPath) }))

/**
 * The build the app runs, read the way `loads <id>` reports it (the latest load report's
 * system.build): "<version> commit <c> exe <hash>", or '-' when no server or no report says.
 */
async function buildLine(ctx) {
  try {
    const get = async (p) => (await fetch(`${ctx.server}${p}`, { signal: AbortSignal.timeout(5000) })).json()
    const [last] = await get('/api/load-reports?limit=1')
    if (!last?.id) return '-'
    const b = (await get(`/api/load-reports/${last.id}`))?.system?.build
    return b ? `${b.version} commit ${b.commit || '-'} exe ${b.exe || '-'}` : '-'
  } catch {
    return '-'
  }
}

/** The app's state in one short line ("match <id> ready at 12.3 s paused"), or 'no app'. */
async function appLine(ctx) {
  if (!(await appAnswers(ctx.port))) return 'no app'
  const r = await runTool(ctx, ['eval', 'JSON.stringify({ s: window.__it3dState ?? null, n: window.__it3dPlayer?.now?.() ?? null })'], { timeoutMs: 15000 })
  if (r.code !== 0) return `app does not answer (${r.last})`
  try {
    const { s, n } = JSON.parse(r.out)
    if (!s) return 'app up, no __it3dState'
    const where = [s.route, routeIdOf(s) ?? s.matchId, s.match?.stage, s.setup].filter(Boolean).join(' ')
    const film = n ? ` at ${n.seconds.toFixed(1)} s ${n.playing ? `playing x${n.speed}` : 'paused'}` : ''
    return `${where}${film}`
  } catch {
    return `app answered: ${r.last.slice(0, 80)}`
  }
}

const GAP_MOVES = [
  {
    name: 'gap',
    args: '"<what I tried> | <what happened> | <what I wanted>" [--lane <l>] | close <id> <commit> <move> | seed',
    does: 'files one tool gap in <data>/logs/gaps/gaps.jsonl (shared by every worktree, never in the repo) with id, Pacific date, lane, build and app state; close marks one solved; seed files the sweep\'s starting list once',
    verdict: 'reads the file back and exits 2 unless the record is in it; close exits 1 unless the move exists and has a drill case',
    drill: { needs: 'none', run: async (ctx) => {
      const data = path.join(os.tmpdir(), 'theater-drill-data')
      const file = gapsFile(data)
      try { fs.unlinkSync(file) } catch {}
      const a = await runTool(ctx, ['gap', 'drill tried | drill happened | drill wanted', '--lane', 'drill', '--data', data])
      // The refused close names a move that does not exist: a real move without a drill case gets one
      // as the sweep goes on (look had none when this case was written), so it cannot be the fixture.
      const b = await runTool(ctx, ['gap', 'close', 'G1', 'abc1234', 'no-such-move', '--data', data])
      const c = await runTool(ctx, ['gap', 'close', 'G1', 'abc1234', 'state', '--data', data])
      try { fs.unlinkSync(file) } catch {}
      const ok = a.code === 0 && /^filed G1 /m.test(a.out) && b.code === 1 && c.code === 0
      return { ok, detail: ok ? 'filed G1, refused a close naming no move with a drill case, closed it on one with' : `file exit ${a.code}, bad close exit ${b.code}, close exit ${c.code}: ${c.last}` }
    } },
    run: async (ctx, argv) => {
      const file = gapsOf(ctx)
      const lane = takeOpt(argv, 'lane') ?? process.env.THEATER_LANE ?? 'unknown'
      const { gaps } = readGaps(file)
      if (argv[0] === 'close') {
        const [, id, commit, move] = argv
        const why = closeProblem(gaps, id, commit, move, ctx.registry.findMove)
        if (why) { console.log(`FAIL ${why}`); return 1 }
        appendRecord(file, { type: 'close', id, date: pacificStamp(), commit, move })
        const back = readGaps(file).gaps.find((g) => g.id === id)
        if (!back?.closed) { console.log(`FAIL ${file} does not read back the close of ${id}`); return 2 }
        console.log(`closed ${id} by ${commit} (${move})`)
        return 0
      }
      if (argv[0] === 'seed') {
        const have = new Set(gaps.map((g) => g.seed).filter(Boolean))
        let n = 0
        let list = gaps
        for (const [seed, text] of SEED) {
          if (have.has(seed)) continue
          const id = nextId(list)
          const rec = { type: 'gap', id, date: pacificStamp(), lane: SEED_LANE, build: '-', app: 'seeded', text, seed }
          appendRecord(file, rec)
          list = [...list, rec]
          n++
        }
        console.log(`seeded ${n} gap(s) (${SEED.length - n} already filed) in ${file}`)
        return 0
      }
      const text = argv.join(' ').trim()
      const why = textProblem(text)
      if (why) { console.log(`FAIL ${why}`); return 1 }
      const rec = { type: 'gap', id: nextId(gaps), date: pacificStamp(), lane, build: await buildLine(ctx), app: await appLine(ctx), text }
      appendRecord(file, rec)
      const back = readGaps(file).gaps.find((g) => g.id === rec.id)
      if (!back || back.text !== text) { console.log(`FAIL ${file} does not read back ${rec.id}`); return 2 }
      console.log(`filed ${gapLine(back)}`)
      console.log(`in ${file}`)
      return 0
    },
  },
  {
    name: 'gaps',
    args: '[--all] [--lane <l>]',
    does: 'lists the open tool gaps (--all: closed ones too, with the commit and move that solved each)',
    verdict: 'exit 2 when the gaps file has lines it cannot read',
    drill: { needs: 'none', run: async (ctx) => {
      const data = path.join(os.tmpdir(), 'theater-drill-data')
      try { fs.unlinkSync(gapsFile(data)) } catch {}
      const r = await runTool(ctx, ['gaps', '--data', data])
      const ok = r.code === 0 && /^0 open/m.test(r.out)
      return { ok, detail: ok ? 'an empty file lists 0 open' : `exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const all = takeOpt(argv, 'all', { value: false })
      const lane = takeOpt(argv, 'lane')
      const file = gapsOf(ctx)
      const { gaps, bad } = readGaps(file)
      const shown = gaps.filter((g) => (all || !g.closed) && (!lane || g.lane === lane))
      for (const g of shown) console.log(gapLine(g))
      const open = gaps.filter((g) => !g.closed).length
      console.log(`${open} open, ${gaps.length - open} closed (${file})`)
      if (bad) { console.log(`FAIL ${bad} line(s) of ${file} are not JSON`); return 2 }
      return 0
    },
  },
]

export const TOOL_MOVES = [
  {
    name: 'help',
    args: '[move]',
    does: 'every move by letter, or one move\'s usage, verdict and drill (all from the registry)',
    verdict: 'exit 1 naming the closest moves when <move> is not in the registry',
    drill: { needs: 'none', run: async (ctx) => {
      const r = await runTool(ctx, ['help', 'look'])
      const ok = r.code === 0 && r.out.includes('node tools/theater.mjs look') && /^verdict: /m.test(r.out)
      return { ok, detail: ok ? 'help look prints usage and verdict' : `exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const { registry } = ctx
      if (!argv[0]) {
        console.log(registry.helpTable().join('\n'))
        return 0
      }
      const e = registry.findMove(argv[0])
      if (!e) {
        console.log(`FAIL no move "${argv[0]}"; closest: ${registry.closest(argv[0]).join(', ')}`)
        return 1
      }
      console.log(registry.helpMove(e).join('\n'))
      return 0
    },
  },
  {
    name: 'moves',
    args: '[--md] [--skill <path>]',
    does: 'lists the registry\'s moves; --md writes docs/theater-moves.md; --skill <path> rewrites that file\'s theater-moves block',
    verdict: '--md and --skill read the file back and exit 2 unless it holds exactly what was generated; --skill exits 2 when the file has no theater-moves markers',
    drill: { needs: 'none', run: async (ctx) => {
      let disk = null
      try { disk = fs.readFileSync(docsFile(ctx), 'utf8') } catch {}
      const ok = sameText(disk, ctx.registry.movesMarkdown())
      return { ok, detail: ok ? 'docs/theater-moves.md is fresh' : 'docs/theater-moves.md is stale: run moves --md' }
    } },
    run: async (ctx, argv) => {
      const { registry } = ctx
      const md = takeOpt(argv, 'md', { value: false })
      const skill = takeOpt(argv, 'skill')
      if (!md && !skill) {
        for (const e of registry.MOVES) console.log(`${e.letter.padEnd(8)} ${e.name}`)
        console.log(`${registry.MOVES.length} moves`)
        return 0
      }
      if (md) {
        const file = docsFile(ctx)
        const text = registry.movesMarkdown()
        if (!writeIfChanged(file, text)) console.log(`${path.relative(ctx.repoRoot, file)} already holds this text (line endings aside): not written`)
        else {
          if (fs.readFileSync(file, 'utf8') !== text) { console.log(`FAIL ${file} does not read back as written`); return 2 }
          console.log(`wrote ${path.relative(ctx.repoRoot, file)} (${registry.MOVES.length} moves)`)
        }
      }
      if (skill) {
        let next
        try { next = registry.withSkillBlock(fs.readFileSync(skill, 'utf8'), registry.skillBlock()) } catch (e) { console.log(`FAIL ${skill}: ${e.message}`); return 2 }
        fs.writeFileSync(skill, next)
        if (fs.readFileSync(skill, 'utf8') !== next) { console.log(`FAIL ${skill} does not read back as written`); return 2 }
        console.log(`rewrote the theater-moves block in ${skill}`)
      }
      return 0
    },
  },
  {
    name: 'drill',
    args: '[--match <id>] [--only <names>] [--letter <l>] [--allow-missing] [--quick]',
    does: 'runs every move\'s drill case in registry order (need checked first), prints move, result, ms, detail; leaves the page as it found it; --quick skips the slow cases (a re-decode)',
    verdict: 'exit 0 only when nothing FAILs and nothing is NO CASE or NO PROOF (--allow-missing tolerates those two); else 7. The last row compares the page after the drill with before',
    drill: { needs: 'none', run: async (ctx) => {
      const r = await runTool(ctx, ['drill', '--only', 'help'])
      const ok = r.code === 0 && /^help\s+PASS/m.test(r.out)
      return { ok, detail: ok ? 'drill --only help passes' : `exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const only = takeOpt(argv, 'only')
      const letter = takeOpt(argv, 'letter')
      const allowMissing = takeOpt(argv, 'allow-missing', { value: false })
      const quick = takeOpt(argv, 'quick', { value: false })
      if (letter && !ctx.registry.LETTERS.includes(letter)) { console.log(`FAIL no letter "${letter}" (${ctx.registry.LETTERS.join(', ')})`); return 1 }
      const entries = selectEntries(ctx.registry.MOVES, { only, letter })
      if (!entries.length) { console.log('FAIL no move matches --only/--letter'); return 1 }
      ctx.tool = (args, o) => runTool(ctx, args, o)
      process.env.THEATER_QUALITY ||= 'standard' // every match a case opens (qualityLib.mjs)
      const { rows, code } = await runDrill({
        entries,
        ctx,
        needOf: realNeed(ctx),
        hooksOf: realHooks(ctx),
        snapshot: () => snapshotPage(ctx),
        restore: (snap) => restorePage(ctx, snap),
        same: snapshotDiff,
        allowMissing,
        quick,
      })
      console.log(drillTable(rows).join('\n'))
      return code
    },
  },
  ...GAP_MOVES,
]
