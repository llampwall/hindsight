// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * translocatorShell3d.ts — THE QUANTUM TRANSLOCATOR'S CARRIER SHELL: the active effect's body
 * overlay (effe 86f92e61, efge e55a25f8, shader f8c345aa), drawn over the carrier's own meshes, in
 * the third-person body and on the first-person arms, while the active effect lives
 * (`translocatorLives`). The weapon library's `shot_effects.translocator.activeShell` (Go
 * `weapons.TranslocatorShell`) carries its material by the shader's names and its three textures.
 *
 * THE PASS, from the game's programs (infinite-library docs/research/translocator.md; DXC listings
 * of vertex 8868593c and pixel a855ca20, CONFIRMED):
 *  - vertex: the unit's skinned mesh, pushed along its world normal by extrusionDistanceProperty
 *    (0.0015: only against z-fighting); shieldZOffset adds nothing at 0 (not drawn).
 *  - pixel, in Halo axes (three's (x, y, z) is Halo's (x, -z, y)), t the game time (s):
 *      q    = world position - the emitter's position (TEXCOORD3: the effect's emitter, its
 *             location `replace`, the marker it plays at on the unit: fx_root)
 *      uv_k = projection mode k of q (4 or 5, with the camera's x and y subtracted, as the
 *             listing writes it), or the mesh UV when the texture's projection is off
 *      dist = distort((uvD + distortScroll t) xf.xy + xf.zw).rg
 *      G    = glitchLines((uvG + distortGlitch dist + glitchScroll t) xf.xy + xf.zw).rgb
 *      S    = pow(strobe((uvS + distortStrobe dist + strobeScroll t) xf.xy + xf.zw).rgb strobeColor,
 *             strobeFalloff) strobeBrightness + strobeBase
 *      rgb  = glitchBrightness glitchColor G S effectsBrightness baseColor, alpha 1
 *    added over the scene (blend 9), the exposure term `shieldExposure` (amount 0: the raw value).
 *  - fadeGlitchOnEdge is 0 on this generator: the edge fade is 1 (not drawn otherwise).
 */
import * as THREE from 'three'

import { parseTranslocator, type TranslocatorShot } from './gameShotEffects3d'
import { IndexField, libraryTexture, type FetchJson } from './indexField3d'
import { particleBlendOf } from './particleDraw3d'
import { shieldExposure, type GeneratorProperty } from './shieldGenerator3d'
import { shellDouble, shellSources } from './shellSources3d'
import { parseTranslocatorScreen, SCREEN_TEXTURES, type ScreenTexture, type TranslocatorScreenEntry, type TranslocatorScreenLook } from './translocatorScreen3d'

/** One texture of the shell (Go `weapons.IdleTexture`). */
interface ShellTexture {
  file: string
  srgb: boolean
}

/** The shell's library entry (Go `weapons.TranslocatorShell`). */
export interface TranslocatorShellEntry {
  effect: string
  generator: string
  blend: number
  location?: string
  delay: [number, number]
  duration: [number, number]
  ints: Readonly<Record<string, number>>
  floats: Readonly<Record<string, number[]>>
  properties: Readonly<Record<string, GeneratorProperty>>
  textures: Readonly<Record<string, ShellTexture>>
}

const TEXTURE_ROLES = ['distortTexture', 'glitchLinesTexture', 'strobeTexture'] as const

/** parseTranslocatorShell keeps the entry when its shape holds (its three textures); null otherwise. */
export function parseTranslocatorShell(raw: unknown): TranslocatorShellEntry | null {
  const e = raw as Partial<TranslocatorShellEntry> | null | undefined
  if (!e || typeof e !== 'object' || !e.floats || !e.ints || !e.textures) return null
  if (TEXTURE_ROLES.some((r) => typeof e.textures?.[r]?.file !== 'string')) return null
  return { ...(e as TranslocatorShellEntry), properties: e.properties ?? {} }
}

/** The library's translocator entry, its shell and its screen effect (null without one), as the index field reads them. */
interface TranslocatorField {
  tl: TranslocatorShot
  shell: TranslocatorShellEntry | null
  screen: TranslocatorScreenEntry | null
}

function parseField(doc: unknown): TranslocatorField | null {
  const tl = parseTranslocator((doc as { shot_effects?: { translocator?: unknown } } | null)?.shot_effects?.translocator)
  if (!tl) return null
  const raw = tl as { activeShell?: unknown; activeScreen?: unknown }
  return { tl, shell: parseTranslocatorShell(raw.activeShell), screen: parseTranslocatorScreen(raw.activeScreen) }
}

