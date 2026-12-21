// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// defaultsLib.mjs — the one comparison of the app's stored settings with its defaults, shared by
// the `defaults` move (theater.mjs: its check names every stored setting it allows) and the
// firstplay gate's start note (firstplayLib.mjs startNote). The page side is `replayPreferences`
// (window.__it3dPrefs.stored(): every setting the player has stored; a default is never stored).

/** The settings the measurement defaults pin (`defaults on` stores exactly these). */
export const DEFAULTS_SET = new Set(['replay-3d-resolution', 'replay-3d-fov'])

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