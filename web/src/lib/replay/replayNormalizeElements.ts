// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * replayNormalizeElements — the replay document's boundary, ONE ELEMENT AT A TIME.
 *
 * `normalizeReplayDocument` (replayNormalize.ts) maps every top-level array of the document
 * through the functions below, and a live delta (`liveDelta.ts`, docs/LIVE-STREAM.md) maps only
 * the elements it carries through the SAME functions: an element normalized here is exactly the
 * element the whole-document pass produces, with two exceptions that depend on more than the
 * element, both re-applied by the delta path over the whole field:
 *
 * - `tracks`: the translocation cut (`markTranslocationCuts`) crosses `tracks` with
 *   `translocations`; `normalizeTrackElement` leaves it out, the caller marks the cuts.
 * - `vehicles`: the `scenery` flag reads the top-level `vehicleScenery` object (`ctx.sceneryLives`).
 *
 * Four element kinds read `frameIntervalMs` (`actions`, `groundWeapons`, `projectiles`,
 * `tracks`): a delta that moves it is a reset (the protocol says so), never a partial patch.
 */
import {
  decodeFullRate,
  decodeFullRateFlight,
  vitalsOf,
  type ReplayFullRateFlightRaw,
  type ReplayFullRateFlightReady,
} from '@/lib/replay/replayFullRate'
import { normalizeScoreTimeline } from '@/lib/replay/scoreTimeline'
import type { ReplayDocument, ReplayGroundWeapon } from '@/lib/api/types'

import type { ReplayDocumentReady, ReplayGrenadeDetonation, ReplayProjectileAttach, ReplayStep, ReplayXY } from './replayReadyTypes'

/**
 * The grid step of a document that does not publish `frameIntervalMs`: the producer's own
 * (`DefaultFrameIntervalMS`, `libs/film/replay/build.go`).
 */
export const DEFAULT_GRID_STEP_MS = 100

/** What an element's normalization reads besides the element itself. */
export interface ElementContext {
  frameIntervalMs: number | undefined
  /** `vehicleLifeKey`s of the lives `vehicleScenery.hidden` names. */
  sceneryLives: ReadonlySet<string>
}

type RawEl<K extends keyof ReplayDocument> = NonNullable<ReplayDocument[K]> extends readonly (infer E)[] ? E : never
type ReadyEl<K extends keyof ReplayDocumentReady> = NonNullable<ReplayDocumentReady[K]> extends readonly (infer E)[] ? E : never

/** A vehicle LIFE's key: `(slot, gen)`, a life's only key (see `VehicleTrack`). */
export function vehicleLifeKey(slot: number, gen: number): string {
  return `${slot}/${gen}`
}

/** sceneryLivesOf: the scenery verdict's lives as keys (empty without a verdict). */
export function sceneryLivesOf(vehicleScenery: ReplayDocument['vehicleScenery']): Set<string> {
  return new Set((vehicleScenery?.hidden ?? []).map((h) => vehicleLifeKey(h.slot, h.gen)))
}

/** elementContextOf: the context of a raw (or already normalized) document. */
export function elementContextOf(doc: Pick<ReplayDocument, 'frameIntervalMs' | 'vehicleScenery'>): ElementContext {
  return { frameIntervalMs: doc.frameIntervalMs, sceneryLives: sceneryLivesOf(doc.vehicleScenery) }
}

export function normalizeGroundWeaponElement({ flight, ...g }: ReplayGroundWeapon, ctx: ElementContext): ReadyEl<'groundWeapons'> {
  const path = flight ? groundWeaponPathOf(flight, ctx.frameIntervalMs) : undefined
  return path ? { ...g, path } : g
}

export function normalizeFlagCarryElement(f: RawEl<'flagCarries'>): ReadyEl<'flagCarries'> {
  return { ...f, spans: (f.spans ?? []).map((sp) => ({ ...sp, returnProgress: sp.returnProgress ?? [] })) }
}

export function normalizeActionElement(a: RawEl<'actions'>, ctx: ElementContext): ReadyEl<'actions'> {
  return a.ms === undefined ? { ...a, ms: a.t * (ctx.frameIntervalMs ?? DEFAULT_GRID_STEP_MS) } : a
}

export function normalizeCarriedEquipmentElement(c: RawEl<'carriedEquipment'>): ReadyEl<'carriedEquipment'> {
  return { ...c, energy: c.energy ?? [], uses: c.uses ?? [], tracked: c.tracked ?? [] }
}

export function normalizeObjectiveObjectElement(o: RawEl<'objectiveObjects'>): ReadyEl<'objectiveObjects'> {
  return { ...o, pts: o.pts ?? [] }
}

export function normalizeGrenadeReadElement(gr: RawEl<'grenadeReads'>): ReadyEl<'grenadeReads'> {
  return { ...gr, g: gr.g ?? [] }
}

