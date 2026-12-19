// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shroudMaterial3d.ts — THE SHROUD SCREEN'S DEPLOYED BUBBLE MATERIAL, read from the weapon library
 * index's `shroud` field (Go `weapons.ShroudMaterial`, `internal/weapons/shroud.go`). Decoded in
 * the infinite-library repo's docs\research\shroud-screen.md (sections 2, 3; both addenda for
 * the dissolve/formation timing); the shape here is the JSON wire type `shroud.go` writes.
 */
import * as THREE from 'three'

import type { ShotEffect } from './gameShotEffects3d'
import { IndexField, libraryTexture, type FetchJson } from './indexField3d'
import { withRenderedSystems } from './weaponIdleEffects3dModel'

export interface ShroudTexture {
  file: string
  srgb: boolean
}

export interface ShroudTransform {
  scale: [number, number]
  offset: [number, number]
}

/** One of the material's 12 animated function parameters (section 3.2); carried through for
 * inspection, but the client evaluates their known closed forms itself (shroud3d.ts), not this
 * raw shape — see its header for why. */
export interface ShroudFunction {
  target: number
  kind: number
  input: number
  period: number
}

export interface ShroudMaterial {
  material: string
  shader: string

  midMask: ShroudTexture
  midPattern: ShroudTexture
  bgMask: ShroudTexture
  fgMask: ShroudTexture
  fgPattern: ShroudTexture
  midPatternB: ShroudTexture
  fadeTexture: ShroudTexture
  dissolveTexture: ShroudTexture
  dissolveTexture2: ShroudTexture
  linesTexture: ShroudTexture
  linesMaskTexture: ShroudTexture
  worldPosDistTexture: ShroudTexture

  midMaskTransform: ShroudTransform
  midPatternTransform: ShroudTransform
  bgMaskTransform: ShroudTransform
  fgMaskTransform: ShroudTransform
  fgPatternTransform: ShroudTransform
  midPatternBTransform: ShroudTransform
  fadeTextureTransform: ShroudTransform
  dissolveTextureTransform: ShroudTransform
  dissolveTexture2Transform: ShroudTransform
  linesTextureTransform: ShroudTransform
  linesMaskTextureTransform: ShroudTransform
  worldPosDistTextureTransform: ShroudTransform

  acThreshold: number
  useFGSetup: boolean
  bgColor: [number, number, number]
  bgPatternDepth: number
  midPatternDepth: number
  bgMaskPow: number
  bgMaskMult: number
  fgPatternPow: number
  fgPatternMult: number
  midPatternPow: number
  midPatternMult: number
  fgPatternTint: [number, number, number]
  midMaskPow: number
  midMaskMult: number
  midPatternBPow: number
  midPatternBMult: number
  midPatternTint: [number, number, number]
  useMidSetup: boolean
  useBGSetup: boolean
  fgMaskPow: number
  fgMaskMult: number
  fgMaskThreshClip: number
  fgMaskThreshSoftness: number
  fresnelMin: number
  fresnelMax: number
  fresnelAlphaExponent: number
  fresnelIntensity: number
  fresnelColor: [number, number, number]
  alphaEdgeSteepness: number
  alphaEdgePow: number
  fadeColor: [number, number, number]
  fadeColorBG: [number, number, number]
  dissolveStatic: number
  contrast: number
  emissiveColor: [number, number, number]
  emissiveIntensity: number
  emissiveMult: number
  dissolvePow: number
  linesColorBG: [number, number, number]
  linesMaskColorStatic: [number, number, number]
  linesTextMultStatic: number
  linesMaskPow: number
  remapMax: number
  remapMin: number
  pow: number
  worldPositionDistMult: number
  worldEdgePow: number
  edgeIntensityMult: number

  functions: ShroudFunction[]
  dissolveInput: number
  formationSeconds: number
  /**
   * shellEffect: the deploy burst's big hex-panel shell and its bubble-sized companion mesh
   * (Go `weapons.ShroudMaterial.ShellEffect`, `internal/weapons/shroud.go`), read through the
   * weapon library's own shot-effect readers; absent when the Library's readers held nothing
   * drawable (or in an older library). Drawn by `GameShotEffects.drawEffect`
   * (`EquipmentLayer.paintShroud`), not by `shroud3d.ts`'s own bubble shader.
   */
  shellEffect?: ShotEffect
}

/** isShellEffectLike: a loose shape check (the full `ShotEffect` validator lives in gameShotEffects3d.ts; this field is optional and never invalidates the rest of the material). */
function isShellEffectLike(v: unknown): v is ShotEffect {
  return isRecord(v) && typeof v.effect === 'string' && Array.isArray(v.systems) && Array.isArray(v.cameraRange) && typeof v.deathDelay === 'number'
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

function isTexture(v: unknown): v is ShroudTexture {
  return isRecord(v) && typeof v.file === 'string' && typeof v.srgb === 'boolean'
}

function isTransform(v: unknown): v is ShroudTransform {
  return isRecord(v) && Array.isArray(v.scale) && v.scale.length === 2 && Array.isArray(v.offset) && v.offset.length === 2
}

function isVec3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((k) => typeof k === 'number')
}

