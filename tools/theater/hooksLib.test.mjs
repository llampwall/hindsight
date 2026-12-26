// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// hooksLib.test.mjs — the registry's page-hook check (node --test): the one evaluate run on a fake
// page (a vm context standing in for the app's window), the named exit-6 line, the drill's
// `SKIP needs <hook>`, and the scan that every entry declares the hooks its run body reads.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { hooksCheckJs, hookRoot, missingHookLine, neededHooks, ON_THREAD_JS, onThreadLine, sceneJs } from './hooksLib.mjs'
import { runDrill } from './drill.mjs'
import { MOVES } from './registry.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const theater = fs.readFileSync(path.join(here, '..', 'theater.mjs'), 'utf8')

/** The check evaluated on a fake page whose window holds <win>. */
function onPage(win, names) {
  const ctx = vm.createContext({ ...win })
  ctx.window = ctx
  return JSON.parse(JSON.stringify(vm.runInContext(hooksCheckJs(names), ctx)))
}

test('a match page without __it3dPov: the check names it and the line is the named exit-6 reason', () => {
  const answer = onPage({ __it3dState: { route: 'match', matchId: 'm1' }, __it3dPlayer: { follow() {} } }, ['__it3dPov', '__it3dPlayer.follow'])
  assert.deepEqual(answer.miss, ['__it3dPov'])
  assert.equal(missingHookLine('pov', answer), 'this build has no __it3dPov (needed by pov; the build is older than __it3dPov); package a current build')
})

