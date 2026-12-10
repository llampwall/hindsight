// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * equipment3d.ts — EQUIPMENT IN THE 3D SCENE: placements (wall, shroud screen, sensor, seeker,
 * repair field, dropped objects), the translocator rift's stations, grapple cables and repulsor
 * knockbacks.
 *
 * EVERY DECISION IS 2D'S OWN, re-read and never recopied:
 *  - what draws and in what shape: `placementKind` (table by family, dropped objects, wall
 *    panels), on `drawablePlacements` (document placements then located spawned objects);
 *  - until when: `placementEndFrame` (read end, else the family's fallback duration) and
 *    `placementShows` (the seeker only shows its pulse);
 *  - the wall's heading: `wallHeading` (placement heading, else trajectory, else aim);
 *  - rifts: `riftStations` (placement, exchanges, read end or fallback);
 *  - the cable: the measured window [t0, t1] of `grappleLines` (a dark line like the game's; the
 *    bright line and the anchor point are an analysis aid, `aids3d.grappleLines`);
 *  - the knockback: the window of `waveProgress` (`KNOCKBACK_FX_MS`), the author's color.
 * 3D only adds height (the floor under each object) and volume (`equipment3dShapes`).
 *
 * THE EQUIPMENT IN USE, as the game shows it, each in its own module (pure timing and geometry in
 * its `*_logic.ts`): the grapple hook flying out and holding (`grapple3d`), the drop wall rising and
 * dissolving (`dropWall3d`), the shroud screen's bubble (`shroud3d`), and the translocator's anchor
 * and teleport effects from its tags (`paintTranslocator`). Camouflage and overshield are on the body
 * (`bodyFx3d`). Behind the equipment effects gate (`equipmentFx3d`): each use's activate effect
 * (`paintEquipmentActivate`), the repulsor's push on a pushed player (`paintKnockbackEffects`) and the
 * thruster's contrail from its tags (`paintThrusters`).
 *
 * IN FIRST PERSON (the slot `ctx.firstPersonSlot` names): the grapple cable leaves the viewer's left
 * hand (`ctx.firstPersonLeftHand`), an effect system plays in the view its camera mode names, and the
 * wall and the bubble are world objects seen like any other (inside the bubble, its inner wall).
 *
 * THE TWO TOGGLES THE 3D DRAWER DOES NOT CARRY take their default from the 2D drawer: unidentified
 * objects off, dropped objects on (`PLACEMENT_TOGGLES_3D`). Placements and rifts follow the
 * placements switch (the drop wall and the bubble with them); grapple and thruster act on their
 * carrier and follow no switch, like camouflage and overshield.
 *
 * THE ANALYSIS AIDS (`aids3d`, off by default) cover what the game does not show as such: the
 * placement shapes (`placementShapes`: everything except wall, shroud screen, sensor and field,
 * which the game shows, `ALWAYS_SHOWN`) and the knockback arrows (`knockbackArrows`).
 */
import * as THREE from 'three'

import type { ReplayEquipmentPlacement } from '@/lib/api/types'
import { frameToMs } from '@/lib/replay/replayLogic'
import { vitalsOfLife } from '@/lib/replay/replayFullRate'
import type { ReplayDocumentReady } from '@/lib/replay/replayNormalize'

import { placementKind, type PlacementKind, type PlacementToggles } from '../layers/equipmentPlacementsLayer'
import { waveProgress } from '../layers/knockbackFx'
import { wallHeading } from '../layers/placementWall'
import { placementEndFrame, placementShows } from '../model/placementWindow'
import { covers } from '../model/replaySpans'
import { riftStations, type RiftStation } from '../model/riftStations'
import { anchorLives, type AnchorLife } from '../model/translocatorLives'
import { drawablePlacements } from '../model/spawnedObjects'
import type { Action3dInputs } from './action3dInputs'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { DeployedDevices3d, type DeployedKind } from './deployedDevices3d'
import { DropWall3d } from './dropWall3d'
import { wallPhaseAt } from './dropWall3d_logic'
import { DropWallAssets } from './dropWallMaterial3d'
import { EquipmentShapes3d } from './equipment3dShapes'
import { equipmentUseEffectsOn } from './equipmentFx3d'
import { GameShotEffects, markerTurn, type DeviceClipEvent, type ShieldBodyEffect } from './gameShotEffects3d'
import { Grapple3d } from './grapple3d'
import { grappleHandAt, grapplePhaseAt, grappleReleased } from './grapple3d_logic'
import { wornInstances } from './heldEquipment3d'
import { slotShown, slotsShown } from './playerVisibility3d'
import { Shroud3d } from './shroud3d'
import { SHROUD_FORMATION_FALLBACK_S, shroudBubbleAt, shroudFormationAt } from './shroud3d_logic'
import { ShroudAssets } from './shroudMaterial3d'
import type { PadSpot } from './pickups3d'
import { depletedRuns, shieldBreaks, type DepletedRun, type ShieldBreak } from './shields3d'
import { costEnd, costRow, costStart } from './effectCost3d'

// The shield's body effects' own cost rows (`theater.mjs effects`): without them their time sits in
// the Equipment layer's '*' row with no effect named.
const SHIELD_DEPLETED_COST = costRow('Equipment', '5f5e948b', 'shield depleted arcs, per player')
const SHIELD_BREAK_COST = costRow('Equipment', '85659616', 'shield break, per player')
const EQUIPMENT_ACTIVATE_COST = costRow('Equipment', 'activate', 'equipment activate effect, per use')
const KNOCKBACK_BIPED_COST = costRow('Equipment', '3c38cb9c', 'repulsor push on a player, per push')
const THRUSTER_EVADE_COST = costRow('Equipment', '244caacd', 'thruster push contrail, per push')
import { toThree } from './tracks3d'
import { weaponClassAt } from './weaponClass3d'

type GrappleLine = ReplayDocumentReady['grappleLines'][number]
type Knockback = ReplayDocumentReady['knockbacks'][number]

/** The 2D toggles with no 3D control: their drawer defaults (`useReplaySettings`). */
export const PLACEMENT_TOGGLES_3D: PlacementToggles = { showUnnamed: false, showDropped: true }

/** Placements drawn outside the `placementShapes` aid: the game shows the wall's barrier, the screen's bubble, and the range of the sensor and the field. */
const ALWAYS_SHOWN: ReadonlySet<PlacementKind> = new Set<PlacementKind>(['wall', 'shroud', 'sensor', 'field'])

/**
 * headingOffset: a marker offset `o` (GLB axes, the model's rest pose) turned by the model's Halo
 * heading `headingDeg` about three's y, as `markerTurn` turns the marker's frame (GLB x goes to
 * (cos, 0, -sin)), into `out`.
 */
export function headingOffset(o: readonly number[], headingDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const h = THREE.MathUtils.degToRad(headingDeg)
  const c = Math.cos(h)
  const s = Math.sin(h)
  return out.set(o[0] * c + o[2] * s, o[1], -o[0] * s + o[2] * c)
}
/** placementDrawn — does the placement draw, whether or not the placement-shapes aid is on? */
export function placementDrawn(kind: PlacementKind, shapes: boolean): boolean {
  return shapes || ALWAYS_SHOWN.has(kind)
}

/** The Thruster's family in `abilityImpulses` (thrusterDashFx DASH_FAMILIES). */
const THRUSTER_FAMILY = 'thruster'
/** Body center height above the feet (u): the knockback arrow starts there. */
const BODY_ABOVE_FEET_U = 0.345
const UNIT_SCALE = new THREE.Vector3(1, 1, 1)
/** A marker key that is a StringID (8 hex digits), as the first-person weapon's `effectMarkers` name them. */
const HEX_MARKER = /^[0-9a-f]{8}$/
/** How many instances of one marker the first-person weapon search takes (the rig's index lists each). */
const MAX_WEAPON_MARKER_INSTANCES = 8
/** Arrow length per unit of published speed, and its cap (u). */
const KNOCKBACK_U_PER_SPEED = 0.2
const KNOCKBACK_MAX_U = 1.5

/** A placement window's time axis: a frame's real duration and the frame count. */
export interface EquipmentTime3d {
  frameMs: number
  frames: number
}

export function equipmentTime3d(doc: ReplayDocumentReady): EquipmentTime3d {
  return { frameMs: frameToMs(1, doc), frames: doc.frameCount }
}

/** A placement 2D would draw, with its shape and its last shown frame. */
export interface PlacementSpan3d {
  p: ReplayEquipmentPlacement
  kind: PlacementKind
  end: number
}

/** placementSpans3d — the document's drawable placements, through the 2D trace's gate. */
export function placementSpans3d(doc: ReplayDocumentReady, time: EquipmentTime3d): PlacementSpan3d[] {
  const out: PlacementSpan3d[] = []
  for (const p of drawablePlacements(doc)) {
    const kind = placementKind(p, PLACEMENT_TOGGLES_3D)
    if (!kind) continue
    out.push({ p, kind, end: placementEndFrame(p, kind, time) })
  }
  return out
}

/** placementShownAt — does the placement show anything at this frame? */
export function placementShownAt(s: PlacementSpan3d, frame: number, time: EquipmentTime3d): boolean {
  if (frame < s.p.t0 || frame > s.end) return false
  return placementShows(s.p, s.kind, { frame, ...time, ...PLACEMENT_TOGGLES_3D })
}

/** knockbackShownAt — is the knockback within its 2D effect window? */
export function knockbackShownAt(k: Knockback, frame: number, time: EquipmentTime3d): boolean {
  return waveProgress((frame - k.t) * time.frameMs, false) !== null
}

/**
 * knockbackArrow — the arrow's direction (three axes, unit) and length (u), or null without a
 * published pulse (2D then draws no trail either). A missing vertical counts as zero.
 */
export function knockbackArrow(k: Knockback): { dir: THREE.Vector3; length: number } | null {
  if (k.vx == null || k.vy == null) return null
  const dir = new THREE.Vector3(...toThree(k.vx, k.vy, k.vz ?? 0))
  const speed = dir.length()
  if (!(speed > 0)) return null
  return { dir: dir.divideScalar(speed), length: Math.min(speed * KNOCKBACK_U_PER_SPEED, KNOCKBACK_MAX_U) }
}

interface PlacementItem extends PlacementSpan3d {
  /**
   * The ground point (three axes); null when neither the floor nor a published height locates it.
   * Re-read whenever the ground's surfaces change (`resolveHeights`).
   */
  at: THREE.Vector3 | null
  /** Wall heading (Halo degrees), null without a source; unused outside wall and rift. */
  heading: number | null
}

interface RiftItem {
  s: RiftStation
  /** The height hint the floor is searched under (Halo z), null without one. */
  z: number | null
  /**
   * What `z` is, so the feet under it when no floor is found: `fxRoot`, the exchange's `fz`, the
   * unit's fx_root before the move (event 117's payload +4, CONFIRMED in exe 5da518ec,
   * infinite-library docs/research/translocator-tether-beam.md section 5), the Spartan's fx_root
   * marker height above the feet; `origin`, a biped's published origin (a pose read on its carrier,
   * or the carrier's track), the measured `originAboveFloor` above them; `object`, the anchor
   * object's own height.
   */
  zKind: 'fxRoot' | 'origin' | 'object'
  at: THREE.Vector3 | null
  heading: number
  /**
   * The anchor object's origin (three axes): the object's own published position when the station
   * opens on a pose that read it (`riftPoses[].src` "objet"), else the floor point `at` (FILL: an
   * exchange moves the anchor to the departure point; where no floor is found there, the feet under
   * the published height. Taken as-is, on Live Fire's decor floor the anchor's fx_root stood 0.97 u
   * over the floor, its loops and its initiate burst above the arriving player's head).
   */
  origin: THREE.Vector3 | null
  /** The station opens on the anchor object's own position (not re-read with the floor). */
  ownOrigin: boolean
}

/** One translocator teleport (`translocations[]`), located: where its owner leaves from and lands. */
interface TeleportItem {
  slot: number
  /** The film's teleport effects event (type 117): the teleport itself, the end of the warmup. */
  t: number
  /**
   * The event's own two positions (payload +4 and +0x10, the action root's space): the unit's fx_root
   * before and after the move, the tether's bare world ends and the owner complete effect's point
   * (infinite-library docs/research/translocator-tether-beam.md section 5). Null without them.
   */
  from: THREE.Vector3 | null
  to: THREE.Vector3 | null
}

interface GrappleItem {
  /** The document's pull, and the pull as the carrier holds it (`grappleReleased`). */
  src: GrappleLine
  l: GrappleLine
  anchor: THREE.Vector3 | null
}

/** Where the pickups layer drew an item pull's object this frame (`Pickups3dLayer.grappleItemAt`). */
export interface GrappleItemSource {
  grappleItemAt(line: GrappleLine): THREE.Vector3 | null
  /**
   * The pads the pickups layer draws, each with what it drew this frame (`PadSpot.last`): an
   * equipment item sitting on its pad (`last.item`) plays its pad effects (`paintPadItems`).
   */
  readonly spots?: readonly PadSpot[]
}

export class Equipment3dLayer implements ActionLayer3d {
  private readonly ctx: ActionContext
  // The document's items (`derive`: at construction, and again for a later document, `extend`).
  private time!: EquipmentTime3d
  private placements!: PlacementItem[]
  private rifts!: RiftItem[]
  private teleports!: TeleportItem[]
  private anchorLives!: AnchorLife[]
  private grapples!: GrappleItem[]
  private readonly items: GrappleItemSource | null
  private knockbacks!: readonly Knockback[]
  /** Every thruster push (`abilityImpulses`, family thruster): its frame and the carrier's slot, by frame. */
  private pushes!: readonly { t: number; slot: number }[]
  private readonly shapes: EquipmentShapes3d
  private readonly grapple: Grapple3d
  private readonly wall: DropWall3d
  /** The Threat Sensor's and Threat Seeker's thrown devices, the game's own models (`deployedDevices3d`). */
  private readonly devices: DeployedDevices3d
  private readonly shroud: Shroud3d
  /** The Shroud Screen's game material, from the weapon library (created once it is known). */
  private shroudAssets: ShroudAssets | null = null
  /** The deployed Drop Wall's model and shield, from the weapon library (read at load). */
  private wallAssets: DropWallAssets | null = null
  /** The deploy burst's hex-panel shell (ShroudMaterial.ShellEffect), drawn through the game's
   * own particle systems (`GameShotEffects.drawEffect`), its own pools separate from the shots
   * layer's (the pattern `flights3d.ts` FlightsLayer uses for the grenade flight glow). */
  private readonly shellEffects: GameShotEffects
  private readonly pools: readonly { begin(): void; end(): void; dispose(): void }[]
  private readonly scratch = { a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), q: new THREE.Quaternion(), bone: new THREE.Matrix4(), local: new THREE.Matrix4() }
  /** The translocator's active effect's marker frames (`activeFrames`), by marker and instance. */
  private readonly markerFrames = new Map<string, THREE.Matrix4>()
  /** The slot:marker pairs whose worn armor instance was not found (`reportUnworn`), reported once each. */
  private readonly unwornReported = new Set<string>()
  /** Every life's runs with its shield at zero (`shields3d.depletedRuns`): the broken shield's arcs. */
  private depleted!: readonly DepletedRun[]
  /** Every life's shield breaks (`shields3d.shieldBreaks`): the break effect's moments. */
  private breaks!: readonly ShieldBreak[]
  /** Every carried equipment use (`carriedEquipment[].uses`): its frame, slot and family, for its activate effect. */
  private activations!: readonly { frame: number; slot: number; family: string; weaponClass: string }[]
  /** Each slot's player (its gadget is looked up by xuid, `ActionContext.drawnGadget`). */
  private xuidOfSlot!: ReadonlyMap<number, string>
  /** The ground's surfaces version the heights were read on (`Ground.version`). */
  private groundVersion: number | undefined
  /** The stations' heights were read with the weapon library's translocator entry (`dropOf`). */
  private heightsWithMarker = false

  constructor(ctx: ActionContext, items?: GrappleItemSource) {
    this.ctx = ctx
    this.items = items ?? null
    this.derive(ctx.doc)
    this.shapes = new EquipmentShapes3d(ctx.root)
    this.grapple = new Grapple3d(ctx.root)
    this.wall = new DropWall3d(ctx.root)
    this.devices = new DeployedDevices3d(ctx.root, () => ctx.weaponLibrary?.() ?? null, ctx.projectileModelLoaded ? (key) => ctx.projectileModelLoaded!(key) : undefined)
    this.shroud = new Shroud3d(ctx.root)
    this.shellEffects = new GameShotEffects(ctx, undefined, false)
    this.pools = [this.shapes, this.grapple, this.wall, this.shroud, this.shellEffects]
  }

  /** derive reads the document's equipment items (placements, stations, teleports, grapples, shields, uses). */
  private derive(doc: ReplayDocumentReady): void {
    this.time = equipmentTime3d(doc)
    this.groundVersion = this.ctx.ground.version
    this.placements = placementSpans3d(doc, this.time).map((s) => this.placementItem(s))
    this.rifts = this.riftItems(doc)
    this.teleports = this.teleportItems(doc)
    this.anchorLives = this.anchorLifeItems()
    this.depleted = doc.tracks.flatMap((tr) => depletedRuns(tr.slot, vitalsOfLife(tr), tr.xuid || undefined, Math.max(tr.points[tr.points.length - 1]?.t ?? 0, vitalsOfLife(tr).at(-1)?.t ?? 0)))
    this.breaks = doc.tracks.flatMap((tr) => shieldBreaks(tr.slot, vitalsOfLife(tr), tr.xuid || undefined))
    this.xuidOfSlot = new Map(doc.tracks.flatMap((tr) => (tr.xuid ? [[tr.slot, tr.xuid] as const] : [])))
    this.activations = (doc.carriedEquipment ?? []).flatMap((c) => {
      const family = doc.abilityLabels?.[String(c.r)]?.family
      // The holder's weapon class at the use picks the device's activation clip (paintDeviceClipEffects).
      return family ? c.uses.map((frame) => ({ frame, slot: c.slot, family, weaponClass: weaponClassAt(doc, c.slot, this.xuidOfSlot.get(c.slot), frame) })) : []
    })
    this.grapples = doc.grappleLines
      .map((src) => ({ src, l: grappleReleased(src, doc.drawnWeapons.filter((d) => d.slot === src.slot).map((d) => d.t), this.time.frameMs) }))
      .filter(({ l }) => l.t1 > l.t0)
      .map(({ src, l }) => ({ src, l, anchor: this.anchorOf(l) }))
    this.knockbacks = doc.knockbacks.filter((k) => knockbackArrow(k) !== null)
    this.pushes = doc.abilityImpulses.filter((p) => p.family === THRUSTER_FAMILY).map((p) => ({ t: p.t, slot: p.slot })).sort((a, b) => a.t - b.t)
  }

  update(frame: number): void {
    if (this.ctx.ground.version !== this.groundVersion || (!this.heightsWithMarker && this.shellEffects.translocator())) this.resolveHeights()
    const inputs = this.ctx.inputs()
    for (const p of this.pools) p.begin()
    this.devices.begin()
    if (inputs.show.placements) {
      this.paintPlacements(frame, inputs)
      if (inputs.aids.placementShapes) this.paintRifts(frame, inputs)
      this.paintTranslocator(frame)
    }
    this.paintShieldDepleted(frame)
    this.paintShieldBreaks(frame)
    if (equipmentUseEffectsOn()) {
      this.paintEquipmentActivate(frame)
      this.paintDeviceClipEffects(frame)
      this.paintKnockbackEffects(frame)
      this.paintThrusters(frame)
    }
    this.paintPadItems(frame, inputs)
    this.paintGrapples(frame, inputs)
    if (inputs.aids.knockbackArrows) this.paintKnockbacks(frame, inputs)
    for (const p of this.pools) p.end()
  }

  /**
   * prepareEffects makes, at load, the pools of the translocator's game effects when the film places
   * an anchor or teleports, and of the Shroud Screen's deploy shell when it deploys one (CLAUDE.md,
   * "Anything new that draws": the shell's nine systems were made at its first deploy, LATE POOLS
   * on Streets d2d08aa2, 12-01).
   */
  async prepareEffects(): Promise<void> {
    const doc = this.ctx.doc
    const all: Promise<void>[] = []
    if (doc.riftPoses.length > 0 || doc.translocations.length > 0) all.push(this.shellEffects.prepareTranslocator())
    if (this.placements.some((it) => it.kind === 'shroud')) all.push(this.prepareShroudShell())
    if (this.placements.some((it) => it.kind === 'wall')) all.push(this.prepareWall())
    // The broken shield's arcs, for a film with a shield at zero on a living player.
    if (this.depleted.length > 0) all.push(this.shellEffects.prepareShieldDepleted())
    // The shield break's particle systems, for a film with a shield breaking.
    if (this.breaks.length > 0) all.push(this.shellEffects.prepareShieldBreak())
    // The pad effects of the equipment items, for a map with an equipment pad (`paintPadItems`). Every
    // item's: an equipment family's model key may not resolve yet at load, and the base equipment all
    // share one effect (7e955dc0, three pools).
    if (this.items?.spots?.some((s) => s.slot === 'equipment')) all.push(this.shellEffects.preparePadItems('all'))
    // The power-up items' own lens flares (the Active Camo's, the Overshield's: `drawPadItem`), made
    // hidden for every pad that holds a power-up.
    const powerups = (this.items?.spots ?? []).filter((s) => s.family === 'powerup').map((s) => s.index)
    if (powerups.length > 0) all.push(this.shellEffects.preparePadItemFlares(powerups))
    // The activate effects of the equipment the film's players use (`paintEquipmentActivate`), behind
    // the equipment effects gate: off, nothing is read or made.
    const used = this.activations.map((a) => a.family)
    if (used.length > 0 && equipmentUseEffectsOn()) all.push(this.shellEffects.prepareEquipmentActivate(used, this.activations))
    // The effects the used equipment's devices fire from their activation clips (paintDeviceClipEffects).
    if (used.length > 0 && equipmentUseEffectsOn()) all.push(this.shellEffects.prepareEquipmentClipEffects(used))
    if (doc.knockbacks.length > 0 && equipmentUseEffectsOn()) all.push(this.shellEffects.prepareKnockbackBiped())
    if (this.pushes.length > 0 && equipmentUseEffectsOn()) all.push(this.shellEffects.prepareThrusterEvade())
    await Promise.all(all)
  }

  /**
   * prepareModels loads, at load, the thrown devices' game models the film's placements draw (the
   * Threat Sensor's and Threat Seeker's, `deployedDevices3d`) and makes one hidden copy of each,
   * returned for the warm-up to compile (CLAUDE.md, "Anything new that draws").
   */
  prepareModels(): Promise<THREE.Object3D[]> {
    return this.devices.prepare(this.deviceKinds())
  }

  /** The thrown device kinds the document's placements draw (`prepareModels`, and `extend` for a new one). */
  private deviceKinds(): Set<DeployedKind> {
    const kinds = new Set<DeployedKind>()
    for (const it of this.placements) if (it.kind === 'sensor' || it.kind === 'seeker') kinds.add(it.kind)
    return kinds
  }

  /**
   * paintEquipmentActivate plays each equipment use's activate effect (`GameShotEffects
   * .drawEquipmentActivate`: Active Camo's blue light in the left hand, the Overshield's) once on its
   * holder, aged from the use frame (`carriedEquipment[].uses`, the frame the first-person clip
   * starts at too), each system at its location's body marker on the holder's animated skeleton, in
   * first person on the arms (837cc441 is on b_l_hand on both rigs).
   */
  private paintEquipmentActivate(frame: number): void {
    if (this.activations.length === 0 || !this.ctx.attachBoneNamed) return
    const fx = this.shellEffects
    const fps = 1000 / this.time.frameMs
    const viewer = this.ctx.firstPersonSlot(frame)
    for (const a of this.activations) {
      if (frame < a.frame || !slotShown(this.ctx, a.slot, a.frame)) continue
      const span = fx.equipmentActivateSeconds(a.family) * fps
      if (span <= 0 || frame > a.frame + span) continue
      const body = fx.equipmentActivate(a.family)
      if (!body) continue
      const firstPerson = viewer === a.slot
      const cost = costStart()
      fx.drawEquipmentActivate(a.family, (frame - a.frame) / fps, a.slot * 149 + a.frame, firstPerson, (loc) => {
        // First person: the exe's first-person marker search (0x1407f3870) runs after the
        // third-person pass and wins where it finds the marker; the body is not drawn here, so the
        // third-person pass stands in through the rig's bone of the same name (`activeFrames`).
        if (firstPerson) {
          const fp = this.firstPersonFrames(a.slot, body, loc)
          return fp.length > 0 ? fp : this.activeFrames(a.slot, body.locations[loc])
        }
        const on = this.activeFrames(a.slot, body.locations[loc])
        return on.length > 0 ? on : this.gadgetFrames(a.slot, firstPerson, body, loc)
      }, a.slot)
      costEnd(EQUIPMENT_ACTIVATE_COST, cost)
    }
  }

  /**
   * paintDeviceClipEffects plays the effects each use's device fires from its own activation clip
   * (`GameShotEffects.deviceClip`: the translocator's forearm charge fbe195c5 at frame 10 and burst
   * 22e2ca4b, frames of a 60 Hz clip), the clip picked by the holder's weapon class at the use (rifle,
   * else the `any` clip; a pistol's clip fires nothing). The device's clip starts with the holder's
   * use clip (the scen's parent animation matching, infinite-library equipment-activate-effects.md
   * 7.1), so each event fires `seconds` after the use frame. Each effect's locations resolve on the
   * drawn device only (the effect's own object; in first person its first-person copy): no drawn
   * device, no anchor, nothing drawn.
   */
  private paintDeviceClipEffects(frame: number): void {
    if (this.activations.length === 0) return
    const fx = this.shellEffects
    const fps = 1000 / this.time.frameMs
    const viewer = this.ctx.firstPersonSlot(frame)
    for (const a of this.activations) {
      if (frame < a.frame || !slotShown(this.ctx, a.slot, a.frame)) continue
      const clip = fx.deviceClip(a.family, a.weaponClass)
      if (!clip || clip.events.length === 0) continue
      const since = (frame - a.frame) / fps
      const firstPerson = viewer === a.slot
      clip.events.forEach((ev: DeviceClipEvent, k) => {
        const age = since - ev.seconds
        if (age < 0 || age > fx.deviceClipEventSeconds(ev)) return
        const cost = costStart()
        fx.drawDeviceClipEvent(ev, age, a.slot * 149 + a.frame + k * 31, firstPerson, (loc) => this.gadgetFrames(a.slot, firstPerson, ev.body, loc))
        costEnd(EQUIPMENT_ACTIVATE_COST, cost)
      })
    }
  }

  /**
   * firstPersonFrames: the world frames of location `loc` of activate effect `body` for the viewer's
   * own slot `slot`, in the exe's first-person search order (0x1407f3870; infinite-library
   * equipment-activate-effects.md s8): the hands model (`armsMarkers` on the shown rig's bones:
   * 837cc441 on b_l_hand, fx_root on b_pedestal), then the first-person weapon model (its
   * `effectMarkers`, by StringID), then the first-person copy of the equipment device
   * (`gadgetFrames`). Empty when none carries the marker: no anchor, nothing drawn there.
   */
  private firstPersonFrames(slot: number, body: ShieldBodyEffect, loc: string): readonly THREE.Matrix4[] {
    const name = body.locations[loc]
    const out: THREE.Matrix4[] = []
    if (!name) return out
    const arms = body.armsMarkers?.get(name)
    const bone = this.ctx.firstPersonBone
    if (arms && bone) {
      arms.forEach((m, k) => {
        if (!bone(m.bone, this.scratch.bone)) return
        out.push(this.markerFrame(`fp:${name}:${k}`).multiplyMatrices(this.scratch.bone, this.scratch.local.compose(m.p, m.q, UNIT_SCALE)))
      })
      if (out.length > 0) return out
    }
    const weapon = this.ctx.firstPersonWeapon?.() ?? null
    const anchor = this.ctx.firstPersonEffectAnchor
    if (weapon && anchor && HEX_MARKER.test(name)) {
      for (let k = 0; k < MAX_WEAPON_MARKER_INSTANCES; k++) {
        const world = this.markerFrame(`fpw:${name}:${k}`)
        if (!anchor(weapon, name, world, k)) break
        out.push(world)
      }
      if (out.length > 0) return out
    }
    return this.gadgetFrames(slot, true, body, loc)
  }

  /** markerFrame: the reused world matrix of key `key` (`markerFrames`). */
  private markerFrame(key: string): THREE.Matrix4 {
    let world = this.markerFrames.get(key)
    if (!world) this.markerFrames.set(key, (world = new THREE.Matrix4()))
    return world
  }

  /**
   * gadgetFrames: the world frames of location `loc` on the equipment gadget slot `slot` holds as
   * drawn this frame (`ActionContext.drawnGadget`: the first-person rig's in first person, the
   * body's otherwise), one per instance the gadget model carries (`ShieldBodyEffect.gadgetMarkers`,
   * the repulsor's d50de22b and 01f64024); empty without a drawn gadget or such a marker. The gadget
   * copy is static (its own animation is not played), so the markers are at the model's rest pose.
   */
  private gadgetFrames(slot: number, firstPerson: boolean, body: ShieldBodyEffect, loc: string): readonly THREE.Matrix4[] {
    const at = body.gadgetMarkers?.[loc]
    const xuid = this.xuidOfSlot.get(slot)
    if (!at?.length || !xuid) return []
    const gadget = this.ctx.drawnGadget?.(xuid, firstPerson)
    if (!gadget) return []
    gadget.object.updateWorldMatrix(true, false)
    const out: THREE.Matrix4[] = []
    at.forEach((p, k) => {
      const q = body.gadgetMarkerRotations?.[loc]?.[k]
      const key = `gadget:${loc}:${k}`
      let world = this.markerFrames.get(key)
      if (!world) this.markerFrames.set(key, (world = new THREE.Matrix4()))
      this.scratch.c.set(p[0], p[1], p[2])
      if (q) this.scratch.q.set(q[0], q[1], q[2], q[3])
      else this.scratch.q.identity()
      out.push(world.multiplyMatrices(gadget.object.matrixWorld, this.scratch.local.compose(this.scratch.c, this.scratch.q, UNIT_SCALE)))
    })
    return out
  }

  /**
   * paintKnockbackEffects plays what each player the Repulsor pushed shows (`GameShotEffects
   * .drawKnockbackBiped`, 3c38cb9c) once at the push (`knockbacks[].t`, the pushed player `slot`), at
   * fx_root on the pushed player's skeleton, its world-coordinate particle held where the body was.
   * The film publishes pushes of players only (EquipmentObjectKnockedBack paired with
   * EquipmentKnockbackPlayer); a pushed vehicle, grenade or projectile is not in the document.
   */
  private paintKnockbackEffects(frame: number): void {
    const fx = this.shellEffects
    if (this.ctx.doc.knockbacks.length === 0 || !fx.knockbackBiped() || !this.ctx.attachBoneNamed) return
    const brk = fx.knockbackBiped()!
    const fps = 1000 / this.time.frameMs
    const span = fx.knockbackBipedSeconds() * fps
    const viewer = this.ctx.firstPersonSlot(frame)
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    for (const k of this.ctx.doc.knockbacks) {
      if (frame < k.t || frame > k.t + span || !slotShown(this.ctx, k.slot, k.t)) continue
      const then = this.ctx.slotState(k.slot, k.t)
      const now = this.ctx.slotState(k.slot, frame)
      const shift = then && now
        ? this.scratch.c.set(...toThree(then.x, then.y, then.z)).applyMatrix4(root.matrixWorld)
          .sub(this.scratch.a.set(...toThree(now.x, now.y, now.z)).applyMatrix4(root.matrixWorld))
        : null
      const cost = costStart()
      fx.drawKnockbackBiped((frame - k.t) / fps, k.slot * 151 + k.t, viewer === k.slot, (loc) => this.activeFrames(k.slot, brk.locations[loc]), shift)
      costEnd(KNOCKBACK_BIPED_COST, cost)
    }
  }

  /**
   * paintPadItems draws the pad effects of each equipment item the pickups layer drew sitting on its
   * pad this frame (`PadSpot.last.item`): effe 7e955dc0's thin vertical line (prt3 dd5be119) and its
   * floating icon, at the item's fx_root (`GameShotEffects.drawPadItem`), depth-tested world particles
   * (INFERRED: a wall hides them; the pad's HUD marker is not). A power-up item draws none of its
   * effects (its pickup effect 4181207b hides its line while its pad shows the HUD marker,
   * navpoint_icon 1), only its own lens flare and cheap light (the Active Camo's blue, the Overshield's
   * gold: `drawPadItem`); weapons carry none (infinite-library equipment-pad-line.md R2.4). Follows
   * the pads switch, as the item does.
   */
  private paintPadItems(frame: number, inputs: Action3dInputs): void {
    const spots = this.items?.spots
    if (!spots || !inputs.show.weaponPads) return
    const age = frame / Math.max(1, inputs.framesPerSecond)
    for (const spot of spots) {
      const item = spot.slot === 'equipment' || spot.family === 'powerup' ? spot.last?.item : undefined
      if (item) this.shellEffects.drawPadItem(item.key, item.p, item.q, item.scale, age, spot.index, item.model)
    }
  }

  /** prepareShroudShell reads the shroud material (as `paintShroud` would at the first deploy) and makes its shell's pools. */
  private async prepareShroudShell(): Promise<void> {
    if (!this.shroudAssets) {
      const base = this.ctx.weaponLibrary?.() ?? null
      if (base) this.shroudAssets = new ShroudAssets(base)
    }
    const look = await this.shroudAssets?.read()
    // The bubble's face and its material, at load: made at the first bubble shown, its program
    // linked inside a draw (nit22, 2.6 ms).
    this.shroud.prepare(look ?? null)
    await this.shellEffects.prepareSupplied(look?.mat.shellEffect ?? null)
  }

  /** prepareWall reads the Drop Wall's model and shield at load and makes its first wall, hidden, for the warm-up. */
  private async prepareWall(): Promise<void> {
    if (!this.wallAssets) {
      const base = this.ctx.weaponLibrary?.() ?? null
      if (base) this.wallAssets = new DropWallAssets(base)
    }
    this.wall.prepare((await this.wallAssets?.read()) ?? null)
  }

  dispose(): void {
    for (const p of this.pools) p.dispose()
    this.devices.dispose()
    this.shroudAssets?.dispose()
    this.shroudAssets = null
    this.wallAssets?.dispose()
    this.wallAssets = null
  }

  // --- Preparation (once per document) -------------------------------------------------------

  /**
   * resolveHeights — re-read every floor under the equipment once the ground's surfaces change.
   *
   * WHY: the layer is built with the map (`enableAction`), and a Forge map's floor arrives later
   * with the variant layer (`useVariantLayer` -> `attachLayer` -> `Ground.setPickables`). Read once
   * at construction, the floor under a drop wall on such a map was the canvas far below (Outlook:
   * 50 u, out of the search window), so the wall stood on its published height instead: the panel
   * object's origin, 0.26 to 0.63 u above its planter's feet (38 walls of match 05dfe4e9), which
   * is how it hovered.
   */
  private resolveHeights(): void {
    this.groundVersion = this.ctx.ground.version
    this.heightsWithMarker = !!this.shellEffects.translocator()
    for (const it of this.placements) it.at = this.floorAt(it.p.x, it.p.y, it.p.z ?? null)
    for (const r of this.rifts) {
      r.at = this.floorAt(r.s.x, r.s.y, r.z, this.dropOf(r.zKind))
      if (!r.ownOrigin) r.origin = r.at
    }
    this.teleports = this.teleportItems(this.ctx.doc)
    this.anchorLives = this.anchorLifeItems()
    for (const g of this.grapples) g.anchor = this.anchorOf(g.l)
  }

  /**
   * dropOf — how far above the feet a station's published height stands (`RiftItem.zKind`): the
   * Spartan's fx_root marker height (`TranslocatorShot.ownerMarkerOffset`, the weapon library's; the
   * measured origin height until the library is read), the measured origin height, or 0. Read while
   * the layer is built, the library may not be: `shellEffects` is then not made yet.
   */
  private dropOf(kind: RiftItem['zKind']): number {
    if (kind === 'object') return 0
    const marker = kind === 'fxRoot' ? this.shellEffects?.translocator()?.ownerMarkerOffset?.[1] : undefined
    return marker ?? this.ctx.originAboveFloor
  }

  /**
   * floorAt — the floor under Halo (x, y), under height `z` when it is known; else `z` lowered by
   * `drop` (how far above the feet `z` stands, `dropOf`).
   */
  private floorAt(x: number, y: number, z: number | null, drop = 0): THREE.Vector3 | null {
    const y3 = this.ctx.ground.floorY(x, y, z) ?? (z === null ? null : z - drop)
    if (y3 === null) return null
    const [tx, , tz] = toThree(x, y, 0)
    return new THREE.Vector3(tx, y3, tz)
  }

  private placementItem(s: PlacementSpan3d): PlacementItem {
    const { p, kind } = s
    const at = this.floorAt(p.x, p.y, p.z ?? null)
    let heading: number | null = null
    if (kind === 'wall') heading = wallHeading(p, this.ctx.doc.tracks)?.deg ?? null
    else if (kind === 'rift') heading = p.h ?? this.ctx.slotState(p.owner, p.t0)?.h ?? 0
    return { ...s, at, heading }
  }

  /**
   * riftItems — the stations, located in height: the station only carries (x, y), the height comes
   * from the placement (`riftPoses[].z`) or the exchange (`translocations[].fz`) that opens it,
   * same slot and same frame; else the carrier's. The rift faces where its carrier was facing.
   */
  private riftItems(doc: ReplayDocumentReady): RiftItem[] {
    const zOf = new Map<string, { z: number; kind: RiftItem['zKind'] }>()
    for (const t of doc.translocations) if (t.fz !== undefined) zOf.set(`${t.slot}:${t.t}`, { z: t.fz, kind: 'fxRoot' })
    for (const p of doc.riftPoses) if (p.z !== undefined) zOf.set(`${p.slot}:${p.t}`, { z: p.z, kind: p.src === 'objet' ? 'object' : 'origin' })
    const objectAt = new Map<string, THREE.Vector3>()
    for (const p of doc.riftPoses) {
      if (p.src === 'objet' && p.x !== undefined && p.y !== undefined && p.z !== undefined) objectAt.set(`${p.slot}:${p.t}`, new THREE.Vector3(...toThree(p.x, p.y, p.z)))
    }
    return riftStations(doc).map((s) => {
      const carrier = this.ctx.slotState(s.slot, s.t0)
      const read = zOf.get(`${s.slot}:${s.t0}`)
      const z = read?.z ?? carrier?.z ?? null
      const zKind = read?.kind ?? 'origin'
      const at = this.floorAt(s.x, s.y, z, this.dropOf(zKind))
      const own = objectAt.get(`${s.slot}:${s.t0}`) ?? null
      return { s, z, zKind, at, heading: carrier?.h ?? 0, origin: own ?? at, ownOrigin: own !== null }
    })
  }

  /** teleportItems — each translocation located: the owner's fx_root where it leaves from and lands, as the event gives them. */
  private teleportItems(doc: ReplayDocumentReady): TeleportItem[] {
    const at = (x?: number, y?: number, z?: number) => (x === undefined || y === undefined || z === undefined ? null : new THREE.Vector3(...toThree(x, y, z)))
    return doc.translocations.map((t) => ({ slot: t.slot, t: t.t, from: at(t.fx, t.fy, t.fz), to: at(t.tx, t.ty, t.tz) }))
  }

  /**
   * anchorLifeItems — each anchor's life on its carrier (`anchorLives`: from its pose, or without a
   * read pose from its first exchange's initiate, to its last station's end), the warmup the weapon
   * library's (0 before it is read; re-read with the heights once it is, `resolveHeights`).
   */
  private anchorLifeItems(): AnchorLife[] {
    const warmup = this.shellEffects?.translocator()?.warmup ?? 0
    return anchorLives(this.ctx.doc, this.rifts.map((r) => r.s), warmup * (1000 / this.time.frameMs))
  }

  /** anchorAt — slot `slot`'s anchor station at `frame` (the one covering it) with its origin, null without one. */
  private anchorAt(slot: number, frame: number): (RiftItem & { origin: THREE.Vector3 }) | null {
    const r = this.rifts.find((x) => x.s.slot === slot && covers(x.s, frame))
    return r?.origin ? (r as RiftItem & { origin: THREE.Vector3 }) : null
  }

  /** anchorOf — the published anchor point; without a height, the floor under it near the shooter. */
  private anchorOf(l: GrappleLine): THREE.Vector3 | null {
    if (l.az !== undefined) return new THREE.Vector3(...toThree(l.ax, l.ay, l.az))
    return this.floorAt(l.ax, l.ay, this.ctx.slotState(l.slot, l.t0)?.z ?? null)
  }

  // --- Painting (every frame) ------------------------------------------------------------------

  /** feetAt — the feet of the biped at `slot` for this frame (three axes), raised by `lift`. */
  private feetAt(slot: number, frame: number, lift: number, out: THREE.Vector3): THREE.Vector3 | null {
    const s = this.ctx.slotState(slot, frame)
    if (!s) return null
    const [x, y, z] = toThree(s.x, s.y, s.z)
    return out.set(x, y - this.ctx.originAboveFloor + lift, z)
  }

  /** ownerInk — the placer's color at their placement (2D rule `inkOf`), a life's boundary included. */
  private ownerInk(p: ReplayEquipmentPlacement, inputs: Action3dInputs): THREE.Color {
    const neutral = inputs.inks.floor.edge
    if (p.owner < 0) return this.ctx.ink.of(neutral)
    // An object dropped on death is born at `lifeEnd + 1`: the frame before is still the dropper's.
    const css = inputs.colorOfSlot(p.owner, p.t0) ?? inputs.colorOfSlot(p.owner, p.t0 - 1) ?? neutral
    return this.ctx.ink.of(css)
  }

  private paintPlacements(frame: number, inputs: Action3dInputs): void {
    const ink = this.ctx.ink
    const rift = { a: ink.of(inputs.inks.rift.rim), b: ink.of(inputs.inks.rift.core) }
    for (const it of this.placements) {
      if (!it.at || !placementDrawn(it.kind, inputs.aids.placementShapes)) continue
      if (!slotShown(this.ctx, it.p.owner, it.p.t0)) continue
      if (it.kind === 'wall') {
        this.paintWall(it, it.at, frame, ink.of(inputs.inks.wall))
        continue
      }
      if (it.kind === 'shroud') {
        this.paintShroud(it, it.at, frame)
        continue
      }
      if (!placementShownAt(it, frame, this.time)) continue
      const ageMs = (frame - it.p.t0) * this.time.frameMs
      switch (it.kind) {
        case 'rift':
          this.shapes.rift(it.at, it.heading ?? 0, rift)
          break
        case 'sensor': {
          const center = this.sensorCenter(it, it.at)
          this.devices.device('sensor', center)
          this.shapes.sensor(center, ageMs, this.ownerInk(it.p, inputs))
          break
        }
        case 'seeker':
          this.devices.device('seeker', it.at)
          this.shapes.seeker(it.at, ageMs, this.ownerInk(it.p, inputs))
          break
        case 'field':
          this.shapes.field(it.at, this.ownerInk(it.p, inputs))
          break
        default:
          this.shapes.dropped(it.at, this.ownerInk(it.p, inputs))
      }
    }
  }

  /**
   * sensorCenter — the threat sensor's device and the center of its sphere: its published position
   * (it sticks to the floor or a wall where it lands), the ground point under it without a height.
   */
  private sensorCenter(it: PlacementItem, at: THREE.Vector3): THREE.Vector3 {
    return it.p.z != null ? this.scratch.c.set(...toThree(it.p.x, it.p.y, it.p.z)) : at
  }

  /**
   * paintWall — the drop wall: the game's deployed object (`dropWall3d`) at the placement, turned
   * to its heading, forming from the deployment and dissolving after its end (`dropWall3d_logic`).
   * Without a heading, the 2D ring on the ground over its window: no orientation is invented.
   */
  private paintWall(it: PlacementItem, at: THREE.Vector3, frame: number, color: THREE.Color): void {
    if (it.heading === null) {
      if (placementShownAt(it, frame, this.time)) this.shapes.wallRing(at, color)
      return
    }
    const phase = wallPhaseAt(it.p.t0, it.end, frame, this.time.frameMs)
    if (phase) this.wall.wall(at, it.heading, phase, (frame * this.time.frameMs) / 1000)
  }

  /**
   * paintShroud — the shroud screen's bubble over its window (`shroud3d_logic`), centered on the
   * bubble's published position (the grenade's rest without a read bubble), on the ground point
   * under it when the height is not published. Drawn from the game's own material
   * (`shroudMaterial3d.ts`, the weapon library's `shroud` entry): nothing draws before the library
   * is read, never a guessed look. The dissolve sweep (`shroudFormationAt`) uses the library's own
   * formation duration once it is known, the decode's INFERRED 0.25 s fallback before then.
   *
   * The deploy burst's hex-panel shell (`look.mat.shellEffect`) plays once from the bubble's own
   * deploy start (`it.p.t0`, the same instant the bubble's formation sweep starts), timed by the
   * effect's own event delay/duration as the Library's `effe` reader measured them (event 3, delay
   * 0.1 s, duration 0.4 s — shroud-screen.md Addendum B), not a constant guessed here; past the
   * effect's systems' own one-shot lifetime it draws nothing (`GameShotEffects.drawEffect` kills at
   * `Infinity` only because the systems themselves end on their own event bounds, same as
   * `drawGrenadeDetonation`). Absent in an older library, or when nothing laid out: not drawn.
   */
  private paintShroud(it: PlacementItem, at: THREE.Vector3, frame: number): void {
    const bubble = shroudBubbleAt(it.p.t0, it.end, frame, this.time.frameMs)
    if (!bubble) return
    if (!this.shroudAssets) {
      const base = this.ctx.weaponLibrary?.() ?? null
      if (base) this.shroudAssets = new ShroudAssets(base)
    }
    const look = this.shroudAssets?.get() ?? null
    // The script's shroudFormationVisualTime (CONFIRMED 0.5 s), not the bloc's 0.25 the library entry carries.
const formationS = SHROUD_FORMATION_FALLBACK_S
    const dissolve = shroudFormationAt(it.p.t0, it.end, frame, this.time.frameMs, formationS, formationS)
    const t = (frame * this.time.frameMs) / 1000
    const center = it.p.z != null ? this.scratch.b.set(...toThree(it.p.x, it.p.y, it.p.z)) : at
    this.shroud.bubble(center, bubble, look, t, dissolve)
    const shellAge = ((frame - it.p.t0) * this.time.frameMs) / 1000
    this.shellEffects.drawEffect(look?.mat.shellEffect ?? null, center, shellAge, it.p.t0 | 0, 500)
  }

  /**
   * paintThrusters — the game's own push effect at every thruster use (`abilityImpulses`, family
   * thruster; `GameShotEffects.drawThrusterEvade`: effe 244caacd's contrail efge 9841a91c, laid
   * behind the carrier from his back marker d1b1ddf0 as he moves), behind the equipment effects gate.
   * The marker has one instance per chest armor permutation (60, all on b_spine3); `activeFrames`
   * gives the one of the chest piece the carrier wears.
   */
  private paintThrusters(frame: number): void {
    const fx = this.shellEffects
    const body = fx.thrusterEvade()
    if (!body || this.pushes.length === 0 || !this.ctx.attachBoneNamed) return
    const fps = 1000 / this.time.frameMs
    const span = fx.thrusterEvadeSeconds() * fps
    const viewer = this.ctx.firstPersonSlot(frame)
    for (const p of this.pushes) {
      if (p.t > frame) break
      if (frame > p.t + span || !slotShown(this.ctx, p.slot, p.t)) continue
      const cost = costStart()
      fx.drawThrusterEvade((frame - p.t) / fps, p.slot * 157 + p.t, viewer === p.slot, (loc) => this.activeFrames(p.slot, body.locations[loc]))
      costEnd(THRUSTER_EVADE_COST, cost)
    }
  }

  /**
   * paintTranslocator — the Quantum Translocator as the game draws it, from its tags
   * (`TranslocatorShot`, translocator_effects.go), nothing before the weapon library is read. When
   * each plays is the exe's (infinite-library docs/research/translocator.md, exe 5da518ec):
   *  - the anchor's own effects (bloc 8d85ecff's attachments 6f791d23 and c225d16f), looping on every
   *    rift station (`riftStations`: from the pose to the read deletion of the object, moved to the
   *    departure point by an exchange), their age counted from the station's start;
   *  - the active effect (86f92e61) on the owner's fx_root from the anchor's placement, looping,
   *    to the anchor's end (INFERRED: the exe never stops it, the equipment's end does; the anchor's
   *    end is the film's nearest fact), not while he is out of life;
   *  - the ready effect (6556d75e) on the anchor's fx_root, once at the placement + the activation
   *    completion time (0.6 s) and once at each initiate + warmup + cooldown (the teleport + 3 s),
   *    each only while the anchor lives;
   *  - at each initiate, the warmup (0.2 s) before the teleport (`translocations[].t`, the film's
   *    event 117, the teleport itself): the anchor initiate effect (c0a24219) at the anchor's
   *    damage_location (794a44d7) where it stands;
   *  - at each teleport: the owner complete effect (3649792e) at his fx_root where he lands (the
   *    event's arrival position as it is: event 117's positions are the unit's fx_root, CONFIRMED), and the
   *    tether (1b533148: its cheap light and its three beams) from the departure point to the arrival.
   * FILLS: the anchor markers' offsets are added without the anchor's turn (they are straight up); the
   * Spartan's fx_root offset (1.35 cm off its axis) and frame turn with his heading; the tether's first location (66917cbd) is unresolved, so its
   * light starts at the departure fx_root. Its beams run between the event's own two positions, the
   * unit's fx_root before and after the move, bare world points copied once (CONFIRMED,
   * infinite-library docs/research/translocator-tether-beam.md section 5: the part runs from "up"
   * at the departure to "child" at the arrival), so they never ride the unit.
   */
  private paintTranslocator(frame: number): void {
    const fx = this.shellEffects
    const tl = fx.translocator()
    if (!tl) return
    const fps = 1000 / this.time.frameMs
    const toS = (frames: number) => frames / fps
    const viewer = this.ctx.firstPersonSlot(frame)
    const at = this.scratch.a
    const owner = tl.ownerMarkerOffset ?? [0, 0, 0]
    const turn = this.scratch.q
    const anchorTurn = (r: RiftItem, marker: string | undefined) => (marker ? markerTurn(tl.anchorMarkerRotations?.[marker], r.heading, turn) : null)
    const onAnchor = (o: THREE.Vector3, marker: string | undefined) => {
      const m = (marker && tl.anchorMarkers[marker]) || [0, 0, 0]
      return at.set(o.x + m[0], o.y + m[1], o.z + m[2])
    }
    for (const r of this.rifts) {
      if (r.origin && covers(r.s, frame) && slotShown(this.ctx, r.s.slot, r.s.t0)) fx.drawTranslocatorAnchor(r.origin, toS(frame - r.s.t0), r.s.slot * 131 + r.s.t0, r.heading)
    }
    const warmup = tl.warmup ?? 0
    const ready = (slot: number, t: number, seed: number) => {
      if (frame < t) return
      const r = this.anchorAt(slot, Math.round(t))
      if (r) fx.drawTranslocatorMoment('ready', onAnchor(r.origin, tl.readyMarker), toS(frame - t), seed, false, anchorTurn(r, tl.readyMarker))
    }
    for (const life of this.anchorLives) {
      if (!slotShown(this.ctx, life.slot, life.t0)) continue
      if (frame >= life.t0 && frame <= life.t1) {
        const feet = this.feetAt(life.slot, frame, 0, this.scratch.c)
        const h = this.ctx.slotState(life.slot, frame)?.h ?? 0
        if (feet) fx.drawTranslocatorActive(feet.add(headingOffset(owner, h, this.scratch.b)), toS(frame - life.t0), life.t0, viewer === life.slot, markerTurn(tl.ownerMarkerRotation, h, turn), tl.activeLocations && this.ctx.attachBoneNamed ? (loc) => this.activeFrames(life.slot, tl.activeLocations?.[loc]) : null)
      }
      if (tl.activationTime !== undefined) ready(life.slot, life.t0 + tl.activationTime * fps, life.t0 + 7)
    }
    for (const t of this.teleports) {
      const initiate = t.t - warmup * fps
      if (frame < initiate || !slotShown(this.ctx, t.slot, t.t)) continue
      const anchor = this.anchorAt(t.slot, Math.floor(initiate))
      if (anchor) fx.drawTranslocatorMoment('anchorInitiateTeleport', onAnchor(anchor.origin, tl.anchorInitiateMarker), toS(frame - initiate), t.t, false, anchorTurn(anchor, tl.anchorInitiateMarker))
      if (tl.cooldown !== undefined) ready(t.slot, initiate + (warmup + tl.cooldown) * fps, t.t + 7)
      if (frame < t.t) continue
      const age = toS(frame - t.t)
      if (t.to) fx.drawTranslocatorMoment('ownerCompleteTeleport', t.to, age, t.t + 1, viewer === t.slot, markerTurn(tl.ownerMarkerRotation, this.ctx.slotState(t.slot, t.t)?.h ?? 0, turn))
      if (t.from && t.to) fx.drawTranslocatorTether(t.from, t.to, age, t.t + 2)
    }
  }
  /**
   * paintShieldDepleted draws the broken shield's arcs (`GameShotEffects.drawShieldDepleted`, effe
   * 5f5e948b) on each player whose shield is at zero at `frame` (`depletedRuns`), aged from the drop
   * to zero, each system at its location's body marker on the player's animated skeleton.
   */
  private paintShieldDepleted(frame: number): void {
    const fx = this.shellEffects
    const loop = fx.shieldDepleted()
    if (!loop || this.depleted.length === 0 || !this.ctx.attachBoneNamed) return
    const fps = 1000 / this.time.frameMs
    const viewer = this.ctx.firstPersonSlot(frame)
    const inputs = this.ctx.inputs()
    for (const r of this.depleted) {
      if (frame < r.t0 || frame > r.t1 || !slotShown(this.ctx, r.slot, r.t0)) continue
      const cost = costStart()
      fx.drawShieldDepleted((frame - r.t0) / fps, r.slot * 131 + r.t0, viewer === r.slot, (loc) => this.activeFrames(r.slot, loop.locations[loc]), this.teamColor(r.xuid, inputs))
      costEnd(SHIELD_DEPLETED_COST, cost)
    }
  }

  /**
   * paintShieldBreaks plays the shield break's particle systems and light
   * (`GameShotEffects.drawShieldBreak`, effe 85659616) once on each player whose shield broke within
   * the effect's length before `frame` (`shieldBreaks`), aged from the break, at fx_root on the
   * player's animated skeleton; its world-coordinate systems held where the body was at the break.
   */
  private paintShieldBreaks(frame: number): void {
    const fx = this.shellEffects
    const brk = fx.shieldBreak()
    if (!brk || this.breaks.length === 0 || !this.ctx.attachBoneNamed) return
    const fps = 1000 / this.time.frameMs
    const span = fx.shieldBreakSeconds() * fps
    const viewer = this.ctx.firstPersonSlot(frame)
    const inputs = this.ctx.inputs()
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    for (const b of this.breaks) {
      if (frame < b.t || frame > b.t + span || !slotShown(this.ctx, b.slot, b.t)) continue
      const then = this.ctx.slotState(b.slot, b.t)
      const now = this.ctx.slotState(b.slot, frame)
      const shift = then && now
        ? this.scratch.c.set(...toThree(then.x, then.y, then.z)).applyMatrix4(root.matrixWorld)
          .sub(this.scratch.a.set(...toThree(now.x, now.y, now.z)).applyMatrix4(root.matrixWorld))
        : null
      const cost = costStart()
      fx.drawShieldBreak((frame - b.t) / fps, b.slot * 137 + b.t, viewer === b.slot, (loc) => this.activeFrames(b.slot, brk.locations[loc]), shift, this.teamColor(b.xuid, inputs))
      costEnd(SHIELD_BREAK_COST, cost)
    }
  }

  /**
   * teamColor: the team color slot the shield's body effects take (linear RGB), as the break's
   * sparks take it (shieldSparks3d): the page's ally or enemy color, the effects' core color for a
   * player whose side is not known.
   */
  private teamColor(xuid: string | undefined, inputs: Action3dInputs): [number, number, number] {
    const ally = xuid ? inputs.pageAllegiance.ofXuid(xuid) : null
    if (ally !== null) {
      const fx = inputs.inks.teamOf(ally).fx
      return [fx[0], fx[1], fx[2]]
    }
    const c = this.ctx.ink.of(inputs.inks.fx.core)
    return [c.r, c.g, c.b]
  }

  /**
   * activeFrames: the world frames of body marker `name` on slot `slot`'s animated skeleton, one per
   * instance whose bone is drawn (`ActionContext.attachBoneNamed`: its bone, then the marker's
   * offset and rotation in that bone's frame); empty for no marker or none drawn (in first person
   * the rig has no pelvis or legs). A marker with one instance per armor piece (the thruster's
   * d1b1ddf0, one per chest permutation) gives the one of the piece the slot's player wears
   * (`wornInstances`, `ActionContext.armorOf`); when that is not known (no armory read, or a piece the
   * marker lacks) the first bound instance stands in, reported once per player and marker. The
   * matrices are reused from frame to frame.
   */
  private activeFrames(slot: number, name: string | undefined): readonly THREE.Matrix4[] {
    const out: THREE.Matrix4[] = []
    if (!name) return out
    const worn = wornInstances(this.shellEffects.bodyMarkers(name), this.ctx.armorOf?.(slot) ?? null)
    if (worn.fallback) this.reportUnworn(slot, name)
    worn.list.forEach((m, k) => {
      const bone = this.scratch.bone
      if (this.ctx.attachBoneNamed?.(slot, m.bone, bone) !== 'drawn') return
      const key = `${name}:${k}`
      let world = this.markerFrames.get(key)
      if (!world) this.markerFrames.set(key, (world = new THREE.Matrix4()))
      out.push(world.multiplyMatrices(bone, this.scratch.local.compose(m.p, m.q, UNIT_SCALE)))
    })
    return out
  }

  /** reportUnworn: says once per slot and marker that the first armor-bound instance of `name` stands in for the worn one. */
  private reportUnworn(slot: number, name: string): void {
    const key = `${slot}:${name}`
    if (this.unwornReported.has(key)) return
    this.unwornReported.add(key)
    console.info(`3D replay: body marker ${name} has no instance for the armor slot ${slot} wears (armory ${this.ctx.armorOf?.(slot) ? 'read' : 'not read'}); its first armor-bound instance stands in`)
  }

  private paintRifts(frame: number, inputs: Action3dInputs): void {
    const ink = { a: this.ctx.ink.of(inputs.inks.rift.rim), b: this.ctx.ink.of(inputs.inks.rift.core) }
    for (const r of this.rifts) {
      if (r.at && covers(r.s, frame) && slotShown(this.ctx, r.s.slot, r.s.t0)) this.shapes.rift(r.at, r.heading, ink)
    }
  }

  private paintGrapples(frame: number, inputs: Action3dInputs): void {
    const color = this.ctx.ink.of(inputs.inks.grapple)
    for (const g of this.grapples) {
      const phase = g.anchor ? grapplePhaseAt(g.l, frame, this.time.frameMs) : null
      if (!g.anchor || !phase || !slotShown(this.ctx, g.l.slot, g.l.t0)) continue
      const hand = grappleHandAt(this.ctx, g.l.slot, frame, toThree, this.scratch.a)
      if (!hand) continue
      // AN ITEM PULL: the hook goes to the object and rides it back to the hand. Its end is where the
      // pickups layer drew the object this frame (on its pad, then in flight); without a drawn item
      // (pads hidden, a weapon on the ground), the anchor carried toward the hand at the same pace.
      let anchor = g.anchor
      if (g.l.item) {
        const drawn = this.items?.grappleItemAt(g.src) ?? null
        anchor = drawn ?? this.scratch.c.lerpVectors(g.anchor, hand, phase.carry)
      }
      this.grapple.pull(hand, anchor, phase, color, inputs.aids.grappleLines)
    }
  }

  private paintKnockbacks(frame: number, inputs: Action3dInputs): void {
    for (const k of this.knockbacks) {
      if (!knockbackShownAt(k, frame, this.time)) continue
      // The arrow names the pushed player and its author: it shows when either is shown.
      if (!slotsShown(this.ctx, [k.slot, k.by], k.t)) continue
      const arrow = knockbackArrow(k)
      const from = this.feetAt(k.slot, frame, BODY_ABOVE_FEET_U, this.scratch.b)
      if (!arrow || !from) continue
      // The AUTHOR's color at the frame of the knockback, else the pushed player's (2D rule).
      const css = (k.by != null ? inputs.colorOfSlot(k.by, k.t) : null) ?? inputs.colorOfSlot(k.slot, k.t)
      this.shapes.arrow(from, arrow.dir, arrow.length, this.ctx.ink.of(css ?? inputs.inks.fx.core))
    }
  }
}
