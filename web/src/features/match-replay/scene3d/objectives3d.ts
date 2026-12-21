// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * objectives3d.ts — THE MODE'S OBJECTIVES IN THE 3D SCENE: zones, markers, flags, skull, bomb,
 * VIP crown.
 *
 * The rules are the 2D's own, read by `objectives3dModel`; this layer only places things:
 *  - a ZONE is a flat outline (a circle of its radius, or a rectangle of its half-sides along
 *    `fwd`) and a wall, tinted by the known owner. The wall is the one its OBJECT draws in game
 *    (`zoneWallKind`, by the served mvar type id): a KOTH Capture Zone's is the hill wall
 *    (`zoneWall3d`), a Stronghold Capture Zone's the Strongholds wall (`strongholdWall3d`), both
 *    spanning the zone's DownZ to UpZ; any other zone keeps a low translucent wall at ground level;
 *  - a MARKER (spawn, pad, delivery) is a thin pole of `MARKER_HEIGHT`; a CTF base
 *    has none once the flag model is drawn (`markersToDraw`);
 *  - a FLAG is the game's model (the flag's `weap`, `flagObjectIdOf`): in its carrier's hand (the
 *    held weapon, `heldWeapon3d`), otherwise standing on the ground, on its base or wherever it
 *    fell. The base's pedestal is a map variant object, placed with it;
 *  - the SKULL (the Oddball) is the game's model (its `weap`, `skullObjectIdOf`) standing on the
 *    ground, a sphere while the model is not loaded; carried, it is in its carrier's hand (the held
 *    weapon). The BOMB is a box, the CROWN a cone: above the carrier, or on the ground for the bomb;
 *  - each game model it places (the ball, a flag) is listed for the frame (`placedObjects`): the
 *    idle effects layer draws the object's attached effects on it (`weaponIdleEffects3d`).
 *
 * A carried object follows its carrier's 3D feet (`playerFeet`, including a vehicle); when the
 * 3D does not place them but the 2D does (the window after death), it is placed at the 2D point.
 * The 2D's carried-object blinking has no equivalent here: a batch has only one opacity.
 *
 * Halo world units (see `tracks3d`).
 */
import { drawOnce } from './singlePass3d'
import * as THREE from 'three'
import type { FilmAllegiance } from '@/lib/replay/filmAllegiance'
import { frameToMs, msToFrames, type XY } from '@/lib/replay/replayLogic'

import type { ObjectiveElementReady } from '../layers/objectivesLayer'
import type { ReplayInks } from '../layers/useReplayInks'
import { vipActiveAt } from '../layers/vipCrownLayer'
import { flagSpanAt } from '../layers/flagCarriesLayer'
import type { FlagNavState } from './objectiveNavpointModel3d'
import { flagObjectIdOf, skullObjectIdOf } from '../model/weaponInHand'
import type { CarrierPosAt } from '../model/carriedGlyphPlace'
import { buildCarrierPosAt } from '../model/carrierPosition'
import { skullSocle } from '../model/skullPresence'
import type { Action3dInputs } from './action3dInputs'
import { InstancePool } from './actionKit'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { applyWeaponCoating } from './avatar3d'
import { BODY_CENTER, HEAD_TOP } from './body3d'
import { linkThenShow } from './compileReady3d'
import type { SceneObject } from './cameraScript3d'
import { flagBannerInk } from './flagBanner3d'
import { FlagBoundaries } from './flagBoundary3d'
import { standingWeaponPose } from './groundWeaponPose3d'
import { flagVariantOf } from './objectiveEffects3dModel'
import {
  bombExplosionsOf,
  bombPlaceAt,
  flagDroppedAt3d,
  flagPlaceAt3d,
  markersToDraw,
  objectivesShown,
  prepareFlag,
  prepareObjectives,
  sideInkOf,
  skullPlaceAt,
  strongholdWallStateAt,
  zoneDisplayInkAt,
  zoneGlyphOf,
  zoneOwnedAt,
  zoneSpanAt,
  zoneWallKind,
  type FeetZAt,
  type LooseFall,
  type Objectives3dFamilies,
  type Objectives3dShown,
  type ObjectPlace,
  type PreparedFlag,
  type PreparedObjectives,
  type PreparedZone,
  type SkullSources,
  type ZoneInks,
} from './objectives3dModel'
import { toThree } from './tracks3d'
import { WeaponModelPool, weaponModelKey } from './weaponModels3d'
import { zoneOutlineGeometry, zoneWallGeometry } from './zoneOutline3d'
import { ZoneWalls } from './zoneWall3d'
import { StrongholdWalls, type StrongholdWallInputs } from './strongholdWall3d'
import { gaugeRampAt, ZONE_GAUGE_HOLD_MS, zoneGaugeAt } from '../layers/zoneStatesLayer'

