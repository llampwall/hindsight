// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// The install move's guard: an install whose source is the installed exe itself (or its `~` backup)
// moves the app aside and then has nothing to copy back, losing the app's exe. Pure: strings and
// node:path only, no file-system call.
import path from 'node:path'

/** <p> resolved against <cwd> as a Windows path, case folded and with one kind of slash. */
const key = (p, cwd) => path.win32.resolve(cwd.replace(/\//g, '\\'), p.replace(/\//g, '\\')).toLowerCase()

/**
 * Null when `install <exePath>` onto <distPath> may go ahead, else a one-line reason. Refuses an empty
 * source, a source that is the dist file and a source that is the dist file's `~` backup.
 */
export function installRefusal(exePath, distPath, cwd) {
  if (!exePath || !String(exePath).trim()) return 'no source exe was named'
  if (!distPath || !String(distPath).trim()) return 'no installed exe (dist) was named'
  const src = key(String(exePath), cwd)
  const dist = key(String(distPath), cwd)
  if (src === dist) return `the source ${exePath} is the installed exe ${distPath} itself; install a different build`
  if (src === `${dist}~`) return `the source ${exePath} is the installed exe's backup ${distPath}~, which the install replaces; copy it elsewhere first`
  return null
}
