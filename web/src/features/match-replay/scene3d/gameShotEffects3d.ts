// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * gameShotEffects3d.ts — A SHOT AS THE GAME DRAWS IT, from the weapon library's `shot_effects`
 * (`internal/weapons/shot_effects.go`): the effect the weapon's barrel plays when it fires, the
 * effects its projectile carries in flight, and the effect it plays where it hits, each simulated
 * and drawn with the game's own particle systems (`weaponIdleEffects3dModel.simulateOnce`,
 * `particleDraw3d`), as the held weapons' idle effects are. Today the Shock Rifle's, under the camera
 * script's `shockLook: 'game'` (`Shots3dLayer.drawShock`).
 *
 * READ FROM THE TAGS (the Shock Rifle, measured 2026-11-20):
 * - firing effect 136580d8 at the weapon's markers primary_trigger (ee18be86, three instances),
 *   55990be4 and af9ed4c5: muzzle sprites, the barrel's shell mesh and its cylinder arcs, each event
 *   0.2 or 0.5 s, first- and third-person events apart;
 * - the projectile flies at its initial velocity (5000 u/s, its final velocity the same) up to its
 *   maximum range (500 u); the flight effect 9f69be2d rides it, at its `root`: an electric plume
 *   sprite parallel to the flight (billboard 2), sparks and a glow, all local to the projectile;
 * - the barrel fires a pull of three shots at 60 a second, one projectile each, no error angle
 *   (`shotsPerFire`, `roundsPerSecond`): the shots layer draws each round (`shockBurst3d`), and a
 *   round that hit a player lands on them (`GameShot.target`, `shockBurstTargets3d`);
 * - the impact effect 3b3d55b3 (the projectile's material effects' `default_material`) where it hits,
 *   at the surface: its `core` (1.3 s) and `surface` (1.75 s) events, at the locations `normal`,
 *   `forward` and `reflection`.
 *
 * FILLS, not read (each marked where it is used):
 * - the effects play once from the instant the shot leaves (firing), the projectile's arrival
 *   (impact): nothing re-plays a shot's effects;
 * - the flight effect stays at the projectile, then at the point it hit, until its death delay
 *   (0.1 s) after the projectile is gone;
 * - an impact location's frame: X along the surface normal (`normal`), the flight (`forward`) or the
 *   flight reflected off the surface (`reflection`); its Y the world up made perpendicular;
 * - the camera distance input is the effect's curve over its normalized camera range (`cameraInput`);
 * - a firing system in world space is drawn in the weapon's frame (it lives 0.5 s at most);
 * - a hit is the scenery's (the film does not say what a shot hit), with no surface material: the
 *   default material's effect plays on every surface.
 *
 * NOT DRAWN (the view lacks their readers): the firing effect's distortion particle (shader
 * 7e36462d), the impact effect's particle 31ad75ac (shader ece67da0), lens
 * flares, beam generators whose shader is not traced (`BEAM_TRACED`; the Shock Rifle's and the Sentinel
 * Beam's firing beams draw, `firingBeams`, as does the translocator tether, drawTranslocatorTether), shield generators and decals, the projectile's sound, and the chain lightning
 * the projectile's submunition draws to a nearby enemy (b76936d8: its target is not in the film).
 *
 * GPU PARTICLE GENERATORS (`particleGenerators3d`, the effects' `generators`) play with their
 * effect, from their event's delay, each once a shot (a grenade's flight ones for as long as it
 * flies). INFERRED, as the Library's page anchors them (the generator part's own location is not
 * read): a firing effect's at its first system's first marker, else the barrel's primary trigger;
 * a flight effect's at the projectile; an impact's or a detonation's at its first system's
 * location frame (the surface normal frame without a system).
 */
import * as THREE from 'three'

import type { ShotFxEntry } from '../model/shotFx'
import type { ActionContext } from './actionScene3d'
import { costEnd, costRow, costStart, type CostRow } from './effectCost3d'
import { billHalfOf, effectDebugArmed, effectSystemHidden, generatorRow, noteOnceEffect, noteSystemTotals, registerEffectDebug, systemRow, type EffectDebugSystem } from './effectDebug3d'
import { parseBodyMarkerMap, parseHeldTables, type BodyMarker } from './heldEquipment3d'
import { IndexField, type FetchJson } from './indexField3d'
import { blendIsAdditive, EffectFiles, isMeshMode, meshAxisRule, nearFarOf, ParticlePools } from './particleDraw3d'
// A cycle (levelEffects3d imports cameraInput from here): only functions, called after both load.
import { emitterFrame, emitterTurn, type EmitterTurn } from './levelEffects3d'
import { GEN_PLAY_MAX, generatorSeconds, genSeed, GeneratorPools, type GeneratorEntry, type GenPlayOptions } from './particleGenerators3d'
import { carriedPath, Trails, type EmitterPath } from './trailGenerators3d'
import { Contrails } from './contrailGenerators3d'
import type { ContrailEntry } from './contrailGenerators3d'
import { LitGenerators, type LitEntry } from './litGenerators3d'
import { BEAM_TRACED, Beams, type BeamEntry } from './beamGenerators3d'
import { hasShownLights, lightAge, lightAt, lightSeed, type ShotLight } from './shotLights3d'
import { LevelLensFlares3d, particleCastOccluded } from './levelLensFlares3d'
import { parsePadFlare, type FlareOccluded, type PadFlare } from './padGlow3d'
import { cameraFadeFactor } from './clusteredLights'
import { decalAlpha, decalSeconds, decalSide, decalUnit, EffectDecals, type ShotDecal } from './effectDecals3d'
import { ShotTracers, tracerLifespan, type ShotTracer } from './shotTracers3d'
import { flightDistance, flightSeconds, type ProjectileFlight } from './shotFlight3d'
import { boltAt, type BoltPath } from './spreadShots3d'
import { setActivateCamoParts, type CamoPart } from './equip3d'
import { FrameGroundProbe } from './groundProbe3d'
import {
  attachedScales,
  type AttachedScales,
  CAMERA_FIRST_PERSON,
  CAMERA_THIRD_PERSON,
  fedScale,
  functionValue,
  oneShotSeconds,
  onceDone,
  propertyAt,
  SHAPE_DEBRIS,
  simulateOnce,
  simulateSystem,
  systemShown,
  cameraModeShown,
  type EffectInputs,
  type IdleFunction,
  type IdleSystem,
  type LiveParticle,
  type ParticleFunction,
  withRenderedSystems,
} from './weaponIdleEffects3dModel'


/** One effect a shot plays (`weapons.ShotEffect`). */
export interface ShotEffect {
  effect: string
  /** The camera distance range the effect is drawn over (world units). */
  cameraRange: [number, number]
  /** Its camera distance curve over the normalized range (`cameraInput`); absent in an older library. */
  cameraCurve?: ParticleFunction
  /** Seconds the effect lives on once its owner (the projectile) is gone. */
  deathDelay: number
  systems: IdleSystem[]
  /**
   * Its carriers (`carrierSystem`, kept apart by `withRenderedSystems`): "don't render system"
   * systems simulated for their particles alone, each particle carrying the emitter's child effects
   * (`playCarried`); never drawn themselves. Absent: none, or a library before schema 135.
   */
  carriers?: IdleSystem[]
  /** Its GPU particle generators (`weapons.GeneratorEntry`, `particleGenerators3d`); absent in an older library. */
  generators?: GeneratorEntry[]
  lights?: ShotLight[]
  /** Its decal systems (`effectDecals3d`), read for the grenades' detonations; absent in an older library. */
  decals?: ShotDecal[]
  /** Its tracer parts (`shotTracers3d`): the S7's smoke trail 5c5324ed; absent before schema 87. */
  tracers?: ShotTracer[]
  /**
   * The object function names the effect's root gives as its scale A and B overrides (effe +0x40,
   * +0x44; Go effect_scales.go): evaluated on the firing weapon at the shot (`firingScales`). Absent:
   * none, or a library before schema 176.
   */
  scaleAOverride?: string
  scaleBOverride?: string
}

/** What a weapon's shot plays (`weapons.WeaponShot`). */
export interface WeaponShot extends ProjectileFlight {
  projectile: string
  /** How far it flies on after a bounce, and the angles ([yaw, pitch], radians) each projectile of a shot leaves at; schema 146. */
  bounceRange?: number
  directionOffsets?: [number, number][]
  /** The barrel's burst: shots a pull (bounds), rounds a second (bounds); absent in an older library. */
  shotsPerFire?: [number, number]
  roundsPerSecond?: [number, number]
  projectilesPerShot?: number
  errorAngle?: [number, number]
  fireRecovery?: number
  firing?: string
  markers: Record<string, [number, number, number][]>
  markerRotations: Record<string, [number, number, number, number][]>
  flight: string[]
  /** Its attachments' scale functions (`weapons.AttachedScales`); absent in an older library. */
  flightScales?: AttachedScales
  impact?: string
  impactFrom?: string
  /** The projectile's effect roles (`weapons.WeaponShot.Roles`); absent in an older library. */
  roles?: Readonly<Record<string, string>>
  /** Its surface detonation's effects (`weapons.WeaponShot.Surface`, schema 78); absent in an older library. */
  surface?: string[]
  /** Its projectile's render model's library key (`weapons.WeaponShot.Model`, `proj<id>`, schema 79); absent without one. */
  model?: string
  /**
   * The weapon's FURTHER barrels (index 1 and on; barrel 0 is everything above), each its own
   * projectile/flight/chargedVisual (`weapons.WeaponShot.Barrels`, schema 111). Absent in a
   * library before schema 111, or for a weapon with one barrel.
   */
  barrels?: WeaponBarrel[]
  /**
   * The index, into the weap tag's own barrels (NOT into `barrels`, which skips barrel 0), of the
   * barrel a charged shot draws (`weapons.WeaponShot.ChargedBarrel`, schema 111); absent without
   * one. The Plasma Pistol's is 1: `barrels[chargedBarrel - 1]` is that barrel.
   */
  chargedBarrel?: number
  /**
   * The weapon's object functions and its magnification levels, served when its firing effect names a
   * scale override (schema 176): what `firingScales` evaluates the override on. Absent otherwise.
   */
  functions?: IdleFunction[]
  zoomLevels?: number
}

/** One of a weapon's further barrels (`weapons.WeaponBarrel`, schema 111); its flight and spread, schema 146. */
export interface WeaponBarrel extends Partial<ProjectileFlight> {
  projectile: string
  projectilesPerShot?: number
  /** How far it flies on after a bounce, and the angles ([yaw, pitch], radians) each projectile of a shot leaves at; schema 146. */
  bounceRange?: number
  directionOffsets?: [number, number][]
  flight: string[]
  flightScales?: AttachedScales
  /** This projectile's own "charged visual" effect (the Plasma Pistol's 38a5150e); absent without one. */
  chargedVisual?: string
  /** What this projectile plays where it blows up, as `WeaponShot.roles` and `surface` (schema 148). */
  roles?: Readonly<Record<string, string>>
  surface?: string[]
}

/** What a thrown grenade's projectile carries (`weapons.GrenadeShot`). */
export interface GrenadeShot {
  projectile: string
  flight: string[]
  /** Its effect roles (`detonationGround`, `detonationAirborne`...); absent in an older library. */
  roles?: Readonly<Record<string, string>>
  /**
   * The effects its equipment carries, the grenade lying on a dispenser (the plasma's eqip
   * caaadcb0: effe e633fce7); absent in an older library.
   */
  idle?: string[]
  /** The projectile's and the equipment's attachments' scale functions; absent in an older library. */
  flightScales?: AttachedScales
  idleScales?: AttachedScales
  /**
   * The effects a detonation on a surface plays (`weapons.GrenadeShot.Surface`): its material
   * effects' default material entry, in place of its own detonation effect when it names no ground
   * one (the Frag: 62830502, debris, and 61b3e97b, its blast at the surface with the scorch decal).
   * Absent in an older library.
   */
  surface?: string[]
  /**
   * The projectile's material effect radius (`weapons.GrenadeShot.MaterialEffectRadius`, the Frag's
   * 0.5): the downward ray that picks its ground or airborne detonation (`detonatesAirborne`).
   * Absent in a library older than schema 159.
   */
  materialEffectRadius?: number
}

/** One effect the translocator's anchor object attaches (`weapons.AnchorEffect`). */
export interface AnchorEffect {
  effect: string
  /** The attachment's marker (StringID, hex) on the anchor's model. */
  marker: string
  /** Its scale functions (names in `TranslocatorShot.anchorFunctions`). */
  scaleA: string
  scaleB: string
}

/**
 * What the Quantum Translocator plays (`weapons.TranslocatorShot`, translocator_effects.go): the
 * anchor object it places (bloc 8d85ecff) with its attached effects and their markers, the marker
 * the owner's effects play at, and the ability's effect roles that have something drawn.
 */
export interface TranslocatorShot {
  equipment: string
  anchor: string
  anchorModel?: string
  /** Per marker (StringID, hex), its first instance on the anchor's model (GLB axes, model space). */
  anchorMarkers: Readonly<Record<string, [number, number, number]>>
  /** The same markers' rotations (quaternions x, y, z, w, GLB axes, model space); absent in an older library. */
  anchorMarkerRotations?: Readonly<Record<string, [number, number, number, number]>>
  anchorFunctions: IdleFunction[]
  anchorEffects: AnchorEffect[]
  ownerMarker: string
  /** The owner marker on the Spartan's model (GLB axes, model space); absent when not read. */
  ownerMarkerOffset?: [number, number, number]
  /** Its rotation there (quaternion x, y, z, w, GLB axes); absent in an older library. */
  ownerMarkerRotation?: [number, number, number, number]
  /**
   * For each location the active effect's systems name, the Spartan body marker it plays at
   * (`ShotTable.bodyMarkers`): `replace` (54b94882) fx_root, 9e243f89 fx_leg. Absent in an older library.
   */
  activeLocations?: Readonly<Record<string, string>>
  anchorInitiateMarker: string
  /** The anchor's marker the ready effect plays at, and the owner's ready sound (StringIDs, hex). */
  readyMarker?: string
  readySound?: string
  /** The block's times (s): activation completion, teleport warmup, cooldown; absent in an older library. */
  activationTime?: number
  warmup?: number
  cooldown?: number
  /** Role name (`anchorInitiateTeleport`, `ownerCompleteTeleport`, `ready`, `active`...) to effect id. */
  roles: Readonly<Record<string, string>>
}

export interface ShotTable {
  weapons: Readonly<Record<string, WeaponShot>>
  effects: Readonly<Record<string, ShotEffect>>
  /** Per grenade rank (`"1"` the plasma grenade), its projectile's effects; empty in an older library. */
  grenades: Readonly<Record<string, GrenadeShot>>
  /** The Quantum Translocator's effects; absent in an older library. */
  translocator?: TranslocatorShot
  /** The Spartan's body markers (the index's `body_markers`, `heldEquipment3d`); absent in an older library. */
  bodyMarkers?: ReadonlyMap<string, readonly BodyMarker[]>
  /** The broken shield's arcs (`shieldDepleted`); absent in a library before schema 65. */
  shieldDepleted?: ShieldBodyEffect
  /** The shield break's particle systems (`shieldBreak`); absent in a library before schema 68. */
  shieldBreak?: ShieldBodyEffect
  /** Per equipment model key, what the item carries on its pad (`padItems`); absent in a library before schema 84. */
  padItems?: Readonly<Record<string, PadItemShot>>
  /**
   * Per equipment family, the effect its carried eqip plays on the holder at each use (Go
   * equipment_activate.go: abilities[0] activate effect; Active Camo's b6c254ee at 837cc441, the
   * left hand); absent in a library before schema 91.
   */
  equipmentActivate?: Readonly<Record<string, ShieldBodyEffect>>
  /** What a player the Repulsor pushes shows (3c38cb9c at fx_root); absent in a library before schema 92. */
  knockbackBiped?: ShieldBodyEffect
  /** The Thruster's push effect (244caacd, its contrail); absent in a library before schema 93. */
  thrusterEvade?: ShieldBodyEffect
  /**
   * Per equipment family, its worn device's activation clips by weapon class, each with the effects
   * it fires (Go equipment_clip_effects.go: the translocator's forearm charge fbe195c5 at frame 10
   * and burst 22e2ca4b); absent in a library before schema 97.
   */
  equipmentClipEffects?: Readonly<Record<string, readonly DeviceClipEffects[]>>
  /**
   * Per `effe`, each weapon kill effect of the customization globals (Go kill_effects.go, ocgd root
   * +0x88), played on a kill's victim; absent in a library before schema 143.
   */
  killEffects?: Readonly<Record<string, ShieldBodyEffect>>
}

/** One activation clip of an equipment device (Go `DeviceClipEffects`): its weapon class and the effects it fires. */
export interface DeviceClipEffects {
  readonly class: string
  readonly frames: number
  readonly fps: number
  readonly events: readonly DeviceClipEvent[]
}

/** One effect event of a device clip: its time from the clip's start, and its effect at the device's markers (`gadgetMarkers`). */
export interface DeviceClipEvent {
  readonly frame: number
  readonly seconds: number
  readonly body: ShieldBodyEffect
}

/** The device clip's class when no clip names the holder's weapon class (the mode tree's `any`). */
export const DEVICE_CLIP_ANY_CLASS = 'any'

/**
 * deviceClipFor: the device clip a holder of weapon class `weaponClass` plays: the clip of that
 * class, else the `any` clip; null without either. A class's clip that fires nothing (the pistol's)
 * is returned as is, so it plays no effect.
 */
export function deviceClipFor(clips: readonly DeviceClipEffects[] | undefined, weaponClass: string): DeviceClipEffects | null {
  if (!clips) return null
  return clips.find((c) => c.class === weaponClass) ?? clips.find((c) => c.class === DEVICE_CLIP_ANY_CLASS) ?? null
}

/** parseDeviceClips keeps family clip lists whose shape holds and whose events' effects are in `effects`. */
export function parseDeviceClips(raw: unknown, effects: Readonly<Record<string, unknown>>): Record<string, DeviceClipEffects[]> {
  const out: Record<string, DeviceClipEffects[]> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [family, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue
    const clips: DeviceClipEffects[] = []
    for (const c of list as { class?: unknown; frames?: unknown; fps?: unknown; events?: unknown }[]) {
      if (typeof c?.class !== 'string' || typeof c.fps !== 'number' || !(c.fps > 0)) continue
      const events: DeviceClipEvent[] = []
      for (const e of Array.isArray(c.events) ? (c.events as { frame?: unknown; seconds?: unknown; body?: unknown }[]) : []) {
        const body = parseShieldBody(e?.body)
        if (!body || !effects[body.effect] || typeof e.seconds !== 'number' || !Number.isFinite(e.seconds) || e.seconds < 0) continue
        events.push({ frame: typeof e.frame === 'number' ? e.frame : 0, seconds: e.seconds, body })
      }
      clips.push({ class: c.class, frames: typeof c.frames === 'number' ? c.frames : 0, fps: c.fps, events })
    }
    if (clips.some((c) => c.events.length > 0)) out[family] = clips
  }
  return out
}

/** One attachment of an equipment pad item (`weapons.PadItemEffect`): an anchor effect and its effect's scale A override. */
export interface PadItemEffect extends AnchorEffect {
  /** The function the effect's root names as its scale A override (input 13), absent when none. */
  scaleAOverride?: string
}

/**
 * What an equipment item carries while it sits on its pad (`weapons.PadItemShot`, pad_items.go): its
 * attachments, its object functions, and each attachment marker's frame on its model (model space,
 * GLB axes: position `p`, quaternion `q` x, y, z, w).
 */
export interface PadItemShot {
  effects: PadItemEffect[]
  functions: IdleFunction[]
  markers: Readonly<Record<string, { p: [number, number, number]; q: [number, number, number, number] }>>
  /** The item's lens flare attachments (`weapons.PadItemFlare`): the Active Camo's ad46ef83, the Overshield's 9632da23. */
  flares?: PadItemFlare[]
  /** The item's cheap light attachments (`weapons.PadItemLight`): the camo's edd08e1f, the Overshield's ba2753f1. */
  lights?: PadItemLight[]
}

/** The marker and scale functions of a pad item's lens flare or cheap light attachment. */
export interface PadItemPart {
  marker: string
  scaleA: string
  scaleB: string
}

/** A pad item's lens flare attachment, parsed as the pad glow's flares (`parsePadFlare`). */
export interface PadItemFlare extends PadItemPart {
  flare: PadFlare
}

/** A pad item's cheap light attachment: a shot light with its camera distance fade (start, end). */
export interface PadItemLight extends PadItemPart, ShotLight {
  cameraFade: [number, number]
}

function padItemPartOf(v: unknown): PadItemPart | null {
  const p = v as Partial<PadItemPart> | null
  return p && typeof p.marker === 'string' ? { marker: p.marker, scaleA: typeof p.scaleA === 'string' ? p.scaleA : '', scaleB: typeof p.scaleB === 'string' ? p.scaleB : '' } : null
}

function padItemFlaresOf(v: unknown): PadItemFlare[] {
  if (!Array.isArray(v)) return []
  const out: PadItemFlare[] = []
  for (const raw of v) {
    const part = padItemPartOf(raw)
    const flare = part ? parsePadFlare(raw) : null
    if (part && flare) out.push({ ...part, flare })
  }
  return out
}

function padItemLightsOf(v: unknown): PadItemLight[] {
  if (!Array.isArray(v)) return []
  const out: PadItemLight[] = []
  for (const raw of v as Partial<PadItemLight>[]) {
    const part = padItemPartOf(raw)
    const fade = raw?.cameraFade
    if (!part || typeof raw.light !== 'string' || !raw.color || !raw.intensity || !raw.radius) continue
    const cameraFade: [number, number] = Array.isArray(fade) && fade.length === 2 && fade.every(Number.isFinite) ? [fade[0], fade[1]] : [0, 0]
    out.push({ ...(raw as PadItemLight), ...part, cameraFade, offset: raw.offset ?? [0, 0, 0], camera: raw.camera ?? 0, duration: raw.duration ?? [0, 0], delay: raw.delay ?? [0, 0], start: raw.start ?? 0 })
  }
  return out
}

/** parsePadItems keeps the table's pad items whose shape holds. */
export function parsePadItems(raw: unknown): Record<string, PadItemShot> {
  const out: Record<string, PadItemShot> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw as Record<string, Partial<PadItemShot> | null>)) {
    if (!v || !Array.isArray(v.effects)) continue
    const flares = padItemFlaresOf(v.flares)
    const lights = padItemLightsOf(v.lights)
    out[k] = {
      effects: v.effects.filter((e) => e && typeof e.effect === 'string' && typeof e.marker === 'string'),
      functions: Array.isArray(v.functions) ? v.functions : [],
      markers: v.markers && typeof v.markers === 'object' ? v.markers : {},
      ...(flares.length > 0 ? { flares } : {}),
      ...(lights.length > 0 ? { lights } : {}),
    }
  }
  return out
}

/** padItemFlareKey: the moving flare source of flare `fi` of pad item `key` on pad spot `spot`. */
export function padItemFlareKey(key: string, fi: number, spot: number): string {
  return `pad:${key}:${fi}:${spot}`
}

/**
 * `PAD_ITEM_IMPORTS` (below) and the equipment import `on` (f51b39c9) on an item sitting on its pad: 0. The Active Camo's and the
 * Overshield's lens flare and cheap light are scaled by 105e91da = invert(`on`) (no-import default 0),
 * so they show at 1 on the pad. The glow being on while the item sits on its pad is confirmed by the
 * owner's observation of the game (2026-12-06); the input's writer is not decoded.
 */
export const PAD_ITEM_PART_IMPORTS: Readonly<Record<string, number>> = Object.freeze({ '#5810c712': 1, '#ea33229c': 1, '#869186cc': 1, '#f51b39c9': 0 })

/** padItemPartScales: a lens flare or cheap light attachment's A and B scales on a pad (`PAD_ITEM_PART_IMPORTS`). */
export function padItemPartScales(item: PadItemShot, p: PadItemPart): { scaleA: number; scaleB: number } {
  return {
    scaleA: functionValue(item.functions, PAD_ITEM_PART_IMPORTS, p.scaleA),
    scaleB: functionValue(item.functions, PAD_ITEM_PART_IMPORTS, p.scaleB),
  }
}

