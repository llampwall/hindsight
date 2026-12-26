// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * objectiveNavpoints3d.ts — THE OBJECTIVE WAYPOINT over each CTF flag and the Oddball: the game's
 * `mp_deliver_object` navpoint (`objective-navpoint.json`, Go `weaponicons/objective_navpoint.go`,
 * Library `docs/research/objective-navpoint.md`), screen-sized like the ping markers.
 *
 * A waypoint is the fill, the outline and the white glyph (flag or skull) stacked in the
 * navpoint's z-order at its sizes (UI units of a 2160-unit screen), the shape and color by the
 * ownership state the viewpoint sees (`objectiveOwnershipOf`: a diamond in white for nobody's
 * object or in the enemy team's color, a circle in the viewpoint's team color), with the distance
 * (meters, one decimal) at the navpoint's distance group, 80 UI units below, in its color. The
 * enemy and friendly inks are the viewpoint's team colors, as the ping markers draw "enemy".
 *
 * It stands where the engine puts a navpoint parented to an object (the exe's 0x1414723d0,
 * `objectiveNavpointModel3d` header): at the drawn model's `chud_nav_point` (the copy on the
 * ground, or the one in the carrier's hand; the weapon index's `navpoint_markers`), raised by
 * `navpointLift` (the flag 0, the ball 0.1 - 0.25 x 0.328084). Without the model or the marker (a
 * library built before them, a carrier in first person) it stands at the object's center as the
 * objectives layer places it. Off screen it docks on the game's rounded-rectangle clamp
 * (`gameClampPoint`, same shape as the pad navpoints) with the navpoint's arrow, as the pings do.
 *
 * THE CARRIER'S NAVPOINT (`mp_object_carrier`): over the carrying Spartan, at his `chud_nav_point`
 * (on b_pedestal, through his drawn bones) no higher than his `head` + 0.125, plus the script's 0.3,
 * drawn 125 UI units above that point with the player template's objective art (fill, outline and
 * ring by `objective_affiliation`, the outlined glyph by `objective_type`). Not drawn where his body
 * is not (first person on him: the game hides it from the carrier), nor docked off screen.
 *
 * LOAD: the style, the anchors and every image are fetched and decoded in `prepareEffects` (awaited
 * before the warm-up) and the markers are made then, hidden; nothing is drawn in WebGL, so no
 * program links. NOT DRAWN: the carrier navpoint's label.
 *
 * FLAGS: the label group shows the CTF parcel's word for the flag's state and the viewpoint's side
 * (`flagLabelFor`: DEFEND, DELIVER, CAPTURE, RETURN), and a dropped flag's radial meter shows the
 * return time still to run (`flagReturnRemaining`: full at the drop, draining to empty) in the
 * flag's ownership ink.
 *
 * THE CAPTURE RING (`zoneMeter3d`): a zone with a running gauge shows the template's radial meter
 * of its ownership (the diamond's for neutral and enemy, the circle's for friendly), filled to the
 * gauge, in the pushing side's ink (`has_progress`: navpoint_white with no side named). It rides
 * the waypoint in the world and in the dock (the meters' draw flags include `docked`).
 *
 * ZONES (`mp_control_area`, nvpt c21396d4 on template d8bbeda5): the label group (0, -75 UI units,
 * industry_demi f7e5726e size 36) shows the `has_text` state the viewed player sees
 * (`zoneDock3d.zoneTextStateFor`: CAPTURE, CAPTURING, DEFEND, CONTESTED). The zone he stands in
 * leaves the world and docks in the uihg 2D row above the reticle (`zoneDock3d.dockSlot`), with its
 * label and without its distance (the distance group carries no `docked` draw flag).
 */
import * as THREE from 'three'
import type { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

import { teamTokenCssVar } from '@/features/match-view/teamSeriesColor'

import { HUD_FONT_FAMILY } from '../ui/hudFonts'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import type { BodyMarker } from './heldEquipment3d'
import { IndexField } from './indexField3d'
import { Label } from './labelRenderer3d'
import { navpointOpacityCss, navpointOpacityFactor } from '../model/navpointOpacity'
import { DISTANCE_LETTERS, type NavMark3d, type NavMarkPart } from './navMarks3d'
import {
  ballHiddenForViewer,
  carrierAffiliationOf,
  carrierImages,
  headClamped,
  navpointLift,
  objectiveImageFiles,
  objectiveImages,
  objectiveOwnershipOf,
  objectiveStyleOf,
  parseObjectiveAnchors,
  zoneGlyphSprite,
  zoneImages,
  zoneMeterSprite,
  zoneOwnershipOf,
  FLAG_LABEL_TEXT,
  flagLabelFor,
  flagReturnRemaining,
  type ObjectiveAnchors,
  type ObjectiveNavpointStyle,
  type ObjectiveOwnership,
  type ObjectiveSprite,
} from './objectiveNavpointModel3d'
import type { ObjectiveMark, Objectives3dLayer } from './objectives3d'
import { objectivesShown } from './objectives3dModel'
import { resolveToken } from '@/lib/accessibility/resolveToken'
import { srgbToLinear } from './gameTonemap3d'
import { NAV_SCALE_NEAR, navpointDistanceScale, type LinearRgba } from './padNavpoint3d'
import { cq, NAV_TEXT_EM_PER_SIZE, NAV_WIDGET_K, navpointDistanceText, tintFilter } from './padNavpointMarkers3d'
import { DOCK_CENTER_X, DOCK_CENTER_Y, gameClampPoint } from './padNavpointMath3d'
import { dockEase, dockSlot, insideZone, ZONE_LABEL_TEXT, zoneTextStateFor } from './zoneDock3d'
import { METER_STEPS, meterMaskUrl, meterStep, readMeterSource } from './zoneMeter3d'
import { markLabelKind } from '../ui/hudPaintKinds'

const HUD_SET = '/static/weapons-assets/halo_infinite/hud/'

/** The distance (u) in front of the camera at which a docked waypoint is placed (the pings' own). */
const DOCK_DISTANCE = 50

/** The label group's offset and the label's font size (nvpt d8bbeda5 group c8e5293e, label 1632ccac). */
const LABEL_OFFSET_Y = -75
const LABEL_SIZE = 36

/** One layer of a waypoint's images, centred on the waypoint. */
function spriteEl(l: ObjectiveSprite, style: ObjectiveNavpointStyle): HTMLDivElement {
  const el = document.createElement('div')
  const url = `url("${HUD_SET}${l.file}") center / contain no-repeat`
  // An element with no color draws its bitmap's own colors; the others draw it times their
  // color in linear light (`tintOf`, the pad markers' `tintFilter`).
  const paint = l.color === '' ? `background:${url};` : `background:${url};filter:url(#${tintFilter(tintOf(l.color, style.colors))});`
  el.style.cssText = `position:absolute;left:0;top:0;transform:translate(-50%,-50%);width:${cq(l.width)};height:${cq(l.height)};${paint}pointer-events:none;`
  return el
}

/** A waypoint's distance group (its text and ink set by the caller). */
function distanceEl(style: ObjectiveNavpointStyle): HTMLDivElement {
  const el = document.createElement('div')
  const em = style.distanceSize * NAV_TEXT_EM_PER_SIZE
  el.style.cssText = `position:absolute;left:0;top:${cq(style.distanceOffsetY)};transform:translate(-50%,-50%);white-space:nowrap;line-height:1;font:italic 700 1em 'Normative Pro', ${HUD_FONT_FAMILY};font-size:${cq(em)};pointer-events:none;`
  return el
}

/** A waypoint's docking arrow, hidden. */
function arrowEl(style: ObjectiveNavpointStyle): HTMLDivElement {
  const el = document.createElement('div')
  const mask = `url("${HUD_SET}${style.arrow.file}") center / contain no-repeat`
  el.style.cssText = `position:absolute;left:0;top:0;transform:translate(-50%,-50%);width:${cq(style.arrow.width)};height:${cq(style.arrow.height)};background:${inkOf(style.arrow.color, style.colors)};-webkit-mask:${mask};mask:${mask};display:none;pointer-events:none;`
  return el
}

/** A zone's capture ring, hidden until `paintMeter`. */
function meterEl(): HTMLDivElement {
  const el = document.createElement('div')
  el.style.cssText = 'position:absolute;left:0;top:0;transform:translate(-50%,-50%);display:none;pointer-events:none;'
  return el
}

/** A zone's label group, hidden. */
function labelEl(style: ObjectiveNavpointStyle): HTMLDivElement {
  const el = document.createElement('div')
  const lem = LABEL_SIZE * NAV_TEXT_EM_PER_SIZE
  el.style.cssText = `position:absolute;left:0;top:${cq(LABEL_OFFSET_Y)};transform:translate(-50%,-50%);white-space:nowrap;line-height:1;font:600 1em Industry, ${HUD_FONT_FAMILY};font-size:${cq(lem)};color:${inkOf('white', style.colors)};display:none;pointer-events:none;`
  return el
}

/** A navpoint color name's ink: the viewpoint's team colors for enemy and friendly. */
function inkOf(color: string, palette: Record<string, string> | undefined): string {
  if (color === 'enemy') return teamTokenCssVar(false)
  if (color === 'friendly') return teamTokenCssVar(true)
  if (color === 'black') return palette?.black ?? '#000'
  return palette?.white ?? '#fff'
}

/** What the layer did last frame, on `window.__it3dObjectiveNavpoints` for the theater tool. */
export interface ObjectiveNavpointState {
  styles: boolean
  /** Whether the weapon library's anchors (navpoint_markers) were read. */
  anchors: boolean
  marks: number
  drawn: number
  offScreen: number
  /**
   * Each drawn waypoint: its key ("flag:0", "ball", "carrier:flag:0"), ownership, distance text, and
   * how it was anchored ("marker": the model's chud_nav_point; "center": the object's center).
   */
  shown: { key: string; ownership: ObjectiveOwnership; distance: string; docked: boolean; anchor: 'marker' | 'center'; label?: string; docked2d?: boolean }[]
}

interface Marker {
  obj: CSS2DObject
  images: HTMLDivElement
  distance: HTMLDivElement | null
  arrow: HTMLDivElement | null
  /** The hint label (zones), hidden while its text is empty. */
  label: HTMLDivElement | null
  ownership: ObjectiveOwnership | null
  distanceText: string
  labelText: string
  docked: boolean
  /** In the 2D docking row: its eased screen point (fractions), null when not docked there. */
  dock2d: [number, number] | null
  /** The capture ring (zones), hidden at rest; `meterKey` is what it shows (file, step, ink). */
  meter: HTMLDivElement | null
  meterKey: string
  /** What the DOM shows, kept for the export's paint list (`navMarks`): the images, the distance's ink, the
   * dock direction, the carrier's offset (UI units), and the ring's mask, size and ink. */
  sprites: readonly ObjectiveSprite[]
  distanceInk: string
  dockDir: number
  offset: [number, number] | null
  meterPaint: { url: string; file: string; step: number; width: number; height: number; ink: string } | null
  /** The scaled box every part sits in (the Label's own element keeps the CSS2D transform). */
  box: HTMLDivElement
  /** The widget's scale now: NAV_WIDGET_K times the navpoint distance scale (`navpointScaleAt`). */
  scale: number
}

/** What a waypoint shows, without its elements (`markOf`). */
type Shown = Pick<Marker, 'scale' | 'sprites' | 'offset' | 'meterPaint' | 'distanceText' | 'distanceInk' | 'dock2d' | 'labelText' | 'docked' | 'dockDir'> & { obj: THREE.Object3D }

/**
 * navpointScaleAt — the waypoint's whole-widget scale: the navpoint shader's distance scale
 * (`navpointDistanceScale`, shbc 2eaba1e7, CONFIRMED; the same shader draws every non-docked
 * navpoint, Library pad-navpoint.md R4.2/R4.4) times the widget factor the pad markers use
 * (`NAV_WIDGET_K`, the untraced fovPixelScale stand-in). A marker on the edge oval or in the 2D
 * docking row (blendFrom2dTo3d 0, R4.1) stays at ScaleNear. Before this the waypoint drew at its
 * authored size at every distance, too large (Jordan, 2026-12-08).
 */
export function navpointScaleAt(distance: number | null): number {
  return NAV_WIDGET_K * (distance === null ? NAV_SCALE_NEAR : navpointDistanceScale(distance))
}

/** A navpoint color's tint in linear light: the resolved ink (`#rrggbb` or `#rgb`), opaque. */
function linearTintOf(css: string): LinearRgba {
  let hex = css.trim().replace(/^#/, '')
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
  const n = /^[0-9a-f]{6}$/i.test(hex) ? parseInt(hex, 16) : 0xffffff
  return [srgbToLinear(((n >> 16) & 255) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255), 1]
}

/**
 * The tint of a navpoint color name: the bitmap's own color times it (the game multiplies the
 * element's color into its bitmap: the enemy flag's fill reads a darker pink than its outline,
 * Library objective-navpoint.md §2, and Jordan's oddball capture shows the dark fill under the
 * white skull). A mask filled with the ink drew the neutral fill solid white over the white skull.
 */
function tintOf(color: string, palette: Record<string, string> | undefined): LinearRgba {
  if (color === 'enemy') return linearTintOf(resolveToken('team-enemy'))
  if (color === 'friendly') return linearTintOf(resolveToken('team-ally'))
  if (color === 'black') return linearTintOf(palette?.black ?? '#000000')
  return linearTintOf(palette?.white ?? '#ffffff')
}

const _cam = new THREE.Vector3()
const _dock = new THREE.Vector3()
const _at = new THREE.Vector3()
const _head = new THREE.Vector3()
const _bone = new THREE.Matrix4()

/** The layer of objective waypoints. */
export class ObjectiveNavpoints3dLayer implements ActionLayer3d {
  private readonly ctx: ActionContext
  private readonly objectives: Objectives3dLayer
  private style: ObjectiveNavpointStyle | null = null
  private anchorField: IndexField<ObjectiveAnchors> | null = null
  private readonly markers = new Map<string, Marker>()
  /** The capture ring images' pixels, by file (read at load). */
  private readonly meterSources = new Map<string, ImageData>()
  /** The ring masks made so far, by file and fill step. */
  private readonly meterMasks = new Map<string, string>()
  /** The two sides' colors the images were painted in (`repaintOnNewSides`). */
  private sides = ''

  constructor(ctx: ActionContext, objectives: Objectives3dLayer) {
    this.ctx = ctx
    this.objectives = objectives
  }

  /**
   * prepareEffects: a film with a flag or the ball loads the style and the anchors (the weapon
   * index) and decodes every image now, then makes each waypoint's markers hidden (the carriers'
   * too), so nothing arrives on screen after ready.
   */
  async prepareEffects(): Promise<void> {
    const kinds = this.objectives.objectiveKinds()
    const zones = this.objectives.zoneGlyphs()
    if (kinds.flagTeams.length === 0 && !kinds.ball && zones.length === 0) return
    const lib = this.ctx.weaponLibrary?.() ?? null
    if (lib) this.anchorField = new IndexField(lib, parseObjectiveAnchors)
    try {
      const [res] = await Promise.all([fetch(`${HUD_SET}objective-navpoint.json`), this.anchorField?.read()])
      if (!res.ok) return
      const style = objectiveStyleOf(await res.json())
      if (!style) return
      const meterFiles = new Set(Object.values(style.zoneMeters ?? {}).map((s) => s?.file))
      await Promise.all(
        objectiveImageFiles(style).map(async (file) => {
          const img = new Image()
          img.src = `${HUD_SET}${file}`
          await img.decode().catch(() => undefined)
          // The capture ring's sweep is read from its pixels, at load.
          if (meterFiles.has(file)) {
            const src = readMeterSource(img)
            if (src) {
              this.meterSources.set(file, src)
              // Every fill step's mask is made now, so nothing is decoded while the film plays.
              for (let step = 1; step <= METER_STEPS; step++) this.meterMasks.set(`${file}|${step}`, meterMaskUrl(src, step))
            }
          }
        }),
      )
      this.style = style
      const keys = [...kinds.flagTeams.map((t) => `flag:${t}`), ...(kinds.ball ? ['ball'] : [])]
      for (const key of keys) {
        this.markerOf(key, style)
        if (style.carrier) this.markerOf(`carrier:${key}`, style, true)
      }
      if (style.zoneGlyphs) for (const z of zones) this.markerOf(z.key, style)
    } catch {
      // A HUD set built before the waypoint: no waypoints, never an error.
    }
  }

  /**
   * hudWarmSamples: one waypoint per look it can show (each object kind, its carrier's art and each
   * zone glyph, in each ownership, with the distance, the docking arrow, and for a zone its label and
   * capture ring), unplaced, for the load's `hudWarmStage3d`; their images were decoded in
   * `prepareEffects`. The hill's waypoint drew its first look mid-film otherwise (0:22.7, 0.3 to
   * 0.5 s, Recharge 2026-12-09).
   */
  async hudWarmSamples(): Promise<HTMLElement[]> {
    const style = this.style
    if (!style) return []
    return this.looks(style).map(({ own, images, zone }) => {
      const box = document.createElement('div')
      box.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;transform:scale(${navpointScaleAt(null).toFixed(3)});`
      // As `markerOf` lays a waypoint out: the ring, then the images in their own group.
      if (zone) box.appendChild(this.meterSample(style, own))
      const group = document.createElement('div')
      for (const l of images) group.appendChild(spriteEl(l, style))
      box.appendChild(group)
      const distance = distanceEl(style)
      distance.textContent = navpointDistanceText(12.3)
      distance.style.color = inkOf(style.states[own].distanceColor, style.colors)
      box.appendChild(distance)
      const arrow = arrowEl(style)
      arrow.style.display = 'block'
      box.appendChild(arrow)
      if (zone) {
        const label = labelEl(style)
        label.textContent = ZONE_LABEL_TEXT.contested
        label.style.display = 'block'
        box.appendChild(label)
      }
      // In a root of the waypoint's own kind, as `markerOf` lays it out (the freeze watch's name).
      const point = markLabelKind(document.createElement('div'), 'navpoint')
      point.style.cssText = `width:0;height:0;opacity:${navpointOpacityCss()};`
      point.appendChild(box)
      return point
    })
  }

  /** looks: the images the film's waypoints can show: each object kind's, its carrier's and each zone glyph's, in each ownership. */
  private looks(style: ObjectiveNavpointStyle): { own: ObjectiveOwnership; images: ObjectiveSprite[]; zone: boolean }[] {
    const kinds = this.objectives.objectiveKinds()
    const objectKinds: ('flag' | 'ball')[] = [...(kinds.flagTeams.length > 0 ? ['flag' as const] : []), ...(kinds.ball ? ['ball' as const] : [])]
    const glyphs = style.zoneGlyphs ? [...new Set(this.objectives.zoneGlyphs().map((z) => z.glyph))] : []
    return (['neutral', 'friendly', 'enemy'] as const).flatMap((own) => [
      ...objectKinds.flatMap((kind) => [
        { own, images: objectiveImages(style, own, kind), zone: false },
        ...(style.carrier ? [{ own, images: carrierImages(style.carrier, own, kind), zone: false }] : []),
      ]),
      ...glyphs.flatMap((g) => {
        const glyph = zoneGlyphSprite(style, g)
        return glyph ? [{ own, images: zoneImages(style, own, glyph), zone: true }] : []
      }),
    ])
  }

  /** meterSample: a zone's capture ring of ownership `own`, half full, as `paintMeter` draws it. */
  private meterSample(style: ObjectiveNavpointStyle, own: ObjectiveOwnership): HTMLDivElement {
    const el = meterEl()
    const s = zoneMeterSprite(style, own)
    const url = s ? this.meterMasks.get(`${s.file}|${Math.ceil(METER_STEPS / 2)}`) : undefined
    if (!s || !url) return el
    const mask = `url("${url}") center / contain no-repeat`
    el.style.width = cq(s.width)
    el.style.height = cq(s.height)
    el.style.background = inkOf(own === 'neutral' ? 'white' : own, style.colors)
    el.style.setProperty('-webkit-mask', mask)
    el.style.setProperty('mask', mask)
    el.style.display = 'block'
    return el
  }

  /**
   * markerOf: a waypoint's DOM, made once (hidden): images, distance, arrow; a carrier navpoint
   * (`carrier`) has only its images, set off from the anchor by the carrier's offset.
   */
  private markerOf(key: string, style: ObjectiveNavpointStyle, carrier = false): Marker {
    let m = this.markers.get(key)
    if (m) return m
    const point = markLabelKind(document.createElement('div'), 'navpoint')
    // The HUD Marker Opacity setting (`navpointOpacity`), live through its document token.
    point.style.cssText = `width:0;height:0;opacity:${navpointOpacityCss()};`
    // The scaled box (`navpointScaleAt`), about the anchor: the Label's own element carries the
    // CSS2D transform, so the widget's scale sits on this child.
    const box = document.createElement('div')
    const scale = navpointScaleAt(null)
    box.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;transform:scale(${scale.toFixed(3)});`
    point.appendChild(box)
    const images = document.createElement('div')
    box.appendChild(images)
    if (carrier) {
      const c = style.carrier
      images.style.cssText = `position:absolute;left:0;top:0;transform:translate(${cq(c?.offsetX ?? 0)},${cq(c?.offsetY ?? 0)});`
      const obj = new Label(point)
      obj.visible = false
      this.ctx.root.add(obj)
      m = { obj, images, distance: null, arrow: null, label: null, ownership: null, distanceText: '', labelText: '', docked: false, dock2d: null, meter: null, meterKey: '', sprites: [], distanceInk: '', dockDir: 0, offset: [c?.offsetX ?? 0, c?.offsetY ?? 0], meterPaint: null, box, scale }
      this.markers.set(key, m)
      return m
    }
    const distance = distanceEl(style)
    box.appendChild(distance)
    const arrow = arrowEl(style)
    box.appendChild(arrow)
    let label: HTMLDivElement | null = null
    let meter: HTMLDivElement | null = null
    // Zones and flags carry the template's label group and radial meter (a flag's: its return
    // gauge, the parcel's SetObjectNavpointCenterBarProgress).
    if (key.startsWith('zone:') || key.startsWith('flag:')) {
      // The ring draws under the shapes (the meters' draw order 0, the fill's 1).
      meter = meterEl()
      box.insertBefore(meter, images)
      label = labelEl(style)
      box.appendChild(label)
    }
    const obj = new Label(point)
    obj.visible = false
    this.ctx.root.add(obj)
    m = { obj, images, distance, arrow, label, ownership: null, distanceText: '', labelText: '', docked: false, dock2d: null, meter, meterKey: '', sprites: [], distanceInk: '', dockDir: 0, offset: null, meterPaint: null, box, scale }
    this.markers.set(key, m)
    return m
  }

  /** paint: a marker's images (and the distance's ink) for an ownership state (on a change only). */
  private paint(m: Marker, style: ObjectiveNavpointStyle, own: ObjectiveOwnership, images: readonly ObjectiveSprite[], distanceColor: string | null): void {
    if (m.ownership === own) return
    m.ownership = own
    m.sprites = images
    m.images.replaceChildren(...images.map((l) => spriteEl(l, style)))
    if (m.distance && distanceColor) {
      m.distanceInk = inkOf(distanceColor, style.colors)
      m.distance.style.color = m.distanceInk
    }
  }

  /**
   * paintMeter: a zone's capture ring: the meter of its ownership `own`, filled to `progress`, in
   * the ink of the side pushing it (`pusher`: `has_progress` neutral/enemy/friendly, navpoint_white
   * for neutral). Hidden at rest. Redrawn only when what it shows changes.
   */
  private paintMeter(m: Marker, style: ObjectiveNavpointStyle, own: ObjectiveOwnership, progress: number | null, pusher: ObjectiveOwnership): void {
    if (!m.meter) return
    const s = zoneMeterSprite(style, own)
    const src = s ? this.meterSources.get(s.file) : undefined
    const step = meterStep(progress)
    const color = pusher === 'neutral' ? 'white' : pusher
    const key = s && src && step > 0 ? `${s.file}|${step}|${color}` : ''
    if (key === m.meterKey) return
    m.meterKey = key
    m.meterPaint = null
    if (!s || !src || step === 0) {
      m.meter.style.display = 'none'
      return
    }
    const mk = `${s.file}|${step}`
    let url = this.meterMasks.get(mk)
    if (url === undefined) {
      url = meterMaskUrl(src, step)
      this.meterMasks.set(mk, url)
    }
    const mask = `url("${url}") center / contain no-repeat`
    const el = m.meter.style
    el.width = cq(s.width)
    el.height = cq(s.height)
    el.background = inkOf(color, style.colors)
    el.setProperty('-webkit-mask', mask)
    el.setProperty('mask', mask)
    el.display = 'block'
    m.meterPaint = { url, file: s.file, step, width: s.width, height: s.height, ink: inkOf(color, style.colors) }
  }

  /**
   * objectAnchor: where the navpoint over `mark` stands (the action root's space, in `out`): its
   * drawn model's chud_nav_point raised by `navpointLift`; its center without the model or marker.
   */
  private objectAnchor(mark: ObjectiveMark, style: ObjectiveNavpointStyle, out: THREE.Vector3): 'marker' | 'center' {
    const local = mark.modelKey ? this.anchorField?.get()?.objects.get(mark.modelKey) : undefined
    if (!mark.model || !local) {
      out.copy(mark.at)
      return 'center'
    }
    mark.model.updateWorldMatrix(true, false)
    out.copy(local).applyMatrix4(mark.model.matrixWorld)
    out.y += navpointLift(style, mark.kind)
    this.ctx.root.updateWorldMatrix(true, false)
    this.ctx.root.worldToLocal(out)
    return 'marker'
  }

  /**
   * carrierAnchor: where the carrier navpoint over player `xuid` stands (the action root's space,
   * in `out`): his chud_nav_point no higher than his head + the clamp, plus the script's offset (the
   * Spartan's own navpoint vertical offset is 0, bipd ce809021). False when his body is not drawn
   * (no such player, out of life, first person on him) or the library has no body markers.
   */
  private carrierAnchor(xuid: string, frame: number, clamp: number, zOffset: number, out: THREE.Vector3): boolean {
    const a = this.anchorField?.get()
    // The biped slot of his life at this frame: a slot is per life (`tracks3d`), so his first
    // track's slot misses his body after his first life.
    const slot = this.ctx.tracks.life(xuid, frame)?.slot
    if (!a?.chud || slot === undefined || !this.ctx.attachBoneNamed) return false
    if (!markerWorld(this.ctx.attachBoneNamed, slot, a.chud, out)) return false
    const headY = a.head && markerWorld(this.ctx.attachBoneNamed, slot, a.head, _head) ? _head.y : null
    out.y = headClamped(out.y, headY, clamp) + zOffset
    this.ctx.root.updateWorldMatrix(true, false)
    this.ctx.root.worldToLocal(out)
    return true
  }

  update(frame: number): void {
    const style = this.style
    const state: ObjectiveNavpointState = { styles: !!style, anchors: !!this.anchorField?.get(), marks: 0, drawn: 0, offScreen: 0, shown: [] }
    ;(window as { __it3dObjectiveNavpoints?: ObjectiveNavpointState }).__it3dObjectiveNavpoints = state
    for (const m of this.markers.values()) m.obj.visible = false
    if (!style) return
    this.repaintOnNewSides()
    const inputs = this.ctx.inputs()
    const { flags, vipCrown, bombCarrier } = inputs.show
    const shown = objectivesShown(inputs.show.objectives, { flags, vipCrown, bombCarrier })
    const marks = this.objectives.objectiveMarks(frame)
    state.marks = marks.length
    // The player the camera rides in first person (firstPersonSlot is null in every other view).
    const fpXuid = this.ctx.firstPersonSlot(frame) !== null ? (this.ctx.povXuid?.() ?? null) : null
    for (const mark of marks) {
      if (mark.kind === 'flag' ? !shown.flags : !shown.skullFree) continue
      // The carrier in first person sees no waypoint on the ball in his own hand.
      if (ballHiddenForViewer(mark.kind, fpXuid, mark.carrier)) continue
      const key = markKey(mark)
      if (mark.carrier && style.carrier) this.drawCarrier(`carrier:${key}`, mark, frame, style, state)
      const m = this.markerOf(key, style)
      const own = objectiveOwnershipOf(mark, inputs.allegiance.ofTeam)
      this.paint(m, style, own, objectiveImages(style, own, mark.kind), style.states[own].distanceColor)
      if (mark.kind === 'flag' && mark.flagState) {
        // Its team holds the other flag: the other flag's carrier is on the flag's side.
        const ofXuid = inputs.allegiance.ofXuid
        const side = mark.team === null ? null : inputs.allegiance.ofTeam(mark.team)
        const holds = side !== null && marks.some((o) => o !== mark && o.kind === 'flag' && o.carrier !== null && ofXuid(o.carrier) === side)
        this.setLabel(m, flagLabelFor(mark.flagState, own, holds))
        // The meter shows the return time still to run: full at the drop, empty at the return.
        const progress = mark.flagState === 'dropped' ? flagReturnRemaining(mark.returnProgress ?? null, mark.spanT0 ?? null, frame, this.ctx.doc.frameIntervalMs ?? 0) : null
        this.paintMeter(m, style, own, progress, own)
      }
      const anchor = this.objectAnchor(mark, style, _at)
      this.placeWaypoint(key, m, _at, style, own, anchor, state)
    }
    if (!shown.zones || !style.zoneGlyphs) return
    const zones = this.objectives.zoneMarks(frame)
    const rel = this.zoneRelations(zones, frame, inputs.allegiance.ofXuid)
    const docked = rel.filter((r) => r?.inside).length
    let slot = 0
    for (const [i, z] of zones.entries()) {
      const glyph = zoneGlyphSprite(style, z.glyph)
      if (!glyph) continue
      const m = this.markerOf(z.key, style)
      const own = zoneOwnershipOf(z.owner, inputs.allegiance.ofTeam)
      this.paint(m, style, own, zoneImages(style, own, glyph), style.states[own].distanceColor)
      this.paintMeter(m, style, own, z.progress, z.capturingTeam === null ? 'neutral' : zoneOwnershipOf(z.capturingTeam, inputs.allegiance.ofTeam))
      const r = rel[i]
      const text = r ? zoneTextStateFor(r.inside, own === 'friendly', r.enemyInside) : 'none'
      this.setLabel(m, text === 'none' ? '' : ZONE_LABEL_TEXT[text])
      const dock = r?.inside ? dockSlot(slot++, docked) : null
      this.placeWaypoint(z.key, m, z.at, style, own, 'center', state, dock)
    }
  }

  /**
   * repaintOnNewSides: an image is tinted in its side's color when it is painted, and painted on a
   * change of owner only. The ally's and the enemy's color change places with the team of the player
   * followed (`observerColors`), sometimes a picture after the owner's side did: paint them all anew.
   */
  private repaintOnNewSides(): void {
    const sides = `${resolveToken('team-ally')} ${resolveToken('team-enemy')}`
    if (sides === this.sides) return
    this.sides = sides
    for (const m of this.markers.values()) m.ownership = null
  }

  /**
   * zoneRelations: for each zone, whether the followed player stands in it and whether a player of
   * another allegiance stands in it too (feet against the zone's volume); null each without a
   * followed, living player (no camera on a player: the labels are a player's own HUD).
   */
  private zoneRelations(
    zones: readonly { volume: Parameters<typeof insideZone>[0] }[],
    frame: number,
    ofXuid: (xuid: string) => boolean | null,
  ): ({ inside: boolean; enemyInside: boolean } | null)[] {
    const pov = this.ctx.povXuid?.() ?? null
    const feet = pov ? this.ctx.playerFeet(pov, frame) : null
    if (!pov || !feet) return zones.map(() => null)
    const ally = ofXuid(pov)
    const others: [number, number, number][] = []
    for (const xuid of this.playerKeys()) {
      if (xuid === pov) continue
      const a = ofXuid(xuid)
      if (a === null || a === ally) continue
      const f = this.ctx.playerFeet(xuid, frame)
      if (f) others.push([f.x, -f.z, f.y])
    }
    return zones.map((z) => ({
      inside: insideZone(z.volume, feet.x, -feet.z, feet.y),
      enemyInside: others.some(([x, y, h]) => insideZone(z.volume, x, y, h)),
    }))
  }

  private keys: string[] | null = null

  /** playerKeys: the film's players (their film keys), once. */
  private playerKeys(): string[] {
    if (!this.keys) {
      const keys = new Set<string>()
      for (const t of this.ctx.doc.tracks) if (t.xuid) keys.add(t.xuid)
      this.keys = [...keys]
    }
    return this.keys
  }

  /** setLabel: a marker's hint label text, shown while not empty (on a change only). */
  /** setScale: the widget's scale (`navpointScaleAt`), written when it moves by a visible step. */
  private setScale(m: Marker, scale: number): void {
    if (Math.abs(scale - m.scale) < 0.005) return
    m.scale = scale
    m.box.style.transform = `scale(${scale.toFixed(3)})`
  }

  private setLabel(m: Marker, text: string): void {
    if (!m.label || text === m.labelText) return
    m.labelText = text
    m.label.textContent = text
    m.label.style.display = text ? '' : 'none'
  }

  /**
   * placeWaypoint: a waypoint's marker at `world` (the action root's space), docked on the oval
   * with its arrow when off screen, its distance from the camera, shown.
   */
  private placeWaypoint(
    key: string,
    m: Marker,
    world: THREE.Vector3,
    style: ObjectiveNavpointStyle,
    own: ObjectiveOwnership,
    anchor: 'marker' | 'center',
    state: ObjectiveNavpointState,
    dock2d: [number, number] | null = null,
  ): void {
    if (dock2d && this.ctx.screenToWorld) {
      // The 2D docking row (uihg): a marker that just entered snaps, then eases toward its slot.
      const cur = m.dock2d
      m.dock2d = cur ? [dockEase(cur[0], dock2d[0]), dockEase(cur[1], dock2d[1])] : [dock2d[0], dock2d[1]]
      this.ctx.screenToWorld(m.dock2d[0], m.dock2d[1], DOCK_DISTANCE, _dock)
      m.obj.position.copy(_dock)
      this.setScale(m, navpointScaleAt(null))
      if (m.docked && m.arrow) m.arrow.style.display = 'none'
      m.docked = false
      if (m.distance) m.distance.style.display = 'none'
      m.obj.visible = true
      state.drawn++
      state.shown.push({ key, ownership: own, distance: '', docked: false, anchor, label: m.labelText, docked2d: true })
      return
    }
    if (m.dock2d) {
      m.dock2d = null
      if (m.distance) m.distance.style.display = ''
    }
    const project = this.ctx.projectToScreen
    {
      const screen = project?.([world.x, world.y, world.z]) ?? null
      const off = !!project && (!screen || screen[0] < 0 || screen[0] > 1 || screen[1] < 0 || screen[1] > 1)
      const dir = off ? this.dockDirection(screen, world) : null
      if (dir !== null && this.ctx.screenToWorld) {
        const [ox, oy] = gameClampPoint(dir)
        this.ctx.screenToWorld(ox, oy, DOCK_DISTANCE, _dock)
        m.obj.position.copy(_dock)
      } else {
        m.obj.position.copy(world)
      }
      const docked = dir !== null
      if (docked !== m.docked && m.arrow) m.arrow.style.display = docked ? '' : 'none'
      // The label group's Draw Flags carry no `offscreen`: no label on the edge oval.
      if (m.label) m.label.style.display = m.labelText && !docked ? '' : 'none'
      if (dir !== null) m.dockDir = dir
      if (dir !== null && m.arrow) {
        const r = style.arrowOffset
        m.arrow.style.transform = `translate(-50%,-50%) translate(${cq(Math.cos(dir) * r)},${cq(Math.sin(dir) * r)}) rotate(${dir - Math.PI / 2}rad)`
      }
      m.docked = docked
      if (this.ctx.cameraPosition) {
        this.ctx.cameraPosition(_cam)
        this.setScale(m, navpointScaleAt(docked ? null : _cam.distanceTo(world)))
      }
      if (this.ctx.cameraPosition && m.distance) {
        this.ctx.cameraPosition(_cam)
        const text = navpointDistanceText(_cam.distanceTo(world))
        if (text !== m.distanceText) {
          m.distance.textContent = text
          m.distanceText = text
        }
      }
      m.obj.visible = true
      if (off) state.offScreen++
      state.drawn++
      state.shown.push({ key, ownership: own, distance: m.distanceText, docked, anchor, label: m.labelText })
    }
  }

  /** drawCarrier: the carrier navpoint over the carrier of `mark`, when his body is drawn and it is on screen. */
  private drawCarrier(key: string, mark: ObjectiveMark, frame: number, style: ObjectiveNavpointStyle, state: ObjectiveNavpointState): void {
    const c = style.carrier
    if (!c || !mark.carrier || !this.carrierAnchor(mark.carrier, frame, c.headClamp, c.zOffset, _at)) return
    const screen = this.ctx.projectToScreen?.([_at.x, _at.y, _at.z]) ?? null
    if (this.ctx.projectToScreen && (!screen || screen[0] < 0 || screen[0] > 1 || screen[1] < 0 || screen[1] > 1)) return
    const m = this.markerOf(key, style, true)
    const own = carrierAffiliationOf(mark.kind, mark.carrier, this.ctx.inputs().allegiance.ofXuid)
    this.paint(m, style, own, carrierImages(c, own, mark.kind), null)
    if (this.ctx.cameraPosition) {
      this.ctx.cameraPosition(_cam)
      this.setScale(m, navpointScaleAt(_cam.distanceTo(_at)))
    }
    m.obj.position.copy(_at)
    m.obj.visible = true
    state.drawn++
    state.shown.push({ key, ownership: own, distance: '', docked: false, anchor: 'marker' })
  }

  /**
   * dockDirection: the screen direction (radians, y down) from the oval's center toward an off-screen
   * point, mirrored through the camera when it is behind (as the pings dock); null when it cannot be told.
   */
  private dockDirection(screen: [number, number] | null, world: THREE.Vector3): number | null {
    if (screen) return Math.atan2(screen[1] - DOCK_CENTER_Y, screen[0] - DOCK_CENTER_X)
    if (!this.ctx.cameraPosition) return null
    this.ctx.cameraPosition(_cam)
    const dx = world.x - _cam.x
    const dy = world.y - _cam.y
    const d = Math.hypot(dx, dy)
    return d > 0.001 ? Math.atan2(-(dy / d), dx / d) : null
  }

  /**
   * navMarks: each waypoint shown at the last `update`, as the parts its DOM shows (`navMarks3d`):
   * the capture ring under the images (`live`: the ring's own image and how far round it shows,
   * else its mask for that fill), the images (bitmap colors or masks in their ink), the distance
   * (not in the 2D docking row), the label (not on the edge oval) and the arrow (docked).
   */
  navMarks(out: NavMark3d[], live = false): void {
    const style = this.style
    if (!style) return
    for (const m of this.markers.values()) {
      if (!m.obj.visible) continue
      const mark = this.markOf(m, style, live)
      if (live || mark.parts.length > 0) out.push(mark)
    }
  }

  /** navMarkLooks: every waypoint's images in each ownership, with its distance, arrow, capture ring and each label. */
  async navMarkLooks(): Promise<NavMark3d[]> {
    const style = this.style
    if (!style) return []
    const look: Shown = { obj: this.ctx.root, scale: 1, sprites: [], offset: null, meterPaint: null, distanceText: '', distanceInk: '', dock2d: null, labelText: '', docked: false, dockDir: 0 }
    const shown: Shown[] = this.looks(style).map(({ own, images }) => {
      const s = zoneMeterSprite(style, own)
      return { ...look, sprites: images, meterPaint: s ? { url: '', file: s.file, step: METER_STEPS, width: s.width, height: s.height, ink: '#fff' } : null }
    })
    if (shown.length === 0) return []
    shown.push({ ...look, docked: true, distanceText: DISTANCE_LETTERS })
    for (const labelText of [...Object.values(ZONE_LABEL_TEXT), ...Object.values(FLAG_LABEL_TEXT)]) shown.push({ ...look, labelText })
    return shown.map((m) => this.markOf(m, style, true))
  }

  /** markOf: a waypoint as its state shows it (a carrier's has no distance, label or arrow). */
  private markOf(m: Shown, style: ObjectiveNavpointStyle, live: boolean): NavMark3d {
    const parts: NavMarkPart[] = []
    const [ox, oy] = m.offset ?? [0, 0]
    if (m.meterPaint) {
      const { url, file, step, width, height, ink } = m.meterPaint
      parts.push({ kind: 'image', ...(live ? { url: `${HUD_SET}${file}`, sweep: step / METER_STEPS } : { url }), width, height, dx: 0, dy: 0, ink, alpha: 1 })
    }
    for (const l of m.sprites) {
      parts.push({ kind: 'image', url: `${HUD_SET}${l.file}`, width: l.width, height: l.height, dx: ox, dy: oy, ...(l.color === '' ? {} : { tint: tintOf(l.color, style.colors) }), alpha: 1 })
    }
    if (m.distanceText && !m.dock2d) {
      parts.push({ kind: 'text', text: m.distanceText, font: `italic 700 'Normative Pro', ${HUD_FONT_FAMILY}`, em: style.distanceSize * NAV_TEXT_EM_PER_SIZE, color: m.distanceInk || inkOf('white', style.colors), dx: 0, dy: style.distanceOffsetY, alpha: 1 })
    }
    if (m.labelText && !m.docked) {
      parts.push({ kind: 'text', text: m.labelText, font: `600 Industry, ${HUD_FONT_FAMILY}`, em: LABEL_SIZE * NAV_TEXT_EM_PER_SIZE, color: inkOf('white', style.colors), dx: 0, dy: LABEL_OFFSET_Y, alpha: 1 })
    }
    if (m.docked) {
      const r = style.arrowOffset
      parts.push({ kind: 'image', url: `${HUD_SET}${style.arrow.file}`, width: style.arrow.width, height: style.arrow.height, dx: Math.cos(m.dockDir) * r, dy: Math.sin(m.dockDir) * r, rotate: m.dockDir - Math.PI / 2, ink: inkOf(style.arrow.color, style.colors), alpha: 1 })
    }
    return { obj: m.obj, scale: m.scale, opacity: navpointOpacityFactor(), parts }
  }

  /** navMarkFiles: every image a waypoint may paint (the style's, and the capture ring's masks). */
  navMarkFiles(): string[] {
    if (!this.style) return []
    return [...objectiveImageFiles(this.style).map((f) => `${HUD_SET}${f}`), ...this.meterMasks.values()]
  }

  dispose(): void {
    for (const m of this.markers.values()) {
      m.obj.element.remove()
      m.obj.removeFromParent()
    }
    this.markers.clear()
  }
}

/**
 * markerWorld: body marker `marker`'s world position on the body drawn for slot `slot` (its bone's
 * world matrix applied to its position), in `out`; false when that bone is not drawn.
 */
function markerWorld(
  attachBoneNamed: NonNullable<ActionContext['attachBoneNamed']>,
  slot: number,
  marker: BodyMarker,
  out: THREE.Vector3,
): boolean {
  if (attachBoneNamed(slot, marker.bone, _bone) !== 'drawn') return false
  out.copy(marker.p).applyMatrix4(_bone)
  return true
}

/** markKey: a waypoint's key, one per flag team and one for the ball. */
function markKey(mark: ObjectiveMark): string {
  return mark.kind === 'flag' ? `flag:${mark.team}` : 'ball'
}
