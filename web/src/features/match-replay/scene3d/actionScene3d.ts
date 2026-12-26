// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * actionScene3d.ts — THE MATCH ACTION IN THE 3D SCENE: the layer contract and their set.
 *
 * An action layer reads the document and the page inputs (`Action3dInputs`) and places, at each
 * frame, what's visible (shots, flights, ground weapons, vehicles, deaths...) in its batches of
 * shapes (`actionKit`). The scene calls `update(frame)` after placing the players, on screen as
 * during an export: the shapes are in the rendered frame, labels are repainted by the export.
 *
 * Three questions rise from the layers to the players, and the set answers them for the scene:
 * the held weapon (`heldWeapon`), the Spartan's motion (`motion`, the game clips chosen by
 * `motion3d`), and an embarked player's position (`riderAt`): a biped aboard no longer replicates
 * his own position, he follows his vehicle.
 */
import type { LabelMark3d, NavMark3d } from './navMarks3d'
import * as THREE from 'three'

import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'
import { frameToMs } from '@/lib/replay/replayLogic'
import { abilityAt } from '@/lib/replay/rosterLogic'

import type { Action3dInputs } from './action3dInputs'
import type { Ground, InkCache, LabelPool } from './actionKit'
import { flagBannerInk } from './flagBanner3d'
import type { Aids3d } from './aids3d'
import type { Dress, SpartanArmory } from './armory3d'
import type { AttachBone, DrawnWeapon } from './avatar3d'
import { BodyFx3d } from './bodyFx3d'
import { costEnd, costRow, costStart, type CostRow } from './effectCost3d'
import type { BodyFxState } from './bodyShell3d'
import type { ShieldHitLook } from './shieldGenerator3d'
import type { BakedLight } from './bakedLightShader'
import type { PadSpot } from './pickups3d'
import type { SceneObject, ShockLook } from './cameraScript3d'
import type { ClipMix } from './clipSample3d'
import type { FlashLights } from './flash3d'
import type { DeviceTargetSpan, RestingGrenade } from './forgeProps3d'
import type { ArmorChoice } from './heldEquipment3d'
import type { HeldWeapon3d } from './heldWeapon3d'
import type { MotionInfo, MotionTrigger } from './mapMotion3d'
import type { CarriedReflection } from './playerProbe3d'
import type { GenCollider } from './particleGenerators3d'
import { Motion3d } from './motion3d'
import { actionsBySlot, reloadEpisodesBySlot } from './filmActions3d'
import { indexShotTimes, type SlotShots } from './recoilShots3d'
import type { PadOffset } from './padOffsets3d'
import { prepareFirstPersonEvents } from './firstPersonEvents3d'
import type { WeaponSwitch, FirstPersonFrameEvents } from './firstPersonActions3d'
import type { ReloadEpisode } from './firstPersonReload3d'
import type { ShotFxEntry } from '../model/shotFx'
import { magazineInHand, prepareHud } from '../model/hud3d_logic'
import { zoomAt, type ScopeTiming } from '../model/scopeLogic'
import { newRecoil, type Recoil } from './recoil3d'
import { ShooterRecoil } from './recoilShots3d'
import { ENGAGED_MS, engagedAt, engagementFrames, markSample, TEAM_MARK_KINDS, teamMarkMark } from './teamMarks3d'
import type { PlayerState3d, Tracks3d } from './tracks3d'
import { weaponModelKey } from './weaponModels3d'
import { PARTICLE_GAME_TIME } from './particleDraw3d'
import { prt3GpuReset } from './prt3Gpu3d'

