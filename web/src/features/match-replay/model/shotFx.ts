// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shotFx.ts — WHAT IS KNOWN ABOUT A SHOT BEFORE DRAWING IT: where, when, what shape,
 * what tint, and in which direction the shooter WAS LOOKING.
 *
 * SHOTS FROM A VEHICLE (2026-09-03): `doc.shots[i].v` marks a shot fired from the vehicle of this
 * slot (same key as `VehicleTrack.slot`) — `x`/`y` then hold the INTERPOLATED POSITION OF THE
 * VEHICLE (center), not that of a shooter (the biped no longer replicates once boarded,
 * `document.go`). This module resolves HERE, once, what DEPENDS ONLY ON THE FILM (the
 * carrying vehicle and its heading at the instant of the shot, `vehicleChassisHeadingAt`) and the mount of the weapon
 * (`vehicleWeaponMountOf`, registry of the title published in the document, schema 69); what depends
 * on the LOADED SPRITE (its size, hence the
 * real on-screen offset) stays at the draw (`drawShotsLayer`), which alone knows `sizeOf` — same
 * precompute/canvas split as the rest of the file.
 *
 * THE MEASUREMENT THAT UNLOCKED THIS LAYER (2026-08-15). The render oriented a shot by the field
 * `h` of the SHOT EVENT: present on 90 shots out of 483 of the witness film (18.6%), 16.1%
 * on the 23 local artifacts. Hence the impression of no effect. Yet the LOOK heading
 * lives IN THE TRAJECTORIES TOO — it is what already feeds the « Aim » layer — and it
 * is known continuously. By re-reading it at the instant of the shot (same `heldReading`, same window
 * of hold as the cone), coverage goes to **483/483 on the witness (100%)** and
 * **99.1% on the corpus**; the median age of the reading is 0 ms, and 94.4% of the readings
 * have less than 200 ms.
 *
 * WHY THE GAZE ALONE, AND NOT THE `h` OF THE EVENT WHEN IT IS THERE. Because the two
 * say the same thing: on the 2,866 shots that carry BOTH, the median gap is
 * 0.3° and 84.4% are under 5°. A single rule is therefore better than two, and it is the one that
 * covers everything.
 *
 * MELEE DOES NOT ENTER: a hammer blow is not a shot, it has no muzzle flash
 * (rule established at lot 3.2, and the Csstat reference excludes melee explicitly). Measurement:
 * 0 shot events of family `melee` on the 17,904 of the corpus — the rule costs nothing,
 * but without it a film carrying one would display a false flash.
 *
 * No React, no canvas: pure logic, tested (shotFx.test.ts).
 */
import { fxTintOf, type FxTint } from '../layers/fxInk'
import { familyOf, type ShotFamily } from '../layers/shotEffects'
import { frameToMs, heldReading, trackWindow } from '../../../lib/replay/replayLogic'
import { changedIndexes, touchedCount } from '../../../lib/replay/docChange'
import type { DocChange } from '../../../lib/replay/docChange'
import type { ReplayDocumentReady, ReplayVehicleTrackReady } from '../../../lib/replay/replayNormalize'
import { vehicleChassisHeadingAt, vehicleShooterAimAt } from './vehiclesAim'
import { vehicleShotStyleOf, vehicleWeaponMountOf } from './vehicleWeaponRegistry'
import type { VehicleWeaponMount } from './vehicleWeaponMounts'
import { vehicleSpriteFamily } from './vehiclesLayer'
import { buildLivesBySlot, lifeOfSlotAt } from './livesPosition'
import { fireBurstShots } from './fireBursts'
import { releasesCharge } from './weaponCharge'

/**
 * VehicleShotSource — WHAT IS NEEDED, IN ADDITION TO THE CENTER, TO PLACE THE EFFECT AT THE RIGHT MOUNT
 * (`vehicleWeaponMounts.vehicleShotPlacement`, called at the draw once the sprite is loaded).
 * `null` on `ShotFxEntry.vehicleShot` = shot on foot, OR vehicle shot whose weapon has no
 * known mount (`vehicleWeaponMountOf` returns `null`): the fallback then stays at the center of
 * the vehicle, exactly the behavior before this file.
 */
