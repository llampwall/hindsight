// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// firstplayLib.test.mjs — the step table's time rules against fake ledgers, the freeze classes,
// the cold verdict and the summary (node --test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { STEPS, kindsAsked, pickStep, playOrder, seekWindowProblem, classifyFreeze, coldVerdict, summary, stepAt, otherTeamPlayer, restoreActs, restoreVerdict, storedDiff, startNote, EXIT_FAIL, EXIT_PASS, DEATH_FALLBACK_MS, SEEK_WINDOW_CLASS } from './firstplayLib.mjs'

const F = '100'
const O = '200'
const me = { xuid: F, team: 0 }
const foe = { xuid: O, team: 1 }
const row = (name) => STEPS.find((s) => s.name === name)
const ev = (kind, ms, extra = {}) => ({ id: `${kind}/${ms}`, kind, ms, ...extra })

test('every row has a name, a span text, and either a time rule, an act or a missing kind', () => {
  for (const s of STEPS) {
    assert.ok(s.name && s.span, s.name)
    assert.ok(s.find || s.act || s.noLedgerKind, s.name)
  }
  assert.equal(new Set(STEPS.map((s) => s.name)).size, STEPS.length)
  assert.deepEqual(kindsAsked().sort(), ['damage', 'grenade', 'kill', 'medal', 'objective', 'pickup', 'round', 'spawn', 'zoneCaptured', 'zoom'])
})

test('kill: the follow\'s first kill (as actor), 2 s before, 4 s long', () => {
  const events = [ev('kill', 9000, { actor: foe, target: me }), ev('kill', 30000, { actor: me, target: foe }), ev('kill', 20000, { actor: me, target: foe })]
  const p = pickStep(row('kill'), events, F)
  assert.equal(p.at, 20000)
  assert.equal(p.fromMs, 18000)
  assert.equal(p.toMs, 22000)
})

test('medal: only when the kill step had none', () => {
  const events = [ev('medal', 5000, { actor: me, type: 'double_kill' })]
  assert.ok(pickStep(row('medal'), events, F, { kill: { at: 1 } }).skip)
  const p = pickStep(row('medal'), events, F, { kill: { noCase: 'none' } })
  assert.equal(p.fromMs, 3000)
  assert.equal(p.toMs, 7000)
})

test('objective: any player, objective/kills and assists skipped, zoneCaptured counts', () => {
  const events = [ev('objective', 1000, { actor: foe, type: 'kills' }), ev('objective', 2000, { actor: foe, type: 'objective/assists' }), ev('zoneCaptured', 50000, { actor: foe }), ev('objective', 40000, { actor: foe, type: 'flag_grabs' })]
  assert.equal(pickStep(row('objective'), events, F).at, 40000)
  assert.ok(pickStep(row('objective'), events.slice(0, 2), F).noCase)
})

test('hit: the first damage the follow takes (target), 1 s before, 3 s long', () => {
  const events = [ev('damage', 3000, { actor: me, target: foe }), ev('damage', 8000, { actor: foe, target: me })]
  const p = pickStep(row('hit'), events, F)
  assert.deepEqual([p.at, p.fromMs, p.toMs], [8000, 6000, 9000])
})

test('death: through the follow\'s next spawn + 2 s, else a fixed span said so', () => {
  const death = ev('kill', 60000, { actor: foe, target: me })
  const events = [ev('spawn', 0, { actor: me }), death, ev('spawn', 61000, { actor: foe }), ev('spawn', 66000, { actor: me })]
  const p = pickStep(row('death'), events, F)
  assert.deepEqual([p.fromMs, p.toMs], [58000, 68000])
  const q = pickStep(row('death'), [death], F)
  assert.equal(q.toMs, 60000 + DEATH_FALLBACK_MS)
  assert.match(q.note, /fixed/)
})

test('swap: the first weapon pickup (hinf_*), not a grenade or power-up', () => {
  const events = [ev('pickup', 1000, { actor: me, type: 'grenade_frag' }), ev('pickup', 2000, { actor: me, type: 'powerup_overshield' }), ev('pickup', 7000, { actor: me, type: 'hinf_br75' })]
  assert.equal(pickStep(row('swap'), events, F).at, 7000)
})

