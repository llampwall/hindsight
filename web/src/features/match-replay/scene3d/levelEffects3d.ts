// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import * as THREE from 'three'
import { resolve } from '@/lib/api/client'
import type { ActionContext, ActionLayer3d } from './actionScene3d'
import { cameraInput, type ShotEffect } from './gameShotEffects3d'
import { costEnd, costRow, costStart, type CostRow } from './effectCost3d'
import { indexReads } from './indexField3d'
import { type LevelLensFlareData, LevelLensFlares3d, parseLevelLensFlares, particleCastOccluded } from './levelLensFlares3d'
import { EffectFiles, meshAxisRule, modeOf, ParticlePools, type Pool } from './particleDraw3d'
import { billHalfOf, effectDebugArmed, effectDebugTarget, registerEffectDebug, systemRow, type EffectDebugSystem } from './effectDebug3d'
import { haloOf, materialFacts, meshFacts, particleRows, r4, type LevelDrawPath } from './levelEffectDebug3d'
import { FrameGroundProbe } from './groundProbe3d'
import { prt3GpuCount, prt3GpuOff, prt3GpuReasons } from './prt3Gpu3d'
import { Prt3GpuPools, type Prt3GpuPool } from './prt3GpuPool3d'
import { GeneratorPools, genSeed } from './particleGenerators3d'
import { LightVolumeMesh, parseLightVolume, withColorOverride } from './lightVolume3d'
import { warmDrawn } from './compileReady3d'
import type { MotionTrigger } from './mapMotion3d'
import { lightAge, lightAt, lightSeed } from './shotLights3d'
import { toThree } from './tracks3d'
import { staticPath, Trails } from './trailGenerators3d'
import type { ReplayFlagCarryReady, ReplayWeaponPadReady } from '@/lib/replay/replayNormalize'
import { homeAnchorOf } from '../layers/flagCarriesLayer'
import { flagBannerInk } from './flagBanner3d'
import { padIncomingEffectAt, type DeviceTargetSpan } from './forgeProps3d'
import type { PadSpot } from './pickups3d'
import {
  FN_CONSTANT,
  FN_IDENTITY,
  FN_MULTI_SPLINE,
  FN_PERIODIC,
  IN_EMISSION_TIME,
  IN_GAME_TIME,
  IN_SCALE_A,
  IN_SCALE_B,
  SHAPE_CUBE,
  SHAPE_DEBRIS,
  SYSTEM_WORLD_ORIENTATION,
  propertyAt,
  simulateSystem,
  systemShown,
  unitHash,
  type CurveSegment,
  type IdleSystem,
  type LiveParticle,
  type ObjectColorOverrides,
  type ParticleFunction,
  withRenderedSystems,
  type PeriodicPart,
} from './weaponIdleEffects3dModel'

type Vec = [number, number, number]
/**
 * An effect's world frame from the export (Halo axes): its origin and the images of its local X, Y
 * and Z, their lengths its scale (`internal/weapons/forge_object_effects.go` EffectFrame).
 */
interface EffectFrame { origin: Vec; x: Vec; y: Vec; z: Vec }
/**
 * flags: the scenario placement's flags (absent when 0; PLACEMENT_NOT_AUTOMATIC). frame: a Forge
 * object attachment's frame (`parseForgeObjectEffects`), used instead of position and orientation.
 */
interface Placement {
  effect: string; position: Vec; orientation: Vec; flags?: number; frame?: EffectFrame; colorOverrides?: ObjectColorOverrides; mpType?: number; pad?: ReplayWeaponPadReady
  /** A function-gated Forge attachment's gate function and its object's labels (ForgeObjectEffect Gate, Labels). */
  gate?: string
  labels?: string[]
  /**
   * The flag paired by `flagSpawnGates`: for a Flag Spawn, the flag whose away state turns the
   * placement on; for a Flag Delivery Plate (FLAG_CAPTURED_GATE), the flag of the plate's own
   * (capturing) team.
   */
  flag?: ReplayFlagCarryReady
  /** A gated Forge attachment's object (its mvar index, ForgeObjectEffect Object). */
  object?: number
  /**
   * A Forge attachment's marker frames (ForgeObjectEffect MarkerFrames): every instance of each model
   * marker a system of its effect names as its own location, by marker id (`systemFrames`).
   */
  markerFrames?: Record<string, EffectFrame[]>
}

/**
 * systemFrames: the frames a placement's system with location `location` plays at. A system that
 * names a marker the placement carries (`markerFrames`, the exporter's frames of every instance of
 * it on the object's model) plays at each instance, as a weapon's idle system plays at every
 * instance of its marker (`weaponIdleEffects3d`); the Flag Spawn's 8e0fadad system 1 at e5627476.
 * Null for a system at `replace`, at no location, or at a marker the model lacks: it plays at the
 * placement's own frame, as before.
 */
export function systemFrames(p: Pick<Placement, 'markerFrames'>, location: string | undefined): EffectFrame[] | null {
  const fs = location ? p.markerFrames?.[location] : undefined
  return fs && fs.length > 0 ? fs : null
}

/**
 * systemPlayCount: the most frames system `location` plays at on any of `placements` (`systemFrames`;
 * 1 at the placement's own frame), so a pool sized per placement holds each instance's play.
 */
export function systemPlayCount(placements: readonly Pick<Placement, 'markerFrames'>[], location: string | undefined): number {
  let n = 1
  for (const p of placements) n = Math.max(n, systemFrames(p, location)?.length ?? 1)
  return n
}

/** parseMarkerFrames reads a placement's `markerFrames`; malformed frames are left out, undefined when none is left. */
function parseMarkerFrames(raw: unknown): Record<string, EffectFrame[]> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const vec = (x: unknown): x is Vec => Array.isArray(x) && x.length === 3 && x.every(n => typeof n === 'number' && Number.isFinite(n))
  let out: Record<string, EffectFrame[]> | undefined
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(v)) continue
    const fs = v.flatMap((f: Partial<EffectFrame> | null) => (f && vec(f.origin) && vec(f.x) && vec(f.y) && vec(f.z) ? [{ origin: f.origin, x: f.x, y: f.y, z: f.z }] : []))
    if (fs.length > 0) (out ??= {})[k] = fs
  }
  return out
}

/**
 * FLAG_SPAWN_LABEL: the mode label `flag_spawn` (mapvar.LabelHash, 590852e1), the object the CTF
 * parcel spawns its team's flag on. The flag parcel (`hsc*` d5752b8c) sets that object's device
 * position to 0 when the flag spawns on it and to 1 when a player takes the flag from it
 * (Device_SetPosition, CONFIRMED in its bytecode: functions 0x7609 and 0x7c7c). The Flag Spawn
 * (`mach` f075ae6a) carries one attachment, the effect 8e0fadad at marker b26cbdd4, gated by its
 * function bd8059b5 (CONFIRMED, `libtool tag f075ae6a`), the StringID `flag_missing`. The CTF
 * mode script sets it to 1.0 on CTF:OnFlagTaken and 0.0 on CTF:OnFlagReset with a 0.1 s
 * transition (CONFIRMED, the mode script): the effect is an ABSENCE marker, on while the flag
 * is away from its stand (carried or dropped anywhere), off while it sits home. INFERRED: the
 * value before a round's first take is 0 (effect off at round start).
 */
export const FLAG_SPAWN_LABEL = '590852e1'

/**
 * FLAG_CAPTURED_GATE: the Flag Delivery Plate's object function `35c56392`, the StringID
 * `flag_captured` (CONFIRMED, infinite-library zone-walls-and-objectives.md "The flag stand's
 * effects", SOLVED.md 2026-12-24). `CTF:OnScoringEvent` resolves the delivery plate that just
 * fired the score (the carrier's OWN base, never the stand the flag was taken from) and runs
 * `FlagCaptureEffectThread`, which sets the plate's team to the scoring team then sets this
 * function 1.0 for `flagCaptureEffectLoopTime` 2.5 s (`FLAG_CAPTURE_EFFECT_SECONDS`). Unlike
 * `flag_missing`, no away-span of a carried flag drives it: the plate plays once per capture, at
 * the capturing team's own base, in the capturing team's color.
 */
export const FLAG_CAPTURED_GATE = '35c56392'

/** FLAG_CAPTURE_EFFECT_SECONDS: `CONFIG.flagCaptureEffectLoopTime` (CONFIRMED, modectf.lua). */
export const FLAG_CAPTURE_EFFECT_SECONDS = 2.5

/**
 * playsFromGateStart: whether a placement's systems run their loops from its gate's start (true for
 * every function-gated attachment) instead of a seeded phase. Each time the gate's function turns
 * on, the attachment update creates a new looping effect from event 0 (CONFIRMED in the exe,
 * infinite-library forge-objects.md "Non-looping attachments", gate 0x1405fbbc4, creator
 * 0x140898b9c with the loop request): the Delivery Plate's 53467df6 on `flag_captured` and the flag
 * spawn's 8e0fadad on `flag_missing` alike, looping in their own tags or not.
 */
export function playsFromGateStart(p: Pick<Placement, 'gate'>): boolean {
  return !!p.gate
}

/** The statistic name `doc.objectives` publishes for a flag capture (`match_objective_stats`). */
export const FLAG_CAPTURE_STAT = 'flag_captures'

/**
 * flagCaptureFramesByTeam: the frame of every `flag_captures` objective action in `objectives`,
 * grouped by the scoring player's own team (`roster`, by xuid) and sorted ascending. A capture
 * whose player has no resolved team is left out: there is no team color to draw it in.
 */
export function flagCaptureFramesByTeam(
  objectives: readonly { stat: string; t: number; xuid: string }[],
  roster: readonly { xuid: string; team?: number }[],
): Map<number, number[]> {
  const teamOf = new Map(roster.map((r) => [r.xuid, r.team]))
  const out = new Map<number, number[]>()
  for (const a of objectives) {
    if (a.stat !== FLAG_CAPTURE_STAT) continue
    const team = teamOf.get(a.xuid)
    if (team === undefined) continue
    const list = out.get(team)
    if (list) list.push(a.t); else out.set(team, [a.t])
  }
  for (const list of out.values()) list.sort((a, b) => a - b)
  return out
}

/**
 * flagCaptureSince: the frame since which `team`'s own delivery plate is still playing its
 * `flag_captured` effect at `frame` — the latest capture frame in the sorted `frames` that is at
 * or before `frame` and still within `durationFrames` (2.5 s) of it — or null when none is.
 */
export function flagCaptureSince(frames: readonly number[], frame: number, durationFrames: number): number | null {
  let since: number | null = null
  for (const f of frames) { if (f > frame) break; since = f }
  return since !== null && frame < since + durationFrames ? since : null
}

/**
 * flagSpawnGates keeps the gated placements a match state drives and drops the rest (they stay off,
 * as before they were exported): a gated placement on a `flag_spawn` object (FLAG_SPAWN_LABEL), or
 * a Flag Delivery Plate (FLAG_CAPTURED_GATE), takes the flag whose home (`homeAnchorOf`) is
 * nearest its origin in the plane — the Delivery Plate sits at the same base as that team's own
 * stand, so its flag's team is the plate's own (capturing) team. One with no flag that came home
 * is dropped. Ungated placements pass unchanged.
 */
export function flagSpawnGates(placements: readonly Placement[], carries: readonly ReplayFlagCarryReady[]): Placement[] {
  const homes = carries.flatMap((c) => { const h = homeAnchorOf(c); return h ? [{ c, h }] : [] })
  const out: Placement[] = []
  for (const p of placements) {
    if (!p.gate) { out.push(p); continue }
    const paired = p.labels?.includes(FLAG_SPAWN_LABEL) || p.gate === FLAG_CAPTURED_GATE
    if (!paired || homes.length === 0) continue
    let best = homes[0]
    let bestD = Infinity
    for (const home of homes) {
      const d = Math.hypot(home.h.x - p.position[0], home.h.y - p.position[1])
      if (d < bestD) { bestD = d; best = home }
    }
    out.push({ ...p, flag: best.c })
  }
  return out
}

