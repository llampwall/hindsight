// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * equipmentUse3d_logic.ts — THE USE ANIMATIONS OF EQUIPMENT: which of the game's own clips plays,
 * for which slot, from which frame. A function of the frame alone: seeking gives the same pose.
 *
 * THE CLIPS are the game's, read from the animation graphs (no invented motion):
 *   - first person, carried equipment: the FP graph of every weapon carries one animation per
 *     equipment under the action `equipment_activate`, in the mode tree's « set » level (path
 *     `any / any / any / <set> / equipment_activate`, game name `any:any:any:<set>:equipment_activate`,
 *     both StringIDs checked by murmur3 on 79 FP graphs out of 79). The repulsor's set is
 *     `knockback` (its ability is `ability_knockback`), the threat sensor's is `location`
 *     (`ability_location_sensor`), the active camo's is `camo` and the translocator's is `quantum`.
 *     The first-person library bakes them as `<set>:equipment_activate`.
 *   - first person, thruster: `first_person:evade_front|back|left|right`; grapple fire:
 *     `first_person:grapple_hook_deploy` (in every FP graph).
 *   - third person, thruster: `combat:<class>:dodge_front|back|left|right`, already in the Spartan
 *     library (`internal/mapmesh/spartan.go` BodyAnimations).
 *   - third person, carried equipment: the activation the eqip names (abilities +0x328), baked as
 *     `<mode>:<class>:<action>` with the family's action in the GLB's `equipmentActivation`
 *     (`internal/mapmesh/spartan_activation.go`), played by `clipSelect3d` from each use's frame.
 *
 * THE FRAMES are the document's: `carriedEquipment[].uses` (the activations of a carried object,
 * family from `abilityLabels[r].family`), `grappleLines[].t0` (the hook leaves the hand), and the
 * thruster bursts whose direction the trajectory gives (`thruster3d_logic.thrusterBursts`).
 */
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import type { ThrusterBurst } from './thruster3d_logic'

/**
 * The first-person clip of each carried equipment's activation, by palette family. The set is the
 * game's: the item `eqip` of each ability names it (field root +0x904, word +0x338), read on the
 * whole family A palette (`premiere_personne_jeux_gamefiles_test.go`). Several equipment share a
 * set: the shroud screen and the threat seeker play the threat sensor's `location`, the overshield
 * plays active camo's `camo`, the drop wall and the repair field play the fifth set, whose text is
 * unknown and which the library bakes under its StringID form `#6132b1e2`. The grapple and the
 * thruster have no set: they play `grapple_hook_deploy` and `evade_*` (below).
 */
export const FP_USE_ACTION: Readonly<Record<string, string>> = {
  repulsor: 'knockback:equipment_activate',
  wall: '#6132b1e2:equipment_activate',
  repair_field: '#6132b1e2:equipment_activate',
  shroud_screen: 'location:equipment_activate',
  threat_seeker: 'location:equipment_activate',
  powerup_overshield: 'camo:equipment_activate',
  sensor: 'location:equipment_activate',
  powerup_camo: 'camo:equipment_activate',
  translocator_beacon: 'quantum:equipment_activate',
}

/** The first-person clip of the grapple fire. */
export const FP_GRAPPLE_FIRE_ACTION = 'grapple_hook_deploy'

/** The four directions of the thruster's clips, relative to where the player faces. */
export type EvadeDir = 'front' | 'back' | 'left' | 'right'

/** One use that plays a first-person clip: its frame and the rig action that names the clip. */
export interface UseShot {
  frame: number
  action: string
  /** The equipment family used (its gadget shows in hand during the clip, `heldEquipment3d`); absent for a thruster push. */
  family?: string
}

/** One thruster push that plays a third-person dodge: its frame and its direction. */
export interface DodgeShot {
  t: number
  dir: EvadeDir
}

/** One carried equipment use that plays its third-person activation: its frame and the equipment family. */
export interface ActivationShot {
  t: number
  family: string
}

/**
 * activationShots — every carried equipment use, by slot, sorted by frame, with its family
 * (`abilityLabels[r].family`). Which clip plays is the Spartan library's (`equipmentActivation`,
 * the eqip's own +0x328 field), so no family is singled out here.
 */
export function activationShots(doc: Pick<ReplayDocumentReady, 'carriedEquipment' | 'abilityLabels'>): Map<number, ActivationShot[]> {
  const out = new Map<number, ActivationShot[]>()
  for (const c of doc.carriedEquipment) {
    const family = doc.abilityLabels?.[String(c.r)]?.family ?? ''
    if (family) for (const t of c.uses) push(out, c.slot, { t, family })
  }
  for (const list of out.values()) list.sort((a, b) => a.t - b.t)
  return out
}

