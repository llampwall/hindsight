// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * energyField3d.ts — THE ENERGY FIELDS OF A WEAPON (the Energy Sword's blade).
 *
 * The blade's materials (`mat_e134dc33`, `mat_ef3c315a`, shader 1273268522) are alpha blended
 * (`extras.melange` 3) and carry no texture: the game draws them with an energy shader whose
 * parameters neither the reader nor Ekur's export reads (no textures, shader type Unknown). The
 * library writes them untextured and translucent, which `darkMetalFallback` used to turn into
 * opaque dark glass: a slate-gray blade. They are not glass (no `extras.vitre`), so they are drawn
 * as a self-lit additive field instead.
 *
 * The field's color is the weapon's own: the emissive swatch of its painted materials (the
 * sword's default style lights its hilt with intention 46ec02bd, blue, emission 16), at that
 * swatch's emission, through the field's alpha. Before the weapon is painted (or with no coating
 * table) the field keeps the tint the GLB wrote, at `ENERGY_INTENSITY`.
 *
 * A blade whose GLB carries the game's real Hologram material (`extras.hologram`,
 * `himap/hologram.go`, ported from infinite-library e3eca56d) is drawn by the real pixel program
 * instead of the flat fill above: `createHologramMaterial`/`drawHolograms`, a port of
 * infinite-library `viewer3d.js` HOLOGRAM_FRAGMENT. `energize`'s flat fill stays the fallback for
 * an energy field whose GLB carries no such extras (any future one The Library has not yet
 * decoded, or a build from before schema 50).
 */
import * as THREE from 'three'

import type { Coat } from './armorCoat3d'
import { ZONES } from './armorCoating3d'
import { VEC4_PER_SLOT } from './armorMaterial3d'
import { cloneMaterial } from './cloneMaterial3d'
import { sharedResource } from './sharedResources3d'

/** The alpha blend mode the reader writes as `extras.melange` (`himap.MelangeAlpha`). */
const MELANGE_ALPHA = 3
/** The field's emission before the weapon's emissive swatch is known (a rendering choice). */
export const ENERGY_INTENSITY = 4

/** The emissive color of a weapon's paint and its emission (`energyTintOf`). */
export interface EnergyTint {
  color: [number, number, number]
  intensity: number
}

/**
 * isEnergyField: an untextured, alpha-blended material that is not glass and not a painted
 * (raw-masked) surface.
 */
export function isEnergyField(m: THREE.Material): m is THREE.MeshStandardMaterial {
  return m instanceof THREE.MeshStandardMaterial && !m.map && !m.emissiveMap && m.transparent &&
    m.userData.melange === MELANGE_ALPHA && !m.userData.vitre && !m.userData.surfaceBrute
}

/** isEnergized: a material `energize` has prepared. */
export function isEnergized(m: THREE.Material): m is THREE.MeshStandardMaterial {
  return m instanceof THREE.MeshStandardMaterial && !!m.userData.energy
}

/**
 * energize draws the energy field `m` as a self-lit additive field of its GLB tint; true when it
 * changed `m` (once: an energized material is left as it is).
 */
export function energize(m: THREE.Material): boolean {
  if (!isEnergyField(m) || m.userData.energy) return false
  m.userData.energy = true
  m.emissive.copy(m.color)
  m.emissiveIntensity = ENERGY_INTENSITY
  m.color.setRGB(0, 0, 0)
  m.metalness = 0
  m.roughness = 1
  m.blending = THREE.AdditiveBlending
  m.depthWrite = false
  m.needsUpdate = true
  return true
}

/**
 * energyTintOf: the brightest emissive swatch among the paints of `coat` whose material passes
 * `filter` (lit zones only); null when none glows.
 */
