// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * objectives3dModel.ts — WHAT THE 3D OBJECTIVES LAYER PLACES AT A FRAME, with no three.js.
 *
 * No rule is rewritten here: a zone's live state, the skull's presence, and the place of a flag,
 * bomb or carried object are the 2D view's own, called as they are. This module only translates
 * their answers into 3D's vocabulary:
 *  - a ZONE is visible when its state allows it, tinted by its owner;
 *  - an OBJECT (flag, skull, bomb) is either with its carrier (in hand for the flag and the
 *    skull, above them for the bomb), or on the ground at a Halo (x, y) point, with a height
 *    hint to find the right floor (`ObjectPlace`).
 *
 * The height hint comes from the carrier closest in time: the first floor under the ceiling would
 * sometimes be a roof. A loose object whose film records its height (schema 152: a dropped flag's
 * `path`, the Oddball's `pts[].z`) also falls through the air to that floor (`looseObjectAt`).
 */
import type { FilmAllegiance } from '@/lib/replay/filmAllegiance'
import type { XY } from '@/lib/replay/replayLogic'
import type {
  ReplayBombCarry,
  ReplayDocumentReady,
  ReplayFlagCarryReady,
  ReplayObjectiveObjectReady,
  ReplaySkullCarry,
  ReplayZoneStateReady,
} from '@/lib/replay/replayNormalize'
import { filmClockTrusted } from '@/lib/replay/scoreTimeline'

import { BOMB_DETONATION_STAT } from '../layers/bombBlastFx'
import { bombCarrierActiveAt, bombGroundAt } from '../layers/bombCarrierLayer'
import { flagPlaceAt, flagSpanAt } from '../layers/flagCarriesLayer'
import { objectiveObjectAt } from '../layers/objectiveObjectsLayer'
import type { ObjectiveElementReady } from '../layers/objectivesLayer'
import { skullCarrierActiveAt } from '../layers/skullCarrierLayer'
import { gaugeRampAt, zoneCatalogMatches, zoneElementsOf, zoneLetterOf } from '../layers/zoneStatesLayer'

import { carriedGlyphPlaceAt, type CarrierPosAt } from '../model/carriedGlyphPlace'
import { covers } from '../model/replaySpans'
import { skullPresenceAt } from '../model/skullPresence'

// ---------------------------------------------------------------------------------------------
// Toggles

/**
 * The 2D drawer's per-family toggles: `showFlagCarries`, `showVipCrown`, `showBombCarrier`. The
 * carried skull has no marker in 3D: its carrier holds it in hand.
 */
export interface Objectives3dFamilies {
  flags: boolean
  vipCrown: boolean
  bombCarrier: boolean
}

/** What the layer shows at this frame, family by family. */
export interface Objectives3dShown extends Objectives3dFamilies {
  /** Mode zones and markers (`showModeObjectives` in 2D). */
  zones: boolean
  /** The skull on the ground: 2D paints it with no toggle. */
  skullFree: boolean
}

/**
 * objectivesShown — without the per-family toggles, `show.objectives` drives all of them; with
 * them, each family follows its own as in 2D, and the skull on the ground always stays visible.
 */
export function objectivesShown(objectives: boolean, families: Objectives3dFamilies | null): Objectives3dShown {
  if (!families) {
    return { zones: objectives, skullFree: objectives, flags: objectives, vipCrown: objectives, bombCarrier: objectives }
  }
  return { zones: objectives, skullFree: true, ...families }
}

// ---------------------------------------------------------------------------------------------
// Side inks

/**
 * sideInkOf — the ink of a film side as seen from the viewpoint, or `null` when allegiance does
 * not place it (side `-1`, a watched player outside the film): the caller then serves its neutral.
 */
export function sideInkOf(
  allegiance: Pick<FilmAllegiance, 'ofTeam'>,
  teamColorOf: (isAlly: boolean) => string,
): (team: number) => string | null {
  return (team) => {
    const ally = allegiance.ofTeam(team)
    return ally === null ? null : teamColorOf(ally)
  }
}

// ---------------------------------------------------------------------------------------------
// Zones

/** A zone prepared once per objectives list. */
export interface PreparedZone {
  e: ObjectiveElementReady
  /** Its live state, when the catalog is reachable (see `zoneCatalogMatches`). */
  state: ReplayZoneStateReady | null
  /** The zone's A-C letter, or null (`zoneLetterOf`). */
  letter: string | null
}

export interface PreparedObjectives {
  zones: PreparedZone[]
  markers: ObjectiveElementReady[]
}

/**
 * prepareObjectives — the join `useZoneStates` performs: zones in the served order (the one
 * `zoneRef` indexes), and their state when the catalog is reachable.
 */
export function prepareObjectives(
  objectives: readonly ObjectiveElementReady[],
  doc: Pick<ReplayDocumentReady, 'zoneStates' | 'coverage'>,
): PreparedObjectives {
  const zoneElements = zoneElementsOf(objectives)
  const joinable = zoneCatalogMatches(doc.coverage?.zones?.catalog, zoneElements.length)
  const zones = zoneElements.map((e, ref) => {
    const state = joinable ? (doc.zoneStates.find((s) => s.zoneRef === ref) ?? null) : null
    return { e, state, letter: state ? zoneLetterOf(state.letterRank) : null }
  })
  return { zones, markers: objectives.filter((e) => e.kind === 'marker') }
}

/** The marker roles of a CTF base: in game the base is its stand (a map-variant object) and the flag on it. */
const FLAG_BASE_ROLES: ReadonlySet<string> = new Set(['flag_spawn', 'flag_delivery'])

/** The skull's spawn: the game has nothing there but the skull, which the 3D draws where it rests (`skullPlaceAt`). */
const SKULL_SPAWN_ROLE = 'oddball_spawn'

/**
 * markersToDraw: the mode markers the 3D draws as poles. Once the game's flag model is drawn, the
 * flag bases give way to it: their pole stood where the flag stands and hid it. The skull's spawn
 * never draws one: on Recharge it stood between the batteries like a flag pole (Jordan, 2026-11-26).
 */
export function markersToDraw(markers: readonly ObjectiveElementReady[], flagDrawn: boolean): readonly ObjectiveElementReady[] {
  return markers.filter((e) => e.role !== SKULL_SPAWN_ROLE && !(flagDrawn && FLAG_BASE_ROLES.has(e.role)))
}

/** The owner ink and the neutral zone ink. */
export interface ZoneInks {
  inkOf: (team: number) => string | null
  /** The "no side" ink for zones (`inks.zone.fill`). */
  neutral: string
}

/** A hill requires an active span; another zone requires a measured state. */
export function zoneDisplayInkAt(z: PreparedZone, frame: number, k: ZoneInks): string | null {
  const now = z.state?.spans.find((span) => covers(span, frame))
  if (!now || (z.e.role === 'hill' && !now.active)) return null
  return (now.owner != null ? k.inkOf(now.owner) : null) ?? k.neutral
}

/**
 * zoneOwnedAt: the zone shows its owner's ink at `frame` (`zoneDisplayInkAt` gives a side's ink,
 * not the neutral one). The hill wall reads it as capturing_cap 1 (`zoneWall3d`).
 */
export function zoneOwnedAt(z: PreparedZone, frame: number, k: ZoneInks): boolean {
  const now = z.state?.spans.find((span) => covers(span, frame))
  if (!now || (z.e.role === 'hill' && !now.active) || now.owner == null) return false
  return k.inkOf(now.owner) !== null
}

/** zoneSpanAt: the zone's state span at `frame` when the zone is shown then (a hill only while active), else null. */
export function zoneSpanAt(z: PreparedZone, frame: number): ReplayZoneStateReady['spans'][number] | null {
  const now = z.state?.spans.find((span) => covers(span, frame))
  if (!now || (z.e.role === 'hill' && !now.active)) return null
  return now
}

/**
 * zoneGlyphOf: the zone waypoint's `control_point` state (`mp_control_area`): "koth" for a hill,
 * the zone's letter ("a".."f") for a lettered zone, null otherwise (no waypoint).
 */
export function zoneGlyphOf(z: Pick<PreparedZone, 'e' | 'letter'>): string | null {
  if (z.e.role === 'hill') return 'koth'
  const l = z.letter?.toLowerCase() ?? null
  return l !== null && /^[a-f]$/.test(l) ? l : null
}

/** The mvar type of the KOTH Capture Zone (bloc 01a46de6): its boundary is the hill wall (`zoneWall3d`). */
export const KOTH_ZONE_TYPE = -1476457415
/** The mvar type of the Stronghold Capture Zone (bloc f95a2c76): its boundary is `strongholdWall3d`. */
export const STRONGHOLD_ZONE_TYPE = 1818458590

/**
 * zoneWallKind: which wall the zone's OBJECT draws (the game draws its object's boundary shader,
 * not its role's: 46 hills are Stronghold Capture Zones and 6 strongholds zones KOTH Capture Zones
 * in map_objectives.json). Any other type (Total Control Zone 850884602, landgrab, extraction, an
 * older server's 0) keeps the low flat wall.
 */
export function zoneWallKind(e: Pick<ObjectiveElementReady, 'typeId'>): 'hill' | 'stronghold' | 'flat' {
  if (e.typeId === KOTH_ZONE_TYPE) return 'hill'
  if (e.typeId === STRONGHOLD_ZONE_TYPE) return 'stronghold'
  return 'flat'
}

/**
 * The Strongholds wall's state inputs at a frame (mat 40970501's functions, identity curves 0..1:
 * neutral_capturing, capturing_captured, captured_contested; zone-walls-and-objectives.md) and its
 * two team colors: `team` is the object's (pvTeamColors[pmTeamIndex]), `opposing` the opposing
 * team's (pvTeamColors[oppteamcolor], from `opposing_team`); null where the state does not read it.
 */
export interface StrongholdWallState {
  team: string | null
  opposing: string | null
  neutralCapturing: number
  capturingCaptured: number
  capturedContested: number
}

/**
 * strongholdWallStateAt: what the zone's state model says, as the wall's inputs. The game feeds
 * these from runtime functions the decode does not trace, so the mapping is INFERRED from their
 * names, as states that blend one into the next (neutral -> capturing -> captured -> contested):
 *  - no owner, no measured pusher: neutral (all 0, the grey neutralteam x B);
 *  - no owner, a ramp pushed by a side (`gaugeRamps[].capturingTeam`): capturing, neutral_capturing
 *    1 with the pusher as the object's team;
 *  - an owner: captured, capturing_captured 1 with the owner's team, whatever ramp covers the
 *    frame. The game's contested (both sides inside, a frozen gauge) is not measured, and a ramp
 *    pushed by another side on a held zone is NOT it: on Live Fire Strongholds 19628ee2 zone B
 *    carries one while the other team takes it (frames 5536-5836, owner 1, capturingTeam 0) and
 *    another over its whole next ownership (5839-6719, owner 0, capturingTeam 1). Reading those as
 *    contested drew the wall in the non-owner's color, the inverse of the waypoint (Jordan,
 *    2026-12-06). captured_contested therefore stays 0 and the wall shows the owner, as the
 *    waypoint does (`zoneOwnershipOf`).
 * A pusher the film does not name is never inferred (the 2D's rule). Shown when
 * `zoneDisplayInkAt` shows the zone (null otherwise). `holdFrames` reads the ramps as the 2D's
 * staircase does (`gaugeRampAt`).
 */
export function strongholdWallStateAt(z: PreparedZone, frame: number, k: ZoneInks, holdFrames: number): StrongholdWallState | null {
  const now = z.state?.spans.find((span) => covers(span, frame))
  if (!now || (z.e.role === 'hill' && !now.active)) return null
  const ownerInk = now.owner != null ? k.inkOf(now.owner) : null
  if (ownerInk !== null) return { team: ownerInk, opposing: null, neutralCapturing: 1, capturingCaptured: 1, capturedContested: 0 }
  const ramp = z.state ? gaugeRampAt(z.state.gaugeRamps, frame, holdFrames) : null
  const pusher = ramp?.capturingTeam ?? null
  const pusherInk = pusher !== null ? k.inkOf(pusher) : null
  if (pusherInk !== null) return { team: pusherInk, opposing: null, neutralCapturing: 1, capturingCaptured: 0, capturedContested: 0 }
  return { team: null, opposing: null, neutralCapturing: 0, capturingCaptured: 0, capturedContested: 0 }
}

// ---------------------------------------------------------------------------------------------
// Carried or placed objects

/** A player's feet height (Halo z) at a frame, or null. */
export type FeetZAt = (xuid: string, frame: number) => number | null

/**
 * A loose object's recorded height (schema 152): `z` its origin's Halo z now, `zRest` its origin's
 * Halo z at its last sample, `rest` where it came to rest. The drawer stands it at
 * `floorY(rest) + (z - zRest)`, so the fall ends exactly on the standing pose it draws at rest.
 */
export interface LooseFall {
  z: number
  zRest: number
  rest: XY
}

/**
 * Where an object sits: above its carrier, or on the ground at a Halo (x, y). A loose object
 * whose film records its height also carries `fall` (absent otherwise: on the floor, as before).
 */
export type ObjectPlace =
  | { on: 'carrier'; xuid: string }
  | { on: 'floor'; at: XY; hint: number | null; fall?: LooseFall }

/** One recorded sample of a loose object: film frame, Halo x, y and (schema 152) z. */
export interface LooseSample {
  t: number
  x: number
  y: number
  z?: number
}

/**
 * looseObjectAt: THE ONE RULE for a loose objective object (a dropped flag's `path`, a free
 * Oddball life's `pts`) at a fractional frame. Between two samples, x, y and z are interpolated
 * linearly at the view's fractional frame (the film records one sample per frame; a straight line
 * between them, as a carrier's 2D point is read between frames). Before the first sample, the
 * first; at or after the last, the rest point `rest` at the last sample's height (fall offset 0).
 * Null when the samples carry no height (a document before schema 152, a fixture): the caller then
 * keeps its old answer unchanged.
 *
 * ORIENTATION IS NOT IN THE FILM: the loose-object track (ti=42) replicates position only. The
 * drawer keeps the object's standing pose while it falls (the flag upright, the ball as it rests);
 * no tumble or spin is invented.
 */
export function looseObjectAt(samples: readonly LooseSample[], frame: number, rest: XY): { at: XY; fall: LooseFall } | null {
  const n = samples.length
  if (n === 0) return null
  const last = samples[n - 1]
  if (typeof last.z !== 'number') return null
  const zRest = last.z
  const zOf = (p: LooseSample): number => p.z ?? zRest
  if (frame >= last.t) return { at: { x: rest.x, y: rest.y }, fall: { z: zRest, zRest, rest } }
  const first = samples[0]
  if (frame <= first.t) return { at: { x: first.x, y: first.y }, fall: { z: zOf(first), zRest, rest } }
  let i = 0
  while (i < n - 2 && samples[i + 1].t <= frame) i += 1
  const a = samples[i]
  const b = samples[i + 1]
  const u = b.t > a.t ? (frame - a.t) / (b.t - a.t) : 1
  return {
    at: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u },
    fall: { z: zOf(a) + (zOf(b) - zOf(a)) * u, zRest, rest },
  }
}

