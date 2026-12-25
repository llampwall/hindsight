// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// drill.test.mjs — the drill runner's table and exit logic with fake entries, and its page
// snapshot and restore with fake functions (node --test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { runDrill, drillCode, drillTable, selectEntries, snapshotDiff, SNAPSHOT_JS, restoreJs } from './drill.mjs'

const ok = (detail = 'fine') => async () => ({ ok: true, detail })
const bad = (detail = 'broke') => async () => ({ ok: false, detail })
const entry = (name, { needs = 'none', run = ok(), verdict = 'proves it', drill = true, letter = 'find' } = {}) => ({
  name, letter, args: '', does: 'x', verdict, drill: drill ? { needs, run } : null,
})
const noApp = async (need) => (need === 'none' ? null : 'needs app')
const withApp = async () => null
let t = 0
const clock = () => (t += 5)

test('PASS, FAIL, NO CASE, NO PROOF and SKIP rows, in registry order', async () => {
  const { rows, code } = await runDrill({
    entries: [
      entry('a'),
      entry('b', { run: bad('nope') }),
      entry('c', { drill: false, verdict: null }),
      entry('d', { verdict: null }),
      entry('e', { needs: 'app' }),
      entry('f', { run: async () => { throw new Error('boom') } }),
    ],
    needOf: noApp,
    clock,
  })
  assert.deepEqual(rows.map((r) => [r.move, r.result]), [['a', 'PASS'], ['b', 'FAIL'], ['c', 'NO CASE'], ['d', 'NO PROOF'], ['e', 'SKIP'], ['f', 'FAIL'], ['restore', 'SKIP']])
  assert.equal(rows[1].detail, 'nope')
  assert.equal(rows[2].detail, 'no drill case; no proof yet')
  assert.equal(rows[4].detail, 'needs app')
  assert.match(rows[5].detail, /threw: boom/)
  assert.equal(code, 7)
})

test('exit 0 only without FAIL, and without NO CASE / NO PROOF unless allowMissing', () => {
  const r = (result) => ({ move: 'm', result, ms: 1, detail: '' })
  assert.equal(drillCode([r('PASS'), r('SKIP')]), 0)
  assert.equal(drillCode([r('PASS'), r('NO CASE')]), 7)
  assert.equal(drillCode([r('NO PROOF')]), 7)
  assert.equal(drillCode([r('NO CASE'), r('NO PROOF'), r('SKIP')], true), 0)
  assert.equal(drillCode([r('FAIL'), r('NO CASE')], true), 7)
})

test('--quick skips a slow case; a case that finds nothing to exercise is SKIP, not PASS', async () => {
  let ran = false
  const slow = { ...entry('s'), drill: { needs: 'none', slow: true, run: async () => { ran = true; return { ok: true } } } }
  const empty = entry('e', { run: async () => ({ skip: true, detail: 'nothing to re-decode' }) })
  const q = await runDrill({ entries: [slow, empty], needOf: async () => null, quick: true })
  assert.equal(ran, false)
  assert.deepEqual(q.rows.slice(0, 2).map((r) => [r.move, r.result, r.detail]), [['s', 'SKIP', 'slow case (--quick)'], ['e', 'SKIP', 'nothing to re-decode']])
  assert.equal(q.code, 0)
  const full = await runDrill({ entries: [slow], needOf: async () => null })
  assert.equal(ran, true)
  assert.equal(full.rows[0].result, 'PASS')
})

test('--allow-missing: NO CASE and SKIP with no app exit 0', async () => {
  const { code } = await runDrill({ entries: [entry('a', { drill: false, verdict: null }), entry('b', { needs: 'app' }), entry('c', { needs: 'match' })], needOf: noApp, allowMissing: true })
  assert.equal(code, 0)
})