/** What each layer receives at construction. */
export interface ActionContext {
  readonly levelEffectsUrl?: string
  /**
   * The "Map effects" switch (`Look3d.levelEffects`) as it stood when the match opened. False: the
   * level effects layer fetches, builds and updates nothing for this match (turning it on applies
   * at the next open). Absent: built (the layer's behavior before the switch).
   */
  readonly levelEffectsEnabled?: boolean
  /**
   * The "Kill effects" switch (`Look3d.killEffects`), read live: off when the match loads, the kill
   * effects layer makes nothing; off later, it draws nothing. Absent: on.
   */
  killEffectsEnabled?: () => boolean
  /** The camera the level effects cull to (its frustum); null or absent: no culling. */
  levelEffectsCamera?: () => THREE.Camera | null
  /**
   * The map's moving nodes as effect triggers (measured once, at their loaded pose) and their loop's
   * clip time at film time `filmSeconds` (`mapMotion3d` clipTime); null without moving nodes.
   */
  mapMotion?: () => { triggers(): MotionTrigger[]; clipAt(info: MotionInfo, filmSeconds: number): number } | null
  /** A first-hit cast against the map's surfaces (world space), for the colliding particle generators. */
  readonly particleCast?: GenCollider
  /**
   * Whether a sight ray (`particleCast(from, dir, length, true)`) hits anything: exactly that cast's
   * `!== null`, stopping at the first hit (SurfaceCaster.blocked). The lens flares' occlusion test.
   */
  readonly sightBlocked?: (from: THREE.Vector3, dir: THREE.Vector3, length: number) => boolean
  /** Prepares `particleCast` within `radius` of a world point until `performance.now()` passes `until` (SurfaceCaster.warm). */
  readonly warmCast?: (center: THREE.Vector3, radius: number, until: number) => void
  readonly doc: ReplayDocumentReady
  readonly tracks: Tracks3d
  readonly ground: Ground
  readonly ink: InkCache
  /** The group where the layer places its batches and labels. */
  readonly root: THREE.Group
  /** Height of a player's published origin above his feet (u). */
  readonly originAboveFloor: number
  /** The page's current inputs: re-read every frame (theme, drawer, language). */
  inputs(): Action3dInputs
  /**
   * Where a player stands at frame `frame` (three axes, feet on the ground), vehicle included;
   * null if he isn't alive. The vehicle layer answers this for embarked players.
   */
  playerFeet(xuid: string, frame: number): THREE.Vector3 | null
  /** The same question by biped slot (shots and grenades name a slot). */
  slotState(slot: number, frame: number): PlayerState3d | null
  /** The game's model of weapon `id` (to clone), null until it is loaded (`weaponModels3d`). */
  weaponModel(id: string): THREE.Object3D | null
  /**
   * The library key of `weaponModel(id)`'s model: a weapon's family, or an equipment family's
   * pickup object (a pad's `shroud_screen`); null when it has none. Absent: weapons only.
   */
  weaponModelKeyOf?(id: string): string | null
  /** `weaponModel(id)` once its load has settled (requested if it was not): the model, or null (`WeaponModels.modelLoaded`). */
  weaponModelLoaded?(id: string): Promise<THREE.Object3D | null>
  /** How a pad holds the model of `weaponModel(id)` (its `weapon_pad_offset` marker), null when not known. */
  weaponPadOffset?(id: string): PadOffset | null
  /** The ground scale of `weaponModel(id)`'s item (its size on a pad), null when not known. */
  weaponGroundScale?(id: string): number | null
  /**
   * The game's model of the flag `id` (to clone) dressed with the banner of team `team`, its cloth
   * tinted `ink` (`flagBannerInk`; null: the effect's white), the bare model while the banner is
   * not known, null until the model is loaded (`weaponModels3d.flagModel`).
   */
  flagModel(id: string, team: number | null, ink: THREE.Color | null): THREE.Object3D | null
  /** At load: `flagModel(id, team, ...)` once the model is loaded and its banner linked (`weaponModels3d.flagModelLoaded`). */
  flagModelLoaded?(id: string, team: number | null): Promise<THREE.Object3D | null>
  /** The game's model of the grenade projectile of rank `rank` (to clone), null until it is loaded. */
  grenadeModel(rank: number): THREE.Object3D | null
  /** The game's model of a weapon's barrel projectile (library key `proj<id>`, to clone), null until it is loaded. */
  projectileModel?(key: string): THREE.Object3D | null
  /** Resolves once that model's load has settled (requested if it was not): the model, or null. */
  projectileModelLoaded?(key: string): Promise<THREE.Object3D | null>
  /** The game's skinned Spartan (to clone via `SkeletonUtils`), null until it is loaded. */
  spartanModel(): THREE.Object3D | null
  /** Player `xuid`'s dress (`armory3d`), null until it is ready or without armor served. */
  dressOf(xuid: string): Dress | null
  /**
   * The match's armory (held weapons' coatings, and the default-style paint of the map objects:
   * the pad, rack and ground weapons, `armory3d.paintObject`/`objectCoat`); null until it is posed
   * (the action layers may be built before the armor query answers).
   */
  armory?: () => SpartanArmory | null
  /**
   * The weapon the scene draws in player `xuid`'s hand at the placed frame (`avatar3d.drawnWeapon`),
   * null without a drawn weapon: the muzzle flash is placed at the end of its own barrel.
   */
  drawnWeapon(xuid: string): DrawnWeapon | null
  /**
   * The equipment gadget player xuid carries or uses, as drawn this frame (heldEquipment3d): the
   * first-person rig's in first person, the body's otherwise; null when none is drawn.
   */
  drawnGadget?(xuid: string, firstPerson: boolean): { key: string; object: THREE.Object3D; family?: string | null } | null
  /** The slot the camera carries in first person at frame `frame`, null otherwise. */
  firstPersonSlot(frame: number): number | null
  /** The followed player's film key (first or third person), null when the camera follows nobody. */
  povXuid?: () => string | null
  /**
   * The first-person rig's muzzle (camera frame) for the held weapon `held` (model key); true and
   * `out` filled when that weapon's rig is loaded, false otherwise (the shot takes the static model).
   */
  rigMuzzle?: (held: string | null, out: THREE.Vector3) => boolean
  /**
   * The first-person rig's muzzle in WORLD space, read at the rendered frame (`pos` and `axe` of
   * the unit barrel); true when a visible rig has a measured muzzle, false otherwise (the flash
   * follows the flight).
   */
  rigMuzzleWorld?: (pos: THREE.Vector3, axe: THREE.Vector3) => boolean
  /**
   * Where a first-person grapple cable leaves, in WORLD space at the rendered frame: the viewer's
   * left hand (`grapple3d_logic.fpCableStart`), written in `out`; null when the scene has no rig.
   */
  firstPersonLeftHand?: (out: THREE.Vector3) => THREE.Vector3 | null
  /**
   * Where bone `node` (the skin joint of that rank: the render model's node) of the body drawn for
   * the biped of slot `slot` is at the rendered frame, its world matrix written in `out`: 'drawn'.
   * In first person on that biped, the first-person rig's bone of the same name when it has one,
   * else 'hidden' (nothing of him is drawn there). 'none' when no body is drawn for that slot
   * (no such player, out of life, no Spartan model): the caller keeps its own placement.
   */
  attachBone?: (slot: number, node: number, out: THREE.Matrix4) => AttachBone
  /** attachBone for the bone named `bone` (a body marker's, `heldEquipment3d.BodyMarker.bone`). */
  attachBoneNamed?: (slot: number, bone: string, out: THREE.Matrix4) => AttachBone
  /**
   * The armor the body drawn for slot `slot` wears (region -> permutation, `armory3d.regions`),
   * which picks a body marker's armor-bound instance (`heldEquipment3d.wornInstances`); null when
   * no body is drawn for the slot or the armory is not read.
   */
  armorOf?: (slot: number) => ArmorChoice | null

