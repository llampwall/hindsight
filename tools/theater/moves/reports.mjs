// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/reports.mjs — the app's own records, as registry moves with their own run: `loads` (every
// 3D load's report, serve_loadreports.go), `freezes` (every freeze of 250 ms or more while a film
// shows, serve_freezes.go) and `mark` (a hand mark in <data>/logs/mark.json, slotLib.mjs). The
// loads and freezes bodies moved here from theater.mjs's if-chain unchanged, plus:
//
// - `loads <id> --steps <name>[,name] | all`: those steps whatever their size (the list shows the
//   top 15 only; gap 9). A named step the report does not hold is exit 2.
// - `freezes --since mark`: only the freezes after the last mark, each with the move that was
//   running (the latest mark before it; gap 10). Every driving move writes a mark as it starts.
import path from 'node:path'
import { fail } from '../cdp.mjs'
import { recordSettings } from '../defaultsLib.mjs'
import { dataRoot } from '../gaps.mjs'
import { firstDrawLine } from '../notes.mjs'
import { addMark, markAt, markFile, pickMark, readMarks } from '../slotLib.mjs'
import { takeOpt } from '../toolMoves.mjs'
import fs from 'node:fs'

const marksOf = (ctx) => markFile(dataRoot({ flag: ctx.data, start: path.dirname(ctx.toolPath) }))

// diagNote: why there may be no reports (the Diagnostics switch, serve_diagnostics.go), "" when on.
async function diagNote(server) {
  try {
    const res = await fetch(`${server}/api/diagnostics`, { signal: AbortSignal.timeout(5000) })
    if (res.status === 404) return ' (this build has no Diagnostics switch: it records every load)'
    const s = await res.json()
    return s.enabled ? '' : ` (Diagnostics is OFF, source ${s.source}: \`theater.mjs diag on\` or set ${s.env}=1)`
  } catch { return '' }
}
// systemLine: a record's machine (serve system_info.go): the renderer, the active adapter's driver,
// WebView2 and Windows. Null for a record older than the stamp.
export const systemLine = (s) => {
  if (!s) return null
  const ads = s.adapters ?? []
  const a = ads.find((x) => x.active) ?? ads.find((x) => x.nvidia) ?? ads[0]
  const driver = a ? `driver ${a.driver}${a.nvidia ? ` (${a.nvidia})` : ''}` : 'driver -'
  return `  system: ${s.renderer || a?.name || '-'} · ${driver} · WebView2 ${s.webview2 || '-'} · Windows ${s.windowsBuild || '-'}`
}

/** `--steps <list>` against a report's steps: { rows: [[name, step]], missing: [names] } ('all': every step). */
export function pickSteps(steps, want) {
  const all = Object.entries(steps ?? {})
  if (want === 'all') return { rows: all, missing: [] }
  const names = String(want).split(',').map((s) => s.trim()).filter(Boolean)
  return { rows: names.filter((n) => n in (steps ?? {})).map((n) => [n, steps[n]]), missing: names.filter((n) => !(n in (steps ?? {}))) }
}

/** What the list cannot show: the recorder times the page's frames, so a stall of the draw thread leaves no record. */
const THREAD_NOTE = ' (the page only: a match drawing on its own thread can stall without a record here)'
/**
 * The freeze list rows started at or after mark `from` (the last mark by default), each with the
 * mark that was the latest at its start.
 */
export function freezesSince(list, marks, from = marks?.last) {
  const since = Date.parse(from?.at ?? '')
  if (!Number.isFinite(since)) return null
  return list.filter((l) => Date.parse(l.started) >= since).map((l) => ({ ...l, during: markAt(marks, Date.parse(l.started)) }))
}

const markPhrase = (m) => (m ? `${m.move}${m.args ? ` ${m.args}` : ''}${m.lane ? ` [${m.lane}]` : ''} (marked ${m.at})` : '-')

