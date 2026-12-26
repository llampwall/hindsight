// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mapModel.ts — THE 3D MAP: the GLB from the local cache (`cmd/mapfond-build --maillage`), its
 * materials and its ray-casting index.
 *
 * One glTF primitive per game material; its extras (melange, shader, couches) come from the
 * `mat ` tag. Three families: structure, decor (`decor*` nodes), and what the game layers over
 * what is behind it (light maps, decals: non-zero melange; glass: `vitre`). The `ombre*` nodes
 * are projectors and shadow proxies the game does not draw. Structure, drawn front-face only,
 * has its back drawn separately, dark and pulled back (`backFaces3d`).
 *
 * The match variant's object layer (`loadLayerModel`) is a GLB in the same format: it goes
 * through the same preparation (families, inspector labels, `ombre*` nodes, index), and reuses
 * the map's baked light instead of carrying its own.
 */
import { drawOnce } from './singlePass3d'
import { type GameGlass, type GameGlassMaps, gameGlassKey, gameGlassMaterial, readGameGlass, readGlassMaps, setGlassMap } from './gameGlass3d'
import * as THREE from 'three'
import { LoadingManager } from 'three'
import { GLTFLoader, type GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { acceleratedRaycast, computeBoundsTree } from 'three-mesh-bvh'

import { buildBackFaces } from './backFaces3d'
import { bvhCacheBytes, deserializeBVHCache, MAX_BVH_SIDECAR_BYTES, serializeBVHCache } from './bvhCache'
import { forgeSkyColorOf, globalCubeOf, levelExposureStops, lireCiel, skyCubeOf, sunColorOf, sunIntensityOf } from './ciel3d'
import { loadSkyDome, skyDomeDrawn, skyDomeOf, type SkyDomeData } from './skyDome3d'
import { splitClumps } from './clumpPatches3d'
import { isPlantNode } from './levelBatch3d'
import { batchPlants, type GltfParserLike, type PlantDraw, type PlantEntry } from './plantBatch3d'
import { buildInstancedRays } from './instancedRays3d'
import { cameraReflectionsOf, forgeReflectionVolumes, hdrCube, loadReflectionStrips, MESH_PROBE_KEY, reflectionPlaces, reflectionProbeOf, reflectionVolumes, type DeferredReflectionSettings, type ReflectionVolume } from './gameReflections3d'
import { levelBloomOf, type GameBloomSettings } from './gameBloom3d'
import { lightShaftsOf, type LightShaftSettings } from './godRays3d'
import { readLevelAdaptation, type LevelAdaptation } from './autoExposure3d'
import { dwsGradeOf, type DwsGradeConstants } from './colorGrade3d'
import { GlowAnimator, readGlowAnim } from './glowAnimation3d'
import { batchDecalPrints, DECAL_PRINT_KEY, isDecalPrint } from './decalBatch3d'
import { batchGlows } from './glowBatch3d'
import { batchPlainSurfaces, type PlainFacts } from './plainBatch3d'
import { loadLightCones, type LightCones3d } from './lightCones3d'
import { isForgeProbeBake, loadBakedLight, type BakedLight } from './bakedLightShader'
import { neverDrawn } from './compileReady3d'
import { batchLayered } from './layeredBatch3d'
import { buildDepthPrepass } from './depthPrepass3d'
import { collectMotionNodes } from './mapMotion3d'
import { layeredCutDepth, layeredMaterial, prepareLayerUVs, type LayeredInfo } from './layeredMaterial'
import { convertLayered, convertLayeredRest, MERGE_LAYERED, type LayeredMerge } from './layeredMerge3d'
import { BATCHED_LIMITS, WEBGL2_LIMITS, type ArrayLimits } from './layeredPlan3d'
import { isPackable, packedNormal } from './normalPack3d'
import { type GlbOrigin, withKtx2 } from './ktx2Textures3d'
import { glbBinStart } from './texelRelease3d'
import { loadTextureOrSkip } from './missingTextures3d'
import { measureDuration, measureSince, now, timed, timedSync } from './perf3d'
import { BAKED_INTENSITY, emissionLevel, guardMaterial, levelFogOf, shadesFaceted, type LevelFog } from './lighting'
import { dropMarkerObjects } from './markerObjects3d'
import { objectDrivenSources, STATE_GLOW_KEY } from './objectGlow3d'
import { loadLightGobos, readPlacedLights, type PlacedLight } from './placedLights'
import { installGlowMeter, setMeterGlow } from './emitterMeter3d'
import { applySignMask, maskTexture, readSignMask } from './signMask3d'
import { applyScreenFamily, readScreenFamily, screenAtGameLevel, screenTexture, uvTransform, type ScreenInfo } from './screenFamily3d'
import { bakedSunOf, sunAngles } from './probes3d'
import { buildShadowProxies } from './shadowProxy3d'
import { surfaceFamily, tagSurface } from './surfaceProbe3d'
import { makeWaterProbe, readWater, waterMaterial } from './water3d'

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree
THREE.Mesh.prototype.raycast = acceleratedRaycast

// Fallback tints for surfaces without layers (not UI colors).
const STRUCTURE_TINT = 0xb4bac2
const DECOR_TINT = 0x5c6166
const GLASS_TINT = 0x9fd4ff
// Fallback tint for stencil decals, for maps built without their color.
export const DECAL_TINT = 0x4f8fc0

type Family = 'structure' | 'decor' | 'seeThrough'

/**
 * The game's shaders that read only the already-rendered image (screen-effect maps, with no
 * texture or color of their own): the view has no such effect, so their surfaces are not drawn
 * at all rather than showing up as a solid slab.
 */
const SCREEN_EFFECT_SHADERS: ReadonlySet<number> = new Set([0xc0146c52])

/**
 * isShadowOnlyNode: the mesh is in an `ombre*` glTF node (himap glb_poses.go nomGroupePose: the
 * sections the game does not draw on screen, custom shadow casters and shadow-proxy LODs). The
 * node's name sits on the mesh itself when its glTF mesh has ONE primitive (GLTFLoader makes the
 * node the mesh) and on the parent group when it has several, so both are read. Reading only the
 * parent's name missed every one-material shadow proxy whose parent is named: an animated Forge
 * device's `ombre` mesh under its `<kind>@<object>` prop node (glb_props_animes.go), so every pad's
 * shadow-caster sections (mode d349995d sections 0-1, mode 3269c62f sections 0-1) drew over its
 * visible sections and z-fought with them.
 */
export function isShadowOnlyNode(o: THREE.Object3D): boolean {
  return o.name.startsWith('ombre') || (o.parent?.name ?? '').startsWith('ombre')
}

/**
 * The game's shaders whose texture is a stencil: a white shape on a black background with no
 * alpha channel, whose luminance is the coverage. In game, only the white shape is drawn, in a
 * color, over the wall behind it; the black is fully transparent.
 */
const STENCIL_DECAL_SHADERS: ReadonlySet<number> = new Set([3233303146])

interface Stencil { couleur: [number, number, number]; opacite: number }

/**
 * EXCEPTION (docs/EXCEPTIONS.md, Jordan 2026-11-30): the AXYS logo's light blue. Its tag's
 * decal_tint_color (0.0529, 0.1714, 0.2918) is read exactly (Library decal-tint-alpha.md), yet the
 * game shows it a far brighter cyan; what brightens it is not decoded. Drawn at the color of
 * Jordan's capture instead, sRGB (0.25, 0.55, 0.8).
 */
const AXYS_TINT: readonly [number, number, number] = [0.0529, 0.1714, 0.2918]
const AXYS_SEEN = new THREE.Color().setRGB(0.25, 0.55, 0.8, THREE.SRGBColorSpace)
export function stencilColor(c: readonly [number, number, number]): [number, number, number] {
  const axys = c.every((v, i) => Math.abs(v - AXYS_TINT[i]) < 1e-3)
  return axys ? [AXYS_SEEN.r, AXYS_SEEN.g, AXYS_SEEN.b] : [c[0], c[1], c[2]]
}

/**
 * decalStencilMaterial returns the stencil decal material for a texture: a tinted standard
 * material whose `alphaMap` is the texture (three.js reads its green channel as coverage), with
 * no `map`. One material per texture, color and opacity: it is built on first request then
 * served from `cache`. The texture object is reused (never cloned) to keep its UV transform
 * (`KHR_texture_transform`).
 */
export function decalStencilMaterial(texture: THREE.Texture, cache: Map<string, THREE.MeshStandardMaterial>, pochoir?: Stencil): THREE.MeshStandardMaterial {
  const signature = `${texture.uuid}|${pochoir ? `${pochoir.couleur.join(',')}|${pochoir.opacite}` : 'fallback'}`
  let m = cache.get(signature)
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: DECAL_TINT, alphaMap: texture, transparent: true, depthWrite: false,
      roughness: 0.8, metalness: 0, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    })
    if (pochoir) {
      m.color.setRGB(...stencilColor(pochoir.couleur), THREE.LinearSRGBColorSpace)
      m.opacity = pochoir.opacite
    }
    cache.set(signature, m)
  }
  return m
}

/**
 * decalPrintMaterial returns the material of one of the game's colored sheet decals (hazard
 * stripes, warning prints): the map build bakes the sheet into a base color whose alpha is the
 * print's coverage, its normal map beside it (himap decal.go, ported from the Library). It is
 * drawn blended over the surface beneath, shaded from the surface's vertex normals when it
 * carries them (`faceted`, from `shadesFaceted`) and per face otherwise, with depth write off
 * and pulled forward in depth so it never fights the wall. One material per game material and
 * shading. A layered decal
 * (graffiti, posters: himap decal.go decalCouches) comes the same way, its color map with its own
 * alpha, times its layer's tint (the base color factor; white for a sheet print). Marked
 * (`DECAL_PRINT_KEY`): the decal batch (`batchDecalPrints`) merges only what carries the mark.
 */
export function decalPrintMaterial(source: THREE.MeshStandardMaterial, faceted: boolean, cache: Map<string, THREE.MeshStandardMaterial>): THREE.MeshStandardMaterial {
  const signature = `${source.uuid}|${faceted ? 'f' : 's'}`
  let m = cache.get(signature)
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: source.color.clone(), opacity: source.opacity, map: source.map, normalMap: source.normalMap, transparent: true, depthWrite: false,
      roughness: 0.8, metalness: 0, flatShading: faceted, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    })
    m.userData[DECAL_PRINT_KEY] = true
    cache.set(signature, m)
  }
  return m
}

/** A decal print whose coverage mask is on its way (`placeMaterial`): asked for once per material. */
const DECAL_MASK_PENDING = 'decalMaskPending'

/**
 * applyDecalMask: a masked decal's print takes its coverage mask as its alpha map (three.js
 * multiplies the alpha by the map's green, which the export fills with the mask's linear red),
 * on uv set `texCoord` with no transform, as the game samples it (Library decal-25144b6b-dxil.md:
 * out.a = color_map.a x mask.r x decal_opacity, the mask at raw TEXCOORD0). A print with an alpha
 * map is drawn on its own, never merged (`decalBatch3d.decalCandidate`).
 */
