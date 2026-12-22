// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * itemOutline3d.ts — THE PICKUP OUTLINE ON A PAD ITEM, in two looks. An object's outline comes
 * from its `Tracking Info` entry of ping type 1 (flags 0xf, "immediate response"): the passive
 * ping. Its `outline override` (+0x50) names an `ostd`; an entry with none takes the ping
 * definition's own outline type (`sptp` +0x60), the ping handler `0x1408ebddc` (infinite-library
 * `oddball-passes.md` Round 4). Ping type 1 is the passive ping: `0x140a217a8` returns `sptg` +0x1c
 * (active) for type 0 and `sptg` +0x38 (passive) for type 1, and `sptg 004252f0` +0x38 is
 * `sptp 4dd3ada2`, whose outline type is `ostd 35126fa3` (libtool `exe func`, `tag`, 2026-12-09).
 * - Blue (`standard`): `ostd 35126fa3`, the passive ping's default. Every grenade (Frag 0000ae3e,
 *   Plasma, Spike, Dynamo), the BR75 2b1824d5 and the other items whose type 1 entry names no
 *   override. (`ostd 229d13f3`, the 3 to 4 u fade this look once took, is only an override six
 *   unnamed `weap` tags name, `libtool where 229d13f3 -holders`; never a default.)
 * - Gold (`power`): `ostd` c778df48. A raw sweep of every `weap` and `eqip` (libtool `tag <id>
 *   -grep "outline override"`, 2026-12-02) finds it named by exactly the power pad items: S7
 *   Sniper (00008594, 0a1992bc), Energy Sword, Gravity Hammer, Skewer, Cindershot, M41 SPNKr, Fuel
 *   Rod SPNKr (and the Mutilator), plus the Overshield (b781197a) and Active Camo (e7be9f5c)
 *   power-ups. That set is `POWER_PAD_KEYS` (`weaponPadFamilies`), so the pad's scale decides the look.
 *
 * THE GAME'S RESOLVE (`shbc b928f0b9`, infinite-library SOLVED.md "Player outlines: the `ostd`
 * style tag and the resolve math"; the listing's lines 730-1094 read again 2026-12-06). Per pixel
 * `s` px past the silhouette (outside: its distance to the nearest covered pixel, less one):
 *  - width `w = min(weight x height / 1080, 6)`; drawn where `s <= w`;
 *  - alpha `a = opacity x (1 - s / w)` (x `w` when `w < 1`) x the occlusion factor x the distance
 *    fade `lerp(fadeEndValue, 1, sat((fadeEnd - depth) / (fadeEnd - fadeStart)))`. Not saturated:
 *    an opacity above 1 would make the inner ring above 1 (listing 840, 1024-1031);
 *  - output `C a + scene sat(1 - a (1 - additiveness))`, `C` = color x intensity, linear (1034-1043),
 *    written into the scene color (the kernel also writes the velocity target, and the header carries
 *    the TAA biases), so TAA, bloom and the tone map all come after it. Here: into the scene pass's
 *    HDR target, which exposure, TAA, bloom and the tone map follow (`postFx3d`).
 * The glow is the HDR value: blue's inner ring is color x 1.5 and gold's color x 1.2, both at
 * alpha 1, a thin line that does not bloom much. Both fade from 1 at the eye to 0.2 at 20 u and
 * hold 0.2 beyond, so a pad item keeps its line at any distance. Both in the game's exposed units: the
 * hull divides by the view's exposure, which the output applies after (`outlineColorScale`).
 *
 * A SILHOUETTE, not every edge: each mesh is drawn again (back faces) as one hull per ring of the
 * line, ring k widened k + 1 px along its screen-space normal and taking the ring's alpha, after
 * the items and only outside marked pixels. The item's meshes mark the stencil (`PICKUP_STENCIL`);
 * each ring marks what it draws too, so a pixel is composited once, by the innermost ring reaching
 * it (rings draw inner first, by render order). The hull keeps its own depth and the depth test, so
 * what stands in front of the item hides its outline: both styles' occlusion mode 1 with fade
 * multiplier 0 and a fade range of 0.03 to 0.04 u, a line hidden as soon as it is behind. A
 * see-through part (glass) takes no hull; a stencil-only copy marks its pixels in the scene pass,
 * since the glass itself draws in the later after-occlusion pass.
 *
 * Not drawn: the fade in and out, the pattern textures (`ocPerTextureParams`, engine-filled), the
 * passive ping's sweep range (`sptp 4dd3ada2` default range 6 per priority; whether it limits the
 * outline is not traced, docs/TODO.md). Neither style has an inline or thins (both thin end values
 * are 1). The distance fade reads the hull fragment's view depth, not the seed object's.
 */
