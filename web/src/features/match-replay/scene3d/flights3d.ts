// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * flights3d.ts — FLIGHTS AND EXPLOSIONS IN THE 3D SCENE: grenades, shot projectiles (rockets,
 * mortar...), and what happens at the end of their flight.
 *
 * Flights are the document's own (`projectiles`), over the same window as the 2D (the flight,
 * then a short trail). The path travelled (the trail) is an analysis aid
 * (`aids3d.projectilePaths`), off by default: the game only shows the flying object. Explosions
 * are the 2D's own (`buildRestFx`: grenades by type, shot projectiles whose weapon detonates),
 * at the same frame (explosion, Dynamo nappe, halo).
 *
 * THE HEIGHT OF A FLIGHT IS PUBLISHED since schema 126 (`Projectile.z`, one height per point of
 * `p`): the film replicates the object's position on all three axes at ~60 Hz, and the document keeps
 * the first sample of each frame. A flight is drawn THROUGH those points, so the arc, every bounce
 * off the floor or a wall, and the roll to rest are the game's own. Between two points the head
 * moves in a straight line (`flightPointAt`): at one frame per point a ballistic sag is under a
 * centimeter, and a smoothing spline would round off each bounce and dip through the floor.
 *
 * An artifact older than schema 126 has no height: it is INTERPOLATED along the distance
 * travelled, from the thrower's hand to the floor under the detonation point (`heightsAlong`).
 *
 * A detonation plays out as in the game, in under a second (`explosionFx3d`, placed by
 * `explosions3d`): flash, fireball in billows, sparks, a smoke veil, and a brief light that
 * lights the room (`flash3d`), all functions of the time elapsed since the published
 * detonation. The damage-radius sphere is an analysis aid (`aids3d.blastRadius`), off by
 * default.
 *
 * A grenade whose game model is loaded (`ActionContext.grenadeModel`) shows it in place of the
 * glowing head, tumbling; placed before it detonates (flight finished before the published
 * explosion), it stays at the end of its flight until the explosion. The plasma grenade has no
 * model: it shows its GLOWING ORB (blue-white core, saturated blue halo, pulsed over time;
 * `grenadeLook3d`), in flight as much as at rest. Where the library reads the effects its projectile
 * carries (schema 12, `GameShotEffects.drawGrenade`: the plasma's looping glow sprite 5740a83d, from
 * its `proj` tag), they play on it in flight, stuck and at rest, and the orb's core is a STAND-IN for
 * the model's self-illumination (not decoded), drawn past the bloom threshold with a light around it
 * (`PLASMA_CORE_HDR`, `PLASMA_GLOW_*`).
 *
 * A PROJECTILE THAT STICKS (schema 128, `Projectile.attach`) stops replicating its position: the film
 * names what it is stuck to instead, a node of the parent and its offset in that node's frame. From
 * the attach frame until the explosion it rides that bone of the body the scene draws for the parent
 * (`ActionContext.attachBone`); in first person on him, the arms rig's bone of the same name, or
 * nothing when the rig has no such bone. A parent the scene draws no body for (a device, a weapon, a
 * Forge object, a dead player) leaves the projectile at the end of its flight, as before.
 *
 * A THROW WITHOUT A FLIGHT (schema 129, `Grenade.deto`): a grenade stuck point-blank replicates no
 * flight, so nothing flies; its explosion is the film's own detonation of the projectile the throw
 * created, placed at its published position AND height (`GrenadeRestFx.z`). From the throw until
 * that explosion it rides the body it stuck to (`stuckGrenades3d`).
 */
import { drawOnce } from './singlePass3d'
import * as THREE from 'three'

import { msToFrames } from '@/lib/replay/replayLogic'
import type { ReplayProjectileReady } from '@/lib/replay/replayReadyTypes'

import { fxTintOf, type FxTint } from '../layers/fxInk'
import { DYNAMO_REST_HOLD_MS, GRENADE_REST_HOLD_MS, restKindOf, sticksOnImpact, type GrenadeRestFx } from '../model/grenadeFx'
import { buildRestFx } from '../model/shotImpactFx'
import { dispenserGrenadesOf } from '../model/dispenserGrenades'
import { flightSegmentAt } from '../model/flightSegment'
import { vehicleShotStyleOf } from '../model/vehicleWeaponRegistry'
import { releasesCharge } from '../model/weaponCharge'
import { InstancePool, SegmentPool, firstFrom } from './actionKit'
import { grenadeLookOf, plasmaPulse, PLASMA_CORE_MIX, PLASMA_CORE_RADIUS, PLASMA_HALO_DIM, PLASMA_HALO_MULT, PLASMA_PULSE_DEPTH, SHOT_ORB_RADIUS, type GrenadeFlightLook } from './grenadeLook3d'
import { drawRecorder, ledgerId } from './drawRecorder3d'
import { blastLight, blastStyleOf } from './explosionFx3d'
import { BLAST_LIFT, blastLiftOver, Explosions3d } from './explosions3d'
import { stuckGrenadesOf, stuckPointAt, type StuckGrenade } from './stuckGrenades3d'
import { GameShotEffects, type CarrierTrack } from './gameShotEffects3d'
import { WeaponModelPool, weaponModelKey } from './weaponModels3d'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import type { SceneObject } from './cameraScript3d'
import { MUZZLE_HEIGHT } from './body3d'
import { toThree } from './tracks3d'

// A flight stays briefly visible after its last point (the 2D's own trail).
const TAIL_FRAMES = 7
const TRAIL_RADIUS = 0.01
const HEAD_RADIUS = 0.05
// On the ground, the object rests on its face, not its center.
const REST_LIFT = 0.08
/** An explosion's damage radius (u, ~3.4 m), the 2D's own: the analysis aid shows it. */
export const BLAST_RADIUS = 1.1
/** The damage-radius sphere holds for one second, and fades out. */
const BLAST_RADIUS_SECONDS = 1
const NAPPE_RADIUS = 0.9
const HALO_RADIUS = 0.3
// A detonation's light lights the room over ~18 m.
const DETONATION_LIGHT_RANGE = 6
// This light's color: the blast's tint mixed with incandescent white.
const DETONATION_CORE_MIX = 0.35

// The grenade tumbles by the distance it travels (rad per unit, about two turns a second at a
// throw's ~12 u/s), around a tilted axis: it stops turning once it lies still.
const GRENADE_SPIN_PER_UNIT = (4 * Math.PI) / 12
const SPIN_AXIS = new THREE.Vector3(1, 0, 0.4).normalize()
/** An object's forward (Halo +X, the same axis in the GLB's (x, z, -y)): a shot projectile's model faces its heading. */
const FORWARD = new THREE.Vector3(1, 0, 0)

