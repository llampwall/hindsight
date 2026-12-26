// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * padNavpointMarkers3d.ts — THE GAME'S PAD NAVPOINTS IN THE 3D SCENE, one marker per pad.
 *
 * The game marks every weapon pad with a small icon. An equipment or power-up pad's icon writes no
 * countdown (Jordan, 2026-11-21: its ring fills as the item's return nears). This layer draws the
 * same markers in the 3D view: one `CSS2DObject` per pad, positioned imperatively each frame.
 *
 * ON SCREEN: the icon is centered on the navpoint's anchor, `NAV_ANCHOR_RAISE_U` (0.45) world
 * units above the pad's origin (the script's world offset, Library pad-navpoint.md R3.3,
 * CONFIRMED; the icon has no screen offset). No marker draws a line down to its item: the thin
 * vertical line above an equipment pad's item is not the HUD's but the item's own pickup effect, a
 * world particle (effe 7e955dc0's prt3 dd5be119, infinite-library equipment-pad-line.md Round 2),
 * drawn by `Equipment3dLayer.paintPadItems`; a power weapon's badge has none either (Jordan's
 * captures, 2026-12-02, CONFIRMED).
 *
 * OCCLUSION: a shown pad marker has CanBeOccluded false (`hsc* c2cf3cf4` DoInitialSpawn 0x5f72,
 * DisplayNavpoint 0xd330; CONFIRMED, R3.1), so it draws through walls: this layer never hides or
 * dims a marker for occlusion.
 *
 * OFF SCREEN, DOCK OR VANISH: the game decides it per pad by its initial spawn delay (`hsc*
 * c2cf3cf4` DoInitialSpawn 0x5f72; CONFIRMED, R3.1): delay 0 (the default) calls
 * Navpoint_SetVisibleOffscreen(false) and the marker vanishes off screen; a delay above 0 keeps the
 * default true and the marker clamps onto the widget's rounded rectangle (`clampToClipBounds`, exe
 * 0x141471e50) in the offscreen state, when its anchor is off the screen, behind the camera, or on
 * screen outside the ClipBounds. I08 does not read a pad's initial spawn delay yet, so it stands in
 * with the item kind: power weapons dock, equipment and power-ups vanish (INFERRED: the Library
 * infers the delayed pads are the power weapons; docs/TODO.md item 19). Docked markers do not
 * stack, spread or ease: that `uihg` docking is for navpoints with a docking filter, which the pad
 * script never creates (R2.6, CONFIRMED).
 *
 * THE SIZES ARE THE GAME'S, FROM THE `nvpt` NAVPOINT TAG (`padnavpoint.json`): the icon's
 * width and height and its alpha, in the game's UI units,
 * scaled to the view through `cqh` (1cqh = 1% of the view height).
 *
 * THE COLOR of an equipment or power-up pad's item icon is the 3D HUD's weapon ink
 * (`--replay-hud-weapon`): the icon is a mask filled with it, as `WeaponIcon` tints its icons. A
 * power weapon's hex badge takes the navpoint's own tier inks (`NAV_TIER_INKS`, `padNavpoint3d`):
 * gold in the power tier, a black hex with a faint white outline and the timer while recharging.
 *
 * WHAT DRAWS WHEN follows each element's Draw Flags in the tag (`NAV_DRAW_FLAGS`): the hex in
 * every state, the arrow off screen only, the name and distance centered or aimed at only, the
 * timer never off screen; aimed at, the hex fades to 0.25 and the name and distance hide
 * (`navpointGroupAlpha`).
 *
 * A POWER WEAPON'S PAD shows the navpoint's hex badge, not the weapon's icon, with the weapon's
 * name and its distance stacked above it (the tag's group 2: "name_text" in Industry Demi, the
 * distance number in Normative Pro Bold Italic; Jordan's capture of 2026-11-22: "53.8m" over
 * "SHOCK RIFLE" over the hex). The name and distance show only while the marker is within the
 * widget's CenterScreenRadius of the screen's center (`navpointScreenRegion`), fading over
 * `NAV_STATE_FADE_S`; the whole marker fades in and out over `NAV_AUTO_FADE_S`; while the weapon
 * is not up, the hex carries its countdown below ("0:28", the tag's group 4: Industry Demi, size
 * 38, its capitals' top 45 UI units under the hex; Jordan's Vacancy capture, 2026-11-22), on
 * screen only (the timer's Draw Flags carry no offscreen bit). Equipment and power-up pads keep the item's icon. Racks and loose weapons get no
 * navpoint at all: only power weapons, which spawn on pads, carry one (Jordan, 2026-11-22).
 */
import * as THREE from 'three'
import type { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

import { Label } from './labelRenderer3d'
import { navpointOpacityCss, navpointOpacityFactor } from '../model/navpointOpacity'
import { COUNTDOWN_LETTERS, DISTANCE_LETTERS, type NavMark3d, type NavMarkPart } from './navMarks3d'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { padItemCenter, type PadSpot, type Pickups3dLayer } from './pickups3d'
import { POWERUP_CLASS } from './padGlow3d'
import { padIconRefFor, padNameFor } from '../layers/useReplayWeaponPads'
import { HUD_FONT_FAMILY } from '../ui/hudFonts'
import { REPLAY_TEXT } from '../i18n/i18n'
import {
  clampToClipBounds,
  fromUi,
  ndcToScreen,
  screenToNdc,
  shaderClampNdc,
  toUi,
  SCREEN_CENTER_X_UI,
  SCREEN_CENTER_Y_UI,
} from './padNavpointMath3d'
import {
  navpointDistanceScale,
  navpointDrawn,
  navpointGroupAlpha,
  navpointNumberText,
  navpointScreenRegion,
  navpointShown,
  navpointStateAt,
  navpointTier,
  NAV_ANCHOR_RAISE_U,
  NAV_AUTO_FADE_S,
  NAV_SCALE_NEAR,
  NAV_STATE_FADE_S,
  NAV_NUMBER_FORMAT,
  NAV_TIER_INKS,
  NAV_TIER_TINTS,
  navpointTintMatrix,
  type LinearRgba,
  type NavpointScreenState,
  type NavpointTier,
} from './padNavpoint3d'
import { frameToMs } from '@/lib/replay/replayLogic'
import { markLabelKind } from '../ui/hudPaintKinds'

/**
 * One navpoint UI unit as a share of the view height. The navpoint's units are those of a
 * 2160-unit screen, so `n` units are `n / 2160` of the height, in `cqh`.
 */
export const NAVPOINT_UI_HEIGHT = 2160
export const cq = (uiUnits: number): string => `${(uiUnits * 100) / NAVPOINT_UI_HEIGHT}cqh`

/** The distance (world units) at which docked icons are placed in front of the camera. */
const DOCK_DISTANCE = 50

/** One served frame of the navpoint's badge sprites (Go `NavpointSprite`). */
interface BadgeSprite {
  frame: number
  width: number
  height: number
  file: string
}

/**
 * The navpoint's hex badge (Go `NavpointBadge`, read from `nvpt` 259f5148 and its animations):
 * a filled hex, a hex outline and the item type's glyph; the arrow shows off screen only.
 */
interface NavpointBadge {
  fill: BadgeSprite
  outline: BadgeSprite
  glyphs: Record<string, BadgeSprite>
  arrow: BadgeSprite
}

/** The served pad-navpoint presentation (`padnavpoint.json`, the `nvpt` tag). */
interface NavpointStyle {
  /** The game's text for each pad item short name (`weaponicons.readPadItemNames`), when served. */
  itemNames?: Record<string, string>
  iconWidth: number
  iconHeight: number
  iconAlpha: number
  /** The text group's offset (UI units, negative up): the name's center, from the icon's top edge. */
  timerOffsetY: number
  /** The distance number's font size. */
  timerSize: number
  /** The name's font size; absent from sets built before 2026-11-22. */
  nameTextSize?: number
  numericTimerSize: number
  numericTimerOffsetY: number
  badge?: NavpointBadge
}

/**
 * The navpoint's text sizes are font sizes; drawn, a size-32 line's capitals stand about 31 UI
 * units tall (Jordan's capture of 2026-11-22: 6 px of 418). Both faces' capitals are 0.7 em (their
 * OS/2 tables), so the em is the size times this factor (32 x 1.4 x 0.7 = 31). Inferred from that
 * one capture, not read from the game.
 */
export const NAV_TEXT_EM_PER_SIZE = 1.4
/** The pitch of the name and distance lines, in ems: 46 UI units between their centers in the same capture. */
const NAV_TEXT_LINE_EM = 1.05

/** The distance line for `units` world units (the distance Number, Format 1): meters with one decimal and a unit, "53.8m". */
export function navpointDistanceText(units: number): string {
  return navpointNumberText(NAV_NUMBER_FORMAT.distance, units)
}

const HUD_SET = '/static/weapons-assets/halo_infinite/hud/'

/** The map spawner kinds whose navpoint shows the item's own icon (the "power" state). */
const ICON_SLOTS = new Set(['power', 'powerup', 'equipment'])

function isSprite(v: unknown): v is BadgeSprite {
  const s = v as BadgeSprite | null
  return !!s && typeof s.file === 'string' && s.file !== '' && s.width > 0 && s.height > 0
}

function badgeOf(v: unknown): NavpointBadge | undefined {
  const b = v as NavpointBadge | null
  if (!b || !isSprite(b.fill) || !isSprite(b.outline) || !isSprite(b.arrow) || !b.glyphs || !isSprite(b.glyphs.weapon)) return undefined
  return b
}

/** A layer of the marker drawn from one served sprite, centred on the marker. */
function spriteEl(s: BadgeSprite): HTMLDivElement {
  const el = document.createElement('div')
  el.style.cssText = `position:absolute;left:0;top:0;transform:translate(-50%,-50%);width:${cq(s.width)};height:${cq(s.height)};background:url("${HUD_SET}${s.file}") center / contain no-repeat;pointer-events:none;`
  return el
}

/**
 * The item icon's box inside the hex, UI units: the weapon glyph's drawn extent (42 of its 96-unit
 * sprite, NavpointGlyph-weapon.png) over the item icons' own fill of their box (about 0.95,
 * ActiveCamouflage.png and Thruster.png). The game's Active Camo glyph and Shock Rifle star read
 * the same size in solitude_tour (about half the hex's height). INFERRED: the glyph's sizing for
 * an item icon is not traced.
 */
const ITEM_GLYPH_UI = 44

/**
 * STAND-IN, 2026-12-03 (Jordan approved): the whole pad widget's factor K = P11 / (2 x
 * fovPixelScale) of the navpoint shader (shbc 2eaba1e7, CONFIRMED form; one K scales the hex, the
 * glyph and the text). fovPixelScale (view +0x17794 +0x144) is not traced, so K is the value
 * measured in solitude_tour (the power hex outline 50 UI tall at 6.5 to 46 m against our 63 at
 * scale 0.9). INFERRED: replace it with the traced formula. Whether it varies with FOV is OPEN.
 */
export const NAV_WIDGET_K = 0.79

/**
 * powerupShortName: a powerup's item-table short name (slot 7 of hsc* a35c6ce9, CONFIRMED), the
 * key of its text in `itemNames`, from its HUD icon's file; null for any other item.
 */
export function powerupShortName(iconUrl: string): string | null {
  if (/ActiveCamouflage/i.test(iconUrl)) return 'active_camo'
  if (/Overshield/i.test(iconUrl)) return 'overshield'
  if (/Translocator|Quantum/i.test(iconUrl)) return 'quantum'
  return null
}

/** A typed powerup's glyph stand-in: its HUD icon as a white mask, centred in the hex. */
function itemGlyphEl(icon: { url: string; mirrored: boolean }): HTMLDivElement {
  const el = document.createElement('div')
  const mask = `url("${icon.url}") center / contain no-repeat`
  el.style.cssText = `position:absolute;left:0;top:0;transform:translate(-50%,-50%)${icon.mirrored ? ' scaleX(-1)' : ''};width:${cq(ITEM_GLYPH_UI)};height:${cq(ITEM_GLYPH_UI)};background:#fff;pointer-events:none;`
  el.style.setProperty('-webkit-mask', mask)
  el.style.setProperty('mask', mask)
  return el
}

/**
 * inkedSpriteEl — a badge layer drawn as a mask of its sprite filled with the element's tier ink
 * (`paintInk`), as the objective navpoint draws its colored elements.
 */
function inkedSpriteEl(s: BadgeSprite): HTMLDivElement {
  const el = spriteEl(s)
  const mask = `url("${HUD_SET}${s.file}") center / contain no-repeat`
  el.style.background = 'none'
  el.style.setProperty('-webkit-mask', mask)
  el.style.setProperty('mask', mask)
  return el
}

/** The SVG filter ids made so far, one per tint (`tintFilter`). */
const tintFilters = new Map<string, string>()

/**
 * tintFilter returns the id of a document-level SVG filter that multiplies a sprite's own color
 * and alpha by `tint` (linear, `navpointTintMatrix`), making it the first time. The hex sprites
 * carry their own luminance (a grey fill, a white rim around a dark interior), so they are drawn as
 * images times the tier color, not as masks filled with it.
 */
export function tintFilter(tint: LinearRgba): string {
  const values = navpointTintMatrix(tint)
  let id = tintFilters.get(values)
  if (id) return id
  id = `it3d-navpoint-tint-${tintFilters.size}`
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;'
  const filter = document.createElementNS(ns, 'filter')
  filter.setAttribute('id', id)
  filter.setAttribute('color-interpolation-filters', 'linearRGB')
  const matrix = document.createElementNS(ns, 'feColorMatrix')
  matrix.setAttribute('type', 'matrix')
  matrix.setAttribute('values', values)
  filter.appendChild(matrix)
  svg.appendChild(filter)
  document.body.appendChild(svg)
  tintFilters.set(values, id)
  return id
}

/** paintTint draws a sprite layer times `tint`, or hides it when its tier does not draw it (null). */
function paintTint(el: HTMLElement, tint: LinearRgba | null): void {
  el.style.display = tint == null ? 'none' : ''
  if (tint != null) el.style.filter = `url(#${tintFilter(tint)})`
}

/** The power badge's tinted layers, recolored when the pad's tier changes. */
interface BadgeLayers {
  fill: HTMLDivElement
  outline: HTMLDivElement
  rechargeOutline: HTMLDivElement
  glyph: HTMLDivElement
  /** The hex's own group (fill, outlines, glyph), faded by the ScreenRegion state. */
  hex: HTMLDivElement
}

/** One marker: its projected element and the DOM the icon updates per frame. */
interface Marker {
  spot: PadSpot
  obj: CSS2DObject
  /** The icon image (its mode and orientation), or null when the pad has none (the marker is hidden). */
  icon: { url: string; mirrored: boolean } | null
  /** The icon box (raised above the anchor). */
  box: HTMLDivElement
  /** This frame: clamped to the ClipBounds (the offscreen state). */
  docked: boolean
  /** The screen direction (radians, y down) from the screen centre toward the item, when docked. */
  dockDir: number
  /** The off-screen arrow (the navpoint's rotated element), null without a served badge. */
  arrow: HTMLDivElement | null
  /** A power weapon's marker: the hex badge, at full size at any distance, with its distance line. */
  power: boolean
  /** The distance line of a power weapon's marker, and the text last written to it. */
  distance: HTMLDivElement | null
  distanceText: string
  /** The name and distance together, faded in while the marker is centered; and whether it is. */
  focus: HTMLDivElement | null
  focused: boolean
  /** The name label, and the text it shows while the item is up (empty while "incoming": the
   * script's `navpointIncomingText`, CONFIRMED empty by default, `navpointShown`'s header). */
  name: HTMLDivElement | null
  nameText: string
  /** This frame, on screen: the screen region by AimedAtRadius / CenterScreenRadius. */
  region: 'aimedat' | 'center' | 'onscreen'
  /** The whole marker's AutoFade opacity (0-1), and the value last written. */
  fade: number
  fadeWritten: number
  /** The countdown under a power weapon's hex while it is not up, and the text last written to it. */
  countdown: HTMLDivElement | null
  countdownText: string
  /** Off screen with nowhere to dock (equipment): not drawn this frame. */
  hidden: boolean
  /** The icon's last written scale, to skip redundant style writes. */
  scale: number
  /** A power weapon's badge layers and its tier last painted (null before the first paint). */
  badge: BadgeLayers | null
  tier: NavpointTier | null
  /** The tier a badged marker is painted in while its item is up (gold `power`, or `general`). */
  upTier: NavpointTier
  /** The screen state last written (the Draw Flags and ScreenRegion alphas follow it). */
  screenState: NavpointScreenState | null
  /** The groups' opacities now, easing to that state's as the elements' transitions do. */
  fades: { icon: GroupFade; text: GroupFade; timer: GroupFade }
  /** A badged marker's glyph: a powerup's HUD icon (white mask), or its sprite; neither: the weapon glyph. */
  glyphIcon?: { url: string; mirrored: boolean }
  glyphSprite?: BadgeSprite
}

/** GroupFade: a group's opacity on its way to `to`, linear over NAV_STATE_FADE_S (the element's CSS transition). */
export class GroupFade {
  now: number
  to: number
  private rate = 0

  constructor(at: number) {
    this.now = this.to = at
  }

  /** aim: the opacity to reach; at once when the marker was not on screen (`snap`: an element just shown has no transition). */
  aim(to: number, snap: boolean): void {
    if (to !== this.to) this.rate = Math.abs(to - this.to) / NAV_STATE_FADE_S
    this.to = to
    if (snap) this.now = to
  }

  step(seconds: number): void {
    const left = this.to - this.now
    const by = this.rate * seconds
    this.now = Math.abs(left) <= by ? this.to : this.now + Math.sign(left) * by
  }
}

/** A marker's fades before its first state: the elements' own starting opacities. */
const startFades = (): Marker['fades'] => ({ icon: new GroupFade(1), text: new GroupFade(0), timer: new GroupFade(1) })

/** A marker's per-frame fields at their initial values. */
const MARKER_INIT = { docked: false, dockDir: 0, distanceText: '', focused: false, region: 'onscreen', fade: 0, fadeWritten: -1, countdownText: '', hidden: false, scale: 1, tier: null, upTier: 'power', screenState: null, nameText: '' } as const

/** Scratch vectors for per-frame projection (avoids allocation). */
const _worldPos = new THREE.Vector3()
const _camPos = new THREE.Vector3()
const _dockedWorld = new THREE.Vector3()
const _anchor = new THREE.Vector3()

/** The layer of pad navpoint markers, one per pad the pickups layer draws. */
export class PadNavpoints3dLayer implements ActionLayer3d {
  private readonly ctx: ActionContext
  private readonly root: THREE.Object3D
  private readonly spots: readonly PadSpot[]
  private readonly markers: Marker[] = []
  private ready = false
  private shown = false
  private style: NavpointStyle | null = null
  private readonly frameMs: number
  /** The last update's time (performance.now), for the AutoFade step. */
  private lastNow: number | null = null

  constructor(ctx: ActionContext, pickups: Pickups3dLayer) {
    this.ctx = ctx
    this.root = ctx.root
    this.spots = pickups.spots
    this.frameMs = frameToMs(1, ctx.doc)
    this.styleLoad = this.loadStyle()
  }

  /** The style's fetch and the markers' build (never rejects). */
  private readonly styleLoad: Promise<void>

  /**
   * labelOf: a marker's label, hidden, in the layer's root; for a warm sample (`attach` false) no
   * label at all (nothing registered or placed), only the element, which is all a sample paints.
   */
  private labelOf(point: HTMLDivElement, attach: boolean): CSS2DObject {
    if (!attach) return { element: point } as unknown as CSS2DObject
    const obj = new Label(point)
    obj.visible = false
    this.root.add(obj)
    return obj
  }

  /**
   * hudWarmSamples: every look a marker on this map can show, built by the markers' own code
   * (`buildMarker`, `buildPower`) for the load's warm-up: each pad's marker, and a badged one in
   * each tier with its name, distance, countdown and docking arrow drawn. A pad's first marker drew
   * its first look mid-film otherwise (named `hud-pad-navpoint` in a freeze record).
   */
  async hudWarmSamples(): Promise<HTMLElement[]> {
    await this.styleLoad
    const style = this.style
    if (!style) return []
    const out: HTMLElement[] = []
    const seen = new Set<string>()
    for (const m of this.markers) {
      const key = m.badge ? `badge|${m.glyphIcon?.url ?? ''}|${m.glyphSprite ? JSON.stringify(m.glyphSprite) : ''}|${m.upTier}|${m.nameText}` : `icon|${m.icon?.url ?? ''}|${m.icon?.mirrored ?? false}`
      if (seen.has(key)) continue
      seen.add(key)
      if (!m.badge || !style.badge) {
        if (!m.icon) continue
        const s = this.buildMarker(m.spot, m.icon, style, false)
        if (s.arrow) s.arrow.style.display = ''
        out.push(s.obj.element)
        continue
      }
      for (const tier of Object.keys(NAV_TIER_INKS) as NavpointTier[]) {
        const s = this.buildPower(m.spot, style, style.badge, { icon: m.glyphIcon, sprite: m.glyphSprite, upTier: m.upTier, docks: m.power }, false)
        this.paintTier(s, tier)
        this.writeScreenState(s, 'aimedat')
        if (s.distance) s.distance.textContent = navpointDistanceText(12.3)
        if (s.countdown) {
          s.countdown.textContent = '0:30'
          s.countdown.style.display = ''
          s.countdown.style.visibility = ''
        }
        if (s.arrow) {
          s.arrow.style.display = ''
          s.arrow.style.transform = 'translate(-50%,-50%) rotate(0rad)'
        }
        out.push(s.obj.element)
      }
    }
    return out
  }

  /** loadStyle fetches the pad-navpoint presentation and builds the markers when it answers. */
  private async loadStyle(): Promise<void> {
    let style: NavpointStyle | null = null
    try {
      const res = await fetch('/static/weapons-assets/halo_infinite/hud/pad-navpoint.json')
      if (res.ok) {
        const data = (await res.json()) as NavpointStyle | null
        if (data && data.iconWidth > 0 && data.iconHeight > 0) style = { ...data, badge: badgeOf(data.badge) }
      }
    } catch {
      // The set may predate the navpoint asset: no markers, never an error.
    }
    if (!style) return
    this.style = style
    const titleSlug = this.ctx.doc.titleSlug ?? 'halo_infinite'
    for (const spot of this.spots) {
      // Only the pads (power weapon, powerup, equipment spawners) carry a navpoint; racks and loose
      // weapons have none.
      if (!ICON_SLOTS.has(spot.slot ?? '')) continue
      // A power weapon shows the hex badge with its name and distance, never its own icon.
      if (spot.slot === 'power' && style.badge) {
        this.markers.push(this.buildPower(spot, style, style.badge))
        continue
      }
      const icon = padIconRefFor(spot.pad.weapon, this.ctx.doc.weaponLabels, titleSlug)
      if (!icon) continue // no game icon for this item: the marker is not drawn, nothing is invented.
      // Powerup and equipment pads wear the same hex (every pad tier runs nvpt 259f5148). The glyph
      // and tier are MPEquipmentPlacement's (hsc* b1cdc4ba 0x8f98 and 0x8cef, CONFIRMED,
      // new-decoder-manager 2026-12-03): a PowerUp-class pad is gold, and Camo, Overshield and the
      // Quantum Translocator take their own type glyphs (bitm 2ad12429 frames 14, 15, 16); every
      // other item is the "equipment" cube (frame 6) in the general ink. solitude_tour 6.5 and 101 s
      // show Active Camo as a gold hex around its striped helmet, with name and distance. Frames
      // 14-16 are not exported yet: those three draw their HUD icon instead, which carries the same
      // picture (INFERRED stand-in). A powerup docks off screen like a power weapon (a delayed pad,
      // INFERRED); equipment vanishes off screen (initial spawn delay 0, INFERRED).
      // A base equipment pad (Thruster, Repulsor, Grappleshot, Threat Sensor, Drop Wall...) shows no
      // HUD marker at all: the script enables the hex only when the placement's isMessagingVisible
      // is set (hsc* c2cf3cf4 0xdadb / 0xdbf4, CONFIRMED), which ranked base-equipment placements
      // leave off (INFERRED, Jordan's play). What those pads show is the item's own pickup effect
      // (effe 7e955dc0: its line and world icon, depth-tested, camera range 1 to 15 u), drawn by
      // equipment3d / gameShotEffects3d, so walls hide it and it is gone past 15 u.
      // The class is the pad's resolved row's (Go internal/placed: map.mvar + game variant), never the
      // spawner's Forge type or the item's icon name.
      const powerup = spot.equipClass === POWERUP_CLASS
      if (!powerup) continue
      if (style.badge) {
        this.markers.push(this.buildPower(spot, style, style.badge, { icon, upTier: 'power', docks: true }))
        continue
      }
      this.markers.push(this.buildMarker(spot, icon, style))
    }
    this.ready = true
  }

  /** buildMarker makes one marker's element and its DOM (the icon) once. */
  private buildMarker(spot: PadSpot, icon: { url: string; mirrored: boolean }, style: NavpointStyle, attach = true): Marker {
    const point = markLabelKind(document.createElement('div'), 'padNavpoint')
    point.style.cssText = `width:0;height:0;opacity:${navpointOpacityCss()};`

    // The icon box, centred on the anchor (no screen offset, R3.3). The CSS2DRenderer centres the
    // element on the projected point.
    const box = document.createElement('div')
    box.style.cssText = `position:absolute;left:0;top:0;transform:translate(-50%,-50%);width:${cq(style.iconWidth)};height:${cq(style.iconHeight)};opacity:${style.iconAlpha};font-family:${HUD_FONT_FAMILY};`

    // The icon: a mask filled with the HUD's weapon ink.
    const img = document.createElement('span')
    const mask = `url("${icon.url}") center / contain no-repeat`
    img.style.cssText = `display:block;width:100%;height:100%;background:var(--replay-hud-weapon,#c7ebfa);-webkit-mask:${mask};mask:${mask};${icon.mirrored ? 'transform:scaleX(-1);' : ''}`
    box.appendChild(img)
    // No line down to the item: the one the game shows is the item's own pickup effect (header).

    point.appendChild(box)
    const arrow = this.style?.badge ? this.arrowEl(this.style.badge, point) : null
    const obj = this.labelOf(point, attach)
    return { ...MARKER_INIT, fades: startFades(), spot, obj, icon: { url: icon.url, mirrored: icon.mirrored }, box, arrow, power: false, distance: null, focus: null, name: null, countdown: null, badge: null }
  }

  /**
   * buildPower makes a power weapon's marker: in the icon's box, the filled hex, its outline and
   * the "weapon" glyph (draw order 0, 3, 5); above the box, the weapon's name and over it the
   * distance.
   */
  private buildPower(spot: PadSpot, style: NavpointStyle, badge: NavpointBadge, item?: { icon?: { url: string; mirrored: boolean }; sprite?: BadgeSprite; upTier: NavpointTier; docks: boolean }, attach = true): Marker {
    const point = markLabelKind(document.createElement('div'), 'padNavpoint')
    point.style.cssText = `width:0;height:0;opacity:${navpointOpacityCss()};`
    // Centred on the anchor, like the item icon (no screen offset on the icon group, R3.3).
    const box = document.createElement('div')
    box.style.cssText = `position:absolute;left:0;top:0;transform:translate(-50%,-50%);width:${cq(style.iconWidth)};height:${cq(style.iconHeight)};pointer-events:none;`
    const hex = document.createElement('div')
    hex.style.cssText = `position:absolute;left:50%;top:50%;width:0;height:0;transition:opacity ${NAV_STATE_FADE_S}s linear;`
    // Draw order: fill (z 0), the recharging outline (c6e3db3c, z 2), the outline (z 3), the glyph
    // (z 5). Each is its sprite times the tier's tint (`paintTint`), not a mask.
    const layers: BadgeLayers = {
      fill: spriteEl(badge.fill),
      rechargeOutline: spriteEl(badge.outline),
      outline: spriteEl(badge.outline),
      glyph: item?.icon ? itemGlyphEl(item.icon) : spriteEl(item?.sprite ?? badge.glyphs.weapon),
      hex,
    }
    for (const el of [layers.fill, layers.rechargeOutline, layers.outline, layers.glyph]) hex.appendChild(el)
    box.appendChild(hex)

    // The text group: its first line (the name) centered `timerOffsetY` above the box's top edge,
    // the distance one line above it; both in one layer that fades with the aim (`focus`).
    const focus = document.createElement('div')
    focus.style.cssText = `position:absolute;left:0;top:0;width:100%;height:100%;opacity:0;transition:opacity ${NAV_STATE_FADE_S}s linear;pointer-events:none;`
    box.appendChild(focus)
    const nameEm = (style.nameTextSize ?? style.timerSize) * NAV_TEXT_EM_PER_SIZE
    const distanceEm = style.timerSize * NAV_TEXT_EM_PER_SIZE
    const textLine = (font: string, em: number, top: string, parent: HTMLDivElement): HTMLDivElement => {
      const el = document.createElement('div')
      el.style.cssText = `position:absolute;left:50%;top:${top};transform:translate(-50%,-50%);white-space:nowrap;line-height:1;color:#fff;font:${font};font-size:${cq(em)};text-transform:uppercase;pointer-events:none;`
      parent.appendChild(el)
      return el
    }
    const name = textLine(`600 1em Industry, ${HUD_FONT_FAMILY}`, nameEm, cq(style.timerOffsetY), focus)
    // A powerup's name is the game's text for its item-table short name (`itemNames`, read from
    // the string tables); a weapon keeps its label.
    const short = item?.icon ? powerupShortName(item.icon.url) : null
    const nameText = (short && style.itemNames?.[short]) || padNameFor(spot.pad.weapon, this.ctx.doc.weaponLabels, REPLAY_TEXT.en, 'en').split(/\s*\/\s*/)[0]
    name.textContent = nameText
    const distance = textLine(`italic 700 1em 'Normative Pro', ${HUD_FONT_FAMILY}`, distanceEm, cq(style.timerOffsetY - NAV_TEXT_LINE_EM * nameEm), focus)
    distance.style.textTransform = 'none'
    // The countdown: its capitals' top `numericTimerOffsetY` under the box's bottom edge (its
    // center half a capital lower; capitals are 0.7 em), hidden while the weapon is up.
    const countEm = style.numericTimerSize * NAV_TEXT_EM_PER_SIZE
    const countdown = textLine(`600 1em Industry, ${HUD_FONT_FAMILY}`, countEm, `calc(100% + ${cq(style.numericTimerOffsetY + 0.35 * countEm)})`, box)
    countdown.style.display = 'none'
    countdown.style.transition = `opacity ${NAV_STATE_FADE_S}s linear`
    // No leader line under a power weapon's badge (Jordan's real-game captures and the Library's
    // footage check, 2026-12-02, CONFIRMED; the navpoint pass has no line primitive, R2.7).

    point.appendChild(box)
    const arrow = this.arrowEl(badge, point)
    const obj = this.labelOf(point, attach)
    const upTier = item?.upTier ?? 'power'
    const m: Marker = { ...MARKER_INIT, fades: startFades(), spot, obj, icon: null, box, arrow, power: item?.docks ?? true, distance, focus, name, nameText, countdown, badge: layers, upTier, glyphIcon: item?.icon, glyphSprite: item?.sprite }
    this.paintTier(m, upTier)
    return m
  }

  /** paintTier inks a power marker's badge, arrow, distance and timer for `tier` (`NAV_TIER_INKS`). */
  private paintTier(m: Marker, tier: NavpointTier): void {
    if (m.tier === tier || !m.badge) return
    const inks = NAV_TIER_INKS[tier]
    const tints = NAV_TIER_TINTS[tier]
    paintTint(m.badge.fill, tints.fill)
    paintTint(m.badge.outline, tints.outline)
    paintTint(m.badge.rechargeOutline, tints.rechargeOutline)
    paintTint(m.badge.glyph, tints.glyph)
    if (m.arrow) m.arrow.style.background = inks.arrow
    if (m.distance) m.distance.style.color = inks.distance
    if (m.countdown && inks.timer) m.countdown.style.color = inks.timer
    m.tier = tier
  }

  /** arrowEl adds the off-screen arrow to a marker, hidden until the marker docks. */
  private arrowEl(badge: NavpointBadge, point: HTMLDivElement): HTMLDivElement {
    const arrow = inkedSpriteEl(badge.arrow)
    arrow.style.background = NAV_TIER_INKS.power.arrow
    arrow.style.display = 'none'
    point.appendChild(arrow)
    return arrow
  }

  /**
   * update places each marker at its pad's drawn point, once per frame. A power weapon's marker
   * whose anchor is off screen, behind the camera, or outside the ClipBounds is clamped onto the
   * widget's rounded rectangle (`clampToClipBounds`) in the offscreen state; docked markers keep
   * their own clamped points (no stacking, spreading or ease: Library pad-navpoint.md R2.6).
   */
  update(frame: number): void {
    const shown = this.ctx.inputs().show.weaponPads
    if (shown === this.shown && !this.ready) return
    this.shown = shown
    const now = performance.now()
    const dt = this.lastNow == null ? 0 : Math.max(0, (now - this.lastNow) / 1000)
    this.lastNow = now
    if (!this.ready || !shown || !this.style) {
      for (const m of this.markers) {
        m.obj.visible = false
        m.fade = 0
      }
      return
    }
    const project = this.ctx.projectToScreen
    const screenToWorld = this.ctx.screenToWorld

    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i]
      padItemCenter(m.spot, frame, null, null, null, null, null, _worldPos)
      m.hidden = false
      m.docked = false
      // TAKEN, AND NO RETURN KNOWN: no waypoint over the empty pad (`navpointShown`), for every
      // pad, not only power weapons: the game's marker "disappears once the item has been taken"
      // (pickup-pads.md, "Timing"). The Grappleshot's icon stayed over its empty pad on 2b58d3c0.
      const nav = navpointStateAt(m.spot.pad, frame, this.frameMs)
      if (!navpointShown(nav)) {
        m.hidden = true
        continue
      }
      if (m.badge) {
        this.writeDistance(m, _worldPos)
        this.writeCountdown(m, nav.seconds)
        const tier = navpointTier(m.countdownText)
        this.paintTier(m, tier === 'power' ? m.upTier : tier)
        // "Incoming" (recharging): the script's text is CONFIG.navpointIncomingText, empty by
        // default and not overridden by either pad class (navpointShown's header, CONFIRMED) — the
        // name label is blank while the countdown runs, not the item's name.
        if (m.name) {
          const text = tier === 'recharging' ? '' : m.nameText
          if (m.name.textContent !== text) m.name.textContent = text
        }
      }

      this.anchorOf(m, _anchor)
      if (!project || !screenToWorld) {
        m.obj.position.copy(_anchor)
        continue
      }

      if (!m.power) {
        // VisibleOffscreen false (the stand-in for an initial spawn delay of 0, INFERRED; see the
        // header): the marker vanishes off screen.
        const screen = project([_anchor.x, _anchor.y, _anchor.z])
        m.hidden = !screen || screen[0] < -0.02 || screen[0] > 1.02 || screen[1] < -0.02 || screen[1] > 1.02
        if (!m.hidden) this.placeRaised(m, project)
        continue
      }

      // A power weapon (VisibleOffscreen true, the stand-in for a delayed pad, INFERRED): the widget
      // clamps its anchor onto the ClipBounds' rounded rectangle when it is outside it, on screen or
      // not (0x1415a31ef, R2.3).
      const aspect = this.viewAspect()
      const screen = project([_anchor.x, _anchor.y, _anchor.z])
      let ux: number
      let uy: number
      if (!screen) {
        // Behind the camera: dock in the mirrored direction (I08's rule, kept; how the game projects
        // a point behind the camera is not ported).
        this.ctx.cameraPosition?.(_camPos)
        const dx = _anchor.x - _camPos.x
        const dy = _anchor.y - _camPos.y
        const dist = Math.sqrt(dx * dx + dy * dy)
        if (dist <= 0.001) {
          m.hidden = true
          continue
        }
        ux = SCREEN_CENTER_X_UI + (dx / dist) * 1e5
        uy = SCREEN_CENTER_Y_UI - (dy / dist) * 1e5
      } else {
        ;[ux, uy] = toUi(screen[0], screen[1], aspect)
      }
      // The CPU test picks the screen state (offscreen: arrow on, ScaleNear); the vertex shader's
      // own clamp places the drawn marker (`shaderClampNdc`). A point inside the shader's rounded
      // rectangle draws at its own position even when the CPU test calls it offscreen.
      const offscreen = !screen || clampToClipBounds(ux, uy).clamped
      const [ex, ey] = screenToNdc(...fromUi(ux, uy, aspect))
      const p = shaderClampNdc(ex, ey)
      m.docked = offscreen
      if (offscreen) m.dockDir = Math.atan2(uy - SCREEN_CENTER_Y_UI, ux - SCREEN_CENTER_X_UI)
      if (p.moved || !screen) {
        const [nx, ny] = ndcToScreen(p.x, p.y)
        screenToWorld(nx, ny, DOCK_DISTANCE, _dockedWorld)
        m.obj.position.copy(_dockedWorld)
      } else {
        this.placeRaised(m, project)
      }
    }

    // Each element by its Draw Flags in the marker's screen state, the ScreenRegion alphas, and the
    // whole marker's AutoFade in and out (NAV_AUTO_FADE_S, linear INFERRED).
    const step = dt / NAV_AUTO_FADE_S
    for (const m of this.markers) {
      const wasShown = m.obj.visible
      for (const f of Object.values(m.fades)) f.step(dt)
      m.fade = m.hidden ? Math.max(0, m.fade - step) : Math.min(1, m.fade + step)
      m.obj.visible = m.fade > 0
      if (Math.abs(m.fade - m.fadeWritten) > 0.001) {
        // The AutoFade times the HUD Marker Opacity setting's token (`navpointOpacity`).
        m.obj.element.style.opacity = navpointOpacityCss(m.fade)
        m.fadeWritten = m.fade
      }
      // Fading out, the marker stays where it last was, in its last state.
      if (m.hidden) continue
      const docked = m.docked
      // Clamped to the ClipBounds, the marker stays at ScaleNear (I08's rule, kept).
      if (docked) this.setIconScale(m, NAV_SCALE_NEAR)
      const state: NavpointScreenState = docked ? 'offscreen' : m.region
      if (state !== m.screenState) this.writeScreenState(m, state, !wasShown)
      // The arrow's frame points down (+y on screen): turn it toward the item.
      if (docked && m.arrow) m.arrow.style.transform = `translate(-50%,-50%) rotate(${m.dockDir - Math.PI / 2}rad)`
    }
  }

  /**
   * viewAspect is the projection's width over its height: the exported file's during a video export
   * (`ActionContext.exportAspect`: the export camera's, so docking and the screen region follow the
   * file, not the on-screen view), else the view's (16:9 before it lays out).
   */
  private viewAspect(): number {
    const exported = this.ctx.exportAspect?.()
    if (exported) return exported
    const [width, height] = this.ctx.viewSize?.() ?? [0, 0]
    return width > 0 && height > 0 ? width / height : 16 / 9
  }

  /**
   * anchorOf writes the marker's anchor: the pad's origin (`spot.feet`, three axes, +Y up) raised
   * by NAV_ANCHOR_RAISE_U world units (the script's world offset, R3.3, CONFIRMED).
   */
  private anchorOf(m: Marker, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(m.spot.feet).setY(m.spot.feet.y + NAV_ANCHOR_RAISE_U)
  }

  /**
   * writeScreenState shows each of a marker's elements by its Draw Flags (`NAV_DRAW_FLAGS`) in
   * `state`, at the ScreenRegion group alphas: the arrow off screen only, the name and distance
   * centered or aimed at only, the timer never off screen, the badge always. `snap`: the marker was
   * not on screen, so nothing eases.
   */
  private writeScreenState(m: Marker, state: NavpointScreenState, snap = true): void {
    const alpha = navpointGroupAlpha(state)
    m.fades.icon.aim(alpha.icon, snap)
    m.fades.text.aim(navpointDrawn('text', state) ? alpha.text : 0, snap)
    m.fades.timer.aim(alpha.timer, snap)
    if (m.arrow) m.arrow.style.display = navpointDrawn('arrow', state) ? '' : 'none'
    if (m.badge) m.badge.hex.style.opacity = String(alpha.icon)
    if (m.focus) {
      const focused = navpointDrawn('text', state)
      m.focus.style.opacity = focused ? String(alpha.text) : '0'
      m.focused = focused
    }
    if (m.countdown) {
      m.countdown.style.visibility = navpointDrawn('timer', state) ? '' : 'hidden'
      m.countdown.style.opacity = String(alpha.timer)
    }
    m.screenState = state
  }

  /**
   * placeRaised places an on-screen pad icon centered on its anchor (`anchorOf`, already written to
   * `_anchor` by `update`), sized by its distance from the camera.
   */
  private placeRaised(m: Marker, project: NonNullable<ActionContext['projectToScreen']>): void {
    m.obj.position.copy(_anchor)
    // Every pad marker, power weapons included, scales with its distance by the shader's curve
    // (`navpointDistanceScale`, R3.2/R4: blend 1 for every pad; CONFIRMED). Absolute size INFERRED.
    this.ctx.cameraPosition?.(_camPos)
    this.setIconScale(m, navpointDistanceScale(_camPos.distanceTo(_anchor)))
    const a = project([_anchor.x, _anchor.y, _anchor.z])
    const aspect = this.viewAspect()
    // The screen region: the anchor's offset from the screen center in UI units (2160-unit
    // height) against AimedAtRadius and CenterScreenRadius (0x1415a31ef, CONFIRMED).
    m.region = a ? navpointScreenRegion((a[0] - 0.5) * aspect * NAVPOINT_UI_HEIGHT, (a[1] - 0.5) * NAVPOINT_UI_HEIGHT) : 'onscreen'
  }

  /**
   * writeDistance writes a power weapon's distance from the camera to its item, in meters with one
   * decimal ("53.8m"), when it changed. The camera stands in for the player's eye (inferred: the
   * game measures from the player).
   */
  private writeDistance(m: Marker, item: THREE.Vector3): void {
    if (!m.distance || !this.ctx.cameraPosition) return
    this.ctx.cameraPosition(_camPos)
    const text = navpointDistanceText(_camPos.distanceTo(item))
    if (text !== m.distanceText) {
      m.distance.textContent = text
      m.distanceText = text
    }
  }

  /** writeCountdown writes a power weapon's countdown (`seconds`, `navpointStateAt`) under its hex while it is not up, when it changed. */
  private writeCountdown(m: Marker, seconds: number | null): void {
    if (!m.countdown) return
    const text = navpointNumberText(NAV_NUMBER_FORMAT.timer, seconds)
    if (text === m.countdownText) return
    m.countdown.textContent = text
    if ((text === '') !== (m.countdownText === '')) m.countdown.style.display = text === '' ? 'none' : ''
    m.countdownText = text
  }

  /**
   * setIconScale sizes the marker at `scale`: an item icon's box at `scale` times the navpoint's
   * icon size; a power weapon's whole badge (hex, name, distance, countdown) through a CSS scale,
   * as the shader scales every element of the navpoint by one per-navpoint factor (R4.2).
   */
  private setIconScale(m: Marker, scale: number): void {
    if (!this.style || Math.abs(scale - m.scale) < 0.01) return
    if (m.badge) {
      m.box.style.transform = `translate(-50%,-50%) scale(${(scale * NAV_WIDGET_K).toFixed(3)})`
    } else {
      m.box.style.width = cq(this.style.iconWidth * scale)
      m.box.style.height = cq(this.style.iconHeight * scale)
    }
    m.scale = scale
  }

  /**
   * navMarks: each marker shown at the last `update`, as the parts its DOM shows (`navMarks3d`):
   * the hex layers in their tier's tints, the name and distance, the countdown and the arrow by
   * the screen state's Draw Flags and group alphas (`live`: the alphas as they ease, `GroupFade`),
   * at the marker's scale and AutoFade opacity.
   */
  navMarks(out: NavMark3d[], live = false): void {
    const style = this.style
    if (!style) return
    for (const m of this.markers) {
      if (!m.obj.visible || m.fade <= 0) continue
      const mark = this.markOf(m, style, live)
      if (live || mark.parts.length > 0) out.push(mark)
    }
  }

  /** navMarkLooks: each marker in every tier it can take, aimed at with all its texts, then docked with its arrow. */
  async navMarkLooks(): Promise<NavMark3d[]> {
    await this.styleLoad
    const style = this.style
    if (!style) return []
    return this.markers.flatMap((m) => {
      const tiers: (NavpointTier | null)[] = m.badge ? (Object.keys(NAV_TIER_INKS) as NavpointTier[]) : [null]
      return tiers.flatMap((tier) => (['aimedat', 'offscreen'] as const).map((screenState) =>
        this.markOf({ ...m, tier, screenState, dockDir: 0, fade: 1, distanceText: DISTANCE_LETTERS, countdownText: COUNTDOWN_LETTERS }, style, false)))
    })
  }

  /** markOf: a marker as its state shows it. */
  private markOf(m: Marker, style: NavpointStyle, live: boolean): NavMark3d {
    const state: NavpointScreenState = m.screenState ?? 'onscreen'
    const { icon, text, timer } = m.fades
    const alpha = live ? { icon: icon.now, text: text.now, timer: timer.now } : navpointGroupAlpha(state)
    const parts: NavMarkPart[] = []
    let scale = 1
    if (m.badge && m.tier) {
      scale = m.scale * NAV_WIDGET_K
      const tints = NAV_TIER_TINTS[m.tier]
      const inks = NAV_TIER_INKS[m.tier]
      const badge = style.badge
      if (badge) {
        const sprite = (s: BadgeSprite, tint: LinearRgba | null) => {
          if (tint) parts.push({ kind: 'image', url: `${HUD_SET}${s.file}`, width: s.width, height: s.height, dx: 0, dy: 0, tint, alpha: alpha.icon })
        }
        sprite(badge.fill, tints.fill)
        sprite(badge.outline, tints.rechargeOutline)
        sprite(badge.outline, tints.outline)
        const item = m.glyphIcon
        if (item) parts.push({ kind: 'image', url: item.url, width: ITEM_GLYPH_UI, height: ITEM_GLYPH_UI, dx: 0, dy: 0, mirrored: item.mirrored, ink: '#fff', alpha: alpha.icon })
        else sprite(m.glyphSprite ?? badge.glyphs.weapon, tints.glyph)
      }
      const top = -style.iconHeight / 2
      const nameEm = (style.nameTextSize ?? style.timerSize) * NAV_TEXT_EM_PER_SIZE
      if (live ? alpha.text > 0 : navpointDrawn('text', state)) {
        const name = m.name?.textContent ?? ''
        if (name) parts.push({ kind: 'text', text: name.toUpperCase(), font: `600 Industry, ${HUD_FONT_FAMILY}`, em: nameEm, color: '#fff', dx: 0, dy: top + style.timerOffsetY, alpha: alpha.text })
        if (m.distanceText) parts.push({ kind: 'text', text: m.distanceText, font: `italic 700 'Normative Pro', ${HUD_FONT_FAMILY}`, em: style.timerSize * NAV_TEXT_EM_PER_SIZE, color: inks.distance, dx: 0, dy: top + style.timerOffsetY - NAV_TEXT_LINE_EM * nameEm, alpha: alpha.text })
      }
      if (m.countdownText && navpointDrawn('timer', state)) {
        const countEm = style.numericTimerSize * NAV_TEXT_EM_PER_SIZE
        parts.push({ kind: 'text', text: m.countdownText.toUpperCase(), font: `600 Industry, ${HUD_FONT_FAMILY}`, em: countEm, color: inks.timer ?? NAV_TIER_INKS.recharging.timer ?? '#fff', dx: 0, dy: style.iconHeight / 2 + style.numericTimerOffsetY + 0.35 * countEm, alpha: alpha.timer })
      }
    } else if (m.icon) {
      // The item icon: a mask in the HUD's weapon ink, its box sized by the marker's scale.
      parts.push({ kind: 'image', url: m.icon.url, width: style.iconWidth * m.scale, height: style.iconHeight * m.scale, dx: 0, dy: 0, mirrored: m.icon.mirrored, ink: 'var(--replay-hud-weapon,#c7ebfa)', alpha: style.iconAlpha })
    }
    // The arrow is the point's own child, outside the scaled box: its parts are listed unscaled
    // by dividing its size by the box's scale.
    if (m.arrow && style.badge && navpointDrawn('arrow', state)) {
      const a = style.badge.arrow
      const ink = NAV_TIER_INKS[m.tier ?? 'power'].arrow
      parts.push({ kind: 'image', url: `${HUD_SET}${a.file}`, width: a.width / scale, height: a.height / scale, dx: 0, dy: 0, rotate: m.dockDir - Math.PI / 2, ink, alpha: 1 })
    }
    return { obj: m.obj, scale, opacity: Math.min(1, m.fade) * navpointOpacityFactor(), parts }
  }

  /** navMarkFiles: every sprite and item icon the markers may paint. */
  navMarkFiles(): string[] {
    const files = new Set<string>()
    const b = this.style?.badge
    if (b) for (const s of [b.fill, b.outline, b.arrow, ...Object.values(b.glyphs)]) if (isSprite(s)) files.add(`${HUD_SET}${s.file}`)
    for (const m of this.markers) {
      if (m.icon) files.add(m.icon.url)
      if (m.glyphIcon) files.add(m.glyphIcon.url)
    }
    return [...files]
  }

  dispose(): void {
    for (const m of this.markers) {
      m.obj.element.remove()
      m.obj.removeFromParent()
    }
    this.markers.length = 0
  }
}
