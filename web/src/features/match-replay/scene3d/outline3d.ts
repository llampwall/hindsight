// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * outline3d.ts — THE TEAM OUTLINE: a thin line, in the team's color (ally or enemy as seen
 * from the page's player), around each living player's whole silhouette, weapon in hand
 * included, drawn through the map, in the style `OBSERVER_OUTLINE` (`ostd 747b452e`, the
 * non-occluded enemy style; INFERRED, see there), which the game's outline resolve
 * (`shbc b928f0b9`) draws 2.5 pixels wide at 1080 lines, thinning from 2 u to a quarter by 7 u
 * away (infinite-library SOLVED.md "The outline/highlight engine subsystem", "Player outlines").
 *
 * Two compositor passes:
 *  1. THE MASK, right after the scene renders: its own target at the screen's resolution, one
 *     sample a pixel, as the game's outline stencil is: a covered pixel carries (ally, enemy, 0,
 *     player depth), an empty one zeros. Players are rendered into it
 *     with a mask material (bones and poses those of the frame), map or not: a player hidden
 *     by a wall still enters it. A player out of view does not enter it; a distant player
 *     enters it through its stick-figure silhouette placed on its bones (`outlineStand3d`, one
 *     draw call instead of its armor and weapon pieces), its silhouette only making a few
 *     texels (`maskDrawOf`).
 *  2. THE LINE, last (after the pass to screen colors, so the team color comes out as the
 *     settings give it), at full resolution, the resolve's seed rule (`outlineShaders3d`): a
 *     pixel outside the silhouette takes the nearest covered pixel within the line's reach, at
 *     whole-pixel offsets, its distance less one the kernel's s; so a weight-1 line is the one
 *     ring of pixels touching the silhouette. A wall in front does not stop it.
 *
 * NOT drawn as the game does (stated, not guessed):
 *  - the fill's near-depth skip (scene device depth > 0.15, INFERRED reversed-Z, Library `libtool
 *    outline` "near-depth skip"): it drops only view-model-near pixels, so no player at play
 *    distance (the occlusion terms need no scene depth: 1 everywhere under `OBSERVER_OUTLINE`);
 *  - "Scale Outline Distance With Zoom" (the style's flag 1): the thinning reads the player's
 *    depth without the zoom.
 * THE FILL (`shbc c6e4eae7`, Library `libtool outline` "Composite"), inside the silhouette, in the
 * line's pass: team color x fill intensity 0.05 at A = opacity x distance fade (to 0 by 15 u) x the
 * four osgd 023bc98e patterns (`outlinePatterns3d`, written into the mask by the player's own mask
 * material), composited as color A + scene (1 - A (1 - additiveness)). Line and fill go on after
 * tone mapping and grading, in linear light where 1 is paper white, as both kernels do (they decode
 * and re-encode their PQ output); the image here is in screen colors, so the pass decodes and
 * re-encodes it. The line's color is the team color x the style's intensity (`LINE_INTENSITY`).
 * The pass is the compositor's last but the HUD light: the shells (shield effects, camo) are in the
 * scene under it, as the game's kernels run after its scene and its tone map.
 *
 * Nothing is kept from one frame to the next: the scene re-adds the players every frame (`begin`,
 * `add`).
 */
import * as THREE from 'three'
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js'

import { AFTER_AO_LAYER } from './afterAoLayer3d'
import { BODY_CENTER } from './body3d'
import { maskMergeOf, type MaskMerge } from './bodyShadow3d'
import { disposeVariants, eachVariant, kindVariant } from './kindVariant3d'
import { drawStamp } from './matrixWalk3d'
import type { BodyFxState } from './bodyShell3d'
import { LINE_FRAGMENT, MASK_TILE, QUAD_VERTEX, SUBJECT_FRAGMENT, SUBJECT_VERTEX, TILE_FRAGMENT } from './outlineShaders3d'
import { patternUniforms, setPatternTime } from './outlinePatterns3d'
import { skeletonOf, StandFigure } from './outlineStand3d'
import { seeOccluded } from './playerHide3d'
import { drawsOf, forgetShown } from './shownChildren3d'

/**
 * The outline style every player gets in the viewer's free and observer views: `ostd 747b452e`, the
 * NON-OCCLUDED ENEMY style (`glpa 003c79d2` player representation [2] +0x14c; representation [13]'s
 * `8bf0b377` has the same values). INFERRED (the lead's decision, 2026-12-16, docs/TODO.md): the
 * Theater's free camera has no team, so players read as non-friendly, and this style's faint fill
 * matches the game's Theater footage where the friendly `2e3488db`'s 0.3 drew a flat blue; the exe
 * trace of the style the spectator view requests is open. The values are the tag's, as printed by
 * `libtool outline 747b452e` (Z-15 `ostd.xml` offsets, CONFIRMED against the exe's reads at
 * 0x1404a4380 and 0x140559ee8): Opacity 0x30, Additiveness 0x34, Intensity 0x38, Outline Weight
 * 0x3c, Inline Weight 0x40, Distance Fade 0x44..0x4c, Distance Thin 0x50..0x58. Its color (1, 0, 1)
 * is the engine's placeholder: the caller's request replaces it and the fill color (0x1404a48c8),
 * here the team color. Distances are world units of the player's depth; weights are pixels at 1080
 * lines (`ocWeightResolutionScale = height / 1080`, 0x14055a002). Occlusion Mode 0 with Occlusion
 * Fade Multiplier 1 (0x5c, 0x68): the occlusion factor (1 - occ) + 1 x occ is 1 everywhere, so the
 * line and the fill are drawn whole through walls, as the game draws this style.
 */
export const OBSERVER_OUTLINE = {
  opacity: 1,
  additiveness: 0.25,
  intensity: 0.8,
  outlineWeight: 2.5,
  inlineWeight: 0.2,
  distanceFadeStart: 0,
  distanceFadeEnd: 35,
  distanceFadeEndValue: 1.6,
  distanceThinStart: 2,
  distanceThinEnd: 7,
  distanceThinEndValue: 0.25,
} as const
/**
 * The line's intensity on the team color, by side: one style for every player, so both are
 * `OBSERVER_OUTLINE.intensity` (`ocPerOutlineData.color = Color x Intensity`, exe 0x14055a0b5).
 */
export const LINE_INTENSITY = { ally: OBSERVER_OUTLINE.intensity, enemy: OBSERVER_OUTLINE.intensity } as const

/**
 * The player fill, from the same style `ostd 747b452e` (INFERRED choice, see `OBSERVER_OUTLINE`):
 * Fill Intensity 0x7c 0.05, Fill Opacity 0x78 1 (which the request's opacity replaces), Fill
 * Distance Fade 0x80..0x88 0 to 15 u down to 0, Fill Occlusion Mode 0x8c 0 (with the multiplier 1,
 * the term is 1 everywhere), additiveness the style's 0.25. Vertical fade off (flags 0x14 0x2: bit
 * 0 clear).
 */
export const PLAYER_FILL = {
  intensity: 0.05,
  distanceFadeStart: 0,
  distanceFadeEnd: 15,
  distanceFadeEndValue: 0,
} as const

/** fillAlpha: the fill's A for a player at `depth` with pattern factor `p` under opacity `opacity` (the TS mirror of LINE_FRAGMENT's fill). */
export function fillAlpha(depth: number, p: number, opacity: number = OBSERVER_OUTLINE.opacity): number {
  return opacity * distanceRamp(depth, PLAYER_FILL.distanceFadeStart, PLAYER_FILL.distanceFadeEnd, PLAYER_FILL.distanceFadeEndValue) * p
}

/** The kernel's cap on a weight in pixels (`min(weight x scale, 6)`, b928f0b9). */
export const MAX_WEIGHT_PX = 6

/** weightPx: a style weight `weight` in pixels on a target `heightPx` tall (the kernel's scale and cap). */
export function weightPx(weight: number, heightPx: number): number {
  return Math.min(weight * (heightPx / 1080), MAX_WEIGHT_PX)
}

/** distanceRamp: the kernel's ramp at `depth`: 1 up to `start`, `endValue` from `end` on, linear between. */
export function distanceRamp(depth: number, start: number, end: number, endValue: number): number {
  const k = end > start ? Math.min(1, Math.max(0, (end - depth) / (end - start))) : 1
  return endValue + (1 - endValue) * k
}

/**
 * lineAlpha: the kernel's alpha (`b928f0b9`) for a pixel `s` px past the seed pixels (outside: the
 * distance to the nearest seed - 1) of a player at `depth`, on a target `heightPx` tall; `inside`
 * reads the inline weight. 0 past the thinned weight. The TS mirror of LINE_FRAGMENT's `lineAlpha`.
 */
export function lineAlpha(s: number, depth: number, heightPx: number, inside = false): number {
  const o = OBSERVER_OUTLINE
  const w = weightPx(inside ? o.inlineWeight : o.outlineWeight, heightPx) * distanceRamp(depth, o.distanceThinStart, o.distanceThinEnd, o.distanceThinEndValue)
  if (w <= 1e-6 || s > w) return 0
  const a = o.opacity * (1 - Math.max(s, 0) / w) * (w < 1 ? w : 1)
  return a * distanceRamp(depth, o.distanceFadeStart, o.distanceFadeEnd, o.distanceFadeEndValue)
}
/**
 * The radius of the sphere that contains a standing player (u), centered on its group (the
 * body's center): feet and head at `BODY_CENTER`, weapon extended, arms of a clip.
 */
export const AVATAR_RADIUS = 0.6
/** A standing player's height (u): the on-screen size it makes is measured against it. */
const AVATAR_HEIGHT = 2 * BODY_CENTER
/**
 * Below this on-screen height (target px), a player enters the mask through its stick-figure
 * silhouette: it fits in under sixteen texels there, where armor and sticks no longer stand
 * apart under a 1 px line. Above it, the sticks depart from the armor (weapon, twisted
 * torso): whole.
 */
export const STAND_BELOW_PX = 32

/** How a player enters the mask: not at all (out of view), as sticks, or whole. */
export type MaskDraw = 'skip' | 'stand' | 'whole'

/**
 * maskDrawOf: how a player in view or not (`inView`), `heightPx` tall on screen, with or
 * without a skeleton for its stick-figure silhouette (`hasStand`), enters the mask.
 */
export function maskDrawOf(inView: boolean, heightPx: number, hasStand: boolean): MaskDraw {
  if (!inView) return 'skip'
  return hasStand && heightPx < STAND_BELOW_PX ? 'stand' : 'whole'
}

/**
 * projectedHeightPx: the on-screen height (px) of a standing player at depth `viewDepth` (u,
 * along the camera's axis), under a vertical field of view `fovDeg` on `viewHeightPx` pixels.
 */
export function projectedHeightPx(viewDepth: number, fovDeg: number, viewHeightPx: number): number {
  if (viewDepth <= 0) return Infinity
  return (AVATAR_HEIGHT / (2 * viewDepth * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2))) * viewHeightPx
}

/**
 * A player to draw this frame: its root (body and weapon), its skeleton (null without a
 * Spartan, surveyed by `plan`), its team.
 */
interface Subject {
  root: THREE.Object3D
  skeleton: THREE.Skeleton | null
  ally: boolean
}

export class Outline3d {
  /** The mask pass, to place right after the scene renders. */
  readonly maskPass: Pass
  /** The line pass, to place last. */
  readonly linePass: Pass
  private readonly camera: THREE.PerspectiveCamera
  /**
   * The mask, at the screen's resolution with one sample a pixel and read texel by texel: the
   * game's outline stencil is per pixel (the resolve, `b928f0b9`, reads its own coordinate and the
   * seed's, never between texels). The half-resolution multisampled mask it replaces drew a soft
   * edge about two pixels wide where the game draws one (outline.enemy-distance, 2026-12-01).
   */
  private readonly mask = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
  })
  /** Which blocks of the mask hold a player, so the line searches only near one (`TILE_FRAGMENT`). */
  private readonly tiles = new THREE.WebGLRenderTarget(1, 1, {
    format: THREE.RedFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
  })
  private readonly tileQuad: FullScreenQuad
  private readonly lineQuad: FullScreenQuad
  private readonly subjects: Subject[] = []
  private count = 0
  private preparedPlan: 'whole' | 'stand' | null = null
  /** One mask material per frame's player (team and flare are its uniforms). */
  private readonly materials: THREE.ShaderMaterial[] = []
  private readonly swapped: { mesh: THREE.Mesh; material: THREE.Mesh['material'] }[] = []
  private readonly hidden: THREE.Object3D[] = []
  /** The pieces a merged mesh draws in the mask, off every layer for its render, and their layers. */
  private readonly muted: THREE.Object3D[] = []
  private readonly mutedLayers: number[] = []
  /** The merged shadow meshes drawing in the mask (`wear`), ended by `undress`. */
  private readonly merges: MaskMerge[] = []
  /** The distant players' stick-figure silhouettes, rendered together. */
  private readonly stands = new THREE.Group()
  private readonly figures: StandFigure[] = []
  /** The frame's whole players' roots, listed (not adopted) for their one mask render (`drawMask`). */
  private readonly wholes = new THREE.Object3D()
  private readonly clear = new THREE.Color()
  /** The team colors, linear (the pass composites in linear light). */
  private readonly ally = new THREE.Color()
  private readonly enemy = new THREE.Color()
  private readonly frustum = new THREE.Frustum()
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), AVATAR_RADIUS)
  private readonly viewProj = new THREE.Matrix4()
  private readonly center = new THREE.Vector3()

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera
    this.stands.matrixWorldAutoUpdate = false
    this.wholes.matrixWorldAutoUpdate = false
    this.tileQuad = new FullScreenQuad(
      new THREE.ShaderMaterial({
        vertexShader: QUAD_VERTEX,
        fragmentShader: TILE_FRAGMENT,
        uniforms: { tMask: { value: this.mask.texture } },
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
      }),
    )
    this.lineQuad = new FullScreenQuad(
      new THREE.ShaderMaterial({
        vertexShader: QUAD_VERTEX,
        fragmentShader: LINE_FRAGMENT,
        uniforms: {
          tDiffuse: { value: null },
          tMask: { value: this.mask.texture },
          tTiles: { value: this.tiles.texture },
          uWeight: { value: new THREE.Vector2(1, 0.1) },
          uThin: { value: new THREE.Vector3(OBSERVER_OUTLINE.distanceThinStart, OBSERVER_OUTLINE.distanceThinEnd, OBSERVER_OUTLINE.distanceThinEndValue) },
          uFade: { value: new THREE.Vector3(OBSERVER_OUTLINE.distanceFadeStart, OBSERVER_OUTLINE.distanceFadeEnd, OBSERVER_OUTLINE.distanceFadeEndValue) },
          uFillFade: { value: new THREE.Vector3(PLAYER_FILL.distanceFadeStart, PLAYER_FILL.distanceFadeEnd, PLAYER_FILL.distanceFadeEndValue) },
          uBlend: { value: new THREE.Vector2(OBSERVER_OUTLINE.opacity, OBSERVER_OUTLINE.additiveness) },
          uIntensity: { value: new THREE.Vector3(LINE_INTENSITY.ally, LINE_INTENSITY.enemy, PLAYER_FILL.intensity) },
          uAlly: { value: this.ally },
          uEnemy: { value: this.enemy },
        },
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
      }),
    )
    this.maskPass = new OutlinePass((renderer, read) => this.drawMask(renderer, read), false)
    this.linePass = new OutlinePass((renderer, read, write, screen) => this.drawLine(renderer, read, write, screen), true, this.lineQuad.material as THREE.ShaderMaterial, this.tileQuad.material as THREE.ShaderMaterial)
  }

  /** drawn: both passes are in the frame. */
  get drawn(): boolean {
    return this.maskPass.enabled && this.linePass.enabled
  }

  /**
   * setDrawn puts both passes in the frame or takes them out: off, the compositor skips them, so
   * the outline costs nothing (no mask render, no line) and nothing of it shows, X-ray included.
   */
  setDrawn(on: boolean): void {
    this.maskPass.enabled = on
    this.linePass.enabled = on
  }

  /** begin empties the frame's player list and sets the fill patterns' clock to game time `timeSec` (s). */
  begin(timeSec = 0): void {
    this.count = 0
    setPatternTime(timeSec)
  }

  /**
   * setOpacity sets the outline request's opacity, which replaces both the line's and the fill's
   * (exe 0x1404a48c8: request +0x20 into rec 0x14 and rec 0x5c).
   */
  setOpacity(opacity: number): void {
    ;((this.lineQuad.material as THREE.ShaderMaterial).uniforms.uBlend.value as THREE.Vector2).x = opacity
  }

  /**
   * add draws the player with root `root` at state `fx`; with no team, nothing. Under camo the
   * line stays: the game keeps a cloaked player's spectator outline on for the whole camo (Jordan's
   * Theater clip of match b89a996c, 2026-12-16). The player must be visible: a hidden group draws
   * nothing.
   */
  add(root: THREE.Object3D, fx: BodyFxState): void {
    if (fx.ally === null) return
    // The team's color: the chosen disposition entry's outline color, linear.
    ;(fx.ally ? this.ally : this.enemy).copy(fx.outlineColor)
    const s = this.subjects[this.count] ?? (this.subjects[this.count] = { root, skeleton: null, ally: false })
    s.root = root
    s.skeleton = null
    s.ally = fx.ally
    this.count++
  }

  /** subjectsOf: the frame's placed players (tests). */
  subjectsOf(): readonly { root: THREE.Object3D; ally: boolean }[] {
    return this.subjects.slice(0, this.count).map((s) => ({ root: s.root, ally: s.ally }))
  }

  /** Draws the mask's two shapes for the prepared roots, then renders the frame's subjects. */
  withPreparedSubjects(roots: readonly THREE.Object3D[], render: (plan: (mode: 'whole' | 'stand') => void) => void): void {
    const subjects = this.subjects.splice(0)
    const count = this.count
    const enabled = this.maskPass.enabled
    const visibilities = this.stands.children.map((o) => o.visible)
    this.subjects.push(...roots.map((root) => ({ root, skeleton: null, ally: true })))
    this.count = roots.length
    this.maskPass.enabled = true
    try { render((mode) => { this.preparedPlan = mode }) } finally {
      this.subjects.splice(0, this.subjects.length, ...subjects)
      this.count = count
      this.maskPass.enabled = enabled
      this.preparedPlan = null
      this.stands.children.forEach((o, i) => { o.visible = visibilities[i] ?? false })
    }
  }

  /**
   * compileMasks compiles, through `compile` (a parallel compile the caller awaits), the programs
   * the mask draws: `roots` dressed in a mask material as a whole player is (its pieces, the merged
   * shadow mesh: skinned), and the distant players' stick figure (instanced). The mask's draws in
   * the warm-up linked them on the main thread, one of them behind the GPU's whole compile queue
   * (Recharge, 2026-12-02: the stick figure's instanced program, 10.9 s). The roots must be visible.
   *
   * `compile` walks a whole tree. A piece the mask leaves alone (one its merge draws, a hidden one, one
   * without an outline) still wears its own material there, and got another program of it, for a scene
   * without lights, that nothing ever drew (18 of Live Fire's 144 large programs, 2026-12-26). It wears
   * none while the masks compile.
   */
  compileMasks(roots: readonly THREE.Object3D[], compile: (root: THREE.Object3D) => Promise<unknown>): Promise<unknown> {
    const m = this.materials[0] ?? (this.materials[0] = subjectMaterial())
    const all: Promise<unknown>[] = []
    const bare: { mesh: THREE.Mesh; material: THREE.Material | THREE.Material[] }[] = []
    try {
      for (const root of roots) this.wear(root, m)
      if (window.__it3dPerfToggles?.compileDrawnOnly === true) {
        const masks = new Set<unknown>()
        eachVariant(m, (x) => masks.add(x))
        for (const root of roots) root.traverse((o) => {
          const mesh = o as THREE.Mesh
          if (!mesh.material || masks.has(mesh.material)) return
          bare.push({ mesh, material: mesh.material })
          ;(mesh as { material: THREE.Material | null }).material = null
        })
      }
      for (const root of roots) all.push(compile(root))
    } finally {
      for (const b of bare) b.mesh.material = b.material
      this.undress()
    }
    let figure = this.figures[0]
    if (!figure) {
      figure = this.figures[0] = new StandFigure()
      figure.mesh.visible = false
      this.stands.add(figure.mesh)
    }
    const { visible } = figure.mesh
    const material = figure.mesh.material
    figure.mesh.visible = true
    figure.mesh.material = kindVariant(m, figure.mesh)
    try { all.push(compile(this.stands)) } finally {
      figure.mesh.visible = visible
      figure.mesh.material = material
    }
    return Promise.all(all)
  }

  /**
   * plan: how each of the frame's players enters the mask, as seen from the camera (matrices
   * up to date) on a target `viewHeightPx` pixels tall.
   */
  plan(viewHeightPx: number): MaskDraw[] {
    const cam = this.camera
    this.viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.viewProj)
    const out: MaskDraw[] = []
    for (let i = 0; i < this.count; i++) {
      const s = this.subjects[i]
      if (this.preparedPlan) {
        s.skeleton = this.preparedPlan === 'stand' ? skeletonOf(s.root) : null
        out.push(s.skeleton ? 'stand' : 'whole')
        continue
      }
      this.sphere.center.setFromMatrixPosition(s.root.matrixWorld)
      const inView = this.frustum.intersectsSphere(this.sphere)
      const depth = -this.center.copy(this.sphere.center).applyMatrix4(cam.matrixWorldInverse).z
      const heightPx = projectedHeightPx(depth, cam.fov, viewHeightPx)
      s.skeleton = inView && heightPx < STAND_BELOW_PX ? skeletonOf(s.root) : null
      out.push(maskDrawOf(inView, heightPx, s.skeleton !== null))
    }
    return out
  }

  dispose(): void {
    this.mask.dispose()
    this.tiles.dispose()
    for (const quad of [this.tileQuad, this.lineQuad]) {
      ;(quad.material as THREE.ShaderMaterial).dispose()
      quad.dispose()
    }
    for (const m of this.materials) {
      disposeVariants(m)
      m.dispose()
    }
    for (const f of this.figures) f.mesh.dispose()
  }

  private drawMask(renderer: THREE.WebGLRenderer, read: THREE.WebGLRenderTarget): void {
    if (this.mask.width !== read.width || this.mask.height !== read.height) this.mask.setSize(read.width, read.height)
    const before = renderer.getRenderTarget()
    const autoClear = renderer.autoClear
    renderer.getClearColor(this.clear)
    const clearAlpha = renderer.getClearAlpha()
    renderer.setRenderTarget(this.mask)
    renderer.setClearColor(0x000000, 0)
    renderer.clear(true, true, false)
    renderer.autoClear = false
    // A player's see-through pieces and the distant players' stick figures can sit on the
    // after-occlusion layer (`afterAoLayer3d`, which moves transparent no-depth-write objects):
    // the mask must see them all, so the camera sees that layer too while it draws.
    const layers = this.camera.layers.mask
    this.camera.layers.enable(AFTER_AO_LAYER)
    // A player hidden from the main view (`playerHide3d`) keeps its outline, through walls: the
    // mask sees its pieces on their occluded layers too.
    seeOccluded(this.camera.layers)
    try {
      const plan = this.plan(read.height)
      maskHeight.value = read.height
      let stands = 0
      // The whole players are dressed in their mask materials and drawn together, in one render of a
      // holder that lists their roots as its children (`wholes`: it does not adopt them, their
      // parents stay theirs). Each has its own material and the mask writes depth, so the nearer
      // player wins where two overlap, in any order: as one render per player did.
      const wholes = this.wholes.children
      wholes.length = 0
      // Inside a drawn frame (`drawStamp`) the world matrices are current; outside one (the video
      // export, a warmup) each root's subtree is walked as three's render of that root did.
      const current = drawStamp() !== 0
      try {
        for (let i = 0; i < this.count; i++) {
          if (plan[i] === 'skip') continue
          const s = this.subjects[i]
          const m = this.materialOf(i)
          // The player's screenPos (exe 0x14055a1cc): its center through the view-projection, as
          // (-0.5 ndc.x width, 0.5 ndc.y height); the group's origin is the body's center (`AVATAR_RADIUS`).
          this.center.setFromMatrixPosition(s.root.matrixWorld).applyMatrix4(this.viewProj)
          ;(m.uniforms.uScreenPos.value as THREE.Vector2).set(-0.5 * this.center.x * read.width, 0.5 * this.center.y * read.height)
          if (plan[i] === 'stand') {
            this.placeStand(stands++, s.skeleton as THREE.Skeleton, m)
            continue
          }
          if (!current && s.root.matrixWorldAutoUpdate) s.root.updateMatrixWorld()
          this.wear(s.root, m)
          wholes.push(s.root)
        }
        forgetShown(this.wholes)
        if (wholes.length > 0) renderer.render(this.wholes, this.camera)
      } finally {
        this.undress()
        wholes.length = 0
        forgetShown(this.wholes)
      }
      for (let i = 0; i < this.stands.children.length; i++) this.stands.children[i].visible = i < stands
      // Always, even with no stick figure (kept from the multisampled mask, where three copied the
      // samples into the texture only at the end of a render(), never on a bare clear(): Vacancy
      // 0:58, 2026-11-25; one draw of an empty group costs nothing).
      renderer.render(this.stands, this.camera)
    } finally {
      this.camera.layers.mask = layers
      renderer.autoClear = autoClear
      renderer.setClearColor(this.clear, clearAlpha)
      renderer.setRenderTarget(before)
    }
  }

  private drawLine(renderer: THREE.WebGLRenderer, read: THREE.WebGLRenderTarget, write: THREE.WebGLRenderTarget, screen: boolean): void {
    const u = (this.lineQuad.material as THREE.ShaderMaterial).uniforms
    u.tDiffuse.value = read.texture
    // The style's weights in pixels of this target (device pixels: its height / 1080, as the game).
    ;(u.uWeight.value as THREE.Vector2).set(weightPx(OBSERVER_OUTLINE.outlineWeight, read.height), weightPx(OBSERVER_OUTLINE.inlineWeight, read.height))
    const across = Math.ceil(this.mask.width / MASK_TILE), down = Math.ceil(this.mask.height / MASK_TILE)
    if (this.tiles.width !== across || this.tiles.height !== down) this.tiles.setSize(across, down)
    renderer.setRenderTarget(this.tiles)
    this.tileQuad.render(renderer)
    renderer.setRenderTarget(screen ? null : write)
    this.lineQuad.render(renderer)
  }

  /** materialOf: the frame's player `i`'s mask material, at its team. */
  private materialOf(i: number): THREE.ShaderMaterial {
    const m = this.materials[i] ?? (this.materials[i] = subjectMaterial())
    const s = this.subjects[i]
    m.uniforms.uSide.value.set(s.ally ? 1 : 0, s.ally ? 0 : 1, 0)
    return m
  }

  /** placeStand places stick-figure silhouette `k` onto `skeleton`, with material `m`. */
  private placeStand(k: number, skeleton: THREE.Skeleton, m: THREE.Material): void {
    let figure = this.figures[k]
    if (!figure) {
      figure = this.figures[k] = new StandFigure()
      this.stands.add(figure.mesh)
    }
    figure.pose(skeleton)
    figure.mesh.material = kindVariant(m, figure.mesh)
  }

  /**
   * wear dresses `root`'s visible meshes with the mask material; the energy shell
   * (`noOutline`) is left out for the mask's duration, where its own shader would write its
   * color.
   *
   * A merged shadow mesh (`bodyShadow3d`: a Spartan's pieces, a held weapon's parts) draws the
   * pieces it holds in one call (`beginMask`), in the mask material: those pieces are taken off
   * the camera's layers for the mask's duration (`muted`: three still draws their children), the
   * others keep their own draw. The traversal meets the pieces before their merged mesh (the
   * merge is the root's last child): the first of either begins the merged mesh's mask draw.
   *
   * Each mesh wears the mask material's instance for its kind (`kindVariant`: skinned pieces and
   * body merge, plain pieces and weapon merge, the instanced stick figure), sharing its uniforms:
   * one instance drawn on both kinds re-ran three's program choice at every switch.
   */
  private wear(root: THREE.Object3D, m: THREE.Material): void {
    const all = root.visible ? drawsOf(root) : null
    if (all === null) root.traverseVisible((o) => this.dress(o, m))
    else for (let i = 0; i < all.length; i++) this.dress(all[i], m)
  }

  /** dress: `wear` for one object. */
  private dress(o: THREE.Object3D, m: THREE.Material): void {
    if (!(o instanceof THREE.Mesh)) return
    const merge = maskMergeOf(o)
    if (merge) {
      if (merge.beginMask(kindVariant(m, merge.mesh), this.camera)) this.merges.push(merge)
      if (o === merge.mesh) {
        if (merge.maskPieces > 0) return
      } else if (merge.drawsPiece(o)) {
        this.mute(o)
        return
      }
    }
    if (o.userData.noOutline) {
      // Off the layers, not hidden: hiding it would have its parent's list of shown children made again twice a
      // picture (`shownChildren3d`). With children of its own it is hidden, for theirs not to be drawn either.
      if (o.children.length === 0) this.mute(o)
      else {
        o.visible = false
        this.hidden.push(o)
      }
      return
    }
    const mats = Array.isArray(o.material) ? o.material : [o.material]
    if (!mats.some((x: THREE.Material) => x.visible)) return
    this.swapped.push({ mesh: o, material: o.material })
    o.material = kindVariant(m, o)
  }

  /** mute takes `o` off every layer until `undress`: the mask does not draw it, but still walks its children. */
  private mute(o: THREE.Object3D): void {
    this.muted.push(o)
    this.mutedLayers.push(o.layers.mask)
    o.layers.mask = 0
  }

  private undress(): void {
    for (const s of this.swapped) s.mesh.material = s.material
    for (const o of this.hidden) o.visible = true
    for (let i = 0; i < this.muted.length; i++) this.muted[i].layers.mask = this.mutedLayers[i]
    for (const merge of this.merges) merge.endMask()
    this.swapped.length = 0
    this.hidden.length = 0
    this.muted.length = 0
    this.mutedLayers.length = 0
    this.merges.length = 0
  }
}

/** The mask's height in pixels, shared by every mask material (the pattern pixel's y is from the top, as D3D's). */
const maskHeight = { value: 1 }

/** subjectMaterial: a player's mask material (bones and poses of the frame), with the fill's pattern samplers. */
function subjectMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SUBJECT_VERTEX,
    fragmentShader: SUBJECT_FRAGMENT,
    uniforms: {
      uSide: { value: new THREE.Vector3() },
      uScreenPos: { value: new THREE.Vector2() },
      uMaskHeight: maskHeight,
      ...patternUniforms,
    },
    side: THREE.DoubleSide,
    blending: THREE.NoBlending,
  })
}

type PassBody = (renderer: THREE.WebGLRenderer, read: THREE.WebGLRenderTarget, write: THREE.WebGLRenderTarget, screen: boolean) => void

/** OutlinePass: a compositor pass that delegates to the outline. */
class OutlinePass extends Pass {
  private readonly body: PassBody
  /**
   * The full-screen program this pass draws, where the warm-up's pass compile finds it
   * (passMaterials): kept only in the outline's own quad, the line linked inside the load's
   * render (Recharge, nit53 2026-12-02: 5.3 s), and its screen variant when it drew last.
   */
  readonly material: THREE.Material | null
  /** The program it draws before that one, found the same way. */
  readonly before: THREE.Material | null

  constructor(body: PassBody, swap: boolean, material: THREE.Material | null = null, before: THREE.Material | null = null) {
    super()
    this.body = body
    this.material = material
    this.before = before
    this.needsSwap = swap
  }

  render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void {
    this.body(renderer, read, write, this.renderToScreen)
  }
}