/**
 * The pad item effects the view draws: effe 7e955dc0, every base-class equipment's pickup effect (its
 * thin vertical line, prt3 dd5be119, and its floating icon; infinite-library equipment-pad-line.md
 * R2.2, R2.3). The items' other attachments (the cheap light effe b291bcfe on six of them) are not
 * drawn: not reviewed against the game yet.
 */
export const PAD_ITEM_DRAWN_EFFECTS: ReadonlySet<string> = new Set(['7e955dc0'])

/**
 * The function values the equipment pad's script sets on its item (hsc* b1cdc4ba
 * MPEquipmentPlacement, DisableGroundEffect; infinite-library equipment-pad-line.md R2.1, CONFIRMED):
 * `ground_pickup` (5810c712) 1, which turns the pickup brackets off (7e955dc0 system 0's alpha2 =
 * 1 - scale A), and `navpoint_icon` (ea33229c) 1 while the pad shows its HUD marker; with the engine's
 * constant `one` (869186cc).
 */
export const PAD_ITEM_IMPORTS: Readonly<Record<string, number>> = Object.freeze({ '#5810c712': 1, '#ea33229c': 1, '#869186cc': 1 })

/**
 * padItemScales: effect `e`'s A and B scales on a pad (`functionValue` over the item's functions and
 * `PAD_ITEM_IMPORTS`): A is the effect's scale A override when it names one (7e955dc0: ground_pickup,
 * 1 on a pad), else the attachment's primary scale; B the attachment's secondary. The Threat Sensor's
 * B (b112b96c) is its function 0, a constant 0.175 mapping of import `on` (f51b39c9): the line's
 * alpha2 is 1 - 0.175 and the icon's frame is picked by it (CONFIRMED, TestPadItemEffectsFromGame).
 */
export function padItemScales(item: PadItemShot, e: PadItemEffect): { scaleA: number; scaleB: number } {
  return {
    scaleA: functionValue(item.functions, PAD_ITEM_IMPORTS, e.scaleAOverride || e.scaleA),
    scaleB: functionValue(item.functions, PAD_ITEM_IMPORTS, e.scaleB),
  }
}

/**
 * A shield effect played on a player's body (Go shield_depleted.go): the depleted loop (5f5e948b,
 * infinite-library shield-break.md §1.4, Addendum 2) or the break (85659616, §1.3). Its effect (an
 * id in `effects`) and, per location its systems name, the body marker key it plays at (`replace`
 * -> fx_root; the depleted loop's five unnamed markers by hex StringID).
 */
export interface ShieldBodyEffect {
  effect: string
  locations: Readonly<Record<string, string>>
  /**
   * An equipment activate effect's locations on the equipment's gadget model (Go `gadgetMarkers`:
   * the repulsor's d50de22b, 01f64024), every instance's position and rotation (x, y, z, w) in the
   * gadget model's space, GLB axes; played at the drawn gadget. Absent for a shield effect.
   */
  gadgetMarkers?: Readonly<Record<string, readonly (readonly [number, number, number])[]>>
  gadgetMarkerRotations?: Readonly<Record<string, readonly (readonly [number, number, number, number])[]>>
  /**
   * An equipment activate effect's ability duration (seconds, Go `abilitySeconds`, eqip abilities
   * +0x4: the Repulsor's 0.2), when its deactivation comes; absent for none.
   */
  abilitySeconds?: number
  /**
   * The ability's secondary flag 26, "Activation effects live after deactivation" (Active Camo,
   * Overshield): set, the deactivation does not stop the effect; clear, it stops at `abilitySeconds`
   * (exe 0x140a0e674, infinite-library equipment-activate-effects.md).
   */
  livesAfterDeactivation?: boolean
  /**
   * An equipment activate effect's markers on the first-person arms' model (Go `armsMarkers`, mode
   * 00003a73: 837cc441 on b_l_hand, fx_root on b_pedestal), by the marker key its `locations` name.
   * The exe's first-person marker search (0x1407f3870) tries the hands model first, then the
   * first-person weapon, then the first-person equipment copies; absent for a shield effect.
   */
  armsMarkers?: ReadonlyMap<string, readonly BodyMarker[]>
  /**
   * An equipment activate effect's lens flare parts (Go `flares`, equipment_activate.go
   * `activateFlares`: the camo's b6c254ee lens 9e681ef4, the Overshield's 65376388 de41bca7,
   * dc653bba, da05e795); absent for a shield effect or an older library.
   */
  flares?: ActivateFlare[]
  /**
   * An equipment activate effect's camo effect (`cmoe`) parts (Go `camoParts`, equipment_activate.go
   * `activateCamoParts`: the camo's b6c254ee event 4, cmoe fa9b5489), added to the wearer's camo
   * amount while they play (`equip3d.camoPartByte`); absent for a shield effect or an older library.
   */
  camoParts?: CamoPart<ParticleFunction>[]
}

/** camoPartsOf keeps the served camo parts whose shape holds. */
export function camoPartsOf(v: unknown): CamoPart<ParticleFunction>[] {
  if (!Array.isArray(v)) return []
  const out: CamoPart<ParticleFunction>[] = []
  for (const raw of v as Record<string, unknown>[]) {
    const amount = raw?.amount as ParticleFunction | undefined
    if (!raw || typeof raw.cmoe !== 'string' || typeof raw.input !== 'string' || !amount || typeof amount.type !== 'number') continue
    if (typeof raw.start !== 'number' || !Number.isFinite(raw.start) || typeof raw.duration !== 'number' || !Number.isFinite(raw.duration)) continue
    out.push({ cmoe: raw.cmoe, start: raw.start, duration: raw.duration, input: raw.input, amount })
  }
  return out
}

/**
 * One lens flare part of an activate effect: its location (an effect location key, '' for the
 * effect's `replace` place), its camera mode (1 first person only, 2 third person only), its event's
 * start and its part's duration (seconds), and the flare as the pad glow parses one (`parsePadFlare`).
 */
export interface ActivateFlare {
  location: string
  cameraMode: number
  start: number
  duration: number
  flare: PadFlare
}

/** activateFlaresOf keeps the served activate flares whose shape holds. */
export function activateFlaresOf(v: unknown): ActivateFlare[] {
  if (!Array.isArray(v)) return []
  const out: ActivateFlare[] = []
  for (const raw of v as Record<string, unknown>[]) {
    const flare = raw ? parsePadFlare(raw) : null
    if (!flare || typeof raw.start !== 'number' || !Number.isFinite(raw.start)) continue
    out.push({
      location: typeof raw.location === 'string' ? raw.location : '',
      cameraMode: typeof raw.cameraMode === 'number' ? raw.cameraMode : 0,
      start: raw.start,
      duration: typeof raw.duration === 'number' && Number.isFinite(raw.duration) ? raw.duration : 0,
      flare,
    })
  }
  return out
}

/**
 * activateFlareShown: whether activate flare `f` shows `age` seconds into its effect in the view
 * (`firstPerson`): inside its event (from its start, for its duration; a zero duration lasts one
 * second, as a cheap light's `lightAge`), and not kept to the other view by its camera mode.
 */
export function activateFlareShown(f: ActivateFlare, age: number, firstPerson: boolean): boolean {
  if (f.cameraMode === (firstPerson ? 2 : 1)) return false
  const x = age - f.start
  return x >= 0 && x < Math.max(1e-3, f.duration || 1)
}

/** The moving flare source of activate flare `index` of family `family` on holder `holder` (`LevelLensFlares3d.buildMoving`). */
export function activateFlareKey(family: string, index: number, holder: number): string {
  return `activate:${family}:${index}:${holder}`
}

/**
 * activateEffectEnd: how many seconds after its use an activate effect `body` lasting `seconds`
 * (its own events) can show anything: cut at its ability's deactivation unless the ability keeps it
 * alive past it (`livesAfterDeactivation`).
 */
export function activateEffectEnd(body: ShieldBodyEffect, seconds: number): number {
  const cut = !body.livesAfterDeactivation && body.abilitySeconds && body.abilitySeconds > 0 ? body.abilitySeconds : Infinity
  return Math.min(seconds, cut)
}

/** parseShieldBody keeps the table's shield body effect when its shape holds; null otherwise. */
export function parseShieldBody(raw: unknown): ShieldBodyEffect | null {
  const d = raw as (Partial<Omit<ShieldBodyEffect, 'armsMarkers'>> & { armsMarkers?: unknown }) | null | undefined
  if (!d || typeof d !== 'object' || typeof d.effect !== 'string' || !d.locations || typeof d.locations !== 'object') return null
  const locations: Record<string, string> = {}
  for (const [k, v] of Object.entries(d.locations)) if (typeof v === 'string') locations[k] = v
  const out: ShieldBodyEffect = { effect: d.effect, locations }
  if (d.gadgetMarkers && typeof d.gadgetMarkers === 'object') {
    out.gadgetMarkers = d.gadgetMarkers
    out.gadgetMarkerRotations = d.gadgetMarkerRotations && typeof d.gadgetMarkerRotations === 'object' ? d.gadgetMarkerRotations : {}
  }
  if (typeof d.abilitySeconds === 'number' && Number.isFinite(d.abilitySeconds) && d.abilitySeconds > 0) out.abilitySeconds = d.abilitySeconds
  if (d.livesAfterDeactivation === true) out.livesAfterDeactivation = true
  const arms = parseBodyMarkerMap(d.armsMarkers)
  if (arms.size > 0) out.armsMarkers = arms
  const flares = activateFlaresOf((raw as { flares?: unknown }).flares)
  if (flares.length > 0) out.flares = flares
  const camoParts = camoPartsOf((raw as { camoParts?: unknown }).camoParts)
  if (camoParts.length > 0) out.camoParts = camoParts
  return out
}

/** parseTranslocator keeps the table's translocator entry when its shape holds; null otherwise. */
export function parseTranslocator(raw: unknown): TranslocatorShot | null {
  const t = raw as Partial<TranslocatorShot> | null | undefined
  if (!t || typeof t !== 'object' || typeof t.anchor !== 'string' || !t.roles || typeof t.roles !== 'object') return null
  return {
    ...(t as TranslocatorShot),
    anchorMarkers: t.anchorMarkers && typeof t.anchorMarkers === 'object' ? t.anchorMarkers : {},
    anchorFunctions: Array.isArray(t.anchorFunctions) ? t.anchorFunctions : [],
    anchorEffects: Array.isArray(t.anchorEffects) ? t.anchorEffects.filter((e) => e && typeof e.effect === 'string') : [],
  }
}

/** parseShotEffects reads the table out of an index document; null when the field is absent. */
/** carriedIds: the child effects `fx`'s carriers carry (`ShotEffect.carriers`), each once, in order. */
export function carriedIds(fx: ShotEffect): string[] {
  const out: string[] = []
  for (const c of fx.carriers ?? []) for (const id of c.emitter.effects ?? []) if (!out.includes(id)) out.push(id)
  return out
}

export function parseShotEffects(doc: unknown): ShotTable | null {
  const raw = (doc as { shot_effects?: unknown } | null)?.shot_effects as Partial<ShotTable> | null | undefined
  if (!raw || typeof raw !== 'object' || !raw.weapons || !raw.effects) return null
  const effects: Record<string, ShotEffect> = {}
  for (const [k, e] of Object.entries(raw.effects)) {
    if (e && Array.isArray(e.systems) && Array.isArray(e.cameraRange) && typeof e.deathDelay === 'number') effects[k] = withRenderedSystems(e)
  }
  const weapons: Record<string, WeaponShot> = {}
  for (const [k, w] of Object.entries(raw.weapons)) {
    if (w && typeof w.initialVelocity === 'number' && w.initialVelocity > 0 && typeof w.maxRange === 'number' && Array.isArray(w.flight)) weapons[k] = w
  }
  const grenades: Record<string, GrenadeShot> = {}
  const rawGrenades = (raw as { grenades?: Record<string, GrenadeShot> | null }).grenades
  for (const [k, g] of Object.entries(rawGrenades ?? {})) {
    if (g && (Array.isArray(g.flight) || g.roles || Array.isArray(g.idle) || Array.isArray(g.surface))) {
      grenades[k] = { ...g, flight: Array.isArray(g.flight) ? g.flight : [], idle: Array.isArray(g.idle) ? g.idle : [] }
    }
  }
  const translocator = parseTranslocator((raw as { translocator?: unknown }).translocator)
  const bodyMarkers = parseHeldTables(doc)?.markers
  const shieldDepleted = parseShieldBody((raw as { shieldDepleted?: unknown }).shieldDepleted)
  const shieldBreak = parseShieldBody((raw as { shieldBreak?: unknown }).shieldBreak)
  const padItems = parsePadItems((raw as { padItems?: unknown }).padItems)
  const equipmentActivate: Record<string, ShieldBodyEffect> = {}
  const camoParts = new Map<string, CamoPart[]>()
  for (const [family, v] of Object.entries((raw as { equipmentActivate?: Record<string, unknown> | null }).equipmentActivate ?? {})) {
    const e = parseShieldBody(v)
    if (e && effects[e.effect]) equipmentActivate[family] = e
    // Its camo effect parts add to the wearer's camo amount (`equip3d.camoPartByte`, `CamoAmounts`).
    if (e?.camoParts?.length) camoParts.set(family, e.camoParts)
  }
  setActivateCamoParts(camoParts)
  const knockbackBiped = parseShieldBody((raw as { knockbackBiped?: unknown }).knockbackBiped)
  const thrusterEvade = parseShieldBody((raw as { thrusterEvade?: unknown }).thrusterEvade)
  const equipmentClipEffects = parseDeviceClips((raw as { equipmentClipEffects?: unknown }).equipmentClipEffects, effects)
  const killEffects: Record<string, ShieldBodyEffect> = {}
  for (const v of Object.values((raw as { killEffects?: Record<string, unknown> | null }).killEffects ?? {})) {
    const e = parseShieldBody(v)
    if (e && effects[e.effect]) killEffects[e.effect] = e
  }
  return {
    ...(Object.keys(killEffects).length > 0 ? { killEffects } : {}),
    ...(Object.keys(equipmentClipEffects).length > 0 ? { equipmentClipEffects } : {}),
    ...(thrusterEvade && effects[thrusterEvade.effect] ? { thrusterEvade } : {}),
    ...(knockbackBiped && effects[knockbackBiped.effect] ? { knockbackBiped } : {}),
    weapons, effects, grenades, ...(translocator ? { translocator } : {}), ...(bodyMarkers ? { bodyMarkers } : {}),
    ...(shieldDepleted ? { shieldDepleted } : {}), ...(shieldBreak ? { shieldBreak } : {}),
    ...(Object.keys(padItems).length > 0 ? { padItems } : {}),
    ...(Object.keys(equipmentActivate).length > 0 ? { equipmentActivate } : {}),
  }
}

/** The impact effect's locations (StringIDs, hex). */
export const LOC_NORMAL = '474959fc'
export const LOC_FORWARD = '7f56f45b'
export const LOC_REFLECTION = 'bd00b787'
/** The barrel's muzzle marker (StringID primary_trigger), where a firing effect's generators run without a system marker. */
export const LOC_PRIMARY_TRIGGER = 'ee18be86'

/**
 * shotBarrel: the barrel shot `e` of weapon `w` left: the second one when the film's fire record says so
 * (`ReplayShot.secondBarrel`), else the first. The first when the library has no flight for the second
 * (a weapon with one barrel, or a library before schema 146).
 */
export function shotBarrel(w: WeaponShot, e: Pick<ShotFxEntry, 'secondBarrel'>): WeaponShot | (WeaponBarrel & ProjectileFlight) {
  const b = e.secondBarrel ? w.barrels?.[0] : undefined
  return b && flies(b) ? b : w
}

/** flies: barrel `b` carries its projectile's velocity and range. */
function flies(b: WeaponBarrel): b is WeaponBarrel & ProjectileFlight {
  return (b.initialVelocity ?? 0) > 0 && b.finalVelocity !== undefined && b.maxRange !== undefined
}

/** longestFlight: the longest a projectile of any barrel of `w` flies, in seconds. */
function longestFlight(w: WeaponShot): number {
  return (w.barrels ?? []).filter(flies).reduce((m, b) => Math.max(m, flightSeconds(b, b.maxRange)), flightSeconds(w, w.maxRange))
}

/**
 * spreadSeconds: the longest a spread shot of any weapon of `t` shows (`GameShotEffects.drawSpread`): its
 * firing effect, or a bolt's flight and bounce, then its flight effect let go (its death delay, its
 * trails' lives) or its impact.
 */
export function spreadSeconds(t: ShotTable): number {
  let s = 0
  for (const w of Object.values(t.weapons)) {
    if (!spreadDrawn(t, w)) continue
    const impact = effectSeconds(w.impact ? t.effects[w.impact] : undefined)
    for (const b of [w, ...(w.barrels ?? []).filter(flies)]) {
      const gone = b.flight.reduce((m, id) => Math.max(m, t.effects[id]?.deathDelay ?? 0, ...(t.effects[id]?.generators ?? []).map((g) => g.maxLifetime)), impact)
      s = Math.max(s, flightSeconds(b, b.maxRange + (b.bounceRange ?? 0)) + gone)
    }
    s = Math.max(s, effectSeconds(w.firing ? t.effects[w.firing] : undefined))
  }
  return s
}

/** spreadDrawn: weapon `w` fires several projectiles at fixed angles, which carry a flight effect the view draws. */
export function spreadDrawn(t: ShotTable, w: WeaponShot): boolean {
  return (w.directionOffsets?.length ?? 0) > 1 && carriesLook(t, w)
}

/** carriesLook: weapon `w`'s projectile carries a flight effect with something the view draws. */
function carriesLook(t: ShotTable, w: WeaponShot): boolean {
  return w.flight.some((id) => (t.effects[id]?.systems.length ?? 0) + (t.effects[id]?.generators?.length ?? 0) + (t.effects[id]?.lights?.length ?? 0) + (t.effects[id]?.tracers?.length ?? 0) > 0)
}

/**
 * constantSpeed: the projectile flies at one speed (its initial and final velocities equal): the weapons
 * whose shot without a film flight draws the game look (`flightDrawn`). The others keep the stand-in
 * though their speed is known now (`shotFlight3d`): docs/TODO.md.
 */
export function constantSpeed(w: WeaponShot): boolean {
  return w.finalVelocity === w.initialVelocity
}

/**
 * flightDrawn: weapon `w`'s shot draws the game look: its projectile flies at a constant speed and
 * carries a flight effect with a system the view draws.
 */
export function flightDrawn(t: ShotTable, w: WeaponShot): boolean {
  return constantSpeed(w) && carriesLook(t, w)
}

/**
 * firingDrawn: weapon `w` has a firing effect with a system, a generator or a light to draw. The
 * muzzle's effect plays at every shot whatever the projectile's flight (`constantSpeed` gates the
 * flight's game look only, `flightDrawn`): the Mangler's slowing round (75 to 45 u/s) fires its
 * 0365be00 as the BR75's constant one fires its 54e44bf4.
 */
export function firingDrawn(t: ShotTable, w: WeaponShot | undefined): boolean {
  const fx = w?.firing ? t.effects[w.firing] : undefined
  return !!fx && fx.systems.length + (fx.generators?.length ?? 0) + (fx.lights?.length ?? 0) > 0
}

/**
 * muzzleStandIn: a shot draws the shots layer's stand-in spray at its muzzle only when the game
 * look draws nothing there: neither its whole shot (`gameLook`) nor its weapon's own firing effect
 * (`firingDrawn`). A weapon without a table entry or a firing effect keeps the stand-in.
 */
export function muzzleStandIn(t: ShotTable | null, w: WeaponShot | undefined, gameLook: boolean): boolean {
  return !gameLook && !(t && firingDrawn(t, w))
}

/**
 * effectSeconds: how long effect `e` can show particles once started (its systems, its carriers,
 * whose particles carry child effects for their lives (`playCarried`), and its generators).
 */
export function effectSeconds(e: ShotEffect | undefined): number {
  if (!e) return 0
  const systems = [...e.systems, ...(e.carriers ?? [])].reduce((m, s) => Math.max(m, oneShotSeconds(s)), 0)
  const gens = (e.generators ?? []).reduce((m, g) => Math.max(m, generatorSeconds(g)), systems)
  return (e.lights ?? []).reduce((m, l) => Math.max(m, l.start + Math.max(1e-3, l.duration[0] || 1)), gens)
}

/** Per system, its emitter's turn against its location (`emitterTurn`), read once. */
const SHOT_TURNS = new WeakMap<object, EmitterTurn | null>()
const SHOT_EMITTER = new THREE.Matrix4()

/**
 * shotEmitterFrame: the frame system `s`'s particles are drawn in, from its location's frame
 * `location` (world space): the location's own, turned by the emitter's relative direction or
 * replaced by the fixed world frame (system flags bit 10), as a placed effect's and a held weapon's
 * idle effects are (`emitterTurn`, exe 0x14078732b and 0x1410bc2f0, infinite-library
 * levl-effect-matrix.md). The returned matrix is `location` or a shared scratch matrix, valid until
 * the next call. Census of the installed shot table (2026-12-01): 38 turned systems (muzzle effects
 * 09b84b71, a0382436, 57d43f00, 798e1510; the translocator's active effect 86f92e61 and its anchor
 * 6f791d23, systems 0-4, 6, 7; the depleted shield loop 5f5e948b; 1b3dc721, 688d4833, a88bbf70) and 7
 * world-oriented ones (impacts 06a69000, e30b0bba; firing aeb2f380, 57d43f00); no grenade effect
 * has either.
 * NOT APPLIED: a world-coordinate system's self-acceleration (`EffectInputs.worldToEmitter`, one
 * system in the table, the depleted shield loop 5f5e948b:5), still left out by `motionOffset`.
 */
export function shotEmitterFrame(s: IdleSystem, location: THREE.Matrix4): THREE.Matrix4 {
  let turn = SHOT_TURNS.get(s)
  if (turn === undefined) SHOT_TURNS.set(s, (turn = emitterTurn(s)))
  return turn ? emitterFrame(location, turn, SHOT_EMITTER) : location
}

/**
 * nearFadeEnd: how far from the camera every shown system of `fx` is clear of its near fade (the
 * largest near cutoff + range, `nearFarOf`, a fade its flags disable left out); 0 without one. Closer
 * than its cutoff a system draws nothing (e49f1516 vertex 422b6e85 1426-1447).
 */
export function nearFadeEnd(fx: ShotEffect | undefined | null): number {
  return (fx?.systems ?? []).reduce((m, s) => {
    if (!systemShown(s, false, false)) return m
    const f = nearFarOf(s)
    return f.y > 0 ? Math.max(m, f.x + f.y) : m
  }, 0)
}

/**
 * grenadeDetonationsOf: what grenade rank `rank` plays when it detonates. In the air: its
 * projectile's airborne detonation (else its ground one). On the ground: its ground detonation,
 * else its surface's effects (`GrenadeShot.surface`, the default material's material effects
 * entry), else its airborne one. The Frag names no ground detonation: on the ground it plays
 * 62830502 (debris) and 61b3e97b (its airborne 5251a763's systems at the surface normal, with the
 * scorch decal), INFERRED from the content (infinite-library grenade-theater.md, surface detonation).
 */
export function grenadeDetonationsOf(t: ShotTable, rank: number, airborne: boolean): ShotEffect[] {
  const g = t.grenades[String(rank)]
  return g ? detonationsOf(t, g.roles, g.surface, airborne) : []
}

/**
 * detonatesAirborne: the game's pick between a loose grenade's ground and airborne detonation
 * (exe 0x1408eed90, infinite-library effect-placement-flags.md section 8, CONFIRMED): one ray
 * straight down from the detonation, `radius` long (the projectile's material effect radius, proj
 * +0x958, the Frag's 0.5); a hit plays the ground's effects, a miss only the airborne one, never
 * both. `floorGap`: the height of the detonation over the floor under it (Infinity when no floor
 * is under it). FILL: the floor under the film's detonation point (`floorY`), not the game's ray
 * against the collision geometry. Null without a radius (a library older than schema 159).
 */
export function detonatesAirborne(radius: number | undefined, floorGap: number): boolean | null {
  return radius === undefined || !(radius >= 0) ? null : !(floorGap <= radius)
}