const TEXTURE_FIELDS = [
  'midMask', 'midPattern', 'bgMask', 'fgMask', 'fgPattern', 'midPatternB', 'fadeTexture',
  'dissolveTexture', 'dissolveTexture2', 'linesTexture', 'linesMaskTexture', 'worldPosDistTexture',
] as const
const TRANSFORM_FIELDS = [
  'midMaskTransform', 'midPatternTransform', 'bgMaskTransform', 'fgMaskTransform', 'fgPatternTransform',
  'midPatternBTransform', 'fadeTextureTransform', 'dissolveTextureTransform', 'dissolveTexture2Transform',
  'linesTextureTransform', 'linesMaskTextureTransform', 'worldPosDistTextureTransform',
] as const
const NUMBER_FIELDS = [
  'acThreshold', 'bgPatternDepth', 'midPatternDepth', 'bgMaskPow', 'bgMaskMult', 'fgPatternPow', 'fgPatternMult',
  'midPatternPow', 'midPatternMult', 'midMaskPow', 'midMaskMult', 'midPatternBPow', 'midPatternBMult',
  'fgMaskPow', 'fgMaskMult', 'fgMaskThreshClip', 'fgMaskThreshSoftness', 'fresnelMin', 'fresnelMax',
  'fresnelAlphaExponent', 'fresnelIntensity', 'alphaEdgeSteepness', 'alphaEdgePow', 'dissolveStatic', 'contrast',
  'emissiveIntensity', 'emissiveMult', 'dissolvePow', 'linesTextMultStatic', 'linesMaskPow', 'remapMax', 'remapMin',
  'pow', 'worldPositionDistMult', 'worldEdgePow', 'edgeIntensityMult', 'dissolveInput', 'formationSeconds',
] as const
const VEC3_FIELDS = [
  'bgColor', 'fgPatternTint', 'midPatternTint', 'fresnelColor', 'fadeColor', 'fadeColorBG',
  'emissiveColor', 'linesColorBG', 'linesMaskColorStatic',
] as const

/** parseShroudMaterial reads `shroud` out of the weapon library index (null: absent or malformed). */
export function parseShroudMaterial(doc: unknown): ShroudMaterial | null {
  if (!isRecord(doc)) return null
  const g = doc.shroud
  if (!isRecord(g) || typeof g.material !== 'string' || typeof g.shader !== 'string') return null
  if (TEXTURE_FIELDS.some((k) => !isTexture(g[k]))) return null
  if (TRANSFORM_FIELDS.some((k) => !isTransform(g[k]))) return null
  if (NUMBER_FIELDS.some((k) => typeof g[k] !== 'number')) return null
  if (VEC3_FIELDS.some((k) => !isVec3(g[k]))) return null
  if (typeof g.useFGSetup !== 'boolean' || typeof g.useMidSetup !== 'boolean' || typeof g.useBGSetup !== 'boolean') return null
  if (!Array.isArray(g.functions)) return null
  const out = g as unknown as ShroudMaterial
  out.shellEffect = isShellEffectLike(g.shellEffect) ? withRenderedSystems(g.shellEffect) : undefined
  return out
}

/** The 9 unique bitmaps, loaded once each, keyed by the slot name (shroudTexture below). */
const TEXTURE_SLOTS = [
  'midMask', 'midPattern', 'bgMask', 'fgMask', 'fgPattern', 'midPatternB', 'fadeTexture',
  'dissolveTexture', 'dissolveTexture2', 'linesTexture', 'linesMaskTexture', 'worldPosDistTexture',
] as const
export type ShroudTextureSlot = (typeof TEXTURE_SLOTS)[number]

/** The material ready to draw: its parameters and its loaded textures by slot. */
export interface ShroudLook {
  mat: ShroudMaterial
  textures: Record<ShroudTextureSlot, THREE.Texture>
}

/**
 * shroudTexture loads one texture from the library folder `base`, sampled as the shader reads it
 * (sRGB-decoded on sample when the bitmap's curve says so, section 2.2); the shader scrolls or
 * tiles every one of them, so all wrap.
 */
function shroudTexture(base: string, t: ShroudTexture, owned: THREE.Texture[]): THREE.Texture {
  const tex = libraryTexture(`${base}/${t.file}`, (err) => {
    console.warn('replay 3D: shroud material texture unavailable', t.file, err)
  })
  tex.flipY = false
  tex.colorSpace = t.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  tex.generateMipmaps = true
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  owned.push(tex)
  return tex
}

/** The library's shroud material and its textures, read and loaded on first use. */
export class ShroudAssets {
  private readonly field: IndexField<ShroudMaterial>
  private readonly base: string
  private readonly textures: THREE.Texture[] = []
  private look: ShroudLook | null = null

  constructor(base: string, fetchJson?: FetchJson) {
    this.base = base
    this.field = new IndexField(base, parseShroudMaterial, fetchJson)
  }

  /** get: the material's look, null until the library's entry is read (or when it has none). */
  get(): ShroudLook | null {
    if (this.look) return this.look
    const mat = this.field.get()
    if (!mat) return null
    const textures = {} as Record<ShroudTextureSlot, THREE.Texture>
    for (const slot of TEXTURE_SLOTS) textures[slot] = shroudTexture(this.base, mat[slot], this.textures)
    this.look = { mat, textures }
    return this.look
  }

  /** read: the material's look once the library's entry is read (null when it has none). */
  async read(): Promise<ShroudLook | null> {
    await this.field.read()
    return this.get()
  }

  dispose(): void {
    this.field.dispose()
    for (const t of this.textures) t.dispose()
    this.textures.length = 0
    this.look = null
  }
}
