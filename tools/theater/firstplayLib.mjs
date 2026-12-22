// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// firstplayLib.mjs — the pure part of `readycheck <matchId> --script firstplay`, the scripted cold
// first-play gate (the app side is firstplay.mjs). Tested with fake ledgers and freeze records in
// firstplayLib.test.mjs.
//
// What it holds:
//   - STEPS, the step table: one row per step, each with how its time is found from the ledger,
//     its act and its play span. A new first appearance to exercise is ONE row here.
//   - pickStep: a row's time from the ledger's events (or NO CASE / SKIP, never an invented time).
//   - playOrder: the rows in film order (setup at film 0, the timed rows by span start, the acts).
//   - classifyFreeze: a freeze record's failing classes (the gate's terms), UNCLASSED, SEEK (an
//     unclassed stall just after one of the script's seeks: listed, not gated), or ignored;
//     seekWindowProblem refuses a row whose event falls inside its own seek's window.
//   - coldVerdict: whether the load report's label proves a cold open ("first open on this build").
//   - summaryLines and the exit code.
//
// Ledger facts the rows use (CONFIRMED 2026-12-21; serve_ledger.go answers each kind
// when asked by `kind=`, `types` lists typed kinds only):
//   zoom (type weapon, actor, facts.endMs); kill (actor the killer, target the victim); medal
//   (type the medal); objective (types flag_grabs, zone_captures, ...; objective/kills and
//   objective/assists exist in every mode and are skipped, or the row fires on the first kill
//   again) and zoneCaptured (Live Fire); damage (target the one hit, actor the shooter); spawn (one
//   per life); pickup (type the item: hinf_* is a weapon); grenade (type frag or plasma, actor the
//   thrower); round (type end at each round break, the HUD's roundTransitions; type match at the
//   match end, the end screen's play-window end; serve_ledger_rounds.go).
import { SLOW_FIRST_DRAW_MS } from './notes.mjs'
import { storedOffDefaults } from './defaultsLib.mjs'

/** Exit codes: 0 every step passed (NO CASE rows counted, not failed), 7 a step or the end check failed, 8 NO PROOF (not a cold open). */
export const EXIT_PASS = 0
export const EXIT_FAIL = 7
export const EXIT_NO_PROOF = 8
export const SETTLE_MS = 2000
export const FREEZE_MIN_MS = 250
// The fixed span after a death when the ledger has no spawn after it (printed as such).
export const DEATH_FALLBACK_MS = 10000

const isWeapon = (e) => /(^|\/)hinf_/.test(String(e.type ?? ''))
const notKillStat = (e) => !/(^|\/)(kills|assists)$/.test(String(e.type ?? ''))

/**
 * The step table. `find`: the ledger kinds to search, who must be the follow (actor, target, any)
 * and a filter; `lead`/`play`: the span is [event - lead, event - lead + play] (ms); `untilNext`:
 * the span ends at the follow's next event of that kind plus `plusMs` instead; `onlyIfNoCase`:
 * the row runs only when the named row had no case; `noLedgerKind`: the ledger has no kind for
 * the row (NO CASE naming it); `find.types`: the types in order of preference (the first type
 * with an event wins); `noCaseText`: the NO CASE reason when no event is found. `act`: what firstplay.mjs does before the span, by name;
 * `setup`: the row runs first, at film 0 (a seek there), acts only, no span. A row
 * without `find` needs no time (it acts on the moment the film is at).
 */
