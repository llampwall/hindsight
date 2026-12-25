// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * aimHud.ts — THE FIRST-PERSON AIM of the HUD as data: the weapon's hip reticle screen and, at a
 * frame, which ADS overlay is drawn and whether the hip reticle stays. One source for the live HUD
 * (`ui/ReplayHud3d`) and the video export (`export/exportHud`, canvas 2D), so the file shows the aim
 * the screen shows. Every reticle comes from the game's own screens (`reticleScreens`); there is no
 * drawn stand-in and no weapon list.
 */
import { frameToMs, isAliveAt } from '@/lib/replay/replayLogic'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { zoomAt, type ScopeTiming, type Zoom3d } from './scopeLogic'
import { hexRgb } from './shieldFlood'
import { bloomFractionAt, zoomDivisor } from './reticleBloom'
import { NO_CHARGE, chargeMomentAt, type ChargeMoment } from './weaponCharge'
import { weaponInHand } from './weaponInHand'
import { GAME_FOV_DEFAULT, verticalFovOf, zoomedVerticalFovOf } from './fovLogic'
import { CANVAS_H, CANVAS_W, DEFAULT_VFOV_RAD, RETICLE_IN_ANIMATION, animLengthMs, canShootSettleMs, type WeaponReticle, altModeSettleMs, hasAltMode, markerScreen, normalizedBloom, reticleCones, reticlePrims, reticleScreenOf, scopeScreenOf, sprintSettleMs, type Argb, type ReticleMoment, type ReticlePrim, type StateMoment } from './reticleScreens'

/** Weapon families already reported without a sight screen (`gameScopeDrawn`), so each logs once. */
const reportedNoScreen = new Set<string>()

/**
 * gameScopeDrawn: weapon family `key` draws the game's own sight screen when zoomed. It is the only
 * ADS overlay there is: a weapon whose screen is not in the HUD set (the build did not extract the
 * set, or the weapon's sight names no screen, as the Energy Sword's) draws none, and says why once.
 */
export function gameScopeDrawn(key: string | null | undefined): boolean {
  if (!key) return false
  if (scopeScreenOf(key)) return true
  if (!reportedNoScreen.has(key)) {
    reportedNoScreen.add(key)
    console.info(`[it3d] ${key}: no ADS overlay, its sight screen is not in the HUD set (no set extracted, or the weapon's sight names none)`)
  }
  return false
}
/**
 * gameScopeAt: the game's scope screen of weapon family `key` at the zoom (`sight`: the transition,
 * the level shown and the magnification) with the magazine in hand (`hudweapon`'s fill, over the
 * weapon's magazine size), as primitives in Res4k canvas units around the screen center; null when it
 * is not drawn (`gameScopeDrawn`) or nothing is zoomed.
 */
export function gameScopeAt(key: string | null | undefined, zoom: Zoom3d, mag: number | null | undefined): ReticlePrim[] | null {
  if (!key || !gameScopeDrawn(key) || zoom.shownLevel <= 0 || zoom.amount <= 0) return null
  const screen = scopeScreenOf(key)
  if (!screen) return null
  const size = screen.weapon.magazine ?? 0
  const ammo = size > 0 && mag != null ? { mag, size } : undefined
  return reticlePrims(screen, { aimCone: 0, bloomCone: 0, sight: { amount: zoom.amount, level: zoom.shownLevel, mag: zoom.levelMag ?? zoom.mag }, ammo })
}

/**
 * memoGameScope: `gameScopeAt` that hands back the same primitives (the same array) while what they are
 * read from is the same: the weapon family, its sight screen (a new one when the HUD set's file is
 * replaced), the zoom's shown level, transition and magnification, and the magazine. The live HUD
 * repaints its scope canvas when that array changes, so a steady zoom is painted once, not at every
 * render; the zoom-in transition and an ammo change still repaint on every change.
 */
export function memoGameScope(): typeof gameScopeAt {
  let last: { sig: string; screen: unknown; value: ReticlePrim[] | null } | null = null
  return (key, zoom, mag) => {
    const screen = key ? scopeScreenOf(key) : null
    const sig = JSON.stringify([key ?? null, zoom.shownLevel, zoom.amount, zoom.levelMag ?? zoom.mag, mag ?? null])
    if (last && last.sig === sig && last.screen === screen) return last.value
    const value = gameScopeAt(key, zoom, mag)
    last = { sig, screen, value }
    return value
  }
}