  /**
   * Is the scope mounted on the rendered frame's first-person view (arms removed from screen),
   * read at the same frame; `null` when the scene doesn't carry it.
   */
  scopeMounted?: () => boolean
  /** The served folder of the weapon library (its index and files), null until known. */
  weaponLibrary?: () => string | null
  /**
   * The WORLD frame of the idle-effect marker `marker` of weapon `key` on the visible first-person
   * rig (its bone's world matrix, then the marker's offset), written in `out`; false when the rig of
   * that weapon is not shown or does not carry the marker. `instance`: which of the marker's instances,
   * in the index's order (0 the first).
   */
  firstPersonEffectAnchor?: (key: string, marker: string, out: THREE.Matrix4, instance?: number) => boolean
  /** Why the last `firstPersonEffectAnchor` call failed, for review (null when it succeeded). */
  firstPersonAnchorMiss?: () => string | null
  /**
   * The world matrix of bone `name` of the visible first-person rig (the arms' nodes and the
   * weapon's, as bones of the same name) at the rendered frame, in `out`; false without a visible
   * rig or such a bone.
   */
  firstPersonBone?: (name: string, out: THREE.Matrix4) => boolean
  /** The weapon key of the first-person rig shown this frame, null when none is. */
  firstPersonWeapon?: () => string | null
  /** The length in seconds of the first-person clip `action` of weapon `key` (its rig index), null without one. */
  weaponClipSeconds?: (key: string, action: string) => number | null
  /**
   * The playing camera script's `deathHoldMs` (document ms), null when no script drives the camera
   * or it sets none: the deaths then linger for the page's `deathHoldFrames` (`deaths3d`).
   */
  scriptDeathHoldMs?: () => number | null
  /**
   * The playing camera script's `shockLook` (`scriptShockLook`): how the Shock Rifle's shot draws;
   * absent or no script, 'beam' (the default look).
   */
  scriptShockLook?: () => ShockLook
  /** The rendering camera's world position, written in `out` (the game effects' camera distance input). */
  cameraPosition?: (out: THREE.Vector3) => THREE.Vector3 | null
  /**
   * The rendering camera's world forward direction, written in `out`; null without a camera. Used
   * by a scenario-placed lens flare (levelLensFlares3d.ts) for the same off-axis falloff the
   * equipment pad's glow (padGlow3d.ts) weighs its own flares by.
   */
  cameraForward?: (out: THREE.Vector3) => THREE.Vector3 | null
  /**
   * Projects a world point to normalised screen coordinates [0-1, 0-1] (origin top-left),
   * or returns null when the point is behind the camera. Used by the pad navpoint markers
   * for off-screen docking.
   */
  projectToScreen?: (point: readonly [number, number, number]) => [number, number] | null
  /**
   * During a video export, the aspect of the camera `projectToScreen` projects with (the exported
   * file's, set by the export scene); null on screen, where a layer reads its own host's layout.
   */
  exportAspect?: () => number | null
  /** The view size in CSS pixels: [width, height]. */
  viewSize?: () => [number, number]
  /**
   * Unprojects a normalised screen point (0-1, origin top-left) at the given world distance
   * in front of the camera into a world position, written in `out`. Used by the pad navpoint
   * markers to place docked icons at a fixed distance from the camera.
   */
  screenToWorld?: (sx: number, sy: number, distance: number, out: THREE.Vector3) => void
  /** The brief flash lights: the set opens and closes them around the layers. */
  readonly flashes: FlashLights
  /**
   * Lights a layer outside the action adds to the flash set this frame, after the action's layers
   * and before the set picks its strongest (the weapon pads' cheap lights, `PadGlow3d.addLights`).
   */
  readonly moreFlashes?: (frame: number) => void
  /** The map's baked light (`lighting.takeGameLight`), grafted onto players' armor. */
  readonly baked?: BakedLight | null
  /** The environment probe nearest a point (reflections off: null); without one, players stand with no probe. */
  readonly probeAt?: (position: THREE.Vector3) => THREE.Texture | null
  /** The reflection a living player takes at a point (`Lighting.reflectionAt`); bodies take the same. */
  readonly reflectionAt?: (position: THREE.Vector3) => CarriedReflection | null
  /** The scene's sun (lit particle programs read it); absent or null without one. */
  readonly sunLight?: () => THREE.DirectionalLight | null
  /** The grenades lying on full dispensers (`ForgeProps3d.restingGrenades`); absent without Forge props. */
  readonly restingGrenades?: () => readonly RestingGrenade[]
}

