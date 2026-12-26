// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { stockShadowRender } from './shadowSplit3d'
import { SHADOW_PROXY_LAYER } from './shadowProxy3d'
import { selectSun } from './probes3d'
/**
 * replayScene3d.ts — the 3D replay scene: WebGL render, players, cameras.
 *
 * It owns no time: the page's player advances its image and the view calls `render(frame)`
 * once per screen frame. Cameras: first and third person on the followed player (the page's
 * viewpoint), free (orbit around it), and the orthographic top-down view (`topDownView3d`)
 * drawing the same scene straight down as one fixed map picture; it also draws the 3D view's corner minimap.
 *
 * The replay and the map are in Halo world units (1 u = 3.048 m), not meters: measured
 * median run speed 2.3 u/s, that of a Spartan. All sizes below are in u.
 *
 * The match action (shots, flights, deaths, objects, vehicles) is placed by the action
 * layers (`actionScene3d`) at each rendered frame; a surface layer can be posed on the map
 * after it (`attachLayer`) and is released with the scene.
 *
 * The video export takes the scene (`beginExport` .. `endExport`, cf. `export/replay3dExportStore`):
 * it renders at the file's size and camera, holds what the screen view asks in the meantime,
 * and `render` draws nothing while it runs.
 */
import * as THREE from 'three'
import { markStep, newProfile, PASS_COST_NAMES } from './renderProfile3d'
import { costEnd, costFrameEnd, costRow, costStart } from './effectCost3d'
import { SlowFrameRing } from './slowFrames3d'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { framesPerSecond, frameToMs } from '@/lib/replay/replayLogic'
import { loadScopeLensBitmaps, setScopeLensSubjects } from './scopeLens3d'
import { FirstPersonArms3d, type GadgetInUse } from './firstPersonArms3d'
import { firstPersonUseFamilies } from './equipmentUse3d_logic'
import { activationPlaying, boneNamed, carriedFamilies, HeldGadget, markerFor, ORIGIN_MARKER, placementOf, staysOnUseMarker, type ArmorChoice, type GadgetLook, type HeldTables } from './heldEquipment3d'
import { firstPersonFolder } from './firstPersonRig3d'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import type { Export3dSetup, ExportCamera3d, ExportExposure3d, ExportNavMark3d, ExportPicture3d, ExportSubframe3d, ExportTag3d, Replay3DExportSource } from '../export/replay3dExportStore'
import type { Action3dInputs } from './action3dInputs'
import { resolveExportAids, type Aids3d } from './aids3d'
import { Ground, InkCache, TAG_CLASS } from './actionKit'
import { buildActionScene } from './actionLayers3d'
import type { ActionScene3d } from './actionScene3d'
import { AutoExposure3d, METER_H, METER_W, viewPvExposure } from './autoExposure3d'
import { meterRegionMeans } from './autoExposure3d_logic'
import { FILM_TICK_JUMP, filmTickDue, filmTickForce, filmTickRest, filmTickState, poseHeldOn } from './filmTick3d'
import type { SpartanArmory } from './armory3d'
import { attachBoneNamedOf, attachBoneOf, drawnWeapon, makeAvatar, markerHeightOf, placeBody, placePlayer, prepareHeldCopy, refreshPoseMatrices, releaseWeapon, showBodyFx, showWeapon, wearSpartan, type Avatar } from './avatar3d'
import { NO_IMPACTS, setShellWarmLook, withShellsLit, type BodyFxState, type BodyShell } from './bodyShell3d'
import { drawRecorder, ledgerId, markHeldWeapon } from './drawRecorder3d'
import { viewGripOf } from './viewGrip3d'
import { BODY_CENTER, EYE_HEIGHT } from './body3d'
import type { SoundListener } from '../sound/soundSpatial'
import { LabelPainter, type LabelView } from './labelPaint3d'
import { LabelRenderer, warmLabels } from './labelRenderer3d'
import { withMatricesOnce } from './matrixWalk3d'
import { installBodyCull } from './bodyCull3d'
import { installParticleFadeDepth } from './nearFadeDepth3d'
import { SINGLE_PASS_SWEEP_FRAMES, sweepSinglePass } from './singlePass3d'
import { ownTagHidden, placeTag, tagDropOf } from './nameTags3d'
import type { LabelMark3d } from './navMarks3d'
import { gameTagLook, setMark, tagMark, teamMarkMark, type TeamMark } from './teamMarks3d'
import { FreeFly } from './freeFly3d'
import { clipTime, MapMotion } from './mapMotion3d'
import { SurfaceCaster, type SurfaceHit } from './surfaceCaster3d'
import { attachRenderer, detachRenderer, getSessionKtx2Loader } from './sessionRenderer3d'
import { CAMERA_FAR_MIN, drawnBox, farPlaneFor } from './cameraFar3d'
import { farthestCorner, Lighting, withoutHaze } from './lighting'
import { syncLayerView, type LayerView } from './layerView3d'
import { LIGHT_TERM_UNIFORMS } from './lightTerms3d'
import { depthFogOf, setDepthFog, setFogStartView } from './depthFog3d'
import { atmosphereMeterMaterials, atmosphereOf, atmosphereReady, setAtmosphere } from './atmosphere3d'
import { ForgeProps3d, type RestingGrenade } from './forgeProps3d'
import { dispenserGrenadesOf } from '../model/dispenserGrenades'
import { loadCamoDistortion } from './activeCamo3d'
import { FLARE_SIGHT_SLACK_U, PadGlow3d, padGlowsOn, POWERUP_CLASS } from './padGlow3d'
import { prepareWeaponPads, type PadSpot } from './pickups3d'
import { padStateAt } from '../model/weaponPadTime'
import { creerCiel, levelSkyLight, setCloudClock, skyBackgroundOf } from './ciel3d'
import { createSkyDome, disposeSkyDome, isSkyDome, setSkyDomeMeter } from './skyDome3d'
import { readSkyLight } from './bakedLight'
import { LOOK3D_DEFAULT, type Look3d } from './look3d'
import { levelReflectionValue, resolveHwProbe, type BakedLight } from './bakedLightShader'
import type { MapModel, SurfaceModel } from './mapModel'
import { screenFamilyState, setScreenFamily } from './screenFamily3d'
import { buildPostFx, PASS_NAMES, type PostFx3d } from './postFx3d'
import { armDrawCensusFrame, installDrawCensus } from './drawCensus3d'
import { installMapCensus } from './mapCensus3d'
import { currentPerfToggles, exposureFreezeOn, exposureHold, installPerfToggles, installSceneCensus, PERF_TOGGLES_DEFAULT, type PerfToggles } from './perfToggles3d'
import { setMapTerms } from './mapTerms3d'
import { painterSortStable, programGroupSort, rendererProgramKey, type OpaqueSortItem } from './opaqueSort3d'
import { perfMeasurementWanted } from './perfMeasure3d'
import { frameColumn, frameRecorder, installFrameRecord } from './frameRecord3d'
import { armMultiDrawCensus } from './multiDrawCensus3d'
import { armDrawCaptureFrame, installReplayScreenHook } from './drawCapture3d'
import { coverArrayUniforms } from './arrayUniformCache3d'
import { PlayerHide } from './playerHide3d'
import { FREE_CAMERA_SETTLE_FRAMES, glOcclusionOps, PlayerQueries } from './playerQuery3d'
import { CAPSULE_POINT_COUNT, MAX_SAMPLE_POINTS, OcclusionTrack, resetCensusSums, samplePoints, weaponFarEnd, type OcclusionCensus, type OcclusionRayStats } from './playerOcclusion3d'
import { AVATAR_RADIUS } from './outline3d'
import { loadOutlinePatterns } from './outlinePatterns3d'
import { resolutionPixelRatio, screenPixelRatio, SettledResize, sizeComposerToBuffer } from './settledResize3d'
import { GpuTimer } from './gpuTimer3d'
import { BACK_FACE_NAME } from './backFaces3d'
import { withoutMaterials } from './hiddenMaterials3d'
import { pickupHullMaterials } from './itemOutline3d'
import { depthOnceState } from './depthOnce3d'
import { buildDepthPrepass, DEPTH_PREPASS_NAME, type DepthPrepass } from './depthPrepass3d'
import { dropUnfinished, flatDrawState, markStillUnder } from './flatDraw3d'
import { glowMoves } from './glowAnimation3d'
import { setLiveUploads } from './liveUpload3d'
import { batchCulling, batchLayer, type LayerBatches } from './layerBatch3d'
import { beginMapCullCapture, endMapCullCapture, mapCullState, mapCullWanted, withMeterPass } from './mapCull3d'
import { cullPieces, cullSpots, withoutHidden, type CullSpots } from './mapPieces3d'
import { MapCullPyramid } from './mapCullPyramid3d'
import { drawnBy } from './surfaceProbe3d'
import { warmUp3d } from './warmup3d'
import { gameBloomWarmMaterials } from './gameBloom3d'
import { volumetricWarmMaterials } from './volumetric3d'
import { dofWarmMaterials } from './dof3d'
import { makeLateDrawer } from './lateDraw3d'
import { clearCachedCompiler, clearLateCompiler, clearLateDrawer, compileReady, setCachedCompiler, setLateCompiler, setLateDrawer } from './compileReady3d'
import { parseKtx2Bytes } from './ktx2Textures3d'
import { releaseUploadedTexels } from './texelRelease3d'
import { clearPlayerReflectionVariant, setPlayerCompileProbes, setPlayerReflectionVariant, withPlayerCompileProbes } from './playerProbe3d'
import { serialize } from './serialiser3d'
import { now, measureDuration, timed, timedSync } from './perf3d'
import { decodeImages, mountHudWarmStage } from './hudWarmStage3d'
import { onDrawThread, sendWarmLabels } from './drawThread/onDrawThread'
import type { HudLightWire } from './drawThread/protocol'
import { noteWarmed } from '../ui/hudPaintKinds'
import { hudPaintSamples, sampleImageUrls, type HudPaintSources } from '../ui/hudPaintWarm'
import { prepareHudWires } from '../ui/hudWiresPaint'
import { servedSlotLayers } from '../ui/slotBackdropPaint'
import { probeSurface, type SurfaceProbe } from './surfaceProbe3d'
import { aimDirThree, buildTracks3d, toThree, type LifeAt3d, type PlayerState3d, type Tracks3d } from './tracks3d'
import { scriptClockOf, scriptOutlines, scriptPovAt, scriptShockLook, type CameraScript, type SceneObject, type ScriptClockView, type ScriptSubjects, type ScriptVec3 } from './cameraScript3d'
import type { EventShot } from './cameraScriptStore'
import { povStep, type PovRestore } from './scriptPov3d'
import { castBelow, nearCoverOf, SIGHT_MIN_AXIS_COS, sightBlocked, sightBlockOf, type SightCast, type SightHit } from './cameraSight3d'
import { LOOK_INSIDE_REACH, LOOK_MAX_DROP, LOOK_SHELL_DIRS, LOOK_SHELL_REACH, type LookProbe, type LookScreenPoint } from './cameraLook3d'
import { activeHoldOf, activeHolds, holdStateAt, lerpHeading, type Hold, type HoldState } from './hold3d'
import { heroRigOf, heroRimTint, resolveHeroLight, type Vec3 as HeroVec3 } from './heroLights3d'
import { clearHeroRigs, setHeroRigs, type HeroRigUniform } from './heroLightShader3d'
import { holdMix } from './holdPose3d'
import { NO_SHIELD_FX } from './shields3d'
import { type ClipMix } from './clipSample3d'
import { PoseClips } from './poseClips3d'
import { type SpartanClip } from './clips3d'
import { ScopeView3d } from './scopeView3d'
import { ReplayExportScene3d } from './replayExportScene3d'
import { measureOriginAboveFloor, raycasterFloorCast, ReplayCamera3d, type FloorCast } from './replayCamera3d'
import { MapCut3d } from './mapCut3d'
import type { SceneView3d } from './topDownLogic'
import type { OverviewImage } from './topDownMinimap3d'
import { TopDownView3d } from './topDownView3d'
import { TranslocatorScreenPass } from './translocatorScreen3d'
import { ScreenEffectSettings3d } from './screenEffectSettings3d'
import { shieldFloodAt, shieldFloodFilter } from '../model/shieldFlood'
import { combineScreenLayers, oddballPulseAge, oddballPulseAt } from '../model/oddballPulse'
import { carriedObjectAt } from '../model/weaponInHand'
import type { DeadPose, MarkerPose } from './playerMarkers3d'
import { sharedStore } from './pieceMerge3d'
import { stepCharmSwings } from './charmSwing3d'
import { clesRigsRejeu, playerRigKeys } from './riggedWeapons3d'
import { EQUIP_FAMILY_CAMO } from '../model/equipmentFx'
import { GAME_FOV_DEFAULT, verticalFovOf } from '../model/fovLogic'
import { magsForWeapon, type ScopeTiming } from '../model/scopeLogic'
import { publishHeldWeapons, weaponModelKey, weaponModelVariantKey, type HeldWeaponRecord, type WeaponModels } from './weaponModels3d'
import { WeaponCharms } from './weaponCharm3d'
import { indexReads } from './indexField3d'
import { beginGenCatchUp, endGenCatchUp } from './particleGenerators3d'
import { readRedReticle, type HeldWeapon } from './redReticle3d'
import { containedBox, lightRectOf, uvRectOf, type HudLightSource, type LinearPlacement } from './hudLight3d'
import type { FilmAllegiance } from '@/lib/replay/filmAllegiance'
import { ExposureStep } from '../ui/idleDraw'
import { landShieldReadbacks } from '../ui/shieldLightGpu'
import { bloomShieldLightThree, composeShieldSurface, drawShieldExtrasThree, drawShieldQuadsThree, shieldSurfaceCapable, warmShieldSurfaceSource, warpShieldSurfaceThree, type ShieldSurfaceBloom, type ShieldSurfaceExtra, type ShieldSurfaceLayer } from '../ui/shieldSurfaceGpu'
import type { CanvasRegion } from '../ui/hudWarpPaint'
import type { Images } from '../ui/shieldLightPaint'
import type { GpuLightQuad } from '../ui/shieldLightGpu'
import type { Level, Prepared } from '../ui/shieldLightPaint'
import { HUD_WARP_SHIELD_NAME, servedHudWarp, type HudWarp } from '../model/hudWarp'
import type { ShieldLightQuad } from '../model/shieldScreen'
declare global {
  interface Window {
    /**
     * The avatars' pose half rate: 1 poses every frame (the old way), any other value (default:
     * unset) poses an unseen player every other frame, staggered by player. The export's calls to
     * `placeAvatars` never read it (a video frame must pose every player every frame).
     */
    __it3dAvatarPoseRate?: number
    /** The pose half rate's ledger (totals since load): one object, updated in place. */
    __it3dPoseSkips?: { posed: number; skipped: number }
    /**
     * The film-rate tick switch (the two-rate frame, phase 1, `filmTick3d`): `false` makes every
     * displayed frame a tick (the pre-tick behavior, every film-side step at display rate);
     * anything else (default: unset) runs the film-side work at most 60 times a second of wall
     * time, and not at all while the film frame does not move.
     */
    __it3dFilmTick?: boolean
    /** Wakes a resting screen (Replay3DView's IdleDraw) so the next frames draw; tools call it before reading the picture. */
    __it3dWake?: () => void
    /** The film tick's ledger (totals since load): one object, updated in place. */
    __it3dFilmTicks?: { ticks: number; skipped: number }
    /**
     * The screens family's live switch (`screenFamily3d`): `set(false)` draws a screen as a plain
     * lit surface (no blend, no scanline), a recompile each way; `on()` reads it back.
     */
    __it3dScreenFamily?: { on: () => boolean; set: (on: boolean) => void }
    /** The slow-frame log (`slowFrames3d`): the last slow frames, newest first (the screen's frames only). */
    __it3dSlowFrames?: {
      frames: number
      slow: number
      threshold: { ms: number; gap: number }
      last: () => unknown
      clear: () => void
      summary: () => unknown
    }
  }
}
/** 1st person, 3rd person, free view, or orbit view (turning around a point, `frameEvent`). */
export type CameraMode3d = 'fp' | 'tp' | 'free' | 'orbit'
const VIEW_MODES: readonly CameraMode3d[] = ['fp', 'tp', 'free', 'orbit']
/** The followed player: alive, dead, not yet spawned, or no followed player. */
export type PovStatus = 'alive' | 'dead' | 'unspawned' | 'none'
// Free camera start: behind and above the followed player (u).
/** Wall ms a screen frame gives the particle plays catching up after a seek (`beginGenCatchUp`). */
const GEN_CATCH_UP_MS = 4
/** Room (u, 1.2 m) round a rack's or pad's box as loaded, for the doors and rings its clips move and the grenades put on it (`propSpots`). */
const PROP_REACH = 0.4
/** The frame record's columns this scene writes (`frameRecord3d`). */
const RECORD_READBACK = frameColumn('readback')
const RECORD_RENDER = frameColumn('render')
const RECORD_METERED = frameColumn('metered')
const RECORD_TICK = frameColumn('tick')
const RECORD_SEEKED = frameColumn('seeked')
const RECORD_CALLS = frameColumn('calls')
const RECORD_TRIS = frameColumn('tris')
const RECORD_NEW_PROGRAMS = frameColumn('newPrograms')
const RECORD_BUF_W = frameColumn('bufW')
const RECORD_BUF_H = frameColumn('bufH')
/** The free or orbit camera's step inside `act` (`effectCost3d`). */
const CAMERA_COST = costRow('Camera', '*', 'free/orbit camera step')
const FREE_BACK = 3
const FREE_RISE = 1.5
// Framing an event (`frameEvent`), a view choice: this far from the event's place (u; 1 u is about 3 m,
// so a blast fills the view: Jordan found 9 u far too far back), from the
// first open direction among these elevations (degrees) and azimuth steps around the current view's
// side, kept this far in front of a wall, a decor piece or a pane of glass (`framingCaster`); the
// cast starts this far out (a place on a wall). A direction is open when its center ray and four
// rays to FRAME_CLEAR_OFFSET around the camera's place all reach it (no edge grazing the view).
const FRAME_DISTANCE = 1
// An object whose effects fade out near the camera (a grenade: the Frag's fireball and smoke draw
// nothing closer than 1-2 u and are whole only past 2.5-4.5 u, effe 5251a763's near fades) is framed
// from past the largest near fade it plays (`ActionScene3d.nearFadeReach`) plus this margin (u): the
// cloud rises about 1 u toward a camera above it in its first half second. A framing choice, not game
// data.
const FRAME_NEAR_FADE_MARGIN = 1
const FRAME_ELEVATIONS_DEG = [30, 15, 45]
const FRAME_AZIMUTH_STEPS_DEG = [0, 45, -45, 90, -90, 135, -135, 180]
const FRAME_WALL_GAP = 0.12
const FRAME_CAST_START = 0.05
const FRAME_CLEAR_OFFSET = 0.12
// After a framing, the page's own switch to the orbit camera keeps the framed view for this long.
const FRAME_HOLD_MS = 1000
// The orbit camera's reach (u), as the wheel sets it.
const ORBIT_REACH_MIN = 0.3
const ORBIT_REACH_MAX = 60
// Once the way clears, the orbit camera moves back out to its reach at this speed (u/s); it comes in
// front of a surface at once.
const ORBIT_EASE_OUT = 2
// After a framing, an object this far (u) from the framed place is framed again where it is.
const ORBIT_REFRAME_U = 0.5
// An event shot (`eventShot`) sweeps this far to either side of the orbit's angle (degrees).
const EVENT_SHOT_SWEEP_DEG = 30
// Play area: the replay positions' box, grown by PLAY_MARGIN around and PLAY_HEADROOM above (roofs, bridges).
const PLAY_MARGIN = 15
const PLAY_HEADROOM = 20
// Sun for a map whose mesh does not publish the game's: chosen by eye on Recharge.
const SUN_FALLBACK = { azimuth: 217, elevation: 58 }
// The old daylight reference of the sky's factor: the sky keeps its previous look, independent of
// the sun's game-unit intensity (the factor is computed where the sky is built, `attach`).
const SUN_REFERENCE_DAYLIGHT = 2
const SKY_TINT = 0x9fb4c8
const FOG_NEAR = 60
const FOG_FAR = 220
/** How long the video export waits, per frame, for a model a frame asked for (ms). */
const EXPORT_LOAD_WAIT_MS = 20_000
/** The longest the warm-up waits for the match's effect pools and their files (ms): local reads. */
const EFFECT_POOLS_WAIT_MS = 20_000

/** What a disposed scene's methods answer: nothing (falsy for a boolean answer such as `beginLayer`;
 *  its callers only `await` the async ones, never chain `.then` on them). */
const DISPOSED_ANSWER = undefined

/**
 * husk empties a disposed scene for good (see `ReplayScene3d.dispose`): every method and getter
 * becomes a no-op on the instance (a late call, from a load that finished after the match closed
 * or a listener nobody removed, does nothing and never throws), then every field is dropped, so
 * whatever still points at the instance holds nothing of its match.
 */
export function husk(target: object): void {
  const self = target as Record<string, unknown>
  for (let proto = Object.getPrototypeOf(target); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor' || Object.prototype.hasOwnProperty.call(self, name)) continue
      const d = Object.getOwnPropertyDescriptor(proto, name)
      if (!d) continue
      if (typeof d.value === 'function' || d.get) Object.defineProperty(self, name, { value: typeof d.value === 'function' ? () => DISPOSED_ANSWER : undefined, configurable: true, writable: true })
    }
  }
  for (const k of Object.keys(self)) {
    // The flag, the session's shared renderer, and the camera (a public field a reader may still touch; small).
    if (k === 'disposed' || k === 'renderer' || k === 'camera') continue
    const v = self[k]
    if (typeof v === 'function') self[k] = () => DISPOSED_ANSWER
    else if (v !== null && typeof v === 'object') self[k] = null
  }
}

/** finishPicture runs what is left of a `picture`, all of it when none of it ran yet, and gives the followed player's status. */
export function finishPicture(picture: Generator<undefined, PovStatus>): PovStatus {
  let at = picture.next()
  while (!at.done) at = picture.next()
  return at.value
}

export class ReplayScene3d implements Replay3DExportSource {
  private readonly renderer: THREE.WebGLRenderer
  /** The GPU filters float textures linearly (the baked probe read's hardware path needs it, `resolveHwProbe`). */
  private readonly floatLinear: boolean
  private readonly labels = new LabelRenderer()
  /** Draws the labels in the picture (`drawLabels`); null on the page's own thread, where they are HTML. */
  private readonly labelPainter: LabelPainter | null
  private readonly labelMarks = new Map<THREE.Object3D, LabelMark3d>()
  private readonly scene = new THREE.Scene()
  readonly camera: THREE.PerspectiveCamera
  private readonly orbit: OrbitControls
  private readonly fly = new FreeFly()
  /** The compositor: ambient occlusion and team outline (`postFx3d`). */
  private readonly post: PostFx3d
  private readonly lighting: Lighting
  private readonly raycaster = new THREE.Raycaster()
  /** The particle cast's broad phase, built for the map's and the layer's pick surfaces (particleCast). */
  private caster: { a: THREE.Mesh[] | null; b: THREE.Mesh[] | null; caster: SurfaceCaster } | null = null
  private framing: { a: SurfaceModel | null; b: SurfaceModel | null; caster: SurfaceCaster } | null = null
  /**
   * A camera script's cutaway `near`, on the map's materials only (`mapCut3d`): aimed around the
   * 3D view's composer render, at rest for every other draw.
   */
  private readonly mapCut = new MapCut3d()
  /** The height (three's y) a tool's look hides the map over (`cutAbove`), null: none. */
  private mapAbove: number | null = null
  private readonly avatars = new Map<string, Avatar>()
  /** The equipment gadget hanging on each player's Spartan while carried (`showCarried`), by xuid. */
  private readonly gadgets = new Map<string, HeldGadget>()
  private readonly gadgetBones = new WeakMap<THREE.Object3D, Map<string, THREE.Object3D | null>>()
  /** Each player's armor choice (`armorChoice`), by xuid; cleared with the armory. */
  private readonly armorChoices = new Map<string, ArmorChoice | null>()
  /**
   * The behind-the-map occlusion test (`playerOcclusion3d`), run only while
   * `window.__it3dOcclusionOn === true`: the players it calls hidden from the main camera are left
   * out of the main view's draws (`playerHide3d`; their shadow and outline stay).
   */
  private readonly playerHide = new PlayerHide()
  /** The roots hidden this frame (`hiddenRoots`), reused. */
  private readonly hiddenRootList: THREE.Object3D[] = []
  /**
   * The players left out of the exposure meter's draw (`meterRoots`), the same mechanism as
   * `playerHide`, for the meter's render only. Jordan's call (2026-11-28): the meter's frame was
   * the frame-time tail (about 440 draws every sixth frame on Recharge, 89 of them players), and
   * leaving the players out moved the settled exposure by at most 0.001 stops (Recharge 60 / 200
   * s, same launch). `window.__it3dMeterPlayers === true` keeps them in (the A/B).
   */
  private readonly meterHide = new PlayerHide()
  private readonly meterRootList: THREE.Object3D[] = []
  private readonly occlusionTracks = new Map<string, OcclusionTrack>()
  /** The avatars the test calls hidden this frame (reused; empty while the flag is off). */
  private readonly occlusionHidden: Avatar[] = []
  /** The test's frame number (its jitter phase and stagger), and the next track's stagger slot. */
  private occlusionFrame = 0
  private occlusionSlot = 0
  /** The flag's mode last frame (null off): when it changes, the sums and the tracks start over. */
  private occlusionMode: 'queries' | 'rays' | null = null
  /**
   * The GPU occlusion queries (`playerQuery3d`), made the frame `window.__it3dOcclusionOn === true`
   * turns on and disposed the frame it turns to anything else: off, no proxy exists.
   */
  private playerQueries: PlayerQueries<WebGLQuery> | null = null
  private readonly occlusionHand = new THREE.Vector3()
  private readonly occlusionFar = new THREE.Vector3()
  private readonly occlusionStats: OcclusionRayStats = { rays: 0, casts: 0 }
  /** Per weapon model source, its far end in the model's frame (`weaponFarEnd`), null without a mesh. */
  private readonly occlusionMuzzles = new WeakMap<THREE.Object3D, THREE.Vector3 | null>()
  private readonly occlusionFrustum = new THREE.Frustum()
  private readonly occlusionViewProj = new THREE.Matrix4()
  private readonly occlusionSphere = new THREE.Sphere(new THREE.Vector3(), AVATAR_RADIUS)
  private readonly occlusionRight = new THREE.Vector3()
  private readonly occlusionUp = new THREE.Vector3()
  private readonly occlusionEye = new THREE.Vector3()
  /** A player's body center, where its reflection is picked (`Lighting.reflectionAt`); scratch. */
  private readonly bodyPoint = new THREE.Vector3()
  private readonly occlusionFeet = new THREE.Vector3()
  private readonly occlusionPoints: THREE.Vector3[] = Array.from({ length: MAX_SAMPLE_POINTS }, () => new THREE.Vector3())
  private readonly occlusionCast = (from: THREE.Vector3, dir: THREE.Vector3, length: number, triangle: THREE.Triangle): SurfaceHit | null =>
    this.surfaceCaster().cast(from, dir, length, true, triangle) // a sight ray: lists within its share, builds only on the worker
  private readonly occlusionPublished: OcclusionCensus = {
    inView: 0, hidden: 0, blockedNow: 0, rays: 0, casts: 0, ms: 0, glassBlocks: false,
    frames: 0, sumInView: 0, sumHidden: 0, sumRays: 0, sumCasts: 0, sumMs: 0,
    resets: 0, lastReset: null,
  }
  /**
   * warmUp compiles the scene and warms the first frame's draw (shaders, textures, outline passes).
   * It no longer rebuilds the avatars (the first frame's pose, `placeAvatars`, already builds them)
   * nor pre-poses the corpse copies (`Corpses3d.take` makes each copy lazily at the death; the
   * hidden pre-copies are fronted by `prepCorpses` after the first frame is on screen).
   */
  /**
   * compileSkyMeter compiles the sky dome as the exposure meter draws it (`setSkyDomeMeter`: its
   * meter materials, in the scene, with its lights, fog and shadows). Compiled as full-screen
   * passes they took another key, and the meter's first draw linked them at the load's last render
   * (Recharge, 2026-12-02: 3.4 to 5.1 s, lights, fog and shadow map in the key). Resolved at once
   * without a dome.
   */
  private compileSkyMeter(): Promise<unknown> {
    const sky = this.ciel
    if (!sky || !isSkyDome(sky)) return Promise.resolve()
    const visible = sky.visible
    sky.visible = true
    setSkyDomeMeter(sky, true)
    try {
      return compileReady(this.renderer, sky, this.camera, this.scene)
    } finally {
      setSkyDomeMeter(sky, false)
      sky.visible = visible
    }
  }

  /** The draw-once this scene registered for late objects (setLateDrawer), cleared at dispose. */
  private lateDrawer: ((objects: readonly THREE.Object3D[]) => void) | null = null
  /** The compiler this scene registered for late objects (setLateCompiler), cleared at dispose. */
  private lateCompiler: ((object: THREE.Object3D, alone?: boolean) => Promise<void>) | null = null
  /** Takes down the warm-up's stage of marker looks (`mountHudWarmStage`); null when none is up. */
  private hudWarmRelease: (() => void) | null = null

  /** What the film will show for the HUD paint warm-up's image kinds (`hudPaintWarm`): set by the view before `warmUp`. */
  hudPaintSources: HudPaintSources | null = null

  /** releaseHudWarm takes down the warm-up's stage of marker looks: at ready, before the pre-game page lifts. */
  releaseHudWarm(): void {
    this.hudWarmRelease?.()
    this.hudWarmRelease = null
  }
  private cachedCompiler: ((object: THREE.Object3D) => boolean) | null = null
  /** This scene's source of the level probe players carry (playerProbe3d.setPlayerReflectionVariant). */
  private reflectionVariant: (() => THREE.Texture | null) | null = null

  /** Called as the warm-up's programs link (done of total): the load bar's count. */
  onWarmProgress: ((done: number, total: number) => void) | null = null