/**
 * memoGameReticle: `gameReticleAt` that hands back the same result while its inputs are the same: the
 * weapon family, its screen (a new one when the HUD set's file is replaced), the hit tick and kill
 * marker as they play (their ages, so both animate at every frame they live), the on-target tint and
 * the outline. Its primitives are a function of those alone (`reticlePrims` reads the screen and the
 * moment), so the live HUD repaints its reticle canvas only when one of them changes.
 */
export function memoGameReticle(): typeof gameReticleAt {
  let last: { sig: string; screen: unknown; value: ReturnType<typeof gameReticleAt> } | null = null
  return (key, hit, kill, tint, outline, sprint, error = 0, alt, vfovRad = DEFAULT_VFOV_RAD, coneZoom = HIP_CONE_ZOOM, extra = {}) => {
    const screen = reticleScreenOf(key)
    const steadySprint = steadyMoment(sprint, screen ? sprintSettleMs(screen) : 0)
    const steadyAlt = steadyMoment(alt, screen ? altModeSettleMs(screen) : 0)
    const steadyCanShoot = steadyMoment(extra.canShoot, screen ? canShootSettleMs(screen) : 0)
    // The intro moves only over its own length: past it the reticle is painted once.
    const introMs = screen ? animLengthMs(screen.anims.get(RETICLE_IN_ANIMATION)) : 0
    const drawn = extra.drawn && extra.drawn.ageMs < introMs ? extra.drawn : undefined
    const charge = extra.charge ?? NO_CHARGE
    const sig = JSON.stringify([key ?? null, hit ?? null, kill ?? null, tint ?? null, outline ?? null, steadySprint ?? null, error, steadyAlt ?? null, vfovRad, coneZoom.zoomedVfovRad, coneZoom.d, steadyCanShoot ?? null, drawn ?? null, charge.fraction, charge.fullMs ?? null])
    if (last && last.sig === sig && last.screen === screen) return last.value
    const value = gameReticleAt(key, hit, kill, tint, outline, steadySprint, error, steadyAlt, vfovRad, coneZoom, { canShoot: steadyCanShoot, drawn, charge })
    last = { sig, screen, value }
    return value
  }
}

/**
 * steadyMoment: state `m` with its ages held at its longest transition `settle` (ms): past it nothing
 * moves, so a steady sprint or mode (or a long time since one) is painted once.
 */
function steadyMoment(m: StateMoment | undefined, settle: number): StateMoment | undefined {
  if (!m) return undefined
  const held: StateMoment = { on: m.on, ageMs: Math.min(m.ageMs, settle) }
  return m.priorMs === undefined ? held : { ...held, priorMs: Math.min(m.priorMs, settle) }
}

/**
 * The hip reticle's further inputs: `canshootweapon` and the time since the intro started (neither fed
 * from the film yet), and how charged the weapon is (`AimHud.charge`; absent: not charging).
 */
export interface ReticleExtra { canShoot?: StateMoment; drawn?: { ageMs: number }; charge?: ChargeMoment }

/** Weapon families already reported without a hip reticle screen (`gameReticleAt`), so each logs once. */
const reportedNoReticle = new Set<string>()

/**
 * gameReticleAt: the game's hip reticle of weapon family `key` (`reticleScreens`: its CUI screen
 * over the shared template) with the hit tick and kill marker of the moment, as primitives in Res4k
 * canvas units around the screen center. It is the only hip reticle there is: every weapon draws its
 * own screen whole. A weapon whose data names no hip screen draws no reticle, only the template's
 * hit tick and kill marker (`markerScreen`), and says so once; null before the HUD set's screens are
 * served. `tint` is the body's ink (`reticletintcolor`): white at rest, the player's enemy color on an
 * enemy (the game's ReticleTintColor is the aimed target's disposition color from the player's color
 * settings, infinite-library docs/research/hud-reticle.md). `outline` is the viewer's Reticle Outline
 * settings (`reticleOutlineValues`). `sprint` is the film's sprint state (`sprintAt`): the template's
 * sprint states show the center dot and fade the body out. `error` is the weapon's barrel error
 * fraction (`AimHud.bloom`, `reticleBloom.ts`): the bloom cone and `normalizedbloom` follow it. `alt` is
 * the weapon's alternate mode (`altModeAt`): the Heatwave's reticle turns upright with it. `charge` is
 * how charged the weapon is (`AimHud.charge`): the Plasma Pistol's three arcs fill with it and
 * pulse once it is full. A
 * weapon whose error angle is [0, 0] (the Bandit Evo) keeps a bloom cone of 0 at every moment, the
 * game's own value (0x1406152a4), so its inner circle stays at the screen's constant C.
 */