export function applyDecalMask(print: THREE.MeshStandardMaterial, mask: THREE.Texture, texCoord: number): void {
  const alpha = mask.clone()
  alpha.channel = texCoord
  alpha.colorSpace = THREE.NoColorSpace
  alpha.matrixAutoUpdate = true
  alpha.offset.set(0, 0)
  alpha.repeat.set(1, 1)
  print.alphaMap = alpha
  print.needsUpdate = true
}

interface MaterialExtras {
  /** A colored sheet decal, drawn blended from its baked print (`decalPrintMaterial`). */
  decal?: boolean
  /**
   * A masked decal's coverage mask (himap decal.go masqueDecalDuShader): a linear grey texture whose
   * value multiplies the print's alpha, read on uv set `texCoord` with no transform (`applyDecalMask`).
   */
  decalMasque?: { index: number; texCoord: number }
  melange?: number
  /** GlobalID of the game's material shader. */
  shader?: number
  /** The game's glass: drawn by refraction, its melange stays opaque. */
  vitre?: boolean
  /** The glass shader 71ea41c5's own opacity recipe and color (himap verre_opacite.go, `gameGlass3d`). */
  verre?: unknown
  /** The glass's control and streaks maps (himap glb.go verreCartes, `gameGlass3d.readGlassMaps`). */
  verreCartes?: unknown
  couches?: LayeredInfo
  pochoir?: Stencil
  /** Flat color (linear RGB) of a layerless material: a Forge variant's placed object. */
  teinte?: [number, number, number]
  /**
   * A coated hard surface (himap glb_surface.go, shaders a12c98fe and 4dac018a): its coating is
   * baked into the base color, with roughness (G) and metal (B) in its metallic-roughness image.
   */
  surfaceDure?: boolean
  /** Its light is a picture (sign, screen, hologram), not a light mask (`glowOf`). */
  emissionImage?: boolean
  /** Alpha-blended unlit self-illuminated overlay (e.g. shdv 8d92ecba, himap glb.go). */
  unlit?: boolean
  /** Additive unlit self-illuminated glow (e.g. shdv fb43df97, himap glb.go). */
  additive?: boolean
  /** The game's animated parameters of its light (`glowAnimation3d`), absent when it is still. */
  emissionAnim?: unknown
  /** The object inputs that set its light's color (`objectGlow3d`), absent when none does. */
  emissionObject?: unknown
  /** A holographic sign's border mask (`signMask3d.readSignMask`), absent for every other material. */
  emissionBordure?: unknown
  /** The screens family (`screenFamily3d.readScreenFamily`): blend weight and scanline, absent for every other material. */
  screenFamily?: unknown
  /** The game material's GlobalID. */
  id?: number
  /**
   * A dark pane's stand-in (himap `vitres_sombres.go`): the GlobalID of the glass the game draws
   * there. Drawn dark and opaque, but the game's glass lets the sun through.
   */
  vitreSombre?: number
  /**
   * The share of what is behind it that an alpha-blended layered film covers, under 1 (the
   * exporter's `Materiau.Couverture`: its `transparency` times its color map's mean alpha).
   * Recharge's long hall pane films cover 0.01.
   */
  couverture?: number
  /**
   * The layered transparent glass d6e5b80a's alpha scalars (himap verre_couches.go): its
   * `couverture` is the mean of saturate(alphaScale x a + alphaBias) over its alpha map, exact for
   * alphaDensity 0. A nonzero density's thickness term is not drawn (`layeredGlassDensityNote`).
   */
  verreCouches?: unknown
  /**
   * The game's forward water (himap eau.go, `water3d`): its fields and textures. Never glass: it
   * is drawn opaque over a copy of the scene behind it, with no reflection.
   */
  eau?: unknown
}

/**
 * applyCoverage blends a layered film's material at its coverage (`extras.couverture`): it lets
 * through what is behind it and writes no depth, so the glass and the view beyond stay visible.
 */
export function castsSunShadow(key: Family, extras: MaterialExtras): boolean {
  // The game draws its alpha-blended materials in the transparent pass, not among the sun's
  // shadow casters: a material's blend mode (root +0x68) is 3 on Recharge's glass and pane films
  // and 0 on its walls, with no other shadow flag beside it. Glass is the see-through family; a
  // layered film is drawn with its layers and known by its coverage (`couverture`): the long
  // hall's films let the sun onto the floor.
  return key !== 'seeThrough' && extras.vitreSombre === undefined && !extras.decal && extras.couverture === undefined
}

/**
 * seeThroughLayers: a see-through surface drawn with its own layers instead of the shared
 * see-through placeholder, which dropped their color (infinite-library sweep-blend.md, mismatch
 * A): not glass (its own path), not a decal (`decalPrint`), not water (`eau`), not a multiply rank
 * (those keep the placeholder), with `couches` in the GLB. Two kinds go out so: a film (himap
 * `FilmDegrade`, Recharge's Whirlpool films), with the coverage its shader's decoded alpha gives
 * (`couverture`), and another see-through layered material (himap `couchesTransparentes`), whose
 * alpha is not decoded: it keeps the family's opacity (BLOCKED, a placeholder). Its layered
 * material is a copy of the family's (blended, no depth write, both faces) at that opacity, blended
 * by its blend mode (`seeThroughBlending`). An emitter has taken the glow path before.
 */
export function seeThroughLayers(key: Family, extras: MaterialExtras): boolean {
  return key === 'seeThrough' && !extras.vitre && !extras.decal && extras.eau === undefined && extras.couches !== undefined && !MULTIPLY_BLENDS.has(extras.melange ?? 0)
}

/**
 * seeThroughBlending sets the blend equation of a see-through surface from its game blend mode
 * (`melange`), the one place it is decided (infinite-library sweep-blend.md, mismatch B), for its
 * glow (`seeThroughGlowMaterial`) and its layers (`seeThroughLayers`) alike:
 *  - `maximum` (6): each channel keeps the brighter of the two;
 *  - `additive` (1): added;
 *  - `add_src_times_srcalpha` (9): dst + src x srcA, INFERRED from the enum's name (no decoded
 *    pipeline state). three.js's AdditiveBlending is exactly that (SrcAlpha, One), so 9 shares it;
 *    a glow's picture also has its alpha folded into its color by the build;
 *  - `alpha_blend` (3), `pre_multiplied_alpha` (5): normal blending, over what is behind by the
 *    surface's alpha (a glow's picture carries its own alpha since build format 64). Rank 5 is
 *    drawn straight like 3: what the game premultiplies is not decoded (INFERRED);
 *  - any other rank: `otherwise` (a glow is added, as before; layers are blended normally).
 */
export function seeThroughBlending(m: THREE.Material, melange: number | undefined, otherwise: THREE.Blending): void {
  m.blending = otherwise
  switch (melange) {
    case MELANGE_MAXIMUM:
      m.blending = THREE.CustomBlending
      m.blendEquation = THREE.MaxEquation
      m.blendSrc = THREE.OneFactor
      m.blendDst = THREE.OneFactor
      break
    case 1:
    case 9:
      m.blending = THREE.AdditiveBlending
      break
    case 3:
    case 5:
      m.blending = THREE.NormalBlending
      break
  }
}
/**
 * layeredGlassDensityNote: the "3D replay:" info line for a layered glass d6e5b80a material whose
 * alpha_Density is nonzero (`extras.verreCouches`): the game then fades its alpha by a thickness
 * term that is not decoded, and the viewer keeps the density-0 coverage. null otherwise.
 * TODO(floor-glass): the thickness input of d6e5b80a's density branch (program 45759ee3 L835-867).
 */
export function layeredGlassDensityNote(extras: MaterialExtras): string | null {
  const v = extras.verreCouches as { alphaDensity?: unknown } | undefined
  if (!v || typeof v.alphaDensity !== 'number' || v.alphaDensity === 0) return null
  return `3D replay: layered glass ${extras.id !== undefined ? extras.id.toString(16).padStart(8, '0') : '?'} has alpha_Density ${v.alphaDensity}; its thickness fade is not decoded, drawn at the density-0 coverage`
}

export function applyCoverage(m: THREE.Material, couverture: number | undefined): void {
  if (couverture === undefined || !(couverture < 1)) return
  m.transparent = true
  m.opacity = Math.max(0, couverture)
  m.depthWrite = false
}

/** A view GLB's surfaces (the map, or a layer placed over it), with the view's materials placed. */
export interface SurfaceModel {
  root: THREE.Object3D
  /** The opaque structure surfaces: the ones the ground ray queries. */
  pickables: THREE.Mesh[]
  /** The translucent surfaces: excluded from ambient occlusion. */
  seeThrough: THREE.Mesh[]
  /** The game's glass (`vitre`), among the translucent surfaces: a camera cannot pass it (event framing). */
  glass: THREE.Mesh[]
  /** The decor surfaces (`decor*` nodes: crates, consoles, pipes): they hide what is behind them (event framing). */
  decor: THREE.Mesh[]
  /** All drawn surfaces: the ones environment probes light (a layer's skinned Forge props included). */
  surfaces: THREE.Mesh[]
  /**
   * The GLB's animation clips: a variant layer's animated Forge props (`forgeProps3d`), named
   * `<kind>:<clip>@<object>`; empty for a map and for a layer built before them.
   */
  animations: THREE.AnimationClip[]
  /** The self-lit materials whose light the game animates (`glowAnimation3d`); empty for a still map. */
  glowAnimation: GlowAnimator
  /** Placed light cones (`levelupLightCones`, `lightCones3d`), null when the GLB carries none. */
  lightCones?: LightCones3d | null
  /**
   * Packs the freshly built ray index for upload (`bvhCache.serializeBVHCache`), when
   * `indexSurfaces` had to build it (no cache was given, or it did not match); null when a
   * supplied cache was used as-is, so nothing new needs to be stored server-side. A function, not
   * the packed bytes themselves: packing ~2000 trees is itself real main-thread work (Streets), so
   * the caller runs it off the critical path (after the first frame, an idle callback), never
   * before — calling this is exactly as expensive whenever it happens, only the timing differs.
   */
  bvhUpload: (() => ArrayBuffer) | null
  /** Releases the model's geometries, index and materials (not the baked light it reused). */
  dispose(): void
}