export const STEPS = [
  { name: 'setup', act: ['sound-on', 'view-1st'], setup: true, span: 'at film 0: sound on (a real click), the follow in 1st; no play' },
  { name: 'scope', find: { kinds: ['zoom'], who: 'actor' }, lead: 2000, play: 4000, span: "the follow's first zoom - 2 s, 4 s" },
  { name: 'kill', find: { kinds: ['kill'], who: 'actor' }, lead: 2000, play: 4000, span: 'first kill - 2 s, 4 s' },
  { name: 'medal', find: { kinds: ['medal'], who: 'actor' }, lead: 2000, play: 4000, onlyIfNoCase: 'kill', span: 'first medal - 2 s, 4 s (only when the kill step had none)' },
  { name: 'objective', find: { kinds: ['objective', 'zoneCaptured'], who: 'any', filter: notKillStat, filterText: 'objective/kills and objective/assists skipped' }, lead: 2000, play: 4000, span: 'first objective event - 2 s, 4 s' },
  { name: 'hit', find: { kinds: ['damage'], who: 'target' }, lead: 2000, play: 3000, span: 'first damage taken - 2 s, 3 s' },
  { name: 'death', find: { kinds: ['kill'], who: 'target' }, lead: 2000, untilNext: { kinds: ['spawn'], plusMs: 2000 }, span: 'first death - 2 s, through the respawn + 2 s' },
  { name: 'swap', find: { kinds: ['pickup'], who: 'actor', filter: isWeapon, filterText: 'a weapon (hinf_*)' }, lead: 2000, play: 3000, span: 'first weapon pickup - 2 s, 3 s' },
  { name: 'grenade', find: { kinds: ['grenade'], who: 'actor' }, lead: 2000, play: 3000, span: 'first grenade thrown - 2 s, 3 s' },
  { name: 'scoreboard', act: ['tab-hold'], span: 'hold Tab 2 s' },
  { name: 'drawer', act: ['drawer'], span: 'open, then close' },
  { name: 'views', act: ['views'], span: '3rd, free, 2D, back to 1st' },
  { name: 'follow-switch', act: ['follow-switch'], span: 'follow a player on the other team, play 3 s, then back' },
  { name: 'round-end', find: { kinds: ['round'], who: 'any', types: ['end', 'match'] }, lead: 2000, play: 4000, noCaseText: 'the film has no round end', span: 'the first round end (else the match end) - 2 s, play past it' },
  { name: 'speed', act: ['speed'], span: '0.5x 2 s, 2x 2 s, back to 1x' },
  { name: 'resize', act: ['resize'], span: 'emulated 1280x720 for 3 s, then cleared' },
]

/** Every ledger kind the table asks for (each asked by `kind=`). */
export function kindsAsked(steps = STEPS) {
  const out = new Set()
  for (const s of steps) {
    for (const k of s.find?.kinds ?? []) out.add(k)
    for (const k of s.untilNext?.kinds ?? []) out.add(k)
  }
  return [...out]
}

const xuidOf = (p) => (p?.xuid == null ? null : String(p.xuid))
function involves(e, who, xuid) {
  if (who === 'any') return true
  if (who === 'actor') return xuidOf(e.actor) === xuid
  if (who === 'target') return xuidOf(e.target) === xuid
  return xuidOf(e.actor) === xuid || xuidOf(e.target) === xuid
}

/** The earliest event of <kinds> in <events> that <who> (actor, target, any, either) matches for <xuid>, after <afterMs>. */
export function firstEvent(events, { kinds, who = 'actor', filter = null }, xuid, afterMs = -Infinity) {
  let best = null
  for (const e of events ?? []) {
    if (!kinds.includes(e.kind) || !(e.ms > afterMs) || !involves(e, who, xuid)) continue
    if (filter && !filter(e)) continue
    if (!best || e.ms < best.ms) best = e
  }
  return best
}

/** firstEvent, but with find.types: the earliest event of the first type in that order that has one. */
function firstPreferred(events, find, xuid) {
  if (!find.types) return firstEvent(events, find, xuid)
  for (const t of find.types) {
    const e = firstEvent(events, { ...find, filter: (x) => x.type === t && (!find.filter || find.filter(x)) }, xuid)
    if (e) return e
  }
  return null
}

const whoWord = { actor: "the follow's", target: 'the follow taking a', any: 'any' }

