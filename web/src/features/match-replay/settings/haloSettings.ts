// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * haloSettings — the player's own Halo Infinite settings as this viewer's defaults (2026-12-01).
 *
 * When the game's settings files are on this PC, the server serves the keys mapped here
 * (GET /api/halo-settings, `internal/halosettings`, read-only); each becomes the default of its
 * matching viewer setting (`applyHaloDefaults`): a value the user set in the drawer still wins,
 * and the drawer marks a value that came from the Halo settings (`HaloSourceMark`). With no files,
 * nothing changes. The values never leave this page and are never logged.
 *
 * Every value is in the viewer setting's own unit already (both read the game's registrations,
 * infinite-library docs/research/player-settings.md): the field of view in degrees, Sharpening
 * 0..100, HUD Opacity 0..200, the event feed background opacity 0..100. The UI colors are indices
 * into the Disposition Colors lists (`dispositionPalette.ts`, the game's own order), the feed
 * background mode an index into none / yours / all. The readers validate each value as they would
 * a stored one, so an out-of-range value falls back to the viewer's default.
 */
import { serverUrl } from '@/lib/api/client'
import { FEED_BACKGROUND_MODE_KEY, FEED_BACKGROUND_MODES, FEED_BACKGROUND_OPACITY_KEY } from '../model/feedBackground'
import { HUD_OPACITY_KEY } from '../model/hudOpacity'
import { NAVPOINT_OPACITY_KEY } from '../model/navpointOpacity'
import { SCREEN_EFFECTS_EXPOSURE_KEY, SCREEN_EFFECTS_KEY } from '../model/screenEffects'
import { RETICLE_OUTLINE_OPACITY_KEY, RETICLE_OUTLINE_THICKNESS_KEY } from '../model/reticleOutline'
import { SHARPENING_KEY } from '../scene3d/cas3d'
import type { GameAudioSettings } from '../sound/gameAudioSettings'
import { dispositionEntries, observerTeamEntries } from './dispositionPalette'
import { applyHaloDefaults } from './replayPreferences'
import { OBSERVER_TEAM_COLOR_KEYS } from './teamColorRule'
import { FOV_KEY } from './useReplay3dFov'
import { UI_BLOOM_KEY } from './useReplay3dUiBloom'
import { TEAM_COLOR_KEYS } from './useTeamColors'

interface HaloMapping {
  /** The game's key, in SpecControlSettings.json or SpecControlMPSettings.json. */
  halo: string
  /** The viewer preference it sets the default of. */
  key: string
  /** The preference's stored form of the game's value, null when it maps to nothing. */
  convert: (value: number) => string | null
}

const asNumber = (value: number) => String(value)

/** The mapped settings. The server reads exactly these keys (`halosettings.Keys`). */
export const HALO_MAPPINGS: readonly HaloMapping[] = [
  { halo: 'spec_control_field_of_view', key: FOV_KEY, convert: asNumber },
  { halo: 'spec_control_sharpening', key: SHARPENING_KEY, convert: asNumber },
  { halo: 'hud_opacity', key: HUD_OPACITY_KEY, convert: asNumber },
  { halo: 'friendly_ui_color', key: TEAM_COLOR_KEYS.friendly, convert: (i) => dispositionEntries('friendly')[i]?.name ?? null },
  { halo: 'enemy_ui_color', key: TEAM_COLOR_KEYS.enemy, convert: (i) => dispositionEntries('enemy')[i]?.name ?? null },
  // Observer Team 1 / Team 2 Color (main file), indices into the Observer Team list: the fixed team
  // colors of free camera and of a match the user is not in (`teamColorRule.ts`). No picker.
  { halo: 'observer_team_1_color', key: OBSERVER_TEAM_COLOR_KEYS[0], convert: (i) => observerTeamEntries()[i]?.name ?? null },
  { halo: 'observer_team_2_color', key: OBSERVER_TEAM_COLOR_KEYS[1], convert: (i) => observerTeamEntries()[i]?.name ?? null },
  { halo: 'event_feed_background_mode', key: FEED_BACKGROUND_MODE_KEY, convert: (i) => FEED_BACKGROUND_MODES[i] ?? null },
  { halo: 'event_feed_background_opacity', key: FEED_BACKGROUND_OPACITY_KEY, convert: asNumber },
  { halo: 'bloom_enabled', key: UI_BLOOM_KEY, convert: (v) => (v === 0 ? 'false' : v === 1 ? 'true' : null) },
  // The reticle outline (track R's settings): the game's units, so the integers go as they are.
  { halo: 'reticle_outline_thickness', key: RETICLE_OUTLINE_THICKNESS_KEY, convert: asNumber },
  { halo: 'reticle_outline_opacity', key: RETICLE_OUTLINE_OPACITY_KEY, convert: asNumber },
  // HUD Marker Opacity (MP file), the game's own 0..100 (`navpointOpacity`).
  { halo: 'navpoint_opacity', key: NAVPOINT_OPACITY_KEY, convert: asNumber },
  // The screen effect settings (`screenEffects`), in the game's own 0..100.
  { halo: 'spec_control_screen_effects', key: SCREEN_EFFECTS_KEY, convert: asNumber },
  { halo: 'spec_control_exposure', key: SCREEN_EFFECTS_EXPOSURE_KEY, convert: asNumber },
]

/** haloDefaultsOf: the viewer preferences the served values set, by preference key. */
export function haloDefaultsOf(values: unknown): Map<string, string> {
  const out = new Map<string, string>()
  if (!values || typeof values !== 'object') return out
  const v = values as Record<string, unknown>
  for (const m of HALO_MAPPINGS) {
    const raw = v[m.halo]
    if (typeof raw !== 'number' || !Number.isInteger(raw)) continue
    const stored = m.convert(raw)
    if (stored !== null) out.set(m.key, stored)
  }
  return out
}

/**
 * THE GAME AUDIO SETTINGS (`gameAudioSettings.ts`) are a single stored object, not one preference
 * per key like the mappings above, so they do not go through `applyHaloDefaults`. Instead each
 * halo key maps straight to a `GameAudioSettings` field, validated the way `useReplaySound` would
 * validate a stored value (0..10 clamped, a non-integer or missing value skipped so the bank
 * default stands).
 */
const GAME_AUDIO_SLIDER_HALO_KEYS: Record<Exclude<keyof GameAudioSettings, 'dynamicRange'>, string> = {
  master: 'spec_control_master_volume',
  music: 'spec_control_music_volume',
  dialog: 'spec_control_dialog_volume',
  sfx: 'spec_control_sfx_volume',
  hitDetection: 'spec_control_hit_detection_volume',
  ambience: 'spec_control_ambience_volume',
}
const GAME_AUDIO_DYNAMIC_RANGE_HALO_KEY = 'spec_control_dynamic_range'

/** gameAudioHaloDefaultsOf: the `GameAudioSettings` fields the served Halo values set, clamped to
 * each slider's 0..10 range; a missing or non-integer value leaves that field out (the bank default
 * applies). `null` when the file gave nothing usable. */
export function gameAudioHaloDefaultsOf(values: unknown): Partial<GameAudioSettings> | null {
  if (!values || typeof values !== 'object') return null
  const v = values as Record<string, unknown>
  const out: Partial<GameAudioSettings> = {}
  for (const key of Object.keys(GAME_AUDIO_SLIDER_HALO_KEYS) as (keyof typeof GAME_AUDIO_SLIDER_HALO_KEYS)[]) {
    const raw = v[GAME_AUDIO_SLIDER_HALO_KEYS[key]]
    if (typeof raw !== 'number' || !Number.isInteger(raw)) continue
    out[key] = Math.min(10, Math.max(0, raw))
  }
  const dr = v[GAME_AUDIO_DYNAMIC_RANGE_HALO_KEY]
  if (typeof dr === 'number' && Number.isInteger(dr)) out.dynamicRange = dr !== 0 ? 1 : 0
  return Object.keys(out).length > 0 ? out : null
}

let gameAudioHaloDefaults: Partial<GameAudioSettings> | null = null
const gameAudioHaloListeners = new Set<(defaults: Partial<GameAudioSettings>) => void>()

/** currentGameAudioHaloDefaults: whatever the Halo files gave the Game audio settings so far
 * (null before the fetch resolves, or when they gave nothing usable). */
export function currentGameAudioHaloDefaults(): Partial<GameAudioSettings> | null {
  return gameAudioHaloDefaults
}

/** subscribeGameAudioHalo: notified once, after `loadHaloSettings` resolves with usable Game audio
 * values (never if the fetch already resolved with none, or before `loadHaloSettings` is called
 * at all); returns the unsubscribe. */
export function subscribeGameAudioHalo(fn: (defaults: Partial<GameAudioSettings>) => void): () => void {
  gameAudioHaloListeners.add(fn)
  return () => gameAudioHaloListeners.delete(fn)
}

let loading: Promise<void> | null = null

/** loadHaloSettings asks the server once per page; a failure leaves the viewer's own defaults. */
export function loadHaloSettings(fetchImpl: typeof fetch = fetch): Promise<void> {
  loading ??= fetchImpl(serverUrl('/api/halo-settings'))
    .then((r) => (r.ok ? r.json() : null))
    .then((body: unknown) => {
      const values = body && typeof body === 'object' ? (body as { values?: unknown }).values : null
      const defaults = haloDefaultsOf(values)
      if (defaults.size > 0) applyHaloDefaults(defaults)
      const gameAudio = gameAudioHaloDefaultsOf(values)
      if (gameAudio) {
        gameAudioHaloDefaults = gameAudio
        for (const fn of gameAudioHaloListeners) fn(gameAudio)
      }
    })
    .catch(() => {
      // No server answer (a static page, an old server): the viewer keeps its own defaults.
    })
  return loading
}