export interface ActionLayer3d {
  update(frame: number): void
  /** The layer's name in the CPU cost rows (`effectCost3d`), set where the layers are built (`actionLayers3d`); absent: its class name. */
  costName?: string
  /** Turns the layer's drawing on or off live (the level effects layer, driven by the look flag). */
  setEnabled?(enabled: boolean): void
  /** Finish the deferred work frame `frame` needs before it is drawn (`ActionScene3d.settle`). */
  settle?(frame: number): void
  prepareCorpses?(): THREE.Object3D[]
  /** Makes, at load, the effect pools the match will play, so the warm-up compiles and draws them. */
  prepareEffects?(): Promise<void>
  /**
   * One unplaced element per look the layer's HTML markers can show, images decoded, for the load
   * to draw once under the pre-game page (`hudWarmStage3d`); called after `prepareEffects`.
   */
  hudWarmSamples?(): Promise<HTMLElement[]>
  /**
   * Makes, at load, one lit copy of each model the layer will draw with the map's light (the
   * vehicles, `WeaponModelPool.prepare`), hidden in the scene; returns them for the warm-up, which
   * compiles them under the reflections they will carry.
   */
  prepareModels?(): Promise<THREE.Object3D[]>
  /** The moving models the layer placed this frame (vehicles, projectiles), for the TAA's object velocity (`taaMovers3d`). */
  movers?(out: THREE.Object3D[]): void
  /** The layer's labels (repainted in the exported frame). */
  readonly labels?: LabelPool
  /** The navpoint markers the layer shows, as paint lists: for the picture (`live`) and the video export (`navMarks3d`). */
  navMarks?(out: NavMark3d[], live?: boolean): void
  /** Every image URL `navMarks` may name. */
  navMarkFiles?(): string[]
  /** A mark of every look `navMarks` can give on this film, for the load (after `prepareEffects`). */
  navMarkLooks?(): Promise<NavMark3d[]>
  /**
   * deviceTargets: the device position targets of the placed Forge devices a match state drives,
   * by object (the Flag Spawns, levelEffects3d `flagSpawnTargets`); null while not known yet.
   */
  deviceTargets?(): ReadonlyMap<number, readonly DeviceTargetSpan[]> | null
  /** An embarked player: his feet (three axes) on his vehicle, or null. */
  riderAt?(xuid: string, frame: number): THREE.Vector3 | null
  riderClipAt?(xuid: string, frame: number): string | null
  /** An embarked player whose seat holds no weapon of his own (a driver, a gunner). */
  riderEmptyHandedAt?(xuid: string, frame: number): boolean
  /** His vehicle's heading (degrees): an embarked player's camera looks where it's going. */
  riderHeadingAt?(xuid: string, frame: number): number | null
  /** The feet of victim `xuid`'s inert body at frame `frame` (three axes), written in `out`; null without a body. */
  corpseFeet?(xuid: string, frame: number, out: THREE.Vector3): THREE.Vector3 | null
  /** Hides the head of victim `xuid`'s body while the death camera is still near it (null: none). */
  hideCorpseHead?(xuid: string | null): void
  /**
   * Where the layer draws a film object (a projectile, the Oddball, a flag, the bomb, a vehicle) at
   * the frame: its center, three axes, a new vector; null when the layer does not draw it then.
   */
  objectAt?(object: SceneObject, frame: number): THREE.Vector3 | null
  /** How far a camera keeps from the object to see its effects clear of their near fades (0: no need). */
  nearFadeReach?(object: SceneObject): number
  /** The shots layer: a shot's drawn flight line (`Shots3dLayer.flightLine`). */
  flightLine?(e: ShotFxEntry, frame: number): { from: THREE.Vector3; to: THREE.Vector3 } | null
  dispose(): void
}