/** The shell's look: its entry and its textures. */
export interface TranslocatorShellLook {
  entry: TranslocatorShellEntry
  distort: THREE.Texture
  glitch: THREE.Texture
  strobe: THREE.Texture
}

/** One frame's shell on one body: its look, the game time (s) and its emitter (three world axes). */
export interface TranslocatorShellPlay {
  look: TranslocatorShellLook
  gameTime: number
  emitter: THREE.Vector3
}

/** TranslocatorShellAssets — the library's translocator entry and the shell's textures, read on first use. */
export class TranslocatorShellAssets {
  private readonly field: IndexField<TranslocatorField>
  private readonly base: string
  private readonly owned: THREE.Texture[] = []
  private look: TranslocatorShellLook | null | undefined
  private screenLook: TranslocatorScreenLook | null | undefined

  constructor(base: string, fetchJson?: FetchJson) {
    this.base = base
    this.field = new IndexField(base, parseField, fetchJson)
  }

  /** translocator: the library's translocator entry, null until read (or without one). */
  translocator(): TranslocatorShot | null {
    return this.field.get()?.tl ?? null
  }

  /** get: the shell's look, null until the entry is read or when the library carries no shell. */
  get(): TranslocatorShellLook | null {
    if (this.look !== undefined) return this.look
    const f = this.field.get()
    if (!f) return null
    const e = f.shell
    this.look = e
      ? { entry: e, distort: this.texture(e.textures.distortTexture), glitch: this.texture(e.textures.glitchLinesTexture), strobe: this.texture(e.textures.strobeTexture) }
      : null
    return this.look
  }

  /** screen: the screen effect's look (`translocatorScreen3d`), null until read or without one. */
  screen(): TranslocatorScreenLook | null {
    if (this.screenLook !== undefined) return this.screenLook
    const f = this.field.get()
    if (!f) return null
    const e = f.screen
    if (!e) return (this.screenLook = null)
    const textures = {} as Record<(typeof SCREEN_TEXTURES)[number], THREE.Texture>
    for (const name of SCREEN_TEXTURES) textures[name] = this.texture(e.textures[name])
    this.screenLook = { entry: e, textures }
    return this.screenLook
  }

  private texture(t: ShellTexture | ScreenTexture): THREE.Texture {
    const tex = libraryTexture(`${this.base}/${t.file}`, (err) => {
      console.warn('replay 3D: translocator shell texture unavailable', t.file, err)
    })
    // D3D's convention, as the shield's (shieldGenerator3d generatorTexture): v = 0 is the first row.
    tex.flipY = false
    tex.colorSpace = t.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
    tex.generateMipmaps = true
    tex.minFilter = THREE.LinearMipmapLinearFilter
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping
    this.owned.push(tex)
    return tex
  }

  dispose(): void {
    this.field.dispose()
    for (const t of this.owned) t.dispose()
    this.owned.length = 0
    this.look = undefined
    this.screenLook = undefined
  }
}

const VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
uniform float uExtrude;
varying vec3 vWorld;
varying vec2 vUv;
void main() {
  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  vec3 n = normalize(mat3(modelMatrix) * objectNormal);
  vec3 p = wp.xyz + n * uExtrude;
  vWorld = p;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`

const FRAGMENT = /* glsl */ `
uniform sampler2D uDistort;
uniform sampler2D uGlitch;
uniform sampler2D uStrobe;
uniform float uTime;
uniform vec3 uEmitter;
uniform vec4 uDistortXf;
uniform vec4 uGlitchXf;
uniform vec4 uStrobeXf;
uniform vec2 uDistortScroll;
uniform vec2 uGlitchScroll;
uniform vec2 uStrobeScroll;
uniform vec3 uProjection;
uniform float uDistortGlitch;
uniform float uDistortStrobe;
uniform float uGlitchBrightness;
uniform vec3 uGlitchColor;
uniform vec3 uStrobeColor;
uniform float uStrobeFalloff;
uniform float uStrobeBrightness;
uniform float uStrobeBase;
uniform float uEffectsBrightness;
uniform vec3 uBaseColor;
uniform float uExposure;
varying vec3 vWorld;
varying vec2 vUv;
// Projection modes 4 and 5 of a855ca20, q relative to the emitter, the camera's x and y taken off
// before the normalize (as the listing does), Halo axes.
vec2 project(float mode, vec3 q, vec3 cam) {
  if (mode != 4.0 && mode != 5.0) return vUv;
  vec3 d = normalize(vec3(q.x - cam.x, q.y - cam.y, q.z));
  float r = d.x * d.x + d.y * d.y;
  if (mode == 4.0) return vec2(q.z * d.x + q.y * d.y - q.x * d.x * d.z, q.z * d.z + r * q.x);
  return vec2(q.y * d.y - q.x * d.x - q.z * d.x * d.z, q.z * r - q.x * d.z);
}
// The game's pow (exp2(log2(b) * e)): a black base stays 0.
vec3 spow(vec3 b, float e) {
  return vec3(b.x <= 0.0 ? 0.0 : pow(b.x, e), b.y <= 0.0 ? 0.0 : pow(b.y, e), b.z <= 0.0 ? 0.0 : pow(b.z, e));
}
void main() {
  vec3 h = vec3(vWorld.x, -vWorld.z, vWorld.y);
  vec3 cam = vec3(cameraPosition.x, -cameraPosition.z, cameraPosition.y);
  vec3 q = h - uEmitter;
  vec2 dist = texture2D(uDistort, (project(uProjection.x, q, cam) + uDistortScroll * uTime) * uDistortXf.xy + uDistortXf.zw).rg;
  vec3 g = texture2D(uGlitch, (project(uProjection.y, q, cam) + uDistortGlitch * dist + uGlitchScroll * uTime) * uGlitchXf.xy + uGlitchXf.zw).rgb;
  vec3 s = spow(texture2D(uStrobe, (project(uProjection.z, q, cam) + uDistortStrobe * dist + uStrobeScroll * uTime) * uStrobeXf.xy + uStrobeXf.zw).rgb * uStrobeColor, uStrobeFalloff) * uStrobeBrightness + uStrobeBase;
  vec3 rgb = uGlitchBrightness * uGlitchColor * g * s * uEffectsBrightness * uBaseColor;
  gl_FragColor = vec4(rgb * uExposure, 1.0);
}`

/** The pass over one body: its meshes (doubles of the body's meshes, `shellSources3d`) and its material. */
export interface TranslocatorShell {
  /** The doubles, index-aligned with the sources (`shellSources3d`): skinned and rigid. */
  meshes: THREE.Mesh[]
  material: THREE.ShaderMaterial
}

/**
 * makeTranslocatorShell doubles `root`'s meshes (those `keep` accepts; the outline's own doubles
 * excepted, `shellSources3d`) with the shell's pass, hidden.
 */
export function makeTranslocatorShell(root: THREE.Object3D, keep: (m: THREE.Mesh) => boolean = () => true): TranslocatorShell {
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uDistort: { value: null }, uGlitch: { value: null }, uStrobe: { value: null },
      uTime: { value: 0 }, uEmitter: { value: new THREE.Vector3() }, uExtrude: { value: 0 },
      uDistortXf: { value: new THREE.Vector4() }, uGlitchXf: { value: new THREE.Vector4() }, uStrobeXf: { value: new THREE.Vector4() },
      uDistortScroll: { value: new THREE.Vector2() }, uGlitchScroll: { value: new THREE.Vector2() }, uStrobeScroll: { value: new THREE.Vector2() },
      uProjection: { value: new THREE.Vector3() }, uDistortGlitch: { value: 0 }, uDistortStrobe: { value: 0 },
      uGlitchBrightness: { value: 0 }, uGlitchColor: { value: new THREE.Color() }, uStrobeColor: { value: new THREE.Color() },
      uStrobeFalloff: { value: 1 }, uStrobeBrightness: { value: 0 }, uStrobeBase: { value: 0 },
      uEffectsBrightness: { value: 0 }, uBaseColor: { value: new THREE.Color() }, uExposure: { value: 1 },
    },
    transparent: true,
    // The Quantum Translocator carrier shell's own generator (efge e55a25f8, shader f8c345aa) is
    // CONFIRMED rank 9 (add_src_times_srcalpha, SrcAlpha / One, Add; infinite-library SOLVED.md
    // "Carrier shell beam e55a25f8 ... additive (blend 9)"), a fixed value for this one shell, not a
    // per-draw look field, so it is set once here from the table rather than through a new export.
    // Numerically identical to the material's prior AdditiveBlending (One / One): this shader's own
    // fragment always writes alpha 1.0 (gl_FragColor above), so SrcAlpha == One here too.
    blending: THREE.CustomBlending,
    blendEquation: particleBlendOf(9).equation,
    blendSrc: particleBlendOf(9).src,
    blendDst: particleBlendOf(9).dst,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    // Over the armor and the body's other shells (bodyShell3d, shieldEventShell3d carry the same).
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    toneMapped: false,
  })
  material.onBeforeRender = (renderer) => {
    material.uniforms.uExposure.value = shieldExposure(material.userData.exposureAmount ?? 0, renderer.toneMappingExposure)
  }
  const meshes = shellSources(root, keep).map((src) => shellDouble(src, material))
  return { meshes, material }
}

/** releaseTranslocatorShell removes the pass and disposes its material (the geometry is the source's). */
export function releaseTranslocatorShell(shell: TranslocatorShell): void {
  for (const m of shell.meshes) m.removeFromParent()
  shell.material.dispose()
}

const one = (v: readonly number[] | undefined, fallback = 0) => (v && Number.isFinite(v[0]) ? v[0] : fallback)

/** showTranslocatorShell draws `play` on the shell's body, or hides it (null). */
export function showTranslocatorShell(shell: TranslocatorShell, play: TranslocatorShellPlay | null): void {
  const on = play !== null
  for (const m of shell.meshes) m.visible = on
  if (!play) return
  const { entry: e } = play.look
  const f = e.floats
  const u = shell.material.uniforms
  const proj = (enable: string, mode: string) => (e.ints[enable] ? e.ints[mode] ?? -1 : -1)
  const xf = (name: string, out: THREE.Vector4) => out.set(...((f[name]?.length === 4 ? f[name] : [1, 1, 0, 0]) as [number, number, number, number]))
  const v2 = (name: string, out: THREE.Vector2) => out.set(f[name]?.[0] ?? 0, f[name]?.[1] ?? 0)
  const rgb = (name: string, out: THREE.Color) => out.setRGB(f[name]?.[0] ?? 0, f[name]?.[1] ?? 0, f[name]?.[2] ?? 0)
  shell.material.userData.exposureAmount = one(f.exposureAmount)
  u.uDistort.value = play.look.distort
  u.uGlitch.value = play.look.glitch
  u.uStrobe.value = play.look.strobe
  u.uTime.value = play.gameTime
  ;(u.uEmitter.value as THREE.Vector3).set(play.emitter.x, -play.emitter.z, play.emitter.y)
  u.uExtrude.value = e.properties.extrusionDistanceProperty?.constant ?? 0
  xf('distortTexture_texture_transform', u.uDistortXf.value)
  xf('glitchLinesTexture_texture_transform', u.uGlitchXf.value)
  xf('strobeTexture_texture_transform', u.uStrobeXf.value)
  v2('distortScrollSpeed', u.uDistortScroll.value)
  v2('glitchLinesScrollSpeed', u.uGlitchScroll.value)
  v2('strobeScrollSpeed', u.uStrobeScroll.value)
  ;(u.uProjection.value as THREE.Vector3).set(
    proj('enableDistortTextureProjection', 'distortTextureProjection'),
    proj('enableGlitchTextureProjection', 'glitchTextureProjection'),
    proj('enableStrobeTextureProjection', 'strobeTextureProjection'),
  )
  u.uDistortGlitch.value = one(f.distortGlitch)
  u.uDistortStrobe.value = one(f.distortStrobe)
  u.uGlitchBrightness.value = one(f.glitchBrightness)
  rgb('shieldGlitchColor', u.uGlitchColor.value)
  rgb('shieldStrobeColor', u.uStrobeColor.value)
  u.uStrobeFalloff.value = one(f.strobeFalloff, 1)
  u.uStrobeBrightness.value = one(f.strobeBrightness)
  u.uStrobeBase.value = one(f.strobeBase)
  u.uEffectsBrightness.value = one(f.shieldEffectsBrightness)
  rgb('shieldBaseColor', u.uBaseColor.value)
  // The fragment's product (glitch brightness x glitch color x the strobe term x effects
  // brightness x base color) is zero: the pass outputs nothing and is not shown (a pure skip, no
  // look change). The strobe term is zero only with both its brightness and its base at 0.
  const dark = u.uGlitchBrightness.value === 0 || u.uEffectsBrightness.value === 0 ||
    (u.uStrobeBrightness.value === 0 && u.uStrobeBase.value === 0)
  if (dark) for (const m of shell.meshes) m.visible = false
}
