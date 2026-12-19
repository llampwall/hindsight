// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scopeView3d.ts — 1ST-PERSON ZOOM on the scene side: the camera's field of view and the arms
 * when the scope is mounted. The MAGNIFICATION comes from `model/scopeLogic` (a pure function
 * of the frame); this module only sets the field of view, and only recomputes the projection
 * matrix when it changes.
 */
import * as THREE from 'three'

import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { weaponFovScaleAt, weaponHiddenAt, zoomAt, type ScopeTiming } from '../model/scopeLogic'
import { zoomedVerticalFovOf } from '../model/fovLogic'

/**
 * ScopeView3d carries the base field of view and the last one set: outside 1st person, the
 * field of view returns to the base, and the scope is always folded there.
 */
export class ScopeView3d {
  private baseFov: number
  private lastFov: number
  /** The scope is mounted as of the last frame set (`apply`): the arms are removed from the screen. */
  mounted = false
  /** The factor on the first-person weapon's field as of the last frame set (`weaponFovScaleAt`; 1 out of first person). */
  weaponFov = 1

  constructor(baseFov: number) {
    this.baseFov = baseFov
    this.lastFov = baseFov
  }

  /**
   * apply sets the camera's field of view for frame `frame` (the zoom's effective
   * magnification) and says whether the arms must leave the screen: the sight's own answer
   * (`timing.hideWeapon`, `weaponHiddenAt`). It also keeps the weapon's field factor (`weaponFov`).
   * `gameFovDeg` is the game's own field-of-view SETTING (not the drawn vertical): the zoom is
   * linear in the camera's horizontal angle AT THE LIVE VIEWPORT ASPECT (`camera.aspect`), not
   * the 4:3 setting (`zoomedVerticalFovOf`, `model/fovLogic.ts`), so it is read fresh from the
   * camera on every call (a resize changes it, and nothing here caches it).
   */
  apply(camera: THREE.PerspectiveCamera, doc: ReplayDocumentReady, xuid: string, frame: number, mags: number[] | null, timing: ScopeTiming | null | undefined, gameFovDeg: number): boolean {
    const zoom = zoomAt(doc, xuid, frame, mags, timing)
    const fov = zoom.mag > 1 ? zoomedVerticalFovOf(gameFovDeg, zoom.mag, camera.aspect) : this.baseFov
    this.poseFov(camera, fov)
    this.mounted = weaponHiddenAt(zoom, timing)
    this.weaponFov = weaponFovScaleAt(zoom, timing)
    return this.mounted
  }

  /** setBaseFov changes the base field of view (the game's FOV setting) and resets the camera's field of view. */
  setBaseFov(camera: THREE.PerspectiveCamera, baseFov: number): void {
    if (baseFov === this.baseFov) return
    this.baseFov = baseFov
    this.poseFov(camera, baseFov)
  }

  /** reset restores the base field of view (third-person or free camera mode) and folds the scope. */
  reset(camera: THREE.PerspectiveCamera): void {
    this.mounted = false
    this.weaponFov = 1
    this.poseFov(camera, this.baseFov)
  }

  /** hold poses the given vertical field of view and folds the scope, while a camera script plays. */
  hold(camera: THREE.PerspectiveCamera, verticalFov: number): void {
    this.mounted = false
    this.weaponFov = 1
    this.poseFov(camera, verticalFov)
  }

  private poseFov(camera: THREE.PerspectiveCamera, fov: number): void {
    if (Math.abs(fov - this.lastFov) < 0.0001) return
    this.lastFov = fov
    camera.fov = fov
    camera.updateProjectionMatrix()
  }
}
