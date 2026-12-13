// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import type { ReplayWeaponPadReady } from '@/lib/replay/replayNormalize'
import { padRespawnAt, padStateAt } from '../model/weaponPadTime'

/**
 * navpointStateAt — a pad's state and its countdown, the pure time rule of the 3D pad navpoint
 * markers (`padNavpointMarkers3d`). `state` is the pad's occupancy (`padStateAt`); `seconds` is
 * the countdown to the weapon's return when the pad is empty or the film does not date it, else
 * null (a full or uncertain pad shows no count).
 */
export function navpointStateAt(pad: ReplayWeaponPadReady, frame: number, frameMs: number) {
  const state = padStateAt(pad, frame)
  // The earliest later spawn, presence's t0 and spawns together. One pass, no arrays: this is
  // called once per marker per playing frame, and map/concat/filter allocated three per call.
  // Infinity with none later (what Math.min() over an empty list gave).
  let next = Number.POSITIVE_INFINITY
  if (state === 'empty') {
    for (const p of pad.presence) if (p.t0 > frame && p.t0 < next) next = p.t0
    for (const t of pad.spawns) if (t > frame && t < next) next = t
  }
  const seconds = Number.isFinite(next) && frameMs > 0 ? (next - frame) * frameMs / 1000 : padRespawnAt(pad, frame, frameMs)?.seconds ?? null
  return { state, seconds }
}

/**
 * CONFIG.nearingSpawnTime, `hsc* c2cf3cf4` (`MPItemPlacement`, the parent every pad script
 * `REQUIRES`): its constant pool default is 10.0 seconds (CONFIRMED by disassembly of the tag's
 * HavokScript chunk, `libtool tag c2cf3cf4 -raw` + the hksc-disassembler; the `SETFIELD_R1`
 * initializing `CONFIG.nearingSpawnTime := 10.0` near the top of the chunk). `StartIncomingStateBase`
 * (function at offset 0x6def in that chunk) reads it twice: while `isMessagingVisible`, if the pad's
 * `incomingDuration` (seconds until the item returns, set when the item is taken) is more than
 * `nearingSpawnTime`, the script SLEEPS for `incomingDuration - nearingSpawnTime` before calling
 * `MessagingIncoming()` (which enables the navpoint, `Navpoint_SetEnabled(true)`, function 0xdadb, and
 * sets its text to `CONFIG.navpointIncomingText`); if `incomingDuration` is already at or under the
 * threshold, `MessagingIncoming()` runs immediately, no sleep. So the marker is hidden (0xdd35/0xde75,
 * `Navpoint_SetEnabled(false)`) from the moment the item is taken until exactly `nearingSpawnTime`
 * seconds remain, then shown with the recharging tier and its countdown until the item is up again.
 * Neither the weapon pad script (`hsc* 0b172b6a`) nor the equipment/power-up one (`hsc* b1cdc4ba`)
 * sets `CONFIG.nearingSpawnTime` (grepped their own disassemblies for the field name: no hit in
 * either), so this one engine-wide value applies to every pad class — CONFIRMED, no per-pad or
 * per-item override exists in the scripts. `CONFIG.navpointIncomingText` likewise defaults to the
 * empty string in the base script and is not overridden by either pad class (same grep), so the name
 * label is blank while "incoming", not the item's name.
 */
export const NAV_NEARING_SPAWN_S = 10

/**
 * navpointShown — does a power weapon's (or power-up's) waypoint show at all? Not over an EMPTY pad
 * whose return the film does not give (no later spawn, no established cycle), and not merely because
 * the pad is empty and a countdown exists: the game's waypoint disappears once the item is taken and
 * comes back only once NAV_NEARING_SPAWN_S (10 s) or less remains before it returns
 * (infinite-library references/info/equipment/pickup-pads.md, "Timing"; the script rule above). It
 * used to stay with the name and distance over the empty pad: the Shock Rifle grappled off its pad on
 * 2b58d3c0 (51.49 s) and the S7 taken on deb8c6b1 (80.8 s), neither returning before the end; it then
 * showed for the WHOLE empty duration once a countdown existed at all, which is what Jordan saw with
 * Active Camo on Live Fire (2026-12-07): the grey hex, name and a 2:00 countdown right after pickup,
 * for the full respawn, not just its last 10 s. A full or uncertain pad shows; an empty one shows only
 * within the nearing-spawn window.
 */
