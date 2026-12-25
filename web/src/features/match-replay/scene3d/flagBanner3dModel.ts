// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * flagBanner3dModel.ts — THE TEAM BANNER A WEAPON ATTACHES TO ITS MODEL (the CTF flag), as the
 * weapon library index describes it (`banners`, written by the server from the flag's per-team
 * effects, `internal/weapons/banners.go`).
 *
 * The game draws the banner as long-lived single particles of the effect attached at a marker of
 * the flag model, one effect per team: a CLOTH quad (alpha blended, anchored at its edge, animated
 * by the cloth emitter) and an EMBLEM quad (additive), the emblem being the layer of the
 * emblem sheet that the team's effect selects. Layer k is the emblem of team k (0 eagle, 1 cobra,
 * 2 hades, ...: the order of the effects' selectors, the order of the game's team ids). A flag of
 * no team (one-flag CTF) has the cloth only. The effects' colors are white constants: the quads
 * keep their images' colors.
 *
 * Model space, glTF axes of the weapon GLB (up = +Y). Pure functions; `flagBanner3d` builds the meshes.
 */

import * as THREE from 'three'
import { emitterFrame, emitterTurn } from './levelEffects3d'
import { bannerDrawsSystem, FLAG_CLOTH_PARTICLE } from './objectiveEffects3dModel'
import { FN_CONSTANT, type IdleSystem } from './weaponIdleEffects3dModel'

export type Vec3 = readonly [number, number, number]

/** One quad of a banner (see `internal/weapons.BannerLayer`). */
export interface BannerLayer {
  files: readonly string[]
  width: number
  height: number
  /** The quad's anchor in its normalized coordinates [-0.5, 0.5] (x along `across`, y up). */
  pivot: readonly [number, number]
  /** The anchor's offset from the marker. */
  offset: Vec3
  /** The direction the quad's width runs along. */
  across: Vec3
  alpha: number
  additive: boolean
}

/** The cloth's sprite sheet. Only the cloth cycles. The emblem's layer is the team selector. */
export interface ClothAnimation {
  file: string
  layers: number
  start: number
  cyclesPerSecond: number
}

/** Every team has the same cloth emitter. Keep the single cloth PNG for older or incomplete libraries. */
export function clothAnimation(idle: unknown, key: string): ClothAnimation | null {
  const effects = (idle as Record<string, unknown> | null | undefined)?.[key]
  if (!Array.isArray(effects) || !bannerDrawsSystem(key, FLAG_CLOTH_PARTICLE)) return null
  for (const effect of effects) {
    if (!Array.isArray(effect?.systems)) continue
    for (const system of effect.systems as IdleSystem[]) {
      if (system?.particle !== FLAG_CLOTH_PARTICLE) continue
      const images = system.render?.textures
      if (!Array.isArray(images)) continue
      const sheet = images.find((t) => t?.name === 'alphaMap')
      if (!sheet || !/^fx-[0-9a-f]{8}\.png$/i.test(sheet.file) || !Number.isInteger(sheet.layers) || sheet.layers < 2) continue
      const count = system.render.constants?.alphaMap_texture_frameCount?.[0]
      if (count !== undefined && count !== sheet.layers) continue
      const props = system.emitter?.properties
      const rate = props?.animationRate
      const start = props?.frameIndex
      if (rate?.type !== FN_CONSTANT || !Number.isFinite(rate.min) || rate.min !== rate.max || rate.min === 0) continue
      if (start?.type !== FN_CONSTANT || !Number.isFinite(start.min) || start.min !== start.max) continue
      return { file: sheet.file, layers: sheet.layers, start: start.min, cyclesPerSecond: rate.min }
    }
  }
  return null
}

/** Same normalized phase and layer rule as prt3Gpu3d and particleDraw3d. Anchor age to film time:
 * a handoff, camera cut, seek or change of playback rate must never restart the flag. */
