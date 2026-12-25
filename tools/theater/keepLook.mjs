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
// keepLook.test.mjs covers the plan and the line.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { createCdp } from './cdp.mjs'
import { restoreDiff, SETTINGS_JS, settleSettings, storedRestore } from './defaultsLib.mjs'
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
export function keptLine(name, plan, { leftStored = [], leftLayers = [], reopened = null } = {}) {
  if (nothingToPutBack(plan)) return `kept: ${name} left the settings and layers as they were`
  const parts = []
  if (plan.mode) parts.push(`the ${plan.mode === 'measured' ? 'measuring' : "player's"} settings mode (a page load${reopened ? `, ${reopened} reopened` : ''})`)
  for (const [k, v] of plan.stored.set) parts.push(`${k}=${v}`)
  for (const k of plan.stored.remove) parts.push(`${k} unset`)
  if (plan.layers.length) parts.push(`layers ${plan.layers.join(', ')}`)
  const bad = [...leftStored.map((d) => `${d.key} is ${d.got ?? 'unset'}, was ${d.want ?? 'unset'}`), ...leftLayers]
  return bad.length ? `FAIL kept: ${name} changed the look and it did not all go back: ${bad.join('; ')} (put back: ${parts.join(', ')})` : `kept: ${name} changed the look for its capture; put back ${parts.join(', ')} (read back)`
}

/**
 * Runs <run> (the move, as a child: its exit code) between a snapshot of the page's look and its
 * restore, in a finally (a failed move is put back too). A restore that does not read back turns a
 * 0 into 7. With no page answering at the start there is nothing to keep: the move runs alone.
 */
export async function withLookKept({ name, port = 9333, page = 'main', run, repoRoot }) {
  const read = async () => {
    const c = createCdp({ port, page, cmd: 'state', rest: [] })
    await c.connect()
    return c
  }
  let start = null
  try {
    const c = await read()
    start = await c.evaluate(READ_JS)
    c.close()
  } catch { start = null }
  let code = 1
  try {
    code = await run()
  } finally {
    if (start?.s) {
      let c = await read()
      let now = await c.evaluate(READ_JS)
      const plan = lookRestorePlan(start, now)
      let reopened = null
      if (plan.mode) {
        // The mode is read at page load (replayPreferences' session flag): settleSettings's page load, at home.
        const r = await settleSettings(c.evaluate, plan.mode)
        c.close()
        if (r.fail) console.log(`FAIL kept: the settings mode did not go back: ${r.fail}`)
        if (now.matchId) {
          const o = spawnSync(process.execPath, [path.join(repoRoot, 'tools', 'open-match.mjs'), now.matchId, '--quality', 'saved', '--port', String(port)], { windowsHide: true, encoding: 'utf8', timeout: 300000 })
          reopened = o.status === 0 ? now.matchId : null
          if (o.status !== 0) console.log(`FAIL kept: ${now.matchId} did not reopen after the settings page load (open-match exit ${o.status ?? 'timeout'})`)
        }
        c = await read()
        if (reopened && Number.isFinite(now.t)) await c.evaluate(`(() => { window.__it3dPlayer?.play(false); window.__it3dPlayer?.seek(${now.t}); return true })()`)
        now = await c.evaluate(READ_JS)
      }
      const fix = storedRestore(start.s.stored, now.s?.stored)
      if (fix.remove.length || fix.set.length) await c.evaluate(storedLiveJs(fix))
      if (start.snap && plan.layers.length) await c.evaluate(`window.__it3dLayers.restore(${JSON.stringify(start.snap)})`)
      const after = await c.evaluate(READ_JS)
      c.close()
      const leftStored = restoreDiff(start.s.stored, after.s?.stored)
      const map = (rows) => Object.fromEntries(rows.map((l) => [l.name, l.on]))
      const leftLayers = start.layers && after.layers ? mismatches(map(start.layers), map(after.layers)) : []
      const line = keptLine(name, plan, { leftStored, leftLayers, reopened })
      console.log(line)
      if (line.startsWith('FAIL') && code === 0) code = 7
    }
  }
  return code
}