export interface VehicleShotSource {
  /**
   * The mount of the weapon on the chassis, or `null` when the registry of the document does not carry it
   * (weapon absent from the registry, or entry without mount), OR when the weapon is not a vehicle
   * weapon at all (`weaponSource: 'player'`).
   * `null` NO LONGER makes the source lost: the flash stays at the CENTER of the vehicle, but it keeps its
   * DIRECTION (cf. `vehicleShotPlacement`).
   */
  mount: VehicleWeaponMount | null
  /**
   * WHAT FIRED, AND IT IS THE KEY OF THE DIRECTION RULE (lot 5.8.5): a VEHICLE weapon is
   * solidary of the chassis (its heading is therefore a legitimate fallback), a PLAYER weapon fired from a
   * seat is NOT — the passenger aims where it wants, and lending it the heading of the vehicle would be an
   * invention (rule of lot 5.2a.5, which SURVIVES). The only direction it accepts is the AIM
   * MEASURED of its shooter.
   *
   * THE DISCRIMINATOR IS THE WEAPON REGISTRY, as for the sound: a weapon absent from
   * `weaponLabels` is a vehicle weapon.
   */
  weaponSource: 'vehicle' | 'player'
  /**
   * The vehicle weapon's id (`Shot.w`) when `weaponSource` is `vehicle`: the shot's effects are that
   * weapon's (the library's shot table, schema 81), never the seated shooter's held foot weapon.
   */
  weapon?: string
  /** Family of the carrying vehicle (key of `sizeOf`/`spriteOf`, cf. `VehicleStyle`). */
  family: string | undefined
  /** The carrying vehicle's slot (`Shot.v`, `VehicleTrack.slot`): the 3D view reads its chassis' markers. */
  vehicle?: number
  /**
   * WORLD heading of the vehicle at the instant of the shot — the one to which the CHASSIS IS DRAWN
   * (`vehicleChassisHeadingAt`), degrees, convention `Point.h`. It is the same as the sprite, and it
   * is not a detail: the weapon mount is an anchor in the LOCAL frame of the sprite, so a
   * flash placed at another heading would come out of the chassis it is supposed to leave.
   */
  headingDeg: number
  /**
   * AIM MEASURED of THE ONE WHO FIRED, world degrees, or `null` lacking a reading in force
   * (`vehicleShooterAimAt`, paired by SLOT — cf. its header for the negative of lot 5.5.1 that
   * makes this value necessary). It orients ONLY the mounts of class `tourelle`: the
   * chassis, for its part, keeps its own heading.
   */
  shooterHeadingDeg: number | null
}

/** A shot ready to draw: WORLD coordinates, the conversion to pixels depends on the framing. */
export interface ShotFxEntry {
  /** Frame of the shot on the grid of the replay (pose readings: gaze, weapon in hand, position). */
  frame: number
  /**
   * FRACTIONAL frame of the shot: `frame` + the intra-frame offset of the document (`o`, ms) reduced to the grid
   * step. It is this one that places the shot in the time of the scene (flight, flash, recoil, animation);
   * shots of the same frame are separated there at the order of the film.
   */
  time: number
  /** Location of the biped shooter (the 3D view re-reads there its height and the yaw of its aim). */
  slot: number
  x: number
  y: number
  /**
   * GAZE heading of the shooter at this instant, in world degrees. null = no reading in the
   * hold window: the flash will be a round puff, never an invented direction.
   */
  h: number | null
  fam: ShotFamily
  tint: FxTint
  /** Stable seed: two readings of the same instant give back the same shape. */
  seed: number
  /** Shot of a VEHICLE WEAPON; `null` for a shot on foot or a player weapon. */
  vehicleShot: VehicleShotSource | null
  /** The shot's index in `doc.shots` (the ledger's `shot/<i>`); absent for a full-auto blow (`fireBursts`). */
  index?: number
  /** The shot is a held charge's release (`weaponCharge.releasesCharge`); absent/false for a normal shot. */
  charged?: boolean
  /** The shot left the weapon's second barrel (`ReplayShot.secondBarrel`): the Heatwave's upright spread, the Hydra's missile. */
  secondBarrel?: boolean
}

/**
 * buildShotFx precomputes the drawable shots of a document — positions, families, tints
 * and gazes resolved ONCE at load (pattern `buildKillFx`). During the reading, only
 * the passage world -> pixels remains.
 *
 * `aimHoldFrames` is the hold window of the gaze, in frames: the SAME one as that of the
 * aim cone, because it is the same reading. Beyond it, one no longer knows where the player
 * was looking, and an expired direction would affirm what one does not know.
 *
 * `seatedAtSlot`: the rule of the piece (`SlotIdentity.seatedAtSlot`). A shot fired by a player who no
 * longer holds a card at this instant — a raised bot — anchors on no piece: it is not
 * drawn. The shot stays in the film and in the counts; only the flash of the map goes out.
 */
