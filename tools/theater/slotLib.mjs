// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// slotLib.mjs — the app slot and the move marks, shared by theater.mjs's dispatch and the slot
// moves (moves/slot.mjs, moves/diag.mjs).
//
// Several sessions drive the one Hindsight app on CDP port 9333, and none could tell whether
// another was using it (gap 13). The slot is one file, `<data>/logs/slot.json` (the data root as
// gaps.mjs resolves it: --data, IT3D_DATA_DIR, the checkout's data, LOCALAPPDATA), shared by
// every worktree:
//
//   { lane, since, pid, start, note, history: [{ at, lane, what, from?, reason? }] }
//
// - `slot take <lane>` writes it; it refuses while another lane holds it unless `--steal <why>`,
//   and the steal is kept in `history`. `slot give` clears it, and only the holder may.
// - A holder whose app is no longer running holds nothing. The app is its PID and its start time:
//   Windows gives a gone app's PID to another process. A record without a start goes by the PID.
// - Every registry move with `drives: true` passes `slotGate` before it runs: another lane holding
//   the slot is exit 9 naming the holder; nobody holding it is one WARN line and the move runs.
//   The lane is `--lane <l>` or $env:THEATER_LANE.
//
// The marks (`<data>/logs/mark.json`, gap 10): every driving move writes `{ move, args, at }` when
// it starts, and `mark [label]` sets one by hand, so `freezes --since mark` can list only the
// freezes after the last mark and say which move was running at each.
//
//   { last: { move, args, at }, recent: [ ...the latest MARKS_KEPT marks, oldest first ] }
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// A rig target (rigLib.mjs, $env:THEATER_RIG) has its own slot and marks: holding the rig never blocks
// the app on this PC, and the reverse.
const targetName = (base, rig) => (rig ? `${base}-${rig}.json` : `${base}.json`)
export const slotFile = (data, rig = process.env.THEATER_RIG || null) => path.join(data, 'logs', targetName('slot', rig))
export const markFile = (data, rig = process.env.THEATER_RIG || null) => path.join(data, 'logs', targetName('mark', rig))
export const MARKS_KEPT = 200
export const HISTORY_KEPT = 100

const readJson = (file, empty) => {
  try { return { ...empty, ...JSON.parse(fs.readFileSync(file, 'utf8')) } } catch (e) {
    if (e.code === 'ENOENT') return { ...empty }
    throw new Error(`${file} is not readable JSON (${e.message})`)
  }
}
const writeJson = (file, v) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(v, null, 1) + '\n')
}

export const EMPTY_SLOT = { lane: null, since: null, pid: null, start: null, note: null, history: [] }
export const readSlot = (file) => readJson(file, EMPTY_SLOT)
export const writeSlot = writeJson