/**
 * A row's moment from the ledger's events: { at, fromMs, toMs, event, note } for a case,
 * { noCase: reason } when the film lacks it, { skip: reason } when an earlier row covered it,
 * { act: true } for a row that needs no time. <done> maps an earlier row's name to its pick.
 */
export function pickStep(row, events, followXuid, done = {}) {
  if (row.onlyIfNoCase && done[row.onlyIfNoCase] && !done[row.onlyIfNoCase].noCase) return { skip: `the ${row.onlyIfNoCase} step had a case` }
  if (row.noLedgerKind) return { noCase: `the ledger has no ${row.noLedgerKind} kind` }
  if (!row.find) return { act: true }
  const e = firstPreferred(events, row.find, followXuid)
  if (!e && row.noCaseText) return { noCase: row.noCaseText }
  if (!e) return { noCase: `no ${row.find.kinds.join('/')} event (${whoWord[row.find.who] ?? row.find.who}${row.find.filterText ? `, ${row.find.filterText}` : ''}) in the ledger` }
  const fromMs = Math.max(0, e.ms - (row.lead ?? 0))
  if (row.untilNext) {
    const next = firstEvent(events, { kinds: row.untilNext.kinds, who: 'either' }, followXuid, e.ms)
    if (next) return { at: e.ms, fromMs, toMs: next.ms + row.untilNext.plusMs, event: e, note: `${e.kind} at ${s1(e.ms)} s, ${next.kind} at ${s1(next.ms)} s` }
    return { at: e.ms, fromMs, toMs: e.ms + DEATH_FALLBACK_MS, event: e, note: `${e.kind} at ${s1(e.ms)} s; no ${row.untilNext.kinds.join('/')} after it: a fixed ${DEATH_FALLBACK_MS / 1000} s span` }
  }
  return { at: e.ms, fromMs, toMs: fromMs + (row.play ?? 0), event: e, note: `${e.kind}${e.type ? `/${e.type}` : ''} at ${s1(e.ms)} s` }
}

const s1 = (ms) => (ms / 1000).toFixed(1)

/**
 * The order the rows play in, once every row is picked (<picks>: name -> pickStep's answer).
 * setup (acts only, at film 0, no span) first, then the timed rows by their span's start, then the
 * act-only rows in table order. In table order a later row seeks back over film an earlier row
 * already played past, so a first appearance could fire inside the wrong row's span and be charged
 * to the wrong step. A timed row without a span (NO CASE, SKIP) plays nothing and comes after them, in table order.
 * (Setup and scope were one row once, played from 0 to the first zoom + 3 s: with the first zoom
 * at 87 s it covered every other row's span and took every first appearance.)
 */
export function playOrder(steps, picks) {
  const timed = (s) => !!(s.find || s.noLedgerKind) && !s.setup
  const start = (s) => picks[s.name]?.fromMs ?? Infinity
  const first = steps.filter((s) => s.setup)
  const byTime = steps.map((s, i) => ({ s, i })).filter(({ s }) => timed(s)).sort((a, b) => start(a.s) - start(b.s) || a.i - b.i).map(({ s }) => s)
  const acts = steps.filter((s) => !s.setup && !timed(s))
  return [...first, ...byTime, ...acts]
}

/**
 * What the gate changes on the page, put back at its end (a `finally` in firstplay.mjs, on PASS,
 * FAIL and NO PROOF alike). The setup row's real click once left `replay-sound-on=true` stored and
 * the app off its defaults after a run. A state is { sound (the Sound control pressed, null without
 * one), followed, camera, view (window.__it3dPov()), speed (__it3dPlayer.now()), emulated (the
 * resize step's override still set), stored (window.__it3dPrefs.stored(), the `defaults` move's
 * read) }. restoreActs(start, end): the acts that put each changed part back, in order, and nothing
 * for a part that did not change or was not read. Each act is { what, line } plus `args` (a
 * theater.mjs move), or `click: 'sound'`, or `emulation: 'clear'`.
 */
