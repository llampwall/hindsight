// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useReplay3dAids — the ANALYSIS AIDS of the 3D view (`aids3d`): shot lines, death crosses
 * and labels, projectile paths, blast radius, grapple cables, knockback arrows, placement
 * shapes, labels for all players.
 *
 * Persisted like the lighting settings (`usePersistedFlag`) and shared by key: the drawer
 * toggles them, the 3D view reads them on its own side. Off by default: the game itself does
 * not show them.
 */
import { useMemo } from 'react'

import { AIDS3D_DEFAULT, AIDS3D_ORDER, type Aids3d } from '../scene3d/aids3d'
import { usePersistedFlag } from './useReplaySettings'

export const AIDS3D_KEYS: Readonly<Record<keyof Aids3d, string>> = {
  shotLines: 'replay-3d-shot-lines',
  deathMarkers: 'replay-3d-death-markers',
  projectilePaths: 'replay-3d-projectile-paths',
  blastRadius: 'replay-3d-blast-radius',
  grappleLines: 'replay-3d-grapple-lines',
  knockbackArrows: 'replay-3d-knockback-arrows',
  placementShapes: 'replay-3d-placement-shapes',
  allNameTags: 'replay-3d-all-name-tags',
}

/**
 * THE AIDS TABLE FOR TOOLS (`theater.mjs aid`, over CDP): the storage keys and the drawer's
 * order, THIS module's own, so the tool reads the names from the one source instead of keeping a
 * copy that could drift. Same shape as `window.__it3dPrefs` (replayPreferences.ts): set at module
 * load, read by the tools, never by the app.
 */
declare global {
  interface Window {
    __it3dAids?: { keys: Readonly<Record<keyof Aids3d, string>>; order: readonly (keyof Aids3d)[] }
  }
}
if (typeof window !== 'undefined') {
  window.__it3dAids = { keys: AIDS3D_KEYS, order: AIDS3D_ORDER }
}

export interface Replay3dAids {
  aids: Aids3d
  toggle: Readonly<Record<keyof Aids3d, () => void>>
}

/** useAidFlag — one aid, to its key and its default. */
function useAidFlag(key: keyof Aids3d): [boolean, () => void] {
  return usePersistedFlag(AIDS3D_KEYS[key], AIDS3D_DEFAULT[key])
}

export function useReplay3dAids(): Replay3dAids {
  const [shotLines, toggleShotLines] = useAidFlag('shotLines')
  const [deathMarkers, toggleDeathMarkers] = useAidFlag('deathMarkers')
  const [projectilePaths, toggleProjectilePaths] = useAidFlag('projectilePaths')
  const [blastRadius, toggleBlastRadius] = useAidFlag('blastRadius')
  const [grappleLines, toggleGrappleLines] = useAidFlag('grappleLines')
  const [knockbackArrows, toggleKnockbackArrows] = useAidFlag('knockbackArrows')
  const [placementShapes, togglePlacementShapes] = useAidFlag('placementShapes')
  const [allNameTags, toggleAllNameTags] = useAidFlag('allNameTags')
  const aids = useMemo(
    () => ({ shotLines, deathMarkers, projectilePaths, blastRadius, grappleLines, knockbackArrows, placementShapes, allNameTags }),
    [shotLines, deathMarkers, projectilePaths, blastRadius, grappleLines, knockbackArrows, placementShapes, allNameTags],
  )
  const toggle = useMemo(
    () => ({
      shotLines: toggleShotLines,
      deathMarkers: toggleDeathMarkers,
      projectilePaths: toggleProjectilePaths,
      blastRadius: toggleBlastRadius,
      grappleLines: toggleGrappleLines,
      knockbackArrows: toggleKnockbackArrows,
      placementShapes: togglePlacementShapes,
      allNameTags: toggleAllNameTags,
    }),
    [
      toggleShotLines,
      toggleDeathMarkers,
      toggleProjectilePaths,
      toggleBlastRadius,
      toggleGrappleLines,
      toggleKnockbackArrows,
      togglePlacementShapes,
      toggleAllNameTags,
    ],
  )
  return { aids, toggle }
}