interface Flight {
  /** The flight's index in `doc.projectiles` (the ledger's `projectile/<i>`). */
  index: number
  /** The throw's index in `doc.grenades` when the flight is a grenade's (`grenade/<i>`). */
  grenadeIndex: number | null
  t0: number
  /** Absolute frame of each point. */
  at: number[]
  pts: THREE.Vector3[]
  /** The distance travelled up to each point (u), for the tumble. */
  dist: number[]
  end: number
  /** Frame of the published explosion (`Projectile.detoT`). */
  detoT: number
  /** The thrown grenade's rank, null for a shot projectile. */
  grenade: number | null
  /** A shot projectile's weapon library key (`weaponModelKey` of its shot's `w`), null otherwise. */
  weapon: string | null
  /** The film marks this shot a held charge's release (`Shot.charged`); false for a grenade or a normal shot. */
  charged: boolean
  /** The flight's shape (`grenadeLook3d`): the game model, or the plasma orb. */
  look: GrenadeFlightLook
  /** The orb's core radius (u), when the flight is one. */
  orbRadius: number
  tint: FxTint
  /**
   * Stuck to something (`Projectile.attach`, schema 128): from `from` until the explosion, the
   * projectile sits on bone `node` of the body drawn for slot `slot`, at `pose` in that bone's
   * frame (three axes). Null: it does not stick, or an older artifact.
   */
  attach: { from: number; slot: number; node: number; pose: THREE.Vector3 } | null
}

interface Blast {
  rest: GrenadeRestFx
  at: THREE.Vector3
  hold: number
  kind: 'explosion' | 'nappe' | 'halo'
  tint: FxTint
  /** How far the explosion's center rises over `at` (`blastLiftOver`): none for a detonation already in the air. */
  lift: number
  /** The detonation's height over the floor under it (Infinity when none is under it): `detonatesAirborne`'s ray. */
  floorGap: number
  /** The grenade's heading at the end of its flight (`lastHeading`), null without one: where its scorch looks for the surface it stuck into. */
  into: THREE.Vector3 | null
}

export class Flights3dLayer implements ActionLayer3d {
  private readonly trails: SegmentPool
  private readonly heads: InstancePool
  /** Plasma orbs' cores (additive). */
  private readonly plasmaCore: InstancePool
  /** Plasma orbs' halos (additive, wider, more muted). */
  private readonly plasmaHalo: InstancePool
  private readonly blasts: InstancePool
  private readonly nappes: InstancePool
  /** Damage-radius spheres (analysis aid). */
  private readonly radii: InstancePool
  private readonly explosions: Explosions3d
  private readonly pools: readonly { begin(): void; end(): void; dispose(): void }[]
  private readonly flashInk = new THREE.Color()
  private readonly models: WeaponModelPool
  private flights: Flight[] = []
  /** Grenades stuck point-blank, with no flight (`stuckGrenades3d`). */
  private sticks: StuckGrenade[] = []
  /** The longest stick (frames), `update`'s window over the sticks. */
  private maxStick = 0
  private blastList: Blast[] = []
  private maxHold = 0
  private maxSpan = 0
  private readonly p = new THREE.Vector3()
  /** A shot flight's heading (`headingAt`). */
  private readonly dir = new THREE.Vector3()
  /** The flights by projectile index (`objectAt`), made on first use. */
  private flightByIndex: Map<number, Flight> | null = null
  private readonly q = new THREE.Quaternion()
  /** The world matrix of an attached projectile's bone, and its parts (`drawAttached`). */
  private readonly bone = new THREE.Matrix4()
  private readonly boneAt = new THREE.Vector3()
  private readonly boneQ = new THREE.Quaternion()
  private readonly boneScale = new THREE.Vector3()
  private readonly orbTint = new THREE.Color()
  private readonly orbCore = new THREE.Color()
  private readonly orbHalo = new THREE.Color()
  private readonly ctx: ActionContext
  /** The game's effects a thrown grenade's projectile carries (`GameShotEffects.drawGrenade`). */
  private readonly game: GameShotEffects
  private readonly glowInk = new THREE.Color()
  private readonly restAt = new THREE.Vector3()
  private readonly warmAt = new THREE.Vector3()