export function normalizeGrenadeElement(g: RawEl<'grenades'>): ReadyEl<'grenades'> {
  const { deto: rawDeto, ...rest } = g as typeof g & { deto?: unknown }
  const deto = grenadeDetonationOf(rawDeto)
  return deto ? { ...rest, deto } : rest
}

export function normalizeInventoryElement(inv: RawEl<'inventory'>): ReadyEl<'inventory'> {
  return { ...inv, am: inv.am ?? [], g: inv.g ?? [] }
}

export function normalizeLoadoutElement(lo: RawEl<'loadouts'>): ReadyEl<'loadouts'> {
  return { ...lo, w: lo.w ?? [], k: lo.k ?? [] }
}

export function normalizeProjectileElement(pr: RawEl<'projectiles'>, ctx: ElementContext): ReadyEl<'projectiles'> {
  const p = (pr.p ?? []) as ReplayStep[]
  // The raw columns never cross: without `frameIntervalMs` (an artifact older than the schema) the flight is
  // dropped, never kept as differential columns that would read as absolute ones.
  const { fullRate: rawFullRate, attach: rawAttach, ...rest } = pr as typeof pr & { fullRate?: ReplayFullRateFlightRaw | null; attach?: unknown }
  return {
    ...rest,
    p,
    z: pr.z && pr.z.length === p.length ? pr.z : undefined,
    ...(rawFullRate && ctx.frameIntervalMs ? { fullRate: decodeFullRateFlight(rawFullRate, ctx.frameIntervalMs) } : {}),
    attach: attachOf(rawAttach),
  }
}

export function normalizeRosterElement(e: RawEl<'roster'>): ReadyEl<'roster'> {
  return { ...e, presence: e.presence ?? [] }
}

export function normalizeShotElement(s: RawEl<'shots'>): ReadyEl<'shots'> {
  return { ...s, o: s.o ?? 0 }
}

export function normalizeBurstElement(b: RawEl<'bursts'>): ReadyEl<'bursts'> {
  return { ...b, holes: b.holes ?? [] }
}

export function normalizeStructureElement(s: RawEl<'structure'>): ReadyEl<'structure'> {
  return { ...s, poly: (s.poly ?? []) as ReplayXY[] }
}

/** A track WITHOUT its translocation cuts: the caller runs `markTranslocationCuts` over the field. */
export function normalizeTrackElement({ fullRate, ...t }: RawEl<'tracks'>, ctx: ElementContext): ReadyEl<'tracks'> {
  return {
    ...t,
    points: t.points ?? [],
    // A document carrying it also carries `frameIntervalMs` (both date from schema 109 or later).
    ...(fullRate && ctx.frameIntervalMs ? { fullRate: decodeFullRate(fullRate, ctx.frameIntervalMs) } : {}),
    vitals: vitalsOf(fullRate, ctx.frameIntervalMs, t.points ?? []),
  }
}

export function normalizeVehicleElement(v: RawEl<'vehicles'>, ctx: ElementContext): ReadyEl<'vehicles'> {
  return {
    ...v,
    ...(ctx.sceneryLives.has(vehicleLifeKey(v.slot, v.gen)) ? { scenery: true } : {}),
    samples: v.samples ?? [],
    rides: (v.rides ?? []).map((r) => ({ ...r, aim: r.aim ?? [] })),
  }
}

export function normalizeWeaponPadElement(pad: RawEl<'weaponPads'>): ReadyEl<'weaponPads'> {
  return { ...pad, spawns: pad.spawns ?? [], presence: pad.presence ?? [] }
}

export function normalizeZoneStateElement(z: RawEl<'zoneStates'>): ReadyEl<'zoneStates'> {
  return { ...z, spans: z.spans ?? [], gauge: z.gauge ?? [], gaugeRamps: z.gaugeRamps ?? [] }
}

/** An element the boundary keeps as-is (the array is only filled in when null). */
const asIs = <T>(el: T): T => el

/**
 * ELEMENT_NORMALIZERS — every top-level array the boundary fills in, with its element's
 * normalization. A field missing here is not an array the boundary knows.
 */