/**
 * The held weapon as the capsule shows it: its name, its shots' tint, its game model, and that
 * model's key (null when the identifier doesn't give one).
 */
export interface HeldShown {
  name: string
  color: THREE.Color
  model: THREE.Object3D | null
  key: string | null
  /** The weapon's recoil at the frame (`recoil3d`), overwritten on each call for that slot. */
  recoil: Recoil
}

/** The set of an action scene's layers. */
const EMPTY: readonly number[] = []
const NO_CHANGE: readonly WeaponSwitch[] = []
const NO_RELOAD: readonly ReloadEpisode[] = []
/** The shield's per-player state (`BodyFx3d.at`: impacts, break, recharge), timed in the `av` step (`effectCost3d`). */
const BODY_FX_COST = costRow('BodyFx', 'shield state', 'per player: impacts, events, shell intensities')

export class ActionScene3d {
  private readonly ctx: ActionContext
  private readonly layers: ActionLayer3d[]
  /** Each layer's CPU cost row (ffectCost3d), keyed by its class name, made once. */
  private readonly layerCosts: readonly CostRow[]
  private readonly held: { at(slot: number, frame: number): HeldWeapon3d | null; setDocument?(doc: ReplayDocumentReady): void }
  private readonly body: BodyFx3d
  private moves: Motion3d
  private recoil: ShooterRecoil
  private reloadsBySlot: Map<number, ReloadEpisode[]>
  private meleesBySlot: Map<number, number[]>
  private firstPerson: ReturnType<typeof prepareFirstPersonEvents>
  private shotSource: readonly ShotFxEntry[] | null = null
  private shots = new Map<number, SlotShots>()
  private firstPersonXuid = ''
  private readonly events: FirstPersonFrameEvents = {
    reloads: [], strikes: [], shots: [], grenades: [], weaponSwitches: [], sprints: [], slides: [], crouches: [], jumps: [], falls: [], climbs: [], usages: [], gait: { weight: 0, phase: 0 }, frame: 0, fps: 1,
    reloadValid: (t, f) => this.moves.isReloadValid(this.firstPersonXuid, t, f),
  }
  private readonly kicks = new Map<number, Recoil>()
  /** The first-person rig's offset (`firstPersonRecoil`), overwritten on each call: one followed player. */
  private readonly fpKick = newRecoil()
  /** How far the followed player's zoom had gone at a shot, the function `firstPersonRecoil` hands the shots, made once per player; `timing` the last sight timing given. */
  private fpZoom: { xuid: string; timing: ScopeTiming | null; at: (shotFrame: number) => number } | null = null
  /** The HUD's readings of the followed player (`magazineInHand`), built for the last one asked. */
  private hud: ReturnType<typeof prepareHud> | null = null
  /** Each slot's damage frames and the engagement window in frames (`engaged`), built on first use. */
  private engagement: { frames: Map<number, number[]>; window: number } | null = null

  constructor(
    ctx: ActionContext,
    layers: readonly ActionLayer3d[],
    held: { at(slot: number, frame: number): HeldWeapon3d | null; setDocument?(doc: ReplayDocumentReady): void },
  ) {
    this.ctx = ctx
    this.layers = [...layers]
    this.layerCosts = layers.map((l) => costRow(l.costName ?? (l.constructor?.name || 'layer'), '*'))
    this.held = held
    this.reloadsBySlot = reloadEpisodesBySlot(ctx.doc)
    this.meleesBySlot = actionsBySlot(ctx.doc, 'melee')
    this.firstPerson = prepareFirstPersonEvents(ctx.doc, (slot, frame) => held.at(slot, frame))
    const flights = layers.find((l) => l.flightLine)
    this.body = new BodyFx3d(ctx, flights ? (e, frame) => flights.flightLine?.(e, frame) ?? null : undefined)
    this.moves = new Motion3d(ctx, (slot, frame) => held.at(slot, frame))
    this.recoil = new ShooterRecoil(ctx.doc, () => ctx.inputs())
  }

  /**
   * magazineInHand: the rounds in the magazine of player `xuid`'s weapon in hand at `frame`, as the
   * HUD shows them (`hud3d_logic.magazineInHand`); null when the film does not say. The first-person
   * rig's ammo counter shows it.
   */
  magazineInHand(xuid: string, frame: number): number | null {
    if (this.hud?.xuid !== xuid) this.hud = prepareHud(this.ctx.doc, xuid, [])
    return magazineInHand(this.hud, frame)
  }

