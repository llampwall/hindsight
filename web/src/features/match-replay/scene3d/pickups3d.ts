// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * pickups3d.ts — WEAPON PADS AND GROUND WEAPONS IN THE 3D SCENE.
 *
 * No rule is rewritten here: a pad's presence and state, the ground weapon filter, and a
 * weapon's nature are those of the 2D view, called as they are.
 *  - The pad itself (floor pad, wall rack) is the game's own model, drawn by the variant object
 *    layer (`variantLayer.ts`); this layer draws only the weapon it holds. Full, a weapon box in its
 *    family ink (`padFamilyOf`) floats above the pad and turns slowly; uncertain (taken at an instant the film does not date), the same game model
 *    stays, as a ground weapon's does, and a ghost box stands in only without a model;
 *    empty, nothing is drawn (`padStateAt`). A WEAPON RACK (the map spawner the server crossed the
 *    pad with is a `rack`, `rackMountsOf`) holds its weapon still, inside the rack at the rack
 *    model's own mount marker (`rackWeaponOffset`, `rackWeaponRotation`), outlined like a pickup:
 *    no lift, no spin, same full / uncertain / empty states. Every crossed pad stands at its spawner's position, never at a floor ray read at
 *    construction. Without that crossing, a pad above the floor (`padMountOf`) keeps the earlier
 *    fallback: only the game's weapon model is posed, at its height. `window.__it3dPickups` reads
 *    what each pad drew (`debugRows`). A pad outside the map's bounds (`padOutOfBounds`) is not
 *    drawn at all. Pads are prepared as in 2D: crossed with the map's slots, dated by native
 *    pickups, then their uncertainty brought back to what a player could have done
 *    (`useReplayWeaponPads`).
 *  - A GRAPPLE that takes a floating pad's object (`grappleLines[].item`, schema 136): the pad is
 *    empty from the hook's attach (`padGrappleTake`), and its item flies from the pad to the
 *    carrier's hand at a constant pace until the pickup (`grapple3d_logic.grappleCarryAt`); the
 *    cable ends where the item is drawn (`grappleItemAt`, read by `equipment3d`).
 *  - The weapon's GAME MODEL (`weaponModels3d`) replaces the solid box as soon as it is loaded.
 *    A power-up pad names its item by equipment family (`powerup_camo`); the library resolves the
 *    family to the pickup object's own model (`equipmentKeys3d`), drawn the same way. An
 *    EQUIPMENT pad (`repulsor`, `wall`, `grapple`, `sensor`, `thruster`..., crossed as `equipment`)
 *    is the same: its item floats and turns above the pad while it is there and is gone once
 *    taken. Every floating pad item, weapon or not, turns about the center of its model, over the
 *    pad's center (`centerOffset`).
 *  - A GROUND WEAPON is the same box, lying on the ground, in the ink of its nature; in its
 *    undated vanishing window (`vanishing`), it moves to the ghost pool (`groundWeaponPresenceAt`).
 *    The drawer's filters (special weapons only, starting weapons) are those of
 *    `useReplayGroundWeapons`.
 *
 * The rotation is derived from the frame, never from the clock: the screen and the export render
 * the same pose. Halo world units (see `tracks3d`).
 */
import * as THREE from 'three'

import type { ReplayBounds, ReplayGroundWeapon } from '@/lib/api/types'
import type { ReplayDocumentReady, ReplayGroundWeaponReady, ReplayWeaponPadReady } from '@/lib/replay/replayNormalize'

import {
  crossedWeaponPads,
  isSpecialWeaponRole,
  weaponLabelKeyOf,
  weaponRoleOf,
} from '../layers/useReplayWeaponPads'
import { groundWeaponPlaceAt, type GroundWeaponPlace } from '../model/groundWeaponPlace'
import { groundWeaponPresenceAt } from '../model/groundWeaponTime'
import { applyGrapplePadTakes, sameWeapon } from '../model/padGrappleTake'
import { applyPadPickupDating } from '../model/padPickupDating'
import { refinePadPresence } from '../model/padPresenceRefine'
import { visibleGroundWeapons } from '../model/startingWeaponsOnGround'
import { padEquipmentFamilyOf, padFamilyOf, padScaleOf, type PadFamily } from '../model/weaponPadFamilies'
import { padStateAt, type PadState } from '../model/weaponPadTime'
import { InstancePool, type Ground } from './actionKit'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { grappleCarryAt, grappleHandAt, itemPadOf } from './grapple3d_logic'
import { addPickupOutline, releasePickupOutline, type PickupOutlineTier } from './itemOutline3d'
import { linkThenShow } from './compileReady3d'
import { toThree } from './tracks3d'
import { cullSpots, posedBox, type CullSpots } from './mapPieces3d'
import { WeaponModelPool, weaponModelKey } from './weaponModels3d'
import { centerOffset, groundWeaponPose, standingItemCorrection } from './groundWeaponPose3d'
import { applyWeaponCoating } from './avatar3d'
import { CopyMerges } from './weaponMerge3d'
import { padItemRotation, type PadOffset } from './padOffsets3d'
import { frameToMs } from '@/lib/replay/replayLogic'

/** The weapon box: length, height, width (u). */
const BOX_LENGTH = 0.5
const BOX_HEIGHT = 0.08
const BOX_WIDTH = 0.12
/** Gap between a floor pad's feet and the underside of the weapon floating above it (u). */
const PAD_BOX_LIFT = 0.28
/**
 * One full turn of a floating pad item, seconds. The game's own: the power pad's animation graph
 * (jmad 03e2398d, under Rani e647e90e of mach fca8a400) holds a 120-frame, 30 fps clip (b56ddd4e)
 * that turns the pad's weapon-mount node (58c3647e, marker 630cde8c, 0.3 u up) once about the
 * pad's up, counterclockwise seen from above, at a constant 3 degrees a frame, with no bob.
 */
export const PAD_SPIN_PERIOD_S = 4
/**
 * Phase offset from one pad to the next, so the items don't all turn in lockstep (radians). Not
 * the game's: when each pad's clip starts is not known.
 */
const PAD_SPIN_PHASE = 0.7

/** padSpinPerFrame — a floating pad item's turn per film frame (radians), from the film's frame interval. */
export function padSpinPerFrame(frameMs: number): number {
  return frameMs > 0 ? (2 * Math.PI * frameMs) / (PAD_SPIN_PERIOD_S * 1000) : 0
}
/** A lying weapon's orientation: the golden angle, which scatters headings with no visible pattern. */
const GROUND_YAW_STEP = Math.PI * (3 - Math.sqrt(5))
/**
 * A published z snaps to the floor it overhangs by less than this (u): an object's origin floats
 * by a few centimeters. Beyond that (a wall rack), the published z is trusted.
 */
const FLOOR_SNAP = 0.3
/**
 * A pad more than this above the floor under it is a wall rack, not a floor pad: only the game's
 * weapon model is posed on it, at its height (u).
 */
const PAD_MOUNT_THRESHOLD = 0.25
/**
 * Where a rack holds its weapon, along the rack's forward from its spawner (u): the rack's render
 * model (`mode 630f65b3`, placed at identity by its Forge kit `foki 2497072f`) carries the marker
 * `630cde8c` on its tray bone (`03e84948`) at +0.0201, and the rack's open clip (jmad `8542a522`,
 * reached through the machine's `Rani 51bd09f2`) slides that tray +0.0315 forward as the doors
 * part. Open, the weapon's origin sits at +0.0516, inside the rack (its front is at +0.065).
 */
export const RACK_WEAPON_MOUNT = 0.0201 + 0.0315
/** A pad past this margin outside the map's bounds is not drawn (u). */
const PAD_OUT_OF_BOUNDS_MARGIN = 5
/** Pool cap: a few hundred objects at most. */
const POOL_CAP = 400
/** Opacity of the ghost pool (uncertain, vanishing). */
const GHOST_OPACITY = 0.35
/**
 * Emissive strength of the glow on a floating pad item: a faint self-lit tint in its family ink so
 * it reads at a distance. The scene's outline is the team line (ally/enemy mask channels of
 * `outline3d`); a pad item would need a third category in those shaders, so the glow stays a
 * one-time material clone with no extra draw call. At 0.35 a flat ink over the weapons' untextured
 * dark metal drowned their shading: Fortress's S7 drew as a pale flat silhouette.
 */
export const GLOW_EMISSIVE = 0.1

const Y_AXIS = new THREE.Vector3(0, 1, 0)