export function energyTintOf(coat: Coat, filter: (m: THREE.Material) => boolean = () => true): EnergyTint | null {
  let best: EnergyTint | null = null
  for (const [m, p] of coat) {
    if (!filter(m)) continue
    const data = p.paint.data
    for (let k = 0; k < ZONES; k++) {
      const o = k * VEC4_PER_SLOT * 4
      const emission = data[o + 7]
      if (data[o] !== 1 || !(emission > 0) || (best && emission <= best.intensity)) continue
      best = { color: [data[o + 4], data[o + 5], data[o + 6]], intensity: emission }
    }
  }
  return best
}

/** energyCopy: a copy of the energized material `m` lit in the weapon's tint. */
export function energyCopy(m: THREE.MeshStandardMaterial, tint: EnergyTint): THREE.MeshStandardMaterial {
  const copy = cloneMaterial(m)
  copy.emissive.setRGB(tint.color[0], tint.color[1], tint.color[2])
  copy.emissiveIntensity = tint.intensity
  return copy
}

// ---- the Hologram material (himap/hologram.go, ported from infinite-library e3eca56d) ----

/**
 * HologramExtras is `extras.hologram` (`himap.hologramExtras`): a blade's textures (glTF texture
 * indices, by role), each one's transform (scale x, y, offset x, y), its scalars by name, the
 * textures clamped to their edge (the rest wrap), the values the game animates with time, its
 * two linear colors, its blend and the per-view exposure stand-in.
 */
export interface HologramExtras {
  textures: Record<string, number>
  srgb?: Record<string, boolean>
  clamp?: Record<string, boolean>
  transforms?: Record<string, [number, number, number, number]>
  values: Record<string, number>
  scrolls?: { target: string; component: number; from: number; to: number; frequency: number }[]
  revealColor?: [number, number, number]
  paletteHue?: [number, number, number]
  additive?: boolean
  exposure?: number
}

/** A loader of a glTF document's own textures by index (`gltf.parser.getDependency`). */
export type HologramTextureLoader = (index: number) => Promise<THREE.Texture | null>

/** HOLOGRAM_ROLES are the Hologram's textures (himap `hologramTextures`), in the shader's uniform names. */
const HOLOGRAM_ROLES = ['uvDistort', 'tex01', 'flowmap', 'flowOffset', 'texAlpha', 'reveal', 'tex02', 'palette'] as const

/** HOLOGRAM_VALUES are the Hologram's scalars and flags the shader reads (himap `hologramValues`, `hologramFlags`); one it lacks reads 0. */
const HOLOGRAM_VALUES = [
  'tex01Dist', 'masterEdges', 'revealEdge', 'flowSpeed', 'alphaDist', 'tex01Speed', 'flowStrength', 'distortSpeed',
  'offsetStrength', 'edge', 'base', 'fade', 'tex02Speed', 'tex02Dist', 'emissive', 'idle', 'tex01Power', 'tex02Power',
  'alphaMultiplier', 'paletteV', 'flipFlowV', 'flipAlphaV',
] as const

/** isHologram: an energy field whose GLB also carries the game's real Hologram material. */
export function isHologram(m: THREE.Material): m is THREE.MeshStandardMaterial {
  return isEnergyField(m) && !!(m.userData as { hologram?: unknown }).hologram
}

/** missingHoloTexture stands in for a texture the blade's GLB does not bind: black, as the game's own default reads. */
const missingHoloTexture = sharedResource(() => {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat)
  tex.needsUpdate = true
  return tex
})

/**
 * hologramExposureMult is the program's day/night mix (himap `HologramExposure`'s own day/night
 * terms): at the per-view exposure `e`, the noon or midnight multiplier, by where `e` falls
 * between their own exposures. Ported from infinite-library viewer3d.js hologramExposureMult.
 */
export function hologramExposureMult(values: Record<string, number> | undefined, e: number): number {
  const v = (n: string): number => (Number.isFinite(values?.[n]) ? (values as Record<string, number>)[n] : 0)
  const sat = (x: number): number => Math.min(Math.max(x, 0), 1)
  const x = sat((e - 0.5) * (2 / 3)) * 2.25 - 1
  const den = v('midnightExposure') - v('noonExposure')
  const s = den !== 0 ? sat((x - v('noonExposure')) / den) : 0
  return v('noonExposureMult') + (v('midnightExposureMult') - v('noonExposureMult')) * s
}