import * as THREE from 'three'

import { distanceRamp, weightPx } from './outline3d'
import { CHARM_NAME } from './weaponCharm3d'

/** The two outline looks a pad item takes: `standard` (blue) or `power` (gold). */
export type PickupOutlineTier = 'standard' | 'power'

/**
 * One outline type (`ostd` root, Z-15 `ostd.xml` offsets, values read with libtool `tag`):
 * color +0x24 (linear), opacity +0x30, additiveness +0x34, intensity +0x38, outline weight +0x3c
 * (pixels at 1080 lines), distance fade start/end/end value +0x44/+0x48/+0x4c (world units).
 */
export interface PickupOutlineStyle {
  color: readonly [number, number, number]
  opacity: number
  additiveness: number
  intensity: number
  weight: number
  fadeStart: number
  fadeEnd: number
  fadeEndValue: number
}

/** The outline types, by tier: `ostd` 35126fa3 (blue, the passive ping's) and c778df48 (gold). */
export const PICKUP_OUTLINE_STYLES: Readonly<Record<PickupOutlineTier, PickupOutlineStyle>> = {
  standard: { color: [0.2501583, 0.5711249, 0.8069523], opacity: 1, additiveness: 0.2, intensity: 1.5, weight: 1.5, fadeStart: 0, fadeEnd: 20, fadeEndValue: 0.2 },
  power: { color: [0.6375969, 0.462077, 0.1878208], opacity: 1, additiveness: 0.2, intensity: 1.2, weight: 1.5, fadeStart: 0, fadeEnd: 20, fadeEndValue: 0.2 },
}
/** The stencil value an outlined item's pixels carry; its hull draws where the stencil differs. */
export const PICKUP_STENCIL = 1
/** The hulls draw after every opaque item (three sorts opaque objects by render order first); ring k at this + k. */
const HULL_RENDER_ORDER = 1
/** The drawing buffer's height the ring count is sized for when no screen is known. */
const FALLBACK_HEIGHT = 2160

/**
 * ringAlpha: the resolve's alpha for ring `ring` (its pixels `s = ring` px past the silhouette) of
 * style `style` on a target `heightPx` tall, the item `depth` u from the camera. 0 past the width.
 */
export function ringAlpha(style: PickupOutlineStyle, ring: number, heightPx: number, depth: number): number {
  const w = weightPx(style.weight, heightPx)
  if (w <= 1e-6 || ring >= w) return 0
  const a = style.opacity * (1 - ring / w) * (w < 1 ? w : 1)
  return a * distanceRamp(depth, style.fadeStart, style.fadeEnd, style.fadeEndValue)
}

/**
 * composite: the resolve's output for a scene color `scene` under alpha `a` of `style` (one channel):
 * `color x intensity x a + scene x sat(1 - a (1 - additiveness))`. The hull's blend does the same
 * (source ONE, destination ONE_MINUS_SRC_ALPHA, alpha `min(a (1 - additiveness), 1)`).
 */
export function composite(style: PickupOutlineStyle, channel: 0 | 1 | 2, a: number, scene: number): number {
  return style.color[channel] * style.intensity * a + scene * Math.min(1, Math.max(0, 1 - a * (1 - style.additiveness)))
}