  firstPersonFrameEvents(xuid: string, slot: number, frame: number, fps: number): FirstPersonFrameEvents {
    const source = this.ctx.inputs().shotFx
    if (source !== this.shotSource) {
      this.shotSource = source
      this.shots = indexShotTimes(source)
    }
    this.firstPersonXuid = xuid
    const e = this.events
    e.reloads = this.reloadsBySlot.get(slot) ?? NO_RELOAD
    e.strikes = this.meleesBySlot.get(slot) ?? EMPTY
    e.shots = this.shots.get(slot)?.frames ?? EMPTY
    e.grenades = this.firstPerson.grenades.get(slot) ?? EMPTY
    e.weaponSwitches = this.firstPerson.weaponSwitches.get(slot) ?? NO_CHANGE
    e.sprints = this.firstPerson.sprints.get(slot) ?? []
    e.slides = this.firstPerson.slides.get(slot) ?? []
    const postures = this.moves.postures(slot)
    e.crouches = postures.crouch
    e.jumps = postures.jump
    e.falls = this.moves.falls(slot)
    e.climbs = postures.clamber
    e.usages = this.moves.firstPersonUses(slot, fps)
    e.carried = this.carriedFamily(slot, frame)
    this.moves.firstPersonGait(xuid, frame, fps, e.gait)
    e.frame = frame
    e.fps = fps
    return e
  }

  update(frame: number): void {
    PARTICLE_GAME_TIME.value = frameToMs(frame, this.ctx.doc) / 1000
    this.ctx.flashes.begin()
    const layers = this.layers
    for (let i = 0; i < layers.length; i++) {
      const c = costStart()
      layers[i].update(frame)
      if (c) costEnd(this.layerCosts[i], c)
    }
    this.ctx.moreFlashes?.(frame)
    this.ctx.flashes.end()
  }

  /**
   * settle finishes, before frame `frame` is drawn, the work a layer otherwise spreads over the
   * frames of the view (the ragdoll bakes of the bodies visible there). The video export calls it
   * on each frame so that no encoded frame shows a stopgap; the screen never does.
   */
  settle(frame: number): void {
    for (const l of this.layers) l.settle?.(frame)
  }

  prepareCorpses(): THREE.Object3D[] {
    return this.layers.flatMap((layer) => layer.prepareCorpses?.() ?? [])
  }

  /** movers: every layer's moving models placed this frame (`ActionLayer3d.movers`), added to `out`. */
  movers(out: THREE.Object3D[]): void {
    for (const l of this.layers) l.movers?.(out)
  }

  /**
   * prepareModels: every layer's lit model copies for the warm-up (`ActionLayer3d.prepareModels`); never rejects.
   */
  async prepareModels(): Promise<THREE.Object3D[]> {
    const lists = await Promise.all(this.layers.map((layer) => layer.prepareModels?.().catch((error: unknown) => {
      console.warn('3D replay: lit models not prepared', error)
      return []
    }) ?? Promise.resolve([])))
    return lists.flat()
  }

  /**
   * padSpots: the weapon pads the pickups layer draws (`Pickups3dLayer.spots`: each pad's feet,
   * family, spawner kind and, after an update, `last.state`); empty without that layer.
   */
  padSpots(): readonly PadSpot[] {
    for (const layer of this.layers) {
      const spots = (layer as { spots?: unknown }).spots
      if (Array.isArray(spots)) return spots as readonly PadSpot[]
    }
    return []
  }

  /**
   * prepareEffects: every layer's effect pools for the match (`ActionLayer3d.prepareEffects`); never rejects.
   */
  async prepareEffects(): Promise<void> {
    prt3GpuReset()
    await Promise.all(this.layers.map((layer) => layer.prepareEffects?.().catch((error: unknown) => console.warn('3D replay: effect pools not prepared', error))))
  }

  /** hudWarmSamples: every layer's marker looks (`ActionLayer3d.hudWarmSamples`); never rejects. */
  async hudWarmSamples(): Promise<HTMLElement[]> {
    const all = await Promise.all(this.layers.map((layer) => layer.hudWarmSamples?.().catch(() => [] as HTMLElement[]) ?? Promise.resolve([] as HTMLElement[])))
    return [...all.flat(), ...this.teamMarkSamples()]
  }

  /**
   * teamMarkSamples: the teammate markers (`teamMarks3d`), each kind in each team's navpoint ink
   * (a mark takes its player's `teamInk`; a change of viewpoint swaps which team is the ally).
   */
  private teamMarkSamples(): HTMLElement[] {
    return this.teamMarkInks().flatMap((c) => TEAM_MARK_KINDS.map((k) => markSample(k, c)))
  }
  private teamMarkInks(): string[] {
    try {
      const inks = this.ctx.inputs().inks
      return [...new Set([inks.teamOf(true).navpoint, inks.teamOf(false).navpoint])]
    } catch {
      return []
    }
  }

