// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * leftHandIk3d.ts — THE LEFT HAND ON THE WEAPON, the game's left-hand IK.
 *
 * The Spartan graph (jmad 6514a7e3) has one IK point that pulls the body's `left_hand` marker onto
 * the primary weapon's `left_hand_spartan` marker, in an IK set the mode tree selects per mode,
 * weapon class and weapon type (the Library's coverage-jmad-ik-sets.md, 2026-12-24). The server
 * resolves that per weapon (`internal/weapons/hand_ik.go`) and serves it in the weapon library
 * index as `hand_ik`: per weapon model key, the marker's frame in model space (GLB axes) and the
 * modes whose set holds the point. Examples: the flag (hammer, ctf) takes it standing (`combat`)
 * and not crouched (crouch ctf selects the empty set) nor sprinting (sprint selects none); a rifle
 * takes it standing and crouched.
 *
 * The weight: the point's weight function is `animation_event_function_left_hand_ik`, default 1.0.
 * A clip that sets the function carries its curve (`SpartanClip.leftHandIk`, baked by
 * `internal/mapmesh/spartan_hand_ik.go`); a clip that does not set it weighs 1.0. Each base layer
 * of the frame's mix whose mode selects the set adds its blend weight times that value, so the IK
 * fades in and out with the viewer's own cross-fade between clips. The game's own IK blend time is
 * NOT read: the cross-fade stands in for it. Over layers do not add (INFERRED: the set is chosen
 * by the base mode), except that an over layer of a typed path whose type selects no set (the flag's
 * `combat:hammer:ctf:throw_ball`) takes the hand off at its weight (`selectsNoIk`).
 *
 * The solve: two bones, `b_l_upperarm` and `b_l_forearm`, so that `b_l_hand` lands on the target.
 * The point's pole vector is (0, 0, 0) in the tag; we keep the clip's own bend plane (the plane of
 * upper arm and forearm as the clip poses them), which is our choice, not a read rule. A target
 * out of reach gets the arm straight toward it, never stretched. Position only: the hand keeps its
 * local rotation from the clip and turns with the forearm (whether the game also turns the wrist to
 * the marker's frame is open). Nothing is allocated per frame.
 */
import * as THREE from 'three'

import type { SpartanClip } from './clips3d'
import type { ClipMix } from './clipSample3d'

/** A weapon's left-hand IK: its `left_hand_spartan` marker (model space, GLB axes) and the modes that select the set. */
export interface HandIk {
  readonly marker: THREE.Vector3
  readonly modes: ReadonlySet<string>
}

export type HandIkTable = ReadonlyMap<string, HandIk>

const TAG_KEY = /^[0-9a-f]{8}$/
const finite = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x))

/** parseHandIk reads the index's `hand_ik`; null when the field is absent (an older library). */
export function parseHandIk(doc: unknown): HandIkTable | null {
  const raw = (doc as { hand_ik?: unknown } | null)?.hand_ik
  if (!raw || typeof raw !== 'object') return null
  const out = new Map<string, HandIk>()
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    const e = v as { marker?: { p?: unknown }; modes?: unknown }
    const p = e?.marker?.p
    if (!TAG_KEY.test(key) || !finite(p, 3) || !Array.isArray(e.modes)) continue
    const modes = new Set(e.modes.filter((m): m is string => typeof m === 'string'))
    if (modes.size === 0) continue
    out.set(key, { marker: new THREE.Vector3(p[0], p[1], p[2]), modes })
  }
  return out
}

/** clipMode: a clip's mode, the first word of its name (`posture:class[:type]:action`). */
export function clipMode(name: string): string {
  const i = name.indexOf(':')
  return i < 0 ? name : name.slice(0, i)
}

/** curveAt: the clip's left-hand IK weight at `time` (s), 1.0 when the clip sets none. */
export function curveAt(clip: SpartanClip, time: number, loop: boolean): number {
  const c = clip.leftHandIk
  if (!c || c.length === 0) return 1
  let f = time * clip.frameRate
  const last = c.length - 1
  if (loop && last > 0) f = ((f % c.length) + c.length) % c.length
  if (f <= 0) return c[0]
  if (f >= last) return loop ? c[last] + (c[0] - c[last]) * (f - last) : c[last]
  const i = Math.floor(f)
  return c[i] + (c[i + 1] - c[i]) * (f - i)
}

/**
 * leftHandWeight: the IK's weight in the frame's mix for a weapon whose set is selected in
 * `modes`: the sum over the base layers whose clip's mode is one of them of the layer's weight
 * times the clip's curve. 0 without a mix.
 */
