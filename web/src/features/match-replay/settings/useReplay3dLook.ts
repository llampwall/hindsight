// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useReplay3dLook — the LIGHTING SETTINGS of the 3D view: shadows, reflections, ambient
 * occlusion, game light, bloom, animation of glowing surfaces.
 *
 * Persisted like the layers (`usePersistedFlag`) and shared by key: the drawer toggles them,
 * the 3D view reads them on its own side, without the page carrying them. All on by default:
 * this is the view as it is tuned; turning them off lightens the render on a modest machine
 * (ambient occlusion costs the most).
 */
import { useMemo } from 'react'

import { LOOK3D_DEFAULT, type Look3d } from '../scene3d/look3d'
import { usePersistedFlag } from './useReplaySettings'

const SHADOWS_KEY = 'replay-3d-shadows'
const REFLECTIONS_KEY = 'replay-3d-reflections'
// The post passes' keys are exported for the tools' layer registry (`ui/layersHook.ts`).
export const OCCLUSION_KEY = 'replay-3d-occlusion'
const GAME_LIGHT_KEY = 'replay-3d-game-light'
export const BLOOM_KEY = 'replay-3d-bloom'
export const GLOW_ANIMATION_KEY = 'replay-3d-glow-animation'
export const LEVEL_EXPOSURE_KEY = 'replay-3d-level-exposure'
export const LEVEL_GRADE_KEY = 'replay-3d-level-grade'
export const LEVEL_BLOOM_KEY = 'replay-3d-level-bloom'
export const VOLUMETRIC_KEY = 'replay-3d-volumetric-light'
export const LEVEL_HAZE_KEY = 'replay-3d-level-haze'
const LEVEL_SKY_LIGHT_KEY = 'replay-3d-level-sky-light'
/**
 * The "Map effects" switch (`Look3d.levelEffects`, off by default since 2026-12-04). A new key,
 * not the old 'replay-3d-level-effects': a stored on from the old on-by-default switch would keep
 * the new default from applying.
 */
export const LEVEL_EFFECTS_KEY = 'replay-3d-map-effects'
/** The "Kill effects" switch (`Look3d.killEffects`, on by default). */
export const KILL_EFFECTS_KEY = 'replay-3d-kill-effects'

export interface Replay3dLook {
  look: Look3d
  toggleShadows: () => void
  toggleReflections: () => void
  toggleOcclusion: () => void
  toggleGameLight: () => void
  toggleBloom: () => void
  toggleGlowAnimation: () => void
  toggleLevelExposure: () => void
  toggleLevelGrade: () => void
  toggleLevelBloom: () => void
  toggleVolumetricLight: () => void
  toggleLevelHaze: () => void
  toggleLevelSkyLight: () => void
  toggleLevelEffects: () => void
  toggleKillEffects: () => void
}

export function useReplay3dLook(): Replay3dLook {
  const [shadows, toggleShadows] = usePersistedFlag(SHADOWS_KEY, LOOK3D_DEFAULT.shadows)
  const [reflections, toggleReflections] = usePersistedFlag(REFLECTIONS_KEY, LOOK3D_DEFAULT.reflections)
  const [ambientOcclusion, toggleOcclusion] = usePersistedFlag(OCCLUSION_KEY, LOOK3D_DEFAULT.ambientOcclusion)
  const [gameLight, toggleGameLight] = usePersistedFlag(GAME_LIGHT_KEY, LOOK3D_DEFAULT.gameLight)
  const [bloom, toggleBloom] = usePersistedFlag(BLOOM_KEY, LOOK3D_DEFAULT.bloom)
  const [glowAnimation, toggleGlowAnimation] = usePersistedFlag(GLOW_ANIMATION_KEY, LOOK3D_DEFAULT.glowAnimation)
  const [levelExposure, toggleLevelExposure] = usePersistedFlag(LEVEL_EXPOSURE_KEY, LOOK3D_DEFAULT.levelExposure ?? false)
  const [levelGrade, toggleLevelGrade] = usePersistedFlag(LEVEL_GRADE_KEY, LOOK3D_DEFAULT.levelGrade ?? false)
  const [levelBloom, toggleLevelBloom] = usePersistedFlag(LEVEL_BLOOM_KEY, LOOK3D_DEFAULT.levelBloom ?? false)
  const [volumetricLight, toggleVolumetricLight] = usePersistedFlag(VOLUMETRIC_KEY, LOOK3D_DEFAULT.volumetricLight ?? false)
  const [levelHaze, toggleLevelHaze] = usePersistedFlag(LEVEL_HAZE_KEY, LOOK3D_DEFAULT.levelHaze ?? false)
  const [levelSkyLight, toggleLevelSkyLight] = usePersistedFlag(LEVEL_SKY_LIGHT_KEY, LOOK3D_DEFAULT.levelSkyLight ?? false)
  const [levelEffects, toggleLevelEffects] = usePersistedFlag(LEVEL_EFFECTS_KEY, LOOK3D_DEFAULT.levelEffects ?? false)
  const [killEffects, toggleKillEffects] = usePersistedFlag(KILL_EFFECTS_KEY, LOOK3D_DEFAULT.killEffects ?? true)
  const look = useMemo(
    () => ({ shadows, reflections, ambientOcclusion, gameLight, bloom, glowAnimation, levelExposure, levelGrade, levelBloom, levelHaze, volumetricLight, levelSkyLight, levelEffects, killEffects }),
    [shadows, reflections, ambientOcclusion, gameLight, bloom, glowAnimation, levelExposure, levelGrade, levelBloom, levelHaze, volumetricLight, levelSkyLight, levelEffects, killEffects],
  )
  return { look, toggleShadows, toggleReflections, toggleOcclusion, toggleGameLight, toggleBloom, toggleGlowAnimation, toggleLevelExposure, toggleLevelGrade, toggleLevelBloom, toggleLevelHaze, toggleVolumetricLight, toggleLevelSkyLight, toggleLevelEffects, toggleKillEffects }
}