export function buildShotFx(
  doc: ReplayDocumentReady,
  aimHoldFrames: number,
  seatedAtSlot?: (slot: number, ownerFrame: number, frame: number) => boolean,
): ShotFxEntry[] {
  // THE BLOWS OF THE FULL-AUTO FIRE (schema 71) enter as shots: same flash, same mount, same
  // gaze — they differ only by their source, simulated at the cadence of the tag (`fireBursts.ts`).
  const tirs = [...doc.shots, ...fireBurstShots(doc)]
  if (tirs.length === 0) return []
  // ONE TRACK = ONE LIFE, and the biped slot is re-allocated at each respawn: one
  // therefore groups by slot, then keeps the life THAT COVERS the instant of the shot. Taking the
  // first one that comes would read the gaze of another life of the same player.
  const bySlot = buildLivesBySlot(doc.tracks)
  const out: ShotFxEntry[] = []
  const published = doc.shots.length
  for (let i = 0; i < tirs.length; i++) {
    const s = tirs[i]
    if (seatedAtSlot && !seatedAtSlot(s.slot, s.t, s.t)) continue
    const e = shotFxEntryOf(doc, bySlot, s, i < published ? i : undefined, aimHoldFrames)
    if (e) out.push(e)
  }
  return out
}

type ShotLike = ReplayDocumentReady['shots'][number] | ReturnType<typeof fireBurstShots>[number]

/** shotFxEntryOf — one shot's drawable entry, or null when it is not drawn (see `buildShotFx`). */
function shotFxEntryOf(
  doc: ReplayDocumentReady,
  bySlot: ReturnType<typeof buildLivesBySlot>,
  s: ShotLike,
  index: number | undefined,
  aimHoldFrames: number,
): ShotFxEntry | null {
  // A shot the decoder could not place (`ps: 'none'`, x and y are 0) stays in the counts and the
  // ledger; drawing it would put a flash at the world origin.
  if ('ps' in s && s.ps === 'none') return null
  const label = s.w ? doc.weaponLabels?.[s.w] : undefined
  // TWO JOINS, IN THIS ORDER — the SAME one as that of the sound (`shotSoundStem`): the registry
  // of PLAYER weapons first, then the VEHICLE WEAPON REGISTRY of the document (schema 69,
  // which replaces the client table of lot 5.8.2). Without the second, 68% of the vehicle shots of
  // `4f77afc1` fell on the family `plain` and the tint `neutral` — a pale gray halo
  // centered on a sprite, which is not read as a shot.
  const style = label ? null : vehicleShotStyleOf(doc, s.w)
  const fam = familyOf(label?.fx ?? style?.fx)
  if (fam === 'melee') return null
  const track = lifeOfSlotAt(bySlot, s.slot, s.t)
  const read = track ? heldReading(track.points, s.t, (p) => p.h, aimHoldFrames) : null
  return {
    frame: s.t,
    time: s.t + (s.o ?? 0) / frameToMs(1, doc),
    slot: s.slot,
    x: s.x,
    y: s.y,
    h: read ? read.value : null,
    fam,
    tint: fxTintOf(label?.tint ?? style?.tint),
    seed: s.t + s.slot,
    vehicleShot: vehicleShotSourceOf(doc, s, s.t),
    ...(index !== undefined ? { index } : {}),
    ...(releasesCharge(doc, s) ? { charged: true } : {}),
    ...('secondBarrel' in s && s.secondBarrel ? { secondBarrel: true } : {}),
  }
}

/** What `buildShotFxLive` keeps between two documents of one live match. */
export interface ShotFxLiveState {
  doc: ReplayDocumentReady
  aimHoldFrames: number
  /** One entry per published shot (`doc.shots[i]`), null when that shot is not drawn. */
  perShot: (ShotFxEntry | null)[]
  /** The full-auto blows' entries, in `fireBurstShots` order. */
  bursts: ShotFxEntry[]
  /** The answer: exactly `buildShotFx(doc, aimHoldFrames)`. */
  entries: ShotFxEntry[]
}