/** ringCount: the rings `style` draws at most on a target `heightPx` tall (one per whole pixel of its width). */
export function ringCount(style: PickupOutlineStyle, heightPx: number): number {
  return Math.max(1, Math.ceil(weightPx(style.weight, heightPx) - 1e-6))
}

/** The tallest drawing buffer this screen gives: rings are made for it at load, the extra ones collapse. */
function screenHeightPx(): number {
  const g = globalThis as { screen?: { height?: number }; devicePixelRatio?: number }
  const h = (g.screen?.height ?? 0) * (g.devicePixelRatio ?? 1)
  return h > 0 ? h : FALLBACK_HEIGHT
}

const size = new THREE.Vector2()
/** The drawing buffer's size, shared by every ring's material. */
const viewport = { value: new THREE.Vector2(1920, 1080) }
/** `outlineColorScale` of the view's exposure, shared by every ring's material. */
const colorScale = { value: 1 }

/**
 * outlineColorScale: the factor on the outline's color for a view exposure `view`. The game's scene
 * color already carries pvExposure (`e3685f08` 6930-6992: scene = pvExposure x lighting) and the
 * resolve adds `C a` to it raw (`b928f0b9` 1034-1043, no exposure term); this view's scene target
 * is unexposed and its output multiplies everything by `view` after, so the hull writes `C / view`
 * (as `genExposure(0, view)`) to reach the game's value.
 */
export function outlineColorScale(view: number): number {
  return view > 0 && Number.isFinite(view) ? 1 / view : 1
}

const VERTEX = /* glsl */ `
uniform float uWeight;
uniform float uRing;
uniform vec2 uViewport;
varying float vDepth;
void main() {
  vec4 view = viewMatrix * modelMatrix * vec4(position, 1.0);
  vDepth = -view.z;
  vec4 clip = projectionMatrix * view;
  float w = min(uWeight * uViewport.y / 1080.0, 6.0);
  if (uRing >= w) {
    // A ring past this target's width draws nothing: every vertex on one point behind the far plane.
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  vec3 n = normalize(normalMatrix * normal);
  vec2 dir = (projectionMatrix * vec4(n, 0.0)).xy;
  float len = length(dir);
  if (len > 1e-6) clip.xy += dir / len * (uRing + 1.0) * 2.0 / uViewport * clip.w;
  gl_Position = clip;
}`

const FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uColorScale;
uniform float uWeight;
uniform float uRing;
uniform vec2 uViewport;
uniform vec2 uBlend;
uniform vec3 uFade;
varying float vDepth;
void main() {
  float w = min(uWeight * uViewport.y / 1080.0, 6.0);
  float a = min(uBlend.x * (1.0 - uRing / w) * (w < 1.0 ? w : 1.0), 1.0);
  float k = uFade.y > uFade.x ? clamp((uFade.y - vDepth) / (uFade.y - uFade.x), 0.0, 1.0) : 1.0;
  a *= mix(uFade.z, 1.0, k);
  gl_FragColor = vec4(uColor * uColorScale * a, clamp(a * (1.0 - uBlend.y), 0.0, 1.0));
}`

const materials = new Map<string, THREE.ShaderMaterial>()

/** linearColor: a tag's linear color as a three color, no transfer applied (the working space is linear). */
function linearColor(c: readonly [number, number, number]): THREE.Color {
  return new THREE.Color().setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace)
}

/**
 * outlineMaterial: the hull material of ring `ring` every item of `tier` shares, drawn outside
 * marked pixels and marking its own. Every tier and ring runs the same shaders with only uniform
 * values apart, so they share one program.
 */
export function outlineMaterial(tier: PickupOutlineTier, ring = 0): THREE.ShaderMaterial {
  const key = `${tier}:${ring}`
  const known = materials.get(key)
  if (known) return known
  const style = PICKUP_OUTLINE_STYLES[tier]
  const uniforms = {
    // The style's color as stored: linear. The exe copies the `ostd` record raw into the per-object
    // outline array (`0x1404a4380`, movups at 0x1404a4669..) and the resolve multiplies the cbuffer
    // color into the HDR scene color with no decode (`b928f0b9` listing 1029-1042). Until 2026-12-09
    // it was decoded as sRGB (`displayColor`, a leftover from add7bb58), which turned blue's pale
    // cyan (0.25, 0.57, 0.81) x 1.5 into a deep blue (0.05, 0.29, 0.62) x 1.5 and gold's into a
    // dark orange ("the dimmest outline ever", Jordan, 2026-12-09). Times the style's intensity:
    // the resolve's C is color x intensity (infinite-library SOLVED.md "Player outlines", `composite`
    // here); the hull dropped it until 2026-12-09 (blue 1.5, gold 1.2).
    uColor: { value: linearColor(style.color).multiplyScalar(style.intensity) },
    uColorScale: colorScale,
    uWeight: { value: style.weight },
    uRing: { value: ring },
    uViewport: viewport,
    uBlend: { value: new THREE.Vector2(style.opacity, style.additiveness) },
    uFade: { value: new THREE.Vector3(style.fadeStart, style.fadeEnd, style.fadeEndValue) },
  }
  const m = new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms, side: THREE.BackSide, toneMapped: false })
  // The resolve's composite: C a + scene (1 - min(a (1 - additiveness), 1)); the target's alpha kept.
  m.blending = THREE.CustomBlending
  m.blendEquation = THREE.AddEquation
  m.blendSrc = THREE.OneFactor
  m.blendDst = THREE.OneMinusSrcAlphaFactor
  m.blendSrcAlpha = THREE.ZeroFactor
  m.blendDstAlpha = THREE.OneFactor
  m.stencilWrite = true
  m.stencilRef = PICKUP_STENCIL
  m.stencilFunc = THREE.NotEqualStencilFunc
  m.stencilWriteMask = 0xff
  m.stencilFail = THREE.KeepStencilOp
  m.stencilZFail = THREE.KeepStencilOp
  m.stencilZPass = THREE.ReplaceStencilOp
  m.onBeforeRender = (renderer) => {
    renderer.getDrawingBufferSize(size)
    viewport.value.copy(size)
    colorScale.value = outlineColorScale(renderer.toneMappingExposure)
    m.uniformsNeedUpdate = true
  }
  materials.set(key, m)
  hullMaterials.push(m)
  return m
}

const hullMaterials: THREE.ShaderMaterial[] = []

/** pickupHullMaterials: the material of every hull made so far, one per tier and ring (the live list: read it, never write it). */
export function pickupHullMaterials(): readonly THREE.ShaderMaterial[] {
  return hullMaterials
}

const markers = new Map<THREE.Side, THREE.ShaderMaterial>()

/**
 * stencilMarkerMaterial: draws no color and no depth, only `PICKUP_STENCIL` where it passes the
 * depth test, on the faces `side` names (the part's own), in the scene pass before the hulls
 * (render order 0, opaque).
 */
function stencilMarkerMaterial(side: THREE.Side): THREE.ShaderMaterial {
  const known = markers.get(side)
  if (known) return known
  const m = new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
    side,
  })
  m.colorWrite = false
  m.depthWrite = false
  m.stencilWrite = true
  m.stencilRef = PICKUP_STENCIL
  m.stencilFunc = THREE.AlwaysStencilFunc
  m.stencilWriteMask = 0xff
  m.stencilFail = THREE.KeepStencilOp
  m.stencilZFail = THREE.KeepStencilOp
  m.stencilZPass = THREE.ReplaceStencilOp
  markers.set(side, m)
  return m
}

/**
 * The materials `markStencil` already marked. A set of the materials themselves, not a flag in
 * their `userData`: a pad item's glow material shares its source's `userData` object
 * (`pickups3d.glowMaterialOf`) and a painted copy spreads it (`cloneMaterial`), so a flag there
 * reached materials that were never marked, and their item's hulls drew every inner edge (the S7
 * on Live Fire, 2026-12-01: all 19 of its glow materials carried the flag and no stencil write).
 */
const marked = new WeakSet<THREE.Material>()

/** markStencil makes `m` write `PICKUP_STENCIL` where it draws (once per material). */
function markStencil(m: THREE.Material): void {
  if (marked.has(m)) return
  marked.add(m)
  m.stencilWrite = true
  m.stencilRef = PICKUP_STENCIL
  m.stencilFunc = THREE.AlwaysStencilFunc
  m.stencilWriteMask = 0xff
  m.stencilFail = THREE.KeepStencilOp
  m.stencilZFail = THREE.KeepStencilOp
  m.stencilZPass = THREE.ReplaceStencilOp
}

/** The merged hull's name (the census, the console). */
export const PICKUP_HULL_NAME = 'pickup-outline-hull'

/**
 * One item's static pieces in one geometry, in the item root's frame: each piece's positions by its
 * transform under the root, its normals by that transform's normal matrix (the inverse transpose,
 * not renormalized: the hull's `normalize(normalMatrix * normal)` then reads the same direction it
 * read under the piece, (MV_root M_piece)^-T = MV_root^-T M_piece^-T), a mirrored piece's triangles
 * turned back (three turned its front face by the piece's world determinant). Every ring's hull of
 * the item draws it; each piece is a span of the index.
 */
interface HullBase {
  geometry: THREE.BufferGeometry
  /** Each merged piece: its child-index path from the item root (a copy finds its own pieces by it). */
  paths: readonly (readonly number[])[]
  /** Each merged piece's geometry: a path that reaches another geometry is not that piece any more. */
  geometries: readonly THREE.BufferGeometry[]
  /** Each merged piece's span in the index. */
  starts: readonly number[]
  counts: readonly number[]
  /** The hulls drawing these buffers and not released yet (every ring, the item and its copies). */
  users: number
  /**
   * A released hull's geometry kept whole: the first one released after it drew, while other hulls
   * still draw the buffers. It is known to three (drawn), so its dispose at the last release frees
   * the shared buffers even when the last hull itself never drew (see `PickupHull.release`).
   */
  carrier: THREE.BufferGeometry | null
}

/** The attribute name a released hull's own index rides under at its dispose (three frees every attribute of a disposed geometry). */
const OWN_INDEX = 'pickupHullOwnIndex'

/** hullGeometry: a geometry of its own over `base`'s attributes and full index (one GPU buffer each, shared). */
function hullGeometry(base: HullBase): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', base.geometry.getAttribute('position'))
  g.setAttribute('normal', base.geometry.getAttribute('normal'))
  g.setIndex(base.geometry.index)
  g.boundingSphere = base.geometry.boundingSphere
  g.boundingBox = base.geometry.boundingBox
  return g
}

/** shownUnder: `o` and every node from it up to (not including) `root` is visible, and the chain reaches `root`. */
function shownUnder(o: THREE.Object3D | null, root: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p !== root; p = p.parent) if (!p || !p.visible) return false
  return true
}

/**
 * PickupHull — one ring of an item's outline over all its static pieces, one draw instead of one
 * per piece. A piece's hull used to be its child, drawn exactly while the piece and every node up to
 * the item root were visible; this one checks the same per piece before each draw (`onBeforeRender`,
 * no allocation) and, only when that set changes, draws the visible pieces' spans of the index
 * (its own index then; the shared full one again when all are back). A copy (`clone`, the pickup
 * pool's) gets a geometry of its own over the same buffers, finds its own pieces by their paths,
 * and starts from all visible.
 */
export class PickupHull extends THREE.Mesh {
  base: HullBase | null
  private pieces: (THREE.Object3D | null)[] | null = null
  private piecesOf: THREE.Object3D | null = null
  private shown: Uint8Array
  private own: THREE.BufferAttribute | null = null
  /** This hull drew (three knows its geometry: its dispose reaches the renderer). */
  private drawn = false
  private released = false

  constructor(base?: HullBase, material?: THREE.Material) {
    super(base ? hullGeometry(base) : undefined, material)
    this.base = base ?? null
    if (base) base.users++
    this.shown = new Uint8Array(base?.paths.length ?? 0).fill(1)
  }

  override copy(source: this, recursive?: boolean): this {
    super.copy(source, recursive)
    this.base = source.base
    if (source.base) {
      this.geometry = hullGeometry(source.base)
      source.base.users++
    }
    this.pieces = null
    this.piecesOf = null
    this.own = null
    this.drawn = false
    this.released = false
    this.shown = new Uint8Array(source.base?.paths.length ?? 0).fill(1)
    return this
  }

  override onBeforeRender(): void {
    this.drawn = true
    this.sync()
  }

  /**
   * release frees this hull's geometry (once; the item or copy it belongs to is gone). Three's
   * geometry dispose deletes the buffer of EVERY attribute and index the geometry carries
   * (`WebGLGeometries.onGeometryDispose`), so while other hulls still draw the shared buffers a hull's
   * geometry is disposed without them (its draw state and its own index go); the first one released
   * after it drew is kept whole instead (`HullBase.carrier`). The last release disposes a drawn
   * geometry carrying the shared buffers (its own, or the carrier's) and so frees them once.
   */
  release(): void {
    const base = this.base
    if (this.released || !base) return
    this.released = true
    base.users--
    const g = this.geometry
    const full = base.geometry.index!
    if (this.own) {
      g.setIndex(full)
      g.setAttribute(OWN_INDEX, this.own)
      this.own = null
    }
    const detach = (x: THREE.BufferGeometry) => {
      x.deleteAttribute('position')
      x.deleteAttribute('normal')
      x.setIndex(null)
    }
    const whole = (x: THREE.BufferGeometry) => {
      x.setAttribute('position', base.geometry.getAttribute('position'))
      x.setAttribute('normal', base.geometry.getAttribute('normal'))
      x.setIndex(full)
    }
    if (base.users > 0) {
      if (this.drawn && !base.carrier) {
        base.carrier = g
        return
      }
      detach(g)
      g.dispose()
      return
    }
    // The last: the shared buffers go with a geometry three knows.
    const carrier = base.carrier
    base.carrier = null
    if (this.drawn || !carrier) {
      whole(g)
      if (carrier) detach(carrier)
    } else {
      detach(g)
      whole(carrier)
    }
    g.dispose()
    carrier?.dispose()
    base.geometry.dispose()
  }

  /** sync draws exactly the visible pieces' spans (see the class head); true when that set changed. */
  sync(): boolean {
    const base = this.base
    const root = this.parent
    if (!base || !root || this.released) return false
    if (this.piecesOf !== root || !this.pieces) {
      this.pieces = base.paths.map((path, i) => {
        let o: THREE.Object3D | undefined = root
        for (const k of path) o = o?.children[k]
        return o instanceof THREE.Mesh && o.geometry === base.geometries[i] ? o : null
      })
      this.piecesOf = root
    }
    const pieces = this.pieces
    const shown = this.shown
    let changed = false
    let all = true
    for (let i = 0; i < pieces.length; i++) {
      const s = shownUnder(pieces[i], root) ? 1 : 0
      if (s !== shown[i]) {
        shown[i] = s
        changed = true
      }
      if (s === 0) all = false
    }
    if (!changed) return false
    const g = this.geometry
    const full = base.geometry.index!
    if (all) {
      g.setIndex(full)
      g.setDrawRange(0, Infinity)
      return true
    }
    const src = full.array as Uint16Array | Uint32Array
    if (!this.own) this.own = new THREE.BufferAttribute(src instanceof Uint32Array ? new Uint32Array(src.length) : new Uint16Array(src.length), 1)
    const dst = this.own.array as Uint16Array | Uint32Array
    let n = 0
    for (let i = 0; i < pieces.length; i++) {
      if (shown[i] === 0) continue
      dst.set(src.subarray(base.starts[i], base.starts[i] + base.counts[i]), n)
      n += base.counts[i]
    }
    this.own.needsUpdate = true
    g.setIndex(this.own)
    g.setDrawRange(0, n)
    return true
  }
}

/** movingPiece: `o` moves under `root` after the outline is made (it hangs in a weapon charm, which swings: `charmSwing3d`). */
function movingPiece(o: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p && p !== root; p = p.parent) if (p.name === CHARM_NAME) return true
  return false
}

/** pieceMatrix: `o`'s transform in `root`'s frame (its local matrices up the chain, updated), null when not under it. */
function pieceMatrix(o: THREE.Object3D, root: THREE.Object3D): THREE.Matrix4 | null {
  const out = new THREE.Matrix4()
  for (let p: THREE.Object3D | null = o; p !== root; p = p.parent) {
    if (!p) return null
    if (p.matrixAutoUpdate) p.updateMatrix()
    out.premultiply(p.matrix)
  }
  return out
}

/** pathOf: `o`'s child-index path from `root`. */
function pathOf(o: THREE.Object3D, root: THREE.Object3D): number[] {
  const path: number[] = []
  for (let p = o; p !== root; p = p.parent!) path.unshift(p.parent!.children.indexOf(p))
  return path
}

/**
 * mergeHulls: `pieces` (in traversal order, the order their hulls drew in) in one geometry in
 * `root`'s frame (`HullBase`), each with its matrix under `root`.
 */
function mergeHulls(root: THREE.Object3D, pieces: readonly { mesh: THREE.Mesh; matrix: THREE.Matrix4 }[]): HullBase {
  let vertices = 0
  let indices = 0
  const ranges = pieces.map(({ mesh }) => {
    const g = mesh.geometry
    const pos = g.getAttribute('position')
    const total = g.index ? g.index.count : pos.count
    const start = Math.max(0, g.drawRange.start)
    const end = Math.min(total, g.drawRange.start + g.drawRange.count)
    const count = Math.max(0, end - start)
    const r = { vertex: vertices, start, count }
    vertices += pos.count
    indices += count
    return r
  })
  const position = new Float32Array(vertices * 3)
  const normal = new Float32Array(vertices * 3)
  const index = vertices > 0xffff ? new Uint32Array(indices) : new Uint16Array(indices)
  const v = new THREE.Vector3()
  const nm = new THREE.Matrix3()
  const starts: number[] = []
  const counts: number[] = []
  let at = 0
  pieces.forEach(({ mesh, matrix }, i) => {
    const g = mesh.geometry
    const pos = g.getAttribute('position')
    const nrm = g.getAttribute('normal')
    const { vertex, start, count } = ranges[i]
    nm.getNormalMatrix(matrix)
    for (let k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k).applyMatrix4(matrix).toArray(position, (vertex + k) * 3)
      v.fromBufferAttribute(nrm, k).applyMatrix3(nm).toArray(normal, (vertex + k) * 3)
    }
    const mirrored = matrix.determinant() < 0
    for (let k = 0; k < count; k++) {
      // A mirrored piece's triangle (a, b, c) as (a, c, b): three turned its front face by the
      // piece's world determinant, the merged mesh by the root's.
      const corner = k % 3
      const src = mirrored && corner > 0 && k - corner + 2 < count ? k - corner + (corner === 1 ? 2 : 1) : k
      const e = start + src
      index[at + k] = vertex + (g.index ? g.index.getX(e) : e)
    }
    starts.push(at)
    counts.push(count)
    at += count
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.computeBoundingSphere()
  geometry.computeBoundingBox()
  return {
    geometry,
    paths: pieces.map(({ mesh }) => pathOf(mesh, root)),
    geometries: pieces.map(({ mesh }) => mesh.geometry),
    starts,
    counts,
    users: 0,
    carrier: null,
  }
}

/**
 * releasePickupOutline frees the merged hulls' geometries under `item` (an outlined item or a copy
 * of one that is gone for good: its layer disposed, its pool released, its dispenser cleared). The
 * shared buffers go with the last hull released (`PickupHull.release`). The pieces' own hulls draw
 * the pieces' geometries, freed with them.
 */
export function releasePickupOutline(item: THREE.Object3D): void {
  item.traverse((o) => {
    if (o instanceof PickupHull) o.release()
  })
}

/**
 * addPickupOutline gives every mesh of `model` its outline hulls in the `tier` look, one per ring
 * the tallest drawing buffer this screen gives needs (once; a second call is a no-op). The meshes'
 * materials mark the stencil; they are the painted model's own, so every copy of that item marks it
 * too, which only ever keeps an outline off an item's pixels.
 *
 * The static pieces' hulls are one `PickupHull` per ring under `model` (one draw per ring, not one
 * per piece per ring: 145 of the scene pass's 452 draws at Recharge's 4v4 fight were hulls). A piece
 * that moves under the root (`movingPiece`), has morph targets, or a singular transform keeps its own
 * hull as its child, as every piece had before.
 */
export function addPickupOutline(model: THREE.Object3D, tier: PickupOutlineTier = 'standard', heightPx = screenHeightPx()): void {
  if (model.userData.pickupOutline) return
  model.userData.pickupOutline = true
  const rings = ringCount(PICKUP_OUTLINE_STYLES[tier], heightPx)
  const meshes: THREE.Mesh[] = []
  model.traverse((o) => {
    if (o instanceof THREE.Mesh && !(o instanceof THREE.SkinnedMesh) && o.geometry.getAttribute('normal')) meshes.push(o)
  })
  const merged: { mesh: THREE.Mesh; matrix: THREE.Matrix4 }[] = []
  for (const m of meshes) {
    const mats = Array.isArray(m.material) ? m.material : [m.material]
    for (const mat of mats) markStencil(mat)
    if (!Array.isArray(m.material) && m.material.transparent && !m.material.depthWrite) {
      // A see-through part (a scope's glass) is drawn after the occlusion (`afterAoLayer3d`), in
      // a pass after the hulls: its own marks come too late. It marks its pixels in the scene pass
      // instead, and takes no hull: its back faces would fill the glass with the outline's color.
      const marker = new THREE.Mesh(m.geometry, stencilMarkerMaterial(m.material.side))
      marker.castShadow = false
      marker.receiveShadow = false
      marker.userData.pickupOutlineHull = true
      m.add(marker)
      continue
    }
    const matrix = movingPiece(m, model) || Object.keys(m.geometry.morphAttributes).length > 0 ? null : pieceMatrix(m, model)
    if (matrix && matrix.determinant() !== 0) {
      merged.push({ mesh: m, matrix })
      continue
    }
    for (let ring = 0; ring < rings; ring++) {
      const hull = new THREE.Mesh(m.geometry, outlineMaterial(tier, ring))
      hull.castShadow = false
      hull.receiveShadow = false
      hull.renderOrder = HULL_RENDER_ORDER + ring
      hull.userData.pickupOutlineHull = true
      m.add(hull)
    }
  }
  if (merged.length === 0) return
  // The merged rings, made here like the pieces' hulls were (before the copy's link and the load's
  // warm-up); the same materials, so the same program.
  const base = mergeHulls(model, merged)
  for (let ring = 0; ring < rings; ring++) {
    const hull = new PickupHull(base, outlineMaterial(tier, ring))
    hull.name = PICKUP_HULL_NAME
    hull.castShadow = false
    hull.receiveShadow = false
    hull.renderOrder = HULL_RENDER_ORDER + ring
    hull.userData.pickupOutlineHull = true
    model.add(hull)
  }
}