export interface MapModel extends SurfaceModel {
  /**
   * The sky. `dome`: the scenario's painted sky dome (`skyDome3d`), loaded only on a map that draws
   * it in place of the view's own sky (`skyDomeDrawn`), else null.
   */
  ciel: { texture: THREE.Texture | null; color: [number, number, number] | null; cube: THREE.CubeTexture | null; dome: SkyDomeData | null } | null
  /** The map's declared game sun intensity (dwsg sun intensity), null when it publishes none. */
  sunIntensity: number | null
  bakedSun: ReturnType<typeof bakedSunOf>
  /** The game's sun color published with the mesh (`sunColorOf`, linear RGB), null when absent. */
  sunColor: [number, number, number] | null
  forgeSkyColor: [number, number, number] | null
  /** The level's camera exposure in stops (`levelExposureStops`), null when the mesh has none. */
  exposureStops: number | null
  /** The level's exposure adaptation (`readLevelAdaptation`: the engine default when the mesh has none). */
  adaptation: LevelAdaptation | null
  /** The game's sun published in the mesh (see `sunAngles`), null when it is not there. */
  sun: { azimuth: number; elevation: number } | null
  /** The game's baked light, grafted onto the map's materials; null if the GLB carries none. */
  baked: BakedLight | null
  /**
   * The level's own reflection cube maps (`gameReflections3d`): each probe's strip texture, in the
   * order the surfaces' probe indices name them; [] when the GLB carries none.
   */
  reflections: (THREE.Texture | null)[]
  /** Each level probe's world position, aligned with `reflections` (`reflectionPlaces`). */
  reflectionPlaces: (THREE.Vector3 | null)[]
  /** Each level probe's Cubemap Volume (its game weight and Intensity Scale), aligned with `reflections` (`reflectionVolumes`). */
  reflectionVolumes: (ReflectionVolume | null)[]
  /** A Forge map's placed Reflection Volumes (`forgeReflectionVolumes`): captured at load as its level probes. */
  forgeReflectionVolumes: ReflectionVolume[]
  /** A Forge map's global cube (`globalCubeOf`, linear), null on a native map or when unreadable. */
  globalCube: THREE.CubeTexture | null
  /**
   * Whether the level names a global cube at all (`globalCubeOf` on the GLB's `ciel.cubemap`, any
   * map). False on Live Fire, whose Global Cubemap is empty (Library SOLVED.md "Sky cubemap"): the
   * game's deferred reflection pass then fills the share no Cubemap Volume covers with nothing.
   */
  globalCubeReferenced: boolean
  /** Whether the map's probes are its Forge variant's own bake (`isForgeProbeBake`). */
  forgeProbeBake: boolean
  /** The level's deferred reflection settings (its `cfxs`, `cameraReflectionsOf`), null when the GLB carries none. */
  deferredReflections: DeferredReflectionSettings | null
  /** The level's DWS color grade constants (`colorGrade3d`, its dwsg Camera FX), null when the GLB carries none. */
  dwsGrade: DwsGradeConstants | null
  /** The level's own bloom (`levelBloomOf`: its dwsg Camera FX, a Forge map's canvas dwsg; the `cfxs` on an older export), null when a value is malformed. */
  bloom: GameBloomSettings | null
  /** The level's crepuscular rays (its fogg block, `lightShaftsOf`), null when the GLB carries none (native BuildFormat < 137, Forge before "fcrep1"). */
  lightShafts: LightShaftSettings | null
  /** The level's own volumetric fog (its `fogg`/`dwsg`, `levelFogOf`), null when the GLB carries none. */
  fog: LevelFog | null
  placedLights: PlacedLight[]
  /**
   * batchDraws draws the merged-material surfaces of a given node and material as one mesh
   * (`batchLayered`), after every probe capture: a reattach's probes give the surfaces new
   * materials and new probe parts, and the previous batch is released first. Every other
   * surface split between probes is drawn one mesh per part, merge or not. The see-through glows
   * are merged across materials (`batchGlows`), and so are the plain color + emissive surfaces
   * (`batchPlainSurfaces`) and the blended decal prints (`batchDecalPrints`) when `plain` says which
   * probe and level reflection each material took.
   */
  batchDraws(plain?: PlainFacts): void
  /**
   * unbatchDraws releases what `batchDraws` placed and shows the surfaces again. A scene that lets
   * go of a session-cached model calls it: the batches' per-frame row writes call the scene's own
   * `PlainFacts`, and a later match's first render of the cached model would otherwise run them
   * against the released scene (its lighting already gone) and fail the load.
   */
  unbatchDraws(): void
}

type Step = 'materials' | 'index'

/**
 * A step's progress report: `done` / `total` are the units already processed out of the known
 * total (images decoded for `materials`, ray indexes built for `index`). With no count, the step
 * is just a marker (start of the progress bar).
 */
export type StepCallback = (step: Step, done?: number, total?: number) => void

/** A decoded GLB, its surfaces sorted by family, and the view materials it owns. */
interface Prepared {
  scene: THREE.Object3D
  groups: Record<Family, THREE.Mesh[]>
  /**
   * The skinned meshes (a variant layer's animated Forge props): materials placed like a structure
   * surface's, kept out of the families (no ray index, merge, batch or shadow proxy reads a mesh
   * whose vertices move).
   */
  skinned: THREE.Mesh[]
  /** The game's glass among the see-through surfaces (`SurfaceModel.glass`). */
  glass: THREE.Mesh[]
  /**
   * The map's moving nodes (`mapMotion3d`), every node of a motion subtree: they are drawn and
   * indexed like structure, but must never be merged or batched into the static batches (their
   * translation moves each frame, a static batch would freeze or drop them).
   */
  motion: Map<THREE.Object3D, unknown>
  animations: THREE.AnimationClip[]
  owned: THREE.Material[]
  /** The layered-material merge (`convertLayered`), null with no merge. */
  merge: LayeredMerge | null
  /**
   * The instanced map nodes (every mesh placed 16+ times, `plantBatch3d`) and what draws each: drawn
   * out of the merges and batches, lit and probed like the surfaces, given back their rays
   * (`instancedRays3d`), back faces and depth prepass.
   */
  instanced: PlantDraw[]
  /** The terrain's scattered clumps by patch (`clumpPatches3d`): their depth is drawn first too, with their holes. */
  clumps: readonly THREE.InstancedMesh[]
  glowAnimation: GlowAnimator
  /**
   * The GLB's decoder (`GLTFParser`): the only reference keeping the pre-merge data alive (JSON,
   * the binary chunk's copy, the downloaded GLB through its loading manager, accessors, decoded
   * images: about 1 GB for Aquarius, 2026-11-18 heap snapshot). Read by `prepareSurfaces` and
   * `readSkyAndLight` only, then cleared (`releaseParser`), so that data is collectable as soon as
   * the model is built. It must never be named in a function that also creates the model's
   * methods: V8 keeps every variable an inner closure uses in one shared context, so the model's
   * `dispose` held the decoder, and the GLB with it, for the whole session.
   */
  parser: GLTFParser | null
}

/** releaseParser drops `prepared`'s decoder (see `Prepared.parser`). */
function releaseParser(prepared: Prepared): void {
  prepared.parser = null
}

/**
 * readSkyAndLight reads the sky's texture and the baked light through the decoder, then releases
 * it. A function of its own so that `loadMapModel`, whose closures become the model's methods,
 * never names the decoder.
 */
async function readSkyAndLight(prepared: Prepared, lamps: ReturnType<typeof readPlacedLights>) {
  const { scene, parser, owned } = prepared
  if (!parser) throw new Error('3D replay: the map decoder was already released')
  const cielInfo = lireCiel(scene.userData)
  // The painted sky cube is the level's own sky: present on the model whenever the map publishes
  // one, a failed read leaves it null (the map must still open).
  let cube: THREE.CubeTexture | null = null
  const cubeInfo = skyCubeOf(scene.userData)
  if (cubeInfo) {
    try {
      cube = hdrCube(await parser.getDependency('bufferView', cubeInfo.bufferView) as ArrayBuffer, cubeInfo.size)
    } catch (error) {
      console.warn('3D replay: the sky cube map is unreadable', error)
      cube = null
    }
  }
  // The scenario's sky dome (`skyDome3d`), read only where it replaces the view's sky; a failed
  // read keeps the old sky (the map must still open).
  let dome: SkyDomeData | null = null
  const domeInfo = skyDomeOf(scene.userData)
  if (skyDomeDrawn(scene.userData, domeInfo) && domeInfo) {
    try {
      dome = await timed('map:sky-dome', () => loadSkyDome(domeInfo, parser))
    } catch (error) {
      console.warn('3D replay: the sky dome is unreadable', error)
      dome = null
    }
  }
  const ciel = cielInfo || dome ? {
    color: cielInfo?.color ?? sunColorOf(scene.userData), cube, dome,
    texture: cielInfo?.texture == null ? null : await loadTextureOrSkip(parser, cielInfo.texture, 'sky object'),
  } : null
  // The spot lights' gobo bitmaps (himap gobo.go), rasterized before the lamp atlas is packed
  // (loadBakedLight's appendLampData reads lamp.gobo).
  await loadLightGobos(lamps, parser)
  // The baked bounce is probe x 1: BAKED_INTENSITY is pi in three.js's units, no per-map scale.
  // A Forge map's own probe bake takes no probe factor (bakedLightShader PROBE_GAIN_FORGE); the GLB's
  // asset extras say which bake the probes are (mapmesh ForgeProbesKey).
  const forgeBake = isForgeProbeBake(parser.json?.asset?.extras)
  const baked = await timed('map:baked-light', () => loadBakedLight(scene.userData, parser, BAKED_INTENSITY, lamps, forgeBake))
  // A Forge map's global cube (the canvas dwsg's Global Cubemap), what its surfaces reflect when it
  // places no Reflection Volume (`Lighting.captureProbes`). Read only for a Forge bake; a failed
  // read leaves it null (the map keeps its captured probes).
  let globalCube: THREE.CubeTexture | null = null
  const globalInfo = forgeBake ? globalCubeOf(scene.userData) : null
  if (globalInfo) {
    try {
      globalCube = hdrCube(await parser.getDependency('bufferView', globalInfo.bufferView) as ArrayBuffer, globalInfo.size)
    } catch (error) {
      console.warn('3D replay: the global cube map is unreadable', error)
      globalCube = null
    }
  }
  if (baked) for (const m of owned) baked.apply(m)
  const reflections = await loadReflectionStrips(scene.userData, parser)
  const lightCones = await loadLightCones(scene.userData, parser)
  releaseParser(prepared)
  return { ciel, baked, reflections, lightCones, globalCube, forgeBake }
}

/** readLayerExtras reads a variant layer's own extras through the decoder, then releases it. */
async function readLayerExtras(prepared: Prepared) {
  const { scene, parser } = prepared
  if (!parser) throw new Error('3D replay: the layer decoder was already released')
  const lightCones = await loadLightCones(scene.userData, parser)
  releaseParser(prepared)
  return { lightCones }
}

/** emits: the glTF material carries its own light (`emissiveFactor`, strengthened by extension). */
function emits(source: THREE.MeshStandardMaterial): boolean {
  return source.emissive.getHex() !== 0 && source.emissiveIntensity > 0
}

/**
 * glowOf: the view's light of a game material that emits, a light mask (neon, strips, lamps) or a
 * picture (a sign, a screen, a hologram) alike: the game's color x force (`emissionLevel`), under
 * the same exposure as every other light (lighting.ts `emissionLevel`).
 */
export function glowOf(source: THREE.MeshStandardMaterial): { color: THREE.Color; level: number } {
  return { color: source.emissive.clone(), level: emissionLevel(source.emissiveIntensity) }
}

/**
 * applyGlow copies over the game material's own light at the game's strength; the exposure meter
 * reads it as it is (`emitterMeter3d`, factor 1).
 */
function applyGlow(target: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial): void {
  if (!emits(source)) return
  const { color, level } = glowOf(source)
  target.emissive.copy(color)
  target.emissiveIntensity = level
  setMeterGlow(target, 1)
  // The game's self-illumination texture masks the light (weapon pads: thin strips on a dark pad).
  target.emissiveMap = source.emissiveMap
}

