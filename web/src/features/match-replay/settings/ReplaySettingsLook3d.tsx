// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * ReplaySettingsLook3d — ported from LevelUp's `settings/ReplaySettingsLook3d.tsx`: the
 * "3D view" section of the drawer (shadows, reflections, ambient occlusion, game lighting, bloom, glow animation,
 * field of view, playback meter).
 *
 * Shown only once a 3D map is loaded (same gate as the source). Settings live in
 * `useReplay3dLook`/`useReplay3dFov`, already lifted; the 3D view reads them on its own.
 */
import { GAME_FOV_MAX, GAME_FOV_MIN } from '../model/fovLogic'
import { useReplay3DExport } from '../export/replay3dExportStore'
import type { ReplayLocale } from '../i18n/i18n'
import { SCENE3D_TEXT } from '../i18n/scene3dText'
import { LOOK3D_DEFAULT } from '../scene3d/look3d'
import { HaloSourceMark, SettingsChoice, SettingsToggle } from './SettingsControls'
import { FOV_KEY, useReplay3dFov } from './useReplay3dFov'
import { useReplay3dFeedBackground } from './useReplay3dFeedBackground'
import { UI_BLOOM_KEY, useReplay3dUiBloom } from './useReplay3dUiBloom'
import { FEED_BACKGROUND_MODE_KEY, FEED_BACKGROUND_MODES, FEED_BACKGROUND_OPACITY_KEY, FEED_BACKGROUND_OPACITY_MAX, FEED_BACKGROUND_OPACITY_MIN, FEED_BACKGROUND_OPACITY_STEP } from '../model/feedBackground'
import { useReplay3dAspectLock } from './useReplay3dAspectLock'
import { useReplay3dSharpening } from './useReplay3dSharpening'
import { SHARPENING_KEY, SHARPENING_MAX, SHARPENING_MIN, SHARPENING_STEP } from '../scene3d/cas3d'
import { HUD_OPACITY_KEY, HUD_OPACITY_MAX, HUD_OPACITY_MIN, HUD_OPACITY_STEP } from '../model/hudOpacity'
import { useReplay3dHudOpacity } from './useReplay3dHudOpacity'
import { NAVPOINT_OPACITY_KEY, NAVPOINT_OPACITY_MAX, NAVPOINT_OPACITY_MIN, NAVPOINT_OPACITY_STEP, navpointOpacityLabel } from '../model/navpointOpacity'
import { useReplay3dNavpointOpacity } from './useReplay3dNavpointOpacity'
import { RETICLE_OUTLINE_OPACITY_KEY, RETICLE_OUTLINE_THICKNESS_KEY, RETICLE_OUTLINE_OPACITY_MAX, RETICLE_OUTLINE_OPACITY_MIN, RETICLE_OUTLINE_STEP, RETICLE_OUTLINE_THICKNESS_MAX, RETICLE_OUTLINE_THICKNESS_MIN } from '../model/reticleOutline'
import { useReplay3dReticleOutline } from './useReplay3dReticleOutline'
import { SCREEN_EFFECTS_EXPOSURE_KEY, SCREEN_EFFECTS_KEY, SCREEN_EFFECTS_MAX, SCREEN_EFFECTS_MIN, SCREEN_EFFECTS_STEP } from '../model/screenEffects'
import { useReplay3dScreenEffects } from './useReplay3dScreenEffects'
import { useReplay3dLook } from './useReplay3dLook'
import { useReplay3dMeter } from './useReplay3dMeter'
import { useDiagnostics } from './diagnostics3d'
import { useReplay3dResolution } from './useReplay3dResolution'
import { RESOLUTION_3D_CHOICES, type Resolution3d } from '../scene3d/settledResize3d'