test('grenade and scope: the thrower and the scoper are the follow', () => {
  const events = [ev('grenade', 4000, { actor: foe, type: 'frag' }), ev('grenade', 9000, { actor: me, type: 'plasma' }), ev('zoom', 12000, { actor: me, type: 'hinf_skewer' })]
  assert.equal(pickStep(row('grenade'), events, F).at, 9000)
  const s = pickStep(row('scope'), events, F)
  assert.deepEqual([s.at, s.fromMs, s.toMs], [12000, 10000, 14000])
  assert.deepEqual(pickStep(row('setup'), events, F), { act: true }, 'setup has no span')
})

test('no event gives NO CASE naming the kind; act rows need no time', () => {
  assert.match(pickStep(row('grenade'), [], F).noCase, /grenade/)
  assert.deepEqual(pickStep(row('speed'), [], F), { act: true })
})

test('round-end: the first round end (any player), else the match end, 2 s before, playing past it', () => {
  const ends = [ev('round', 400000, { type: 'match' }), ev('round', 250000, { type: 'end' }), ev('round', 120000, { type: 'end' })]
  const p = pickStep(row('round-end'), ends, F)
  assert.deepEqual([p.at, p.fromMs, p.toMs], [120000, 118000, 122000])
  assert.ok(p.toMs > p.at)
  const m = pickStep(row('round-end'), [ends[0]], F)
  assert.deepEqual([m.at, m.fromMs, m.toMs], [400000, 398000, 402000])
  assert.equal(pickStep(row('round-end'), [], F).noCase, 'the film has no round end')
})

test('the other team\'s player', () => {
  assert.equal(otherTeamPlayer([me, { xuid: '101', team: 0 }, foe], me).xuid, O)
  assert.equal(otherTeamPlayer([me], me), null)
})

test('freeze classes: each failing cause, UNCLASSED, a short freeze ignored', () => {
  assert.deepEqual(classifyFreeze({ ms: 120, causes: ['2 late links 300 ms'] }), { ignored: true })
  const cls = (rec) => classifyFreeze(rec).fails.map((f) => f.cls)
  assert.deepEqual(cls({ ms: 400, causes: ['2 late links 300 ms'], client: { lateLinks: [{ material: 'M', target: 'T' }] } }), ['late link'])
  assert.deepEqual(cls({ ms: 400, causes: ['late pool fx/sparks'] }), ['late pool'])
  assert.deepEqual(cls({ ms: 400, causes: ['3 objects made late'] }), ['object made late'])
  assert.deepEqual(cls({ ms: 400, causes: ['page paint: 3 new elements (div) · unwarmed: div.side-menu'] }), ['unwarmed:'])
  assert.deepEqual(cls({ ms: 400, causes: ['first canvas paint: hud-reticle @ draw (index.js:1) 128x64'] }), ['first canvas paint'])
  assert.deepEqual(cls({ ms: 400, causes: ['image decoded: frag.png'] }), ['image decoded'])
  assert.deepEqual(cls({ ms: 400, causes: ['audio decoded: 2 buffers, 3.3 s'] }), ['audio decoded'])
  assert.deepEqual(cls({ ms: 3129, causes: ['script r (index.js) 3124 ms', 'GPU readback: cull pyramid getBufferSubData 3100 ms'] }), ['GPU readback'])
  assert.deepEqual(cls({ ms: 400, causes: ['1 first draw (M into T, new program)'], client: { firstDraws: [{ ms: 140, material: 'M', target: 'T' }] } }), ['first draw >= 100 ms'])
  // A first draw under 100 ms, a page paint every warm-up painted, a GPU stall: none is a class.
  const u = classifyFreeze({ ms: 620, causes: ['1 first draw (M into T, new program)', 'main thread free (GPU or compositor)'], client: { firstDraws: [{ ms: 3 }] } })
  assert.equal(u.fails[0].cls, 'UNCLASSED')
  assert.match(u.fails[0].owner, /main thread free/)
  assert.equal(classifyFreeze({ ms: 300 }).fails[0].owner, 'no cause recorded')
})

test('every seeking row leads its event by 2 s', () => {
  for (const s of STEPS.filter((x) => x.find)) assert.equal(s.lead, 2000, s.name)
})

test('play order: setup first, the timed rows by span start, then the act rows in table order', () => {
  const picks = {
    setup: { act: true }, scope: { fromMs: 30000 },
    kill: { fromMs: 90000 }, medal: { skip: 'kill had one' }, objective: { fromMs: 40000 }, hit: { fromMs: 6000 },
    death: { fromMs: 58000 }, swap: { noCase: 'none' }, grenade: { fromMs: 7000 }, 'round-end': { noCase: 'no kind' },
  }
  assert.deepEqual(playOrder(STEPS, picks).map((s) => s.name), [
    'setup', 'hit', 'grenade', 'scope', 'objective', 'death', 'kill', 'medal', 'swap', 'round-end',
    'scoreboard', 'drawer', 'views', 'follow-switch', 'speed', 'resize',
  ])
})

