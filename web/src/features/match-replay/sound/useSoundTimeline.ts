// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * useSoundTimeline.ts — THE TRACK the page plays and the export mixes: `buildSoundTimeline` with
 * the two inputs that arrive from the user's game install after the sound is turned on, the
 * announcer's extracted voice (`useAnnouncerTrack`) and the weapons' reloads and vents
 * (`useReloadTrack`).
 *
 * Extracted from `useReplaySound.ts` (over its size threshold) when the reloads arrived. The
 * reloads and the vents are WEAPON sounds: the drawer's weapon category cuts them with the
 * shots.
 */
import { useMemo, useRef } from 'react'

import type { ReplayDocumentReady } from '../../../lib/replay/replayNormalize'
import type { ReplayKill } from '../model/killFeedLogic'
import { spaceLookupOf } from './acousticSpace'
import type { AmbienceLayout } from './ambienceZones'
import type { AnnouncerTrackInput } from './announcerSound'
import type { ObjectiveSide } from './objectiveSound'
import { chargeSoundEvents } from './chargeSound'
import { footTakeStem } from './footstepManifest'
import { flybySoundEventsLive, type FlybyLiveState } from './flybySound'
import { footstepSoundEventsLive, type FootstepLiveState } from './footstepSound'
import { grenadeThrows, throwFoleyEvents, throwGruntEvents, useGruntVoices } from './grenadeGruntSound'
import { withGameShots, withGameShotTails } from './gameShotSound'
import { hitSoundEvents } from './hitSound'
import { withMeleeSwings } from './meleeSwingSound'
import { reloadSoundEvents } from './reloadSound'
import { buildSoundTimeline, mergeSoundEvents, type SoundCategoryFilter } from './replaySound'
import type { ReplaySoundEvent } from './replaySoundVariants'
import { useAnnouncerTrack, type AnnouncerContext } from './useAnnouncerTrack'
import { useFootstepTrack } from './useFootstepTrack'
import { useReloadTrack } from './useReloadTrack'
import { useVehicleDestructionManifest, useVehicleGunTrack } from './vehicleGunManifest'
import { withGameVehicleDestruction } from './vehicleDestructionSound'
import { shotSoundEventsLive, type ShotSoundLiveState } from './shotSoundLive'
import { stagedSoundEvents } from './stagedSound'
import { ventSoundEvents } from './ventSound'
import { zoomSoundEvents } from './zoomSound'

/**
 * THE SURFACE the footsteps read until a later task picks it per material: the film carries no
 * per-frame surface data, so every foot sound draws from the "default" set.
 */
const FOOTSTEP_SURFACE = 'default'

const byMs = (a: ReplaySoundEvent, b: ReplaySoundEvent) => a.ms - b.ms

/**
 * mergeExtras — the stable sort of `track` (already sorted) followed by every list of `extras`, in
 * order: each list sorted on its own (a copy, when not already sorted), merged in order with the
 * earlier ahead at equal times, then merged behind the track. `track` itself when nothing is added.
 */
export function mergeExtras(track: ReplaySoundEvent[], extras: readonly (readonly ReplaySoundEvent[])[]): ReplaySoundEvent[] {
  let rest: readonly ReplaySoundEvent[] = []
  let any = false
  for (const part of extras) {
    if (part.length === 0) continue
    any = true
    let sorted = true
    for (let i = 1; i < part.length && sorted; i++) if (part[i].ms < part[i - 1].ms) sorted = false
    rest = mergeSoundEvents(rest, sorted ? part : [...part].sort(byMs))
  }
  return any ? mergeSoundEvents(track, rest) : track
}

/** What the track is built from, besides the film and its kills. */
export interface SoundTimelineInputs {
  categories: SoundCategoryFilter
  sideOfXuid: (xuid: string) => ObjectiveSide
  allyTeam: number | null
  announcer: AnnouncerContext
  /** The sound is on: the extracted inputs are read only then. */
  on: boolean
  /** The match's acoustic zones once the beds loaded them (`useReplayAmbience`): the own shot's
   * acoustic space (`acousticSpace.ts`). Absent or null: every space switch plays its default. */
  ambience?: AmbienceLayout | null
}