export function Look3dSection({ locale }: { locale: ReplayLocale }) {
  const t = SCENE3D_TEXT[locale]
  const loaded = useReplay3DExport() !== null
  const { look, toggleShadows, toggleReflections, toggleOcclusion, toggleGameLight, toggleBloom, toggleGlowAnimation, toggleLevelExposure, toggleLevelGrade, toggleLevelBloom, toggleLevelHaze, toggleVolumetricLight, toggleLevelSkyLight, toggleLevelEffects, toggleKillEffects } = useReplay3dLook()
  const { fov, setFov } = useReplay3dFov()
  const { sharpening, setSharpening } = useReplay3dSharpening()
  const { hudOpacity, setHudOpacity } = useReplay3dHudOpacity()
  const { navpointOpacity, setNavpointOpacity } = useReplay3dNavpointOpacity()
  const feedBackground = useReplay3dFeedBackground()
  const [uiBloom, toggleUiBloom] = useReplay3dUiBloom()
  const reticleOutline = useReplay3dReticleOutline()
  const screenEffects = useReplay3dScreenEffects()
  const [aspectLock, toggleAspectLock] = useReplay3dAspectLock()
  const [resolution, setResolution] = useReplay3dResolution()
  const [meter, toggleMeter] = useReplay3dMeter()
  const [diag, setDiag] = useDiagnostics()
  if (!loaded) return null
  const resolutionLabel: Record<Resolution3d, string> = {
    native: t.lookResolutionNative,
    '1440p': t.lookResolution1440p,
    '1080p': t.lookResolution1080p,
  }
  const resolutionOptions = RESOLUTION_3D_CHOICES.map((id) => ({ id, label: resolutionLabel[id] }))
  return (
    <section className="space-y-1">
      <h3 className="text-xs font-medium text-muted-foreground">{t.lookTitle}</h3>
      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
        <SettingsToggle label={t.lookShadows} pressed={look.shadows} onToggle={toggleShadows} hint={t.lookShadowsHint} />
        <SettingsToggle
          label={t.lookReflections}
          pressed={look.reflections}
          onToggle={toggleReflections}
          hint={t.lookReflectionsHint}
        />
        <SettingsToggle
          label={t.lookOcclusion}
          pressed={look.ambientOcclusion}
          onToggle={toggleOcclusion}
          hint={t.lookOcclusionHint}
        />
        <SettingsToggle
          label={t.lookGameLight}
          pressed={look.gameLight}
          onToggle={toggleGameLight}
          hint={t.lookGameLightHint}
        />
        <SettingsToggle
          label={t.lookLevelExposure}
          pressed={look.levelExposure ?? false}
          onToggle={toggleLevelExposure}
          hint={t.lookLevelExposureHint}
        />
        <SettingsToggle
          label={t.lookLevelGrade}
          pressed={look.levelGrade ?? false}
          onToggle={toggleLevelGrade}
          hint={t.lookLevelGradeHint}
        />
        <SettingsToggle label={t.lookBloom} pressed={look.bloom} onToggle={toggleBloom} hint={t.lookBloomHint} />
        <SettingsToggle
          label={t.lookLevelBloom}
          pressed={look.levelBloom ?? LOOK3D_DEFAULT.levelBloom ?? false}
          onToggle={toggleLevelBloom}
          hint={t.lookLevelBloomHint}
        />
        <SettingsToggle label={t.lookLevelSkyLight} pressed={look.levelSkyLight ?? false} onToggle={toggleLevelSkyLight} hint={t.lookLevelSkyLightHint} />
        <SettingsToggle
          label={t.lookLevelHaze}
          pressed={look.levelHaze ?? LOOK3D_DEFAULT.levelHaze ?? false}
          onToggle={toggleLevelHaze}
          hint={t.lookLevelHazeHint}
        />
        <SettingsToggle label={t.lookVolumetricLight} pressed={look.volumetricLight ?? false} onToggle={toggleVolumetricLight} hint={t.lookVolumetricLightHint} />
        <SettingsToggle
          label={t.lookLevelEffects}
          pressed={look.levelEffects ?? LOOK3D_DEFAULT.levelEffects ?? false}
          onToggle={toggleLevelEffects}
          hint={t.lookLevelEffectsHint}
        />
        <SettingsToggle
          label={t.lookKillEffects}
          pressed={look.killEffects ?? LOOK3D_DEFAULT.killEffects ?? true}
          onToggle={toggleKillEffects}
          hint={t.lookKillEffectsHint}
        />
        <SettingsToggle
          label={t.lookGlowAnimation}
          pressed={look.glowAnimation}
          onToggle={toggleGlowAnimation}
          hint={t.lookGlowAnimationHint}
        />
        <SettingsToggle label={t.lookPlaybackFps} pressed={meter} onToggle={toggleMeter} hint={t.lookPlaybackFpsHint} />
        {diag && (
          <SettingsToggle
            label={t.lookDiagnostics}
            pressed={diag.enabled}
            onToggle={() => setDiag(!diag.enabled)}
            hint={diag.source === 'env' ? `${t.lookDiagnosticsHint} ${t.lookDiagnosticsFromEnv.replace('{env}', diag.env)}` : t.lookDiagnosticsHint}
          />
        )}
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookFovHint}>
          <span className="shrink-0">{t.lookFov}</span><HaloSourceMark prefKey={FOV_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={GAME_FOV_MIN}
            max={GAME_FOV_MAX}
            step={1}
            value={fov}
            onChange={(e) => setFov(Number(e.currentTarget.value))}
            aria-label={t.lookFov}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{fov}</span>
        </label>
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookSharpeningHint}>
          <span className="shrink-0">{t.lookSharpening}</span><HaloSourceMark prefKey={SHARPENING_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={SHARPENING_MIN}
            max={SHARPENING_MAX}
            step={SHARPENING_STEP}
            value={sharpening}
            onChange={(e) => setSharpening(Number(e.currentTarget.value))}
            aria-label={t.lookSharpening}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{sharpening}</span>
        </label>
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookHudOpacityHint}>
          <span className="shrink-0">{t.lookHudOpacity}</span><HaloSourceMark prefKey={HUD_OPACITY_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={HUD_OPACITY_MIN}
            max={HUD_OPACITY_MAX}
            step={HUD_OPACITY_STEP}
            value={hudOpacity}
            onChange={(e) => setHudOpacity(Number(e.currentTarget.value))}
            aria-label={t.lookHudOpacity}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{hudOpacity}</span>
        </label>
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookNavpointOpacityHint}>
          <span className="shrink-0">{t.lookNavpointOpacity}</span><HaloSourceMark prefKey={NAVPOINT_OPACITY_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={NAVPOINT_OPACITY_MIN}
            max={NAVPOINT_OPACITY_MAX}
            step={NAVPOINT_OPACITY_STEP}
            value={navpointOpacity}
            onChange={(e) => setNavpointOpacity(Number(e.currentTarget.value))}
            aria-label={t.lookNavpointOpacity}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{navpointOpacityLabel(navpointOpacity)}</span>
        </label>
        <div className="col-span-2 flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <SettingsToggle label={t.lookUiBloom} pressed={uiBloom} onToggle={toggleUiBloom} hint={t.lookUiBloomHint} />
          </div>
          <HaloSourceMark prefKey={UI_BLOOM_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
        </div>
        <div className="col-span-2 flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <SettingsChoice
              label={t.lookFeedBackground}
              value={feedBackground.mode}
              options={FEED_BACKGROUND_MODES.map((id) => ({ id, label: t.lookFeedBackgroundModes[id] }))}
              onChange={feedBackground.setMode}
              hint={t.lookFeedBackgroundHint}
            />
          </div>
          <HaloSourceMark prefKey={FEED_BACKGROUND_MODE_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
        </div>
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookFeedBackgroundOpacityHint}>
          <span className="shrink-0">{t.lookFeedBackgroundOpacity}</span><HaloSourceMark prefKey={FEED_BACKGROUND_OPACITY_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={FEED_BACKGROUND_OPACITY_MIN}
            max={FEED_BACKGROUND_OPACITY_MAX}
            step={FEED_BACKGROUND_OPACITY_STEP}
            value={feedBackground.opacity}
            onChange={(e) => feedBackground.setOpacity(Number(e.currentTarget.value))}
            aria-label={t.lookFeedBackgroundOpacity}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{feedBackground.opacity}</span>
        </label>
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookReticleOutlineThicknessHint}>
          <span className="shrink-0">{t.lookReticleOutlineThickness}</span><HaloSourceMark prefKey={RETICLE_OUTLINE_THICKNESS_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={RETICLE_OUTLINE_THICKNESS_MIN}
            max={RETICLE_OUTLINE_THICKNESS_MAX}
            step={RETICLE_OUTLINE_STEP}
            value={reticleOutline.thickness}
            onChange={(e) => reticleOutline.setThickness(Number(e.currentTarget.value))}
            aria-label={t.lookReticleOutlineThickness}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{reticleOutline.thickness}</span>
        </label>
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookReticleOutlineOpacityHint}>
          <span className="shrink-0">{t.lookReticleOutlineOpacity}</span><HaloSourceMark prefKey={RETICLE_OUTLINE_OPACITY_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={RETICLE_OUTLINE_OPACITY_MIN}
            max={RETICLE_OUTLINE_OPACITY_MAX}
            step={RETICLE_OUTLINE_STEP}
            value={reticleOutline.opacity}
            onChange={(e) => reticleOutline.setOpacity(Number(e.currentTarget.value))}
            aria-label={t.lookReticleOutlineOpacity}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{reticleOutline.opacity}</span>
        </label>
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookScreenEffectsHint}>
          <span className="shrink-0">{t.lookScreenEffects}</span><HaloSourceMark prefKey={SCREEN_EFFECTS_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={SCREEN_EFFECTS_MIN}
            max={SCREEN_EFFECTS_MAX}
            step={SCREEN_EFFECTS_STEP}
            value={screenEffects.screenEffects}
            onChange={(e) => screenEffects.setScreenEffects(Number(e.currentTarget.value))}
            aria-label={t.lookScreenEffects}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{screenEffects.screenEffects}</span>
        </label>
        <label className="col-span-2 flex items-center gap-2 text-xs text-muted-foreground" title={t.lookScreenEffectsExposureHint}>
          <span className="shrink-0">{t.lookScreenEffectsExposure}</span><HaloSourceMark prefKey={SCREEN_EFFECTS_EXPOSURE_KEY} label={t.lookFromHalo} hint={t.lookFromHaloHint} />
          <input
            type="range"
            min={SCREEN_EFFECTS_MIN}
            max={SCREEN_EFFECTS_MAX}
            step={SCREEN_EFFECTS_STEP}
            value={screenEffects.exposure}
            onChange={(e) => screenEffects.setExposure(Number(e.currentTarget.value))}
            aria-label={t.lookScreenEffectsExposure}
            className="h-3 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <span className="w-7 shrink-0 text-right font-mono tabular-nums text-foreground">{screenEffects.exposure}</span>
        </label>
        <div className="col-span-2">
          <SettingsToggle
            label={t.lookAspect169}
            pressed={aspectLock}
            onToggle={toggleAspectLock}
            hint={t.lookAspect169Hint}
          />
        </div>
        <div className="col-span-2">
          <SettingsChoice
            label={t.lookResolution}
            value={resolution}
            options={resolutionOptions}
            onChange={setResolution}
            hint={t.lookResolutionHint}
          />
        </div>
      </div>
    </section>
  )
}
