// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * activeCamo3d.ts — ACTIVE CAMO ON A SPARTAN, AS THE GAME DRAWS IT.
 *
 * Ported from the Library (`internal/viewer/web/activecamo.js` ActiveCamoLayer, commit 0389c83f;
 * `docs/research/active-camo.md` there). CONFIRMED mechanism (DXIL `shbc_a8648a5b_pixel`): the
 * camouflaged body samples the screen's own scene color at a UV offset by a scrolling distortion
 * texture and outputs that sample. Here each body mesh is doubled by a skinned overlay
 * (`buildCamo`) that samples a copy of the scene color (`CamoGrab`) and writes it at alpha = the camo
 * amount, on top of the body (LessEqual depth, polygon offset -2/-2, renderOrder 10).
 *
 * The copy shows what is behind the character: while camo runs, the player's own meshes draw after
 * it (`CAMO_BODY_ORDER`), and a trigger mesh in the opaque pass (`CAMO_GRAB_ORDER`, drawn before
 * them, nothing written) copies the frame at that point, once per frame.
 *
 * Made at load: the overlays and the trigger are built with the Spartan copy, inside its root, so
 * the copy's own compile (`compilePlayerCopy`) links them; they are switched by `material.visible`,
 * which keeps them in the compile's traversal while drawing nothing.
 *
 * Camo levels (glgo 003ef767 "camo levels[]"): the Spartan reads row 2, the Elite row 4; only row 2's
 * values are ported (no Elite wearer in the theater).
 *
 * The distortion is bitm 2178e580, exported by the weapon library (Go `weapons.ActiveCamo`, schema 80,
 * matching the Library's export pixel for pixel) and read by `loadCamoDistortion`; a flat texture
 * stands in until it arrives. NOT YET: the sprint collapse (speed curve) and the per-weapon fire
 * ding: the amount is the episode's strength (`equip3d.equipFxAt`). docs/TODO.md.
 */
import * as THREE from 'three'

import { IndexField, libraryTexture, type FetchJson } from './indexField3d'
import { sharedResource } from './sharedResources3d'

/** The level's distortion texture, bitm 2178e580 (glgo level 2), exported as fx-2178e580.png (schema 80). */
export const CAMO_DISTORT_BITM = '2178e580'
/** glgo 003ef767 row 2 ("excellent"), the Spartan's own row: distortion scale and scroll. */
export const CAMO_LEVEL_SPARTAN = { row: 2, distortionScale: [0.5, 0.5] as const, distortionTranslateSpeed: [0.05, 0] as const }
/** The Elite's row (values not ported: no Elite wearer in the theater). */
export const CAMO_ROW_ELITE = 4
/** INFERRED (Library stand-in, OPEN there): the UV offset strength of the distortion term. */
export const CAMO_OFFSET_STRENGTH = 0.05
/** INFERRED (Library stand-in, OPEN there: no regrowth field in the tags): amount recovered per second after a ding. */
export const CAMO_RECOVERY_PER_SEC = 0.5

/** The trigger's place in the opaque pass: after the level and everything else, before a camo'd body. */
export const CAMO_GRAB_ORDER = 5
/** A camouflaged player's own meshes draw after the copy. */
export const CAMO_BODY_ORDER = 6
/** The overlay: on top of the body. */
export const CAMO_OVERLAY_ORDER = 10

const VERT = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv;
varying vec4 vClip;
void main() {
  vUv = uv;
  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
  vClip = clip;
  gl_Position = clip;
  #include <logdepthbuf_vertex>
}`

// The gradient term (activeCamoFactor.y/.z) is OPEN in the Library and not drawn.
const FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D sceneTex;
uniform sampler2D distortTex;
uniform vec2 distortScale;
uniform vec2 distortSpeed;
uniform float offsetStrength;
uniform float time;
uniform float camoAmount;
varying vec2 vUv;
varying vec4 vClip;
void main() {
  #include <logdepthbuf_fragment>
  vec2 screenUV = (vClip.xy / vClip.w) * 0.5 + 0.5;
  vec2 duv = vUv * distortScale + distortSpeed * time;
  vec2 off = (texture2D(distortTex, duv).rg - 0.5) * offsetStrength;
  vec3 col = texture2D(sceneTex, clamp(screenUV + off, 0.0, 1.0)).rgb;
  gl_FragColor = vec4(col, camoAmount);
}`

/** The level's distortion texture once the library's is read (`loadCamoDistortion`). */
const camoDistortion = sharedResource(() => ({
  /** The library's texture, null until read. */
  texture: null as THREE.Texture | null,
  /** The library base the texture is read from (or being read from). */
  base: null as string | null,
  dispose(): void {
    this.texture?.dispose()
    this.texture = null
    this.base = null
  },
}))

/**
 * loadCamoDistortion reads the weapon library's `active_camo` entry (Go `weapons.ActiveCamo`, schema
 * 80) under `base` and puts its distortion texture (fx-2178e580.png) on every camo material. The
 * sampler is there from the start (a flat texture until then), so the swap is no new program; the
 * texture's load is counted with the index reads (`libraryTexture`).
 */
export function loadCamoDistortion(base: string, fetchJson?: FetchJson): void {
  const held = camoDistortion()
  if (held.base === base) return
  held.base = base
  void new IndexField(base, parseActiveCamo, fetchJson).read().then((t) => {
    if (!t || held.base !== base) return
    const tex = libraryTexture(`${base}/${t.file}`, (err) => console.warn('replay 3D: active camo distortion unavailable', t.file, err))
    // D3D's convention, as the other effect textures: v = 0 is the first row.
    tex.flipY = false
    tex.colorSpace = t.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping
    tex.generateMipmaps = true
    tex.minFilter = THREE.LinearMipmapLinearFilter
    held.texture?.dispose()
    held.texture = tex
    for (const m of overlayMaterials) m.uniforms.distortTex!.value = tex
  })
}

/** parseActiveCamo: the distortion texture of the library index's `active_camo`, null without one. */
export function parseActiveCamo(doc: unknown): { file: string; srgb: boolean } | null {
  const d = (doc as { active_camo?: { distortion?: { file?: unknown; srgb?: unknown } } | null } | null)?.active_camo?.distortion
  if (!d || typeof d.file !== 'string') return null
  return { file: d.file, srgb: d.srgb === true }
}

/** A flat distortion (no offset) until the library's is read. */
const flatDistort = sharedResource(() => {
  const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.needsUpdate = true
  return tex
})
function distortTexture(): THREE.Texture {
  return camoDistortion().texture ?? flatDistort()
}

/**
 * CamoGrab: the scene-color copy every camo overlay samples, one per page, refreshed at most once
 * per frame by the first visible trigger, only from a target the drawing buffer's size (the main
 * scene pass, not a meter or an outline pass).
 */
class CamoGrab {
  texture: THREE.FramebufferTexture | null = null
  /**
   * The scene depth at the copy, for readers that need it (the S7's scope lens, `scopeLens3d`):
   * blitted only while one holds it (`wantDepth`) and only from a one-sample target with a depth
   * texture (the main scene pass); null otherwise.
   */
  depth: THREE.DepthTexture | null = null
  wantDepth = 0
  private depthTarget: THREE.WebGLRenderTarget | null = null
  private frame = -1
  private readonly size = new THREE.Vector2()

  /** copyDepth blits the bound target's depth into `depth` (the water snapshot's method, `water3d`). */
  private copyDepth(renderer: THREE.WebGLRenderer, src: THREE.WebGLRenderTarget | null): void {
    this.depth = null
    if (!src || !src.depthBuffer || renderer.getActiveCubeFace() !== 0 || renderer.getActiveMipmapLevel() !== 0) return
    const gl = renderer.getContext()
    if (!(gl instanceof WebGL2RenderingContext)) return
    const { width, height } = src
    // The copy's format is the source's: its depth texture's, or three's depth renderbuffer's
    // (DEPTH_COMPONENT24, DEPTH24_STENCIL8 with stencil), which a blit needs to match.
    const sd = src.depthTexture
    const type = sd ? sd.type : src.stencilBuffer ? THREE.UnsignedInt248Type : THREE.UnsignedIntType
    const format = sd ? sd.format : src.stencilBuffer ? THREE.DepthStencilFormat : THREE.DepthFormat
    let t = this.depthTarget
    if (!t || t.width !== width || t.height !== height || t.depthTexture?.type !== type || t.depthTexture?.format !== format) {
      t?.dispose()
      const d = new THREE.DepthTexture(width, height, type, undefined, undefined, undefined, THREE.NearestFilter, THREE.NearestFilter, undefined, format)
      t = new THREE.WebGLRenderTarget(width, height, { depthBuffer: true, stencilBuffer: src.stencilBuffer, depthTexture: d, generateMipmaps: false })
      this.depthTarget = t
    }
    const props = renderer.properties as unknown as { get(o: object): { __webglFramebuffer?: WebGLFramebuffer; __webglMultisampledFramebuffer?: WebGLFramebuffer } }
    if (props.get(t).__webglFramebuffer === undefined) {
      renderer.setRenderTarget(t)
      renderer.setRenderTarget(src, 0, 0)
    }
    // A multisampled target draws into its multisampled framebuffer; the blit resolves its depth.
    const from = (src.samples ?? 0) > 0 ? props.get(src).__webglMultisampledFramebuffer : props.get(src).__webglFramebuffer
    const to = props.get(t).__webglFramebuffer
    if (!from || !to) return
    const scissor = renderer.getScissorTest()
    if (scissor) renderer.setScissorTest(false)
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, from)
    renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST)
    renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, from)
    if (scissor) renderer.setScissorTest(true)
    this.depth = t.depthTexture
  }

  private depthFrame = -1

  copy(renderer: THREE.WebGLRenderer): void {
    const frame = renderer.info.render.frame
    // The depth (the scope lens) is copied from the pass the lens draws in, whatever its size, once a render.
    if (this.wantDepth > 0 && frame !== this.depthFrame) {
      this.depthFrame = frame
      this.copyDepth(renderer, renderer.getRenderTarget())
    }
    if (frame === this.frame) return
    renderer.getDrawingBufferSize(this.size)
    const target = renderer.getRenderTarget()
    const w = target ? target.width : this.size.x
    const h = target ? target.height : this.size.y
    if (w !== this.size.x || h !== this.size.y) return
    this.frame = frame
    const type = target ? target.texture.type : THREE.UnsignedByteType
    if (!this.texture || this.texture.image.width !== w || this.texture.image.height !== h || this.texture.type !== type) {
      this.texture?.dispose()
      this.texture = new THREE.FramebufferTexture(w, h)
      this.texture.type = type
      this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter
      for (const m of overlayMaterials) m.uniforms.sceneTex!.value = this.texture
    }
    renderer.copyFramebufferToTexture(this.texture)
  }
}