/** The longest the load waits for an objective's model and paint (prepareModels), as `pickups3d` does its items. */
const PREPARE_WAIT_MS = 15_000
/** Minimum radius of a zone cylinder (u): a degenerate zone stays visible. */
const ZONE_MIN_RADIUS = 0.2
/** A marker's pole (u). */
const MARKER_HEIGHT = 1
const MARKER_RADIUS = 0.03
/** A carried object floats this far above the top of the head (u). */
const CARRIED_GAP = 0.08
/** The skull (~21cm, the game model's size), the bomb (width, height, depth), the crown (u). */
const SKULL_RADIUS = 0.035
const BOMB_SIZE = { w: 0.3, h: 0.18, d: 0.22 }
const CROWN_RADIUS = 0.12
const CROWN_HEIGHT = 0.2
const CROWN_SIDES = 5
/** Batch caps. */
const ZONE_CAP = 64
const MARKER_CAP = 64
const CROWN_CAP = 8

const Y_AXIS = new THREE.Vector3(0, 1, 0)

/**
 * What the page passes to the layer in addition to the common context.
 *
 * - `allegiance`: `model.allegiance`, the same one the 2D layers use (`useZoneStates`,
 *   `useReplayFlagCarries`, `useReplayVipCrown`); it carries the viewpoint.
 * - `families`: the drawer's per-family toggles (`showFlagCarries`, `showVipCrown`,
 *   `showSkullCarrier`, `showBombCarrier`), re-read every frame. When absent, `show.objectives`
 *   drives all of them (see `objectivesShown`).
 */
export interface Objectives3dPage {
  allegiance: Pick<FilmAllegiance, 'ofTeam' | 'ofXuid'>
  families?: () => Objectives3dFamilies
}

/**
 * One game model of an objective object the layer placed this frame (`Objectives3dLayer.placedObjects`):
 * the idle effects layer draws the object's attached effects on it, at its markers.
 */
export interface PlacedObjective {
  /** Its weapon library key (`weaponModelKey`): the object's `idle_effects` entry. */
  key: string
  /** The placed copy: its world matrix is the effects' anchor frame (model space, glTF axes). */
  object: THREE.Object3D
  /** The model variant whose effects it shows (a flag's team, `flagVariantOf`); null: the default one (`idleEffectShown`). */
  variant: string | null
  /**
   * The color its effect's particles are multiplied by: a flag's side ink (`flagBannerInk`, the
   * cloth's), null: the effect's own color. INFERRED, as the cloth's (`flagBanner3d` header).
   */
  ink: THREE.Color | null
}

/** A zone shown at a frame, with its waypoint glyph (`Objectives3dLayer.zoneMarks`). */
export interface ZoneMark {
  /** "zone:<index in the served zone order>". */
  key: string
  /** The navpoint's control_point state: "koth" or "a".."f". */
  glyph: string
  /** The owning team, null for nobody's zone. */
  owner: number | null
  at: THREE.Vector3
  /** The zone's volume (Halo axes): who stands in it (`zoneDock3d.insideZone`). */
  volume: ObjectiveElementReady
  /** The capture meter's fill (0..1) while its gauge runs, null at rest (`zoneStates[].gauge`). */
  progress: number | null
  /** The side pushing the meter (the owner while it drains), null when the film names none. */
  capturingTeam: number | null
}

/** A CTF flag or the Oddball in play at a frame (`Objectives3dLayer.objectiveMarks`). */
export interface ObjectiveMark {
  kind: 'flag' | 'ball'
  /** The flag's team; null for the ball. */
  team: number | null
  /** Its carrier, null while it is on the ground. */
  carrier: string | null
  /** Its center as `objectAt` places it: carried, the carrier's body center (three axes). */
  at: THREE.Vector3
  /**
   * The object's drawn model this frame: the copy placed on the ground, or the one in its carrier's
   * hand (`drawnWeapon`); null when none is drawn (the waypoint then stands at `at`).
   */
  model: THREE.Object3D | null
  /** Its library model key (the weapon index's `navpoint_markers` key), null when unknown. */
  modelKey: string | null
  /** A flag's span state now (home, dropped, carried); null for the ball. */
  flagState?: FlagNavState | null
  /** A dropped flag's span start frame and the film's return gauge now (`flagSpanAt`). */
  spanT0?: number
  returnProgress?: number | null
}

/** The batches of a zone's opacity: circular and rectangular outlines, and their walls. */
class ZoneVolumes {
  private readonly cyl: InstancePool
  private readonly box: InstancePool
  private readonly wallCyl: InstancePool
  private readonly wallBox: InstancePool
  /** The KOTH Capture Zones' walls: the game's boundary shader. */
  readonly hillWalls: ZoneWalls
  /** The Stronghold Capture Zones' walls: the game's boundary shader. */
  readonly strongholdWalls: StrongholdWalls
  private readonly fade: THREE.DataTexture
  private readonly q = new THREE.Quaternion()
  private readonly p = new THREE.Vector3()
  private readonly s = new THREE.Vector3()