export function clothLayerAt(sheet: ClothAnimation, seconds: number): number {
  const phase = sheet.start + seconds * sheet.cyclesPerSecond
  return Math.floor((phase - Math.floor(phase)) * sheet.layers)
}

export interface FlagBanner {
  marker: Vec3
  cloth: BannerLayer
  animation: ClothAnimation | null
  emblem: BannerLayer | null
}

export type BannerTable = Readonly<Record<string, FlagBanner>>

/** The model's up axis (glTF +Y), the direction a quad's height runs along. */
export const BANNER_UP: Vec3 = [0, 1, 0]

/** parseBanners reads the table out of an index document; null when the field is absent. */
export function parseBanners(doc: unknown): BannerTable | null {
  const raw = (doc as { banners?: unknown } | null)?.banners
  if (!raw || typeof raw !== 'object') return null
  const idle = (doc as { idle_effects?: unknown }).idle_effects
  const out: Record<string, FlagBanner> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const b = value as { marker?: unknown; cloth?: unknown; emblem?: unknown } | null
    const marker = bannerSystemMarker(idle, key) ?? vec3(b?.marker)
    const frame = bannerSystemFrame(idle, key)
    const cloth = turnLayer(layerOf(b?.cloth), frame)
    if (!marker || !cloth || cloth.files.length !== 1) continue
    out[key] = { marker, cloth, animation: clothAnimation(idle, key), emblem: turnLayer(layerOf(b?.emblem), frame) }
  }
  return out
}

/**
 * bannerSystemFrame — the rotation of the cloth system's emitter frame in the model (GLB axes): its
 * location marker's rotation times the emitter's own turn (`emitterTurn`, the relative yaw), the
 * chain the particle pools draw every other flag system with (`weaponIdleEffects3d`, `emitterFrame`).
 * The server's `across` (Halo +Y) and `offset` are in that frame: style 10's quad side is the
 * emitter's Y (particleDraw3d `localFacingOf`), and the emblem's offset (0.175 along Halo +Y) puts it
 * at the cloth's middle only on that axis (INFERRED: the emblem system shares the cloth's frame).
 * On the flag (weap 2a392328): marker 6bcc95e3 (0, 1, 0, 0) times yaw -pi/2 is +90 degrees about up,
 * which carries the across from GLB -Z to -X. null when the index lacks the system or its rotation.
 */
export function bannerSystemFrame(idle: unknown, key: string): THREE.Quaternion | null {
  const effects = (idle as Record<string, unknown> | null | undefined)?.[key]
  if (!Array.isArray(effects)) return null
  for (const e of effects as { systems?: unknown; markerRotations?: Record<string, unknown> }[]) {
    if (!Array.isArray(e?.systems)) continue
    for (const s of e.systems as IdleSystem[]) {
      if (typeof s?.particle !== 'string' || typeof s.location !== 'string' || !bannerDrawsSystem(key, s.particle)) continue
      const rots = e.markerRotations?.[s.location]
      const r = Array.isArray(rots) ? rots[0] : null
      if (!Array.isArray(r) || r.length !== 4 || !r.every((x) => typeof x === 'number')) return null
      const q = new THREE.Quaternion(r[0], r[1], r[2], r[3]).normalize()
      const turn = s.emitter ? emitterTurn(s) : null
      if (!turn) return q
      const m = emitterFrame(new THREE.Matrix4().makeRotationFromQuaternion(q), turn, new THREE.Matrix4())
      return new THREE.Quaternion().setFromRotationMatrix(m)
    }
  }
  return null
}

/** turnLayer — a layer with its across and offset carried from the emitter frame into the model by `q`. */
export function turnLayer(layer: BannerLayer | null, q: THREE.Quaternion | null): BannerLayer | null {
  if (!layer || !q) return layer
  const turn = (v: Vec3): Vec3 => {
    const t = new THREE.Vector3(...v).applyQuaternion(q)
    return [round6(t.x), round6(t.y), round6(t.z)]
  }
  return { ...layer, across: turn(layer.across), offset: turn(layer.offset) }
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6 + 0
}

