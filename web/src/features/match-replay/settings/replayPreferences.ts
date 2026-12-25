// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * replayPreferences.ts — THE ONLY PLACE that touches localStorage for the replay
 * preferences. Pattern BORN in useReplaySound (sound: muted/volume): simple key, read under
 * a try — private browsing or refused storage degrades silently to the default value, never
 * a displayed error nor a crash.
 *
 * CENTRALIZED HERE (CLAUDE.md rule 6, "centralize on the 3rd copy"): the settings drawer
 * (user decision of 08/16) adds to the persisted sound the layers, the speed and the
 * category filter — four to six keys that share EXACTLY this pattern. useReplaySound and
 * useReplaySettings both import it rather than each copying it a third time on their own
 * side.
 */
import { DEFAULT_EXPORT_FORMAT_ID, EXPORT_FORMAT_IDS, type ExportFormatId } from '../export/exportFormats'

/**
 * THE PLAYER'S OWN HALO SETTINGS (2026-12-01): when the game's settings files are on this PC, the
 * server serves the values the viewer maps (`haloSettings.ts`, GET /api/halo-settings) and they
 * land here, by preference key, as that preference's DEFAULT: a value the user set in the drawer
 * (a stored key) still wins, and a reset falls back to the Halo value before the app's own.
 * Every reader below takes them through `rawPreference`, so no hook needs to know about them.
 */
const haloDefaults = new Map<string, string>()

/**
 * MEASURING ON THE APP'S OWN DEFAULTS (docs/FRAME-RATE.md; Jordan, 2026-12-19, after two rounds
 * measured with his Halo files' UI Bloom off): `node tools/theater.mjs defaults on` sets the session
 * flag below and reloads; for that page session the player's Halo settings are not applied, so every
 * reader sees the app's own default where nothing is stored. A session flag: a restart of the app
 * is always back on the player's settings. Nothing in the app sets it.
 */
export const APP_DEFAULTS_FLAG = 'it3d.appDefaults'
const appDefaultsOnly = ((): boolean => {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(APP_DEFAULTS_FLAG) === '1'
  } catch {
    return false
  }
})()

/**
 * The player's stored settings while `defaults on` has them cleared (JSON of every `replay-` key).
 * A page that starts without the session flag (the app restarted, `defaults off`) puts them back
 * here, so a measurement never leaves the player on the app's defaults.
 */
export const PREFS_BACKUP_KEY = 'it3d.prefsBackup'
if (!appDefaultsOnly) {
  try {
    const backup = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_BACKUP_KEY) : null
    if (backup !== null) {
      const saved = JSON.parse(backup) as Record<string, string>
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i)
        if (k && k.startsWith('replay-')) localStorage.removeItem(k)
      }
      for (const [k, v] of Object.entries(saved)) if (k.startsWith('replay-') && typeof v === 'string') localStorage.setItem(k, v)
      localStorage.removeItem(PREFS_BACKUP_KEY)
    }
  } catch { /* storage refused or a bad backup: leave storage as it is */ }
}

/** How long after a tool's own click or key a change still counts as the tool's (the browser's user activation lasts about 5 s). */
const TOOL_INPUT_MS = 6000

/** Whether the change being made now comes from the person at the app: in one of their clicks or keys, or just after one, and not a tool's. */
function madeByHand(): boolean {
  if (typeof window === 'undefined') return false
  const tool = window.__it3dToolInput
  if (tool !== undefined && performance.now() - tool < TOOL_INPUT_MS) return false
  return window.event?.isTrusted === true || navigator.userActivation?.isActive === true
}

/**
 * While the player's settings are set aside (`PREFS_BACKUP_KEY`), a setting they change by hand goes
 * into the backup too (null: a reset), so it survives the restore. A tool's change does not: a script
 * that switches a layer off for a picture must not leave it off for the player.
 */
function keepInBackup(key: string, value: string | null): void {
  if (!key.startsWith('replay-') || !madeByHand()) return
  try {
    const backup = localStorage.getItem(PREFS_BACKUP_KEY)
    if (backup === null) return
    const saved = JSON.parse(backup) as Record<string, string>
    if (value === null) delete saved[key]
    else saved[key] = value
    localStorage.setItem(PREFS_BACKUP_KEY, JSON.stringify(saved))
  } catch { /* storage refused or a bad backup: the change holds for the session */ }
}

/** Every stored `replay-` preference (the player's own settings), by key. */
function storedPreferences(): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith('replay-')) out[k] = localStorage.getItem(k) ?? ''
    }
  } catch { /* storage refused: nothing stored */ }
  return out
}