export function gameReticleAt(key: string | undefined, hit: ReticleMoment['hit'], kill: ReticleMoment['kill'], tint: Argb | undefined, outline?: ReticleMoment['outline'], sprint?: StateMoment, error = 0, alt?: StateMoment, vfovRad = DEFAULT_VFOV_RAD, coneZoom: ConeZoom = HIP_CONE_ZOOM, extra: ReticleExtra = {}): { prims: ReticlePrim[] } | null {
  const screen = reticleScreenOf(key)
  if (screen) {
    const cones = reticleCones(screen.weapon, vfovRad, error, coneZoom.zoomedVfovRad, coneZoom.d)
    const charge = extra.charge ?? NO_CHARGE
    return { prims: reticlePrims(screen, { aimCone: cones.aim, bloomCone: cones.bloom, bloom: normalizedBloom(screen.weapon, error), tint, hit, kill, outline, sprint, alt, canShoot: extra.canShoot, drawn: extra.drawn, charge: charge.fraction, chargedMs: charge.fullMs }) }
  }
  const markers = markerScreen()
  if (!markers) return null
  if (key && !reportedNoReticle.has(key)) {
    reportedNoReticle.add(key)
    console.info(`[it3d] ${key}: no hip reticle screen in the game data`)
  }
  return { prims: reticlePrims(markers, { aimCone: 0, bloomCone: 0, hit, kill, markersOnly: true }) }
}
/**
 * sprintAt: the film's sprint state for the player `xuid` at `frame` (`ReticleMoment.sprint`): the
 * sprint stances of the LIFE `frame` falls in (`doc.stances` kind `sprint`, the active-ability flag
 * of `i57` the film records, schema 66), the last one begun by `frame`. Inside it: on, aged from
 * its start; after it: off, aged from its end, the sprint's length as `priorMs`. Undefined before
 * the player's first sprint of this life.
 *
 * A TRACK'S `slot` IS A BIPED, NOT A PLAYER: the engine reassigns it on every respawn, and a stale
 * slot a player once had (an earlier life) can be reused by ANOTHER life, of this player or a
 * different one, whose own stances then have nothing to do with the frame being asked about
 * (CONFIRMED, `third_party/film-decoder/replay/document_tracks.go` on `Track.Slot`: "un slot est
 * réattribué aux respawns — une Track = UNE VIE, pas un joueur"; `document_stances.go` on
 * `Stance.Slot`, same rule). So the only stances that can answer "is xuid sprinting at frame" are
 * the ones recorded under the slot of the ONE life of `xuid` whose own window covers `frame`
 * (`doc.tracks`, `isAliveAt`) — never every slot the xuid's tracks have ever used over the match.
 */
export function sprintAt(doc: ReplayDocumentReady, xuid: string, frame: number): StateMoment | undefined {
  const slot = lifeSlotAt(doc, xuid, frame)
  if (slot === undefined) return undefined
  // A stance's t1 is its last frame: it ends at the next one.
  const begun = (doc.stances ?? [])
    .filter((s) => s.kind === 'sprint' && s.slot === slot && s.t0 <= frame)
    .map((s) => ({ t0: s.t0, end: s.t1 + 1 }))
    .sort((a, b) => a.t0 - b.t0)
  const last = begun.at(-1), prev = begun.at(-2)
  if (!last) return undefined
  const ms = (a: number, b: number) => Math.max(0, frameToMs(a, doc) - frameToMs(b, doc))
  if (frame < last.end) return { on: true, ageMs: ms(frame, last.t0), priorMs: prev ? ms(last.t0, prev.end) : undefined }
  return { on: false, ageMs: ms(frame, last.end), priorMs: ms(last.end, last.t0) }
}

/** lifeSlotAt: the slot of the one life of `xuid` whose window covers `frame` (`sprintAt` says why). */
function lifeSlotAt(doc: ReplayDocumentReady, xuid: string, frame: number): number | undefined {
  return doc.tracks?.find((t) => t.xuid === xuid && isAliveAt(t, frame))?.slot
}

