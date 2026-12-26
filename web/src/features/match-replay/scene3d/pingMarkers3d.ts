// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pingMarkers3d.ts — THE PING MARKERS IN THE 3D SCENE: a diamond at each pinged spot, with its
 * distance, for the viewpoint's team's pings (`replayPings`).
 *
 * THE MARKERS ARE THE GAME'S NAVPOINTS (`ping-navpoint.json`, Go `weaponicons/ping_navpoint.go`):
 * the enemy ping (`nvpt` ded60b90) and the location ping (`nvpt` d5c06552, INFERRED to be it),
 * each a stack of sprite frames in the navpoint's z-order, with their alphas, sizes in UI units of
 * a 2160-unit screen, and color names: "enemy" draws in the enemy team's color (Jordan's capture
 * slayer-onyx 00:40:29: the enemy pings are the enemy team's pink, where the navpoint palette's
 * own "enemy" is a fixed #d84141), "black" in black, no name in white. The distance (meters, one
 * decimal) stands at the navpoint's number group offset, in its font and size.
 *
 * OFF SCREEN, a marker docks on the game's rounded-rectangle clamp (`gameClampPoint`, same shape
 * as the pad navpoints) in the ping's direction with the navpoint's arrow turned toward it.
 *
 * THE WHOLE WIDGET SCALES WITH DISTANCE as every non-docked navpoint does (`navpointScaleAt`: the
 * navpoint shader's distance scale, CONFIRMED for every navpoint, Library pad-navpoint.md
 * R4.2/R4.4); a docked marker stays at ScaleNear. Before this a ping drew at its authored size at
 * every distance (Jordan, 2026-12-09). NOT
 * DRAWN YET: the stack count that replaces the "!" (its image
 * animations are not decoded), the markers' intro animation. How long
 * a marker stays is `PING_MARKER_MS`, a stand-in (not game data).
 */
