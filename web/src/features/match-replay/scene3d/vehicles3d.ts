// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * vehicles3d.ts — vehicles in the 3D scene, with a box and cone until their models load.
 *
 * What draws is what the 2D draws (`layers/vehiclesPaint.ts`): neither decor, nor map decor, nor
 * a mounted turret (`vehicleIsHidden`); a map element draws with the "no team" ink; a vehicle
 * takes its driver's color, failing that an occupant's, failing that the neutral ink
 * (`vehiclePaintColor`); the display window is `vehicleVisibleAt` and the heading is the
 * sprite's own (`vehicleChassisHeadingAt`). The 3D adds the height and the size
 * (`vehicles3dModel`).
 *
 * The layer also answers to the scene: a player aboard no longer replicates their own position,
 * they stand on their mount (`riderAt`). This response does not follow the layer's toggle:
 * vehicles hidden, an occupant stays aboard rather than sliding in a straight line through walls.
 */
import * as THREE from 'three'

import type { ReplayVehicleTrackReady } from '../../../lib/replay/replayNormalize'
import { vehicleChassisHeadingAt } from '../model/vehiclesAim'
import { vehicleActiveRides, vehicleIsHidden, vehiclePaintColor, vehicleSpriteFamily, vehicleVisibleAt } from '../model/vehiclesLayer'
import type { Action3dInputs } from './action3dInputs'
import { InstancePool } from './actionKit'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { compilePlayerCopy } from './avatar3d'
import type { SceneObject } from './cameraScript3d'
import { xuidsShownIn } from './playerVisibility3d'
import { toThree } from './tracks3d'
import { WeaponModelPool } from './weaponModels3d'
import {
  RIDER_ABOVE_BOTTOM,
  buildRiderIndex,
  riderSeatAt,
  rotateOffset,
  seatOffset,
  vehicleBottomY,
  vehicleSize3d,
  vehicleWorldAt,
  type RiderEpisode,
  type RiderSeat,
  type VehicleSize3d,
} from './vehicles3dModel'

const CAPACITY = 128
// The nose cone: its length and radius (u), capped by the box's width.
const NOSE_LENGTH = 0.35
const NOSE_RADIUS = 0.18
const NOSE_RADIUS_OF_WIDTH = 0.3

const UP = new THREE.Vector3(0, 1, 0)
// Each Warthog variant is its own library model, built with the turret its hlmt variant mounts
// (the chaingun on `default`, the Gauss and rocket turrets on `gauss` and `rocket`; the mount
// rests at its marker, it does not aim). The Razorback draws the Warthog's `unarmed` variant (its
// `razorback` style is not applied).
const VEHICLE_MODELS: Readonly<Record<string, string>> = {
  warthog: 'fe32c0f4', rockethog: 'fe32c0f4-rocket', warthog_gauss: 'fe32c0f4-gauss', razorback: 'fe32c0f4-unarmed',
  mongoose: 'af31ab1a', gungoose: 'af31ab1a', ghost: '5b80c406', scorpion: '0000d3db',
  wasp: 'b65b3b4a', banshee: '000026ed', wraith: '00002706', chopper: '002ba902',
  falcon: '0000254b', shade: '000df0c4', tourelle_auto_bannie: '038df01a',
}
// Families whose chassis differ in shape draw by the film's chassis: the fixed turret is either
// the gatling and mortar post (3a8060e2) or the generic turret (b857fb95); the Shade Turret
// emplacement (c52938d3) carries no family in the film and draws its own base with the Shade gun
// mounted on it (library.go vehicleModelKeys).
const CHASSIS_MODELS: ReadonlySet<string> = new Set(['3a8060e2', 'b857fb95', 'c52938d3'])

/** isWarthog: the life draws a Warthog chassis (any variant: chaingun, Gauss, rocket, Razorback). */
function isWarthog(track: Pick<ReplayVehicleTrackReady, 'family' | 'variant' | 'chassis'>): boolean {
  return vehicleModelKey(track)?.startsWith('fe32c0f4') ?? false
}