/**
 * altModeAt: the alternate mode of the weapon of label key `labelKey` in the hands of `xuid` at `frame`
 * (`ReticleMoment.alt`): the `altMode` spans the film records for the player's life (`doc.controlSpans`,
 * the control entry's own bit), on inside one, off after it, each aged from its start. The screen starts
 * at rest, so the first switch starts from the settled rest state.
 *
 * The bit is the PLAYER's and stays on after a weapon swap, so it is read only for a weapon that has the
 * mode: one whose own screen has states on `isinaltmode` (`hasAltMode`), which are the weapons whose tag
 * trigger has alt fire behavior 3 (the Heatwave, the Hydra, the Mutilator). Undefined for any other
 * weapon, and before the life's first switch.
 */
export function altModeAt(doc: ReplayDocumentReady, xuid: string, frame: number, labelKey: string | null | undefined): StateMoment | undefined {
  const spans = doc.controlSpans
  if (!spans?.length) return undefined
  const screen = reticleScreenOf(labelKey ?? undefined)
  if (!screen || !hasAltMode(screen)) return undefined
  const slot = lifeSlotAt(doc, xuid, frame)
  if (slot === undefined) return undefined
  const now = frameToMs(frame, doc)
  const begun = spans.filter((s) => s.kind === 'altMode' && s.slot === slot && s.ms0 <= now).sort((a, b) => a.ms0 - b.ms0)
  const last = begun.at(-1), prev = begun.at(-2)
  if (!last) return undefined
  if (now < last.ms1) return { on: true, ageMs: now - last.ms0, priorMs: prev ? last.ms0 - prev.ms1 : Infinity }
  return { on: false, ageMs: now - last.ms1, priorMs: last.ms1 - last.ms0 }
}

/** chargeAt: how charged the weapon in the hands of `xuid` is at `frame`, `seconds` its charging time. */
function chargeAt(doc: ReplayDocumentReady, xuid: string, frame: number, seconds: number | undefined): ChargeMoment {
  if (!seconds) return NO_CHARGE
  const slot = lifeSlotAt(doc, xuid, frame)
  const hand = slot === undefined ? null : weaponInHand(doc, slot, frame)
  return slot === undefined || !hand ? NO_CHARGE : chargeMomentAt(doc, slot, hand.weaponSlot, frameToMs(frame, doc), seconds)
}

/**
 * inkArgb: a CSS (sRGB) hex ink as the reticle's ARGB tint (the on-target ink, the viewer's enemy
 * color `team-enemy`). Its 8-bit values as they are: a CUI color is packed to 8 bits and sRGB-decoded
 * by the vertex program, which the canvas encodes back, so the screen shows the CSS ink itself.
 */
export function inkArgb(hex: string): Argb {
  const [r, g, b] = hexRgb(hex)
  return [1, r / 255, g / 255, b / 255]
}

/** gameReticleScale: screen pixels per Res4k canvas unit for a view `height` pixels tall. */
export function gameReticleScale(height: number): number {
  return height / CANVAS_H
}

/** heldModelKey: the model key (first eight hex digits, lowercase) of a held weapon id. */
export function heldModelKey(weaponId: string | null | undefined): string | undefined {
  return weaponId?.replace(/^0x/i, '').slice(0, 8).toLowerCase()
}

export interface AimHud {
  zoom: Zoom3d
  /**
   * The weapon's own sight screen is drawn when zoomed (`gameScopeAt`), the only ADS overlay; the hip
   * reticle stays under it, as the S7 capture shows its center reticle through the scope.
   */
  gameScope: boolean
  /** The hip reticle is drawn. */
  reticleShown: boolean
  /** The film's sprint state (`sprintAt`), which the hip reticle's screen plays. */
  sprint?: StateMoment
  /** The held weapon's alternate mode (`altModeAt`), which the hip reticle's screen plays. */
  alt?: StateMoment
  /** `canshootweapon`; not fed from the film (aimHudAt says why): absent, the weapon can shoot. */
  canShoot?: StateMoment
  /** The time since the reticle's intro started; nothing the film proves starts it yet (aimHudAt). */
  drawn?: { ageMs: number }
  /** The held weapon's barrel error fraction, 0..1 (`reticleBloom.bloomFractionAt`): the live bloom. */
  bloom: number
  /** How charged the held weapon is (`chargeMomentAt`, over its reticle's own `chargeSeconds`). */
  charge: ChargeMoment
  /** The drawn vertical field at the hip (radians) under the viewer's field setting: what the reticle cones project through. */
  vfovRad: number
  /** The reticle cones' zoom state (`coneZoomAt`): the zoomed drawn field and the zoom divisor. */
  coneZoom: ConeZoom
}