/**
 * flagSpawnTargets: the device position targets of each `flag_spawn` object (by its mvar index)
 * that `flagSpawnGates` paired with a flag: 0 while the flag is home, 1 while it is away (the flag
 * parcel's Device_SetPosition, FLAG_SPAWN_LABEL), one span per span of the flag. The stand's
 * device prop (forgeProps3d `bindDeviceTargets`) is posed from them.
 */
export function flagSpawnTargets(placements: readonly Placement[]): Map<number, DeviceTargetSpan[]> {
  const out = new Map<number, DeviceTargetSpan[]>()
  for (const p of placements) {
    if (!p.flag || p.object === undefined || !p.labels?.includes(FLAG_SPAWN_LABEL) || out.has(p.object)) continue
    out.set(p.object, p.flag.spans.map((sp) => ({ t0: sp.t0, t1: sp.t1, target: sp.state === 'home' ? 0 : 1 })))
  }
  return out
}

/**
 * flagAwaySince: the frame since which the placement's flag has been away from its stand
 * (any state but `home`: carried, carried_open, or dropped) and still is at `frame`, walking
 * back through any run of such away spans to the one it left home on. Null while the flag
 * sits home at `frame`, or when the film says nothing for `frame` (including before the
 * round's first take: `flagSpanAt`/`flag.spans` cover no interval there, matching the
 * INFERRED "off at round start").
 */
export function flagAwaySince(flag: ReplayFlagCarryReady, frame: number): number | null {
  const spans = flag.spans
  let idx = -1
  for (let i = 0; i < spans.length; i++) {
    if (frame >= spans[i].t0 && frame <= spans[i].t1) { idx = i; break }
  }
  if (idx === -1 || spans[idx].state === 'home') return null
  let since = spans[idx].t0
  for (let i = idx - 1; i >= 0 && spans[i].state !== 'home'; i--) since = spans[i].t0
  return since
}

/**
 * The weapon pad's incoming effects (`forge_object_effects.json` padIncoming, internal/weapons
 * PadIncoming): the Power-tier item's effect, every other tier's, and the fx_root marker in the
 * pad device's own frame (Halo axes).
 */
export interface PadIncoming { power?: string; other?: string; frame: EffectFrame }

/** The match's weapon pads the incoming effect plays on (the pickups layer's `spots`). */
export interface PadIncomingSource { readonly spots: readonly PadSpot[] }

/**
 * padIncomingPlacements: the weapon pad's incoming effect on every power weapon pad spot (`slot`
 * 'power', the pad `mach` fca8a400, the spots the pad glow uses; power-up pads left out), the Power
 * item's effect on a `power` family pad and the other on the rest, at the spot's feet plus the
 * fx_root marker. INFERRED: the device stands unturned at the spot's feet (the spot publishes no
 * rotation for a floor pad); the marker's offset is applied in the map's axes.
 */
export function padIncomingPlacements(incoming: PadIncoming, spots: readonly PadSpot[], effects: Record<string, unknown>): Placement[] {
  const out: Placement[] = []
  for (const s of spots) {
    if (s.slot !== 'power' || s.family === 'powerup') continue
    const effect = s.family === 'power' ? incoming.power : incoming.other
    if (!effect || !effects[effect]) continue
    // three (x, y up, z = -halo y) back to Halo axes
    const feet: Vec = [s.feet.x, -s.feet.z, s.feet.y]
    const f = incoming.frame
    const origin: Vec = [feet[0] + f.origin[0], feet[1] + f.origin[1], feet[2] + f.origin[2]]
    out.push({ effect, position: origin, orientation: [0, 0, 0], frame: { origin, x: f.x, y: f.y, z: f.z }, pad: s.pad })
  }
  return out
}

function parsePadIncoming(raw: unknown): PadIncoming | null {
  const v = raw as { power?: unknown; other?: unknown; frame?: Partial<EffectFrame> } | null | undefined
  const f = v?.frame
  const vec = (x: unknown): x is Vec => Array.isArray(x) && x.length === 3 && x.every(n => typeof n === 'number' && Number.isFinite(n))
  if (!v || !f || !vec(f.origin) || !vec(f.x) || !vec(f.y) || !vec(f.z)) return null
  const power = typeof v.power === 'string' ? v.power : undefined
  const other = typeof v.other === 'string' ? v.other : undefined
  return power || other ? { power, other, frame: { origin: f.origin, x: f.x, y: f.y, z: f.z } } : null
}

/**
 * MP_TYPE_FX: the multiplayer object type of a decorative effect emitter (object tag +0x2c0, 32 "fx";
 * infinite-library forge-objects.md N-forgefx: all 336 type-32 objects sit under Forge's FX folder).
 * A Forge object effect placed on one follows the "Map effects" switch (LevelEffects3dLayer), as the
 * scenario's placed effects do; every other type stays always on. The lead's rule from the measured
 * cost (fable-fps, Solitude, 2026-12-05): it puts the lift column (type 32) behind the switch for now.
 */
export const MP_TYPE_FX = 32

/**
 * Placement flags bit 0, "Don't create automatically" (Z-15 levl.xml "effect placements", +0x28;
 * third_party himap effets_scenario.go): the game or a script starts the effect, it does not play
 * from the map's start. Such a placement plays here only from its trigger (`triggerOf`: Recharge's
 * battery docks), else not at all. On every multiplayer map the four shared globals effects
 * 012461ea, 748cde43, bf542bb5 and cb44c6a8 are placed this way (flags 0x21); drawn always, they
 * filled Streets' sky with hard-light triangle grids.
 */
export const PLACEMENT_NOT_AUTOMATIC = 1 << 0

/** placementPlays: whether a placement plays (on its own or from `trigger`). */
export function placementPlays(p: Placement, trigger: unknown): boolean {
  return !((p.flags ?? 0) & PLACEMENT_NOT_AUTOMATIC) || trigger != null
}
/**
 * loops: a Forge object effects index's looping rule per effect (parseForgeObjectEffects);
 * padIncoming: its weapon pad incoming effects, placed on the match's pads at load.
 */
interface LevelEffects { effects: Record<string, ShotEffect>; placements: Placement[]; loops?: Record<string, EffectLoop>; padIncoming?: PadIncoming }

export function parseLevelEffects(raw: unknown): LevelEffects | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as LevelEffects
  if (!v.effects || typeof v.effects !== 'object' || Array.isArray(v.effects) || !Array.isArray(v.placements)) return null
  const vec = (x: unknown): x is Vec => Array.isArray(x) && x.length === 3 && x.every(n => typeof n === 'number' && Number.isFinite(n))
  const effects: Record<string, ShotEffect> = {}
  for (const [key, e] of Object.entries(v.effects)) {
    if (/^[0-9a-f]{8}$/.test(key) && e && Array.isArray(e.systems) && Array.isArray(e.cameraRange) && e.cameraRange.length === 2 && e.cameraRange.every(Number.isFinite)) effects[key] = withRenderedSystems(e)
  }
  const placements = v.placements.filter(p => p && typeof p.effect === 'string' && effects[p.effect] && vec(p.position) && vec(p.orientation))
  return { effects, placements }
}

/**
 * NOTICED_LEVEL_EFFECTS: the scenario's placed effects drawn even with the "Map effects" switch off
 * (its default, Jordan's frame-rate call 2026-12-04: "I can say I miss something when I notice its
 * gone. if I dont then I dont miss it."). An effect joins this set only when Jordan notices it is
 * gone. Live Fire's Grad Board, the kiosk scoreboard screen at Halo (15.57, 42.20, 0.57), 45fbed43:
 * "the Live Fire scoreboard screen is still off" (2026-12-05).
 */
export const NOTICED_LEVEL_EFFECTS: ReadonlySet<string> = new Set(['45fbed43'])

/**
 * noticedLevelEffects: the index cut to the noticed effects (`NOTICED_LEVEL_EFFECTS`), their
 * placements and their effect records only; null when none is placed, so nothing is made.
 */
export function noticedLevelEffects(index: LevelEffects | null): LevelEffects | null {
  if (!index) return null
  const placements = index.placements.filter(p => NOTICED_LEVEL_EFFECTS.has(p.effect))
  if (placements.length === 0) return null
  const effects: Record<string, ShotEffect> = {}
  for (const p of placements) effects[p.effect] = index.effects[p.effect]
  return { effects, placements }
}

/**
 * parseForgeObjectEffects reads `forge_object_effects.json` (internal/weapons/forge_object_effects.go):
 * the effects a Forge map's placed objects carry as their own attachments (a gravity lift's column),
 * each placement at its object's marker frame. Null when absent or malformed; an index with no
 * placement is null too, so the layer then makes nothing. Without withFx the placements on FX objects
 * (MP_TYPE_FX) are left out, so nothing is made or fetched for them.
 */
export function parseForgeObjectEffects(raw: unknown, withFx = true): LevelEffects | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as { effects?: unknown; placements?: unknown; loops?: unknown; padIncoming?: unknown }
  if (!Array.isArray(v.placements)) return null
  const vec = (x: unknown): x is Vec => Array.isArray(x) && x.length === 3 && x.every(n => typeof n === 'number' && Number.isFinite(n))
  const frames = v.placements.flatMap((p: { effect?: unknown; frame?: Partial<EffectFrame>; colorOverrides?: unknown; mpType?: unknown; gate?: unknown; labels?: unknown; object?: unknown; markerFrames?: unknown }) => {
    const f = p?.frame
    if (typeof p?.effect !== 'string' || !f || !vec(f.origin) || !vec(f.x) || !vec(f.y) || !vec(f.z)) return []
    const mpType = typeof p.mpType === 'number' ? p.mpType : undefined
    if (!withFx && mpType === MP_TYPE_FX) return []
    const frame: EffectFrame = { origin: f.origin, x: f.x, y: f.y, z: f.z }
    const colorOverrides = parseColorOverrides(p.colorOverrides)
    const gate = typeof p.gate === 'string' && p.gate ? p.gate : undefined
    const labels = Array.isArray(p.labels) ? p.labels.filter((l): l is string => typeof l === 'string') : undefined
    const markerFrames = parseMarkerFrames(p.markerFrames)
    return [{
      ...(markerFrames ? { markerFrames } : {}),
      effect: p.effect, position: frame.origin, orientation: [0, 0, 0] as Vec, frame,
      ...(colorOverrides ? { colorOverrides } : {}), ...(mpType !== undefined ? { mpType } : {}),
      ...(gate ? { gate, ...(labels ? { labels } : {}), ...(typeof p.object === 'number' ? { object: p.object } : {}) } : {}),
    }]
  })
  const index = parseLevelEffects({ effects: v.effects, placements: frames })
  if (!index) return null
  const padIncoming = parsePadIncoming(v.padIncoming)
  if (padIncoming?.power && !index.effects[padIncoming.power]) padIncoming.power = undefined
  if (padIncoming?.other && !index.effects[padIncoming.other]) padIncoming.other = undefined
  const hasPads = !!padIncoming && !!(padIncoming.power || padIncoming.other)
  if (index.placements.length === 0 && !hasPads) return null
  // parseLevelEffects keeps the entries it is given: the frames ride along on them.
  index.loops = parseLoops(v.loops)
  if (hasPads) index.padIncoming = padIncoming!
  return index
}

/**
 * parseColorOverrides reads a placement's `colorOverrides` (internal/weapons ForgeObjectEffect: the
 * object's FXProperties Color Override 1 and 2 as linear RGB, null for one not applied); undefined
 * when absent or malformed, so the authored tints stay.
 */