/** The game's `maximum` blend rank (`alpha blend mode` 6): each channel keeps the brighter of the two. */
const MELANGE_MAXIMUM = 6

/**
 * The multiply ranks (`multiply` 2, `double multiply` 4): they darken what is behind, so an
 * emitter drawn with one keeps the glass placeholder, and so do its layers (seeThroughLayers).
 * Every other see-through rank that emits is drawn by its blend mode (seeThroughBlending).
 */
const MULTIPLY_BLENDS: ReadonlySet<number> = new Set([2, 4])

/**
 * seeThroughGlowMaterial: what the game adds over what is behind it (a holographic sign, a
 * billboard, a hologram's emblem, an additive light strip): its picture (the emissive texture, alpha
 * folded in by the build, or kept beside its color for an alpha blend) times its light, blended by
 * its blend mode (`seeThroughBlending`: added, kept at the brighter, or over what is behind)
 * without lighting, depth writes or fog. An alpha-blended unlit overlay (`extras.unlit`) draws its
 * coverage map (`source.map` when the build put the picture there) at its decoded opacity
 * (`source.opacity`), not the placeholder's. Drawn as the glass placeholder, a stack of such
 * planes read as a solid pale blob. The exposure meter reads its light's luminance at the game's
 * radiance (`emitterMeter3d`). A holographic sign whose border mask the build published gets it
 * once its texture is read (`signMask3d.applySignMask`, placed by `prepareSurfaces`).
 */
/**
 * STAND-IN, 2026-11-29 (Jordan: "the new stand-in for that should be the black layer"): Streets'
 * BUENA wall sign, six coplanar additive layers of shader 6eb5a1b6, draws over a black sheet and
 * on the capped stand-in level (no border mask), the look Jordan confirmed on screen. The game
 * data has no dark base there: in the game the wall behind reads charcoal and here it meters to
 * white (exposure at its ceiling), so the layers piled onto white. Why the game's wall is dark is
 * not found (docs/TODO.md, BUENA); remove this list and `blackBaseUnder` when it is. No other sign
 * of the shader shows the problem.
 */
export const BLACK_BASE_SIGNS: ReadonlySet<string> = new Set(['mat_5a2149ed', 'mat_690d4027', 'mat_7537c624', 'mat_89d43cc0', 'mat_a0a98c10', 'mat_bcb5c11f'])

/** blackBaseUnder: the black sheet under one sign layer (`BLACK_BASE_SIGNS`): its geometry, drawn before every see-through surface, no depth write. */
export function blackBaseUnder(o: THREE.Mesh): THREE.Mesh {
  const side = (o.material as THREE.Material).side
  const base = new THREE.Mesh(o.geometry, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, depthWrite: false, side }))
  base.name = `${o.name}-black-base`
  base.renderOrder = -1000
  base.position.copy(o.position)
  base.quaternion.copy(o.quaternion)
  base.scale.copy(o.scale)
  base.frustumCulled = o.frustumCulled
  return base
}

export function seeThroughGlowMaterial(source: THREE.MeshStandardMaterial, extras: { melange?: number; emissionImage?: boolean; unlit?: boolean; additive?: boolean }): THREE.MeshBasicMaterial {
  const { color, level } = glowOf(source)
  const m = drawOnce(new THREE.MeshBasicMaterial({
    map: source.emissiveMap ?? source.map,
    transparent: true,
    opacity: extras.unlit === true ? source.opacity : 1,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  }))
  m.color.copy(color).multiplyScalar(level)
  setMeterGlow(m, 1)
  installGlowMeter(m)
  seeThroughBlending(m, extras.melange, THREE.AdditiveBlending)
  return m
}

/**
 * glassTintOf averages the color of a layered material's first layer (`bas`, `milieu` and
 * `haut`, whichever are present, in linear RGB): the game's dark glass tint. Null with no
 * readable layer or color (the glass then keeps the clear glass).
 */
export function glassTintOf(couches: LayeredInfo): [number, number, number] | null {
  const layer = couches.couches[0]
  if (!layer) return null
  const colors = [layer.bas, layer.milieu, layer.haut].filter((c): c is [number, number, number] => c !== undefined)
  if (colors.length === 0) return null
  const sum = [0, 0, 0]
  for (const c of colors) for (let i = 0; i < 3; i++) sum[i] += c[i]
  return [sum[0] / colors.length, sum[1] / colors.length, sum[2] / colors.length]
}

/**
 * loadMapModel decodes the map's GLB and prepares its materials; `onStep` reports the current step.
 * `ktx2`: the renderer's KTX2 loader (`createKtx2Loader`), for a GLB with compressed textures.
 */
export async function loadMapModel(buffer: ArrayBuffer, onStep: StepCallback, ktx2: KTX2Loader | null = null, bvhCache: ArrayBuffer | null = null, meshPath: string | null = null): Promise<MapModel> {
  // `meshPath`: the served file, so the map's textures may drop their levels once uploaded and
  // fetch them back by range (`texelRelease3d`).
  const binStart = meshPath ? glbBinStart(buffer) : null
  const origin = meshPath && binStart !== null ? { path: meshPath, binStart } : null
  const prepared = await prepareSurfaces(buffer, onStep, MERGE_LAYERED ? WEBGL2_LIMITS : null, ktx2, 'map', origin)
  const { scene, merge } = prepared
  // The decoder's last reads, in a function of its own (see `Prepared.parser`): after this the
  // pre-merge data it holds is collectable.
  const placedLights = readPlacedLights(scene.userData)
  const { ciel, baked, reflections, lightCones, globalCube, forgeBake } = await readSkyAndLight(prepared, placedLights)
  const model = await indexSurfaces(prepared, onStep, 'map', bvhCache)
  // Entries `adoptCopies` adds later (environment-probe copies) are this attach's own: a session
  // cache reattaching this model on a later match resets them first (`resetCopies`).
  model.glowAnimation.markBaseline()
  let unbatch: (() => void) | null = null
  return {
    ...model,
    lightCones,
    sunIntensity: sunIntensityOf(scene.userData),
    bakedSun: bakedSunOf(scene.userData),
    sunColor: sunColorOf(scene.userData),
    forgeSkyColor: forgeSkyColorOf(scene.userData),
    exposureStops: levelExposureStops(scene.userData),
    adaptation: readLevelAdaptation(scene.userData),
    ciel,
    sun: sunAngles(scene.userData),
    baked,
    reflections,
    reflectionPlaces: reflectionPlaces(scene.userData),
    reflectionVolumes: reflectionVolumes(scene.userData),
    forgeReflectionVolumes: forgeReflectionVolumes(scene.userData),
    globalCube,
    globalCubeReferenced: globalCubeOf(scene.userData) !== null,
    forgeProbeBake: forgeBake,
    deferredReflections: cameraReflectionsOf(scene.userData),
    dwsGrade: dwsGradeOf(scene.userData),
    bloom: levelBloomOf(scene.userData),
    lightShafts: lightShaftsOf(scene.userData),
    fog: levelFogOf(scene.userData),
    placedLights,
    batchDraws(plain) {
      unbatch?.()
      // The instanced draws (`plantBatch3d`) are surfaces for the light and the probes, never merged.
      const instancedDraws = [...new Set(prepared.instanced.map((d) => d.draw))]
      const still = model.surfaces.filter((o) => !prepared.motion.has(o) && !instancedDraws.includes(o))
      const layered = batchLayered(merge, still, tightenBounds)
      // The see-through glows (additive and maximum blends: order free), merged across materials.
      const glows = batchGlows(model.seeThrough.filter((o) => !prepared.motion.has(o)))
      // The plain color + emissive surfaces, merged across materials. After the layered batch: the
      // probe parts it placed (`drawParts`) sit under the surfaces' nodes beside them.
      let plains: ReturnType<typeof batchPlainSurfaces> | null = null
      if (plain) {
        const nodes = new Set<THREE.Object3D>()
        for (const o of still) if (o.parent) nodes.add(o.parent)
        const candidates: THREE.Object3D[] = []
        for (const n of nodes) for (const c of n.children) if (!prepared.motion.has(c)) candidates.push(c)
        plains = batchPlainSurfaces(candidates, plain)
      }
      // The blended decal prints, merged across materials, after the layered batch too (a decal split
      // between probes is drawn by its parts). In the map's scene order: the merged meshes draw their
      // members in it (`decalBatch3d`, ORDER).
      let decals: ReturnType<typeof batchDecalPrints> | null = null
      if (plain) {
        const prints: THREE.Object3D[] = []
        scene.traverse((o) => {
          if (!(o as THREE.Mesh).isMesh || !isDecalPrint((o as THREE.Mesh).material)) return
          if (prepared.motion.has(o) || (o.parent && prepared.motion.has(o.parent))) return
          prints.push(o)
        })
        decals = batchDecalPrints(prints, plain)
      }
      // The depth of the merged meshes and probe parts still drawn, drawn first by the scene pass
      // alone (`depthPrepass3d`). Last of the batches (a part the plain batch took over is hidden and
      // gets none), before the map cut's install and the warm-up, so both cover its materials. The
      // instanced draws get theirs too (a batch's sibling draws its picked levels from its storage).
      const prepass = buildDepthPrepass([...layered.meshes, ...instancedDraws], prepared.clumps)
      unbatch = () => {
        decals?.dispose()
        plains?.dispose()
        glows.dispose()
        prepass.dispose()
        layered()
      }
    },
    unbatchDraws() {
      unbatch?.()
      unbatch = null
    },
    dispose() {
      unbatch?.()
      unbatch = null
      lightCones?.dispose()
      baked?.dispose()
      ciel?.texture?.dispose()
      ciel?.cube?.dispose()
      for (const s of reflections) s?.dispose()
      model.dispose()
    },
  }
}

/**
 * loadLayerModel decodes a layer placed over the map (the match variant's objects), prepared the
 * same way. It carries no light of its own: the map's baked light (`light`, null if it carries
 * none) is grafted onto its materials, and stays owned by the map, which releases it. `ktx2`: as
 * for `loadMapModel`.
 */
export async function loadLayerModel(buffer: ArrayBuffer, light: BakedLight | null, onStep: StepCallback = quiet, ktx2: KTX2Loader | null = null, bvhCache: ArrayBuffer | null = null): Promise<SurfaceModel> {
  // Merged like the map's, two arrays short: its surfaces are drawn as batches (layerBatch3d).
  const prepared = await prepareSurfaces(buffer, onStep, MERGE_LAYERED ? BATCHED_LIMITS : null, ktx2, 'variant')
  const { lightCones } = await readLayerExtras(prepared)
  if (light) for (const m of prepared.owned) light.apply(m)
  const model = await indexSurfaces(prepared, onStep, 'variant', bvhCache)
  model.glowAnimation.markBaseline() // see loadMapModel: bounds what a reattach's adoptCopies may add
  return {
    ...model,
    lightCones,
    dispose() {
      lightCones?.dispose()
      model.dispose()
    },
  }
}

function quiet(): void {}

/**
 * prepareSurfaces decodes the GLB, sorts its surfaces by family, places the view's materials on
 * them (layers, cutouts, own light) and tags them for the inspector; `ombre*` nodes are hidden.
 * `mergeLimits`: opaque layered materials get converted to merged materials (`convertLayered`).
 */
