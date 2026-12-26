// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shadowSplit3d.ts — THE SUN'S SHADOW MAP IN TWO PARTS: the static map, drawn once, and what moves,
 * drawn at each replay frame on top of it.
 *
 * The shadow map follows the players and vehicles, so it is redone at each new replay frame; three
 * redraws every shadow caster for it, the whole map and its variant layer included (Recharge: 5.9M
 * triangles into the 4096 map per frame, as many as the view itself). The map does not move: its
 * casters (`setStatic`, the map and layer roots) are drawn once into a kept target, and each frame
 * the stock pass draws only the rest of the scene (players, weapons, vehicles, effects), then a
 * full-screen triangle merges the kept map in: it writes the kept texel and its depth (unpacked
 * from the RGBA packing three's PCF shadow maps use) under a depth test, so each texel keeps the
 * nearer of the two casters. The result is the map three would have drawn with every caster.
 *
 * A second kept tier holds what moves only now and then (`setResting`: the Forge racks and
 * dispensers, `forgeProps3d`, posed by clips that play only around a pickup): the children of one
 * scene child that are at rest now. They are drawn into a kept target of their own, with the static
 * map merged under them, and that combined map is what each frame merges in. When the resting set
 * changes, only the resting casters are drawn again (a few dozen draws, about one frame's worth of
 * them) and the static map is merged in again: the static map itself (millions of triangles) is
 * not redrawn. A resting child is out of the per-frame pass; the others of its parent stay in it.
 *
 * It replaces `renderer.shadowMap.render` on the renderer (the stock pass still runs inside it):
 * the work stays inside `renderer.render`, where three's render state, matrices and skeletons are
 * ready. Any other call (another scene, other shadow lights, nothing static yet, `split` off) goes
 * to the stock pass unchanged.
 */
import * as THREE from 'three'

import { compileReady } from './compileReady3d'
import { showHidden } from './mapPieces3d'
import type { PassGpuTimer } from './passGpuTimer3d'
import { seeOccluded } from './playerHide3d'
import { SHADOW_PROXY_LAYER } from './shadowProxy3d'
import { forgetShown } from './shownChildren3d'

type ShadowRender = (lights: THREE.Light[], scene: THREE.Object3D, camera: THREE.Camera) => void

/**
 * three's own shadow pass, per shadow map, before any split replaced it. The renderer is shared
 * for the session (`sessionRenderer3d`): a split that took the CURRENT `render` as its stock took
 * the previous match's split (its closure), and so every earlier split, with its static roots
 * (whole maps) and scene, stayed reachable from the renderer (`theater.mjs heap who`, 2026-12-02:
 * 3 old splits after 4 opens, each holding its match's map). Each split takes the original.
 */
const originalRender = new WeakMap<object, ShadowRender>()

const MERGE_VERTEX = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }'
const MERGE_FRAGMENT = `#include <packing>
uniform sampler2D tStatic;
varying vec2 vUv;
void main() {
  vec4 packed = texture2D(tStatic, vUv);
  gl_FragDepth = unpackRGBAToDepth(packed);
  gl_FragColor = packed;
}`

/**
 * stockShadowRender: three's own shadow pass for `renderer` (the one every split keeps aside), for
 * a pass of its own outside the sun's (the Forge lamps' static shadows, lampShadows3d).
 */
export function stockShadowRender(renderer: THREE.WebGLRenderer): ShadowRender {
  const shadowMap = renderer.shadowMap as THREE.WebGLShadowMap & { render?: ShadowRender }
  const stock = originalRender.get(shadowMap) ?? shadowMap.render
  return stock ? stock.bind(shadowMap) : () => {}
}

/**
 * freeDepth frees `target`'s depth buffer (64 MB at 4096) once its last caster is drawn: the static
 * map is only sampled after that (its color holds the depth, packed), and a redone one is a new
 * target. Detached first: an attached buffer outlives its delete. The render target is given back.
 */