export function parseColorOverrides(raw: unknown): ObjectColorOverrides | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 2) return undefined
  const out: ([number, number, number] | null)[] = []
  for (const c of raw) {
    if (c === null) out.push(null)
    else if (Array.isArray(c) && c.length === 3 && c.every(n => typeof n === 'number' && Number.isFinite(n))) out.push([c[0], c[1], c[2]])
    else return undefined
  }
  return out.some(c => c !== null) ? out : undefined
}

/** An event's delay and duration bounds (seconds; internal/weapons EffectEvent). */
export interface EffectEventTimes { delay: [number, number]; duration: [number, number] }

/**
 * An effect's own looping rule (`forge_object_effects.json` loops, internal/weapons EffectLoop):
 * whether it loops, the event it loops back to, whether its events start together, and each
 * event's delay and duration bounds.
 */
export interface EffectLoop { forceLooping: boolean; loopStartEvent: number; parallel?: boolean; events?: EffectEventTimes[] }

/**
 * sequentialEvents: whether attachment effect `l` (every one loops, see `update`) plays
 * its events in turn on their own delays (not parallel, and some event delayed): the sparks
 * 0eda6192, six 2 s events each after a 4 to 8 s (event 3: 0.5 to 1.5 s) delay, a short burst every
 * few seconds rather than a constant stream. The effect's own force-looping flag does not matter.
 */
export function sequentialEvents(l: EffectLoop | undefined): l is EffectLoop & { events: EffectEventTimes[] } {
  return !!l && l.parallel === false && !!l.events?.length && l.events.some(e => e.delay[0] > 0 || e.delay[1] > 0)
}

/** EventClock: one placement's walk through its sequential effect (`eventStartsAt`), kept between frames. */
export interface EventClock { age: number; t: number; next: number; pass: number; starts: number[] }

export function newEventClock(): EventClock {
  return { age: -1, t: 0, next: 0, pass: 0, starts: [] }
}

/** pickIn: a value in bounds `b` ([min, max]; min when max is at or below it) drawn from `u` in [0, 1). */
const pickIn = (b: readonly [number, number], u: number) => (b[1] > b[0] ? b[0] + (b[1] - b[0]) * u : b[0])

/**
 * eventStartsAt: for the sequential looping effect `l` (sequentialEvents) of the placement seeded
 * `seed`, started at age 0, the start (seconds) of each event's latest play at or before `age`
 * (-Infinity: not played yet). The events play in turn: each waits for the one before it to end,
 * then for its own delay (drawn in its bounds for each play), and lasts its duration; after the
 * last, the effect loops back to its loop start event (event 0 when -1). As the lens flares'
 * `shotFlares` and the lights' schedule read the same fields (CONFIRMED there: delays accumulate
 * when the effect's events are not parallel). INFERRED: the effect starts at the film's start.
 * `clock` carries the walk between frames (amortized O(1) a frame; rewound when `age` goes back).
 */
export function eventStartsAt(l: EffectLoop & { events: EffectEventTimes[] }, seed: number, age: number, clock: EventClock): number[] {
  const n = l.events.length
  if (age < clock.age || clock.starts.length !== n) {
    clock.t = 0
    clock.next = 0
    clock.pass = 0
    clock.starts.length = n
    clock.starts.fill(-Infinity)
  }
  clock.age = age
  const back = l.loopStartEvent >= 0 && l.loopStartEvent < n ? l.loopStartEvent : 0
  for (let guard = 0; guard < 4096; guard++) {
    const e = clock.next
    const ev = l.events[e]
    const key = Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(clock.pass + 1, 0x85ebca6b) ^ Math.imul(e + 1, 0xc2b2ae35)
    const start = clock.t + Math.max(0, pickIn(ev.delay, unitHash(key)))
    if (start > age) break
    clock.starts[e] = start
    clock.t = start + Math.max(1e-3, pickIn(ev.duration, unitHash(key ^ 0x2545f491)))
    clock.next = e + 1
    if (clock.next >= n) {
      clock.next = back
      clock.pass++
    }
  }
  return clock.starts
}

/** An event's length (seconds) from a duration value: 0 reads as 1 s, as `eventSeconds` reads a system's. */
const eventLength = (v: number) => Math.max(1e-3, v || 1)

/**
 * parallelSetSpans: for a looping parallel effect `l` whose events do not all last the whole set,
 * per event whether it spans the set (no delay, a fixed duration equal to the set's period, every
 * bound fixed); null when the effect is not parallel or every event spans it. A parallel LOD starts
 * every event together (each after its own delay); an event that ends waits, and only when the last
 * one ends does a looping effect restart them all; the period is the longest event's delay plus
 * duration, and the loop start event is not read (CONFIRMED in the exe, infinite-library
 * oddball-effect-chain.md 12.2: start 0x1404e2bac, end of set 0x1404f3cb8, restart 0x140581934).
 * So a spanning event loops on its own duration, and a shorter one plays once per set
 * (`parallelStartsAt`), not every time its own duration runs out: the Delivery Plate's 53467df6,
 * event 0 of 1 s and event 1 of 0.3 s, plays event 1 at 0, 1 and 2 s after a capture.
 */
export function parallelSetSpans(l: EffectLoop | undefined): boolean[] | null {
  if (!l || l.parallel !== true || !l.events || l.events.length < 2) return null
  const evs = l.events
  const fixed = evs.every((e) => !(e.delay[1] > e.delay[0]) && !(e.duration[1] > e.duration[0]))
  const period = Math.max(...evs.map((e) => Math.max(0, e.delay[0]) + eventLength(e.duration[0])))
  const spans = evs.map((e) => fixed && Math.max(0, e.delay[0]) === 0 && eventLength(e.duration[0]) === period)
  return spans.every(Boolean) ? null : spans
}

/**
 * parallelStartsAt: for the looping parallel effect `l` (`parallelSetSpans`) of the placement seeded
 * `seed`, started at age 0, the start (seconds) of each event's latest play at or before `age`
 * (-Infinity: not played yet). Each pass starts every event at the pass's start plus its own delay
 * (drawn in its bounds for each pass); the next pass starts when the last event of this one ends.
 * `clock` carries the walk between frames, as `eventStartsAt`'s does (rewound when `age` goes back).
 */
export function parallelStartsAt(l: EffectLoop & { events: EffectEventTimes[] }, seed: number, age: number, clock: EventClock): number[] {
  const n = l.events.length
  if (age < clock.age || clock.starts.length !== n) {
    clock.t = 0
    clock.next = 0
    clock.pass = 0
    clock.starts.length = n
    clock.starts.fill(-Infinity)
  }
  clock.age = age
  for (let guard = 0; guard < 4096; guard++) {
    let end = clock.t
    for (let e = 0; e < n; e++) {
      const ev = l.events[e]
      const key = Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(clock.pass + 1, 0x85ebca6b) ^ Math.imul(e + 1, 0xc2b2ae35)
      const start = clock.t + Math.max(0, pickIn(ev.delay, unitHash(key)))
      if (start <= age) clock.starts[e] = start
      end = Math.max(end, start + eventLength(pickIn(ev.duration, unitHash(key ^ 0x2545f491))))
    }
    if (end > age) break
    clock.t = end
    clock.pass++
  }
  return clock.starts
}

/** parseLoops reads the sidecar's `loops` (effect id to EffectLoop); malformed entries are left out. */
function parseLoops(raw: unknown): Record<string, EffectLoop> {
  const out: Record<string, EffectLoop> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const l = v as Partial<EffectLoop> | null
    if (!l || typeof l.forceLooping !== 'boolean' || typeof l.loopStartEvent !== 'number') continue
    const loop: EffectLoop = { forceLooping: l.forceLooping, loopStartEvent: l.loopStartEvent }
    if (typeof l.parallel === 'boolean') loop.parallel = l.parallel
    const bounds = (b: unknown): b is [number, number] => Array.isArray(b) && b.length === 2 && b.every(x => typeof x === 'number' && Number.isFinite(x))
    if (Array.isArray(l.events) && l.events.every(e => e && bounds(e.delay) && bounds(e.duration))) loop.events = l.events.map(e => ({ delay: [e.delay[0], e.delay[1]], duration: [e.duration[0], e.duration[1]] }))
    out[k] = loop
  }
  return out
}

/**
 * frameAnchor is an exported frame (Halo axes) as a matrix in the view's axes: each axis and the
 * origin through `toThree` ((x, y, z) to (x, z, -y), a proper rotation), so the basis keeps its
 * handedness and its scale.
 */
export function frameAnchor(f: EffectFrame): THREE.Matrix4 {
  const v = (a: Vec) => new THREE.Vector3(...toThree(...a))
  const m = new THREE.Matrix4().makeBasis(v(f.x), v(f.z), v(f.y).negate())
  return m.setPosition(v(f.origin))
}

/**
 * levelEffectAnchor is a placement's frame in the view's axes. The orientation (record +0x18) is
 * read as Halo's object Euler angles: yaw about up (Halo Z, the view's Y), then pitch raising the
 * forward axis (Halo X) toward up (about the view's Z), then roll about forward, so forward is
 * (cos yaw cos pitch, sin yaw cos pitch, sin pitch). CONFIRMED in the exe, roll included (placement
 * creator 0x1408a48f8, infinite-library docs/research/levl-effect-matrix.md); first INFERRED from the Dam pool's effect 52dcca45
 * (pitch pi/2), whose spin turned about a sideways axis when the pitch was taken as a roll about
 * forward (the scenario lights' convention, which measures pitch from straight down); seen by
 * Jordan 2026-11-26. A system's emitter turns this frame further (`emitterTurn`).
 */
/**
 * Dev switches (localStorage, read when a match opens): `it3d.levelEffectsOrient` = 'yaw' drops
 * the pitch and roll (the earlier reading). Whether the layer draws at all is no longer a dev
 * switch: it follows the look flag `Look3d.levelEffects` (on by default), set live through
 * `LevelEffects3dLayer.setEnabled`.
 *
 * The full object convention is INFERRED: the engine hands the vertex programs one CPU-composed
 * emitterRenderMatrix, so no shader shows how the levl angles enter it (infinite-library 771cb93).
 * With the style-10 basis on the emitter's Y and Z (particleDraw3d STYLE_TEN_YZ), the Dam pool's
 * pitch of pi/2 lays its disc mesh flat and turns its spin about the vertical; yaw only spun it
 * about a level axis (Jordan's whirlpool_fail.mp4, 2026-11-26).
 */
function devSwitch(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function levelEffectAnchor(p: Placement, yawOnly = false): THREE.Matrix4 {
  const [yaw, pitch0, roll0] = p.orientation
  const pitch = yawOnly ? 0 : pitch0
  const roll = yawOnly ? 0 : roll0
  return new THREE.Matrix4().compose(new THREE.Vector3(...toThree(...p.position)), haloEulerQuaternion(yaw, pitch, roll), new THREE.Vector3(1, 1, 1))
}

/**
 * haloEulerQuaternion: Halo's object Euler angles (yaw, pitch, roll) as a rotation in the view's
 * axes: R = Rz(yaw) Ry(-pitch) Rx(roll) in Halo axes, which is about the view's Y, then Z, then X.
 * CONFIRMED in the exe for both a levl placement (0x1408a48f8) and an emitter's relative direction
 * (0x14078732b: q = qz(a0) qy(-a1) qx(a2)); infinite-library docs/research/levl-effect-matrix.md.
 */
export function haloEulerQuaternion(yaw: number, pitch: number, roll: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), pitch))
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), roll))
}

/**
 * The fixed frame of a system flagged "use world orientation" (system flags bit 10), in the view's
 * axes: Halo X = (0, 0, 1), Y = (0, -1, 0), Z = (1, 0, 0) (exe 0x1410bc2f0 builds it from the globals
 * (0, 0, 1) and (1, 0, 0)), so the emitter's X is world up. The view's local axes are Halo's (x, z,
 * -y), so its columns are the images of the view's local x (Halo X: view up), y (Halo Z: view +X) and
 * z (Halo -Y: view -Z).
 */
