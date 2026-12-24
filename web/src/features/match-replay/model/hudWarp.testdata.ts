// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudWarp.testdata.ts — tests only: the HUD warps as reticle-screens.json serves them (`warps`), the
 * five `uihg 0000397e` warp params entries the Go side's `TestWarpParamsFromGame` pins, and the two
 * screens' warps built from them the way the viewer builds them (`hudWarpFrom`). No shipped code
 * imports this file.
 */
import { HUD_WARP_MODE_NAME, HUD_WARP_SHIELD_NAME, hudWarpFrom, type HudWarp, type ServedHudWarp } from './hudWarp'

export const SERVED_HUD_WARPS: Readonly<Record<string, ServedHudWarp>> = {
  '34beb8f5': { scale: [0.36, 0.36, 0.08], center: [0, 0, 0.15], offset: [0, 0, 0.88], tess: [10, 10], descale: 0, enabled: true },
  fe55f816: { scale: [0.875, 0.91, 0.71], center: [0, 0, 0.15], offset: [0, 0, 0.16], tess: [20, 20], descale: 0.0065, enabled: true },
  '1ace7118': { scale: [0.875, 0.91, 0.71], center: [0, 0, 0.15], offset: [0, 0, 0.16], tess: [30, 30], descale: 0, enabled: true },
  a05f60c6: { scale: [0.9, 1.1, 0.44], center: [0, 0, 1], offset: [0, 0, 1], tess: [30, 30], descale: 0, enabled: true },
  e2d732b0: { scale: [0.98, 1, 0.44], center: [0, 0, 1], offset: [0, 0, 0.86], tess: [35, 35], descale: 0, enabled: true },
}

/** The shield bar screen's warp (e2d732b0), as served. */
export const HUD_WARP_SHIELD: HudWarp = hudWarpFrom(SERVED_HUD_WARPS, HUD_WARP_SHIELD_NAME)!
/** The mode screens' warp (fe55f816), as served. */
export const HUD_WARP_MODE: HudWarp = hudWarpFrom(SERVED_HUD_WARPS, HUD_WARP_MODE_NAME)!
