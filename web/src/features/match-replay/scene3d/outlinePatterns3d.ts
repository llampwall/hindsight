// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * outlinePatterns3d.ts — THE OUTLINE FILL'S PATTERN TEXTURES (`outline3d`).
 *
 * The Outline Service Globals (`osgd 023bc98e`, infinite-library `libtool outline`) carry four pattern
 * textures; the fill kernel (`shbc c6e4eae7`) multiplies its alpha by
 * P = product over i of (1 + fillInfluence_i x (sample_i.r - 1)), each sampled in screen space at
 * uv_i = (pixel + screenPos) x scale_i / bitmapSize_i + velocity_i / bitmapSize_i x time (Resolution
 * Scaling 1 on every slot, so no 1920/width term), LOD 0, `time` repeating every 4 hours. CONFIRMED
 * (exe 0x140559cab..0x140559de4, c6e4eae7 lines 851-880 and %323..%431). The sampler's address mode is
 * INFERRED wrap (the uv leaves 0..1).
 *
 * The bitmaps come from the weapon library (Go `weapons.OutlinePatterns`, schema 127) with their real
 * sizes, read by `loadOutlinePatterns`; until then each slot samples a white texel (P = 1). The
 * samplers are uniforms shared by every mask material, so the swap is no new program; the loads are
 * counted with the index reads (`libraryTexture`), which the load waits for.
 */
import * as THREE from 'three'

import { IndexField, libraryTexture, type FetchJson } from './indexField3d'

/** The four slots, osgd 023bc98e ocPerTextureParams (scale, velocity in texels/s, fill influence). */
export const OUTLINE_PATTERN_SLOTS = [
  { bitmap: '10e083fe', scale: 0.1, velocity: [0, -20], fillInfluence: 0.2 },
  { bitmap: 'e97972df', scale: 1.5, velocity: [0, 0], fillInfluence: 0.2 },
  { bitmap: '10e083fe', scale: 0.4, velocity: [0, -30], fillInfluence: 0.2 },
  { bitmap: '50724b27', scale: 0.2, velocity: [10, -10], fillInfluence: 0.15 },
] as const

/** The game's pattern clock repeats every 4 hours (`TimeRepeatEvery4Hours`), in seconds. */
export const PATTERN_TIME_REPEAT_S = 4 * 3600

/** One exported pattern bitmap (Go `weapons.OutlinePattern`). */
export interface OutlinePatternFile {
  id: string
  file: string
  srgb: boolean
  width: number
  height: number
}

/** parseOutlinePatterns: the library index's `outline_patterns` textures by bitmap id, null without them. */
export function parseOutlinePatterns(doc: unknown): Map<string, OutlinePatternFile> | null {
  const list = (doc as { outline_patterns?: { textures?: unknown } | null } | null)?.outline_patterns?.textures
  if (!Array.isArray(list)) return null
  const out = new Map<string, OutlinePatternFile>()
  for (const t of list as Record<string, unknown>[]) {
    if (typeof t?.id !== 'string' || typeof t.file !== 'string' || typeof t.width !== 'number' || typeof t.height !== 'number') return null
    if (t.width <= 0 || t.height <= 0) return null
    out.set(t.id, { id: t.id, file: t.file, srgb: t.srgb === true, width: t.width, height: t.height })
  }
  return OUTLINE_PATTERN_SLOTS.every((s) => out.has(s.bitmap)) ? out : null
}

function whiteTexel(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.needsUpdate = true
  return t
}

/**
 * The fill's pattern uniforms, shared by every mask material (`outline3d` subjectMaterial):
 * `uPattern0..3` the slots' textures, `uPatScale` the slots' scale / size (vec2 each, packed as
 * (s0.x, s0.y, s1.x, s1.y) in two vec4s), `uPatOffset` the scroll velocity / size x time taken
 * modulo 1 (the wrap makes it the same uv), packed likewise, `uPatInfluence` the fill influences.
 */