const WORLD_ORIENTATION_FRAME = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1))

/**
 * An emitter's frame against its location's: `replace` true sets its rotation to `m` (system flags
 * bit 10) keeping the location's position; false turns the location's frame by `m` (the emitter's
 * relative direction).
 */
export interface EmitterTurn {
  replace: boolean
  m: THREE.Matrix4
}

/** The engine skips the relative direction when all three blended angles are within 1e-4 of 0 (0x14048de3c). */
const TURN_EPSILON = 1e-4

/**
 * emitterTurn: how system `s`'s emitter frame differs from its location's frame, null when it does
 * not (no relative direction and no bit 10: the Dam pool 52dcca45, and most systems). The exe
 * (infinite-library docs/research/levl-effect-matrix.md, CONFIRMED): the emitter copies its
 * location's matrix; with system flags bit 10 its 3x3 is replaced by WORLD_ORIENTATION_FRAME;
 * otherwise it is turned by the relative direction, quaternion A from Euler A, quaternion B from
 * Euler B, blended (1 - t) A + t B (B negated when the two point apart), t the relativeDirection
 * property's output. Live Fire's Grad Board 45fbed43: A = (0, pi/2, 0), t = 0, which undoes its
 * placement's pitch of -pi/2 and stands its quads on the wall glass.
 *
 * INFERRED: t is read once, with the effect scales at 1 (a placed effect's) and every other input
 * at 0; every relativeDirection seen so far is a constant (Live Fire, Recharge). A property on game
 * time or a random would need t per frame or per system.
 */
export function emitterTurn(s: IdleSystem): EmitterTurn | null {
  if ((s.flags & SYSTEM_WORLD_ORIENTATION) !== 0) return { replace: true, m: WORLD_ORIENTATION_FRAME.clone() }
  const angles = s.emitter.relativeAngles
  if (!angles) return null
  const f = s.emitter.properties.relativeDirection
  const t = f ? propertyAt(f, (k) => (k === IN_SCALE_A || k === IN_SCALE_B ? 1 : 0)) : 0
  const a = haloEulerQuaternion(...angles[0])
  const b = haloEulerQuaternion(...angles[1])
  const sign = a.dot(b) < 0 ? -1 : 1
  const q = new THREE.Quaternion(
    a.x * (1 - t) + sign * b.x * t,
    a.y * (1 - t) + sign * b.y * t,
    a.z * (1 - t) + sign * b.z * t,
    a.w * (1 - t) + sign * b.w * t,
  )
  if (q.lengthSq() === 0) return null
  q.normalize()
  if (2 * Math.acos(Math.min(1, Math.abs(q.w))) < TURN_EPSILON) return null
  return { replace: false, m: new THREE.Matrix4().makeRotationFromQuaternion(q) }
}

/**
 * emitterFrame: the emitter's frame (written in `out`) from its location's frame `location` (a
 * placement's `levelEffectAnchor`) and its turn. The relative direction composes on the emitter's
 * local side, location x R(relative direction): INFERRED in general (the exe's quaternion multiply
 * order at 0x14048e002 is not decoded); the Grad Board's two rotations share an axis, so its order
 * cannot matter.
 *
 * NOT APPLIED: a coordinate-0 (world) system's render frame. The exe hands its programs the identity
 * (emitter flag 0x10, CONFIRMED), but the Dam pool's systems 1, 4 and 5 are coordinate 0 style-10
 * quads, which that would stand upright against Jordan's footage of a flat pool; whether a world
 * particle keeps its spawn frame (0x14063a428, not read) is open. A world system keeps the frame a
 * local one gets.
 */
export function emitterFrame(location: THREE.Matrix4, turn: EmitterTurn, out: THREE.Matrix4): THREE.Matrix4 {
  if (turn.replace) return out.copy(turn.m).copyPosition(location)
  return out.multiplyMatrices(location, turn.m)
}

/**
 * worldToEmitter is the rotation (3 x 3, row-major, written in `out`) that turns a vector in the
 * map's axes (the root's space, GLB axes) into frame `anchor`'s: its rotation's transpose, its scale
 * divided out. `anchor` is the frame the system's particles are drawn in, in the root's space: the
 * placement's (`levelEffectAnchor`), or the emitter's (`emitterFrame`) when the system turns it. A
 * world-coordinate system's self-acceleration is in the map's axes (`EffectInputs.worldToEmitter`).
 */
export function worldToEmitter(anchor: THREE.Matrix4, out: number[] = []): number[] {
  const e = anchor.elements
  out.length = 0
  for (let c = 0; c < 3; c++) {
    const l = Math.hypot(e[4 * c], e[4 * c + 1], e[4 * c + 2]) || 1
    out.push(e[4 * c] / l, e[4 * c + 1] / l, e[4 * c + 2] / l)
  }
  return out
}

/**
 * triggerOf: the moving node whose box (at its loaded pose) holds world point `at`, null when none.
 * Recharge's battery effects (sparks 1caedea4, 3883428c; arcs f5cdbfa4) sit on the four battery
 * docks (mobile d1da6809@0-3): their script, blueprint_generator_pistons (hsc ebc163b9), fires the
 * dock's effects as it moves the dock (infinite-library recharge-battery-schedule.md; the call order
 * is INFERRED, not bytecode-traced). Matched against Jordan's Forge footage
 * (map_reference\recharge_pillars_cycle.mp4, 1:39 to 3:38): each battery sparks at the start of each
 * of its piston's moves, the four at clip 0, 2, 9 and 11 s and again 107.5 to 118.5 s later.
 */
export function triggerOf(nodes: readonly MotionTrigger[], at: THREE.Vector3): MotionTrigger | null {
  // On the box's faces too: 3883428c's placement 53 sits on its dock's face, 0.04 u outside.
  return nodes.find((n) => n.box.clone().expandByScalar(TRIGGER_MARGIN).containsPoint(at)) ?? null
}

/**
 * EXCEPTION (docs/EXCEPTIONS.md, Jordan 2026-11-30): level effects never drawn. The Whirlpool pit's
 * spray 6d4e3b65 draws as white smudges hanging in the air; Jordan's game (particles below max)
 * does not show it. Live Fire's birds still do not look right, and Jordan plays with them off
 * (2026-12-02): both of its effects that emit the 16-frame dove (prt3 6ca22081), c370bea9 and
 * ef8c5a0d. Recharge's rain (968b70d0 on the center pit's floor, 47bd9701 at z 6.68) draws huge and
 * frozen in the middle of the map; Jordan: "just turn it off" (2026-12-03). Live Fire's
 * scrolling warning text b0a06f92 (one sprite, fx-6dcc3d22 "WARNING: LIVE FIRE TRAINING IN
 * PROGRESS", velocity 1 for 15 s, 9 placements) drifts through the open air, not behind its screen
 * (2026-12-03, Jordan's report). The skylight rain by the bridge, 41fb083d (prt3 6a89ea98,
 * 67b260b5, 88583dfe) and its twin 4ac5146d (b5b21055, 537e4539), still fell as white blobs
 * against the game's thin streaks (recharge.rain-bridge compare, 2026-12-03); dropped with the rest.
 */
export const DROPPED_LEVEL_EFFECTS: ReadonlySet<string> = new Set(['6d4e3b65', 'c370bea9', 'ef8c5a0d', '968b70d0', '47bd9701', 'b0a06f92', '41fb083d', '4ac5146d'])

/**
 * Particles (prt3) never drawn, in whatever level effect: their systems are skipped, the effect's
 * others still play. Recharge's Pit dust 33a9f8cd (effe e6097de3's two systems, adcaa535's second)
 * samples bitmap 4d11b621, which the export holds only as its 1x1 tail mip (one opaque tan texel,
 * 143/132/75; `libtool bitmap 4d11b621`: absent from the modules read): every mote drew as an opaque
 * square at intensity 2.5, about 330 bright "sparks" through the Pit, where Jordan's in-game frames
 * show a rare faint speck (2026-12-03). Draw it again once the bitmap's full chain is exported.
 */
export const DROPPED_LEVEL_PARTICLES: ReadonlySet<string> = new Set(['33a9f8cd'])

/** How far outside a moving node's box an effect still rides it (u): its surface's effects. */
const TRIGGER_MARGIN = 0.1

/**
 * lastMoveStart: the film time (s) of trigger `n`'s latest move start at film time `filmSeconds`,
 * its loop then at clip time `clip`; null without moves.
 */
export function lastMoveStart(n: Pick<MotionTrigger, 'starts' | 'info'>, clip: number, filmSeconds: number): number | null {
  if (n.starts.length === 0) return null
  const before = n.starts.filter((s) => s <= clip)
  const since = before.length > 0 ? clip - Math.max(...before) : clip + n.info.period - Math.max(...n.starts)
  return filmSeconds - since
}

/**
 * How far a property's inputs reach (`simulateSystem`'s inputs): the particle and system ages, the
 * randoms, the camera distance and the effect scales (1 here) stay in [0, 1]; the emission time
 * (a birth over its loop's length) stays in [0, 1] by the emission grid, taken to 2 for margin; the
 * game time grows without bound, so a position property on it makes its system never culled.
 */
function inputReach(k: number): number {
  if (k === IN_GAME_TIME) return Infinity
  if (k === IN_EMISSION_TIME) return 2
  return 1
}

/** The largest |value| a periodic wave reaches (`gamePeriodicWave` 9 reaches 2.5; the map lights' waves stay in [0, 1]). */
const WAVE_REACH = 2.5

/**
 * curveReach: the largest |value| multi-spline `segs` takes for |x| <= X (each piece's sum of
 * |coefficient| x U^degree, U the largest |variable| the piece is evaluated in: X, or for a kind-10
 * piece ((X + |start|) / width)^exponent, `pieceInput`).
 */
function curveReach(segs: readonly CurveSegment[], X: number): number {
  let out = 0
  for (const s of segs) {
    const w = s.width ?? 0
    const U = w > 0 ? ((X + Math.abs(s.start ?? 0)) / w) ** (s.exponent ?? 1) : X
    let v = 0
    for (const c of s.coefs) v = v * U + Math.abs(c)
    out = Math.max(out, v)
  }
  return out
}

/**
 * functionReach: an upper bound of |`propertyAt(f, ...)`| over every input `simulateSystem` gives
 * (`inputReach`); `fallback` when the property is absent. Infinity when an input is unbounded.
 */
export function functionReach(f: ParticleFunction | undefined, fallback: number): number {
  if (!f) return Math.abs(fallback)
  const X = inputReach(f.input)
  const R = f.ranged ? inputReach(f.rangeInput) : 0
  // |a + (b - a) r| <= |a| + (|a| + |b|) |r|.
  const mix = (a: number, b: number) => a + (a + b) * R
  const lo = Math.abs(f.min)
  const span = Math.abs(f.max - f.min)
  let v: number
  switch (f.type) {
    case FN_PERIODIC: {
      const p = f.periodic ?? []
      if (p.length === 0) return 0
      if (!Number.isFinite(X) && p.some((q) => q.frequence !== 0)) return Infinity
      const part = (q: PeriodicPart) => Math.abs(q.min) + Math.abs(q.max - q.min) * WAVE_REACH
      v = lo + span * (f.ranged && p.length > 1 ? mix(part(p[0]), part(p[1])) : part(p[0]))
      break
    }
    case FN_IDENTITY:
      v = lo + span * X
      break
    case FN_CONSTANT:
      v = lo + (f.ranged ? span * R : 0)
      break
    case FN_MULTI_SPLINE: {
      const c = f.curves ?? []
      if (c.length === 0) return 0
      v = lo + span * (f.ranged && c.length > 1 ? mix(curveReach(c[0], X), curveReach(c[1], X)) : curveReach(c[0], X))
      break
    }
    default:
      return 0
  }
  if (f.modifier === 1) v += inputReach(f.modifierInput ?? 0)
  else if (f.modifier === 2) v *= inputReach(f.modifierInput ?? 0)
  return Number.isNaN(v) ? Infinity : v
}

