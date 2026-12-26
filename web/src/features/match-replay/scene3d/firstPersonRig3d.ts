// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import type { WeaponHeatRules } from './weaponHeat3d'

export interface FirstPersonClip {
  name: string
  action: string
  variant: number
  type: string
  overlay: boolean
  frameCount: number
  frameRate: number
  durationSeconds: number
  /**
   * The clip's frame events (schema 22; absent in an older library or for a clip without any), named
   * as the game's frame event enum names them: `allow_sprint_interrupt` (a sprint may cut the clip
   * from that frame), `allow_interruption` (any action may), `primary_keyframe` (the action takes
   * effect: a reload's ammo, a throw's release).
   */
  events?: { name: string; frame: number }[]
}

/** clipEventSeconds: the clip time (s) of the clip's first frame event named `name`, null without one. */
export function clipEventSeconds(clip: FirstPersonClip, name: string): number | null {
  const e = clip.events?.find((k) => k.name === name)
  return e && clip.frameRate > 0 ? e.frame / clip.frameRate : null
}

export interface FirstPersonRig {
  file: string
  bones: number
  triangles: number
  bytes: number
  idleWeapon?: { position: [number, number, number]; forward: [number, number, number] }
  clips: FirstPersonClip[]
  /**
   * `weight`: the variant's stored weight (schema 23: animation graph clip record +0x14, a running
   * total over the action's variant chain; absent in an older library), read by the variant pick
   * (`clipVariant3d.pickVariant`).
   */
  actions: { action: string; variant: number; clip: string; weight?: number }[]
  missingActions: unknown[]
}

/**
 * A marker a weapon's idle effect emits at, on the rig: its bone, and its offset and rotation (quaternion
 * x, y, z, w; absent in a library before schema 5: none) in that bone's frame (GLB axes).
 */
export interface RigEffectMarker {
  marker: string
  bone: string
  position: [number, number, number]
  rotation?: [number, number, number, number]
}

export interface FirstPersonIndex {
  schema: number
  /** `magazine`: the rounds the weapon's magazine holds loaded (schema 7; absent without one or in an older library). */
  weapons: { weapon: string; file: string; effectMarkers?: RigEffectMarker[]; magazine?: number; heat?: WeaponHeatRules }[]
  rigs: FirstPersonRig[]
  failures: unknown[]
  textures: unknown
}

export function rigForWeapon(index: FirstPersonIndex, weaponKey: string | null): FirstPersonRig | null {
  const file = index.weapons.find((w) => w.weapon.toLowerCase() === weaponKey?.toLowerCase())?.file
  return index.rigs.find((rig) => rig.file === file) ?? null
}

export function clipOfRig(rig: FirstPersonRig, action: string, variant = 0): FirstPersonClip | null {
  const name = rig.actions.find((entry) => entry.action === action && entry.variant === variant)?.clip
  return rig.clips.find((clip) => clip.name === name) ?? null
}

export function clipTime(clip: FirstPersonClip, frame: number, fps: number): number {
  if (fps <= 0 || clip.durationSeconds <= 0) return 0
  return ((frame / fps) % clip.durationSeconds + clip.durationSeconds) % clip.durationSeconds
}

export function firstPersonFolder(weaponsFolder: string): string {
  return weaponsFolder.replace(/\/weapons\/?$/, '/first-person')
}

export function rigUrl(folder: string, file: string): string {
  return `${folder}/${encodeURIComponent(file)}`
}

export const ROTATION_RIG_CAMERA = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
