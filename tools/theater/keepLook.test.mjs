// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { answered, BUSY, keptLine, lookRestorePlan, nothingToPutBack, quietEvaluate, storedLiveJs, withLookKept } from './keepLook.mjs'
import { keepSettingsEnv, openSettings } from './defaultsLib.mjs'

const measured = { only: true, stored: { 'replay-3d-resolution': '1080p', 'replay-3d-fov': '104' } }
const layers = (minimap) => [{ name: 'minimap', on: minimap }, { name: 'hud', on: true }]

test('compare on the measuring settings: the mode, the fov, the player\'s minimap all go back', () => {
  // What compare --view 1st left: the player's own settings at 1080p and fov 108, the player's minimap off.
  const now = { s: { only: false, stored: { 'replay-3d-resolution': '1080p', 'replay-3d-fov': '108', 'replay-3d-minimap': 'false' } }, layers: layers(false) }
  const plan = lookRestorePlan({ s: measured, layers: layers(true) }, now)
  assert.equal(plan.mode, 'measured')
  assert.deepEqual(plan.stored, { remove: ['replay-3d-minimap'], set: [['replay-3d-fov', '104']] })
  assert.deepEqual(plan.layers, ['minimap'])
  const line = keptLine('compare', plan, { reopened: 'm1' })
  assert.match(line, /^kept: compare changed the look for its capture; put back the measuring settings mode \(a page load, m1 reopened\), replay-3d-fov=104, replay-3d-minimap unset, layers minimap \(read back\)$/)
})

test('the same mode: only the stored settings and layers that differ; nothing changed says so', () => {
  const start = { s: { only: false, stored: { 'replay-3d-fov': '96' } }, layers: layers(true) }
  const plan = lookRestorePlan(start, { s: { only: false, stored: { 'replay-3d-fov': '108', 'replay-3d-resolution': '1080p' } }, layers: layers(true) })
  assert.equal(plan.mode, null)
  assert.deepEqual(plan.stored, { remove: ['replay-3d-resolution'], set: [['replay-3d-fov', '96']] })
  assert.deepEqual(plan.layers, [])
  const same = lookRestorePlan(start, structuredClone(start))
  assert.ok(nothingToPutBack(same))
  assert.match(keptLine('compare', same), /left the settings and layers as they were/)
})

test('a restore that does not read back is a FAIL line naming what still differs', () => {
  const plan = lookRestorePlan({ s: measured, layers: layers(true) }, { s: { ...measured, stored: { ...measured.stored, 'replay-3d-fov': '108' } }, layers: layers(false) })
  const line = keptLine('compare', plan, { leftStored: [{ key: 'replay-3d-fov', want: '104', got: '108' }], leftLayers: ['minimap is off, wanted on'] })
  assert.match(line, /^FAIL kept: compare changed the look and it did not all go back: replay-3d-fov is 108, was 104; minimap is off, wanted on/)
})

test('the live restore resets an absent key and sets the rest through the page\'s own setters', () => {
  const js = storedLiveJs({ remove: ['replay-3d-minimap'], set: [['replay-3d-fov', '104']] })
  assert.ok(js.includes('p.reset(k)') && js.includes('["replay-3d-minimap"]'))
  assert.ok(js.includes('p.set(k, v)') && js.includes('[["replay-3d-fov","104"]]'))
})

test('the quiet evaluate answers BUSY for a page that does not answer and throws on a page error, never exiting', async () => {
  const ev = (answer) => quietEvaluate(async () => answer)
  assert.equal(await ev({ timeout: true })('x'), BUSY)
  assert.equal(await ev({ result: { result: { value: 3 } } })('x'), 3)
  await assert.rejects(ev({ result: { exceptionDetails: { text: 'boom' } } })('x'), /page error: boom/)
  let n = 0
  assert.equal(await answered(async () => (++n < 3 ? BUSY : 'ok'), 'x'), 'ok')
  assert.equal(await answered(async () => BUSY, 'x', 2), undefined)
})

test('the reopen after the mode restore opens on the settings as they are, never the parent\'s --my-settings word', () => {
  const env = {}
  assert.equal(openSettings('player', env, { pid: 10, ppid: 1 }), 'player')
  // What the reopen inherited before: open-match (pid 11, parent 10) adopted 'player' and undid the restore.
  assert.equal(openSettings(null, { ...env }, { pid: 11, ppid: 10 }), 'player')
  assert.equal(openSettings(null, keepSettingsEnv(env, 10), { pid: 11, ppid: 10 }), 'keep')
})