/** The document fields pad preparation needs. `grappleLines` is optional: a fixture without it takes no pad by grapple. */
export type PadSources = Pick<ReplayDocumentReady, 'weaponPads' | 'mapWeaponPads' | 'padPickups' | 'tracks'> &
  Partial<Pick<ReplayDocumentReady, 'grappleLines'>>

/** The document's weapon catalog, as it arrives. */
type Labels = ReplayDocumentReady['weaponLabels']

/** A grapple pull as the document publishes it. */
type GrappleLine = ReplayDocumentReady['grappleLines'][number]

/** The document fields the ground weapon filter needs. */
export interface GroundSources {
  groundWeapons: readonly ReplayGroundWeapon[]
  weaponLabels?: Labels
  loadouts: ReplayDocumentReady['loadouts']
}

/**
 * prepareWeaponPads — pads the way 2D draws them: position crossed with the map, then dated by
 * native pickup, then emptied at a grapple's attach (`padGrappleTake`), then uncertainty refined.
 * The order is `useReplayWeaponPads`'s own. One pass per document.
 */
export function prepareWeaponPads(doc: PadSources): readonly ReplayWeaponPadReady[] {
  return refinePadPresence(
    applyGrapplePadTakes(applyPadPickupDating(crossedWeaponPads(doc.weaponPads, doc.mapWeaponPads), doc.padPickups), doc.grappleLines),
    doc.tracks,
  )
}

/**
 * pickupFamilyOf — a weapon's nature, pad or ground. The canonical key is read under the
 * normalized form of the id (`weaponLabelKeyOf`), idempotent on a pad's own.
 */
export function pickupFamilyOf(weapon: string, labels: Labels): PadFamily {
  return padFamilyOf(weapon, labels?.[weaponLabelKeyOf(weapon)]?.key)
}

/**
 * pickupOutlineTierOf — the outline look of a pad item: gold (`power`) for the items whose
 * pickup tracking entry names `ostd` c778df48, which are exactly the power pad keys (the seven
 * power weapons, the Overshield and Active Camo; `itemOutline3d`), blue for every other.
 */
export function pickupOutlineTierOf(weapon: string, labels: Labels): PickupOutlineTier {
  const key = padEquipmentFamilyOf(weapon) ?? labels?.[weaponLabelKeyOf(weapon)]?.key
  return padScaleOf(key) === 'power' ? 'power' : 'standard'
}

/**
 * shownGroundWeapons — the ground weapons the drawer's filters keep, in `useReplayGroundWeapons`'s
 * order: special weapons first, starting weapons next.
 */
export function shownGroundWeapons(
  doc: GroundSources,
  specialOnly: boolean,
  includeStarting: boolean,
): readonly ReplayGroundWeapon[] {
  const candidates = specialOnly
    ? doc.groundWeapons.filter((item) => isSpecialWeaponRole(weaponRoleOf(item.w, doc.weaponLabels)))
    : doc.groundWeapons
  return visibleGroundWeapons(candidates, doc.loadouts, includeStarting)
}

/** How a weapon box looks at a frame: solid, ghost, or absent. */
export type BoxLook = 'solid' | 'ghost' | null

/** padBoxLook — full: solid box; uncertain: ghost box; empty: no box. */
export function padBoxLook(state: PadState): BoxLook {
  if (state === 'full') return 'solid'
  return state === 'uncertain' ? 'ghost' : null
}

/**
 * leavesHandAfterFilm — a ground weapon the film first publishes on its LAST frame (`t0` is
 * `frameCount - 1`): the match-end teardown. On that frame every player is hit at once and every
 * weapon still in a hand is also published as a world weapon (origin `spawned` or `dropped`, end
 * `open`), placed at the hand, its flight starting on the frame after the film. Inside the film it
 * is still held: the held weapon draws it, and drawing the world copy too put a second, lying
 * weapon at the hand, in front of the first-person camera (Recharge 205e48d5, TasteThePainbow's
 * Bandit, mag 8 / reserve 43, at frame 14341 of 14342). Not drawn.
 */
export function leavesHandAfterFilm(item: Pick<ReplayGroundWeapon, 't0'>, frameCount: number): boolean {
  return frameCount > 0 && item.t0 >= frameCount - 1
}

/** groundBoxLook — present: solid; vanishing undated: ghost; otherwise nothing. */
export function groundBoxLook(item: ReplayGroundWeapon, frame: number): BoxLook {
  const presence = groundWeaponPresenceAt(item, frame)
  if (!presence) return null
  return presence.vanishing ? 'ghost' : 'solid'
}

/**
 * floorUnder — the three-space height of the floor under an object. Without a published z, the
 * first floor under the ceiling; with one, the floor under it if close enough, else the published
 * z itself.
 */
export function floorUnder(ground: Pick<Ground, 'floorY'>, x: number, y: number, z: number | undefined): number | null {
  if (z === undefined) return ground.floorY(x, y, null)
  const f = ground.floorY(x, y, z)
  return f !== null && z - f <= FLOOR_SNAP ? f : z
}

/**
 * padMountOf — a pad is WALL-MOUNTED when it overhangs the floor under it by more than
 * PAD_MOUNT_THRESHOLD; otherwise it is ON THE FLOOR. Without a published z or a known floor, it is
 * on the floor: unknown does not invent a rack (the floor is read from the map's mesh, not from
 * the document).
 */
export function padMountOf(z: number | undefined, floor: number | null): 'floor' | 'mounted' {
  if (z === undefined || floor === null) return 'floor'
  return z - floor > PAD_MOUNT_THRESHOLD ? 'mounted' : 'floor'
}

/**
 * padOutOfBounds — a pad is out of play, and so not drawn, if it exceeds the map's bounds by
 * PAD_OUT_OF_BOUNDS_MARGIN in x or y. Without bounds, nothing is out of play.
 */
export function padOutOfBounds(
  bounds: Pick<ReplayBounds, 'minX' | 'maxX' | 'minY' | 'maxY'> | undefined,
  x: number,
  y: number,
): boolean {
  if (!bounds) return false
  return (
    x < bounds.minX - PAD_OUT_OF_BOUNDS_MARGIN ||
    x > bounds.maxX + PAD_OUT_OF_BOUNDS_MARGIN ||
    y < bounds.minY - PAD_OUT_OF_BOUNDS_MARGIN ||
    y > bounds.maxY + PAD_OUT_OF_BOUNDS_MARGIN
  )
}

/** A game-axes vector as the server publishes it: [x, y, z]. */
type GameAxis = readonly number[] | null | undefined

/** The rack spawner a match pad was crossed with: its own axes (game frame), when published. */
export interface RackMount {
  forward: GameAxis
  up: GameAxis
}

/**
 * The map spawner a match pad was crossed with: its kind (`rack`, `power`, `powerup`,
 * `equipment`) and axes.
 */
export interface CrossedSlot extends RackMount {
  family: string
  scale?: readonly number[] | null
  /**
   * The resolved class of the equipment pad standing at this spawner (`mapWeaponPads.pads[].equipClass`,
   * Go `internal/placed`): 'PowerUp', 'Equipment', 'Grenade', or '' for none; undefined when no
   * equipment pad stands here.
   */
  equipClass?: string
}

/**
 * crossedSlotsOf — per match pad index, the map spawner that confirmed it. The first citation of a
 * pad wins, as in `crossedWeaponPads`. Without crossing (map off-catalog, an earlier answer) the map
 * is empty and every pad keeps its earlier drawing.
 */
export function crossedSlotsOf(cross: ReplayDocumentReady['mapWeaponPads']): Map<number, CrossedSlot> {
  const out = new Map<number, CrossedSlot>()
  for (const spot of cross?.pads ?? []) {
    if (!out.has(spot.pad)) out.set(spot.pad, { family: spot.family, forward: spot.forward, up: spot.up, scale: spot.scale, equipClass: spot.equipGlow ? (spot.equipClass ?? '') : undefined })
  }
  return out
}

/**
 * rackMountsOf — per match pad index, the WEAPON RACK spawner that confirmed it. The map variant
 * names the spawner's kind (`family`, from its type_id): `rack` is the rack that holds its weapon,
 * `power` and `powerup` are floor pads, whose weapon floats and turns.
 */
export function rackMountsOf(cross: ReplayDocumentReady['mapWeaponPads']): Map<number, RackMount> {
  const out = new Map<number, RackMount>()
  for (const [i, slot] of crossedSlotsOf(cross)) {
    if (slot.family === 'rack') out.set(i, { forward: slot.forward, up: slot.up })
  }
  return out
}