const grab = new CamoGrab()

/** sceneGrab: the page's one scene copy (color, and depth while held), shared with the scope lens. */
export function sceneGrab(): { copy(renderer: THREE.WebGLRenderer): void; readonly texture: THREE.Texture | null; readonly depth: THREE.DepthTexture | null; wantDepth: number } {
  return grab
}
const overlayMaterials = new Set<THREE.ShaderMaterial>()

export interface CamoOverlay {
  /** One material for this player: its amount is his own. */
  material: THREE.ShaderMaterial
  overlays: THREE.Mesh[]
  /** The player's own meshes, drawn after the copy while camo runs, with their own renderOrder. */
  bodies: { mesh: THREE.Mesh; order: number }[]
  trigger: THREE.Mesh
  triggerMaterial: THREE.MeshBasicMaterial
  amount: number
}

function camoMaterial(): THREE.ShaderMaterial {
  const lvl = CAMO_LEVEL_SPARTAN
  const m = new THREE.ShaderMaterial({
    uniforms: {
      sceneTex: { value: grab.texture },
      distortTex: { value: distortTexture() },
      distortScale: { value: new THREE.Vector2(lvl.distortionScale[0], lvl.distortionScale[1]) },
      distortSpeed: { value: new THREE.Vector2(lvl.distortionTranslateSpeed[0], lvl.distortionTranslateSpeed[1]) },
      offsetStrength: { value: CAMO_OFFSET_STRENGTH },
      time: { value: 0 },
      camoAmount: { value: 0 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
  m.visible = false
  overlayMaterials.add(m)
  return m
}

/**
 * buildCamo doubles every mesh under `root` (a Spartan copy's rig root) drawn with one of the copy's
 * own materials `own` (not the shells, the merged draw or the shadows) with the camo overlay, and
 * adds the copy's trigger; all draw nothing until `showCamo` turns them on. They carry `noOutline`,
 * so the shells, the merge and the outline skip them.
 */
export function buildCamo(root: THREE.Object3D, own: readonly THREE.Material[]): CamoOverlay {
  const material = camoMaterial()
  const mine = new Set(own)
  const { overlays, bodies } = overlayParts(root, material, (ms) => ms.some((m) => mine.has(m)))
  // The trigger: one degenerate triangle in the opaque pass that writes nothing.
  const triggerMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false })
  triggerMaterial.visible = false
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3))
  const trigger = new THREE.Mesh(geometry, triggerMaterial)
  trigger.userData.camoOverlay = true
  trigger.userData.noOutline = true
  trigger.frustumCulled = false
  trigger.renderOrder = CAMO_GRAB_ORDER
  trigger.onBeforeRender = (renderer) => grab.copy(renderer)
  root.add(trigger)
  return { material, overlays, bodies, trigger, triggerMaterial, amount: 0 }
}