test('a first zoom after every other event: scope sorts last among the timed rows, setup still first', () => {
  const events = [
    ev('kill', 20000, { actor: me, target: foe }), ev('damage', 8000, { actor: foe, target: me }),
    ev('kill', 40000, { actor: foe, target: me }), ev('spawn', 46000, { actor: me }),
    ev('pickup', 12000, { actor: me, type: 'hinf_br75' }), ev('grenade', 15000, { actor: me, type: 'frag' }),
    ev('objective', 30000, { actor: foe, type: 'flag_grabs' }), ev('round', 60000, { type: 'end' }),
    ev('zoom', 87400, { actor: me, type: 'hinf_skewer' }),
  ]
  const picks = {}
  for (const s of STEPS) picks[s.name] = pickStep(s, events, F, picks)
  assert.deepEqual([picks.scope.fromMs, picks.scope.toMs], [85400, 89400])
  assert.equal(seekWindowProblem(picks.scope), null)
  const order = playOrder(STEPS, picks).map((s) => s.name)
  assert.equal(order[0], 'setup')
  const timed = order.filter((n) => picks[n].fromMs != null)
  assert.equal(timed.at(-1), 'scope')
  // The timed rows in film order: none seeks back over film an earlier row played.
  for (let i = 1; i < timed.length; i++) assert.ok(picks[timed[i - 1]].fromMs <= picks[timed[i]].fromMs, timed.join(', '))
})

test('scope keeps the seek-window refusal: a zoom in the film\'s first second is refused', () => {
  const p = pickStep(row('scope'), [ev('zoom', 900, { actor: me, type: 'hinf_skewer' })], F)
  assert.equal(p.fromMs, 0)
  assert.equal(seekWindowProblem(p).cls, SEEK_WINDOW_CLASS)
})

test('SEEK: an unclassed freeze just after a seek is listed, a classed one still fails, outside the window it is UNCLASSED', () => {
  const seeks = [{ at: Date.parse('2026-12-21T10:00:00.000Z'), done: Date.parse('2026-12-21T10:00:00.400Z'), toS: 58 }]
  const inside = { ms: 500, started: '2026-12-21T10:00:01.500Z', causes: ['seek', 'main thread free (GPU or compositor)'] }
  const s = classifyFreeze(inside, seeks)
  assert.equal(s.seek.cls, 'SEEK')
  assert.equal(s.seek.owner, 'seek to 58.0 s')
  assert.equal(classifyFreeze({ ...inside, causes: ['seek', 'GPU readback: cull pyramid getBufferSubData 400 ms'] }, seeks).seek.cls, 'SEEK')
  const classed = classifyFreeze({ ...inside, causes: ['seek', 'first canvas paint: hud-reticle @ draw (index.js:1) 128x64'] }, seeks)
  assert.equal(classed.seek, undefined)
  assert.deepEqual(classed.fails.map((f) => f.cls), ['first canvas paint'])
  const outside = classifyFreeze({ ...inside, started: '2026-12-21T10:00:02.000Z' }, seeks)
  assert.equal(outside.fails[0].cls, 'UNCLASSED')
  assert.match(summary([{ name: 'kill' }], { cold: {}, seekStalls: 2 }).lines.at(-1), /2 seek stall\(s\), not gated/)
})

test('a row whose event falls inside its own seek window is refused as a script error', () => {
  const early = pickStep(row('hit'), [ev('damage', 1200, { actor: foe, target: me })], F)
  assert.equal(early.fromMs, 0)
  assert.equal(seekWindowProblem(early).cls, SEEK_WINDOW_CLASS)
  assert.match(summary([{ name: 'hit', fails: [seekWindowProblem(early)] }], { cold: {} }).lines[0], /FAIL \(script: event inside the seek window\)/)
  assert.equal(seekWindowProblem(pickStep(row('hit'), [ev('damage', 8000, { actor: foe, target: me })], F)), null)
  assert.equal(seekWindowProblem({ act: true }), null)
})

