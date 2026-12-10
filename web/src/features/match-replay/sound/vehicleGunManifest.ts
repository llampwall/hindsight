// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * vehicleGunManifest.ts — THE EXTRACTED VEHICLE GUN SHOTS, as the viewer reads them.
 *
 * `build-sounds` (and the server's sound job) extract a hardcoded, individually-confirmed set of
 * vehicle gun fire sounds from the user's game install (`internal/vehiclesounds`) into the data
 * directory's sound folder, next to the foot steps'. Keyed by the gun's `weap` tag id, in the SAME
 * 16-hex-digit format the replay film's `Shot.w` carries (tag in the high 32 bits, low 32 bits
 * zero — `vehiclesounds.WeaponKey`, matching `third_party/film-decoder/replay/vehicle_weapons.go`'s
 * `VehicleWeaponKey`): the manifest can be looked up directly by the shot's own weapon id, with no
 * title registry in between. A key this install did not extract, or a 404 for the whole manifest,
 * is clean silence: no fallback to any shipped file.
 *
 * Shaped like `FootstepEntry` on purpose (same `takes`/`layers`/`maxRadius`/`delays` fields) so
 * `gameShotSound.ts`'s `shotLayers`/`withGameShots` play it without any change to that file: this
 * manifest is adapted to the `FootstepManifest` shape it expects (`asFootstepManifest`).
 */
import { serverUrl } from '@/lib/api/client'
import { useEffect, useState } from 'react'

import type { AmbienceFalloff } from './ambienceZones'
import type { FootstepEntry, FootstepManifest } from './footstepManifest'

/** One extracted vehicle gun manifest, as the sound route serves it. */
export interface VehicleGunManifest {
  version: number
  /** Vehicle gun shots, keyed by the weap tag's 16-hex-digit `Shot.w` template. */
  shots: Record<string, FootstepEntry>
  /**
   * A looping gun's once-per-burst tail sound (`internal/vehiclesounds.extractLoopGun`, version
   * 5), same key as `shots`: a held loop's own Stop cue, or a grain/tail gun's tail layer, played
   * by `fireBurstSound.ts`'s burst-end `tail: true` marker through `withGameShotTails`, the same
   * mechanism `footsteps.shotsTail` already uses for the infantry weapons.
   */
  shotsTail?: Record<string, FootstepEntry>
  /**
   * Vehicle destruction explosions, keyed by the destruction effect's `effe` tag id
   * (`DestructionKey`, lowercase 8 hex), one entry per effect this install resolved
   * (`internal/vehiclesounds.extractDestructionLoop`). Read by `vehicleDestructionSound.ts`'s
   * `withGameVehicleDestruction` through `FAMILY_DESTRUCTION_EFFE`'s family -> effect join.
   */
  destruction?: Record<string, FootstepEntry>
  /**
   * Each vehicle's OWN engine loop (manifest version 7, `internal/vehiclesounds.VehicleEngine`),
   * keyed by the vehicle's `vehi` tag id (lowercase 8 hex): per event (first-person `player`,
   * third-person `nonPlayer`) the layers that all loop together, each with its takes and its RTPC
   * curves as the bank stores them. A vehicle absent here is silent.
   */
  vehicleEngines?: Record<string, VehicleOwnEngine>
  /** Each engine take's distance falloff by attenuation id (manifest version 14,
   * internal/vehiclesounds.Manifest.Falloffs): volume, game aux, low-pass and high-pass curves. */
  falloffs?: Record<string, AmbienceFalloff>
}

/** One RTPC curve on an engine layer, as the bank stores it (`vehiclesounds.EngineRTPC`). */
export interface VehicleEngineRTPC {
  rtpc?: string
  rtpcId: string
  type: number
  param: string
  scaling: number
  on: string
  /** [x, y, AkCurveInterpolation] */
  points: [number, number, number][]
}

/** One media-holding node an engine event plays (`vehiclesounds.EngineLayer`). */
export interface VehicleEngineLayer {
  node: string
  kind: string
  takes?: FootstepEntry['takes']
  loopCount?: number
  loop: boolean
  rtpcs?: VehicleEngineRTPC[]
}

/** One event of a vehicle's own engine loop (`vehiclesounds.EngineVoice2`). */
export interface VehicleEngineEvent {
  event: string
  bank: string
  layers: VehicleEngineLayer[]
  skipped?: VehicleEngineLayer[]
}

/** A vehicle's own engine loop (`vehiclesounds.VehicleEngine`). */
export interface VehicleOwnEngine {
  lsnd: string
  player?: VehicleEngineEvent
  nonPlayer?: VehicleEngineEvent
  /** The graph's eng_start / eng_stop one-shots (manifest version 10, `vehiclesounds.EngineOneShot`). */
  start?: VehicleEngineOneShot
  stop?: VehicleEngineOneShot
  /** The Brute Chopper's Wheel Loop lsnd (manifest version 11), shaped as the engine loop. */
  wheel?: VehicleOwnEngine
}

/** One engine one-shot `snd!` and its two events (`vehiclesounds.EngineOneShot`). */
export interface VehicleEngineOneShot {
  snd: string
  player?: VehicleEngineEvent
  nonPlayer?: VehicleEngineEvent
}

const isEngineEvent = (e: unknown): boolean =>
  e === undefined ||
  (!!e && typeof e === 'object' && Array.isArray((e as VehicleEngineEvent).layers) &&
    (e as VehicleEngineEvent).layers.every((l) => !!l && (l.takes === undefined || (Array.isArray(l.takes) && l.takes.every(isTake)))))


