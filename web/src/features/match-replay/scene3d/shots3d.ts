// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shots3d.ts — SHOTS IN THE 3D SCENE: muzzle flash (a spray of petals at the end of the drawn
 * barrel, `muzzleFlash3d`; a brief light, `flash3d`), a bullet in flight, an impact spark.
 *
 * Shots are the 2D's own (`buildShotFx`, continuous fire included), in the same discharge
 * tint. The 3D gives them a flight: the bullet leaves from the barrel of the weapon model the
 * shooter holds at the shot's frame (`muzzle3d`: the Spartan's hand, or a 1st-person hold when
 * the camera is the shooter), or, with no such models and for a vehicle shot, from
 * `MUZZLE_HEIGHT` above its feet; it follows its aim's direction (the shot's heading, its
 * aim's pitch), and flies toward the first wall it hits as a short streak at a bullet's speed
 * (`tracerSpan`); it goes out at impact, which throws a brief spark. Durations are in real
 * time, converted by the document's frame rate: the 2D's 0.6 s persistence, applied to a
 * streak stretched from muzzle to wall, would have made it a laser.
 *
 * An energy projectile shot (the `BOLT_SPEED` families: plasma, needles) has no streak: a fire
 * point flies at its own, slower speed, to the wall.
 *
 * The spread shot (family `spread`, the Heatwave) is a fan of energy bolts, each a short glowing
 * streak that flies at its projectile speed, ricochets once off the scenery and sparks where it ends
 * (`spreadShots3d`). As a `light` tracer (the 0.4 mm wire of a bullet, at a bullet's speed) it was
 * not seen at all.
 *
 * The shock shot (family `shock`) has neither bullet nor streak: THREE sound electric beams,
 * from muzzle to wall (`shockShots3d`), full at the instant of the shot, jittered per bucket
 * and faded linearly over `SHOCK_BEAM_SECONDS`. A camera script's `shockLook: 'arc'` draws it
 * instead as a thin forking electric bolt with an arc burst at the impact (`shockArcShot3d`), and
 * `shockLook: 'game'` with the game's own firing, flight and impact effects read from the weapon
 * library (`gameShotEffects3d`), in place of the spray, beams and spark (the flash light stays: the
 * firing effect's own light is not read); while the library has no shot for the weapon, the beams.
 * The game look is also the default when the library draws the weapon's firing beam (the Shock
 * Rifle's beam generator, db4e7b09: `GameShotEffects.drawsBeam`); without it, each round draws the
 * arc look's bolt as a stand-in (`standInBeam`).
 * The game look draws a burst weapon's trigger pull as its tag's rounds (the Shock Rifle: three, 1/60 s
 * apart), each from its own fire instant, landing on the player its damage names (`shockBurst3d`,
 * `shockBurstTargets3d`), the film's records of the pull's later rounds giving their aim.
 *
 * The muzzle flash is placed at the end of the weapon the scene DRAWS at the displayed frame
 * (`drawnWeapon`): in 1st person, the drawn weapon is the arms + weapon rig, which has no
 * weapon in the Spartan's hand — the spray is then at the muzzle of the rig the flight left
 * from (`viewPath`), along the shot's direction. With no drawn weapon, no spray, only the
 * light, at the flight's origin.
 *
 * A shot with no readable heading has no bullet, only the flash: the 2D makes it a round
 * puff, for the same reason (no invented direction). The film does not say what a bullet hit:
 * the impact point is the scenery's own, never a player.
 *
 * The entire shot line (from muzzle to wall, held for the 2D's persistence) is an analysis aid
 * (`aids3d.shotLines`), off by default: the game does not show it.
 */
import { drawOnce } from './singlePass3d'
import * as THREE from 'three'


import type { ShotFamily } from '../layers/shotEffects'
import type { ShotFxEntry } from '../model/shotFx'
import { chargedBlastShots } from '../model/shotImpactFx'
import { zoomAt } from '../model/scopeLogic'
import { InstancePool, SegmentPool, firstFrom } from './actionKit'
import { drawRecorder, ledgerId } from './drawRecorder3d'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { EYE_HEIGHT, MUZZLE_HEIGHT } from './body3d'
import { newClipMix, type ClipMix } from './clipSample3d'
import { petalGeometry } from './flash3d'
import { heldWeaponAt } from './heldWeapon3d'
import { Motion3d } from './motion3d'
import { catchUpBounded } from './particleGenerators3d'
import { MuzzleProbe, muzzleOfModel, viewMuzzle } from './muzzle3d'
import { burstSpec, firingDrawn, flightDrawn, GameShotEffects, shotBarrel } from './gameShotEffects3d'
import { aimAt } from './shockBurst3d'
import { buildBursts, type BurstShots } from './shockBurstTargets3d'
import { flashPetals, mountFlashSite, muzzleFlashSite, muzzleFlashStrength, MUZZLE_FLASH_SECONDS, rigFlashSite, type FlashPetal } from './muzzleFlash3d'
import { vehicleShotMount, type VehicleMuzzles } from './vehicleMuzzle3d'
import { vehicleSize3d } from './vehicles3dModel'
import { newRecoil, type Recoil } from './recoil3d'
import { recoilPoint } from './recoilPose3d'
import { boltPath, spreadDirections, type BoltPath } from './spreadShots3d'
import { shockBeamPaths, shockJitterBucket, SHOCK_BEAM_SECONDS, SHOCK_BEAMS, SHOCK_HD, type ShockBeam } from './shockShots3d'
import {
  ARC_CORE_MIN_PX,
  ARC_CORE_RADIUS,
  ARC_CORE_WHITE,
  ARC_GLOW_DIM,
  ARC_GLOW_MIN_PX,
  ARC_GLOW_MULT,
  shockArcStrokes,
  shockImpactArcs,
  widenedMaterial,
  type ArcStroke,
} from './shockArcShot3d'
import { ShooterRecoil } from './recoilShots3d'
import { aimDirThree, toThree } from './tracks3d'
import { viewGripOf } from './viewGrip3d'
import { TRACER_FIRST_SECONDS } from './shotTracers3d'
import { weaponModelKey } from './weaponModels3d'

// A bullet's apparent speed: 300 u/s, ~900 m/s (one unit is ~3 m).
export const TRACER_SPEED = 300
// A flying bullet's streak length: ~3.5 m, a bullet's on-screen trail.
export const TRACER_LENGTH = 1.2
// A bullet's range with no wall: ~240 m.
const TRACER_RANGE = 80
// ~2.5 mm thick: a wire, which does not block the 1st-person view.
const TRACER_RADIUS = 0.0004
// The fallback muzzle sits a little in front of the body, at the end of the weapon.
const MUZZLE_FORWARD = 0.3
// The flash's spray: the weapon's tint mixed with white. A shot's light is only the game's own, its
// firing effect's cheap lights (gldf, `shotLights3d`): a weapon whose data has none draws none.
const PETAL_CORE_MIX = 0.3
// The camera's weapon spray is drawn after the rest of the scene.
const VIEW_FLASH_ORDER = 10
export const IMPACT_SECONDS = 0.12
const IMPACT_RADIUS = 0.012
// The bullet's white, mixed into the weapon's tint: a hot streak, not a neon of the pure color.
const CORE_MIX = 0.5
// Energy discharges (plasma, electric, Forerunner...) keep their own color: the game shows a
// saturated bolt, so only a touch of the white core goes in.
const ENERGY_CORE_MIX = 0.1
const CAPACITY = 512
/** Wall ms a screen frame gives new shot paths after a seek (newest first, one at least). */
const SHOT_PATH_MS = 3
/** At most this many shots alive without their paths are all given theirs in one frame (SHOT_PATH_MS spreads more). */
const SHOT_PATH_ALL = 64
// The arc look's batches: a 30 u bolt is 128 pieces, its 32 forks 8 each, the impact 16 (~400
// a shot): room for ten shots alive at once.
const ARC_CAPACITY = 4096
const WHITE = new THREE.Color(1, 1, 1)

/**
 * arcPools: the arc look's core and glow batches. Made at load whatever the current look, empty
 * until the look draws: their pools are `warmDrawn` (`InstancePool`), so the warm-up links and
 * draws them and switching to the arc look later links nothing (CLAUDE.md, "Variants count too").
 */
export function arcPools(parent: THREE.Object3D): { core: SegmentPool; glow: SegmentPool } {
  const core = widenedMaterial(ARC_CORE_MIN_PX)
  const glow = widenedMaterial(ARC_GLOW_MIN_PX)
  const arcs = { core: new SegmentPool(parent, core.material, ARC_CAPACITY), glow: new SegmentPool(parent, glow.material, ARC_CAPACITY) }
  core.attach(arcs.core.mesh)
  glow.attach(arcs.glow.mesh)
  return arcs
}
// 1st-person shot scratch buffers: the camera frame is rotated into the aim, no shot allocates.
const VIEW_UP = new THREE.Vector3(0, 1, 0)
const VIEW_Q = new THREE.Quaternion()
const VIEW_M = new THREE.Matrix4()
const SCRATCH_TARGET = new THREE.Vector3()
const SCRATCH_VIEW = new THREE.Vector3()
const SCRATCH_MUZZLE = new THREE.Vector3()
/**
 * The families whose shot is a slow, glowing projectile, not a bullet: a fire point flying at
 * its own speed (u/s) to the wall, with no streak. Speeds picked by eye, in the game's own range.
 */
export const BOLT_SPEED: Partial<Record<ShotFamily, number>> = { plasma: 45, needles: 25 }
// ~8 cm: an energy projectile's fire point.
const BOLT_RADIUS = 0.025
// The shock shot's beam: the entire electric arc, from muzzle to wall.
export const BEAM_RADIUS = 0.012
// The beam's glow: a second segment on the same path, at this multiple of the core's radius
// and this fraction of its intensity, with the same fade.
export const BEAM_GLOW_MULT = 4
export const BEAM_GLOW_DIM = 0.25
// The beam's life: full at the instant of the shot, faded linearly down to zero.
export const BEAM_SECONDS = 0.25
// The shot line (analysis aid): a wire a little thicker than the bullet, muted.
const LINE_RADIUS = 0.004
const LINE_DIM = 0.6
// A shot's longest life: the slowest projectile's flight to range, then the spark.
const SLOWEST = Math.min(TRACER_SPEED, ...Object.values(BOLT_SPEED))
const LIFE_SECONDS = (TRACER_RANGE + TRACER_LENGTH) / SLOWEST + IMPACT_SECONDS

interface ShotPath {
  from: THREE.Vector3
  /** The flight's end; null with no readable heading. */
  to: THREE.Vector3 | null
  /** The flight stops on the scenery (rather than at the maximum range). */
  hit: boolean
  /** The flight's length, in units. */
  length: number
  /** The flight leaves a vehicle's chassis marker (`vehicleMuzzle3d`): the muzzle flash draws there. */
  mounted?: boolean
}

/**
 * tracerSpan: the portion of the flight (distances from the muzzle) the bullet's streak
 * covers `age` seconds after the shot, null once the bullet has finished its run. The head
 * advances at `TRACER_SPEED` and stops at the flight's end; the tail follows it at
 * `TRACER_LENGTH` and retracts into the impact point.
 */
export function tracerSpan(length: number, age: number, speed = TRACER_SPEED, trail = TRACER_LENGTH): { tail: number; head: number } | null {
  if (age < 0) return null
  // The first frame's length at age 0 (`TRACER_FIRST_SECONDS`): a pause on the shot's own ms shows it.
  const head = Math.min(length, Math.max(age, TRACER_FIRST_SECONDS) * speed)
  const tail = Math.max(0, age * speed - trail)
  return tail < length ? { tail, head } : null
}

/** impactAge: the age (s) of a `length`-unit flight's spark, null before the projectile arrives. */
export function impactAge(length: number, age: number, speed = TRACER_SPEED): number | null {
  const since = age - length / speed
  return since >= 0 && since < IMPACT_SECONDS ? since : null
}

/** shotLineShown: the shot line (analysis aid) holds the 2D's persistence, `holdSeconds`. */
export function shotLineShown(age: number, holdSeconds: number): boolean {
  return age >= 0 && age <= holdSeconds
}

/**
 * What a shot's FLIGHT draws by its family: an instant beam (shock shot), a slow fire point
 * (energy projectile, the `BOLT_SPEED` families), or a short streak flying at a bullet's
 * speed.
 */
export type ShotFlightForm = 'beam' | 'bolt' | 'tracer' | 'spread'

/** flightForm: a shot family's flight shape. */
export function flightForm(fam: ShotFamily): ShotFlightForm {
  if (fam === 'shock') return 'beam'
  if (fam === 'spread') return 'spread'
  return BOLT_SPEED[fam] !== undefined ? 'bolt' : 'tracer'
}

/**
 * beamFade: the shock shot's beam strength (0..1) `age` seconds after the shot: full at the
 * instant, faded linearly down to zero at `seconds`, out beyond it.
 */
export function beamFade(age: number, seconds: number = BEAM_SECONDS): number {
  if (age < 0) return 0
  return Math.min(1, Math.max(0, 1 - age / seconds))
}

/**
 * scopedNoSpray: a 1st-person view shot's spray withdraws when the scope is mounted on
 * that view: the arms leave the screen, there is no more drawn muzzle to place it at (it
 * would fly to the center of the screen). The tracked player's scope does not affect a shot
 * seen from 3rd person, whose Spartan keeps its drawn weapon.
 */
export function scopedNoSpray(firstPerson: boolean, scopeMounted: boolean): boolean {
  return firstPerson && scopeMounted
}

/**
 * mergeShotsByTime: `sorted` (by time, a stable sort of the list it came from) with `added` (later
 * in that list) merged in, as a stable sort of the whole grown list would order them: the added
 * entries sorted among themselves, each placed after every old entry of the same time. `lives`
 * (per sorted entry) follows its entries; the added ones' are NaN (not read yet).
 */
export function mergeShotsByTime<T extends { time: number }>(
  sorted: readonly T[],
  lives: ArrayLike<number>,
  added: readonly T[],
) {
  const fresh = [...added].sort((p, q) => p.time - q.time)
  const out: T[] = new Array(sorted.length + fresh.length)
  const outLives = new Float64Array(out.length)
  let i = 0
  let j = 0
  for (let k = 0; k < out.length; k++) {
    if (j >= fresh.length || (i < sorted.length && sorted[i].time <= fresh[j].time)) {
      out[k] = sorted[i]
      outLives[k] = i < lives.length ? lives[i] : NaN
      i++
    } else {
      out[k] = fresh[j++]
      outLives[k] = NaN
    }
  }
  return { sorted: out, lives: outLives }
}

/**
 * appendsChangeBursts: do the appended shots change the burst pairing (`burstOf`)? A pull's rounds
 * are paired by `buildBursts`, whose spec answers null for every family but `beam` (this layer's
 * callback: `flightForm(x.fam) === 'beam' && w ? burstSpec(w) : null`), so an appended shot of any
 * other family joins no pull and leaves the grouping, the leader and the targets as they were: the
 * bursts need not be rebuilt. A beam-form shot may join an earlier pull (a round landing after the
 * list was built), so it does rebuild them.
 */
export function appendsChangeBursts(appended: readonly ShotFxEntry[]): boolean {
  return appended.some((e) => flightForm(e.fam) === 'beam')
}

/**
 * What a shot says of its drawing: the shot, its family, its line's persistence (s, negative:
 * off), and whether the camera is the shooter (1st person).
 */
interface ShotLook {
  e: ShotFxEntry
  fam: ShotFamily
  hold: number
  view: boolean
}

export class Shots3dLayer implements ActionLayer3d {
  /** The vehicles layer's chassis markers (a vehicle shot's muzzle), null without one. */
  private readonly vehicles: VehicleMuzzles | null
  /** Vehicle shots' flights from their chassis markers, once the vehicle's model is loaded. */
  private readonly mountPaths = new Map<ShotFxEntry, ShotPath | null>()
  private readonly tracers: SegmentPool
  private readonly lines: SegmentPool
  private readonly dots: InstancePool
  private readonly petals: InstancePool
  /** The camera's weapon spray: over the weapon, whose body hides the muzzle from the eye. */
  private readonly viewPetals: InstancePool
  private pools: readonly { begin(): void; end(): void; dispose(): void }[]
  /** The arc look's core and glow batches, made at load whatever the look (`arcPools`). */
  private readonly arcs: { core: SegmentPool; glow: SegmentPool }
  /** The game look's effects (`gameShotEffects3d`), made on its first use. */
  private game: GameShotEffects | null = null
  private readonly lineInk = new THREE.Color()
  private readonly arcInk = new THREE.Color()
  private source: readonly ShotFxEntry[] | null = null
  private sorted: ShotFxEntry[] = []
  private readonly paths = new Map<ShotFxEntry, ShotPath | null>()
  /** The spread's bolts of each flight, traced once. */
  private readonly spreads = new WeakMap<ShotPath, BoltPath[]>()
  /** The shock shot's three beams, filled every frame (reusable buckets). */
  private readonly shockBeams: ShockBeam[] = Array.from({ length: SHOCK_BEAMS }, () => ({ points: [] }))
  private readonly fromMuzzle = new Map<ShotFxEntry, ShotPath | null>()
  private readonly fromView = new Map<ShotFxEntry, ShotPath | null>()
  /** Each shot's held weapon (id), read once. */
  private readonly held = new Map<ShotFxEntry, string | null>()
  /** Per shot, its shooter's scope level at the shot (`zoomLevelOf`), read once. */
  private readonly zoomLevels = new Map<ShotFxEntry, number>()
  private readonly probe = new MuzzleProbe()
  private recoil: ShooterRecoil
  private readonly kick = newRecoil()
  private motion: Motion3d
  private readonly mix = newClipMix()
  private slotXuid: Map<number, string | null> | null = null
  /** The game look's pulls by shot record (`burstOf`), built once per shot list. */
  private bursts: Map<ShotFxEntry, BurstShots> | null = null
  private fps = 1
  private readonly a = new THREE.Vector3()
  private readonly b = new THREE.Vector3()
  /** A round's end in the arc look's pull (`drawBurstArc`). */
  private readonly roundTo = new THREE.Vector3()
  private readonly c = new THREE.Color()
  private readonly petalInk = new THREE.Color()
  private readonly muzzle = new THREE.Vector3()
  private readonly barrel = new THREE.Vector3()
  private readonly burst: FlashPetal[] = []
  private readonly ctx: ActionContext

  constructor(ctx: ActionContext, vehicles?: VehicleMuzzles) {
    this.ctx = ctx
    this.vehicles = vehicles ?? null
    this.recoil = new ShooterRecoil(ctx.doc, () => ctx.inputs())
    this.motion = new Motion3d(ctx, (slot, frame) => heldWeaponAt(ctx.doc, slot, Math.floor(frame), ctx.inputs().locale))
    const glow = () => new THREE.MeshBasicMaterial({
      toneMapped: false,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
    this.tracers = new SegmentPool(ctx.root, glow(), CAPACITY)
    // Twice the others: a Heatwave pull alone draws 6 bolts of 5 trail pieces, each with its glow.
    this.lines = new SegmentPool(ctx.root, glow(), CAPACITY * 2)
    this.dots = new InstancePool(ctx.root, new THREE.SphereGeometry(1, 8, 6), glow(), CAPACITY)
    const petal = glow()
    petal.vertexColors = true
    petal.side = THREE.DoubleSide
    drawOnce(petal)
    this.petals = new InstancePool(ctx.root, petalGeometry(), petal, CAPACITY)
    // In 1st person the barrel points straight ahead of the eye: the weapon's body hides its
    // muzzle. The spray draws in front (as the game draws the weapon and its effects apart);
    // nothing else belongs between the eye and a muzzle ~25 cm away.
    const overWeapon = petal.clone()
    overWeapon.depthTest = false
    this.viewPetals = new InstancePool(ctx.root, petalGeometry(), overWeapon, CAPACITY)
    this.viewPetals.mesh.renderOrder = VIEW_FLASH_ORDER
    this.arcs = arcPools(ctx.root)
    this.pools = [this.tracers, this.lines, this.dots, this.petals, this.viewPetals, this.arcs.core, this.arcs.glow]
  }

  update(frame: number): void {
    const inputs = this.ctx.inputs()
    for (const pool of this.pools) pool.begin()
    if (inputs.show.shots) {
      if (inputs.shotFx !== this.source) this.reindex(inputs.shotFx)
      const fps = Math.max(1, inputs.framesPerSecond)
      this.fps = fps
      const fx = inputs.inks.fx
      const core = this.ctx.ink.of(fx.core)
      const firstPerson = this.ctx.firstPersonSlot(frame)
      const hold = inputs.aids.shotLines ? inputs.shotHoldFrames / fps : -1
      // The game look's impact outlives the other shots' life (its surface event alone is 1.75 s).
      // So does a projectile's (its flight to range at its own velocity, then its impact).
      const gameLife = this.gameEffects().lifeSeconds()
      // And a spread's bolts to the end of their bounce, their trails and the impact there.
      const window = Math.max(LIFE_SECONDS, hold, gameLife, this.gameEffects().spreadSeconds()) * fps
      // After a seek every shot of the new window needs its path at once (a ray through the map
      // each, 130-230 ms on a Streets seek, 2026-11-29). On the screen, newest first, new paths are
      // computed for at most SHOT_PATH_MS a frame (one at least); the others draw from the next
      // frames on. The export and the first draw compute them all (`catchUpBounded`).
      let until = catchUpBounded() ? performance.now() + SHOT_PATH_MS : Number.POSITIVE_INFINITY
      let fresh = 0
      const first = firstFrom(this.sorted, (e) => e.time, frame - window)
      let last = first - 1
      while (last + 1 < this.sorted.length && this.sorted[last + 1].time <= frame) last++
      if (this.livesOf !== gameLife) {
        this.lives.fill(NaN)
        this.livesOf = gameLife
      }
      // A few shots alive without their paths (SHOT_PATH_ALL or fewer, a paused seek on a quiet
      // moment): all of them this frame, so the shown time has every shot alive at it.
      if (until !== Number.POSITIVE_INFINITY && this.missingPaths(first, last, frame, hold, fps, firstPerson) <= SHOT_PATH_ALL) until = Number.POSITIVE_INFINITY
      for (let i = last; i >= first; i--) {
        const e = this.sorted[i]
        // Past its own weapon's life (the window is the longest weapon's): nothing left to draw.
        if (frame - e.time > Math.max(this.lifeOf(i, e), hold) * fps) continue
        const fp = e.slot === firstPerson
        if (!this.hasPath(e, fp)) {
          if (fresh > 0 && performance.now() >= until) continue
          fresh++
        }
        const path = this.pathOf(e, fp)
        if (!path) continue
        const mix = e.tint === 'kinetic' || !fx.tint[e.tint] ? CORE_MIX : ENERGY_CORE_MIX
        const tint = this.c.copy(this.ctx.ink.of(fx.tint[e.tint] || fx.core)).lerp(core, mix)
        const before = drawRecorder.adds
        this.draw(path, (frame - e.time) / fps, tint, core, { e, fam: e.fam, hold, view: fp })
        if (drawRecorder.on && e.index !== undefined && drawRecorder.adds > before) drawRecorder.mark(ledgerId.shot(e.index), `shots3d/${flightForm(e.fam)}`)
      }
    }
    for (const pool of this.pools) pool.end()
  }

  /**
   * missingPaths: how many shots of window [first, last] alive at `frame` have no path yet, counted
   * up to SHOT_PATH_ALL + 1 (the same life test as the drawing loop in `update`).
   */
  private missingPaths(first: number, last: number, frame: number, hold: number, fps: number, firstPerson: ReturnType<ActionContext['firstPersonSlot']>): number {
    let n = 0
    for (let i = last; i >= first && n <= SHOT_PATH_ALL; i--) {
      const e = this.sorted[i]
      if (frame - e.time > Math.max(this.lifeOf(i, e), hold) * fps) continue
      if (!this.hasPath(e, e.slot === firstPerson)) n++
    }
    return n
  }

  dispose(): void {
    for (const pool of this.pools) pool.dispose()
  }

  /** Per sorted shot, its life (`lifeOf`, seconds; NaN: not read yet), for the game table's life `livesOf`. */
  private lives = new Float64Array(0)
  private livesOf = -1

  /**
   * lifeOf: how long sorted shot `i` (`e`) can draw anything, the shot line's hold aside (seconds),
   * read once per shot. A tracer or a bolt: its spray, its own flight to range and spark, and its
   * weapon's game effects (`GameShotEffects.shotLife`: firing, flight, impact; its firing light).
   * A beam or a spread shot keeps the layer's whole window (their looks' lives are not bounded here).
   */
  private lifeOf(i: number, e: ShotFxEntry): number {
    let life = this.lives[i]
    if (Number.isNaN(life)) {
      const form = flightForm(e.fam)
      if (form === 'beam' || form === 'spread') life = Number.POSITIVE_INFINITY
      else {
        const speed = BOLT_SPEED[e.fam] ?? TRACER_SPEED
        const own = (TRACER_RANGE + TRACER_LENGTH) / speed + IMPACT_SECONDS
        life = Math.max(MUZZLE_FLASH_SECONDS, own, this.gameEffects().shotLife(this.modelKeyOf(this.weaponOf(e))) ?? 0)
      }
      this.lives[i] = life
    }
    return life
  }

  /**
   * flightLine: shot `e`'s flight as this layer draws it at frame `frame` (from the muzzle toward where
   * it ends), null with no readable heading. The shield impact on the victim reuses it
   * (`shieldImpacts3d`), so the patch sits where the drawn tracer crosses the body.
   */
  flightLine(e: ShotFxEntry, frame: number): { from: THREE.Vector3; to: THREE.Vector3 } | null {
    const path = this.pathOf(e, e.slot === this.ctx.firstPersonSlot(frame))
    return path?.to ? (path as { from: THREE.Vector3; to: THREE.Vector3 }) : null
  }

  private reindex(shotFx: readonly ShotFxEntry[]): void {
    const before = this.source
    this.source = shotFx
    // The live path: a list that grew by appends (the old entries, the same objects, in the same
    // places) has only its new entries sorted and merged in; every shot's path, weapon and life
    // stay. Anything else (an earlier entry changed or gone) is a new list: sorted whole.
    if (before && shotFx.length >= before.length && before.every((e, i) => shotFx[i] === e)) {
      const appended = shotFx.slice(before.length)
      // Nothing appended: the list is the same list, `sorted` and `lives` are already its merge
      // (a merge of the whole into itself returns the same order and the same lives), so the
      // frame's O(n) merge and its arrays are not made, and the bursts stay.
      if (appended.length === 0) return
      const merged = mergeShotsByTime(this.sorted, this.lives, appended)
      this.sorted = merged.sorted
      this.lives = merged.lives
      // A new round may join an earlier pull (`buildBursts` pairs a pull's rounds): read again on
      // use. Only a beam-form shot can join a pull, so an append of another family leaves them.
      if (appendsChangeBursts(appended)) this.bursts = null
      return
    }
    this.sorted = [...shotFx].sort((p, q) => p.time - q.time)
    this.lives = new Float64Array(this.sorted.length).fill(NaN)
    this.paths.clear()
    this.fromMuzzle.clear()
    this.fromView.clear()
    this.held.clear()
    this.zoomLevels.clear()
    this.bursts = null
  }

  /**
   * draw: the muzzle flash, the bullet (short streak) or the energy projectile (fire point) on
   * its flight, the spark that goes out at the impact point; the entire shot line if the
   * drawer asks for it (`hold` in seconds, negative: off).
   */
  private draw(path: ShotPath, age: number, tint: THREE.Color, core: THREE.Color, shot: ShotLook): void {
    // The game look draws the shot's firing effect in place of the spray: a shock shot's (`gameShot`),
    // and any shot whose weapon's firing effect draws a beam (`beamWeapon`: the Sentinel Beam, family
    // `light`, whose 60/s burst shots flew as a 0.4 mm tracer).
    const game = path.to !== null && (flightForm(shot.fam) === 'beam' ? this.gameShot(shot) : this.beamWeapon(shot))
    // A bolt or a tracer whose projectile carries a flight effect the view draws flies as the game
    // draws it (`drawProjectileGame`); the others keep this layer's own look.
    const projectile = !game && path.to !== null && this.projectileGame(shot)
    // A spread is the game look or nothing: its firing effect takes the place of the spray too.
    const spread = path.to !== null && flightForm(shot.fam) === 'spread' && this.gameEffects().drawsSpread(this.modelKeyOf(this.weaponOf(shot.e)))
    const gameLook = game || projectile || spread
    // Any other shot still fires its weapon's own firing effect at the muzzle (`drawFiring`: the
    // first-person systems on the rig for the followed player, the third-person ones on any other
    // shooter's gun), whatever its flight: the Mangler's slowing round, a flight the flights layer
    // flies. The arc look keeps its own discharge alone.
    const key = this.modelKeyOf(this.weaponOf(shot.e))
    const firing = !gameLook && !this.arcLook(shot) && this.gameEffects().drawsFiring(key)
    const k = muzzleFlashStrength(age)
    // The stand-in spray only where the game draws nothing at the muzzle (`muzzleStandIn`); the arc
    // look keeps it as before.
    const spray = this.arcLook(shot) ? !gameLook : this.gameEffects().standInSpray(key, gameLook)
    if (k > 0) this.flash(path, k, tint, core, shot, spray)
    if (firing) this.drawFiring(path, age, shot)
    // A weapon with no firing effect still takes its own firing light (gldf), when its data has one.
    else if (!gameLook) this.firingLight(path, age, shot)
    if (!path.to) return
    if (projectile) {
      if (shotLineShown(age, shot.hold)) this.lines.add(path.from, path.to, LINE_RADIUS, this.lineInk.copy(tint).multiplyScalar(LINE_DIM))
      this.drawProjectileGame(path, path.to, age, shot)
      return
    }
    if (game) {
      if (shotLineShown(age, shot.hold)) this.lines.add(path.from, path.to, LINE_RADIUS, this.lineInk.copy(tint).multiplyScalar(LINE_DIM))
      const burst = this.burstOf(shot.e)
      // A pull's rounds are drawn with its first record (`shockBurst3d`); a later round's record
      // draws its flash light only.
      if (burst) {
        if (burst.burst.leader === shot.e) this.drawBurstGame(path, burst, age, shot)
        return
      }
      this.drawShockGame(path, path.to, age, shot)
      return
    }
    if (shotLineShown(age, shot.hold)) this.lines.add(path.from, path.to, LINE_RADIUS, this.lineInk.copy(tint).multiplyScalar(LINE_DIM))
    // A shot whose projectile flight the film publishes and whose proj carries flight effects flies
    // as the game draws it on that flight (`Flights3dLayer`, `drawShotFlight`): no stand-in here.
    if (this.flightPublished(shot)) return
    if (flightForm(shot.fam) === 'spread') {
      if (spread) this.drawSpread(path, path.to, age, shot)
      return
    }
    if (flightForm(shot.fam) === 'beam') {
      // The arc look draws a pull's rounds with its first record (`shockBurst3d`), each at its own
      // fire instant and landing where its hit lands, as the game look does; a later round's
      // record draws its flash light only.
      const burst = this.ctx.scriptShockLook?.() === 'arc' ? this.burstOf(shot.e) : null
      if (burst) {
        if (burst.burst.leader === shot.e) this.drawBurstArc(path, burst, age, tint, shot)
        return
      }
      // The shock shot: three beams, from muzzle to wall; its impact is at zero range, the
      // spark is born at the shot.
      this.drawShock(path, path.to, age, tint, shot)
      return
    }
    const bolt = BOLT_SPEED[shot.fam]
    const speed = bolt ?? TRACER_SPEED
    const span = tracerSpan(path.length, age, speed, bolt ? 0 : TRACER_LENGTH)
    if (span) {
      const dir = this.b.subVectors(path.to, path.from).divideScalar(path.length)
      if (bolt) {
        this.dots.add(this.a.copy(path.from).addScaledVector(dir, span.head), null, BOLT_RADIUS, tint)
      } else {
        const tail = this.a.copy(path.from).addScaledVector(dir, span.tail)
        this.tracers.add(tail, dir.multiplyScalar(span.head).add(path.from), TRACER_RADIUS, tint)
      }
    }
    const spark = path.hit ? impactAge(path.length, age, speed) : null
    if (spark !== null) this.dots.add(path.to, null, IMPACT_RADIUS * (1 - spark / IMPACT_SECONDS), tint)
  }

  /**
   * drawSpread : the spread as the game draws it (`GameShotEffects.drawSpread`): the barrel's firing
   * effect and, on each bolt's flight (at the angles of the barrel the shot left, `shotBarrel`, one
   * ricochet each, traced once), the projectile's own effects and its impact.
   */
  private drawSpread(path: ShotPath, to: THREE.Vector3, age: number, shot: ShotLook): void {
    const key = this.modelKeyOf(this.weaponOf(shot.e))
    const w = this.gameEffects().shotOf(key)
    if (!key || !w || path.length <= 1e-6) return
    const dir = this.b.subVectors(to, path.from).divideScalar(path.length)
    let bolts = this.spreads.get(path)
    if (!bolts) {
      const barrel = shotBarrel(w, shot.e)
      const hitFace = (from: THREE.Vector3, d: THREE.Vector3, far: number) => this.ctx.ground.hitFace(from, d, far)
      bolts = spreadDirections(dir, barrel.directionOffsets ?? []).map((d) => boltPath(path.from, d, hitFace, barrel))
      this.spreads.set(path, bolts)
    }
    const xuid = shot.e.vehicleShot ? null : this.xuidOf(shot.e.slot)
    this.gameEffects().drawSpread({ e: shot.e, key, xuid, firstPerson: shot.view, zoomLevel: this.zoomLevelOf(shot.e, xuid), from: path.from, dir, age }, bolts)
  }

  /**
   * drawShock : the shock shot's THREE jagged beams from the muzzle to the end point (the same end
   * point the generic flight uses), full at the shot, jitter re-seeded per bucket, faded linearly
   * over SHOCK_BEAM_SECONDS; a core and a glow per jagged piece, boosted to cross the bloom
   * threshold. The spark is born at the shot (the impact is at zero range).
   */
  private drawShock(path: ShotPath, to: THREE.Vector3, age: number, tint: THREE.Color, shot: ShotLook): void {
    if (this.ctx.scriptShockLook?.() === 'arc') {
      this.drawShockArc(path, to, age, tint, shot)
      return
    }
    const fade = beamFade(age, SHOCK_BEAM_SECONDS)
    if (fade > 0) {
      const beams = shockBeamPaths(path.from, to, shot.e.seed, shockJitterBucket(age), this.shockBeams)
      for (const beam of beams) {
        for (let k = 1; k < beam.points.length; k++) {
          this.lines.add(beam.points[k - 1], beam.points[k], BEAM_RADIUS, this.lineInk.copy(tint).multiplyScalar(fade * SHOCK_HD))
          this.lines.add(beam.points[k - 1], beam.points[k], BEAM_RADIUS * BEAM_GLOW_MULT, this.lineInk.copy(tint).multiplyScalar(fade * SHOCK_HD * BEAM_GLOW_DIM))
        }
      }
    }
    const spark = path.hit ? impactAge(0, age) : null
    if (spark !== null) this.dots.add(to, null, IMPACT_RADIUS * (1 - spark / IMPACT_SECONDS), tint)
  }

  /**
   * drawShockArc : the shock shot as electricity (camera-script `shockLook: 'arc'`,
   * `shockArcShot3d`): the jagged core bolt and its forks, re-seeded per jitter bucket and faded
   * over SHOCK_BEAM_SECONDS like the beams; the impact's arcs at the end point when the shot hit,
   * each living its own tag life; the same spark as the beams. Every stroke is a blue-white core
   * and a dim glow in their own batches, which never thin below their minimum on-screen width.
   */
  private drawShockArc(path: ShotPath, to: THREE.Vector3, age: number, tint: THREE.Color, shot: ShotLook, seed = shot.e.seed): void {
    const arcs = this.arcs
    const fade = beamFade(age, SHOCK_BEAM_SECONDS)
    if (fade > 0) for (const s of shockArcStrokes(path.from, to, seed, shockJitterBucket(age))) this.arcStroke(arcs, s, fade, tint)
    if (path.hit && path.length > 1e-6) {
      const back = this.b.subVectors(path.from, to).divideScalar(path.length)
      for (const s of shockImpactArcs(to, back, seed, age)) this.arcStroke(arcs, s, 1, tint)
    }
    const spark = path.hit ? impactAge(0, age) : null
    if (spark !== null) this.dots.add(to, null, IMPACT_RADIUS * (1 - spark / IMPACT_SECONDS), tint)
  }

  /**
   * drawBurstArc : a pull's rounds in the arc look, each from its own fire instant (`age` less its
   * delay after the pull's first round), on the same flights the game look draws (`drawBurstGame`):
   * a round that hit a player lands on the victim's head or body, one that did not ends where its
   * own record's flight ends, else along the aim between its neighbours as far as the pull's first
   * flight reaches (FILL). Each round its own seed, so the three discharges differ.
   */
  private drawBurstArc(path: ShotPath, b: BurstShots, age: number, tint: THREE.Color, shot: ShotLook): void {
    if (!path.to) return
    for (const r of b.burst.rounds) {
      const roundAge = age - (r.time - b.burst.leader.time) / this.fps
      if (roundAge < 0) continue
      const own = r.e ? this.pathOf(r.e, shot.view) : null
      const fromKey = `${shot.view ? 'fp' : 'tp'}:${r.k}`
      const from = own ? own.from : b.froms.get(fromKey) ?? b.froms.set(fromKey, path.from.clone()).get(fromKey)!
      const target = b.targets[r.k]
      let to: THREE.Vector3
      let hit: boolean
      if (target) {
        to = this.roundTo.copy(target.point)
        hit = true
      } else if (own?.to) {
        to = this.roundTo.copy(own.to)
        hit = own.hit
      } else {
        const dir = this.roundDir(b, r.k, own, path, from)
        if (!dir) continue
        to = this.roundTo.copy(from).addScaledVector(dir, path.length)
        hit = path.hit
      }
      const round: ShotPath = { from, to, hit, length: from.distanceTo(to) }
      this.drawShockArc(round, to, roundAge, tint, shot, shot.e.seed + 101 * r.k)
    }
  }

  /**
   * gameShot: the shock shot draws the game look: a library shot for its weapon, and `shockLook:
   * 'game'`, or the default look when the library draws the weapon's beam (`drawsBeam`: the Shock
   * Rifle's firing beam generator, db4e7b09), which this layer's own beam look stood in for. The
   * arc look stays the arc look.
   */
  private gameShot(shot: ShotLook): boolean {
    const look = this.ctx.scriptShockLook?.() ?? 'beam'
    if (look === 'arc') return false
    const held = this.weaponOf(shot.e)
    const key = this.modelKeyOf(held)
    const game = this.gameEffects()
    return game.has(key) && (look === 'game' || game.drawsBeam(key))
  }

  /**
   * beamWeapon: a shot of another family than `shock` draws the game look when its weapon's firing
   * effect draws a beam (`GameShotEffects.drawsBeam`): the Sentinel Beam's 47e3fdc4 (b3afcad4,
   * 5d7a9098), from the muzzle to where the shot ends.
   */
  private beamWeapon(shot: ShotLook): boolean {
    const held = this.weaponOf(shot.e)
    const key = this.modelKeyOf(held)
    const game = this.gameEffects()
    return game.has(key) && game.drawsBeam(key)
  }

  /**
   * projectileGame: a bolt or tracer shot draws the game look: its weapon's projectile carries a
   * flight effect the view draws (`GameShotEffects.drawsFlight`). The spread flies several bolts,
   * each on its own path (`drawSpread`).
   */
  private projectileGame(shot: ShotLook): boolean {
    const form = flightForm(shot.fam)
    if (form !== 'bolt' && form !== 'tracer') return false
    const held = this.weaponOf(shot.e)
    return this.gameEffects().drawsFlight(this.modelKeyOf(held))
  }

  /**
   * drawProjectileGame : a projectile shot as the game draws it (`gameShotEffects3d`): the barrel's
   * firing effect, the projectile's flight effects at its initial velocity along the shot's aim, its
   * impact where it hits the scenery.
   */
  private drawProjectileGame(path: ShotPath, to: THREE.Vector3, age: number, shot: ShotLook): void {
    const held = this.weaponOf(shot.e)
    const key = this.modelKeyOf(held)
    if (!key || path.length <= 1e-6) return
    const dir = this.b.subVectors(to, path.from).divideScalar(path.length)
    const xuid = shot.e.vehicleShot ? null : this.xuidOf(shot.e.slot)
    // A weapon whose projectile the film blows up (its label's `impact`: the Cindershot, the Hydra)
    // has its blast played by the flights layer at the film's detonation point.
    // A shot whose projectile flight the film publishes carries its flight effects on that flight
    // (`Flights3dLayer`, `drawShotFlight`), not along the aim.
    if (!this.published) this.published = new Set(this.ctx.doc.projectiles.flatMap((p) => (p.shot !== undefined && p.shot !== null ? [p.shot] : [])))
    const flightElsewhere = shot.e.index !== undefined && this.published.has(shot.e.index)
    // A vehicle weapon has no label: a published flight's blast is the flights layer's, at the
    // film's detonation point (`drawWeaponDetonation`).
    const vehicleWeapon = shot.e.vehicleShot?.weaponSource === 'vehicle'
    const blastElsewhere = !!(held && this.ctx.doc.weaponLabels?.[held]?.impact) || (vehicleWeapon && flightElsewhere)
      // A held charge's release too, whatever its weapon's label says (`chargedBlastShots`).
      || (shot.e.index !== undefined && chargedBlastShots(this.ctx.doc).has(shot.e.index))
    this.gameEffects().draw({ e: shot.e, key, xuid, firstPerson: shot.view, zoomLevel: this.zoomLevelOf(shot.e, xuid), from: path.from, dir, age, blastElsewhere, flightElsewhere })
  }

  /** The shot indices whose projectile flight the film publishes (`doc.projectiles[].shot`), made on first use. */
  private published: Set<number> | null = null

  /** flightPublished: shot's projectile flight is in the film and its weapon's proj carries flight effects (`hasShotFlight`). */
  private flightPublished(shot: ShotLook): boolean {
    if (shot.e.index === undefined) return false
    if (!this.published) this.published = new Set(this.ctx.doc.projectiles.flatMap((p) => (p.shot !== undefined && p.shot !== null ? [p.shot] : [])))
    if (!this.published.has(shot.e.index)) return false
    const held = this.weaponOf(shot.e)
    const key = this.modelKeyOf(held)
    const game = this.gameEffects()
    // Or its proj's render model (schema 79), which the flights layer flies.
    return game.hasShotFlight(key) || !!game.shotModelKey(key)
  }

  /** arcLook: a beam-form shot under the camera script's arc look (`shockLook: 'arc'`), which draws its own discharge. */
  private arcLook(shot: ShotLook): boolean {
    return flightForm(shot.fam) === 'beam' && this.ctx.scriptShockLook?.() === 'arc'
  }

  /** drawFiring: the weapon's whole firing effect at the muzzle, without its flight (`GameShotEffects.drawFiring`). */
  private drawFiring(path: ShotPath, age: number, shot: ShotLook): void {
    const key = this.modelKeyOf(this.weaponOf(shot.e))
    if (!key) return
    const dir = path.to && path.length > 1e-6 ? this.b.subVectors(path.to, path.from).divideScalar(path.length) : this.b.set(0, 0, 0)
    const xuid = shot.e.vehicleShot ? null : this.xuidOf(shot.e.slot)
    this.gameEffects().drawFiring({ e: shot.e, key, xuid, firstPerson: shot.view, from: path.from, dir, age })
  }

  /** firingLight: the held weapon's firing effect lights alone (`GameShotEffects.firingLights`). */
  private firingLight(path: ShotPath, age: number, shot: ShotLook): void {
    const held = this.weaponOf(shot.e)
    const key = this.modelKeyOf(held)
    if (!key) return
    const dir = path.to && path.length > 1e-6 ? this.b.subVectors(path.to, path.from).divideScalar(path.length) : this.b.set(0, 0, 0)
    const xuid = shot.e.vehicleShot ? null : this.xuidOf(shot.e.slot)
    this.gameEffects().firingLights({ e: shot.e, key, xuid, firstPerson: shot.view, from: path.from, dir, age })
  }

  /**
   * drawShockGame : the shock shot as the game draws it (`gameShotEffects3d`): the barrel's firing
   * effect, the projectile's flight effect along the shot's aim, the impact effect where it hits.
   */
  private drawShockGame(path: ShotPath, to: THREE.Vector3, age: number, shot: ShotLook): void {
    const held = this.weaponOf(shot.e)
    const key = this.modelKeyOf(held)
    if (!key || path.length <= 1e-6) return
    if (!this.gameEffects().drawsBeam(key)) this.standInBeam(path.from, to, age, shot.e.seed)
    const dir = this.b.subVectors(to, path.from).divideScalar(path.length)
    const xuid = shot.e.vehicleShot ? null : this.xuidOf(shot.e.slot)
    this.gameEffects().draw({ e: shot.e, key, xuid, firstPerson: shot.view, zoomLevel: this.zoomLevelOf(shot.e, xuid), from: path.from, dir, age })
  }

  /**
   * standInBeam: STAND-IN for the part of the Shock Rifle's shot the game look cannot draw yet, its
   * beam. Measured on the installed game (2026-11-21): the barrel's firing effect (effe 136580d8)
   * holds a cheap light, the effect generator efge ee965fc9 (shader shdv db4e7b09, not the light
   * volume shader this viewer reads) and a particle system whose shader (7e36462d) has no read
   * layout; the flight effect's three systems draw, but at 5000 u/s they leave a dot at each end.
   * Without the beam a round reads as a ball at the gun and one at the target, so each round draws
   * the arc look's bolt from its own muzzle to where it lands, faded like the arc look; the game's
   * impact effect stays the impact. WHITE, core and glow: the game's beam is a bright white bolt
   * (Jordan, 2026-11-21, from the game), not the discharge's blue. Goes when the beam is decoded
   * from the game's tags.
   */
  private standInBeam(from: THREE.Vector3, to: THREE.Vector3, age: number, seed: number): void {
    const fade = beamFade(age, SHOCK_BEAM_SECONDS)
    if (fade <= 0) return
    const arcs = this.arcs
    for (const s of shockArcStrokes(from, to, seed, shockJitterBucket(age))) this.arcStroke(arcs, s, fade, WHITE)
  }

  /**
   * burstOf: the pull shot `e` is a round of (`shockBurst3d`), its hits paired with the shooter's
   * damages; null when its weapon fires no burst (or the library is not read yet). Built once per
   * shot list, every record of a pull answering the same pull.
   */
  private burstOf(e: ShotFxEntry): BurstShots | null {
    if (!this.bursts) {
      const game = this.gameEffects()
      if (!game.lifeSeconds()) return null
      this.bursts = buildBursts(this.ctx, this.sorted, (x) => {
        const held = this.weaponOf(x)
        const w = game.shotOf(this.modelKeyOf(held))
        return flightForm(x.fam) === 'beam' && w ? burstSpec(w) : null
      })
    }
    return this.bursts.get(e) ?? null
  }

  /**
   * drawBurstGame : a pull's rounds as the game draws them, each from its own fire instant (match
   * time: `age` less its delay after the pull's first round): its firing, flight and impact effects.
   * A round that hit a player (a damage paired with it) lands on the victim's head or body; one that
   * did not flies along its aim to the scenery. A round without a record leaves from the pull's
   * muzzle along the aim between its neighbours (FILL, `shockBurst3d`).
   */
  private drawBurstGame(path: ShotPath, b: BurstShots, age: number, shot: ShotLook): void {
    const held = this.weaponOf(shot.e)
    const key = this.modelKeyOf(held)
    if (!key || !path.to) return
    const game = this.gameEffects()
    const xuid = shot.e.vehicleShot ? null : this.xuidOf(shot.e.slot)
    for (const r of b.burst.rounds) {
      const roundAge = age - (r.time - b.burst.leader.time) / this.fps
      if (roundAge < 0) continue
      const own = r.e ? this.pathOf(r.e, shot.view) : null
      // A recorded round leaves from its own muzzle; a missing one from a copy of the pull's (its
      // flight's hit is traced once per start).
      const fromKey = `${shot.view ? 'fp' : 'tp'}:${r.k}`
      const from = own ? own.from : b.froms.get(fromKey) ?? b.froms.set(fromKey, path.from.clone()).get(fromKey)!
      const dir = this.roundDir(b, r.k, own, path, from)
      if (!dir) continue
      const target = b.targets[r.k]
      if (target) dir.subVectors(target.point, from).normalize()
      // The round's beam ends where it lands: on its victim, at its record's wall, else as far as the pull's first flight.
      const end = target ? target.point : own?.to ?? this.roundTo.copy(from).addScaledVector(dir, path.length)
      if (!game.drawsBeam(key)) this.standInBeam(from, end, roundAge, shot.e.seed + 101 * r.k)
      game.draw({ e: shot.e, key, xuid, firstPerson: shot.view, zoomLevel: this.zoomLevelOf(r.e ?? shot.e, xuid), from, dir, age: roundAge, seed: shot.e.seed + 101 * r.k, target })
    }
  }

  /** roundDir: round `k`'s aim (scratch): its record's flight, else the aim between its neighbours. */
  private roundDir(b: BurstShots, k: number, own: ShotPath | null, lead: ShotPath, from: THREE.Vector3): THREE.Vector3 | null {
    const d = this.b
    if (own?.to) return d.subVectors(own.to, own.from).normalize()
    const aim = aimAt(b.burst, k, (e) => {
      const s = this.ctx.slotState(e.slot, e.frame)
      return e.h !== null && s ? { h: e.h, p: s.p } : null
    })
    if (aim) return d.set(...aimDirThree(aim.h, aim.p))
    return lead.to ? d.subVectors(lead.to, from).normalize() : null
  }

  /**
   * prepareEffects makes, at load, the game look's pools for every weapon whose shots this match
   * draws with the game's effects (`gameShot`, `projectileGame`, `drawSpread`), so the warm-up compiles and draws
   * them; made at the first shot instead, each froze the view at its first draw after ready.
   */
  async prepareEffects(): Promise<void> {
    const beams = new Set<string>()
    const projectiles = new Set<string>()
    const look = this.ctx.scriptShockLook?.() ?? 'beam'
    const spreads = new Set<string>()
    // Every weapon the match fires (the arc look's beams aside): its firing effect draws at every
    // shot (`drawFiring`) when the game look does not draw the whole shot.
    const fired = new Set<string>()
    for (const e of this.ctx.inputs().shotFx) {
      const form = flightForm(e.fam)
      const held = this.weaponOf(e)
      const key = this.modelKeyOf(held)
      if (key && !(form === 'beam' && look === 'arc')) fired.add(key)
      const into = form === 'spread' ? spreads : form === 'beam' ? (look !== 'arc' ? beams : null) : form === 'bolt' || form === 'tracer' ? projectiles : null
      if (!into) continue
      if (key) into.add(key)
    }
    if (fired.size === 0) return
    const game = this.gameEffects()
    const t = await game.readTable()
    if (!t) return
    // The beam-form weapons draw the game look under `shockLook: 'game'`, or by default when their
    // firing effect draws the beam (`gameShot`).
    const drawn = [...beams].filter((k) => t.weapons[k] && (look === 'game' || game.drawsBeam(k)))
    for (const k of projectiles) if (t.weapons[k] && (flightDrawn(t, t.weapons[k]) || game.drawsBeam(k))) drawn.push(k)
    for (const k of spreads) if (game.drawsSpread(k)) drawn.push(k)
    // The others fire their firing effect alone: its pools made now too, never at a first shot.
    const firingOnly = [...fired].filter((k) => !drawn.includes(k) && firingDrawn(t, t.weapons[k]))
    await Promise.all([game.prepareShots(drawn), game.prepareFiring(firingOnly)])
  }

  /** gameEffects: the game look's effects, made on first use (the default look's scene has none). */
  private gameEffects(): GameShotEffects {
    if (!this.game) {
      this.game = new GameShotEffects(this.ctx)
      // Opened mid-frame: the pools of this frame were begun already.
      this.game.begin()
      this.pools = [...this.pools, this.game]
    }
    return this.game
  }

  /** arcStroke: one stroke of the arc look, its core (tint toward white) and its glow, at strength `k`. */
  private arcStroke(arcs: { core: SegmentPool; glow: SegmentPool }, s: ArcStroke, k: number, tint: THREE.Color): void {
    const strength = k * s.strength * SHOCK_HD
    const core = this.arcInk.copy(tint).lerp(WHITE, ARC_CORE_WHITE).multiplyScalar(strength)
    const glow = this.lineInk.copy(tint).multiplyScalar(strength * ARC_GLOW_DIM)
    const r = ARC_CORE_RADIUS * s.width
    for (let i = 1; i < s.points.length; i++) {
      arcs.core.add(s.points[i - 1], s.points[i], r, core)
      arcs.glow.add(s.points[i - 1], s.points[i], r * ARC_GLOW_MULT, glow)
    }
  }

  /**
   * flash: the muzzle flash's spray at strength `k` (`muzzleFlashStrength`), at the end of the
   * weapon the scene draws for the shooter, along its barrel. In 1st person the rig has no drawn
   * weapon: the spray is placed at the LIVE rig's muzzle, read at the frame
   * (`ctx.rigMuzzleWorld`), along its drawn barrel; with no rig, `rigFlashSite` places it at the
   * flight's muzzle. With no drawn weapon, nothing: no shape is placed outside a drawn barrel.
   * `spray` false: nothing (the game look draws the weapon's own firing effect and its lights).
   */
  private flash(path: ShotPath, k: number, tint: THREE.Color, core: THREE.Color, shot: ShotLook, spray = true): void {
    if (!spray) return
    const e = shot.e
    const xuid = e.vehicleShot ? null : this.xuidOf(e.slot)
    const drawn = xuid ? this.ctx.drawnWeapon(xuid) : null
    const site =
      mountFlashSite(path, this.muzzle, this.barrel) ||
      (shot.view && e.vehicleShot === null && this.rigLoaded(e) && this.ctx.rigMuzzleWorld?.(this.muzzle, this.barrel) === true) ||
      muzzleFlashSite(e.vehicleShot !== null, drawn, this.muzzle, this.barrel) ||
      rigFlashSite(shot.view && e.vehicleShot === null && this.rigLoaded(e), path, this.muzzle, this.barrel)
    // Scope mounted: the arms are removed from the screen, the spray has no more drawn muzzle
    // to be placed at (with no muzzle it would fly to the center of the screen); the shot itself
    // remains.
    if (!site || scopedNoSpray(shot.view, this.ctx.scopeMounted?.() === true)) return
    const color = this.petalInk.copy(tint).lerp(core, PETAL_CORE_MIX).multiplyScalar(k)
    const pool = shot.view ? this.viewPetals : this.petals
    for (const p of flashPetals(this.barrel, k, e.seed, this.burst)) pool.add(this.muzzle, p.rotation, p.size, color)
  }

  /** rigLoaded: the shot's held weapon's 1st-person rig is loaded (`ctx.rigMuzzle`). */
  private rigLoaded(e: ShotFxEntry): boolean {
    const held = this.heldOf(e)
    return this.ctx.rigMuzzle != null && held !== null && this.ctx.rigMuzzle(weaponModelKey(held), SCRATCH_MUZZLE)
  }

  /**
   * pathOf: the shooter's muzzle and the flight's end, computed once per shot: from the held
   * weapon's barrel when the model is there (the Spartan's hand, or a 1st-person hold when
   * `view`: the camera is the shooter), otherwise from the fallback origin. A flight from the
   * barrel is only kept once the models are loaded.
   */
  /** hasPath: whether `pathOf(e, view)` is already settled (answers from a cache, no ray). */
  private hasPath(e: ShotFxEntry, view: boolean): boolean {
    // A fallback already made counts too (a muzzle path still waiting on its model costs no ray).
    return !!(view ? this.fromView : this.fromMuzzle).get(e) || this.paths.has(e)
  }

  private pathOf(e: ShotFxEntry, view: boolean): ShotPath | null {
    const cache = view ? this.fromView : this.fromMuzzle
    const known = cache.get(e)
    if (known) return known
    if (known === undefined) {
      const held = this.heldOf(e)
      // The recoil of the burst's previous shots, at the shot's fractional frame: the bullet leaves from the drawn barrel.
      const recoil = held ? this.recoil.at(e.slot, e.time, held, this.kick) : null
      const path = view
        ? viewPath(this.ctx, e, held, recoil)
        : muzzlePath(this.ctx, e, held, this.probe, { mix: this.poseOf(e), recoil })
      if (path !== undefined) cache.set(e, path)
      if (path) return path
    }
    if (e.vehicleShot && this.vehicles) {
      const known = this.mountPaths.get(e)
      if (known !== undefined) return known
      const path = mountPath(this.ctx, e, this.vehicles)
      // undefined: the chassis' model is not loaded yet, asked again next frame.
      if (path !== undefined) {
        this.mountPaths.set(e, path)
        if (path) return path
      }
    }
    const fallback = this.paths.get(e)
    if (fallback !== undefined) return fallback
    const path = shotPath(this.ctx, e)
    this.paths.set(e, path)
    return path
  }

  /**
   * weaponOf: the weapon whose effects the shot plays: a vehicle weapon's shot is its own weapon's
   * (`VehicleShotSource.weapon`, in the library's shot table since schema 81), never the seated
   * shooter's held foot weapon; any other shot is the held weapon's (`heldOf`).
   */
  /** modelKeyOf: `weaponModelKey` of weapon id `held`, memoized (asked up to four times per shot per frame). */
  private modelKeyOf(held: string | null): string | null {
    if (!held) return null
    let key = this.modelKeys.get(held)
    if (key === undefined) this.modelKeys.set(held, (key = weaponModelKey(held)))
    return key
  }

  private readonly modelKeys = new Map<string, string | null>()
  private weaponOf(e: ShotFxEntry): string | null {
    return e.vehicleShot?.weaponSource === 'vehicle' && e.vehicleShot.weapon ? e.vehicleShot.weapon : this.heldOf(e)
  }

  /** heldOf: the shooter's held weapon (id) at the shot's frame, read once per shot. */
  private heldOf(e: ShotFxEntry): string | null {
    let held = this.held.get(e)
    if (held === undefined) {
      held = heldWeaponAt(this.ctx.doc, e.slot, e.frame, this.ctx.inputs().locale)?.id ?? null
      this.held.set(e, held)
    }
    return held
  }

  /**
   * zoomLevelOf: shot `e`'s shooter's scope level at the shot's frame (0 unzoomed), by the viewer's
   * own level rule (`zoomAt`, the one the HUD and the scope screen use), read once per shot: the
   * game reads its firing effect's scale overrides once, at the effect's creation (`firingScales`).
   */
  private zoomLevelOf(e: ShotFxEntry, xuid: string | null): number {
    let level = this.zoomLevels.get(e)
    if (level === undefined) {
      level = xuid ? zoomAt(this.ctx.doc, xuid, Math.floor(e.frame), null).level : 0
      this.zoomLevels.set(e, level)
    }
    return level
  }

  /** xuidOf: the player of biped slot `slot`, null for a biped with no player. */
  private xuidOf(slot: number): string | null {
    if (!this.slotXuid) this.slotXuid = new Map(this.ctx.doc.tracks.map((t) => [t.slot, t.xuid ?? null]))
    return this.slotXuid.get(slot) ?? null
  }

  /** poseOf: the shooter's clips at the shot's frame (`motion3d`), null for a biped with no player. */
  private poseOf(e: ShotFxEntry): ClipMix | null {
    const xuid = this.xuidOf(e.slot)
    return xuid ? this.motion.at(xuid, e.frame, false, this.mix) : null
  }
}

/** shotPath: the fallback flight, from `MUZZLE_HEIGHT` above the shooter's feet (no model, vehicle). */
function shotPath(ctx: ActionContext, e: ShotFxEntry): ShotPath | null {
  const s = ctx.slotState(e.slot, e.frame)
  // The shooter's height; failing that (a vehicle shot, an onboard biped), the ground under the shot.
  const feet = s ? s.z - ctx.originAboveFloor : ctx.ground.floorY(e.x, e.y, null)
  if (feet === null) return null
  const [x, , z] = toThree(e.x, e.y, 0)
  const from = new THREE.Vector3(x, feet + MUZZLE_HEIGHT, z)
  const heading = e.h ?? null
  if (heading === null) return { from, to: null, hit: false, length: 0 }
  const dir = new THREE.Vector3(...aimDirThree(heading, s?.p ?? 0))
  return flight(ctx, from.addScaledVector(dir, MUZZLE_FORWARD), dir)
}

/**
 * mountPath: a vehicle shot's flight from its chassis' weapon marker (`vehicleMuzzle3d`): a fixed
 * gun's muzzle along the chassis heading, a turret's pivot plus its barrel reach along its
 * shooter's aim (no aim: the flash at the pivot, no flight). null: the shot is a player's weapon
 * fired from a seat, or its vehicle's model carries no marker (the fallback flight then); undefined:
 * the model is not loaded yet.
 */
function mountPath(ctx: ActionContext, e: ShotFxEntry, vehicles: VehicleMuzzles): ShotPath | null | undefined {
  const v = e.vehicleShot
  const mount = v ? vehicleShotMount(v) : null
  if (!v || !mount || v.vehicle === undefined) return null
  const from = new THREE.Vector3()
  const placed = vehicles.muzzleAt(v.vehicle, e.frame, mount.markers, e.index ?? e.seed, from)
  if (placed !== 'placed') return placed === 'loading' ? undefined : null
  if (mount.headingDeg === null) return { from, to: null, hit: false, length: 0, mounted: true }
  const s = ctx.slotState(e.slot, e.frame)
  const dir = new THREE.Vector3(...aimDirThree(mount.headingDeg, s?.p ?? 0))
  if (mount.reach > 0) from.addScaledVector(dir, mount.reach * vehicleSize3d(v.family).length)
  return { ...flight(ctx, from, dir), mounted: true }
}

/**
 * muzzlePath: the flight from the muzzle of the weapon model the shooter's Spartan holds at
 * the shot's frame (`MuzzleProbe`). null: this shot has none (a vehicle shot, no heading, no
 * weapon in hand, a biped with no position); undefined: the Spartan or the model is not
 * loaded yet.
 */
function muzzlePath(
  ctx: ActionContext,
  e: ShotFxEntry,
  held: string | null,
  probe: MuzzleProbe,
  shooter: { mix: ClipMix | null; recoil: Recoil | null },
): ShotPath | null | undefined {
  const s = ctx.slotState(e.slot, e.frame)
  if (e.vehicleShot || e.h === null || !s || !held) return null
  const spartan = ctx.spartanModel()
  const weapon = ctx.weaponModel(held)
  if (!spartan || !weapon) return undefined
  const [x, , z] = toThree(s.x, s.y, 0)
  const feet = new THREE.Vector3(x, s.z - ctx.originAboveFloor, z)
  const from = probe.at(spartan, weapon, feet, { h: e.h, p: s.p, ...shooter }, new THREE.Vector3())
  return from ? flight(ctx, from, new THREE.Vector3(...aimDirThree(e.h, s.p))) : null
}

/**
 * viewPath: the flight from the muzzle of the weapon held in 1st person, the shooter's eye at
 * the shot's frame. When the arms + weapon rig is loaded for the held weapon
 * (`ctx.rigMuzzle`), the muzzle is the rig's own (camera frame, placed as `placer` places it)
 * rotated into the shot's aim: the animated weapon draws its own recoil, so the muzzle is no
 * longer offset for it. With no rig loaded, the muzzle is the static model's (`viewMuzzle`),
 * moved by recoil `recoil` as the view draws it. null: this shot has none; undefined: the
 * model (or the rig) is not loaded yet.
 */
function viewPath(ctx: ActionContext, e: ShotFxEntry, held: string | null, recoil: Recoil | null): ShotPath | null | undefined {
  const s = ctx.slotState(e.slot, e.frame)
  if (e.vehicleShot || e.h === null || !s || !held) return null
  const key = weaponModelKey(held)
  const [x, , z] = toThree(s.x, s.y, 0)
  const eye = new THREE.Vector3(x, s.z - ctx.originAboveFloor + EYE_HEIGHT - s.dropOeil, z)
  const dir = new THREE.Vector3(...aimDirThree(e.h, s.p))
  if (ctx.rigMuzzle) {
    // The rig answers for the held weapon: its muzzle (scratch buffer), in the shot's aim.
    // Recoil ignored: the rig's firing animation moves the weapon itself, the spray leaves
    // from the muzzle at rest.
    if (ctx.rigMuzzle(key, SCRATCH_MUZZLE)) return flight(ctx, aimedView(eye, dir, SCRATCH_MUZZLE, SCRATCH_VIEW).clone(), dir)
    // The rig is not loaded for this weapon (or it has no rig): the static model is drawn.
  }
  const weapon = ctx.weaponModel(held)
  if (!weapon) return undefined
  const local = recoil ? recoilPoint(muzzleOfModel(weapon), recoil, new THREE.Vector3()) : muzzleOfModel(weapon)
  const from = viewMuzzle(eye, dir, viewGripOf(key), local, new THREE.Vector3())
  return flight(ctx, from, dir)
}

/**
 * aimedView: a point in CAMERA frame (x right, y up, -z forward) rotated into the shot's aim
 * (forward = `dir`, up = world +Y) and placed from eye `eye`. `out` is filled.
 */
function aimedView(eye: THREE.Vector3, dir: THREE.Vector3, point: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  // The frame of a camera at `eye` looking along `dir`: its -Z forward, its +X right.
  VIEW_M.lookAt(eye, SCRATCH_TARGET.copy(eye).add(dir), VIEW_UP)
  VIEW_Q.setFromRotationMatrix(VIEW_M)
  return out.copy(point).applyQuaternion(VIEW_Q).add(eye)
}

/** flight: a bullet's flight starting from `from` along `dir`, to the first wall or to range. */
function flight(ctx: ActionContext, from: THREE.Vector3, dir: THREE.Vector3): ShotPath {
  const hit = ctx.ground.hit(from, dir, TRACER_RANGE)
  const to = hit ? hit.clone() : from.clone().addScaledVector(dir, TRACER_RANGE)
  return { from, to, hit: hit !== null, length: from.distanceTo(to) }
}