export function restoreActs(start, end) {
  const acts = []
  if (start.sound != null && end.sound != null && start.sound !== end.sound) {
    acts.push({ what: 'sound', click: 'sound', line: `sound ${end.sound ? 'on' : 'off'} -> ${start.sound ? 'on' : 'off'} (the Sound control, clicked)` })
  }
  const povRead = (s) => s.view != null || s.camera != null
  if (povRead(start) && povRead(end) && (start.followed !== end.followed || start.camera !== end.camera || start.view !== end.view)) {
    // The 3D part first (pov leaves 2D for a 1st/3rd/free ask), then 2D again when it started there.
    const was = `${start.followed ?? 'nobody'} ${start.camera}, view ${start.view}`
    if (start.camera === 'free') acts.push({ what: 'view', args: ['pov', 'free'], line: `the free camera (was ${was})` })
    else if (start.followed && (start.camera === '1st' || start.camera === '3rd')) acts.push({ what: 'follow', args: ['pov', start.followed, start.camera], line: `follow ${start.followed} ${start.camera} (was ${was})` })
    else {
      if (start.followed) acts.push({ what: 'follow', args: ['pov', start.followed], line: `follow ${start.followed} (was ${was})` })
      if (start.camera === 'orbit') acts.push({ what: 'view', args: ['view', 'orbit'], line: 'the orbit camera' })
    }
    if (start.view === '2d') acts.push({ what: 'view', args: ['view', '2d'], line: 'view 2d' })
  }
  if (start.speed != null && end.speed != null && Number(start.speed) !== Number(end.speed)) {
    acts.push({ what: 'speed', args: ['speed', String(start.speed)], line: `speed ${end.speed}x -> ${start.speed}x` })
  }
  if (end.emulated && !start.emulated) acts.push({ what: 'viewport', emulation: 'clear', line: 'the emulated viewport cleared (Emulation.clearDeviceMetricsOverride)' })
  return acts
}

/**
 * The start read's note when the stored settings are already off the app's defaults (the
 * `defaults` move's own comparison, defaultsLib.mjs), so a run never certifies a non-default start
 * as clean: "NOTE the app started off defaults: k=v, ...", or null on a default start.
 */
export function startNote(stored) {
  const off = storedOffDefaults(stored)
  return off.length ? `NOTE the app started off defaults: ${off.map(([k, v]) => `${k}=${v}`).join(', ')}` : null
}

/** The stored settings that differ between two `__it3dPrefs.stored()` reads: ["key a -> b"]. */
export function storedDiff(a, b) {
  if (!a || !b) return []
  const out = []
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) out.push(`${k} ${a[k] ?? '(unset)'} -> ${b[k] ?? '(unset)'}`)
  return out.sort()
}

/** The confirm line after the restore: { ok, line } from the start state and a fresh read. */
export function restoreVerdict(start, after) {
  const off = [...restoreActs(start, after).map((a) => a.what), ...storedDiff(start.stored, after.stored).map((d) => `stored ${d}`)]
  const unread = !start.stored || !after.stored ? ' (stored settings unread: a build without window.__it3dPrefs.stored)' : ''
  return off.length ? { ok: false, line: `NOT RESTORED still off from the start: ${off.join('; ')}${unread}` } : { ok: true, line: `RESTORED sound, follow and view, speed and viewport as at the start${unread || '; stored settings as at the start'}` }
}

/** The roster's other-team player for <follow> (the first in roster order), or null. */
export function otherTeamPlayer(roster, follow) {
  return (roster ?? []).find((p) => p.xuid !== follow?.xuid && p.team != null && p.team !== follow?.team) ?? null
}