  constructor(ctx: ActionContext) {
    this.ctx = ctx
    this.game = new GameShotEffects(ctx, undefined, false)
    const glow = () => new THREE.MeshBasicMaterial({ toneMapped: false })
    const additive = () => new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })
    const veil = () => new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, opacity: 0.4, depthWrite: false })
    this.indexFlights()
    const longest = this.flights.reduce((m, f) => Math.max(m, f.pts.length), 0)
    this.trails = new SegmentPool(ctx.root, glow(), Math.max(64, Math.min(4096, longest * 24)))
    this.heads = new InstancePool(ctx.root, new THREE.SphereGeometry(1, 8, 6), glow(), 256)
    this.plasmaCore = new InstancePool(ctx.root, new THREE.SphereGeometry(1, 12, 8), additive(), 256)
    this.plasmaHalo = new InstancePool(ctx.root, new THREE.SphereGeometry(1, 16, 10), additive(), 256)
    this.blasts = new InstancePool(ctx.root, new THREE.SphereGeometry(1, 16, 12), veil(), 128)
    this.nappes = new InstancePool(ctx.root, new THREE.CylinderGeometry(1, 1, 0.04, 24), veil(), 64)
    // Front faces only: drawn DoubleSide, the sphere's near and far faces stack additively into an
    // opaque fill (the flat red disc a clean export showed). Nothing else about the look changes.
    const shell = drawOnce(new THREE.MeshBasicMaterial({
      toneMapped: false, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.FrontSide,
    }))
    this.radii = new InstancePool(ctx.root, new THREE.SphereGeometry(1, 24, 16), shell, 64)
    this.explosions = new Explosions3d(ctx.root)
    this.pools = [this.trails, this.heads, this.plasmaCore, this.plasmaHalo, this.blasts, this.nappes, this.radii, this.explosions]
    this.models = new WeaponModelPool(ctx.root)
  }

  update(frame: number): void {
    for (const pool of this.pools) pool.begin()
    this.models.begin()
    this.game.begin()
    const inputs = this.ctx.inputs()
    const fps = Math.max(1, inputs.framesPerSecond)
    const ink = (tint: FxTint) => this.ctx.ink.of(inputs.inks.fx.tint[tint] || inputs.inks.fx.core)
    const grenadeInk = this.ctx.ink.of(inputs.inks.grenade)
    const warmUntil = performance.now() + WARM_MS
    this.ctx.root.updateWorldMatrix(true, false)
    const first = firstFrom(this.flights, (f) => f.t0, frame - this.maxSpan)
    // A grenade about to detonate: its sparks' surfaces, around where the film says it ends up, from
    // WARM_LEAD_S before the blast, the not yet thrown ones included (a fuse shorter than the lead).
    if (this.ctx.warmCast) {
      const lead = WARM_LEAD_S * fps
      for (let i = first; i < this.flights.length; i++) {
        const f = this.flights[i]
        if (f.t0 > frame + lead) break
        if (f.grenade === null || frame >= f.detoT || frame < f.detoT - lead || f.pts.length === 0) continue
        this.ctx.warmCast(this.ctx.root.localToWorld(this.warmAt.copy(f.pts[f.pts.length - 1])), WARM_RADIUS, warmUntil)
      }
    }
    // Flights: those that started within the longest possible flight duration, sorted by start.
    for (let i = first; i < this.flights.length; i++) {
      const f = this.flights[i]
      if (f.t0 > frame) break
      if (frame > lastFrame(f)) continue
      const before = drawRecorder.adds
      this.drawFlight(f, frame, f.grenade !== null ? grenadeInk : ink(f.tint), { fps, paths: inputs.aids.projectilePaths })
      if (drawRecorder.on && drawRecorder.adds > before) {
        const what = frame > f.end ? 'flights3d/at_rest' : 'flights3d/flight'
        drawRecorder.mark(ledgerId.projectile(f.index), what)
        if (f.grenadeIndex !== null) drawRecorder.mark(ledgerId.grenade(f.grenadeIndex), what)
      }
    }
    // Sticks: only those that started within the longest stick, sorted by start (a binary search: seek-safe).
    for (let i = firstFrom(this.sticks, (s) => s.from, frame - this.maxStick); i < this.sticks.length; i++) {
      const s = this.sticks[i]
      if (s.from > frame) break
      if (frame >= s.detoT) continue
      const before = drawRecorder.adds
      this.drawStuck(s, frame, fps)
      if (drawRecorder.on && drawRecorder.adds > before) drawRecorder.mark(ledgerId.grenade(s.grenade), 'flights3d/stuck')
    }
    // The grenades lying on full dispensers play their equipment's effects (`drawGrenadeIdle`).
    const resting = this.ctx.restingGrenades?.()
    if (resting?.length) {
      this.ctx.root.updateWorldMatrix(true, false)
      for (const g of resting) {
        this.restAt.setFromMatrixPosition(g.node.matrixWorld)
        this.ctx.root.worldToLocal(this.restAt)
        this.game.drawGrenadeIdle(g.rank, this.restAt, frame / fps, g.seed)
      }
    }
    const core = this.ctx.ink.of(inputs.inks.fx.core)
    // A grenade's detonation drawn with the game's own effect may outlive the staging's hold.
    const hold = Math.max(this.maxHold, this.game.detonationSeconds() * fps)
    for (let i = firstFrom(this.blastList, (b) => b.rest.frame, frame - hold); i < this.blastList.length; i++) {
      const b = this.blastList[i]
      if (b.rest.frame > frame) break
      const age = (frame - b.rest.frame) / fps
      const before = drawRecorder.adds
      // A shot projectile whose weapon's library entry names its detonation (schema 78: the SPNKr's
      // surface blast 61b3e97b, the Fuel Rod's ff3a099f, the Cindershot's 06a69000, the Hydra's
      // 796fa99c): the game's effects at the film's detonation point, in place of this layer's
      // staging. No stand-in light: a blast whose effects carry none lights nothing.
      const shotKey = b.rest.tint && b.rest.weapon ? weaponModelKey(b.rest.weapon) : null
      if (shotKey && this.game.drawWeaponDetonation(shotKey, b.at, b.lift === 0, age, b.rest.seed, b.into, !!b.rest.charged)) {
        if (drawRecorder.on && b.rest.id && drawRecorder.adds > before) drawRecorder.mark(b.rest.id, 'flights3d/game-detonation')
        continue
      }
      // A thrown grenade whose projectile names a detonation effect: the game's effect, in place of
      // this layer's staging (its fallback light stays when the effect has no game light).
      // Ground or airborne by the game's downward ray (`detonatesAirborne`); a library without the
      // projectile's radius keeps the lift's rule (in the air once 0.35 u over the floor).
      const airborne = b.rest.rank >= 0 ? (this.game.grenadeAirborne(b.rest.rank, b.floorGap) ?? b.lift === 0) : b.lift === 0
      if (!b.rest.tint && b.rest.rank >= 0 && this.game.drawGrenadeDetonation(b.rest.rank, b.at, airborne, age, b.rest.seed, b.into)) {
        if (b.kind === 'explosion' && !this.game.hasGrenadeDetonationLight(b.rest.rank, airborne)) {
          const light = blastLight(blastStyleOf(b.tint), age)
          if (light > 0) this.ctx.flashes.add(b.at, this.flashInk.copy(ink(b.tint)).lerp(core, DETONATION_CORE_MIX), light, DETONATION_LIGHT_RANGE)
        }
        if (drawRecorder.on && b.rest.id && drawRecorder.adds > before) drawRecorder.mark(b.rest.id, 'flights3d/game-detonation')
        continue
      }
      if (b.kind === 'explosion') {
        this.drawDetonation(b, age, ink(b.tint), core)
        if (drawRecorder.on && b.rest.id && drawRecorder.adds > before) drawRecorder.mark(b.rest.id, 'flights3d/explosion')
        if (inputs.aids.blastRadius && age < BLAST_RADIUS_SECONDS) {
          this.radii.add(b.at, null, BLAST_RADIUS, this.flashInk.copy(ink(b.tint)).multiplyScalar(0.2 * (1 - age / BLAST_RADIUS_SECONDS)))
        }
        continue
      }
      const u = (frame - b.rest.frame) / b.hold
      if (u <= 1) this.drawBlast(b, u, ink(b.tint))
      if (drawRecorder.on && b.rest.id && drawRecorder.adds > before) drawRecorder.mark(b.rest.id, `flights3d/${b.kind}`)
    }
    for (const pool of this.pools) pool.end()
    this.game.end()
  }

  /**
   * prepareEffects makes, at load, the pools of the effects this match's thrown grenades play
   * (their flight and detonation effects) and the grenades lying on dispensers play (their idle
   * effects, from the first frame: the plasma's generator was made at the countdown on Vacancy,
   * a87aa1a4), so the warm-up compiles and draws them. A detonation's pool made at its first play
   * froze the view 6.4 s at +20 s on Vacancy (fe172d46, 2026-11-30). The resting set is empty
   * before the props pose their grenades (it still was at the warm-up on d018223a), so every
   * rank's idle effects are made (the plasma's is the only one; a map without dispensers pays its
   * few programs at load).
   */
  prepareEffects(): Promise<void> {
    // A dispenser's grenade that gunfire blows up plays its rank's detonation too (`grenadeItems[].deto`).
    const shot = dispenserGrenadesOf(this.ctx.doc).filter((g) => g.deto && g.r >= 0).map((g) => g.r)
    // The shot projectiles' detonations too (`drawWeaponDetonation`), for every weapon whose blast the film places.
    const weapons = new Set(this.blastList.map((b) => (b.rest.tint && b.rest.weapon ? weaponModelKey(b.rest.weapon) : null)).filter((k): k is string => !!k))
    const flown = new Set(this.flights.flatMap((f) => (f.weapon ? [f.weapon] : [])))
    return Promise.all([
      this.game.prepareGrenades(new Set([...this.ctx.doc.grenades.map((g) => g.rank), ...shot]), 'all'),
      this.game.prepareWeaponDetonations(weapons),
      // The shot projectiles' flight effects (`drawShotFlight`).
      this.game.prepareShotFlights(flown),
      // Their render models, loaded before the warm-up so it compiles them (schema 79).
      this.game.shotModelKeys(flown)
        .then((keys) => Promise.all(keys.map((k) => this.ctx.projectileModelLoaded?.(k) ?? null))),
    ]).then(() => undefined)
  }

  /** movers: the projectile models placed this frame (the TAA's object velocity, `taaMovers3d`). */
  movers(out: THREE.Object3D[]): void {
    for (const copy of this.models.placed()) out.push(copy)
  }

  /** indexFlights: the flights, stuck grenades and blasts of `ctx.doc`, each by start, and their spans. */
  private indexFlights(): void {
    const ctx = this.ctx
    this.flights = buildFlights(ctx).sort((a, b) => a.t0 - b.t0)
    this.maxSpan = this.flights.reduce((m, f) => Math.max(m, lastFrame(f) - f.t0), 0)
    this.indexRests()
  }

  /** indexRests: the stuck grenades and blasts of `ctx.doc` (whole passes), each by start, and their spans. */
  private indexRests(): void {
    const ctx = this.ctx
    this.sticks = ctx.doc.grenades.some((g) => g.deto && g.proj === undefined)
      ? stuckGrenadesOf(ctx.doc.grenades, [...new Set(ctx.doc.tracks.map((t) => t.slot))], (slot, f) => ctx.slotState(slot, f))
      : []
    // By start (a stable sort: film order kept among equal starts), for `update`'s window.
    this.sticks.sort((a, b) => a.from - b.from)
    this.maxStick = this.sticks.reduce((m, s) => Math.max(m, s.detoT - s.from), 0)
    this.blastList = buildBlasts(ctx, this.flights).sort((a, b) => a.rest.frame - b.rest.frame)
    this.maxHold = this.blastList.reduce((m, b) => Math.max(m, b.hold), 0)
  }

  dispose(): void {
    for (const pool of this.pools) pool.dispose()
    this.models.dispose()
    this.game.dispose()
  }

  /** drawDetonation: the explosion (`explosions3d`) and its light, `age` seconds after it. */
  private drawDetonation(b: Blast, age: number, tint: THREE.Color, core: THREE.Color): void {
    const style = blastStyleOf(b.tint)
    this.explosions.add(b.at, style, age, b.rest.seed, { core, tint }, b.lift)
    const light = blastLight(style, age)
    if (light > 0) this.ctx.flashes.add(b.at, this.flashInk.copy(tint).lerp(core, DETONATION_CORE_MIX), light, DETONATION_LIGHT_RANGE)
  }

  /**
   * objectAt: where projectile `object.index` is drawn at the frame (three axes, a new vector): along
   * its flight, on the bone it stuck to, then where its flight ended (held after the explosion: the
   * place it blew up). Null before it is launched (the caller rides the thrower) and for other objects.
   */
  /**
   * nearFadeReach: for a thrown grenade, how far a camera keeps from it to see its flight and
   * detonation effects clear of their near fades (`GameShotEffects.grenadeNearFadeEnd`); 0 for
   * anything else.
   */
  nearFadeReach(object: SceneObject): number {
    if (object.kind !== 'projectile') return 0
    if (!this.flightByIndex) this.flightByIndex = new Map(this.flights.map((f) => [f.index, f]))
    const f = this.flightByIndex.get(object.index)
    return f && f.grenade !== null ? this.game.grenadeNearFadeEnd(f.grenade) : 0
  }

  objectAt(object: SceneObject, frame: number): THREE.Vector3 | null {
    if (object.kind !== 'projectile') return null
    if (!this.flightByIndex) this.flightByIndex = new Map(this.flights.map((f) => [f.index, f]))
    const f = this.flightByIndex.get(object.index)
    if (!f || f.pts.length === 0 || frame < f.t0) return null
    if (f.attach && frame >= f.attach.from) {
      const where = this.ctx.attachBone?.(f.attach.slot, f.attach.node, this.bone) ?? 'none'
      if (where !== 'none' && where !== 'hidden') return f.attach.pose.clone().applyMatrix4(this.bone)
    }
    return frame >= f.end ? f.pts[f.pts.length - 1].clone() : flightPointAt(f.at, f.pts, frame, new THREE.Vector3())
  }

  /** drawFlight: the projectile in flight; its traveled path only if the drawer asks for it (`paths`). */
  private drawFlight(f: Flight, frame: number, color: THREE.Color, { fps, paths }: { fps: number; paths: boolean }): void {
    const model = f.look === 'model' && f.grenade !== null ? this.ctx.grenadeModel(f.grenade) : null
    let i = 1
    for (; i < f.pts.length && f.at[i] <= frame; i++) {
      if (paths && frame <= f.end + TAIL_FRAMES) this.trails.add(f.pts[i - 1], f.pts[i], TRAIL_RADIUS, color)
    }
    if (f.attach && frame >= f.attach.from && frame <= f.detoT && this.drawAttached(f, frame, model, color, fps)) return
    if (frame > f.end) {
      // Placed before it detonates: the grenade waits for the explosion at the end of its flight.
      if (f.look === 'orb' && f.grenade !== null) this.drawPlasmaOrb(f, f.pts[f.pts.length - 1], frame, fps, this.carried(f, frame, fps))
      else if (model && frame <= f.detoT) {
        this.models.add(model, f.pts[f.pts.length - 1], this.spin(f.dist[f.dist.length - 1]), 1, f)
        this.carryGameEffects(this.carried(f, frame, fps), f.pts[f.pts.length - 1])
      }
      return
    }
    // The head: interpolated between the last point passed and the next.
    const head = flightPointAt(f.at, f.pts, frame, this.p)
    if (paths) this.trails.add(f.pts[i - 1], head, TRAIL_RADIUS, color)
    // A shot projectile whose weapon's library entry carries flight effects (its `proj` attachments:
    // the Cindershot's 59b431bd, the Hydra's 138e7592, the Fuel Rod's cba1cbc5): those, on the film's
    // flight, in place of this layer's orb or head.
    // Its render model (schema 79, `WeaponShot.model`: the proj's own mesh, the Cindershot round, the
    // rockets), its +X along the heading (the game's object forward, kept by the GLB's axes).
    if (f.grenade === null && f.weapon) {
      const heading = headingAt(f.at, f.pts, frame, this.dir)
      const drew = this.game.drawShotFlight(f.weapon, head, heading, (frame - f.t0) / fps, f.index, f.charged, frame, this.flightTrack(f, fps))
      const mk = this.game.shotModelKey(f.weapon)
      const shotModel = mk ? this.ctx.projectileModel?.(mk) ?? null : null
      if (shotModel) {
        const q = heading.lengthSq() > 1e-12 ? this.q.setFromUnitVectors(FORWARD, heading.normalize()) : this.q.identity()
        this.models.add(shotModel, head, q, 1, f)
      }
      if (drew || shotModel) return
    }
    if (f.look === 'orb') this.drawPlasmaOrb(f, head, frame, fps, this.carried(f, frame, fps))
    else if (model) this.models.add(model, head, this.spin(flightValueAt(f.at, f.dist, frame)), 1, f)
    else this.heads.add(head, null, HEAD_RADIUS, color)
    if (f.look !== 'orb') this.carryGameEffects(this.carried(f, frame, fps), head)
  }

  /** carried: `carriedOf` flight `f` at `frame`, with the flight's own track (`flightTrack`). */
  private carried(f: Flight, frame: number, fps: number): Carried | null {
    const c = carriedOf(f, frame, fps)
    if (c) c.track = this.flightTrack(f, fps)
    return c
  }

  private readonly carrierTracks = new WeakMap<object, CarrierTrack>()

  /**
   * flightTrack: flight `f`'s point at an effect age (its age is `(frame - t0) / fps`, as
   * `carriedOf` and `drawShotFlight` count it): along its points, then at its last one (INFERRED:
   * a stuck flight's bone at an earlier frame is not re-posed). Made once per flight.
   */
  private flightTrack(f: Flight, fps: number): CarrierTrack {
    let tr = this.carrierTracks.get(f)
    if (!tr) {
      tr = (age, out) => {
        const fr = f.t0 + age * fps
        if (!(fr >= f.t0) || f.pts.length === 0) return false
        if (fr >= f.end) out.copy(f.pts[f.pts.length - 1])
        else flightPointAt(f.at, f.pts, fr, out)
        return true
      }
      this.carrierTracks.set(f, tr)
    }
    return tr
  }

  /** stuckTrack: stuck grenade `s`'s point on its body at an effect age (counted from `s.from`), from the body's track. */
  private stuckTrack(s: StuckGrenade, fps: number): CarrierTrack {
    let tr = this.carrierTracks.get(s)
    if (!tr) {
      tr = (age, out) => {
        const body = this.ctx.slotState(s.slot, s.from + age * fps)
        if (!body) return false
        const w = stuckPointAt(s, body)
        out.set(...toThree(w.x, w.y, w.z))
        return true
      }
      this.carrierTracks.set(s, tr)
    }
    return tr
  }

  /**
   * carryGameEffects plays the effects a thrown grenade's projectile carries (`GameShotEffects.drawGrenade`,
   * read from its `proj` tag: the Frag's light 588c298c, the Dynamo's c2a02d49, the Spike's 20aff386)
   * on a grenade drawn as its model, in flight, stuck and at rest until it detonates, as the plasma
   * orb already does (`drawPlasmaOrb`). Nothing for a shot projectile.
   */
  private carryGameEffects(carried: Carried | null, at: THREE.Vector3): void {
    if (!carried) return
    this.game.drawGrenade(carried.rank, at, carried.since, carried.seed, carried.track ?? null)
    if (carried.started !== null) this.game.drawGrenadeStarted(carried.rank, at, carried.started, carried.seed)
  }

  /**
   * drawAttached : a projectile stuck to a player, drawn on the bone the film names (`Flight.attach`),
   * moving with it. True when the scene answered for that bone (drawn there, or hidden in first
   * person on a bone the arms rig does not carry); false when no body is drawn for the parent, and
   * the caller keeps the flight's own placement.
   */
  private drawAttached(f: Flight, frame: number, model: THREE.Object3D | null, color: THREE.Color, fps: number): boolean {
    const a = f.attach as NonNullable<Flight['attach']>
    const where = this.ctx.attachBone?.(a.slot, a.node, this.bone) ?? 'none'
    if (where === 'none') return false
    if (where === 'hidden') return true
    this.bone.decompose(this.boneAt, this.boneQ, this.boneScale)
    const at = this.p.copy(a.pose).applyMatrix4(this.bone)
    if (f.look === 'orb' && f.grenade !== null) this.drawPlasmaOrb(f, at, frame, fps, this.carried(f, frame, fps))
    else if (model) this.models.add(model, at, this.boneQ.multiply(this.spin(f.dist[f.dist.length - 1])), 1, f)
    else this.heads.add(at, null, HEAD_RADIUS, color)
    if (f.look !== 'orb') this.carryGameEffects(this.carried(f, frame, fps), at)
    return true
  }

  /**
   * drawPlasmaOrb: the plasma grenade, in flight or at rest — a blue-white core and a saturated
   * blue halo, additive, pulsed over time (`grenadeLook3d.plasmaPulse`). A shot projectile drawn
   * as an orb (`SHOT_ORB_RADIUS`, the fuel rod) takes its own tint and radius, in flight only.
   */
  private drawPlasmaOrb(f: Pick<Flight, 'tint' | 'orbRadius'>, at: THREE.Vector3, frame: number, fps: number, carried?: Carried | null): void {
    const fx = this.ctx.inputs().inks.fx
    const gain = 1 - PLASMA_PULSE_DEPTH / 2 + PLASMA_PULSE_DEPTH * plasmaPulse(frame / fps)
    this.orbTint.copy(this.ctx.ink.of(fx.tint[f.tint] || fx.tint.plasma_cool))
    this.orbCore.copy(this.orbTint).lerp(this.ctx.ink.of(fx.core), PLASMA_CORE_MIX)
    // A thrown grenade with the game's effects in the library: they play on it, the core glows past
    // the bloom threshold, and a light falls on what is around it (`PLASMA_GLOW_*`, header).
    if (carried && carried.started !== null) this.game.drawGrenadeStarted(carried.rank, at, carried.started, carried.seed)
    if (carried && this.game.drawGrenade(carried.rank, at, carried.since, carried.seed, carried.track ?? null)) {
      this.orbCore.multiplyScalar(PLASMA_CORE_HDR)
      if (!this.game.hasGrenadeFlightLight(carried.rank)) this.ctx.flashes.add(at, this.glowInk.copy(this.orbTint).lerp(this.ctx.ink.of(fx.core), PLASMA_CORE_MIX), PLASMA_GLOW_LIGHT * gain, PLASMA_GLOW_RANGE)
    }
    this.orbHalo.copy(this.orbTint).multiplyScalar(PLASMA_HALO_DIM * gain)
    this.plasmaCore.add(at, null, f.orbRadius * gain, this.orbCore)
    this.plasmaHalo.add(at, null, f.orbRadius * PLASMA_HALO_MULT, this.orbHalo)
  }

  /**
   * drawStuck: a grenade stuck point-blank (`stuckGrenades3d`), on the body it stuck to from the
   * stick until the explosion: the plasma orb, or the grenade's game model.
   */
  private drawStuck(s: StuckGrenade, frame: number, fps: number): void {
    const body = this.ctx.slotState(s.slot, frame)
    if (!body) return
    const w = stuckPointAt(s, body)
    const at = this.p.set(...toThree(w.x, w.y, w.z))
    const look = grenadeLookOf(s.rank)
    if (look.flight === 'orb') {
      this.drawPlasmaOrb({ tint: look.tint, orbRadius: PLASMA_CORE_RADIUS }, at, frame, fps, { rank: s.rank, since: (frame - s.from) / fps, seed: s.grenade, started: (frame - s.from) / fps, track: this.stuckTrack(s, fps) })
      return
    }
    const model = this.ctx.grenadeModel(s.rank)
    if (model) this.models.add(model, at, this.q.identity(), 1, s)
    this.carryGameEffects({ rank: s.rank, since: (frame - s.from) / fps, seed: s.grenade, started: (frame - s.from) / fps, track: this.stuckTrack(s, fps) }, at)
  }

  /** spin : the grenade's orientation once it has travelled `dist` units. */
  private spin(dist: number): THREE.Quaternion {
    return this.q.setFromAxisAngle(SPIN_AXIS, dist * GRENADE_SPIN_PER_UNIT)
  }

  /** drawBlast: the Dynamo nappe or the halo of a flight's end with no detonation, `u` in [0, 1] over its duration. */
  private drawBlast(b: Blast, u: number, color: THREE.Color): void {
    if (b.kind === 'nappe') {
      this.nappes.add(b.at, null, new THREE.Vector3(NAPPE_RADIUS, 1, NAPPE_RADIUS), color)
      return
    }
    // Swells fast, then falls back: the halo reads as a flash, not an object.
    const r = HALO_RADIUS * (u < 0.15 ? u / 0.15 : 1 - ((u - 0.15) / 0.85) * 0.8)
    this.blasts.add(b.at, null, r, color)
  }
}