/**
 * buildShotFxLive — `buildShotFx` for a document that grows (a live match): from the previous
 * state, only the shots a change can move are read again, and the answer equals the whole build
 * (shotFx.test.ts checks it). A shot is read again when:
 * - it is new or replaced in `doc.shots`;
 * - its slot is a touched track's (replaced or appended, old or new version) and its frame falls in
 *   that track's window (a shot's life is the first life of its slot alive at its frame, and its
 *   gaze reads only that life's points);
 * - it rides a vehicle (`v`) whose episode, or a gun carried by it, changed.
 * WHOLE (the reason each time): no previous state, another document's state, another hold window
 * or frame interval (every `time` and gaze moves), a changed weapon or vehicle weapon registry
 * (every shot's family, tint and mount), a shrunk array (no index to patch). The full-auto blows
 * (`fireBurstShots`, vehicle continuous fire only) are re-placed whole when bursts, tracks or
 * vehicles changed and the match has any: their position reads the carrier index of the whole
 * document (`buildCarrierPosAt`); a match without them costs nothing there.
 */
export function buildShotFxLive(
  prev: ShotFxLiveState | null,
  doc: ReplayDocumentReady,
  aimHoldFrames: number,
  change: DocChange | null,
): ShotFxLiveState {
  const whole = (): ShotFxLiveState => wholeShotFxState(doc, aimHoldFrames)
  if (!prev || prev.doc === doc) return prev && prev.aimHoldFrames === aimHoldFrames ? prev : whole()
  const p = prev.doc
  if (
    prev.aimHoldFrames !== aimHoldFrames ||
    p.matchId !== doc.matchId ||
    p.frameIntervalMs !== doc.frameIntervalMs ||
    p.weaponLabels !== doc.weaponLabels ||
    p.vehicleWeapons !== doc.vehicleWeapons
  ) {
    return whole()
  }
  const shots = changedIndexes(p.shots, doc.shots, change?.arrays.shots)
  const tracks = changedIndexes(p.tracks, doc.tracks, change?.arrays.tracks)
  const vehicles = changedIndexes(p.vehicles, doc.vehicles, change?.arrays.vehicles)
  const burstsChanged = changedIndexes(p.bursts, doc.bursts, change?.arrays.bursts)
  if (!shots || !tracks || !vehicles || !burstsChanged) return whole()

  // The touched lives' windows, per slot (old and new version of each replaced track).
  const windows = new Map<number, [number, number][]>()
  const addWindow = (t: ReplayDocumentReady['tracks'][number] | undefined): void => {
    if (!t) return
    const w = trackWindow(t)
    const list = windows.get(t.slot)
    if (list) list.push([w.start, w.end])
    else windows.set(t.slot, [[w.start, w.end]])
  }
  for (const i of tracks.replaced) {
    addWindow(p.tracks[i])
    addWindow(doc.tracks[i])
  }
  for (let i = tracks.appendedFrom; i < doc.tracks.length; i++) addWindow(doc.tracks[i])

  // The vehicle keys whose shots read a changed episode: the episode's own slot and, for a gun,
  // its carrier's (`aimOnMountedGun`).
  const vehicleKeys = new Set<number>()
  const addVehicle = (v: ReplayVehicleTrackReady | undefined): void => {
    if (!v) return
    vehicleKeys.add(v.slot)
    if (v.carrier) vehicleKeys.add(v.carrier.slot)
  }
  for (const i of vehicles.replaced) {
    addVehicle(p.vehicles[i])
    addVehicle(doc.vehicles[i])
  }
  for (let i = vehicles.appendedFrom; i < doc.vehicles.length; i++) addVehicle(doc.vehicles[i])

  const bySlot = buildLivesBySlotOf(doc)
  const perShot = prev.perShot.slice()
  const read = (i: number): void => {
    perShot[i] = shotFxEntryOf(doc, bySlot(), doc.shots[i], i, aimHoldFrames)
  }
  for (const i of shots.replaced) read(i)
  for (let i = shots.appendedFrom; i < doc.shots.length; i++) read(i)
  if (windows.size > 0 || vehicleKeys.size > 0) {
    const fresh = new Set(shots.replaced)
    for (let i = 0; i < shots.appendedFrom; i++) {
      if (fresh.has(i)) continue
      const s = doc.shots[i]
      const inWindow = windows.get(s.slot)?.some(([a, b]) => s.t >= a && s.t <= b) ?? false
      if (inWindow || (s.v !== undefined && vehicleKeys.has(s.v))) read(i)
    }
  }
  const burstsMoved =
    doc.bursts.length > 0 &&
    (touchedCount(burstsChanged, doc.bursts.length) > 0 || windows.size > 0 || vehicleKeys.size > 0)
  const bursts = burstsMoved ? burstEntries(doc, bySlot(), aimHoldFrames) : doc.bursts.length > 0 ? prev.bursts : []
  return { doc, aimHoldFrames, perShot, bursts, entries: joinEntries(perShot, bursts) }
}

