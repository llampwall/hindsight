// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// launchLib.mjs — the pure parts of `launch [<exe>] [--ignore <pid>[,<pid>]]`: its words, and what it
// says about the apps already open. The launch itself is theater.mjs's launchApp, which `install`
// uses too. launchLib.test.mjs covers this file.

/** The words after `launch` as { exe: string | null, ignore: [pid] }, or { error }. */
export function launchArgs(argv) {
  const usage = 'launch [<exe>] [--ignore <pid>[,<pid>]] [--match <matchId>]'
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
export const appWords = (matchId, priority) => ['--priority', priority, ...(matchId ? ['--match', matchId] : [])]

/** One app of procs.mjs's appsOf, as `launch` names it. */
export const appPhrase = (a) => `PID ${a.pid}  ${a.exe}`

/** Why no app is started beside <apps>, or null when each open one is in <ignore>. */
export function openAppsLine(apps, ignore = []) {
  const open = apps.filter((a) => !ignore.includes(a.pid))
  if (!open.length) return null
  return `an app is already open (${open.map(appPhrase).join('; ')}). Nothing was started. Ask who uses it; --ignore ${open.map((a) => a.pid).join(',')} starts beside it, when its ports are not the ones this app needs`
}
