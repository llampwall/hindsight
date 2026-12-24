// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * glowAnimation3d.ts — THE MOVING LIGHT of the map's self-lit surfaces: a holographic sign's
 * scrolling picture and flicker, a neon's pulse, a screen's scroll. Weapon models and first-person
 * rigs carry the same extras and are driven the same way (`driveModelGlow`).
 *
 * WHAT IS THE GAME'S. Only what a material's own animated parameters declare, at their rates and
 * amounts: the build reads them (himap `emissif_fonctions.go`) into the GLB's material extras
 * (`emissionAnim`), each a periodic function of time that multiplies the light (`force`: its
 * intensity, amount or opacity), sets one component of its texture's transform (`uv`), or picks
 * its color along a gradient (`couleur`). A GLB without them draws the still light.
 *
 * DETERMINISM. Everything is a pure function of MATCH seconds (`glowStateAt`): the screen and the
 * video export pass the replay's own time, never a wall clock, so the same time draws the same
 * frame. Random waves (noise, jitter, wander, spark) hash the time step and the material.
 *
 * COST. No pass, no shader change, no texture: per frame and per animated material, a few
 * function evaluations and the uniforms three already has (emissive color and intensity, or the
 * basic color, and the texture's uv transform). Off (`setEnabled(false)`), the materials get their
 * still values back once and nothing runs per frame.
 */
import * as THREE from 'three'

import { setMeterGlow } from './emitterMeter3d'
import { emissionLevel } from './lighting'
import { probeParts } from './probes3d'
import { screenClock } from './screenFamily3d'

/** A periodic sub-function: wave(frequence x input + phase), brought into [min, max]. */
export interface GamePeriodic { onde: number; frequence: number; phase: number; min: number; max: number }

/** A game mapping function: min + (max - min) x its first periodic sub-function. */
export interface GameFunction { type: number; plage?: boolean; min: number; max: number; periodiques?: GamePeriodic[] }

/** One animated parameter of a light, as the build writes it (`emissionAnim`). */
export interface GlowAnimSpec {
  cible: 'force' | 'uv' | 'couleur'
  /** uv: 0 scale x, 1 scale y, 2 offset x, 3 offset y (KHR_texture_transform's scale and offset). */
  composante?: number
  /** Seconds per unit of the function's input. */
  periode: number
  fonction: GameFunction
  /** couleur: the gradient's colors, linear RGB. */
  couleurs?: [number, number, number][]
}

/** The user-data key marking a view material the animator drives (its entry's rank). */
const GLOW_ENTRY = 'glowAnimEntry'

/** The game's periodic function type (the only one the build writes). */
const PERIODIC = 3

/** glowMoves: whether the animator drives this material (its own values change every frame). */
export const glowMoves = (material: THREE.Material): boolean => material.userData[GLOW_ENTRY] !== undefined

function fract(x: number): number {
  return x - Math.floor(x)
}

/** hash01: a value in [0, 1) for an integer step and a seed (the same pair, the same value). */
export function hash01(step: number, seed: number): number {
  let h = Math.imul(step | 0, 0x27d4eb2d) ^ Math.imul((seed | 0) + 0x9e3779b9, 0x165667b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/** smoothNoise: a value noise, one random value per unit of x, eased between them. */
function smoothNoise(x: number, seed: number): number {
  const i = Math.floor(x)
  const f = x - i
  const u = f * f * (3 - 2 * f)
  return hash01(i, seed) * (1 - u) + hash01(i + 1, seed) * u
}

/**
 * periodicWave: the game's periodic waves in [0, 1] at x (cycles): one, zero, cosine, diagonal
 * (triangle) wave, slide (sawtooth), noise, jitter, wander, spark. The "variable period" variants
 * (3, 5, 7) are drawn at their fixed period.
 */
export function periodicWave(onde: number, x: number, seed: number): number {
  switch (onde) {
    case 0: return 1
    case 1: return 0
    case 2: case 3: return 0.5 - 0.5 * Math.cos(2 * Math.PI * x)
    case 4: case 5: return 1 - Math.abs(2 * fract(x) - 1)
    case 6: case 7: return fract(x)
    case 8: return smoothNoise(x * 4, seed)
    case 9: return hash01(Math.floor(x * 4), seed)
    case 10: return smoothNoise(x, seed)
    case 11: return hash01(Math.floor(x), seed) > 0.8 ? 1 - fract(x) : 0
    default: return 1
  }
}

/**
 * evalGameFunction: the function's value at `seconds` (input = seconds / period), null when it is
 * not a periodic function with a sub-function. A ranged function (two sub-functions) is drawn on
 * its first, the range input being unknown here (0).
 */
export function evalGameFunction(spec: GlowAnimSpec, seconds: number, seed: number): number | null {
  const f = spec.fonction
  const sub = f.periodiques?.[0]
  if (f.type !== PERIODIC || !sub) return null
  const input = spec.periode > 0 ? seconds / spec.periode : seconds
  const v = sub.min + (sub.max - sub.min) * periodicWave(sub.onde, sub.frequence * input + sub.phase, seed)
  return f.min + (f.max - f.min) * v
}

/** gradientAt: the color at position `p` (clamped to [0, 1]) along `colors`. */
export function gradientAt(colors: readonly [number, number, number][], p: number): [number, number, number] {
  if (colors.length === 1) return [...colors[0]]
  const x = Math.min(1, Math.max(0, p)) * (colors.length - 1)
  const i = Math.min(colors.length - 2, Math.floor(x))
  const u = x - i
  const a = colors[i]
  const b = colors[i + 1]
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]
}

/** The animated state of a light at an instant: a force factor, its color (null: still), its uv transform. */
export interface GlowState {
  force: number
  color: [number, number, number] | null
  /** scale x, scale y, offset x, offset y. */
  uv: [number, number, number, number]
}

/** glowStateAt: the state of a light whose still uv transform is `uv`, at match `seconds`. Pure. */
export function glowStateAt(specs: readonly GlowAnimSpec[], uv: readonly [number, number, number, number], seconds: number, seed: number): GlowState {
  const state: GlowState = { force: 1, color: null, uv: [uv[0], uv[1], uv[2], uv[3]] }
  specs.forEach((spec, k) => {
    const v = evalGameFunction(spec, seconds, seed + k * 7919)
    if (v === null) return
    if (spec.cible === 'force') state.force *= Math.max(0, v)
    // The build leaves a zero component out (scale x).
    else if (spec.cible === 'uv' && (spec.composante ?? 0) >= 0 && (spec.composante ?? 0) < 4) state.uv[spec.composante ?? 0] = v
    else if (spec.cible === 'couleur' && spec.couleurs && spec.couleurs.length > 0) state.color = gradientAt(spec.couleurs, v)
  })
  return state
}

/** readGlowAnim: the animated parameters of a material's extras, null without any it can draw. */
export function readGlowAnim(extras: { emissionAnim?: unknown } | undefined): GlowAnimSpec[] | null {
  const list = extras?.emissionAnim
  if (!Array.isArray(list)) return null
  const specs = list.filter((s): s is GlowAnimSpec => !!s && typeof s === 'object' && ['force', 'uv', 'couleur'].includes((s as GlowAnimSpec).cible) && typeof (s as GlowAnimSpec).fonction === 'object')
  return specs.length > 0 ? specs : null
}

/** One material the animator drives: its still light, and how to write a state into it. */
interface Entry {
  material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial
  specs: GlowAnimSpec[]
  seed: number
  /** The game's color (linear) and force, as the GLB carries them. */
  color: THREE.Color
  force: number
  image: boolean
  texture: THREE.Texture | null
  uv: [number, number, number, number]
}

/**
 * GlowAnimator: the animated self-lit materials of a model. `update(seconds)` writes each one's
 * state at that match time, at the game's color x force (`emissionLevel`, what `glowOf` gives a
 * still one); `setEnabled(false)` restores the still light once.
 */
export class GlowAnimator {
  private readonly entries: Entry[] = []
  private enabled = true
  private readonly scratch = new THREE.Color()
  private readonly tint = new THREE.Color()
  /** How many entries are the model's own (`add`, at load time), set once loading is done: `resetCopies` drops only what `adoptCopies` added after it. */
  private baseCount: number | null = null

  get size(): number {
    return this.entries.length
  }

  /**
   * add registers a view material drawing the light of `source` (the GLB's material) with the
   * game's animated parameters `specs`. A texture whose uv moves gets its own copy (the GLB's may
   * be shared), sharing the image. A light without a uv function leaves its texture's transform
   * alone: a weapon's ammo counter (`ammoCounter3d`) moves that one itself.
   */
  add(material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial, source: THREE.MeshStandardMaterial, specs: GlowAnimSpec[], image: boolean, seed: number): void {
    if (this.entries.some((e) => e.material === material)) return
    // The light's picture: an additive material's map, a lit one's emissive map.
    const basic = material instanceof THREE.MeshBasicMaterial
    let texture = specs.some((s) => s.cible === 'uv') ? (basic ? material.map : (material as THREE.MeshStandardMaterial).emissiveMap) : null
    if (texture) {
      texture = texture.clone()
      if (basic) material.map = texture
      else (material as THREE.MeshStandardMaterial).emissiveMap = texture
    }
    const uv: [number, number, number, number] = texture ? [texture.repeat.x, texture.repeat.y, texture.offset.x, texture.offset.y] : [1, 1, 0, 0]
    // The mark a probe's copy of the material keeps (`adoptCopies`).
    material.userData[GLOW_ENTRY] = this.entries.length
    this.entries.push({ material, specs, seed, color: source.emissive.clone(), force: source.emissiveIntensity, image, texture, uv })
  }

  /**
   * adoptCopies drives the copies the lighting made of registered materials (one per environment
   * probe, `assignProbes`) among `meshes`' materials: a copy keeps its original's user data, so its
   * mark. The copy shares its original's texture, whose transform the original's entry already
   * writes.
   */
  adoptCopies(meshes: readonly THREE.Mesh[]): void {
    const known = new Set<THREE.Material>(this.entries.map((e) => e.material))
    for (const mesh of meshes) {
      // A surface split between probes draws its other parts with their own copies.
      for (const m of [mesh.material, ...(probeParts.get(mesh)?.map((p) => p.material) ?? [])].flat()) {
        const k = m.userData[GLOW_ENTRY]
        if (known.has(m) || typeof k !== 'number' || !this.entries[k]) continue
        if (!(m instanceof THREE.MeshStandardMaterial || m instanceof THREE.MeshBasicMaterial)) continue
        known.add(m)
        this.entries.push({ ...this.entries[k], material: m, texture: null })
      }
    }
  }

  /**
   * markBaseline remembers how many entries are the model's own, right after it finishes loading
   * (before any `adoptCopies` call). A model kept in the session cache and reused by a later match
   * is reattached, captured by new environment probes, and re-adopted; without this the previous
   * match's probe-copy entries would never leave, growing `entries` (and the per-frame `update`
   * cost) a little on every reused match.
   */
  markBaseline(): void {
    this.baseCount ??= this.entries.length
  }

  /**
   * resetCopies drops every entry `adoptCopies` added (the previous attach's environment-probe
   * copies), keeping only the model's own (`add`). Call it before capturing new probes on a
   * reattach, so `adoptCopies` starts clean instead of piling on top of stale copies. It leaves
   * each dropped copy's `userData[GLOW_ENTRY]` mark alone: a probe copy SHARES its original's
   * `userData` object (`assignProbes`), so clearing the mark there would also erase it from the
   * model's own base material, the one `adoptCopies` looks it up from on every later reattach.
   */
  resetCopies(): void {
    if (this.baseCount === null) return
    this.entries.length = this.baseCount
  }

  /** update writes every material's state at match `seconds`; nothing while disabled. */
  update(seconds: number): void {
    if (!this.enabled) return
    // The screens' scanline panning reads match time off this shared uniform (screenFamily3d).
    screenClock.value = seconds
    for (const e of this.entries) this.write(e, glowStateAt(e.specs, e.uv, seconds, e.seed))
  }

  /** setEnabled: off, the still light is written back once and `update` does nothing. */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return
    this.enabled = on
    if (!on) for (const e of this.entries) this.write(e, { force: 1, color: null, uv: e.uv })
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  private write(e: Entry, s: GlowState): void {
    const color = s.color ? this.tint.setRGB(s.color[0], s.color[1], s.color[2]) : e.color
    this.scratch.copy(color)
    const level = emissionLevel(e.force * s.force)
    // The drawn light is the game's radiance, so the exposure meter reads it as it is (emitterMeter3d).
    setMeterGlow(e.material, 1)
    if (e.material instanceof THREE.MeshBasicMaterial) e.material.color.copy(this.scratch).multiplyScalar(level)
    else {
      e.material.emissive.copy(this.scratch)
      e.material.emissiveIntensity = level
    }
    if (e.texture) {
      e.texture.repeat.set(s.uv[0], s.uv[1])
      e.texture.offset.set(s.uv[2], s.uv[3])
    }
  }
}

/** emitsLight: a glTF material that carries its own light (an emissive color at a positive strength, `mapModel.emits`). */
function emitsLight(m: THREE.MeshStandardMaterial): boolean {
  return m.emissive.getHex() !== 0 && m.emissiveIntensity > 0
}

/**
 * driveModelGlow gives the self-lit materials of a weapon model or a first-person rig (`root`, as
 * GLTFLoader parsed it) the light a map surface gets: the still light is the game's color x force
 * (`emissionLevel`, the rule `mapModel.glowOf` applies), and a light the game animates
 * (`extras.emissionAnim`) is registered on `animator`, which the model's owner ticks on match time
 * (`ReplayScene3d.animateGlow`). The view draws the GLB's own material, so each material is its
 * own source. Returns how many materials it registered.
 */
export function driveModelGlow(root: THREE.Object3D, animator: GlowAnimator): number {
  const before = animator.size
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!(m instanceof THREE.MeshStandardMaterial) || !emitsLight(m)) continue
      m.emissiveIntensity = emissionLevel(m.emissiveIntensity)
      const extras = m.userData as { emissionAnim?: unknown; emissionImage?: boolean; id?: number }
      const specs = readGlowAnim(extras)
      if (specs) animator.add(m, m, specs, extras.emissionImage === true, extras.id ?? 0)
    }
  })
  return animator.size - before
}