test('the table: a header, one row per case with ms, and a count line', () => {
  const lines = drillTable([{ move: 'state', result: 'PASS', ms: 12, detail: 'route match' }, { move: 'look', result: 'NO CASE', ms: null, detail: 'no drill case' }])
  assert.match(lines[0], /^move\s+result\s+ms\s+detail$/)
  assert.match(lines[1], /^state\s+PASS\s+12\s+route match$/)
  assert.match(lines[2], /^look\s+NO CASE\s+-\s+no drill case$/)
  assert.equal(lines[3], '1 PASS, 0 FAIL, 1 NO CASE, 0 NO PROOF, 0 SKIP')
})

test('selectEntries: --only names and --letter', () => {
  const es = [entry('a', { letter: 'find' }), entry('b', { letter: 'look' }), entry('c', { letter: 'look' })]
  assert.deepEqual(selectEntries(es, { only: 'a,c' }).map((e) => e.name), ['a', 'c'])
  assert.deepEqual(selectEntries(es, { letter: 'look' }).map((e) => e.name), ['b', 'c'])
})

test('snapshot before the first app case, restore after the last even on failure, restore row PASS', async () => {
  const calls = []
  let page = { route: 'match', viewpoint: 'free', aids: { shotLines: null }, seconds: 10 }
  const snapshot = async () => { calls.push('snapshot'); return JSON.parse(JSON.stringify(page)) }
  const restore = async (snap) => { calls.push('restore'); page = JSON.parse(JSON.stringify(snap)) }
  const { rows } = await runDrill({
    entries: [
      entry('n'),
      entry('x', { needs: 'app', run: async () => { calls.push('x'); page.viewpoint = 'someone'; page.aids.shotLines = 'true'; return { ok: false, detail: 'failed' } } }),
      entry('y', { needs: 'app', run: async () => { calls.push('y'); return { ok: true } } }),
    ],
    needOf: withApp,
    snapshot,
    restore,
    same: snapshotDiff,
  })
  assert.deepEqual(calls, ['snapshot', 'x', 'y', 'restore', 'snapshot'])
  assert.deepEqual(rows.at(-1).move, 'restore')
  assert.equal(rows.at(-1).result, 'PASS')
  assert.equal(page.viewpoint, 'free')
})

test('a match page whose followed player the snapshot cannot read: the restore row is NO PROOF, never PASS', async () => {
  const page = { route: 'match', followed: null, seconds: 10 }
  const { rows, code } = await runDrill({
    entries: [entry('x', { needs: 'app', run: async () => ({ ok: true }) })],
    needOf: withApp,
    snapshot: async () => ({ ...page }),
    restore: async () => {},
    same: snapshotDiff,
  })
  assert.equal(rows.at(-1).result, 'NO PROOF')
  assert.match(rows.at(-1).detail, /cannot read the followed player/)
  assert.equal(code, 7)
})

test('a restore that leaves the page changed is a FAIL row naming what differs', async () => {
  let page = { viewpoint: 'free', seconds: 10 }
  const { rows, code } = await runDrill({
    entries: [entry('x', { needs: 'app', run: async () => { page.viewpoint = 'someone'; return { ok: true } } })],
    needOf: withApp,
    snapshot: async () => ({ ...page }),
    restore: async () => {},
    same: snapshotDiff,
  })
  assert.equal(rows.at(-1).result, 'FAIL')
  assert.match(rows.at(-1).detail, /viewpoint "free" -> "someone"/)
  assert.equal(code, 7)
})

test('a case that throws still gets the page restored', async () => {
  let restored = false
  const { rows } = await runDrill({
    entries: [entry('x', { needs: 'app', run: async () => { throw new Error('boom') } })],
    needOf: withApp,
    snapshot: async () => ({ a: 1 }),
    restore: async () => { restored = true },
    same: snapshotDiff,
  })
  assert.equal(restored, true)
  assert.equal(rows.at(-1).result, 'PASS')
})