/** Where the sound route serves the manifest (internal/vehiclesounds.ManifestName). */
export const vehicleGunManifestUrl = (): string => serverUrl('/static/sounds/halo_infinite/vehiclesounds.json')

const isTake = (t: unknown): t is FootstepEntry['takes'][number] =>
  !!t && typeof t === 'object' && typeof (t as { file?: unknown }).file === 'string' && typeof (t as { durationMs?: unknown }).durationMs === 'number'

const isEntry = (e: unknown): e is FootstepEntry => !!e && typeof e === 'object' && Array.isArray((e as FootstepEntry).takes) && (e as FootstepEntry).takes.every(isTake)

/** parseVehicleGunManifest checks the manifest's shape; anything else reads as nothing extracted. */
export function parseVehicleGunManifest(raw: unknown): VehicleGunManifest | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Partial<VehicleGunManifest>
  if (typeof m.version !== 'number' || !m.shots || typeof m.shots !== 'object') return null
  for (const entry of Object.values(m.shots)) if (entry && !isEntry(entry)) return null
  if (m.shotsTail !== undefined) {
    if (typeof m.shotsTail !== 'object') return null
    for (const entry of Object.values(m.shotsTail)) if (entry && !isEntry(entry)) return null
  }
  if (m.destruction !== undefined) {
    if (typeof m.destruction !== 'object') return null
    for (const entry of Object.values(m.destruction)) if (entry && !isEntry(entry)) return null
  }
  if (m.vehicleEngines !== undefined) {
    if (!m.vehicleEngines || typeof m.vehicleEngines !== 'object') return null
    for (const v of Object.values(m.vehicleEngines)) {
      if (!v || typeof v !== 'object' || !isEngineEvent(v.player) || !isEngineEvent(v.nonPlayer)) return null
      for (const o of [v.start, v.stop, v.wheel]) {
        if (o !== undefined && (!o || typeof o !== 'object' || !isEngineEvent(o.player) || !isEngineEvent(o.nonPlayer))) return null
      }
    }
  }
  return m as VehicleGunManifest
}

/** loadVehicleGunManifest reads the manifest from the sound route; `null` when nothing was extracted. */
export async function loadVehicleGunManifest(fetchFn: typeof fetch | undefined = globalThis.fetch): Promise<VehicleGunManifest | null> {
  if (typeof fetchFn !== 'function') return null
  try {
    const res = await fetchFn(vehicleGunManifestUrl())
    if (!res.ok) return null
    return parseVehicleGunManifest(await res.json())
  } catch {
    return null
  }
}

/** asFootstepManifest adapts a vehicle gun manifest to the shape `gameShotSound.ts` reads, so its
 * `withGameShots`/`shotLayers`/`withGameShotTails` play these layers unchanged: only `.shots` and
 * `.shotsTail` are real, the rest empty. */
export function asFootstepManifest(m: VehicleGunManifest): FootstepManifest {
  return { version: m.version, feet: {}, movement: {}, shots: m.shots, shotsTail: m.shotsTail }
}

let manifestOnce: Promise<VehicleGunManifest | null> | null = null

/** The extracted vehicle gun manifest, loaded once per page; `null` = nothing extracted. */
function loadVehicleGunManifestOnce(): Promise<VehicleGunManifest | null> {
  manifestOnce ??= loadVehicleGunManifest()
  return manifestOnce
}

/** useVehicleGunTrack — the vehicle gun manifest, adapted for `withGameShots`, or `undefined`
 * until it is ready (or none exist). Same lazy-once loading as `useFootstepTrack`. */
export function useVehicleGunTrack(enabled: boolean): FootstepManifest | undefined {
  const [manifest, setManifest] = useState<FootstepManifest | undefined>(undefined)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void loadVehicleGunManifestOnce().then((m) => {
      if (live && m) setManifest(asFootstepManifest(m))
    })
    return () => {
      live = false
    }
  }, [enabled])
  return manifest
}

/** useVehicleDestructionManifest — the extracted vehicle destruction explosions, by effect id
 * (`VehicleGunManifest.destruction`), or `undefined` until the manifest is ready (or has none):
 * `vehicleDestructionSound.ts`'s `withGameVehicleDestruction` reads it. Same lazy-once loading,
 * same source fetch as `useVehicleGunTrack` (one `loadVehicleGunManifestOnce` for both). */
export function useVehicleDestructionManifest(enabled: boolean): Record<string, FootstepEntry> | undefined {
  const [destruction, setDestruction] = useState<Record<string, FootstepEntry> | undefined>(undefined)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void loadVehicleGunManifestOnce().then((m) => {
      if (live && m?.destruction) setDestruction(m.destruction)
    })
    return () => {
      live = false
    }
  }, [enabled])
  return destruction
}

/** useVehicleEngineManifest — each vehicle's own extracted engine (`VehicleGunManifest.vehicleEngines`),
 * or `undefined` until the manifest is ready (or has none): `vehicleEngineSound.ts`'s
 * `engineStemsOf` reads it through `FAMILY_VEHI`. Same lazy-once loading, same source fetch
 * as `useVehicleGunTrack`/`useVehicleDestructionManifest`. */
export function useVehicleEngineManifest(enabled: boolean): Pick<VehicleGunManifest, 'vehicleEngines' | 'falloffs'> | undefined {
  const [engines, setEngines] = useState<Pick<VehicleGunManifest, 'vehicleEngines' | 'falloffs'> | undefined>(undefined)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void loadVehicleGunManifestOnce().then((m) => {
      if (live && m?.vehicleEngines) setEngines({ vehicleEngines: m.vehicleEngines, falloffs: m.falloffs })
    })
    return () => {
      live = false
    }
  }, [enabled])
  return engines
}