/**
 * rideSeat: the seat a ride holds, as the library's `vehicleSeats` index it. The film's own seat
 * when read; a Warthog gunner's ride carries none: the decoder moves it off the turret object onto
 * the chassis with `turret` set and `seat` cleared (third_party/film-decoder replay/vehicle_turrets.go
 * moveTurretRides), and on the Warthog that is seat 2, the gunner (`object-parent-state` i10).
 * A ride with no seat on a model with a single seat holds that seat: the Shade's ride carries none
 * (4d57d447), and the Shade and the fixed turrets have one seat, the gunner's (`shade_d`,
 * `turret_g`; library.go vehicleSeatNames). Null when none of these says.
 */
export function rideSeat(
  track: Pick<ReplayVehicleTrackReady, 'family' | 'variant' | 'chassis'>,
  ride: { seat?: number; turret?: unknown },
  seats?: Readonly<Record<string, unknown>>,
): number | null {
  if (ride.seat != null) return ride.seat
  if (ride.turret && isWarthog(track)) return 2
  const keys = seats ? Object.keys(seats) : []
  return keys.length === 1 ? Number(keys[0]) : null
}

// The game's seat clip for each seat the library places, by chassis model: the seat block's label
// then the pose (`<label>:idle`; the passenger keeps his weapon class, `warthog_p:rifle:idle`).
// Labels read with `libtool tag <vehi> -grep seats` (2026-12-08); the clips are baked on the
// Spartan body (internal/mapmesh spartan.go BodyAnimations).
const SEAT_CLIPS: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  '5b80c406': { 0: 'ghost_d:idle' },
  fe32c0f4: { 0: 'warthog_d:idle', 1: 'warthog_p:rifle:idle', 2: 'warthog_g:idle' },
  '000df0c4': { 0: 'shade_d:idle' },
  c52938d3: { 0: 'shade_d:idle' },
  '3a8060e2': { 0: 'turret_g:idle' },
  b857fb95: { 0: 'turret_g:idle' },
}

/** seatClip: the seat clip of seat `seat` on the life's chassis (any Warthog variant), null without one. */
export function seatClip(track: Pick<ReplayVehicleTrackReady, 'family' | 'variant' | 'chassis'>, seat: number | null): string | null {
  const chassis = vehicleModelKey(track)?.split('-')[0]
  return seat == null || !chassis ? null : (SEAT_CLIPS[chassis]?.[seat] ?? null)
}

/** clipHoldsWeapon: false for a seat clip that names no weapon class (`<label>:idle`, two parts). */
export function clipHoldsWeapon(clip: string): boolean {
  return clip.split(':').length > 2
}

/** vehicleModelKey: the library model a life draws (its family's, else its chassis'), undefined without one. */
export function vehicleModelKey(track: Pick<ReplayVehicleTrackReady, 'family' | 'variant' | 'chassis'>): string | undefined {
  const byFamily = VEHICLE_MODELS[vehicleSpriteFamily(track) ?? '']
  if (byFamily) return byFamily
  const chassis = track.chassis?.toLowerCase()
  return chassis && CHASSIS_MODELS.has(chassis) ? chassis : undefined
}

/** A drawable life, prepared once: its rank in the document and its published kind. */
interface VehicleEntry {
  index: number
  kind: string | undefined
}

/** A vehicle's pose at a frame, in three.js axes. */
interface VehiclePose {
  x: number
  z: number
  /** The ground point: the bottom of the box, and where a game model's origin goes (`vehicleBottomY`). */
  bottom: number
  /** Halo world heading, degrees. */
  heading: number
  size: VehicleSize3d
}

export class Vehicles3dLayer implements ActionLayer3d {
  private readonly bodies: InstancePool
  private readonly noses: InstancePool
  private readonly models: WeaponModelPool
  private readonly tracks: readonly ReplayVehicleTrackReady[]
  private readonly entries: VehicleEntry[]
  private readonly sizes: VehicleSize3d[]
  private readonly riders: Map<string, RiderEpisode[]>
  private poseFrame = Number.NaN
  private readonly poses = new Map<number, VehiclePose | null>()
  private seatFrame = Number.NaN
  private readonly seats = new Map<string, RiderSeat | null>()
  private readonly q = new THREE.Quaternion()
  private readonly p = new THREE.Vector3()
  private readonly s = new THREE.Vector3()