/** A span that names its carrier. */
export interface CarrySpan {
  xuid: string
  t0: number
  t1: number
}

/**
 * carryHintAt — a placed object's height hint: the feet of the carrier from the span closest in
 * time, read at that span's frame closest to `frame`.
 */
export function carryHintAt(carries: readonly CarrySpan[], frame: number, zOf: FeetZAt): number | null {
  let best: CarrySpan | null = null
  let bestGap = Infinity
  for (const c of carries) {
    const gap = frame < c.t0 ? c.t0 - frame : frame > c.t1 ? frame - c.t1 : 0
    if (gap < bestGap) {
      bestGap = gap
      best = c
    }
  }
  return best ? zOf(best.xuid, Math.min(Math.max(frame, best.t0), best.t1)) : null
}

/** A flag prepared once: its spans, and its named carries. */
export interface PreparedFlag {
  carry: ReplayFlagCarryReady
  carries: CarrySpan[]
}

/** prepareFlag — the flag's named carries, from which a placed flag's height is read. */
export function prepareFlag(carry: ReplayFlagCarryReady): PreparedFlag {
  const carries: CarrySpan[] = []
  for (const sp of carry.spans) if (sp.xuid) carries.push({ xuid: sp.xuid, t0: sp.t0, t1: sp.t1 })
  return { carry, carries }
}