/** threeAxis — a published game axis in three axes, normalized; null when absent or degenerate. */
function threeAxis(v: GameAxis): THREE.Vector3 | null {
  if (!v || v.length < 3) return null
  const out = new THREE.Vector3(...toThree(v[0], v[1], v[2]))
  return out.lengthSq() > 1e-8 ? out.normalize() : null
}

/** A Forge object's forward and up in the weapon model's frame. */
export function placedWeaponRotation(mount: RackMount): THREE.Quaternion {
  const forward = threeAxis(mount.forward)!
  const up = threeAxis(mount.up)!
  const right = new THREE.Vector3().crossVectors(forward, up).normalize()
  up.crossVectors(right, forward).normalize()
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(forward, up, right))
}

/** The rack's forward and up in three axes, squared; upright facing +X without published axes. */
function rackAxes(mount: RackMount): { forward: THREE.Vector3; up: THREE.Vector3 } {
  const up = threeAxis(mount.up) ?? new THREE.Vector3(0, 1, 0)
  let forward = threeAxis(mount.forward)
  if (forward) forward.addScaledVector(up, -forward.dot(up))
  if (!forward || forward.lengthSq() < 1e-8) {
    forward = new THREE.Vector3(1, 0, 0).addScaledVector(up, -up.x)
    if (forward.lengthSq() < 1e-8) forward.set(0, 0, 1).addScaledVector(up, -up.z)
  }
  return { forward: forward.normalize(), up }
}

/**
 * rackWeaponRotation — the still pose of a weapon in a rack, the rack marker `630cde8c`'s own
 * (quaternion -0.5, -0.5, -0.5, 0.5 in the rack's frame): the weapon's muzzle along the rack's up,
 * its left side facing out along the rack's forward, its top toward the rack's left. In three's
 * axes (model X muzzle, Y up, Z right): X -> up, Y -> up x forward (the rack's left), Z -> -forward.
 * Jordan's Vacancy capture (2026-11-22) shows the VK78 that way: muzzle up, grip to the viewer's
 * left. Without published axes the rack is upright and faces +X.
 */
export function rackWeaponRotation(mount: RackMount): THREE.Quaternion {
  const { forward, up } = rackAxes(mount)
  const left = new THREE.Vector3().crossVectors(up, forward)
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(up, left, forward.clone().negate()))
}

/**
 * rackHold — how a rack holds its weapon: by the weapon's own `weapon_pad_offset` marker (at the
 * weapon's middle, `padOffsets3d`), not its origin (at the grip). The marker's frame is put on the
 * rack's mount marker (`rack.rotation`), so the weapon's middle sits on the rack's middle: the rack
 * marker `630cde8c` lies on the rack's own center line, and hung by its origin the weapon sat
 * 4.9 cm to the side and 6 cm toward its muzzle (VK78 on Recharge, measured live 2026-11-25).
 * INFERRED: the game's attach code is not read; the two markers' placement is the evidence.
 * `at` holds the mount point and is moved to the weapon's origin; the rotation is written to `out`.
 * Without a marker the weapon hangs by its origin, as before.
 */
export function rackHold(rack: RackPose, offset: PadOffset | null, scale: number, at: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  if (!offset) return out.copy(rack.rotation)
  padItemRotation(offset, rack.rotation, out)
  at.sub(new THREE.Vector3().copy(offset.p).multiplyScalar(scale).applyQuaternion(out))
  return out
}

/** rackWeaponOffset — the weapon's origin from the rack's spawner, three axes (`RACK_WEAPON_MOUNT`). */
export function rackWeaponOffset(mount: RackMount): THREE.Vector3 {
  return rackAxes(mount).forward.multiplyScalar(RACK_WEAPON_MOUNT)
}

/** The still pose of a rack weapon: its rotation and its origin from the spawner (`rackWeaponOffset`). */
interface RackPose {
  rotation: THREE.Quaternion
  offset: THREE.Vector3
}

/**
 * glowMaterialOf — the glow copy of a pad item's material: the same material (color, color map,
 * normal map, its compile hooks and its `userData` by reference, as `lighting.copyPerProbe` does:
 * `clone` copies `userData` through JSON, which turns the coating masks' textures into plain
 * objects, and drops `onBeforeCompile`), plus a faint emissive in `ink`. A textured material glows
 * through its own color map, so the tint follows the texture instead of washing over it. A
 * self-lit surface (`selfLit3d`) keeps its own light.
 */
export function glowMaterialOf(source: THREE.Material, ink: THREE.Color): THREE.Material {
  const { userData } = source
  source.userData = {}
  const copy = source.clone()
  source.userData = userData
  copy.userData = userData
  copy.onBeforeCompile = source.onBeforeCompile
  copy.customProgramCacheKey = source.customProgramCacheKey
  // The constant normal for the sun's shadow lookup (`lighting.giveFiniteNormal`): `clone` drops it.
  const defaults = (source as THREE.Material & { defaultAttributeValues?: unknown }).defaultAttributeValues
  if (defaults !== undefined) Object.assign(copy, { defaultAttributeValues: defaults })
  const std = copy as THREE.MeshStandardMaterial
  // A self-lit surface (a light strip, `selfLit3d`) keeps its own light.
  if (std.emissive instanceof THREE.Color && !userData.selfLit) {
    std.emissive.copy(ink)
    std.emissiveIntensity = GLOW_EMISSIVE
    if (std.map && !std.emissiveMap) std.emissiveMap = std.map
  }
  return copy
}

/** What the last `update` drew for a pad, for the debug hook. */
interface PadDrawn {
  state: PadState
  drawn: 'model' | 'box' | 'ghost' | null
  pos: THREE.Vector3 | null
  /** The world height (three y) of the top of the floating item's model, when one was drawn. */
  top?: number | null
  /**
   * An equipment pad's item model sitting on its pad (not pulled off it by a grapple): its library
   * model key and the pose its pad effects play from (`Equipment3dLayer`, `GameShotEffects.drawPadItem`;
   * the action root's space: origin, turn, scale). The origin is the game's hold
   * (`padItemHeldOrigin`), not the drawn model's: the model turns about its middle, the effects
   * stay on the pad's spin axis. `model` is the drawn copy's own origin (same turn and scale): the
   * item's lens flares and cheap lights hang on markers of the model itself, so they are placed
   * from the copy that is drawn, or they land beside it wherever the pad hold and the bounds center
   * differ (the Translocator's 54b69db6 sat a hand's width off its face, test.26).
   */
  item?: { key: string; p: THREE.Vector3; q: THREE.Quaternion; scale: number; model: THREE.Vector3 }
}

/** Per source model: its bounds in its own frame (before its own position, turn and scale). */
const localBoxes = new WeakMap<THREE.Object3D, THREE.Box3>()
const _corner = new THREE.Vector3()

/**
 * itemTopY — the world height of the top of `model` posed at `position`, turned by `rotation`,
 * at `scale` times its own scale (as `WeaponModelPool.add` poses it).
 */
export function itemTopY(model: THREE.Object3D, position: THREE.Vector3, rotation: THREE.Quaternion, scale: number): number {
  let box = localBoxes.get(model)
  if (!box) {
    model.updateMatrixWorld(true)
    box = new THREE.Box3().setFromObject(model).applyMatrix4(model.matrixWorld.clone().invert())
    localBoxes.set(model, box)
  }
  let top = -Infinity
  for (let k = 0; k < 8; k++) {
    _corner.set(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z)
    _corner.multiply(model.scale).multiplyScalar(scale).applyQuaternion(rotation)
    top = Math.max(top, _corner.y)
  }
  return position.y + top
}

/** A baked pad: its data, its nature, its foot (three axes), its kind (floor or wall rack). */
export interface PadSpot {
  index: number
  pad: ReplayWeaponPadReady
  family: PadFamily
  /** The floating item's outline look (`pickupOutlineTierOf`); absent is the blue one. */
  outline?: PickupOutlineTier
  /** The kind of the map spawner the pad was crossed with; null for a film-only pad. */
  slot: string | null
  /** The resolved class of the equipment pad at this spawner (`CrossedSlot.equipClass`). */
  equipClass?: string
  feet: THREE.Vector3
  /** Fallback wall rack (no crossing): only the weapon model is posed, at its height. */
  mounted: boolean
  /** A weapon rack: the weapon is held still on the front of the rack (feet), in this pose. */
  rack?: RackPose
  placed?: { rotation: THREE.Quaternion; scale: THREE.Vector3 }
  phase: number
  /** The floating item's turn per film frame (radians, `padSpinPerFrame`). */
  spin: number
  last?: PadDrawn
  /** A floating pad item, turned about its model center: its loaded model and that center offset. */
  item?: { model: THREE.Object3D; offset: THREE.Vector3 }
}

