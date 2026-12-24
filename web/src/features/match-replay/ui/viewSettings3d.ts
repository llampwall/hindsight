// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * viewSettings3d.ts — WHAT THE 3D VIEW RAN ON, stamped into every load report (`loadProfile3d`) and
 * freeze record (`freezeWatch3d`) as `view`: a time or a memory figure means nothing without it (a
 * round of 2026-12-21 was measured at Native by mistake, and no record said so).
 */
import type * as THREE from 'three'

import { currentGameFov } from '../settings/useReplay3dFov'
import { currentResolution3d } from '../settings/useReplay3dResolution'

export interface ViewSettings3d {
  /** The drawer's Resolution setting. */
  resolution: string
  /** The game's field of view setting, in degrees. */
  fov: number
  /** True when the page runs on the app's own defaults (`theater.mjs defaults on`). */
  appDefaults: boolean
  /** The 3D canvas's real pixels, null with no renderer. The Resolution setting caps them from the first
   *  frame drawn at the view's settled size, so a read before that frame gives the uncapped canvas. */
  width: number | null
  height: number | null
}

/** viewSettings: the settings and the canvas's size now; null when they cannot be read. Never throws. */
export function viewSettings(renderer: () => THREE.WebGLRenderer | null): ViewSettings3d | null {
  try {
    const canvas = renderer()?.domElement
    return {
      resolution: currentResolution3d(),
      fov: currentGameFov(),
      appDefaults: window.__it3dPrefs?.appDefaultsOnly === true,
      width: canvas?.width ?? null,
      height: canvas?.height ?? null,
    }
  } catch {
    return null // a report is a diagnostic
  }
}