/**
 * bannerSystemMarker — where the banner's particles are emitted on weapon `key`: the marker of the
 * LOCATION of the cloth's own system (`bannerDrawsSystem`) in the index's `idle_effects`, GLB axes.
 * The server's `marker` field is the effect's ATTACHMENT marker (`internal/weapons/banners.go`), but
 * an effect's systems are emitted at their own location: on the flag (weap 2a392328) every system,
 * the cloth 89299b6f included, sits at location 6bcc95e3 (y 0.4068), not at the attachment f6738069
 * (y 0.554, near the pole's top 0.582). At the attachment, the cloth (0.28 tall, anchored 0.05 below
 * its middle) stood with its middle at the pole's top; at its location it spans y 0.28 to 0.56, hung
 * from below the top. CONFIRMED from the index (`idle_effects['2a392328']`). null when the index
 * carries no such system (older data): the caller keeps the attachment marker.
 */
export function bannerSystemMarker(idle: unknown, key: string): Vec3 | null {
  const effects = (idle as Record<string, unknown> | null | undefined)?.[key]
  if (!Array.isArray(effects)) return null
  for (const e of effects as { systems?: unknown; markers?: Record<string, unknown> }[]) {
    if (!Array.isArray(e?.systems)) continue
    for (const s of e.systems as { particle?: unknown; location?: unknown }[]) {
      if (typeof s?.particle !== 'string' || typeof s.location !== 'string' || !bannerDrawsSystem(key, s.particle)) continue
      const at = e.markers?.[s.location]
      const first = Array.isArray(at) ? vec3(at[0]) : null
      if (first) return first
    }
  }
  return null
}

function vec3(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number') ? [v[0], v[1], v[2]] : null
}

function layerOf(v: unknown): BannerLayer | null {
  const l = v as Partial<Record<keyof BannerLayer, unknown>> | null | undefined
  const offset = vec3(l?.offset)
  const across = vec3(l?.across)
  const pivot = l?.pivot
  if (!l || !offset || !across || !Array.isArray(pivot) || pivot.length !== 2) return null
  if (typeof l.width !== 'number' || typeof l.height !== 'number' || l.width <= 0 || l.height <= 0) return null
  if (typeof l.alpha !== 'number') return null
  if (!Array.isArray(l.files) || !l.files.every((f) => typeof f === 'string')) return null
  return {
    files: l.files as string[],
    width: l.width,
    height: l.height,
    pivot: [Number(pivot[0]), Number(pivot[1])],
    offset,
    across,
    alpha: l.alpha,
    additive: l.additive === true,
  }
}

/**
 * quadCenter — the center of a layer's quad: its anchor (marker plus offset) moved by -pivot.x of
 * the width along `across` and +pivot.y of the height up. The pivot is the system's emitter center
 * offset (cx, cy), and this is the rect the engine rebuilds from it, x = -(cx + 0.5) w,
 * y = 2 cy - 1 on a quad 2 high (exe 0x14082ffe8, CONFIRMED; particleDraw3d `uploadedSpriteRect`),
 * which also places the cloth's glow systems (same offset): the cloth (-0.475, -0.05) extends 0.475 of
 * its width out along `across` and sits 0.05 of its height BELOW its anchor (it sat as far above until
 * 2026-12-10, a sign the glows did not share).
 */
export function quadCenter(marker: Vec3, layer: BannerLayer): Vec3 {
  const out = [0, 0, 0] as [number, number, number]
  for (let i = 0; i < 3; i++) {
    out[i] = marker[i] + layer.offset[i] - layer.pivot[0] * layer.width * layer.across[i] + layer.pivot[1] * layer.height * BANNER_UP[i]
  }
  return out
}

/** emblemFileOf — the emblem image of team `team`, null for a flag of no team or a team the sheet lacks. */
export function emblemFileOf(layer: BannerLayer | null, team: number | null): string | null {
  if (!layer || team === null || !Number.isInteger(team) || team < 0 || team >= layer.files.length) return null
  return layer.files[team]
}