/**
 * A thrown grenade the game's effects ride: its rank, seconds since the throw, its seed, and
 * seconds since its detonation timer started (null before: `GameShotEffects.drawGrenadeStarted`).
 */
interface Carried {
  rank: number
  since: number
  seed: number
  started: number | null
  /** Where the carrier was at an earlier effect age (`CarrierTrack`): its strips re-lay along it on a seek. */
  track?: CarrierTrack | null
}

/**
 * carriedOf: flight `f`'s grenade as its game effects see it at `frame`, null for a shot
 * projectile. INFERRED: its detonation timer starts when it sticks to a player (`attach.from`) or
 * comes to rest at its flight's end (`drawGrenadeStarted`).
 */
export function carriedOf(f: Pick<Flight, 'grenade' | 't0' | 'end' | 'attach' | 'index'>, frame: number, fps: number): Carried | null {
  if (f.grenade === null) return null
  const from = f.attach ? Math.min(f.attach.from, f.end) : f.end
  return { rank: f.grenade, since: (frame - f.t0) / fps, seed: f.index, started: frame >= from ? (frame - from) / fps : null }
}

/**
 * The plasma grenade's glow where the library reads its game effect (STAND-INS, not read from the
 * tags: the grenade model's self-illumination and any light it casts are not decoded): the orb's core
 * drawn this many times brighter, so it passes the bloom threshold as the game's glowing core does,
 * and a light of this strength and reach (u) on the bodies and walls around it, pulsed with the orb.
 */