/** A held object's share of its carrier's camo (`buildHeldCamo`): its overlays and its own meshes. */
export interface HeldCamo {
  root: THREE.Object3D
  /** The carrier's camo whose material the overlays draw. */
  carrier: CamoOverlay
  overlays: THREE.Mesh[]
  bodies: { mesh: THREE.Mesh; order: number }[]
  /** Whether the object is in the drawn Spartan's hand (its overlays may draw). */
  held: boolean
  /** Whether its meshes draw after the scene copy (held, under camo). */
  on: boolean
}

/**
 * buildHeldCamo doubles every drawn mesh under `root` (the weapon copy in a Spartan's hand) with the
 * carrier's camo material `c.material`, so the held object vanishes with the body it is held by: the
 * game draws the biped's held weapon under the same camo (Jordan, 2026-12-02: the guns floated in
 * the air under camo). Made with the copy in hand, before its compile (`showWeapon`), so the copy's
 * own link covers the overlays; `showHeldCamo` switches them.
 */
export function buildHeldCamo(root: THREE.Object3D, c: CamoOverlay): HeldCamo {
  const { overlays, bodies } = overlayParts(root, c.material, () => true)
  return { root, carrier: c, overlays, bodies, held: true, on: false }
}

/**
 * showHeldCamo: whether the object is in the drawn Spartan's hand (`held`; false in first person,
 * where the view's own weapon fades with the rig, `camouflageRig3d`) and its carrier is under camo
 * (`camo`). Held, its overlays may draw (the carrier's material decides, at the carrier's amount);
 * held under camo, its own meshes draw after the scene copy.
 */
