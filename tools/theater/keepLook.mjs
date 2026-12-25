// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// keepLook.mjs — a move that changes the app's look for one capture puts it back when it ends.
//
// `compare` opens its match on the comparison settings (openSettings 'compare-<fov>': the player's
// own stored settings at 1080p and the reference's fov), and left them there: the fov stayed at 108,
// so a later `freezes` refused to run off the measuring defaults, and the player's own stored
// `replay-3d-minimap` (the minimap layer's switch is a stored preference) came back with them, so
// the minimap layer read off after it. withLookKept snapshots what the page reads before the move
// (its stored settings, the settings mode, every layer) and in a finally puts back what differs,
// through the helpers that already exist: settleSettings for the mode (a page load, then the match
// is reopened), the stored settings live through window.__it3dPrefs.set/reset (storedRestore's
// rule: a key absent at the start is reset, never written), and the layers through
// window.__it3dLayers.restore (withLayers' snapshot). One line says what was put back, read back.
// The page is read through quietEvaluate, never createCdp's own evaluate: that one exits the process
// on a slow or failing page (fail 3 or 2), which cut the restore off halfway through a page load.
// The match is reopened in the 'keep' settings mode (keepSettingsEnv): under --my-settings this
// process's own word is 'player', and a reopen that inherited it undid the measuring mode just put back.
// keepLook.test.mjs covers the plan, the line and the whole restore against a fake page.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { appAnswers, createCdp } from './cdp.mjs'
import { keepSettingsEnv, restoreDiff, SETTINGS_JS, settleSettings, storedRestore } from './defaultsLib.mjs'
import { mismatches } from './layersLib.mjs'

/** The environment word a kept child carries, so it does not wrap itself again. */
export const KEEP_ENV = 'THEATER_KEEP_LOOK'

/** What the page reads, for a restore: { s, layers: [{ name, on }], snap, matchId, t }. */
const READ_JS = `(() => ({
  s: ${SETTINGS_JS},
  layers: typeof window.__it3dLayers === 'object' ? window.__it3dLayers.list().map((l) => ({ name: l.name, on: l.on })) : null,
  snap: typeof window.__it3dLayers === 'object' ? window.__it3dLayers.snapshot() : null,
  matchId: window.__it3dState?.matchId ?? null,
  t: window.__it3dPlayer?.now()?.seconds ?? null,
}))()`

/**
 * What puts the look back from `now` to `start` (READ_JS answers): { mode, stored, layers }.
 * `mode`: 'measured' or 'player' when the session's settings mode changed (a page load puts it
 * back), null otherwise; `stored`: storedRestore's { remove, set }; `layers`: the names that differ.
 */
export function lookRestorePlan(start, now) {
  const mode = start?.s && now?.s && !!start.s.only !== !!now.s.only ? (start.s.only ? 'measured' : 'player') : null
  const stored = storedRestore(start?.s?.stored, now?.s?.stored)
  const was = Object.fromEntries((start?.layers ?? []).map((l) => [l.name, l.on]))
  const is = Object.fromEntries((now?.layers ?? []).map((l) => [l.name, l.on]))
  const layers = start?.layers && now?.layers ? Object.keys(was).filter((k) => k in is && was[k] !== is[k]).sort() : []
  return { mode, stored, layers }
}

/** Whether the plan has nothing to put back. */
export const nothingToPutBack = (p) => !p.mode && !p.stored.remove.length && !p.stored.set.length && !p.layers.length

/** The page expression that puts stored settings back live (set, and reset for a key absent at the start). */
export const storedLiveJs = (fix) => `(() => { const p = window.__it3dPrefs; for (const k of ${JSON.stringify(fix.remove)}) p.reset(k); for (const [k, v] of ${JSON.stringify(fix.set)}) p.set(k, v); return p.stored() })()`

/**
 * The one line: what was put back and whether it reads back. `plan` is the first plan; `left` the
 * settings (restoreDiff rows) and layers (mismatches lines) that still differ after the restore.
 */
export function keptLine(name, plan, { leftStored = [], leftLayers = [], reopened = null, problems = [] } = {}) {
  if (nothingToPutBack(plan) && !problems.length) return `kept: ${name} left the settings and layers as they were`
  const parts = []
  if (plan.mode) parts.push(`the ${plan.mode === 'measured' ? 'measuring' : "player's"} settings mode (a page load${reopened ? `, ${reopened} reopened` : ''})`)
  for (const [k, v] of plan.stored.set) parts.push(`${k}=${v}`)
  for (const k of plan.stored.remove) parts.push(`${k} unset`)
  if (plan.layers.length) parts.push(`layers ${plan.layers.join(', ')}`)
  const bad = [...problems, ...leftStored.map((d) => `${d.key} is ${d.got ?? 'unset'}, was ${d.want ?? 'unset'}`), ...leftLayers]
  return bad.length ? `FAIL kept: ${name} changed the look and it did not all go back: ${bad.join('; ')} (put back: ${parts.join(', ') || 'nothing'})` : `kept: ${name} changed the look for its capture; put back ${parts.join(', ')} (read back)`
}

/** What a quiet evaluate answers when the page does not answer in time (settleSettings reads past it). */
export const BUSY = Symbol('busy')