const PLASMA_CORE_HDR = 4

/**
 * The surfaces a grenade's colliding sparks will need are prepared in the last WARM_LEAD_S seconds
 * of match before it detonates, from before its throw when the fuse is shorter (SurfaceCaster.warm):
 * up to WARM_MS a frame, and never past the
 * caster's own per-frame budget (shared with the casts), within this radius (world units) of its
 * landing spot. The radius covers the Frag sparks' measured spread on Recharge (bd9df979 0:28: 3.6
 * below to 7.5 above the floor, about 5 across); a view budget, not game data. Warming changes only
 * what is ready, never a cast's hit.
 */
const WARM_MS = 4
/**
 * 3 s (0.5 s before 2026-12-04): within the caster's 1.5 ms a frame, half a second of frames did not
 * list a radius-6 range (up to 343 top cubes and their halves) before the blast, so the sparks listed
 * and gathered the rest inside their frames (the profiled `shapecast` under `cube()`/`build()`).
 */
const WARM_LEAD_S = 3
const WARM_RADIUS = 6
const PLASMA_GLOW_LIGHT = 1.2
const PLASMA_GLOW_RANGE = 2.5

/** A flight's shooter or thrower, and the nature of what they fired. */
interface FlightOwner {
  slot: number
  /** The thrown grenade's rank, null for a shot. */
  grenade: number | null
  tint: FxTint
  /** The weapon key of the shot (`WeaponLabel.key`), undefined for a grenade. */
  key?: string
  /** The shot's weapon library key (`weaponModelKey` of `Shot.w`), undefined for a grenade. */
  weapon?: string
  /** The throw's index in `doc.grenades`, for a grenade. */
  grenadeIndex?: number
  /** The film marks this shot a held charge's release (`Shot.charged`); false/undefined for a grenade or a normal shot. */
  charged?: boolean
}