/** useSoundTimeline — the track, and the announcer's input it was built with (the export's voice families read it). */
export function useSoundTimeline(
  doc: ReplayDocumentReady,
  kills: readonly ReplayKill[],
  inputs: SoundTimelineInputs,
): { timeline: ReplaySoundEvent[]; announcer: AnnouncerTrackInput | undefined; introTheme: string | undefined } {
  const { categories, sideOfXuid, allyTeam, on } = inputs
  const announcer = useAnnouncerTrack(inputs.announcer, on)
  const weaponSounds = useReloadTrack(doc, on)
  const footsteps = useFootstepTrack(on)
  const vehicleGuns = useVehicleGunTrack(on)
  const vehicleDestruction = useVehicleDestructionManifest(on)
  const grunts = useGruntVoices(on)
  const followed = inputs.announcer.followed
  const footstepState = useRef<FootstepLiveState | null>(null)
  const shotState = useRef<ShotSoundLiveState | null>(null)
  const flybyState = useRef<FlybyLiveState | null>(null)
  const ambience = inputs.ambience ?? null
  const space = useMemo(() => (ambience ? spaceLookupOf(ambience) : undefined), [ambience])
  // Each event's layers hold for one manifest and one space lookup: either new drops them.
  const gameShotCache = useMemo(() => (footsteps ? new WeakMap<ReplaySoundEvent, readonly ReplaySoundEvent[]>() : undefined), [footsteps, space])
  const vehicleGunCache = useMemo(() => (vehicleGuns ? new WeakMap<ReplaySoundEvent, readonly ReplaySoundEvent[]>() : undefined), [vehicleGuns])
  // THE WORK NO FOLLOWED PLAYER CHANGES stays out of the track's memo, so a follow change (a
  // player to the free camera, or to another player) redoes only what differs for the followed
  // player: the throws (read from every life of the match) here, and every track's timed steps
  // in the footsteps' live state (`footstepSoundEventsLive` plays only the old and the new
  // followed player's tracks again). The rest of the track takes `followed` in its own reading.
  const throws = useMemo(() => (categories.grenade ? grenadeThrows(doc) : null), [doc, categories.grenade])
  const timeline = useMemo(() => {
    // A live update reads again only the shots it appended (and, with a followed player, those in a
    // touched life's window); equal to the whole shot loop. An ordinary match is built whole.
    let shotRun: ShotSoundLiveState | undefined
    if (categories.weapon) {
      shotRun = shotSoundEventsLive(shotState.current, doc, announcer?.followed ?? null)
      shotState.current = shotRun
    }
    const track = buildSoundTimeline(doc, kills, categories, sideOfXuid, allyTeam, announcer, shotRun)
    // Each producer's events, in producer order: the answer is the stable sort of the track then
    // these, built as merges of sorted lists (`mergeExtras`) rather than one sort of everything.
    const extras: ReplaySoundEvent[][] = []
    if (categories.weapon && weaponSounds?.reloads) extras.push(reloadSoundEvents(doc, weaponSounds.reloads, followed, { reloads: weaponSounds.firstPersonReloads, staged: weaponSounds.staged }))
    if (categories.weapon && weaponSounds?.vents) extras.push(ventSoundEvents(doc, weaponSounds.vents, followed))
    if (categories.weapon && weaponSounds?.staged) extras.push(stagedSoundEvents(doc, weaponSounds.staged, followed))
    // The followed player's hit ticks and kill confirms, from his weapon's damage sounds.
    if (categories.weapon && weaponSounds?.hits) extras.push(hitSoundEvents(doc, kills, weaponSounds.hits, followed))
    // The followed player's scope-in and scope-out sounds, from his weapon's sight.
    if (categories.weapon && weaponSounds?.zoom) extras.push(zoomSoundEvents(doc, weaponSounds.zoom, followed))
    if (footsteps) {
      // A live update reads again only the tracks of the slots it touched (equal to the whole
      // `footstepSoundEvents`); an ordinary match, or another match, is built whole.
      const steps = footstepSoundEventsLive(footstepState.current, footsteps, doc, FOOTSTEP_SURFACE, followed)
      footstepState.current = steps
      extras.push(steps.events)
    }
    // The charge-up of the weapons that charge, over the film's own trigger holds.
    if (categories.weapon && footsteps?.charges) extras.push(chargeSoundEvents(doc, footsteps, followed))
    // The rounds passing the followed player, where the extraction found the weapon's flyby. A live
    // update reads again only the shots it can move (equal to the whole `flybySoundEvents`).
    if (categories.weapon && footsteps?.flybys) {
      const flybys = flybySoundEventsLive(flybyState.current, doc, footsteps, followed)
      flybyState.current = flybys
      extras.push(flybys.sorted)
    }
    // The game's own shots replace the shipped weapon files where the extraction found them (each
    // event's layers kept for this manifest: a live update layers only its new events).
    let shots = footsteps?.shots ? withGameShots(track, footsteps, gameShotCache, space) : track
    // The vehicle guns' own shots (`vehiclesounds.json`, keyed by the gun's weap tag id, the same
    // key `vehicleShotSoundStem` falls back to) replace the shipped `vehicle_shot_*` files where
    // the extraction found them, the same mechanism as the infantry weapons just above.
    if (vehicleGuns?.shots) shots = withGameShots(shots, vehicleGuns, vehicleGunCache)
    // Every fire-burst tail marker (`tail: true`, `fireBurstSound.ts`), replaced by the weapon's
    // tail layers where the manifest has them (`withGameShotTails`); dropped outright with no
    // manifest at all (the shipped-file-only fallback: there is no shipped tail to fall back to).
    // A vehicle gun's own tail (vehiclesounds.json's shotsTail) is merged into one lookup table
    // with the infantry weapons' (footsteps.shotsTail) rather than run as a second pass:
    // withGameShotTails drops any unmatched marker outright, so a marker one pass's manifest
    // does not resolve would never reach a later pass.
    if (footsteps || vehicleGuns?.shotsTail) {
      const tails = { ...footsteps?.shotsTail, ...vehicleGuns?.shotsTail }
      shots = withGameShotTails(shots, { version: 0, feet: {}, movement: {}, ...footsteps, shotsTail: tails })
    } else {
      shots = shots.filter((e) => !e.tail)
    }
    // Every vehicle-destruction marker (`vehicleDestroyed: true`, `replaySound.ts`), replaced by
    // the game's own layered explosion where the install's extraction has one for the family's
    // destruction effect (`withGameVehicleDestruction`); dropped outright with no manifest at
    // all (no shipped `vehicle_boom_*` file to fall back to any more).
    shots = withGameVehicleDestruction(shots, vehicleDestruction)
    // The Energy Sword's and Gravity Hammer's swing, the weapon's own rig clip (melee_strike_1/2)
    // in place of their shot: no shipped fallback any more (NO_SHIPPED_FALLBACK_SHOT_STEMS below).
    if (categories.weapon && weaponSounds?.melee) shots = withMeleeSwings(shots, weaponSounds.melee)
    // The throw is the universal rig clip's own sound events, never a premixed per-type file: the
    // voice line (where the install gave the grunts, `grenadeGruntSound.ts`) and the armor foley
    // that comes with it, at its animation frames. Without the extraction a throw is silent.
    if (categories.grenade && throws) {
      if (grunts) extras.push(throwGruntEvents(doc, grunts, followed, throws))
      if (footsteps) extras.push(throwFoleyEvents(doc, footsteps, followed, throws))
    }
    return mergeExtras(shots, extras)
  }, [doc, kills, categories, sideOfXuid, allyTeam, announcer, weaponSounds, footsteps, followed, grunts, throws, gameShotCache, space, vehicleGuns, vehicleGunCache])
  // The whole theme the intro plays the rise of, when the install gave it (`introSound.ts`).
  const introTheme = footsteps?.intro ? footTakeStem(footsteps.intro.file) : undefined
  return { timeline, announcer, introTheme }
}