/**
 * weaponDetonationsOf: what weapon `key`'s shot projectile plays where the film says it blows up
 * (`Projectile.deto`), by the grenades' rule (`grenadeDetonationsOf`): its detonation roles, else its
 * surface's effects (`WeaponShot.surface`). The M41 SPNKr (267e2ad4) names no detonation role: it
 * plays 62830502 (debris) and 61b3e97b (the blast: flare, particles, scorch decal); the Fuel Rod
 * ff3a099f, the Cindershot 06a69000 (airborne only), the Hydra 796fa99c. Empty for a library older
 * than schema 78 or a weapon without one. `charged`: the shot is a held charge's release, so its
 * projectile is the charged barrel's (the Ravager's 58aee1fa: 13afb919, the ground left burning); a
 * library older than schema 148 names none there, and the weapon's first barrel's plays.
 */
export function weaponDetonationsOf(t: ShotTable, key: string, airborne: boolean, charged = false): ShotEffect[] {
  const w = t.weapons[key]
  if (!w) return []
  const barrel = charged && w.chargedBarrel != null ? w.barrels?.[w.chargedBarrel - 1] : undefined
  const own = barrel ? detonationsOf(t, barrel.roles, barrel.surface, airborne) : []
  return own.length > 0 ? own : detonationsOf(t, w.roles, w.surface, airborne)
}

/** allWeaponDetonationsOf: every effect weapon `key`'s projectiles can blow up with, a normal shot's and a charged one's. */
function allWeaponDetonationsOf(t: ShotTable, key: string): ShotEffect[] {
  return [false, true].flatMap((charged) => [true, false].flatMap((airborne) => weaponDetonationsOf(t, key, airborne, charged)))
}

/** detonationsOf: a projectile's detonation effects from its roles and surface entry (`grenadeDetonationsOf`). */
function detonationsOf(t: ShotTable, roles: Readonly<Record<string, string>> | undefined, surfaceIds: readonly string[] | undefined, airborne: boolean): ShotEffect[] {
  const one = (id: string | undefined) => (id && t.effects[id] ? [t.effects[id]] : [])
  const r = roles ?? {}
  if (airborne) {
    const own = one(r.detonationAirborne ?? r.detonationGround)
    if (own.length) return own
  }
  if (!airborne && r.detonationGround) return one(r.detonationGround)
  const surface = (Array.isArray(surfaceIds) ? surfaceIds : []).flatMap(one)
  if (surface.length) return surface
  return one(r.detonationAirborne ?? r.detonationGround)
}

/** burstSpec: the pull `w`'s barrel fires (its shots' upper bound, its rate), null without one. */
export function burstSpec(w: WeaponShot): { shots: number; roundsPerSecond: number } | null {
  const shots = w.shotsPerFire?.[1] ?? 0
  const rate = w.roundsPerSecond?.[1] ?? 0
  return shots > 1 && rate > 0 ? { shots, roundsPerSecond: rate } : null
}

/** burstSeconds: from a pull's first round to its last. */
export function burstSeconds(w: WeaponShot): number {
  const b = burstSpec(w)
  return b ? (b.shots - 1) / b.roundsPerSecond : 0
}

/** shotSeconds: the longest a shot of `w` shows anything: a flight to range, then its effects. */
export function shotSeconds(t: ShotTable, w: WeaponShot): number {
  const fx = (id: string | undefined) => (id ? t.effects[id] : undefined)
  // A tracer's last profile, laid at the flight's end, lives its lifespan from there (`shotTracers3d`).
  const flight = w.flight.reduce((m, id) => Math.max(m, fx(id)?.deathDelay ?? 0, ...(fx(id)?.tracers ?? []).map((tr) => tr.delay[0] + tracerLifespan(tr))), 0)
  return burstSeconds(w) + Math.max(effectSeconds(fx(w.firing)), longestFlight(w) + Math.max(flight, effectSeconds(fx(w.impact))))
}

/**
 * cameraInput: the camera distance input (engine input 11) of system `s` of effect `e` at `distance`
 * units: the effect's camera distance curve over saturate((distance - min) / (max - min)), the range
 * the system's own when it overrides its level's (infinite-library camera-distance-curve.md,
 * 7d47666f: the particle programs take the value already computed, so the CPU's rule is INFERRED).
 * Most effects with an unset range [0, 0] carry a constant-1 curve, so they feed 1 whatever the
 * range does. INFERRED: an unset range saturates to 1 for any distance past its start (an identity
 * curve over it then feeds 1, as the constant-1 majority intends). Without a curve (an older
 * library) the identity.
 * The Frag's blasts (61b3e97b ground, 5251a763 airborne), CONFIRMED by both decoders (himap's and
 * the Library's `ParticleEffect.CameraCurve`): LOD 0 range [1, 120], curve identity 0 -> 1, so 0.008
 * at 2 u, 0.042 at 6, 0.092 at 12, 0.244 at 30. In 61b3e97b only systems 0 and 1's size (`in=11`,
 * 12 -> 15 and 10.5 -> 13) and the zero emission rates (`modifier 2`) read it; the smoke's and
 * flash's alpha name input 11 as their modifier input with modifier 0 (none), so it does not touch
 * them (`propertyAt`).
 */
export function cameraInput(e: ShotEffect, distance: number, s?: IdleSystem): number {
  const [a, b] = s?.cameraRange ?? e.cameraRange
  const t = b > a ? Math.min(1, Math.max(0, (distance - a) / (b - a))) : distance > a ? 1 : 0
  return e.cameraCurve ? propertyAt({ ...e.cameraCurve, modifier: 0 }, () => t) : t
}

/**
 * EXCEPTION (docs/EXCEPTIONS.md): the Frag's blast cloud, the two rising systems of its detonation
 * effe 5251a763 (system 3, the heat fireball, 0.85-1 s, size 1-1.3; system 5, the billowing lit
 * smoke, 1.5 s, size 1.6), plays `speed` times faster and draws at `size` of its tag's size, by
 * Jordan's call (2026-11-30: it "lingers just a little too long and gets slightly too large"). The
 * flat ring (systems 4 and 6), the flash, the distortion and the sparks play as read. Keyed by
 * effect and system index.
 */
export const DETONATION_CLOUD_EXCEPTIONS: Readonly<Record<string, { speed: number; size: number }>> = {
  '5251a763:3': { speed: 1.5, size: 0.8 },
  '5251a763:5': { speed: 1.5, size: 0.8 },
}

/** cloudSystem: system `s` at `size` of its own size (one copy per system and size). */
const CLOUD_SYSTEMS = new WeakMap<IdleSystem, IdleSystem>()
function cloudSystem(s: IdleSystem, size: number): IdleSystem {
  let c = CLOUD_SYSTEMS.get(s)
  if (!c || c.sizeScale !== (s.sizeScale || 1) * size) {
    c = { ...s, sizeScale: (s.sizeScale || 1) * size }
    CLOUD_SYSTEMS.set(s, c)
  }
  return c
}

const UP = new THREE.Vector3(0, 1, 0)
const DOWN = new THREE.Vector3(0, -1, 0)
/**
 * A detonation's decals look for their surface from DECAL_REACH_UP over the blast down to
 * DECAL_REACH under it (units). FILL: the game stamps on the surface the grenade touched; the film
 * does not say which, and a ground blast's point is the grenade's resting point, on or just over it.
 */
const DECAL_REACH_UP = 0.25
const DECAL_REACH = 0.75
const DECAL_FROM = new THREE.Vector3()
const DECAL_CAST = new THREE.Vector3()
const DECAL_DIR = new THREE.Vector3()
const SIDE = new THREE.Vector3(1, 0, 0)
const FX = new THREE.Vector3()
const FY = new THREE.Vector3()
const FZ = new THREE.Vector3()

/**
 * CarrierTrack: where an effect's carrier (a projectile, a player) was at effect age `age`, written in
 * `out` in the action root's space; false where it is not known. Its strips re-lay along it on a seek.
 */
export type CarrierTrack = (age: number, out: THREE.Vector3) => boolean

/** hasStrips: effect `fx` has a trail or contrail generator (one that needs an emitter path). */
function hasStrips(fx: ShotEffect | undefined): boolean {
  return !!fx?.generators?.some((x) => x.kind === 'trail' || x.kind === 'contrail')
}

/**
 * frameAlong writes in `out` the frame at `at` whose X is `x` (unit), its Y the world up made
 * perpendicular (FILL: the roll of a location's frame about its X is not read), Z = X × Y.
 */
export function frameAlong(at: THREE.Vector3, x: THREE.Vector3, out: THREE.Matrix4): THREE.Matrix4 {
  FX.copy(x).normalize()
  const up = Math.abs(FX.dot(UP)) > 0.99 ? SIDE : UP
  FY.copy(up).addScaledVector(FX, -FX.dot(up)).normalize()
  FZ.crossVectors(FX, FY)
  return out.makeBasis(FX, FY, FZ).setPosition(at)
}

const REFLECT = new THREE.Vector3()

/** impactAxis: the X of impact location `loc` (FILL, header): the normal, the flight, or its reflection. */
export function impactAxis(loc: string, normal: THREE.Vector3, dir: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  if (loc === LOC_FORWARD) return out.copy(dir)
  if (loc === LOC_REFLECTION) return out.copy(REFLECT.copy(dir).reflect(normal))
  return out.copy(normal)
}

/** The shot a frame draws: who fired what, from where, how long ago. */
export interface GameShot {
  e: ShotFxEntry
  /** The held weapon's library key. */
  key: string
  /** The shooter's player (third person), null for none. */
  xuid: string | null
  /** The camera is the shooter (first person). */
  firstPerson: boolean
  /**
   * The shooter's scope level at the shot (the viewer's own level rule, `zoomAt`): 0 unzoomed, n the
   * n-th zoom level. Read once, at the shot: what the firing effect's scale overrides see
   * (`firingScales`). Absent: 0.
   */
  zoomLevel?: number
  /** The flight's start and unit direction (the action root's space). */
  from: THREE.Vector3
  dir: THREE.Vector3
  /** Seconds since the shot (match time: a slowed playback slows it). */
  age: number
  /** The round's seed (default the shot record's). */
  seed?: number
  /**
   * The film places this shot's blast (its weapon's label declares `impact`: the flights layer plays
   * its detonation where the film says, `drawWeaponDetonation`): the impact at the aim's hit is not
   * drawn when the library has that detonation.
   */
  blastElsewhere?: boolean
  /**
   * The film publishes this shot's projectile flight (`doc.projectiles`): the flights layer carries its
   * flight effects on it (`drawShotFlight`), so the flight along the aim is not drawn here.
   */
  flightElsewhere?: boolean
  /**
   * Where the round lands when it hit a player (`shockBurst3d`): the point and the surface normal
   * there; absent, the flight is traced against the scenery.
   */
  target?: { point: THREE.Vector3; normal: THREE.Vector3 } | null
}

/** One drawn system, as the debug hook `window.__it3dGameShots` lists it. */
export interface GameShotDebugRow {
  effect: string
  system: number
  role: 'firing' | 'flight' | 'impact'
  particles: number
  /** A particle generator's row: its index in the effect's `generators` (`system` is then -1). */
  generator?: number
}

declare global {
  interface Window {
    __it3dGameShots?: readonly GameShotDebugRow[]
    /**
     * `filter`: narrows the merged rows to `weapon` and/or `charged` before the cap trims them, so a
     * charged shot still appears even once other shots have pushed it out of the plain (unfiltered)
     * log (`chargedFlightDebugLog`, round 3, fix/pp-core3).
     */
    __it3dShotFlightDebug?: (filter?: { weapon?: string; charged?: boolean }) => readonly ShotFlightDebugRow[]
  }
}

const DEBUG_HOOK = '__it3dGameShots'

/**
 * One effect id a live flight asked for, as `window.__it3dShotFlightDebug()` lists it: whether its
 * pool exists and draws (`ParticlePools.has`; false also for one permanently refused — see
 * `poolOf`'s console warnings for why, the one place that reason is logged today), its systems
 * count (from the library table, not the pool), its live particle count this call, the most
 * particles it has carried since this flight was armed (`FLIGHT_PEAK_ALIVE`), and the world
 * position its particles are emitted at (the flight's anchor, not the particle's own spread).
 */
export interface ShotFlightEffectDebug {
  id: string
  poolPresent: boolean
  systems: number
  liveCount: number
  peakAlive: number
  pos: [number, number, number]
  /**
   * Per-system draw facts (round 3, fix/pp-core3), read back from the pool's own instanced
   * attribute buffers (the values `ParticlePools.write` already computed this frame, not a
   * re-simulation): why a system with a live particle still draws nothing. Empty for a system whose
   * pool is not present (`poolPresent` false on that system's slot) or carries no live particle.
   */
  systemFacts: readonly ShotFlightSystemDebug[]
}

/**
 * One system's draw facts within a flight's effect, as `ShotFlightEffectDebug.systemFacts` lists it:
 * its kind (sprite billboard or mesh/mesh-shader quad, from `Pool.mode`), the instance count its pool
 * actually submitted this frame (`Pool.n`), its last live instance's world half-size (`Pool.bill`,
 * before the camera's scale), its alpha and color after every multiplier `ParticlePools.write`
 * applies (`Pool.color`'s xyz and w: tint, intensity, alpha curve, all already folded in), its blend
 * (additive or alpha, `blendIsAdditive`), whether its base texture has an image yet (`textureReady`:
 * false reads as a texture still downloading, not necessarily the cause), whether its program has
 * linked (`Pool.ready`), the mesh's own `visible` flag (`Pool.mesh.visible`: false with `n > 0` means
 * `ready` is still false), the near/far fade factor at the system's own anchor distance (0 to 1; 0
 * means the fragment shader discards every pixel, `particleDraw3d.ts` FRAGMENT `if (o <= 0.0) discard`),
 * and that anchor distance itself.
 */
export interface ShotFlightSystemDebug {
  si: number
  kind: 'sprite' | 'mesh'
  instanceCount: number
  worldHalfSize: [number, number]
  alpha: number
  color: [number, number, number]
  blend: 'additive' | 'alpha'
  textureReady: boolean
  programReady: boolean
  meshVisible: boolean
  nearFarFactor: number
  cameraDistance: number
}

/**
 * One live flight (a drawn shot still carrying its projectile), as
 * `window.__it3dShotFlightDebug()` lists it for the frame it was last drawn. `drawPath` is which
 * draw path drew it: `'action'` (`GameShotEffects.draw`, the action layer's own shots) or
 * `'flightsLayer'` (`drawShotFlight`, a film-published projectile the flights layer carries). A
 * charged shot (`charged: true`) that never got a `chargedVisualAsked: true` row never asked the
 * library for the core at all (the barrel pick, not the draw, is where it was dropped); one with
 * `chargedVisualAsked: true` but whose chargedVisual effect's `poolPresent` is false asked for it
 * and the pool refused it (console warning at the time, from `ParticlePools.poolOf`).
 */
export interface ShotFlightDebugRow {
  drawPath: 'action' | 'flightsLayer'
  /** The document frame this row was drawn at (round 2, fix/pp-core2: so a paused read can tell rows of different frames apart; -1 when the caller did not pass one). */
  frame: number
  /** `frame:slot` (`GameShot.e.frame`/`.slot`); `'?'` for the flights layer path, which carries no `ShotFxEntry`. */
  shotKey: string
  weapon: string
  slot: number
  charged: boolean
  /** `WeaponShot.chargedBarrel` when a charged barrel was chosen; 0 for barrel 0 (no charged barrel, or the shot was not charged). */
  barrelIndex: number
  effectIds: readonly string[]
  chargedVisualAsked: boolean
  effects: readonly ShotFlightEffectDebug[]
}

/**
 * The flight rows every `GameShotEffects` instance contributes to (round 2, fix/pp-core2): there
 * are at least two live instances in the running app (`ShotsLayer`'s own, and `Flights3dLayer`'s,
 * made `new GameShotEffects(ctx, undefined, false)` — `debug: false` so it does not fight over the
 * `__it3dGameShots` property). Round 1's hook recorded only inside `if (this.debug)`, so it never
 * saw a single row from `Flights3dLayer`'s instance — every shot `drawShotFlight` draws (every
 * weapon whose projectile flight the film publishes, the Plasma Pistol among them) was invisible to
 * it. The round 1 report's "never a row for slot 517" was that blind spot, not evidence the shot
 * was never drawn. Recording is now unconditional (every instance pushes here, `debug` or not), and
 * the window hook is read from this one shared, capped log instead of a per-instance array, so nothing
 * one instance draws goes dark. Capped at `SHOT_FLIGHT_DEBUG_MAX` (FIFO) so a paused read sees every
 * recent flight's frame, not just the latest frame's.
 */
const sharedFlightDebugLog: ShotFlightDebugRow[] = []
const SHOT_FLIGHT_DEBUG_MAX = 200

/**
 * chargedFlightDebugLog: every charged row (round 3, fix/pp-core3), its own small ring so a charged
 * shot's row survives after `SHOT_FLIGHT_DEBUG_MAX` other (uncharged) shots have pushed it out of
 * `sharedFlightDebugLog` — the Plasma Pistol's own charged shot is rare next to its plain ones.
 * `window.__it3dShotFlightDebug` merges both logs before applying its filter.
 */
const chargedFlightDebugLog: ShotFlightDebugRow[] = []
const CHARGED_FLIGHT_DEBUG_MAX = 64

/** The hit a shot's flight ends on, traced once: the point and normal, null for none within range. */
interface Hit {
  point: THREE.Vector3
  normal: THREE.Vector3
  length: number
}

const ANCHOR = new THREE.Matrix4()
const MARKER = new THREE.Matrix4()
/** A body marker's frame moved by a one-shot's shift (`drawOnBody`). */
const SHIFTED = new THREE.Matrix4()
const MARKER_Q = new THREE.Quaternion()
const ROOT_INV = new THREE.Matrix4()
const AT = new THREE.Vector3()
/** How deep carried effects nest (a child's own carriers), against a cycle in the data. */
const MAX_CARRIED_DEPTH = 3
/** `playCarried`'s scratch per nesting depth: a carrier's emitter frame and a carried particle's point (world space), and that point in the action root's space. */
const CARRIER_FRAME = Array.from({ length: MAX_CARRIED_DEPTH }, () => new THREE.Matrix4())
const CARRIED_AT = Array.from({ length: MAX_CARRIED_DEPTH }, () => new THREE.Vector3())
const CARRIED_LOCAL = Array.from({ length: MAX_CARRIED_DEPTH }, () => new THREE.Vector3())
/** The effect debug instrument's spawn count (`simulateOnce` `counts`), armed only. */
const DEBUG_COUNTS = { spawned: 0 }
const AXIS = new THREE.Vector3()
const CAM = new THREE.Vector3()
/** The camera and the anchor of a generators play (`genPlayOptions`); apart from CAM, which a caller may still hold. */
const GEN_CAM = new THREE.Vector3()
const GEN_ANCHOR = new THREE.Vector3()
/** A play's options without a camera (no `cameraPosition`): input 6 at 0. */
const GEN_NO_CAMERA: GenPlayOptions = {}

/**
 * genPlayOptions: the options of a particle generator play at `anchor` (world space) seen from
 * `camera` (world space, null when the scene has none): the camera's distance to the anchor, which
 * the pool turns into input 6, cameraDistanceNormalized (`genCameraInput`, the rule the shield
 * sparks' plays already follow). Without it input 6 stayed 0 on every shot, attached and grenade
 * generator, so a property of input 6 held its near value at any distance: the Plasma grenade's
 * resting sparks (effe e633fce7, overallInstanceScale on input 6, a cubic from 1 to 5) stayed at
 * their smallest size, 0.005 +- 0.0035 u. A new object per play: a GPU pool keeps a play's options
 * until its frame's update.
 */
export function genPlayOptions(anchor: THREE.Matrix4, camera: THREE.Vector3 | null): GenPlayOptions {
  if (!camera) return GEN_NO_CAMERA
  return { cameraDistance: camera.distanceTo(GEN_ANCHOR.setFromMatrixPosition(anchor)) }
}
const LIGHT_POS = new THREE.Vector3()
const LIGHT_COLOR = new THREE.Color()
/** A spread bolt's heading (`drawSpread`). */
const BOLT_DIR = new THREE.Vector3()
/** A trail generator's scale inputs (A, B): 1, the shots' (INFERRED, as `lights`). */
const TRAIL_SCALES = { scaleA: 1, scaleB: 1 }
/** The shots' flight frame: ANCHOR, placed before each play (`draw`); one function, not one per shot. */
const anchorFrame = (): THREE.Matrix4 => ANCHOR
/** The play-key memo (`playKey`): ids per effect, role and generator below KEY_IDS, ranks below KEY_RANKS (2^11 x 2^10 x 2^32 < 2^53). */
const KEY_IDS = 2048
const KEY_RANKS = 1024
/** The memo starts over past this many keys (one per play of a generator; a cache only). */
const KEY_MEMO_MAX = 65536
/** An effect's A and B scales when nothing gates it: 1 and 1. */
const UNIT_SCALES: Readonly<{ scaleA: number; scaleB: number }> = { scaleA: 1, scaleB: 1 }

/**
 * zoomLevelInput is the engine's `zoom_level` of a weapon with `levels` magnification levels held at
 * scope level `level` (0 unzoomed): (zoom byte + 1) / levels, the byte -1 when not zoomed, so
 * level / levels; 0 with no level (the MA40's 0 levels) or unzoomed. It steps, with no ramp between
 * (infinite-library firing-effect-scales.md, exe 0x140c1c338, CONFIRMED).
 */
export function zoomLevelInput(level: number, levels: number | undefined): number {
  if (!levels || levels <= 0 || !(level > 0)) return 0
  return Math.min(1, level / levels)
}

/**
 * firingScales: firing effect `fx`'s A and B scales for one shot of weapon `w`, its shooter at scope
 * level `zoomLevel` at the shot. The game's rule (infinite-library firing-effect-scales.md,
 * CONFIRMED): a firing effect is created with no scale function named by its caller, so the effect
 * creator evaluates the effe root's own scale overrides (`scaleAOverride`, `scaleBOverride`) on the
 * weapon, once, at creation; with no override the scale stays 1, and a name nothing exports reads 0
 * (the Shock Rifle's and Skewer's B, 3d52840a: their first-person flash draws at the hip). The
 * imports the view feeds: `zoom_level` (`zoomLevelInput`), and `precision_aim_percent` at the hip,
 * 0 (the Bulldog's size is 1 at the hip, the Mangler's third-person alpha 1). A chain that reaches
 * any other import (`precision_aim_percent` while zoomed, its ramp; `primary_ammunition` at a shot)
 * is not fed and its scale stays 1 (`fedScale`; OPEN, docs/TODO.md): 1 is the Needler's on a full
 * magazine. BR75 (54e44bf4, B = min(1, 40 x zoom_level)): hip B 0, the first-person flash's alpha
 * 1 - curve(0); scoped B 1, the flash hidden in the scope. MA40 (0 levels): B 0 always.
 */
export function firingScales(fx: ShotEffect, w: WeaponShot, zoomLevel: number): Readonly<{ scaleA: number; scaleB: number }> {
  if (!fx.scaleAOverride && !fx.scaleBOverride) return UNIT_SCALES
  const fns = w.functions ?? []
  const imports: Record<string, number> = { zoom_level: zoomLevelInput(zoomLevel, w.zoomLevels) }
  if (!(zoomLevel > 0)) imports.precision_aim_percent = 0
  return {
    scaleA: fx.scaleAOverride ? fedScale(fns, imports, fx.scaleAOverride) ?? 1 : 1,
    scaleB: fx.scaleBOverride ? fedScale(fns, imports, fx.scaleBOverride) ?? 1 : 1,
  }
}
/**
 * The one inputs object every system's simulation reads (`system`, `drawAttached`, the placed
 * shots): `simulateOnce`/`simulateSystem` read it only during the call and keep nothing, so it is
 * refilled per call instead of made per call (per-frame garbage, docs/TODO.md "5. Spikes").
 */
const SIM_INPUTS: EffectInputs = { scaleA: 1, scaleB: 1, cameraDistance: 0, worldToEmitter: undefined, teamColor: undefined }

