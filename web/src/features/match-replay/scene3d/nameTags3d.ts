// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * nameTags3d.ts — A PLAYER'S NAME TAG according to its distance to the camera.
 *
 * As in the game, a player is only named within range: fully up to `NAME_TAG_FULL_U`, then the
 * tag fades out until it vanishes at `NAME_TAG_RANGE_U` (no jump at the boundary). The followed
 * player keeps theirs at any distance, and the analysis aid `aids3d.allNameTags` shows every
 * tag at any distance.
 *
 * Range chosen for an arena (Recharge's players travel about 35 u out of 37 u): 14 u (~43 m)
 * covers a mid-range exchange without naming the whole map from an overview.
 */
import type * as THREE from 'three'
import type { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'

import { TAG_HEIGHT } from './body3d'

/** Up to this distance from the camera (u), the tag is fully opaque. */
export const NAME_TAG_FULL_U = 10
/** Beyond this distance (u), no more tag. */
export const NAME_TAG_RANGE_U = 14

/**
 * nameTagOpacity — the tag's opacity at `distance` (u) from the camera: 1 within full range,
 * a smooth fade (S-curve) down to 0 at the limit, 0 beyond; 1 everywhere when `always`.
 */
export function nameTagOpacity(distance: number, always: boolean): number {
  if (always || distance <= NAME_TAG_FULL_U) return 1
  if (!(distance < NAME_TAG_RANGE_U)) return 0
  const t = (NAME_TAG_RANGE_U - distance) / (NAME_TAG_RANGE_U - NAME_TAG_FULL_U)
  return t * t * (3 - 2 * t)
}

/**
 * ownTagHidden — whether the followed player's OWN name tag is not drawn: in 3D view it is never
 * shown for yourself in first person (the tag would sit at the frame's center) or in third person
 * (the same, the body centered behind the camera). `view` is the scene's view ('3d' | 'top'), and
 * `mode` the camera mode ('fp' | 'tp' | 'free'). The top view and the free camera keep their tags.
 */
export function ownTagHidden(xuid: string, povXuid: string | null, mode: string, view: string): boolean {
  return view === '3d' && povXuid !== null && xuid === povXuid && (mode === 'fp' || mode === 'tp')
}

/**
 * The game's cap on a player tag's anchor: at most this far above his `head` marker (u; exe
 * 0x1414723d0, the constant at 0x143cd8884, CONFIRMED).
 */
export const TAG_HEAD_CLAMP = 0.125

/**
 * tagDropOf — how far (u) a player's tag comes down with his head, from the heights of his
 * `chud_nav_point` and `head` markers on the drawn body; 0 without either. The game's rule
 * (CONFIRMED, exe): a player's navpoint takes the `chud_nav_point` marker with no offset
 * (0x141b278b0) and stands at the lower of that marker and the head + `TAG_HEAD_CLAMP`
 * (0x1414723d0). With the head high enough nothing changes; a lowered head takes the tag down.
 */
export function tagDropOf(navY: number | null, headY: number | null): number {
  return navY === null || headY === null ? 0 : Math.max(0, navY - (headY + TAG_HEAD_CLAMP))
}

/**
 * placeTag — places the tag above feet position `feet` and sets its visibility; returns the
 * applied opacity (the export paints it, the screen carries it in the style). `eye`: the
 * camera's position, null when the tag doesn't show (yourself in first person). `drop`: how far
 * the tag comes down with a lowered head (`tagDropOf`).
 */
export function placeTag(tag: CSS2DObject, feet: THREE.Vector3, eye: THREE.Vector3 | null, always: boolean, drop = 0): number {
  tag.position.set(feet.x, feet.y + TAG_HEIGHT - drop, feet.z)
  // To the hundredth: a tag that would read "0" is hidden, not left transparent.
  const opacity = eye ? Math.round(nameTagOpacity(tag.position.distanceTo(eye), always) * 100) / 100 : 0
  tag.visible = opacity > 0
  // An empty value defers to the pill's style opacity: no write while it doesn't change.
  const css = opacity >= 1 ? '' : String(opacity)
  if (tag.element.style.opacity !== css) tag.element.style.opacity = css
  return opacity
}