test('snapshotDiff: film seconds within 0.05 s are the same', () => {
  assert.equal(snapshotDiff({ seconds: 10, a: 1 }, { seconds: 10.04, a: 1 }), null)
  assert.match(snapshotDiff({ seconds: 10 }, { seconds: 11 }), /seconds 10 -> 11/)
})

test('the snapshot reads the viewpoint from __it3dPov and restore puts it back with __it3dPlayer.follow, never a select', async () => {
  let pov = { followed: 'x1', camera: '3rd', view: '3d' }
  const follows = []
  const window = {
    __it3dState: { route: 'match', matchId: 'm1' },
    __it3dPov: () => pov,
    __it3dPlayer: { now: () => ({ seconds: 5, playing: false, speed: 1 }), follow: (x) => { follows.push(x); pov = { ...pov, followed: x, camera: x ? '3rd' : 'free' } }, seek() {}, speed() {}, play() {} },
  }
  const document = { querySelectorAll: (sel) => { assert.doesNotMatch(sel, /select/); return [] } }
  const globalRaf = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 0)
  try {
    const read = () => JSON.parse(new Function('window', 'document', `return ${SNAPSHOT_JS}`)(window, document))
    const before = read()
    assert.equal(before.followed, 'x1')
    assert.equal(before.camera, '3rd')
    assert.equal(before.view, '3d')
    window.__it3dPlayer.follow(null)
    assert.equal(read().followed, 'free')
    await new Function('window', 'document', `return ${restoreJs(before)}`)(window, document)
    assert.deepEqual(follows, [null, 'x1'])
    assert.equal(snapshotDiff(before, read()), null)
  } finally {
    globalThis.requestAnimationFrame = globalRaf
  }
})
// A fake match page with the viewer's camera rule (cameraChoiceLogic: free follows no one, the
// reference player stays; 1st/3rd follow him), the camera buttons, and a map intro that, like
// useMapIntro, shows the free camera and puts its own mode back when a tool seek or follow ends it.
function fakePage({ mode, player, intro = false }) {
  const s = { mode, lastFollow: mode === 'tp' ? 'tp' : 'fp', player }
  const isFollow = (m) => m === 'fp' || m === 'tp'
  const setMode = (m) => { s.mode = m; if (isFollow(m)) s.lastFollow = m }
  let run = intro ? { mode: s.mode } : null
  if (run) s.mode = 'free'
  const skip = () => { if (run) { setMode(run.mode); run = null } }
  const CAM = { fp: '1st', tp: '3rd', free: 'free', orbit: 'orbit' }
  const BTN = { '1st': 'fp', '3rd': 'tp', Free: 'free', Orbit: 'orbit' }
  const buttons = () => Object.entries(BTN).map(([text, m]) => ({ textContent: text, getAttribute: () => String(s.mode === m), click: () => { skip(); setMode(m) } }))
  let seconds = 5
  const window = {
    __it3dState: { route: 'match', matchId: 'm1' },
    __it3dPov: () => ({ followed: isFollow(s.mode) ? s.player : null, camera: CAM[s.mode], view: '3d' }),
    __it3dIntro: { playing: () => run !== null, skip },
    __it3dPlayer: {
      now: () => ({ seconds, playing: false, speed: 1 }),
      follow: (x) => { skip(); if (x === null) s.mode = 'free'; else { s.player = x; if (!isFollow(s.mode)) s.mode = s.lastFollow } },
      seek: (x) => { skip(); seconds = x },
      speed() {}, play() {},
    },
  }
  const document = { querySelectorAll: (sel) => buttons().filter((b) => !sel.includes('aria-pressed') || b.getAttribute() === 'true') }
  const read = () => JSON.parse(new Function('window', 'document', `return ${SNAPSHOT_JS}`)(window, document))
  const restore = (snap) => new Function('window', 'document', `return ${restoreJs(snap)}`)(window, document)
  return { window, document, read, restore, key: (m) => { skip(); setMode(m) } }
}

