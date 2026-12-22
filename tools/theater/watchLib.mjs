// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// watchLib.mjs — where the PC watcher (tools/pcwatch) keeps its files, and reading them.
//
//   <LOCALAPPDATA>\infinite-theater-3d\watch\
//     watch-<day>.log   plain lines, "<hh:mm:ss>  <text>": the load every 3 s, and the events
//     alert.json        { at, active: [text] }: what is wrong now
//     alive.json        { at, pid }: written every reading
//     stop              while it exists the watcher does not run (`watch stop`, `watch start`)
import fs from 'node:fs'
import path from 'node:path'
import { heavyFile } from './heavyLib.mjs'

export const watchDir = (env = process.env) => path.join(path.dirname(heavyFile({ ...env, THEATER_HEAVY_TEST: '' })), 'watch')
/** Older than this, what the watcher wrote says nothing about now. */
export const FRESH_MS = 30000

const json = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

/** The running watcher ({ at, pid }), or null. */
export function aliveIn(dir, now = Date.now()) {
  const a = json(path.join(dir, 'alive.json'))
  return a && now - Date.parse(a.at) < FRESH_MS ? a : null
}

/** What is wrong now, by the watcher's last reading: [] when nothing is, or it does not run. */
export function activeAlerts(dir, now = Date.now()) {
  const a = json(path.join(dir, 'alert.json'))
  return a && now - Date.parse(a.at) < FRESH_MS ? a.active ?? [] : []
}

const EVENT = /^(START|STOP|STOPPED|LOCK|ALERT|NOTE|OVER|WARN)\b/

/** The log's lines of the last <minutes>: [{ ms, text, event }]. Reads the day before too, near midnight. */
export function readLog(dir, minutes, now = Date.now()) {
  const since = now - minutes * 60000
  const out = []
  for (const t of new Set([since, now].map((ms) => new Date(ms).toDateString()))) {
    const d = new Date(t)
    const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
    let text = ''
    try { text = fs.readFileSync(path.join(dir, `watch-${day}.log`), 'utf8') } catch {}
    for (const line of text.split(/\r?\n/)) {
      const m = /^(\d\d):(\d\d):(\d\d) {2}(.*)$/.exec(line)
      if (!m) continue
      const ms = new Date(d.getFullYear(), d.getMonth(), d.getDate(), +m[1], +m[2], +m[3]).getTime()
      if (ms >= since && ms <= now) out.push({ ms, text: m[4], event: EVENT.test(m[4]), line })
    }
  }
  return out
}

/** What a person reads: every event, and one load line per <everyS> seconds (pure). */
export function readable(lines, everyS = 15) {
  let last = -Infinity
  return lines.filter((l) => {
    if (l.event) return true
    if (l.ms - last < everyS * 1000) return false
    last = l.ms
    return true
  })
}