  /**
   * carriedFamily: the equipment family life `slot` carries at `frame` (`abilityAt`, what the HUD's
   * equipment slot shows: from its pickup until it is spent), null when none. Its gadget hangs on
   * the body (`heldEquipment3d`).
   */
  carriedFamily(slot: number, frame: number): string | null {
    const carried = abilityAt(this.ctx.doc, slot, frame)
    if (!carried || carried.age < 0) return null
    return this.ctx.doc.abilityLabels?.[String(carried.rank)]?.family ?? null
  }

  heldWeapon(slot: number, frame: number): HeldShown | null {
    const w = this.held.at(slot, frame)
    if (!w) return null
    const inputs = this.ctx.inputs()
    const fx = inputs.inks.fx
    let recoil = this.kicks.get(slot)
    if (!recoil) this.kicks.set(slot, (recoil = newRecoil()))
    return {
      name: w.name,
      color: this.ctx.ink.of(fx.tint[w.tint] || fx.core),
      model: w.flagTeam === undefined
        ? this.ctx.weaponModel(w.id)
        : this.ctx.flagModel(w.id, w.flagTeam, flagBannerInk(inputs, w.flagTeam, this.ctx.ink)),
      key: weaponModelKey(w.id),
      recoil: this.recoil.at(slot, frame, w.id, recoil),
    }
  }

  /**
   * firstPersonRecoil: the FIRST-PERSON rig's offset for the followed player `xuid` (life `slot`)
   * at `frame`, when the weapon in hand has a first-person row (`firstPersonKick3d`, read from its
   * tag and the game's step); null without one, and the rig takes `heldWeapon`'s recoil as before.
   * Third person never reads this. How far the zoom had gone at a shot: the first-person view's own
   * zoom (`zoomAt`'s `amount` at the shot, with the sight timing `timing` the scope view is given,
   * `ScopeView3d.apply`).
   */
  firstPersonRecoil(xuid: string, slot: number, frame: number, timing: ScopeTiming | null): Recoil | null {
    const w = this.held.at(slot, frame)
    if (!w) return null
    let zoom = this.fpZoom
    if (!zoom || zoom.xuid !== xuid) {
      const doc = this.ctx.doc
      const made: { xuid: string; timing: ScopeTiming | null; at: (shotFrame: number) => number } = {
        xuid, timing, at: (shotFrame) => zoomAt(doc, xuid, shotFrame, null, made.timing).amount,
      }
      this.fpZoom = zoom = made
    }
    zoom.timing = timing
    return this.recoil.firstPersonAt(slot, frame, w.id, zoom.at, this.fpKick)
  }

  /**
   * motion: the player's game clip mix at the frame (`motion3d`), written in `out`; null out of
   * life or without an animated Spartan. `aboard`: aboard a vehicle.
   */
  motion(xuid: string, frame: number, aboard: boolean, out: ClipMix): ClipMix | null {
    let seatClip: string | null | undefined
    if (aboard) for (const layer of this.layers) {
      seatClip = layer.riderClipAt?.(xuid, frame)
      if (seatClip) break
    }
    return this.moves.at(xuid, frame, aboard, out, seatClip)
  }

  /** prepareBodyFx: at load, the shield impact's look with its textures in (`BodyFx3d.prepare`). Never rejects. */
  prepareBodyFx(): Promise<ShieldHitLook | null> {
    return this.body.prepare()
  }

  /** bodyFx: what the player's body shows at the frame (shield), overwritten on each call. */
  bodyFx(xuid: string, frame: number): BodyFxState {
    const cost = costStart()
    if (!cost) return this.body.at(xuid, frame)
    const fx = this.body.at(xuid, frame)
    // The shield's state per player (impacts, events, shell intensities), one play per call (`effectCost3d`).
    costEnd(BODY_FX_COST, cost, fx.impacts.length)
    return fx
  }

  /** objectAt: a film object's center as the layers draw it (`ActionLayer3d.objectAt`), three axes; null when none does. */
  objectAt(object: SceneObject, frame: number): THREE.Vector3 | null {
    for (const l of this.layers) {
      const p = l.objectAt?.(object, frame)
      if (p) return p
    }
    return null
  }

  /**
   * shotFlight: the drawn flight of the ledger's `shot/<index>` (its `doc.shots` index) at `frame`,
   * from the muzzle to where it ends, as the shots layer draws it (`flightLine`), three axes; null
   * when no shot has that index or the layer cannot place it (`theater.mjs look`).
   */
  shotFlight(index: number, frame: number): { from: THREE.Vector3; to: THREE.Vector3 } | null {
    const flights = this.layers.find((l) => l.flightLine)
    if (!flights) return null
    const e = this.ctx.inputs().shotFx.find((s) => s.index === index)
    return e ? flights.flightLine?.(e, frame) ?? null : null
  }

