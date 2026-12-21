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