/** A fake page holding { s: { only, stored }, layers, matchId, t }, answering withLookKept's expressions. */
function fakePage(state, { busyAfterRun = false, throwAfterRun = false } = {}) {
  const ran = { value: false }
  const evaluate = async (expr) => {
    if (ran.value && busyAfterRun) return BUSY
    if (ran.value && throwAfterRun) throw new Error('page error: gone')
    const restore = 'window.__it3dLayers.restore('
    if (expr.startsWith(restore)) { state.layers = JSON.parse(expr.slice(restore.length, -1)); return state.layers }
    if (expr.includes('p.reset(k)')) {
      for (const k of JSON.parse(/for \(const k of (\[.*?\])\) p\.reset/.exec(expr)[1])) delete state.s.stored[k]
      for (const [k, v] of JSON.parse(/for \(const \[k, v\] of (\[.*?\])\) p\.set/.exec(expr)[1])) state.s.stored[k] = v
      return state.s.stored
    }
    if (expr.includes('__it3dPlayer?.seek')) { state.seekedTo = Number(/seek\(([\d.]+)\)/.exec(expr)[1]); return true }
    return structuredClone({ s: state.s, layers: state.layers, snap: state.layers, matchId: state.matchId, t: state.t })
  }
  return { ran, open: async () => ({ evaluate, close: () => {} }) }
}

const comparedAway = (state) => {
  state.s = { only: false, stored: { 'replay-3d-resolution': '1080p', 'replay-3d-fov': '108', 'replay-3d-minimap': 'false' } }
  state.layers = layers(false)
}

test('withLookKept puts the mode, the stored settings and the layers back, reopens the match and seeks back', async () => {
  const state = { s: structuredClone(measured), layers: layers(true), matchId: 'm1', t: 218.5 }
  const page = fakePage(state)
  const calls = []
  const lines = []
  const code = await withLookKept({
    name: 'compare', open: page.open, log: (l) => lines.push(l),
    run: async () => { comparedAway(state); return 0 },
    settle: async (_ev, mode) => { calls.push(`settle ${mode}`); state.s.only = mode === 'measured'; return { changed: true } },
    reopen: async (id) => { calls.push(`reopen ${id}`); return 0 },
  })
  assert.equal(code, 0)
  assert.deepEqual(calls, ['settle measured', 'reopen m1'])
  assert.deepEqual(state.s, measured)
  assert.deepEqual(state.layers, layers(true))
  assert.equal(state.seekedTo, 218.5)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^kept: compare changed the look for its capture; put back the measuring settings mode \(a page load, m1 reopened\)/)
})

test('a mode that does not go back, or a match that does not reopen, is a FAIL line and turns 0 into 7', async () => {
  const state = { s: structuredClone(measured), layers: layers(true), matchId: 'm1', t: 3 }
  const page = fakePage(state)
  const lines = []
  const code = await withLookKept({
    name: 'compare', open: page.open, log: (l) => lines.push(l),
    run: async () => { comparedAway(state); return 0 },
    settle: async () => ({ fail: 'the page did not come back from its reload', code: 3 }),
    reopen: async () => null,
  })
  assert.equal(code, 7)
  assert.match(lines.at(-1), /^FAIL kept: compare changed the look and it did not all go back: the settings mode did not go back: the page did not come back from its reload; m1 did not reopen after the settings page load \(open-match exit timeout\)/)
})

test('a page that stays busy or errors during the restore is a FAIL line, never an exit; a failed move keeps its code', async () => {
  for (const [opts, runCode, want] of [[{ busyAfterRun: true }, 0, 7], [{ throwAfterRun: true }, 4, 4]]) {
    const state = { s: structuredClone(measured), layers: layers(true), matchId: 'm1', t: 3 }
    const page = fakePage(state, opts)
    const lines = []
    const code = await withLookKept({
      name: 'compare', open: page.open, log: (l) => lines.push(l),
      run: async () => { comparedAway(state); page.ran.value = true; return runCode },
      settle: async () => assert.fail('no settle on a page that cannot be read'),
      reopen: async () => assert.fail('no reopen on a page that cannot be read'),
    })
    assert.equal(code, want)
    assert.equal(lines.length, 1)
    assert.match(lines[0], /^FAIL kept: compare changed the look and it was not put back: /)
  }
})

test('no page, or a busy one, at the start: the move runs alone, and a busy page says so', async () => {
  let ran = 0
  assert.equal(await withLookKept({ name: 'compare', open: async () => null, log: () => assert.fail('nothing to say'), run: async () => { ran++; return 5 } }), 5)
  const lines = []
  const busy = { open: async () => ({ evaluate: async () => BUSY, close: () => {} }) }
  assert.equal(await withLookKept({ name: 'compare', open: busy.open, log: (l) => lines.push(l), run: async () => { ran++; return 0 } }), 0)
  assert.equal(ran, 2)
  assert.deepEqual(lines, ['kept: the page did not answer before compare, so the look it changes is not put back'])
})