/** When a running process started (ISO), or null when it cannot be read (one hidden pwsh call, about 0.3 s). */
export function startOf(pid) {
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToString('o')`], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  return r.status === 0 ? r.stdout.trim() || null : null
}

/**
 * Whether the app <pid> that started at <start> is running: signal 0 tests the PID without touching
 * the process, then its start time must match (two Windows reads of it differ by microseconds). With
 * no start recorded, or one that cannot be read, the PID alone decides.
 */
export function pidAlive(pid, start = null, readStart = startOf) {
  if (!pid) return false
  try { process.kill(pid, 0) } catch (e) { if (e.code !== 'EPERM') return false }
  const now = start ? readStart(pid) : null
  return !now || Math.abs(Date.parse(now) - Date.parse(start)) < 1500
}

/** The slot's holder ({ lane, since, pid, note }), or null: nobody, or an app that is gone. */
export function holderOf(slot, alive = pidAlive) {
  if (!slot?.lane) return null
  if (slot.pid && !alive(slot.pid, slot.start ?? null)) return null
  return { lane: slot.lane, since: slot.since, pid: slot.pid ?? null, note: slot.note ?? null }
}

/** "lane lane-a since 2026-12-21T08:01:00.000Z (pid 123; note ...)": a holder in one phrase. */
export function holderPhrase(h) {
  const bits = [h.pid ? `app pid ${h.pid}` : null, h.note].filter(Boolean)
  return `lane ${h.lane} since ${h.since ?? '-'}${bits.length ? ` (${bits.join('; ')})` : ''}`
}

/**
 * The slot after `take`: { slot } or { error }. Another live holder refuses unless `steal` is a
 * reason (kept in history); the same lane taking again refreshes pid, start and note.
 */
export function takeSlot(slot, { lane, pid = null, start = null, note = null, steal = null, now = new Date().toISOString() }, alive = pidAlive) {
  if (!lane) return { error: 'slot take <lane>: a lane is needed (or $env:THEATER_LANE)' }
  // A flag in the lane's place (`slot take --lane lane-a` once took a lane named "--lane").
  if (/^-/.test(String(lane))) return { error: `slot take <lane>: "${lane}" is a flag, not a lane; the lane is the first word: slot take lane-a` }
  const h = holderOf(slot, alive)
  const history = [...(slot.history ?? [])]
  if (h && h.lane !== lane) {
    if (!steal) return { error: `the app slot is held by ${holderPhrase(h)}; pass --steal "<reason>" to take it anyway` }
    history.push({ at: now, lane, what: 'steal', from: h.lane, reason: steal })
  } else history.push({ at: now, lane, what: 'take', ...(slot.lane && !h ? { from: `${slot.lane} (gone)` } : {}) })
  return { slot: { lane, since: h?.lane === lane ? h.since : now, pid, start, note, history: history.slice(-HISTORY_KEPT) } }
}

/** The slot after `give`: { slot } or { error } (only the holder may give it). */
export function giveSlot(slot, lane, { now = new Date().toISOString() } = {}, alive = pidAlive) {
  const h = holderOf(slot, alive)
  if (!h) return { error: 'nobody holds the app slot' }
  if (h.lane !== lane) return { error: `the app slot is held by ${holderPhrase(h)}, not lane ${lane ?? '(none: --lane or $env:THEATER_LANE)'}` }
  return { slot: { ...EMPTY_SLOT, history: [...(slot.history ?? []), { at: now, lane, what: 'give' }].slice(-HISTORY_KEPT) } }
}

/**
 * The dispatch's check for a driving move: { code: 9, line } when another lane holds the slot,
 * { warn } when nobody does, {} when the caller holds it.
 */
export function gateOf(slot, lane, alive = pidAlive) {
  // Only a refusal needs the start time read: the holder's own moves go by the PID and pay nothing.
  const h = holderOf(slot?.lane === lane ? { ...slot, start: null } : slot, alive)
  if (!h) return { warn: `WARN nobody holds the app slot; take it first: node tools/theater.mjs slot take <lane>` }
  if (h.lane !== lane) return { code: 9, line: `the app slot is held by ${holderPhrase(h)}${lane ? `, not lane ${lane}` : ' (pass --lane <l> or set $env:THEATER_LANE if it is yours)'}` }
  return {}
}

/**
 * The mark file after one more mark. `named`: a hand mark's label, kept by that name until another
 * hand mark with the same label replaces it (the automatic marks every driving move writes only move
 * `last`, so `freezes --since <label>` still reads from the hand mark).
 */
export function addMark(marks, mark, { named = null } = {}) {
  const kept = { ...(marks.named ?? {}), ...(named ? { [named]: mark } : {}) }
  return { last: mark, recent: [...(marks.recent ?? []), mark].slice(-MARKS_KEPT), ...(Object.keys(kept).length ? { named: kept } : {}) }
}

/**
 * The mark `freezes --since <word>` reads from: { mark, which } or { error }. `mark` is the latest
 * mark (hand or automatic); `mark:<label>` or `<label>` the hand mark set with that label.
 */
export function pickMark(marks, word) {
  if (word === 'mark') return marks?.last ? { mark: marks.last, which: 'the latest mark' } : { error: 'no mark yet: a driving move writes one as it starts, or `mark [label]`' }
  const label = String(word ?? '').replace(/^mark:/, '')
  const m = marks?.named?.[label]
  if (m) return { mark: m, which: `the hand mark "${label}"` }
  const known = Object.keys(marks?.named ?? {})
  return { error: `no hand mark "${label}" (set one with: mark ${label}${known.length ? `; hand marks: ${known.join(', ')}` : ''})` }
}
export const readMarks = (file) => readJson(file, { last: null, recent: [] })

/** The mark that was the latest at <t> (ms since epoch), or null. */
export function markAt(marks, t) {
  let best = null
  for (const m of marks.recent ?? []) if (Date.parse(m.at) <= t && (!best || Date.parse(m.at) >= Date.parse(best.at))) best = m
  return best
}

/**
 * The gate theater.mjs runs before a `drives: true` move: prints the WARN or exits 9, then
 * writes the move's mark. `entry` is the registry entry, `args` the words after the verb.
 */
export function slotGate({ data, entry, lane, args, alive = pidAlive, log = console.log, exit = process.exit }) {
  if (!entry?.drives) return
  let slot
  try { slot = readSlot(slotFile(data)) } catch (e) { log(`FAIL ${e.message}`); return exit(9) }
  const g = gateOf(slot, lane, alive)
  if (g.code) { log(`FAIL ${g.line}`); return exit(g.code) }
  if (g.warn) log(g.warn)
  const file = markFile(data)
  let marks = { last: null, recent: [] }
  try { marks = readMarks(file) } catch {}
  writeJson(file, addMark(marks, { move: entry.name, args: args.join(' '), at: new Date().toISOString(), ...(lane ? { lane } : {}) }))
}