  constructor(parent: THREE.Object3D) {
    const cyl = zoneOutlineGeometry('cylinder')
    const box = zoneOutlineGeometry('box')
    this.cyl = new InstancePool(parent, cyl, volumeMaterial(0.9), ZONE_CAP)
    this.box = new InstancePool(parent, box, volumeMaterial(0.9), ZONE_CAP)
    this.fade = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255, 255, 0, 255, 255]), 1, 2)
    this.fade.magFilter = THREE.LinearFilter
    this.fade.minFilter = THREE.LinearFilter
    this.fade.needsUpdate = true
    const wallMaterial = () => drawOnce(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.3, alphaMap: this.fade, depthWrite: false, side: THREE.DoubleSide }))
    this.wallCyl = new InstancePool(parent, zoneWallGeometry('cylinder'), wallMaterial(), ZONE_CAP)
    this.wallBox = new InstancePool(parent, zoneWallGeometry('box'), wallMaterial(), ZONE_CAP)
    this.hillWalls = new ZoneWalls(parent)
    this.strongholdWalls = new StrongholdWalls(parent)
  }

  begin(): void {
    this.cyl.begin()
    this.box.begin()
    this.wallCyl.begin()
    this.wallBox.begin()
    this.hillWalls.begin()
    this.strongholdWalls.begin()
  }

  /**
   * add draws zone `e`'s outline on the floor and its wall: the game's when its object has one
   * (`wall`: the hill wall owned or neutral, or the Strongholds wall's inputs), placed at its own
   * origin; any other zone's is the low flat wall.
   */
  add(e: ObjectiveElementReady, color: THREE.Color, floor: number, wall: { hill: { owned: boolean } } | { stronghold: StrongholdWallInputs } | null): void {
    if (wall && 'hill' in wall) this.hillWalls.add(e, color, wall.hill.owned ? 1 : 0)
    else if (wall) this.strongholdWalls.add(e, wall.stronghold)
    this.p.set(...toThree(e.x, e.y, floor + 0.02))
    if (e.family === 'cylinder') {
      const r = Math.max(e.radius, ZONE_MIN_RADIUS)
      this.cyl.add(this.p, null, this.s.set(r, 1, r), color)
      if (!wall) this.wallCyl.add(this.p, null, this.s.set(r, 0.45, r), color)
      return
    }
    // The box's local X axis follows `fwd`: Halo (x, y) becomes (x, -y) in the three.js plane.
    this.q.setFromAxisAngle(Y_AXIS, Math.atan2(e.fwd.y, e.fwd.x))
    this.box.add(this.p, this.q, this.s.set(2 * e.halfX, 1, 2 * e.halfY), color)
    if (!wall) this.wallBox.add(this.p, this.q, this.s.set(2 * e.halfX, 0.45, 2 * e.halfY), color)
  }

  /** end shows this frame's zones; `seconds` is the game time the game's walls animate on. */
  end(seconds: number): void {
    this.cyl.end()
    this.box.end()
    this.wallCyl.end()
    this.wallBox.end()
    this.hillWalls.end(seconds)
    this.strongholdWalls.end(seconds)
  }

  dispose(): void {
    this.cyl.dispose()
    this.box.dispose()
    this.wallCyl.dispose()
    this.wallBox.dispose()
    this.hillWalls.dispose()
    this.strongholdWalls.dispose()
    this.fade.dispose()
  }
}

function volumeMaterial(opacity: number): THREE.Material {
  return drawOnce(new THREE.MeshBasicMaterial({ transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }))
}

/** A pole: a thin cylinder, base at y = 0. */
function poleGeometry(radius: number, height: number): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(radius, radius, height, 8).translate(0, height / 2, 0)
}

/** The mode's objectives layer. */
export class Objectives3dLayer implements ActionLayer3d {
  private readonly volumes: ZoneVolumes
  /** The dropped flags' boundaries (`flagBoundary3d`), made at load for a film with flags; null otherwise. */
  private readonly boundaries: FlagBoundaries | null
  private readonly markers: InstancePool
  /** Flags and the ball placed on the ground: copies of the game's models. */
  private readonly objectModels: WeaponModelPool
  /** This film's flag `weap`, null with no carry naming one. */
  private readonly flagId: string | null
  /** This film's Oddball `weap`, null with no carry naming one; and its library key. */
  private readonly skullId: string | null
  private readonly skullKey: string | null
  /**
   * The painted form of each source model out of hand (its default-style coat, `armory.objectCoat`,
   * the rule `pickups3d.paintedObject` draws pad and ground weapons by): the flag pole and the
   * ball are painted materials (`extras.surfaceBrute`, the flag's list `45ba2635`), and drawn
   * bare they showed the raw model, a flat pale surface with no texture.
   */
  private readonly painted = new Map<THREE.Object3D, THREE.Object3D>()
  /** The painted materials, disposed with the layer (a painted copy's pool clones share them). */
  private readonly paintedMaterials: THREE.Material[] = []
  /** The painted copies whose programs are linked (`linkThenShow`); until then the bare model draws. */
  private readonly linkedCopies = new WeakSet<THREE.Object3D>()
  /** Each painted copy's link: resolves when it joins `linkedCopies` (awaited at load). */
  private readonly copyReady = new WeakMap<THREE.Object3D, Promise<void>>()
  /** The model keys whose paint this layer has asked for (once per key). */
  private readonly paintRequested = new Set<string>()
  /** Each loaded model's standing pose, measured once on the bare model. */
  private readonly poses = new WeakMap<THREE.Object3D, ReturnType<typeof standingWeaponPose>>()
  /** The game models of objects placed this frame (`placedObjects`). */
  private readonly placed: PlacedObjective[] = []
  /** This frame's placed copy of each objective out of hand, by waypoint key ("flag:0", "ball"). */
  private readonly groundModels = new Map<string, THREE.Object3D>()
  /** The stand-in sphere of the ball, while its model is not loaded. */
  private readonly skull: InstancePool
  private readonly bomb: InstancePool
  private readonly crowns: InstancePool
  private readonly posOf: CarrierPosAt
  private readonly zOf: FeetZAt

