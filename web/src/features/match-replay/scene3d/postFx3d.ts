// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * postFx3d.ts — THE 3D SCENE'S COMPOSITOR: scene render into a target that keeps its depth, team
 * outline mask (`outline3d`), ambient occlusion, screen color space conversion, anti-aliasing
 * (SMAA), then the outline's line.
 *
 * Screen-space ambient occlusion (GTAO): the darkening of corners and crevices that game
 * lighting carries. It reuses the main pass's depth instead of re-rendering the scene into a
 * normal material: normals are reconstructed from it, faceted like the GLB with no vertex
 * normals. Radius in world units, the game's 0.177 u (~0.54 m), denoising over 6 px. The occlusion is
 * multiplied into the frame's image IN PLACE (the pass's own read buffer, no buffer swap), so
 * the next pass draws on the occluded image.
 *
 * The particles after the occlusion (`afterAoLayer3d`, AfterAoPass): the smoke, the sparks and
 * the glows are transparent, write no depth and would be darkened by the occlusion if they were
 * in the image it multiplies. They live on `AFTER_AO_LAYER` (the walk moves them there before
 * every scene draw), which the scene pass does not draw, and a dedicated pass right after the
 * occlusion draws them on the occluded image, without clearing. It runs every frame whether or
 * not the occlusion pass is on.
 *
 * The game's TAA (`taa3d`, step 1: camera velocity from the depth): on the HDR image after the
 * haze and before the particles, which draw after the resolve on the unjittered camera. Dev
 * toggle `window.__it3dTaa` (true: TAA and no SMAA; else SMAA as before, the TAA idle).
 *
 * Bloom (`bloom3d`): the glow of self-lit surfaces, on the HDR image between the ambient
 * occlusion and the output pass. Present only while the drawer's "Bloom" setting is on
 * (`setBloom`): off, the pass leaves the chain and its render targets are released.
 *
 * Depth of field (`dof3d`): a camera script's lens, on the HDR image after the bloom and before
 * the output pass. Present only while the current script pose has a lens (`setLens`); without
 * one the pass is out of the chain and the image is exactly the default look.
 *
 * Film look (`filmLook3d`, a camera script's `look`): while set (`setFilmLook`), the output pass
 * tone maps at the look's exposure, on the view's ACES or, when the look asks, AgX (the
 * renderer's own settings are swapped in only around that pass, so nothing else drawn sees
 * them); bloom is in the chain at the look's strength whatever the drawer says; and a film pass
 * (film curve, saturation, warmth, vignette, grain) runs after SMAA, before the outline's line.
 * Cleared, the chain is the default one again, with the drawer's bloom setting.
 *
 * Highlight ceiling (`highlightCeiling3d`, `highlightMeter3d`): while on (`setHighlightCeiling`,
 * the perspective view), the scene pass meters its own image once the opaque scene is drawn and
 * before any transparent effect (a probe, `makeMeterProbe`), lit surfaces only (`emissionMark3d`),
 * and the output pass multiplies the HDR image by the eased ceiling's gain (1 or less) before tone
 * mapping, so a frame's pale surfaces keep detail. Only on the view's tone curve: the game grade
 * path has no ceiling (the game has no such term, Library livefire-look-audit.md section 1.4). Its easing runs on the clock `setExposureClock` gives (wall clock on screen, the file
 * frame's time in an export); `resetExposure` makes the next frame take its own ceiling at once.
 */
import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { Pass } from 'three/addons/postprocessing/Pass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js'

import { CLIP_LEVEL, type ClipCells } from '../export/clipMetric'

import { AFTER_AO_LAYER, afterAoAlone, afterAoList, moveAfterAoObjects, withLightsDark } from './afterAoLayer3d'
import { BLOOM_STRENGTH, GlowBloomPass } from './bloom3d'
import { GameBloomPass, type GameBloomSettings } from './gameBloom3d'
import type { LightShaftSettings } from './godRays3d'
import { noBloomMeshes } from './particleGenerators3d'
import { DofPass, type Lens3d } from './dof3d'
import { FILM_FRAGMENT, filmSeed, resolveFilmLook, seedOffset, warmthGain, type FilmLook, type FilmLookSettings } from './filmLook3d'
import { PassGpuTimer } from './passGpuTimer3d'
import { installEmissionMarks } from './emissionMark3d'
import { clipLuminance } from './highlightCeiling3d'
import { HighlightMeter3d, makeMeterProbe } from './highlightMeter3d'
import { PLAYER_QUERY_LAYER } from './playerQuery3d'
import { withDepthOnce } from './depthOnce3d'
import { DEPTH_PREPASS_LAYER } from './depthPrepass3d'
import { withMainScenePass } from './mapCull3d'
import { withoutHidden } from './mapPieces3d'
import { drawNext, forgetShown } from './shownChildren3d'
import { GTAO_FINAL_INTENSITY, type IndirectAo } from './indirectAo3d'
import { Outline3d } from './outline3d'
import { VolumetricPass, type FogLampTile } from './volumetric3d'
import { AtmospherePass } from './atmosphere3d'
import { TaaPass, taaWanted } from './taa3d'
import { CasPass, isSharpening, SHARPENING_DEFAULT, SHARPENING_KEY } from './cas3d'
import { HudLightPass } from './hudLight3d'
import { DWS_GRADE_GLSL, DWS_GRADE_NEUTRAL, dwsGradeUniformValues, type DwsGradeConstants } from './colorGrade3d'
import { loadHdrOutputLut } from './hdrOutputLut3d'
import { readStoredNumber, subscribePreference } from '../settings/replayPreferences'
import type { LevelFog } from './lighting'
import type { PlacedLight } from './placedLights'

export interface PostFx3d {
  readonly volumetric: VolumetricPass | null
  setVolumetric(fog: LevelFog | null, lights: readonly PlacedLight[], sun: THREE.DirectionalLight, tileOf?: (l: PlacedLight) => FogLampTile | undefined): void
  composer: EffectComposer
  /** `rigReach`: the shown first-person rig's farthest view depth each frame, kept out of the occlusion (`graftRigExclusion`). */
  gtao: GTAOPass & { rigReach: () => number }
  /**
   * setIndirectAo: the map's occlusion store (`indirectAo3d`, its baked light's). While one is
   * set, the occlusion scales the lit materials' indirect light in the next frame's scene draw
   * instead of being multiplied over the image; with null (a map without baked light) it is
   * multiplied over the image as before.
   */
  setIndirectAo(ao: IndirectAo | null): void
  /** The after-occlusion pass: the `AFTER_AO_LAYER` particles drawn on the occluded image (`afterAoLayer3d`). */
  afterAo: Pass
  /**
   * The bloom pass while the setting is on, null while it is off (out of the chain): the view's
   * glow (`bloom3d`), or the level's own bloom (`gameBloom3d`) while `setLevelBloom` gives one and
   * no film look is set.
   */
  readonly bloom: GlowBloomPass | GameBloomPass | null
  grade: ShaderPass
  output: OutputPass
  /** The HUD's additive light, added over the display image in linear light (`hudLight3d`): the last pass. */
  hudLight: HudLightPass
  smaa: SMAAPass
  /** The game's TAA (`taa3d`), before the particles; drawn only while the dev toggle is on. */
  taa: TaaPass
  /** The game's sharpening after the TAA (`cas3d`): in the chain only on frames the TAA draws. */
  cas: CasPass
  outline: Outline3d
  /** What each pass drew at the last frames since `resetCosts` (`renderer.info`), for the playback meter. */
  costs: Record<PassName, PassCost>
  /**
   * Each pass's own CPU time of the frame in progress (ms, `performance.now()` around its draw),
   * for the slow-frame log (`slowFrames3d`); read once per frame, reset by `resetCosts`.
   */
  passMs: Record<PassName, number>
  /**
   * The GPU time of each metered pass (`passGpuTimer3d`): every metered pass enters and leaves it.
   * It times only the frames the scene opens with `beginFrame(true)`, on which the frame's own
   * timer (`gpuTimer3d`) rests: two timer queries cannot overlap.
   */
  readonly gpu: PassGpuTimer
  /** The depth of field pass while a lens is set, null while none is (out of the chain). */
  readonly dof: DofPass | null
  /**
   * setLens sets the frame's lens (a playing camera script's focus distance and f-number): the
   * depth of field pass enters the chain before the output pass, or, with null, leaves it and is
   * released. Called every frame; only a change of presence touches the chain.
   */
  setLens(lens: Lens3d | null): void
  /**
   * setBloom puts the bloom pass in the chain (before the depth of field, else the output pass)
   * or takes it out and releases it: the drawer's setting. A film look keeps the pass in while it is set.
   */
  setBloom(on: boolean): void
  /**
   * setLevelBloom draws the level's own bloom (its `cfxs`, `gameBloom3d`) in place of the view's
   * glow while the bloom is on, or with null goes back to the glow. A film look keeps the glow (its
   * bloom gain is the view's).
   */
  setLevelBloom(settings: GameBloomSettings | null): void
  /**
   * setLightShafts gives the level bloom its crepuscular rays (`godRays3d`, the level's fogg block;
   * null: none) and the light whose direction is the sun they march toward. They are drawn only inside
   * the level bloom, so its drawer setting switches them too.
   */
  setLightShafts(settings: LightShaftSettings | null, sun: THREE.DirectionalLight | null): void
  /** The film look being drawn, resolved, or null for the default look. */
  readonly film: FilmLookSettings | null
  /** The film pass while a film look is set (after SMAA, before the outline's line), else null. */
  readonly filmPass: ShaderPass | null
  /**
   * setFilmLook draws `look` (a camera script's), or the default look for null; `scriptMs`, the
   * script time of the frame about to be drawn, seeds its grain. Called every frame: a look
   * already set only has its seed (and its values, when the object changes) updated.
   */
  setFilmLook(look: FilmLook | null, scriptMs?: number): void
  /**
   * setLevelGrade puts the game grade pass (`GAME_GRADE_FRAGMENT`: the game's knees, PQ, the
   * level's DWS grade and the HDR Output LUT, `hdrOutputLut3d`, no highlight ceiling) in the chain,
   * or with false leaves the image on the view's tone curve. Called when the map is placed, so the
   * warm-up compiles the pass.
   */
  setLevelGrade(on: boolean): void
  /**
   * setDwsGrade sets the level's DWS color grade (`colorGrade3d`) on the game grade path; null is
   * Weight 0 (the ungraded PQ code). Uniforms only: the program is the same either way, so nothing
   * links when it changes.
   */
  setDwsGrade(grade: DwsGradeConstants | null): void
  /** The highlight ceiling's meter (`highlightMeter3d`). */
  readonly meter: HighlightMeter3d
  /** setHighlightCeiling turns the highlight ceiling on (the perspective view) or off (top-down). */
  setHighlightCeiling(on: boolean): void
  /** setExposureClock: the time (ms) of the frame about to be drawn, the ceiling's easing clock. */
  setExposureClock(ms: number): void
  /** resetExposure: the next frame drawn takes its own ceiling at once. */
  resetExposure(): void
  /**
   * setScreenFlood: a screen effect's exposure boost (stops, added to the view's exposure before
   * the tone curve) and color filter (multiplying the PQ-encoded color after the LUT, the
   * composite's hue/saturation matrix) for the frames drawn next; null for none (`shieldFlood`).
   */
  setScreenFlood(flood: ScreenFlood | null): void
  /** The last drawn frame's ceiling in stops (0 or less; a GPU read), null while the ceiling is off. */
  readCeilingStops(): number | null
  /**
   * The last drawn frame's meter cells for the export's clip split (`clipMetric.clippedSplit`; GPU
   * reads), with the luminance from which that frame's chain and ceiling draw a clipped grey; null
   * while the ceiling is off.
   */
  readClipCells(): ClipCells | null
  resetCosts(): void
  dispose(): void
}

/** A screen effect's accumulated exposure and color filter (`PostFx3d.setScreenFlood`). */
export interface ScreenFlood {
  /** The exposure boost in stops, the Exposure setting already applied. */
  stops: number
  /** The color filter, per channel (1 passes). */
  filter: readonly [number, number, number]
}

/** The composer's passes, in order, as the playback meter names them. */
export const PASS_NAMES = ['scene', 'outlineMask', 'ao', 'taa', 'afterAo', 'volumetric', 'bloom', 'output', 'grade', 'cas', 'smaa', 'outlineLine'] as const
export type PassName = (typeof PASS_NAMES)[number]
export interface PassCost { calls: number; triangles: number }

/**
 * SDR paper white, in nits: the display-settings object's +0x40, 200 from its constructor (Library
 * display-scale.md section 1, CONFIRMED default; its only direct store). It is psPaperWhite and
 * psPreGradeTonemapAndPaperWhite.z, the PQ normalization on both sides of the LUT.
 */
export const PAPER_WHITE_NITS = 200

/**
 * The game's GTAO reach in world units: the engine setting `OuterWorldRadius` (category
 * "Lighting", default 0.177, `0x140196d60`), inner radius 0; nothing past it occludes.
 */
export const GTAO_OUTER_WORLD_RADIUS = 0.177

/**
 * psSdrGamma: 1 / sdrProgrammaticGamma, whose default is 1.3 and whose only store is its
 * registration (Library display-scale.md section 1, CONFIRMED). The composite raises 0.43 x the
 * graded luminance (Y of XYZ) to it at fixed chromaticity before the display knee (listing
 * 06b11fe7_5dd5e792 lines 1220-1266).
 */
export const SDR_GAMMA = 1 / 1.3

/** ST.2084 (PQ) encode and decode of a value in units of 10000 nits, as the game's composite codes it. */
const PQ_GLSL = `
float pqEncode(float c) {
  float t = pow(max(c, 0.0), 0.1593017578125);
  return pow((18.8515625 * t + 0.8359375) / (1.0 + 18.6875 * t), 78.84375);
}
float pqDecode(float p) {
  float y = pow(max(p, 0.0), 1.0 / 78.84375);
  return pow(max((y - 0.8359375) / (18.8515625 - 18.6875 * y), 0.0), 1.0 / 0.1593017578125);
}`

/**
 * STAND-IN, not game data. Fitted to the five-map tour comparison of 2026-12-05 (game/viewer
 * saturation ratio 1.19 to 1.24). Delete when the real term is found. See docs/TODO.md.
 * Applied by the Grade pass as its last step on the display (sRGB-encoded) color, on every map;
 * live on `window.__it3dGameGrade.uStandInSaturation.value` (1 turns it off).
 */
export const STAND_IN_SATURATION = 1.22

/** The stand-in saturation (`STAND_IN_SATURATION`) on a display color, as the Grade pass applies it. */
export function standInSaturate(rgb: [number, number, number], s: number): [number, number, number] {
  const luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
  return rgb.map((c) => Math.min(Math.max(luma + (c - luma) * s, 0), 1)) as [number, number, number]
}

/**
 * The screen-effect filter of the path without the level grade. No cfxs LUT runs after the tone
 * curve on any map (Library look-audit-exposure.md "Dig M-exposure"), so this pass leaves the color
 * as it is: the former per-channel gain (0.93, 1.02, 1.07, "measured on recordings", no data
 * source) was deleted on 2026-12-02. Without the game grade (no PQ stage in the chain), a screen
 * effect's color filter (`uFilter`) is applied here on the PQ code of the display color, read as
 * the game grade's chain reads its output: display 1 is paper white over 0.43 (INFERRED mapping;
 * the knee and psSdrGamma are not undone). With the game grade (`uGameGradeOn`) the game grade
 * applies it at its own place.
 */
const shaderGrade = {
  name: 'Grade',
  uniforms: { tDiffuse: { value: null }, uGameGradeOn: { value: 0 }, uFilter: { value: new THREE.Vector3(1, 1, 1) }, uPaperWhite: { value: PAPER_WHITE_NITS }, uStandInSaturation: { value: STAND_IN_SATURATION } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uGameGradeOn; uniform vec3 uFilter; uniform float uPaperWhite; uniform float uStandInSaturation; varying vec2 vUv;
${PQ_GLSL}
float toLinear(float c) { return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
float toSrgb(float c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
float filtered(float c, float f, float z) { return toSrgb(pqDecode(pqEncode(toLinear(max(c, 0.0)) * z) * f) / z); }
void main() {
  vec4 c = texture2D(tDiffuse, vUv);
  vec3 rgb = c.rgb;
  if (uGameGradeOn < 0.5 && (uFilter.r != 1.0 || uFilter.g != 1.0 || uFilter.b != 1.0)) {
    float z = uPaperWhite * 1e-4 / 0.43;
    rgb = vec3(filtered(rgb.r, uFilter.r, z), filtered(rgb.g, uFilter.g, z), filtered(rgb.b, uFilter.b, z));
  }
  // STAND-IN saturation (STAND_IN_SATURATION, not game data), the last color step, on the display color.
  rgb = clamp(mix(vec3(dot(rgb, vec3(0.2126, 0.7152, 0.0722))), rgb, uStandInSaturation), 0.0, 1.0);
  gl_FragColor = vec4(rgb, c.a);
}`,
}

/**
 * HDR game grade. OutputPass subsequently performs the sRGB transfer. The two knees are the game's
 * own hardcoded constants (Library tonemap-port.md, CONFIRMED, 2026-11-29), both per channel:
 *  - the pre-grade knee, linear below 10 and easing to 50 (psPreGradeTonemapAndPaperWhite .x/.y,
 *    composite_hdr_0x55953c.asm); was 4 and 100, and a bright red sat in its compressed part on
 *    red alone, which shifted the hue (Streets' red room sign went yellow);
 *  - the display knee after the LUT, linear below 0.65 and easing by 0.45 at rate 3.2059886
 *    (shader literals); was an eye-fit shoulder (0.6, 0.4) on the brightest channel.
 * Paper white (`uPaperWhite`, PAPER_WHITE_NITS) and psSdrGamma (`uSdrGamma`, SDR_GAMMA) are the
 * game's defaults since 2026-12-01 (were 100 and 1). The level's DWS grade (`colorGrade3d`) is
 * lerped into the PQ code by its Weight (feat/color-grade). No cfxs LUT runs on any map (dwsg grade
 * flags "use default" on all 31, the default's HDR slot empty; Library look-audit-exposure.md "Dig
 * M-exposure"), but every SDR bake program still samples the rasterizer globals' display cubes on
 * the graded PQ code (Library livefire-look-audit.md section 1 rows 5 and 6, CONFIRMED there):
 * psLutParameters[2], the Reference Rendering Transform `fb095bd9`, the identity (not drawn), then
 * psLutParameters[4], the HDR Output LUT `ad580ea4` (`hdrOutputLut3d`, `tHdrOutputLut`), with the
 * coordinate rule 0.5 + e (c - 0.5), e = (n - 1)/n. `uHdrOutputLutWeight` (default 1, live on
 * `window.__it3dGameGrade`) switches that stage; it is off until the cube has loaded
 * (`uHdrOutputLutReady`). No highlight ceiling on this path: the game has no such term (Library
 * livefire-look-audit.md section 1.4). Still not drawn (runtime-only, BLOCKED): the
 * hue/saturation matrix and the final gamma scale; and whether an SDR display runs this full SDR
 * curve at all (psLutLerp, Library display-scale.md section 1).
 */
export const GAME_GRADE_FRAGMENT = `
precision highp sampler3D;
uniform sampler2D tDiffuse;
uniform float uExposure;
uniform sampler3D tHdrOutputLut;
uniform float uHdrOutputLutScale;
uniform float uHdrOutputLutWeight;
uniform float uHdrOutputLutReady;
uniform float uPaperWhite;
uniform float uSdrGamma;
uniform vec3 uFilter;
varying vec2 vUv;
${PQ_GLSL}
${DWS_GRADE_GLSL}
float knee(float c) { return c < 10.0 ? c : 10.0 + 40.0 * (1.0 - exp(-(c - 10.0) / 40.0)); }
float displayKnee(float x) { return x < 0.65 ? x : 0.65 + 0.45 * (1.0 - exp(-3.205988645553589 * (x - 0.65))); }
void main() {
  vec4 c = texture2D(tDiffuse, vUv);
  vec3 hdr = max(c.rgb * uExposure, 0.0);
  hdr = vec3(knee(hdr.r), knee(hdr.g), knee(hdr.b));
  float z = uPaperWhite * 1e-4;
  // The ungraded PQ code with the level's DWS grade lerped in by its Weight (colorGrade3d).
  vec3 pq = dwsLutCoord(hdr, z);
  // The HDR Output LUT on the graded PQ code (psLutParameters[4]; [2] is the identity).
  vec3 lut = texture(tHdrOutputLut, 0.5 + uHdrOutputLutScale * (pq - 0.5)).rgb;
  vec3 display = mix(pq, lut, uHdrOutputLutWeight * uHdrOutputLutReady);
  // A screen effect's color filter: the composite's psHueSaturationMatrix, on the PQ code after the LUT.
  vec3 graded = display * uFilter;
  vec3 lin = vec3(pqDecode(graded.r), pqDecode(graded.g), pqDecode(graded.b)) * (0.43 / z);
  // psSdrGamma on the luminance, the chromaticity kept (Rec. 709 primaries: Y = 0.2126 R + 0.7152 G + 0.0722 B).
  float y = dot(lin, vec3(0.2126, 0.7152, 0.0722));
  lin *= y > 0.0 ? pow(y, uSdrGamma) / y : 0.0;
  gl_FragColor = vec4(clamp(vec3(displayKnee(lin.r), displayKnee(lin.g), displayKnee(lin.b)), 0.0, 1.0), c.a);
}`

/** The game grade pass's DWS uniforms (`DWS_GRADE_GLSL`), neutral (Weight 0) until `setDwsGrade`. */
function dwsGradeUniforms(): Record<string, THREE.IUniform> {
  return Object.fromEntries(Object.entries(dwsGradeUniformValues(DWS_GRADE_NEUTRAL)).map(([name, v]) => [name, { value: typeof v === 'number' ? v : new THREE.Vector3(v[0], v[1], v[2]) }]))
}

/** The output shader's first line, after which the highlight ceiling's gain is applied. */
const OUTPUT_READ = 'gl_FragColor = texture2D( tDiffuse, vUv );'

/**
 * graftHighlightCeiling makes the output pass multiply its HDR input by the highlight ceiling's
 * gain (`tCeiling`'s G, 1 or less) before tone mapping, while `uCeilingOn` is 1; at 0 the shader
 * computes exactly what it did before. Throws if three's output shader no longer has the line it
 * grafts after (an upgrade must not drop the ceiling silently).
 */
export function graftHighlightCeiling(output: OutputPass, ceiling: THREE.Texture | null): CeilingUniforms {
  const material = output.material as THREE.ShaderMaterial
  const source = material.fragmentShader
  if (!source.includes(OUTPUT_READ)) throw new Error('three OutputShader changed: the highlight ceiling cannot be grafted')
  material.fragmentShader = source
    .replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse;\nuniform sampler2D tCeiling;\nuniform float uCeilingOn;')
    .replace(OUTPUT_READ, `${OUTPUT_READ}\nif (uCeilingOn > 0.5) gl_FragColor.rgb *= texture2D( tCeiling, vec2( 0.5 ) ).g;`)
  // The pass's uniforms are its material's (the same object): the new ones reach the shader.
  const uniforms = output.uniforms as Record<string, THREE.IUniform>
  const grafted: CeilingUniforms = { tCeiling: { value: ceiling }, uCeilingOn: { value: 0 } }
  Object.assign(uniforms, grafted)
  material.needsUpdate = true
  return grafted
}

/** The output pass's highlight-ceiling uniforms (`graftHighlightCeiling`). */
export interface CeilingUniforms {
  tCeiling: THREE.IUniform<THREE.Texture | null>
  uCeilingOn: THREE.IUniform<number>
}

/** The tone curve of a film look with `tone: 'agx'`; with 'aces' (the default) the view's own curve stays (ACES, set by `lighting`). */
export const FILM_AGX_TONE_MAPPING = THREE.AgXToneMapping

/** The film pass's shader (`filmLook3d`): its uniforms are set from the look each frame. */
function shaderFilm() {
  return {
    name: 'FilmLook',
    uniforms: {
      tDiffuse: { value: null },
      uWarmth: { value: new THREE.Vector3(1, 1, 1) },
      uContrast: { value: 1 },
      uSaturation: { value: 1 },
      uVignette: { value: 0 },
      uGrain: { value: 0 },
      uSeedOffset: { value: new THREE.Vector2(0, 0) },
    },
    vertexShader: shaderGrade.vertexShader,
    fragmentShader: FILM_FRAGMENT,
  }
}

/** buildPostFx builds the passes for scene `scene` as seen by `camera`; `bloom`: the bloom pass starts in the chain. */
export function buildPostFx(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, bloom = true): PostFx3d {
  // The scene's depth stays readable after its render: ambient occlusion compares against it. It
  // carries a stencil (24-bit depth, as before, plus 8 bits): a pickup's outline is drawn only
  // outside the item's own pixels (`itemOutline3d`).
  const depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedInt248Type, undefined, undefined, undefined, undefined, undefined, undefined, THREE.DepthStencilFormat)
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, stencilBuffer: true, depthTexture })
  const composer = new EffectComposer(renderer, target)
  const scenePass = new DepthKeepingRenderPass(scene, camera)
  composer.addPass(scenePass)
  // The bloom leaves out the no-bloom sparks the scene pass drew alone, in the frame's units at
  // the bloom: times the game exposure pass's factor when that pass runs before it.
  const drawScene = scenePass.render.bind(scenePass)
  scenePass.render = ((r: THREE.WebGLRenderer, ...rest: unknown[]) => {
    drawScene(r, ...rest as Parameters<typeof drawScene> extends [unknown, ...infer R] ? R : never)
    const bloomPass = fx.bloom
    if (!(bloomPass instanceof GameBloomPass)) return
    const scale = gameGrade.enabled ? r.toneMappingExposure * Math.pow(2, fx.film?.exposure ?? 0) : 1
    bloomPass.noBloom = scenePass.noBloom ? { texture: scenePass.noBloom, scale } : null
    // The game exposure pass runs before the bloom on the level-grade path: the bloom must not expose again.
    bloomPass.frameExposed = gameGrade.enabled
  }) as typeof scenePass.render
  const outline = new Outline3d(camera)
  composer.addPass(outline.maskPass)
  const gtao = new GtaoScenePass(scene, camera)
  // The game's GTAO radius: engine setting `OuterWorldRadius` 0.177 u (registration 0x140196d60,
  // cbGroundTruthAOConstants.outerWorldRadius @208; no tag overrides it), our units being the game's.
  gtao.updateGtaoMaterial({ radius: GTAO_OUTER_WORLD_RADIUS, thickness: 1, distanceFallOff: 1, scale: 1 })
  gtao.updatePdMaterial({ radius: 6 })
  composer.addPass(gtao)
  // The game's Bruneton haze on the lit surfaces (`atmosphere3d`), from the scene's depth, before
  // the particles; it passes through on maps without it.
  const atmosphere = new AtmospherePass(camera, () => scenePass.depth)
  composer.addPass(atmosphere)
  // The game's TAA (`taa3d`), on the HDR image before the particles, which draw after the resolve
  // on the unjittered camera. Dev toggle `window.__it3dTaa` (off: SMAA, as before).
  // The game's TAA sees its frame already exposed: ours is exposed after it, by the same factor the
  // game exposure pass applies (the view's exposure and a film look's stops).
  const taa = new TaaPass(camera, () => scenePass.depth, (r) => r.toneMappingExposure * Math.pow(2, fx.film?.exposure ?? 0))
  composer.addPass(taa)
  // The game moves its occlusion's noise every frame (frame counter, `gtaoNoiseOffset`) and its
  // TAA averages it; ours moves it on the frames the TAA draws.
  gtao.noiseFrame = () => (taa.jitterFrame ?? null)
  // The outline's mask must not move with the jitter (its line is drawn after the resolve).
  const maskRender = outline.maskPass.render.bind(outline.maskPass)
  outline.maskPass.render = ((...args: Parameters<typeof maskRender>) => taa.withoutJitter(() => maskRender(...args))) as typeof outline.maskPass.render
  // The particles (smoke, sparks, glows) are on `AFTER_AO_LAYER` (`afterAoLayer3d`) so the
  // occlusion does not darken them: this pass alone draws them, on the occluded image.
  const afterAo = new AfterAoPass(scene, camera)
  composer.addPass(afterAo)
  const output = new OutputPass()
  // A full-screen quad has nothing to depth-test or depth-write: the scene's depth must reach
  // ambient occlusion intact (the target it writes to may be the scene's).
  output.material.depthTest = false
  output.material.depthWrite = false
  // THE HIGHLIGHT CEILING. It meters the scene's own image while the scene pass draws it, from a
  // probe three draws first among the transparent objects: the opaque scene (lit surfaces, with
  // their emission marked in alpha, `emissionMark3d`) is complete, no transparent effect
  // (explosion, sparks, muzzle flash, beam, glow) is drawn yet. The output pass applies its gain
  // before tone mapping (1 while off, or when the frame was not metered).
  installEmissionMarks()
  const meter = new HighlightMeter3d()
  const ceilingUniforms = graftHighlightCeiling(output, meter.texture)
  // Off until the scene turns it on (`setHighlightCeiling`, every drawn frame of the perspective view).
  let ceilingOn = false
  let exposureClock = Number.NaN
  /** The scene target the probe meters, while the scene pass draws into it; null otherwise. */
  let armed: THREE.WebGLRenderTarget | null = null
  /** The frame being composed was metered: its output pass applies the ceiling. */
  let meteredFrame = false
  // The probe acts only inside the scene pass, on its own target: every other render of the scene
  // (environment capture, outline mask, top-down image) draws it too and finds it disarmed.
  const probe = makeMeterProbe((r) => {
    const target = armed
    if (!target || r.getRenderTarget() !== target) return
    armed = null
    // The view's own exposure (the film's stops are swapped in at the output pass, and enter here through the chain).
    // FILL: a level LUT's grade is not modelled by the meter (metered as no grade).
    meter.setChain({ exposure: r.toneMappingExposure, film: fx.film })
    meter.update(r, target.texture, exposureClock)
    meteredFrame = true
  })
  scene.add(probe)
  const sceneRender = scenePass.render.bind(scenePass)
  scenePass.render = (r, writeBuffer, readBuffer, deltaTime, maskActive) => {
    // This frame's TAA jitter on the view camera, when the TAA draws (`taa3d`); off again after its resolve.
    taa.beginFrame(scenePass.camera)
    // The particles take their place on the after-occlusion layer before the scene draws (a
    // moved object stays moved; a later walk finds nothing to do).
    moveAfterAoObjects(scene)
    meteredFrame = false
    // RenderPass draws into its READ buffer (or the screen, every later pass off).
    // The game's own grade never reads the ceiling: then nothing is metered (a table and two passes a picture).
    armed = ceilingOn && !gameGrade.enabled && !scenePass.renderToScreen ? readBuffer : null
    // Last frame's occlusion on the indirect light: this draw alone reads it (every other render
    // of the scene, the probe captures, the top-down image, the exposure meter, does not).
    const ao = gtao.indirect
    ao?.setOn(gtao.enabled)
    // The players' occlusion query boxes (`playerQuery3d`): this draw alone sees their layer, so
    // no other render of the scene (exposure meter, outline mask, after-occlusion pass, no-bloom
    // redraw, captures) draws them. Nothing is on the layer unless the queries are on. The map's
    // depth prepass (`depthPrepass3d`) the same way: this draw alone sees its layer.
    const queryMask = camera.layers.mask
    camera.layers.enable(PLAYER_QUERY_LAYER)
    camera.layers.enable(DEPTH_PREPASS_LAYER)
    try {
      // The main scene pass, marked for the instanced batches' own draw list (`mapCull3d`): this
      // render alone, never another render with the same camera (outline mask, exposure meter).
      withMainScenePass(() => withoutHidden(() => withDepthOnce(() => sceneRender(r, writeBuffer, readBuffer, deltaTime, maskActive))))
    } finally {
      camera.layers.mask = queryMask
      armed = null
      ao?.setOn(false)
    }
  }
  // A film look tone maps this pass alone at its exposure (and with AgX when it asks): the
  // renderer's settings are swapped in for the pass and given back after it (the minimap, drawn
  // straight to the screen after the composer, keeps the view's own).
  const outputRender = output.render.bind(output) as (renderer: THREE.WebGLRenderer, ...rest: unknown[]) => void
  output.render = ((renderer: THREE.WebGLRenderer, ...rest: unknown[]) => {
    const film = fx.film
    ceilingUniforms.uCeilingOn.value = ceilingOn && meteredFrame && !gameGrade.enabled ? 1 : 0
    ceilingUniforms.tCeiling.value = meter.texture
    const toneMapping = renderer.toneMapping
    const exposure = renderer.toneMappingExposure
    if (gameGrade.enabled) renderer.toneMapping = THREE.NoToneMapping
    else if (film?.tone === 'agx') renderer.toneMapping = FILM_AGX_TONE_MAPPING
    // A screen effect's exposure boost (`setScreenFlood`), in stops like a film look's.
    renderer.toneMappingExposure = exposure * Math.pow(2, (film?.exposure ?? 0) + floodStops)
    try {
      outputRender(renderer, ...rest)
    } finally {
      renderer.toneMapping = toneMapping
      renderer.toneMappingExposure = exposure
    }
  }) as never
  /** The screen effect's exposure boost in stops (`setScreenFlood`), 0 for none. */
  let floodStops = 0
  // Exposure precedes bloom on the game's path.
  const gameExposure = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uExposure: { value: 1 } },
    vertexShader: shaderGrade.vertexShader,
    fragmentShader: 'uniform sampler2D tDiffuse; uniform float uExposure; varying vec2 vUv; void main() { vec4 c = texture2D(tDiffuse, vUv); gl_FragColor = vec4(c.rgb * uExposure, c.a); }',
  })
  gameExposure.material.depthTest = false
  gameExposure.material.depthWrite = false
  const exposureRender = gameExposure.render.bind(gameExposure)
  gameExposure.render = ((r: THREE.WebGLRenderer, ...rest: unknown[]) => {
    gameExposure.uniforms.uExposure.value = r.toneMappingExposure * Math.pow(2, (fx.film?.exposure ?? 0) + floodStops)
    // No clear: the quad covers its target. After an odd number of swaps (the volumetric pass
    // swaps) its write buffer is the scene's target, and three's autoClear wiped the scene's depth
    // there (depth and stencil, its depth mask is reset to true after every render) before the
    // bloom's light shafts cut on it: every pixel read 1.0 and passed the far cut.
    const autoClear = r.autoClear
    r.autoClear = false
    try {
      exposureRender(r, ...rest as Parameters<typeof exposureRender> extends [unknown, ...infer R] ? R : never)
    } finally {
      r.autoClear = autoClear
    }
  }) as typeof gameExposure.render
  const gameGrade = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uExposure: { value: 1 },
      // The HDR Output LUT (`hdrOutputLut3d`): set when it has loaded; the weight is the live switch.
      tHdrOutputLut: { value: null as THREE.Data3DTexture | null },
      uHdrOutputLutScale: { value: 32 / 33 },
      uHdrOutputLutWeight: { value: 1 },
      uHdrOutputLutReady: { value: 0 },
      uPaperWhite: { value: PAPER_WHITE_NITS },
      uSdrGamma: { value: SDR_GAMMA },
      uFilter: { value: new THREE.Vector3(1, 1, 1) },
      ...dwsGradeUniforms(),
    },
    vertexShader: shaderGrade.vertexShader,
    fragmentShader: GAME_GRADE_FRAGMENT,
  })
  gameGrade.enabled = false
  // The live handle for read-only checks and A/B (the display chain's uniforms; nit-light look
  // scripts). `uHdrOutputLutWeight` switches the HDR Output LUT stage (1 on, 0 off).
  if (typeof window !== 'undefined') (window as { __it3dGameGrade?: Record<string, THREE.IUniform> }).__it3dGameGrade = gameGrade.uniforms
  gameGrade.material.depthTest = false
  gameGrade.material.depthWrite = false
  /** Binds the HDR Output LUT once it has loaded (session-cached; a failed load is tried again at the next grade). */
  const bindHdrOutputLut = () => {
    if (gameGrade.uniforms.uHdrOutputLutReady.value === 1) return
    void loadHdrOutputLut().then((tex) => {
      if (!tex) return
      gameGrade.uniforms.tHdrOutputLut.value = tex
      gameGrade.uniforms.uHdrOutputLutScale.value = (tex.image.width - 1) / tex.image.width
      gameGrade.uniforms.uHdrOutputLutReady.value = 1
    })
  }
  const gameRender = gameGrade.render.bind(gameGrade)
  gameGrade.render = ((r: THREE.WebGLRenderer, ...rest: unknown[]) => {
    gameGrade.uniforms.uExposure.value = 1
    gameRender(r, ...rest as Parameters<typeof gameRender> extends [unknown, ...infer R] ? R : never)
  }) as typeof gameGrade.render
  composer.addPass(output)
  // Image grading, between output and anti-aliasing: the outline, after, keeps its color.
  const grade = new ShaderPass(shaderGrade)
  // Same rule as output: the full-screen quad has nothing to depth-test or depth-write, the
  // scene's depth must reach ambient occlusion intact.
  grade.material.depthTest = false
  grade.material.depthWrite = false
  // STAND-IN: the stand-in saturation is live on the game grade handle too (the same uniform object).
  gameGrade.uniforms.uStandInSaturation = grade.uniforms.uStandInSaturation
  composer.addPass(grade)
  // Anti-aliasing of the image in screen colors, before the outline's line (which must stay the
  // last pass: it draws over the image).
  // Same rule as output: depending on which passes are active, its target may be the scene's,
  // whose depth must not be overwritten by the full-screen quad.
  const smaa = new SMAAPass(1, 1) as SMAAPass & { materialBlend: THREE.ShaderMaterial }
  smaa.materialBlend.depthTest = false
  smaa.materialBlend.depthWrite = false
  // The game's sharpening after its TAA (`cas3d`), on the display image, at SMAA's place; its
  // strength is the viewer's Sharpening setting (persisted, read here before the first render).
  const cas = new CasPass()
  cas.enabled = false
  cas.setSharpening(readStoredNumber(SHARPENING_KEY, SHARPENING_DEFAULT, isSharpening))
  const stopSharpening = subscribePreference(SHARPENING_KEY, (raw) => {
    const value = Number(raw)
    if (isSharpening(value)) cas.setSharpening(value)
  })
  composer.addPass(cas)
  composer.addPass(smaa)
  composer.addPass(outline.linePass)
  // The HUD's additive light over the finished image, as the game's composite adds its UI (`hudLight3d`).
  const hudLight = new HudLightPass()
  composer.addPass(hudLight)
  // DEV A/B (taa3d): a frame the TAA draws skips SMAA and draws the sharpening. Both draw in the
  // first render (the warm-up), so switching either way links nothing; the camera's jitter is
  // taken off whatever happens.
  let warmed = false
  const composerRender = composer.render.bind(composer)
  composer.render = (deltaTime?: number) => {
    const smaaOn = smaa.enabled
    const taaFrame = taa.enabled && taaWanted() && scenePass.camera === camera
    if (smaaOn && warmed && taaFrame) smaa.enabled = false
    cas.enabled = taa.enabled && (taaFrame || !warmed)
    // Drawn while the HUD has light, and in the first render (the warm-up), which links its program.
    hudLight.enabled = hudLight.active || !warmed
    warmed = true
    try {
      composerRender(deltaTime)
    } finally {
      smaa.enabled = smaaOn
      cas.enabled = false
      taa.endFrame()
    }
  }
  const costs = Object.fromEntries(PASS_NAMES.map((n) => [n, { calls: 0, triangles: 0 }])) as Record<PassName, PassCost>
  const passMs = Object.fromEntries(PASS_NAMES.map((n) => [n, 0])) as Record<PassName, number>
  // Not metered apart, so counted in no pass (draws) and timed in none (GPU): the game exposure and
  // game grade passes (a map with a dwsg grade), the depth of field, the film pass.
  const gpu = new PassGpuTimer(renderer)
  const metered: [PassName, Meterable][] = [['scene', scenePass], ['outlineMask', outline.maskPass], ['ao', gtao], ['taa', taa], ['afterAo', afterAo], ['output', output], ['grade', grade], ['cas', cas], ['smaa', smaa], ['outlineLine', outline.linePass]]
  for (const [name, pass] of metered) meterPass(renderer, pass, costs[name], passMs, gpu, name)
  /** The drawer's bloom setting (`setBloom`), which a film look overrides while it is set. */
  let drawerBloom = bloom
  /** The look object last set, to resolve it once rather than every frame. */
  let filmSource: FilmLook | null = null
  /** The level's bloom (`setLevelBloom`), null for the view's glow. */
  let levelBloom: GameBloomSettings | null = null
  /** The level's crepuscular rays and its sun (`setLightShafts`). */
  let levelShafts: LightShaftSettings | null = null
  let shaftSun: THREE.DirectionalLight | null = null
  const towardSun = new THREE.Vector3()
  const shaftView = {
    camera,
    towardSun: () => (shaftSun ? towardSun.copy(shaftSun.position).sub(shaftSun.target.position) : null),
    depth: () => scenePass.depth,
  }
  type Mutable = { bloom: GlowBloomPass | GameBloomPass | null; film: FilmLookSettings | null; filmPass: ShaderPass | null; dof: DofPass | null }
  const self = (): Mutable => fx as unknown as Mutable
  /**
   * syncBloom puts the bloom pass in or out for the drawer's setting and the film look, at the
   * strength the look asks: the level's bloom while one is set and no film look is, else the glow.
   */
  const syncBloom = () => {
    const s = self()
    const on = drawerBloom || s.film !== null
    const game = on && levelBloom !== null && s.film === null
    const kindChanged = s.bloom !== null && (s.bloom instanceof GameBloomPass) !== game
    if (s.bloom && (!on || kindChanged)) {
      composer.removePass(s.bloom)
      s.bloom.dispose()
      s.bloom = null
      gpu.forget('bloom')
      costs.bloom.calls = costs.bloom.triangles = 0
    }
    if (on && !s.bloom) {
      const pass = game && levelBloom ? new GameBloomPass(levelBloom) : new GlowBloomPass()
      meterPass(renderer, pass, costs.bloom, passMs, gpu, 'bloom')
      // The glow is part of the scene the lens sees: it goes before the depth of field.
      composer.insertPass(pass, composer.passes.indexOf(s.dof ?? (gameGrade.enabled ? gameGrade : output)))
      s.bloom = pass
    }
    if (s.bloom instanceof GameBloomPass && levelBloom && s.bloom.settings !== levelBloom) s.bloom.setSettings(levelBloom)
    if (s.bloom instanceof GameBloomPass) {
      s.bloom.lightShafts = levelShafts
      s.bloom.shaftView = shaftView
    }
    if (s.bloom instanceof GlowBloomPass) s.bloom.strength = s.film ? s.film.bloom : BLOOM_STRENGTH
  }
  const fx: PostFx3d = {
    composer,
    volumetric: null,
    setVolumetric(fog, lights, sun, tileOf) {
      const s = fx as { volumetric: VolumetricPass | null }
      if (!fog) {
        if (s.volumetric) { composer.removePass(s.volumetric); s.volumetric.dispose(); s.volumetric = null; gpu.forget('volumetric') }
        return
      }
      if (!s.volumetric) {
        s.volumetric = new VolumetricPass(camera, () => scenePass.depth, sun)
        meterPass(renderer, s.volumetric, costs.volumetric, passMs, gpu, 'volumetric')
        // After the after-occlusion pass: the volumetric light is not a particle the occlusion
        // must not darken, and it reads the frame's image with the particles in it.
        composer.insertPass(s.volumetric, composer.passes.indexOf(afterAo) + 1)
      }
      s.volumetric.setFog(fog, lights, tileOf)
    },
    gtao,
    setIndirectAo(ao) {
      gtao.indirect = ao
    },
    afterAo,
    bloom: null,
    grade,
    output,
    hudLight,
    smaa,
    taa,
    cas,
    outline,
    costs,
    passMs,
    gpu,
    dof: null,
    film: null,
    filmPass: null,
    meter,
    setLevelGrade(on) {
      if (on) bindHdrOutputLut()
      if (on !== gameGrade.enabled) {
        gameGrade.enabled = on
        if (!on) meter.reset() // not metered while the grade was on: the next picture takes its own ceiling
        if (on) {
          composer.insertPass(gameGrade, composer.passes.indexOf(output))
          composer.insertPass(gameExposure, composer.passes.indexOf(fx.bloom ?? fx.dof ?? gameGrade))
        } else {
          composer.removePass(gameExposure)
          composer.removePass(gameGrade)
        }
      }
      grade.uniforms.uGameGradeOn.value = on ? 1 : 0
    },
    setDwsGrade(dws) {
      const u = gameGrade.uniforms
      for (const [name, value] of Object.entries(dwsGradeUniformValues(dws ?? DWS_GRADE_NEUTRAL))) {
        if (typeof value === 'number') u[name].value = value
        else (u[name].value as THREE.Vector3).set(value[0], value[1], value[2])
      }
    },
    setHighlightCeiling(on) {
      if (on && !ceilingOn) meter.reset()
      ceilingOn = on
    },
    setExposureClock(ms) {
      exposureClock = ms
    },
    resetExposure() {
      meter.reset()
    },
    setScreenFlood(flood) {
      // Read-only check handle: the flood the next frame draws (null for none), with the frame time.
      if (typeof window !== 'undefined') (window as { __it3dScreenFlood?: { flood: ScreenFlood | null; at: number } }).__it3dScreenFlood = { flood, at: performance.now() }
      floodStops = flood?.stops ?? 0
      const [r, g, b] = flood?.filter ?? [1, 1, 1]
      ;(gameGrade.uniforms.uFilter.value as THREE.Vector3).set(r, g, b)
      ;(grade.uniforms.uFilter.value as THREE.Vector3).set(r, g, b)
    },
    readCeilingStops() {
      return ceilingOn && !gameGrade.enabled ? meter.readStops(renderer) : null
    },
    readClipCells() {
      if (!ceilingOn || gameGrade.enabled) return null
      const cells = meter.readCells(renderer)
      if (!cells) return null
      // The output pass multiplies the HDR color by the ceiling's gain before tone mapping: a
      // surface clips from the chain's clip luminance divided by that gain.
      const gain = Math.pow(2, meter.readStops(renderer))
      return { x: cells.x, y: cells.y, lum: cells.lum, share: cells.share, clipAt: clipLuminance(cells.chain, CLIP_LEVEL) / gain }
    },
    setBloom(on) {
      drawerBloom = on
      syncBloom()
    },
    setLevelBloom(settings) {
      if (settings === levelBloom) return
      levelBloom = settings
      syncBloom()
    },
    setLightShafts(settings, sun) {
      levelShafts = settings
      shaftSun = sun
      syncBloom()
    },
    setFilmLook(look, scriptMs = 0) {
      const s = self()
      if (!look) {
        if (!s.film) return
        filmSource = null
        s.film = null
        if (s.filmPass) {
          composer.removePass(s.filmPass)
          s.filmPass.dispose()
          s.filmPass = null
        }
        syncBloom()
        return
      }
      if (look !== filmSource || !s.film) {
        filmSource = look
        s.film = resolveFilmLook(look)
        if (!s.filmPass) {
          const pass = new ShaderPass(shaderFilm())
          // Same rule as grading: a full-screen quad has nothing to depth-test or depth-write.
          pass.material.depthTest = false
          pass.material.depthWrite = false
          // After anti-aliasing (SMAA would read grain as edges), before the outline's line,
          // which keeps its exact color: neither vignette nor grain touches it.
          composer.insertPass(pass, composer.passes.indexOf(outline.linePass))
          s.filmPass = pass
        }
        const u = s.filmPass.uniforms
        ;(u.uWarmth.value as THREE.Vector3).set(...warmthGain(s.film.warmth))
        u.uContrast.value = s.film.contrast
        u.uSaturation.value = s.film.saturation
        u.uVignette.value = s.film.vignette
        u.uGrain.value = s.film.grain
        syncBloom()
      }
      ;(s.filmPass!.uniforms.uSeedOffset.value as THREE.Vector2).set(...seedOffset(filmSeed(scriptMs)))
    },
    setLens(lens) {
      const s = self()
      if (!lens) {
        if (s.dof) {
          composer.removePass(s.dof)
          s.dof.dispose()
          s.dof = null
        }
        return
      }
      if (!s.dof) {
        const pass = new DofPass(camera, () => scenePass.depth)
        composer.insertPass(pass, composer.passes.indexOf(gameGrade.enabled ? gameGrade : output))
        s.dof = pass
      }
      s.dof.focusDistance = lens.focusDistance
      s.dof.aperture = lens.aperture
    },
    resetCosts() {
      for (const name of PASS_NAMES) { costs[name].calls = costs[name].triangles = 0; passMs[name] = 0 }
    },
    dispose() {
      fx.setVolumetric(null, [], new THREE.DirectionalLight())
      fx.setLens(null)
      fx.setFilmLook(null)
      fx.setBloom(false)
      gpu.dispose()
      meter.dispose()
      probe.removeFromParent()
      probe.geometry.dispose()
      ;(probe.material as THREE.Material).dispose()
      outline.dispose()
      gtao.dispose()
      taa.dispose()
      stopSharpening()
      cas.dispose()
    hudLight.dispose()
      gameExposure.dispose()
      gameGrade.dispose()
      grade.dispose()
      // `composer.dispose` frees its own two buffers and none of its passes'. The buffers alone, for
      // these: their materials' programs stay linked for the next match.
      scenePass.dispose()
      atmosphere.releaseTarget()
      for (const t of [smaa.edgesRT, smaa.weightsRT, smaa.areaTexture, smaa.searchTexture]) t.dispose()
      composer.dispose()    },
  }
  fx.setBloom(bloom)
  return fx
}

type Meterable = { render: (...args: never[]) => void }

/**
 * meterPass wraps a pass's `render` to add what it drew (`renderer.info`, which the scene resets
 * once per frame) to `cost`, and to time it on the GPU as `name` (a no-op on frames not timed).
 */
function meterPass(renderer: THREE.WebGLRenderer, pass: Meterable, cost: PassCost, ms: Record<PassName, number>, gpu: PassGpuTimer, name: PassName): void {
  const render = pass.render.bind(pass) as (...args: unknown[]) => void
  pass.render = ((...args: unknown[]) => {
    const info = renderer.info.render
    const calls = info.calls
    const triangles = info.triangles
    gpu.enter(name)
    const t0 = performance.now()
    try {
      render(...args)
    } finally {
      gpu.leave(name)
      ms[name] += performance.now() - t0 // the record, not a copy: the slow-frame log reads it
    }
    cost.calls += info.calls - calls
    cost.triangles += info.triangles - triangles
  }) as never
}

/**
 * DepthKeepingRenderPass — the scene's render pass, which records the depth texture of the target
 * it draws into (the compositor swaps its two targets, so which one holds the scene changes): the
 * depth of field reads the scene's depth from it.
 */
class DepthKeepingRenderPass extends RenderPass {
  depth: THREE.DepthTexture | null = null
  /**
   * The no-bloom sparks alone (`noBloomMeshes`), drawn again after the scene into their own
   * buffer, depth-tested against the scene's depth; the bloom subtracts it (`GameBloomPass.noBloom`).
   * Null when none drew this frame.
   */
  noBloom: THREE.Texture | null = null
  /** One buffer per scene depth texture (the compositor's two targets each carry their own). */
  private readonly noBloomTargets = new Map<THREE.DepthTexture, THREE.WebGLRenderTarget>()

  render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean,
  ): void {
    this.depth = this.renderToScreen ? null : readBuffer.depthTexture
    // Drawing straight to the screen (every later pass off), the after-occlusion objects
    // (the particles) are drawn with the scene: their layer is enabled for the whole draw, the
    // camera's mask restored after. Into a buffer, the scene pass keeps layer 0 alone.
    const savedMask = this.renderToScreen ? this.camera.layers.mask : 0
    if (this.renderToScreen) this.camera.layers.enable(AFTER_AO_LAYER)
    try {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive)
      this.noBloom = null
      const depth = this.depth
      if (!depth || noBloomMeshes.size === 0) return
      const live = [...noBloomMeshes].filter((m) => m.visible && m.parent && (m.geometry as THREE.InstancedBufferGeometry).instanceCount > 0)
      if (live.length === 0) return
      let t = this.noBloomTargets.get(depth)
      if (t && (t.width !== readBuffer.width || t.height !== readBuffer.height)) {
        // Disposing a target disposes its depth texture: detach the scene's first.
        t.depthTexture = null
        t.dispose()
        t = undefined
      }
      if (!t) {
        t = new THREE.WebGLRenderTarget(readBuffer.width, readBuffer.height, { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: true, depthTexture: depth })
        this.noBloomTargets.set(depth, t)
      }
      const autoClear = renderer.autoClear
      const clear = new THREE.Color()
      renderer.getClearColor(clear)
      const clearAlpha = renderer.getClearAlpha()
      renderer.autoClear = false
      renderer.setRenderTarget(t)
      renderer.setClearColor(0x000000, 0)
      renderer.clear(true, false, false)
      // The no-bloom sparks are on the after-occlusion layer (the scene pass does not draw it):
      // enable it around the redraw alone, the camera's mask restored after.
      const redrawMask = this.camera.layers.mask
      this.camera.layers.enable(AFTER_AO_LAYER)
      try {
        for (const m of live) renderer.render(m, this.camera)
      } finally {
        this.camera.layers.mask = redrawMask
      }
      renderer.setClearColor(clear, clearAlpha)
      renderer.autoClear = autoClear
      this.noBloom = t.texture
    } finally {
      if (this.renderToScreen) this.camera.layers.mask = savedMask
    }
  }

  override dispose(): void {
    for (const t of this.noBloomTargets.values()) {
      t.depthTexture = null
      t.dispose()
    }
    this.noBloomTargets.clear()
    super.dispose()
  }
}

/**
 * GtaoScenePass — a GTAO pass that reuses the main pass's depth instead of re-rendering the
 * scene into a normal material: every frame it is handed the depth of the target the scene's
 * render just wrote (the compositor swaps its targets between passes), and normals are
 * reconstructed from it. GTAO's own target and normal material, set up for that re-render, no
 * longer have a role.
 *
 * The occlusion is multiplied into the frame's image IN PLACE, in its own read buffer
 * (`needsSwap` is false): the blend reads the denoised occlusion map and the image already
 * holds the scene, so the upstream copy-then-blend into the write buffer collapses to one
 * blend, with no clear. The target's color is multiplied by the occlusion (the blend's color
 * factors multiply the image by the map), and its alpha is left exactly as it was (the map's
 * alpha is 1 through every stage and the blend's alpha factors multiply the image's alpha by
 * it). The blend does not sample the depth texture (it samples the occlusion map alone). The
 * other GTAO output modes (its debug views) fall back to this Default: with no buffer swap, a
 * debug image written into the write buffer would reach no later pass.
 */
/** The noise read in three's GTAO and Poisson denoise shaders, which `graftNoiseOffset` moves. */
const NOISE_UV = 'vec2 noiseUv = vUv * resolution / noiseResolution;'

/**
 * graftNoiseOffset makes a GTAO-family shader read its noise texture `offset` texels further (a
 * uniform). Throws if three's shader no longer has the line (an upgrade must not drop it silently).
 */
function graftNoiseOffset(material: THREE.ShaderMaterial, offset: THREE.IUniform<THREE.Vector2>): void {
  const source = material.fragmentShader
  if (!source.includes(NOISE_UV)) throw new Error('three GTAO shader changed: the noise offset cannot be grafted')
  material.fragmentShader = source
    .replace('uniform sampler2D tNoise;', 'uniform sampler2D tNoise;\nuniform vec2 uNoiseOffset;')
    .replace(NOISE_UV, 'vec2 noiseUv = (vUv * resolution + uNoiseOffset) / noiseResolution;')
  material.uniforms.uNoiseOffset = offset
  material.needsUpdate = true
}

/**
 * graftEvery makes the denoise shader draw one pixel in `every` x `every`: its texel (x, y) is the
 * screen's pixel (every x, every y), read and denoised as the full-size pass would. The map's
 * occlusion store keeps those pixels alone (`indirectAo3d`), so at 2 three of every four denoised
 * pixels were thrown away. Throws if three's shader no longer has one main.
 */
export function graftEvery(material: THREE.ShaderMaterial, every: THREE.IUniform<number>): void {
  const [head, body, more] = material.fragmentShader.split('void main() {')
  if (body === undefined || more !== undefined) throw new Error('three denoise shader changed: it cannot be drawn at the store size')
  material.fragmentShader = `uniform float uEvery;\n${head}void main() {\n  vec2 at = (floor(gl_FragCoord.xy) * uEvery + 0.5) / resolution;${body.replace(/\bvUv\b/g, 'at')}`
  material.uniforms.uEvery = every
  material.needsUpdate = true
}

/** The lines of three's GTAO shader `graftRigExclusion` edits (the sample test appears twice). */
const GTAO_VIEW_POS = 'vec3 viewPos = getViewPosition(vUv, depth);'
const GTAO_SAMPLE_TEST = 'if (abs(viewDelta.z) < thickness) {'
const GTAO_THICKNESS = 'uniform float thickness;'

/**
 * graftRigExclusion keeps the first-person rig out of a GTAO shader: a pixel nearer than
 * `reach` (the view depth of the rig's farthest point, `FirstPersonArms3d.viewReach`; 0 with no
 * rig shown) takes no occlusion, and a sample landing on one occludes nothing. The rig is held
 * camera-locked a few tenths of a unit in front of the eye, inside the occlusion's thickness, so
 * three's GTAO counted it as an occluder of the wall behind: a dark halo around the gun on any
 * near wall, and, since the indirect light reads last frame's occlusion reprojected
 * (`indirectAo3d`), a lighter blocky trail where the wall had been behind the gun (Jordan's
 * recording `weird_shadow_issue.mp4`, Live Fire 19628ee2 at 28 s, 2026-12-07). Throws if three's
 * shader no longer has the lines.
 */
export function graftRigExclusion(material: THREE.ShaderMaterial, reach: THREE.IUniform<number>): void {
  const source = material.fragmentShader
  if (!source.includes(GTAO_THICKNESS) || !source.includes(GTAO_VIEW_POS) || source.split(GTAO_SAMPLE_TEST).length !== 3) {
    throw new Error('three GTAO shader changed: the first-person rig cannot be kept out of the occlusion')
  }
  material.fragmentShader = source
    .replace(GTAO_THICKNESS, `${GTAO_THICKNESS}\nuniform float uRigReach;`)
    .replace(GTAO_VIEW_POS, `${GTAO_VIEW_POS}\n      if (-viewPos.z < uRigReach) { gl_FragColor = vec4(1.0); return; }`)
    .split(GTAO_SAMPLE_TEST)
    .join('if (abs(viewDelta.z) < thickness && -sampleSceneViewPos.z >= uRigReach) {')
  material.uniforms.uRigReach = reach
  material.needsUpdate = true
}

/**
 * gtaoNoiseOffset: the game's per-frame GTAO noise draw (`0x1405dbb54`, called from `0x1408d92b8`
 * with the frame counter `0x14494ab0c`): seed = noise width ^ frame, two steps of the LCG
 * `x * 1664525 + 1013904223`, each `(x >> 16) / 65535`. CONFIRMED to `noiseOffsets`; the scaling
 * of the pair by the noise texture's width is INFERRED (`noiseOffsets` is a uint2 beside
 * `noiseTextureWidth`). The width here is the game's blue noise's, not read: 64 (our denoise
 * noise's), INFERRED; only the pair's spread matters, each texture takes it times its own width.
 */
export function gtaoNoiseOffset(frame: number, noiseWidth = 64): [number, number] {
  let x = (noiseWidth ^ frame) >>> 0
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0
  const u = (x >>> 16) / 65535
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0
  const v = (x >>> 16) / 65535
  return [Math.min(u, 0.999999), Math.min(v, 0.999999)]
}

class GtaoScenePass extends GTAOPass {
  /** The map's occlusion store: while set, the occlusion goes there (`indirectAo3d`), not over the image. */
  indirect: IndirectAo | null = null
  /**
   * The frame whose noise offsets the occlusion and its denoise draw with (`gtaoNoiseOffset`, the
   * game's per-frame blue-noise offsets), or null for none: the TAA's frame on the frames it
   * draws, so the TAA averages the noise away as the game's does; null otherwise (SMAA frames keep
   * the still pattern, which no temporal filter of ours would average).
   */
  noiseFrame: () => number | null = () => null
  /** The view depth of the shown first-person rig's farthest point, 0 with none (`graftRigExclusion`). */
  rigReach: () => number = () => 0
  private readonly rigReachUniform = { value: 0 }
  private readonly gtaoOffset = { value: new THREE.Vector2() }
  private readonly pdOffset = { value: new THREE.Vector2() }
  private readonly pdEvery = { value: 1 }
  /** The denoised occlusion at the map store's size (`IndirectAo.keep`). */
  private readonly kept = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false })

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    super(scene, camera, 1, 1)
    const interne = this as unknown as { normalRenderTarget: THREE.WebGLRenderTarget }
    interne.normalRenderTarget.dispose()
    this.normalMaterial.dispose()
    this.needsSwap = false
    // The noise read moves by a whole-texel offset (made at load: the programs carry the uniform
    // from their first compile; the offset is a uniform, no recompile).
    graftNoiseOffset(this.gtaoMaterial, this.gtaoOffset)
    graftNoiseOffset(this.pdMaterial, this.pdOffset)
    graftEvery(this.pdMaterial, this.pdEvery)
    graftRigExclusion(this.gtaoMaterial, this.rigReachUniform)
  }

  render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    _deltaTime: number,
    _maskActive: boolean,
  ): void {
    const depth = readBuffer.depthTexture
    if (!depth) return // no depth to compare against: no occlusion this frame
    // The size the map's store keeps; with a store that fits nothing, there is no occlusion to compute.
    const image = depth.image as { width: number; height: number }
    const keep = this.indirect?.keep(renderer, image.width, image.height)
    if (this.indirect && !keep) return
    this.setGBuffer(depth, undefined)
    const frame = this.noiseFrame()
    const [u, v] = frame === null ? [0, 0] : gtaoNoiseOffset(frame)
    const sizeOf = (t: THREE.Texture | null | undefined) => (t?.image as { width?: number } | undefined)?.width ?? 1
    const gw = sizeOf(this.gtaoMaterial.uniforms.tNoise.value as THREE.Texture | null)
    const pw = sizeOf(this.pdMaterial.uniforms.tNoise.value as THREE.Texture | null)
    this.gtaoOffset.value.set(Math.floor(u * gw), Math.floor(v * gw))
    this.pdOffset.value.set(Math.floor(u * pw), Math.floor(v * pw))
    this.rigReachUniform.value = this.rigReach()
    // The AO, then its denoise, into GTAO's own targets (as the upstream pass).
    const cam = this.camera as THREE.PerspectiveCamera
    this.gtaoMaterial.uniforms.cameraNear.value = cam.near
    this.gtaoMaterial.uniforms.cameraFar.value = cam.far
    this.gtaoMaterial.uniforms.cameraProjectionMatrix.value.copy(cam.projectionMatrix)
    this.gtaoMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(cam.projectionMatrixInverse)
    this.gtaoMaterial.uniforms.cameraWorldMatrix.value.copy(cam.matrixWorld)
    this.renderPass(renderer, this.gtaoMaterial, this.gtaoRenderTarget, 0xffffff, 1.0)
    this.pdMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(this.camera.projectionMatrixInverse)
    // With the map's store: the occlusion is kept for the next frame's indirect light, and the
    // image is left as drawn. Only the pixels the store keeps are denoised (`graftEvery`).
    if (this.indirect && keep) {
      this.pdEvery.value = keep.scale
      this.kept.setSize(keep.width, keep.height)
      this.renderPass(renderer, this.pdMaterial, this.kept, 0xffffff, 1.0)
      // Raised to the game's finalIntensity (High, the engine default; `GTAO_FINAL_INTENSITY`).
      this.indirect.store(renderer, this.kept.texture, depth, cam, GTAO_FINAL_INTENSITY)
      return
    }
    this.pdEvery.value = 1
    this.renderPass(renderer, this.pdMaterial, this.pdRenderTarget, 0xffffff, 1.0)
    // The Default output, in place: the occlusion multiplied into the frame's image.
    this.blendMaterial.uniforms.intensity.value = this.blendIntensity
    this.blendMaterial.uniforms.tDiffuse.value = this.pdRenderTarget.texture
    this.renderPass(renderer, this.blendMaterial, this.renderToScreen ? null : readBuffer)
  }

  dispose(): void {
    this.kept.dispose()
    super.dispose()
  }
}

/** The frames the after-occlusion pass drew each way (the lead's counter, updated in place). */
declare global {
  interface Window {
    /** `{ flat: frames drawn through the flat list, full: frames drawn through the whole scene, objects: the last list's length }` */
    __it3dAfterAo?: { flat: number; full: number; objects: number }
    /** Live A/B switch for the flat list (default on): set it to `false` to force the full render. */
    __it3dAfterAoFlat?: boolean
  }
}
const AFTER_AO_COUNTER = { flat: 0, full: 0, objects: 0 }
/** The borrowed-children warning was printed (once per session). */
let afterAoSwapWarned = false
try { window.__it3dAfterAo = AFTER_AO_COUNTER } catch { /* no window (tests) */ }

/**
 * AfterAoPass — the particles on `AFTER_AO_LAYER` (`afterAoLayer3d`: the smoke, the sparks, the
 * glows), drawn on the frame's image as it stands — the ambient occlusion already multiplied
 * into it — without clearing, so the occlusion never darkens them. The camera sees the layer
 * alone (its mask restored after), and the pass does not swap the compositor's buffers
 * (`needsSwap` is false): the image it draws on is the one every later pass reads. It runs every
 * frame whether or not the occlusion pass is on: the scene pass does not draw the layer either
 * way, and this pass is the only one that does.
 *
 * FLAT LIST (the fast path, `afterAoList`): the scene pass's walk of the scene collected this
 * frame's after-occlusion objects and lights in walk order; this pass renders the scene with its
 * `children` temporarily set to that list, so three's `projectObject` walks only those few
 * objects instead of the whole scene graph. The REAL scene is rendered (not a proxy scene):
 * three keeps one render state and one light state per Scene, and a lit material remembers the
 * light-state version it last saw — a proxy's different version would send every material drawn
 * in both this pass and the scene pass through `getProgram` on every switch, twice a frame. The
 * swap lasts only for the draw (children and `matrixWorldAutoUpdate` restored in a `finally`);
 * nothing is reparented (three's `projectObject` reads no parent, and the list objects'
 * `matrixWorld` is already current — the real matrices stay valid for the next render). The list
 * comes from this frame's walk alone (never a list cached across frames: a player hidden this
 * frame and shown the next must not be missed). The `renderToScreen` branch keeps the full
 * render (it draws layer 0 too, where the list does not reach). Switched off with
 * `window.__it3dAfterAoFlat = false` (default on). Where three keeps the scene's flat list of what
 * draws (`afterAoAlone`), nothing is swapped: three is handed the pass's objects for its next render
 * (`drawNext`).
 */
class AfterAoPass extends Pass {
  needsSwap = false
  private readonly scene: THREE.Scene
  private readonly camera: THREE.PerspectiveCamera

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    super()
    this.scene = scene
    this.camera = camera
  }

  render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    _deltaTime: number,
    _maskActive: boolean,
  ): void {
    const autoClear = renderer.autoClear
    const mask = this.camera.layers.mask
    // The scene's background (the sky box, or a color) is drawn first by any render of the scene,
    // whatever autoClear says: here it would paint over the finished image. The pass draws the
    // particles alone, so the background is off for its draw.
    const background = this.scene.background
    let flat: readonly THREE.Object3D[] | null = null
    renderer.autoClear = false
    try {
      if (!this.renderToScreen) {
        this.scene.background = null
        // The walk ran right before the scene pass drew: this is this frame's list.
        flat = typeof window !== 'undefined' && window.__it3dAfterAoFlat !== false ? afterAoList() : null
        if (flat !== null) {
          const scene = this.scene
          const kids = scene.children
          const auto = scene.matrixWorldAutoUpdate
          const listed = flat.length
          const alone = afterAoAlone() ? flat : null
          scene.matrixWorldAutoUpdate = false
          if (alone === null) {
            scene.children = flat as THREE.Object3D[]
            forgetShown(scene)
          }
          try {
            this.camera.layers.set(AFTER_AO_LAYER)
            renderer.setRenderTarget(readBuffer)
            // The scene's lights are on this layer too (one light state for every pass:
            // `seenAfterAo`), at zero here: the particles and see-through surfaces get no
            // direct light, as before.
            withoutHidden(() => withLightsDark(scene, () => {
              if (alone !== null) drawNext(alone)
              renderer.render(scene, this.camera)
            }))
          } finally {
            // A scene.add / scene.remove during the draw (a render hook) would have acted on the
            // borrowed list and is lost at restore: say so once, it would need the full render.
            if (alone !== null) drawNext(null)
            else if (scene.children.length !== listed && !afterAoSwapWarned) {
              afterAoSwapWarned = true
              console.warn('postFx3d: the scene changed its children during the after-occlusion draw; that change was lost')
            }
            if (alone === null) scene.children = kids
            scene.matrixWorldAutoUpdate = auto
          }
        } else {
          this.camera.layers.set(AFTER_AO_LAYER)
          renderer.setRenderTarget(readBuffer)
          withLightsDark(this.scene, () => renderer.render(this.scene, this.camera))
        }
      } else {
        // Defensive: the pass is never the last enabled one in the view's chain (the output
        // pass runs after it), but if it were, the particles go on the scene straight to the
        // screen (layer 0 and the after-occlusion layer).
        this.camera.layers.set(0)
        this.camera.layers.enable(AFTER_AO_LAYER)
        renderer.setRenderTarget(null)
        withLightsDark(this.scene, () => renderer.render(this.scene, this.camera))
      }
    } finally {
      this.scene.background = background
      this.camera.layers.mask = mask
      renderer.autoClear = autoClear
      if (flat !== null) {
        AFTER_AO_COUNTER.flat++
        AFTER_AO_COUNTER.objects = flat.length
      } else {
        AFTER_AO_COUNTER.full++
      }
    }
  }

  dispose(): void {}
}