/** lastFrame: the last frame where a flight is drawn (its trail, or its grenade at rest). */
function lastFrame(f: Flight): number {
  return Math.max(f.end + TAIL_FRAMES, f.grenade !== null || f.attach ? f.detoT : 0)
}

/** ownersOf: each projectile's owner (its shot's shooter, or the grenade that names it, the last one winning). */
function ownersOf(ctx: ActionContext): Map<number, FlightOwner> {
  const doc = ctx.doc
  const owners = new Map<number, FlightOwner>()
  const shotOwner = (pr: ReplayProjectileReady, i: number) => {
    const shot = pr.shot !== undefined ? doc.shots[pr.shot] : undefined
    if (!shot) return
    const label = shot.w ? doc.weaponLabels?.[shot.w] : undefined
    const tint = fxTintOf(label?.tint ?? vehicleShotStyleOf(doc, shot.w)?.tint)
    owners.set(i, { slot: shot.slot, grenade: null, tint, key: label?.key, weapon: (shot.w ? weaponModelKey(shot.w) : null) ?? undefined, charged: releasesCharge(doc, shot) })
  }
  const grenadeOwner = (gi: number) => {
    const g = doc.grenades[gi]
    if (g.proj !== undefined) owners.set(g.proj, { slot: g.slot, grenade: g.rank, tint: grenadeLookOf(g.rank).tint, grenadeIndex: gi })
  }
  doc.projectiles.forEach(shotOwner)
  doc.grenades.forEach((_, gi) => grenadeOwner(gi))
  return owners
}