/** simInputs refills `SIM_INPUTS` (no world rotation: a shot's frame) and returns it. */
function simInputs(scaleA: number, scaleB: number, cameraDistance: number, teamColor?: readonly [number, number, number]): EffectInputs {
  SIM_INPUTS.scaleA = scaleA
  SIM_INPUTS.scaleB = scaleB
  SIM_INPUTS.cameraDistance = cameraDistance
  SIM_INPUTS.teamColor = teamColor
  return SIM_INPUTS
}
const MOMENT_AT = new THREE.Vector3()
const UNIT = new THREE.Vector3(1, 1, 1)
/** `drawShotFlight`'s scratch: the flight's heading, its frame and that frame's turn. */
const FLIGHT_DIR = new THREE.Vector3()
const FLIGHT_FRAME = new THREE.Matrix4()
const FLIGHT_TURN = new THREE.Quaternion()
const Y_AXIS = new THREE.Vector3(0, 1, 0)
const HEADING = new THREE.Quaternion()
const ANCHOR_TURN = new THREE.Quaternion()
/** `drawPadItem`'s scratch: the attachment marker's place and turn in the action root's space, and the marker's own turn. */
const PAD_AT = new THREE.Vector3()
const PAD_TURN = new THREE.Quaternion()
const PAD_MARKER_Q = new THREE.Quaternion()
/** The pad item flares' and lights' scratch: the eye, its forward, the root's inverse, a marker's world point, a light's color. */
const PAD_CAM = new THREE.Vector3()
const PAD_CAM_FORWARD = new THREE.Vector3()
const PAD_ROOT_INV = new THREE.Matrix4()
const PAD_WORLD = new THREE.Vector3()
const PAD_LIGHT_COLOR = new THREE.Color()
/** A moving lens flare's marker forward (world space), handed to `LevelLensFlares3d.place`. */
const FLARE_FORWARD = new THREE.Vector3()

/**
 * markerTurn: the frame of an effect played at a model's marker, in the action root's axes (GLB
 * convention, the effect anchors' own: identity upright, x forward): the model turned by its
 * heading `headingDeg` (Halo yaw, degrees: a turn about three's y by the same angle), times the
 * marker's rotation `q` on the model (x, y, z, w; GLB axes). Null without `q` (an older library).
 */
export function markerTurn(q: readonly number[] | undefined, headingDeg: number, out: THREE.Quaternion): THREE.Quaternion | null {
  if (!q || q.length !== 4) return null
  HEADING.setFromAxisAngle(Y_AXIS, THREE.MathUtils.degToRad(headingDeg))
  return out.set(q[0], q[1], q[2], q[3]).normalize().premultiply(HEADING)
}
/** A beam's goal frame (world space). */
const GOAL = new THREE.Matrix4()
/** Where a shot ends (its hit or its range), the goal of its firing beams. */
const END = new THREE.Vector3()

/**
 * The translocator roles the view draws (`TranslocatorShot.roles`; when each plays: infinite-library
 * docs/research/translocator.md): the anchor's at the initiate, the owner's at the teleport, the
 * tether at the teleport (its cheap light and its three beam generators, drawTranslocatorTether), the ready
 * effect on the anchor, and the active effect on the owner. The sound-only ones are left out.
 */
export const TRANSLOCATOR_DRAWN_ROLES = ['anchorInitiateTeleport', 'ownerCompleteTeleport', 'teleportTether', 'ready', 'active'] as const

/**
 * The location `replace` (54b94882): the marker the caller passes (infinite-library
 * levl-effect-matrix.md). A system at another location (the active effect's 9e243f89, unresolved)
 * has no marker the view can place.
 */
export const LOC_REPLACE = '54b94882'

/** Rows are kept from the first call of `window.__it3dShotFlightDebug` on: building them for every flight of every picture costs. */
let flightDebugAsked = false

/**
 * installShotFlightDebug publishes `window.__it3dShotFlightDebug` once per page. It is made here,
 * at module scope, never inside the constructor: an arrow made there shares the constructor's
 * scope, `ctx` with it, and the window kept the first match's whole map model alive (its
 * `ground.pickables`) for the page's life (heap snapshot on rc.8, 2026-12-08).
 */
function installShotFlightDebug(): void {
  if (typeof window === 'undefined' || window.__it3dShotFlightDebug) return
  window.__it3dShotFlightDebug = (filter) => {
    flightDebugAsked = true
    // Charged rows merged in by `shotKey`/`frame` identity, so a row both logs carry (every
    // charged row is pushed to both) is not doubled.
    const seen = new Set<string>()
    const rows: ShotFlightDebugRow[] = []
    for (const row of [...chargedFlightDebugLog, ...sharedFlightDebugLog]) {
      const key = `${row.drawPath}:${row.frame}:${row.shotKey}:${row.weapon}:${row.slot}`
      if (seen.has(key)) continue
      seen.add(key)
      if (filter?.weapon !== undefined && row.weapon !== filter.weapon) continue
      if (filter?.charged !== undefined && row.charged !== filter.charged) continue
      rows.push(row)
    }
    return rows
  }
}

/**
 * GameShotEffects —the game's shot effects of the weapons the library reads (header). Owned by the
 * shots layer: `begin` and `end` frame its pools with the layer's, `draw` draws one shot and answers
 * false when the library has nothing for its weapon (the layer then draws its own look).
 */
export class GameShotEffects {
  private readonly ctx: ActionContext
  private readonly fetchJson?: FetchJson
  private table: IndexField<ShotTable> | null = null
  private files: EffectFiles | null = null
  private readonly pools: ParticlePools
  private readonly gens: GeneratorPools
  /** The trail-kind generators (`trailGenerators3d`). */
  private readonly trails: Trails
  /** The contrail-kind generators (`contrailGenerators3d`): the Frag's and the Plasma's flight trails. */
  private readonly contrails: Contrails
  /** The lit particle generators (`litGenerators3d`): the Dynamo's blast chunks. */
  private readonly lit: LitGenerators
  /** The beam-kind generators (eamGenerators3d): the translocator's tether. */
  private readonly beams: Beams
  /** The decals the detonations stamp (`effectDecals3d`): the Frag's scorch. */
  private readonly decals: EffectDecals
  /** The tracer parts (`shotTracers3d`): the S7's smoke trail. */
  private readonly tracers: ShotTracers
  /** Per blast point (the flights layer keeps one per blast), the surface its decals stamp on. */
  private readonly decalPlaces = new WeakMap<THREE.Vector3, { version: number; hit: { point: THREE.Vector3; normal: THREE.Vector3 } | null }>()
  /** Per flight start (the shots layer keeps one per shot and view), its hit. */
  private readonly hits = new WeakMap<THREE.Vector3, Hit | null>()
  private readonly particles: LiveParticle[] = []
  /** The map's ground under emission shape 6's particles (`FrameGroundProbe`), made at its first cast; null without a map. */
  private probe: FrameGroundProbe | null = null
  private groundProbe(frame: THREE.Matrix4): FrameGroundProbe | undefined {
    if (!this.ctx.ground) return undefined
    return (this.probe ??= new FrameGroundProbe(this.ctx.ground)).at(frame)
  }
  /** The carriers' particles, one array per nesting depth (`playCarried`), apart from `particles`, which each child's systems fill. */
  private readonly carried: LiveParticle[][] = Array.from({ length: MAX_CARRIED_DEPTH }, () => [])
  private readonly debugRows: GameShotDebugRow[] = []
  /** Per pool id, the most live particles it has carried since this instance was made (`window.__it3dShotFlightDebug`'s `peakAlive`). */
  private readonly peakAlive = new Map<string, number>()
  /** Per effect and role, its CPU cost row (`costOf`, `effectCost3d`). */
  private readonly costs = new WeakMap<ShotEffect, Map<string, CostRow>>()
  /**
   * The debug hook has been read: rows are recorded from then on (each frame's list is garbage
   * otherwise). The first read of `window.__it3dGameShots` turns it on and lists nothing; read it
   * again after a frame.
   */
  private debugWatched = false
  /** The fade instrument's rows of this frame (`effectDebug3d`, recorded only once it is armed). */
  private readonly fadeRows: EffectDebugSystem[] = []
  private readonly unregisterFadeRows: () => void
  /**
   * Per effect, its systems' pool ids (`<effect>:<system index>`), made once instead of a template
   * string per system per frame. Keyed by the effect (the table's object), not the system: a cloud
   * system (`cloudSystem`) and an effect id two table entries share must keep finding the one pool
   * made at load under that id.
   */
  private readonly poolKeys = new WeakMap<ShotEffect, string[]>()
  /** The play-key memo (`playKey`): per effect and role, its generators' first id; the keys by number. */
  private readonly keyBase = new Map<ShotEffect, Map<string, number>>()
  private keyNext = 0
  private readonly keys = new Map<number, string>()
  private life: { of: ShotTable; seconds: number } | null = null
  private detonationLife: { of: ShotTable; seconds: number } | null = null
  /**
   * The pad items' lens flares (the Active Camo's and the Overshield's, `PadItemShot.flares`), drawn
   * as the gadgets' (`LevelLensFlares3d` in its moving mode, the map flares' sprite program, weighing
   * and occlusion test): made at load and hidden (`preparePadItemFlares`), placed by `drawPadItem`,
   * weighed in `end`; null while none is made.
   */
  private padFlares: LevelLensFlares3d | null = null
  private padFlaresOccluded: FlareOccluded | null = null

  private readonly debug: boolean

  /** `debug`: this instance publishes the debug hook (one per scene: the shots layer's). */
  constructor(ctx: ActionContext, fetchJson?: FetchJson, debug = true) {
    this.ctx = ctx
    this.fetchJson = fetchJson
    this.debug = debug
    this.pools = new ParticlePools(ctx.root, debug ? 'game-shot-effect' : 'game-grenade-effect', {
      sun: () => ctx.sunLight?.() ?? null,
      envAt: (p) => ctx.probeAt?.(p) ?? null,
    // Style 10 (quads and meshes) on the emitter's Y and Z, the reading of the particle-model vertex
    // program the placed effects use (particleDraw3d STYLE_TEN_YZ, CONFIRMED there); the X/Z basis
    // (MESH_LOCAL) was fitted to the Energy Sword's idle plasma and stays with the idle pools. 19
    // shot systems are style 10: muzzle effects 57d43f00, aeb2f380, 798e1510, 4c94fd24 and the
    // translocator anchor 6f791d23 (its disk 5b759074 among them); no grenade effect. NOT SEEN LIVE.
    // firstPersonSquish: a first-person-only system (camera mode 1) draws only for the viewer's own
    // instance (`systemShown`: the firing effect on the first-person rig, an effect on the followed
    // player's own body), so its pool is a first-person pool, depth-tested squished like the rig
    // (`firstPersonPool`, infinite-library oddball-fp-depth.md 1.2-1.4). Unsquished, every muzzle
    // flame pixel in front of the barrel lost the depth test to the rig drawn at 0.85 of its depth:
    // the BR75's and MA40's first-person flames (effe 54e44bf4 systems 0 and 1, at primary_trigger and
    // the brake ports 4372ce4c) sit on the barrel's own silhouette.
    }, true, meshAxisRule('shot'), true)
    // The lit generators (GEN_LIT_SHADERS: the Frag's surface debris 62830502) read the same light.
    this.gens = new GeneratorPools(ctx.root, debug ? 'game-shot-generator' : 'game-grenade-generator', ctx.particleCast ?? null, true, false, {
      sun: () => ctx.sunLight?.() ?? null,
      envAt: (p) => ctx.probeAt?.(p) ?? null,
    })
    this.trails = new Trails(ctx.root, null, {
      sun: () => ctx.sunLight?.() ?? null,
      envAt: (p) => ctx.probeAt?.(p) ?? null,
    })
    this.contrails = new Contrails(ctx.root)
    this.lit = new LitGenerators(ctx.root, debug ? 'game-shot-lit' : 'game-grenade-lit', ctx.particleCast ?? null, {
      sun: () => ctx.sunLight?.() ?? null,
      envAt: (p) => ctx.probeAt?.(p) ?? null,
    })
    this.beams = new Beams(ctx.root, debug ? 'game-shot-beam' : 'game-grenade-beam')
    this.decals = new EffectDecals(ctx.root, debug ? 'game-shot-decal' : 'game-grenade-decal')
    this.tracers = new ShotTracers(ctx.root)
    this.unregisterFadeRows = registerEffectDebug(() => this.fadeRows)
    if (debug && typeof window !== 'undefined') {
      Object.defineProperty(window, DEBUG_HOOK, {
        configurable: true,
        enumerable: false,
        get: () => {
          this.debugWatched = true
          return this.debugRows.slice()
        },
      })
    }
    // Registered once, not per instance (round 2, fix/pp-core2): every GameShotEffects instance,
    // `debug` or not, records into `sharedFlightDebugLog` (`recordFlightDebug`).
    installShotFlightDebug()
  }

  /**
   * recordFlightDebug pushes one `window.__it3dShotFlightDebug` row for a flight `draw` or
   * `drawShotFlight` just drew: `ids` is every effect id asked for (the flight, then the
   * chargedVisual when one was asked for); `pos` is ANCHOR's world position at the time of the
   * call (read once, shared by every effect id: they are all drawn at the same frame).
   */
  private recordFlightDebug(
    drawPath: ShotFlightDebugRow['drawPath'], frame: number, shotKey: string, weapon: string, slot: number,
    charged: boolean, barrelIndex: number, ids: readonly string[], chargedVisualAsked: boolean, t: ShotTable,
  ): void {
    if (!flightDebugAsked) return
    const pos: [number, number, number] = [ANCHOR.elements[12], ANCHOR.elements[13], ANCHOR.elements[14]]
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    const cameraDistance = camera ? camera.distanceTo(AT.set(pos[0], pos[1], pos[2])) : 0
    const effects = ids.map((id): ShotFlightEffectDebug => {
      const fx = t.effects[id] ?? { effect: id, cameraRange: [0, 0] as [number, number], deathDelay: 0, systems: [] }
      const key = this.poolKey(fx, 0)
      // Every system of this effect shares its own pool id (`poolKey`'s `${effect}:${si}`); the
      // peak/liveCount census sums every system (round 3, fix/pp-core3: the per-system facts below
      // report each one by its own `si` instead).
      const systems = fx.systems.length
      let poolPresent = false
      let liveCount = 0
      const systemFacts: ShotFlightSystemDebug[] = []
      for (let si = 0; si < Math.max(1, systems); si++) {
        const k = this.poolKey(fx, si)
        if (this.pools.has(k)) poolPresent = true
        const count = this.pools.liveCount(k)
        liveCount += count
        const pool = this.pools.poolAt(k)
        const s = fx.systems[si]
        if (!pool || !s || count <= 0) continue
        const i = count - 1
        const nearFar = nearFarOf(s)
        const nf = nearFar.y > 0 ? Math.min(1, Math.max(0, (cameraDistance - nearFar.x) / nearFar.y)) : 1
        const ff = nearFar.w > 0 ? Math.min(1, Math.max(0, (nearFar.z - cameraDistance) / nearFar.w)) : 1
        const mat = pool.mesh.material as THREE.ShaderMaterial
        const base = mat.uniforms.uBase?.value as THREE.Texture | undefined
        systemFacts.push({
          si,
          kind: isMeshMode(pool.mode) ? 'mesh' : 'sprite',
          instanceCount: count,
          worldHalfSize: [pool.bill.getX(i), pool.bill.getY(i)],
          alpha: pool.color.getW(i),
          color: [pool.color.getX(i), pool.color.getY(i), pool.color.getZ(i)],
          blend: blendIsAdditive(s.render.blendMode) ? 'additive' : 'alpha',
          textureReady: !!base?.image,
          programReady: pool.ready,
          meshVisible: pool.mesh.visible,
          nearFarFactor: nf * ff,
          cameraDistance,
        })
      }
      const peak = Math.max(this.peakAlive.get(key) ?? 0, liveCount)
      this.peakAlive.set(key, peak)
      return { id, poolPresent, systems, liveCount, peakAlive: peak, pos, systemFacts }
    })
    const row: ShotFlightDebugRow = { drawPath, frame, shotKey, weapon, slot, charged, barrelIndex, effectIds: ids, chargedVisualAsked, effects }
    sharedFlightDebugLog.push(row)
    if (sharedFlightDebugLog.length > SHOT_FLIGHT_DEBUG_MAX) sharedFlightDebugLog.splice(0, sharedFlightDebugLog.length - SHOT_FLIGHT_DEBUG_MAX)
    // Charged rows get their own ring too (round 3, fix/pp-core3), so a rare charged shot's row is
    // not pushed out by a flood of plain ones before anyone reads it.
    if (charged) {
      chargedFlightDebugLog.push(row)
      if (chargedFlightDebugLog.length > CHARGED_FLIGHT_DEBUG_MAX) chargedFlightDebugLog.splice(0, chargedFlightDebugLog.length - CHARGED_FLIGHT_DEBUG_MAX)
    }
  }

  /** poolKey: the pool id of system `si` of `fx` (`poolKeys`). */
  private poolKey(fx: ShotEffect, si: number): string {
    let keys = this.poolKeys.get(fx)
    if (!keys) {
      keys = fx.systems.map((_, i) => `${fx.effect}:${i}`)
      this.poolKeys.set(fx, keys)
    }
    return keys[si] ?? `${fx.effect}:${si}`
  }

  begin(): void {
    this.pools.begin()
    this.gens.begin()
    this.trails.begin()
    this.contrails.begin()
    this.lit.begin()
    this.beams.begin()
    this.decals.begin()
    this.tracers.begin()
    this.debugRows.length = 0
    this.fadeRows.length = 0
  }

  end(): void {
    this.pools.end()
    this.gens.end()
    this.trails.end()
    this.contrails.end()
    this.lit.end()
    this.beams.end()
    this.decals.end()
    this.tracers.end()
    this.updatePadFlares()
  }

  /** updatePadFlares weighs and draws the pad item flares placed this frame (`drawPadItem`); the rest are hidden. */
  private updatePadFlares(): void {
    const flares = this.padFlares
    if (!flares) return
    const camera = this.ctx.cameraPosition?.(PAD_CAM) ?? null
    const forward = this.ctx.cameraForward?.(PAD_CAM_FORWARD) ?? null
    if (!camera || !forward) {
      flares.hide()
      return
    }
    const cast = this.ctx.particleCast
    // `PAD_CAM` is the eye every frame, so the occlusion test is made once (as the gadget flares').
    this.padFlaresOccluded ??= cast ? particleCastOccluded(cast, PAD_CAM, this.ctx.sightBlocked) : () => false
    const fov = (this.ctx.levelEffectsCamera?.() as THREE.PerspectiveCamera | null | undefined)?.fov
    this.ctx.root.updateWorldMatrix(true, false)
    PAD_ROOT_INV.copy(this.ctx.root.matrixWorld).invert()
    flares.update(this.ctx.root.matrixWorld, PAD_ROOT_INV, camera, forward, this.padFlaresOccluded, fov)
  }

  /** effectFiles: the weapon library's effect files (fx-*), made on first use; null without a library. */
  private effectFiles(): EffectFiles | null {
    const base = this.ctx.weaponLibrary?.() ?? null
    if (!base) return null
    if (!this.files) this.files = new EffectFiles(base)
    return this.files
  }

  /** shotTable: the library's table, null before it is read (the first call starts the read). */
  private shotTable(): ShotTable | null {
    const base = this.ctx.weaponLibrary?.() ?? null
    if (!base) return null
    this.effectFiles()
    if (!this.table) this.table = new IndexField(base, parseShotEffects, this.fetchJson)
    return this.table.get()
  }

  /** readTable: the library's table once its read settles (starts it); null without a library or when unreadable. */
  async readTable(): Promise<ShotTable | null> {
    this.shotTable()
    return this.table ? this.table.read() : null
  }

  /**
   * prepareShots makes, at load, the pools of the effects weapons `keys` fire (firing, flight,
   * impact), so the warm-up compiles and draws them (`warmDrawn`). Made at the first play instead,
   * each froze the view at its first draw after ready (CLAUDE.md, "Anything new that draws").
   * Every further barrel's flight and chargedVisual effects are made too (LOCAL-CHANGE,
   * fix/charged-shot): a charged shot can land on any play, so its barrel's pools cannot wait for
   * its first play.
   */
  async prepareShots(keys: Iterable<string>): Promise<void> {
    const t = await this.readTable()
    if (!t) return
    const effects = new Set<ShotEffect>()
    for (const key of keys) {
      const w = t.weapons[key]
      if (!w) continue
      for (const id of [w.firing, ...w.flight, w.impact]) if (id && t.effects[id]) effects.add(t.effects[id])
      for (const b of w.barrels ?? []) {
        for (const id of b.flight) if (t.effects[id]) effects.add(t.effects[id])
        if (b.chargedVisual && t.effects[b.chargedVisual]) effects.add(t.effects[b.chargedVisual])
      }
    }
    await Promise.all([...effects].map((fx) => this.prepareEffect(fx, false)))
  }

  /**
   * prepareGrenades: `prepareShots` for the grenades of `ranks` (their flight and detonation
   * effects) and those lying on dispensers, `idleRanks` (their equipment's effects, `drawGrenadeIdle`);
   * `'all'`: every rank the table carries.
   */
  async prepareGrenades(ranks: Iterable<number> | 'all', idleRanks: Iterable<number> | 'all' = []): Promise<void> {
    const t = await this.readTable()
    if (!t) return
    const effects = new Map<ShotEffect, boolean>()
    for (const rank of idleRanks === 'all' ? Object.keys(t.grenades).map(Number) : idleRanks) {
      for (const id of t.grenades[String(rank)]?.idle ?? []) if (t.effects[id]) effects.set(t.effects[id], false)
    }
    for (const rank of ranks === 'all' ? Object.keys(t.grenades).map(Number) : ranks) {
      const g = t.grenades[String(rank)]
      if (!g) continue
      for (const id of g.flight) if (t.effects[id]) effects.set(t.effects[id], false)
      for (const fx of [...grenadeDetonationsOf(t, rank, true), ...grenadeDetonationsOf(t, rank, false)]) effects.set(fx, true)
      const started = g.roles?.detonationStarted
      if (started && t.effects[started]) effects.set(t.effects[started], true)
    }
    await Promise.all([...effects].map(([fx, detonation]) => this.prepareEffect(fx, detonation, true)))
  }

  /**
   * prepareTranslocator makes, at load, the pools of the Quantum Translocator's drawn effects (its
   * anchor's attachments and the teleport roles `TRANSLOCATOR_DRAWN_ROLES`), for a match whose film
   * places an anchor or teleports (`Equipment3dLayer.prepareEffects`).
   */
  async prepareTranslocator(): Promise<void> {
    const t = await this.readTable()
    const tl = t?.translocator
    if (!t || !tl) return
    const ids = new Set<string>(tl.anchorEffects.map((e) => e.effect))
    for (const r of TRANSLOCATOR_DRAWN_ROLES) {
      const id = tl.roles[r]
      if (id) ids.add(id)
    }
    await Promise.all([...ids].filter((id) => t.effects[id]).map((id) => this.prepareEffect(t.effects[id], false)))
  }

  /** translocator: the library's translocator entry, null before the table is read or without one. */
  translocator(): TranslocatorShot | null {
    return this.shotTable()?.translocator ?? null
  }

  /** bodyMarkers: the instances of the Spartan body marker `name` (`heldEquipment3d`), empty before the table is read or without one. */
  bodyMarkers(name: string): readonly BodyMarker[] {
    return this.shotTable()?.bodyMarkers?.get(name) ?? []
  }
  /**
   * drawTranslocatorAnchor draws the effects the translocator's anchor attaches, looping, on the
   * anchor whose origin is `origin` (the action root's space), `age` seconds since it was placed: each
   * at its attachment marker on the anchor's model (c510bc96, measured straight above the origin,
   * 0.5 u, so the anchor's turn does not move it), its A and B scales its object functions' values
   * (constants on bloc 8d85ecff: 6f791d23 at 1 and 1, c225d16f at 1 and 1 - 1). INFERRED: the
   * systems' own location (54b94882) is not on the anchor's model, so they play at the attachment
   * marker, the fallback the idle generators already take (`weaponIdleEffects3d`). False without an
   * entry.
   */
  drawTranslocatorAnchor(origin: THREE.Vector3, age: number, seed: number, headingDeg = 0): boolean {
    const t = this.shotTable()
    const tl = t?.translocator
    if (!t || !tl || tl.anchorEffects.length === 0) return false
    tl.anchorEffects.forEach((a, i) => {
      if (!t.effects[a.effect]) return
      const scales = { scaleA: functionValue(tl.anchorFunctions, {}, a.scaleA), scaleB: functionValue(tl.anchorFunctions, {}, a.scaleB) }
      if (scales.scaleA <= 0) return
      const off = tl.anchorMarkers[a.marker] ?? [0, 0, 0]
      MOMENT_AT.set(origin.x + off[0], origin.y + off[1], origin.z + off[2])
      this.drawAttached(t, [a.effect], MOMENT_AT, age, seed, 500 + i * 8, scales, markerTurn(tl.anchorMarkerRotations?.[a.marker], headingDeg, ANCHOR_TURN))
    })
    return true
  }