  readonly warmUp = serialize(async () => {
    try {
      // A first-person rig that lands from now on may miss the compile below: it links before it
      // can show (`linkLateRig`); the ones already loaded are compiled and drawn here (`loadedRoots`).
      this.arms?.warmUpStarted()
      // Outfits that finished dressing since the last posed frame are put on now, so the compile
      // below builds their programs (a frame would put them on after ready, linking in a draw).
      this.prepareAvatars()
      // The grenade dispensers' grenades: put on their sockets now so the warm-up compiles them and
      // draws their shadow. Put on at the first frame, they linked inside it (Live Fire 2026-11-30:
      // the grenade's own program and its depth variant, 0.8 to 1.5 s). Their models are requested
      // when the layer comes, which can be after the load's asset wait: waited for here (Live Fire
      // 2026-12-01: asked 4.8 s before the warm-up, not there at its start, and the grenade's
      // mapped depth program linked in the final render, 5.9 s).
      const wm = this.weaponModels
      const ranks = this.forgeProps?.grenadeRanks() ?? []
      if (wm && ranks.length > 0) {
        await timed('dispenser-grenades', () => Promise.race([
          Promise.all(ranks.map((rank) => wm.grenadeLoaded(rank))),
          new Promise((resolve) => setTimeout(resolve, EFFECT_POOLS_WAIT_MS)),
        ]))
      }
      this.forgeProps?.fillGrenades()
      // The effect pools the match will play (shots, grenades), made now so the warm-up compiles
      // and draws them (`warmDrawn`), and their files read so that draw uploads the textures.
      await timed('effect-pools', async () => {
        const deadline = performance.now() + EFFECT_POOLS_WAIT_MS
        await Promise.race([this.action?.prepareEffects(), new Promise((resolve) => setTimeout(resolve, EFFECT_POOLS_WAIT_MS))])
        await indexReads.idle(Math.max(0, deadline - performance.now()))
      })
      // Every look the name tags and markers can show: painted and drawn once here when the picture holds
      // them (`labelPaint3d`); as HTML, drawn once under the pre-game page from now until ready
      // (`hudWarmStage3d`), so their first raster is not a mid-film freeze.
      const painter = currentPerfToggles(this.knobs).labelsInPicture ? this.labelPainter : null
      if (painter) {
        const painted = timed('label-tiles', () => this.prepareLabels(painter))
        void this.weaponModels?.gate?.track(painted)
        await Promise.race([painted, new Promise((resolve) => setTimeout(resolve, EFFECT_POOLS_WAIT_MS))])
      }
      const samples = painter ? [] : await timed('hud-warm-samples', () => Promise.race([this.action?.hudWarmSamples() ?? Promise.resolve([]), new Promise<HTMLElement[]>((resolve) => setTimeout(() => resolve([]), EFFECT_POOLS_WAIT_MS))]))
      // Every kind of HUD element the film can add (kill feed rows, medal feed, lane marks...), painted
      // on the same stage (`hudPaintWarm`): a new kind's first raster built its GPU pipelines mid-film.
      const paint = timed('hud-paint-warm', async () => onDrawThread() ? [] : hudPaintSamples(this.hudPaintSources ?? undefined)) // the page's own drawing, not the draw thread's
      void this.weaponModels?.gate?.track(paint)
      const painted = await Promise.race([paint, new Promise<HTMLElement[]>((resolve) => setTimeout(() => resolve([]), EFFECT_POOLS_WAIT_MS))])
      // The visor wires' light canvas for the view's box (`prepareHudWires`, rastered in slices): made
      // at the first first-person frame, its CPU raster froze it 1.8 s (Live Fire, film 0:21). The HUD
      // root lies over the same box as the renderer's host. The weapon corner's slot backdrop layers
      // and their bitmap pixels are read in the same step (`servedSlotLayers`).
      // Started here, waited for (bounded) before the compile below.
      const hudBox = (this.renderer.domElement.parentElement ?? this.renderer.domElement).getBoundingClientRect()
      const hudCanvases = timed('hud-wires', async () => {
        if (onDrawThread()) return null // the page's HUD makes its own
        const wires = await prepareHudWires(hudBox.width, hudBox.height, window.devicePixelRatio || 1)
        servedSlotLayers()
        return wires
      })
      void this.weaponModels?.gate?.track(hudCanvases)
      // The markers' looks are label roots: shown in the real label layer as a label is (`warmLabels`),
      // so their raster is a first show's; their images decoded first (bounded).
      // (On the draw thread the page loads them, as it shows the samples it is sent below.)
      if (!onDrawThread()) await Promise.race([decodeImages(sampleImageUrls(samples)).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, EFFECT_POOLS_WAIT_MS))])
      this.releaseHudWarm()
      const unwarmLabels = warmLabels(this.labels, samples)
      if (onDrawThread()) sendWarmLabels()
      else noteWarmed(samples)
      const unstage = mountHudWarmStage(painted)
      this.hudWarmRelease = () => { unwarmLabels(); unstage() }
      // The atmosphere's tables, drawn once their programs linked off the main thread (`setAtmosphere`).
      await timed('atmosphere', () => Promise.race([atmosphereReady(), new Promise((resolve) => setTimeout(resolve, EFFECT_POOLS_WAIT_MS))]))
      // The gadgets the players carry, as their carried copy draws them (`prepareGadgets`).
      const gadgets = await timed('gadgets', () => this.prepareGadgets())
      // The players' weapon charms, one hidden copy of each (`prepareCharms`), for the warm-up.
      const charmCopies = await timed('charms', () => Promise.race([this.prepareCharms(), new Promise<THREE.Object3D[]>((resolve) => setTimeout(() => resolve([]), EFFECT_POOLS_WAIT_MS))]))
      gadgets.push(...charmCopies)
      // The first-person charms: each loaded rig carries its own hidden copies before the compile
      // below (`loadedRoots`), so the copy a rig shows is not a new material at its first draw; their
      // camo state is the warm-up's `stateCompiles` (`compileCharmStates`).
      this.arms?.prepareCharms(this.charms?.sources() ?? [])
      // The vehicles' lit copies (the map's light on each, `Vehicles3dLayer.prepareModels`), their
      // models waited for as the effect pools are.
      const litModels = await timed('lit-models', async () => (await Promise.race([this.action?.prepareModels() ?? Promise.resolve([]), new Promise<THREE.Object3D[]>((resolve) => setTimeout(() => resolve([]), EFFECT_POOLS_WAIT_MS))])))
      // The weapon pads' glows (the kit's spawned effect by the weapon's tier), in the scene hidden
      // until their weapon is up, so the warm-up compiles them.
      const padGlowRoot = await timed('weapon-pad-glow', () => Promise.race([this.prepareWeaponPadGlow(), new Promise<null>((resolve) => setTimeout(() => resolve(null), EFFECT_POOLS_WAIT_MS))]))
      // The Forge pads' glows (`PadGlow3d.prepare`): made now, not at the first frame after ready.
      const forgePadGlowRoot = await timed('pad-glow', () => Promise.race([this.preparePadGlow(), new Promise<null>((resolve) => setTimeout(() => resolve(null), EFFECT_POOLS_WAIT_MS))]))
      // The translocator's screen effect: its quad in the scene, hidden, so the warm-up links it.
      if (!this.translocScreen && this.doc && (this.doc.translocations.length > 0 || this.doc.riftPoses.length > 0)) {
        this.translocScreen = new TranslocatorScreenPass()
        this.scene.add(this.translocScreen.mesh)
      }
      // The top-down view's player markers: minted now, hidden, and drawn by the warm-up.
      const markersRoot = this.top?.prepareMarkers(this.avatars.entries()) ?? null
      // The shield impact's look and noise textures (counted by the load gate): the warm-up draws
      // every shell lit with them bound (`withShellsLit`); made at the first hit, they were fetched
      // inside the 0:08 freeze on Aquarius (wmxaeg9fe45ks-3).
      const shellLoad = this.action?.prepareBodyFx() ?? Promise.resolve(null)
      void this.weaponModels?.gate?.track(shellLoad)
      setShellWarmLook(await timed('shield-shell', () => Promise.race([shellLoad, new Promise<null>((resolve) => setTimeout(() => resolve(null), EFFECT_POOLS_WAIT_MS))])))
      await Promise.race([hudCanvases, new Promise((resolve) => setTimeout(resolve, EFFECT_POOLS_WAIT_MS))])
      try {
        await warmUp3d(this.renderer, this.scene, this.camera, { roots: [...Array.from(this.avatars.values(), (a) => a.group), ...(markersRoot ? [markersRoot] : []),...(this.arms?.loadedRoots() ?? []), ...gadgets, ...litModels, ...(this.translocScreen ? [this.translocScreen.mesh] : []), ...(padGlowRoot ? [padGlowRoot] : []), ...(forgePadGlowRoot ? [forgePadGlowRoot] : [])], detaches: this.weaponModels?.loadedSources() ?? [], composer: this.post.composer, passExtras: [...(this.post.meter?.materials?.() ?? []), ...atmosphereMeterMaterials(), ...gameBloomWarmMaterials(), ...volumetricWarmMaterials(), ...dofWarmMaterials(), ], stateCompiles: [() => this.compileSkyMeter(), () => this.lighting.split.compileMerge(), () => this.arms?.compileCharmStates() ?? Promise.resolve(), () => this.arms?.compilePaintStates() ?? Promise.resolve(), () => this.arms?.compileGadgetStates() ?? Promise.resolve()], avatars: [...this.avatars.values()], outline: this.post.outline, onProgress: (done, total) => this.onWarmProgress?.(done, total), playerReflection: this.lighting.playerReflectionVariant(), playerAtlas: this.lighting.playerAtlasVariant(), atlasRoots: litModels, withLens: (render) => this.withWarmLens(render), meterWarm: () => this.autoExposure?.warmDraw(this.renderer, this.scene, this.camera, (on) => this.lighting.setLightingOnly(on), this.ciel), withLit: (render) => withShellsLit(Array.from(this.avatars.values(), (a) => a.shell).filter((s): s is BodyShell => s !== null), render) })
      } finally {
        // Off the scene, not disposed: a disposed material releases its program, which the carried
        // copies (other materials with the same program key) then link again.
        for (const holder of gadgets) holder.removeFromParent()
        // The held first-person paint is drawn (the render above showed every rig's stand-ins).
        this.arms?.releasePaintStandIns()
      }
      // The corner minimap draws to the screen after the first frame: its image and programs too.
      await this.top?.prepareMinimap()
      // The merges' texture arrays get room for the weapons first held later in the film, uploaded
      // now: grown after ready, an array copied every layer again inside a draw (9.1 s after a
      // seek, 05dfe4e9 on nit29, 2026-12-01; `TextureArrayStore.settle`).
      sharedStore().settle(this.renderer)
    } catch (error) { console.warn('3D replay: prewarming unavailable', error) }
  })
  /** The posed map: session-cached (`sessionAssetCache3d`) by its served path, not owned by this scene. */
  private model: MapModel | null = null
  /** The game's auto exposure for the attached map (`autoExposure3d`); null when its mesh carries no adaptation. */
  private autoExposure: AutoExposure3d | null = null
  /** The map's moving nodes (`mapMotion3d`), posed on the film's clock; null without motion nodes. */
  private motion: MapMotion | null = null
  /** The film time (s) at which the match clock reads 12:00 (the HUD's play window start); null unknown. */
  private matchStartSeconds: number | null = null
  /** The sky drawn: `ciel3d`'s sky, or the scenario's painted dome (`skyDome3d`) where the map draws it. */
  private ciel: ReturnType<typeof creerCiel> | THREE.Group | null = null
  private layer: SurfaceModel | null = null
  /** The play area's center (three axes) and its half diagonal (u), for the haze (`Lighting.fitHaze`). */
  private playCenter: THREE.Vector3 | null = null
  private playReach = 0
  /** The far plane that holds the posed map from the play area (`cameraFar3d`); a layer may push it further. */
  private mapFar = CAMERA_FAR_MIN
  /** The posed layer's batches (layerBatch3d), released with it. */
  private layerBatches: LayerBatches | null = null
  /** The layer batches' depth prepass (`depthPrepass3d`), released before the batches. */
  private layerPrepass: DepthPrepass | null = null
  /** The map's and the layer's own draws in the depth test (`mapPieces3d`): their removal. */
  private mapPieces: (() => void) | null = null
  private layerPieces: (() => void) | null = null
  /** The racks' and pads' places in the test. */
  private propSpots: CullSpots | null = null
  /** The posed layer's animated racks and pads (`forgeProps3d`), null without a layer. */
  private forgeProps: ForgeProps3d | null = null
  /** Reused by the action context's `restingGrenades`. */
  private readonly restingGrenadeList: RestingGrenade[] = []
  /** The document the props were joined to (`ForgeProps3d.bind`), so a new one re-joins them. */
  private forgePropsDoc: ReplayDocumentReady | null = null
  /** The props' resting set last handed to the shadow split (`ForgeProps3d.restVersion`), -1: none yet. */
  private forgeRestVersion = -1
  private ground: Ground | null = null
  private tracks: Tracks3d | null = null
  /** The players' colors given to `attach`: a player new in a later document (`extendDocument`) is colored by it. */
  private colorOf: ((xuid: string) => THREE.Color) | null = null
  /** The inputs and map path given to `enableAction`: a later document's action layers (`extendDocument`) are built with them. */
  private actionArgs: { inputs: () => Action3dInputs; meshPath?: string } | null = null
  /** The aids choice of the export under way (`exportAids`), set before its first frame; null when no export runs. */
  private exportAidChoice: { clean: boolean; scriptAids: Partial<Aids3d> | null } | null = null
  private mode: CameraMode3d = 'fp'
  /** When `frameEvent` last placed the free camera (performance.now ms). */
  private framedAt = -Infinity
  /** The orbit view's point (three coordinates), its reach as the wheel set it, and the distance the camera was last placed at. */
  private orbitPoint: THREE.Vector3 | null = null
  private orbitReach = FRAME_DISTANCE
  private orbitPlaced = 0
  private orbitStepAt = 0
  /** Whether the user holds the orbit (a drag under way), and the occlusion frames since the hand was last on it. */
  private orbitHeld = false
  // Dead in first person after the death camera's transition: the orbit turns about the death center.
  private deathOrbiting = false
  private orbitHandFrames = Infinity
  /** The film object the orbit turns around (`objectCenter`), null for a still point; whether the next step frames it again. */
  private orbitObject: SceneObject | null = null
  private orbitReframe = false
  /** The instant (document ms) of the event the orbit was framed on (`frameEvent`), null when chosen by hand. */
  private orbitEventMs: number | null = null
  /** The drawing view: perspective (3D) or the orthographic top-down (`topDownView3d`). */
  private view: SceneView3d = '3d'
  /** The top-down view, built when the map is attached; null without a map. */
  private top: TopDownView3d | null = null
  /** The player drawn for each biped slot at the posed frame, and whether he is the first-person view (`attachBone`). */
  private readonly drawnSlots = new Map<number, { xuid: string; firstPerson: boolean }>()
  private topPlayers: MarkerPose[] = []; private topDead: DeadPose[] = [] // the living and the dead, posed for the top-down view and the minimap
  /** The player the top-down view follows and rings: the page's viewpoint, null in free camera. */
  private topFollowed: string | null = null
  private povXuid: string | null = null
  private povRestore: PovRestore | null = null
  private readonly povFloorDrops = new Map<string, number>()
  private originAboveFloor = 0
  private lastFrame = 0
  private lastStatus: PovStatus = 'none'
  /**
   * Whether the auto exposure meter drew its lighting-only image during the last `render` call
   * (`AutoExposure3d.justMetered`), false in the top-down view where it never runs. Read by the
   * frame loop (`Replay3DView`) to tag the playback meter's frame-time samples.
   */
  lastFrameMetered = false
  /** The exposure the `exposureFreeze` / `exposureDiscard` diagnostics hold (`exposureHold`): the value
   *  captured on the first held frame; `undefined` when neither knob is on (cleared when they turn off). */
  private exposureHoldValue: number | null | undefined = undefined
  private readonly exportScene: ReplayExportScene3d
  private readonly cameraPlacement: ReplayCamera3d
  private action: ActionScene3d | null = null
  /** The layer's device props are joined to their targets (poseForgeProps, ForgeProps3d `bindDeviceTargets`). */
  private forgeDevicesBound = false
  private arms: FirstPersonArms3d | null = null
  /** The translocator's screen effect over the followed player's view (`translocatorScreen3d`), made at load when the match has one. */
  private translocScreen: TranslocatorScreenPass | null = null
  /** The game's Full Screen Effects and Exposure settings, followed live (screenEffectSettings3d). */
  private readonly screenSettings = new ScreenEffectSettings3d()
  /** The first-person prep (`arms.preparePlayer`) already started for the followed player. */
  private armsPlayerReady: string | null = null
  /** The first-person index read of the current arms (`FirstPersonArms3d.load`, never rejects); null without arms. */
  private armsIndexing: Promise<void> | null = null
  /** The hidden corpse copies have been fronted (`prepCorpses`); they are otherwise made lazily per death. */
  private corpsesPrepped = false
  private doc: ReplayDocumentReady | null = null
  private readonly scopeView = new ScopeView3d(verticalFovOf(GAME_FOV_DEFAULT))
  /** The game's FOV setting (horizontal degrees at 16:9): the camera's base field and a camera script's base. */
  private gameFovDeg = GAME_FOV_DEFAULT
  /** The players' feet for a camera script's player anchors (`scriptSubjectAt`), with the holds at the asked script time. */
  private readonly scriptSubjects: ScriptSubjects = {
    feetAt: (xuid, docMs, sMs) => this.scriptSubjectAt(xuid, docMs / this.msPerFrame, sMs),
    objectAt: (object, docMs) => {
      const c = this.objectCenter(object, docMs / this.msPerFrame)
      return c ? [c.x, -c.z, c.y] : null
    },
  }
  /** The pose clips on demand (`poseClips3d`), for a held player (docs/design/hold.md); disposed with the scene. */
  private readonly poseClips = new PoseClips()
  /** The script clocks, built once per set script object (`scriptClockOf`). */
  private readonly scriptClocks = new WeakMap<CameraScript, ScriptClockView>()
  /** The holds active at the current script time, cached on (script, time) by `currentHolds`. */
  private holdsCache: { script: CameraScript | null; sMs: number; holds: Map<string, Hold> } | null = null
  private fps = 30
  private weaponModels: WeaponModels | null = null
  /** The equipment pads' lens flares (`padGlow3d`), made once the weapon library is known. */
  private padGlow: PadGlow3d | null = null
  /** The weapon pads' glows (`PadGlow3d.prepareWeaponPads`), made at load before the warm-up. */
  private weaponPadGlow: PadGlow3d | null = null
  /** Per weapon pad glow index, its pad in the pickups layer's spots, and the per-frame shown flags. */
  private weaponPadGlowSpots: PadSpot[] = []
  private readonly weaponPadGlowShown: boolean[] = []
  /** The film frame the pad glows were last placed at (`placePadGlow`), for `__it3dPadGlowDebug`. */
  private padGlowFrame = -1
  private armory: SpartanArmory | null = null
  /** The players' weapon charms (`weaponCharm3d`), made at load (`prepareCharms`); null before. */
  private charms: WeaponCharms | null = null
  /** The followed player's first-person weapon (key and name), null with no key; `rig`: the arms+weapon rig is what's drawn. */
  inView: { key: string; name: string; rig: boolean } | null = null
  private readonly actionRoot = new THREE.Group()
  private feetDrop = 0
  private playTop = 0
  players: readonly { xuid: string; name: string }[] = []
  readonly profile = newProfile()
  /** The slow-frame log (`slowFrames3d`), over the screen's frames only (`render`). */
  private readonly slowFrames = new SlowFrameRing()
  /** The pass-CPU scratch, in `PASS_NAMES`'s order (reused every frame). */
  private readonly slowPassScratch: number[] = new Array<number>(PASS_COST_NAMES.length).fill(0)
  /** The renderer's program and texture counts at the previous frame (the slow log's deltas). */
  private slowPrevPrograms = 0
  private slowPrevTextures = 0
  private slowPrevAt = 0
  private slowPrevFilm = 0
  /** The slow-frame window published on `window.__it3dSlowFrames` (its counters read the ring). */
  private slowWindow: { frames: number; slow: number; threshold: { ms: number; gap: number }; last: () => unknown; clear: () => void; summary: () => unknown } | null = null
  /** The console's performance knobs (perfToggles3d), read at each frame. */
  private readonly knobs: PerfToggles = { ...PERF_TOGGLES_DEFAULT }
  private lookOcclusion = true
  /** The drawer's Level color grade setting (`Look3d.levelGrade`). */
  private lookGrade = false
  /** The drawer's Level bloom setting (`Look3d.levelBloom`). */
  private lookLevelBloom = false
  /** The drawer's Level haze setting (`Look3d.levelHaze`). */
  private lookLevelHaze = false
  private lookVolumetricLight = false
  /** The level effects' look flags (`setLook`), kept for a match whose layers are built later (`applyLevelEffects`). */
  private lookLevelEffects = LOOK3D_DEFAULT.levelEffects ?? false
  /** The "Kill effects" switch (`Look3d.killEffects`), read by the kill effects layer at its load and each frame. */
  private lookKillEffects = LOOK3D_DEFAULT.killEffects ?? true
  /** The drawer's Level sky light setting (`Look3d.levelSkyLight`). */
  private lookLevelSkyLight = false
  /** The drawer's Resolution setting: caps the drawing buffer's height (device px); null (Native) leaves it to the screen. */
  private resolutionCapHeight: number | null = null
  /** The single-pass sweep's last setting and frames since it ran (`singlePass3d`). */
  private singlePassOn = false
  private singlePassFrames = SINGLE_PASS_SWEEP_FRAMES
  /**
   * The opaque order grouped by program (the `programSort` knob's on state, `opaqueSort3d`), and the
   * state last applied to the renderer: the knob is read each frame, so the lead can A/B the
   * program switches against three's own painter order without a reload.
   */
  private readonly programSortOrder: (a: OpaqueSortItem, b: OpaqueSortItem) => number
  private programSortApplied = true
  /** The console's outline knob as last read (with post-processing on); a script can only turn the outline off on top of it. */
  private knobOutline = true
  /** The look's glow animation (`Look3d.glowAnimation`): off, the self-lit surfaces stay still and nothing runs per frame. */
  private lookGlow = true
  /** The match duration of a document frame (ms), the glow animation's clock (`frameToMs`). */
  private msPerFrame = 1000 / 30
  /** The match duration of a document frame (ms). */
  get frameMs(): number { return this.msPerFrame }
  private readonly gpu: GpuTimer
  /** Frames drawn by `render`, for the passes' GPU timing on every other one. */
  private frameCount = 0
  /**
   * Pose calls made by the screen's `placeAvatars` (`render`), for the half rate's stagger:
   * `(poseCallCount + playerIndex) % 2` alternates the skip per player. Advances only on film
   * ticks (the screen's `placeAvatars` call is gated to ticks), so the alternation is in ticks,
   * not rendered frames. The export's calls never advance it (they pose every frame, `halfRate`
   * false).
   */
  private renderCount = 0
  /**
   * The film-rate tick (`filmTick3d`): which frames are ticks of the screen's `render`. The film
   * data runs at ~30 fps and every film-side step is a pure function of the film frame (effects:
   * `action.update` reads the document by frame, no wall clock; the shadow pass redraws when the
   * film frame changes; the poses depend on the film frame), so on a 120-180 Hz screen redoing
   * them at display rate pays the cost 2-3 times over for the same result. The tick runs them at
   * most 60 times a second of wall time, and not at all while the film frame does not move.
   * NOT behind it: `action.update` (effects read the camera: their camera-distance input, the
   * level effects' frustum cull, the pad navpoints docked in front of it, the 1st-person muzzle).
   * BEHIND the tick (a non-tick frame keeps their previous results): `animateGlow`, the pose family (the bone poses of unseen players, `poseMotion`,
   * `poseForgeProps`), `lighting.updateShadows(frame)` (the dynamic shadow pass then redraws
   * only on ticks), and the half rate's stagger (the auto exposure meters on its own wall-clock
   * interval, `METER_MS`) (`renderCount` advances on ticks). AT DISPLAY RATE,
   * every frame: the place half of `placeAvatars` (positions, weapons, tags, the outline list,
   * the top-view markers: every player placed at the film frame) and the poses of the players in view, `syncScriptPov`,
   * `applyFilmLook`/`applyKnobs`, camera placement, hero lights, scope, arms, `retagTags`,
   * free/orbit camera, haze, pad glow, light cones, the occlusion census, and the whole draw.
   * A tick is FORCED by anything that must show new film content at once: a seek or a jump (the
   * frame moved more than `FILM_TICK_JUMP` from the last ticked frame, either direction), a POV,
   * a camera mode or a view change, a match or scene (re)load (`attach`), and `primeFirstFrame`.
   * `window.__it3dFilmTick === false` makes every frame a tick (the old behavior);
   * `window.__it3dFilmTicks` counts them in place. The export and `primeFirstFrame` never tick:
   * they always do everything.
   */
  private readonly filmTick = filmTickState()
  /** The tick's ledger (`window.__it3dFilmTicks`), updated in place per rendered frame. */
  private readonly filmTickCount = { ticks: 0, skipped: 0 }
  /**
   * The pose half rate's two-frame memory, keyed by xuid: a pair of booleans, the occlusion code's
   * decision for the previous rendered frame (true: unseen, false: seen) and the frame before.
   * The occlusion code runs AFTER `placeAvatars` in `render`, so when `placeAvatars` runs for
   * render frame N, the latest decision available is for frame N-1. A player is skippable only
   * when he was unseen on both frames (state unchanged, the "two in a row" rule). No entry: the
   * occlusion code has not decided yet (the first rendered frame), not skippable.
   */
  private readonly unseenMemory = new Map<string, [boolean, boolean]>()
  /**
   * `window.__it3dPoseSkips`: the half rate's ledger (totals since load), updated in place per
   * `placeAvatars` call (the lead reads it from the console; the export's calls add to it too).
   */
  private readonly poseSkips = { posed: 0, skipped: 0 }
  private readonly minimapCost = { calls: 0, triangles: 0 }
  /** The back-face meshes of the map and layer (the `backFaces` knob), found when a root is attached. */
  private backFaces: THREE.Object3D[] = []
  private backFacesShown = true
  /** The materials of `backFaces`, each once: a few for the whole map (`meterDraw`). */
  private backFaceMaterials: THREE.Material[] = []
  /** The map's depth prepass meshes (the `depthPrepass` knob, `depthPrepass3d`), found with the back faces. */
  private depthPrepass: THREE.Object3D[] = []
  private depthPrepassShown = true
  /** The console's `mapCull` knob (`mapCull3d`), applied to the perspective view's scene pass only. */
  private mapCullKnob = true
  /** The console's `meterCull` knob: the exposure meter's draw reads the culled list too (`mapCull3d` `withMeterPass`, docs/FRAME-RATE.md section 0, Round 4). */
  private meterCullKnob = true
  /** The depth pyramid test (`mapCullPyramid3d`), the flags' only source; its hook and programs are made with the scene. */
  private readonly mapCullPyramid: MapCullPyramid
  /**
   * The canvas's CSS size, read once per box change (a ResizeObserver) instead of every frame:
   * `clientHeight` in applyKnobs and `viewSize` in the action context forced a layout each frame
   * after the page's DOM writes. -1 until the observer's first answer (the readers then read it
   * directly).
   */
  private cssW = -1
  private cssH = -1
  private readonly cssBox: ResizeObserver | null
  constructor(host: HTMLElement) {
    // One WebGLRenderer for the whole session (`sessionRenderer3d`): its compiled shader programs
    // and uploaded GPU buffers and textures survive this scene's own teardown, for the next match.
    this.renderer = attachRenderer(host)
    this.floatLinear = this.renderer.extensions.has('OES_texture_float_linear')
    // The grouped opaque order (the `programSort` knob's on state); the renderer already draws with
    // it (`sessionRenderer3d`), this is the comparator the knob's off/on switch installs.
    this.programSortOrder = programGroupSort(rendererProgramKey(this.renderer.properties, () => this.renderer.info.programs))
    const canvas = this.renderer.domElement
    this.cssBox = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { this.cssW = canvas.clientWidth; this.cssH = canvas.clientHeight })
    this.cssBox?.observe(canvas)
    // During an export, the canvas renders at the file's format without changing box (full image on screen).
    this.renderer.domElement.style.objectFit = 'contain'
    // The map's cutaway plane is a material's own (`mapCut3d`): nothing else carries one.
    this.renderer.localClippingEnabled = true
    Object.assign(this.labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
    host.appendChild(this.labels.domElement)
    this.labelPainter = onDrawThread() ? new LabelPainter(this.renderer) : null
    if (this.labelPainter) (window as { __it3dLabels?: LabelPainter['stats'] }).__it3dLabels = this.labelPainter.stats
    this.scene.background = new THREE.Color(SKY_TINT)
    this.scene.fog = new THREE.Fog(SKY_TINT, FOG_NEAR, FOG_FAR)
    // The scene never moves: without its own update each frame, `freezeStatic` roots are skipped by the matrix walk.
    this.scene.matrixAutoUpdate = false
    this.lighting = new Lighting(this.renderer, this.scene)
    this.camera = new THREE.PerspectiveCamera(verticalFovOf(GAME_FOV_DEFAULT), 1, 0.02, CAMERA_FAR_MIN)
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement)
    this.orbit.enabled = false
    // The user's hand on the orbit (a drag, a wheel step): player hiding treats the orbit as free
    // while it is held and for a settle after (`updateOcclusionQueries`).
    this.orbit.addEventListener('start', () => { this.orbitHeld = true; this.orbitHandFrames = 0 })
    this.orbit.addEventListener('end', () => { this.orbitHeld = false; this.orbitHandFrames = 0 })
    // The view camera and its orbit controls, so live tooling (tools/live-scene.mjs) can aim the
    // free camera with one call (the controls re-aim the camera at their target each frame), and
    // reach the lighting and the scene, so a look value is tried in the running app instead of a
    // packaged build (theater tools, 2026-11-29). In every build: the private build is the one
    // the look work runs on.
    ;(window as unknown as { __it3dPadGlowDebug?: unknown }).__it3dPadGlowDebug = () => this.padGlowDebug()
    ;(window as unknown as { __it3dHeldGadgetDebug?: unknown }).__it3dHeldGadgetDebug = () => this.arms?.heldGadgetDebug() ?? null
    ;(window as unknown as { __it3dView?: unknown }).__it3dView = { scene: this.scene, renderer: this.renderer, camera: this.camera, orbit: this.orbit, lighting: this.lighting, autoExposure: () => this.autoExposure, post: () => this.post, matchStart: () => this.matchStartSeconds, motion: () => this.motion }
    // The `meterCull` keep gate's read (docs/FRAME-RATE.md section 0, Round 4): meters the current
    // view twice, full list and culled list, and reports the difference (see `meterCompare`).
    ;(window as unknown as { __it3dMeterCompare?: unknown }).__it3dMeterCompare = () => this.meterCompare()
    this.post = buildPostFx(this.renderer, this.scene, this.camera)
    // The depth pyramid test: its hook in the scene and its three programs drawn once now, before any warm-up.
    this.mapCullPyramid = new MapCullPyramid(this.renderer, this.scene)
    // The first-person rig stays out of the ambient occlusion (`graftRigExclusion`).
    this.post.gtao.rigReach = () => this.arms?.viewReach(this.camera) ?? 0
    // The TAA's moving objects (their own velocity, `taaMovers3d`): the players, the shown
    // first-person rig, and the action layers' vehicle and projectile models.
    this.post.taa.movers.roots = (out) => {
      for (const a of this.avatars.values()) out.push(a.group)
      if (this.arms) out.push(this.arms.root)
      this.action?.movers(out)
    }
    // Objects made after the warm-up (an effect's pool on its first play) compile as the warm-up
    // does: into the composer's buffer (its color space and tone mapping are the program's), with
    // the scene's lights, off the main thread. The object and EVERYTHING under it are shown for the
    // compile's traversal only: three's `compile` skips hidden objects, and a part hidden now (a
    // corpse copy's hidden piece) linked inside the draw that later showed it (`mat_0b162dfe`, 9.4 s
    // at Breaker's ready, 2026-11-30).
    // A player's copy made after the warm-up is linked under the level probe it will carry too.
    setPlayerReflectionVariant(this.reflectionVariant = () => this.lighting.playerReflectionVariant(), () => this.lighting.playerAtlasVariant())
    setLateCompiler(this.lateCompiler = (object, alone) => {
      const target = this.renderer.getRenderTarget()
      const hidden: THREE.Object3D[] = []
      try {
        this.renderer.setRenderTarget(this.post.composer.readBuffer)
        object.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true } })
        return withPlayerCompileProbes([object], () => {
          const withScene = compileReady(this.renderer, object, this.camera, this.scene)
          // Drawn on its own too (no lights: another program key), into a buffer of the same format.
          return alone ? Promise.all([withScene, compileReady(this.renderer, object, this.camera, null)]).then(() => undefined) : withScene
        })
      } finally {
        for (const o of hidden) o.visible = false
        this.renderer.setRenderTarget(target)
      }
    })
    // The same set-up done synchronously: true when no program was made (all from three's cache).
    setCachedCompiler(this.cachedCompiler = (object) => {
      const programs = this.renderer.info.programs
      if (!programs) return false
      const before = programs.length
      const target = this.renderer.getRenderTarget()
      const hidden: THREE.Object3D[] = []
      try {
        this.renderer.setRenderTarget(this.post.composer.readBuffer)
        object.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true } })
        withPlayerCompileProbes([object], () => this.renderer.compile(object, this.camera, this.scene))
      } finally {
        for (const o of hidden) o.visible = false
        this.renderer.setRenderTarget(target)
      }
      return programs.length === before
    })
    // Objects made after the warm-up (a remade shield shell, anything through linkThenShow): drawn
    // once while hidden into the scene pass's next buffer and the exposure meter's target (lateDraw3d).
    const drawOnce = makeLateDrawer({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      buffer: () => this.post.composer.readBuffer,
      meter: () => this.autoExposure?.warmDraw(this.renderer, this.scene, this.camera, (on) => this.lighting.setLightingOnly(on), this.ciel),
    })
    setLateDrawer(this.lateDrawer = (objects) => withPlayerCompileProbes(objects, () => drawOnce(objects)))
    this.gpu = new GpuTimer(this.renderer)
    this.lighting.split.gpu = this.post.gpu // the shadow updates timed apart from the render they run in
    installPerfToggles()
    installSceneCensus(this.scene)
    installMapCensus(this.renderer, this.scene, this.camera)
    installDrawCensus(this.renderer, this.post.gpu)
    installReplayScreenHook() // `window.__it3dReplayScreen.run`, the step 6 screen (loaded on first run)
    // The knobs as read at the frame's start (bodyCull: the perf switch).
    installBodyCull(this.scene, () => this.knobs.bodyCull)
    // The particle near fade's fadeDepthMultiplier from each render's own camera (nearFadeDepth3d).
    installParticleFadeDepth(this.scene)
    const self = this
    this.cameraPlacement = new ReplayCamera3d({
      get tracks() { return self.tracks }, get povXuid() { return self.povXuid }, get mode() { return self.mode },
      get action() { return self.action }, get originAboveFloor() { return self.originAboveFloor }, get framesPerSecond() { return self.fps },
      get subjects() { return self.scriptSubjects }, get gameFov() { return self.gameFovDeg },
      camera: this.camera, pickables: () => self.groundSurfaces(), raycaster: this.raycaster,
      setLens: (lens) => self.post.setLens(lens), // a playing script's depth of field, screen and export alike
    })
    // The console's knobs (perfToggles3d) are read per frame; the pose half rate's ledger and the
    // film tick's ledger are one object on `window` each, updated in place (the export's calls
    // add to the pose ledger too; the tick ledger counts the screen's `render` frames only).
    if (typeof window !== 'undefined') {
      window.__it3dPoseSkips = this.poseSkips
      window.__it3dFilmTicks = this.filmTickCount
      // The screens family's live switch (screenFamily3d): a recompile each way, the A/B for the
      // blend and the scanline (the scanline term on a running app, before a packaged build).
      window.__it3dScreenFamily = { on: () => screenFamilyState.on, set: (on) => setScreenFamily(on) }
      // The slow-frame log's window: one object, whose counters read the ring in place (the
      // screen's frames only; the export's `render` returns early and never reaches it).
      this.slowWindow = {
        frames: 0,
        slow: 0,
        threshold: { ms: 20, gap: 25 },
        last: () => this.slowFrames.last(),
        clear: () => this.slowFrames.clear(),
        summary: () => this.slowFrames.summary(),
      }
      // The window's counters read the ring through getters (the console reads them at call time).
      this.slowWindow = Object.defineProperties(this.slowWindow, {
        frames: { get: () => this.slowFrames.frames },
        slow: { get: () => this.slowFrames.slow },
      })
      window.__it3dSlowFrames = this.slowWindow
      // The raw frame record (`frameRecord3d`, `window.__it3dFrames`), off until started.
      installFrameRecord()
      frameRecorder.setMetaSource(() => this.frameRecordMeta())
    }
    this.exportScene = new ReplayExportScene3d({
      renderer: this.renderer, camera: this.camera, orbit: this.orbit, labels: this.labels,
      post: this.post, lighting: this.lighting, avatars: this.avatars,
      get action() { return self.action }, get hasTracks() { return !!self.tracks },
      get mode() { return self.mode }, set mode(value) { self.mode = value },
      get view() { return self.view }, set view(value) { self.view = value },
      get povXuid() { return self.povXuid }, set lastFrame(value) { self.lastFrame = value },
      get lastFrame() { return self.lastFrame },
      applyPov: (xuid) => this.applyPov(xuid), applyMode: (mode) => this.applyMode(mode),
      // The export poses every frame: `poseHalfRate` is false there (a video frame must show every
      // player's current pose, and the occlusion code does not run to decide his unseen state).
      placeAvatars: (frame) => { SurfaceCaster.beginFrame(); this.syncScriptPov(); this.placeAvatars(frame, false) },
      placeCamera: (frame, dt) => { this.syncScriptPov(); this.cameraPlacement.placeCamera(frame, dt); this.placeHeroLights() },
      placeFirstPerson: (frame) => { this.placeScope(frame); this.arms?.place(this.camera, this.scopeView.weaponFov); stepCharmSwings((frame * this.msPerFrame) / 1000, this.msPerFrame / 1000) },
      retagTags: () => this.retagTags(),
      setSkyClock: (seconds) => { if (this.ciel) setCloudClock(this.ciel, seconds) },
      setGlowClock: (seconds) => this.animateGlow(seconds),
      setMotionClock: (seconds) => { if (this.motion) this.motion.apply(seconds, this.matchStartSeconds) },
      hideTopDown: () => this.top?.idle(),
      // The players posed by `placeAvatars` for this frame, the followed one as the screen's draw names him.
      drawMinimap: () => this.top?.drawMinimapExport({ players: this.topPlayers, followed: this.mode === 'fp' || this.mode === 'tp' ? this.povXuid : null }),
      applyFilmLook: () => this.applyFilmLook(false),
      readCamera: () => this.readCamera(),
      saveCameraMotion: () => this.cameraPlacement.saveMotion(),
      cutMap: (draw) => this.cutMap(draw),
      // The highlight ceiling eases on the file frame's own time: the script's while one plays
      // (its clock may freeze the film, never script time), else the match's. Never the wall clock.
      exposureClock: (frame) => this.post.setExposureClock(this.cameraPlacement.activeScript() ? this.cameraPlacement.scriptTime() : frame * this.msPerFrame),
      resetExposure: () => this.post.resetExposure(),
      readCeilingStops: () => this.post.readCeilingStops(),
      readClipCells: () => this.post.readClipCells(),
      // The screen's own auto exposure meters the export's frames (its wall-clock cadence would
      // meter more or fewer file frames with the machine's load); each is a no-op while it is off.
      autoExposureReset: () => { const auto = this.lighting.autoExposureActive ? this.autoExposure : null; auto?.forget() },
      autoExposureMeter: () => {
        const auto = this.lighting.autoExposureActive ? this.autoExposure : null
        if (!auto) return
        // The players hidden from the main camera leave the meter's draw too, as on the screen.
        this.meterDraw(() => auto.meterFrame(this.renderer, this.scene, this.camera, (on) => this.lighting.setLightingOnly(on), this.ciel))
      },
      autoExposureLand: () => { const auto = this.lighting.autoExposureActive ? this.autoExposure : null; auto?.landRead() },
      autoExposureStep: (frame, dtFrames) => {
        const auto = this.lighting.autoExposureActive ? this.autoExposure : null
        viewPvExposure.value = Number.NaN
        if (!auto) return
        this.lighting.setAutoExposure(auto.stepFrame(frame * this.msPerFrame, dtFrames))
        viewPvExposure.value = auto.pvExposure
      },
    })
  }
  private playPointsOf(tracks: Tracks3d): THREE.Vector3[] {
    return tracks.players
      .flatMap((p) => tracks.allPoints(p.xuid))
      .map((p) => new THREE.Vector3(...toThree(p.x, p.y, p.z)))
  }

  private probeEyes(points: readonly THREE.Vector3[]): THREE.Vector3[] {
    return points.map((p) => p.clone().setY(p.y + EYE_HEIGHT))
  }

  /** Shared by the page and draw thread. Never hold a temporary material change across the await. */
  async compileAndAttachMap(model: MapModel, tracks: Tracks3d, colorOf: (xuid: string) => THREE.Color, reflections: boolean, signal: AbortSignal): Promise<void> {
    let points: THREE.Vector3[] | undefined
    try {
      if (reflections && currentPerfToggles(this.knobs).oneMapCompile) {
        points = this.playPointsOf(tracks)
        const eyes = this.probeEyes(points)
        timedSync('map:prepare-probes', () => this.lighting.prepareMapProbes(eyes, model))
      }
      await timed('map:capture-compile', () => this.compileForCapture(model.root))
      if (signal.aborted || this.disposed) return
      timedSync('map:attach', () => this.attach(model, tracks, colorOf, points))
    } finally {
      this.lighting.cancelPreparedMap()
    }
  }

  /** attach poses the map and the players, lights the play area, and captures the environment. */
  attach(model: MapModel, tracks: Tracks3d, colorOf: (xuid: string) => THREE.Color, preparedPoints?: THREE.Vector3[]): void {
    this.model = model
    this.tracks = tracks
    this.colorOf = colorOf
    filmTickForce(this.filmTick) // a (re)load: the first frame of the new match must pose everything
    this.povFloorDrops.clear()
    model.glowAnimation.setEnabled(this.lookGlow)
    // it3d:map:attach:* splits the attach phase into named parts so the 4.7 s can be read piece by
    // piece in the Timings track (scene graph add, the probe captures that render the map, the sky,
    // the batched draw setup, the avatars, and the floor raycast that places the camera).
    const seg = (name: string, run: () => void): void => {
      const t0 = now()
      run()
      measureDuration(`map:attach:${name}`, now() - t0)
    }
    // The baked Sun (`model.bakedSun`) is not taken: aiming the shadow sun with it lost the haze
    // and darkened Recharge with no sun patches (seen by Jordan, 2026-11-24). Its role in the game
    // is INFERRED and undecoded; the shadow sun keeps the level's own sun until it is.
    const selectedSun = selectSun(null, model.sun ?? SUN_FALLBACK, model.sunColor)
    seg('scene', () => {
      this.scene.add(model.root)
      this.lighting.setStaticCasters(this.mapRoots())
      this.drawLampShadows()
      this.lighting.setGameSunIntensity(model.sunIntensity)
      this.lighting.setSunColor(selectedSun.color, selectedSun.baked)
      this.applyLevelSkyLight(false)
      this.lighting.setLevelExposure(model.exposureStops)
      this.autoExposure?.dispose()
      this.autoExposure = model.adaptation ? new AutoExposure3d(model.adaptation) : null
      this.lighting.setLevelFog(model.fog)
      // The game's depth fog (depthFog3d, docs/research/depth-fog.md), live in window.__it3dDepthFog.
      setDepthFog(depthFogOf(model.root.userData))
      // The game's Bruneton haze (atmosphere3d, docs/research/bruneton-atmosphere.md), its tables
      // precomputed here at load; live in window.__it3dAtmosphere.
      const sunDir = this.lighting.sun.position.clone().sub(this.lighting.sun.target.position)
      setAtmosphere(atmosphereOf(model.root.userData), this.renderer, sunDir.lengthSq() > 0 ? sunDir : new THREE.Vector3(0, 1, 0))
      this.applyVolumetric()
      this.applyLevelGrade()
    })
    this.lighting.setMapSurfaces(model.surfaces)
    const playPoints = preparedPoints ?? this.playPointsOf(tracks)
    if (playPoints.length > 0) {
      const playBox = new THREE.Box3().setFromPoints(playPoints).expandByScalar(PLAY_MARGIN)
      playBox.max.y += PLAY_HEADROOM
      this.playCenter = playBox.getCenter(new THREE.Vector3())
      this.playReach = farthestCorner(playBox, this.playCenter)
      this.lighting.fit(playBox)
      const sun = selectedSun.angles
      this.lighting.setSun(sun.azimuth, sun.elevation)
      this.lighting.takeGameLight(model.baked) // game light active during the probe captures
      // The occlusion scales the indirect light alone, through the baked light's atlas (`indirectAo3d`).
      this.post.setIndirectAo(model.baked?.ao ?? null)
      seg('probes', () => {
        // A model reused from the session cache keeps its previous match's probe copies until
        // this reset: without it `adoptCopies` would pile new ones on top on every reattach.
        model.glowAnimation.resetCopies()
        this.lighting.captureProbes(this.probeEyes(playPoints), model.surfaces, model.reflections, model.reflectionPlaces, model.reflectionVolumes, model.deferredReflections, model.forgeReflectionVolumes, model.forgeProbeBake ? model.globalCube : null, model.globalCubeReferenced)
        if (this.reflectionVariant) {
          const enabled = currentPerfToggles(this.knobs).onePlayerCompile && !model.forgeProbeBake && !model.forgeReflectionVolumes.length
          setPlayerCompileProbes(this.reflectionVariant, enabled ? this.lighting.playerCompileProbes() : null)
        }
        model.glowAnimation.adoptCopies(model.surfaces) // the probes copied shared materials
      })
      this.playTop = playBox.max.y
      this.top = new TopDownView3d({ scene: this.scene, renderer: this.renderer, sun: this.lighting.sun, heights: playPoints.map((p) => p.y), walked: new THREE.Box3().setFromPoints(playPoints) })
    }
    if (model.ciel?.dome) {
      // The scenario's painted dome is the sky (Live Fire: sky-radiance.md), in place of the
      // procedural one: pvSkyTint = the dwsg Sky Tint x Sky Intensity, pvSunIntensity = the sun's
      // color x its game intensity (INFERRED as the game's fills; only the cloud cards and the base
      // read them).
      const skyTint = readSkyLight(model.root.userData)?.tint ?? new THREE.Vector3()
      const sunIntensity = new THREE.Vector3(...(model.sunColor ?? [1, 1, 1])).multiplyScalar(model.sunIntensity ?? 0)
      this.ciel = createSkyDome(model.ciel.dome, skyTint, sunIntensity)
      this.scene.add(this.ciel)
    } else if (model.ciel && !model.ciel.cube) {
      // The painted sky cube is the sky itself (the scene's background): no procedural dome over
      // it. Maps without a cube keep the dome.
      // The sky's daylight factor keeps its old shape: the normalized value the map used to drive
      // it (declared intensity / 2, capped at 1; a map that publishes none stayed full daylight).
      // The sun now runs at its own declared game intensity, and the sky's look must not jump with
      // it: this factor stays as fitted (INFERRED: the game exposes the sky separately from the
      // dwsg sun intensity it reads here).
      const declared = model.sunIntensity
      const daylight = declared === null ? 1 : Math.min(declared / SUN_REFERENCE_DAYLIGHT, 1)
      this.ciel = creerCiel(model.sun ?? SUN_FALLBACK, model.ciel.texture, model.ciel.color, daylight)
      this.scene.add(this.ciel)
    }
    if (model.lightCones) this.scene.add(model.lightCones.root)
    this.top?.sync(this.ciel, this.mapRoots())
    seg('batch', () => {
      // After the probes are assigned: surfaces sharing a material are drawn together.
      model.batchDraws({ probeOf: (m) => this.lighting.probeOf(m), reflectionOf: levelReflectionValue, slotOf: (m) => this.lighting.probeSlotOf(m) })
      freezeStatic(model.root)
      this.mapPieces = cullPieces(model.root, 'map-pieces') // after the batches and merges: what is still drawn on its own
      // The map's moving nodes: their world matrices are refreshed by `apply` each frame, since
      // the frozen map root the matrix walk skips them.
      this.motion = new MapMotion(model.root)
      this.findBackFaces()
      // Last: the probe copies and batches above are the materials drawn.
      this.mapCut.install(this.mapRoots())
      // The far plane holds everything the map draws (Live Fire's mountain reaches 5,328 u), its
      // matrices current since `freezeStatic`.
      this.mapFar = this.playCenter ? farPlaneFor(drawnBox([model.root]), this.playCenter, this.playReach) : CAMERA_FAR_MIN
      this.setFar(this.mapFar)
      markStillUnder(model.root, glowMoves) // every material the map draws is made by now
    })
    seg('avatars', () => {
      for (const p of tracks.players) {
        const a = makeAvatar(this.scene, p.name, colorOf(p.xuid))
        a.group.visible = false; this.avatars.set(p.xuid, a)
      }
    })
    this.players = tracks.players.map((p) => ({ xuid: p.xuid, name: p.name }))
    // A stored film's players arrive here (`addAvatars` is the live updates' path): without this
    // the arms never had the players, and rc.4 still painted only the followed one (2026-12-08).
    this.feedArms()
    const allPoints = tracks.players.flatMap((p) => tracks.allPoints(p.xuid))
    seg('origin', () => {
      // The map's structure alone: the layer is posed later (`attachLayer`), which re-measures the
      // drop against the map and the layer so a Forge map's players land on the layer's floor.
      this.feetDrop = measureOriginAboveFloor(allPoints, this.floorCast())
    })
    this.scene.add(this.actionRoot); this.prepareAvatars()
  }

  /** enableAction poses the action layers (shots, flights, deaths, objects, vehicles); `inputs` is re-read each frame. */
  enableAction(doc: ReplayDocumentReady, inputs: () => Action3dInputs, meshPath?: string, mapEffects?: boolean, killEffects?: boolean): void {
    const tracks = this.tracks
    if (!tracks || !this.model || this.action) return
    // The "Map effects" switch as the match opens (`setLook` arrives after this call): it decides
    // whether the level effects layer is built at all (`ActionContext.levelEffectsEnabled`).
    if (mapEffects !== undefined) this.lookLevelEffects = mapEffects
    // The "Kill effects" switch as the match opens, for the same reason (the layer's pools are made at load).
    if (killEffects !== undefined) this.lookKillEffects = killEffects
    this.actionArgs = { inputs, meshPath }
    this.doc = doc
    this.fps = framesPerSecond(doc)
    this.msPerFrame = frameToMs(1, doc)
    // Kept when a later document rebuilds the layers (`extendDocument`): its surfaces are the map's
    // and the layer's (`setPickables`), the same for every document of the match, its heights cached.
    this.ground ??= new Ground(this.groundSurfaces(), this.playTop)
    this.action = buildActionScene({
      levelEffectsUrl: meshPath,
      levelEffectsEnabled: this.lookLevelEffects,
      killEffectsEnabled: () => this.lookKillEffects,
      // `sight`: the lens flares' sight rays (levelLensFlares3d particleCastOccluded) list and build no cube.
      particleCast: (from: THREE.Vector3, dir: THREE.Vector3, length: number, sight?: boolean, triangle: THREE.Triangle | null = null) =>
        this.particleCast(from, dir, length, sight, triangle),
      // The lens flares' sight test asks only whether the ray hits (`SurfaceCaster.blocked`).
      sightBlocked: (from: THREE.Vector3, dir: THREE.Vector3, length: number) => length > 0 && this.surfaceCaster().blocked(from, dir, length),
      warmCast: (center, radius, until) => this.surfaceCaster().warm(center, radius, until),
      mapMotion: () => {
        const motion = this.motion
        return motion ? { triggers: () => motion.triggers(), clipAt: (info, s) => clipTime(info, s, this.matchStartSeconds) } : null
      },
      doc,
      tracks,
      ground: this.ground,
      ink: new InkCache(new THREE.Color(0.8, 0.8, 0.8)),
      root: this.actionRoot,
      originAboveFloor: this.feetDrop,
      inputs,
      playerFeet: (xuid, frame) => this.playerFeet(xuid, frame),
      slotState: (slot, frame) => tracks.sampleSlot(slot, frame),
      weaponModel: (id) => this.weaponModels?.model(id) ?? null,
      weaponModelKeyOf: (id) => this.weaponModels?.modelKey(id) ?? null,
      weaponModelLoaded: (id) => this.weaponModels?.modelLoaded(id) ?? Promise.resolve(null),
      weaponPadOffset: (id) => this.weaponModels?.padOffset(id) ?? null,
      weaponGroundScale: (id) => this.weaponModels?.groundScale(id) ?? null,
      flagModel: (id, team, ink) => this.weaponModels?.flagModel(id, team, ink) ?? null,
      flagModelLoaded: (id, team) => this.weaponModels?.flagModelLoaded(id, team) ?? Promise.resolve(null),
      grenadeModel: (rank) => this.weaponModels?.grenade(rank) ?? null,
      projectileModel: (key) => this.weaponModels?.projectile(key) ?? null,
      projectileModelLoaded: (key) => this.weaponModels?.projectileLoaded(key) ?? Promise.resolve(null),
      spartanModel: () => this.weaponModels?.spartan() ?? null,
      dressOf: (xuid) => this.armory?.dress(xuid) ?? null,
      armory: () => this.armory,
      drawnWeapon: (xuid) => drawnWeapon(this.avatars.get(xuid)),
      drawnGadget: (xuid, firstPerson) => (firstPerson ? this.arms?.gadgetDrawn() : this.gadgets.get(xuid)?.drawn()) ?? null,
      firstPersonSlot: (f) => (this.mode === 'fp' && this.povXuid ? tracks.sample(this.povXuid, f)?.slot ?? null : null),
      povXuid: () => (this.mode === 'fp' || this.mode === 'tp' ? this.povXuid : null),
      rigMuzzle: (held, out) => this.arms?.muzzleView(held, out) ?? false,
      rigMuzzleWorld: (pos, axe) => this.arms?.muzzleWorld(pos, axe) ?? false, firstPersonLeftHand: (out) => this.arms?.leftHandWorld(out) ?? null,
      scopeMounted: () => this.scopeView.mounted,
      attachBone: (slot, node, out) => {
        const d = this.drawnSlots.get(slot)
        return d ? attachBoneOf(this.avatars.get(d.xuid), node, d.firstPerson, this.arms ? (name, m) => this.arms?.boneWorld(name, m) ?? false : null, out) : 'none'
      },
      attachBoneNamed: (slot, bone, out) => {
        const d = this.drawnSlots.get(slot)
        return d ? attachBoneNamedOf(this.avatars.get(d.xuid), bone, d.firstPerson, this.arms ? (name, m) => this.arms?.boneWorld(name, m) ?? false : null, out) : 'none'
      },
      armorOf: (slot) => {
        const d = this.drawnSlots.get(slot)
        return d ? this.armorChoice(d.xuid) : null
      },
      weaponLibrary: () => this.weaponModels?.base ?? null,
      firstPersonEffectAnchor: (key, marker, out, instance) => this.arms?.effectAnchor(key, marker, out, instance) ?? false,
      firstPersonAnchorMiss: () => (this.arms ? this.arms.anchorMiss : 'no first-person arms'),
      firstPersonBone: (name, out) => this.arms?.boneWorld(name, out) ?? false,
      firstPersonWeapon: () => this.arms?.shownWeapon() ?? null,
      weaponClipSeconds: (key, action) => this.arms?.clipDuration(key, action) ?? null,
      scriptDeathHoldMs: () => this.cameraPlacement.activeScript()?.deathHoldMs ?? null,
      scriptShockLook: () => scriptShockLook(this.cameraPlacement.activeScript()),
      cameraPosition: (out) => this.camera.getWorldPosition(out),
      cameraForward: (out) => this.camera.getWorldDirection(out),
      // The level effects cull to this camera's frustum. None for the top view (its own camera)
      // and for free and orbit, whose camera moves after the action layers update.
      levelEffectsCamera: () => (this.view === 'top' || this.mode === 'free' || this.mode === 'orbit' ? null : this.camera),
      projectToScreen: (pt) => {
        const v = new THREE.Vector3(pt[0], pt[1], pt[2]).project(this.camera)
        if (v.z < -1 || v.z > 1) return null
        return [(v.x + 1) / 2, (1 - v.y) / 2]
      },
      // The file's aspect while a video export holds the view (`ReplayExportScene3d.held`), else none.
      exportAspect: () => (this.exportScene?.held ? this.camera.aspect : null),
      // The box from the observer's cache (`cssW`/`cssH`): the navpoints' `viewAspect` read it every
      // frame, a forced layout after the DOM writes.
      viewSize: () => [this.cssW >= 0 ? this.cssW : this.renderer.domElement.clientWidth || this.renderer.domElement.width, this.cssH >= 0 ? this.cssH : this.renderer.domElement.clientHeight || this.renderer.domElement.height],
      screenToWorld: (sx, sy, distance, out) => {
        // Convert normalised screen to NDC.
        const ndcX = sx * 2 - 1
        const ndcY = 1 - sy * 2
        // Unproject at z=0 (near) and z=1 (far) in clip space, then interpolate along the ray.
        const near = new THREE.Vector3(ndcX, ndcY, 0).unproject(this.camera)
        const far = new THREE.Vector3(ndcX, ndcY, 1).unproject(this.camera)
        const dir = far.sub(near).normalize()
        this.camera.getWorldPosition(out)
        out.addScaledVector(dir, distance)
      },
      flashes: this.lighting.flashes, moreFlashes: (frame) => this.addPadLights(frame), baked:this.model?.baked ?? null, probeAt: (p) => this.lighting.probeAt(p), reflectionAt: (p) => this.lighting.reflectionAt(p),
      sunLight: () => this.lighting.sun,
      restingGrenades: () => this.forgeProps?.restingGrenades(this.restingGrenadeList) ?? [],
    })
    // The look may have been set before this match's layers existed: hand them its flags now.
    this.applyLevelEffects()
    this.preloadRigs()
  }

  /**
   * extendDocument takes a later document of the open match (the same match, a changed document)
   * without reloading the scene. The map, its materials, the lighting, the renderer, the camera,
   * the point of view and the mode stay as they are. The tracks and the action layers are rebuilt
   * against the new document (their closures hold the old ones); a player new in the document gets
   * his avatar (hidden, dressed when the weapon models and the armory are there), the level effects
   * included (they refetch the map's effect files). No-op once disposed, before `enableAction`, or
   * for the document already shown. The new layers' effect pools and lit models are prepared in the
   * background, after ready, so an effect or model first seen in the new document links in a draw
   * (LATE POOLS / LATE LINKS are accepted here; no warm-up runs).
   */
  extendDocument(doc: ReplayDocumentReady): void {
    const args = this.actionArgs
    if (this.disposed || !this.action || !args || doc === this.doc) return
    const tracks = buildTracks3d(doc)
    this.tracks = tracks
    this.addAvatars(tracks)
    const corpsesPrepped = this.corpsesPrepped
    this.action.dispose()
    this.action = null
    this.corpsesPrepped = false
    // No map-effects flag: the look's current one (`lookLevelEffects`) stands.
    this.enableAction(doc, args.inputs, args.meshPath)
    const action = this.action as ActionScene3d | null
    if (!action) return
    // The weapon pads' glows keep their pads (the map's), read from the new pickups layer so their
    // state follows the new document; a different pad count keeps the old spots.
    if (this.weaponPadGlow) {
      const spots = action.padSpots().filter(padGlowsOn)
      if (spots.length === this.weaponPadGlowSpots.length) this.weaponPadGlowSpots = spots
    }
    void action.prepareEffects()
    void action.prepareModels()
    void action.prepareBodyFx()
    if (corpsesPrepped) this.prepCorpses()
    filmTickForce(this.filmTick) // the next frame poses everything against the new layers
  }

  /** addAvatars: an avatar (hidden, dressed when the weapon models and the armory are there) for each player new in `tracks`. */
  private addAvatars(tracks: Tracks3d): void {
    const colorOf = this.colorOf
    for (const p of tracks.players) {
      if (this.avatars.has(p.xuid) || !colorOf) continue
      const a = makeAvatar(this.scene, p.name, colorOf(p.xuid))
      a.group.visible = false
      this.avatars.set(p.xuid, a)
      if (this.weaponModels && this.armory) this.buildAvatar(p.xuid, a)
    }
    this.players = tracks.players.map((p) => ({ xuid: p.xuid, name: p.name }))
    this.feedArms()
  }

  /** applyLevelEffects hands the level effects' look flags (`setLook`) to the action layers, if built. */
  private applyLevelEffects(): void {
    this.action?.setLevelEffectsEnabled(this.lookLevelEffects)
  }

  /** preloadRigs: record the weapons the match carries for the first-person preload (no download yet). */
  private preloadRigs() { if (this.doc) this.arms?.preload(clesRigsRejeu(this.doc)) }

  /** startRigPreload: arm the recorded first-person preload; called once the load gate is idle so it starts after the first frame. */
  startRigPreload(): void { this.arms?.armPreload() }

  /**
   * armsIndexed settles once the first-person index is read (or failed): from then on
   * `primeFirstFrame` can request the held rig (`FirstPersonArms3d.show` finds no rig before it).
   * At once without arms. Never rejects.
   */
  armsIndexed(): Promise<void> { return this.armsIndexing ?? Promise.resolve() }

  /** The lamp shadow renders in flight (`trackLampShadows`), each settled-to-void. */
  private readonly lampShadowRuns = new Set<Promise<void>>()

  /**
   * trackLampShadows marks a lamp shadow render (the baked lamps' depth over the map roots, read
   * back tile by tile into the lamp atlas, with render target swaps) as running until `work`
   * settles; the early compile (`precompile`) waits for it. A render that runs synchronously
   * inside one task cannot overlap that compile and needs no tracking; one that spans tasks
   * (awaits between tiles) must be wrapped here.
   */
  trackLampShadows<T>(work: Promise<T>): Promise<T> {
    const run: Promise<void> = work.then(() => undefined, () => undefined).finally(() => { this.lampShadowRuns.delete(run) })
    this.lampShadowRuns.add(run)
    return work
  }

  /**
   * lampShadowsDone settles once no lamp shadow render runs, including one started while it
   * waited; at once when none does. Never rejects.
   */
  async lampShadowsDone(): Promise<void> {
    while (this.lampShadowRuns.size > 0) await Promise.all(this.lampShadowRuns)
  }

  /**
   * precompile starts compiling the scene as it stands (the map, its layer, whatever is posed so
   * far) exactly as the warm-up's first compile does (`warmUp3d`: the composer's read buffer as
   * the target, `compileReady`, which applies the single-pass flag and primes each clip state),
   * off the main thread (KHR_parallel_shader_compile), without waiting and without drawing. Run
   * while the load gates wait, so the warm-up's compile later finds most programs linked; the
   * warm-up still compiles and draws everything. Camouflage and probe-variant states are left to
   * the warm-up (`withCamouflage`, `withReflection`): only the plain state is compiled here, the
   * one the warm-up compiles first. Nothing once disposed or aborted; the wait itself survives a
   * dispose (`compileReady` counts a disposed material as done). Never while the lamp shadows
   * render (`lampShadowsDone`): they draw depth over the map and swap render targets.
   */
  async precompile(signal?: AbortSignal): Promise<void> {
    await this.lampShadowsDone()
    if (this.disposed || signal?.aborted || this.exportScene.held) return
    timedSync('early-compile', () => this.compilePlain())
  }

  /** compilePlain: the scene's plain-state compile on the composer's buffer (`precompile`), not awaited. */
  private compilePlain(): void {
    const target = this.renderer.getRenderTarget()
    try {
      this.renderer.setRenderTarget(this.post.composer.readBuffer)
      void withPlayerCompileProbes([this.scene], () => compileReady(this.renderer, this.scene, this.camera, null))
    } catch (error) {
      console.warn('3D replay: early compile unavailable', error)
    } finally { this.renderer.setRenderTarget(target) }
  }

  /**
   * warmUpPlayer: starts the first-person prep (piece loads, then the arm paint) for EVERY
   * weapon rig the followed player carries during the film, not only the one in hand, so a
   * weapon switch finds its coat ready instead of dropping the arms to the static gun for the
   * whole compute. Runs once after the first frame is on screen; a followed-player change is
   * picked up by placeAvatars (the armsPlayerReady guard).
   */
  warmUpPlayer(): void {
    const arms = this.arms
    const xuid = this.povXuid
    if (!arms || !xuid) return
    arms.preparePlayer(xuid, this.armory)
  }

  /**
   * preparePlayerRigs: during the load, before the load gate's wait, loads (gated) the rig of
   * EVERY weapon any player carries in the film (`clesRigsRejeu`), and starts the followed
   * player's dressing and paint (gated too), so the warm-up compiles and draws them all (its
   * roots hold `loadedRoots`). Left to `warmUpPlayer` and the deferred preload after the first
   * frame, a rig's first use froze the shown match (4.7 s at +5.8 s on Breaker, a87aa1a4,
   * 2026-11-30); loading only the followed player's rigs left the others to the first follow of
   * another player in first person (8 rig objects made at follow time, 12.9 s, 05dfe4e9 on
   * nit28, 2026-12-01). Another player's paint is his own copies of the same programs.
   */
  preparePlayerRigs(): void {
    const arms = this.arms
    if (!arms || !this.doc) return
    // Before the rigs: their gadget families, so each rig's load hangs them as it arrives.
    this.prepareHandGadgets()
    arms.preloadGated(clesRigsRejeu(this.doc))
    const xuid = this.povXuid
    if (xuid) arms.preparePlayer(xuid, this.armory)
    this.paintCarriedWeapons()
  }

  /**
   * prepareHandGadgets: during the load, with the rigs (`preparePlayerRigs`), the equipment whose
   * gadget the first-person hand shows (a use clip plays for it, `firstPersonUseFamilies`, or it
   * stays on its use marker while carried): its model, the held tables and its paint are requested
   * now and, once there, handed to the rigs (`FirstPersonArms3d.prepareGadgets`), which hang a
   * hidden copy on every loaded rig and on each rig still loading before it joins. Tracked by the
   * load gate, so the warm-up compiles them with `loadedRoots`. A copy made at its first show
   * linked inside the draw (e67b8f52, 2026-12-18: the camo module's mat_28f4f7ce under b_l_grip).
   */
  private prepareHandGadgets(): void {
    const arms = this.arms
    const models = this.weaponModels
    const doc = this.doc
    if (!arms || !models || !doc) return
    const used = firstPersonUseFamilies(doc)
    const candidates = [...new Set([...used, ...carriedFamilies(doc)])]
    if (candidates.length === 0) return
    for (const family of candidates) models.model(family)
    const ready = (async () => {
      const tables = await models.heldTablesRead()
      const families = candidates.filter((f) => {
        const placement = placementOf(tables, f)
        return !!placement?.use && (used.includes(f) || staysOnUseMarker(placement))
      })
      await Promise.all(families.map((f) => models.modelLoaded(f)))
      // The paint the shown copy wears (`gadgetLook`'s coat): a copy made bare is made again at its show.
      const armory = this.armory
      if (armory) {
        await Promise.race([
          Promise.all(families.map((f) => {
            const key = models.modelKey(f)
            const model = models.model(f)
            return key && model ? armory.paintObject(key, model) : null
          })),
          new Promise((resolve) => setTimeout(resolve, EFFECT_POOLS_WAIT_MS)),
        ])
      }
      if (this.arms === arms && !this.disposed) arms.prepareGadgets(families)
    })().catch((error: unknown) => console.warn('3D replay: first-person gadgets not prepared', error))
    void models.gate?.track(ready)
  }

  /**
   * playerWeapon: the model player `xuid` holds weapon `key` in: his film's weapon model for it
   * (`weapon_models`, loaded during the load and in the warm-up's sources), else `fallback` (the
   * weapon's default model) when he has none, it is not loaded, or the server has none (404).
   */
  private playerWeapon(xuid: string, key: string, fallback: THREE.Object3D | null): THREE.Object3D | null {
    const weaponModel = this.armory?.weaponModelOf(xuid, key) ?? null
    return (weaponModel ? this.weaponModels?.weaponModel(key, weaponModel) : null) ?? fallback
  }

  /** playerWeaponLoaded: `playerWeapon` once its load settles (the default model's when the weapon model is absent). */
  private async playerWeaponLoaded(xuid: string, key: string): Promise<THREE.Object3D | null> {
    const models = this.weaponModels
    if (!models) return null
    const weaponModel = this.armory?.weaponModelOf(xuid, key) ?? null
    const own = weaponModel ? await models.weaponModelLoaded(key, weaponModel) : null
    return own ?? models.modelLoaded(key)
  }

  /**
   * paintCarriedWeapons: during the load, the third-person model and paint (gated) of every weapon
   * each player carries in the film (`playerRigKeys`), so `restageAvatars` finds them ready and
   * makes each player's copy of each (`prepareHeldCopy`) before the warm-up.
   */
  private paintCarriedWeapons(): void {
    const models = this.weaponModels
    const armory = this.armory
    const doc = this.doc
    if (!models || !armory || !doc) return
    for (const xuid of this.avatars.keys()) {
      for (const key of playerRigKeys(doc, xuid)) {
        const painted = this.playerWeaponLoaded(xuid, key).then((model) => (model ? armory.paintWeapon(xuid, key, model) : null)).catch(() => null)
        void (models.gate?.track(painted) ?? painted)
      }
    }
  }

  /**
   * prepareCarriedCopies: each player's hidden copy of every weapon he carries in the film whose
   * model and paint are ready (`prepareHeldCopy`), before the warm-up: a weapon's copy and merged
   * draw built at its first hold, or again after an equipment use emptied the hand, was an object
   * made while the match showed (`[merge:weapon-merged] Group < b_r_grip`, 756 ms, Live Fire
   * 84057a7d at 1:04, 2026-12-08). Returns the copies made.
   */
  prepareCarriedCopies(): number {
    const models = this.weaponModels
    const doc = this.doc
    if (!models || !doc) return 0
    let made = 0
    const held: HeldWeaponRecord[] = []
    for (const [xuid, a] of this.avatars) {
      for (const key of playerRigKeys(doc, xuid)) {
        const model = this.playerWeapon(xuid, key, models.model(key))
        const weaponModel = this.armory?.weaponModelOf(xuid, key) ?? null
        const ownKey = weaponModel && model && models.weaponModel(key, weaponModel) === model ? weaponModelVariantKey(key, weaponModel) : null
        held.push({ xuid, weapon: key, weaponModel, drawn: model ? ownKey ?? key : null })
        if (!model) continue
        const coat = this.armory?.weaponCoat(xuid, key, model) ?? null
        if (prepareHeldCopy(a, model, coat, this.charms?.charmFor(xuid, key) ?? null)) made++
      }
    }
    publishHeldWeapons(held)
    return made
  }

  /**
   * setWeaponModels poses the source of the weapon and Spartan models; null: none. The models are
   * session-cached (`sessionAssetCache3d`) by their served path and are NOT disposed here: the
   * caller (`Replay3DView`) releases its hold, which disposes them only when evicted.
   */
  setWeaponModels(models: WeaponModels | null): void {
    if (this.disposed) return
    for (const a of this.avatars.values()) wearSpartan(a, null)
    this.weaponModels = models
    this.charms?.dispose()
    this.charms = null
    this.arms?.dispose()
    this.arms = models ? new FirstPersonArms3d(this.scene, firstPersonFolder(models.base), models.gate, this.model?.baked ?? null, (p) => this.lighting.firstPersonReflectionAt(p), this.textureLoader) : null
    this.armsIndexing = null
    if (this.arms) { const loading = this.arms.load(); this.armsIndexing = loading; void (models?.gate?.track(loading) ?? loading) }
    this.feedArms()
    // The S7 scope lens's bitmaps (scopeLens3d), counted by the index reads like the shield's.
    if (models) loadScopeLensBitmaps(models.base)
    // The lens's CVW mask draws the players' Spartan copies (bodies and armor).
    setScopeLensSubjects(models && (() => {
      const roots: THREE.Object3D[] = []
      for (const a of this.avatars.values()) if (a.spartan) roots.push(a.spartan.rig.root)
      return roots
    }))
    // The weapons' animated lights follow the look's glow animation, as the map's (`animateGlow`).
    models?.glowAnimation.setEnabled(this.lookGlow)
    this.arms?.glowAnimation.setEnabled(this.lookGlow)
    this.arms?.useGadgets((family) => this.gadgetInUse(family))
    this.arms?.useCamo(() => this.camoInMatch())
    this.arms?.useSightParts(models ? (key) => models.sightParts(key) : null)
    this.arms?.useCharms((xuid, key) => this.charms?.charmFor(xuid, key) ?? null)
    this.arms?.useTranslocator(() => !!this.doc && (this.doc.translocations.length > 0 || this.doc.riftPoses.length > 0))
    this.armsPlayerReady = null
    this.preloadRigs()
    this.prepareAvatars()
    const wm = models
    this.forgeProps?.setGrenadeModels(wm ? (rank) => wm.grenade(rank) : null)
  }

  /** magnifications is the zoom magnifications of the weapon of model key `key` from the weapon index, or null when it has none (yet, or at all). */
  magnifications(key: string): number[] | null {
    return this.weaponModels?.reticles.magnifications(key) ?? null
  }

  /** scopeTiming is the zoom timing of the weapon of model key `key` from its sight (weapon index), or null when it has none (yet). */
  scopeTiming(key: string): ScopeTiming | null {
    return this.weaponModels?.reticles.timing(key) ?? null
  }

  /** setSpartanArmory poses the match players' armor (`armory3d`), owned by the scene; the previous one is released after the players return it; null: the default armor for all. */
  setSpartanArmory(armory: SpartanArmory | null): void {
    if (this.disposed) { armory?.dispose(); return }
    const source = this.weaponModels?.spartan() ?? null
    for (const a of this.avatars.values()) wearSpartan(a, source, null, this.model?.baked ?? null)
    this.armory?.dispose()
    this.armory = armory
    this.charms?.dispose()
    this.charms = null
    this.armorChoices.clear()
    this.prepareAvatars()
    this.feedArms()
  }

  /**
   * releaseMapTexels: the map's textures already on the GPU drop their CPU levels (`texelRelease3d`),
   * at ready and once more 30 s later for those first drawn since.
   */
  releaseMapTexels(): void {
    const run = () => {
      if (this.disposed || !this.model) return
      const { images, bytes, kept } = releaseUploadedTexels(this.model.root, this.renderer, (b) => parseKtx2Bytes(this.textureLoader, b))
      if (images > 0) console.info(`3D replay: ${images} map texture images left the CPU (${Math.round(bytes / 1048576)} MB), ${kept.images} stay for the batches (${Math.round(kept.bytes / 1048576)} MB)`)
    }
    run()
    setTimeout(run, 30_000)
  }

  /**
   * feedArms hands the first-person arms the match's players (with their teams) and the armory, so
   * every player's rig paint prepares (`RigPreparation3d`: at load in a small match), not only the
   * followed player's at the switch.
   */
  private feedArms(): void {
    if (!this.arms) return
    this.arms.setPlayers((this.tracks?.players ?? []).map((p) => ({ xuid: p.xuid, team: p.team })))
    if (this.armory) this.arms.prepareArmory(this.armory)
  }

  /** armorChoice: player `xuid`'s armor choice (region -> permutation), which picks their forearm's equipment marker; null without a manifest. */
  private armorChoice(xuid: string): ArmorChoice | null {
    let choice = this.armorChoices.get(xuid)
    if (choice === undefined) {
      const regions = this.armory?.regions(xuid) ?? null
      choice = regions ? new Map(regions.map((r) => [r.region_key, r.permutation_key])) : null
      if (this.armory) this.armorChoices.set(xuid, choice)
    }
    return choice
  }

  /**
   * showCarried hangs the equipment life `slot` carries at frame `f` on player `xuid`'s Spartan, at
   * its carried marker (`heldEquipment3d`), or at its use marker while the frame's mix plays the
   * family's third-person activation (`activationPlaying`: the Active Camo from the belt to the left
   * hand), faded at camo `camo`; nothing in first person (the body is not drawn), without a
   * Spartan, or without a known marker.
   */
  private showCarried(xuid: string, a: Avatar, slot: number | null, f: number, firstPerson: boolean, camo: number): void {
    const family = slot !== null && !firstPerson && a.spartan ? this.action?.carriedFamily(slot, f) ?? null : null
    let gadget = this.gadgets.get(xuid)
    if (!family) {
      gadget?.hide()
      return
    }
    const tables = this.weaponModels?.heldTables() ?? null
    const placement = placementOf(tables, family)
    const using = !!placement?.use && activationPlaying(a.mix, a.spartan?.rig.clips?.clips.equipmentActivation?.[family])
    const marker = markerFor(tables, (using ? placement?.use : placement?.carried) ?? '', this.armorChoice(xuid))
    const bone = marker && a.spartan ? boneNamed(a.spartan.rig.root, marker.bone, this.gadgetBones) : null
    if (!gadget) this.gadgets.set(xuid, (gadget = new HeldGadget(() => this.camoInMatch())))
    gadget.show(this.weaponModels?.model(family) ?? null, bone, marker, camo, this.gadgetLook(family, tables))
  }

  /** camoInMatch: does anyone use active camo in this match? Then what camo fades is also linked translucent. */
  private camoInMatch(): boolean {
    return !!this.doc?.equipmentEpisodes.some((e) => e.fam === EQUIP_FAMILY_CAMO)
  }

  /** gadgetInUse: the gadget of family `family` in the followed player's hand (`FirstPersonArms3d.useGadgets`). */
  private gadgetInUse(family: string): GadgetInUse | null {
    const tables = this.weaponModels?.heldTables() ?? null
    const placement = placementOf(tables, family)
    const marker = markerFor(tables, placement?.use ?? '', this.povXuid ? this.armorChoice(this.povXuid) : null)
    return marker ? { model: this.weaponModels?.model(family) ?? null, marker, look: this.gadgetLook(family, tables), stays: staysOnUseMarker(placement) } : null
  }

  /**
   * gadgetLook: how family amily's gadget is drawn: its own attach marker (held_attach), the
   * default-style paint the pads give the same model (rmory.objectCoat, requested once per model
   * key; bare while it is pending), and the map's baked light on its materials.
   */
  private gadgetLook(family: string, tables: HeldTables | null): GadgetLook {
    const models = this.weaponModels
    const key = models?.modelKey(family) ?? null
    const model = models?.model(family) ?? null
    if (key && model && this.armory) void this.armory.paintObject(key, model)
    return {
      key,
      family,
      attach: key ? tables?.attach.get(key) ?? null : null,
      coat: key && model && this.armory ? this.armory.objectCoat(key, model) : null,
      prepare: this.bakeGadget,
    }
  }

  /** The map's baked light on a gadget material, as on the Spartans' armor. */
  private readonly bakeGadget = (m: THREE.Material): void => this.model?.baked?.apply(m)

  /**
   * prepareGadgets builds, for the warm-up, one copy of each gadget the match's players carry
   * (`carriedFamilies`) exactly as `showCarried` draws it: its own material copies, its paint (the
   * pads' default-style coat, waited for here so the copy is not first shown bare) and the map's
   * baked light. Each hangs on a hidden holder in the scene; the caller passes the holders to the
   * warm-up and takes them off the scene after. Without this the first carried frame linked its
   * programs inside a draw (Live Fire 2026-12-01: translocator_beacon, 12.4 s). Never rejects.
   */
  /**
   * prepareCharms loads, at load, every charm the match's players hang on a weapon
   * (`SpartanArmory.charmKeys`) and puts one hidden copy of each in the scene, returned for the
   * warm-up (CLAUDE.md, "Anything new that draws"). A charm not prepared here is never hung.
   */
  private async prepareCharms(): Promise<THREE.Object3D[]> {
    const models = this.weaponModels
    const armory = this.armory
    if (!models || !armory) return []
    try {
      this.charms ??= new WeaponCharms(models.base, (key) => models.attachmentLoaded(key), (xuid, key) => armory.charmKey(xuid, key))
      return await this.charms.prepare(armory.charmKeys(), this.scene)
    } catch (error) {
      console.warn('3D replay: weapon charms not prepared', error)
      return []
    }
  }

  private async prepareGadgets(): Promise<THREE.Object3D[]> {
    const models = this.weaponModels
    const doc = this.doc
    if (!models || !doc) return []
    try {
      // The first-person hand's copies are the rigs' own (`prepareHandGadgets`); these are the carried ones.
      const families = carriedFamilies(doc)
      if (families.length === 0) return []
      const deadline = performance.now() + EFFECT_POOLS_WAIT_MS
      const left = () => Math.max(0, deadline - performance.now())
      // Request the models (each load is tracked by the gate), then wait for them.
      for (const family of families) models.model(family)
      if (models.gate && models.gate.pending > 0) await models.gate.idle(left())
      const tables = models.heldTables()
      const holders: THREE.Object3D[] = []
      for (const family of families) {
        const model = models.model(family)
        const key = models.modelKey(family)
        if (!model || !key) continue
        if (this.armory) await Promise.race([this.armory.paintObject(key, model), new Promise((resolve) => setTimeout(resolve, left()))])
        const holder = new THREE.Group()
        holder.name = `gadget-warm:${family}`
        holder.visible = false
        this.scene.add(holder)
        new HeldGadget(() => this.camoInMatch()).show(model, holder, ORIGIN_MARKER, 0, this.gadgetLook(family, tables))
        holders.push(holder)
      }
      return holders
    } catch (error) {
      console.warn('3D replay: carried gadgets not warmed', error)
      return []
    }
  }

  /**
   * textureLoader: the session's KTX2 loader (`sessionRenderer3d`, bound to the shared renderer),
   * used by the map and the layers posed on it for GLBs whose textures are GPU-compressed.
   */
  get textureLoader(): KTX2Loader { return getSessionKtx2Loader() }

  /** mapLight: the baked light of the posed map that its layers reuse; null without a map or a light. */
  get mapLight(): BakedLight | null { return this.model?.baked ?? null }

  /**
   * compileForCapture compiles, off the main thread, the programs the probe capture of `root` will
   * draw it with (`Lighting.compileCapture`). Awaited before `attach` / `attachLayer`, their
   * captures find the programs linked instead of compiling them synchronously. `root` is in the
   * scene only for the call (the compile walks the scene synchronously).
   */
  compileForCapture(root: THREE.Object3D, onProgress?: (done: number, total: number) => void): Promise<unknown> {
    const added = !root.parent
    if (added) this.scene.add(root)
    // The cut's plane goes on before the compile, so the programs compiled here (primed to one
    // plane) are the ones the capture draws; `attach` and `finishLayer` install it again on the
    // probe copies and batches they make.
    this.mapCut.install([root])
    try { return this.lighting.compileCapture(this.mapCut.planes, onProgress) } finally { if (added) this.scene.remove(root) }
  }

  /** attachLayer poses one layer on the map (the previous one is removed); false without a posed map: the layer stays with the caller, who releases it. */
  attachLayer(layer: SurfaceModel): boolean {
    if (this.disposed) return false
    if (!this.beginLayer(layer)) return false
    this.finishLayer(layer)
    return true
  }

  /**
   * beginLayer: the first half of `attachLayer`. The layer enters the scene and its surfaces take
   * their probes (`lightLayer`), which gives their materials the environment map and so the program
   * keys the probe recapture will draw them with. A caller awaits `compileForCapture` between this
   * and `finishLayer`: compiled before `lightLayer`, the layer's programs had the wrong keys and the
   * recapture linked 27 programs synchronously (Recharge, 2026-11-29: 3.1 s with a warm shader
   * cache, the 84 s page freeze of a first open with a cold one). False without a posed map.
   */
  beginLayer(layer: SurfaceModel): boolean {
    if (!this.model) return false
    this.detachLayer()
    this.layer = layer
    layer.glowAnimation.setEnabled(this.lookGlow)
    this.scene.add(layer.root)
    if (this.playCenter) {
      const box = new THREE.Box3().setFromObject(layer.root)
      this.lighting.fitHaze(this.playReach, farthestCorner(box, this.playCenter))
      this.setFar(Math.max(this.mapFar, farPlaneFor(box, this.playCenter, this.playReach)))
    }
    // Each step is timed (`variant:attach:*`): the whole attach held the page for 45 to 73 s on a
    // first Streets open (2026-11-29), and these name where.
    timedSync('variant:attach:casters', () => this.lighting.setStaticCasters(this.mapRoots()))
    timedSync('variant:attach:lampShadows', () => this.drawLampShadows())
    timedSync('variant:attach:light', () => this.lighting.lightLayer(layer.surfaces))
    // The cut's plane goes on now, on the layer and its fresh probe copies: a clip plane is part
    // of a program's key, and installed only after the recapture, the compile in between built every
    // layer program without it and the recapture linked 26 again synchronously with it (Streets,
    // 2026-11-29: 34 s of the open's page freeze). `finishLayer` installs again for the batches.
    // lightLayer chose the materials. Recapture only refreshes their reflections.
    // Let both capture compiles and the cube cameras see the same draws as playback.
    if (currentPerfToggles(this.knobs).oneLayerCompile) this.batchLitLayer(layer, true)
    timedSync('variant:attach:cut-early', () => this.mapCut.install([layer.root]))
    return true
  }

  private batchLitLayer(layer: SurfaceModel, beforeCapture: boolean): void {
    // Re-adopt this attach's probe copies even on a session cache hit.
    timedSync('variant:attach:glow', () => {
      layer.glowAnimation.resetCopies()
      layer.glowAnimation.adoptCopies(layer.surfaces)
    })
    this.layerBatches = timedSync('variant:attach:batch', () => batchLayer(layer.root, beforeCapture))
  }

  /** finishLayer: the rest of `attachLayer` after `beginLayer`; nothing when `layer` is no longer the posed one (detached meanwhile). */
  finishLayer(layer: SurfaceModel): void {
    if (this.layer !== layer) return
    // The probes were captured before the layer existed: capture them again so they see it (a
    // Forge map's look is its layer; the canvas alone is an open, empty sky).
    timedSync('variant:attach:recapture', () => this.recaptureSkyLight())
    // Latch the order at beginLayer, even if a switch changes during the compile waits.
    if (!this.layerBatches) this.batchLitLayer(layer, false)
    // The batches' depth, drawn first by the scene pass alone (`depthPrepass3d`): before the cut's
    // install below and the warm-up, so both cover its materials.
    this.layerPrepass = timedSync('variant:attach:prepass', () => buildDepthPrepass(this.layerBatches?.meshes ?? []))
    timedSync('variant:attach:freeze', () => freezeStatic(layer.root))
    // After the freeze: the props leave the layer's static tree for the moving shadow pass.
    const wm = this.weaponModels
    timedSync('variant:attach:props', () => {
      // The map's light on the dispensers' grenades (baked light, the reflection where each lies),
      // as on the vehicles' copies (`Vehicles3dLayer`).
      this.forgeProps = new ForgeProps3d(layer.root, layer.animations, {
        baked: () => this.model?.baked ?? null,
        reflectionAt: (p) => this.lighting.reflectionAt(p),
      })
      this.forgeProps.setGrenadeModels(wm ? (rank) => wm.grenade(rank) : null)
      this.forgeProps.attach(this.scene)
    })
    const standing = this.forgeProps?.standing() ?? []
    this.propSpots = cullSpots('layer-props', standing.map((o) => new THREE.Box3().setFromObject(o).expandByScalar(PROP_REACH)))
    standing.forEach((o, i) => this.propSpots?.set(i, o))
    // The props are out of the static tree: what is left never moves.
    this.layerPieces = timedSync('variant:attach:pieces', () => cullPieces(layer.root, 'layer-pieces'))
    this.forgePropsDoc = null
    this.forgeRestVersion = -1
    if (layer.lightCones) this.scene.add(layer.lightCones.root)
    timedSync('variant:attach:back-faces', () => this.findBackFaces())
    timedSync('variant:attach:cut', () => this.mapCut.install([layer.root])) // after its probe copies and batches, like the map's
    timedSync('variant:attach:ground', () => this.ground?.setPickables(this.groundSurfaces()))
    timedSync('variant:attach:floor', () => this.remeasureFloorDrop())
    timedSync('variant:attach:top', () => this.top?.sync(this.ciel, this.mapRoots()))
    timedSync('variant:attach:pad-glow', () => this.padGlow?.setObjects(layerObjects(layer.root)))
    markStillUnder(layer.root, glowMoves)
  }

  /**
   * detachLayer removes the posed layer from the scene; nothing without one. The layer itself is
   * session-cached (`sessionAssetCache3d`) by its served path and is NOT disposed here: its owner
   * (`useVariantLayer`) releases its hold on the cache entry, which disposes it only when evicted.
   */
  detachLayer(): void {
    if (this.disposed) return
    const layer = this.layer
    if (!layer) return
    this.layer = null
    this.layerPieces?.()
    this.layerPieces = null
    this.propSpots?.dispose()
    this.propSpots = null
    // Before the batches: the prepass shares their storage and restores their draw hooks.
    this.layerPrepass?.dispose()
    this.layerPrepass = null
    this.layerBatches?.dispose()
    this.layerBatches = null
    this.forgeProps?.detach()
    this.forgeProps = null
    this.forgePropsDoc = null
    this.forgeRestVersion = -1
    this.lighting.split.setResting(null, [])
    if (layer.lightCones) this.scene.remove(layer.lightCones.root)
    this.scene.remove(layer.root)
    this.lighting.fitHaze(this.playReach, this.playReach)
    this.setFar(this.mapFar)
    this.lighting.setStaticCasters(this.mapRoots())
    this.drawLampShadows()
    this.ground?.setPickables(this.groundSurfaces())
    this.remeasureFloorDrop()
    this.top?.sync(this.ciel, this.mapRoots())
    this.lighting.releaseLayer(layer.surfaces)
    this.padGlow?.setObjects(null)
  }

  /** poseMotion moves the map's moving nodes to the film time of frame `frame` (`mapMotion3d`). */
  private poseMotion(frame: number): void {
    if (!this.motion) return
    this.motion.apply((frame * this.msPerFrame) / 1000, this.matchStartSeconds)
  }

  /**
   * setMatchStart records the film time (ms) at which the match clock reads 12:00 (the HUD's play
   * window start, `replayWindow`); null when the film has no window. The map's moving nodes run
   * their loop from it (`mapMotion3d` clipTime).
   */
  setMatchStart(filmMs: number | null): void {
    this.matchStartSeconds = filmMs === null ? null : filmMs / 1000
  }

  /** poseForgeProps poses the layer's racks and pads for frame `frame`, joined to the document's pads first. */
  private poseForgeProps(frame: number): void {
    const props = this.forgeProps
    if (!props || props.count === 0 || !this.doc) return
    if (this.forgePropsDoc !== this.doc) {
      props.bind(prepareWeaponPads(this.doc))
      props.bindGrenadeItems(dispenserGrenadesOf(this.doc))
      this.forgePropsDoc = this.doc
      this.forgeDevicesBound = false
    }
    // The Forge devices a match state drives (a Flag Spawn's clamps, by its flag) join once the
    // Forge objects' effects are read (`ActionScene3d.deviceTargets`).
    if (!this.forgeDevicesBound) {
      const targets = this.action?.deviceTargets() ?? null
      if (targets) {
        props.bindDeviceTargets(targets)
        this.forgeDevicesBound = true
      }
    }
    props.update(frame, this.msPerFrame)
    // The props at rest are drawn into the kept shadow map's resting tier, not at every frame (`shadowSplit3d`).
    if (props.restVersion !== this.forgeRestVersion) {
      this.forgeRestVersion = props.restVersion
      this.lighting.split.setResting(props.root, props.resting())
    }
  }

  /**
   * prepareWeaponPadGlow makes the weapon pads' glows at load: one per power weapon pad spawner
   * (`slot` 'power', the pad `mach` fca8a400 whose kit plays it), at the pad's feet (the effect's
   * location marker is not on the pad, so it plays at the device's origin, INFERRED), gold for a
   * Power-tier weapon (`family` 'power', INFERRED to be MP_WEAPON_TIER.Power), blue otherwise; and
   * one per equipment pad whose resolved class is PowerUp (`equipClass`, Go `internal/placed`), the
   * gold glow its placement script picks (`padGlowsOn`, `WeaponPadGlows.powerup`).
   */
  private async prepareWeaponPadGlow(): Promise<THREE.Object3D | null> {
    const base = this.weaponModels?.base
    if (!base || !this.action || this.weaponPadGlow) return null
    this.weaponPadGlowSpots = this.action.padSpots().filter(padGlowsOn)
    if (this.weaponPadGlowSpots.length === 0) return null
    this.weaponPadGlow = new PadGlow3d(this.scene, base)
    return this.weaponPadGlow.prepareWeaponPads(this.weaponPadGlowSpots.map((s) => ({ source: s.feet.clone(), power: s.family === 'power', powerup: s.equipClass === POWERUP_CLASS })))
  }

  /**
   * padGlowDebug (`window.__it3dPadGlowDebug()`, read-only): per pad of the pickups layer, its film index,
   * its lit map spawner index, family, slot and resolved class, whether the weapon pad glow takes it
   * (`padGlowsOn`) and at which glow index, the glow kind and effect it looked up and whether the
   * library served it, the volumes built and shown for it, its gate (state at the last placed frame),
   * its world position (three axes) and whether the glow root is visible. Plain values only.
   */
  private padGlowDebug(): unknown {
    const frame = this.padGlowFrame
    const mapPads = this.doc?.mapWeaponPads?.pads ?? []
    const glow = this.weaponPadGlow?.debugWeaponPads() ?? []
    const spots = this.action?.padSpots() ?? []
    return spots.map((s) => {
      const glowIndex = this.weaponPadGlowSpots.indexOf(s)
      const byFilm = this.weaponPadGlowSpots.findIndex((g) => g.index === s.index)
      const g = glow[byFilm >= 0 ? byFilm : -1] ?? null
      const state = frame >= 0 ? padStateAt(s.pad, frame) : null
      return {
        filmIndex: s.index, mapIndex: mapPads.findIndex((m) => m.pad === s.index), weapon: s.pad.weapon,
        family: s.family, slot: s.slot, equipClass: s.equipClass ?? null,
        glowsOn: padGlowsOn(s), glowIndex, glowIndexByFilm: byFilm,
        kind: g?.kind ?? null, effect: g?.effect ?? null, found: g?.found ?? false,
        volumes: g?.volumes ?? 0, volumesVisible: g?.visible ?? 0,
        frame, state, gate: state === 'full', shown: g?.shown ?? false,
        position: [s.feet.x, s.feet.y, s.feet.z], rootVisible: this.weaponPadGlow?.root.visible ?? false,
      }
    })
  }

  /** ensurePadGlow makes the Forge pads' glow (`padGlow`) once the weapon library is known; false before. */
  private ensurePadGlow(): boolean {
    if (this.padGlow) return true
    const base = this.weaponModels?.base
    if (!base) return false
    this.padGlow = new PadGlow3d(this.scene, base)
    // The active camo's distortion texture (`activeCamo3d`), from the same library.
    loadCamoDistortion(base)
    // The outline fill's pattern textures (outlinePatterns3d), from the same library; counted by the index reads the load waits for.
    loadOutlinePatterns(base)
    // Every equipment pad of the map, resolved from map.mvar and the game variant (Go internal/placed).
    this.padGlow.setEquipmentPads(this.doc?.mapWeaponPads?.equipmentPads ?? [])
    this.padGlow.setObjects(this.layer ? layerObjects(this.layer.root) : null)
    return true
  }

  /** preparePadGlow builds the Forge pads' glow at load (`PadGlow3d.prepare`): its root for the warm-up. */
  private async preparePadGlow(): Promise<THREE.Object3D | null> {
    if (!this.ensurePadGlow()) return null
    return this.padGlow!.prepare()
  }

  /**
   * addPadLights adds the weapon pads' cheap lights to the flash set (`PadGlow3d.addLights`), inside
   * the action's begin/end window: each pad's shown state read for this very frame (the pickups
   * layer's `full`, as `placePadGlow`), none in the top view.
   */
  private addPadLights(frame: number): void {
    const glow = this.weaponPadGlow
    if (!glow || this.view === 'top') return
    this.weaponPadGlowSpots.forEach((s, i) => { this.weaponPadGlowShown[i] = padStateAt(s.pad, frame) === 'full' })
    glow.setWeaponPadsShown(this.weaponPadGlowShown)
    glow.addLights(this.lighting.flashes, this.camera.position, (frame * this.msPerFrame) / 1000)
  }

  /** placePadGlow sets the pads' lens flares for the camera as placed (made on the library's arrival). */
  private placePadGlow(top: boolean, seconds: number, frame: number): void {
    this.padGlowFrame = frame
    if (this.weaponPadGlow) {
      // Shown while the pad's weapon is up (the pickups layer's state this frame: `full`).
      this.weaponPadGlowSpots.forEach((s, i) => { this.weaponPadGlowShown[i] = padStateAt(s.pad, frame) === 'full' })
      this.weaponPadGlow.setWeaponPadsShown(this.weaponPadGlowShown)
      this.weaponPadGlow.root.visible = !top
    }
    if (!this.ensurePadGlow()) return
    const padGlow = this.padGlow!
    padGlow.root.visible = !top // screen-space light: none in the top-down view
    if (top) return
    // The sight test of `sightBlockedAt` (both ways, the map's cutaway skipped) through the cubed
    // surface caster: a raycast over every ground mesh cost about 9 ms a frame on Recharge.
    const forward = this.camera.getWorldDirection(new THREE.Vector3())
    const cam = this.camera.position
    const near = this.sightNear()
    const hit = this.surfaceSightHit()
    // Each point of a flare's occlusion box is tested up to itself (float slack only, padGlow3d
    // FLARE_SIGHT_SLACK_U): the game depth-tests the box at the source, with no margin.
    // `sightBlocked`, one way: the surface caster hits both faces, so the cast back from the target
    // crosses the same surfaces and is skipped (not bit-identical at the segment's ends; TODO.md).
    const occluded = (target: THREE.Vector3): boolean =>
      sightBlocked([cam.x, cam.y, cam.z], [target.x, target.y, target.z], near, [forward.x, forward.y, forward.z], hit, FLARE_SIGHT_SLACK_U, true)
    padGlow.update(this.camera, seconds, occluded)
    this.weaponPadGlow?.update(this.camera, seconds, occluded)
  }

  /**
   * surfaceSightHit: a `SightHit` (is there a surface between depths `near` and `far` along a unit
   * ray) on the cubed surface caster of the ground surfaces (`surfaceCaster`), which hits either
   * face: `SurfaceCaster.blocked`, which stops at the first hit it keeps.
   */
  private surfaceSightHit(): SightHit {
    const caster = this.surfaceCaster()
    const from = new THREE.Vector3()
    const dir = new THREE.Vector3()
    return (o, d, near, far) => {
      if (!(far > near)) return false
      dir.set(d[0], d[1], d[2])
      from.set(o[0] + d[0] * near, o[1] + d[1] * near, o[2] + d[2] * near)
      return caster.blocked(from, dir, far - near) // a sight ray: lists within its share, builds only on the worker
    }
  }

  private applyVolumetric(): void {
    // The lamps' in-scatter is its own term of the game's fog (local, beside the indirect haze):
    // the Volumetric light switch runs it whether or not Level haze is on.
    const fog = this.lookVolumetricLight ? this.model?.fog ?? null : null
    this.post.setVolumetric(fog, this.model?.placedLights ?? [], this.lighting.sun, (l) => this.model?.baked?.shadowTileOf(l))
    this.lighting.volumetricStatus = () => ({ on: !!this.post.volumetric?.enabled, lamps: this.post.volumetric?.lampCount ?? 0, scale: this.post.volumetric?.scale ?? 0 })
  }

  /**
   * applyLevelGrade: the game grade pass runs on every map with a dwsg color grade
   * (`levelupSky.cameraFx.grade`) while the drawer's Level color grade setting is on. No cfxs LUT
   * runs on any map (Library look-audit-exposure.md "Dig M-exposure"); the pass samples the global
   * HDR Output LUT `ad580ea4` after the DWS grade (`hdrOutputLut3d`, loaded by `setLevelGrade`) and
   * applies no highlight ceiling. Called when the map is placed, so the pass is in the composer for
   * the warm-up.
   */
  private applyLevelGrade(): void {
    const dws = this.lookGrade ? this.model?.dwsGrade ?? null : null
    this.lighting.setGameGrade(!!dws)
    this.post.setLevelGrade(!!dws)
    this.post.setDwsGrade(dws)
    this.post.setLevelBloom(this.lookLevelBloom ? this.model?.bloom ?? null : null)
    // The crepuscular rays ride the level bloom (godRays3d), toward the level's own sun.
    this.post.setLightShafts(this.model?.lightShafts ?? null, this.lighting.sun)
  }

  private applyLevelSkyLight(recapture: boolean): void {
    const color = levelSkyLight(this.lookLevelSkyLight, this.model?.forgeSkyColor ?? null)
    const cube = this.model?.ciel?.cube ?? null
    // The painted cube is drawn as published: no intensity factor, no fitted color
    // (scene.backgroundIntensity stays 1). Under the scenario's dome the frame is cleared to black:
    // its additive layers (the Forge canvas domes) add to it (INFERRED: the game's HDR target under
    // the sky holds 0; skyDome3d.ts).
    this.scene.background = this.model?.ciel?.dome ? new THREE.Color(0, 0, 0)
      : skyBackgroundOf(color, cube) === 'cube' ? cube : color ? new THREE.Color().setRGB(...color, THREE.LinearSRGBColorSpace) : new THREE.Color(SKY_TINT)
    this.lighting.setSkyColor(color)
    if (recapture && this.model?.forgeSkyColor) this.recaptureSkyLight()
  }

  private recaptureSkyLight(): void {
    const sky = this.ciel
    const visible = sky?.visible
    if (sky && (levelSkyLight(this.lookLevelSkyLight, this.model?.forgeSkyColor ?? null) || !this.layer)) sky.visible = false
    try { this.lighting.recaptureProbes() } finally { if (sky && visible !== undefined) sky.visible = visible }
  }

  /** setLook applies the drawer's lighting settings: shadows, reflections, ambient occlusion, bloom. */
  setLook(look: Look3d): void {
    this.lighting.setLook(look)
    const sky = look.levelSkyLight ?? false
    if (sky !== this.lookLevelSkyLight) {
      this.lookLevelSkyLight = sky
      this.applyLevelSkyLight(true)
    }
    this.lookOcclusion = look.ambientOcclusion
    this.lookGrade = look.levelGrade ?? false
    this.lookLevelBloom = look.levelBloom ?? LOOK3D_DEFAULT.levelBloom ?? false
    this.lookLevelHaze = look.levelHaze ?? LOOK3D_DEFAULT.levelHaze ?? false
    this.lookVolumetricLight = look.volumetricLight ?? false
    this.lookLevelEffects = look.levelEffects ?? LOOK3D_DEFAULT.levelEffects ?? false
    this.applyLevelEffects()
    this.lookKillEffects = look.killEffects ?? LOOK3D_DEFAULT.killEffects ?? true
    this.lighting.setLevelHaze(this.lookLevelHaze)
    this.applyVolumetric()
    this.applyLevelGrade()
    this.post.gtao.enabled = look.ambientOcclusion
    // Off, the pass leaves the composer: the video export (same composer) follows the drawer too.
    this.post.setBloom(look.bloom)
    // Off, the still light is written back once; the export reads the same flag (`animateGlow`).
    this.lookGlow = look.glowAnimation
    this.model?.glowAnimation.setEnabled(look.glowAnimation)
    this.layer?.glowAnimation.setEnabled(look.glowAnimation)
    this.weaponModels?.glowAnimation.setEnabled(look.glowAnimation)
    this.arms?.glowAnimation.setEnabled(look.glowAnimation)
  }

  /**
   * animateGlow poses the game's animated self-lit surfaces at MATCH `seconds` (the screen's frame
   * and the export's frame alike, never a wall clock); nothing while the look turns it off.
   */
  private animateGlow(seconds: number): void {
    this.model?.lightCones?.update(seconds)
    this.layer?.lightCones?.update(seconds)
    this.weaponModels?.updateFlags(seconds)
    if (!this.lookGlow) return
    this.model?.glowAnimation.update(seconds)
    this.layer?.glowAnimation.update(seconds)
    // The weapons' and the first-person rigs' animated lights (`glowAnimation3d.driveModelGlow`).
    this.weaponModels?.glowAnimation.update(seconds)
    this.arms?.glowAnimation.update(seconds)
  }

  /** setFovPreference applies the game's field-of-view setting (degrees, the camera's horizontal angle at 4:3): the camera's base vertical field. */
  setFovPreference(gameFovDeg: number): void {
    this.gameFovDeg = gameFovDeg
    this.lensOverride = null
    this.scopeView.setBaseFov(this.camera, verticalFovOf(gameFovDeg))
  }

  /** A tool's lens (vertical degrees, `look --lens`) over the FOV setting's base field, null when none. */
  private lensOverride: number | null = null

  /**
   * setLens: a tool's free-camera lens (`__it3dPlayer.setLens`, `look --lens`): the camera's base
   * vertical field set through the FOV setting's own path (`scopeView.setBaseFov`); null restores
   * the setting's field. Answers the field the camera now has (the read back). The setting moved
   * while a lens is on drops the lens.
   */
  setLens(verticalDeg: number | null): number {
    this.lensOverride = verticalDeg
    this.scopeView.setBaseFov(this.camera, verticalDeg ?? verticalFovOf(this.gameFovDeg))
    window.__it3dWake?.()
    return this.camera.fov
  }

  /** The tool's lens now (vertical degrees), null when the FOV setting's field draws. */
  lens(): number | null {
    return this.lensOverride
  }

  /** setResolutionCap applies the drawer's Resolution setting (`RESOLUTION_3D_CAP`); the new ratio takes effect at the next frame (`applyKnobs`). */
  setResolutionCap(capHeight: number | null): void {
    this.resolutionCapHeight = capHeight
  }

  /** setCameraScript sets the camera script driving the free camera, or null to stop it. */
  setCameraScript(script: CameraScript | null): void {
    if (!script && this.povRestore) {
      this.applyMode('free')
      this.applyPov(this.povRestore.xuid)
      this.povRestore = null
    }
    this.cameraPlacement.setScript(script)
  }

  private syncScriptPov(): void {
    const script = this.cameraPlacement.currentScript()
    if (!script) return
    const step = povStep(this.cameraPlacement.povSegment, scriptPovAt(script, this.cameraPlacement.scriptTime()))
    if (step.kind === 'enter' || step.kind === 'switch') {
      if (step.kind === 'enter' && !this.povRestore) this.povRestore = { mode: this.mode, xuid: this.povXuid }
      this.applyPov(step.to.xuid)
      this.applyMode(step.to.mode)
      this.cameraPlacement.povSegment = step.to
    } else if (step.kind === 'leave') {
      this.applyMode('free')
      this.applyPov(this.povRestore?.xuid ?? null)
      this.povRestore = null
      this.cameraPlacement.povSegment = null
    }
  }
  /** setCameraScriptTime sets the script's current time (script ms). */
  setCameraScriptTime(sMs: number): void { this.cameraPlacement.setScriptTime(sMs) }

  /**
   * applyFilmLook draws the playing camera script's film look (`look`), seeded by its script
   * time, or the default look when no script plays, it has no look, or the view is top-down
   * (`topView`). Run before every drawn frame, on screen and in the export alike.
   */
  private applyFilmLook(topView: boolean): void {
    const script = topView ? null : this.cameraPlacement.activeScript()
    this.post.setFilmLook(script?.look ?? null, this.cameraPlacement.scriptTime())
    // The highlight ceiling meters the perspective view only: the top-down map is a diagram.
    this.post.setHighlightCeiling(!topView)
    this.applyOutline()
  }

  /**
   * applyOutline draws the team outline as the console's knob says (`knobOutline`), unless the
   * playing camera script turns it off (`outlines: false`, `scriptOutlines`); when the script
   * stops the knob's state returns. Run with the film look before every drawn frame (screen and
   * export) and after the knobs are read (screen).
   */
  private applyOutline(): void {
    this.post.outline.setDrawn(this.knobOutline && scriptOutlines(this.cameraPlacement.activeScript()))
  }

  /**
   * captureCamera: the camera's eye and look target in GAME coordinates (z up) and its vertical
   * field of view in degrees, for a camera script's key.
   */
  captureCamera(): { position: [number, number, number]; target: [number, number, number]; verticalFov: number } {
    const p = this.camera.position
    const t = this.orbit.target
    return { position: [p.x, -p.z, p.y], target: [t.x, -t.z, t.y], verticalFov: this.camera.fov }
  }

  /**
   * setFreePose switches to the free camera and puts it at `pos` looking at `target` (GAME
   * coordinates, z up): a direct jump (`theater.mjs goto`), rather than the free camera's usual
   * start pulled behind the followed player (`applyMode`). Goes through `setMode` first so every
   * other mode's bookkeeping (letting go of the orbit, a POV segment) runs the
   * same as any other switch to free.
   */
  setFreePose(pos: ScriptVec3, target: ScriptVec3): void {
    this.mapAbove = null // a look's height cut ends with its pose
    this.setMode('free')
    const [px, py, pz] = toThree(pos[0], pos[1], pos[2])
    const [tx, ty, tz] = toThree(target[0], target[1], target[2])
    this.orbit.target.set(tx, ty, tz)
    this.camera.position.set(px, py, pz)
    this.camera.lookAt(this.orbit.target)
    this.orbit.update()
    filmTickForce(this.filmTick) // a camera jump must show the new view's film at once
  }

  /** cutAbove hides the map over height `z` (GAME) in the 3D view (`mapCut3d`), until null, the next pose or another camera: a tool's look from above under a roof. */
  cutAbove(z: number | null): void { this.mapAbove = z }

  /**
   * lookProbe: what a camera at `cam` looking at `target` would face (`cameraLook3d`, `theater.mjs look`),
   * GAME coordinates: the sight to each of `points` (`sightBlockOf`, both ways, past the map's
   * cut), the drop to the floor below it (`floorCast`, null past LOOK_MAX_DROP), whether a
   * surface lies within LOOK_INSIDE_REACH in an axis direction, and the near cover of that frame
   * (`nearCover`). The camera is posed for the measure and put back after. `above` (GAME z): measured
   * with the map hidden over that height, as `cutAbove` draws it.
   */
  lookProbe(cam: ScriptVec3, target: ScriptVec3, points: readonly ScriptVec3[], vfovDeg?: number, above: number | null = null): LookProbe {
    const savedPos = this.camera.position.clone()
    const savedQuat = this.camera.quaternion.clone()
    const savedFov = this.camera.fov
    const c = new THREE.Vector3(...toThree(cam[0], cam[1], cam[2]))
    const t = new THREE.Vector3(...toThree(target[0], target[1], target[2]))
    try {
      this.camera.position.copy(c)
      this.camera.lookAt(t)
      // A lens asked for (`vfovDeg`): the near cover is measured through it, and put back after.
      if (vfovDeg !== undefined && vfovDeg !== savedFov) {
        this.camera.fov = vfovDeg
        this.camera.updateProjectionMatrix()
      }
      this.camera.updateMatrixWorld()
      const forward = this.camera.getWorldDirection(new THREE.Vector3())
      const near = this.sightNear()
      const blocked = this.withSightCast((cast) => points.map((p) => {
        const q = toThree(p[0], p[1], p[2])
        return sightBlockOf([c.x, c.y, c.z], q, near, [forward.x, forward.y, forward.z], above === null ? cast : castBelow(cast, above))
      })) ?? points.map(() => null)
      const floor = this.floorCast()
      // A camera over the cut has no map around it: its floor is the first one under the cut.
      const over = above === null ? 0 : Math.max(0, c.y - above)
      const y = floor && over < LOOK_MAX_DROP ? floor(over > 0 ? new THREE.Vector3(c.x, above!, c.z) : c, LOOK_MAX_DROP - over) : null
      const caster = this.surfaceCaster()
      const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
      const inside = over === 0 && axes.some(([x, yy, z]) => caster.cast(c, new THREE.Vector3(x, yy, z), LOOK_INSIDE_REACH, true) !== null)
      // The inside test (`shellInside`): the caster's first hit is double-sided and keeps the
      // face's own normal, so a hit whose normal points along the ray is a back face.
      const shell = LOOK_SHELL_DIRS.map((d) => {
        const dir = new THREE.Vector3(...toThree(d[0], d[1], d[2])).normalize()
        const hit = over > 0 ? null : caster.cast(c, dir, LOOK_SHELL_REACH)
        return hit ? { dist: hit.point.distanceTo(c), back: hit.normal.dot(dir) > 0 } : null
      })
      return { blocked, floorDrop: y === null ? null : c.y - y, inside, nearCover: this.nearCover(t, forward, above), shell }
    } finally {
      this.camera.position.copy(savedPos)
      this.camera.quaternion.copy(savedQuat)
      if (this.camera.fov !== savedFov) {
        this.camera.fov = savedFov
        this.camera.updateProjectionMatrix()
      }
      this.camera.updateMatrixWorld()
    }
  }

  /**
   * lookProject: GAME points on the 3D view as drawn now: CSS px and whether each is in the
   * frustum; with the view's size and the camera's vertical field of view and aspect (`cameraLook3d`).
   */
  lookProject(points: readonly ScriptVec3[]): { points: LookScreenPoint[]; width: number; height: number; vfov: number; aspect: number } {
    const el = this.renderer.domElement
    const width = this.cssW >= 0 ? this.cssW : el.clientWidth || el.width
    const height = this.cssH >= 0 ? this.cssH : el.clientHeight || el.height
    this.camera.updateMatrixWorld()
    const out = points.map((p) => {
      const v = new THREE.Vector3(...toThree(p[0], p[1], p[2])).project(this.camera)
      const inFrustum = v.z >= -1 && v.z <= 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1
      return { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height, inFrustum }
    })
    return { points: out, width, height, vfov: this.camera.fov, aspect: this.camera.aspect }
  }

  /** lookShot: the drawn flight of the ledger's `shot/<index>` at the shown frame, GAME coordinates; null when it cannot be placed. */
  lookShot(index: number): { from: ScriptVec3; to: ScriptVec3 } | null {
    const f = this.action?.shotFlight(index, this.lastFrame)
    if (!f) return null
    const game = (v: THREE.Vector3): ScriptVec3 => [v.x, -v.z, v.y]
    return { from: game(f.from), to: game(f.to) }
  }

  /**
   * lookWeapon: the weapon drawn in a player's hand at the shown frame (`drawnWeapon`: the copy
   * `showWeapon` holds on the Spartan's right grip), as its world box's two far corners, GAME
   * coordinates; null when no weapon model draws in his hand (dead, hidden, none held, first person).
   */
  lookWeapon(xuid: string): ScriptVec3[] | null {
    const drawn = drawnWeapon(this.avatars.get(xuid))
    if (!drawn) return null
    drawn.model.updateWorldMatrix(true, true)
    const box = new THREE.Box3().setFromObject(drawn.model)
    if (box.isEmpty()) return null
    const game = (v: THREE.Vector3): ScriptVec3 => [v.x, -v.z, v.y]
    return [game(box.min), game(box.max)]
  }

  /** lookPlateDrop: how far (u) a player's name tag is down with his lowered head at the shown frame (`tagDropNow`). */
  lookPlateDrop(xuid: string): number {
    return this.avatars.get(xuid)?.tagDrop ?? 0
  }

  /** tagDropNow: how far player `a`'s tag comes down with his head as posed this frame (`tagDropOf`, the library's body markers). */
  private tagDropNow(a: Avatar): number {
    const markers = this.weaponModels?.heldTables()?.markers
    return markers ? tagDropOf(markerHeightOf(a, markers.get('chud_nav_point')?.[0]), markerHeightOf(a, markers.get('head')?.[0])) : 0
  }

  /** lookObject: a film object's center at the shown frame, GAME coordinates (`objectCenter`); null when the scene cannot place it. */
  lookObject(object: SceneObject): ScriptVec3 | null {
    const v = this.objectCenter(object, this.lastFrame)
    return v ? [v.x, -v.z, v.y] : null
  }

  /**
   * currentHolds:the holds active at the current script time, by xuid (`activeHolds`); empty when
   * the camera is not scripted. Cached on (script, time) so a frame's many reads resolve once.
   */
  private currentHolds(): Map<string, Hold> {
    const script = this.cameraPlacement.activeScript()
    const sMs = this.cameraPlacement.scriptTime()
    const c = this.holdsCache
    if (c && c.script === script && c.sMs === sMs) return c.holds
    const holds = script ? activeHolds(script.holds ?? [], sMs) : new Map<string, Hold>()
    this.holdsCache = { script, sMs, holds }
    return holds
  }

  /** scriptClock: the script's clock view, built once per script object. */
  private scriptClock(script: CameraScript): ScriptClockView {
    let c = this.scriptClocks.get(script)
    if (!c) {
      c = scriptClockOf(script)
      this.scriptClocks.set(script, c)
    }
    return c
  }

  /**
   * recordBodyDraws: an export's draw records for a body placed at frame `f` (`drawRecorder3d`): the
   * weapon shown in its hand (`heldKey`, null when none is shown) for the takes of that weapon, and
   * the shield hits its shell shows for their damages.
   */
  private recordBodyDraws(slot: number, f: number, heldKey: string | null, fx: BodyFxState | null, firstPerson: boolean): void {
    if (heldKey && this.doc) markHeldWeapon(this.doc, slot, f, heldKey, firstPerson ? 'firstPersonArms3d/held_weapon' : 'avatar3d/held_weapon')
    if (!fx) return
    for (const hit of fx.impacts) if (hit.damage !== undefined && hit.damage >= 0) drawRecorder.mark(ledgerId.damage(hit.damage), 'bodyShell3d/shield_hit')
  }

  /**
   * holdOf: a player's hold at script ms `sMs` (absent: the current script time; a camera
   * weight's past samples ask for their own time): the hold, the film's sample at the hold's
   * start frame (`at`), the start frame itself, and the pose state (`holdStateAt`); null when the
   * camera is not scripted, the player is not held, the film has no sample at the start (the
   * player falls back to the film), or the rejoin blend has fully run out.
   */
  private holdOf(xuid: string, sMs?: number): { hold: Hold; held: PlayerState3d; atFrame: number; state: HoldState } | null {
    const script = this.cameraPlacement.activeScript()
    if (!script || !this.tracks) return null
    const now = this.cameraPlacement.scriptTime()
    const at = sMs ?? now
    const hold = at === now ? this.currentHolds().get(xuid) : activeHoldOf(script.holds ?? [], xuid, at)
    if (!hold) return null
    const atFrame = this.scriptClock(script).docMsAt(hold.at) / this.msPerFrame
    const held = this.tracks.sample(xuid, atFrame) ?? this.tracks.lastLifeBefore(xuid, atFrame)
    if (!held) return null
    const state = holdStateAt(hold, at, { h: held.h, p: held.p })
    if (!state) return null
    return { hold, held, atFrame, state }
  }

  /**
   * holdClip: a hold's clip for player `a`: a gameplay clip of the Spartan's own catalog, else a
   * pose clip from the pose catalog (null while it loads; the film's pose is held until it does).
   */
  private holdClip(a: Avatar, name: string): SpartanClip | null {
    return a.spartan?.rig.clips?.clips.get(name) ?? this.poseClips.get(name) ?? null
  }

  /**
   * scriptSubjectAt: a player's feet in GAME coordinates (z up) and heading in game degrees at a
   * frame, for a camera script's player anchors (aboard a vehicle, the vehicle's position);
   * null when the player has no state there. A held player answers with the held body (feet at
   * the hold's start, the hold's heading), so a key anchored on them orbits a body that stays put.
   */
  /** The subjects a camera script's anchors resolve against, as the camera uses them (the panel's path check, `pathCheck`). */
  cameraScriptSubjects(): ScriptSubjects {
    return this.scriptSubjects
  }

  /**
   * lifeAtFrame: whether the player is alive at a frame (`Tracks3d.lifeAt`); between lives, the
   * bounding lives' frames and the death spot's feet in GAME coordinates, dropped as
   * `scriptSubjectAt` drops them, so it names the place `look` would frame. Null without tracks.
   */
  lifeAtFrame(xuid: string, frame: number): LifeAt3d | null {
    const life = this.tracks?.lifeAt(xuid, frame) ?? null
    if (!life || life.alive || !life.deathPos) return life
    const [x, y, z] = life.deathPos
    return { ...life, deathPos: [x, y, z - this.originAboveFloor] }
  }

  scriptSubjectAt(xuid: string, frame: number, sMs?: number): { x: number; y: number; z: number; h: number } | null {
    const held = this.holdOf(xuid, sMs)
    // The feet use the drop the bodies are drawn with (`placeAvatars`: `originAboveFloor`), so an
    // anchor lines up with the body on screen.
    if (held) return { x: held.held.x, y: held.held.y, z: held.held.z - this.originAboveFloor, h: held.state.heading }
    const tracks = this.tracks
    if (!tracks) return null
    const s = tracks.sample(xuid, frame) ?? tracks.lastLifeBefore(xuid, frame) ?? tracks.firstLifeAfter(xuid, frame)
    const rider = this.action?.riderAt(xuid, frame)
    if (rider) {
      const action = this.action
      return { x: rider.x, y: -rider.z, z: rider.y, h: action?.riderHeadingAt(xuid, frame) ?? (s?.h ?? 0) }
    }
    if (!s) return null
    return { x: s.x, y: s.y, z: s.z - this.originAboveFloor, h: s.h }
  }
  setPov(xuid: string | null): void {
    if (this.exportScene.held) this.exportScene.held.pov = xuid
    else if (this.povRestore && this.cameraPlacement.povSegment) this.povRestore.xuid = xuid
    else this.applyPov(xuid)
  }
  setMode(mode: CameraMode3d): void {
    if (this.exportScene.held) this.exportScene.held.mode = mode
    else if (mode === 'free' && this.povRestore && this.cameraPlacement.povSegment) this.povRestore.mode = mode
    else {
      // The user took a tracked camera during a segment: the page stops the script next, and the
      // user's choice must win over the segment's restore.
      if (mode !== 'free' && this.cameraPlacement.povSegment) {
        this.povRestore = null
        this.cameraPlacement.povSegment = null
      }
      // Already free: nothing to switch. Re-applying it would pull the camera behind the followed
      // player and undo a direct pose (`setFreePose`) when the page's mode catches up with it.
      if (mode === 'free' && this.mode === 'free') return
      this.applyMode(mode)
    }
  }

  /**
   * frameEvent puts the orbit camera on an event: around `event.object` (the film object it is
   * about: the grenade, the Oddball, the player...) wherever that object is, else around the
   * event's place `x, y, z` (GAME coordinates, z up: an event's `pos` from the ledger). It takes the
   * orbit camera itself (the page's own switch to it follows and keeps this view, FRAME_HOLD_MS).
   */
  frameEvent(x: number, y: number, z: number, event?: { ms: number; object?: SceneObject }): void {
    const [tx, ty, tz] = toThree(x, y, z)
    const fade = event?.object ? this.action?.nearFadeReach(event.object) ?? 0 : 0
    this.placeAround(new THREE.Vector3(tx, ty, tz), fade > 0 ? Math.max(FRAME_DISTANCE, fade + FRAME_NEAR_FADE_MARGIN) : FRAME_DISTANCE)
    this.orbitObject = event?.object ?? null
    this.orbitEventMs = event?.ms ?? null
    // The page seeks before it frames: the object is placed for the new frame at the next step.
    this.orbitReframe = this.orbitObject !== null
    this.framedAt = performance.now()
  }

  /**
   * eventShot: the orbit's sweep around the event it was framed on, for a camera script
   * (`camera-script/eventShot`): the camera's place now, and turned EVENT_SHOT_SWEEP_DEG to either
   * side about the vertical, each at the orbit's reach or in front of the first surface between,
   * with the object the orbit turns around. Null unless the orbit is on a framed event.
   */
  eventShot(): EventShot | null {
    const point = this.orbitPoint
    if (this.mode !== 'orbit' || !point || this.orbitEventMs === null) return null
    const away = this.camera.position.clone().sub(point)
    if (away.lengthSq() < 1e-9) return null
    const dir = away.normalize()
    const up = new THREE.Vector3(0, 1, 0)
    const game = (v: THREE.Vector3): ScriptVec3 => [v.x, -v.z, v.y]
    const places = [-EVENT_SHOT_SWEEP_DEG, 0, EVENT_SHOT_SWEEP_DEG].map((deg) => {
      const d = dir.clone().applyAxisAngle(up, THREE.MathUtils.degToRad(deg))
      const hit = this.framingCaster().cast(point.clone().addScaledVector(d, FRAME_CAST_START), d, this.orbitReach - FRAME_CAST_START + FRAME_WALL_GAP)
      const distance = hit ? Math.max(FRAME_CAST_START, Math.min(this.orbitReach, hit.point.distanceTo(point) - FRAME_WALL_GAP)) : this.orbitReach
      return game(point.clone().addScaledVector(d, distance))
    })
    return {
      eventMs: this.orbitEventMs,
      center: game(point),
      positions: [places[0], places[1], places[2]],
      object: this.orbitObject,
      bodyCenter: BODY_CENTER,
    }
  }
  /**
   * placeAround turns the orbit camera around `target` (three coordinates): `reach` (default
   * FRAME_DISTANCE) from it, from the first direction open that far (`openAlong`), else from the most
   * open one, in front of
   * its first surface. Already orbiting, the current angle is tried first (stepping from event to
   * event keeps the user's side); else the elevations FRAME_ELEVATIONS_DEG at azimuth steps around
   * the side the camera already looks from.
   */
  private placeAround(target: THREE.Vector3, reach = FRAME_DISTANCE): void {
    const away = this.camera.position.clone().sub(this.orbit.target)
    const base = away.x * away.x + away.z * away.z > 1e-6 ? Math.atan2(away.z, away.x) : Math.PI / 2
    const candidates: THREE.Vector3[] = []
    if (this.mode === 'orbit' && away.lengthSq() > 1e-6) candidates.push(away.clone().normalize())
    for (const e of FRAME_ELEVATIONS_DEG) {
      const elevation = THREE.MathUtils.degToRad(e)
      for (const step of FRAME_AZIMUTH_STEPS_DEG) {
        const azimuth = base + THREE.MathUtils.degToRad(step)
        candidates.push(new THREE.Vector3(Math.cos(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.sin(azimuth) * Math.cos(elevation)))
      }
    }
    let dir = candidates[0]
    let open = -1
    for (const d of candidates) {
      const free = this.openAlong(target, d, reach)
      if (free > open) {
        open = free
        dir = d
      }
      if (free >= reach) break
    }
    const distance = Math.max(FRAME_CAST_START, Math.min(reach, open - FRAME_WALL_GAP))
    // Taking the orbit from 1st person must repose the players at once: the first-person rig is
    // hidden only by the next tick's `placeAvatars`, and a paused film framed on an event
    // (`frameEvent`) would otherwise keep the arms and the weapon in the orbit's view.
    if (this.mode !== 'orbit') filmTickForce(this.filmTick)
    this.mode = 'orbit'
    this.orbit.enabled = true
    this.orbit.enablePan = false
    this.orbitPoint = target.clone()
    this.orbitObject = null
    this.orbitReframe = false
    this.orbitEventMs = null
    this.orbitReach = reach
    this.orbitPlaced = distance
    this.orbit.target.copy(target)
    this.camera.position.copy(target).addScaledVector(dir, distance)
    this.orbit.update()
  }

  /**
   * openAlong: how far the view from `target` along the unit `d` stays clear, up to `distance` +
   * FRAME_WALL_GAP: the least of its center ray and four rays to FRAME_CLEAR_OFFSET around the place
   * `distance` out (each scaled back onto the center line), against `framingCaster`.
   */
  private openAlong(target: THREE.Vector3, d: THREE.Vector3, distance = FRAME_DISTANCE): number {
    const caster = this.framingCaster()
    const reach = distance + FRAME_WALL_GAP
    const side = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0))
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0)
    side.normalize()
    const up = new THREE.Vector3().crossVectors(side, d).normalize()
    let open = reach
    for (const [s, u] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const end = d.clone().multiplyScalar(reach).addScaledVector(side, s * FRAME_CLEAR_OFFSET).addScaledVector(up, u * FRAME_CLEAR_OFFSET)
      const length = end.length()
      const ray = end.divideScalar(length)
      const hit = caster.cast(target.clone().addScaledVector(ray, FRAME_CAST_START), ray, length - FRAME_CAST_START)
      if (hit) open = Math.min(open, (hit.point.distanceTo(target) / length) * reach)
    }
    return open
  }

  /**
   * orbitStep: the orbit camera each frame. It turns around its object (`orbitObject`, wherever it
   * is: the point and the camera move together, so the user's angle and reach hold), else around
   * its point; the user turns around it and the wheel sets the reach, and the camera stands at that
   * reach or, when a surface comes between, in front of it (FRAME_WALL_GAP), easing back out to the
   * reach once the way clears (ORBIT_EASE_OUT). An object it cannot place holds the point.
   */
  private orbitStep(): void {
    const point = this.orbitPoint
    if (!point) return
    const now = performance.now()
    const dt = Math.min(0.1, Math.max(0, (now - this.orbitStepAt) / 1000))
    this.orbitStepAt = now
    const at = this.orbitObject ? this.objectCenter(this.orbitObject, this.lastFrame) : null
    if (at) {
      // The first step after a framing: the view is chosen again around where the object is now.
      if (this.orbitReframe && at.distanceToSquared(point) > ORBIT_REFRAME_U * ORBIT_REFRAME_U) {
        const object = this.orbitObject
        const eventMs = this.orbitEventMs
        this.placeAround(at)
        this.orbitObject = object
        this.orbitEventMs = eventMs
        this.orbitReframe = false
        return
      }
      const move = at.sub(point)
      point.add(move)
      this.camera.position.add(move)
    }
    if (this.orbitObject === null || at) this.orbitReframe = false
    this.orbit.target.copy(point)
    this.orbit.update()
    const away = this.camera.position.clone().sub(point)
    const distance = away.length()
    if (distance < 1e-6) return
    // The wheel scaled the distance the camera stood at: it scales the reach the same.
    if (this.orbitPlaced > 0 && Math.abs(distance - this.orbitPlaced) > 1e-3) {
      this.orbitReach = THREE.MathUtils.clamp(this.orbitReach * (distance / this.orbitPlaced), ORBIT_REACH_MIN, ORBIT_REACH_MAX)
    }
    const dir = away.divideScalar(distance)
    const hit = this.framingCaster().cast(point.clone().addScaledVector(dir, FRAME_CAST_START), dir, this.orbitReach - FRAME_CAST_START + FRAME_WALL_GAP)
    const clear = hit ? Math.max(FRAME_CAST_START, Math.min(this.orbitReach, hit.point.distanceTo(point) - FRAME_WALL_GAP)) : this.orbitReach
    const placed = clear > this.orbitPlaced ? Math.min(clear, this.orbitPlaced + ORBIT_EASE_OUT * dt) : clear
    this.camera.position.copy(point).addScaledVector(dir, placed)
    this.orbitPlaced = placed
  }

  /**
   * objectCenter: a film object's center at `frame` (three coordinates, a new vector), as the scene
   * draws it: a player's body (riding, standing, or where they fell, `scriptSubjectAt`), a
   * projectile along its flight (on its thrower `by` before launch, at its end after), the Oddball,
   * a flag, the bomb or a vehicle (`ActionScene3d.objectAt`). Null when the scene cannot place it.
   */
  objectCenter(object: SceneObject, frame: number): THREE.Vector3 | null {
    const body = (xuid: string): THREE.Vector3 | null => {
      const s = this.scriptSubjectAt(xuid, frame)
      if (!s) return null
      const [x, y, z] = toThree(s.x, s.y, s.z)
      return new THREE.Vector3(x, y + BODY_CENTER, z)
    }
    if (object.kind === 'player') return body(object.xuid)
    const drawn = this.action?.objectAt(object, frame) ?? null
    if (drawn) return drawn
    return object.kind === 'projectile' && object.by ? body(object.by) : null
  }

  /** orbitFocus: what the orbit camera turns around when chosen by hand: the free view's pivot, else the followed player. */
  private orbitFocus(from: CameraMode3d): THREE.Vector3 {
    if (from !== 'free' && this.tracks && this.povXuid) {
      const { state } = this.cameraPlacement.povState(this.lastFrame)
      if (state) {
        const [x, y, z] = toThree(state.x, state.y, state.z)
        return new THREE.Vector3(x, y - this.originAboveFloor + BODY_CENTER, z)
      }
    }
    return this.orbit.target.clone()
  }  /** setView chooses the drawing view: the perspective 3D view or the orthographic top-down. */
  setView(view: SceneView3d) {
    if (this.exportScene.held) this.exportScene.held.view = view
    else {
      this.view = view
      filmTickForce(this.filmTick) // a view change must show the new view's film at once
    }
  }

  /** setTopFollowed: the player the top-down view rings and tells floors against; null (free camera): the living players' median. */
  setTopFollowed(xuid: string | null): void { this.topFollowed = xuid }
  /** setMinimap shows or hides the corner minimap over the 3D view (first and third person). */
  setMinimap(on: boolean): void { this.top?.setMinimap(on) }
  /** minimapHit — a canvas point (x, y in CSS px from the canvas's top left) on the corner minimap, while it is drawn. */
  minimapHit(x: number, y: number): boolean { return this.top?.minimapHit(x, y) ?? false }
  /** The corner minimap's square while it is drawn (CSS px from the canvas's top left). */
  get minimapRect(): { left: number; top: number; side: number } | null { return this.top?.minimapRect ?? null }
  /** The whole map image for the broadcast control window's overview; null before the top-down view exists. */
  overviewImage(): OverviewImage | null { return this.top?.overviewImage() ?? null }
  /** Changes whenever the overview's image must be read again (-1 with no top-down view). */
  get overviewVersion(): number { return this.top?.overviewVersion ?? -1 }
  /**
   * overviewPlayers — the living players as last posed (feet, scene X/Z, and yaw in degrees, the
   * tracks' convention), for the overview. The array is rebuilt at each draw: read it, do not keep it.
   */
  overviewPlayers(): readonly { xuid: string; x: number; z: number; heading: number }[] {
    return this.topPlayers.map((p) => ({ xuid: p.xuid, x: p.feet.x, z: p.feet.z, heading: p.heading }))
  }
  /** framePlayers: every living player as the last frame placed him (feet, three axes). */
  framePlayers(): readonly { xuid: string; feet: THREE.Vector3 }[] { return this.topPlayers }
  /** cameraAim: the orbit's center, the view camera's own vertical field of view (degrees) and the feet's drop, for the page's copy of the camera. */
  cameraAim(): { target: [number, number, number]; fov: number; feetDrop: number } {
    return { target: this.orbit.target.toArray(), fov: this.camera.fov, feetDrop: this.originAboveFloor }
  }
  /** drawingCamera: the camera the shown view draws with. */
  drawingCamera(): THREE.Camera { return this.view === 'top' && this.top ? this.top.camera : this.camera }
  /** The canvas the renderer draws to; the page lays its chrome over it. */
  get canvas(): HTMLCanvasElement { return this.renderer.domElement }

  resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return
    if (this.exportScene.held) {
      this.sizer.cancel()
      this.holdSize(width, height)
    } else {
      this.sizer.request(width, height)
    }
  }

  /** The buffers follow the window once its size settles (`settledResize3d`); the box and aspect at once. */
  private readonly sizer = new SettledResize(
    (width, height) => {
      const style = this.renderer.domElement.style
      style.width = `${width}px`
      style.height = `${height}px`
      this.camera.aspect = width / height
      this.camera.updateProjectionMatrix()
      this.labels.setSize(width, height)
    },
    (width, height) => {
      if (this.exportScene.held) this.holdSize(width, height)
      else this.exportScene.applySize(width, height, true)
      // A HUD source's box was read against the buffer size of its last paint; a source that does not
      // repaint after the buffers settle (its own box did not change) kept the old mapping, drawn about
      // 2x and off screen after a resize (test.40, 2026-12-07). Read every box again here.
      this.refreshHudLight()
    },
  )
  /** The renderer's CSS size, read when the pixel ratio changes (`sizeComposerToBuffer`). */
  private readonly ratioCssSize = new THREE.Vector2()
  /** The last `hudLight` call of each source, so a settled resize can lay it again. */
  private readonly hudLightArgs = new Map<HudLightSource, { canvas: HTMLCanvasElement; over: Element; gain: number; cover: HTMLCanvasElement | null; linear: LinearPlacement | null }>()
  private refreshHudLight(): void {
    for (const [source, a] of this.hudLightArgs) this.hudLight(source, a.canvas, a.over, a.gain, a.cover, a.linear)
  }

  /** holdSize: an on-screen size reported during an export, applied when the export ends. */
  private holdSize(width: number, height: number): void {
    const held = this.exportScene.held
    if (!held) return
    held.width = width
    held.height = height
  }

  /** probe renders the map (or layer) surface under the screen point (`clientX`, `clientY`); null off the map. */
  probe(clientX: number, clientY: number): SurfaceProbe | null {
    const box = this.renderer.domElement.getBoundingClientRect()
    if (!this.model || box.width === 0 || box.height === 0) return null
    const ndc = new THREE.Vector2(((clientX - box.left) / box.width) * 2 - 1, -((clientY - box.top) / box.height) * 2 + 1)
    const roots = this.layer ? [this.model.root, this.layer.root] : [this.model.root]
    return probeSurface(roots, this.camera, ndc)
  }

  /**
   * primeFirstFrame poses the scene at frame `frame` WITHOUT drawing it: `render`'s pose half, run
   * under the loading screen. It starts the loads the first frame shows (the held first-person rig,
   * gated) and compiles the scene's shaders in the background (`compileAsync`), so the first real
   * draw no longer pays a synchronous shader compile. The draw itself is skipped: nothing drawn
   * here is ever seen.
   */
  /**
   * restageAvatars places the players again at `frame`, right before the warm-up: what landed
   * during the load since `primeFirstFrame` (outfits, weapon coats) goes on now, with the merged
   * draws it builds, so the warm-up compiles and draws them. Left to the first frame after ready,
   * each held weapon's merge was made with the match shown (`[merge:weapon-merged]` under b_r_grip,
   * Live Fire and Solitude, 2026-12-02). Nothing is drawn.
   */
  restageAvatars(frame: number): void {
    if (this.exportScene.held || !this.tracks) return
    this.syncScriptPov()
    timedSync('prepare-carried-copies', () => this.prepareCarriedCopies())
    this.placeAvatars(frame, false)
  }

  /**
   * `compile` false: pose and request only, no background compile. The load's early pose
   * (`Replay3DView`, while the other models still load) issues the first frame's requests that
   * way; the pose after the load gate's first idle compiles as before. Posing twice is harmless:
   * the rig loads dedupe by file (`loadRig`), `preparePlayer` runs once per followed player
   * (`armsPlayerReady`), and the pose itself is redone at every frame.
   */
  primeFirstFrame(frame: number, compile = true): void {
    if (this.exportScene.held) return
    this.lastFrame = frame
    filmTickForce(this.filmTick) // the first real draw must pose everything at once
    this.animateGlow((frame * this.msPerFrame) / 1000)
    if (this.tracks) {
      this.syncScriptPov()
      // primeFirstFrame is the loading screen's first real draw: its pose must be complete (the
      // half rate off), or the first frame would show a stale pose.
      timedSync('prime-avatars', () => this.placeAvatars(frame, false))
      timedSync('prime-camera', () => {
        this.syncScriptPov()
        this.cameraPlacement.placeCamera(frame)
        this.placeScope(frame)
        this.arms?.place(this.camera, this.scopeView.weaponFov)
      })
      timedSync('prime-retag', () => this.retagTags())
      timedSync('prime-action', () => this.action?.update(frame))
      timedSync('prime-motion', () => this.poseMotion(frame))
    }
    if (this.mode === 'free') {
      if (this.cameraPlacement.scripted()) {
        this.scriptedFreeCamera()
      } else {
        this.fly.step(this.camera, this.orbit.target, performance.now())
        this.orbit.update()
      }
    } else if (this.mode === 'orbit') this.orbitStep()
    // On the composer's buffer, as the warm-up compiles the scene: compiled against the screen
    // (the current target here), three keyed the programs by the screen's tone mapping and output
    // color space, programs the scene, drawn only through the composer, never uses.
    if (compile) timedSync('prime-compile', () => this.compilePlain())
  }

  /**
   * withWarmLens runs `render` (the warm-up's first draw) with the depth of field pass in the composer:
   * a lens is set when none is, and taken off after. The pass's programs and targets are then drawn at
   * load, not at a camera script's first lens (`WarmupObjects.withLens`).
   */
  private withWarmLens(render: () => void): void {
    if (this.post.dof) { render(); return }
    this.post.setLens({ focusDistance: 10, aperture: 2.8 })
    try { render() } finally { this.post.setLens(null) }
  }

  /**
   * prepCorpses fronts the hidden corpse copies that `Corpses3d.take` would otherwise pay lazily at
   * each death. Called once, after the first frame is drawn, so the load is not slowed by copies no
   * early frame shows.
   */
  prepCorpses(): void {
    if (this.corpsesPrepped || !this.action) return
    this.corpsesPrepped = true
    timedSync('corpses-prep', () => { this.action?.prepareCorpses() })
  }

  /**
   * render poses the scene at frame `frame` (fractional) and draws it; returns the followed
   * player's status. The screen's film-side work runs on the film tick only (`filmTick3d`, see
   * the field's doc): the dynamic shadow pass, the bone poses, map motion and glow;
   * everything else (placement, cameras, tags, census, the draw) stays at display rate.
   */
  render(frame: number): PovStatus {
    return finishPicture(this.picture(frame))
  }

  /**
   * picture is one `render` in two halves: it stops once, with everything placed (players, camera, effects,
   * the sun's shadows) and nothing drawn to the canvas yet, so the draw thread can place the next picture
   * while it waits for the browser's signal (`drawWorker.placeAhead`). One left after its first half draws nothing;
   * the next picture places everything again.
   */
  *picture(frame: number): Generator<undefined, PovStatus> {
    // The shield readbacks land here, at the frame's start, before any draw of this frame is queued:
    // `getBufferSubData` (on the HUD's own WebGL context) is a synchronous round trip that answers
    // only after every command queued before it, so a read inside the HUD's paint, after this
    // scene's draws, waits on the whole frame's GPU work; a read here waits only on the previous
    // frame's, already run.
    const recording = frameRecorder.active
    let renderAt = recording ? performance.now() : 0
    dropUnfinished(this.renderer) // what a picture that threw left on three's stacks
    landShieldReadbacks()
    if (recording) frameRecorder.set(RECORD_READBACK, performance.now() - renderAt)
    // The depth pyramid's answer, read here too when `pyramidLand` asks (its own frame columns; `mapCullPyramid3d.land`).
    this.mapCullPyramid.land()
    if (this.exportScene.held) return this.lastStatus
    // The slow-frame log (`slowFrames3d`): the whole call is timed below (at every return), against
    // the previous call's start. The screen's frames only — the export's `render` returns above.
    let slowAt = performance.now()
    const slowGap = this.slowPrevAt ? slowAt - this.slowPrevAt : 0
    this.slowPrevAt = slowAt
    // A seek or a jump: the frame moved more than `FILM_TICK_JUMP` from the last ticked frame
    // (either direction, the fractional film frame) and the next frame must show it at once.
    const filmJump = this.filmTick.lastFrame !== null && Math.abs(frame - this.filmTick.lastFrame) > FILM_TICK_JUMP
    if (filmJump) filmTickForce(this.filmTick)
    const filmMoved = frame !== this.filmTick.seen
    filmTickRest(this.filmTick, frame, slowAt) // a short step of a paused film, and the film coming to rest
    const forcedTick = this.filmTick.forced
    const filmTick = filmTickDue(this.filmTick, frame, performance.now(), typeof window !== 'undefined' && window.__it3dFilmTick === false)
    const slowSeeked = Math.abs(frame - this.slowPrevFilm) > 2 // a jump of more than 2 film frames from the previous call's (the slow log's `seeked`)
    this.slowPrevFilm = frame
    if (filmTick) this.filmTickCount.ticks++
    else this.filmTickCount.skipped++
    if (filmJump && !filmTick) this.filmTick.lastFrame = frame
    // A non-ticked jump still moves the memory: the pose below places the film at `frame` at the
    // display rate (held pose, effects held from the last tick), so "what the screen shows" is
    // `frame` and the next jump is measured from it. The pose itself is gated, the memory is not.
    this.lastFrame = frame
    this.lastFrameMetered = false
    // The casters' build budget is per rendered frame; on a frame the exposure meter will draw,
    // the grenade warm-ups wait a frame (each costs ~5-6 ms; together they missed 60).
    // `exposureFreeze` (perfToggles3d): the meter draws nothing, so no warm-up waits for it.
    SurfaceCaster.beginFrame(this.lighting.autoExposureActive && this.autoExposure !== null && !exposureFreezeOn() && this.autoExposure.due(filmTick))
    this.syncScriptPov()
    if (filmTick) this.animateGlow((frame * this.msPerFrame) / 1000)
    let status: PovStatus = 'none'
    const p = this.profile
    let t = performance.now(); this.renderer.info.reset()
    this.lighting.applyLightTerms() // the light terms diagnostic (lightTerms3d), all 1 unless the lead sets them
    this.applyFilmLook(this.view === 'top' && this.top !== null)
    // On screen the highlight ceiling eases on the wall clock (a paused frame orbited still adapts).
    this.post.setExposureClock(t)
    const knobs = this.applyKnobs()
    // The layer view diagnostic (layerView3d): null unless the lead sets it, then nothing changes.
    const layerView = syncLayerView()
    if (layerView) this.applyLayerView(layerView)
    this.post.resetCosts()
    const shadowCost = this.lighting.split.cost
    shadowCost.calls = shadowCost.triangles = 0
    if (this.tracks) {
      // Places, and the poses of the players in view, at display rate; an unseen player's pose on ticks, at the half rate.
      this.placeAvatars(frame, true, { tick: filmTick, forced: forcedTick, moved: filmMoved })
      t = markStep(p, 0, t)
      this.syncScriptPov()
      status = this.cameraPlacement.placeCamera(frame)
      // Dead in first person, after the death camera's transition: the viewer's orbit turns the camera
      // about the death camera's center (`ReplayCamera3d.orbitDead` keeps the direction it leaves).
      const deathCenter = this.view === 'top' ? null : this.cameraPlacement.deathOrbitCenter()
      this.deathOrbiting = deathCenter !== null
      if (deathCenter) { this.orbit.target.copy(deathCenter); this.orbit.update() }
      this.placeHeroLights()
      this.placeScope(frame)
      this.arms?.place(this.camera, this.scopeView.weaponFov)
      // The charms swing on film time, from their weapons as placed now, before the draw's matrix walk.
      stepCharmSwings((frame * this.msPerFrame) / 1000, this.msPerFrame / 1000)
      this.retagTags() // tags must measure from the camera now placed, not the previous frame's
      t = markStep(p, 1, t)
      // Effects stay at display rate: their update reads the camera (the effects' camera-distance input,
      // the level effects' frustum cull, the pad navpoints docked in front of it, the 1st-person muzzle).
      // Plays far behind their age (after a seek) catch up within GEN_CATCH_UP_MS a frame
      // (`particleGenerators3d.beginGenCatchUp`); the export's frames and the first draw stay exact.
      beginGenCatchUp(GEN_CATCH_UP_MS)
      try { this.action?.update(frame) } finally { endGenCatchUp() }
    }
    const camCost = costStart()
    if (this.mode === 'free') {
      if (this.cameraPlacement.scripted()) {
        this.scriptedFreeCamera()
      } else {
        this.fly.step(this.camera, this.orbit.target, performance.now())
        this.orbit.update()
      }
    } else if (this.mode === 'orbit') this.orbitStep()
    if (camCost) costEnd(CAMERA_COST, camCost)
    t = markStep(p, 2, t)
    costFrameEnd()
    const top = this.view === 'top' ? this.top : null
    this.lighting.updateHazeLight(this.camera.position, performance.now())
    this.orbit.enabled = ((this.mode === 'free' && !this.cameraPlacement.scripted()) || this.mode === 'orbit' || this.deathOrbiting) && !top // the top-down view has its own gestures on the canvas
    // The one-frame draw census (`window.__it3dDrawCensus = true`, read by `theater.mjs draws`): off,
    // the single check below is the only cost and nothing is wrapped; on, this frame's draws are
    // recorded per (pass, group) and the result written to `window.__it3dDrawCensusResult`. The pass a
    // draw belongs to is the pass `post.gpu`'s enter/leave has open — the same boundary the meter uses.
    const finishDrawCensus = typeof window !== 'undefined' && window.__it3dDrawCensus === true
      ? armDrawCensusFrame(this.renderer, this.post.gpu, this.scene)
      : null
    // The one-frame multi-draw census (`window.__it3dMultiDrawCensus = true`, `multiDrawCensus3d`): the
    // batches' multi-draw entries per pass. Armed after the draw census and finished before it, so the
    // two wrappers unwind in order when both run.
    const finishMultiDrawCensus = typeof window !== 'undefined' && window.__it3dMultiDrawCensus === true
      ? armMultiDrawCensus(this.renderer, this.post.gpu, () => this.lastFrameMetered)
      : null
    // The GL stream capture (`window.__it3dDrawCapture = { frames: n }`, `drawCapture3d`): off, this
    // check is the only cost. Armed after the censuses and finished before them (wrappers unwind in order).
    const finishDrawCapture = typeof window !== 'undefined' && window.__it3dDrawCapture
      ? armDrawCaptureFrame(this.renderer, this.post.gpu)
      : null
    if (filmTick && !top) this.lighting.updateShadows(frame) // the dynamic shadow pass redraws on ticks only (it already no-ops on a repeated frame)
    this.placePadGlow(top !== null, (frame * this.msPerFrame) / 1000, frame)
    const conesVisible = !top && knobs.lightCones
    if (this.model?.lightCones) this.model.lightCones.root.visible = conesVisible
    if (this.layer?.lightCones) this.layer.lightCones.root.visible = conesVisible
    if (filmTick) this.poseMotion(frame) // the film-side pose family (map motion, forge props) runs on ticks
    if (filmTick) this.poseForgeProps(frame)
    if (!top) this.updateOcclusionCensus() // fills `occlusionHidden`; the hiding itself is `playerHide`, around the draw
    else {
      this.occlusionHidden.length = 0 // the top view tests nothing: no player is called hidden there
      this.playerQueries?.idle()
    }
    t = markStep(p, 3, t)
    const placedAt = performance.now()
    yield
    // The wait between the halves belongs to neither: no step, slow picture or record counts it.
    const waited = performance.now() - placedAt
    t += waited; slowAt += waited; renderAt += waited
    // The fog start plane's view depth follows the camera's FOV and aspect (depthFog3d).
    setFogStartView(this.camera.projectionMatrix)
    // Every program's uniform arrays upload only when their content changed (`arrayUniformCache3d`).
    coverArrayUniforms(this.renderer)
    // The GPU timers (frame and per-pass) only run while they are read (the meter shown, or the
    // lead's console forcing `window.__it3dPerfOn`, `perfMeasure3d`): off, neither timer issues a
    // single query this frame, the cost Jordan feels with the meter closed.
    const wantMeasure = perfMeasurementWanted()
    // Every other frame of the perspective view, the passes are timed one by one (`passGpuTimer3d`)
    // and the frame's timer rests: two timer queries cannot overlap.
    const timePasses = wantMeasure && !top && (this.frameCount++ & 1) === 1
    const passGpu = this.post.gpu
    passGpu.beginFrame(timePasses)
    if (wantMeasure && !timePasses) this.gpu.begin()
    const minimap = this.minimapCost
    minimap.calls = minimap.triangles = 0
    // The batches' own draw list (`mapCull3d`) serves the perspective view's scene pass, never the
    // top-down view or the orbit (both see the whole map: the test would be pure cost). The depth
    // pyramid test (`mapCullPyramid3d`) sets its flags for this frame's camera, before the draw.
    // Off while the clip export renders (`mapCullState.capturing`, `beginExport` .. `endExport`).
    mapCullState.enabled = mapCullWanted(this.mapCullKnob, !top && this.mode !== 'orbit')
    this.mapCullPyramid.frame(this.camera, mapCullState.enabled, this.lastFrame)
    if (top) top.draw({ composer: this.post.composer, players: this.topPlayers, dead: this.topDead, followed: this.topFollowed })
    else {
      this.top?.idle()
      const auto = this.lighting.autoExposureActive ? this.autoExposure : null
      // The exposure diagnostics (perfToggles3d's `exposureFreeze` / `exposureDiscard`): on, the
      // displayed exposure is held at the value captured on the first held frame (`exposureHold`);
      // freeze stops the meter, discard keeps it running and never shows its answer.
      const expFreeze = knobs.exposureFreeze
      const expDiscard = knobs.exposureDiscard
      // The players hidden from the main camera cost no draw in the main view's renders (the
      // exposure meter's and the composer's), their shadow and outline kept (`playerHide3d`).
      this.cutMap(() => withMatricesOnce(this.scene, () => this.playerHide.draw(this.hiddenRoots(), () => {
        // The game's auto exposure meters this frame's lighting-only image, then sets its exposure.
        // The meter draws at most every `METER_MS` of wall time, whatever the display rate; the
        // exposure easing below stays every frame on the wall clock (a paused frame orbited still adapts).
        if (auto) {
          passGpu.enter('autoExposure')
          // The sky is left out of the meter's draw; every other light given off is metered (autoExposure3d).
          // `exposureFreeze`: the meter does nothing at all (its pass timer then times nothing), and
          // `lastFrameMetered` stays false.
          if (!expFreeze) {
            const meterAt = performance.now()
            const draw = () => auto.meter(this.renderer, this.scene, this.camera, (on) => this.lighting.setLightingOnly(on), filmTick, meterAt, this.ciel)
            // Most frames only poll the last reading or wait for the next: hiding walks every player's
            // pieces and the map's hidden ones, so it is done for the frames that draw one.
            if (!auto.due(filmTick, meterAt)) draw()
            // `meterCull` (docs/FRAME-RATE.md section 0, Round 4): the meter's draw reads the
            // batches' culled list, this frame's camera's answer (the flags the main pass draws
            // from), instead of three's full one. The meter pass flag is up for this render alone
            // (`mapCull3d` `withMeterPass`: no after-pass hooks, the pyramid untouched).
            else this.meterDraw(this.meterCullKnob && mapCullState.enabled ? () => withMeterPass(() => withoutHidden(draw)) : draw)
            this.lastFrameMetered = auto.justMetered
          }
          passGpu.leave('autoExposure')
          // Held: the captured value is shown and `auto.exposure` is not called again; both knobs
          // off, today's path. The rule, its capture and its clear, live in `exposureHold`.
          const rule = exposureHold(expFreeze, expDiscard, this.exposureHoldValue, () => auto.exposure(performance.now(), frame * this.msPerFrame))
          this.exposureHoldValue = rule.held
          this.lighting.setAutoExposure(rule.show)
        }
        // After a seek the exposure waits for the new place's first meter: a paused view must not
        // rest (`IdleDraw`) before it lands, or it keeps the old place's exposure. An exposure knob
        // skips the wake too (a frozen view would otherwise never rest).
        if (auto?.awaitingMeter && !expFreeze && !expDiscard) window.__it3dWake?.()
        // The game's pvExposure for the programs that read it as a value (the Strongholds wall).
        viewPvExposure.value = auto ? auto.pvExposure : Number.NaN
        // The layer view's flat views draw at a fixed exposure; it and the lighting view draw without haze.
        if (layerView === 'albedo' || layerView === 'normals') this.renderer.toneMappingExposure = this.lighting.layerViewExposure()
        if (layerView && layerView !== 'fog') withoutHaze(this.scene, () => this.post.composer.render())
        else this.post.composer.render()
      }), knobs.fastWalk))
      const calls = this.renderer.info.render.calls
      const triangles = this.renderer.info.render.triangles
      if (knobs.minimap && this.top) {
        passGpu.enter('minimap')
        this.top.drawMinimap({ players: this.topPlayers, followed: this.mode === 'fp' || this.mode === 'tp' ? this.povXuid : null })
        passGpu.leave('minimap')
      }
      minimap.calls = this.renderer.info.render.calls - calls
      minimap.triangles = this.renderer.info.render.triangles - triangles
    }
    t = markStep(p, 4, t)
    this.drawLabels(top ? top.camera : this.camera, knobs)
    markStep(p, 5, t)
    this.gpu.end()
    passGpu.endFrame()
    finishDrawCapture?.()
    finishMultiDrawCensus?.()
    finishDrawCensus?.() // the census frame is over: restore renderBufferDirect, write the result, reset the flag
    this.notePassCosts(minimap, wantMeasure)
    // Unmeasured reads as unknown, not a stale last value: the smoothed timers keep ticking only
    // while queried, so a value from before the meter was hidden would otherwise linger.
    p.gpuMs = wantMeasure ? this.gpu.ms : null
    p.bloomGpuMs = wantMeasure && this.post.bloom ? passGpu.ms('bloom') ?? null : null
    p.calls = this.renderer.info.render.calls
    p.triangles = this.renderer.info.render.triangles
    p.geometries = this.renderer.info.memory.geometries
    p.textures = this.renderer.info.memory.textures
    p.pixelRatio = this.renderer.getPixelRatio()
    p.width = this.renderer.domElement.width
    p.height = this.renderer.domElement.height
    this.lastStatus = status
    if (recording) this.noteRecordedFrame(renderAt, filmTick, slowSeeked)
    this.noteSlowFrame(slowAt, slowGap, frame, filmTick, slowSeeked)
    return status
  }

  /**
   * drawLabels places the name tags and markers for `camera` over the finished picture: drawn in it on the
   * draw thread (`labelPaint3d`), as HTML on the page's own thread and for what has no mark (the overview's
   * name plates, the analysis labels).
   */
  private drawLabels(camera: THREE.Camera, knobs: PerfToggles): void {
    this.labels.domElement.style.display = knobs.labels ? '' : 'none'
    if (!knobs.labels) return
    const painter = knobs.labelsInPicture ? this.labelPainter : null
    if (!painter) {
      this.labels.render(this.scene, camera)
      return
    }
    painter.begin(this.labelView())
    this.labels.render(this.scene, camera, { marks: this.markLabels(), paint: painter.paint })
    painter.end()
  }

  /** labelView: the drawing buffer and the label layer over it. */
  private labelView(): LabelView {
    const { width, height } = this.renderer.domElement
    const css = this.labels.getSize()
    return { width, height, cssWidth: css.width, cssHeight: css.height }
  }

  /** markLabels: every label the picture draws now, by its object. */
  private markLabels(): ReadonlyMap<THREE.Object3D, LabelMark3d> {
    const marks = this.labelMarks
    marks.clear()
    for (const m of this.action?.navMarks(true) ?? []) marks.set(m.obj, m)
    for (const a of this.avatars.values()) {
      const { look, ink } = a.tag.element.dataset
      if (a.tag.visible && look === 'game') marks.set(a.tag, tagMark(a.tag, a.name, ink || a.color, a.tagOpacity))
      const { obj, kind, color } = a.mark
      if (obj.visible && kind !== 'none') marks.set(obj, teamMarkMark(obj, kind, color))
    }
    return marks
  }

  /** prepareLabels makes, at load, every tile the match's labels need (`LabelPainter.prepare`), at the size they will be drawn. */
  private async prepareLabels(painter: LabelPainter): Promise<void> {
    const looks = await this.action?.labelLooks() ?? []
    for (const a of this.avatars.values()) looks.push(tagMark(a.tag, a.name, a.color, 1))
    this.applyPixelRatio(currentPerfToggles(this.knobs).pixelRatio)
    await painter.prepare(looks, this.labelView())
  }

  /**
   * noteRecordedFrame writes this frame's own numbers into the frame record's current row
   * (`frameRecord3d`): the whole `render` call from its first line (the readback landing included),
   * the raw steps, the meter and the film tick, the draws, a shader link, the drawing buffer. Called
   * only while the record runs; before `noteSlowFrame`, which moves the program count on.
   */
  private noteRecordedFrame(renderAt: number, filmTick: boolean, seeked: boolean): void {
    const r = frameRecorder
    const info = this.renderer.info
    r.set(RECORD_RENDER, performance.now() - renderAt)
    r.steps(this.profile.raw)
    r.set(RECORD_METERED, this.lastFrameMetered ? 1 : 0)
    r.set(RECORD_TICK, filmTick ? 1 : 0)
    r.set(RECORD_SEEKED, seeked ? 1 : 0)
    r.set(RECORD_CALLS, info.render.calls)
    r.set(RECORD_TRIS, info.render.triangles)
    r.set(RECORD_NEW_PROGRAMS, (info.programs?.length ?? 0) - this.slowPrevPrograms)
    r.set(RECORD_BUF_W, this.renderer.domElement.width)
    r.set(RECORD_BUF_H, this.renderer.domElement.height)
  }

  /** The facts the frame record keeps from its start (`frameRecord3d`): the drawing buffer, the composer's targets, the adapter. */
  private frameRecordMeta(): Record<string, unknown> {
    const gl = this.renderer.getContext()
    const dbg = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null
    const target = (t: THREE.WebGLRenderTarget | null | undefined) => (t ? { w: t.width, h: t.height, samples: t.samples, type: t.texture.type } : null)
    const composer = this.post.composer as unknown as { renderTarget1?: THREE.WebGLRenderTarget; renderTarget2?: THREE.WebGLRenderTarget }
    const canvases = typeof document === 'undefined' ? [] : Array.from(document.querySelectorAll('canvas'), (c) => ({
      w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight, label: c.getAttribute('aria-label') ?? c.dataset.shieldScreen ?? c.className ?? '',
    }))
    return {
      adapter: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
      multiDraw: this.renderer.extensions.has('WEBGL_multi_draw'),
      timerQuery: this.renderer.extensions.has('EXT_disjoint_timer_query_webgl2'),
      pixelRatio: this.renderer.getPixelRatio(),
      devicePixelRatio: typeof window === 'undefined' ? null : window.devicePixelRatio,
      drawingBuffer: { w: gl.drawingBufferWidth, h: gl.drawingBufferHeight },
      canvas: { w: this.renderer.domElement.width, h: this.renderer.domElement.height, cssW: this.renderer.domElement.clientWidth, cssH: this.renderer.domElement.clientHeight },
      composerTargets: [target(composer.renderTarget1), target(composer.renderTarget2)],
      canvases,
      view: this.view,
      mode: this.mode,
      // The followed player's xuid (null on the free camera): a window's draw load depends on whose
      // view it is, and a control run is matched to its baseline only by the same follow.
      follow: this.povXuid,
      perfOn: perfMeasurementWanted(),
      toggles: typeof window === 'undefined' ? null : { ...window.__it3dPerfToggles },
      userAgent: typeof navigator === 'undefined' ? null : navigator.userAgent,
    }
  }

  /** The view key's exposure step, held with hysteresis (`viewKey`). */
  private readonly exposureStep = new ExposureStep()

  /**
   * viewKey: what the last drawn picture depends on beyond the film frame (the screen's IdleDraw
   * compares it frame to frame): the drawing camera's world and projection, the canvas size, the
   * view, the mode and the tone exposure (the auto exposure's wall-clock easing, in 1/256-stop
   * steps held with hysteresis: `ExposureStep`, its reading of a still picture jitters below a step).
   */
  viewKey(out: number[] = []): number[] {
    const camera = this.view === 'top' && this.top ? this.top.camera : this.camera
    out.length = 0
    for (const v of camera.matrixWorld.elements) out.push(v)
    for (const v of camera.projectionMatrix.elements) out.push(v)
    out.push(this.renderer.domElement.width, this.renderer.domElement.height, this.exposureStep.key(this.renderer.toneMappingExposure), this.view === 'top' ? 1 : 0, VIEW_MODES.indexOf(this.mode))
    return out
  }

  /** noteRest: the screen skipped frames while resting; the next frame's gap is not a slow frame. */
  noteRest(): void {
    this.slowPrevAt = 0
  }

  /**
   * noteSlowFrame logs this frame into the slow-frame ring (`slowFrames3d`): the whole call's time
   * and the gap to the previous call, the raw step times, and what the frame already knows (the
   * film tick, the meter, the programs and textures now and gained, the film frame, the calls).
   * The pass CPU times are the `post`'s own per-frame readings. No GL query is added here.
   */
  private noteSlowFrame(at: number, gap: number, film: number, filmTick: boolean, seeked: boolean): void {
    const info = this.renderer.info
    const p = this.profile
    const scratch = this.slowPassScratch
    // In PASS_COST_NAMES's order; the passes the post does not time (autoExposure, shadow, minimap) read 0.
    for (let i = 0; i < scratch.length; i++) scratch[i] = (this.post.passMs as Record<string, number>)[PASS_COST_NAMES[i]] ?? 0
    this.slowFrames.record({
      at,
      ms: performance.now() - at,
      gap,
      steps: p.raw,
      passes: scratch,
      tick: filmTick,
      metered: this.lastFrameMetered,
      programs: info.programs?.length ?? 0,
      newPrograms: (info.programs?.length ?? 0) - this.slowPrevPrograms,
      textures: info.memory.textures,
      newTextures: info.memory.textures - this.slowPrevTextures,
      calls: info.render.calls,
      film,
      seeked,
    })
    this.slowPrevPrograms = info.programs?.length ?? 0
    this.slowPrevTextures = info.memory.textures
  }

  /**
   * applyLayerView switches, for this frame only, the passes a layer view leaves out (layerView3d):
   * `applyKnobs` and `applyLightTerms` set them back at the next frame. The flat views (albedo,
   * normals) drop the occlusion, bloom, volumetric march and atmosphere; the lighting view the
   * volumetric march and atmosphere; the fog view the occlusion.
   */
  private applyLayerView(view: LayerView): void {
    const flat = view === 'albedo' || view === 'normals'
    if (flat || view === 'fog') this.post.gtao.enabled = false
    if (flat && this.post.bloom) this.post.bloom.enabled = false
    if (view !== 'fog') {
      if (this.post.volumetric) this.post.volumetric.enabled = false
      LIGHT_TERM_UNIFORMS.uTermFog.value = 0
    }
  }

  /**
   * applyKnobs reads the console's knobs (perfToggles3d) and applies them: passes, layers, shadow
   * updates, pixel ratio. At their defaults the view draws as it always does.
   */
  private applyKnobs(): PerfToggles {
    const k = currentPerfToggles(this.knobs)
    // The opaque draws grouped by program (`opaqueSort3d`): off, three's own painter order, so the
    // lead can A/B the program switches per frame (the draw census counts them).
    if (k.programSort !== this.programSortApplied) {
      this.programSortApplied = k.programSort
      this.renderer.setOpaqueSort(k.programSort ? this.programSortOrder : painterSortStable)
    }
    // The level's Cubemap Volumes per pixel and the game's Fresnel (a uniform switch, probeAtlas3d).
    this.lighting.setProbeVolumes(k.probeVolumes)
    // The map's shading terms (mapTerms3d): two shared uniforms written in place, no program change.
    setMapTerms(k)
    // The baked probe read's hardware filter, only where the bound atlas filters linearly (bakedLightShader).
    const hwProbe = resolveHwProbe(k.bakedHwProbe, this.floatLinear)
    if (typeof window !== 'undefined') window.__it3dBakedHwProbe = hwProbe
    // Transparent double-sided materials drawn in one pass (`singlePass3d`), swept at a slow cadence.
    if (k.singlePass !== this.singlePassOn || ++this.singlePassFrames >= SINGLE_PASS_SWEEP_FRAMES) {
      sweepSinglePass(this.scene, k.singlePass, this.mapRoots())
      this.singlePassOn = k.singlePass
      this.singlePassFrames = 0
    }
    const fx = k.postFx
    this.knobOutline = fx && k.outline
    this.applyOutline()
    this.post.gtao.enabled = fx && k.ao && this.lookOcclusion
    // The after-occlusion pass draws the particles whatever the occlusion does; it rides the
    // post-fx switch alone (off, the scene pass draws them itself, straight to the screen).
    this.post.afterAo.enabled = fx
    // The TAA (dev toggle `window.__it3dTaa`) rides the post-fx switch: off, nothing resolves.
    this.post.taa.enabled = fx
    if (this.post.volumetric) this.post.volumetric.enabled = fx && k.volumetric
    if (this.post.bloom) this.post.bloom.enabled = fx && k.bloom
    if (this.post.dof) this.post.dof.enabled = fx
    this.post.output.enabled = fx
    this.post.grade.enabled = fx
    if (this.post.filmPass) this.post.filmPass.enabled = fx
    this.post.smaa.enabled = fx && k.smaa
    this.lighting.shadowUpdates = k.shadows
    this.lighting.split.split = k.shadowSplit
    batchCulling.fog = k.fogCull
    this.mapCullKnob = k.mapCull
    flatDrawState.on = k.flatDraw
    depthOnceState.on = k.depthOnce
    flatDrawState.verify = k.flatDrawVerify
    this.meterCullKnob = k.meterCull
    if (this.model && this.model.root.visible !== k.map) { this.model.root.visible = k.map; this.lighting.invalidateStaticShadows() }
    if (this.layer && this.layer.root.visible !== k.variant) { this.layer.root.visible = k.variant; this.lighting.invalidateStaticShadows() }
    if (k.backFaces !== this.backFacesShown) {
      this.backFacesShown = k.backFaces
      for (const o of this.backFaces) o.visible = k.backFaces
    }
    if (k.depthPrepass !== this.depthPrepassShown) {
      this.depthPrepassShown = k.depthPrepass
      for (const o of this.depthPrepass) o.visible = k.depthPrepass
    }
    setLiveUploads(k.liveUploads)
    this.applyPixelRatio(k.pixelRatio)
    return k
  }

  /**
   * applyPixelRatio sets the drawing buffer's density. Compared with the renderer's own ratio each
   * frame: a move to a monitor of another display scale changes devicePixelRatio, and the view then
   * draws at that monitor's density. The drawer's Resolution setting then caps the result to its
   * height, composing with the knob rather than overriding it (`resolutionPixelRatio`, never raises
   * the ratio).
   */
  private applyPixelRatio(knob: number | null): void {
    const screenRatio = screenPixelRatio(knob, window.devicePixelRatio)
    const cssHeight = (this.cssH >= 0 ? this.cssH : this.renderer.domElement.clientHeight) || this.renderer.domElement.height
    const ratio = resolutionPixelRatio(cssHeight, screenRatio, this.resolutionCapHeight)
    if (ratio === this.renderer.getPixelRatio()) return
    this.renderer.setPixelRatio(ratio)
    // The composer follows the buffer's whole size, never CSS size x ratio (`sizeComposerToBuffer`).
    const css = this.renderer.getSize(this.ratioCssSize)
    sizeComposerToBuffer(this.post.composer, css.x, css.y, ratio)
  }

  /** findBackFaces lists the back-face and depth prepass meshes under the map and layer roots, shown as their knobs say. */
  private findBackFaces(): void {
    this.backFaces = []
    this.depthPrepass = []
    for (const root of this.mapRoots()) {
      root.traverse((o) => {
        if (o.name === BACK_FACE_NAME && !drawnBy(o)) this.backFaces.push(o)
        else if (o.name === DEPTH_PREPASS_NAME) this.depthPrepass.push(o)
      })
    }
    this.backFaceMaterials = [...new Set(this.backFaces.flatMap((o) => (o as THREE.Mesh).material))]
    for (const o of this.backFaces) o.visible = this.backFacesShown
    for (const o of this.depthPrepass) o.visible = this.depthPrepassShown
  }

  /**
   * meterDraw runs a draw of the exposure meter without what does not move its answer: the other players
   * (`meterRoots`), the pickups' outline hulls and the backs of the map's surfaces (seen only through its
   * gaps). The last two were 42 of 181 draws and 7.5 of 17 million triangles in a Live Fire fight, and left
   * the metered target within 0.0002 stops at six moments of it (2026-12-22).
   */
  private meterDraw(draw: () => void): void {
    this.meterHide.draw(this.meterRoots(), () => withoutMaterials(pickupHullMaterials(), () => withoutMaterials(this.backFaceMaterials, draw)))
  }

  /**
   * meterRoots: the players the exposure meter leaves out (see `meterHide`): every live player but
   * the one followed in first person, whose arms and weapon fill the view. Those already hidden by
   * `hiddenRoots` are off the meter's layers already; visiting them again moves nothing.
   */
  private meterRoots(): readonly THREE.Object3D[] {
    const out = this.meterRootList
    out.length = 0
    if (typeof window !== 'undefined' && (window as { __it3dMeterPlayers?: unknown }).__it3dMeterPlayers === true) return out
    const self = this.mode === 'fp' ? this.povXuid : null
    for (const [xuid, a] of this.avatars) if (xuid !== self) out.push(a.group)
    return out
  }

  /**
   * meterCompare — the `window.__it3dMeterCompare()` keep gate (docs/FRAME-RATE.md section 0, Round
   * 4's `meterCull` knob): meters the current view twice, synchronously, with the meter's blocking
   * read (`AutoExposure3d.debugMeter`): once from three's full draw list and once with the batches'
   * culled list (`withMeterPass`, the cull enabled whatever the knob says, given back after). The
   * meter's own state is untouched: no target pushed, `lastMeterMs` unmoved, any read in flight
   * undisturbed. The answer: the two targets in stops, their difference, and the largest
   * |log2(culled / full)| over the 11 x 7 regions' mean metered light (`meterRegionMeans`; a region
   * with no metered light in either reading carries no ratio and is skipped). Null: no auto exposure.
   */
  private meterCompare(): { fullStops: number | null; culledStops: number | null; targetDiffStops: number | null; regionMaxDiffStops: number; regions: number } | null {
    const auto = this.lighting.autoExposureActive ? this.autoExposure : null
    if (!auto) return null
    const meter = (): { stops: number | null; lum: Float32Array } | undefined => {
      let out: { stops: number | null; lum: Float32Array } | undefined
      // The players hidden from the meter leave the draw, as on the screen's frame.
      this.meterDraw(() => { out = auto.debugMeter(this.renderer, this.scene, this.camera, (on) => this.lighting.setLightingOnly(on), this.ciel) })
      return out
    }
    const full = meter()
    const wasEnabled = mapCullState.enabled
    mapCullState.enabled = true // the gate's question: what enabling the swap does to the meter's answer
    let culled: { stops: number | null; lum: Float32Array } | undefined
    try {
      culled = withMeterPass(() => withoutHidden(meter))
    } finally {
      mapCullState.enabled = wasEnabled
    }
    let regionMaxDiffStops = 0
    let regions = 0
    if (full && culled) {
      const a = meterRegionMeans(full.lum, METER_W, METER_H)
      const b = meterRegionMeans(culled.lum, METER_W, METER_H)
      regions = a.length
      for (let r = 0; r < regions; r++) {
        const litA = a[r] > 0
        const litB = b[r] > 0
        if (!litA && !litB) continue // no metered light in either: no ratio
        // Light in one reading only (the cull dropped all a region meters, or added some): an
        // unbounded difference, so the gate fails on it rather than skipping it.
        const d = litA && litB ? Math.abs(Math.log2(b[r] / a[r])) : Number.POSITIVE_INFINITY
        if (!Number.isNaN(d) && d > regionMaxDiffStops) regionMaxDiffStops = d
      }
    }
    const fullStops = full?.stops ?? null
    const culledStops = culled?.stops ?? null
    return { fullStops, culledStops, targetDiffStops: fullStops !== null && culledStops !== null ? Math.abs(culledStops - fullStops) : null, regionMaxDiffStops, regions }
  }

  /**
   * hiddenRoots: the roots of this frame's players hidden from the main camera (`occlusionHidden`).
   * Debug: `window.__it3dHideAll === true` hides every player but the one followed in first person,
   * to see on screen that hidden players cost no main-pass draw while their shadow and outline stay.
   */
  private hiddenRoots(): readonly THREE.Object3D[] {
    const out = this.hiddenRootList
    out.length = 0
    if (typeof window !== 'undefined' && (window as { __it3dHideAll?: unknown }).__it3dHideAll === true) {
      const self = this.mode === 'fp' ? this.povXuid : null
      for (const [xuid, a] of this.avatars) if (xuid !== self) out.push(a.group)
      return out
    }
    // `window.__it3dOcclusionMeasureOnly === true`: the test runs and publishes, nothing is hidden
    // (the same launch with and without the hiding, to compare).
    if (typeof window !== 'undefined' && (window as { __it3dOcclusionMeasureOnly?: unknown }).__it3dOcclusionMeasureOnly === true) return out
    const hidden = this.occlusionHidden
    for (let i = 0; i < hidden.length; i++) out.push(hidden[i].group)
    return out
  }

  /**
   * notePassCosts copies what each pass drew this frame into the profile (the shadow updates out
   * of the scene pass). `wantMeasure` false: each pass's GPU time reads as unknown instead of a
   * stale figure from before the meter was hidden (`passGpuTimer3d.forget`; draw counts are cheap,
   * `renderer.info` only, and stay accurate either way).
   */
  private notePassCosts(minimap: { calls: number; triangles: number }, wantMeasure: boolean): void {
    const passes = this.profile.passes
    const shadow = this.lighting.split.cost
    for (const name of PASS_NAMES) {
      const cost = this.post.costs[name]
      const out = passes[name]
      out.calls = cost.calls - (name === 'scene' ? shadow.calls : 0)
      out.triangles = cost.triangles - (name === 'scene' ? shadow.triangles : 0)
    }
    passes.shadow.calls = shadow.calls
    passes.shadow.triangles = shadow.triangles
    passes.minimap.calls = minimap.calls
    passes.minimap.triangles = minimap.triangles
    if (wantMeasure) this.post.gpu.fill(passes)
    else for (const name of PASS_COST_NAMES) { this.post.gpu.forget(name); passes[name].gpuMs = undefined }
  }

  beginExport(setup: Export3dSetup): void {
    const alreadyHeld = this.exportScene.held !== null
    this.exportScene.beginExport(setup)
    if (!alreadyHeld && this.exportScene.held && this.povRestore) {
      this.exportScene.held.mode = this.povRestore.mode
      this.exportScene.held.pov = this.povRestore.xuid
    }
    // The export applied its own camera mode, so a segment applied on screen no longer is: forget
    // it, and the first export frame inside a segment enters it again.
    if (!alreadyHeld && this.exportScene.held) {
      this.povRestore = null
      this.cameraPlacement.povSegment = null
    }
    // The export's frames are recomputed at fixed times: the hidden-map culling's late answers are
    // wrong there, so every placed object draws until `endExport` (the export's `finally`).
    beginMapCullCapture()
  }
  /**
   * hudLight: the HUD's additive light for `source` (`hudLight3d`), added over the view in linear
   * light: `canvas` holds it (sRGB-encoded, premultiplied) laid over the box of `over` (the HUD
   * canvas it belongs to), at `gain` (the HUD Opacity); a null canvas clears it. `cover`: the source's
   * covering layer, laid on the scene under its light in the same pass (the sight screen composited as
   * the game's UI surface, `paintReticleScreen`'s `inOrder`); null: none. A resting view is woken to
   * draw the change. `linear`: `canvas` is a float16 layer of premultiplied linear light placed there
   * in `over`'s device pixels (the `scopeLinear` knob, `HudLightPass.set`'s linear mode).
   */
  hudLight(source: HudLightSource, canvas: HTMLCanvasElement | null, over: Element | null, gain: number, cover: HTMLCanvasElement | null = null, linear: LinearPlacement | null = null): void {
    const gl = this.renderer.domElement
    const rect = canvas && over ? uvRectOf(over.getBoundingClientRect(), containedBox(gl.getBoundingClientRect(), gl.width, gl.height)) : null
    const lightRect = rect && canvas && linear ? lightRectOf(rect, linear.x, linear.y, linear.viewW, linear.viewH, canvas.width, canvas.height) : null
    if (canvas && over) this.hudLightArgs.set(source, { canvas, over, gain, cover, linear })
    else this.hudLightArgs.delete(source)
    const was = this.post.hudLight.active
    this.post.hudLight.set(source, canvas, rect, gain, cover, lightRect)
    if (was || this.post.hudLight.active) window.__it3dWake?.()
  }
  /** hudLightBitmap: `hudLight` on the draw thread, from the page's copies of the canvases, their box already read there. */
  hudLightBitmap(light: HudLightWire): void {
    this.post.hudLight.setBitmap(light.source, light.light, light.cover, light.rect, light.gain)
  }
  /**
   * hudLightSurface: `source`'s whole UI surface as a GPU-made texture of this renderer's own
   * context (`HudLightPass.setSurface`; shieldSurfaceGpu.ts), laid over the whole view at `gain`; a
   * null texture clears the slot. Unlike `hudLight`, there is no canvas and no cover layer: the
   * surface already carries its own coverage (alpha).
   */
  hudLightSurface(source: HudLightSource, texture: THREE.Texture | null, over: Element | null, gain: number): void {
    const gl = this.renderer.domElement
    const rect = texture && over ? uvRectOf(over.getBoundingClientRect(), containedBox(gl.getBoundingClientRect(), gl.width, gl.height)) : null
    // A resize re-lays the canvas slots from their kept arguments: a surface slot has none.
    this.hudLightArgs.delete(source)
    const was = this.post.hudLight.active
    this.post.hudLight.setSurface(source, texture, rect, gain)
    if (was || this.post.hudLight.active) window.__it3dWake?.()
  }
  /**
   * shieldSurface: the shield screen composed on this renderer's own context (`composeShieldSurface`)
   * through `warp`, the screen's served warp the caller (`ShieldScreen3d`, on the page) passes with
   * the layers; null when it cannot draw there.
   */
  shieldSurface(region: CanvasRegion, k: number, layers: readonly ShieldSurfaceLayer[], bloom: ShieldSurfaceBloom | null, images: Images, warp: HudWarp, viewW: number, viewH: number): THREE.Texture | null {
    if (!shieldSurfaceCapable(this.renderer)) return null
    return composeShieldSurface(this.renderer, region, k, layers, bloom, images, warp, viewW, viewH)
  }
  /**
   * warmShieldSurface: the `shieldSurface` knob's GPU materials (`shieldSurfaceGpu.ts`'s quad,
   * extra, warp and bloom RawShaderMaterials), compiled and drawn once into a tiny target before
   * the match shows, whether or not the knob is on (CLAUDE.md "Anything new that draws"; the same
   * rule `shieldLightGpu.warmShieldLightGpu` follows for the canvas path). Called from the HUD
   * warm-up (`Replay3DView.tsx`, beside `warmSightScreens`).
   */
  warmShieldSurface(): void {
    const L: Level = { w: 2, h: 2, px: new Float32Array(16).fill(1) }
    const q: ShieldLightQuad = { bitmap: 'warm', m: [1, 0, 0, 1, 0, 0], w: 4, h: 4, flipX: false, flipY: false, tint: [1, 1, 1], opacity: 1 }
    const p: Prepared = { q, L, ia: 1, ib: 0, ic: 0, id: 1, op: 1 }
    const at = { x: 0, y: 0, w: 4, h: 4 }
    const quads: GpuLightQuad[] = [{ p, clips: [p], xs: 0, xe: 4, ys: 0, ye: 4, cover: true }]
    const accumulated = drawShieldQuadsThree(this.renderer, at, 1, 4, 4, quads)
    if (!accumulated) return
    const extras: ShieldSurfaceExtra[] = [{ at, w: 1, h: 1, rgb: new Float32Array(3) }]
    if (typeof document !== 'undefined') {
      const src = document.createElement('canvas')
      src.width = 8; src.height = 4
      const c = src.getContext('2d')
      if (c) { c.fillStyle = '#4cf'; c.fillRect(0, 0, 8, 4) }
      const bloom = bloomShieldLightThree(this.renderer, () => src, 2, 0.1, 0.8, src, 'warm')
      if (bloom) extras.push({ at, w: bloom.w, h: bloom.h, texture: bloom.texture })
    }
    drawShieldExtrasThree(this.renderer, accumulated, at, 1, 4, 4, extras)
    const gl = this.renderer.domElement
    const viewW = Math.max(1, gl.clientWidth), viewH = Math.max(1, gl.clientHeight)
    // The shield screen's served warp: on the page from the HUD set's file, on the draw thread from
    // the page's `hudWarps` message (`DrawClient`). Before it arrives the warp step waits; the shield
    // screen draws nothing without it either.
    const warp = servedHudWarp(HUD_WARP_SHIELD_NAME, viewW, viewH)
    if (warp) warpShieldSurfaceThree(this.renderer, accumulated, at, 4, 4, warp, viewW, viewH)
    warmShieldSurfaceSource(this.renderer)
  }
  redReticle(frame: number, allegiance: Pick<FilmAllegiance, 'ofXuid'>, held: HeldWeapon | null): boolean {
    if (this.mode !== 'fp') return false
    const surfaces = this.groundSurfaces()
    // The ground holds these same surfaces (`setPickables` follows `groundSurfaces`): its early-stop cast.
    const ground = this.ground && this.ground.surfaces() === surfaces ? this.ground : null
    return readRedReticle({ tracks: this.tracks, frame, xuid: this.povXuid, camera: this.camera, drop: this.originAboveFloor, allegiance, surfaces, raycaster: this.raycaster, riderAt: (xuid, f) => this.action?.riderAt(xuid, f) ?? null, range: held ? this.weaponModels?.reticleRange(held.weaponId, held.zoomLevel) ?? null : null, occluded: ground ? (from, dir, far) => ground.occluded(from, dir, far) : undefined })
  }
  exportFrame(frame: number, subframes?: readonly ExportSubframe3d[]): HTMLCanvasElement {
    return subframes ? this.exportScene.exportFrame(frame, subframes) : this.exportScene.exportFrame(frame)
  }
  exportTags(): readonly ExportTag3d[] { return this.exportScene.exportTags() }
  /** The navpoint markers (pads, objectives, pings) of the last exported frame, projected. */
  exportNavMarks(): readonly ExportNavMark3d[] { return this.exportScene.exportNavMarks() }
  exportPicture(picture: ExportPicture3d): void { this.exportScene.exportPicture(picture) }
  /**
   * exportAids: the aids choice of the export under way, set before its first frame (`framePainter`
   * of `useReplayExport`). A clean export draws no analysis aid unless its camera script names aids
   * in its `aids` field; the stored settings are never touched, the choice only changes the value
   * `exportAidsNow` hands the inputs getter during the export. `endExport` ends the choice.
   */
  exportAids(clean: boolean, scriptAids: Partial<Aids3d> | null): void {
    this.exportAidChoice = clean ? { clean, scriptAids } : null
  }
  /**
   * exportAidsNow: the aids the inputs getter gives the layers right now; null when no export runs
   * (the getter then passes the stored aids through unchanged). Never reads the action context's own
   * inputs: the getter calls this from inside `ctx.inputs()`, and the stored aids come in as the
   * argument.
   */
  exportAidsNow(stored: Aids3d): Aids3d | null {
    const choice = this.exportAidChoice
    if (!choice) return null
    return resolveExportAids(stored, choice.clean, choice.scriptAids)
  }
  /** Every image the navpoint markers may paint (preloaded before an export's first frame). */
  exportNavMarkFiles(): string[] { return this.action?.navMarkFiles() ?? [] }
  /** The camera the last exported frame was taken from (a motion-blurred frame's: its center subframe's). */
  exportCamera(): ExportCamera3d { return this.exportScene.exportCamera() ?? this.readCamera() }
  /** The last exported frame's exposure record: clipped share and highlight ceiling. */
  exportExposure(): ExportExposure3d | null { return this.exportScene.exportExposure() }
  /** readCamera: the camera as posed now, in world coordinates. */
  private readCamera(): ExportCamera3d {
    // three.js is y up with world y on -z (`toThree`): back to world [x, y, z] = [a, -c, b].
    const w = (v: { x: number; y: number; z: number }): [number, number, number] => [v.x, -v.z, v.y]
    const d = this.camera.getWorldDirection(new THREE.Vector3())
    const t = this.cameraPlacement.lastScriptPose?.target
    const target = t ? new THREE.Vector3(t[0], t[1], t[2]) : null
    return {
      pos: w(this.camera.position),
      dir: w(d),
      fov: this.camera.fov,
      target: t ? w({ x: t[0], y: t[1], z: t[2] }) : null,
      sightBlockedAt: target ? this.sightBlockedAt(target, d) : null,
      nearCover: target ? this.nearCover(target, d) : null,
    }
  }

  /**
   * withSightCast runs `measure` with a first-hit cast against the ground surfaces (the map's,
   * then the posed layer's), the shared raycaster's state saved and restored around it; null
   * without surfaces.
   */
  withGameSightCast<T>(measure: (cast: SightCast) => T): T | null {
    return this.withSightCast((cast) => measure((origin, dir, near, far) =>
      cast(toThree(...origin), toThree(...dir), near, far)))
  }

  /**
   * particleCast: the first ground surface (the map's, then the posed layer's) along the unit `dir`
   * from `from` within `length` (world units), its point and its world unit normal; null when there
   * is none. `triangle`, when given, receives the hit triangle's world vertices (a colliding
   * particle's plane test re-tests that one triangle, grown by the collision radius). The
   * colliding particle generators' stand-in for the game's depth-buffer test (particleGenerators3d
   * genCollide), through a SurfaceCaster kept per surface set (hundreds of short rays a frame).
   */
  private particleCast(from: THREE.Vector3, dir: THREE.Vector3, length: number, sight = false, triangle: THREE.Triangle | null = null): SurfaceHit | null {
    if (!(length > 0)) return null
    return this.surfaceCaster().cast(from, dir, length, sight, triangle)
  }

  /**
   * framingCaster: the caster the orbit camera keeps in front of: the ground surfaces, the decor and
   * the glass (a camera framed through a skylight or a window sees the event behind the pane).
   * Particles keep `surfaceCaster` (they pass no glass in it today).
   */
  private framingCaster(): SurfaceCaster {
    const a = this.model ?? null
    const b = this.layer ?? null
    if (!this.framing || this.framing.a !== a || this.framing.b !== b) {
      this.framing?.caster.dispose() // its worker would keep the old surfaces alive (SurfaceCaster.dispose)
      this.framing = { a, b, caster: new SurfaceCaster([a, b].flatMap((m) => (m ? [...m.pickables, ...m.decor, ...m.glass] : []))) }
    }
    return this.framing.caster
  }

  /** surfaceCaster: the caster of the current surface set (the map's, then the posed layer's). */
  private surfaceCaster(): SurfaceCaster {
    const a = this.model?.pickables ?? null
    const b = this.layer?.pickables ?? null
    if (!this.caster || this.caster.a !== a || this.caster.b !== b) {
      this.caster?.caster.dispose() // its worker would keep the old surfaces alive (SurfaceCaster.dispose)
      this.caster = { a, b, caster: new SurfaceCaster([...(a ?? []), ...(b ?? [])]) }
      // Its worker gets the surfaces (sliced off the frames): the warm-ups and builds gather there.
      this.caster.caster.shareWorld()
      if (typeof window !== 'undefined') (window as { __it3dCasterStats?: unknown }).__it3dCasterStats = this.caster.caster.stats
    }
    return this.caster.caster
  }

  /**
   * floorCast: the drop measurement's downward cast (`measureOriginAboveFloor`) through the surface
   * caster's sight cast (each mesh's box against the short segment, then its own tree within the
   * segment, either face), instanced surfaces by the raycaster. Raycast over every ground surface,
   * a player's first follow allocated 2 GB in the trees and ran 3.1 s of script (05dfe4e9 on nit32,
   * `theater.mjs heap`, 2026-12-01). Null without surfaces.
   */
  private floorCast(): FloorCast | null {
    const surfaces = this.groundSurfaces()
    if (surfaces.length === 0) return null
    const caster = this.surfaceCaster()
    const instanced = raycasterFloorCast(surfaces.filter((m) => (m as THREE.InstancedMesh).isInstancedMesh), this.raycaster)
    const down = new THREE.Vector3(0, -1, 0)
    return (from, length) => {
      const hit = caster.cast(from, down, length, true)
      const y = hit ? hit.point.y : null
      const other = instanced ? instanced(from, length) : null
      return y === null ? other : other === null ? y : Math.max(y, other)
    }
  }

  /**
   * withSightCast: the director's and the camera tools' first-hit cast (distance along the unit
   * `dir` from `o`, between `near` and `far`). The plain surfaces go through the surface caster's
   * sight ray (its cubes where listed, else each mesh's box against the segment, then that mesh's
   * own tree, either face; it lists within its budget share and builds only on the worker), as
   * `floorCast` does; only the instanced surfaces, which the caster
   * leaves out, go through the raycaster. Raycasting every ground surface per cast was most of the
   * director's 20 s per match (2 to 7 fps meanwhile, 2026-11-25; INFERRED from the cast counts,
   * ad/replan 2026-12-02).
   */
  private withSightCast<T>(measure: (cast: SightCast) => T): T | null {
    const surfaces = this.groundSurfaces()
    if (surfaces.length === 0) return null
    const caster = this.surfaceCaster()
    const instanced = surfaces.filter((m) => (m as THREE.InstancedMesh).isInstancedMesh)
    const rc = this.raycaster
    const saved = { far: rc.far, near: rc.near, first: rc.firstHitOnly }
    const origin = new THREE.Vector3()
    const dir = new THREE.Vector3()
    const start = new THREE.Vector3()
    try {
      rc.firstHitOnly = true
      return measure((o, d, near, far) => {
        origin.set(o[0], o[1], o[2])
        dir.set(d[0], d[1], d[2])
        start.copy(origin).addScaledVector(dir, near)
        const hit = caster.cast(start, dir, far - near, true)
        let best = hit ? near + hit.point.distanceTo(start) : null
        if (instanced.length) {
          rc.near = near
          rc.far = best ?? far
          rc.set(origin, dir)
          const other = rc.intersectObjects(instanced, false)[0]
          if (other && (best === null || other.distance < best)) best = other.distance
        }
        return best
      })
    } finally {
      rc.far = saved.far
      rc.near = saved.near
      rc.firstHitOnly = saved.first
    }
  }

  /**
   * cutMap runs `draw` (the 3D view's composer render, screen or export) with the map cut at the
   * playing script pose's `near`, or over a look's height (`cutAbove`; `mapCut3d`), from the camera as placed; the cut rests after it,
   * so no other draw (top-down view, minimap, probes) sees it.
   */
  private cutMap(draw: () => void): void {
    this.mapCut.during(this.camera, this.cameraPlacement.mapCutNear(), draw, this.mapAbove)
  }

  /**
   * sightNear: the depth (u, along the view axis) under which the map is not drawn: the playing
   * script pose's `near` (the map's cutaway), else the camera's own near plane.
   */
  private sightNear(): number {
    return this.cameraPlacement.mapCutNear() ?? this.camera.near
  }

  /**
   * The distance from the camera to the first MAP surface between it and `target` (world units),
   * or null when the line of sight is clear (`sightBlockOf`: cast both ways, hits nearer than the
   * map's cut (`sightNear`) ignored, so a cutaway through a wall is not flagged). `forward`: the
   * camera's unit view direction (three axes).
   */
  private sightBlockedAt(target: THREE.Vector3, forward: THREE.Vector3): number | null {
    const cam = this.camera.position
    const near = this.sightNear()
    return this.withSightCast((cast) =>
      sightBlockOf([cam.x, cam.y, cam.z], [target.x, target.y, target.z], near, [forward.x, forward.y, forward.z], cast),
    )
  }

  /**
   * The fraction of the frame covered by map geometry nearer than 35% of the camera-to-target
   * distance and beyond the map's cut (`sightNear`; `nearCoverOf`, a 12 x 7 grid of first-hit
   * rays through the frame); 0 without surfaces. `forward`: the camera's unit view direction
   * (three axes). `above` (three's y): the map over it is hidden and covers nothing.
   */
  private nearCover(target: THREE.Vector3, forward: THREE.Vector3, above: number | null = null): number {
    const camera = this.camera
    camera.updateMatrixWorld()
    const lookDistance = camera.position.distanceTo(target)
    const ndc = new THREE.Vector2()
    const ray = new THREE.Raycaster()
    const near = this.sightNear()
    return this.withSightCast((whole) => {
      const cast = above === null ? whole : castBelow(whole, above)
      return nearCoverOf(near, lookDistance, (x, y, minDepth, maxDepth) => {
        // The ray through the NDC point (a scratch raycaster: the shared one is the cast's), and
        // its cosine to the view axis to turn depths into distances along it.
        ray.setFromCamera(ndc.set(x, y), camera)
        const o = ray.ray.origin
        const d = ray.ray.direction
        const cos = Math.max(SIGHT_MIN_AXIS_COS, d.dot(forward))
        const hit = cast([o.x, o.y, o.z], [d.x, d.y, d.z], minDepth / cos, maxDepth / cos)
        return hit === null ? null : hit * cos
      })
    }) ?? 0
  }
  /**
   * Loads still in flight: one gate counts the weapon models, armor and rigs (cf. `loadGate3d`),
   * a held player's pose clip loads on its own (`poseClips`), and the weapon index's fields read on
   * their own (`indexReads`, the Shock Rifle's shot table among them). Resolves true on a timeout.
   */
  exportPendingLoads(): Promise<boolean> | null {
    const gate = this.weaponModels?.gate
    const modelWait = gate && gate.pending > 0 ? gate.idle(EXPORT_LOAD_WAIT_MS).then((r) => r.timedOut) : null
    const indexWait = indexReads.pending > 0 ? indexReads.idle(EXPORT_LOAD_WAIT_MS).then((r) => r.timedOut) : null
    const gateWait = modelWait && indexWait ? Promise.all([modelWait, indexWait]).then(([a, b]) => a || b) : modelWait ?? indexWait
    const poses = this.poseClips.pending()
    if (!poses) return gateWait
    const poseWait = Promise.race([
      poses.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), EXPORT_LOAD_WAIT_MS)),
    ])
    return gateWait ? Promise.all([gateWait, poseWait]).then(([a, b]) => a || b) : poseWait
  }
  endExport(): void {
    // The export's aids choice ends with it: the on-screen view is back to the stored aids, which
    // were never touched (the choice only ever changed the value the getter handed the layers).
    this.exportAidChoice = null
    if (this.exportScene.held) {
      this.povRestore = null
      this.cameraPlacement.povSegment = null
    }
    try {
      this.exportScene.endExport()
    } finally {
      // Culling resumes fresh: everything drawn until the pyramid's first answer after the export.
      endMapCullCapture()
    }
  }

  /** The published origin's height above the floor for `xuid` (`measureOriginAboveFloor`), measured once per player. */
  private originAboveFloorOf(xuid: string): number {
    if (!this.tracks) return 0
    let drop = this.povFloorDrops.get(xuid)
    if (drop === undefined) {
      drop = measureOriginAboveFloor(this.tracks.allPoints(xuid), this.floorCast())
      this.povFloorDrops.set(xuid, drop)
    }
    return drop
  }

  /** The export camera's sound listener at each step (`ReplayExportScene3d.listenerTrack`). */
  exportListeners(steps: readonly { frame: number; before?: () => void }[]): SoundListener[] {
    return this.exportScene.listenerTrack(steps)
  }

  private applyPov(xuid: string | null): void {
    if (xuid === this.povXuid) return
    this.povXuid = xuid
    if (xuid && this.tracks) this.originAboveFloor = this.originAboveFloorOf(xuid)
    else this.originAboveFloor = 0
    this.armsPlayerReady = null
    filmTickForce(this.filmTick) // a POV change must show the new view's film at once
  }

  /** applyMode changes camera. The free camera starts from the current view, pulled behind the followed player and turned to it: a fixed point above him put it in the roof as soon as he was inside. */
  private applyMode(mode: CameraMode3d): void {
    const previous = this.mode
    this.mode = mode
    this.mapAbove = null
    this.orbit.enabled = mode === 'free' || mode === 'orbit'
    this.orbit.enablePan = mode !== 'orbit'
    if (mode === 'orbit') {
      // Its early returns skip the tick at the end: the players must be reposed for the new mode.
      if (previous !== 'orbit') filmTickForce(this.filmTick)
      // The page's switch right after a framing keeps the framed view; chosen by hand, the orbit
      // turns around what was in view (`orbitFocus`).
      if (this.orbitPoint && (previous === 'orbit' || performance.now() - this.framedAt < FRAME_HOLD_MS)) return
      this.placeAround(this.orbitFocus(previous))
      // From 1st or 3rd person, the orbit keeps following that player.
      if ((previous === 'fp' || previous === 'tp') && this.povXuid) {
        this.orbitObject = { kind: 'player', xuid: this.povXuid }
      }
      return
    }
    this.orbitPoint = null
    this.orbitObject = null
    // Leaving the orbit for the free view keeps the view: the free camera flies on from it.
    if (mode === 'free' && previous === 'orbit') return
    if (mode !== 'free' || !this.tracks || !this.povXuid) return
    const { state } = this.cameraPlacement.povState(this.lastFrame)
    if (state) {
      const [x, y, z] = toThree(state.x, state.y, state.z)
      const body = new THREE.Vector3(x, y - this.originAboveFloor + BODY_CENTER, z)
      const d = new THREE.Vector3(...aimDirThree(state.h, 0))
      this.orbit.target.copy(body)
      this.camera.position.copy(body).addScaledVector(d, -FREE_BACK).add(new THREE.Vector3(0, FREE_RISE, 0))
    }
    this.orbit.update()
    filmTickForce(this.filmTick) // a camera mode change must show the new view's film at once
  }

  /** Set by `dispose`: the late calls a closing view still makes (a cleanup's `setWeaponModels(null)`) do nothing. */
  private disposed = false

  dispose(): void {
    if (this.disposed) return
    frameRecorder.stop()
    frameRecorder.setMetaSource(null) // the source holds this scene: a closed match must not stay reachable through it
    this.releaseHudWarm()
    this.disposeParts() // before the flag: it calls the setters below with null itself
    this.disposed = true
    // A disposed scene object outlives its match: the view's React hooks (state queues, effect
    // deps, refs) keep pointing at it until they next change, and every earlier match's scene
    // stayed reachable that way with its whole match (players, effect pools, layers, the scene
    // graph): 0.8-1.6 GB per open until the WebGL context was lost (`theater.mjs heap live`,
    // 2026-12-02). Its graph is emptied now and every field dropped once the closing view's own
    // cleanups (which still call the setters, now no-ops) have run, so what stays is an empty husk.
    this.scene.clear()
    setTimeout(() => husk(this), 2000)
  }

  private disposeParts(): void {
    if (this.lateCompiler) clearLateCompiler(this.lateCompiler)
    if (this.cachedCompiler) clearCachedCompiler(this.cachedCompiler)
    if (this.lateDrawer) clearLateDrawer(this.lateDrawer)
    if (this.reflectionVariant) clearPlayerReflectionVariant(this.reflectionVariant)
    this.screenSettings.dispose()
    this.translocScreen?.dispose()
    this.translocScreen = null
    this.cssBox?.disconnect()
    this.autoExposure?.dispose()
    clearHeroRigs()
    this.sizer.cancel()
    this.orbit.dispose()
    this.fly.dispose()
    this.poseClips.dispose()
    this.action?.dispose()
    this.setSpartanArmory(null)
    this.setWeaponModels(null)
    for (const g of this.gadgets.values()) g.dispose()
    this.gadgets.clear()
    for (const a of this.avatars.values()) {
      releaseWeapon(a)
      for (const m of [a.body, a.aim, a.gun]) m.geometry.dispose(), (m.material as THREE.Material).dispose()
      a.tag.element.remove()
      a.mark.obj.element.remove()
    }
    this.detachLayer()
    // The casters' workers are GC roots holding the casters' meshes: terminated here, or every
    // earlier match's map surfaces stayed alive through them (SurfaceCaster.dispose).
    this.caster?.caster.dispose()
    this.caster = null
    this.framing?.caster.dispose()
    this.framing = null
    this.padGlow?.dispose()
    this.padGlow = null
    this.weaponPadGlow?.dispose()
    this.weaponPadGlow = null
    this.weaponPadGlowSpots = []
    this.top?.dispose()
    if (this.ciel) {
      this.scene.remove(this.ciel)
      if (isSkyDome(this.ciel)) disposeSkyDome(this.ciel)
      else if (this.ciel instanceof THREE.Mesh) { this.ciel.geometry.dispose(); this.ciel.material.dispose() }
      this.ciel = null
    }
    // The map itself is session-cached by its served path (`sessionAssetCache3d`): only removed from
    // this scene, not disposed — the caller (`Replay3DView`) releases its hold, which disposes it
    // only when evicted.
    if (this.model?.lightCones) this.scene.remove(this.model.lightCones.root)
    // Its batches call this scene's lighting each frame (`batchDraws`' facts): released with the
    // scene, or the next match's first render of the cached model fails on the emptied scene.
    this.mapPieces?.()
    this.mapPieces = null
    this.model?.unbatchDraws()
    if (this.model) this.scene.remove(this.model.root)
    this.model = null // no map: a layer arriving after release is refused (`attachLayer`)
    this.motion?.restore()
    this.motion = null
    this.applyLevelGrade()
    this.top = null
    this.doc = null
    this.dropPlayerQueries()
    this.mapCullPyramid.dispose()
    this.lighting.dispose()
    this.post.dispose()
    this.gpu.dispose()
    // The renderer (and its KTX2 loader) is shared for the whole session (`sessionRenderer3d`): the
    // canvas is detached from this host, never disposed, so the next match's scene can reuse its
    // compiled shader programs and uploaded GPU buffers.
    detachRenderer()
    this.labels.domElement.remove()
    this.labelPainter?.dispose()
  }

  private buildAvatar(xuid: string, a: Avatar): void { wearSpartan(a, this.weaponModels?.spartan() ?? null, this.armory?.dress(xuid) ?? null, this.model?.baked ?? null) }

  private prepareAvatars(): void {
    if (!this.tracks || !this.weaponModels || !this.armory) return
    for (const [xuid, a] of this.avatars) this.buildAvatar(xuid, a)
  }
  /**
   * placeAvatars places every player at `frame` (the film frame, fractional): his group, capsule,
   * aim, weapon, fx, tag, team mark and the top-down markers, every frame. The POSE half (the
   * Spartan's bones, `placePlayer`'s `poseSpartan` and `refreshPoseMatrices`) runs at the half rate
   * when `halfRate` is on (the screen): a player the occlusion code decided UNSEEN (out of the
   * view frustum, or hidden) on the last two rendered frames keeps his bones as they are, and the
   * skip alternates per player (the stagger `(renderCount + index) % 2 === 1`), so the work spreads
   * evenly. The pose is SLOWED, not skipped, because the shadow and the outline mask still draw a
   * hidden player's body (his pose is their source of truth); a player whose seen/unseen state
   * changed is always posed, so a reveal never pops. The "unseen" decision is the occlusion code's
   * (`updateOcclusionCensus`, `updateOcclusionQueries`), which runs AFTER `placeAvatars` in
   * `render`, so the "last two frames" memory is the occlusion code's decision for the previous
   * frame (the latest available when `placeAvatars` runs) and the frame before.
   * `halfRate` false (the export, `primeFirstFrame`): every pose, every frame, as before. On a
   * NON-FILM-TICK screen frame (the two-rate frame, `filmTick3d`): every player is placed at the film
   * frame and a player in view is posed there too, so his limbs keep step with his body; an unseen one's
   * pose is held (`placePlayer(..., posed=false)` + `refreshPoseMatrices`, the half rate's own held
   * path). `renderCount` (the stagger's counter) advances only on ticks. `on.forced` (a seek, a view
   * change): nobody is held (`poseHeldOn`).
   */
  private placeAvatars(f: number, halfRate: boolean, on = { tick: true, forced: false, moved: true }): void {
    const tracks = this.tracks as Tracks3d
    const renderFrame = this.renderCount
    // On by default (any value but 1, unset included); `__it3dAvatarPoseRate = 1` poses every frame.
    const rate = typeof window === 'undefined' ? 1 : (window.__it3dAvatarPoseRate ?? 0.5)
    const canSkip = halfRate && rate !== 1 && this.view !== 'top'
    if (halfRate && on.tick) this.renderCount++ // the stagger is in ticks
    this.inView = null
    this.arms?.hide()
    this.translocScreen?.show(null)
    this.post.setScreenFlood(null)
    // The outline fill's patterns scroll with game time (outlinePatterns3d): the film's.
    this.post.outline.begin((f * this.msPerFrame) / 1000)
    this.topPlayers.length = 0
    this.topDead.length = 0
    this.drawnSlots.clear()
    const eye = this.view === 'top' && this.top ? this.top.camera.position : this.camera.position // the name-tag eye: the drawing camera
    const holds = this.currentHolds() // the holds active at the current script time (empty when not scripted)
    const sMs = holds.size > 0 ? this.cameraPlacement.scriptTime() : 0
    let index = 0
    for (const p of tracks.players) {
      const a = this.avatars.get(p.xuid)
      index++
      if (!a) continue
      const s = tracks.sample(p.xuid, f)
      const rider = this.action?.riderAt(p.xuid, f) ?? null // aboard, the biped stops replicating: it follows its vehicle
      const firstPerson = !rider && p.xuid === this.povXuid && this.mode === 'fp' && this.view === '3d'
      const heldInfo = holds.size > 0 ? this.holdOf(p.xuid) : null // a held player leaves the film at the hold's start
      if (heldInfo) {
        // A held player is drawn even if the film kills them after `at`: their state is the film's
        // at the start frame, posed on script time; from `until` the film at f blends back in by
        // the hold's weight (dead at f, the held branch keeps running until the weight runs out).
        const { hold, held, atFrame, state } = heldInfo
        const clip = this.holdClip(a, hold.clip)
        const w = state.weight
        const rejoining = hold.until !== null && sMs >= hold.until
        let feet: THREE.Vector3
        let h: number
        let pitch: number
        let mix: ClipMix | null
        if (rejoining && s) {
          const liveFeet = rider ?? feetOf(s, this.originAboveFloor)
          feet = feetOf(held, this.originAboveFloor).lerp(liveFeet, 1 - w) // its own vector: topPlayers keeps it
          h = lerpHeading(state.heading, rider ? this.action?.riderHeadingAt(p.xuid, f) ?? s.h : s.h, 1 - w)
          pitch = s.p
          const film = this.action?.motion(p.xuid, f, rider !== null, a.mix) ?? null
          mix = film ? holdMix(film, clip, state, hold.loop) : null
        } else {
          feet = feetOf(held, this.originAboveFloor)
          h = state.heading
          pitch = state.pitch
          const film = this.action?.motion(p.xuid, atFrame, false, a.mix) ?? null
          mix = film ? holdMix(film, clip, state, hold.loop) : null
        }
        this.buildAvatar(p.xuid, a)
        const heldPose = { h, p: pitch, crouch: false, eyeDrop: 0, mix }
        const heldProbe = this.lighting.reflectionAt(this.bodyPoint.copy(feet).setY(feet.y + BODY_CENTER))
        if (!halfRate) {
          placeBody(a, feet, heldPose, firstPerson, heldProbe)
          this.poseSkips.posed++
        } else if (!firstPerson && poseHeldOn(on, canSkip && this.unseenTwoInARow(p.xuid, renderFrame), (renderFrame + index) % 2 === 1)) {
          // The half rate: the pose is held (his bones keep the previous frame's pose); the place
          // step still runs (group, capsule, aim, probe), so the shadow and outline stay current.
          // The bones' world matrices still follow this frame's group (the scene does not update
          // world matrices itself): last frame's pose, at this frame's place.
          placePlayer(a, feet, heldPose, firstPerson, heldProbe, false)
          refreshPoseMatrices(a)
          this.poseSkips.skipped++
        } else {
          placeBody(a, feet, heldPose, firstPerson, heldProbe)
          this.poseSkips.posed++
        }
        this.drawnSlots.set(held.slot, { xuid: p.xuid, firstPerson })
        const heldWeapon = hold.weapon === 'hide' ? null : this.action?.heldWeapon(held.slot, atFrame) ?? null // the weapon held at `at`, or none
        // A held player has left the film: the shield's hit glow, break and recharge belong to the
        // film's fight and stay there (frozen at `at`, a hit's flood would light the whole hold).
        // Camo and overshield are the player's own state and are kept.
        const filmFx = this.action?.bodyFx(p.xuid, atFrame) ?? null
        const fx = filmFx ? { ...filmFx, shield: NO_SHIELD_FX, impacts: NO_IMPACTS } : null
        const weaponKey = heldWeapon?.key ? weaponModelKey(heldWeapon.key) : null
        const weaponModel = weaponKey ? this.playerWeapon(p.xuid, weaponKey, heldWeapon?.model ?? null) : null
        if (weaponModel && weaponKey && this.armory) void this.armory.paintWeapon(p.xuid, weaponKey, weaponModel)
        const weaponCoat = weaponModel && weaponKey ? (this.armory?.weaponCoat(p.xuid, weaponKey, weaponModel) ?? null) : null
        showWeapon(a, heldWeapon, weaponModel, firstPerson ? viewGripOf(heldWeapon?.key ?? null) : null, weaponCoat, false, this.charms?.charmFor(p.xuid, weaponKey) ?? null, weaponKey ? this.weaponModels?.leftHandIk?.(weaponKey) ?? null : null, mix)
        showBodyFx(a, fx)
        this.showCarried(p.xuid, a, held.slot, atFrame, firstPerson, fx?.equip.camo ?? 0)
        if (fx && !firstPerson) this.post.outline.add(a.group, fx) // team outline: every visible player, self excepted in first person
        a.group.visible = true
        a.tagDrop = firstPerson ? 0 : this.tagDropNow(a)
        a.tagOpacity = placeTag(a.tag, feet, firstPerson || ownTagHidden(p.xuid, this.povXuid, this.mode, this.view) ? null : eye, this.view === 'top' || p.xuid === this.povXuid || !!this.action?.aids().allNameTags, a.tagDrop) // top: every tag, a map key
        this.markTeam(a, p.xuid, firstPerson, this.action?.engaged(held.slot, atFrame) ? 'engaged' : 'none')
        this.topPlayers.push({ xuid: p.xuid, feet, heading: h, avatar: a })
        continue
      }
      if (!s && !rider) {
        a.group.visible = false
        a.tag.visible = false
        a.tagDrop = 0
        const fell = tracks.firstLifeAfter(p.xuid, f) ? tracks.lastLifeBefore(p.xuid, f) : null // dead, coming back: a cross where he fell
        if (fell) this.topDead.push({ xuid: p.xuid, feet: feetOf(fell, this.originAboveFloor), avatar: a })
        // In 3D, a dead teammate's name and X stay where he fell until he is back (the game's, shot 20).
        if (fell && this.view === '3d' && this.action?.allyOf(p.xuid) === true && !ownTagHidden(p.xuid, this.povXuid, this.mode, this.view)) {
          a.tagOpacity = placeTag(a.tag, feetOf(fell, this.originAboveFloor), eye, p.xuid === this.povXuid || !!this.action?.aids().allNameTags)
          this.markTeam(a, p.xuid, false, 'dead')
        } else {
          a.tagOpacity = 0
          setMark(a.mark, 'none', null)
        }
        continue
      }
      const feet = rider ?? feetOf(s as PlayerState3d, this.originAboveFloor)
      const h = rider ? this.action?.riderHeadingAt(p.xuid, f) ?? s?.h ?? 0 : s?.h ?? 0
      this.buildAvatar(p.xuid, a)
      const pose = { h, p: rider ? 0 : s?.p ?? 0, crouch: s?.crouch ?? false, eyeDrop: s?.dropOeil ?? 0, mix: this.action?.motion(p.xuid, f, rider !== null, a.mix) ?? null } // aboard: no roll, no locomotion
      const probe = this.lighting.reflectionAt(this.bodyPoint.copy(feet).setY(feet.y + BODY_CENTER))
      if (!halfRate) {
        placeBody(a, feet, pose, firstPerson, probe)
        this.poseSkips.posed++
      } else if (!firstPerson && poseHeldOn(on, canSkip && this.unseenTwoInARow(p.xuid, renderFrame), (renderFrame + index) % 2 === 1)) {
        // The half rate: the pose is held (his bones keep the previous frame's pose); the place
        // step still runs (group, capsule, aim, probe), so the shadow and outline stay current.
        // The bones' world matrices still follow this frame's group (the scene does not update
        // world matrices itself): last frame's pose, at this frame's place.
        placePlayer(a, feet, pose, firstPerson, probe, false)
        refreshPoseMatrices(a)
        this.poseSkips.skipped++
      } else {
        placeBody(a, feet, pose, firstPerson, probe)
        this.poseSkips.posed++
      }
      if (s) this.drawnSlots.set(s.slot, { xuid: p.xuid, firstPerson })
      // A driver or gunner holds no weapon of his own (his seat clip has none); a passenger keeps his.
      const held = s && this.action && !(rider && this.action.riderEmptyHandedAt(p.xuid, f)) ? this.action.heldWeapon(s.slot, f) : null
      if (firstPerson) this.arms?.follow(this.armory, this.povXuid)
      const fx = this.action?.bodyFx(p.xuid, f) ?? null // the camo fades his own first-person arms and weapon too
      if (firstPerson && !rider && p.xuid === this.povXuid && this.armsPlayerReady !== p.xuid) {
        this.armsPlayerReady = p.xuid
        this.arms?.preparePlayer(p.xuid, this.armory)
      }
      // The rig's recoil: the weapon's first-person row where it has one (`firstPersonKick3d`, the zoom read with the sight timing `placeScope` uses), else the family's.
      const rigVisible = firstPerson && !rider && !!s && !!this.action && !!this.arms?.show(this.camera, held?.key ?? null, this.action.firstPersonFrameEvents(p.xuid, s.slot, f, this.fps), (held ? this.action.firstPersonRecoil(p.xuid, s.slot, f, held.key ? this.scopeTiming(held.key) : null) : null) ?? held?.recoil ?? null, fx?.equip.camo ?? 0, this.action.magazineInHand(p.xuid, f))
      if (firstPerson && p.xuid === this.povXuid) this.arms?.showTranslocator(rigVisible ? fx?.transloc ?? null : null) // the translocator's shell on his own arms
      if (firstPerson && p.xuid === this.povXuid) this.arms?.showHealth(rigVisible ? fx?.health ?? null : null, fx?.teamColor ?? null, fx?.phase ?? 0) // the health pass on his own arms
      if (firstPerson && !rider && p.xuid === this.povXuid) this.translocScreen?.show(fx?.translocScreen ?? null, this.screenSettings.shader) // its screen effect over his own view
      // The screen effects over his own view: the shield break's flood and, while he carries the
      // Oddball skull, its pulse (sefc 132b7387), folded together as the game's accumulator does.
      if (firstPerson && p.xuid === this.povXuid) this.showScreenLayers(fx, !rider && this.doc && carriedObjectAt(this.doc, p.xuid, f) === 'skull' ? f / this.fps : null)
      // With the first-person rig shown, the third-person copy is kept on the hidden body
      // (`showWeapon`'s `kept`): a switch to another player finds it made and warmed.
      const weaponKey = held?.key ? weaponModelKey(held.key) : null
      const weaponModel = weaponKey ? this.playerWeapon(p.xuid, weaponKey, held?.model ?? null) : null
      if (weaponModel && weaponKey && this.armory) void this.armory.paintWeapon(p.xuid, weaponKey, weaponModel)
      const weaponCoat = weaponModel && weaponKey ? (this.armory?.weaponCoat(p.xuid, weaponKey, weaponModel) ?? null) : null
      showWeapon(a, held, weaponModel, firstPerson && !rigVisible ? viewGripOf(held?.key ?? null) : null, weaponCoat, rigVisible, this.charms?.charmFor(p.xuid, weaponKey) ?? null, weaponKey ? this.weaponModels?.leftHandIk?.(weaponKey) ?? null : null, pose.mix)
      showBodyFx(a, fx)
      this.showCarried(p.xuid, a, s?.slot ?? null, f, firstPerson, fx?.equip.camo ?? 0)
      if (drawRecorder.on && s) this.recordBodyDraws(s.slot, f, held && (weaponModel || rigVisible) ? held.key : null, fx, firstPerson)
      if (fx && !firstPerson) this.post.outline.add(a.group, fx) // team outline: every visible player, self excepted in first person
      if (firstPerson) this.inView = held?.key ? { key: held.key, name: held.name, rig: rigVisible } : null
      a.group.visible = !(firstPerson && rider) // aboard in first person: no weapon shown
      a.tagDrop = firstPerson || rider ? 0 : this.tagDropNow(a) // aboard a vehicle the tag keeps its height: the game's rule there is not read
      a.tagOpacity = placeTag(a.tag, feet, firstPerson || ownTagHidden(p.xuid, this.povXuid, this.mode, this.view) ? null : eye, this.view === 'top' || p.xuid === this.povXuid || !!this.action?.aids().allNameTags, a.tagDrop) // top: every tag, a map key
      this.markTeam(a, p.xuid, firstPerson, s && this.action?.engaged(s.slot, f) ? 'engaged' : 'none')
      this.topPlayers.push({ xuid: p.xuid, feet, heading: h, avatar: a })
    }
  }

  /**
   * showScreenLayers: the screen effects of the player seen in first person, on the post chain
   * (`setScreenFlood`), each exposure boost times the Exposure setting:
   * - the shield break's (`shieldFlood`, sefc 8c2ba62e), from his shield's last break
   *   (`fx.shield.breakAge`): its boost and team-color filter;
   * - the Oddball skull's pulse (`oddballPulse`, sefc 132b7387) while he carries it, `skullS` being
   *   the film time (s) on the skull's idle effect clock: its boost and blue filter.
   * Folded as the game folds layers (`combineScreenLayers`: largest boost, darkest filter).
   */
  private showScreenLayers(fx: BodyFxState | null, skullS: number | null): void {
    const age = fx ? fx.shield.breakAge : -1
    const flood = fx && age >= 0 ? shieldFloodAt(age * 1000) : null
    const c = fx?.teamColor
    const shield = flood && c ? { stops: flood.stops * this.screenSettings.exposure, filter: shieldFloodFilter(flood, [c.r, c.g, c.b]) } : null
    // Its vignette and radial blur are not drawn yet (docs/TODO.md "Oddball skull port"); the viewer
    // has no Blur setting, so the blur scale is the game's default until one exists.
    const pulse = skullS !== null ? oddballPulseAt(oddballPulseAge(skullS), { exposure: this.screenSettings.exposure, shader: this.screenSettings.shader, blur: 1 }) : null
    const layer = combineScreenLayers([shield, pulse])
    if (layer) this.post.setScreenFlood(layer)
  }

  /**
   * unseenTwoInARow: was player `xuid` UNSEEN (out of the view frustum, or hidden by the
   * occlusion test) on the last two rendered frames, as the occlusion code decided? The occlusion
   * code runs AFTER `placeAvatars` in `render`, so when `placeAvatars` runs for render frame
   * `frame`, the latest decision available is for frame `frame - 1` (the previous frame) and the
   * frame before is `frame - 2`. The two-frame memory (`unseenPrev`, `unseenPrevPrev`) holds the
   * occlusion code's decision for the previous frame and the frame before, written by the
   * occlusion code at the end of each `render`. A player whose seen/unseen state changed on
   * either of those frames is not "two in a row" (the half rate always poses him, so a reveal
   * never pops). No entry: the occlusion code has not decided yet (the first rendered frame),
   * not two in a row.
   */
  private unseenTwoInARow(xuid: string, frame: number): boolean {
    void frame // the frame number is implicit in the memory (the occlusion code writes it)
    const mem = this.unseenMemory.get(xuid)
    return mem !== undefined && mem[0] === true && mem[1] === true
  }

  /**
   * recordUnseen: the occlusion code's decision for this frame, written into the half rate's
   * two-frame memory. `xuid`: the player, `unseen`: true if the occlusion code decided him unseen
   * (out of the view frustum, or hidden) this frame, false if seen. Called by the occlusion code
   * at the end of each `render`, so the next `placeAvatars` (one frame later) reads this frame's
   * decision as the previous frame. The previous frame's decision shifts to the frame before. A
   * player not drawn this frame (not in `tracks.players`, or the occlusion code skipped him) is
   * recorded as seen (false): the half rate always poses a player whose state just changed, so a
   * missing entry would wrongly skip him.
   */
  private recordUnseen(xuid: string, unseen: boolean): void {
    const prev = this.unseenMemory.get(xuid)
    this.unseenMemory.set(xuid, [unseen, prev?.[0] ?? false])
  }

  /**
   * updateOcclusionCensus: which in-frustum players are fully occluded, run once per rendered
   * perspective frame after the avatars and the camera are placed. On by default (the GPU
   * queries: on Streets 2-3 ms off a busy frame, 2026-11-28); `window.__it3dOcclusionOn` = false
   * turns it off. true (or unset) asks the GPU's occlusion queries
   * (`updateOcclusionQueries`), 'rays' casts sight rays against the map's opaque structure
   * (`surfaceCaster()`; never glass, decor or forge props, which that caster does not hold). It
   * changes nothing itself: it keeps `occlusionHidden` (the avatars called hidden, which
   * `hiddenRoots` hands to `playerHide` around the draw), then publishes `window.__it3dOcclusion`.
   */
  private updateOcclusionCensus(): void {
    const hiddenOut = this.occlusionHidden
    hiddenOut.length = 0
    const flag = typeof window === 'undefined' ? undefined : (window.__it3dOcclusionOn ?? true)
    const mode = flag === true ? 'queries' : flag === 'rays' ? 'rays' : null
    if (mode !== 'queries') this.dropPlayerQueries()
    if (!mode) {
      this.occlusionMode = null
      this.unseenMemory.clear() // the occlusion code is off: the half rate must not skip on stale memory
      return
    }
    const tracks = this.tracks as Tracks3d | null
    if (!tracks) { this.unseenMemory.clear(); return }
    const pub = this.occlusionPublished
    if (this.occlusionMode !== mode) {
      // The frame the flag turns on or changes mode: totals from zero, and no streak carried over.
      this.occlusionMode = mode
      resetCensusSums(pub)
      for (const track of this.occlusionTracks.values()) track.reset()
    }
    pub.mode = mode
    if (mode === 'queries') { this.updateOcclusionQueries(tracks); return }
    pub.latency = 0
    const t0 = performance.now()
    const frame = this.occlusionFrame++
    const caster = this.surfaceCaster() // the cached blockers are kept per caster (a new surface set drops them)
    const stats = this.occlusionStats
    stats.rays = 0
    stats.casts = 0
    const cam = this.camera
    cam.updateMatrixWorld()
    this.occlusionFrustum.setFromProjectionMatrix(this.occlusionViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
    // The camera's right axis and position in the world (it may have a parent); the body stands
    // along the world's up axis whatever the camera's pitch.
    const right = this.occlusionRight.setFromMatrixColumn(cam.matrixWorld, 0).normalize()
    const up = this.occlusionUp.set(0, 1, 0)
    const eye = this.occlusionEye.setFromMatrixPosition(cam.matrixWorld)
    const points = this.occlusionPoints
    let inView = 0, blockedNow = 0, hidden = 0
    for (const p of tracks.players) {
      const a = this.avatars.get(p.xuid)
      const track = this.occlusionTracks.get(p.xuid)
      const firstPerson = p.xuid === this.povXuid && this.mode === 'fp' && this.view === '3d' // the camera is inside this player
      if (!a || !a.group.visible || firstPerson) {
        track?.reset()
        this.recordUnseen(p.xuid, false) // not drawn, not first person: seen (the half rate always poses a state change)
        continue
      }
      // This frame's pose (placeBody, showWeapon ran this frame): the group and, through the
      // weapon in hand (or the hand itself), the bones up to it.
      const hand = a.spartan?.rig.rightGrip ?? null
      if (a.model) a.model.updateWorldMatrix(true, false)
      else if (hand) hand.updateWorldMatrix(true, false)
      else a.group.updateWorldMatrix(true, false)
      this.occlusionSphere.center.setFromMatrixPosition(a.group.matrixWorld)
      if (!this.occlusionFrustum.intersectsSphere(this.occlusionSphere)) {
        track?.reset()
        this.recordUnseen(p.xuid, true) // out of the view frustum: unseen
        continue
      }
      inView++
      // The avatar's group sits at the body's center (`placeBody`): the samples start at the feet.
      const feet = this.occlusionFeet.copy(this.occlusionSphere.center)
      feet.y -= BODY_CENTER
      samplePoints(feet, right, up, frame, points)
      let count = CAPSULE_POINT_COUNT
      // What sticks out of the capsule: the right hand, and the far end of the weapon in it.
      if (hand) points[count++].setFromMatrixPosition(hand.matrixWorld)
      if (a.model && a.modelSource) {
        let far = this.occlusionMuzzles.get(a.modelSource)
        if (far === undefined) {
          far = weaponFarEnd(a.model)
          this.occlusionMuzzles.set(a.modelSource, far)
        }
        if (far) points[count++].copy(far).applyMatrix4(a.model.matrixWorld)
      }
      let next = track
      if (!next) {
        next = new OcclusionTrack(this.occlusionSlot++)
        this.occlusionTracks.set(p.xuid, next)
      }
      const isHidden = next.step(eye, points, count, this.occlusionCast, caster, frame, stats)
      if (isHidden) {
        hidden++
        hiddenOut.push(a)
      }
      this.recordUnseen(p.xuid, isHidden) // in-frustum, hidden by the occlusion test: unseen
      if (next.blockedNow) blockedNow++
    }
    const ms = performance.now() - t0
    pub.inView = inView; pub.hidden = hidden; pub.blockedNow = blockedNow; pub.rays = stats.rays; pub.casts = stats.casts; pub.ms = ms
    pub.frames++; pub.sumInView += inView; pub.sumHidden += hidden; pub.sumRays += stats.rays; pub.sumCasts += stats.casts; pub.sumMs += ms
    window.__it3dOcclusion = pub
  }

  /**
   * updateOcclusionQueries: the query mode of `updateOcclusionCensus` (`playerQuery3d`). Reads the
   * answers that are in, then gives each in-frustum player a box for this frame's scene pass (the
   * same in-view rule as the rays), and keeps `occlusionHidden`. A seek, a camera cut, a mode/
   * view/followed-player change, or a free (not attached) camera moving or settling after it stops
   * (`PlayerQueries.beginFrame`, `decideReset`) starts everyone over visible. In the census, `rays`
   * is the boxes armed for this frame's scene pass (the queries it issues), `casts` 0, `blockedNow`
   * the blocked answers read this frame, `resets`/`lastReset` the book's own reset count and reason.
   */
  private updateOcclusionQueries(tracks: Tracks3d): void {
    const hiddenOut = this.occlusionHidden
    const pub = this.occlusionPublished
    const t0 = performance.now()
    let q = this.playerQueries
    if (!q) {
      q = new PlayerQueries(glOcclusionOps(this.renderer))
      this.scene.add(q.root)
      this.playerQueries = q
    }
    const cam = this.camera
    cam.updateMatrixWorld()
    // An orbit nobody is turning rides its object like the third-person camera does (it moves with
    // the object and stops in front of a wall, never through one), so it is attached; while the user
    // turns or zooms it, and for FREE_CAMERA_SETTLE_FRAMES after, it is a free camera.
    if (this.orbitHeld) this.orbitHandFrames = 0
    else this.orbitHandFrames++
    const orbitRides = this.mode === 'orbit' && this.orbitHandFrames > FREE_CAMERA_SETTLE_FRAMES
    const attached = this.mode === 'fp' || this.mode === 'tp' || orbitRides
    q.beginFrame(cam, this.lastFrame * this.msPerFrame, { mode: this.mode, view: this.view, povXuid: this.povXuid, attached })
    this.occlusionFrustum.setFromProjectionMatrix(this.occlusionViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
    let inView = 0, hidden = 0
    for (const p of tracks.players) {
      const a = this.avatars.get(p.xuid)
      const firstPerson = p.xuid === this.povXuid && this.mode === 'fp' && this.view === '3d' // the camera is inside this player
      if (!a || !a.group.visible || firstPerson) {
        q.skip(p.xuid)
        this.recordUnseen(p.xuid, false) // not drawn, not first person: seen (the half rate always poses a state change)
        continue
      }
      // This frame's pose: the group and, through the weapon in hand (or the hand itself), the bones up to it.
      const handBone = a.spartan?.rig.rightGrip ?? null
      if (a.model) a.model.updateWorldMatrix(true, false)
      else if (handBone) handBone.updateWorldMatrix(true, false)
      else a.group.updateWorldMatrix(true, false)
      const center = this.occlusionSphere.center.setFromMatrixPosition(a.group.matrixWorld)
      if (!this.occlusionFrustum.intersectsSphere(this.occlusionSphere)) {
        q.skip(p.xuid)
        this.recordUnseen(p.xuid, true) // out of the view frustum: unseen
        continue
      }
      inView++
      // What sticks out of the body's box: the right hand, and the far end of the weapon in it.
      const hand = handBone ? this.occlusionHand.setFromMatrixPosition(handBone.matrixWorld) : null
      let far: THREE.Vector3 | null = null
      if (a.model && a.modelSource) {
        let end = this.occlusionMuzzles.get(a.modelSource)
        if (end === undefined) {
          end = weaponFarEnd(a.model)
          this.occlusionMuzzles.set(a.modelSource, end)
        }
        if (end) far = this.occlusionFar.copy(end).applyMatrix4(a.model.matrixWorld)
      }
      const isHidden = q.player(p.xuid, center, hand, far)
      if (isHidden) {
        hidden++
        hiddenOut.push(a)
      }
      this.recordUnseen(p.xuid, isHidden) // in-frustum, hidden by the occlusion test: unseen
    }
    q.endFrame()
    const ms = performance.now() - t0
    pub.inView = inView; pub.hidden = hidden; pub.blockedNow = q.blockedRead; pub.rays = q.armed; pub.casts = 0; pub.ms = ms; pub.glassBlocks = false
    pub.latency = q.latency
    pub.resets = q.resets; pub.lastReset = q.lastReset
    pub.frames++; pub.sumInView += inView; pub.sumHidden += hidden; pub.sumRays += q.armed; pub.sumMs += ms
    window.__it3dOcclusion = pub
  }

  /** dropPlayerQueries deletes the occlusion queries and their boxes (the flag left query mode, or the scene goes). */
  private dropPlayerQueries(): void {
    const q = this.playerQueries
    if (!q) return
    q.dispose()
    this.playerQueries = null
  }

  /**
   * markTeam gives a placed tag this view's look (the game's in 3D, the plate in the top view) and
   * shows `kind` under it for a teammate of the viewpoint, at any distance (`teamMarks3d`); none
   * for the other team, in the top view, or on one's own tag where it is hidden.
   */
  private markTeam(a: Avatar, xuid: string, firstPerson: boolean, kind: TeamMark): void {
    const game = this.view === '3d'
    // In 3D the tag takes the viewpoint's ally or enemy color, as the kill feed does (the team
    // tint a player was minted with does not follow a change of viewpoint).
    const ink = (game ? this.action?.teamInk(xuid) : null) ?? a.color
    gameTagLook(a.tag.element, game, ink, TAG_CLASS)
    const shown = game && kind !== 'none' && !firstPerson && !ownTagHidden(xuid, this.povXuid, this.mode, this.view) && this.action?.allyOf(xuid) === true
    setMark(a.mark, shown ? kind : 'none', shown ? a.tag.position : null, ink)
  }

  /**
   * retagTags recomputes each name tag's visibility and opacity from the camera AS PLACED FOR
   * `frame`. `placeAvatars` must run first (it poses the bodies the camera follows, so the camera
   * cannot be placed first), and it tags against the PREVIOUS frame's camera: fine on screen,
   * where the camera creeps, but in an export the camera moves fast or jumps between frames, and
   * the stale distances made a random assortment of tags appear. The followed player in first
   * person keeps the null eye (no self tag).
   */
  private retagTags(): void {
    const eye = this.view === 'top' && this.top ? this.top.camera.position : this.camera.position
    for (const m of this.topPlayers) {
      const firstPerson = m.xuid === this.povXuid && this.mode === 'fp' && this.view === '3d'
      m.avatar.tagOpacity = placeTag(m.avatar.tag, m.feet, firstPerson || ownTagHidden(m.xuid, this.povXuid, this.mode, this.view) ? null : eye, this.view === 'top' || m.xuid === this.povXuid || !!this.action?.aids().allNameTags, m.avatar.tagDrop)
    }
  }

  /** playerFeet: a player's feet (three axes), aboard a vehicle included; null out of life. */
  private playerFeet(xuid: string, frame: number): THREE.Vector3 | null {
    const rider = this.action?.riderAt(xuid, frame)
    if (rider) return rider.clone()
    const s = this.tracks?.sample(xuid, frame)
    return s ? feetOf(s, this.feetDrop) : null
  }

  /**
   * placeHeroLights sets the playing camera script's hero light rigs (`heroLights3d`) for the
   * camera as just placed: each rig follows its player's body center the way a script's player
   * anchor resolves it (`scriptSubjects`, held players included, at the clock's document time),
   * and turns with the camera's view of them. No script, a tracked camera, or no `lights`: every
   * hero light is off. Called after `placeCamera`, on screen and in the export.
   */
  private placeHeroLights(): void {
    const script = this.cameraPlacement.scripted() ? this.cameraPlacement.activeScript() : null
    const lights = script?.lights
    if (!script || !lights || lights.length === 0) {
      clearHeroRigs()
      return
    }
    const docMs = this.scriptClock(script).docMsAt(this.cameraPlacement.scriptTime())
    const camera: HeroVec3 = [this.camera.position.x, this.camera.position.y, this.camera.position.z]
    const rigs: HeroRigUniform[] = []
    for (const entry of lights) {
      const feet = this.scriptSubjects.feetAt(entry.xuid, docMs)
      if (!feet) continue
      const l = resolveHeroLight(entry)
      const center = toThree(feet.x, feet.y, feet.z + BODY_CENTER)
      const rig = heroRigOf(center, camera, l.azimuth, l.elevation)
      const team = this.avatars.get(entry.xuid)?.tint
      const rimTint = l.rimColor === 'team' && team ? heroRimTint([team.r, team.g, team.b]) : [1, 1, 1]
      const scaled = (k: number, c: readonly number[]): HeroVec3 => [c[0] * k, c[1] * k, c[2] * k]
      rigs.push({
        center,
        directions: [rig.key, rig.fill, rig.rim],
        colors: [scaled(l.key, [1, 1, 1]), scaled(l.fill, [1, 1, 1]), scaled(l.rim, rimTint)],
      })
    }
    setHeroRigs(rigs)
  }

  /** scriptedFreeCamera: the free camera is on the script; the free flight and orbit rest, and the orbit keeps the script's target so stopping it leaves the free camera orbiting what it looked at. */
  private scriptedFreeCamera(): void {
    this.orbit.enabled = false
    const pose = this.cameraPlacement.lastScriptPose
    if (pose) this.orbit.target.set(pose.target[0], pose.target[1], pose.target[2])
  }

  /** placeScope adjusts the first-person zoom's field (`scopeView3d`) and takes the arms off screen when the optic sight is mounted; out of first person, the base field returns (a playing camera script poses its own). */
  private placeScope(f: number): void {
    const doc = this.doc
    if (this.mode !== 'fp' || !this.povXuid || !doc) {
      const pose = this.cameraPlacement.lastScriptPose
      if (this.cameraPlacement.scripted() && pose) this.scopeView.hold(this.camera, pose.verticalFov)
      else this.scopeView.reset(this.camera)
      return
    }
    const key = this.inView?.key ?? null
    // The same resolution the HUD uses (`magsForWeapon`): the index's own zoom when it carries one,
    // else the hand table. The Shock Rifle and both Bandits carry [1] in the index, so reading the
    // raw values left the camera unzoomed while the HUD showed 1.6x / 2.5x.
    const mags = magsForWeapon(key, key ? this.weaponModels?.reticles.magnifications(key) ?? null : null)
    if (this.scopeView.apply(this.camera, doc, this.povXuid, f, mags, key ? this.weaponModels?.reticles.timing(key) ?? null : null, this.gameFovDeg)) this.arms?.hide()
  }

  /** mapRoots: the posed map's root and its layer's. */
  /**
   * drawLampShadows: the shadowed lamps' (Forge and native) static shadow tiles (lampShadows3d), drawn over the map's
   * static roots with the sun's caster set (its view layers plus the shadow proxy layer) wherever
   * those roots are set, all at load; nothing per frame.
   */
  private drawLampShadows(): void {
    const baked = this.model?.baked
    if (!baked?.lampShadowCount) return
    const layers = new THREE.Layers()
    layers.enable(SHADOW_PROXY_LAYER)
    // A failure here leaves the lamps unshadowed and never stops the attach it runs in (an error
    // thrown from this pass once aborted the variant attach after its layer was in the scene).
    try {
      const drawn = baked.renderLampShadows(this.renderer, stockShadowRender(this.renderer), this.mapRoots(), layers)
      console.info(`3D replay: ${drawn} of ${baked.lampShadowCount} lamp shadow maps drawn`)
    } catch (error) {
      console.warn('3D replay: lamp shadow maps not drawn', error)
    }
  }

  private mapRoots(): THREE.Object3D[] { return [this.model?.root, this.layer?.root].filter((r): r is THREE.Object3D => !!r) }

  /** setFar moves the view camera's far plane (`cameraFar3d`); the depth readers take it from the camera each frame. */
  private setFar(far: number): void {
    if (this.camera.far === far) return
    this.camera.far = far
    this.camera.updateProjectionMatrix()
  }
  /** The ground surfaces' array, kept while the map's and the layer's pickables are the same (read-only to its users). */
  private groundList: { a: THREE.Mesh[] | null; b: THREE.Mesh[] | null; list: THREE.Mesh[] } | null = null
  /** groundSurfaces: the ground surfaces, the map's then the posed layer's (the same array until either changes). */
  private groundSurfaces(): THREE.Mesh[] {
    const a = this.model?.pickables ?? null
    const b = this.layer?.pickables ?? null
    if (!this.groundList || this.groundList.a !== a || this.groundList.b !== b) this.groundList = { a, b, list: [...(a ?? []), ...(b ?? [])] }
    return this.groundList.list
  }

  /**
   * remeasureFloorDrop re-measures the players' drop against the ground surfaces as they stand now
   * (the layer arrives after the map, and detaches before it). A Forge map's floor lives in the
   * layer, so the drop must follow the layer's presence; without this a spawn near the canvas's
   * ground would be left on it when the layer poses (and popped back to it when it detaches).
   */
  private remeasureFloorDrop(): void {
    this.povFloorDrops.clear()
    const tracks = this.tracks
    if (!tracks) return
    this.feetDrop = measureOriginAboveFloor(tracks.players.flatMap((p) => tracks.allPoints(p.xuid)), this.floorCast())
    this.originAboveFloor = this.povXuid ? measureOriginAboveFloor(tracks.allPoints(this.povXuid), this.floorCast()) : 0
    if (this.povXuid) this.povFloorDrops.set(this.povXuid, this.originAboveFloor)
  }
}

/** layerObjects: a variant layer's object table (`levelupObjects`, game axes), null without one. */
function layerObjects(root: THREE.Object3D): unknown {
  let found: unknown = null
  root.traverse((o) => {
    if (found === null && Array.isArray(o.userData?.levelupObjects)) found = o.userData.levelupObjects
  })
  return found
}

/**
 * freezeStatic: a root that never moves (the map, a variant layer) gets its world matrices once, and
 * the frame's matrix walk (`matrixWalk3d`) skips it (Fortress's layer: about ten thousand objects
 * per frame). three's own walk does not: it descends into a frozen root's subtree all the same.
 */
function freezeStatic(root: THREE.Object3D): void {
  root.updateMatrixWorld(true)
  root.matrixWorldAutoUpdate = false
}

/** feetOf: a player's feet in three axes, `drop` below his published origin. */
function feetOf(s: PlayerState3d, drop: number): THREE.Vector3 {
  const [x, , z] = toThree(s.x, s.y, s.z)
  return new THREE.Vector3(x, s.z - drop, z)
}