/** The reticle cones' zoom state: the zoomed drawn vertical field (radians) and the zoom divisor d. */
export interface ConeZoom { zoomedVfovRad: number; d: number }

/** The hip: the unzoomed field, no divisor. */
export const HIP_CONE_ZOOM: ConeZoom = { zoomedVfovRad: DEFAULT_VFOV_RAD, d: 1 }

/**
 * coneZoomAt: the cones' zoom state for weapon `w` at the viewer's zoom `zoom`. The zoomed field is
 * the drawn field at the camera's own magnification (`zoom.mag`, `zoomedVerticalFovOf` at the HUD
 * canvas's 16:9), the one the 3D view draws; d is `zoomDivisor` at the shown level with the zoom's
 * ratio `zoom.amount` as the ADS state s. INFERRED: the viewer's smoothed ratio stands for the
 * object's ADS state (+0x398), which the film does not carry; at rest (0 at the hip, 1 fully aimed)
 * the two agree. `gameFovDeg` is the game field setting the view is drawn at.
 */
export function coneZoomAt(w: WeaponReticle | undefined, zoom: Zoom3d, gameFovDeg = GAME_FOV_DEFAULT): ConeZoom {
  const hip = (verticalFovOf(gameFovDeg) * Math.PI) / 180
  if (!w) return { zoomedVfovRad: hip, d: 1 }
  const zoomedVfovRad = zoom.mag > 1 ? (zoomedVerticalFovOf(gameFovDeg, zoom.mag, CANVAS_W / CANVAS_H) * Math.PI) / 180 : hip
  return { zoomedVfovRad, d: zoomDivisor(w, zoom.shownLevel, zoom.amount) }
}

/**
 * aimHudAt: the aim at `frame` for the weapon of label key `labelKey` (its sight screen) with the zoom of `mags` and `timing`.
 * `mags` only changes `zoom.mag` (the camera's field): the overlay and the reticle read the
 * level and the fade, which do not depend on it. `weaponId` is the held weapon (its shots feed the bloom).
 * `gameFovDeg` is the viewer's field setting (`currentGameFov`): the game sizes the reticle by it.
 */
export function aimHudAt(doc: ReplayDocumentReady, xuid: string, frame: number, labelKey: string | null | undefined, mags: number[] | null, timing?: ScopeTiming | null, weaponId?: string | null, gameFovDeg = GAME_FOV_DEFAULT): AimHud {
  const zoom = zoomAt(doc, xuid, frame, mags, timing)
  // The sight screen is the IN-HAND object's own: `labelKey` is the label of what `weaponInHand`
  // holds at the whole frame (`stateFrame`), none while a skull or flag is carried, so a carry draws
  // no scope whatever weapon is stowed and whatever the film's zoom says.
  const gameScope = zoom.shownLevel > 0 && zoom.amount > 0 && gameScopeDrawn(labelKey)
  // The hip reticle's CUI screen sizes it from the fov-adjusted aim and bloom cones
  // (`fovadjustedaimassist_` / `fovadjustedbloom_adjustedconeincanvasunits`): a cone whose weap ui
  // flag is set keeps the unzoomed field, the others project through the zoomed one, and the angles
  // are divided by the zoom divisor (`reticleCones`, `coneZoomAt`).
  const weapon = reticleScreenOf(labelKey ?? undefined)?.weapon
  const bloom = bloomFractionAt(doc, xuid, frame, weaponId, weapon)
  // Not fed (2026-12-24, game footage): `canshootweapon` from the film's reloads (the game's reticle
  // stays at full brightness through a reload) and the intro from a hand change or a spawn (the
  // game's new reticle is whole in the next frame). The rules stay in `reticlePrims`; see docs/TODO.md.
  return { zoom, gameScope, reticleShown: true, sprint: sprintAt(doc, xuid, frame), alt: altModeAt(doc, xuid, frame, labelKey), bloom, charge: chargeAt(doc, xuid, frame, weapon?.chargeSeconds), vfovRad: (verticalFovOf(gameFovDeg) * Math.PI) / 180, coneZoom: coneZoomAt(weapon, zoom, gameFovDeg) }
}