async function withRaf(f) {
  const globalRaf = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)
  try { await f() } finally { globalThis.requestAnimationFrame = globalRaf }
}

test('a page on the free camera following nobody is back on it after a drill moved it to a player in 1st person', () => withRaf(async () => {
  const page = fakePage({ mode: 'free', player: 'x1' })
  const before = page.read()
  assert.equal(before.followed, 'free')
  assert.equal(before.camera, 'free')
  page.window.__it3dPlayer.follow('x2')
  page.key('fp')
  assert.equal(page.read().followed, 'x2')
  await page.restore(before)
  assert.equal(snapshotDiff(before, page.read()), null)
}))

test('a page found in a playing map intro (free, nobody followed) is not put in 1st person by the restore\'s seek', () => withRaf(async () => {
  const page = fakePage({ mode: 'fp', player: 'x1', intro: true })
  const before = page.read()
  assert.equal(before.followed, 'free')
  assert.equal(before.camera, 'free')
  // The drill's cases touch nothing that ends the intro; the restore's own seek used to.
  await page.restore(before)
  assert.equal(snapshotDiff(before, page.read()), null)
  assert.equal(page.window.__it3dIntro.playing(), false)
}))

test('a page following a player in 3rd or 1st person comes back as it was', () => withRaf(async () => {
  for (const mode of ['tp', 'fp']) {
    const page = fakePage({ mode, player: 'x1' })
    const before = page.read()
    assert.equal(before.followed, 'x1')
    page.window.__it3dPlayer.follow(null)
    page.window.__it3dPlayer.follow('x2')
    page.key(mode === 'tp' ? 'fp' : 'tp')
    await page.restore(before)
    assert.equal(snapshotDiff(before, page.read()), null, mode)
  }
}))

test('the restore row is PASS only when the follow was read and put back: the free camera reads, and only a build without __it3dPov is NO PROOF', async () => {
  const run = (page) => runDrill({
    entries: [entry('x', { needs: 'app', run: async () => ({ ok: true }) })],
    needOf: withApp,
    snapshot: async () => ({ ...page }),
    restore: async () => {},
    same: snapshotDiff,
  })
  assert.equal((await run({ route: 'match', followed: 'free', seconds: 10 })).rows.at(-1).result, 'PASS', 'the free camera is a read follow')
  assert.equal((await run({ route: 'match', followed: 'x1', seconds: 10 })).rows.at(-1).result, 'PASS')
  assert.equal((await run({ route: 'match', followed: null, seconds: 10 })).rows.at(-1).result, 'NO PROOF')
  assert.equal((await run({ route: 'list', followed: null })).rows.at(-1).result, 'PASS', 'no match page: no follow to prove')
  // The real snapshot: null only when the page has no __it3dPov.
  const document = { querySelectorAll: () => [] }
  const snap = (window) => JSON.parse(new Function('window', 'document', `return ${SNAPSHOT_JS}`)(window, document))
  assert.equal(snap({ __it3dState: { route: 'match' } }).followed, null)
  assert.equal(snap({ __it3dState: { route: 'match' }, __it3dPov: () => ({ followed: null, camera: 'free', view: '3d' }) }).followed, 'free')
})

test('snapshotDiff: a film found playing may run on a little before the check; a paused one may not', () => {
  assert.equal(snapshotDiff({ seconds: 96.71, playing: true, speed: 1 }, { seconds: 97.02, playing: true, speed: 1 }), null)
  assert.match(snapshotDiff({ seconds: 96.71, playing: true, speed: 1 }, { seconds: 99.5, playing: true, speed: 1 }), /seconds/)
  assert.match(snapshotDiff({ seconds: 96.71, playing: false }, { seconds: 97.02, playing: false }), /seconds/)
  assert.match(snapshotDiff({ seconds: 96.71, playing: true }, { seconds: 96.71, playing: false }), /playing/)
})