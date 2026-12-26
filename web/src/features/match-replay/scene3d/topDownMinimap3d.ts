// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * topDownMinimap3d.ts — the corner minimap over the 3D view: the painted top-down map around the
 * followed player, north-up like the 2D top-down view (`SCREEN_UP_HEADING_DEG`), with a dot per
 * living player, in a square at the top right, under the top strip's place (`minimapRect`). The
 * math is `minimapLogic`.
 *
 * It never renders the map while the replay plays: the whole walked area is rendered once into a
 * cached image (`minimapImageOf`), staged like the 2D view's picture (the same fixed cut over the
 * highest walked floor, the same flat light and height shading by world height), and again only
 * when the scene graph changes (`invalidate`: a layer posed or removed). The map it shows is the
 * same picture wherever he goes; only the window moves. Each frame draws one textured square that reads its
 * turned window out of that image, and the dots, in the corner of the screen after the 3D frame.
 */
import * as THREE from 'three'

import { compileReady } from './compileReady3d'
import { cssColor } from './cssColor'
import { minimapDots } from './minimapDots3d'
import { SCREEN_UP_HEADING_DEG, minimapAngle, minimapHit, minimapImageOf, minimapPoint, minimapRect, minimapUvRows, type MinimapBounds, type MinimapImage, type MinimapPose, type MinimapRect } from './minimapLogic'
import type { MarkerPose } from './playerMarkers3d'
import { DIMMED_MARKER_OPACITY, MARKER_RADIUS_PX, floorOf } from './playerMarkers3d_logic'
import { renderTopImage, topTarget } from './topDownImage3d'
import { CutFollower } from './topDownLogic'
import type { Insets, Viewport } from './topDownNavLogic'
import type { TopDownStage } from './topDownStage3d'

/** A dot's radius on the minimap, as a share of the top-down view's marker (CSS px). */
const DOT_SHARE = 0.6
/** The dark halo under a dot, in dot radii. */
const DOT_HALO = 1.4
/** The frame around the minimap (CSS px). */
const FRAME_PX = 1.5
/** Dot layers: halo under the disc, the disc and its wedge over it. */
const ORDER_HALO = 1
const ORDER_DOT = 2

/** What the minimap draws at a frame. */
export interface MinimapDraw {
  /** One pose per living player. */
  players: readonly MarkerPose[]
  /** The player it centers on; null hides it (no player, free camera). */
  followed: string | null
}

/** What it is built on: shared with the top-down view. */
export interface MinimapSetup {
  renderer: THREE.WebGLRenderer
  stage: TopDownStage
  /** The picture's fixed cut and bottom (scene Y), the 2D view's. */
  topY: number
  lowestY: number
  /** The walked area (scene X/Z) the cached image covers. */
  bounds: MinimapBounds
}

interface Dot {
  halo: THREE.Mesh
  disc: THREE.Mesh
  wedge: THREE.Mesh
  material: THREE.MeshBasicMaterial
}

const VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }'
const FRAGMENT = `
uniform sampler2D map; uniform vec3 rowU; uniform vec3 rowV; uniform vec3 studio; uniform vec3 frameColor; uniform float frame;
varying vec2 vUv;
void main() {
  vec2 st = vec2(dot(rowU, vec3(vUv, 1.0)), dot(rowV, vec3(vUv, 1.0)));
  bool inside = st.x >= 0.0 && st.x <= 1.0 && st.y >= 0.0 && st.y <= 1.0;
  gl_FragColor = inside ? vec4(texture2D(map, st).rgb, 1.0) : vec4(studio, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  if (min(min(vUv.x, vUv.y), min(1.0 - vUv.x, 1.0 - vUv.y)) < frame) gl_FragColor = vec4(frameColor, 1.0);
}`

/** The map image for the broadcast control window's overview (`overviewImage`). */
export interface OverviewImage {
  /** px * px RGBA, 8-bit sRGB, top row at scene -Z. */
  pixels: Uint8ClampedArray<ArrayBuffer>
  px: number
  /** The square it covers: center (scene X/Z) and side (u). */
  center: [number, number]
  side: number
  version: number
}

/** The three tone mapping function the renderer's setting names (none: no curve). */
const TONE_FUNCTION: Partial<Record<THREE.ToneMapping, string>> = {
  [THREE.LinearToneMapping]: 'LinearToneMapping',
  [THREE.ReinhardToneMapping]: 'ReinhardToneMapping',
  [THREE.CineonToneMapping]: 'CineonToneMapping',
  [THREE.ACESFilmicToneMapping]: 'ACESFilmicToneMapping',
  [THREE.AgXToneMapping]: 'AgXToneMapping',
  [THREE.NeutralToneMapping]: 'NeutralToneMapping',
  [THREE.CustomToneMapping]: 'CustomToneMapping',
}