  /**
   * drawTranslocatorActive draws the translocator's active effect (86f92e61: force looping, one 2 s
   * `idle` event) on its owner, `age` seconds since the anchor was placed; `firstPerson`: the camera
   * is the owner's own eyes (its cheap lights are one per view).
   *
   * Each system plays at its location's marker on the owner's animated skeleton (`frames`, world
   * matrices, one per marker instance; `TranslocatorShot.activeLocations`, decoder CONFIRMED):
   * `replace` at fx_root (b_pelvis), 9e243f89 at fx_leg, whose four instances (each thigh and calf,
   * x along the limb) each play it. INFERRED: the engine plays a location at every instance of a
   * multi-instance marker. A location with no frame (none drawn: in first person the rig has no
   * pelvis or legs, and the game shows none) draws nothing. Without `frames` (an older library), the
   * `replace` systems play at `at` (the owner's fx_root, the action root's space) in the frame `turn`
   * (`markerTurn`, null: world axes) and the others do not draw.
   *
   * The lights and generators play at the first `replace` frame, else at `at`. Scale B: the effect
   * names an override (847274c8, unresolved) and no default, so it is fed 1, the value an unbound
   * scale has everywhere else in this file (INFERRED); most emission rates read it (input 14, 0 to 6
   * a second). False without it.
   */
  drawTranslocatorActive(at: THREE.Vector3, age: number, seed: number, firstPerson: boolean, turn: THREE.Quaternion | null = null, frames: ((location: string) => readonly THREE.Matrix4[]) | null = null): boolean {
    const t = this.shotTable()
    const id = t?.translocator?.roles.active
    const fx = id ? t?.effects[id] : undefined
    if (!fx || !this.effectFiles()) return false
    this.drawOnBody(fx, at, age, seed, firstPerson, turn, frames, 700)
    return true
  }

  /**
   * prepareShieldDepleted makes, at load, the pools of the broken shield's depleted loop, for a match
   * whose film has a shield at zero on a living player (`Equipment3dLayer.prepareEffects`).
   */
  async prepareShieldDepleted(): Promise<void> {
    const t = await this.readTable()
    const id = t?.shieldDepleted?.effect
    if (t && id && t.effects[id]) await this.prepareEffect(t.effects[id], false)
  }

  /** shieldDepleted: the library's depleted loop, null before the table is read or without one. */
  shieldDepleted(): ShieldBodyEffect | null {
    return this.shotTable()?.shieldDepleted ?? null
  }

  /**
   * drawShieldDepleted draws the broken shield's depleted loop (5f5e948b: one 2 s event, looping
   * while the biped's shield_depleted export holds, off with body_vitality; infinite-library
   * shield-break.md §1.4) on a player `age` seconds after the shield reached zero, the loop starting
   * then (every delay and starting count is 0, so nothing is alive at age 0): each system at
   * its location's body marker (`frames`, world matrices per marker instance, as the translocator's
   * active effect), the flicker light (gldf d5a81b7b) at fx_root. A location with no drawn frame
   * draws nothing (in first person the viewer's own body is mostly not drawn). `team`: the player's
   * team color (linear RGB), the color all nine emitters and the light take (tint override 3: seven
   * replace their white tint with it, the two at fx_root and the light multiply it). False without it.
   */
  drawShieldDepleted(age: number, seed: number, firstPerson: boolean, frames: (location: string) => readonly THREE.Matrix4[], team: readonly [number, number, number] | null = null): boolean {
    const t = this.shotTable()
    const id = t?.shieldDepleted?.effect
    const fx = id ? t?.effects[id] : undefined
    if (!fx || !this.effectFiles()) return false
    if (frames(LOC_REPLACE).length === 0 && fx.systems.every((s) => frames(s.location).length === 0)) return true
    this.drawOnBody(fx, null, age, seed, firstPerson, null, frames, 720, team, null, true)
    return true
  }

  /**
   * prepareShieldBreak makes, at load, the pools of the shield break's particle systems, for a match
   * whose film has a shield dropping to zero (`Equipment3dLayer.prepareEffects`).
   */
  async prepareShieldBreak(): Promise<void> {
    const t = await this.readTable()
    const id = t?.shieldBreak?.effect
    if (t && id && t.effects[id]) await this.prepareEffect(t.effects[id], false)
  }

  /** shieldBreak: the library's break effect, null before the table is read or without one. */
  shieldBreak(): ShieldBodyEffect | null {
    return this.shotTable()?.shieldBreak ?? null
  }

  /** shieldBreakSeconds: how long the break effect can show anything once played (0 without it). */
  shieldBreakSeconds(): number {
    const t = this.shotTable()
    const id = t?.shieldBreak?.effect
    return id ? effectSeconds(t?.effects[id]) : 0
  }

  /**
   * drawShieldBreak draws the shield break's particle systems and light (85659616, the "shield"
   * damage section's instant response at threshold 0; infinite-library shield-break.md §1.3) ONCE on
   * a player, `age` seconds after the shield reached zero: its events run in parallel from the
   * start (lodFlags 0x2, every delay 0), so each system plays as a one-shot (`simulateOnce`) at its
   * location's body marker (all four at fx_root). A world-coordinate system (the event 1 flashes)
   * stays where it was born: its frame is moved by `shift` (world units, the body's displacement
   * from the break to now; INFERRED: the marker's turn since the break is not undone, the flashes
   * are camera-facing sprites). Its generator (efge 309c8665, the GPU sparks) is not drawn: the
   * sparks layer is off by Jordan's call (actionLayers3d), and its shell (efge a00a8394) is the body
   * shell's (bodyShell3d). `team`: the player's team color, the color three of the four systems
   * (tint override 3, replacing their tint) and the light (gldf 8774ea5c, override 3) take; the
   * distortion system (override 0) is not drawn by the view (`programOf`). False without it.
   */
  drawShieldBreak(age: number, seed: number, firstPerson: boolean, frames: (location: string) => readonly THREE.Matrix4[], shift: THREE.Vector3 | null, team: readonly [number, number, number] | null = null): boolean {
    const t = this.shotTable()
    const id = t?.shieldBreak?.effect
    const fx = id ? t?.effects[id] : undefined
    if (!fx || !this.effectFiles()) return false
    if (frames(LOC_REPLACE).length === 0 && fx.systems.every((s) => frames(s.location).length === 0)) return true
    this.drawOnBody(fx, null, age, seed, firstPerson, null, frames, 740, team, { shift })
    return true
  }

  /**
   * prepareEquipmentActivate makes, at load, the pools of the activate effects of the equipment
   * families `families` (the ones the film's players use, `Equipment3dLayer.prepareEffects`).
   */
  async prepareEquipmentActivate(families: readonly string[], holders: readonly { family: string; slot: number }[] = []): Promise<void> {
    const t = await this.readTable()
    if (!t?.equipmentActivate) return
    const made: Promise<void>[] = []
    for (const family of new Set(families)) {
      const id = t.equipmentActivate[family]?.effect
      if (id && t.effects[id]) made.push(this.prepareEffect(t.effects[id], false))
    }
    // Each activate effect's lens flares (the camo's 9e681ef4), hidden, one moving source per
    // flare and holder that uses the family (`drawEquipmentActivate` places them): made here, at
    // load, never at the first use.
    const base = this.ctx.weaponLibrary?.() ?? null
    if (base) {
      for (const { family, slot } of holders) {
        t.equipmentActivate[family]?.flares?.forEach((f, fi) => {
          this.padFlares ??= new LevelLensFlares3d(this.ctx.root, base, '', false)
          this.padFlares.buildMoving(activateFlareKey(family, fi, slot), f.flare)
        })
      }
    }
    await Promise.all(made)
  }

  /** equipmentActivate: family `family`'s activate effect, null before the table is read or without one. */
  equipmentActivate(family: string): ShieldBodyEffect | null {
    return this.shotTable()?.equipmentActivate?.[family] ?? null
  }

  /** equipmentActivateSeconds: how long family `family`'s activate effect can show anything once played (0 without it). */
  equipmentActivateSeconds(family: string): number {
    const t = this.shotTable()
    const body = t?.equipmentActivate?.[family]
    const fx = body ? t?.effects[body.effect] : undefined
    return fx && body ? activateEffectEnd(body, effectSeconds(fx) + fx.deathDelay) : 0
  }

  /**
   * drawEquipmentActivate plays family `family`'s activate effect ONCE on its holder, `age` seconds
   * after the use: each system (`simulateOnce`, its own event delay and duration: Active Camo's blue
   * sprite 0.4 s in, for 1.5 s) at its location's body marker (`frames`: 837cc441 on b_l_hand, which
   * the Spartan and the first-person arms both carry; fx_root); a location with no drawn frame draws
   * nothing. Each system's camera flag keeps it to its view (`systemShown`: b6c254ee has one sprite
   * for first person, one for third). Its cheap lights play at their own locations (`drawOnBody`:
   * the camo's blue hand light d9bec0d8 at 837cc441, 0.4 s in, for 1.5 s). The play starts at the use
   * frame, the frame the activation clip starts at (exe 0x1407e7080 starts both in one call), and is
   * cut at the ability's deactivation unless its secondary flag 26 keeps it (`activateEffectEnd`: the
   * Repulsor's 0.2 s). Its lens flares (`activateFlareShown`: inside their event, in their view) are
   * placed at their location's first frame (the effect's `replace` place for none) on holder
   * `holder`'s moving source (`prepareEquipmentActivate`), weighed and drawn in `end` with the lens
   * tag's own radii, intensities, fades and occlusion box (`LevelLensFlares3d`). False without it.
   */
  drawEquipmentActivate(family: string, age: number, seed: number, firstPerson: boolean, frames: (location: string) => readonly THREE.Matrix4[], holder = -1): boolean {
    const t = this.shotTable()
    const body = t?.equipmentActivate?.[family]
    const fx = body ? t?.effects[body.effect] : undefined
    if (!fx || !body || !this.effectFiles()) return false
    if (age < 0 || age > activateEffectEnd(body, effectSeconds(fx) + fx.deathDelay)) return true
    this.drawOnBody(fx, null, age, seed, firstPerson, null, frames, 760, null, { shift: null })
    if (this.padFlares && body.flares?.length) {
      this.ctx.root.updateWorldMatrix(true, false)
      PAD_ROOT_INV.copy(this.ctx.root.matrixWorld).invert()
      body.flares.forEach((f, fi) => {
        if (!activateFlareShown(f, age, firstPerson)) return
        const m = frames(f.location || LOC_REPLACE)[0]
        if (!m) return
        // The frames are world space (`drawOnBody`'s), as `place` takes its point.
        PAD_WORLD.setFromMatrixPosition(m)
        // The marker frame's local +X (Halo forward), the flare's angle fade axis.
        this.padFlares!.place(activateFlareKey(family, fi, holder), PAD_WORLD, PAD_ROOT_INV, FLARE_FORWARD.setFromMatrixColumn(m, 0).normalize())
      })
    }
    return true
  }

  /**
   * prepareEquipmentClipEffects makes, at load, the pools of every effect the worn devices of the
   * equipment families `families` fire from their activation clips (any weapon class).
   */
  async prepareEquipmentClipEffects(families: readonly string[]): Promise<void> {
    const t = await this.readTable()
    if (!t?.equipmentClipEffects) return
    const ids = new Set<string>()
    for (const family of new Set(families)) for (const c of t.equipmentClipEffects[family] ?? []) for (const e of c.events) ids.add(e.body.effect)
    await Promise.all([...ids].filter((id) => t.effects[id]).map((id) => this.prepareEffect(t.effects[id], false)))
  }

  /** deviceClip: the activation clip family `family`'s device plays for a holder of weapon class `weaponClass` (`deviceClipFor`). */
  deviceClip(family: string, weaponClass: string): DeviceClipEffects | null {
    return deviceClipFor(this.shotTable()?.equipmentClipEffects?.[family], weaponClass)
  }

  /** deviceClipEventSeconds: how long event `ev`'s effect can show anything once fired (0 without its effect). */
  deviceClipEventSeconds(ev: DeviceClipEvent): number {
    const fx = this.shotTable()?.effects[ev.body.effect]
    return fx ? effectSeconds(fx) + fx.deathDelay : 0
  }

  /**
   * drawDeviceClipEvent plays device clip event `ev`'s effect ONCE, `age` seconds after it fired, each
   * system and cheap light at its location on the drawn device (`frames`: the event's marker for
   * `replace`, the device's fx_root), its camera flags keeping each to its view (fbe195c5's first-person
   * light bea388bb). False without its effect.
   */
  drawDeviceClipEvent(ev: DeviceClipEvent, age: number, seed: number, firstPerson: boolean, frames: (location: string) => readonly THREE.Matrix4[]): boolean {
    const fx = this.shotTable()?.effects[ev.body.effect]
    if (!fx || !this.effectFiles()) return false
    if (age < 0 || age > effectSeconds(fx) + fx.deathDelay) return true
    this.drawOnBody(fx, null, age, seed, firstPerson, null, frames, 770, null, { shift: null })
    return true
  }

  /** prepareThrusterEvade makes, at load, the pools and contrail of the Thruster's push effect (for a film with a push). */
  async prepareThrusterEvade(): Promise<void> {
    const t = await this.readTable()
    const id = t?.thrusterEvade?.effect
    if (t && id && t.effects[id]) await this.prepareEffect(t.effects[id], false)
  }

  /** thrusterEvade: the Thruster's push effect, null before the table is read or without one. */
  thrusterEvade(): ShieldBodyEffect | null {
    return this.shotTable()?.thrusterEvade ?? null
  }

  /** thrusterEvadeSeconds: how long the Thruster's push effect can show anything once played (0 without it). */
  thrusterEvadeSeconds(): number {
    const t = this.shotTable()
    const id = t?.thrusterEvade?.effect
    const fx = id ? t?.effects[id] : undefined
    return fx ? effectSeconds(fx) + fx.deathDelay : 0
  }

  /**
   * drawThrusterEvade plays the Thruster's push effect (244caacd) on its carrier, `age` seconds after
   * the push: its systems once at their body markers (`drawOnBody`), and its generators (the contrail
   * efge 9841a91c, shader c521017d, `contrailGenerators3d`) at their location's first frame, laying
   * the game's ribbon behind the carrier as he moves. A generator whose camera mode is the other
   * view's is not played (mode 1 first person only, 2 third person only). False without it.
   */
  drawThrusterEvade(age: number, seed: number, firstPerson: boolean, frames: (location: string) => readonly THREE.Matrix4[], track: CarrierTrack | null = null): boolean {
    const t = this.shotTable()
    const id = t?.thrusterEvade?.effect
    const fx = id ? t?.effects[id] : undefined
    if (!fx || !this.effectFiles()) return false
    if (age < 0 || age > effectSeconds(fx) + fx.deathDelay) return true
    if (fx.systems.length > 0) this.drawOnBody(fx, null, age, seed, firstPerson, null, frames, 790, null, { shift: null })
    const gens = fx.generators ?? []
    if (gens.length === 0) return true
    const view = firstPerson ? CAMERA_THIRD_PERSON : CAMERA_FIRST_PERSON
    if (gens.every((g) => g.camera === view)) return true
    const loc = gens[0].location
    const anchor = (loc ? frames(loc)[0] : undefined) ?? frames(LOC_REPLACE)[0]
    if (!anchor) return true
    // The carrier's track as the contrail's emitter path (a seek re-lays it, `EmitterPath`).
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    const path = track ? carriedPath(anchor, root.matrixWorld, age, track) : null
    this.generatorsTimed(fx, 'flight', age, seed | 0, 0, anchor, false, UNIT_SCALES, firstPerson, path)
    return true
  }

  /** prepareKillEffects makes, at load, the pools of the kill effects `ids` (`effe` hex) the film's kills play. */
  async prepareKillEffects(ids: readonly string[]): Promise<void> {
    const t = await this.readTable()
    if (!t) return
    await Promise.all(ids.map((id) => (t.killEffects?.[id] && t.effects[id] ? this.prepareEffect(t.effects[id], false) : null)))
  }

  /** killEffect: kill effect `id`'s body effect, null before the table is read or when the library has none for it. */
  killEffect(id: string): ShieldBodyEffect | null {
    return this.shotTable()?.killEffects?.[id] ?? null
  }

  /** killEffectSeconds: how long kill effect `id` can show anything once played (0 without it). */
  killEffectSeconds(id: string): number {
    const fx = this.shotTable()?.killEffects?.[id] ? this.shotTable()?.effects[id] : undefined
    return fx ? effectSeconds(fx) + fx.deathDelay : 0
  }

  /**
   * drawKillEffect plays kill effect `id` ONCE, `age` seconds after the kill, at the victim's frames
   * (`frames`, per location); its world-coordinate systems stay where they were made. False when the
   * effect or the library's files are not there.
   */
  drawKillEffect(id: string, age: number, seed: number, firstPerson: boolean, frames: (location: string) => readonly THREE.Matrix4[]): boolean {
    const t = this.shotTable()
    const fx = t?.killEffects?.[id] ? t.effects[id] : undefined
    if (!fx || !this.effectFiles()) return false
    if (age < 0 || age > effectSeconds(fx) + fx.deathDelay) return true
    this.drawOnBody(fx, null, age, seed, firstPerson, null, frames, 800, null, { shift: null })
    return true
  }

  /** prepareKnockbackBiped makes, at load, the pools of what a pushed player shows (for a film with a push). */
  async prepareKnockbackBiped(): Promise<void> {
    const t = await this.readTable()
    const id = t?.knockbackBiped?.effect
    if (t && id && t.effects[id]) await this.prepareEffect(t.effects[id], false)
  }

  /** knockbackBiped: what a pushed player shows, null before the table is read or without one. */
  knockbackBiped(): ShieldBodyEffect | null {
    return this.shotTable()?.knockbackBiped ?? null
  }

  /** knockbackBipedSeconds: how long the pushed player's effect can show anything once played (0 without it). */
  knockbackBipedSeconds(): number {
    const t = this.shotTable()
    const id = t?.knockbackBiped?.effect
    const fx = id ? t?.effects[id] : undefined
    return fx ? effectSeconds(fx) + fx.deathDelay : 0
  }

  /**
   * drawKnockbackBiped plays what a player the Repulsor pushed shows (3c38cb9c: one world-coordinate
   * particle at fx_root for 0.1 s) ONCE, `age` seconds after the push, at its body markers (`frames`);
   * its world-coordinate system is held where the body was at the push (`shift`, as the shield break).
   */
  drawKnockbackBiped(age: number, seed: number, firstPerson: boolean, frames: (location: string) => readonly THREE.Matrix4[], shift: THREE.Vector3 | null): boolean {
    const t = this.shotTable()
    const id = t?.knockbackBiped?.effect
    const fx = id ? t?.effects[id] : undefined
    if (!fx || !this.effectFiles()) return false
    if (age < 0 || age > effectSeconds(fx) + fx.deathDelay) return true
    this.drawOnBody(fx, null, age, seed, firstPerson, null, frames, 780, null, { shift })
    return true
  }

  /**
   * drawOnBody plays effect `fx`'s systems at their locations' frames on a body (`frames`), else
   * the `replace` systems at `at` (the action root's space, in the frame `turn`), and its generators
   * and lights at the first `replace` frame, else at `at`; with neither, they do not play. `salt`
   * keeps the effect's random streams apart from the others'. `once`: the effect plays once (each
   * system `simulateOnce`, the lights from their start, no generator), a world-coordinate system's
   * frame moved by `once.shift`; without it, the effect loops. `fromStart`: the loop starts at age 0
   * with nothing born before it (`simulateSystem`).
   */
  private drawOnBody(fx: ShotEffect, at: THREE.Vector3 | null, age: number, seed: number, firstPerson: boolean, turn: THREE.Quaternion | null, frames: ((location: string) => readonly THREE.Matrix4[]) | null, salt: number, team: readonly [number, number, number] | null = null, once: { shift: THREE.Vector3 | null } | null = null, fromStart = false): void {
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    ROOT_INV.copy(root.matrixWorld).invert()
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    if (at) {
      if (turn) MARKER.compose(at, turn, UNIT)
      else MARKER.makeTranslation(at.x, at.y, at.z)
      ANCHOR.multiplyMatrices(root.matrixWorld, MARKER)
    }
    const fallback = at ? [ANCHOR] : []
    const placesOf = (location: string): readonly THREE.Matrix4[] => (frames ? frames(location) : location === LOC_REPLACE ? fallback : [])
    const a = Math.max(0, age)
    fx.systems.forEach((s, si) => {
      // The hide switch (effectSystemHidden): the pool is still made at load, so nothing new compiles.
      if (!systemShown(s, firstPerson, false) || effectSystemHidden(fx.effect, si)) return
      const places = placesOf(s.location)
      if (places.length === 0) return
      const pool = this.pools.poolOf(this.poolKey(fx, si), s, this.files)
      if (!pool) return
      places.forEach((m0, k) => {
        const m = once?.shift && s.coordinateSystem === 0 ? SHIFTED.makeTranslation(once.shift).multiply(m0) : m0
        const distance = camera ? camera.distanceTo(AT.setFromMatrixPosition(m)) : 0
        const inputs = simInputs(UNIT_SCALES.scaleA, UNIT_SCALES.scaleB, cameraInput(fx, distance, s), team ?? undefined)
        if (once) simulateOnce(s, a, seed | 0, salt * 32 + si * 8 + k, inputs, this.particles)
        else simulateSystem(s, a, seed | 0, salt * 32 + si * 8 + k, inputs, this.particles, null, fromStart)
        const frame = shotEmitterFrame(s, m)
        for (const p of this.particles) this.pools.write(pool, p, frame, ROOT_INV)
      })
    })
    const main = (frames ? frames(LOC_REPLACE)[0] : undefined) ?? (at ? ANCHOR : undefined)
    if (main && !once) this.generators(fx, 'flight', a, seed | 0, salt, main, true)
    if (!fx.lights?.length) return
    // Each light at its own location's first frame on the body when it names one that is drawn (the
    // camo's hand light at 837cc441), else at the main frame; with neither, it does not play.
    const anchorOf = frames ? (l: ShotLight) => (l.location ? frames(l.location)[0] : undefined) ?? main : undefined
    if (main || anchorOf) this.lights(fx, a, seed | 0, main ?? null, !once, firstPerson, team, anchorOf)
  }
  /**
   * drawTranslocatorMoment draws the translocator's role `role` effect (`anchorInitiateTeleport`,
   * `ownerCompleteTeleport`, `ready`) once at `at` (the action root's space), `age` seconds after it
   * started, in the frame `turn` (the action root's axes, GLB convention: the identity is upright,
   * x forward; `markerTurn`: the marker's own rotation on its model, turned by the model's heading),
   * else, with an older library that has no marker rotations, the fixed x-up frame `drawEffect` uses;
   * `firstPerson`: the camera is the owner's own eyes (a third-person-only system is then not
   * drawn). False when the library has none for the role.
   */
  drawTranslocatorMoment(role: string, at: THREE.Vector3, age: number, seed: number, firstPerson: boolean, turn: THREE.Quaternion | null = null): boolean {
    const t = this.shotTable()
    const id = t?.translocator?.roles[role]
    const fx = id ? t?.effects[id] : undefined
    if (!fx) return false
    if (age < 0 || age > effectSeconds(fx) + fx.deathDelay) return true
    this.effectFiles()
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    ROOT_INV.copy(root.matrixWorld).invert()
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    if (turn) MARKER.compose(at, turn, UNIT)
    else frameAlong(at, UP, MARKER)
    ANCHOR.multiplyMatrices(root.matrixWorld, MARKER)
    this.effect(fx, 'impact', age, Infinity, seed | 0, 600, camera, firstPerson, false, () => ANCHOR)
    if (fx.generators?.length) this.generators(fx, 'impact', age, seed | 0, 600, ANCHOR, false)
    if (fx.lights?.length) this.lights(fx, age, seed | 0, ANCHOR, false, firstPerson)
    return true
  }