/** The first-person clip of a thruster push in direction `dir`. */
export function fpEvadeAction(dir: EvadeDir): string {
  return `evade_${dir}`
}

/**
 * evadeDirection — the clip direction of a push (`dx`, `dy`, Halo axes) for a player facing
 * `headingDeg` (0 = +X, 90 = +Y): the quarter around front, left, back or right that holds the
 * push's angle relative to the heading (+ = left).
 */
export function evadeDirection(dx: number, dy: number, headingDeg: number): EvadeDir {
  const rel = Math.atan2(dy, dx) * (180 / Math.PI) - headingDeg
  const a = rel - 360 * Math.floor((rel + 180) / 360)
  if (a >= -45 && a <= 45) return 'front'
  if (a > 45 && a < 135) return 'left'
  if (a < -45 && a > -135) return 'right'
  return 'back'
}

function push<T>(map: Map<number, T[]>, slot: number, v: T): void {
  const list = map.get(slot)
  if (list) list.push(v)
  else map.set(slot, [v])
}

/** dodgeShots — the thruster bursts as third-person dodges, by slot, sorted by frame; a burst without heading is left out. */
export function dodgeShots(bursts: readonly ThrusterBurst[], headingAt: (slot: number, frame: number) => number | null): Map<number, DodgeShot[]> {
  const out = new Map<number, DodgeShot[]>()
  for (const b of bursts) {
    const h = headingAt(b.slot, b.t)
    if (h === null) continue
    push(out, b.slot, { t: b.t, dir: evadeDirection(b.dx, b.dy, h) })
  }
  for (const list of out.values()) list.sort((a, b) => a.t - b.t)
  return out
}

/**
 * firstPersonUses — every use that plays a first-person clip, by slot, sorted by frame: carried
 * equipment activations of a family that has a clip, grapple fires, and thruster pushes.
 */
export function firstPersonUses(
  doc: Pick<ReplayDocumentReady, 'carriedEquipment' | 'abilityLabels' | 'grappleLines'>,
  dodges: ReadonlyMap<number, readonly DodgeShot[]>,
): Map<number, UseShot[]> {
  const out = new Map<number, UseShot[]>()
  for (const c of doc.carriedEquipment) {
    const family = doc.abilityLabels?.[String(c.r)]?.family ?? ''
    const action = FP_USE_ACTION[family]
    if (action) for (const frame of c.uses) push(out, c.slot, { frame, action, family })
  }
  for (const g of doc.grappleLines) push(out, g.slot, { frame: g.t0, action: FP_GRAPPLE_FIRE_ACTION, family: 'grapple' })
  for (const [slot, list] of dodges) for (const d of list) push(out, slot, { frame: d.t, action: fpEvadeAction(d.dir) })
  for (const list of out.values()) list.sort((a, b) => a.frame - b.frame)
  return out
}

/**
 * firstPersonUseFamilies — the equipment families whose use plays a first-person clip in this match
 * (`firstPersonUses`: carried equipment with a clip, and the grapple), deduplicated in first-seen
 * order. Their gadget hangs in the first-person hand (`FirstPersonArms3d.showGadget`), so the load
 * warms its first-person copy. Power-ups (`powerup_camo`) are here: they are carried equipment, not
 * the `abilities` `carriedFamilies` reads.
 */
export function firstPersonUseFamilies(doc: {
  readonly carriedEquipment?: readonly { readonly r: number; readonly uses: readonly number[] }[]
  readonly abilityLabels?: Readonly<Record<string, { readonly family?: string } | undefined>>
  readonly grappleLines?: readonly unknown[]
}): string[] {
  const out = new Set<string>()
  for (const c of doc.carriedEquipment ?? []) {
    const family = doc.abilityLabels?.[String(c.r)]?.family ?? ''
    if (FP_USE_ACTION[family] && c.uses.length > 0) out.add(family)
  }
  if ((doc.grappleLines?.length ?? 0) > 0) out.add('grapple')
  return [...out]
}

/** lastStartedAt — the index of the last entry of `list` (sorted by `key`) at or before `frame`, -1 when none. */
export function lastStartedAt<T>(list: readonly T[], frame: number, key: (v: T) => number): number {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (key(list[mid]) <= frame) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

/** useAt — the latest first-person use started at or before `frame`, or null. */
export function useAt(list: readonly UseShot[], frame: number): UseShot | null {
  const i = lastStartedAt(list, frame, (u) => u.frame)
  return i < 0 ? null : list[i]
}