test('a missing method of a hook is named as the method', () => {
  const answer = onPage({ __it3dState: { route: 'match' }, __it3dPov: () => null, __it3dPlayer: {} }, ['__it3dPov', '__it3dPlayer.follow'])
  assert.deepEqual(answer.miss, ['__it3dPlayer.follow'])
  assert.match(missingHookLine('follow', answer), /^this build has no __it3dPlayer\.follow \(needed by follow;/)
})

test('every hook present: no line', () => {
  const answer = onPage({ __it3dState: { route: 'match' }, __it3dPov: () => null, __it3dPlayer: { follow() {} } }, ['__it3dPov', '__it3dPlayer.follow'])
  assert.deepEqual(answer.miss, [])
  assert.equal(missingHookLine('pov', answer), null)
})

test('no match open: a match hook is not blamed on the build, a page-wide one is', () => {
  const list = onPage({ __it3dState: { route: 'list' } }, ['__it3dPov'])
  assert.match(missingHookLine('view', list), /^no match open \(route list\): view needs __it3dPov/)
  const old = onPage({}, ['__it3dPov'])
  assert.match(missingHookLine('view', old), /^this build has no __it3dPov/)
  const prefs = onPage({ __it3dState: { route: 'home' } }, ['__it3dPrefs.get'])
  assert.match(missingHookLine('defaults', prefs), /^this build has no __it3dPrefs\.get/)
})

test('the drill reports a missing hook as SKIP needs <hook>, not FAIL, and reads the hooks once', async () => {
  let reads = 0
  let ran = false
  const entries = [
    { name: 'pov', letter: 'pov', verdict: 'v', needsHooks: ['__it3dPov', '__it3dPlayer.follow'], drill: { needs: 'app', run: async () => { ran = true; return { ok: false, detail: 'no alive player to follow (eval exit 0: null)' } } } },
    { name: 'seek', letter: 'pov', verdict: 'v', needsHooks: ['__it3dPlayer.seek'], drill: { needs: 'app', run: async () => ({ ok: true, detail: 'sought' }) } },
  ]
  const { rows } = await runDrill({
    entries,
    needOf: async () => null,
    hooksOf: async (names) => { reads++; return { ...onPage({ __it3dState: { route: 'match' }, __it3dPlayer: { follow() {}, seek() {} } }, names) } },
  })
  assert.equal(reads, 1)
  assert.equal(ran, false)
  assert.equal(rows[0].result, 'SKIP')
  assert.match(rows[0].detail, /^needs __it3dPov: this build has no __it3dPov \(needed by pov;/)
  assert.equal(rows[1].result, 'PASS')
})

// ---- the scan: every entry declares the hooks its run body reads ----

/** The source of a legacy verb's body in theater.mjs: its `case '<x>':` up to the next case, or its `if (cmd === '<x>')` block. */
function legacyBody(name) {
  const lines = theater.split(/\r?\n/)
  const at = lines.findIndex((l) => new RegExp(`^\\s*case '${name.replace(/[-]/g, '\\-')}':`).test(l) || l.startsWith(`if (cmd === '${name}')`))
  if (at < 0) return ''
  const out = []
  // An `if (cmd === '<x>') {` block ends at its own closing brace in column 0, not at the next verb.
  const block = lines[at].startsWith('if (cmd === ')
  for (let i = at + 1; i < lines.length; i++) {
    if (block && lines[i] === '}') break
    if (/^\s*case '[^']+':/.test(lines[i]) || /^if \(cmd === /.test(lines[i]) || /^switch \(cmd\)/.test(lines[i]) || /^\s*default:/.test(lines[i])) break
    out.push(lines[i])
  }
  return out.join('\n')
}

/** The window.__it3d<X> roots a body reads. */
const hooksIn = (src) => new Set([...String(src).matchAll(/window\.(__it3d\w+)/g)].map((m) => m[1]))

// Hooks an entry's body names but does not need before it runs, each one named: tool-made
// globals (the tool writes them into the page), optional reads the move degrades without, and
// moves that navigate the page or wait for the hook to appear.
const NOT_NEEDED = {
  state: { why: 'reads every hook optionally; a field is n/a without it', hooks: [] },
  who: { why: 'reads each app\'s state optionally (peekPage)', hooks: ['__it3dState'] },
  alive: { why: 'reads the match id and film time optionally, falling back to --match', hooks: ['__it3dState', '__it3dPlayer'] },
  lab: { why: 'navigates to the lab route, then waits for __it3dLab', hooks: ['__it3dLab'] },
  readycheck: { why: 'reopens the match itself; the LATE and ready reads come after the load', hooks: ['__it3dLateLinks', '__it3dState', '__it3dFirstDraws', '__it3dGenGpu', '__it3dPlayer', '__it3dReadyFrames', '__it3dGenGpuPools'] },
  intro: { why: 'waits for __it3dIntro after the replay starts', hooks: ['__it3dIntro'] },
  trace: { why: '__it3dAdded, __it3dAddedObs and __it3dMark0 are made by the tool; __it3dProfileFrames is the tool\'s own counter', hooks: ['__it3dAdded', '__it3dAddedObs', '__it3dMark0', '__it3dProfileFrames'] },
  profile: { why: '__it3dProfileFrames is the tool\'s own counter', hooks: ['__it3dProfileFrames'] },
  heap: { why: 'reads the view optionally to name what a retainer holds; __it3dInspected is the tool\'s own slot', hooks: ['__it3dView', '__it3dInspected'] },
  compare: { why: 'reads the film time optionally', hooks: ['__it3dPlayer'] },
  'reload-with': { why: '__it3dProbeAtlas is set before the reload, by the tool', hooks: ['__it3dProbeAtlas'] },
  links: { why: 'prints "none recorded" on a build without the log', hooks: ['__it3dLateLinks'] },
  effects: { why: '__it3dPerfOn is the tool\'s switch; the cost table is read after a frame', hooks: ['__it3dPerfOn', '__it3dEffectCosts', '__it3dEffectCostsReset'] },
  draws: { why: '__it3dDrawCensus and __it3dDrawCensusWhy are the tool\'s request; the result is read after a frame; __it3dDraw is there only when the match draws on its own thread', hooks: ['__it3dDraw', '__it3dDrawCensus', '__it3dDrawCensusWhy', '__it3dDrawCensusResult', '__it3dWake'] },
  warmpass: { why: 'wakes the view when it has a waker; reads __it3dState optionally', hooks: ['__it3dWake', '__it3dState'] },
  defaults: { why: 'the layers row and the match id are read optionally', hooks: ['__it3dLayers', '__it3dState'] },
  shot: { why: 'asks the player for the view\'s proof, and any page without one (no match open) is still shot', hooks: ['__it3dPlayer'] },
}

/** The hooks an entry's body reads that it neither declares in needsHooks nor names in NOT_NEEDED. */
function undeclared(e) {
  const src = e.legacy && !e.run ? legacyBody(e.name) : e.run ? e.run.toString() : ''
  const declared = new Set((e.needsHooks ?? []).map(hookRoot))
  const allowed = new Set(NOT_NEEDED[e.name]?.hooks ?? [])
  return [...hooksIn(src)].filter((h) => !declared.has(h) && !allowed.has(h))
}

test('a match on its draw thread stops only the moves that read the scene on the page, and says how to put it back', () => {
  assert.match(onThreadLine('links', true), /draws on its own thread.*it3d\.drawThread', '0'.*removeItem/)
  assert.equal(onThreadLine('links', false), null)
  // The draw census and the effect costs ask the draw thread themselves.
  assert.equal(onThreadLine('draws', true), null)
  assert.equal(onThreadLine('effects', true), null)
  // The settings and layers are the page's stores: the draw thread follows them.
  assert.equal(onThreadLine('layers', true), null)
  assert.equal(onThreadLine('defaults', true), null)
  assert.equal(onThreadLine('seek', true), null)
})

test('links --brief (the note clip ends with) passes on the draw thread; every direct scene move still fails', () => {
  assert.equal(onThreadLine('links', true, true), null)
  for (const m of ['links', 'readycheck', 'pick', 'nodes']) assert.match(onThreadLine(m, true, false), /draws on its own thread/, m)
  // --brief is links' own flag: it lets no other move through.
  for (const m of ['readycheck', 'pick', 'nodes']) assert.match(onThreadLine(m, true, true), /draws on its own thread/, m)
})

// ---- the effect costs, read where the scene is ----

/** A fake window with the effect costs in it, as effectCost3d.ts installs them wherever the scene's code runs. */
function costWindow(effect) {
  const ctx = vm.createContext({ resets: 0 })
  ctx.window = ctx
  ctx.__it3dEffectCosts = (n) => [{ layer: 'Grenades', effect, label: `top ${n}`, ms: 0.5, smoothMs: 0.4, plays: 1, particles: 12, visible: null, distance: 3, frames: 240 }]
  ctx.__it3dEffectCostsReset = () => { ctx.resets++ }
  return ctx
}

/** The effects move's own code run on a fake page: what it prints, or the code and line it fails with. */
async function runEffects(page, rest = []) {
  const out = []
  const ended = new Error('done')
  const AsyncFunction = (async () => {}).constructor
  const run = new AsyncFunction('rest', 'evaluate', 'fail', 'done', 'console', 'ON_THREAD_JS', 'sceneJs', `{${legacyBody('effects')}`)
  const fail = (code, line) => { out.push(`exit ${code}: ${line}`); throw ended }
  await assert.rejects(run(rest, async (expr) => vm.runInContext(expr, page), fail, () => { throw ended }, { log: (line) => out.push(line) }, ON_THREAD_JS, sceneJs), (e) => e === ended)
  return out.join('\n')
}

test('effects sets its switch and reads its rows on the draw thread when the match draws there, else on the page', async () => {
  const worker = costWindow('on the thread')
  const page = costWindow('on the page')
  // DrawClient.evaluate: the worker answers one expression (drawWorker.ts).
  page.__it3dDraw = { evaluate: async (expr) => vm.runInContext(`(${expr})`, worker) }

  assert.match(await runEffects(page, ['--reset']), /effect costs reset/)
  assert.deepEqual([worker.__it3dPerfOn, worker.resets], [true, 1])
  assert.deepEqual([page.__it3dPerfOn, page.resets], [undefined, 0])
  const threaded = await runEffects(page, ['7'])
  assert.match(threaded, /Grenades \/ on the thread \(top 7\)/)
  assert.doesNotMatch(threaded, /on the page|is off/)

  delete page.__it3dDraw
  const plain = await runEffects(page)
  assert.match(plain, /Grenades \/ on the page \(top 40\)/)
  assert.match(plain, /window\.__it3dPerfOn is off/)
})

test('effects names the missing table of a build whose draw thread has none', async () => {
  const worker = vm.createContext({})
  worker.window = worker
  const page = costWindow('on the page')
  page.__it3dDraw = { evaluate: async (expr) => vm.runInContext(`(${expr})`, worker) }
  assert.match(await runEffects(page), /^exit 6: this build has no window\.__it3dEffectCosts/)
})

test('the scan finds a legacy body and its hooks', () => {
  assert.ok(hooksIn(legacyBody('seek')).has('__it3dPlayer'))
  assert.ok(hooksIn(legacyBody('links')).has('__it3dLateLinks'))
})

test('every entry whose run body reads window.__it3d<X> declares it in needsHooks (or names why not)', () => {
  const bad = MOVES.map((e) => [e.name, undeclared(e)]).filter(([, h]) => h.length).map(([n, h]) => `${n}: ${h.join(', ')}`)
  assert.deepEqual(bad, [])
})

test('NOT_NEEDED names only hooks the body really reads', () => {
  const stale = Object.entries(NOT_NEEDED).flatMap(([name, x]) => { const e = MOVES.find((m) => m.name === name); if (!e) return [`${name}: no such move`]; const src = e.legacy && !e.run ? legacyBody(name) : e.run ? e.run.toString() : ''; const read = hooksIn(src); return x.hooks.filter((h) => !read.has(h)).map((h) => `${name}: ${h}`) })
  assert.deepEqual(stale, [])
})

test('every needsHooks entry is a window.__it3d name', () => {
  for (const e of MOVES) for (const h of e.needsHooks ?? []) assert.match(h, /^__it3d\w+(\.\w+)?$/, `${e.name}: ${h}`)
})

test('look ui: is checked for no hook (a page crop on any route); every other look still needs __it3dPlayer.look', () => {
  const look = MOVES.find((e) => e.name === 'look')
  assert.deepEqual(neededHooks(look, ['ui:.panel-busy']), [])
  assert.deepEqual(neededHooks(look, ['player:<gamertag>']), ['__it3dPlayer.look'])
  assert.deepEqual(neededHooks(look, ['hud:grenades']), ['__it3dPlayer.look'])
  assert.deepEqual(neededHooks({ name: 'x', needsHooks: ['__it3dPov'] }, ['ui:a']), ['__it3dPov'])
  assert.deepEqual(neededHooks({ name: 'x' }, []), [])
})
