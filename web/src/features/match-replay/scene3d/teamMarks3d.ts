// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * teamMarks3d.ts — THE GAME'S LOOK FOR A PLAYER'S OVERHEAD TAG, and the teammate markers under it.
 *
 * THE TAG (Jordan's shots 19-21, references\web\hud\player-nameplates): the gamertag as written
 * (no upper-casing), small, in the game's HUD face (Normative Pro, `hudFonts`), in the player's
 * team color with a thin dark outline, no plate behind it. The size and outline weight are read
 * off the shots, NOT GAME DATA: the nameplate's `cusc` screen has not been dumped (Library
 * docs/research/hud-pings-nameplates.md 3.1). The top view keeps its plate tags (a map key).
 *
 * THE MARKERS (viewpoint's teammates only, as the game draws them for its own team):
 * - the death X (shot 20): where a dead teammate fell, under his name, until he is back;
 * - the engagement "!" in a circle (shot 21): over a teammate who dealt or took damage in the last
 *   `ENGAGED_MS`.
 * Both art pieces are drawn shapes (allowed by Jordan 2026-11-26), not the game's: no tag holds
 * them (hud-pings-nameplates.md 3.2, 3.3). The engagement state has no film field; it is
 * INFERRED to be client-side from recent damage (ibid. 2.3), and `ENGAGED_MS` is a stand-in (the
 * damage arc's 2 s response duration), the real timeout is not found (ibid. 2.4). A marker shows
 * at any distance, where the name fades out with range (`nameTags3d`).
 */
import type * as THREE from 'three'

import { HUD_FONT_FAMILY } from '../ui/hudFonts'
import { Label } from './labelRenderer3d'
import type { LabelMark3d, NavMarkShape, TextShadow } from './navMarks3d'
import { markLabelKind } from '../ui/hudPaintKinds'

/** How long after a teammate's last damage dealt or taken his "!" shows (ms). A stand-in, NOT GAME DATA. */
export const ENGAGED_MS = 2000

/** The marker a teammate shows under his name. */
export type TeamMark = 'none' | 'engaged' | 'dead'

/** The game-look tag's text, CSS px (3D view). The size and outline are read off Jordan's shots. */
const TAG_TEXT = { weight: 500, px: 13, spacing: 0.02, shadows: [[0, 0, 1, 0.95], [0, 0, 2, 0.8], [0, 1, 1, 0.6]] as readonly TextShadow[] }

/** The game-look tag's inline style. */
export const GAME_TAG_STYLE: Readonly<Record<string, string>> = {
  font: `${TAG_TEXT.weight} ${TAG_TEXT.px}px ${HUD_FONT_FAMILY}`,
  letterSpacing: `${TAG_TEXT.spacing}em`,
  lineHeight: '1',
  whiteSpace: 'nowrap',
  textShadow: TAG_TEXT.shadows.map(([x, y, blur, alpha]) => `${x ? `${x}px` : 0} ${y ? `${y}px` : 0} ${blur}px rgba(0,0,0,${alpha})`).join(', '),
}

/** tagMark: a game-look tag as the picture draws it (`labelPaint3d`): the name in its ink over its outline. */
export function tagMark(obj: THREE.Object3D, name: string, ink: string, opacity: number): LabelMark3d {
  return {
    obj, scale: 1, opacity, css: true,
    parts: [{ kind: 'text', text: name, font: `${TAG_TEXT.weight} ${HUD_FONT_FAMILY}`, em: TAG_TEXT.px, tight: true, color: ink, spacing: TAG_TEXT.spacing, shadows: TAG_TEXT.shadows, dx: 0, dy: 0, alpha: 1 }],
  }
}

/** One damage record, as the document carries it (`damages[]`). */
interface DamageLike {
  t: number
  slot: number
  by?: number | null
}

/**
 * engagementFrames: for each slot, the sorted frames at which it took damage (`slot`) or dealt it
 * to another (`by`, self-damage excepted).
 */
export function engagementFrames(damages: readonly DamageLike[]): Map<number, number[]> {
  const out = new Map<number, number[]>()
  const add = (slot: number, t: number) => {
    let list = out.get(slot)
    if (!list) out.set(slot, (list = []))
    list.push(t)
  }
  for (const d of damages) {
    add(d.slot, d.t)
    if (d.by != null && d.by !== d.slot) add(d.by, d.t)
  }
  for (const list of out.values()) list.sort((a, b) => a - b)
  return out
}

/** engagedAt: whether `frames` (sorted) holds one in (frame - windowFrames, frame]. */
export function engagedAt(frames: readonly number[] | undefined, frame: number, windowFrames: number): boolean {
  if (!frames || frames.length === 0) return false
  let lo = 0
  let hi = frames.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (frames[mid] <= frame) lo = mid + 1
    else hi = mid
  }
  return lo > 0 && frame - frames[lo - 1] < windowFrames
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** A marker shape's size, and its top edge under the tag's point (CSS px): the name is about 13 px tall. */
const MARK_PX = 13
const MARK_TOP_PX = 11
/** The shapes are drawn in a box of this many units. */
const MARK_BOX = 16

/** A marker shape's SVG: the X, or the "!" in a circle, outlined dark like the name. */
function markSvg(kind: Exclude<TeamMark, 'none'>, color: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '-8 -8 16 16')
  svg.setAttribute('width', String(MARK_PX))
  svg.setAttribute('height', String(MARK_PX))
  svg.style.cssText = 'display:block;overflow:visible;filter:drop-shadow(0 0 1px rgba(0,0,0,0.9));'
  const el = (name: string, attrs: Record<string, string>) => {
    const e = document.createElementNS(SVG_NS, name)
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
    svg.appendChild(e)
  }
  if (kind === 'dead') {
    el('path', { d: 'M-5,-5 L5,5 M5,-5 L-5,5', stroke: color, 'stroke-width': '2.4', 'stroke-linecap': 'square', fill: 'none' })
  } else {
    el('circle', { cx: '0', cy: '0', r: '6.6', fill: color })
    el('path', { d: 'M0,-3.9 L0,1.1', stroke: '#fff', 'stroke-width': '2', 'stroke-linecap': 'round' })
    el('circle', { cx: '0', cy: '3.5', r: '1.1', fill: '#fff' })
  }
  return svg
}

/** paintMark: the same shape on a canvas (`markSvg`), around its origin at `px` canvas pixels a CSS px. */
function paintMark(kind: Exclude<TeamMark, 'none'>, color: string, g: CanvasRenderingContext2D, px: number): void {
  g.scale(MARK_PX / MARK_BOX, MARK_PX / MARK_BOX)
  // The SVG's drop shadow gives its blur's deviation, a canvas twice that; the "!" lies inside the disc.
  g.shadowColor = 'rgba(0,0,0,0.9)'
  g.shadowBlur = 2 * px
  g.fillStyle = g.strokeStyle = color
  g.beginPath()
  if (kind === 'dead') {
    g.moveTo(-5, -5), g.lineTo(5, 5), g.moveTo(5, -5), g.lineTo(-5, 5)
    g.lineWidth = 2.4
    g.lineCap = 'square'
    g.stroke()
    return
  }
  g.arc(0, 0, 6.6, 0, Math.PI * 2)
  g.fill()
  g.shadowColor = 'transparent'
  g.fillStyle = g.strokeStyle = '#fff'
  g.beginPath()
  g.moveTo(0, -3.9), g.lineTo(0, 1.1)
  g.lineWidth = 2
  g.lineCap = 'round'
  g.stroke()
  g.beginPath()
  g.arc(0, 3.5, 1.1, 0, Math.PI * 2)
  g.fill()
}

/** teamMarkMark: a marker as the picture draws it (`labelPaint3d`). */
export function teamMarkMark(obj: THREE.Object3D, kind: Exclude<TeamMark, 'none'>, color: string): LabelMark3d {
  const shape: NavMarkShape = {
    kind: 'shape', key: `teamMark|${kind}`, reach: MARK_PX / 2 + 4, ink: color,
    paint: (g, px, ink) => paintMark(kind, ink, g, px),
    dx: 0, dy: MARK_TOP_PX + MARK_PX / 2, alpha: 1,
  }
  return { obj, scale: 1, opacity: 1, css: true, parts: [shape] }
}

/** A player's marker label: a zero-size point whose shape sits just under the name's center. */
export interface MarkLabel {
  obj: Label
  kind: TeamMark
  color: string
  shape: HTMLDivElement
}

/** The marks a teammate can show (every kind but 'none'). */
export const TEAM_MARK_KINDS: readonly Exclude<TeamMark, 'none'>[] = ['engaged', 'dead']

/** markEls: a marker label's root (its own paint kind) and the shape under the name's center. */
function markEls(): { point: HTMLDivElement; shape: HTMLDivElement } {
  const point = markLabelKind(document.createElement('div'), 'teamMark')
  point.style.cssText = 'width:0;height:0;pointer-events:none;'
  const shape = document.createElement('div')
  // Under the name: the tag is centered on the same point.
  shape.style.cssText = `position:absolute;left:0;top:${MARK_TOP_PX}px;transform:translate(-50%,0);pointer-events:none;`
  point.appendChild(shape)
  return { point, shape }
}

/** markSample: a marker's root showing `kind` in `color`, as `makeMark` and `setMark` build it, for the load's warm-up. */
export function markSample(kind: Exclude<TeamMark, 'none'>, color: string): HTMLDivElement {
  const { point, shape } = markEls()
  shape.replaceChildren(markSvg(kind, color))
  return point
}

/** makeMark creates a hidden marker label for a player of team color `color`, added to `scene`. */
export function makeMark(scene: THREE.Object3D, color: string): MarkLabel {
  const { point, shape } = markEls()
  const obj = new Label(point)
  obj.visible = false
  scene.add(obj)
  return { obj, kind: 'none', color, shape }
}

/** setMark shows `kind` in `color` at `at` (the tag's point), or hides the marker for 'none'. */
export function setMark(m: MarkLabel, kind: TeamMark, at: THREE.Vector3 | null, color: string = m.color): void {
  if (kind !== m.kind || (kind !== 'none' && color !== m.color)) {
    m.kind = kind
    m.color = color
    m.shape.replaceChildren(...(kind === 'none' ? [] : [markSvg(kind, color)]))
  }
  m.obj.visible = kind !== 'none' && at !== null
  if (m.obj.visible && at) m.obj.position.copy(at)
}

/**
 * gameTagLook switches a tag between the game's look (3D view) and the plate (top view), on change
 * only. Property by property: the label renderer owns the element's transform and display.
 */
export function gameTagLook(el: HTMLElement, game: boolean, color: string, plateClass: string): void {
  const want = game ? 'game' : 'plate'
  if (el.dataset.look === want && el.dataset.ink === color) return
  el.dataset.look = want
  // The color the tag is drawn in, as given (the export paints it; the style normalizes it).
  el.dataset.ink = color
  const style = el.style as unknown as Record<string, string>
  el.className = game ? '' : plateClass
  for (const [k, v] of Object.entries(GAME_TAG_STYLE)) style[k] = game ? v : ''
  el.style.color = game ? color : ''
  el.style.borderLeftColor = game ? '' : color
}