  private readonly flags: PreparedFlag[]
  private readonly skullSources: SkullSources
  private readonly explosions: readonly number[] | null
  private readonly v = new THREE.Vector3()
  private prepared: { from: readonly ObjectiveElementReady[]; value: PreparedObjectives } | null = null
  private readonly ctx: ActionContext
  private readonly page: Objectives3dPage

  constructor(ctx: ActionContext, page: Objectives3dPage) {
    this.ctx = ctx
    this.page = page
    const doc = ctx.doc
    this.posOf = buildCarrierPosAt(doc)
    this.zOf = (xuid, f) => {
      const s = ctx.tracks.sample(xuid, f) ?? ctx.tracks.lastLifeBefore(xuid, f)
      return s ? s.z - ctx.originAboveFloor : null
    }

    this.flags = doc.flagCarries.map(prepareFlag)
    this.flagId = flagObjectIdOf(doc)
    this.skullId = skullObjectIdOf(doc)
    this.skullKey = this.skullId ? weaponModelKey(this.skullId) : null
    this.skullSources = { lives: doc.objectiveObjects, carries: doc.skullCarries, socle: skullSocle(doc.objectiveObjects) }
    this.explosions = bombExplosionsOf(doc)
    this.volumes = new ZoneVolumes(ctx.root)
    // Made at load, hidden (no instance) until a flag lies dropped: the warm-up links and draws it.
    this.boundaries = this.flags.length > 0 ? new FlagBoundaries(ctx.root) : null
    this.markers = new InstancePool(ctx.root, poleGeometry(MARKER_RADIUS, MARKER_HEIGHT), new THREE.MeshLambertMaterial(), MARKER_CAP)
    this.objectModels = new WeaponModelPool(ctx.root)
    this.skull =new InstancePool(ctx.root, new THREE.SphereGeometry(SKULL_RADIUS, 16, 12), new THREE.MeshLambertMaterial(), 1)
    this.bomb = new InstancePool(
      ctx.root,
      new THREE.BoxGeometry(BOMB_SIZE.w, BOMB_SIZE.h, BOMB_SIZE.d),
      new THREE.MeshLambertMaterial(),
      1,
    )
    const crown = new THREE.ConeGeometry(CROWN_RADIUS, CROWN_HEIGHT, CROWN_SIDES).translate(0, CROWN_HEIGHT / 2, 0)
    this.crowns = new InstancePool(ctx.root, crown, new THREE.MeshLambertMaterial(), CROWN_CAP)
  }

  update(frame: number): void {
    const inputs = this.ctx.inputs()
    const shown = objectivesShown(inputs.show.objectives, this.page.families?.() ?? null)
    this.begin()
    if (shown.zones) this.paintZones(frame, inputs, shown.flags)
    if (shown.flags) this.paintFlags(frame, inputs)
    this.paintCarriedObjects(frame, inputs.inks, shown)
    this.end(frame)
  }

  /**
   * prepareEffects: a match whose zones draw the game's walls reads their textures and puts the
   * scene snapshot's probe in the scene now, before the warm-up (`ZoneWalls.prepare`,
   * `StrongholdWalls.prepare`; their textures are counted by `indexReads`, which the warm-up waits for).
   */
  async prepareEffects(): Promise<void> {
    const kinds = new Set(this.objectives(this.ctx.inputs().mapObjectives).zones.map((z) => zoneWallKind(z.e)))
    const loads: Promise<void>[] = []
    if (kinds.has('hill')) loads.push(this.volumes.hillWalls.prepare())
    if (kinds.has('stronghold')) loads.push(this.volumes.strongholdWalls.prepare())
    if (this.boundaries) loads.push(this.boundaries.prepare())
    await Promise.all(loads)
  }