export function leftHandWeight(mix: ClipMix | null | undefined, modes: ReadonlySet<string>): number {
  if (!mix) return 0
  let w = 0
  for (let i = 0; i < mix.baseCount; i++) {
    const l = mix.base[i]
    if (!l.clip || l.weight <= 0 || !modes.has(clipMode(l.clip.name))) continue
    w += l.weight * curveAt(l.clip, l.time, l.loop)
  }
  // An over layer from a typed path selects its own set, and the only typed paths the body bakes
  // (combat hammer ctf: the flag's throw and melee) select none (Library coverage-jmad-ik-sets.md):
  // it takes the hand off the IK at its weight.
  for (let i = 0; i < mix.overCount; i++) {
    const l = mix.over[i]
    if (l.clip && l.weight > 0 && selectsNoIk(l.clip.name)) w *= 1 - Math.min(1, l.weight)
  }
  return Math.min(1, Math.max(0, w))
}

/** selectsNoIk: a clip of a typed path (`posture:class:type:action`), whose type selects no IK set. */
export function selectsNoIk(name: string): boolean {
  return name.split(':').length === 4
}

/** The arm the solve moves: upper arm, forearm, hand. */
export interface LeftArm {
  readonly upper: THREE.Object3D
  readonly fore: THREE.Object3D
  readonly hand: THREE.Object3D
}

const pA = new THREE.Vector3()
const pB = new THREE.Vector3()
const pC = new THREE.Vector3()
const pT = new THREE.Vector3()
const ab = new THREE.Vector3()
const bc = new THREE.Vector3()
const ba = new THREE.Vector3()
const ac = new THREE.Vector3()
const at = new THREE.Vector3()
const axis = new THREE.Vector3()
const turn = new THREE.Quaternion()
const parentQ = new THREE.Quaternion()
const scratchV = new THREE.Vector3()
const scratchS = new THREE.Vector3()

/** rotateWorld turns `bone` by the world rotation `q` about its own origin (its local rotation is rewritten). */
function rotateWorld(bone: THREE.Object3D, q: THREE.Quaternion): void {
  if (bone.parent) bone.parent.matrixWorld.decompose(scratchV, parentQ, scratchS)
  else parentQ.identity()
  // local' = parent^-1 * q * parent * local
  bone.quaternion.premultiply(turn.copy(parentQ).premultiply(q).premultiply(parentQ.invert()))
}
const qWork = new THREE.Quaternion()

/**
 * solveLeftArm pulls the arm's hand toward `target` (world) by `weight` (0..1). The arm's world
 * matrices must be current; they are again when it returns. False when nothing moved.
 */
export function solveLeftArm(arm: LeftArm, target: THREE.Vector3, weight: number): boolean {
  if (!(weight > 0)) return false
  pA.setFromMatrixPosition(arm.upper.matrixWorld)
  pB.setFromMatrixPosition(arm.fore.matrixWorld)
  pC.setFromMatrixPosition(arm.hand.matrixWorld)
  pT.copy(pC).lerp(target, Math.min(1, weight))
  const a = ab.subVectors(pB, pA).length()
  const b = bc.subVectors(pC, pB).length()
  if (a < 1e-6 || b < 1e-6) return false
  at.subVectors(pT, pA)
  // Out of reach: straight toward the target, never stretched; never folded flat either.
  const d = THREE.MathUtils.clamp(at.length(), Math.abs(a - b) + 1e-6, a + b - 1e-6)
  // The clip's bend plane (the tag's pole is (0, 0, 0): keeping the clip's plane is our choice).
  axis.crossVectors(ab, bc)
  if (axis.lengthSq() < 1e-12) {
    // A straight arm has no plane: bend it in the plane of the arm and the target.
    axis.crossVectors(ab, at)
    if (axis.lengthSq() < 1e-12) axis.set(ab.y, -ab.x, 0)
    if (axis.lengthSq() < 1e-12) axis.set(0, ab.z, -ab.y)
  }
  axis.normalize()
  // 1. The elbow: its interior angle such that shoulder to hand is d (law of cosines). Turning the
  // forearm by +delta about ab x bc opens the angle from ab to bc, so it closes the interior angle.
  ba.copy(ab).negate()
  const now = ba.angleTo(bc)
  const want = Math.acos(THREE.MathUtils.clamp((a * a + b * b - d * d) / (2 * a * b), -1, 1))
  qWork.setFromAxisAngle(axis, now - want)
  rotateWorld(arm.fore, qWork)
  bc.applyQuaternion(qWork)
  // 2. The shoulder: turn the upper arm so that shoulder to hand points at the target.
  ac.addVectors(ab, bc)
  if (at.lengthSq() > 1e-12 && ac.lengthSq() > 1e-12) {
    qWork.setFromUnitVectors(ac.normalize(), at.normalize())
    rotateWorld(arm.upper, qWork)
  }
  arm.upper.updateMatrixWorld(true)
  return true
}

const targetM = new THREE.Matrix4()

/**
 * leftHandTarget: the weapon's `left_hand_spartan` marker in world space, for a weapon copy
 * `model` held at local `model.position`/`quaternion`/`scale` under `grip` (whose world matrix is
 * current). `out` is written and returned.
 */
export function leftHandTarget(grip: THREE.Object3D, model: THREE.Object3D, marker: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  targetM.compose(model.position, model.quaternion, model.scale).premultiply(grip.matrixWorld)
  return out.copy(marker).applyMatrix4(targetM)
}
