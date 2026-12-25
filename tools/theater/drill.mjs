// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// drill.mjs — the drill runner's logic: every registry move's drill case, in registry order, as
// one table (move, result, ms, detail) and one exit code. Pure: the caller hands it the entries,
// how to check a need, and how to snapshot and restore the page, so the unit test drives it with
// fakes (drill.test.mjs) and `theater.mjs drill` drives it with the real app.
//
// Results:
//   PASS      the case ran and its check held, and the move proves its result (a verdict)
//   FAIL      the case ran and its check failed (or threw)
//   NO CASE   the move has no drill case (`drill: null`, legacy entries only): debt, a failure
//   NO PROOF  the case passed but the move proves nothing yet (`verdict: null`): debt, a failure
//   SKIP      the case's need is not met (no app on the port, no arena match open), the build
//             lacks a page hook the move needs (`SKIP needs <hook>`, the entry's needsHooks), the
//             case is `slow: true` under --quick (a re-decode that takes minutes), or the case found
//             nothing to exercise and said so (`{ skip: true, detail }`)
// The exit is 0 only when nothing FAILs and, without --allow-missing, nothing is NO CASE or
// NO PROOF. A failure exits 7, the tool's "the check failed" code.
//
// The page is left as the drill found it: before the first case that needs the app, `snapshot`
// reads the page's view and layer state (route, match, followed player, camera mode, film time, aids);
// after the last case, in a finally (so a failing or throwing case still restores), `restore`
// puts it back, and a final `restore` row compares a fresh snapshot with the first (`same`): a
// mismatch is FAIL.

import { missingHookLine } from './hooksLib.mjs'

export const RESULTS =['PASS', 'FAIL', 'NO CASE', 'NO PROOF', 'SKIP']

/** The entries a drill runs: --only names (comma list) and --letter narrow the registry. */
export function selectEntries(entries, { only = null, letter = null } = {}) {
  const names = only ? new Set(String(only).split(',').map((s) => s.trim()).filter(Boolean)) : null
  return entries.filter((e) => (!names || names.has(e.name)) && (!letter || e.letter === letter))
}

/**
 * Runs the drill. `needOf(need)` resolves to null when the need is met, else the SKIP reason
 * ("needs app"); `snapshot()` / `restore(snap)` / `same(a, b)` keep the page as it was.
 * Returns { rows, code }.
 */