export function showHeldCamo(h: HeldCamo, held: boolean, camo: boolean): void {
  if (h.held !== held) {
    h.held = held
    for (const o of h.overlays) o.visible = held
  }
  const on = held && camo
  if (h.on === on) return
  h.on = on
  for (const b of h.bodies) b.mesh.renderOrder = on ? CAMO_BODY_ORDER : b.order
}

/** releaseHeldCamo takes the held object's overlays off and gives its meshes their own order back. */
export function releaseHeldCamo(h: HeldCamo): void {
  showHeldCamo(h, false, false)
  for (const o of h.overlays) o.removeFromParent()
}

/**
 * overlayParts doubles each mesh under `root` whose materials pass `take` (not the shells, the
 * shadows, the merged draws or overlays: anything marked `noOutline`) with an overlay drawing
 * `material`, and lists the doubled meshes with their own renderOrder.
 */
function overlayParts(
  root: THREE.Object3D, material: THREE.ShaderMaterial, take: (ms: THREE.Material[]) => boolean,
): { overlays: THREE.Mesh[]; bodies: { mesh: THREE.Mesh; order: number }[] } {
  const sources: THREE.Mesh[] = []
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o.userData.noOutline || o.userData.camoOverlay) return
    const ms = Array.isArray(o.material) ? o.material : [o.material]
    if (take(ms)) sources.push(o)
  })
  const overlays: THREE.Mesh[] = []
  for (const src of sources) {
    let mesh: THREE.Mesh
    if (src instanceof THREE.SkinnedMesh) {
      const skinned = new THREE.SkinnedMesh(src.geometry, material)
      skinned.position.copy(src.position)
      skinned.quaternion.copy(src.quaternion)
      skinned.scale.copy(src.scale)
      src.parent!.add(skinned)
      skinned.bind(src.skeleton, src.bindMatrix)
      mesh = skinned
    } else {
      mesh = new THREE.Mesh(src.geometry, material)
      src.add(mesh)
    }
    mesh.userData.camoOverlay = true
    mesh.userData.noOutline = true
    mesh.frustumCulled = false
    mesh.renderOrder = CAMO_OVERLAY_ORDER
    overlays.push(mesh)
  }
  return { overlays, bodies: sources.map((mesh) => ({ mesh, order: mesh.renderOrder })) }
}

/**
 * showCamo sets the player's camo amount this frame (0: none, 1: fully camouflaged): the overlay
 * and the trigger draw while it is above zero, and his own meshes draw after the copy.
 */
export function showCamo(c: CamoOverlay, amount: number, timeSec: number): void {
  const on = amount > 0
  if (c.material.visible !== on) {
    c.material.visible = on
    c.triggerMaterial.visible = on
    for (const b of c.bodies) b.mesh.renderOrder = on ? CAMO_BODY_ORDER : b.order
  }
  c.amount = amount
  const u = c.material.uniforms
  u.camoAmount!.value = amount
  u.time!.value = timeSec
  if (grab.texture && u.sceneTex!.value !== grab.texture) u.sceneTex!.value = grab.texture
}

/** releaseCamo frees the player's camo overlay (the copy is being released). */
export function releaseCamo(c: CamoOverlay): void {
  for (const o of c.overlays) o.removeFromParent()
  c.trigger.removeFromParent()
  c.trigger.geometry.dispose()
  c.triggerMaterial.dispose()
  overlayMaterials.delete(c.material)
  c.material.dispose()
}