/**
 * padItemCenter — the center (three axes) the item of `spot` is drawn at at `frame`, the same
 * point `paintPads` adds its model to. The caller passes the item's `look`, its loaded `model`
 * (null when not solid or not loaded), the pad `offset` marker (null when it has none) and the
 * equipment `standing` correction (null when the item is not an equipment pad); `groundScale`
 * is the item's ground scale. `out` is written and returned. This is the single source the 3D
 * pickups layer and the pad navpoint markers (`padNavpointMarkers3d`) share, so the icon always
 * sits where the item is drawn, not at the pad's base.
 */
export function padItemCenter(
  spot: PadSpot,
  frame: number,
  look: BoxLook,
  model: THREE.Object3D | null,
  offset: PadOffset | null,
  groundScale: number | null,
  standing: { rotation: THREE.Quaternion; center: THREE.Vector3 } | null,
  out: THREE.Vector3,
): THREE.Vector3 {
  const q = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, frame * spot.spin + spot.phase)
  const base = out.copy(spot.feet)
  if (spot.placed) {
    // A placed weapon stands at its spawner; the icon anchors on the spawner.
    return base
  }
  if (spot.rack) {
    // A rack holds its weapon still at its mount marker, inside the open rack, by the weapon's own
    // pad marker (`rackHold`): the weapon's middle is the mount point itself.
    return base.add(spot.rack.offset)
  }
  if (spot.mounted) {
    // A wall rack (no crossing): the weapon is posed at its height; the icon anchors at the feet.
    return base
  }
  base.setY(spot.feet.y + PAD_BOX_LIFT + BOX_HEIGHT / 2)
  if (look && model && offset) {
    const scale = groundScale ?? 1
    q.copy(padItemRotation(offset, q, new THREE.Quaternion()))
    base.add(new THREE.Vector3().copy(spot.item?.offset ?? centerOffset(model)).multiplyScalar(scale).applyQuaternion(q))
    return base
  }
  if (look && model) {
    if (spot.slot === 'equipment' && standing) {
      q.multiply(standing.rotation)
      base.add(new THREE.Vector3().copy(standing.center).applyQuaternion(q).negate())
    } else {
      base.add(new THREE.Vector3().copy(spot.item?.offset ?? centerOffset(model)).applyQuaternion(q))
    }
    return base
  }
  // Box (ghost or solid-without-model): centered on the float height.
  return base
}

/**
 * padItemHeldOrigin — where the game holds a pad item's origin: the item hangs by its
 * `weapon_pad_offset` marker (`offset`) on the pad's turning mount (`hold`, the point the pad's
 * clip turns about), so its origin is `hold` minus that marker's place turned by `rotation` and
 * scaled by `scale`. The item's attachments play from this origin: every equipment's `fx_root`
 * (c510bc96, where effe 7e955dc0's line and icon play) lies within 2 cm (model space) of its
 * `weapon_pad_offset` (c20be2c5), so in the game the line and icon stay on the spin axis over the
 * pad's center while the item turns. The drawn model turns about its bounds center instead
 * (`padItemCenter`), whose origin circles the axis; playing the effects from that origin made them
 * orbit the pad. `out` is written and returned.
 */
export function padItemHeldOrigin(
  hold: THREE.Vector3,
  offset: PadOffset,
  rotation: THREE.Quaternion,
  scale: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  return out.copy(offset.p).multiplyScalar(scale).applyQuaternion(rotation).negate().add(hold)
}

/** One row of `window.__it3dPickups`: what a pad holds and what the view drew for it. */
export interface PickupDebugRow {
  pad: number
  /** The spawner kind from the map (`rack`, `power`, `powerup`, `equipment`), `film` for a film-only pad. */
  family: string
  weaponKey: string
  state: PadState | null
  visible: boolean
  drawn: PadDrawn['drawn']
  modelLoaded: boolean
  /** Where the item was drawn, Halo axes; the pad's spawner when nothing was drawn. */
  worldPos: [number, number, number]
}

/** A ground weapon's recorded motion, baked: its frames, the feet before it starts, and the shift onto the rest (`groundMotionOf`). */
export interface GroundMotion {
  from: number
  to: number
  start: THREE.Vector3
  dy: number
}

/** A baked ground weapon: its data, its nature, its ground foot, its fixed heading. */
interface GroundSpot {
  item: ReplayGroundWeaponReady
  family: PadFamily
  motion?: GroundMotion
  feet: THREE.Vector3
  rot: THREE.Quaternion
  yaw: number
  model?: THREE.Object3D
  pose?: ReturnType<typeof groundWeaponPose>
}

function feetOf(ground: Ground, x: number, y: number, z: number | undefined): THREE.Vector3 | null {
  const floor = floorUnder(ground, x, y, z)
  return floor === null ? null : new THREE.Vector3(...toThree(x, y, floor))
}

function padSpotsOf(ctx: ActionContext, pads: readonly ReplayWeaponPadReady[]): PadSpot[] {
  const out: PadSpot[] = []
  const slots = crossedSlotsOf(ctx.doc.mapWeaponPads)
  const spin = padSpinPerFrame(frameToMs(1, ctx.doc))
  pads.forEach((pad, i) => {
    if (padOutOfBounds(ctx.doc.bounds, pad.x, pad.y)) return
    const family = pickupFamilyOf(pad.weapon, ctx.doc.weaponLabels)
    const outline = pickupOutlineTierOf(pad.weapon, ctx.doc.weaponLabels)
    const phase = i * PAD_SPIN_PHASE
    const slot = slots.get(i)
    if (slot?.family === 'placed') {
      const forward = threeAxis(slot.forward)
      const up = threeAxis(slot.up)
      if (!forward || !up || new THREE.Vector3().crossVectors(forward, up).lengthSq() < 1e-8) return
    }
    if (slot && (pad.z !== undefined || slot.family === 'placed')) {
      // A crossed pad stands at its spawner, to the centimeter: a floor pad kit's origin is its
      // base, a rack's is the middle of its frame. No floor ray: the ground is read once, at
      // construction, before a Forge map's variant layer (its floors and the pad kits) arrives,
      // and a ray from above the spawner could land on whatever is overhead.
      const feet = new THREE.Vector3(...toThree(pad.x, pad.y, pad.z ?? 0))
      const rack = slot.family === 'rack' ? { rotation: rackWeaponRotation(slot), offset: rackWeaponOffset(slot) } : undefined
      const placed = slot.family === 'placed' && threeAxis(slot.forward) && threeAxis(slot.up)
        ? { rotation: placedWeaponRotation(slot), scale: slot.scale?.length === 3
          ? new THREE.Vector3(slot.scale[0], slot.scale[2], slot.scale[1]) : new THREE.Vector3(1, 1, 1) }
        : undefined
      out.push({ index: i, pad, family, outline, slot: slot.family, equipClass: slot.equipClass, feet, mounted: rack !== undefined, rack, placed, phase, spin })
      return
    }
    const floor = ctx.ground.floorY(pad.x, pad.y, pad.z ?? null)
    const mounted = padMountOf(pad.z, floor) === 'mounted'
    // A rack holds at the published z (the pad's box is absent); a floor pad settles onto the floor.
    const feet = mounted ? new THREE.Vector3(...toThree(pad.x, pad.y, pad.z!)) : feetOf(ctx.ground, pad.x, pad.y, pad.z)
    if (feet) out.push({ index: i, pad, family, outline, slot: slot?.family ?? null, equipClass: slot?.equipClass, feet, mounted, phase, spin })
  })
  return out
}

/** groundSpotsOf bakes each ground weapon's spot. */
function groundSpotsOf(ctx: ActionContext, items: readonly ReplayGroundWeaponReady[]): Map<ReplayGroundWeapon, GroundSpot> {
  const out = new Map<ReplayGroundWeapon, GroundSpot>()
  items.forEach((item, i) => {
    const yaw = i * GROUND_YAW_STEP
    const feet = feetOf(ctx.ground, item.x, item.y, item.z)
    if (!feet) return
    const rot = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, yaw)
    out.set(item, { item, family: pickupFamilyOf(item.w, ctx.doc.weaponLabels), feet, rot, yaw, motion: groundMotionOf(item, feet) })
  })
  return out
}

