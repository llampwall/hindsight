// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// firstplay.mjs — the app side of `readycheck <matchId> --script firstplay`, the scripted cold
// first-play gate. theater.mjs's readycheck reopens the match fresh as it always did, then hands
// over here: the cold check (the load report's label), the step table (firstplayLib.mjs STEPS)
// played step by step, a gate after each, and the summary.
//
// Everything on the page goes through the existing moves (runTool: seek, play, pause, speed,
// view, pov, key, drawer, click, mark, eval); the only hand CDP is the two Emulation calls of the
// resize step (`emulate`, given by theater.mjs). The load reports, the ledger and the freeze
// records are read from the app server over HTTP, the same endpoints `loads`, `events` and
// `freezes` read.
//
// The gate, after each step (the step's mark, its act and span, a 2 s settle): the freeze records
// started since the step's own mark (driving moves write their own marks, so the step's mark time
// is kept here rather than `mark.json`'s last), each classified by classifyFreeze, and the page's
// `window.__it3dFreezeClasses.counts()` and late objects against the step before. After the last
// step one sweep re-reads every record since the first mark (the page sends them up to 3 s late,
// freezeWatch3d FLUSH_MS) and gives each to the step whose mark came last before it. Rows play in
// film order (playOrder). An unclassed freeze just after one of the script's own seeks is SEEK:
// listed with its ms and film time, counted in the head line, never gated.
import { runTool } from './toolMoves.mjs'
import { rosterFromLedger, teamWord } from './playersLib.mjs'
import { STEPS, kindsAsked, pickStep, playOrder, seekWindowProblem, classifyFreeze, coldVerdict, summary, stepAt, otherTeamPlayer, filmSecondsOf, restoreActs, restoreVerdict, startNote, SETTLE_MS, EXIT_FAIL, EXIT_NO_PROOF, EXIT_PASS, SEEK_WINDOW_CLASS } from './firstplayLib.mjs'
import { storedRestore, storedRestoreJs } from './defaultsLib.mjs'

// The page posts freeze records in batches up to this long after the freeze (freezeWatch3d FLUSH_MS 3000).
const FLUSH_WAIT_MS = 3500
const POLL_MS = 2000
const SOUND_BUTTON = 'button[aria-label="Sound"][aria-pressed]'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const lastJson = (r) => { try { return JSON.parse(r.out.trim().split(/\r?\n/).at(-1)) } catch { return undefined } }