const HOLOGRAM_VERTEX_PARS = `
varying vec2 vHoloUv;`
const HOLOGRAM_VERTEX = `
vHoloUv = uv;`
const HOLOGRAM_FRAGMENT_PARS = `
${HOLOGRAM_ROLES.map((r) => `uniform sampler2D holo_${r};\nuniform vec4 holo_${r}Xf;\nuniform float holo_${r}Signed;`).join('\n')}
${HOLOGRAM_VALUES.map((n) => `uniform float holoV_${n};`).join('\n')}
uniform vec3 holoRevealColor;
uniform vec3 holoPaletteHue;
uniform float holoExposure;
uniform float holoExposureMult;
uniform float holoTime;
varying vec2 vHoloUv;
vec4 holoSample( sampler2D s, vec4 xf, float signedFlag, vec2 uv ) {
  vec4 c = texture2D( s, uv * xf.xy + xf.zw );
  return signedFlag > 0.5 ? max( vec4( -1.0 ), ( c * 255.0 - 128.0 ) / 127.0 ) : c;
}
float holoPow( float x, float p ) {
  return x <= 0.0 ? ( p > 0.0 ? 0.0 : 1.0 ) : pow( x, p );
}
${HOLOGRAM_ROLES.map((r) => `vec4 holo_${r}At( vec2 uv ) { return holoSample( holo_${r}, holo_${r}Xf, holo_${r}Signed, uv ); }`).join('\n')}`
// The program, step by step, ported from infinite-library viewer3d.js HOLOGRAM_FRAGMENT (itself
// read from shdv 4be4892a's DXIL, docs/SOLVED.md "Energy Sword blade" unit 3).
const HOLOGRAM_FRAGMENT = `
vec2 hUv = vHoloUv;
float hDs = holoV_distortSpeed * holoTime;
vec2 hO = hUv - 1.0 + 2.0 * holo_uvDistortAt( hUv + hDs ).xy;
float hPhase = holoV_flowSpeed * holoTime;
float hF0 = fract( hPhase );
float hF1 = fract( hPhase + 0.5 );
float hW = abs( 2.0 * hF0 - 1.0 );
float hVf = holoV_flipFlowV > 0.5 ? 1.0 - hUv.y : hUv.y;
float hVa = holoV_flipAlphaV > 0.5 ? 1.0 - hUv.y : hUv.y;
vec2 hB1 = hUv + holoV_tex01Dist * hO + holoV_tex01Speed * holoTime;
vec2 hB2 = hUv + holoV_tex02Dist * hO + holoV_tex02Speed * holoTime;
vec4 hFl = holo_flowmapAt( vec2( hUv.x, hVf ) );
float hOff = holo_flowOffsetAt( hUv ).x * holoV_offsetStrength;
vec2 hFlow = vec2( 1.0 - hFl.x + hOff, hFl.y + hOff ) * holoV_flowStrength;
vec4 hTa = holo_texAlphaAt( vec2( hUv.x, hVa ) + holoV_alphaDist * hO );
float hEdge = holoV_edge * hTa.x;
float hBase = holoV_base * hTa.z;
float hFade = holoV_fade + holoV_idle;
float hThr = clamp( hTa.w - hFade, 0.0, 1.0 );
float hRu = hUv.x + 0.5 + hThr - clamp( ( hFade + 1.0 ) * 0.5, 0.0, 1.0 );
vec4 hRg = holo_revealAt( vec2( hRu ) );
float hT1 = mix( holo_tex01At( hB1 + hFlow * hF0 ).x, holo_tex01At( hB1 + hFlow * hF1 ).x, hW );
float hHeat = holoV_masterEdges * holo_texAlphaAt( vec2( hUv.x, hVa ) ).x + holoPow( hT1, holoV_tex01Power ) * hEdge;
float hT2 = mix( holo_tex02At( hB2 + hFlow * hF0 ).x, holo_tex02At( hB2 + hFlow * hF1 ).x, hW );
hHeat += holoPow( hT2, holoV_tex02Power ) * hBase;
vec3 hPal = holo_paletteAt( vec2( clamp( hHeat * 0.5, 0.0, 1.0 ), holoV_paletteV ) ).rgb;
float hRs = hRg.x + hRg.z;
float hRr = hRs * hRs * hRs * hRs * hTa.y;
float hReveal = hRr * hThr * holoV_revealEdge;
float hAlpha = clamp( ( hRr + hThr ) * hRg.y * ( hBase + hEdge + hReveal ), 0.0, 1.0 ) * holoExposureMult * holoV_alphaMultiplier;
vec3 hCol = holoV_emissive * holoExposureMult * ( hReveal * holoRevealColor + holoPaletteHue * hPal );
diffuseColor = vec4( hCol * holoExposure, hAlpha );`