export const ELEMENT_NORMALIZERS: Readonly<Record<string, (el: never, ctx: ElementContext) => unknown>> = {
  abilities: asIs,
  abilityCharges: asIs,
  abilityImpulses: asIs,
  actions: normalizeActionElement,
  ammoReads: asIs,
  bombArmings: asIs,
  bombCarries: asIs,
  bombEvents: asIs,
  bursts: normalizeBurstElement,
  carriedEquipment: normalizeCarriedEquipmentElement,
  damages: asIs,
  drawnWeapons: asIs,
  equipmentChanges: asIs,
  equipmentEpisodes: asIs,
  equipmentPlacements: asIs,
  flagCarries: normalizeFlagCarryElement,
  geometry: asIs,
  grappleLines: asIs,
  grenadeLabels: asIs,
  grenadeReads: normalizeGrenadeReadElement,
  grenades: normalizeGrenadeElement,
  groundWeapons: normalizeGroundWeaponElement,
  inventory: normalizeInventoryElement,
  killCauses: asIs,
  knockbacks: asIs,
  loadouts: normalizeLoadoutElement,
  neutralDeaths: asIs,
  objectKnockbacks: asIs,
  objectiveObjects: normalizeObjectiveObjectElement,
  objectives: asIs,
  padPickups: asIs,
  pickups: asIs,
  projectiles: normalizeProjectileElement,
  riftPoses: asIs,
  roster: normalizeRosterElement,
  shots: normalizeShotElement,
  skullCarries: asIs,
  stances: asIs,
  structure: normalizeStructureElement,
  tracks: normalizeTrackElement,
  translocations: asIs,
  vehicleCycles: asIs,
  vehicles: normalizeVehicleElement,
  vipCrown: asIs,
  weaponChanges: asIs,
  weaponPads: normalizeWeaponPadElement,
  zoneStates: normalizeZoneStateElement,
}

/**
 * normalizeTopLevelValue — a top-level NON-array field as the boundary leaves it. Objects that
 * keep the right to be absent (`bombStats`, `coverage`, `identity`, `scoreTimeline`) get their
 * nested arrays filled in; every other field passes through as-is (`...raw`).
 */
export function normalizeTopLevelValue(field: string, value: unknown): unknown {
  switch (field) {
    case 'bombStats': {
      const v = value as ReplayDocument['bombStats']
      return v == null ? undefined : { ...v, players: v.players ?? [] }
    }
    case 'coverage': {
      const v = value as ReplayDocument['coverage']
      return v ? { ...v, fallbacks: v.fallbacks ?? [] } : undefined
    }
    case 'identity': {
      const v = value as ReplayDocument['identity']
      return v ? { ...v, players: v.players ?? [], bipedSlots: v.bipedSlots ?? [], statborgSlots: v.statborgSlots ?? [] } : undefined
    }
    case 'scoreTimeline':
      return normalizeScoreTimeline(value as ReplayDocument['scoreTimeline'])
    default:
      return value
  }
}

/**
 * groundWeaponPathOf: a moved ground weapon's published flight (schema 145, the projectile
 * encoding) as a ready path, or undefined. `fullRate` goes through the projectiles' own
 * `decodeFullRateFlight` (its `t` is already absolute, see `flights3d.buildFlights`); without it,
 * the grid points become absolute frames `t0 + dt`, kept only when every point has its height.
 * Fewer than two samples is no motion.
 */
function groundWeaponPathOf(
  flight: NonNullable<ReplayGroundWeapon['flight']>,
  frameIntervalMs: number | undefined,
): ReplayFullRateFlightReady | undefined {
  const rawFullRate = (flight as { fullRate?: ReplayFullRateFlightRaw }).fullRate
  if (rawFullRate && frameIntervalMs) {
    const fr = decodeFullRateFlight(rawFullRate, frameIntervalMs)
    return fr.t.length >= 2 && fr.x.length === fr.t.length && fr.y.length === fr.t.length && fr.z.length === fr.t.length ? fr : undefined
  }
  const p = (flight.p ?? []) as ReplayStep[]
  const z = flight.z ?? []
  if (p.length < 2 || z.length !== p.length) return undefined
  return { t: p.map((st) => flight.t0 + st[0]), x: p.map((st) => st[1]), y: p.map((st) => st[2]), z: [...z] }
}

/** grenadeDetonationOf: a throw's published detonation (schema 129) when every field is there, undefined otherwise. */
function grenadeDetonationOf(raw: unknown): ReplayGrenadeDetonation | undefined {
  const d = raw as Partial<ReplayGrenadeDetonation> | undefined
  if (!d || ![d.t, d.x, d.y, d.z].every(Number.isFinite)) return undefined
  return { t: d.t as number, x: d.x as number, y: d.y as number, z: d.z as number }
}

/**
 * attachOf: a projectile's published attach (schema 128) when the frame, the parent and the node are there,
 * undefined otherwise. The published pose (raw 16-bit integers, range not proven) is never read: the projectile
 * sits on the node itself.
 */
function attachOf(raw: unknown): ReplayProjectileAttach | undefined {
  const a = raw as Partial<ReplayProjectileAttach> | undefined
  if (!a || !Number.isFinite(a.fromFrame) || !Number.isFinite(a.parentSlot) || !Number.isFinite(a.node)) return undefined
  return { fromFrame: a.fromFrame as number, parentSlot: a.parentSlot as number, node: a.node as number }
}