async function getJson(server, p, timeoutMs = 20000) {
  const res = await fetch(`${server}${p}`, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`)
  return res.json()
}

/** The load report of this open: the newest for <matchId> started at or after <sinceMs>, polled up to 30 s. */
async function loadLabel(server, matchId, sinceMs, log) {
  for (let i = 0; i < 15; i++) {
    let lines = []
    try { lines = await getJson(server, '/api/load-reports?limit=10') } catch (e) { log(`  load reports: ${e.message}`) }
    const hit = (lines ?? []).find((l) => l.matchId === matchId && Date.parse(l.started) >= sinceMs - 5000)
    if (hit) return hit
    if (i === 0) log('  waiting for this open\'s load report')
    await sleep(POLL_MS)
  }
  return null
}

/** Freeze list rows started at or after <sinceMs>, each with its detail record (causes, first draws, late objects). */
async function freezesSince(server, sinceMs) {
  const list = await getJson(server, '/api/freezes?limit=200')
  const rows = (list ?? []).filter((l) => Date.parse(l.started) >= sinceMs)
  const out = []
  for (const l of rows) {
    let d = null
    try { d = await getJson(server, `/api/freezes/${l.id}`) } catch {}
    out.push({ ...l, ...(d ?? {}), filmS: l.filmS ?? d?.filmS, started: l.started })
  }
  return out
}

const CLASSES_JS = 'JSON.stringify(window.__it3dFreezeClasses ? window.__it3dFreezeClasses.counts() : null)'
const OBJECTS_JS = 'JSON.stringify((() => { const l = window.__it3dLateLinks; if (!l) return null; const m = window.__it3dState?.matchId ?? null; return (l.objects ?? []).filter((x) => !m || x.matchId === m).map((o) => ({ path: o.path, pool: !!o.pool })) })())'

/** What grew in the freeze-class counts between two reads, as one phrase ('' when nothing). */
function classDelta(a, b) {
  if (!a || !b) return ''
  const bits = []
  for (const [k, owners] of [['canvases', 'canvasOwners'], ['images', 'imageNames'], ['audio', null]]) {
    const n = (b[k] ?? 0) - (a[k] ?? 0)
    if (n <= 0) continue
    const grown = owners ? Object.entries(b[owners] ?? {}).filter(([o, c]) => c > (a[owners]?.[o] ?? 0)).map(([o]) => o).slice(0, 3) : []
    bits.push(`${k} +${n}${grown.length ? ` (${grown.join('; ')})` : ''}`)
  }
  return bits.join(', ')
}

// What the gate changes and puts back (firstplayLib restoreActs): the Sound control, the pov read,
// the speed, and the stored settings (`defaults`' read, window.__it3dPrefs.stored()).
const RESTORE_READ_JS = `JSON.stringify((() => { const b = document.querySelector(${JSON.stringify(SOUND_BUTTON)}); const p = window.__it3dPov ? window.__it3dPov() : null; return { sound: b ? b.getAttribute('aria-pressed') === 'true' : null, followed: p?.followed ?? null, camera: p?.camera ?? null, view: p?.view ?? null, speed: window.__it3dPlayer?.now ? window.__it3dPlayer.now().speed : null, stored: window.__it3dPrefs?.stored ? window.__it3dPrefs.stored() : null } })())`

/**
 * Runs the script on the open, freshly reopened match. Returns the exit code. <ctx>: the tool's
 * ctx for runTool (toolPath, port, server, page); <emulate>(on): the resize step's Emulation
 * calls; <endChecks>(): the end check's failure lines (late links, pools, programs), as plain
 * readycheck fails on them; <openedAt>: when the reopen started (ms since epoch); <tracer>: --trace's
 * per-step tracer (stepTrace.mjs), null without it. A traced run's times carry the trace's own cost.
 *
 * The page state the gate changes is read first and put back in a `finally` on every exit (PASS,
 * FAIL, NO PROOF, a thrown error), then read again: one RESTORED / NOT RESTORED line. A NOT
 * RESTORED turns a PASS into exit 7 (the app left off its start state is a failed run).
 */
export async function runFirstplay({ ctx, emulate, log = console.log, ...rest }) {
  const tool = (args, o) => runTool(ctx, args, { timeoutMs: 60000, ...o })
  const readState = async () => lastJson(await tool(['eval', RESTORE_READ_JS], { timeoutMs: 15000 })) ?? {}
  const start = { ...(await readState()), emulated: false }
  const note = startNote(start.stored)
  log(`start state: sound ${start.sound == null ? '(no control)' : start.sound ? 'on' : 'off'}, ${start.followed ?? 'nobody'} ${start.camera}, view ${start.view}, speed ${start.speed}x${note ? `; ${note}` : ''}`)
  let emulated = false
  const trackedEmulate = async (on) => {
    if (on) emulated = true
    await emulate(on)
    if (!on) emulated = false
  }
  let code = 2
  try {
    code = await runGate({ ctx, tool, emulate: trackedEmulate, log, note, ...rest })
  } finally {
    log('\nputting back what the gate changed:')
    const acts = restoreActs(start, { ...(await readState()), emulated })
    if (!acts.length) log('  nothing changed')
    for (const a of acts) {
      log(`  ${a.line}`)
      try {
        if (a.click === 'sound') {
          const r = await tool(['click', SOUND_BUTTON, '--expect', `document.querySelector(${JSON.stringify(SOUND_BUTTON)})?.getAttribute('aria-pressed') === ${JSON.stringify(String(start.sound))}`])
          if (r.code !== 0) log(`    FAIL sound: exit ${r.code}: ${r.last}`)
        } else if (a.emulation === 'clear') await trackedEmulate(false)
        else {
          const r = await tool(a.args, { timeoutMs: 30000 })
          if (r.code !== 0) log(`    FAIL ${a.args.join(' ')}: exit ${r.code}: ${r.last}`)
        }
      } catch (e) { log(`    FAIL ${a.what}: ${e.message}`) }
    }
    // The controls store what they set (the Sound click writes `false` where the player had no
    // setting): the stored settings go back exactly as read at the start, an absent key removed.
    if (start.stored) {
      const fix = storedRestore(start.stored, (await readState()).stored)
      if (fix.remove.length || fix.set.length) {
        log(`  stored settings as at the start: ${[...fix.remove.map((k) => `${k} removed`), ...fix.set.map(([k, v]) => `${k}=${v}`)].join(', ')}`)
        const r = await tool(['eval', storedRestoreJs(fix)], { timeoutMs: 15000 })
        if (r.code !== 0) log(`    FAIL stored settings: exit ${r.code}: ${r.last}`)
      }
    }
    const v = restoreVerdict(start, { ...(await readState()), emulated })
    log(v.line)
    if (!v.ok && code === EXIT_PASS) code = EXIT_FAIL
  }
  return code
}

async function runGate({ ctx, tool, matchId, warmOk, openedAt, emulate, endChecks, log, note, tracer = null }) {
  const server = ctx.server

  // COLD ONLY: the load report's label says whether this build ever opened the map.
  const report = await loadLabel(server, matchId, openedAt, log)
  const cold = coldVerdict(report?.label ?? null, { warmOk })
  log(`${cold.line}${report ? ` (load ${report.id})` : ''}`)
  if (!cold.proof) return EXIT_NO_PROOF

  // The follow: the roster's first player (playersLib's resolver), and the other team's first.
  let roster = []
  try { roster = rosterFromLedger(await getJson(server, `/api/matches/${encodeURIComponent(matchId)}/ledger`, 60000)) } catch (e) { log(`FAIL the match ledger: ${e.message}`); return 2 }
  const follow = roster[0]
  if (!follow) { log('FAIL the ledger names no player'); return 2 }
  const other = otherTeamPlayer(roster, follow)
  log(`follow ${follow.gamertag} (${teamWord(follow.team)}); other team: ${other ? other.gamertag : 'none'}`)

  // Each kind the table asks for, asked by `kind=` (untyped kinds answer only that way).
  const events = []
  for (const k of kindsAsked()) {
    try {
      const b = await getJson(server, `/api/matches/${encodeURIComponent(matchId)}/ledger?kind=${encodeURIComponent(k)}`, 60000)
      events.push(...(b.events ?? []))
      log(`  ledger kind=${k}: ${b.counts?.[k] ?? (b.events ?? []).length} event(s)`)
    } catch (e) { log(`  ledger kind=${k}: ${e.message}`) }
  }

  const must = async (args, o) => {
    const r = await tool(args, o)
    if (r.code !== 0) throw new Error(`${args.join(' ')}: exit ${r.code}: ${r.last}`)
    return r
  }
  const filmNow = async () => lastJson(await tool(['eval', 'JSON.stringify(window.__it3dPlayer.now())'], { timeoutMs: 15000 })) ?? null
  const seeks = []
  let seekStalls = 0
  // A span: seek, play, poll the film every 2 s until its end (printing it), pause.
  const playSpan = async (fromMs, toMs) => {
    // Every seek's wall time (issued and returned): an unclassed freeze just after one is SEEK.
    const sk = { at: Date.now(), toS: fromMs / 1000 }
    await must(['seek', String(fromMs / 1000)])
    sk.done = Date.now()
    seeks.push(sk)
    await must(['play'])
    const until = Date.now() + (toMs - fromMs) + 30000
    for (;;) {
      await sleep(Math.min(POLL_MS, Math.max(200, toMs - fromMs)))
      const n = await filmNow()
      if (n) log(`    film ${Number(n.seconds).toFixed(1)} s${n.playing ? '' : ' (paused)'}`)
      if (n && n.seconds * 1000 >= toMs) break
      if (n && !n.playing) throw new Error(`the film stopped at ${Number(n.seconds).toFixed(1)} s before the span's end ${(toMs / 1000).toFixed(1)} s`)
      if (Date.now() > until) throw new Error(`the film did not reach ${(toMs / 1000).toFixed(1)} s in time`)
    }
    await must(['pause'])
  }
  const playFor = async (ms) => { await must(['play']); await sleep(ms); await must(['pause']) }
  const followFirst = (p) => must(['pov', p.xuid, '1st'], { timeoutMs: 30000 })

  const ACTS = {
    // A REAL click on the sound control (a user gesture, so the audio context runs). Already on:
    // off and on again, both real clicks.
    'sound-on': async () => {
      const pressed = `document.querySelector(${JSON.stringify(SOUND_BUTTON)})?.getAttribute('aria-pressed') === 'true'`
      const on = lastJson(await tool(['eval', `JSON.stringify(${pressed})`], { timeoutMs: 15000 }))
      if (on) await must(['click', SOUND_BUTTON, '--expect', `!(${pressed})`])
      await must(['click', SOUND_BUTTON, '--expect', pressed])
    },
    'view-1st': () => followFirst(follow),
    'tab-hold': () => must(['key', 'Tab', '--hold', '2']),
    drawer: async () => { await must(['drawer', 'open'], { timeoutMs: 30000 }); await must(['drawer', 'close'], { timeoutMs: 30000 }) },
    views: async () => {
      for (const v of ['3rd', 'free', '2d']) await must(['view', v], { timeoutMs: 30000 })
      // Back to 1st: the follow's first person (the free camera dropped the follow).
      await followFirst(follow)
    },
    'follow-switch': async () => {
      if (!other) throw new Error('no player on the other team')
      await followFirst(other)
      await playFor(3000)
      await followFirst(follow)
    },
    speed: async () => {
      await must(['speed', '0.5'])
      await must(['play'])
      await sleep(2000)
      await must(['speed', '2'])
      await sleep(2000)
      await must(['pause'])
      await must(['speed', '1'])
    },
    resize: async () => {
      await emulate(true)
      try { await playFor(3000) } finally { await emulate(false) }
    },
  }

  const marks = []
  let classesBefore = lastJson(await tool(['eval', CLASSES_JS], { timeoutMs: 15000 })) ?? null
  let objectsBefore = (lastJson(await tool(['eval', OBJECTS_JS], { timeoutMs: 15000 })) ?? []).length
  if (!classesBefore) log('  NOTE window.__it3dFreezeClasses is absent (Diagnostics off, or an older build): no class counts per step')
  await must(['speed', '1'])

  // Every row is picked first (medal reads kill's pick), then played in film order (playOrder):
  // in table order a later row seeks back over film already played, and a first appearance could
  // fire inside the wrong row's span. The results stay in table order for the summary.
  const picks = {}
  for (const row of STEPS) picks[row.name] = pickStep(row, events, follow.xuid, picks)
  const results = STEPS.map((row) => ({ name: row.name, fails: [], noCase: picks[row.name].noCase ?? null, skip: picks[row.name].skip ?? null }))

  for (const row of playOrder(STEPS, picks)) {
    const pick = picks[row.name]
    const r = results.find((x) => x.name === row.name)
    log(`\n== ${row.name}: ${row.span}${pick.note ? ` [${pick.note}]` : ''}`)
    if (pick.skip || (pick.noCase && !row.act)) { log(`  ${pick.skip ? 'SKIP' : 'NO CASE'} ${pick.skip ?? pick.noCase}`); continue }
    // An event inside its own seek's window could hide behind a SEEK stall: a script error, unplayed.
    const inWindow = seekWindowProblem(pick)
    if (inWindow) { r.fails.push(inWindow); log(`  FAIL ${inWindow.cls}: ${inWindow.owner} (not played)`); continue }
    const m = await tool(['mark', `firstplay ${row.name}`])
    const at = Date.parse(m.out.match(/ at (\S+)\s*$/m)?.[1] ?? '') || Date.now()
    marks.push({ name: row.name, at })
    if (tracer) await tracer.begin(row.name)
    try {
      // The setup row (sound on, first person) sets up every later step at film 0, with no span.
      if (row.setup) {
        log('  seek 0.0 s')
        const sk = { at: Date.now(), toS: 0 }
        await must(['seek', '0'])
        sk.done = Date.now()
        seeks.push(sk)
      }
      for (const a of row.act ?? []) { log(`  act ${a}`); await ACTS[a]() }
      if (pick.fromMs != null) { log(`  play ${(pick.fromMs / 1000).toFixed(1)} s to ${(pick.toMs / 1000).toFixed(1)} s`); await playSpan(pick.fromMs, pick.toMs) }
    } catch (e) {
      r.fails.push({ cls: 'act failed', owner: e.message })
      log(`  FAIL act: ${e.message}`)
      try { await tool(['pause']) } catch {}
    }
    if (pick.noCase) log(`  NO CASE ${pick.noCase} (its acts ran)`)
    await sleep(SETTLE_MS)
    // A freeze's record comes up to FLUSH_WAIT_MS after it closes: a traced step waits for its own.
    const traced = tracer ? await tracer.end(row.name) : false
    if (traced) await sleep(FLUSH_WAIT_MS)
    let seen = []
    try { seen = await freezesSince(server, at) } catch (e) { log(`  freezes: ${e.message}`) }
    for (const f of seen) {
      const c = classifyFreeze(f, seeks)
      if (c.seek) log(`  freeze ${f.id} ${Math.round(f.ms)} ms at film ${filmSecondsOf(f)?.toFixed(1) ?? '-'} s: SEEK (${c.seek.owner}), not gated`)
      else if (!c.ignored) log(`  freeze ${f.id} ${Math.round(f.ms)} ms at film ${filmSecondsOf(f)?.toFixed(1) ?? '-'} s: ${c.fails.map((x) => `${x.cls} (${x.owner})`).join('; ')}`)
    }
    if (traced) tracer.save(row.name, seen.filter((f) => !classifyFreeze(f).ignored))
    const classesNow = lastJson(await tool(['eval', CLASSES_JS], { timeoutMs: 15000 })) ?? null
    const grown = classDelta(classesBefore, classesNow)
    if (grown) log(`  freeze classes since the step before: ${grown}`)
    classesBefore = classesNow ?? classesBefore
    const objs = lastJson(await tool(['eval', OBJECTS_JS], { timeoutMs: 15000 })) ?? []
    if (objs.length > objectsBefore) {
      const made = objs.slice(objectsBefore)
      r.fails.push({ cls: 'object made after load', owner: `${made.length}: ${made.slice(0, 3).map((o) => `${o.pool ? 'POOL ' : ''}${o.path}`).join(', ')}` })
      log(`  FAIL ${made.length} object(s) made after load: ${made.slice(0, 3).map((o) => o.path).join(', ')}`)
    }
    objectsBefore = Math.max(objectsBefore, objs.length)
  }

  // The verdict's sweep: every record since the first mark, given to the step marked last before it.
  await sleep(FLUSH_WAIT_MS)
  if (marks.length) {
    let all = []
    try { all = await freezesSince(server, marks[0].at) } catch (e) { log(`FAIL the freeze records: ${e.message}`); return 2 }
    log('\nfailures:')
    let any = false
    const stalls = []
    for (const f of all) {
      const c = classifyFreeze(f, seeks)
      if (c.ignored) continue
      const step = stepAt(marks, Date.parse(f.started))
      const r = results.find((x) => x.name === step)
      if (!r) continue
      if (c.seek) { stalls.push({ step, f, c }); continue }
      r.fails.push(...c.fails)
      for (const x of c.fails) { any = true; log(`  ${step}  film ${filmSecondsOf(f)?.toFixed(1) ?? '-'} s  ${x.cls}  owner ${x.owner}  (freeze ${f.id}, ${Math.round(f.ms)} ms)`) }
    }
    for (const r of results) for (const x of r.fails.filter((y) => y.cls === 'act failed' || y.cls === 'object made after load' || y.cls === SEEK_WINDOW_CLASS)) { any = true; log(`  ${r.name}  ${x.cls}  ${x.owner}`) }
    if (!any) log('  none')
    // SEEK: the stalls of the script's own seeks with no failing class, listed every run, never gated.
    log(`seek stalls (not gated): ${stalls.length ? '' : 'none'}`)
    for (const { step, f, c } of stalls) log(`  ${step}  film ${filmSecondsOf(f)?.toFixed(1) ?? '-'} s  SEEK  ${Math.round(f.ms)} ms  owner ${c.seek.owner}  (freeze ${f.id})`)
    seekStalls = stalls.length
  }
  const endFails = await endChecks()
  const s = summary(results, { endFails, cold, seekStalls, note })
  log('')
  for (const l of s.lines) log(l)
  return s.code
}