  /**
   * prepareModels: the ball's and the flag's models, loaded and painted now, each copied (hidden, in
   * the pool) in the form its first draw takes, so the warm-up compiles it (CLAUDE.md, "made at
   * load"). Bounded at PREPARE_WAIT_MS: a model or paint that is later is left to its first draw
   * (the bare model until the painted copy is linked). The flag dressed with each team's banner
   * (`flagBanner3d`) is its own source: dressed and painted here too, both linked before this
   * resolves, so the first frame hands out the painted dressed copy the pool already holds (they
   * were made at the countdown: two late `objective-copy` groups, Aquarius 2026-12-21).
   */
  async prepareModels(): Promise<THREE.Object3D[]> {
    const loaded = this.ctx.weaponModelLoaded
    if (!loaded) return []
    const armory = this.ctx.armory?.() ?? null
    const deadline = new Promise<null>((resolve) => setTimeout(() => resolve(null), PREPARE_WAIT_MS))
    const copies = await Promise.all([this.skullId, this.flagId].map(async (id) => {
      if (!id) return []
      const model = await Promise.race([loaded.call(this.ctx, id), deadline])
      if (!model) return []
      const key = weaponModelKey(id)
      if (armory && key) {
        this.paintRequested.add(key)
        await Promise.race([armory.paintObject(key, model), deadline])
      }
      this.paintedObject(key, model)
      const out = [this.objectModels.prepare(this.painted.get(model) ?? model)]
      if (id === this.flagId) out.push(...await this.prepareDressedFlags(id, key, model, deadline))
      return out
    }))
    return copies.flat().filter((c): c is THREE.Object3D => c !== null)
  }

  /**
   * prepareDressedFlags: for each team whose flag this film places, the flag dressed with its
   * banner and painted (`paintedObject` on the dressed source), waited for until linked, and one
   * pool copy of it for the warm-up; bounded by `deadline` like the rest of `prepareModels`.
   */
  private async prepareDressedFlags(id: string, key: string | null, model: THREE.Object3D, deadline: Promise<null>): Promise<(THREE.Object3D | null)[]> {
    const dressedLoaded = this.ctx.flagModelLoaded
    if (!dressedLoaded) return []
    const teams = [...new Set(this.flags.map((f) => f.carry.team))]
    return Promise.all(teams.map(async (team) => {
      const dressed = await Promise.race([dressedLoaded.call(this.ctx, id, team), deadline])
      if (!dressed || dressed === model) return null
      this.paintedObject(key, dressed)
      const copy = this.painted.get(dressed)
      if (copy) await Promise.race([this.copyReady.get(copy) ?? Promise.resolve(), deadline])
      return this.objectModels.prepare(copy ?? dressed)
    }))
  }

  /**
   * paintedObject: the painted form of `model` (library key `key`), its default-style coat
   * (`armory.objectCoat`), as `pickups3d.paintedObject` paints pad and ground weapons; the bare
   * model while the coat is pending, its copy's programs are linking, or with no weapon library.
   */
  private paintedObject(key: string | null, model: THREE.Object3D): THREE.Object3D {
    const armory = this.ctx.armory?.() ?? null
    if (!armory || !key) return model
    if (!this.paintRequested.has(key)) {
      this.paintRequested.add(key)
      void armory.paintObject(key, model)
    }
    const coat = armory.objectCoat(key, model)
    if (!coat) return model
    let copy = this.painted.get(model)
    if (!copy) {
      copy = model.clone()
      for (const m of applyWeaponCoating(copy, coat).values()) {
        // The map's baked light, as on a pad's painted item (`pickups3d.paintedObject`).
        this.ctx.baked?.apply(m)
        this.paintedMaterials.push(m)
      }
      this.painted.set(model, copy)
      const made = copy
      let linked!: () => void
      this.copyReady.set(made, new Promise<void>((resolve) => { linked = resolve }))
      if (linkThenShow(made, () => { this.linkedCopies.add(made); linked() }, false, 'objective-copy')) {
        this.linkedCopies.add(made)
        linked()
      }
    }
    return this.linkedCopies.has(copy) ? copy : model
  }

  /**
   * placedObjects: the game models of the objective objects placed this frame (the ball on the
   * ground, a flag out of hand), for their attached effects; read after `update`, valid until the next.
   */
  placedObjects(): readonly PlacedObjective[] {
    return this.placed
  }

  private begin(): void {
    this.volumes.begin()
    this.boundaries?.begin()
    for (const p of this.instancePools()) p.begin()
    this.objectModels.begin()
    this.placed.length = 0
    this.groundModels.clear()
  }

  /** standingPose: model `model`'s standing pose (`standingWeaponPose`), measured once. */
  private standingPose(model: THREE.Object3D): ReturnType<typeof standingWeaponPose> {
    let pose = this.poses.get(model)
    if (!pose) this.poses.set(model, (pose = standingWeaponPose(model)))
    return pose
  }

  /** placeObject: a copy of `model` (library key `key`) placed and listed for its effects; the copy. */
  private placeObject(key: string | null, model: THREE.Object3D, at: THREE.Vector3, rotation: THREE.Quaternion, variant: string | null, ink: THREE.Color | null): THREE.Object3D {
    const object = this.objectModels.add(this.paintedObject(key, model), at, rotation)
    if (key) this.placed.push({ key, object, variant, ink })
    return object
  }

  private end(frame: number): void {
    const seconds = frameToMs(frame, this.ctx.doc) / 1000
    this.volumes.end(seconds)
    this.boundaries?.end(seconds)
    for (const p of this.instancePools()) p.end()
  }

  private instancePools(): InstancePool[] {
    return [this.markers, this.skull, this.bomb, this.crowns]
  }

  /** The prepared objectives, remade only when the page serves another list. */
  private objectives(list: readonly ObjectiveElementReady[]): PreparedObjectives {
    if (this.prepared?.from !== list) this.prepared = { from: list, value: prepareObjectives(list, this.ctx.doc) }
    return this.prepared.value
  }