export async function runDrill({ entries, ctx = {}, needOf, hooksOf = null, snapshot = null, restore = null, same = null, allowMissing = false, quick = false, clock = () => performance.now() }) {
  const rows = []
  const needCache = new Map()
  const need = async (n) => {
    if (n === 'none') return null
    if (!needCache.has(n)) needCache.set(n, await needOf(n))
    return needCache.get(n)
  }
  // The page hooks a move needs (`needsHooks`, hooksLib.mjs): `hooksOf(names)` resolves to the
  // check's answer, { miss, route, state }. Every needed hook of every selected entry is read in
  // one call, the first time a case needs one, so a build without a hook SKIPs each move that
  // needs it by name.
  let hookAnswer = null
  const missingHooks = async (e) => {
    if (!hooksOf || !e.needsHooks?.length) return null
    if (!hookAnswer) hookAnswer = (await hooksOf([...new Set(entries.flatMap((x) => x.needsHooks ?? []))])) ?? { miss: [] }
    const miss = e.needsHooks.filter((h) => (hookAnswer.miss ?? []).includes(h))
    return miss.length ? `needs ${miss.join(', ')}: ${missingHookLine(e.name, { ...hookAnswer, miss })}` : null
  }
  let before = null
  let snapshotTried = false
  try {
    for (const e of entries) {
      if (!e.drill) {
        rows.push({ move: e.name, result: 'NO CASE', ms: null, detail: e.verdict ? 'no drill case' : 'no drill case; no proof yet' })
        continue
      }
      if (quick && e.drill.slow) {
        rows.push({ move: e.name, result: 'SKIP', ms: null, detail: 'slow case (--quick)' })
        continue
      }
      const why = await need(e.drill.needs)
      if (why) {
        rows.push({ move: e.name, result: 'SKIP', ms: null, detail: why })
        continue
      }
      const lacks = await missingHooks(e)
      if (lacks) {
        rows.push({ move: e.name, result: 'SKIP', ms: null, detail: lacks })
        continue
      }
      if (e.drill.needs !== 'none' && !snapshotTried && snapshot) {
        snapshotTried = true
        before = await snapshot()
      }
      const t0 = clock()
      let r
      try {
        r = await e.drill.run(ctx)
      } catch (err) {
        r = { ok: false, detail: `threw: ${err?.message ?? err}` }
      }
      const ms = Math.round(clock() - t0)
      const detail = r?.detail ?? ''
      if (r?.skip) rows.push({ move: e.name, result: 'SKIP', ms, detail })
      else if (!r?.ok) rows.push({ move: e.name, result: 'FAIL', ms, detail })
      else if (!e.verdict) rows.push({ move: e.name, result: 'NO PROOF', ms, detail: detail ? `${detail}; no proof yet` : 'no proof yet' })
      else rows.push({ move: e.name, result: 'PASS', ms, detail })
    }
  } finally {
    if (before !== null && restore) {
      const t0 = clock()
      let row
      try {
        await restore(before)
        const after = await snapshot()
        const diff = same ? same(before, after) : JSON.stringify(before) === JSON.stringify(after) ? null : 'changed'
        row = { move: 'restore', result: diff ? 'FAIL' : 'PASS', ms: null, detail: diff ? `the page differs from before the drill: ${diff}` : 'the page is as the drill found it' }
        // A match page whose followed player the snapshot could not read (the build has no
        // window.__it3dPov, the only read of the follow): the row cannot prove the follow was put
        // back, so it is no proof, never a pass. The free camera reads as 'free', never null.
        if (!diff && before && typeof before === 'object' && 'followed' in before && before.followed === null && before.route === 'match') {
          row = { move: 'restore', result: 'NO PROOF', ms: null, detail: 'the snapshot cannot read the followed player on this build (no window.__it3dPov), so a changed follow is not proven put back' }
        }
      } catch (err) {
        row = { move: 'restore', result: 'FAIL', ms: null, detail: `threw: ${err?.message ?? err}` }
      }
      row.ms = Math.round(clock() - t0)
      rows.push(row)
    } else rows.push({ move: 'restore', result: 'SKIP', ms: null, detail: 'no case touched the page' })
  }
  return { rows, code: drillCode(rows, allowMissing) }
}

/** 0 when nothing FAILs and (without allowMissing) nothing is NO CASE or NO PROOF; else 7. */
export function drillCode(rows, allowMissing = false) {
  if (rows.some((r) => r.result === 'FAIL')) return 7
  if (!allowMissing && rows.some((r) => r.result === 'NO CASE' || r.result === 'NO PROOF')) return 7
  return 0
}

/** The table: move, result, ms, detail, then one count line. */
export function drillTable(rows) {
  const w = Math.max(4, ...rows.map((r) => r.move.length))
  const lines = [`${'move'.padEnd(w)}  ${'result'.padEnd(8)}  ${'ms'.padStart(6)}  detail`]
  for (const r of rows) lines.push(`${r.move.padEnd(w)}  ${r.result.padEnd(8)}  ${(r.ms == null ? '-' : String(r.ms)).padStart(6)}  ${r.detail}`)
  const count = (k) => rows.filter((r) => r.result === k).length
  lines.push(RESULTS.map((k) => `${count(k)} ${k}`).join(', '))
  return lines
}

/** How far a film found playing may run between the restore's seek and the check (wall seconds at x1). */
export const PLAYING_SLACK_S = 2

/**
 * The snapshot comparison: null when the same, else what differs. Film seconds are equal within
 * 0.05 s (a seek lands on a frame), or within PLAYING_SLACK_S when the film was found playing.
 */