  /**
   * drawTranslocatorTether draws the translocator's tether (1b533148: one 2 s `tracer` event, played
   * once a teleport at the film's event 117) from `from` to `to` (the action root's space), `age`
   * seconds after the teleport: its cheap light at `from`, and each of its beam generators (efge
   * 42ac664b) from `from`, its first location (66917cbd, unresolved: the departure, as the exe builds
   * the world effect from it), to `to`, its secondary location `child` (the arrival the exe passes as
   * the effect's second point; infinite-library docs/research/translocator.md). FILL: both ends'
   * frames are the fixed world-up frame `drawTranslocatorMoment` uses (the exe's orientation of the
   * world effect is not read); the beams read it only through their end tensions, the constant 0 on
   * all three. False when the library has no tether.
   */
  drawTranslocatorTether(from: THREE.Vector3, to: THREE.Vector3, age: number, seed: number): boolean {
    const t = this.shotTable()
    const id = t?.translocator?.roles.teleportTether
    const fx = id ? t?.effects[id] : undefined
    if (!fx) return false
    if (age < 0 || age > effectSeconds(fx) + fx.deathDelay) return true
    const files = this.effectFiles()
    if (!files) return true
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    ROOT_INV.copy(root.matrixWorld).invert()
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    ANCHOR.multiplyMatrices(root.matrixWorld, frameAlong(from, UP, MARKER))
    GOAL.multiplyMatrices(root.matrixWorld, frameAlong(to, UP, MARKER))
    if (fx.lights?.length) this.lights(fx, age, seed | 0, ANCHOR, false, false)
    const distance = camera ? camera.distanceTo(AT.setFromMatrixPosition(ANCHOR)) : 0
    fx.generators?.forEach((gen, gi) => {
      if (gen.kind !== 'beam') return
      const at = age - Math.max(0, gen.delay?.[0] ?? 0)
      const drawn = this.beams.play(`tether:${fx.effect}:${gi}:${seed}`, gen as unknown as BeamEntry, files, ANCHOR, GOAL, at,
        { ...UNIT_SCALES, cameraDistance: cameraInput(fx, distance) }, genSeed(seed | 0, gi, 800))
      if (drawn && this.debugWatched) this.debugRows.push({ effect: fx.effect, system: -1, generator: gi, role: 'impact', particles: 0 })
    })
    return true
  }

  /**
   * prepareEffect makes the pools of every system and particle generator of `fx` (a model
   * system's mesh read first), as `system` and `generators` would at its first play; a
   * detonation's with its cloud exception, as `drawGrenadeDetonation` draws it. `thirdPerson`: the
   * effect is drawn in the third-person view only (a grenade's), so a first-person system is not.
   */
  private async prepareEffect(fx: ShotEffect, detonation: boolean, thirdPerson = false, seen: Set<ShotEffect> = new Set()): Promise<void> {
    const files = this.effectFiles()
    if (!files) return
    const shown = fx.systems.filter((s) => !thirdPerson || systemShown(s, false, false))
    await Promise.all(shown.map((s) => (s.render.model ? files.meshRead(s.render.model) : null)))
    fx.systems.forEach((s, si) => {
      if (!shown.includes(s)) return
      const x = detonation ? DETONATION_CLOUD_EXCEPTIONS[`${fx.effect}:${si}`] : undefined
      this.pools.poolOf(this.poolKey(fx, si), x ? cloudSystem(s, x.size) : s, files)
    })
    for (const gen of fx.generators ?? []) {
      if (gen.kind === 'beam') {
        if (BEAM_TRACED.has(gen.shader)) this.beams.prepare(gen as unknown as BeamEntry, files)
      }
      else if (gen.kind === 'contrail') this.contrails.prepare(gen as unknown as ContrailEntry, files)
      else if (gen.kind === 'litparticles') this.lit.prepare(gen as unknown as LitEntry, files)
      else if (gen.kind === 'trail') this.trails.prepare(gen)
      else this.gens.prepare(gen, files)
    }
    for (const d of fx.decals ?? []) for (const e of d.decals) this.decals.prepare(e, files)
    for (const tr of fx.tracers ?? []) this.tracers.prepare(tr, files)
    // The child effects its carriers' particles carry (`playCarried`) get their pools now too, as
    // every played effect's: made at their first play, each would be a late pool. `seen` ends a cycle.
    const t = fx.carriers?.length ? this.shotTable() : null
    if (!t) return
    seen.add(fx)
    for (const id of carriedIds(fx)) {
      const child = t.effects[id]
      if (child && !seen.has(child)) await this.prepareEffect(child, false, thirdPerson, seen)
    }
  }

  /** has: the library has a shot for weapon `key` (starts reading it). */
  has(key: string | null): boolean {
    return !!key && !!this.shotTable()?.weapons[key]
  }

  /**
   * drawsFlight: weapon `key`'s projectile carries a flight effect with a system the view draws
   * (starts reading the table); the shots layer then draws its shot with the game's effects.
   */
  drawsFlight(key: string | null): boolean {
    const t = key ? this.shotTable() : null
    const w = t && key ? t.weapons[key] : undefined
    return !!t && !!w && flightDrawn(t, w)
  }

  /** shotOf: weapon `key`'s shot, null without one (or before the library is read). */
  shotOf(key: string | null): WeaponShot | null {
    return (key && this.shotTable()?.weapons[key]) || null
  }

  /** drawsSpread: weapon `key` fires a spread the view draws (`spreadDrawn`); starts reading the table. */
  drawsSpread(key: string | null): boolean {
    const t = key ? this.shotTable() : null
    const w = t && key ? t.weapons[key] : undefined
    return !!t && !!w && spreadDrawn(t, w)
  }

  /**
   * drawSpread draws shot `g` of a spread: its barrel's firing effect once, and on each of `bolts` (its
   * projectiles' flights, ricochet and all) the projectile's flight effects, held at the end for their
   * death delay, then the impact on the face it ends on. Each bolt has its own seed, its own trails.
   */
  drawSpread(g: GameShot, bolts: readonly BoltPath[]): boolean {
    const t = this.shotTable()
    const w = t?.weapons[g.key]
    if (!t || !w) return false
    if (g.age < 0) return true
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    ROOT_INV.copy(root.matrixWorld).invert()
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    const scoped = this.ctx.scopeMounted?.() ?? false
    const shotSeed = (g.seed ?? g.e.seed) | 0
    const flown = shotBarrel(w, g.e)
    const firing = w.firing ? t.effects[w.firing] : undefined
    if (firing) this.firing(g, w, firing, shotSeed, camera, scoped, END.copy(g.from).addScaledVector(g.dir, flown.maxRange))
    const impact = w.impact ? t.effects[w.impact] : undefined
    for (let bi = 0; bi < bolts.length; bi++) {
      const bolt = bolts[bi]
      const seed = (shotSeed + 101 * bi) | 0
      const arrive = flightSeconds(flown, bolt.at[bolt.at.length - 1])
      // The bolt's frame (world space) at age `a`, X along its heading.
      const frameOf = (a: number, out: THREE.Matrix4) => {
        boltAt(bolt, flightDistance(flown, a), AT, BOLT_DIR)
        return out.multiplyMatrices(root.matrixWorld, frameAlong(AT, BOLT_DIR, MARKER))
      }
      const path: EmitterPath = (a, out) => {
        if (a < 0) return false
        frameOf(a, out)
        return true
      }
      const place = () => frameOf(g.age, ANCHOR)
      for (let fi = 0; fi < flown.flight.length; fi++) {
        const fx = t.effects[flown.flight[fi]]
        if (!fx) continue
        // The bolt's play rank (below the impacts' 200): one a bolt and effect.
        const rank = 100 + bi * flown.flight.length + fi
        const scales = attachedScales(flown.flightScales, fx.effect)
        this.effect(fx, 'flight', g.age, arrive + fx.deathDelay, seed, rank, camera, g.firstPerson, scoped, place, scales)
        this.generators(fx, 'flight', g.age, seed, rank, place(), false, scales, hasStrips(fx) ? path : null)
        if (g.age < arrive + fx.deathDelay) this.lights(fx, g.age, seed, place(), false, g.firstPerson)
      }
      if (!impact || !bolt.hit || g.age < arrive) continue
      this.impactPoint = bolt.hit.point
      this.impactNormal = bolt.hit.normal
      boltAt(bolt, Infinity, AT, BOLT_DIR)
      this.impactDir = BOLT_DIR
      const loc = impact.systems[0]?.location ?? LOC_NORMAL
      this.effect(impact, 'impact', g.age - arrive, Infinity, seed, 200 + bi, camera, g.firstPerson, scoped, this.impactSystemFrame)
      if (impact.generators?.length) this.generators(impact, 'impact', g.age - arrive, seed, 200 + bi, this.impactFrame(loc), false)
      if (impact.lights?.length) this.lights(impact, g.age - arrive, seed, this.impactFrame(loc), false, g.firstPerson)
    }
    return true
  }

  /** spreadSeconds: the longest a spread shot of the table shows (0 before it is read). */
  spreadSeconds(): number {
    const t = this.shotTable()
    if (!t) return 0
    if (this.spread?.of !== t) this.spread = { of: t, seconds: spreadSeconds(t) }
    return this.spread.seconds
  }

  private spread: { of: ShotTable; seconds: number } | null = null

  hasGrenadeFlightLight(rank: number): boolean {
    const t = this.shotTable()
    return !!t?.grenades[String(rank)]?.flight.some((id) => hasShownLights(t.effects[id]?.lights, false))
  }

  hasGrenadeDetonationLight(rank: number, airborne: boolean): boolean {
    return this.grenadeDetonations(rank, airborne).some((fx) => hasShownLights(fx.lights, false))
  }

  /** lifeSeconds: the longest any shot of the table shows (0 before it is read). */
  lifeSeconds(): number {
    const t = this.shotTable()
    if (!t) return 0
    if (this.life?.of !== t) this.life = { of: t, seconds: Object.values(t.weapons).filter(constantSpeed).reduce((m, w) => Math.max(m, shotSeconds(t, w)), 0) }
    return this.life.seconds
  }

  /** draw draws shot `g`'s firing, flight and impact effects; false when its weapon has none. */
  draw(g: GameShot): boolean {
    const t = this.shotTable()
    const w = t?.weapons[g.key]
    if (!t || !w) return false
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    ROOT_INV.copy(root.matrixWorld).invert()
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    const scoped = this.ctx.scopeMounted?.() ?? false
    if (g.age < 0) return true
    const seed = (g.seed ?? g.e.seed) | 0
    // The barrel the shot left: the Hydra's second flies its missile at its own speed and range.
    const flown = shotBarrel(w, g.e)
    const hit = g.target ? { point: g.target.point, normal: g.target.normal, length: g.from.distanceTo(g.target.point) } : this.hitOf(g, flown)
    const length = hit ? hit.length : flown.maxRange
    // The firing effect, at the weapon's markers, from the shot; its beams run to where the shot ends.
    const firing = w.firing ? t.effects[w.firing] : undefined
    if (firing) this.firing(g, w, firing, seed, camera, scoped, END.copy(g.from).addScaledVector(g.dir, length))
    // The projectile's flight, to its hit or its range. A shot the film marks charged
    // (`replay.Shot.Charged`) draws the weapon's charged barrel's flight AND that barrel's
    // chargedVisual together, in place of barrel 0's flight (LOCAL-CHANGE, fix/charged-shot:
    // INFERRED rule, see WeaponBarrel.chargedVisual's doc comment).
    const chargedBarrel = g.e.charged && w.chargedBarrel != null ? w.barrels?.[w.chargedBarrel - 1] : undefined
    const { flight: flightIds, flightScales } = chargedBarrel ?? flown
    const arrive = flightSeconds(flown, length)
    const travel = Math.min(length, flightDistance(flown, g.age))
    AT.copy(g.from).addScaledVector(g.dir, travel)
    frameAlong(AT, g.dir, MARKER)
    ANCHOR.multiplyMatrices(root.matrixWorld, MARKER)
    // The projectile's frame at an earlier age, for a strip's re-simulation on a seek (EmitterPath):
    // made only for a shot whose flight lays a trail or contrail.
    let flightPath: EmitterPath | null = null
    const pathOf = (fx: ShotEffect | undefined): EmitterPath | null => {
      if (!hasStrips(fx)) return null
      if (!flightPath) {
        const from = g.from.clone(), dir = g.dir.clone(), world = root.matrixWorld.clone()
        const at = new THREE.Vector3(), marker = new THREE.Matrix4()
        flightPath = (a, out) => {
          if (a < 0) return false
          at.copy(from).addScaledVector(dir, Math.min(length, flightDistance(flown, a)))
          frameAlong(at, dir, marker)
          out.multiplyMatrices(world, marker)
          return true
        }
      }
      return flightPath
    }
    for (let fi = 0; fi < flightIds.length; fi++) {
      const id = flightIds[fi]
      const fx = t.effects[id]
      // A tracer is laid along the aim to the hit (`shotTracers3d`), the film's flight published or not.
      const files = fx?.tracers?.length ? this.effectFiles() : null
      if (fx && files) fx.tracers!.forEach((tr, ti) => this.tracers.draw(g.from, fi * 8 + ti, tr, files, g.from, g.dir, length, flown.initialVelocity, g.age))
      // FILL: held at the projectile's last place for its death delay once it is gone.
      if (!fx || g.flightElsewhere) continue
      // Its A and B scales: the projectile's functions its attachment names (`attachedScales`).
      const scales = attachedScales(flightScales, id)
      this.effect(fx, 'flight', g.age, arrive + fx.deathDelay, seed, 100 + fi, camera, g.firstPerson, scoped, anchorFrame, scales)
      this.generators(fx, 'flight', g.age, seed, 100 + fi, ANCHOR, false, scales, pathOf(fx))
      if (g.age < arrive + fx.deathDelay) this.lights(fx, g.age, seed, ANCHOR, false, g.firstPerson)
    }
    // The charged barrel's own white-hot core (chargedVisual), alongside its flight above, at the
    // next slot so it never shares a particle pool with a flight system.
    if (chargedBarrel?.chargedVisual) {
      const fx = t.effects[chargedBarrel.chargedVisual]
      if (fx && !g.flightElsewhere) {
        const scales = attachedScales(flightScales, chargedBarrel.chargedVisual)
        this.effect(fx, 'flight', g.age, arrive + fx.deathDelay, seed, 100 + flightIds.length, camera, g.firstPerson, scoped, anchorFrame, scales)
        this.generators(fx, 'flight', g.age, seed, 100 + flightIds.length, ANCHOR, false, scales, pathOf(fx))
        if (g.age < arrive + fx.deathDelay) this.lights(fx, g.age, seed, ANCHOR, false, g.firstPerson)
      }
    }
    {
      // Recorded unconditionally (round 2, fix/pp-core2): round 1 gated this on `this.debug`, so
      // Flights3dLayer's instance (made with `debug: false`) never contributed a row.
      const ids = chargedBarrel?.chargedVisual ? [...flightIds, chargedBarrel.chargedVisual] : flightIds
      this.recordFlightDebug('action', g.e.frame, `${g.e.frame}:${g.e.slot}`, g.key, g.e.slot, !!g.e.charged, chargedBarrel ? (w.chargedBarrel ?? 0) : 0, ids, !!chargedBarrel?.chargedVisual, t)
    }
    // The impact, where it hit, from the projectile's arrival.
    const impact = w.impact ? t.effects[w.impact] : undefined
    const blastElsewhere = !!g.blastElsewhere && [false, true].some((airborne) => this.weaponDetonations(t, g.key, airborne, !!g.e.charged).length > 0)
    if (impact && hit && g.age >= arrive && !blastElsewhere) {
      // The impact's frames (`impactFrame`, one function made once): placed at the hit, on its normal.
      this.impactPoint = hit.point
      this.impactNormal = hit.normal
      this.impactDir = g.dir
      this.effect(impact, 'impact', g.age - arrive, Infinity, seed, 200, camera, g.firstPerson, scoped, this.impactSystemFrame)
      if (impact.generators?.length) this.generators(impact, 'impact', g.age - arrive, seed, 200, this.impactFrame(impact.systems[0]?.location ?? LOC_NORMAL), false)
      if (impact.lights?.length) this.lights(impact, g.age - arrive, seed, this.impactFrame(impact.systems[0]?.location ?? LOC_NORMAL), false, g.firstPerson)
    }
    return true
  }

  /** The impact `draw` places (`impactFrame`): its hit point and normal and the shot's direction. */
  private impactPoint = new THREE.Vector3()
  private impactNormal = new THREE.Vector3()
  private impactDir = new THREE.Vector3()

  /** impactFrame: ANCHOR (world space) at the impact `draw` places, for location `loc`. */
  private impactFrame(loc: string): THREE.Matrix4 {
    frameAlong(this.impactPoint, impactAxis(loc, this.impactNormal, this.impactDir, AXIS), MARKER)
    return ANCHOR.multiplyMatrices(this.ctx.root.matrixWorld, MARKER)
  }

  private readonly impactSystemFrame = (s: IdleSystem): THREE.Matrix4 => this.impactFrame(s.location)

  /** The detonation `playOnce` places (`onceFrame`). */
  private onceAt = new THREE.Vector3()

  /** onceFrame: ANCHOR (world space) at the detonation `playOnce` places, for location `loc`. */
  private onceFrame(loc: string): THREE.Matrix4 {
    frameAlong(this.onceAt, impactAxis(loc, UP, DOWN, AXIS), MARKER)
    return ANCHOR.multiplyMatrices(this.ctx.root.matrixWorld, MARKER)
  }

  /**
   * shotLife: how long a shot of weapon `key` can draw anything here (seconds), null without the
   * weapon (or before the table is read). The same lifetime model as `shotSeconds` and `lifeSeconds`
   * (`effectSeconds`), widened by its flight effects' own lives (their generators run from the shot):
   * the shots layer stops walking a shot past it (`Shots3dLayer.update`). Memoized per table.
   */
  shotLife(key: string | null): number | null {
    const t = key ? this.shotTable() : null
    const w = t && key ? t.weapons[key] : undefined
    if (!t || !w || !key) return null
    if (this.lives?.of !== t) this.lives = { of: t, byKey: new Map() }
    let s = this.lives.byKey.get(key)
    if (s === undefined) {
      const flight = w.flight.reduce((m, id) => Math.max(m, effectSeconds(t.effects[id])), 0)
      s = Math.max(shotSeconds(t, w), burstSeconds(w) + longestFlight(w) + flight)
      this.lives.byKey.set(key, s)
    }
    return s
  }

  private lives: { of: ShotTable; byKey: Map<string, number> } | null = null

  /**
   * generators plays every particle generator of `fx` at `anchor` (world space), `age` seconds into
   * the effect, each from its event's delay (header). The grenade sparks (Frag 5251a763, Plasma
   * 2ed0110d, and 796fa99c / a11ab69c, which play the Frag's spark generators) collide
   * (genCollide) and read as fine sparks only with the bloom's firefly pre-filter (gameBloom3d.ts,
   * on since 2026-11-26, its place in the game's chain INFERRED).
   */
  private generators(fx: ShotEffect, role: GameShotDebugRow['role'], age: number, seed: number, rank: number, anchor: THREE.Matrix4, loop: boolean, scales = UNIT_SCALES, path: EmitterPath | null = null): void {
    if (!fx.generators?.length || !this.files) return
    const cost = costStart()
    if (!cost) return this.generatorsTimed(fx, role, age, seed, rank, anchor, loop, scales, null, path)
    const before = this.gens.count
    this.generatorsTimed(fx, role, age, seed, rank, anchor, loop, scales, null, path)
    costEnd(this.costOf(fx, role), cost, this.gens.count - before)
  }

  /**
   * costOf: effect `fx`'s CPU cost row in role `role` (`effectCost3d`), made at its first measured
   * play; a role's row holds its systems (`system`) and its generators (`generators`) alike.
   */
  private costOf(fx: ShotEffect, role: string): CostRow {
    let byRole = this.costs.get(fx)
    if (!byRole) this.costs.set(fx, (byRole = new Map()))
    let row = byRole.get(role)
    // The particles column counts particle generators only: a trail or contrail draws with 0 there,
    // so the label says it draws (ab1598f8, the MA40 AR's flight, is a trail).
    const strips = fx.generators?.some((g) => g.kind === 'trail' || g.kind === 'contrail')
    if (!row) byRole.set(role, (row = costRow('ShotEffects', `${fx.effect}:${role}`, strips ? `${role}, draws a trail` : role)))
    return row
  }

  private generatorsTimed(fx: ShotEffect, role: GameShotDebugRow['role'], age: number, seed: number, rank: number, anchor: THREE.Matrix4, loop: boolean, scales: Readonly<{ scaleA: number; scaleB: number }>, firstPerson: boolean | null = null, path: EmitterPath | null = null): void {
    const gens = fx.generators!
    // The strips' emitter path in their own clock (t, the effect's age less the generator's delay).
    let delay = 0
    const stripPath: EmitterPath | null = path ? (a, out) => path(a + delay, out) : null
    // Input 6 of its particle generators: the camera's distance to the anchor (`genPlayOptions`), made at the first one.
    let opts: GenPlayOptions | null = null
    // A plain loop, no closure per play (hundreds of plays a frame: the MA40's impact 24279432 313).
    for (let gi = 0; gi < gens.length; gi++) {
      const gen = gens[gi]
      // `firstPerson` given (a body effect on its own holder): each generator only in its camera mode's view.
      if (firstPerson !== null && !cameraModeShown(gen.camera, firstPerson)) continue
      // The lead's hide switch (`'<effect>:g<index>'`, effectSystemHidden) and the armed readout's row.
      if (effectSystemHidden(fx.effect, `g${gi}`)) continue
      const genRow = effectDebugArmed() ? generatorRow(fx.effect, gi, role, gen, gen.kind === 'particles' ? 0 : 1) : null
      if (genRow) this.fadeRows.push(genRow)
      const at = age - Math.max(0, gen.delay?.[0] ?? 0)
      if (gen.kind === 'trail') {
        // A trail generator (the Dynamo's 970c6b2b, the Spike's f021d4cb and 544876ba, once the
        // library reads their shaders) draws its strip behind the moving anchor, as the held weapons'
        // idle trails do (weaponIdleEffects3d). Its scales are 1, as the shots' (`lights`).
        if (at < 0) continue
        this.trails.setFiles(this.files)
        delay = age - at
        this.trails.play(this.playKey(fx, role, gi, seed, rank), gen, anchor, at, TRAIL_SCALES, genSeed(seed, gi, rank), stripPath)
        if (this.debugWatched) this.debugRows.push({ effect: fx.effect, system: -1, generator: gi, role, particles: 0 })
        continue
      }
      if (gen.kind === 'contrail') {
        // A contrail generator (c521017d: the Frag's 613bb8a0, the Plasma's aee18d50) lays its
        // ribbon behind the moving anchor (contrailGenerators3d; infinite-library
        // docs/research/contrail-generator.md).
        if (at < 0) continue
        this.contrails.setFiles(this.files!)
        delay = age - at
        if (this.contrails.play(this.playKey(fx, role, gi, seed, rank), gen as unknown as ContrailEntry, anchor, at, genSeed(seed, gi, rank), stripPath)) {
          if (this.debugWatched) this.debugRows.push({ effect: fx.effect, system: -1, generator: gi, role, particles: 0 })
        }
        continue
      }
      if (gen.kind === 'litparticles') {
        // A lit particle generator (f45bd0ca: the Dynamo's blast chunks, dd02e9b2), simulated and lit
        // as its programs do (litGenerators3d; infinite-library docs/research/lit-generators.md).
        if (this.lit.play(this.playKey(fx, role, gi, seed, rank), gen as unknown as LitEntry, this.files!, anchor, at, genSeed(seed, gi, rank))) {
          if (this.debugWatched) this.debugRows.push({ effect: fx.effect, system: -1, generator: gi, role, particles: 0 })
        }
        continue
      }
      if (gen.kind !== 'particles') continue
      // Not started, or a one-shot play past its longest life: `GeneratorPools.play` draws and keeps
      // nothing for it (its first two returns), so it is not called (no key, no cost row).
      if (at < 0 || (!loop && at >= GEN_PLAY_MAX)) {
        if (this.debugWatched) this.debugRows.push({ effect: fx.effect, system: -1, generator: gi, role, particles: 0 })
        continue
      }
      const before = this.gens.count
      opts ??= genPlayOptions(anchor, this.ctx.cameraPosition?.(GEN_CAM) ?? null)
      this.gens.play(this.playKey(fx, role, gi, seed, rank), gen, this.files!, anchor, at, genSeed(seed, gi, rank), loop, scales.scaleA, scales.scaleB, opts)
      if (genRow) genRow.particles = this.gens.count - before
      if (this.debugWatched) this.debugRows.push({ effect: fx.effect, system: -1, generator: gi, role, particles: this.gens.count - before })
    }
  }