/**
 * groundMotionOf: a ground weapon's recorded motion (schema 145) baked once, or undefined. `dy` is
 * the one vertical shift that lands the motion's last sample on the resting feet (the floor snap
 * `feetOf` applies to the rest), applied to the whole motion so it does not jump at its end.
 */
export function groundMotionOf(item: ReplayGroundWeaponReady, feet: THREE.Vector3): GroundMotion | undefined {
  const path = item.path
  if (!path || path.t.length < 2) return undefined
  const last = path.t.length - 1
  const dy = feet.y - (item.z ?? path.z[last])
  return {
    from: path.t[0],
    to: path.t[last],
    start: new THREE.Vector3(...toThree(path.x[0], path.y[0], path.z[0] + dy)),
    dy,
  }
}

/** The longest the load waits for a pad or ground item's model and paint (prepareModels), under the scene's own 20 s bound. */
const PREPARE_WAIT_MS = 15_000

function capacity(n: number): number {
  return Math.max(1, Math.min(POOL_CAP, n))
}

/** The layer of pads and ground weapons. */
export class Pickups3dLayer implements ActionLayer3d {
  private readonly ctx: ActionContext
  /** The pad and ground spots: re-read from a later document on the live path (`extend`). */
  private pads: PadSpot[]
  private groundSpots: Map<ReplayGroundWeapon, GroundSpot>
  private solidBoxes: InstancePool
  private ghostBoxes: InstancePool
  /** The box pools' capacity (grown only on the live path, `extend`). */
  private boxCapacity: number
  /** The game's models, full and uncertain alike (a ghost box only stands in for an absent model). */
  private readonly models: WeaponModelPool
  /** The items' places in the depth test (`joinPlaces`): the pads' by their index in `pads`, then the ground weapons'. */
  private places: CullSpots | null = null
  private readonly groundPlace = new Map<GroundSpot, number>()
  private readonly scratch = {
    p: new THREE.Vector3(),
    q: new THREE.Quaternion(),
    o: new THREE.Vector3(),
    c: new THREE.Vector3(),
    hold: new THREE.Vector3(),
    held: new THREE.Vector3(),
  }
  /** A moving ground weapon's feet this frame, and its game-axis place (`groundFeetAt`). */
  private readonly groundAt = new THREE.Vector3()
  private readonly placeScratch: GroundWeaponPlace = { x: 0, y: 0, z: undefined }
  /** Per source model: the standing correction of an equipment item (its thinnest axis horizontal). */
  private readonly standings = new Map<THREE.Object3D, { rotation: THREE.Quaternion; center: THREE.Vector3 }>()
  /** Per source model: the glow copy (its materials cloned and emissive); drawn for floating pad items. */
  private readonly glows = new Map<THREE.Object3D, THREE.Object3D>()
  /** Per source model: the outlined copy a rack's weapon is drawn with (`outlinedOf`). */
  private readonly outlined = new Map<THREE.Object3D, THREE.Object3D>()
  /** The glow materials, disposed with the layer (shared by a glow copy's pool clones). */
  private readonly glowMaterials: THREE.Material[] = []
  private filterKey = ''
  private shownGround: GroundSpot[] = []
  /** The model keys this layer has already asked to paint (one request per model key, armory-side and layer-side). */
  private readonly paintRequested = new Set<string>()
  /** The painted map-item model per source model (its default-style coat, `armory.objectCoat`); null while the coat is pending. */
  private readonly painted = new Map<THREE.Object3D, THREE.Object3D | null>()
  /**
   * The painted, glow and outlined copies whose programs are linked (`linkThenShow`). They are made
   * after the load's warm-up (the paint arrives later, a glow at the item's first draw), and until
   * linked the item draws in its previous form; drawn at once, each linked inside the draw (pad and
   * ground weapons, 0.7 to 5.8 s each after ready on Breaker, 2026-11-30).
   */
  private readonly linkedCopies = new WeakSet<THREE.Object3D>()

  private whenLinked(copy: THREE.Object3D): void {
    if (linkThenShow(copy, () => this.linkedCopies.add(copy), false, 'pickup-copy')) this.linkedCopies.add(copy)
  }

  private linkedOr(copy: THREE.Object3D, previous: THREE.Object3D): THREE.Object3D {
    return this.linkedCopies.has(copy) ? copy : previous
  }
  /** The painted copies (owned by this layer, with their painted materials). */
  private readonly paintedModels: THREE.Object3D[] = []
  /** The painted materials, disposed with the layer (a painted model's and its glow copy's clones share them). */
  private readonly paintedMaterials: THREE.Material[] = []

  /** The baked pads (their data, feet, kind) the layer draws; `spot.last` holds what the last `update` drew. */
  get spots(): readonly PadSpot[] { return this.pads }

  /** The grapple pulls of an object that comes off one of the pads (`itemPadOf`): the pad index, per pull. */
  private readonly itemPulls: { line: GrappleLine; pad: number }[] = []
  /** Where each such pull's object was drawn this frame, from the fire to the hand (`grappleItemAt`). */
  private readonly itemDrawn = new Map<GrappleLine, THREE.Vector3>()

  /**
   * grappleItemAt — where the object of item pull `line` was drawn this frame (three axes): on its pad
   * while the hook flies, then on its way to the hand; null when this layer drew it nowhere (pads
   * hidden, no pad of that weapon, outside the pull). The cable ends there (`equipment3d`).
   */
  grappleItemAt(line: GrappleLine): THREE.Vector3 | null {
    return this.itemDrawn.get(line) ?? null
  }

  constructor(ctx: ActionContext) {
    this.ctx = ctx
    const prepared = prepareWeaponPads(ctx.doc)
    this.pads = padSpotsOf(ctx, prepared)
    for (const line of ctx.doc.grappleLines ?? []) {
      const pad = itemPadOf(line, prepared, sameWeapon)
      if (pad >= 0) this.itemPulls.push({ line, pad })
    }
    this.groundSpots = groundSpotsOf(ctx, ctx.doc.groundWeapons)
    this.boxCapacity = capacity(this.pads.length + this.groundSpots.size)
    this.solidBoxes = solidBoxPool(ctx.root, this.boxCapacity)
    this.ghostBoxes = ghostBoxPool(ctx.root, this.boxCapacity)
    // A painted copy's merged draw (`weaponMerge3d`, behind `window.__it3dWeaponMerge`), its
    // grafts read from its parts' materials.
    this.models = new WeaponModelPool(ctx.root, new CopyMerges())
    installDebugHook(this)
  }

  /**
   * paintedObject — the painted form of a loaded map-item `model` (its default-style coat, one per
   * model key, `armory.objectCoat`); the bare model while the coat is pending. A map item is
   * painted before its glow copy, so the glow keeps the paint's shader hooks. An equipment item
   * (a pad's `shroud_screen`) paints by its pickup object's key; a scene with no weapon library
   * stays bare.
   */
  private paintedObject(id: string, model: THREE.Object3D): THREE.Object3D {
    const armory = this.ctx.armory?.()
    const key = this.modelKeyOf(id)
    const coat = armory && key ? armory.objectCoat(key, model) : null
    if (!coat) return model
    const cache = this.painted.get(model)
    if (cache) return this.linkedOr(cache, model)
    const copy = model.clone()
    for (const m of applyWeaponCoating(copy, coat).values()) {
      // The map's baked light (its irradiance probes and lamps), as on the Spartans: without it a
      // rack or ground weapon indoors had only the sky's hemisphere and stood near black.
      this.ctx.baked?.apply(m)
      this.paintedMaterials.push(m)
    }
    this.paintedModels.push(copy)
    this.painted.set(model, copy)
    this.whenLinked(copy)
    return this.linkedOr(copy, model)
  }