/** The family materials, the surfaces they will carry, and the list of owned materials. */
function familyMaterials(): { mats: Record<Family, THREE.MeshStandardMaterial>; groups: Record<Family, THREE.Mesh[]>; owned: THREE.Material[] } {
  const surface = { roughness: 0.8, metalness: 0, flatShading: true, side: THREE.DoubleSide }
  const mats: Record<Family, THREE.MeshStandardMaterial> = {
    // Front-face only, as in the game: two coplanar back-to-back surfaces (a panel and another's
    // back) do not fight over the same pixels. Its back is drawn separately (`buildBackFaces`),
    // dark and pulled back: it plugs the gaps without appearing in front of a face.
    structure: new THREE.MeshStandardMaterial({ ...surface, color: STRUCTURE_TINT, side: THREE.FrontSide }),
    // Coarse decor (outer shells, backdrops) is seen front-face only, as in the game: a shell
    // seen from the inside does not cover a window.
    decor: new THREE.MeshStandardMaterial({ ...surface, color: DECOR_TINT, side: THREE.FrontSide }),
    seeThrough: drawOnce(new THREE.MeshStandardMaterial({
      color: GLASS_TINT, roughness: 0.1, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide,
    })),
  }
  return { mats, groups: { structure: [], decor: [], seeThrough: [] }, owned: Object.values(mats) }
}

/** The context for placing materials while walking the GLB's surfaces. */
interface MaterialContext {
  mats: Record<Family, THREE.MeshStandardMaterial>
  /** The family material a surface's geometry draws with: the faceted one, its smooth twin when the geometry carries normals. */
  family(key: Family, geometry: THREE.BufferGeometry): THREE.MeshStandardMaterial
  owned: THREE.Material[]
  /** One layered material per composition, its promise shared by surfaces of the same composition. */
  layered: Map<string, Promise<THREE.MeshStandardMaterial>>
  /** The pending layered-material placements, awaited at the end of the walk. */
  jobs: Promise<void>[]
  /** The GLB's decoder, read by layered materials before `prepareSurfaces` finishes. */
  parser: GLTFParser
  glowCopy(base: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial, image: boolean): THREE.MeshStandardMaterial
  /** Registers a view material drawing the light of `source` with the animator, when the game animates it. */
  animateGlow(material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial, source: THREE.MeshStandardMaterial, image: boolean): void
  /** Applies the screens family (`screenFamily3d`) to a lit copy of `source`, when the game marks it one. */
  screens(material: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial): void
  /**
   * A see-through emitter of the game, one per game material (`seeThroughGlowMaterial`); `geometry`,
   * its first surface's, says whether a sign's border mask has its coordinate set to lie on.
   */
  seeThroughGlow(source: THREE.MeshStandardMaterial, extras: MaterialExtras, geometry: THREE.BufferGeometry): THREE.MeshBasicMaterial
  tintCopy(base: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial, tint: [number, number, number]): THREE.MeshStandardMaterial
  /** A coated hard surface's baked coating on a copy of the family material, one per game material and base. */
  coated(base: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial, image: boolean): THREE.MeshStandardMaterial
  /** The game's tinted glass: it multiplies what is behind it by `tint`, with no lighting or reflection. */
  tintedGlass(tint: [number, number, number]): THREE.MeshBasicMaterial
  /** The game's 71ea41c5 glass at its own opacity and color (`gameGlass3d`), one per recipe. */
  gameGlass(glass: GameGlass, maps: GameGlassMaps): THREE.MeshStandardMaterial
  /** The game's stencil decal, shared by texture, color and opacity. */
  decalStencil(texture: THREE.Texture, pochoir?: Stencil): THREE.MeshStandardMaterial
  /** The game's colored sheet decal, one per game material and shading (`decalPrintMaterial`). */
  decalPrint(source: THREE.MeshStandardMaterial, geometry: THREE.BufferGeometry): THREE.MeshStandardMaterial
  /** The game's forward water, one per game material (`water3d.waterMaterial`); null when its extras are unreadable. */
  water(source: THREE.MeshStandardMaterial, extras: MaterialExtras): THREE.MeshStandardMaterial | null
}

/**
 * placeMaterial places the view's material on a surface: a cutout (keeps the game's texture), a
 * lit copy, a tinted copy, or a layered material (a promise shared by composition, placed on
 * resolution in `ctx.jobs`). A cutout layered material carries the mask in its base color's
 * alpha: the layered material applies an alpha test on its texture, instead of going through a
 * separate MASK material.
 */
function placeMaterial(o: THREE.Mesh, source: THREE.MeshStandardMaterial, extras: MaterialExtras, key: Family, ctx: MaterialContext): void {
  const image = extras.emissionImage === true
  // The family material this surface's geometry draws with: the smooth twin when it carries
  // normals (BuildFormat 82), the faceted family material otherwise.
  const family = ctx.family(key, o.geometry)
  if (extras.eau !== undefined) {
    // The game's forward water: its own material, before any glass or see-through rule.
    const water = ctx.water(source, extras)
    if (water) {
      o.material = water
      return
    }
  }
  if (source.alphaTest > 0 && source.map && !extras.couches) {
    // A layerless cutout material (glTF `MASK`): it keeps its texture, its holes show.
    const m = family.clone()
    m.color.set(1, 1, 1)
    m.map = source.map
    m.alphaTest = source.alphaTest
    applyGlow(m, source)
    ctx.screens(m, source)
    if (emits(source)) ctx.animateGlow(m, source, image)
    ctx.owned.push(m)
    o.material = m
    return
  }
  if (key === 'seeThrough' && !extras.vitre && emits(source) && !MULTIPLY_BLENDS.has(extras.melange ?? 0)) {
    // A see-through emitter (holographic sign, hologram): added over what is behind it, not glass.
    o.material = ctx.seeThroughGlow(source, extras, o.geometry)
    if (BLACK_BASE_SIGNS.has(source.name) && o.parent) {
      const base = blackBaseUnder(o)
      ctx.owned.push(base.material as THREE.Material)
      o.parent.add(base)
    }
    return
  }
  if (extras.decal && source.map) {
    // A colored sheet decal: its print, blended over the surface beneath.
    const print = ctx.decalPrint(source, o.geometry)
    o.material = print
    const mask = extras.decalMasque
    if (mask && !print.userData[DECAL_MASK_PENDING]) {
      // A masked decal (Live Fire's Academy poster): its coverage mask, set before the warm-up.
      print.userData[DECAL_MASK_PENDING] = true
      ctx.jobs.push(loadTextureOrSkip(ctx.parser, mask.index, `decal ${extras.id ?? '?'} coverage mask`).then((t) => {
        if (t) applyDecalMask(print, t, mask.texCoord)
      }))
    }
    return
  }
  if (extras.shader !== undefined && STENCIL_DECAL_SHADERS.has(extras.shader) && source.map) {
    // One of the game's stencil decals (wall logos and markings): its texture is not an opaque
    // image but a mask map; it is placed tinted over the wall behind it. With no base texture, it
    // keeps today's family behavior.
    o.material = ctx.decalStencil(source.map, extras.pochoir)
    return
  }
  if (extras.surfaceDure && source.map && !extras.teinte && !extras.couches && key !== 'seeThrough') {
    // A coated hard surface (a Forge prop, a weapon on a rack): its baked coating, not the family's
    // flat tint. A Forge-painted one (`teinte`) keeps its decoded paint below.
    o.material = ctx.coated(family, source, image)
    return
  }
  o.material = emits(source) ? ctx.glowCopy(family, source, image) : family
  if (key === 'seeThrough' && extras.vitre && extras.couches && !emits(source)) {
    const tint = glassTintOf(extras.couches)
    // Below 0.25 linear brightness, multiply blending obscures the view rather than reading as a tint.
    if (tint && (tint[0] + tint[1] + tint[2]) / 3 >= 0.25) o.material = ctx.tintedGlass(tint)
  }
  if (key === 'seeThrough' && extras.vitre && !emits(source)) {
    // The game's 71ea41c5 glass: its own opacity and color, not the clear placeholder.
    const glass = readGameGlass(extras.verre)
    if (glass) o.material = ctx.gameGlass(glass, readGlassMaps(extras.verreCartes))
  }
  if (extras.teinte && !extras.couches && key !== 'seeThrough' && !emits(source)) o.material = ctx.tintCopy(family, source, extras.teinte)
  // A light masked by a texture stays on its lit copy (`glowCopy`): the layered shader's thirteen
  // samplers plus the lighting maps leave no texture unit for the mask under WebGL 2's sixteen.
  if (extras.couches && (key !== 'seeThrough' || seeThroughLayers(key, extras)) && !source.emissiveMap && prepareLayerUVs(o.geometry, extras.couches)) {
    // One layered material per distinct composition (family, layers, own light, cutout): surfaces
    // of the same composition share it, and drawing only changes material between them.
    // An animated light has its own material: its light moves alone (`glowAnimation3d`).
    // So has a pad surface whose light follows its pad's state (`objectGlow3d` STATE_GLOW_KEY, `forgeProps3d`).
    const anim = emits(source) && (readGlowAnim(extras) || source.userData?.[STATE_GLOW_KEY]) ? `:${source.uuid}` : ''
    const glow = emits(source) ? `${source.emissive.getHex()}:${source.emissiveIntensity}:${image}${anim}` : ''
    const alphaTest = source.alphaTest > 0 ? `|a${source.alphaTest}` : ''
    const coverage = extras.couverture !== undefined ? `|c${extras.couverture}` : ''
    const blend = key === 'seeThrough' ? `|m${extras.melange ?? 0}` : ''
    // Shading by the geometry's own normals too: a smooth layered material is never shared with
    // a surface whose GLB carries no normals.
    const faceted = shadesFaceted(o.geometry) ? 'f' : 's'
    const signature = `${key}|${glow}|${alphaTest}${coverage}${blend}|${faceted}|${JSON.stringify(extras.couches)}`
    let shared = ctx.layered.get(signature)
    if (!shared) {
      const densityNote = layeredGlassDensityNote(extras)
      if (densityNote) console.info(densityNote)
      shared = layeredMaterial(family, extras.couches, ctx.parser).then((m) => {
        applyGlow(m, source)
        ctx.screens(m, source)
        if (emits(source)) ctx.animateGlow(m, source, image)
        if (source.alphaTest > 0) m.alphaTest = source.alphaTest
        applyCoverage(m, extras.couverture)
        if (key === 'seeThrough') seeThroughBlending(m, extras.melange, THREE.NormalBlending)
        ctx.owned.push(m)
        return m
      })
      ctx.layered.set(signature, shared)
    }
    ctx.jobs.push(shared.then((m) => {
      o.material = m
      // A cutout's shadow cuts the same holes (the game's depth-only program clips, as on
      // Streets' torn posters); three.js's own depth material would cast the whole surface. A
      // merged cut surface takes the merge's own (layeredMerge3d, mergedCutDepth) in its place.
      const depth = layeredCutDepth(m)
      if (depth) o.customDepthMaterial = depth
    }))
  }
}