/**
 * systemReach: the radius (the emitter's units, about its location) that holds every particle
 * system `s` draws, its quads or meshes included (`meshRadius`: the drawn geometry's bounding
 * radius about its origin, a sprite quad's sqrt 2), from the emitter's own properties as
 * `particleAt` places them: the starting interpolant, the travel along the axis, the emission
 * radius, the velocity over the longest lifespan, then the size by its scales and the center
 * offset. Infinity when a position property follows an unbounded input (game time).
 */
export function systemReach(s: IdleSystem, meshRadius: number, centerOffset: readonly [number, number] | null = null): number {
  const p = s.emitter.properties
  const [ix, iy, iz] = s.emitter.startingInterpolant
  // The spawn point between its two interpolants (`spawnOffset`; past them as far as the property reaches).
  const [ex, ey, ez] = s.emitter.endingInterpolant ?? s.emitter.startingInterpolant
  const start = Math.hypot(ix, iy, iz) + Math.hypot(ex - ix, ey - iy, ez - iz) * functionReach(p.translationalOffset, 0)
  // A cube's corner lies sqrt 3 half-sizes out, by the largest axis scale; a ring, line or
  // cylinder (`shapeSpawn`) reaches the radius times its largest axis scale (the cylinder's length,
  // the X scale, is the axisScale[0] term below).
  const scaleMax = Math.max(1, ...s.emitter.axisScale.map(Math.abs))
  const emission = functionReach(p.emissionRadius, 0) * (s.emitter.shape === SHAPE_CUBE ? Math.sqrt(3) * scaleMax : [2, 7, 10].includes(s.emitter.shape) ? scaleMax : 1)
  const life = functionReach(p.lifespan, 1)
  // The self-acceleration's reach (`motionOffset`): |a| <= |Start| + |End - Start| x its property's reach, over life^2 / 2.
  const [as, ae] = [s.emitter.accelerationStart, s.emitter.accelerationEnd]
  const accel = as && ae ? (Math.hypot(...as) + Math.hypot(ae[0] - as[0], ae[1] - as[1], ae[2] - as[2]) * functionReach(p.selfAcceleration, 0)) * life * life / 2 : 0
  const travel = functionReach(p.velocity, 0) * life + accel
  const size = functionReach(p.size, 0) * functionReach(p.scale, 1) * Math.abs(s.sizeScale || 1)
  const stretch = Math.max(1, functionReach(p.scaleX, 1), functionReach(p.scaleY, 1) * functionReach(p.aspectRatio, 1))
  const offset = centerOffset ? Math.abs(centerOffset[0]) + Math.abs(centerOffset[1]) : 0
  const r = start + Math.abs(s.emitter.axisScale[0]) + emission + travel + size * (stretch * Math.max(Math.SQRT2, meshRadius) + offset)
  return Number.isFinite(r) ? r : Infinity
}

/** The layer's counts of the last frame, read from the console as `window.__it3dLevelEffects`. */
export interface LevelEffectsStats {
  /** A drawing camera was given (`LevelEffectsView.levelEffectsCamera`): the out-of-view systems were skipped. */
  culling: boolean
  /** The placements playing this frame (a triggered one between its plays not counted). */
  placements: number
  /** The placements with at least one system simulated. */
  placementsSimulated: number
  /** The placements whose every drawn system was out of view (their generators and trails still step). */
  placementsCulled: number
  systemsSimulated: number
  systemsCulled: number
  /** The particles written to the pools. */
  particles: number
}

declare global {
  interface Window {
    __it3dLevelEffects?: LevelEffectsStats
  }
}

/**
 * The view the layer culls against, an optional addition to its `ActionContext`: the camera the
 * frame is drawn with, already placed for it; null when it is not known to be (the top-down view
 * draws with its own camera; a free or orbit camera steps after the layers), and then every
 * placement is simulated.
 */
export interface LevelEffectsView {
  levelEffectsCamera?: () => THREE.Camera | null
}

/** The scenario's placed lens flares' CPU cost row (`effectCost3d`): their occlusion casts and placement. */
const LENS_FLARE_COST = costRow('LevelEffects', 'lensFlares', 'placed lens flares')

export class LevelEffects3dLayer implements ActionLayer3d {
  private readonly ctx: ActionContext & LevelEffectsView
  private readonly pools: ParticlePools
  /** The looping prt3 systems drawn on the GPU (prt3GpuPool3d), made at load; the rest stay in `pools`. */
  private readonly gpu: Prt3GpuPools
  private readonly gens: GeneratorPools
  private readonly trails: Trails
  private readonly files: EffectFiles | null
  /** The scenario's placed lens flares (null: no match, or none readable), built once parsed. */
  private readonly lensFlares: LevelLensFlares3d | null
  private lensData: LevelLensFlareData | null = null
  private readonly abort = new AbortController()
  private index: LevelEffects | null = null
  private readonly particles: LiveParticle[] = []
  private readonly yawOnly = devSwitch('it3d.levelEffectsOrient') === 'yaw'
  private readonly lightsShown = devSwitch('it3d.levelEffectLights') === '1'
  /** Per placement, the moving node that triggers it (`triggerOf`), measured once both are known. */
  private triggers: (MotionTrigger | null)[] | null = null
  /** Per placement, its frame in the root's space (`levelEffectAnchor`), built once with the index. */
  private anchors: THREE.Matrix4[] | null = null
  /** The match's `flag_captures` frames by team (`flagCaptureFramesByTeam`), built once from the document. */
  private captureFramesByTeam: Map<number, number[]> | null = null
  /**
   * Per placement, its light volumes (generator kind 'volume', shader e11fafc2: the beam drawn as
   * camera-facing profiles, lightVolume3d), made at load (prepareVolumes) with the generator's
   * delay and duration (seconds). Forge object effects only.
   */
  private volumes: { placement: number; mesh: LightVolumeMesh; delay: number; duration: number }[] = []
  /** Per placement, the rotation from the map's axes into its frame (`worldToEmitter`), built with the anchors. */
  private toEmitter: number[][] | null = null
  /** The map's ground under emission shape 6's particles (`FrameGroundProbe`), made at its first cast. */
  private probe: FrameGroundProbe | null = null
  /** Per placement of a sequential effect (`sequentialEvents`), its walk through the events (`eventStartsAt`). */
  private readonly clocks = new Map<number, EventClock>()
  /** Per drawn pool, the radius that holds its system's particles (`systemReach`), measured once. */
  private readonly reach = new WeakMap<Pool | Prt3GpuPool, number>()
  /** Per placement's marker frames (`systemFrames`), their matrices in the root's space (`frameAnchor`), built once. */
  private readonly markerAnchors = new WeakMap<EffectFrame[], THREE.Matrix4[]>()
  private readonly markerWorld = new THREE.Matrix4()
  private readonly markerAt = new THREE.Vector3()
  private readonly markerToFrame: number[] = []
  /** Per system, its emitter's turn against its location (`emitterTurn`), read once. */
  private readonly turns = new WeakMap<IdleSystem, EmitterTurn | null>()
  /** Per effect id, its CPU cost row (`costOf`). */
  private readonly costs = new Map<string, CostRow>()
  readonly stats: LevelEffectsStats = { culling: false, placements: 0, placementsSimulated: 0, placementsCulled: 0, systemsSimulated: 0, systemsCulled: 0, particles: 0 }
  /** The effect instrument's rows of this frame (`__it3dEffectDebug`, levelEffectDebug3d): only for the effect it names, only while armed. */
  private readonly debugRows: EffectDebugSystem[] = []
  private readonly unregisterDebug: () => void
  // The frame's scratch objects: nothing is allocated per frame or per placement.
  private readonly inverse = new THREE.Matrix4()
  private readonly anchor = new THREE.Matrix4()
  private readonly emitterLocal = new THREE.Matrix4()
  private readonly emitterWorld = new THREE.Matrix4()
  private readonly toFrame: number[] = []
  private readonly viewProjection = new THREE.Matrix4()
  private readonly frustum = new THREE.Frustum()
  private readonly sphere = new THREE.Sphere()
  private readonly cam = new THREE.Vector3()
  private readonly forward = new THREE.Vector3()
  private readonly at = new THREE.Vector3()
  private readonly lightPos = new THREE.Vector3()
  private readonly lightColor = new THREE.Color()
  private occluded: ((target: THREE.Vector3) => boolean) | null = null
  /**
   * Whether the layer was fully built for this match (`ActionContext.levelEffectsEnabled`, the "Map
   * effects" switch at match open; off by default, Jordan's frame-rate call 2026-12-04). Not built:
   * the layer is `noticedOnly`.
   */
  private readonly built: boolean
  /**
   * The scenario layer opened with the switch off: it still fetches the index but keeps only the
   * noticed effects (`NOTICED_LEVEL_EFFECTS`, `noticedLevelEffects`), so only their pools and
   * generators are made at load (`prepareEffects`) and warmed; no lens flares, nothing else. A map
   * placing none of them makes nothing and `update` returns at once.
   */
  private readonly noticedOnly: boolean
  /** Whether the index places a noticed effect (`NOTICED_LEVEL_EFFECTS`), drawn while the switch is off. */
  private hasNoticed = false
  /**
   * Whether the layer draws, driven live by the look flag (`Look3d.levelEffects`, via
   * `setEnabled`). Off on a built layer hides what is drawn once and then draws only the noticed
   * effects (`NOTICED_LEVEL_EFFECTS`); on resumes at once. On for a layer not built does nothing
   * until the next match open: making the pools mid-match would link their programs inside a draw.
   */
  private enabled: boolean
  /** Whether what the layer drew was hidden since it was last turned off (`hide`, once). */
  private hidden = false
  /** Whether the layer ignores the Map effects switch (`setEnabled`): the Forge object effects. */
  private readonly alwaysOn: boolean
  /**
   * The Forge object effects on FX objects (`MP_TYPE_FX`): built when the Map effects switch was on at
   * match open (`fxBuilt`; off: parsed out, nothing made or fetched), drawn while it stays on (`fxEnabled`).
   * The other placements of the layer stay always on.
   */
  private readonly fxBuilt: boolean
  private fxEnabled: boolean
  /** The index read (null: none started), awaited by `prepareEffects`. */
  private readonly read: Promise<void> | null = null
  /**
   * `source` picks the sidecar: 'level' (default) the scenario's placed effects and lens flares
   * (`level_effects.json`), built only when the "Map effects" switch was on at match open and
   * hidden live by it; 'forge-objects' the effects a Forge map's placed objects carry as their own
   * attachments (`forge_object_effects.json`, `parseForgeObjectEffects`: a gravity lift's column),
   * always built and drawn, except the placements on FX objects (`MP_TYPE_FX`), which follow that
   * switch as the scenario's do (off at open: parsed out). A native map has no such file: its fetch
   * answers 404 and the layer makes nothing.
   */
  /** The match's weapon pads, for the Forge index's pad incoming effects (`padIncomingPlacements`). */
  private readonly pads: PadIncomingSource | null
  /** The sidecar this layer reads (the constructor's `source`). */
  private readonly source: 'level' | 'forge-objects'

  /**
   * deviceTargets: the Flag Spawns' device targets (`flagSpawnTargets`) once the Forge objects'
   * effects are read; null before, and for the scenario's level effects.
   */
  deviceTargets(): ReadonlyMap<number, readonly DeviceTargetSpan[]> | null {
    if (!this.index || this.source !== 'forge-objects') return null
    return flagSpawnTargets(flagSpawnGates(this.index.placements.filter((p) => p.gate), this.ctx.doc.flagCarries ?? []))
  }