/**
 * A freeze record's verdict under the gate's terms: { ignored: true } under FREEZE_MIN_MS, else
 * { fails: [{ cls, owner }] }: each failing class found in its causes (late link, late pool,
 * object made late, first draw of SLOW_FIRST_DRAW_MS or more, unwarmed:, first canvas paint, image
 * decoded, audio decoded, GPU readback), or one UNCLASSED entry when it has none of them. GPU
 * readback says where the page waited on the GPU process, not what kept that busy. A record is the
 * server's detail (`/api/freezes/<id>`: ms, causes, client.lateLinks/firstDraws/lateObjects).
 */
export function classifyFreeze(rec, seeks = []) {
  const ms = Number(rec?.ms ?? rec?.client?.ms ?? 0)
  if (!(ms >= FREEZE_MIN_MS)) return { ignored: true }
  const verdict = failingClasses(rec)
  // A seek's own stall: no failing class but a readback (where any stall may land), started within SEEK_WINDOW_MS after a seek the script
  // issued. Listed, never gated; a failing class in the window still fails.
  if (verdict.fails.every((f) => f.cls === 'UNCLASSED' || f.cls === 'GPU readback')) {
    const t = Date.parse(rec.started ?? '')
    const s = Number.isFinite(t) ? seeks.find((x) => t >= x.at && t <= (x.done ?? x.at) + SEEK_WINDOW_MS) : null
    if (s) return { seek: { cls: 'SEEK', owner: `seek to ${Number(s.toS).toFixed(1)} s`, ms } }
  }
  return verdict
}

/** How long after a seek the script issued an unclassed freeze is that seek's own stall (SEEK). */
export const SEEK_WINDOW_MS = 1500
export const SEEK_WINDOW_CLASS = 'script: event inside the seek window'

/**
 * A picked row whose event would fall inside the SEEK_WINDOW_MS after its own seek (its span's
 * start), so a SEEK stall could hide the first appearance: { cls, owner } to fail it unplayed,
 * else null. The rows lead by 2 s; what can still hit it is a start clamped at 0 for an event in
 * the film's first seconds.
 */
export function seekWindowProblem(pick) {
  if (pick?.fromMs == null || pick.at == null) return null
  if (pick.at - pick.fromMs >= SEEK_WINDOW_MS) return null
  return { cls: SEEK_WINDOW_CLASS, owner: `event at ${s1(pick.at)} s, seek to ${s1(pick.fromMs)} s` }
}

function failingClasses(rec) {
  const causes = rec.causes ?? rec.client?.causes ?? []
  const c = rec.client ?? {}
  const fails = []
  for (const cause of causes) {
    let m
    if (/^\d+ late links? /.test(cause)) fails.push({ cls: 'late link', owner: c.lateLinks?.[0] ? `${c.lateLinks[0].material} into ${c.lateLinks[0].target}` : cause })
    else if ((m = /^late pool (.*)$/.exec(cause))) fails.push({ cls: 'late pool', owner: m[1] })
    else if (/^\d+ objects? made late/.test(cause)) fails.push({ cls: 'object made late', owner: c.lateObjects?.[0]?.path ?? cause })
    else if ((m = /^first canvas paint: (.*)$/.exec(cause))) fails.push({ cls: 'first canvas paint', owner: m[1] })
    else if ((m = /^image decoded: (.*)$/.exec(cause))) fails.push({ cls: 'image decoded', owner: m[1] })
    else if ((m = /^audio decoded: (.*)$/.exec(cause))) fails.push({ cls: 'audio decoded', owner: m[1] })
    else if ((m = /^GPU readback: (.*)$/.exec(cause))) fails.push({ cls: 'GPU readback', owner: m[1] })
    if ((m = /unwarmed: (.*)$/.exec(cause))) fails.push({ cls: 'unwarmed:', owner: m[1] })
  }
  // First draws count by their own time: the record's cause line names the first only, without ms.
  const slow = (c.firstDraws ?? []).filter((d) => Number(d.ms) >= SLOW_FIRST_DRAW_MS)
  if (slow.length) fails.push({ cls: `first draw >= ${SLOW_FIRST_DRAW_MS} ms`, owner: `${slow[0].material} into ${slow[0].target} ${Math.round(slow[0].ms)} ms${slow.length > 1 ? ` (+${slow.length - 1} more)` : ''}` })
  if (!fails.length) fails.push({ cls: 'UNCLASSED', owner: causes.length ? causes.join('; ') : 'no cause recorded' })
  return { fails }
}

