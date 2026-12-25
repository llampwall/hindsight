// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * The lead's per-system fade instrument for one-shot effects (grenade detonations, impacts):
 * `window.__it3dEffectDebug(effectId?)` lists, for each system of the effect drawn last frame, its
 * live particles, the camera distance and every fade factor the draw applies this frame, as numbers.
 *
 * Off until called: the first call arms recording (and answers with no rows); each later call
 * answers the last frame's rows. Recording walks only the particles the system already simulated
 * this frame (no scene traversal), so it stays cheap while armed. `effectId` defaults to the
 * detonation `playOnce` played last (`noteOnceEffect`).
 *
 * The fades, as the particle vertex program applies them (particleDraw3d VERTEX):
 * - nearFade = sat((d x fadeDepth - cutoff) / range), farFade = sat((cutoff - d) / range), from the pool
 *   material's live uNearFar and uFadeDepth (fadeDepthMultiplier, nearFadeDepth3d) (so the `__it3dParticleNearFade` switch shows here;
 *   uNearFar's near cutoff and range already carry the effect scale, nearFarOf), d the particle's
 *   distance plus its camera offset (the shift moves the center along the view ray). The program
 *   uses the view depth of that shifted center, which is at most this distance: off the screen's center
 *   the program's near fade is a little stronger than the one listed.
 * - cameraInput: input 11 the simulation fed the system (`cameraInput`), read by the properties
 *   whose input is 11 (size `in=11`) or whose modifier is 1 (add) or 2 (multiply) with modifier
 *   input 11. A modifier input with modifier 0 (none: libtool prints `mod=11` without the type, e.g.
 *   61b3e97b's smoke alpha) does nothing.
 * - softDepth: always 1. The particle programs here have no soft (depth buffer) fade.
 *
 * `totals`: per system play (effect, system, role, seed) over the armed window, so a 0 in `systems`
 * says whether the system never spawned or already died: the particles born so far (`spawned`, its
 * largest reading), the most alive at once (`peakAlive`), the effect age of the first frame with a
 * particle born (`firstSpawn`), of the last frame with one alive (`lastAlive`) and of the first frame
 * after that with none (`lastDeath`, null while any lives). Frame-quantized: each is a drawn frame's
 * age. Arming clears them; `__it3dEffectDebug(effectId, true)` clears them again.
 *
 * Placed level effects (`LevelEffects3dLayer`) record rows only for the effect named in a call
 * (`effectDebugTarget`), each with a `level` block (levelEffectDebug3d): name it, let a frame draw,
 * then ask again.
 *
 * The held weapons' idle effects (`WeaponIdleEffects3dLayer`, the held Oddball's flames) add an `idle`
 * block (idleEffectDebug3d) to the rows of the effect or particle id named in a call: the id matches a
 * row's `effect` or its system's `particle` (`__it3dEffectDebug('029c944c')` lists only that system).
 */
import type * as THREE from 'three'
import type { IdleSystemDebug } from './idleEffectDebug3d'
import type { LevelSystemDebug } from './levelEffectDebug3d'

/** One system's row (plain numbers only). */
export interface EffectDebugSystem {
  effect: string
  system: number
  role: string
  /** Particles simulated and written this frame. */
  particles: number
  /** The pool's program is linked and its mesh shown (`Pool.ready`). */
  ready: boolean
  /** Camera to the system's anchor, world units (NaN without a camera). */
  distance: number
  /** Input 11 the simulation fed this system. */
  cameraInput: number
  /** [min, max] over the live particles; null without particles or camera. */
  nearFade: [number, number] | null
  farFade: [number, number] | null
  /** [min, max] particle alpha before the fades. */
  alpha: [number, number] | null
  /** The material's live uNearFar (near cutoff, range, far cutoff, range) and uCameraOffset. */
  uNearFar: [number, number, number, number]
  cameraOffset: number
  /** The material's live uFadeDepth (fadeDepthMultiplier, nearFadeDepth3d) the near fade scaled d by; absent where not recorded. */
  fadeDepth?: number
  softDepth: number
  /** The billboard half sides written this frame (pool.bill x, y: anchor scale included): [min x, max x, min y, max y]; absent where not recorded. */
  billHalf?: [number, number, number, number] | null
  /** The anchor frame's scale k the half sides took (the first-person rig's); absent where not recorded. */
  anchorScale?: number
  /** A placed level effect's system (`levelEffectDebug3d`): its path, skip reason, draw state and live particles. */
  level?: LevelSystemDebug
  /** The system's particle id, where the row's source names it (a call naming it matches the row). */
  particle?: string
  /** A held-weapon idle system's draw facts (`idleEffectDebug3d`), for the effect or particle named. */
  idle?: IdleSystemDebug
  /** Which simulation fed the draw: 'cpu' (simulateOnce/simulateSystem, then Pools.write) or 'gpu' (prt3Gpu3d); absent where not recorded. */
  path?: 'cpu' | 'gpu'
  /** The first live particle as the draw gets it (`firstParticleOf`); null without particles, absent where not recorded. */
  first?: EffectDebugParticle | null
  /** A generator's row (`generatorRow`): its index in the effect's generators, kind (particles, trail, contrail, litparticles), shader and name; `system` is -1. */
  generator?: number
  kind?: string
  shader?: string
  name?: string
}