import * as THREE from 'three'
import type { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

import { teamTokenCssVar } from '@/features/match-view/teamSeriesColor'
import { frameToMs } from '@/lib/replay/replayLogic'

import { activePingMarkers, pingsOf, seenPings, type ReplayPingEvent } from '../model/replayPings'
import { HUD_FONT_FAMILY } from '../ui/hudFonts'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { decodeImages } from './hudWarmStage3d'
import { Label } from './labelRenderer3d'
import { navpointOpacityCss, navpointOpacityFactor } from '../model/navpointOpacity'
import { DISTANCE_LETTERS, type NavMark3d, type NavMarkPart } from './navMarks3d'
import { navpointScaleAt } from './objectiveNavpoints3d'
import { cq, NAV_TEXT_EM_PER_SIZE, navpointDistanceText } from './padNavpointMarkers3d'
import { DOCK_CENTER_X, DOCK_CENTER_Y, gameClampPoint } from './padNavpointMath3d'
import { toThree } from './tracks3d'
import { markLabelKind } from '../ui/hudPaintKinds'

const HUD_SET = '/static/weapons-assets/halo_infinite/hud/'

/** One image of a ping's diamond, as served. */
interface PingLayer {
  file: string
  width: number
  height: number
  role: string
  z: number
  alpha: number
  scale: number
  color?: string
  /** The second color name ("white", or a palette key); drawn when set (Jordan's shot 23: the "!" is white). */
  color2?: string
}

/** One ping marker's presentation, as served. */
interface PingStyle {
  layers: PingLayer[]
  /** The off-screen arrow (the navpoint's rotated element), drawn while the marker is docked. */
  arrow?: { file: string; width: number; height: number }
  /** The arrow's distance from the marker's center along its direction, UI units (the element's +0x5c, INFERRED). */
  arrowOffset?: number
  distanceOffsetY: number
  distanceSize: number
  distanceFont: string
}

interface PingStyles {
  enemy: PingStyle
  colors?: Record<string, string>
}

function styleOf(v: unknown): PingStyle | null {
  const s = v as PingStyle | null
  if (!s || !Array.isArray(s.layers) || s.layers.length === 0) return null
  if (!s.layers.every((l) => typeof l.file === 'string' && l.file !== '' && l.width > 0 && l.height > 0)) return null
  return s
}

/** A layer's ink: the enemy team's color, black, or white. */
function inkOf(color: string | undefined, palette: Record<string, string> | undefined): string {
  if (color === 'enemy') return teamTokenCssVar(false)
  if (color === 'black') return palette?.black ?? '#000'
  if (color && color !== 'white' && palette?.[color]) return palette[color]
  return palette?.white ?? '#fff'
}

/** What the layer did last frame, on `window.__it3dPings` for the theater tool (never infer it from pixels). */
export interface PingLayerState {
  pings: number
  styles: boolean
  seen: number
  active: number
  offScreen: number
  drawn: number
}

/** One shown marker. */
interface Marker {
  ping: ReplayPingEvent
  obj: CSS2DObject
  distance: HTMLDivElement
  distanceText: string
  /** The off-screen arrow, null without one served; shown while docked. */
  arrow: HTMLDivElement | null
  docked: boolean
  /** The dock direction last written (radians, y down), for the export's paint list. */
  dockDir: number
  /** The box every part sits in, scaled as a whole (the Label's own element keeps the CSS2D transform). */
  box: HTMLDivElement
  /** The widget's scale now (`navpointScaleAt`). */
  scale: number
}

/** The distance (u) in front of the camera at which a docked marker is placed (the pad navpoints' own). */
const DOCK_DISTANCE = 50

const _world = new THREE.Vector3()
const _dock = new THREE.Vector3()
const _cam = new THREE.Vector3()

/** The layer of ping markers. */
export class PingMarkers3dLayer implements ActionLayer3d {
  private readonly ctx: ActionContext
  private readonly pings: ReplayPingEvent[]
  private styles: PingStyles | null = null
  private readonly markers = new Map<ReplayPingEvent, Marker>()
  /** The style's load (`load`), settled; null without pings. */
  private readonly loading: Promise<void> | null

  constructor(ctx: ActionContext) {
    this.ctx = ctx
    this.pings = pingsOf(ctx.doc)
    this.loading = this.pings.length > 0 ? this.load() : null
  }

  /**
   * hudWarmSamples: an enemy ping and a ping without an enemy (the same diamond in white), each with
   * its distance and docking arrow, unplaced, for the load's `hudWarmStage3d`, their images decoded.
   * The first pings drew their first look mid-film otherwise (0:32, 1.5 s, Recharge 2026-12-09).
   */
  async hudWarmSamples(): Promise<HTMLElement[]> {
    await this.loading
    const styles = this.styles
    if (!styles) return []
    await decodeImages([...styles.enemy.layers.map((l) => `${HUD_SET}${l.file}`), ...(styles.enemy.arrow?.file ? [`${HUD_SET}${styles.enemy.arrow.file}`] : [])])
    return [true, false].map((enemy) => {
      const { point, distance, arrow } = this.markerEls(enemy, styles)
      distance.textContent = navpointDistanceText(12.3)
      if (arrow) arrow.style.display = 'block'
      return point
    })
  }

  private async load(): Promise<void> {
    try {
      const res = await fetch(`${HUD_SET}ping-navpoint.json`)
      if (!res.ok) return
      const data = (await res.json()) as PingStyles | null
      const enemy = styleOf(data?.enemy)
      if (enemy) this.styles = { enemy, colors: data?.colors }
    } catch {
      // A HUD set built before the ping markers: no markers, never an error.
    }
  }

  /** build makes one marker's DOM (`markerEls`) and its label, hidden. */
  private build(ping: ReplayPingEvent, styles: PingStyles): Marker {
    const { point, box, scale, distance, arrow } = this.markerEls(!!ping.enemy, styles)
    const obj = new Label(point)
    obj.visible = false
    this.ctx.root.add(obj)
    return { ping, obj, distance, distanceText: '', arrow, docked: false, dockDir: 0, box, scale }
  }

  /** markerEls: a marker's elements: the diamond's images in z-order inside the scaled box, the distance, the docking arrow (hidden). */
  private markerEls(enemy: boolean, styles: PingStyles): { point: HTMLDivElement; box: HTMLDivElement; scale: number; distance: HTMLDivElement; arrow: HTMLDivElement | null } {
    const style = styles.enemy
    // A ping without an enemy draws the same diamond in white (Jordan's note on shot 23).
    const tint = (c: string | undefined) => (c === 'enemy' && !enemy ? 'white' : c)
    const point = markLabelKind(document.createElement('div'), 'ping')
    // The HUD Marker Opacity setting (`navpointOpacity`), live through its document token.
    point.style.cssText = `width:0;height:0;opacity:${navpointOpacityCss()};`
    const scale0 = navpointScaleAt(null)
    const box = document.createElement('div')
    box.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;transform:scale(${scale0.toFixed(3)});`
    point.appendChild(box)
    for (const l of [...style.layers].sort((a, b) => a.z - b.z)) {
      if (!(l.alpha > 0)) continue
      const el = document.createElement('div')
      const mask = `url("${HUD_SET}${l.file}") center / contain no-repeat`
      const scale = l.scale > 0 ? l.scale : 1
      el.style.cssText = `position:absolute;left:0;top:0;transform:translate(-50%,-50%);width:${cq(l.width * scale)};height:${cq(l.height * scale)};opacity:${l.alpha};background:${inkOf(tint(l.color2 ?? l.color), styles.colors)};-webkit-mask:${mask};mask:${mask};pointer-events:none;`
      box.appendChild(el)
    }
    const em = style.distanceSize * NAV_TEXT_EM_PER_SIZE
    const weight = /medium/i.test(style.distanceFont) ? 500 : 400
    const distance = document.createElement('div')
    const ink = inkOf(tint('enemy'), styles.colors)
    distance.style.cssText = `position:absolute;left:0;top:${cq(style.distanceOffsetY)};transform:translate(-50%,-50%);white-space:nowrap;line-height:1;color:${ink};font:italic ${weight} 1em 'Normative Pro', ${HUD_FONT_FAMILY};font-size:${cq(em)};pointer-events:none;`
    box.appendChild(distance)
    let arrow: HTMLDivElement | null = null
    if (style.arrow?.file) {
      arrow = document.createElement('div')
      const mask = `url("${HUD_SET}${style.arrow.file}") center / contain no-repeat`
      arrow.style.cssText = `position:absolute;left:0;top:0;transform:translate(-50%,-50%);width:${cq(style.arrow.width)};height:${cq(style.arrow.height)};background:${inkOf(tint('enemy'), styles.colors)};-webkit-mask:${mask};mask:${mask};display:none;pointer-events:none;`
      box.appendChild(arrow)
    }
    return { point, box, scale: scale0, distance, arrow }
  }

  update(frame: number): void {
    const styles = this.styles
    const state: PingLayerState = { pings: this.pings.length, styles: !!styles, seen: 0, active: 0, offScreen: 0, drawn: 0 }
    ;(window as { __it3dPings?: PingLayerState }).__it3dPings = state
    if (!styles) return
    const ms = frameToMs(frame, this.ctx.doc)
    const seen = seenPings(this.pings, this.ctx.inputs().allegiance.ofXuid)
    const active = activePingMarkers(seen, ms)
    state.seen = seen.length
    state.active = active.length
    const live = new Set<ReplayPingEvent>()
    const project = this.ctx.projectToScreen
    for (const { ping } of active) {
      const pos = ping.pos
      if (!pos) continue
      const [x, y, z] = toThree(pos[0], pos[1], pos[2])
      _world.set(x, y, z)
      const screen = project?.([x, y, z]) ?? null
      const off = !!project && (!screen || screen[0] < 0 || screen[0] > 1 || screen[1] < 0 || screen[1] > 1)
      if (off) state.offScreen++
      state.drawn++
      let m = this.markers.get(ping)
      if (!m) {
        m = this.build(ping, styles)
        this.markers.set(ping, m)
      }
      live.add(ping)
      // Off screen, the marker docks on the pad navpoints' oval in the ping's direction, its arrow
      // turned toward it (the game's off-screen navpoints, references\web\hud\death-x-marker).
      const dir = off ? this.dockDirection(screen, _world) : null
      if (dir !== null && this.ctx.screenToWorld) {
        const [ox, oy] = gameClampPoint(dir)
        this.ctx.screenToWorld(ox, oy, DOCK_DISTANCE, _dock)
        m.obj.position.copy(_dock)
      } else {
        m.obj.position.copy(_world)
      }
      const docked = dir !== null
      if (dir !== null) m.dockDir = dir
      if (m.arrow) {
        if (docked !== m.docked) m.arrow.style.display = docked ? '' : 'none'
        if (dir !== null) {
          const r = styles.enemy.arrowOffset ?? 0
          m.arrow.style.transform = `translate(-50%,-50%) translate(${cq(Math.cos(dir) * r)},${cq(Math.sin(dir) * r)}) rotate(${dir - Math.PI / 2}rad)`
        }
      }
      m.docked = docked
      if (this.ctx.cameraPosition) {
        this.ctx.cameraPosition(_cam)
        // World units (the curve's NAV_DISTANCE_*_U); the text converts to meters itself.
        const units = _cam.distanceTo(_world)
        this.setScale(m, navpointScaleAt(docked ? null : units))
        const text = navpointDistanceText(units)
        if (text !== m.distanceText) {
          m.distance.textContent = text
          m.distanceText = text
        }
      }
      m.obj.visible = true
    }
    for (const [ping, m] of this.markers) {
      if (live.has(ping)) continue
      m.obj.element.remove()
      m.obj.removeFromParent()
      this.markers.delete(ping)
    }
  }

  /** setScale scales the marker's whole widget to `scale`, when it moved. */
  private setScale(m: Marker, scale: number): void {
    if (Math.abs(scale - m.scale) < 0.005) return
    m.box.style.transform = `scale(${scale.toFixed(3)})`
    m.scale = scale
  }

  /**
   * dockDirection: the screen direction (radians, y down) from the oval's center toward an off-screen
   * point, mirrored through the camera when it is behind (as the pad navpoints dock); null when it
   * cannot be told.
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
   * navMarks: each marker shown at the last `update`, as the parts its DOM shows (`navMarks3d`):
   * the diamond's layers in z-order, the distance, and the arrow while docked.
   */
  navMarks(out: NavMark3d[]): void {
    const styles = this.styles
    if (!styles) return
    for (const m of this.markers.values()) if (m.obj.visible) out.push(this.markOf(m, !!m.ping.enemy, styles))
  }

  /** navMarkLooks: an enemy ping and a ping without an enemy, docked with their arrow. */
  async navMarkLooks(): Promise<NavMark3d[]> {
    await this.loading
    const styles = this.styles
    if (!styles) return []
    return [true, false].map((enemy) => this.markOf({ obj: this.ctx.root, scale: 1, distanceText: DISTANCE_LETTERS, docked: true, dockDir: 0 }, enemy, styles))
  }

  /** markOf: a marker as it shows. */
  private markOf(m: Pick<Marker, 'scale' | 'distanceText' | 'docked' | 'dockDir'> & { obj: THREE.Object3D }, enemy: boolean, styles: PingStyles): NavMark3d {
    const style = styles.enemy
    const tint = (c: string | undefined) => (c === 'enemy' && !enemy ? 'white' : c)
    const parts: NavMarkPart[] = []
    for (const l of [...style.layers].sort((a, b) => a.z - b.z)) {
      if (!(l.alpha > 0)) continue
      const scale = l.scale > 0 ? l.scale : 1
      parts.push({ kind: 'image', url: `${HUD_SET}${l.file}`, width: l.width * scale, height: l.height * scale, dx: 0, dy: 0, ink: inkOf(tint(l.color2 ?? l.color), styles.colors), alpha: l.alpha })
    }
    const ink = inkOf(tint('enemy'), styles.colors)
    if (m.distanceText) {
      const weight = /medium/i.test(style.distanceFont) ? 500 : 400
      parts.push({ kind: 'text', text: m.distanceText, font: `italic ${weight} 'Normative Pro', ${HUD_FONT_FAMILY}`, em: style.distanceSize * NAV_TEXT_EM_PER_SIZE, color: ink, dx: 0, dy: style.distanceOffsetY, alpha: 1 })
    }
    if (m.docked && style.arrow?.file) {
      const r = style.arrowOffset ?? 0
      parts.push({ kind: 'image', url: `${HUD_SET}${style.arrow.file}`, width: style.arrow.width, height: style.arrow.height, dx: Math.cos(m.dockDir) * r, dy: Math.sin(m.dockDir) * r, rotate: m.dockDir - Math.PI / 2, ink, alpha: 1 })
    }
    return { obj: m.obj, scale: m.scale, opacity: navpointOpacityFactor(), parts }
  }

  /** navMarkFiles: the diamond's layers and the arrow. */
  navMarkFiles(): string[] {
    const style = this.styles?.enemy
    if (!style) return []
    return [...style.layers.map((l) => `${HUD_SET}${l.file}`), ...(style.arrow?.file ? [`${HUD_SET}${style.arrow.file}`] : [])]
  }

  dispose(): void {
    for (const m of this.markers.values()) {
      m.obj.element.remove()
      m.obj.removeFromParent()
    }
    this.markers.clear()
  }
}