/** buildFlights: the flights of `ctx.doc`'s projectiles, in projectile order. */
function buildFlights(ctx: ActionContext): Flight[] {
  const owners = ownersOf(ctx)
  const out: Flight[] = []
  const projectiles = ctx.doc.projectiles
  const indexes = projectiles.map((_, i) => i)
  for (const i of indexes) {
    const pr = projectiles[i]
    if (pr.p.length < 2) continue
    const owner = owners.get(i)
    const last = pr.p[pr.p.length - 1]
    const orbRadius = owner?.key !== undefined ? SHOT_ORB_RADIUS[owner.key] : undefined
    // THE FLIGHT AT THE FILM'S RATE (schema 127): when `fullRate` is present, sample the native
    // series (one point per film record, ~16.7 ms) for the head's position and trail; the grid
    // points (`p`/`z`) stay the fallback for artifacts before 127. The native series carries the
    // same arc and bounces, at the film's own rate, so the head moves smoothly between grid frames.
    // The document is normalized: `pr.fullRate` is already the decoded flight
    // (`ReplayFullRateFlightReady`, one decode at the boundary, `replayNormalize.ts`), so read it
    // as is. Its `t` is ABSOLUTE fractional frames (ms since the GRID ORIGIN / frameIntervalMs,
    // the same axis as the grid path's `pr.t0 + st[0]` — `ajouter` in `projectiles.go` divides
    // each sample's film timestamp by the grid origin, not the flight's), so no `t0` is added.
    const fr = pr.fullRate
    const at = fr ? fr.t : pr.p.map((st) => pr.t0 + st[0])
    const pts = fr
      ? fr.t.map((_, k) => new THREE.Vector3(...toThree(fr.x[k], fr.y[k], fr.z[k])))
      : pr.z ? publishedPoints(pr.p, pr.z) : guessedPoints(ctx, pr, owner)
    out.push({
      index: i,
      grenadeIndex: owner?.grenadeIndex ?? null,
      t0: pr.t0,
      at,
      pts,
      dist: distancesAlong(pts),
      end: pr.t0 + last[0],
      detoT: pr.detoT,
      grenade: owner?.grenade ?? null,
      weapon: owner?.grenade === null ? owner.weapon ?? null : null,
      charged: owner?.grenade === null && !!owner.charged,
      look: owner && owner.grenade !== null ? grenadeLookOf(owner.grenade).flight : orbRadius !== undefined ? 'orb' : 'model',
      orbRadius: orbRadius ?? PLASMA_CORE_RADIUS,
      tint: owner?.tint ?? 'neutral',
      attach: attachOf(pr),
    })
  }
  return out
}

/**
 * attachOf : a flight's attach in three axes. The pose is published in the Halo axes of the bone,
 * and the GLB's bones carry the same frame converted as the scene is (`halo(x, z, -y)`).
 */
function attachOf(pr: ReplayProjectileReady): Flight['attach'] {
  const a = pr.attach
  if (!a || a.fromFrame > pr.detoT) return null
  const [x, y, z] = a.pose
  return { from: a.fromFrame, slot: a.parentSlot, node: a.node, pose: new THREE.Vector3(x, z, -y) }
}

/** publishedPoints : the points of a flight in three axes, at their published heights (schema 126). */
export function publishedPoints(steps: readonly (readonly number[])[], z: readonly number[]): THREE.Vector3[] {
  return steps.map((st, i) => new THREE.Vector3(...toThree(st[1], st[2], z[i])))
}

/**
 * guessedPoints : the points of a flight from an artifact without heights (before schema 126), the
 * height spread along the distance travelled from the thrower's hand to the floor under the
 * detonation point, searched below the start height.
 */
function guessedPoints(ctx: ActionContext, pr: ReplayProjectileReady, owner: FlightOwner | undefined): THREE.Vector3[] {
  const [x0, y0] = [pr.p[0][1], pr.p[0][2]]
  const s = owner ? ctx.slotState(owner.slot, pr.t0) : null
  const start = s ? s.z - ctx.originAboveFloor + MUZZLE_HEIGHT : (ctx.ground.floorY(x0, y0, null) ?? 0) + MUZZLE_HEIGHT
  const end = (ctx.ground.floorY(pr.detoX, pr.detoY, start) ?? start - MUZZLE_HEIGHT) + REST_LIFT
  return heightsAlong(pr.p, start, end)
}

/** distancesAlong : the distance travelled up to each point (u). */
function distancesAlong(pts: readonly THREE.Vector3[]): number[] {
  const out = [0]
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + pts[i].distanceTo(pts[i - 1]))
  return out
}

/** segmentAt : the shared search (`model/flightSegment.ts`), also used by a moving ground weapon. */
const segmentAt = flightSegmentAt

/**
 * flightPointAt : where the flight is at `frame` (fractional frames allowed), written to `out`. A
 * PURE function of the points and the frame, so a seek lands exactly where playing forward does.
 * Straight between two points: a bounce falls between two published points, and only a linear
 * step keeps both sides of it where the game put them (a spline overshoots into the floor).
 */
export function flightPointAt(at: readonly number[], pts: readonly THREE.Vector3[], frame: number, out: THREE.Vector3): THREE.Vector3 {
  const { i, u } = segmentAt(at, frame)
  if (u === 0 || i + 1 >= pts.length) return out.copy(pts[i])
  return out.lerpVectors(pts[i], pts[i + 1], u)
}

/** headingAt : the flight's heading at `frame` (the segment it is on, the last one at its end), written to `out`; zero without one. */
export function headingAt(at: readonly number[], pts: readonly THREE.Vector3[], frame: number, out: THREE.Vector3): THREE.Vector3 {
  if (pts.length < 2) return out.set(0, 0, 0)
  const { i } = segmentAt(at, frame)
  const a = Math.min(i, pts.length - 2)
  return out.subVectors(pts[a + 1], pts[a])
}

/** flightValueAt : a per-point value (the distance travelled) at `frame`, on the same segments as `flightPointAt`. */
function flightValueAt(at: readonly number[], values: readonly number[], frame: number): number {
  const { i, u } = segmentAt(at, frame)
  if (u === 0 || i + 1 >= values.length) return values[i]
  return values[i] + (values[i + 1] - values[i]) * u
}

/** heightsAlong: the flight's points in three axes, the height spread over the distance travelled. */
export function heightsAlong(steps: readonly (readonly number[])[], start: number, end: number): THREE.Vector3[] {
  const cum = [0]
  for (let i = 1; i < steps.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(steps[i][1] - steps[i - 1][1], steps[i][2] - steps[i - 1][2]))
  }
  const total = cum[cum.length - 1] || 1
  return steps.map((st, i) => {
    const [x, , z] = toThree(st[1], st[2], 0)
    return new THREE.Vector3(x, start + (end - start) * (cum[i] / total), z)
  })
}

/**
 * lastHeading: the unit direction of a flight's last move (its end point from the last point that
 * differs from it by more than LAST_MOVE_MIN), null when it never moves: the way a grenade was going
 * when it stuck or came to rest.
 */
