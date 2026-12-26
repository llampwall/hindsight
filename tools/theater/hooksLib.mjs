// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// hooksLib.mjs — the page hooks a move needs, checked once by the registry before the move runs.
//
// A registry entry that reads a page hook names it in `needsHooks`: a `window.__it3d<X>` object
// ('__it3dPov') or one method of one ('__it3dPlayer.follow'). theater.mjs's dispatch tests every
// needed hook in ONE evaluate (hooksCheckJs) before the move runs, and a missing one exits 6 with
// the hook named (missingHookLine); the drill runs the same check and reports a missing hook as
// `SKIP needs <hook>`, not FAIL. Before this, a build without `__it3dPov` failed `view` by name
// but `pov` and `follow` with "no alive player to follow (eval exit 0: null)", which hid the cause.
//
// Most hooks are installed by a match page (MatchViewScreen and the 3D view), so one missing on a
// page with no match open says that instead of blaming the build. PAGE_WIDE hooks are installed
// on every route; one of those missing always means an older build.
import { isMatchRoute } from './stateLib.mjs'

/** Hooks every route of a current build installs (appState.ts, replayPreferences.ts, lateLinks3d.ts). */
export const PAGE_WIDE = new Set(['__it3dState', '__it3dPrefs', '__it3dLateLinks'])

/** The window object a hook name belongs to: '__it3dPlayer.follow' -> '__it3dPlayer'. */
export const hookRoot = (name) => String(name).split('.')[0]

/** The moves that read or change the scene on the page itself, which a match on its draw thread does not have there. */
const SCENE_ON_PAGE = new Set(['links', 'readycheck', 'pick', 'nodes'])
/** Whether the open match draws on its own thread. */
export const ON_THREAD_JS = '!!window.__it3dDraw'
/**
 * The page expression that evaluates `expr` (one expression) where the scene's code runs: on the
 * page, or in the worker of a match on its draw thread (`DrawClient.evaluate`, a promise).
 */
export const sceneJs = (expr, onThread) => (onThread ? `window.__it3dDraw.evaluate(${JSON.stringify(expr)})` : expr)
/**
 * The FAIL line for a move that cannot reach a scene on its draw thread, or null. `brief`: the move
 * runs as `links --brief`, the note other moves end with (clip runs it as a sub-step). That one is
 * never refused: notes.mjs lateNote prints NOT_CHECKED_LINE for it on a match on its own thread, so
 * the calling move still finishes with exit 0 and says the late-link check was not run.
 */
export function onThreadLine(move, onThread, brief = false) {
  if (!onThread || !SCENE_ON_PAGE.has(move)) return null
  if (brief && move === 'links') return null
  return `the match draws on its own thread, and ${move} reads the scene on the page. Put it there first: eval "localStorage.setItem('it3d.drawThread', '0'); location.reload()", open the match again, and afterwards eval "localStorage.removeItem('it3d.drawThread')"`
}

/**
 * The hooks one run of a move needs: its `needsHooks`, or none when the entry's `hooksFree(argv)`
 * says this form of the move reads no hook (look's `ui:` page crop, on any route).
 */
export function neededHooks(entry, argv) {
  if (typeof entry?.hooksFree === 'function' && entry.hooksFree(argv ?? [])) return []
  return entry?.needsHooks ?? []
}

/** The page expression that answers { miss: [names not on the page], route } in one read. */
export function hooksCheckJs(names) {
  return `(() => {
  const need = ${JSON.stringify([...new Set(names)])}
  const miss = need.filter((p) => { let o = window; for (const k of p.split('.')) { if (o == null) return true; try { o = o[k] } catch (e) { return true } } return o == null })
  const s = window.__it3dState
  return { miss, route: s && typeof s === 'object' ? (s.route ?? null) : null, state: !!s }
})()`
}

/**
 * The one FAIL line for a check's answer, or null when nothing is missing. `answer` is what
 * hooksCheckJs evaluated to: { miss, route, state }.
 */
export function missingHookLine(move, answer) {
  const miss = answer?.miss ?? []
  if (!miss.length) return null
  // A match page, or an added route that shows a match player (stateLib.mjs isMatchRoute).
  const onMatch = isMatchRoute(answer.route)
  const older = miss.filter((h) => onMatch || !answer.state || PAGE_WIDE.has(hookRoot(h)))
  if (older.length) {
    const h = older[0]
    return `this build has no ${h} (needed by ${move}; the build is older than ${h}); package a current build`
  }
  return `no match open (route ${answer.route ?? '-'}): ${move} needs ${miss.join(', ')}, which a match page installs; open an arena match first`
}
