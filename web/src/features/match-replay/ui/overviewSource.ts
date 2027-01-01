// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * overviewSource — the loaded 3D scene, lent to a host's map overview
 * (`BroadcastOverview`): the whole map image (read once, again when it changes) and the living
 * players as last posed. The 3D view registers itself once its map is ready, as it does for the
 * video export (`replay3dExportStore`). Types only: the page's bundle does not pull in three.js.
 */
import { useSyncExternalStore } from 'react'

import type { OverviewImage } from '../scene3d/topDownMinimap3d'

export type { OverviewImage }

/** A living player as last posed: feet (scene X/Z) and yaw in degrees (the tracks' convention). */
export interface OverviewPlayer {
  xuid: string
  x: number
  z: number
  heading: number
}

export interface OverviewSource {
  overviewImage(): OverviewImage | null
  readonly overviewVersion: number
  overviewPlayers(): readonly OverviewPlayer[]
}

let source: OverviewSource | null = null
const listeners = new Set<() => void>()

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Registers the scene; returns the unregister function (a no-op if another replaced it). */
export function registerOverviewSource(next: OverviewSource): () => void {
  source = next
  for (const fn of listeners) fn()
  return () => {
    if (source !== next) return
    source = null
    for (const fn of listeners) fn()
  }
}

/** The registered scene, null with no 3D map loaded; re-renders on every change. */
export function useOverviewSource(): OverviewSource | null {
  return useSyncExternalStore(subscribe, () => source, () => source)
}

// Whether the overview is on screen: the picture's corner minimap is then redundant and hidden
// (Jordan, 2026-12-02: "definitely want to get rid of the extra minimap on the main player though
// if we have one on the control window").
let shown = 0
const shownListeners = new Set<() => void>()

function subscribeShown(fn: () => void): () => void {
  shownListeners.add(fn)
  return () => shownListeners.delete(fn)
}

/** Marks the overview as on screen; returns the function that marks it gone. */
export function markOverviewShown(): () => void {
  shown++
  for (const fn of shownListeners) fn()
  let done = false
  return () => {
    if (done) return
    done = true
    shown--
    for (const fn of shownListeners) fn()
  }
}

/** True while an overview is on screen. */
export function useOverviewShown(): boolean {
  return useSyncExternalStore(subscribeShown, () => shown > 0, () => shown > 0)
}