/** The value the user stored for `key`, null when none (or storage unavailable). */
function storedPreference(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** The raw value a reader sees: the user's own, else the player's Halo setting, else null. */
function rawPreference(key: string): string | null {
  return storedPreference(key) ?? haloDefaults.get(key) ?? null
}

/** Reads a persisted boolean; absent or storage unavailable -> `fallback`. */
export function readStoredFlag(key: string, fallback: boolean): boolean {
  const raw = rawPreference(key)
  return raw === null ? fallback : raw === 'true'
}

/**
 * Reads a persisted number, accepted only if `isValid` confirms it (bounds or membership in
 * an allowed set — e.g. the speed multipliers); absent, invalid or storage unavailable ->
 * `fallback`.
 */
export function readStoredNumber(
  key: string,
  fallback: number,
  isValid: (value: number) => boolean,
): number {
  const raw = rawPreference(key)
  if (raw === null) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && isValid(value) ? value : fallback
}

/**
 * Reads a persisted CHOICE among a closed set (e.g. the heat map reading: presence or
 * eliminations); absent, out of the list or storage unavailable -> `fallback`.
 *
 * SAME REQUIREMENT AS `readStoredNumber`: a value written by ANOTHER version of the app — or
 * by anyone, `localStorage` is open — must never enter the state. What is not in the list
 * does not exist.
 */
export function readStoredChoice<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
): T {
  const raw = rawPreference(key)
  return raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
}

/**
 * Reads a persisted string, accepted only if `isValid` confirms it (shape check on the way in —
 * a value written by anyone else, or by a removed version, must never enter the state);
 * absent, invalid or storage unavailable -> `fallback`.
 */
export function readStoredString(
  key: string,
  fallback: string,
  isValid: (value: string) => boolean,
): string {
  const raw = rawPreference(key)
  return raw !== null && isValid(raw) ? raw : fallback
}

/**
 * Reads a persisted JSON value (object or list); absent, unreadable or storage unavailable ->
 * null. The caller validates the shape: nothing here guarantees it.
 */
export function readStoredJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? null : (JSON.parse(raw) as unknown)
  } catch {
    return null
  }
}

/**
 * THE SUBSCRIBERS OF A KEY, and why they appeared (2026-08-18, item R3.7).
 *
 * Until now only ONE component read each preference: the hook's local React state was
 * enough. COMPACT CARDS break this assumption — the switch lives in the drawer (under the
 * canvas), the cards live in ANOTHER column of the page. Two `useState`s initialized from the
 * same `localStorage` do not talk to each other: the switch would have moved without the
 * cards changing, until the next reload.
 *
 * THE BROWSER'S `storage` EVENT DOES NOT MEET THIS NEED: it only fires for the OTHER tabs,
 * never for the one that writes. This is the classic trap, and that is why this registry
 * exists rather than a subscription to `window`.
 */
const subscribers = new Map<string, Set<(value: string) => void>>()

/** subscribePreference — listens to a key; returns the function that unsubscribes. */
export function subscribePreference(key: string, fn: (value: string) => void): () => void {
  const set = subscribers.get(key) ?? new Set()
  subscribers.set(key, set)
  set.add(fn)
  return () => set.delete(fn)
}

/** Persists a preference (boolean or number already turned into a string, JSON for a list). */
export function persistPreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage refused (private browsing): the preference does not survive, the setting still works. */
  }
  keepInBackup(key, value)
  // Subscribers are notified EVEN IF storage refused: the setting must work within the
  // session, it is its survival across reload that is lost, not its effect.
  announcePreference(key, value)
  for (const fn of writeListeners) fn({ key, value })
}

/**
 * THE OTHER THREADS' COPY (2026-12-24). The 3D scene draws on a worker (the draw thread), whose
 * storage is a copy of the page's and whose readers are this module's own copy. Every write here
 * (a set, a reset, the player's Halo settings) is told to the write listeners, which the page's end
 * of each open draw session forwards (`prefsWire`); that thread's readers then hear it through
 * `announcePreference`, the same frame the page's own do.
 */
export type PreferenceWrite = { key: string; value: string | null } | { halo: Record<string, string> }
const writeListeners = new Set<(write: PreferenceWrite) => void>()

/** subscribePreferenceWrites — listens to every preference write; returns the unsubscribe. */
export function subscribePreferenceWrites(fn: (write: PreferenceWrite) => void): () => void {
  writeListeners.add(fn)
  return () => writeListeners.delete(fn)
}

/** haloPreferences: the player's Halo settings now applied, by preference key. */
export function haloPreferences(): Record<string, string> {
  return Object.fromEntries(haloDefaults)
}

/**
 * announcePreference tells this module's readers of `key` that its stored value is now `value`
 * (null: removed), as `persistPreference` and `resetPreference` do, without writing it: the draw
 * thread's storage copy already holds what the page wrote.
 */