  /**
   * noShadow — a weapon pad and rack item casts no shadow (`castShadow = false` on every mesh,
   * the glow copy included): a camera-following light casts its dark copy on the floor behind the
   * item, and the floating weapon reads as lying on the ground. The painted copy is shared per
   * source model, so the flag is set once per copy; `receiveShadow` stays.
   */
  private noShadow(item: THREE.Object3D): THREE.Object3D {
    item.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = false
    })
    return item
  }

  /** modelKeyOf — the library key of a pad or ground item: a weapon's family, an equipment family's pickup object. */
  private modelKeyOf(id: string): string | null {
    return this.ctx.weaponModelKeyOf ? this.ctx.weaponModelKeyOf(id) : weaponModelKey(id)
  }

  update(frame: number): void {
    const { show, inks } = this.ctx.inputs()
    // Loaded map objects get painted in the background with their default style (once per model
    // key); the frame shows them bare while the paint is not ready.
    for (const spot of this.pads) this.prepareObject(spot.pad.weapon)
    for (const spot of this.groundSpots.values()) this.prepareObject(spot.item.w)
    this.solidBoxes.begin()
    this.ghostBoxes.begin()
    this.models.begin()
    this.places?.clear()
    if (show.weaponPads) this.paintPads(frame, inks.pad)
    else for (const spot of this.pads) spot.last = undefined
    if (show.groundWeapons) this.paintGround(frame, inks.pad, show.groundWeaponsSpecialOnly, show.groundWeaponsStarting)
    this.solidBoxes.end()
    this.ghostBoxes.end()
  }

  /**
   * prepareModels: at load, the painted copy of every pad and ground item the match shows, under a
   * hidden holder in the layer's root, for the warm-up to compile and draw (plain, under the level
   * probe and under the probe atlas, as `ReplayScene3d.warmUp` does its lit models). Made at the
   * first frame instead, when the paint arrived, their new programs loaded through the countdown
   * and into play (Vacancy, nit53 2026-12-02: three coated pad weapons, ANGLE's D3D load of one
   * 11.6 s, the countdown frozen 9.1 s and a 5.2 s freeze after ready). Bounded at PREPARE_WAIT_MS:
   * an item whose model or paint is later is left to its first draw (hidden until linked).
   */
  async prepareModels(): Promise<THREE.Object3D[]> {
    const loaded = this.ctx.weaponModelLoaded
    const armory = this.ctx.armory?.()
    if (!loaded || !armory) return []
    const ids = new Set<string>()
    for (const spot of this.pads) ids.add(spot.pad.weapon)
    for (const spot of this.groundSpots.values()) ids.add(spot.item.w)
    const deadline = new Promise<null>((resolve) => setTimeout(() => resolve(null), PREPARE_WAIT_MS))
    const copies = await Promise.all([...ids].map(async (id) => {
      const key = this.modelKeyOf(id)
      if (!key) return null
      const model = await Promise.race([loaded.call(this.ctx, id), deadline])
      if (!model) return null
      this.paintRequested.add(key)
      await Promise.race([armory.paintObject(key, model), deadline])
      // The painted copy itself (the draw takes it once linked; `paintedObject` returns the bare model until then).
      this.paintedObject(id, model)
      return this.painted.get(model) ?? null
    }))
    const holder = new THREE.Group()
    holder.name = 'pickups-warm'
    holder.visible = false
    for (const copy of new Set(copies)) if (copy) holder.add(copy)
    if (holder.children.length === 0) return []
    this.ctx.root.add(holder)
    // One pool copy of each placed now, so its merged draw (`CopyMerges`, built at an instance's
    // first placement) exists for the warm-up too, and is returned with the holder: the warm-up
    // compiles the merged material under the probe atlas it draws with (Solitude, nit56 2026-12-02:
    // the merged coat's atlas program, armure-revetement-fusion, linked at the countdown, 6.7 s).
    // The first frame's `begin` hides them.
    // Each spot's own form, one pool copy per spot: a floating pad item draws its glow copy, a rack
    // its outlined copy, a placed or ground item the painted one, and every copy of the pool has its
    // own merge (`CopyMerges`). One copy per painted model left the glow and outlined forms, and a
    // model's second spot, to build theirs at the countdown (`[merge:weapon-merged]
    // Group < Group < Scene`, 5 to 6 per open, Live Fire and Solitude, 2026-12-02).
    this.models.begin()
    const origin = new THREE.Vector3()
    const still = new THREE.Quaternion()
    const placed = this.loadForms().map((form) => this.models.add(form, origin, still))
    this.joinPlaces()
    return [holder, ...placed]
  }

  /**
   * loadForms: what each pad and ground spot draws once its paint is on (see `paintPads`,
   * `paintRack`, `paintGround`), one entry per spot; spots whose model or paint did not arrive in the
   * load are left out (their first draw makes them, hidden until linked).
   */
  private loadForms(): THREE.Object3D[] {
    return [...this.pads.map((s) => this.padForm(s)), ...[...this.groundSpots.values()].map((s) => this.paintedOf(s.item.w))].filter((f) => f !== null)
  }

  /** paintedOf: the painted copy of object `id`, linked or not; null while its model or paint is out. */
  private paintedOf(id: string): THREE.Object3D | null {
    const source = this.ctx.weaponModel(id)
    return source ? this.painted.get(source) ?? null : null
  }

  /** stands: `copy`, drawn from `form`, is what place `place` shows this frame (`joinPlaces`). */
  private stands(place: number, copy: THREE.Object3D, form: THREE.Object3D): void {
    this.places?.place(place, copy, form)
  }

  private padForm(spot: PadSpot): THREE.Object3D | null {
    const painted = this.paintedOf(spot.pad.weapon)
    if (!painted) return null
    const model = this.noShadow(painted)
    if (spot.placed) return model
    if (spot.rack) {
      this.outlinedOf(model)
      return this.outlined.get(model)!
    }
    this.glowOf(model, this.ctx.ink.of(this.ctx.inputs().inks.pad[spot.family]), spot.outline)
    return this.glows.get(model)!
  }

  /**
   * joinPlaces puts, at load, the place of every pad and ground item in the depth test (`mapPieces3d`),
   * its box measured from the form it draws: as posed for one that stands still, the reach of its turn
   * for a floating one. A box of one size for all was mostly air, and a corner of it past a wall kept
   * the item drawn (Live Fire, 2026-12-22: about 24 of 45 hidden draws a frame). A spot whose form is
   * not there gets an empty place: its item is always drawn.
   */
  private joinPlaces(): void {
    this.places?.dispose()
    this.groundPlace.clear()
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    const boxes: THREE.Box3[] = []
    const join = (box: THREE.Box3 | null, at: THREE.Vector3) => boxes.push(box?.expandByScalar(PLACE_SLACK) ?? new THREE.Box3(at.clone(), at.clone()))
    for (const spot of this.pads) {
      const form = this.padForm(spot)
      let box: THREE.Box3 | null = null
      if (form) {
        const ground = this.ctx.weaponGroundScale?.(spot.pad.weapon) ?? 1
        const scale = form.scale.clone().multiplyScalar(ground)
        if (spot.placed) box = posedBox(form, spot.feet, spot.placed.rotation, scale.multiply(spot.placed.scale))
        else if (spot.rack) {
          p.copy(spot.feet).add(spot.rack.offset)
          rackHold(spot.rack, this.ctx.weaponPadOffset?.(spot.pad.weapon) ?? null, ground, p, q)
          box = posedBox(form, p, q, scale)
        } else {
          // Turning about its middle over the pad; a mounted one about its origin.
          const still = posedBox(form, p.setScalar(0), q.identity(), scale)
          const reach = still.getSize(new THREE.Vector3()).length() / 2 + (spot.mounted ? still.getCenter(p).length() : 0)
          p.copy(spot.feet)
          if (!spot.mounted) p.y += PAD_BOX_LIFT + BOX_HEIGHT / 2
          box = new THREE.Box3(p.clone(), p.clone()).expandByScalar(reach)
        }
      }
      join(box, spot.feet)
    }
    for (const spot of this.groundSpots.values()) {
      this.groundPlace.set(spot, boxes.length)
      const form = this.paintedOf(spot.item.w)
      const pose = form && groundWeaponPose(form, spot.yaw)
      join(form && pose && posedBox(form, p.copy(spot.feet).setY(spot.feet.y + pose.lift), pose.rotation, form.scale), spot.feet)
    }
    this.places = cullSpots('pickups', boxes)
  }

  /**
   * prepareObject requests the default-style paint of object `id` in the background once its
   * model is loaded: the armory caches the paint by model key (ten pads of the same weapon paint
   * once). An object with no model key (yet) or a scene with no weapon library: nothing.
   */
  private prepareObject(id: string): void {
    const armory = this.ctx.armory?.()
    const key = this.modelKeyOf(id)
    if (!armory || !key) return
    if (this.paintRequested.has(key)) return
    const model = this.ctx.weaponModel(id)
    if (!model) return
    this.paintRequested.add(key)
    void armory.paintObject(key, model)
  }

  /** pullOf — the item pull taking the object of pad `index` at `frame` (from the fire to the pickup, excluded). */
  private pullOf(index: number, frame: number): { line: GrappleLine; pad: number } | null {
    for (const pull of this.itemPulls) {
      if (pull.pad === index && frame >= pull.line.t0 && frame < pull.line.t1) return pull
    }
    return null
  }

  private paintPads(frame: number, ink: Readonly<Record<PadFamily, string>>): void {
    const { p, q } = this.scratch
    this.itemDrawn.clear()
    for (const [place, spot] of this.pads.entries()) {
      const state = padStateAt(spot.pad, frame)
      const last: PadDrawn = { state, drawn: null, pos: null }
      spot.last = last
      if (spot.placed) {
        if (!padBoxLook(state)) continue
        const source = this.ctx.weaponModel(spot.pad.weapon)
        if (!source) continue
        const groundScale = this.ctx.weaponGroundScale?.(spot.pad.weapon)
        if (groundScale == null) continue
        const model = this.noShadow(this.paintedObject(spot.pad.weapon, source))
        const scale = spot.placed.scale.clone().multiplyScalar(groundScale)
        this.stands(place, this.models.add(model, p.copy(spot.feet), spot.placed.rotation, scale), model)
        Object.assign(last, { drawn: 'model', pos: p.clone() })
        continue
      }
      if (spot.rack) {
        this.paintRack(place, spot, spot.rack, state, ink, last)
        continue
      }
      if (spot.mounted) {
        // A wall rack: only the game's weapon model is posed, at its height; the glow marks it
        // as a floating item (a rack's own weapon is drawn bare and still, in `paintRack`).
        const source = this.ctx.weaponModel(spot.pad.weapon)
        if (!source) continue
        const model = this.noShadow(this.paintedObject(spot.pad.weapon, source))
        q.setFromAxisAngle(Y_AXIS, frame * spot.spin + spot.phase)
        const item = this.glowOf(model, this.ctx.ink.of(ink[spot.family]), spot.outline)
        this.stands(place, this.models.add(item, p.copy(spot.feet), q), item)
        Object.assign(last, { drawn: 'model', pos: p.clone() })
        continue
      }
      // A GRAPPLE TAKING THIS PAD'S OBJECT: the pad is empty from the attach (`padGrappleTake`), and
      // the object flies from its place to the carrier's hand until the pickup (`grappleCarryAt`).
      const pull = this.pullOf(spot.index, frame)
      const carry = pull ? grappleCarryAt(pull.line, frame) : null
      const look = carry !== null ? 'solid' : padBoxLook(state)
      if (!look) continue
      // The item's center is shared with the navpoint markers (`padItemCenter`): the same spin,
      // the same hold, the same ground scale, so the icon always sits where the item is drawn.
      // Uncertain (the film has not yet proved the weapon gone) draws the same game model as full:
      // the pad's weapon is known, only the instant it was taken is not.
      const source = this.ctx.weaponModel(spot.pad.weapon)
      let model: THREE.Object3D | null = null
      if (source) model = this.noShadow(this.paintedObject(spot.pad.weapon, source))
      const offset = model ? this.ctx.weaponPadOffset?.(spot.pad.weapon) ?? null : null
      const groundScale = this.ctx.weaponGroundScale?.(spot.pad.weapon) ?? null
      const standing = model && spot.slot === 'equipment' ? this.standingOf(model) : null
      padItemCenter(spot, frame, look, model, offset, groundScale, standing, p)
      if (pull) {
        if (carry !== null) {
          const hand = grappleHandAt(this.ctx, pull.line.slot, frame, toThree, this.scratch.c)
          if (hand) p.lerp(hand, carry)
        }
        this.itemDrawn.set(pull.line, p.clone())
      }
      let top: number | null = null
      // An equipment or power-up item on its pad carries its pad effects there (`PadDrawn.item`; a
      // power-up its own lens flare and light), from the game's hold (`held`, `padItemHeldOrigin`)
      // when the item has its pad marker.
      const onPad = (placed: THREE.Object3D, held?: THREE.Vector3) => {
        const key = (spot.slot === 'equipment' || spot.family === 'powerup') && !pull ? this.modelKeyOf(spot.pad.weapon) : null
        if (key) last.item = { key, p: (held ?? placed.position).clone(), q: placed.quaternion.clone(), scale: placed.scale.x, model: placed.position.clone() }
      }
      if (model && offset) {
        // The game's own hold: the item turned so its `weapon_pad_offset` marker is upright on the
        // pad, weapons and equipment alike, and turning about up through the center of its
        // bounds (the Grapple's marker sits at its back end; the game spins it about its middle).
        // At the item's ground scale (weapons 1.3, the Grapple 2.75), as the game draws it.
        q.setFromAxisAngle(Y_AXIS, frame * spot.spin + spot.phase)
        q.copy(padItemRotation(offset, q, q))
        if (spot.item?.model !== model) spot.item = { model, offset: centerOffset(model) }
        const item = this.glowOf(model, this.ctx.ink.of(ink[spot.family]), spot.outline)
        const placed = this.models.add(item, p, q, groundScale ?? 1)
        this.stands(place, placed, item)
        // The pad's turning mount: the point `padItemCenter` turns the model about.
        const hold = this.scratch.hold.set(spot.feet.x, spot.feet.y + PAD_BOX_LIFT + BOX_HEIGHT / 2, spot.feet.z)
        onPad(placed, padItemHeldOrigin(hold, offset, q, placed.scale.x, this.scratch.held))
        top = itemTopY(model, p, q, groundScale ?? 1)
      } else if (model) {
        q.setFromAxisAngle(Y_AXIS, frame * spot.spin + spot.phase)
        if (spot.slot === 'equipment' && standing) {
          // An equipment GLB is not authored with the weapon's up: stand the item on its thinnest
          // bounding-box edge (a disc stands on its edge) BEFORE the spin about world up, and
          // center it on the float height.
          q.multiply(standing.rotation)
        }
        // Every floating item turns about its model center, over the pad's center: a weapon
        // turned about its grip swept its barrel past the pad's rim (the S7 on Fortress reached
        // 0.4 u off the kit), and from above read as lying on the floor beside the pad.
        if (spot.slot !== 'equipment') {
          if (spot.item?.model !== model) spot.item = { model, offset: centerOffset(model) }
        }
        const item = this.glowOf(model, this.ctx.ink.of(ink[spot.family]), spot.outline)
        const placed = this.models.add(item, p, q)
        this.stands(place, placed, item)
        onPad(placed)
        top = itemTopY(model, p, q, 1)
      } else {
        q.setFromAxisAngle(Y_AXIS, frame * spot.spin + spot.phase)
        this.poolOf(look).add(p, q, 1, this.ctx.ink.of(ink[spot.family]))
      }
      Object.assign(last, { drawn: model ? 'model' : look === 'solid' ? 'box' : 'ghost', pos: p.clone(), top })
    }
  }

  /** standingOf — the standing correction of an equipment model, measured once per source model. */
  private standingOf(model: THREE.Object3D): { rotation: THREE.Quaternion; center: THREE.Vector3 } {
    let s = this.standings.get(model)
    if (!s) {
      s = standingItemCorrection(model)
      this.standings.set(model, s)
    }
    return s
  }

  /**
   * glowOf — the glow copy of `model`: its materials cloned and self-lit in the family ink, so a
   * floating pad item reads at a distance. The source model keeps its own materials: a power-up
   * pad sharing the model (and a rack weapon) is drawn bare. Its outline takes `outline`'s look,
   * which follows the item (`pickupOutlineTierOf`), so one copy per model holds.
   */
  private glowOf(model: THREE.Object3D, ink: THREE.Color, outline: PickupOutlineTier = 'standard'): THREE.Object3D {
    let glow = this.glows.get(model)
    if (!glow) {
      glow = model.clone()
      const tint = (m: THREE.Material) => {
        const c = glowMaterialOf(m, ink)
        this.glowMaterials.push(c)
        return c
      }
      glow.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return
        o.castShadow = false
        o.material = Array.isArray(o.material) ? o.material.map(tint) : tint(o.material)
      })
      // The game's pickup outline around the floating item (`itemOutline3d`).
      addPickupOutline(glow, outline)
      this.glows.set(model, glow)
      this.whenLinked(glow)
    }
    return this.linkedOr(glow, model)
  }

  /**
   * outlinedOf — `model` with the pickup outline (`itemOutline3d`) and no glow: a rack's weapon is
   * drawn in its own paint, outlined like every pickup (Jordan's Vacancy capture, 2026-11-22). The
   * copy shares the painted model's materials.
   */
  private outlinedOf(model: THREE.Object3D): THREE.Object3D {
    let copy = this.outlined.get(model)
    if (!copy) {
      copy = model.clone()
      addPickupOutline(copy)
      this.outlined.set(model, copy)
      this.whenLinked(copy)
    }
    return this.linkedOr(copy, model)
  }

  /**
   * A weapon rack: the weapon held still at the rack's mount marker (`rackWeaponOffset`,
   * `rackWeaponRotation`), inside the open rack, while the pad's state holds it; no lift, no spin.
   * At the weapon's ground scale, like a pad's weapon: in the capture the VK78 spans about 0.37 u
   * of the 0.46 u rack, its length at 1.3. The rack's doors are the variant layer's (baked shut
   * until their clips are exported); the weapon inside is hidden behind shut doors.
   */
  private paintRack(
    place: number,
    spot: PadSpot,
    rack: RackPose,
    state: PadState,
    ink: Readonly<Record<PadFamily, string>>,
    last: PadDrawn,
  ): void {
    const look = padBoxLook(state)
    if (!look) return
    const { p } = this.scratch
    p.copy(spot.feet).add(rack.offset)
    const source = this.ctx.weaponModel(spot.pad.weapon)
    const model = source ? this.noShadow(this.paintedObject(spot.pad.weapon, source)) : null
    if (model) {
      const scale = this.ctx.weaponGroundScale?.(spot.pad.weapon) ?? 1
      const hold = rackHold(rack, this.ctx.weaponPadOffset?.(spot.pad.weapon) ?? null, scale, p, this.scratch.q)
      const item = this.outlinedOf(model)
      this.stands(place, this.models.add(item, p, hold, scale), item)
      Object.assign(last, { drawn: 'model', pos: p.clone() })
      return
    }
    // The stand-in box (its length along the muzzle), at the same mount.
    this.poolOf(look).add(p, rack.rotation, 1, this.ctx.ink.of(ink[spot.family]))
    Object.assign(last, { drawn: look === 'solid' ? 'box' : 'ghost', pos: p.clone() })
  }

  /** debugRows — what each pad holds and what the last `update` drew (`window.__it3dPickups`). */
  debugRows(): PickupDebugRow[] {
    return this.pads.map((spot) => {
      const at = spot.last?.pos ?? spot.feet
      return {
        pad: spot.index,
        family: spot.slot ?? 'film',
        weaponKey: weaponModelKey(spot.pad.weapon) ?? spot.pad.weapon,
        state: spot.last?.state ?? null,
        visible: !!spot.last?.drawn,
        drawn: spot.last?.drawn ?? null,
        modelLoaded: this.ctx.weaponModel(spot.pad.weapon) !== null,
        // three (x, y up, z) back to Halo (x, y, z up).
        worldPos: [at.x, -at.z, at.y],
      }
    })
  }

  private paintGround(
    frame: number,
    ink: Readonly<Record<PadFamily, string>>,
    specialOnly: boolean,
    includeStarting: boolean,
  ): void {
    const { p } = this.scratch
    const frameCount = this.ctx.doc.frameCount // read each frame: the live path extends the film
    for (const spot of this.groundFor(specialOnly, includeStarting)) {
      if (leavesHandAfterFilm(spot.item, frameCount)) continue
      const look = groundBoxLook(spot.item, frame)
      if (!look) continue
      // A ground weapon keeps its model to the end, undated vanishing included: the box is only
      // the fallback for an absent model.
      const source = this.ctx.weaponModel(spot.item.w)
      const model = source ? this.paintedObject(spot.item.w, source) : null
      const feet = this.groundFeetAt(spot, frame)
      if (model) {
        if (spot.model !== model || !spot.pose) {
          spot.model = model
          spot.pose = groundWeaponPose(model, spot.yaw)
        }
        // Positions only on the recorded motion: the resting orientation is kept while it travels.
        const placed = this.models.add(model, p.copy(feet).setY(feet.y + spot.pose.lift), spot.pose.rotation)
        const place = this.groundPlace.get(spot)
        if (place !== undefined) this.stands(place, placed, model)
        continue
      }
      p.copy(feet).setY(feet.y + BOX_HEIGHT / 2)
      this.poolOf(look).add(p, spot.rot, 1, this.ctx.ink.of(ink[spot.family]))
    }
  }

  /**
   * groundFeetAt: where a ground weapon's feet are at `frame`. Without a recorded motion, or outside
   * its frames, a baked vector (no math); inside, one search and one lerp (`groundWeaponPlaceAt`),
   * shifted by the motion's `dy` so its last sample lands on the resting feet.
   */
  private groundFeetAt(spot: GroundSpot, frame: number): THREE.Vector3 {
    const m = spot.motion
    if (!m || frame >= m.to) return spot.feet
    if (frame <= m.from) return m.start
    const at = groundWeaponPlaceAt(spot.item, frame, this.placeScratch)
    // toThree's axes: game (x, y, z) -> three (x, z, -y).
    return this.groundAt.set(at.x, (at.z ?? 0) + m.dy, -at.y)
  }

  /** The ground weapons kept by the filters: recomputed only when a filter changes. */
  private groundFor(specialOnly: boolean, includeStarting: boolean): readonly GroundSpot[] {
    const key = `${specialOnly}|${includeStarting}`
    if (key !== this.filterKey) {
      this.filterKey = key
      this.shownGround = shownGroundWeapons(this.ctx.doc, specialOnly, includeStarting).flatMap((item) => {
        const spot = this.groundSpots.get(item)
        return spot ? [spot] : []
      })
    }
    return this.shownGround
  }

  private poolOf(look: 'solid' | 'ghost'): InstancePool {
    return look === 'solid' ? this.solidBoxes : this.ghostBoxes
  }

  dispose(): void {
    removeDebugHook(this)
    this.solidBoxes.dispose()
    this.ghostBoxes.dispose()
    this.models.dispose()
    this.places?.dispose()
    // The outlined items the pool copied: their merged hulls' geometries (`itemOutline3d`).
    for (const item of [...this.glows.values(), ...this.outlined.values()]) releasePickupOutline(item)
    this.glows.clear()
    this.outlined.clear()
    for (const m of this.glowMaterials) m.dispose()
    this.glowMaterials.length = 0
    // The painted models (and their placed copies) are ours; the painted materials too (the pool
    // copies' clones share those of the painted copy).
    for (const painted of this.paintedModels) this.ctx.root.remove(painted)
    this.paintedModels.length = 0
    for (const m of this.paintedMaterials) m.dispose()
    this.paintedMaterials.length = 0
    this.painted.clear()
  }
}

