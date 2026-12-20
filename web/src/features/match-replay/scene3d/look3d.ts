// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * look3d.ts — the 3D view's LIGHTING SETTINGS, as the drawer carries them.
 *
 * Types only: the drawer and its preferences read them without pulling three.js into the page's
 * bundle.
 */

export interface Look3d {
  /** Sun-cast shadows: the map and the players. */
  shadows: boolean
  /** Reflections and light bounced off the map (environment probes). */
  reflections: boolean
  /** Screen-space ambient occlusion: darkening of corners and crevices. */
  ambientOcclusion: boolean
  /** The game's own light: the map's baked irradiance probes and placed lamps. */
  gameLight: boolean
  /** Bloom: self-lit surfaces (lamps, light strips, energy blades) glow past their edges (`bloom3d`). */
  bloom: boolean
  /**
   * Glow animation: the self-lit surfaces move as the game animates them (a sign's scroll and
   * flicker, a neon's pulse, `glowAnimation3d`), on match time. Off, they stay still.
   */
  glowAnimation: boolean
  /**
   * Level exposure: the map's own camera exposure (its `cfxs`, in stops) on top of the view's
   * tuned exposure (`lighting.ts` applyExposure), metered by the game's auto exposure. On by default.
   */
  levelExposure?: boolean
  /**
   * Level grade: the map's own color-grading LUT (its `cfxs`, `levelupGrade`) in place of the view's
   * tuned color gain (`postFx3d`). On by default.
   */
  levelGrade?: boolean
  /**
   * Level bloom: the map's own bloom (its dwsg Camera FX bloom, a Forge map's from its canvas dwsg; `gameBloom3d` `levelBloomOf`) in place of the view's
   * glow while bloom is on. On by default (2026-11-23): drawn on the view's own light, the game's
   * threshold still keeps a shield break's flash on the body, where the view's glow washed the whole
   * frame (the break's hit term at 20 to 50). A map without one keeps the view's glow.
   */
  levelBloom?: boolean
  /**
   * Level haze: the map's own volumetric fog (its `fogg`/`dwsg`, `levelupFog`) in place of the
   * view's constant haze (`lighting.ts` levelHaze). On by default; the density's unit is not
   * measured. A map without its own fog keeps the constant haze.
   */
  levelHaze?: boolean
  volumetricLight?: boolean
  /** Forge maps only: the Forge variant's own sky color as the background and probe sky. The sky term itself is always drawn. */
  levelSkyLight?: boolean
  /**
   * Map effects (the drawer's "Map effects" switch): the map's placed effects (Aquarius's bubbles,
   * fans, smoke, sparks, steam placed in the scenario, plus their lens flares), drawn by
   * `levelEffects3d.ts`. OFF by default since 2026-12-04, Jordan's deliberate frame-rate exception
   * to the rule that a game look layer is never off by default: "I can say I miss something when I
   * notice its gone. if I dont then I dont miss it." Read when a match opens: off, the layer
   * fetches, builds and updates nothing (`LevelEffects3dLayer`); turned on, it applies at the next
   * match open; turned off mid-match, what is drawn is hidden at once.
   */
  levelEffects?: boolean
  /**
   * Kill effects: each killer's weapon kill effect (the game menu's "Kill Effect", from his film's
   * weapon table) played on his victims (`killEffects3d.ts`). On by default (a game layer is never off
   * by default). Read when a match opens: off, the layer prepares and draws nothing; turned off
   * mid-match it draws none at once; turned on mid-match it applies at the next open.
   */
  killEffects?: boolean
}

/**
 * The level exposure, grade and haze are on by default since 2026-11-29: the game meters its
 * exposure in every multiplayer frame, with no map field to turn it off (Library exposure-fill.md,
 * CONFIRMED), and with the light in the game's units (sun, baked, HDR probes, emitters) the map's
 * own exposure, grade and fog bring both tours toward the footage: Live Fire's median from +1.33 to
 * +0.67 stops, Streets' from -0.82 to within 0.5 (footage-compare, --look all).
 *
 * Volumetric light and the Forge sky color are on by default too (Jordan, 2026-11-29: the view is
 * to match the game, so a decoded game look is never left off). Both had been off since the day
 * they were added (2026-11-23, 9ad35dda and cf9617de), with no reason recorded; the comparison
 * above ran with every look flag on. The Forge sky color only acts on a Forge variant that
 * publishes one.
 *
 * Map effects (`levelEffects`, the map's placed effects and lens flares) are OFF by default since
 * 2026-12-04, Jordan's frame-rate exception to that rule (see `Look3d.levelEffects`).
 */
export const LOOK3D_DEFAULT: Look3d = { shadows: true, reflections: true, ambientOcclusion: true, gameLight: true, bloom: true, glowAnimation: true, levelExposure: true, levelGrade: true, levelBloom: true, levelHaze: true, volumetricLight: true, levelSkyLight: true, levelEffects: false, killEffects: true }