  constructor(ctx: ActionContext, source: 'level' | 'forge-objects' = 'level', pads: PadIncomingSource | null = null) {
    this.ctx = ctx
    this.source = source
    this.pads = pads
    const forge = source === 'forge-objects'
    this.alwaysOn = forge
    this.fxBuilt = forge ? (ctx.levelEffectsEnabled ?? true) : true
    this.fxEnabled = this.fxBuilt
    this.built = forge ? true : (ctx.levelEffectsEnabled ?? true)
    this.noticedOnly = !this.built
    this.enabled = this.built
    // The console stats are the scenario layer's (`window.__it3dLevelEffects`).
    if (!forge && typeof window !== 'undefined') window.__it3dLevelEffects = this.stats
    this.unregisterDebug = registerEffectDebug(() => this.debugRows)
    const prefix = forge ? 'forge-object-' : 'level-'
    // Empty holders: pools and generators are made at load (`prepareEffects`), not at a first play.
    this.pools = new ParticlePools(ctx.root, `${prefix}effect`, { sun: () => ctx.sunLight?.() ?? null, envAt: p => ctx.probeAt?.(p) ?? null }, true, meshAxisRule('level'))
    this.gpu = new Prt3GpuPools(ctx.root, `${prefix}effect`, true)
    // Placed effects loop: their GPU generators' loops run on the GPU too (a loop pool each, made at load).
    this.gens = new GeneratorPools(ctx.root, `${prefix}generator`, null, true)
    this.trails = new Trails(ctx.root, null)
    const url = ctx.levelEffectsUrl
    const match = url?.match(/^(.*)\/mesh\.glb(\?.*)?$/)
    this.files = match ? new EffectFiles(resolve(`${match[1]}/mesh/fx`), match[2] ?? '') : null
    // The scenario's own placed lens flares share the files' `.fx` base (the same dir, the same
    // `fx-<bitmap>.png` names, written by the same Go writer, internal/weapons/level_effects.go).
    // They are no noticed effect's: a noticed-only layer makes none.
    this.lensFlares = match && !forge && this.built ? new LevelLensFlares3d(ctx.root, resolve(`${match[1]}/mesh/fx`), match[2] ?? '') : null
    if (match) {
      const file = forge ? 'forge_object_effects.json' : 'level_effects.json'
      const read = fetch(resolve(`${match[1]}/mesh/fx/${file}${match[2] ?? ''}`), { signal: this.abort.signal })
        .then(r => r.ok ? r.json() : null).then(v => {
          if (forge) {
            // The gated attachments a match state drives take their flag here, as the index is read:
            // the loading screen's first poses (`primeFirstFrame`) update the layer before
            // `prepareEffects`, so pairing later left them unpaired (and never played).
            const index = parseForgeObjectEffects(v, this.fxBuilt)
            if (index) index.placements = flagSpawnGates(index.placements, this.ctx.doc?.flagCarries ?? [])
            this.index = index
            return
          }
          if (this.noticedOnly) {
            this.index = noticedLevelEffects(parseLevelEffects(v))
            this.hasNoticed = this.index !== null
            return
          }
          this.index = parseLevelEffects(v)
          this.hasNoticed = this.index?.placements.some(p => NOTICED_LEVEL_EFFECTS.has(p.effect)) ?? false
          this.lensData = parseLevelLensFlares(v)
          if (this.lensData) this.lensFlares?.build(this.lensData)
        })
        .catch(err => { if (!this.abort.signal.aborted) console.warn(`replay 3D: ${file} unavailable`, err) })
      indexReads.track(read)
      this.read = read
    }
  }

  /**
   * prepareEffects makes, at load, the pool of every system and particle generator the index
   * places (the same keys `update` plays them under), so the warm-up compiles and draws them
   * (`warmDrawn`, in `ParticlePools`/`GeneratorPools`). No index (no file, an empty one, the layer
   * not built): nothing is made.
   */
  async prepareEffects(): Promise<void> {
    if (!this.read) return
    await this.read
    const index = this.index
    const files = this.files
    if (!index || !files) return
    // The weapon pads' incoming effects join the placements here, at load, before any anchor is
    // measured, so their pools are made with the rest (shown only in their window, `update`).
    // The loading screen's first poses may have updated the layer already (`primeFirstFrame`, before
    // the warm-up calls this): the per-placement caches they measured are dropped so the new
    // placements get theirs.
    if (index.padIncoming && this.pads) {
      index.placements.push(...padIncomingPlacements(index.padIncoming, this.pads.spots, index.effects))
      index.padIncoming = undefined
      this.anchors = null
      this.toEmitter = null
      this.triggers = null
      this.clocks.clear()
    }
    const made: Promise<unknown>[] = []
    // Per effect, its placements and how many play once from a moving node (`triggerOf`). Unknown
    // triggers (no map motion yet) count both ways, so the pool covers both and nothing links after ready.
    const plays = this.placementPlays(index)
    for (const [effect, n] of plays) {
      const fx = index.effects[effect]
      // An effect whose events play in turn on their own delays (`sequentialEvents`, update's `starts`):
      // every system's play is a one-shot from its event's latest start.
      const scheduled = this.alwaysOn && sequentialEvents(index.loops?.[effect])
      for (const g of fx.generators ?? []) if (g.kind === 'particles' && g.camera !== 1) this.gens.prepare(g, files)
      const atEffect = index.placements.filter((p) => p.effect === effect)
      // A gated placement of a parallel effect whose events differ in length (`parallelSetSpans`,
      // update's `starts`): a system on an event shorter than the set plays once from each pass.
      const spans = atEffect.some(playsFromGateStart) ? parallelSetSpans(index.loops?.[effect]) : null
      fx.systems.forEach((s, j) => {
        if (!systemShown(s, false, false) || DROPPED_LEVEL_PARTICLES.has(s.particle)) return
        const id = `${effect}:${j}`
        const scheduledSys = scheduled || (spans !== null && spans[s.event] !== true)
        // A system at its own marker plays once per instance (`systemFrames`): its plays scale with them.
        const per = systemPlayCount(atEffect, s.location)
        // The GPU path (prt3GpuPool3d, window.__it3dPrt3Gpu) for every play of an eligible system,
        // looping or one-shot (a scheduled event, a trigger): an eligible system has no CPU pool.
        // A system whose one-shot the port does not cover (its age-rate grid) still loops on the GPU,
        // its one-shots on the CPU pool.
        const once = scheduledSys || n.once > 0
        const eligible = prt3GpuCount(s, once)
        const loopOnly = !eligible && once && !scheduledSys && n.loop > 0 && !prt3GpuOff() && prt3GpuReasons(s, false).length === 0
        const gpu = eligible || loopOnly ? this.gpu.prepare(id, s, j, files, (eligible ? n.loop + n.once : n.loop) * per, eligible && once) : null
        if (gpu && eligible) return
        made.push(Promise.resolve(s.render.model ? files.meshRead(s.render.model) : null).then(() => this.pools.poolOf(id, s, files)))
      })
    }
    if (this.alwaysOn) this.prepareVolumes(index)
    await Promise.all(made)
  }

  /**
   * prepareVolumes makes, at load, every placement's light volume meshes (`LightVolumeMesh`, the pad
   * glow's path and program), in the scene before the warm-up, which draws each (its quads start
   * degenerate) and so links its program; registered in `warmDrawn` with the pools. Each sits at its
   * placement's frame: origin the frame's origin, axis the frame's local +X (the emitter's forward,
   * the axis the profiles stack along, light_volume.go), in world space. The placement's color
   * overrides apply where the volume declares a slot (`withColorOverride`). The frame's scale is not
   * applied to the volume's length or thickness (docs/TODO.md).
   */
  private prepareVolumes(index: LevelEffects): void {
    this.ctx.root.updateWorldMatrix(true, false)
    const rootMatrix = this.ctx.root.matrixWorld
    const anchors = (this.anchors ??= index.placements.map((p) => (p.frame ? frameAnchor(p.frame) : levelEffectAnchor(p, this.yawOnly))))
    const world = new THREE.Matrix4()
    index.placements.forEach((p, i) => {
      if (DROPPED_LEVEL_EFFECTS.has(p.effect)) return
      for (const g of index.effects[p.effect].generators ?? []) {
        if (g.kind !== 'volume' || g.camera === 1) continue
        const v = parseLightVolume(g.volume)
        if (!v) continue
        world.multiplyMatrices(rootMatrix, anchors[i])
        const origin = new THREE.Vector3().setFromMatrixPosition(world)
        const axis = new THREE.Vector3().setFromMatrixColumn(world, 0).normalize()
        const mesh = new LightVolumeMesh(withColorOverride(v, p.colorOverrides), origin, axis)
        warmDrawn.add(mesh.mesh)
        this.ctx.root.add(mesh.mesh)
        this.volumes.push({ placement: i, mesh, delay: Math.max(0, g.delay?.[0] ?? 0), duration: g.duration?.[1] ?? 0 })
      }
    })
  }

  /**
   * placementPlays: per placed effect (in placement order, dropped effects left out), how many of its
   * placements loop and how many play once from a moving node (`triggerOf`, as `update` measures it).
   * Without the map's motion yet, every placement counts both ways (both pools are made).
   */
  private placementPlays(index: LevelEffects): Map<string, { loop: number; once: number }> {
    const out = new Map<string, { loop: number; once: number }>()
    const motion = this.ctx.mapMotion?.() ?? null
    let triggered: boolean[] | null = null
    if (motion) {
      this.ctx.root.updateWorldMatrix(true, false)
      const rootMatrix = this.ctx.root.matrixWorld
      const anchors = (this.anchors ??= index.placements.map((p) => (p.frame ? frameAnchor(p.frame) : levelEffectAnchor(p, this.yawOnly))))
      const nodes = motion.triggers()
      const m = new THREE.Matrix4()
      triggered = anchors.map((local) => triggerOf(nodes, new THREE.Vector3().setFromMatrixPosition(m.multiplyMatrices(rootMatrix, local))) !== null)
    }
    index.placements.forEach((p, i) => {
      if (DROPPED_LEVEL_EFFECTS.has(p.effect)) return
      let n = out.get(p.effect)
      if (!n) out.set(p.effect, (n = { loop: 0, once: 0 }))
      if (!triggered) { n.loop++; n.once++ } else if (triggered[i] && !p.pad && !p.flag) n.once++
      else n.loop++
    })
    return out
  }
  /**
   * systemRadius: the world radius about its anchor that holds pool `pool`'s system `s` (`systemReach`,
   * by the anchor's scale `k`), measured once per pool; its mesh's bounding sphere for a mesh particle.
   */
  private systemRadius(pool: Pool, s: IdleSystem, k: number): number {
    let r = this.reach.get(pool)
    if (r === undefined) {
      const g = pool.mesh.geometry
      if (!g.boundingSphere) g.computeBoundingSphere()
      const b = g.boundingSphere
      const mesh = b ? b.center.length() + b.radius : Infinity
      r = systemReach(s, Number.isFinite(mesh) ? mesh : Infinity, pool.centerOffset)
      this.reach.set(pool, r)
    }
    return r * k
  }

