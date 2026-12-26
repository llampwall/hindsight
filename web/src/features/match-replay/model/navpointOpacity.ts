// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * navpointOpacity.ts — the game's HUD Marker Opacity setting.
 *
 * The setting (CONFIRMED, Library docs/research/player-settings.md): `navpoint_opacity` in the MP
 * settings file (SpecControlMPSettings.json), menu label "HUD Marker Opacity", 0..100, game default
 * 100; the exe names the object `NavPointOpacity`. Which CUI property consumes it is NOT FOUND.
 *
 * Scope (INFERRED from the name NavPointOpacity): it multiplies the opacity of every navpoint layer,
 * the ping markers (`pingMarkers3d`), the pad navpoint markers (`padNavpointMarkers3d`) and the
 * objective navpoints (`objectiveNavpoints3d`). Not the player name tags and not the HUD.
 *
 * The viewer's default is 70 (Jordan's decision, 2026-12-09), not the game's 100. The setting is
 * stored in the game's own 0..100 and shown as 0 to 1.0.
 *
 * How it applies: one document-level CSS token, `--replay-navpoint-opacity` (setting / 100), that
 * each marker's outer element reads as its CSS opacity (`navpointOpacityCss`), multiplied into any
 * fade the layer writes there. A change of the setting is one token write, live, with no reload
 * and no new shader program. Markers drawn without HTML (in the picture, `labelPaint3d`, and in the
 * video export) read the same factor (`navpointOpacityFactor`) into each mark's `opacity`.
 */

export const NAVPOINT_OPACITY_MIN = 0
export const NAVPOINT_OPACITY_MAX = 100
/** The game's registered default (100). */
export const NAVPOINT_OPACITY_GAME_DEFAULT = 100
/** The viewer's default (Jordan's, 2026-12-09): 70, shown as 0.7. */
export const NAVPOINT_OPACITY_DEFAULT = 70
export const NAVPOINT_OPACITY_STEP = 5
/** The viewer's persisted HUD Marker Opacity setting (`useReplay3dNavpointOpacity`). */
export const NAVPOINT_OPACITY_KEY = 'replay-3d-navpoint-opacity'
/** The document token each marker's outer element reads (`navpointOpacityCss`). */
export const NAVPOINT_OPACITY_TOKEN = '--replay-navpoint-opacity'

/** isNavpointOpacity: a valid HUD Marker Opacity setting (0 to 100). */
export function isNavpointOpacity(value: number): boolean {
  return Number.isFinite(value) && value >= NAVPOINT_OPACITY_MIN && value <= NAVPOINT_OPACITY_MAX
}

/** navpointOpacityOf: the setting's factor, setting / 100 (the default's for an invalid value). */
export function navpointOpacityOf(setting: number): number {
  return (isNavpointOpacity(setting) ? setting : NAVPOINT_OPACITY_DEFAULT) / 100
}

/** navpointOpacityLabel: the setting as the drawer shows it, 0 to 1.0 ("0.7"). */
export function navpointOpacityLabel(setting: number): string {
  return navpointOpacityOf(setting).toFixed(2).replace(/0$/, '')
}

// The one read of the setting the layers' export paint shares (`useReplay3dNavpointOpacity` writes it).
let currentSetting = NAVPOINT_OPACITY_DEFAULT

/** applyNavpointOpacity: the setting the markers now draw at, written to the document token. */
export function applyNavpointOpacity(setting: number): void {
  if (!isNavpointOpacity(setting)) return
  currentSetting = setting
  if (typeof document !== 'undefined') document.documentElement.style.setProperty(NAVPOINT_OPACITY_TOKEN, String(setting / 100))
}

/** navpointOpacityFactor: the factor the markers draw at now, where they are no HTML. */
export function navpointOpacityFactor(): number {
  return navpointOpacityOf(currentSetting)
}

/**
 * navpointOpacityCss: a marker's outer element's CSS opacity, the setting's token times the layer's
 * own fade (`fade` 0 to 1, 1 when the layer writes none).
 */
export function navpointOpacityCss(fade = 1): string {
  const token = `var(${NAVPOINT_OPACITY_TOKEN}, ${NAVPOINT_OPACITY_DEFAULT / 100})`
  return fade >= 1 ? token : `calc(${token} * ${Math.max(0, fade).toFixed(3)})`
}