/** One particle's draw inputs (plain numbers): what the vertex and pixel programs are handed for it. */
export interface EffectDebugParticle {
  /** World position (the marker frame applied), GLB axes. */
  pos: [number, number, number]
  /** The particle's size before the billboard's half sides (p.size), and the half sides the quad takes (size x scaleX/scaleY, before the anchor scale and sprite rect). */
  size: number
  half: [number, number]
  /** The frame index sent to the shader (aParams.y), the base sheet's frame count (uFrames.x) and layer count (uLayers.x), and the layer the plain path reads: floor(fract(frame) x frames) clamped to the layers. */
  frame: number
  frames: number
  layers: number
  layer: number
  /** Age (s), lifespan (s) and their ratio; life and fraction null where the particle carries no lifespan. */
  age: number
  life: number | null
  lifeFraction: number | null
  /** Alpha (vertex alpha before the fades). */
  alpha: number
}

type DebugParticle = Readonly<{ x: number; y: number; z: number; alpha: number; size?: number; scaleX?: number; scaleY?: number; frame?: number; age?: number; life?: number }>

/**
 * firstParticleOf: `particles[0]` as the draw gets it, its position through `frame` (world), its flipbook
 * layer from `material`'s uFrames/uLayers (the fragment program's plain `layerAt` read). Debug only:
 * called while the hook is armed.
 */
export function firstParticleOf(particles: readonly DebugParticle[], frame: THREE.Matrix4, material: THREE.ShaderMaterial): EffectDebugParticle | null {
  const p = particles[0]
  if (!p) return null
  const e = frame.elements
  const fr = material.uniforms.uFrames?.value as { x: number } | undefined
  const ly = material.uniforms.uLayers?.value as { x: number } | undefined
  const frames = Math.max(1, fr?.x ?? 1)
  const layers = Math.max(1, ly?.x ?? 1)
  const f = p.frame ?? 0
  const layer = Math.min(layers - 1, Math.max(0, Math.floor((f - Math.floor(f)) * frames)))
  const size = p.size ?? 0
  const life = p.life !== undefined && p.life > 0 ? p.life : null
  const age = p.age ?? 0
  return {
    pos: [e[0] * p.x + e[4] * p.y + e[8] * p.z + e[12], e[1] * p.x + e[5] * p.y + e[9] * p.z + e[13], e[2] * p.x + e[6] * p.y + e[10] * p.z + e[14]],
    size, half: [size * (p.scaleX ?? 1), size * (p.scaleY ?? 1)],
    frame: f, frames, layers, layer, age, life, lifeFraction: life ? age / life : null, alpha: p.alpha,
  }
}

/** billHalfOf: the [min x, max x, min y, max y] of `bill`'s x and y over instances [from, to); null when empty. */
export function billHalfOf(bill: THREE.BufferAttribute | THREE.InstancedBufferAttribute, from: number, to: number): [number, number, number, number] | null {
  if (to <= from) return null
  const r: [number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity]
  for (let i = from; i < to; i++) {
    const x = bill.getX(i)
    const y = bill.getY(i)
    r[0] = Math.min(r[0], x)
    r[1] = Math.max(r[1], x)
    r[2] = Math.min(r[2], y)
    r[3] = Math.max(r[3], y)
  }
  return r
}

/** One system play's totals over the armed window (`noteSystemTotals`). */
export interface EffectDebugTotals {
  effect: string
  system: number
  role: string
  seed: number
  /** Most particles born by any observed age (the dead included). */
  spawned: number
  /** Most particles alive in one frame. */
  peakAlive: number
  /** Effect age (s) of the first frame with a particle born; null: none yet. */
  firstSpawn: number | null
  /** Effect age (s) of the last frame with a particle alive; null: none yet. */
  lastAlive: number | null
  /** Effect age (s) of the first frame after `lastAlive` with none alive; null while any lives. */
  lastDeath: number | null
  /** Frames observed. */
  frames: number
}

export interface EffectDebugAnswer {
  armed: boolean
  effect: string | null
  switches: { nearFade: boolean; cameraOffset: boolean }
  systems: EffectDebugSystem[]
  totals: EffectDebugTotals[]
  /** One line per row (`drawLine`), keyed as `__it3dEffectHide` takes it; absent before arming. */
  lines?: string[]
}