test('restore: from the start state and a changed end, an act per changed part, nothing for the rest', () => {
  const start = { sound: false, followed: 'x1', camera: '3rd', view: '3d', speed: 1, emulated: false, stored: { 'replay-3d-fov': '104' } }
  assert.deepEqual(restoreActs(start, { ...start }), [], 'nothing changed')
  const end = { ...start, sound: true, followed: 'x2', camera: '1st', speed: 2, emulated: true, stored: { 'replay-3d-fov': '104', 'replay-sound-on': 'true' } }
  const acts = restoreActs(start, end)
  assert.deepEqual(acts.map((a) => a.what), ['sound', 'follow', 'speed', 'viewport'])
  assert.equal(acts[0].click, 'sound')
  assert.deepEqual(acts[1].args, ['pov', 'x1', '3rd'])
  assert.deepEqual(acts[2].args, ['speed', '1'])
  assert.equal(acts[3].emulation, 'clear')
  // Only the speed changed: only the speed goes back.
  assert.deepEqual(restoreActs(start, { ...start, speed: 0.5 }).map((a) => a.args), [['speed', '1']])
  // Started in 2D: the 3D part, then 2D again; the free camera by pov free.
  const flat = { ...start, view: '2d' }
  assert.deepEqual(restoreActs(flat, { ...flat, camera: '1st', view: '3d' }).map((a) => a.args), [['pov', 'x1', '3rd'], ['view', '2d']])
  assert.deepEqual(restoreActs({ ...start, camera: 'free', followed: null }, end).find((a) => a.what === 'view').args, ['pov', 'free'])
  // A part not read (no Sound control, no pov read) is never acted on.
  assert.deepEqual(restoreActs({ ...start, sound: null }, { ...start, sound: true }), [])
  // The confirm: the stored settings by the `defaults` read, named when still off.
  const v = restoreVerdict(start, { ...start, stored: end.stored })
  assert.equal(v.ok, false)
  assert.match(v.line, /stored replay-sound-on \(unset\) -> true/)
  assert.match(restoreVerdict(start, { ...start }).line, /^RESTORED/)
  assert.deepEqual(storedDiff({ a: '1' }, { a: '1' }), [])
})

test('start note: a start off its defaults is named, on the summary line too; a default start has none', () => {
  const n = startNote({ 'replay-3d-fov': '104', 'replay-sound-on': 'true' })
  assert.equal(n, 'NOTE the app started off defaults: replay-sound-on=true')
  assert.equal(startNote({ 'replay-3d-resolution': '1080p', 'replay-3d-fov': '104' }), null)
  assert.equal(startNote({}), null)
  assert.match(summary([{ name: 'kill' }], { cold: {}, note: n }).lines.at(-1), /; NOTE the app started off defaults: replay-sound-on=true$/)
  assert.doesNotMatch(summary([{ name: 'kill' }], { cold: {} }).lines.at(-1), /NOTE/)
})

test('a freeze belongs to the last step marked before it', () => {
  const marks = [{ name: 'kill', at: 1000 }, { name: 'hit', at: 5000 }]
  assert.equal(stepAt(marks, 500), null)
  assert.equal(stepAt(marks, 4999), 'kill')
  assert.equal(stepAt(marks, 5000), 'hit')
})

test('cold verdict: first open proves it; warm is NO PROOF unless --warm-ok; no report is NO PROOF', () => {
  assert.equal(coldVerdict('Live Fire · first open on this build · first load of the session').proof, true)
  assert.equal(coldVerdict('Live Fire · map in the session\'s cache').proof, false)
  const w = coldVerdict('Live Fire', { warmOk: true })
  assert.equal(w.proof, true)
  assert.equal(w.warm, true)
  assert.equal(coldVerdict(null, { warmOk: true }).proof, false)
})

test('summary: one line per step, NO CASE counted, exit 7 on a FAIL or an end failure', () => {
  const ok = summary([{ name: 'kill' }, { name: 'hit', noCase: 'no damage' }, { name: 'medal', skip: 'kill had one' }], { cold: { warm: false } })
  assert.equal(ok.code, EXIT_PASS)
  assert.match(ok.lines.at(-1), /1 PASS, 0 FAIL, 1 NO CASE, 1 SKIP of 3 steps/)
  assert.match(ok.lines[1], /hit\s+NO CASE \(no damage\)/)
  const bad = summary([{ name: 'kill', fails: [{ cls: 'late link' }, { cls: 'late link' }, { cls: 'UNCLASSED' }] }], { cold: { warm: true } })
  assert.equal(bad.code, EXIT_FAIL)
  assert.match(bad.lines[0], /FAIL \(late link, UNCLASSED\)/)
  assert.match(bad.lines.at(-1), /WARM/)
  assert.equal(summary([{ name: 'kill' }], { endFails: ['1 late pool'], cold: {} }).code, EXIT_FAIL)
})