/** A freeze record's film time in seconds (the list's filmS, else the client's filmMs), or null. */
export const filmSecondsOf = (rec) => (rec?.filmS != null ? Number(rec.filmS) : rec?.client?.filmMs != null ? rec.client.filmMs / 1000 : null)

/**
 * The step a freeze belongs to: the last step whose mark (ms since epoch) is at or before the
 * freeze's start. <marks>: [{ name, at }] in step order. Null before the first mark.
 */
export function stepAt(marks, t) {
  let best = null
  for (const m of marks) if (m.at <= t) best = m
  return best?.name ?? null
}

/**
 * Whether the load report's label proves a cold open: { proof, line }. Not "first open on this
 * build" is NO PROOF unless warmOk, which runs it and says so. No label at all is NO PROOF always
 * (no load report: Diagnostics off, or a build without reports).
 */
export function coldVerdict(label, { warmOk = false } = {}) {
  if (!label) return { proof: false, warm: false, line: 'NO PROOF no load report for this open (Diagnostics off? node tools/theater.mjs diag on)' }
  if (/first open on this build/.test(label)) return { proof: true, warm: false, line: `COLD ${label}` }
  if (warmOk) return { proof: true, warm: true, line: `WARM (--warm-ok: not a cold proof) ${label}` }
  return { proof: false, warm: true, line: `NO PROOF not a first open on this build: ${label} (a cold first play needs a build that never opened this map; --warm-ok runs it anyway, for work on the script)` }
}

/** One step's summary word: PASS, FAIL (classes), NO CASE (reason) or SKIP (reason). */
export function stepWord(r) {
  // A failure wins: a NO CASE row can still carry a failure (the seek-window refusal, the sweep).
  if (r.fails?.length) return `FAIL (${[...new Set(r.fails.map((f) => f.cls))].join(', ')})`
  if (r.noCase) return `NO CASE (${r.noCase})`
  if (r.skip) return `SKIP (${r.skip})`
  return 'PASS'
}

/**
 * The summary lines and the exit code. <results>: [{ name, noCase?, skip?, fails? }] in step
 * order; <endFails>: the end check's failure lines (LATE LINKS, LATE POOLS, objects made late,
 * generator and program links); <cold>: coldVerdict's answer; <note>: startNote's line, when the app started off its defaults.
 */
export function summary(results, { endFails = [], cold, seekStalls = 0, note = null }) {
  const w = Math.max(...results.map((r) => r.name.length))
  const lines = results.map((r) => `  ${r.name.padEnd(w)}  ${stepWord(r)}`)
  for (const f of endFails) lines.push(`  ${'end'.padEnd(w)}  FAIL (${f})`)
  const n = (p) => results.filter(p).length
  const failed = n((r) => r.fails?.length)
  const noCase = n((r) => r.noCase && !r.fails?.length)
  const passed = n((r) => !r.noCase && !r.skip && !r.fails?.length)
  const skipped = n((r) => r.skip && !r.fails?.length)
  const code = failed || endFails.length ? EXIT_FAIL : EXIT_PASS
  const head = `${code === EXIT_PASS ? 'PASS' : 'FAIL'} firstplay: ${passed} PASS, ${failed} FAIL, ${noCase} NO CASE, ${skipped} SKIP of ${results.length} steps${endFails.length ? `, ${endFails.length} end check(s) failed` : ''}; ${seekStalls} seek stall(s), not gated${cold?.warm ? '; WARM (--warm-ok): not a cold proof' : ''}${noCase ? `; ${noCase} step(s) this film does not exercise` : ''}${note ? `; ${note}` : ''}`
  return { lines: [...lines, head], code }
}
