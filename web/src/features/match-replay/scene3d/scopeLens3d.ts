// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * scopeLens3d.ts — THE S7 SNIPER'S HIP SCOPE LENS, the small screen on the scope housing seen
 * without aiming.
 *
 * Ported from the Library (`internal/viewer/web/scope_lens.js`, commit 2990e68a;
 * `docs/research/s7-scope-screen.md` there). CONFIRMED there (DXIL of shader a559fa52, material
 * d070ed05, render model b6e71e06): the lens crops the current frame's center (0.43 to 0.57),
 * reads it as scene depth, maps the depth through blackOutput/whiteOutput and tint_color, puts
 * cvw_color on character surfaces, and lays scan-line, horizontal-bar and UI overlays and a
 * vignette on top. Every constant is the material's own (`libtool material d070ed05 -shader`).
 *
 * Here each lens mesh is doubled by a skinned overlay (the camo overlay's method, `activeCamo3d`)
 * drawn on top of it, late in the opaque pass: its own `onBeforeRender` takes the page's scene copy
 * (`sceneGrab`, with depth) before it draws. The overlay is built when the rig loads, inside the
 * rig, so the warm-up compiles it.
 *
 * INFERRED stand-ins:
 *  - depth is linearized with the camera's own near/far, not the game's per-view pvDepthConstants,
 *    and taken in scene units as the game's world units (the zone wall's same assumption);
 *  - CVW (object-part mask bit 3, set on character render models) has no buffer here: the players'
 *    bodies and armor are drawn into a depth mask of the crop (`renderCvwMask`) and a body that is
 *    the visible surface takes cvw_color.
 */
import * as THREE from 'three'
import { sceneGrab } from './activeCamo3d'
import { viewPvExposure } from './autoExposure3d'
import { IndexField, libraryTexture } from './indexField3d'
import { forgetShown } from './shownChildren3d'

/** The lens material's glTF name (himap writes `mat_<tag id>`). */
export const SCOPE_LENS_MATERIAL = 'mat_d070ed05'
/** The lens overlay draws after the opaque level, the bodies and the camo copy. */
export const SCOPE_LENS_ORDER = 7

/** The material's constants (s7-scope-screen.md §2/§3, the c[] rows of `material d070ed05 -shader`). */
export const SCOPE_LENS = {
  screenMin: [0.43, 0.43], // c[15].zw
  screenMax: [0.57, 0.57], // c[16].xy
  blackOutput: 0.75, // c[0].z
  whiteOutput: 0.8, // c[0].w
  tintColor: [0, 0.022173883, 0.046665095], // c[2].xyz
  cvwColor: [0.017641952, 0.1811643, 0.06301003], // c[3].xyz
  hzOpacity: 0.05, hzScrollSpeed: 0.24901962, hzRate: 0.025, // c[6].xyz
  hzTint: [0, 0.30498737, 0.49693304], // c[7].xyz
  uiTint: [0, 0.47932023, 0.8307701], uiOpacity: 1, // c[10]
  vignetteTint: [0, 0, 0], vignetteOpacity: 0.75, // c[11]
  scanOpacity: 0.5, scanRate: 20, scanScrollSpeed: 0, // c[14].xyz
  emissiveAmount: 1, emissiveIntensity: 2, // c[1].xy
} as const

/**
 * The lens's bitmaps (bitm ids), as material d070ed05 binds them (`libtool material d070ed05`):
 * scan_texture 079a52da (1x256 scan-line mask), hz_bar_texture 0698352e, ui_texture 24d2babb
 * (1024x512: R the reticle marks, G the vignette outside the oval, the field black in both).
 */
export const SCOPE_LENS_BITMAPS = { scan: '079a52da', hzBar: '0698352e', ui: '24d2babb' } as const