  /**
   * update simulates and writes every placement's systems, its generators and its trails. With a
   * drawing camera (`LevelEffectsView`), a system whose sphere (`systemRadius`) lies wholly outside
   * the camera's frustum, its near and far planes included, is neither simulated nor written: it
   * would draw no pixel. A system's particles are a pure function of the film time
   * (`simulateSystem`), so one coming back into view is the same as if it had been simulated all
   * along. Two exceptions keep the frame identical: a lit pool's first written particle places the
   * pool's probe for all its instances (`ParticlePools.write`, `pool.at`), so a lit pool is
   * simulated until something is written to it; and the generators and trails are stepped
   * simulations (their state carried frame to frame, dropped when a frame skips them), so they
   * always play.
   */
  /** costOf: effect `effect`'s CPU cost row (`effectCost3d`), made at its first measured play. */
  private costOf(effect: string): CostRow {
    let row = this.costs.get(effect)
    // Forge placed objects' effects get their own layer row, so a cost read tells them from the level's.
    if (!row) this.costs.set(effect, (row = costRow(this.alwaysOn ? 'ForgeObjectEffects' : 'LevelEffects', effect, this.alwaysOn ? 'placed object effect' : 'placed effect')))
    return row
  }

  /** poolMissing: why `poolOf` gave system `s` no pool (`ParticlePools.poolOf`'s three refusals). */
  private poolMissing(s: IdleSystem, files: EffectFiles): string {
    if (!modeOf(s)) return `unsupported program or billboard (shader ${s.render.shader}, program ${s.render.program ?? 'none'}, billboard ${s.emitter.billboard})`
    if (s.render.model && !files.mesh(s.render.model)) return `mesh ${s.render.model} still loading`
    return `textures its program needs are missing (${s.render.textures.map((t) => t.name).join(',')})`
  }

  /**
   * noteDebug records system `j` of placement `i` for the effect instrument (`levelEffectDebug3d`):
   * called only for the effect it names while armed. `frame` the frame drawn in (world), `from` the
   * pool's first instance written this frame.
   */
  private noteDebug(i: number, effect: string, j: number, s: IdleSystem, path: LevelDrawPath, skipped: string | null, pool: Pool | null, gpu: Prt3GpuPool | null,
    frame: THREE.Matrix4, camera: THREE.Vector3 | null, distance: number, fx: Parameters<typeof cameraInput>[0], from = 0): void {
    const camIn = cameraInput(fx, distance, s)
    const drawn = pool && skipped === null ? this.particles : []
    const material = (pool?.mesh.material ?? gpu?.mesh.material ?? null) as THREE.ShaderMaterial | null
    const row: EffectDebugSystem = material && material.uniforms
      ? systemRow(effect, j, 'level', drawn, frame, camera, distance, camIn, pool?.ready ?? true, material)
      : { effect, system: j, role: 'level', particles: 0, ready: false, distance, cameraInput: camIn, nearFade: null, farFade: null, alpha: null, uNearFar: [0, 0, 0, 0], cameraOffset: 0, softDepth: 1 }
    if (pool && skipped === null) row.billHalf = billHalfOf(pool.bill, from, pool.n)
    const o = this.anchors?.[i].elements
    row.level = {
      placement: i,
      origin: o ? haloOf(o[12], o[13], o[14]) : [0, 0, 0],
      particle: s.particle,
      shader: s.render.shader,
      program: s.render.program ?? null,
      billboard: s.emitter.billboard,
      model: s.render.model ?? null,
      path,
      skipped,
      mode: pool?.mode ?? null,
      centerOffset: pool ? pool.centerOffset : (gpu?.centerOffset ?? null),
      rectHalf: pool ? pool.rectHalf : null,
      ready: pool ? pool.ready : null,
      material: material ? materialFacts(material) : null,
      mesh: pool ? meshFacts(pool.mesh) : gpu ? meshFacts(gpu.mesh) : null,
      gpuPlays: gpu ? gpu.n : null,
      gpuCapacity: gpu ? gpu.capacity : null,
      list: pool && skipped === null ? particleRows(drawn, pool.mesh.instanceMatrix.array, pool.bill.array, from) : [],
    }
    this.debugRows.push(row)
  }

  /** setEnabled is the look flag's live hand into the layer (`Look3d.levelEffects`, read by `replayScene3d.setLook`). */
  setEnabled(enabled: boolean): void {
    // The Forge object effects are not the Map effects switch's: `ActionScene3d.setLevelEffectsEnabled`
    // hands the switch to every layer: this one is always on, except its FX objects' effects
    // (MP_TYPE_FX), which follow it live when they were built.
    if (this.alwaysOn) { this.fxEnabled = enabled && this.fxBuilt; return }
    this.enabled = enabled && this.built
  }

  /** isBuilt: whether this match's layer was built (`built`): read by the tests. */
  isBuilt(): boolean {
    return this.built
  }

  /** hide: drop everything already drawn, without touching the parsed index, pools or anchors (so turning back on resumes at once). */
  private hide(): void {
    this.pools.begin(); this.pools.end()
    this.gpu.begin(); this.gpu.end()
    this.gens.begin(); this.gens.end()
    this.trails.begin(); this.trails.hide()
    this.lensFlares?.hide()
    for (const v of this.volumes) v.mesh.mesh.visible = false
    const stats = this.stats
    stats.placements = stats.placementsSimulated = stats.placementsCulled = stats.systemsSimulated = stats.systemsCulled = stats.particles = 0
  }