/**
 * prepareSurfaces decodes the GLB, sorts its surfaces by family, places the view's materials on
 * them (layers, cutouts, own light) and tags them for the inspector; `ombre*` nodes are hidden.
 * `mergeLimits`: opaque layered materials get converted to merged materials (`convertLayered`).
 */
/**
 * stepManager: a loading manager that reports the "materials" step. Decoding the GLB's images is
 * its long wait; the manager counts them (itemStart / itemEnd, one per image) so the bar advances
 * image by image, and with no image it stays at the start of the bar. A function of its own: the
 * decoder keeps its manager, and the progress closure must hold `onStep` only, never the GLB.
 */
function stepManager(onStep: StepCallback): LoadingManager {
  const manager = new LoadingManager()
  manager.onProgress = (_url, done, total) => onStep('materials', done, total)
  return manager
}

/**
 * packNormals stores every float vertex normal under `root` as 8-bit normalized integers (12 bytes
 * a vertex down to 3, on the GPU and in memory). The game's own normals are 10-bit (himap
 * geometry_normales.go) and the GLB keeps them as floats; 8 bits (1/127, under half a degree) is
 * the precision glTF's own quantization uses for normals. A buffer shared by several surfaces is
 * converted once and stays shared. Interleaved or already-integer normals are left as they are.
 */
export function packNormals(root: THREE.Object3D): void {
  const packed = new Map<THREE.BufferAttribute, THREE.BufferAttribute>()
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const n = mesh.geometry.getAttribute('normal')
    if (!isPackable(n)) return
    let out = packed.get(n)
    if (!out) {
      out = packedNormal(n)
      packed.set(n, out)
    }
    mesh.geometry.setAttribute('normal', out)
  })
}

/** parseGlb decodes the GLB; the buffer is named here only, never in `prepareSurfaces`'s closures. */
function parseGlb(buffer: ArrayBuffer, onStep: StepCallback, ktx2: KTX2Loader | null, label: string, origin: GlbOrigin | null) {
  onStep('materials', 0, 0)
  const loader = withKtx2(new GLTFLoader(stepManager(onStep)), ktx2, origin)
  return timed(`${label}:gltf-parse`, () => loader.parseAsync(buffer, ''))
}