/**
 * flagPlaceAt3d — where the flag is at a frame (`flagSpanAt`, then `flagPlaceAt`, the shared rule
 * for carried objects): in a located carrier's hand, else on the ground (on its base, where it
 * fell, or at a lost carrier's last known spot). With no span covering the frame, nothing: the
 * film does not say where it is.
 */
export function flagPlaceAt3d(f: PreparedFlag, frame: number, posOf: CarrierPosAt, zOf: FeetZAt): ObjectPlace | null {
  const now = flagSpanAt(f.carry, frame)
  if (!now) return null
  const place = flagPlaceAt(now, frame, posOf)
  const carried = now.state === 'carried' || now.state === 'carried_open'
  if (carried && !place.loose && now.xuid) return { on: 'carrier', xuid: now.xuid }
  const hint = carryHintAt(f.carries, frame, zOf)
  if (now.state === 'dropped') {
    // A dropped span published with its fall (`path`, schema 152): the flag falls from the drop to
    // its rest (`looseObjectAt`). Without one it lies at its rest from the drop, as before.
    const span = f.carry.spans.find((sp) => sp.t0 === now.t0)
    const loose = span?.path ? looseObjectAt(span.path, frame, place.at) : null
    if (loose) return { on: 'floor', at: loose.at, hint, fall: loose.fall }
  }
  return { on: 'floor', at: place.at, hint }
}

