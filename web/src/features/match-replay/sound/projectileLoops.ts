// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * projectileLoops.ts — A PROJECTILE'S FLIGHT SOUNDS (pure, no Web Audio): the looping sounds its
 * proj tag attaches (`FootstepManifest.projectileLoops`, footstepsounds manifest 31, projloops.go),
 * one voice per loop layer per projectile of the film, from its launch (`projectiles[].t0`) to its
 * detonation (`detoT`). The SPNKr's rocket plays both of its loops together; the Plasma Grenade its
 * one (key `grenade_<rank>`).
 *
 * THE TAKE of a layer is drawn from the projectile's own index through an integer hash
 * (`loopHash`), never Math.random: a seek back or a rewind plays the same take.
 *
 * A FLIGHT LONGER THAN ITS TAKE: the voice ends with the take (OPEN in the game data whether the
 * take repeats; docs/TODO.md).
 *
 * THE LEVEL AND PITCH BY DISTANCE come from the manifest only: the attenuation's dry curve
 * (`falloffGain`, the take's falloff with its filters in `ProjectileLoop.falloffs`), the lsnd's own
 * maximum radius (+0x58), and every RTPC curve of the layer on the loop's distance parameter
 * (`distanceRtpc`, 49f32248; INFERRED: the listener's distance in world units): volume by the RTPC
 * law (`rtpcVolumeGain`), pitch in cents summed.
 */
import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'
import { frameToMs } from '../../../lib/replay/replayLogic'
import { falloffFrom, falloffGain, type RawFalloff, type SoundFalloff } from './soundSpatial'
import { evalWwiseCurve, rtpcVolumeGain, type RtpcVolumeCurve, type WwiseCurvePoint } from './wwiseMath'

/** One take of a loop layer, as the manifest writes it (`footstepsounds.Take`, the fields read here). */
export interface LoopTake {
  file: string
  durationMs: number
  gainDb: number
  falloff?: string
  /** The take's output bus id (`Take.bus`), where it plays. */
  bus?: string
}

/** One RTPC curve (`wwise.CurveRTPC`). */
export type LoopCurve = RtpcVolumeCurve

/** An attenuation with its filters (`soundtags.Falloff` from FalloffWithFiltersOf). */
export type LoopFalloff = RawFalloff & { highPass?: readonly WwiseCurvePoint[]; lowPass?: readonly WwiseCurvePoint[] }

/** One looping sound a projectile attaches (`footstepsounds.ProjectileLoop`). */
export interface ProjectileLoopEntry {
  lsnd: string
  marker: string
  scale?: string
  sound: { takes: LoopTake[]; layers?: number[][]; rtpcs?: (LoopCurve[] | null)[] }
  falloffs?: Record<string, LoopFalloff>
  distanceRtpc: string
  maxRadius?: number
}

/** What the manifest gives this module. */
export interface ProjectileLoopManifest {
  projectileLoops?: Record<string, ProjectileLoopEntry[]>
}

/** A projectile whose flight sounds: its index in `doc.projectiles`, its loops' key, its span (doc ms). */
export interface LoopFlight {
  index: number
  key: string
  startMs: number
  endMs: number
}

/** One voice: a take of one loop layer, held on projectile `projectile` from `startMs` to `endMs`. */
export interface LoopVoice {
  projectile: number
  /** The flight's loops key: a weapon key or `grenade_<rank>`. */
  weapon: string
  /** The loop's lsnd id (8 hex digits). */
  lsnd: string
  loop: number
  layer: number
  take: LoopTake
  startMs: number
  endMs: number
  falloff?: SoundFalloff
  filters?: LoopFalloff
  curves: readonly LoopCurve[]
  distanceRtpc: string
  maxRadius?: number
}

/** loopHash — a 32-bit integer hash of (projectile, loop, layer): the take pick, the same on every pass. */
export function loopHash(projectile: number, loop: number, layer: number): number {
  let h = Math.imul(projectile | 0, 0x9e3779b1) ^ Math.imul(loop | 0, 0x85ebca77) ^ Math.imul(layer | 0, 0xc2b2ae3d)
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d)
  h ^= h >>> 15
  h = Math.imul(h, 0x846ca68b)
  h ^= h >>> 16
  return h >>> 0
}

/**
 * loopFlightsOf — every projectile of the film with flight loops in the manifest: a shot's by its
 * weapon key (`weaponLabels[w].key`, the key flybys use), a thrown grenade's by `grenade_<rank>`.
 */
export function loopFlightsOf(doc: ReplayDocumentReady, manifest: ProjectileLoopManifest): LoopFlight[] {
  const loops = manifest.projectileLoops
  if (!loops) return []
  const keys = new Map<number, string>()
  doc.projectiles.forEach((pr, i) => {
    const shot = pr.shot !== undefined ? doc.shots[pr.shot] : undefined
    const key = shot?.w ? doc.weaponLabels?.[shot.w]?.key : undefined
    if (key) keys.set(i, key)
  })
  for (const g of doc.grenades) if (g.proj !== undefined) keys.set(g.proj, `grenade_${g.rank}`)
  const out: LoopFlight[] = []
  doc.projectiles.forEach((pr, i) => {
    const key = keys.get(i)
    if (!key || !loops[key]?.length) return
    const startMs = frameToMs(pr.t0, doc)
    const endMs = frameToMs(pr.detoT, doc)
    if (endMs > startMs) out.push({ index: i, key, startMs, endMs })
  })
  return out
}

/** loopVoicesOf — the voices of one flight: one per layer of each of its loops, all starting at launch. */
export function loopVoicesOf(flight: LoopFlight, loops: readonly ProjectileLoopEntry[]): LoopVoice[] {
  const out: LoopVoice[] = []
  loops.forEach((l, li) => {
    const takes = l.sound.takes
    const layers = l.sound.layers ?? [takes.map((_, i) => i)]
    layers.forEach((layer, gi) => {
      if (layer.length === 0) return
      const take = takes[layer[loopHash(flight.index, li, gi) % layer.length]]
      if (!take || !(take.durationMs > 0)) return
      const raw = take.falloff ? l.falloffs?.[take.falloff] : undefined
      out.push({
        projectile: flight.index,
        weapon: flight.key,
        lsnd: l.lsnd,
        loop: li,
        layer: gi,
        take,
        startMs: flight.startMs,
        endMs: Math.min(flight.endMs, flight.startMs + take.durationMs),
        falloff: falloffFrom(raw),
        filters: raw,
        curves: l.sound.rtpcs?.[gi] ?? [],
        distanceRtpc: l.distanceRtpc,
        maxRadius: l.maxRadius,
      })
    })
  })
  return out
}

/** projectileLoopVoices — every voice of the film, by start (then projectile, loop, layer). */
export function projectileLoopVoices(doc: ReplayDocumentReady, manifest: ProjectileLoopManifest): LoopVoice[] {
  const loops = manifest.projectileLoops ?? {}
  const out: LoopVoice[] = []
  for (const f of loopFlightsOf(doc, manifest)) out.push(...loopVoicesOf(f, loops[f.key] ?? []))
  return out.sort((a, b) => a.startMs - b.startMs || a.projectile - b.projectile || a.loop - b.loop || a.layer - b.layer)
}

/** voicesAt — the voices sounding at doc time `ms` with their offset into the take (ms): a pure function of `ms`. */
export function voicesAt(voices: readonly LoopVoice[], ms: number): { voice: LoopVoice; offsetMs: number }[] {
  const out: { voice: LoopVoice; offsetMs: number }[] = []
  for (const v of voices) {
    if (v.startMs > ms) break
    if (ms < v.endMs) out.push({ voice: v, offsetMs: ms - v.startMs })
  }
  return out
}

/** The files the match's loops play: fetched and decoded at load (`gate.track`). */
export function loopFilesOf(voices: readonly LoopVoice[]): string[] {
  return [...new Set(voices.map((v) => v.take.file))]
}

/**
 * loopLevelAt — a voice's linear gain and pitch (cents) at `distance` world units from the
 * listener: the falloff's dry curve, silence past the lsnd's own radius, and the layer's curves on
 * its distance parameter (volume by the RTPC law, pitch summed). The take's authored gainDb is the
 * player's to apply.
 */
export function loopLevelAt(voice: Pick<LoopVoice, 'falloff' | 'curves' | 'distanceRtpc' | 'maxRadius'>, distance: number): { gain: number; cents: number } {
  if (voice.maxRadius !== undefined && voice.maxRadius > 0 && distance > voice.maxRadius) return { gain: 0, cents: 0 }
  const values = { [voice.distanceRtpc]: distance }
  let gain = voice.falloff ? falloffGain(voice.falloff, distance) : 1
  gain *= rtpcVolumeGain(voice.curves, values)
  let cents = 0
  for (const c of voice.curves) if (c.rtpcId === voice.distanceRtpc && c.param === 'pitch_cents') cents += evalWwiseCurve(c.points, distance)
  return { gain, cents }
}
