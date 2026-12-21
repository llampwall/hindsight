// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * layersHook.ts — THE REAL LAYER LIST, installed as `window.__it3dLayers` (`layerRegistry.ts` has
 * the shape and the rules). Every entry is one of the page's own switches, read and written
 * through its own store, with the drawer's English label.
 *
 * The core rows, registered here:
 *
 *  - hud:     HUD Opacity (0 draws no HUD: the drawer's slider), score bar, kill feed, nameplate
 *             (the drawer's Overlays section, `useReplayOverlays`), the scoreboard (open: Tab held
 *             or its button, the `scoreboardOpen` page switch);
 *  - overlay: the minimap (also the N key), the team outline and the name tags (Performance);
 *  - aid:     every analysis aid (`AIDS3D_ORDER`);
 *  - chrome:  the playback meter (the ` key), the page chrome (on: shown; off is "UI hidden",
 *             the top strip and the transport hidden, the `uiHidden` page switch) and the
 *             timeline row (the `timelineShown` page switch);
 *  - post:    bloom, level bloom, UI bloom, level grade, level exposure, level haze, volumetric
 *             light, ambient occlusion, antialiasing.
 *
 * A feature module adds its own rows with `registerLayers` (the seam): this file never imports a
 * feature module, so the core list stands alone.
 *
 * NOT HERE, with the reason: the map's objects (weapon pads, vehicles, objectives, flags: the
 * match itself, not drawn on top of it).
 *
 * Read by tools only, never by the app.
 */
import { SCENE3D_TEXT } from '../i18n/scene3dText'
import { HUD_OPACITY_DEFAULT, HUD_OPACITY_KEY, isHudOpacity } from '../model/hudOpacity'
import { scoreboardOpen, timelineShown, uiHidden } from '../model/pageSwitch'
import { AIDS3D_DEFAULT, AIDS3D_ORDER } from '../scene3d/aids3d'
import { LOOK3D_DEFAULT } from '../scene3d/look3d'
import { PERF_DRAWER_KEYS } from '../scene3d/perfToggles3d'
import { haloPreference, persistPreference, resetPreference, storedPreferenceOf } from '../settings/replayPreferences'
import { AIDS3D_KEYS } from '../settings/useReplay3dAids'
import { BLOOM_KEY, LEVEL_BLOOM_KEY, LEVEL_EXPOSURE_KEY, LEVEL_GRADE_KEY, LEVEL_HAZE_KEY, OCCLUSION_KEY, VOLUMETRIC_KEY } from '../settings/useReplay3dLook'
import { METER_KEY } from '../settings/useReplay3dMeter'
import { UI_BLOOM_DEFAULT, UI_BLOOM_KEY } from '../settings/useReplay3dUiBloom'
import { KILL_FEED_KEY, NAMEPLATE_KEY, SCORE_BAR_KEY } from '../settings/useReplayOverlays'
import { CORE_LAYER_GROUPS, createLayerRegistry, flagLayer, LAYER_GROUPS, levelLayer, switchLayer, type Layer, type LayerGroupInfo, type LayersHook, type PrefStore } from './layerRegistry'
import { MINIMAP_KEY } from './useMinimap3d'

const PREFS: PrefStore = { stored: storedPreferenceOf, halo: haloPreference, write: persistPreference, reset: resetPreference }

/** camelCase -> kebab-case (`shotLines` -> `shot-lines`). */
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

/** The core layers, in list order (group by group). */
export function pageLayers(prefs: PrefStore = PREFS): Layer[] {
  const t = SCENE3D_TEXT.en
  const flag = (name: string, label: string, group: Layer['group'], key: string, fallback: boolean) => flagLayer(prefs, { name, label, group, key, fallback })
  return [
    levelLayer(prefs, { name: 'hud', label: 'HUD', group: 'hud', key: HUD_OPACITY_KEY, fallback: HUD_OPACITY_DEFAULT, valid: isHudOpacity, onValue: HUD_OPACITY_DEFAULT }),
    flag('score-bar', 'Score bar', 'hud', SCORE_BAR_KEY, true),
    flag('kill-feed', 'Kill feed', 'hud', KILL_FEED_KEY, true),
    flag('nameplate', 'Nameplate', 'hud', NAMEPLATE_KEY, true),
    switchLayer({ name: 'scoreboard', label: 'Scoreboard', group: 'hud', get: scoreboardOpen.get, set: scoreboardOpen.set, default: () => scoreboardOpen.initial }),
    flag('minimap', 'Minimap', 'overlay', MINIMAP_KEY, true),
    flag('team-outline', t.perf.outline.label, 'overlay', PERF_DRAWER_KEYS.outline, true),
    flag('name-tags', t.perf.labels.label, 'overlay', PERF_DRAWER_KEYS.labels, true),
    ...AIDS3D_ORDER.map((k) => flag(kebab(k), t.aids[k].label, 'aid', AIDS3D_KEYS[k], AIDS3D_DEFAULT[k])),
    flag('playback-meter', t.lookPlaybackFps, 'chrome', METER_KEY, false),
    switchLayer({ name: 'page-chrome', label: 'Page chrome (header, buttons, timeline)', group: 'chrome', get: () => !uiHidden.get(), set: (on) => uiHidden.set(!on), default: () => !uiHidden.initial }),
    switchLayer({ name: 'timeline', label: 'Timeline', group: 'chrome', get: timelineShown.get, set: timelineShown.set, default: () => timelineShown.initial }),
    flag('bloom', t.lookBloom, 'post', BLOOM_KEY, LOOK3D_DEFAULT.bloom),
    flag('level-bloom', t.lookLevelBloom, 'post', LEVEL_BLOOM_KEY, LOOK3D_DEFAULT.levelBloom ?? false),
    flag('ui-bloom', t.lookUiBloom, 'post', UI_BLOOM_KEY, UI_BLOOM_DEFAULT),
    flag('level-grade', t.lookLevelGrade, 'post', LEVEL_GRADE_KEY, LOOK3D_DEFAULT.levelGrade ?? false),
    flag('level-exposure', t.lookLevelExposure, 'post', LEVEL_EXPOSURE_KEY, LOOK3D_DEFAULT.levelExposure ?? false),
    flag('level-haze', t.lookLevelHaze, 'post', LEVEL_HAZE_KEY, LOOK3D_DEFAULT.levelHaze ?? false),
    flag('volumetric-light', t.lookVolumetricLight, 'post', VOLUMETRIC_KEY, LOOK3D_DEFAULT.volumetricLight ?? false),
    flag('ambient-occlusion', t.lookOcclusion, 'post', OCCLUSION_KEY, LOOK3D_DEFAULT.ambientOcclusion),
    flag('antialiasing', t.perf.smaa.label, 'post', PERF_DRAWER_KEYS.smaa, true),
  ]
}

/** A feature module's rows: built from the same preference store the core rows use, on each install. */
export type LayerSource = (prefs: PrefStore) => readonly Layer[]

/** A registered source and the group it brought, when it brought one. */
export interface RegisteredSource {
  rows: LayerSource
  group?: LayerGroupInfo
}

const sources: RegisteredSource[] = []
/** The installed hook (null when none is installed), rebuilt when a source registers or leaves. */
let installed: LayersHook | null = null

const asRegistered = (s: LayerSource | RegisteredSource): RegisteredSource => (typeof s === 'function' ? { rows: s } : s)

/** Every row: the core rows, then each registered source's rows in registration order. */
export function allLayers(prefs: PrefStore = PREFS, from: readonly (LayerSource | RegisteredSource)[] = sources): Layer[] {
  return [...pageLayers(prefs), ...from.flatMap((s) => asRegistered(s).rows(prefs))]
}

/** Every group: the core groups, then each group a source brought, once each, in registration order. */
export function allGroups(from: readonly (LayerSource | RegisteredSource)[] = sources): LayerGroupInfo[] {
  const out = [...CORE_LAYER_GROUPS]
  for (const s of from) {
    const g = asRegistered(s).group
    if (g && !out.some((x) => x.name === g.name)) out.push(g)
  }
  return out
}

/**
 * registerLayers: THE SEAM a feature module adds its own layer rows through, so this file (and
 * the core list) never imports a feature.
 *
 * A feature module calls it once, at module load, beside the store its rows read:
 *
 *     import { registerLayers } from '../ui/layersHook'
 *     import { flagLayer, switchLayer } from '../ui/layerRegistry'
 *
 *     registerLayers((prefs) => [
 *       // A persisted switch: the drawer's key, read and written through `prefs`.
 *       flagLayer(prefs, { name: 'my-aid', label: 'My aid', group: 'aid', key: MY_AID_KEY, fallback: false }),
 *       // An in-memory switch (`model/pageSwitch.ts` or the module's own store), with `onNeeds`
 *       // when it can only draw while something is open.
 *       switchLayer({ name: 'my-card', label: 'My card', group: 'overlay', get, set, default: () => false, onNeeds: 'what must be open' }),
 *     ])
 *
 * A feature whose rows are a group of their own brings the group with them, its kebab-case name
 * and the title the tools print:
 *
 *     registerLayers((prefs) => [flagLayer(prefs, { name: 'my-row', label: 'My row', group: 'my-group', key, fallback: false })],
 *       { name: 'my-group', title: 'My group' })
 *
 * Rules: every row goes through the store the UI writes (never a second copy of state); a name is
 * unique across the core rows and every source (the registry throws on a repeat); the group is a
 * core group (`CORE_LAYER_GROUPS`) or one a source brought, and a source's own group never reuses
 * a core group's name (throws). A source registered after the hook is installed rebuilds it at
 * once, keeping a held `clean` snapshot. Returns the unregister (tests; a module that unloads).
 */
export function registerLayers(source: LayerSource, group?: LayerGroupInfo): () => void {
  if (group) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(group.name)) throw new Error(`layer group ${group.name}: the name is kebab-case`)
    if (LAYER_GROUPS.includes(group.name)) throw new Error(`layer group ${group.name} is a core group: register rows into it without a group`)
    if (!group.title.trim()) throw new Error(`layer group ${group.name} needs a title`)
  }
  const entry: RegisteredSource = group ? { rows: source, group } : { rows: source }
  sources.push(entry)
  reinstall()
  return () => {
    const i = sources.indexOf(entry)
    if (i >= 0) sources.splice(i, 1)
    reinstall()
  }
}

/** Rebuilds the installed hook over the current sources, carrying a held `clean` snapshot over. */
function reinstall(): void {
  if (!installed || typeof window === 'undefined') return
  const prev = installed
  const hook = createLayerRegistry(allLayers(), allGroups())
  hook.cleanSnapshot = prev.cleanSnapshot
  hook.cleanStates = prev.cleanStates
  installed = hook
  if (window.__it3dLayers === prev) window.__it3dLayers = hook
}

declare global {
  interface Window {
    __it3dLayers?: LayersHook
  }
}

/** installLayersHook: publishes `window.__it3dLayers` (the core rows and every registered source's); returns the uninstall. */
export function installLayersHook(): () => void {
  if (typeof window === 'undefined') return () => {}
  const hook = createLayerRegistry(allLayers(), allGroups())
  installed = hook
  window.__it3dLayers = hook
  return () => {
    if (window.__it3dLayers === installed) delete window.__it3dLayers
    installed = null
  }
}