async function prepareSurfaces(buffer: ArrayBuffer, onStep: StepCallback, mergeLimits: ArrayLimits | null, ktx2: KTX2Loader | null, label: string, origin: GlbOrigin | null = null): Promise<Prepared> {
  const gltf = await parseGlb(buffer, onStep, ktx2, label, origin)
  const materialsStart = now()
  timedSync(`${label}:markers`, () => dropMarkerObjects(gltf.scene))
  timedSync(`${label}:normals`, () => packNormals(gltf.scene))
  const { mats, groups, owned } = familyMaterials()
  // A smooth twin of a family material, for the geometries that carry the game's own vertex
  // normals (BuildFormat 82): the same look, drawn from the normals instead of per face. The
  // family material itself stays faceted and serves the geometries without normals; a map can
  // carry both (a structure group writes normals only if every mesh in it has them).
  const smooth = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>()
  const familyOf = (key: Family, geometry: THREE.BufferGeometry): THREE.MeshStandardMaterial => {
    const base = mats[key]
    if (!base.flatShading) return base
    if (!shadesFaceted(geometry)) {
      let s = smooth.get(base)
      if (!s) {
        s = base.clone()
        s.flatShading = false
        smooth.set(base, s)
        owned.push(s)
      }
      return s
    }
    return base
  }
  // One lit copy of a family material per emitting game material and shading: the base (faceted
  // family material or its smooth twin) is in the key.
  const glowing = new Map<string, THREE.MeshStandardMaterial>()
  const glowAnimation = new GlowAnimator()
  const animateGlow = (material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial, source: THREE.MeshStandardMaterial, image: boolean) => {
    const extras = (source.userData ?? {}) as MaterialExtras
    const specs = readGlowAnim(extras)
    if (specs) glowAnimation.add(material, source, specs, image, extras.id ?? 0)
  }
  const glowCopy = (base: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial, image: boolean) => {
    const key = `${source.uuid}|${base.uuid}`
    let m = glowing.get(key)
    if (!m) {
      m = base.clone()
      applyGlow(m, source)
      screens(m, source)
      if (source.emissiveMap) {
        // Its game color under the mask: the glTF base color, the material's first layer.
        m.map = source.map
        m.color.copy(source.color)
      }
      animateGlow(m, source, image)
      owned.push(m)
      glowing.set(key, m)
    }
    return m
  }
  // The walk's pending placements (layered materials, sign masks), awaited at its end.
  const jobs: Promise<void>[] = []
  // One screen family per game material (`screenFamily3d`): its blend weight and scanline, on the
  // lit copy. The scanline texture is a GLB texture, resolved like a sign mask's, on a job.
  const screensDone = new Set<THREE.Material>()
  const screens = (m: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial) => {
    if (screensDone.has(m)) return
    screensDone.add(m)
    const fam = readScreenFamily((source.userData ?? {}) as MaterialExtras)
    if (!fam) return
    // Its picture at the game's light, off the stand-in (`screenAtGameLevel`): now, not on the job
    // below, so the warm-up and the batches read the final strength (a uniform, no new program).
    screenAtGameLevel(m, source)
    const scan = fam.scanline
    const control = fam.control
    const info: ScreenInfo = {
      amount: fam.montant,
      panning: scan?.panning ?? 0,
      white: scan?.white ?? 1,
      black: scan?.black ?? 0,
      transform: uvTransform(scan?.scale ?? [1, 1], scan?.offset ?? [0, 0]),
      scanlineTexture: null,
      controlTexture: null,
      controlTransform: uvTransform(control?.scale ?? [1, 1], control?.offset ?? [0, 0]),
      controlRoughness: control?.roughness ?? null,
    }
    // A family texture the GLB fails to decode is drawn without (scan white, cb 1), with a warning.
    const familyTexture = (index: number | undefined, what: string): Promise<THREE.Texture | null> =>
      index === undefined
        ? Promise.resolve(null)
        : loadTextureOrSkip(gltf.parser, index, `screen ${what}`)
    jobs.push(
      Promise.all([familyTexture(scan?.texture, 'scanline'), familyTexture(control?.texture, 'control map')]).then(([s, k]) =>
        applyScreenFamily(m, {
          ...info,
          scanlineTexture: scan && s ? screenTexture(s, scan) : null,
          controlTexture: control && k ? screenTexture(k, control) : null,
        }),
      ),
    )
  }
  // One additive (or maximum) material per game material that emits over what is behind it.
  const seeThroughGlowing = new Map<THREE.Material, THREE.MeshBasicMaterial>()
  const seeThroughGlow = (source: THREE.MeshStandardMaterial, extras: MaterialExtras, geometry: THREE.BufferGeometry) => {
    let m = seeThroughGlowing.get(source)
    if (!m) {
      const glow = seeThroughGlowMaterial(source, extras)
      m = glow
      animateGlow(glow, source, extras.emissionImage === true)
      owned.push(glow)
      seeThroughGlowing.set(source, glow)
      // A holographic sign's border mask (signMask3d): once read, the sign draws at the game's
      // level. Without its texture or its coordinate set, the sign keeps the stand-in.
      const mask = BLACK_BASE_SIGNS.has(source.name) ? null : readSignMask(extras)
      if (mask && !geometry.getAttribute(mask.texCoord === 0 ? 'uv' : `uv${mask.texCoord}`)) {
        console.warn(`3D replay: sign material ${extras.id ?? '?'} has no uv set ${mask.texCoord} for its border mask; drawn on the stand-in`)
      } else if (mask) {
        jobs.push(loadTextureOrSkip(gltf.parser, mask.texture, `sign ${extras.id ?? '?'} border mask`).then((t) => {
          if (t) applySignMask(glow, source, maskTexture(t, mask), mask)
        }))
      }
    }
    return m
  }
  // One tinted copy of a family material per distinct flat color (the game's roughness and metal).
  const tinted = new Map<string, THREE.MeshStandardMaterial>()
  const tintCopy = (base: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial, tint: [number, number, number]) => {
    const signature = `${base.uuid}|${tint.join(',')}|${source.roughness}|${source.metalness}`
    let m = tinted.get(signature)
    if (!m) {
      m = base.clone()
      m.color.setRGB(tint[0], tint[1], tint[2], THREE.LinearSRGBColorSpace)
      m.roughness = source.roughness
      m.metalness = source.metalness
      owned.push(m)
      tinted.set(signature, m)
    }
    return m
  }
  // One coated copy of a family material per coated hard surface and base (faceted or smooth): its
  // baked base color, and roughness (G) and metal (B) from the one metallic-roughness image (glTF's
  // channels, glb_surface.go), at factors of 1 as the build writes them.
  const coatedCopies = new Map<string, THREE.MeshStandardMaterial>()
  const coated = (base: THREE.MeshStandardMaterial, source: THREE.MeshStandardMaterial, image: boolean) => {
    const signature = `${source.uuid}|${base.uuid}`
    let m = coatedCopies.get(signature)
    if (!m) {
      m = base.clone()
      m.color.set(1, 1, 1)
      m.map = source.map
      m.roughness = 1
      m.metalness = 1
      m.roughnessMap = source.roughnessMap
      m.metalnessMap = source.metalnessMap
      m.normalMap = source.normalMap
      m.normalScale.copy(source.normalScale)
      applyGlow(m, source)
      screens(m, source)
      if (emits(source)) animateGlow(m, source, image)
      owned.push(m)
      coatedCopies.set(signature, m)
    }
    return m
  }
  // One tinted glass per distinct tint: the game's dark glass (a layered `vitre` material),
  // placed at the tinted glass's opacity instead of the family's clear glass.
  const tintedGlass = new Map<string, THREE.MeshBasicMaterial>()
  const tintedGlassCopy = (tint: [number, number, number]) => {
    const signature = tint.map((v) => Math.round(v * 1000) / 1000).join(',')
    let m = tintedGlass.get(signature)
    if (!m) {
      m = drawOnce(new THREE.MeshBasicMaterial({ blending: THREE.MultiplyBlending, premultipliedAlpha: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }))
      m.color.setRGB(tint[0], tint[1], tint[2], THREE.LinearSRGBColorSpace)
      owned.push(m)
      tintedGlass.set(signature, m)
    }
    return m
  }
  // One game glass per distinct recipe (`gameGlass3d`).
  const gameGlasses = new Map<string, THREE.MeshStandardMaterial>()
  const gameGlassCopy = (g: GameGlass, maps: GameGlassMaps) => {
    const signature = gameGlassKey(g, maps)
    let m = gameGlasses.get(signature)
    if (!m) {
      const made = gameGlassMaterial(g)
      m = made
      owned.push(made)
      gameGlasses.set(signature, made)
      // Its control maps, bound before the warm-up (the samplers are in the program either way).
      for (const which of ['controle', 'stries'] as const) {
        const map = maps[which]
        if (!map) continue
        jobs.push(loadTextureOrSkip(gltf.parser, map.index, `glass ${which} map`).then((t) => {
          if (t) setGlassMap(made, which, t, map)
        }))
      }
    }
    return m
  }
  // One stencil decal per distinct texture, color and opacity.
  const decalStencil = new Map<string, THREE.MeshStandardMaterial>()
  const decalStencilCopy = (texture: THREE.Texture, pochoir?: Stencil) => decalStencilMaterial(texture, decalStencil, pochoir)
  const decalPrints = new Map<string, THREE.MeshStandardMaterial>()
  const decalPrint = (source: THREE.MeshStandardMaterial, geometry: THREE.BufferGeometry) => decalPrintMaterial(source, shadesFaceted(geometry), decalPrints)
  // One water material per game material (`water3d`); the model takes the snapshot probe with its first.
  const waters = new Map<THREE.Material, THREE.MeshStandardMaterial | null>()
  const water = (source: THREE.MeshStandardMaterial, extras: MaterialExtras) => {
    if (waters.has(source)) return waters.get(source) ?? null
    const info = readWater(extras.eau)
    const m = info ? waterMaterial(info) : null
    if (m) owned.push(m)
    waters.set(source, m)
    return m
  }
  const ctx: MaterialContext = { mats, family: familyOf, owned, layered: new Map(), jobs, parser: gltf.parser, glowCopy, animateGlow, screens, seeThroughGlow, tintCopy, coated, tintedGlass: tintedGlassCopy, gameGlass: gameGlassCopy, decalStencil: decalStencilCopy, decalPrint, water }
  const instanced: THREE.InstancedMesh[] = []
  const plants: PlantEntry[] = []
  const geometryOf = geometryPerMaterial()
  // A placed object that drives its light's color (an equipment pad) gets its own source copy.
  const drivenSource = objectDrivenSources(gltf.scene)
  const skinned: THREE.Mesh[] = []
  const glass: THREE.Mesh[] = []
  // The map's moving nodes (`mapMotion3d`): excluded from the merges and batches below.
  const motion = collectMotionNodes(gltf.scene)
  timedSync(`${label}:traverse`, () => gltf.scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    const source = o instanceof THREE.InstancedMesh ? (o.material as THREE.MeshStandardMaterial) : drivenSource(o, o.material as THREE.MeshStandardMaterial)
    const extras = (source.userData ?? {}) as MaterialExtras
    const node = o.parent?.name || o.name
    // The level's reflection probe the build gave this surface's material (`gameReflections3d`),
    // kept on the mesh: the layered merge below shares one material across probes.
    const probe = reflectionProbeOf(extras)
    if (probe !== null) o.userData[MESH_PROBE_KEY] = probe
    if (isShadowOnlyNode(o) || (extras.shader !== undefined && SCREEN_EFFECT_SHADERS.has(extras.shader))) {
      o.visible = false
      neverDrawn.add(o)
      return
    }
    if (!(o instanceof THREE.InstancedMesh) || isPlantNode(node)) o.geometry = geometryOf(o.geometry, source)
    if (o instanceof THREE.SkinnedMesh) {
      // An animated Forge prop's piece (rack, pad: `forgeProps3d`): drawn and lit like structure.
      tagSurface(o, source, extras.shader, 'structure')
      placeMaterial(o, source, extras, 'structure', ctx)
      skinned.push(o)
      o.castShadow = o.receiveShadow = true
      return
    }
    if (o instanceof THREE.InstancedMesh && isPlantNode(node)) {
      // The instanced map meshes (himap glb_plantes.go, docs/PERFORMANCE.md 7.2): every mesh placed
      // 16+ times (the plants until BuildFormat 133), placements the merged map baked, now one
      // object-space mesh and its placements. Drawn with the family, material and probe the merged map
      // gave them; they stay out of the merges and the shadow proxies (which read world-space copies)
      // and cast with three's batched shadow depth. Their rays, back faces and depth prepass are given
      // back from the batch (`instancedRays3d`, `indexSurfaces`, `batchDraws`). Made at load, so the
      // warm-up compiles them.
      const screen = extras.screenFamily !== undefined
      const key: Family = extras.eau !== undefined || ((extras.melange ?? 0) !== 0 || extras.vitre) && !screen ? 'seeThrough' : node.startsWith('decor') ? 'decor' : 'structure'
      tagSurface(o, source, extras.shader, key)
      placeMaterial(o, source, extras, key, ctx)
      // Batched with its coarser levels below (`plantBatch3d`), once the layered jobs placed its material.
      const couches = extras.couches
      plants.push({ mesh: o, source, prepare: couches ? (g) => void prepareLayerUVs(g, couches) : undefined })
      o.castShadow = castsSunShadow(key, extras)
      o.receiveShadow = true
      return
    }
    if (o instanceof THREE.InstancedMesh) {
      // A terrain's scattered clumps (grass, `decorHerbe*`): tens of thousands of copies of one
      // small cutout mesh. They get their material and receive shadows, and stay out of the
      // families' passes (ray index, shadow proxies, merging), which read one copy only.
      // The game's grass pixel rule, in part: the GLB carries each blade's vertex normal (himap
      // 276b8a40's dcrt frame, `ajouteNormalesGLB`), the smooth twin's standard material lights
      // from it, and three.js flips it on back faces (`gl_FrontFacing`) for the DoubleSide below.
      // NOT DONE: the game's root blend toward the instance up axis, nG = normalize(mix(up, n, w))
      // (Library livefire-green-building.md section 4); its inputs (h, NearNorm, FarNorm) are not
      // exported yet, so blade roots light from the blade normal rather than from up.
      tagSurface(o, source, extras.shader, 'decor')
      placeMaterial(o, source, extras, 'decor', ctx)
      instanced.push(o)
      o.castShadow = false
      o.receiveShadow = true
      return
    }
    // Water is see-through by family whatever its blend byte: kept out of the ground ray's
    // surfaces, the merges, the backs and the sun's shadow, as when it was drawn as glass.
    // The game's screen family is an opaque surface shader (170fd0e8 writes the deferred G-buffer):
    // a screen's blend byte and glass flag are not transparency; it draws opaque at its blend
    // weight, so its mix byte and glass flag keep it out of the see-through family.
    const screen = extras.screenFamily !== undefined
    const key: Family = extras.eau !== undefined || ((extras.melange ?? 0) !== 0 || extras.vitre) && !screen ? 'seeThrough' : node.startsWith('decor') ? 'decor' : 'structure'
    tagSurface(o, source, extras.shader, key)
    placeMaterial(o, source, extras, key, ctx)
    groups[key].push(o)
    if (key === 'seeThrough' && extras.vitre) glass.push(o)
    // A dark pane stands in for glass: as in the game, the sun crosses it (Recharge's skylight
    // casts its girder lattice on the floor, not one solid shadow).
    // A decal print lies on its wall and casts nothing (blended, its quad would shadow whole).
    o.castShadow = castsSunShadow(key, extras)
    o.receiveShadow = true
  }))
  await timed(`${label}:layered`, () => Promise.all(ctx.jobs))
  measureSince(`${label}:materials`, materialsStart)
  // A model with water takes the scene snapshot its water reads (`water3d.makeWaterProbe`); its
  // dispose (the scene's geometries) releases it.
  if ([...waters.values()].some((m) => m !== null)) gltf.scene.add(makeWaterProbe())
  // A clump's cards are seen from both sides, as in the game. Their layered materials are theirs
  // alone (the composition names their cutout and gradient).
  const familyShared = new Set<THREE.Material>(Object.values(mats))
  for (const o of instanced) for (const m of [o.material].flat()) if (!familyShared.has(m)) m.side = THREE.DoubleSide
  // By patch of ground from here on, so the ones out of view or behind a wall are not drawn (`clumpPatches3d`).
  const clumps = instanced.flatMap((o) => splitClumps(o))
  for (const m of decalStencil.values()) owned.push(m)
  for (const m of decalPrints.values()) owned.push(m)
  // The motion nodes (`mapMotion3d`) keep their own surfaces: a static batch would freeze or drop
  // them, since their translation moves on the film's clock.
  const drawn = [...groups.structure, ...groups.decor].filter((o) => !motion.has(o))
  // The skinned meshes are not merged, but they are in `all`: a layered material they share with a
  // merged surface stays alive (`retire` releases only what no surface draws). The motion meshes
  // are in `all` for the same reason: their geometry shares vertex buffers with the merged ones.
  const motionMeshes = [...motion.keys()].filter((o): o is THREE.Mesh => o instanceof THREE.Mesh)
  // The plants too (their batches, or the instanced mesh a plant kept): drawn out of the merge, they
  // share the glTF material of the merged surfaces with the same shader, and without them `retire`
  // released that material's maps under them (Aquarius on Batch C: every open failed at the first
  // upload of a plant's emptied KTX2 map, 2026-12-05).
  const plantMaterials = new Set(plants.flatMap((p) => [p.mesh.material].flat()))
  const plantMeshes: THREE.Mesh[] = []
  if (plantMaterials.size > 0) gltf.scene.traverse((o) => {
    if (o instanceof THREE.Mesh && [o.material].flat().some((m) => plantMaterials.has(m))) plantMeshes.push(o)
  })
  // The instanced nodes get a merge of their own (their layered materials become merged ones, each
  // vertex's composition in `cRow`), so the batching below groups every node of one merged material
  // in one batch: one draw per pass for hundreds of meshes and materials (Aquarius BuildFormat 133:
  // about 400 material and probe keys among its 403 instanced nodes). Their own, two arrays short
  // (BATCHED_LIMITS): a batch's program reads its instance matrices and draw ids from two more
  // textures, and a merged material planned for the map's 16 units went to 17 as a batch (Aquarius on
  // Batch H, 2026-12-05: the texture-unit banner). A composition the plan rejects keeps its own
  // layered material, which fills the units too: `batchPlants` keeps those nodes instanced.
  const instancedMeshes = plants.map((p) => p.mesh)
  const all = [...drawn, ...groups.seeThrough, ...skinned, ...motionMeshes, ...plantMeshes, ...instancedMeshes]
  const merge = mergeLimits ? timedSync(`${label}:merge`, () => convertLayered(drawn, all, owned, mergeLimits)) : null
  const batched: ArrayLimits | null = mergeLimits && { ...mergeLimits, maxArrays: Math.min(mergeLimits.maxArrays, BATCHED_LIMITS.maxArrays) }
  if (batched && instancedMeshes.length > 0) {
    timedSync(`${label}:merge-instanced`, () => convertLayered(instancedMeshes, all, owned, batched))
  }
  // What both left apart, together (they share compositions), at the batches' limits: any of these
  // surfaces may be drawn as one.
  if (batched) {
    const rest = timedSync(`${label}:merge-rest`, () => convertLayeredRest([...drawn, ...instancedMeshes], all, owned, batched))
    if (rest.length > 0) {
      console.info(`3D replay: layers left apart, ${rest.length} more merges: ` + rest.map((r) => `${r.stats.materialsBefore} -> ${r.stats.materialsAfter} materials (${r.stats.meshes} surfaces, ${r.stats.arrays.length} arrays)`).join(', ') + `; ${rest[rest.length - 1].stats.rejected} still apart`)
    }
  }
  // The instanced meshes at their game LOD (docs/PERFORMANCE.md 7.2): the instanced nodes of one
  // material, family and flags become one LevelBatch with every node's coarser levels (`plantBatch3d`),
  // with the material the merge just placed. Made here, before the warm-up.
  let instancedDraws: PlantDraw[] = []
  if (plants.length > 0) {
    gltf.scene.updateMatrixWorld(true)
    // The map the GLB names (`asset.extras.module`): Jordan's level marks are per map (`levelOverrides3d`).
    const module = (gltf.asset as { extras?: { module?: unknown } } | undefined)?.extras?.module
    instancedDraws = await timed(`${label}:plants`, () => batchPlants(plants, gltf.parser as unknown as GltfParserLike, undefined, typeof module === 'string' ? module : null))
  }
  for (const m of owned) guardMaterial(m)
  const prepared: Prepared = { scene: gltf.scene, groups, skinned, glass, motion, animations: gltf.animations, owned, merge, instanced: instancedDraws, clumps, parser: gltf.parser, glowAnimation }
  // This function's closures (the material copies `glowCopy`, `tintCopy`, `water`..., which the
  // model keeps) share one V8 context with `gltf` and `ctx`, and some of them name `gltf.parser`:
  // the decoder, and the whole GLB body with it, stayed alive for the session (rc.4 heap, Live Fire:
  // a GLTFParser holding a 1,065 MB body after load, 2026-12-08). Every read through them is done
  // (the jobs and plants above are awaited): the decoder is cut off both, so only
  // `prepared.parser` holds it, until `releaseParser`.
  ;(gltf as { parser: GLTFParser | null }).parser = null
  ;(ctx as { parser: GLTFParser | null }).parser = null
  return prepared
}