  private paintZones(frame: number, inputs: Action3dInputs, flagsShown: boolean): void {
    const { inks } = inputs
    const k: ZoneInks = {
      // Zones are in the world: the side's disposition in-world color.
      inkOf: sideInkOf(this.page.allegiance, inks.teamWorldOf),
      neutral: inks.zone.fill,
    }
    const prepared = this.objectives(inputs.mapObjectives)
    const holdFrames = msToFrames(ZONE_GAUGE_HOLD_MS, this.ctx.doc)
    for (const z of prepared.zones) {
      const ink = zoneDisplayInkAt(z, frame, k)
      if (ink === null) continue
      // shortcut: a horizontal outline on sloped ground, hug the terrain once its trace is available.
      const floor = this.ctx.ground.floorY(z.e.x, z.e.y, z.e.z) ?? z.e.z
      // The zone's letter is the game's waypoint glyph (objectiveNavpoints3d), not a label here.
      this.volumes.add(z.e, this.ctx.ink.of(ink), floor, this.gameWallOf(z, frame, k, holdFrames))
    }
    for (const e of markersToDraw(prepared.markers, flagsShown && this.flagModel() !== null)) {
      this.v.set(...toThree(e.x, e.y, e.z))
      this.markers.add(this.v, null, 1, this.ctx.ink.of(k.inkOf(e.team) ?? k.neutral))
    }
  }

  /**
   * gameWallOf: the game's wall for zone `z` at `frame` (`zoneWallKind`), null for the flat wall. A
   * load path that never prepared the effects asks the wall's textures now (idempotent).
   */
  private gameWallOf(z: PreparedZone, frame: number, k: ZoneInks, holdFrames: number): { hill: { owned: boolean } } | { stronghold: StrongholdWallInputs } | null {
    const kind = zoneWallKind(z.e)
    if (kind === 'hill') {
      void this.volumes.hillWalls.prepare()
      return { hill: { owned: zoneOwnedAt(z, frame, k) } }
    }
    if (kind !== 'stronghold') return null
    void this.volumes.strongholdWalls.prepare()
    const s = strongholdWallStateAt(z, frame, k, holdFrames)
    if (!s) return null
    const rgb = (css: string | null): [number, number, number] => {
      if (css === null) return [0, 0, 0] // not read by the state (its weight is 0)
      const c = this.ctx.ink.of(css)
      return [c.r, c.g, c.b]
    }
    return {
      stronghold: {
        team: rgb(s.team),
        opposing: rgb(s.opposing),
        neutralCapturing: s.neutralCapturing,
        capturingCaptured: s.capturingCaptured,
        capturedContested: s.capturedContested,
      },
    }
  }

  /**
   * Flags out of hand: the game's model standing on the ground, with its team's banner
   * (`flagBanner3d`). The one held by a carrier the 3D places is in their hand (`heldWeapon3d`);
   * a carrier it does not place leaves it on the ground under their 2D point. While the model is
   * not loaded, nothing. The standing pose is measured on the bare model (the banner hangs above its foot).
   */
  private paintFlags(frame: number, inputs: Action3dInputs): void {
    const model = this.flagModel()
    if (!model || !this.flagId) return
    const pose = this.standingPose(model)
    const key = weaponModelKey(this.flagId)
    for (const f of this.flags) {
      const place = flagPlaceAt3d(f, frame, this.posOf, this.zOf)
      if (!place || (place.on === 'carrier' && this.ctx.playerFeet(place.xuid, frame))) continue
      const at = place.on === 'floor' ? this.floorAt(place.at, place.hint, place.fall) : this.floorUnderCarrier(place.xuid, frame)
      if (!at) continue
      // A flag lying where it fell: the game's boundary around it (`flagBoundary3d`), its origin on
      // the floor, in its team's in-world ink as an owned hill wall takes its owner's. It is keyed
      // on the flag's drawn origin, so during the fall (`looseObjectAt`) it rides the falling flag
      // and settles with it at rest. The flag keeps its upright standing pose while it falls: the
      // film records no rotation for a loose flag.
      if (this.boundaries && place.on === 'floor' && flagDroppedAt3d(f, frame)) {
        const css = sideInkOf(this.page.allegiance, inputs.inks.teamWorldOf)(f.carry.team)
        if (css !== null) this.boundaries.add(at, this.ctx.ink.of(css))
      }
      at.y += pose.lift
      const ink = flagBannerInk(inputs, f.carry.team, this.ctx.ink)
      // Its effects are its team's variant's, tinted by the cloth's ink (`weaponIdleEffects3d`).
      const object = this.placeObject(key, this.ctx.flagModel(this.flagId, f.carry.team, ink) ?? model, at, pose.rotation, flagVariantOf(f.carry.team), ink)
      this.groundModels.set(`flag:${f.carry.team}`, object)
    }
  }

  /** The game's flag model once loaded, null before or without a flag in this film. */
  private flagModel(): THREE.Object3D | null {
    return this.flagId ? this.ctx.weaponModel(this.flagId) : null
  }