export function freeDepth(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget): void {
  const own = renderer.properties?.get(target) as { __webglDepthbuffer?: WebGLRenderbuffer } | undefined
  if (!own?.__webglDepthbuffer || target.stencilBuffer || target.depthTexture) return
  const gl = renderer.getContext()
  const [bound, face, mip] = [renderer.getRenderTarget(), renderer.getActiveCubeFace(), renderer.getActiveMipmapLevel()]
  renderer.setRenderTarget(target)
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, null)
  gl.deleteRenderbuffer(own.__webglDepthbuffer)
  own.__webglDepthbuffer = undefined
  target.depthBuffer = false
  renderer.setRenderTarget(bound, face, mip)
}

export class ShadowSplit {
  /** Off: every shadow update draws every caster (the stock pass), for A/B measurements. */
  split = true
  /** What the shadow updates drew since the scene last reset it (`renderer.info`), for the playback meter. */
  readonly cost = { calls: 0, triangles: 0 }
  /** The pass timer the shadow updates are timed by, as 'shadow' (set by the scene); their time is out of the enclosing render's. */
  gpu: PassGpuTimer | null = null
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  private readonly sun: THREE.DirectionalLight
  private readonly stock: ShadowRender
  private statics: THREE.Object3D[] = []
  private readonly staticSet = new Set<THREE.Object3D>()
  private kept: THREE.WebGLRenderTarget | null = null
  private dirty = true
  /** The scene child whose children may rest (`setResting`), null: none. */
  private restRoot: THREE.Object3D | null = null
  private resting: THREE.Object3D[] = []
  private readonly restingSet = new Set<THREE.Object3D>()
  /** The resting casters drawn over the static map (`kept` merged in), null while none rest. */
  private combined: THREE.WebGLRenderTarget | null = null
  private restDirty = false
  /** The resting tier was redrawn this pass: its merge with the static map runs after the moving casters. */
  private restMergePending = false
  /** The root the resting tier was last drawn for (null: hidden, detached or none), so a change redraws it. */
  private restDrawnRoot: THREE.Object3D | null = null
  /** The resting tier: how many casters rest, and how many times it was redrawn (console reads). */
  readonly restStats = { resting: 0, redraws: 0 }
  /** Stand-in parents the stock pass walks: their `children` point at scene objects without adopting them. */
  private readonly staticPart = new THREE.Group()
  private readonly restingPart = new THREE.Group()
  private readonly movingPart = new THREE.Group()
  private readonly quadCamera = new THREE.OrthographicCamera()
  private readonly quadScene = new THREE.Scene()
  private readonly quad: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, sun: THREE.DirectionalLight) {
    this.renderer = renderer
    this.scene = scene
    this.sun = sun
    const shadowMap = renderer.shadowMap as THREE.WebGLShadowMap & { render?: ShadowRender }
    this.shadowMap = shadowMap
    let stock = originalRender.get(shadowMap)
    if (!stock && typeof shadowMap.render === 'function') {
      stock = shadowMap.render
      originalRender.set(shadowMap, stock)
    }
    // A stand-in renderer (tests) without a shadow pass: nothing to split.
    this.stock = stock ? stock.bind(shadowMap) : () => {}
    if (stock) shadowMap.render = this.patched
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    const material = new THREE.ShaderMaterial({
      vertexShader: MERGE_VERTEX,
      fragmentShader: MERGE_FRAGMENT,
      uniforms: { tStatic: { value: null } },
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.LessDepth,
      blending: THREE.NoBlending,
      side: THREE.DoubleSide,
    })
    this.quad = new THREE.Mesh(geometry, material)
    this.quad.frustumCulled = false
    this.quadScene.add(this.quad)
    if (typeof window !== 'undefined') Object.defineProperty(window, '__it3dShadowRest', { configurable: true, get: this.restSnapshot })
  }

  /** The resting tier as `window.__it3dShadowRest` reads it: casters at rest, redraws so far, and the candidates. */
  private readonly shadowMap: THREE.WebGLShadowMap & { render?: ShadowRender }
  /** The pass this split puts on the shared shadow map; `dispose` puts three's own back if it is still this one. */
  private readonly patched: ShadowRender = (lights, s, camera) => this.render(lights, s, camera)

  private readonly restSnapshot = () => ({ ...this.restStats, candidates: this.liveRestRoot()?.children.length ?? 0 })

  /** setStatic: the roots whose casters never move (map, variant layer); the kept map is redone. */
  setStatic(roots: readonly THREE.Object3D[]): void {
    this.statics = [...roots]
    this.staticSet.clear()
    for (const r of roots) this.staticSet.add(r)
    this.invalidate()
  }

  /**
   * setResting: of scene child `root`'s children, `objects` are at rest (null root: none). They are
   * drawn into the kept map's resting tier at the next shadow update and left out of the per-frame
   * pass; `root`'s other children are drawn each update. The caller calls it again whenever the set
   * changes; a resting object must not move or change while it is in the set.
   */
  setResting(root: THREE.Object3D | null, objects: readonly THREE.Object3D[]): void {
    this.restRoot = root
    this.resting = root ? [...objects] : []
    this.restingSet.clear()
    for (const o of this.resting) this.restingSet.add(o)
    this.restDirty = true
  }

  /**
   * compileMerge links the merge quad's program off the main thread (the load's warm-up awaits
   * it): its first merge, inside the load's first shadow pass, linked it there (Recharge,
   * 2026-12-02: 0.9 s, behind the GPU's compile queue).
   */
  compileMerge(): Promise<unknown> {
    return compileReady(this.renderer, this.quadScene, this.quadCamera)
  }

  /** invalidate: the static casters or the sun changed, the kept map is redone at the next shadow update. */
  invalidate(): void {
    this.dirty = true
  }

  dispose(): void {
    if (typeof window !== 'undefined' && Object.getOwnPropertyDescriptor(window, '__it3dShadowRest')?.get === this.restSnapshot) delete (window as { __it3dShadowRest?: unknown }).__it3dShadowRest
    this.kept?.dispose()
    this.kept = null
    this.combined?.dispose()
    this.combined = null
    this.quad.geometry.dispose()
    this.quad.material.dispose()
    const stock = originalRender.get(this.shadowMap)
    if (stock && this.shadowMap.render === this.patched) this.shadowMap.render = stock
    // Nothing of the match stays reachable through a split someone still holds.
    this.statics = []
    this.staticSet.clear()
    this.resting = []
    this.restingSet.clear()
    this.restRoot = null
    this.restDrawnRoot = null
    this.staticPart.children = []
    this.restingPart.children = []
    this.movingPart.children = []
  }

  private render(lights: THREE.Light[], scene: THREE.Object3D, camera: THREE.Camera): void {
    const shadowMap = this.renderer.shadowMap
    if (!shadowMap.enabled || (!shadowMap.autoUpdate && !shadowMap.needsUpdate)) return
    // The scene is projected: the casters the scene pass left out as hidden still cast (`mapPieces3d`).
    showHidden()
    const info = this.renderer.info?.render
    const calls = info?.calls ?? 0
    const triangles = info?.triangles ?? 0
    // three's shadow pass tests each caster's layers against the VIEW camera it was handed, not the
    // light's shadow camera (r170 WebGLShadowMap renderObject): the map's shadow meshes, on their
    // own layer so the scene's passes skip them (shadowProxy3d), are seen by the shadow pass only
    // while the view camera enables that layer. Without this the map cast no shadow at all
    // (9b85aada; Recharge's shadow map held 19 of 2304 sampled texels).
    const mask = camera.layers.mask
    camera.layers.enable(SHADOW_PROXY_LAYER)
    // A player hidden from the main view (`playerHide3d`) still casts: its pieces' occluded layers
    // count as the layers they stand for.
    seeOccluded(camera.layers)
    this.gpu?.enter('shadow')
    try { this.update(lights, scene, camera) } finally {
      this.gpu?.leave('shadow')
      camera.layers.mask = mask
      this.cost.calls += (info?.calls ?? 0) - calls
      this.cost.triangles += (info?.triangles ?? 0) - triangles
    }
  }

  private update(lights: THREE.Light[], scene: THREE.Object3D, camera: THREE.Camera): void {
    const shadowMap = this.renderer.shadowMap
    if (!this.split || scene !== this.scene || this.statics.length === 0 || lights.length !== 1 || lights[0] !== this.sun) {
      this.stock(lights, scene, camera)
      return
    }
    const shadow = this.sun.shadow
    if (this.dirty || !this.kept) {
      this.staticPart.children = this.statics
      forgetShown(this.staticPart)
      this.stock(lights, this.staticPart, camera)
      this.kept?.dispose()
      this.kept = shadow.map
      if (this.kept) freeDepth(this.renderer, this.kept)
      // A fresh target for the moving part: three makes it at the next pass, at the same size.
      shadow.map = null
      this.dirty = false
      shadowMap.needsUpdate = true
      // The resting tier holds the static map under its casters: it is merged again.
      this.restDirty = true
    }
    const root = this.liveRestRoot()
    if (root !== this.restDrawnRoot) this.restDirty = true
    if (this.restDirty) this.drawResting(lights, camera)
    const moving = this.movingPart.children
    moving.length = 0
    for (const c of this.scene.children) if (!this.staticSet.has(c) && c !== this.restRoot) moving.push(c)
    if (root) {
      if (this.restingSet.size === 0) moving.push(root)
      else for (const c of root.children) if (!this.restingSet.has(c)) moving.push(c)
    }
    forgetShown(this.movingPart)
    this.stock(lights, this.movingPart, camera)
    // The resting tier's merge waits until every caster is drawn: a merge is a nested
    // `renderer.render`, whose end tells three's clipping the shadow pass is over, and the moving
    // casters drawn after it took their materials' clip planes into their depth programs (a
    // map-cut prop's 1-plane depth variant linked after ready, 535 ms on Breaker 2026-11-30, and
    // its shadow followed a cutaway's plane).
    if (this.restMergePending) {
      this.restMergePending = false
      if (this.combined && this.kept) this.merge(this.combined, this.kept)
    }
    const map = shadow.map
    const kept = this.combined ?? this.kept
    if (!map || !kept) return
    this.merge(map, kept)
  }

  /** liveRestRoot: the resting root while it is a visible child of the scene, else null (nothing under it casts). */
  private liveRestRoot(): THREE.Object3D | null {
    const root = this.restRoot
    return root && root.parent === this.scene && root.visible ? root : null
  }

  /**
   * drawResting draws the resting casters into the resting tier's target (the previous one reused,
   * else a fresh one three makes) and merges the static map under them, the per-frame target set
   * aside meanwhile. Nothing resting: the tier is released and each frame merges the static map alone.
   */
  private drawResting(lights: THREE.Light[], camera: THREE.Camera): void {
    this.restDirty = false
    const root = this.liveRestRoot()
    this.restDrawnRoot = root
    const draw = root ? this.resting.filter((o) => o.parent === root) : []
    this.restStats.resting = draw.length
    if (draw.length === 0 || !this.kept) {
      this.combined?.dispose()
      this.combined = null
      return
    }
    const shadowMap = this.renderer.shadowMap
    const shadow = this.sun.shadow
    const frame = shadow.map
    shadow.map = this.combined
    this.restingPart.children = draw
    shadowMap.needsUpdate = true
    this.stock(lights, this.restingPart, camera)
    this.combined = shadow.map
    shadow.map = frame
    shadowMap.needsUpdate = true
    this.restStats.redraws++
    // Merged once the moving casters are drawn (`update`).
    this.restMergePending = this.combined !== null
  }

  /**
   * merge draws the kept static map into `map` (the moving casters just drawn) through a nested
   * `renderer.render` of the quad's own scene: three uploads a geometry's buffers only while it
   * walks a scene (`renderBufferDirect` alone drew the quad with no vertex buffer, so nothing, and
   * every static shadow was lost). No clear: `map` keeps the moving casters. The render target and
   * `autoClear` are given back after it.
   */
  private merge(map: THREE.WebGLRenderTarget, kept: THREE.WebGLRenderTarget): void {
    const r = this.renderer
    const target = r.getRenderTarget()
    const face = r.getActiveCubeFace()
    const mip = r.getActiveMipmapLevel()
    const autoClear = r.autoClear
    this.quad.material.uniforms.tStatic.value = kept.texture
    r.setRenderTarget(map)
    r.autoClear = false
    try {
      r.render(this.quadScene, this.quadCamera)
    } finally {
      r.autoClear = autoClear
      r.setRenderTarget(target, face, mip)
    }
  }
}