/**
 * flagDroppedAt3d — the flag lies where it fell at `frame` (its span's state is `dropped`: not
 * carried, not home): the game draws its boundary then (`flagBoundary3d`).
 */
export function flagDroppedAt3d(f: PreparedFlag, frame: number): boolean {
  return flagSpanAt(f.carry, frame)?.state === 'dropped'
}

/** The skull's sources: its free lives, its carries, its stand (`skullSocle`). */
export interface SkullSources {
  lives: readonly ReplayObjectiveObjectReady[]
  carries: readonly ReplaySkullCarry[]
  socle: XY | null
}

/** skullPlaceAt — the skull's single presence (`skullPresenceAt`), placed in 3D. */
export function skullPlaceAt(s: SkullSources, frame: number, posOf: CarrierPosAt, zOf: FeetZAt): ObjectPlace | null {
  if (s.lives.length === 0 && s.carries.length === 0) return null
  const presence = skullPresenceAt(s.lives, s.carries, frame, s.socle, posOf)
  if (presence.state === 'free') {
    const hint = carryHintAt(s.carries, frame, zOf)
    const life = s.carries.some((c) => covers(c, frame)) ? null : activeSkullLife(s.lives, frame)
    // The life `skullPresenceAt` read its point from: with heights (schema 152), the ball moves
    // between its samples and through the air to its rest (`looseObjectAt`); without, as before.
    const end = life ? life.pts[life.pts.length - 1] : null
    const loose = life && end ? looseObjectAt(life.pts, frame, { x: end.x, y: end.y }) : null
    if (loose) return { on: 'floor', at: loose.at, hint, fall: loose.fall }
    return { on: 'floor', at: presence.at, hint }
  }
  if (presence.state === 'absent') return null
  const carry = skullCarrierActiveAt(s.carries, frame)[0]
  return carry ? { on: 'carrier', xuid: carry.xuid } : null
}

