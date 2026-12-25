// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// defaultsLib.mjs — the one comparison of the app's stored settings with its defaults, shared by
// the `defaults` move (theater.mjs: its check names every stored setting it allows) and the
// firstplay gate's start note (firstplayLib.mjs startNote). The page side is `replayPreferences`
// (window.__it3dPrefs.stored(): every setting the player has stored; a default is never stored).
// settingsGate stands before every move that measures (registry.mjs `measures`).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fail, peekPage } from './cdp.mjs'

/** The settings the measurement defaults pin (`defaults on` stores exactly these). */
export const DEFAULTS_SET = new Set(['replay-3d-resolution', 'replay-3d-fov'])

/** What a measurement runs at (`defaults on` stores them): the resolution setting and the field of view. */
export const MEASURED = { resolution: '1080p', fov: '104' }
/** The tallest 3D view each resolution setting draws, in pixels (two over: the size is rounded). */
const TALLEST = { '1080p': 1082, '1440p': 1442 }

/** The page's settings, for settingsProblems and settingsLine: { only, halo, stored, backup, view }, null on a build without them. `view` is the 3D view's size in pixels, null with none open. */
export const SETTINGS_JS = `(() => {
  const p = window.__it3dPrefs
  if (typeof p?.stored !== 'function') return null
  const c = [...(document.querySelectorAll?.('canvas') ?? [])].find((x) => x.style.objectFit === 'contain')
  return { only: p.appDefaultsOnly, halo: Object.keys(p.halo()), stored: p.stored(), backup: localStorage.getItem('it3d.prefsBackup') !== null, view: c ? { width: c.width, height: c.height } : null }
})()`

/** What keeps the page's settings from being the measuring ones, in words (empty: nothing). */
export function settingsProblems(s, want = MEASURED) {
  const out = []
  const resolution = s.stored['replay-3d-resolution'] ?? 'native'
  const fov = s.stored['replay-3d-fov'] ?? '108'
  if (resolution !== want.resolution) out.push(`resolution is ${resolution}, not ${want.resolution}`)
  else if (s.view && s.view.height > (TALLEST[resolution] ?? Infinity)) out.push(`the 3D view still draws ${s.view.height} pixels tall`)
  if (String(fov) !== String(want.fov)) out.push(`fov is ${fov}, not ${want.fov}`)
  if (!s.only) out.push("the player's Halo files apply")
  else if (s.halo.length) out.push(`Halo settings applied: ${s.halo.join(', ')}`)
  const others = storedOffDefaults(s.stored)
  if (others.length) out.push(`stored: ${others.map(([k, v]) => `${k}=${v}`).join(', ')}`)
  return out
}

/** One line for a transcript: the resolution setting, the 3D view's real size, the fov, at the measuring defaults or not and why. */
export function settingsLine(s, want = MEASURED) {
  if (!s) return 'SETTINGS unknown: this build does not report them'
  const bad = settingsProblems(s, want)
  return `SETTINGS resolution ${s.stored['replay-3d-resolution'] ?? 'native'}, 3D view ${s.view ? `${s.view.width}x${s.view.height}` : 'not open'}, fov ${s.stored['replay-3d-fov'] ?? 108}: ${bad.length ? `NOT AT DEFAULTS (${bad.join('; ')})` : 'AT DEFAULTS'}`
}

/** The settings a load report or freeze record ran on (`view`, stamped by the app), in words. */
export function recordSettings(view) {
  if (!view) return 'settings not recorded'
  return `resolution ${view.resolution ?? '?'}, 3D view ${view.width ?? '?'}x${view.height ?? '?'}, fov ${view.fov ?? '?'}, ${view.appDefaults ? 'app defaults' : "the player's settings"}`
}

// ---- applying and restoring ----
// The page keeps the player's settings under BACKUP while the measuring ones are stored, and puts
// them back by itself when it starts without the session flag (an app restart; replayPreferences.ts).
const FLAG = 'it3d.appDefaults'
export const BACKUP = 'it3d.prefsBackup'
/** A copy of the last backup taken, outside the app. */
export const backupFile = (rig = process.env.THEATER_RIG || null) => path.join(os.tmpdir(), rig ? `hindsight-prefs-backup-${rig}.json` : 'hindsight-prefs-backup.json')