export function lastHeading(pts: readonly THREE.Vector3[]): THREE.Vector3 | null {
  const end = pts[pts.length - 1]
  if (!end) return null
  for (let i = pts.length - 2; i >= 0; i--) {
    const d = end.clone().sub(pts[i])
    const l = d.length()
    if (l > LAST_MOVE_MIN) return d.divideScalar(l)
  }
  return null
}
/** The smallest move (u) `lastHeading` takes as a heading. */
const LAST_MOVE_MIN = 1e-3

/**
 * carriedBlastY: the height (three y) of the detonation of a grenade stuck to a player, which the
 * film publishes without a height: the point it stuck at (`stuckY`, three y), carried by its host's
 * track from the stick (`hostZAtStick`, Halo z) to the blast (`hostZAtBlast`). Null without the
 * host's track at both frames. A stuck host keeps moving (e5228a42 on Interference, projectile 9:
 * the victim ran 2.3 u and jumped before the blast), so the flight's end is not where it blows up.
 */
export function carriedBlastY(stuckY: number, hostZAtStick: number | null | undefined, hostZAtBlast: number | null | undefined): number | null {
  if (hostZAtStick == null || hostZAtBlast == null) return null
  return stuckY + (hostZAtBlast - hostZAtStick)
}

/**
 * stuckBlastY: the height (three y) of a sticky grenade's blast (Plasma, Spike: `sticksOnImpact`)
 * from its own flight when its host does not carry it (`carriedBlastY` null): the point it stuck at
 * when the film says it stuck to a body (`attach`), else its flight's last point (stuck to a surface
 * or an object, where it stops replicating). Whatever the distance or the frame of the flight's end:
 * the grenade cannot be anywhere else.
 */
export function stuckBlastY(f: Pick<Flight, 'at' | 'pts' | 'attach'>): number {
  if (f.attach) return flightPointAt(f.at, f.pts, f.attach.from, new THREE.Vector3()).y
  return f.pts[f.pts.length - 1].y
}

/**
 * unflownBlastY: the height (three y) of a sticky grenade's blast whose projectile has no drawn
 * flight (fewer than two grid points, so `buildFlights` skips it): the projectile's last published
 * height, from its film-rate flight (`fullRate.z`, schema 127) else its grid heights (`z`, schema
 * 126). Null when the document publishes no height for it.
 */
export function unflownBlastY(pr: { fullRate?: { z: readonly number[] }; z?: readonly number[] | null } | undefined): number | null {
  const fz = pr?.fullRate?.z
  const z = fz && fz.length > 0 ? fz[fz.length - 1] : pr?.z && pr.z.length > 0 ? pr.z[pr.z.length - 1] : undefined
  return z === undefined ? null : toThree(0, 0, z)[1]
}

/** projectileIndexOf: the projectile a rest's ledger id names (`detonation/projectile/<i>`), null otherwise. */
function projectileIndexOf(id: string | undefined): number | null {
  const m = id ? /^detonation\/projectile\/(\d+)$/.exec(id) : null
  return m ? Number(m[1]) : null
}

function buildBlasts(ctx: ActionContext, flights: readonly Flight[]): Blast[] {
  const doc = ctx.doc
  const holdBlast = Math.max(1, msToFrames(GRENADE_REST_HOLD_MS, doc))
  const holdNappe = Math.max(1, msToFrames(DYNAMO_REST_HOLD_MS, doc))
  // The end of each flight, by explosion frame: the explosion is placed at the height the flight
  // ends, and its scorch looks along the flight's last heading.
  const endsByFrame = new Map<number, { end: THREE.Vector3; into: THREE.Vector3 | null }[]>()
  for (const f of flights) endsByFrame.set(f.detoT, [...(endsByFrame.get(f.detoT) ?? []), { end: f.pts[f.pts.length - 1], into: lastHeading(f.pts) }])
  const byIndex = new Map(flights.map((f) => [f.index, f]))
  const stuckPoint = new THREE.Vector3()
  return buildRestFx(doc).map((rest) => {
    const kind = rest.tint ? 'explosion' : restKindOf(rest.rank)
    const [x, publishedY, z] = toThree(rest.x, rest.y, rest.z ?? 0)
    const ended = (endsByFrame.get(rest.frame) ?? []).find((e) => Math.hypot(e.end.x - x, e.end.z - z) < 1.5)
    const near = ended?.end
    // A grenade stuck to a player blows up where its host carried it: the stuck point, moved by the
    // host's track since the stick. Its flight ends at the stick, so once the host has moved more
    // than the match radius the flight's end no longer finds it, and the floor cast from the map's
    // ceiling put the blast on a roof or at height 0 (Interference sits near z 138: nothing drawn).
    const ownIndex = projectileIndexOf(rest.id)
    const own = byIndex.get(ownIndex ?? -1)
    const carried =
      rest.z === undefined && own?.attach && own.pts.length > 0
        ? carriedBlastY(
            flightPointAt(own.at, own.pts, own.attach.from, stuckPoint).y,
            ctx.slotState(own.attach.slot, own.attach.from)?.z,
            ctx.slotState(own.attach.slot, rest.frame)?.z,
          )
        : null
    // A Plasma or a Spike blows up where it is stuck, so its height is its own flight's (Jordan,
    // 2026-12-10: the cast from the map's ceiling must never place one): the stuck point when the
    // host's track does not carry it, else the flight's last point, whatever the 1.5 u match radius
    // says; without a drawn flight, the projectile's last published height.
    const sticky = rest.z === undefined && carried === null && rest.tint === undefined && sticksOnImpact(rest.rank)
    const stuck = sticky ? (own && own.pts.length > 0 ? stuckBlastY(own) : unflownBlastY(ownIndex !== null ? doc.projectiles[ownIndex] : undefined)) : null
    // The published height first (a throw's own detonation, schema 129: on the body it stuck to).
    const y = rest.z !== undefined ? publishedY : carried ?? stuck ?? near?.y ?? (ctx.ground.floorY(rest.x, rest.y, null) ?? 0) + REST_LIFT
    // A detonation published with its height (on the body it stuck to) is in the air: it keeps its
    // point; so does one carried by its host, or stuck to a body its host's track does not carry.
    const onBody = rest.z !== undefined || carried !== null || (stuck !== null && !!own?.attach)
    const floor = ctx.ground.floorY(rest.x, rest.y, y)
    const lift = onBody ? blastLiftOver(y, floor) : BLAST_LIFT
    return {
      rest,
      lift,
      floorGap: floor === null ? Infinity : y - floor,
      into: (stuck !== null && own ? lastHeading(own.pts) : null) ?? ended?.into ?? null,
      at: new THREE.Vector3(x, y, z),
      hold: kind === 'nappe' ? holdNappe : holdBlast,
      kind,
      tint: rest.tint ?? grenadeLookOf(rest.rank).tint,
    }
  })
}