  /** The game's Oddball model once loaded, null before or without a carried ball in this film. */
  private skullModel(): THREE.Object3D | null {
    return this.skullId ? this.ctx.weaponModel(this.skullId) : null
  }

  /**
   * The bomb and the crowns: above the carrier, or on the ground. The skull: on the ground only,
   * once carried it is in its carrier's hand (held weapon, `heldWeapon3d`). On the ground it is the
   * game's model standing on its lowest point, as a flag is; the sphere stands in until it loads.
   * Thrown or dropped, it flies along its recorded samples (`skullPlaceAt`, `looseObjectAt`) in the
   * same standing pose: the film records no rotation for the ball.
   */
  private paintCarriedObjects(frame: number, inks: ReplayInks, shown: Objectives3dShown): void {
    const objectInk = this.ctx.ink.of(inks.neutral)
    const skull = skullPlaceAt(this.skullSources, frame, this.posOf, this.zOf)
    if (skull && skull.on === 'floor' && shown.skullFree) {
      const model = this.skullModel()
      const at = this.placeOf(skull, frame)
      if (model && at) {
        const pose = this.standingPose(model)
        at.y += pose.lift
        this.groundModels.set('ball', this.placeObject(this.skullKey, model, at, pose.rotation, null, null))
      } else this.addCentered(this.skull, at, SKULL_RADIUS, objectInk)
    }
    if (shown.bombCarrier) {
      const bomb = bombPlaceAt(this.ctx.doc.bombCarries, this.explosions, frame, this.posOf, this.zOf)
      if (bomb) this.addCentered(this.bomb, this.placeOf(bomb, frame), BOMB_SIZE.h / 2, objectInk)
    }
    if (shown.vipCrown) this.paintCrowns(frame, inks)
  }

  private paintCrowns(frame: number, inks: ReplayInks): void {
    for (const p of vipActiveAt(this.ctx.doc.vipCrown, frame)) {
      const at = this.placeOf({ on: 'carrier', xuid: p.xuid }, frame)
      if (!at) continue
      const ally = this.page.allegiance.ofXuid(p.xuid)
      this.crowns.add(at, null, 1, this.ctx.ink.of(ally === null ? inks.floor.edge : inks.teamWorldOf(ally)))
    }
  }

  /** Places a shape centered on its origin, its underside at the served spot. */
  private addCentered(pool: InstancePool, at: THREE.Vector3 | null, halfHeight: number, color: THREE.Color): void {
    if (!at) return
    at.y += halfHeight
    pool.add(at, null, 1, color)
  }

  /**
   * placeOf — the three.js point where the object's UNDERSIDE sits: above the carrier's head, or
   * on the ground. The returned vector is shared: consume it before the next call.
   */
  private placeOf(place: ObjectPlace, frame: number): THREE.Vector3 | null {
    if (place.on === 'floor') return this.floorAt(place.at, place.hint, place.fall)
    const feet = this.ctx.playerFeet(place.xuid, frame)
    const base = feet ? this.v.copy(feet) : this.floorUnderCarrier(place.xuid, frame)
    if (!base) return null
    base.y += HEAD_TOP + CARRIED_GAP
    return base
  }

  /**
   * objectAt: where the Oddball, a team's flag or the bomb is at the frame (three axes, a new
   * vector): carried, its carrier's body center; on the ground, its center there. Null when it is
   * not in play then, or for other objects.
   */
  objectAt(object: SceneObject, frame: number): THREE.Vector3 | null {
    let place: ObjectPlace | null = null
    let lift = BODY_CENTER
    if (object.kind === 'ball') {
      place = skullPlaceAt(this.skullSources, frame, this.posOf, this.zOf)
      lift = SKULL_RADIUS
    } else if (object.kind === 'bomb') {
      place = bombPlaceAt(this.ctx.doc.bombCarries, this.explosions, frame, this.posOf, this.zOf)
      lift = BOMB_SIZE.h / 2
    } else if (object.kind === 'flag') {
      const f = this.flags.find((x) => x.carry.team === object.team)
      place = f ? flagPlaceAt3d(f, frame, this.posOf, this.zOf) : null
    } else return null
    if (!place) return null
    if (place.on === 'carrier') {
      const feet = this.ctx.playerFeet(place.xuid, frame)
      const base = feet ? feet.clone() : this.floorUnderCarrier(place.xuid, frame)?.clone() ?? null
      return base ? base.setY(base.y + BODY_CENTER) : null
    }
    const at = this.floorAt(place.at, place.hint, place.fall)
    return at ? at.clone().setY(at.y + lift) : null
  }

