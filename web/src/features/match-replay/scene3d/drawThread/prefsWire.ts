// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * prefsWire.ts — THE PAGE'S SETTINGS, KEPT CURRENT ON THE DRAW THREAD.
 *
 * The scene reads the replay preferences (the drawer's switches, Sharpening, screen effects) through
 * `replayPreferences`, and several of its readers keep the value and listen for changes instead of
 * reading storage each frame (`perfToggles3d`'s drawer knobs). On the draw thread that module is the
 * worker's own copy over a copy of the page's storage. The page sends the whole storage when a match
 * opens, then every write as it is made (`forwardPreferences`); the worker writes each change into its
 * copy and tells its readers (`takeStoredPage`), so a drawer switch takes effect the same frame it does
 * when the scene draws on the page. The worker never writes back: what the scene stores stays there.
 */
import { applyNavpointOpacity, isNavpointOpacity, NAVPOINT_OPACITY_DEFAULT, NAVPOINT_OPACITY_KEY } from '../../model/navpointOpacity'
import {
  announcePreference,
  applyHaloDefaults,
  readStoredNumber,
  subscribePreference,
  subscribePreferenceWrites,
  subscribeReset,
} from '../../settings/replayPreferences'

/** The settings part of what the page sends of itself (`PageState`). */
export interface StoredPage {
  /** The page's whole `localStorage`, copied: what was not in it is removed. */
  storage?: Record<string, string>
  /** Keys written since, by value (null: removed). */
  stored?: Record<string, string | null>
  /** The player's Halo settings, by preference key (`applyHaloDefaults`). */
  halo?: Record<string, string>
}

/** The storage calls this needs (the worker's copy, or the page's own in a test). */
export interface StorageLike {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** forwardPreferences sends every preference write on the page; returns the unsubscribe. */
export function forwardPreferences(send: (page: StoredPage) => void): () => void {
  return subscribePreferenceWrites((write) => {
    send('halo' in write ? { halo: write.halo } : { stored: { [write.key]: write.value } })
  })
}

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/**
 * takeStoredPage writes what the page sent into this thread's storage copy, then tells this thread's
 * readers of each key whose value changed, as the page's own writer told the page's.
 */
export function takeStoredPage(into: StorageLike, page: StoredPage): void {
  const changed = new Map<string, string | null>()
  if (page.storage) {
    const before = new Map<string, string>()
    for (let i = 0; i < into.length; i++) {
      const k = into.key(i)
      if (k !== null) before.set(k, into.getItem(k) ?? '')
    }
    for (const k of before.keys()) {
      if (!own(page.storage, k)) { into.removeItem(k); changed.set(k, null) }
    }
    for (const [k, v] of Object.entries(page.storage)) {
      if (before.get(k) !== v) { into.setItem(k, v); changed.set(k, v) }
    }
  }
  for (const [k, v] of Object.entries(page.stored ?? {})) {
    if (into.getItem(k) === v) continue
    if (v === null) into.removeItem(k)
    else into.setItem(k, v)
    changed.set(k, v)
  }
  if (page.halo) applyHaloDefaults(new Map(Object.entries(page.halo)))
  for (const [k, v] of changed) announcePreference(k, v)
}

/** followNavpointOpacity: the markers at the stored HUD Marker Opacity from now on, as the drawer's hook has them on the page. */
export function followNavpointOpacity(): void {
  const apply = () => applyNavpointOpacity(readStoredNumber(NAVPOINT_OPACITY_KEY, NAVPOINT_OPACITY_DEFAULT, isNavpointOpacity))
  apply()
  subscribePreference(NAVPOINT_OPACITY_KEY, apply)
  subscribeReset(NAVPOINT_OPACITY_KEY, apply)
}
