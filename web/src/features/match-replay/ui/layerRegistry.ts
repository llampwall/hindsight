// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * layerRegistry.ts — ONE LIST OF WHAT THE 3D VIEW DRAWS ON TOP OF THE MATCH PICTURE, for tools
 * (`window.__it3dLayers`, `theater.mjs layers | layer | clean | defaults layers | --with`).
 *
 * A layer is a switch a viewer has somewhere in the page (the drawer's Overlays, Analysis aids,
 * 3D view and Performance sections, a feature's own switch): a stable kebab-case `name`, the
 * drawer's `label`, a `group`, and `get`/`set` that go through THE SAME STORE the UI writes
 * (`persistPreference` for the persisted switches, a feature module's own store for its rows). There is no
 * second copy of any state here: a layer is a view onto its own store, so the drawer and the
 * tools always agree.
 *
 * Core groups: `hud` (the HUD and its parts), `overlay` (drawn over the picture: minimap, name
 * tags, team outline), `aid` (the analysis aids), `chrome` (page furniture around the view: the
 * playback meter, the page chrome, the timeline), `post` (the look's post passes: bloom, grade, AO,
 * SMAA). A feature module that needs a group of its own brings it with its rows
 * (`registerLayers(source, { name, title })`, layersHook.ts); a row whose group is neither a core
 * group nor a registered one is refused. Some switches are not stored preferences but in-memory
 * page switches (`switchLayer`: the scoreboard, the page chrome, the timeline).
 * `clean` turns off every group but `post`.
 *
 * Pure: the stores come in as functions (`PrefStore`, a switch's get/set), so the vitest test drives it
 * with fakes. `layersHook.ts` builds the real list, takes each feature module's rows (`registerLayers`)
 * and installs it.
 */

/** The groups the core rows use. */
export type CoreLayerGroup = 'hud' | 'overlay' | 'aid' | 'chrome' | 'post'

/** A core group, or one a feature module registered with its rows (kebab-case). */
export type LayerGroup = CoreLayerGroup | (string & {})

/** A group as the tools list it: its name and a title. */
export interface LayerGroupInfo {
  name: string
  title: string
}

export const CORE_LAYER_GROUPS: readonly LayerGroupInfo[] = [
  { name: 'hud', title: 'HUD' },
  { name: 'overlay', title: 'Overlays' },
  { name: 'aid', title: 'Analysis aids' },
  { name: 'chrome', title: 'Page chrome' },
  { name: 'post', title: 'Post passes' },
]

export const LAYER_GROUPS: readonly string[] = CORE_LAYER_GROUPS.map((g) => g.name)

export interface Layer {
  name: string
  label: string
  group: LayerGroup
  get(): boolean
  set(on: boolean): void
  /** The state a reset returns to (the player's Halo setting when there is one, else the app's). */
  readonly default: boolean
  /** The layer back to its default, through its own store (a preference reset). */
  reset(): void
  /** The layer's whole raw state (a stored value, a feature's own state), for snapshot and restore. */
  save(): unknown
  load(saved: unknown): void
  /** Why `set(true)` cannot hold, when it cannot (a feature's row that needs something open first). */
  onNeeds?: string
}

/** The preference store as the layers need it (`replayPreferences.ts`). */
export interface PrefStore {
  /** The value the user stored, null when none. */
  stored(key: string): string | null
  /** The player's Halo setting, null when none. */
  halo(key: string): string | null
  /** The drawer's write (`persistPreference`): stores and notifies the key's readers. */
  write(key: string, value: string): void
  /** The drawer's reset (`resetPreference`). */
  reset(key: string): void
}

function prefLayerBase(store: PrefStore, key: string) {
  return {
    reset: () => store.reset(key),
    save: () => store.stored(key),
    load: (saved: unknown) => (typeof saved === 'string' ? store.write(key, saved) : store.reset(key)),
  }
}

/**
 * A persisted on/off switch (`usePersistedFlag`): read as `readStoredFlag` reads it (stored, else
 * the Halo value, else `fallback`; "true" is on), written as the drawer's toggle writes it.
 */
export function flagLayer(store: PrefStore, spec: { name: string; label: string; group: LayerGroup; key: string; fallback: boolean }): Layer {
  const { key, fallback } = spec
  const raw = () => store.stored(key) ?? store.halo(key)
  return {
    name: spec.name,
    label: spec.label,
    group: spec.group,
    get: () => { const r = raw(); return r === null ? fallback : r === 'true' },
    set: (on) => store.write(key, String(on)),
    get default() { const h = store.halo(key); return h === null ? fallback : h === 'true' },
    ...prefLayerBase(store, key),
  }
}

/**
 * A persisted number whose zero hides the layer (HUD Opacity: 0 draws no HUD). On is any value
 * above zero; off writes 0; on from 0 goes back to the default (a reset) when the default is above
 * zero, else to `onValue`.
 */
export function levelLayer(store: PrefStore, spec: { name: string; label: string; group: LayerGroup; key: string; fallback: number; valid: (v: number) => boolean; onValue: number }): Layer {
  const { key, fallback, valid } = spec
  const num = (r: string | null) => { if (r === null) return fallback; const v = Number(r); return Number.isFinite(v) && valid(v) ? v : fallback }
  const defaultValue = () => num(store.halo(key))
  return {
    name: spec.name,
    label: spec.label,
    group: spec.group,
    get: () => num(store.stored(key) ?? store.halo(key)) > 0,
    set: (on) => {
      if (!on) { store.write(key, '0'); return }
      if (num(store.stored(key) ?? store.halo(key)) > 0) return
      if (defaultValue() > 0) store.reset(key)
      else store.write(key, String(spec.onValue))
    },
    get default() { return defaultValue() > 0 },
    ...prefLayerBase(store, key),
  }
}

/**
 * A layer over an in-memory switch of the page (`model/pageSwitch.ts`, or a feature module's own
 * switch): `get` is whether it draws now, `set` writes the switch. `default` can depend on the
 * page (a row that draws only while something is open is on by default only then). `save`/`load`
 * keep the switch's raw state, not `get`: a layer that cannot draw now (its subject not open) must
 * not be saved off and put back off.
 */
export function switchLayer(spec: {
  name: string
  label: string
  group: LayerGroup
  get(): boolean
  set(on: boolean): void
  default: () => boolean
  /** The switch's raw state and its write, when it differs from `get` (default: get/set). */
  raw?: { get(): boolean; set(on: boolean): void; initial: boolean }
  onNeeds?: string
}): Layer {
  const raw = spec.raw ?? null
  return {
    name: spec.name,
    label: spec.label,
    group: spec.group,
    get: spec.get,
    set: spec.set,
    get default() { return spec.default() },
    reset: () => (raw ? raw.set(raw.initial) : spec.set(spec.default())),
    save: () => (raw ? raw.get() : spec.get()),
    load: (saved) => {
      if (typeof saved !== 'boolean') return
      if (raw) raw.set(saved)
      else spec.set(saved)
    },
    ...(spec.onNeeds ? { onNeeds: spec.onNeeds } : {}),
  }
}

export interface LayerRow {
  name: string
  label: string
  group: LayerGroup
  on: boolean
  default: boolean
  /** Why it cannot be turned on now, when it can need something (a player, something open). */
  onNeeds?: string
}

/** A snapshot: every layer's raw saved state, by name. */
export type LayerSnapshot = Record<string, unknown>

export interface LayersHook {
  list(): LayerRow[]
  /** Every group in list order: the core groups, then each registered one. */
  groups(): LayerGroupInfo[]
  /** Sets one layer; returns its state read back. Throws on an unknown name. */
  set(name: string, on: boolean): boolean
  /** Every layer back to its default; returns the ones that changed. */
  defaults(group?: LayerGroup): { name: string; from: boolean; to: boolean }[]
  snapshot(): LayerSnapshot
  /** Puts a snapshot back; returns every layer's state after. */
  restore(snap: LayerSnapshot): Record<string, boolean>
  /** Every non-post layer off (the picture only); the snapshot taken first is kept in `cleanSnapshot`. Returns what it turned off. */
  clean(): { off: string[]; stillOn: string[] }
  /** Puts `cleanSnapshot` back and forgets it; null when no clean is held. */
  cleanRestore(): Record<string, boolean> | null
  cleanSnapshot: LayerSnapshot | null
  /** Every layer's state when `cleanSnapshot` was taken (what `cleanRestore` must read back). */
  cleanStates: Record<string, boolean> | null
}

/**
 * The registry over `layers` and their `groups` (default: the core groups). Names must be unique
 * and each layer's group one of `groups` (throws otherwise).
 */
export function createLayerRegistry(layers: readonly Layer[], groups: readonly LayerGroupInfo[] = CORE_LAYER_GROUPS): LayersHook {
  const groupNames = new Set(groups.map((g) => g.name))
  const byName = new Map<string, Layer>()
  for (const l of layers) {
    if (byName.has(l.name)) throw new Error(`layer name ${l.name} is used twice`)
    if (!groupNames.has(l.group)) throw new Error(`layer ${l.name} has group ${l.group}, which is neither a core group nor registered with its source; have: ${[...groupNames].join(', ')}`)
    byName.set(l.name, l)
  }
  const one = (name: string) => {
    const l = byName.get(name)
    if (!l) throw new Error(`no layer ${name}; have: ${[...byName.keys()].join(', ')}`)
    return l
  }
  const states = () => Object.fromEntries(layers.map((l) => [l.name, l.get()]))
  const hook: LayersHook = {
    list: () => layers.map((l) => ({ name: l.name, label: l.label, group: l.group, on: l.get(), default: l.default, ...(l.onNeeds ? { onNeeds: l.onNeeds } : {}) })),
    groups: () => groups.map((g) => ({ ...g })),
    set: (name, on) => { const l = one(name); l.set(on); return l.get() },
    defaults: (group) => {
      const out: { name: string; from: boolean; to: boolean }[] = []
      for (const l of layers) {
        if (group && l.group !== group) continue
        const from = l.get()
        l.reset()
        const to = l.get()
        if (from !== to) out.push({ name: l.name, from, to })
      }
      return out
    },
    snapshot: () => Object.fromEntries(layers.map((l) => [l.name, l.save()])),
    restore: (snap) => {
      for (const l of layers) if (Object.prototype.hasOwnProperty.call(snap, l.name)) l.load(snap[l.name])
      return states()
    },
    clean: () => {
      if (hook.cleanSnapshot === null) {
        hook.cleanSnapshot = hook.snapshot()
        hook.cleanStates = states()
      }
      const off: string[] = []
      for (const l of layers) {
        if (l.group === 'post' || !l.get()) continue
        l.set(false)
        off.push(l.name)
      }
      return { off, stillOn: layers.filter((l) => l.group !== 'post' && l.get()).map((l) => l.name) }
    },
    cleanRestore: () => {
      const snap = hook.cleanSnapshot
      if (snap === null) return null
      hook.cleanSnapshot = null
      hook.cleanStates = null
      return hook.restore(snap)
    },
    cleanSnapshot: null,
    cleanStates: null,
  }
  return hook
}