  /**
   * objectiveMarks: the CTF flags and the Oddball in play at the frame, each with its team (a
   * flag's; null for the ball), its carrier (null on the ground) and its center as `objectAt`
   * places it (new vectors), and its drawn model: the copy this frame's `update` placed out of
   * hand, or the one in the carrier's hand (`drawnWeapon`). Read after `update`. The objective
   * waypoints ride these (`objectiveNavpoints3d`).
   */
  objectiveMarks(frame: number): ObjectiveMark[] {
    const out: ObjectiveMark[] = []
    const modelOf = (key: string, carrier: string | null): THREE.Object3D | null =>
      this.groundModels.get(key) ?? (carrier ? this.ctx.drawnWeapon(carrier)?.model ?? null : null)
    const flagKey = this.flagId ? weaponModelKey(this.flagId) : null
    for (const f of this.flags) {
      const place = flagPlaceAt3d(f, frame, this.posOf, this.zOf)
      const at = place ? this.objectAt({ kind: 'flag', team: f.carry.team }, frame) : null
      if (!place || !at) continue
      const carrier = place.on === 'carrier' ? place.xuid : null
      const now = flagSpanAt(f.carry, frame)
      const flagState: FlagNavState = carrier ? 'carried' : now?.state === 'dropped' ? 'dropped' : 'home'
      out.push({ kind: 'flag', team: f.carry.team, carrier, at, model: modelOf(`flag:${f.carry.team}`, carrier), modelKey: flagKey, flagState, spanT0: now?.t0, returnProgress: now?.returnProgress ?? null })
    }
    const ball = skullPlaceAt(this.skullSources, frame, this.posOf, this.zOf)
    const at = ball ? this.objectAt({ kind: 'ball' }, frame) : null
    if (ball && at) {
      const carrier = ball.on === 'carrier' ? ball.xuid : null
      out.push({ kind: 'ball', team: null, carrier, at, model: modelOf('ball', carrier), modelKey: this.skullKey })
    }
    return out
  }

  /**
   * zoneMarks: the zones shown at the frame (as `zoneDisplayInkAt` shows them: a hill only while
   * active) that have a waypoint glyph: a KOTH hill ("koth") or a lettered zone ("a".."f"), with
   * the owner the zone's state says (null: nobody's) and the zone object's origin (a new vector).
   * The zone waypoints ride these (`objectiveNavpoints3d`).
   */
  zoneMarks(frame: number): ZoneMark[] {
    const out: ZoneMark[] = []
    for (const [i, z] of this.objectives(this.ctx.inputs().mapObjectives).zones.entries()) {
      const now = zoneSpanAt(z, frame)
      if (!now) continue
      const glyph = zoneGlyphOf(z)
      if (glyph === null) continue
      // The capture meter: the gauge's fill and the side pushing it (the owner while it drains).
      const hold = msToFrames(ZONE_GAUGE_HOLD_MS, this.ctx.doc)
      const g = z.state ? zoneGaugeAt(z.state.gauge, frame, hold) : null
      const ramp = z.state ? gaugeRampAt(z.state.gaugeRamps, frame, hold) : null
      const owner = now.owner ?? null
      const capturingTeam = ramp?.draining ? owner : (ramp?.capturingTeam ?? null)
      out.push({ key: `zone:${i}`, glyph, owner, at: new THREE.Vector3(...toThree(z.e.x, z.e.y, z.e.z)), volume: z.e, progress: g !== null && g > 0 ? g : null, capturingTeam })
    }
    return out
  }

  /** zoneGlyphs: the waypoint glyphs this film's zones use at all (for the load). */
  zoneGlyphs(): { key: string; glyph: string }[] {
    const out: { key: string; glyph: string }[] = []
    for (const [i, z] of this.objectives(this.ctx.inputs().mapObjectives).zones.entries()) {
      const glyph = zoneGlyphOf(z)
      if (glyph !== null && z.state) out.push({ key: `zone:${i}`, glyph })
    }
    return out
  }

  /** objectiveKinds: which kinds of objective objects this film has at all (for the load). */
  objectiveKinds(): { flagTeams: number[]; ball: boolean } {
    const s = this.skullSources
    return { flagTeams: this.flags.map((f) => f.carry.team), ball: s.lives.length > 0 || s.carries.length > 0 }
  }

  /** A carrier the 3D does not place but the 2D does: the ground under their 2D point. */
  private floorUnderCarrier(xuid: string, frame: number): THREE.Vector3 | null {
    const at = this.posOf(xuid, frame)
    return at ? this.floorAt(at, this.zOf(xuid, frame)) : null
  }

  /**
   * floorAt: the three.js point under an object on the ground at `at`. A loose object with its
   * recorded height (`fall`, `looseObjectAt`) stands `z - zRest` above the floor under its REST
   * point, so its fall ends exactly where it lies at rest; its orientation stays the caller's
   * standing pose (the film records no rotation for it).
   */
  private floorAt(at: XY, hint: number | null, fall?: LooseFall): THREE.Vector3 | null {
    const ground = fall ? fall.rest : at
    const floor = this.ctx.ground.floorY(ground.x, ground.y, hint) ?? hint
    if (floor === null) return null
    const y = fall ? floor + (fall.z - fall.zRest) : floor
    const [x, , z] = toThree(at.x, at.y, 0)
    return this.v.set(x, y, z)
  }

  dispose(): void {
    this.volumes.dispose()
    this.boundaries?.dispose()
    for (const p of this.instancePools()) p.dispose()
    this.objectModels.dispose()
    for (const m of this.paintedMaterials) m.dispose()
    this.paintedMaterials.length = 0
    this.painted.clear()
    this.placed.length = 0
  }
}