/** The whole build, kept as a live state. */
function wholeShotFxState(doc: ReplayDocumentReady, aimHoldFrames: number): ShotFxLiveState {
  const bySlot = buildLivesBySlot(doc.tracks)
  const perShot = doc.shots.map((s, i) => shotFxEntryOf(doc, bySlot, s, i, aimHoldFrames))
  const bursts = doc.bursts.length > 0 ? burstEntries(doc, bySlot, aimHoldFrames) : []
  return { doc, aimHoldFrames, perShot, bursts, entries: joinEntries(perShot, bursts) }
}

function burstEntries(
  doc: ReplayDocumentReady,
  bySlot: ReturnType<typeof buildLivesBySlot>,
  aimHoldFrames: number,
): ShotFxEntry[] {
  const out: ShotFxEntry[] = []
  for (const s of fireBurstShots(doc)) {
    const e = shotFxEntryOf(doc, bySlot, s, undefined, aimHoldFrames)
    if (e) out.push(e)
  }
  return out
}

function joinEntries(perShot: readonly (ShotFxEntry | null)[], bursts: readonly ShotFxEntry[]): ShotFxEntry[] {
  const out: ShotFxEntry[] = []
  for (const e of perShot) if (e) out.push(e)
  for (const e of bursts) out.push(e)
  return out
}

/**
 * The lives by slot, built once and only when a shot is read again (an update that moved no shot
 * builds none).
 */
function buildLivesBySlotOf(doc: ReplayDocumentReady): () => ReturnType<typeof buildLivesBySlot> {
  let built: ReturnType<typeof buildLivesBySlot> | null = null
  return () => (built ??= buildLivesBySlot(doc.tracks))
}

/**
 * vehicleShotSourceOf — RESOLVES ONCE what the render will need to know about a shot from
 * a vehicle: the carrying vehicle (by `v`, SAME key as `VehicleTrack.slot`), the mount of
 * the weapon (by `w`) when it is documented, and the heading of the vehicle at the instant `t`.
 *
 * # WHY AN UNKNOWN MOUNT NO LONGER MAKES THE SOURCE LOST (2026-09-20)
 *
 * THE MEASURED DEFAULT, and it alone explains the user observation of 2026-09-19 (« still
 * no shot effects for the vehicles »). The GAZE heading of a shot comes from the trajectory
 * of the BIPED (`heldReading` below) — yet a BOARDED biped NO LONGER REPLICATES. Measurement of
 * 2026-09-20 on four baked documents: on the shots that carry `v`, the gaze heading is
 * readable for **1 out of 241** (`4f77afc1`), 3 out of 241 (`5676a9ba`), 0 out of 47 (`c259789d`) and
 * 0 out of 15 (`8a485699`). Without heading, `drawMuzzleFlash` falls on the ROUND PUFF — without
 * direction, centered on the chassis, and in the tint `neutral` (68% of these shots carry a
 * weapon absent from `weaponLabels`, therefore without family nor tint). A pale gray halo centered on the
 * sprite is not read as a shot: it is what the user was not seeing.
 *
 * WHAT THE FILM GIVES, FOR ITS PART, FOR 100% OF THESE SHOTS: THE HEADING OF THE VEHICLE. Keeping the source even
 * without mount therefore gives back a direction to the flash, and `vehicleShotPlacement` translates it.
 *
 * THE GUARD IS THE WEAPON REGISTRY, and it is the SAME discriminator as the sound
 * (`shotSoundStem`: « their identifiers are ABSENT from `weaponLabels` »).
 *
 * # A PLAYER WEAPON FIRED FROM A SEAT KEEPS THE SOURCE SINCE LOT 5.8.5, AND FOR ITS AIM
 *
 * THE NEGATIVE THAT WAS SETTING IT ASIDE HAS FALLEN, and it is lot 5.5.2 that made it fall. 5.2a.5 was
 * leaving them on their own GAZE heading — the rule was correct (the passenger aims where it wants) but
 * this heading comes from the trajectory of the BIPED, which no longer replicates once boarded: it is
 * readable for **1 shot out of 241** (`4f77afc1`). Measurement of the population: **76 shots out of 241**
 * (D2 of lot 5.5).
 *
 * WHAT 5.5.2 ESTABLISHED: the aim of the EPISODE OF THE SHOOTER, paired by SLOT, is ITS OWN
 * GAZE — not that of another. The objection that was freezing this case (« passing off a measurement of another
 * as an approximation of oneself ») therefore does not apply there, and the user ruled it on
 * 2026-09-21: « for a NON-driver occupant, the orientation of their passenger weapon is their
 * AIM, their regular gaze like on foot ».
 *
 * THE RULE OF 5.2a.5 SURVIVES ENTIRE: this weapon NEVER takes the heading of the chassis. Without reading
 * of aim in force, the source is not even created — the shot then falls back to its own
 * gaze, exactly as before this lot (`h`), and on the round puff as a fallback.
 */