export function announcePreference(key: string, value: string | null): void {
  if (value !== null) {
    for (const fn of subscribers.get(key) ?? []) fn(value)
  } else {
    for (const fn of resetters.get(key) ?? []) fn()
    // The default a reset returns to is the player's Halo setting when there is one.
    const halo = haloDefaults.get(key)
    if (halo !== undefined) for (const fn of subscribers.get(key) ?? []) fn(halo)
  }
  notifySources()
}

/** The listeners of a key's reset (`resetPreference`): the flag hooks, back to their default. */
const resetters = new Map<string, Set<() => void>>()

/** subscribeReset — listens to a key's reset; returns the function that unsubscribes. */
export function subscribeReset(key: string, fn: () => void): () => void {
  const set = resetters.get(key) ?? new Set()
  resetters.set(key, set)
  set.add(fn)
  return () => set.delete(fn)
}

/** resetPreference forgets a preference: the stored value goes, its readers take their default. */
export function resetPreference(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* storage refused: the readers still take their default. */
  }
  keepInBackup(key, null)
  announcePreference(key, null)
  for (const fn of writeListeners) fn({ key, value: null })
}

/** The listeners of where values come from (`preferenceFromHalo`): the drawer's Halo marks. */
const sourceListeners = new Set<() => void>()

function notifySources(): void {
  for (const fn of sourceListeners) fn()
}

/** subscribePreferenceSource — listens to any change of a value's source; returns the unsubscribe. */
export function subscribePreferenceSource(fn: () => void): () => void {
  sourceListeners.add(fn)
  return () => sourceListeners.delete(fn)
}

/**
 * applyHaloDefaults takes the player's Halo settings, by preference key. A key the user has not
 * set is announced to its readers at once (they validate it as they would a stored value), without
 * being stored: the user's own choice stays the only thing written.
 */
export function applyHaloDefaults(values: ReadonlyMap<string, string>): void {
  if (appDefaultsOnly) return
  for (const [key, value] of values) {
    haloDefaults.set(key, value)
    if (storedPreference(key) === null) for (const fn of subscribers.get(key) ?? []) fn(value)
  }
  notifySources()
  if (writeListeners.size > 0) {
    const halo = haloPreferences()
    for (const fn of writeListeners) fn({ halo })
  }
}

/** preferenceFromHalo: whether `key`'s current value is the player's Halo setting (none stored). */
export function preferenceFromHalo(key: string): boolean {
  return storedPreference(key) === null && haloDefaults.has(key)
}

/** haloPreference: the player's Halo setting for `key` (the default a reset falls back to), null when none. */
export function haloPreference(key: string): string | null {
  return haloDefaults.get(key) ?? null
}

/** storedPreferenceOf: the value the user stored for `key`, null when none (the tools' layer registry). */
export function storedPreferenceOf(key: string): string | null {
  return storedPreference(key)
}

/** clearHaloDefaults: tests only, back to no Halo settings. */
export function clearHaloDefaults(): void {
  haloDefaults.clear()
  notifySources()
}

declare global {
  interface Window {
    /**
     * Live tooling (footage-compare, theater.mjs): a preference set or reset as the drawer does, no
     * reload; and what the readers see (`theater.mjs defaults` checks it before a measurement): the
     * session's app-defaults flag, the Halo settings applied, the stored preferences.
     */
    /** When a tool last pressed a real button or key on the page (performance.now(), tools/theater/cdp.mjs). */
    __it3dToolInput?: number
    __it3dPrefs?: {
      set: (key: string, value: string) => void
      reset: (key: string) => void
      get: (key: string) => string | null
      appDefaultsOnly: boolean
      halo: () => Record<string, string>
      stored: () => Record<string, string>
    }
  }
}
if (typeof window !== 'undefined') {
  window.__it3dPrefs = {
    set: persistPreference,
    reset: resetPreference,
    get: (key) => {
      try { return localStorage.getItem(key) } catch { return null }
    },
    appDefaultsOnly,
    halo: () => Object.fromEntries(haloDefaults),
    stored: storedPreferences,
  }
}

/**
 * THE VIDEO EXPORT FORMAT ("standard video formats" plan, decision D4, 2026-09-16): kept in
 * THIS browser, never server-side. The read is VALIDATED against the catalog
 * (`export/exportFormats.ts`): absent, unknown or written by another version -> 1080p.
 */
export const EXPORT_FORMAT_KEY = 'replay-export-format'

/** The chosen format, or the catalog's default. */
export function readExportFormat(): ExportFormatId {
  return readStoredChoice(EXPORT_FORMAT_KEY, DEFAULT_EXPORT_FORMAT_ID, EXPORT_FORMAT_IDS)
}

/** Remembers the chosen format. Storage refused: the choice holds for the session, without error. */
export function persistExportFormat(id: ExportFormatId): void {
  persistPreference(EXPORT_FORMAT_KEY, id)
}