/** Room (u) left round an item's measured place (`joinPlaces`), for rounding only. */
const PLACE_SLACK = 0.01

/** The window property of the read-only debug hook, and the layer that currently answers it. */
const DEBUG_HOOK = '__it3dPickups'
let debugOwner: Pickups3dLayer | null = null

/**
 * installDebugHook — `window.__it3dPickups` reads, on each access, the rows of the latest layer
 * (`debugRows`): read-only, a getter with no setter, gone when the layer is disposed.
 */
function installDebugHook(layer: Pickups3dLayer): void {
  if (typeof window === 'undefined') return
  debugOwner = layer
  Object.defineProperty(window, DEBUG_HOOK, {
    configurable: true,
    enumerable: false,
    get: () => debugOwner?.debugRows() ?? [],
  })
}

function removeDebugHook(layer: Pickups3dLayer): void {
  if (typeof window === 'undefined' || debugOwner !== layer) return
  debugOwner = null
  delete (window as unknown as Record<string, unknown>)[DEBUG_HOOK]
}

/** The solid weapon box pool (a weapon whose model is certain but not loaded). */
function solidBoxPool(root: THREE.Object3D, n: number): InstancePool {
  return new InstancePool(root, boxGeometry(), new THREE.MeshLambertMaterial(), n)
}

/** The ghost weapon box pool (uncertain, vanishing). */
function ghostBoxPool(root: THREE.Object3D, n: number): InstancePool {
  return new InstancePool(root, boxGeometry(), new THREE.MeshBasicMaterial({ transparent: true, opacity: GHOST_OPACITY, depthWrite: false }), n)
}

/** A fresh weapon box: each pool gets its own geometry. */
function boxGeometry(): THREE.BoxGeometry {
  return new THREE.BoxGeometry(BOX_LENGTH, BOX_HEIGHT, BOX_WIDTH)
}
