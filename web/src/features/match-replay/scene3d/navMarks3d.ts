// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * navMarks3d.ts — THE NAVPOINT MARKERS AS PAINT LISTS, for the picture itself and the video export.
 *
 * The 3D view's navpoints (pad markers `padNavpointMarkers3d`, objective waypoints
 * `objectiveNavpoints3d`, ping markers `pingMarkers3d`) are HTML labels when the page draws the
 * scene. Each layer also describes every marker it shows as a list of parts (sprites and text
 * lines, in the navpoint's UI units of a 2160-unit screen, offsets from the marker's projected
 * point), built from the same per-frame state that writes its DOM. Two readers draw the lists: the
 * draw thread puts them in the picture (`labelPaint3d`), and the export, whose frame carries no
 * HTML, paints them with the frame's camera (`export/exportNavMarks.ts`; `update` runs at the
 * exported frame).
 */
import type * as THREE from 'three'

import type { LinearRgba } from './padNavpoint3d'

/** One sprite of a marker, centred on (`dx`, `dy`) UI units from the marker's point. */
export interface NavMarkImage {
  kind: 'image'
  /** The image's URL (as the DOM's `url(...)`). */
  url: string
  width: number
  height: number
  dx: number
  dy: number
  /** Radians, clockwise on screen (the CSS `rotate`). */
  rotate?: number
  mirrored?: boolean
  /** A mask filled with this CSS color (the DOM's `mask` + `background`). */
  ink?: string
  /** The sprite's own color times this linear tint (the DOM's `feColorMatrix`, `navpointTintMatrix`). */
  tint?: LinearRgba
  alpha: number
  /**
   * The capture ring (`zoneMeter3d`): the share of it shown, 0 to 1, clockwise by the image's own
   * blue. In the picture's list only: the export's names a mask cut to that share.
   */
  sweep?: number
}

/** A black shadow behind a text (CSS `text-shadow`): its offset and blur, in the mark's units, and its alpha. */
export type TextShadow = readonly [x: number, y: number, blur: number, alpha: number]

/** One text line, centred on (`dx`, `dy`) UI units from the marker's point (`translate(-50%,-50%)`). */
export interface NavMarkText {
  kind: 'text'
  text: string
  /** The CSS font without its size, e.g. `italic 700 'Normative Pro', sans-serif`. */
  font: string
  /** The font size, UI units. */
  em: number
  color: string
  dx: number
  dy: number
  alpha: number
  /** The line is as high as the font size (CSS `line-height: 1`), not as the font sets it. */
  tight?: boolean
  /** Extra space after each letter, ems (CSS `letter-spacing`). */
  spacing?: number
  shadows?: readonly TextShadow[]
}

export type NavMarkPart = NavMarkImage | NavMarkText

/** A shape drawn by hand (a teammate's mark, `teamMarks3d`), centred on (`dx`, `dy`). */
export interface NavMarkShape {
  kind: 'shape'
  /** Names the shape: ones with the same key and ink are painted once. */
  key: string
  /** Half the shape's size, its shadow included. */
  reach: number
  /** Its color (CSS). */
  ink: string
  /** Paints it around a canvas's origin, in the mark's units; `px` canvas pixels a unit (a canvas shadow takes no scale). */
  paint: (g: CanvasRenderingContext2D, px: number, ink: string) => void
  dx: number
  dy: number
  alpha: number
}

/** One shown marker: the label object it rides (positioned by the layer) and its parts. */
export interface NavMark3d {
  obj: THREE.Object3D
  /** The whole marker's scale around its point (a CSS `scale` on the parts' box). */
  scale: number
  /** The whole marker's opacity. */
  opacity: number
  parts: NavMarkPart[]
}

/** A label drawn in the picture (`labelPaint3d`): a navpoint marker, a player's name tag or a teammate's mark. */
export interface LabelMark3d extends Omit<NavMark3d, 'parts'> {
  parts: readonly (NavMarkPart | NavMarkShape)[]
  /** Its units are CSS px (a name tag's), not the navpoint's UI units. */
  css?: boolean
}

/** Every letter of a distance and of a countdown, for the looks a load prepares (`NavMarkSource.navMarkLooks`). */
export const DISTANCE_LETTERS = '0123456789.m'
export const COUNTDOWN_LETTERS = '0123456789:'

/** A layer that shows navpoint markers. */
export interface NavMarkSource {
  /**
   * Pushes every marker shown at the last `update` into `out`. `live`: for the picture on screen,
   * whose opacities ease as the HTML's transitions do; without it, the state each frame settles on.
   */
  navMarks(out: NavMark3d[], live?: boolean): void
  /** Every image URL a marker of this layer may paint (preloaded before an export's first frame). */
  navMarkFiles(): string[]
  /** A mark of every look the film can show, for the load: the picture's painter makes each one's tiles then. */
  navMarkLooks(): Promise<NavMark3d[]>
}