let armed = false
let lastOnce: string | null = null
let target: string | null = null
const sources = new Set<() => readonly EffectDebugSystem[]>()
/** The totals, by `effect:system:role:seed`; bounded so a long armed run stays cheap. */
const totals = new Map<string, EffectDebugTotals>()
const TOTALS_MAX = 512

/**
 * noteSystemTotals folds one frame of a system play into its totals (armed only): `age` the
 * effect's age, `alive` the particles drawn, `spawned` the particles born by `age` (-1: not
 * simulated this frame, the play over or not started).
 */
export function noteSystemTotals(effect: string, system: number, role: string, seed: number, age: number, alive: number, spawned: number): void {
  if (!armed) return
  const key = `${effect}:${system}:${role}:${seed}`
  let t = totals.get(key)
  if (!t) {
    if (totals.size >= TOTALS_MAX) return
    t = { effect, system, role, seed, spawned: 0, peakAlive: 0, firstSpawn: null, lastAlive: null, lastDeath: null, frames: 0 }
    totals.set(key, t)
  }
  t.frames++
  if (spawned > t.spawned) t.spawned = spawned
  if (spawned > 0 && t.firstSpawn === null) t.firstSpawn = age
  if (alive > t.peakAlive) t.peakAlive = alive
  if (alive > 0) {
    if (t.firstSpawn === null) t.firstSpawn = age
    t.lastAlive = age
    t.lastDeath = null
  }
  else if (t.lastAlive !== null && t.lastDeath === null && age > t.lastAlive) t.lastDeath = age
}

/** effectDebugArmed: rows are to be recorded this frame. */
export function effectDebugArmed(): boolean {
  return armed
}

/**
 * effectDebugTarget: the effect id last asked for by name (`__it3dEffectDebug('091b7d6f')`), null
 * before one is or while unarmed. The level effects record rows only for it (a map places hundreds
 * of systems), so their rows show from the frame after the first call that names it.
 */
export function effectDebugTarget(): string | null {
  return armed ? target : null
}

/** noteOnceEffect: `effect` was just played once (a detonation); the hook's default. */
export function noteOnceEffect(effect: string): void {
  if (armed) lastOnce = effect
}

/**
 * effectSystemHidden: the lead's per-system hide switch, `window.__it3dEffectHide`, an array or Set
 * of 'effect:part' strings. A part is a system index (`'61b3e97b:6'`), a generator `g<index>`
 * (`'187ef3ed:g1'`, its trail, contrail or particle generator) or a carrier system `c<index>` of
 * `effect.carriers` (`'61b3e97b:c0'`: every child its particles carry). A listed part of a one-shot
 * effect (detonations, impacts, carried children) is not simulated or written, so it draws
 * nothing: no scene traversal and no new program. So does a listed system of an effect played on a
 * body (the broken shield's hip plasma, `'5f5e948b:6'`). Unset (the default) costs one global read. With
 * the scene on its draw thread the switch is the worker's own global, not the page's.
 */
export function effectSystemHidden(effect: string, system: number | string): boolean {
  const hide = (globalThis as { __it3dEffectHide?: unknown }).__it3dEffectHide
  if (!hide) return false
  const key = `${effect}:${system}`
  if (hide instanceof Set) return hide.has(key)
  return Array.isArray(hide) && hide.includes(key)
}

/**
 * generatorRow: the fade instrument's row for generator `gi` of `effect` (`EffectDebugSystem`, system
 * -1), with `particles` the instances it drew this frame (a strip counts 1 when it played).
 */
export function generatorRow(
  effect: string, gi: number, role: string, gen: Readonly<{ kind: string; shader?: string; name?: string }>, particles: number,
): EffectDebugSystem {
  return {
    effect, system: -1, role, particles, ready: true, distance: NaN, cameraInput: NaN, nearFade: null, farFade: null, alpha: null,
    uNearFar: [0, 0, 0, 0], cameraOffset: 0, softDepth: 1, generator: gi, kind: gen.kind, shader: gen.shader, name: gen.name,
  }
}

/** registerEffectDebug adds a row source (one per effect layer); the answer removes it. */
export function registerEffectDebug(source: () => readonly EffectDebugSystem[]): () => void {
  sources.add(source)
  installHook()
  return () => {
    sources.delete(source)
  }
}