/**
 * The page expression that stores the measuring settings (they hold from the next page load):
 * { backup, fresh }. The player's settings are saved first, all of them, and only when no backup
 * exists: a second apply finds the measuring settings stored, and must not save those as the player's.
 */
export const applyJs = ({ resolution, fov } = MEASURED) => `(() => {
  const fresh = localStorage.getItem('${BACKUP}') === null
  if (fresh) localStorage.setItem('${BACKUP}', JSON.stringify(window.__it3dPrefs.stored()))
  for (const k of Object.keys(window.__it3dPrefs.stored())) localStorage.removeItem(k)
  localStorage.setItem('replay-3d-resolution', '${resolution}')
  localStorage.setItem('replay-3d-fov', '${fov}')
  sessionStorage.setItem('${FLAG}', '1')
  return { backup: localStorage.getItem('${BACKUP}'), fresh }
})()`

/** The page expression that stores <backup> (its settings by key) as the player's again, ends the session flag and returns what is stored. The backup itself stays. */
export const restoreJs = (backup) => `(() => {
  sessionStorage.removeItem('${FLAG}')
  for (const k of Object.keys(window.__it3dPrefs.stored())) localStorage.removeItem(k)
  for (const [k, v] of Object.entries(${JSON.stringify(backup)})) localStorage.setItem(k, v)
  return window.__it3dPrefs.stored()
})()`

/**
 * What a restore writes back: { raw, from } or null when the player's settings are already in place.
 * The page's own backup, else the copy on disk, and that one only while the page holds nothing but
 * the measuring settings: after a restart the page has restored itself, and the copy on disk is then
 * older than anything the player changed since.
 */
export function restoreSource({ pageBackup, stored, only }, readFile) {
  if (pageBackup !== null) return { raw: pageBackup, from: 'page' }
  const keys = Object.keys(stored ?? {})
  if (!only || keys.length !== DEFAULTS_SET.size || !keys.every((k) => DEFAULTS_SET.has(k))) return null
  const raw = readFile()
  return raw === null ? null : { raw, from: 'file' }
}

const MODE = 'THEATER_OPEN_SETTINGS'
/**
 * The settings an open uses: 'measured' (every open, unless told otherwise), 'player' (--my-settings),
 * 'compare-<fov>' (beside game footage: the player's own, at 1080p and that field of view) or 'keep' (as the page is: `defaults` reopening the match, a measurement on --current-settings).
 * <mode> is this command's own word, null for none. It passes to the processes this one starts and
 * to theirs, and to no other: the environment names the process that said it.
 */
export function openSettings(mode = null, env = process.env, { pid = process.pid, ppid = process.ppid } = {}) {
  const [said, by] = (env[MODE] ?? '').split(':')
  const m = mode ?? (by === String(ppid) && /^(player|keep|compare-\d+)$/.test(said) ? said : 'measured')
  env[MODE] = `${m}:${pid}`
  return m
}

/**
 * The environment for a child of this process that opens on the settings as the page holds them
 * ('keep'), whatever this process said itself: withLookKept's reopen, after it has put the settings
 * mode back, where the parent's own word ('player' under --my-settings) would undo that restore.
 */
export const keepSettingsEnv = (env = process.env, pid = process.pid) => ({ ...env, [MODE]: `keep:${pid}` })

/** The field of view a 'compare-<fov>' open uses, null for any other. */
const compareFov = (mode) => /^compare-(\d+)$/.exec(mode)?.[1] ?? null

/** The SETTINGS line of an open in <mode>. */
export function openLine(s, mode) {
  if (s && mode === 'player') return `${settingsLine(s)} (--my-settings: the player's own)`
  if (s && mode === 'keep') return `${settingsLine(s)} (left as they are)`
  if (!s || compareFov(mode) === null) return settingsLine(s)
  return `SETTINGS resolution ${s.stored['replay-3d-resolution'] ?? 'native'}, 3D view ${s.view ? `${s.view.width}x${s.view.height}` : 'not open'}, fov ${s.stored['replay-3d-fov'] ?? 108}: FOR A COMPARISON (1080p and this fov; the player's Halo files and other settings as they are: ${s.halo.length} from Halo, ${storedOffDefaults(s.stored).length} stored)`
}