  /**
   * playKey: the play key of generator `gi` of `fx` in role `role` (`${role}:${effect}:${gi}:${seed}:${rank}`),
   * built once per play and memoized by a number (the effect, role and generator's small id, the rank
   * and the seed), not built again every frame. A seed or rank the number cannot hold builds it.
   */
  playKey(fx: ShotEffect, role: string, gi: number, seed: number, rank: number): string {
    let byRole = this.keyBase.get(fx)
    if (!byRole) this.keyBase.set(fx, (byRole = new Map()))
    let base = byRole.get(role)
    if (base === undefined) {
      base = this.keyNext
      this.keyNext += Math.max(1, fx.generators?.length ?? 0)
      byRole.set(role, base)
    }
    const id = base + gi
    if (id >= KEY_IDS || gi < 0 || (rank | 0) !== rank || rank < 0 || rank >= KEY_RANKS || (seed | 0) !== seed) return `${role}:${fx.effect}:${gi}:${seed}:${rank}`
    const n = (id * KEY_RANKS + rank) * 4294967296 + (seed >>> 0)
    let key = this.keys.get(n)
    if (key === undefined) {
      if (this.keys.size >= KEY_MEMO_MAX) this.keys.clear()
      this.keys.set(n, (key = `${role}:${fx.effect}:${gi}:${seed}:${rank}`))
    }
    return key
  }

  private lights(fx: ShotEffect, age: number, seed: number, main: THREE.Matrix4 | null, loop: boolean, firstPerson: boolean, team: readonly [number, number, number] | null = null, anchorOf?: (l: ShotLight) => THREE.Matrix4 | undefined): void {
    // INFERRED: shot scales are 1, unavailable runtime override colors leave the tag color intact.
    // Three's distance window approximates the game's far attenuation; its near fade is not applied.
    fx.lights?.forEach((l, i) => {
      if (l.camera === (firstPerson ? 2 : 1)) return
      const anchor = anchorOf ? anchorOf(l) : main
      if (!anchor) return
      const k = anchor.getMaxScaleOnAxis()
      const x = lightAge(l, loop ? age : age - l.start, loop)
      if (x === null) return
      // The team slot (override 3) when the play gives one: the depleted loop's flicker light.
      const v = lightAt(l, x, 1, 1, team ? { 3: [team[0], team[1], team[2]] } : {}, lightSeed(seed, i, 0))
      if (v.radius <= 0) return
      LIGHT_POS.set(l.offset[0], l.offset[2], -l.offset[1]).applyMatrix4(anchor)
      LIGHT_COLOR.setRGB(...v.color, THREE.LinearSRGBColorSpace)
      this.ctx.flashes.add(LIGHT_POS, LIGHT_COLOR, Math.PI * k * k * v.intensity, v.radius * k)
      if (typeof window !== 'undefined') window.__it3dShotLightAdds = (window.__it3dShotLightAdds ?? 0) + 1
    })
  }

  /**
   * firing: the firing effect at every instance of its markers: on the first-person rig
   * (`firstPersonEffectAnchor`) for the camera's own shot, else on the weapon drawn in the shooter's
   * hand; with neither, not drawn (no shape outside a drawn barrel, as the muzzle flash).
   */
  private firing(g: GameShot, w: WeaponShot, fx: ShotEffect, seed: number, camera: THREE.Vector3 | null, scoped: boolean, end: THREE.Vector3): void {
    const drawn = g.firstPerson || !g.xuid ? null : this.ctx.drawnWeapon(g.xuid)
    if (!g.firstPerson && !drawn) return
    if (drawn) drawn.model.updateWorldMatrix(true, false)
    // This shot's own scales, from its shooter's zoom at the shot (`firingScales`): every system and
    // generator play of this instance carries them, so two shots of one weapon keep their own.
    const scales = firingScales(fx, w, g.zoomLevel ?? 0)
    fx.systems.forEach((s, si) => {
      if (!systemShown(s, g.firstPerson, scoped)) return
      const n = w.markers[s.location]?.length ?? 0
      for (let m = 0; m < n; m++) {
        if (g.firstPerson) {
          if (!this.ctx.firstPersonEffectAnchor?.(g.key, s.location, ANCHOR, m)) continue
        } else {
          const at = w.markers[s.location][m]
          const q = w.markerRotations?.[s.location]?.[m]
          MARKER.makeRotationFromQuaternion(q ? MARKER_Q.set(q[0], q[1], q[2], q[3]) : MARKER_Q.identity()).setPosition(at[0], at[1], at[2])
          ANCHOR.copy(drawn!.model.matrixWorld).multiply(MARKER)
        }
        // FILL: a world-space firing system is drawn in the weapon's frame (header).
        this.system(fx, s, si, 'firing', g.age, Infinity, seed * 8 + m, 0, camera, scales)
      }
    })
    if (!fx.generators?.length && !fx.lights?.length) return
    if (!this.firingAnchor(g, w, fx, drawn)) return
    this.generators(fx, 'firing', g.age, seed, 0, ANCHOR, false, scales)
    this.lights(fx, g.age, seed, ANCHOR, false, g.firstPerson)
    this.firingBeams(g, fx, seed, camera, end, scales)
  }

  /**
   * firingAnchor sets ANCHOR (world space) where the firing effect's generators and lights play: its
   * first system's first marker, else the primary trigger (header), on the first-person rig or the
   * weapon drawn in the shooter's hand (`drawn`); false with neither.
   */
  private firingAnchor(g: GameShot, w: WeaponShot, fx: ShotEffect, drawn: ReturnType<ActionContext['drawnWeapon']>): boolean {
    const loc = fx.systems.find((s) => (w.markers[s.location]?.length ?? 0) > 0)?.location ?? LOC_PRIMARY_TRIGGER
    if (g.firstPerson) return this.ctx.firstPersonEffectAnchor?.(g.key, loc, ANCHOR, 0) === true
    const at = drawn ? w.markers[loc]?.[0] : undefined
    if (!drawn || !at) return false
    const q = w.markerRotations?.[loc]?.[0]
    MARKER.makeRotationFromQuaternion(q ? MARKER_Q.set(q[0], q[1], q[2], q[3]) : MARKER_Q.identity()).setPosition(at[0], at[1], at[2])
    ANCHOR.copy(drawn.model.matrixWorld).multiply(MARKER)
    return true
  }

  /**
   * firingLights plays only the cheap lights (gldf) of shot `g`'s firing effect, at the anchor
   * `firing` uses: the light of a shot the shots layer stages itself (its flight is not drawn). A
   * weapon whose firing effect has no light draws none.
   */
  firingLights(g: GameShot): void {
    const t = this.shotTable(), w = t?.weapons[g.key]
    const fx = w?.firing ? t?.effects[w.firing] : undefined
    if (!w || !fx?.lights?.length || g.age < 0) return
    const drawn = g.firstPerson || !g.xuid ? null : this.ctx.drawnWeapon(g.xuid)
    if (drawn) drawn.model.updateWorldMatrix(true, false)
    if (!this.firingAnchor(g, w, fx, drawn)) return
    this.lights(fx, g.age, (g.seed ?? g.e.seed) | 0, ANCHOR, false, g.firstPerson)
  }

  /**
   * drawsFiring: weapon `key` has a firing effect that draws something (`firingDrawn`); starts
   * reading the table.
   */
  drawsFiring(key: string | null): boolean {
    const t = key ? this.shotTable() : null
    const w = t && key ? t.weapons[key] : undefined
    return !!t && !!w && firingDrawn(t, w)
  }

  /** standInSpray: a shot of weapon `key` draws the stand-in spray (`muzzleStandIn`). */
  standInSpray(key: string | null, gameLook: boolean): boolean {
    const t = key ? this.shotTable() : null
    return muzzleStandIn(t, key ? t?.weapons[key] : undefined, gameLook)
  }

  /**
   * drawFiring plays shot `g`'s firing effect alone (`firing`: its systems at every marker instance,
   * the first-person ones on the rig for the camera's own shot, the third-person ones on the weapon
   * drawn in any other shooter's hand; its generators, lights and beams), for a shot whose
   * projectile's flight the game look does not draw (`flightDrawn` false: its speed changes, or its
   * flight is the flights layer's). The muzzle's effect does not depend on the flight. False
   * without a firing effect.
   */
  drawFiring(g: GameShot): boolean {
    const t = this.shotTable()
    const w = t?.weapons[g.key]
    const fx = w?.firing ? t?.effects[w.firing] : undefined
    if (!t || !w || !fx) return false
    if (g.age < 0) return true
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    ROOT_INV.copy(root.matrixWorld).invert()
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    const scoped = this.ctx.scopeMounted?.() ?? false
    // Its beams (if any) run along the aim to the barrel's range: no flight is traced here.
    this.firing(g, w, fx, (g.seed ?? g.e.seed) | 0, camera, scoped, END.copy(g.from).addScaledVector(g.dir, shotBarrel(w, g.e).maxRange))
    return true
  }

  /**
   * prepareFiring makes, at load, the pools of weapons `keys`' firing effects alone (`drawFiring`),
   * so the warm-up compiles and draws them (`warmDrawn`); nothing is made at a first shot.
   */
  async prepareFiring(keys: Iterable<string>): Promise<void> {
    const t = await this.readTable()
    if (!t) return
    const effects = new Set<ShotEffect>()
    for (const key of keys) {
      const w = t.weapons[key]
      if (w?.firing && t.effects[w.firing]) effects.add(t.effects[w.firing])
    }
    await Promise.all([...effects].map((fx) => this.prepareEffect(fx, false)))
  }

  /**
   * firingBeams: the firing effect's beam generators of the shot's view (the Shock Rifle's 02db6752,
   * shader db4e7b09: one in each view, 0.2 s), from the firing anchor (ANCHOR) to `end`, where the shot
   * ends (the action root's space). FILLS (INFERRED): the beam's own location (f674aea6) is no marker
   * of the weapon, so it starts where the firing effect's generators do (`firing`); its secondary
   * location `child`, the effect's second point, is the shot's end, its frame along the shot (the
   * beam reads it through its end tensions only). Only the beam shaders whose programs are traced
   * draw (`BEAM_TRACED`, the Sentinel Beam's b3afcad4 and 5d7a9098 among them since 2026-12-01).
   */
  private firingBeams(g: GameShot, fx: ShotEffect, seed: number, camera: THREE.Vector3 | null, end: THREE.Vector3, scales: Readonly<{ scaleA: number; scaleB: number }> = UNIT_SCALES): void {
    const gens = fx.generators ?? []
    const files = gens.length ? this.effectFiles() : null
    if (!files) return
    let goal = false
    gens.forEach((gen, gi) => {
      if (gen.kind !== 'beam' || !BEAM_TRACED.has(gen.shader) || gen.camera === (g.firstPerson ? 2 : 1)) return
      if (!goal) {
        GOAL.multiplyMatrices(this.ctx.root.matrixWorld, frameAlong(end, g.dir, MARKER))
        goal = true
      }
      const at = g.age - Math.max(0, gen.delay?.[0] ?? 0)
      const distance = camera ? camera.distanceTo(AT.setFromMatrixPosition(ANCHOR)) : 0
      const drawn = this.beams.play(`firing:${fx.effect}:${gi}:${seed}`, gen as unknown as BeamEntry, files, ANCHOR, GOAL, at,
        { ...scales, cameraDistance: cameraInput(fx, distance) }, genSeed(seed, gi, 900))
      if (drawn && this.debugWatched) this.debugRows.push({ effect: fx.effect, system: -1, generator: gi, role: 'firing', particles: 0 })
    })
  }

  /** drawsBeam: weapon `key`'s firing effect draws its shot as a beam (`firingBeams`); starts reading the table. */
  drawsBeam(key: string | null): boolean {
    const t = key ? this.shotTable() : null
    const w = key ? t?.weapons[key] : undefined
    const fx = w?.firing ? t?.effects[w.firing] : undefined
    return !!fx?.generators?.some((gen) => gen.kind === 'beam' && BEAM_TRACED.has(gen.shader))
  }

  /** effect draws every shown system of `fx` at `age`, each in the frame `frame(s)` answers. */
  private effect(
    fx: ShotEffect, role: GameShotDebugRow['role'], age: number, killAt: number, seed: number, rank: number,
    camera: THREE.Vector3 | null, firstPerson: boolean, scoped: boolean, frame: (s: IdleSystem) => THREE.Matrix4,
    scales: Readonly<{ scaleA: number; scaleB: number }> = UNIT_SCALES,
  ): void {
    const systems = fx.systems
    for (let si = 0; si < systems.length; si++) {
      const s = systems[si]
      if (!systemShown(s, firstPerson, scoped)) continue
      frame(s)
      this.system(fx, s, si, role, age, killAt, seed, rank, camera, scales)
    }
  }

  /**
   * system simulates and writes system `s` of `fx` in the frame ANCHOR (world space), turned to the
   * system's emitter frame (`shotEmitterFrame`).
   */
  private system(fx: ShotEffect, s: IdleSystem, si: number, role: GameShotDebugRow['role'], age: number, killAt: number, seed: number, rank: number, camera: THREE.Vector3 | null, scales: Readonly<{ scaleA: number; scaleB: number }> = UNIT_SCALES): void {
    const pool = this.pools.poolOf(this.poolKey(fx, si), s, this.files)
    if (!pool) return
    // A one-shot system already over (or not started) draws nothing: not simulated (`onceDone`, exact).
    const armed = effectDebugArmed()
    if (onceDone(s, age, rank * 32 + si, killAt) || effectSystemHidden(fx.effect, si)) {
      if (this.debugWatched) this.debugRows.push({ effect: fx.effect, system: si, role, particles: 0 })
      if (armed) noteSystemTotals(fx.effect, si, role, seed, age, 0, -1)
      return
    }
    const cost = costStart()
    const distance = camera ? camera.distanceTo(AT.setFromMatrixPosition(ANCHOR)) : 0
    const input = cameraInput(fx, distance, s)
    const frame = shotEmitterFrame(s, ANCHOR)
    const inputs = simInputs(scales.scaleA, scales.scaleB, input)
    // Emission shape 6 in a world system drops onto the map under each particle (`groundSnap`, `FrameGroundProbe`).
    inputs.ground = s.emitter.shape === SHAPE_DEBRIS && s.coordinateSystem === 0 ? this.groundProbe(frame) : undefined
    simulateOnce(s, age, seed, rank * 32 + si, inputs, this.particles, killAt, armed ? DEBUG_COUNTS : null)
    inputs.ground = undefined
    const from = pool.n
    for (const p of this.particles) this.pools.write(pool, p, frame, ROOT_INV)
    if (armed) {
      // The detonation and shot systems draw from the CPU simulation (simulateOnce, Pools.write).
      const row = systemRow(fx.effect, si, role, this.particles, frame, camera, camera ? distance : NaN, input, pool.ready, pool.mesh.material as THREE.ShaderMaterial, 'cpu')
      row.billHalf = billHalfOf(pool.bill, from, pool.n)
      row.particle = s.particle
      this.fadeRows.push(row)
      noteSystemTotals(fx.effect, si, role, seed, age, this.particles.length, DEBUG_COUNTS.spawned)
    }
    if (cost) costEnd(this.costOf(fx, role), cost, this.particles.length, undefined, camera ? distance : NaN)
    if (this.debugWatched) this.debugRows.push({ effect: fx.effect, system: si, role, particles: this.particles.length })
  }

  /** hasGrenade: the library has effects for grenade rank `rank` (starts reading it). */
  hasGrenade(rank: number): boolean {
    return (this.shotTable()?.grenades[String(rank)]?.flight.length ?? 0) > 0
  }

  /**
   * drawGrenade draws the effects grenade rank `rank`'s projectile carries (its attachments, read
   * from its `proj` tag) at `at` (the action root's space), `age` seconds after the throw: each
   * system looping for as long as the projectile lives (`simulateSystem`), as the game plays an
   * attached effect until its owner is gone. FILLS: the effect's frame is the world's axes (the
   * projectile's own orientation is not in the film); its particles move with the projectile (the
   * systems are local to it). False when the library has nothing for the rank.
   */
  drawGrenade(rank: number, at: THREE.Vector3, age: number, seed: number, track: CarrierTrack | null = null): boolean {
    const t = this.shotTable()
    const g = t?.grenades[String(rank)]
    if (!t || !g || g.flight.length === 0) return false
    this.drawAttached(t, g.flight, at, age, seed, 300, (id) => attachedScales(g.flightScales, id), null, track)
    return true
  }

  /**
   * drawGrenadeIdle draws the effects grenade rank `rank`'s equipment carries (the grenade lying on
   * a dispenser: its object attachments, `weapons.GrenadeShot.Idle`) at `at` (the action root's
   * space), looping, `age` seconds into the replay. INFERRED: they play from the replay's start
   * (when the game spawned the grenade is not published), at the grenade's origin (the attachment
   * marker c510bc96 sits there; the effect's own location 54b94882 is not on the model), always on
   * (their scale function is not one of the equipment's). False when the library has none.
   */
  drawGrenadeIdle(rank: number, at: THREE.Vector3, age: number, seed: number): boolean {
    const t = this.shotTable()
    const g = t?.grenades[String(rank)]
    const idle = g?.idle
    if (!t || !g || !idle || idle.length === 0) return false
    this.drawAttached(t, idle, at, age, seed, 400, (id) => attachedScales(g.idleScales, id))
    return true
  }

  /**
   * preparePadItems makes, at load, the pools of the pad effects (`PAD_ITEM_DRAWN_EFFECTS`) the
   * equipment items of model keys `keys` carry (`drawPadItem`), or every item's (`'all'`).
   */
  async preparePadItems(keys: Iterable<string> | 'all'): Promise<void> {
    const t = await this.readTable()
    if (!t?.padItems) return
    const effects = new Set<ShotEffect>()
    for (const key of keys === 'all' ? Object.keys(t.padItems) : keys) {
      for (const e of t.padItems[key]?.effects ?? []) if (PAD_ITEM_DRAWN_EFFECTS.has(e.effect) && t.effects[e.effect]) effects.add(t.effects[e.effect])
    }
    await Promise.all([...effects].map((fx) => this.prepareEffect(fx, false, true)))
  }

  /**
   * drawPadItem draws the pad effects (`PAD_ITEM_DRAWN_EFFECTS`: 7e955dc0's line and floating icon)
   * of the equipment item of model key `key` sitting on its pad, the item held with its origin at
   * `at` (the action root's space; the game's hold, `pickups3d.padItemHeldOrigin`, which keeps
   * fx_root on the pad's spin axis), turned by `turn` and scaled by `scale` (its ground scale), looping,
   * `age` seconds into the replay. Each effect plays at its attachment marker's frame on the item
   * (fx_root, c510bc96), at the scales the pad sets (`padItemScales`); the camera distance input runs
   * over the effect's range ([1, 15]) as for any attached effect (`drawAttached`). The brackets
   * (system 0) draw at alpha 0 there (ground_pickup 1). INFERRED: the effect is not scaled with the
   * item's ground scale (only its marker's place is), and it plays from the replay's start (when the
   * pad spawned the item is not published). The item's lens flares and cheap lights hang on markers
   * of its model, so they are placed from the drawn copy's origin `modelAt` (same turn and scale;
   * `at` without one), never from the pad hold. False when the library has none for the key.
   */
  drawPadItem(key: string, at: THREE.Vector3, turn: THREE.Quaternion, scale: number, age: number, seed: number, modelAt: THREE.Vector3 = at): boolean {
    const t = this.shotTable()
    const item = t?.padItems?.[key]
    if (!t || !item) return false
    let drawn = this.drawPadItemParts(key, item, modelAt, turn, scale, age, seed)
    item.effects.forEach((e, i) => {
      const m = item.markers[e.marker]
      if (!PAD_ITEM_DRAWN_EFFECTS.has(e.effect) || !t.effects[e.effect] || !m) return
      const scales = padItemScales(item, e)
      if (scales.scaleA <= 0) return
      PAD_AT.set(m.p[0], m.p[1], m.p[2]).multiplyScalar(scale).applyQuaternion(turn).add(at)
      PAD_TURN.copy(turn).multiply(PAD_MARKER_Q.set(m.q[0], m.q[1], m.q[2], m.q[3]).normalize())
      this.drawAttached(t, [e.effect], PAD_AT, Math.max(0, age), seed, 700 + i * 8, scales, PAD_TURN)
      drawn = true
    })
    return drawn
  }

  /**
   * preparePadItemFlares makes, at load and hidden, the lens flare sprites of every pad item that
   * carries one (`PadItemShot.flares`: the Active Camo's, the Overshield's), one moving source per
   * item, flare and pad spot of `spots` (`padItemFlareKey`); `drawPadItem` places them. A spot not
   * made here draws no flare (never a sprite made after the warm-up).
   */
  async preparePadItemFlares(spots: Iterable<number>): Promise<void> {
    const t = await this.readTable()
    const base = this.ctx.weaponLibrary?.() ?? null
    if (!t?.padItems || !base) return
    const indices = [...spots]
    for (const [key, item] of Object.entries(t.padItems)) {
      item.flares?.forEach((f, fi) => {
        for (const spot of indices) {
          this.padFlares ??= new LevelLensFlares3d(this.ctx.root, base, '', false)
          this.padFlares.buildMoving(padItemFlareKey(key, fi, spot), f.flare)
        }
      })
    }
  }

  /**
   * drawPadItemParts places pad item `key`'s lens flares (`preparePadItemFlares`, weighed in `end`)
   * and adds its cheap lights to the light pool, each at its attachment marker on the drawn item
   * (origin `at`, the drawn copy's), while its scale A (`padItemPartScales`: 105e91da = invert(`on`), 1 on a
   * pad: on, by the owner's observation of the game) is above 0. A light loops on its own functions at those scales (`lightAt`), its
   * color times intensity faded by its camera distance fade (`cameraFadeFactor`: the camo's 30 to 60).
   * The flares keep the tag's own radii, intensities, fades and occlusion box (`LevelLensFlares3d`).
   */
  private drawPadItemParts(key: string, item: PadItemShot, at: THREE.Vector3, turn: THREE.Quaternion, scale: number, age: number, seed: number): boolean {
    if (!item.flares?.length && !item.lights?.length) return false
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    let drawn = false
    const place = (marker: string): boolean => {
      const m = item.markers[marker]
      if (!m) return false
      PAD_AT.set(m.p[0], m.p[1], m.p[2]).multiplyScalar(scale).applyQuaternion(turn).add(at)
      PAD_WORLD.copy(PAD_AT).applyMatrix4(root.matrixWorld)
      return true
    }
    if (this.padFlares && item.flares?.length) {
      PAD_ROOT_INV.copy(root.matrixWorld).invert()
      item.flares.forEach((f, fi) => {
        if (padItemPartScales(item, f).scaleA <= 0 || !place(f.marker)) return
        // The marker's forward (its frame's local +X, turned as `drawPadItem` turns it), in world space.
        const q = item.markers[f.marker].q
        PAD_MARKER_Q.set(q[0], q[1], q[2], q[3]).normalize().premultiply(turn)
        FLARE_FORWARD.set(1, 0, 0).applyQuaternion(PAD_MARKER_Q).transformDirection(root.matrixWorld)
        if (this.padFlares!.place(padItemFlareKey(key, fi, seed), PAD_WORLD, PAD_ROOT_INV, FLARE_FORWARD)) drawn = true
      })
    }
    const camera = this.ctx.cameraPosition?.(PAD_CAM) ?? null
    const k = root.matrixWorld.getMaxScaleOnAxis()
    item.lights?.forEach((l, li) => {
      const scales = padItemPartScales(item, l)
      if (scales.scaleA <= 0 || !place(l.marker)) return
      const x = lightAge(l, Math.max(0, age), true)
      if (x === null) return
      // The fade's distances are game units: the root's (the light's radius is scaled by k the same way).
      const fade = camera ? cameraFadeFactor(l, camera.distanceTo(PAD_WORLD) / Math.max(k, 1e-6)) : 1
      if (fade <= 0) return
      const v = lightAt(l, x, scales.scaleA, scales.scaleB, {}, lightSeed(seed, li, 1))
      if (v.radius <= 0) return
      PAD_LIGHT_COLOR.setRGB(...v.color, THREE.LinearSRGBColorSpace)
      this.ctx.flashes.add(PAD_WORLD, PAD_LIGHT_COLOR, Math.PI * k * k * v.intensity * fade, v.radius * k)
      drawn = true
    })
    return drawn
  }

