// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * levelLensFlares3d.ts — THE MAP'S PLACED LENS FLARES: the scenario's own `lens` tags
 * (LensFlareScenario, third_party/map-images/himap/lens_scenario.go), drawn as the SAME
 * camera-facing sprites the equipment pad's glow draws (padGlow3d.ts): the same off-axis and
 * distance fade (`flareWeight`), the same additive blending and render order (`ADD_LIGHT`,
 * `FLARE_RENDER_ORDER`), the same light strength, the game's intensity as it is
 * (`lighting.emissionLevel`), the same radius convention (`PAD_LENS_RADIUS_MODIFIER`) and the same
 * staggered occlusion test (`OCCLUSION_EVERY`, `OCCLUSION_JUMP_U`). The served shape
 * (level_effects.json `lensFlares`/`lensPlacements`, internal/weapons/level_effects.go) is decoded
 * by `parsePadFlare`, the pad glow's own per-flare parser, so a lens flare parses the same way on
 * both paths.
 *
 * Unlike the pad's, a scenario placement is not an effect part: the `lens` tag places it directly
 * (lens_scenario.go), with no delay/duration event to gate it, so it is always "active" here (no
 * `activeEvents`). The sprite is a camera-facing billboard; the placement's orientation
 * (`lensPlacements[].orientation`) gives the marker's forward axis (`haloForward`), and a moving
 * source's caller passes its marker frame's forward to `place`.
 *
 * Visibility follows the game's rule (lensVisibility3d.ts, infinite-library coverage-lens.md
 * "Visibility rule"), the same for every flare:
 * - the angle fade is the marker's forward axis against the direction from the source to the
 *   viewer (`lensAngleFade`), times the far and near fades;
 * - a flare whose occlusion reflection has no intensity or radius is not drawn at all
 *   (`occlusionReflectionDropped`); nor is one behind the eye;
 * - its occlusion test box is the occlusion reflection's radius x inner radius scale held within
 *   the min / max pixels by the game's estimate (`occlusionTestRadius`), centered on the source
 *   moved by the occlusion offset (`occlusionTestCenter`); T is its screen area
 *   (`occlusionTestPixels`), V the pixels of it seen, f = min(V' / max(T, 10), 1)
 *   (`visibleFraction`), averaged over three frames (`smoothVisible`), drawn only above 0.05, and
 *   that factor multiplies every reflection's intensity (`lensOcclusionFactor`).
 * V is the one step not ported: the game counts the box's pixels that pass the depth test against
 * the full-screen depth buffer. Here V = T x the share of five sight lines through the box (its
 * center and the middle of each edge) that `ActionContext.particleCast` (the map's and the posed
 * layer's surfaces; no players, weapons or first-person geometry) lets through, each tested up to
 * its point. Which geometry the game's depth buffer holds at that pass is open in the Library.
 */
import * as THREE from 'three'

import {
  ADD_LIGHT,
  FLARE_RENDER_ORDER,
  FLARE_SIGHT_SLACK_U,
  OCCLUSION_EVERY,
  OCCLUSION_JUMP_U,
  OCCLUSION_VIEW_HEIGHT_PX,
  PAD_LENS_RADIUS_MODIFIER,
  STILL_EYE_U2,
  fadeIn,
  fadeOut,
  parsePadFlare,
  type FlareOccluded,
  type PadFlare,
  type PadReflection,
} from './padGlow3d'
import { libraryTexture } from './indexField3d'
import {
  LENS_NO_OCCLUSION_TEST,
  haloForward,
  lensAngleFade,
  lensOcclusionFactor,
  newVisibleHistory,
  occlusionReflectionDropped,
  occlusionTestCenter,
  occlusionTestPixels,
  occlusionTestRadius,
  reflectionRadiusFactor,
  smoothVisible,
  visibleFraction,
  type LensOcclusion,
} from './lensVisibility3d'
import { emissionLevel } from './lighting'
import { toThree } from './tracks3d'

/**
 * One scenario-placed lens flare: the key of its decoded flare, its world position (Halo axes) and
 * its marker's forward axis (the view's axes, from the placement's orientation; null when absent).
 */
export interface LensPlacement {
  lens: string
  position: readonly [number, number, number]
  forward: readonly [number, number, number] | null
}

/**
 * The viewport width the occlusion box's pixel estimate uses (with OCCLUSION_VIEW_HEIGHT_PX).
 * INFERRED: the game measures its own render target; the viewer's size is not handed to this layer,
 * so a 1920 x 1080 view stands in.
 */
export const OCCLUSION_VIEW_WIDTH_PX = 1920

/** The share of the occlusion box's sight lines `occluded` lets through: its center and the middle of each edge. */
const BOX_SAMPLES: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]

/**
 * boxVisibleShare: the share (0 to 1) of five points of the test rectangle (half-extents `rx`, `ry`,
 * facing the eye, centered at `center`) that `occluded` does not hide from `eye`.
 */
export function boxVisibleShare(occluded: FlareOccluded, eye: THREE.Vector3, center: THREE.Vector3, rx: number, ry: number): number {
  if (!(rx > 0) && !(ry > 0)) return occluded(center) ? 0 : 1
  const view = new THREE.Vector3().subVectors(center, eye).normalize()
  const up = Math.abs(view.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  const right = new THREE.Vector3().crossVectors(view, up).normalize()
  up.crossVectors(right, view).normalize()
  const p = new THREE.Vector3()
  let seen = 0
  for (const [a, b] of BOX_SAMPLES) {
    p.copy(center).addScaledVector(right, a * rx).addScaledVector(up, b * ry)
    if (!occluded(p)) seen++
  }
  return seen / BOX_SAMPLES.length
}

export interface LevelLensFlareData {
  flares: ReadonlyMap<string, PadFlare>
  placements: readonly LensPlacement[]
}

function vec3(v: unknown): [number, number, number] | null {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? [v[0], v[1], v[2]] : null
}

/**
 * parseLevelLensFlares reads `lensFlares`/`lensPlacements` out of the level effects sidecar
 * (level_effects.json): null without at least one placement whose lens tag is readable.
 */
export function parseLevelLensFlares(doc: unknown): LevelLensFlareData | null {
  const d = doc as { lensFlares?: unknown; lensPlacements?: unknown } | null
  if (!d || !d.lensFlares || typeof d.lensFlares !== 'object' || Array.isArray(d.lensFlares) || !Array.isArray(d.lensPlacements)) return null
  const flares = new Map<string, PadFlare>()
  for (const [key, v] of Object.entries(d.lensFlares as Record<string, unknown>)) {
    if (!/^[0-9a-f]{8}$/.test(key)) continue
    const f = parsePadFlare(v)
    if (f) flares.set(key, f)
  }
  const placements: LensPlacement[] = []
  for (const p of d.lensPlacements as Record<string, unknown>[]) {
    const position = vec3((p as { position?: unknown } | null)?.position)
    const orientation = vec3((p as { orientation?: unknown } | null)?.orientation)
    const lens = (p as { lens?: unknown } | null)?.lens
    const f = orientation ? haloForward(orientation[0], orientation[1]) : null
    if (typeof lens === 'string' && flares.has(lens) && position) placements.push({ lens, position, forward: f ? [f.x, f.y, f.z] : null })
  }
  return flares.size > 0 && placements.length > 0 ? { flares, placements } : null
}

interface Occlusion {
  /** The visible share of the occlusion box. */
  visible: number
  /** Where the camera stood at the test. */
  from: THREE.Vector3
  /** Where the source stood at the test (world space; a moving source's changes every frame). */
  to: THREE.Vector3
}

/** A moving source (`buildMoving`): its position in the root's space, and whether `place` set it since the last `update`. */
interface Mover {
  source: THREE.Vector3
  placed: boolean
}

/** Per source, its marker forward and this frame's visibility (computed once per source per frame). */
interface SourceState {
  /** The marker's forward axis in the root's space (null: not known, no angle fade). */
  forward: THREE.Vector3 | null
  /** The two previous visible fractions and the ring index (`smoothVisible`). */
  history: [number, number, number]
  /** The view frame `factor` and `occlusion` were computed in. */
  tick: number
  /** Every reflection's intensity factor this frame: its fades times the occlusion factor. */
  factor: number
  /** The occlusion factor alone (after the gate and the falloff function), for the radius flag. */
  occlusion: number
}

/** One drawn flare sprite as the console reads it (`window.__it3dLensFlares()`). */
export interface LensFlareRow {
  lens: string
  distance: number
  /** The sprite's world size (u). */
  size: [number, number]
  /** The sprite's color after its weight (linear). */
  color: [number, number, number]
}

declare global {
  interface Window {
    /** Debug: the lens flares drawn this frame. */
    __it3dLensFlares?: () => LensFlareRow[]
    /** Debug: true hides every map lens flare. */
    __it3dLensFlaresHide?: boolean
  }
}

interface Drawn {
  lens: string
  distance: number
  sprite: THREE.Sprite
  flare: PadFlare
  reflection: PadReflection
  source: THREE.Vector3
  light: THREE.Color
  /** Set for a moving source's sprite: drawn only in a frame its source was placed. */
  mover: Mover | null
}

function newState(forward: THREE.Vector3 | null): SourceState {
  return { forward, history: newVisibleHistory(), tick: -1, factor: 0, occlusion: 0 }
}

/**
 * The vertical field of view (degrees) the occlusion box is sized with when the layer is given no
 * drawing camera (the free and orbit views). INFERRED: a stand-in, not the game's.
 */
const DEFAULT_FOV_DEG = 70

/**
 * LevelLensFlares3d draws every scenario-placed lens flare, built once the sidecar's entries and
 * the `.fx` texture base are known (the same base the level effects' other textures load from,
 * `base`/`query` as `EffectFiles` takes them, levelEffects3d.ts).
 */
export class LevelLensFlares3d {
  /** Parented to the layer's root (ctx.root, levelEffects3d.ts), so a sprite's own `.position` is
   * that root's local space; every per-frame weight/occlusion test instead works in world space
   * (`rootMatrix`), the same placement convention `LevelEffects3dLayer.update` uses for its other
   * placements (`anchor`/`inverse`). */
  readonly root = new THREE.Group()
  private readonly textures = new Map<string, THREE.Texture>()
  private readonly materials: THREE.SpriteMaterial[] = []
  private drawn: Drawn[] = []
  /** Each source in the root's local space (as built); its world position is recomputed every frame. */
  private sources: THREE.Vector3[] = []
  private readonly occlusion = new Map<THREE.Vector3, Occlusion>()
  private readonly states = new Map<THREE.Vector3, SourceState>()
  private readonly worldForward = new THREE.Vector3()
  private readonly toViewer = new THREE.Vector3()
  private readonly testCenter = new THREE.Vector3()
  /** The moving sources (`buildMoving`), by key. */
  private readonly movers = new Map<string, Mover>()
  private tick = 0
  private readonly toSource = new THREE.Vector3()
  private readonly worldSource = new THREE.Vector3()
  private readonly worldPos = new THREE.Vector3()
  private built = false
  private readonly base: string
  private readonly query: string

  /** `debugHook` false: leave `window.__it3dLensFlares` to the map's own flares (a second instance, the gadgets'). */
  constructor(scene: THREE.Object3D, base: string, query = '', debugHook = true) {
    this.base = base
    this.query = query
    this.root.name = debugHook ? 'level-lens-flares' : 'moving-lens-flares'
    scene.add(this.root)
    if (debugHook && typeof window !== 'undefined') {
      window.__it3dLensFlares = () =>
        this.drawn
          .filter((d) => d.sprite.visible)
          .map((d) => {
            const c = (d.sprite.material as THREE.SpriteMaterial).color
            return { lens: d.lens, distance: d.distance, size: [d.sprite.scale.x, d.sprite.scale.y], color: [c.r, c.g, c.b] }
          })
    }
  }

  /** hide: drop every drawn flare at once, without disposing them (the next `update` resumes them). */
  hide(): void {
    for (const d of this.drawn) d.sprite.visible = false
  }

  /** build places every reflection's sprite at its placement's source; call once per `LevelLensFlareData`. */
  build(data: LevelLensFlareData): void {
    if (this.built) this.clear()
    this.built = true
    for (const p of data.placements) {
      const flare = data.flares.get(p.lens)
      if (!flare) continue
      const source = new THREE.Vector3(...toThree(...p.position))
      this.sources.push(source)
      this.states.set(source, newState(p.forward ? new THREE.Vector3(...p.forward) : null))
      this.addSprites(p.lens, flare, source, null)
    }
  }

  /**
   * buildMoving adds, hidden, the sprites of a flare whose source moves (an equipment gadget's lens
   * flare following its marker, `weaponIdleEffects3d`): one per reflection, the same sprite program
   * as a placed flare's. Made at load for every source the match can show (a key already built is
   * kept); `place` puts its source each frame, and an unplaced source draws nothing.
   */
  buildMoving(key: string, flare: PadFlare): void {
    if (this.movers.has(key)) return
    const mover: Mover = { source: new THREE.Vector3(), placed: false }
    this.movers.set(key, mover)
    this.sources.push(mover.source)
    this.states.set(mover.source, newState(null))
    this.addSprites(key, flare, mover.source, mover)
  }

  /**
   * place puts moving source `key` (`buildMoving`) at world point `world` for the next `update`;
   * `inverse` is the inverse of the layer root's world matrix. `forward` is the source marker's
   * forward axis (world space; its frame's local +X, Halo's forward), which the angle fade and a
   * "marker forward" occlusion offset use; null leaves the source without an angle fade. False for a
   * key not built.
   */
  place(key: string, world: THREE.Vector3, inverse: THREE.Matrix4, forward: THREE.Vector3 | null = null): boolean {
    const m = this.movers.get(key)
    if (!m) return false
    m.source.copy(world).applyMatrix4(inverse)
    m.placed = true
    const st = this.states.get(m.source)
    if (st) {
      if (forward) st.forward = (st.forward ?? new THREE.Vector3()).copy(forward).transformDirection(inverse)
      else st.forward = null
    }
    return true
  }

  /** The number of moving sources built (`buildMoving`). */
  get movingCount(): number {
    return this.movers.size
  }

  private addSprites(lens: string, flare: PadFlare, source: THREE.Vector3, mover: Mover | null): void {
    for (const reflection of flare.reflections) {
      const c = reflection.color.color!
      // The game's strength through the view's compression of material light, as the pad glow's own reflections are lit.
      const light = new THREE.Color().setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace).multiplyScalar(emissionLevel(reflection.intensity.max))
      const material = new THREE.SpriteMaterial({ ...ADD_LIGHT, map: this.texture(reflection.texture, reflection.srgb), rotation: THREE.MathUtils.degToRad(reflection.rotationOffset) })
      this.materials.push(material)
      const sprite = new THREE.Sprite(material)
      sprite.position.copy(source)
      sprite.renderOrder = FLARE_RENDER_ORDER
      sprite.frustumCulled = false
      sprite.visible = false
      this.root.add(sprite)
      this.drawn.push({ lens, distance: 0, sprite, flare, reflection, source, light, mover })
    }
  }

  /**
   * update places and weighs every flare for a camera standing at `cameraPosition`, facing
   * `cameraForward` (both world space), with a vertical field of view of `fovDeg`. `rootMatrix` is
   * the layer's root world matrix, `inverse` its invert (both already computed by the caller for its
   * other placements).
   */
  update(rootMatrix: THREE.Matrix4, inverse: THREE.Matrix4, cameraPosition: THREE.Vector3, cameraForward: THREE.Vector3, occluded: FlareOccluded, fovDeg = DEFAULT_FOV_DEG): void {
    this.tick++
    const hideAll = typeof window !== 'undefined' && window.__it3dLensFlaresHide === true
    for (const d of this.drawn) {
      if (d.mover && !d.mover.placed) {
        d.sprite.visible = false
        continue
      }
      this.worldSource.copy(d.source).applyMatrix4(rootMatrix)
      this.toSource.subVectors(this.worldSource, cameraPosition)
      const distance = this.toSource.length()
      d.distance = distance
      const st = this.states.get(d.source)
      if (st && st.tick !== this.tick) this.weigh(d.flare, d.source, st, rootMatrix, cameraPosition, cameraForward, distance, occluded, fovDeg)
      const w = hideAll || !st ? 0 : st.factor
      d.sprite.visible = w > 0
      if (w <= 0) continue
      const r = d.reflection
      const radius = r.radius.max * PAD_LENS_RADIUS_MODIFIER * reflectionRadiusFactor(r.flags ?? 0, st!.occlusion)
      // World units, standing toward the camera the same way the pad glow's sprites do, then back
      // into the root's local space for the sprite's own (parented) position.
      d.sprite.scale.set(2 * radius * r.scaleX.max, 2 * radius * r.scaleY.max, 1)
      this.worldPos.copy(this.worldSource).addScaledVector(this.toSource, -Math.min(radius, distance / 2) / Math.max(distance, 1e-6))
      d.sprite.position.copy(this.worldPos).applyMatrix4(inverse)
      ;(d.sprite.material as THREE.SpriteMaterial).color.copy(d.light).multiplyScalar(w)
    }
    // A moving source draws again only once placed again.
    for (const m of this.movers.values()) m.placed = false
  }

  /**
   * weigh sets source `key`'s `factor` and `occlusion` for this frame by the game's rule
   * (lensVisibility3d.ts): the angle fade of its marker forward against the direction to the viewer,
   * the far and near fades, the occlusion reflection's drop rule, then the visible fraction of its
   * test box, averaged over three frames, gated at 0.05 and put through the falloff function.
   * `worldSource`/`toSource` hold its world position and the ray from the eye to it.
   */
  private weigh(f: PadFlare, key: THREE.Vector3, st: SourceState, rootMatrix: THREE.Matrix4, eye: THREE.Vector3, cameraForward: THREE.Vector3, distance: number, occluded: FlareOccluded, fovDeg: number): void {
    st.tick = this.tick
    st.factor = 0
    st.occlusion = 0
    // Clip w: the source's depth along the view; at or behind the eye the game makes no test entry.
    const w = this.toSource.dot(cameraForward)
    if (!(w > 0) || !(distance > 0)) return
    const forward = st.forward ? this.worldForward.copy(st.forward).transformDirection(rootMatrix) : null
    this.toViewer.copy(this.toSource).divideScalar(-distance)
    const angle = forward ? lensAngleFade(forward, this.toViewer, f.falloff[0], f.falloff[1]) : 1
    const fades = fadeOut(distance, f.farFade[0], f.farFade[1]) * fadeIn(distance, f.nearFade[0], f.nearFade[1]) * angle
    if (!(fades > 0) || occlusionReflectionDropped(f.occlusion, fades)) return
    let fraction: number
    const o: LensOcclusion | null = f.occlusion
    if ((f.flags ?? 0) & LENS_NO_OCCLUSION_TEST) fraction = 1
    else if (!o) fraction = this.visibleNow(key, this.worldSource, eye, occluded, 0, 0) // a build serving no box: one sight line
    else {
      const r = occlusionTestRadius(o, w, OCCLUSION_VIEW_WIDTH_PX, OCCLUSION_VIEW_HEIGHT_PX)
      const [sx, sy] = o.reflectionScale ?? [1, 1]
      const center = occlusionTestCenter(o, this.worldSource, eye, forward, this.testCenter)
      const share = this.visibleNow(key, center, eye, occluded, r * Math.abs(sx), r * Math.abs(sy))
      const tested = occlusionTestPixels(o, r, w, fovDeg, OCCLUSION_VIEW_HEIGHT_PX)
      // A seen sample stands for at least one passing pixel.
      const seen = share > 0 ? Math.max(1, Math.round(share * tested)) : 0
      fraction = visibleFraction(seen, tested)
    }
    st.occlusion = lensOcclusionFactor(smoothVisible(st.history, fraction), o?.falloffFunction ?? 0)
    st.factor = fades * st.occlusion
  }

  /**
   * visibleNow: the visible share of `key`'s (the source's local-space identity) occlusion box
   * (half-extents `rx`, `ry` world units, centered at `worldTarget`), tested on its staggered frame
   * or after a camera jump, else the last answer (padGlow3d's own stagger). `worldTarget` and `eye`
   * are both world space. A source that moved counts as the eye moving (a moving source,
   * `buildMoving`; a placed one never moves).
   */
  private visibleNow(key: THREE.Vector3, worldTarget: THREE.Vector3, eye: THREE.Vector3, occluded: FlareOccluded, rx: number, ry: number): number {
    const last = this.occlusion.get(key)
    const moved = last ? Math.max(last.from.distanceToSquared(eye), last.to.distanceToSquared(worldTarget)) : Infinity
    if (last && moved <= STILL_EYE_U2) return last.visible // a still eye and source: the static surfaces answer the same
    const slot = Math.max(0, this.sources.indexOf(key))
    if (last && (this.tick + slot) % OCCLUSION_EVERY !== 0 && moved <= OCCLUSION_JUMP_U * OCCLUSION_JUMP_U) return last.visible
    const visible = boxVisibleShare(occluded, eye, worldTarget, rx, ry)
    if (last) {
      last.visible = visible
      last.from.copy(eye)
      last.to.copy(worldTarget)
    } else {
      this.occlusion.set(key, { visible, from: eye.clone(), to: worldTarget.clone() })
    }
    return visible
  }

  private texture(file: string, srgb: boolean): THREE.Texture {
    let tex = this.textures.get(file)
    if (!tex) {
      tex = libraryTexture(`${this.base}/${file}${this.query}`, (err) => console.warn('replay 3D: level lens flare texture unavailable', file, err))
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
      this.textures.set(file, tex)
    }
    return tex
  }

  private clear(): void {
    this.occlusion.clear()
    this.states.clear()
    for (const d of this.drawn) this.root.remove(d.sprite)
    for (const m of this.materials) m.dispose()
    this.materials.length = 0
    this.drawn = []
    this.sources = []
    this.movers.clear()
    this.tick = 0
    this.built = false
  }

  dispose(): void {
    this.clear()
    this.root.removeFromParent()
    for (const t of this.textures.values()) t.dispose()
    this.textures.clear()
  }
}

/**
 * particleCastOccluded adapts `ActionContext.particleCast` (a first-hit cast against the map's and
 * the posed layer's surfaces) to `FlareOccluded`: true when it hits short of `target`, minus only
 * float slack (`FLARE_SIGHT_SLACK_U`; the game tests the box at the source). The cast is asked as a
 * sight ray (its fourth argument, true): the scene's caster then lists cubes for it only within its
 * share of the frame's budget and builds only on its worker (surfaceCaster3d `cast`, the same hit); a cast without that argument ignores it. `blocked`, when
 * given, answers `cast(from, dir, length, true) !== null` itself, stopping at the first hit
 * (`ActionContext.sightBlocked`, SurfaceCaster.blocked): the same answer for less work.
 */
export function particleCastOccluded(
  cast: (from: THREE.Vector3, dir: THREE.Vector3, length: number, sight?: boolean) => { point: THREE.Vector3 } | null,
  eye: THREE.Vector3,
  blocked?: (from: THREE.Vector3, dir: THREE.Vector3, length: number) => boolean,
): FlareOccluded {
  const dir = new THREE.Vector3()
  return (target: THREE.Vector3) => {
    dir.subVectors(target, eye)
    const length = dir.length()
    if (length <= FLARE_SIGHT_SLACK_U) return false
    dir.divideScalar(length)
    return blocked ? blocked(eye, dir, length - FLARE_SIGHT_SLACK_U) : cast(eye, dir, length - FLARE_SIGHT_SLACK_U, true) !== null
  }
}