/** sat: clamp to [0, 1]. */
function sat(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/** nearFadeAt: the vertex program's near fade at depth `d` for uNearFar `nf` and uFadeDepth `fadeDepth` (1 when off). */
export function nearFadeAt(d: number, nf: Readonly<{ x: number; y: number }>, fadeDepth = 1): number {
  return nf.y > 0 ? sat((d * fadeDepth - nf.x) / nf.y) : 1
}

/** farFadeAt: the vertex program's far fade at depth `d` for uNearFar `nf` (1 when off). */
export function farFadeAt(d: number, nf: Readonly<{ z: number; w: number }>): number {
  return nf.w > 0 ? sat((nf.z - d) / nf.w) : 1
}

const P = { x: 0, y: 0, z: 0 }

/**
 * systemRow summarizes one system's frame: `particles` in the marker frame `frame` (world space),
 * seen from `camera` (world), drawn by `material`.
 */
export function systemRow(
  effect: string, system: number, role: string, particles: readonly DebugParticle[],
  frame: THREE.Matrix4, camera: THREE.Vector3 | null, distance: number, cameraInput: number, ready: boolean,
  material: THREE.ShaderMaterial, path?: 'cpu' | 'gpu',
): EffectDebugSystem {
  const nf = material.uniforms.uNearFar?.value as THREE.Vector4 | undefined
  const offset = Number(material.uniforms.uCameraOffset?.value ?? 0)
  const fadeDepth = Number(material.uniforms.uFadeDepth?.value ?? 1)
  const u: [number, number, number, number] = nf ? [nf.x, nf.y, nf.z, nf.w] : [0, 0, 0, 0]
  let near: [number, number] | null = null
  let far: [number, number] | null = null
  let alpha: [number, number] | null = null
  const e = frame.elements
  for (const p of particles) {
    alpha = alpha ? [Math.min(alpha[0], p.alpha), Math.max(alpha[1], p.alpha)] : [p.alpha, p.alpha]
    if (!camera || !nf) continue
    P.x = e[0] * p.x + e[4] * p.y + e[8] * p.z + e[12]
    P.y = e[1] * p.x + e[5] * p.y + e[9] * p.z + e[13]
    P.z = e[2] * p.x + e[6] * p.y + e[10] * p.z + e[14]
    const d = Math.hypot(P.x - camera.x, P.y - camera.y, P.z - camera.z) + offset
    const n = nearFadeAt(d, nf, fadeDepth)
    const f = farFadeAt(d, nf)
    near = near ? [Math.min(near[0], n), Math.max(near[1], n)] : [n, n]
    far = far ? [Math.min(far[0], f), Math.max(far[1], f)] : [f, f]
  }
  const row: EffectDebugSystem = { effect, system, role, particles: particles.length, ready, distance, cameraInput, nearFade: near, farFade: far, alpha, uNearFar: u, cameraOffset: offset, fadeDepth, softDepth: 1 }
  if (path) {
    row.path = path
    row.first = firstParticleOf(particles, frame, material)
  }
  return row
}

/** effectDebug answers the hook: arms recording, then lists the last frame's rows of `effectId`. */
export function effectDebug(effectId?: string, resetTotals = false): EffectDebugAnswer {
  const g = globalThis as Record<string, unknown>
  const switches = { nearFade: g.__it3dParticleNearFade !== false, cameraOffset: g.__it3dParticleCameraOffset !== false }
  if (!armed) {
    armed = true
    target = effectId ?? null
    totals.clear()
    return { armed: false, effect: effectId ?? null, switches, systems: [], totals: [] }
  }
  if (effectId) target = effectId
  // '*' lists every row of the frame: every effect a detonation played, its carried children and generators.
  const effect = effectId === '*' ? null : effectId ?? lastOnce
  const systems: EffectDebugSystem[] = []
  for (const source of sources) for (const r of source()) if (!effect || r.effect === effect || r.particle === effect) systems.push({ ...r })
  const sums: EffectDebugTotals[] = []
  for (const t of totals.values()) if (!effect || t.effect === effect) sums.push({ ...t })
  if (resetTotals) totals.clear()
  return { armed: true, effect, switches, systems, totals: sums, lines: systems.map(drawLine) }
}

/**
 * drawLine: one row as the line `__it3dEffectDebug('*').lines` lists, keyed as `__it3dEffectHide`
 * takes it: `61b3e97b:6 9abe1a85 n=10`, `187ef3ed:g1 trail 8e501074 b37bf530 n=1`.
 */
export function drawLine(r: EffectDebugSystem): string {
  const part = r.generator !== undefined ? `g${r.generator}` : String(r.system)
  const what = r.generator !== undefined ? [r.kind, r.shader, r.name].filter(Boolean).join(' ') : r.particle ?? ''
  return `${r.effect}:${part} ${what} n=${r.particles}`.replace(/\s+/g, ' ')
}

/** effectDebugReset: back to unarmed (tests). */
export function effectDebugReset(): void {
  armed = false
  lastOnce = null
  target = null
  totals.clear()
}

declare global {
  interface Window {
    __it3dEffectDebug?: (effectId?: string, resetTotals?: boolean) => EffectDebugAnswer
  }
}

function installHook(): void {
  if (typeof window === 'undefined' || window.__it3dEffectDebug) return
  window.__it3dEffectDebug = (effectId?: string, resetTotals?: boolean) => effectDebug(effectId, resetTotals)
}