/**
 * Before a match opens: puts the page on the settings <mode> asks for, through a page load at the
 * home route when it is not on them yet. { fail, code } or { changed, reloaded?, line }. <evaluate> answers a
 * page expression, or a symbol when the page is busy.
 */
export async function settleSettings(evaluate, mode, { now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMs = 60000, keepCopy = (raw) => fs.writeFileSync(backupFile(), raw) } = {}) {
  const until = async (expr, good, ms) => {
    for (const t0 = now(); ; await sleep(500)) {
      const v = await evaluate(expr)
      if (typeof v !== 'symbol' && good(v)) return v
      if (now() - t0 > ms) return undefined
    }
  }
  const s = await until(SETTINGS_JS, (v) => v !== undefined, waitMs)
  if (s === undefined) return { fail: 'the page did not answer with its settings', code: 3 }
  if (!s) return { changed: false, line: settingsLine(null) }
  const said = (v) => openLine(v, mode)
  if (mode === 'keep') return { changed: false, line: said(s) }
  const fov = compareFov(mode)
  if (fov !== null) {
    // The measuring settings leave through the player's own (a page load); the two settings then go on
    // live, over a backup, because the page puts a backup back at every load without the session flag.
    const own = s.only ? await settleSettings(evaluate, 'player', { now, sleep, waitMs, keepCopy }) : { changed: false }
    if (own.fail) return own
    const before = await until(SETTINGS_JS, (v) => !!v, waitMs)
    const on = (v) => !v.only && v.stored['replay-3d-resolution'] === '1080p' && v.stored['replay-3d-fov'] === fov
    if (before && on(before)) return { changed: own.changed, reloaded: own.changed, line: said(before) }
    const raw = await until(`(() => {
      const fresh = localStorage.getItem('${BACKUP}') === null
      if (fresh) localStorage.setItem('${BACKUP}', JSON.stringify(window.__it3dPrefs.stored()))
      window.__it3dPrefs.set('replay-3d-resolution', '1080p')
      window.__it3dPrefs.set('replay-3d-fov', '${fov}')
      return { fresh, backup: localStorage.getItem('${BACKUP}') }
    })()`, (v) => !!v, waitMs)
    if (raw?.fresh) keepCopy(raw.backup)
    const after = await until(SETTINGS_JS, (v) => !!v, waitMs)
    return after && on(after) ? { changed: true, reloaded: own.changed, line: said(after) } : { fail: `the settings did not hold: ${said(after)}`, code: 7 }
  }
  const good = (v) => (mode === 'player' ? !v.only && !v.backup : !settingsProblems({ ...v, view: null }).length)
  if (good(s)) return { changed: false, line: said(s) }
  if (mode === 'player') {
    const raw = await until(`localStorage.getItem('${BACKUP}')`, () => true, waitMs)
    if (typeof raw === 'string') {
      const backup = JSON.parse(raw)
      const diff = restoreDiff(backup, await until(restoreJs(backup), (v) => !!v, waitMs))
      if (diff.length) return { fail: restoreLine(diff), code: 7 }
      await evaluate(`localStorage.removeItem('${BACKUP}')`)
    } else await evaluate(`sessionStorage.removeItem('${FLAG}')`)
  } else {
    const a = await until(applyJs(), (v) => !!v, waitMs)
    if (!a) return { fail: 'the page did not take the measuring settings', code: 3 }
    if (a.fresh) keepCopy(a.backup)
  }
  // A page load, at the home route: one into an open match has hung.
  const born = await until('performance.timeOrigin', (v) => typeof v === 'number', waitMs)
  await evaluate("(() => { location.hash = '#/'; setTimeout(() => location.reload(), 0); return true })()")
  const back = await until(`performance.timeOrigin !== ${born} && window.__it3dState ? ${SETTINGS_JS} : undefined`, (v) => !!v, waitMs)
  if (!back) return { fail: 'the page did not come back from its reload', code: 3 }
  if (!good(back)) return { fail: `the settings did not hold: ${settingsLine(back)}`, code: 7 }
  return { changed: true, reloaded: true, line: said(back) }
}