/**
 * geometryPerMaterial returns a function giving each (geometry, source material) pair a geometry
 * object of its own. three.js's glTF loader hands every primitive with the same vertex and index
 * accessors one shared geometry, whatever its material: a Forge variant draws one model in several
 * styles that way (AIMBOTZ's sign pieces in red, yellow, green and white share a primitive). The
 * layered pass then writes per-material data onto the geometry (`prepareLayerUVs`'s sets, the
 * merge's index and `cRow`), and the last material written won for every copy: the colored pieces
 * drew white. The copy shares the attributes and index (one GPU buffer each), so only the per
 * material writes diverge; placements of the same mesh and material keep sharing one geometry, as
 * the ray index and bounds expect (`geometriesOf`).
 */
export function geometryPerMaterial(): (geometry: THREE.BufferGeometry, material: THREE.Material) => THREE.BufferGeometry {
  const owner = new Map<THREE.BufferGeometry, THREE.Material>()
  const copies = new Map<THREE.BufferGeometry, Map<THREE.Material, THREE.BufferGeometry>>()
  return (geometry, material) => {
    const first = owner.get(geometry)
    if (first === undefined) {
      owner.set(geometry, material)
      return geometry
    }
    if (first === material) return geometry
    let byMaterial = copies.get(geometry)
    if (!byMaterial) copies.set(geometry, (byMaterial = new Map()))
    let copy = byMaterial.get(material)
    if (!copy) {
      copy = new THREE.BufferGeometry()
      for (const [name, a] of Object.entries(geometry.attributes)) copy.setAttribute(name, a)
      copy.setIndex(geometry.index)
      for (const g of geometry.groups) copy.addGroup(g.start, g.count, g.materialIndex)
      copy.setDrawRange(geometry.drawRange.start, geometry.drawRange.count)
      copy.boundingBox = geometry.boundingBox?.clone() ?? null
      copy.boundingSphere = geometry.boundingSphere?.clone() ?? null
      copy.userData = { ...geometry.userData }
      byMaterial.set(material, copy)
    }
    return copy
  }
}

/**
 * tightenBounds measures a surface's bounding box and sphere over only the vertices its index
 * references. A GLB's surfaces share one vertex buffer: three.js's default measurement covers the
 * whole buffer, giving every surface the map's own bounds, so nothing out of view gets culled
 * from drawing.
 */
export function tightenBounds(geometry: THREE.BufferGeometry): void {
  const index = geometry.index
  const position = geometry.getAttribute('position')
  if (!index || !position || index.count === 0) return
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  for (let i = 0; i < index.count; i++) box.expandByPoint(v.fromBufferAttribute(position, index.getX(i)))
  const sphere = new THREE.Sphere()
  box.getCenter(sphere.center)
  let farthest = 0
  for (let i = 0; i < index.count; i++) {
    farthest = Math.max(farthest, sphere.center.distanceToSquared(v.fromBufferAttribute(position, index.getX(i))))
  }
  sphere.radius = Math.sqrt(farthest)
  geometry.boundingBox = box
  geometry.boundingSphere = sphere
}

/**
 * geometriesOf returns the distinct geometries of `meshes`: a variant's objects place the same
 * geometry in several spots (nodes sharing a glTF mesh), and its ray index as well as its bounds,
 * taken in its own frame, hold for all of its placements.
 */
export function geometriesOf(meshes: readonly THREE.Mesh[]): THREE.BufferGeometry[] {
  return [...new Set(meshes.map((m) => m.geometry))]
}

/**
 * indexSurfaces builds the ray-casting index (structure, translucent) and returns the model.
 * `bvhCache`, when given, is tried first (`deserializeBVHCache`): on a match it replaces the whole
 * build loop below. On any mismatch (format, library version, build options, geometry counts) or
 * when absent, the index is built as before, and the model's `bvhUpload` is a function the caller
 * runs later (off the critical path) to pack the freshly built one for upload; a used cache leaves
 * `bvhUpload` null. Packing itself is NOT done here: for a map the size of Streets (~2000
 * geometries) it is real main-thread work on its own, so it must never run before the first frame.
 */
async function indexSurfaces({ scene, groups, skinned, glass, motion, animations, owned, glowAnimation, instanced }: Prepared, onStep: StepCallback, label: string, bvhCache: ArrayBuffer | null = null): Promise<SurfaceModel> {
  const bvhStart = now()
  // The instanced meshes' rays (`instancedRays3d`): one hidden mesh per placement of each non-plant
  // node, its structure ones ground surfaces indexed with the map's (one tree per node geometry).
  const rays = timedSync(`${label}:instanced-rays`, () => buildInstancedRays(scene, instanced.map((d) => ({ inst: d.entry.mesh, drawer: d.draw, foliage: d.levels?.foliage ?? true })), tightenBounds))
  const bvh = [...geometriesOf([...groups.structure, ...groups.seeThrough]), ...rays.structureGeometries]
  onStep('index', 0, bvh.length)
  let bvhUpload: (() => ArrayBuffer) | null = null
  const loadedFromCache = bvhCache ? timedSync(`${label}:bvh-load`, () => deserializeBVHCache(bvhCache, bvh)) : false
  if (!loadedFromCache) {
    await new Promise((r) => setTimeout(r, 0))
    // One ray index per geometry: the build is counted, and yielding to the browser every few
    // geometries lets the bar paint without slowing the computation down (nineteen yields at
    // most for the whole map).
    // Diagnostics: the structure index is the one raycasts query; the see-through one is tallied
    // apart to see if it earns its build time.
    const structGeos = new Set([...geometriesOf(groups.structure), ...rays.structureGeometries])
    let structMs = 0
    let seeThroughMs = 0
    const step = Math.max(1, Math.ceil(bvh.length / 19))
    for (let i = 0; i < bvh.length; i++) {
      const geoStart = now()
      // Coarser leaves (100 triangles, not 10): the ground and reticle rays are short and sparse,
      // so the hit test pays only a little more per ray, while the build drops a level of sorting
      // for every doubling (Streets: ~3.3 s to ~1.9 s over its two thousand structure geometries).
      bvh[i].computeBoundsTree({ maxLeafTris: 100 })
      const dt = now() - geoStart
      if (structGeos.has(bvh[i])) structMs += dt
      else seeThroughMs += dt
      onStep('index', i + 1, bvh.length)
      if ((i + 1) % step === 0) await new Promise((r) => setTimeout(r, 0))
    }
    measureSince(`${label}:bvh`, bvhStart)
    measureDuration(`${label}:bvh-structure`, structMs)
    measureDuration(`${label}:bvh-see-through`, seeThroughMs)
    // Deferred: `serializeBVHCache` walks every tree in `bvh` again: left as a thunk, run by the
    // caller once the scene is shown, not here on the cold load's critical path.
    // A sidecar over the server's cap is refused: none is packed (see `bvhCacheBytes`).
    if (bvh.length > 0) {
      const bytes = bvhCacheBytes(bvh)
      if (bytes <= MAX_BVH_SIDECAR_BYTES) bvhUpload = () => serializeBVHCache(bvh)
      else console.info(`3D replay: ${label} ray index ${(bytes / 1048576).toFixed(0)} MiB, over the sidecar cap: not stored`)
    }
  }
  onStep('index', bvh.length, bvh.length)
  timedSync(`${label}:bounds`, () => {
    for (const g of geometriesOf([...groups.structure, ...groups.decor, ...groups.seeThrough])) tightenBounds(g)
  })
  const shadows = timedSync(`${label}:shadow-proxies`, () => buildShadowProxies(scene, [...groups.structure, ...groups.decor].filter((o) => !motion.has(o))))
  // After the material merge: the back reads surfaces' final vertices and indexes. A motion node
  // is drawn from its own moving mesh, so it gets no static back (a back would stay where it was).
  // The structure's instanced batches get theirs drawn from the batch (`backFaces3d` batchBack).
  // One batch draws every node of its key (`plantBatch3d` batchKeyOf): each draw once.
  const instancedDraws = [...new Set(instanced.map((d) => d.draw))]
  const structureBatches = instancedDraws.filter((o) => surfaceFamily(o) === 'structure')
  const backs = timedSync(`${label}:back-faces`, () => buildBackFaces(scene, groups.structure.filter((o) => !motion.has(o)), tightenBounds, structureBatches))

  return {
    root: scene,
    // The skinned Forge props (pads, racks, dispensers) stay out of the ray index: their shells
    // would occlude the pad glow's sight test (`padGlow3d`), and they are not static ground.
    pickables: [...groups.structure.filter((o) => !(o instanceof THREE.SkinnedMesh)), ...rays.pickables],
    seeThrough: groups.seeThrough,
    glass,
    decor: [...groups.decor, ...rays.decor],
    // The instanced draws are lit and probed like any surface (`Lighting.assignProbes`, the glow
    // copies); `batchDraws` keeps them out of its merges.
    surfaces: [...groups.structure, ...groups.decor, ...groups.seeThrough, ...skinned, ...instancedDraws],
    animations,
    glowAnimation,
    bvhUpload,
    dispose() {
      shadows.dispose()
      backs.dispose()
      rays.dispose()
      const geometries = new Set<THREE.BufferGeometry>()
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) geometries.add(o.geometry)
      })
      for (const g of geometries) {
        g.disposeBoundsTree?.()
        g.dispose()
      }
      for (const m of owned) {
        const layerTextures = (m.userData.textures ?? []) as THREE.Texture[]
        for (const v of [...Object.values(m), ...layerTextures]) if (v instanceof THREE.Texture) v.dispose()
        m.dispose()
      }
    },
  }
}