/** A Hologram material's uniforms, so a mesh's `onBeforeRender` can advance `holoTime` each frame. */
interface HologramUniforms {
  [key: string]: { value: unknown }
}

// hologramShader adds the Hologram program to a MeshBasicMaterial's shader (onBeforeCompile), in
// place of its `map`. A shader without the chunks it hooks (never a MeshBasicMaterial's) is left
// as it is.
function hologramShader(shader: THREE.WebGLProgramParametersWithUniforms, uniforms: HologramUniforms): void {
  const vs = shader.vertexShader
  const fs = shader.fragmentShader
  if (!vs.includes('#include <common>') || !vs.includes('#include <uv_vertex>')
    || !fs.includes('#include <common>') || !fs.includes('#include <map_fragment>')) return
  Object.assign(shader.uniforms, uniforms)
  shader.vertexShader = vs.replace('#include <common>', `#include <common>${HOLOGRAM_VERTEX_PARS}`)
    .replace('#include <uv_vertex>', `#include <uv_vertex>${HOLOGRAM_VERTEX}`)
  shader.fragmentShader = fs.replace('#include <common>', `#include <common>${HOLOGRAM_FRAGMENT_PARS}`)
    .replace('#include <map_fragment>', HOLOGRAM_FRAGMENT)
}

/**
 * hologramUniforms are the uniforms of a blade's Hologram `h`: every texture the missing stand-in
 * until `loadTexture` (the GLB's own texture index) resolves it, read with the clamping and
 * transform `h` says.
 */
function hologramUniforms(h: HologramExtras, loadTexture: HologramTextureLoader | null): HologramUniforms {
  const exposure = Number.isFinite(h.exposure) ? (h.exposure as number) : 1
  const u: HologramUniforms = {
    holoRevealColor: { value: new THREE.Vector3(...(h.revealColor ?? [0, 0, 0])) },
    holoPaletteHue: { value: new THREE.Vector3(...(h.paletteHue ?? [1, 1, 1])) },
    holoExposure: { value: exposure },
    holoExposureMult: { value: hologramExposureMult(h.values, exposure) },
    holoTime: { value: 0 },
  }
  for (const n of HOLOGRAM_VALUES) u[`holoV_${n}`] = { value: Number.isFinite(h.values?.[n]) ? h.values[n] : 0 }
  for (const r of HOLOGRAM_ROLES) {
    const xf = h.transforms?.[r] ?? [1, 1, 0, 0]
    u[`holo_${r}`] = { value: missingHoloTexture() }
    u[`holo_${r}Xf`] = { value: new THREE.Vector4(...xf) }
    // onyx does not yet carry a per-texture signed (BC5-style -1..1) flag from the reader
    // (himap/hologram.go); every Hologram texture reads unsigned until that gap is closed.
    u[`holo_${r}Signed`] = { value: 0 }
    const index = h.textures?.[r]
    if (!Number.isInteger(index) || !loadTexture) continue
    loadTexture(index).then((tex) => {
      if (!tex) return
      // The GLB's loader keeps one texture per index: a clone carries this role's own reading of it.
      const t = tex.clone()
      t.colorSpace = h.srgb?.[r] ? THREE.SRGBColorSpace : THREE.NoColorSpace
      t.wrapS = t.wrapT = h.clamp?.[r] ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping
      t.needsUpdate = true
      u[`holo_${r}`].value = t
    }).catch(() => {})
  }
  return u
}