export default [
  {
    name: 'loads',
    args: '[n | <id> [--steps <name>[,name] | all]]',
    does: 'the app\'s own report of every 3D load: phases, steps, late links, CPU, disk, GPU, rebuilds, build id',
    verdict: 'reads the server\'s reports: exit 5 no server, 2 no such report or a build without reports; --steps exits 2 naming a step the report does not hold',
    detail: [
      '  node tools/theater.mjs loads [n | <id>]             the app\'s own report of every 3D load (no watching needed):',
      '                                                      phases, steps, freezes, late links, CPU, disk, GPU, rebuilds',
      '  node tools/theater.mjs loads <id> --steps <name>[,name] | all   those steps whatever their size (all: every step)',
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const r = await ctx.tool(['loads', '1'])
      const id = r.out.match(/^(\S+)  /m)?.[1]
      if (r.code !== 0) return { ok: false, detail: `exit ${r.code}: ${r.last}` }
      if (!id) return { ok: true, detail: 'no load reports yet (Diagnostics off?)' }
      const s = await ctx.tool(['loads', id, '--steps', 'all'])
      const ok = s.code === 0 && /steps asked \(every step/.test(s.out)
      return { ok, detail: ok ? `${id} --steps all printed every step` : `exit ${s.code}: ${s.last}` }
    } },
    run: async (ctx, argv) => {
      const stepsOpt = takeOpt(argv, 'steps')
      // The app's own load reports (serve_loadreports.go, loadProfile3d.ts): every 3D load writes one,
      // with nobody watching. `loads [n]` lists the latest; `loads <id>` details one. Server only.
      const arg = argv[0]
      if (stepsOpt && (!arg || /^\d+$/.test(arg))) { console.log('FAIL --steps needs a report id: loads <id> --steps <name>[,name] | all'); return 1 }
      const get = async (p) => {
        let res
        try { res = await fetch(`${ctx.server}${p}`, { signal: AbortSignal.timeout(10000) }) } catch (e) { fail(5, `no app answers at ${ctx.server}: ${e.message}`) }
        if (res.status === 404) fail(2, p === '/api/load-reports' || p.startsWith('/api/load-reports?') ? 'this build has no load reports (too old)' : `no load report ${arg}`)
        if (!res.ok) fail(2, `${p}: HTTP ${res.status}`)
        return res.json()
      }
      const s1 = (x) => (x == null ? '-' : Number(x).toFixed(1))
      if (arg && !/^\d+$/.test(arg)) {
        const r = await get(`/api/load-reports/${arg}`)
        const c = r.client ?? {}
        console.log(`${r.started}  ${r.label}\n  build ${r.build}; outcome ${r.outcome}; ${s1(r.totalS)} s (ready at ${s1((c.readyMs ?? 0) / 1000)} s)`)
        if (systemLine(r.system)) console.log(systemLine(r.system))
        console.log(`  ran on: ${recordSettings(r.client?.view)}`)
        if (r.error || r.contextLost) console.log(`  FAILED: ${r.error || '(no text)'}${r.contextLost ? '; WebGL context LOST' : ''}`)
        console.log(`  phases (s): ${Object.entries(c.phases ?? {}).map(([k, v]) => `${k} ${s1(v)}`).join(', ')}`)
        const sm = r.summary ?? {}
        console.log(`  app CPU avg ${s1(sm.cpuAvg)}% max ${s1(sm.cpuMax)}% (machine ${s1(sm.sysCpuAvg)}%); disk read ${s1(sm.readMB)} MB, write ${s1(sm.writeMB)} MB; working set peak ${s1(sm.workingSetPeakMB)} MB`)
        if (sm.gpuMax != null) console.log(`  GPU avg ${s1(sm.gpuAvg)}% max ${s1(sm.gpuMax)}%; GPU memory peak ${s1(sm.gpuMemPeakMB)} MB`)
        if (sm.gpuMemAddedMB != null) console.log(`  GPU memory: ${s1(sm.gpuMemFreeStartMB)} MB free at the start, ${s1(sm.gpuMemAddedMB)} MB added, this app ${s1(sm.gpuMemAppPeakMB)} MB at most`)
        const gb = c.gpuBytes
        if (gb) {
          console.log(`  asked of the GPU after ready: ${s1(gb.totalMB)} MB: ${Object.entries(gb.kinds ?? {}).sort((a, b) => b[1].mb - a[1].mb).map(([k, v]) => `${k} ${s1(v.mb)} (${v.n})`).join(', ')}`)
          for (const g of (gb.largest ?? []).slice(0, 12)) console.log(`    ${s1(g.mb).padStart(8)} MB  x${String(g.n).padEnd(5)} ${g.kind} ${g.what}`)
          const sum = (p) => Object.entries(p).reduce((a, [k, v]) => (k === 't' ? a : a + v), 0)
          const pts = gb.growth ?? []
          const step = Math.max(1, Math.ceil(pts.length / 20))
          if (pts.length) console.log(`    growth (s:MB): ${pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map((p) => `${p.t}:${sum(p)}`).join(' ')}`)
        }        console.log(`  ${sm.requests} requests, ${s1(sm.requestMB)} MB; slowest ${sm.slowestRequest ?? '-'} ${s1(sm.slowestRequestMs)} ms`)
        console.log(`  main thread long tasks: ${c.longTasks?.count ?? 0}, ${s1(c.longTasks?.totalMs)} ms, max ${s1(c.longTasks?.maxMs)} ms`)
        console.log(`  late links: loading ${c.late?.loading ?? 0} (${s1(c.late?.loadingMs)} ms), shown ${c.late?.shown ?? 0} (${s1(c.late?.shownMs)} ms); compile waits run out: ${(c.compileTimeouts ?? []).length}`)
        for (const l of (c.late?.largest ?? []).slice(0, 8)) console.log(`    ${s1(l.ms).padStart(8)} ms ${l.shown ? 'SHOWN ' : 'load  '} ${l.material}  into ${l.target}  ${l.keyDiff ?? ''}`)
        // The first-person coat (rigPaint3d's `fp-paint`, from the paint's start to the coat being on):
        // started after ready, the followed player's arms and weapon showed plain while it ran.
        const fp = c.steps?.['fp-paint']
        if (fp && c.readyMs != null) {
          const late = fp.firstAt > c.readyMs
          console.log(`  first-person paint: ${fp.n} rig(s), first started at ${s1(fp.firstAt / 1000)} s, longest ${s1(fp.maxMs)} ms${late ? `  LATE: started ${s1((fp.firstAt - c.readyMs) / 1000)} s after ready, the rig showed plain meanwhile` : ' (inside the load)'}`)
        } else if (c.readyMs != null) console.log('  first-person paint: none recorded (no first person, or a build older than fp-paint)')
        console.log('  steps (total ms, count):')
        for (const [k, v] of Object.entries(c.steps ?? {}).slice(0, 15)) console.log(`    ${s1(v.totalMs).padStart(9)}  x${String(v.n).padEnd(5)} ${k}`)
        for (const st of r.setupSteps ?? []) console.log(`  rebuilt before it: ${st.step} ${s1(st.seconds)} s`)
        // Work redone since the previous report (serve_redone.go): empty on a repeat open of an
        // unchanged build. Absent in reports older than the list.
        if (!Array.isArray(r.workRedone)) console.log('  work redone: not recorded (a build older than the list)')
        else if (!r.workRedone.length) console.log('  work redone: none')
        else {
          console.log(`  WORK REDONE: ${r.workRedone.length}`)
          for (const w of r.workRedone) console.log(`    ${s1(w.t).padStart(7)} s  ${w.what}  ${w.key ?? ''}  (${w.reason})`)
        }
        const b = r.system?.build
        if (b) console.log(`  build id: ${b.version} commit ${b.commit || '-'}${b.commitFrom === 'vcs' ? ' (vcs stamp)' : ''} exe ${b.exe || '-'}; IT3D_: ${(b.env ?? []).join(' ') || 'none'}`)
        if (stepsOpt) {
          const { rows, missing } = pickSteps(c.steps, stepsOpt)
          console.log(`  steps asked (${stepsOpt === 'all' ? `every step, ${rows.length}` : stepsOpt}; total ms, count, first at, longest):`)
          for (const [k, v] of rows) console.log(`    ${s1(v.totalMs).padStart(9)}  x${String(v.n).padEnd(5)} ${k}${v.firstAt != null ? `  first at ${s1(v.firstAt / 1000)} s` : ''}${v.maxMs != null ? `  longest ${s1(v.maxMs)} ms` : ''}`)
          if (missing.length) { console.log(`FAIL no step ${missing.join(', ')} in ${r.id}`); return 2 }
        }
        console.log(`  full report: ${ctx.server}/api/load-reports/${r.id}`)
        return 0
      }
      const lines = await get(`/api/load-reports?limit=${arg ?? 10}`)
      if (!lines.length) { console.log(`no load reports yet${await diagNote(ctx.server)}`); return 0 }
      for (const l of lines) {
        const p = l.phases ?? {}
        const sm = l.summary ?? {}
        console.log(`${l.id}  ${new Date(l.started).toLocaleString()}  ${l.label}`)
        console.log(`    ${l.outcome} ${s1(l.totalS)} s | variant-prepare ${s1(p['variant-prepare'])} warmup ${s1(p.warmup)} | late load ${s1(l.lateLoadingMs)} ms shown ${s1(l.lateShownMs)} ms | long tasks ${s1(l.longTaskMs)} ms (max ${s1(l.longTaskMaxMs)}) | CPU ${s1(sm.cpuAvg)}% GPU ${s1(sm.gpuAvg)}% | read ${s1(sm.readMB)} MB | working set peak ${s1(sm.workingSetPeakMB)} MB`)
        if (l.error || l.contextLost) console.log(`    FAILED: ${l.error || '(no text)'}${l.contextLost ? '; WebGL context LOST' : ''}`)
        if (l.redone) console.log(`    WORK REDONE: ${l.redone} (loads ${l.id} lists them)`)
        console.log(`    ran on: ${recordSettings(l.view)}`)
      }
      return 0
    },
  },
  {
    name: 'freezes',
    args: '[n | <id> | --since mark | --since <label>]',
    does: 'the app\'s own record of every freeze (>= 250 ms) in a film: film time, causes, CPU/GPU around it; --since mark only those after the last mark, --since <label> after the hand mark of that label, with the move that was running',
    verdict: 'reads the server\'s records: exit 5 no server, 2 no such record or a build without the recorder; --since exits 1 when no such mark was set, and says which mark it read and when it was set',
    detail: [
      '  node tools/theater.mjs freezes [n | <id>]           the app\'s own record of every freeze (>= 250 ms) in a film:',
      '                                                      film time, causes (late links, pools, paint, scripts), CPU/GPU',
      '  node tools/theater.mjs freezes --since mark         only the freezes after the last mark (every driving move',
      '                                                      writes one; `mark [label]` sets one), each with the move',
      '                                                      that was running',
      '  node tools/theater.mjs freezes --since <label>      after the hand mark `mark <label>` (also mark:<label>): kept',
      '                                                      until the next `mark <label>`, whatever moves ran since',
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const m = await ctx.tool(['mark', 'drill'])
      const r = await ctx.tool(['freezes', '--since', 'mark'])
      const ok = m.code === 0 && r.code === 0 && /since the mark mark drill/.test(r.out)
      return { ok, detail: ok ? r.last : `mark exit ${m.code}, freezes exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const hasSince = argv.includes('--since')
      const since = takeOpt(argv, 'since')
      if (hasSince && !since) { console.log('FAIL freezes --since mark | <label> | mark:<label>'); return 1 }
      // The app's own freeze records (serve_freezes.go, freezeWatch3d.ts): with Diagnostics on, every
      // frame of 250 ms or more while a film shows writes one, with nobody watching. `freezes [n]` lists
      // the latest; `freezes <id>` details one. Server only.
      const arg = argv[0]
      const get = async (p) => {
        let res
        try { res = await fetch(`${ctx.server}${p}`, { signal: AbortSignal.timeout(10000) }) } catch (e) { fail(5, `no app answers at ${ctx.server}: ${e.message}`) }
        if (res.status === 404) fail(2, p.startsWith('/api/freezes?') ? 'this build records no freezes (older than the freeze recorder)' : `no freeze ${arg}`)
        if (!res.ok) fail(2, `${p}: HTTP ${res.status}`)
        return res.json()
      }
      const s1 = (x) => (x == null ? '-' : Number(x).toFixed(1))
      if (arg && !/^\d+$/.test(arg)) {
        const r = await get(`/api/freezes/${arg}`)
        const c = r.client ?? {}
        console.log(`${new Date(r.started).toLocaleString()}  ${r.label}\n  build ${r.build}; match ${r.matchId ?? '-'} (${c.stage ?? '-'}); ${c.frames} long frame(s), worst ${s1(c.worstFrameMs)} ms; film frames ${JSON.stringify(c.filmFrames)}; programs ${JSON.stringify(c.programs)}`)
        if (systemLine(r.system)) console.log(systemLine(r.system))
        console.log(`  ran on: ${recordSettings(r.client?.view)}`)
        const sm = r.summary ?? {}
        console.log(`  during it: app CPU max ${s1(sm.cpuMax)}% (machine ${s1(sm.sysCpuMax)}%); GPU max ${s1(sm.gpuMax)}%; disk read ${s1(sm.readMB)} MB write ${s1(sm.writeMB)} MB; ${sm.requests} requests`)
        console.log('  seconds around it (t from its start): ' + (r.samples ?? []).map((x) => `${s1(x.t)}s cpu ${Math.round(x.cpu)}% gpu ${x.gpu ?? '-'}% rd ${s1(x.readMB)}`).join(' | '))
        for (const l of c.lateLinks ?? []) console.log(`  late link +${s1(l.at)} ms: ${s1(l.ms)} ms ${l.material} into ${l.target}  (${l.path})`)
        for (const o of c.lateObjects ?? []) console.log(`  made late +${s1(o.at)} ms: ${o.pool ? 'POOL ' : ''}${o.path}`)
        for (const d of c.firstDrawsBefore ?? []) console.log(`  first draw in the second before, ${s1(d.at)} ms: ${firstDrawLine(d)}`)
        for (const d of c.firstDraws ?? []) console.log(`  first draw +${s1(d.at)} ms: ${firstDrawLine(d)}`)
        for (const s of c.jsStacks ?? []) console.log(`  js stack ${s1(s.ms)} ms (${s.samples} samples${s.gapMs != null ? `, longest gap ${s1(s.gapMs)} ms` : ''}): ${s.stack.join(' < ')}`)
        for (const g of c.gpuReads ?? []) console.log(`  GPU readback +${s1(g.at)} ms: ${s1(g.ms)} ms in ${g.call} (${g.owner})`)
        for (const f of c.longFrames ?? []) console.log(`  long animation frame +${s1(f.at)} ms: ${s1(f.ms)} ms (blocking ${s1(f.blockingMs)}, render at ${f.renderAt ?? '-'}, layout at ${f.layoutAt ?? '-'})`)
        for (const s of c.scripts ?? []) console.log(`    script ${s1(s.ms)} ms ${s.fn || '?'} (${s.file}) via ${s.type} ${s.invoker}${s.layoutMs ? `, forced layout ${s1(s.layoutMs)} ms` : ''}`)
        for (const t of c.longTasks ?? []) console.log(`  long task +${s1(t.at)} ms: ${s1(t.ms)} ms`)
        if (c.added?.count) console.log(`  page elements added: ${c.added.count} ${JSON.stringify(c.added.kinds)}`)
        for (const [k, v] of Object.entries(c.steps ?? {})) console.log(`  step ${k}: ${s1(v.totalMs)} ms x${v.n}`)
        for (const q of (r.requests ?? []).slice(0, 10)) console.log(`  request +${s1(q.t)} s ${q.path} ${q.status} ${s1(q.bytes / 1048576)} MB ${s1(q.ms)} ms`)
        console.log(`  full record: ${ctx.server}/api/freezes/${r.id}`)
        return 0
      }
      const row = (l) => `${l.id}  ${new Date(l.started).toLocaleString()}  ${l.label}  | CPU ${s1(l.summary?.cpuMax)}% GPU ${s1(l.summary?.gpuMax)}% read ${s1(l.summary?.readMB)} MB  | ${recordSettings(l.view)}`
      if (since) {
        let marks
        try { marks = readMarks(marksOf(ctx)) } catch (e) { console.log(`FAIL ${e.message}`); return 2 }
        const picked = pickMark(marks, since)
        if (picked.error) { console.log(`FAIL ${picked.error}`); return 1 }
        const list = freezesSince(await get('/api/freezes?limit=200'), marks, picked.mark)
        for (const l of list) console.log(`${row(l)}\n    during ${markPhrase(l.during)}`)
        console.log(`${list.length} freeze(s) since the mark ${markPhrase(picked.mark)}, ${picked.which}${list.length ? '' : await diagNote(ctx.server)}${THREAD_NOTE}`)
        return 0
      }
      const lines = await get(`/api/freezes?limit=${arg ?? 20}`)
      if (!lines.length) { console.log(`no freezes recorded${await diagNote(ctx.server)}${THREAD_NOTE}`); return 0 }
      for (const l of lines) console.log(row(l))
      return 0
    },
  },
  {
    name: 'mark',
    args: '[label]',
    does: 'sets a mark by hand in <data>/logs/mark.json (every driving move writes one as it starts), for freezes --since mark; a labeled one is also kept by its label',
    verdict: 'reads the file back and exits 2 unless the last mark (and the labeled one) is the one written',
    detail: [
      '  node tools/theater.mjs mark [label]                a hand mark: `freezes --since mark` lists only what came after it',
      '                                                      until the next driving move; with a label it is kept by name until',
      '                                                      the next `mark <label>`: `freezes --since <label>`',
    ],
    drill: { needs: 'none', run: async (ctx) => {
      const data = path.join((await import('node:os')).tmpdir(), 'theater-drill-mark')
      const r = await ctx.tool(['mark', 'drill label', '--data', data])
      let last = null
      try { last = JSON.parse(fs.readFileSync(markFile(data), 'utf8')).last } catch {}
      const ok = r.code === 0 && last?.move === 'mark' && last?.args === 'drill label'
      return { ok, detail: ok ? `marked ${last.at}` : `exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const file = marksOf(ctx)
      const lane = takeOpt(argv, 'lane') ?? process.env.THEATER_LANE ?? null
      const mark = { move: 'mark', args: argv.join(' '), at: new Date().toISOString(), ...(lane ? { lane } : {}) }
      let marks = { last: null, recent: [] }
      try { marks = readMarks(file) } catch {}
      fs.mkdirSync(path.dirname(file), { recursive: true })
      // A labeled hand mark is also kept by its label: the driving moves' own marks move only `last`.
      const label = mark.args || null
      fs.writeFileSync(file, JSON.stringify(addMark(marks, mark, { named: label }), null, 1) + '\n')
      const read = readMarks(file)
      const back = read.last
      if (back?.at !== mark.at || back.args !== mark.args || (label && read.named?.[label]?.at !== mark.at)) { console.log(`FAIL ${file} does not read back the mark`); return 2 }
      console.log(`marked ${mark.args || '(no label)'} at ${mark.at}${label ? `; kept as "${label}" until the next \`mark ${label}\`: freezes --since ${label.includes(' ') ? `"${label}"` : label}` : ''}`)
      return 0
    },
  },
]
