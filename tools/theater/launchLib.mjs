// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// launchLib.mjs — the pure parts of `launch [<exe>] [--ignore <pid>[,<pid>]]`: its words, and what it
// says about the apps already open. The launch itself is theater.mjs's launchApp, which `install`
// uses too. launchLib.test.mjs covers this file.
import fs from 'node:fs'
import path from 'node:path'
import { dataRootOf } from './gaps.mjs'

/** The words after `launch` as { exe: string | null, ignore: [pid] }, or { error }. */
export function launchArgs(argv) {
  const usage = 'launch [<exe>] [--data <folder>] [--ignore <pid>[,<pid>]] [--match <matchId>]'
  let exe = null
  const ignore = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--ignore') {
      const pids = String(argv[++i] ?? '').split(',').map(Number)
      if (!pids.every((p) => Number.isInteger(p) && p > 0)) return { error: `--ignore needs the PID of a running app: ${usage}` }
      ignore.push(...pids)
    } else if (argv[i].startsWith('-')) return { error: `unknown option ${argv[i]}: ${usage}` }
    else if (exe !== null) return { error: `one exe only: ${usage}` }
    else exe = argv[i]
  }
  return { exe, ignore }
}

/** The words an app is started with. It takes its priority itself: an asset build puts back the class the app had when the build began, so one set from outside while a build runs is undone. */
export const appWords = (matchId, priority, data) => ['--priority', priority, '--data', data, ...(matchId ? ['--match', matchId] : [])]

const HOW = { flag: '--data', env: 'IT3D_DATA_DIR', checkout: 'the checkout the exe is in', user: "the user's own folder" }

/**
 * The data folder <exe> would use, found as the app finds it when started in its own folder:
 * { dir, line }, or { error }. The user's own folder is taken only when --data or IT3D_DATA_DIR names
 * it: a build started outside any checkout falls through to it and rebuilds the libraries there.
 */
export function launchData({ exe, flag = null, env = process.env, cwd = process.cwd() }) {
  const home = path.dirname(exe)
  let found
  try { found = dataRootOf({ flag, env, starts: [home] }) } catch (e) { return { error: e.message } }
  // --data is the caller's word, so it is read from the caller's folder; the variable from the app's.
  const dir = path.resolve(found.how === 'flag' ? cwd : home, found.dir)
  if (found.how === 'user') return { error: `${exe} is in no checkout, so it would use the user's own data folder, ${dir}. Nothing was started. Pass --data <folder>: the checkout's data, or that folder by name` }
  return { dir, line: `data: ${dir} (${HOW[found.how]})` }
}

/** Makes the folder <exe> is to be installed in: {}, { line } when it was missing, or { error } naming why it cannot be. */
export function makeHome(exe) {
  const home = path.dirname(exe)
  try {
    return fs.mkdirSync(home, { recursive: true }) ? { line: `made ${home}` } : {}
  } catch (e) {
    return { error: `no folder to install into: ${home} (${e.code}). Nothing was closed` }
  }
}

/** One word of Start-Process's -ArgumentList, which joins its words with spaces and quotes none. */
export const argWord = (w) => (/\s/.test(w) ? `"${w}"` : w)

/** One app of procs.mjs's appsOf, as `launch` names it. */
export const appPhrase = (a) => `PID ${a.pid}  ${a.exe}`

/** Why no app is started beside <apps>, or null when each open one is in <ignore>. */
export function openAppsLine(apps, ignore = []) {
  const open = apps.filter((a) => !ignore.includes(a.pid))
  if (!open.length) return null
  return `an app is already open (${open.map(appPhrase).join('; ')}). Nothing was started. Ask who uses it; --ignore ${open.map((a) => a.pid).join(',')} starts beside it, when its ports are not the ones this app needs`
}