export function navpointShown(nav: { state: ReturnType<typeof padStateAt>; seconds: number | null }): boolean {
  return nav.state !== 'empty' || (nav.seconds != null && nav.seconds <= NAV_NEARING_SPAWN_S)
}

/**
 * navpointCountdownText —the countdown under a power weapon's hex while it is not up yet, as the
 * game writes it: minutes and two-digit seconds, rounded up ("0:28" with 27.4 s left; Jordan's
 * Vacancy capture of 2026-11-22). Empty without a count.
 */
export function navpointCountdownText(seconds: number | null): string {
  if (seconds == null || !(seconds > 0)) return ''
  const s = Math.ceil(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * AimedAtRadius and CenterScreenRadius, UI units (2160-unit height): screen-space circles around
 * the screen center (1920, 1080), not an angle. The marker's screen point within 100 is `aimedat`,
 * within 350 `center`, else `onscreen` (`cusc 4c4a162d` widget +0x724/+0x72c, the test in
 * 0x1415a31ef; CONFIRMED, Library pad-navpoint.md R2.3).
 */
export const NAV_AIMED_AT_RADIUS_UI = 100
export const NAV_CENTER_SCREEN_RADIUS_UI = 350

/**
 * navpointScreenRegion — an on-screen, unclamped marker's state from its offset (UI units) from
 * the screen center: the exe compares the squared distance with AimedAtRadius^2 first, then
 * CenterScreenRadius^2 (0x1415a31ef, CONFIRMED).
 */
export function navpointScreenRegion(dxUi: number, dyUi: number): 'aimedat' | 'center' | 'onscreen' {
  const d2 = dxUi * dxUi + dyUi * dyUi
  if (d2 < NAV_AIMED_AT_RADIUS_UI * NAV_AIMED_AT_RADIUS_UI) return 'aimedat'
  if (d2 < NAV_CENTER_SCREEN_RADIUS_UI * NAV_CENTER_SCREEN_RADIUS_UI) return 'center'
  return 'onscreen'
}

/**
 * HorizontalFlipLeftBoundary, UI units (`cusc 4c4a162d` widget +0x734, 0x1415a31ef; CONFIRMED
 * value): past it the widget flips the slot's side text to the left. Which elements it moves is
 * INFERRED (R2.3); the pad marker's text (group 2) is centered above the hex, so I08 moves nothing.
 */
export const NAV_FLIP_LEFT_BOUNDARY_UI = 3440

/** navpointFlipsLeft — is the marker's screen x (UI units) past HorizontalFlipLeftBoundary? */
export function navpointFlipsLeft(xUi: number): boolean {
  return NAV_FLIP_LEFT_BOUNDARY_UI > 0 && xUi > NAV_FLIP_LEFT_BOUNDARY_UI
}

/**
 * The navpoint's distance scale (`cusc 4c4a162d`, setters 0x1415a21f0/0x1415a2290; values
 * CONFIRMED, R2.8): ScaleNear 0.9 at DistanceNear 4, ScaleFar 0.5 at DistanceFar 10. The setter
 * squares DistanceNear/Far x 3.048 and the shader compares them with the squared distance of the
 * world-unit anchor (0x1415a30e2), so the thresholds are 4 x 3.048 = 12.19 and 10 x 3.048 = 30.48
 * WORLD UNITS (37 m and 93 m; CONFIRMED, Library pad-navpoint.md Round 4). At 17.7 u (54 m) the
 * scale is 0.816.
 */
export const NAV_DISTANCE_NEAR_U = 4 * 3.048
export const NAV_DISTANCE_FAR_U = 10 * 3.048
export const NAV_SCALE_NEAR = 0.9
export const NAV_SCALE_FAR = 0.5

/**
 * navpointDistanceScale — the marker's scale at `distance` world units from the camera, the
 * navpoint vertex shader's curve (`shbc 2eaba1e7` DXIL, `cbNavPointGlobalConstants`; CONFIRMED,
 * Library pad-navpoint.md R3.2): linear in SQUARED distance, clamped,
 * ScaleNear + (ScaleFar - ScaleNear) * saturate((d^2 - near^2) / (far^2 - near^2)). The shader
 * multiplies the distance term by the 2D/3D blend, which is 1 for every pad marker (pads never
 * 2D-dock, R4.1, CONFIRMED), so the curve applies to every tier, power included. A marker clamped to
 * the ClipBounds stays at ScaleNear (I08's rule, kept). The ABSOLUTE size (scale 1.0 = native
 * pixels on the 3840x2160 canvas) is INFERRED: `fovPixelScale` (written in 0x1415a2c60) is not
 * traced (R4.3).
 */
export function navpointDistanceScale(distance: number): number {
  const near2 = NAV_DISTANCE_NEAR_U * NAV_DISTANCE_NEAR_U
  const far2 = NAV_DISTANCE_FAR_U * NAV_DISTANCE_FAR_U
  const t = Math.min(1, Math.max(0, (distance * distance - near2) / (far2 - near2)))
  return NAV_SCALE_NEAR + (NAV_SCALE_FAR - NAV_SCALE_NEAR) * t
}

/**
 * The navpoint's anchor raise above the pad's origin, world units, up (I08's three.js +Y; the
 * game's +Z). `MPItemPlacement:SetNavpointPositionalOffset()` (`hsc* c2cf3cf4` 0xc5da) sets the
 * offset (0, 0, spawnMarkerHeight + navpointVerticalOffset): the pad's `mkr_weapon` sits at model z
 * 0.30 (`mode 3269c62f`, bind pose) and every pad weapon uses the default navpointVerticalOffset
 * 0.15 (`hsc* a35c6ce9` sets none). CONFIRMED (Library pad-navpoint.md R3.3). Anchoring on the
 * pad's origin (no marker) is INFERRED there, and the pad definition's own navpoint vertical
 * offset (`mach fca8a400`) is not read. The icon itself has no screen offset (`nvpt 259f5148` root
 * and group 0 Anchor Offset (0, 0), CONFIRMED): it is centered on this anchor.
 */
export const NAV_SPAWN_MARKER_HEIGHT_U = 0.3
export const NAV_VERTICAL_OFFSET_U = 0.15
export const NAV_ANCHOR_RAISE_U = NAV_SPAWN_MARKER_HEIGHT_U + NAV_VERTICAL_OFFSET_U

/**
 * The whole marker's fade in and out, seconds: the widget's AutoFadeInDuration/OutDuration 0.15
 * (`cusc 4c4a162d` widget +0x740/+0x744, passed to the fade call 0x141b204e0; CONFIRMED, R2.2).
 */
export const NAV_AUTO_FADE_S = 0.15

/**
 * The state fades (the ScreenRegion aimed-at alphas, the tier on/off alphas), seconds:
 * `nvnm 68a00aab` (e2b47951, 41b08f46, 86f1edd4) and `nvnm 6b0a8254` (3760bca1, afdf533b), 0.25
 * each (CONFIRMED, R2.9). The curve inside each track was not read: linear is INFERRED.
 */
export const NAV_STATE_FADE_S = 0.25

/**
 * The pad navpoint's tiers (`nvpt` 259f5148 state group `tier_group`) and each element's ink in
 * them, from the navpoint color table (`cure` fa443766, sRGB per the Library's
 * `cui-colors-linear.md`; `docs/research/pad-navpoint.md`, CONFIRMED). `null` is "not drawn in this
 * tier" (the tier sets the element's alpha to 0).
 * - fill: the filled hex (element 40892f58)
 * - outline: the hex outline (4bb253ec)
 * - rechargeOutline: element c6e3db3c, the outline the recharging tier shows instead (white at
 *   alpha 0.247, `46b73089`). The tag gives it no bitmap of its own; I08 draws it with the outline's
 *   frame (INFERRED). The power tier also shows it in the power color, the outline's own ink; I08
 *   leaves it out there rather than draw the same frame twice.
 * - glyph: the type glyph (46fdf7eb), white in every tier
 * - arrow: the off-screen arrow (daf20cc5); distance: the distance number (8b5e436e)
 * - timer: the respawn-timer number (2bd5a6c9), no color of its own (white), recharging only
 * The name label (631d1d8d) has no color in any tier: white.
 */
export type NavpointTier = 'power' | 'general' | 'recharging'
export interface NavpointTierInks {
  fill: string
  outline: string | null
  rechargeOutline: string | null
  glyph: string
  arrow: string
  distance: string
  timer: string | null
}
const NAV_POWER = '#F2DF9A' // cb2b3e43, NavpointPowerColor
const NAV_GENERAL = '#F1F1F1' // 37b976d8
const NAV_WHITE = '#FFFFFF' // navpoint_white 5512b7ab
const NAV_BLACK = '#000000' // navpoint_black 11db60a7
const NAV_RECHARGE_OUTLINE = 'rgba(255,255,255,0.247)' // 46b73089
export const NAV_TIER_INKS: Record<NavpointTier, NavpointTierInks> = {
  power: { fill: NAV_POWER, outline: NAV_POWER, rechargeOutline: null, glyph: NAV_WHITE, arrow: NAV_POWER, distance: NAV_POWER, timer: null },
  general: { fill: NAV_GENERAL, outline: NAV_GENERAL, rechargeOutline: null, glyph: NAV_WHITE, arrow: NAV_GENERAL, distance: NAV_GENERAL, timer: null },
  recharging: { fill: NAV_BLACK, outline: null, rechargeOutline: NAV_RECHARGE_OUTLINE, glyph: NAV_WHITE, arrow: NAV_WHITE, distance: NAV_WHITE, timer: NAV_WHITE },
}

/**
 * The hex layers' tints as LINEAR RGBA (the raw `cure fa443766` floats, Library pad-navpoint.md §1,
 * CONFIRMED values). The hex sprites are not masks: `bitm 2ad12429` frame 1 (the fill, 40892f58) is
 * grey 118 at alpha 196 and frame 4 (the outline, 4bb253ec) a white rim around a grey 64 interior
 * at alpha 160 (Library Round 5, CONFIRMED; the served PNGs read the same). The tier color
 * MULTIPLIES each sprite's own color (INFERRED, Round 5), in linear space, which is what makes the
 * power hex a gold rim around a dark translucent interior. `null` is "not drawn in this tier".
 */
export type LinearRgba = readonly [number, number, number, number]
export interface NavpointTierTints {
  fill: LinearRgba
  outline: LinearRgba | null
  rechargeOutline: LinearRgba | null
  glyph: LinearRgba
}
const LIN_POWER: LinearRgba = [0.886, 0.737, 0.322, 1] // cb2b3e43
const LIN_GENERAL: LinearRgba = [0.878, 0.878, 0.878, 1] // 37b976d8
const LIN_WHITE: LinearRgba = [1, 1, 1, 1] // navpoint_white 5512b7ab
const LIN_BLACK: LinearRgba = [0, 0, 0, 1] // navpoint_black 11db60a7
const LIN_RECHARGE_OUTLINE: LinearRgba = [1, 1, 1, 0.247] // 46b73089
export const NAV_TIER_TINTS: Record<NavpointTier, NavpointTierTints> = {
  power: { fill: LIN_POWER, outline: LIN_POWER, rechargeOutline: null, glyph: LIN_WHITE },
  general: { fill: LIN_GENERAL, outline: LIN_GENERAL, rechargeOutline: null, glyph: LIN_WHITE },
  recharging: { fill: LIN_BLACK, outline: null, rechargeOutline: LIN_RECHARGE_OUTLINE, glyph: LIN_WHITE },
}

/**
 * navpointTintMatrix — the `feColorMatrix` values (row-major 4x5) that multiply a sprite's color by
 * `tint` channel by channel, alpha included. SVG filters work in linearRGB by default, so the
 * multiply happens in linear space as the game's sprite shader does (INFERRED shader math).
 */
export function navpointTintMatrix(tint: LinearRgba): string {
  const [r, g, b, a] = tint
  return `${r} 0 0 0 0 0 ${g} 0 0 0 0 0 ${b} 0 0 0 0 0 ${a} 0`
}

/**
 * navpointTier — a power weapon pad's tier: `recharging` while its respawn timer counts (the tier
 * that shows the timer), else `power` (the pad script names the tier from the weapon's
 * MP_WEAPON_TIER; I08 draws the hex badge for power weapons only).
 */
export function navpointTier(countdownText: string): NavpointTier {
  return countdownText === '' ? 'power' : 'recharging'
}

/**
 * A navpoint's screen state, the bits of each element's `Draw Flags` (`nvpt.xml`). As the widget
 * sets it (0x1415a31ef, R2.3): `offscreen` while clamped to the ClipBounds, else `aimedat` /
 * `center` / `onscreen` by `navpointScreenRegion`.
 */
export type NavpointScreenState = 'onscreen' | 'offscreen' | 'center' | 'aimedat'

/** Each pad navpoint element's `Draw Flags` (`nvpt` 259f5148, CONFIRMED). No element sets `docked`. */
export const NAV_DRAW_FLAGS = {
  /** The hex badge and the recharge meter (group 0): every state. */
  badge: ['onscreen', 'offscreen', 'center', 'aimedat'],
  /** The distance number and the name label (group 2): centered or aimed at only. */
  text: ['center', 'aimedat'],
  /** The arrow (group 3): off screen only. */
  arrow: ['offscreen'],
  /** The respawn timer (group 4): on screen, never off screen. */
  timer: ['onscreen', 'center', 'aimedat'],
} as const satisfies Record<string, readonly NavpointScreenState[]>

/** navpointDrawn — does `element` draw in screen state `state`, by its Draw Flags? */
export function navpointDrawn(element: keyof typeof NAV_DRAW_FLAGS, state: NavpointScreenState): boolean {
  return (NAV_DRAW_FLAGS[element] as readonly NavpointScreenState[]).includes(state)
}

/**
 * navpointGroupAlpha — the `ScreenRegion` state group (d20690b8, names CONFIRMED by hash). Its
 * `aimedat` state 84f50960 (`nvnm 68a00aab`) sets the icon group 22e28d89 (the hex badge) to 0.25
 * and the name+distance group 0002ab52 and the timer group 9c0b5ac9 to 0.5 (CONFIRMED values);
 * `others` e8564058 sets all to 1. Seen in the real game (Live Fire tour footage, the S7 Sniper
 * pad, reticle on the marker, 2026-12-02): the hex all but gone, the name and distance faint but
 * there. The region is re-evaluated every frame (exe 0x1415a31ef), never a timer; a change eases
 * over NAV_STATE_FADE_S.
 */
export function navpointGroupAlpha(state: NavpointScreenState): { icon: number; text: number; timer: number } {
  return state === 'aimedat' ? { icon: 0.25, text: 0.5, timer: 0.5 } : { icon: 1, text: 1, timer: 1 }
}

/** Halo world units to meters (1 u = 3.048 m, `replayScene3d`). */
const METERS_PER_UNIT = 3.048

/** The Number element's `Format` enum (`nvpt.xml`, CONFIRMED): 0 Timer, 1 Distance, 2 Integer. */
export const NAV_NUMBER_FORMAT = { timer: 0, distance: 1, integer: 2 } as const
export type NavNumberFormat = (typeof NAV_NUMBER_FORMAT)[keyof typeof NAV_NUMBER_FORMAT]

/**
 * navpointNumberText — a Number element's text by its Format: Timer is the respawn countdown
 * ("0:28", `value` in seconds, empty without one), Distance is meters with one decimal ("53.8m",
 * `value` in world units), Integer the rounded value.
 */
export function navpointNumberText(format: NavNumberFormat, value: number | null): string {
  if (format === NAV_NUMBER_FORMAT.timer) return navpointCountdownText(value)
  if (value == null) return ''
  if (format === NAV_NUMBER_FORMAT.distance) return `${(value * METERS_PER_UNIT).toFixed(1)}m`
  return String(Math.round(value))
}