export const patternUniforms = {
  uPattern0: { value: whiteTexel() as THREE.Texture },
  uPattern1: { value: whiteTexel() as THREE.Texture },
  uPattern2: { value: whiteTexel() as THREE.Texture },
  uPattern3: { value: whiteTexel() as THREE.Texture },
  uPatScaleA: { value: new THREE.Vector4() },
  uPatScaleB: { value: new THREE.Vector4() },
  uPatOffsetA: { value: new THREE.Vector4() },
  uPatOffsetB: { value: new THREE.Vector4() },
  uPatInfluence: { value: new THREE.Vector4(...OUTLINE_PATTERN_SLOTS.map((s) => s.fillInfluence)) },
}

/** The slots' sizes in texels; 1 x 1 (the white texel) until the library's arrive. */
const sizes: [number, number][] = OUTLINE_PATTERN_SLOTS.map(() => [1, 1])

/** patternScale: slot `i`'s uv scale per pixel (scale / bitmap size). */
export function patternScale(i: number): [number, number] {
  const s = OUTLINE_PATTERN_SLOTS[i]
  return [s.scale / sizes[i][0], s.scale / sizes[i][1]]
}

/** patternOffset: slot `i`'s scroll at game time `t` seconds (velocity / size x t, modulo 1; the clock repeats every 4 h). */
export function patternOffset(i: number, t: number): [number, number] {
  const s = OUTLINE_PATTERN_SLOTS[i]
  const tt = ((t % PATTERN_TIME_REPEAT_S) + PATTERN_TIME_REPEAT_S) % PATTERN_TIME_REPEAT_S
  const fr = (v: number) => v - Math.floor(v)
  return [fr((s.velocity[0] / sizes[i][0]) * tt), fr((s.velocity[1] / sizes[i][1]) * tt)]
}

/** setPatternTime puts the slots' scale and scroll at game time `t` seconds on the shared uniforms. */
export function setPatternTime(t: number): void {
  const u = patternUniforms
  const [a, b, c, d] = [0, 1, 2, 3].map((i) => patternScale(i))
  u.uPatScaleA.value.set(a[0], a[1], b[0], b[1])
  u.uPatScaleB.value.set(c[0], c[1], d[0], d[1])
  const [e, f, g, h] = [0, 1, 2, 3].map((i) => patternOffset(i, t))
  u.uPatOffsetA.value.set(e[0], e[1], f[0], f[1])
  u.uPatOffsetB.value.set(g[0], g[1], h[0], h[1])
}

let patternBase: string | null = null

/**
 * loadOutlinePatterns reads the weapon library's `outline_patterns` (Go `weapons.OutlinePatterns`,
 * schema 127) under `base` and puts its textures and sizes on the shared uniforms.
 */
export function loadOutlinePatterns(base: string, fetchJson?: FetchJson): void {
  if (patternBase === base) return
  patternBase = base
  void new IndexField(base, parseOutlinePatterns, fetchJson).read().then((files) => {
    if (!files || patternBase !== base) return
    const byId = new Map<string, THREE.Texture>()
    OUTLINE_PATTERN_SLOTS.forEach((slot, i) => {
      const f = files.get(slot.bitmap)!
      let tex = byId.get(f.id)
      if (!tex) {
        tex = libraryTexture(`${base}/${f.file}`, (err) => console.warn('replay 3D: outline pattern unavailable', f.file, err))
        // D3D's convention, as the other library textures: v = 0 is the first row.
        tex.flipY = false
        tex.colorSpace = f.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping
        // The kernel samples LOD 0 (SampleLevel): no mipmaps.
        tex.generateMipmaps = false
        tex.minFilter = THREE.LinearFilter
        tex.magFilter = THREE.LinearFilter
        byId.set(f.id, tex)
      }
      const key = `uPattern${i}` as 'uPattern0'
      patternUniforms[key].value = tex
      sizes[i] = [f.width, f.height]
    })
  })
}