  private readonly ctx: ActionContext

  constructor(ctx: ActionContext) {
    this.ctx = ctx
    this.tracks = ctx.doc.vehicles
    const labels = ctx.doc.vehicleLabels
    const kindOf = (family: string) => labels?.[family]?.kind
    this.sizes = this.tracks.map((t) => vehicleSize3d(vehicleSpriteFamily(t)))
    this.entries = this.tracks.flatMap((t, index) =>
      vehicleIsHidden(t) ? [] : [{ index, kind: t.family ? kindOf(t.family) : undefined }],
    )
    this.riders = buildRiderIndex(this.tracks, kindOf)
    this.bodies = new InstancePool(ctx.root, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), CAPACITY)
    this.bodies.mesh.castShadow = true
    // The cone points toward local +X: the box's heading axis.
    const nose = new THREE.ConeGeometry(1, 1, 12).rotateZ(-Math.PI / 2)
    this.noses = new InstancePool(ctx.root, nose, new THREE.MeshBasicMaterial({ toneMapped: false }), CAPACITY)
    // The map's light on each copy: its probes, lamps and the game's lobe, and the level's reflection
    // where the vehicle stands (audit 2026-12-01 row 5: vehicles had no lamp light at all).
    this.models = new WeaponModelPool(ctx.root, null, {
      baked: () => ctx.baked ?? null,
      reflectionAt: ctx.reflectionAt ?? ctx.probeAt,
      link: compilePlayerCopy,
    })
  }

  /**
   * prepareModels: one lit copy of each model the match's vehicles draw (`vehicleModelKey`), its
   * load waited for, for the warm-up to compile; a model that does not arrive in time is left to its
   * first draw (hidden until linked, `PoolLight.link`).
   */
  async prepareModels(): Promise<THREE.Object3D[]> {
    const loaded = this.ctx.weaponModelLoaded
    if (!loaded || !this.ctx.baked) return []
    const keys = new Set<string>()
    for (const entry of this.entries) {
      const key = vehicleModelKey(this.tracks[entry.index])
      if (key) keys.add(key)
    }
    const models = await Promise.all([...keys].map((key) => loaded(key)))
    return models.flatMap((model) => {
      const copy = model ? this.models.prepare(model) : null
      return copy ? [copy] : []
    })
  }

  update(frame: number): void {
    const inputs = this.ctx.inputs()
    this.bodies.begin()
    this.noses.begin()
    this.models.begin()
    if (inputs.show.vehicles) {
      for (const entry of this.entries) {
        const track = this.tracks[entry.index]
        if (!vehicleVisibleAt(track, frame)) continue
        // A vehicle names its occupants: it shows when one is shown, and when it has none to read.
        if (!xuidsShownIn(this.ctx, vehicleActiveRides(track, frame).map((r) => r.xuid))) continue
        const pose = this.poseAt(entry.index, frame)
        if (pose) {
          const key = vehicleModelKey(track)
          const model = key ? this.ctx.weaponModel(key) : null
          if (model) this.drawModel(pose, model, track)
          else this.draw(pose, this.colorOf(track, entry, frame, inputs))
        }
      }
    }
    this.bodies.end()
    this.noses.end()
  }

  /** objectAt: vehicle `object.index`'s box center at the frame (three axes, a new vector); null for other objects or before it exists. */
  objectAt(object: SceneObject, frame: number): THREE.Vector3 | null {
    if (object.kind !== 'vehicle' || object.index >= this.tracks.length) return null
    const pose = this.poseAt(object.index, frame)
    return pose ? new THREE.Vector3(pose.x, pose.bottom + pose.size.height / 2, pose.z) : null
  }

  riderAt(xuid: string, frame: number): THREE.Vector3 | null {
    const seat = this.seatOf(xuid, frame)
    if (!seat) return null
    const pose = this.poseAt(seat.vehicle, frame)
    if (!pose) return null
    const track = this.tracks[seat.vehicle]
    const ride = vehicleActiveRides(track, frame).find((r) => r.xuid === xuid)
    const key = vehicleModelKey(track)
    const model = key ? this.ctx.weaponModel(key) : null
    const seatIndex = ride ? rideSeat(track, ride, model?.userData.vehicleSeats) : null
    const marker = seatIndex == null ? null : model?.userData.vehicleSeats?.[seatIndex] as [number, number, number] | undefined
    if (model && marker) return this.modelPoint(pose, marker, new THREE.Vector3())
    const { dx, dy } = rotateOffset(seatOffset(seat.order, pose.size), pose.heading)
    // Halo (dx, dy) -> three.js (dx, -dy): the same conversion as `toThree`.
    return new THREE.Vector3(pose.x + dx, pose.bottom + RIDER_ABOVE_BOTTOM, pose.z - dy)
  }

  /**
   * muzzleAt (`VehicleMuzzles`): where the chassis of vehicle slot `slot` (`Shot.v`, the life drawn
   * at `frame`) carries weapon marker `names[i]` (the first it has), instance `instance` modulo
   * their count, at frame `frame` (three axes), written in `out` ('placed'); 'loading' while its
   * model is not loaded, 'none' without a chassis model or a marker (`vehicleMuzzles`, the
   * library's chassis markers; an older library carries none).
   */
  muzzleAt(slot: number, frame: number, names: readonly string[], instance: number, out: THREE.Vector3): 'placed' | 'loading' | 'none' {
    const index = this.lifeAt(slot, frame)
    if (index < 0) return 'none'
    const key = vehicleModelKey(this.tracks[index])
    if (!key) return 'none'
    const model = this.ctx.weaponModel(key)
    if (!model) return 'loading'
    const muzzles = model.userData.vehicleMuzzles as Record<string, [number, number, number][]> | undefined
    const name = muzzles ? names.find((n) => (muzzles[n]?.length ?? 0) > 0) : undefined
    if (!muzzles || !name) return 'none'
    // The shot's own frame, not the drawn one: the pose cache holds the displayed frame.
    const pose = this.computePose(index, frame)
    if (!pose) return 'none'
    const list = muzzles[name]
    this.modelPoint(pose, list[((instance % list.length) + list.length) % list.length], out)
    return 'placed'
  }

  /** riderHeadingAt: the vehicle's heading for a player aboard (degrees, `Point.h` convention). */
  riderHeadingAt(xuid: string, frame: number): number | null {
    const seat = this.seatOf(xuid, frame)
    return seat ? (this.poseAt(seat.vehicle, frame)?.heading ?? null) : null
  }

  riderClipAt(xuid: string, frame: number): string | null {
    const seat = this.seatOf(xuid, frame)
    if (!seat) return null
    const track = this.tracks[seat.vehicle]
    const ride = vehicleActiveRides(track, frame).find((r) => r.xuid === xuid)
    if (!ride) return null
    const key = vehicleModelKey(track)
    const seats = key ? this.ctx.weaponModel(key)?.userData.vehicleSeats : undefined
    return seatClip(track, rideSeat(track, ride, seats))
  }

  /**
   * riderEmptyHandedAt: true when the player aboard holds no weapon of his own at the frame. The
   * driver's and gunner's seat clips carry no weapon class (`ghost_d:idle`, `warthog_d:idle`,
   * `warthog_g:idle`, `shade_d:idle`, `turret_g:idle`, against the passenger's
   * `warthog_p:rifle:idle`): hands on the controls or the turret. False off a vehicle and on a seat
   * whose clip holds a weapon.
   */
  riderEmptyHandedAt(xuid: string, frame: number): boolean {
    const clip = this.riderClipAt(xuid, frame)
    return clip != null && !clipHoldsWeapon(clip)
  }

  dispose(): void {
    this.bodies.dispose()
    this.noses.dispose()
    this.models.dispose()
  }

  /** movers: the vehicle models placed this frame (the TAA's object velocity, `taaMovers3d`). */
  movers(out: THREE.Object3D[]): void {
    for (const copy of this.models.placed()) out.push(copy)
  }

  private drawModel(pose: VehiclePose, model: THREE.Object3D, track: object): void {
    // The model's origin (its ground contact) on the ground point, never its lowest vertex: the
    // Scrap Cannon post's or a Ghost's lowest vertex is not where it stands (`vehicleBottomY`).
    this.p.set(pose.x, pose.bottom, pose.z)
    // The library's vehicle models point along their +X (`gltf(x, y, z) = halo(x, z, -y)`: the
    // Warthog's turret marker sits behind its driver seat, the Ghost's guns ahead of its pilot), the
    // same axis as the box's nose: the heading turns them as is. A half turn added here (2026-11-18 to
    // 2026-12-08) drew every vehicle backward under its correctly facing driver.
    this.q.setFromAxisAngle(UP, pose.heading * Math.PI / 180)
    this.models.add(model, this.p, this.q, 1, track)
  }

  /** modelPoint: a point of the drawn model's frame (a marker, Halo axes) in the world, at pose `pose`. */
  private modelPoint(pose: VehiclePose, marker: readonly [number, number, number], out: THREE.Vector3): THREE.Vector3 {
    out.set(...toThree(...marker)).applyAxisAngle(UP, pose.heading * Math.PI / 180)
    return out.add(this.p.set(pose.x, pose.bottom, pose.z))
  }

  /** lifeAt: the drawable life of vehicle slot `slot` shown at `frame` (else its first), -1 without one. */
  private lifeAt(slot: number, frame: number): number {
    let first = -1
    for (const { index } of this.entries) {
      const t = this.tracks[index]
      if (t.slot !== slot) continue
      if (vehicleVisibleAt(t, frame)) return index
      if (first < 0) first = index
    }
    return first
  }

  private colorOf(track: ReplayVehicleTrackReady, entry: VehicleEntry, frame: number, inputs: Action3dInputs): THREE.Color {
    const css = vehiclePaintColor(track, frame, entry.kind, inputs, {
      neutral: inputs.inks.neutral,
      mapElement: inputs.inks.zone.fill,
    })
    return this.ctx.ink.of(css)
  }

  private draw(pose: VehiclePose, color: THREE.Color): void {
    const { length, width, height } = pose.size
    const h = (pose.heading * Math.PI) / 180
    this.q.setFromAxisAngle(UP, h)
    const midY = pose.bottom + height / 2
    this.bodies.add(this.p.set(pose.x, midY, pose.z), this.q, this.s.set(length, height, width), color)
    const reach = length / 2 + NOSE_LENGTH / 2
    const r = Math.min(NOSE_RADIUS, width * NOSE_RADIUS_OF_WIDTH)
    this.p.set(pose.x + Math.cos(h) * reach, midY, pose.z - Math.sin(h) * reach)
    this.noses.add(this.p, this.q, this.s.set(NOSE_LENGTH, r, r), color)
  }

  /** seatOf: a player's mount, re-read once per whole frame. */
  private seatOf(xuid: string, frame: number): RiderSeat | null {
    const whole = Math.floor(frame)
    if (whole !== this.seatFrame) {
      this.seatFrame = whole
      this.seats.clear()
    }
    let seat = this.seats.get(xuid)
    if (seat === undefined) {
      seat = riderSeatAt(this.riders.get(xuid), this.tracks, whole)
      this.seats.set(xuid, seat)
    }
    return seat
  }

  /** poseAt: a life's pose at the exact frame, shared between drawing and its occupants. */
  private poseAt(index: number, frame: number): VehiclePose | null {
    if (frame !== this.poseFrame) {
      this.poseFrame = frame
      this.poses.clear()
    }
    let pose = this.poses.get(index)
    if (pose === undefined) {
      pose = this.computePose(index, frame)
      this.poses.set(index, pose)
    }
    return pose
  }

  private computePose(index: number, frame: number): VehiclePose | null {
    const track = this.tracks[index]
    const world = vehicleWorldAt(track, frame)
    if (!world) return null
    const [x, y, z] = toThree(world.x, world.y, world.z)
    // The sample is at the height of a biped's origin standing by the vehicle: its feet are
    // `originAboveFloor` lower, and that is where the box touches the ground.
    const floor = this.ctx.ground.floorY(world.x, world.y, world.z)
    return {
      x,
      z,
      bottom: vehicleBottomY(y - this.ctx.originAboveFloor, floor),
      heading: vehicleChassisHeadingAt(track, frame),
      size: this.sizes[index],
    }
  }
}