/**
 * An evaluate over a CDP `send` that never exits the process: BUSY when the page does not answer in
 * <timeoutMs> (a page load), an Error thrown on a page exception. It is the evaluate settleSettings
 * was written for (open-match.mjs's: a symbol when the page is busy).
 */
export function quietEvaluate(send) {
  return async (expression, timeoutMs = 10000) => {
    const m = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs)
    if (!m || m.timeout) return BUSY
    if (m.result?.exceptionDetails) throw new Error(`page error: ${m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.text}`)
    return m.result?.result?.value
  }
}

/** <expr>'s value once the page answers (a BUSY read is read again, up to <tries> reads), undefined when it never does. */
export async function answered(evaluate, expr, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const v = await evaluate(expr)
    if (typeof v !== 'symbol') return v
  }
  return undefined
}

/** The app's main page as { evaluate (quiet), close }, null when nothing answers: never exits. The settings and layers live in the main page. */
async function openPage(port) {
  if (!(await appAnswers(port))) return null
  const c = createCdp({ port, page: 'main', cmd: 'state', rest: [] })
  try { await c.connect() } catch { return null }
  return { evaluate: quietEvaluate(c.send), close: c.close }
}

/** Reopens <matchId> on the settings the page now holds ('keep'): open-match's exit code, null on its timeout. */
function reopenMatch({ repoRoot, port, matchId }) {
  const o = spawnSync(process.execPath, [path.join(repoRoot, 'tools', 'open-match.mjs'), matchId, '--quality', 'saved', '--port', String(port)], { windowsHide: true, encoding: 'utf8', timeout: 300000, env: keepSettingsEnv() })
  return o.status
}

/** Puts the look back from what the page reads now to <start>: the kept line. Throws when the page cannot be read. */
async function putLookBack({ name, start, open, reopen, settle }) {
  let c = await open()
  if (!c) throw new Error('no page answered after the move')
  try {
    let now = await answered(c.evaluate, READ_JS)
    if (!now?.s) throw new Error('the page did not answer with its settings after the move')
    const plan = lookRestorePlan(start, now)
    const problems = []
    let reopened = null
    if (plan.mode) {
      // The mode is read at page load (replayPreferences' session flag): settleSettings's page load, at home.
      const r = await settle(c.evaluate, plan.mode)
      c.close()
      c = null
      if (r.fail) problems.push(`the settings mode did not go back: ${r.fail}`)
      if (now.matchId) {
        const status = await reopen(now.matchId)
        if (status === 0) reopened = now.matchId
        else problems.push(`${now.matchId} did not reopen after the settings page load (open-match exit ${status ?? 'timeout'})`)
      }
      c = await open()
      if (!c) throw new Error('no page answered after the settings page load')
      if (reopened && Number.isFinite(now.t)) await c.evaluate(`(() => { window.__it3dPlayer?.play(false); window.__it3dPlayer?.seek(${now.t}); return true })()`)
      now = await answered(c.evaluate, READ_JS)
      if (!now?.s) throw new Error('the page did not answer with its settings after the settings page load')
    }
    const fix = storedRestore(start.s.stored, now.s.stored)
    if (fix.remove.length || fix.set.length) await c.evaluate(storedLiveJs(fix))
    if (start.snap && plan.layers.length) await c.evaluate(`window.__it3dLayers.restore(${JSON.stringify(start.snap)})`)
    const after = await answered(c.evaluate, READ_JS)
    if (!after?.s) throw new Error('the page did not answer with its settings after the restore')
    const leftStored = restoreDiff(start.s.stored, after.s.stored)
    const map = (rows) => Object.fromEntries(rows.map((l) => [l.name, l.on]))
    const leftLayers = start.layers && after.layers ? mismatches(map(start.layers), map(after.layers)) : []
    return keptLine(name, plan, { leftStored, leftLayers, reopened, problems })
  } finally {
    c?.close()
  }
}

/**
 * Runs <run> (the move, as a child: its exit code) between a snapshot of the page's look and its
 * restore, in a finally (a failed move is put back too). A restore that does not read back, or a
 * page that cannot be read for it, turns a 0 into 7 and keeps any other code. With no page
 * answering at the start there is nothing to keep: the move runs alone (one line says so when a
 * page was there but did not answer). <open>, <reopen> and <settle> are for the tests.
 */
export async function withLookKept({ name, port = 9333, run, repoRoot, open = () => openPage(port), reopen = (matchId) => reopenMatch({ repoRoot, port, matchId }), settle = settleSettings, log = console.log }) {
  let start = null
  const c0 = await open()
  if (c0) {
    try {
      start = await answered(c0.evaluate, READ_JS, 1)
      if (start === undefined) log(`kept: the page did not answer before ${name}, so the look it changes is not put back`)
    } catch { start = null }
    c0.close()
  }
  let code = 1
  try {
    code = await run()
  } finally {
    if (start?.s) {
      let line
      try {
        line = await putLookBack({ name, start, open, reopen, settle })
      } catch (e) {
        line = `FAIL kept: ${name} changed the look and it was not put back: ${e.message}`
      }
      log(line)
      if (line.startsWith('FAIL') && code === 0) code = 7
    }
  }
  return code
}