function vehicleShotSourceOf(
  doc: ReplayDocumentReady,
  shot: { v?: number; w?: string; slot: number },
  t: number,
): VehicleShotSource | null {
  if (shot.v === undefined) return null
  const track = doc.vehicles.find((v) => v.slot === shot.v)
  if (!track) return null
  const mount = vehicleWeaponMountOf(doc, shot.w)
  // VEHICLE WEAPON = absent from the player weapon registry (cf. the header of this function).
  const vehicleWeapon = shot.w !== undefined && doc.weaponLabels?.[shot.w] === undefined
  // THE SLOT OF THE SHOOTER, NOT THEIR SEAT (lot 5.5): it is the only key that designates the occupant who
  // fired, and it holds for the passenger gunner of the Warthog as for the driver gunner
  // of the Scorpion — as for the passenger who fires their own weapon.
  const shooterAim =
    vehicleShooterAimAt(track, shot.slot, t) ?? aimOnMountedGun(doc, track, shot.slot, t)
  // A PLAYER WEAPON ENTERS ONLY IF ITS AIM IS READ: without it, the source would bring nothing
  // and the shot would lose its own gaze (`h`), which is sometimes readable.
  if (!mount && !vehicleWeapon && shooterAim === null) return null
  return {
    mount,
    weaponSource: vehicleWeapon ? 'vehicle' : 'player',
    ...(vehicleWeapon && shot.w !== undefined ? { weapon: shot.w } : {}),
    // THE SPRITE DRAWN, variant included (schema 69): it is on ITS dimensions that the anchor is read.
    family: vehicleSpriteFamily(track),
    vehicle: shot.v,
    headingDeg: vehicleChassisHeadingAt(track, t),
    shooterHeadingDeg: shooterAim,
  }
}

/**
 * viseeSurUnePiecePortee — THE AIM OF THE SHOOTER WHEN THEIR EPISODE STAYED ON A MOUNTED GUN of
 * the vehicle that carries the shot (schema 69, adverse review of lot M4a, F1).
 *
 * The server places a turret shot on the CARRIER (`v` = the chassis) as soon as the gun has a
 * `carrier`, but it only moves the episode of the gunner onto that carrier if it can: an
 * episode outside the window of the carrier, an occupant already aboard, or a fallback episode whose
 * boarding is not seen near the carrier (2026-09-24) leaves it on the gun. Searching the aim on the sole carrier lost it then — measurement
 * of 2026-09-24: 174 shots out of 276 lost their aim read, and the mount `turret` fell back on
 * the round puff. The gun belongs to the carrier by `carrier {slot, gen}`: its episode IS
 * the episode of the shooter, paired by SLOT as everywhere else.
 */
function aimOnMountedGun(
  doc: ReplayDocumentReady,
  carrier: ReplayVehicleTrackReady,
  shooterSlot: number,
  t: number,
): number | null {
  for (const gun of doc.vehicles) {
    if (gun.carrier?.slot !== carrier.slot || gun.carrier.gen !== carrier.gen) continue
    const aim = vehicleShooterAimAt(gun, shooterSlot, t)
    if (aim !== null) return aim
  }
  return null
}