  /** nearFadeReach: the largest any layer asks for `object` (`ActionLayer3d.nearFadeReach`), 0 for none. */
  nearFadeReach(object: SceneObject): number {
    return this.layers.reduce((m, l) => Math.max(m, l.nearFadeReach?.(object) ?? 0), 0)
  }

  riderAt(xuid: string, frame: number): THREE.Vector3 | null {
    for (const l of this.layers) {
      const p = l.riderAt?.(xuid, frame)
      if (p) return p
    }
    return null
  }

  /** riderEmptyHandedAt: the player is aboard on a seat that holds no weapon of his own (`ActionLayer3d.riderEmptyHandedAt`). */
  riderEmptyHandedAt(xuid: string, frame: number): boolean {
    return this.layers.some((l) => l.riderEmptyHandedAt?.(xuid, frame) ?? false)
  }

  riderHeadingAt(xuid: string, frame: number): number | null {
    for (const l of this.layers) {
      const h = l.riderHeadingAt?.(xuid, frame)
      if (h !== undefined && h !== null) return h
    }
    return null
  }

  /** hideCorpseHead: the death camera starts inside the head of `xuid`'s body: the deaths layer hides it (null: none). */
  hideCorpseHead(xuid: string | null): void {
    for (const l of this.layers) l.hideCorpseHead?.(xuid)
  }

  /** corpseFeet: the feet of `xuid`'s inert body at frame `frame` (the deaths layer answers this). */
  corpseFeet(xuid: string, frame: number, out: THREE.Vector3): THREE.Vector3 | null {
    for (const l of this.layers) {
      const p = l.corpseFeet?.(xuid, frame, out)
      if (p) return p
    }
    return null
  }

  /** allyOf: whether `xuid` is on the viewpoint's team (null: the film does not say). */
  allyOf(xuid: string): boolean | null {
    return this.ctx.inputs().allegiance.ofXuid(xuid)
  }

  /**
   * teamInk: `xuid`'s ally or enemy color for the viewpoint as its name tag shows it (the chosen
   * disposition entry's navpoint color), null when the film does not say.
   */
  teamInk(xuid: string): string | null {
    const ally = this.allyOf(xuid)
    return ally === null ? null : this.ctx.inputs().inks.teamOf(ally).navpoint
  }

  /** engaged: whether slot `slot` dealt or took damage in the `ENGAGED_MS` up to `frame` (`teamMarks3d`). */
  engaged(slot: number, frame: number): boolean {
    if (!this.engagement) {
      const frameMs = frameToMs(1, this.ctx.doc) - frameToMs(0, this.ctx.doc)
      this.engagement = { frames: engagementFrames(this.ctx.doc.damages), window: frameMs > 0 ? ENGAGED_MS / frameMs : 0 }
    }
    return engagedAt(this.engagement.frames.get(slot), frame, this.engagement.window)
  }

  /** aids: the 3D drawer's analysis aids (`aids3d`), re-read on every call. */
  aids(): Aids3d {
    return this.ctx.inputs().aids
  }

  labelPools(): LabelPool[] {
    return this.layers.flatMap((l) => (l.labels ? [l.labels] : []))
  }

  /** navMarks: every navpoint marker shown at the last update, as paint lists (`NavMarkSource.navMarks`). */
  navMarks(live = false): NavMark3d[] {
    const out: NavMark3d[] = []
    for (const l of this.layers) l.navMarks?.(out, live)
    return out
  }

  /** labelLooks: a mark of every look the layers' navpoint markers and the teammates' marks can show; never rejects. */
  async labelLooks(): Promise<LabelMark3d[]> {
    const looks = await Promise.all(this.layers.map((l) => l.navMarkLooks?.().catch(() => []) ?? []))
    return [...looks.flat(), ...this.teamMarkInks().flatMap((c) => TEAM_MARK_KINDS.map((k) => teamMarkMark(this.ctx.root, k, c)))]
  }

  /** deviceTargets: the first layer's known device targets (`ActionLayer3d.deviceTargets`), null while none knows them. */
  deviceTargets(): ReadonlyMap<number, readonly DeviceTargetSpan[]> | null {
    for (const l of this.layers) {
      const m = l.deviceTargets?.()
      if (m) return m
    }
    return null
  }

  /** navMarkFiles: every image the layers' navpoint markers may paint. */
  navMarkFiles(): string[] {
    return [...new Set(this.layers.flatMap((l) => l.navMarkFiles?.() ?? []))]
  }

  /** layerAt: the layer at build index `i`, for the live handles (`actionLayers3d`). */
  layerAt(i: number): ActionLayer3d {
    return this.layers[i]
  }

  dispose(): void {
    for (const l of this.layers) l.dispose()
    this.body.dispose()
  }

  /** setLevelEffectsEnabled is the look flag's live hand into the level effects layer (`replayScene3d.setLook`). */
  setLevelEffectsEnabled(enabled: boolean): void {
    for (const l of this.layers) l.setEnabled?.(enabled)
  }
}