/** activeSkullLife: the free life `skullPresenceAt` reads at `frame` (its first one `objectiveObjectAt` answers), or null. */
function activeSkullLife(lives: readonly ReplayObjectiveObjectReady[], frame: number): ReplayObjectiveObjectReady | null {
  for (const life of lives) if (objectiveObjectAt(life, frame)) return life
  return null
}

/**
 * bombExplosionsOf — the frames of Assault's explosions, sorted; `null` without a trusted clock:
 * the bomb on the ground does not get placed (the guard from `useReplayBombCarrier`).
 */
export function bombExplosionsOf(
  doc: Pick<ReplayDocumentReady, 'objectives'> & Parameters<typeof filmClockTrusted>[0],
): readonly number[] | null {
  if (!filmClockTrusted(doc)) return null
  const out: number[] = []
  for (const a of doc.objectives) {
    if (a.stat === BOMB_DETONATION_STAT) out.push(a.t)
  }
  return out.sort((a, b) => a - b)
}

/**
 * bombPlaceAt — the rule from `drawBombCarrier`: carried, on its carrier (free at its last known
 * position once the carrier no longer has one, `carriedGlyphPlaceAt`); else on the ground, at its
 * dropper's point at the moment of the drop (`bombGroundAt`).
 */
export function bombPlaceAt(
  carries: readonly ReplayBombCarry[],
  explosions: readonly number[] | null,
  frame: number,
  posOf: CarrierPosAt,
  zOf: FeetZAt,
): ObjectPlace | null {
  const active = bombCarrierActiveAt(carries, frame)[0]
  if (active) {
    const place = carriedGlyphPlaceAt(posOf, active, frame, null)
    if (place.state === 'absent') return null
    if (place.state === 'carried') return { on: 'carrier', xuid: active.xuid }
    return { on: 'floor', at: place.at, hint: carryHintAt([active], frame, zOf) }
  }
  const ground = bombGroundAt(carries, explosions, frame)
  if (!ground) return null
  const at = posOf(ground.xuid, ground.t1)
  return at ? { on: 'floor', at, hint: zOf(ground.xuid, ground.t1) } : null
}