/**
 * hologramScroll writes the Hologram's time-animated values (`h.scrolls`: a sawtooth from `from`
 * to `to`, `frequency` times a second, into a value or a component of a texture's transform) at
 * time `t`.
 */
function hologramScroll(uniforms: HologramUniforms, scrolls: HologramExtras['scrolls'], t: number): void {
  for (const s of scrolls ?? []) {
    const v = s.from + (s.to - s.from) * (s.frequency * t - Math.floor(s.frequency * t))
    if (s.component >= 0) {
      const xf = uniforms[`holo_${s.target}Xf`]?.value as THREE.Vector4 | undefined
      xf?.setComponent(s.component, v)
    } else if (uniforms[`holoV_${s.target}`]) {
      uniforms[`holoV_${s.target}`].value = v
    }
  }
}

/**
 * createHologramMaterial: the material a blade's GLB material `source` (`isHologram`) is drawn
 * with: a MeshBasicMaterial (it skins) running the Hologram program on `source`'s hologram, its
 * textures fetched through `loadTexture`. null for a material `isHologram` rejects.
 */
export function createHologramMaterial(source: THREE.Material, loadTexture: HologramTextureLoader | null): THREE.MeshBasicMaterial | null {
  if (!isHologram(source)) return null
  const h = source.userData.hologram as HologramExtras
  const uniforms = hologramUniforms(h, loadTexture)
  const material = new THREE.MeshBasicMaterial({
    map: null, color: 0xffffff, blending: h.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
  })
  material.name = source.name
  material.userData = { ...source.userData, energy: true }
  material.onBeforeCompile = (shader) => hologramShader(shader, uniforms)
  material.customProgramCacheKey = () => 'hologram'
  material.userData.hologramUniforms = uniforms
  material.userData.hologramScrolls = h.scrolls ?? []
  return material
}

/**
 * tickHologram advances a Hologram material's time-driven uniforms (its flow phases, its swirl
 * distortion and its scrolls, `hologramScroll`) to `t` seconds. Called from a mesh's own
 * `onBeforeRender` (`drawHolograms`), so it only runs while the blade is actually drawn.
 */
export function tickHologram(material: THREE.Material, t: number): void {
  const data = material.userData as { hologramUniforms?: HologramUniforms; hologramScrolls?: HologramExtras['scrolls'] }
  if (!data.hologramUniforms) return
  data.hologramUniforms.holoTime.value = t
  hologramScroll(data.hologramUniforms, data.hologramScrolls, t)
}

/**
 * drawHolograms gives every mesh under `root` whose material is a blade's real Hologram material
 * (`isHologram`) its drawn material (`createHologramMaterial`, its textures fetched through
 * `loadTexture`, the GLB's GLTFLoader parser's own `getDependency`), the replaced material
 * disposed, and that mesh's `onBeforeRender` advancing its time (`tickHologram`). Inert (and
 * cheap) on a model with no Hologram material at all.
 */
export function drawHolograms(root: THREE.Object3D, loadTexture: HologramTextureLoader | null): void {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !o.material) return
    let swapped = false
    const swap = (m: THREE.Material): THREE.Material => {
      const hm = createHologramMaterial(m, loadTexture)
      if (!hm) return m
      m.dispose()
      swapped = true
      return hm
    }
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material)
    if (!swapped) return
    // The team outline masks a mesh's whole geometry, which here is the blade's rectangular
    // quads, not the cutout the hologram draws: it traced parallelograms around the sword.
    o.userData.noOutline = true
    o.onBeforeRender = () => {
      const t = performance.now() / 1000
      if (Array.isArray(o.material)) o.material.forEach((m) => tickHologram(m, t))
      else tickHologram(o.material, t)
    }
  })
}