export function snapshotDiff(a, b) {
  const out = []
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])
  // A film found playing is put back playing: it runs on between the restore's seek and the fresh
  // snapshot, so its time is equal within PLAYING_SLACK_S of film time instead (a seek lands on a
  // frame either way). Round 9: 96.71 -> 97.02 s on a film found playing read as a FAIL.
  const playing = a?.playing === true && b?.playing === true
  const slack = playing ? PLAYING_SLACK_S * Math.max(1, Number(a?.speed) || 1) : 0.05
  for (const k of keys) {
    const x = a?.[k], y = b?.[k]
    if (k === 'seconds' && typeof x === 'number' && typeof y === 'number') {
      if (Math.abs(x - y) > slack) out.push(`seconds ${x} -> ${y}`)
    } else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`${k} ${JSON.stringify(x)} -> ${JSON.stringify(y)}`)
  }
  return out.length ? out.join('; ') : null
}

// The page's view and layer state, as `state` and `aid` can read it today: route, match, the
// followed player (his xuid, or 'free', from window.__it3dPov(); null on a build
// without the read: never a page control) with its camera and view, the pressed camera mode button, film time, playing
// and speed, and every aid's stored value (null: its default). A read only.
export const SNAPSHOT_JS = `(() => {
  const s = window.__it3dState ?? null
  const n = window.__it3dPlayer?.now?.() ?? null
  const pov = window.__it3dPov ? window.__it3dPov() : null
  const modes = ['1st', '3rd', 'Free', 'Orbit', '3D', '2D']
  const pressed = [...document.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent.trim()).filter((t) => modes.includes(t))
  const t = window.__it3dAids, p = window.__it3dPrefs
  const aids = {}
  if (t && p) for (const k of t.order) aids[k] = p.get(t.keys[k]) ?? null
  return JSON.stringify({ route: s?.route ?? null, matchId: s?.matchId ?? null, followed: pov ? (pov.followed ?? 'free') : null, camera: pov?.camera ?? null, view: pov?.view ?? null, modes: pressed, seconds: n ? n.seconds : null, playing: n ? n.playing : null, speed: n ? n.speed : null, aids })
})()`

/**
 * The page expression that puts a snapshot back: aids, followed player, camera mode, film time, speed, playing.
 *
 * A playing map intro (useMapIntro) shows the free camera following nobody, and ends on the first
 * tool seek or follow by putting back the camera mode from before it (1st person, the reference
 * player). The restore used to seek last, so the seek's intro skip switched the page to 1st person
 * after the viewpoint had been put back ("restore FAIL (followed free -> player, camera free ->
 * 1st)"). So the intro is ended first, then the viewpoint and the camera are put back and read
 * back from __it3dPov, and the time last.
 */
export function restoreJs(snap) {
  return `(async () => {
  const snap = ${JSON.stringify(snap)}
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  const until = async (ok) => { for (let i = 0; i < 20 && !ok(); i++) await new Promise((r) => setTimeout(r, 100)) }
  if (window.__it3dIntro?.playing?.()) { window.__it3dIntro.skip(); await frames() }
  const t = window.__it3dAids, p = window.__it3dPrefs
  if (t && p) for (const k of t.order) { const v = snap.aids?.[k]; if (v == null) p.reset(t.keys[k]); else p.set(t.keys[k], v) }
  const pl = () => window.__it3dPlayer
  const pov = () => window.__it3dPov ? window.__it3dPov() : null
  const followed = () => { const r = pov(); return r ? (r.followed ?? 'free') : null }
  // The viewpoint through the viewer's own follow (userSetViewpoint), read back from __it3dPov
  // (up to 2 s) before the camera buttons, so the follow landing cannot undo the camera mode.
  if (followed() !== null && pl()?.follow && snap.followed != null && followed() !== snap.followed) {
    pl().follow(snap.followed === 'free' ? null : snap.followed)
    await until(() => followed() === snap.followed)
  }
  for (const m of snap.modes ?? []) { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === m); if (b && b.getAttribute('aria-pressed') !== 'true') b.click() }
  if (pov() && snap.camera != null) await until(() => pov()?.camera === snap.camera)
  await frames()
  const P = pl()
  if (P && snap.seconds != null) { P.seek(snap.seconds); if (snap.speed != null) P.speed(snap.speed); if (snap.playing != null) P.play(snap.playing) }
  return true
})()`
}