const PASSED = 'THEATER_SETTINGS_PASSED'
export const DEFAULTS_ON = 'node tools/theater.mjs defaults on --resolution 1080p'

/**
 * Before a move that measures: exits unless the page is on the measuring defaults, or <current>
 * (--current-settings) says to measure on the settings as they are. 7 off them, 6 a build that does
 * not report them, 5 no page answers. A move this one starts is not asked again: a scripted run
 * presses the app's own controls, and its parent has passed here.
 */
export async function settingsGate({ name, port, current = false, needsApp = true }) {
  const parent = process.env[PASSED]
  process.env[PASSED] = String(process.pid)
  if (parent === String(process.ppid)) return
  const s = await peekPage(port, SETTINGS_JS, 10000)
  if (current) return console.error(`${s === undefined ? 'SETTINGS unknown: no page answered' : settingsLine(s)} (--current-settings)`)
  const other = `or pass --current-settings to run ${name} on the settings as they are`
  if (s === undefined) return needsApp ? fail(5, `${name} measures, and no app page answered on port ${port} with its settings (${other})`) : undefined
  if (!s) fail(6, `${name} measures, and this build does not report its settings (${other})`)
  if (settingsProblems(s).length) {
    console.log(settingsLine(s))
    fail(7, `${name} measures only at the measuring defaults. Run: ${DEFAULTS_ON}  (${other})`)
  }
  console.error(settingsLine(s))
}

/** The stored settings off the app's defaults: [[key, value]] for every stored key other than DEFAULTS_SET, sorted. */
export function storedOffDefaults(stored) {
  return Object.entries(stored ?? {}).filter(([k]) => !DEFAULTS_SET.has(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * restoreDiff: the settings a restore did not put back, read against the backup it restored:
 * [{ key, want, got }] for every key whose stored value differs (null where absent), sorted. Empty
 * when the page's stored settings are exactly the backup.
 */
export function restoreDiff(backup, stored) {
  const want = backup ?? {}
  const got = stored ?? {}
  const keys = [...new Set([...Object.keys(want), ...Object.keys(got)])].sort()
  return keys.filter((k) => (want[k] ?? null) !== (got[k] ?? null)).map((k) => ({ key: k, want: want[k] ?? null, got: got[k] ?? null }))
}

/** restoreLine: RESTORED with the count, or NOT RESTORED naming each setting that differs. */
export function restoreLine(diff, count) {
  if (!diff.length) return `RESTORED ${count} stored setting(s), read back against the backup`
  return `NOT RESTORED: ${diff.map((d) => `${d.key} is ${d.got ?? 'unset'}, backup ${d.want ?? 'unset'}`).join('; ')}`
}
/**
 * storedRestore: what puts the stored settings back exactly as `start` read them, from a later read
 * `now`: { remove: [keys absent at the start], set: [[key, start value]] }. An absent key is removed
 * again, never written as a value (a control's click stores `false` where the player had nothing).
 */
export function storedRestore(start, now) {
  const a = start ?? {}
  const b = now ?? {}
  const remove = Object.keys(b).filter((k) => !(k in a)).sort()
  const set = Object.keys(a).filter((k) => a[k] !== b[k]).sort().map((k) => [k, a[k]])
  return { remove, set }
}

/** storedRestoreJs: the page expression that applies a storedRestore and returns the stored settings after it. */
export function storedRestoreJs(fix) {
  return `JSON.stringify((() => { for (const k of ${JSON.stringify(fix.remove)}) localStorage.removeItem(k); for (const [k, v] of ${JSON.stringify(fix.set)}) localStorage.setItem(k, v); return window.__it3dPrefs.stored() })())`
}