  /**
   * drawShotFlight draws the effects weapon `key`'s projectile carries (`WeaponShot.flight`, its
   * `proj` attachments: the Cindershot's 59b431bd, a system, two generators and a light) on the film's
   * own flight of that projectile (`doc.projectiles`), at `at` (the action root's space), `age`
   * seconds after the shot, looping as a grenade's (`drawGrenade`), its frame's X along `dir` (the
   * flight's heading, as the shots layer's `frameAlong`; world axes when null). False when the
   * library has no flight effect for the weapon: the flights layer then keeps its own head.
   */
  drawShotFlight(key: string, at: THREE.Vector3, dir: THREE.Vector3 | null, age: number, seed: number, charged = false, frame = -1, track: CarrierTrack | null = null): boolean {
    const t = this.shotTable()
    const w = t?.weapons[key]
    if (!t || !w) return false
    // A shot the film marks charged draws the weapon's charged barrel's flight AND that barrel's
    // chargedVisual in place of barrel 0's flight (LOCAL-CHANGE, fix/charged-shot), as `draw` does.
    const chargedBarrel = charged && w.chargedBarrel != null ? w.barrels?.[w.chargedBarrel - 1] : undefined
    const ids = chargedBarrel ? [...chargedBarrel.flight, ...(chargedBarrel.chargedVisual ? [chargedBarrel.chargedVisual] : [])] : w.flight
    const scalesOf = chargedBarrel ? chargedBarrel.flightScales : w.flightScales
    if (!ids.some((id) => t.effects[id])) return false
    let turn: THREE.Quaternion | null = null
    if (dir && dir.lengthSq() > 1e-12) {
      frameAlong(AT.set(0, 0, 0), FLIGHT_DIR.copy(dir).normalize(), FLIGHT_FRAME)
      turn = FLIGHT_TURN.setFromRotationMatrix(FLIGHT_FRAME)
    }
    this.drawAttached(t, ids, at, age, seed, 600, (id) => attachedScales(scalesOf, id), turn, track)
    {
      // Recorded unconditionally (round 2, fix/pp-core2): see `draw`'s own call for why.
      const barrelIndex = chargedBarrel ? (w.chargedBarrel ?? 0) : 0
      this.recordFlightDebug('flightsLayer', frame, '?', key, -1, charged, barrelIndex, ids, !!chargedBarrel?.chargedVisual, t)
    }
    return true
  }

  /** shotModelKey: weapon `key`'s barrel projectile's render model key (`WeaponShot.model`, schema 79), null without one. */
  shotModelKey(key: string | null): string | null {
    return (key && this.shotTable()?.weapons[key]?.model) || null
  }

  /** shotModelKeys: `shotModelKey` for weapons `keys`, once the table is read (at load). */
  async shotModelKeys(keys: Iterable<string>): Promise<string[]> {
    const t = await this.readTable()
    if (!t) return []
    return [...new Set([...keys].flatMap((k) => (t.weapons[k]?.model ? [t.weapons[k].model!] : [])))]
  }

  /** hasShotFlight: weapon `key`'s proj carries a flight effect the library has (`drawShotFlight` draws it). */
  hasShotFlight(key: string | null): boolean {
    const t = key ? this.shotTable() : null
    const w = key ? t?.weapons[key] : undefined
    return !!t && !!w && w.flight.some((id) => t.effects[id])
  }

  /**
   * prepareShotFlights: the pools of weapons `keys`' flight effects (`drawShotFlight`), made at
   * load. Every further barrel's flight and chargedVisual effects are made too (LOCAL-CHANGE,
   * fix/charged-shot): a charged shot can land on any play of the match, so its barrel's pools
   * cannot wait for its first play (the project's "made at load" rule).
   */
  async prepareShotFlights(keys: Iterable<string>): Promise<void> {
    const t = await this.readTable()
    if (!t) return
    const effects = new Set<ShotEffect>()
    for (const key of keys) {
      const w = t.weapons[key]
      for (const id of w?.flight ?? []) if (t.effects[id]) effects.add(t.effects[id])
      for (const b of w?.barrels ?? []) {
        for (const id of b.flight) if (t.effects[id]) effects.add(t.effects[id])
        if (b.chargedVisual && t.effects[b.chargedVisual]) effects.add(t.effects[b.chargedVisual])
      }
    }
    await Promise.all([...effects].map((fx) => this.prepareEffect(fx, false)))
  }

  /**
   * drawAttached plays the looping attached effects `ids` at `at` (the action root's space), at the
   * attachment's A and B scales (`scales`, default 1 and 1).
   */
  private drawAttached(t: ShotTable, ids: readonly string[], at: THREE.Vector3, age: number, seed: number, slot: number, scalesOf: Readonly<{ scaleA: number; scaleB: number }> | ((id: string) => Readonly<{ scaleA: number; scaleB: number }>) = UNIT_SCALES, turn: THREE.Quaternion | null = null, track: CarrierTrack | null = null): void {
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    ROOT_INV.copy(root.matrixWorld).invert()
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    if (turn) MARKER.compose(at, turn, UNIT)
    else MARKER.makeTranslation(at.x, at.y, at.z)
    ANCHOR.multiplyMatrices(root.matrixWorld, MARKER)
    const distance = camera ? camera.distanceTo(AT.setFromMatrixPosition(ANCHOR)) : 0
    ids.forEach((id, fi) => {
      const fx = t.effects[id]
      if (!fx) return
      const scales = typeof scalesOf === 'function' ? scalesOf(id) : scalesOf
      fx.systems.forEach((s, si) => {
        if (!systemShown(s, false, false)) return
        const pool = this.pools.poolOf(this.poolKey(fx, si), s, this.files)
        if (!pool) return
        simulateSystem(s, Math.max(0, age), seed | 0, (slot + fi) * 32 + si, simInputs(scales.scaleA, scales.scaleB, cameraInput(fx, distance, s)), this.particles)
        const frame = shotEmitterFrame(s, ANCHOR)
        for (const p of this.particles) this.pools.write(pool, p, frame, ROOT_INV)
      })
      // Its generators loop for as long as the owner lives, as its systems do. A strip among them
      // gets the owner's track as its emitter path (a seek re-lays it, `EmitterPath`).
      const path = track && hasStrips(fx) ? carriedPath(ANCHOR, root.matrixWorld, Math.max(0, age), track) : null
      this.generators(fx, 'flight', Math.max(0, age), seed | 0, slot + fi, ANCHOR, true, scales, path)
      this.lights(fx, Math.max(0, age), seed | 0, ANCHOR, true, false)
    })
  }

  /**
   * grenadeAirborne: whether grenade rank `rank`, detonating `floorGap` over the floor under it,
   * plays its airborne detonation (`detonatesAirborne`); null when the library names no radius.
   */
  grenadeAirborne(rank: number, floorGap: number): boolean | null {
    return detonatesAirborne(this.shotTable()?.grenades[String(rank)]?.materialEffectRadius, floorGap)
  }

  /** grenadeDetonations: `grenadeDetonationsOf` the library's table (empty before it is read). */
  private grenadeDetonations(rank: number, airborne: boolean): readonly ShotEffect[] {
    const t = this.shotTable()
    if (!t) return []
    // Memoized per table: asked per blast per frame (twice with its light), each answer new arrays.
    if (this.detonationMemo?.of !== t) this.detonationMemo = { of: t, grenades: new Map(), weapons: new Map() }
    const k = rank * 2 + (airborne ? 1 : 0)
    let fx = this.detonationMemo.grenades.get(k)
    if (!fx) this.detonationMemo.grenades.set(k, (fx = grenadeDetonationsOf(t, rank, airborne)))
    return fx
  }

  /** weaponDetonations: `weaponDetonationsOf` memoized per table (asked per shot per frame). */
  private weaponDetonations(t: ShotTable, key: string, airborne: boolean, charged = false): readonly ShotEffect[] {
    if (this.detonationMemo?.of !== t) this.detonationMemo = { of: t, grenades: new Map(), weapons: new Map() }
    let four = this.detonationMemo.weapons.get(key)
    if (!four) this.detonationMemo.weapons.set(key, (four = [null, null, null, null]))
    return (four[(airborne ? 1 : 0) + (charged ? 2 : 0)] ??= weaponDetonationsOf(t, key, airborne, charged))
  }

  private detonationMemo: { of: ShotTable; grenades: Map<number, readonly ShotEffect[]>; weapons: Map<string, (readonly ShotEffect[] | null)[]> } | null = null

  /**
   * grenadeNearFadeEnd: how far a camera keeps from grenade rank `rank` to see all of its flight and
   * detonation effects clear of their near fades (`nearFadeEnd`); 0 without one or before the table
   * is read.
   */
  grenadeNearFadeEnd(rank: number): number {
    const t = this.shotTable()
    const g = t?.grenades[String(rank)]
    if (!t || !g) return 0
    const effects = [...g.flight.map((id) => t.effects[id]), ...grenadeDetonationsOf(t, rank, true), ...grenadeDetonationsOf(t, rank, false)]
    return effects.reduce((m: number, fx) => (fx ? Math.max(m, nearFadeEnd(fx)) : m), 0)
  }

  /**
   * detonationSeconds: the longest any grenade's detonation shows, its decals included (0 before
   * the table is read).
   */
  detonationSeconds(): number {
    const t = this.shotTable()
    if (!t) return 0
    if (this.detonationLife?.of === t) return this.detonationLife.seconds
    let m = 0
    const all = [
      ...Object.keys(t.grenades).map(Number).flatMap((rank) => [...grenadeDetonationsOf(t, rank, true), ...grenadeDetonationsOf(t, rank, false)]),
      ...Object.keys(t.weapons).flatMap((key) => allWeaponDetonationsOf(t, key)),
    ]
    for (const fx of new Set(all)) m = Math.max(m, effectSeconds(fx), ...(fx.decals ?? []).map(decalSeconds))
    this.detonationLife = { of: t, seconds: m }
    return m
  }

  /**
   * prepareWeaponDetonations: `prepareGrenades` for the detonations of weapons `keys`' shot
   * projectiles (`weaponDetonationsOf`), so the warm-up compiles and draws them.
   */
  async prepareWeaponDetonations(keys: Iterable<string>): Promise<void> {
    const t = await this.readTable()
    if (!t) return
    const effects = new Set<ShotEffect>()
    for (const key of keys) for (const fx of allWeaponDetonationsOf(t, key)) effects.add(fx)
    await Promise.all([...effects].map((fx) => this.prepareEffect(fx, true, true)))
  }

  /** hasWeaponDetonationLight: weapon `key`'s detonation has a cheap light the third-person view shows. */
  hasWeaponDetonationLight(key: string, airborne: boolean): boolean {
    const t = this.shotTable()
    return !!t && this.weaponDetonations(t, key, airborne).some((fx) => hasShownLights(fx.lights, false))
  }

  /**
   * drawWeaponDetonation draws weapon `key`'s shot projectile blowing up (`weaponDetonationsOf`) at
   * `at` (the action root's space), `age` seconds after the film's detonation, as
   * `drawGrenadeDetonation` draws a grenade's (the same fills: the world up as the surface normal,
   * the flight straight down; `into`, the flight's last heading, for the decals); `charged`, a held
   * charge's release. False when the library has none: the flights layer then stages its own.
   */
  drawWeaponDetonation(key: string, at: THREE.Vector3, airborne: boolean, age: number, seed: number, into: THREE.Vector3 | null = null, charged = false): boolean {
    const t = this.shotTable()
    const effects = t ? this.weaponDetonations(t, key, airborne, charged) : []
    if (effects.length === 0) return false
    if (age < 0) return true
    this.playOnce(effects, at, age, seed, 500, into)
    return true
  }

  /**
   * drawGrenadeDetonation draws grenade rank `rank`'s detonation (`grenadeDetonationsOf`: its
   * surface's effects on the ground, else its projectile's own) at `at` (the action root's space),
   * `age` seconds after it, each system once from the detonation, and stamps its decals on the
   * surface under it. FILL: its locations' frames take the world up as the surface normal and the
   * flight as straight down (the film gives neither). False when the library has none.
   */
  drawGrenadeDetonation(rank: number, at: THREE.Vector3, airborne: boolean, age: number, seed: number, into: THREE.Vector3 | null = null): boolean {
    const effects = this.grenadeDetonations(rank, airborne)
    if (effects.length === 0) return false
    if (age < 0) return true
    this.playOnce(effects, at, age, seed, 400, into)
    return true
  }

  /**
   * drawGrenadeStarted draws grenade rank `rank`'s detonation-started effect (its projectile's
   * `detonationStarted` role: the Plasma's 20842fec, 0.95 s of sparks, a particle generator, a
   * light and a flare) at `at` (the action root's space), `age` seconds after its detonation timer
   * started, once, as `drawGrenadeDetonation` draws a detonation. INFERRED: the timer starts when
   * the grenade sticks or comes to rest (the Plasma's glow from its stick in Jordan's
   * sticky_stuck.mp4, about 1.1 s before its blast). False when the projectile names none.
   */
  drawGrenadeStarted(rank: number, at: THREE.Vector3, age: number, seed: number): boolean {
    const t = this.shotTable()
    const id = t?.grenades[String(rank)]?.roles?.detonationStarted
    const fx = id ? t?.effects[id] : undefined
    if (!fx) return false
    if (age < 0 || age > effectSeconds(fx)) return true
    this.playOnce([fx], at, age, seed, 450)
    return true
  }

  /**
   * playOnce plays `effects` once at `at` (the action root's space), `age` seconds in, each in the
   * fixed frame of a grenade's detonation, and stamps their decals; `slotBase` keeps their seeds
   * apart from the other effects a grenade plays; `into` is the grenade's last heading, for the
   * decals (`stampDecals`).
   */
  private playOnce(effects: readonly ShotEffect[], at: THREE.Vector3, age: number, seed: number, slotBase: number, into: THREE.Vector3 | null = null): void {
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    ROOT_INV.copy(root.matrixWorld).invert()
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    // The frames (`onceFrame`): a method, not a closure made per play.
    this.onceAt = at
    for (let k = 0; k < effects.length; k++) {
      const fx = effects[k]
      noteOnceEffect(fx.effect)
      const slot = slotBase + k * 8
      const systems = fx.systems
      for (let si = 0; si < systems.length; si++) {
        const s = systems[si]
        if (!systemShown(s, false, false)) continue
        this.onceFrame(s.location)
        // EXCEPTION (docs/EXCEPTIONS.md): the Frag's cloud, faster and smaller (DETONATION_CLOUD_EXCEPTIONS).
        const x = DETONATION_CLOUD_EXCEPTIONS[this.poolKey(fx, si)]
        this.system(fx, x ? cloudSystem(s, x.size) : s, si, 'impact', x ? age * x.speed : age, Infinity, seed | 0, slot, camera)
      }
      if (fx.generators?.length) this.generators(fx, 'impact', age, seed | 0, slot, this.onceFrame(fx.systems[0]?.location ?? LOC_NORMAL), false)
      if (fx.lights?.length) this.lights(fx, age, seed | 0, this.onceFrame(fx.systems[0]?.location ?? LOC_NORMAL), false, false)
      if (fx.decals?.length) this.stampDecals(fx.decals, at, age, seed + k, into)
      if (fx.carriers?.length) this.playCarried(fx, age, seed | 0, slot, camera, 0)
    }
  }

  /**
   * playCarried plays the child effects `fx`'s carriers' particles carry (`carrierSystem`), `age`
   * seconds into `fx`, at the detonation `playOnce` places. Each carrier is simulated as any system
   * is (`simulateOnce`: its spawn count, velocity, emission angle and lifespan), and nothing of its
   * own is written; every particle alive then plays each child effect once, `particle.age` seconds
   * in (it starts when the particle spawns), anchored at the particle's point, so the child follows
   * the particle for its life: its systems through `system`, its generators through `generators`
   * (a trail draws behind its moving anchor, the path a grenade's flight trail takes), its lights
   * through `lights`. Each particle's child plays under its own rank (`slot`, the particle's rank in
   * the carrier's spawn order), so a trail keeps its history from frame to frame. INFERRED: a child
   * stops with its particle (the game's child-spawn code is not located); the pools are the ones
   * `prepareEffect` made at load.
   */
  private playCarried(fx: ShotEffect, age: number, seed: number, slot: number, camera: THREE.Vector3 | null, depth: number): void {
    const t = this.shotTable()
    const carriers = fx.carriers
    if (!t || !carriers || depth >= MAX_CARRIED_DEPTH) return
    const out = this.carried[depth]
    for (let ci = 0; ci < carriers.length; ci++) {
      const c = carriers[ci]
      if (effectSystemHidden(fx.effect, `c${ci}`)) continue
      const ids = c.emitter.effects ?? []
      const rank = (slot + 1) * 1024 + ci * 64
      const distance = camera ? camera.distanceTo(AT.setFromMatrixPosition(this.onceFrame(c.location))) : 0
      simulateOnce(c, age, seed, rank, simInputs(1, 1, cameraInput(fx, distance, c)), out)
      const frame = CARRIER_FRAME[depth].copy(shotEmitterFrame(c, this.onceFrame(c.location)))
      for (let k = 0; k < out.length; k++) {
        const p = out[k]
        for (let fi = 0; fi < ids.length; fi++) {
          const child = t.effects[ids[fi]]
          if (!child) continue
          CARRIED_AT[depth].set(p.x, p.y, p.z).applyMatrix4(frame)
          this.playChild(child, p.age, seed, rank + k * 8 + fi, camera, depth)
        }
      }
    }
  }

  /** playChild plays carried effect `fx` once, `age` seconds in, anchored at `CARRIED_AT[depth]` (world space) (`playCarried`). */
  private playChild(fx: ShotEffect, age: number, seed: number, rank: number, camera: THREE.Vector3 | null, depth: number): void {
    const at = CARRIED_AT[depth]
    const place = (): THREE.Matrix4 => ANCHOR.makeTranslation(at.x, at.y, at.z)
    const systems = fx.systems
    for (let si = 0; si < systems.length; si++) {
      const s = systems[si]
      if (!systemShown(s, false, false)) continue
      place()
      this.system(fx, s, si, 'impact', age, Infinity, seed, rank, camera)
    }
    if (fx.generators?.length) this.generators(fx, 'impact', age, seed, rank, place(), false)
    if (fx.lights?.length) this.lights(fx, age, seed, place(), false, false)
    if (fx.carriers?.length) {
      // A child's own carriers play at the particle, the child's place; the outer place is put back.
      const outer = this.onceAt
      this.onceAt = CARRIED_LOCAL[depth].copy(at).applyMatrix4(ROOT_INV)
      this.playCarried(fx, age, seed, rank, camera, depth + 1)
      this.onceAt = outer
    }
  }

  /**
   * stampDecals stamps decal systems `decals` on the surface the blast at `at` (the action root's
   * space) touches, `age` seconds into their effect, lying on that surface's normal: of the first
   * surface under it (`DECAL_REACH` down) and the first along the grenade's last heading `into`
   * (the action root's space; the surface a Spike or a Plasma stuck into, a wall as well as a
   * floor), the one nearer the blast. Cast once per blast. FILL: the blast's own point stands in
   * for the point it touched (the film gives neither the point nor the surface). Nothing within
   * reach: no stamp.
   */
  private stampDecals(decals: readonly ShotDecal[], at: THREE.Vector3, age: number, seed: number, into: THREE.Vector3 | null = null): void {
    const files = this.effectFiles()
    if (!files) return
    let place = this.decalPlaces.get(at)
    if (!place || place.version !== this.ctx.ground.version) {
      const point = this.ctx.root.localToWorld(DECAL_FROM.copy(at))
      const down = this.ctx.ground.hitFace(DECAL_CAST.copy(point).addScaledVector(UP, DECAL_REACH_UP), DOWN, DECAL_REACH_UP + DECAL_REACH)
      let hit = down ? { point: down.point.clone(), normal: down.normal.clone() } : null
      if (into) {
        const dir = DECAL_DIR.copy(into).transformDirection(this.ctx.root.matrixWorld)
        const along = this.ctx.ground.hitFace(DECAL_CAST.copy(point).addScaledVector(dir, -DECAL_REACH_UP), dir, DECAL_REACH_UP + DECAL_REACH)
        if (along && (!hit || along.point.distanceTo(point) < hit.point.distanceTo(point))) hit = { point: along.point.clone(), normal: along.normal.clone() }
      }
      place = { version: this.ctx.ground.version, hit }
      this.decalPlaces.set(at, place)
    }
    const hit = place.hit
    if (!hit) return
    decals.forEach((d, di) => {
      const alpha = decalAlpha(d, age)
      if (alpha <= 0) return
      d.decals.forEach((e, ei) => {
        const salt = di * 16 + ei * 2
        const angle = d.randomRotation ? decalUnit(seed, salt) * Math.PI * 2 : 0
        this.decals.add(e, files, hit.point, hit.normal, decalSide(e, decalUnit(seed, salt + 1)), angle, alpha)
      })
    })
  }

  /**
   * drawEffect draws every shown system of `fx` once at the fixed point `at` (the action root's
   * space), `age` seconds since it started, in the same fixed frame `drawGrenadeDetonation` uses
   * when it has no real hit (world up as the surface normal; no flight/impact direction to use).
   * For an effect supplied directly rather than looked up from the weapon library's own shot
   * table: the Shroud Screen deploy burst's hex-panel shell (`weapons.ShroudMaterial.ShellEffect`,
   * `EquipmentLayer.paintShroud`). False when `fx` is null (the library held nothing drawable).
   */
  /**
   * prepareSupplied makes, at load, the pools of an effect `drawEffect` will be handed (the Shroud
   * Screen's shell, `Equipment3dLayer.prepareEffects`); nothing for null.
   */
  async prepareSupplied(fx: ShotEffect | null): Promise<void> {
    if (fx) await this.prepareEffect(fx, false)
  }

  drawEffect(fx: ShotEffect | null, at: THREE.Vector3, age: number, seed: number, rank: number): boolean {
    if (!fx) return false
    if (age < 0) return true
    this.effectFiles() // an effect supplied directly needs no shot table read, but does need this.files
    const root = this.ctx.root
    root.updateWorldMatrix(true, false)
    const camera = this.ctx.cameraPosition?.(CAM) ?? null
    frameAlong(at, UP, MARKER)
    ANCHOR.multiplyMatrices(root.matrixWorld, MARKER)
    this.effect(fx, 'impact', age, Infinity, seed | 0, rank, camera, false, false, () => ANCHOR)
    return true
  }

  /** hitOf: where shot `g` hits the scenery within its projectile's range, traced once. */
  private hitOf(g: GameShot, w: ProjectileFlight): Hit | null {
    const known = this.hits.get(g.from)
    if (known !== undefined) return known
    const h = this.ctx.ground.hitFace(g.from, g.dir, w.maxRange)
    const hit = h ? { point: h.point, normal: h.normal, length: g.from.distanceTo(h.point) } : null
    this.hits.set(g.from, hit)
    return hit
  }

  dispose(): void {
    this.pools.dispose()
    this.gens.dispose()
    this.trails.dispose()
    this.contrails.dispose()
    this.lit.dispose()
    this.beams.dispose()
    this.decals.dispose()
    this.files?.dispose()
    this.table?.dispose()
    this.unregisterFadeRows()
    this.padFlares?.dispose()
    this.padFlares = null
    if (this.debug && typeof window !== 'undefined') delete (window as unknown as Record<string, unknown>)[DEBUG_HOOK]
  }
}