const VERT = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv;
void main() {
  vUv = uv;
  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
  #include <logdepthbuf_vertex>
}`

const FRAG = /* glsl */ `
#include <packing>
#include <logdepthbuf_pars_fragment>
uniform sampler2D tDepth;
uniform float depthOk;
uniform sampler2D tCvwDepth;
uniform float cvwOk;
uniform sampler2D tHzBar;
uniform sampler2D tUi;
uniform sampler2D tScan;
uniform vec2 screenMin;
uniform vec2 screenMax;
uniform float blackOutput;
uniform float whiteOutput;
uniform vec3 tintColor;
uniform vec3 cvwColor;
uniform float hzOpacity;
uniform float hzScrollSpeed;
uniform float hzRate;
uniform vec3 hzTint;
uniform float uiOpacity;
uniform vec3 uiTint;
uniform float vignetteOpacity;
uniform vec3 vignetteTint;
uniform float scanOpacity;
uniform float scanRate;
uniform float scanScrollSpeed;
uniform float cameraNear;
uniform float cameraFar;
uniform float uTime;
uniform float emissiveAmount;
uniform float emissiveIntensity;
uniform float pvExposure;
uniform float pvAltExposure;
uniform float viewExposure;
varying vec2 vUv;
void main() {
  #include <logdepthbuf_fragment>
  // The game's window uv (DXIL %68-%80). Its v runs down, as the lens mesh's does (0 at the lens's top
  // edge) and as the bitmaps below are stored. The depth copy and the CVW mask are GL framebuffers,
  // whose v runs up: both are read at 1 - v.
  vec2 windowUv = mix(screenMin, screenMax, vUv);
  vec2 cropUv = vec2(windowUv.x, 1.0 - windowUv.y);
  vec2 maskUv = vec2(vUv.x, 1.0 - vUv.y);
  // DXIL %91-%110: lin = 1 / (pvDepthConstants.y x depth + .x), the view depth in world units (the
  // zone wall's reading of the same row 53), then blackOutput + (whiteOutput - blackOutput) x
  // (1 - lin), unclamped: 0.75 at 1 wu, 0 at 16 wu, negative beyond (the hz bars' FMax then floors it).
  float lin = 1.0;
  if (depthOk > 0.5) lin = -perspectiveDepthToViewZ(texture2D(tDepth, cropUv).x, cameraNear, cameraFar);
  vec3 col = (blackOutput + (whiteOutput - blackOutput) * (1.0 - lin)) * tintColor;
  // CVW (INFERRED stand-in for object-part mask bit 3): a player's body is the visible surface
  // when its depth in the mask (the crop's own view) meets the scene depth at that pixel.
  if (cvwOk > 0.5 && depthOk > 0.5) {
    float md = texture2D(tCvwDepth, maskUv).x;
    if (md < 1.0) {
      float body = -perspectiveDepthToViewZ(md, cameraNear, cameraFar);
      float behind = -perspectiveDepthToViewZ(texture2D(tDepth, cropUv).x, cameraNear, cameraFar);
      if (body <= behind * 1.01 + 0.05) col = cvwColor;
    }
  }
  // DXIL a559fa52 (the Library's cached listing, %137-%250); the bitmaps' transforms c[5], c[9],
  // c[13] are identity (1 1 0 0), so each samples the lens's own frac(uv).
  vec2 uv = fract(vUv);
  // Horizontal bars: v scaled by hz_rate, scrolled by hz_scroll_speed x time; FMax over the base.
  vec2 hzUv = vec2(uv.x, uv.y * hzRate + uTime * hzScrollSpeed);
  col = max(col, texture2D(tHzBar, hzUv).rgb * hzTint * hzOpacity);
  // The UI bitmap: G is the vignette's weight (lerp to vignette_tint), R adds ui_tint.
  vec4 ui = texture2D(tUi, uv);
  col = mix(col, vignetteTint, vignetteOpacity * ui.g);
  col += uiOpacity * ui.r * uiTint;
  // Emissive: x (1 + emissiveIntensity) x min(1, emissiveAmount) (c[1]).
  col *= (1.0 + emissiveIntensity) * min(1.0, emissiveAmount);
  // The exposure term (%225-%260): the luminance of the emissive color (weights 0.309 0.609 0.082)
  // picks lerp(pvExposure, pvAltExposure) (cbPerViewConstants offset 592/596, row 37). viewExposure
  // is the part the output pass applies to every surface (set to pvExposure, see onBeforeRender).
  float lum = clamp(dot(col, vec3(0.30860, 0.60940, 0.08200)), 0.0, 1.0);
  float exposure = mix(pvExposure, pvAltExposure, lum) / viewExposure;
  // Scan lines: v scaled by scan_rate, scrolled by scan_scroll_speed x time; darkens by (1 - s) x opacity.
  vec2 scanUv = vec2(uv.x, uv.y * scanRate + uTime * scanScrollSpeed);
  col *= 1.0 - (1.0 - texture2D(tScan, scanUv).r) * scanOpacity;
  col *= exposure;
  gl_FragColor = vec4(col, 1.0);
}`

let blank: THREE.DataTexture | null = null
/** A black 1x1 texture: the slots whose bitmap is not exported, and the empty CVW mask. */
function blankTexture(): THREE.DataTexture {
  if (!blank) {
    blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)
    blank.wrapS = blank.wrapT = THREE.RepeatWrapping
    blank.needsUpdate = true
  }
  return blank
}

const v3 = (c: readonly number[]) => new THREE.Color(c[0], c[1], c[2])

/** scopeLensMaterial builds the lens's material (skinning chunks included; three turns them on for a SkinnedMesh). */
export function scopeLensMaterial(): THREE.ShaderMaterial {
  const k = SCOPE_LENS
  const t = blankTexture()
  return new THREE.ShaderMaterial({
    name: 'scopeLens_d070ed05',
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      tDepth: { value: t }, depthOk: { value: 0 }, tCvwDepth: { value: t }, cvwOk: { value: 0 },
      tHzBar: { value: t }, tUi: { value: t }, tScan: { value: t },
      screenMin: { value: new THREE.Vector2(k.screenMin[0], k.screenMin[1]) },
      screenMax: { value: new THREE.Vector2(k.screenMax[0], k.screenMax[1]) },
      blackOutput: { value: k.blackOutput }, whiteOutput: { value: k.whiteOutput },
      tintColor: { value: v3(k.tintColor) }, cvwColor: { value: v3(k.cvwColor) },
      hzOpacity: { value: k.hzOpacity }, hzScrollSpeed: { value: k.hzScrollSpeed }, hzRate: { value: k.hzRate }, hzTint: { value: v3(k.hzTint) },
      uiOpacity: { value: k.uiOpacity }, uiTint: { value: v3(k.uiTint) },
      vignetteOpacity: { value: k.vignetteOpacity }, vignetteTint: { value: v3(k.vignetteTint) },
      scanOpacity: { value: k.scanOpacity }, scanRate: { value: k.scanRate }, scanScrollSpeed: { value: k.scanScrollSpeed },
      cameraNear: { value: 0.1 }, cameraFar: { value: 1000 }, uTime: { value: 0 },
      emissiveAmount: { value: k.emissiveAmount }, emissiveIntensity: { value: k.emissiveIntensity },
      pvExposure: { value: 1 }, pvAltExposure: { value: 1 }, viewExposure: { value: 1 },
    },
    depthFunc: THREE.LessEqualDepth,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
}

/** A lens bitmap as the index writes it (Go `weapons.GeneratorTexture`). */
interface LensTexture { file: string; srgb: boolean }
/** The index's `scope_lens` (Go `weapons.ScopeLens`, schema 80; slots as the material binds them since 81). */
export interface ScopeLensBitmaps { scan: LensTexture; hzBar: LensTexture; ui: LensTexture }

/** parseScopeLens reads `scope_lens` out of the weapon library index (null: absent or malformed). */
export function parseScopeLens(doc: unknown): ScopeLensBitmaps | null {
  const v = (doc as { scope_lens?: unknown } | null)?.scope_lens as Record<string, unknown> | undefined
  if (!v || typeof v !== 'object') return null
  const tex = (t: unknown): LensTexture | null => {
    const o = t as Partial<LensTexture> | undefined
    return o && typeof o.file === 'string' && o.file ? { file: o.file, srgb: o.srgb === true } : null
  }
  const scan = tex(v.scan), hzBar = tex(v.hzBar), ui = tex(v.ui)
  return scan && hzBar && ui ? { scan, hzBar, ui } : null
}

const lensMaterials = new Set<THREE.ShaderMaterial>()
let lensTextures: { tScan: THREE.Texture; tHzBar: THREE.Texture; tUi: THREE.Texture } | null = null
let lensField: { base: string; field: IndexField<ScopeLensBitmaps> } | null = null

function applyLensTextures(m: THREE.ShaderMaterial): void {
  if (!lensTextures) return
  m.uniforms.tScan!.value = lensTextures.tScan
  m.uniforms.tHzBar!.value = lensTextures.tHzBar
  m.uniforms.tUi!.value = lensTextures.tUi
}

/**
 * loadScopeLensBitmaps reads the lens bitmaps from the weapon library at `base` (its index and fx-*
 * files) and gives them to every lens material, now and later. A texture swap keeps the program.
 */
export function loadScopeLensBitmaps(base: string): void {
  if (lensField?.base === base) return
  lensField?.field.dispose()
  const field = new IndexField(base, parseScopeLens)
  lensField = { base, field }
  void field.read().then((b) => {
    if (!b || lensField?.field !== field) return
    const load = (t: LensTexture) => {
      const tex = libraryTexture(`${base}/${t.file}`, (err) => console.warn('replay 3D: scope lens bitmap unavailable', t.file, err))
      tex.flipY = false
      tex.colorSpace = t.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping
      return tex
    }
    lensTextures = { tScan: load(b.scan), tHzBar: load(b.hzBar), tUi: load(b.ui) }
    for (const m of lensMaterials) applyLensTextures(m)
  })
}

/**
 * The lens's state for the lead to read in the app (`window.__it3dScopeLens`): the lens UV range of
 * the last rig built, the render frame it last drew in, and whether that draw had depth, the CVW
 * mask and the exported bitmaps.
 */
const debug: { overlays: number; uv: [number, number, number, number] | null; drawnFrame: number; depthOk: boolean; depthSize: [number, number] | null; cvwOk: boolean; textures: boolean; exposure: [number, number] | null } =
  { overlays: 0, uv: null, drawnFrame: -1, depthOk: false, depthSize: null, cvwOk: false, textures: false, exposure: null }
if (typeof window !== 'undefined') (window as unknown as { __it3dScopeLens?: typeof debug }).__it3dScopeLens = debug

/** uvRange: [uMin, uMax, vMin, vMax] of the vertices `geometry`'s indices use (its first UV set). */
function uvRange(geometry: THREE.BufferGeometry): [number, number, number, number] | null {
  const uv = geometry.getAttribute('uv')
  if (!uv) return null
  const r: [number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity]
  const index = geometry.getIndex()
  const n = index ? index.count : uv.count
  for (let i = 0; i < n; i++) {
    const k = index ? index.getX(i) : i
    const u = uv.getX(k), v = uv.getY(k)
    if (u < r[0]) r[0] = u
    if (u > r[1]) r[1] = u
    if (v < r[2]) r[2] = v
    if (v > r[3]) r[3] = v
  }
  return r
}

/** isScopeLens: a mesh drawn with the S7's lens material. */
export function isScopeLens(o: THREE.Object3D): o is THREE.Mesh {
  if (!(o instanceof THREE.Mesh) || o.userData.scopeLens) return false
  const ms = Array.isArray(o.material) ? o.material : [o.material]
  return ms.some((m) => m?.name === SCOPE_LENS_MATERIAL)
}

/**
 * buildScopeLens doubles every lens mesh under `root` (a weapon or a first-person rig, at load) with
 * the lens overlay and returns the overlays (none on a weapon without the lens). Each overlay takes
 * the scene copy with depth before it draws, so the page copies depth only while a lens draws.
 */
export function buildScopeLens(root: THREE.Object3D): THREE.Mesh[] {
  const sources: THREE.Mesh[] = []
  root.traverse((o) => { if (isScopeLens(o)) sources.push(o) })
  if (!sources.length) return []
  const grab = sceneGrab()
  grab.wantDepth++
  const material = scopeLensMaterial()
  lensMaterials.add(material)
  applyLensTextures(material)
  const u = material.uniforms
  const out: THREE.Mesh[] = []
  for (const src of sources) {
    // The bake's own lens material is a glass stand-in (BLEND, base color 0.6 0.8 1 at 0.25, `vitre`),
    // drawn after the opaque overlay and over it; the game draws shader a559fa52 there instead.
    for (const m of Array.isArray(src.material) ? src.material : [src.material]) if (m.name === SCOPE_LENS_MATERIAL) m.visible = false
    debug.uv = uvRange(src.geometry)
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
    mesh.userData.scopeLens = true
    mesh.userData.noOutline = true
    mesh.renderOrder = SCOPE_LENS_ORDER
    mesh.onBeforeRender = (renderer, _scene, camera) => {
      grab.copy(renderer)
      const cam = camera as THREE.PerspectiveCamera
      const depth = cam.isPerspectiveCamera ? grab.depth : null
      u.depthOk!.value = depth ? 1 : 0
      if (depth) u.tDepth!.value = depth
      const mask = depth ? renderCvwMask(renderer, cam) : null
      u.cvwOk!.value = mask ? 1 : 0
      if (mask) u.tCvwDepth!.value = mask
      // The game's pvExposure as a value (`viewPvExposure`, 2^E of its clamped metering law). In the
      // game it is the frame's one exposure, applied in every material and never again in the post
      // (Library exposure-consumer.md section 3, shade-lift.md), so the lens gets the same multiplier as
      // every lit surface. Onyx applies its surfaces' exposure in the output pass instead, as the
      // view's `toneMappingExposure` = pvExposure x 2^UNIT_OFFSET (`AutoExposure3d.stepFrame` against
      // `.pvExposure`). The in-shader term is therefore divided by pvExposure (not by the view): it
      // keeps only the lerp toward pvAltExposure, and the output pass gives the lens the view's
      // exposure, UNIT_OFFSET included, as it gives every surface. pvAltExposure = 2^A, A = H + (E -
      // H) w (alt-exposure.md, CONFIRMED); with no override record H and w go to 1.0 and A = E
      // (led-wall.md section 1a), so it equals pvExposure here; the records are not decoded.
      // Without a game exposure (level exposure off), the view's own stands in and the term is 1.
      const view = renderer.toneMappingExposure > 0 ? renderer.toneMappingExposure : 1
      const pv = Number.isFinite(viewPvExposure.value) && viewPvExposure.value > 0 ? viewPvExposure.value : view
      u.pvExposure!.value = pv
      u.pvAltExposure!.value = pv
      u.viewExposure!.value = pv
      debug.exposure = [pv, view]
      debug.drawnFrame = renderer.info.render.frame
      debug.depthOk = depth !== null
      debug.depthSize = depth ? [depth.image.width, depth.image.height] : null
      debug.cvwOk = mask !== null
      debug.textures = lensTextures !== null
      u.cameraNear!.value = cam.near
      u.cameraFar!.value = cam.far
      u.uTime!.value = performance.now() / 1000
    }
    out.push(mesh)
    debug.overlays++
  }
  // The CVW mask's programs, made at load: two proxies (skinned and not) drawn with the mask's
  // material, hidden, in the rig, so the warm-up links them before the mask first draws.
  // Its own instance (the rig's release disposes what it holds); three shares the program by key.
  const warm = cvwWarmMaterial()
  const skinnedSrc = sources.find((s): s is THREE.SkinnedMesh => s instanceof THREE.SkinnedMesh)
  if (skinnedSrc) {
    const proxy = new THREE.SkinnedMesh(skinnedSrc.geometry, warm)
    skinnedSrc.parent!.add(proxy)
    proxy.bind(skinnedSrc.skeleton, skinnedSrc.bindMatrix)
    out.push(markProxy(proxy))
  }
  const plain = new THREE.Mesh(sources[0]!.geometry, warm)
  sources[0]!.add(plain)
  out.push(markProxy(plain))
  return out
}

function markProxy(m: THREE.Mesh): THREE.Mesh {
  m.userData.scopeLens = true
  m.userData.noOutline = true
  m.frustumCulled = false
  return m
}

/**
 * The CVW mask (INFERRED stand-in for the game's object-part mask bit 3, which object shaders set on
 * character render models and never on level geometry): the depth of the other players' bodies and
 * armor (`setScopeLensSubjects`), drawn flat in the lens crop's own view (the camera narrowed to
 * 0.43..0.57 by a view offset) into a small target, once a render, only while a lens draws (from its
 * onBeforeRender, a nested render as three's Reflector does). Held weapons and vehicles are left
 * out: whether they carry the bit is unknown.
 */
const CVW_SIZE = 256
const cvwOverride = new THREE.MeshBasicMaterial({ colorWrite: false, fog: false, toneMapped: false })
/** The same program, hidden (material.visible false keeps it in the warm-up's traversal, drawing nothing). */
function cvwWarmMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ colorWrite: false, fog: false, toneMapped: false })
  m.visible = false
  return m
}
/** A new scene for the mask: its children are this frame's players, their world matrices already current. */
function maskScene(): THREE.Scene {
  const scene = new THREE.Scene()
  scene.matrixWorldAutoUpdate = false
  return scene
}
let cvwScene = maskScene()
const cvwCam = new THREE.PerspectiveCamera()
cvwCam.matrixWorldAutoUpdate = false
let cvwTarget: THREE.WebGLRenderTarget | null = null
let cvwFrame = -1
const nobody = (): readonly THREE.Object3D[] => []
let cvwSubjects = nobody

/**
 * setScopeLensSubjects names the roots the CVW mask draws (the players' Spartan copies); null when the match is over.
 * three keeps what a scene last drew with that scene, so the mask gets a new one: the old one held the earlier match's
 * players, armor and all.
 */
export function setScopeLensSubjects(roots: (() => readonly THREE.Object3D[]) | null): void {
  cvwSubjects = roots ?? nobody
  cvwScene = maskScene()
}

function shown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false
  return true
}

function renderCvwMask(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera): THREE.DepthTexture | null {
  if (!camera.isPerspectiveCamera) return null
  if (renderer.info.render.frame === cvwFrame) return cvwTarget?.depthTexture ?? null
  const roots = cvwSubjects().filter(shown)
  if (!roots.length) return null
  if (!cvwTarget) {
    cvwTarget = new THREE.WebGLRenderTarget(CVW_SIZE, CVW_SIZE, { depthBuffer: true, depthTexture: new THREE.DepthTexture(CVW_SIZE, CVW_SIZE), generateMipmaps: false })
  }
  const target = renderer.getRenderTarget()
  const face = renderer.getActiveCubeFace()
  const mip = renderer.getActiveMipmapLevel()
  const shadowAuto = renderer.shadowMap.autoUpdate
  const xr = renderer.xr.enabled
  renderer.shadowMap.autoUpdate = false
  renderer.xr.enabled = false
  cvwCam.copy(camera, false)
  cvwCam.matrixWorldAutoUpdate = false
  cvwCam.matrixWorld.copy(camera.matrixWorld)
  cvwCam.matrixWorldInverse.copy(camera.matrixWorldInverse)
  const fh = 1000
  const fw = fh * camera.aspect
  const [x0, y0] = SCOPE_LENS.screenMin
  const [x1, y1] = SCOPE_LENS.screenMax
  // The view offset counts down from the top, as the game's window uv does.
  cvwCam.setViewOffset(fw, fh, fw * x0, fh * y0, fw * (x1 - x0), fh * (y1 - y0))
  cvwCam.layers.enableAll()
  // The players' roots as the mask scene's children, without reparenting them (their world
  // matrices are this frame's; the scene does not update them).
  cvwScene.children = roots as THREE.Object3D[]
  forgetShown(cvwScene)
  cvwScene.overrideMaterial = cvwOverride
  try {
    renderer.setRenderTarget(cvwTarget)
    renderer.clear(true, true, false)
    renderer.render(cvwScene, cvwCam)
  } finally {
    cvwScene.children = []
    renderer.setRenderTarget(target, face, mip)
    renderer.shadowMap.autoUpdate = shadowAuto
    renderer.xr.enabled = xr
  }
  cvwFrame = renderer.info.render.frame
  return cvwTarget.depthTexture
}

/** releaseScopeLens frees the overlays `buildScopeLens` made. */
export function releaseScopeLens(overlays: readonly THREE.Mesh[]): void {
  if (!overlays.length) return
  sceneGrab().wantDepth = Math.max(0, sceneGrab().wantDepth - 1)
  const materials = new Set<THREE.Material>()
  for (const o of overlays) { o.removeFromParent(); materials.add(o.material as THREE.Material) }
  for (const m of materials) { lensMaterials.delete(m as THREE.ShaderMaterial); m.dispose() }
}