/**
 * overviewMaterial — the whole cached image through the minimap's color treatment. Three applies
 * no tone mapping into a render target, so the curve is called here by name (its chunk included
 * by hand, `toneMapped` off so the program is the same wherever it is compiled).
 */
function overviewMaterial(map: THREE.Texture | null, tone: THREE.ToneMapping): THREE.ShaderMaterial {
  const fn = TONE_FUNCTION[tone]
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: map } },
    vertexShader: VERTEX,
    fragmentShader: `
#include <tonemapping_pars_fragment>
uniform sampler2D map;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0);
  ${fn ? `gl_FragColor.rgb = ${fn}(gl_FragColor.rgb);` : ''}
  #include <colorspace_fragment>
}`,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
}

export class TopDownMinimap {
  /** Shown over the 3D view (the viewer's setting). */
  enabled = false
  private readonly s: MinimapSetup
  /** The cached image's target, made at its size on the first render. */
  private target: THREE.WebGLRenderTarget | null = null
  private readonly imageCamera = new THREE.OrthographicCamera()
  private image: MinimapImage | null = null
  private readonly cut: CutFollower
  /** Where the minimap looks: the followed player, or where he was last seen alive. */
  private pose: { xuid: string; pose: MinimapPose } | null = null
  private readonly overlay = new THREE.Scene()
  /** The minimap's square on the canvas (CSS px), set while it draws; null while it is not. */
  private rect: MinimapRect | null = null
  private readonly camera = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, -1, 1)
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private readonly dots = new Map<string, Dot>()
  private readonly geo = { disc: new THREE.CircleGeometry(1, 20), wedge: wedgeGeometry() }
  private readonly joined = minimapDots(this.geo.disc, this.geo.wedge)
  private readonly haloMaterial = new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false })
  /** The frame color, the page's `--air` token, set once. */
  private frameRead = false
  /** Bumped by `invalidate`: the overview's image is stale when it differs. */
  private version = 0
  /**
   * The broadcast overview's draw (`overviewImage`), kept and compiled in `prepare`: made and
   * disposed per read, its program linked inside the read's draw at ready (Live Fire deb8c6b1,
   * 2026-12-02: `(map,gain)` into rt 1260x1260, 1.1 s).
   */
  private overview: { scene: THREE.Scene; material: THREE.ShaderMaterial; tone: THREE.ToneMapping } | null = null

  constructor(s: MinimapSetup) {
    this.s = s
    this.cut = new CutFollower(s.lowestY)
    const material = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: null },
        rowU: { value: new THREE.Vector3() },
        rowV: { value: new THREE.Vector3() },
        studio: { value: new THREE.Color() },
        frameColor: { value: new THREE.Color() },
        frame: { value: 0 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      depthTest: false,
      depthWrite: false,
    })
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material)
    this.overlay.add(this.quad)
    // A dot's material has the halo's program (its color is a uniform): a hidden halo lets
    // `prepare` compile it before any dot exists (a compile walks hidden objects too).
    const template = new THREE.Mesh(this.geo.disc, this.haloMaterial)
    template.visible = false
    this.overlay.add(template, this.joined.mesh)
  }

  /**
   * prepare renders the cached image and compiles the overlay's programs off the main thread, for
   * the screen they are drawn to, so the first minimap frame links nothing (Empyrean, 2026-11-30:
   * the square and the dots linked 3.3 s inside the countdown's frames). Nothing while it is off.
   */
  prepare(): Promise<void> {
    // The programs whether or not it is on now: it is switched on at the countdown (its square and
    // first dot linked 5 s and 3.3 s inside the countdown's frames, Breaker 2026-11-30). The image
    // only when it is on.
    if (this.enabled && !this.image) this.renderImage()
    const r = this.s.renderer
    const saved = r.getRenderTarget()
    const probe = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType, colorSpace: THREE.SRGBColorSpace })
    // `compileReady` compiles synchronously before it returns its wait: each target is set for it.
    try {
      r.setRenderTarget(null)
      const overlay = compileReady(r, this.overlay, this.camera)
      // The overview's program, for a render target as `overviewImage` draws it.
      r.setRenderTarget(probe)
      const overview = compileReady(r, this.overviewFor(r.toneMapping).scene, this.camera)
      return Promise.all([overlay, overview]).then(() => undefined)
    } finally {
      r.setRenderTarget(saved)
      probe.dispose()
    }
  }

  /** overviewFor: the overview's scene and material for the renderer's tone mapping `tone`, made once per tone. */
  private overviewFor(tone: THREE.ToneMapping): { scene: THREE.Scene; material: THREE.ShaderMaterial } {
    if (this.overview?.tone === tone) return this.overview
    this.overview?.material.dispose()
    const material = overviewMaterial(this.target?.texture ?? null, tone)
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(this.quad.geometry, material))
    this.overview = { scene, material, tone }
    return this.overview
  }

  /** The scene graph changed: the cached image is redone at the next draw. */
  invalidate(): void {
    this.image = null
    this.version++
  }

  /** Draw the minimap in its corner of the screen, over the frame already there. */
  draw(d: MinimapDraw, view: Viewport, insets: Insets): void {
    const pose = this.enabled ? this.poseOf(d) : null
    if (!pose || !d.followed) {
      this.rect = null
      return
    }
    const now = performance.now()
    const me = d.players.find((p) => p.xuid === d.followed)
    // His floor only dims the dots of players on another one; the picture keeps its fixed cut.
    const cutY = this.cut.step(now, d.followed, me ? me.feet.y : null, d.players.map((p) => p.feet.y))
    const image = this.image ?? this.renderImage()
    const rect = minimapRect(view, insets)
    this.rect = rect
    this.paint(pose, image, rect.side)
    this.placeDots(d, pose, cutY, rect.side)
    this.joined.update(this.dots, typeof window !== 'undefined' && window.__it3dPerfToggles?.joinDots === true)
    this.renderOverlay(view, rect)
  }

  /**
   * overviewImage — the whole cached map image as display pixels (8-bit sRGB RGBA, top row at
   * scene -Z: north up as the minimap), for the broadcast control window's overview. Drawn with
   * the minimap's own color treatment (the renderer's tone mapping and exposure, the output color
   * space) into an 8-bit target and read back once; the caller keeps it until the
   * image changes (`imageVersion`).
   */
  overviewImage(): OverviewImage {
    const image = this.image ?? this.renderImage()
    const r = this.s.renderer
    const px = image.px
    const out = new THREE.WebGLRenderTarget(px, px, { type: THREE.UnsignedByteType, colorSpace: THREE.SRGBColorSpace })
    const { scene, material } = this.overviewFor(r.toneMapping)
    material.uniforms.map.value = this.target!.texture
    const saved = r.getRenderTarget()
    const raw = new Uint8Array(px * px * 4)
    try {
      r.setRenderTarget(out)
      r.render(scene, this.camera)
      r.readRenderTargetPixels(out, 0, 0, px, px, raw)
    } finally {
      r.setRenderTarget(saved)
      out.dispose()
    }
    // GL rows run bottom up (row 0 at the image's v = 0, its +Z edge): flip to north up.
    const pixels = new Uint8ClampedArray(px * px * 4)
    const row = px * 4
    for (let y = 0; y < px; y++) pixels.set(raw.subarray((px - 1 - y) * row, (px - y) * row), y * row)
    return { pixels, px, center: image.center, side: image.side, version: this.version }
  }

  /** imageVersion — changes whenever the cached image is redone (the scene graph changed). */
  get imageVersion(): number {
    return this.version
  }

  /** minimapHit — a canvas point (x, y in CSS px from the canvas's top left) on the drawn minimap. */
  hit(x: number, y: number): boolean {
    return this.rect !== null && minimapHit(this.rect, x, y)
  }

  /** The square as last drawn (CSS px from the canvas's top left), null while it is not. */
  get drawnRect(): MinimapRect | null { return this.rect }

  dispose(): void {
    this.rect = null
    this.target?.dispose()
    this.quad.geometry.dispose()
    this.quad.material.dispose()
    this.overview?.material.dispose()
    this.overview = null
    for (const dot of this.dots.values()) dot.material.dispose()
    this.joined.dispose()
    this.haloMaterial.dispose()
    this.geo.disc.dispose()
    this.geo.wedge.dispose()
  }

  /** The followed player's pose, his last one while he is out of life; null before he is ever seen. */
  private poseOf(d: MinimapDraw): MinimapPose | null {
    if (!d.followed) return null
    const me = d.players.find((p) => p.xuid === d.followed)
    // North-up, like the 2D top-down view: the map does not turn with him; his own wedge does.
    if (me) this.pose = { xuid: me.xuid, pose: { center: [me.feet.x, me.feet.z], heading: SCREEN_UP_HEADING_DEG } }
    return this.pose?.xuid === d.followed ? this.pose.pose : null
  }

  /** Render the walked area into the cached image (map only, at the picture's fixed cut). */
  private renderImage(): MinimapImage {
    const { renderer, stage, lowestY, topY } = this.s
    const image = minimapImageOf(this.s.bounds)
    if (!this.target || this.target.width !== image.px) {
      this.target?.dispose()
      this.target = topTarget(image.px)
      this.quad.material.uniforms.map.value = this.target.texture
    }
    renderTopImage({ renderer, stage, camera: this.imageCamera, target: this.target, square: { center: image.center, side: image.side }, cutY: topY, lowestY, clear: true })
    this.image = image
    return image
  }

  /** Set the square's uniforms: the turned window of the image, the colors, the frame width. */
  private paint(pose: MinimapPose, image: MinimapImage, side: number): void {
    const u = this.quad.material.uniforms
    const [rowU, rowV] = minimapUvRows(pose, image)
    ;(u.rowU.value as THREE.Vector3).set(...rowU)
    ;(u.rowV.value as THREE.Vector3).set(...rowV)
    const studio = this.s.stage.studioColor()
    if (studio) (u.studio.value as THREE.Color).copy(studio)
    if (!this.frameRead) {
      this.frameRead = true
      // Written after the color space conversion: the frame takes the token's sRGB values as they are.
      const air = getComputedStyle(document.documentElement).getPropertyValue('--air').trim()
      if (air) (u.frameColor.value as THREE.Color).setRGB(...rgbOf(cssColor(air, new THREE.Color())))
    }
    u.frame.value = FRAME_PX / Math.max(side, 1)
  }

  /** Pose a dot per living player inside the square: north-up, each wedge on its own heading, dimmed off the drawn floor. */
  private placeDots(d: MinimapDraw, pose: MinimapPose, cutY: number, side: number): void {
    const radius = (MARKER_RADIUS_PX * DOT_SHARE) / Math.max(side, 1)
    for (const dot of this.dots.values()) dot.halo.visible = dot.disc.visible = dot.wedge.visible = false
    const studio = this.s.stage.studioColor()
    if (studio) this.haloMaterial.color.copy(studio)
    for (const p of d.players) {
      const [x, y] = minimapPoint(pose, p.feet.x, p.feet.z)
      if (Math.abs(x) > 0.5 - radius || Math.abs(y) > 0.5 - radius) continue
      const dot = this.dotFor(p)
      dot.material.opacity = floorOf(p.feet.y, cutY) ? DIMMED_MARKER_OPACITY : 1
      dot.halo.visible = studio !== null
      dot.disc.visible = dot.wedge.visible = true
      for (const m of [dot.halo, dot.disc, dot.wedge]) m.position.set(x, y, 0)
      dot.halo.scale.setScalar(radius * DOT_HALO)
      dot.disc.scale.setScalar(radius)
      dot.wedge.scale.setScalar(radius)
      dot.wedge.rotation.z = minimapAngle(pose, p.heading)
    }
  }

  private dotFor(p: MarkerPose): Dot {
    let dot = this.dots.get(p.xuid)
    if (!dot) {
      const material = new THREE.MeshBasicMaterial({ color: p.avatar.tint, transparent: true, depthTest: false, depthWrite: false })
      const halo = new THREE.Mesh(this.geo.disc, this.haloMaterial)
      const disc = new THREE.Mesh(this.geo.disc, material)
      const wedge = new THREE.Mesh(this.geo.wedge, material)
      halo.renderOrder = ORDER_HALO
      disc.renderOrder = wedge.renderOrder = ORDER_DOT
      this.overlay.add(halo, disc, wedge)
      dot = { halo, disc, wedge, material }
      this.dots.set(p.xuid, dot)
    }
    return dot
  }

  /** Draw the overlay scene in the minimap's square of the screen; the renderer's state is given back. */
  private renderOverlay(view: Viewport, rect: { left: number; top: number; side: number }): void {
    const r = this.s.renderer
    const saved = { autoClear: r.autoClear, viewport: r.getViewport(new THREE.Vector4()), target: r.getRenderTarget() }
    r.setRenderTarget(null)
    r.autoClear = false
    const y = view.height - rect.top - rect.side
    r.setViewport(rect.left, y, rect.side, rect.side)
    r.setScissor(rect.left, y, rect.side, rect.side)
    r.setScissorTest(true)
    try {
      r.render(this.overlay, this.camera)
    } finally {
      r.setScissorTest(false)
      r.setViewport(saved.viewport)
      r.setRenderTarget(saved.target)
      r.autoClear = saved.autoClear
    }
  }
}

/** The facing wedge on the minimap, out of a unit disc toward +Y (the minimap's up). */
function wedgeGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  // The top-down marker's wedge (playerMarkers3d), in the minimap's plane.
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.6, 0.5, 0, 0.6, 0.5, 0, 0, 1.9, 0], 3))
  return g
}

function rgbOf(c: THREE.Color): [number, number, number] {
  const out = { r: 0, g: 0, b: 0 }
  c.getRGB(out, THREE.SRGBColorSpace)
  return [out.r, out.g, out.b]
}