  update(frame: number): void {
    // Switch off (at match open, or turned off mid-match on a built layer): only the noticed effects
    // draw (`NOTICED_LEVEL_EFFECTS`). Everything else drawn is hidden once; with no noticed effect
    // placed, no work at all, every frame.
    this.debugRows.length = 0
    const noticedOnly = !this.enabled
    if (noticedOnly) {
      if (!this.hidden) { this.hide(); this.hidden = true }
      if (!this.hasNoticed) return
    } else this.hidden = false
    this.pools.begin(); this.gpu.begin(); this.gens.begin(); this.trails.begin()
    const debugEffect = effectDebugArmed() ? effectDebugTarget() : null
    // Each frame shows only the volumes its placements update (LightVolumeMesh.updateAt).
    for (const v of this.volumes) v.mesh.mesh.visible = false
    const stats = this.stats
    stats.placements = stats.placementsSimulated = stats.placementsCulled = stats.systemsSimulated = stats.systemsCulled = stats.particles = 0
    this.ctx.root.updateWorldMatrix(true, false)
    const rootMatrix = this.ctx.root.matrixWorld
    const inverse = this.inverse.copy(rootMatrix).invert()
    const camera = this.ctx.cameraPosition?.(this.cam) ?? null
    if (this.lensFlares && this.lensData && !noticedOnly) {
      const cameraForward = this.ctx.cameraForward?.(this.forward)
      if (camera && cameraForward) {
        const cast = this.ctx.particleCast
        // `this.cam` is the eye every frame, so the occlusion test is made once.
        this.occluded ??= cast ? particleCastOccluded(cast, this.cam, this.ctx.sightBlocked) : () => false
        // The drawing camera's field of view sizes the flares' occlusion boxes (none given: the free
        // and orbit cameras, which skip no systems, keep the layer's default).
        const fov = (this.ctx.levelEffectsCamera?.() as THREE.PerspectiveCamera | null | undefined)?.fov
        const cost = costStart()
        this.lensFlares.update(rootMatrix, inverse, camera, cameraForward, this.occluded, fov)
        if (cost) costEnd(LENS_FLARE_COST, cost)
      }
    }
    const view = this.ctx.levelEffectsCamera?.() ?? null
    stats.culling = view !== null
    if (view) {
      view.updateWorldMatrix(true, false)
      this.frustum.setFromProjectionMatrix(this.viewProjection.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse))
    }
    if (this.index && this.files) {
      const index = this.index
      const files = this.files
      const fps = Math.max(1, this.ctx.inputs().framesPerSecond)
      const age = Math.max(0, frame / fps)
      this.trails.setFiles(files)
      const anchors = (this.anchors ??= index.placements.map((p) => (p.frame ? frameAnchor(p.frame) : levelEffectAnchor(p, this.yawOnly))))
      const toEmitter = (this.toEmitter ??= anchors.map((a) => worldToEmitter(a)))
      const motion = this.ctx.mapMotion?.() ?? null
      if (!this.triggers && motion) {
        const nodes = motion.triggers()
        this.triggers = anchors.map((local) => triggerOf(nodes, new THREE.Vector3().setFromMatrixPosition(this.anchor.multiplyMatrices(rootMatrix, local))))
      }
      const placements = index.placements
      for (let i = 0; i < placements.length; i++) {
        const p = placements[i]
        if (DROPPED_LEVEL_EFFECTS.has(p.effect)) continue
        if (noticedOnly && !NOTICED_LEVEL_EFFECTS.has(p.effect)) continue
        if (!this.fxEnabled && p.mpType === MP_TYPE_FX) continue
        const fx = index.effects[p.effect]
        const anchor = this.anchor.multiplyMatrices(rootMatrix, anchors[i])
        // A placement on a moving node plays once from each of its moves (`triggerOf`), else loops.
        // A Forge object's attachment effect always loops, whatever its own force-looping flag (effe
        // root +0x24 bit 0x40) says: the attachment update creates it through 0x140898b9c, which sets
        // the loop request (`or [params], 7` at 0x140898c24), and the effect's looping bit is the flag
        // OR that request (CONFIRMED in the exe, infinite-library forge-objects.md "Non-looping
        // attachments", 64413a9b), so explosions, bursts and the Lightning Strike rerun their events
        // for as long as the attachment is on. Each system loops on its own duration, as a placed
        // level effect does, unless its events play in turn on delays (`sequentialEvents`).
        // A weapon pad's incoming effect (`padIncomingPlacements`) plays only in its window
        // (`padIncomingEffectAt`), looping from its own start; no moving node triggers it.
        let pAge = age
        if (p.pad) {
          const since = padIncomingEffectAt(p.pad, frame, 1000 / fps)
          if (since === null) continue
          pAge = since
        }
        // A gated attachment plays only from the state that drives it. The flag spawn's absence
        // marker (`flag_missing`, CONFIRMED) plays while its flag is away from the stand, looping
        // from the frame it left (`flagSpawnGates`, `flagAwaySince`); its gate function's 0.1 s
        // take/reset transition has no scale input reachable through this path (`ink` only
        // multiplies the particle color), so the effect starts and stops at the take and the
        // reset rather than ramping; see docs/TODO.md. The Delivery Plate's `flag_captured`
        // (FLAG_CAPTURED_GATE) instead plays once per capture, on the capturing team's own plate
        // (`p.flag!.team`, paired by `flagSpawnGates`), for FLAG_CAPTURE_EFFECT_SECONDS from the
        // capture's own frame (`flagCaptureFramesByTeam`, `flagCaptureSince`), in that team's color.
        let ink: THREE.Color | null = null
        if (p.gate === FLAG_CAPTURED_GATE) {
          const team = p.flag?.team
          if (team === undefined) continue
          this.captureFramesByTeam ??= flagCaptureFramesByTeam(this.ctx.doc.objectives, this.ctx.doc.roster)
          const since = flagCaptureSince(this.captureFramesByTeam.get(team) ?? [], frame, Math.round(FLAG_CAPTURE_EFFECT_SECONDS * fps))
          if (since === null) continue
          pAge = Math.max(0, (frame - since) / fps)
          ink = flagBannerInk(this.ctx.inputs(), team, this.ctx.ink)
        } else if (p.gate) {
          const away = p.flag ? flagAwaySince(p.flag, frame) : null
          if (away === null) continue
          pAge = Math.max(0, (frame - away) / fps)
          ink = flagBannerInk(this.ctx.inputs(), p.flag!.team, this.ctx.ink)
        }
        // Each time a gate turns on, a new looping effect starts from event 0 (`playsFromGateStart`).
        // So every system of a gated placement runs its loops from the gate's start, `pAge`
        // (simulateSystem's and the GPU play's `fromStart`), not from a seeded phase as if it had
        // always been on: at a capture's frame each column system of the plate is at age 0. A system
        // on an event shorter than its parallel set plays once a pass instead (`parallelSetSpans`).
        const gateStart = playsFromGateStart(p)
        const trigger = p.pad || p.gate ? null : (this.triggers?.[i] ?? null)
        if (!placementPlays(p, trigger)) continue
        const once = trigger && motion ? lastMoveStart(trigger, motion.clipAt(trigger.info, age), age) : null
        if (trigger && once === null) continue
        stats.placements++
        // The placement's CPU cost (`effectCost3d`): its systems, generators, trails and lights, by effect.
        const cost = costStart()
        const particlesBefore = cost ? stats.particles : 0
        const gensBefore = cost ? this.gens.count : 0
        const seed = once === null ? i : i + 4096 * Math.round(once * 10)
        // A looping effect whose events play in turn on their own delays (`sequentialEvents`): each
        // system plays once from its event's latest start, as a burst. INFERRED: its generators,
        // volumes and lights keep the looping rule below (the sparks 0eda6192 draw none).
        const loopRule = index.loops?.[p.effect]
        let starts: number[] | null = null
        // A gated placement of a parallel effect whose events differ in length (`parallelSetSpans`):
        // a system on an event that spans the set loops from the gate's start (`gateStart`); one on
        // a shorter event plays once from its event's latest start in the set's passes.
        const spans = gateStart ? parallelSetSpans(loopRule) : null
        if (this.alwaysOn && !trigger && sequentialEvents(loopRule)) {
          let clock = this.clocks.get(i)
          if (!clock) this.clocks.set(i, (clock = newEventClock()))
          starts = eventStartsAt(loopRule, i, pAge, clock)
        } else if (spans && loopRule?.events) {
          let clock = this.clocks.get(i)
          if (!clock) this.clocks.set(i, (clock = newEventClock()))
          starts = parallelStartsAt(loopRule as EffectLoop & { events: EffectEventTimes[] }, i, pAge, clock)
        }
        const fxAge = once === null ? pAge : age - once
        const at = this.at.setFromMatrixPosition(anchor)
        const distance = camera ? camera.distanceTo(at) : 0
        const k = view ? anchor.getMaxScaleOnAxis() : 1
        let simulated = 0
        let culled = 0
        const debug = debugEffect === p.effect
        for (let j = 0; j < fx.systems.length; j++) {
          const s = fx.systems[j]
          if (!systemShown(s, false, false) || DROPPED_LEVEL_PARTICLES.has(s.particle)) {
            if (debug) this.noteDebug(i, p.effect, j, s, 'skipped', DROPPED_LEVEL_PARTICLES.has(s.particle) ? 'particle dropped (DROPPED_LEVEL_PARTICLES)' : 'not shown (systemShown: its flags hide it)', null, null, anchor, camera, distance, fx)
            continue
          }
          const sysOnce = spans?.[s.event] === true ? once : starts ? (starts[s.event] ?? -Infinity) : once
          if (sysOnce === -Infinity) {
            if (debug) this.noteDebug(i, p.effect, j, s, 'skipped', 'its event has not started', null, null, anchor, camera, distance, fx)
            continue
          }
          // The play's seed: a one-shot's carries its start, so a repeat pass draws fresh randoms.
          const playSeed = starts && sysOnce !== null ? i + 4096 * Math.round(sysOnce * 10) : seed
          // Where the system plays (`systemFrames`): at each instance of its own marker, or at the
          // placement's frame. The emitter math below is the same either way, from that location.
          const own = systemFrames(p, s.location)
          let ownAnchors: THREE.Matrix4[] | null = null
          if (own) {
            ownAnchors = this.markerAnchors.get(own) ?? null
            if (!ownAnchors) this.markerAnchors.set(own, (ownAnchors = own.map(frameAnchor)))
          }
          const plays = ownAnchors ? ownAnchors.length : 1
          for (let m = 0; m < plays; m++) {
          const base = ownAnchors ? ownAnchors[m] : anchors[i]
          const baseWorld = ownAnchors ? this.markerWorld.multiplyMatrices(rootMatrix, base) : anchor
          const baseAt = ownAnchors ? this.markerAt.setFromMatrixPosition(baseWorld) : at
          // Each instance draws its own randoms; the first keeps the placement's seed.
          const sysSeed = playSeed + m * 65536
          // A play of a GPU-drawn system (prt3GpuPool3d): no CPU simulation, one play row. A loop, or
          // a one-shot from `sysOnce` (a scheduled event's latest start, a trigger's move).
          const pooled = this.gpu.get(`${p.effect}:${j}`)
          const gpu = pooled && (sysOnce === null || pooled.once) ? pooled : null
          if (gpu) {
            if (view) {
              let r = this.reach.get(gpu)
              if (r === undefined) this.reach.set(gpu, (r = systemReach(s, gpu.quadRadius, gpu.centerOffset)))
              this.sphere.set(baseAt, r * k)
              if (!this.frustum.intersectsSphere(this.sphere)) {
                culled++
                if (debug) this.noteDebug(i, p.effect, j, s, 'gpu', `culled (reach ${r4(r * k)} u outside the view)`, null, gpu, baseWorld, camera, distance, fx)
                continue
              }
            }
            simulated++
            let turn = this.turns.get(s)
            if (turn === undefined) this.turns.set(s, (turn = emitterTurn(s)))
            const local = turn ? emitterFrame(base, turn, this.emitterLocal) : null
            const frame = local ? this.emitterWorld.multiplyMatrices(rootMatrix, local) : baseWorld
            this.gpu.play(gpu, frame, inverse, pAge, sysSeed, cameraInput(fx, distance, s), sysOnce, gateStart)
            if (debug) this.noteDebug(i, p.effect, j, s, 'gpu', null, null, gpu, frame, camera, distance, fx)
            continue
          }
          const pool = this.pools.poolOf(`${p.effect}:${j}`, s, files)
          if (!pool) {
            if (debug) this.noteDebug(i, p.effect, j, s, 'skipped', this.poolMissing(s, files), null, null, baseWorld, camera, distance, fx)
            continue
          }
          if (view && !(pool.at && pool.n === 0)) {
            this.sphere.set(baseAt, this.systemRadius(pool, s, k))
            if (!this.frustum.intersectsSphere(this.sphere)) {
              culled++
              if (debug) this.noteDebug(i, p.effect, j, s, 'cpu', `culled (reach ${r4(this.sphere.radius)} u outside the view)`, pool, null, baseWorld, camera, distance, fx)
              continue
            }
          }
          simulated++
          // The emitter's own frame (`emitterTurn`): a pure rotation about the location's origin, so the
          // culling sphere above holds either way. A world-coordinate system's self-acceleration is
          // turned into this same frame (`worldToEmitter`), so it stays along the map's axes whatever
          // the relative direction or bit 10.
          let turn = this.turns.get(s)
          if (turn === undefined) this.turns.set(s, (turn = emitterTurn(s)))
          const local = turn ? emitterFrame(base, turn, this.emitterLocal) : null
          const toFrame = local ? worldToEmitter(local, this.toFrame) : ownAnchors ? worldToEmitter(base, this.markerToFrame) : toEmitter[i]
          const frame = local ? this.emitterWorld.multiplyMatrices(rootMatrix, local) : baseWorld
          // Emission shape 6 in a world system drops onto the map under each particle (`groundSnap`, `FrameGroundProbe`).
          const ground = s.emitter.shape === SHAPE_DEBRIS && s.coordinateSystem === 0 && this.ctx.ground ? (this.probe ??= new FrameGroundProbe(this.ctx.ground)).at(frame) : undefined
          simulateSystem(s, pAge, sysSeed, j, { scaleA: 1, scaleB: 1, cameraDistance: cameraInput(fx, distance, s), worldToEmitter: toFrame, colorOverrides: p.colorOverrides, ground }, this.particles, sysOnce, gateStart)
          // A flag spawn's absence effect takes its flag's team ink, the rule the flag's own idle
          // effects use (`weaponIdleEffects3d`: particle color times the cloth's ink).
          if (ink) for (const q of this.particles) { q.r *= ink.r; q.g *= ink.g; q.b *= ink.b }
          const from = pool.n
          for (const particle of this.particles) this.pools.write(pool, particle, frame, inverse)
          stats.particles += this.particles.length
          if (debug) this.noteDebug(i, p.effect, j, s, 'cpu', null, pool, null, frame, camera, distance, fx, from)
          }
        }
        stats.systemsSimulated += simulated
        stats.systemsCulled += culled
        if (simulated > 0) stats.placementsSimulated++
        else if (culled > 0) stats.placementsCulled++
        // The placement's light volumes (prepareVolumes): a looping effect keeps them; one played once
        // shows them over their part's delay and duration.
        for (const v of this.volumes) {
          if (v.placement !== i || !camera) continue
          const t = fxAge - v.delay
          if (t < 0 || (once !== null && v.duration > 0 && t >= v.duration)) continue
          v.mesh.updateAt(camera, { systemAge: t })
        }
        const generators = fx.generators ?? []
        for (let j = 0; j < generators.length; j++) {
          const g = generators[j]
          if (g.kind === 'particles' && g.camera !== 1) this.gens.play(`${i}:${j}`, g, files, anchor, fxAge - Math.max(0, g.delay?.[0] ?? 0), genSeed(seed, j, 0), once === null, 1, 1, { colorOverrides: p.colorOverrides })
          else if (g.kind === 'trail' && g.camera !== 1) this.trails.play(`${i}:${j}`, g, anchor, fxAge, { scaleA: 1, scaleB: 1, colorOverrides: p.colorOverrides }, genSeed(seed, j, 0), staticPath(anchor)) // a placed effect does not move: a seek re-lays it from the time alone
        }
        // The effects' cheap lights are held back (`it3d.levelEffectLights` = '1' draws them): drawn as
        // inverse-square point lights, Recharge's battery light f84feaa1 (up to 20, 0.5 unit radius,
        // at the battery's face) blew the battery out; the deferred pass's attenuation constants are
        // untraced (infinite-library effects-gaps.md, "Residual brightness"). Not culled: a light out
        // of view still lights what is in view.
        if (this.lightsShown && fx.lights) {
          for (let j = 0; j < fx.lights.length; j++) {
            const l = fx.lights[j]
            if (l.camera === 1) continue
            // A light on a shorter event of a gated parallel set (`spans`) lives through its event once
            // a pass, from that event's latest start, as its particle systems do.
            const lightStart = spans && starts && spans[l.event] !== true ? (starts[l.event] ?? -Infinity) : null
            const x = lightStart !== null ? lightAge(l, fxAge - lightStart, false) : lightAge(l, fxAge, once === null)
            if (x === null) continue
            const v = lightAt(l, x, 1, 1, {}, lightSeed(i, j, 0))
            if (v.radius <= 0) continue
            const pos = this.lightPos.set(l.offset[0], l.offset[2], -l.offset[1]).applyMatrix4(anchor)
            this.ctx.flashes.add(pos, this.lightColor.setRGB(...v.color, THREE.LinearSRGBColorSpace), Math.PI * v.intensity, v.radius)
          }
        }
        // Visible: known only with the drawing camera's cull, and false only when every system was
        // culled (a generator-only placement is not culled, so it counts as visible).
        if (cost) costEnd(this.costOf(p.effect), cost, stats.particles - particlesBefore + this.gens.count - gensBefore,
          view ? simulated > 0 || culled === 0 : undefined, camera ? distance : NaN)
      }
    }
    this.pools.end(); this.gpu.end(); this.gens.end(); this.trails.end()
  }
  dispose(): void {
    this.abort.abort(); this.pools.dispose(); this.gpu.dispose(); this.gens.dispose(); this.trails.dispose(); this.files?.dispose(); this.lensFlares?.dispose()
    for (const v of this.volumes) { v.mesh.mesh.removeFromParent(); v.mesh.dispose() }
    this.volumes = []
    this.unregisterDebug()
    if (typeof window !== 'undefined' && window.__it3dLevelEffects === this.stats) delete window.__it3dLevelEffects
  }
}
